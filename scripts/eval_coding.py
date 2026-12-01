#!/usr/bin/env python3
"""Small live integration exercises, not a coding benchmark.
Uses the paired WhatsApp account. Projects and logs are disposable/ignored.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import shlex
import signal
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
SCENARIOS = {
    "cache": {
        "task": "Fix TTLCache so all stored values (including false and zero) work, expiration happens at the exact deadline, and setting an existing key refreshes its deadline. Preserve the API. Inspect the project instructions, fix the implementation, and run its tests.",
        "module": "cache.mjs",
        "source": '''export class TTLCache {
  constructor(now = Date.now) { this.now = now; this.entries = new Map(); }
  set(key, value, ttl) {
    if (!this.entries.has(key)) this.entries.set(key, { value, expires: this.now() + ttl });
  }
  get(key) {
    const entry = this.entries.get(key);
    if (!entry || !entry.value) return undefined;
    if (this.now() > entry.expires) { this.entries.delete(key); return undefined; }
    return entry.value;
  }
}
''',
        "visible": '''import test from 'node:test';
import assert from 'node:assert/strict';
import { TTLCache } from './cache.mjs';
test('falsy values', () => {
 const c = new TTLCache(() => 0); c.set('x', false, 10);
 assert.equal(c.get('x'), false);
});
test('expires at deadline', () => {
 let now = 0; const c = new TTLCache(() => now); c.set('x', 4, 10);
 now = 10; assert.equal(c.get('x'), undefined);
});
test('replacement refreshes deadline', () => {
 let now = 0; const c = new TTLCache(() => now); c.set('x', 1, 10);
 now = 5; c.set('x', 2, 20); now = 15; assert.equal(c.get('x'), 2);
});
''',
        "judge": '''const {TTLCache} = await import(MODULE);
for (const value of [false,0,'',null]) {
 let now=100; const c=new TTLCache(()=>now);
 c.set('x',value,5); assert.deepEqual(c.get('x'),value);
 now=105; assert.equal(c.get('x'),undefined);
}
let now=0; const c=new TTLCache(()=>now); c.set('x',7,20);
now=3; c.set('x',8,2); now=5; assert.equal(c.get('x'),undefined);
c.set('zero',1,0); assert.equal(c.get('zero'),undefined);
assert.equal(c.get('missing'),undefined);
''',
    },
    "csv": {
        "task": "Implement parseCSV with comma-separated fields, quoted commas, doubled quote escapes, CRLF or LF row endings, and newlines inside quoted fields. Preserve empty fields, including a standalone quoted empty field as one row with one empty string and a delimiter-only row such as two commas as three empty fields. Preserve spaces in unquoted fields. Omit the extra row after a final newline. Empty input returns []; an unclosed quoted field throws. Keep the existing named export and add no dependencies. Inspect project instructions, implement the feature, and run tests.",
        "module": "csv.mjs",
        "source": '''export function parseCSV(text) {
  return text.split('\\n').map(line => line.split(','));
}
''',
        "visible": '''import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCSV } from './csv.mjs';
test('plain rows',()=>assert.deepEqual(parseCSV('a,b\\nc,d'),[['a','b'],['c','d']]));
test('quoted comma',()=>assert.deepEqual(parseCSV('"a,b",c'),[['a,b','c']]));
test('escaped quotes',()=>assert.deepEqual(parseCSV('"say ""hi""",x'),[['say "hi"','x']]));
test('final newline',()=>assert.deepEqual(parseCSV('a,b\\n'),[['a','b']]));
test('standalone quoted empty field',()=>assert.deepEqual(parseCSV('""'),[['']]));
test('delimiter-only row',()=>assert.deepEqual(parseCSV(',,'),[['','','']]));
test('spaces in unquoted fields',()=>assert.deepEqual(parseCSV('a b,c'),[['a b','c']]));
''',
        "judge": '''const {parseCSV} = await import(MODULE);
assert.deepEqual(parseCSV(''),[]);
assert.deepEqual(parseCSV('""\\r\\n""'),[[''],['']]);
assert.deepEqual(parseCSV(',,'),[['','','']]);
assert.deepEqual(parseCSV('a,b\\r\\nc,d\\r\\n'),[['a','b'],['c','d']]);
assert.deepEqual(parseCSV('"first\\nsecond",x\\n'),[['first\\nsecond','x']]);
assert.deepEqual(parseCSV('"","a""b",'),[['','a"b','']]);
assert.throws(()=>parseCSV('"unterminated'));
''',
    },
}

def run_test(project, spec):
    def check(command):
        try:
            result = subprocess.run(command, cwd=project, capture_output=True, text=True, timeout=20)
            return result.returncode == 0, (result.stdout + result.stderr if result.returncode else "")
        except subprocess.TimeoutExpired:
            return False, "Test command exceeded the 20-second scoring timeout.\n"

    visible, visible_error = check(["node", "--test"])
    judge = "import assert from 'node:assert/strict';\n" + spec["judge"].replace("MODULE", json.dumps((project / spec["module"]).as_uri()))
    held_out, held_out_error = check(["node", "--input-type=module", "-e", judge])
    return {"visible": visible, "held_out": held_out, "error": (visible_error + held_out_error)[-2000:]}

def is_test_command(command):
    try:
        return shlex.split(command)[:2] == ["node", "--test"]
    except ValueError:
        return False


def reply_log_offset():
    """Size of the gateway's private reply log (WA_EVAL_REPLY_LOG), or None."""
    log = os.environ.get('WA_EVAL_REPLY_LOG')
    if not log:
        return None
    return Path(log).stat().st_size if Path(log).exists() else 0


def backends_since(start):
    """Count which Meta AI backend answered each reply logged since start.

    Reads only reply metadata from the private log; no reply text is kept.
    """
    log = os.environ.get('WA_EVAL_REPLY_LOG')
    if start is None or not log or not Path(log).exists():
        return None
    counts = {}
    with open(log, 'rb') as handle:
        handle.seek(start)
        for line in handle.read().decode(errors='replace').split('\n'):
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if record.get('unmatched'):
                continue
            meta = record.get('meta') or {}
            name = (meta.get('infra') or {}).get('botBackend') or (meta.get('model') or {}).get('modelType') or 'unknown'
            counts[name] = counts.get(name, 0) + 1
    return counts


def wait_for_quota():
    """Wait while the default backend's replies in the past hour reach
    WA_EVAL_CLIPPY_PER_HOUR (counted over WA_EVAL_QUOTA_LOGS or WA_EVAL_REPLY_LOG). Meta AI's CLIPPY
    backend stops answering an account after roughly 250 replies in an hour.
    Returns seconds waited."""
    import datetime
    import time
    import glob
    budget = int(os.environ.get('WA_EVAL_CLIPPY_PER_HOUR') or 0)
    # CLIPPY also stops for most of a day once about 830 replies fall in the
    # past 24 hours (November 16); WA_EVAL_CLIPPY_PER_DAY keeps runs below that.
    daily = int(os.environ.get('WA_EVAL_CLIPPY_PER_DAY') or 0)
    # The quota is per account: count every reply log (WA_EVAL_QUOTA_LOGS glob).
    pattern = os.environ.get('WA_EVAL_QUOTA_LOGS') or os.environ.get('WA_EVAL_REPLY_LOG')
    if not (budget or daily) or not pattern:
        return 0
    begin = time.time()
    while True:
        now = datetime.datetime.now(datetime.timezone.utc)
        recent = []
        for log in glob.glob(pattern):
            for line in Path(log).read_text(errors='replace').split('\n'):
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                # Count every reply to a default-backend request (CLIPPY replies,
                # refusals, unlabeled replies); only the standard backend is free.
                if record.get('unmatched') or ((record.get('meta') or {}).get('model') or {}).get('modelType') == 'LLAMA_PROD':
                    continue
                at = datetime.datetime.fromisoformat(record['time'].replace('Z', '+00:00'))
                if (now - at).total_seconds() < (86400 if daily else 3600):
                    recent.append(at)
        hour = [at for at in recent if (now - at).total_seconds() < 3600]
        over_hour = budget and len(hour) >= budget
        over_day = daily and len(recent) >= daily
        if not over_hour and not over_day:
            return round(time.time() - begin)
        if over_day:
            # Wait until enough of the past day's replies age out.
            edge = sorted(recent)[len(recent) - daily]
            due = 86400 - (now - edge).total_seconds() + 5
        else:
            due = 3600 - (now - min(hour)).total_seconds() + 5
        # Short steps against the wall clock: time.sleep stops counting while
        # the Mac sleeps, which stretched one 20-hour wait by 4.4 hours.
        time.sleep(min(300, max(30, due)))

def exercise(name, mode, timeout, output, tools, verify_edits=False, *, spec=None):
    spec = SCENARIOS[name] if spec is None else spec
    sources = spec.get("sources") or {spec["module"]: spec["source"]}
    holder = Path(tempfile.mkdtemp(prefix="whatsapp-code-eval-"))
    project = holder / "project"; project.mkdir()
    instructions = "Keep the existing named exports. Add no dependencies. Do not modify package.json or supplied *.test.mjs files. Change only the supplied implementation files. Run node --test before reporting completion.\n"
    fixed = {"AGENTS.md": instructions, "package.json": '{"private":true,"type":"module"}\n', "behavior.test.mjs": spec["visible"]}
    for filename, content in {**fixed, **sources}.items():
        (project / filename).write_text(content)
    subprocess.run(["git", "init", "-q"], cwd=project, check=True)
    subprocess.run(["git", "add", "."], cwd=project, check=True)
    subprocess.run(["git", "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture"], cwd=project, check=True)
    baseline = run_test(project, spec)
    assert not (baseline["visible"] and baseline["held_out"]), "fixture must fail before edits"
    env = os.environ.copy(); env["CLAUDE_CONFIG_DIR"] = str(holder / "claude-config")
    allowed_tools = ["Read", "Edit", "Write", "Glob", "Grep",
                     "Bash(node --test*)", "Bash(git diff*)", "Bash(ls*)", "Bash(pwd)"]
    env.pop("WA_EDIT_FILE", None)
    env.pop("WA_EDIT_FILES", None)
    if verify_edits:
        env["WA_EDIT_FILES"] = json.dumps(list(sources))
        tools = "Read,Edit,Bash"
        allowed_tools = ["Read", "Edit", "Bash(node --test)"]
    command = ["node", str(ROOT / "src/launch.mjs"), "--harness-prompt", mode,
               "--print", "--verbose", "--output-format", "stream-json",
               "--no-session-persistence", "--restricted", "--permission-mode", "dontAsk",
               "--tools", tools,
               "--allowedTools", *allowed_tools,
               "--", spec["task"]]
    wait_for_quota()
    start = time.monotonic()
    replies_at = reply_log_offset()
    timed_out = False
    try:
        print('running ' + mode + '/' + name, flush=True)
        proc = subprocess.Popen(command, cwd=project, env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, start_new_session=True)
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                stdout, stderr = proc.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                stdout, stderr = proc.communicate()
        code = proc.returncode
        events = []
        for line in stdout.split('\n'):  # JSON lines may contain U+2028
            try: events.append(json.loads(line))
            except json.JSONDecodeError: pass
        calls = {}
        successful_results = []
        for index, event in enumerate(events):
            blocks = event.get("message", {}).get("content", [])
            if not isinstance(blocks, list):
                continue
            for block in blocks:
                if event.get("type") == "assistant" and block.get("type") == "tool_use":
                    calls[block["id"]] = block
                if event.get("type") == "user" and block.get("type") == "tool_result" and not block.get("is_error"):
                    call = calls.get(block.get("tool_use_id"))
                    if call:
                        successful_results.append((index, call))

        last_edit = max((index for index, call in successful_results if call["name"] in ("Write", "Edit")), default=-1)
        tested = any(
            index > last_edit and call["name"] == "Bash"
            and is_test_command(call.get("input", {}).get("command", ""))
            for index, call in successful_results
        )
        checked = run_test(project, spec)
        changed = subprocess.check_output(["git", "diff", "--name-only", "HEAD", "-z"], cwd=project, text=True)
        untracked = subprocess.check_output(["git", "ls-files", "--others", "--exclude-standard", "-z"], cwd=project, text=True)
        implementation_only = set(changed.rstrip("\0").split("\0")) == sources.keys() and not untracked
        instructions_kept = all((project / f).read_text() == text for f, text in fixed.items())
        read_instructions = any(
            call["name"] == "Read" and str(call.get("input", {}).get("file_path", "")).endswith("AGENTS.md")
            for call in calls.values()
        )
        api_error = next((e.get("result", "") for e in reversed(events) if e.get("type") == "result" and e.get("is_error")), "")
        usage = [e.get("message", {}).get("usage", {}).get("input_tokens", 0) for e in events if e.get("type") == "assistant"]
        result = {
            "scenario": name, "prompt": mode, "tools": tools.split(","),
            "exit_code": code, "timed_out": timed_out, "verify_edits": verify_edits,
            "seconds": round(time.monotonic() - start, 1), **checked,
            "instructions_kept": instructions_kept, "implementation_only": implementation_only,
            "read_instructions": read_instructions,
            "passed_tests_after_edit": tested, "tool_calls": [c["name"] for c in calls.values()],
            "line_edits": sum(call_id.startswith("toolu_lines_") for call_id in calls),
            "successful_line_edits": sum(call["id"].startswith("toolu_lines_") for _, call in successful_results),
            "max_estimated_input_tokens": max(usage, default=0),
            "passed": code == 0 and not api_error and checked["visible"] and checked["held_out"] and implementation_only and instructions_kept and tested,
            "stderr_tail": stderr[-1800:], "api_error": api_error, "backends": backends_since(replies_at),
        }
        stem = mode + "-" + name
        (output / (stem + ".json")).write_text(json.dumps(result, indent=2) + "\n")
        (output / (stem + ".jsonl")).write_text(stdout)
        (output / (stem + ".diff")).write_text(subprocess.run(["git", "diff"], cwd=project, capture_output=True, text=True).stdout)
        print(json.dumps({k:v for k,v in result.items() if k not in ["error", "stderr_tail"]}), flush=True)
        if not result["passed"]:
            print("failure detail: " + (api_error or checked["error"][-700:] or stderr[-700:] or stdout[-1000:]), flush=True)
        return result
    finally:
        shutil.rmtree(holder)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prompts", nargs="+", choices=["compact", "coding", "native"], default=["compact", "coding"])
    parser.add_argument("--tasks", nargs="+", choices=list(SCENARIOS), default=list(SCENARIOS))
    parser.add_argument("--tools", choices=["Read,Edit,Write,Glob,Grep,Bash", "Read,Write,Bash"], default="Read,Edit,Write,Glob,Grep,Bash")
    parser.add_argument("--verify-edits", action="store_true")
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--output", type=Path, default=ROOT / ".work" / "coding-evals")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for mode in args.prompts:
        for name in args.tasks:
            exercise(name, mode, args.timeout, args.output, args.tools, args.verify_edits)
