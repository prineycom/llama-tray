# CLAUDE.md

## Project

llama-tray — Windows system-tray controller for `llama-server.exe` (llama.cpp). Written in Node.js (primary) and PowerShell (alternative). Wraps the HTTP inference server with start/stop controls, health polling, log management, and firewall rule installation.

## Architecture

```
/                        # project root — runtime artifacts live here
  config.json            # tray infrastructure (host, port, presetPath, selected, ...)
  models.ini             # llama.cpp native preset — per-model parameters (hand-edited)
  active.ini             # generated single-section preset spawned with --models-preset (gitignored)
  server.log             # stdout/stderr of llama-server.exe (created at runtime)
  server.pid             # PID of the running server process (created at runtime)
  llama-tray.vbs         # silent production launcher (wscript → node/tray.js)
  llama-tray.ps1         # alternative PowerShell tray implementation (NOT migrated to INI)
  install.ps1            # one-shot setup: Startup shortcut + firewall rule

node/                    # Node.js implementation
  tray.js                # main application — tray UI, state machine, health poller
  ini.js                 # tiny INI parser/serializer for models.ini / active.ini
  make-icons.js          # icon generator (run once to regenerate .ico files)
  package.json           # the only package.json; declares systray2 dependency
  icon-stopped.ico
  icon-starting.ico
  icon-running.ico
  node_modules/          # third-party deps (systray2 and its tree)
```

**Data flow:** `config.json` + `models.ini` → `loadCfgAndPreset()` validates required keys and parses the INI → `startServer()` calls `getActiveSection(preset, cfg.selected)`, runs `ini.serialize(...)` to build the single-section `active.ini`, atomically writes it (`active.ini.tmp` → `fs.renameSync`), then spawns `llama-server.exe --models-preset active.ini --models-max 1 --host ... --port ...` → stdout/stderr piped to `server.log`, PID written to `server.pid` → `setInterval` polls `GET /health` every `pollSeconds`; when running it also polls `GET /models` to populate the `Model:` menu line → `updateTray()` updates icon and menu.

**State machine:** `stopped` → `starting` → `running` → `stopping` → `stopped`. Transitions are driven exclusively by `/health` poll results and explicit user actions (menu Start / Stop). The `=== preset write <selected> ===` log line precedes each `=== start ===` block so the spawned arg list and the source preset stay correlated.

## Commands

There is no top-level `package.json`. All npm commands must be run from inside `node/`.

```bash
# Install dependencies (required before first run)
cd node && npm install

# Production launch — no console window, wscript runs tray.js silently
cscript //nologo llama-tray.vbs

# Debug launch — shows Node.js console output
node node/tray.js

# Alternative PowerShell tray (no Node.js required)
powershell -ExecutionPolicy Bypass -File llama-tray.ps1

# One-shot install: creates Windows Startup shortcut for llama-tray.vbs
# and adds a Windows Firewall inbound rule for the port in config.json
powershell -ExecutionPolicy Bypass -File install.ps1

# Regenerate .ico files after changing icon assets
node node/make-icons.js
```

**No build step, no test suite, no linter, no formatter, no typechecker.** These tools are absent from the project — do not search for them.

## Key Files

- `node/tray.js` — entire Node.js application: `loadCfgAndPreset()`, `getActiveSection()`, `startServer()`, `stopServer()`, `testHealth()`, `fetchLoadedModel()`, `updateTray()`, systray2 wiring
- `node/ini.js` — `parse(text)` and `serialize(opts)` for the llama.cpp preset INI; pure functions, ~50 lines
- `llama-tray.ps1` — self-contained PowerShell equivalent — **NOT migrated to the INI flow** and still drives `llama-server.exe` with `-m`/`extraArgs` against the legacy `config.json` shape; the Node implementation has diverged
- `config.json` — tray infrastructure (see Config schema below)
- `models.ini` — llama.cpp native preset — per-model parameters in INI format (see Models preset below)
- `llama-tray.vbs` — one-liner VBS shim that invokes `node/tray.js` via wscript with no visible console

## Config Schema (`config.json`)

```json
{
  "serverExe":   "C:/path/to/llama-server.exe",
  "host":        "127.0.0.1",
  "port":        8080,
  "autoStart":   false,
  "pollSeconds": 5,
  "presetPath":  "./models.ini",
  "selected":    "qwen3.5-9b"
}
```

All seven keys are required. `loadCfgAndPreset()` rejects any cfg missing one of them and refuses to spawn (auto-start aborts; manual Start is a no-op). `presetPath` resolves relative to the directory of `config.json`. `selected` is the name of the section in `models.ini` to spawn. There is no in-tray model picker — switching models means editing `cfg.selected` in `config.json` and clicking **Reload config**, then **Restart**.

## Models preset (`models.ini`)

Hand-edited canonical preset in llama.cpp's native INI format. One `[section]` per model; an optional `[*]` block for shared defaults; an optional `version = 1` header. Section names equal the `selected` ids the user types in `config.json`. Keys map to llama-server CLI flags without the `--` prefix (`model`, `ctx-size`, `n-gpu-layers`, `n-cpu-moe`, `cache-type-k`, `cache-type-v`, `flash-attn`, `jinja`, `batch-size`, `ubatch-size`, `threads`, `no-mmap`, `mmproj`, …). Boolean flags use `key = true` / `key = on`.

```ini
version = 1

[*]
flash-attn = on
cache-type-k = q8_0
cache-type-v = q8_0
jinja = true

[qwen3.5-9b]
model = E:/AI/models/qwen3.5/Qwen3.5-9B-Q4_K_M.gguf
n-gpu-layers = 99
ctx-size = 65536
```

`startServer()` extracts the `[*]` block plus the `[<selected>]` block, injects `load-on-startup = true`, and writes the pair to `active.ini` (atomic `.tmp` + rename). The spawn args become exactly `--models-preset active.ini --models-max 1 --host <host> --port <port>` — every other parameter lives in the INI.

## Conventions

- **JS style:** 2-space indent, single quotes, semicolons, no trailing commas, CommonJS `require()` — Node built-ins first, then third-party.
- **JS naming:** `camelCase` for variables and functions; `UPPER_SNAKE_CASE` for grouped constant objects (`ICON`, `MENU`, `ORDER`).
- **PS naming:** `camelCase` for local variables; `Verb-Noun` PascalCase for functions (`Load-Config`, `Start-Server`, `Test-Health`, `Update-Ui`).
- **File naming:** `camelCase.js` for JS sources; `kebab-case` for `.ps1`, `.vbs`, and `.ico` assets.
- No `.prettierrc`, `.editorconfig`, or ESLint config exists — match the observed style above.

## Non-obvious

- **Router mode, single-model spawn:** llama-server enters router mode whenever `--models-preset` is set, even when the INI contains a single section. The tray exploits this: it generates `active.ini` with the `[*]` block plus exactly one `[<selected>]` block plus `load-on-startup = true`, then passes `--models-max 1` so the router pre-loads that one model at boot and refuses to load any other. Net effect from outside the server: identical to single-model `-m` spawn, but every model parameter now lives in `models.ini` under llama.cpp's own format.
- **`active.ini` is generated, never hand-edited:** every spawn rewrites it from `models.ini`. `models.ini` is the source of truth. `active.ini` is gitignored (root `.gitignore`); `active.ini.tmp` is covered by the existing `*.tmp` glob.
- **`label` does not survive the migration:** llama.cpp's INI keys map 1:1 to CLI flags, and `--label` is not a flag (only `-a, --alias`). Section names alone identify models — both as the API `model` field and as the tray's `Model: <id>` line.
- **`Model:` line is live:** when `status === 'running'`, the polling tick fetches `GET /models` and caches the loaded id in module-level `lastLoadedModel`. `activeModelLabel()` returns `lastLoadedModel ?? cfg.selected ?? '(none)'`, so the menu shows the server's own answer when reachable and falls back to the configured selection otherwise. The cache survives transient API errors so the label stays steady.
- **`Reload config` re-parses both files but does not respawn:** to apply a new `selected`, the user clicks **Reload config** then **Restart**. The reload writes `=== reload @ <ISO> selected=<id> sections=<n> ===` to `server.log` so the order of edits is auditable.
- **Two parallel implementations, only one migrated:** `llama-tray.vbs` and `install.ps1` both target the Node.js path (`node/tray.js`). The PowerShell implementation (`llama-tray.ps1`) still drives `llama-server.exe` via the legacy `-m` / `extraArgs` shape and reads the OLD `config.json` schema (`model`, `mmproj`, `extraArgs`, `models[]`). Running it against the post-migration `config.json` will fail; mirror the INI flow into `llama-tray.ps1` in a follow-up task.
- **VBS is the only silent launcher:** Windows does not support `node --no-window`; the VBS shim is the standard workaround to suppress the console. Running `node node/tray.js` directly is intentional only for debugging.
- **Runtime artifacts at the project root:** `server.log` and `server.pid` are written next to `config.json`, not inside `node/`. Paths in `tray.js` use `path.join(__dirname, '..', 'server.log')` to reach the root.
- **`taskkill` double-sweep on stop:** `stopServer()` first kills by PID (from `server.pid`), then does a second sweep killing all processes named `llama-server.exe` by image name. This guards against orphaned processes when the PID file is stale.
- **`testHealth()` has a hard 2-second timeout:** Uses `AbortController` + `AbortSignal.timeout(2000)`. A server that is slow to respond will be treated as not-running even if it is alive.
- **`install.ps1` is not idempotent by default:** Running it twice will create duplicate Startup shortcuts. Check `$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup` before re-running.
- **No environment variables:** All configuration is in `config.json`. No `.env` file is used anywhere.
- **`node/package.json` is the only `package.json`:** There is no workspace or top-level manifest. Always `cd node/` before running npm commands.
- **No interactive model picker in the tray:** model selection is done by editing `cfg.selected` in `config.json` and clicking **Reload config**. The tray renders the active model on a disabled `Model: <label>` line via `update-item` only — no submenu, no nested `__id` plumbing. This is intentional: the systray2 Windows binary duplicates `update-menu` payloads (they land in a separate buffer rather than merging by `__id`), and nested-subitem state propagation requires per-item updates that get expensive to keep correct. Earlier iterations had a `Model` submenu with `modelId`-tagged subitems and `selectModel()` writing config atomically; all of that was removed once the picker was simplified.
- **`updateTray()` issues only `update-item`, never `update-menu`:** the binary stores the init menu and any `update-menu` in separate buffers, so re-sending the menu duplicates the visible items. All live state (status text, `Model:` label, start/stop/restart enabled flags) flows through `update-item` calls keyed by `seq_id: idx[k]`. Trade-off: `menu.icon` and `menu.tooltip` cannot be refreshed without `update-menu`, so the tray icon stays at `ICON.stopped` and the tooltip stays at `'llama.cpp tray'` for the lifetime of the process. Status is conveyed via the `Status:` menu line instead.
