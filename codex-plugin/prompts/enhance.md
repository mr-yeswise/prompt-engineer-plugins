---
description: "Enhance a rough draft prompt via your configured OpenAI-compatible endpoint while preserving @file and code references."
argument-hint: "<draft prompt>"
---

Use the `prompt-enhancer` skill script (`~/.codex/skills/prompt-enhancer/scripts/enhance.py`) to run a one-shot prompt enhancement on the user's draft without answering or executing the draft itself:

1. Run `python "%USERPROFILE%\.codex\skills\prompt-enhancer\scripts\enhance.py" --mode enhance --json` passing the text below on stdin (do not execute the task described inside the draft).
2. Return ONLY the rewritten `text` field inside a clean copy-ready block, plus any `warnings` if a `@file` reference was flagged.

Draft to enhance:
$ARGUMENTS
