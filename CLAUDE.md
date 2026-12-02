# CLAUDE.md

Windows tray controller for llama.cpp's `llama-server.exe`. See README.md for
setup and behaviour.

## Layout

- `node/tray.js`: the whole app (config, server lifecycle, polling, tray menu)
- `node/package.json`: the only manifest; run npm commands from `node/`
- `node/icon-*.ico`: tray icons (red, amber, green)
- `config.json`, `models.ini`: personal, gitignored; created from `config.example.json` and
  `models.example.ini` on first run. Required config keys: `serverExe`, `host`, `port`.
  `models.ini` is passed straight to `--models-preset` (llama.cpp INI; `;` and `#` comments OK)
- `llama-tray.vbs`: silent launcher; `install.ps1`: Startup shortcut + firewall rule
- `server.log`, `server.log.old`, `server.pid`: runtime files at the root (gitignored)

No build, tests, linter or formatter.

## Conventions

2-space indent, single quotes, semicolons, no trailing commas, CommonJS.
camelCase for functions and variables, UPPER_SNAKE_CASE for constant tables.

## Non-obvious

- **systray2 quirk:** the Windows tray binary appends an `update-menu` payload
  to the menu instead of replacing it, duplicating items. So `tray.js` sends
  only `update-item`, and changes the icon by killing and respawning the
  binary (`updateTray()`). Do not "simplify" this to `update-menu`.
- **Separators** must be `SysTray.separator`; a `'-'` title is a real item.
- **Stop is scoped:** it kills only the tray's own child, or the PID in
  `server.pid` filtered by the exe name. Never kill by image name alone.
- **Router mode:** `/models` entries have `status.value` (`loaded`, `loading`,
  `unloaded`). A failed load is `{ value: 'unloaded', failed: true, exit_code }`.
- Test the lifecycle without a real model by pointing `serverExe` at a small
  HTTP stub that answers `/health` and `/models`, and mocking `systray2` via
  `require.cache`.
