#!/usr/bin/env python3
# Chart check: python3 scripts/checks/svg_text_overlap.py docs/img/bench-*.svg (needs Google Chrome).
# Render each chart SVG inline in headless Chrome and report text that overlaps other text or the logos, or leaves the card.
import subprocess, sys, html, re
from pathlib import Path
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
JS = r'''
const svg = document.querySelector('svg'); const W = svg.viewBox.baseVal.width, H = svg.viewBox.baseVal.height;
const quad = el => { const b = el.getBBox(), m = el.getCTM(), s = svg.getCTM().inverse(); const k = s.multiply(m);
  return [[b.x,b.y],[b.x+b.width,b.y],[b.x+b.width,b.y+b.height],[b.x,b.y+b.height]].map(([x,y]) => [k.a*x+k.c*y+k.e, k.b*x+k.d*y+k.f]); };
const items = [...svg.querySelectorAll('text, use')].filter(el => !el.closest('defs')).map(el => ({el, name: (el.textContent || el.getAttribute('href')).slice(0, 40), q: quad(el)}));
const axes = q => q.map((p, i) => { const n = q[(i+1)%4]; const a = [-(n[1]-p[1]), n[0]-p[0]]; const l = Math.hypot(...a) || 1; return [a[0]/l, a[1]/l]; });
const proj = (q, a) => { const v = q.map(p => p[0]*a[0] + p[1]*a[1]); return [Math.min(...v), Math.max(...v)]; };
// separation: the largest gap along any edge normal (negative when the shapes overlap)
const sep = (A, B) => Math.max(...[...axes(A), ...axes(B)].map(a => { const [a0,a1] = proj(A,a), [b0,b1] = proj(B,a); return Math.max(a0,b0) - Math.min(a1,b1); }));
const out = [];
for (let i = 0; i < items.length; i++) {
  const it = items[i]; const xs = it.q.map(p => p[0]), ys = it.q.map(p => p[1]);
  if (Math.min(...xs) < 4 || Math.max(...xs) > W - 4 || Math.min(...ys) < 4 || Math.max(...ys) > H - 4) out.push('CLIPPED ' + it.name);
  for (let j = i + 1; j < items.length; j++) { const d = sep(it.q, items[j].q); if (d < 2) out.push((d < 0 ? 'OVERLAP ' : 'TOUCH ') + d.toFixed(1) + ' ' + it.name + ' <> ' + items[j].name); }
}
document.getElementById('out').textContent = out.length ? out.join('\n') : 'OK';
'''
for f in sys.argv[1:]:
    page = Path(f).resolve().with_suffix('.check.html')
    page.write_text(f'<!doctype html><body style="margin:0">{Path(f).read_text()}<pre id="out">pending</pre><script>{JS}</script></body>')
    dom = subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--virtual-time-budget=3000', '--dump-dom', page.as_uri()],
                         capture_output=True, text=True, timeout=90).stdout
    m = re.search(r'<pre id="out">(.*?)</pre>', dom, re.S)
    print('==', Path(f).name); print(html.unescape(m.group(1)) if m else 'no result')
    page.unlink()
