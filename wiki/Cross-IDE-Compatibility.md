# Cross-IDE Compatibility

Prompt Enhancer adapts to each IDE's extension model while preserving uniform prompt quality, `@file` safety, and credential isolation.

---

## 1. Side-by-Side Capability Matrix

| Capability | Hermes (CLI + Desktop) | Claude Code (Terminal + Desktop) | Antigravity | Codex CLI |
| --- | --- | --- | --- | --- |
| **Enhance Mode (`enhance`)** | Composer `✨` button & `prompt_enhance` tool | `AbovePrompt` band & `/enhance` | Sidecar **✨ Enhance** button & CLI | `/prompts:enhance` & CLI |
| **Grammar Mode (`grammar`)** | Right-click menu -> **Fix grammar and typos** | `AbovePrompt` **Fix grammar** & `/enhance-grammar` | Auto `PreInvocation` hook, Sidecar **Fix Grammar**, CLI | `/prompts:grammar` & CLI |
| **One-Click Revert / Undo** | Second click on `✨` (until user edits draft) | **↶ Revert** button / `/enhance-revert` (Terminal); **↶ Original** (Desktop) | **↶ Revert** button in Sidecar UI | Original prompt untouched in terminal buffer |
| **Automatic Pre-Turn Grammar** | No (explicit click/tool) | No (explicit click/slash) | Yes (`PreInvocation` at `invocationNum == 1`) | No (explicit command/skill) |
| **Multi-Provider Switching UI** | Right-click catalog menu (`model.options`) | `/enhance-setup` wizard & `cli/enhance-setup` | `PROMPT_ENHANCER_BASE_URL` / `_MODEL` env vars | `PROMPT_ENHANCER_BASE_URL` / `_MODEL` env vars |
| **Zero-Main-Quota Routing** | Yes — `llm.oneshot` with `task: 'prompt_enhancement'`, or `enhance_route` with the host's real route echoed back (public APIs, no core patch) | Yes (Groq/OpenRouter/Ollama/Custom); optional `claude` | Yes (direct HTTPS to Groq `qwen/qwen3.8-27b`) | Yes (direct HTTPS to Groq `qwen/qwen3.8-27b`) |
| **Runtime Dependencies** | Python 3.10+ (`PyYAML` optional), Hermes Desktop >= 0.21.5 | Node >= 22.18 (for CLI setup TypeScript stripping) | Python 3.10+ (hook/CLI), Node 18+ (Sidecar `fetch`) | Python 3.10+ (stdlib only) |

---

## 2. Why Composer Integration Differs Per IDE

### Hermes Desktop: Direct Composer Slot Ownership
Hermes Desktop exposes `COMPOSER_AREAS.actions` and `host.composer.getDraft` / `setDraft`. The plugin renders directly inside the composer toolbar and mutates the live rich-text editor atomically when the snapshot matches. Prompts and limits are not duplicated in the ESM: the half fetches them from the Python side over the `spec` RPC (`plugin.prompt_enhancer.spec`), so both halves always run the same pinned spec (`spec/contract.json`, `enhance.md`, `grammar.md`).

### Claude Code: Terminal vs. Desktop Split
Claude Code shares one TSX codebase (`hooks/register.tsx`) across two different hosts:
- **Terminal:** The CLI engine owns the prompt buffer (`$.prompt.read`, `$.prompt.fill`, `prompt.change`), enabling inline **✨ Enhance** / **↶ Revert** buttons above the input box.
- **Desktop App:** The Electron renderer owns the input box externally (`$.prompt.read` returns `''` and `prompt.change` never fires). Consequently, `AbovePrompt` renders a self-contained 3-state mini-drawer (**collapsed button** -> **3-row draft input** -> **result with Send / Copy / Original**).

### Antigravity: Auxiliary Sidecar + `PreInvocation` Hook
Antigravity isolates main composer DOM access from plugins, while providing two official extension points:
1. **`PreInvocation` (`hooks.json`)**: Runs `pre_invocation_hook.py` invisibly at `invocationNum == 1` to attach grammar corrections directly into the step context without delaying manual UX setup.
2. **Sidecar Aux Pane (`sidecars/enhancer-pane/sidecar.json`)**: Launches a dedicated side panel (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`) with buttons (**✨ Enhance**, **Fix Grammar**, **↶ Revert**, **Copy**, **Send to Chat**, **Clear**) and keyboard shortcuts (`Ctrl+Enter`, `Alt+G`).

### Codex CLI: Skills + Custom Slash Prompts
Codex CLI discovers skills in `~/.codex/skills/<name>/SKILL.md` and custom prompts in `~/.codex/prompts/<name>.md`. Packaging `scripts/enhance.py` with zero third-party Python dependencies guarantees identical rewrite behavior (`ENHANCE_PROMPT` / `GRAMMAR_PROMPT` / `KEEP_REFS`) without touching Codex's own `config.toml` model providers.

---

## 3. Configuration & Credential Precedence Across Surfaces

| Surface | Config File(s) | Secret Storage | Loopback HTTP Permitted? |
| --- | --- | --- | --- |
| **Hermes Python** | `%LOCALAPPDATA%\hermes\config.yaml` (or `~/.hermes/config.yaml`) — `auxiliary.prompt_enhancement` block | Env vars (`PROMPT_ENHANCER_API_KEY`, `PROMPT_ENHANCER_BASE_URL`, `PROMPT_ENHANCER_MODEL`, `PROMPT_ENHANCER_PROVIDER`) or `auxiliary.prompt_enhancement.{api_key,base_url,model,provider}`; no `OPENAI_*`/`GEMINI_*` fallback | Yes (plain `http://` only for a loopback host) |
| **Claude Code** | `userConfig` in `.claude-plugin/plugin.json` | Claude Code secure storage (`claude plugin configure ... --values-stdin`) | Yes (`localhost`, `127.0.0.1`, `[::1]`, `::1` only) |
| **Antigravity** | Process env + `hooks.json` | `PROMPT_ENHANCER_API_KEY` or `GROQ_API_KEY` in env / `%LOCALAPPDATA%\hermes\.env` | Yes (`localhost`, `127.0.0.1`, `[::1]`, `::1` only) |
| **Codex CLI** | Process env + CLI flags (`--base-url`, `--model`) | `PROMPT_ENHANCER_API_KEY` or `GROQ_API_KEY` in env / `%LOCALAPPDATA%\hermes\.env` | Yes (`localhost`, `127.0.0.1`, `[::1]`, `::1` only) |
| **`GrammarFixer`** | `%APPDATA%\GrammarFixer\settings.json` | Windows Credential Manager (`DPAPI`) -> `GEMINI_API_KEY` / `OPENAI_API_KEY` | Yes (local proxy URLs in `settings.json`) |

---

## 4. Known IDE-Specific Limitations

- **Hermes Desktop:** No patch to the Hermes checkout is required — `llm.oneshot` carries `task: 'prompt_enhancement'`, and a picker selection goes through `plugin.prompt_enhancer.enhance_route`, whose echoed route is verified against the request (a mismatch raises instead of silently substituting). Consequences worth knowing: the model list is fixed by `ALLOWED_PROMPT_MODELS` (router-prefixed ids like `groq/qwen/qwen3.8-27b` also match), and the picker's selection is process-scoped — the durable route is `auxiliary.prompt_enhancement` in `config.yaml`. Also note that drafts containing `@file:`/`@folder:`/`@url:` trigger `CHIP_CONSTRAINT` (in `desktop/plugin.js` v0.1+, preserved in template concatenation).
- **Claude Code:** API key inputs inside Ink/UI panes are visible while typing until submitted; Cancel abandons an active HTTP call via `Promise.race` because `$.http.fetch` lacks native abort signals; stored keys cannot be read outside Claude Code CLI, so `cli/setup.mjs` prompts to re-enter the key if you want to run a live test from an external terminal.
- **Antigravity Sidecar:** `Send to Chat` relies on `agentapi send-message <conversationId> <message>`. If the sidecar is opened standalone without an active conversation context, `Send to Chat` returns a friendly hint to click **Copy**.
- **System-Wide `GrammarFixer`:** Chromium/Electron apps without full `ValuePattern.SetValue` support fall back to clipboard paste (`UiaHelper.cs`), and code editors (`devenv`, `rider`, `code`, `GrammarFixer`) are excluded by default in `AppSettings.DeniedApps`.
