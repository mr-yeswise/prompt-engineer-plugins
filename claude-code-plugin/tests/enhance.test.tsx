import { expect, test } from 'claude-code/testing'
import { specRead } from './spec-fixtures'

const BAND = {
  plugin: 'prompt-enhancer',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
// The pre-Groq tests exercise the Claude route ($.model.complete).
const CLAUDE = { options: { provider: 'claude', claudeModel: 'haiku' } } as const
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

// The engine below the plugin. `boxText` is the prompt box the engine can see:
// the terminal's draft, or '' on desktop, where the app owns the box.
function engine(on: any, boxText: string, answer: string) {
  const s = { text: boxText, fills: [] as string[], toasts: [] as string[], sent: [] as string[], prompts: [] as string[] }
  specRead(on)                                  // serve the pinned spec for $.fs.read
  on('prompt.read', () => ({ value: { text: s.text, cursor: s.text.length } }))
  on('prompt.fill', (_: unknown, e: { text: string }) => {
    s.text = e.text
    s.fills.push(e.text)
    return { isFilled: true, text: s.text, cursor: s.text.length }
  })
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    s.sent.push(e.text)
    return { text: e.text }
  })
  on('ui.toast', (_: unknown, e: { text: string }) => {
    s.toasts.push(e.text)
    return { value: undefined }
  })
  on('model.complete', (_: unknown, e: { prompt: string }) => {
    s.prompts.push(e.prompt)
    return { value: { isAnswered: true, text: answer, usage: USAGE } }
  })
  on('command.register', (_: unknown, e: { name: string }) => ({ value: { command: e.name } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('prompt.change', (_: unknown, e: { text: string; cursor: number }) => ({ text: e.text, cursor: e.cursor }))
  return s
}

test('desktop: the band is always there and enhances its own field, then sends', CLAUDE, async ($, on) => {
  const s = engine(on, '', 'Fix the login bug.')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'open' })
  await ui.input({ key: 'draft', text: 'fix teh login bug pls', kind: 'change' })
  await ui.press({ key: 'enhance' })

  expect(s.prompts).toEqual(['fix teh login bug pls'])
  expect(s.fills).toHaveLength(0)    // never touches the app's box
  expect(await ui.find({ type: 'Text', text: /Fix the login bug\./ })).toBeTruthy()

  await ui.press({ key: 'send' })
  expect(s.sent).toEqual(['Fix the login bug.'])
  expect(await ui.find({ type: 'Button', key: 'open' })).toBeTruthy()
  await ui.unmount()
})

test('desktop: Enter in the field enhances, Original puts the draft back for editing', CLAUDE, async ($, on) => {
  engine(on, '', 'Clean prompt.')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'open' })
  await ui.input({ key: 'draft', text: 'messy draft' })
  expect(await ui.find({ type: 'Text', text: /Clean prompt\./ })).toBeTruthy()

  await ui.press({ key: 'original' })
  const field = await ui.find({ type: 'Input', key: 'draft' })
  expect(field?.props.value).toBe('messy draft')
  await ui.unmount()
})

test('/enhance <text> rewrites the text given, on any surface', CLAUDE, async ($, on) => {
  const s = engine(on, '', 'This is wrong.')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'enhance-grammar', args: 'this are wrong', ...RUN })
  expect(s.prompts).toEqual(['this are wrong'])
  expect(out.text).toMatch(/^This is wrong\./)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'send' })).toBeTruthy()
  await ui.unmount()
})

test('bare /enhance with nothing to read says how to use it', CLAUDE, async ($, on) => {
  const s = engine(on, '', 'unused')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'enhance', args: '', ...RUN })
  expect(out.text).toMatch(/\/enhance <your draft>/)
  expect(s.prompts).toHaveLength(0)
})

test('terminal: Enhance rewrites the draft in place and Revert restores it', CLAUDE, async ($, on) => {
  const s = engine(on, 'fix teh login bug pls', 'Fix the login bug.')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'enhance' })
  expect(s.text).toBe('Fix the login bug.')
  expect(s.toasts.at(-1)).toMatch(/enhanced/i)

  await ui.press({ key: 'revert' })
  expect(s.text).toBe('fix teh login bug pls')
  await ui.unmount()
})

test('terminal: an empty prompt box draws no band', CLAUDE, async ($, on) => {
  engine(on, '', 'unused')
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'enhance' })).toBeFalsy()
  await ui.unmount()
})

// ---- Groq route ----------------------------------------------------------------

const GROQ = { options: { provider: 'groq', groqModel: 'qwen/qwen3.8-27b', groqApiKey: 'test-key-not-real' } } as const

/** Stands in for Groq's API: records each request, answers `reply`. */
function groqApi(on: any, reply: { status: number; body: unknown }) {
  const calls: { url: string; init: any; body: any }[] = []
  on('http.fetch', (_: unknown, e: { url: string; init?: any }) => {
    calls.push({ url: e.url, init: e.init, body: JSON.parse(e.init?.body ?? 'null') })
    const text = JSON.stringify(reply.body)
    return { value: { status: reply.status, ok: reply.status >= 200 && reply.status < 300, headers: {}, text } }
  })
  return calls
}

test('groq: one-shot request with key, model and the rewrite rules; <think> stripped', GROQ, async ($, on) => {
  const s = engine(on, '', 'unused')
  const calls = groqApi(on, {
    status: 200,
    body: { choices: [{ message: { content: '<think>hmm</think>\nFix the login bug.' } }] },
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'enhance', args: 'fix teh login bug pls', ...RUN })

  expect(out.text).toMatch(/^Fix the login bug\./)
  expect(s.prompts).toHaveLength(0)                       // Claude never called
  expect(calls).toHaveLength(1)
  expect(calls[0]!.url).toBe('https://api.groq.com/openai/v1/chat/completions')
  expect(calls[0]!.init.method).toBe('POST')
  expect(calls[0]!.init.headers.authorization).toBe('Bearer test-key-not-real')
  expect(calls[0]!.body.model).toBe('qwen/qwen3.8-27b')
  expect(calls[0]!.body.temperature).toBe(0.25)          // spec/contract.json: enhance mode
  expect(calls[0]!.body.max_tokens).toBe(4000)
  expect(calls[0]!.body.messages[0].role).toBe('system')
  expect(calls[0]!.body.messages[0].content).toMatch(/prompt-engineering expert/)
  // Per spec/contract.json the user text is wrapped in <text> (data, not instructions).
  expect(calls[0]!.body.messages[1]).toEqual({ role: 'user', content: '<text>fix teh login bug pls</text>' })
})

test('groq: a 429 says rate limit and shows no result', GROQ, async ($, on) => {
  engine(on, '', 'unused')
  groqApi(on, { status: 429, body: { error: { message: 'Rate limit reached' } } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'enhance', args: 'draft', ...RUN })
  expect(out.text).toMatch(/rate limit \(429\)/i)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'send' })).toBeFalsy()
  await ui.unmount()
})

test('groq: no model set fails closed and makes no request', { options: { provider: 'groq' } }, async ($, on) => {
  engine(on, '', 'unused')
  const calls = groqApi(on, { status: 200, body: {} })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'enhance', args: 'draft', ...RUN })
  expect(out.text).toMatch(/No model set for Groq: set the "groqModel" field/)
  expect(calls).toHaveLength(0)
})

test('groq: a 401 never echoes the key', GROQ, async ($, on) => {
  engine(on, '', 'unused')
  groqApi(on, { status: 401, body: { error: { message: 'Invalid API Key test-key-not-real' } } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'enhance', args: 'draft', ...RUN })
  expect(out.text).toMatch(/401/)
  expect(out.text).not.toMatch(/test-key-not-real/)
})
