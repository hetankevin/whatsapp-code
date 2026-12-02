import test from 'node:test';
import assert from 'node:assert/strict';
import { describe } from '../src/statusline.mjs';

const plain = s => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/^[●○] /, '');
test('the status line names the Meta AI bot that answers and the connection state', () => {
  assert.match(plain(describe(undefined)), /gateway not running/);
  assert.equal(plain(describe({ready: true, bot: '1807055946647697@bot', caps: null})), 'Muse via WhatsApp · connected');
  assert.equal(plain(describe({ready: true, bot: '867051314767696@bot', caps: 'none'})), 'Meta AI Llama via WhatsApp · connected');
  assert.equal(plain(describe({ready: true, bot: '867051314767696@bot', caps: null})), 'Meta AI CLIPPY via WhatsApp · connected');
  const now = Date.parse('2026-12-01T12:00:00Z');
  assert.match(plain(describe({ready: true, bot: '867051314767696@bot', caps: null, standardUntil: now + 3600000}, now)), /Meta AI Llama \(CLIPPY resting until .+\) via WhatsApp/);
  assert.equal(plain(describe({ready: false, status: 'disconnected; reconnecting', bot: '1807055946647697@bot'})), 'Muse via WhatsApp · disconnected; reconnecting');
});
