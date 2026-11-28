# Testing and Verification

Complete testing matrix covering offline suites, live provider smoke checks, bundle parity checks, and per-IDE verification procedures.

---

## 1. Automated Verification Matrix

| Suite | Scope | Credentials Needed? | Command (from repo root) |
| --- | --- | --- | --- |
| **Bundle Parity** | Master repo vs. Hermes, Claude Code, Antigravity, Codex copies | No | `python tools/sync_bundle.py --check` |
| **Hermes Python Offline** | Pinned-spec loading, endpoint resolution (fail-closed), route echo, drift/cleanup, `prompt_enhance` tool | No (stubbed `llm=`) | `uvx pytest tests hermes-plugin/test_prompt_enhancer.py -q` |
| **Hermes Desktop ESM** | Syntax check + `vm`-context tests (`isAllowedPromptModel`, `filterPromptProviders`, spec RPC) | No | `node --check hermes-plugin/desktop/plugin.js` then `node --test tests/desktop-plugin.test.cjs` |
| **Claude Code CLI Wizard** | `terminalIO`, `runSetup`, `showSettings`, redaction, `configValues` JSON shape | No (stubbed `deps`) | `node --test claude-code-plugin/cli/setup.test.mjs` |
| **Claude Code Plugin TSX** | Manifest validation, `PluginState` types, `AbovePrompt` band, Ink wizard | No | `cd claude-code-plugin && claude plugin validate . && claude plugin test .` |
| **Antigravity Sidecar Syntax** | JavaScript ESM syntax validation | No | `node --check antigravity-plugin/sidecars/enhancer-pane/server.mjs` |
| **Antigravity & Codex Live Test** | End-to-end chat-completion grammar round-trip against your configured endpoint | Yes (endpoint + key) | `python antigravity-plugin/scripts/enhance.py --test --json` & `python codex-plugin/scripts/enhance.py --test --json` (unset endpoint fails closed with `No endpoint configured`) |
| **Pinned Spec Drift** | `prompts/` + every `<adapter>/spec/` copy vs `prompts/PINNED.json` (CI: `.github/workflows/spec-drift.yml`) | No | `python tools/spec_pin.py check` |
| **GrammarFixer Build** | `.NET 8` WPF compilation | No | `dotnet build system-wide-app/src/GrammarFixer/GrammarFixer.csproj -c Release` |

---

## 2. Per-IDE Manual & Smoke Verification

### Hermes
1. Verify all 3 desktop plugin copies match (`python tools/sync_bundle.py --check --target hermes`) and that the pinned spec is in sync (`python tools/spec_pin.py check`).
2. Open Hermes Desktop -> confirm `✨` button appears in the composer toolbar.
3. Right-click `✨` -> select a provider and model from the live catalog (e.g. a provider serving `qwen/qwen3.8-27b`).
4. Type a short draft containing an `@file:` reference -> left-click `✨` -> confirm structured rewrite preserves the `@file:` reference -> click again (Revert icon) to restore original draft -> navigate to `/prompt-enhancer` via sidebar or command palette to verify customizable templates load/save cleanly.
5. Check `%LOCALAPPDATA%\hermes\logs\desktop.log` for `[prompt-enhancer] registered` and `outcome:"ok"` structured log entries (verifying no raw secrets appear).

### Claude Code
1. Inside `claude-code-plugin/`, run `claude plugin validate .`, `claude plugin test .`, and `node --test cli/setup.test.mjs`.
2. In **Claude Code Terminal**:
   - Type a draft -> verify `✨ Enhance` and `Fix grammar` buttons appear above the box -> test both -> click `↶ Revert`.
   - Run `/enhance-setup show` and confirm secrets render only as `key set` / `key not set`.
3. In **Claude Code Desktop**:
   - Click `✨ Enhance a prompt` -> enter draft -> **✨ Enhance** -> verify **Send**, **Copy**, **Edit**, **↶ Original**.
   - Test `/enhance <draft>` in the normal prompt box.

### Antigravity
1. Confirm `prompt-enhancer` is enabled in Plugins Manager and `prompt-enhancer/enhancer-pane` is registered.
2. **CLI & Hook Test**:
   - Run `enhance.py --test --json` with your configured endpoint -> expect `{"text": "This is a short test of the prompt enhancer.", "model": "<your model id>"}`.
   - Pipe `{"invocationNum": 1, "lastUserInput": "this are broken grammar in @hooks.json"}` to `pre_invocation_hook.py` -> expect JSON containing `injectSteps[0].systemMessage`.
   - Pipe `{"invocationNum": 2, "lastUserInput": "this are broken"}` -> expect `{}` (first-turn gate respected).
3. **Sidecar Server Test**:
   - Launch `node antigravity-plugin/sidecars/enhancer-pane/server.mjs` with test port (`ANTIGRAVITY_SIDECAR_WEB_PORT=18789`), query `GET /api/status`, `GET /`, and `POST /api/enhance` (`grammar` and `enhance`), then stop process.
   - Visually test in Antigravity Auxiliary Pane: **✨ Enhance**, **Fix Grammar**, **↶ Revert**, **Copy**, **Clear**.

### Codex CLI
1. Confirm installed files exist under `~/.codex/skills/prompt-enhancer/` and `~/.codex/prompts/`.
2. Run `python "%USERPROFILE%\.codex\skills\prompt-enhancer\scripts\enhance.py" --test --json`.
3. Verify warning detection by mocking or prompting with an `@file` reference and checking `warnings` handling in `--json` mode.
4. Test `/prompts:grammar` and `/prompts:enhance` inside an interactive Codex CLI session.

### System-Wide `GrammarFixer`
1. Build with `dotnet build system-wide-app/src/GrammarFixer/GrammarFixer.csproj -c Release` (0 errors).
2. Test `Ctrl+Alt+G` on selected text in Notepad, then verify `Ctrl+Alt+Shift+G` opens `CorrectionWindow`.
3. Inspect `%LOCALAPPDATA%\GrammarFixer\logs\grammerfixer_*.log` on troubleshooting.
