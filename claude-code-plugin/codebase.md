# prompt-enhancer: codebase walkthrough

For what the mod does and how to set it up, read [README.md](README.md). This file is for editing the code.

## 1. Overview

prompt-enhancer rewrites a draft prompt before it is sent. The rewrite uses either an
OpenAI-compatible endpoint (Groq, OpenRouter, Ollama, or a custom base URL) or the
session's own Claude login, selected by the `provider` setting. The mod has three entry
points: the band above the prompt box and the `/enhance` commands, both in
`hooks/register.tsx`; the `/enhance-setup` pane in `hooks/wizard.tsx`; and the shell
wizard in `cli/setup.mjs`, which runs without a Claude Code session. All three use
`hooks/providers.ts` as the shared core: the provider table, the settings-to-route
mapping, the base-URL rule, the chat and model-list HTTP calls, and the Hermes preset
parser.

## 2. File map

| File | Role | Main names |
| --- | --- | --- |
| `.claude-plugin/plugin.json` | Manifest: name, version, `userConfig` fields | `provider`, `groqModel`, `groqApiKey`, `openrouterModel`, `openrouterApiKey`, `ollamaBaseUrl`, `ollamaModel`, `ollamaApiKey`, `customName`, `customBaseUrl`, `customModel`, `customApiKey`, `claudeModel` |
| `hooks/hooks.json` | Points the engine at the entry module | `{ "modules": ["./register.tsx"] }` |
| `hooks/register.tsx` | Entry module: band, slash commands, rewrite, Revert | `register`, `complete`, `rewriteBox`, `revert`, `rewriteDesk`, `setDesk`, `command`, `ENHANCE`, `GRAMMAR`, `KEEP_REFS`, `MAX_DRAFT`, atoms `hasDraft`, `phase`, `undo`, `desk`, module variable `stop` |
| `hooks/providers.ts` | Shared core: providers, config, routes, HTTP, save helpers | `PROVIDERS`, `PROVIDER_IDS`, `PLUGIN_ID`, `CLAUDE_MODELS`, `TEST_SYSTEM`, `TEST_TEXT`, `Config`, `readConfig`, `live`, `routeOf`, `Route`, `checkBaseUrl`, `redact`, `checkRoute`, `chat`, `listModels`, `failure`, `parseHermesProviders`, `configValues`, `manualSave`, `summary` |
| `hooks/wizard.tsx` | `/enhance-setup` pane, its test call, its save | `registerWizard`, `registerSetupCommand`, `setup` atom, `pendingKey`, `openWizard`, `fromStored`, `draftRoute`, `blocker`, `hermesPresets`, `loadModels`, `runTest`, `save`, `PANE` |
| `cli/setup.mjs` | Shell wizard, same four steps, plain prompts | `main`, `runSetup`, `showSettings`, `terminalIO`, `realDeps`, `engineShim`, `configOf`, `choose`, `yes`, `runClaude`, `HELP` |
| `cli/enhance-setup` | POSIX launcher (bash, zsh, sh, Git Bash) | `exec node ... setup.mjs` |
| `cli/enhance-setup.cmd` | cmd and PowerShell launcher | `node ... setup.mjs %*` |
| `types/index.d.ts` | The `$.state` contract, checked by `claude plugin validate` | `Phase`, `Action`, `Undo`, `Desk`, `SetupStep`, `Setup`, augmentation of `PluginState` for `'prompt-enhancer'` |
| `tests/enhance.test.tsx` | Band, rewrite, Revert, Groq request tests | uses `claude-code/testing` |
| `tests/setup.test.tsx` | Wizard end to end, base-URL rule, Hermes preset parser, `show` | uses `claude-code/testing` |
| `cli/setup.test.mjs` | Shell wizard tests (`node:test`) | `runSetup`, `showSettings`, `terminalIO` |
| `README.md` | User-facing docs | n/a |

## 3. Walkthroughs

### a. Loading

1. The engine reads `hooks/hooks.json` and loads `hooks/register.tsx`.
2. The engine calls `register(on, options)`. `options` holds the `userConfig` values.
3. `register` runs `live.cfg = readConfig(options)`. `readConfig` applies no defaults: every
   field stays `''` when unset, and an unrecognised `provider` becomes `custom` with
   `configuredProvider: false`, so the call fails closed with a fixable error instead of
   assuming a provider. The result is the one mutable config copy, `live.cfg`, which
   `complete()` and the wizard read.
4. `register` calls `registerWizard(on)`. This adds the `command.run` handler for
   `enhance-setup` and the `ui.render` handler for the `Pane` component with
   `requestId: 'enhance-setup'`.
5. `register` adds the remaining hooks: `command.run` for `enhance`, `enhance-grammar`
   and `enhance-revert`; `prompt.change`; `prompt.submit`; and `ui.render` for
   `AbovePrompt`.
6. Later, the engine fires `session.start`. It is the only `session.start` hook in the
   module. It registers `enhance`, `enhance-grammar` and `enhance-revert` with
   `$.command.register`, then calls `registerSetupCommand($)` from `wizard.tsx`, which
   registers `enhance-setup`. The handler for that command is in `registerWizard`, not
   here. Last, the hook seeds `hasDraft` from `$.prompt.read()` and calls `next(e)`.

A module may hook `session.start` only once, which is why the setup command registration
is called from this hook and not from `registerWizard`.

### b. A rewrite

Terminal, using the band button:

1. The `AbovePrompt` render shows **Enhance** when `hasDraft` is set. Its `onPress` calls
   `rewriteBox($, 'enhance')`.
2. `rewriteBox` reads the box with `$.prompt.read()`. An empty box returns early.
3. `complete($, action, draft)` checks the phase is `idle`, the draft is not empty, and
   the draft is at most `MAX_DRAFT` (8000) characters. It sets `phase` to `enhancing` or
   `fixing`, creates a fresh `stop` controller, and builds the system prompt:
   `ENHANCE` or `GRAMMAR`, plus `KEEP_REFS`.
4. If `live.cfg.provider` is not `claude`, `complete` calls
   `chat($, routeOf(cfg), system, draft, stop.signal)`. Otherwise it calls
   `$.model.complete({ model: cfg.claudeModel, system, prompt: draft, maxTokens: spec.maxTokens,
   timeoutMs: 45000 }, { signal })`.
5. The answer is trimmed, and a code fence the model may add is removed with one regex.
   An empty answer becomes an error. The `finally` block sets `phase` back to `idle`.
6. Back in `rewriteBox`, the box is read again. If it no longer equals the draft, the
   rewrite is dropped with "Draft changed while rewriting: not applied."
7. Otherwise `$.prompt.fill({ text, mode: 'replace' })` puts the rewrite in the box, and
   `undo` records `{ original, rewritten }`. The toast text is returned.

Revert: `revert($)` puts `undo.original` back only if the box still equals
`undo.rewritten`. Otherwise it clears `undo` and skips the restore. The `prompt.submit`
hook clears `undo` too.

Desktop, using the band's field:

1. The band is in the `open` state. Enter in the field, or the **Enhance** button, calls
   `run('enhance', draft)`, which calls `rewriteDesk($, action, draft)`.
2. `rewriteDesk` calls `complete` (the same function as above, so the same guards and
   phase). On success it stores `desk.result = { action, original, text }` and closes the
   field. The app's prompt box is never touched.
3. The band re-renders in the `result` state with Send, Copy, Edit, Original and close.
4. **Send** calls `setDesk` to clear the result, then `$.prompt.submit({ text })`. The
   `prompt.submit` hook clears `undo` and passes the text on, so it becomes a normal turn.
5. **Copy** calls `$.ui.copy`. If copy is unavailable, the toast says to select the text.

`/enhance <text>` (`command($, action, args)`) uses `rewriteDesk` with the arguments and
echoes the result text with a hint to Send or Copy from the band. A bare `/enhance` on
terminal uses `rewriteBox`. A bare `/enhance` on desktop opens the band field, because
the desktop box reads empty.

### c. The /enhance-setup pane

State lives in the `setup` atom: step, provider, name, baseUrl, model, keyEntered,
keyStored, models, filter, presets, busy, message, tested, fallback. The atom has no key
field.

1. `/enhance-setup` runs the `command.run` handler from `registerWizard`. The argument
   `show` returns `summary(live.cfg)` as text. Otherwise the handler calls `openWizard`.
2. `openWizard` clears `pendingKey`, then patches `setup` with `fromStored(live.cfg.provider)`,
   the step `provider`, and `presets` from `hermesPresets`. It then calls
   `$.ui.open({ id: 'enhance-setup', ... })`. If the surface cannot place a pane, the
   handler returns the summary and the CLI command instead.
3. `ui.render` for `Pane` draws the step `s.step`:
   - `provider`: a Select over `PROVIDER_IDS`. Selecting one clears `pendingKey` and calls
     `edit(fromStored(id))`. For `custom`, a "Copy from Hermes" Select appears when presets exist.
   - `connect`: a Base URL Input unless the provider has a fixed endpoint, a Name Input for
     `custom`, and an API key Input. The key Input's `onInput` writes `pendingKey` only.
     Its `onSubmit` also sets `keyEntered`. Claude has no connect step.
   - `model`: for Claude, a Select over `CLAUDE_MODELS`. For the others, a "Load model
     list" button calls `loadModels`, which calls `listModels(draftRoute(s))`. A filter
     Input and a model list follow, and a Model id Input is always there.
   - `test`: a summary of the route, then the **Test** and **Save** buttons.
4. `go(to)` checks `blocker(cur, cur.step)` before moving forward. `blocker` enforces a
   valid base URL (`checkBaseUrl`), a required key (`pendingKey` or a stored key), and a
   non-empty model.
5. `draftRoute(s)` builds the route for testing and listing. Its key is `pendingKey` if
   set, otherwise the key already in `live.cfg`.
6. `runTest` sets `busy: 'test'`. For Claude it calls `$.model.complete` with `TEST_SYSTEM`,
   `TEST_TEXT` and `maxTokens: 100`. For the others it calls `chat`. A pass sets `tested`
   to "Answered by <label> / <model>: ...". Every `edit()` clears `tested`.
7. `save` refuses when `tested` is empty. It calls `saveValues`, which is
   `configValues(provider, s, pendingKey)`, and gets `real` (for the CLI) and `shown` (the
   same with the key blanked). Then it runs:

   ```ts
   $.process.run(['claude', 'plugin', 'configure', PLUGIN_ID, '--values-stdin'],
     { stdin: JSON.stringify(real), timeoutMs: 60000 })
   ```

8. On exit code 0, `save` sets `live.cfg = { ...live.cfg, ...real }`, clears `pendingKey`,
   and patches the message "Saved. ...". The new settings apply in this session at once.
9. On failure, `save` keeps `pendingKey` (so the user can retry), redacts the CLI's output
   with `redact`, and sets `fallback = manualSave(shown)`. That is the command text with
   the key replaced by `<paste your key>`.

Why the key is not in `$.state`: other plugins can read `$.state`. `pendingKey` is a module
variable, so the typed key lives only in this module, until Save hands it to the CLI.
After a save, `live.cfg` holds the key in memory so the route works without a restart.
That is not `$.state`.

### d. The shell wizard

`cli/setup.mjs` imports `../hooks/providers.ts` directly. Node 22.18+ strips TypeScript
types when it loads a `.ts` file. So the provider table, base-URL rule, model list, test
payload and save payload are the same code the mod runs. The file must stay in syntax Node
can strip: type annotations are fine, enums and parameter properties are not.

- `terminalIO(input, output)` builds a readline interface with `historySize: 0`, so the
  key never reaches history. Lines go into a queue, so piped answers are not lost. `ask`
  reads a line. `askSecret` mutes the output sink while it reads, so the typed key is not
  echoed. `canHide` is true only when the input is a TTY. `warnVisible` is set when a
  person is at a terminal whose input can't be hidden (output is a TTY, input isn't, as in
  mintty without winpty); piped input gets no warning. A Ctrl+C exits with 130 and "Nothing saved."
- `realDeps` is the real service set:
  - `fetch` wraps the platform `fetch` with a 45-second timeout.
  - `current()` runs `claude plugin configure prompt-enhancer@local-mods --json`. Keys come
    back as blank strings, so only "set" or "not set" is known.
  - `configure(json)` runs the same command with `--values-stdin` and the JSON on stdin.
  - `hermesYaml()` reads `%LOCALAPPDATA%\hermes\config.yaml`, then `~/.hermes/config.yaml`.
    Nothing else is opened.
- `runClaude` spawns `claude` with piped stdio and `windowsHide`. It never throws.
- `engineShim(deps)` gives `chat` and `listModels` the `$.http.fetch` shape they expect,
  backed by `deps.fetch`. So the same HTTP code runs in both wizards.
- `configOf(cur)` runs `readConfig` on the CLI's inputs, then sets each key field to `'set'`
  or `''`. A stored key is therefore only a marker.

`runSetup(io, deps)` runs these steps:

1. Provider: `choose` over `PROVIDER_IDS`, default the active provider.
2. Connection: for `custom`, an optional Hermes preset and a name. For providers with a
   base URL field, a loop that re-asks until `checkBaseUrl` passes. Then the key through
   `askSecret`. A required key re-asks when empty. A stored key lets Enter keep it.
3. Model: for Claude, `choose` over `CLAUDE_MODELS`. Otherwise, when `canCall` is true,
   `listModels` runs, the user filters, and a number or an id is accepted. Without a usable
   key, the wizard says the stored key cannot be read here and asks for a typed model id.
4. Test and save: Claude is not tested here ("tested on the first /enhance there"). When
   `canCall` is false, the wizard asks "Save without a test?" and quits on no. Otherwise a
   loop runs `chat`, and on failure asks r (retry) or q (quit, nothing saved).
5. Save: `configValues(id, { model, baseUrl, name }, key)` builds `real` and `shown`. Then
   `deps.configure(JSON.stringify(real))`. On failure, it prints "Could not save" with the
   redacted reason and `manualSave(shown)`, and returns 1. On success it returns 0.

`--show` runs `showSettings`, which calls `deps.current()` and prints `summary(configOf(cur))`.
`main()` handles `--help` and `--show`, and turns end-of-input into "Input ended. Nothing saved."

Why a stored key cannot be tested from outside Claude Code: `claude plugin configure --json`
returns keys as blanks. The shell wizard cannot read the stored value, so with no key typed
it can only call keyless endpoints (`canCall`). The tests cover this path with the
"Save without a test" prompt.

## 4. Security rules as enforced in code

- **Base URL: https anywhere, http only to this machine.** `checkBaseUrl(url)` in
  `providers.ts` matches the scheme, host and port, rejects an empty string, and refuses
  `http` unless the host is in `LOCAL_HOSTS` (`localhost`, `127.0.0.1`, `[::1]`, `::1`).
  Callers: `checkRoute` and `listModels` (only for providers without a fixed `baseUrl`),
  `blocker` and the connect step's error text in `wizard.tsx`, and the base-URL loop in
  `setup.mjs`.
- **Redaction.** `redact(text, secret)` in `providers.ts` replaces every occurrence of the
  secret with `[key]`. `failure()` redacts the provider's message and limits it to 200
  characters. A 401 or 403 returns a fixed text that does not echo the body. `save` in
  `wizard.tsx` and `runSetup` in `setup.mjs` redact CLI output before showing it.
- **Keys never in `$.state`.** `types/index.d.ts` declares no key field in `Setup`. The
  typed key is `pendingKey` in `wizard.tsx`. `register.tsx` never stores a key in an atom.
- **Keys never printed.** `summary(cfg)` prints "key set" or "key not set". `configValues`
  returns `shown`, with the key replaced by `<paste your key>`. `manualSave` uses only
  `shown`. The shell wizard's `terminalIO.askSecret` mutes the echo, and its history size
  is 0.
- **`configValues` writes only the chosen provider's fields.** It always writes `provider`
  and the provider's `modelField`. It writes `baseUrlField` when the provider has one. It
  writes `customName` only for `custom`. It writes the key field only when a key was typed
  (`key` is non-empty), so a blank key leaves the stored one unchanged. The test
  "groq end to end" checks the exact JSON.
- **Hermes presets read only four keys.** `parseHermesProviders` reads only lines under the
  top-level `providers:` block, and within each entry only `name`, `base_url`, `model` and
  `default_model`. Any other line, including an inline `api_key:`, is skipped. The
  wizard and `setup.mjs` open only `config.yaml`. Nothing opens `.env`. The test
  "inline keys in config.yaml are ignored" covers this.
- **Plugin options.** Sensitive `userConfig` fields (`sensitive: true`) live in secure
  storage. A mod cannot write them, so Save runs `claude plugin configure ... --values-stdin`
  and sends the key on stdin only.

## 5. How do I...

**Add a provider.**
1. `.claude-plugin/plugin.json`: add the id to the `options` of `provider`. Add
   `<id>Model` with a title, description and default if any. Add `<id>BaseUrl` if the
   endpoint is editable, and `<id>ApiKey` with `"sensitive": true` if the provider takes a key.
2. `hooks/providers.ts`: add the id to the `ProviderId` union and to `PROVIDER_IDS`. Add a
   `PROVIDERS` entry with `label`, `keyNeed` (`required`, `optional` or `none`), `modelField`,
   and `baseUrl` (fixed) or `baseUrlField`, plus `keyField` when the provider has a key. Add
   the fields to `Config` and to `readConfig`, with a default if there is one.
3. No change is needed in `register.tsx`, `wizard.tsx` or `setup.mjs`. They loop over
   `PROVIDER_IDS` and call the generic `routeOf` and `configValues`. Only an endpoint that
   is not OpenAI-compatible needs a new branch in `complete` (the `claude` branch is the
   only special case there).
4. Run `node --test cli/` and `claude plugin test .`. The tests name providers one by
   one (Groq, custom, Claude), so add a test for the new provider's save payload.

**Change the rewrite system prompts.** Edit `ENHANCE` or `GRAMMAR` in `hooks/register.tsx`.
`KEEP_REFS` is appended to both. `complete()` builds the system prompt. The max tokens
(`spec.maxTokens`, `4000` per the pinned spec, with a `4000` fallback in `chat`) and the timeout (45000 for Claude) are also set there and
in `providers.ts`. The test in `tests/enhance.test.tsx` checks for `/prompt-engineering expert/`,
so update it when you change that wording. The test's model assertion is separate.

**Configure a provider and model (user side).** There is no default to change: the plugin ships no
default provider, base URL, model or key, and `checkRoute` fails closed until each piece is set.
A user picks a `provider` (`groq`, `openrouter`, `ollama`, `custom`, `claude`) and then fills
that provider's own fields, all named by `PROVIDERS[id]`:

1. `/enhance-setup` in a session, or `cli/enhance-setup` outside one, runs the wizard and saves
   through `claude plugin configure prompt-enhancer@local-mods --values-stdin` (keys go to
   secure storage, never to `$.state`).
2. Non-interactively, `claude plugin configure prompt-enhancer@local-mods --values-stdin` takes
   the same JSON that `configValues` builds: `provider`, the chosen provider's model field, and
   `baseUrlField` / `keyField` where the provider has them. For a custom endpoint:

   ```json
   { "provider": "custom", "customBaseUrl": "https://api.example.com/v1", "customModel": "my-model", "customApiKey": "..." }
   ```
3. A preset with a fixed `baseUrl` (`groq`, `openrouter`) only needs its model field and key;
   `ollama` and `custom` also need their base URL; `claude` needs only `claudeModel`.

**Add a setting field.**
1. Add the field to `userConfig` in `plugin.json`. Set `"sensitive": true` for a key, so it
   goes to secure storage.
2. Add it to `Config` and to `readConfig` in `hooks/providers.ts`, empty (`''`) when unset.
3. If it belongs to a provider, add its name to that provider's `PROVIDERS` entry
   (`modelField`, `baseUrlField` or `keyField`). Then `configValues` writes it on Save.
4. Add a test in `tests/setup.test.tsx` or `cli/setup.test.mjs` for the save payload.

**Add a $.state value.**
1. Declare the key first in `types/index.d.ts`, under `'prompt-enhancer'` in the
   `PluginState` augmentation. `claude plugin validate` refuses a key that is not declared.
2. Create the atom in `register.tsx` or `wizard.tsx` with the same `plugin` and `key`:
   `atom({ plugin: 'prompt-enhancer', key: 'name' } as const, initial)`.
3. Read it with `read($, atom)` and write it with `update($, atom, fn)`. Keep keys and
   other secrets out of it.

## 6. Testing and shipping

Run these from the plugin folder (`~/.claude/local-mods/prompt-enhancer`):

1. `claude plugin validate .`: checks the manifest and the `PluginState` declaration.
2. `claude plugin test .`: runs `tests/*.test.tsx` through the `claude-code/testing` harness.
3. `node --test cli/`: runs `cli/setup.test.mjs`. It is kept out of `tests/` because
   `claude plugin test` runs everything there.
4. `/reload-plugins` in a running session picks up the change for that session.
5. Bump `version` in `.claude-plugin/plugin.json`, then run
   `claude plugin update prompt-enhancer@local-mods`. This keeps saved settings and keys.
   New desktop sessions load the cached install copy, so they need this step. Don't
   uninstall and reinstall instead: that may drop the saved settings.

## 7. Known limits

From the README and the code comments:

- The API key field is not masked. Mods have no password input. The key shows while it is
  typed.
- Typing in a pane field passes through other mods' `ui.input` hooks, as any typing in a
  mod's field does.
- Cancel abandons a running call but cannot stop it. `$.http.fetch` has no abort, so
  `chat` only races the call against the signal (`aborted()` in `providers.ts`).
- Custom is one slot. Choosing another Hermes preset replaces the previous custom endpoint.
- A mod cannot write its own sensitive options. That is why Save runs the CLI.
- On desktop, the band cannot appear inside the app's prompt box. The engine raises no
  prompt-box events there.
- A reload loses the `stop` controller (a module variable), so Cancel no longer works for a
  rewrite that was running. `pendingKey` also resets on reload.
- The pane's **Save** button is not disabled before a test. Pressing it early shows
  "Run a successful test first."
- The shell wizard cannot test a stored key, and it cannot list models without a typed key
  (for the providers that need one).
