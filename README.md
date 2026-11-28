# Prompt Enhancer — Cross-IDE Suite (`prompt-enhancer-suite`)

One-shot **prompt enhancement** and **multilingual grammar correction** across **Hermes**, **Claude Code**, **Antigravity**, **OpenAI Codex CLI**, and **Windows Desktop (`GrammarFixer`)**.

Prompt Enhancer sharpens rough notes, dictated instructions, and multi-language drafts *before* they reach your main coding agent—typically routed to a small, fast OpenAI-compatible model **you** configure (the bundle ships no default endpoint or model), preserving primary frontier model quotas while strictly keeping `@file`, `/command`, URLs, and code identifiers verbatim.

- **License:** MIT ([`LICENSE`](LICENSE))
- **Bundle Version:** `0.5.0` ([`package-manifest.json`](package-manifest.json))
- **Codebase Wiki:** [`wiki/Home.md`](wiki/Home.md)
- **Developer Architecture Map:** [`CODEBASE.md`](CODEBASE.md)

---

## Quick start

1. **Pick an adapter:** Hermes (`hermes-plugin/`), Claude Code (`claude-code-plugin/`), Antigravity
   (`antigravity-plugin/`), Codex CLI (`codex-plugin/`), or the Windows tray app (`system-wide-app/`).
2. **Give it an endpoint and a model:** the Python adapters read `PROMPT_ENHANCER_BASE_URL` and
   `PROMPT_ENHANCER_MODEL`, plus `PROMPT_ENHANCER_API_KEY` when the host is not loopback; Claude Code stores
   the same values per provider through `/enhance-setup`; Hermes reads `auxiliary.prompt_enhancement` in
   `config.yaml` or the same env vars.
3. **Run its self-test:** `python antigravity-plugin/scripts/enhance.py --test --json` (or
   `codex-plugin/scripts/enhance.py`), `claude plugin test .` for Claude Code, or the suites in section 8.

Nothing is called until you set both. Any OpenAI-compatible service works — for example Groq
`https://api.groq.com/openai/v1`, OpenAI, OpenRouter, or a local Ollama at `http://localhost:11434/v1`.

---

## 1. Overview & Purpose

AI coding workflows suffer when voice-dictated, hurried, or non-native prompts enter the primary agent loop unpolished—causing wasted turns, misread constraints, or unintended edits. Prompt Enhancer solves this at the composer boundary with two distinct modes:

1. **Enhance Mode (`enhance` / `enhance_prompt`)**:
   - Rewrites terse or messy notes into concise (<= 1,200 chars), clear, structured engineering prompts.
   - Fixes speech-input slips and word-order errors without altering core intent, answering the prompt, or inventing tech stacks.
   - Preserves the user's input language (English, German, Arabic, mixed, etc.).
2. **Grammar Mode (`grammar` / `fix_grammar`)**:
   - Fixes spelling, grammar, punctuation, and capitalization **only**.
   - Never rephrases, expands, or changes formatting/tone.
3. **Reference Token Preservation (`KEEP_REFS` / `CHIP_CONSTRAINT`)**:
   - Explicitly instructs every model call to keep `@file`, `@path/to/file`, `@folder:`, `/commands`, `#numbers`, URLs, and backticked identifiers verbatim.
   - Python CLIs (`antigravity-plugin/scripts/enhance.py`, `codex-plugin/scripts/enhance.py`) perform post-response token drift detection and attach warnings if a reference was dropped.

---

## 2. Repository Structure

Master directory: `.` (master folder alias: `coding-hub/prompt-enhancer-plugin`).

```text
prompt-enanc/
├── README.md                     # This guide
├── CODEBASE.md                   # Engineering architecture map & invariants
├── LICENSE                       # MIT License
├── package-manifest.json         # Unified bundle manifest across all 5 targets
├── hermes-plugin/                # Hermes Python tool plugin + Desktop ESM composer button
│   ├── plugin.yaml               # Manifest (name: prompt_enhancer, v0.2.0)
│   ├── prompt_enhancer.py        # `prompt_enhance` tool + OpenAI-compatible client
│   ├── desktop/plugin.js         # ESM composer ✨ button, Revert, catalog menu & settings page
│   ├── SKILL.md
│   └── test_prompt_enhancer.py
├── claude-code-plugin/           # Claude Code local mod (`prompt-enhancer@local-mods`, v0.4.0)
│   ├── .claude-plugin/plugin.json# Manifest + multi-provider `userConfig`
│   ├── hooks/
│   │   ├── register.tsx          # AbovePrompt band, slash commands, Revert, ENHANCE/GRAMMAR prompts
│   │   ├── providers.ts          # Provider table, HTTPS rule, redaction, Hermes preset parser
│   │   └── wizard.tsx            # Interactive `/enhance-setup` pane + CLI save
│   ├── cli/
│   │   ├── setup.mjs             # Standalone shell wizard (Node 22.18+)
│   │   ├── enhance-setup[.cmd]   # Cross-platform shell launchers
│   │   └── setup.test.mjs        # `node:test` wizard coverage
│   └── tests/                    # `claude plugin test` TSX tests
├── antigravity-plugin/           # Antigravity plugin (v0.4.0)
│   ├── plugin.json               # Plugin metadata & suggested prompts
│   ├── hooks.json                # PreInvocation hook (runs at `invocationNum == 1`)
│   ├── scripts/
│   │   ├── enhance.py            # Zero-dep Python CLI & library (OpenAI-compatible)
│   │   └── pre_invocation_hook.py# Auto grammar fix injector on turn start
│   ├── sidecars/enhancer-pane/
│   │   ├── sidecar.json          # Aux pane manifest (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`)
│   │   └── server.mjs            # Node HTTP workbench with Enhance / Grammar / Revert / Copy / Send
│   └── skills/prompt-enhancer/SKILL.md
├── codex-plugin/                 # OpenAI Codex CLI skill, custom prompts & CLI (v0.4.0)
│   ├── .codex-plugin/plugin.json
│   ├── scripts/enhance.py
│   ├── skills/prompt-enhancer/SKILL.md
│   └── prompts/
│       ├── enhance.md            # `/prompts:enhance <draft>`
│       └── grammar.md            # `/prompts:grammar <text>`
├── system-wide-app/              # Windows `.NET 8` WPF system-wide tray app (`GrammarFixer`)
│   └── src/GrammarFixer/         # UI Automation + WH_KEYBOARD_LL + OpenAI-compatible client
├── tests/                        # Offline Hermes test suites (`pytest` + `node:test`)
├── tools/
│   ├── sync_bundle.py            # Parity checker (`--check`) & multi-IDE deployer (`--sync`)
│   └── spec_pin.py               # Pinned-spec checker (`check`) & re-pinner (`pin`)
└── wiki/                         # Comprehensive 8-page Codebase Wiki
```

---

## 3. Cross-IDE Surface Matrix

| Surface | Extension Mechanism | UI / Trigger | Backend | Zero-Main-Quota? |
| --- | --- | --- | --- | --- |
| **Hermes Desktop** | ESM Composer Plugin | Composer `✨` button, right-click route menu, `/prompt-enhancer` settings page | Your `auxiliary.prompt_enhancement` route (fixed model allowlist) | Yes |
| **Hermes CLI / Agent** | Python Tool Plugin | Agent tool `prompt_enhance(mode, text)` | `PROMPT_ENHANCER_*` env / `config.yaml` | Depends on route |
| **Claude Code (Terminal)** | TSX `AbovePrompt` Hook | Inline `✨ Enhance` / `Fix grammar` / `↶ Revert` buttons above box + `/enhance` | Multi-provider (`groq`, `openrouter`, `ollama`, `custom`, or `claude`) | Yes (unless `claude`) |
| **Claude Code (Desktop)** | TSX `AbovePrompt` Band | Collapsible draft field inside band + `/enhance <draft>` + Send / Copy | Same `userConfig` (synced via CLI) | Yes (unless `claude`) |
| **Antigravity** | `PreInvocation` Hook + HTTP Sidecar | Auto grammar inject on turn 1 (`PreInvocation`) + Auxiliary Sidecar workbench (`enhancer-pane`) + CLI | Your endpoint via `PROMPT_ENHANCER_BASE_URL` / `PROMPT_ENHANCER_MODEL` (+ key) | Yes |
| **Codex CLI** | Skill + Custom Prompts | `$prompt-enhancer`, `/prompts:enhance`, `/prompts:grammar`, `enhance.py` | Your endpoint via `PROMPT_ENHANCER_*` | Yes |
| **Windows System-Wide** | .NET 8 WPF Tray App | Global hotkeys (`Ctrl+Alt+G`, `Ctrl+Alt+Shift+G`) + caret pill in any Win32/Electron/Chromium app | OpenAI-compatible REST (`LlmEnhancerClient.cs`) | Yes |

---

## 4. Installation Instructions

### Automated Multi-IDE Deploy (`tools/sync_bundle.py`)

Run from the root of `.`:

```powershell
# Preview any missing or drifted files across all 4 IDEs
python tools/sync_bundle.py --check

# Deploy master files into Hermes, Claude Code, Antigravity, and Codex
python tools/sync_bundle.py --sync
```

Filter to a single IDE with `--target`:

```powershell
python tools/sync_bundle.py --sync --target codex
python tools/sync_bundle.py --check --target hermes --target antigravity
```

### Per-IDE Manual Setup & Activation

#### A. Hermes (CLI + Desktop)
1. Deployed locations (Windows):
   - Python plugin: `%LOCALAPPDATA%\hermes\plugins\prompt_enhancer\`
   - Desktop ESM plugin: `%LOCALAPPDATA%\hermes\desktop-plugins\prompt-enhancer\plugin.js`
2. Set the route: `PROMPT_ENHANCER_BASE_URL` and `PROMPT_ENHANCER_MODEL` (plus `PROMPT_ENHANCER_API_KEY` for a non-loopback host), or the `auxiliary.prompt_enhancement` block in `config.yaml`. No core patch is needed — the plugin uses public Hermes APIs only.
3. Relaunch Hermes Desktop so the backend gateway loads the updated contract and `[prompt-enhancer]` appears in logs.

#### B. Claude Code (`prompt-enhancer@local-mods`)
1. Deployed location: `~/.claude/local-mods/prompt-enhancer/`
2. Validate and test from `~/.claude/local-mods/prompt-enhancer/`:
   ```bash
   claude plugin validate .
   claude plugin test .
   node --test cli/
   ```
3. Configure provider and API key safely (never commits secrets to disk):
   - Inside a session: run `/enhance-setup`
   - Or outside Claude Code: run `~/.claude/local-mods/prompt-enhancer/cli/enhance-setup` (`enhance-setup.cmd` on Windows)
   - Or via CLI stdin: `claude plugin configure prompt-enhancer@local-mods --values-stdin`
4. Reload in a running session with `/reload-plugins`, or bump `version` and run `claude plugin update prompt-enhancer@local-mods` for Desktop.

#### C. Antigravity (`prompt-enhancer`)
1. Deployed location: `~/.gemini/config/plugins/prompt-enhancer/`
2. Export `PROMPT_ENHANCER_BASE_URL` and `PROMPT_ENHANCER_MODEL`, plus `PROMPT_ENHANCER_API_KEY` (or the `GROQ_API_KEY` alias) — or store them in `%LOCALAPPDATA%\hermes\.env`.
3. Enable `prompt-enhancer` in the Antigravity Plugins Manager.
   - `hooks.json` registers the automatic `PreInvocation` grammar-correction hook (requires Python 3.10+).
   - `sidecars/enhancer-pane/sidecar.json` launches the **Prompt Enhancer** auxiliary side pane UI (requires Node.js 18+ for native `fetch`).
4. Verify with:
   ```powershell
   python antigravity-plugin/scripts/enhance.py --test
   ```

#### D. OpenAI Codex CLI (`prompt-enhancer`)
1. Deployed locations (`sync_bundle.py --sync --target codex`):
   - Skill & script: `~/.codex/skills/prompt-enhancer/SKILL.md` and `~/.codex/skills/prompt-enhancer/scripts/enhance.py`
   - Slash prompts: `~/.codex/prompts/enhance.md` and `~/.codex/prompts/grammar.md`
2. Export `PROMPT_ENHANCER_BASE_URL` and `PROMPT_ENHANCER_MODEL`, plus `PROMPT_ENHANCER_API_KEY` (or the `GROQ_API_KEY` alias) — or store them in `%LOCALAPPDATA%\hermes\.env`.
3. Test directly:
   ```powershell
   python "$env:USERPROFILE\.codex\skills\prompt-enhancer\scripts\enhance.py" --test
   ```

#### E. Windows System-Wide App (`GrammarFixer`)
1. Requires `.NET 8.0 SDK` (`win-x64`).
2. Build or publish from `system-wide-app/`:
   ```powershell
   dotnet build system-wide-app/src/GrammarFixer/GrammarFixer.csproj -c Release
   ```
3. Configure API endpoint/key via Tray Icon -> Settings (`Windows Credential Manager` stores secrets under DPAPI; never stored in `settings.json`).

---

## 5. Configuration Options

### Supported Providers & Endpoints

| Surface | Provider Choices | Endpoint | Model | Config Store |
| --- | --- | --- | --- | --- |
| **Claude Code** | `groq`, `openrouter`, `ollama`, `custom`, `claude` | Fixed per preset (`groq`, `openrouter`), or your `ollamaBaseUrl` / `customBaseUrl` | You set it: `groqModel`, `openrouterModel`, `ollamaModel`, `customModel` or `claudeModel` — no default | `claude plugin configure` secure storage |
| **Antigravity** | Any OpenAI-compatible endpoint | `PROMPT_ENHANCER_BASE_URL` — no default | `PROMPT_ENHANCER_MODEL` — no default | Process env + `%LOCALAPPDATA%\hermes\.env` |
| **Codex CLI** | Any OpenAI-compatible endpoint | `PROMPT_ENHANCER_BASE_URL` — no default | `PROMPT_ENHANCER_MODEL` — no default | Process env + `%LOCALAPPDATA%\hermes\.env` |
| **Hermes Python** | Any OpenAI-compatible router | From `PROMPT_ENHANCER_BASE_URL` or `config.yaml` | From `PROMPT_ENHANCER_MODEL` or `config.yaml` | Env vars > `config.yaml` (`auxiliary.prompt_enhancement.{base_url,model,api_key}`) |
| **Hermes Desktop** | Live Hermes catalog (filtered) | `llm.oneshot` + `task: prompt_enhancement`, or the `enhance_route` RPC for a picker selection | Fixed allowlist (`qwen/qwen3.8-27b`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `openai/gpt-oss-safeguard-20b`, `allam-2-7b`) | `ctx.storage` (`settings` key for templates) |
| **GrammarFixer** | Gemini / Cerebras / Groq / OpenAI / Ollama | App default `https://generativelanguage.googleapis.com/v1beta/openai` (override in Settings, `OPENAI_BASE_URL` or `GEMINI_BASE_URL`) | App default `gemini-2.5-flash` | `settings.json` + Windows Credential Manager + env |

### Environment Variables (`hermes-plugin`, `antigravity-plugin`, `codex-plugin`)

| Variable | Effect | Precedence |
| --- | --- | --- |
| `PROMPT_ENHANCER_BASE_URL` | OpenAI-compatible base URL (no default) | Highest (overrides `auxiliary.prompt_enhancement` in `config.yaml`) |
| `PROMPT_ENHANCER_MODEL` | Override chat-completions model id | Highest |
| `PROMPT_ENHANCER_API_KEY` | Explicit Bearer API key | Highest |
| `PROMPT_ENHANCER_TIMEOUT` | Request timeout (`2`–`60` seconds in `hermes-plugin`) | Hermes Python plugin |
| `GROQ_API_KEY` | Accepted alias for the API key in the Antigravity/Codex Python adapters and the sidecar (falls back to `%LOCALAPPDATA%\hermes\.env`) | Only when `PROMPT_ENHANCER_API_KEY` is unset |
| `ANTIGRAVITY_SIDECAR_WEB_PORT` | Port for Antigravity sidecar UI (`default: 8789`) | Antigravity sidecar |
| `ANTIGRAVITY_SIDECAR_UI_TOKEN` | Auth token for Sidecar `POST` routes | Antigravity sidecar |

> **Security Rule (enforced across Claude Code, Hermes, Antigravity, and Codex):**
> Plain `http://` base URLs are **rejected** for remote hosts; only `localhost`, `127.0.0.1`, and `[::1]` may use `http://`. All other endpoints must use `https://`. Credentials are scrubbed from error responses (`[key]` / `[redacted]`).

---

## 6. Usage Examples

### Antigravity / Codex Python CLI

```powershell
# Fix grammar only, preserving @references and inline code
python antigravity-plugin/scripts/enhance.py --mode grammar "pls fix bug in @hooks/register.tsx where \`phase\` stuck"

# Expand rough notes via stdin and get JSON telemetry + ref warnings
"check why the build fails on @scripts/verify.py and make it pass" | python codex-plugin/scripts/enhance.py --mode enhance --json

# Target a local Ollama instance without an API key
python codex-plugin/scripts/enhance.py --base-url http://localhost:11434/v1 --model qwen3:8b --mode enhance "refactor auth"
```

### Antigravity UI & Hook Flows
- **Sidecar UI Panel:** Open **Prompt Enhancer** in the Antigravity side pane -> type draft -> click **✨ Enhance** (`Ctrl+Enter`) or **Fix Grammar** (`Alt+G`) -> click **↶ Revert** to restore original, **Copy**, or **Send to Chat**.
- **Automatic Turn-Start Grammar Hook:** Type naturally into the main chat box; on turn start (`invocationNum == 1`), `pre_invocation_hook.py` attaches a grammar-corrected version for the assistant alongside an inline `✨ Grammar fixed` markdown note. Skips slash commands (`/`) and internal system wrappers automatically.

### Claude Code Workflows
- **Terminal:** Type draft -> press **✨ Enhance** or **Fix grammar** directly above the prompt box -> click **↶ Revert** if desired. Or run `/enhance <draft>`, `/enhance-grammar <draft>`, `/enhance-revert`.
- **Desktop App:** Click **✨ Enhance a prompt** above the box to open the 3-row input field -> **✨ Enhance** -> **Send** or **Copy**. Run `/enhance-setup` to switch providers or fetch live `/models`.

### Codex CLI Workflows
- Custom prompts: `/prompts:enhance inspect auth.ts and add unit tests` or `/prompts:grammar fix typos in @README.md`
- Explicit skill trigger: `$prompt-enhancer`

---

## 7. API & Protocol Reference

### A. OpenAI-Compatible Completion Request (Shared Contract)
Every non-gateway backend issues:
- **Method & URL:** `POST {base_url}/chat/completions`
- **Headers:** `Content-Type: application/json`, `Authorization: Bearer {api_key}` (when key is set)
- **Body:**
  ```json
  {
    "model": "<your-model-id>",
    "temperature": 0.2,
    "max_tokens": 1500,
    "messages": [
      { "role": "system", "content": "<ENHANCE or GRAMMAR prompt>\n\n<KEEP_REFS>" },
      { "role": "user", "content": "<draft>" }
    ]
  }
  ```
- **Post-processing:** Strips reasoning `<think>...</think>` blocks and outer markdown code fences.

### B. Antigravity Sidecar HTTP API (`127.0.0.1:8789`)
When `ANTIGRAVITY_SIDECAR_UI_TOKEN` (or `AUTH_TOKEN` / `WEB_TOKEN`) is set, `POST` routes require `X-Sidecar-Token` header or `?token=` query parameter.

| Route | Method | Body / Params | Response JSON |
| --- | --- | --- | --- |
| `/` or `/ui.html` | `GET` | — | HTML/JS Sidecar UI workbench |
| `/preload.js` | `GET` | — | Host `sidecar_sdk/preload.js` or stub |
| `/api/status` | `GET` | `?conversationId=...` | `{ "ok": true, "provider": "Custom", "model": "<your model>", "baseSet": true, "modelSet": true, "keySet": true, "conversationId": "..." }` (`provider` is `"Custom"` when a base URL is set, `""` otherwise) |
| `/api/enhance` | `POST` | `{ "text": "...", "mode": "enhance" \| "grammar", "model"?: "..." }` | `{ "ok": true, "text": "...", "model": "...", "elapsedMs": 142 }` |
| `/api/send` | `POST` | `{ "conversationId": "...", "message": "..." }` | `{ "ok": true, "output": "..." }` (invokes `agentapi send-message`) |

### C. Antigravity CLI JSON Schema (`enhance.py --json`)
```json
{
  "text": "Rewritten prompt text...",
  "model": "qwen/qwen3.8-27b",
  "warnings": ["Optional list if any @file reference was altered"]
}
```
On validation or HTTP failure, emits `{ "error": "<redacted message>" }` with exit code `1`.

### D. Hermes Tool & RPC Contracts
- **Python Tool (`prompt_enhance`):** Schema takes `{"mode": "enhance_prompt" | "fix_grammar", "text": "..."}` (`additionalProperties: false`).
- **Gateway RPC (`llm.oneshot`):** Called with `task: 'prompt_enhancement'` and no route fields, so it uses the durable `auxiliary.prompt_enhancement` route. An explicit picker selection calls `plugin.prompt_enhancer.enhance_route` with `provider`/`model` instead, and the returned route is verified — a mismatch is an error, never a silent substitution.

---

## 8. Testing & Verification

See [`wiki/Testing-and-Verification.md`](wiki/Testing-and-Verification.md) for the complete verification matrix. Quick commands from the repo root:

```powershell
# 1. Verify bundle parity across all 4 IDEs
python tools/sync_bundle.py --check

# 2. Hermes Python plugin offline suite (pytest)
python -m pytest tests hermes-plugin/test_prompt_enhancer.py -q

# 3. Hermes Desktop ESM checks
node --check hermes-plugin/desktop/plugin.js
node --test tests/desktop-plugin.test.cjs

# 4. Claude Code shell wizard tests
node --test claude-code-plugin/cli/setup.test.mjs

# 5. Antigravity & Codex live self-tests (need PROMPT_ENHANCER_BASE_URL + PROMPT_ENHANCER_MODEL, and a key for a remote endpoint)
python antigravity-plugin/scripts/enhance.py --test --json
python codex-plugin/scripts/enhance.py --test --json
```

---

## 9. Troubleshooting Guide

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| `No API key found. Set PROMPT_ENHANCER_API_KEY ...` | Key is missing from env and `%LOCALAPPDATA%\hermes\.env` | Export `PROMPT_ENHANCER_API_KEY` (or the `GROQ_API_KEY` alias) or add it to Hermes `.env`. Never commit `.env`. |
| `No endpoint configured (bring your own endpoint; there is no default)` | Neither `--base-url` nor `PROMPT_ENHANCER_BASE_URL` is set | Set `PROMPT_ENHANCER_BASE_URL` (and `PROMPT_ENHANCER_MODEL`) or pass `--base-url` / `--model`. |
| `Provider HTTP 401` / `rejected the API key (401)` | Expired, revoked, or wrong-provider key | Re-enter key via `/enhance-setup` (Claude Code) or update `.env`. |
| `Plain http is only allowed for localhost` | Remote endpoint URL starts with `http://` | Change scheme to `https://`. |
| Hermes Desktop fails with `Extra inputs are not permitted` | Stale `llm.oneshot` request shape in an older `plugin.js` | Refresh the desktop plugin with `python tools/sync_bundle.py --sync --target hermes` and restart Hermes Desktop. |
| Changes to Hermes Desktop button don't appear | Only one copy of `plugin.js` was edited | Run `python tools/sync_bundle.py --sync --target hermes`. |
| Sidecar `Send to Chat` returns 400/502 | Sidecar opened outside an active conversation or `agentapi` unavailable | Click **Copy** instead and paste into chat. |
| Antigravity `PreInvocation` hook appears to do nothing | Intentional fail-open behavior on no-op / slash cmd / timeout | Run `pre_invocation_hook.py` manually with JSON stdin `{"invocationNum":1,"lastUserInput":"this are bad"}` to inspect output. |

---

## 10. Maintenance & Release Workflow

1. Edit source files **only** inside this master folder (`.`), never only inside `~/.claude/`, `~/.gemini/`, `~/.codex/`, or `%LOCALAPPDATA%\hermes\`.
2. Update version numbers in `package-manifest.json`, component manifests (`.claude-plugin/plugin.json`, `antigravity-plugin/plugin.json`, `codex-plugin/.codex-plugin/plugin.json`, `hermes-plugin/plugin.yaml`), and [`wiki/Changelog.md`](wiki/Changelog.md).
3. Run all offline & self-test suites, then deploy everywhere with:
   ```powershell
   python tools/sync_bundle.py --sync
   python tools/sync_bundle.py --check
   ```
4. For Claude Code Desktop sessions, additionally run `claude plugin update prompt-enhancer@local-mods` from `claude-code-plugin/`.
5. After a Hermes update, re-run `python tools/sync_bundle.py --check --target hermes`. The Hermes plugin needs no core patch, so there is no `local/patches` step.
