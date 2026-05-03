# Code Review: models-ini-config

## Summary

### Context and goal

The slug migrates per-model parameters out of `config.json` into a hand-edited llama.cpp `--models-preset` INI (`models.ini`), spawning the server with a single-section generated `active.ini` plus `--models-max 1`. The Node tray gains a tiny INI parser/serializer, runtime config validation, an atomic `active.ini` writer, and a live `Model:` line driven by `GET /models`.

### Key code areas for review

1. **`node/tray.js:24-52` `loadCfgAndPreset()`** — runtime validation gate; sets the `cfgValid` boolean that guards every spawn path and (post-fix) the polling loop itself.
2. **`node/tray.js:108-122` `fetchLoadedModel()`** — three-shape JSON tolerance for the router `/models` endpoint plus the `status === 'loaded'` filter with fallback to `entries[0]`.
3. **`node/tray.js:123-178` `startServer()`** — atomic `active.ini` write, new spawn arg list, `=== preset write ===` log line.
4. **`node/tray.js:246-258` reload handler** — `loadCfgAndPreset()` plus a branched reload log that emits `failed` when invalid and `selected=<id> sections=<n>` when valid.
5. **`node/tray.js:343-372` startup block** — both the polling `setInterval` and the initial `testHealth()` are gated on `cfgValid`; an invalid cfg shows a stopped tray with no wasted network work.
6. **`node/ini.js:3-27` `parse()`** — line-based, comment-aware, preserves insertion order via `Map<string, Array<[k,v]>>`.
7. **`node/ini.js:29-54` `serialize()`** — emits `[*]` only when the global section has keys; injects `load-on-startup = true` when absent; `mmprojExistsCheck` defaults to `() => true`.
8. **`config.json`** — exact 7-key shape per the task; `selected` points at `qwen3.6-aggressive`.
9. **`models.ini`** — three sections plus `[*]` defaults, all flags converted to long form.
10. **`llama-tray.ps1:15-26`** — schema guard: detects the post-migration `config.json`, shows a MessageBox steering the user to `llama-tray.vbs`, exits 1 instead of spawning a broken `llama-server.exe -m ''`.
11. **`CLAUDE.md`** — Architecture, Key Files, Config Schema, Models preset, and Non-obvious sections rewritten for the INI flow.

### Complex decisions

1. **`fetchLoadedModel()` JSON shape detection** (`node/tray.js:116-119`) — accepts direct array, `.data`, or `.models`; runs the strict `status === 'loaded'` filter first, falls back to `entries[0]` so the OpenAI-shape response (no `status`) still populates the live `Model:` line. Trade-off: a stale entry that ships `status: 'unloaded'` could leak through if it sits in slot 0, but `--models-max 1` plus the single-section `active.ini` keep that to one entry per spawn.
2. **`getActiveSection(selected)` reads the closure** (`node/tray.js:54-57`) — drops the redundant `preset` parameter that shadowed the module-level binding.
3. **Polling loop gated on `cfgValid`** (`node/tray.js:344`) — earlier the interval fired against `webUrl()` built from `cfg = {}`, swallowing `http://undefined:undefined/health` errors silently. Now the timer never starts when the cfg is invalid; the user sees a stopped tray and a clear log line.
4. **`serialize()` skips an empty `[*]`** (`node/ini.js:38-41`) — emits the global block only when it carries keys; `version = 1` headers no longer arrive followed by a bare `[*]`.
5. **PowerShell schema guard** (`llama-tray.ps1:18-26`) — the migration deliberately leaves `llama-tray.ps1` on the legacy spawn flow, so the guard checks for the absence of `cfg.model` and bails with a MessageBox before reaching the broken `Start-Server`. Trade-off: ASCII-only string (no em-dash) because PowerShell's parser misreads UTF-8-without-BOM bytes as Windows-1252 in `.ps1` files.

### Questions for the reviewer

1. Does the actual llama.cpp router `/models` response on build `b8763` ship `status` per entry, or is it strictly the OpenAI shape? The `entries[0]` fallback covers either case but the strict filter is the better signal when available.
2. With `--models-max 1` strict eviction, should `Reload config` reset `lastLoadedModel` to `null` so the menu does not display the previous-spawn id while the new section warms up?
3. The PowerShell guard checks `cfg.PSObject.Properties['model']` — should it also check for `cfg.PSObject.Properties['presetPath']` to give a more specific error message ("you have the new schema" vs "you have neither")?

### Risks and impact

- **Hard schema cutover**: any user with the legacy `config.json` gets `cfg invalid: missing keys ...` on first launch and the tray refuses to spawn. No automatic migration; the user rewrites `config.json` and creates `models.ini` by hand following CLAUDE.md.
- **Router-mode VRAM pressure**: `--models-max 1` enforces strict eviction on the `qwen3.6-aggressive` 35B section (~12 GB on a RTX 4070). Loading a different model unloads the previous one, which is the intended behavior but means cross-section switches pay a multi-second VRAM-load cost.
- **`active.ini` lingers**: gitignored but persists between sessions. Inspecting it after a spawn is supported and useful for debugging.
- **`llama-tray.ps1` divergence**: the PowerShell launcher no longer keeps feature parity with the Node tray. The schema guard prevents silent failure but PowerShell users lose `--models-preset` until the launcher is mirrored.

### Tests and manual checks

**Auto-tests:**

- The project has no test suite (CLAUDE.md). All verification is manual or programmatic-via-`node -e`.

**Manual scenarios:**

1. Exit the existing tray → relaunch via `cscript //nologo llama-tray.vbs` → `tray/active.ini` appears next to `config.json`; `tray/server.log` shows `=== preset write qwen3.6-aggressive ===` then `=== start ===` with `--models-preset .../active.ini --models-max 1 --host ... --port ...`; status reaches `running`.
2. After ~10 s with the server running → tray menu shows `Model: qwen3.6-aggressive` (sourced from `GET /models`).
3. `curl -X POST http://<host>:<port>/v1/chat/completions -d '{"model":"qwen3.6-aggressive","messages":[{"role":"user","content":"hi"}]}'` → 200 with response generated.
4. Edit `config.json` → set `selected = "nemotron3-Nano-4B"` → click **Reload config** → click **Restart** → tray cycles `running → stopping → stopped → starting → running`; the new `active.ini` holds the Nemotron section; the `Model:` line updates after the next poll.
5. Set `selected = "ghost"` → click **Restart** → status stays `stopped`; `server.log` contains `resolvePreset: 'ghost' not found in ./models.ini`.
6. Run `powershell -ExecutionPolicy Bypass -File llama-tray.ps1` against the post-migration config → MessageBox appears with the steering text; script exits 1; no llama-server is spawned.

### Out of scope

- Full migration of `llama-tray.ps1` to the INI flow (deferred — the schema guard is the bridge until then).
- In-tray clickable model picker (deliberately omitted; CLAUDE.md notes the rationale).
- `presetPath` validation beyond "file exists and parses" (no schema check on per-section keys).

## Commits

| Hash | Description |
| --- | --- |
| `b930ad2` | docs(models-ini-config): add task definition |
| `112662b` | docs(models-ini-config): add implementation plan |
| `72680bc` | chore(models-ini-config): migrate config to native INI preset |
| `8157413` | fix(models-ini-config): drop label lines from models.ini |
| `3b28cf8` | feat(models-ini-config): add INI parser/serializer module |
| `fa2d68c` | feat(models-ini-config): add config validation and preset loader |
| `b4b375f` | feat(models-ini-config): rewrite startServer for --models-preset |
| `449d55b` | feat(models-ini-config): wire Model line to GET /models |
| `fbe62e9` | docs(models-ini-config): update CLAUDE.md for INI preset migration |
| `4ce7a12` | docs(models-ini-config): add execution report |
| `9221fee` | fix(models-ini-config): apply review fixes #1-#8 |

## Changed Files

| File | +/- | Description |
| --- | --- | --- |
| `node/tray.js` | +171/− | New requires; `loadCfgAndPreset`, `getActiveSection`, `fetchLoadedModel`; rewritten `startServer` with atomic `active.ini` write; reload handler with branched log; `cfgValid`-gated polling loop |
| `node/ini.js` | +56/0 | New module: `parse(text)` and `serialize(opts)`; ~50 lines; defaults `mmprojExistsCheck`; skips empty `[*]`; template-literal style |
| `models.ini` | +28/0 | New file: `version = 1`, `[*]` defaults, three model sections |
| `config.json` | +6/-49 | Stripped `model`/`mmproj`/`extraArgs`/`models[]`; added `presetPath`; kept the seven required infrastructure keys |
| `llama-tray.ps1` | +13/0 | Schema-guard MessageBox plus `exit 1` when `cfg.model` is absent |
| `CLAUDE.md` | +45/-23 | Updated Architecture, Key Files, Config Schema; added Models preset section; rewrote Non-obvious for router mode, regenerated `active.ini`, dropped `label`, live `Model:` line, diverged PowerShell launcher |
| `.gitignore` | +1/0 | Added `active.ini` under "Runtime artifacts" |
| `docs/ai/models-ini-config/models-ini-config-task.md` | +137/0 | Task definition |
| `docs/ai/models-ini-config/models-ini-config-plan.md` | +200/0 | Implementation plan |
| `docs/ai/models-ini-config/models-ini-config-report.md` | +87/0 | Execution report |

## Issues Found

| Severity | Score | Category | File:line | Description |
| --- | --- | --- | --- | --- |
| Important | 65 | bugs | `node/tray.js:116-118` | `fetchLoadedModel()` filtered by router-only `status === 'loaded'`; OpenAI-shape responses produced `null` and the live `Model:` line stayed identical to `cfg.selected` |
| Important | 55 | bugs | `llama-tray.ps1:13` | Reading the post-migration `config.json` spawned `llama-server.exe -m ''` with no runtime warning; CLAUDE.md still listed the invocation |
| Minor | 35 | quality | `node/tray.js:345-359` | Polling `setInterval` and initial `testHealth()` ran even when `cfgValid === false`; wasted work against `http://undefined:undefined/health` |
| Minor | 30 | quality | `node/tray.js:54` | `getActiveSection(preset, selected)` parameter shadowed the module-level `preset` |
| Minor | 25 | quality | `node/ini.js:34` | `mmprojExistsCheck` had no default; missing arg threw on the first `mmproj` row |
| Minor | 20 | quality | `node/ini.js:38` | `serialize()` always emitted `[*]` even when both `header` and `globalSection` were empty |
| Minor | 15 | quality | `node/tray.js:249` | Reload log emitted `selected=undefined sections=0` on failed reload — duplicate noise after the root-cause line |
| Minor | 10 | style | `node/ini.js:36-50`, `node/tray.js:124,129,154` | New code used `+` string concatenation; the rest of `tray.js` uses template literals |

## Fixed Issues

| Issue | Commit | Description |
| --- | --- | --- |
| `fetchLoadedModel` strict filter | `9221fee` | Strict `status === 'loaded'` filter first; fall back to `entries[0]` (safe under `--models-max 1`) when no entry matches; comment explains the router-vs-OpenAI tradeoff |
| `llama-tray.ps1` silent failure | `9221fee` | Guard at top: when `cfg.PSObject.Properties['model']` is absent, show a MessageBox steering to `llama-tray.vbs` and `exit 1` (ASCII-only string for PowerShell's parser) |
| Polling loop on invalid cfg | `9221fee` | Wrap both `setInterval` and the initial `testHealth().then(...)` in `if (cfgValid)`; render `updateTray()` once then idle |
| `getActiveSection` parameter shadow | `9221fee` | Drop the parameter; the function reads the module-level `preset` directly |
| `mmprojExistsCheck` default | `9221fee` | `opts.mmprojExistsCheck \|\| (() => true)` |
| Empty `[*]` emission | `9221fee` | Emit `[*]` and its keys only when `globalSection.length > 0` |
| Reload log duplicate noise | `9221fee` | Branch on `cfgValid`: emit `=== reload @ <ISO> failed ===` on failure and `selected=<id> sections=<n>` on success |
| `+` concatenation style | `9221fee` | Convert all new concatenation lines to template literals across `node/tray.js` and `node/ini.js` |

## Skipped Issues

**All found issues were fixed.**

## Recommendations

- Manual verification scenarios 1-6 (Manual scenarios above) need the user's GUI session before merge — especially scenario 2 (live `Model:` line) which was the trigger for review issue #1.
- After scenario 2 confirms the response shape, consider tightening `fetchLoadedModel()` further: if the response has `status` fields, never fall back to `entries[0]`. The current relaxed fallback is defensive but less precise.
- Mirror the INI flow into `llama-tray.ps1` in a follow-up task; the schema guard is the bridge but PowerShell users lose feature parity until that lands.
- `active.ini` is regenerated on every spawn — anyone shipping this repo as a binary distribution should delete the file post-test rather than commit a stale snapshot.
