'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const { loadPlugin, pluginPath } = require('./helpers/load_plugin.cjs')

const ALLOWED_PROMPT_MODELS = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-safeguard-20b',
  'allam-2-7b',
]

// What the Python half answers for `plugin.prompt_enhancer.spec` (shape only — the real text comes
// from hermes-plugin/spec/ at runtime, which is why this bundle never contains a prompt).
const SPEC = {
  spec_version: '1.0.0',
  modes: {
    fix: { prompt: 'FIX-SPEC-PROMPT', prompt_file: 'grammar.md', temperature: 0.1, max_tokens: 4000 },
    enhance: { prompt: 'ENHANCE-SPEC-PROMPT', prompt_file: 'enhance.md', temperature: 0.25, max_tokens: 4000 },
  },
  user_wrapper: { prefix: '<text>', suffix: '</text>' },
}
const SPEC_RPC = 'plugin.prompt_enhancer.spec'
const SET_ROUTE_RPC = 'plugin.prompt_enhancer.set_route'
const ENHANCE_ROUTE_RPC = 'plugin.prompt_enhancer.enhance_route'

function toHostValue(value) {
  // Objects returned from the vm context have foreign realm prototypes.
  return JSON.parse(JSON.stringify(value))
}

function requestsFor(plugin, method) {
  return plugin.requests.filter((entry) => entry.method === method)
}

test('isAllowedPromptModel accepts exactly the documented fixed model IDs', () => {
  const { isAllowedPromptModel } = loadPlugin()

  for (const modelId of ALLOWED_PROMPT_MODELS) {
    assert.equal(isAllowedPromptModel(modelId), true, `${modelId} should be allowed`)
  }

  for (const modelId of [
    'samba/DeepSeek-V3.1',
    'llama-3.3-70b-versatile',
    'whisper-large-v3',
    'meta-llama/llama-prompt-guard-2-22m',
    '',
    '   ',
    null,
    undefined,
    17,
    {},
    [],
    `prefix${ALLOWED_PROMPT_MODELS[0]}`,
    `${ALLOWED_PROMPT_MODELS[0]}/extra`,
  ]) {
    assert.equal(isAllowedPromptModel(modelId), false, `${String(modelId)} should be rejected`)
  }
})

test('isAllowedPromptModel is case-insensitive and matches router-prefixed suffixes', () => {
  const { isAllowedPromptModel } = loadPlugin()

  assert.equal(isAllowedPromptModel('QWEN/QWEN3.8-27B'), true)
  assert.equal(isAllowedPromptModel('GROQ/QWEN/QWEN3.8-27B'), true)
  assert.equal(isAllowedPromptModel('groq/openai/gpt-oss-120b'), true)
  assert.equal(isAllowedPromptModel('ROUTER/ALLAM-2-7B'), true)
  assert.equal(isAllowedPromptModel('not-an-allowed-model-qwen3.8-27b'), false)
})

test('filterPromptProviders filters models and preserves provider labels and slugs', () => {
  const { filterPromptProviders } = loadPlugin()
  const rows = [
    {
      label: 'Groq Router',
      slug: 'groq',
      models: ['groq/qwen/qwen3.8-27b', 'samba/DeepSeek-V3.1'],
    },
    {
      label: 'OpenAI Compatible',
      slug: 'openai-compatible',
      models: [
        { id: 'openai/gpt-oss-120b' },
        { name: 'openai/gpt-oss-20b' },
        { id: 'llama-3.3-70b-versatile' },
      ],
    },
    {
      name: 'Allam Provider',
      slug: 'allam-provider',
      models: [{ id: 'allam-2-7b' }],
    },
    {
      label: 'Unsupported',
      slug: 'unsupported',
      models: ['whisper-large-v3', { id: 'meta-llama/llama-prompt-guard-2-22m' }],
    },
    { label: 'No slug', models: ['allam-2-7b'] },
  ]

  assert.deepEqual(toHostValue(filterPromptProviders(rows)), [
    {
      label: 'Groq Router',
      slug: 'groq',
      models: ['groq/qwen/qwen3.8-27b'],
    },
    {
      label: 'OpenAI Compatible',
      slug: 'openai-compatible',
      models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    },
    {
      label: 'Allam Provider',
      slug: 'allam-provider',
      models: ['allam-2-7b'],
    },
  ])
})

test('filterPromptProviders accepts providers and rows wrapper objects', (t) => {
  const { filterPromptProviders } = loadPlugin()
  const catalogRow = {
    label: 'Qwen Route',
    slug: 'router-qwen',
    models: [{ id: 'qwen/qwen3.8-27b' }],
  }
  const expected = [
    {
      label: 'Qwen Route',
      slug: 'router-qwen',
      models: ['qwen/qwen3.8-27b'],
    },
  ]

  t.test('providers wrapper', () => {
    assert.deepEqual(toHostValue(filterPromptProviders({ providers: [catalogRow] })), expected)
  })
  t.test('rows wrapper', () => {
    assert.deepEqual(toHostValue(filterPromptProviders({ rows: [catalogRow] })), expected)
  })
})

test('removed provider allowlist identifiers remain absent from plugin.js', () => {
  const source = fs.readFileSync(pluginPath, 'utf8')
  for (const removedText of [
    'samba',
    'GRAMMAR_FIX_PROVIDER_ALLOWLIST',
    'GRAMMAR_FIX_MODEL_PATTERN',
    'filterAllowedProviders',
  ]) {
    assert.equal(source.includes(removedText), false, `plugin.js must not contain ${removedText}`)
  }
})

test('plugin.js carries no prompt text of its own', () => {
  const source = fs.readFileSync(pluginPath, 'utf8')
  for (const leaked of ['SYSTEM_TEMPLATE', 'GRAMMAR_TEMPLATE', 'You are a prompt-engineering expert']) {
    assert.equal(source.includes(leaked), false, `plugin.js must not hard-code ${leaked}`)
  }
  assert.ok(source.includes('PY_RPC'), 'the plugin must reach the pinned spec over its RPC bridge')
})

test('an enhance without a picker selection keeps using llm.oneshot + task', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer, applied } = plugin.makeComposer('rough notes')
  plugin.host.composer = composer
  plugin.host.getGateway = () => plugin.makeGateway({
    [SPEC_RPC]: SPEC,
    'llm.oneshot': { text: 'Enhanced prompt.' },
  })

  const phases = []
  await plugin.runEnhance(button, (p) => phases.push(p), () => {}, 'enhance')

  assert.deepEqual(applied, ['Enhanced prompt.'])
  assert.deepEqual(phases, ['enhancing', 'enhanced'])
  assert.equal(requestsFor(plugin, SPEC_RPC).length, 1)
  const oneshots = requestsFor(plugin, 'llm.oneshot')
  assert.equal(oneshots.length, 1)
  assert.deepEqual(toHostValue(oneshots[0].params), {
    instructions: 'ENHANCE-SPEC-PROMPT',
    input: '<text>rough notes</text>',
    max_tokens: 4000,
    temperature: 0.25,
    task: 'prompt_enhancement',
  })
  assert.equal(requestsFor(plugin, ENHANCE_ROUTE_RPC).length, 0)
})

test('grammar mode uses the fix prompt and temperature from the spec', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer, applied } = plugin.makeComposer('helo wrld')
  plugin.host.composer = composer
  plugin.host.getGateway = () => plugin.makeGateway({
    [SPEC_RPC]: SPEC,
    'llm.oneshot': { text: 'hello world' },
  })

  await plugin.runEnhance(button, () => {}, () => {}, 'grammar')

  assert.deepEqual(applied, ['hello world'])
  const params = requestsFor(plugin, 'llm.oneshot')[0].params
  assert.equal(params.instructions, 'FIX-SPEC-PROMPT')
  assert.equal(params.temperature, 0.1)
  assert.equal(params.max_tokens, 4000)
  assert.equal(params.input, '<text>helo wrld</text>')
})

test('the chip constraint is still appended for drafts with reference markers', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer } = plugin.makeComposer('@file:src/app.py please fix')
  plugin.host.composer = composer
  plugin.host.getGateway = () => plugin.makeGateway({
    [SPEC_RPC]: SPEC,
    'llm.oneshot': { text: 'Fixed.' },
  })

  await plugin.runEnhance(button, () => {}, () => {}, 'enhance')

  const params = requestsFor(plugin, 'llm.oneshot')[0].params
  assert.ok(params.instructions.startsWith('ENHANCE-SPEC-PROMPT'))
  assert.match(params.instructions, /Reference markers/)
})

test('pickRoute sends the selection to the plugin backend', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  plugin.host.getGateway = () => plugin.makeGateway({ [SET_ROUTE_RPC]: { ok: true } })

  plugin.pickRoute('groq', 'qwen/qwen3.8-27b')
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(toHostValue(plugin.routeState), {
    provider: 'groq',
    model: 'qwen/qwen3.8-27b',
    changedProvider: null,
  })
  const calls = requestsFor(plugin, SET_ROUTE_RPC)
  assert.equal(calls.length, 1)
  assert.deepEqual(toHostValue(calls[0].params), { provider: 'groq', model: 'qwen/qwen3.8-27b' })
  assert.equal(plugin.hasExplicitRoute(), true)
})

test('pickProvider also remembers the route on the backend', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  plugin.host.getGateway = () => plugin.makeGateway({ [SET_ROUTE_RPC]: { ok: true } })

  plugin.pickProvider('groq', 'openai/gpt-oss-120b')
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(plugin.requests.map((entry) => entry.method), [SET_ROUTE_RPC])
  assert.equal(plugin.routeState.changedProvider, 'groq')
})

test('an explicit route goes through enhance_route and the echo is verified', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer, applied } = plugin.makeComposer('rough notes')
  plugin.host.composer = composer
  plugin.host.getGateway = () => plugin.makeGateway({
    [SPEC_RPC]: SPEC,
    [SET_ROUTE_RPC]: { ok: true },
    [ENHANCE_ROUTE_RPC]: {
      text: 'Enhanced prompt.',
      mode: 'enhance',
      provider: 'groq',
      model: 'qwen/qwen3.8-27b',
      spec_version: '1.0.0',
      echo: { provider: 'groq', model: 'qwen/qwen3.8-27b' },
    },
  })

  plugin.pickRoute('groq', 'qwen/qwen3.8-27b')
  await plugin.runEnhance(button, () => {}, () => {}, 'enhance')

  assert.deepEqual(applied, ['Enhanced prompt.'])
  const calls = requestsFor(plugin, ENHANCE_ROUTE_RPC)
  assert.equal(calls.length, 1)
  assert.deepEqual(toHostValue(calls[0].params), {
    mode: 'enhance',
    input: 'rough notes',
    provider: 'groq',
    model: 'qwen/qwen3.8-27b',
  })
  assert.equal(requestsFor(plugin, 'llm.oneshot').length, 0)
})

test('a substituted route is an error, never a silent success', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer, applied } = plugin.makeComposer('rough notes')
  plugin.host.composer = composer
  plugin.host.getGateway = () => plugin.makeGateway({
    [SPEC_RPC]: SPEC,
    [ENHANCE_ROUTE_RPC]: {
      text: 'Enhanced prompt.',
      provider: 'openai',
      model: 'openai/gpt-oss-20b',
      spec_version: '1.0.0',
      echo: { provider: 'openai', model: 'openai/gpt-oss-20b' },
    },
  })

  plugin.pickRoute('groq', 'qwen/qwen3.8-27b')
  await plugin.runEnhance(button, () => {}, () => {}, 'enhance')

  assert.deepEqual(applied, [])
  const failure = plugin.notifications.at(-1)
  assert.equal(failure.kind, 'error')
  assert.match(failure.message, /route mismatch/)
})

test('a spec version this build does not implement fails closed', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer, applied } = plugin.makeComposer('rough notes')
  plugin.host.composer = composer
  plugin.host.getGateway = () => plugin.makeGateway({
    [SPEC_RPC]: { ...SPEC, spec_version: '2.0.0' },
    'llm.oneshot': { text: 'should not be called' },
  })

  await plugin.runEnhance(button, () => {}, () => {}, 'enhance')

  assert.deepEqual(applied, [])
  assert.equal(requestsFor(plugin, 'llm.oneshot').length, 0)
  assert.match(plugin.notifications.at(-1).message, /not supported/)
})

test('an unavailable backend fails closed instead of enhancing without a prompt', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer, applied } = plugin.makeComposer('rough notes')
  plugin.host.composer = composer
  plugin.host.getGateway = () => null

  await plugin.runEnhance(button, () => {}, () => {}, 'enhance')

  assert.deepEqual(applied, [])
  assert.match(plugin.notifications.at(-1).message, /gateway unavailable/i)
})

test('the pinned spec is fetched once per process', async () => {
  const plugin = loadPlugin({ sessionId: 'sess-1' })
  const { button, composer } = plugin.makeComposer('rough notes')
  plugin.host.composer = composer
  plugin.host.getGateway = () => plugin.makeGateway({
    [SPEC_RPC]: SPEC,
    'llm.oneshot': { text: 'Enhanced prompt.' },
  })

  await plugin.runEnhance(button, () => {}, () => {}, 'enhance')
  await plugin.runEnhance(button, () => {}, () => {}, 'enhance')

  assert.equal(requestsFor(plugin, SPEC_RPC).length, 1)
  assert.equal(requestsFor(plugin, 'llm.oneshot').length, 2)
})
