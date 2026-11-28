---
name: "prompt-enhancer"
description: "One-shot prompt grammar fixer and prompt enhancer for any OpenAI-compatible endpoint you configure (no default endpoint or model) via scripts/enhance.py."
---

# Prompt Enhancer (`prompt-enhancer`)

Two-mode prompt refinement skill for Codex CLI. Uses `scripts/enhance.py` to rewrite a draft prompt (`enhance`) or fix grammar/spelling/punctuation (`grammar`) in a single stateless completion without burning Codex primary model turns.

## Capabilities

- **`grammar` mode**: Fixes spelling, grammar, punctuation, and capitalization while preserving the original language, tone, formatting, code blocks, URLs, and `@file` / `/command` reference tokens.
- **`enhance` mode**: Transforms rough notes or dictated instructions into a concise (<= 1,200 char), well-structured coding prompt while keeping core intent and reference tokens intact.
- **Zero-dependency CLI**: Uses Python 3 standard library (`urllib.request`, `json`, `argparse`) — no third-party `pip install` needed.

## Skill Paths

```powershell
$CODEX_HOME = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { "$HOME\.codex" }
$ENHANCER = "$CODEX_HOME\skills\prompt-enhancer\scripts\enhance.py"
```

## Usage

### Self-Test Connection
```powershell
python $ENHANCER --test
```

### Fix Grammar Only
```powershell
python $ENHANCER --mode grammar "fix this grammar and keep @hooks/register.tsx intact"
```

### Enhance a Rough Draft
```powershell
python $ENHANCER --mode enhance "look at @src/app.py why does it crash on startup fix it and add tests"
```

### JSON Output (with reference drift warnings)
```powershell
python $ENHANCER --mode enhance --json "inspect @CODEBASE.md and check bugs"
```

## Environment Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PROMPT_ENHANCER_API_KEY` | *(none — falls back to `GROQ_API_KEY`)* | Primary API key |
| `GROQ_API_KEY` | *(also read from `%LOCALAPPDATA%\hermes\.env`)* | Fallback Bearer token |
| `PROMPT_ENHANCER_BASE_URL` | *(none — required)* | OpenAI-compatible base URL (`https://` required for non-local hosts) |
| `PROMPT_ENHANCER_MODEL` | *(none — required)* | Target chat-completions model id |

Never echo, print, or store API keys in workspace files or git history.
