'use strict'

const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const pluginPath = path.resolve(__dirname, '../../hermes-plugin/desktop/plugin.js')

const EXPOSED = [
  'isAllowedPromptModel',
  'filterPromptProviders',
  'routeState',
  'hasExplicitRoute',
  'pickRoute',
  'pickProvider',
  'loadSpec',
  'resetSpecCache',
  'runEnhance',
  'getEnhancementTemplate',
  'getGrammarTemplate',
]

/**
 * Evaluate the real desktop plugin in a vm with stubbed SDK/React bindings.
 *
 * @param {object} [options]
 * @param {object|null} [options.gateway]   stub for host.getGateway()
 * @param {object|null} [options.composer]  stub for host.composer ({ getDraft, setDraft })
 * @param {string|null} [options.sessionId] active session id
 */
function loadPlugin(options = {}) {
  const source = fs.readFileSync(pluginPath, 'utf8')

  // Replace top-level ESM imports with controlled test doubles. The desktop
  // plugin stays untouched and the functions under test are evaluated as-is.
  let executable = source.replace(
    /^import\b[\s\S]*?\bfrom\s+['"][^'"]+['"]\s*;?\s*$/gm,
    '',
  )
  if (/^\s*import\b/m.test(executable)) {
    throw new Error('The test harness could not remove every plugin import.')
  }

  // The module's default export is not needed to exercise its helpers.
  const exportMarker = '\nexport default {'
  const exportStart = executable.lastIndexOf(exportMarker)
  if (exportStart < 0) {
    throw new Error('The desktop plugin default export was not found.')
  }
  const exportBlock = executable.slice(exportStart)
  if (!/^\nexport default \{[\s\S]*\n\}\s*$/.test(exportBlock)) {
    throw new Error('The desktop plugin default export shape changed; update this test harness.')
  }
  executable = executable.slice(0, exportStart)

  const componentStub = function componentStub() {}
  const requests = []
  const notifications = []
  const sandbox = {
    COMPOSER_AREAS: { actions: 'composer-actions' },
    PALETTE_AREA: 'palette-area',
    ROUTES_AREA: 'routes-area',
    SIDEBAR_NAV_AREA: 'sidebar-nav-area',
    Button: componentStub,
    Codicon: componentStub,
    host: {
      composer: options.composer ?? null,
      state: { activeSessionId: { get: () => options.sessionId ?? null } },
      getGateway: () => options.gateway ?? null,
      logs: () => {},
      notify: (payload) => { notifications.push(payload) },
      navigate: () => {},
    },
    usePluginI18n: () => () => '',
    ContextMenu: componentStub,
    ContextMenuContent: componentStub,
    ContextMenuItem: componentStub,
    ContextMenuSeparator: componentStub,
    ContextMenuTrigger: componentStub,
    jsx: (type, props, key) => ({ type, props, key }),
    jsxs: (type, props, key) => ({ type, props, key }),
    useCallback: (callback) => callback,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useRef: (current) => ({ current }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    console,
    setTimeout,
    clearTimeout,
    requests,
    notifications,
  }

  const context = vm.createContext(sandbox)
  vm.runInContext(executable, context, { filename: pluginPath })
  vm.runInContext(
    `;globalThis.__promptEnhancerTest = { ${EXPOSED.join(', ')} };`,
    context,
    { filename: 'exposed' },
  )

  return {
    ...sandbox.__promptEnhancerTest,
    source,
    requests,
    notifications,
    host: sandbox.host,
    /** A gateway stub that records every (method, params) pair and answers from `handlers`. */
    makeGateway: (handlers) => ({
      request: async (method, params) => {
        requests.push({ method, params })
        const handler = handlers[method]
        if (handler === undefined) throw new Error(`unexpected gateway method ${method}`)
        return typeof handler === 'function' ? handler(params) : handler
      },
    }),
    /** Composer + button stubs that let `runEnhance` run for real. */
    makeComposer: (draft) => {
      const applied = []
      const editor = { isContentEditable: true }
      const button = {
        closest: (selector) => (selector.includes('composer-surface') ? { querySelector: () => editor } : null),
      }
      const composer = {
        getDraft: async () => draft,
        setDraft: async (_sessionId, text) => { applied.push(text); return true },
      }
      return { button, composer, applied }
    },
  }
}

module.exports = { loadPlugin, pluginPath }
