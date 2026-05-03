// llama.cpp server tray controller (Node.js / systray2)
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const SysTray = require('systray2').default;
const ini = require('./ini');

const scriptDir = __dirname;
const cfgPath   = path.resolve(scriptDir, '..', 'config.json');
const logPath   = path.resolve(scriptDir, '..', 'server.log');
const pidPath   = path.resolve(scriptDir, '..', 'server.pid');
const activeIniPath = path.resolve(path.dirname(cfgPath), 'active.ini');

let cfg              = null;
let cfgValid         = false;
let preset           = { sections: new Map(), header: [] };
let lastLoadedModel  = null;
let serverProc       = null;
let status           = 'stopped'; // stopped | starting | running | stopping
let systray          = null;
const logStream      = fs.createWriteStream(logPath, { flags: 'a' });

function loadCfgAndPreset() {
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (e) {
    logStream.write('config.json error: ' + e.message + '\n');
    cfg = cfg || {};
    cfgValid = false;
    preset = { sections: new Map(), header: [] };
    return;
  }
  const required = ['serverExe', 'host', 'port', 'autoStart', 'pollSeconds', 'presetPath', 'selected'];
  const missing = required.filter((k) => !(k in cfg));
  if (missing.length > 0) {
    logStream.write('cfg invalid: missing keys ' + missing.join(',') + '\n');
    cfgValid = false;
    preset = { sections: new Map(), header: [] };
    return;
  }
  try {
    const presetAbs = path.resolve(path.dirname(cfgPath), cfg.presetPath);
    const text = fs.readFileSync(presetAbs, 'utf8');
    preset = ini.parse(text);
    cfgValid = true;
  } catch (e) {
    logStream.write('models.ini error: ' + e.message + '\n');
    cfgValid = false;
    preset = { sections: new Map(), header: [] };
  }
}

function getActiveSection(selected) {
  const s = preset && preset.sections ? preset.sections.get(selected) : null;
  return s || null;
}

loadCfgAndPreset();

function activeModelLabel() {
  return lastLoadedModel ?? (cfg && cfg.selected) ?? '(none)';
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

async function fetchLoadedModel() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    const r = await fetch(`${webUrl()}/models`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    const data = await r.json();
    const entries = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : (data && Array.isArray(data.models) ? data.models : []));
    // Router shape ships a `status` field; OpenAI shape does not. With --models-max 1
    // there is at most one entry, so the first entry is the configured model regardless.
    const entry = entries.find((e) => e && e.status === 'loaded') || entries[0];
    return entry ? (entry.id || null) : null;
  } catch { return null; }
}

// -------- server lifecycle ---------------------------------------------------
function startServer() {
  if (!cfgValid) { logStream.write('cfg invalid: refusing to spawn\n'); return; }
  if (status === 'running' || status === 'starting') return;

  const section = getActiveSection(cfg.selected);
  if (!section) {
    logStream.write(`resolvePreset: '${cfg.selected}' not found in ${cfg.presetPath}\n`);
    return;
  }

  const activeIniText = ini.serialize({
    header: preset.header,
    globalSection: preset.sections.get('*') || [],
    modelSection: section,
    modelSectionName: cfg.selected,
    mmprojExistsCheck: fs.existsSync,
    log: (line) => logStream.write(`${line}\n`),
  });
  fs.writeFileSync(`${activeIniPath}.tmp`, activeIniText);
  fs.renameSync(`${activeIniPath}.tmp`, activeIniPath);

  status = 'starting';
  updateTray();

  const args = [
    '--models-preset', activeIniPath,
    '--models-max', '1',
    '--host', cfg.host,
    '--port', String(cfg.port),
  ];

  logStream.write(`=== preset write ${cfg.selected} @ ${new Date().toISOString()} ===\n`);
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
  model:   { title: 'Model: -',        enabled: false },
  sep3:    { title: '-' },
  exit:    { title: 'Exit (stop & quit)', enabled: true },
};
const ORDER = ['status','sep1','start','stop','restart','sep2','webui','log','cfg','reload','sepM','model','sep3','exit'];

const items = ORDER.map((k) => ({ ...MENU[k], checked: false }));
const idx = Object.fromEntries(ORDER.map((k, i) => [k, i]));

let currentIcon = 'stopped';
let respawning = false;
let respawnPending = false;

function iconForStatus(s) {
  if (s === 'running') return 'running';
  if (s === 'starting' || s === 'stopping') return 'starting';
  return 'stopped';
}

function attachClickHandler(st) {
  st.onClick((action) => {
    switch (action.seq_id) {
      case idx.start:   startServer(); break;
      case idx.stop:    stopServer(); break;
      case idx.restart: stopServer(() => setTimeout(startServer, 800)); break;
      case idx.webui:   execFile('cmd.exe', ['/c', 'start', '', webUrl()]); break;
      case idx.log:     execFile('notepad.exe', [logPath]); break;
      case idx.cfg:     execFile('notepad.exe', [cfgPath]); break;
      case idx.reload:
        try {
          loadCfgAndPreset();
          if (cfgValid) {
            logStream.write(`=== reload @ ${new Date().toISOString()} selected=${cfg.selected} sections=${preset.sections.size} ===\n`);
          } else {
            logStream.write(`=== reload @ ${new Date().toISOString()} failed ===\n`);
          }
          updateTray();
        } catch (e) {
          logStream.write(`reload error: ${e.message}\n`);
        }
        break;
      case idx.exit:
        // Hard, deterministic shutdown. stopServer() and systray.kill() run
        // fire-and-forget; a fixed 1.5s deadline then calls process.exit(0)
        // unconditionally, force-killing the binary first if it is still up.
        stopServer();
        if (systray) Promise.resolve(systray.kill(false)).catch(() => {});
        setTimeout(() => {
          try { systray && systray.process && systray.process.kill(); } catch {}
          process.exit(0);
        }, 1500);
        break;
    }
  });
}

function spawnSystray(iconKey) {
  const st = new SysTray({
    menu: {
      icon: ICON[iconKey],
      isTemplateIcon: false,
      title: '',
      tooltip: 'llama.cpp tray',
      items,
    },
    debug: false,
    copyDir: false,
  });
  return st.ready().then(() => { attachClickHandler(st); return st; });
}

function pushItemUpdates() {
  if (!systray) return;
  systray.sendAction({
    type: 'update-item',
    item: { ...items[idx.status], title: `Status: ${status}` },
    seq_id: idx.status,
  });
  systray.sendAction({
    type: 'update-item',
    item: { ...items[idx.model], title: `Model: ${activeModelLabel()}` },
    seq_id: idx.model,
  });
  const enable = (k, v) => systray.sendAction({
    type: 'update-item',
    item: { ...items[idx[k]], enabled: v },
    seq_id: idx[k],
  });
  enable('start',   status === 'stopped');
  enable('stop',    status === 'running' || status === 'starting');
  enable('restart', status === 'running');
}

async function respawnForIcon() {
  if (respawning) { respawnPending = true; return; }
  respawning = true;
  try {
    while (true) {
      const wantIcon = iconForStatus(status);
      if (wantIcon === currentIcon && systray) break;
      const old = systray;
      systray = null;
      if (old) { try { await old.kill(false); } catch {} }
      currentIcon = wantIcon;
      systray = await spawnSystray(wantIcon);
      pushItemUpdates();
      if (!respawnPending) break;
      respawnPending = false;
    }
  } finally {
    respawning = false;
  }
}

function updateTray() {
  if (!systray && !respawning) return;
  if (iconForStatus(status) !== currentIcon) {
    // kill+respawn the systray binary so menu.icon reflects current status.
    // update-menu would update the icon but appends items into a parallel
    // buffer (Fix-6), so the only quirk-free path is to rebuild the binary.
    // pushItemUpdates() runs after the new binary is ready.
    respawnForIcon();
    return;
  }
  pushItemUpdates();
}

spawnSystray(currentIcon).then((st) => {
  systray = st;

  // polling — disabled until cfgValid; nothing else can sensibly run without a port
  if (cfgValid) {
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
      if (status === 'running') {
        try { lastLoadedModel = await fetchLoadedModel(); } catch {}
      }
      updateTray();
    }, (cfg.pollSeconds || 3) * 1000);

    // initial state detect
    testHealth().then((alive) => {
      if (alive) status = 'running';
      else if (cfg.autoStart) startServer();
      updateTray();
    });
  } else {
    updateTray();
  }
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
