"""Which benchmark runs fetched the task's own upstream fix (solution leakage through the container's network).

For each run, collect its Bash commands from Claude Code's transcript. A run "fetched upstream" when a command
downloads (curl, wget, git clone/fetch, pip download or a pinned pip install, Python HTTP) from GitHub, GitLab or
PyPI AND names the task's own repository (SWE-bench: org/repo from the task id) or its package. Prints a summary
per arm and benchmark; with --list, the runs.
"""
import glob
import json
import re
import sys
from pathlib import Path

JOBS = Path.home() / 'Library/Application Support/whatsapp-code-evals/bench/jobs'
NET = re.compile(r'\b(curl|wget|git\s+(clone|fetch|ls-remote|remote\s+add)|pip3?\s+(download|install)|python3?\s+-m\s+pip\s+(download|install)|urllib|requests\.get|httpx)\b')
HOSTS = re.compile(r'(github\.com|githubusercontent\.com|gitlab\.com|codeload|pypi\.org|pythonhosted\.org)', re.I)


def commands(job):
    out = []
    for path in glob.glob(str(JOBS / job / '*/agent/claude-code.txt')):
        for line in open(path, errors='replace'):
            if '"Bash"' not in line:
                continue
            try:
                record = json.loads(line)
            except ValueError:
                continue
            message = record.get('message')
            content = message.get('content') if isinstance(message, dict) else None
            if isinstance(content, list):
                out += [b['input'].get('command', '') for b in content
                        if isinstance(b, dict) and b.get('type') == 'tool_use' and b.get('name') == 'Bash' and isinstance(b.get('input'), dict)]
    return out


def fetched_upstream(row):
    text = '\n'.join(commands(row['job']))
    if not (NET.search(text) and HOSTS.search(text)):
        return False
    if row['bench'] != 'swe':
        return bool(re.search(r'terminal-bench|laude-institute|harbor-framework', text, re.I))
    org, repo = row['task'].split('__')[0], row['task'].split('__')[1].rsplit('-', 1)[0]
    names = {repo, repo.replace('-', '_'), {'scikit-learn': 'sklearn'}.get(repo, repo)}
    return any(re.search(rf'(github(usercontent)?\.com|api\.github\.com/repos)/{re.escape(org)}/{re.escape(n)}\b', text, re.I) or
               re.search(rf'pypi\.org[^\s]*/{re.escape(n)}\b|pip3?\s+(download|install)[^\n]*\b{re.escape(n)}\b', text, re.I)
               for n in names)


if __name__ == '__main__':
    rows = [json.loads(l) for l in open(JOBS / 'results.jsonl') if l.strip()]
    summary = {}
    for row in rows:
        arm = row['arm'] if row['arm'] != 'muse' else ('muse-pre-dec1' if (row.get('started_at') or '') < '2026-12-01T17:10:56' else 'muse')
        s = summary.setdefault((arm, row['bench']), [0, 0, 0, []])
        s[0] += 1
        if fetched_upstream(row):
            s[1] += 1
            s[2] += row.get('reward') == 1.0
            s[3].append(row['job'])
    for (arm, bench), (n, hit, passed, jobs) in sorted(summary.items()):
        print(f'{arm:14} {bench:3}: {n:4} runs, {hit:3} fetched the task\'s upstream ({passed} of those passed)')
        if '--list' in sys.argv:
            for job in jobs:
                print('    ', job)
