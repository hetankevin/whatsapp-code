import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadProjectContext } from '../src/project-context.mjs';
import { prepare, parseReply } from '../src/protocol.mjs';
import { testCommand, namedTestCommand, nameFilter, failureTitles, failureReport } from '../src/failed-tests.mjs';
import { WhatsApp } from '../src/whatsapp.mjs';

test('project context identifies the real directory and loads only instruction contents', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wa-context-'));
  try {
    await writeFile(path.join(dir,'AGENTS.md'),'Run node --test. Keep the public API.');
    await writeFile(path.join(dir,'.env'),'SECRET_CONTENT_SHOULD_NOT_LOAD');
    const context = await loadProjectContext(dir);
    assert.ok(context.includes('Run node --test.'));
    assert.ok(context.includes(path.basename(dir)));
    assert.ok(!context.includes('SECRET_CONTENT_SHOULD_NOT_LOAD'));
    await writeFile(path.join(dir,'CLAUDE.md'),'x'.repeat(16001));
    await assert.rejects(loadProjectContext(dir), /nothing was truncated/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

function transportFixture(tools = [], request = prepare({tools, system:'Use this project.', messages:[{role:'user',content:'hello'}]})) {
  const w = Object.create(WhatsApp.prototype);
  const writes=[];let resolved, rejected;
  w.child = {stdin:{write:line=>writes.push(JSON.parse(line))}};
  w.generationRetryDelays = [0, 0];
  w.pending = {id:'original',request,prompt:request.prompt,messageIds:new Set(),repairCount:0,
    resolve:value=>{resolved=value},reject:error=>{rejected=error}};
  return {w,request,writes,get resolved(){return resolved},get rejected(){return rejected}};
}
test('one format repair can recover a reply; old message targets cannot complete it', async () => {
  const f=transportFixture();
  await f.w.event({event:'message',id:'bad',target:'original',edit:'full',message:{conversation:'{broken json'}});
  assert.equal(f.writes.length,1);assert.notEqual(f.writes[0].id,'original');
  assert.ok(f.writes[0].prompt.endsWith(f.request.prompt));
  assert.doesNotMatch(f.writes[0].prompt, /broken json/);
  const valid=JSON.stringify({request_id:f.request.requestId,content:[{type:'text',text:'hello'}]});
  await f.w.event({event:'message',id:'late',target:'original',edit:'full',message:{conversation:valid}});
  assert.equal(f.resolved,undefined);
  await f.w.event({event:'message',id:'fixed',target:f.writes[0].id,edit:'full',message:{conversation:valid}});
  assert.equal(f.resolved.content[0].text,'hello');
});
test('format repair is bounded', async () => {
  const f=transportFixture();
  await f.w.event({event:'message',id:'bad',target:'original',edit:'full',message:{conversation:'{not json'}});
  await f.w.event({event:'message',id:'stillbad',target:f.writes[0].id,edit:'full',message:{conversation:'{still not json'}});
  assert.equal(f.writes.length,1);assert.match(f.rejected.message,/JSON/);
});

test('a Meta AI generation failure retries the current prompt twice, after a pause by default', async () => {
  const f = transportFixture();
  const message = (target, conversation) => f.w.event({event:'message',id:target + '-reply',
    target,edit:'full',message:{conversation}});
  const failure = 'There was a problem generating a response. Please try again later.';
  await message('original', failure);
  assert.equal(f.writes.length, 1);
  const [{id, prompt}] = f.writes;
  assert.equal(prompt, f.request.prompt);
  assert.notEqual(id, 'original');
  await f.w.event({event:'error',id:'original',error:'late transport error'});
  await message('original', 'late successful reply');
  assert.equal(f.rejected, undefined);
  assert.equal(f.resolved, undefined);
  await message(id, failure);
  assert.equal(f.rejected, undefined);
  assert.equal(f.writes.length, 2);
  assert.equal(f.writes[1].prompt, f.request.prompt);
  await message(f.writes[1].id, failure);
  assert.equal(f.rejected.status, 503);
  assert.match(f.rejected.message, /WhatsApp Meta AI could not generate a response/);
  assert.equal(f.writes.length, 2);
  // By default the retries wait (10 s, then 25 s); a short pause here.
  const paused = transportFixture();
  paused.w.generationRetryDelays = [30, 30];
  await paused.w.event({event:'message',id:'f1',target:'original',edit:'full',message:{conversation:failure}});
  assert.equal(paused.writes.length, 0);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(paused.writes.length, 1);

  const other = transportFixture();
  await other.w.event({event:'message',id:'failed',target:'original',edit:'full',message:{conversation:'Something went wrong. Please try again.'}});
  assert.equal(other.writes.length, 1, 'the generic Meta AI error is retried, not returned as an answer');
  assert.equal(other.resolved, undefined);

  const recovered = transportFixture();
  await recovered.w.event({event:'message',id:'failed',target:'original',edit:'full',message:{conversation:failure}});
  await recovered.w.event({event:'message',id:'success',target:recovered.writes[0].id,
    edit:'full',message:{conversation:'OK'}});
  assert.equal(recovered.resolved.content[0].text, 'OK');
});

test('a matched final WhatsApp answer can be ordinary text', async () => {
  const f = transportFixture();
  const answer = 'A faster bound uses preprocessing.\n\nThe details depend on the computation model.';
  const event = (id, target, edit, text, edit_target) => ({
    event:'message', id, target, edit, edit_target, message:{extendedTextMessage:{text}}
  });
  await f.w.event(event('late', 'old-turn', 'full', answer));
  await f.w.event(event('partial', 'original', 'first', 'A faster bound'));
  assert.equal(f.resolved, undefined);
  await f.w.event(event('final', undefined, 'last', answer, 'partial'));
  assert.deepEqual(f.resolved.content, [{type:'text',text:answer}]);
  assert.equal(f.resolved.stop_reason, 'end_turn');
  assert.equal(f.writes.length, 0);

  const body = {messages:[{role:'user',content:'Question'}]};
  const request = prepare(body);
  assert.throws(() => parseReply(answer, request), /protocol JSON/);
  assert.throws(() => parseReply('Here is the tool: {"type":"tool_use"', request, {matchedTurn:true}), /protocol JSON/);
  const textOnly = prepare({...body,tool_choice:{type:'none'}});
  assert.throws(() => parseReply(answer, textOnly), /does not match/);
  const json = '{"type":"tool_use","name":"Edit","input":{}}';
  assert.deepEqual(parseReply(json, textOnly, {matchedTurn:true}).content, [{type:'text',text:json}]);
  const required = prepare({...body,tool_choice:{type:'any'}});
  assert.throws(() => parseReply(answer, required, {matchedTurn:true}), /protocol JSON/);
  assert.throws(() => parseReply(answer, {...f.request,editFiles:['/fixture.js']}, {matchedTurn:true}), /protocol JSON/);
});

test('reply repair covers malformed envelopes and tool arguments without consuming the context budget', async () => {
  const read = {name:'Read',input_schema:{
    type:'object',required:['file_path'],properties:{file_path:{type:'string'}}
  }};
  const fence = '\x60'.repeat(3);
  const answer = '[Guide](https://example.invalid)\n\n' + fence + 'js\nlet result = 1;\n' + fence;
  for (const text of [
    fence + 'json\n{incomplete',
    'Proposed edit:\nEDIT nonce toolu_read 1 1\nsource',
    '{"content":[{"type":"tool_use","name":"Read","input":{"file_path":1}}]}',
    '{"content":[{"type":"tool_use","name":"Unknown","input":{}}]}',
    ''
  ]) {
    const f = transportFixture([read]);
    const event = (id, target, text) => ({event:'message',id,target,edit:'last',message:{conversation:text}});
    await f.w.event(event('bad', 'original', text));
    assert.equal(f.resolved, undefined);
    assert.equal(f.writes.length, 1);
    await f.w.event(event('valid', f.writes[0].id, answer));
    assert.deepEqual(f.resolved.content, [{type:'text',text:answer}]);
  }

  const f = transportFixture([read]);
  f.request.maxChars = f.request.prompt.length + 1200;
  await f.w.event({event:'message',id:'large',target:'original',edit:'last',
    message:{conversation:'{"content":' + 'x'.repeat(4000)}});
  assert.equal(f.writes.length, 1);
  assert.ok(f.writes[0].prompt.includes(f.request.prompt));
  assert.ok(f.writes[0].prompt.length <= f.request.maxChars);
});

test('the current user turn stays visible after prior tasks and tool results', () => {
  const messages = [
    {role:'user',content:'Fix the old task.'},
    {role:'assistant',content:[{type:'text',text:'The old task is in progress.'}]},
    {role:'user',content:'Explain the new topic.'},
    {role:'user',content:[{type:'text',text:'<system-reminder>Keep context.</system-reminder>'}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'read',content:'Old file text.'}]}
  ];
  const payload = choice => JSON.parse(prepare({messages,tool_choice:{type:choice}}).prompt.split('CURRENT REQUEST:\n')[1]);
  assert.equal(payload('auto').current_request, 'Explain the new topic.');
  assert.equal(payload('auto').messages[0].content, 'Fix the old task.');
  assert.equal(payload('none').current_request, undefined);
  assert.equal(payload('none').messages[2].content, 'Explain the new topic.');
});

test('a matched reply without an answer gets one repair', async () => {
  const reply = (id, target, body) => ({
    event:'message', id, target, edit:'full', message:{conversation:JSON.stringify(body)}
  });
  for (const invalid of [{}, {content:[]}, {content:[{type:'text',text:'  '}]}]) {
    const f = transportFixture();
    await f.w.event(reply('empty', 'original', invalid));
    assert.equal(f.writes.length, 1);
    assert.equal(f.rejected, undefined);
    await f.w.event(reply('fixed', f.writes[0].id, {content:[{type:'text',text:'I am here.'}]}));
    assert.equal(f.resolved.content[0].text, 'I am here.');
  }

  const f = transportFixture();
  await f.w.event(reply('empty', 'original', {content:[]}));
  await f.w.event(reply('still-empty', f.writes[0].id, {content:[]}));
  assert.equal(f.writes.length, 1);
  assert.match(f.rejected.message, /no content/);
});

test('stale IDs get one fresh prompt and ID-free calls still require a matched WhatsApp turn', async () => {
  const f = transportFixture([{name: 'Grep', input_schema: {
    type: 'object', properties: {pattern: {type: 'string'}}, required: ['pattern']
  }}]);
  const old = JSON.stringify({request_id: 'old', content: [{type: 'text', text: 'STALE PAYLOAD'}]});
  const fresh = JSON.stringify({content: [{type: 'tool_use', name: 'Grep', input: {pattern: 'SessionCache'}}]});
  const event = (id, target, conversation) => f.w.event({event: 'message', id, target, edit: 'full', message: {conversation}});

  assert.throws(() => parseReply(fresh, f.request), /does not match/);
  await event('old-turn', 'unrelated', fresh);
  assert.equal(f.resolved, undefined);
  assert.equal(f.writes.length, 0);
  await event('stale', 'original', old);
  assert.equal(f.resolved, undefined);
  assert.equal(f.writes.length, 1);
  assert.ok(f.writes[0].prompt.includes(f.request.prompt + '\n\nREPLY NOW'), 'the request, then the Z29 reminder');
  assert.doesNotMatch(f.writes[0].prompt, /STALE PAYLOAD/);
  await event('late', 'original', fresh);
  assert.equal(f.resolved, undefined);
  await event('fresh', f.writes[0].id, fresh);
  assert.equal(f.resolved.content[0].name, 'Grep');
  assert.deepEqual(f.resolved.content[0].input, {pattern: 'SessionCache'});

  const repeated = transportFixture();
  const reply = target => repeated.w.event({event: 'message', id: target + '-reply', target, edit: 'full', message: {conversation: old}});
  await reply('original');
  await reply(repeated.writes[0].id);
  assert.equal(repeated.writes.length, 1);
  assert.match(repeated.rejected.message, /does not match/);
});

test('old sessions omit the stock attribution reminder and keep other context', () => {
  const stock = `<system-reminder>
Attribution for git commits and pull requests you create from here on (this replaces Claude Code's own earlier attribution guidance, such as a previous copy of this reminder; the user's own instructions about these lines, such as a CLAUDE.md or memory rule, take precedence over this reminder, but do not add attribution lines this reminder leaves out):
- End git commit messages with:
Co-Authored-By: Claude Code <noreply@anthropic.com>
- End pull request descriptions with:
🤖 Generated with [Claude Code](https://claude.com/claude-code)
</system-reminder>
`;
  const custom = '<system-reminder>Use the repository commit conventions.</system-reminder>';
  const task = {type:'text',text:'Fix the bug.'};
  const reminder = {type:'text',text:stock};
  const bash = {type:'tool_use',id:'bash',name:'Bash',input:{command:'example'}};
  const output = {type:'tool_result',tool_use_id:'bash',is_error:false,content:stock};
  const messages = [
    {role:'user',content:[task, reminder, {type:'text',text:custom}]},
    {role:'assistant',content:[bash]},
    {role:'user',content:[output]},
    {role:'user',content:[reminder]}
  ];
  const payload = snapshot => JSON.parse(prepare({messages}, 60000, snapshot).prompt.split('CURRENT REQUEST:\n')[1]);
  // The long tool output is kept verbatim, as a plain section referenced from the transcript.
  assert.deepEqual(payload(false).messages, [
    {role:'user',content:'[See current_request below.]'},
    {role:'assistant',content:[bash]},
    {role:'user',content:[{...output, content:'[shown above as OUTPUT 1]'}]}
  ]);
  assert.ok(prepare({messages}).prompt.includes('=== OUTPUT 1 ===\n' + stock));
  assert.deepEqual(payload(false).current_request, [task, {type:'text',text:custom}]);
  assert.deepEqual(payload(true).task, [task, {type:'text',text:custom}]);
});

test('a failed filtered Grep gets one native retry with the original scope', () => {
  const tools = [{name:'Grep',input_schema:{type:'object',required:['pattern','path']}}];
  const input = {pattern:'baseConfig',path:'lib',glob:'*_/_.js',output_mode:'content'};
  const call = {type:'tool_use',id:'original-search',name:'Grep',input};
  const result = {type:'tool_result',tool_use_id:call.id,content:[{type:'text',text:'No matches found'}]};
  const user = block => ({role:'user',content:[block]});
  const assistant = block => ({role:'assistant',content:[block]});
  const messages = [{role:'user',content:'Find the relevant config.'}, assistant(call), user(result)];
  const [retry] = prepare({tools,messages}).localResult.content;
  assert.equal(retry.name,'Grep');
  assert.deepEqual(retry.input,{pattern:'baseConfig',path:'lib',output_mode:'content'});
  assert.equal(call.input.glob,'*_/_.js');
  assert.equal(prepare({tools,messages:[...messages, assistant(retry), user({
    ...result,tool_use_id:retry.id
  })]}).localResult, undefined);
  assert.equal(prepare({tools,messages:[...messages.slice(0,-1),user({
    ...result,is_error:true
  })]}).localResult, undefined);
  assert.equal(prepare({tools,messages,tool_choice:{type:'none'}}).localResult, undefined);
});

test('an empty glob-free retry falls back to a leading literal once', () => {
  const tools = [{name:'Grep',input_schema:{type:'object',required:['pattern','path']}}];
  const call = {type:'tool_use',id:'toolu_grep_retry_fixture',name:'Grep',
    input:{pattern:'baseConfig.*extends',path:'lib',head_limit:10}};
  const noMatch = id => ({role:'user',content:[{type:'tool_result',tool_use_id:id,content:'No matches found'}]});
  const messages = [{role:'assistant',content:[call]}, noMatch(call.id)];
  const [literal] = prepare({tools,messages}).localResult.content;
  assert.match(literal.id, /^toolu_grep_literal_/);
  assert.deepEqual(literal.input,{pattern:'baseConfig',path:'lib',head_limit:10});
  assert.equal(prepare({tools,messages:[
    ...messages,{role:'assistant',content:[literal]},noMatch(literal.id)
  ]}).localResult, undefined);
});

test('only numbered Read results lose their display prefixes', () => {
  const numbered = '7\tfunction value() {\n8\t\treturn "a";\n9\t}\n';
  const read = {type:'tool_use', id:'read', name:'Read', input:{file_path:'a.js'}};
  const bash = {type:'tool_use', id:'bash', name:'Bash', input:{command:'example'}};
  const messages = [
    {role:'assistant',content:[read,bash]},
    {role:'user',content:[
      {type:'tool_result',tool_use_id:'read',content:[{type:'text',text:numbered}]},
      {type:'tool_result',tool_use_id:'bash',content:numbered},
      {type:'tool_result',tool_use_id:'read',content:numbered,is_error:true},
      {type:'tool_result',tool_use_id:'read',content:'1\tfirst\n3\tthird'}
    ]}
  ];
  const {prompt} = prepare({messages});
  const payload = JSON.parse(prompt.split('CURRENT REQUEST:\n')[1]);
  const results = payload.messages[1].content;
  assert.equal(results[0].content[0].text, 'function value() {\n\treturn "a";\n}\n');
  assert.equal(results[1].content, numbered);
  assert.equal(results[2].content, numbered);
  assert.equal(results[3].content, '1\tfirst\n3\tthird');
});

test('literal Write and Edit source survives quotes, slashes, indentation, and trailing newline', () => {
  const tools = [
    {name:'Write', input_schema:{type:'object', required:['file_path','content'], properties:{file_path:{type:'string'},content:{type:'string'}},additionalProperties:false}},
    {name:'Edit', input_schema:{type:'object', required:['file_path','old_string','new_string'], properties:{file_path:{type:'string'},old_string:{type:'string'},new_string:{type:'string'}},additionalProperties:false}}
  ];
  const request = prepare({tools,messages:[{role:'user',content:'Edit csv'}]});
  const header = (name,id=request.requestId,input={file_path:'csv.mjs'}) =>
    JSON.stringify({request_id:id,content:[{type:'tool_use',name,input}]});
  const oldSource = 'export const c = "\\n";\n';
  const source = 'export function f(c) {\n  return c === \'"\';\n}\n';
  const write = header('Write')+'\n<<<FILE>>>\n'+source+'\n<<<END>>>';
  const edit = header('Edit')+'\n<<<OLD>>>\n'+oldSource+'\n<<<NEW>>>\n'+source+'\n<<<END>>>';
  assert.equal(parseReply(write,request).content[0].input.content, source);
  assert.deepEqual(parseReply(edit,request).content[0].input, {file_path:'csv.mjs',old_string:oldSource,new_string:source});
  assert.throws(() => parseReply(write.replace(request.requestId,'stale'),request), /does not match/);
  assert.throws(() => parseReply(write.replace('\n<<<END>>>',''),request), /complete protocol/);
  assert.throws(() => parseReply(write.replace(header('Write'),header('Write',request.requestId,{file_path:5})),request), /invalid arguments/);
});

function lineEditRequest(extra = [], result = {type:'tool_result',tool_use_id:'read-x',content:'7\tconst a = 1;\n8\t  return "old";\n9\t}'}) {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name,input_schema:{type:'object'}}));
  const messages = [
    {role:'assistant',content:[{type:'tool_use',name:'Read',id:'read-x',input:{file_path:'module.js',offset:7}}]},
    {role:'user',content:[result]},
    ...extra
  ];
  return prepare({tools,messages});
}

test('EditLines uses exact source and preserves lines outside the range', () => {
  const request = lineEditRequest();
  const payload = JSON.parse(request.prompt.split('CURRENT REQUEST:\n')[1]);
  const [read] = payload.editable_reads;
  assert.match(read.read_id, /^r[0-9a-f]{12}$/);
  assert.deepEqual(read, {read_id:request.editableReads[0].read_id,file_path:'module.js',start_line:7,end_line:9});
  assert.ok(!payload.tools.some(tool => tool.name === 'EditLines'));
  assert.match(request.prompt, /standalone EDIT frame shown below, outside JSON/);
  assert.ok(!payload.tools.some(tool => tool.name === 'Edit'));
  const header = JSON.stringify({request_id:request.requestId, content:[
    {type:'tool_use',name:'EditLines',input:{read_id:'read-x',start_line:8,end_line:8}}
  ]});
  const [edit] = parseReply(header+'\n<<<NEW>>>\n  return "\\\\n";\n<<<END>>>',request).content;
  assert.match(edit.id, /^toolu_lines_/);
  assert.equal(edit.name, 'Edit');
  assert.deepEqual(edit.input, {
    file_path:'module.js',
    old_string:'const a = 1;\n  return "old";\n}',
    new_string:'const a = 1;\n  return "\\\\n";\n}'
  });
});

test('a line edit does not duplicate both unchanged boundary lines', () => {
  const request = lineEditRequest([], {
    type:'tool_result',tool_use_id:'read-x',
    content:'7\t    const threshold = enabled\n8\t        ? value\n9\t        : fallback;'
  });
  const frame = 'EDIT ' + request.editableReads[0].read_id + ' 8 8\n';
  const edit = source => parseReply(frame + source + '\nEND', request, {matchedTurn:true}).content[0].input;
  const first = 'const threshold = enabled';
  const last = ': fallback;';
  const patch = edit(first + '\n        ? value + 1\n' + last);
  assert.equal(patch.old_string, '    ' + first + '\n        ? value\n        ' + last);
  assert.equal(patch.new_string, '    ' + first + '\n        ? value + 1\n        ' + last);
  const oneBoundary = edit('        ? value + 1\n        ' + last);
  assert.equal(oneBoundary.new_string, patch.new_string + '\n        ' + last);
  const explicitlyIndented = edit('    ' + first + '\n        ? value + 1\n        ' + last);
  assert.equal(explicitlyIndented.new_string, '    ' + first + '\n' + patch.new_string + '\n        ' + last);
});

test('large translated edits keep the changed lines and linked result in the WhatsApp transcript', () => {
  const unchanged = 'const value = "' + 'a'.repeat(20000) + '";';
  const request = lineEditRequest([], {
    type:'tool_result',tool_use_id:'read-x',content:'7\t' + unchanged + '\n8\treturn "old";\n9\t}'
  });
  const [edit] = parseReply('EDIT ' + request.editableReads[0].read_id + ' 8 8\nreturn "new";\nEND',
    request, {matchedTurn:true}).content;
  assert.equal(edit.input.old_string, unchanged + '\nreturn "old";\n}');
  assert.equal(edit.input.new_string, unchanged + '\nreturn "new";\n}');
  const result = {type:'tool_result',tool_use_id:edit.id,content:'File updated.'};
  const followUp = lineEditRequest([
    {role:'assistant',content:[edit]},
    {role:'user',content:[result]}
  ], {type:'tool_result',tool_use_id:'read-x',content:'7\t' + unchanged + '\n8\treturn "old";\n9\t}'});
  const {messages} = JSON.parse(followUp.prompt.split('CURRENT REQUEST:\n')[1]);
  assert.equal(followUp.prompt.split('a'.repeat(20000)).length, 2);
  assert.deepEqual(messages[2].content[0], {
    type:'tool_use',id:edit.id,name:'Edit',input:{file_path:'module.js'},
    changed_lines:{before:'return "old";',after:'return "new";'}
  });
  assert.equal(messages[3].content[0].tool_use_id, edit.id);
});

test('short edit frames require a matched turn and the current Read handle', () => {
  const original = lineEditRequest();
  const oldHandle = original.editableReads[0].read_id;
  const frame = handle => 'EDIT ' + handle + ' 8 8 INDENT\n2|return "new";\nEND';
  assert.throws(() => parseReply(frame(oldHandle), original), /does not match/);
  const parsed = parseReply(frame(oldHandle), original, {matchedTurn:true});
  assert.equal(parsed.content[0].input.new_string, 'const a = 1;\n  return "new";\n}');

  const fresh = lineEditRequest([
    {role:'assistant',content:[{type:'tool_use',name:'Read',id:'read-y',input:{file_path:'module.js',offset:7}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'read-y',content:'7\tconst a = 2;\n8\t  return "newer";\n9\t}'}]}
  ]);
  assert.throws(() => parseReply(frame(oldHandle), fresh, {matchedTurn:true}), /current Read snapshot/);
  const next = parseReply(frame(fresh.editableReads[0].read_id), fresh, {matchedTurn:true});
  assert.equal(next.content[0].input.old_string, 'const a = 2;\n  return "newer";\n}');
});

test('literal quotes and line breaks in a final edit string preserve source bytes', () => {
  const request = lineEditRequest();
  const read = request.editableReads[0].read_id;
  const envelope = (source, read_id = read) => '{"content":[{"type":"text","text":"I found the change."},' +
    '{"type":"tool_use","name":"EditLines","input":' +
    JSON.stringify({read_id,start_line:8,end_line:8}).slice(0,-1) +
    ',"new_string":"' + source + '"}}]}';
  const literal = '  const empty = "";\n  return empty + "\\\\n";';
  const reply = parseReply(envelope(literal), request, {matchedTurn:true});
  assert.equal(reply.content[1].input.new_string, 'const a = 1;\n  const empty = "";\n  return empty + "\\n";\n}');
  assert.throws(() => parseReply(envelope(literal), request), /does not match/);
  assert.throws(() => parseReply(envelope(literal, 'stale'), request, {matchedTurn:true}), /current Read snapshot/);
  assert.throws(() => parseReply(envelope('line\n", "extra":"value'), request, {matchedTurn:true}), /complete protocol/);
});

test('range edits reject unobserved lines, stale snapshots, and parallel calls', () => {
  const call = (input = {}) => ({type:'tool_use',name:'EditLines',input:{
    read_id:'read-x',start_line:8,end_line:8,new_string:'',...input
  }});
  const reply = (request, ...content) => JSON.stringify({request_id:request.requestId,content});
  const request = lineEditRequest();
  assert.throws(() => parseReply(reply(request,call({start_line:6})),request), /outside/);
  assert.throws(() => parseReply(reply(request,call({end_line:10})),request), /outside/);
  assert.throws(() => parseReply(reply(request,call({new_string:'  return "old";'})),request), /unchanged/);
  // With no test in the task, a final no-op ends the turn plainly.
  assert.match(parseReply(reply(request,call({new_string:'  return "old";'})),request,{matchedTurn:true,finalAttempt:true}).content[0].text, /No change made/);
  assert.throws(() => parseReply(reply(request,call(),call()),request), /without other tools/);
  assert.equal(parseReply(reply(request,call()),request).content[0].input.new_string, 'const a = 1;\n}');
  const stale = lineEditRequest([{role:'assistant',content:[
    {type:'tool_use',name:'Task',id:'agent',input:{prompt:'Change files.'}}
  ]}]);
  assert.throws(() => parseReply(reply(stale,call()),stale), /current Read snapshot/);
  // A test command keeps the snapshot. Native Edit still checks the excerpt.
  const tested = lineEditRequest([
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id:'cmd',input:{command:'node --test'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'cmd',content:'not ok 1',is_error:true}]}
  ]);
  assert.equal(parseReply(reply(tested,call()),tested).content[0].input.old_string, 'const a = 1;\n  return "old";\n}');
  const editedOther = lineEditRequest([
    {role:'assistant',content:[{type:'tool_use',name:'Edit',id:'e1',input:{file_path:'other.js',old_string:'a',new_string:'b'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'e1',content:'updated'}]}
  ]);
  assert.equal(parseReply(reply(editedOther,call()),editedOther).content[0].input.file_path, 'module.js');
  for (const name of ['Edit', 'Write']) {
    const edited = lineEditRequest([
      {role:'assistant',content:[{type:'tool_use',name,id:'e2',input:{file_path:'/project/module.js',content:'x',old_string:'a',new_string:'b'}}]},
      {role:'user',content:[{type:'tool_result',tool_use_id:'e2',content:'updated'}]}
    ]);
    assert.throws(() => parseReply(reply(edited,call()),edited), /current Read snapshot/);
  }
  const unnumbered = lineEditRequest([], {type:'tool_result',tool_use_id:'read-x',content:'unnumbered'});
  assert.throws(() => parseReply(reply(unnumbered,call()),unnumbered), /current Read snapshot/);
});

test('EDIT header preserves fenced source and accepts the observed older inline marker', () => {
  const request = lineEditRequest();
  const nonce = request.requestId;
  const code = '  const quote = \'"\';\n\treturn "\\\\n";';
  const fence = '\x60'.repeat(3);
  const reply = 'EDIT '+nonce+' read-x 8 8\n'+fence+'js\n'+code+'\n'+fence+'\nEND '+nonce;
  const [edit] = parseReply(reply,request).content;
  assert.equal(edit.input.new_string, 'const a = 1;\n'+code+'\n}');
  const glued = reply.replace(fence+'js\n',fence);
  assert.deepEqual(parseReply(glued,request).content[0].input,edit.input);
  const orphan = reply.replace(fence+'js\n','');
  assert.throws(() => parseReply(orphan,request), /no matching opening fence/);
  assert.throws(() => parseReply(reply.replace('END '+nonce,'END stale'),request), /complete protocol/);
  assert.throws(() => parseReply(reply.replaceAll(nonce,'stale'),request), /does not match/);
  const legacy = JSON.stringify({request_id:nonce,content:[
    {type:'tool_use',name:'EditLines',input:{read_id:'read-x',start_line:8,end_line:8}}
  ]}) + ' <<<NEW>>\n' + code + '\n<<<END>>>';
  assert.deepEqual(parseReply(legacy,request).content[0].input, edit.input);
});

test('an unchanged failed test gets a repair with the assertion and can rerun after an edit', () => {
  const tools = ['Bash','Read','Edit'].map(name=>({name,input_schema:{type:'object'}}));
  const testCall = {type:'tool_use',name:'Bash',input:{command:'node --test'}};
  const messages = [
    {role:'user',content:'Fix expiration.'},
    {role:'assistant',content:[{...testCall,id:'test-one'}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'test-one',is_error:true,
      content:'Exit code 1\nok 1 - defaults\nnot ok 2 - expires at deadline\nAssertionError: 1 !== undefined'}]},
    {role:'assistant',content:[{type:'tool_use',name:'Read',id:'r',input:{file_path:'cache.mjs'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'r',content:'1\treturn 1;'}]}
  ];
  const run = request => parseReply(JSON.stringify({request_id:request.requestId,content:[testCall]}),request);
  const blocked = prepare({tools,messages});
  assert.throws(() => run(blocked), error => error.repairable && /not ok 2 - expires at deadline/.test(error.testFailure));
  const reminded = prepare({tools,messages:[...messages,
    {role:'user',content:[{type:'text',text:'<system-reminder>Follow the project instructions.</system-reminder>'}]}
  ]});
  assert.throws(() => run(reminded), error => error.repairable && /not ok 2 - expires at deadline/.test(error.testFailure));
  const edited = prepare({tools,messages:[...messages,
    {role:'assistant',content:[{type:'tool_use',id:'edit',name:'Edit',input:{file_path:'cache.mjs'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'edit',content:'File updated'}]}
  ]});
  assert.equal(run(edited).content[0].name, 'Bash');
  const requested = prepare({tools,messages:[...messages,{role:'user',content:'Run the tests again.'}]});
  assert.equal(run(requested).content[0].name, 'Bash');
});

test('a local Mocha regression carries its failure through a native Read', () => {
  const command = "node_modules/.bin/_mocha --reporter dot test.js --grep 'config extends'";
  const call = {type:'tool_use',name:'Bash',id:'test-one',input:{command}};
  const tools = [{name:'Bash',input_schema:{type:'object'}}];
  const messages = [
    {role:'user',content:'Fix config extensions.'},
    {role:'assistant',content:[call]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'test-one',is_error:true,
      content:'Exit code 1\n' + 'Warning: old dependency\n'.repeat(24) +
        '  0 passing\n  1 failing\n\n  1) Config creates config with extends:\n     TypeError: getConfig'}]},
    {role:'assistant',content:[{type:'tool_use',name:'Read',id:'r',input:{file_path:'config.js'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'r',content:'1\treturn 1;'}]}
  ];
  const request = prepare({tools,messages});
  assert.throws(() => parseReply(JSON.stringify({request_id:request.requestId,content:[call]}),request),
    error => error.repairable && error.testFailure.includes('TypeError: getConfig'));
});

test('a test failure heading does not hide the assertion behind Node warnings', () => {
  const command = 'npm test';
  const call = {type:'tool_use',name:'Bash',id:'test',input:{command}};
  const warnings = '(node:123) Warning: Accessing a property inside circular dependency\n'.repeat(30);
  const request = prepare({tools:[{name:'Bash',input_schema:{type:'object'}}],messages:[
    {role:'user',content:'Fix the regression.'},
    {role:'assistant',content:[call]},
    {role:'user',content:[{type:'tool_result',tool_use_id:call.id,is_error:true,
      content:'FAIL Existing constructor behavior\n' + warnings +
        '  1) should preserve the original options:\n    AssertionError: objects differ\n    + expected - actual'}]}
  ]});
  const reply = JSON.stringify({request_id:request.requestId,content:[call]});
  assert.throws(() => parseReply(reply,request), error => error.testFailure.includes('FAIL Existing constructor behavior') &&
    error.testFailure.includes('AssertionError: objects differ') && !error.testFailure.includes('Warning:'));
});

test('encoded indentation survives CRLF framing without changing source characters', () => {
  const request = lineEditRequest();
  const nonce = request.requestId;
  const reply = ['EDIT '+nonce+' read-x 8 8 INDENT', '2|return "\\\\n";', 'st|next();', '0|', 'END '+nonce].join('\r\n');
  const [edit] = parseReply(reply,request).content;
  assert.equal(edit.input.new_string, 'const a = 1;\n  return "\\\\n";\r\n \tnext();\r\n\n}');
  assert.throws(() => parseReply(reply.replace('st|next','next'),request), /complete protocol/);
});

test('mixed EDIT indentation markers cannot be written into the source', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  assert.match(request.prompt, /EDIT READ_ID START END_LINE\n/);
  assert.match(request.prompt, /Paste literal replacement source with its indentation/);
  const corrupt = 'EDIT ' + handle + ' 8 8\nINDENT\nreturn "mixed";\n2|return "new";\nEND';
  assert.throws(() => parseReply(corrupt, request, {matchedTurn:true}), /Put INDENT on the EDIT header/);
  const repaired = 'EDIT ' + handle + ' 8 8 INDENT\n2|return "new";\nEND';
  const [edit] = parseReply(repaired, request, {matchedTurn:true}).content;
  assert.equal(edit.input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('a matched reply with later actions applies only the first encoded edit', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const first = 'EDIT ' + handle + ' 8 8\n2|return "new";\nEND';
  const second = 'EDIT ' + handle + ' 9 9\n0|later();\nEND';
  const bash = JSON.stringify({content:[{type:'tool_use',name:'Bash',input:{command:'npm test'}}]});
  for (const tail of [bash, second, '\n' + second + '\n' + bash]) {
    const [edit, later] = parseReply(first + '\n' + tail, request, {matchedTurn:true}).content;
    assert.equal(edit.name, 'Edit');
    assert.equal(edit.input.new_string, 'const a = 1;\n  return "new";\n}');
    assert.equal(later, undefined);
  }
  // Commentary and a later frame after the first END are dropped; one edit runs.
  const announced = parseReply(first + '\n\nNext, apply this other edit:\n' + second, request, {matchedTurn:true}).content;
  assert.deepEqual([announced.length, announced[0].input.new_string], [1, 'const a = 1;\n  return "new";\n}']);
  const commentary = parseReply(first + '\nEND\n\nLet us run the tests:\n\x60\x60\x60\nbash\nnpm test\n\x60\x60\x60', request, {matchedTurn:true}).content;
  assert.deepEqual(commentary.map(b => b.name), ['Edit']);
  const fence = '\x60'.repeat(3);
  const literal = 'EDIT ' + handle + ' 8 8\n' + fence + '\nEND\n' + fence + '\nEND';
  assert.equal(parseReply(literal, request, {matchedTurn:true}).content[0].input.new_string, 'const a = 1;\n  END\n}');
  assert.throws(() => parseReply(first.replace(handle, 'r000000000000') + '\n' + bash,
    request, {matchedTurn:true}), /current Read snapshot/);
  assert.throws(() => parseReply(first + '\n' + bash, request), /complete protocol/);
});

test('a matched discovery reply can announce an edit followed by a future action', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const first = 'Fix the caller first:\nEDIT ' + handle + ' 8 8\n  return "new";\nEND';
  const tail = '\n\nThen run the test:\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}';
  const [edit, later] = parseReply(first + tail, request, {matchedTurn:true}).content;
  assert.equal(edit.name, 'Edit');
  assert.equal(edit.input.new_string, 'const a = 1;\n  return "new";\n}');
  assert.equal(later, undefined);
  const separated = first.replace('Fix the caller first:\n', 'The caller needs updating.\n\n');
  const nextEdit = '\n\nEDIT ' + handle + ' 7 7\nunrelated();\nEND';
  assert.deepEqual(parseReply(separated + nextEdit + tail, request, {matchedTurn:true})
    .content.map(call => call.input), [edit.input]);
  assert.throws(() => parseReply(first + tail, request), /complete protocol/);
  assert.throws(() => parseReply(first.replace(handle, 'stale') + tail, request, {matchedTurn:true}), /current Read snapshot/);
  assert.throws(() => parseReply(first + '\n\nAmbiguous source.\nEND', request, {matchedTurn:true}), /complete protocol/);
});

test('a frame with END immediately after its header removes the selected lines', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const header = 'EDIT ' + handle + ' 8 8';
  const tail = '\n\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}';
  for (const reply of [header + '\nEND', header + '\n\nEND', 'Remove the duplicate.\n\n' + header + '\nEND' + tail]) {
    const blocks = parseReply(reply, request, {matchedTurn:true}).content;
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].input.new_string, 'const a = 1;\n}');
  }
  assert.throws(() => parseReply(header, request, {matchedTurn:true}), /complete protocol/);
});

test('an edit with a path and no current snapshot only requests a bounded native Read', () => {
  const request = lineEditRequest();
  const proposed = 'EDIT src/config.js 70 73 2\n2|replacement();\nEND\n' +
    JSON.stringify({content:[{type:'tool_use',name:'Bash',input:{command:'npm test'}}]});
  const response = parseReply(proposed, request, {matchedTurn:true});
  assert.equal(response.content.length, 1);
  assert.equal(response.content[0].name, 'Read');
  assert.deepEqual(response.content[0].input, {file_path:'src/config.js',offset:58,limit:28});
  assert.throws(() => parseReply(proposed, request), /complete protocol/);
  assert.throws(() => parseReply(proposed.replace('src/config.js', 'module.js').replace('70 73', '7 9'),
    request, {matchedTurn:true}), /file already has a current Read/);
});

test('nested EDIT headers never become source and are unwrapped only for matching metadata', () => {
  const request = lineEditRequest();
  const nonce = request.requestId;
  const nested = 'EDIT '+nonce+' read-x 8 8\n2|return "value";\n0|\nEND '+nonce;
  const reply = (new_string, end_line=8) => JSON.stringify({request_id:nonce, content:[
    {type:'tool_use',name:'EditLines',input:{read_id:'read-x',start_line:8,end_line,new_string}}
  ]});
  const [edit] = parseReply(reply(nested),request).content;
  assert.equal(edit.input.new_string, 'const a = 1;\n  return "value";\n\n}');
  assert.throws(() => parseReply(reply(nested,9),request), /disagrees/);
  assert.throws(() => parseReply(reply(nested.replace('END '+nonce,'END wrong')),request), /one complete EDIT frame/);
  assert.throws(() => parseReply(reply(nested.replaceAll(nonce,'0'.repeat(24))),request), /stale request ID/);
  const literal = '2|3';
  assert.equal(parseReply(reply(literal),request).content[0].input.new_string, 'const a = 1;\n  2|3\n}');
});

test('recover a complete EDIT frame inside malformed JSON without changing literal code', () => {
  const request = lineEditRequest();
  const nonce = request.requestId;
  const source = "return c === '\"' ? '\\\\n' : c;";
  const frame = 'EDIT '+nonce+' read-x 8 8 INDENT\n2|'+source+'\nEND '+nonce;
  const header = '{"request_id":"'+nonce+'","content":[{"type":"tool_use","name":"EditLines","input":'
    +'{"read_id":"read-x","start_line":8,"end_line":8,"new_string":"';
  const wrap = (body, tail = '"}}]}') => header + body + tail;
  for (const reply of [wrap(frame), wrap(frame, '"}]}')]) {
    assert.throws(() => JSON.parse(reply), SyntaxError);
    assert.equal(parseReply(reply,request).content[0].input.new_string,'const a = 1;\n  '+source+'\n}');
  }
  assert.throws(() => parseReply(wrap(frame.replace('read-x 8 8','read-x 8 9')),request), /disagrees/);
  assert.throws(() => parseReply(wrap(frame.replaceAll(nonce,'1'.repeat(24))),request), /stale request ID/);
  // (Z19 names the unescaped quote in the literal source.)
  assert.throws(() => parseReply(wrap(frame.split('\nEND ')[0]),request), /complete protocol|unescaped double quotes/);
  assert.throws(() => parseReply(wrap(frame).replace('"EditLines"','"Edit"'),request), /complete protocol|unescaped double quotes/);
});

test('a configured test verifies discovered edits without fixed files', async () => {
  const tools = ['Read','Edit','Bash'].map(name => ({name,input_schema:{type:'object'}}));
  const command = 'make check';
  const options = {command};
  const messages = [{role:'user',content:'Fix initialization.'}];
  const turn = () => prepare({tools,messages},60000,false,undefined,options);
  const record = (call, content, is_error) => messages.push(
    {role:'assistant',content:[call]},
    {role:'user',content:[{type:'tool_result',tool_use_id:call.id,content,is_error}]}
  );
  assert.equal(turn().localResult, undefined, 'The model decides how to start the native workflow');
  record({type:'tool_use',name:'Read',id:'initial-read',input:{file_path:'main.js'}}, '1\tlet result;');
  const [baseline] = turn().localResult.content;
  assert.equal(baseline.input.command, command);
  record(baseline,'1 failing\n    at inner (callee.js:1:2)\n    at outer (caller.js:1:2)',true);
  for (const [id, file_path, line] of [['r1','caller.js',1],['r2','callee.js',1],['r3','callee.js',30]]) {
    record({type:'tool_use',id,name:'Read',input:{file_path}}, line + '\tfunction handle() {}');
  }
  const request = turn();
  assert.throws(() => parseReply('Tests passed.',request,{matchedTurn:true}), /still failing/);
  assert.throws(() => parseReply('{"content":[{"type":"text","text":"Tests passed."}]}',request,
    {matchedTurn:true}), /still failing/);
  assert.match(request.prompt, /editable_reads \(current excerpts\):/);
  assert.match(request.prompt, /EDIT READ_ID START END_LINE/);
  assert.doesNotMatch(request.prompt, /REPLACE START END/);
  assert.match(request.prompt, /Latest test failure:\n1 failing/);
  assert.match(request.prompt, /innermost call first[^\n]*\ncallee\.js:1 function handle\(\) \{\}\ncaller\.js:1 function handle\(\) \{\}/);
  const replacement = 'function handle() { return 1; }';
  const currentEdit = (read, source) => 'EDIT ' + read.read_id + ' ' + read.start_line + ' ' + read.end_line + '\n' + source + '\nEND';
  for (const read of request.editableReads) {
    assert.ok(request.prompt.includes(JSON.stringify(read) + '\n' + read.start_line + '\tfunction handle() {}'));
    const [edit] = parseReply(currentEdit(read, replacement), request, {matchedTurn:true}).content;
    assert.equal(edit.name, 'Edit');
    assert.equal(edit.input.file_path, read.file_path);
    assert.equal(edit.input.new_string, replacement);
  }
  const [proposal, trailing] = parseReply('FILE 2\nREPLACE 1 1\n0|function handle() { return 1; }\nEND\n' +
    '[{"type":"tool_use","name":"Bash","input":{"command":"make check"}}]',
    request,{matchedTurn:true}).content;
  assert.equal(proposal.input.file_path, 'callee.js');
  assert.equal(trailing, undefined);
  assert.equal(proposal.input.new_string, 'function handle() { return 1; }');
  const wrongExcerpt = 'FILE 2\nREPLACE 30 30\nfunction other() {}\nEND';
  assert.equal(parseReply(wrongExcerpt,request,{matchedTurn:true}).content[0].input.new_string, 'function other() {}');
  assert.throws(() => parseReply(wrongExcerpt.replace('FILE 2','FILE 1'),request,{matchedTurn:true}), /outside/);
  assert.throws(() => parseReply(wrongExcerpt.replace('30 30','1 30'),request,{matchedTurn:true}), /outside/);
  const fromHandle = read => 'EDIT ' + read.read_id + ' 30 30\nfunction other() {}\nEND';
  assert.equal(parseReply(fromHandle(request.editableReads[1]),request,{matchedTurn:true})
    .content[0].input.new_string, 'function other() {}');
  assert.throws(() => parseReply(fromHandle(request.editableReads[0]),request,{matchedTurn:true}), /outside/);
  const fence = '\x60'.repeat(3);
  const anchored = ['FILE 2', 'BEFORE', fence, 'function handle() {}', fence, 'AFTER',
    fence, 'function handle() { return 1; }', fence].join('\n');
  const [anchoredEdit] = parseReply(anchored, request, {matchedTurn:true}).content;
  assert.deepEqual(anchoredEdit.input, proposal.input);
  assert.throws(() => parseReply(anchored.replace('function handle() {}', 'function stale() {}'),
    request, {matchedTurn:true}), /unique range/);
  assert.throws(() => parseReply('FILE 2\n' + fence + '\nfunction stale() {}\n' + fence,
    request, {matchedTurn:true}), /FILE and REPLACE/);
  record({type:'tool_use',id:'edit',name:'Edit',input:{file_path:'src.js'}},'Applied');
  const [retest] = turn().localResult.content;
  assert.equal(retest.input.command, command);
  record(retest,'1 failing\n    at inner (callee.js:1:2)\n    at outer (caller.js:1:2)\n    receiver is undefined',true);
  record({type:'tool_use',id:'reread',name:'Read',input:{file_path:'caller.js'}},'1\tfunction handle() {}');
  const revised = turn();
  assert.match(revised.prompt, /Diagnostic lines that changed since the preceding run:\n    receiver is undefined/);
  const retestResult = messages.find(message => message.content?.some?.(block => block.tool_use_id === retest.id));
  const sameFailure = prepare({tools,messages:messages.map(message => message === retestResult
    ? {...message,content:[{...message.content[0],content:'1 failing\n    at inner (callee.js:3:2)\n    at outer (caller.js:5:2)'}]}
    : message)},60000,false,undefined,options);
  assert.match(sameFailure.prompt, /The same failure remains after the latest edit/);
  assert.doesNotMatch(sameFailure.prompt, /Diagnostic lines that changed/);
  const otherTest = {type:'tool_use',name:'Bash',id:'other-test',input:{command:'npm test'}};
  for (const is_error of [false, true]) {
    const afterOtherTest = prepare({tools,messages:[...messages,
      {role:'assistant',content:[otherTest]},
      {role:'user',content:[{type:'tool_result',tool_use_id:otherTest.id,content:'Other suite result.',is_error}]}
    ]},60000,false,undefined,options);
    assert.throws(() => parseReply('Tests passed.',afterOtherTest,{matchedTurn:true}), /still failing/);
  }
  const f = transportFixture(tools, revised);
  const reply = (id, target, conversation) => f.w.event({event:'message',id,target,edit:'full',message:{conversation}});
  await reply('stale-read', 'original', currentEdit(request.editableReads[0], replacement));
  assert.equal(f.resolved, undefined);
  assert.equal(f.writes.length, 1);
  const [repair] = f.writes;
  assert.match(repair.prompt, /current Read snapshot.*editable_reads/);
  assert.ok(repair.prompt.includes(revised.prompt + '\n\nREPLY NOW'), 'the request, then the Z29 reminder');
  assert.ok(!repair.prompt.includes(request.editableReads[0].read_id));
  await reply('current-read', repair.id, currentEdit(revised.editableReads[0], replacement));
  assert.equal(f.resolved.content[0].input.new_string, replacement);
  record({type:'tool_use',id:'last-edit',name:'Edit',input:{file_path:'src.js'}},'Applied');
  const [finalTest] = turn().localResult.content;
  record(finalTest,'1 passing');
  assert.match(turn().localResult.content[0].text,/ran make check successfully/);
});

test('a failed native test reads bounded implementation frames in auto mode', () => {
  const tools = ['Read','Edit','Bash'].map(name => ({name,input_schema:{type:'object'}}));
  const messages = [
    {role:'user',content:'Fix initialization.'},
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id:'b',input:{command:'npm test'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'b',is_error:true,content:
      'TypeError: invalid context\n' +
      '    at load (lib/objects/load.js:582:12)\n' +
      '    at apply (lib/objects/load.js:421:36)\n' +
      '    at Object.loadObject (lib/objects/load.js:567:35)\n' +
      '    at new Config (lib/config.js:70:46)\n' +
      '    at Context.<anonymous> (tests/config.js:166:34)\n' +
      '    at Object.run (node_modules/mocha/index.js:25:4)'}]}
  ];
  const configured = (body, projectRoot) => prepare({tools,messages,...body}, 60000, false, undefined,
    {command:'npm test',projectRoot});
  const calls = configured().localResult.content;
  assert.deepEqual(calls.map(({name,input}) => ({name,input})), [
    {name:'Read',input:{file_path:'lib/objects/load.js',offset:551,limit:48}},
    {name:'Read',input:{file_path:'lib/config.js',offset:54,limit:33}},
    {name:'Read',input:{file_path:'lib/objects/load.js',offset:393,limit:45}}
  ]);
  assert.equal(configured({tool_choice:{type:'auto',disable_parallel_tool_use:true}})
    .localResult.content.length,1);
  assert.equal(configured({tool_choice:{type:'none'}}).localResult,undefined);
  assert.equal(prepare({tools,messages}).localResult,undefined);
  messages.push(
    {role:'assistant',content:calls},
    {role:'user',content:calls.map(call => ({type:'tool_result',tool_use_id:call.id,content:'1\treturn value;'}))},
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id:'second',input:{command:'npm test'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'second',is_error:true,
      content:'TypeError: invalid input\n    at merge (lib/merge.js:105:4)'}]}
  );
  const rereads = configured().localResult.content;
  assert.deepEqual(rereads.map(call => call.input.file_path),
    ['lib/merge.js','lib/objects/load.js','lib/config.js']);
  assert.deepEqual(rereads.slice(1).map(call => call.input), calls.slice(0, 2).map(call => call.input));
  const afterEdit = [
    ...messages.slice(0, -2),
    {role:'assistant',content:[{type:'tool_use',name:'Edit',id:'patch',input:{file_path:'/work/project/lib/objects/load.js'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'patch',content:'Applied'}]},
    ...messages.slice(-2)
  ];
  afterEdit[afterEdit.length-1] = {role:'user',content:[{type:'tool_result',tool_use_id:'second',is_error:true,
    content:'TypeError: invalid input\n    at load (/work/project/lib/objects/load.js:680:4)\n    at new Config (/work/project/lib/config.js:70:4)'}]};
  assert.deepEqual(configured({messages:afterEdit}, '/work/project').localResult.content.map(call => call.input), [
    {file_path:'lib/objects/load.js',offset:664,limit:33}, calls[1].input, calls[0].input
  ]);
  messages.at(-1).content[0].content = '/work/project/lib/merge.js:105\nSyntaxError: unexpected token\n' +
    '    at Function.run (/work/project-other/lib/outside.js:112:4)';
  assert.deepEqual(configured({}, '/work/project').localResult.content.map(call => call.input.file_path),
    ['lib/merge.js','lib/objects/load.js','lib/config.js']);
  messages.at(-1).content[0].content = 'Warning: old dependency\n'.repeat(24) +
    '/work/project/lib/objects/load.js:635\n\n\nSyntaxError: Unexpected end of input\n' +
    '    at importProject (/work/project/lib/config.js:15:4)';
  const syntaxReads = configured({}, '/work/project').localResult.content;
  assert.deepEqual(syntaxReads.map(call => call.input), [
    {file_path:'lib/objects/load.js',offset:619,limit:33},
    {file_path:'lib/config.js',offset:1,limit:31},
    calls[0].input
  ]);
  messages.push({role:'assistant',content:syntaxReads},
    {role:'user',content:syntaxReads.map(call => ({type:'tool_result',tool_use_id:call.id,content:'1\treturn value;'}))});
  assert.match(configured({}, '/work/project').prompt,
    /Latest test failure:\n\/work\/project\/lib\/objects\/load\.js:635\n\n\nSyntaxError: Unexpected end of input/);

  const testAssertion = [
    ...messages.slice(0, 1),
    {role:'assistant',content:[
      {type:'tool_use',name:'Read',id:'oversize',input:{file_path:'large.js',offset:1,limit:101}},
      {type:'tool_use',name:'Read',id:'outside',input:{file_path:'/work/other/script.js',offset:10,limit:20}},
      {type:'tool_use',name:'Read',id:'missing',input:{file_path:'missing.js',offset:10,limit:20}},
      {type:'tool_use',name:'Read',id:'read-source',input:{file_path:'/work/project/lib/config.js',offset:10,limit:20}}
    ]},
    {role:'user',content:[
      {type:'tool_result',tool_use_id:'oversize',content:'1\tconst large = true;'},
      {type:'tool_result',tool_use_id:'outside',content:'10\treturn script;'},
      {type:'tool_result',tool_use_id:'missing',is_error:true,content:'File missing'},
      {type:'tool_result',tool_use_id:'read-source',content:'10\treturn config;'}
    ]},
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id:'assertion',input:{command:'npm test'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'assertion',is_error:true,
      content:'AssertionError: config should retain cache\n    at check (tests/config.js:10:4)'}]}
  ];
  assert.deepEqual(configured({messages:testAssertion}, '/work/project').localResult.content.map(call => call.input),
    [{file_path:'lib/config.js',offset:10,limit:20}]);
});
test('snapshot context keeps one current read and the latest test outcome', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const call = (id, name, input) => ({role: 'assistant', content: [{type: 'tool_use', id, name, input}]});
  const result = (id, content, is_error = false) => ({
    role: 'user', content: [{type: 'tool_result', tool_use_id: id, content, is_error}]
  });
  const messages = [
    {role: 'user', content: 'Fix CSV.'},
    call('old', 'Read', {file_path: 'csv.mjs'}),
    result('old', '1\tobsolete source'),
    call('failed', 'Bash', {command: 'node --test'}),
    result('failed', 'not ok 1 - quoted empty field', true),
    call('notes', 'Read', {file_path: 'AGENTS.md'}),
    result('notes', '1\tolder instructions read'),
    call('current', 'Read', {file_path: 'csv.mjs'}),
    result('current', '1\texport function parseCSV() {\n2\t  return [];\n3\t}')
  ];
  const prepareSnapshot = extra => prepare({tools, messages: [...messages, ...extra]}, 60000, true);
  const payload = request => JSON.parse(request.prompt.split('CURRENT REQUEST:\n')[1]);
  const request = prepareSnapshot([]);
  const state = payload(request);
  assert.equal(state.task, 'Fix CSV.');
  assert.equal(state.current_file, messages.at(-1).content[0].content);
  assert.deepEqual(state.editable_reads.map(read => request.readHandles.get(read.read_id)), ['current']);
  assert.deepEqual(state.latest_test_failure, {command: 'node --test', failure: 'not ok 1 - quoted empty field'});
  assert.doesNotMatch(request.prompt, /obsolete source|older instructions read|"messages":/);
  const edit = readId => 'EDIT ' + request.requestId + ' ' + readId + ' 2 2\n  return [[""]];\nEND ' + request.requestId;
  assert.throws(() => parseReply(edit('notes'), request), /current Read snapshot/);
  assert.equal(parseReply(edit('current'), request).content[0].input.new_string,
    'export function parseCSV() {\n  return [[""]];\n}');

  const edited = [
    call('edit', 'Edit', {file_path: 'csv.mjs'}),
    result('edit', 'file updated')
  ];
  const afterEdit = payload(prepareSnapshot(edited));
  assert.equal(afterEdit.current_file, undefined);
  assert.equal(afterEdit.latest_test_failure.failure, state.latest_test_failure.failure);
  assert.deepEqual(afterEdit.last_tool_status, [{tool: 'Edit', file_path: 'csv.mjs', status: 'succeeded'}]);

  const syntaxError = '# file:///project/csv.mjs:58\n# SyntaxError: Unexpected end of input';
  const failedAgain = payload(prepareSnapshot([...edited,
    call('syntax', 'Bash', {command: 'node --test'}),
    result('syntax', 'TAP version 13\n' + syntaxError + '\nnot ok 1 - behavior.test.mjs', true)
  ]));
  assert.ok(failedAgain.latest_test_failure.failure.startsWith(syntaxError));

  const passed = payload(prepareSnapshot([...edited,
    call('passed', 'Bash', {command: 'node --test'}),
    result('passed', 'ok 1 - quoted empty field')
  ]));
  assert.equal(passed.latest_test_failure, undefined);
  assert.deepEqual(passed.last_tool_status, [{tool: 'Bash', command: 'node --test', status: 'succeeded'}]);
});

test('matched envelopes missing final closers still validate', () => {
  const tools = ['Read', 'Grep', 'Bash', 'Edit'].map(name => ({name, input_schema: {type: 'object'}}));
  const request = prepare({tools, messages: [{role: 'user', content: 'Fix the router.'}]});
  const read = '{"content":[{"type":"tool_use","id":"toolu_x","name":"Read","input":{"file_path":"lib/a.js","offset":250,"limit":10}}]';
  const [call] = parseReply(read, request, {matchedTurn: true}).content;
  assert.equal(call.name, 'Read');
  // Short reads are widened in the default coding mode.
  assert.deepEqual(call.input, {file_path: 'lib/a.js', offset: 240, limit: 40});
  const whole = parseReply('{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"lib/a.js","offset":0,"limit":2000}}]}', request, {matchedTurn: true});
  assert.deepEqual(whole.content[0].input, {file_path: 'lib/a.js', offset: 1, limit: 400});
  const open = parseReply('{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"lib/a.js"}}]}', request, {matchedTurn: true});
  assert.deepEqual(open.content[0].input, {file_path: 'lib/a.js', limit: 400});
  const plain = parseReply('{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"lib/a.js","offset":100,"limit":80}}]}', request, {matchedTurn: true});
  assert.deepEqual(plain.content[0].input, {file_path: 'lib/a.js', offset: 100, limit: 80});
  const explained = parseReply('Let us look at the response module.\n\n' + read, request, {matchedTurn: true});
  assert.equal(explained.content[0].name, 'Read');
  // Damage other than missing closers is still rejected.
  assert.throws(() => parseReply('{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls}}]', request, {matchedTurn: true}), /protocol JSON/);
  assert.throws(() => parseReply('{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}]', request, {matchedTurn: true}), /protocol JSON/);
  // Muse's shape: a long Write or Bash input whose own closer is missing before "]}".
  const write = '{"content": [{"type": "tool_use", "name": "Write", "input": {"file_path": "/tmp/check.py", "content": "print(\\"ok\\")\\n"}]}';
  const tools2 = ['Read', 'Write', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const [written] = parseReply(write, prepare({tools: tools2, messages: [{role: 'user', content: 'Fix the router.'}]}), {matchedTurn: true}).content;
  assert.deepEqual([written.name, written.input], ['Write', {file_path: '/tmp/check.py', content: 'print("ok")\n'}]);
  const fenced = '```json\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"python3 /tmp/check.py","description":"Run the check"}]}\n```';
  assert.equal(parseReply(fenced, request, {matchedTurn: true}).content[0].input.command, 'python3 /tmp/check.py');
  // Only one skipped closer is supplied; two are damage.
  assert.throws(() => parseReply('{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls","x":{"y":1]}', request, {matchedTurn: true}), /protocol JSON/);
});

test('a repeated END after a complete EDIT frame is ignored', () => {
  const request = lineEditRequest();
  const [read] = request.editableReads;
  const [edit] = parseReply('EDIT ' + read.read_id + ' 8 8\n  return "new";\nEND\nEND', request, {matchedTurn: true}).content;
  assert.equal(edit.input.new_string, 'const a = 1;\n  return "new";\n}');
  const explained = parseReply('Adjust the return value.\n\nEDIT ' + read.read_id + ' 8 8\n  return "new";\nEND\nEND', request, {matchedTurn: true});
  assert.equal(explained.content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('an unknown handle binds only to one containing excerpt that shares source', () => {
  const request = lineEditRequest();
  const [edit] = parseReply('EDIT rcb9163a477b4 7 8\nconst a = 1;\n  return "new";\nEND', request, {matchedTurn: true}).content;
  assert.equal(edit.input.file_path, 'module.js');
  assert.equal(edit.input.new_string, 'const a = 1;\n  return "new";\n}');
  // No selected line survives, so the reply might target another file.
  assert.throws(() => parseReply('EDIT rcb9163a477b4 8 8\n  return "new";\nEND', request, {matchedTurn: true}),
    /current Read snapshot[\s\S]*Current: r[0-9a-f]{12} module\.js 7-9/);
  assert.throws(() => parseReply('EDIT rcb9163a477b4 20 21\n}\nEND', request, {matchedTurn: true}), /current Read snapshot/);
  const two = lineEditRequest([
    {role:'assistant',content:[{type:'tool_use',name:'Read',id:'read-y',input:{file_path:'other.js'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'read-y',content:'7\tconst b = 1;\n8\t  return "x";\n9\t}'}]}
  ]);
  assert.throws(() => parseReply('EDIT rcb9163a477b4 7 8\nconst a = 1;\n  return "new";\nEND', two, {matchedTurn: true}), /current Read snapshot/);
});

test('a text reply after a failed command or untested edit gets one reminder', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const step = (id, name, input, content, is_error = false) => [
    {role: 'assistant', content: [{type: 'tool_use', id, name, input}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: id, content, is_error}]}
  ];
  const turn = (...steps) => prepare({tools, messages: [{role: 'user', content: 'Fix the bug and run npm test.'}, ...steps.flat()]});
  const failed = turn(step('t1', 'Bash', {command: 'npm test'}, '1 failing', true));
  assert.throws(() => parseReply('Let us dig into the config loader next.', failed, {matchedTurn: true}), /latest command failed/);
  assert.equal(parseReply('Blocked: the loader is generated code.', failed, {matchedTurn: true, finalAttempt: true}).content[0].type, 'text');
  assert.equal(parseReply('{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"a.js"}}]}', failed, {matchedTurn: true}).content[0].name, 'Read');
  const untested = turn(step('t1', 'Bash', {command: 'npm test'}, '1 failing', true),
    step('e1', 'Edit', {file_path: 'a.js', old_string: 'a', new_string: 'b'}, 'updated'));
  assert.throws(() => parseReply('Tests should pass now.', untested, {matchedTurn: true}), /nothing has run since/);
  const verified = turn(step('t1', 'Bash', {command: 'npm test'}, '1 failing', true),
    step('e1', 'Edit', {file_path: 'a.js', old_string: 'a', new_string: 'b'}, 'updated'),
    step('t2', 'Bash', {command: 'npm test'}, '3 passing'));
  assert.equal(parseReply('Fixed; npm test passes.', verified, {matchedTurn: true}).content[0].type, 'text');
  const question = prepare({tools, messages: [{role: 'user', content: 'What does 3SUM mean?'}]});
  assert.equal(parseReply('A classic problem.', question, {matchedTurn: true}).content[0].type, 'text');
});

test('a repeated END before a later tool envelope keeps only the first edit', () => {
  const request = lineEditRequest();
  const [read] = request.editableReads;
  const reply = 'EDIT ' + read.read_id + ' 8 8\n  return "new";\nEND\nEND\n\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"node --test"}}]}';
  const {content} = parseReply(reply, request, {matchedTurn: true});
  assert.equal(content.length, 1);
  assert.equal(content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('bare tool arrays and JSON line edits use the ordinary validation path', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const plain = prepare({tools, messages: [{role: 'user', content: 'Run the tests.'}]});
  const [bash] = parseReply('[{"type":"tool_use","id":"toolu_x","name":"Bash","input":{"command":"node --test"}}]', plain, {matchedTurn: true}).content;
  assert.equal(bash.name, 'Bash');
  assert.notEqual(bash.id, 'toolu_x');
  assert.throws(() => parseReply('[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]', plain), /does not match/);
  const request = lineEditRequest();
  const json = read_id => JSON.stringify({content: [{type: 'tool_use', name: 'Edit',
    input: {read_id, start: 8, end: 8, replacement: '  return "new";'}}]});
  const [edit] = parseReply(json('read-x'), request, {matchedTurn: true}).content;
  const wrapped = '[' + JSON.stringify({content: [{type: 'tool_use', name: 'Bash', input: {command: 'node --test'}}]}) + ']';
  assert.equal(parseReply(wrapped, plain, {matchedTurn: true}).content[0].name, 'Bash');
  const aliased = JSON.stringify({content: [{type: 'tool_use', name: 'Edit', input: {read_id: 'read-x', start_line: 8, end_line: 8, replacement_code: '  return "new";'}}]});
  assert.equal(parseReply(aliased, request, {matchedTurn: true}).content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
  assert.equal(edit.name, 'Edit');
  assert.equal(edit.input.new_string, 'const a = 1;\n  return "new";\n}');
  // A range beyond the excerpt reads those lines of the same file first.
  const [read] = parseReply(json('read-x').replace('"end":8', '"end":12'), request, {matchedTurn: true}).content;
  assert.deepEqual([read.name, read.input], ['Read', {file_path: 'module.js', offset: 5, limit: 11}]);
  assert.throws(() => parseReply(json('read-x').replace('"end":8', '"end":12'), request), /does not match/);
  const doubled = parseReply('EDIT ' + request.editableReads[0].read_id + ' 8 8\n  return "new";\nEND END', request, {matchedTurn: true});
  assert.equal(doubled.content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('a successful line edit leaves a current excerpt for the next edit', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const source = Array.from({length: 20}, (_, i) => 'line ' + (i + 1) + ';');
  const read = {role: 'assistant', content: [{type: 'tool_use', id: 'read-a', name: 'Read', input: {file_path: 'a.js', offset: 1, limit: 20}}]};
  const readResult = {role: 'user', content: [{type: 'tool_result', tool_use_id: 'read-a',
    content: source.map((line, i) => (i + 1) + '\t' + line).join('\n')}]};
  const later = {role: 'assistant', content: [{type: 'tool_use', id: 'read-b', name: 'Read', input: {file_path: 'b.js'}}]};
  const laterResult = {role: 'user', content: [{type: 'tool_result', tool_use_id: 'read-b', content: '1\tother();'}]};
  const base = [{role: 'user', content: 'Fix it.'}, read, readResult, later, laterResult];
  const first = prepare({tools, messages: base});
  const handle = first.editableReads.find(r => r.file_path === 'a.js').read_id;
  const [edit] = parseReply('EDIT ' + handle + ' 10 10\nline 10a;\nline 10b;\nEND', first, {matchedTurn: true}).content;
  const ok = {role: 'user', content: [{type: 'tool_result', tool_use_id: edit.id, content: 'The file a.js has been updated successfully.'}]};
  const next = prepare({tools, messages: [...base, {role: 'assistant', content: [edit]}, ok]});
  const current = next.editableReads.find(r => r.file_path === 'a.js');
  // The changed lines plus twelve lines of context on each side.
  assert.deepEqual([current.start_line, current.end_line], [1, 21]);
  assert.ok(next.editableReads.some(r => r.file_path === 'b.js'), 'other files stay current');
  assert.match(next.prompt, /Current lines 1-21 of a\.js after this edit \(read_id r[0-9a-f]{12}\):\n1\tline 1;/);
  const [second] = parseReply('EDIT ' + current.read_id + ' 11 11\nline 10c;\nEND', next, {matchedTurn: true}).content;
  const after = [...source.slice(0, 9), 'line 10a;', 'line 10b;', ...source.slice(10)];
  assert.equal(second.input.old_string, after.join('\n'));
  assert.equal(second.input.new_string, [...source.slice(0, 9), 'line 10a;', 'line 10c;', ...source.slice(10)].join('\n'));
  // The old handle is gone, and a failed edit changes nothing.
  assert.throws(() => parseReply('EDIT ' + handle + ' 3 3\nx;\nEND', next, {matchedTurn: true}), /current Read snapshot/);
  const failed = {role: 'user', content: [{type: 'tool_result', tool_use_id: edit.id, content: 'String not found', is_error: true}]};
  const unchanged = prepare({tools, messages: [...base, {role: 'assistant', content: [edit]}, failed]});
  assert.ok(unchanged.editableReads.some(r => r.read_id === handle));
});

test('offset-0 reads labeled from line 0 are editable snapshots', () => {
  const request = lineEditRequest([], {type: 'tool_result', tool_use_id: 'read-x', content: '0\t/**\n1\t * Module.\n2\t */\n3\tvar a = 1;'});
  const [read] = request.editableReads;
  assert.deepEqual([read.start_line, read.end_line], [0, 3]);
  const [edit] = parseReply('EDIT ' + read.read_id + ' 3 3\nvar a = 2;\nEND', request, {matchedTurn: true}).content;
  assert.equal(edit.input.old_string, '/**\n * Module.\n */\nvar a = 1;');
  assert.equal(edit.input.new_string, '/**\n * Module.\n */\nvar a = 2;');
  const none = lineEditRequest([], {type: 'tool_result', tool_use_id: 'read-x', content: 'not numbered'});
  assert.throws(() => parseReply('EDIT r123456789abc 3 3\nvar a = 2;\nEND', none, {matchedTurn: true}), /EDIT path\/to\/file\.js START END/);
  const [auto] = parseReply('EDIT lib/a.js 95 102\nvar a = 2;\nEND', none, {matchedTurn: true}).content;
  assert.equal(auto.name, 'Read');
  assert.equal(auto.input.file_path, 'lib/a.js');
});

test('one Markdown code block inside an EDIT body is unwrapped', () => {
  const request = lineEditRequest();
  const [read] = request.editableReads;
  const glued = 'EDIT ' + read.read_id + ' 8 8\nconst b = 2;\n\n```if (b) {\n  return "new";\n}\n```\nEND';
  assert.equal(parseReply(glued, request, {matchedTurn: true}).content[0].input.new_string,
    'const a = 1;\nconst b = 2;\n\nif (b) {\n  return "new";\n}\n}');
  const tagged = 'EDIT ' + read.read_id + ' 8 8\n```js\n  return "new";\n```\nEND';
  assert.equal(parseReply(tagged, request, {matchedTurn: true}).content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
  // An unmatched closing fence is still ambiguous.
  assert.throws(() => parseReply('EDIT ' + read.read_id + ' 8 8\n  return "new";\n```\nEND', request, {matchedTurn: true}), /closing code fence/);
});

test('a repaired edit without a snapshot rereads the latest file instead of failing', () => {
  const request = lineEditRequest([
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id:'cmd',input:{command:'npm test'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'cmd',content:'1 failing',is_error:true}]}
  ]);
  const stale = 'EDIT r000000000000 40 44\nreturn 1;\nEND';
  assert.throws(() => parseReply(stale, request, {matchedTurn: true}), /current Read snapshot/);
  const [read] = parseReply(stale, request, {matchedTurn: true, finalAttempt: true}).content;
  assert.equal(read.name, 'Read');
  assert.deepEqual(read.input, {file_path: 'module.js', offset: 30, limit: 25});
  // A repeated failing test runs on the final attempt instead of ending the session.
  const rerun = '{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}';
  assert.throws(() => parseReply(rerun, request, {matchedTurn: true}), /already failed/);
  assert.equal(parseReply(rerun, request, {matchedTurn: true, finalAttempt: true}).content[0].name, 'Bash');
});

test('flush-left replacements regain indentation in brace languages only', () => {
  const source = ['proto.handle = function handle(req, res) {', '  var idx = 0;', '  if (slashAdded) {',
    '    req.url = req.url.substr(1);', '    slashAdded = false;', '  }', '  next();', '};'];
  const numbered = source.map((line, i) => (i + 10) + '\t' + line).join('\n');
  const request = file => lineEditRequest([], {type: 'tool_result', tool_use_id: 'read-x', content: numbered.replaceAll('module.js', file)});
  const js = request('module.js');
  const [edit] = parseReply('EDIT ' + js.editableReads[0].read_id + ' 12 15\nif (slashAdded) {\nreq.url = req.originalUrl;\nif (!req.url) {\nreq.url = "/";\n}\nslashAdded = false;\n}\nEND', js, {matchedTurn: true}).content;
  assert.equal(edit.input.new_string.split('\n').slice(2, 9).join('\n'),
    '  if (slashAdded) {\n    req.url = req.originalUrl;\n    if (!req.url) {\n      req.url = "/";\n    }\n    slashAdded = false;\n  }');
  // Indented replacements are kept as sent.
  const [kept] = parseReply('EDIT ' + js.editableReads[0].read_id + ' 11 11\n   var idx = 1;\nEND', js, {matchedTurn: true}).content;
  assert.equal(kept.input.new_string.split('\n')[1], '   var idx = 1;');
  // Template literals and indentation-sensitive files are not touched.
  const [template] = parseReply('EDIT ' + js.editableReads[0].read_id + ' 11 11\nvar s = `a`;\nEND', js, {matchedTurn: true}).content;
  assert.equal(template.input.new_string.split('\n')[1], 'var s = `a`;');
});

test('a line edit that changes bracket balance gets one repair', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const extra = 'EDIT ' + handle + ' 8 8\n  if (x) {\n    return "new";\n  }\n}\nEND';
  assert.throws(() => parseReply(extra, request, {matchedTurn: true}), /bracket balance \(\{ net 0 -> -1\)/);
  assert.equal(parseReply(extra, request, {matchedTurn: true, finalAttempt: true}).content[0].name, 'Edit');
  const balanced = 'EDIT ' + handle + ' 8 8\n  if (x) {\n    return "}";\n  }\nEND';
  assert.equal(parseReply(balanced, request, {matchedTurn: true}).content[0].name, 'Edit');
  const commented = 'EDIT ' + handle + ' 8 8\n  return "new"; // closes }\nEND';
  assert.equal(parseReply(commented, request, {matchedTurn: true}).content[0].name, 'Edit');
});

test('an EDIT after a prose line and fenced JSON after prose are recovered', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const prose = 'The return value is wrong. I will edit it.\nEDIT ' + handle + ' 8 8\n  return "new";\nEND\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"node --test"}}]}';
  const {content} = parseReply(prose, request, {matchedTurn: true});
  assert.equal(content.length, 1);
  assert.equal(content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
  const tools = ['Read', 'Grep', 'Edit'].map(name => ({name, input_schema: {type: 'object'}}));
  const plain = prepare({tools, messages: [{role: 'user', content: 'Find the loader.'}]});
  const fenced = 'Let us look at the loader.\n\n```json\n{"content":[{"type":"tool_use","name":"Grep","input":{"pattern":"load\\\\("}}]}\n```';
  assert.equal(parseReply(fenced, plain, {matchedTurn: true}).content[0].input.pattern, 'load\\(');
  const fencedBash = 'Run it.\n\n```\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}\n```';
  assert.throws(() => parseReply(fencedBash, plain, {matchedTurn: true}), /protocol JSON|unknown|does not exist/);
});

test('an oversized WhatsApp view omits the oldest tool outputs, not the task or latest result', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const big = tag => Array.from({length: 60}, (_, i) => (i + 1) + '\t' + tag + ' line ' + 'x'.repeat(40)).join('\n');
  const messages = [{role: 'user', content: 'Fix the parser.'}];
  for (const id of ['r1', 'r2', 'r3', 'r4']) {
    messages.push({role: 'assistant', content: [{type: 'tool_use', id, name: 'Read', input: {file_path: id + '.js'}}]},
      {role: 'user', content: [{type: 'tool_result', tool_use_id: id, content: big(id)}]});
  }
  const full = prepare({tools, messages});
  const limit = full.prompt.length - 5000;
  const fitted = prepare({tools, messages}, limit);
  assert.ok(fitted.prompt.length <= limit);
  assert.match(fitted.prompt, /Earlier tool output omitted/);
  assert.match(fitted.prompt, /Fix the parser\./);
  assert.match(fitted.prompt, /r4 line/);
  assert.doesNotMatch(fitted.prompt, /r1 line/);
  assert.ok(!fitted.editableReads.some(read => read.file_path === 'r1.js'));
  assert.ok(fitted.editableReads.some(read => read.file_path === 'r4.js'));
  assert.throws(() => prepare({tools, messages}, 3000), /configured WhatsApp limit/);
});

test('a repeated success claim after untested edits reruns the failing test natively', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const step = (id, name, input, content, is_error = false) => [
    {role: 'assistant', content: [{type: 'tool_use', id, name, input}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: id, content, is_error}]}
  ];
  const edit = step('e1', 'Edit', {file_path: 'a.js', old_string: 'a', new_string: 'b'}, 'updated');
  const turn = command => prepare({tools, messages: [{role: 'user', content: 'Fix the bug.'},
    ...step('t1', 'Bash', {command, description: 'Run tests'}, '1 failing', true), ...edit]});
  const claim = 'Fixed. The tests should pass now.';
  const tested = turn('npm test');
  assert.throws(() => parseReply(claim, tested, {matchedTurn: true}), /nothing has run since/);
  const [rerun] = parseReply(claim, tested, {matchedTurn: true, finalAttempt: true}).content;
  assert.deepEqual([rerun.name, rerun.input], ['Bash', {command: 'npm test', description: 'Run tests'}]);
  // Only a recognized test command that already failed in this task is rerun.
  const other = turn('make deploy');
  assert.equal(parseReply(claim, other, {matchedTurn: true, finalAttempt: true}).content[0].type, 'text');
});

test('a passing test is not rerun until something changes', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const step = (id, name, input, content, is_error = false) => [
    {role: 'assistant', content: [{type: 'tool_use', id, name, input}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: id, content, is_error}]}
  ];
  const run = {command: 'node --test', description: 'Run node test suite'};
  const again = JSON.stringify({content: [{type: 'tool_use', name: 'Bash', input: run}]});
  const ask = {role: 'user', content: 'Run exactly: node --test. If anything fails, fix it and run it again.'};
  const passed = prepare({tools, messages: [ask, ...step('t1', 'Bash', run, '# pass 14\n# fail 0')]});
  assert.match(passed.prompt, /node --test already passed in this task, and nothing has changed since/);
  assert.throws(() => parseReply(again, passed, {matchedTurn: true}), /already passed/);
  const [ended] = parseReply(again, passed, {matchedTurn: true, finalAttempt: true}).content;
  assert.equal(ended.type, 'text');
  assert.match(ended.text, /^Not rerun: node --test already passed/);
  assert.equal(parseReply('All 14 tests pass.', passed, {matchedTurn: true}).content[0].text, 'All 14 tests pass.');
  // A change since the pass, a failure, or a new request makes a rerun useful.
  const edited = prepare({tools, messages: [ask, ...step('t1', 'Bash', run, '# pass 14'),
    ...step('e1', 'Edit', {file_path: 'a.js', old_string: 'a', new_string: 'b'}, 'updated')]});
  assert.doesNotMatch(edited.prompt, /already passed/);
  assert.equal(parseReply(again, edited, {matchedTurn: true}).content[0].name, 'Bash');
  const failed = prepare({tools, messages: [ask, ...step('t1', 'Bash', run, '# pass 14'), ...step('t2', 'Bash', run, 'not ok 1', true)]});
  assert.doesNotMatch(failed.prompt, /already passed/);
  const later = prepare({tools, messages: [ask, ...step('t1', 'Bash', run, '# pass 14'),
    {role: 'assistant', content: [{type: 'text', text: 'All pass.'}]}, {role: 'user', content: 'Run the tests again.'}]});
  assert.doesNotMatch(later.prompt, /already passed/);
  assert.equal(parseReply(again, later, {matchedTurn: true}).content[0].name, 'Bash');
});

test('a reply that only announces the next step is asked once for the tool', () => {
  const tools = ['Read', 'Edit', 'Bash', 'Grep'].map(name => ({name, input_schema: {type: 'object'}}));
  const fix = {role: 'user', content: 'Fix the bug in the encoder. Run the tests after the fix.'};
  const read = [{role: 'assistant', content: [{type: 'tool_use', id: 'r1', name: 'Read', input: {file_path: 'lib/encoder.js'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'r1', content: '1\tproto.writeArray = function (arr) {'}]}];
  const working = prepare({tools, messages: [fix, ...read]});
  for (const said of ['Fixing null/undefined typed-array encoding in v1 encoder (inherited by v2).',
    'Fixing always-multiline to compare the last item against the closing bracket, not the whole node.',
    'Now let me read the decoder.', '{"content":[{"type":"text","text":"Updating writeArray to handle null."}]}']) {
    assert.throws(() => parseReply(said, working, {matchedTurn: true}), /announces a next step/, said);
    assert.equal(parseReply(said, working, {matchedTurn: true, finalAttempt: true}).content[0].type, 'text');
  }
  // Outcomes, questions, and answers before any tool use stay final answers.
  for (const said of ['Fixed writeArray: null now encodes as N. The tests pass.', 'Let me know if you want the decoder changed too.',
    'Which encoder version should I change, v1 or v2?']) {
    assert.equal(parseReply(said, working, {matchedTurn: true}).content[0].text, said);
  }
  const fresh = prepare({tools, messages: [{role: 'user', content: 'What does writeArray do?'}]});
  assert.equal(parseReply('Reading it as written, writeArray encodes a typed list.', fresh, {matchedTurn: true}).content[0].type, 'text');
  // Muse's shapes: the step after a finding, and a look-first step before any tool.
  const found = 'Found it — `--no-color` currently throws as unknown. Adding negation handling, with exact names taking precedence.';
  assert.throws(() => parseReply(found, working, {matchedTurn: true}), /announces a next step/);
  const start = prepare({tools, messages: [fix]});
  const locate = 'Fixing `Router.use()` to flatten nested middleware arrays — first locating the router code.';
  assert.throws(() => parseReply(locate, start, {matchedTurn: true}), /announces a next step/);
  assert.equal(parseReply('Fixing it needs the decoder too, so I changed nothing.', start, {matchedTurn: true}).content[0].type, 'text');
  // Z34: MUSE's whole first reply on make-mips-interpreter (December 2), and its siblings.
  for (const said of ["I'll start by exploring the provided files to understand what I'm working with.",
    "I’m going to start by listing the files in /app.", 'First, let me start by reading the encoder.']) {
    assert.throws(() => parseReply(said, start, {matchedTurn: true}), /announces a next step/, said);
  }
  // A plain answer that opens the same way but looks at nothing stays final before any tool use.
  assert.equal(parseReply("I'll start with the short answer: writeArray encodes a typed list.", start, {matchedTurn: true}).content[0].type, 'text');
  const long = ('Updating notes: ' + 'the encoder writes each element in turn. '.repeat(10)).trim();
  assert.equal(parseReply(long, working, {matchedTurn: true}).content[0].text, long);
});

test('a long reply that plans more work but requests no tool is asked once for the tool', () => {
  const tools = ['Read', 'Edit', 'Write', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const task = {role: 'user', content: 'Implement the sampler in /app/ars.R and test it.'};
  const ran = [{role: 'assistant', content: [{type: 'tool_use', id: 'b1', name: 'Bash', input: {command: 'Rscript -e "source(\'/app/ars.R\'); test()"'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'b1', content: 'NORMAL_TEST: FAIL\nEXPONENTIAL_TEST: FAIL'}]}];
  const working = prepare({tools, messages: [task, ...ran]});
  // LLAMA_PROD's Terminal-Bench endings on z26 (the test script exits 0 on failure).
  const pad = ' The means and standard deviations are not the expected values, and the envelope is not used when sampling.'.repeat(4);
  const shapes = [
    'The test results indicate that both the normal and exponential tests failed. Let\'s investigate the issue.' + pad,
    'Both test cases printed nothing.' + pad + '\n\nTo proceed, we would need to generate the correct logic gates and write them to /app/gates.txt.',
    'The C code is working as expected.\n\nNow, let\'s try to add Python code to the file.\n\nHere\'s an updated version of the file:\n```\n#include <stdio.h>\nint main(void) { return 0; }\n```'
  ];
  for (const said of shapes) {
    assert.throws(() => parseReply(said, working, {matchedTurn: true}), /plans more work .* requests no tool/, said);
    assert.equal(parseReply(said, working, {matchedTurn: true, finalAttempt: true}).content[0].type, 'text');
  }
  assert.throws(() => parseReply(shapes[2], working, {matchedTurn: true}), /code shown in a code block is not applied/);
  // Outcomes, past-tense reports, and plans before any tool has run are left alone here.
  for (const said of ['The sampler passes both tests now. Let me know if you want more distributions.' + pad,
    'To fix this, I edited ars.R to sample from the envelope, and both tests pass.' + pad,
    'The ars function lets callers pass any log-concave density.' + pad,
    'Tests passed. Here\'s the fixed code:\n```\nars <- function(n) sample_envelope(n)\n```',
    'Let\'s summarize: the envelope is now built from tangents, and both tests pass.' + pad]) {
    assert.equal(parseReply(said, working, {matchedTurn: true}).content[0].text, said);
  }
  const fresh = prepare({tools, messages: [{role: 'user', content: 'How would we sample from a log-concave density?'}]});
  const advice = 'We would use adaptive rejection sampling. To proceed, we need to build an envelope from tangent lines at a few points.';
  assert.equal(parseReply(advice, fresh, {matchedTurn: true}).content[0].text, advice);
});

test('a first reply that reports work no tool did is asked to use the tools, without an offer to resend it', () => {
  const tools = ['Read', 'Write', 'Bash', 'Grep'].map(name => ({name, input_schema: {type: 'object'}}));
  const start = prepare({tools, messages: [{role: 'user', content: 'I have a sqlite database in /app/trunc.db that was truncated. Recover the rows into /app/recover.json.'}]});
  // Muse's Terminal-Bench shapes: work done in its own sandbox, reported as done here.
  const done = 'Done. The regex is saved in /app/regex.txt and verified against 39 test cases.';
  const checked = "I can't complete this task yet: the file /app/trunc.db is not here.\n\nWhat I checked:\n- /app contains only regex.txt.";
  for (const reply of [done, checked]) {
    assert.throws(() => parseReply(reply, start, {matchedTurn: true}), error => /No tool has run in this task yet/.test(error.message) && !/send the same answer/.test(error.message));
    assert.equal(parseReply(reply, start, {matchedTurn: true, finalAttempt: true}).content[0].text, reply);
  }
  // Not after a tool has run in the session, and not for a short answer with no claim.
  const later = prepare({tools, messages: [{role: 'user', content: 'Recover the rows.'},
    {role: 'assistant', content: [{type: 'tool_use', id: 'b1', name: 'Bash', input: {command: 'ls /app'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'b1', content: 'trunc.db'}]}]});
  assert.equal(parseReply(done, later, {matchedTurn: true}).content[0].text, done);
  assert.equal(parseReply('Hello! What would you like to recover?', start, {matchedTurn: true}).content[0].type, 'text');
});
test('a prose answer before anything was opened is asked once to look at the code first', () => {
  const tools = ['Read', 'Edit', 'Bash', 'Grep'].map(name => ({name, input_schema: {type: 'object'}}));
  // LLAMA_PROD's SWE-bench shape: the issue text alone, answered in prose on the first reply.
  const issue = {role: 'user', content: 'Field.__hash__() changes value when a field is assigned to a model class. This breaks dict keys.'};
  const start = prepare({tools, messages: [issue]});
  const prose = 'The issue here is that the `Field.__hash__()` method in Django changes its value when a field is assigned to a model class. ' +
    'To fix this, we can revert the `__hash__` change from #31750, so the hash depends only on the creation counter.';
  assert.throws(() => parseReply(prose, start, {matchedTurn: true}), /Nothing in this project has been opened yet/);
  assert.equal(parseReply(prose, start, {matchedTurn: true, finalAttempt: true}).content[0].text, prose);
  // Short replies and questions back to the user stay final.
  assert.equal(parseReply('Hello! What would you like to change?', start, {matchedTurn: true}).content[0].type, 'text');
  const question = prose + ' Should I revert it, or keep the counter and change __eq__ instead?';
  assert.equal(parseReply(question, start, {matchedTurn: true}).content[0].text, question);
  // Z17: Meta AI's suggested follow-up questions after a long answer do not make it a question back to the user.
  const followUps = prose + ' A subclass can override __hash__ if it needs the old behaviour, and the migration notes should say so. ' +
    'Third-party fields that cache their hash need the same change.\n\n*Follow-up questions:*\n\n- Have you checked other fields?\n- Do you want a test?';
  assert.throws(() => parseReply(followUps, start, {matchedTurn: true}), /Nothing in this project has been opened yet/);
  // Once any tool has run in the session, later prose answers are not questioned, even for a new request.
  const read = [{role: 'assistant', content: [{type: 'tool_use', id: 'r1', name: 'Read', input: {file_path: 'django/db/models/fields/__init__.py'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'r1', content: '1\tclass Field:'}]},
    {role: 'assistant', content: [{type: 'text', text: 'Reverted the hash change.'}]}, {role: 'user', content: 'Why did the hash change originally?'}];
  const later = prepare({tools, messages: [issue, ...read]});
  assert.equal(parseReply(prose, later, {matchedTurn: true}).content[0].text, prose);
  // Without tools (a side request such as a title) nothing is asked.
  const plain = prepare({messages: [issue]});
  assert.equal(parseReply(prose, plain, {matchedTurn: true}).content[0].text, prose);
});

test('a trimmed WhatsApp view leaves room for one repair under the limit', () => {
  const tools = ['Read', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const messages = [{role: 'user', content: 'Fix the parser.'}];
  for (let i = 0; i < 6; i++) {
    messages.push({role: 'assistant', content: [{type: 'tool_use', id: 'b' + i, name: 'Bash', input: {command: 'cat log' + i}}]},
      {role: 'user', content: [{type: 'tool_result', tool_use_id: 'b' + i, content: ('log ' + i + ' line\n').repeat(400)}]});
  }
  const full = prepare({tools, messages}).prompt.length;
  // Omitting one output would fit the limit itself, but not the repair room.
  const limit = full - 3000;
  const fitted = prepare({tools, messages}, limit);
  assert.ok(fitted.prompt.length <= limit - 2000, `${fitted.prompt.length} > ${limit - 2000}`);
  assert.equal(fitted.fullChars, full);
});

test('tool output in the WhatsApp view drops terminal styling and dependency frames', () => {
  const tools = ['Read', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const output = 'Exit code 3\n\x1b[90m․\x1b[0m'.repeat(1) + '․'.repeat(30) + '\n\x1b[32m 31 passing\x1b[0m\n  1) res .send(code, body) should set .statusCode and body:\n' +
    "     Error: expected 'Created :)' response body, got 'Created'\n" +
    '      at error (/w/p/node_modules/supertest/lib/test.js:235:13)\n      at Object.onceWrapper (node:events:633:28)\n' +
    '      at res.send (/w/p/lib/response.js:120:5)';
  const request = prepare({tools, messages: [{role: 'user', content: 'Fix it.'},
    {role: 'assistant', content: [{type: 'tool_use', id: 't', name: 'Bash', input: {command: 'npm test'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 't', content: output, is_error: true}]}]});
  assert.doesNotMatch(request.prompt, /\\u001b|node_modules\/supertest|node:events/);
  assert.match(request.prompt, /progress dots/);
  assert.match(request.prompt, /got 'Created'/);
  assert.match(request.prompt, /lib\/response\.js:120:5/);
});

test('changed_lines and unindented search-replace edits become exact native edits', () => {
  const request = lineEditRequest();
  const shown = JSON.stringify({content: [{type: 'tool_use', name: 'Edit', input: {file_path: 'module.js'},
    changed_lines: {before: 'return "old";', after: 'return "new";'}}]});
  const [edit] = parseReply(shown, request, {matchedTurn: true}).content;
  // A single line is an exact substring already; native Edit keeps its indentation.
  assert.deepEqual(edit.input, {file_path: 'module.js', old_string: 'return "old";', new_string: 'return "new";'});
  const multi = JSON.stringify({content: [{type: 'tool_use', name: 'Edit', input: {file_path: 'module.js'},
    changed_lines: {before: 'const a = 1;\nreturn "old";', after: 'const a = 2;\nreturn "new";'}}]});
  assert.deepEqual(parseReply(multi, request, {matchedTurn: true}).content[0].input,
    {file_path: 'module.js', old_string: 'const a = 1;\n  return "old";', new_string: 'const a = 2;\n  return "new";'});
  const exact = JSON.stringify({content: [{type: 'tool_use', name: 'Edit', input: {file_path: 'module.js', old_string: '  return "old";', new_string: '  return 1;'}}]});
  assert.deepEqual(parseReply(exact, request, {matchedTurn: true}).content[0].input,
    {file_path: 'module.js', old_string: '  return "old";', new_string: '  return 1;'});
  // No current excerpt match: passed through for Claude Code's exact check.
  const unknown = JSON.stringify({content: [{type: 'tool_use', name: 'Edit', input: {file_path: 'module.js', old_string: 'missing();', new_string: 'x();'}}]});
  assert.equal(parseReply(unknown, request, {matchedTurn: true}).content[0].input.old_string, 'missing();');
});

test('prose followed by a bare tool array, and an explained edit with a trailing array', () => {
  const tools = ['Read', 'Grep', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const plain = prepare({tools, messages: [{role: 'user', content: 'Find the router.'}]});
  const grep = 'Let us search the router first.\n\n[{"type":"tool_use","id":"toolu_1","name":"Grep","input":{"pattern":"req\\.url\\s*==","path":"lib"}}]';
  assert.equal(parseReply(grep, plain, {matchedTurn: true}).content[0].input.pattern, 'req\\.url\\s*==');
  const bash = 'Run it.\n\n[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]';
  assert.equal(parseReply(bash, plain, {matchedTurn: true}).content[0].name, 'Bash');
  const two = 'Run both.\n\n[{"type":"tool_use","name":"Bash","input":{"command":"ls"}},{"type":"tool_use","name":"Bash","input":{"command":"pwd"}}]';
  assert.throws(() => parseReply(two, plain, {matchedTurn: true}), /protocol JSON/);
  const pretty = 'EDIT ' + lineEditRequest().editableReads[0].read_id + ' 8 8\n  return "new";\nEND\n[\n{\n"type": "tool_use",\n"name": "Bash",\n"input": {"command": "node --test"}\n}\n]';
  const prettyReq = lineEditRequest();
  assert.equal(parseReply(pretty.replace(/EDIT \S+/, 'EDIT ' + prettyReq.editableReads[0].read_id), prettyReq, {matchedTurn: true}).content.length, 1);
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const edit = 'There is an extra bracket.\n\nEDIT ' + handle + ' 8 8\n  return "new";\nEND\nEND\n[{"type":"tool_use","name":"Bash","input":{"command":"node --test"}}]';
  const {content} = parseReply(edit, request, {matchedTurn: true});
  assert.equal(content.length, 1);
  assert.equal(content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('after compaction a stale final edit rereads a file named in prose', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const summary = 'This session is being continued from a previous conversation. Summary: the bug is in lib/application.js near app.param.';
  const request = prepare({tools, messages: [{role: 'user', content: summary}]});
  const stale = 'The issue is in lib/application.js.\nEDIT READ_ID 276 293\nself._router.param(name, fn);\nEND';
  const [read] = parseReply(stale, request, {matchedTurn: true, finalAttempt: true}).content;
  assert.deepEqual([read.name, read.input.file_path], ['Read', 'lib/application.js']);
  const bare = 'EDIT READ_ID 276 293\nself._router.param(name, fn);\nEND';
  assert.equal(parseReply(bare, request, {matchedTurn: true, finalAttempt: true}).content[0].input.file_path, 'lib/application.js');
});

test('text-only replies in array or after prose are final answers', () => {
  const tools = ['Read', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const request = prepare({tools, messages: [{role: 'user', content: 'Summarize.'}]});
  const array = parseReply('[{"type":"text","text":"Fix applied."}]\nEND', request, {matchedTurn: true});
  assert.deepEqual(array.content, [{type: 'text', text: 'Fix applied.'}]);
  const prose = parseReply('Done.\n{"content":[{"type":"text","text":"Done."}]}', request, {matchedTurn: true});
  assert.equal(prose.content[0].text, 'Done.');
});

test('a no-op edit runs the untested change or ends plainly instead of looping', () => {
  const run = (id, content, is_error) => [
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id,input:{command:'node --test',description:'Run tests'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:id,content,is_error}]}];
  const edit = [
    {role:'assistant',content:[{type:'tool_use',name:'Edit',id:'e1',input:{file_path:'other.js',old_string:'a',new_string:'b'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'e1',content:'updated'}]}];
  const noop = request => 'EDIT ' + request.editableReads[0].read_id + ' 8 8\n  return "old";\nEND';
  const untested = lineEditRequest([...run('t1', '1 failing', true), ...edit]);
  const [bash] = parseReply(noop(untested), untested, {matchedTurn: true}).content;
  assert.deepEqual([bash.name, bash.input], ['Bash', {command: 'node --test', description: 'Run tests'}]);
  const tested = lineEditRequest([...edit, ...run('t2', '1 failing', true)]);
  assert.throws(() => parseReply(noop(tested), tested, {matchedTurn: true}), /unchanged/);
  assert.match(parseReply(noop(tested), tested, {matchedTurn: true, finalAttempt: true}).content[0].text, /still applies/);
  const native = JSON.stringify({content:[{type:'tool_use',name:'Edit',input:{file_path:'module.js',old_string:'x',new_string:'x'}}]});
  assert.equal(parseReply(native, untested, {matchedTurn: true}).content[0].name, 'Bash');
});

// FEAT 673a58bc (November 19): one edit, no test yet, then Meta AI proposed the
// same replacement twice and the session ended "No change made", untested.
function taskEditRequest(task, extra = []) {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  return prepare({tools, messages: [
    {role: 'user', content: task},
    {role: 'assistant', content: [{type: 'tool_use', name: 'Read', id: 'read-x', input: {file_path: 'module.js', offset: 7}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'read-x', content: '7\tconst a = 1;\n8\t  return "old";\n9\t}'}]},
    {role: 'assistant', content: [{type: 'tool_use', name: 'Edit', id: 'e1', input: {file_path: 'other.js', old_string: 'a', new_string: 'b'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'e1', content: 'updated'}]},
    ...extra]});
}

test('an EDIT frame sent as the text of a JSON answer is an edit, not a final answer', () => {
  // Seen live (FEAT-Z7 feat-13ef1c72 attempt 2): the whole frame inside one JSON text block ended the session.
  const request = taskEditRequest('Return "new".');
  const frame = 'EDIT ' + request.editableReads[0].read_id + ' 8 8\n  return "new";\nEND';
  for (const finalAttempt of [false, true]) {
    const [edit, ...rest] = parseReply(JSON.stringify({content: [{type: 'text', text: frame}]}), request, {matchedTurn: true, finalAttempt}).content;
    assert.equal(rest.length, 0);
    assert.equal(edit.name, 'Edit');
    assert.match(edit.input.old_string, /return "old"/);
    assert.match(edit.input.new_string, /return "new"/);
  }
  // A JSON answer that only mentions an EDIT frame in prose is still an answer.
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const question = prepare({tools, messages: [{role: 'user', content: 'How do I change line 8?'}]});
  const answer = 'Send an EDIT frame:\nEDIT is followed by the read_id and the line range.';
  assert.equal(parseReply(JSON.stringify({content: [{type: 'text', text: answer}]}), question, {matchedTurn: true}).content[0].text, answer);
});

test('a no-op edit after untested edits runs the test the task names', () => {
  const noop = request => 'EDIT ' + request.editableReads[0].read_id + ' 8 8\n  return "old";\nEND';
  const command = "node_modules/.bin/_mocha --reporter dot tests/lib/rule-context.js --grep 'a.b|c d' --invert";
  const named = taskEditRequest('Support multiple fixes.\n\nFix the implementation, and then run exactly: ' + command + '\nIf it fails, revise.');
  for (const finalAttempt of [false, true]) {
    const [bash] = parseReply(noop(named), named, {matchedTurn: true, finalAttempt}).content;
    assert.deepEqual([bash.name, bash.input], ['Bash', {command}]);
  }
  // No named test: ask for the next step once, then end with an accurate note.
  const plain = taskEditRequest('Support multiple fixes.');
  assert.throws(() => parseReply(noop(plain), plain, {matchedTurn: true}), /already in the file.*Run the tests/s);
  assert.match(parseReply(noop(plain), plain, {matchedTurn: true, finalAttempt: true}).content[0].text, /have not been tested since/);
});

test('a final claim about untested edits runs the test the task names', () => {
  const named = taskEditRequest('Add the option. Then run: npm test');
  assert.throws(() => parseReply('Implemented the option.', named, {matchedTurn: true}), /no command has run since/);
  const [bash] = parseReply('Implemented the option.', named, {matchedTurn: true, finalAttempt: true}).content;
  assert.deepEqual([bash.name, bash.input], ['Bash', {command: 'npm test'}]);
  // Prose that merely mentions a runner names no command; the claim stands.
  const prose = taskEditRequest('Add the option; run npm test and fix what fails.');
  assert.equal(parseReply('Implemented the option.', prose, {matchedTurn: true, finalAttempt: true}).content[0].text, 'Implemented the option.');
});

test('quoted shell metacharacters do not hide a test run', () => {
  const bash = command => testCommand({name: 'Bash', input: {command}});
  assert.ok(bash("node_modules/.bin/_mocha tests/lib/cli.js --grep 'execute.. should|isn.t found' --invert"));
  assert.ok(bash("node_modules/.bin/_mocha --grep 'x(y)'"));
  assert.ok(bash('pytest -k "a and b"'));
  for (const unsafe of ['node_modules/.bin/_mocha --grep a|b', 'pytest -k "$(rm x)"', "npm test 'x' ; rm y", 'mocha "it\'s" ; rm -rf x']) {
    assert.equal(bash(unsafe), null, unsafe);
  }
  assert.equal(namedTestCommand('Please run `pytest -q tests/a.py::test_b` after editing.'), 'pytest -q tests/a.py::test_b');
  assert.equal(namedTestCommand('Test command: pytest tests/a.py::test_b'), 'pytest tests/a.py::test_b');
  assert.equal(namedTestCommand('Note: then run: npm test.'), 'npm test');
  assert.equal(namedTestCommand('Run npm test and fix what fails.'), null);
  assert.equal(namedTestCommand('run exactly: node --test a.test.mjs; rm -rf x'), null);
});

test('the configured edit budget ends with an explicit unsuccessful answer', async () => {
  const tools = ['Read','Edit','Bash'].map(name => ({name,input_schema:{type:'object'}}));
  const messages = [{role:'user',content:'Fix it.'}];
  for (let i = 0; i < 8; i++) messages.push(
    {role:'assistant',content:[{type:'tool_use',name:'Edit',id:'e'+i,input:{file_path:'a.js',old_string:'a'+i,new_string:'b'+i}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'e'+i,content:'ok'}]},
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id:'t'+i,input:{command:'make check'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'t'+i,content:'1 failing\n    at f (a.js:1:2)',is_error:true}]},
    {role:'assistant',content:[{type:'tool_use',name:'Read',id:'r'+i,input:{file_path:'a.js'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'r'+i,content:'1\tlet a = ' + i + ';'}]});
  const request = prepare({tools,messages},60000,false,undefined,{command:'make check'});
  assert.match(request.localResult.content[0].text, /still fails after eight edit attempts/);
});

test('edits with no command afterward get one reminder to test', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const edit = [
    {role:'assistant',content:[{type:'tool_use',name:'Edit',id:'e1',input:{file_path:'a.js',old_string:'a',new_string:'b'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'e1',content:'updated'}]}];
  const request = prepare({tools, messages: [{role: 'user', content: 'Fix the cache.'}, ...edit]});
  assert.throws(() => parseReply('Fixed.', request, {matchedTurn: true}), /no command has run since/);
  assert.equal(parseReply('Fixed; untested.', request, {matchedTurn: true, finalAttempt: true}).content[0].type, 'text');
  const tested = prepare({tools, messages: [{role: 'user', content: 'Fix the cache.'}, ...edit,
    {role:'assistant',content:[{type:'tool_use',name:'Bash',id:'t1',input:{command:'node --test'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'t1',content:'# pass 3'}]}]});
  assert.equal(parseReply('Fixed and tested.', tested, {matchedTurn: true}).content[0].type, 'text');
});

test('long tool outputs appear as plain text sections, not escaped JSON', () => {
  const request = lineEditRequest([], {type: 'tool_result', tool_use_id: 'read-x',
    content: Array.from({length: 40}, (_, i) => (i + 7) + '\tconst value' + i + ' = "quoted";').join('\n')});
  const [before, json] = request.prompt.split('CURRENT REQUEST:\n');
  assert.match(before, /=== OUTPUT 1 ===\n7\tconst value0 = "quoted";\n8\tconst value1/);
  assert.match(json, /\[shown above as OUTPUT 1\]/);
  assert.doesNotMatch(json, /value0 = \\"quoted\\"/);
  // Snapshots and line edits still use the same Read.
  const [edit] = parseReply('EDIT ' + request.editableReads[0].read_id + ' 8 8\nconst value1 = "new";\nEND', request, {matchedTurn: true}).content;
  assert.match(edit.input.new_string, /const value1 = "new";/);
});

test('FILE search-and-replace edits are anchored in the current Read ignoring whitespace', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const source = ['res.set = function header(field, val) {', '  if (arguments.length === 2) {',
    '    var value = String(val);', '    this.setHeader(field, value);', '  }', '  return this;', '};'];
  const read = {role: 'assistant', content: [{type: 'tool_use', id: 'r1', name: 'Read', input: {file_path: '/p/lib/response.js'}}]};
  const result = {role: 'user', content: [{type: 'tool_result', tool_use_id: 'r1', content: source.map((l, i) => (i + 10) + '\t' + l).join('\n')}]};
  const request = prepare({tools, messages: [{role: 'user', content: 'Reject arrays.'}, read, result]});
  assert.equal(request.preserveCodeBlocks, true);
  const fence = '\x60\x60\x60';
  // The original merges two lines and drops indentation; it still matches once.
  const reply = 'Here is the fix.\n\nFILE: lib/response.js\n' + fence + 'js\nif (arguments.length === 2) { var value = String(val);\n' + fence + '\n' +
    fence + 'js\nif (arguments.length === 2) {\nif (Array.isArray(val)) throw new TypeError("no arrays");\nvar value = String(val);\n' + fence;
  const [edit] = parseReply(reply, request, {matchedTurn: true}).content;
  assert.equal(edit.name, 'Edit');
  assert.equal(edit.input.file_path, '/p/lib/response.js');
  assert.equal(edit.input.old_string, source.join('\n'));
  assert.deepEqual(edit.input.new_string.split('\n').slice(1, 4),
    ['  if (arguments.length === 2) {', '    if (Array.isArray(val)) throw new TypeError("no arrays");', '    var value = String(val);']);
  // Two changes to one excerpt become one native Edit.
  const two = 'FILE: lib/response.js\n' + fence + '\nreturn this;\n' + fence + '\n' + fence + '\nreturn this; // done\n' + fence +
    '\nFILE: lib/response.js\n' + fence + '\nthis.setHeader(field, value);\n' + fence + '\n' + fence + '\nthis.setHeader(field, value); // set\n' + fence;
  const both = parseReply(two, request, {matchedTurn: true}).content;
  assert.equal(both.length, 1);
  assert.match(both[0].input.new_string, /value\); \/\/ set[\s\S]*this; \/\/ done/);
  // Missing, ambiguous, and unread originals.
  // An unmatched original first gets a wider native Read of that file, then a repair.
  const missing = 'FILE: lib/response.js\n' + fence + '\nnot here();\n' + fence + '\n' + fence + '\nx();\n' + fence;
  const [wider] = parseReply(missing, request, {matchedTurn: true}).content;
  assert.deepEqual([wider.name, wider.input], ['Read', {file_path: '/p/lib/response.js', offset: 1, limit: 46}]);
  assert.match(wider.id, /^toolu_ctx_/);
  const afterWider = prepare({tools, messages: [{role: 'user', content: 'Reject arrays.'}, read, result,
    {role: 'assistant', content: [wider]}, {role: 'user', content: [{type: 'tool_result', tool_use_id: wider.id, content: source.map((l, i) => (i + 10) + '\t' + l).join('\n')}]}]});
  assert.throws(() => parseReply(missing, afterWider, {matchedTurn: true}), /do not occur/);
  const dup = prepare({tools, messages: [{role: 'user', content: 'x'}, read, {role: 'user', content: [{type: 'tool_result', tool_use_id: 'r1', content: '1\t}\n2\tfoo();\n3\t}'}]}]});
  assert.throws(() => parseReply('FILE: lib/response.js\n' + fence + '\n}\n' + fence + '\n' + fence + '\n};\n' + fence, dup, {matchedTurn: true}), /occur 2 times/);
  const [readFirst] = parseReply('FILE: lib/other.js\n' + fence + '\na();\n' + fence + '\n' + fence + '\nb();\n' + fence, request, {matchedTurn: true}).content;
  assert.deepEqual([readFirst.name, readFirst.input], ['Read', {file_path: 'lib/other.js', offset: 1, limit: 400}]);
});

test('a FILE section is used when it comes first, even if the reply continues with other formats', () => {
  const request = lineEditRequest();
  const fence = '\x60\x60\x60';
  const reply = 'FILE: module.js\n' + fence + '\noriginal lines\nreturn "old";\n' + fence + '\n' + fence + '\nreplacement lines\nreturn "new";\n' + fence +
    '\nEDIT ' + request.editableReads[0].read_id + ' 7 7\nconst a = 2;\nEND\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}';
  const {content} = parseReply(reply, request, {matchedTurn: true});
  assert.equal(content.length, 1);
  assert.equal(content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('line numbers copied into a FILE block are removed', () => {
  const request = lineEditRequest();
  const fence = '\x60\x60\x60';
  const reply = 'FILE: module.js\n' + fence + '\n 8 return "old";\n 9 }\n' + fence + '\n' + fence + '\n  return "new";\n}\n' + fence;
  assert.equal(parseReply(reply, request, {matchedTurn: true}).content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('an unclosed replacement block before END and a later envelope is closed by the section end', () => {
  const request = lineEditRequest();
  const fence = '\x60\x60\x60';
  const reply = 'FILE: module.js\n' + fence + '\nreturn "old";\n' + fence + '\n' + fence + '\nreturn "new";\nEND\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}';
  assert.equal(parseReply(reply, request, {matchedTurn: true}).content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('the reasoning cue appears only when enabled', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const body = {tools, messages: [{role: 'user', content: 'Fix it.'}]};
  assert.doesNotMatch(prepare(body).prompt, /check each requirement and edge case/);
  assert.match(prepare(body, 60000, false, undefined, {reasoningCue: true}).prompt, /check each requirement and edge case/);
});

test('an opt-in requirements review follows the first passing test after edits', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const step = (id, name, input, content, is_error = false) => [
    {role: 'assistant', content: [{type: 'tool_use', id, name, input}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: id, content, is_error}]}];
  const edit = id => step(id, 'Edit', {file_path: 'a.js', old_string: 'a', new_string: 'b'}, 'updated');
  const pass = id => step(id, 'Bash', {command: 'node --test'}, '# pass 3');
  const messages = [{role: 'user', content: 'Fix merge.'}, ...edit('e1'), ...pass('t1')];
  const on = prepare({tools, messages}, 60000, false, undefined, {reviewAfterPass: true});
  assert.throws(() => parseReply('Done.', on, {matchedTurn: true}), /list each requirement and edge case/);
  assert.equal(parseReply('Checked; all handled.', on, {matchedTurn: true, finalAttempt: true}).content[0].type, 'text');
  assert.equal(parseReply('Done.', prepare({tools, messages}), {matchedTurn: true}).content[0].type, 'text');
  const second = prepare({tools, messages: [...messages, ...edit('e2'), ...pass('t2')]}, 60000, false, undefined, {reviewAfterPass: true});
  assert.equal(parseReply('Done.', second, {matchedTurn: true}).content[0].type, 'text');
});

test('the worked example appears only when enabled and only for coding requests', () => {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const body = {tools, messages: [{role: 'user', content: 'Fix it.'}]};
  assert.doesNotMatch(prepare(body).prompt, /Example of a complete exchange/);
  assert.match(prepare(body, 60000, false, undefined, {fewShot: true}).prompt, /Example of a complete exchange[\s\S]*EDIT READ_ID 2 2/);
  assert.doesNotMatch(prepare({messages: body.messages}, 60000, false, undefined, {fewShot: true}).prompt, /Example of a complete exchange/);
});

test('requests carry a stable per-session key', () => {
  const tools = ['Read', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const meta = {user_id: JSON.stringify({device_id: 'd', session_id: '45900cca-aa00-4d97-8306-9b5a0a5b9f1a'})};
  assert.equal(prepare({tools, metadata: meta, messages: [{role: 'user', content: 'Fix it.'}]}).sessionKey, '45900cca-aa00-4d97-8306-9b5a0a5b9f1a');
  const a = prepare({tools, messages: [{role: 'user', content: 'Fix it.'}]}).sessionKey;
  const b = prepare({tools, messages: [{role: 'user', content: 'Fix it.'}, {role: 'assistant', content: 'ok'}, {role: 'user', content: 'more'}]}).sessionKey;
  assert.equal(a, b);
  assert.notEqual(a, prepare({tools, messages: [{role: 'user', content: 'Other task.'}]}).sessionKey);
});
test('a silent default backend falls back to the standard backend for a cooldown', async () => {
  const w = Object.create(WhatsApp.prototype);
  const writes = [];
  Object.assign(w, {ready:true, timeout:1000, quietAfter:20, cooldown:60000, maxCooldown:4 * 60000, silences:0, fallback:true, standardUntil:0,
    child:{stdin:{write:line => writes.push(JSON.parse(line))}}});
  const request = prepare({messages:[{role:'user',content:'Question'}]});
  const done = w.complete(request);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(writes.length, 2);
  assert.equal(writes[0].caps, undefined);
  assert.equal(writes[1].caps, 'none');
  assert.equal(writes[1].prompt, writes[0].prompt);
  assert.match(w.backendStatus, /^standard until/);
  await w.event({event:'message', id:'late', target:writes[0].id, edit:'full', message:{conversation:'late answer'}});
  await w.event({event:'message', id:'a', target:writes[1].id, edit:'full', message:{conversation:'An answer.'}});
  assert.deepEqual((await done).content, [{type:'text', text:'An answer.'}]);
  const next = w.complete(prepare({messages:[{role:'user',content:'Again'}]}));
  assert.equal(writes[2].caps, 'none');
  await w.event({event:'message', id:'b', target:writes[2].id, edit:'full', message:{conversation:'Second.'}});
  await next;
  w.standardUntil = 0;
  const answered = w.complete(prepare({messages:[{role:'user',content:'Third'}]}));
  await w.event({event:'message', id:'c', target:writes[3].id, edit:'first', message:{conversation:'Th'}});
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(writes.length, 4);
  assert.equal(writes[3].caps, undefined);
  await w.event({event:'message', id:'c2', target:writes[3].id, edit:'last', edit_target:'c', message:{conversation:'Third answer.'}});
  await answered;
});
test('each silence in a row doubles the fallback cooldown; a default-backend reply resets it', async () => {
  const w = Object.create(WhatsApp.prototype);
  const writes = [];
  Object.assign(w, {ready:true, timeout:1000, quietAfter:20, cooldown:60000, maxCooldown:3 * 60000, silences:0, fallback:true, standardUntil:0,
    child:{stdin:{write:line => writes.push(JSON.parse(line))}}});
  const cooldowns = [];
  for (const text of ['One', 'Two', 'Three']) {
    w.standardUntil = 0;
    const done = w.complete(prepare({messages:[{role:'user',content:text}]}));
    await new Promise(resolve => setTimeout(resolve, 60));
    const before = Date.now();
    cooldowns.push(Math.round((w.standardUntil - before) / 60000));
    const last = writes.at(-1);
    assert.equal(last.caps, 'none');
    await w.event({event:'message', id:'s' + text, target:last.id, edit:'full', message:{conversation:'Standard.'}});
    await done;
  }
  // 1, 2, then capped at 3 minutes; standard-backend replies do not reset the count.
  assert.deepEqual(cooldowns, [1, 2, 3]);
  w.standardUntil = 0;
  const answered = w.complete(prepare({messages:[{role:'user',content:'Back'}]}));
  assert.equal(writes.at(-1).caps, undefined);
  await w.event({event:'message', id:'d', target:writes.at(-1).id, edit:'full', message:{conversation:'Default.'}});
  await answered;
  assert.equal(w.silences, 0);
  const again = w.complete(prepare({messages:[{role:'user',content:'Quiet again'}]}));
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(Math.round((w.standardUntil - Date.now()) / 60000), 1);
  await w.event({event:'message', id:'e', target:writes.at(-1).id, edit:'full', message:{conversation:'Standard.'}});
  await again;
});
test('a WhatsApp disconnect does not end the pending request; an interrupted send is resent after reconnecting', async () => {
  const w = Object.create(WhatsApp.prototype);
  const writes = [];
  Object.assign(w, {ready:true, status:'ready', timeout:2000, quietAfter:30, cooldown:60000, maxCooldown:60000, silences:0, fallback:true, standardUntil:0,
    pairingPage: async () => {}, child:{stdin:{write:line => writes.push(JSON.parse(line))}}});
  // Disconnect after the prompt left: the reply arrives after the reconnect.
  const first = w.complete(prepare({messages:[{role:'user',content:'One'}]}));
  await w.event({event:'disconnected'});
  assert.equal(w.ready, false);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(writes.length, 1, 'no fallback resend while disconnected');
  await w.event({event:'ready', bot:'bot'});
  await w.event({event:'message', id:'a', target:writes[0].id, edit:'full', message:{conversation:'After reconnect.'}});
  assert.deepEqual((await first).content, [{type:'text', text:'After reconnect.'}]);
  assert.equal(w.silences, 0);
  // The send itself failed because the transport was down: resend once after ready.
  w.quietAfter = 1500;
  const second = w.complete(prepare({messages:[{role:'user',content:'Two'}]}));
  await w.event({event:'disconnected'});
  await w.event({event:'error', id:writes[1].id, error:'WhatsApp is not ready'});
  const waiting = w.waitReady(2000);
  await w.event({event:'ready', bot:'bot'});
  assert.equal(await waiting, true);
  assert.equal(writes.length, 3);
  assert.equal(writes[2].prompt, writes[1].prompt);
  assert.notEqual(writes[2].id, writes[1].id);
  await w.event({event:'message', id:'b', target:writes[2].id, edit:'full', message:{conversation:'Resent.'}});
  assert.deepEqual((await second).content, [{type:'text', text:'Resent.'}]);
  // A logout still ends the request.
  const third = w.complete(prepare({messages:[{role:'user',content:'Three'}]}));
  await w.event({event:'logged_out'});
  await assert.rejects(third, /logged_out/);
  assert.equal(await w.waitReady(50), false);
});
test('a send that fails because the connection just dropped is resent, whichever transport event comes first', async () => {
  const w = Object.create(WhatsApp.prototype);
  const writes = [];
  Object.assign(w, {ready:true, status:'ready', timeout:3000, quietAfter:1500, cooldown:60000, maxCooldown:60000, silences:0, fallback:true,
    standardUntil:0, resendAfter:40, pairingPage: async () => {}, child:{stdin:{write:line => writes.push(JSON.parse(line))}}});
  const closed = 'failed to send message node: failed to write msg: failed to write frame: use of closed network connection';
  // The send error arrives before the disconnect event (seen live on Express 17).
  const first = w.complete(prepare({messages:[{role:'user',content:'One'}]}));
  await w.event({event:'error', id:writes[0].id, error:closed});
  await w.event({event:'disconnected'});
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(writes.length, 1, 'no resend while disconnected');
  await w.event({event:'ready', bot:'bot'});
  assert.equal(writes.length, 2);
  assert.equal(writes[1].prompt, writes[0].prompt);
  // A second drop during the same request is survived too.
  await w.event({event:'disconnected'});
  await w.event({event:'error', id:writes[1].id, error:closed});
  await w.event({event:'ready', bot:'bot'});
  assert.equal(writes.length, 3);
  await w.event({event:'message', id:'a', target:writes[2].id, edit:'full', message:{conversation:'After two drops.'}});
  assert.deepEqual((await first).content, [{type:'text', text:'After two drops.'}]);
  // No disconnect event follows (the transport had already reconnected): resend after a short wait.
  const second = w.complete(prepare({messages:[{role:'user',content:'Two'}]}));
  await w.event({event:'error', id:writes[3].id, error:closed});
  assert.equal(writes.length, 4);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(writes.length, 5);
  await w.event({event:'message', id:'b', target:writes[4].id, edit:'full', message:{conversation:'Resent.'}});
  assert.deepEqual((await second).content, [{type:'text', text:'Resent.'}]);
  // Any other send error while connected still ends the request.
  const third = w.complete(prepare({messages:[{role:'user',content:'Three'}]}));
  await w.event({event:'error', id:writes[5].id, error:'server returned error 479'});
  await assert.rejects(third, /479/);
});
test('an EDIT header that keeps the READ_ID label is the same frame', () => {
  const request = lineEditRequest([], {type:'tool_result',tool_use_id:'read-x',content:'7\tfunction f() {\n8\treturn "old";\n9\t}'});
  const id = request.editableReads[0].read_id;
  const plain = parseReply('EDIT ' + id + ' 8 8\nreturn "new";\nEND', request, {matchedTurn:true}).content[0];
  const labelled = parseReply('EDIT READ_ID ' + id + ' 8 8\nreturn "new";\nEND', request, {matchedTurn:true}).content[0];
  assert.deepEqual(labelled.input, plain.input);
  assert.equal(labelled.name, 'Edit');
});
test('a one-line placeholder over a long range reads those lines instead of editing', () => {
  const source = Array.from({length: 40}, (_, i) => (i + 1) + '\t' + (i ? '  step(' + i + ');' : "'use strict';")).join('\n');
  const request = lineEditRequest([], {type:'tool_result',tool_use_id:'read-x',content:source});
  const id = request.editableReads[0].read_id;
  for (const body of ["'use strict';", 'x', 'replacement code']) {
    const [block] = parseReply('EDIT ' + id + ' 1 30\n' + body + '\nEND', request, {matchedTurn:true}).content;
    assert.equal(block.name, 'Read', body);
    assert.equal(block.input.offset, 1);
  }
  const [edit] = parseReply('EDIT ' + id + ' 3 5\n  done();\nEND', request, {matchedTurn:true}).content;
  assert.equal(edit.name, 'Edit');
});

// Z8: a name-filtered named test runs unfiltered before the first edit, and
// a later unfiltered run is judged against that run (Express 23 class; Z6 broke
// ESLint 10 by chasing failures that predate the change).
const FILTERED = "node_modules/.bin/_mocha --reporter dot test/app.use.js --grep 'arrays? of middleware'";
const UNFILTERED = 'node_modules/.bin/_mocha --reporter dot test/app.use.js';
const mochaOut = (passing, titles) => '  ' + '.'.repeat(passing) + '\n\n  ' + passing + ' passing (20ms)\n' +
  (titles.length ? '  ' + titles.length + ' failing\n\n' + titles.map((t, i) => '  ' + (i + 1) + ') ' + t + ':\n     Error: boom\n').join('\n') : '');
function filteredTask(extra = [], task = 'Accept arrays of middleware.\n\nEdit, and then run exactly: ' + FILTERED + '\n') {
  const tools = ['Read', 'Edit', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  return prepare({tools, messages: [{role: 'user', content: task},
    {role: 'assistant', content: [{type: 'tool_use', name: 'Read', id: 'read-x', input: {file_path: 'lib/app.js', offset: 7}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'read-x', content: '7\tconst a = 1;\n8\t  return "old";\n9\t}'}]},
    ...extra]});
}
const bashCall = (id, command) => ({role: 'assistant', content: [{type: 'tool_use', name: 'Bash', id, input: {command}}]});
const bashResult = (id, output, is_error) => ({role: 'user', content: [{type: 'tool_result', tool_use_id: id, content: output, is_error}]});
const editDone = [{role: 'assistant', content: [{type: 'tool_use', name: 'Edit', id: 'e1', input: {file_path: 'lib/router.js', old_string: 'a', new_string: 'b'}}]},
  {role: 'user', content: [{type: 'tool_result', tool_use_id: 'e1', content: 'updated'}]}];

test('a filtered named test runs unfiltered once before the first edit', () => {
  const request = filteredTask();
  const edit = 'EDIT ' + request.editableReads[0].read_id + ' 8 8\n  return "new";\nEND';
  const [base, change] = parseReply(edit, request, {matchedTurn: true}).content;
  assert.deepEqual([base.name, base.input.command, change.name], ['Bash', UNFILTERED, 'Edit']);
  assert.match(base.id, /^toolu_base_/);
  assert.equal(parseReply('{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"lib/other.js"}}]}', request, {matchedTurn: true}).content.length, 1);
  // Not again once it ran, nor after an edit, nor for an unfiltered or unnamed test.
  const ran = filteredTask([bashCall('toolu_base_1', UNFILTERED), bashResult('toolu_base_1', mochaOut(5, ['app neighbour']), true)]);
  assert.equal(parseReply(edit, ran, {matchedTurn: true}).content[0].name, 'Edit');
  assert.match(ran.prompt, /before your first edit to record which tests already fail/);
  assert.equal(parseReply(edit, filteredTask(editDone), {matchedTurn: true}).content[0].name, 'Edit');
  assert.equal(parseReply(edit, filteredTask([], 'Fix it, then run: ' + UNFILTERED), {matchedTurn: true}).content[0].name, 'Edit');
  assert.equal(parseReply(edit, filteredTask([], 'Fix it.'), {matchedTurn: true}).content[0].name, 'Edit');
});

test('after a filtered pass, the unfiltered run is judged against the run before the edit', () => {
  const before = [bashCall('toolu_base_1', UNFILTERED), bashResult('toolu_base_1', mochaOut(5, ['app arrays of middleware', 'app env neighbour']), true)];
  const passed = [...before, ...editDone, bashCall('t1', FILTERED), bashResult('t1', mochaOut(3, []), false)];
  // Z13: the final answer stands and the gateway runs the files unfiltered itself; no repair, no extra turn.
  const asked = filteredTask(passed);
  for (const finalAttempt of [false, true]) {
    const [answer, widen, ...rest] = parseReply('Done.', asked, {matchedTurn: true, finalAttempt}).content;
    assert.deepEqual([answer.text, widen.name, widen.input.command, rest.length], ['Done.', 'Bash', UNFILTERED, 0]);
    assert.match(widen.id, /^toolu_widen_/);
  }
  // Only the failure that predates the edit: finished, and the view says so.
  const old = filteredTask([...passed, bashCall('t2', UNFILTERED), bashResult('t2', mochaOut(6, ['app env neighbour']), true)]);
  assert.equal(parseReply('Done.', old, {matchedTurn: true}).content[0].text, 'Done.');
  assert.match(old.prompt, /1 of these 1 failing tests failed then too; none is new/);
  // A neighbour the change broke: one reminder, and the view names it.
  const broke = filteredTask([...passed, bashCall('t3', UNFILTERED), bashResult('t3', mochaOut(5, ['app env neighbour', 'app should reject missing functions']), true)]);
  assert.throws(() => parseReply('Done.', broke, {matchedTurn: true}), /latest command failed/);
  assert.match(broke.prompt, /new since then: app should reject missing functions:/);
});

// Z13: the gateway's own unfiltered run ends the session without another Meta AI turn when it shows
// nothing new (pre-registration 8: the extra turn is where sessions chased failures that predate the
// edit); only a new failure goes back to Meta AI.
test('the gateway judges its own unfiltered run and ends the session unless something is new', () => {
  const widened = (baseline, output, failed) => filteredTask([bashCall('toolu_base_1', UNFILTERED), bashResult('toolu_base_1', baseline, true),
    ...editDone, bashCall('t1', FILTERED), bashResult('t1', mochaOut(3, []), false),
    {role: 'assistant', content: [{type: 'text', text: 'Done.'}, {type: 'tool_use', name: 'Bash', id: 'toolu_widen_1', input: {command: UNFILTERED}}]},
    bashResult('toolu_widen_1', output, failed)]);
  const text = request => request.localResult?.content?.[0]?.text;
  // Passing: done.
  assert.match(text(widened(mochaOut(5, ['app arrays of middleware']), mochaOut(7, []), false)), /also passed without the name filter/);
  // Only failures from before the first edit: done, and said so.
  assert.match(text(widened(mochaOut(5, ['app arrays of middleware', 'app env neighbour']), mochaOut(6, ['app env neighbour']), true)),
    /1 failing test.*failed before this task's first edit too/);
  // A cut output with no more failures than before: done, with the counts.
  assert.match(text(widened(cut(mochaOut(132, twelve)), cut(mochaOut(133, twelve.slice(1))), true)), /11 failing \(12 before this task's first edit\).*cannot be matched one by one/s);
  // A new failure: back to Meta AI, which sees it named.
  const broke = widened(mochaOut(5, ['app arrays of middleware']), mochaOut(5, ['app should reject missing functions']), true);
  assert.equal(broke.localResult, undefined);
  assert.match(broke.prompt, /new since then: app should reject missing functions:/);
  assert.throws(() => parseReply('Done.', broke, {matchedTurn: true}), /latest command failed/);
  // More failures than before in a cut output: back to Meta AI too.
  assert.equal(widened(cut(mochaOut(132, twelve)), cut(mochaOut(130, [...twelve, 'x new one'])), true).localResult, undefined);
});

test('without a run before the edit, a filtered pass is accepted as before', () => {
  const request = filteredTask([...editDone, bashCall('t1', FILTERED), bashResult('t1', mochaOut(3, []), false)]);
  assert.equal(parseReply('Done.', request, {matchedTurn: true}).content[0].text, 'Done.');
});

// Z8b (N8 ESLint 10, November 21): Claude Code cut both long outputs to about
// 10,000 characters, so 8 of 12 failing names were visible before the edit and
// 8 of 11 after; Z8 called a test that failed before the edit "new".
const cut = text => {
  const lines = text.split('\n');
  const keep = Math.floor(lines.length / 3);
  return lines.slice(0, keep).join('\n') + '\n\n... [5089 characters truncated] ...\n\n' + lines.slice(-keep).join('\n');
};
const twelve = Array.from({length: 12}, (_, i) => 'Config env case ' + (i + 1));

test('a cut test output is compared by counts, never by names', () => {
  const before = [bashCall('toolu_base_1', UNFILTERED), bashResult('toolu_base_1', cut(mochaOut(132, twelve)), true)];
  const passed = [...before, ...editDone, bashCall('t1', FILTERED), bashResult('t1', mochaOut(1, []), false)];
  const after = filteredTask([...passed, bashCall('t2', UNFILTERED), bashResult('t2', cut(mochaOut(133, twelve.slice(1))), true)]);
  assert.doesNotMatch(after.prompt, /new since then/);
  assert.match(after.prompt, /reported 12 failing tests; this run reports 11/);
  assert.match(after.prompt, /cannot be matched one by one/);
  // Without a complete comparison the failed run is not treated as a pass.
  assert.throws(() => parseReply('Done.', after, {matchedTurn: true}), /latest command failed/);
  // Complete outputs still get the name comparison.
  const whole = filteredTask([bashCall('toolu_base_1', UNFILTERED), bashResult('toolu_base_1', mochaOut(132, twelve), true),
    ...editDone, bashCall('t1', FILTERED), bashResult('t1', mochaOut(1, []), false),
    bashCall('t2', UNFILTERED), bashResult('t2', mochaOut(133, twelve.slice(1)), true)]);
  assert.match(whole.prompt, /11 of these 11 failing tests failed then too; none is new/);
  assert.equal(parseReply('Done.', whole, {matchedTurn: true}).content[0].text, 'Done.');
});

test('after a native compaction the gateway records no new baseline', () => {
  const summary = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary: edited lib/config.js.\n\nEdit, and then run exactly: ' + FILTERED + '\n';
  const request = filteredTask([], summary);
  const edit = 'EDIT ' + request.editableReads[0].read_id + ' 8 8\n  return "new";\nEND';
  assert.deepEqual(parseReply(edit, request, {matchedTurn: true}).content.map(block => block.name), ['Edit']);
  // A test run seen before any visible edit is not a baseline either: earlier edits are hidden.
  const ran = filteredTask([bashCall('t0', UNFILTERED), bashResult('t0', mochaOut(5, ['app neighbour']), true), ...editDone,
    bashCall('t1', FILTERED), bashResult('t1', mochaOut(3, []), false)], summary);
  assert.equal(parseReply('Done.', ran, {matchedTurn: true}).content[0].text, 'Done.');
});

test('failing test names are read from mocha, node TAP and pytest output', () => {
  assert.deepEqual(failureTitles(mochaOut(2, ['a b', 'c'])), ['a b:', 'c:']);
  assert.deepEqual(failureTitles('TAP version 13\nnot ok 1 - adds\nok 2 - b\n# pass 1\n# fail 1\n'), ['adds']);
  assert.deepEqual(failureTitles('FAILED tests/a.py::test_b - assert 1 == 2\n==== 1 failed, 2 passed in 0.12s ===='), ['tests/a.py::test_b']);
  assert.deepEqual(nameFilter("node_modules/.bin/_mocha t.js --grep 'a|b' --invert"), {filter: '--grep', unfiltered: 'node_modules/.bin/_mocha t.js'});
  // Whether every failure the runner counted is named.
  assert.deepEqual(failureReport(mochaOut(2, ['a b', 'c'])), {titles: ['a b:', 'c:'], failing: 2, complete: true});
  assert.deepEqual([failureReport(cut(mochaOut(132, twelve))).failing, failureReport(cut(mochaOut(132, twelve))).complete], [12, false]);
  assert.equal(failureReport('TAP version 13\nnot ok 1 - adds\nok 2 - b\n# pass 1\n# fail 1\n').complete, true);
  assert.equal(failureReport('FAILED tests/a.py::test_b - x\n==== 1 failed, 1 error, 2 passed in 0.12s ====').complete, false);
  assert.equal(failureReport('passed').failing, null);
});

test('of two EDIT frames in one fence after prose, the first is the edit', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const fence = '\x60\x60\x60';
  const text = "Let's edit the file:\n" + fence + '\nEDIT ' + handle + ' 8 8\n  return "new";\nEND\nEDIT ' + handle + ' 9 9\n}\nEND\n' + fence;
  const {content} = parseReply(text, request, {matchedTurn: true});
  assert.equal(content.length, 1);
  assert.equal(content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});
test('a fenced EDIT frame after prose is the reply\'s edit, unless the prose says the work is done', () => {
  const request = lineEditRequest();
  const handle = request.editableReads[0].read_id;
  const fence = '\x60\x60\x60';
  const frame = fence + '\nEDIT ' + handle + ' 8 8\n  return "new";\nEND\n' + fence;
  const shown = 'The value is wrong. The fix:\n' + fence + '\nreturn "new";\n' + fence + '\n';
  const text = shown + "Let's edit the file using the EDIT tool:\n" + frame +
    '\nThis returns the new value. Then we run the tests:\n' + fence + '\n{"type": "tool_use", "name": "Bash", "input": {"command": "npm test"}}\n' + fence;
  const {content} = parseReply(text, request, {matchedTurn: true});
  assert.equal(content.length, 1);
  assert.equal(content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
  // A frame after "the fix is done" is a recap of an edit already made.
  assert.throws(() => parseReply('Tests passed! The fix is done. Here is the updated code:\n' + frame, request, {matchedTurn: true}));
  // As for an unfenced frame, only the first runs; a later frame waits for the next turn.
  const later = parseReply("Let's edit it:\n" + frame + '\nOr instead:\n' + fence + '\nEDIT ' + handle + ' 8 8\n  return 2;\nEND\n' + fence, request, {matchedTurn: true});
  assert.equal(later.content[0].input.new_string, 'const a = 1;\n  return "new";\n}');
});

test('a bare text block is a final answer', () => {
  const request = prepare({tools: [], messages: [{role: 'user', content: 'Where is the folder testwa?'}]});
  const reply = parseReply('{"type": "text", "text": "The folder testwa is in the current directory."}', request, {matchedTurn: true});
  assert.equal(reply.content[0].type, 'text');
  assert.equal(reply.content[0].text, 'The folder testwa is in the current directory.');
});

test('dunder names that WhatsApp turned bold are restored in tool inputs, real globs are not', async () => {
  const {restoreDunders} = await import('../src/protocol.mjs');
  assert.equal(restoreDunders('Read', {file_path: '/testbed/django/db/models/fields/*init*.py'}).file_path, '/testbed/django/db/models/fields/__init__.py');
  assert.equal(restoreDunders('Write', {file_path: '/app/p.py', content: 'def *init*(self):\n    pass\n'}).content, 'def __init__(self):\n    pass\n');
  assert.equal(restoreDunders('Bash', {command: 'grep -n Set sets/*init*.py; python -c "print(sp.*file*)"'}).command, 'grep -n Set sets/__init__.py; python -c "print(sp.__file__)"');
  assert.equal(restoreDunders('Bash', {command: 'find . -name "*init*"'}).command, 'find . -name "*init*"');
  assert.equal(restoreDunders('Glob', {pattern: '**/*init*.py'}).pattern, '**/*init*.py');
  assert.equal(restoreDunders('Edit', {file_path: 'a.py', old_string: 'a * b', new_string: 'a *x* b'}).new_string, 'a *x* b');
  const request = prepare({tools: [{name: 'Read', description: 'Read', input_schema: {type: 'object', properties: {file_path: {type: 'string'}}, required: ['file_path']}}],
    messages: [{role: 'user', content: 'Open the package init.'}]});
  const reply = parseReply('{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/repo/pkg/*init*.py"}}]}', request, {matchedTurn: true});
  assert.equal(reply.content[0].input.file_path, '/repo/pkg/__init__.py');
});
test('the post-compaction pointer to the session transcript stays out of the WhatsApp view', () => {
  const summary = 'This session is being continued from a previous conversation.\nSummary: fixed the parser.\n\nIf you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: /logs/agent/sessions/projects/-testbed/adc47be0.jsonl\nContinue the conversation.';
  for (const content of [summary, [{type: 'text', text: summary}]]) {
    const request = prepare({tools: [], messages: [{role: 'user', content}]});
    assert.doesNotMatch(request.prompt, /read the full transcript|adc47be0\.jsonl/);
    assert.match(request.prompt, /Summary: fixed the parser\./);
    assert.match(request.prompt, /Continue the conversation\./);
  }
});

test('LLAMA tool calls wrapped in prose: function format, an unfenced call, a fenced call with a comment after it', () => {
  const S = (props, required) => ({type: 'object', properties: props, required, additionalProperties: false});
  const tools = [{name: 'Bash', description: 'Bash', input_schema: S({command: {type: 'string'}, timeout: {type: 'number'}}, ['command'])},
    {name: 'Glob', description: 'Glob', input_schema: S({pattern: {type: 'string'}}, ['pattern'])}];
  const request = () => prepare({model: 'meta-ai-whatsapp', max_tokens: 1024, tools, messages: [{role: 'user', content: 'Fix it.'},
    {role: 'assistant', content: [{type: 'tool_use', id: 't', name: 'Bash', input: {command: 'ls'}}]}, {role: 'user', content: [{type: 'tool_result', tool_use_id: 't', content: 'a.py'}]}]});
  const F = '\x60\x60\x60';
  const calls = text => parseReply(text, request(), {matchedTurn: true}).content.map(block => [block.name, block.input]);
  // Its own function format (December 1: this Bash call was accepted as a plain answer and never ran).
  assert.deepEqual(calls(`${F}\n{"type": "function", "name": "Bash", "parameters": {"command": "pytest -x", "timeout": 120000}}\n${F}\nThis runs the tests.`),
    [['Bash', {command: 'pytest -x', timeout: 120000}]]);
  assert.deepEqual(calls(`Let's find it.\n${F}json\n{"type": "function", "name": "Glob", "parameters": {"pattern": {"type": "string", "value": "**/a.py"}}}\n${F}`),
    [['Glob', {pattern: '**/a.py'}]]);
  // A call written straight into prose, and a fenced call followed only by a comment.
  assert.deepEqual(calls('Running the tests now:\n{"type": "tool_use", "name": "Bash", "input": {"command": "pytest"}}\nWe will see.'), [['Bash', {command: 'pytest'}]]);
  assert.deepEqual(calls(`${F}\n{"content":[{"type":"tool_use","name":"Bash","input":{"command":"pytest"}}]}${F}\nThis might help us find the bug.`), [['Bash', {command: 'pytest'}]]);
  // A function-format call for a tool this request does not offer stays unparsed.
  assert.throws(() => calls(`${F}\n{"type": "function", "name": "WebSearch", "parameters": {"query": "x"}}\n${F}\nThen we read.`));
});

test('Z37: with confirmEnd, any reply that would end a task that used tools gets one confirmation', () => {
  const tools = ['Read', 'Write', 'Bash'].map(name => ({name, input_schema: {type: 'object'}}));
  const task = {role: 'user', content: 'Convert the R script to PyStan and write the four CSVs.'};
  const ran = [{role: 'assistant', content: [{type: 'tool_use', id: 'b1', name: 'Bash', input: {command: 'python3 /app/pystan_analysis.py'}}]},
    {role: 'user', content: [{type: 'tool_result', tool_use_id: 'b1', content: 'Chain 1: Iteration: 40 / 1000 [  4%]'}]}];
  const said = 'Sampling is running in the background, so I will verify the posterior means and the four CSVs once this run finishes.';
  const off = prepare({tools, messages: [task, ...ran]});
  assert.equal(parseReply(said, off, {matchedTurn: true}).content[0].text, said);
  const on = prepare({tools, messages: [task, ...ran]}, 60000, false, undefined, {confirmEnd: true});
  assert.throws(() => parseReply(said, on, {matchedTurn: true}), /ends the session now .* send the same final answer again/);
  assert.equal(parseReply(said, on, {matchedTurn: true, finalAttempt: true}).content[0].text, said);
  // Not before any tool has run, and never for a tool call.
  const fresh = prepare({tools, messages: [{role: 'user', content: 'What does PyStan do?'}]}, 60000, false, undefined, {confirmEnd: true});
  assert.equal(parseReply('It fits Stan models from Python.', fresh, {matchedTurn: true}).content[0].type, 'text');
  const call = JSON.stringify({content: [{type: 'tool_use', name: 'Bash', input: {command: 'ls /app'}}]});
  assert.equal(parseReply(call, on, {matchedTurn: true}).content[0].name, 'Bash');
});
