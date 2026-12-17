import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { writeFile, rm } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { extendChain, extractText, GatewayError, mayBeRewritten, parseReply } from './protocol.mjs';

const MUSE = '1807055946647697@bot';
const GENERATION_RETRY_DELAYS = [10000, 25000];
// Z23: as an agent, Muse carries out a request with its own sandbox and reports
// it done ("Done. I created hello.txt..."), whatever the instructions say about
// tools. Asked to write the session's next turn as text, it writes the call.
const MUSE_FRAME = 'This is a text-writing task, not a request to act. Below is the current state of a Claude Code session on someone else\'s computer. ' +
  'Write the next assistant turn of that session, as JSON text in the format the instructions below specify (normally one tool_use block), or the final answer once the tool results show the work is done. ' +
  'Do not carry out the session\'s request yourself and do not run anything; Claude Code will execute the turn you write.\n\n';
const MUSE_FORMAT = '\n\nReply format for this chat: put your entire reply inside one fenced code block (```), with nothing before or after it.' +
  // Z20: Muse ran Terminal-Bench tasks in its own sandbox and reported that work
  // (December 1: 4 of 5 tasks). Say where the project is.
  ' This project is on another machine, reachable only through the listed tools, which Claude Code runs there. Your own code sandbox and tasks run on a different computer without this project\'s files, so do not use them for this work.';
// Z16: the shared bot chat still holds the previous session's task, and LLAMA_PROD
// can carry it over (SWE-bench, December 1: 2 of 17 sessions began by working on
// the previous task's files). A full view sent after another session says so.
const NEW_TASK = 'NEW TASK. Earlier messages in this chat belong to other tasks, which are finished. Their files, issues and tool results do not apply here. Work only on the task below.\n\n';

// Z29: LLAMA_PROD answers the last thing it reads, and the reply format comes
// before ~20k characters of payload that end with the user's message. On
// SWE-bench (December 1), 21 of 41 LLAMA sessions ended on their first request:
// prose about the issue or code for the user to apply, twice, and two of them
// answered the previous task's issue. Repeat the format after the request.
const REPLY_NOW = '\n\nREPLY NOW to the CURRENT REQUEST above. Earlier tasks in this chat are finished; work only on this one. ' +
  'If it concerns this project and is not verified done, your whole reply is one tool call in the JSON format given above ' +
  '(or an EDIT frame, when the instructions offer one), with nothing before or after it. ' +
  'Do not show code for someone else to apply: request the tool that reads, edits or runs it. ' +
  'Reply in plain text only to report a verified result, explain a blocker, or answer a question that needs no project file.';

// Delta mode is on unless WA_DELTA=0: in the matched comparison on Muse it scored the same
// (25 of 26 each) with 4.6 times less text sent and sessions about 25 percent faster.
export const deltaMode = () => process.env.WA_DELTA !== '0';

// Reply metadata that can show which model or mode answered. Diagnostics only.
export function botMeta(message, depth = 0) {
  if (!message || typeof message !== 'object' || depth > 4) return null;
  const meta = message.messageContextInfo?.botMetadata;
  if (meta) {
    const steps = meta.progressIndicatorMetadata?.stepsMetadata ?? [];
    return {
      model: meta.modelMetadata ?? null,
      mode: meta.botModeSelectionMetadata ?? null,
      quota: meta.botQuotaMetadata ?? null,
      infra: meta.botInfrastructureDiagnostics ?? null,
      reasoning_steps: steps.filter(step => step?.isReasoning).length,
      submessage_types: (message.richResponseMessage?.submessages ?? []).map(part => part.messageType ?? null)
    };
  }
  for (const value of Object.values(message)) {
    const found = value && typeof value === 'object' ? botMeta(value, depth + 1) : null;
    if (found) return found;
  }
  return null;
}

// Z22: since about 12:15 EST on December 1 Muse runs as an agent ("hatch"). Its
// reply arrives as a first message and inner edits, with no final edit; the
// end of its turn is an agent.status event (activity "online") synced to the
// chat's root message. Returns that activity, or undefined.
export function museActivity(message) {
  const data = message?.protocolMessage?.aiMetadataOperation?.hatchMetadataSync?.data;
  if (typeof data !== 'string') return;
  try {
    const event = JSON.parse(Buffer.from(data, 'base64').toString('utf8'))?.payload;
    return event?.event === 'agent.status' ? event.payload?.activity_code : undefined;
  } catch { return; }
}

// Transport send errors that mean the message never left this device.
const CONNECTION_LOST = /use of closed network connection|failed to write frame|websocket (?:is )?not connected|not connected|broken pipe|connection reset|WhatsApp is not ready/i;

// Z30: one WhatsApp connection serving several bot chats, so Muse can run beside
// Meta AI (LLAMA_PROD or CLIPPY, which share one chat). Each WhatsApp instance
// keeps its own pending request, timers, capabilities and reply log; events are
// routed by the bot that sent them, and instances for the same bot share that
// chat's delta-mode state.
export class SharedTransport {
  constructor({root, stateDir, bots}) {
    this.instances = [];
    this.active = new Map();
    this.chats = new Map();
    this.child = spawn(path.join(root, 'bin/whatsapp-transport'), [], {
      env: {...process.env, WA_STATE_DIR: stateDir, WA_BOT_JID: [...new Set(bots)].join(','),
        ...(deltaMode() ? {WA_BOT_SESSION: 'task'} : {})},
      stdio: ['pipe', 'pipe', 'inherit']
    });
    this.child.on('error', e => this.failAll(`Transport could not start: ${e.message}. Run npm run build.`));
    this.child.on('exit', () => this.failAll('WhatsApp transport exited. Restart the gateway.'));
    this.child.stdin.on('error', () => this.failAll('WhatsApp transport input closed.'));
    const lines = createInterface({input: this.child.stdout});
    let chain = Promise.resolve();
    lines.on('line', line => { chain = chain.then(() => this.dispatch(JSON.parse(line))).catch(e => this.failAll(e.message)); });
  }
  attach(instance) {
    this.instances.push(instance);
    if (!this.chats.has(instance.target)) this.chats.set(instance.target, {});
    return this.chats.get(instance.target);
  }
  failAll(message) { for (const instance of this.instances) instance.fail(message); }
  async dispatch(e) {
    if (e.event === 'message') {
      // The instance that last sent to this bot owns its replies (LLAMA and CLIPPY never run at once).
      const instance = this.active.get(e.bot) ?? this.instances.find(i => i.target === e.bot);
      return instance?.event(e);
    }
    if ((e.event === 'error' || e.event === 'chat_deleted') && e.id) return this.instances.find(i => i.pending?.id === e.id || i.admin?.has(e.id))?.event(e);
    if (e.event === 'warning') return this.instances[0]?.event(e);
    if (e.event === 'pairing') {  // one pairing page and QR print; every port reports the state
      await this.instances[0]?.event(e);
      for (const other of this.instances.slice(1)) Object.assign(other, {status: this.instances[0].status, pairingCode: this.instances[0].pairingCode});
      return;
    }
    for (const instance of this.instances) await instance.event(e);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.end(); this.child.kill('SIGTERM');
  }
}

// Z39: how long a Muse request may stay open while its agent reports it is working (from the send).
// The default is 9 minutes; WA_MUSE_MAX_WAIT_MS sets another (December 16: on two Terminal-Bench 4.1
// tasks Muse worked in its own sandbox for longer on every attempt, and each ended in a 504).
export function museMaxWaitFrom(env) {
  const ms = Number(env.WA_MUSE_MAX_WAIT_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : 540000;
}

export class WhatsApp {
  constructor({root, stateDir, timeout = 120000, quietAfter = 60000, cooldown = 20 * 60000,
    maxCooldown = 4 * 3600000, fallback = process.env.WA_FALLBACK !== '0', transport, target, caps, replyLog,
    museMaxWait = museMaxWaitFrom(process.env)}) {
    this.museMaxWait = museMaxWait;
    // Meta AI's CLIPPY backend (the default) can stop answering an account
    // for a while after heavy use: under an hour after a burst, several hours
    // after a heavy day. When a prompt gets no bot event at all for
    // quietAfter ms, resend it through the standard backend and keep using
    // that backend for the cooldown. Each further silence in a row doubles
    // the cooldown (up to maxCooldown), so a long outage costs a few waits
    // rather than one every cooldown; any default-backend reply resets it.
    this.quietAfter = quietAfter;
    this.cooldown = cooldown;
    this.maxCooldown = maxCooldown;
    this.silences = 0;
    this.fallback = fallback;
    this.standardUntil = 0;
    // Delta mode: after the full view, the default bot chat is sent only what
    // is new (see prepare's deltaPrompt and plan below). this.chat records which
    // Claude Code session it continues, how much of that transcript it has seen,
    // and the chain hash at that point.
    this.delta = deltaMode();
    this.ready = false;
    this.stateDir = stateDir;
    this.timeout = timeout;
    this.status = 'connecting';
    this.caps = caps;
    this.replyLog = replyLog;
    if (transport) {
      this.transport = transport;
      this.target = target;
      this.child = transport.child;
      this.shared = transport.attach(this);
      return;
    }
    this.chat = null;
    this.child = spawn(path.join(root, 'bin/whatsapp-transport'), [], {
      env: {...process.env, WA_STATE_DIR: stateDir, ...(deltaMode() ? {WA_BOT_SESSION: 'task'} : {})},
      stdio: ['pipe', 'pipe', 'inherit']
    });
    this.child.on('error', e => this.fail(`Transport could not start: ${e.message}. Run npm run build.`));
    this.child.on('exit', () => this.fail('WhatsApp transport exited. Restart the gateway.'));
    this.child.stdin.on('error', () => this.fail('WhatsApp transport input closed.'));
    const lines = createInterface({input: this.child.stdout});
    // Serialize events so an old QR render cannot overwrite a later successful pairing state.
    let chain = Promise.resolve();
    lines.on('line', line => { chain = chain.then(() => this.event(JSON.parse(line))).catch(e => this.fail(e.message)); });
  }
  // Delta-mode state of the bot chat: shared by the instances that use it (Z30).
  get chat() { return (this.shared ??= {}).chat ?? null; }
  set chat(value) { (this.shared ??= {}).chat = value; }
  get lastOwner() { return (this.shared ??= {}).lastOwner; }
  set lastOwner(value) { (this.shared ??= {}).lastOwner = value; }
  fail(message) {
    this.ready = false; this.status = message;
    console.error(message);
    this.pending?.reject(new GatewayError(message, 503));
  }
  async pairingPage(html) {
    await writeFile(path.join(this.stateDir, 'pairing.html'), `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><title>whatsapp-code pairing</title><style>body{font:18px system-ui;max-width:640px;margin:40px auto}img{width:360px;height:360px}</style>${html}`, {mode: 0o600});
  }
  async event(e) {
    // The answer to a deleteChat command.
    if ((e.event === 'chat_deleted' || e.event === 'error') && e.id && this.admin?.has(e.id)) {
      const wait = this.admin.get(e.id); this.admin.delete(e.id);
      return e.event === 'chat_deleted' ? wait.resolve(e) : wait.reject(new GatewayError(e.error, 502));
    }
    if (e.event === 'pairing') {
      if (e.status === 'code') {
        this.status = 'scan QR in ' + path.join(this.stateDir, 'pairing.html');
        this.pairingCode = e.code;
        const image = await QRCode.toDataURL(e.code, {width: 360, margin: 3});
        console.error('\nLink WhatsApp: on your phone open WhatsApp → Settings → Linked devices → Link a device, and scan:\n' +
          await QRCode.toString(e.code, {type: 'terminal', small: true}));
        await this.pairingPage(`<h1>Link WhatsApp</h1><p>On your phone: WhatsApp → Settings → Linked devices → Link a device.</p><img src="${image}" alt="WhatsApp pairing QR"><p>This links the local whatsapp-code client to your account. The app processes only Meta AI replies, though a linked device has account-level access. Keep this page private.</p>`);
        console.error(`Pairing QR ready: ${path.join(this.stateDir,'pairing.html')}`);
      } else {
        this.pairingCode = undefined;
        this.status = 'pairing ' + e.status + (e.error ? ': ' + e.error : '');
        console.error(this.status);
        await this.pairingPage(`<h1>Pairing ${e.status === 'success' ? 'complete' : 'ended'}</h1><p>Check the gateway terminal for connection status. Restart npm start if pairing expired.</p>`);
      }
      return;
    }
    if (e.event === 'ready') {
      if (this.target && !(e.serving ?? [e.bot]).includes(this.target)) return this.fail(this.target === MUSE
        ? 'Muse is not available on this WhatsApp account yet: open the Muse chat once on your phone, then restart the gateway.'
        : `The transport does not serve ${this.target}.`);
      this.ready = true; this.status = 'ready'; this.bot = this.target ?? e.bot; this.pairingCode = undefined;
      if (this.pending?.awaitingReconnect) this.resendInterrupted(this.pending);
      await this.pairingPage('<h1>WhatsApp connected</h1><p>You can close this page and start whatsapp-code.</p>');
      console.error(`WhatsApp ready (${this.bot}).` + (this.disconnectedAt ? ` Reconnected after ${((Date.now() - this.disconnectedAt) / 1000).toFixed(1)} s.` : ''));
      this.disconnectedAt = 0;
      return;
    }
    if (e.event === 'disconnected') {
      // The transport reconnects by itself, and WhatsApp delivers a reply to
      // a prompt sent before the drop once it is back. Keep the pending
      // request (its timeout still applies) instead of ending the session.
      this.ready = false; this.status = 'disconnected; reconnecting'; this.disconnectedAt = Date.now();
      console.error(`WhatsApp disconnected at ${new Date().toISOString()}; waiting for the transport to reconnect.`);
      return;
    }
    if (e.event === 'warning') { console.error(e.error); return; }
    if (['fatal','logged_out'].includes(e.event)) return this.fail(e.error ?? e.event);
    if (e.event === 'error') {
      if (!e.id) this.fail(e.error);
      else if (e.id === this.pending?.id) {
        // A send that failed because the connection was down, or had just
        // dropped, never left this device: send it again once the transport
        // is back. The send error can arrive before the disconnect event, or
        // after the transport has already reconnected, so a connection error
        // counts even while ready; then resend after a short wait unless a
        // disconnect event arrives first.
        const p = this.pending;
        if ((!this.ready || CONNECTION_LOST.test(e.error)) && (p.resends ?? 0) < 3) {
          p.awaitingReconnect = true;
          clearTimeout(p.resendCheck);
          p.resendCheck = setTimeout(() => {
            if (this.pending === p && p.awaitingReconnect && this.ready) this.resendInterrupted(p);
          }, this.resendAfter ?? 5000);
        }
        else p.reject(new GatewayError(e.error, 502));
      }
      return;
    }
    if (e.event !== 'message') return;
    const p = this.pending;
    // Muse answers every prompt as a reply to the chat's root message, not to
    // the prompt, so its reply cannot be matched by target. Prompts go out one
    // at a time; take the first reply chain that starts after this send.
    const museStart = p && this.bot === MUSE && !p.messageIds.size && e.edit === 'first' && !e.edit_target;
    // Match the original sent message; never route another chat/turn into this request.
    if (!p || (!museStart && e.target !== p.id && !p.messageIds.has(e.edit_target))) {
      // Z26: while Muse's agent reports it is working, keep the request open
      // (up to museMaxWait from the send): on heavy tasks it can work in its own
      // sandbox for minutes before it answers, and the request used to time out.
      // Z28: a working signal holds the request until museMaxWait, not for one more
      // timeout. The agent reports when it starts and about two minutes in, then can be
      // silent for minutes (Terminal-Bench on z26: two answers came 171 s and 210 s after
      // the last signal, after the 504). If it goes idle without answering, the normal wait applies.
      const activity = this.bot === MUSE ? museActivity(e.message) : undefined;
      const idle = activity === 'online' && !p?.museLast;
      if (p && p.sentAt && (['working', 'responding'].includes(activity) || idle)) {
        if (activity === 'working') p.museWorked = p.id;
        const left = p.sentAt + (this.museMaxWait ?? 540000) - Date.now();
        if (left > 0) {
          clearTimeout(p.timer);
          // Z40: the agent worked, then went idle without replying (December 16-17: on two Terminal-Bench
          // 4.1 tasks it worked in its own sandbox for 8-10 minutes and stopped with no answer on every
          // attempt, 22 timeouts). After a short grace for a late reply, ask once for the answer instead of
          // waiting out the timeout.
          if (idle && p.museWorked === p.id && p.request.validators?.size && (p.repairCount ?? 0) < 1) {
            p.timer = setTimeout(() => {
              if (this.pending !== p || p.messageIds.size || p.museLast) return;
              const error = new GatewayError('You stopped working without sending a reply, so nothing reached this project; work done in your own environment does not reach it either. Answer the current request now in its response format (for example, with the next tool call).', 502);
              error.repairable = true;
              p.lastError = error;
              this.repairOrReject(p);
              // no answer to this either is a timeout again (void in the evals), not this message
              if (this.pending === p) p.lastError = undefined;
            }, Math.min(this.museIdleGrace ?? 30000, left));
          } else {
            p.timer = setTimeout(() => p.reject(p.lastError ?? new GatewayError('Meta AI response timed out. The WhatsApp prompt may have been sent; it was not retried.', 504)),
              idle ? Math.min(this.timeout ?? 120000, left) : left);
          }
        }
      }
      // Z22: Muse's agent is idle again after its reply: that reply is final.
      if (p && this.bot === MUSE && p.museLast && activity === 'online') {
        this.logUnmatched(e);
        const last = p.museLast;
        clearTimeout(p.museDone);
        p.museDone = setTimeout(() => {
          if (this.pending === p && p.museLast === last) {
            this.event({event: 'message', id: last.id + '.final', target: last.target, edit: 'last', edit_target: last.id, message: last.message});
          }
        }, this.museSettle ?? 1500);
        return;
      }
      // Z20: Muse can start a task of its own instead of replying ("A task is
      // waiting for your review."); the request then timed out with no reply.
      if (p && this.bot === MUSE && p.request.validators?.size &&
          /^\s*A task is waiting for your review\b/i.test(extractText(e.message, true) ?? '')) {
        this.logUnmatched(e);
        const error = new GatewayError('You started a task in your own environment. It runs on a different computer without this project\'s files, and nothing it does reaches this project. Do not use it: request the listed tools instead (Claude Code runs them on this project\'s machine). If that task already wrote files this project needs, send each one with a Write call (or as WRITE path, then the file in one fenced code block, then END).', 502);
        error.repairable = true;
        p.lastError = error;
        clearTimeout(p.settle);
        return this.repairOrReject(p);
      }
      // Z35: a usage-limit notice arrives on its own, not as a reply to the prompt ("You've
      // reached your weekly usage limit. To learn more, visit https://muse.ai/subscriptions",
      // MUSE, December 2), so the request waited for the 504. Fail it now with the notice.
      const notice = extractText(e.message, true) ?? '';
      if (p && /\breached your (?:\w+ )?(?:usage |message )?limit\b/i.test(notice)) {
        this.logUnmatched(e);
        clearTimeout(p.settle);
        return p.reject(new GatewayError(`${this.bot === MUSE ? 'Muse' : 'Meta AI'} says: ${notice.trim().slice(0, 300)}`, 429));
      }
      return this.logUnmatched(e);
    }
    p.messageIds.add(e.id);
    clearTimeout(p.quiet);
    if (!p.standard) this.silences = 0;
    // A newer edit supersedes any quiet-period candidate. Explicit first
    // and inner edits are still being composed, so wait for the final event.
    clearTimeout(p.settle);
    if (['first', 'inner'].includes(e.edit)) {
      // Z22: keep Muse's latest text until its agent reports the turn is over.
      if (this.bot === MUSE) { p.museLast = e; clearTimeout(p.museDone); }
      return;
    }
    const text = extractText(e.message, Boolean(p.request.editFiles || p.request.useVerificationContext || p.request.preserveCodeBlocks));
    const final = ['last', 'full'].includes(e.edit);
    if (!text && !final) return;
    p.lastError = null;
    let reply;
    try {
      // A Muse reply outside a fence can come back with * and _ rewritten
      // (probed: src/**/*.js arrives as src/_*/_.js); ask once for it fenced.
      if (final && this.bot === MUSE && p.request.validators?.size && p.repairCount < 1 && mayBeRewritten(e.message)) {
        const error = new GatewayError('Your reply was not inside one fenced code block, so WhatsApp may have changed its * and _ characters. Send the same reply again, entirely inside one fenced code block (```).', 502);
        error.repairable = true;
        throw error;
      }
      // Meta AI's own error messages are not answers: retry the prompt once.
      if (/^(?:There was a problem generating a response\. Please try again later|Something went wrong\. Please try again)\.?$/.test(text.trim())) {
        const error = new GatewayError('WhatsApp Meta AI could not generate a response. Please retry.', 503);
        error.generationFailure = true;
        throw error;
      }
      // Z26: claims about files made outside this session are checked for Muse.
      if (this.bot === MUSE) p.request.sandboxBot = true;
      reply = parseReply(text, p.request, {matchedTurn: true, finalAttempt: p.repairCount >= 1,
        botTools: botMeta(e.message)?.infra?.toolsUsed ?? []});
    }
    catch (err) { p.lastError = err; }
    this.logReply(p, text, e.edit, reply, p.lastError, e.message);
    if (reply) {
      if (final) p.resolve(reply);
      else p.settle = setTimeout(() => p.resolve(reply), 2500);
    } else if (final) {
      this.repairOrReject(p);
    } else {
      p.settle = setTimeout(() => this.repairOrReject(p), 2500);
    }
  }
  // Opt-in private diagnostics for local debugging only. Replies can contain
  // source and prompts, so the file is created with owner-only permissions.
  logReply(p, text, edit, reply, error, message) {
    const file = this.replyLog ?? process.env.WA_REPLY_LOG;
    if (!file || !path.isAbsolute(file)) return;
    const record = {time: new Date().toISOString(), request: p.request.requestId, attempt: p.repairCount,
      edit: edit ?? null, prompt_chars: p.prompt?.length, tools: [...(p.request.validators?.keys() ?? [])],
      reads: p.request.editableReads, latency_ms: p.sentAt ? Date.now() - p.sentAt : null, error: error?.message ?? null, meta: botMeta(message),
      ...(p.plan?.owner ? {mode: p.plan.delta ? 'delta' : 'full'} : {}),
      accepted: reply ? reply.content.map(b => b.type === 'tool_use' ? b.name : 'text') : null, text};
    try { appendFileSync(file, JSON.stringify(record) + '\n', {mode: 0o600}); } catch {}
  }
  // Bot messages that answer no pending request (for example a notice sent
  // on its own). Logged only with WA_REPLY_LOG; never routed to a request.
  logUnmatched(e) {
    const file = this.replyLog ?? process.env.WA_REPLY_LOG;
    if (!file || !path.isAbsolute(file)) return;
    const record = {time: new Date().toISOString(), unmatched: true, edit: e.edit ?? null, target: e.target ?? null,
      kinds: Object.keys(e.message ?? {}),
      meta: botMeta(e.message), ...(museActivity(e.message) ? {activity: museActivity(e.message)} : {}), text: extractText(e.message, true)};
    try { appendFileSync(file, JSON.stringify(record) + '\n', {mode: 0o600}); } catch {}
  }
  resendInterrupted(p) {
    clearTimeout(p.resendCheck);
    p.awaitingReconnect = false;
    p.resends = (p.resends ?? 0) + 1;
    console.error('WhatsApp reconnected; sending the interrupted prompt again.');
    this.sendPrompt(p, p.prompt);
  }
  repairOrReject(p) {
    if (this.pending !== p) return;
    const error = p.lastError;
    // Z21: Meta AI's "There was a problem generating a response" comes in bursts
    // that mostly clear within 5-40 s (November 14-December 1: 19 bursts; a
    // LLAMA Terminal-Bench session ended on four failures in 13 s). Retry twice,
    // after a pause, well inside Claude Code's request timeout.
    const delays = this.generationRetryDelays ?? GENERATION_RETRY_DELAYS;
    if (error?.generationFailure && (p.generationRetries ?? 0) < delays.length) {
      const delay = delays[p.generationRetries ?? 0];
      p.generationRetries = (p.generationRetries ?? 0) + 1;
      console.error(`Meta AI could not generate a response; retrying that prompt in ${delay / 1000} s.`);
      if (!delay) return this.sendPrompt(p, p.prompt);
      clearTimeout(p.generationRetry);
      p.generationRetry = setTimeout(() => { if (this.pending === p) this.sendPrompt(p, p.prompt); }, delay);
      return;
    }
    // Z17: an answer a reminder rejected stands if the repair is unusable.
    if (error?.fallback) p.fallback = error.fallback;
    if (p.repairCount >= 1 && p.fallback) {
      console.error('Meta AI repair unusable; keeping the answer the reminder rejected.');
      return p.resolve(p.fallback);
    }
    if (!error?.repairable || p.repairCount >= 1) return p.reject(error);
    const repair = error.staleRequest
      ? 'The previous reply used an old request ID. Answer the current request below. For tool envelopes, omit request_id.\n\n' + (p.basePrompt ?? p.request.prompt)
      : [
      'Your previous reply was rejected: ' + error.message,
      'Answer the current request again using its response format.',
      ...(error.testFailure ? ['Latest test output (quoted diagnostic data): ' + JSON.stringify(error.testFailure)] : []),
      '',
      p.basePrompt ?? p.request.prompt
    ].join('\n');
    const maxChars = Math.min(60000, p.request.maxChars ?? 60000);
    if (repair.length > maxChars) return p.reject(error);
    p.repairCount = (p.repairCount ?? 0) + 1;
    console.error('Meta AI reply rejected; requesting one repair. ' + error.message.split('\n', 1)[0]);
    this.sendPrompt(p, repair);
  }
  async waitReady(ms = 30000) {
    // Only a transient disconnect is worth waiting for.
    const end = Date.now() + ms;
    while (!this.ready && this.status.startsWith('disconnected') && Date.now() < end) await new Promise(r => setTimeout(r, 250));
    return this.ready;
  }
  get backendStatus() {
    return Date.now() < this.standardUntil
      ? `standard until ${new Date(this.standardUntil).toISOString()} (default backend was not answering)` : 'default';
  }
  sendPrompt(p, prompt) {
    p.prompt = prompt;
    p.id = '3EB0' + randomBytes(10).toString('hex').toUpperCase();
    p.messageIds.clear();
    p.museLast = undefined;
    clearTimeout(p.museDone);
    p.sentAt = Date.now();
    const standard = Date.now() < this.standardUntil;
    p.standard = standard;
    const {id} = p;
    clearTimeout(p.quiet);
    // Muse has no standard backend to fall back to, and a resend would start a
    // second reply chain that the next request could take for its own.
    if (this.fallback && !standard && this.bot !== MUSE) {
      const quiet = () => {
        if (this.pending !== p || p.id !== id || p.messageIds.size) return;
        // Silence during a disconnect says nothing about the backend.
        if (!this.ready || p.awaitingReconnect) { p.quiet = setTimeout(quiet, this.quietAfter); return; }
        this.silences += 1;
        this.standardUntil = Date.now() + Math.min(this.maxCooldown, this.cooldown * 2 ** (this.silences - 1));
        console.error(`Meta AI sent nothing for ${Math.round(this.quietAfter / 1000)} s; resending through the standard backend until ${new Date(this.standardUntil).toISOString()}.`);
        clearTimeout(p.timer);
        p.timer = setTimeout(() => p.reject(p.lastError ?? new GatewayError('Meta AI response timed out. The WhatsApp prompt may have been sent; it was not retried.', 504)), this.timeout);
        this.sendPrompt(p, p.prompt);
      };
      p.quiet = setTimeout(quiet, this.quietAfter);
    }
    // Muse's text outside code is rewritten into WhatsApp formatting (* and _
    // change), which corrupts code and JSON; inside a fence it arrives intact.
    const sent = this.bot === MUSE ? (p.request.validators?.size ? MUSE_FRAME + prompt + MUSE_FORMAT : prompt) :
      p.request.validators?.size && !p.request.textOnly && p.request.choice?.type !== 'none' ? prompt + REPLY_NOW : prompt;
    // null: the default bot chat, untagged (delta mode's task conversation).
    const session = p.session === undefined ? p.request.sessionKey : p.session;
    const caps = standard ? 'none' : this.caps;
    const message = {id, prompt: sent, ...(session ? {session} : {}), ...(caps ? {caps} : {}), ...(this.target ? {bot: this.target} : {})};
    // Z32: the image goes with the request's first message only; a repair or resend finds it in the chat.
    if (p.request.image && !p.imageSent) { message.image = p.request.image.data; message.mime = p.request.image.media_type; p.imageSent = true; }
    this.transport?.active.set(this.target, this);
    this.child.stdin.write(JSON.stringify(message)+'\n', err => {
      if (err && this.pending === p && p.id === id) p.reject(err);
    });
  }
  // Whether a request can go as a delta, and where it goes. Probed on
  // December 1 (scripts/probe_chat_memory.mjs): the account's default bot chat
  // keeps its conversation on all three backends (Muse, LLAMA_PROD, CLIPPY);
  // a session tag gives a memoryless chat on LLAMA_PROD and is ignored by
  // CLIPPY and Muse. So the task conversation stays in the default chat, one
  // Claude Code session at a time can extend it, and anything else in between
  // means the next turn resends the full view.
  plan(request) {
    if (request.botSession) return {prompt: request.prompt, session: request.botSession};
    if (!this.delta || !request.sessionKey) return {prompt: request.prompt};
    // Titles, compaction summaries and fixed-file prompts are self-contained.
    // Tagged, they stay out of the default chat on LLAMA_PROD; elsewhere they
    // land in it, so the chat no longer continues the task exactly.
    if (!request.deltaPrompt || !request.chain?.length) {
      this.chat = null;
      return {prompt: request.prompt, session: request.sessionKey + '.side'};
    }
    const chat = this.chat;
    if (chat?.owner === request.sessionKey && chat.seen <= request.chain.length && request.chain[chat.seen - 1] === chat.hash) {
      const prompt = request.deltaPrompt(chat.seen);
      if (prompt) return {prompt, session: null, owner: request.sessionKey, delta: true};
    }
    // First turn, another session in between, or a transcript that no longer
    // extends what the chat saw (native compaction, a resume): the full view.
    if (request.tooLong) throw request.tooLong;
    const other = this.lastOwner && this.lastOwner !== request.sessionKey;
    this.lastOwner = request.sessionKey;
    return {prompt: (other ? NEW_TASK : '') + request.prompt, session: null, owner: request.sessionKey, delta: false};
  }
  // After Meta's reply the chat has seen the transcript and that reply,
  // recorded the way Claude Code will send it back.
  remember(request, plan, reply) {
    if (plan.owner) {
      this.chat = {owner: plan.owner, seen: request.chain.length + 1,
        hash: extendChain(request.chain.at(-1), {role: 'assistant', content: reply.content})};
    }
    return reply;
  }
  async complete(request, signal) {
    if (!this.ready) throw new GatewayError(`WhatsApp unavailable: ${this.status}`, 503);
    if (this.pending) throw new GatewayError('One WhatsApp request is already running. Parallel sessions are unsupported.', 409);
    if (signal?.aborted) throw new GatewayError('Request cancelled.', 499);
    let p;
    try {
      return await new Promise((resolve, reject) => {
        const plan = this.plan(request);
        p = {request, resolve, reject, repairCount: 0, messageIds: new Set(), session: plan.session, basePrompt: plan.prompt, plan};
        this.pending = p;
        p.timer = setTimeout(() => reject(p.lastError ?? new GatewayError('Meta AI response timed out. The WhatsApp prompt may have been sent; it was not retried.', 504)), this.timeout);
        p.abort = () => reject(new GatewayError('Request cancelled; an already sent WhatsApp prompt cannot be recalled.', 499));
        signal?.addEventListener('abort', p.abort, {once: true});
        this.sendPrompt(p, plan.prompt);
      }).then(reply => this.remember(request, p.plan, reply));
    } finally {
      clearTimeout(p?.timer); clearTimeout(p?.settle); clearTimeout(p?.quiet); clearTimeout(p?.resendCheck);
      signal?.removeEventListener('abort', p?.abort);
      this.pending = null;
    }
  }
  // Delete this bot's chat on every device (Kevin: always fine for the Meta AI and Muse chats). The
  // next prompt starts a new chat, so the gateway also forgets what the chat had seen (delta state).
  deleteChat() {
    if (!this.ready) return Promise.reject(new GatewayError(`WhatsApp unavailable: ${this.status}`, 503));
    if (this.pending) return Promise.reject(new GatewayError('A request is running on this chat.', 409));
    const id = 'DEL' + randomBytes(8).toString('hex').toUpperCase();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.admin.delete(id); reject(new GatewayError('Deleting the chat timed out.', 504)); }, 60000);
      (this.admin ??= new Map()).set(id, {resolve: e => { clearTimeout(timer); resolve(e); }, reject: error => { clearTimeout(timer); reject(error); }});
      this.child.stdin.write(JSON.stringify({id, op: 'delete_chat', ...(this.target ? {bot: this.target} : {})}) + '\n');
    }).then(e => { this.chat = null; this.lastOwner = undefined; return e; });
  }
  async close() {
    this.pending?.reject(new GatewayError('Gateway stopping.',503));
    if (this.transport) this.transport.close();
    else { this.child.stdin.end(); this.child.kill('SIGTERM'); }
    await rm(path.join(this.stateDir,'pairing.html'), {force:true});
  }
}
