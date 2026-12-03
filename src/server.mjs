import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { readFileSync, realpathSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { homedir } from 'node:os';
import { GatewayError, prepare, streamMessage } from './protocol.mjs';

export function createGateway({backend, token, maxChars = 60000, snapshotContext = false, rawPrompts = false, reasoningCue = false, reviewAfterPass = false, fewShot = false, confirmEnd = false}) {
  let busy = false;
  const waiting = new Set();
  const cancelled = () => new GatewayError('Request cancelled.', 499);

  function acquire(signal) {
    if (signal.aborted) return Promise.reject(cancelled());
    if (!busy) {
      busy = true;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const start = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        waiting.delete(start);
        reject(cancelled());
      };
      waiting.add(start);
      signal.addEventListener('abort', abort, {once: true});
    });
  }

  function release() {
    const next = waiting.values().next().value;
    if (!next) {
      busy = false;
      return;
    }
    waiting.delete(next);
    next();
  }

  return http.createServer(async (req, res) => {
    const sendJSON = (status, obj) => {res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'}); res.end(JSON.stringify(obj));};
    let ping;
    let locked = false;
    try {
      if (req.headers.origin) throw new GatewayError('Browser-origin requests are not allowed.',403);
      const provided = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /,'') ?? '';
      const a = Buffer.from(String(provided)); const b = Buffer.from(token);
      if (a.length !== b.length || !timingSafeEqual(a,b)) throw new GatewayError('Invalid local gateway credential.',401);
      const url = new URL(req.url,'http://127.0.0.1');
      if (req.method === 'HEAD' && url.pathname === '/api/hello') {res.writeHead(200); return res.end();}
      if (req.method === 'GET' && url.pathname === '/health') return sendJSON(200,{ready:backend.ready,status:backend.status,bot:backend.bot,...(backend.target?{target:backend.target}:{}),caps:backend.caps??process.env.WA_BOT_CAPS??null,...(backend.pairingCode?{pairing:backend.pairingCode}:{}),backend:backend.backendStatus,...(confirmEnd?{confirmEnd:true}:{}),standardUntil:backend.standardUntil>Date.now()?new Date(backend.standardUntil).toISOString():null});
      if (req.method === 'GET' && url.pathname === '/v1/models') return sendJSON(200,{data:[{id:'meta-ai-whatsapp',type:'model',display_name:'Meta AI via WhatsApp (experimental)',created_at:'2026-11-09T00:00:00Z'}],has_more:false,first_id:'meta-ai-whatsapp',last_id:'meta-ai-whatsapp'});
      // Delete this port's bot chat on every device, so the next prompt starts a new chat (the bots keep
      // their memory within a chat across tasks). Refused while a request runs on it.
      if (req.method === 'POST' && url.pathname === '/admin/delete-chat') {
        if (!backend.deleteChat) throw new GatewayError('This backend cannot delete its chat.',501);
        await backend.deleteChat(); return sendJSON(200,{deleted:true,bot:backend.bot});
      }
      if (req.method !== 'POST' || url.pathname !== '/v1/messages') throw new GatewayError('Unknown endpoint.',404);
      if (!String(req.headers['content-type']??'').startsWith('application/json')) throw new GatewayError('Expected application/json.',415);
      const chunks=[]; let size=0;
      // Z32: 32 MB, the Messages API's own limit. At 1 MB, Claude Code's compaction request (the whole
      // transcript) was refused with a 413, which Claude Code reads as "media too large": compaction
      // failed and the session ended "Prompt is too long" (Terminal-Bench make-mips-interpreter and
      // write-compressor). WhatsApp gets the trimmed view either way; images need the room too.
      for await (const chunk of req) {size+=chunk.length; if(size>32*1024*1024) throw new GatewayError('Request too large.',413); chunks.push(chunk);}
      let body; try {body=JSON.parse(Buffer.concat(chunks));} catch {throw new GatewayError('Invalid JSON.');}
      // Opt-in experiment path (server started with WA_EXPERIMENT_RAW=1): send
      // one prompt exactly as given, with no coding protocol, and return text.
      if (rawPrompts && req.headers['x-wa-raw'] === '1') {
        if (typeof body?.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > maxChars) {
          throw new GatewayError('Raw experiment requests need a nonempty prompt within the size limit.');
        }
        if (!backend.ready) throw new GatewayError(`WhatsApp unavailable: ${backend.status}`, 503);
        const controller = new AbortController();
        res.once('close', () => {if (!res.writableEnded) controller.abort();});
        await acquire(controller.signal);
        locked = true;
        // x-wa-session: send into a named bot chat (probes of Meta AI's chat memory).
        const botSession = req.headers['x-wa-session'];
        if (botSession !== undefined && !/^[\w.-]{1,64}$/.test(botSession)) throw new GatewayError('Invalid x-wa-session.');
        const raw = {prompt: body.prompt, textOnly: true, model: 'meta-ai-whatsapp', requestId: randomBytes(12).toString('hex'),
          validators: new Map(), editableReads: [], maxChars, preserveCodeBlocks: true, ...(botSession ? {botSession} : {})};
        return sendJSON(200, await backend.complete(raw, controller.signal));
      }
      let editFiles;
      const requestedFiles = req.headers['x-wa-edit-files'];
      const requestedFile = req.headers['x-wa-edit-file'];
      if (requestedFiles || requestedFile) {
        try {
          editFiles = requestedFiles ? JSON.parse(decodeURIComponent(requestedFiles)) : [decodeURIComponent(requestedFile)];
        } catch { throw new GatewayError('Invalid edit targets.'); }
        if (!Array.isArray(editFiles) || !editFiles.length || editFiles.length > 8 ||
            editFiles.some(file => typeof file !== 'string' || !path.isAbsolute(file) ||
              /[\x00-\x1f]/.test(file) || path.normalize(file) !== file) ||
            new Set(editFiles).size !== editFiles.length) {
          throw new GatewayError('Supply one to eight distinct absolute edit paths.');
        }
      }
      const editOptions = {};
      const testHeader = req.headers['x-wa-test-command'];
      const rangesHeader = req.headers['x-wa-edit-ranges'];
      const projectHeader = req.headers['x-wa-project-root'];
      if (testHeader || rangesHeader) {
        if (rangesHeader && !editFiles) throw new GatewayError('Read ranges require edit targets.');
        try {
          if (testHeader) editOptions.command = decodeURIComponent(testHeader).trim();
          if (testHeader && projectHeader) editOptions.projectRoot = decodeURIComponent(projectHeader);
          if (rangesHeader) editOptions.ranges = JSON.parse(decodeURIComponent(rangesHeader));
        } catch { throw new GatewayError('Invalid verification settings.'); }
        if (testHeader && (!editOptions.command || /[\x00-\x1f]/.test(editOptions.command))) {
          throw new GatewayError('Supply a single-line test command.');
        }
        if (editOptions.projectRoot !== undefined && (!path.isAbsolute(editOptions.projectRoot) ||
            /[\x00-\x1f]/.test(editOptions.projectRoot) || path.normalize(editOptions.projectRoot) !== editOptions.projectRoot)) {
          throw new GatewayError('Supply a normalized absolute project root.');
        }
        if (rangesHeader && (!Array.isArray(editOptions.ranges) || editOptions.ranges.length !== editFiles.length ||
            editOptions.ranges.some(range => range !== null && (!Array.isArray(range) || range.length !== 2 ||
              !range.every(value => Number.isSafeInteger(value) && value > 0))))) {
          throw new GatewayError('Supply one [offset, limit] pair or null per edit target.');
        }
      }
      const requestClass = req.headers['x-claude-code-request-class'];
      if (requestClass === 'auxiliary' && !body?.tools?.length) {
        const system = Array.isArray(body?.system)
          ? body.system.map(block => block?.text)
          : [body?.system];
        if (system.some(text => typeof text === 'string' &&
            text.startsWith('A user kicked off a Claude Code agent to do a coding task and walked away.'))) {
          // Claude Code falls back to its local status heuristic when this side request fails.
          throw new GatewayError('Use Claude Code’s local notification status fallback.');
        }
      }
      const textRequest = requestClass === 'compaction' ||
        (requestClass === 'auxiliary' && !body?.tools?.length);
      const request = textRequest
        ? prepare({...body, tools: [], tool_choice: {type: 'none'}}, maxChars, false, undefined,
          requestClass === 'compaction' ? {compactionSummary: true} : {})
        : requestClass && requestClass !== 'main'
          ? prepare(body, maxChars)
          : prepare(body, maxChars, snapshotContext, editFiles, {...editOptions, ...(reasoningCue ? {reasoningCue} : {}), ...(confirmEnd ? {confirmEnd} : {}), ...(reviewAfterPass ? {reviewAfterPass} : {}), ...(fewShot ? {fewShot} : {}),
            ...(backend.delta ? {delta: true} : {})});
      if (!request.localResult && !backend.ready && !(await backend.waitReady?.())) throw new GatewayError(`WhatsApp unavailable: ${backend.status}`,503);
      const controller = new AbortController();
      if (res.destroyed) return;
      res.once('close', () => {if(!res.writableEnded) controller.abort();});
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (body.stream) {
        res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','connection':'keep-alive','x-accel-buffering':'no'});
        send('ping',{type:'ping'});
        ping = setInterval(()=>send('ping',{type:'ping'}),10000);
      }
      let result = request.localResult;
      if (!result) {
        await acquire(controller.signal);
        locked = true;
        if (controller.signal.aborted || res.destroyed) throw cancelled();
        if (!backend.ready && !(await backend.waitReady?.())) throw new GatewayError(`WhatsApp unavailable: ${backend.status}`,503);
        result = await backend.complete(request,controller.signal);
      }
      if (body.stream) {streamMessage(result,send); res.end();}
      else sendJSON(200,result);
    } catch (err) {
      if (res.destroyed) return;
      const status = err instanceof GatewayError ? err.status : 500;
      const payload = {type:'error',error:{type:status===401?'authentication_error':status<500?'invalid_request_error':'api_error',message:err.message}};
      // Z32: every error answer goes to the log (status, request class, the message's first line, no
      // content), so a session that ended on one can be traced (the compaction 413 was invisible).
      if (status !== 401) console.error(`${new Date().toISOString()} ${req.method} ${req.url.split('?')[0]} -> ${status} [${req.headers['x-claude-code-request-class'] ?? '-'}] ${String(err.message).split('\n')[0].slice(0, 200)}`);
      if (!res.headersSent) sendJSON(status,payload);
      else if (!res.destroyed) {res.write(`event: error\ndata: ${JSON.stringify(payload)}\n\n`);res.end();}
    } finally {clearInterval(ping); if(locked) release();}
  });
}

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const localState = process.platform === 'darwin'
  ? path.join(homedir(), 'Library', 'Application Support', 'whatsapp-code')
  : path.join(process.env.XDG_STATE_HOME ?? path.join(homedir(), '.local', 'state'), 'whatsapp-code');
export const stateDir = path.resolve(process.env.WA_STATE_DIR ?? localState);
export async function getToken() {
  await mkdir(stateDir,{recursive:true,mode:0o700}); await chmod(stateDir,0o700);
  const file=path.join(stateDir,'gateway-token');
  try {return (await readFile(file,'utf8')).trim();} catch(e) {if(e.code!=='ENOENT') throw e;}
  const token=randomBytes(32).toString('hex');
  try {await writeFile(file,token+'\n',{mode:0o600,flag:'wx'});return token;}
  catch(e) {if(e.code==='EEXIST') return (await readFile(file,'utf8')).trim();throw e;}
}

// The bots a gateway serves when none is configured: Meta AI on the base port (its CLIPPY
// backend, falling back to the standard Llama backend while CLIPPY rests), Muse one port up
// (when the account has it), and Meta AI's Llama backend alone two up. One WhatsApp connection
// serves them all; the launcher's --bot picks the port. WA_BOT_JID keeps a single bot.
export const BOTS = {clippy: 0, muse: 1, llama: 2};
export function defaultBots(port) {
  const log = name => process.env.WA_REPLY_LOG ? process.env.WA_REPLY_LOG.replace(/(\.jsonl)?$/, `-${name}$1`) : undefined;
  return [
    {port: port + BOTS.clippy, bot: '867051314767696@bot', replyLog: log('meta-ai')},
    // Muse without the reasoning capability: same pass rate within one task, 39% less time, 22% fewer
    // replies (Terminal-Bench block 3 A/B, December 2).
    {port: port + BOTS.muse, bot: '1807055946647697@bot', caps: 'none', replyLog: log('muse'), optional: true},
    {port: port + BOTS.llama, bot: '867051314767696@bot', caps: 'none', replyLog: log('llama')}
  ];
}

// Compare real paths: started through a symlinked path (as /var is /private/var on macOS) the gateway still runs.
if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  process.umask(0o077);
  const {WhatsApp,SharedTransport}=await import('./whatsapp.mjs');
  const token=await getToken();
  // One gateway per state directory: a second would open a second connection on the same
  // WhatsApp credentials, and WhatsApp would drop one of them.
  const lock=path.join(stateDir,'gateway.pid');
  const other=Number(await readFile(lock,'utf8').catch(()=>''));
  if(other&&other!==process.pid){try{process.kill(other,0);console.error(`Another whatsapp-code gateway (pid ${other}) is already using ${stateDir}. Stop it first.`);process.exit(1);}catch{}}
  await writeFile(lock,String(process.pid)+'\n',{mode:0o600});
  process.on('exit',()=>{try{if(readFileSync(lock,'utf8').trim()===String(process.pid))rmSync(lock,{force:true});}catch{}});
  const snapshotContext = process.env.WA_SNAPSHOT_CONTEXT === '1';
  const options={token,snapshotContext,rawPrompts:process.env.WA_EXPERIMENT_RAW==='1',reasoningCue:process.env.WA_REASONING_CUE==='1',reviewAfterPass:process.env.WA_REVIEW_AFTER_PASS==='1',fewShot:process.env.WA_FEWSHOT==='1'};
  // Z30: WA_BOTS (JSON: [{port, bot, caps?, replyLog?}, ...]) serves several bot chats over
  // one WhatsApp connection, one port each; one request at a time per port.
  const bots=process.env.WA_BOTS?JSON.parse(process.env.WA_BOTS):process.env.WA_BOT_JID?null:defaultBots(Number(process.env.WA_PORT??8787));
  const transport=bots?new SharedTransport({root,stateDir,bots:bots.map(b=>b.bot)}):null;
  const gateways=(bots??[{port:Number(process.env.WA_PORT??8787)}]).map(b=>{
    const backend=transport?new WhatsApp({root,stateDir,transport,target:b.bot,caps:b.caps,replyLog:b.replyLog}):new WhatsApp({root,stateDir});
    // Z37: {"confirmEnd": true} in a WA_BOTS entry turns on the end-of-task confirmation for that port (A/B).
    const server=createGateway({backend,...options,...(b.confirmEnd?{confirmEnd:true}:{})});
    // Z26: Muse's agent can work for several minutes before it answers.
    server.requestTimeout=600000;
    server.on('error',async e=>{console.error(e.message);await backend.close();process.exit(1);});
    server.listen(b.port,'127.0.0.1',()=>console.error(`whatsapp-code listening on http://127.0.0.1:${b.port}`+(b.bot?` (${b.bot}${b.caps?', caps '+b.caps:''})`:'')));
    return {server,backend};
  });
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,async()=>{for(const {server,backend} of gateways){server.close();server.closeAllConnections();await backend.close();}process.exit(0);});
}
