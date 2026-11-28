export type Phase = 'idle' | 'enhancing' | 'fixing'

export type Action = 'enhance' | 'grammar'

/** The draft before the last rewrite, and what the rewrite put in the box. */
export type Undo = { original: string; rewritten: string }

/**
 * The desktop band. The app's prompt box is its own and the engine can't read
 * or fill it, so on desktop the band carries its own field and shows the result.
 */
export type Desk = {
  /** The field is showing (state 2). */
  open: boolean
  /** The field's text, kept across redraws. */
  draft: string
  /** The last rewrite (state 3): which action, the draft it came from, the new text. */
  result: { action: Action; original: string; text: string } | null
}

export type SetupStep = 'provider' | 'connect' | 'model' | 'test'

/**
 * The /enhance-setup pane. Never holds an API key: other plugins can read
 * $.state, so the typed key stays in a module variable in hooks/wizard.tsx.
 */
export type Setup = {
  step: SetupStep
  /** A provider id from hooks/providers.ts (groq, openrouter, ollama, custom, claude). */
  provider: string
  /** Custom provider label. */
  name: string
  baseUrl: string
  model: string
  /** A new key was typed and confirmed with Enter this session. */
  keyEntered: boolean
  /** The provider already has a key in secure storage. */
  keyStored: boolean
  /** The endpoint's live /models list, once loaded. */
  models: string[]
  filter: string
  /** Hermes providers (name, base URL, model only) offered for Custom. */
  presets: { name: string; baseUrl: string; model: string }[]
  busy: '' | 'models' | 'test' | 'save'
  message: string
  /** "Answered by ..." after a passing test; cleared by any edit. Save needs it. */
  tested: string
  /** The manual configure command, shown when Save can't run the CLI. */
  fallback: string
}

declare module 'claude-code' {
  interface PluginState {
    'prompt-enhancer': { hasDraft: boolean; phase: Phase; undo: Undo | null; desk: Desk; setup: Setup }
  }
}
