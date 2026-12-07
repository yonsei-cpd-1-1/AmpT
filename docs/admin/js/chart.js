// 작은 선 그래프 (SVG). 흘러오는 값 (힘 · 홀)과 한 번 민 기록 (FORCE)에 같이 쓴다.
//   const c = lineChart(svg, { span: 20, guides: [{ y: 150, label: '…' }], unit: 'N' });
//   c.push(초, 값)  ·  c.set([[x, y]…])  ·  c.clear()

import { s } from './ui.js';

const W = 340, H = 150, PAD = { l: 4, r: 4, t: 10, b: 18 };

export function lineChart(svg, opt = {}) {
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.classList.add('chart');
  let pts = [];
  let raf = 0;
  const span = opt.span ?? 20;                       // 흘러오는 값: 최근 몇 초를 보일지
  const color = opt.color ?? '#27D9C6';

  function draw() {
    raf = 0;
    svg.replaceChildren();
    const x1 = opt.span ? (pts.length ? pts[pts.length - 1][0] : span) : Math.max(1e-6, ...pts.map((p) => p[0]));
    const x0 = opt.span ? x1 - span : 0;
    const ys = pts.map((p) => p[1]).concat((opt.guides ?? []).map((g) => g.y), opt.include ?? [0]);
    let lo = Math.min(...ys), hi = Math.max(...ys);
    const minSpan = opt.minSpan ?? 1;
    if (hi - lo < minSpan) { const m = (hi + lo) / 2; lo = m - minSpan / 2; hi = m + minSpan / 2; }
    const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    const X = (x) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
    const Y = (y) => PAD.t + (1 - (y - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    if (lo < 0 && hi > 0) svg.append(s('path', { d: `M0 ${Y(0).toFixed(1)}H${W}`, stroke: '#2A3E41', 'vector-effect': 'non-scaling-stroke' }));
    for (const g of opt.guides ?? []) {
      svg.append(s('path', { d: `M0 ${Y(g.y).toFixed(1)}H${W}`, stroke: g.color ?? '#FFB547', 'stroke-dasharray': '3 5', opacity: .55, 'vector-effect': 'non-scaling-stroke' }));
    }
    const vis = pts.filter((p) => p[0] >= x0);
    if (vis.length > 1) {
      svg.append(s('path', { d: vis.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(''), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }));
    }
  }
  const dirty = () => { if (!raf) raf = requestAnimationFrame(draw); };
  draw();
  return {
    push(x, y) { pts.push([x, y]); if (pts.length > 600) pts = pts.slice(-400); dirty(); },
    set(list) { pts = list.slice(); dirty(); },
    clear() { pts = []; dirty(); },
    get points() { return pts; },
  };
}
