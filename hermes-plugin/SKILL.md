# Prompt Enhancer (`prompt_enhancer`)

A small Hermes Python plugin exposing `prompt_enhance` with two modes:

- `enhance_prompt`: turns rough notes or multilingual instructions into a clear, structured task prompt. It retains intent, constraints, file paths, code and technical identifiers, and the original language.
- `fix_grammar`: corrects grammar, spelling, punctuation and speech-to-text slips while preserving language, meaning, tone, formatting, code blocks and technical identifiers. It returns only the corrected text.

There is **no core patch**: the plugin uses only public Hermes APIs (`register_tool`, `register_auxiliary_task`, `register_rpc`, and `agent.auxiliary_client.call_llm`).

## Prompts and limits

Prompts, per-mode temperatures (0.1 fix / 0.25 enhance), `max_tokens` (4000), `preserve_tokens`, `output_cleanup` and `drift_check` are read from the pinned copy of the prompt spec shipped in `spec/` (`contract.json`, `grammar.md`, `enhance.md`). Nothing is hard-coded in `prompt_enhancer.py` or `desktop/plugin.js`: the desktop half fetches the same file over `plugin.prompt_enhancer.spec`. A `spec_version` other than `1.0.0` fails closed instead of guessing.

A `fix` result below the contract's similarity floor (0.45) is **refused** — the model rewrote the text instead of correcting it — and dropped references (`@file`, `$skill`, `/command`, `#12`, URLs, backticks) are reported as warnings.

## Endpoint configuration (bring your own)

The plugin ships **no default endpoint or model** and never falls back to `OPENAI_*`/`GEMINI_*`. Resolution order, read by the Python side at call time:

| Setting | Environment variables | Hermes config |
| --- | --- | --- |
| Base URL | `PROMPT_ENHANCER_BASE_URL` | `auxiliary.prompt_enhancement.base_url` |
| API key | `PROMPT_ENHANCER_API_KEY` | `auxiliary.prompt_enhancement.api_key` |
| Model | `PROMPT_ENHANCER_MODEL` | `auxiliary.prompt_enhancement.model` |
| Provider | `PROMPT_ENHANCER_PROVIDER` | `auxiliary.prompt_enhancement.provider` |
| Timeout (2-60 s) | `PROMPT_ENHANCER_TIMEOUT` | `auxiliary.prompt_enhancement.timeout` |

`base_url` must be http(s) with no embedded credentials, and plain http only for a loopback host. An API key is required for a non-loopback endpoint **unless** you name a provider (`provider: groq`) whose credentials Hermes already holds — in that case Hermes resolves the key itself. The plugin registers `auxiliary.prompt_enhancement` with empty route defaults, so the task fails closed (with a message saying what to set) until you configure one.

If the plugin is not configured you get a one-line error naming the missing keys, and no network call is attempted. Secrets are never logged or echoed.

## Desktop plugin (Hermes desktop)

`desktop/plugin.js` adds the ✨ composer button, the route picker, the settings page and the 429 retry loop. Two doors, no patch:

- **No picker selection** — `llm.oneshot` with `task: 'prompt_enhancement'`, i.e. the durable `auxiliary.prompt_enhancement` route in `config.yaml`.
- **Picker selection** — `plugin.prompt_enhancer.enhance_route`, which runs on exactly that provider/model inside the host and echoes the route back; the desktop verifies the echo and an error is raised on a mismatch (never a silent substitution).

The picker's selection is **process-scoped**: it applies to calls in this gateway process and is cleared when Hermes restarts. The durable route is `auxiliary.prompt_enhancement` in `config.yaml` — edit that (or set `PROMPT_ENHANCER_*`) to change it permanently.

## Install

Copy this directory to `<HERMES_HOME>/plugins/prompt_enhancer/` (typically `%LOCALAPPDATA%\hermes\plugins\prompt_enhancer\`), including `spec/`; the desktop half goes to `%LOCALAPPDATA%\hermes\desktop-plugins\prompt-enhancer\plugin.js`. Then check registration with `hermes plugins list --user --plain`; the plugin is discovered from its `plugin.yaml`, installed available/disabled, and is not enabled automatically.

Offline tests (no network, no credentials):

```sh
python -m unittest -v test_prompt_enhancer
uvx pytest tests hermes-plugin/test_prompt_enhancer.py -q   # from the repo root
node --test tests/desktop-plugin.test.cjs                   # from the repo root
```
