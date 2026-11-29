# Prompt Enhancer Cross-IDE Suite (developer architecture map)

Unified master repository for the four cross-IDE prompt-enhancer adapters (**Hermes**, **Claude Code**, **Antigravity**, **Codex CLI**). The manifest also declares a Windows system-wide text enhancer (**`GrammarFixer`**), but that desktop app is maintained in the separate [`mr-yeswise/grammar-fixer`](https://github.com/mr-yeswise/grammar-fixer) repository and is gitignored out of this checkout (see the note below the directory tree).

For end-user setup and quick examples, see [`README.md`](README.md). For deep architectural analysis, module walkthroughs, and contributor guidelines, start at [`wiki/Home.md`](wiki/Home.md).

---

## Directory Architecture

```text
prompt-engineer-plugins/
├── README.md                         # Master installation, config & usage documentation
├── CODEBASE.md                       # THIS FILE — developer architecture map
├── LICENSE                           # MIT License
├── package-manifest.json             # Unified 5-surface bundle manifest (v0.5.0)
├── prompts/                          # Pinned prompt spec (contract.json, enhance.md, grammar.md, PINNED.json)
├── hermes-plugin/                    # Hermes Python plugin + Desktop ESM composer button
│   ├── plugin.yaml                   # Manifest (name: prompt_enhancer, version: 0.2.0)
│   ├── prompt_enhancer.py            # Python tool (`prompt_enhance`) + pinned spec + host LLM routing
│   ├── SKILL.md                      # Python plugin installation & config docs
│   ├── spec/                         # Plugin's own copy of the pinned spec (contract.json, enhance.md, grammar.md)
│   ├── desktop/
│   │   └── plugin.js                 # Desktop ESM module (composer ✨ button + settings page)
│   └── test_prompt_enhancer.py       # Standalone unittest coverage
├── claude-code-plugin/               # Claude Code local mod (`prompt-enhancer@local-mods`, v0.4.0)
│   ├── .claude-plugin/plugin.json    # Manifest + multi-provider `userConfig`
│   ├── hooks/
│   │   ├── hooks.json                # Module entrypoint (`./register.tsx`)
│   │   ├── register.tsx              # AbovePrompt band, slash commands, Revert, prompts
│   │   ├── providers.ts              # Shared provider table, HTTPS rule, redaction, HTTP client
│   │   └── wizard.tsx                # `/enhance-setup` Ink pane + CLI save
│   ├── cli/
│   │   ├── setup.mjs                 # Standalone Node 22.18+ shell wizard
│   │   ├── enhance-setup[.cmd]       # Shell launchers
│   │   └── setup.test.mjs            # `node:test` coverage for shell wizard
│   ├── types/index.d.ts              # `PluginState` type augmentation
│   ├── tests/                        # TSX tests (`enhance.test.tsx`, `setup.test.tsx`)
│   ├── README.md                     # Claude Code surface docs
│   └── codebase.md                   # Claude Code walkthrough
├── antigravity-plugin/               # Antigravity plugin (v0.4.0)
│   ├── plugin.json                   # Plugin manifest & suggested prompts
│   ├── hooks.json                    # PreInvocation grammar fix hook configuration
│   ├── scripts/
│   │   ├── enhance.py                # One-shot OpenAI-compatible CLI + token drift checker
│   │   └── pre_invocation_hook.py    # Turn-start (`invocationNum == 1`) fail-open hook
│   ├── sidecars/enhancer-pane/
│   │   ├── sidecar.json              # Sidecar UI registration (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`)
│   │   └── server.mjs                # Local HTTP server + HTML/JS auxiliary workbench
│   └── skills/prompt-enhancer/SKILL.md
├── codex-plugin/                     # OpenAI Codex CLI plugin surface (v0.4.0)
│   ├── .codex-plugin/plugin.json     # Codex plugin manifest
│   ├── prompts/
│   │   ├── enhance.md                # `/prompts:enhance` custom slash prompt
│   │   └── grammar.md                # `/prompts:grammar` custom slash prompt
│   ├── scripts/enhance.py            # Shared one-shot OpenAI-compatible CLI + token drift checker
│   ├── skills/prompt-enhancer/SKILL.md
│   └── README.md
├── system-wide-app/                  # Windows system-wide text & prompt enhancer (C# / WPF .NET 8)
│   ├── src/GrammarFixer/             # Full C# source (`Core/`, `Models/`, `Services/`, `UI/`)
│   ├── README.md
│   └── LICENSE
├── tests/                            # Offline test suites for Hermes Python + Desktop halves
│   ├── conftest.py
│   ├── test_prompt_enhancer_offline.py
│   ├── desktop-plugin.test.cjs
│   ├── helpers/load_plugin.cjs
│   └── README.md
├── tools/                            # Bundle sync + pinned-spec drift tooling
│   ├── sync_bundle.py                # Cross-IDE parity checker (`--check`) and deployer (`--sync`)
│   └── spec_pin.py                   # Re-pin the spec from upstream and check every copy (`check`)
└── wiki/                             # 8-page Codebase Wiki (`Home.md` .. `Changelog.md`)
```

> **Not in this checkout:** `system-wide-app/` (the .NET 8 WPF `GrammarFixer` tray app) and `legacy/` are listed in `.gitignore` — the desktop apps are maintained in the separate [`mr-yeswise/grammar-fixer`](https://github.com/mr-yeswise/grammar-fixer) repository, not here. The `surfaces.system-wide-app` entry in `package-manifest.json` describes that external app.

---

## Master Sync & Multi-Copy Rules

Edit source files **only** in this master directory, then run `python tools/sync_bundle.py --sync` to deploy and `python tools/sync_bundle.py --check` to confirm SHA-256 parity across all live IDE folders:

| Surface | Master Directory | Live Target(s) |
| --- | --- | --- |
| **Hermes Desktop ESM** | `hermes-plugin/desktop/plugin.js` | `%LOCALAPPDATA%\hermes\plugins\prompt_enhancer\desktop\plugin.js` **and** `%LOCALAPPDATA%\hermes\desktop-plugins\prompt-enhancer\plugin.js` |
| **Hermes Python Plugin** | `hermes-plugin/` | `%LOCALAPPDATA%\hermes\plugins\prompt_enhancer\` |
| **Claude Code Mod** | `claude-code-plugin/` | `~/.claude/local-mods/prompt-enhancer/` |
| **Antigravity Plugin** | `antigravity-plugin/` | `~/.gemini/config/plugins/prompt-enhancer/` |
| **Codex Skill & Prompts** | `codex-plugin/` | `~/.codex/skills/prompt-enhancer/` (`SKILL.md` + `scripts/enhance.py`) **and** `~/.codex/prompts/` (`enhance.md`, `grammar.md`) |

> **Hermes three-copy rule:** The desktop half (`hermes-plugin/desktop/plugin.js`) is deployed to both `%LOCALAPPDATA%\hermes\plugins\prompt_enhancer\desktop\plugin.js` and `%LOCALAPPDATA%\hermes\desktop-plugins\prompt-enhancer\plugin.js`. `desktop-plugins/` hot-reloads on save; Python gateway changes require a Hermes Desktop restart.

---

## Hermes Adapter: Public APIs Only

The Hermes adapter is **patch-free**: it needs no changes to a Hermes checkout and nothing is re-applied after `hermes update`. `hermes-plugin/prompt_enhancer.py` registers through the documented plugin API only:

- `register_tool` — the `prompt_enhance` tool (`enhance_prompt`, `fix_grammar`).
- `register_auxiliary_task('prompt_enhancement')` — owns the `auxiliary.prompt_enhancement` route block, so the picker sees it; registered with no route defaults, so the task fails closed until configured.
- `register_rpc` — `spec`, `set_route` and `enhance_route` (`plugin.prompt_enhancer.<name>`), the desktop half's only door.
- `agent.auxiliary_client.call_llm` — host-owned routing, auth and timeouts; the concrete route comes back in the public `route_info` out-parameter, so the route the desktop verifies is a real echo.

The desktop half sends `llm.oneshot` with `task: 'prompt_enhancement'` when no picker selection exists (the durable `auxiliary.prompt_enhancement` route in `config.yaml`), and calls `plugin.prompt_enhancer.enhance_route` when one does. Endpoints are bring-your-own: `PROMPT_ENHANCER_*` env, then `auxiliary.prompt_enhancement`; there is no default endpoint and no ambient `OPENAI_*`/`GEMINI_*` fallback.

Prompts and limits are **not** in the code: every adapter ships a copy of the same pinned spec (`prompts/` here, `<adapter>/spec/` after install — `contract.json`, `enhance.md`, `grammar.md`) and the desktop half reads it over the `spec` RPC. `python tools/spec_pin.py check` (CI: `.github/workflows/spec-drift.yml`) fails when a copy drifts; `python tools/spec_pin.py pin --upstream <grammar-fixer> --ref <sha>` re-pins all of them from the upstream source of truth. A `spec_version` other than `1.0.0` fails closed instead of guessing.

---

## `system-wide-app/` Overview (`GrammarFixer`)

System-wide Windows utility built with `.NET 8.0` WPF (`net8.0-windows`, `win-x64`) capturing focused or selected text across Win32, Chromium, Electron, and Office apps via UI Automation (`Core/UiaHelper.cs`) and low-level keyboard hooks (`Core/KeyboardHook.cs`).

- **Engine (`Core/LlmEnhancerClient.cs` & `Core/CorrectionPipeline.cs`)**: Debounced processing (default `400 ms`) backed by a 50-entry `LruCache`, routing `EnhancementMode.FixGrammar` (`temperature = 0.1`) or `EnhancementMode.EnhancePrompt` (`temperature = 0.3`) to any OpenAI-compatible `/chat/completions` endpoint (default: Gemini `gemini-2.5-flash`).
- **UI**: Caret `FloatingButton`, diff `OverlayWindow`, floating `CorrectionWindow` (`Ctrl+Alt+Shift+G`), `SettingsWindow`, and `TrayIconManager`.
- **Credentials**: Stored via Windows Credential Manager (`Services/CredentialService.cs`), `settings.json` (`Services/SettingsService.cs`), or `GEMINI_API_KEY` / `OPENAI_API_KEY` environment variables.

Build and run it from its own repository — the sources are not part of this checkout.

---

## Tests Summary

- **Hermes Python offline suite**: `uvx pytest tests hermes-plugin/test_prompt_enhancer.py -q`
- **Hermes Desktop JS suite**: `node --check hermes-plugin/desktop/plugin.js && node --test tests/desktop-plugin.test.cjs`
- **Pinned spec drift**: `python tools/spec_pin.py check`
- **Claude Code CLI wizard suite**: `node --test claude-code-plugin/cli/setup.test.mjs`
- **Antigravity & Codex self-tests**: `enhance.py --test --json`
- **Bundle sync parity**: `python tools/sync_bundle.py --check`
