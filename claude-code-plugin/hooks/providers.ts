import type { EngineInterface, PluginOptions } from 'claude-code'

// Providers: which endpoints the rewrite can go to, how their settings map to
// the manifest's userConfig fields, and the two HTTP calls every
// OpenAI-compatible endpoint shares (chat completion, model list).
//
// Each provider has its OWN fields in plugin.json (groqModel/groqApiKey,
// openrouterModel/openrouterApiKey, ...), so switching provider never wipes
// another one's model, base URL or key.
//
// Bring your own endpoint: no provider has a default model, base URL or key,
// and an unrecognised/absent provider is treated as not configured (a
// fail-closed error), never as a hidden Groq default. Groq stays a named
// preset (a fixed base URL + required key) but nothing calls it silently.
// The rewrite prompts and per-mode temperature/max_tokens come from the
// pinned spec/ (spec/enhance.md, spec/grammar.md, spec/contract.json), loaded
// at runtime via $.fs.read -- nothing about the request is hard-coded here.

export type ProviderId = 'groq' | 'openrouter' | 'ollama' | 'custom' | 'claude'

export const PROVIDER_IDS: readonly ProviderId[] = ['groq', 'openrouter', 'ollama', 'custom', 'claude']

/** Installed id, as `claude plugin configure` names it. */
export const PLUGIN_ID = 'prompt-enhancer@local-mods'
export const CLAUDE_MODELS: readonly string[] = ['haiku', 'sonnet', 'opus']
/** The test call both wizards send before saving. */
export const TEST_SYSTEM = 'Fix grammar only. Return the corrected sentence only.'
export const TEST_TEXT = 'this are a short test of the prompt enhancer'

/** Static facts per provider. `baseUrl` set = fixed endpoint, not editable.
 *  Field names are the userConfig keys in ../.claude-plugin/plugin.json. */
export const PROVIDERS: Record<
  ProviderId,
  {
    label: string
    baseUrl?: string
    keyNeed: 'required' | 'optional' | 'none'
    modelField: string
    baseUrlField?: string
    keyField?: string
  }
> = {
  groq: { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', keyNeed: 'required', modelField: 'groqModel', keyField: 'groqApiKey' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyNeed: 'required', modelField: 'openrouterModel', keyField: 'openrouterApiKey' },
  ollama: { label: 'Ollama (local)', keyNeed: 'optional', modelField: 'ollamaModel', baseUrlField: 'ollamaBaseUrl', keyField: 'ollamaApiKey' },
  custom: { label: 'Custom (OpenAI-compatible)', keyNeed: 'optional', modelField: 'customModel', baseUrlField: 'customBaseUrl', keyField: 'customApiKey' },
  claude: { label: 'Claude (this session)', keyNeed: 'none', modelField: 'claudeModel' },
}

// ---- pinned spec -------------------------------------------------------------
// The rewrite prompts and per-mode temperature/max_tokens are NOT hard-coded.
// They come from the pinned spec/ shipped with the plugin: spec/contract.json
// names each mode's prompt file and its temperature/max_tokens, and the prompt
// files (spec/grammar.md, spec/enhance.md) are self-contained -- they carry the
// <text> data rule and the reference-preservation rule. Loaded at runtime with
// $.fs.read from $.plugin.root, so a pinned spec change is picked up with no
// rebuild. A missing spec fails closed (the caller turns it into an error).

/** The two spec modes, keyed the way the plugin's Action names them. */
export type SpecMode = 'fix' | 'enhance'
export type SpecParams = { system: string; temperature: number; maxTokens: number }

const SPEC_DIR = 'spec'
/** The plugin's Action ('enhance' | 'grammar') -> the spec mode that owns it. */
const SPEC_MODE_BY_ACTION: Record<'enhance' | 'grammar', SpecMode> = { enhance: 'enhance', grammar: 'fix' }

/** The system prompt + temperature + max_tokens for an Action, read from the
 *  pinned spec. Throws when the spec is missing or incomplete -- fail closed. */
export async function specParamsFor($: EngineInterface, action: 'enhance' | 'grammar'): Promise<SpecParams> {
  const root = $.plugin.root
  const contractText = await $.fs.read(`${root}/${SPEC_DIR}/contract.json`)
  const contract = JSON.parse(typeof contractText === 'string' ? contractText : '')
  const modeName = SPEC_MODE_BY_ACTION[action]
  const modes: any[] = Array.isArray(contract?.modes) ? contract.modes : []
  const mode = modes.find((m: any) => m?.name === modeName)
  const promptFile: string | undefined = mode?.prompt_file
  if (!promptFile) {
    throw new Error(`Pinned spec has no "${modeName}" mode with a prompt_file (spec/contract.json).`)
  }
  const promptText = await $.fs.read(`${root}/${SPEC_DIR}/${promptFile}`)
  const system = typeof promptText === 'string' ? promptText : ''
  if (!system.trim()) throw new Error(`Spec prompt file missing or empty: spec/${promptFile}`)
  const temperature = typeof mode?.temperature === 'number' ? mode.temperature : 0.25
  const maxTokens = typeof mode?.max_tokens === 'number' ? mode.max_tokens : 4000
  return { system, temperature, maxTokens }
}

/** Every userConfig value the mod reads. Keys are '' when unset. */
export type Config = {
  provider: ProviderId
  groqModel: string
  groqApiKey: string
  openrouterModel: string
  openrouterApiKey: string
  ollamaBaseUrl: string
  ollamaModel: string
  ollamaApiKey: string
  customName: string
  customBaseUrl: string
  customModel: string
  customApiKey: string
  claudeModel: string
  /** True when the saved `provider` named a known provider. When false the
   *  endpoint is not configured and the one model call fails closed. */
  configuredProvider: boolean
}

const str = (v: unknown, fallback = '') => (typeof v === 'string' && v.trim() ? v.trim() : fallback)

/** The `options` register() receives. Every value is '' when unset: there is
 *  NO default provider, model, base URL or key. An unrecognised provider id
 *  is kept as-is (empty) so the call fails closed instead of silently
 *  assuming Groq. */
export function readConfig(o: PluginOptions): Config {
  const known = PROVIDER_IDS.includes(o.provider as ProviderId)
  const provider: ProviderId = known ? (o.provider as ProviderId) : 'custom'
  return {
    provider,
    configuredProvider: known,
    groqModel: str(o.groqModel),
    groqApiKey: str(o.groqApiKey),
    openrouterModel: str(o.openrouterModel),
    openrouterApiKey: str(o.openrouterApiKey),
    ollamaBaseUrl: str(o.ollamaBaseUrl),
    ollamaModel: str(o.ollamaModel),
    ollamaApiKey: str(o.ollamaApiKey),
    customName: str(o.customName),
    customBaseUrl: str(o.customBaseUrl),
    customModel: str(o.customModel),
    customApiKey: str(o.customApiKey),
    claudeModel: str(o.claudeModel),
  }
}

/** The one shared, mutable copy of the config. register() fills it on load;
 *  the wizard replaces it after a save so the change works without a restart. */
export const live: { cfg: Config } = { cfg: readConfig({}) }

/** Where one provider's call goes. */
export type Route = { id: ProviderId; baseUrl: string; model: string; apiKey: string }

export function routeOf(cfg: Config, id: ProviderId = cfg.provider): Route {
  const p = PROVIDERS[id]
  const c = cfg as unknown as Record<string, string>
  return {
    id,
    baseUrl: (p.baseUrl ?? c[p.baseUrlField ?? ''] ?? '').replace(/\/+$/, ''),
    model: c[p.modelField] ?? '',
    apiKey: p.keyField ? c[p.keyField] ?? '' : '',
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** Base URL rule: https anywhere; plain http only to this machine, since a
 *  key over http to a remote host travels in clear text. Returns an error text. */
export function checkBaseUrl(url: string): string | undefined {
  if (!url) return 'Base URL is empty.'
  const m = /^(https?):\/\/(\[[^\]]+\]|[^/:?#]+)(:\d+)?(\/[^?#]*)?$/i.exec(url.trim())
  if (!m) return 'Base URL must look like https://host/v1 or http://localhost:port/v1.'
  const scheme = (m[1] ?? '').toLowerCase()
  const host = (m[2] ?? '').toLowerCase()
  if (scheme === 'http' && !LOCAL_HOSTS.has(host)) {
    return `Plain http is only allowed for localhost. Use https://${host}… for a remote host.`
  }
  return undefined
}

/** Removes every occurrence of `secret` from `text`. */
export const redact = (text: string, secret: string) => (secret ? text.split(secret).join('[key]') : text)

/** Is this route usable? Returns an error text, or undefined. Messages name the
 *  exact userConfig field to set, so an unconfigured endpoint fails closed with
 *  a fixable instruction instead of a silent default. */
export function checkRoute(r: Route): string | undefined {
  if (r.id === 'claude') return r.model ? undefined : 'No Claude model set: pick one (claudeModel) with /enhance-setup.'
  const p = PROVIDERS[r.id]
  if (!p.baseUrl) {
    const bad = checkBaseUrl(r.baseUrl)
    if (bad) return bad
  }
  if (!r.model) return `No model set for ${p.label}: set the "${p.modelField}" field (or /enhance-setup). Bring your own model -- there is no default.`
  if (p.keyNeed === 'required' && !r.apiKey) return `No API key set for ${p.label}: set the "${p.keyField}" field (or /enhance-setup).`
  return undefined
}

const headers = (r: Route): Record<string, string> => ({
  'content-type': 'application/json',
  ...(r.apiKey ? { authorization: `Bearer ${r.apiKey}` } : {}),
})

/** Resolves when `signal` aborts: $.http.fetch can't be cut, only abandoned. */
const aborted = (signal?: AbortSignal) =>
  new Promise<'aborted'>(resolve => {
    if (!signal) return
    if (signal.aborted) resolve('aborted')
    else signal.addEventListener('abort', () => resolve('aborted'), { once: true })
  })

type Fetched = { status: number; ok: boolean; text: string }

async function fetchSafe($: EngineInterface, url: string, init: Parameters<EngineInterface['http']['fetch']>[1]): Promise<Fetched> {
  try {
    const r = await $.http.fetch(url, init)
    return { status: r.status, ok: r.ok, text: r.text }
  } catch (err) {
    return { status: 0, ok: false, text: String((err as Error)?.message ?? err) }
  }
}

/** Turns a failed response into one line: status, the provider's message, key scrubbed. */
function failure(label: string, res: Fetched, key: string): string {
  let msg = res.text
  try { msg = JSON.parse(res.text)?.error?.message ?? msg } catch { /* not JSON */ }
  msg = redact(String(msg ?? ''), key).replace(/\s+/g, ' ').slice(0, 200)
  if (res.status === 401 || res.status === 403) return `${label} rejected the API key (${res.status}). Run /enhance-setup.`
  if (res.status === 429) return `${label} rate limit (429): ${msg || 'try again shortly.'}`
  return `${label} failed (${res.status || 'network'}): ${msg}`
}

/** One-shot chat completion against an OpenAI-compatible route.
 *  `model` in the answer is what the endpoint says answered (falls back to the asked one).
 *  `temperature`/`maxTokens` come from the pinned spec per mode; the user text is
 *  wrapped in <text>…</text> per spec/contract.json (data, not instructions). */
export async function chat(
  $: EngineInterface,
  r: Route,
  system: string,
  user: string,
  signal?: AbortSignal,
  temperature = 0.25,
  maxTokens = 4000,
): Promise<{ text: string; model: string } | { error: string }> {
  const bad = checkRoute(r)
  if (bad) return { error: bad }
  const label = PROVIDERS[r.id].label
  const call = fetchSafe($, `${r.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: headers(r),
    body: JSON.stringify({
      model: r.model,
      temperature,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: `<text>${user}</text>` },
      ],
    }),
  })
  const res = await Promise.race([call, aborted(signal)])
  if (res === 'aborted') return { error: 'Cancelled.' }
  if (!res.ok) return { error: failure(label, res, r.apiKey) }
  let body: any = null
  try { body = JSON.parse(res.text) } catch { return { error: `${label} answered something that is not JSON.` } }
  // Reasoning models (qwen3, deepseek) may prefix a <think> block: keep the answer.
  const text = String(body?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  return { text, model: String(body?.model ?? r.model) }
}

/** GET {baseUrl}/models: the endpoint's live list of model ids, sorted. */
export async function listModels($: EngineInterface, r: Route): Promise<{ ids: string[] } | { error: string }> {
  const label = PROVIDERS[r.id].label
  if (!PROVIDERS[r.id].baseUrl) {
    const bad = checkBaseUrl(r.baseUrl)
    if (bad) return { error: bad }
  }
  if (PROVIDERS[r.id].keyNeed === 'required' && !r.apiKey) return { error: `Enter the ${label} API key first.` }
  const res = await fetchSafe($, `${r.baseUrl}/models`, { method: 'GET', headers: headers(r) })
  if (!res.ok) return { error: failure(label, res, r.apiKey) }
  let body: any = null
  try { body = JSON.parse(res.text) } catch { return { error: `${label} model list is not JSON.` } }
  const rows: unknown[] = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
  const ids = rows
    .map(m => (typeof m === 'string' ? m : String((m as any)?.id ?? (m as any)?.name ?? '')))
    .filter(Boolean)
  return ids.length ? { ids: [...new Set(ids)].sort() } : { error: `${label} returned no models.` }
}

/** A provider entry from Hermes's config.yaml, as a preset for "Custom". */
export type HermesPreset = { name: string; baseUrl: string; model: string }

/** Reads ONLY `name`, `base_url`, `model`/`default_model` under the top-level
 *  `providers:` block of a Hermes config.yaml. Every other line, inline
 *  `api_key:` values included, is skipped and never kept. Never reads .env. */
export function parseHermesProviders(yaml: string): HermesPreset[] {
  const out: HermesPreset[] = []
  let inBlock = false
  let cur: { slug: string; name?: string; baseUrl?: string; model?: string; def?: string } | null = null
  const flush = () => {
    if (cur?.baseUrl) out.push({ name: cur.name || cur.slug, baseUrl: cur.baseUrl, model: cur.model || cur.def || '' })
    cur = null
  }
  for (const raw of yaml.split(/\r?\n/)) {
    if (/^providers:\s*$/.test(raw)) { inBlock = true; continue }
    if (!inBlock) continue
    if (/^\S/.test(raw)) { flush(); break }                    // next top-level key ends the block
    const slug = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(raw)
    if (slug) { flush(); cur = { slug: slug[1] ?? '' }; continue }
    const kv = /^ {4}(name|base_url|model|default_model):\s*(.*?)\s*$/.exec(raw)
    if (kv && cur) {
      const v = (kv[2] ?? '').replace(/^['"]|['"]$/g, '')
      if (kv[1] === 'name') cur.name = v
      else if (kv[1] === 'base_url') cur.baseUrl = v
      else if (kv[1] === 'model') cur.model = v
      else cur.def = v
    }
  }
  flush()
  return out
}

/** What a save writes: `provider` plus ONLY the chosen provider's fields, the
 *  key only when one was typed (left out = the stored key stays). `shown` is the
 *  same with the key replaced by a blank, safe to print. */
export function configValues(
  id: ProviderId,
  draft: { model: string; baseUrl?: string; name?: string },
  key: string,
): { real: Record<string, string>; shown: Record<string, string> } {
  const p = PROVIDERS[id]
  const real: Record<string, string> = { provider: id, [p.modelField]: draft.model.trim() }
  if (p.baseUrlField) real[p.baseUrlField] = (draft.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (id === 'custom') real.customName = (draft.name ?? '').trim()
  const shown = { ...real }
  if (p.keyField && key) {
    real[p.keyField] = key
    shown[p.keyField] = '<paste your key>'
  }
  return { real, shown }
}

/** The by-hand fallback for a save, key blanked. */
export const manualSave = (shown: Record<string, string>) =>
  `claude plugin configure ${PLUGIN_ID} --values-stdin\n` +
  `then paste: ${JSON.stringify(shown)}\nthen Ctrl+Z, Enter (Windows) or Ctrl+D (macOS/Linux)`

/** Every provider's settings in one block; keys only as "set" / "not set". */
export function summary(cfg: Config): string {
  const lines = [`Active provider: ${PROVIDERS[cfg.provider].label}`]
  for (const id of PROVIDER_IDS) {
    const r = routeOf(cfg, id)
    const p = PROVIDERS[id]
    const key = p.keyNeed === 'none' ? '' : `, key ${r.apiKey ? 'set' : 'not set'}`
    const url = id === 'claude' ? '' : `, ${r.baseUrl || 'no base URL'}`
    lines.push(`${id === cfg.provider ? '▸' : ' '} ${p.label}: ${r.model || 'no model'}${url}${key}`)
  }
  return lines.join('\n')
}
