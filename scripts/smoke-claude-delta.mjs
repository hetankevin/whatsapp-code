// Delta mode against the actual Claude Code client: after the first turn the
// gateway must find that each request extends what the bot chat has already
// seen, so it can send only the new results. A scripted fake model answers.
import { mkdtemp, writeFile, realpath, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createGateway, root } from '../src/server.mjs';
import { parseReply } from '../src/protocol.mjs';
import { WhatsApp } from '../src/whatsapp.mjs';

const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'whatsapp-code-delta-')));
const state = path.join(dir, 'state');
await writeFile(path.join(dir, 'notes.txt'), 'alpha\nbeta\n');
await writeFile(path.join(dir, 'more.txt'), 'gamma\n');
await (await import('node:fs/promises')).mkdir(state);
await writeFile(path.join(state, 'gateway-token'), 'test-key');

// The real planning and bookkeeping, without a WhatsApp connection.
const w = Object.create(WhatsApp.prototype);
Object.assign(w, {delta: true, chat: null});
const plans = [];
// Each step is a reply, or a function of the request for an EDIT frame (whose
// read_id the gateway assigns): Claude Code records an Edit with its schema
// defaults filled in, which the chain must still match.
const script = [
  {content: [{type: 'tool_use', name: 'Read', input: {file_path: path.join(dir, 'notes.txt')}}]},
  request => `EDIT ${request.editableReads[0].read_id} 1 1\nalpha2\nEND`,
  {content: [{type: 'tool_use', name: 'Read', input: {file_path: path.join(dir, 'more.txt')}}]},
  {content: [{type: 'tool_use', name: 'Bash', input: {command: 'echo delta-ok', description: 'Print a marker'}}]},
  {content: [{type: 'text', text: 'Read both files and printed the marker.'}]}
];
let turn = 0;
const server = createGateway({token: 'test-key', backend: {ready: true, status: 'mock', complete: async request => {
  const plan = w.plan(request);
  plans.push({delta: Boolean(plan.delta), session: plan.session, chars: plan.prompt.length});
  const step = script[Math.min(turn++, script.length - 1)];
  const reply = parseReply(typeof step === 'function' ? step(request) : JSON.stringify(step), request, {matchedTurn: true, finalAttempt: true});
  return w.remember(request, plan, reply);
}}});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const child = spawn(process.execPath, [path.join(root, 'src/launch.mjs'), '--print', '--no-session-persistence',
    '--restricted', '--tools', 'Read,Edit,Bash', '--permission-mode', 'dontAsk', '--allowedTools', 'Read', 'Edit', 'Bash(echo delta-ok)', '--',
    'Read notes.txt, change alpha to alpha2, read more.txt, then run echo delta-ok.'], {
    cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, WA_STATE_DIR: state, WA_PORT: String(server.address().port), CLAUDE_CONFIG_DIR: path.join(dir, 'claude-config')}
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => {stdout += chunk;});
  child.stderr.on('data', chunk => {stderr += chunk;});
  const timer = setTimeout(() => child.kill('SIGTERM'), 60000);
  const [code] = await once(child, 'exit');
  clearTimeout(timer);
  assert.equal(code, 0, stderr + '\n' + stdout);
  const main = plans.filter(plan => !plan.session?.endsWith('.side'));
  assert.ok(main.length >= 5, JSON.stringify(plans));
  assert.equal((await import('node:fs')).readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'alpha2\nbeta\n');
  assert.equal(main[0].delta, false, JSON.stringify(plans));
  assert.ok(main.slice(1).every(plan => plan.delta && !plan.session), JSON.stringify(plans));
  console.log('PASS: delta mode: after the first turn every request extended the chat (' +
    main.map(plan => (plan.delta ? 'delta ' : 'full ') + plan.chars).join(', ') + ' characters).');
} finally {
  server.close();
  await rm(dir, {recursive: true, force: true});
}
