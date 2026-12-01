#!/usr/bin/env python3
"""Standard-benchmark charts: our runs next to published results.

Our numbers come from evals/bench-results.jsonl (SWE-bench Verified and
Terminal-Bench 2.1, one line per harbor job) and evals/bugsjs-results.jsonl
(pre-registration 13). Refresh both from the private run directories with
--refresh; only scores and run metadata are copied, never transcripts.
Published numbers are the rows of docs/PUBLISHED.md, with their source keys.

  python3 scripts/plot_bench.py --refresh   # copy results, then draw
  python3 scripts/plot_bench.py             # draw from the committed results
"""
import argparse
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EV = Path.home() / 'Library/Application Support/whatsapp-code-evals'
OUT = ROOT / 'docs' / 'img'
BENCH_RESULTS = ROOT / 'evals' / 'bench-results.jsonl'
BUGSJS_RESULTS = ROOT / 'evals' / 'bugsjs-results.jsonl'
SANS = "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif"

# Validated categorical slots 1-3 (dataviz reference palette), light and dark.
GROUPS = {
    'ours': ('This work: Claude Code via WhatsApp', '#2a78d6', '#3987e5'),
    'meta': ('Published: Meta models', '#eb6834', '#d95926'),
    'other': ('Published: other models', '#1baf7a', '#199e70'),
}
THEMES = {
    'light': dict(card='#fcfcfb', border='#e4e3df', title='#0b0b0b', sub='#52514e', label='#2b2a28',
                  grid='#d9d8d3', note='#77766f', whisker='#0b0b0b', mode=1),
    'dark': dict(card='#1a1a19', border='#33332f', title='#f0efec', sub='#c3c2b7', label='#e2e1da',
                 grid='#3b3b37', note='#9d9c93', whisker='#f0efec', mode=2),
}
ARMS = {'muse': 'Muse (before Dec 1 change)', 'muse-agent': 'Muse agent', 'llama': 'Meta AI (Llama)', 'clippy': 'Meta AI (CLIPPY)'}
# Meta turned Muse into an agent at about 12:11-12:15 EST on December 1 (HANDOFF): its
# runs after that are a different backend and are reported as their own arm.
MUSE_CHANGE = '2026-12-01T17:10:56'  # after MUSE's last ordinary session (build-pmars ended 17:10:55Z); regex-log, started 17:10:58Z, got the first sandbox answer

MIN_N = 5  # fewest attempts for an arm to get a bar

# (harness, model, % score, group, source key in docs/PUBLISHED.md)
PUBLISHED = {
    'swe': [
        ('mini-SWE-agent', 'Claude Opus 5', 97.0, 'other', 'S3'),
        ('mini-SWE-agent', 'Muse Spark 1.2', 86.6, 'meta', 'S3'),
        ('Claude Code', 'Claude Opus 4.8', 85.8, 'other', 'S3'),
        ('mini-SWE-agent', 'Muse Spark 1.1', 82.0, 'meta', 'S3'),
        ('mini-SWE-agent', 'Muse Spark', 74.4, 'meta', 'S3'),
        ('mini-SWE-agent', 'Llama 4 Maverick', 21.0, 'meta', 'S1'),
    ],
    'tb': [
        ('Claude Code', 'Fable 5 xhigh', 83.8, 'other', 'T6'),
        ('Codex', 'GPT-5.5 xhigh', 83.2, 'other', 'T6'),
        ('Muse Code', 'Muse Spark 1.2', 82.9, 'meta', 'S6'),
        ('Claude Code', 'Claude Opus 4.8 high', 78.9, 'other', 'T6'),
        ('mini-SWE-agent', 'Muse Spark 1.1', 76.2, 'meta', 'T6'),
        ('Gemini CLI', 'Gemini 3.1 Pro', 65.8, 'other', 'T6'),
    ],
    'bugsjs': [
        ('single turn, function given', 'o3-mini', 51.4, 'other', 'B5'),
        ('single turn, function given', 'Claude 3.7 Sonnet', 42.4, 'other', 'B5'),
        ('single turn, function given', 'DeepSeek-R1-distill-70B', 34.8, 'other', 'B5'),
        ('genetic programming', 'GenProgJS (no LLM)', 8.8, 'other', 'B3'),
    ],
}
TITLES = {
    'swe': ('SWE-bench Verified', '% of issues resolved · ours: {n} of 500 tasks, one attempt · published: all 500'),
    'tb': ('Terminal-Bench 2.1', '% of tasks passed · ours: {n} of the 76 non-security tasks, one attempt · published: 89 tasks × 5'),
    'bugsjs': ('BugsJS', '% of bugs fixed · ours: correct patch, whole repository, {n} fresh bugs · published: plausible patch'),
}


def refresh():
    keep = ('arm', 'bench', 'task', 'job', 'reward', 'exception', 'seconds', 'gateway_src', 'runner_revision',
            'claude_version', 'backends', 'started_at', 'finished_at')
    rows = [json.loads(line) for line in (EV / 'bench/jobs/results.jsonl').read_text().splitlines() if line.strip()]
    for r in rows:
        # Failed before Claude Code first called the model: harbor's agent-setup
        # timeout, or the apt install of the old setup exiting non-zero.
        r['setup_failed'] = r.get('exception') == 'AgentSetupTimeoutError' or (
            r.get('exception') == 'NonZeroAgentExitCodeError' and 'apt-get' in (r.get('exception_message') or ''))
    BENCH_RESULTS.write_text(''.join(json.dumps({k: r.get(k) for k in keep + ('setup_failed',) if k in r}) + '\n'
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


def ours(bench):
    """Per arm: (solved, attempted). A pre-registered rerun (job label) replaces the original attempt;
    a task whose agent setup failed never reached the model and is not an attempt."""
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
    final = {}
    for r in rows:
        if r['bench'] != bench:
            continue
        if r['arm'] == 'muse' and (r.get('started_at') or '') >= MUSE_CHANGE:
            r = {**r, 'arm': 'muse-agent'}
        key = (r['arm'], r['task'])
        rerun = not r['job'].endswith(f"-{bench}-{r['task']}")
        if key not in final or rerun:
            final[key] = r
    for (arm, _), r in final.items():
        if r.get('setup_failed'):
            continue
        solved, total = result.get(arm, (0, 0))
        result[arm] = (solved + (r.get('reward') == 1.0), total + 1)
    return result


def wilson(k, n, z=1.96):
    if not n:
        return 0, 0
    p = k / n
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return 100 * max(0, centre - half), 100 * min(1, centre + half)


def esc(s):
    return str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def chart(bench, t):
    measured = ours(bench)
    bars = [(f'{h} +', m, v, g, None) for h, m, v, g, _ in PUBLISHED[bench]]
    small = []
    for arm, (k, n) in measured.items():
        # A bar from a handful of tasks reads as a score it is not; list it in a note instead.
        if 0 < n < MIN_N:
            small.append(f'{ARMS[arm]} {k}/{n}')
        if n >= MIN_N:
            tag = ' (provisional)' if arm == 'clippy' else ''
            bars.append(('Claude Code via WhatsApp +', ARMS[arm] + tag, 100 * k / n, 'ours', (k, n)))
    bars.sort(key=lambda b: -b[2])
    width, height = 960, 640
    left, right, top, base = 64, 928, 170, 420
    slot = (right - left) / len(bars)
    bar_w = min(64, slot * 0.62)
    parts = []
    lx = 32
    for key in ('ours', 'meta', 'other'):
        name, light, dark = GROUPS[key]
        parts.append(f'<circle cx="{lx + 6}" cy="119" r="6" fill="{light if t["mode"] == 1 else dark}"/>')
        parts.append(f'<text x="{lx + 18}" y="124" font-size="14" fill="{t["label"]}">{esc(name)}</text>')
        lx += 40 + len(name) * 7.2
    for frac in (0, 0.25, 0.5, 0.75, 1):
        y = base - (base - top) * frac
        parts.append(f'<line x1="{left}" y1="{y:.1f}" x2="{right}" y2="{y:.1f}" stroke="{t["grid"]}" stroke-dasharray="2 4"/>')
        parts.append(f'<text x="{left - 10}" y="{y + 4:.1f}" text-anchor="end" font-size="12" fill="{t["note"]}">{int(frac * 100)}</text>')
    for i, (harness, model, value, group, counts) in enumerate(bars):
        x = left + slot * i + (slot - bar_w) / 2
        cx = x + bar_w / 2
        y = base - (base - top) * value / 100
        fill = GROUPS[group][t['mode']]
        r = min(4, base - y)
        parts.append(f'<path d="M{x:.1f},{base} V{y + r:.1f} Q{x:.1f},{y:.1f} {x + r:.1f},{y:.1f} H{x + bar_w - r:.1f} '
                     f'Q{x + bar_w:.1f},{y:.1f} {x + bar_w:.1f},{y + r:.1f} V{base} Z" fill="{fill}"/>')
        label_y = y - 8
        if counts:
            lo, hi = wilson(*counts)
            ylo, yhi = base - (base - top) * lo / 100, base - (base - top) * hi / 100
            parts.append(f'<line x1="{cx:.1f}" y1="{ylo:.1f}" x2="{cx:.1f}" y2="{yhi:.1f}" stroke="{t["whisker"]}" stroke-width="1.5"/>')
            for yy in (ylo, yhi):
                parts.append(f'<line x1="{cx - 5:.1f}" y1="{yy:.1f}" x2="{cx + 5:.1f}" y2="{yy:.1f}" stroke="{t["whisker"]}" stroke-width="1.5"/>')
            label_y = min(y, yhi) - 8
        text = f'{value:.0f}' if counts else f'{value:.1f}'
        weight = ' font-weight="600"' if counts else ''
        parts.append(f'<text x="{cx:.1f}" y="{label_y:.1f}" text-anchor="middle" font-size="15"{weight} fill="{t["label"]}">{text}</text>')
        sub = f'{counts[0]}/{counts[1]}' if counts else harness.rstrip(' +')
        lines = [model, sub] if counts else [model, harness.rstrip(' +')]
        if counts:
            lines = [model, 'Claude Code via WhatsApp', sub]
        spans = ''.join(f'<tspan x="0" dy="{0 if j == 0 else 15}"{"" if j == 0 else f" fill=\"{t["note"]}\""}>{esc(s)}</tspan>'
                        for j, s in enumerate(lines))
        parts.append(f'<text transform="translate({cx + 5:.1f},{base + 18}) rotate(-40)" text-anchor="end" font-size="13" '
                     f'fill="{t["label"]}"{weight}>{spans}</text>')
    n = max((c[1] for c in measured.values()), default=0)
    title, subtitle = TITLES[bench]
    note = (f'<text x="32" y="{height - 20}" font-size="12" fill="{t["note"]}">Not drawn, fewer than {MIN_N} tasks: '
            f'{esc(", ".join(small))}</text>') if small else ''
    desc = '; '.join(f'{m} ({h.rstrip(" +")}): {v:.1f}' for h, m, v, g, c in bars)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{esc(title)}">
<title>{esc(title)}</title>
<desc>{esc(desc)}</desc>
<rect x="0.5" y="0.5" width="{width - 1}" height="{height - 1}" rx="14" fill="{t['card']}" stroke="{t['border']}"/>
<text x="32" y="56" font-family="{SERIF}" font-size="30" fill="{t['title']}">{esc(title)}</text>
<text x="32" y="86" font-family="{SANS}" font-size="14" fill="{t['sub']}">{esc(subtitle.format(n=n))}</text>
<g font-family="{SANS}">
{chr(10).join(parts)}
{note}
</g>
</svg>
'''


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
