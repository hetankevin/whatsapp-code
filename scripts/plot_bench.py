#!/usr/bin/env python3
"""Standard-benchmark charts: our runs next to published results, one bar per
model, coloured and labelled by company, sorted by score.

Our numbers come from evals/bench-results.jsonl (SWE-bench Verified and
Terminal-Bench 2.1, one line per harbor job) and evals/bugsjs-results.jsonl
(pre-registration 13). Refresh both from the private run directories with
--refresh; only scores and run metadata are copied, never transcripts.
Published numbers are rows of docs/PUBLISHED.md, with their source keys.
Logos are in docs/img/logos (credits in its NOTICE.md).

  python3 scripts/plot_bench.py --refresh   # copy results, then draw
  python3 scripts/plot_bench.py             # draw from the committed results
"""
import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EV = Path.home() / 'Library/Application Support/whatsapp-code-evals'
OUT = ROOT / 'docs' / 'img'
LOGOS = OUT / 'logos'
BENCH_RESULTS = ROOT / 'evals' / 'bench-results.jsonl'
BUGSJS_RESULTS = ROOT / 'evals' / 'bugsjs-results.jsonl'
SANS = "Inter, system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif"

# Company: logo file in docs/img/logos, bar colour on light and on dark backgrounds.
# Logos drawn in currentColor (one-colour marks) take the text colour.
ORGS = {
    'anthropic': ('anthropic', '#c8775b', '#d98a6e'),
    'openai': ('openai', '#1d1d1b', '#e6e5e0'),
    'google': ('google-color', '#34a853', '#3fb96a'),
    'meta': ('meta-color', '#1877f2', '#4593f7'),
    'xai': ('xai', '#7c6fd8', '#958ae6'),
    'zai': ('zai', '#2f5fe0', '#5a82ee'),
    'deepseek': ('deepseek-color', '#4d6bfe', '#7189ff'),
    'moonshot': ('kimi-color', '#2240c4', '#5671e0'),
    'minimax': ('minimax-color', '#e2365b', '#ef5d7c'),
    'qwen': ('qwen-color', '#ff6d0a', '#ff8a3d'),
    'mistral': ('mistral-color', '#f2a20c', '#f7b733'),
    'nvidia': ('nvidia-color', '#76b900', '#86c91a'),
    'whatsapp': ('whatsapp', '#25d366', '#25d366'),
    None: (None, '#a3a29b', '#7d7c75'),
}
THEMES = {
    'light': dict(card='#ffffff', title='#111110', ink='#262624', note='#7a7972', grid='#d4d3cd', mode=1),
    'dark': dict(card='#151514', title='#f2f1ec', ink='#e4e3dc', note='#9a998f', grid='#3a3a36', mode=2),
}
# Shorter names for the chart labels (the legend says "Meta AI in WhatsApp, driving Claude Code").
# Chart labels stay short (long ones run off the left edge); the README and EVALUATION name the model
# (Muse identifies itself as Muse Wonder on both plans) and explain the arms.
SHORT = {'muse': 'Muse (before Dec 1)', 'muse-agent': 'Muse Wonder', 'muse-paid': 'Muse Wonder',
         'llama': 'Meta AI Llama', 'clippy': 'Meta AI CLIPPY'}
ARMS = {'muse': 'Muse, before Dec 1 change', 'muse-agent': 'Muse Wonder, free plan', 'muse-paid': 'Muse Wonder (paid)',
        'muse-paid-on': 'Muse Wonder (paid), reasoning on', 'muse-paid-off': 'Muse Wonder (paid), reasoning off',
        'muse-paid-on-confirm': 'Muse Wonder (paid), reasoning on, end confirmation', 'llama': 'Meta AI Llama', 'clippy': 'Meta AI CLIPPY'}
# Kevin subscribed to Muse on December 2 after its free weekly limit ran out (about 20:40Z); MUSE answered again
# from 21:08Z and names itself "Muse Wonder" (a self-report: its replies carry no model metadata). Runs from
# then on are their own arms.
PAID_START = '2026-12-02T21:08:00Z'
# Meta turned Muse into an agent at about 12:11-12:15 EST on December 1 (HANDOFF): its
# runs after that are a different backend and are reported as their own arm.
MUSE_CHANGE = '2026-12-01T17:10:56'  # after MUSE's last ordinary session (build-pmars ended 17:10:55Z); regex-log, started 17:10:58Z, got the first sandbox answer
MIN_N = 5  # fewest attempts for an arm to get a bar; smaller arms are reported in the text

# (model, detail shown in brackets, % score, company, source key in docs/PUBLISHED.md)
PUBLISHED = {
    'swe': [  # mini-SWE-agent unless the detail names another harness
        ('Claude Opus 5', '', 97.0, 'anthropic', 'S3'),
        ('GPT-5.6 Sol', '', 96.2, 'openai', 'S3'),
        ('Claude Fable 5', '', 95.0, 'anthropic', 'S3'),
        ('Muse Spark 1.2', '', 86.6, 'meta', 'S3'),
        ('Claude Opus 4.8', 'Claude Code', 85.8, 'anthropic', 'S3'),
        ('Muse Spark 1.1', '', 82.0, 'meta', 'S3'),
        ('Gemini 3.7 Flash', '', 80.8, 'google', 'S3'),
        ('Claude Opus 4.5', 'high', 76.8, 'anthropic', 'S1'),
        ('Gemini 3 Flash', 'high', 75.8, 'google', 'S1'),
        ('MiniMax M2.5', 'high', 75.8, 'minimax', 'S1'),
        ('Muse Spark', '', 74.4, 'meta', 'S3'),
        ('GLM-5', 'high', 72.8, 'zai', 'S1'),
        ('GPT-5.2 Codex', '', 72.8, 'openai', 'S1'),
        ('Kimi K2.5', 'high', 70.8, 'moonshot', 'S1'),
        ('DeepSeek V3.2', 'high', 70.0, 'deepseek', 'S1'),
        ('Devstral Small 2512', '', 56.4, 'mistral', 'S1'),
        ('Qwen3-Coder 480B', '', 55.4, 'qwen', 'S1'),
        ('gpt-oss-120b', '', 26.0, 'openai', 'S1'),
        ('Llama 4 Maverick', '', 21.0, 'meta', 'S1'),
        ('Llama 4 Scout', '', 9.1, 'meta', 'S1'),
    ],
    'tb': [  # official Terminal-Bench 2.1 submissions (T6), 89 tasks x 5, except Muse Spark 1.2 (Meta's chart, S6)
        # Vals.ai (V1): newer frontier models, one harness (Terminus 2) for all, pass@1; Kevin, December 15: "where are the
        # other more sota models". Muse Spark 1.2 appears twice: Terminus 2 here, Muse Code (Meta's chart) below.
        ('Claude Opus 5.5', 'Terminus 2, Vals', 87.64, 'anthropic', 'V1'),
        ('GPT-6 Astra', 'Terminus 2, Vals', 87.27, 'openai', 'V1'),
        ('Claude Fable 5.1', 'Terminus 2, Vals', 85.02, 'anthropic', 'V1'),
        ('Claude Sonnet 5.5', 'Terminus 2, Vals', 83.15, 'anthropic', 'V1'),
        ('Muse Spark 1.3 Max', 'Terminus 2, Vals', 79.03, 'meta', 'V1'),
        ('Muse Spark 1.2', 'Terminus 2, Vals', 69.66, 'meta', 'V1'),
        ('Claude Fable 5', 'xhigh, Claude Code', 83.8, 'anthropic', 'T6'),
        ('GPT-5.5', 'xhigh, Codex', 83.2, 'openai', 'T6'),
        ('Muse Spark 1.2', 'Muse Code', 82.9, 'meta', 'S6'),
        ('Grok 4.5', 'high, Cursor CLI', 79.3, 'xai', 'T6'),
        ('Claude Opus 4.8', 'high, Claude Code', 78.9, 'anthropic', 'T6'),
        ('GPT-5.6 Terra', 'max, Codex', 78.4, 'openai', 'T6'),
        ('GPT-5.6 Sol', 'max, Codex', 76.2, 'openai', 'T6'),
        ('Muse Spark 1.1', 'xhigh, mini-SWE-agent', 76.2, 'meta', 'T6'),
        ('GPT-5.6 Luna', 'max, Codex', 75.7, 'openai', 'T6'),
        ('Claude Sonnet 5', 'high, Claude Code', 74.6, 'anthropic', 'T6'),
        ('Gemini 3 Pro', 'high, Terminus 2', 73.9, 'google', 'T6'),
        ('Claude Opus 4.7', 'max, Claude Code', 68.9, 'anthropic', 'T6'),
        ('Gemini 3.1 Pro', 'high, Gemini CLI', 65.8, 'google', 'T6'),
        ('GLM-5.1', 'max, Claude Code', 58.7, 'zai', 'T6'),
    ],
    # December 15 (Kevin: "can we move to swe-bench pro and terminal-bench 4.1?").
    'tb41': [  # official Terminal-Bench 4.1 leaderboard (T1, September 2026), 66 tasks x 5; Artificial Analysis (T3), 66 x 3
        ('Claude Opus 5.5', 'max, Claude Code', 65.8, 'anthropic', 'T1'),
        ('Claude Fable 5.2', 'max, Claude Code', 65.8, 'anthropic', 'T1'),
        ('Gemini 4 Carbon', 'high, Antigravity CLI', 64.5, 'google', 'T1'),
        ('Claude Sonnet 5.5', 'max, Claude Code', 63.9, 'anthropic', 'T1'),
        ('GPT-6.2 Astra', 'max, Codex', 62.1, 'openai', 'T1'),
        ('Muse Wonder Full', 'Muse Code, Artificial Analysis', 59.6, 'meta', 'T3'),
        ('Muse Wonder', 'Muse Code', 47.0, 'meta', 'T1'),
        ('Muse Ember', 'Muse Code', 30.6, 'meta', 'T1'),
        ('Muse Spark 1.3', 'Muse Code', 14.8, 'meta', 'T1'),
    ],
    'swepro': [  # Scale's SWE-bench Pro public leaderboard (P1): public set, 731 tasks; * = mini-swe-agent, others SWE-agent
        ('Muse Spark 1.1', 'mini-swe-agent', 61.5, 'meta', 'P1'),
        ('GPT-5.4', 'xhigh, mini-swe-agent', 59.1, 'openai', 'P1'),
        ('Muse Spark', 'mini-swe-agent', 55.0, 'meta', 'P1'),
        ('Claude Opus 4.6', 'thinking, mini-swe-agent', 51.9, 'anthropic', 'P1'),
        ('Gemini 3.1 Pro', 'thinking, mini-swe-agent', 46.1, 'google', 'P1'),
        ('Claude Opus 4.5', 'SWE-agent', 45.9, 'anthropic', 'P1'),
        ('GPT-5.2 Codex', 'SWE-agent', 41.0, 'openai', 'P1'),
        ('Qwen3-Coder 480B', 'SWE-agent', 38.7, 'qwen', 'P1'),
        ('Kimi K2', 'SWE-agent', 27.7, 'moonshot', 'P1'),
        ('gpt-oss-120b', 'SWE-agent', 16.2, 'openai', 'P1'),
        ('Llama 4 Maverick', 'SWE-agent', 5.2, 'meta', 'P1'),
    ],
    'bugsjs': [  # single turn, the buggy function and failing test given, plausible patches (B5); GenProgJS (B3)
        ('o3-mini', 'single turn', 51.4, 'openai', 'B5'),
        ('Claude 3.7 Sonnet', 'single turn', 42.4, 'anthropic', 'B5'),
        ('DeepSeek-R1-distill-70B', 'single turn', 34.8, 'deepseek', 'B5'),
        ('GenProgJS', 'genetic programming', 8.8, None, 'B3'),
    ],
}
TITLES = {'swe': 'SWE-bench Verified: Score', 'tb': 'Terminal-Bench 2.1: Score', 'bugsjs': 'BugsJS: Score',
          'tb41': 'Terminal-Bench 4.1: Score', 'swepro': 'SWE-bench Pro (public): Score'}


def refresh():
    keep = ('arm', 'bench', 'task', 'job', 'reward', 'exception', 'seconds', 'gateway_src', 'runner_revision',
            'claude_version', 'backends', 'started_at', 'finished_at', 'caps', 'confirm_end')
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent / 'checks'))
    from upstream_fetch import fetched_upstream
    rows = [json.loads(line) for line in (EV / 'bench/jobs/results.jsonl').read_text().splitlines() if line.strip()]
    for r in rows:
        # Infrastructure, not the model, ended the attempt: the WhatsApp request timed out (the 504s
        # before z28), WhatsApp was disconnected, the transport's deadline passed, Meta could not generate a reply, or the
        # connection to the gateway dropped, or the gateway refused an image a tool returned (fixed
        # in z25). The attempt is void and the task is run again. A model that sent no valid call
        # after the repair is a failure.
        final = ''
        for path in (EV / 'bench/jobs' / r['job']).glob('*/agent/claude-code.txt'):
            for line in path.read_text(errors='replace').splitlines():
                if '"type":"result"' in line:
                    try:
                        o = json.loads(line)
                    except ValueError:
                        continue
                    if o.get('type') == 'result':
                        final = str(o.get('result') or '')
        # The model looked up its own task's upstream fix through the container's network (GitHub, PyPI):
        # not a solution, so a failure (December 4; SWE agents now run behind an allowlist).
        # Only while the agent's network was open: from SWE_ALLOWLIST on, SWE agents sit behind the allowlist and
        # an attempted lookup fails (the attempts seen since all failed, e.g. curl wrote nothing, pip hit the proxy).
        r['fetched_upstream'] = (r['bench'] != 'swe' or (r.get('started_at') or '') < SWE_ALLOWLIST) and fetched_upstream(r)
        # results files keep only the first 300 characters of an exception; docker's errors come at the end
        if r.get('exception'):
            for path in (EV / 'bench/jobs' / r['job']).glob('*/result.json'):
                try:
                    full = (json.loads(path.read_text()).get('exception_info') or {}).get('exception_message') or ''
                except ValueError:
                    continue
                r['exception_message'] = (r.get('exception_message') or '') + ' ' + full[-2000:]
        # The verifier itself cannot run on this host: Rosetta lacks pidfd_open (Terminal-Bench 4.1 workers call it), or
        # chroot dies ("Unable to open /proc/self/exe"). The task is excluded for every arm, like HOST_UNVERIFIABLE.
        out = ''
        for path in (EV / 'bench/jobs' / r['job']).glob('*/verifier/test-stdout.txt'):
            out += path.read_text(errors='replace')[-4000:]
        r['host_unverifiable'] = (('pidfd_open' in out and 'Function not implemented' in out) or 'rosetta error: Unable to open /proc/self/exe' in out
                                  or 'Cannot restrict persistent IPC' in out)   # distributed-dedup's sample sandbox
        r['gateway_error'] = (final == 'Prompt is too long' and (r.get('started_at') or '') < Z33_LIVE) or (
            # Muse's code-element replies, unread by the gateway from December 9 until z38 (every request "no content").
            final.startswith('API Error: 502 Meta AI returned no content') and r['arm'] == 'muse'
            and '2026-12-09T07:33' <= (r.get('started_at') or '') < Z38_LIVE) or bool(re.match(r'API Error: (\d+ (Meta AI response timed out|context deadline exceeded|'
                                           r'WhatsApp Meta AI could not generate a response|Unsupported content type: image|WhatsApp unavailable)'
                                           r'|Connection dropped)', final)) or (
            # Claude Code's own 5-minute stream-idle timeout fired while the gateway was still waiting for Meta AI
            # (December 16; CLAUDE_STREAM_IDLE_TIMEOUT_MS is now set to the API timeout).
            final.startswith('Request timed out. No data arrived'))
        # Failed before Claude Code first called the model: harbor's agent-setup
        # timeout, or the apt install of the old setup exiting non-zero.
        r['setup_failed'] = r.get('exception') == 'AgentSetupTimeoutError' or (
            r.get('exception') == 'NonZeroAgentExitCodeError' and 'apt-get' in (r.get('exception_message') or '')) or (
            # The environment failed before Claude Code ran (no transcript), e.g. the egress sidecar image
            # missing for linux/amd64 on December 4: the model was never called.
            bool(r.get('exception')) and not list((EV / 'bench/jobs' / r['job']).glob('*/agent/claude-code.txt'))) or (
            # Docker itself went away mid-task (the evals VM's daemon died, December 5 13:52).
            'Cannot connect to the Docker daemon' in (r.get('exception_message') or '')) or (
            # A container (agent or verifier) asked for more CPUs than the evals VM has, so it never started
            # (payments-pipeline-fix's verifier, December 16; run_bench now caps both).
            'range of CPUs is from' in (r.get('exception_message') or '')) or (
            # The agent process was cut off from outside (docker exec lost: exit 255, no final result), as when the
            # evals VM wedged on December 8 13:44. Claude Code's own failures exit 1 with a result line.
            r.get('exception') == 'NonZeroAgentExitCodeError' and 'exit 255' in (r.get('exception_message') or '')
            and not any('"type":"result"' in line for path in (EV / 'bench/jobs' / r['job']).glob('*/agent/claude-code.txt')
                        for line in open(path, errors='replace')))
    # a task the host cannot verify for one run cannot be verified for any (same container image and verifier)
    unverifiable = {(r['bench'], r['task']) for r in rows if r.get('host_unverifiable')}
    for r in rows:
        r['host_unverifiable'] = (r['bench'], r['task']) in unverifiable
    BENCH_RESULTS.write_text(''.join(json.dumps({k: r.get(k) for k in keep + ('setup_failed', 'gateway_error', 'fetched_upstream', 'host_unverifiable') if k in r}) + '\n'
                                     for r in rows))
    out = []
    for arm in ARMS:
        for path in sorted((EV / 'wa-eval.g8Qrqn/bugsjs' / f'BJS-{arm.upper()}').glob('*-r1.json')):
            r = json.loads(path.read_text())
            score = r.get('score') or {}
            out.append({'arm': arm, 'case': r['case'], 'patch_correct': r.get('patch_correct'), 'passed': r.get('passed'),
                        'plausible': bool(r.get('scope') and score.get('target_pass')), 'seconds': r.get('seconds'),
                        'timed_out': r.get('timed_out'), 'error': r.get('error'), 'claude_version': r.get('claude_version'),
                        'backends': r.get('backends'), 'blocked': r.get('blocked')})
    BUGSJS_RESULTS.write_text(''.join(json.dumps(r) + '\n' for r in out))
    print('refreshed', len(rows), 'benchmark jobs and', len(out), 'BugsJS attempts')



SWE_ALLOWLIST = '2026-12-04T11:13:00Z'   # SWE agents behind harbor's agent-phase allowlist from here (qmuse start)
# MUSE's SWE runs between the full-run start (December 3, 23:56 EST) and the allowlist (December 4, 06:13 EST) had an open network after MUSE had started looking up
# upstream fixes (40 of these 68 did). The chart leaves out the whole window, chosen by time rather than by outcome;
# EVALUATION.md also reports the conservative figure that counts the lookups as failures.
SWE_LEAK_WINDOW = ('2026-12-04T04:56:00Z', SWE_ALLOWLIST)

# Before z33 a compaction request whose transcript held large written files (Write contents, Edit strings) was
# refused with the gateway's own 413 ("Context is N characters"), which Claude Code reads as a size error it
# cannot fix: compaction failed ("media_unstrippable") and the session ended "Prompt is too long". Those runs
# are void (z32 raised the body limit but missed this cause); later ones count. Set when z33 goes live.
Z38_LIVE = '2026-12-15T01:53:32Z'   # deploy-z38.sh, 20:53:32 EST December 14
Z33_LIVE = '2026-12-02T18:23:02Z'  # deploy-z33.sh resumed the queues at 13:23:02 EST

# Attempts that say nothing about the model: they stay in the results file but are not scored.
CONTAMINATED = {'clippy-swe-django__django-13809'}  # Kevin's session wrote into the chat mid-task (HANDOFF, December 1)
# Tasks whose VERIFIER cannot run on this host: the x86 containers run under Rosetta on Apple Silicon, and their
# check runs the program under chroot, which dies there ("rosetta error: Unable to open /proc/self/exe"), so no
# agent can pass. MUSE's outputs were byte-identical to the targets (md5). The published results ran on x86 Linux.
# Excluded for every arm (audit, December 2).
HOST_UNVERIFIABLE = {'path-tracing', 'path-tracing-reverse',
                     # Terminal-Bench 4.1 (December 16): the verifier calls os.pidfd_open, which Rosetta does not implement,
                     # and the task image is amd64-only. cumulative-layout-shift, live-database-cutover and
                     # vf2-speedup-networkx failed exactly so (host_unverifiable below); these three share it and are
                     # left out up front (live-database-cutover had spent 4.4 h before its verifier failed).
                     'nextjs-performance', 'vba-userform-port', 'wal-recovery-ordering'}


def void(r):
    if r.get('setup_failed') or r.get('gateway_error') or r['job'] in CONTAMINATED or r['task'] in HOST_UNVERIFIABLE or r.get('host_unverifiable'):
        return True
    if r['arm'].startswith('muse') and r['bench'] == 'swe' and SWE_LEAK_WINDOW[0] <= (r.get('started_at') or '') < SWE_LEAK_WINDOW[1]:
        return True   # never reached the model, the gateway ended it, or another session interfered
    # A CLIPPY attempt that fell back to the standard backend (any LLAMA_PROD reply) is not a CLIPPY
    # result. Replies with no metadata ("unknown") do not count against it.
    return r['arm'] == 'clippy' and 'LLAMA_PROD' in (r.get('backends') or {})


def ours(bench):
    """Per arm: (solved, attempted), each task scored on its first valid attempt (see void())."""
    result = {}
    if bench == 'bugsjs':
        rows = [json.loads(l) for l in BUGSJS_RESULTS.read_text().splitlines()] if BUGSJS_RESULTS.exists() else []
        for r in rows:
            if r.get('blocked'):
                continue
            solved, total = result.get(r['arm'], (0, 0))
            result[r['arm']] = (solved + bool(r['patch_correct']), total + 1)
        return result
    rows = [json.loads(l) for l in BENCH_RESULTS.read_text().splitlines()] if BENCH_RESULTS.exists() else []
    # The bots remember earlier tasks in their chat (HANDOFF, December 2), so a rerun is not a clean
    # first attempt. Each task counts its first valid attempt; later attempts never replace it.
    first = {}
    for r in sorted(rows, key=lambda r: r.get('started_at') or ''):
        if r['bench'] != bench:
            continue
        if r['arm'] == 'muse' and (r.get('started_at') or '') >= MUSE_CHANGE:
            # Two arms (Kevin, December 2: "do one with reasoning on and one with reasoning off! report both
            # in the figures"), by what the gateway declared for the run: caps "none" is reasoning off; the
            # default capabilities (recorded as null, or not recorded before z28) include the reasoning one.
            plan = 'paid' if (r.get('started_at') or '') >= PAID_START else 'agent'
            # z37 A/B: runs with the end-of-task confirmation (port 8791) are an arm of their own.
            # Kevin, December 15: "merge the reasoning on/off runs since it seems like they do the same". One bar
            # per plan; the on/off (and end-check) splits stay in EVALUATION.md.
            r = {**r, 'arm': f'muse-{plan}'}
        if void(r):
            continue
        # Terminal-Bench trials 2-5 (labels rep2..rep5, December 7 on) feed the 5-trial mean, never a first attempt.
        if re.search(r'-rep[2-5][a-j]?$', r['job']):
            continue
        # Reruns of the SWE leak window (December 15 on, label clean*) are reported in EVALUATION.md, not as first attempts.
        if re.search(r'-clean\d*$', r['job']):
            continue
        first.setdefault((r['arm'], r['task']), r)
    for (arm, _), r in first.items():
        solved, total = result.get(arm, (0, 0))
        result[arm] = (solved + (r.get('reward') == 1.0 and not r.get('fetched_upstream')), total + 1)
    return result




def esc(s):
    return str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def symbols(orgs, t):
    """One <symbol> per company logo used in the chart."""
    out = []
    for org in orgs:
        name = ORGS[org][0]
        if not name:
            continue
        svg = (LOGOS / f'{name}.svg').read_text()
        box = re.search(r'viewBox="([^"]+)"', svg).group(1)
        inner = re.sub(r'<title>.*?</title>', '', svg[svg.index('>') + 1:svg.rindex('</svg>')])
        if org == 'whatsapp':
            inner = f'<g fill="#25d366">{inner}</g>'
        elif 'fill="currentColor"' in svg[:svg.index('>')]:
            inner = f'<g fill="{t["ink"]}" fill-rule="evenodd">{inner}</g>'
        out.append(f'<symbol id="logo-{org}" viewBox="{box}">{inner}</symbol>')
    return '<defs>' + ''.join(out) + '</defs>'


def chart(bench, t):
    bars = [dict(name=m, detail=d, value=v, org=o, ours=False) for m, d, v, o, _ in PUBLISHED[bench]]
    for arm, (k, n) in ours(bench).items():
        # Kevin, December 15: drop the pre-December-1 Muse bar and the free-plan Muse Wonder bar (both in EVALUATION.md).
        if n >= MIN_N and arm not in ('muse', 'muse-agent'):
            # Kevin, December 15: mark which runs used a paid plan. Muse's paid arm ran on Kevin's subscription;
            # everything else (Muse before December 2, CLIPPY, LLAMA) is consumer WhatsApp Meta AI at no cost.
            plan = 'paid' if arm == 'muse-paid' else 'free'
            bars.append(dict(name=SHORT[arm],
                             detail=f'via WhatsApp, {plan}, {k}/{n}', value=100 * k / n, org='whatsapp', ours=True))
    bars.sort(key=lambda b: (-b['value'], b['ours']))
    width, right = 1120, 1096
    top, base = 128, 392          # the 100% line and the baseline

    # Each label is one line (name, then the detail dimmed) at -45 degrees, so neighbours never share
    # a line. Widths are estimated for browser sans fonts (GitHub draws these SVGs with system fonts).
    def label_width(b):
        return len(b['name']) * 7.6 + (len(b['detail']) + 3) * 6.6 if b['detail'] else len(b['name']) * 7.6
    def reach(b):                 # the label's horizontal and vertical extent once rotated
        return 0.71 * label_width(b)
    left = 32
    for _ in range(3):            # every label, not only the first, must end inside the left edge
        slot = (right - left) / len(bars)
        left = max([32] + [reach(b) - slot * (i + 0.5) + 16 for i, b in enumerate(bars)])
    slot = (right - left) / len(bars)
    if slot < 46:                 # many bars: widen the chart rather than crowd the value labels
        right = left + 46 * len(bars)
        width = int(right + 24.999)
        slot = 46.0
    bar_w = min(46, slot * 0.7)
    height = int(base + 46 + max(reach(b) for b in bars) + 28)
    value_size = 14 if slot >= 58 else 12.5 if slot >= 46 else 11.5   # narrow slots: neighbours must not touch
    scale = (base - top) / 100
    parts = [symbols(dict.fromkeys(b['org'] for b in bars), t)]
    for frac in (0.25, 0.5, 0.75, 1):
        y = base - (base - top) * frac
        parts.append(f'<line x1="{left - 8:.0f}" y1="{y:.1f}" x2="{right}" y2="{y:.1f}" stroke="{t["grid"]}" stroke-dasharray="1.5 4" stroke-linecap="round"/>')
    for i, b in enumerate(bars):
        x = left + slot * i + (slot - bar_w) / 2
        cx = x + bar_w / 2
        y = base - scale * b['value']
        fill = ORGS[b['org']][t['mode']]
        if b['ours']:  # a pale column marks this work's bars
            parts.append(f'<rect x="{left + slot * i + 1:.1f}" y="{top - 34}" width="{slot - 2:.1f}" height="{base - top + 72}" rx="8" '
                         f'fill="#25d366" fill-opacity="{0.10 if t["mode"] == 1 else 0.14}"/>')
        r = min(3, base - y)
        if b['value'] > 0:
            parts.append(f'<path d="M{x:.1f},{base} V{y + r:.1f} Q{x:.1f},{y:.1f} {x + r:.1f},{y:.1f} H{x + bar_w - r:.1f} '
                         f'Q{x + bar_w:.1f},{y:.1f} {x + bar_w:.1f},{y + r:.1f} V{base} Z" fill="{fill}"/>')
        weight = ' font-weight="700"' if b['ours'] else ''
        parts.append(f'<text x="{cx:.1f}" y="{y - 9:.1f}" text-anchor="middle" font-size="{value_size}"{weight} fill="{t["ink"]}">{b["value"]:.1f}%</text>')
        if ORGS[b['org']][0]:
            parts.append(f'<use href="#logo-{b["org"]}" x="{cx - 11:.1f}" y="{base + 12}" width="22" height="22"/>')
        spans = [f'<tspan{weight}>{esc(b["name"])}</tspan>']
        if b['detail']:
            spans.append(f'<tspan font-size="12" fill="{t["note"]}">  {esc(b["detail"] if b["ours"] else "(" + b["detail"] + ")")}</tspan>')
        parts.append(f'<text transform="translate({cx + 5:.1f},{base + 46}) rotate(-45)" text-anchor="end" font-size="13.5" fill="{t["ink"]}">{"".join(spans)}</text>')
    parts.append(f'<line x1="{left - 8:.0f}" y1="{base}" x2="{right}" y2="{base}" stroke="{t["grid"]}"/>')
    legend = 'This work: Meta AI in WhatsApp, driving Claude Code'
    lw = len(legend) * 7.1
    parts.append(f'<use href="#logo-whatsapp" x="{right - lw - 30:.0f}" y="38" width="22" height="22"/>'
                 f'<text x="{right}" y="55" text-anchor="end" font-size="15" fill="{t["ink"]}">{esc(legend)}</text>'
                 if any(b['ours'] for b in bars) else '')
    title = TITLES[bench]
    desc = '; '.join(f'{b["name"]} ({b["detail"]}): {b["value"]:.1f}%' for b in bars)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{esc(title)}">
<title>{esc(title)}</title>
<desc>{esc(desc)}</desc>
<rect width="{width}" height="{height}" rx="16" fill="{t['card']}"/>
<text x="32" y="62" font-family="{SERIF}" font-size="34" fill="{t['title']}">{esc(title)}</text>
<g font-family="{SANS}">
{chr(10).join(parts)}
</g>
</svg>
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--refresh', action='store_true', help='copy scores from the private run directories first')
    parser.add_argument('--out', type=Path, default=OUT)
    args = parser.parse_args()
    if args.refresh:
        refresh()
    args.out.mkdir(parents=True, exist_ok=True)
    for bench in PUBLISHED:
        for mode, t in THEMES.items():
            (args.out / f'bench-{bench}-{mode}.svg').write_text(chart(bench, t))
        print(bench, {ARMS[a]: f'{k}/{n}' for a, (k, n) in ours(bench).items()})


if __name__ == '__main__':
    main()
