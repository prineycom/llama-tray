# Yoke Context: llama-tray

## Stack

- Languages: JavaScript (Node.js), PowerShell, VBScript
- Frameworks: systray2 (Node.js)
- Package manager: npm (lock file under node/)
- Runtime: Node.js v22.18.0

## Commands

- Dev: NOT_FOUND
- Build: NOT_FOUND
- Test: NOT_FOUND
- Lint: NOT_FOUND
- Format: NOT_FOUND
- Typecheck: NOT_FOUND

## Architecture

- Pattern: desktop-app (Windows tray utility wrapping llama.cpp's llama-server.exe)
- Key dirs:
  - / — project root: VBS launcher, PowerShell scripts, config.json, runtime artifacts (server.log, server.pid)
  - node/ — Node.js tray implementation (tray.js, package.json, icons, node_modules)
- Entry points:
  - llama-tray.vbs — silent launcher (wscript → node/tray.js); production
  - node/tray.js — Node.js tray app (systray2)
  - llama-tray.ps1 — PowerShell tray alternative (NotifyIcon + ContextMenuStrip)
  - install.ps1 — installer (Startup shortcut + firewall rule)
  - node/make-icons.js — icon generator
- Layers:
  - Presentation/UI: node/tray.js, llama-tray.ps1
  - Config: config.json
  - Process Management: startServer / stopServer
  - Health Polling: setInterval/Timer hitting /health
  - Assets: node/icon-{stopped,starting,running}.ico

## Conventions

- Naming: camelCase in JS; Verb-Noun PascalCase functions in PowerShell; UPPER_SNAKE_CASE for grouped config objects
- File naming: camelCase.js for sources; kebab-case for shell scripts and icons
- Import style: CommonJS require(); Node built-ins first, then third-party; no path aliases

## Domain Models

- Config (config.json) — serverExe, model, mmproj, host, port, extraArgs, autoStart, pollSeconds (source: config.json)
- ServerStatus enum — stopped | starting | running | stopping (source: node/tray.js, llama-tray.ps1)

## API Endpoints

- GET http://<host>:<port>/health → testHealth() — consumed (polled, not exposed) (source: node/tray.js, llama-tray.ps1)

## Key Abstractions

- startServer() — spawn llama-server.exe, write server.pid, pipe stdout/stderr → server.log (source: node/tray.js, llama-tray.ps1)
- stopServer(cb?) — taskkill /PID /T /F + image-name sweep, remove server.pid (source: node/tray.js, llama-tray.ps1)
- testHealth() — HTTP GET /health, 2 s timeout, returns boolean (source: node/tray.js, llama-tray.ps1)
- updateTray() — refresh systray2 icon + menu items to reflect state (source: node/tray.js)
