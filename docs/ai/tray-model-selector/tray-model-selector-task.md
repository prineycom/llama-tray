# Tray model selector

**Slug:** tray-model-selector
**Ticket:** —
**Complexity:** medium
**Type:** general

## Task

Add a "Model" submenu to the Node.js tray (`node/tray.js`) that lists available models from `config.json`, marks the active one with a check, and on selection persists the choice and restarts the server only when it is running.

## Context

### Area architecture

Single file owns the whole tray runtime: `node/tray.js`. Config flows in once at startup (`tray.js:13`) and again on every `Reload config` click (`tray.js:200-203`). Server lifecycle lives in `startServer()` (`tray.js:63-99`) and `stopServer(cb)` (`tray.js:101-124`). The state machine `stopped → starting → running → stopping → stopped` is driven by the polling loop (`tray.js:211-222`).

The menu is built statically from a `MENU` object plus an `ORDER` array (`tray.js:127-141`); `idx` (`tray.js:143`) maps keys to seq_ids; `onClick` switches on `action.seq_id` (`tray.js:192-208`). systray2 supports nested items via `items: MenuItem[]` and a `checked: boolean` flag (already in the project's domain model).

Model-related cfg today is three flat fields read at spawn time inside `startServer()`:

```
config.json: model, mmproj, extraArgs   ──►  startServer() args at tray.js:68-74
```

After the change:

```
config.json: models[] + selected           defaults: model, mmproj, extraArgs
                  │                                       │
                  └────── resolveActive() ◄───────────────┘
                                  │
                                  ▼
                         startServer() args
```

`resolveActive()` returns the entry whose `id` equals `cfg.selected`; missing fields fall back to top-level defaults; missing/unknown id falls back to defaults entirely with a warning to `server.log`.

### Files to change

- `node/tray.js:13` — load cfg once and call `resolveActive()` from there on
- `node/tray.js:68-74` — `startServer()` reads from the resolved entry, not directly from `cfg.model`/`cfg.mmproj`/`cfg.extraArgs`
- `node/tray.js:127-141` — extend `MENU`/`ORDER` with a `models` parent item; add a separator
- `node/tray.js:143` — extend `idx`; per-model items live under the parent's `items[]`, with a separate dispatch map
- `node/tray.js:145-177` — `updateTray()` rebuilds the models submenu (titles, `checked`, `enabled`) inside the `update-menu` action
- `node/tray.js:192-208` — `onClick` handler routes a model-selection click to a new `selectModel(id)` function
- `node/tray.js:200-203` — `Reload config` calls `resolveActive()` and rebuilds the submenu
- `config.json` — add `models[]` and `selected`; keep `model`/`mmproj`/`extraArgs` as defaults

### Patterns to reuse

- `MENU` / `ORDER` / `idx` static-menu pattern (`tray.js:127-143`) — extend it with a known `models` parent slot; build child items dynamically each render.
- Restart sequence (`tray.js:196`): `stopServer(() => setTimeout(startServer, 800))` — reuse verbatim inside `selectModel()` when status is `running`.
- `Reload config` JSON re-read (`tray.js:200-203`) — same `try/catch` idiom for any config write.
- `extraArgs` spread guard (`tray.js:74`): `if (Array.isArray(cfg.extraArgs)) args.push(...cfg.extraArgs.map(String))` — apply the same guard to per-model `extraArgs`.
- `mmproj` existence check (`tray.js:73`): `if (cfg.mmproj && fs.existsSync(cfg.mmproj))` — preserve for the resolved value.
- Polling loop already updates the tray every `pollSeconds` (`tray.js:211-222`) — no extra timer needed for the submenu.

### Tests

No test suite in the project (CLAUDE.md, `node/package.json` only stubs `test`). Verify manually via console launch and `server.log` inspection.

## Requirements

1. **Config schema (coexist).** Top-level `model`, `mmproj`, `extraArgs` stay as defaults. Add:
   - `models`: array of `{ id: string, label?: string, model: string, mmproj?: string, extraArgs?: string[] }`. Each `id` must be unique. `label` is the menu title; if absent, fall back to `id`.
   - `selected`: string — the `id` of the active entry.
   Existing single-model configs (without `models[]` / `selected`) must keep working unchanged.
2. **Resolution.** A new `resolveActive()` returns `{ model, mmproj, extraArgs }` for the entry whose `id` matches `cfg.selected`; per-entry fields override top-level defaults field by field; if `cfg.selected` is missing or no entry matches, fall back to top-level fields and write a warning to `server.log`.
3. **Submenu.** Add a "Model" item between `reload` and `sep3` (above `Exit`). It expands into one entry per `models[]` item, each titled with its `label` (or `id`). The active entry uses systray2's `checked: true`.
4. **Selection — running.** When the user clicks a model entry and `status === 'running'`, call `selectModel(id)`: persist the new `selected` to disk, then `stopServer(() => setTimeout(startServer, 800))`. The new spawn uses the resolved entry.
5. **Selection — stopped.** When `status` is `stopped` (or `starting`/`stopping`), only persist `selected` to disk and refresh the submenu mark. Do not start the server.
6. **No-op on re-click.** Clicking the already-selected entry does nothing (no disk write, no restart).
7. **Atomic persist.** Writes to `config.json` go through a temp file + `fs.renameSync`, so a kill mid-write cannot truncate the config. Preserve the existing top-level keys and the existing JSON formatting style as far as `JSON.stringify(cfg, null, 2)` allows.
8. **Reload Config.** After `Reload config` reloads `cfg` from disk, the submenu rebuilds — entries, titles, and the check mark all reflect the new file.
9. **Empty / missing models[].** If `models` is absent or empty, the submenu is hidden (or shown disabled with a single "(no models configured)" item — implementer's choice). Server lifecycle behaves exactly as today.
10. **Logging.** Each `selectModel(id)` writes a single line to `server.log` of the form `=== select model <id> @ <ISO timestamp> ===`, in the same style as `start`/`exit` markers (`tray.js:76`, `tray.js:87`).

## Constraints

- Do not touch `llama-tray.ps1` — out of scope for this task; a separate PR can mirror the change.
- Do not change the existing menu order for `status`, `start`, `stop`, `restart`, `webui`, `log`, `cfg`, `reload`, `exit` — only insert the new submenu plus one separator.
- Do not change the state machine semantics in `tray.js:213-221` (the polling switch); `selectModel()` while running must reuse the existing `stopServer` + `setTimeout(startServer, 800)` sequence so `starting`/`stopping` transitions stay identical to the current Restart flow.
- Do not introduce new npm dependencies — stay on Node stdlib + `systray2`. No `lodash`, no `js-yaml`, no atomic-write libraries; inline the temp-file rename.
- Do not write `config.json` non-atomically — never call `fs.writeFileSync(cfgPath, ...)` directly, because the user keeps the file open in Notepad via the Open config menu.
- Do not change the top-level field names (`serverExe`, `host`, `port`, `autoStart`, `pollSeconds`, `model`, `mmproj`, `extraArgs`) — coexist with them.
- Do not refactor `MENU`/`ORDER`/`idx` into a different shape — extend it. Other static items must keep their current seq_ids so existing `onClick` cases keep working.
- Do not break the no-config-file-yet startup: if `config.json` lacks `models`/`selected`, the tray must still start exactly as today.

## Verification

Manual, against `node node/tray.js` with a console window so you can read stdout while clicking.

- Launch with current `config.json` (no `models[]`) → Model submenu is hidden or shows the "(no models configured)" placeholder; everything else works as before.
- Add `models: [{ id: "qwen-9b", model: "<path>", extraArgs: ["-ngl","99"] }, { id: "phi-3", model: "<other path>" }]` and `selected: "qwen-9b"` → Model submenu shows two items; "qwen-9b" has the check.
- Status `running`, click `phi-3` → tray cycles `running → stopping → stopped → starting → running` within roughly the existing 800 ms gap; `server.log` shows a `select model phi-3` line, then a fresh `=== start ===` block whose printed args reference the new `.gguf`; the check moves to `phi-3`.
- Status `stopped`, click `phi-3` → no spawn, status stays `stopped`, the check moves to `phi-3`, `config.json` on disk now has `"selected": "phi-3"`.
- Click `phi-3` while it is already selected → no log line, no disk write, no restart.
- Edit `config.json` by hand to add a third model entry → click `Reload config` → submenu rebuilds with three entries.
- Per-model `extraArgs` overrides top-level → confirm by reading `=== start ===` line in `server.log` after launch.
- Set `selected: "ghost"` (id not in `models[]`) → server starts using top-level defaults; `server.log` has a warning line; submenu shows no check.
- Kill the tray while it is mid-write of `config.json` (hard to reproduce; instead inspect: temp file pattern is `config.json.tmp`, rename happens last, no half-written `config.json`).
- `cscript //nologo llama-tray.vbs` (production launcher) → behaviour matches the console launch.

## Materials

- `node/tray.js:13` — cfg load
- `node/tray.js:63-99` — `startServer()` (model/mmproj/extraArgs read here)
- `node/tray.js:101-124` — `stopServer(cb)`
- `node/tray.js:127-143` — `MENU` / `ORDER` / `idx`
- `node/tray.js:145-177` — `updateTray()` (the `update-menu` action shape)
- `node/tray.js:192-208` — `onClick` switch
- `node/tray.js:196` — restart sequence to reuse
- `node/tray.js:200-203` — `Reload config` flow
- `node/tray.js:211-222` — polling loop / state machine
- `config.json` — current schema
- `CLAUDE.md` — project conventions, especially the no-build/no-test note
- `.claude/yoke-context.md` — quick stack reference
