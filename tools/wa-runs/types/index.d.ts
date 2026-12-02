export type Run = { job: string; arm: string; bench: string; task: string; turns: number; seconds: number; lines: { text: string; isResult: boolean }[] }
export type Score = { arm: string; bench: string; solved: number; total: number }

declare module 'claude-code' {
  interface PluginState {
    'wa-runs': { runs: Shaped<Run[]>; scores: Shaped<Score[]>; finished: Shaped<string[]> }
  }
}
