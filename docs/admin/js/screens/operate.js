// 조작 화면 (시안 1): 위에서 본 그림에서 부품을 고르면 오른쪽에 그 부품의 조작이 나온다.
// 한도 · 인터록은 펌웨어가 지킨다 — 여기서는 "지금 누르면 거절될 것"을 미리 알려 주기만 한다.

import { h, s, fmt, trim, clock, setText, setClass, confirmBox, download } from '../ui.js';
import { pico, S, on, run, confirmHome } from '../state.js';
import { buildMap } from '../map.js';
import { RAIL } from '../config.gen.js';
import { lineChart } from '../chart.js';

const TITLE = { x: '푸셔', z: '높이', cl: '클램프', rail: '순환 레일', rot: '회전', servo: '서보', break: '깨는 자리', hall: '홀 센서' };
const STRIP = ['x', 'z', 'cl', 'rail', 'rot', 'servo', 'break', 'hall'];
const SPEED = {            // 손 이동 속도: [최소, 최대, 걸음, 처음 값, 단위]
  x: [0.5, 10, 0.5, 5, 'mm/s'], z: [0.5, 15, 0.5, 5, 'mm/s'], cl: [0.5, 10, 0.5, 5, 'mm/s'],
  rail: [5, 145, 5, 30, 'mm/s'], rot: [30, 900, 30, 180, '°/s'],
};
const POS_TOL = 0.05;

export function mountOperate(root) {
  let sel = localStorage.getItem('ampt.sel') || 'rail';
  if (!TITLE[sel]) sel = 'rail';
  const speed = Object.fromEntries(Object.entries(SPEED).map(([k, v]) => [k, v[3]]));
  let size = 5;            // 깨는 자리 · 높이에서 고른 앰플 크기
  let railSize = 5;        // 다음 칸으로 갈 때 지나가는 가장 큰 앰플 (0 = 없음)
  let lcOn = false, hallOn = false, t0 = performance.now();
  let prev = null;

  // ───────────── 뼈대 ─────────────
  const mapSvg = s('svg', { id: 'map' });
  const strip = h('div', { class: 'axes' });
  const cells = {};
  for (const id of STRIP) {
    const v = h('span', { class: 'v' });
    const b = h('button', { onclick: () => pick(id) }, h('span', { class: 'n' }, id === 'break' ? '푸셔 힘' : TITLE[id]), v);
    cells[id] = { b, v };
    strip.append(b);
  }
  const logBox = h('div', { class: 'log', 'aria-label': '최근 명령' });
  const homeAll = h('button', { class: 'btn sm sp', onclick: () => fire(homeAll, 'HOME', { confirm: confirmHome }) }, '전체 원점 찾기');
  hoverCmd(homeAll, () => 'HOME');

  const title = h('h3');
  const big = h('div', { class: 'big' });
  const sub = h('p', { class: 'sub' });
  const body = h('div');
  const need = h('ul', { class: 'need' });
  const sendCode = h('code');
  const send = h('p', { class: 'send' }, '누르면 보내는 명령 ', sendCode);
  const side = h('aside', { class: 'side' }, title, big, sub, body, need, send);

  root.append(
    h('div', { class: 'head' }, h('h2', {}, '조작'), h('span', { class: 'cap' }, '그림에서 부품을 누르면 오른쪽에 그 부품의 조작이 나옵니다'), homeAll),
    mapSvg, strip, logBox, side);
  const map = buildMap(mapSvg, pick);

  // ───────────── 버튼 ─────────────
  function hoverCmd(el, cmdFn) {
    const show = () => { const c = cmdFn(); if (c) setText(sendCode, c); };
    el.addEventListener('pointerenter', show);
    el.addEventListener('focus', show);
  }
  /** 명령 하나 보내기. 답이 올 때까지 그 버튼은 '보내는 중' */
  async function fire(btn, cmd, opt = {}) {
    if (!cmd || btn.getAttribute('aria-busy') === 'true') return null;
    if (opt.confirm && !(await opt.confirm(cmd))) return null;
    setText(sendCode, cmd);
    btn.setAttribute('aria-busy', 'true');
    const r = await run(cmd);
    btn.removeAttribute('aria-busy');
    opt.after?.(r);
    return r;
  }
  /** 명령 버튼. cmdFn은 누르는 순간의 명령 글 (속도 · 크기가 그때 값으로 들어간다) */
  function cmdBtn(label, cmdFn, opt = {}) {
    const b = h('button', { class: `btn ${opt.cls ?? ''}`, 'data-act': opt.act ?? '' }, label);
    b.addEventListener('click', () => fire(b, cmdFn(), opt));
    hoverCmd(b, cmdFn);
    return b;
  }
  function jogBtn(ax, d, small) {
    const txt = `${d > 0 ? '+' : '−'}${Math.abs(d)}`;
    return cmdBtn([h('span', { class: 'num' }, txt), small ? h('small', {}, small) : null], () => `JOG ${ax} ${d} ${speed[ax]}`, { act: `jog:${d}` });
  }
  /**
   * 고른 속도가 실제로 얼마로 나가는지 — 펌웨어 (machine.h cmdMove)와 같은 규칙.
   * 그 축의 최대 속도 (설정값)를 넘지 못하고, 원점을 찾기 전에는 원점 찾는 속도까지만 낸다 (레일은 한도를 풀었으면 예외).
   */
  function speedCap(ax) {
    const st = pico.status, cfg = S.cfg, want = speed[ax];
    if (pico.link !== 'on' || !st) return { eff: want, why: '' };
    let eff = want, why = '';
    const vmax = cfg[`${ax}_v`];
    if (Number.isFinite(vmax) && eff > vmax) { eff = vmax; why = 'max'; }
    const L = { x: 'X', z: 'Z', cl: 'C', rail: 'R' }[ax];
    const slow = L && !st.homed.includes(L) && !(ax === 'rail' && st.warn.includes('JOG_FREE'));
    const hv = ax === 'rail' ? cfg.rail_home_v : cfg.home_v;
    if (slow && Number.isFinite(hv) && eff > hv) { eff = hv; why = 'home'; }
    return { eff, why };
  }
  const SPEED_USE = {
    x: '± 버튼과 "그 자리로"가 이 속도를 따릅니다. 원점 찾기 · 뒤로 빼기는 설정값의 속도로 움직입니다.',
    z: '± 버튼과 "그 높이로"가 이 속도를 따릅니다. 원점 찾기 · 크기 버튼은 설정값의 속도로 움직입니다.',
    cl: '± 버튼과 "그 자리로"가 이 속도를 따릅니다. 원점 찾기 · 쉬는 자리 · 지나가는 자리는 설정값의 속도로 움직입니다.',
    rail: '± 버튼이 이 속도를 따릅니다. 원점 찾기 · 다음 칸으로는 설정값의 속도로 돕니다.',
    rot: '± 버튼이 이 속도를 따릅니다.',
  };
  let speedNote = null;        // 지금 보이는 축의 속도 안내 { ax, el, unit }
  function paintSpeedNote() {
    if (!speedNote?.el.isConnected) return;
    const { ax, el, unit } = speedNote, { eff, why } = speedCap(ax);
    const text = why === 'home' ? `원점을 찾기 전이라 지금은 ${trim(eff)} ${unit}까지만 냅니다. 더 빠르게 골라도 같습니다 — 원점을 찾으면 고른 속도를 따릅니다.`
      : why === 'max' ? `이 축의 최대 속도가 ${trim(eff)} ${unit}라 그보다 빠르게 골라도 같습니다 (설정값에서 바꿉니다).`
        : SPEED_USE[ax];
    setText(el, text);
    setClass(el, 'warn', !!why);
  }
  function speedRow(ax) {
    const [lo, hi, step, , unit] = SPEED[ax];
    const out = h('span', { class: 'num' }, String(speed[ax]));
    const inp = h('input', { type: 'range', min: lo, max: hi, step, value: speed[ax], 'aria-label': '속도' });
    const note = h('p', { class: 'hint' });
    speedNote = { ax, el: note, unit };
    const paint = () => inp.style.setProperty('--p', `${((speed[ax] - lo) / (hi - lo)) * 100}%`);
    inp.addEventListener('input', () => { speed[ax] = Number(inp.value); setText(out, String(speed[ax])); paint(); paintSpeedNote(); });
    paint();
    queueMicrotask(paintSpeedNote);
    return [h('div', { class: 'sec' }, '손으로 움직일 때 속도'), h('div', { class: 'speed' }, inp, out, unit), note];
  }
  /** 숫자 칸 + 버튼: 그 값으로 명령 */
  function numField(placeholder, unit, label, cmdFn, opt = {}) {
    const inp = h('input', { type: 'number', step: opt.step ?? 'any', placeholder, 'aria-label': placeholder, inputmode: 'decimal' });
    const b = h('button', { class: 'btn' }, label);
    const cmd = () => (inp.value.trim() === '' || !Number.isFinite(Number(inp.value)) ? '' : cmdFn(Number(inp.value)));
    const go = () => fire(b, cmd(), opt);
    b.addEventListener('click', go);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    hoverCmd(b, cmd);
    inp.addEventListener('input', () => setText(sendCode, cmd()));
    return h('div', { class: 'field' }, h('label', { class: 'inp' }, inp, h('small', {}, unit)), b);
  }
  function seg(options, get, set) {
    const box = h('div', { class: 'seg', role: 'group' });
    const paint = () => [...box.children].forEach((b, i) => setClass(b, 'on', options[i][0] === get()));
    for (const [val, label] of options) box.append(h('button', { onclick: () => { set(val); paint(); refresh(); } }, label));
    paint();
    return box;
  }
  const sizeSeg = () => seg([[1, '1 mL'], [2, '2 mL'], [5, '5 mL']], () => size, (v) => { size = v; });

  // ───────────── 부품별 조작 ─────────────
  const charts = {};
  const PANEL = {
    x: () => [
      h('div', { class: 'sec' }, '움직이기 (+ = 앰플 쪽)'),
      h('div', { class: 'jog six' }, [-5, -1, -0.1, 0.1, 1, 5].map((d) => jogBtn('x', d))),
      h('div', { class: 'row' }, cmdBtn('원점 찾기', () => 'HOME x', { act: 'home' }), cmdBtn('뒤로 빼기', () => `GO x ${num(S.cfg.x_park ?? 1)}`)),
      numField('가려는 위치', 'mm', '그 자리로', (v) => `GO x ${v} ${speed.x}`),
      speedRow('x'),
    ],
    z: () => [
      h('div', { class: 'sec' }, '움직이기 (+ = 위)'),
      h('div', { class: 'jog six' }, [-5, -1, -0.1, 0.1, 1, 5].map((d) => jogBtn('z', d))),
      h('div', { class: 'sec' }, '앰플 크기에 맞는 높이로'),
      h('div', { class: 'row three' }, [1, 2, 5].map((n) => cmdBtn(`${n} mL`, () => `ZSET ${n}`))),
      h('div', { class: 'row one' }, cmdBtn('원점 찾기', () => 'HOME z', { act: 'home', confirm: confirmHome })),
      numField('가려는 높이', 'mm', '그 높이로', (v) => `GO z ${v} ${speed.z}`),
      speedRow('z'),
    ],
    cl: () => [
      h('div', { class: 'sec' }, '움직이기 (+ = 열림)'),
      h('div', { class: 'jog six' }, [-5, -1, -0.1, 0.1, 1, 5].map((d) => jogBtn('cl', d))),
      h('div', { class: 'row' },
        cmdBtn('쉬는 자리', () => `GO cl ${num(Math.min(S.cfg.cl_rest ?? 6.2, S.cfg.cl_open ?? 6.2))}`),
        cmdBtn('지나가는 자리', () => `GO cl ${num(S.cfg.cl_open ?? 6.2)}`)),
      h('div', { class: 'row one' }, cmdBtn('원점 찾기', () => 'HOME cl', { act: 'home' })),
      numField('가려는 위치', 'mm', '그 자리로', (v) => `GO cl ${v} ${speed.cl}`),
      speedRow('cl'),
    ],
    rail: () => [
      h('div', { class: 'sec' }, '움직이기'),
      h('div', { class: 'jog' }, jogBtn('rail', -RAIL.cell, '한 칸 뒤'), jogBtn('rail', -20), jogBtn('rail', 20), jogBtn('rail', RAIL.cell, '한 칸 앞')),
      h('div', { class: 'row' },
        cmdBtn('원점 찾기', () => 'HOME rail', { act: 'home', confirm: confirmHome }),
        cmdBtn('다음 칸으로', () => `RAIL 1 ${railSize}`, { act: 'next' })),
      h('div', { class: 'sec' }, '다음 칸으로 갈 때 지나가는 가장 큰 앰플'),
      seg([[0, '없음'], [1, '1 mL'], [2, '2 mL'], [5, '5 mL']], () => railSize, (v) => { railSize = v; }),
      h('div', { class: 'row one' }, cmdBtn('끊긴 이동 마저 가기', () => `RAIL 0 ${railSize}`, { cls: 'ghost' })),
      speedRow('rail'),
    ],
    rot: () => [
      h('div', { class: 'sec' }, '돌리기 (+ = 위에서 보아 반시계)'),
      h('div', { class: 'jog' }, jogBtn('rot', -360, '한 바퀴'), jogBtn('rot', -90), jogBtn('rot', 90), jogBtn('rot', 360, '한 바퀴')),
      numField('각도 (−720 ~ 720)', '°', '정렬 속도로', (v) => `ALIGN ${v}`),
      p('hint', '"정렬 속도로"는 실제 정렬 때와 같은 빠르기로 돕니다 (ALIGN).'),
      speedRow('rot'),
    ],
    servo: () => [
      h('div', { class: 'sec' }, '위 받침 자리'),
      h('div', { class: 'row' }, cmdBtn('1 mL 자리 (뒤로)', () => 'SERVO 1'), cmdBtn('2 · 5 mL 자리 (앞으로)', () => 'SERVO 2')),
      h('div', { class: 'sec' }, '끝 자리 찾기 — 펄스 폭을 직접'),
      numField('400 ~ 2600', 'µs', '보내기', (v) => `SERVO US ${Math.round(v)}`, { step: 10 }),
      h('div', { class: 'row one' }, cmdBtn('서보 힘 빼기', () => 'SERVO OFF', { cls: 'ghost' })),
      p('hint', '끝 자리가 안 맞으면 펄스 폭으로 맞는 값을 찾아 설정값의 서보 자리에 넣습니다.'),
    ],
    break: () => {
      const lcSvg = s('svg', {}), fSvg = s('svg', {});
      charts.lc = lineChart(lcSvg, { span: 20, minSpan: 1 });
      charts.force = lineChart(fSvg, { minSpan: 1 });
      charts.force.set(S.lastForce.map((v) => [v[2], v[1]]));
      const lcBtn = h('button', { class: 'btn', 'data-act': 'lc' }, '힘 흘려 보기');
      lcBtn.addEventListener('click', () => fire(lcBtn, lcOn ? 'LC off' : 'LC on', { after: (r) => { if (r.ok) { lcOn = /ON$/.test(r.raw); refresh(); } } }));
      hoverCmd(lcBtn, () => (lcOn ? 'LC off' : 'LC on'));
      return [
        h('div', { class: 'sec' }, '앰플 크기'),
        sizeSeg(),
        h('div', { class: 'row' }, cmdBtn('높이 맞추기', () => `ZSET ${size}`), cmdBtn('서보 맞추기', () => `SERVO ${size}`)),
        h('div', { class: 'row' },
          cmdBtn('닿는 위치 재기', () => `PROBE ${size}`, { confirm: () => confirmBox({ title: `${size} mL 닿는 위치를 잴까요?`, body: '클램프로 잡고 푸셔가 천천히 다가가 닿으면 멈춥니다.', checks: ['깨는 자리에 그 크기 앰플이 꽂혀 있음', '끌림 표를 잰 뒤 (안 쟀으면 틀린 값이 나옴)'], ok: '재기' }) }),
          cmdBtn('깨기', () => `BREAK ${size}`, { cls: 'pri', act: 'break', confirm: () => confirmBox({ title: `${size} mL 앰플을 깰까요?`, body: '클램프로 잡고 푸셔가 정한 거리까지 밀어 목을 꺾습니다.', checks: ['보안경 · 장갑을 씀', '흡입기를 켬', '깨는 자리에 손이 없음'], ok: '깨기', danger: true }) })),
        h('div', { class: 'sec' }, '푸셔 힘 (지금)'),
        lcSvg,
        h('div', { class: 'row' }, lcBtn, cmdBtn('영점 잡기', () => 'TARE')),
        h('div', { class: 'sec' }, '마지막으로 민 기록 — 간 거리 (mm)에 따른 힘 (N)'),
        fSvg,
        h('div', { class: 'row one' }, h('button', { class: 'btn ghost', onclick: saveForce }, '기록 내려받기 (CSV)')),
      ];
    },
    hall: () => {
      const svg = s('svg', {});
      const lim = S.cfg.hall_on ?? 150;
      charts.hall = lineChart(svg, { span: 30, minSpan: 80, guides: [{ y: lim }, { y: -lim }] });
      const b = h('button', { class: 'btn', 'data-act': 'hall' }, '홀 값 흘려 보기');
      b.addEventListener('click', () => fire(b, hallOn ? 'HALL off' : 'HALL on', { after: (r) => { if (r.ok) { hallOn = /ON$/.test(r.raw); refresh(); } } }));
      hoverCmd(b, () => (hallOn ? 'HALL off' : 'HALL on'));
      return [
        h('div', { class: 'sec' }, '기준에서 벗어난 양'),
        svg,
        p('hint', `점선 (±${trim(lim)})을 넘으면 자석으로 봅니다. 자석 요람이 센서 위를 지날 때 한 번 크게 튑니다.`),
        h('div', { class: 'row one' }, b),
      ];
    },
  };
  function p(cls, text) { return h('p', { class: cls }, text); }
  const num = (v) => String(Number(Number(v).toFixed(3)));

  function saveForce() {
    if (!S.lastForce.length) return;
    const four = S.lastForce.some((v) => v.length > 3);
    const rows = S.lastForce.map((v) => v.join(',')).join('\n');
    download(`force_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}_${S.lastForceCmd.replace(/\s+/g, '')}.csv`,
      `# ${S.lastForceCmd}\nms,N${four ? '(끌림 뺀 힘)' : ''},mm${four ? ',N(로드셀)' : ''}\n${rows}\n`, 'text/csv');
  }

  // ───────────── 고르기 ─────────────
  function pick(id) {
    if (!TITLE[id]) return;
    sel = id;
    localStorage.setItem('ampt.sel', id);
    for (const k of Object.keys(charts)) delete charts[k];
    setText(title, TITLE[id]);
    body.replaceChildren(...PANEL[id]().flat(2).filter(Boolean));
    setText(sendCode, '');
    side.scrollTop = 0;
    refresh();
  }

  // ───────────── 값 반영 ─────────────
  function needs(st, cfg) {
    if (!st) return [];
    const out = [];
    const H = (L) => st.homed.includes(L);
    const cal = (k, yes, no) => out.push(st.nocal.includes(k) ? { ok: false, text: no } : { ok: true, text: yes });
    const xBack = H('X') && st.x <= (cfg.x_park ?? 1) + POS_TOL;
    const clFree = H('C') && st.cl >= Math.min(cfg.cl_rest ?? 6.2, cfg.cl_open ?? 6.2) - POS_TOL;
    if (st.st === 'STOPPED') out.push({ ok: false, text: '정지 상태 — 먼저 "다시 시작"' });
    if (st.warn.includes('LOCK_IGNORE')) out.push({ ok: false, text: '축 사이 안전장치를 꺼 둠 — 부딪힐 것이 없는지 눈으로 보고' });
    const pusher = () => out.push(xBack ? { ok: true, text: '푸셔가 뒤로 빠져 있음' } : { ok: false, text: H('X') ? '푸셔가 앞으로 나와 있음' : '푸셔 원점을 아직 안 찾음' });
    const clamp = () => out.push(clFree ? { ok: true, text: '클램프가 열려 있음' } : { ok: false, text: H('C') ? '클램프가 닫혀 있음' : '클램프 원점을 아직 안 찾음' });
    switch (sel) {
      case 'x': cal('dir_x', '푸셔 방향을 정함', '푸셔 방향을 아직 안 정함'); break;
      case 'cl': cal('dir_cl', '클램프 방향을 정함', '클램프 방향을 아직 안 정함'); break;
      case 'z': cal('dir_z', '높이 방향을 정함', '높이 방향을 아직 안 정함'); pusher(); clamp(); break;
      case 'rail': pusher(); clamp(); cal('dir_rail', '순환 방향을 정함', '순환 방향을 아직 안 정함'); break;
      case 'rot': cal('dir_rot', '회전 방향을 정함', '회전 방향을 아직 안 정함'); break;
      case 'servo': clamp(); break;
      case 'break': {
        pusher(); clamp();
        const zOk = H('Z') && Math.abs(st.z - (cfg[`z_${size}`] ?? -99)) <= POS_TOL;
        out.push(zOk ? { ok: true, text: `높이가 ${size} mL 자리` } : { ok: false, text: `높이가 ${size} mL 자리가 아님` });
        const svOk = st.sv === (size === 1 ? 1 : 2);
        out.push(svOk ? { ok: true, text: '서보가 그 크기 자리' } : { ok: false, text: '서보가 그 크기 자리가 아님' });
        cal(`x_touch_${size}`, `${size} mL 닿는 위치를 잼`, `${size} mL 닿는 위치를 아직 안 잼`);
        break;
      }
      default: break;
    }
    return out;
  }

  function refresh() {
    paintSpeedNote();
    const st = pico.status, cfg = S.cfg, live = pico.link === 'on' && !!st;
    const H = (L) => !!st && st.homed.includes(L);
    map.update(live ? st : null, cfg, sel);

    // 아래 값 띠
    const cell = (id, text, small, q) => {
      const { b, v } = cells[id];
      const html = `${text}${small ? `<small>${small}</small>` : ''}`;
      if (v.dataset.h !== html) { v.dataset.h = html; v.innerHTML = html; }
      setClass(v, 'q', q);
      setClass(b, 'on', id === sel);
    };
    if (live) {
      const clOpen = st.cl >= Math.min(cfg.cl_rest ?? 6.2, cfg.cl_open ?? 6.2) - POS_TOL;
      cell('x', fmt(st.x), 'mm', !H('X'));
      cell('z', fmt(st.z), 'mm', !H('Z'));
      cell('cl', fmt(st.cl, 1), H('C') ? (clOpen ? '열림' : '닫힘') : 'mm', !H('C'));
      cell('rail', fmt(st.rail, 1), 'mm', !H('R'));
      cell('rot', fmt(st.rot, 0), '°', false);
      cell('servo', st.sv === 1 ? '1' : st.sv === 2 ? '2 · 5' : '?', st.sv ? 'mL' : '', !st.sv);
      cell('break', fmt(st.f), 'N', false);
      cell('hall', String(st.hall ?? '—'), '', false);
      if (prev) for (const [id, k] of [['x', 'x'], ['z', 'z'], ['cl', 'cl'], ['rail', 'rail'], ['rot', 'rot']]) setClass(cells[id].b, 'mv', prev[k] !== st[k]);
      prev = st;
    } else {
      for (const id of STRIP) cell(id, '—', '', true);
    }

    // 오른쪽 큰 값 · 설명
    let bigText = '—', bigSmall = '', q = !live, subText = live ? '' : '연결하면 값이 보입니다.';
    if (live) {
      switch (sel) {
        case 'x': bigText = fmt(st.x); bigSmall = H('X') ? 'mm' : 'mm · 원점 전'; q = !H('X');
          subText = H('X') ? `갈 수 있는 범위 0.2 ~ ${trim(cfg.x_max)} mm (뒤로 뺀 자리 ${trim(cfg.x_park)})` : '원점을 찾기 전에는 한 번에 5 mm까지, 천천히 움직입니다.'; break;
        case 'z': bigText = fmt(st.z); bigSmall = H('Z') ? 'mm' : 'mm · 원점 전'; q = !H('Z');
          subText = H('Z') ? `1 mL ${trim(cfg.z_1)} · 2 mL ${trim(cfg.z_2)} · 5 mL ${trim(cfg.z_5)} mm (한계 ${trim(cfg.z_max)})` : '원점을 찾기 전에는 한 번에 5 mm까지, 천천히 움직입니다.'; break;
        case 'cl': bigText = fmt(st.cl, 1); bigSmall = H('C') ? 'mm' : 'mm · 원점 전'; q = !H('C');
          subText = H('C') ? `쉬는 자리 ${trim(Math.min(cfg.cl_rest, cfg.cl_open))} · 지나가는 자리 ${trim(cfg.cl_open)} · 값이 작을수록 닫힘` : '원점을 찾기 전에는 한 번에 5 mm까지, 천천히 움직입니다.'; break;
        case 'rail': bigText = fmt(st.rail, 1); bigSmall = H('R') ? 'mm' : 'mm · 원점 전'; q = !H('R');
          subText = H('R') ? `원점에서 ${st.cell}칸 감 · 지금 깨는 자리에 요람 ${(((3 + st.cell) % 8) + 8) % 8}번`
            : st.warn.includes('JOG_FREE') ? '한도를 푼 상태 — 한 번에 1,200 mm까지 돕니다.' : '원점을 찾기 전에는 한 번에 60 mm까지만 움직입니다.'; break;
        case 'rot': bigText = fmt(st.rot, 0); bigSmall = '°'; subText = '켠 뒤로 돈 각도입니다 (회전은 원점이 없습니다).'; break;
        case 'servo': bigText = st.sv === 1 ? '1' : st.sv === 2 ? '2 · 5' : '?'; bigSmall = st.sv ? 'mL 자리' : '어느 자리인지 모름'; q = !st.sv;
          subText = '1 mL는 위 받침을 뒤로 빼고, 2 · 5 mL는 앞으로 냅니다.'; break;
        case 'break': bigText = fmt(st.f); bigSmall = 'N'; subText = `로드셀 ${trim(st.lc, 0)}회/초 · 힘 한계 ${trim(cfg.f_max)} N`; break;
        case 'hall': bigText = String(st.hall ?? '—'); bigSmall = hallOn ? '센서 값' : '센서 값 (0.5초마다)'; subText = `지난 통과 때 어긋난 양 ${fmt(st.hallerr)} mm`; break;
        default: break;
      }
    }
    const bh = `${bigText}${bigSmall ? `<small>${bigSmall}</small>` : ''}`;
    if (big.dataset.h !== bh) { big.dataset.h = bh; big.innerHTML = bh; }
    setClass(big, 'q', q);
    setText(sub, subText);

    // 먼저 갖춰야 할 것
    const list = needs(live ? st : null, cfg);
    const key = JSON.stringify(list);
    if (need.dataset.k !== key) {
      need.dataset.k = key;
      need.replaceChildren(...list.map((n) => h('li', { class: n.ok ? '' : 'no' }, n.text)));
    }
    need.hidden = !list.length;

    // 버튼: 연결 안 됨 = 못 누름. 원점 전이면 '원점 찾기'를 앞세운다
    const dead = !live;
    for (const b of side.querySelectorAll('button.btn, .seg button')) b.disabled = dead;
    homeAll.disabled = dead;
    const axisHomed = { x: H('X'), z: H('Z'), cl: H('C'), rail: H('R') }[sel];
    const homeBtn = body.querySelector('[data-act="home"]');
    if (homeBtn) setClass(homeBtn, 'pri', live && axisHomed === false);
    const nextBtn = body.querySelector('[data-act="next"]');
    if (nextBtn) setClass(nextBtn, 'soft', live && !H('R'));
    const lcBtn = body.querySelector('[data-act="lc"]');
    if (lcBtn) setText(lcBtn, lcOn ? '힘 흘려 보기 끄기' : '힘 흘려 보기');
    const hallBtn = body.querySelector('[data-act="hall"]');
    if (hallBtn) setText(hallBtn, hallOn ? '홀 값 흘려 보기 끄기' : '홀 값 흘려 보기');
  }

  function renderLog() {
    const last = S.recent.slice(-4);
    logBox.replaceChildren(...last.map((e) => {
      const m = /^(OK|ERR)\b ?(.*)$/.exec(e.raw);
      return h('div', {}, h('time', {}, clock(e.at)),
        e.cmd ? [h('span', { class: 'tx' }, e.cmd), '  →  '] : null,
        m ? [h('span', { class: m[1] === 'OK' ? 'ok' : 'er' }, m[1]), ` ${m[2]}`] : h('span', { class: e.ok ? '' : 'er' }, e.raw));
    }));
  }

  // ───────────── 이어 붙이기 ─────────────
  pico.on('status', refresh);
  pico.on('link', ({ link }) => { if (link !== 'on') { lcOn = hallOn = false; prev = null; } refresh(); });
  pico.on('lc', (m) => { if (m.f !== null) charts.lc?.push((performance.now() - t0) / 1000, m.f); });
  pico.on('hall', (m) => { if (m.dev !== null) charts.hall?.push((performance.now() - t0) / 1000, m.dev); });
  pico.on('force', (m) => charts.force?.push(m.v[2], m.v[1]));
  on('force-reset', () => charts.force?.clear());
  on('cfg', refresh);
  on('recent', renderLog);

  pick(sel);
  renderLog();
  return { show() { refresh(); }, pick };
}
