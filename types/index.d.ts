export type Gap = 'goal' | 'effort' | 'done' | 'context'

export type Question = { gap: Gap; question: string; options: string[] }

export type Held = {
  id: string
  kind: 'ask' | 'rewrite'
  original: string
  gaps: Gap[]
  questions: Question[]
  answers: (string | null)[]
  index: number
  rewrite: string
  /** How long the model took to decide, for the log. */
  ms?: number
}

declare module 'claude-code' {
  interface PluginState {
    'ask-first': { held: Shaped<Held | null>; passOnce: boolean }
  }
}
