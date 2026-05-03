# Migrate model parameters to llama.cpp `--models-preset` INI

**Slug:** models-ini-config
**Ticket:** —
**Complexity:** medium
**Type:** general

## Task

Move per-model parameters out of `config.json` into a hand-edited `models.ini` (llama.cpp's native preset format) and spawn `llama-server.exe` with `--models-preset <generated.ini> --models-max 1`, where the generated file holds only the section named by `cfg.selected`.

## Context

### Area architecture

Today the tray reads everything from `config.json` and assembles CLI args at spawn:

```
config.json
  ├─ model, mmproj, extraArgs        ── top-level defaults
  └─ models[] + selected             ── per-entry override
                  │
       resolveActive() (node/tray.js:19-33)
                  │
                  ▼
       startServer() builds args  (node/tray.js:90-127)
                  │
                  ▼
   spawn(serverExe, ['-m', model, '--host', host, '--port', port, ...extraArgs])
```

llama-server (build `b8763`) supports `--models-preset PATH` (env `LLAMA_ARG_MODELS_PRESET`). The flag activates **router mode**: the server reads model definitions from an INI file. Each `[section]` becomes a model id, plus an optional `[*]` global section. Keys map to llama-server CLI flags without the `--` prefix (`model`, `ctx-size`, `n-gpu-layers`, `cache-type-k`, `flash-attn`, `jinja`, …). Two preset-only keys exist: `load-on-startup` and `stop-timeout`. Precedence: CLI args > section keys > `[*]` keys.

After this change:

```
models.ini  (canonical, hand-edited)
  ├─ [*]                       ── shared defaults
  ├─ [qwen3.5-9b]              ── one section per model
  ├─ [qwen3.6-aggressive]
  └─ [nemotron3-Nano-4B]
                  │
        readPreset() picks cfg.selected
                  │
                  ▼
       writeActiveIni(active.ini)   ── single-section INI + load-on-startup = true
                  │
                  ▼
   spawn(serverExe, ['--models-preset', active.ini, '--models-max', '1',
                     '--host', host, '--port', port])
```

`config.json` keeps only infrastructure: `serverExe`, `host`, `port`, `autoStart`, `pollSeconds`, `presetPath`, `selected`. The fields `model`, `mmproj`, `extraArgs`, and `models[]` move out.

### Files to change

- `node/tray.js:13` — load `cfg`; on first read, validate the new schema (`presetPath`, `selected` present)
- `node/tray.js:19-33` — replace `resolveActive()` with `readPreset(presetPath)` and `resolveSection(preset, selected)`
- `node/tray.js:35-44` — `activeModelLabel()` returns `cfg.selected` (or `(none)` when absent)
- `node/tray.js:79-87` — extend the `testHealth()` companion: add `fetchLoadedModel()` calling `GET /models`, parse the loaded entry, cache it for the `Model:` menu line
- `node/tray.js:90-127` — `startServer()` writes `active.ini` next to `config.json` then spawns with `--models-preset` + `--models-max 1`; drop the old `-m` / `--mmproj` / `extraArgs` assembly
- `node/tray.js:286-307` — the polling loop calls `fetchLoadedModel()` once per tick when `status === 'running'` and updates the `Model:` line
- `config.json` — strip `model`, `mmproj`, `extraArgs`, `models[]`; add `presetPath: "./models.ini"`; keep `selected`
- `tray/models.ini` — **new file**, the hand-edited canonical preset with one section per model in the current `models[]`
- `tray/.gitignore` (or per-file in repo root) — ignore the generated `tray/active.ini` so it stays out of commits

### Patterns to reuse

- Atomic write idiom from `tray-model-selector` (Fix-1, `tray-model-selector-fixes.md`): write to `<file>.tmp`, then `fs.renameSync` — apply to `active.ini` so a half-written file never reaches the server.
- `Reload config` flow (`node/tray.js:195-198`) — extend it to re-read `models.ini` alongside `config.json`; the idiom (`try { ... } catch { logStream.write(...) }`) carries over verbatim.
- Logging convention `=== <verb> <subject> @ <ISO timestamp> ===` (`node/tray.js:104`, `tray.js:115`) — emit `=== preset write <selected> @ ... ===` next to the existing `=== start ===` block.
- `mmproj` existence check (`node/tray.js:101`) — when a section has `mmproj = <path>`, write it through to `active.ini` only if the file exists; otherwise drop the line and log a warning.
- The 2-second `AbortController` timeout from `testHealth()` (`node/tray.js:79-87`) — reuse for `fetchLoadedModel()` so a slow router never stalls the tray.

### Tests

The project has no test suite (CLAUDE.md: "no test suite, no linter, no formatter"). Verify by hand against `node node/tray.js` with the console attached, plus `cscript //nologo llama-tray.vbs` for the production launcher.

## Requirements

1. **`config.json` schema (post-migration).** Required keys: `serverExe`, `host`, `port`, `autoStart`, `pollSeconds`, `presetPath`, `selected`. Remove `model`, `mmproj`, `extraArgs`, `models[]`. Resolve `presetPath` relative to the directory of `config.json`; default suggestion `"./models.ini"`. Reject missing required keys with a single log line and refuse to start the server (auto-start aborts; manual start is a no-op).
2. **`models.ini` parser.** Read `presetPath` once at startup and on `Reload config`. Accept the standard INI subset llama-server uses: `[section]` headers, `key = value` lines, `[*]` global section, `version = 1` header, comments starting with `;` or `#`, no nested sections, no quoted values. Write a small inline parser — add no new npm dependency. Section names stay case-sensitive; the active section matches `cfg.selected` exactly.
3. **`active.ini` generation.** On every spawn, build a single-section INI containing the `[*]` block (verbatim) plus the `[<selected>]` block plus `load-on-startup = true` injected into the selected section if absent. Write to `<configDir>/active.ini.tmp`, then `fs.renameSync` to `active.ini`. Leave `models.ini` untouched.
4. **Spawn args.** `[serverExe, '--models-preset', <abs path to active.ini>, '--models-max', '1', '--host', cfg.host, '--port', String(cfg.port)]`. No other flags. The server itself reads model parameters from the INI.
5. **Loaded-model display.** The `Model:` menu line shows the model id reported by `GET /models` filtered to `status === 'loaded'` (the only one, since `--models-max 1`). When the server is `stopped` or the call fails, fall back to `cfg.selected`. The fetch lives in the existing `setInterval` loop — add no extra timer.
6. **Switching the active model.** The user edits `cfg.selected` in `config.json` and clicks **Reload config**, then **Restart**. Reload re-parses both files and refreshes the menu. Restart respawns the server with the new `active.ini`. Skip the in-tray clickable picker — match CLAUDE.md's existing "no in-tray model picker" stance.
7. **Unknown `selected`.** If `cfg.selected` matches no section in `models.ini`, log `resolvePreset: '<id>' not found in <presetPath>` to `server.log` and refuse to spawn (status stays `stopped`). Never silently fall back to a different section.
8. **`mmproj` per section.** When a section contains `mmproj = <path>` and the path is missing, drop the line from `active.ini` and write a warning. The server still starts; multimodal stays disabled.
9. **Logging.** Each spawn writes `=== preset write <selected> @ <ISO> ===` to `server.log` immediately before the existing `=== start <ISO> ===` line; the `start` line keeps printing the full spawn command. Each `Reload config` writes `=== reload @ <ISO> selected=<id> sections=<n> ===`.
10. **Production launcher unchanged.** `cscript //nologo llama-tray.vbs` keeps working without edits — the VBS still calls `node/tray.js`, and the new code path stays internal.

## Constraints

- Leave `llama-tray.ps1` alone — out of scope; mirror in a separate task once the Node path settles.
- Add no new npm dependencies. Stay on Node stdlib + `systray2`. The INI parser runs ~30 lines; write it inline in `node/tray.js` (or in a sibling `node/ini.js` with `module.exports`).
- Skip `--config` and env-var hacks (`LLAMA_ARG_*`). The user picked `--models-preset` explicitly; alternative externalisation paths stay out of scope.
- Skip router-mode dynamic switching. `--models-max 1` and the single-section `active.ini` preserve the existing "one model per spawn" semantics. No `?autoload=true` calls, no `POST /models/load`, no in-tray model selector firing router API requests.
- Never commit `tray/active.ini`. It is a generated artifact, regenerated on every spawn.
- Never auto-rewrite `models.ini` from any UI action — keep it hand-edited only. Auto-write touches `active.ini` only.
- Drop the legacy `models[]` / `selected` (string label) array shape. The migration is a hard cutover; document it in CLAUDE.md instead of writing a compatibility shim.
- Preserve menu order, seq_ids, and the `MENU` / `ORDER` / `idx` shape (`node/tray.js:155-174`). The `Model:` line stays where it is; only its title source changes.
- Leave the state machine in the polling switch (`node/tray.js:289-299`) untouched. `fetchLoadedModel()` runs after the existing health check, never before.
- Never block the polling loop on `fetchLoadedModel()` — wrap it in the same `try { await Promise.race(...) }` style the health check uses, with a 2-second cap.
- The label concept disappears: section names in `models.ini` (e.g. `qwen3.5-9b`) become the visible model identifier. Pick INI section names that read well in the tray.

## Verification

Manual, against `node node/tray.js` with the console attached.

- Launch with `cfg.selected = "qwen3.5-9b"` and a `models.ini` that contains `[qwen3.5-9b]` → `tray/active.ini` exists, contains only `[*]` (if present) plus the `[qwen3.5-9b]` block plus `load-on-startup = true`; `server.log` shows the new `=== preset write qwen3.5-9b ===` line then `=== start ===` with `--models-preset .../active.ini --models-max 1 --host ... --port ...`.
- After ~10 s, `Model: qwen3.5-9b` appears in the tray menu (sourced from `GET http://<host>:<port>/models`).
- `curl http://<host>:<port>/models` → returns one entry with `status: "loaded"` and id `qwen3.5-9b`.
- `curl -X POST http://<host>:<port>/v1/chat/completions -d '{"model":"qwen3.5-9b","messages":[{"role":"user","content":"hi"}]}'` → 200, response generated.
- Edit `config.json` → set `selected = "qwen3.6-aggressive"` → click **Reload config** → click **Restart** → tray cycles `running → stopping → stopped → starting → running`; the new `active.ini` holds the aggressive section; the `Model:` line updates to `qwen3.6-aggressive` after the next poll.
- Set `selected = "ghost"` (no matching section) → click **Restart** → status stays `stopped`; `server.log` has `resolvePreset: 'ghost' not found in ...`; `active.ini` from the previous spawn stays on disk untouched.
- Delete `models.ini` → click **Reload config** → tray logs the parse error; `Restart` refuses to spawn.
- Add `;` and `#` comment lines, blank lines, and an extra `[*]` key to `models.ini` → the parser handles them; `active.ini` carries the `[*]` block intact.
- Section with `mmproj = E:/missing/file.gguf` → spawn omits the `mmproj` line in `active.ini`; `server.log` carries the dropped-line warning; the server still starts.
- Kill the tray mid-spawn → `active.ini.tmp` may exist briefly; `active.ini` itself never lands half-written.
- `cscript //nologo llama-tray.vbs` (production launcher) → behaviour matches the console launch.
- `git status` after a spawn cycle → `active.ini` stays ignored; `models.ini` shows up only when hand-edited.

## Materials

- `node/tray.js:19-33` — current `resolveActive()` (the function being replaced)
- `node/tray.js:90-127` — current `startServer()` (the spawn site)
- `node/tray.js:79-87` — `testHealth()` (timeout pattern to reuse)
- `node/tray.js:155-174` — `MENU` / `ORDER` / `idx` (preserve the shape)
- `node/tray.js:286-307` — polling loop (where `fetchLoadedModel()` belongs)
- `config.json` — current schema with `models[]` + `selected`
- `tray/CLAUDE.md` — project conventions; states the "no in-tray model picker" rationale
- `tray/docs/ai/tray-model-selector/tray-model-selector-task.md` — prior task that introduced `models[]` (the schema being deprecated)
- `tray/docs/ai/tray-model-selector/tray-model-selector-fixes.md` — atomic-write pattern from Fix-1 to reuse for `active.ini`
- llama-server help: `--models-preset`, `--models-dir`, `--models-max`, `--models-autoload`, `LLAMA_ARG_MODELS_PRESET`
- llama.cpp router mode docs: <https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md>
- INI format reference: <https://huggingface.co/blog/ggml-org/model-management-in-llamacpp>
- Router PR: <https://github.com/ggml-org/llama.cpp/pull/17859>
