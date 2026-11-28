// Prompt enhancer setup, outside Claude Code: the same four steps as the
// /enhance-setup pane (provider -> connection -> model -> test & save), as a
// plain question-and-answer script for any shell.
//
//   cli/enhance-setup          (bash, zsh, sh, Git Bash)
//   cli\enhance-setup.cmd      (cmd, PowerShell)
//   node cli/setup.mjs [--show | --help]
//
// It imports ../hooks/providers.ts directly (Node 22.18+ runs TypeScript by
// stripping types), so the provider table, base-URL rule, model list, test call
// and save payload are the SAME code the mod runs. Nothing here needs a Claude
// Code session. Two things still go through the `claude` CLI binary, because
// only it can reach the plugin's settings:
//   - reading the current values: `claude plugin configure <id> --json`
//     (keys come back as "", only "set / not set" is known);
//   - saving: `claude plugin configure <id> --values-stdin`, values as JSON on
//     stdin, so the key goes from this prompt to secure storage and nowhere else.
// If the CLI can't run, Save prints the by-hand command with the key blanked.
//
// Key rules (same as the pane): typed hidden where the terminal allows it,
// never printed, never in readline history, scrubbed from every error line.

import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'

import {
  CLAUDE_MODELS,
  PLUGIN_ID,
  PROVIDER_IDS,
  PROVIDERS,
  TEST_SYSTEM,
  TEST_TEXT,
  chat,
  checkBaseUrl,
  configValues,
  listModels,
  manualSave,
  parseHermesProviders,
  readConfig,
  redact,
  routeOf,
  summary,
} from '../hooks/providers.ts'

const MAX_LISTED = 60

/** Thrown when input ends (Ctrl+D / Ctrl+Z, or a closed pipe). */
class Quit extends Error {}

// ---------------------------------------------------------------- terminal IO

/** Questions on a terminal. Lines are queued so piped answers are never lost.
 *  `askSecret` mutes the echo; history is off so the key can't be recalled. */
export function terminalIO(input = process.stdin, output = process.stdout) {
  let muted = false
  const sink = new Writable({
    write(chunk, enc, cb) {
      if (!muted) output.write(chunk, enc)
      cb()
    },
  })
  const tty = Boolean(input.isTTY)
  const rl = createInterface({ input, output: sink, terminal: tty, historySize: 0 })
  const lines = []
  const waiters = []
  let closed = false
  rl.on('line', l => (waiters.length ? waiters.shift()(l) : lines.push(l)))
  rl.on('close', () => {
    closed = true
    while (waiters.length) waiters.shift()(null)
  })
  rl.on('SIGINT', () => {
    muted = false
    output.write('\nQuit. Nothing saved.\n')
    process.exit(130)
  })
  const next = async () => {
    const l = lines.length ? lines.shift() : closed ? null : await new Promise(r => waiters.push(r))
    if (l === null) throw new Quit()
    return l
  }
  return {
    canHide: tty,
    /** A person at a terminal whose input can't be put in raw mode (e.g. mintty without winpty). */
    warnVisible: !tty && Boolean(output.isTTY),
    say: text => output.write(`${text}\n`),
    ask: async prompt => {
      // A pipe may have ended already (answers queued): readline then refuses prompt().
      if (closed) output.write(prompt)
      else {
        rl.setPrompt(prompt)
        rl.prompt()
      }
      return next()
    },
    askSecret: async prompt => {
      rl.setPrompt('')
      output.write(prompt)
      muted = true
      try {
        return await next()
      } finally {
        muted = false
        if (tty) output.write('\n')
      }
    },
    close: () => rl.close(),
  }
}

// ------------------------------------------------------------- real services

/** Runs the claude CLI with optional stdin. Never throws. */
function runClaude(args, stdin) {
  return new Promise(done => {
    let child
    try {
      child = spawn('claude', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (err) {
      return done({ code: -1, out: '', err: String(err?.message ?? err) })
    }
    let out = ''
    let err = ''
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (err += d))
    child.on('error', e => done({ code: -1, out, err: String(e?.message ?? e) }))
    child.on('close', code => done({ code: code ?? -1, out, err }))
    child.stdin.on('error', () => {})
    child.stdin.end(stdin ?? '')
  })
}

export const realDeps = {
  fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(45000) }),
  /** { inputs, configured } from the CLI, or null. Keys arrive as "". */
  async current() {
    const r = await runClaude(['plugin', 'configure', PLUGIN_ID, '--json'])
    if (r.code !== 0) return null
    try {
      const j = JSON.parse(r.out)
      return { inputs: j.inputs ?? {}, configured: j.configured ?? [] }
    } catch {
      return null
    }
  },
  async configure(json) {
    const r = await runClaude(['plugin', 'configure', PLUGIN_ID, '--values-stdin'], json)
    return r.code === 0 ? { ok: true } : { ok: false, why: (r.err || r.out).trim() }
  },
  /** Hermes's config.yaml text (only name/base_url/model are ever parsed from it). */
  async hermesYaml() {
    const paths = []
    if (process.env.LOCALAPPDATA) paths.push(join(process.env.LOCALAPPDATA, 'hermes', 'config.yaml'))
    paths.push(join(homedir(), '.hermes', 'config.yaml'))
    for (const p of paths) {
      try {
        return await readFile(p, 'utf8')
      } catch {
        /* next */
      }
    }
    return ''
  },
}

/** The `$` the provider calls expect, backed by the platform fetch. */
const engineShim = deps => ({
  http: {
    async fetch(url, init) {
      const r = await deps.fetch(url, init)
      return { status: r.status, ok: r.ok, headers: {}, text: await r.text() }
    },
  },
})

/** Current settings as a Config. Stored keys become the marker 'set' (the
 *  real values can't be read from outside Claude Code). */
function configOf(cur) {
  const cfg = readConfig(cur?.inputs ?? {})
  for (const id of PROVIDER_IDS) {
    const f = PROVIDERS[id].keyField
    if (f) cfg[f] = cur?.configured?.includes(f) ? 'set' : ''
  }
  return cfg
}

// ------------------------------------------------------------------- the flow

async function choose(io, prompt, labels, def = 0) {
  labels.forEach((l, i) => io.say(`  ${String(i + 1).padStart(2)}. ${l}`))
  for (;;) {
    const v = (await io.ask(`${prompt} [${def + 1}]: `)).trim()
    if (!v) return def
    const n = Number(v)
    if (Number.isInteger(n) && n >= 1 && n <= labels.length) return n - 1
    io.say(`Pick a number from 1 to ${labels.length}.`)
  }
}

async function yes(io, prompt) {
  return /^y(es)?$/i.test((await io.ask(prompt)).trim())
}

/** The whole setup. Returns the exit code. `io` and `deps` are injectable for tests. */
export async function runSetup(io, deps = realDeps) {
  const $ = engineShim(deps)
  io.say('Prompt enhancer setup. Ctrl+C quits without saving.\n')

  const cur = await deps.current()
  if (!cur) io.say('Could not read the current settings (is `claude` on PATH?). Showing defaults.\n')
  const cfg = configOf(cur)

  // 1. Provider
  io.say('Provider:')
  const id = PROVIDER_IDS[
    await choose(
      io,
      'Provider',
      PROVIDER_IDS.map(v => `${PROVIDERS[v].label}${v === cfg.provider ? '  (active)' : ''}`),
      PROVIDER_IDS.indexOf(cfg.provider),
    )
  ]
  const p = PROVIDERS[id]
  const stored = routeOf(cfg, id)
  let baseUrl = stored.baseUrl
  let model = stored.model
  let name = cfg.customName

  // 2. Connection
  if (id === 'custom') {
    const presets = parseHermesProviders(await deps.hermesYaml())
    if (presets.length) {
      io.say('\nStart from a Hermes provider?')
      const i = await choose(io, 'Preset', ['No, type my own', ...presets.map(h => `${h.name}  ${h.baseUrl}`)], 0)
      const h = presets[i - 1]
      if (h) ({ name, baseUrl } = h), (model = h.model || model)
    }
    name = (await io.ask(`Name [${name || 'custom'}]: `)).trim() || name || 'custom'
  }
  if (p.baseUrlField) {
    for (;;) {
      const v = (await io.ask(`Base URL [${baseUrl || 'none'}]: `)).trim() || baseUrl
      const bad = checkBaseUrl(v)
      if (!bad) {
        baseUrl = v.replace(/\/+$/, '')
        break
      }
      io.say(bad)
    }
  }

  let key = ''
  const keyStored = Boolean(stored.apiKey)
  if (p.keyNeed !== 'none') {
    if (io.warnVisible) io.say('Note: this terminal cannot hide input, so the key shows while you type. cmd or PowerShell can hide it, or run through winpty.')
    const hint = keyStored ? 'Enter keeps the stored one' : p.keyNeed === 'optional' ? 'Enter for none' : 'required'
    for (;;) {
      key = (await io.askSecret(`${p.label} API key (${io.canHide ? 'hidden, ' : ''}${hint}): `)).trim()
      if (key || keyStored || p.keyNeed === 'optional') break
      io.say('A key is required for this provider.')
    }
  }
  const scrub = t => redact(String(t), key)
  // A stored key can't be read from out here, so with no key typed only
  // keyless endpoints can be called.
  const canCall = id !== 'claude' && (Boolean(key) || p.keyNeed === 'optional')
  const route = () => ({ id, baseUrl, model, apiKey: key })

  // 3. Model
  if (id === 'claude') {
    io.say('\nClaude model:')
    model = CLAUDE_MODELS[await choose(io, 'Model', [...CLAUDE_MODELS], Math.max(0, CLAUDE_MODELS.indexOf(model)))]
  } else {
    let shown = []
    if (canCall) {
      io.say('\nLoading the model list…')
      const r = await listModels($, route())
      if ('error' in r) io.say(scrub(r.error))
      else {
        const f = (await io.ask(`${r.ids.length} models. Filter (Enter for all): `)).trim().toLowerCase()
        const hits = r.ids.filter(m => m.toLowerCase().includes(f))
        shown = hits.slice(0, MAX_LISTED)
        shown.forEach((m, i) => io.say(`  ${String(i + 1).padStart(2)}. ${m}${m === model ? '  (current)' : ''}`))
        if (hits.length > shown.length) io.say(`  … ${hits.length - shown.length} more: type the id or filter tighter.`)
      }
    } else {
      io.say('\nThe model list needs the key, and the stored key cannot be read outside Claude Code. Type a model id.')
    }
    for (;;) {
      const v = (await io.ask(`Model, number or id [${model || 'none'}]: `)).trim()
      const n = Number(v)
      if (v && Number.isInteger(n) && n >= 1 && n <= shown.length) model = shown[n - 1]
      else if (v) model = v
      if (model) break
      io.say('A model is required.')
    }
  }

  // 4. Test & save
  if (id === 'claude') {
    io.say('\nClaude runs through a Claude Code session, so it is tested on the first /enhance there.')
  } else if (!canCall) {
    io.say('\nNot tested: the stored key cannot be read from here. Type the key again to test it.')
    if (!(await yes(io, 'Save without a test? [y/N]: '))) return quit(io)
  } else {
    for (;;) {
      io.say(`\nTesting ${p.label} / ${model}…`)
      const r = await chat($, route(), TEST_SYSTEM, TEST_TEXT)
      if (!('error' in r)) {
        io.say(`Answered by ${p.label} / ${r.model}: "${scrub(r.text).replace(/\s+/g, ' ').slice(0, 120)}"`)
        break
      }
      io.say(`Test failed: ${scrub(r.error)}`)
      if (/^q/i.test((await io.ask('r = retry, q = quit without saving [r]: ')).trim())) return quit(io)
    }
  }

  const { real, shown } = configValues(id, { model, baseUrl, name }, key)
  const saved = await deps.configure(JSON.stringify(real))
  key = ''
  if (!saved.ok) {
    const why = redact(saved.why ?? '', real[p.keyField ?? ''] ?? '').replace(/\s+/g, ' ').slice(0, 200)
    io.say(`\nCould not save${why ? `: ${why}` : '.'} Run this yourself:\n${manualSave(shown)}`)
    return 1
  }
  io.say(`\nSaved. ${p.label} / ${model} is the active provider; the key is in secure storage.`)
  io.say('Running Claude Code sessions pick it up after /reload-plugins or a restart.')
  return 0
}

function quit(io) {
  io.say('Nothing saved.')
  return 1
}

/** --show: every provider's settings, keys as set / not set. */
export async function showSettings(io, deps = realDeps) {
  const cur = await deps.current()
  if (!cur) {
    io.say('Could not read the settings: `claude plugin configure` did not run. Is `claude` on PATH?')
    return 1
  }
  io.say(summary(configOf(cur)))
  return 0
}

const HELP = `Prompt enhancer setup, outside Claude Code.

  enhance-setup          walk through provider, key, model, test, save
  enhance-setup --show   print every provider's settings (keys as set / not set)

Needs Node 22.18+ (it runs ../hooks/providers.ts directly) and the claude CLI on
PATH for reading and saving settings.`

export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${HELP}\n`)
    return 0
  }
  const io = terminalIO()
  try {
    return argv.includes('--show') ? await showSettings(io) : await runSetup(io)
  } catch (err) {
    if (err instanceof Quit) {
      io.say('\nInput ended. Nothing saved.')
      return 1
    }
    throw err
  } finally {
    io.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(code => process.exit(code))
}
