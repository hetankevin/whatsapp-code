import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Run, Score } from '../types'

// The whatsapp-code benchmark runs: harbor jobs in which native Claude Code works on WhatsApp Meta AI.
const EV = '/Users/kevin/Library/Application Support/whatsapp-code-evals'
const JOBS = `${EV}/bench/jobs`
const LOGS = `${EV}/wa-eval.g8Qrqn`
const STALE_MS = 45 * 60 * 1000 // a job whose transcript has not changed for this long is not live
const MUSE_CHANGE = '2026-12-01T17:10:56' // Meta turned Muse into an agent
const PANE = 'wa-runs'
const GREEN = '#25d366'
const ARMS: Record<string, string> = { muse: 'Muse', 'muse-agent': 'Muse agent', llama: 'Llama', clippy: 'CLIPPY' }

const runs = atom({ plugin: 'wa-runs', key: 'runs' } as const, [], { shape: 'runs-1' })
const scores = atom({ plugin: 'wa-runs', key: 'scores' } as const, [], { shape: 'scores-1' })
const finished = atom({ plugin: 'wa-runs', key: 'finished' } as const, [], { shape: 'finished-1' })

const firstSeen = new Map<string, number>()
const clip = (text: string, n: number) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

// "muse-tb-build-pmars-z28" -> arm, bench, task (the label stays on the task)
function parseJob(job: string) {
  const [arm = '', bench = '', ...rest] = job.split('-')
  return { arm, bench, task: rest.join('-') }
}

function summarize(input: Record<string, unknown>) {
  const pick = input.command ?? input.file_path ?? input.pattern ?? input.path
  return typeof pick === 'string' ? pick : JSON.stringify(input)
}

// One line per assistant text, tool call and tool result in Claude Code's stream-json output.
function transcript(text: string) {
  const lines: { text: string; isResult: boolean }[] = []
  let turns = 0
  for (const raw of text.split('\n')) {
    let o: any
    try { o = JSON.parse(raw) } catch { continue }
    const content = o?.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (o.type === 'assistant' && block.type === 'tool_use') {
        turns += 1
        lines.push({ text: `${block.name}: ${clip(summarize(block.input ?? {}), 110)}`, isResult: false })
      } else if (o.type === 'assistant' && block.type === 'text' && block.text?.trim()) {
        lines.push({ text: `“${clip(block.text, 110)}”`, isResult: false })
      } else if (o.type === 'user' && block.type === 'tool_result') {
        const body = typeof block.content === 'string' ? block.content
          : (block.content ?? []).map((part: any) => part.text ?? '').join('\n')
        const first = body.split('\n').find((line: string) => line.trim()) ?? '(no output)'
        lines.push({ text: `  ${clip(first, 106)}`, isResult: true })
      }
    }
  }
  return { turns, lines: lines.slice(-14) }
}

let busy = false

async function refresh($: any) {
  if (busy) return
  busy = true
  try {
    // Running jobs: a queue log's last "running <job>" with no "result <job>" after it.
    // Candidates: the last "running <job>" of each queue log (q*.log, p1*.log). A job is live while its
    // job directory exists without a result.json and its transcript changed recently (a stopped queue's
    // announced task never got a directory; a killed one goes stale).
    const candidates = new Set<string>()
    const done: string[] = []
    for (const entry of await $.fs.list(LOGS)) {
      if (entry.kind !== 'file' || !/^(q\w*|p1\d)\.log$/.test(entry.name)) continue
      const text: string = await $.fs.read(`${LOGS}/${entry.name}`)
      let current: string | undefined
      for (const line of text.split('\n')) {
        const started = line.match(/^running (\S+)/)
        const ended = line.match(/^result (\S+) reward (\S+) exception (\S+) ([\d.]+) s/)
        if (started) current = started[1]
        if (ended) {
          if (ended[1] === current) current = undefined
          const mark = ended[2] === '1.0' ? '✓' : '✗'
          done.push(`${mark} ${ended[1]}  ${clock(Number(ended[4]))}${ended[3] !== 'None' ? '  ' + ended[3] : ''}`)
        }
      }
      if (current) candidates.add(current)
    }
    const live: string[] = []
    for (const job of candidates) {
      const dir = `${JOBS}/${job}`
      if (!(await $.fs.exists(dir)) || (await $.fs.exists(`${dir}/result.json`))) continue
      const trial = (await $.fs.list(dir)).find((entry: any) => entry.kind === 'directory' && entry.name.includes('__'))
      const file = trial && `${dir}/${trial.name}/agent/claude-code.txt`
      const fresh = file && (await $.fs.exists(file)) ? Date.now() - (await $.fs.stat(file)).mtimeMs < STALE_MS : true
      if (fresh) live.push(job)
    }
    const now: Run[] = []
    for (const job of live) {
      const { arm, bench, task } = parseJob(job)
      if (!firstSeen.has(job)) firstSeen.set(job, Date.now())
      let turns = 0
      let lines: Run['lines'] = [{ text: 'starting the task container…', isResult: true }]
      if (await $.fs.exists(`${JOBS}/${job}`)) {
        const trial = (await $.fs.list(`${JOBS}/${job}`)).find((entry: any) => entry.kind === 'directory' && entry.name.includes('__'))
        const file = trial && `${JOBS}/${job}/${trial.name}/agent/claude-code.txt`
        if (file && (await $.fs.exists(file))) ({ turns, lines } = transcript(await $.fs.read(file)))
      }
      now.push({ job, arm, bench, task, turns, seconds: (Date.now() - firstSeen.get(job)!) / 1000, lines })
    }
    // Scoreboard: the attempt that counts per task (a labelled rerun replaces the original).
    const counted = new Map<string, any>()
    const results = `${JOBS}/results.jsonl`
    if (await $.fs.exists(results)) {
      for (const raw of (await $.fs.read(results)).split('\n')) {
        let r: any
        try { r = JSON.parse(raw) } catch { continue }
        const arm = r.arm === 'muse' && (r.started_at ?? '') >= MUSE_CHANGE ? 'muse-agent' : r.arm
        const key = `${arm}|${r.bench}|${r.task}`
        const rerun = !r.job.endsWith(`-${r.bench}-${r.task}`)
        if (!counted.has(key) || rerun) counted.set(key, { ...r, arm })
      }
    }
    const tally = new Map<string, Score>()
    for (const r of counted.values()) {
      if (r.arm === 'clippy' && 'LLAMA_PROD' in (r.backends ?? {})) continue
      const key = `${r.arm}|${r.bench}`
      const s = tally.get(key) ?? { arm: r.arm, bench: r.bench, solved: 0, total: 0 }
      s.solved += r.reward === 1.0 ? 1 : 0
      s.total += 1
      tally.set(key, s)
    }
    await update($, runs, () => now)
    await update($, scores, () => [...tally.values()].sort((a, b) => (a.bench + a.arm).localeCompare(b.bench + b.arm)))
    await update($, finished, () => done.slice(-6))
    $.ui.status(now.length
      ? 'WA bench · ' + now.map(r => `${ARMS[r.arm] ?? r.arm} ${clip(r.task, 24)} ${r.turns} calls`).join(' · ')
      : undefined)
  } finally {
    busy = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'wa-runs', description: 'Watch the whatsapp-code benchmark runs live' })
    await refresh($)
    $.clock.every(5000, () => refresh($))
    // Loaded with --plugin-dir into a whatsapp-code session (where slash commands are off), the pane opens by itself.
    void $.ui.open({ id: PANE, title: 'WhatsApp Meta AI · bench runs' })
    return next(e)
  })

  on('command.run', { command: 'wa-runs' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: 'WhatsApp Meta AI · bench runs' })
    return { text: 'Bench runs pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const live = await read($, runs)
    const board = await read($, scores)
    const recent = await read($, finished)
    return (
      <Box flexDirection="column">
        {live.length === 0 && <Text dimColor>No benchmark task is running.</Text>}
        {live.map(run => (
          <Box flexDirection="column" marginBottom={1}>
            <Text bold color={GREEN}>
              {ARMS[run.arm] ?? run.arm} · {run.bench === 'tb' ? 'Terminal-Bench' : 'SWE-bench'} · {run.task}
            </Text>
            <Text dimColor>{run.turns} tool calls · {clock(run.seconds)} watched</Text>
            {run.lines.map(line => <Text dimColor={line.isResult}>{line.text}</Text>)}
          </Box>
        ))}
        {recent.length > 0 && <Text bold>Recent results</Text>}
        {recent.map(line => <Text dimColor={!line.startsWith('✓')}>{line}</Text>)}
        <Box marginTop={1} flexDirection="column">
          <Text bold>Score so far (attempts that count)</Text>
          {board.map(s => (
            <Text>
              {s.bench === 'tb' ? 'TB ' : 'SWE'} {(ARMS[s.arm] ?? s.arm).padEnd(11)} {String(s.solved).padStart(3)}/{s.total}
            </Text>
          ))}
        </Box>
      </Box>
    )
  })
}
