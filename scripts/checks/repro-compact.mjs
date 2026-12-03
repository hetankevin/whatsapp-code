// Rebuild a crashed session's transcript from Claude Code's stream-json log and run the gateway's
// compaction preparation on it: does it throw (a 413 to Claude Code) and why?
import {readFileSync} from 'node:fs';
import {prepare} from '../../src/protocol.mjs';
const messages = [];
for (const line of readFileSync(process.argv[2], 'utf8').split('\n')) {
  let o; try { o = JSON.parse(line); } catch { continue; }
  if ((o.type === 'user' || o.type === 'assistant') && o.message?.content) {
    const m = {role: o.message.role, content: o.message.content};
    const last = messages.at(-1);
    if (last && last.role === m.role && Array.isArray(last.content) && Array.isArray(m.content)) last.content.push(...m.content);
    else messages.push(m);
  }
}
const size = b => JSON.stringify(b).length;
let uses = 0, results = 0, texts = 0;
for (const m of messages) for (const b of Array.isArray(m.content) ? m.content : []) {
  if (b.type === 'tool_use') uses += size(b.input); else if (b.type === 'tool_result') results += size(b.content); else if (b.type === 'text') texts += b.text.length;
}
console.log(`messages ${messages.length}; chars in tool_use inputs ${uses}, tool results ${results}, text ${texts}`);
const big = messages.flatMap((m, i) => (Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_use' && size(b.input) > 8000).map(b => `#${i} ${b.name} ${size(b.input)}`));
console.log('large tool_use inputs:', big.join(', ') || 'none');
messages.push({role: 'user', content: 'Your task is to create a detailed summary of the conversation so far.'});
const tools = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'].map(name => ({name, description: name, input_schema: {type: 'object'}}));
try {
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 20000, messages, tools}, 60000, false, undefined, {compactionSummary: true});
  console.log('prepared: prompt', r.prompt.length, 'chars; fullChars', r.fullChars, r.tooLong ? '; tooLong: ' + r.tooLong.message.slice(0, 90) : '');
} catch (e) { console.log('THROWS', e.status, e.message.slice(0, 160)); }
