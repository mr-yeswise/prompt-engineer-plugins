# Architecture Overview

## 1. Core Design Philosophy

All surfaces in `prompt-enhancer-suite` share four foundational architectural principles:

1. **Pre-Turn Interception (Zero Agent Loop Polluting):**
   Prompt polishing happens *before* or *beside* the primary agent conversation. None of the plugins spawn subagents or consume primary frontier reasoning context unless explicitly configured to do so (e.g., Claude Code's `claude` provider option).
2. **Stateless Single-Shot Completions:**
   Every enhancement or grammar call sends a minimal 2-message array (`system` + `user`), `max_tokens` (`1500` in Claude Code / Antigravity / Codex; `6048` in Hermes Desktop), and low temperature (`0.1`–`0.3`) with no tools or history.
3. **Reference Token & Language Preservation:**
   Prompts sent to coding assistants contain syntax-critical tokens (`@file`, `@path/to/file`, `@folder:`, `/commands`, `#numbers`, URLs, inline backticks). Both `ENHANCE` and `GRAMMAR` append `KEEP_REFS` (or `CHIP_CONSTRAINT` in Hermes Desktop) instructing the model never to rename, translate, or drop these anchors.
4. **Defense-in-Depth Secret Hygiene:**
   - Keys are resolved lazily at call time or isolated in secure storage (`claude plugin configure` / Windows Credential Manager DPAPI / `.env`).
   - Keys are scrubbed (`_scrub` / `redact` / `safeLogError`) from all exceptions and HTTP error bodies before UI display or console logging.
   - Plain `http://` is blocked for remote hosts (`checkBaseUrl` in TypeScript, `validate_base_url` in Python).

---

## 2. Two-Mode System Prompt Contract

| Mode | Purpose | Length Target | Language Rule | Post-Processing |
| --- | --- | --- | --- | --- |
| **`enhance` / `enhance_prompt`** | Clarify intent, structure steps, fix speech-input/homophone slips, make expected output explicit | `<= 1,200` chars | Mirror input language exactly (EN/DE/AR/ZH/mixed) | Strip `<think>...</think>`, unwrap outer code fences, strip wrapping quotes |
| **`grammar` / `fix_grammar`** | Fix spelling, grammar, punctuation, and capitalization only; never rephrase or expand | Unchanged length | Preserve original wording, tone, and formatting | Strip `<think>...</think>` and outer code fences; in Antigravity hook, suppress no-op whitespace diffs |

Max draft guards before network I/O:
- `MAX_DRAFT = 8000` characters (`hermes-plugin/desktop/plugin.js`, `claude-code-plugin/hooks/register.tsx`, `antigravity-plugin/scripts/enhance.py`, `codex-plugin/scripts/enhance.py`).

---

## 3. Cross-IDE Request Pipeline

```mermaid
sequenceDiagram
    actor User
    participant Surface as IDE UI / Hook / CLI
    participant Guard as Pre-Flight Guards
    participant Route as Config & Route Resolver
    participant API as Your OpenAI-compatible endpoint
    participant Post as Output Sanitizer & Drift Check

    User->>Surface: Draft prompt + trigger (Click / Hotkey / Hook / CLI)
    Surface->>Guard: Validate non-empty, len <= 8000, not slash/system cmd
    Guard->>Route: Resolve URL + model + key lazily (check HTTPS rule)
    Route->>API: POST /chat/completions (system = MODE + KEEP_REFS, user = draft)
    API-->>Post: HTTP 200 completion JSON
    Post->>Post: Strip <think> blocks & outer ``` fences
    Post->>Post: Verify @ref tokens & check draft didn't mutate mid-flight
    Post-->>Surface: Return rewritten text (+ backup original for 1-click Revert)
```

---

## 4. Architectural Variations by Host Constraints

| Surface | Why It Is Structured This Way | Key Pattern |
| --- | --- | --- |
| **Hermes Desktop** | Full React ESM plugin host with live catalog (`model.options`) and patched gateway RPC (`llm.oneshot`) | `WeakMap` per-editor state + route echo verification (`returnedModel === model`) + 429 exponential retry (`[3000, 5000] ms`) |
| **Hermes CLI Agent** | Exposes tool `prompt_enhance` directly to the agent toolset | `resolve_config` checks `PROMPT_ENHANCER_*` env > `config.yaml`, injectable `opener` for tests |
| **Claude Code** | Terminal owns the prompt box (`$.prompt.read/fill`), whereas Desktop owns its box externally | Dual-mode `AbovePrompt` Ink component: in-place `undo` in terminal vs. 3-state `desk` field (`collapsed` -> `open` -> `result`) on desktop |
| **Antigravity** | Extension model supports JSON lifecycle hooks (`PreInvocation`) and auxiliary webview panels (`Sidecar`) | Split design: zero-UI automatic grammar fix on `invocationNum == 1` + interactive Sidecar workbench (`server.mjs`) |
| **Codex CLI** | Supports modular `SKILL.md` directories and Markdown slash prompts (`/prompts:*`) | Reusable zero-dep Python CLI (`enhance.py`) wrapped by `SKILL.md` and `/prompts:enhance` + `/prompts:grammar` |
| **Windows `GrammarFixer`** | Targets OS-wide text inputs (browsers, Electron, Win32, Office) without IDE APIs | `WH_KEYBOARD_LL` hook -> `CorrectionPipeline` (400 ms debounce + 50-item `LruCache`) -> `LlmEnhancerClient` -> `UiaHelper` |
