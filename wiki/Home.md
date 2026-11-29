# Prompt Enhancer Codebase Wiki

Welcome to the engineering wiki for the **Prompt Enhancer Cross-IDE Suite** (`prompt-enhancer-suite`, v0.5.0).

Prompt Enhancer provides fast, stateless prompt rewriting (`enhance`) and multilingual grammar correction (`grammar`) across four AI coding environments (**Hermes**, **Claude Code**, **Antigravity**, **Codex CLI**) plus a Windows system-wide desktop utility (**`GrammarFixer`**).

---

## System Topology

```mermaid
flowchart TB
    subgraph Master["Master Repository (mr-yeswise/prompt-engineer-plugins)"]
        Manifest["package-manifest.json + LICENSE"]
        Sync["tools/sync_bundle.py (--check / --sync)"]
    end

    subgraph IDEs["IDE Plugin Targets"]
        Hermes["hermes-plugin/\nPython tool + Desktop ESM ✨ button"]
        Claude["claude-code-plugin/\nAbovePrompt TSX Band + Ink/CLI Setup"]
        Antigravity["antigravity-plugin/\nPreInvocation Hook + Sidecar Workbench"]
        Codex["codex-plugin/\n$prompt-enhancer Skill + /prompts:*"]
    end

    subgraph Sys["System-Wide Desktop Utility"]
        WPF["system-wide-app/\n.NET 8 WPF GrammarFixer"]
    end

    subgraph Inference["Stateless One-Shot Completion Backends"]
        Endpoint["Your OpenAI-compatible endpoint\n(base URL + model you set; no default)"]
        OpenAI["Other OpenAI-Compatible Hosts\n(OpenRouter, Ollama localhost, Custom)"]
        Gateway["Hermes Gateway RPC\n(llm.oneshot + task: prompt_enhancement)"]
        ClaudeSess["Claude Session Login\n($.model.complete haiku)"]
    end

    Sync --> Hermes & Claude & Antigravity & Codex
    Hermes --> Gateway
    Hermes --> Endpoint
    Claude --> Endpoint & OpenAI & ClaudeSess
    Antigravity --> Endpoint & OpenAI
    Codex --> Endpoint & OpenAI
    WPF --> Endpoint
```

---

## Wiki Navigation

| Page | Focus | Best For |
| --- | --- | --- |
| [**Architecture Overview**](Architecture-Overview.md) | Shared two-mode design, `KEEP_REFS` invariant, credential & transport security | Understanding system boundaries & why zero-quota sidecar/hooks exist |
| [**Module Reference**](Module-Reference.md) | Complete file-by-file and symbol-by-symbol index across all 5 surfaces + `tools/` | Finding exact functions, constants, types, and UI components |
| [**Code Walkthroughs**](Code-Walkthroughs.md) | Annotated execution flows for Hermes, Claude Code, Antigravity, Codex, and setup wizards | Debugging request lifecycles and state transitions |
| [**Cross-IDE Compatibility**](Cross-IDE-Compatibility.md) | Composer ownership, UI injection surfaces, config stores, and known IDE constraints | Porting changes evenly across IDEs |
| [**Testing and Verification**](Testing-and-Verification.md) | Offline test runners, live endpoint self-tests, bundle parity checks, pinned-spec checks | Running full CI/local verification before publishing |
| [**Development and Maintenance**](Development-and-Maintenance.md) | Adding providers, modifying prompts, security checklist, release checklist | Contributing features or cutting a new release |
| [**Changelog**](Changelog.md) | Release timeline from `v0.1.0` to `v0.5.0` | Reviewing historical design decisions & milestones |

---

## Quick Orientation

- **Master Repo:** [`mr-yeswise/prompt-engineer-plugins`](https://github.com/mr-yeswise/prompt-engineer-plugins) (`.`); the manifest field `master_repository_alias` is the same name
- **Endpoint & Model:** none shipped — each adapter reads your base URL and model id (`PROMPT_ENHANCER_BASE_URL` / `PROMPT_ENHANCER_MODEL`, or its own config) and fails closed until both are set
- **Primary Commands:**
  - Parity check: `python tools/sync_bundle.py --check`
  - Sync all IDEs: `python tools/sync_bundle.py --sync`
  - Live Antigravity/Codex self-test: `python antigravity-plugin/scripts/enhance.py --test --json`
