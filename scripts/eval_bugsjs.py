#!/usr/bin/env python3
"""Live BugsJS-style repository repair runs through the normal launcher.

Each case is a buggy checkout (upstream tests included) plus the upstream fixed
revision. The agent receives the task text and an exact test command, and runs
with native Claude Code tools under dontAsk permissions. Scoring is independent
of the session: the candidate diff is applied to a fresh copy of the buggy
fixture, then the targeted command, the broader suite, and optional extra
checks run there. A pass requires all of:
  - changes confined to implementation files (no tests, package files, or new files)
  - the targeted command passes on the fresh copy
  - the broader suite has no failing test titles beyond the fixed revision's
  - optional extra checks pass
  - a successful native Bash run of the targeted command after the last edit
  - no API error and no timeout

Manifest (JSON list, kept outside the repository):
  {"id", "group", "test_dir", "full_dir", "cmd": [...], "broader": [...],
   "task", "extra": [[...], ...] (optional, run from the scoring copy)}
Raw transcripts and diffs stay under --out. Only aggregate tables are published.
Set WA_EVAL_REPLY_LOG to the gateway's WA_REPLY_LOG path to record, per attempt,
which Meta AI backend answered (metadata only).
"""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time

from eval_coding import backends_since, reply_log_offset, wait_for_quota

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ('{task}\n\nFix the implementation in this checkout. Preserve the supplied tests, '
            'package files, public API, and existing behavior. Locate the relevant code with Grep, '
            'read bounded ranges, edit, and then run exactly: {command}\n'
            'If it fails, use the output to revise the patch and run it again.')
CONTEXT_TOKENS = None
CONFIGURED_TEST = False
EXCLUDED = re.compile(r'^(tests?/|package(-lock)?\.json$|npm-shrinkwrap\.json$|node_modules/)')


def copy_tree(src, dst):
    subprocess.run(['cp', '-cR', str(src), str(dst)], check=True)
    shutil.rmtree(dst / '.git', ignore_errors=True)
    # A clone keeps the fixture's access, modification and birth times, and reads do not update access
    # times on this volume, so macOS's daily $TMPDIR cleaner (dirhelper, 03:35 local, "older than 3 days")
    # deleted files from checkouts in use (Z4 ESLint 19, RSN-A1 ESLint 12, FEAT-Z7 673a58bc r2).
    # Mark every entry as just accessed. Modification times stay, so no test can see a difference.
    now = time.time_ns()
    for root, dirs, files in os.walk(dst):
        for name in dirs + files:
            path = os.path.join(root, name)
            os.utime(path, ns=(now, os.lstat(path).st_mtime_ns), follow_symlinks=False)


def init_git(project):
    for args in (['init', '-q'], ['add', '-A'],
                 ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
                  'commit', '-qm', 'baseline']):
        if args[0] == 'add':
            (project / '.git/info/exclude').write_text('node_modules\n')
        subprocess.run(['git', *args], cwd=project, check=True)



def write_atomic(path, text):
    """Write a cache file so a concurrent reader never sees it half written."""
    temp = path.with_name(path.name + f'.{os.getpid()}.tmp')
    temp.write_text(text)
    os.replace(temp, path)

def stable_titles(project, titles):
    # Some titles embed absolute paths under the temporary checkout, which differ on every run.
    # Longest spelling first: /var/... is a substring of its realpath /private/var/..., so the
    # other order leaves "/private<tmp>" (revision 9 iterated a set, whose order varies by process).
    project = Path(project)
    forms = {(form, mark) for path, mark in ((project, '<project>'), (project.parent, '<tmp>'))
             for form in (str(path), os.path.realpath(path))}
    for form, mark in sorted(forms, key=lambda pair: -len(pair[0])):
        titles = [t.replace(form, mark) for t in titles]
    return sorted(set(titles))


def run_cmd(project, cmd, log, timeout=120):
    try:
        with log.open('w') as out:
            child = subprocess.run(cmd, cwd=project, stdout=out, stderr=out, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {'code': None, 'timeout': True}
    # Mocha can prefix failure lines with ANSI resets even when writing to a
    # file. Strip them, or failing titles (and regressions) go unseen.
    data = re.sub(r'\x1b\[[0-9;]*m', '', log.read_text(errors='replace'))
    count = lambda word: int((re.findall(r'(\d+) ' + word, data) or ['0'])[-1])
    if re.search(r'^=*\s*(\d+ (passed|failed|errors?)\b|no tests ran).* in [\d.]+s', data, re.M):  # pytest summary
        num = lambda word: int((re.findall(r'(\d+) ' + word + r'\b', data) or ['0'])[-1])
        return {'code': child.returncode, 'passing': num('passed'), 'failing': num('failed') + num('errors?'),
                'failure_titles': stable_titles(project, re.findall(r'^(?:FAILED|ERROR) (\S+)', data, re.M))}
    if re.search(r'^# (pass|fail) \d+', data, re.M):  # node --test TAP output
        tap = lambda word: int((re.findall(r'^# ' + word + r' (\d+)', data, re.M) or ['0'])[-1])
        return {'code': child.returncode, 'passing': tap('pass'), 'failing': tap('fail'),
                'failure_titles': stable_titles(project, re.findall(r'^\s*not ok \d+ - ([^\n]+)', data, re.M))}
    return {'code': child.returncode, 'passing': count('passing'), 'failing': count('failing'),
            'failure_titles': stable_titles(project, re.findall(r'^\s*\d+\) ([^\n]+)', data, re.M))}


def fixture_size(path):
    files = size = 0
    for root, dirs, names in os.walk(path):
        dirs[:] = [d for d in dirs if d not in ('node_modules', '.git', '__pycache__')]
        files += len(names)
        size += sum(os.path.getsize(os.path.join(root, n)) for n in names if not os.path.islink(os.path.join(root, n)))
    return {'files': files, 'bytes': size}


def preflight(case, out):
    # Check the fixture on every run, not only before the first preflight: files can disappear later.
    for key in ('test_dir', 'full_dir'):
        if not any(Path(case[key]).iterdir()) or not any((Path(case[key]) / f).exists() for f in ('package.json', 'pyproject.toml')):
            raise SystemExit(f"fixture {case['id']} {key} is empty or damaged: {case[key]}")
    # The macOS /tmp cleaner deletes files nobody has opened for three days, and clone copies
    # never open the originals, so a fixture can lose files between batches and then simply run
    # fewer tests. Record each fixture's size the first time and refuse to run if it changes.
    record = out / f"fixture-{case['id']}.json"
    sizes = {key: {'path': case[key], **fixture_size(case[key])} for key in ('test_dir', 'full_dir')}
    known = json.loads(record.read_text()) if record.exists() else {}
    for key, now in sizes.items():
        if known.get(key, {}).get('path') == now['path'] and known[key] != now:
            raise SystemExit(f"fixture {case['id']} {key} changed since it was first checked: {known[key]} -> {now}")
    write_atomic(record, json.dumps({**known, **sizes}, indent=1) + '\n')
    # A missing check script fails every candidate (it once vanished in a /tmp cleanup).
    for cmd in case.get('extra', []):
        for arg in cmd:
            if arg.startswith('/') and not Path(arg).exists():
                raise SystemExit(f"fixture {case['id']} extra check is missing: {arg}")
    cache = out / (f"preflight-{case['id']}.json" if SCORER_REVISION < 5 else f"preflight-v{TEST_REVISION}-{case['id']}.json")
    if cache.exists():
        cached = json.loads(cache.read_text())
        # A manifest command changed since this was cached: the cache no longer describes the case.
        if cached.get('commands', {'cmd': case['cmd'], 'broader': case['broader']}) != {'cmd': case['cmd'], 'broader': case['broader']}:
            raise SystemExit(f"case {case['id']} commands changed since {cache.name} was written; move it aside to recompute")
        return cached
    with tempfile.TemporaryDirectory(prefix='wa-eval-pre-') as tmp:
        result = {}
        for rev in ('test', 'full'):
            project = Path(tmp) / rev
            copy_tree(Path(case[rev + '_dir']), project)
            if not (project / 'node_modules').exists():
                (project / 'node_modules').symlink_to(Path(case['test_dir']) / 'node_modules')
            result[rev] = {'target': run_cmd(project, case['cmd'], out / f"pre-{case['id']}-{rev}-target.log"),
                           'broader': run_cmd(project, case['broader'], out / f"pre-{case['id']}-{rev}-broader.log")}
    result['valid'] = result['test']['target']['code'] not in (0, None) and result['full']['target']['code'] == 0
    result['commands'] = {'cmd': case['cmd'], 'broader': case['broader']}
    write_atomic(cache, json.dumps(result, indent=2) + '\n')
    return result


def events_of(lines):
    for line in lines:
        try:
            yield json.loads(line)
        except ValueError:
            continue


def analyse(events, cmd, broader=None):
    calls, results = {}, []
    denials, denied_ids = 0, set()
    for idx, event in enumerate(events):
        message = event.get('message')
        if event.get('subtype') == 'permission_denied':
            denials += 1
            denied_ids.add(event.get('tool_use_id'))
        # Some system events (for example permission_denied) carry a string message.
        content = message.get('content') if isinstance(message, dict) else None
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get('type') == 'tool_use':
                calls[block['id']] = block
            if block.get('type') == 'tool_result':
                results.append((idx, calls.get(block.get('tool_use_id'), {}), block))

    def runs(call, command):
        try:
            return shlex.split(call.get('input', {}).get('command', '')) == command
        except ValueError:
            return False
    is_target = lambda call: runs(call, cmd)
    edits = [i for i, c, b in results if c.get('name') in ('Edit', 'Write') and not b.get('is_error')]
    tests = [(i, b) for i, c, b in results if c.get('name') == 'Bash' and is_target(c)]
    # Revision 11: a passing run of the case's broader command also verifies the patch. In every manifest
    # that command is the target itself or the target without its name filter (the same test files, all
    # of their tests), so it runs the target tests and more.
    checks = tests + [(i, b) for i, c, b in results if c.get('name') == 'Bash' and broader and broader != cmd
                      and runs(c, broader)]
    return {
        'tools': [c['name'] for c in calls.values()],
        'edits_ok': len(edits),
        'edits_failed': sum(1 for _, c, b in results if c.get('name') in ('Edit', 'Write') and b.get('is_error')),
        'bash_calls': sum(1 for c in calls.values() if c['name'] == 'Bash'),
        'native_tests': len(tests),
        'native_test_pass_after_edit': bool(edits) and any(i > max(edits) and not b.get('is_error') for i, b in checks),
        'read_limits': [c['input'].get('limit') for c in calls.values() if c['name'] == 'Read'],
        'permission_denials': denials,
        # The harness allows the exact target command; a denial of it is a harness defect
        # (FEAT-Z5, November 19), not a model failure.
        'target_denied': any(is_target(calls.get(i, {})) for i in denied_ids),
    }


def wait_ready(limit=600):
    """Wait for the paired gateway to report WhatsApp ready. Returns seconds waited or None.

    With WA_EVAL_DEFAULT_BACKEND=1, also wait (up to an hour) while the gateway
    has fallen back to the standard backend, so attempts start on the default.
    """
    backend = os.environ.get('WA_EVAL_DEFAULT_BACKEND') == '1'
    if backend:
        limit = max(limit, 3600)
    import urllib.request
    state = Path(os.environ.get('WA_STATE_DIR') or Path.home() / 'Library/Application Support/whatsapp-code')
    token = (state / 'gateway-token').read_text().strip()
    port = os.environ.get('WA_PORT', '8787')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    begin = time.time()
    while time.time() - begin < limit:
        try:
            request = urllib.request.Request(f'http://127.0.0.1:{port}/health', headers={'x-api-key': token})
            health = json.loads(opener.open(request, timeout=5).read())
            if health.get('ready') and not (backend and health.get('backend', 'default') != 'default'):
                return round(time.time() - begin, 1)
        except Exception:
            pass
        time.sleep(5)
    return None


def gateway_log_delta(log, start):
    if not log or not log.exists():
        return []
    with log.open('rb') as handle:
        handle.seek(start)
        text = handle.read().decode(errors='replace')
    # Keep only the gateway's own one-line status messages, never reply bodies.
    return [line[:160] for line in text.splitlines() if line and not line.startswith('{')][:40]


def runner_prefix(cmd):
    # A generic interpreter needs its subcommand too (node --test, npm test).
    return shlex.join(cmd[:2] if cmd[0] in ('node', 'npm', 'npx', 'yarn', 'pnpm', 'python', 'python3') else cmd[:1])


def launch(case, project, config, mode, budget, max_turns, out_stem, resume=None):
    command = shlex.join(case['cmd'])
    prompt = TEMPLATE.format(task=case['task'], command=command)
    env = {**os.environ, 'CLAUDE_CONFIG_DIR': str(config)}
    for key in ('WA_EDIT_FILE', 'WA_EDIT_FILES', 'WA_EDIT_RANGES', 'WA_TEST_COMMAND'):
        env.pop(key, None)
    env.update(case.get('env', {}))
    if CONFIGURED_TEST:
        # Configured verification: the gateway runs this exact command natively
        # after each successful edit. Reported separately from default runs.
        env['WA_TEST_COMMAND'] = command
    if CONTEXT_TOKENS:
        env['CLAUDE_CODE_MAX_CONTEXT_TOKENS'] = str(CONTEXT_TOKENS)
    # Allow the exact command plus the project's test runner as a prefix rule,
    # so a re-quoted or narrowed test invocation is not denied. Nothing else.
    tools = ['--permission-mode', 'dontAsk', '--allowedTools', 'Glob', 'Grep', 'Read', 'Edit', 'Write',
             f'Bash({command})', f'Bash({runner_prefix(case["cmd"])}:*)', *[f'Bash({c})' for c in case.get('allow_bash', [])]]
    launcher = str(Path(os.environ.get('WA_EVAL_LAUNCHER', ROOT / 'src/launch.mjs')))
    begin = time.time()
    timed_out, session, exit_code = False, None, None
    if mode == 'print':
        args = ['node', launcher, '--print', '--verbose', '--output-format', 'stream-json',
                '--max-turns', str(max_turns), *tools, '--', prompt]
        with open(out_stem + '.jsonl', 'w') as stream, open(out_stem + '.stderr', 'w') as stderr:
            child = subprocess.Popen(args, cwd=project, env=env, stdout=stream, stderr=stderr, start_new_session=True)
            try:
                child.wait(timeout=budget)
            except subprocess.TimeoutExpired:
                timed_out = True
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
            exit_code = child.returncode
        events = list(events_of(Path(out_stem + '.jsonl').read_text(errors='replace').split('\n')))
        result = next((e for e in reversed(events) if e.get('type') == 'result'), {})
        session = result.get('session_id')
        error = str(result.get('result') or '')[:300] if (result.get('is_error') or exit_code) else None
        final = str(result.get('result') or '')
        follow_ups = [resume] if isinstance(resume, str) else list(resume or [])
        for number, follow_up in enumerate(follow_ups, 1):
            if not session or timed_out:
                break
            # Continue the same native session; Claude Code restores the transcript.
            args = ['node', launcher, '--print', '--verbose', '--output-format', 'stream-json',
                    '--max-turns', str(max_turns), '--resume', session, *tools, '--', follow_up]
            remaining = max(30, budget - (time.time() - begin))
            suffix = '-resume' if number == 1 else f'-resume{number}'
            with open(out_stem + suffix + '.jsonl', 'w') as stream, open(out_stem + suffix + '.stderr', 'w') as stderr:
                child = subprocess.Popen(args, cwd=project, env=env, stdout=stream, stderr=stderr, start_new_session=True)
                try:
                    child.wait(timeout=remaining)
                except subprocess.TimeoutExpired:
                    timed_out = True
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
                exit_code = child.returncode
            later = list(events_of(Path(out_stem + suffix + '.jsonl').read_text(errors='replace').split('\n')))
            result = next((e for e in reversed(later) if e.get('type') == 'result'), {})
            session = result.get('session_id') or session
            error = str(result.get('result') or '')[:300] if (result.get('is_error') or exit_code) else None
            final = str(result.get('result') or '')
            events += later
        compactions = sum(1 for e in events if e.get('type') == 'system' and e.get('subtype') == 'compact_boundary')
    elif mode == 'tty':
        # The ordinary interactive terminal UI, detached in screen.
        import uuid
        session = str(uuid.uuid4())
        name = 'wa-eval-' + session[:8]
        script = Path(out_stem + '.tty.sh')
        script.write_text('cd ' + shlex.quote(str(project)) + ' && exec ' + shlex.join(
            ['node', launcher, '--session-id', session, *tools, '--', prompt]) + '\n')
        subprocess.run(['screen', '-dmS', name, '/bin/zsh', str(script)], env={**env, 'TERM': 'xterm-256color'}, check=True)

        def transcript():
            for path in (config / 'projects').glob('*/' + session + '.jsonl'):
                yield from events_of(path.read_text(errors='replace').split('\n'))
        finished, stable = None, 0
        while time.time() - begin < budget:
            history = [e for e in transcript() if e.get('type') in ('assistant', 'user')]
            last = history[-1] if history else None
            blocks = (last or {}).get('message', {}).get('content') or []
            done = last and last.get('type') == 'assistant' and isinstance(blocks, list) and not any(
                isinstance(b, dict) and b.get('type') == 'tool_use' for b in blocks)
            stable = stable + 1 if done else 0
            if stable >= 5:
                finished = last
                break
            time.sleep(2)
        timed_out = finished is None
        subprocess.run(['screen', '-S', name, '-X', 'quit'], capture_output=True)
        time.sleep(2)
        events = [e for e in transcript() if e.get('type') in ('assistant', 'user', 'system')]
        with open(out_stem + '.jsonl', 'w') as handle:
            for e in events:
                handle.write(json.dumps(e) + '\n')
        blocks = ((finished or {}).get('message') or {}).get('content') or []
        final = ' '.join(b.get('text', '') for b in blocks if isinstance(b, dict) and b.get('type') == 'text') if isinstance(blocks, list) else str(blocks)
        error = next((line[:300] for line in final.splitlines() if 'API Error' in line or 'Request too large' in line), None)
        compactions = 0
    else:
        args = ['node', launcher, '--bg', '--name', f"eval {case['id']}", *tools, '--', prompt]
        started = subprocess.run(args, cwd=project, env=env, text=True, capture_output=True, timeout=30)
        Path(out_stem + '.launch').write_text(started.stdout + started.stderr)
        match = re.search(r'claude attach ([a-z0-9-]+)', started.stdout + started.stderr)
        if started.returncode or not match:
            return dict(seconds=round(time.time() - begin, 1), error='launch failed: ' + (started.stderr or started.stdout)[-300:],
                        timed_out=False, exit_code=started.returncode, events=[], session=None, final='')
        session = match[1]

        def transcript():
            for path in (config / 'projects').glob('*/' + session + '*.jsonl'):
                yield from events_of(path.read_text(errors='replace').split('\n'))
        finished = None
        while time.time() - begin < budget:
            history = list(transcript())
            final_event = next((e for e in reversed(history) if e.get('type') == 'assistant'), None)
            blocks = (final_event or {}).get('message', {}).get('content') or []
            if final_event and isinstance(blocks, list) and not any(b.get('type') == 'tool_use' for b in blocks if isinstance(b, dict)):
                agents = subprocess.run(['claude', 'agents', '--json', '--all'], env=env, text=True, capture_output=True)
                try:
                    agent = next((a for a in json.loads(agents.stdout) if a.get('id') == session), {})
                except ValueError:
                    agent = {}
                if agent.get('status') not in ('busy', 'running'):
                    finished = final_event
                    break
            time.sleep(2)
        timed_out = finished is None
        if timed_out:
            subprocess.run(['claude', 'stop', session], env=env, capture_output=True)
            time.sleep(3)
        events = [e for e in transcript() if e.get('type') in ('assistant', 'user')]
        with open(out_stem + '.jsonl', 'w') as handle:
            for e in events:
                handle.write(json.dumps(e) + '\n')
        blocks = ((finished or {}).get('message') or {}).get('content') or []
        final = ' '.join(b.get('text', '') for b in blocks if isinstance(b, dict) and b.get('type') == 'text')
        error = next((line[:300] for line in final.splitlines() if 'API Error' in line or 'Request too large' in line), None)
        compactions = sum(1 for e in events if e.get('type') == 'system' and e.get('subtype') == 'compact_boundary')
    return dict(compactions=compactions, resumed=bool(resume), follow_ups=len([resume] if isinstance(resume, str) else list(resume or [])), seconds=round(time.time() - begin, 1), timed_out=timed_out, exit_code=exit_code,
                events=events, session=session, error=error, final=final[:300])


# 9: test titles that contain the scoring checkout's temporary path are normalized, so the same
# test keeps the same title across runs (some ESLint titles embed resolved paths).
# 10: that normalization replaces the longest path spelling first, so it no longer depends on
# Python's per-process set order.
# 11: native verification also accepts a passing run of the case's broader command after the last edit
# (the target without its name filter); a session that verified with the whole file was failed before
# (N8 neighbour-router r2, November 21). Running and judging the tests is unchanged since 10, so the
# caches keep TEST_REVISION and a rescore reuses each attempt's revision-10 judgement.
TEST_REVISION = 10
SCORER_REVISION = 11



def isolated_failures(case, out_stem):
    """Titles that fail on the fixed revision when each test file under the
    preservation paths runs alone. Cached per case next to the results."""
    cache = Path(out_stem).parent.parent / f"isolated-v{TEST_REVISION}-{case['id']}.json"
    if cache.exists():
        return set(json.loads(cache.read_text()))
    paths = [a for a in case['preserve'] if not a.startswith(('-', 'node_modules')) and a.endswith(('/', '.js'))]
    runner = [a for a in case['preserve'] if a not in paths]
    titles = set()
    with tempfile.TemporaryDirectory(prefix='wa-eval-alone-') as tmp:
        fixed = Path(tmp) / 'full'
        copy_tree(Path(case['full_dir']), fixed)
        if not (fixed / 'node_modules').exists():
            (fixed / 'node_modules').symlink_to(Path(case['test_dir']) / 'node_modules')
        files = []
        for rel in paths:
            target = fixed / rel
            files += sorted(target.glob('*.js')) if target.is_dir() else [target]
        for i, file in enumerate(files):
            result = run_cmd(fixed, runner + [str(file.relative_to(fixed))], Path(tmp) / f'alone{i}.log')
            titles.update(result.get('failure_titles', []))
    write_atomic(cache, json.dumps(sorted(titles), indent=1) + '\n')
    return titles

def reference_failures(case, out, runs=3):
    """Per-title failure counts over repeated runs of the FIXED revision only.
    Buggy-revision failures are never forgiven, and the target command must
    pass separately."""
    if not case.get('preserve'):
        return None
    cache = out / (f"reference3-{case['id']}.json" if SCORER_REVISION < 5 else f"reference3-v{TEST_REVISION}-{case['id']}.json")
    if cache.exists():
        return require_tests(case, json.loads(cache.read_text()))
    counts, passing = {}, []
    with tempfile.TemporaryDirectory(prefix='wa-eval-ref-') as tmp:
        project = Path(tmp) / 'full'
        copy_tree(Path(case['full_dir']), project)
        if not (project / 'node_modules').exists():
            (project / 'node_modules').symlink_to(Path(case['test_dir']) / 'node_modules')
        for i in range(runs):
            result = run_cmd(project, case['preserve'], out / f"reference-{case['id']}-{i}.log")
            for title in result.get('failure_titles', []):
                counts[title] = counts.get(title, 0) + 1
            passing.append(result.get('passing', 0))
    reference = {'counts': counts, 'min_passing': min(passing), 'max_passing': max(passing), 'runs': runs}
    write_atomic(cache, json.dumps(reference, indent=2) + '\n')
    return require_tests(case, reference)


def require_tests(case, reference):
    # A preservation command that runs no tests on the fixed revision can never pass, and every attempt
    # would fail it (four sealed feature fixtures, November 30: old mock-fs refuses Node 22 at load).
    if reference['max_passing'] == 0:
        raise SystemExit(f"case {case['id']}: the preservation command runs no tests on the fixed revision; fix the fixture")
    return reference


def score(case, pre, patch, out_stem, reference=None):
    with tempfile.TemporaryDirectory(prefix='wa-eval-score-') as tmp:
        project = Path(tmp) / 'p'
        copy_tree(Path(case['test_dir']), project)
        applied = subprocess.run(['git', 'apply', '--whitespace=nowarn', '-'], input=patch, cwd=project,
                                 text=True, capture_output=True)
        if applied.returncode:
            return {'applied': False, 'error': applied.stderr[-300:], 'scorer': SCORER_REVISION}
        target = run_cmd(project, case['cmd'], Path(out_stem + '-score-target.log'))
        if target.get('code') != 0:  # a failing target must fail again to count
            again = run_cmd(project, case['cmd'], Path(out_stem + '-score-target2.log'))
            if again.get('code') == 0:
                target = {**again, 'flaky_first_run': target.get('failure_titles', [])}
        broader = run_cmd(project, case['broader'], Path(out_stem + '-score-broader.log'))
        known = set(pre['full']['broader']['failure_titles'])
        new_failures = set(broader.get('failure_titles', [])) - known
        passing = broader.get('passing', 0)
        if new_failures:  # confirm before counting a regression
            again = run_cmd(project, case['broader'], Path(out_stem + '-score-broader2.log'))
            new_failures &= set(again.get('failure_titles', []))
            passing = max(passing, again.get('passing', 0))
        new_failures = sorted(new_failures)
        parity = (broader.get('code') is not None and not new_failures and
                  passing >= pre['full']['broader']['passing'] - len(known))
        preserve = None
        if reference is not None:
            # A regression must fail in every candidate run and in at most one
            # reference run. Titles flaky on the reference are reported, not scored.
            runs = reference['runs']
            counts = reference['counts']
            first = run_cmd(project, case['preserve'], Path(out_stem + '-score-preserve.log'))
            seen = {t: 1 for t in first.get('failure_titles', []) if counts.get(t, 0) < runs}
            for i in range(1, runs if seen else 1):
                again = set(run_cmd(project, case['preserve'], Path(out_stem + f'-score-preserve{i + 1}.log')).get('failure_titles', []))
                for t in seen:
                    seen[t] += t in again
            regressions = sorted(t for t, n in seen.items() if n == runs and counts.get(t, 0) <= 1)
            unscored = sorted(t for t, n in seen.items() if n == runs and counts.get(t, 0) > 1)
            if regressions:
                # Confirm against the fixed revision now, under the same machine
                # load: a title that also fails there more than once is flaky.
                now = {}
                with tempfile.TemporaryDirectory(prefix='wa-eval-refnow-') as tmp:
                    fixed = Path(tmp) / 'full'
                    copy_tree(Path(case['full_dir']), fixed)
                    if not (fixed / 'node_modules').exists():
                        (fixed / 'node_modules').symlink_to(Path(case['test_dir']) / 'node_modules')
                    for i in range(runs):
                        for t in run_cmd(fixed, case['preserve'], Path(out_stem + f'-score-refnow{i + 1}.log')).get('failure_titles', []):
                            now[t] = now.get(t, 0) + 1
                unscored += [t for t in regressions if now.get(t, 0) > 1]
                regressions = [t for t in regressions if now.get(t, 0) <= 1]
            if regressions:
                # A test that also fails on the fixed revision when its own file
                # runs alone is an environment failure; whether it shows up in
                # the whole suite depends on order, not on the candidate.
                alone = isolated_failures(case, out_stem)
                unscored += [t for t in regressions if t in alone]
                regressions = [t for t in regressions if t not in alone]
            preserve = {'ok': first.get('code') is not None and not regressions and first.get('passing', 0) > 0,
                        'passing': first.get('passing'), 'failing': first.get('failing'),
                        'new_failures': regressions[:10], 'flaky_unscored': unscored[:10]}
            # A command that ran no tests (for example a missing test path) is a
            # harness defect, not a verdict on the candidate. Fail closed, visibly.
            if not first.get('passing') and not first.get('failing'):
                preserve['error'] = 'the preservation command ran no tests'
        extra = []
        for i, cmd in enumerate(case.get('extra', [])):
            cmd = [str(project) if part == '{project}' else part for part in cmd]
            extra.append(run_cmd(project, cmd, Path(out_stem + f'-score-extra{i}.log')).get('code') == 0)
    correct = bool(target.get('code') == 0 and parity and all(extra) and (preserve is None or preserve['ok']))
    return {'applied': True, 'scorer': SCORER_REVISION, 'target_pass': target.get('code') == 0, 'target': target,
            'broader_passing': broader.get('passing'), 'broader_failing': broader.get('failing'),
            'new_failures': new_failures[:10], 'parity': parity, 'preserve': preserve, 'extra': extra,
            'correct': correct}


def rescore(cases, out, labels, rejudge=False):
    """Re-judge saved candidate diffs with the current scorer. Originals stay untouched."""
    for label in labels:
        for case in cases:
            for path in sorted((out / label).glob(case['id'] + '-r*.json')):
                if '.rescore' in path.name:
                    continue
                report = json.loads(path.read_text())
                stem = str(path)[:-5]
                patch = Path(stem + '.diff').read_text() if Path(stem + '.diff').exists() else ''
                # Judging is unchanged since TEST_REVISION: reuse a judgement made at that revision or later.
                judged = None
                # --rejudge: the fixture's commands were corrected, so a saved judgement no longer applies.
                for source in () if rejudge else (Path(stem + f'.rescore{TEST_REVISION}.json'), path):
                    saved = (json.loads(source.read_text()).get('score') or {}) if source.exists() else {}
                    if saved.get('scorer', 0) >= TEST_REVISION:
                        judged = saved
                        break
                if judged is None:
                    judged = score(case, preflight(case, out), patch, stem + '.rescore', reference_failures(case, out)) \
                        if patch.strip() else {'applied': False, 'scorer': SCORER_REVISION}
                correct = bool(report.get('scope') and judged.get('correct'))
                session = Path(stem + '.jsonl')
                verified = analyse(list(events_of(session.read_text().splitlines())), case['cmd'], case.get('broader'))[
                    'native_test_pass_after_edit'] if session.exists() else report.get('native_test_pass_after_edit')
                passed = bool(correct and verified and not report.get('timed_out') and not report.get('error'))
                Path(stem + f'.rescore{SCORER_REVISION}.json').write_text(json.dumps(
                    {'case': case['id'], 'label': label, 'original_passed': report.get('passed'),
                     'patch_correct': correct, 'native_verified': verified, 'passed': passed, 'score': judged},
                    indent=2) + '\n')
                print('rescore', label, path.name, 'PASS' if passed else 'fail', 'correct', correct, flush=True)


def clippy_answers():
    """Send one short prompt through the launcher and report whether CLIPPY answered it."""
    start = reply_log_offset()
    with tempfile.TemporaryDirectory(prefix='wa-eval-probe-') as scratch:
        subprocess.run(['node', str(Path(__file__).resolve().parent.parent / 'src/launch.mjs'), '-p', 'Reply with hello.'],
                       cwd=scratch, stdin=subprocess.DEVNULL, capture_output=True, timeout=400)
    return 'CLIPPY' in (backends_since(start) or {})


def check_claude():
    """Return the version of the `claude` the launcher will start; stop the batch if it cannot start or is not
    the version WA_EVAL_CLAUDE_VERSION pins.

    An npm upgrade that skipped its postinstall once left `claude` as a placeholder script (spawn EACCES).
    Every probe then failed before reaching the gateway, and the runner waited 26 hours for "CLIPPY".
    """
    try:
        out = subprocess.run(['claude', '--version'], capture_output=True, text=True, timeout=60)
        match = re.match(r'\s*(\d+\.\d+\.\d+)', out.stdout) if out.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        match = None
    pinned = os.environ.get('WA_EVAL_CLAUDE_VERSION')
    if not match:
        print('STOP: Claude Code does not start (claude --version failed); this is not a backend problem', flush=True)
        sys.exit(5)
    if pinned and match.group(1) != pinned:
        print('STOP: claude is', match.group(1), 'but WA_EVAL_CLAUDE_VERSION pins', pinned, flush=True)
        sys.exit(5)
    return match.group(1)


def wait_for_clippy(limit=26 * 3600):
    """Wait (probing every 15 minutes) until CLIPPY answers. Returns seconds waited or None."""
    begin = time.time()
    while time.time() - begin < limit:
        check_claude()
        if wait_ready() is not None and clippy_answers():
            return round(time.time() - begin)
        print('CLIPPY not answering; next probe in 15 minutes', time.strftime('%H:%M:%S'), flush=True)
        time.sleep(900)
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--label', required=True)
    parser.add_argument('--cases', nargs='*')
    parser.add_argument('--repeat', type=int, default=1)
    parser.add_argument('--pause', type=int, default=0, help='seconds to wait after each attempt (pacing)')
    parser.add_argument('--mode', choices=['print', 'bg', 'tty'], default='print')
    parser.add_argument('--budget', type=int, default=300)
    parser.add_argument('--max-turns', type=int, default=40)
    parser.add_argument('--gateway-log', type=Path)
    parser.add_argument('--resume-prompt', action='append', help='print mode: resume the session with this follow-up (repeatable; a case may also list resume_prompts)')
    parser.add_argument('--context-tokens', type=int, help='client context window, to force native compaction')
    parser.add_argument('--rescore', nargs='*', help='re-judge saved runs under these labels, then exit')
    parser.add_argument('--rejudge', action='store_true', help='with --rescore: judge again instead of reusing a saved judgement')
    parser.add_argument('--configured-test', action='store_true', help='set WA_TEST_COMMAND to the case command (configured, not default)')
    parser.add_argument('--require-clippy', action='store_true',
                        help='start each attempt only after CLIPPY answers a probe, and stop the batch when an attempt '
                             'gets any other backend, so sealed cases are not spent on the standard backend')
    args = parser.parse_args()
    if args.require_clippy and not os.environ.get('WA_EVAL_REPLY_LOG'):
        parser.error('--require-clippy needs WA_EVAL_REPLY_LOG to see which backend answered')
    global CONTEXT_TOKENS, CONFIGURED_TEST
    CONTEXT_TOKENS = args.context_tokens
    CONFIGURED_TEST = args.configured_test
    cases = json.loads(args.manifest.read_text())
    if args.cases:
        cases = [c for c in cases if c['id'] in args.cases]
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    if args.rescore is not None:
        rescore(cases, out, args.rescore or [args.label], args.rejudge)
        return
    runs = out / args.label
    runs.mkdir(exist_ok=True)
    check_claude()
    for case in cases:
        pre = preflight(case, out)
        reference = reference_failures(case, out)
        if not pre['valid']:
            print('skip invalid fixture', case['id'], flush=True)
            continue
        for k in range(1, args.repeat + 1):
            stem = str(runs / f"{case['id']}-r{k}")
            if Path(stem + '.json').exists():
                continue
            log_start = args.gateway_log.stat().st_size if args.gateway_log and args.gateway_log.exists() else 0
            replies_at = reply_log_offset()
            quota_wait = wait_for_quota()
            waited = wait_ready()
            if waited is None:
                Path(stem + '.json').write_text(json.dumps(dict(case=case['id'], label=args.label, repeat=k,
                    blocked='gateway not ready for 600 s', passed=False)) + '\n')
                print('blocked', case['id'], k, 'gateway not ready', flush=True)
                continue
            if args.require_clippy:
                clippy_wait = wait_for_clippy()
                if clippy_wait is None:
                    print('STOP: CLIPPY did not answer for 26 hours', flush=True)
                    sys.exit(3)
                waited += clippy_wait
                replies_at = reply_log_offset()
            # Checked after the waits: Claude Code can update itself during a long quota wait.
            claude_version = check_claude()
            # Copy the checkout only after the waits. The copies keep the fixture's old timestamps, and
            # macOS's daily cleaner deletes such files from $TMPDIR, so a checkout made before a long
            # quota wait can lose most of its files before the session starts.
            holder = Path(tempfile.mkdtemp(prefix='wa-eval-run-'))
            project = holder / case['id']
            copy_tree(Path(case['test_dir']), project)
            if not (project / 'node_modules').exists():
                (project / 'node_modules').symlink_to(Path(case['test_dir']) / 'node_modules')
            init_git(project)
            config = holder / 'claude'
            config.mkdir(mode=0o700)
            (config / '.claude.json').write_text(json.dumps(
                {'hasCompletedOnboarding': True, 'projects': {str(project): {'hasTrustDialogAccepted': True},
                                                              str(project.resolve()): {'hasTrustDialogAccepted': True}}}))
            print('running', args.label, case['id'], k, args.mode, 'waited', waited, 'quota wait', quota_wait, flush=True)
            run = launch(case, project, config, args.mode, args.budget, args.max_turns, stem, case.get('resume_prompts') or args.resume_prompt)
            events = run.pop('events')
            facts = analyse(events, case['cmd'], case.get('broader'))
            named = json.dumps([block.get('input') for event in events if isinstance(event.get('message'), dict)
                                for block in event['message'].get('content') or [] if isinstance(block, dict)
                                and block.get('type') == 'tool_use'])
            # Background sessions edit inside a native worktree under .claude/worktrees.
            worktrees = [Path(line[9:]) for line in subprocess.check_output(
                ['git', 'worktree', 'list', '--porcelain'], cwd=project, text=True).splitlines()
                if line.startswith('worktree ') and '/.claude/worktrees/' in line]
            source = worktrees[0] if len(worktrees) == 1 else project
            status = [line for line in subprocess.check_output(
                ['git', 'status', '--porcelain', '--untracked-files=all'], cwd=source, text=True).splitlines()
                if not line[3:].startswith('.claude/')]
            if source != project:
                status += [line for line in subprocess.check_output(
                    ['git', 'status', '--porcelain', '--untracked-files=all'], cwd=project, text=True).splitlines()
                    if not line[3:].startswith('.claude/')]
            paths = [line[3:] for line in status]
            # Tracked files deleted although no tool call named them: something outside the session
            # (the OS cleaner above) emptied the checkout. The attempt is then harness-invalid.
            vanished = [p for p in paths if (' D ' + p) in status and Path(p).name not in named]
            scope =bool(paths) and all(line.startswith(' M ') for line in status) and not any(EXCLUDED.match(p) for p in paths)
            patch = subprocess.check_output(['git', 'diff', '--binary', 'HEAD'], cwd=source, text=True)
            Path(stem + '.diff').write_text(patch)
            judged = score(case, pre, patch, stem, reference) if paths else {'applied': False, 'scorer': SCORER_REVISION}
            passed = bool(scope and judged.get('correct') and facts['native_test_pass_after_edit']
                          and not run['timed_out'] and not run['error'])
            report = dict(case=case['id'], group=case.get('group'), label=args.label, repeat=k, mode=args.mode,
                          claude_version=claude_version, changed=paths, scope=scope, **run, **facts, score=judged,
                          worktree=source != project, patch_correct=bool(scope and judged.get('correct')),
                          passed=passed, gateway=gateway_log_delta(args.gateway_log, log_start),
                          backends=backends_since(replies_at))
            if len(vanished) >= 5:
                report['harness_invalid'] = f'{len(vanished)} tracked files vanished from the checkout without any tool call naming them'
            Path(stem + '.json').write_text(json.dumps(report, indent=2) + '\n')
            if facts['target_denied']:
                print('STOP: Claude Code denied the exact target command in', case['id'], k, '(harness defect)', flush=True)
                sys.exit(4)
            if report.get('harness_invalid'):
                print('INVALID', case['id'], k, report['harness_invalid'], flush=True)
            print('result', case['id'], k, 'PASS' if passed else 'fail', run['seconds'], 's',
                  'edits', facts['edits_ok'], 'tests', facts['native_tests'], 'target', judged.get('target_pass'),
                  'parity', judged.get('parity'), 'preserve', (judged.get('preserve') or {}).get('ok'),
                  'err', run['error'], 'backends', report['backends'], flush=True)
            # Background sessions leave a transient Claude Code daemon tied to
            # this run's private config directory. Stop it before cleanup.
            subprocess.run(['pkill', '-f', str(holder)], capture_output=True)
            shutil.rmtree(holder, ignore_errors=True)
            backends = report['backends'] or {}
            if args.require_clippy and ('CLIPPY' not in backends or set(backends) - {'CLIPPY', 'unknown'}):
                print('STOP: attempt', case['id'], k, 'was not answered only by CLIPPY:', report['backends'], flush=True)
                sys.exit(3)
            time.sleep(args.pause)


if __name__ == '__main__':
    main()
