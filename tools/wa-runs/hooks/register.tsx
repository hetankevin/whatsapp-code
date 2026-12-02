import { atom, read, update } from 'claude-code'
import type { FsEntry, Register } from 'claude-code'

import type { Run } from '../types'

// Live view of the whatsapp-code benchmark runs: native Claude Code inside harbor task
// containers, driven by WhatsApp Meta AI. A band above the prompt lists the live runs, and
// Watch opens a pane with the chosen run's transcript as it happens, drawn the way Claude
// Code draws a session. Reads local files only.
const EV = '/Users/kevin/Library/Application Support/whatsapp-code-evals'
const JOBS = `${EV}/bench/jobs`
const LOGS = `${EV}/wa-eval.g8Qrqn`
const STALE_MS = 45 * 60 * 1000 // a queue log unchanged this long has no live run
const DOCKER = '/opt/homebrew/bin/docker'
const DOCKER_HOST = 'unix:///Users/kevin/.colima/evals/docker.sock'
const PANE = 'wa-runs'
const GREEN = '#25d366'
const ARMS: Record<string, string> = { muse: 'Muse', llama: 'Llama', clippy: 'CLIPPY' }

const runs = atom({ plugin: 'wa-runs', key: 'runs' } as const, [], { shape: 'runs-2' })
const selected = atom({ plugin: 'wa-runs', key: 'selected' } as const, '', { shape: 'selected-1' })
const lastResult = atom({ plugin: 'wa-runs', key: 'lastResult' } as const, '', { shape: 'last-1' })

const started = new Map<string, number>()
const clip = (text: string, n: number) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, Math.max(1, n - 1)) + '…' : one
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

// "muse-tb-build-pmars-z28": arm, benchmark, and the task with its run label
function parseJob(job: string) {
  const [arm = '', bench = '', ...rest] = job.split('-')
  return { arm, bench, task: rest.join('-') }
}

function callLabel(name: string, input: Record<string, unknown>) {
  const pick = input.command ?? input.file_path ?? input.pattern ?? input.path
  return `${name}(${typeof pick === 'string' ? pick : JSON.stringify(input)})`
}

// Claude Code's stream-json output as transcript entries: reply text, tool calls, results.
function transcript(text: string) {
  const events: Run['events'] = []
  let calls = 0
  for (const raw of text.split('\n')) {
    let o: any
    try { o = JSON.parse(raw) } catch { continue }
    const content = o?.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (o.type === 'assistant' && block.type === 'tool_use') {
        calls += 1
        events.push({ kind: 'call', text: callLabel(block.name, block.input ?? {}) })
      } else if (o.type === 'assistant' && block.type === 'text' && block.text?.trim()) {
        events.push({ kind: 'text', text: block.text.trim() })
      } else if (o.type === 'user' && block.type === 'tool_result') {
        const body: string = typeof block.content === 'string' ? block.content
          : (block.content ?? []).map((part: any) => part.text ?? '').join('\n')
        const lines = body.split('\n').filter((line: string) => line.trim())
        events.push({ kind: 'result', text: lines.length ? lines.slice(0, 2).join(' ⏎ ') + (lines.length > 2 ? ` (+${lines.length - 2} lines)` : '') : '(no output)' })
      }
    }
  }
  return { calls, events: events.slice(-60) }
}

let busy = false

async function refresh($: any) {
  if (busy) return
  busy = true
  try {
    // Candidates: each queue log's last "running <job>". Live: the job folder exists, has no
    // result.json yet, and its transcript changed recently.
    const candidates = new Set<string>()
    let newest = ''
    for (const entry of await $.fs.list(LOGS)) {
      if (entry.kind !== 'file' || !/^(q\w*|p1\d)\.log$/.test(entry.name)) continue
      let current: string | undefined
      for (const line of (await $.fs.read(`${LOGS}/${entry.name}`)).split('\n')) {
        const begun = line.match(/^running (\S+)/)
        const ended = line.match(/^result (\S+) reward (\S+)/)
        if (begun) current = begun[1]
        if (ended) {
          if (ended[1] === current) current = undefined
          if (Date.now() - entry.mtimeMs < STALE_MS) newest = `${ended[2] === '1.0' ? '✓ solved' : '✗ failed'} ${ended[1]}`
        }
      }
      if (current) candidates.add(current)
    }
    const live: Run[] = []
    for (const job of candidates) {
      // harbor writes the job's result.json when the job starts; the trial's appears only at the end.
      const dir = `${JOBS}/${job}`
      if (!(await $.fs.exists(dir))) continue
      const trial = (await $.fs.list(dir)).find((entry: FsEntry) => entry.kind === 'dir' && entry.name.includes('__'))
      if (trial && (await $.fs.exists(`${dir}/${trial.name}/result.json`))) continue
      let calls = 0
      let events: Run['events'] = [{ kind: 'result', text: 'starting the task container…' }]
      // harbor copies the agent's output out of the container only at the end; while the run is
      // live, read Claude Code's stream inside the task container (named after the trial).
      if (trial) {
        const container = `${trial.name.toLowerCase()}__env-main-1`
        try {
          const out = await $.process.run([DOCKER, 'exec', container, 'cat', '/logs/agent/claude-code.txt'],
            { env: { DOCKER_HOST: DOCKER_HOST }, timeoutMs: 10000 })
          if (out.exitCode === 0 && out.stdout.trim()) ({ calls, events } = transcript(out.stdout))
          else if (out.exitCode !== 0) events = [{ kind: 'result', text: 'live transcript unavailable: ' + clip(out.stderr || `exit ${out.exitCode}`, 120) }]
        } catch (error) {
          events = [{ kind: 'result', text: 'live transcript unavailable: ' + clip(String(error), 120) }]
        }
      }
      if (!started.has(job)) started.set(job, Date.now())
      live.push({ job, ...parseJob(job), calls, seconds: (Date.now() - started.get(job)!) / 1000, events })
    }
    await update($, runs, () => live)
    await update($, lastResult, () => newest)
  } catch (error) {
    $.ui.status('wa-runs error: ' + clip(String(error), 140))
  } finally {
    busy = false
  }
}

// A run's transcript as display rows: reply text, tool calls (⏺) and their results (⎿).
function rowsFor(run: Run) {
  const rows: { text: string; kind: string }[] = []
  for (const ev of run.events) {
    if (ev.kind === 'result') rows.push({ kind: 'result', text: '  ⎿  ' + clip(ev.text, 294) })
    else if (ev.kind === 'call') rows.push({ kind: 'call', text: '⏺ ' + clip(ev.text, 298) })
    else for (const [i, line] of ev.text.split('\n').filter(l => l.trim()).slice(0, 4).entries()) rows.push({ kind: 'text', text: (i ? '  ' : '⏺ ') + clip(line, 298) })
  }
  return rows
}

// Full-window mode (WA_RUNS_FULL=1, scripts/watch-runs.sh): the band itself shows every live run's transcript.
let full = false

async function watch($: any, job: string) {
  await update($, selected, () => job)
  await $.ui.open({ id: PANE, title: 'WhatsApp Meta AI · live run' })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    full = (await $.env.get('WA_RUNS_FULL')) === '1'
    await $.command.register({ name: 'wa-runs', description: 'Watch the live whatsapp-code benchmark runs' })
    await refresh($)
    $.clock.every(4000, () => refresh($))
    return next(e)
  })

  // /wa-runs opens the pane on the newest live run (a pane you open shows at any width).
  on('command.run', { command: 'wa-runs' }, async $ => {
    await refresh($)
    const live = await read($, runs)
    if (!live.length) return { text: 'No benchmark task is running right now.' }
    await watch($, live[0]!.job)
    return { text: `Watching ${live[0]!.job}. Switch runs with the buttons at the top of the pane.` }
  })

  // Above the prompt, at any width: the live runs, each with a Watch button.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const live = await read($, runs)
    const last = await read($, lastResult)
    const width = Math.max(40, (e.viewport?.columns ?? 80) - 14)
    if (live.length === 0) return <Text dimColor>{clip(`WA bench: nothing running${last ? ' · last ' + last : ''}`, width)}</Text>
    if (full) {
      const room = Math.max(3, Math.floor(((e.viewport?.rows ?? 30) - 8) / live.length) - 2)
      return (
        <Box flexDirection="column">
          {live.map(run => (
            <Box flexDirection="column" marginBottom={1}>
              <Box flexDirection="row">
                <Text bold color={GREEN}>{`● ${ARMS[run.arm] ?? run.arm} · ${run.bench === 'tb' ? 'Terminal-Bench' : 'SWE-bench'} · ${run.task}`}</Text>
                <Text dimColor>{`  ${run.calls} tool calls · ${clock(run.seconds)} watched`}</Text>
              </Box>
              {rowsFor(run).slice(-room).map(row => <Text wrap="truncate-end" dimColor={row.kind === 'result'} color={row.kind === 'call' ? GREEN : undefined}>{row.text}</Text>)}
            </Box>
          ))}
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {live.map(run => (
          <Box flexDirection="row">
            <Text bold color={GREEN}>{`● ${ARMS[run.arm] ?? run.arm} `}</Text>
            <Text>{clip(`${run.bench === 'tb' ? 'Terminal-Bench' : 'SWE-bench'} · ${run.task} · ${run.calls} calls · ${clock(run.seconds)} ${run.calls ? '' : '· ' + (run.events[run.events.length - 1]?.text ?? '')} `, width - 10)}</Text>
            <Button key={run.job} label="Watch" onPress={() => watch($, run.job)} />
          </Box>
        ))}
      </Box>
    )
  })

  // The pane: the chosen (or newest) live run's transcript, newest at the bottom.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const live = await read($, runs)
    const want = await read($, selected)
    const run = live.find(r => r.job === want) ?? live[0]
    const room = Math.max(4, (e.viewport?.rows ?? 30) - 6)
    if (!run) return <Text dimColor>No benchmark task is running right now.</Text>
    const rows = rowsFor(run)  // each row truncates itself at the pane's width (wrap="truncate-end")
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Text bold color={GREEN}>{`${ARMS[run.arm] ?? run.arm} · ${run.bench === 'tb' ? 'Terminal-Bench' : 'SWE-bench'} · ${run.task}`}</Text>
          <Text dimColor>{`  ${run.calls} calls · ${clock(run.seconds)} watched`}</Text>
        </Box>
        {live.length > 1 && (
          <Box flexDirection="row">
            {live.map(other => <Button key={other.job} label={ARMS[other.arm] ?? other.arm} onPress={() => watch($, other.job)} />)}
          </Box>
        )}
        {rows.slice(-room).map(row => <Text wrap="truncate-end" dimColor={row.kind === 'result'} color={row.kind === 'call' ? GREEN : undefined}>{row.text}</Text>)}
      </Box>
    )
  })
}
