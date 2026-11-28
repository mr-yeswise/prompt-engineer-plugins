# Prompt Enhancer for Codex CLI (`codex-plugin`)

One-shot grammar correction (`grammar`) and prompt enhancement (`enhance`) for OpenAI Codex CLI, backed by any OpenAI-compatible `/chat/completions` endpoint you configure. There is no default endpoint and no default model — the plugin fails closed until you set `PROMPT_ENHANCER_BASE_URL` and `PROMPT_ENHANCER_MODEL`.

## Layout

```text
codex-plugin/
├── .codex-plugin/
│   └── plugin.json                 # Codex plugin manifest (v0.4.0)
├── prompts/
│   ├── enhance.md                  # /prompts:enhance custom slash prompt
│   └── grammar.md                  # /prompts:grammar custom slash prompt
├── scripts/
│   └── enhance.py                  # Zero-dependency CLI + library
├── spec/
│   ├── contract.json               # Pinned request contract (endpoint, modes, params)
│   ├── enhance.md                  # Pinned system prompt for `enhance` mode
│   └── grammar.md                  # Pinned system prompt for `grammar` mode
├── skills/
│   └── prompt-enhancer/
│       └── SKILL.md                # Codex skill entry point ($prompt-enhancer)
└── README.md
```

## Installation (Windows / macOS / Linux)

Use the monorepo sync script from the root folder:

```powershell
python tools/sync_bundle.py --sync
```

Or copy manually into `%USERPROFILE%\.codex\` (`~/.codex/` on POSIX):

- `skills/prompt-enhancer/SKILL.md` -> `~/.codex/skills/prompt-enhancer/SKILL.md`
- `scripts/enhance.py` -> `~/.codex/skills/prompt-enhancer/scripts/enhance.py`
- `prompts/enhance.md` -> `~/.codex/prompts/enhance.md`
- `prompts/grammar.md` -> `~/.codex/prompts/grammar.md`

## Usage in Codex CLI

- Invoke the skill explicitly with `$prompt-enhancer` or use custom slash prompts:
  - `/prompts:enhance <rough draft>`
  - `/prompts:grammar <text with typos>`
- Or call the script directly from any shell:

```powershell
python "$env:USERPROFILE\.codex\skills\prompt-enhancer\scripts\enhance.py" --test
python "$env:USERPROFILE\.codex\skills\prompt-enhancer\scripts\enhance.py" --mode enhance "draft prompt"
```

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `PROMPT_ENHANCER_API_KEY` | *(none — falls back to `GROQ_API_KEY`)* | Also falls back to `%LOCALAPPDATA%\hermes\.env` |
| `GROQ_API_KEY` | — | Fallback Bearer token (works for any OpenAI-compatible endpoint that accepts a Groq-format key) |
| `PROMPT_ENHANCER_BASE_URL` | *(none — required)* | Base URL before `/chat/completions`; non-local URLs require `https://` |
| `PROMPT_ENHANCER_MODEL` | *(none — required)* | Any OpenAI-compatible chat model id |
