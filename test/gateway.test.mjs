import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { prepare, parseReply, extractText, mayBeRewritten } from '../src/protocol.mjs';
import { createGateway } from '../src/server.mjs';
import { WhatsApp, SharedTransport, museActivity, museMaxWaitFrom } from '../src/whatsapp.mjs';

const body = () => ({model:'meta-ai-whatsapp',max_tokens:1024,messages:[{role:'user',content:'Read example.txt'}],tools:[{name:'Read',description:'Read a file',input_schema:{type:'object',properties:{file_path:{type:'string'}},required:['file_path'],additionalProperties:false}}]});
const reply = (r,content) => JSON.stringify({request_id:r.requestId,content});
test('tool round trip preserves IDs, arguments, and error results',()=>{
 const r=prepare(body());
 const m=parseReply(reply(r,[{type:'tool_use',name:'Read',input:{file_path:'example.txt'}}]),r);
 assert.equal(m.stop_reason,'tool_use');
 const b=body(); b.messages.push({role:'assistant',content:m.content},{role:'user',content:[{type:'tool_result',tool_use_id:m.content[0].id,is_error:true,content:'file missing'}]});
 const next=prepare(b);
 assert.ok(next.prompt.includes(m.content[0].id)); assert.ok(next.prompt.includes('file missing'));
 assert.equal(parseReply(reply(next,[{type:'text',text:'The file is missing.'}]),next).stop_reason,'end_turn');
});
test('invalid tool calls and mismatched replies fail closed',()=>{
 const r=prepare(body());
 for(const c of [[{type:'tool_use',name:'Bash',input:{command:'x'}}],[{type:'tool_use',name:'Read',input:{file_path:1}}],[{type:'image',source:{}}]]) assert.throws(()=>parseReply(reply(r,c),r));
 assert.throws(()=>parseReply('{"request_id":"stale","content":[{"type":"text","text":"x"}]}',r),/match/);
 assert.throws(()=>parseReply('I will run Read now',r),/JSON/);
});
test('native Read ignores a misplaced display label while validating the actual arguments', () => {
 const r=prepare(body());
 const read=input=>parseReply(reply(r,[{type:'tool_use',name:'Read',input}]),r);
 assert.deepEqual(read({file_path:'example.txt',description:'Inspect the file'}).content[0].input,{file_path:'example.txt'});
 assert.throws(()=>read({file_path:4,description:'Inspect the file'}), /invalid arguments/);
 assert.throws(()=>read({file_path:'example.txt',other:'unsupported'}), /invalid arguments for Read \(unknown field other\)/);
 // Read's file named the way Grep and Glob name theirs.
 assert.deepEqual(read({path:'example.txt'}).content[0].input,{file_path:'example.txt'});
 assert.throws(()=>read({path:'a.txt',file_path:'b.txt'}), /unknown field path/);
 assert.throws(()=>read({}), /missing field file_path/);
 // An EDIT frame's line range on Read: offset and limit.
 const ranged=prepare({...body(),tools:[{name:'Read',input_schema:{type:'object',properties:{file_path:{type:'string'},offset:{type:'integer'},limit:{type:'integer'}},required:['file_path'],additionalProperties:false}}]});
 const readRange=input=>parseReply(reply(ranged,[{type:'tool_use',name:'Read',input}]),ranged).content[0].input;
 assert.deepEqual(readRange({file_path:'a.py',start_line:400,end_line:800}),{file_path:'a.py',offset:400,limit:401});
 assert.deepEqual(readRange({file_path:'a.py',start_line:401,limit:500}),{file_path:'a.py',offset:401,limit:500});
 assert.deepEqual(readRange({file_path:'a.py',start_line:9,end_line:3}),{file_path:'a.py',offset:9});
 assert.deepEqual(readRange({file_path:'a.py',start_line:0,end_line:2000}),{file_path:'a.py',offset:1,limit:2000});
});
test('matched replies can carry a read-only call after an explanation', () => {
 const b=body();
 b.tools.push({name:'Bash', input_schema:{type:'object'}});
 const r=prepare(b);
 const prefix='I will inspect the caller.\n';
 const call={type:'tool_use',name:'Read',input:{file_path:'example.txt'}};
 const text=prefix+JSON.stringify({content:[call]});
 assert.equal(parseReply(text,r,{matchedTurn:true}).content[0].name,'Read');
 assert.throws(()=>parseReply(text,r), /complete protocol/);
 assert.throws(()=>parseReply('EDIT invalid frame\n'+text,r,{matchedTurn:true}), /complete protocol/);
 assert.throws(()=>parseReply(prefix+JSON.stringify({content:[call,{...call,name:'Bash'}]}),r,
   {matchedTurn:true}), /complete protocol/);
 const plan = '\n\nThen edit the caller.\nEDIT old 1 1\nreplacement\nEND\n' +
   JSON.stringify({content:[{type:'tool_use',name:'Bash',input:{command:'npm test'}}]});
 for (const lead of ['', prefix]) {
   const [first, later] = parseReply(lead+JSON.stringify({content:[call]})+plan,r,{matchedTurn:true}).content;
   assert.equal(first.name,'Read');
   assert.equal(later,undefined);
 }
 assert.throws(()=>parseReply(prefix+reply(r,[call]).replace(r.requestId,'old')+plan,r,{matchedTurn:true}), /does not match/);
 // A single call after prose is the reply's one action; later actions are dropped.
 const single = parseReply(prefix+JSON.stringify({content:[{...call,name:'Bash'}]})+'\n\n'+text, r,{matchedTurn:true}).content;
 assert.deepEqual(single.map(b=>b.name), ['Bash']);
 assert.throws(()=>parseReply('EDIT invalid frame\n'+text+plan,r,{matchedTurn:true}), /complete protocol/);
 const direct = JSON.stringify([{...call,id:'toolu_supplied_by_bot'}]);
 const [read] = parseReply(direct,r,{matchedTurn:true}).content;
 assert.equal(read.name,'Read');
 assert.notEqual(read.id,'toolu_supplied_by_bot');
 assert.throws(()=>parseReply(direct,r), /does not match/);
 // A bare array behaves like the same blocks inside the content envelope.
 const pair=[call,{type:'tool_use',name:'Bash',input:{command:'npm test'}}];
 assert.deepEqual(parseReply(JSON.stringify(pair),r,{matchedTurn:true}).content.map(b=>b.name),
   parseReply(JSON.stringify({content:pair}),r,{matchedTurn:true}).content.map(b=>b.name));
 assert.throws(()=>parseReply(direct.replace('"example.txt"','42'),r,{matchedTurn:true}), /invalid arguments/);
});
test('matched Grep replies preserve unescaped regex syntax', () => {
 const b = body();
 b.tools.push({name:'Grep', input_schema:{type:'object',required:['pattern'],properties:{pattern:{type:'string'}}}});
 const r = prepare(b);
 const pattern = String.raw`class\s*\{`;
 const grep = String.raw`{"content":[{"type":"tool_use","name":"Grep","input":{"pattern":"class\s*\{"}}]}`;
 const matched = {matchedTurn:true};
 for (const lead of ['', 'Search the project:\n']) {
   const [call] = parseReply(lead + grep, r, matched).content;
   assert.equal(call.name, 'Grep');
   assert.equal(call.input.pattern, pattern);
 }
 assert.equal(parseReply(grep.replace(pattern, String.raw`class\\s*\{`), r, matched).content[0].input.pattern, pattern);
 // Literal backslashes are recovered in any string, but identity and the
 // native tool schemas still apply.
 assert.throws(() => parseReply(grep, r), /does not match/);
 assert.throws(() => parseReply(grep.replace('Grep','Read'), r, matched), /invalid arguments/);
 assert.throws(() => parseReply(grep.replace('"pattern"','"file_path"'), r, matched), /invalid arguments/);
 const bare = String.raw`[{"type":"tool_use","id":"toolu_1","name":"Grep","input":{"pattern":"Router\s*\("}}]`;
 assert.equal(parseReply(bare, r, matched).content[0].input.pattern, String.raw`Router\s*\(`);
 assert.throws(() => parseReply(grep.replace('{"content"','{"request_id":"old","content"'), r, matched), /does not match/);
});
test('required tool selection and no-tools are enforced',()=>{
 const b=body(); b.tool_choice={type:'none'};let r=prepare(b);
 assert.throws(()=>parseReply(reply(r,[{type:'tool_use',name:'Read',input:{file_path:'x'}}]),r));
 b.tool_choice={type:'any'};r=prepare(b);
 assert.throws(()=>parseReply(reply(r,[{type:'text',text:'done'}]),r));
});
test('unsupported media and oversized context are rejected without truncation',()=>{
 const b=body();b.messages[0].content=[{type:'image',source:{type:'base64',data:'abc'}}];
 assert.throws(()=>prepare(b),/Unsupported/);
 assert.throws(()=>prepare(body(),10),/No context was truncated/);
 const b2=body(); b2.thinking={type:'enabled'}; assert.throws(()=>prepare(b2),/thinking/);
});
test('known rich response and nested fields extract only text',()=>{
 assert.equal(extractText({botForwardedMessage:{message:{richResponseMessage:{submessages:[{codeMetadata:{codeBlocks:[{codeContent:'{"x":'},{codeContent:'1}'}]}}]}}}}),'{"x":1}');
 const code = '  return 1;';
 const rich = {richResponseMessage:{submessages:[{codeMetadata:{codeBlocks:[{codeContent:code}]}}]}};
 const fence = '\x60'.repeat(3);
 assert.equal(extractText(rich),code);
 assert.equal(extractText(rich,true),[fence,code,fence].join('\n'));
 const framed = {richResponseMessage:{submessages:[
  {messageText:'FILE 2\nREPLACE 7 7'},
  {codeMetadata:{codeBlocks:[{codeContent:code}]}},
  {messageText:'END'}
 ]}};
 assert.equal(extractText(framed,true),'FILE 2\nREPLACE 7 7\n'+code+'\nEND');
 assert.equal(extractText({secret:'not text',messageContextInfo:{persona:'ignore'}}),'');
});
test('WhatsApp matching rejects late replies and uses final JSON only',async()=>{
 const w=Object.create(WhatsApp.prototype); const r=prepare(body()); let resolved=null;
 w.pending={id:'outbound',request:r,messageIds:new Set(),resolve:x=>{resolved=x},reject:e=>{throw e}};
 const text=reply(r,[{type:'text',text:'correct'}]);
 await w.event({event:'message',id:'wrong',target:'old',edit:'last',message:{conversation:text}});
 assert.equal(resolved,null);
 await w.event({event:'message',id:'first',target:'outbound',edit:'first',message:{conversation:'{"request_id":'}});
 assert.equal(resolved,null);
 await w.event({event:'message',id:'last',edit_target:'first',edit:'last',message:{conversation:text}});
 assert.equal(resolved.content[0].text,'correct');
});
test('Muse unified replies are read and matched by the next reply chain',async()=>{
 const unified=sections=>({richResponseMessage:{messageType:'AI_RICH_RESPONSE_UNIFIED',unifiedResponse:{data:Buffer.from(JSON.stringify({response_id:'r',sections})).toString('base64')}}});
 const md=text=>({view_model:{__typename:'GenAISingleLayoutViewModel',primitive:{__typename:'GenAIMarkdownTextUXPrimitive',text}}});
 assert.equal(extractText(unified([md('a'),md('```js\nx\n```')])),'a\n\n```js\nx\n```');
 assert.equal(extractText(unified([{view_model:{primitive:{__typename:'GenAIImageUXPrimitive',text:'alt'}}}])),'');
 assert.equal(extractText({richResponseMessage:{unifiedResponse:{data:'not base64 json'}}}),'');
 // A whole-reply fence (asked of Muse so WhatsApp leaves * and _ alone) is unwrapped; partial fences stay.
 assert.equal(extractText(unified([md('```\nEDIT r1 2 2\nconst a = 2 ** 3; /** x */\n```')])),'EDIT r1 2 2\nconst a = 2 ** 3; /** x */');
 assert.equal(extractText(unified([md('Done.'),md('```js\nx\n```')])),'Done.\n\n```js\nx\n```');
 assert.equal(extractText(unified([md('```\na\n```\nb\n```\nc\n```')])),'```\na\n```\nb\n```\nc\n```');
 const w=Object.create(WhatsApp.prototype); const r=prepare(body()); let resolved=null;
 w.bot='1807055946647697@bot';
 w.pending={id:'outbound',request:r,messageIds:new Set(),resolve:x=>{resolved=x},reject:e=>{throw e}};
 const text=reply(r,[{type:'text',text:'from muse'}]);
 // Muse's metadata syncs reply to the root as full edits; they are not answers.
 await w.event({event:'message',id:'sync',target:'root',edit:'full',message:{protocolMessage:{type:'AI_METADATA_OPERATION'}}});
 assert.equal(w.pending.messageIds.size,0);
 await w.event({event:'message',id:'chain',target:'root',edit:'first',message:unified([md('{"request_id":')])});
 await w.event({event:'message',id:'other',target:'root',edit:'first',message:unified([md('late')])});
 assert.deepEqual([...w.pending.messageIds],['chain']);
 await w.event({event:'message',id:'end',target:'root',edit:'last',edit_target:'chain',message:{protocolMessage:{editedMessage:unified([md(text)])}}});
 assert.equal(resolved.content[0].text,'from muse');
 // Other bots still match by target only.
 const m=Object.create(WhatsApp.prototype); let got=null; m.bot='867051314767696@bot';
 m.pending={id:'outbound',request:r,messageIds:new Set(),resolve:x=>{got=x},reject:e=>{throw e}};
 await m.event({event:'message',id:'chain',target:'root',edit:'first',message:unified([md(text)])});
 assert.equal(m.pending.messageIds.size,0); assert.equal(got,null);
});
test('valid intermediate bot edits never execute before a final edit',async()=>{
 const w=Object.create(WhatsApp.prototype);const r=prepare(body());let resolved=false;
 w.pending={id:'outbound',request:r,messageIds:new Set(),resolve:()=>{resolved=true},reject:e=>{throw e}};
 await w.event({event:'message',id:'intermediate',target:'outbound',edit:'inner',message:{conversation:reply(r,[{type:'tool_use',name:'Read',input:{file_path:'x'}}])}});
 assert.equal(w.pending.settle,undefined);assert.equal(resolved,false);
});
async function withServer(fn,complete=async r=>parseReply(reply(r,[{type:'text',text:'ok'}]),r)){
 const server=createGateway({backend:{ready:true,status:'ready',complete},token:'test-key'});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try{await fn('http://127.0.0.1:'+server.address().port);}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
const post=(base,extra={},headers={},signal)=>fetch(base+'/v1/messages?beta=true',{method:'POST',signal,headers:{'content-type':'application/json','x-api-key':'test-key',...headers},body:JSON.stringify({...body(),...extra})});
test('HTTP auth, browser isolation, endpoint handling, and SSE tool events',async()=>{
 await withServer(async base=>{
  assert.equal((await post(base,{}, {'x-api-key':'bad'})).status,401);
  assert.equal((await post(base,{}, {origin:'https://example.com'})).status,403);
  assert.equal((await post(base,{}, {'x-wa-test-command':'npm%20test','x-wa-project-root':'%2Fsrc%2F..%2Frepo'})).status,400);
  assert.equal((await fetch(base+'/v1/messages/count_tokens',{method:'POST',headers:{'x-api-key':'test-key'}})).status,404);
  const res=await post(base,{stream:true});assert.equal(res.status,200);
  const events=(await res.text()).split('\n\n').filter(Boolean).map(x=>JSON.parse(x.split('\ndata: ')[1]));
  assert.equal(events.at(-1).type,'message_stop');
  assert.equal(events.find(x=>x.type==='content_block_delta').delta.partial_json,'{"file_path":"x"}');
  assert.equal(events.find(x=>x.type==='message_delta').delta.stop_reason,'tool_use');
 },async r=>parseReply(reply(r,[{type:'tool_use',name:'Read',input:{file_path:'x'}}]),r));
});
test('Claude Code notification checks stay local while other requests reach the backend', async () => {
  const classifier = {
    tools: [],
    system: [
      {type:'text',text:'x-anthropic-billing-header: cc_version=fixture;'},
      {type:'text',text:'A user kicked off a Claude Code agent to do a coding task and walked away. Classify the session status.'}
    ]
  };
  const headers = {'x-claude-code-request-class':'auxiliary'};
  let forwarded = 0;
  await withServer(async base => {
    const result = await post(base, classifier, headers);
    assert.equal(result.status, 400);
    assert.match((await result.json()).error.message, /notification status fallback/);
    assert.equal(forwarded, 0);

    const title = await post(base, {tools:[],system:'Give the session a title as JSON.'}, headers);
    assert.equal(title.status, 200);
    assert.deepEqual((await title.json()).content, [{type:'text',text:'{"title":"Example"}'}]);
    assert.equal((await post(base, classifier, {'x-claude-code-request-class':'main'})).status, 200);
    assert.equal(forwarded, 2);
  }, async request => {
    forwarded++;
    if (request.textOnly) {
      assert.match(request.prompt, /Give the session a title as JSON/);
      assert.doesNotMatch(request.prompt, /For a tool call|EXACT tool name|current_request/);
      return parseReply('{"title":"Example"}', request, {matchedTurn:true});
    }
    return parseReply(reply(request,[{type:'text',text:'ok'}]),request);
  });
});
test('overlapping requests reach WhatsApp in order, even after a backend error', async () => {
  let started, release;
  const begun = new Promise(resolve => { started = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const completed = [];
  const turn = (number, stream = true) => ({
    stream, messages:[{role:'user',content:'queued-turn-' + number}]
  });
  await withServer(async base => {
    const first = post(base, turn(1, false));
    await begun;
    try {
      const second = await post(base, turn(2));
      const third = await post(base, turn(3));
      assert.equal(second.status, 200);
      assert.equal(third.status, 200);
      assert.deepEqual(completed, [1]);
      release();
      assert.equal((await first).status, 500);
      for (const response of [second, third]) {
        const events = await response.text();
        assert.match(events, /^event: ping/);
        assert.match(events, /event: message_stop/);
      }
      assert.deepEqual(completed, [1, 2, 3]);
    } finally {
      release();
      await first;
    }
  }, async request => {
    const number = Number(/queued-turn-(\d)/.exec(request.prompt)[1]);
    completed.push(number);
    if (number === 1) {
      started();
      await wait;
      throw new Error('backend failure');
    }
    return parseReply(reply(request, [{type:'text',text:'done'}]), request);
  });
});

test('disconnecting while queued skips the WhatsApp call', async () => {
  let started, release;
  const begun = new Promise(resolve => { started = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  let calls = 0;
  await withServer(async base => {
    const first = post(base);
    await begun;
    try {
      const controller = new AbortController();
      const cancelled = await post(base, {stream:true}, {}, controller.signal);
      assert.equal(cancelled.status, 200);
      controller.abort();
      await assert.rejects(cancelled.text(), {name:'AbortError'});
      const next = await post(base, {stream:true});
      assert.equal(calls, 1);
      release();
      assert.equal((await first).status, 200);
      assert.match(await next.text(), /event: message_stop/);
      assert.equal(calls, 2);
    } finally {
      release();
      await first;
    }
  }, async request => {
    calls++;
    if (calls === 1) {
      started();
      await wait;
    }
    return parseReply(reply(request, [{type:'text',text:'done'}]), request);
  });
});
test('raw experiment prompts pass through only when enabled', async () => {
  const sent = [];
  const backend = {ready: true, status: 'ready', bot: 'b', async complete(request) {
    sent.push(request.prompt); return parseReply('plain answer', request, {matchedTurn: true}); }};
  for (const rawPrompts of [false, true]) {
    const server = createGateway({backend, token: 't'.repeat(64), rawPrompts});
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/v1/messages', {method: 'POST',
      headers: {'content-type': 'application/json', 'x-api-key': 't'.repeat(64), 'x-wa-raw': '1'},
      body: JSON.stringify({prompt: 'Exactly this text.'})});
    if (rawPrompts) {
      assert.equal(r.status, 200);
      assert.equal((await r.json()).content[0].text, 'plain answer');
      assert.equal(sent.at(-1), 'Exactly this text.');
    } else assert.equal(r.status, 400);
    server.close();
  }
});
test('back-to-back envelopes become parallel read-only calls, otherwise the first call', () => {
 const schema = props => ({type:'object',properties:props,required:Object.keys(props).slice(0,1),additionalProperties:false});
 const tools = [{name:'Read',description:'Read',input_schema:schema({file_path:{type:'string'}})},
  {name:'Grep',description:'Grep',input_schema:schema({pattern:{type:'string'},path:{type:'string'}})},
  {name:'Bash',description:'Bash',input_schema:schema({command:{type:'string'}})}];
 const r = prepare({model:'meta-ai-whatsapp',max_tokens:1024,messages:[{role:'user',content:'Find the bug'}],tools});
 const read = '{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"lib/a.js"}}]}';
 const grep = '{"content":[{"type":"tool_use","name":"Grep","input":{"pattern":"x|y","path":"test/a.js"}}]}';
 const both = parseReply(read + grep.slice(0, -2), r, {matchedTurn:true});
 assert.deepEqual(both.content.map(b => [b.type, b.name]), [['tool_use','Read'],['tool_use','Grep']]);
 assert.notEqual(both.content[0].id, both.content[1].id);
 const bash = '{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}';
 assert.deepEqual(parseReply(read + '\n' + bash, r, {matchedTurn:true}).content.map(b => b.name), ['Read']);
 assert.throws(() => parseReply(read + ' then ' + grep, r, {matchedTurn:true}), /protocol JSON/);
 assert.deepEqual(parseReply(read.slice(0, -2) + grep, r, {matchedTurn:true}).content.map(b => b.name), ['Read','Grep']);
 const write = '{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"{\\"content\\":["}}]}';
 assert.deepEqual(parseReply(write, r, {matchedTurn:true}).content.map(b => b.name), ['Read']);
 assert.throws(() => parseReply(read + grep, r), /match/);
});
test('parallel Reads share the read budget', () => {
 const tools = [{name:'Read',description:'Read',input_schema:{type:'object',properties:{file_path:{type:'string'},offset:{type:'integer'},limit:{type:'integer'}},required:['file_path'],additionalProperties:false}},
  {name:'Edit',description:'Edit',input_schema:{type:'object',properties:{file_path:{type:'string'},old_string:{type:'string'},new_string:{type:'string'}},required:['file_path','old_string','new_string'],additionalProperties:false}}];
 const r = prepare({model:'meta-ai-whatsapp',max_tokens:1024,messages:[{role:'user',content:'Fix the bug'}],tools});
 const read = file => '{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"' + file + '"}}]}';
 assert.deepEqual(parseReply(read('a.js'), r, {matchedTurn:true}).content.map(b => b.input.limit), [400]);
 assert.deepEqual(parseReply(read('a.js') + read('b.js'), r, {matchedTurn:true}).content.map(b => b.input.limit), [200, 200]);
 assert.deepEqual(parseReply(read('a.js') + read('b.js') + read('c.js') + read('d.js'), r, {matchedTurn:true}).content.map(b => b.input.limit), [120, 120, 120, 120]);
});
test('one huge search output in the latest exchange is shortened instead of failing the request', () => {
 const schema = {type:'object',properties:{pattern:{type:'string'},file_path:{type:'string'},old_string:{type:'string'},new_string:{type:'string'}},additionalProperties:true};
 const tools = ['Grep','Read','Edit'].map(name => ({name,description:name,input_schema:schema}));
 const huge = Array.from({length: 4000}, (_, i) => `lib/file${i}.js:${i}: match number ${i} with some context`).join('\n');
 const body = {model:'meta-ai-whatsapp',max_tokens:1024,tools,messages:[
  {role:'user',content:'Find where the option is parsed'},
  {role:'assistant',content:[{type:'tool_use',id:'toolu_grep',name:'Grep',input:{pattern:'option'}}]},
  {role:'user',content:[{type:'tool_result',tool_use_id:'toolu_grep',content:huge}]}]};
 assert.ok(huge.length > 150000);
 const r = prepare(body);
 assert.ok(r.prompt.length <= 60000);
 assert.match(r.prompt, /characters of this output omitted to fit the WhatsApp limit/);
 assert.match(r.prompt, /match number 0 with/);
 assert.match(r.prompt, /match number 3999 with/);
});
test('file contents re-attached after compaction leave the WhatsApp view before the latest tool output', () => {
 const schema = {type:'object',properties:{file_path:{type:'string'},offset:{type:'integer'},limit:{type:'integer'},old_string:{type:'string'},new_string:{type:'string'}},additionalProperties:true};
 const tools = ['Read','Edit'].map(name => ({name,description:name,input_schema:schema}));
 const file = n => Array.from({length: 300}, (_, i) => `${i + 1}\tconst value${n}_${i} = compute(${i}); // keep this line long enough`).join('\n');
 const reminder = n => [{type:'text',text:'<system-reminder>\nCalled the Read tool with the following input: {"file_path":"lib/m' + n + '.js"}\n</system-reminder>'},
  {type:'text',text:'<system-reminder>\nResult of calling the Read tool:\n' + file(n) + '\n</system-reminder>'}];
 const body = {model:'meta-ai-whatsapp',max_tokens:1024,tools,messages:[
  {role:'user',content:'This session is being continued from a previous conversation. Summary: fix lib/m3.js. ' + 'Detail. '.repeat(2000)},
  {role:'assistant',content:[{type:'tool_use',id:'toolu_last',name:'Read',input:{file_path:'lib/m3.js'}}]},
  {role:'user',content:[{type:'tool_result',tool_use_id:'toolu_last',content:file(3)}, ...reminder(1), ...reminder(2)]}]};
 const r = prepare(body);
 assert.ok(r.prompt.length <= 60000);
 assert.match(r.prompt, /re-attached after compaction, omitted/);
 assert.match(r.prompt, /const value3_299 = compute/);
});
test('compaction requests ask for a summary that fits through WhatsApp', () => {
 const body = {model:'meta-ai-whatsapp',max_tokens:1024,messages:[{role:'user',content:'Summarize the conversation so far.'}],tools:[],tool_choice:{type:'none'}};
 assert.match(prepare(body, 60000, false, undefined, {compactionSummary:true}).prompt, /under 6,000 characters/);
 assert.doesNotMatch(prepare(body).prompt, /under 6,000 characters/);
});
test('a long compaction request is trimmed for WhatsApp, and usage reports the whole transcript', () => {
 const out = n => Array.from({length: 300}, (_, i) => `${i + 1}\tconst value${n}_${i} = compute(${i}); // keep this line long enough`).join('\n');
 const messages = [{role:'user',content:'Fix lib/m0.js so the tests pass.'}];
 for (let n = 0; n < 8; n++) {
  messages.push({role:'assistant',content:[{type:'tool_use',id:'toolu_' + n,name:'Read',input:{file_path:'lib/m' + n + '.js'}}]});
  messages.push({role:'user',content:[{type:'tool_result',tool_use_id:'toolu_' + n,content:out(n)}]});
 }
 messages.push({role:'user',content:'Your task is to create a detailed summary of the conversation so far.'});
 const body = {model:'meta-ai-whatsapp',max_tokens:1024,messages,tools:[],tool_choice:{type:'none'}};
 const r = prepare(body, 60000, false, undefined, {compactionSummary:true});
 assert.ok(r.prompt.length <= 60000);
 assert.ok(r.fullChars > 100000);
 assert.match(r.prompt, /Earlier tool output omitted to fit the WhatsApp limit/);
 assert.match(r.prompt, /const value7_299 = compute/);
 assert.match(r.prompt, /under 6,000 characters/);
 const reply = parseReply('<summary>Task: fix lib/m0.js.</summary>', r, {matchedTurn:true});
 assert.equal(reply.usage.input_tokens, Math.ceil(r.fullChars / 4));
 // Short auxiliary text requests are untouched.
 const small = prepare({model:'meta-ai-whatsapp',max_tokens:64,messages:[{role:'user',content:'Title?'}],tools:[],tool_choice:{type:'none'}});
 assert.equal(small.fullChars, small.prompt.length);
});
test('an answer that claims the offered tools are unavailable gets one repair', () => {
 const tools = [{name:'Read',description:'Read',input_schema:{type:'object',properties:{file_path:{type:'string'}},required:['file_path'],additionalProperties:false}}];
 const r = prepare({model:'meta-ai-whatsapp',max_tokens:1024,messages:[{role:'user',content:'Fix the failing test'}],tools});
 const claim = 'I could not complete the fix: the Read and Bash tools are not available to this agent in this environment.';
 assert.throws(() => parseReply(claim, r, {matchedTurn:true}), error => error.repairable && /Claude Code runs them/.test(error.message));
 assert.equal(parseReply(claim, r, {matchedTurn:true, finalAttempt:true}).content[0].text, claim);
 assert.equal(parseReply('The bug is in lib/a.js; the tests pass now.', r, {matchedTurn:true}).stop_reason, 'end_turn');
 // FEAT 673a58bc (November 19): after compaction CLIPPY tried its own sandbox
 // tools, then wrote this. It was accepted as the final answer.
 for (const wording of ['I cannot complete the edit in this continuation because the file tools no longer reach the checkout.',
   'Blocker: `Read`/`Grep`/`Edit`/`Bash` are not available in this session\'s toolset.']) {
   assert.throws(() => parseReply(wording, r, {matchedTurn:true}), error => error.repairable && /Claude Code runs them/.test(error.message), wording);
 }
 // Sealed feature group (November 30): on the first reply CLIPPY ran its own server-side tools
 // (reply metadata infra.toolsUsed) and answered this; the checkout path between "tools" and
 // "are not available" defeated the pattern, so the session ended with no tool call.
 const path = '/private/var/folders/aa/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/T/wa-eval-run-abcdefgh/feat-0123abcd';
 const firstReply = 'I cannot complete this edit in this environment: the file-access tools for this checkout (`Read`/`Grep`/`Bash`/`Edit`/`Write` against `' +
   path + '`) are not available to me here, and the tools that are available (`content_search`, `python_execution`) cannot reach lib/cli.js.';
 assert.throws(() => parseReply(firstReply, r, {matchedTurn:true}), error => error.repairable && /Claude Code runs them/.test(error.message));
 // Reply metadata that shows CLIPPY's own tools ran marks a looser claim too.
 const loose = 'Unable to access ' + path + '/lib/cli.js from here, so the change could not be made.';
 assert.equal(parseReply(loose, r, {matchedTurn:true}).content[0].text, loose);
 assert.throws(() => parseReply(loose, r, {matchedTurn:true, botTools:['file_search', 'python_execution']}), error => error.repairable);
 // Ordinary answers stay answers, with or without that metadata.
 for (const answer of ['The bug is in lib/a.js; the tests pass now.', 'Added --fix-dry-run in lib/options.js and lib/cli.js; the option is not available in the old API, as documented.']) {
   assert.equal(parseReply(answer, r, {matchedTurn:true, botTools:['content_search']}).content[0].text, answer);
 }
});
test('delta mode: full view first, then only what is new, while one session holds the chat', async () => {
  const tool = (name, properties) => ({name, description: name + ' tool', input_schema: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false}});
  const tools = [tool('Read', {file_path: {type: 'string'}}), tool('Edit', {file_path: {type: 'string'}, old_string: {type: 'string'}, new_string: {type: 'string'}}),
    tool('Bash', {command: {type: 'string'}})];
  const system = 'SYSTEM PROMPT ' + 'x'.repeat(4000);
  const meta = id => ({user_id: JSON.stringify({session_id: id})});
  const task = {role: 'user', content: 'Fix the bug in /p/a.js and run node --test.'};
  const w = Object.create(WhatsApp.prototype);
  const writes = [];
  Object.assign(w, {delta: true, chat: null, ready: true, bot: '867051314767696@bot', fallback: false, timeout: 1e6,
    child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const answer = async (request, text) => {
    const done = w.complete(request);
    await w.event({event: 'message', id: 'm' + writes.length, target: writes.at(-1).id, edit: 'full', message: {conversation: text}});
    return done;
  };
  // Turn 1: the full view, in the default bot chat (no session tag).
  const first = prepare({system, tools, metadata: meta('session-0001'), messages: [task]});
  const read = await answer(first, JSON.stringify({content: [{type: 'tool_use', name: 'Read', input: {file_path: '/p/a.js'}}]}));
  assert.equal(writes[0].session, undefined);
  assert.match(writes[0].prompt, /SYSTEM PROMPT/);
  // Turn 2: Claude Code adds cache_control to an earlier block; the chain still matches.
  const result = {role: 'user', content: [{type: 'tool_result', tool_use_id: read.content[0].id, content: '1\tconst a = 1;\n2\texport default a - 2;'}]};
  // Claude Code also records the call in its own normalized form (here an added schema default).
  const recorded = read.content.map(block => ({...block, input: {...block.input, limit: 2000}}));
  const turn2 = [{...task, content: [{type: 'text', text: task.content, cache_control: {type: 'ephemeral'}}]}, {role: 'assistant', content: recorded}, result];
  const done = await answer(prepare({system, tools, metadata: meta('session-0001'), messages: turn2}), 'Done reading.');
  assert.equal(writes[1].session, undefined);
  assert.match(writes[1].prompt, /^CONTINUE THE TASK IN THIS CHAT/);
  assert.doesNotMatch(writes[1].prompt, /SYSTEM PROMPT|input_schema/);
  assert.match(writes[1].prompt, /export default a - 2/);
  assert.ok(writes[1].prompt.length < writes[0].prompt.length / 2, `${writes[1].prompt.length} vs ${writes[0].prompt.length}`);
  // Another Claude Code session in between: it starts with the full view, and so
  // does the first session's next turn, since the chat no longer continues it.
  await answer(prepare({system, tools, metadata: meta('session-0002'), messages: [{role: 'user', content: 'Another task.'}]}), 'Other.');
  assert.match(writes[2].prompt, /SYSTEM PROMPT/);
  // That full view says the chat's earlier task is not this one; the first session's own full view did not.
  assert.match(writes[2].prompt, /^NEW TASK\. Earlier messages in this chat belong to other tasks/);
  assert.doesNotMatch(writes[0].prompt, /NEW TASK/);
  const turn3 = [...turn2, {role: 'assistant', content: done.content}, {role: 'user', content: 'Now run the tests.'}];
  await answer(prepare({system, tools, metadata: meta('session-0001'), messages: turn3}), 'Running.');
  assert.match(writes[3].prompt, /SYSTEM PROMPT/);
  // A history that no longer extends what the chat saw (e.g. after native compaction): the full view.
  await answer(prepare({system, tools, metadata: meta('session-0001'), messages: [{role: 'user', content: 'Summary of earlier work. Continue.'}]}), 'Continuing.');
  assert.match(writes[4].prompt, /SYSTEM PROMPT/);
  assert.doesNotMatch(writes[4].prompt, /NEW TASK/);
  // Text-only side requests (titles, summaries) go tagged and make the next turn a full view.
  await answer(prepare({system, tools: [], tool_choice: {type: 'none'}, metadata: meta('session-0001'), messages: [{role: 'user', content: 'Title this.'}]}), 'A title');
  assert.equal(writes[5].session, 'session-0001.side');
  assert.equal(w.chat, null);
});
test('delta mode: a full view over the limit is refused only when no delta can go instead', async () => {
  const tool = (name, properties) => ({name, description: name + ' tool', input_schema: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false}});
  const tools = [tool('Read', {file_path: {type: 'string'}}), tool('Bash', {command: {type: 'string'}})];
  const system = 'SYSTEM PROMPT ' + 'x'.repeat(4000);
  const metadata = {user_id: JSON.stringify({session_id: 'session-0003'})};
  const task = {role: 'user', content: 'Explain /p/big.js.'};
  const w = Object.create(WhatsApp.prototype);
  const writes = [];
  Object.assign(w, {delta: true, chat: null, ready: true, bot: '867051314767696@bot', fallback: false, timeout: 1e6,
    child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const answer = async (request, text) => {
    const done = w.complete(request);
    await w.event({event: 'message', id: 'm' + writes.length, target: writes.at(-1).id, edit: 'full', message: {conversation: text}});
    return done;
  };
  const read = await answer(prepare({system, tools, metadata, messages: [task]}, 9000, false, undefined, {delta: true}),
    JSON.stringify({content: [{type: 'tool_use', name: 'Read', input: {file_path: '/p/big.js'}}]}));
  const big = Array.from({length: 240}, (_, i) => `${i + 1}\tconst value${i} = ${i};`).join('\n');
  const messages = [task, {role: 'assistant', content: read.content}, {role: 'user', content: [{type: 'tool_result', tool_use_id: read.content[0].id, content: big}]}];
  assert.throws(() => prepare({system, tools, metadata, messages}, 9000), /configured WhatsApp limit/);
  const second = prepare({system, tools, metadata, messages}, 9000, false, undefined, {delta: true});
  assert.ok(second.tooLong);
  await answer(second, 'It defines values.');
  assert.match(writes[1].prompt, /^CONTINUE THE TASK IN THIS CHAT/);
  // Another session's oversize full view cannot be sent as a delta.
  const other = prepare({system, tools, metadata: {user_id: JSON.stringify({session_id: 'session-0004'})}, messages}, 9000, false, undefined, {delta: true});
  await assert.rejects(w.complete(other), /configured WhatsApp limit/);
});
test('an unfenced Muse reply with * or _ is asked for once more inside a fence', async () => {
  const unified = text => ({richResponseMessage: {unifiedResponse: {data: Buffer.from(JSON.stringify({sections: [{view_model: {primitive: {__typename: 'GenAIMarkdownTextUXPrimitive', text}}}]})).toString('base64')}}});
  const w = Object.create(WhatsApp.prototype); const writes = [];
  Object.assign(w, {bot: '1807055946647697@bot', child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const r = prepare(body()); let resolved = null;
  w.pending = {id: 'outbound', request: r, messageIds: new Set(), repairCount: 0, resolve: x => {resolved = x}, reject: e => {throw e}};
  const call = JSON.stringify({content: [{type: 'tool_use', name: 'Read', input: {file_path: 'src/_x_.js'}}]});
  await w.event({event: 'message', id: 'a', target: 'root', edit: 'first', message: unified(call)});
  await w.event({event: 'message', id: 'b', target: 'root', edit: 'last', edit_target: 'a', message: {protocolMessage: {editedMessage: unified(call)}}});
  assert.equal(resolved, null);
  assert.equal(writes.length, 1); assert.match(writes[0].prompt, /fenced code block/);
  const fenced = '```\n' + JSON.stringify({content: [{type: 'tool_use', name: 'Read', input: {file_path: 'src/*x*.js'}}]}) + '\n```';
  await w.event({event: 'message', id: 'c', target: 'root', edit: 'first', message: unified(fenced)});
  await w.event({event: 'message', id: 'd', target: 'root', edit: 'last', edit_target: 'c', message: {protocolMessage: {editedMessage: unified(fenced)}}});
  assert.equal(resolved.content[0].input.file_path, 'src/*x*.js');
});
test('Muse as an agent: its reply is final when the agent reports it is online again', async () => {
  const unified = text => ({richResponseMessage: {unifiedResponse: {data: Buffer.from(JSON.stringify({sections: [{view_model: {primitive: {__typename: 'GenAIMarkdownTextUXPrimitive', text}}}]})).toString('base64')}}});
  const status = code => ({protocolMessage: {type: 'AI_METADATA_OPERATION', aiMetadataOperation: {hatchMetadataSync: {data:
    Buffer.from(JSON.stringify({version: 1, type: 'event', payload: {event: 'agent.status', payload: {activity_code: code, is_thread: true}}})).toString('base64')}}}});
  assert.equal(museActivity(status('online')), 'online');
  assert.equal(museActivity({conversation: 'online'}), undefined);
  const w = Object.create(WhatsApp.prototype); const writes = [];
  Object.assign(w, {bot: '1807055946647697@bot', museSettle: 0, child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const r = prepare(body()); let resolved = null;
  w.pending = {id: 'outbound', request: r, messageIds: new Set(), repairCount: 0, resolve: x => {resolved = x}, reject: e => {throw e}};
  const call = '```\n' + JSON.stringify({content: [{type: 'tool_use', name: 'Read', input: {file_path: 'src/x.js'}}]}) + '\n```';
  // Status events before the reply do not end it; the reply streams as first and inner edits.
  await w.event({event: 'message', id: 's1', target: 'root', edit: 'full', message: status('working')});
  await w.event({event: 'message', id: 's2', target: 'root', edit: 'full', message: status('online')});
  await w.event({event: 'message', id: 'a', target: 'root', edit: 'first', message: unified(call.slice(0, 20))});
  await w.event({event: 'message', id: 'b', target: 'root', edit: 'inner', edit_target: 'a', message: {protocolMessage: {editedMessage: unified(call)}}});
  await w.event({event: 'message', id: 's3', target: 'root', edit: 'full', message: status('working')});
  assert.equal(resolved, null);
  await w.event({event: 'message', id: 's4', target: 'root', edit: 'full', message: status('online')});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(resolved?.content[0].input.file_path, 'src/x.js');
  assert.equal(writes.length, 0);
  // A newer edit after "online" restarts the wait and is the text used.
  const r2 = prepare(body()); let second = null;
  w.museSettle = 20;
  w.pending = {id: 'o2', request: r2, messageIds: new Set(), repairCount: 0, resolve: x => {second = x}, reject: e => {throw e}};
  const other = call.replace('src/x.js', 'src/y.js');
  await w.event({event: 'message', id: 'c', target: 'root', edit: 'first', message: unified(call)});
  await w.event({event: 'message', id: 's5', target: 'root', edit: 'full', message: status('online')});
  await w.event({event: 'message', id: 'd', target: 'root', edit: 'inner', edit_target: 'c', message: {protocolMessage: {editedMessage: unified(other)}}});
  await w.event({event: 'message', id: 's6', target: 'root', edit: 'full', message: status('online')});
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(second?.content[0].input.file_path, 'src/y.js');
});
test('LLAMA and CLIPPY: the reply format is repeated after the request; titles and Muse are unchanged', () => {
  const w = Object.create(WhatsApp.prototype); const writes = [];
  Object.assign(w, {bot: '867051314767696@bot', fallback: false, child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const send = request => { const p = {request, messageIds: new Set()}; w.sendPrompt(p, 'PROMPT'); clearTimeout(p.timer); return writes.at(-1).prompt; };
  const sent = send(prepare(body()));
  assert.match(sent, /^PROMPT\n\nREPLY NOW to the CURRENT REQUEST above\./);
  assert.match(sent, /one tool call/);
  const title = prepare({model: 'meta-ai-whatsapp', max_tokens: 64, messages: [{role: 'user', content: 'Write a five-word title for this session.'}]});
  assert.equal(send(title), 'PROMPT', 'no tools: unchanged');
  w.bot = '1807055946647697@bot';
  assert.doesNotMatch(send(prepare(body())), /REPLY NOW/, 'Muse keeps its own frame');
});
test('Z30: one transport serves Muse beside Meta AI; replies route by bot and sends name their bot', async () => {
  const LLAMA = '867051314767696@bot', MUSE_JID = '1807055946647697@bot';
  const {mkdtemp} = await import('node:fs/promises'); const {tmpdir} = await import('node:os');
  const dir = await mkdtemp(tmpdir() + '/wa-z30-');
  const writes = [];
  const t = Object.assign(Object.create(SharedTransport.prototype), {instances: [], active: new Map(), chats: new Map(),
    child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const llama = new WhatsApp({stateDir: dir, transport: t, target: LLAMA, caps: 'none', fallback: false});
  const clippy = new WhatsApp({stateDir: dir, transport: t, target: LLAMA, fallback: false});
  const muse = new WhatsApp({stateDir: dir, transport: t, target: MUSE_JID});
  await t.dispatch({event: 'ready', bot: LLAMA, serving: [LLAMA, MUSE_JID]});
  assert.deepEqual([llama.bot, clippy.bot, muse.bot, llama.ready && clippy.ready && muse.ready], [LLAMA, LLAMA, MUSE_JID, true]);
  const results = {};
  const start = (w, name) => {
    const request = prepare({model: 'meta-ai-whatsapp', max_tokens: 64, messages: [{role: 'user', content: 'hello ' + name}]});
    const p = {request, messageIds: new Set(), repairCount: 0, resolve: x => { results[name] = x; }, reject: e => { results[name] = e; }};
    w.pending = p; w.sendPrompt(p, 'PROMPT ' + name); return p;
  };
  const text = s => ({conversation: JSON.stringify({content: [{type: 'text', text: s}]})});
  const pl = start(llama, 'llama'), pm = start(muse, 'muse');
  assert.deepEqual(writes.map(m => [m.bot, m.caps ?? null]), [[LLAMA, 'none'], [MUSE_JID, null]], 'each send names its bot; LLAMA declares no capabilities');
  // The Meta AI reply reaches the LLAMA request while the Muse request stays open.
  await t.dispatch({event: 'message', bot: LLAMA, id: 'a', target: pl.id, edit: 'full', message: text('from llama')});
  assert.equal(results.llama?.content?.[0].text, 'from llama');
  assert.equal(results.muse, undefined);
  // A send error names its request and reaches only that instance.
  await t.dispatch({event: 'error', id: pm.id, error: 'rate limited'});
  assert.match(results.muse?.message ?? '', /rate limited/);
  // LLAMA and CLIPPY share the Meta AI chat's delta state; Muse has its own.
  llama.lastOwner = 'session-a';
  assert.equal(clippy.lastOwner, 'session-a');
  assert.equal(muse.lastOwner, undefined);
  // CLIPPY sending next on that chat takes its replies, with the default capabilities.
  llama.pending = null;
  const pc = start(clippy, 'clippy');
  assert.equal(writes.at(-1).caps, undefined);
  await t.dispatch({event: 'message', bot: LLAMA, id: 'b', target: pc.id, edit: 'full', message: text('from clippy')});
  assert.equal(results.clippy?.content?.[0].text, 'from clippy');
  // Connection events reach every instance.
  await t.dispatch({event: 'disconnected'});
  assert.deepEqual([llama.ready, clippy.ready, muse.ready], [false, false, false]);
  // A transport that does not serve an instance's bot fails that instance at ready.
  const other = new WhatsApp({stateDir: dir, transport: t, target: '13135550002@s.whatsapp.net'});
  await t.dispatch({event: 'ready', bot: LLAMA, serving: [LLAMA, MUSE_JID]});
  assert.equal(other.ready, false);
  assert.match(other.status, /does not serve/);
  assert.equal(muse.ready, true);
});
test('Muse: WA_MUSE_MAX_WAIT_MS sets how long a working agent may hold a request', () => {
  assert.equal(museMaxWaitFrom({}), 540000);
  assert.equal(museMaxWaitFrom({WA_MUSE_MAX_WAIT_MS: '1500000'}), 1500000);
  assert.equal(museMaxWaitFrom({WA_MUSE_MAX_WAIT_MS: 'soon'}), 540000);
  assert.equal(museMaxWaitFrom({WA_MUSE_MAX_WAIT_MS: '0'}), 540000);
});
test('Muse: a working agent keeps the request open, and files claimed from its sandbox are asked for', async () => {
  const status = code => ({protocolMessage: {type: 'AI_METADATA_OPERATION', aiMetadataOperation: {hatchMetadataSync: {data:
    Buffer.from(JSON.stringify({version: 1, type: 'event', payload: {event: 'agent.status', payload: {activity_code: code}}})).toString('base64')}}}});
  const w = Object.create(WhatsApp.prototype);
  Object.assign(w, {bot: '1807055946647697@bot', timeout: 60, museMaxWait: 300, child: {stdin: {write: () => {}}}});
  const open = () => {
    const p = {id: 'o', request: prepare(body()), messageIds: new Set(), repairCount: 0, sentAt: Date.now(), resolve: () => {},
      reject: e => { p.rejected = e; }, rejected: null};
    p.timer = setTimeout(() => p.reject(new Error('timed out')), w.timeout);
    w.pending = p;
    return p;
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const signal = (id, code) => w.event({event: 'message', id, target: 'root', edit: 'full', message: status(code)});
  // Z28: one working signal holds the request until museMaxWait from the send. The agent
  // reports at the start and about two minutes in, then can be silent for minutes before it answers.
  let p = open();
  await wait(20);
  await signal('s0', 'working');
  await wait(180);
  assert.equal(p.rejected, null, 'still open 180 ms after one working signal (timeout 60 ms)');
  await wait(150);
  assert.match(p.rejected?.message ?? '', /timed out/, 'times out at museMaxWait from the send');
  clearTimeout(p.timer);
  // Z40: an agent that worked and goes idle without answering is asked once for its answer (after a
  // short grace); if it goes idle again without answering, the normal wait applies.
  const sent = [];
  w.child = {stdin: {write: line => sent.push(JSON.parse(line))}};
  w.museIdleGrace = 30;
  w.museMaxWait = 2000;
  w.timeout = 150;
  w.ready = true;
  p = open();
  p.id = 'first';
  await signal('s1', 'working');
  await wait(20);
  await signal('s2', 'online');
  await wait(60);
  assert.equal(p.rejected, null, 'idle after working: not a timeout');
  assert.equal(p.repairCount, 1, 'one repair requested');
  assert.match(sent.at(-1)?.text ?? JSON.stringify(sent.at(-1)), /stopped working without sending a reply/);
  await signal('s3', 'working');
  await wait(20);
  await signal('s4', 'online');
  await wait(200);
  assert.match(p.rejected?.message ?? '', /timed out/, 'idle again: the normal timeout');
  clearTimeout(p.timer);
  // An agent that goes idle without having worked on this prompt gets the normal wait, as before.
  p = open();
  await signal('s5', 'online');
  await wait(200);
  assert.match(p.rejected?.message ?? '', /timed out/, 'idle with no work: the normal timeout');
  clearTimeout(p.timer);

  // A final answer claiming a file no tool in the session wrote.
  const tools = ['Bash', 'Write'].map(name => ({name, description: name, input_schema: {type: 'object'}}));
  const messages = [{role: 'user', content: 'Implement /app/pipeline_parallel.py'},
    {role: 'assistant', content: [{type: 'tool_use', id: 'b1', name: 'Bash', input: {command: 'ls /app'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'b1', content: 'weights.pt'}]}];
  const claim = 'Done. /app/pipeline_parallel.py implements train_step_pipeline_afab; I created it and checked it.';
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages, tools});
  assert.equal(parseReply(claim, r, {matchedTurn: true}).content[0].text, claim, 'other bots: no check');
  r.sandboxBot = true;
  assert.throws(() => parseReply(claim, r, {matchedTurn: true}), /Nothing in this session has written \/app\/pipeline_parallel\.py.*Write call/);
  assert.equal(parseReply(claim, r, {matchedTurn: true, finalAttempt: true}).content[0].text, claim);
  const written = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, tools, messages: [...messages,
    {role: 'assistant', content: [{type: 'tool_use', id: 'w1', name: 'Write', input: {file_path: '/app/pipeline_parallel.py', content: 'x = 1\n'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'w1', content: 'File created'}]},
    {role: 'assistant', content: [{type: 'tool_use', id: 'b2', name: 'Bash', input: {command: 'python3 -c "import pipeline_parallel"'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'b2', content: ''}]}]});
  written.sandboxBot = true;
  assert.equal(parseReply(claim, written, {matchedTurn: true}).content[0].text, claim);
});
test('Muse is told its sandbox is not the project, and a task it starts there gets one repair', async () => {
  const unified = text => ({richResponseMessage: {unifiedResponse: {data: Buffer.from(JSON.stringify({sections: [{view_model: {primitive: {__typename: 'GenAIMarkdownTextUXPrimitive', text}}}]})).toString('base64')}}});
  const w = Object.create(WhatsApp.prototype); const writes = [];
  Object.assign(w, {bot: '1807055946647697@bot', child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const r = prepare(body()); let resolved = null, rejected = null;
  w.pending = {id: 'outbound', request: r, messageIds: new Set(), repairCount: 0, resolve: x => {resolved = x}, reject: e => {rejected = e}};
  // Muse's own task notice arrives on its own, not as a reply to the prompt.
  await w.event({event: 'message', id: 't', target: 'root', edit: 'full', message: {conversation: 'A task is waiting for your review.'}});
  assert.equal(writes.length, 1);
  assert.match(writes[0].prompt, /You started a task in your own environment/);
  assert.match(writes[0].prompt, /Your own code sandbox and tasks run on a different computer/);
  // Z23: every Muse tool request starts by asking for the session's next turn as text.
  assert.match(writes[0].prompt, /^This is a text-writing task, not a request to act\./);
  const fenced = '```\n' + JSON.stringify({content: [{type: 'tool_use', name: 'Read', input: {file_path: 'src/x.js'}}]}) + '\n```';
  await w.event({event: 'message', id: 'c', target: 'root', edit: 'first', message: unified(fenced)});
  await w.event({event: 'message', id: 'd', target: 'root', edit: 'last', edit_target: 'c', message: {protocolMessage: {editedMessage: unified(fenced)}}});
  assert.equal(resolved.content[0].input.file_path, 'src/x.js');
  // A second task after the repair fails the request at once instead of timing out.
  w.pending = {id: 'outbound2', request: r, messageIds: new Set(), repairCount: 1, resolve: x => {resolved = x}, reject: e => {rejected = e}};
  await w.event({event: 'message', id: 't2', target: 'root', edit: 'full', message: {conversation: 'A task is waiting for your review.'}});
  assert.match(rejected?.message ?? '', /own environment/);
  // Other bots, and other unmatched notices, are only logged.
  const m = Object.create(WhatsApp.prototype); const mw = [];
  Object.assign(m, {bot: '867051314767696@bot', child: {stdin: {write: line => mw.push(line)}}});
  m.pending = {id: 'o', request: r, messageIds: new Set(), repairCount: 0, resolve: () => {}, reject: e => {throw e}};
  await m.event({event: 'message', id: 't3', target: 'root', edit: 'full', message: {conversation: 'A task is waiting for your review.'}});
  assert.equal(mw.length, 0);
});
test('a bare tool_use object, alone, fenced after prose, or with a broken closing fence, is a tool call', () => {
  const tools = [{name: 'Read', description: 'Read', input_schema: {type: 'object', properties: {file_path: {type: 'string'}, offset: {type: 'number'}, limit: {type: 'number'}}, required: ['file_path'], additionalProperties: false}},
    {name: 'Grep', description: 'Grep', input_schema: {type: 'object', properties: {pattern: {type: 'string'}, path: {type: 'string'}}, required: ['pattern'], additionalProperties: false}}];
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'Find the bug'}], tools});
  const call = '{"type": "tool_use", "name": "Read", "input": {"file_path": "/testbed/a.py", "offset": 10, "limit": 50}}';
  const fence = '\x60\x60\x60';
  for (const text of [call, 'Let us read the code first.\n\n' + fence + '\n' + call + '\n' + fence,
    'We will use Grep.\n\n' + fence + '\n{"type": "tool_use", "name": "Grep", "input": {"pattern": "def f", "path": "/testbed"}}' + fence + '\n' + fence]) {
    const reply = parseReply(text, r, {matchedTurn: true});
    assert.equal(reply.content.length, 1); assert.equal(reply.content[0].type, 'tool_use');
  }
  // Two actions joined by prose stay ambiguous, and a text envelope is not rescued as a call.
  assert.throws(() => parseReply('First ' + call + ' then ' + call, r, {matchedTurn: true}));
});
test('a closing fence glued to the call line, and code shown before a read-only call, still give the call', () => {
  const tools = [{name: 'Read', description: 'Read', input_schema: {type: 'object', properties: {file_path: {type: 'string'}}, required: ['file_path'], additionalProperties: false}},
    {name: 'Grep', description: 'Grep', input_schema: {type: 'object', properties: {pattern: {type: 'string'}, path: {type: 'string'}}, required: ['pattern'], additionalProperties: false}},
    {name: 'Bash', description: 'Bash', input_schema: {type: 'object', properties: {command: {type: 'string'}}, required: ['command'], additionalProperties: false}}];
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'Fix the bug'}], tools});
  const fence = '\x60\x60\x60';
  const read = '{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/testbed/a.py"}}]}';
  const grep = '{"type": "tool_use", "name": "Grep", "input": {"pattern": "def f", "path": "/testbed"}}';
  const shown = 'The fix is to add one:\n' + fence + '\ndef f(x):\n    return x + 1\n' + fence + '\n';
  // The fence closes on the call's own line, prose and a speculative later call follow.
  const glued = 'To fix it we change f.\n\nFirst we read the file:\n' + fence + '\n' + read + fence +
    '\nThis shows f.\n\nThen we edit it:\n' + fence + 'json\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"sed -i s/a/b/ a.py"}}]}\n' + fence + '\n' + fence;
  assert.deepEqual(parseReply(glued, r, {matchedTurn: true}).content.map(block => [block.name, block.input]), [['Read', {file_path: '/testbed/a.py'}]]);
  // A change shown as plain code, then a bare read-only call with the same glued fence.
  const looked = parseReply(shown + 'Let us find f:\n' + fence + '\n' + grep + fence + '\n' + fence, r, {matchedTurn: true});
  assert.deepEqual(looked.content.map(block => block.name), ['Grep']);
  // After shown code only read-only calls pass, and a fenced EDIT frame is still an earlier action.
  assert.throws(() => parseReply(shown + 'Run it:\n' + fence + '\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"pytest"}}]}\n' + fence, r, {matchedTurn: true}));
  assert.throws(() => parseReply('Edit:\n' + fence + '\nEDIT r1 1 2\nx = 1\nEND\n' + fence + '\nThen:\n' + fence + '\n' + read + '\n' + fence, r, {matchedTurn: true}));
});
test('the first call still runs when a reply also holds an EDIT line, a role marker or a stray brace; repairs say what is wrong', () => {
  const tools = [{name: 'Read', description: 'Read', input_schema: {type: 'object', properties: {file_path: {type: 'string'}}, required: ['file_path'], additionalProperties: false}},
    {name: 'Grep', description: 'Grep', input_schema: {type: 'object', properties: {pattern: {type: 'string'}, path: {type: 'string'}}, required: ['pattern'], additionalProperties: false}},
    {name: 'Bash', description: 'Bash', input_schema: {type: 'object', properties: {command: {type: 'string'}}, required: ['command'], additionalProperties: false}}];
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'Fix the bug'}], tools});
  const fence = '\x60\x60\x60';
  const read = '{"type": "tool_use", "name": "Read", "input": {"file_path": "/testbed/a.py"}}';
  const grep = '{"type": "tool_use", "name": "Grep", "input": {"pattern": "def f", "path": "/testbed"}}';
  const names = reply => reply.content.map(block => block.name);
  // A bare call, then an imagined result, a planned EDIT frame and another call.
  const planned = 'We need f.\n\n' + fence + '\n' + read + fence + '\n\nAfter reading it we find f at line 3.\n\nEDIT r123 3 4\ndef f(x):\n    return x\nEND\n\n' + fence + '\n' + grep + fence;
  assert.deepEqual(names(parseReply(planned, r, {matchedTurn: true})), ['Read']);
  // The chat template's next role marker after the call, then an imagined next turn.
  assert.deepEqual(names(parseReply(grep + 'assistant\n\n{"type": "tool_use", "name": "Bash", "input": {"command": "pytest"}}', r, {matchedTurn: true})), ['Grep']);
  // One closing brace too many.
  assert.deepEqual(names(parseReply('Search:\n' + fence + '\n' + grep.slice(0, -1) + '}}\n' + fence + '\nThen we fix it.', r, {matchedTurn: true})), ['Grep']);
  // A TOML section shown as code is not JSON, so a read may follow it.
  assert.deepEqual(names(parseReply('Given:\n' + fence + '\n[tool.pylint.MASTER]\nignore-paths = ["^src/gen/.*$"]\n' + fence + '\nLet us read it:\n' + fence + '\n' + read + '\n' + fence, r, {matchedTurn: true})), ['Read']);
  // Repairs name the problem.
  const shown = 'The fix:\n' + fence + '\ndef f(x):\n    return x + 1\n' + fence + '\nTest it:\n' + fence + '\n{"type": "tool_use", "name": "Bash", "input": {"command": "pytest"}}\n' + fence;
  assert.throws(() => parseReply(shown, r, {matchedTurn: true}), /code you showed in a code block was not applied/);
  // Z21: a Write (or Edit) after shown code makes the change itself.
  const tools2 = [...tools, {name: 'Write', description: 'Write', input_schema: {type: 'object', properties: {file_path: {type: 'string'}, content: {type: 'string'}}, required: ['file_path', 'content'], additionalProperties: false}}];
  const r2 = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'Write extract.js'}], tools: tools2});
  const write = 'The program:\n' + fence + '\nconst fs = require("fs");\n' + fence + '\nHere is how we create it:\n' + fence + '\n{"type":"tool_use","name":"Write","input":{"file_path":"/app/extract.js","content":"const fs = require(\\"fs\\");\\n"}}\n' + fence;
  assert.deepEqual(names(parseReply(write, r2, {matchedTurn: true})), ['Write']);
  assert.throws(() => parseReply('{"content":[{"type":"tool_use","name":"Test","input":{"test_command":"pytest"}}]}', r, {matchedTurn: true}),
    /tool that does not exist \("Test"\)\. The tools are Read, Grep, Bash\. Run commands and tests with Bash/);
  assert.throws(() => parseReply('{"content":[{"type":"tool_use","name":"Bash","input":{"command":"echo "done""}}]}', r, {matchedTurn: true}), /unescaped double quotes/);
});
test('a WRITE frame writes a whole file without JSON escaping, as the reply\'s first action', () => {
  const schema = props => ({type: 'object', properties: props, required: Object.keys(props), additionalProperties: false});
  const tools = [{name: 'Read', description: 'Read', input_schema: schema({file_path: {type: 'string'}})},
    {name: 'Write', description: 'Write', input_schema: schema({file_path: {type: 'string'}, content: {type: 'string'}})},
    {name: 'Bash', description: 'Bash', input_schema: schema({command: {type: 'string'}})}];
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'Write the server'}], tools});
  const fence = '\x60\x60\x60';
  const code = 'import os\n\nclass App:\n    def __init__(self):\n        self.name = "app"\n';
  const write = reply => parseReply(reply, r, {matchedTurn: true}).content.map(block => [block.name, block.input]);
  const expected = [['Write', {file_path: '/app/server.py', content: code}]];
  // Bare, with the file in a fence (quotes and __init__ need no escaping).
  assert.deepEqual(write('WRITE /app/server.py\n' + fence + 'python\n' + code.trimEnd() + '\n' + fence + '\nEND'), expected);
  // After prose and shown code, unfenced lines, with a planned next step after END.
  assert.deepEqual(write('The server:\n' + fence + '\nclass App: pass\n' + fence + "\nLet's create it:\nWRITE /app/server.py\n" + code + 'END\nThen we run it:\n' +
    fence + '\n{"type":"tool_use","name":"Bash","input":{"command":"python /app/server.py"}}\n' + fence), expected);
  // The whole reply in one fence, the file in an inner fence.
  assert.deepEqual(write(fence + '\nWRITE /app/server.py\n' + fence + 'python\n' + code + fence + '\nEND\n' + fence), expected);
  // A call before the frame is the first action.
  assert.deepEqual(write('{"type":"tool_use","name":"Read","input":{"file_path":"/app/a.py"}}\n\nWRITE /app/server.py\n' + code + 'END').map(([name]) => name), ['Read']);
  // A later standalone END with no new header: the frame boundary is ambiguous.
  assert.throws(() => write('WRITE /app/notes.txt\nfirst\nEND\nsecond\nEND'), /one WRITE frame/);
  // Without a Write tool the frame is not a call.
  const noWrite = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'x'}], tools: tools.filter(tool => tool.name !== 'Write')});
  assert.throws(() => parseReply('WRITE /app/server.py\n' + code + 'END', noWrite, {matchedTurn: true}));
  // A Write call broken by escaping is pointed at the frame.
  assert.throws(() => write('{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"/app/a.py","content":"x = "a"\n"}}]}'), /WRITE path, then the file's lines/);
});
test('Z32: the latest tool result image is attached; older ones and WA_IMAGES=0 keep the text note', () => {
  const tools = ['Read', 'Bash'].map(name => ({name, description: name, input_schema: {type: 'object'}}));
  const png = () => ({type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo='}});
  const messages = [{role: 'user', content: 'What does the picture show?'},
    {role: 'assistant', content: [{type: 'tool_use', id: 'r1', name: 'Read', input: {file_path: '/app/code.png'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'r1', content: [png()]}]}];
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages, tools});
  assert.deepEqual(r.image, {media_type: 'image/png', data: 'iVBORw0KGgo='});
  assert.match(r.prompt, /\[image\/png: attached to this WhatsApp message\. Look at the image\.\]/);
  assert.doesNotMatch(r.prompt, /iVBORw0KGgo/);
  // A turn later the image is history: not attached again.
  const later = [...structuredClone(messages), {role: 'assistant', content: [{type: 'tool_use', id: 'b1', name: 'Bash', input: {command: 'ls'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'b1', content: 'code.png'}]}];
  const r2 = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: later, tools});
  assert.equal(r2.image, undefined);
  assert.match(r2.prompt, /\[image\/png from an earlier turn, not sent again\. Read the file again to see it\.\]/);
  process.env.WA_IMAGES = '0';
  try {
    const fresh = messages.map(m => m.role === 'user' && Array.isArray(m.content) ? {...m, content: [{...m.content[0], content: [png()]}]} : m);
    const off = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: fresh, tools});
    assert.equal(off.image, undefined);
    assert.match(off.prompt, /\[image\/png omitted/);
  } finally { delete process.env.WA_IMAGES; }
});
test('an image or PDF in a tool result becomes a text note; a user image is still refused', () => {
  const tools = ['Read', 'Bash'].map(name => ({name, description: name, input_schema: {type: 'object'}}));
  const image = {type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo='}};
  const pdf = {type: 'document', source: {type: 'base64', media_type: 'application/pdf', data: 'JVBERi0='}};
  const messages = [{role: 'user', content: 'What does the document show?'},
    {role: 'assistant', content: [{type: 'tool_use', id: 'r1', name: 'Read', input: {file_path: '/app/doc.pdf'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'r1', content: [pdf]}]}];
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages, tools});
  assert.match(r.prompt, /\[application\/pdf omitted: this model receives text only/);
  assert.equal(r.image, undefined);
  assert.doesNotMatch(r.prompt, /JVBERi0/);
  assert.throws(() => prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: [image]}], tools}), /Unsupported content type: image/);
});
test('a later call missing its type in a tool-call reply is still a call', () => {
  const tools = ['Write', 'Bash'].map(name => ({name, description: name, input_schema: {type: 'object'}}));
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'Check it'}], tools});
  const write = {type: 'tool_use', name: 'Write', input: {file_path: '/tmp/t.py', content: 'print(1)\n'}};
  const reply = parseReply(JSON.stringify({content: [write, {name: 'Bash', input: {command: 'python /tmp/t.py'}}]}), r, {matchedTurn: true});
  assert.deepEqual(reply.content.map(block => [block.type, block.name]), [['tool_use', 'Write'], ['tool_use', 'Bash']]);
  // Not for an unknown name, and not when no block is marked as a call.
  assert.throws(() => parseReply(JSON.stringify({content: [write, {name: 'Deploy', input: {}}]}), r, {matchedTurn: true}), /unknown content block/);
  assert.throws(() => parseReply(JSON.stringify({content: [{name: 'Bash', input: {command: 'ls'}}]}), r, {matchedTurn: true}));
});
test('a bare call is a call even when the reply repeats it as an envelope further down', () => {
  const tools = ['Read', 'Edit'].map(name => ({name, description: name, input_schema: {type: 'object'}}));
  const r = prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, messages: [{role: 'user', content: 'Fix is_zero'}], tools});
  const fence = '\x60\x60\x60';
  const text = 'We need the definition first.\n\n' + fence + '\n{"type": "tool_use", "name": "Read", "input": {"file_path": "sympy/core/expr.py"}}' + fence +
    '\n\nThen we can edit it.\n\n' + fence + 'json\n{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"sympy/core/expr.py"}}]}' + fence + '\n' + fence;
  assert.deepEqual(parseReply(text, r, {matchedTurn: true}).content.map(block => [block.name, block.input.file_path]), [['Read', 'sympy/core/expr.py']]);
});
test('an answer a reminder rejected stands when the repair is unusable', async () => {
  const tools = ['Read', 'Bash'].map(name => ({name, description: name, input_schema: {type: 'object'}}));
  const w = Object.create(WhatsApp.prototype);
  const writes = [];
  Object.assign(w, {delta: false, chat: null, ready: true, bot: '867051314767696@bot', fallback: false, timeout: 1e6,
    child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const send = text => w.event({event: 'message', id: 'm' + writes.length, target: writes.at(-1).id, edit: 'full', message: {conversation: text}});
  const answer = 'The hash of a field changes when it is assigned to a model class, because __hash__ includes the model. Reverting that change makes the hash depend only on the creation counter again, which keeps dict keys stable.';
  const request = prepare({tools, messages: [{role: 'user', content: 'Field.__hash__() changes when a field is assigned to a model class.'}]});
  const done = w.complete(request);
  await send(answer);
  assert.match(writes.at(-1).prompt, /Nothing in this project has been opened yet/);
  await send('{"type": "tool_use", "name": "Test", "input": {"test_path": "tests/model_fields"}}');
  const result = await done;
  assert.equal(result.content[0].text, answer);
  // A reply that was a protocol error to begin with still fails after an unusable repair.
  const second = prepare({tools, messages: [{role: 'user', content: 'Run the model field tests.'}]});
  const failed = w.complete(second);
  await send('{"content":[{"type":"tool_use","name":"Test"');
  await send('{"type": "tool_use", "name": "Test", "input": {}}');
  await assert.rejects(failed);
});
test('deleting a bot chat goes to the transport for that bot, resets the chat state, and is refused mid-request', async () => {
  const writes = [];
  const t = Object.assign(Object.create(SharedTransport.prototype), {instances: [], active: new Map(), chats: new Map(),
    child: {stdin: {write: line => writes.push(JSON.parse(line))}}});
  const {mkdtemp} = await import('node:fs/promises'); const {tmpdir} = await import('node:os');
  const dir = await mkdtemp(tmpdir() + '/wa-del-');
  const muse = new WhatsApp({stateDir: dir, transport: t, target: '1807055946647697@bot'});
  await t.dispatch({event: 'ready', bot: '1807055946647697@bot', serving: ['1807055946647697@bot']});
  muse.lastOwner = 'old-session'; muse.chat = {owner: 'old-session', seen: 4, hash: 'h'};
  const done = muse.deleteChat();
  assert.equal(writes.at(-1).op, 'delete_chat'); assert.equal(writes.at(-1).bot, '1807055946647697@bot');
  await t.dispatch({event: 'chat_deleted', id: writes.at(-1).id, bot: '1807055946647697@bot'});
  await done;
  assert.equal(muse.chat, null); assert.equal(muse.lastOwner, undefined);
  const failing = muse.deleteChat();
  await t.dispatch({event: 'error', id: writes.at(-1).id, error: 'delete chat: no app state keys'});
  await assert.rejects(failing, /no app state keys/);
  muse.pending = {id: 'x'};
  await assert.rejects(muse.deleteChat(), /request is running/);
});
test('Z32: a compaction request over 1 MB is trimmed for WhatsApp, not refused with a 413', async () => {
 let sent;
 await withServer(async base => {
  const out = n => 'x'.repeat(60000) + ' output ' + n;
  const messages = [{role:'user',content:'Fix the build.'}];
  for (let n = 0; n < 24; n++) {
   messages.push({role:'assistant',content:[{type:'tool_use',id:'toolu_' + n,name:'Bash',input:{command:'make ' + n}}]});
   messages.push({role:'user',content:[{type:'tool_result',tool_use_id:'toolu_' + n,content:out(n)}]});
  }
  messages.push({role:'user',content:'Your task is to create a detailed summary of the conversation so far.'});
  const res = await fetch(base + '/v1/messages', {method:'POST', headers:{'content-type':'application/json','x-api-key':'test-key','x-claude-code-request-class':'compaction'},
   body: JSON.stringify({model:'meta-ai-whatsapp', max_tokens:1024, messages, tools:[], tool_choice:{type:'none'}})});
  assert.ok(JSON.stringify(messages).length > 1024 * 1024);
  assert.equal(res.status, 200);
  assert.ok(sent.length <= 60000);
 }, async r => { sent = r.prompt; return parseReply('<summary>Fixing the build.</summary>', r, {matchedTurn:true}); });
});
test('Z32: a compaction request whose transcript holds a large written file is trimmed to fit, not refused', () => {
 const program = Array.from({length: 900}, (_, i) => `int f${i}(int x) { return x * ${i} + ${i % 7}; }`).join('\n');
 const messages = [{role:'user',content:'Write an interpreter in /app/vm.c and run it.'},
  {role:'assistant',content:[{type:'tool_use',id:'w1',name:'Write',input:{file_path:'/app/vm.c',content:program}}]},
  {role:'user',content:[{type:'tool_result',tool_use_id:'w1',content:'File created successfully at: /app/vm.c'}]},
  {role:'assistant',content:[{type:'tool_use',id:'b1',name:'Bash',input:{command:'gcc /app/vm.c -o /app/vm && /app/vm'}}]},
  {role:'user',content:[{type:'tool_result',tool_use_id:'b1',content:'ok'}]},
  {role:'user',content:'Your task is to create a detailed summary of the conversation so far.'}];
 assert.ok(program.length > 30000);
 const body = () => ({model:'meta-ai-whatsapp',max_tokens:1024,messages:structuredClone(messages),tools:[],tool_choice:{type:'none'}});
 const r = prepare(body(), 30000, false, undefined, {compactionSummary:true});
 assert.ok(r.prompt.length <= 30000);
 assert.match(r.prompt, /characters omitted to fit the WhatsApp limit; the file holds them/);
 assert.match(r.prompt, /gcc \/app\/vm\.c/);
 // An ordinary request is not trimmed this way.
 assert.throws(() => prepare({...body(), tools:[{name:'Bash',description:'Bash',input_schema:{type:'object'}}], tool_choice:{type:'auto'}}, 30000), /Context is \d+ characters/);
});
test('Z35: a usage-limit notice fails the pending request at once with a 429 that quotes it', async () => {
  const unified = text => ({richResponseMessage: {unifiedResponse: {data: Buffer.from(JSON.stringify({sections: [{view_model: {primitive: {__typename: 'GenAIMarkdownTextUXPrimitive', text}}}]})).toString('base64')}}});
  for (const bot of ['1807055946647697@bot', '867051314767696@bot']) {
    const w = Object.create(WhatsApp.prototype);
    Object.assign(w, {bot, child: {stdin: {write: () => {}}}});
    let rejected = null;
    w.pending = {id: 'outbound', request: prepare(body()), messageIds: new Set(), repairCount: 0, resolve: () => {}, reject: e => {rejected = e}};
    await w.event({event: 'message', id: 'n', target: 'root', edit: 'full',
      message: unified("You've reached your weekly usage limit. To learn more, visit https://muse.ai/subscriptions")});
    assert.equal(rejected?.status, 429);
    assert.match(rejected.message, /says: You've reached your weekly usage limit/);
  }
  // Any other unmatched notice is still only logged.
  const w = Object.create(WhatsApp.prototype); let rejected = null;
  Object.assign(w, {bot: '867051314767696@bot', child: {stdin: {write: () => {}}}});
  w.pending = {id: 'o', request: prepare(body()), messageIds: new Set(), repairCount: 0, resolve: () => {}, reject: e => {rejected = e}};
  await w.event({event: 'message', id: 'n2', target: 'root', edit: 'full', message: {conversation: 'Your limit on images resets tomorrow.'}});
  assert.equal(rejected, null);
});
test('Z36: a compaction request of many small steps drops the oldest turns to a trail of their tool calls', () => {
 const messages = [{role:'user',content:'Build CompCert in /tmp/CompCert and install ccomp.'}];
 for (let n = 0; n < 300; n++) {
  messages.push({role:'assistant',content:[{type:'tool_use',id:'b' + n,name:'Bash',input:{command:`make -C /tmp/CompCert step${n} 2>&1 | tail -20`}}]});
  messages.push({role:'user',content:[{type:'tool_result',tool_use_id:'b' + n,content:`step ${n}: ` + 'compiled module ok; '.repeat(18)}]});
 }
 messages.push({role:'user',content:'Your task is to create a detailed summary of the conversation so far.'});
 const r = prepare({model:'meta-ai-whatsapp',max_tokens:1024,messages,tools:[],tool_choice:{type:'none'}}, 60000, false, undefined, {compactionSummary:true});
 assert.ok(r.prompt.length <= 60000, String(r.prompt.length));
 assert.match(r.prompt, /Earlier turns omitted to fit the WhatsApp limit/);
 assert.match(r.prompt, /Their last tool calls:\\nBash: make -C \/tmp\/CompCert step\d+ /);
 assert.match(r.prompt, /Build CompCert in \/tmp\/CompCert/);
 assert.match(r.prompt, /step 299: compiled module ok/);
});
test('Z38: a Muse reply sent as a code element (GenAICodeUXPrimitive) is read, and its fence unwrapped', () => {
  const data = sections => Buffer.from(JSON.stringify({response_id: 'r', sections})).toString('base64');
  const code = (content, language = 'json') => ({view_model: {__typename: 'GenAISingleLayoutViewModel', primitive: {__typename: 'GenAICodeUXPrimitive', code_blocks: [{content, type: 'default'}], language}}});
  const call = '{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls /tmp"}}]}';
  const message = {richResponseMessage: {unifiedResponse: {data: data([code(call)])}}};
  assert.equal(extractText(message, true), call);
  assert.equal(extractText({protocolMessage: {editedMessage: message}}, true), call);
  assert.equal(mayBeRewritten(message), false);
  // Text and code together keep the code fenced, so a reply's prose and its call stay apart.
  const mixed = {richResponseMessage: {unifiedResponse: {data: data([
    {view_model: {__typename: 'GenAISingleLayoutViewModel', primitive: {__typename: 'GenAIMarkdownTextUXPrimitive', text: 'Listing the files.'}}},
    code('def f():\n    return 1\n', 'python')])}}};
  assert.equal(extractText(mixed, true), 'Listing the files.\n\n```python\ndef f():\n    return 1\n```');
});
