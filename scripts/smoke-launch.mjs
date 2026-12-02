#!/usr/bin/env node
// First-run smoke test for the launcher, with a fake WhatsApp transport and Claude Code on PATH:
// with no gateway running, `whatsapp-code -p` starts one in the background, shows the pairing QR,
// waits for the link and answers through the chosen bot; --bot muse on an account without Muse
// stops with instructions. Uses temporary state, config and project directories only.
import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, symlinkSync, cpSync, chmodSync, readdirSync, openSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(tmpdir(), 'wa-launch-'));
const repo = path.join(dir, 'repo');
mkdirSync(path.join(repo, 'bin'), {recursive: true});
cpSync(path.join(root, 'src'), path.join(repo, 'src'), {recursive: true});
cpSync(path.join(root, 'package.json'), path.join(repo, 'package.json'));
symlinkSync(path.join(root, 'node_modules'), path.join(repo, 'node_modules'));
const fake = path.join(repo, 'bin', 'whatsapp-transport');
writeFileSync(fake, `#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {existsSync, writeFileSync} from 'node:fs';
const emit = o => process.stdout.write(JSON.stringify(o) + '\\n');
const bots = (process.env.WA_BOT_JID || '867051314767696@bot').split(',');
const serving = process.env.FAKE_NO_MUSE ? bots.filter(b => !b.startsWith('1807')) : bots;
const linked = process.env.WA_STATE_DIR + '/fake-linked';
const ready = () => emit({event: 'ready', bot: bots[0], bots, serving});
if (existsSync(linked)) setTimeout(ready, 200);
else {
  setTimeout(() => emit({event: 'pairing', status: 'code', code: '2@FAKE-CODE,abc,def'}), 200);
  setTimeout(() => { writeFileSync(linked, '1'); emit({event: 'pairing', status: 'success'}); setTimeout(ready, 200); }, 2500);
}
let n = 0;
createInterface({input: process.stdin}).on('line', line => {
  const c = JSON.parse(line); emit({event: 'sent', id: c.id});
  setTimeout(() => emit({event: 'message', bot: c.bot || bots[0], id: 'R' + (++n), target: c.id, edit: 'full',
    message: {conversation: JSON.stringify({content: [{type: 'text', text: 'hello from the fake bot'}]})}}), 100);
});
`);
chmodSync(fake, 0o755);
for (const sub of ['state', 'cfg', 'proj']) mkdirSync(path.join(dir, sub));
writeFileSync(path.join(dir, 'cfg', '.claude.json'), '{"hasCompletedOnboarding":true}');
const env = {...process.env, CLAUDE_CONFIG_DIR: path.join(dir, 'cfg'), WA_STATE_DIR: path.join(dir, 'state'), WA_PORT: '8990'};
for (const k of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'WA_REPLY_LOG', 'WA_BOT_JID', 'WA_BOTS']) delete env[k];
const launch = (args, extra = {}) => spawnSync(process.execPath, [path.join(repo, 'src', 'launch.mjs'), ...args],
  {cwd: path.join(dir, 'proj'), env: {...env, ...extra}, input: '', encoding: 'utf8', timeout: 120000});
const stop = () => spawnSync('pkill', ['-f', path.join(repo, 'src', 'server.mjs')]);
let failed = false;
const check = (ok, what) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + what); failed ||= !ok; };
try {
  const first = launch(['--bot', 'clippy', '-p', 'Say hello.']);
  check(first.status === 0 && /Link WhatsApp/.test(first.stderr) && /started the WhatsApp gateway/.test(first.stderr) &&
    first.stdout.includes('hello from the fake bot'), 'first run starts the gateway, shows the pairing QR, links and answers');
  const again = launch(['--bot', 'llama', '-p', 'Say hello.']);
  check(again.status === 0 && !/started the WhatsApp gateway/.test(again.stderr) && again.stdout.includes('hello from the fake bot'),
    'a second run reuses the running gateway (--bot llama)');
  stop(); spawnSync('sleep', ['2']);  // let the stopped gateway release its ports
  // A gateway already running that does not serve the bot asked for: refuse, never start a second one.
  const singleLog = openSync(path.join(dir, 'single.log'), 'a');
  const single = spawn(process.execPath, [path.join(repo, 'src', 'server.mjs')], {env: {...env, WA_BOT_JID: '867051314767696@bot'}, stdio: ['ignore', singleLog, singleLog]});
  const healthy = () => spawnSync(process.execPath, ['-e', `const t=require('fs').readFileSync(process.argv[1],'utf8').trim();
fetch('http://127.0.0.1:8990/health',{headers:{'x-api-key':t}}).then(r=>r.json()).then(j=>process.exit(j.ready?0:1),()=>process.exit(1))`,
    path.join(dir, 'state', 'gateway-token')]).status === 0;
  for (let i = 0; i < 60 && !healthy(); i++) spawnSync('sleep', ['0.5']);
  const conflict = launch(['--bot', 'muse', '-p', 'Say hello.']);
  const second = spawnSync(process.execPath, [path.join(repo, 'src', 'server.mjs')], {env, encoding: 'utf8', timeout: 20000});
  if (process.env.SMOKE_DEBUG) console.log('single.log:', readFileSync(path.join(dir, 'single.log'), 'utf8').slice(0, 600), '\nconflict:', conflict.status, conflict.stderr.slice(0, 300), '\nsecond:', second.status, second.signal, (second.stderr || '').slice(0, 200));
  check(conflict.status === 1 && /does not serve --bot muse/.test(conflict.stderr) && !/started the WhatsApp gateway/.test(conflict.stderr),
    'a running gateway without Muse: --bot muse refuses instead of starting a second gateway');
  check(second.status === 1 && /Another whatsapp-code gateway/.test(second.stderr), 'a second gateway on the same state directory refuses to start');
  single.kill(); stop(); spawnSync('sleep', ['1']);
  const noMuse = launch(['--bot', 'muse', '-p', 'Say hello.'], {FAKE_NO_MUSE: '1'});
  check(noMuse.status === 1 && /open the Muse chat once on your phone/.test(noMuse.stderr), '--bot muse without Muse stops with instructions');
} finally {
  stop();
}
process.exit(failed ? 1 : 0);
