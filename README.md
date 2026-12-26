# Prompt Enhancer — Cross-IDE Suite (`prompt-enhancer-suite`)

One-shot **prompt enhancement** and **multilingual grammar correction** for the coding agents you already use — **Hermes**, **Claude Code**, **Antigravity**, and **OpenAI Codex CLI** — polishing rough notes, dictated instructions, and multi-language drafts *before* they reach your main agent, so primary frontier-model quota goes to real work instead of rephrasing.

[![spec-drift](https://github.com/mr-yeswise/prompt-engineer-plugins/actions/workflows/spec-drift.yml/badge.svg)](https://github.com/mr-yeswise/prompt-engineer-plugins/actions/workflows/spec-drift.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

- **Bundle version:** `0.5.0` ([`package-manifest.json`](package-manifest.json))
- **Codebase wiki:** [`wiki/Home.md`](wiki/Home.md)
- **Developer architecture map:** [`CODEBASE.md`](CODEBASE.md)

Every adapter is **bring-your-own-endpoint**: you point it at any OpenAI-compatible service (Groq, OpenAI, OpenRouter, a local Ollama, or your own deployment) and choose the model. The bundle ships **no default endpoint, no default model, and no ambient `OPENAI_*`/`GEMINI_*` fallback** — nothing is called until you configure both, and unconfigured adapters fail closed with a message that names what to set.

## Features

- **Two modes, one shared contract.** `enhance` rewrites terse or messy notes into a short, structured prompt that keeps every requirement, name, number and example, without altering intent, answering the request, or inventing requirements. `grammar` fixes spelling, grammar, punctuation, and capitalization **only** — never rephrasing, expanding, or reformatting. Both preserve the input language (English, German, Arabic, mixed).
- **Reference tokens stay verbatim.** Every request instructs the model to keep `@file`, `@path/to/file`, `@folder:`, `/commands`, `#numbers`, URLs, and backticked identifiers intact; the Python CLIs add post-response drift detection and warn if a reference was dropped.
- **Four adapters, one pinned spec.** All adapters load the same pinned prompt spec (`contract.json`, `enhance.md`, `grammar.md`, `spec_version` 1.1.0); CI (`.github/workflows/spec-drift.yml`) fails when any copy drifts, and a `spec_version` mismatch fails closed.
- **Patch-free Hermes adapter.** The Hermes plugin uses public Hermes APIs only — no core patch, so `hermes update` cannot break it.
- **Zero main-quota routing.** Every call is a stateless one-shot completion (system + user, no tools, no history) against your configured fast model.
- **Secure by default.** Plain `http://` is rejected for remote hosts (loopback only); keys are scrubbed from errors (`[key]` / `[redacted]`); Claude Code keys go to secure storage, never to shared plugin state.

## Requirements

| Adapter | Runtime |
| --- | --- |
| Hermes (CLI tool + Desktop composer button) | Python 3.10+ (stdlib only; PyYAML only when you use `config.yaml`); Hermes Desktop for the composer button |
| Claude Code (terminal + desktop) | The `claude` CLI; Node 22.18+ only for the standalone shell setup wizard |
| Antigravity | Python 3.10+ (hook + CLI); Node 18+ (the sidecar UI needs native `fetch`) |
| Codex CLI | Python 3.10+ (stdlib only) |
| Endpoint (any adapter) | An OpenAI-compatible `POST /chat/completions` service and, for non-loopback hosts, an API key |

## Install

Pick the adapters you need. `tools/sync_bundle.py` deploys all four at once, or copy manually.

### Automated multi-adapter deploy

```powershell
# Preview missing or drifted files across all 4 adapters
python tools/sync_bundle.py --check

# Deploy master files into Hermes, Claude Code, Antigravity, and Codex
python tools/sync_bundle.py --sync

# Filter to a single adapter
python tools/sync_bundle.py --sync --target codex
python tools/sync_bundle.py --check --target hermes --target antigravity
```

### Manual setup per adapter

**A. Hermes (CLI + Desktop).** Copy `hermes-plugin/` to `<HERMES_HOME>\plugins\prompt_enhancer\` (including `spec/`; typically `%LOCALAPPDATA%\hermes\plugins\prompt_enhancer\`), and `hermes-plugin/desktop/plugin.js` to `<HERMES_HOME>\desktop-plugins\prompt-enhancer\plugin.js`. Check registration with `hermes plugins list --user --plain` (the plugin installs available/disabled and is not enabled automatically), then restart Hermes Desktop so the gateway loads it and `[prompt-enhancer]` appears in the logs. See [`hermes-plugin/SKILL.md`](hermes-plugin/SKILL.md).

**B. Claude Code.** Copy `claude-code-plugin/` to `~/.claude/local-mods/prompt-enhancer/`. Then, from that directory:

```bash
claude plugin validate .
claude plugin test .
```

Run `/enhance-setup` inside a session to pick a provider (standalone wizard below). See [`claude-code-plugin/README.md`](claude-code-plugin/README.md).

**C. Antigravity.** Copy `antigravity-plugin/` to `~/.gemini/config/plugins/prompt-enhancer/` and enable `prompt-enhancer` in the Antigravity Plugins Manager. `hooks.json` registers the automatic turn-start grammar hook (Python 3.10+); `sidecars/enhancer-pane/sidecar.json` registers the **Prompt Enhancer** auxiliary side pane (Node 18+).

**D. Codex CLI.** Copy the skill and prompts:

```text
codex-plugin/skills/prompt-enhancer/  ->  ~/.codex/skills/prompt-enhancer/
codex-plugin/prompts/enhance.md       ->  ~/.codex/prompts/enhance.md
codex-plugin/prompts/grammar.md       ->  ~/.codex/prompts/grammar.md
```

(Or run `python tools/sync_bundle.py --sync --target codex`.)

**Windows system-wide use.** If you want a tray app that grammar-fixes text in *any* Windows application (not just these agents), see the separate [mr-yeswise/grammar-fixer](https://github.com/mr-yeswise/grammar-fixer) repository — it is not part of this bundle.

## Configure

All four adapters need two things: a **base URL** (the OpenAI-compatible root, before `/chat/completions`) and a **model id**. Non-loopback hosts also need an **API key**.

### Environment variables (Hermes Python, Antigravity, Codex)

| Variable | Effect |
| --- | --- |
| `PROMPT_ENHANCER_BASE_URL` | OpenAI-compatible base URL (no default; plain `http://` only for `localhost` / `127.0.0.1` / `[::1]`) |
| `PROMPT_ENHANCER_MODEL` | Model id to send (no default) |
| `PROMPT_ENHANCER_API_KEY` | Bearer key (required unless the host is loopback) |
| `GROQ_API_KEY` | Accepted alias for the key in the Antigravity/Codex CLIs and sidecar; read after the process env, and (Windows) from `%LOCALAPPDATA%\hermes\.env` |
| `PROMPT_ENHANCER_PROVIDER` | Optional first-class provider id (Hermes only) — lets the host resolve the key itself |
| `PROMPT_ENHANCER_TIMEOUT` | Request timeout in seconds, 2–60, default 30 (Hermes only) |
| `ANTIGRAVITY_SIDECAR_WEB_PORT` | Sidecar UI port (default `8789`) |
| `ANTIGRAVITY_SIDECAR_UI_TOKEN` | Optional token; when set, sidecar `POST` routes require `X-Sidecar-Token` or `?token=` |

### Hermes

Env vars win; otherwise the Python side reads the `auxiliary.prompt_enhancement` block in `config.yaml`:

```yaml
auxiliary:
  prompt_enhancement:
    base_url: https://api.groq.com/openai/v1
    model: qwen/qwen3.8-27b
    api_key: ***
```

The Desktop composer button routes through the same block, or through a one-off right-click picker selection (process-scoped; it is never persisted, and the returned route is verified — a mismatch is an error, never a silent substitution). The picker's catalog is filtered to a fixed allowlist of fast models: `qwen/qwen3.8-27b`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `openai/gpt-oss-safeguard-20b`, `allam-2-7b`.

### Claude Code

Provider settings live in Claude Code secure storage, set through one of:

- `/enhance-setup` inside a session (interactive pane: provider → connection → model → live test → save),
- the standalone wizard, no Claude Code session needed (Node 22.18+):
  ```bash
  ~/.claude/local-mods/prompt-enhancer/cli/enhance-setup                       # bash/zsh/Git Bash
  %USERPROFILE%\.claude\local-mods\prompt-enhancer\cli\enhance-setup.cmd       # cmd/PowerShell
  ```
- or `claude plugin configure prompt-enhancer@local-mods --values-stdin` with JSON on stdin.

Providers: `groq`, `openrouter`, `ollama`, `custom` (any OpenAI-compatible URL), or `claude` (uses the session's own login). Each provider keeps its own fields, so switching providers loses nothing. `/enhance-setup show` prints the settings with keys shown only as `set` / `not set`.

### Worked example: Groq (example provider, not a default)

```powershell
# Windows PowerShell
$env:PROMPT_ENHANCER_BASE_URL = "https://api.groq.com/openai/v1"
$env:PROMPT_ENHANCER_MODEL    = "qwen/qwen3.8-27b"
$env:PROMPT_ENHANCER_API_KEY  = "gsk_..."
python antigravity-plugin/scripts/enhance.py --test
```

```bash
# Linux/macOS — same for a local Ollama, no key needed on loopback
export PROMPT_ENHANCER_BASE_URL="http://localhost:11434/v1"
export PROMPT_ENHANCER_MODEL="qwen3:8b"
python codex-plugin/scripts/enhance.py --test
```

## Usage

**Hermes.** Ask the agent to use the `prompt_enhance(mode, text)` tool, or in Hermes Desktop click the `✨` composer button (right-click to pick a provider/model from the catalog; click again to Revert). Settings page: `/prompt-enhancer`.

**Claude Code.**
- *Terminal:* type your draft → **`✨ Enhance`** or **Fix grammar** appears above the prompt box → **`↶ Revert`** restores the original. Slash equivalents: `/enhance <draft>`, `/enhance-grammar <draft>`, `/enhance-revert`.
- *Desktop:* the band above the box has its own field: type there, **`✨ Enhance`**, then **Send** or **Copy**. `/enhance <draft>` in the normal box works too.

**Antigravity.**
- *Automatic:* on the first model call of each turn, `pre_invocation_hook.py` attaches a grammar-corrected version of your input (fail-open: empty input, slash commands, unchanged text, and errors produce no output).
- *Side pane:* open **Prompt Enhancer** in the side pane → **`✨ Enhance`** (`Ctrl+Enter`) or **Fix Grammar** (`Alt+G`) → **`↶ Revert`** / **Copy** / **Send to Chat**.
- *CLI:* `python ~/.gemini/config/plugins/prompt-enhancer/scripts/enhance.py --mode enhance "your draft"`.

**Codex CLI.** `/prompts:enhance <rough draft>`, `/prompts:grammar <text with typos>`, or the skill `$prompt-enhancer`. The CLI also runs from any shell (text is a positional argument, or stdin when omitted):

```bash
python codex-plugin/scripts/enhance.py --mode grammar "pls fix bug in @hooks/register.tsx where phase is stuck"

cat my-draft.txt | python codex-plugin/scripts/enhance.py --mode enhance --json

# One-off endpoint override (local Ollama, no key needed)
python codex-plugin/scripts/enhance.py --base-url http://localhost:11434/v1 --model qwen3:8b --mode enhance "refactor auth"
```

`--test` runs one short grammar round-trip against your configured endpoint and prints the model that answered. `--json` emits `{"text", "model", "warnings"}` on success, or `{"error": "<redacted message>"}` with exit code 1 on failure; `warnings` lists reference tokens the model dropped.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `No endpoint configured (bring your own endpoint; there is no default)` | Neither `--base-url` nor `PROMPT_ENHANCER_BASE_URL` is set (and no `auxiliary.prompt_enhancement` block for Hermes) | Set `PROMPT_ENHANCER_BASE_URL` + `PROMPT_ENHANCER_MODEL` (plus a key), or pass `--base-url` / `--model` |
| `No API key found. Set PROMPT_ENHANCER_API_KEY ...` | Key missing from the process env (and from `%LOCALAPPDATA%\hermes\.env` on Windows) | Export `PROMPT_ENHANCER_API_KEY` (or `GROQ_API_KEY`), or name a provider the host already holds credentials for (`PROMPT_ENHANCER_PROVIDER`, Hermes) |
| `Provider HTTP 401` / key rejected | Expired, revoked, or wrong-provider key | Re-enter the key — `/enhance-setup` for Claude Code, env/`.env` for the Python CLIs |
| `Plain http is only allowed for localhost` | Remote endpoint URL starts with `http://` | Use `https://` for anything off this machine |
| Adapter refuses to run with a `spec_version` error | A spec copy was hand-edited or drifted | Re-deploy with `python tools/sync_bundle.py --sync`, then verify with `python tools/spec_pin.py check` |
| Hermes Desktop button changes don't appear | Stale or out-of-sync deployed copies | `python tools/sync_bundle.py --sync --target hermes`; `desktop-plugins/` hot-reloads, but the Python half needs a Hermes Desktop restart |
| Sidecar **Send to Chat** returns an error | Sidecar opened outside an active conversation, or `agentapi` unavailable | Click **Copy** instead and paste into the chat |
| Antigravity `PreInvocation` hook appears to do nothing | Intentional fail-open (no-op, slash command, error, or missing config) | Run the hook manually with JSON on stdin: `{"invocationNum": 1, "lastUserInput": "this are bad"}` and inspect the output |

## Development

From the repo root, offline (no credentials, no network):

```powershell
# Bundle parity across all 4 adapters
python tools/sync_bundle.py --check

# Pinned spec drift (also runs in CI: .github/workflows/spec-drift.yml)
python tools/spec_pin.py check

# Hermes Python plugin offline suite (pytest, stubbed LLM)
uvx pytest tests hermes-plugin/test_prompt_enhancer.py -q

# Hermes Desktop ESM checks
node --check hermes-plugin/desktop/plugin.js
node --test tests/desktop-plugin.test.cjs

# Claude Code shell wizard tests
node --test claude-code-plugin/cli/setup.test.mjs

# Python compile checks + sidecar syntax
python -m py_compile antigravity-plugin/scripts/enhance.py antigravity-plugin/scripts/pre_invocation_hook.py codex-plugin/scripts/enhance.py
node --check antigravity-plugin/sidecars/enhancer-pane/server.mjs
```

Live self-tests (need your configured endpoint, plus a key for a remote one):

```powershell
python antigravity-plugin/scripts/enhance.py --test --json
python codex-plugin/scripts/enhance.py --test --json
```

Full matrix, including per-adapter manual smoke checks: [`wiki/Testing-and-Verification.md`](wiki/Testing-and-Verification.md). Release workflow and the mandatory security checklist: [`wiki/Development-and-Maintenance.md`](wiki/Development-and-Maintenance.md).

## Project layout

```text
.
├── README.md                     # This guide
├── CODEBASE.md                   # Developer architecture map
├── LICENSE                       # MIT
├── package-manifest.json         # Unified 4-adapter bundle manifest (v0.5.0)
├── prompts/                      # Pinned prompt spec (contract.json, enhance.md, grammar.md, PINNED.json)
├── hermes-plugin/                # Hermes Python tool plugin + Desktop ESM composer button
│   ├── plugin.yaml
│   ├── prompt_enhancer.py
│   ├── SKILL.md
│   ├── spec/                     # Pinned spec copy (byte-identical to prompts/)
│   ├── desktop/plugin.js
│   └── test_prompt_enhancer.py
├── claude-code-plugin/           # Claude Code local mod (AbovePrompt band + /enhance-setup)
│   ├── .claude-plugin/plugin.json
│   ├── hooks/                    # register.tsx, providers.ts, wizard.tsx, hooks.json
│   ├── cli/                      # setup.mjs shell wizard + launchers + tests
│   ├── spec/
│   ├── tests/
│   └── README.md
├── antigravity-plugin/           # Antigravity plugin (PreInvocation hook + sidecar UI + CLI)
│   ├── plugin.json
│   ├── hooks.json
│   ├── scripts/                  # enhance.py, pre_invocation_hook.py
│   ├── sidecars/enhancer-pane/   # sidecar.json, server.mjs
│   ├── skills/prompt-enhancer/
│   └── spec/
├── codex-plugin/                 # Codex CLI skill + custom prompts + CLI
│   ├── .codex-plugin/plugin.json
│   ├── skills/prompt-enhancer/
│   ├── prompts/                  # enhance.md, grammar.md (deploy to ~/.codex/prompts/)
│   ├── scripts/enhance.py
│   └── spec/
├── tests/                        # Offline Hermes suites (pytest + node:test) + helpers
├── tools/
│   ├── sync_bundle.py            # Parity checker (--check) & multi-adapter deployer (--sync)
│   └── spec_pin.py               # Pinned-spec checker (check) & re-pinner (pin)
└── wiki/                         # 8-page engineering wiki
```

Deeper docs: [`wiki/Home.md`](wiki/Home.md) (navigation), [`wiki/Architecture-Overview.md`](wiki/Architecture-Overview.md), [`wiki/Module-Reference.md`](wiki/Module-Reference.md), [`wiki/Code-Walkthroughs.md`](wiki/Code-Walkthroughs.md), [`wiki/Cross-IDE-Compatibility.md`](wiki/Cross-IDE-Compatibility.md), [`claude-code-plugin/README.md`](claude-code-plugin/README.md) and [`claude-code-plugin/codebase.md`](claude-code-plugin/codebase.md), [`codex-plugin/README.md`](codex-plugin/README.md), [`hermes-plugin/SKILL.md`](hermes-plugin/SKILL.md).

## Security note

- **Where keys live:** Claude Code — its secure storage (`claude plugin configure`), never in shared plugin state. Antigravity/Codex CLIs — process env or, on Windows, `%LOCALAPPDATA%\hermes\.env`. Hermes — env vars or the `auxiliary.prompt_enhancement` block in `config.yaml`. Nothing is ever written into this repo.
- **What is sent where:** each request is one `POST {base_url}/chat/completions` carrying your draft text (plus the pinned system prompt) to **the endpoint you configured** — nowhere else. No telemetry, no analytics, no fallback provider.
- **Transport:** plain `http://` is rejected for remote hosts; only `localhost`, `127.0.0.1`, and `[::1]` may use it.
- **Error handling:** keys are scrubbed from all error output (`[key]` / `[redacted]`) before display or logging.

## Contributing

Read [`wiki/Development-and-Maintenance.md`](wiki/Development-and-Maintenance.md) — the source-of-truth rule (edit in this repo, then `python tools/sync_bundle.py --sync`), the mandatory security checklist, and the release checklist. Prompt changes go through the pinned-spec workflow (`tools/spec_pin.py`), never by hand-editing one adapter's `spec/`.

## License

MIT — see [`LICENSE`](LICENSE).
