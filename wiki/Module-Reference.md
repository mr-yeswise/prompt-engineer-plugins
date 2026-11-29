# Module Reference

Complete file and symbol index across the four adapter surfaces and `tools/`.

---

## 1. Root & Tooling (`tools/`)

| File | Role | Key Symbols / CLI Flags |
| --- | --- | --- |
| `package-manifest.json` | Unified 5-surface bundle descriptor (`v0.5.0`) | `surfaces.hermes`, `surfaces.claude-code`, `surfaces.antigravity`, `surfaces.codex` (deployed by `tools/sync_bundle.py`) plus `surfaces.system-wide-app` (the separate `mr-yeswise/grammar-fixer` repository; gitignored in this checkout) |
| `tools/sync_bundle.py` | Multi-IDE parity checker & deployer | `FileMapping`, `build_mappings()`, `check_or_sync()`, `--check`, `--sync`, `--target`, `--json` |
| `prompts/` (+ `PINNED.json`) | Upstream-pinned prompt spec the adapters copy from | `contract.json`, `enhance.md`, `grammar.md`, SHA-256 pins in `PINNED.json` |
| `tools/spec_pin.py` | Re-pins the spec from grammar-fixer and verifies every adapter copy | `check`, `check --upstream DIR`, `pin --upstream DIR --ref SHA`, `FILES`, `ADAPTERS`, `PIN` |

---

## 2. Hermes Plugin (`hermes-plugin/`)

### Python Agent Plugin (`hermes-plugin/prompt_enhancer.py`)
- **Pinned spec:** `SPEC_DIR` (`spec/`), `SUPPORTED_SPEC_VERSION = "1.0.0"`, `load_spec()`, `Spec`, `ModeSpec`, `SpecError`, `spec_payload()`. Prompts, per-mode `temperature`/`max_tokens`, `preserve_tokens`, `output_cleanup` and `drift_check` all come from `spec/contract.json` — no prompt strings in the module.
- **Types & Errors:**
  - `PromptEnhancerError(RuntimeError)`: Guaranteed secret-free error type.
  - `LLMConfig`, `Endpoint`, `Completion`, `DriftResult`, `EnhancementResult`: Frozen dataclasses.
- **Functions:**
  - `_hermes_config(config_path=None)`: Lazy YAML loader via PyYAML.
  - `resolve_endpoint(env=None, config=None, config_path=None)` / `resolve_config(...)`: BYO resolution `PROMPT_ENHANCER_*` > `auxiliary.prompt_enhancement`; no ambient `OPENAI_*`/`GEMINI_*`, no default endpoint; enforces `2 <= timeout <= 60` and `http(s)` without embedded credentials. Fails closed with a message naming what to set.
  - `build_messages(mode, text)`, `apply_output_cleanup()`, `check_drift()`, `preserved_tokens()`.
  - `call_llm(...)`: thin lazy import of `agent.auxiliary_client.call_llm` (injectable `llm=` for tests); `_complete()` passes `task="prompt_enhancement"` and reads the real route from the `route_info` out-parameter.
  - `run_enhancement(text, mode, route=...)` & `enhance(text, mode="enhance_prompt", **kwargs)`: the one enhance path shared by the tool, the RPCs and the desktop.
  - `validate_route()`, `set_route()`, `get_route()`, `clear_routes()`: process-scoped picker selection (`ALLOWED_PROMPT_MODELS`, no credentials accepted from the renderer).
  - `register(ctx)`: `register_tool` (`prompt_enhance`, `TOOL_SCHEMA`), `register_auxiliary_task("prompt_enhancement", defaults={"timeout": 60})`, `register_rpc("spec" | "set_route" | "enhance_route")` — public APIs only, no core patch.

### Desktop ESM Plugin (`hermes-plugin/desktop/plugin.js`)
- **Constants & Catalog:** `ID = 'prompt-enhancer'`, `MAX_INPUT_CHARS = 8000`, `PAGE_PATH = '/prompt-enhancer'`, `RETRY_DELAYS_MS = [3000, 5000]`.
  - `ALLOWED_PROMPT_MODELS`: `['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'openai/gpt-oss-safeguard-20b', 'allam-2-7b']`.
  - `isAllowedPromptModel(modelId)`: Exact or router-prefixed (`/<allowed>`) case-insensitive match.
  - `filterPromptProviders(catalogRows)`: Filters `model.options` rows to providers serving at least one allowed model.
- **State & Settings:** `stateByEditor` (`WeakMap`), `routeState`, `readSettings()`, `saveSettings(patch)` backed by synchronous `ctx.storage`.
- **Spec & RPC:** the pinned prompts/limits arrive over `PY_RPC('spec')` (`plugin.prompt_enhancer.spec`) and are cached per gateway; nothing prompt-related is duplicated in JS.
- **Execution & UI:**
  - `runEnhance(btnEl, onPhase, onRetry, action)`: with a picker selection it calls `PY_RPC('enhance_route')` and `assertRouteEcho()`; without one it calls `gw.request('llm.oneshot', ..., task: 'prompt_enhancement')` on the durable `auxiliary.prompt_enhancement` route.
  - `revert(btnEl, onPhase)`: Restores `st.backup` only if draft still equals `st.lastApplied`.
  - `RouteMenuContent`, `EnhanceButton`, `SettingsPage`, default export `{ id, name, description, register(ctx) }`.

---

## 3. Claude Code Local Mod (`claude-code-plugin/`)

| File | Key Exports & Symbols |
| --- | --- |
| `.claude-plugin/plugin.json` | Defines `userConfig` for `provider` (`groq \| openrouter \| ollama \| custom \| claude`) plus per-provider model, base URL, and `sensitive: true` API key fields |
| `hooks/providers.ts` | `PROVIDERS`, `PROVIDER_IDS`, `PLUGIN_ID`, `CLAUDE_MODELS`, `TEST_SYSTEM`, `TEST_TEXT`, `readConfig()`, `live`, `routeOf()`, `checkBaseUrl()`, `redact()`, `checkRoute()`, `chat()`, `listModels()`, `parseHermesProviders()`, `configValues()`, `manualSave()`, `summary()` |
| `hooks/register.tsx` | `ENHANCE`, `GRAMMAR`, `KEEP_REFS`, `MAX_DRAFT`, atoms (`hasDraft`, `phase`, `undo`, `desk`), `complete()`, `rewriteBox()`, `revert()`, `rewriteDesk()`, `command()`, `register()` (mounts `AbovePrompt` band and registers `/enhance`, `/enhance-grammar`, `/enhance-revert`) |
| `hooks/wizard.tsx` | `registerWizard()`, `registerSetupCommand()`, `setup` atom, module `pendingKey`, `loadModels()`, `runTest()`, `save()` via `claude plugin configure --values-stdin` |
| `cli/setup.mjs` | `terminalIO()`, `runSetup()`, `showSettings()`, `realDeps`, `engineShim()`, `configOf()` — standalone Node 22.18+ TypeScript-stripping wizard importing `../hooks/providers.ts` directly |
| `types/index.d.ts` | Augments `PluginState['prompt-enhancer']` (`hasDraft`, `phase`, `undo`, `desk`, `setup`) |

---

## 4. Antigravity Plugin (`antigravity-plugin/`)

| File | Key Components & Symbols |
| --- | --- |
| `plugin.json` | Plugin manifest (`name: "prompt-enhancer"`, `version: "0.4.0"`) |
| `hooks.json` | Registers `prompt-enhancer-grammar` `PreInvocation` command (`python.exe scripts/pre_invocation_hook.py`, 6 s timeout) |
| `scripts/enhance.py` | `SPEC_DIR`, `SPEC_MODE`, `MAX_DRAFT`, `LOCAL_HOSTS`, `USER_AGENT`, `TEST_TEXT`, `_load_spec()`, `_mode_spec()`, `load_spec_prompt()`, `build_ref_regex()`, `load_api_key()`, `validate_base_url()`, `extract_file_refs()`, `check_preserved_refs()`, `enhance()`, `main()` (no default endpoint/model — bring-your-own, fails closed) |
| `scripts/pre_invocation_hook.py` | Reads `invocationNum` + `lastUserInput` from stdin; emits `injectSteps[].systemMessage` + `metadata.user_markdown` when grammar edits occur, `{}` otherwise |
| `sidecars/enhancer-pane/sidecar.json` | Registers `node server.mjs` as `SIDECAR_UI_ENTRYPOINT_AUX_PANE` (`has_web_ui: true`) |
| `sidecars/enhancer-pane/server.mjs` | Node `http.createServer` on `127.0.0.1:8789` (`ANTIGRAVITY_SIDECAR_WEB_PORT`): `getSpec()`, `modeSpec()`, `specPrompt()`, `configuredEndpoint()`, `loadApiKey()`, `callEnhancer()`, `sendToConversation()` (`agentapi send-message`), `isAuthorized()` (`X-Sidecar-Token` / `?token=`), embedded dark/light UI |
| `skills/prompt-enhancer/SKILL.md` | Agent-facing skill documentation & CLI invocations |

---

## 5. Codex Plugin (`codex-plugin/`)

| File | Role |
| --- | --- |
| `.codex-plugin/plugin.json` | Bundle manifest declaring Codex skill, prompts, and Python requirements (`>=3.10`) |
| `scripts/enhance.py` | Shared zero-dependency CLI & library (`codex-prompt-enhancer/0.4.0` User-Agent, `--mode`, `--model`, `--base-url`, `--json`, `--test`, ref drift warnings) |
| `skills/prompt-enhancer/SKILL.md` | Codex skill instructions (`$prompt-enhancer`) |
| `prompts/enhance.md` | Custom slash prompt (`/prompts:enhance <draft>`) |
| `prompts/grammar.md` | Custom slash prompt (`/prompts:grammar <text>`) |

---

## 6. Windows System-Wide App (separate repository)

The `GrammarFixer` tray app is not part of this checkout — `system-wide-app/` is gitignored here and the sources live in the [`mr-yeswise/grammar-fixer`](https://github.com/mr-yeswise/grammar-fixer) repository. The `surfaces.system-wide-app` entry in `package-manifest.json` describes that app; `tools/sync_bundle.py` does not deploy it. Its layout, for reference:

| Namespace / Folder | Key Classes |
| --- | --- |
| Root | `App.xaml.cs` (startup lifecycle), `GlobalUsings.cs` (WPF vs. WinForms aliases), `GrammarFixer.csproj` (`net8.0-windows`) |
| `Core/` | `AppController` (orchestrator), `CorrectionPipeline` (400 ms debounce + 50-entry `LruCache`), `LlmEnhancerClient` (`FixGrammarAsync`, `EnhancePromptAsync`, `ProcessAsync` targeting `/chat/completions`), `KeyboardHook` (`WH_KEYBOARD_LL`), `HotkeyManager`, `UiaHelper` (UIA + clipboard fallback) |
| `Models/` | `AppSettings`, `CorrectionResult`, `Edit`, `CorrectionEngine`, `UxMode`, `DiffLineViewModel` |
| `Services/` | `SettingsService`, `CredentialService`, `DiagnosticLogger`, `AutostartHelper` |
| `UI/` | `FloatingButton`, `OverlayWindow`, `CorrectionWindow`, `SettingsWindow`, `TrayIconManager`, `DiffColorConverter`, `DiffDecorationConverter` |
