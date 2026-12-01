#!/usr/bin/env python3
"""Repair BugsJS preservation commands that run no tests on the fixed revision.

Some old test files stop the whole mocha run under Node 22 (eslint-333:
tests/lib/util/npm-util.js exits before mocha prints its summary), so a
preservation run over their directory counts no tests and the scorer refuses
the case. For each named case this expands the preservation directories into
their test files, runs each file alone on the fixed revision, keeps the files
that report a summary, and records the dropped files in the case as
preserve_dropped. The target files are always kept. The manifest is rewritten
in place (the old one is saved as <manifest>.bak-<time>), and the case's cached
reference runs are moved aside so the scorer recomputes them.

  python3 scripts/repair_preserve.py --manifest .../bugsjs-full/manifest.json \\
      --out .../wa-eval.g8Qrqn/bugsjs eslint-333
"""
import argparse
import json
import re
import shutil
import subprocess
import time
from pathlib import Path


def summary(project, runner, test_file):
    try:
        run = subprocess.run([*runner, test_file], cwd=project, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        return False
    return bool(re.search(r'^\s*\d+ (?:passing|failing)', run.stdout + run.stderr, re.M))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True, help='the eval output directory holding reference caches')
    parser.add_argument('cases', nargs='+')
    args = parser.parse_args()
    cases = json.loads(args.manifest.read_text())
    by_id = {case['id']: case for case in cases}
    stamp = time.strftime('%Y%m%d-%H%M%S')
    for case_id in args.cases:
        case = by_id[case_id]
        full = Path(case['full_dir'])
        runner = [part for part in case['preserve'] if not part.startswith('tests/') and not part.startswith('test/')]
        paths = [part for part in case['preserve'] if part not in runner]
        targets = [part for part in case['cmd'] if part in paths or part.endswith('.js') and not part.startswith('-')]
        files = []
        for path in paths:
            if path.endswith('/'):
                files += sorted(str(p.relative_to(full)) for p in (full / path).glob('*.js'))
            else:
                files.append(path)
        kept, dropped = [], []
        # A test file run alone can leave files its suite normally cleans up
        # (eslint-169: tmp/.cacheFileDir), and the scorer refuses a fixture
        # whose tree changed. Remove whatever these runs create.
        before = {p for p in full.rglob('*') if 'node_modules' not in p.parts}
        for test_file in dict.fromkeys(files):
            (kept if test_file in targets or summary(full, runner, test_file) else dropped).append(test_file)
        for created in sorted({p for p in full.rglob('*') if 'node_modules' not in p.parts} - before, reverse=True):
            shutil.rmtree(created) if created.is_dir() else created.unlink(missing_ok=True)
        print(case_id, 'kept', len(kept), 'dropped', dropped, flush=True)
        case['preserve'] = runner + kept
        case['preserve_dropped'] = dropped
        for cache in args.out.glob(f'reference3-*-{case_id}.json'):
            cache.rename(cache.with_name(cache.name + f'.stale-{stamp}'))
    shutil.copy2(args.manifest, args.manifest.with_name(args.manifest.name + f'.bak-{stamp}'))
    args.manifest.write_text(json.dumps(cases, indent=1) + '\n')


if __name__ == '__main__':
    main()
