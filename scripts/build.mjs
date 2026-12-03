// Puts the WhatsApp transport at bin/whatsapp-transport.
//
// When transport/prebuilt.json lists a binary for this platform built from exactly this transport
// source (the hash below), it is downloaded from the GitHub release and checked against the SHA-256
// recorded in this repository, so no Go toolchain or C compiler is needed. Otherwise, or with
// WA_BUILD_FROM_SOURCE=1, or if the download fails, it is built with Go (GO_BINARY overrides `go`).
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const transportDir = path.join(root, 'transport');
const target = path.join(root, 'bin', 'whatsapp-transport');
await mkdir(path.dirname(target), {recursive: true});

// The transport's identity: its Go sources, go.mod and go.sum, by name and content.
export async function transportSource(dir = transportDir) {
  const files = (await readdir(dir)).filter(f => /\.go$|^go\.(mod|sum)$/.test(f)).sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file + '\0');
    hash.update(await readFile(path.join(dir, file)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

export function platformKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${{x64: 'amd64', arm64: 'arm64'}[arch] ?? arch}`;
}

async function downloadPrebuilt() {
  let manifest;
  try { manifest = JSON.parse(await readFile(path.join(transportDir, 'prebuilt.json'), 'utf8')); } catch { return 'no prebuilt.json'; }
  const source = await transportSource();
  if (manifest.source !== source) return `the transport source changed (${source}, prebuilt ${manifest.source})`;
  const entry = manifest.files?.[platformKey()];
  if (!entry) return `no prebuilt binary for ${platformKey()}`;
  const url = manifest.url + entry.name;
  let data;
  try {
    const response = await fetch(url, {signal: AbortSignal.timeout(120000)});
    if (!response.ok) return `download failed: HTTP ${response.status} for ${url}`;
    data = Buffer.from(await response.arrayBuffer());
  } catch (error) { return `download failed: ${error.message}`; }
  const digest = createHash('sha256').update(data).digest('hex');
  if (digest !== entry.sha256) return `checksum mismatch for ${entry.name} (got ${digest}, expected ${entry.sha256})`;
  await writeFile(target + '.download', data, {mode: 0o755});
  await chmod(target + '.download', 0o755);
  await rename(target + '.download', target);
  console.log(`Installed the prebuilt WhatsApp transport for ${platformKey()} (${manifest.release}, SHA-256 verified).`);
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.env.WA_BUILD_FROM_SOURCE !== '1') {
    const why = await downloadPrebuilt();
    if (!why) process.exit(0);
    console.log(`Building the WhatsApp transport from source: ${why}.`);
  }
  const result = spawnSync(process.env.GO_BINARY ?? 'go', ['build', '-trimpath', '-o', target, '.'], {cwd: transportDir, stdio: 'inherit', env: process.env});
  if (result.error) {
    console.error('Install Go 1.26+ and a C compiler (SQLite dependency), or set GO_BINARY.');
    console.error(result.error.message);
  }
  process.exit(result.status ?? 1);
}
