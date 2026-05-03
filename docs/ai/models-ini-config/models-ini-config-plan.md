# Migrate model parameters to llama.cpp `--models-preset` INI — implementation plan

**Task:** docs/ai/models-ini-config/models-ini-config-task.md
**Complexity:** medium
**Mode:** sub-agents
**Parallel:** mixed

## Design decisions

### DD-1: INI parser location

**Decision:** Add `node/ini.js` exporting `module.exports = { parse, serialize }`.
**Rationale:** Keeps `node/tray.js` near its current 319 lines; the parser is a pure function with one responsibility; `require('./ini')` matches the project's CommonJS style (`node/tray.js:6`); a separate file lets Task A (config files) and Task B (parser) run in parallel without touching `tray.js`.
**Alternative:** Inline inside `tray.js` — pushes the file past 380 lines and forces every later edit to scroll past parser internals.

### DD-2: INI parser scope

**Decision:** Line-based parser. Strip leading and trailing whitespace per line; skip blanks; skip lines whose first non-space char is `;` or `#`; on `[name]` switch the current section (treat `name` as the literal id, including `*`); on `key = value` split at the first `=`, trim both sides, and append to the current section as `{key, value}` preserving insertion order. Pass quoted values and unrecognized syntax through verbatim; the server surfaces format errors.
**Rationale:** Matches Requirement 2 precisely. ~30 lines. State stays at `currentSection` and a `Map<sectionName, Array<[key,value]>>`. Insertion order matters because `serialize()` round-trips the `[*]` block verbatim per Requirement 3.
**Alternative:** Pull in `ini` (npm) — Constraint forbids new dependencies.

### DD-3: `active.ini` write order

**Decision:** `serialize()` emits `version = 1` (when present in the source), then the `[*]` block (verbatim key order), then the `[<selected>]` block, appending `load-on-startup = true` at the end if absent.
**Rationale:** Matches Requirement 3. Deterministic byte-for-byte output makes it easy to inspect with `git diff` (when checked out manually for debugging) and matches what llama-server reads top-to-bottom.
**Alternative:** Sort keys alphabetically — would mask the user's preferred grouping in `models.ini` and offer no functional benefit.

### DD-4: Required-key validation

**Decision:** Compute `missing = ['serverExe','host','port','autoStart','pollSeconds','presetPath','selected'].filter(k => !(k in cfg))`. When non-empty: `logStream.write('cfg invalid: missing keys ' + missing.join(',') + '\n')` and set a module-level `cfgValid = false`. `startServer()` and the auto-start branch return early when `!cfgValid`.
**Rationale:** Matches Requirement 1 ("single log line", "auto-start aborts; manual start is a no-op"). One bool gate keeps the state machine untouched per Constraint.
**Alternative:** Throw at startup — would crash the tray and lose the icon; the user could not click `Open config` to fix it.

### DD-5: `Model:` line refresh source

**Decision:** Module-level `lastLoadedModel = null`. The polling tick (after `testHealth()` resolves) calls `fetchLoadedModel()` only when `status === 'running'`, reusing the `AbortController(2000)` pattern from `testHealth()`. On success: store the loaded id (or `null`); on error or non-running status: keep the previous cached value. `activeModelLabel()` returns `lastLoadedModel ?? cfg.selected ?? '(none)'`.
**Rationale:** Matches Requirement 5 and Constraint "do not block the polling loop". Reusing the existing `setInterval` removes the need for a second timer per Constraint "no extra timer". The cache survives transient API errors so the tray label stays steady.
**Alternative:** Fetch on every menu open — systray2 has no menu-open hook on Windows; only the poll tick is available.

### DD-6: `fetchLoadedModel()` response shape

**Decision:** `GET /models` → JSON. Find the first entry where `e.status === 'loaded'`. Return `e.id` (or `null` when none match).
**Rationale:** The Router README (linked in Materials) defines the schema. `--models-max 1` guarantees ≤1 loaded entry. The `id` field is what the user typed in `cfg.selected`.
**Alternative:** Parse OpenAI-style `/v1/models` — that endpoint lists *available* models without status; useless for the "what is currently loaded" question.

### DD-7: `mmproj` filtering

**Decision:** `serialize()` checks `fs.existsSync(value)` for the `mmproj` key inside the selected section. When the file is missing: skip the line and call `logStream.write('mmproj missing: ' + value + ' — disabling multimodal\n')`.
**Rationale:** Matches Requirement 8. Reuses the existing pattern from `node/tray.js:101`. The filter sits in `serialize()` because that function already touches every key.
**Alternative:** Validate at parse time — would reject the entire `models.ini` over a single missing path; the user's intent is clearly "fall back, keep going".

### DD-8: `.gitignore` strategy

**Decision:** Append `active.ini` to `tray/.gitignore` under the existing "Runtime artifacts" block. The `*.tmp` glob already in `.gitignore` covers `active.ini.tmp`.
**Rationale:** Matches Constraint "Do not commit `tray/active.ini`". The file already groups runtime artifacts (`server.log`, `server.pid`, `config.json.tmp`) under that header.
**Alternative:** Move `active.ini` to `tray/.cache/active.ini` — adds a directory creation step and breaks the task's "next to `config.json`" specification.

### DD-9: Startup order with `autoStart`

**Decision:** In the `spawnSystray().then(...)` startup block (`node/tray.js:285-307`), validate cfg first. When `cfgValid` is false: skip `cfg.autoStart`, leave status `stopped`, and let the user click `Open config` to inspect and `Reload config` to retry.
**Rationale:** Matches Requirement 1. Keeps the existing init flow shape; only adds an early-return guard.
**Alternative:** Block server-related menu items when invalid — rejected; the existing greying-out via `Update-Ui`/`updateTray` already handles this when status stays `stopped`.

## Tasks

### Task 1: Migrate config files and gitignore

- **Files:** `tray/config.json` (rewrite), `tray/models.ini` (create), `tray/.gitignore` (edit)
- **Depends on:** none
- **Scope:** S
- **What:** Strip `model`, `mmproj`, `extraArgs`, `models[]` from `config.json`; add `presetPath: "./models.ini"`; keep `selected` and infrastructure keys. Create `models.ini` with three sections matching the current `models[]` entries (`qwen3.5-9b`, `qwen3.6-aggressive`, `nemotron3-Nano-4B`) plus a `[*]` block holding the keys common to all three (`flash-attn`, `cache-type-k`, `cache-type-v`, `jinja`). Convert each `extraArgs` flag to its long-form INI key (e.g. `-ngl 99` → `n-gpu-layers = 99`, `-c 65536` → `ctx-size = 65536`, `-ncmoe 40` → `n-cpu-moe = 40`, `-t 10` → `threads = 10`, `-b 8192` → `batch-size = 8192`, `-ub 512` → `ubatch-size = 512`, `--no-mmap` → `no-mmap = true`). Append `active.ini` to `tray/.gitignore` under "Runtime artifacts".
- **How:**
  1. Rewrite `tray/config.json` to the post-migration schema.
  2. Create `tray/models.ini` with `version = 1`, then `[*]`, then one section per current model entry; preserve every parameter from the original `extraArgs`.
  3. Edit `tray/.gitignore`: add `active.ini` after `config.json.tmp`.
- **Context:** `tray/config.json:1-72` (current schema; `models[]` lives at lines 10-70), `tray/.gitignore:1-19` (current ignores), llama-server help output for the long-form flag names (`E:/AI/llama.cpp/bin/llama-server.exe --help`).
- **Verify:** `cat tray/config.json` shows only the 7 required keys; `cat tray/models.ini` shows three sections plus `[*]`; `git check-ignore tray/active.ini` returns 0 (matched).

### Task 2: Add INI parser/serializer module

- **Files:** `tray/node/ini.js` (create)
- **Depends on:** none
- **Scope:** S
- **What:** Implement `parse(text)` returning `{ sections: Map<string, Array<[key,value]>>, header: Array<[key,value]> }` for keys before any section (e.g. `version = 1`). Implement `serialize({ header, globalSection, modelSection, modelSectionName, mmprojExistsCheck })` returning the `active.ini` text per DD-3 and DD-7. Apply `mmprojExistsCheck(path) → boolean` to drop missing-file mmproj lines and log via the passed-in `log(line)` callback.
- **How:**
  1. `parse`: split on `\n`, iterate lines, track `currentSection`, build the result.
  2. `serialize`: emit header lines, then `[*]` and its keys, then `[<modelSectionName>]` and its keys (filtered by mmprojExistsCheck), then append `load-on-startup = true` when absent.
  3. `module.exports = { parse, serialize }`.
- **Context:** Requirement 2 (parser scope), Requirement 3 (active.ini layout), Requirement 8 (mmproj filter), DD-2, DD-3, DD-7.
- **Verify:**
  1. Write `tray/node/__verify-ini.js` containing two checks: (a) `parse + serialize` round-trip on a fixture string with `version = 1`, `[*]`, `[m]`, comments (`;` and `#`), and blank lines → output contains `[*]`, `[m]`, ends with `load-on-startup = true`. (b) Same fixture, but section `[m]` includes `mmproj = E:/missing.gguf` and `mmprojExistsCheck:()=>false` → output omits the `mmproj` line and `log` runs once with a string containing `mmproj missing`.
  2. `node tray/node/__verify-ini.js` exits 0 and prints `OK`.
  3. Delete `tray/node/__verify-ini.js` after both checks pass.

### Task 3: Add config validation and preset loader

- **Files:** `tray/node/tray.js` (edit lines 6, 13, 19-44, 285-307)
- **Depends on:** Task 1, Task 2
- **Scope:** S
- **What:** Wire the new `node/ini.js` into `tray.js`. Add `loadCfgAndPreset()` that reads `config.json` + `models.ini`, validates required keys per DD-4, and returns `{ cfg, preset, cfgValid }`. Stub `getActiveSection(preset, selected)` returning the section array or `null`. Gate `cfg.autoStart` on `cfgValid` per DD-9. Update `activeModelLabel()` to return `lastLoadedModel ?? cfg.selected ?? '(none)'` (the `lastLoadedModel` declaration lands here too, defaulting to `null`).
- **How:**
  1. Add `const ini = require('./ini');` after the existing requires (`tray/node/tray.js:6`).
  2. Replace the inline `JSON.parse(...)` line with a call to `loadCfgAndPreset()`; expose `let cfgValid`, `let preset`, `let lastLoadedModel = null` at module scope.
  3. Inside `loadCfgAndPreset()`: read both files, compute `missing = ['serverExe','host','port','autoStart','pollSeconds','presetPath','selected'].filter(k => !(k in cfg))`. When non-empty, `logStream.write('cfg invalid: missing keys ' + missing.join(',') + '\n')` and set `cfgValid = false`. On `models.ini` parse error, log it and set `cfgValid = false`.
  4. Replace `resolveActive()` (lines 19-33) with `getActiveSection(preset, selected)` returning the section array or `null`.
  5. Update `activeModelLabel()` (lines 35-44) per DD-5 fallback.
  6. In the `spawnSystray().then(...)` startup block (lines 285-307), gate the `if (cfg.autoStart) startServer()` branch on `cfgValid`.
- **Context:** `tray/node/tray.js:6` (require pattern), `tray/node/tray.js:13` (current cfg load), `tray/node/tray.js:19-44` (resolveActive + activeModelLabel), `tray/node/tray.js:285-307` (startup block).
- **Verify:** Launch `cd tray && node node/tray.js` with a valid config → tray status stays `stopped` (Task 4 wires the spawn) but `server.log` shows no `cfg invalid` line; remove `selected` from `config.json` → tray logs `cfg invalid: missing keys selected` and suppresses `autoStart`.

### Task 4: Rewrite `startServer()` and `Reload config`

- **Files:** `tray/node/tray.js` (edit lines 90-127, 195-198)
- **Depends on:** Task 3
- **Scope:** M
- **What:** Rewrite `startServer()` to refuse to spawn when `!cfgValid` or when `getActiveSection(preset, cfg.selected)` returns `null` (Requirement 7). When the section resolves, call `ini.serialize(...)` per DD-3 and DD-7, write to `<configDir>/active.ini.tmp` then `fs.renameSync` to `<configDir>/active.ini`, then spawn with `[serverExe, '--models-preset', activeIniPath, '--models-max', '1', '--host', cfg.host, '--port', String(cfg.port)]`. Drop `-m`, `--mmproj`, and the `extraArgs` spread. Emit `=== preset write <selected> @ <ISO> ===` to `server.log` immediately before the existing `=== start ===` line. Update the `idx.reload` click handler to call `loadCfgAndPreset()` and emit `=== reload @ <ISO> selected=<id> sections=<n> ===`.
- **How:**
  1. In `startServer()`: early-return when `!cfgValid` (log `cfg invalid: refusing to spawn`).
  2. Resolve the section; on `null`, log `resolvePreset: '<selected>' not found in <presetPath>` and return.
  3. Build `activeIniText` via `ini.serialize({header, globalSection, modelSection, modelSectionName: cfg.selected, mmprojExistsCheck: fs.existsSync, log: (line) => logStream.write(line + '\n')})`.
  4. Atomic write: `fs.writeFileSync(activeIniPath + '.tmp', activeIniText); fs.renameSync(activeIniPath + '.tmp', activeIniPath)`.
  5. `logStream.write('=== preset write ' + cfg.selected + ' @ ' + new Date().toISOString() + ' ===\n')` immediately before the existing `=== start ===` line.
  6. Replace the spawn `args` array with the new 6-element list; remove the `mmproj` and `extraArgs` blocks.
  7. In the `idx.reload` click handler (line 195-198): call `loadCfgAndPreset()`, then `logStream.write('=== reload @ ' + new Date().toISOString() + ' selected=' + cfg.selected + ' sections=' + preset.sections.size + ' ===\n')`, then `updateTray()`.
- **Context:** `tray/node/tray.js:90-127` (current startServer), `tray/node/tray.js:79-87` (testHealth — same atomic style), `tray/node/tray.js:195-198` (current reload handler), `tray/docs/ai/tray-model-selector/tray-model-selector-fixes.md` (Fix-1 atomic-write idiom).
- **Verify:**
  1. Launch tray; click **Start**. `tray/active.ini` exists with the selected section + `load-on-startup = true`; `server.log` shows `=== preset write qwen3.5-9b ===` then `=== start ===` with `--models-preset .../active.ini --models-max 1 --host ... --port ...`; status reaches `running`.
  2. Set `selected = "ghost"`, click **Reload config** → `server.log` shows `=== reload @ <ISO> selected=ghost sections=3 ===`. Click **Restart** → status stays `stopped`; `server.log` shows `resolvePreset: 'ghost' not found in ...`.
  3. Confirm `tray/active.ini.tmp` does not survive a successful spawn (the rename completed).

### Task 5: Add `fetchLoadedModel()` and wire the `Model:` line

- **Files:** `tray/node/tray.js` (edit lines 79-87, 286-307; add `fetchLoadedModel`)
- **Depends on:** Task 4
- **Scope:** S
- **What:** Add `async function fetchLoadedModel()` that calls `GET ${webUrl()}/models` reusing the `AbortController(2000)` pattern from `testHealth()`, parses JSON, and returns `entry.id` for the first entry where `entry.status === 'loaded'`, else `null`. In the polling tick (`setInterval` in the startup block), after the existing `testHealth()` call, when `status === 'running'`: `try { lastLoadedModel = await fetchLoadedModel(); } catch {}`. When status is anything else, keep the previous `lastLoadedModel` value. The `activeModelLabel()` change from Task 3 (`lastLoadedModel ?? cfg.selected`) now has live data.
- **How:**
  1. Below `testHealth()`, define `fetchLoadedModel()` returning `id|null`.
  2. In the `setInterval` callback (inside `spawnSystray().then`), call `fetchLoadedModel()` after the state-machine switch, gated on `status === 'running'`.
  3. Wrap in `try { ... } catch {}` so the loop never throws.
- **Context:** `tray/node/tray.js:79-87` (testHealth pattern), `tray/node/tray.js:286-307` (polling loop), `tray/node/tray.js:35-44` (activeModelLabel — already updated by Task 3).
- **Verify:** Start the server, wait two poll ticks (~6 s), open the tray menu → `Model: qwen3.5-9b` (or whichever id is loaded). Stop the server, wait one tick → label falls back to `cfg.selected`. Block port 8080 with the firewall briefly → label holds the last cached value, no console errors.

### Task 6: Validation

- **Files:** —
- **Depends on:** Task 1, Task 2, Task 3, Task 4, Task 5
- **Scope:** S
- **What:** Walk every Verification bullet from the task file and confirm each one against `node node/tray.js` and one `cscript //nologo llama-tray.vbs` cycle.
- **How:**
  1. Run all 11 Verification scenarios from the task file in order.
  2. Verify `git check-ignore tray/active.ini` returns 0 and `tray/active.ini` stays untracked after a spawn cycle.
  3. Verify `cscript //nologo llama-tray.vbs` boots the tray, the server reaches `running`, and the menu shows `Model: <id>`.
- **Context:** task file Verification section.
- **Verify:** Every Verification bullet confirmed; no console errors; `git status` shows only intentional changes.

## Execution

- **Mode:** sub-agents
- **Parallel:** mixed
- **Reasoning:** 6 tasks, medium complexity, single codebase. Task 1 (config files) and Task 2 (`node/ini.js`) share no files and run in parallel. Tasks 3, 4, 5 all edit `node/tray.js` and run sequentially on top of each other. Validation runs last.
- **Order:**
  Group 1 (parallel): Task 1, Task 2
  ─── barrier ───
  Group 2 (sequential): Task 3 → Task 4 → Task 5
  ─── barrier ───
  Group 3 (sequential): Task 6

## Verification

Manual, against `node node/tray.js` with the console attached.

- Launch with `cfg.selected = "qwen3.5-9b"` and a `models.ini` that contains `[qwen3.5-9b]` → `tray/active.ini` exists, contains only `[*]` (when present) plus the `[qwen3.5-9b]` block plus `load-on-startup = true`; `server.log` shows the new `=== preset write qwen3.5-9b ===` line then `=== start ===` with `--models-preset .../active.ini --models-max 1 --host ... --port ...`.
- After ~10 s, `Model: qwen3.5-9b` appears in the tray menu (sourced from `GET http://<host>:<port>/models`).
- `curl http://<host>:<port>/models` → returns one entry with `status: "loaded"` and id `qwen3.5-9b`.
- `curl -X POST http://<host>:<port>/v1/chat/completions -d '{"model":"qwen3.5-9b","messages":[{"role":"user","content":"hi"}]}'` → 200, response generated.
- Edit `config.json` → set `selected = "qwen3.6-aggressive"` → click **Reload config** → click **Restart** → tray cycles `running → stopping → stopped → starting → running`; the new `active.ini` holds the aggressive section; the `Model:` line updates to `qwen3.6-aggressive` after the next poll.
- Set `selected = "ghost"` (no matching section) → click **Restart** → status stays `stopped`; `server.log` has `resolvePreset: 'ghost' not found in ...`; `active.ini` from the previous spawn stays on disk untouched.
- Delete `models.ini` → click **Reload config** → tray logs the parse error; **Restart** refuses to spawn.
- Add `;` and `#` comment lines, blank lines, and an extra `[*]` key to `models.ini` → the parser handles them; `active.ini` carries the `[*]` block intact.
- Section with `mmproj = E:/missing/file.gguf` → spawn omits the `mmproj` line in `active.ini`; `server.log` carries the dropped-line warning; the server still starts.
- Kill the tray mid-spawn → `active.ini.tmp` may exist briefly; `active.ini` itself is never half-written.
- `cscript //nologo llama-tray.vbs` (production launcher) → behaviour matches the console launch.
- `git status` after a spawn cycle → `active.ini` stays ignored; `models.ini` shows up only after a hand edit.

## Materials

- `tray/node/tray.js:19-33` — current `resolveActive()` (the function being replaced)
- `tray/node/tray.js:90-127` — current `startServer()` (the spawn site)
- `tray/node/tray.js:79-87` — `testHealth()` (timeout pattern to reuse)
- `tray/node/tray.js:155-174` — `MENU` / `ORDER` / `idx` (do not change shape)
- `tray/node/tray.js:286-307` — polling loop (where `fetchLoadedModel()` belongs)
- `tray/config.json` — current schema with `models[]` + `selected`
- `tray/CLAUDE.md` — project conventions; states "no in-tray model picker" rationale
- `tray/docs/ai/tray-model-selector/tray-model-selector-task.md` — prior task that introduced `models[]` (the schema being deprecated)
- `tray/docs/ai/tray-model-selector/tray-model-selector-fixes.md` — atomic-write pattern from Fix-1 to reuse for `active.ini`
- llama-server help: `--models-preset`, `--models-dir`, `--models-max`, `--models-autoload`, `LLAMA_ARG_MODELS_PRESET`
- llama.cpp router mode docs: <https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md>
- INI format reference: <https://huggingface.co/blog/ggml-org/model-management-in-llamacpp>
- Router PR: <https://github.com/ggml-org/llama.cpp/pull/17859>
