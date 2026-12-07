// 기계를 위에서 본 그림 (앞 = 아래). 부품을 누르면 고른다. 값이 오면 요람 · 푸셔 · 클램프 · 회전이 따라 움직인다.
// 칸 번호: 깨는 자리 = k0 (왼쪽 끝), 벨트는 뒷줄에서 오른쪽 → 왼쪽 (k6 → k7 → k0), 앞줄에서 왼쪽 → 오른쪽 (k0 → k1 → … → k4).

import { s } from './ui.js';
import { RAIL } from './config.gen.js';

// 벨트 길: 둥근 네모 (x 130~670, y 142~290, 반지름 74). 왼쪽 끝에서 시작해 벨트가 가는 방향으로
const R = 74, X0 = 204, X1 = 596, CY = 216, YT = 142, YB = 290;
const QUARTER = Math.PI * R / 2, STRAIGHT = X1 - X0;
const LEN = 4 * QUARTER + 2 * STRAIGHT;

/** 길 위의 점. u = 칸 수 (0 = k0, 1 = k1 …, 소수 가능) */
export function onBelt(u) {
  let d = ((((u % 8) + 8) % 8) / 8) * LEN;
  if (d < QUARTER) { const a = Math.PI - d / R; return [X0 + R * Math.cos(a), CY + R * Math.sin(a)]; }
  d -= QUARTER;
  if (d < STRAIGHT) return [X0 + d, YB];
  d -= STRAIGHT;
  if (d < 2 * QUARTER) { const a = Math.PI / 2 - d / R; return [X1 + R * Math.cos(a), CY + R * Math.sin(a)]; }
  d -= 2 * QUARTER;
  if (d < STRAIGHT) return [X1 - d, YT];
  d -= STRAIGHT;
  const a = -Math.PI / 2 - d / R;
  return [X0 + R * Math.cos(a), CY + R * Math.sin(a)];
}

export const PARTS = ['break', 'x', 'z', 'servo', 'cl', 'rot', 'hall', 'rail'];

export function buildMap(svg, onPick) {
  svg.setAttribute('viewBox', '0 0 800 432');
  svg.replaceChildren();
  const parts = {};

  const part = (id, title, ...kids) => {
    const g = s('g', { class: 'part', 'data-part': id, tabindex: 0, role: 'button', 'aria-label': title }, kids);
    g.addEventListener('click', () => onPick(id));
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter') onPick(id); });
    parts[id] = g;
    return g;
  };
  // 이름표: 글 + 밑줄 (+ 지시선)
  const tag = (x, y, w, t, sub, lead) => [
    s('rect', { class: 'hit', x: x - 6, y: y - 18, width: Math.max(w, 60) + 16, height: sub ? 44 : 28 }),
    s('text', { class: 'lbl', x, y, 'font-size': 14.5, 'font-weight': 600 }, t),
    sub ? s('text', { x, y: y + 17, 'font-size': 12.5, fill: '#6D8183' }, sub) : null,
    s('path', { class: 'ul', d: `M${x} ${y + 5}h${w}${lead ?? ''}`, 'stroke-width': 1, fill: 'none' }),
  ];

  svg.append(s('defs', {}, s('marker', { id: 'ah', viewBox: '0 0 10 10', refX: 7, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' },
    s('path', { d: 'M1 1l7 4-7 4', fill: 'none', stroke: '#6D8183', 'stroke-width': 1.6 }))));

  // 풀리
  svg.append(s('g', { fill: 'none', stroke: '#2A3E41', 'stroke-width': 1.5 },
    s('circle', { cx: X0, cy: CY, r: 30 }), s('circle', { cx: X1, cy: CY, r: 30 }),
    s('circle', { cx: X0, cy: CY, r: 5, fill: '#2A3E41' }), s('circle', { cx: X1, cy: CY, r: 5, fill: '#2A3E41' })));

  // 순환 레일 (벨트) + 가는 방향 화살표
  svg.append(part('rail', '순환 레일',
    s('rect', { class: 'hit', x: 130, y: YT, width: 540, height: YB - YT, rx: R, 'stroke-width': 26, style: 'stroke: transparent; fill: none; pointer-events: stroke' }),
    s('rect', { class: 'sh', x: 130, y: YT, width: 540, height: YB - YT, rx: R, fill: 'none', 'stroke-width': 2.2 }),
    s('path', { d: 'M352 118H296', stroke: '#6D8183', 'stroke-width': 1.8, 'marker-end': 'url(#ah)' }),
    s('path', { d: 'M448 314h56', stroke: '#6D8183', 'stroke-width': 1.8, 'marker-end': 'url(#ah)' }),
    tag(690, 150, 76, '순환 레일', `8칸 · 한 칸 ${RAIL.cell} mm`)));

  // 요람 8개 (길 위에서 움직인다)
  const cradles = [];
  const cg = s('g', { 'pointer-events': 'none' });
  for (let c = 0; c < 8; c++) {
    const num = s('text', { x: 21, y: -21, 'font-size': 12.5, fill: '#6D8183', 'font-family': 'Barlow Condensed', 'font-weight': 600 }, String(c));
    const ring = s('circle', { r: 24, fill: '#0F1F22', stroke: '#9DAFB0', 'stroke-width': 1.8 });
    const mag = c === 0 ? s('circle', { r: 4, cy: 13, fill: '#27D9C6' }) : null;      // 요람 0 = 자석이 달린 요람
    const g = s('g', { class: 'cradle' }, ring, s('circle', { r: 11, fill: 'none', stroke: '#2A3E41', 'stroke-width': 2 }), mag, num);
    cradles.push({ g, num, ring, mag });
    cg.append(g);
  }
  svg.append(cg);

  // 회전 받침 (k6) — 점선 원 + 각도 표시
  const [rx, ry] = onBelt(6);
  const rotMark = s('g', { class: 'mv' }, s('path', { class: 'sh', d: 'M0 -36v-9', 'stroke-width': 2.4, fill: 'none' }));
  const rotWrap = s('g', { transform: `translate(${rx} ${ry})` }, s('circle', { class: 'sh', r: 36, fill: 'none', 'stroke-width': 1.5, 'stroke-dasharray': '3 5' }), rotMark);
  svg.append(part('rot', '회전', s('circle', { class: 'hit', cx: rx, cy: ry, r: 44 }), rotWrap, tag(452, 100, 34, '회전', '')));

  // 카메라 (k6 정면) — 이 화면에서는 조작하지 않는다
  svg.append(s('g', { opacity: .55 },
    s('path', { d: 'M384 24h32v22l10 10h-52l10-10z', fill: '#0F1F22', stroke: '#9DAFB0', 'stroke-width': 1.6 }),
    s('path', { d: 'M400 60v30', stroke: '#6D8183', 'stroke-width': 1.2, 'stroke-dasharray': '2 4' }),
    s('text', { x: 438, y: 36, 'font-size': 14.5, 'font-weight': 600, fill: '#9DAFB0' }, '카메라'),
    s('text', { x: 438, y: 53, 'font-size': 12.5, fill: '#6D8183' }, '라이브 화면에서 봅니다')));

  // 푸셔 (k0 왼쪽) — X만큼 오른쪽으로
  const pusher = s('g', { class: 'mv' }, s('path', { class: 'sh', d: 'M4 196h54v14h20v12H58v14H4z', fill: '#0F1F22', 'stroke-width': 1.6 }));
  svg.append(part('x', '푸셔', s('rect', { class: 'hit', x: 0, y: 190, width: 100, height: 52 }), pusher, tag(22, 176, 44, '푸셔', '')));

  // 클램프 조 두 개 (k0 위아래) — 열릴수록 벌어진다
  const jawT = s('path', { class: 'sh mv', d: 'M104 172l26 20 26-20', fill: 'none', 'stroke-width': 2.4, 'stroke-linejoin': 'round' });
  const jawB = s('path', { class: 'sh mv', d: 'M104 260l26-20 26 20', fill: 'none', 'stroke-width': 2.4, 'stroke-linejoin': 'round' });
  svg.append(part('cl', '클램프', s('rect', { class: 'hit', x: 98, y: 150, width: 64, height: 36 }), s('rect', { class: 'hit', x: 98, y: 246, width: 64, height: 36 }),
    jawT, jawB, tag(164, 388, 52, '클램프', '', 'M164 393L140 266')));

  // 깨는 자리 · 높이 · 서보 (이름표만 — k0 둘레에 겹쳐 있다)
  svg.append(part('break', '깨는 자리', tag(22, 112, 62, '깨는 자리', '힘 · 깨기', 'M84 117L112 190')));
  svg.append(part('z', '높이', tag(22, 268, 44, '높이', '받침 올리고 내리기')));
  svg.append(part('servo', '서보', tag(22, 330, 44, '서보', '1 mL 위 받침')));

  // 홀 센서 (k3 아래)
  const [hx] = onBelt(3);
  const hallBox = s('rect', { class: 'sh', x: hx - 8, y: 328, width: 16, height: 16, fill: '#0F1F22', 'stroke-width': 1.6 });
  svg.append(part('hall', '홀 센서', s('rect', { class: 'hit', x: hx - 14, y: 322, width: 28, height: 28 }), hallBox, tag(hx + 26, 342, 62, '홀 센서', '레일 원점')));

  // 범례
  svg.append(s('g', { 'font-size': 12.5, fill: '#9DAFB0' },
    s('circle', { cx: 566, cy: 412, r: 4, fill: '#27D9C6' }), s('text', { x: 578, y: 416 }, '자석 요람 (0번)'),
    s('circle', { cx: 690, cy: 412, r: 6, fill: 'none', stroke: '#6D8183', 'stroke-width': 1.5, 'stroke-dasharray': '3 3' }), s('text', { x: 702, y: 416 }, '위치 모름')));

  /** 값 반영. st = STATUS (없으면 null), cfg = 설정값, sel = 고른 부품 */
  function update(st, cfg, sel) {
    for (const [id, g] of Object.entries(parts)) g.classList.toggle('on', id === sel);
    const homedR = !!st && st.homed.includes('R');
    const rail = st?.rail ?? 0;
    cradles.forEach((c, n) => {
      // 원점 뒤: 요람 n은 (3 + 간 칸 수 − n)번 자리. 원점 전: 어느 요람인지 모른다 → 번호 없이 움직임만
      const u = homedR ? 3 + rail / RAIL.cell - n : n + ((rail / RAIL.cell) % 1);
      const [x, y] = onBelt(u);
      c.g.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      c.num.style.display = homedR ? '' : 'none';
      if (c.mag) c.mag.style.display = homedR ? '' : 'none';
      c.ring.setAttribute('stroke-dasharray', homedR ? '' : '4 5');
      c.ring.setAttribute('stroke', homedR ? '#9DAFB0' : '#6D8183');
    });
    const xMax = cfg.x_max ?? 16;
    const x = st ? Math.max(0, Math.min(xMax, st.x ?? 0)) : 0;
    pusher.style.transform = `translateX(${(x / xMax * 22).toFixed(1)}px)`;        // 다 나오면 앰플에 닿는다
    const open = st ? Math.max(-4, Math.min(11, st.cl ?? 6.2)) : 6.2;
    const gap = (open - 6.2) * 1.5;                                                // 쉬는 자리 = 그린 자리
    jawT.style.transform = `translateY(${(-gap).toFixed(1)}px)`;
    jawB.style.transform = `translateY(${gap.toFixed(1)}px)`;
    rotMark.style.transform = `rotate(${(-(st?.rot ?? 0)).toFixed(1)}deg)`;        // + = 위에서 보아 반시계
  }
  return { update };
}
