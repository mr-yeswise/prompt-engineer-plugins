/**
 * Prompt Enhancer — composer "enhance prompt" button for Hermes desktop.
 *
 * Adds an ✨ button to the composer actions area to:
 * - Enhance prompts (rewrite for clarity/structure)
 * - Fix grammar and typos (when selected via menu)
 * - Revert to original draft on second click
 * - Right-click to choose provider/model from live catalog
 *
 * Features:
 * - Preserves @file:/@folder:/etc reference tokens (chips)
 * - Per-composer state isolation (WeakMap)
 * - Retry on 429 rate limits (3s, 5s)
 * - Per-session draft API via host.composer
 * - User-customizable templates via a settings page
 *
 * Patch-free route handling (public APIs only):
 * - no picker selection  -> `llm.oneshot` + `task: 'prompt_enhancement'`, i.e. the durable
 *   `auxiliary.prompt_enhancement` route from config.yaml;
 * - picker selection     -> `plugin.prompt_enhancer.enhance_route`, which runs on that exact
 *   route inside the host and echoes it back; the echo is verified (a mismatch is an error, never
 *   a silent substitution). The selection is process-scoped memory and is cleared on relaunch.
 * - prompts, temperatures and max_tokens are never hard-coded here: they come from the pinned spec
 *   over `plugin.prompt_enhancer.spec`, the same file the Python half loads.
 *
 * Settings page: a ROUTES_AREA page at PAGE_PATH ("/prompt-enhancer"), with a
 * SIDEBAR_NAV_AREA row and a PALETTE_AREA command to reach it. Overrides are
 * persisted through ctx.storage (synchronous, plugin-scoped). There is no
 * ctx.registerSettingsPage in this SDK.
 */

import {
  COMPOSER_AREAS,
  PALETTE_AREA,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  Button,
  Codicon,
  host,
  usePluginI18n,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

// ════════════════════════════════════════════════════════════════════════════════
// 1. CONSTANTS & CONFIGURATION
// ════════════════════════════════════════════════════════════════════════════════

const ID = 'prompt-enhancer'
const MAX_INPUT_CHARS = 8000
const BTN_ATTR = 'data-prompt-enhancer-btn'

// Settings page surface: a ROUTES_AREA page at PAGE_PATH, reachable from the
// sidebar and Cmd-K palette. STORAGE_KEY is the ctx.storage key holding the
// user's template overrides.
const PAGE_PATH = '/prompt-enhancer'
const STORAGE_KEY = 'settings'

// The Python half of this plugin (plugin.yaml `name`) serves three RPC methods over the gateway
// socket: `spec` (the pinned prompts + limits), `set_route` (remember the picker's selection) and
// `enhance_route` (enhance on that exact route and echo it back). Wire name =
// `plugin.<manifest name>.<method>`; the manifest name is underscored while this desktop plugin's
// id (ID) is hyphenated — they are deliberately different ids.
const PY_PLUGIN_ID = 'prompt_enhancer'
const PY_RPC = (name) => `plugin.${PY_PLUGIN_ID}.${name}`
// The one spec version this desktop build understands. Prompt text is NEVER copied into this
// bundle: `plugin.prompt_enhancer.spec` returns it from hermes-plugin/spec/.
const SUPPORTED_SPEC_VERSION = '1.0.0'
const SPEC_TIMEOUT_MS = 15_000
const SET_ROUTE_TIMEOUT_MS = 10_000

// Catalog cache / fetch config
const CATALOG_CACHE_MS = 5000
let oneshotInFlight = false
let catalogPromise = null
let lastFetchedCatalogAt = 0
let optionsSeq = 0
let lastFetchedCatalog = null

// Retry config
const RETRY_DELAYS_MS = [3000, 5000]

// The FIXED list of models this plugin may route to. These are exact model IDs
// as configured in Hermes. A catalog entry matches when its id equals an entry
// here, or ends with '/' + an entry — so the same model reached through a
// router prefix (some routers expose provider-prefixed model ids, e.g.
// `groq/qwen/qwen3.8-27b`) matches the bare
// `qwen/qwen3.8-27b`.
//
// The PROVIDER list is NOT fixed here: it comes from the live Hermes catalog
// on every open. A provider is offered only if it serves at least one model
// from this list, so the menu can never name a route it cannot take.
const ALLOWED_PROMPT_MODELS = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-safeguard-20b',
  'allam-2-7b',
]

// True when a catalog model id is one of the fixed list. Exact match, or the
// id ends with a router prefix plus the allowed id.
function isAllowedPromptModel(modelId) {
  if (!modelId) return false
  const id = String(modelId).trim().toLowerCase()
  if (!id) return false
  return ALLOWED_PROMPT_MODELS.some((allowed) => {
    const want = String(allowed).trim().toLowerCase()
    return id === want || id.endsWith('/' + want)
  })
}

// UI styles
const GHOST_ICON_BTN =
  'size-(--composer-control-size) shrink-0 rounded-md text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'

// Slot constants (for TDD/hydration parity)
const RICH_INPUT_SLOT = 'composer-rich-input'
const COMPOSER_SURFACE_SLOT = 'composer-surface'

// ════════════════════════════════════════════════════════════════════════════════
// 2. PROMPT CONSTRAINTS
// ════════════════════════════════════════════════════════════════════════════════

// The two mode prompts (and their temperature/max_tokens) live in the pinned spec that ships
// with the plugin's Python half (`hermes-plugin/spec/`) and arrive over
// `plugin.prompt_enhancer.spec` — never as strings in this bundle. Only the client-side chip
// constraint below belongs to the desktop.

const CHIP_CONSTRAINT = `IMPORTANT: Reference markers such as @file:, @folder:, @url:, @image:, @tool:, @line:, @terminal:, @session: in the text are file/resource reference tokens. They must be preserved verbatim in the result. Their position may be reasonably adjusted, but they must never be rewritten, translated, deleted, or reformatted.`

// ════════════════════════════════════════════════════════════════════════════════
// 3. SETTINGS MANAGEMENT
// ════════════════════════════════════════════════════════════════════════════════

const DEFAULT_SETTINGS = {
  // Empty by default: the getters fall back to the pinned spec's prompt for the mode, so a spec
  // update reaches the desktop without this bundle changing.
  enhancementTemplate: '',
  grammarTemplate: '',
  customConstraints: '',
}

// ctx.storage is a SYNCHRONOUS, plugin-scoped key/value store captured in
// register(). The previous host.settings?.get?/set? calls did not exist on the
// SDK, so settings were never read or persisted. Reads fall back to defaults
// until register() runs (and under unit tests) so nothing throws.
let pluginStorage = null
let userSettings = { ...DEFAULT_SETTINGS }

function readSettings() {
  let stored = null
  try { stored = pluginStorage?.get?.(STORAGE_KEY, null) } catch { stored = null }
  return stored && typeof stored === 'object'
    ? { ...DEFAULT_SETTINGS, ...stored }
    : { ...DEFAULT_SETTINGS }
}

function loadSettings() {
  userSettings = readSettings()
  return userSettings
}

function saveSettings(patch) {
  userSettings = { ...readSettings(), ...patch }
  try { pluginStorage?.set?.(STORAGE_KEY, userSettings) } catch { /* best-effort */ }
  return userSettings
}

// Pinned spec: fetched once per gateway process from the Python half. `specCache` is also what the
// settings page shows as a template's default, so Python and desktop can never disagree on the
// prompt text or the limits.
let specCache = null
let specPromise = null

function specMode(name) {
  return specCache?.modes?.[name] ?? null
}

function resetSpecCache() {
  specCache = null
  specPromise = null
}

async function loadSpec() {
  if (specCache) return specCache
  if (specPromise) return specPromise
  const gw = host.getGateway?.()
  if (!gw) throw new Error('Hermes gateway unavailable')
  const pending = gw.request(PY_RPC('spec'), {}, SPEC_TIMEOUT_MS).then((spec) => {
    if (!spec || typeof spec !== 'object' || !spec.modes) {
      throw new Error('Prompt Enhancer backend returned no pinned spec')
    }
    if (spec.spec_version !== SUPPORTED_SPEC_VERSION) {
      throw new Error(
        `pinned spec ${spec.spec_version || '(unknown)'} is not supported by this desktop build (${SUPPORTED_SPEC_VERSION})`
      )
    }
    specCache = spec
    return spec
  })
  specPromise = pending
  try {
    return await pending
  } finally {
    if (specPromise === pending) specPromise = null
  }
}

function getEnhancementTemplate() {
  return userSettings.enhancementTemplate || specMode('enhance')?.prompt || ''
}

function getGrammarTemplate() {
  return userSettings.grammarTemplate || specMode('fix')?.prompt || ''
}

function getCustomConstraints() {
  return userSettings.customConstraints || ''
}

// ════════════════════════════════════════════════════════════════════════════════
// 4. UTILITY FUNCTIONS & LOGGING
// ════════════════════════════════════════════════════════════════════════════════

function safeLogError(value) {
  return String(value ?? '')
    .replace(/(api[_-]?key|authorization|access[_-]?token|secret)\s*[:=]\s*["']?[^"'&\s,}]+/gi, '$1=[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
}

function logRequest(event, details = {}) {
  const record = {
    timestamp: new Date().toISOString(),
    event,
    provider: details.provider ?? '',
    model: details.model ?? '',
    instructionType: details.instructionType ?? '',
    promptChars: details.promptChars ?? 0,
    latencyMs: details.latencyMs ?? 0,
    outcome: details.outcome ?? 'ok',
    errorMessage: safeLogError(details.errorMessage ?? '')
  }
  for (const [key, value] of Object.entries(details)) {
    if (!(key in record)) record[key] = value
  }
  const line = `[prompt-enhancer] ${JSON.stringify(record)}`
  try { host.logs(line) } catch { /* console remains a reliable renderer-side trace */ }
  console.log(line)
  return record
}

// Text helpers
function stripWrappingQuotes(text) {
  return String(text).trim().replace(/^["'“”‘’「」『』]|["'“”‘’「」『』]$/g, '')
}

function looksTruncated(text) {
  return [':', '：', ',', '，'].includes(String(text).slice(-1))
}

function resolveSessionId(btnEl, getActiveSessionId) {
  const anchor = btnEl && btnEl.closest ? btnEl.closest('[data-session-anchor]')?.getAttribute('data-session-anchor') ?? '' : ''
  const m = anchor.match(/^session-tile:(.+)$/)
  if (m && m[1]) return m[1]
  return getActiveSessionId() || null
}

// ════════════════════════════════════════════════════════════════════════════════
// 5. I18N
// ════════════════════════════════════════════════════════════════════════════════

const LOCALES = {
  en: {
    tip: { idle: 'Enhance prompt (right-click to choose model)', enhancing: 'Enhancing…', retrying: 'Rate limited — retrying…', revert: 'Revert to original' },
    notify: {
      noEditor: 'Composer not found',
      notEditable: 'Composer is not editable right now',
      chipBail: 'Draft contains references/path tags — enhance not supported yet',
      tooLong: (n, max) => `Draft too long (${n} > ${max} chars) — enhance not supported`,
      noSession: 'Cannot resolve the owning session — enhance not supported',
      draftChanged: 'Draft changed — enhancement not applied',
      revertStale: 'Draft changed — revert mode exited',
      truncated: 'Result may be truncated — click the button to revert',
      emptyDraft: 'Composer is empty — nothing to enhance',
      empty: 'Enhancement came back empty',
      'spec-unavailable': 'Prompt Enhancer backend is not loaded — enable the plugin in Hermes and try again.',
      'models-refreshed': (n) => `Models refreshed (${n} available).`,
      'provider-set': (provider, model) => `Provider set to ${provider} (model ${model}).`,
      'provider-no-models': (provider) => `No available models for ${provider}.`,
      failed: (m) => `Enhance failed: ${m}`
    },
    menu: {
      header: 'Enhance with',
      enhance: 'Enhance',
      grammar: 'Fix grammar and typos',
      refreshModels: 'Refresh models',
      changeProvider: 'Change provider',
      loading: 'Loading models…',
      error: (m) => `Model list unavailable: ${m}`,
      none: 'No providers configured'
    },
    route: (provider, model) => `Enhance route → ${provider} / ${model}`
  },
}

let ti18nStatic = null // captured at register; null before → raw-key fallback

function tNotify(kind, key, ...args) {
  const msg = ti18nStatic ? ti18nStatic(key, ...args) : null
  // Without an i18n table (before register(), or in the unit harness) keep the detail arguments
  // instead of swallowing them behind the raw key.
  const fallback = args.length
    ? `[prompt-enhancer] ${key}: ${args.join(' ')}`
    : `[prompt-enhancer] ${key}`
  host.notify({ kind, message: msg ?? fallback })
}

// ════════════════════════════════════════════════════════════════════════════════
// 6. STATE & UTILITIES
// ════════════════════════════════════════════════════════════════════════════════

// Per-composer state isolation
const stateByEditor = new WeakMap() // editor → { phase, backup, lastApplied, seq }

function editorState(editor) {
  let s = stateByEditor.get(editor)
  if (!s) {
    s = { phase: 'idle', backup: '', lastApplied: '', seq: 0 }
    stateByEditor.set(editor, s)
  }
  return s
}

// Route state: the picker's selection. It is process-scoped memory on the Python side (cleared on
// relaunch) and it is NOT the durable route — `auxiliary.prompt_enhancement` in config.yaml is,
// and the `llm.oneshot` + `task` path always uses it. A selection only changes which door the
// enhance call takes (see runEnhance).
const routeState = { provider: null, model: null, changedProvider: null }

function explicitRoute() {
  return routeState.provider && routeState.model
    ? { provider: routeState.provider, model: routeState.model }
    : null
}

function hasExplicitRoute() {
  return Boolean(explicitRoute())
}

// A route echo matches when the ids are equal or one is the other's router prefix
// (`groq` ↔ `groq/qwen/...`), so a router suffix never reads as a substitution.
function sameRoutePart(echoed, requested) {
  const a = String(echoed ?? '').toLowerCase()
  const b = String(requested ?? '').toLowerCase()
  if (!a || !b) return false
  return a === b || a.endsWith('/' + b) || b.endsWith('/' + a)
}

function routeEchoMatches(requested, response) {
  const echo = response?.echo ?? { provider: response?.provider, model: response?.model }
  if (!echo?.provider || !echo?.model) return false
  return sameRoutePart(echo.provider, requested.provider) && sameRoutePart(echo.model, requested.model)
}

// The guarantee the core patch used to give: never accept a silently substituted route.
function assertRouteEcho(requested, response) {
  if (routeEchoMatches(requested, response)) return
  const got = response?.echo
    ? `${response.echo.provider}/${response.echo.model}`
    : `${response?.provider ?? '?'}/${response?.model ?? '?'}`
  throw new Error(`route mismatch: asked ${requested.provider}/${requested.model}, backend used ${got}`)
}

// Best-effort: remember the selection in the Python half so a later route-less call can use it.
// The enhance call always sends the route explicitly, so a failure here is not a silent fallback.
function rememberRoute(provider, model) {
  const gw = host.getGateway?.()
  if (!gw || !provider || !model) return
  try {
    Promise.resolve(gw.request(PY_RPC('set_route'), { provider, model }, SET_ROUTE_TIMEOUT_MS)).catch(() => {})
  } catch { /* the desktop keeps working; the durable route is config.yaml */ }
}

function pickRoute(provider, model) {
  routeState.provider = provider
  routeState.model = model
  if (provider && model) {
    tNotify('info', 'route', provider, model)
    rememberRoute(provider, model)
  }
}

function pickProvider(provider, model) {
  routeState.provider = provider
  routeState.model = model
  routeState.changedProvider = provider
  if (provider && model) rememberRoute(provider, model)
}

function isRateLimited(err) {
  return /429|rate.?limit/i.test(`${err?.message ?? ''} ${err?.name ?? ''} ${String(err)}`)
}

function sdkComposer() {
  const c = host.composer
  return c && typeof c.getDraft === 'function' && typeof c.setDraft === 'function' ? c : null
}

function resolveEditor(btnEl) {
  const root = btnEl?.closest?.(`[data-slot="${COMPOSER_SURFACE_SLOT}"]`)
  return root?.querySelector(`[data-slot="${RICH_INPUT_SLOT}"]`) ?? null
}

// ════════════════════════════════════════════════════════════════════════════════
// 7. CATALOG MANAGEMENT
// ════════════════════════════════════════════════════════════════════════════════

async function fetchModelOptions(event = 'catalog.fetch', details = {}, force = false) {
  const startedAt = Date.now()
  const logOutcome = (outcome, errorMessage = '', extra = {}) => logRequest(event, {
    provider: details.provider ?? '', model: details.model ?? '', instructionType: '',
    promptChars: 0, latencyMs: Math.max(0, Date.now() - startedAt), outcome,
    errorMessage, ...extra
  })
  const fresh = lastFetchedCatalog !== null && Date.now() - lastFetchedCatalogAt < CATALOG_CACHE_MS
  if (fresh && !force) {
    logOutcome('ok', '', { cache: 'hit' })
    return lastFetchedCatalog
  }
  if (catalogPromise) {
    try {
      const data = await catalogPromise
      logOutcome('ok', '', { cache: 'shared' })
      return data
    } catch (e) {
      logOutcome('error', e?.message ?? String(e), { cache: 'shared' })
      throw e
    }
  }
  const gw = host.getGateway()
  if (!gw) {
    const error = new Error('Hermes gateway unavailable')
    logOutcome('error', error.message)
    throw error
  }
  const seq = ++optionsSeq
  const timeoutMs = 8000
  const pending = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`model.options did not answer within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
    gw.request('model.options', { include_unconfigured: true }).then(
      (v) => { clearTimeout(t); resolve(v) },
      (e) => { clearTimeout(t); reject(e) }
    )
  })
  catalogPromise = pending
  try {
    const data = await pending
    if (seq === optionsSeq) {
      lastFetchedCatalog = data
      lastFetchedCatalogAt = Date.now()
    }
    logOutcome('ok', '', { cache: 'miss' })
    return data
  } catch (e) {
    logOutcome('error', e?.message ?? String(e))
    throw e
  } finally {
    if (catalogPromise === pending) catalogPromise = null
  }
}

// Normalize the gateway's `model.options` inventory into the provider rows the
// route menus may show. The provider list comes from the LIVE Hermes catalog;
// each provider keeps only the models that are in the FIXED list above. A
// provider that serves none of them is dropped entirely.
function filterPromptProviders(catalogRows) {
  const rows = Array.isArray(catalogRows) ? catalogRows : catalogRows?.providers || catalogRows?.rows || []
  const providers = []
  for (const p of rows) {
    if (!p || !p.slug) continue
    const models = (p.models || []).map((m) => (typeof m === 'string' ? m : (m?.id || m?.name || ''))).filter(Boolean)
      .filter((m) => isAllowedPromptModel(m))
    if (!models.length) continue
    providers.push({ label: p.label || p.name || p.slug, slug: p.slug, models })
  }
  return providers
}

// ════════════════════════════════════════════════════════════════════════════════
// 8. CORE LOGIC - ENHANCE/REVERT
// ════════════════════════════════════════════════════════════════════════════════

async function runEnhance(btnEl, onPhase, onRetry, action = 'enhance') {
  const c = sdkComposer()
  if (!c) return tNotify('error', 'notify.failed', 'requires Hermes ≥ 0.21.5 (composer draft API)')
  const editor = resolveEditor(btnEl)
  if (!editor) return tNotify('error', 'notify.noEditor')
  if (!editor.isContentEditable) return tNotify('error', 'notify.notEditable')
  const st = editorState(editor)
  if (st.phase === 'enhancing') return

  const CHIP_REF_RE = /@(file|folder|url|image|tool|line|terminal|session):/
  const sessionId = resolveSessionId(btnEl, () => host.state.activeSessionId.get())
  const draftText = await c.getDraft(sessionId)
  const text = draftText ?? ''
  const hasChips = CHIP_REF_RE.test(text)
  if (!text.trim()) {
    tNotify('info', 'notify.emptyDraft')
    return
  }
  if (text.length > MAX_INPUT_CHARS) return tNotify('error', 'notify.tooLong', text.length, MAX_INPUT_CHARS)

  const snapshot = text
  if (oneshotInFlight) return

  const gw = host.getGateway()
  if (!gw) return tNotify('error', 'notify.failed', 'Hermes gateway unavailable')

  // The pinned spec supplies the prompt text, the per-mode temperature and max_tokens. Both halves
  // read the same file, so there is nothing to keep in sync by hand.
  let spec
  try {
    spec = await loadSpec()
  } catch (err) {
    const errorMessage = safeLogError(err?.message ?? String(err))
    logRequest('spec.load.failure', {
      instructionType: action, promptChars: text.length, latencyMs: 0, outcome: 'error', errorMessage
    })
    return tNotify('error', 'notify.failed', errorMessage)
  }
  const modeName = action === 'grammar' ? 'fix' : 'enhance'
  const modeSpec = spec.modes[modeName]
  if (!modeSpec?.prompt) return tNotify('error', 'notify.failed', `pinned spec has no ${modeName} prompt`)
  const basePrompt = (action === 'grammar' ? userSettings.grammarTemplate : userSettings.enhancementTemplate)
    || modeSpec.prompt
  const instructions = action === 'grammar'
    ? basePrompt
    : `${basePrompt}${hasChips ? `\n\n${CHIP_CONSTRAINT}` : ''}${getCustomConstraints() ? `\n\n${getCustomConstraints()}` : ''}`
  const route = explicitRoute()
  const provider = route?.provider ?? ''
  const model = route?.model ?? ''
  const inputPrefix = spec.user_wrapper?.prefix ?? ''
  const inputSuffix = spec.user_wrapper?.suffix ?? ''

  // Two doors, one plugin: an explicit picker selection goes through the plugin's own RPC so the
  // exact route can be echoed back and verified; otherwise `llm.oneshot` + `task` uses the durable
  // `auxiliary.prompt_enhancement` route from config.yaml, exactly as before the patch existed.
  const callOnce = () => {
    if (route) {
      return gw.request(PY_RPC('enhance_route'), {
        mode: modeName, input: text, provider: route.provider, model: route.model
      }, 180_000).then((response) => {
        assertRouteEcho(route, response)
        if (response.spec_version !== spec.spec_version) {
          throw new Error(
            `backend answered with spec ${response.spec_version || '(unknown)'}, expected ${spec.spec_version}`
          )
        }
        return response
      })
    }
    return gw.request('llm.oneshot', {
      instructions,
      input: `${inputPrefix}${text}${inputSuffix}`,
      max_tokens: modeSpec.max_tokens,
      temperature: modeSpec.temperature,
      task: 'prompt_enhancement'
    }, 180_000)
  }

  const seq = ++st.seq
  st.phase = 'enhancing'
  onPhase('enhancing')
  oneshotInFlight = true
  const requestStartedAt = Date.now()
  try {
    let res = null
    for (let attempt = 0; ; attempt++) {
      const attemptStartedAt = Date.now()
      try {
        res = await callOnce()
        logRequest('enhance.attempt', {
          provider, model, instructionType: action, promptChars: text.length,
          latencyMs: Math.max(0, Date.now() - attemptStartedAt), outcome: 'ok', attempt: attempt + 1,
          routeMode: route ? 'rpc' : 'task'
        })
        break
      } catch (e) {
        const errorMessage = safeLogError(e?.message ?? String(e))
        logRequest('enhance.attempt', {
          provider, model, instructionType: action, promptChars: text.length,
          latencyMs: Math.max(0, Date.now() - attemptStartedAt), outcome: 'error',
          errorMessage, attempt: attempt + 1, routeMode: route ? 'rpc' : 'task'
        })
        if (attempt < RETRY_DELAYS_MS.length && isRateLimited(e)) {
          const retryAfterMs = RETRY_DELAYS_MS[attempt]
          logRequest('enhance.retry', {
            provider, model, instructionType: action, promptChars: text.length,
            latencyMs: Math.max(0, Date.now() - attemptStartedAt), outcome: 'error',
            errorMessage, attempt: attempt + 1, retryAfterMs,
            note: 'retrying the same provider/model; no route substitution'
          })
          onRetry(attempt + 1)
          await new Promise((r) => setTimeout(r, retryAfterMs))
          continue
        }
        throw e
      }
    }
    if (seq !== st.seq) return
    const rawResult = String(res?.text ?? '')
    const cleaned = action === 'grammar' ? rawResult : stripWrappingQuotes(rawResult)
    if (!cleaned.trim()) throw new Error('empty')
    const live = await c.getDraft(sessionId)
    if (live !== snapshot) {
      tNotify('info', 'notify.draftChanged')
      st.phase = 'idle'
      onPhase('idle')
      return
    }
    st.backup = snapshot
    st.lastApplied = cleaned
    let applied = false
    try { applied = await c.setDraft(sessionId, cleaned) } catch { applied = false }
    if (!applied) {
      tNotify('info', 'notify.draftChanged')
      st.phase = 'idle'
      onPhase('idle')
      return
    }
    const painted = await c.getDraft(sessionId)
    if (typeof painted === 'string') st.lastApplied = painted
    st.phase = 'enhanced'
    onPhase('enhanced')
    if (looksTruncated(cleaned)) {
      tNotify('info', 'notify.truncated')
    }
  } catch (err) {
    if (seq !== st.seq) return
    const errorMessage = safeLogError(err?.message ?? String(err))
    logRequest('enhance.failure', {
      provider, model, instructionType: action, promptChars: text.length,
      latencyMs: Math.max(0, Date.now() - requestStartedAt), outcome: 'error', errorMessage
    })
    console.error('[prompt-enhancer] enhance failed:', errorMessage)
    tNotify('error', 'notify.failed', errorMessage)
    st.phase = 'idle'
    onPhase('idle')
  } finally {
    oneshotInFlight = false
  }
}

async function revert(btnEl, onPhase) {
  const c = sdkComposer()
  if (!c) return
  const editor = resolveEditor(btnEl)
  if (!editor) return
  const st = editorState(editor)
  const sessionId = resolveSessionId(btnEl, () => host.state.activeSessionId.get())
  const live = await c.getDraft(sessionId)
  if (live !== st.lastApplied) {
    tNotify('info', 'notify.revertStale')
    st.phase = 'idle'
    onPhase('idle')
    return
  }
  let applied = false
  try { applied = await c.setDraft(sessionId, st.backup) } catch { applied = false }
  if (!applied) tNotify('info', 'notify.revertStale')
  st.phase = 'idle'
  onPhase('idle')
}

// ════════════════════════════════════════════════════════════════════════════════
// 9. UI COMPONENTS - STYLES & SPINNER
// ════════════════════════════════════════════════════════════════════════════════

function Spinner() {
  return jsx('span', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      width: '16px', height: '16px',
      animation: 'pe-spin 1s linear infinite'
    },
    children: jsx('svg', {
      width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
      children: jsx('circle', {
        cx: 8, cy: 8, r: 6, stroke: 'currentColor', strokeWidth: 2,
        strokeLinecap: 'round', strokeDasharray: '28 10'
      })
    })
  })
}

function injectSpinnerStyle() {
  if (document.getElementById('prompt-enhancer-styles')) return
  const el = document.createElement('style')
  el.id = 'prompt-enhancer-styles'
  el.textContent = '@keyframes pe-spin{to{transform:rotate(360deg)}}'
  document.head.appendChild(el)
}

function removeSpinnerStyle() {
  document.getElementById('prompt-enhancer-styles')?.remove()
}

// ════════════════════════════════════════════════════════════════════════════════
// 10. UI COMPONENTS - ROUTE MENU
// ════════════════════════════════════════════════════════════════════════════════

function RouteMenuContent({ onPick, onChangeProvider, onEnhance, onGrammar }) {
  const t = usePluginI18n(ID)
  const [state, setState] = useState({ status: 'loading', providers: [], error: '' })
  const [focusedProvider, setFocusedProvider] = useState(routeState.changedProvider)
  const [, setRouteRevision] = useState(0)
  const mountedRef = useRef(true)
  const current = { provider: routeState.provider, model: routeState.model }
  const displayProviders = state.status === 'ready'
    ? (focusedProvider
        ? state.providers.filter((provider) => provider.slug === focusedProvider)
        : state.providers)
    : []

  useLayoutEffect(() => {
    let alive = true
    mountedRef.current = true
    fetchModelOptions('catalog.menu_open')
      .then((data) => {
        if (!alive) return
        setState({ status: 'ready', providers: filterPromptProviders(data), error: '' })
      })
      .catch((e) => {
        if (!alive) return
        setState({ status: 'error', providers: [], error: e?.message ?? String(e) })
      })
    return () => { alive = false; mountedRef.current = false }
  }, [])

  const refreshModels = (event) => {
    event.preventDefault()
    if (state.status === 'loading') return
    setState((prev) => ({ status: 'loading', providers: prev.providers, error: '' }))
    fetchModelOptions('catalog.refresh', {}, true)
      .then((data) => {
        if (!mountedRef.current) return
        const providers = filterPromptProviders(data)
        setState({ status: 'ready', providers, error: '' })
        const visibleProviders = focusedProvider
          ? providers.filter((provider) => provider.slug === focusedProvider)
          : filterPromptProviders(providers)
        const count = visibleProviders.reduce((total, provider) => total + provider.models.length, 0)
        tNotify('success', 'notify.models-refreshed', count)
      })
      .catch((e) => {
        if (!mountedRef.current) return
        setState({ status: 'error', providers: [], error: e?.message ?? String(e) })
      })
  }

  const check = (on) => (on ? ' ✓' : '')
  const itemCls = 'w-full text-left truncate'
  const routeItems = state.status === 'ready'
    ? displayProviders.flatMap((p, pi) => {
        const header = jsx('div', {
          key: `p${pi}-header`,
          className: 'px-3 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-(--ui-text-tertiary)',
          children: p.label
        })
        return [
          header,
          ...p.models.slice(0, 40).map((m) => {
            const isCur = current.provider === p.slug && current.model === m
            return jsx(ContextMenuItem, {
              key: `p${pi}-${m}`,
              className: itemCls,
              onClick: () => onPick(p.slug, m),
              children: m + check(isCur)
            })
          })
        ]
      })
    : []
  const providerItems = state.status === 'ready'
    ? state.providers.map((p) => jsx(ContextMenuItem, {
        key: `change-provider-${p.slug}`,
        className: itemCls,
        onSelect: (event) => {
          event.preventDefault()
          const model = p.models[0]
          if (!model) {
            logRequest('provider.change', {
              provider: p.slug, model: '', instructionType: '', promptChars: 0,
              latencyMs: 0, outcome: 'error', errorMessage: 'provider has no available models'
            })
            tNotify('info', 'notify.provider-no-models', p.label)
            return
          }
          onChangeProvider(p.slug, model, p.label)
          setFocusedProvider(p.slug)
          setRouteRevision((revision) => revision + 1)
          setState((prev) => ({ status: 'loading', providers: prev.providers, error: '' }))
          fetchModelOptions('catalog.change_provider', { provider: p.slug, model })
            .then((data) => {
              if (!mountedRef.current) return
              const providers = filterPromptProviders(data)
              setState({ status: 'ready', providers, error: '' })
              const refreshedProvider = providers.find((provider) => provider.slug === p.slug)
              if (!refreshedProvider?.models.length) {
                routeState.model = null
                setRouteRevision((revision) => revision + 1)
                tNotify('info', 'notify.provider-no-models', p.label)
                logRequest('provider.change', {
                  provider: p.slug, model, instructionType: '', promptChars: 0,
                  latencyMs: 0, outcome: 'error', errorMessage: 'provider disappeared from refreshed catalog'
                })
                return
              }
              if (!refreshedProvider.models.includes(routeState.model)) {
                routeState.model = refreshedProvider.models[0]
              }
              setRouteRevision((revision) => revision + 1)
              tNotify('success', 'notify.provider-set', p.label, routeState.model)
              logRequest('provider.change', {
                provider: p.slug, model: routeState.model, instructionType: '', promptChars: 0,
                latencyMs: 0, outcome: 'ok'
              })
            })
            .catch((e) => {
              if (!mountedRef.current) return
              const errorMessage = safeLogError(e?.message ?? String(e))
              logRequest('provider.change', {
                provider: p.slug, model, instructionType: '', promptChars: 0,
                latencyMs: 0, outcome: 'error', errorMessage
              })
              setState({ status: 'error', providers: [], error: errorMessage })
            })
        },
        children: `${p.label}${current.provider === p.slug ? ` — ${current.model} ✓` : ''}`
      }))
    : []

  const statusMessage = state.status === 'ready' && state.providers.length === 0
    ? jsx('div', { key: 'none', className: 'px-3 pb-2 text-[13px] text-(--ui-text-tertiary)', children: t('menu.none') })
    : state.status === 'error'
      ? jsx('div', { key: 'err', className: 'px-3 pb-2 text-[13px] text-(--ui-text-error)', children: t('menu.error', state.error) })
      : state.status !== 'ready'
        ? jsx('div', { key: 'ld', className: 'px-3 pb-2 text-[13px] text-(--ui-text-tertiary)', children: t('menu.loading') })
        : null

  return jsx(ContextMenuContent, {
    sideOffset: 6,
    className: 'w-72 p-0',
    children: [
      jsx(ContextMenuItem, { key: 'enhance-action', className: itemCls, onClick: onEnhance, children: t('menu.enhance') }),
      jsx(ContextMenuItem, { key: 'grammar-action', className: itemCls, onClick: onGrammar, children: t('menu.grammar') }),
      jsx(ContextMenuSeparator, { key: 'actions-separator' }),
      jsx('div', { key: 'hdr', className: 'px-3 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-(--ui-text-tertiary)', children: t('menu.header') }),
      statusMessage,
      ...routeItems,
      jsx(ContextMenuItem, { key: 'refresh-models', className: itemCls, disabled: state.status === 'loading', onSelect: refreshModels, children: t('menu.refreshModels') }),
      jsx(ContextMenuSeparator, { key: 'provider-separator' }),
      jsx('div', { key: 'provider-header', className: 'px-3 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-(--ui-text-tertiary)', children: t('menu.changeProvider') }),
      ...providerItems
    ]
  })
}

// ════════════════════════════════════════════════════════════════════════════════
// 11. UI COMPONENTS - MAIN BUTTON
// ════════════════════════════════════════════════════════════════════════════════

function EnhanceButton() {
  const t = usePluginI18n(ID)
  const btnRef = useRef(null)
  const [phase, setPhase] = useState('idle')
  const [retrying, setRetrying] = useState(false)
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const syncPhase = useCallback((p) => {
    const editor = resolveEditor(btnRef.current)
    if (editor) editorState(editor).phase = p
    if (p !== 'enhancing') setRetrying(false)
    setPhase(p)
  }, [])
  const syncRetry = useCallback(() => setRetrying(true), [])
  const runMenuEnhance = useCallback(() => void runEnhance(btnRef.current, syncPhase, syncRetry, 'enhance'), [syncPhase, syncRetry])
  const runMenuGrammar = useCallback(() => void runEnhance(btnRef.current, syncPhase, syncRetry, 'grammar'), [syncPhase, syncRetry])

  useLayoutEffect(() => {
    if (phase !== 'enhanced') return
    const btn = btnRef.current
    const editor = resolveEditor(btn)
    if (!editor) return
    const st = editorState(editor)
    const mo = new MutationObserver(() => {
      if (st.phase !== 'enhanced') return
      const c = sdkComposer()
      if (!c) return
      void c.getDraft(resolveSessionId(btn, () => host.state.activeSessionId.get())).then((live) => {
        if (st.phase !== 'enhanced') return
        if (live !== null && live !== st.lastApplied) {
          st.phase = 'idle'
          st.backup = ''
          st.lastApplied = ''
          setPhase('idle')
        }
      }).catch(() => {})
    })
    mo.observe(editor, { childList: true, characterData: true, subtree: true })
    return () => mo.disconnect()
  }, [phase])

  const onClick = () => {
    const editor = resolveEditor(btnRef.current)
    const st = editor ? editorState(editor) : null
    const current = st?.phase ?? phaseRef.current
    if (current === 'enhanced') void revert(btnRef.current, syncPhase)
    else if (current === 'enhancing') {
      if (st) st.seq++
      syncPhase('idle')
    } else runEnhance(btnRef.current, syncPhase, syncRetry)
  }

  const tip = phase === 'enhancing'
    ? (retrying ? t('tip.retrying') : t('tip.enhancing'))
    : phase === 'enhanced' ? t('tip.revert')
    : t('tip.idle')

  return jsx(ContextMenu, {
    children: [
      jsx(ContextMenuTrigger, {
        asChild: true,
        children: jsx(Button, {
          'aria-label': tip,
          [BTN_ATTR]: '',
          className: GHOST_ICON_BTN,
          disabled: false,
          onClick,
          ref: btnRef,
          size: 'icon',
          type: 'button',
          variant: 'ghost',
          children: phase === 'enhancing'
            ? jsx(Spinner, {})
            : jsx(Codicon, {
                name: phase === 'enhanced' ? 'discard' : 'sparkle',
                size: '0.875rem'
              })
        })
      }),
      jsx(RouteMenuContent, {
        onPick: pickRoute,
        onChangeProvider: pickProvider,
        onEnhance: runMenuEnhance,
        onGrammar: runMenuGrammar
      })
    ]
  })
}

// ════════════════════════════════════════════════════════════════════════════════
// 12. UI COMPONENTS - SETTINGS PAGE
// ════════════════════════════════════════════════════════════════════════════════

function SettingsPage() {
  // ctx.storage is synchronous and hydrated in register(), so the page can seed
  // its state straight from the getters ? no async settle / effect needed.
  const [enhancementTemplate, setEnhancementTemplate] = useState(() => getEnhancementTemplate())
  const [grammarTemplate, setGrammarTemplate] = useState(() => getGrammarTemplate())
  const [customConstraints, setCustomConstraints] = useState(() => getCustomConstraints())
  const [selectedProvider, setSelectedProvider] = useState(() => routeState.provider || '')
  const [selectedModel, setSelectedModel] = useState(() => routeState.model || '')
  const [catalogState, setCatalogState] = useState({ status: 'loading', providers: [], error: '' })
  const [status, setStatus] = useState('') // '' | 'saved' | 'Error: ?'

  // Templates default to the pinned spec, which arrives asynchronously: fill an untouched textarea
  // once it does, never overwrite what the user already typed.
  useEffect(() => {
    let alive = true
    loadSpec()
      .then(() => {
        if (!alive) return
        setEnhancementTemplate((prev) => prev || getEnhancementTemplate())
        setGrammarTemplate((prev) => prev || getGrammarTemplate())
      })
      .catch(() => { /* the templates stay empty until the backend answers */ })
    return () => { alive = false }
  }, [])

  const loadCatalog = useCallback((force = false) => {
    setCatalogState((prev) => ({ status: 'loading', providers: prev.providers, error: '' }))
    fetchModelOptions('settings.catalog', {}, force)
      .then((data) => {
        const providers = filterPromptProviders(data)
        setCatalogState({ status: 'ready', providers, error: '' })
      })
      .catch((e) => {
        setCatalogState({ status: 'error', providers: [], error: e?.message ?? String(e) })
      })
  }, [])

  useEffect(() => {
    loadCatalog(false)
  }, [loadCatalog])

  const activeProviderObj = catalogState.providers.find((p) => p.slug === selectedProvider) || catalogState.providers[0] || null
  const activeModels = activeProviderObj?.models || []

  const handleProviderChange = (slug) => {
    setSelectedProvider(slug)
    const prov = catalogState.providers.find((p) => p.slug === slug)
    const nextModel = prov?.models?.[0] || ''
    setSelectedModel(nextModel)
    routeState.provider = slug || null
    routeState.model = nextModel || null
    if (slug && nextModel) rememberRoute(slug, nextModel)
  }

  const handleModelChange = (modelId) => {
    setSelectedModel(modelId)
    routeState.provider = selectedProvider || null
    routeState.model = modelId || null
    if (selectedProvider && modelId) rememberRoute(selectedProvider, modelId)
  }

  const handleSave = () => {
    try {
      routeState.provider = selectedProvider || null
      routeState.model = selectedModel || null
      if (selectedProvider && selectedModel) rememberRoute(selectedProvider, selectedModel)
      saveSettings({ enhancementTemplate, grammarTemplate, customConstraints })
      setStatus('saved')
      setTimeout(() => setStatus(''), 2000)
    } catch (e) {
      setStatus(`Error: ${e?.message ?? String(e)}`)
    }
  }

  const handleReset = () => {
    const enhanceDefault = specMode('enhance')?.prompt || ''
    const grammarDefault = specMode('fix')?.prompt || ''
    setEnhancementTemplate(enhanceDefault)
    setGrammarTemplate(grammarDefault)
    setCustomConstraints('')
    setSelectedProvider('')
    setSelectedModel('')
    routeState.provider = null
    routeState.model = null
    // Persist the OVERRIDES as empty so the getters fall back to the pinned spec again.
    saveSettings({ enhancementTemplate: '', grammarTemplate: '', customConstraints: '' })
    setStatus('saved')
    setTimeout(() => setStatus(''), 2000)
  }

  const fieldCls = 'w-full rounded-md border border-border bg-background px-3 py-2 text-xs font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-ring'

  return jsx('div', {
    className: 'h-full overflow-y-auto p-6 text-foreground',
    children: jsxs('div', {
      className: 'mx-auto flex max-w-3xl flex-col gap-5',
      children: [
        jsxs('div', {
          children: [
            jsx('h2', { className: 'text-lg font-semibold text-foreground', children: 'Prompt Enhancer ? Settings' }),
            jsx('p', {
              className: 'mt-1 text-xs text-muted-foreground',
              children: 'Configure the enhancement model/provider and customize the system templates. Changes apply immediately.'
            })
          ]
        }),
        status ? jsx('div', {
          className: status === 'saved'
            ? 'rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300'
            : 'rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300',
          children: status === 'saved' ? 'Settings saved' : status
        }) : null,
        jsxs('div', {
          className: 'rounded-lg border border-border bg-card p-4',
          children: [
            jsxs('div', {
              className: 'flex items-center justify-between gap-2',
              children: [
                jsxs('div', {
                  children: [
                    jsx('h3', { className: 'text-sm font-medium text-foreground', children: 'Model & Provider' }),
                    jsx('p', {
                      className: 'text-xs text-muted-foreground',
                      children: 'Pick a route to pin it for this session. Nothing selected means the durable auxiliary.prompt_enhancement route in Hermes config.yaml is used.'
                    })
                  ]
                }),
                jsx(Button, {
                  type: 'button',
                  variant: 'outline',
                  size: 'sm',
                  onClick: () => loadCatalog(true),
                  disabled: catalogState.status === 'loading',
                  children: catalogState.status === 'loading' ? 'Refreshing?' : 'Refresh Models'
                })
              ]
            }),
            catalogState.error ? jsx('p', {
              className: 'mt-2 text-xs text-red-400',
              children: catalogState.error
            }) : null,
            jsxs('div', {
              className: 'mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2',
              children: [
                jsxs('label', {
                  className: 'flex flex-col gap-1 text-xs text-muted-foreground',
                  children: [
                    jsx('span', { children: 'Provider' }),
                    jsx('select', {
                      className: fieldCls,
                      value: selectedProvider,
                      onChange: (e) => handleProviderChange(e.target.value),
                      children: [
                        jsx('option', { value: '', children: 'Default (config.yaml)' }, '__default__'),
                        ...(catalogState.providers.length > 0
                          ? catalogState.providers.map((p) => jsx('option', { value: p.slug, children: `${p.label} (${p.slug})` }, p.slug))
                          : (selectedProvider ? [jsx('option', { value: selectedProvider, children: selectedProvider }, selectedProvider)] : []))
                      ]
                    })
                  ]
                }),
                jsxs('label', {
                  className: 'flex flex-col gap-1 text-xs text-muted-foreground',
                  children: [
                    jsx('span', { children: 'Model' }),
                    jsx('select', {
                      className: fieldCls,
                      value: selectedModel,
                      onChange: (e) => handleModelChange(e.target.value),
                      children: [
                        jsx('option', { value: '', children: 'Default (config.yaml)' }, '__default__'),
                        ...(activeModels.length > 0
                          ? activeModels.map((m) => jsx('option', { value: m, children: m }, m))
                          : (selectedModel ? [jsx('option', { value: selectedModel, children: selectedModel }, selectedModel)] : []))
                      ]
                    })
                  ]
                })
              ]
            })
          ]
        }),
        jsxs('div', {
          className: 'flex flex-col gap-1.5',
          children: [
            jsx('h3', { className: 'text-sm font-medium text-foreground', children: 'Enhancement Template' }),
            jsx('p', { className: 'text-xs text-muted-foreground', children: 'Applied during prompt enhancement (rewrite mode).' }),
            jsx('textarea', {
              className: `${fieldCls} h-44 resize-y`,
              value: enhancementTemplate,
              onChange: (e) => setEnhancementTemplate(e.target.value)
            })
          ]
        }),
        jsxs('div', {
          className: 'flex flex-col gap-1.5',
          children: [
            jsx('h3', { className: 'text-sm font-medium text-foreground', children: 'Grammar / Typos Template' }),
            jsx('p', { className: 'text-xs text-muted-foreground', children: 'Applied during grammar/typos-only fixes. Never receives the enhancement template.' }),
            jsx('textarea', {
              className: `${fieldCls} h-44 resize-y`,
              value: grammarTemplate,
              onChange: (e) => setGrammarTemplate(e.target.value)
            })
          ]
        }),
        jsxs('div', {
          className: 'flex flex-col gap-1.5',
          children: [
            jsx('h3', { className: 'text-sm font-medium text-foreground', children: 'Additional Constraints' }),
            jsx('p', { className: 'text-xs text-muted-foreground', children: 'Appended to the enhancement template when reference chips (@file:, @folder:, etc.) are detected.' }),
            jsx('textarea', {
              className: `${fieldCls} h-28 resize-y`,
              value: customConstraints,
              onChange: (e) => setCustomConstraints(e.target.value)
            })
          ]
        }),
        jsxs('div', {
          className: 'flex gap-3 pb-6',
          children: [
            jsx(Button, { type: 'button', variant: 'default', onClick: handleSave, children: 'Save Settings' }),
            jsx(Button, { type: 'button', variant: 'ghost', onClick: handleReset, children: 'Reset to Defaults' })
          ]
        })
      ]
    })
  })
}

// ════════════════════════════════════════════════════════════════════════════════
// 13. PLUGIN REGISTRATION
// ════════════════════════════════════════════════════════════════════════════════

export default {
  id: ID,
  name: 'Prompt Enhancer',
  description: 'A composer ✨ button that rewrites a rough draft into a structured prompt and restores the original on a second click. Right-click the button to pick the enhancement provider/model from the live model catalog. Preserves @file and /command chips, per-session state.',
  register(ctx) {
    const disposeI18n = ctx.i18n.register(LOCALES)
    ti18nStatic = ctx.i18n.t
    injectSpinnerStyle()

    // Capture the plugin-scoped SYNCHRONOUS storage, then hydrate settings so
    // the composer button and the settings page both start from saved values.
    pluginStorage = ctx.storage ?? null
    loadSettings()

    // Composer ✨ button.
    ctx.register({
      id: 'enhance-button',
      area: COMPOSER_AREAS.actions,
      order: 100,
      render: () => jsx(EnhanceButton, {})
    })

    // Settings page. This SDK has NO ctx.registerSettingsPage — a plugin page
    // is a ROUTES_AREA contribution addressed by `data.path`, reachable through
    // a SIDEBAR_NAV_AREA row and a PALETTE_AREA command. That missing method is
    // exactly why the previous ctx.registerSettingsPage block never rendered.
    ctx.register({
      id: 'settings-page',
      area: ROUTES_AREA,
      data: { path: PAGE_PATH },
      render: () => jsx(SettingsPage, {})
    })
    ctx.register({
      id: 'settings-nav',
      area: SIDEBAR_NAV_AREA,
      order: 80,
      data: { codicon: 'sparkle', label: 'Prompt Enhancer', path: PAGE_PATH }
    })
    ctx.register({
      id: 'settings-open',
      area: PALETTE_AREA,
      data: {
        id: `${ID}.settings`,
        label: 'Prompt Enhancer: Settings',
        keywords: ['prompt', 'enhancer', 'settings', 'templates', 'grammar'],
        run: () => host.navigate(PAGE_PATH)
      }
    })

    ctx.onDispose?.(() => {
      disposeI18n?.()
      removeSpinnerStyle()
      ti18nStatic = null
      pluginStorage = null
    })
    console.error(`[prompt-enhancer] registered: composer button + settings page at ${PAGE_PATH}`)
  }
}