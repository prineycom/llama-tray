// llama.cpp server tray controller (Node.js / systray2)
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const SysTray = require('systray2').default;

const rootDir    = path.resolve(__dirname, '..');
const cfgPath    = path.join(rootDir, 'config.json');
const presetPath = path.join(rootDir, 'models.ini');
const logPath    = path.join(rootDir, 'server.log');
const pidPath    = path.join(rootDir, 'server.pid');

const MAX_LOG_BYTES  = 10 * 1024 * 1024;
const WILDCARD_HOSTS = ['0.0.0.0', '::', '*'];
const DEFAULTS       = { autoStart: false, pollSeconds: 3 };
const REQUIRED       = ['serverExe', 'host', 'port'];

// Keep one previous log; a long-running server otherwise grows it forever.
try {
  if (fs.statSync(logPath).size > MAX_LOG_BYTES) fs.renameSync(logPath, `${logPath}.old`);
} catch {}
const logStream = fs.createWriteStream(logPath, { flags: 'a' });
const log = (line) => logStream.write(`${line}\n`);
const stamp = () => new Date().toISOString();

let cfg          = null;      // last valid config.json, null if never valid
let configError  = false;     // last load of config.json failed
let status       = 'stopped'; // stopped | starting | running | stopping
let serverProc   = null;      // set only while this tray owns a running server
let modelLine    = null;      // Model: menu text from GET /models
let systray      = null;

// -------- config -------------------------------------------------------------
// config.json and models.ini are personal and gitignored; first run starts
// them from the committed examples.
for (const [file, example] of [[cfgPath, 'config.example.json'], [presetPath, 'models.example.ini']]) {
  try {
    if (!fs.existsSync(file)) fs.copyFileSync(path.join(rootDir, example), file);
  } catch (e) { log(`could not create ${path.basename(file)}: ${e.message}`); }
}

function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const missing = REQUIRED.filter((k) => !(k in c));
    if (missing.length > 0) throw new Error(`missing keys: ${missing.join(', ')}`);
    configError = false;
    return { ...DEFAULTS, ...c };
  } catch (e) {
    log(`config.json error: ${e.message}`);
    configError = true;
    return null;
  }
}

// -------- server HTTP --------------------------------------------------------
function baseUrl() {
  const host = WILDCARD_HOSTS.includes(cfg.host) ? '127.0.0.1' : cfg.host;
  return `http://${host}:${cfg.port}`;
}

function get(urlPath) {
  return fetch(baseUrl() + urlPath, { signal: AbortSignal.timeout(2000) });
}

async function isHealthy() {
  try { return (await get('/health')).ok; } catch { return false; }
}

// Summarises GET /models for the Model: line, or returns null when the server
// could not be asked. A failed load leaves status { value: 'unloaded', failed: true }.
async function fetchModelLine() {
  try {
    const r = await get('/models');
    if (!r.ok) return null;
    const { data = [] } = await r.json();
    const ids = (test) => data.filter((m) => test(m.status || {})).map((m) => m.id).join(', ');
    const loaded = ids((s) => s.value === 'loaded');
    if (loaded) return loaded;
    const loading = ids((s) => s.value === 'loading');
    if (loading) return `loading ${loading}...`;
    const failed = ids((s) => s.failed);
    if (failed) return `${failed} failed to load (see log)`;
    return '(none loaded)';
  } catch { return null; }
}

// -------- server lifecycle ---------------------------------------------------
function readPid() {
  try {
    const p = parseInt(fs.readFileSync(pidPath, 'utf8'), 10);
    return Number.isFinite(p) ? p : null;
  } catch { return null; }
}

function removePid() {
  try { fs.unlinkSync(pidPath); } catch {}
}

function setStatus(s) {
  status = s;
  if (s !== 'running') modelLine = null;
  updateTray();
}

function startServer() {
  if (status !== 'stopped') return;
  const next = loadConfig();
  if (!next) { updateTray(); return; }
  cfg = next;

  // Router mode: the server reads every model in models.ini and keeps at most
  // one loaded, swapping on demand by the request's "model" field.
  const args = [
    '--models-preset', presetPath,
    '--models-max', '1',
    '--host', cfg.host,
    '--port', String(cfg.port)
  ];
  log(`\n=== start ${stamp()} ===\n${cfg.serverExe} ${args.join(' ')}`);

  const proc = spawn(cfg.serverExe, args, {
    cwd: path.dirname(cfg.serverExe),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverProc = proc;
  setStatus('starting');

  proc.stdout.pipe(logStream, { end: false });
  proc.stderr.pipe(logStream, { end: false });
  proc.on('spawn', () => fs.writeFileSync(pidPath, String(proc.pid)));
  proc.on('error', (e) => { log(`spawn error: ${e.message}`); onExit(proc); });
  proc.on('exit', (code, sig) => {
    log(`=== exit code=${code} sig=${sig} ${stamp()} ===`);
    onExit(proc);
  });
}

// Ignores a process that is no longer the current one, so a late exit event
// from an old server cannot reset the state of a newer one.
function onExit(proc) {
  if (serverProc !== proc) return;
  serverProc = null;
  removePid();
  setStatus('stopped');
}

// Stops only a server this tray started: the live child process, or the PID in
// server.pid left by an earlier tray run (checked against the exe name, since
// Windows reuses PIDs). A server started some other way is left alone.
function stopServer(cb) {
  const done = () => cb && cb();
  const proc = serverProc;
  const pid = proc ? proc.pid : readPid();
  if (!pid || status === 'stopping') {
    if (!pid) log('stop: no server started by this tray; leaving it alone');
    done();
    return;
  }

  setStatus('stopping');
  const args = ['/F', '/T', '/FI', `PID eq ${pid}`];
  if (!proc && cfg) args.push('/FI', `IMAGENAME eq ${path.basename(cfg.serverExe)}`);
  if (proc) proc.once('exit', done);

  execFile('taskkill.exe', args, (err) => {
    if (proc) {
      if (err) proc.kill();
      return; // onExit() and done() run on the exit event
    }
    removePid();
    setStatus('stopped');
    done();
  });
}

function restartServer() {
  stopServer(startServer);
}

let quitting = false;
function quit() {
  if (quitting) return;
  quitting = true;
  const exit = () => {
    try { if (systray) systray.process.kill(); } catch {}
    process.exit(0);
  };
  setTimeout(exit, 3000); // hard deadline if taskkill or the tray binary hangs
  stopServer(() => {
    if (!systray) { exit(); return; }
    Promise.resolve(systray.kill(false)).catch(() => {}).then(exit);
  });
}

// -------- polling ------------------------------------------------------------
async function poll() {
  if (cfg) {
    const alive = await isHealthy();
    if (status === 'starting' && alive) status = 'running';
    else if (status === 'stopped' && alive) status = 'running'; // started elsewhere
    else if (status === 'running' && !alive && !serverProc) status = 'stopped';

    if (status === 'running') {
      const line = await fetchModelLine();
      if (line) modelLine = line; // keep the last answer on a transient error
    } else {
      modelLine = null;
    }
    updateTray();
  }
  setTimeout(poll, ((cfg && cfg.pollSeconds) || DEFAULTS.pollSeconds) * 1000);
}

// -------- tray UI ------------------------------------------------------------
const loadIcon = (name) => fs.readFileSync(path.join(__dirname, name)).toString('base64');
const ICON = {
  stopped:  loadIcon('icon-stopped.ico'),
  starting: loadIcon('icon-starting.ico'),
  running:  loadIcon('icon-running.ico')
};

function iconFor(s) {
  if (s === 'running' || s === 'stopped') return s;
  return 'starting'; // starting and stopping share the amber icon
}

const MENU = [
  { key: 'status',  title: 'Status: stopped', enabled: false },
  { key: 'model',   title: 'Model: -',        enabled: false },
  { key: 'sep1',    ...SysTray.separator },
  { key: 'start',   title: 'Start server',    enabled: true,  action: startServer },
  { key: 'stop',    title: 'Stop server',     enabled: false, action: () => stopServer() },
  { key: 'restart', title: 'Restart server',  enabled: false, action: restartServer },
  { key: 'sep2',    ...SysTray.separator },
  { key: 'webui',   title: 'Open WebUI',      enabled: true,  action: openWebUi },
  { key: 'log',     title: 'Open log',        enabled: true,  action: () => openInNotepad(logPath) },
  { key: 'config',  title: 'Edit config',     enabled: true,  action: () => openInNotepad(cfgPath) },
  { key: 'models',  title: 'Edit models',     enabled: true,  action: () => openInNotepad(presetPath) },
  { key: 'sep3',    ...SysTray.separator },
  { key: 'exit',    title: 'Exit (stop & quit)', enabled: true, action: quit }
];
const items = MENU.map(({ key, action, ...item }) => ({ checked: false, tooltip: '', ...item }));
const idx = Object.fromEntries(MENU.map((m, i) => [m.key, i]));

function openWebUi() {
  if (cfg) execFile('cmd.exe', ['/c', 'start', '', baseUrl()]);
}

function openInNotepad(file) {
  execFile('notepad.exe', [file]);
}

function statusText() {
  return configError ? 'Status: config error (see log)' : `Status: ${status}`;
}

function modelText() {
  if (status !== 'running') return 'Model: -';
  return `Model: ${modelLine || '(none loaded)'}`;
}

function spawnSystray(iconKey) {
  const st = new SysTray({
    menu: { icon: ICON[iconKey], isTemplateIcon: false, title: '', tooltip: 'llama.cpp tray', items },
    debug: false,
    copyDir: false
  });
  return st.ready().then(() => {
    st.onClick((a) => {
      const entry = MENU[a.seq_id];
      if (entry && entry.action) entry.action();
    });
    return st;
  });
}

// Only update-item is sent: the Windows tray binary appends an update-menu
// payload to the existing menu instead of replacing it, duplicating every item.
function pushItemUpdates() {
  if (!systray) return;
  const update = (key, changes) => systray.sendAction({
    type: 'update-item',
    item: { ...items[idx[key]], ...changes },
    seq_id: idx[key]
  });
  update('status',  { title: statusText() });
  update('model',   { title: modelText() });
  // Stop and Restart need a server this tray owns (see stopServer).
  const owned = serverProc !== null || readPid() !== null;
  update('start',   { enabled: status === 'stopped' });
  update('stop',    { enabled: owned && (status === 'starting' || status === 'running') });
  update('restart', { enabled: owned && status === 'running' });
}

// The icon is part of the menu, and update-menu duplicates items (see above),
// so changing the icon means killing the tray binary and starting a new one.
let currentIcon = 'stopped';
let respawning = false;

async function updateTray() {
  if (respawning) return; // the running loop below picks up the latest status
  if (iconFor(status) === currentIcon) { pushItemUpdates(); return; }
  respawning = true;
  try {
    while (iconFor(status) !== currentIcon) {
      const old = systray;
      systray = null;
      if (old) { try { await old.kill(false); } catch {} }
      currentIcon = iconFor(status);
      systray = await spawnSystray(currentIcon);
    }
    pushItemUpdates();
  } finally {
    respawning = false;
  }
}

// -------- boot ---------------------------------------------------------------
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
process.on('uncaughtException', (e) => log(`\n[uncaught] ${e.stack || e}`));

cfg = loadConfig();
spawnSystray(currentIcon).then(async (st) => {
  systray = st;
  if (cfg) {
    if (await isHealthy()) status = 'running';
    else if (cfg.autoStart) startServer();
  }
  updateTray();
  setTimeout(poll, ((cfg && cfg.pollSeconds) || DEFAULTS.pollSeconds) * 1000);
});
