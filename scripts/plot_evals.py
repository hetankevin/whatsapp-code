#!/usr/bin/env python3
"""Draw the README's evaluation charts as light and dark SVGs.

The numbers are end-to-end pass counts from docs/EVALUATION.md (scorer
revision 11); each row names its source there. Edit the data below when the
report changes, then run: python3 scripts/plot_evals.py
"""
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'docs' / 'img'
SANS = "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif"

# Benchmark families, coloured like a legend of sources.
FAMILIES = {
    'bugsjs': ('BugsJS (published benchmark)', '#2f62e9'),
    'eslint': ('Upstream ESLint feature commits', '#7b5cf0'),
    'built': ('Tasks built for this evaluation', '#16b3a0'),
}

# Meta AI's reasoning backend (CLIPPY) through the gateway, sorted high to low.
BENCHMARKS = [
    # (label, family, passed, attempts)  -- source in docs/EVALUATION.md
    ('Small realistic bug fixes', 'built', 24, 24),     # matched backend comparison, middle tier
    ('Multi-module tasks', 'built', 16, 16),            # wider work: Z5 8/8, Z7 4/4, Z12 4/4
    ('Sealed ESLint features', 'eslint', 9, 9),         # pre-registration 9, Z12
    ('BugsJS dev cases', 'bugsjs', 7, 7),               # dev regression pass, Z12
    ('Long-horizon sessions', 'built', 6, 6),           # chain-eight, chain-six, long-six on Z12
    ('Sealed BugsJS bugs', 'bugsjs', 32, 36),           # four sealed groups, first contact (S, Z2, Z5, Z5)
    ('ESLint features, first set', 'eslint', 5, 8),     # pre-registration 6, Z7
]

# Score by benchmark for each backend (same gateway and Claude Code).
SERIES = [
    ('Small realistic bug fixes', '#2f62e9'),
    ('BugsJS dev cases', '#16b3a0'),
    ('Held-out BugsJS bugs', '#f29d12'),
]
BACKENDS = [
    # (group label, [(passed, attempts) per SERIES entry])
    ('Meta AI · CLIPPY', [(24, 24), (7, 7), (32, 36)]),
    ('Meta AI · LLAMA_PROD', [(13, 24), (1, 138), (0, 21)]),
]

THEMES = {
    'light': dict(card='#ffffff', border='#e6e6e6', title='#111111', sub='#8c8c8c',
                  label='#3a3a3a', grid='#d6d6d6', note='#9a9a9a'),
    'dark': dict(card='#161616', border='#2e2e2e', title='#f2f2f2', sub='#9a9a9a',
                 label='#d0d0d0', grid='#3a3a3a', note='#8a8a8a'),
}


def rate(passed, total):
    return int(100 * passed / total + 0.5)  # round half up: 5/8 -> 63


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def column(x, base, top, width, fill, r=3):
    """A wide column with slightly rounded top corners and a square base."""
    r = min(r, max(base - top, 0))
    return (f'<path d="M{x:.1f},{base:.1f} V{top + r:.1f} Q{x:.1f},{top:.1f} {x + r:.1f},{top:.1f} '
            f'H{x + width - r:.1f} Q{x + width:.1f},{top:.1f} {x + width:.1f},{top + r:.1f} V{base:.1f} Z" fill="{fill}"/>')


def card(width, height, t, title, subtitle, body, desc, accent=None):
    mark = f'<rect x="32" y="34" width="22" height="22" fill="{accent}"/>' if accent else ''
    tx = 66 if accent else 32
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{esc(title)}">
<title>{esc(title)}</title>
<desc>{esc(desc)}</desc>
<rect x="0.5" y="0.5" width="{width - 1}" height="{height - 1}" rx="14" fill="{t['card']}" stroke="{t['border']}"/>
{mark}
<text x="{tx}" y="55" font-family="{SERIF}" font-size="32" fill="{t['title']}">{esc(title)}</text>
<text x="32" y="88" font-family="{SANS}" font-size="15" fill="{t['sub']}">{esc(subtitle)}</text>
<g font-family="{SANS}">
{body}
</g>
</svg>
'''


def gridlines(left, right, top, base, t):
    out = []
    for frac in (0, 0.25, 0.5, 0.75, 1):
        y = base - (base - top) * frac
        out.append(f'<line x1="{left}" y1="{y:.1f}" x2="{right}" y2="{y:.1f}" stroke="{t["grid"]}" '
                   f'stroke-width="1" stroke-dasharray="2 4"/>')
    return out


def rotated_label(x, y, lines, t):
    """Category label set at 45 degrees under a bar, like the reference charts."""
    spans = []
    for i, line in enumerate(lines):
        fill = f' fill="{t["note"]}"' if i else ''
        spans.append(f'<tspan x="0" dy="{0 if i == 0 else 17}"{fill}>{esc(line)}</tspan>')
    return (f'<text transform="translate({x:.1f},{y:.1f}) rotate(-45)" text-anchor="end" '
            f'font-size="14" fill="{t["label"]}">{"".join(spans)}</text>')


def legend(items, x, y, t):
    out, cx = [], x
    for name, color in items:
        out.append(f'<circle cx="{cx + 6}" cy="{y - 5}" r="6" fill="{color}"/>')
        out.append(f'<text x="{cx + 18}" y="{y}" font-size="15" fill="{t["label"]}">{esc(name)}</text>')
        cx += 30 + len(name) * 7.6
    return out


def index_chart(t):
    width, height = 900, 610
    left, right, top, base = 130, 868, 150, 430
    slot = (right - left) / len(BENCHMARKS)
    bar_w = slot * 0.74
    parts = legend([FAMILIES[k] for k in FAMILIES], 32, 124, t)
    parts += gridlines(left, right, top, base, t)
    for i, (label, family, passed, total) in enumerate(BENCHMARKS):
        x = left + slot * i + (slot - bar_w) / 2
        value = rate(passed, total)
        y = base - (base - top) * value / 100
        parts.append(column(x, base, y, bar_w, FAMILIES[family][1]))
        if base - y > 40:  # value inside the bar, as in the reference index chart
            parts.append(f'<text x="{x + bar_w / 2:.1f}" y="{(y + base) / 2 + 7:.1f}" text-anchor="middle" '
                         f'font-size="20" font-weight="500" fill="#ffffff">{value}</text>')
        else:
            parts.append(f'<text x="{x + bar_w / 2:.1f}" y="{y - 8:.1f}" text-anchor="middle" '
                         f'font-size="18" fill="{t["label"]}">{value}</text>')
        parts.append(rotated_label(x + bar_w / 2 + 6, base + 22, [label, f'{passed}/{total} passed'], t))
    desc = '; '.join(f'{l}: {p}/{n}' for l, _, p, n in BENCHMARKS)
    return card(width, height, t, 'Coding Benchmark Results',
                'Claude Code with Meta AI (CLIPPY) via whatsapp-code · end-to-end pass rate (%) · Higher is better',
                '\n'.join(parts), desc, accent='#7b5cf0')


def grouped_chart(t):
    width, height = 900, 560
    left, right, top, base = 48, 868, 205, 450
    group_w = 330  # groups sit side by side in the middle, as in the reference
    bar_w, gap = 62, 4
    parts = legend(SERIES, 32, 132, t)
    parts += gridlines(left, right, top, base, t)
    for g, (name, values) in enumerate(BACKENDS):
        span = len(values) * bar_w + (len(values) - 1) * gap
        x0 = (left + right) / 2 - group_w * len(BACKENDS) / 2 + group_w * g + (group_w - span) / 2
        for k, (passed, total) in enumerate(values):
            x = x0 + k * (bar_w + gap)
            value = rate(passed, total)
            y = base - (base - top) * value / 100
            if value:
                parts.append(column(x, base, y, bar_w, SERIES[k][1]))
            # Values rotated above each bar, as in the reference grouped chart.
            parts.append(f'<text transform="translate({x + bar_w / 2 - 4:.1f},{y - 10:.1f}) rotate(-60)" '
                         f'font-size="17" fill="{t["label"]}">{value}</text>')
        parts.append(f'<text x="{x0 + span / 2:.1f}" y="{base + 30}" text-anchor="middle" font-size="15" '
                     f'fill="{t["label"]}">{esc(name)}</text>')
    parts.append(f'<text x="32" y="{height - 40}" font-size="12.5" fill="{t["note"]}">Only the small-fixes bars are a matched comparison (same gateway, alternating runs). The BugsJS bars compare</text>')
    parts.append(f'<text x="32" y="{height - 22}" font-size="12.5" fill="{t["note"]}">LLAMA_PROD on earlier gateway revisions with CLIPPY on later ones; the held-out bars use different bug sets.</text>')
    desc = '; '.join(f'{n}: ' + ', '.join(f'{s[0]} {p}/{q}' for s, (p, q) in zip(SERIES, v)) for n, v in BACKENDS)
    return card(width, height, t, 'Score by Benchmark',
                'Same gateway and Claude Code; only the Meta AI backend differs · pass rate (%) · Higher is better',
                '\n'.join(parts), desc)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for mode, t in THEMES.items():
        (OUT / f'evals-benchmarks-{mode}.svg').write_text(index_chart(t))
        (OUT / f'evals-backends-{mode}.svg').write_text(grouped_chart(t))
    print('wrote', ', '.join(sorted(p.name for p in OUT.glob('evals-*.svg'))))


if __name__ == '__main__':
    main()
