#!/usr/bin/env python3
"""Run SWE-bench Verified or Terminal-Bench tasks through harbor with native
Claude Code inside each task container, talking to the whatsapp-code gateway.

One harbor job per task, one task at a time (the gateway serves one WhatsApp
chat). The gateway must already be running for the arm being measured (see
pre-registration 11 in HANDOFF.md): llama = Meta AI with WA_BOT_CAPS=none,
muse = the Muse bot, clippy = Meta AI with its default capability.

Results: one JSON line per task appended to <jobs>/results.jsonl, plus harbor's
own job directories. Nothing is uploaded; harbor telemetry is turned off.

  python3 scripts/run_bench.py --arm muse --bench swe --block 1
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from eval_coding import backends_since, reply_log_offset, wait_for_quota  # noqa: E402

EV = Path.home() / 'Library/Application Support/whatsapp-code-evals'
BENCH = EV / 'bench'
HARBOR = EV / 'bench-venv/bin/harbor'
TOKEN_FILE = Path.home() / 'Library/Application Support/whatsapp-code/gateway-token'
CLAUDE_VERSION = '2.1.328'
BOTS = {'llama': '867051314767696@bot', 'clippy': '867051314767696@bot', 'muse': '1807055946647697@bot'}
TASK_DIRS = {'swe': BENCH / 'tasks/swe-bench-verified', 'tb': BENCH / 'tasks/terminal-bench-2-1',
             # December 15 (Kevin: "can we move to swe-bench pro and terminal-bench 4.1?")
             'swepro': BENCH / 'tasks/swe-bench-pro', 'tb41': BENCH / 'tasks/terminal-bench-4-1'}
SELECTION_KEYS = {'swe': 'swe_bench_verified', 'tb': 'terminal_bench_2_1', 'swepro': 'swe_bench_pro', 'tb41': 'terminal_bench_4_1'}
# The environment src/launch.mjs gives Claude Code, minus what harbor sets itself
# (base URL, token, model aliases, nonessential traffic).
AGENT_ENV = {
    'CLAUDE_CODE_MAX_CONTEXT_TOKENS': '50000',
    'CLAUDE_CODE_MAX_OUTPUT_TOKENS': '2048',
    'MAX_THINKING_TOKENS': '0',
    'CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING': '1',
    # Z26: Muse's agent can work for minutes before answering; the gateway holds
    # its request open while the agent reports it is working.
    # z39 (December 16): the benchmark gateway holds a working Muse request up to 25 min (WA_MUSE_MAX_WAIT_MS), so
    # Claude Code waits 30 min. It also ends a request after 5 min without stream data unless told otherwise (the
    # gateway's pings do not count; two TB 4.1 runs ended so while Muse was still answering).
    'API_TIMEOUT_MS': '1800000',
    'CLAUDE_STREAM_IDLE_TIMEOUT_MS': '1800000',
    'CLAUDE_CODE_MAX_RETRIES': '0',
    'CLAUDE_CODE_GATEWAY_HINT_HEADERS': '1',
    'DISABLE_AUTOUPDATER': '1',
    # The system ripgrep harbor_whatsapp_agent.py installs, not the bundled one
    # (which finds nothing in emulated x86-64 containers).
    'USE_BUILTIN_RIPGREP': '0',
}


LOCKS = BENCH / 'locks'


def docker_turn():
    """Hold a busy marker while a task runs. Parallel queues share one Docker VM, and
    prune-bench.sh (between blocks) raises its pruning marker first, then waits for the busy
    markers to clear. Each side writes its marker before reading the other's, so a prune never
    overlaps a task that is starting."""
    LOCKS.mkdir(parents=True, exist_ok=True)
    busy = LOCKS / f'busy-{os.getpid()}'
    while True:
        busy.touch()
        if not (LOCKS / 'pruning.d').exists():
            return busy
        busy.unlink(missing_ok=True)
        time.sleep(20)


def standard_until(health):
    """When the gateway's standard-backend fallback ends (epoch seconds; 0 when it is on CLIPPY).
    /health reports it as an ISO time."""
    value = health.get('standardUntil')
    if not value:
        return 0
    from datetime import datetime
    return datetime.fromisoformat(str(value).replace('Z', '+00:00')).timestamp()


def gateway_health(token, port):
    request = urllib.request.Request(f'http://127.0.0.1:{port}/health', headers={'x-api-key': token})
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)


def tasks_for(args):
    selection = json.loads((BENCH / 'selection.json').read_text())[SELECTION_KEYS[args.bench]]['tasks']
    if args.tasks:
        unknown = [t for t in args.tasks if t not in selection]
        if unknown:
            sys.exit(f'not in the pre-registered selection: {unknown}')
        return args.tasks
    start = (args.block - 1) * 10
    return selection[start:start + 10]


def hard_limit(args, task):
    """Seconds after which run_bench stops waiting for harbor: the task's agent and verifier timeouts,
    its build timeout, and 30 minutes for setup and teardown."""
    import tomllib
    try:
        config = tomllib.loads((TASK_DIRS[args.bench] / task / 'task.toml').read_text())
        parts = [config.get('agent', {}).get('timeout_sec'), config.get('verifier', {}).get('timeout_sec'),
                 (config.get('environment') or {}).get('build_timeout_sec')]
        return sum(float(x or 900) for x in parts) + 1800
    except (OSError, ValueError):
        return 4 * 3600


def remove_trial_containers(job_dir):
    """Remove the containers of this job's trial only (harbor names them after the trial directory)."""
    for trial in job_dir.glob('*/'):
        prefix = trial.name.lower()
        names = subprocess.run(['docker', 'ps', '-a', '--format', '{{.Names}}'], capture_output=True, text=True).stdout.split()
        for name in names:
            if name.startswith(prefix):
                subprocess.run(['docker', 'rm', '-f', name], capture_output=True)


SIDECAR = 'harbor-prebuilt:harbor-docker-egress-control-sidecar--e9f39ce1643ee690'   # this harbor version's name


def ensure_egress_sidecar():
    """SWE tasks run their agent behind harbor's egress sidecar, as linux/amd64. Harbor builds that image for the
    Docker server's own platform (arm64 here), so keep a build with both platforms under harbor's name."""
    ok = subprocess.run(['docker', 'image', 'inspect', '--platform', 'linux/amd64', SIDECAR], capture_output=True).returncode == 0
    if ok:
        return
    context = next((EV / 'bench-venv/lib').glob('python3.*/site-packages/harbor/environments/docker/harbor-docker-egress-control-sidecar'))
    subprocess.run(['docker', 'buildx', 'build', '--platform', 'linux/amd64,linux/arm64', '-t', SIDECAR, '--load', str(context)],
                   capture_output=True, check=True)
    print('rebuilt the egress sidecar for linux/amd64 and linux/arm64', flush=True)


VM_CPUS = 6   # colima profile evals


def task_cpus(args, task):
    import tomllib
    try:
        spec = tomllib.loads((TASK_DIRS[args.bench] / task / 'task.toml').read_text())
        # the verifier can run in its own container with its own request (payments-pipeline-fix: agent 4, verifier 8)
        verifier = ((spec.get('verifier') or {}).get('environment') or {})
        return max(float((spec.get('environment') or {}).get('cpus') or 1), float(verifier.get('cpus') or 1))
    except (OSError, ValueError):
        return None


def harbor_command(args, task, job_name):
    command = [str(HARBOR), 'run', '-p', str(TASK_DIRS[args.bench] / task), '--env', 'docker',
               # Claude Code with the launcher's flags (scripts/harbor_whatsapp_agent.py).
               '-a', 'harbor_whatsapp_agent:WhatsAppClaudeCode', '-m', 'anthropic/meta-ai-whatsapp',
               '--base-url', f'http://host.docker.internal:{args.port}',
               '--ak', f'version={CLAUDE_VERSION}', '--ak', 'permission_mode=dontAsk',
               '--ak', 'allowed_tools=Glob,Grep,Read,Edit,Write,Bash', '--ak', 'disable_web_search=true',
               '-o', str(args.jobs), '--job-name', job_name, '-n', '1', '-y', '--delete',
               # Agent setup apt-installs nodejs and npm in every container, which
               # took 85-360 s on December 1 and then hit harbor's 360 s limit on
               # 5 tasks in a row. Setup ends before the model is first called.
               '--agent-setup-timeout-multiplier', '3']
    for name, value in AGENT_ENV.items():
        command += ['--ae', f'{name}={value}']
    # Terminal-Bench 2.1 runs with its own time limits (10 minutes to 3.3 hours),
    # as its leaderboard requires.
    # Tasks that ask for more CPUs than the evals VM has (Terminal-Bench 4.1: 8 and 16; the VM has 6) would not start:
    # cap them at the VM's CPUs (slower, but they run); run_bench records the cap.
    wanted = task_cpus(args, task)
    if wanted and wanted > VM_CPUS:
        command += ['--override-cpus', str(VM_CPUS)]
    return command


def read_result(job_dir):
    trials = [p for p in job_dir.glob('*/result.json')]
    if not trials:
        return None
    data = json.loads(trials[0].read_text())
    verifier = data.get('verifier_result') or {}
    rewards = verifier.get('rewards') or {}
    exception = data.get('exception_info') or {}
    started, finished = data.get('started_at'), data.get('finished_at')
    return {'reward': rewards.get('reward'), 'exception': exception.get('exception_type'),
            'exception_message': (exception.get('exception_message') or '')[:300],
            'started_at': started, 'finished_at': finished}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--arm', choices=sorted(BOTS), required=True)
    parser.add_argument('--bench', choices=sorted(TASK_DIRS), required=True)
    parser.add_argument('--block', type=int, default=1, help='block of 10 tasks in selection order')
    parser.add_argument('--tasks', nargs='*', help='explicit tasks (must be in the selection)')
    parser.add_argument('--label', default='', help='suffix for job names, e.g. a rerun tag')
    parser.add_argument('--jobs', type=Path, default=BENCH / 'jobs')
    parser.add_argument('--port', type=int, default=8787,
                        help='gateway port (multi-bot gateway: LLAMA 8787, MUSE 8788, CLIPPY 8789)')
    parser.add_argument('--reply-log', type=Path, required=True,
                        help='the gateway reply log (WA_REPLY_LOG), to record which backend answered')
    args = parser.parse_args()
    token = TOKEN_FILE.read_text().strip()
    runner_revision = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=Path(__file__).resolve().parent,
                                     capture_output=True, text=True).stdout.strip()
    env = {**os.environ, 'HARBOR_TELEMETRY': '0', 'DOCKER_HOST': f'unix://{Path.home()}/.colima/evals/docker.sock',
           'PYTHONPATH': str(Path(__file__).resolve().parent),
           'ANTHROPIC_AUTH_TOKEN': token, **AGENT_ENV}
    env.pop('ANTHROPIC_API_KEY', None)
    if args.bench in ('swe', 'swepro'):
        env['DOCKER_DEFAULT_PLATFORM'] = 'linux/amd64'  # SWE-bench (and Pro) images exist for x86_64 only
    # harbor_whatsapp_agent.py uploads the Claude Code release binary and ripgrep
    # instead of apt-installing nodejs and npm in every container.
    env['WA_LOCAL_SETUP'] = '1'
    # The reply-log helpers and the CLIPPY quota guard read these variables.
    os.environ['WA_EVAL_REPLY_LOG'] = str(args.reply_log)
    if args.arm == 'clippy':
        os.environ.setdefault('WA_EVAL_CLIPPY_PER_HOUR', '150')
        os.environ.setdefault('WA_EVAL_CLIPPY_PER_DAY', '700')
        os.environ.setdefault('WA_EVAL_QUOTA_LOGS', str(EV / 'wa-eval.g8Qrqn/replies-*-private.jsonl'))
    args.jobs.mkdir(parents=True, exist_ok=True)
    for task in tasks_for(args):
        job_name = f'{args.arm}-{args.bench}-{task}{"-" + args.label if args.label else ""}'
        job_dir = args.jobs / job_name
        if read_result(job_dir):
            print('done already', job_name, flush=True)
            continue
        quota_wait = wait_for_quota() if args.arm == 'clippy' else 0
        health = gateway_health(token, args.port)
        # CLIPPY: while the gateway answers from the standard backend (CLIPPY silent, usually its
        # quota), a task would run on LLAMA_PROD and not count; wait for CLIPPY instead.
        while args.arm == 'clippy' and standard_until(health) > time.time():
            until = time.strftime('%H:%M', time.localtime(standard_until(health)))
            print(f'waiting for CLIPPY (gateway on the standard backend until {until})', flush=True)
            time.sleep(max(60, min(900, standard_until(health) - time.time() + 30)))
            health = gateway_health(token, args.port)
        # A WhatsApp reconnect takes seconds to minutes: wait for it (up to 30 minutes) instead of
        # stopping the queue (MUSE's SWE queue stopped on one, December 2).
        for _ in range(60):
            if health.get('ready') or health.get('bot') != BOTS[args.arm]:
                break
            print(f'waiting for the gateway ({health.get("status")})', flush=True)
            time.sleep(30)
            health = gateway_health(token, args.port)
        if not health.get('ready') or health.get('bot') != BOTS[args.arm]:
            sys.exit(f'gateway is not ready for {args.arm}: {health}')
        # LLAMA is the Meta AI bot with no capabilities declared; CLIPPY needs the default ones.
        if 'caps' in health and args.arm != 'muse' and (health['caps'] == 'none') != (args.arm == 'llama'):
            sys.exit(f'gateway capabilities do not match {args.arm}: {health}')
        # The gateway runs the copy in runtime/src (reload-gateway.sh copies it there);
        # hash it the way reload-gateway.sh prints it on its "ready" line.
        gateway_src = subprocess.run('shasum src/*.mjs | shasum', shell=True, cwd=EV / 'runtime',
                                     capture_output=True, text=True).stdout[:12]
        offset = reply_log_offset()
        begin = time.time()
        print('running', job_name, 'quota wait', quota_wait, flush=True)
        if args.bench in ('swe', 'swepro'):
            ensure_egress_sidecar()
        images_before = set(subprocess.run(['docker', 'images', '-q', '--no-trunc'], capture_output=True, text=True).stdout.split())
        busy = docker_turn()
        begin = time.time()  # after any wait for a prune between blocks
        timed_out = False
        try:
            subprocess.run(harbor_command(args, task, job_name), env=env, cwd=BENCH,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=hard_limit(args, task))
        except subprocess.TimeoutExpired:
            # harbor hit its own verifier timeout but did not return for hours (LLAMA query-optimize,
            # December 2: 1800 s timeout, harbor came back 6.1 h later); kill it and its trial's containers.
            timed_out = True
            remove_trial_containers(job_dir)
        finally:
            busy.unlink(missing_ok=True)
            # Each task runs once: drop the images this run added (its pulled and built images), so they do not pile up
            # in the VM (December 15). Docker refuses images a running container uses; harbor's own images are kept.
            keep = set(subprocess.run(['docker', 'images', '-q', '--no-trunc', 'harbor-prebuilt'], capture_output=True, text=True).stdout.split())
            for image in set(subprocess.run(['docker', 'images', '-q', '--no-trunc'], capture_output=True, text=True).stdout.split()) - images_before - keep:
                subprocess.run(['docker', 'rmi', image], capture_output=True)
        outcome = read_result(job_dir) or {'reward': None, 'exception': 'HarnessHardTimeout' if timed_out else 'NoResult'}
        record = {'arm': args.arm, 'bench': args.bench, 'task': task, 'job': job_name,
                  'seconds': round(time.time() - begin, 1), 'gateway_src': gateway_src,
                  'runner_revision': runner_revision, 'gateway_port': args.port,
                  'claude_version': CLAUDE_VERSION, 'bot': health.get('bot'), 'caps': health.get('caps'),
                  'confirm_end': bool(health.get('confirmEnd')),
                  'cpus_capped': (task_cpus(args, task) or 0) > VM_CPUS,
                  'backends': backends_since(offset), **outcome}
        with open(args.jobs / 'results.jsonl', 'a') as out:
            out.write(json.dumps(record) + '\n')
        print('result', job_name, 'reward', outcome.get('reward'), 'exception', outcome.get('exception'),
              f'{record["seconds"]} s', 'backends', record['backends'], flush=True)


if __name__ == '__main__':
    main()
