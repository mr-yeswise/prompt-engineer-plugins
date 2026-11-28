---
name: prompt-enhancer
description: "One-shot prompt grammar fixer and prompt enhancer powered by Groq (qwen/qwen3.8-27b). Runs automatically via PreInvocation hook for grammar fixes and can be invoked on demand via scripts/enhance.py."
---

# Prompt Enhancer (Groq)

Mirrors Claude Code's `prompt-enhancer@local-mods` for Antigravity using Groq (`qwen/qwen3.8-27b`).

## Automatic One-Shot Grammar Fix (`PreInvocation` hook)

When enabled in `hooks.json`, `scripts/pre_invocation_hook.py` runs once at `invocationNum == 1` of each user turn:
- Skips empty prompts, drafts over 8,000 characters, slash commands (`/`), `[plan review`, and `<SYSTEM_MESSAGE>` blocks.
- Sends a single one-shot request (no tools, no history) to Groq `qwen/qwen3.8-27b` with the `GRAMMAR` + `KEEP_REFS` system prompt (`temperature: 0.2`).
- If the corrected text differs from the user's input, injects a `systemMessage` with the clean grammar-corrected version and renders it inline via `metadata.user_markdown`.
- Fails open (`{}`) on network errors, missing keys, or unchanged text so turns are never blocked.

## On-Demand CLI Usage

Run from `~/.gemini/config/plugins/prompt-enhancer`:

```powershell
# Self-test Groq connection
python scripts/enhance.py --test

# Grammar fix only
python scripts/enhance.py --mode grammar "your draft text"

# Full prompt enhancement
python scripts/enhance.py --mode enhance "your draft text"
```

## Key Resolution

Reads `GROQ_API_KEY` from the process environment first, falling back to `%LOCALAPPDATA%\hermes\.env` without echoing or logging the secret.
