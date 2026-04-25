# Code Review: tray-model-selector

## Summary

### Context and goal

A "Model" submenu lets the user switch llama-server models from the tray, persists the choice to `config.json` atomically, and restarts the server only when it was running. The previous spec+quality review (commit `00ba159`) already caught and fixed the three substantive correctness issues; this round looked for anything new.

### Key code areas for review

1. **`node/tray.js:writeConfigAtomic()`** — temp-file rename atomicity on Windows; boolean return for caller-side revert.
2. **`node/tray.js:resolveActive()`** — field-by-field override with top-level fallback; warning path for unknown `selected`.
3. **`node/tray.js:selectModel()`** — state-gated restart; in-memory revert on disk-write failure; ordering of `updateTray()` against `stopServer`.
4. **`node/tray.js:buildModelItems()`** — null-entry guard; `(unnamed)` placeholder with `modelId: undefined`.
5. **`node/tray.js:syncInternalIds()`** — depth-first counter aligned with systray2's `addInternalId`.
6. **`node/tray.js:updateTray()`** — ordering: `buildModelItems()` → `syncInternalIds()` → `sendAction(update-menu)`.

### Complex decisions

1. **`syncInternalIds` counter alignment** (`node/tray.js:214-225`) — systray2's `addInternalId` (node_modules/systray2/index.js:175-183) walks pre-order depth-first with `counter.id` starting at 1, parent assigned before children. `syncInternalIds` uses the same `next++` pre-order walk starting at 1. Patterns are identical, so __ids stay stable for unchanged items and new ones get fresh ids registered before the next `update-menu` reaches the binary.
2. **`writeConfigAtomic` rename on Windows** (`node/tray.js:23`) — `fs.renameSync` calls `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING`. Notepad opens `config.json` with a share that allows replacement, so the rename succeeds even with the file open in the editor — exactly the scenario constraint C-7 targets.
3. **`selectModel` ordering** (`node/tray.js:156-168`) — mutate `cfg.selected`, write, revert on failure, then `updateTray()`, then conditional restart. The order keeps in-memory and on-disk state consistent before any visible UI change or process action.

### Questions for the reviewer

None substantive remain after the previous spec+quality round. The 800 ms `setTimeout` between stop and start is borrowed verbatim from the existing Restart menu item, so the model-switch restart matches the existing UX exactly.

### Risks and impact

- Windows-only, single-user, no network surface beyond the local llama-server, no new npm dependencies. Impact radius is low.
- No automated tests in the project (CLAUDE.md:57). All validation is manual.
- Task 5 (manual UI run) is deferred to the user; the report file enumerates the checklist.

### Tests and manual checks

**Auto-tests:** N/A — project has no test suite, no linter, no formatter, no typechecker.

**Manual scenarios:** see the deferred Task 5 checklist in `tray-model-selector-report.md`. Critical paths:

1. Empty / missing `models[]` → submenu shows the disabled `(no models configured)` placeholder; the rest of the menu is unaffected.
2. Two models in cfg, status `running`, click the inactive one → the tray cycles `running → stopping → stopped → starting → running`; `server.log` shows `=== select model <id> ===` followed by a fresh `=== start ===` block whose args reference the new `.gguf`; the check moves.
3. Status `stopped`/`starting`/`stopping`, click another model → no extra spawn; the in-flight transition completes; the check moves; `config.json` on disk has the new `selected`.
4. Click the already-selected model → no log line, no disk write, no restart.
5. Hand-edit `config.json` to add a third entry → `Reload config` → submenu rebuilds with three entries.
6. `selected: "ghost"` (id absent from `models[]`) → server starts using top-level defaults; `server.log` carries the `resolveActive: ... using defaults` warning.

### Out of scope

- `llama-tray.ps1` — explicitly out of scope per task constraint C-1.
- Runtime duplicate `id` validation — accepted Minor in the prior review (R1 framed `id` uniqueness as a config-schema rule, not a runtime check).
- `resolveActive` warning rate-limiting — accepted Minor in the prior review (task said "write a warning", with no frequency).

## Commits

| Hash      | Description                                                            |
| --------- | ---------------------------------------------------------------------- |
| `345b4f2` | docs(tray-model-selector): add task definition                         |
| `b37485b` | docs(tray-model-selector): add implementation plan                     |
| `f816bd6` | feat(tray-model-selector): add atomic config write and per-model resolution |
| `f6210ec` | feat(tray-model-selector): add Model submenu with dynamic items        |
| `908409f` | feat(tray-model-selector): add selectModel and click dispatch          |
| `8ee8c84` | feat(tray-model-selector): document reload path through updateTray     |
| `00ba159` | fix(tray-model-selector): revert in-memory selected on disk-write failure |
| `fbcc59b` | chore(tray-model-selector): polish                                     |
| `a3ed95d` | docs(tray-model-selector): document models[] schema and dispatch mechanics |
| `b112652` | docs(tray-model-selector): add execution report                        |
| `7683527` | fix(tray-model-selector): correct modelId trim claim in non-obvious notes |

## Changed Files

| File                                                          | +/-       | Description                                                                                                  |
| ------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------ |
| `node/tray.js`                                                | +101 / -5 | `writeConfigAtomic`, `resolveActive`, `selectModel`, `buildModelItems`, `syncInternalIds`; MENU/ORDER/onClick wiring. |
| `CLAUDE.md`                                                   | +13 / -1  | `models[]`/`selected` schema and Non-obvious notes about dispatch and atomic writes.                        |
| `docs/ai/tray-model-selector/tray-model-selector-task.md`     | +118      | Task definition.                                                                                             |
| `docs/ai/tray-model-selector/tray-model-selector-plan.md`     | +163      | Implementation plan.                                                                                         |
| `docs/ai/tray-model-selector/tray-model-selector-report.md`   | +76       | Execution report.                                                                                            |

## Issues Found

| Severity | Score | Category | File:line       | Description                                                                                                                                                          |
| -------- | ----- | -------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Minor    | 30    | docs     | `CLAUDE.md:109` | The Non-obvious note claimed `itemTrimmer` strips `modelId` so the binary never sees it. Actually `menuTrimmer` only trims top-level items; child `modelId` keys reach the binary, which ignores unknown keys. |

## Fixed Issues

| Issue                                       | Commit    | Description                                                                                                            |
| ------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE.md:109` `modelId` trim overstatement | `7683527` | Rewrote the note to state that `modelId` reaches the binary as an extra JSON key and is harmless because the binary ignores unknown keys. |

## Skipped Issues

> All found issues were fixed.

## Recommendations

- Manual Task 5 walkthrough is the final gate — run the checklist in `tray-model-selector-report.md` against both `node node/tray.js` (console launch) and `cscript //nologo llama-tray.vbs` (production launch).
- After confirming, the tree is clean for `/yoke:gp` (push) when a remote is configured.
