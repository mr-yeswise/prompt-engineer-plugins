import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Action, Desk, Phase, Undo } from '../types'
import { chat, live, readConfig, routeOf, specParamsFor } from './providers'
import { registerSetupCommand, registerWizard } from './wizard'

// prompt-enhancer: a port of the Hermes desktop prompt-enhancer
// (desktop-plugins/prompt-enhancer): same rewrite rules, same draft-changed
// guard, same one-step revert.
//
// Two modes, because the two surfaces own the prompt box differently:
// - terminal: the engine owns the box, so the band rewrites the draft in place.
// - desktop: the app owns the box; the engine never sees the draft
//   (no prompt.change, prompt.read answers ''). The band carries its own field,
//   shows the rewrite, and sends or copies it.
//
// MAP (where to edit what)
//   Settings fields ............ userConfig in ../.claude-plugin/plugin.json: `provider` plus
//                                one set of fields per provider (model / base URL / key)
//   Providers + HTTP calls ..... ./providers.ts: PROVIDERS table, readConfig() -> live.cfg,
//                                routeOf(), checkBaseUrl(), chat(), listModels(),
//                                parseHermesProviders(), and the save helpers both wizards
//                                share: configValues(), manualSave(), summary()
//   Setup wizard ............... ./wizard.tsx: /enhance-setup pane, test call, save via
//                                `claude plugin configure --values-stdin`
//   Shell setup (no session) ... ../cli/setup.mjs: same steps as terminal questions; imports
//                                providers.ts directly (Node 22.18+). Full walkthrough: ../codebase.md
//   Limits ..................... MAX_DRAFT, the timeoutMs in complete()
//   The rewrite instructions ... the PINNED spec/: spec/contract.json names each
//                                mode's prompt file + temperature/max_tokens; the
//                                prompt files (spec/grammar.md, spec/enhance.md) are
//                                self-contained. Loaded by specParamsFor() at call time.
//   The one model call ......... complete(): every path (buttons, Enter, /commands) ends here
//   Terminal in-place rewrite .. rewriteBox(), revert()
//   Desktop field + result ..... rewriteDesk(), setDesk(), and the desktop half of the
//                                ui.render hook at the bottom
//   Slash commands ............. registered in session.start, answered by command()
//   What the band looks like ... the ui.render hook on 'AbovePrompt' (three desktop states:
//                                collapsed button -> open field -> result)
//   State shape ................ ../types/index.d.ts (Phase, Action, Undo, Desk, and the
//                                PluginState contract that `claude plugin validate` checks)
//
// DATA FLOW
//   press / Enter / command -> complete() -> chat() (groq/openrouter/ollama/custom:
//   POST {baseUrl}/chat/completions with that provider's key and model) or
//   $.model.complete (claude: the session's own login, cfg.claudeModel)
//   -> text back into the box (terminal) or into `desk.result`
//   (desktop) -> Send = $.prompt.submit, which starts a normal turn in this session.
//
// STATE
//   Four atoms in $.state (session-scoped, survive a module reload, gone next session).
//   Writing one with update() redraws every ui.render that read() it. `stop` is a plain
//   module variable: reset on every reload, so a reload mid-rewrite loses Cancel.
//
// EDIT LOOP
//   1. Edit this folder (~/.claude/local-mods/prompt-enhancer), not plugins/cache.
//   2. claude plugin validate <this folder>, claude plugin test <this folder>, node --test cli/
//   3. /reload-plugins tries it in the running session.
//   4. New sessions in the desktop app load the cached install copy, so refresh it:
//      bump "version" in plugin.json, then  claude plugin update prompt-enhancer@local-mods
//      (keeps saved settings and keys; an uninstall may drop them)
//   Engine API reference: the plugin-authoring skill's types/claude-code.d.ts
//   (grep for 'model.complete', 'prompt.submit', AbovePrompt: {).

/** Drafts longer than this (chars) are refused before any model call. */
const MAX_DRAFT = 8000

// ---- rewrite instructions ----------------------------------------------------
// The rewrite prompts are NOT hard-coded here. complete() loads the system
// prompt for each mode from the pinned spec/ via specParamsFor() (see
// providers.ts): spec/contract.json names the mode's prompt file and its
// temperature/max_tokens, and spec/grammar.md / spec/enhance.md are
// self-contained (they carry the <text> data rule and the reference-preservation
// rule). The draft itself goes as the user message, wrapped in <text>. Change
// the wording by editing the pinned spec/, not this file.

// ---- state ------------------------------------------------------------------
// A new key must also be declared in ../types/index.d.ts (PluginState), or
// `claude plugin validate` refuses it.

/** Terminal only: does the engine's prompt box hold text? Fed by prompt.change. */
const hasDraft = atom({ plugin: 'prompt-enhancer', key: 'hasDraft' } as const, false)
/** 'idle' | 'enhancing' | 'fixing'. Non-idle draws the spinner row and blocks a second rewrite. */
const phase = atom({ plugin: 'prompt-enhancer', key: 'phase' } as const, 'idle' as Phase)
/** Terminal only: the last in-place rewrite, for ↶ Revert. Cleared on submit. */
const undo = atom({ plugin: 'prompt-enhancer', key: 'undo' } as const, null as Undo | null)
/** Desktop only: field open?, its text, and the last rewrite shown in the band. */
const desk = atom(
  { plugin: 'prompt-enhancer', key: 'desk' } as const,
  { open: false, draft: '', result: null } as Desk,
)

/** Cancel button's handle on the running model call; replaced per rewrite. */
let stop = new AbortController()

// ---- the model call -----------------------------------------------------------

/** One model rewrite of `draft`; owns the phase. Every entry point ends here.
 *  Guards (busy, empty, too long), loads the system prompt + per-mode params
 *  from the pinned spec, fails closed when no endpoint is configured, then
 *  chat() (OpenAI-compatible) or $.model.complete (claude), and strips a code
 *  fence the model may wrap around its answer. Never throws: returns { error }. */
async function complete(
  $: EngineInterface,
  action: Action,
  draft: string,
): Promise<{ text: string } | { error: string }> {
  if ((await read($, phase)) !== 'idle') return { error: 'Already rewriting.' }
  if (!draft.trim()) return { error: 'Nothing to enhance.' }
  if (draft.length > MAX_DRAFT) return { error: `Draft too long (${draft.length} > ${MAX_DRAFT} chars).` }

  // The rewrite prompt + temperature/max_tokens come from the pinned spec/.
  const spec = await specParamsFor($, action).catch(err => ({ error: `Could not load the pinned spec: ${String((err as Error)?.message ?? err)}` }))
  if ('error' in spec) return spec

  await update($, phase, () => (action === 'enhance' ? 'enhancing' : 'fixing'))
  stop = new AbortController()
  try {
    let raw: string
    const cfg = live.cfg
    if (!cfg.configuredProvider) {
      return {
        error:
          'No endpoint configured (bring your own endpoint -- there is no default). ' +
          'Run /enhance-setup to pick a provider, model and key, or set the fields with ' +
          '`claude plugin configure prompt-enhancer@local-mods --values-stdin`.',
      }
    }
    if (cfg.provider !== 'claude') {
      const g = await chat($, routeOf(cfg), spec.system, draft, stop.signal, spec.temperature, spec.maxTokens)
      if ('error' in g) return g
      raw = g.text
    } else {
      if (!cfg.claudeModel) {
        return { error: 'No Claude model set (claudeModel). Pick one -- haiku, sonnet or opus -- with /enhance-setup.' }
      }
      const r = await $.model.complete(
        { model: cfg.claudeModel, system: spec.system, prompt: draft, maxTokens: spec.maxTokens, timeoutMs: 45000 },
        { signal: stop.signal },
      )
      if (!r.isAnswered) {
        return { error: r.reason === 'aborted' ? 'Cancelled.' : `Enhance failed (${r.reason}).` }
      }
      raw = r.text
    }
    const text = raw.trim().replace(/^```[a-z]*\n?|\n?```$/g, '').trim()
    return text ? { text } : { error: 'The rewrite came back empty.' }
  } finally {
    await update($, phase, () => 'idle')
  }
}

// ---- terminal: rewrite the prompt box in place ------------------------------

/** Reads the engine's box, rewrites it, fills the result back over the draft
 *  and records `undo`. Returns the toast text. On desktop the box reads '', so
 *  this only ever answers "empty" there. */
async function rewriteBox($: EngineInterface, action: Action): Promise<string> {
  const draft = (await $.prompt.read()).text
  if (!draft.trim()) return 'The prompt box is empty: nothing to enhance.'
  const r = await complete($, action, draft)
  if ('error' in r) return r.error

  // The person may have kept typing while the model ran: never overwrite that.
  if ((await $.prompt.read()).text !== draft) return 'Draft changed while rewriting: not applied.'

  const filled = await $.prompt.fill({ text: r.text, mode: 'replace' })
  if (!filled.isFilled) return 'The prompt box did not take the rewrite.'
  await update($, undo, () => ({ original: draft, rewritten: filled.text }))
  return action === 'enhance' ? 'Prompt enhanced. Revert puts your draft back.' : 'Grammar fixed.'
}

/** Puts the pre-rewrite draft back, but only if the box still holds exactly the
 *  rewrite (anything typed since wins). One step deep. */
async function revert($: EngineInterface): Promise<string> {
  const u = await read($, undo)
  if (!u) return 'Nothing to revert.'
  if ((await $.prompt.read()).text !== u.rewritten) {
    await update($, undo, () => null)
    return 'The draft was edited after the rewrite: revert skipped.'
  }
  await $.prompt.fill({ text: u.original, mode: 'replace' })
  await update($, undo, () => null)
  return 'Original draft restored.'
}

// ---- desktop: the band's own field ------------------------------------------

/** Rewrites `draft` (the band's field, or /enhance args) and stores the result in
 *  `desk.result`, which switches the band to its result view. Returns an error
 *  text, or undefined on success. Never touches the app's prompt box. */
async function rewriteDesk($: EngineInterface, action: Action, draft: string): Promise<string | undefined> {
  const r = await complete($, action, draft)
  if ('error' in r) return r.error
  await update($, desk, d => ({ ...d, open: false, result: { action, original: draft, text: r.text } }))
  return undefined
}

/** Shallow-merge into `desk`; every desktop button goes through this. */
const setDesk = ($: EngineInterface, patch: Partial<Desk>) => update($, desk, d => ({ ...d, ...patch }))

// ---- commands ----------------------------------------------------------------

/** `/enhance <text>` rewrites the text given; bare `/enhance` the prompt box.
 *  With args (works on desktop, typed in the app's own box): result goes to the
 *  band and is echoed as the command output. Bare on desktop: the box reads
 *  empty, so it opens the band's field and says how to use it. */
async function command($: EngineInterface, action: Action, args: string): Promise<string> {
  if (args.trim()) {
    const err = await rewriteDesk($, action, args)
    if (err) return err
    const d = await read($, desk)
    return `${d.result?.text ?? ''}\n\n(Send or copy it from the band above the prompt box.)`
  }
  const draft = (await $.prompt.read()).text
  if (!draft.trim()) {
    await setDesk($, { open: true })
    const name = action === 'enhance' ? 'enhance' : 'enhance-grammar'
    return `Nothing to rewrite. Type /${name} <your draft>, or use the ✨ field above the prompt box.`
  }
  return rewriteBox($, action)
}

// ---- hooks --------------------------------------------------------------------
// register() runs on load and again on every reload; session.start runs after it.
// Every hook ends in next(e) unless it answers for itself (the command.run ones).

export const register: Register = (on, options) => {
  live.cfg = readConfig(options)
  registerWizard(on)

  // Registers the three slash commands and seeds hasDraft from the box.
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'enhance', description: 'Rewrite a draft into a clearer prompt: /enhance <text>', argumentHint: '<draft>' })
    await $.command.register({ name: 'enhance-grammar', description: 'Fix grammar and typos only: /enhance-grammar <text>', argumentHint: '<draft>' })
    await $.command.register({ name: 'enhance-revert', description: 'Terminal: put back the draft from before the last enhance' })
    await registerSetupCommand($)
    const box = await $.prompt.read()
    await update($, hasDraft, () => box.text.trim().length > 0)
    return next(e)
  })

  // Each answers its own command: the returned { text } is the command's output.
  on('command.run', { command: 'enhance' }, async ($, e) => ({ text: await command($, 'enhance', e.args) }))
  on('command.run', { command: 'enhance-grammar' }, async ($, e) => ({ text: await command($, 'grammar', e.args) }))
  on('command.run', { command: 'enhance-revert' }, async $ => ({ text: await revert($) }))

  // Terminal: every edit of the box. Only writes hasDraft when it flips, so the
  // band redraws on empty<->non-empty, not on every key. Never fires on desktop.
  on('prompt.change', async ($, e, next) => {
    const has = e.text.trim().length > 0
    if ((await read($, hasDraft)) !== has) await update($, hasDraft, () => has)
    return next(e)
  })

  // Every submitted prompt (typed, or the band's Send). Drops the revert point;
  // passes the text through unchanged. A hook here that rewrote e.text would be
  // the place for enhance-on-send (see README "Inside the chat box").
  on('prompt.submit', async ($, e, next) => {
    await update($, undo, () => null)
    return next(e)
  })

  // The band directly above the prompt box (terminal and desktop only). Redrawn
  // whenever an atom it read() changes. Returning next(e) draws nothing of ours.
  // Order: survey -> busy row -> terminal buttons -> desktop result / field / button.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const p = await read($, phase)

    if (p !== 'idle') {
      return (
        <Box>
          <Text dimColor>{p === 'enhancing' ? '✨ Enhancing…  ' : '✎ Fixing grammar…  '}</Text>
          <Button key="cancel" label="Cancel" onPress={() => stop.abort()} />
        </Box>
      )
    }

    // Terminal: buttons over the engine's own prompt box, shown while there is a draft.
    if (e.surface === 'terminal') {
      const draft = await read($, hasDraft)
      const u = await read($, undo)
      if (!draft && !u) return next(e)
      return (
        <Box>
          <Button key="enhance" label="✨ Enhance" onPress={async () => $.ui.toast(await rewriteBox($, 'enhance'))} />
          <Text> </Text>
          <Button key="grammar" label="Fix grammar" onPress={async () => $.ui.toast(await rewriteBox($, 'grammar'))} />
          {u ? <Text> </Text> : null}
          {u ? <Button key="revert" label="↶ Revert" onPress={async () => $.ui.toast(await revert($))} /> : null}
        </Box>
      )
    }

    // Desktop: the band's own field and the rewrite, since the app's box is out of reach.
    const d = await read($, desk)
    const run = async (action: Action, text: string) => {
      const err = await rewriteDesk($, action, text)
      if (err) await $.ui.toast(err)
    }

    // State 3, result: the rewrite plus Send (submits it as your prompt), Copy,
    // Edit (back to the field with the rewrite), Original (field with your draft), ✕.
    if (d.result) {
      const r = d.result
      return (
        <Box flexDirection="column">
          <Text dimColor>{r.action === 'enhance' ? '✨ Enhanced prompt:' : '✎ Grammar fixed:'}</Text>
          <Text>{r.text}</Text>
          <Box>
            <Button key="send" variant="primary" label="Send" onPress={async () => {
              await setDesk($, { result: null, draft: '' })
              void $.prompt.submit({ text: r.text })
            }} />
            <Text> </Text>
            <Button key="copy" label="Copy" onPress={async press => {
              const c = await $.ui.copy({ text: r.text, surface: press.surface })
              await $.ui.toast(c.isCopied ? 'Copied: paste it into the prompt box.' : 'Copy is not available here: select the text above instead.')
            }} />
            <Text> </Text>
            <Button key="edit" label="Edit" onPress={() => void setDesk($, { open: true, draft: r.text, result: null })} />
            <Text> </Text>
            <Button key="original" label="↶ Original" onPress={() => void setDesk($, { open: true, draft: r.original, result: null })} />
            <Text> </Text>
            <Button key="close" role="dismiss" label="✕" onPress={() => void setDesk($, { result: null })} />
          </Box>
        </Box>
      )
    }

    // State 2, open: the band's own 3-row field. Enter = Enhance.
    if (d.open) {
      return (
        <Box flexDirection="column">
          <Input
            key="draft"
            rows={3}
            autoFocus
            placeholder="Type or paste a draft, Enter to enhance"
            submitLabel="enhance"
            value={d.draft}
            onInput={v => void setDesk($, { draft: v })}
            onSubmit={v => void run('enhance', v)}
          />
          <Box>
            <Button key="enhance" variant="primary" label="✨ Enhance" onPress={async () => run('enhance', (await read($, desk)).draft)} />
            <Text> </Text>
            <Button key="grammar" label="Fix grammar" onPress={async () => run('grammar', (await read($, desk)).draft)} />
            <Text> </Text>
            <Button key="close" role="dismiss" label="✕" onPress={() => void setDesk($, { open: false })} />
          </Box>
        </Box>
      )
    }

    // State 1, collapsed: one quiet button that opens the field.
    return (
      <Box>
        <Button key="open" plain label="✨ Enhance a prompt" onPress={() => void setDesk($, { open: true })} />
      </Box>
    )
  })
}
