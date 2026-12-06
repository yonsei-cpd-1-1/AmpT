// 카메라 위에 얹는 그림 — 윤곽 · 끝 · 목 · 지름 · 점. 서버가 그린 그림이 아니라 판정 값(JSON)으로 여기서 그린다.
// 좌표: 판정 값은 '세운 전체 사진' px. 사진 머리의 x0 · y0 · scale로 화면(420 × 984) 좌표를 구한다.

const W = 420, H = 984, LX = 22, RX = 398;

export function mapper(f) {
  const k = Math.min(W / f.w, H / f.h), ox = (W - f.w * k) / 2, oy = (H - f.h * k) / 2, s = f.scale * k;
  return { x: (X) => ox + (X - f.x0) * s, y: (Y) => oy + (Y - f.y0) * s, s };
}

// 윤곽이 높이 Y의 가로줄과 만나는 가장 왼쪽 · 오른쪽 x
function edgesAt(outline, Y) {
  let l = Infinity, r = -Infinity;
  for (const c of outline) {
    for (let i = 0; i < c.length; i++) {
      const a = c[i], b = c[(i + 1) % c.length];
      if (a[1] === b[1] || (a[1] - Y) * (b[1] - Y) > 0) continue;
      const x = a[0] + (Y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
      if (x < l) l = x;
      if (x > r) r = x;
    }
  }
  return Number.isFinite(l) ? [l, r] : null;
}

const f1 = (v) => (v == null ? "—" : v.toFixed(1));
const p = (v) => v.toFixed(1);

function label(x, y, end, name, num, unit) {
  return `<text class="lab" x="${p(x)}" y="${p(y)}" text-anchor="${end ? "end" : "start"}">${name} `
    + `<tspan class="n">${num}</tspan><tspan class="u">${unit}</tspan></text>`;
}

export function drawHud(svg, look, frame, hello, opt) {
  if (!look || !frame) { svg.innerHTML = ""; return; }
  const m = mapper(frame), o = [];
  const has = look.outline && look.outline.length && look.axis_x != null;
  svg.classList.toggle("soft", !!(look.moving || !look.stable));

  if (opt.debug && hello) {      // 다시 맞출 때 보는 것: 찾는 범위 · 기준선 · 점을 찾은 칸 · 후보 점수
    const [iw] = look.img;
    for (const fx of hello.search_x) {
      o.push(`<line class="dbg" x1="${p(m.x(fx * iw))}" y1="0" x2="${p(m.x(fx * iw))}" y2="${H}"/>`);
    }
    if (look.zone) {
      const [x0, y0, x1, y1] = look.zone;
      o.push(`<rect class="dbg" x="${p(m.x(x0))}" y="${p(m.y(y0))}" width="${p((x1 - x0) * m.s)}" height="${p((y1 - y0) * m.s)}"/>`);
    }
    for (const b of look.blobs || []) {
      o.push(`<circle class="dbg" cx="${p(m.x(b.x))}" cy="${p(m.y(b.y))}" r="6"/>`
        + `<text class="dbg-t" x="${p(m.x(b.x) + 9)}" y="${p(m.y(b.y) + 4)}">${b.side} ${b.score}</text>`);
    }
  }

  const by = m.y(look.base_y);
  o.push(`<line class="base" x1="${LX}" y1="${p(by)}" x2="${RX}" y2="${p(by)}"/>`);
  if (opt.debug) o.push(`<text class="dbg-t" x="${LX}" y="${p(by + 16)}">기준선 BASE_MM ${hello ? hello.base_mm : ""}</text>`);

  if (has) {
    const ax = m.x(look.axis_x);
    const d = look.outline.map((c) => "M" + c.map((q) => `${p(m.x(q[0]))} ${p(m.y(q[1]))}`).join("L") + "Z").join("");
    o.push(`<path class="out" d="${d}"/>`);
    if (look.tip_y != null) {
      const ty = m.y(look.tip_y);
      o.push(`<line class="axis" x1="${p(ax)}" y1="${p(ty - 26)}" x2="${p(ax)}" y2="${p(by)}"/>`);
      o.push(`<path class="lead lab" d="M${p(ax - 5)} ${p(ty)}H${LX}"/>`);
      o.push(label(LX, ty - 9, false, "끝", f1(look.height_mm), " mm"));
    }
    if (look.neck_y != null) {
      const ny = m.y(look.neck_y), e = edgesAt(look.outline, look.neck_y);
      const sx = e ? m.x(e[0]) - 7 : ax - 24;
      o.push(`<path class="lead lab" d="M${p(sx)} ${p(ny)}H${LX}"/>`);
      o.push(label(LX, ny - 9, false, "목", f1(look.neck_mm), " mm"));
    }
    if (look.diameter_mm != null) {
      const Y = look.base_y - 11.5 * look.ppm, e = edgesAt(look.outline, Y);
      if (e) {
        const y = m.y(Y), l = m.x(e[0]), r = m.x(e[1]);
        o.push(`<path class="dim lab" d="M${p(l)} ${p(y - 7)}V${p(y + 7)}M${p(r)} ${p(y - 7)}V${p(y + 7)}M${p(l)} ${p(y)}H${p(r)}"/>`);
        o.push(`<path class="lead lab" d="M${p(r + 7)} ${p(y)}H${RX}"/>`);
        o.push(label(RX, y - 9, true, "지름", look.diameter_mm.toFixed(1), " mm"));
      }
    }
    const c = look.chosen != null ? look.blobs[look.chosen] : null;
    if (c) {
      const x = m.x(c.x), y = m.y(c.y), r = 13, g = 6;
      const ok = look.dot === "front" && hello && Math.abs(look.dot_deg) <= hello.align_ok;
      const cls = look.dot === "front" ? (ok ? "dot ok" : "dot") : "dot back";
      o.push(`<path class="${cls}" d="M${p(x - r)} ${p(y - r + g)}V${p(y - r)}H${p(x - r + g)}M${p(x + r - g)} ${p(y - r)}H${p(x + r)}V${p(y - r + g)}`
        + `M${p(x + r)} ${p(y + r - g)}V${p(y + r)}H${p(x + r - g)}M${p(x - r + g)} ${p(y + r)}H${p(x - r)}V${p(y + r - g)}"/>`);
      const x1 = x + r + 2, y1 = y - r - 2, x2 = Math.min(x1 + 30, RX - 96), y2 = y1 - (x2 - x1);
      o.push(`<path class="lead lab" d="M${p(x1)} ${p(y1)}L${p(x2)} ${p(y2)}H${RX}"/>`);
      if (look.dot === "front") {
        const sgn = look.dot_deg > 0 ? "+" : look.dot_deg < 0 ? "−" : "";
        o.push(label(RX, y2 - 9, true, "점", sgn + Math.abs(look.dot_deg).toFixed(1), "°"));
      } else {
        o.push(`<text class="lab" x="${RX}" y="${p(y2 - 9)}" text-anchor="end">뒤쪽 점</text>`);
      }
    }
  }
  svg.innerHTML = o.join("");
}
