#!/usr/bin/env node
// Open a benchmark run (Claude Code inside a harbor task container, driven by WhatsApp Meta AI)
// in Claude Code's own interface, as a resumed session you can scroll through.
//
//   node scripts/view-run.mjs                 # the most recently active run
//   node scripts/view-run.mjs regex-chess     # the latest run whose job name contains this
//   node scripts/view-run.mjs --list          # recent runs
//
// The transcript is copied into a throwaway Claude Code config, so nothing touches your own,
// and the session points at a closed local port: viewing never sends anything to Meta AI or
// into the benchmark chats. Run it again to see a live run's newer turns.
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';

const JOBS = path.join(homedir(), 'Library/Application Support/whatsapp-code-evals/bench/jobs');
const arg = process.argv[2];

// Every saved session: jobs/<job>/<trial>/agent/sessions/projects/<project>/<id>.jsonl
function sessions() {
  const found = [];
  for (const job of readdirSync(JOBS)) {
    const jobDir = path.join(JOBS, job);
    if (!statSync(jobDir).isDirectory()) continue;
    for (const trial of readdirSync(jobDir)) {
      const projects = path.join(jobDir, trial, 'agent/sessions/projects');
      let dirs = [];
      try { dirs = readdirSync(projects); } catch { continue; }
      for (const dir of dirs) {
        for (const file of readdirSync(path.join(projects, dir)).filter(name => name.endsWith('.jsonl'))) {
          const full = path.join(projects, dir, file);
          found.push({job, file: full, id: file.replace(/\.jsonl$/, ''), mtime: statSync(full).mtimeMs});
        }
      }
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime);
}

const all = sessions();
if (arg === '--list') {
  for (const s of all.slice(0, 25)) console.log(new Date(s.mtime).toLocaleString(), s.job);
  process.exit(0);
}
const pick = arg ? all.find(s => s.job.includes(arg)) : all[0];
if (!pick) { console.error(arg ? `No run matches "${arg}". Try --list.` : 'No runs found.'); process.exit(1); }

// Claude Code finds sessions by the working directory's path, with "/" and "." as "-".
const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'wa-run-')));  // macOS: /var is /private/var
const view = path.join(work, 'run');
const config = path.join(work, 'config');
mkdirSync(view);
const slug = view.replace(/[^A-Za-z0-9]/g, '-');
mkdirSync(path.join(config, 'projects', slug), {recursive: true});
copyFileSync(pick.file, path.join(config, 'projects', slug, `${pick.id}.jsonl`));
writeFileSync(path.join(config, '.claude.json'), JSON.stringify({hasCompletedOnboarding: true,
  projects: {[view]: {hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true}}}));
console.error(`Opening ${pick.job} (session ${pick.id}). Scroll to read it; this view sends nothing anywhere. Exit with /exit or Ctrl-D.`);
const env = {...process.env, CLAUDE_CONFIG_DIR: config, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'view-only',
  ANTHROPIC_MODEL: 'meta-ai-whatsapp', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0'};
for (const k of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'ANTHROPIC_API_KEY']) delete env[k];
const result = spawnSync('claude', ['--resume', pick.id, '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'],
  {cwd: view, env, stdio: 'inherit'});
process.exit(result.status ?? 0);
