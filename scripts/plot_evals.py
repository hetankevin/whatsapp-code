#!/usr/bin/env python3
"""Draw the README's evaluation charts as light and dark SVGs.

The numbers are the end-to-end pass counts reported in docs/EVALUATION.md
(scorer revision 11); each row names its source there. Edit DATA below when
the report changes, then run: python3 scripts/plot_evals.py
"""
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'docs' / 'img'
FONT = "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"

# Meta AI's reasoning backend (CLIPPY) through the gateway.
BENCHMARKS = [
    # (label lines, passed, attempts)  -- source in docs/EVALUATION.md
    (['Small realistic', 'bug fixes'], 24, 24),          # matched backend comparison, middle tier
    (['Multi-module', 'tasks'], 16, 16),                 # wider work: Z5 8/8, Z7 4/4, Z12 4/4
    (['Sealed ESLint', 'feature commits'], 9, 9),        # pre-registration 9, Z12
    (['BugsJS', 'dev cases'], 7, 7),                     # dev regression pass, Z12
    (['Long-horizon', 'sessions'], 6, 6),                # chain-eight, chain-six, long-six on Z12
    (['Sealed BugsJS', 'bugs'], 32, 36),                 # four sealed groups, first contact (S, Z2, Z5, Z5)
    (['ESLint feature', 'commits, first set'], 5, 8),    # pre-registration 6, Z7
]

# CLIPPY against Meta AI's standard backend (LLAMA_PROD).
BACKENDS = [
    # (label, (clippy passed, attempts), (standard passed, attempts))
    ('Small realistic bug fixes (matched)', (24, 24), (13, 24)),
    ('BugsJS dev cases', (7, 7), (1, 138)),
    ('Held-out BugsJS bugs', (32, 36), (0, 21)),
]

THEMES = {
    'light': dict(surface='#fcfcfb', primary='#0b0b0b', secondary='#52514e', muted='#898781',
                  grid='#e1e0d9', axis='#c3c2b7', border='rgba(11,11,11,0.10)',
                  series=['#2a78d6', '#eb6834']),
    'dark': dict(surface='#1a1a19', primary='#f0efec', secondary='#c3c2b7', muted='#898781',
                 grid='#2c2c2a', axis='#383835', border='rgba(255,255,255,0.10)',
                 series=['#3987e5', '#d95926']),
}


def esc(text):
    return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def rate(passed, total):
    return int(100 * passed / total + 0.5)  # round half up: 5/8 -> 63%


def text(x, y, s, size, fill, anchor='start', weight=400):
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" font-weight="{weight}" fill="{fill}" '
            f'text-anchor="{anchor}">{esc(s)}</text>')


def column(x, base, top, width, fill, r=4):
    """A column with a 4px rounded data end and a square baseline."""
    if base - top < r:
        r = max(base - top, 0)
    return (f'<path d="M{x:.1f},{base:.1f} V{top + r:.1f} A{r},{r} 0 0 1 {x + r:.1f},{top:.1f} '
            f'H{x + width - r:.1f} A{r},{r} 0 0 1 {x + width:.1f},{top + r:.1f} V{base:.1f} Z" fill="{fill}"/>')


def bar(left, y, length, thickness, fill, r=4):
    """A horizontal bar with a rounded data end and a square baseline."""
    if length < r:
        r = max(length, 0)
    end = left + length
    return (f'<path d="M{left:.1f},{y:.1f} H{end - r:.1f} A{r},{r} 0 0 1 {end:.1f},{y + r:.1f} '
            f'V{y + thickness - r:.1f} A{r},{r} 0 0 1 {end - r:.1f},{y + thickness:.1f} H{left:.1f} Z" fill="{fill}"/>')


def frame(width, height, t, title, subtitle, body, desc):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{esc(title)}">
<title>{esc(title)}</title>
<desc>{esc(desc)}</desc>
<g font-family="{FONT}">
<rect x="0.5" y="0.5" width="{width - 1}" height="{height - 1}" rx="12" fill="{t['surface']}" stroke="{t['border']}"/>
{text(28, 44, title, 20, t['primary'], weight=600)}
{text(28, 68, subtitle, 13, t['secondary'])}
{body}
</g>
</svg>
'''


def benchmarks_chart(t):
    width, height = 900, 430
    left, right, top, base = 72, 876, 110, 330
    slot = (right - left) / len(BENCHMARKS)
    parts = []
    for pct in (0, 25, 50, 75, 100):
        y = base - (base - top) * pct / 100
        color = t['axis'] if pct == 0 else t['grid']
        parts.append(f'<line x1="{left}" y1="{y:.1f}" x2="{right}" y2="{y:.1f}" stroke="{color}" stroke-width="1"/>')
        parts.append(text(left - 10, y + 4, f'{pct}%', 11, t['muted'], 'end'))
    for i, (lines, passed, total) in enumerate(BENCHMARKS):
        cx = left + slot * (i + 0.5)
        y = base - (base - top) * passed / total
        parts.append(column(cx - 12, base, y, 24, t['series'][0]))
        parts.append(text(cx, y - 8, f'{rate(passed, total)}%', 13, t['primary'], 'middle', 600))
        for j, line in enumerate(lines):
            parts.append(text(cx, base + 22 + 16 * j, line, 12, t['secondary'], 'middle'))
        parts.append(text(cx, base + 22 + 16 * len(lines) + 2, f'{passed}/{total}', 11, t['muted'], 'middle'))
    desc = '; '.join(f"{' '.join(l)}: {p}/{n}" for l, p, n in BENCHMARKS)
    return frame(width, height, t, 'Pass rate by benchmark',
                 'Meta AI (CLIPPY backend) as the model in native Claude Code sessions. End-to-end passes, independent scorer.',
                 '\n'.join(parts), desc)


def backends_chart(t):
    width, height = 900, 372
    label_w, left, right = 260, 290, 790
    top, thick, gap, group_gap = 128, 18, 2, 26
    parts = []
    # Legend: always present for two series; text in ink, identity in the swatch.
    for k, name in enumerate(['CLIPPY (reasoning backend)', 'LLAMA_PROD (standard backend)']):
        x = 28 + k * 250
        parts.append(f'<rect x="{x}" y="88" width="12" height="12" rx="3" fill="{t["series"][k]}"/>')
        parts.append(text(x + 20, 98.5, name, 12, t['secondary']))
    y = top
    bottom = top + len(BACKENDS) * (2 * thick + gap + group_gap) - group_gap
    for pct in (0, 25, 50, 75, 100):
        x = left + (right - left) * pct / 100
        color = t['axis'] if pct == 0 else t['grid']
        parts.append(f'<line x1="{x:.1f}" y1="{top - 8}" x2="{x:.1f}" y2="{bottom + 6}" stroke="{color}" stroke-width="1"/>')
        parts.append(text(x, bottom + 22, f'{pct}%', 11, t['muted'], 'middle'))
    for label, *pairs in BACKENDS:
        parts.append(text(left - 16, y + thick + 5, label, 12, t['secondary'], 'end'))
        for k, (passed, total) in enumerate(pairs):
            by = y + k * (thick + gap)
            length = (right - left) * passed / total
            if length:
                parts.append(bar(left, by, length, thick, t['series'][k]))
            parts.append(f'<text x="{left + length + 8:.1f}" y="{by + 13:.1f}" font-size="12" fill="{t["primary"]}">'
                         f'<tspan font-weight="600">{rate(passed, total)}%</tspan>'
                         f'<tspan dx="6" fill="{t["muted"]}" font-size="11">{passed}/{total}</tspan></text>')
        y += 2 * thick + gap + group_gap
    parts.append(text(28, height - 20, 'Only the small-fixes rows are matched (same gateway, alternating runs). The BugsJS rows compare the standard backend on', 11, t['muted']))
    parts.append(text(28, height - 6, 'earlier gateway revisions with CLIPPY on later ones, and the held-out rows use different bug sets.', 11, t['muted']))
    desc = '; '.join(f'{l}: CLIPPY {c[0]}/{c[1]}, standard {s[0]}/{s[1]}' for l, c, s in BACKENDS)
    return frame(width, height, t, 'The backend decides',
                 'Same gateway and Claude Code; only the Meta AI backend differs. End-to-end pass rate.',
                 '\n'.join(parts), desc)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for mode, t in THEMES.items():
        (OUT / f'evals-benchmarks-{mode}.svg').write_text(benchmarks_chart(t))
        (OUT / f'evals-backends-{mode}.svg').write_text(backends_chart(t))
    print('wrote', ', '.join(sorted(p.name for p in OUT.glob('evals-*.svg'))))


if __name__ == '__main__':
    main()
