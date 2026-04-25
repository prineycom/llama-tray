// llama.cpp server tray controller (Node.js / systray2)
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const SysTray = require('systray2').default;

const scriptDir = __dirname;
const cfgPath   = path.resolve(scriptDir, '..', 'config.json');
const logPath   = path.resolve(scriptDir, '..', 'server.log');
const pidPath   = path.resolve(scriptDir, '..', 'server.pid');

let cfg         = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
let serverProc  = null;
let status      = 'stopped'; // stopped | starting | running | stopping
let systray     = null;
const logStream = fs.createWriteStream(logPath, { flags: 'a' });

function writeConfigAtomic(newCfg) {
  const tmpPath = cfgPath + '.tmp';
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(newCfg, null, 2));
    fs.renameSync(tmpPath, cfgPath);
    return true;
  } catch (e) {
    logStream.write(`writeConfigAtomic error: ${e.message}\n`);
    try { fs.unlinkSync(tmpPath); } catch {}
    return false;
  }
}

function resolveActive() {
  const top = { model: cfg.model, mmproj: cfg.mmproj, extraArgs: cfg.extraArgs };
  if (!Array.isArray(cfg.models) || cfg.models.length === 0) return top;
  if (!cfg.selected) return top;
  const entry = cfg.models.find((m) => m && m.id === cfg.selected);
  if (!entry) {
    logStream.write(`resolveActive: selected '${cfg.selected}' not found in models[], using defaults\n`);
    return top;
  }
  return {
    model:     entry.model     !== undefined ? entry.model     : top.model,
    mmproj:    entry.mmproj    !== undefined ? entry.mmproj    : top.mmproj,
    extraArgs: entry.extraArgs !== undefined ? entry.extraArgs : top.extraArgs,
  };
}

const loadIcon = (name) =>
  fs.readFileSync(path.join(scriptDir, name)).toString('base64');
const ICON = {
  stopped:  loadIcon('icon-stopped.ico'),
  starting: loadIcon('icon-starting.ico'),
  running:  loadIcon('icon-running.ico'),
  stopping: loadIcon('icon-starting.ico'),
};

// -------- helpers ------------------------------------------------------------
function localIP() {
  for (const ifs of Object.values(os.networkInterfaces())) {
    for (const i of ifs) {
      if (i.family === 'IPv4' && !i.internal &&
          !i.address.startsWith('169.') &&
          !i.address.startsWith('172.17.') &&
          !i.address.startsWith('192.168.56.')) {
        return i.address;
      }
    }
  }
  return '127.0.0.1';
}
function checkHost() {
  return ['0.0.0.0', '::', '*'].includes(cfg.host) ? '127.0.0.1' : cfg.host;
}
function webUrl() { return `http://${checkHost()}:${cfg.port}`; }
function displayBind() {
  return ['0.0.0.0', '::', '*'].includes(cfg.host)
    ? `LAN ${localIP()}:${cfg.port}`
    : `${cfg.host}:${cfg.port}`;
}

async function testHealth() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    const r = await fetch(`${webUrl()}/health`, { signal: ctrl.signal });
    clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

// -------- server lifecycle ---------------------------------------------------
function startServer() {
  if (status === 'running' || status === 'starting') return;
  status = 'starting';
  updateTray();

  const active = resolveActive();
  const args = [
    '-m', active.model,
    '--host', cfg.host,
    '--port', String(cfg.port),
  ];
  if (active.mmproj && fs.existsSync(active.mmproj)) args.push('--mmproj', active.mmproj);
  if (Array.isArray(active.extraArgs)) args.push(...active.extraArgs.map(String));

  logStream.write(`\n=== start ${new Date().toISOString()} ===\n${cfg.serverExe} ${args.join(' ')}\n`);

  serverProc = spawn(cfg.serverExe, args, {
    cwd: path.dirname(cfg.serverExe),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  fs.writeFileSync(pidPath, String(serverProc.pid));
  serverProc.stdout.on('data', (d) => logStream.write(d));
  serverProc.stderr.on('data', (d) => logStream.write(d));
  serverProc.on('exit', (code, sig) => {
    logStream.write(`\n=== exit code=${code} sig=${sig} ${new Date().toISOString()} ===\n`);
    serverProc = null;
    try { fs.unlinkSync(pidPath); } catch {}
    if (status !== 'stopping') status = 'stopped';
    updateTray();
  });
  serverProc.on('error', (e) => {
    logStream.write(`\nspawn error: ${e.message}\n`);
    status = 'stopped';
    serverProc = null;
    updateTray();
  });
}

function stopServer(cb) {
  if (status === 'stopped' || status === 'stopping') { cb && cb(); return; }
  status = 'stopping';
  updateTray();

  let targetPid = null;
  if (serverProc && !serverProc.killed) targetPid = serverProc.pid;
  else if (fs.existsSync(pidPath)) {
    const p = parseInt(fs.readFileSync(pidPath, 'utf8'), 10);
    if (Number.isFinite(p)) targetPid = p;
  }

  const finalize = () => {
    // sweep any stray llama-server.exe bound to the port
    execFile('taskkill.exe', ['/IM', 'llama-server.exe', '/T', '/F'],
      () => { try { fs.unlinkSync(pidPath); } catch {} cb && cb(); });
  };

  if (targetPid) {
    execFile('taskkill.exe', ['/PID', String(targetPid), '/T', '/F'], finalize);
  } else {
    finalize();
  }
}

function selectModel(id) {
  if (id === cfg.selected) return;
  const prev = cfg.selected;
  cfg.selected = id;
  if (!writeConfigAtomic(cfg)) {
    cfg.selected = prev;
    return;
  }
  logStream.write(`=== select model ${id} @ ${new Date().toISOString()} ===\n`);
  updateTray();
  if (status === 'running') {
    stopServer(() => setTimeout(startServer, 800));
  }
}

// -------- tray UI ------------------------------------------------------------
const MENU = {
  status:  { title: 'Status: stopped', enabled: false },
  sep1:    { title: '-' },
  start:   { title: 'Start server',    enabled: true  },
  stop:    { title: 'Stop server',     enabled: false },
  restart: { title: 'Restart',         enabled: false },
  sep2:    { title: '-' },
  webui:   { title: 'Open WebUI',      enabled: true  },
  log:     { title: 'Open log',        enabled: true  },
  cfg:     { title: 'Open config',     enabled: true  },
  reload:  { title: 'Reload config',   enabled: true  },
  sepM:    { title: '-' },
  models:  { title: 'Model',           enabled: true  },
  sep3:    { title: '-' },
  exit:    { title: 'Exit (stop & quit)', enabled: true },
};
const ORDER = ['status','sep1','start','stop','restart','sep2','webui','log','cfg','reload','sepM','models','sep3','exit'];

// systray2's binary updates existing subitems via update-menu but does not
// add/remove them on the fly (children pass through itemTrimmer raw, and the
// underlying Windows tray API uses SetMenuItemInfo, not AppendMenu). Reserve
// a fixed pool of slots so Reload Config can grow/shrink the visible model
// list by toggling `hidden`/`title` on slots that already exist in the binary.
const MODEL_SLOTS = 16;

function buildModelItems() {
  const list = Array.isArray(cfg.models) ? cfg.models : [];
  const slots = new Array(MODEL_SLOTS);
  for (let i = 0; i < MODEL_SLOTS; i++) {
    const m = list[i];
    if (m && m.id) {
      slots[i] = {
        title:   m.label || m.id,
        modelId: m.id,
        checked: m.id === cfg.selected,
        enabled: true,
        hidden:  false,
      };
    } else if (i === 0 && list.length === 0) {
      slots[i] = { title: '(no models configured)', enabled: false, hidden: false };
    } else {
      slots[i] = { title: '', enabled: false, hidden: true };
    }
  }
  return slots;
}

const items = ORDER.map((k) => ({ ...MENU[k], checked: false }));
const idx = Object.fromEntries(ORDER.map((k, i) => [k, i]));
items[idx.models].items = buildModelItems();

// systray2 assigns __ids only during init (node_modules/systray2/index.js:175-183).
// New children added after Reload config would otherwise carry __id === undefined,
// and clicks on them would not resolve in internalIdMap. We re-walk depth-first
// with the same counter pattern, so __ids stay stable for unchanged items and
// new ones get fresh ids registered before the next update-menu reaches the binary.
function syncInternalIds() {
  if (!systray || !systray.internalIdMap) return;
  systray.internalIdMap.clear();
  let next = 1;
  (function walk(arr) {
    for (const it of arr) {
      it.__id = next++;
      systray.internalIdMap.set(it.__id, it);
      if (Array.isArray(it.items)) walk(it.items);
    }
  })(items);
}

function updateTray() {
  if (!systray) return;
  // Refresh dynamic submenu and __ids before building the update-menu payload,
  // so reloaded configs propagate to the binary in one round trip.
  items[idx.models].items = buildModelItems();
  syncInternalIds();
  systray.sendAction({
    type: 'update-item',
    item: { ...items[idx.status], title: `Status: ${status}` },
    seq_id: idx.status,
  });
  const enable = (k, v) => systray.sendAction({
    type: 'update-item',
    item: { ...items[idx[k]], enabled: v },
    seq_id: idx[k],
  });
  enable('start',   status === 'stopped');
  enable('stop',    status === 'running' || status === 'starting');
  enable('restart', status === 'running');
  // The binary's update-menu action does not propagate `checked` for nested
  // subitems, so refresh each visible model slot via per-item update-item.
  for (const slot of items[idx.models].items) {
    if (slot.hidden) continue;
    systray.sendAction({
      type: 'update-item',
      item: slot,
      seq_id: slot.__id,
    });
  }
  systray.sendAction({
    type: 'update-menu',
    menu: {
      icon: ICON[status] || ICON.stopped,
      isTemplateIcon: false,
      title: '',
      tooltip: `llama.cpp: ${status} (${displayBind()})`.slice(0, 63),
      items: items.map((it, i) => ({ ...it,
        title: i === idx.status ? `Status: ${status}` : it.title,
        enabled:
          i === idx.start   ? status === 'stopped' :
          i === idx.stop    ? (status === 'running' || status === 'starting') :
          i === idx.restart ? status === 'running' :
          it.enabled,
      })),
    },
  });
}

systray = new SysTray({
  menu: {
    icon: ICON.stopped,
    isTemplateIcon: false,
    title: '',
    tooltip: 'llama.cpp tray',
    items,
  },
  debug: false,
  copyDir: false,
});

systray.ready().then(() => {
  systray.onClick((action) => {
    if (action.item && action.item.modelId) {
      selectModel(action.item.modelId);
      return;
    }
    switch (action.seq_id) {
      case idx.start:   startServer(); break;
      case idx.stop:    stopServer(); break;
      case idx.restart: stopServer(() => setTimeout(startServer, 800)); break;
      case idx.webui:   execFile('cmd.exe', ['/c', 'start', '', webUrl()]); break;
      case idx.log:     execFile('notepad.exe', [logPath]); break;
      case idx.cfg:     execFile('notepad.exe', [cfgPath]); break;
      case idx.reload:
        // updateTray() rebuilds the Model submenu via buildModelItems() and
        // re-registers __ids via syncInternalIds(), so reloaded cfg.models /
        // cfg.selected propagate to the binary in this single call.
        try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); updateTray(); }
        catch (e) { logStream.write(`reload error: ${e.message}\n`); }
        break;
      case idx.exit:
        // Hard, deterministic shutdown. stopServer() and systray.kill() run
        // fire-and-forget; a fixed 1.5s deadline then calls process.exit(0)
        // unconditionally, force-killing the binary first if it is still up.
        // Wrapping process.exit inside stopServer's callback (Fix-2 shape)
        // hangs whenever that callback ever fails to fire — taskkill races,
        // a stale 'stopping' status set elsewhere, etc. — so the exit path
        // must not depend on it.
        stopServer();
        Promise.resolve(systray.kill(false)).catch(() => {});
        setTimeout(() => {
          try { systray.process && systray.process.kill(); } catch {}
          process.exit(0);
        }, 1500);
        break;
    }
  });

  // polling
  setInterval(async () => {
    const alive = await testHealth();
    const procAlive = serverProc && !serverProc.killed;
    switch (status) {
      case 'starting': if (alive) status = 'running';
                       else if (!procAlive) status = 'stopped'; break;
      case 'running':  if (!alive && !procAlive) status = 'stopped'; break;
      case 'stopping': if (!alive && !procAlive) status = 'stopped'; break;
      case 'stopped':  if (alive) status = 'running'; break; // external server
    }
    updateTray();
  }, (cfg.pollSeconds || 3) * 1000);

  // initial state detect
  testHealth().then((alive) => {
    if (alive) status = 'running';
    else if (cfg.autoStart) startServer();
    updateTray();
  });
});

// process.on('exit') intentionally absent — stopServer() is async and the exit
// listener runs synchronously, so taskkill execFile would never start. The
// SIGINT/SIGTERM and the explicit Exit menu both wire stopServer → process.exit
// correctly.
process.on('SIGINT',  () => { stopServer(() => process.exit(0)); });
process.on('SIGTERM', () => { stopServer(() => process.exit(0)); });
process.on('uncaughtException', (e) => {
  logStream.write(`\n[uncaught] ${e.stack || e}\n`);
});
