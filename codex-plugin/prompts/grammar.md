---
description: "Fix grammar, spelling, and punctuation only via your configured OpenAI-compatible endpoint without rephrasing."
argument-hint: "<draft text>"
---

Use the `prompt-enhancer` skill script (`~/.codex/skills/prompt-enhancer/scripts/enhance.py`) to fix grammar, spelling, and punctuation on the text below without rephrasing or answering it:

1. Run `python "%USERPROFILE%\.codex\skills\prompt-enhancer\scripts\enhance.py" --mode grammar --json` passing the text below on stdin.
2. Return ONLY the corrected `text` field, plus any `warnings` if a `@file` reference was flagged.

Text to fix:
$ARGUMENTS
