// 앰플 기준점 (시험 안내의 한 단계, 12/8) — Pi 라이브 서버에서 카메라 사진 · 판정을 받아 보여 주고,
// 레일을 조금씩 움직여 앰플이 회전 자리 (클러치 가운데)에 정확히 선 순간의 '사진 속 가로 자리'를 Pico에 저장한다.
//   cam_ref = 그 가로 자리 (세운 사진 왼쪽 끝에서 mm) · cam_dir = 레일을 + 로 보내면 사진 속 앰플이 가는 쪽 (1 오른쪽, −1 왼쪽)
// Pi 순서 프로그램은 앰플마다 (지금 가로 자리 − cam_ref) × cam_dir 만큼 레일을 더 · 덜 보내 그 자리에 세운다.
// 기계를 움직이는 길은 이 노트북의 Pico 연결 (Web Serial)뿐이다. Pi에서는 /api/state · /frame.jpg를 읽기만 한다.
// 카메라를 다시 달거나 고정하면 (각도가 몇 도 틀어져도) 이 단계만 다시 하면 된다.

import { h, s, trim, setText, setClass } from './ui.js';
import { pico, S, go } from './state.js';
import { parseLive } from './screens/demo.js';
import { g, rest, railOpen } from './procedures/common.js';
import { RAIL } from './config.gen.js';

const KEY = 'ampt.live';                                  // LIVE 탭과 같은 자리 (주소는 이 브라우저에만)
const TIP = { '1ml': 53.4, '2ml': 63.5, '5ml': 73.8 };    // 새 앰플 끝 높이 mm (vision/v3/config.py SIZES)
const SIZE_KO = { '1ml': '1 mL', '2ml': '2 mL', '5ml': '5 mL', '10ml': '10 mL' };
const SEARCH_X = [0.15, 0.85];                            // vision/v3/config.py SEARCH_X
const STATE_MS = 280, FRAME_MS = 320;
const SETTLE_MS = 600;                                    // 레일이 선 뒤 이만큼 지나서 찍힌 사진부터 본다
export const JOGS = [-2, -0.5, -0.1, 0.1, 0.5, 2];

export function liveOrigin() {
  try { const p = parseLive(localStorage.getItem(KEY) || ''); return p.ok ? p.origin : null; } catch { return null; }
}

/** 레일을 d 움직였더니 사진 속 가운데가 dcx 움직임 → 방향 (모르면 0). 칸을 넘는 큰 이동 · 너무 작은 이동은 안 씀 */
export function dirFromJog(d, dcx) {
  if (!(Math.abs(d) >= 0.4 && Math.abs(d) <= 10) || dcx == null) return 0;
  const r = dcx / d;
  return Math.abs(r) >= 0.5 && Math.abs(r) <= 1.6 ? Math.sign(r) : 0;
}

/** 저장된 기준점과 지금 자리의 차이 — + = 기준보다 앞으로 (깨는 자리 쪽으로) 더 가 있음 */
export const offFromRef = (cx, ref, dir) => (cx == null || ref == null || !dir ? null : dir * (cx - ref));

// 연습 모드 카메라: 가짜 Pico의 레일 자리로 앰플을 그린다 (요람 0 · 2 · 4 · 6, 조금씩 어긋나게)
// frameBack · unknown = 시나리오가 'Pi 서비스가 다시 뜸 (사진 번호 처음부터)' · '크기 모름'을 흉내 낼 때 (scenario-camref.mjs)
const SIM = { dir: -1, center: 37.7, cradles: { 0: 1.4, 2: -2.2, 4: 3.1, 6: -0.6 }, frameBack: 0, unknown: false };
globalThis.__amptCamrefSim = SIM;
function simLook(fp) {
  const b = fp.ax.rail.pos, LAP = RAIL.lap;
  let best = null;
  for (const [n, off] of Object.entries(SIM.cradles)) {
    const e = ((b - RAIL.cell * (Number(n) + 3) + off + LAP / 2) % LAP + LAP) % LAP - LAP / 2;   // n번 요람이 회전 자리를 지나간 양
    if (!best || Math.abs(e) < Math.abs(best.e)) best = { n: Number(n), e };
  }
  const moving = fp.ax.rail.moving, frame = Math.floor(performance.now() / 50) - SIM.frameBack;
  if (!best || Math.abs(best.e) > 24) return { state: 'empty', cx_mm: null, edge: false, moving, stable: !moving, frame, img: [1296, 2304], ppm: 17.2, size: null };
  const cx = SIM.center + SIM.dir * best.e;
  return { state: SIM.unknown ? 'unknown' : 'new', size: SIM.unknown ? null : '1ml', height_mm: 53.7, cx_mm: Number(cx.toFixed(2)), edge: Math.abs(best.e) > 21, moving, stable: !moving,
    frame, img: [1296, 2304], ppm: 17.2, base_y: 126.6 * 17.2, outline: [] };
}

export function camrefCtl({ send, store }) {
  let st = null, alive = false, tState = 0, tFrame = 0, imgUrl = '', look = null, err = '', lastOk = 0;
  let settleAt = 0, seqMark = null, jog = null;   // jog = { d, cx } — 방향을 잡으려고 움직이기 전 자리
  let lastFrame = null;                            // Pi 서비스가 다시 뜨면 사진 번호가 0부터 — 거꾸로 가면 표시를 다시 (12/8)
  const W = 1296 / 17.2, H = 2304 / 17.2;           // 세운 사진 크기 (mm) — 판정이 오면 그 값으로

  // ── 그림 ──
  const img = s('image', { x: 0, y: 0, width: W, height: H, preserveAspectRatio: 'none' });
  const shadeL = s('rect', { class: 'shade', x: 0, y: 0, height: H });
  const shadeR = s('rect', { class: 'shade', y: 0, height: H });
  const base = s('line', { class: 'base', x1: 0, x2: W });
  const glass = s('g', { class: 'glass' });
  const refLine = s('line', { class: 'ref', y1: 0, y2: H });
  const nowLine = s('line', { class: 'cur', y1: 0, y2: H });
  const svg = s('svg', { class: 'cref-pic', role: 'img', 'aria-label': '카메라 사진 — 지금 앰플 가운데와 저장된 기준점' }, img, shadeL, shadeR, base, glass, refLine, nowLine);
  const legend = h('div', { class: 'cref-legend' }, h('span', { class: 'k cur' }, '지금 앰플 가운데'), h('span', { class: 'k ref' }, '저장된 기준점'));

  // ── 숫자 · 상태 ──
  const vCx = h('b', { class: 'num' }), vOff = h('b', { class: 'num' }), vDir = h('span', {}), vLook = h('p', { class: 'hint' });
  const warn = h('p', { class: 'note', role: 'status' });
  const jogBtns = JOGS.map((d) => h('button', { class: 'btn sm', onclick: () => doJog(d) }, d > 0 ? `+${trim(d)}` : trim(d)));
  const cellBack = h('button', { class: 'btn sm ghost', onclick: () => doJog(-RAIL.cell) }, `한 칸 뒤 (−${RAIL.cell})`);
  const cellFwd = h('button', { class: 'btn sm ghost', onclick: () => doJog(RAIL.cell) }, `한 칸 앞 (+${RAIL.cell})`);
  const bRest = h('button', { class: 'btn sm ghost', onclick: () => send([`GO cl ${g(rest(S.cfg))}`]) }, '다 했으면 클램프를 쉬는 자리로');
  const bSet = h('button', { class: 'btn pri', onclick: () => capture() }, '여기가 기준점');
  const noAddr = h('div', { class: 'cref-noaddr', hidden: true },
    h('p', {}, 'Pi 라이브 화면의 주소를 아직 모릅니다. LIVE 탭에서 주소를 한 번 넣으면 여기서도 그 카메라를 씁니다.'),
    h('button', { class: 'btn', onclick: () => go('demo') }, 'LIVE 탭 열기'));
  const root = h('div', { class: 'cref' },
    h('div', { class: 'cref-l' }, svg, legend),
    h('div', { class: 'cref-r' },
      noAddr,
      h('dl', { class: 'cref-nums' },
        h('div', {}, h('dt', {}, '지금 앰플 가운데'), h('dd', {}, vCx, h('small', {}, 'mm · 사진 왼쪽에서'))),
        h('div', {}, h('dt', {}, '기준점에서'), h('dd', {}, vOff, h('small', {}, 'mm'))),
        h('div', {}, h('dt', {}, '카메라 방향'), h('dd', { class: 'txt' }, vDir))),
      vLook,
      h('div', { class: 'cref-jog' }, h('span', {}, '레일 움직이기'), h('div', { class: 'row' }, jogBtns), h('div', { class: 'row' }, cellBack, cellFwd)),
      warn,
      h('div', { class: 'did' }, bSet),
      h('small', { class: 'cref-tip' }, '+ = 레일이 평소 도는 쪽 (회전 자리 → 깨는 자리). 처음엔 ±0.5를 한 번씩 눌러 카메라 방향부터 잡습니다. 처음 누를 때 클램프를 지나가는 자리로 벌립니다.'),
      h('div', { class: 'did' }, bRest)));

  const freshLook = () => (look && look.frame != null && seqMark !== null && look.frame > seqMark && !look.moving ? look : null);
  const dirNow = () => (st?.v.dir_seen || S.cfg.cam_dir || 0);

  function paint() {
    if (!st) return;
    const origin = liveOrigin();
    const sim = !!pico.sim && !!pico.transport?.pico;
    noAddr.hidden = !!origin || sim;
    const lk = look, fresh = freshLook();
    const ppm = lk?.ppm || 17.2, w = lk?.img ? lk.img[0] / ppm : W, hgt = lk?.img ? lk.img[1] / ppm : H;
    const baseMm = lk?.base_y != null ? lk.base_y / ppm : 126.6;
    const top = Math.max(0, baseMm - 86);
    svg.setAttribute('viewBox', `0 ${top.toFixed(2)} ${w.toFixed(2)} ${(hgt - top).toFixed(2)}`);
    img.setAttribute('width', w); img.setAttribute('height', hgt);
    shadeL.setAttribute('width', (SEARCH_X[0] * w).toFixed(2));
    shadeR.setAttribute('x', (SEARCH_X[1] * w).toFixed(2)); shadeR.setAttribute('width', ((1 - SEARCH_X[1]) * w).toFixed(2));
    base.setAttribute('y1', baseMm); base.setAttribute('y2', baseMm); base.setAttribute('x2', w);
    glass.replaceChildren(...(lk?.outline ?? []).map((pts) => s('polygon', { points: pts.map(([x, y]) => `${(x / ppm).toFixed(2)},${(y / ppm).toFixed(2)}`).join(' ') })));
    if (sim && lk?.cx_mm != null) glass.replaceChildren(s('rect', { x: lk.cx_mm - 5.3, y: baseMm - 53.7, width: 10.6, height: 53.7, rx: 2.5 }));
    const ref = S.cfg.cam_ref ?? null;
    refLine.setAttribute('x1', ref ?? -10); refLine.setAttribute('x2', ref ?? -10);
    nowLine.setAttribute('x1', lk?.cx_mm ?? -10); nowLine.setAttribute('x2', lk?.cx_mm ?? -10);
    setClass(nowLine, 'stale', !fresh);
    setText(vCx, lk?.cx_mm == null ? '—' : trim(lk.cx_mm));
    const off = offFromRef(lk?.cx_mm, ref, dirNow());
    setText(vOff, off == null ? '—' : `${off > 0 ? '+' : ''}${trim(off)}`);
    const d = dirNow();
    setText(vDir, d ? `레일 + 때 사진에서 ${d > 0 ? '오른쪽' : '왼쪽'}${st.v.dir_seen ? ' (방금 확인)' : ' (저장된 값)'}` : '아직 모름 — ±0.5를 눌러 봅니다');
    // 판정 한 줄 (카메라를 다시 고정한 뒤 크기 · 높이가 맞는지 보려고)
    let lookTxt = '', w8 = '';
    if (!origin && !sim) lookTxt = '';
    else if (err) lookTxt = err;
    else if (!lk) lookTxt = '카메라 판정을 기다리는 중';
    else if (lk.state === 'empty') lookTxt = '회전 자리에 앰플이 안 보입니다 — 앰플을 꽂은 요람을 회전 자리로 보냅니다';
    else {
      const tip = TIP[lk.size];
      lookTxt = `${lk.state === 'new' ? '새 앰플' : lk.state === 'opened' ? '열린 앰플' : lk.cx_mm != null ? '크기 모름 (위치는 찾음)' : '판정 못 함'}${lk.size ? ` ${SIZE_KO[lk.size] ?? lk.size}` : ''}` +
        (lk.height_mm != null ? ` · 끝 높이 ${trim(lk.height_mm, 1)} mm${tip && lk.state === 'new' ? ` (표 ${tip})` : ''}` : '') + (lk.moving ? ' · 움직이는 중' : '');
      if (tip && lk.state === 'new' && lk.height_mm != null && Math.abs(lk.height_mm - tip) > 2) w8 = `끝 높이가 표와 ${trim(Math.abs(lk.height_mm - tip), 1)} mm 다릅니다. 카메라가 위아래로 기울었을 수 있습니다 — 크기 판정이 틀리면 Pi의 기준선 높이 (vision BASE_MM)를 다시 맞춥니다.`;
      if (lk.edge) w8 = '앰플이 사진에서 찾는 범위 끝에 걸렸습니다. 레일을 움직여 가운데 쪽으로 옮기거나, 카메라가 많이 돌아갔는지 봅니다.';
    }
    setText(vLook, lookTxt);
    if (S.cfgOk && !('cam_ref' in S.cfg) && pico.link === 'on') w8 = '이 펌웨어에는 기준점 칸이 없습니다. 펌웨어 화면에서 0.2를 구운 뒤 합니다.';
    setText(warn, w8);
    const busy = !!document.querySelector('.now[data-busy]');
    for (const b of [...jogBtns, cellBack, cellFwd, bRest]) b.disabled = busy || pico.link !== 'on';
    // 크기를 몰라도 (unknown) 가운데만 찾았으면 된다 — 기준점은 위치만 쓴다 (12/8: 배경 판 없이 크기 판정 못 함)
    bSet.disabled = busy || pico.link !== 'on' || !fresh || fresh.cx_mm == null || fresh.edge || !['new', 'opened', 'unknown'].includes(fresh.state) || (S.cfgOk && !('cam_ref' in S.cfg));
    setText(bSet, fresh || !lk ? '여기가 기준점' : '사진이 멈추길 기다리는 중…');
  }

  // ── Pi에서 읽기 ──
  async function pullState() {
    const origin = liveOrigin();
    if (pico.sim && pico.transport?.pico) { onLook(simLook(pico.transport.pico)); return; }
    if (!origin) { look = null; err = ''; return; }
    try {
      const r = await fetch(`${origin}/api/state`, { cache: 'no-store', referrerPolicy: 'no-referrer' });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      err = '';
      lastOk = performance.now();
      if (j.look) onLook(j.look);
    } catch {
      if (performance.now() - lastOk > 2500) err = 'Pi 라이브 서버에 닿지 않습니다 — Pi 전원 · 공개 주소, 또는 Pi 코드가 옛 판인지 (tools/live.sh push) 봅니다.';
    }
  }
  async function pullFrame() {
    const origin = liveOrigin();
    if (!origin || pico.sim) return;
    try {
      const r = await fetch(`${origin}/frame.jpg?q=full`, { cache: 'no-store', referrerPolicy: 'no-referrer' });
      if (!r.ok) return;
      const url = URL.createObjectURL(await r.blob());
      img.setAttribute('href', url);
      if (imgUrl) URL.revokeObjectURL(imgUrl);
      imgUrl = url;
    } catch { /* 다음 차례에 */ }
  }
  function onLook(lk) {
    look = lk;
    if (lk.frame != null && lastFrame != null && lk.frame < lastFrame) {
      seqMark = null;
      if (settleAt !== Infinity) settleAt = 0;     // 움직이는 중이면 그대로 (끝나면 다시 정해짐)
    }
    if (lk.frame != null) lastFrame = lk.frame;
    if (seqMark === null && performance.now() >= settleAt) seqMark = lk.frame ?? 0;
    const f = freshLook();
    if (f && jog && st) {                         // 움직이기 전 · 뒤 자리로 카메라 방향을 잡는다
      const d = dirFromJog(jog.d, f.cx_mm != null && jog.cx != null ? f.cx_mm - jog.cx : null);
      if (d) { st.v.dir_seen = d; st.v.ratio = Number(Math.abs((f.cx_mm - jog.cx) / jog.d).toFixed(2)); store(); }
      jog = null;
    }
    paint();
  }
  function loop() {
    if (!alive) return;
    tState = setTimeout(async () => { await pullState(); loop(); }, STATE_MS);
  }
  function loopFrame() {
    if (!alive) return;
    tFrame = setTimeout(async () => { await pullFrame(); loopFrame(); }, FRAME_MS);
  }

  // ── 누르는 것 ──
  async function doJog(d) {
    const f = freshLook();
    jog = { d, cx: f?.cx_mm ?? null };
    seqMark = null; settleAt = Infinity;
    paint();
    const ok = await send([...railOpen({ cfg: S.cfg, st: pico.status }), `JOG rail ${d}`]);
    settleAt = performance.now() + SETTLE_MS;
    if (!ok) jog = null;
  }
  async function capture() {
    const f = freshLook();
    if (!f || f.cx_mm == null) return;
    const d = st.v.dir_seen || S.cfg.cam_dir || 0;
    if (!d) { setText(warn, '카메라 방향을 아직 모릅니다. ±0.5를 한 번 눌러 앰플이 사진에서 어느 쪽으로 가는지 먼저 봅니다.'); return; }
    const cmds = [`SET cam_ref ${trim(f.cx_mm).replace('−', '-')}`];
    if (S.cfg.cam_dir !== d) cmds.push(`SET cam_dir ${d}`);
    if (await send(cmds)) { st.v.ref = f.cx_mm; st.v.ref_at = Date.now(); store(); }
  }

  return {
    /** 시험 화면이 이 단계를 그릴 때마다 부른다 (같은 요소를 다시 붙임) */
    ui(stState) {
      st = stState;
      if (!alive) { alive = true; seqMark = null; settleAt = 0; loop(); loopFrame(); pullState(); pullFrame(); }
      paint();
      return root;
    },
    stop() {
      alive = false; clearTimeout(tState); clearTimeout(tFrame);
      if (imgUrl) { URL.revokeObjectURL(imgUrl); imgUrl = ''; img.removeAttribute('href'); }
    },
    paint,
  };
}
