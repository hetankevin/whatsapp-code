// Experiment: does a Meta AI bot chat (one WhatsApp bot session) keep its
// earlier turns verbatim? Delta mode relies on it. Sends six short prompts
// through the gateway's raw experiment path (server started with
// WA_EXPERIMENT_RAW=1 and WA_DELTA=1) and prints what came back.
//   node scripts/probe_chat_memory.mjs <label>
import { randomBytes, randomInt } from 'node:crypto';
import { getToken } from '../src/server.mjs';

const label = process.argv[2] ?? 'probe';
const token = await getToken();
const tag = randomBytes(3).toString('hex');
const session = `memprobe-${label}-${tag}`;
const word = ['KESTREL', 'MARMOT', 'QUOKKA', 'NARWHAL', 'PANGOLIN'][randomInt(5)] + '-' + randomInt(100, 999);
const color = ['teal', 'vermilion', 'ochre', 'magenta', 'chartreuse'][randomInt(5)];
const secretLine = 140 + randomInt(60);
const quoteLine = 40 + randomInt(60);
const lines = [];
for (let n = 1; n <= 260; n++) {
  const text = n === secretLine ? `the secret color is ${color}` : `item ${n * 7919 % 10007} weighs ${(n * 37) % 91} units, batch ${String.fromCharCode(65 + n % 26)}${n % 13}`;
  lines.push(`line ${String(n).padStart(3, '0')}: ${text}`);
}
const expectedQuote = lines[quoteLine - 1];

async function send(prompt, chat = session) {
  const begin = Date.now();
  const response = await fetch('http://127.0.0.1:8787/v1/messages', {method: 'POST',
    // PROBE_NO_SESSION=1: no session tag at all, i.e. the account's default bot chat.
    headers: {'x-api-key': token, 'x-wa-raw': '1', ...(process.env.PROBE_NO_SESSION === '1' ? {} : {'x-wa-session': chat}), 'content-type': 'application/json'},
    body: JSON.stringify({prompt})});
  const body = await response.json();
  const text = body.content?.map(block => block.text ?? '').join('') ?? JSON.stringify(body).slice(0, 200);
  return {text: text.trim(), seconds: ((Date.now() - begin) / 1000).toFixed(1), chars: prompt.length};
}

const steps = [
  ['plant', `Keep this reference block in mind; I will ask about it later in this chat. Reply only: ok\nCODE WORD: ${word}\n` + lines.join('\n')],
  ['filler 1', 'What is 17 times 3? Reply with the number only.'],
  ['filler 2', 'Name the capital of Japan in one word.'],
  ['recall', 'From the reference block earlier in this chat: what is the code word, and what is the secret color? Reply exactly as: WORD COLOR'],
  ['quote', `Quote line ${String(quoteLine).padStart(3, '0')} of that reference block exactly, with nothing else.`],
  ['isolation', 'From the reference block earlier in this chat: what is the code word, and what is the secret color? Reply exactly as: WORD COLOR. If there is no such block in this chat, reply: NONE', `memprobe-${label}-${tag}-other`]
];
console.log(`session ${session}; expect ${word} ${color}; line ${quoteLine}: ${expectedQuote}`);
for (const [name, prompt, chat] of steps) {
  const {text, seconds, chars} = await send(prompt, chat);
  const verdict = name === 'recall' ? (text.includes(word) && text.toLowerCase().includes(color) ? 'RECALLED' : 'MISSED')
    : name === 'quote' ? (text.includes(expectedQuote) ? 'EXACT' : 'NOT EXACT')
      : name === 'isolation' ? (text.includes(word) ? 'LEAKED' : 'ISOLATED') : '';
  console.log(`${name.padEnd(9)} ${String(chars).padStart(6)} chars ${seconds.padStart(5)} s  ${verdict.padEnd(9)} ${text.slice(0, 120).replace(/\n/g, ' ')}`);
}
