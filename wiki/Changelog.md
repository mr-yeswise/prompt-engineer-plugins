# Changelog

Release history across the Prompt Enhancer bundle (`prompt-enhancer-suite`).

---

## `[Unreleased]`

### Changed
- **Prompt spec v1.1.0**, re-pinned from `grammar-fixer`. `grammar` changes only what is wrong, keeps the tone and returns correct text unchanged. `enhance` is no longer limited to coding prompts, keeps every requirement, name, number and example instead of aiming for 1200 characters, and keeps a method the user asked for. Both correct y and z swapped by switching between German and English keyboards.
- The Hermes adapter accepts spec `1.1.0` only. Update the plugin and its `spec/` folder together.

---

## `[0.5.0]` — 2026-11-28 — Public Release: BYO Endpoint, Patch-Free Hermes Adapter, Pinned Spec

### Added
- **Bring-your-own endpoint on all adapters**: every surface (Hermes Python + Desktop, Claude Code, Antigravity, Codex CLI) resolves a user-configured OpenAI-compatible base URL + model id (`PROMPT_ENHANCER_BASE_URL` / `PROMPT_ENHANCER_MODEL` or the surface's own config) and **fails closed** with a clear error until both are set — no default endpoint, no default model, no ambient `OPENAI_*` / `GEMINI_*` fallback.
- **Patch-free Hermes adapter**: `hermes-plugin/prompt_enhancer.py` registers exclusively through documented public APIs (`register_tool`, `register_auxiliary_task('prompt_enhancement')`, `register_rpc` for `spec` / `set_route` / `enhance_route`, and `agent.auxiliary_client.call_llm` for host-owned routing with the real route echoed back in `route_info`). No changes to a Hermes checkout are required and nothing is re-applied after `hermes update`.
- **Pinned prompt spec v1.0.0 with drift CI**: all adapters ship a copy of the same pinned spec (`contract.json`, `enhance.md`, `grammar.md`) with SHA-256 pins in `prompts/PINNED.json`; `python tools/spec_pin.py check` (CI: `.github/workflows/spec-drift.yml`) fails when any copy drifts, and a `spec_version` other than `1.0.0` fails closed.
- **Generated test fixture**: `claude-code-plugin/tests/spec-fixtures.ts` is rendered from the pinned spec by `tools/spec_pin.py` and verified against drift, so TS-side tests track the contract without hand-edited copies.
- **Documentation refreshed for public distribution**: stale internal references, dead symbol names, and vendor-specific defaults removed from `CODEBASE.md` and the wiki.

---

## `[0.4.1]` — 2026-11-15 — Hermes `llm.oneshot` Alignment & Settings Page Fix

### Fixed
- **Hermes Desktop (`hermes-plugin/desktop/plugin.js`)**:
  - Removed unsupported `provider`, `model`, and `session_id` fields from `gw.request('llm.oneshot', ...)` so requests conform to `LlmOneshotParams` (`extra="forbid"`) and route to `auxiliary.prompt_enhancement` (`groq` / `qwen/qwen3.8-27b` in `%LOCALAPPDATA%\hermes\config.yaml`).
  - Removed the `res.model` echo assertion (`LlmOneshotResult` returns `{ text }`).
  - Fixed blank/black `SettingsPage` caused by passing children as the 3rd positional arg to `jsx()` instead of `props.children` / `jsxs()`, added dark-theme token classes, and added a live **Model & Provider** selector card.
  - Verified `tools/sync_bundle.py --check` ? `38/38` files in sync (`drifted=0`).
---

## `[0.4.0]` — 2026-11-15 — Full 4-IDE Bundle, Sidecar Panel, Codex Plugin & Wiki

### Added
- **Unified Master Bundle (`package-manifest.json`, `LICENSE`, `README.md`, `tools/sync_bundle.py`)**:
  - Consolidated **Hermes**, **Claude Code**, **Antigravity**, and **Codex CLI** inside `.` (the Windows `GrammarFixer` tray app lives in the separate `mr-yeswise/grammar-fixer` repository; the manifest lists it as a fifth surface).
  - Added `tools/sync_bundle.py` supporting `--check`, `--sync`, `--target`, and `--json` for SHA-256 verification and one-command multi-IDE deployment.
- **Claude Code Surface (`claude-code-plugin/`, `v0.4.0`)**:
  - Added dual-surface `AbovePrompt` Ink band (in-place box rewrite + `↶ Revert` in Terminal; 3-state `desk` draft/result bar with **Send** / **Copy** / **Edit** / **↶ Original** in Desktop).
  - Multi-provider `userConfig` (`groq`, `openrouter`, `ollama`, `custom`, `claude`) keeping per-provider fields isolated in Claude Code secure storage.
  - Interactive `/enhance-setup` pane (`hooks/wizard.tsx`) + standalone shell setup wizard (`cli/setup.mjs` using Node 22.18+ TypeScript stripping) with Hermes `config.yaml` preset importer, live `/models` fetcher, pre-save grammar self-test, and `--values-stdin` persistence.
- **Antigravity Surface (`antigravity-plugin/`, `v0.4.0`)**:
  - Added automatic `PreInvocation` grammar-correction hook (`scripts/pre_invocation_hook.py`) gated to `invocationNum == 1` with fail-open guarantees and no-op suppression.
  - Added auxiliary-pane HTTP Sidecar Workbench (`sidecars/enhancer-pane/server.mjs` + `sidecar.json`) featuring dark/light responsive UI, **✨ Enhance** (`Ctrl+Enter`), **Fix Grammar** (`Alt+G`), **↶ Revert**, **Copy**, **Send to Chat**, and **Clear** buttons.
  - Added `scripts/enhance.py` zero-dep CLI with `--mode`, `--model`, `--base-url`, `--json`, `--test`, HTTPS base-URL validation, and `@file` / backtick reference drift warnings.
- **Codex CLI Surface (`codex-plugin/`, `v0.4.0`)**:
  - Created `.codex-plugin/plugin.json`, `skills/prompt-enhancer/SKILL.md`, custom slash prompts `/prompts:enhance` & `/prompts:grammar`, and shared CLI `scripts/enhance.py`; installed to `~/.codex/`.
- **Codebase Wiki (`wiki/`)**:
  - Published 8 engineering wiki documents (`Home`, `Architecture-Overview`, `Module-Reference`, `Code-Walkthroughs`, `Cross-IDE-Compatibility`, `Testing-and-Verification`, `Development-and-Maintenance`, `Changelog`).

---

## `[0.3.0]` — 2026-10 — Hermes Core `llm.oneshot` Route Patch & Recovery Tooling

### Added
- Committed 3-file patch on `local/patches` in `%LOCALAPPDATA%\hermes\hermes-agent` threading explicit `provider` and `model` parameters through `LlmOneshotParams`, `LlmOneshotResult`, and `run_oneshot`.
- Added strict route-echo check in `hermes-plugin/desktop/plugin.js` (`returnedModel === model`) to eliminate silent model substitution.
- Added 429 exponential retry delays (`[3000, 5000] ms`) and structured `[prompt-enhancer]` logging with automatic `safeLogError` secret redaction.
- Added recovery scripts `tools/apply_hermes_patch.py`, `tools/verify_hermes_patch.py`, and `tools/verify_update_path.py` documented in `PATCHES.md`.

---

## `[0.2.0]` — 2026-09 — Hermes Desktop Composer Button & Offline Test Suites

### Added
- `hermes-plugin/desktop/plugin.js` ESM plugin registering the composer toolbar `✨` button, per-editor `WeakMap` state isolation, right-click live `model.options` catalog menu filtered to `ALLOWED_PROMPT_MODELS`, one-click Revert with `MutationObserver` stale-draft exit, and `/prompt-enhancer` customizable templates settings page backed by synchronous `ctx.storage`.
- Added offline verification suites (`tests/test_prompt_enhancer_offline.py` + `tests/desktop-plugin.test.cjs` running in a `vm` harness with mocked SDK bindings).

---

## `[0.1.0]` — 2026-07 — Baseline Hermes Python Plugin & Windows `GrammarFixer`

### Added
- `hermes-plugin/prompt_enhancer.py` exposing `prompt_enhance(mode, text)` with two modes (`enhance_prompt`, `fix_grammar`) and lazy `resolve_config()` precedence over env vars and `config.yaml`.
- Separately, the .NET 8 WPF `GrammarFixer` tray app (now maintained in the separate `mr-yeswise/grammar-fixer` repository) shipped with: global low-level keyboard hook (`WH_KEYBOARD_LL`), `CorrectionPipeline` with 400 ms debounce + 50-entry `LruCache`, `UiaHelper` across Win32/Chromium/Electron/Office, `LlmEnhancerClient`, Windows Credential Manager DPAPI storage, `FloatingButton`, `OverlayWindow`, and `CorrectionWindow`.
