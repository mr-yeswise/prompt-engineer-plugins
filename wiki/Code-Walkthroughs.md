# Code Walkthroughs

Detailed step-by-step traces of the primary execution paths across the bundle.

---

## Walkthrough 1: One-Shot Completion & `@file` Reference Preservation (`antigravity-plugin` & `codex-plugin`)

Entry point: `enhance(draft, *, mode="grammar", model=None, base_url=None, timeout=5.0)` in `scripts/enhance.py`.

1. **Input & Limit Validation**:
   `draft.strip()` is checked for emptiness and against `MAX_DRAFT` (`8000` characters). Failing either returns `{"error": ...}` before touching keys or network sockets.
2. **Base URL & Security Validation**:
   The base URL is `--base-url`, else `PROMPT_ENHANCER_BASE_URL`; with neither, `enhance()` returns `No endpoint configured (bring your own endpoint; there is no default)` before touching a socket. The model resolves the same way (`--model` > `PROMPT_ENHANCER_MODEL`) and fails closed with `No model configured ...`. `validate_base_url()` then rejects a non-http(s) scheme, embedded `user:pass@`, and plain `http://` to a non-loopback host as a `ValueError`, which becomes a safe error.
3. **Credential Resolution**:
   `load_api_key()` checks `PROMPT_ENHANCER_API_KEY`, then `GROQ_API_KEY` (an accepted alias) in `os.environ`, then parses `%LOCALAPPDATA%\hermes\.env` without printing the value. Remote endpoints refuse to call without a key; loopback URLs (`localhost`, `127.0.0.1`, `[::1]`) may omit the key (e.g., local Ollama).
4. **Prompt Composition**:
   `load_spec_prompt(spec, mode)` reads the mode's prompt file (`spec/enhance.md` or `spec/grammar.md`) from the pinned spec, and `_mode_spec(spec, mode)` supplies that mode's `temperature` (`0.1` fix / `0.25` enhance) and `max_tokens` (`4000`), both from the pinned spec. The reference-preservation rule travels inside the spec prompt, not as an appended constant.
5. **Request, Scrubbing & Cleanup**:
   - `urllib.request.urlopen()` sends `POST {base_url}/chat/completions`.
   - Any `HTTPError` or socket failure passes through `_scrub(msg, api_key)` which replaces every substring matching `api_key` with `[key]` and truncates to 200 chars.
   - `_clean_output()` removes `<think>...</think>` blocks emitted by reasoning models and strips accidental outer triple-backtick fences.
6. **Reference Drift Detection**:
   `check_preserved_refs(text, cleaned)` scans `@...`, `https?://...`, and inline `` `code` `` tokens via `_REF_TOKEN_RE`. If any token from `text` disappeared in `cleaned`, `result["warnings"]` reports the dropped tokens.

---

## Walkthrough 2: Antigravity Turn-Start `PreInvocation` Hook + Sidecar Workbench

### A. Automatic Hook (`antigravity-plugin/scripts/pre_invocation_hook.py`)
Triggered on every step because `hooks.json` registers `PreInvocation`:
1. Reads JSON payload from `stdin`; returns `{}` immediately if JSON fails to parse.
2. **First-Turn Gate**: Checks `payload.get("invocationNum") != 1`. Subsequent model/tool loop iterations inside the same turn exit immediately with `{}` to avoid repeated API calls.
3. **Skip Filters**: Ignores empty strings, strings > `MAX_DRAFT`, slash commands (`/`), `[plan review`, and `<SYSTEM_MESSAGE>`.
4. **One-Shot Grammar Call**: `_configured_endpoint_model()` reads `PROMPT_ENHANCER_BASE_URL` and `PROMPT_ENHANCER_MODEL`; if either is unset the hook emits `{}` (fail open, no default endpoint). Otherwise it calls `enhance(draft, mode="grammar", model=model, base_url=base_url, timeout=4.5)`.
5. **No-Op Suppression**: Compares whitespace-collapsed `" ".join(corrected.split()) == " ".join(stripped.split())`. Unchanged prompts emit `{}` so zero UI noise is produced.
6. **Step Injection**: When changes exist, emits:
   ```json
   {
     "injectSteps": [{
       "systemMessage": {
         "systemMessage": "[Prompt Enhancer — grammar-corrected user prompt via (<model>) ...]:\n...",
         "metadata": { "user_markdown": "✨ **Grammar fixed (`...`):** ..." }
       }
     }]
   }
   ```

### B. Interactive Sidecar (`antigravity-plugin/sidecars/enhancer-pane/server.mjs`)
1. Antigravity launches `node server.mjs` with `ANTIGRAVITY_SIDECAR_WEB_PORT`, optional `ANTIGRAVITY_SIDECAR_UI_TOKEN`, and `ANTIGRAVITY_CONVERSATION_ID`.
2. Opening the auxiliary pane requests `GET /` (renders responsive HTML/CSS/JS draft workbench) and `GET /api/status` (updates the status badge with `provider` — `Custom` when a base URL is set, `""` otherwise — plus `model`, `baseSet`, `modelSet` and `keySet`).
3. Pressing **✨ Enhance** (`Ctrl+Enter`) or **Fix Grammar** (`Alt+G`) triggers `runRewrite(mode)`:
   - Sends `POST /api/enhance` (authenticated via `X-Sidecar-Token` or `?token=` when configured).
   - Server runs `callEnhancer(text, mode, model)` with a 10 s `AbortController`.
   - Client saves the previous `draftEl.value` into `undoText` (revealing the original draft preview box and enabling **↶ Revert**), replaces `<textarea>` content, and prints model + latency.
4. Clicking **Send to Chat** posts `{ conversationId, message }` to `POST /api/send`, which invokes `execFile(agentapi, ["send-message", conv, msg])` (falling back to clear instructions to click **Copy** if opened outside an active conversation).

---

## Walkthrough 3: Claude Code `AbovePrompt` Band & Setup Wizards

Entry points: `claude-code-plugin/hooks/register.tsx`, `hooks/wizard.tsx`, `cli/setup.mjs`.

1. **Plugin Load (`register`)**:
   - Reads `userConfig` into mutable singleton `live.cfg = readConfig(options)`.
   - Registers `AbovePrompt` UI render hook, `prompt.change`, `prompt.submit`, `session.start`, and `/enhance-setup`.
2. **Terminal vs. Desktop Branching (`ui.render` for `AbovePrompt`)**:
   - When `phase !== 'idle'`, draws spinner + **Cancel** button (`stop.abort()`, which races `$.http.fetch` via `aborted(signal)`).
   - On `e.surface === 'terminal'`: Draws **✨ Enhance**, **Fix grammar**, and conditionally **↶ Revert** (`undo !== null`). Clicking calls `rewriteBox($, action)`: verifies box text did not change while waiting for the API, replaces box via `$.prompt.fill({ text, mode: 'replace' })`, and records `{ original, rewritten }`.
   - On `e.surface !== 'terminal'` (Desktop): App owns the composer box, so `desk` atom cycles through three states:
     `collapsed` (**✨ Enhance a prompt**) -> `open` (3-row `<Input>` + Enhance / Fix grammar) -> `result` (displays rewrite + **Send** `$.prompt.submit` / **Copy** / **Edit** / **↶ Original**).
3. **Configuration Wizards (`wizard.tsx` & `cli/setup.mjs`)**:
   - `hooks/providers.ts` is shared across both wizards (`cli/setup.mjs` imports `providers.ts` natively via Node 22.18+ TypeScript type stripping).
   - Typed keys are kept in module-local `pendingKey` (never `$.state`) or read with echoed input muted and `historySize: 0` in `terminalIO()`.
   - Passing a short grammar test (`TEST_SYSTEM` + `TEST_TEXT`) unlocks **Save**, which pipes `{ provider, ... }` JSON over stdin to `claude plugin configure prompt-enhancer@local-mods --values-stdin` so keys land strictly in Claude Code secure storage.

---

## Walkthrough 4: Hermes Desktop Composer Pill Bar (`hermes-plugin/desktop/plugin.js`)

1. **Initialization**: `register(ctx)` registers i18n strings (`LOCALES.en`), injects CSS `@keyframes pe-spin`, hydrates `userSettings` synchronously from `ctx.storage`, and registers 4 extension slots:
   - `COMPOSER_AREAS.actions` -> `<EnhanceButton>`
   - `ROUTES_AREA` (`/prompt-enhancer`) -> `<SettingsPage>`
   - `SIDEBAR_NAV_AREA` -> Sidebar navigation link
   - `PALETTE_AREA` -> Cmd-K palette command
2. **Route Pinning & Strict Echo Verification**:
   - Right-clicking `<EnhanceButton>` calls `fetchModelOptions()` -> `gw.request('model.options', { include_unconfigured: true })`, cached for `5000 ms`.
   - `filterPromptProviders()` displays only providers serving at least one model in `ALLOWED_PROMPT_MODELS`.
   - Selecting a route sets `routeState.provider` + `routeState.model`. On Enhance, `runEnhance()` takes one of two doors: with a selection it calls `gw.request('plugin.prompt_enhancer.enhance_route', { mode, input, provider, model })`, checks `response.spec_version`, and `assertRouteEcho()` throws `route mismatch: asked p/m, backend used ...` on any drift; without a selection it calls `gw.request('llm.oneshot', { instructions, input, max_tokens, temperature, task: 'prompt_enhancement' })`, which uses the durable `auxiliary.prompt_enhancement` route from `config.yaml`.
3. **Rate-Limit Backoff & Race Guard**:
   - `isRateLimited(err)` retries twice with `RETRY_DELAYS_MS = [3000, 5000]`.
   - Uses `host.composer.getDraft(sessionId)` / `setDraft(...)`, compares live draft === `snapshot` before overwriting, stores `st.backup` in `WeakMap` (`stateByEditor`), and attaches a `MutationObserver` so user edits automatically clear stale Revert state.
