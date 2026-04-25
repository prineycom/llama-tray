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
