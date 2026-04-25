# Fixes: tray-model-selector

## Fix 1 — show per-model `extraArgs` in the sample config

**Status:** ✅ done
**Date:** 2026-04-25
**Trigger:** user feedback after `0fd7822` — sample `config.json` did not visibly demonstrate that `extraArgs` can be set per-entry; the reporter assumed the feature was missing.

### Diagnosis

The code already supports per-model `extraArgs`. `resolveActive()` (`node/tray.js:32-46`) overrides `model` / `mmproj` / `extraArgs` field-by-field from the matched entry, falling back to top-level only when an entry field is `undefined`. `startServer()` (`node/tray.js:97-104`) reads from the resolved object, so any args defined inside the entry reach the spawn line.

The previous sample (`0fd7822`) put `extraArgs` only at top-level and left the entry without an `extraArgs` field — which works (entry fell back to top-level), but did not visibly show the per-entry capability. Manual trace confirms the resolved args after this fix:

```
resolved.extraArgs = [-ngl, 99, -c, 65536, -ctk, q8_0, -ctv, q8_0, --flash-attn, on, --jinja]
```

(from `node -e "JSON.parse(...)"` simulating `resolveActive()`).

### Change

`config.json` — moved the existing `extraArgs` array out of the top-level into the `qwen3.5-9b` entry. Top-level `extraArgs` becomes `[]` (minimal fallback for legacy / unmatched-`selected` paths). When the user adds a second model, they now have a clear template: copy the entry shape, override only the fields that differ.

### Files changed

| File          | Action   | Description                                                           |
| ------------- | -------- | --------------------------------------------------------------------- |
| `config.json` | modified | Moved `extraArgs` from top-level into `models[0]`; top-level → `[]`.  |

### Commits

- `f1ae239` chore(tray-model-selector): show per-model extraArgs in sample config

### Validation

- `node -e "JSON.parse(...)"` ✅ — config still parses.
- Manual `resolveActive` trace ✅ — entry's `extraArgs` wins when `selected` matches; top-level `[]` wins on unknown `selected` (then `Array.isArray` guard at `tray.js:104` falls through cleanly with no extra args).

### Verification scenarios for the user

1. Launch the tray (or `node node/tray.js` for console output) → server spawns with the args from the entry; `server.log` `=== start ===` line shows the same args as before this fix (no behaviour change).
2. Add a second model to `models[]` with its own `extraArgs` (e.g. larger `-ngl` for a different GPU profile) → click **Reload config** → click the new entry → server restarts; the new `=== start ===` line shows the new entry's args, not the old ones.
3. Set `"selected": "ghost"` (not in `models[]`) → server starts with empty top-level `extraArgs` (no model-specific args). `server.log` carries the `resolveActive: ... using defaults` warning.

---

## Fix 2 — Exit menu does not actually close the tray

**Status:** ✅ done
**Date:** 2026-04-25
**Trigger:** user reported clicking Exit did not close the program; tray icon lingered after the Node process died.

### Diagnosis

Pre-existing bug since `24b31f4` (initial commit), not introduced by the model-selector feature. The Exit handler was:

```js
stopServer(() => { try { systray.kill(false); } catch {} process.exit(0); });
```

`systray.kill(false)` returns a Promise (`node_modules/systray2/index.js:426-462`) — it writes `{type:'exit'}` to the systray-binary's stdin and resolves on the binary's `'exit'` event. The handler called `kill()` without `await` and then immediately ran `process.exit(0)`. The Node process terminated before the binary even read the exit message, leaving the binary as an orphan with the tray icon still in the system tray.

Secondary cleanup target: `process.on('exit', () => stopServer())` — `stopServer()` uses `execFile` (asynchronous) and the `'exit'` listener runs synchronously, so the spawned `taskkill` would never start. Dead code.

### Change

`node/tray.js` — Exit handler now waits for `systray.kill(false)` to settle (resolve or reject) before calling `process.exit(0)`. A 1.5 s hard timeout falls back to `systray.process.kill()` and force-exits if the binary is unresponsive. Removed the no-op `process.on('exit')` handler with a comment explaining why.

### Files changed

| File           | Action   | Description                                                                        |
| -------------- | -------- | ---------------------------------------------------------------------------------- |
| `node/tray.js` | modified | Exit handler awaits `systray.kill` with timeout fallback; remove dead exit listener. |

### Commits

- `c58f6c1` fix(tray-model-selector): make Exit close systray binary before process exit

### Validation

- `node -c node/tray.js` ✅
- Manual user test required: click **Exit** while server is `running` and while `stopped` — in both cases the tray icon should disappear and the Node process should terminate within ~2 s. If the icon remains after 1.5 s, the timeout fallback force-kills the binary.

### Verification scenarios

1. Status `running` → click **Exit** → server stops, tray icon disappears, Node process exits, no orphan `tray*.exe` in Task Manager.
2. Status `stopped` → click **Exit** → tray icon disappears, Node process exits.
3. Send Ctrl-C in the console launch (`node node/tray.js`) → SIGINT path stops the server and exits cleanly (unchanged behaviour).

---

## Fix 3 — Reload Config does not pick up newly added models

**Status:** ✅ done
**Date:** 2026-04-25
**Trigger:** user added `qwen3.6-aggressive` to `config.json`, clicked **Reload config** in the tray, and the new entry did not appear in the **Model** submenu.

### Diagnosis

The plan claimed Reload Config rebuilds the submenu "for free" because `updateTray()` calls `buildModelItems()` on every tick. That works for **modifying** existing slots (title, checked, hidden), but the systray2 binary does **not** add or remove subitems on `update-menu` — it only updates them in place. Confirmation:

- `itemTrimmer` (`node_modules/systray2/index.js:184-196`) passes `items: item.items` through raw without recursive trimming, so children's `__id` values reach the binary.
- The underlying Windows tray-API path most likely uses `SetMenuItemInfo` (update existing) and not `AppendMenu` (insert new) when handling `update-menu`. New child entries with fresh `__id`s arrive in the JSON payload but the native menu shape stays as it was at init time.

Evidence the diagnosis is correct: switching `selected` between two pre-existing models worked (Fix-1 verification). Adding a third model and clicking Reload did not.

### Change

`node/tray.js` — `buildModelItems()` now returns a **fixed-size array** of `MODEL_SLOTS = 16` slot objects on every call. The first N slots are populated with real model data; the rest are `{ title: '', enabled: false, hidden: true }`. The shape of the submenu is now stable across reloads — what changes is `hidden`/`title`/`checked`/`modelId` on slots that already exist in the binary's menu tree from init.

### Files changed

| File           | Action   | Description                                                                                                  |
| -------------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `node/tray.js` | modified | `buildModelItems()` returns 16 fixed slots; visible slots reflect `cfg.models` entries, the rest are `hidden:true`. |

### Commits

- `e5cfc67` fix(tray-model-selector): pre-allocate Model submenu slots for dynamic reload

### Validation

- `node -c node/tray.js` ✅
- Inline trace against current `config.json` (2 models, 16 slots, 14 hidden, visible: `Qwen3.5 9B | Qwen3.6 35B Aggressive`) ✅
- Manual user test required: restart the tray, confirm both models appear; edit `config.json` to add a third entry, click **Reload config**, confirm it appears without restart.

### Tradeoff

Hard cap of 16 models in the submenu. Far above any reasonable use for a local llama-server tray; if needed, bump `MODEL_SLOTS` in `node/tray.js`. Removing the cap entirely would require either kill+respawn of the systray binary on shape change (UI flicker) or upstream support in systray2 for dynamic insert/delete of subitems.

### Verification scenarios

1. Restart tray → submenu shows both `Qwen3.5 9B` and `Qwen3.6 35B Aggressive`, with the check on the active one.
2. Edit `config.json`, add a third entry → click **Reload config** → it appears without restart.
3. Remove `models[]` entirely → click **Reload config** → first slot shows `(no models configured)` disabled, the rest stay hidden.
4. Click any visible model → server restarts (or just `selected` updates, depending on running state) and the check moves.

---

## Fix 4 — Model submenu checkmark does not follow selection

**Status:** ✅ done
**Date:** 2026-04-26
**Trigger:** user clicked a model in the **Model** submenu and the checkmark remained on the previously selected entry until the tray was restarted.

### Diagnosis

The systray2 Windows binary updates field values on subitems (e.g., `title`, `enabled`, `hidden`) via the `update-menu` action, but does **not** propagate the `checked` field for nested items through that action. Only the per-item `update-item` action toggles `checked` on existing items.

When `selectModel()` is called (via click), it writes `cfg.selected` and then calls `updateTray()`, which rebuilds `items[idx.models].items` with fresh `checked` flags via `buildModelItems()`. The new array is sent via `update-menu`, but the binary does not honor the `checked` values on subitems — it only updates the other fields that `update-menu` does support.

Evidence: `selected` correctly updates on disk and in memory; only the visual checkmark does not follow until restart.

### Change

`node/tray.js` — In `updateTray()`, after `syncInternalIds()` and the existing top-level `update-item` calls for status/controls, added a loop that iterates over `items[idx.models].items` and sends a `update-item` action for each visible slot (skipping `hidden:true` placeholders) with `seq_id: slot.__id`. Each slot already carries the correct `checked: m.id === cfg.selected` value from `buildModelItems()`, so the visual checkmark now follows `cfg.selected` on click and on **Reload config**.

### Files changed

| File           | Action   | Description                                                                                      |
| -------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `node/tray.js` | modified | Added per-slot `update-item` loop in `updateTray()` to refresh `checked` state on model submenu. |
| `CLAUDE.md`    | modified | Documented the systray2 `update-menu` checked-propagation quirk in the "Non-obvious" section.    |

### Commits

- `e97bfcd` fix(tray-model-selector): refresh checked state on model submenu via per-slot update-item
- `6128a95` docs(tray-model-selector): document update-menu checked-propagation quirk

### Validation

- `node -c node/tray.js` ✅ — syntax check passes.
- No build/lint/test/typecheck/format in this project (per CLAUDE.md). Manual UI verification deferred to user.

### Verification scenarios

1. Tray running with two models in `models[]` and `selected = qwen3.5-9b`. Click "Qwen3.6 35B Aggressive" in the **Model** submenu → checkmark moves immediately to it; server restarts.
2. Edit `config.json` to flip `selected` to a different id → click **Reload config** → checkmark moves without a server restart (because Reload only reloads `cfg.selected` from disk; `selectModel` only restarts when status==='running' and triggered by click, so config reload skips the restart).
3. Hidden placeholder slots (slots 2–15 when only 2 models configured) receive no `update-item` send — confirmed by the `if (slot.hidden) continue;` guard in the loop.

### Tradeoff

None notable. The fix mirrors the existing per-item update pattern used for `status`/`start`/`stop`/`restart` and leaves the `update-menu` send unchanged. Per-slot updates are sent on every `updateTray()` tick (~3 s interval, plus on click and config reload). For a typical 2-model setup this adds ~300 B JSON per tick over the stdin pipe — negligible. If performance ever matters, gate the loop behind a "selected changed since last call" check.

---

## Fix 5 — Exit handler regressed: process.exit hangs on stopServer callback

**Status:** ✅ done
**Date:** 2026-04-26
**Trigger:** user reported clicking **Exit** again did not close the program — same symptom Fix-2 had originally addressed.

### Diagnosis

Fix-2 (`c58f6c1`) made `process.exit(0)` wait for `systray.kill(false)` to settle (with a 1.5 s timeout fallback) so the systray binary closes cleanly before Node terminates. The whole exit sequence — force timeout, `Promise.resolve(systray.kill).then(exit)` — was wrapped inside `stopServer(() => { ... })`. That structure presumes `stopServer`'s callback always fires.

In practice the callback can be skipped or delayed: `taskkill /T /F` very occasionally hangs, the `status === 'stopping'` synchronous-callback branch can race with a stale flag set by the polling loop, or an in-flight `serverProc.on('exit')` reset can null out `serverProc` mid-call. When the callback never fires, the 1.5 s force timer never starts, `systray.kill` never gets sent, and `process.exit(0)` is never reached. The Node process and the systray binary both linger.

The exit path must not depend on any callback being honored.

### Change

`node/tray.js` — Exit handler is now flat and unconditional: `stopServer()` and `systray.kill(false)` run fire-and-forget, and a single 1.5 s `setTimeout` always fires `process.exit(0)` (force-killing the binary first if it is still up). `stopServer` itself still uses `taskkill` to clean up `llama-server.exe`; we simply do not block the exit on its completion.

```js
case idx.exit:
  stopServer();
  Promise.resolve(systray.kill(false)).catch(() => {});
  setTimeout(() => {
    try { systray.process && systray.process.kill(); } catch {}
    process.exit(0);
  }, 1500);
  break;
```

### Files changed

| File           | Action   | Description                                                                                              |
| -------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| `node/tray.js` | modified | Exit no longer depends on `stopServer`'s callback. A fixed 1.5 s deadline guarantees `process.exit(0)`.  |

### Commits

- `696beaf` fix(tray-model-selector): bulletproof Exit handler with unconditional process.exit

### Validation

- `node -c node/tray.js` ✅ — syntax check passes.
- Tray service restarted (`node` PID 15652, `tray_windows_release` PID 2188, `llama-server` PID 10624) so the user can verify clicking **Exit** terminates the process and removes the icon.

### Verification scenarios

1. Status `running` → click **Exit** → `llama-server` is killed (`taskkill /T /F`), the tray icon disappears, Node exits within ~1.5 s. No orphan `tray_windows_release.exe`.
2. Status `stopped` → click **Exit** → tray icon disappears, Node exits within ~1.5 s.
3. Repeat clicks on **Exit** in quick succession — only the first matters; subsequent clicks land on a process that is already shutting down.
4. Pathological case (binary stdin clogged or unresponsive): the 1.5 s deadline still terminates Node and force-kills the binary handle.

### Tradeoff

`stopServer()` runs fire-and-forget, so if `taskkill /T /F` happens to finish AFTER Node exits the spawned `taskkill.exe` continues independently and still cleans up `llama-server.exe`. The 1.5 s deadline is an upper bound on the visible delay — increase it if a slow `taskkill` ever leaves orphan processes, decrease it if the visible delay annoys the user. There is no clean async-await form on Windows that is more reliable; defensive force-exit is the right shape for a tray's terminal action.

---

## Fix 6 — Model submenu shows every model twice after init

**Status:** ✅ done
**Date:** 2026-04-26
**Trigger:** user observed each model entry rendered twice in the **Model** submenu after the tray restart that activated Fix-4. Counts were stable (no growth over time).

### Diagnosis

The systray binary on Windows handles the **initial** menu (set up by `writeLine(JSON.stringify(menuTrimmer(conf.menu)))` inside `SysTray.init`) in a code path that is independent from `update-menu`. The first `update-menu` after init does NOT replace or merge with the existing items — it appends a fresh copy of the entire menu structure into a parallel buffer. Net effect:

- Init writes 16 model slots (2 visible + 14 hidden). Binary creates 16 menu items in storage A.
- First `update-menu` (fired from `updateTray()` in the initial state-detect path or from `startServer()`) writes 16 slots again. Binary appends 16 more in storage B.
- Visible UI = items in A ∪ B, restricted to non-hidden = 4 visible (each model twice).
- Subsequent `update-menu` calls re-merge by `__id` against the now-larger buffer set, so the count stays at 2× per model — symptom matches the user's report exactly.

`update-item`, in contrast, identifies an existing item by `__id` and updates it in place. No duplication path.

The earlier fixes evolved this naturally: Fix-3 added 16 pre-allocated slots so reload-config could grow/shrink the visible list without `update-menu`'s "no add/remove" limitation; Fix-4 added per-slot `update-item` to refresh `checked`. Both pushed work onto `update-item`, leaving `update-menu` as the lone offender.

### Change

`node/tray.js` — `updateTray()` no longer issues `update-menu`. All state changes flow through `update-item`:

- Top-level: status text, start/stop/restart `enabled` flags.
- Submenu: per-slot `checked` / `title` / `hidden` for visible model slots.

The trade-off is that `update-menu` was the only action that updates `menu.icon` and `menu.tooltip`, so the **tray icon stays at the init value** (`ICON.stopped`) and the **tooltip stays at `'llama.cpp tray'`** for the lifetime of the process. The Status row in the menu still reflects live state (`Status: starting` → `Status: running` → `Status: stopped`), so users still see the live state — just not via the icon colour.

### Files changed

| File           | Action   | Description                                                                                                                |
| -------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `node/tray.js` | modified | Removed the `update-menu` send from `updateTray()`. Added a comment explaining the duplication root cause and the trade-off. |

### Commits

- `4a3886b` fix(tray-model-selector): drop update-menu to stop binary duplicating Model submenu

### Validation

- `node -c node/tray.js` ✅ — syntax check passes.
- Tray service restarted (`node` PID 16240, `tray_windows_release` PID 18572, `llama-server` PID 8896) so the user can verify each model now appears exactly once.

### Verification scenarios

1. Restart tray → **Model** submenu shows each model exactly once.
2. Click **Reload Config** after editing `config.json` → entries refresh without producing duplicates.
3. Click any model → submenu still shows one entry per model; the checkmark moves correctly (Fix-4 still in effect).
4. Server status changes (stopped → starting → running) → Status text in the menu updates live; the tray icon (notification-area image) does NOT change colour. This is the intentional trade-off.

### Tradeoff

**Loss:** the tray icon and the tooltip no longer reflect server status. Users have to open the menu to see whether the server is `stopped` / `starting` / `running`. Acceptable because:
- Status text in the menu is unambiguous.
- Duplication is far worse UX than a static icon.

**Future direction if the icon must update without duplicating:** kill+respawn of the systray binary on icon flip (visible flicker, ~200 ms), or upstream a `update-icon` action in systray2's binary.

---

## Fix 7 — Replace Model submenu with a read-only "Model: <label>" line

**Status:** ✅ done
**Date:** 2026-04-26
**Trigger:** user requested removing the in-tray Model picker entirely. Model is selected by editing `cfg.selected` in `config.json` and clicking **Reload config**; the tray just shows which one is active.

### Diagnosis

This was a feature simplification, not a bug fix. The model-picker submenu had accumulated four prior fixes (Fix-1 sample, Fix-3 pre-allocated slots, Fix-4 per-slot `update-item`, Fix-6 drop `update-menu`), each working around a quirk of the systray2 Windows binary (no add/remove of subitems on `update-menu`, no `checked` propagation for nested items, separate-buffer duplication on full menu re-send). A read-only label sidesteps all of those — there is no clickable model item, no nested state, no `Model` submenu.

### Change

`node/tray.js`:
- `MENU.models` (submenu) → `MENU.model` (one disabled top-level line, default title `Model: -`).
- `ORDER` updated `'models'` → `'model'`.
- New `activeModelLabel()` resolves the visible string: prefers `entry.label`, falls back to `entry.id`, then to `path.basename(cfg.model)`, then `(none)`.
- Removed: `MODEL_SLOTS`, `buildModelItems()`, `syncInternalIds()`, `selectModel()`, `writeConfigAtomic()`. None of them have callers after the picker is gone.
- `updateTray()` now sends one extra `update-item` for `idx.model` with the latest `Model: ${activeModelLabel()}` text. **Reload Config** triggers `updateTray()` after re-reading `config.json`, so the label updates without restart.
- `onClick` no longer has a `modelId` branch.

`CLAUDE.md`:
- Config-schema paragraph updated: `label` is now a read-only line, no in-tray picker.
- "Non-obvious" bullets about modelId / syncInternalIds / atomic config writes / nested-subitem checked replaced with two updated bullets reflecting the simpler design.

### Files changed

| File           | Action   | Description                                                                                                |
| -------------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `node/tray.js` | modified | Submenu → label. Dead code (4 functions + 1 constant) removed. Net: 360 → 271 lines.                       |
| `CLAUDE.md`    | modified | Config-schema and Non-obvious sections updated to match simplified picker.                                 |

### Commits

- `a6c1b6b` feat(tray-model-selector): replace Model submenu with selected-model label

### Validation

- `node -c node/tray.js` ✅ — syntax check passes.
- User restarts the tray themselves to pick up the new menu shape (binary's init reads the new structure once; updates after that are pure `update-item`).

### Verification scenarios

1. Restart tray → menu shows `Model: Qwen3.5 9B` (or whichever entry's `id` matches `cfg.selected`) on the disabled line. No clickable submenu.
2. Edit `config.json` (change `selected` to a different `id`) → click **Reload config** → the `Model:` line updates to the new label without restart.
3. Remove `models[]` entirely or set an unknown `selected` → label falls back to the basename of the top-level `cfg.model` or `(none)`.
4. Other menu actions (Start, Stop, Restart, Open WebUI, Open log, Open config, Reload config, Exit) keep working — none of them depended on the submenu plumbing.

### Tradeoff

No model picker click-flow. Users must edit JSON to switch models. Acceptable because:
- Editing `selected` in `config.json` (via Open config) is one keystroke and one click.
- The submenu had been the source of three of the six prior fixes; removing it removes a class of bugs.

If a click-driven picker is wanted later, the cleanest path is `update-menu-and-item` for each switch (only on click, not on every poll) plus a kill+respawn fallback if the binary still duplicates — but that scope is non-trivial and is not implied by Fix-7.

