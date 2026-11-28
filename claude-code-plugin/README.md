# prompt-enhancer

Rewrites a draft prompt into a clearer one (✨ Enhance) or fixes grammar only, using
a fast model, before you send it. Works with Groq, OpenRouter, Ollama, any
OpenAI-compatible endpoint, or Claude. Port of the Hermes desktop prompt-enhancer.

## Files

| File | What it holds |
| --- | --- |
| `hooks/register.tsx` | The band, `/enhance`, Revert, the rewrite rules. Header comment = map of where to edit what. |
| `hooks/providers.ts` | Provider table, settings → routes, base-URL rule, the chat and model-list calls, Hermes preset parser. |
| `hooks/wizard.tsx` | `/enhance-setup`: the setup pane, test call, save. |
| `cli/setup.mjs` | The same setup as a plain shell script, no Claude Code session needed. Launchers: `cli/enhance-setup` (sh/bash/zsh), `cli/enhance-setup.cmd` (cmd/PowerShell). |
| `codebase.md` | Guided walkthrough of the code: call paths, security rules, how-to recipes. |
| `types/index.d.ts` | Shape of the mod's `$.state` values. Add a key here before using it. |
| `tests/*.test.tsx` | `claude plugin test .` — band and rewrite tests, wizard tests. |
| `cli/setup.test.mjs` | `node --test cli/` — shell wizard tests (kept out of `tests/`). |
| `.claude-plugin/plugin.json` | Name, version, the `userConfig` settings fields. |
| `hooks/hooks.json` | Points the engine at `register.tsx`. Leave it alone. |

## How it works on each surface

- **Terminal**: the engine owns the prompt box. Buttons show above it while you have a
  draft; Enhance replaces the draft in place, Revert puts it back.
- **Desktop app**: the app owns the prompt box, and the mod can't read or write it.
  The band above the box has its own field: type there, Enhance, then Send (submits it
  as your prompt) or Copy. `/enhance <draft>` typed in the normal box works too.

## Setup: `/enhance-setup`

Opens a pane (terminal and desktop alike) with four steps:

1. **Provider**: Groq, OpenRouter, Ollama (local), Custom (OpenAI-compatible), or Claude.
   For Custom, "Copy from Hermes" offers the providers in Hermes's `config.yaml`.
2. **Connection**: base URL (Ollama/Custom) and API key. Leave the key empty to keep
   the saved one.
3. **Model**: "Load model list" fetches the endpoint's live `/models`. Filter it, pick
   one, or type an id.
4. **Test & save**: Test sends one short grammar fix and shows which provider and model
   answered. Save only works after a passing test.

`/enhance-setup show` prints every provider's settings, keys as "set" / "not set".

Each provider keeps its own fields, so switching from Groq to OpenRouter and back
loses nothing:

| Provider | Fields (`userConfig` in `plugin.json`) | Endpoint |
| --- | --- | --- |
| groq | `groqModel`, `groqApiKey` | `https://api.groq.com/openai/v1` |
| openrouter | `openrouterModel`, `openrouterApiKey` | `https://openrouter.ai/api/v1` |
| ollama | `ollamaBaseUrl`, `ollamaModel`, `ollamaApiKey` | default `http://localhost:11434/v1` |
| custom | `customName`, `customBaseUrl`, `customModel`, `customApiKey` | yours |
| claude | `claudeModel` (default `haiku`) | this session's login |

`provider` picks the active one. Keys are sensitive fields: secure storage only.

### How Save works, and the terminal fallback

A running mod can't write its own sensitive settings, so Save runs the CLI itself:
`claude plugin configure prompt-enhancer@local-mods --values-stdin`. The values go to it
as JSON on stdin, so the key travels from the pane's field straight to secure storage.
The new settings apply right away in this session, and every later session loads them.

If the CLI can't run from the session, the pane says so and shows the command to run by
hand, with the key left as `<paste your key>`. The same works from any terminal:

```
claude plugin configure prompt-enhancer@local-mods                 # show values, which are unset
claude plugin configure prompt-enhancer@local-mods --values-stdin  # paste JSON, then Ctrl+Z, Enter
```

e.g. `{"provider":"openrouter","openrouterModel":"openai/gpt-oss-120b","openrouterApiKey":"sk-or-..."}`.
Fields you leave out keep their values.

### From any shell, without Claude Code

`cli/setup.mjs` asks the same four steps as questions in the terminal. It imports
`hooks/providers.ts` directly, so the provider table, URL rule, model list, test call and
saved fields are the same code the mod runs. Needs Node 22.18+ (TypeScript stripping)
and the `claude` CLI on PATH, which is the only thing that can read or write the
plugin's settings.

```
~/.claude/local-mods/prompt-enhancer/cli/enhance-setup           # bash, zsh, Git Bash
~/.claude/local-mods/prompt-enhancer/cli/enhance-setup --show    # print the settings
%USERPROFILE%\.claude\local-mods\prompt-enhancer\cli\enhance-setup.cmd   # cmd, PowerShell
```

- The key prompt is hidden (no echo, no history) in cmd, PowerShell and normal Unix
  terminals. Git Bash's mintty can't hide input without `winpty`; the script says so.
- A stored key can't be read from outside Claude Code. Press Enter to keep it, and the
  model list and test are skipped (you're asked before saving untested). Type the key
  again to test it.
- Claude as provider is saved without a test (it needs a session); the first `/enhance`
  tests it.
- Sessions already running pick up a save after `/reload-plugins` or a restart.

### Rules the wizard enforces

- Base URL: `https://` anywhere, plain `http://` only to `localhost`, `127.0.0.1` or `[::1]`.
  A key over http to a remote host would travel in clear text.
- The key is never put in `$.state` (other plugins can read it), never drawn back,
  and scrubbed from any error message.
- Hermes presets: only `name`, `base_url` and `model` are read from `config.yaml`.
  Inline `api_key:` lines are skipped, and Hermes's `.env` is never opened.

### Limits

- The key field isn't masked: there's no password input for mods. It shows while you
  type and is gone from the pane after Enter.
- Typing in a pane field passes through other mods' `ui.input` hooks, as any typing
  in a mod's field does. Only your own installed mods could see it.
- Cancel abandons a running call but can't stop it: `$.http.fetch` has no abort.
- Custom is one slot: picking another Hermes preset replaces the previous custom
  endpoint (Groq/OpenRouter/Ollama keep theirs).

## Inside the chat box

On desktop the band can't go inside the app's own prompt box: the engine raises no
prompt-box events there, and no mod component draws inside it. `/enhance <draft>` in the
normal box is the shortcut; the rewrite shows in the band with Send and Copy.

## Where the prompt goes

1. The draft (from the band's field, the terminal box, or `/enhance` args) goes to
   `complete()` in `register.tsx`.
2. `complete()` sends it as the user message, with system prompt `ENHANCE` or `GRAMMAR`
   plus `KEEP_REFS`, in one request with no tools and no history:
   - groq / openrouter / ollama / custom: `chat()` in `providers.ts`, POST
     `{baseUrl}/chat/completions` with that provider's key and model.
   - claude: `$.model.complete` through this session's login.
3. The rewrite comes back. In the terminal it replaces your draft. On desktop it shows in
   the band (`desk.result`).
4. Nothing reaches the main conversation until you press **Send** (`$.prompt.submit`)
   or submit the box yourself.

## Editing

1. Edit this folder, `~/.claude/local-mods/prompt-enhancer`, not `plugins/cache`.
2. `claude plugin validate .`, `claude plugin test .` and `node --test cli/`
3. `/reload-plugins` to try it in the running session.
4. Bump `version` in `plugin.json`, then `claude plugin update prompt-enhancer@local-mods`
   so new desktop sessions get the change. This keeps your saved settings and keys.
