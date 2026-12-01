#!/usr/bin/env python3
"""Case list for every bug of the chosen BugsJS projects (for prepare_bugsjs.py).

BugsJS tags each bug N with Bug-N (buggy source), Bug-N-test (buggy source
plus the upstream regression tests) and Bug-N-full (the upstream fix). A
case's target is the test files that Bug-N-test changes; its preservation run
is the directories holding them, plus the files themselves. Bugs whose test
tag changes no test file are listed as skipped. prepare_bugsjs.py then keeps
only bugs whose target fails on Bug-N-test and passes on Bug-N-full here.

  python3 scripts/make_bugsjs_cases.py --repos eslint express hessian.js \\
      --sources ~/Library/Application\\ Support/whatsapp-code-evals/bugsjs-full --out cases.json
"""
import argparse
import json
import re
import subprocess
from pathlib import Path

TEST_DIR = {'eslint': 'tests/', 'express': 'test/', 'hessian.js': 'test/'}
CASE_PREFIX = {'eslint': 'eslint', 'express': 'express', 'hessian.js': 'hessian'}


def git(source, *args):
    return subprocess.run(['git', '-C', str(source), *args], capture_output=True, text=True, check=True).stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--repos', nargs='+', required=True, choices=sorted(TEST_DIR))
    parser.add_argument('--sources', type=Path, required=True, help='directory for the BugsJS clones (<repo>-src)')
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    args.sources.mkdir(parents=True, exist_ok=True)
    cases, skipped = [], []
    for repo in args.repos:
        source = args.sources / (repo + '-src')
        if not source.exists():
            subprocess.run(['git', 'clone', '-q', f'https://github.com/BugsJS/{repo}.git', str(source)], check=True)
        tags = set(git(source, 'tag').split())
        bugs = sorted({int(m.group(1)) for tag in tags if (m := re.fullmatch(r'Bug-(\d+)', tag))})
        for bug in bugs:
            if f'Bug-{bug}-test' not in tags or f'Bug-{bug}-full' not in tags:
                skipped.append({'id': f'{CASE_PREFIX[repo]}-{bug}', 'reason': 'missing test or full tag'})
                continue
            changed = git(source, 'diff', '--name-only', f'Bug-{bug}', f'Bug-{bug}-test').split()
            tests = sorted(f for f in changed if f.startswith(TEST_DIR[repo]) and f.endswith('.js'))
            if not tests:
                skipped.append({'id': f'{CASE_PREFIX[repo]}-{bug}', 'reason': 'test tag changes no test file'})
                continue
            preserve = sorted({str(Path(f).parent) + '/' for f in tests} | set(tests))
            cases.append({'id': f'{CASE_PREFIX[repo]}-{bug}', 'repo': repo, 'bug': bug, 'tests': tests,
                          'grep': None, 'group': 'bugsjs-full', 'preserve': preserve})
    args.out.write_text(json.dumps(cases, indent=1) + '\n')
    (args.out.with_suffix('.skipped.json')).write_text(json.dumps(skipped, indent=1) + '\n')
    print(len(cases), 'cases;', len(skipped), 'skipped;', {r: sum(c['repo'] == r for c in cases) for r in args.repos})


if __name__ == '__main__':
    main()
