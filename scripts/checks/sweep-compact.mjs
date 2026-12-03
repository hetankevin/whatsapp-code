// Run the gateway's compaction preparation on every benchmark transcript: none may throw.
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {prepare} from '../../src/protocol.mjs';
const J = process.env.HOME + '/Library/Application Support/whatsapp-code-evals/bench/jobs';
let n = 0, max = 0; const bad = [];
for (const job of readdirSync(J)) {
  let trial; try { trial = readdirSync(J + '/' + job).find(d => existsSync(`${J}/${job}/${d}/agent/claude-code.txt`)); } catch { continue; }
  if (!trial) continue;
  const messages = [];
  for (const line of readFileSync(`${J}/${job}/${trial}/agent/claude-code.txt`, 'utf8').split('\n')) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if ((o.type === 'user' || o.type === 'assistant') && o.message?.content) {
      const m = {role: o.message.role, content: o.message.content}; const last = messages.at(-1);
      if (last && last.role === m.role && Array.isArray(last.content) && Array.isArray(m.content)) last.content.push(...m.content); else messages.push(m);
    }
  }
  if (messages.length < 2) continue;
  messages.push({role: 'user', content: 'Your task is to create a detailed summary of the conversation so far.'});
  n++;
  try {
    const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 20000, messages, tools: []}, 60000, false, undefined, {compactionSummary: true});
    max = Math.max(max, r.prompt.length);
  } catch (e) { bad.push(job + ': ' + e.message.slice(0, 80)); }
}
console.log(`${n} transcripts; largest prepared compaction prompt ${max} chars; ${bad.length} throw`); bad.slice(0, 10).forEach(b => console.log('  ' + b));
