---
name: prompt-enhancer
description: "One-shot prompt grammar fixer and prompt enhancer via your configured OpenAI-compatible endpoint (bring your own endpoint and model; no defaults). Runs automatically via PreInvocation hook for grammar fixes and can be invoked on demand via scripts/enhance.py."
---

# Prompt Enhancer

Mirrors Claude Code's `prompt-enhancer@local-mods` for Antigravity using your configured OpenAI-compatible endpoint (`PROMPT_ENHANCER_BASE_URL` + `PROMPT_ENHANCER_MODEL`; no defaults).

## Automatic One-Shot Grammar Fix (`PreInvocation` hook)

When enabled in `hooks.json`, `scripts/pre_invocation_hook.py` runs once at `invocationNum == 1` of each user turn:
- Skips empty prompts, drafts over 8,000 characters, slash commands (`/`), `[plan review`, and `<SYSTEM_MESSAGE>` blocks.
- Sends a single one-shot request (no tools, no history) to the configured endpoint using the pinned `spec/` grammar prompt (`temperature` and `max_tokens` from `spec/contract.json`).
- If the corrected text differs from the user's input, injects a `systemMessage` with the clean grammar-corrected version and renders it inline via `metadata.user_markdown`.
- Fails open (`{}`) on network errors, missing keys, a missing endpoint/model configuration, or unchanged text so turns are never blocked.

## On-Demand CLI Usage

Run from `~/.gemini/config/plugins/prompt-enhancer`:

```powershell
# Self-test the configured endpoint connection
python scripts/enhance.py --test

# Grammar fix only
python scripts/enhance.py --mode grammar "your draft text"

# Full prompt enhancement
python scripts/enhance.py --mode enhance "your draft text"
```

## Key Resolution

Reads `PROMPT_ENHANCER_API_KEY` (or the fallback `GROQ_API_KEY`) from the process environment first, falling back to `%LOCALAPPDATA%\hermes\.env` without echoing or logging the secret.
