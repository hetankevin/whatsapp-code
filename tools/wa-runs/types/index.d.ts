export type Run = {
  job: string; arm: string; bench: string; task: string; calls: number; seconds: number
  events: { kind: 'text' | 'call' | 'result'; text: string }[]
}

declare module 'claude-code' {
  interface PluginState {
    'wa-runs': { runs: Shaped<Run[]>; selected: Shaped<string>; lastResult: Shaped<string> }
  }
}
