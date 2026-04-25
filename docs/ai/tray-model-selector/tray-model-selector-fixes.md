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

