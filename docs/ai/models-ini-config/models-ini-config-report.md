# Report: models-ini-config

**Plan:** docs/ai/models-ini-config/models-ini-config-plan.md
**Mode:** sub-agents
**Status:** ✅ complete

## Tasks

| # | Task | Status | Commit | Concerns |
| --- | --- | --- | --- | --- |
| 1 | Migrate config files and gitignore | ✅ DONE | `72680bc` | sub-agent shipped `label = ...` lines into `models.ini` despite the task constraint; orchestrator fixed in `8157413` |
| 2 | Add INI parser/serializer module | ✅ DONE | `3b28cf8` | — |
| 3 | Add config validation and preset loader | ✅ DONE | `fa2d68c` | by design, leaves `startServer()` body broken until Task 4 lands |
| 4 | Rewrite `startServer()` and Reload config | ✅ DONE | `b4b375f` | — |
| 5 | Add `fetchLoadedModel()` and wire `Model:` line | ✅ DONE | `449d55b` | — |
| 6 | Validation | ⚠️ DONE_WITH_CONCERNS | — | live tray UI, model load, and `cscript` launcher need user manual confirmation — see Validation |

## Post-implementation

| Step | Status | Commit |
| --- | --- | --- |
| Polish | ✅ no actionable issues | — |
| Validate | ✅ `node --check` + dry-run + scenario simulation pass; no lint/types/tests in project | — |
| Documentation | ✅ done | `fbe62e9` |
| Format | ✅ N/A — no formatter configured | — |

## Concerns

### Task 1: Migrate config files and gitignore

The sub-agent included `label = "Qwen3.5 9B"` (and equivalents) in `models.ini`. Per the task constraint "the label concept disappears: section names become the visible model identifier" and llama-server's INI semantics (keys map to CLI flags; `--label` is not a flag — only `-a, --alias`), `label` lines would surface as unknown-flag errors at server boot. Orchestrator removed them in commit `8157413`.

### Task 3: Add config validation and preset loader

By design, this task removed `resolveActive()` while leaving `startServer()`'s spawn body intact (now reading deleted fields like `cfg.model` / `cfg.extraArgs`). The agent added a `cfgValid` early-return guard so manual Start clicks log and bail rather than crash, but autoStart from a valid `config.json` would still hit the broken spawn path. Task 4 closed the gap immediately.

### Task 6: Validation — needs user confirmation

The following Verification scenarios from the task file need a Windows GUI session and were NOT exercised autonomously:

- Tray menu shows `Model: <id>` after the server reaches `running`
- `curl http://<host>:<port>/v1/chat/completions` returns 200 with a generated response (requires the model to actually load — minutes for the 35B-aggressive section)
- Edit `selected`, click Reload + Restart, watch the tray cycle and the `Model:` line update
- `cscript //nologo llama-tray.vbs` (production launcher) — behaviour matches the console launch
- Atomic-write durability under kill-mid-spawn

The user's pre-existing tray was running on port 8080 (PID 23148, ~20 GB working set, the qwen3.6-aggressive build) throughout this run; the orchestrator did not disturb it.

## Validation

| Check | Result |
| --- | --- |
| `node --check node/tray.js` | ✅ syntax OK |
| `node --check node/ini.js` | ✅ syntax OK |
| `config.json` keys | ✅ exactly the 7 required (`autoStart`, `host`, `pollSeconds`, `port`, `presetPath`, `selected`, `serverExe`); 0 extras |
| `models.ini` parse | ✅ sections `*, qwen3.5-9b, qwen3.6-aggressive, nemotron3-Nano-4B`; header `version` |
| `getActiveSection(preset, cfg.selected)` | ✅ resolves `qwen3.6-aggressive` |
| Generated `active.ini` shape | ✅ starts with `version = 1`; contains `[*]` and `[qwen3.6-aggressive]`; ends with `load-on-startup = true` |
| Spawn arg shape (would be) | ✅ `--models-preset E:/AI/llama.cpp/tray/active.ini --models-max 1 --host 0.0.0.0 --port 8080` |
| Missing-key path | ✅ removing `selected` produces `missing: ['selected']` |
| Unknown-section path | ✅ `preset.sections.get('ghost')` → `undefined`; `startServer()` early-returns with `resolvePreset: 'ghost' not found in ./models.ini` log |
| Comments and blank lines | ✅ `;` and `#` lines skipped; duplicate `[*]` blocks merge in insertion order |
| `mmproj` filtering | ✅ when `mmprojExistsCheck` returns false, the row is dropped and `log` receives `'mmproj missing: <path> — disabling multimodal'` |
| Missing INI file | ✅ `loadCfgAndPreset()` catches `ENOENT`, logs `models.ini error: ...`, sets `cfgValid = false` |
| `.gitignore` | ✅ `active.ini` and `active.ini.tmp` ignored; `models.ini` tracked |
| `fetchLoadedModel` shape parsing | ✅ direct array, `.data[]`, and `.models[]` shapes all return the first `status === 'loaded'` entry's id |

## Changes summary

| File | Action | Description |
| --- | --- | --- |
| `config.json` | rewritten | Stripped `model`, `mmproj`, `extraArgs`, `models[]`; added `presetPath`; kept the seven required infrastructure keys |
| `models.ini` | created | llama.cpp native INI preset; `[*]` defaults plus three model sections (`qwen3.5-9b`, `qwen3.6-aggressive`, `nemotron3-Nano-4B`); converts every prior `extraArgs` flag to its long-form INI key |
| `.gitignore` | edited | Added `active.ini` under "Runtime artifacts" (existing `*.tmp` glob already covers `active.ini.tmp`) |
| `node/ini.js` | created | `parse(text)` + `serialize(opts)`; line-based, ~50 lines; mmproj-existence filter; appends `load-on-startup = true` when absent |
| `node/tray.js` | edited | `loadCfgAndPreset()`, `getActiveSection()`, `fetchLoadedModel()`; rewrote `startServer()` for `--models-preset --models-max 1` with atomic `active.ini` write; rewrote `Reload config` handler; new `=== preset write ===` and `=== reload @ ... ===` log lines; `Model:` line live-sourced from `GET /models` |
| `CLAUDE.md` | edited | Updated Architecture, Key Files, Config Schema; added Models preset section; rewrote Non-obvious to flag router-mode behavior, `active.ini` regeneration, dropped `label`, live `Model:` line, and the diverged PowerShell implementation |

## Commits

- `72680bc` chore(models-ini-config): migrate config to native INI preset
- `8157413` fix(models-ini-config): drop label lines from models.ini
- `3b28cf8` feat(models-ini-config): add INI parser/serializer module
- `fa2d68c` feat(models-ini-config): add config validation and preset loader
- `b4b375f` feat(models-ini-config): rewrite startServer for --models-preset
- `449d55b` feat(models-ini-config): wire Model line to GET /models
- `fbe62e9` docs(models-ini-config): update CLAUDE.md for INI preset migration
