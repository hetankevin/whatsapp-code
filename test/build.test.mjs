import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { transportSource, platformKey } from '../scripts/build.mjs';

test('prebuilt transport: platform keys and the source identity', async () => {
  assert.equal(platformKey('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(platformKey('darwin', 'x64'), 'darwin-amd64');
  assert.equal(platformKey('linux', 'x64'), 'linux-amd64');
  const dir = await mkdtemp(path.join(tmpdir(), 'wa-transport-'));
  try {
    await writeFile(path.join(dir, 'main.go'), 'package main\n');
    await writeFile(path.join(dir, 'go.mod'), 'module x\n');
    await writeFile(path.join(dir, 'README.md'), 'not part of the identity\n');
    const before = await transportSource(dir);
    assert.match(before, /^[0-9a-f]{16}$/);
    await writeFile(path.join(dir, 'README.md'), 'changed\n');
    assert.equal(await transportSource(dir), before);
    await writeFile(path.join(dir, 'main.go'), 'package main\n// changed\n');
    assert.notEqual(await transportSource(dir), before);
  } finally { await rm(dir, {recursive: true, force: true}); }
});
