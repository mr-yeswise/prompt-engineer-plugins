import { expect, test } from 'claude-code/testing'
import { specFile } from './spec-fixtures'

import { checkBaseUrl, parseHermesProviders } from '../hooks/providers'

const PANE = {
  plugin: 'prompt-enhancer',
  component: 'Pane',
  requestId: 'enhance-setup',
  props: {
    title: 'Prompt enhancer setup',
    isFocused: true,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const
const KEY = 'gsk-test-key-not-real'

type Http = { url: string; method: string; auth?: string; body: any }

/** The engine under the plugin: records HTTP calls and CLI runs. `chatReply`
 *  answers POST /chat/completions; `runFails` makes `claude plugin configure` unrunnable. */
function engine(on: any, opts: { chatStatus?: number; chatBody?: unknown; runFails?: boolean; hermesYaml?: string } = {}) {
  const s = { http: [] as Http[], runs: [] as { argv: string[]; stdin?: string }[] }
  on('command.register', (_: unknown, e: { name: string }) => ({ value: { command: e.name } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('env.get', (_: unknown, e: { name: string }) => ({
    value: e.name === 'LOCALAPPDATA' && opts.hermesYaml ? 'C:\\AppData' : undefined,
  }))
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (opts.hermesYaml && e.path.endsWith('config.yaml')) return { value: opts.hermesYaml }
    const base = e.path.replace(/\\/g, '/').split('/').pop() ?? ''
    const spec = specFile(base)
    if (spec !== undefined) return { value: spec }
    throw new Error('ENOENT')
  })
  on('http.fetch', (_: unknown, e: { url: string; init?: any }) => {
    s.http.push({ url: e.url, method: e.init?.method, auth: e.init?.headers?.authorization, body: JSON.parse(e.init?.body ?? 'null') })
    if (e.url.endsWith('/models')) {
      const text = JSON.stringify({ data: [{ id: 'qwen/qwen3.8-27b' }, { id: 'openai/gpt-oss-120b' }] })
      return { value: { status: 200, ok: true, headers: {}, text } }
    }
    const status = opts.chatStatus ?? 200
    const body = opts.chatBody ?? { model: 'openai/gpt-oss-120b', choices: [{ message: { content: 'This is a short test.' } }] }
    return { value: { status, ok: status < 300, headers: {}, text: JSON.stringify(body) } }
  })
  on('process.run', (_: unknown, e: { argv: string[]; init?: { stdin?: string } }) => {
    if (opts.runFails) throw new Error('spawn claude ENOENT')
    s.runs.push({ argv: [...e.argv], stdin: e.init?.stdin })
    return { value: { exitCode: 0, stdout: 'Configuration saved.', stderr: '' } }
  })
  return s
}

async function allText(ui: any): Promise<string> {
  const texts = await ui.findAll({ type: 'Text' })
  return texts.map((t: any) => t.text).join('\n')
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: groq setup end to end — key, live models, test, save through the CLI`, async ($, on) => {
    const s = engine(on)
    await $.session.start({ cwd: '/', surface, isInteractive: true })
    const opened = await $.command.run({ command: 'enhance-setup', args: '', ...RUN })
    expect(opened.text).toMatch(/opened/)

    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.select({ key: 'provider', value: 'groq' })
    await ui.press({ key: 'next' })
    await ui.input({ key: 'apikey', text: KEY })          // Enter
    await ui.press({ key: 'next' })

    await ui.press({ key: 'load' })
    expect(s.http.at(-1)).toMatchObject({ url: 'https://api.groq.com/openai/v1/models', method: 'GET', auth: `Bearer ${KEY}` })
    await ui.select({ key: 'models', value: 'openai/gpt-oss-120b' })
    await ui.press({ key: 'next' })

    await ui.press({ key: 'test' })
    expect(s.http.at(-1)?.body.model).toBe('openai/gpt-oss-120b')
    expect(await allText(ui)).toMatch(/Answered by Groq \/ openai\/gpt-oss-120b/)

    await ui.press({ key: 'save' })
    expect(s.runs).toHaveLength(1)
    expect(s.runs[0]?.argv).toEqual(['claude', 'plugin', 'configure', 'prompt-enhancer@local-mods', '--values-stdin'])
    // Only this provider's fields: nothing of the other providers is touched.
    expect(JSON.parse(s.runs[0]?.stdin ?? '{}')).toEqual({ provider: 'groq', groqModel: 'openai/gpt-oss-120b', groqApiKey: KEY })
    expect(await allText(ui)).toMatch(/Saved\. Groq \/ openai\/gpt-oss-120b is active now/)
    expect(await allText(ui)).not.toMatch(new RegExp(KEY))   // the key is never drawn back
    await ui.unmount()

    // The saved route is live without a restart.
    const out = await $.command.run({ command: 'enhance', args: 'draft', ...RUN })
    expect(s.http.at(-1)?.body.model).toBe('openai/gpt-oss-120b')
    expect(out.text).toMatch(/This is a short test\./)
  })
}

test('a failed test call shows the error and Save refuses to run', { options: { provider: 'groq' } }, async ($, on) => {
  const s = engine(on, { chatStatus: 500, chatBody: { error: { message: `upstream exploded near ${KEY}` } } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'enhance-setup', args: '', ...RUN })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'next' })
  await ui.input({ key: 'apikey', text: KEY })
  await ui.press({ key: 'next' })
  await ui.input({ key: 'model', text: 'qwen/qwen3.8-27b' })
  await ui.press({ key: 'next' })

  await ui.press({ key: 'test' })
  const shown = await allText(ui)
  expect(shown).toMatch(/Test failed: Groq failed \(500\)/)
  expect(shown).not.toMatch(new RegExp(KEY))                // scrubbed from the provider's message

  await ui.press({ key: 'save' })
  expect(await allText(ui)).toMatch(/Run a successful test first/)
  expect(s.runs).toHaveLength(0)
  await ui.unmount()
})

test('when the CLI cannot run, Save shows the manual command with the key blanked', { options: { provider: 'groq', groqApiKey: 'stored' } }, async ($, on) => {
  engine(on, { runFails: true })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'enhance-setup', args: '', ...RUN })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'next' })
  await ui.input({ key: 'apikey', text: KEY })
  await ui.press({ key: 'next' })
  await ui.input({ key: 'model', text: 'qwen/qwen3.8-27b' })  // no default model: type one
  await ui.press({ key: 'next' })
  await ui.press({ key: 'test' })
  await ui.press({ key: 'save' })

  const shown = await allText(ui)
  expect(shown).toMatch(/Could not save from here/)
  expect(shown).toMatch(/claude plugin configure prompt-enhancer@local-mods --values-stdin/)
  expect(shown).toMatch(/"groqApiKey":"<paste your key>"/)
  expect(shown).not.toMatch(new RegExp(KEY))
  await ui.unmount()
})

test('custom endpoint: plain http to a remote host is refused, localhost is allowed', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'enhance-setup', args: '', ...RUN })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.select({ key: 'provider', value: 'custom' })
  await ui.press({ key: 'next' })
  await ui.input({ key: 'baseUrl', text: 'http://example.com/v1', kind: 'change' })
  await ui.press({ key: 'next' })
  expect(await allText(ui)).toMatch(/Plain http is only allowed for localhost/)
  expect(await ui.find({ type: 'Input', key: 'baseUrl' })).toBeTruthy()   // still on the connection step

  await ui.input({ key: 'baseUrl', text: 'http://localhost:20128/v1', kind: 'change' })
  await ui.press({ key: 'next' })
  expect(await ui.find({ type: 'Input', key: 'model' })).toBeTruthy()     // moved on
  await ui.unmount()
})

test('custom endpoint can copy a Hermes provider; inline keys in config.yaml are ignored', async ($, on) => {
  const yaml = [
    'model:', '  default: x', 'providers:',
    '  example-provider:', '    name: Example', '    base_url: https://chat.example.org/api/v1', '    model: qwen3.8-27b', '    key_env: SOME_ENV',
    '  vertex-router:', '    name: vertex-router', '    base_url: http://127.0.0.1:8000/v1', '    api_key: secret-inline-value', '    default_model: g-4',
    'skills:', '  disabled: []',
  ].join('\n')
  engine(on, { hermesYaml: yaml })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'enhance-setup', args: '', ...RUN })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.select({ key: 'provider', value: 'custom' })
  const preset = await ui.find({ type: 'Select', key: 'preset' })
  expect((preset?.props.options as { label: string }[]).map(o => o.label)).toEqual([
    'Example  https://chat.example.org/api/v1',
    'vertex-router  http://127.0.0.1:8000/v1',
  ])
  await ui.select({ key: 'preset', value: '0' })
  await ui.press({ key: 'next' })
  expect((await ui.find({ type: 'Input', key: 'baseUrl' }))?.props.value).toBe('https://chat.example.org/api/v1')
  await ui.unmount()

  expect(JSON.stringify(parseHermesProviders(yaml))).not.toMatch(/secret-inline-value/)
})

test('/enhance-setup show lists every provider and never prints a key', { options: { provider: 'openrouter', groqModel: 'qwen/qwen3.8-27b', groqApiKey: 'g-s', openrouterModel: 'openai/gpt-oss-120b', openrouterBaseUrl: 'https://openrouter.ai/api/v1', openrouterApiKey: 'or-secret' } }, async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const out = await $.command.run({ command: 'enhance-setup', args: 'show', ...RUN })
  expect(out.text).toMatch(/Active provider: OpenRouter/)
  // No default model: each provider only shows what was explicitly configured.
  expect(out.text).toMatch(/Groq: qwen\/qwen3\.8-27b, https:\/\/api\.groq\.com\/openai\/v1, key set/)
  expect(out.text).toMatch(/Ollama \(local\): no model, no base URL, key not set/)
  expect(out.text).not.toMatch(new RegExp(`${KEY}|or-secret|g-s`))
})

test('base URL rule', async () => {
  expect(checkBaseUrl('https://api.example.com/v1')).toBeUndefined()
  expect(checkBaseUrl('http://localhost:11434/v1')).toBeUndefined()
  expect(checkBaseUrl('http://127.0.0.1:8000/v1')).toBeUndefined()
  expect(checkBaseUrl('http://[::1]:8000/v1')).toBeUndefined()
  expect(checkBaseUrl('http://192.0.2.5:11434/v1')).toMatch(/only allowed for localhost/)
  expect(checkBaseUrl('ftp://x/v1')).toMatch(/must look like/)
})
