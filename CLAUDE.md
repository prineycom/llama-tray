# CLAUDE.md

## Project

llama-tray — Windows system-tray controller for `llama-server.exe` (llama.cpp). Written in Node.js (primary) and PowerShell (alternative). Wraps the HTTP inference server with start/stop controls, health polling, log management, and firewall rule installation.

## Architecture

```
/                        # project root — runtime artifacts live here
  config.json            # server config (read at startup)
  server.log             # stdout/stderr of llama-server.exe (created at runtime)
  server.pid             # PID of the running server process (created at runtime)
  llama-tray.vbs         # silent production launcher (wscript → node/tray.js)
  llama-tray.ps1         # alternative PowerShell tray implementation
  install.ps1            # one-shot setup: Startup shortcut + firewall rule

node/                    # Node.js implementation
  tray.js                # main application — tray UI, state machine, health poller
  make-icons.js          # icon generator (run once to regenerate .ico files)
  package.json           # the only package.json; declares systray2 dependency
  icon-stopped.ico
  icon-starting.ico
  icon-running.ico
  node_modules/          # third-party deps (systray2 and its tree)
```

**Data flow:** `config.json` → loaded once at startup → `startServer()` spawns `llama-server.exe` with args → stdout/stderr piped to `server.log`, PID written to `server.pid` → `setInterval` polls `GET /health` every `pollSeconds` seconds → result drives the state machine → `updateTray()` updates icon and menu.

**State machine:** `stopped` → `starting` → `running` → `stopping` → `stopped`. Transitions are driven exclusively by `/health` poll results and explicit user actions (menu Start / Stop).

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

- `node/tray.js` — entire Node.js application: config loading, `startServer()`, `stopServer()`, `testHealth()`, `updateTray()`, systray2 wiring
- `llama-tray.ps1` — self-contained PowerShell equivalent (`Load-Config`, `Start-Server`, `Stop-Server`, `Test-Health`, `Update-Ui` using `System.Windows.Forms.NotifyIcon`)
- `config.json` — runtime configuration (see Config schema below)
- `llama-tray.vbs` — one-liner VBS shim that invokes `node/tray.js` via wscript with no visible console

## Config Schema (`config.json`)

```json
{
  "serverExe": "C:/path/to/llama-server.exe",
  "model":     "C:/path/to/model.gguf",
  "mmproj":    "",
  "host":      "127.0.0.1",
  "port":      8080,
  "extraArgs": [],
  "autoStart": false,
  "pollSeconds": 5,

  "models": [
    { "id": "qwen3.5-9b", "label": "Qwen3.5 9B", "model": "C:/path/A.gguf", "extraArgs": ["-ngl","99"] },
    { "id": "phi-3",      "model": "C:/path/B.gguf" }
  ],
  "selected": "qwen3.5-9b"
}
```

All paths use forward slashes or escaped backslashes. `mmproj` is optional (multimodal projection model). `extraArgs` is a string array appended verbatim to the server command line.

`models[]` and `selected` are optional. When present, the entry whose `id` matches `selected` overrides the top-level `model` / `mmproj` / `extraArgs` field by field; missing fields fall back to the top-level defaults. `id` must be unique across entries. `label` is rendered as a read-only line in the tray (`Model: <label>`) and falls back to `id` when absent. There is no in-tray model picker — switching models means editing `cfg.selected` in `config.json` and clicking **Reload config**.

## Conventions

- **JS style:** 2-space indent, single quotes, semicolons, no trailing commas, CommonJS `require()` — Node built-ins first, then third-party.
- **JS naming:** `camelCase` for variables and functions; `UPPER_SNAKE_CASE` for grouped constant objects (`ICON`, `MENU`, `ORDER`).
- **PS naming:** `camelCase` for local variables; `Verb-Noun` PascalCase for functions (`Load-Config`, `Start-Server`, `Test-Health`, `Update-Ui`).
- **File naming:** `camelCase.js` for JS sources; `kebab-case` for `.ps1`, `.vbs`, and `.ico` assets.
- No `.prettierrc`, `.editorconfig`, or ESLint config exists — match the observed style above.

## Non-obvious

- **Two parallel implementations, one active:** `llama-tray.vbs` and `install.ps1` both target the Node.js path (`node/tray.js`). The PowerShell implementation (`llama-tray.ps1`) is functionally equivalent but independent — changes to one do not propagate to the other automatically.
- **VBS is the only silent launcher:** Windows does not support `node --no-window`; the VBS shim is the standard workaround to suppress the console. Running `node node/tray.js` directly is intentional only for debugging.
- **Runtime artifacts at the project root:** `server.log` and `server.pid` are written next to `config.json`, not inside `node/`. Paths in `tray.js` use `path.join(__dirname, '..', 'server.log')` to reach the root.
- **`taskkill` double-sweep on stop:** `stopServer()` first kills by PID (from `server.pid`), then does a second sweep killing all processes named `llama-server.exe` by image name. This guards against orphaned processes when the PID file is stale.
- **`testHealth()` has a hard 2-second timeout:** Uses `AbortController` + `AbortSignal.timeout(2000)`. A server that is slow to respond will be treated as not-running even if it is alive.
- **`install.ps1` is not idempotent by default:** Running it twice will create duplicate Startup shortcuts. Check `$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup` before re-running.
- **No environment variables:** All configuration is in `config.json`. No `.env` file is used anywhere.
- **`node/package.json` is the only `package.json`:** There is no workspace or top-level manifest. Always `cd node/` before running npm commands.
- **No interactive model picker in the tray:** model selection is done by editing `cfg.selected` in `config.json` and clicking **Reload config**. The tray renders the active model on a disabled `Model: <label>` line via `update-item` only — no submenu, no nested `__id` plumbing. This is intentional: the systray2 Windows binary duplicates `update-menu` payloads (they land in a separate buffer rather than merging by `__id`), and nested-subitem state propagation requires per-item updates that get expensive to keep correct. Earlier iterations had a `Model` submenu with `modelId`-tagged subitems and `selectModel()` writing config atomically; all of that was removed once the picker was simplified.
- **`updateTray()` issues only `update-item`, never `update-menu`:** the binary stores the init menu and any `update-menu` in separate buffers, so re-sending the menu duplicates the visible items. All live state (status text, `Model:` label, start/stop/restart enabled flags) flows through `update-item` calls keyed by `seq_id: idx[k]`. Trade-off: `menu.icon` and `menu.tooltip` cannot be refreshed without `update-menu`, so the tray icon stays at `ICON.stopped` and the tooltip stays at `'llama.cpp tray'` for the lifetime of the process. Status is conveyed via the `Status:` menu line instead.
