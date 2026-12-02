#!/usr/bin/env node
// whatsapp-code's Claude Code status line: which WhatsApp Meta AI bot answers this
// session, and whether WhatsApp is connected. The launcher sets it through
// --settings (safe mode skips plugin hooks, but keeps an explicit statusLine).
// Claude Code runs it after each turn. The gateway address and token come from
// ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN, which the launcher set; nothing
// is sent anywhere else.
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const MUSE = '1807055946647697@bot';
const GREEN = '\x1b[38;2;37;211;102m', DIM = '\x1b[2m', RESET = '\x1b[0m';

// Muse is its own bot. Meta AI answers from CLIPPY when the reasoning capability
// is declared, and from its standard Llama backend without it or while CLIPPY
// rests after heavy use (the gateway's fallback, until standardUntil).
export function describe(health, now = Date.now()) {
  if (!health) return `${DIM}○ WhatsApp gateway not running (npm start in whatsapp-code)${RESET}`;
  const resting = health.standardUntil && health.standardUntil > now;
  const who = health.bot === MUSE ? 'Muse'
    : health.caps === 'none' ? 'Meta AI Llama'
    : resting ? `Meta AI Llama ${DIM}(CLIPPY resting until ${new Date(health.standardUntil).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})})${RESET}`
    : 'Meta AI CLIPPY';
  const state = health.ready ? 'connected' : health.status ?? 'not ready';
  return `${health.ready ? GREEN + '●' : DIM + '○'}${RESET} ${who} via WhatsApp ${DIM}· ${state}${RESET}`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const base = (process.env.ANTHROPIC_BASE_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
  let health;
  try {
    const response = await fetch(base + '/health', {headers: {'x-api-key': process.env.ANTHROPIC_AUTH_TOKEN ?? ''}, signal: AbortSignal.timeout(1500)});
    if (response.ok) health = await response.json();
  } catch {}
  console.log(describe(health));
}
