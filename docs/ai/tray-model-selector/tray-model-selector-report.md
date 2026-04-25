# Report: tray-model-selector

**Plan:** docs/ai/tray-model-selector/tray-model-selector-plan.md
**Mode:** inline
**Status:** ⚠️ partial — Task 5 (manual UI validation) deferred to user

## Tasks

| #   | Task                                                  | Status        | Commit    | Concerns                                |
| --- | ----------------------------------------------------- | ------------- | --------- | --------------------------------------- |
| 1   | Add atomic config write + per-model resolution        | ✅ DONE       | `f816bd6` | —                                       |
| 2   | Add Models submenu to the tray                        | ✅ DONE       | `f6210ec` | —                                       |
| 3   | Wire model click → `selectModel(id)`                  | ✅ DONE       | `908409f` | —                                       |
| 4   | Reload Config rebuilds the submenu + empty handling   | ✅ DONE       | `8ee8c84` | —                                       |
| —   | Review fixes (atomicity revert, comment, UI feedback) | ✅ DONE       | `00ba159` | from spec+quality review (3 Important)  |
| 5   | Validation (manual UI)                                | ⏭️ DEFERRED  | —         | requires Windows tray runtime — user    |

## Post-implementation

| Step          | Status                              | Commit    |
| ------------- | ----------------------------------- | --------- |
| Polish        | ✅ done (1 simplification)          | `fbcc59b` |
| Validate      | ✅ pass (`node -c` syntax + JSON)   | —         |
| Documentation | ✅ done (CLAUDE.md schema + notes)  | `a3ed95d` |
| Format        | ⏭️ skipped — no formatter in repo  | —         |

## Spec + quality review

Verdict: PASS_WITH_CONCERNS — all 10 Requirements (R1–R10) covered, all task constraints honoured. Three Important findings from the reviewer were fixed in `00ba159`:

1. `selectModel` now calls `updateTray()` immediately so the check mark moves on click instead of waiting for `stopServer`'s internal updateTray.
2. `writeConfigAtomic` now returns a boolean; `selectModel` reverts the in-memory `cfg.selected` if the disk write fails, eliminating the in-memory/on-disk divergence the reviewer flagged.
3. The `syncInternalIds` comment was tightened to reflect that systray2's init handles the initial assignment correctly and the helper exists only to cover the post-`Reload config` shape-change case.

Three Minor findings were left as-is (acceptable per task wording): warning fires every spawn for a stale `selected` (matches "write a warning" requirement); duplicate `id` validation is a config-schema rule not a runtime check; tmp-file cleanup logic is already correct.

## Validation

- `node -c node/tray.js` ✅ — syntax OK after every commit
- `node -e "JSON.parse(...config.json...)"` ✅ — config still parses
- lint / type-check / test / build — N/A (project has none — see `CLAUDE.md`)

## Manual UI validation (Task 5 — deferred)

The user must walk these checks against `node node/tray.js` (console launch) and `cscript //nologo llama-tray.vbs` (production launch):

- Launch with current `config.json` (no `models[]`) → Model submenu shows the disabled `(no models configured)` placeholder; everything else works as before.
- Add `models: [{ "id": "qwen-9b", "model": "<path>", "extraArgs": ["-ngl","99"] }, { "id": "phi-3", "model": "<other path>" }]` and `"selected": "qwen-9b"` → Model submenu shows two items; "qwen-9b" has the check.
- Status `running`, click `phi-3` → tray cycles `running → stopping → stopped → starting → running` within ~2 s; `server.log` shows `=== select model phi-3 ===` followed by a fresh `=== start ===` block whose printed args reference the new `.gguf`; the check moves to `phi-3`.
- Status `stopped`, click `phi-3` → no spawn, status stays `stopped`, the check moves, `config.json` on disk has `"selected": "phi-3"`.
- Status `starting` or `stopping` (mid-transition), click `phi-3` → no extra spawn; the in-flight transition completes naturally; the check moves and `config.json` updates.
- Click `phi-3` while it is already selected → no log line, no disk write, no restart.
- Edit `config.json` by hand to add a third entry → click `Reload config` → submenu shows three entries.
- Set `"selected": "ghost"` (id absent from `models[]`) → server starts using top-level defaults; `server.log` carries the `resolveActive: selected 'ghost' not found in models[], using defaults` warning.
- Per-model `extraArgs` overrides top-level → confirm via the `=== start ===` line in `server.log`.
- No `config.json.tmp` left behind after any selection.

## Changes summary

| File                                                          | Action   | Description                                                                                                                          |
| ------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `node/tray.js`                                                | modified | Added `writeConfigAtomic`, `resolveActive`, `selectModel`, `buildModelItems`, `syncInternalIds`; extended `MENU`/`ORDER`/`updateTray`/`onClick`. |
| `CLAUDE.md`                                                   | modified | Documented `models[]`/`selected` schema and the `modelId`-based dispatch / atomic-write mechanics under Non-obvious.                 |
| `docs/ai/tray-model-selector/tray-model-selector-task.md`     | created  | (earlier in flow) Task definition.                                                                                                   |
| `docs/ai/tray-model-selector/tray-model-selector-plan.md`     | created  | (earlier in flow) Implementation plan.                                                                                               |
| `docs/ai/tray-model-selector/tray-model-selector-report.md`   | created  | This report.                                                                                                                         |

## Commits

- `f816bd6` feat(tray-model-selector): add atomic config write and per-model resolution
- `f6210ec` feat(tray-model-selector): add Model submenu with dynamic items
- `908409f` feat(tray-model-selector): add selectModel and click dispatch
- `8ee8c84` feat(tray-model-selector): document reload path through updateTray
- `00ba159` fix(tray-model-selector): revert in-memory selected on disk-write failure
- `fbcc59b` chore(tray-model-selector): polish
- `a3ed95d` docs(tray-model-selector): document models[] schema and dispatch mechanics
