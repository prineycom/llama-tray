# Tray model selector — implementation plan

**Task:** docs/ai/tray-model-selector/tray-model-selector-task.md
**Complexity:** medium
**Mode:** inline
**Parallel:** false

## Design decisions

### DD-1: Click dispatch for model entries — `action.item.modelId`

**Decision:** Tag each model menu item with a custom `modelId` field; route clicks via `action.item.modelId` in the `onClick` handler.
**Rationale:** systray2 stores each item in `internalIdMap` (`node/node_modules/systray2/index.js:175-183`); on click, `internalIdMap.get(action.__id)` returns the original JS object, then `index.js:352-353` runs `action.item = Object.assign(item, action.item)` — it mutates the stored item with the binary's returned fields and assigns to `action.item`. Custom fields such as `modelId` are untouched because the binary never echoes them back; `itemTrimmer` (`index.js:184-196`) strips them only when serialising to the binary, so the binary is unaffected. This avoids reliance on `seq_id` semantics for nested items, which the existing top-level dispatch (`node/tray.js:192-208`) does not exercise.
**Alternative:** Map nested seq_ids via arithmetic on the parent's index. Rejected — fragile, dependent on systray2's binary protocol, breaks if menu order changes.

### DD-2: Resolution — lazy at spawn time

**Decision:** `resolveActive()` runs inside `startServer()` each spawn, returning `{ model, mmproj, extraArgs }` from the active models[] entry overlaid on top-level defaults.
**Rationale:** Matches the existing pattern — `cfg.model` / `cfg.mmproj` / `cfg.extraArgs` are read at spawn (`node/tray.js:68-74`), not cached. One source of truth; no resolved-cache to invalidate when `cfg.selected` changes.
**Alternative:** Eager resolution into a `cfg.active` field at config load. Rejected — extra mutation surface, drifts from the existing read-at-spawn pattern.

### DD-3: Atomic config persistence — temp file + `fs.renameSync`

**Decision:** New `writeConfigAtomic(cfg)` helper writes to `<cfgPath>.tmp` then `fs.renameSync(tmpPath, cfgPath)`.
**Rationale:** The user may keep `config.json` open in Notepad via the `Open config` menu (`node/tray.js:199`); a kill mid-write of a direct `fs.writeFileSync` corrupts the file. `rename` is atomic on Windows when source and target are on the same volume. Uses Node stdlib only (constraint: no new deps).
**Alternative:** Direct `fs.writeFileSync(cfgPath, ...)`. Rejected — task constraint forbids it.

### DD-4: Empty/missing `models[]` — disabled placeholder

**Decision:** When `cfg.models` is absent or empty, render the submenu with one disabled child titled `(no models configured)`.
**Rationale:** Discoverable — the user sees the menu exists and is empty. Consistent with how `start`/`stop` are visually disabled rather than hidden (`node/tray.js:157-159`). The task file (R9) leaves this to implementer's choice.
**Alternative:** Hide the parent entirely. Rejected — silent absence makes the feature undiscoverable when `cfg.models` is missing.

### DD-5: Submenu position — between `reload` and `sep3`

**Decision:** Insert `models` and one new separator `sepM` into `ORDER` between `reload` and `sep3`.
**Rationale:** Per task requirement R3 (above `Exit`). Keeps existing seq_ids stable for `status`, `start`, `stop`, `restart`, `webui`, `log`, `cfg`, `reload`, `exit` — only the trailing items shift, and those are dispatched via the `idx` map which auto-recomputes (`tray.js:143`). Constraint: do not refactor `MENU`/`ORDER` shape.
**Alternative:** Append at the end after `exit`. Rejected — `Exit` should remain the bottom-most action.

### DD-6: Selection persistence — write before stop+restart

**Decision:** `selectModel(id)` writes `config.json` first, then triggers `stopServer(() => setTimeout(startServer, 800))` if status was `running`.
**Rationale:** Persistence reflects the user's intent regardless of whether the restart succeeds. If `llama-server.exe` fails to spawn the new model, the polling loop transitions to `stopped`, but `cfg.selected` on disk is already updated and `Start server` will use the new entry. Mirrors task requirements R4 + R5.
**Alternative:** Restart first, persist on success. Rejected — inconsistent state if start fails.

### DD-7: Mode = inline

**Decision:** Sequential single-thread execution; no sub-agents.
**Rationale:** All tasks edit a single ~240-line file (`node/tray.js`). Heavy file intersection means parallel sub-agents would conflict on every commit. Each task is small (S/M) and benefits from full file context carried across steps. Routing rules row 5 (medium, some intersection) recommends mixed parallelism, but for *heavy* one-file intersection the natural mode is inline.
**Alternative:** sub-agents sequential. Rejected — re-reading the same 240-line file per sub-agent adds overhead without context-isolation benefit.

## Tasks

### Task 1: Add atomic config write + per-model resolution

- **Files:** `node/tray.js` (edit — add helpers, refactor `startServer` args block)
- **Depends on:** none
- **Scope:** S
- **What:** Add `writeConfigAtomic(newCfg)` and `resolveActive()`. Rewrite the args block in `startServer()` (`tray.js:68-74`) to read `model`/`mmproj`/`extraArgs` from `resolveActive()` instead of `cfg`.
- **How:**
  - `writeConfigAtomic`: `fs.writeFileSync(cfgPath + '.tmp', JSON.stringify(newCfg, null, 2))` then `fs.renameSync(cfgPath + '.tmp', cfgPath)`. Wrap in try/catch; on error log to `logStream`.
  - `resolveActive()`: if `Array.isArray(cfg.models)` and `cfg.selected`, find entry by `id`. For `model`/`mmproj`/`extraArgs`, use entry value when defined, else fall back to top-level. If no entry matches, return top-level fields and append a single warning line to `logStream` (`resolveActive: selected '<id>' not found in models[], using defaults`). If `cfg.models` is missing or empty, return top-level fields silently.
  - `startServer()` args block: replace `'-m', cfg.model` / `cfg.mmproj` / `cfg.extraArgs` with values from a single `const active = resolveActive();`.
- **Context:** `node/tray.js:13` (cfg load), `node/tray.js:63-99` (startServer), `node/tray.js:73-74` (mmproj + extraArgs guards to preserve), `node/tray.js:17` (logStream).
- **Verify:** Launch `node node/tray.js` with the existing `config.json` (no `models[]`) — the `server.log` `=== start ===` line shows the same args as before this task.

### Task 2: Add Models submenu to the tray

- **Files:** `node/tray.js` (edit — extend `MENU`/`ORDER`, extend `updateTray`)
- **Depends on:** Task 1
- **Scope:** M
- **What:** Insert a `models` parent and a `sepM` separator into `MENU`/`ORDER` between `reload` and `sep3`. Build the parent's `items[]` from `cfg.models` at startup, with one entry per model carrying a `modelId` custom field, a `title` from `label || id`, and `checked: id === cfg.selected`. Extend `updateTray()` so that the `update-menu` action rebuilds the submenu's items[] each tick (titles + checked + enabled).
- **How:**
  - Add to `MENU`: `models: { title: 'Model', enabled: true }`, `sepM: { title: '-' }`.
  - `ORDER` becomes `['status','sep1','start','stop','restart','sep2','webui','log','cfg','reload','sepM','models','sep3','exit']`.
  - Add a `buildModelItems()` helper that returns the children array. When `cfg.models` is absent/empty, return `[{ title: '(no models configured)', enabled: false }]` (DD-4).
  - In the static `items` build (`tray.js:142`), set `items[idx.models].items = buildModelItems()`.
  - In `updateTray()`, *inside* the `update-menu` branch and *before* the spread, reassign `items[idx.models].items = buildModelItems()` so that titles/checked/enabled refresh on every tick — including after `Reload config`. This makes Task 4's reload behaviour work for free.
- **Context:** `node/tray.js:127-143` (MENU/ORDER/idx), `node/tray.js:145-177` (updateTray, especially the update-menu action), `node/node_modules/systray2/index.js:184-196` (itemTrimmer — note custom fields are stripped at the binary boundary; safe).
- **Verify:** Add a `models` array with two entries and `selected` to `config.json`; launch `node node/tray.js`; the tray shows a `Model` submenu with both entries, the matching one is checked. Other menu items work unchanged (Start/Stop/Restart/Reload/Open WebUI/Open log/Open config/Exit).

### Task 3: Wire model click → `selectModel(id)`

- **Files:** `node/tray.js` (edit — add `selectModel`, extend `onClick`)
- **Depends on:** Task 2
- **Scope:** M
- **What:** Add `selectModel(id)`: no-op if `id === cfg.selected`; otherwise mutate `cfg.selected`, call `writeConfigAtomic(cfg)`, append `=== select model <id> @ <ISO> ===` to `logStream`, then call `updateTray()`. If `status === 'running'`, also call `stopServer(() => setTimeout(startServer, 800))`. Extend the `onClick` handler so that when `action.item && action.item.modelId` is set, it dispatches to `selectModel(action.item.modelId)` and returns before the existing `seq_id` switch.
- **How:**
  - Place `selectModel` next to `startServer` / `stopServer` in the lifecycle block.
  - In the existing `onClick` (`tray.js:192-208`), guard at the top: `if (action.item && action.item.modelId) { selectModel(action.item.modelId); return; }`.
  - Reuse the restart pattern from `tray.js:196`: `stopServer(() => setTimeout(startServer, 800))`. After restart triggers, the polling loop drives the state machine — no extra `updateTray` call is needed beyond what `selectModel` already does.
  - Log line format matches existing markers (`tray.js:76` start, `tray.js:87` exit).
- **Context:** `node/tray.js:63-99` (startServer), `node/tray.js:101-124` (stopServer), `node/tray.js:192-208` (onClick), `node/tray.js:196` (restart sequence to reuse), `node/tray.js:76` and `:87` (log line style).
- **Verify:**
  - Launch tray with two models in cfg, status `running` → click the inactive model → tray cycles `running → stopping → stopped → starting → running` within ~2 s; `server.log` shows the `=== select model ===` line followed by a fresh `=== start ===` block whose args reference the new `.gguf`; the check moves.
  - Status `stopped` → click the inactive model → no spawn, status stays `stopped`, the check moves, `config.json` on disk has the new `selected`.
  - Status `starting` (mid-spawn) → click the inactive model → no extra spawn, current `starting` transition continues to `running` with the *old* model, the check moves, `config.json` updates. (Edge case for R5.)
  - Status `stopping` (mid-stop) → click the inactive model → no spawn, the in-flight stop completes, the check moves, `config.json` updates. (Edge case for R5.)
  - Click the already-checked model → no log line, no disk write, no restart.

### Task 4: Reload Config rebuilds the submenu + empty handling

- **Files:** `node/tray.js` (edit — extend `Reload config`)
- **Depends on:** Task 3
- **Scope:** S
- **What:** Verify `Reload config` (`tray.js:200-203`) refreshes the submenu when `cfg` changes. If Task 2's `buildModelItems()` is called every tick and the submenu already rebuilds, the only addition here is a deliberate test pass and any fix needed for the empty-models edge case.
- **How:**
  - Confirm that `updateTray()` calls `buildModelItems()` on every render (it does after Task 2). `Reload config` already calls `updateTray()` (`tray.js:202`), so the submenu rebuilds for free. Add an inline comment at `tray.js:200-203` noting the submenu refreshes via `updateTray() → buildModelItems()`.
  - Verify the empty-cases path: with `cfg.models` set, then deleted from disk, `Reload config` flips the submenu to the disabled `(no models configured)` placeholder. If `buildModelItems()` does not re-run on reload (because `items[idx.models].items` was set once at startup, line 142), update `updateTray()` to assign `items[idx.models].items = buildModelItems()` *before* it sends the `update-menu` action so the new items reach the binary.
- **Context:** the `Reload config` case in `onClick` (function reference — exact line shifts after Task 2 inserts `models`/`sepM`), Task 2's `buildModelItems()` and the `update-menu` action shape, `node/node_modules/systray2/index.js:393-399` (sendAction update-menu re-trims items).
- **Verify:**
  - Edit `config.json` by hand to add a third model → click `Reload config` → submenu now shows three entries.
  - Edit `config.json` to remove `models[]` and `selected` → click `Reload config` → submenu shows the disabled `(no models configured)` placeholder; the rest of the menu still works.
  - Edit `config.json` to set `selected: "ghost"` (id not in `models[]`) → click `Reload config` → no check on any model entry; `server.log` shows the `resolveActive: selected 'ghost' not found in models[], using defaults` warning the next time the server starts.

### Task 5: Validation

- **Files:** —
- **Depends on:** Task 1, Task 2, Task 3, Task 4
- **Scope:** S
- **What:** Walk every Verification bullet in `docs/ai/tray-model-selector/tray-model-selector-task.md`. Confirm no regressions on Status / Start server / Stop server / Restart / Open WebUI / Open log / Open config / Reload config / Exit. Run once via console (`node node/tray.js`) and once via the production VBS launcher (`cscript //nologo llama-tray.vbs`).
- **Context:** task file `## Verification` section.
- **Verify:** Every bullet in the task file's Verification section observed and confirmed; `server.log` and `config.json` inspected for atomic writes (no `config.json.tmp` left behind, no half-written JSON).

## Execution

- **Mode:** inline
- **Parallel:** false
- **Reasoning:** All implementation tasks edit one file (`node/tray.js`, ~240 lines); heavy file intersection rules out parallelism. Inline keeps full file context across steps.
- **Order:**
  Task 1 → Task 2 → Task 3 → Task 4 → Task 5

## Verification

Manual, against `node node/tray.js` with a console window so you can read stdout while clicking.

- Launch with current `config.json` (no `models[]`) → Model submenu is hidden or shows the "(no models configured)" placeholder; everything else works as before.
- Add `models: [{ id: "qwen-9b", model: "<path>", extraArgs: ["-ngl","99"] }, { id: "phi-3", model: "<other path>" }]` and `selected: "qwen-9b"` → Model submenu shows two items; "qwen-9b" has the check.
- Status `running`, click `phi-3` → tray cycles `running → stopping → stopped → starting → running` within roughly the existing 800 ms gap; `server.log` shows a `select model phi-3` line, then a fresh `=== start ===` block whose printed args reference the new `.gguf`; the check moves to `phi-3`.
- Status `stopped`, click `phi-3` → no spawn, status stays `stopped`, the check moves to `phi-3`, `config.json` on disk now has `"selected": "phi-3"`.
- Click `phi-3` while it is already selected → no log line, no disk write, no restart.
- Edit `config.json` by hand to add a third model entry → click `Reload config` → submenu rebuilds with three entries.
- Per-model `extraArgs` overrides top-level → confirm by reading the `=== start ===` line in `server.log` after launch.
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
- `node/node_modules/systray2/index.js:175-196` — `addInternalId` and `itemTrimmer`
- `node/node_modules/systray2/index.js:341-364` — `onClick` action enrichment
- `config.json` — current schema
- `CLAUDE.md` — project conventions, especially the no-build/no-test note
- `.claude/yoke-context.md` — quick stack reference
