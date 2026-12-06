// 크기 판정 근거 막대와 점 각도 다이얼 (SVG).

const p = (v) => v.toFixed(1);

// 값 하나가 구간들 중 어디에 드는지. bands = [{a, b, label, on, cand}]
export function drawBars(svg, min, max, bands, value) {
  const X0 = 6, X1 = 434, Y = 22, Hh = 14;
  const x = (v) => X0 + (Math.min(max, Math.max(min, v)) - min) / (max - min) * (X1 - X0);
  const o = [`<rect class="band" x="${X0}" y="${Y + 5}" width="${X1 - X0}" height="4" rx="2"/>`];
  for (const b of bands) {
    const a = x(b.a) + 1, w = Math.max(4, x(b.b) - x(b.a) - 2);
    const cls = b.on ? "on" : b.cand ? "cand" : "";
    o.push(`<rect class="band ${cls}" x="${p(a)}" y="${Y}" width="${p(w)}" height="${Hh}" rx="4"/>`);
    o.push(`<text class="${cls}" x="${p(a + w / 2)}" y="${Y + Hh + 27}">${b.label}</text>`);
  }
  if (value != null) {
    const tx = `transform="translate(${p(x(value))} 0)"`;
    o.push(`<line class="mark-ring" ${tx} x1="0" y1="${Y - 9}" x2="0" y2="${Y + Hh + 9}"/>`);
    o.push(`<line class="mark" ${tx} x1="0" y1="${Y - 9}" x2="0" y2="${Y + Hh + 9}"/>`);
  }
  svg.innerHTML = o.join("");
}

// 위에서 본 앰플. 아래가 카메라 쪽 (0°), 사진에서 오른쪽이 + 각도.
export function drawDial(svg, v, okDeg) {
  const cx = 150, cy = 124, R = 100, rad = Math.PI / 180;
  const pt = (deg, r = R) => [cx + r * Math.sin(deg * rad), cy + r * Math.cos(deg * rad)];
  const o = [];
  const [wx0, wy0] = pt(-okDeg), [wx1, wy1] = pt(okDeg);
  o.push(`<circle class="glass" cx="${cx}" cy="${cy}" r="${R}"/>`);
  o.push(`<path class="wedge" d="M${cx} ${cy}L${p(wx0)} ${p(wy0)}A${R} ${R} 0 0 0 ${p(wx1)} ${p(wy1)}Z"/>`);
  o.push(`<path class="wedge-rim" d="M${p(wx0)} ${p(wy0)}A${R} ${R} 0 0 0 ${p(wx1)} ${p(wy1)}"/>`);
  for (const a of [90, 180, 270]) {
    const [x0, y0] = pt(a, R - 7), [x1, y1] = pt(a, R + 7);
    o.push(`<line class="tick" x1="${p(x0)}" y1="${p(y0)}" x2="${p(x1)}" y2="${p(y1)}"/>`);
  }
  // 카메라 표시
  const ly = cy + R + 50;
  o.push(`<path class="lens" d="M${cx - 13} ${ly + 9}h26v-13h-7l-3-5h-6l-3 5h-7z"/><circle class="lens" cx="${cx}" cy="${ly + 2}" r="3.6"/>`);
  o.push(`<text x="${cx + 54}" y="${ly + 9}">카메라</text>`);

  const turn = (from, big) => {      // from° 자리에서 정면(0°)까지 도는 화살표
    const r = R + 20, [sx, sy] = pt(from, r), ex = cx, ey = cy + r, sweep = from > 0 ? 1 : 0;
    const dir = from > 0 ? -1 : 1;   // 화살촉이 향하는 쪽 (왼쪽 −1 · 오른쪽 +1)
    return `<path class="turn" d="M${p(sx)} ${p(sy)}A${r} ${r} 0 ${big ? 1 : 0} ${sweep} ${ex - dir * 9} ${ey}"/>`
      + `<path class="turn-head" d="M${ex + dir * 5} ${ey}l${-dir * 14} -8.5v17z"/>`;
  };

  if (v && v.state === "new") {
    if (v.dot === "front" && v.dot_deg != null) {
      const ok = Math.abs(v.dot_deg) <= okDeg, [x, y] = pt(v.dot_deg);
      if (!ok) o.push(turn(v.dot_deg, false));
      o.push(`<circle class="pt ${ok ? "ok" : ""}" cx="${p(x)}" cy="${p(y)}" r="12"/>`);
    } else if (v.dot === "back") {
      const [x, y] = pt(180);
      o.push(turn(179.5, false));
      o.push(`<circle class="pt back" cx="${p(x)}" cy="${p(y)}" r="12"/>`);
    }
  }
  svg.innerHTML = o.join("");
}
