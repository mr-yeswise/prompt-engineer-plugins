// node --test cli/   (kept out of tests/, which `claude plugin test` runs)
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { runSetup, showSettings, terminalIO } from './setup.mjs'

const KEY = 'gsk-test-key-not-real'

/** Scripted answers in, everything said collected. */
function io(answers, { canHide = true } = {}) {
  const q = [...answers]
  const out = []
  const take = p => {
    out.push(p)
    if (!q.length) throw new Error(`no answer left for: ${p}`)
    return q.shift()
  }
  return { out, canHide, say: t => out.push(t), ask: async p => take(p), askSecret: async p => take(p), text: () => out.join('\n') }
}

/** Stub network + CLI. Records every fetch and every configure call. */
function deps({ chatStatus = 200, chatBody, configured = [], inputs = {}, configureFails = false, yaml = '' } = {}) {
  const s = { fetches: [], saves: [] }
  s.fetch = async (url, init) => {
    s.fetches.push({ url, method: init?.method, auth: init?.headers?.authorization, body: init?.body && JSON.parse(init.body) })
    const json = url.endsWith('/models')
      ? { data: [{ id: 'qwen/qwen3.8-27b' }, { id: 'openai/gpt-oss-120b' }] }
      : chatBody ?? { model: 'openai/gpt-oss-120b', choices: [{ message: { content: 'This is a short test.' } }] }
    const status = url.endsWith('/models') ? 200 : chatStatus
    return { status, ok: status < 300, text: async () => JSON.stringify(json) }
  }
  s.current = async () => ({ inputs: { provider: 'groq', ...inputs }, configured })
  s.configure = async json => {
    s.saves.push(JSON.parse(json))
    return configureFails ? { ok: false, why: `spawn claude ENOENT near ${KEY}` } : { ok: true }
  }
  s.hermesYaml = async () => yaml
  return s
}

test('groq end to end: key, live model list, test, save only groq fields', async () => {
  const d = deps()
  const t = io(['1', KEY, '', '1'])   // list is sorted: 1 = openai/gpt-oss-120b
  assert.equal(await runSetup(t, d), 0)
  assert.deepEqual(d.fetches[0], { url: 'https://api.groq.com/openai/v1/models', method: 'GET', auth: `Bearer ${KEY}`, body: undefined })
  assert.equal(d.fetches[1].body.model, 'openai/gpt-oss-120b')
  assert.match(t.text(), /Answered by Groq \/ openai\/gpt-oss-120b/)
  assert.deepEqual(d.saves, [{ provider: 'groq', groqModel: 'openai/gpt-oss-120b', groqApiKey: KEY }])
  assert.doesNotMatch(t.text(), new RegExp(KEY))
})

test('failed test call: error shown with the key scrubbed, quitting saves nothing', async () => {
  const d = deps({ chatStatus: 500, chatBody: { error: { message: `upstream exploded near ${KEY}` } } })
  const t = io(['1', KEY, '', 'qwen/qwen3.8-27b', 'q'])
  assert.equal(await runSetup(t, d), 1)
  assert.match(t.text(), /Test failed: Groq failed \(500\)/)
  assert.doesNotMatch(t.text(), new RegExp(KEY))
  assert.equal(d.saves.length, 0)
})

test('keeping the stored key: no calls, asks before saving untested, key left out', async () => {
  const d = deps({ configured: ['groqModel', 'groqApiKey'], inputs: { groqModel: 'qwen/qwen3.8-27b' } })
  const t = io(['1', '', '', 'y'])
  assert.equal(await runSetup(t, d), 0)
  assert.equal(d.fetches.length, 0)
  assert.match(t.text(), /stored key cannot be read/)
  assert.deepEqual(d.saves, [{ provider: 'groq', groqModel: 'qwen/qwen3.8-27b' }])
})

test('required key: empty answer re-asks', async () => {
  const d = deps({ inputs: { provider: 'openrouter' } })
  const t = io(['', '', KEY, '', '1'])
  assert.equal(await runSetup(t, d), 0)
  assert.match(t.text(), /A key is required/)
  assert.equal(d.saves[0].openrouterApiKey, KEY)
  assert.equal(d.saves[0].provider, 'openrouter')
})

test('when the CLI cannot save: manual command with the key blanked', async () => {
  const d = deps({ configureFails: true })
  const t = io(['1', KEY, '', '1'])
  assert.equal(await runSetup(t, d), 1)
  assert.match(t.text(), /Could not save: spawn claude ENOENT/)
  assert.match(t.text(), /claude plugin configure prompt-enhancer@local-mods --values-stdin/)
  assert.match(t.text(), /"groqApiKey":"<paste your key>"/)
  assert.doesNotMatch(t.text(), new RegExp(KEY))
})

test('custom: plain http to a remote host refused, localhost accepted, keyless', async () => {
  const d = deps()
  const t = io(['4', 'local', 'http://example.com/v1', 'http://localhost:20128/v1', '', '', '1'])
  assert.equal(await runSetup(t, d), 0)
  assert.match(t.text(), /Plain http is only allowed for localhost/)
  assert.equal(d.fetches[0].url, 'http://localhost:20128/v1/models')
  assert.equal(d.fetches[0].auth, undefined)
  assert.deepEqual(d.saves[0], { provider: 'custom', customModel: 'openai/gpt-oss-120b', customBaseUrl: 'http://localhost:20128/v1', customName: 'local' })
})

test('custom can start from a Hermes preset; inline api_key lines never surface', async () => {
  const yaml = ['providers:', '  r:', '    name: router', '    base_url: http://127.0.0.1:8000/v1', '    api_key: secret-inline-value', '    model: g-4', 'skills: {}'].join('\n')
  const d = deps({ yaml })
  const t = io(['4', '2', '', '', '', '', '', 'q'])
  await runSetup(t, d)
  assert.match(t.text(), /router {2}http:\/\/127\.0\.0\.1:8000\/v1/)
  assert.equal(d.fetches[0].url, 'http://127.0.0.1:8000/v1/models')
  assert.doesNotMatch(t.text(), /secret-inline-value/)
})

test('claude: pick a model, no test call, saves provider + claudeModel', async () => {
  const d = deps()
  const t = io(['5', '2'])
  assert.equal(await runSetup(t, d), 0)
  assert.equal(d.fetches.length, 0)
  assert.deepEqual(d.saves[0], { provider: 'claude', claudeModel: 'sonnet' })
})

test('--show prints every provider, keys only as set / not set, and no default model', async () => {
  const t = io([])
  assert.equal(await showSettings(t, deps({ configured: ['groqApiKey'] })), 0)
  // No default model: Groq shows its base URL + key state, but "no model".
  assert.match(t.text(), /Groq: no model, https:\/\/api\.groq\.com\/openai\/v1, key set/)
  assert.match(t.text(), /OpenRouter: .*key not set/)
})

test('terminal IO: piped answers are queued, the secret is not echoed back', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  let seen = ''
  output.on('data', d => (seen += d))
  const term = terminalIO(input, output)
  input.end(`groq\n${KEY}\n`)
  assert.equal(await term.ask('Provider: '), 'groq')
  assert.equal(await term.askSecret('Key: '), KEY)
  term.close()
  assert.match(seen, /Provider: /)
  assert.doesNotMatch(seen, new RegExp(KEY))
})

test('terminal IO: a pipe that ended before the first question still answers, then quits cleanly', async () => {
  const input = new PassThrough()
  const term = terminalIO(input, new PassThrough())
  input.end('1\n')
  await new Promise(r => setTimeout(r, 20))          // let readline see the end first
  assert.equal(await term.ask('Provider: '), '1')
  await assert.rejects(term.ask('Next: '), err => err.constructor.name === 'Quit')
})
