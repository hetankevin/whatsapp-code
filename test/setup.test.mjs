import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultBots, BOTS } from '../src/server.mjs';
import { deltaMode } from '../src/whatsapp.mjs';

test('with no bot configured the gateway serves Meta AI, Muse (optional) and Llama on consecutive ports', () => {
  const bots = defaultBots(8787);
  assert.deepEqual(bots.map(b => [b.port, b.bot, b.caps ?? null, Boolean(b.optional)]), [
    [8787, '867051314767696@bot', null, false],
    [8788, '1807055946647697@bot', 'none', true],
    [8789, '867051314767696@bot', 'none', false]]);
  assert.deepEqual(BOTS, {clippy: 0, muse: 1, llama: 2});
});
test('delta mode is on unless WA_DELTA=0', () => {
  const saved = process.env.WA_DELTA;
  try {
    delete process.env.WA_DELTA; assert.equal(deltaMode(), true);
    process.env.WA_DELTA = '1'; assert.equal(deltaMode(), true);
    process.env.WA_DELTA = '0'; assert.equal(deltaMode(), false);
  } finally { if (saved === undefined) delete process.env.WA_DELTA; else process.env.WA_DELTA = saved; }
});
