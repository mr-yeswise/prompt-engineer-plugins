import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Setup, SetupStep } from '../types'
import {
  CLAUDE_MODELS,
  PLUGIN_ID,
  PROVIDER_IDS,
  PROVIDERS,
  TEST_SYSTEM,
  TEST_TEXT,
  chat,
  checkBaseUrl,
  listModels,
  live,
  parseHermesProviders,
  redact,
  configValues,
  manualSave,
  routeOf,
  summary,
} from './providers'
import type { Config, ProviderId, Route } from './providers'

// /enhance-setup: a pane that walks through provider -> connection -> model ->
// test & save. Works on every surface that draws panes (terminal and desktop).
//
// Saving: a mod can't write its own sensitive (secure-storage) options, and
// $.config.set only reaches non-secret rows. So Save runs the CLI itself,
// `claude plugin configure <id> --values-stdin`, with the values as JSON on
// stdin: the key goes from the pane's field to the CLI's stdin and nowhere
// else (never $.state, never the transcript, never a log line). If that can't
// run, the pane shows the exact command to run by hand, key left as a blank.
//
// The typed key lives only in `pendingKey`, a module variable: other plugins
// can read $.state, so the key never goes there.

const PANE = 'enhance-setup'
const STEPS: readonly SetupStep[] = ['provider', 'connect', 'model', 'test']
const MAX_LISTED = 60

/** The wizard's on-screen state (no key in it, ever). */
const setup = atom(
  { plugin: 'prompt-enhancer', key: 'setup' } as const,
  {
    step: 'provider', provider: '', name: '', baseUrl: '', model: '',
    keyEntered: false, keyStored: false, models: [], filter: '', presets: [],
    busy: '', message: '', tested: '', fallback: '',
  } as Setup,
)

/** The key typed into the pane, until Save hands it to the CLI. */
let pendingKey = ''

const patch = ($: EngineInterface, p: Partial<Setup>) => update($, setup, s => ({ ...s, ...p }))
/** An edit to the route: any earlier test result no longer applies. */
const edit = ($: EngineInterface, p: Partial<Setup>) => patch($, { ...p, tested: '', message: '', fallback: '' })

/** The settings this provider has stored now, as the wizard's starting values. */
function fromStored(id: ProviderId): Partial<Setup> {
  const r = routeOf(live.cfg, id)
  return {
    provider: id,
    name: id === 'custom' ? live.cfg.customName : '',
    baseUrl: r.baseUrl,
    model: r.model,
    keyStored: Boolean(r.apiKey),
    keyEntered: false,
    models: [],
    filter: '',
  }
}

/** The route the wizard would save: stored config overlaid with the pane's values. */
function draftRoute(s: Setup): Route {
  const id = s.provider as ProviderId
  const stored = routeOf(live.cfg, id)
  return {
    id,
    baseUrl: (PROVIDERS[id].baseUrl ?? s.baseUrl).replace(/\/+$/, ''),
    model: s.model.trim(),
    apiKey: pendingKey || stored.apiKey,
  }
}

/** What blocks leaving `step`, or undefined. */
function blocker(s: Setup, step: SetupStep): string | undefined {
  const id = s.provider as ProviderId
  const p = PROVIDERS[id]
  if (!p) return 'Pick a provider first.'
  if (step === 'connect') {
    if (!p.baseUrl && p.keyNeed !== 'none') {
      const bad = checkBaseUrl(s.baseUrl.trim())
      if (bad) return bad
    }
    if (p.keyNeed === 'required' && !pendingKey && !s.keyStored) return `${p.label} needs an API key.`
  }
  if (step === 'model' && !s.model.trim()) return 'Pick or type a model.'
  return undefined
}

/** Hermes's providers (name, base URL, model only) as presets for Custom. */
async function hermesPresets($: EngineInterface): Promise<Setup['presets']> {
  const paths: string[] = []
  const lad = await $.env.get('LOCALAPPDATA')
  if (lad) paths.push(`${lad}\\hermes\\config.yaml`)
  const home = await $.env.get('HOME')
  if (home) paths.push(`${home}/.hermes/config.yaml`)
  for (const path of paths) {
    try {
      const text = await $.fs.read(path)
      const found = parseHermesProviders(typeof text === 'string' ? text : '')
      if (found.length) return found
    } catch { /* not there: try the next */ }
  }
  return []
}

async function openWizard($: EngineInterface): Promise<boolean> {
  pendingKey = ''
  await patch($, {
    ...fromStored(live.cfg.provider),
    step: 'provider', busy: '', message: '', tested: '', fallback: '',
    presets: await hermesPresets($),
  })
  const r = await $.ui.open({ id: PANE, title: 'Prompt enhancer setup' })
  return r.isPlaced
}

async function loadModels($: EngineInterface) {
  const s = await read($, setup)
  await patch($, { busy: 'models', message: '' })
  const r = await listModels($, draftRoute(s))
  await patch($, 'error' in r
    ? { busy: '', message: r.error, models: [] }
    : { busy: '', message: `${r.ids.length} models.`, models: r.ids })
}

async function runTest($: EngineInterface) {
  const s = await read($, setup)
  const route = draftRoute(s)
  const label = PROVIDERS[route.id].label
  await patch($, { busy: 'test', message: '', tested: '' })
  if (route.id === 'claude') {
    const r = await $.model.complete({ model: route.model, system: TEST_SYSTEM, prompt: TEST_TEXT, maxTokens: 100, timeoutMs: 30000 })
    await patch($, r.isAnswered
      ? { busy: '', tested: `Answered by ${label} / ${route.model}: "${r.text.trim().slice(0, 120)}"` }
      : { busy: '', message: `Test failed: ${r.reason}.` })
    return
  }
  const r = await chat($, route, TEST_SYSTEM, TEST_TEXT)
  await patch($, 'error' in r
    ? { busy: '', message: `Test failed: ${r.error}` }
    : { busy: '', tested: `Answered by ${label} / ${r.model}: "${r.text.slice(0, 120)}"` })
}

/** The JSON Save sends, and the same with the key blanked for showing. */
function saveValues(s: Setup) {
  return configValues(s.provider as ProviderId, s, pendingKey)
}

async function save($: EngineInterface) {
  const s = await read($, setup)
  if (!s.tested) return patch($, { message: 'Run a successful test first.' })
  const { real, shown } = saveValues(s)
  const manual = manualSave(shown)
  await patch($, { busy: 'save', message: '' })
  let ok = false
  let why = ''
  try {
    const r = await $.process.run(['claude', 'plugin', 'configure', PLUGIN_ID, '--values-stdin'], {
      stdin: JSON.stringify(real),
      timeoutMs: 60000,
    })
    ok = r.exitCode === 0
    if (!ok) why = redact(`${r.stderr || r.stdout}`, pendingKey).replace(/\s+/g, ' ').slice(0, 200)
  } catch (err) {
    why = redact(String((err as Error)?.message ?? err), pendingKey).slice(0, 200)
  }
  if (!ok) {
    return patch($, { busy: '', message: `Could not save from here${why ? `: ${why}` : '.'} Run this in a terminal:`, fallback: manual })
  }
  // Use it now: the engine reads the saved options on the next load. `real`
  // carries only the provider's own fields, so re-derive `configuredProvider`
  // from the chosen provider -- otherwise a save here would still fail closed.
  const next = { ...live.cfg, ...real, configuredProvider: PROVIDER_IDS.includes(s.provider as ProviderId) } as Config
  live.cfg = next
  pendingKey = ''
  await patch($, {
    busy: '', fallback: '', keyStored: Boolean(routeOf(next, s.provider as ProviderId).apiKey), keyEntered: false,
    message: `Saved. ${PROVIDERS[s.provider as ProviderId].label} / ${s.model.trim()} is active now; keys stay in secure storage.`,
  })
}

/** `/enhance-setup show`: the current settings as text, keys as set / not set. */
/** Called from the one session.start hook in register.tsx (a module may hook
 *  session.start only once). */
export async function registerSetupCommand($: EngineInterface) {
  await $.command.register({
    name: 'enhance-setup',
    description: 'Set up the prompt enhancer: provider, model, key, test. /enhance-setup show prints the settings',
    argumentHint: '[show]',
  })
}

export function registerWizard(on: Parameters<Register>[0]) {
  on('command.run', { command: 'enhance-setup' }, async ($, e) => {
    if (e.args.trim() === 'show') return { text: summary(live.cfg) }
    const placed = await openWizard($)
    return {
      text: placed
        ? 'Setup opened in a pane.'
        : `This surface can't show the setup pane. Current settings:\n${summary(live.cfg)}\n\n` +
          `Change them in a terminal: claude plugin configure ${PLUGIN_ID} --values-stdin`,
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Select, Text } = $.ui.resolve(e)
    const s = await read($, setup)
    const id = s.provider as ProviderId
    const p = PROVIDERS[id]
    const at = STEPS.indexOf(s.step)
    const go = async (to: SetupStep) => {
      const cur = await read($, setup)
      if (STEPS.indexOf(to) > STEPS.indexOf(cur.step)) {
        const stop = blocker(cur, cur.step)
        if (stop) return patch($, { message: stop })
      }
      // Claude has no connection step.
      const target = to === 'connect' && cur.provider === 'claude'
        ? (STEPS.indexOf(to) > STEPS.indexOf(cur.step) ? 'model' : 'provider')
        : to
      await patch($, { step: target, message: '' })
    }
    const nav = (
      <Box>
        {at > 0 ? <Button key="back" label="← Back" onPress={() => void go(STEPS[at - 1] ?? 'provider')} /> : null}
        {at > 0 ? <Text> </Text> : null}
        {at < STEPS.length - 1 ? <Button key="next" variant="primary" label="Next →" onPress={() => void go(STEPS[at + 1] ?? 'test')} /> : null}
        {at < STEPS.length - 1 ? <Text> </Text> : null}
        <Button key="close" role="dismiss" label="Close" onPress={() => void $.ui.close({ id: PANE })} />
      </Box>
    )
    const status = s.busy
      ? <Text dimColor>{s.busy === 'models' ? 'Loading models…' : s.busy === 'test' ? 'Testing…' : 'Saving…'}</Text>
      : s.message ? <Text>{s.message}</Text> : null

    let body
    if (s.step === 'provider') {
      body = (
        <Box flexDirection="column">
          <Select
            key="provider"
            label="Provider"
            value={id}
            autoFocus
            options={PROVIDER_IDS.map(v => ({ value: v, label: `${PROVIDERS[v].label}${v === live.cfg.provider ? '  (active)' : ''}` }))}
            onSelect={v => { pendingKey = ''; void edit($, fromStored(v as ProviderId)) }}
          />
          {id === 'custom' && s.presets.length ? (
            <Select
              key="preset"
              label="Copy from Hermes"
              options={s.presets.map((h, i) => ({ value: String(i), label: `${h.name}  ${h.baseUrl}` }))}
              onSelect={v => {
                const h = s.presets[Number(v)]
                if (h) void edit($, { name: h.name, baseUrl: h.baseUrl, model: h.model, models: [] })
              }}
            />
          ) : null}
          <Text dimColor>Each provider keeps its own model, base URL and key.</Text>
        </Box>
      )
    } else if (s.step === 'connect') {
      const urlError = p.baseUrl ? undefined : checkBaseUrl(s.baseUrl.trim())
      body = (
        <Box flexDirection="column">
          {p.baseUrl
            ? <Text dimColor>Endpoint: {p.baseUrl}</Text>
            : <Input key="baseUrl" label="Base URL" value={s.baseUrl} placeholder="https://host/v1  (http only for localhost)"
                onInput={v => void edit($, { baseUrl: v })} onSubmit={v => void edit($, { baseUrl: v })} />}
          {!p.baseUrl && urlError && s.baseUrl ? <Text dimColor>{urlError}</Text> : null}
          {id === 'custom'
            ? <Input key="name" label="Name" value={s.name} placeholder="label for this endpoint"
                onInput={v => void patch($, { name: v })} onSubmit={v => void patch($, { name: v })} />
            : null}
          {p.keyNeed !== 'none' ? (
            <Input
              key="apikey"
              label="API key"
              submitLabel="keep"
              placeholder={s.keyEntered ? 'new key entered (not shown); Enter another to replace'
                : s.keyStored ? 'saved; leave empty to keep, or type a new one'
                : p.keyNeed === 'required' ? 'required' : 'optional'}
              onInput={v => { pendingKey = v.trim() }}
              onSubmit={v => { pendingKey = v.trim(); void edit($, { keyEntered: Boolean(pendingKey) }) }}
            />
          ) : null}
          {p.keyNeed !== 'none' ? <Text dimColor>The key is shown while you type, then kept only until Save hands it to secure storage.</Text> : null}
        </Box>
      )
    } else if (s.step === 'model') {
      const shown = s.models.filter(m => m.toLowerCase().includes(s.filter.toLowerCase())).slice(0, MAX_LISTED)
      body = (
        <Box flexDirection="column">
          {id === 'claude'
            ? <Select key="claudeModel" label="Model" value={CLAUDE_MODELS.includes(s.model) ? s.model : undefined}
                options={CLAUDE_MODELS.map(v => ({ value: v }))} onSelect={v => void edit($, { model: v })} />
            : <Button key="load" label={s.models.length ? 'Reload model list' : 'Load model list'} onPress={() => void loadModels($)} />}
          {s.models.length ? (
            <Input key="filter" label="Filter" value={s.filter} placeholder="type to narrow the list"
              onInput={v => void patch($, { filter: v })} onSubmit={v => void patch($, { filter: v })} />
          ) : null}
          {shown.length ? (
            <Select key="models" label="Models" value={shown.includes(s.model) ? s.model : undefined}
              options={shown.map(v => ({ value: v }))} onSelect={v => void edit($, { model: v })} />
          ) : null}
          {s.models.length > shown.length ? <Text dimColor>{s.models.length - shown.length} more: narrow with the filter.</Text> : null}
          <Input key="model" label="Model id" value={s.model} placeholder="or type the id"
            onInput={v => void edit($, { model: v })} onSubmit={v => void edit($, { model: v })} />
        </Box>
      )
    } else {
      const keyLine = p.keyNeed === 'none' ? 'none (session login)'
        : pendingKey ? 'new (not shown)' : s.keyStored ? 'saved' : 'none'
      body = (
        <Box flexDirection="column">
          <Text>Provider: {id === 'custom' && s.name ? `${p.label}: ${s.name}` : p.label}</Text>
          {id !== 'claude' ? <Text>Endpoint: {p.baseUrl ?? s.baseUrl}</Text> : null}
          <Text>Model: {s.model || '(none)'}</Text>
          <Text>Key: {keyLine}</Text>
          {s.tested ? <Text>✓ {s.tested}</Text> : null}
          <Box>
            <Button key="test" variant={s.tested ? undefined : 'primary'} label="Test" onPress={() => void runTest($)} />
            <Text> </Text>
            <Button key="save" variant={s.tested ? 'primary' : undefined} label="Save" onPress={() => void save($)} />
          </Box>
          {s.fallback ? <Text>{s.fallback}</Text> : null}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Text dimColor>Step {at + 1} of {STEPS.length}: {['Provider', 'Connection', 'Model', 'Test & save'][at]} · {p.label}</Text>
        {body}
        {status}
        {nav}
      </Box>
    )
  })
}
