// 연속 동작 — 한 칸 보내고 (RAIL 1 <크기>) 깨기 (BREAK <크기>)를 되풀이한다. 점 정렬 (카메라)은 없다.
// 발표 시연의 순서 프로그램 (Pi, live/)과는 별개다. 이 화면은 시험 9 (연속)와 빈 요람으로 한 바퀴 돌려 보는 데 쓴다.
// '빠르게' = 펌웨어 빠른 모드 (SET fast 1, protocol3 7절): 시작할 때 켜고 끝 · 그만하기에서 끈다 (끄면 클램프가 쉬는 자리로).

import { h, trim, toast, confirmBox } from '../ui.js';
import { pico, S, go, run, confirmHome } from '../state.js';
import { explain } from '../errors.js';
import { setResult } from '../results.js';

// 레일이 움직이기 시작한 뒤 끊긴 것 (→ RAIL 0으로 마저 감)과 움직이기 전에 거절된 것 (→ RAIL 1을 다시)을 가른다
const INTERRUPTED = new Set(['STOP', 'DOOR', 'HALL']);

export function mountRun(root) {
  const J = { state: 'idle', size: 1, want: 6, dry: false, n: 0, ok: 0, rows: [], empty: new Set(), soft: false, redo: false, prepared: false, cur: null, err: null,
    fast: localStorage.getItem('ampt.run.fast') === '1', busyMs: 0, timed: 0 };
  try { for (const [n, s] of Object.entries(JSON.parse(localStorage.getItem('ampt.test.t6') || '{}').v?.cr ?? {})) if (s === 'empty') J.empty.add(Number(n)); } catch { /* 시험 6을 안 했으면 빈 칸 표시 없이 시작 */ }
  const busy = () => J.state === 'running';
  const atK0 = () => { const s = pico.status; return s && s.homed.includes('R') && s.cell != null ? (((3 + s.cell) % 8) + 8) % 8 : null; };

  const left = h('div', { class: 'runl' }), right = h('aside', { class: 'live' });
  root.replaceChildren(h('div', { class: 'head' }, h('h2', {}, '연속 동작'), h('span', { class: 'cap' }, '한 칸씩 보내며 깨기만 되풀이합니다. 점 정렬 (카메라)은 하지 않습니다')), left, right);

  function row(n, kind, r) {
    J.rows.push({ at: Date.now(), n, kind, raw: r?.raw ?? '', f: r?.f ?? {}, ms: r?.ms ?? 0 });
  }
  function halt(r, cmd) {
    J.state = 'paused';
    J.err = { r, cmd, x: r.code === 'STOP' ? { title: '정지를 눌러 멈췄습니다', hint: '오른쪽 아래 [다시 시작]을 누른 뒤 [이어서 하기]를 누릅니다. 원점이 지워진 축이 있으면 원점부터 찾습니다.', fix: {} } : explain(r, { cfg: S.cfg, status: pico.status }) };
    paint();
  }
  async function send(cmd) {
    const r = await run(cmd, { silent: true });
    if (!r.ok) { halt(r, cmd); return null; }
    return r;
  }

  const fastOn = () => J.fast && !J.dry;
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  async function fastOff() {                     // 끄면 펌웨어가 클램프를 쉬는 자리로 돌린다 (약 0.5초)
    if (!pico.status?.warn.includes('FAST') && !J.fastSet) return;
    J.fastSet = false;
    await run('SET fast 0', { silent: true });
    await wait(1500);
  }
  async function loop() {
    J.state = 'running'; J.soft = false; J.err = null; paint();
    if (!J.prepared) {
      if (fastOn()) {
        const r = await run('SET fast 1', { silent: true });
        if (!r.ok) {
          halt(r, 'SET fast 1');
          if (r.code === 'ARG') { J.err.x = { title: '기계의 펌웨어에 빠른 모드가 없습니다', hint: '펌웨어 화면에서 새 펌웨어 (0.2)를 굽거나, \'빠르게\'를 끄고 시작합니다.', fix: {} }; paint(); }
          return;
        }
        J.fastSet = true;
      } else await fastOff();                      // 전에 켜 둔 채면 끄고 시작 (클램프가 쉬는 자리로 간 뒤)
      for (const c of J.dry ? [`ZSET ${J.size}`] : [`ZSET ${J.size}`, `SERVO ${J.size}`]) if (!(await send(c))) return;
      J.prepared = true;
    }
    let skipped = 0;
    while (J.n < J.want) {
      if (J.soft) { J.state = 'paused'; paint(); return; }
      const railCmd = `RAIL ${J.redo ? 0 : 1} ${J.size}`;
      const t1 = performance.now();
      const r = await run(railCmd, { silent: true });
      if (!r.ok) { J.redo = J.redo || INTERRUPTED.has(r.code) || r.timeout || r.lost; halt(r, railCmd); return; }
      J.redo = false;
      const n = typeof r.f.cradle === 'number' ? r.f.cradle : atK0();
      J.cur = n;
      if (J.empty.has(n)) {
        row(n, 'skip');
        if (J.dry) J.n += 1;                         // 레일만 돌릴 때는 빈 칸도 한 칸으로 센다
        paint();
        if (++skipped >= 8 && !J.dry) { halt({ ok: false, code: 'EMPTY', raw: '' }, ''); J.err.x = { title: '여덟 칸이 모두 빈 칸으로 표시돼 있습니다', hint: '위 요람 줄에서 앰플이 있는 칸을 눌러 표시를 풉니다.', fix: {} }; paint(); return; }
        continue;
      }
      skipped = 0;
      if (J.dry) { J.n += 1; J.ok += 1; row(n, 'pass', r); paint(); continue; }
      paint();
      const b = await run(`BREAK ${J.size}`, { silent: true });
      J.n += 1;
      if (b.ok) { J.ok += 1; J.busyMs += performance.now() - t1; J.timed += 1; row(n, 'ok', b); paint(); } else { row(n, 'fail', b); halt(b, `BREAK ${J.size}`); return; }
    }
    if (fastOn()) await fastOff();
    J.state = 'done';
    const fails = J.rows.filter((x) => x.kind === 'fail').map((x) => x.n);
    const avg = J.timed ? ` · 한 개 평균 ${(J.busyMs / J.timed / 1000).toFixed(1)}초${J.fast ? ' (빠른 모드)' : ''}` : '';
    const text = J.dry ? `연속 (깨지 않고 레일만): ${J.n}칸 돎` : `시험 9 연속 ${J.size} mL: ${J.ok} / ${J.n}개 끝까지 밂 · 멈춘 요람 ${fails.length ? fails.join(', ') : '없음'}${avg}`;
    setResult(J.dry ? 't9dry' : 't9', '시험 9 — 연속', text);
    toast({ title: '연속 동작이 끝났습니다', hint: J.dry ? text : `${text}. 깨졌는지는 눈으로 확인합니다.`, ttl: 9000, key: 'rundone' });
    paint();
  }

  async function start() {
    if (pico.link !== 'on') { toast({ kind: 'bad', title: 'Pico가 연결되지 않았습니다', hint: '시작 화면에서 연결합니다.', key: 'nolink', actions: [{ label: '시작 화면으로', run: () => go('start') }] }); return; }
    const s = pico.status;
    const miss = ['X', 'Z', 'C', 'R'].filter((L) => !s?.homed.includes(L));
    if (miss.length) { toast({ kind: 'err', title: '원점을 다 찾은 뒤에 시작합니다', hint: '푸셔 · 높이 · 클램프 · 레일 원점이 모두 필요합니다.', key: 'nohome', actions: [{ label: '전체 원점 찾기', run: () => confirmHome('HOME').then((ok) => ok && run('HOME')) }] }); return; }
    const ok = await confirmBox(J.dry
      ? { title: `깨지 않고 레일만 ${J.want}칸 돌릴까요?`, body: `높이를 ${J.size} mL 자리로 맞춘 뒤 한 칸씩 보냅니다.`, checks: ['레일 주변에 손 · 공구가 없음', `요람에 ${J.size} mL보다 큰 앰플이 없음`], ok: '돌리기' }
      : { title: `${J.size} mL 앰플 ${J.want}개를 연속으로 깰까요?`, body: '한 칸 보내고 깨기를 되풀이합니다. 멈추려면 정지 (Space)를 누릅니다.', checks: ['보안경 · 장갑을 씀, 흡입기를 켬', `요람의 앰플이 모두 ${J.size} mL`, '빈 칸 표시가 실제 요람과 같음', '끌림 표를 잰 크기임', '12 V 플러그 옆에 한 사람'], ok: '시작', danger: true });
    if (!ok) return;
    Object.assign(J, { n: 0, ok: 0, rows: [], redo: false, prepared: false, err: null, busyMs: 0, timed: 0 });
    loop();
  }
  function resumeRun() {
    if (pico.status?.st === 'STOPPED') { toast({ kind: 'err', title: '먼저 [다시 시작]을 누릅니다', hint: '오른쪽 아래 정지 상태 상자에 있습니다.', key: 'stopped' }); return; }
    loop();
  }

  const KIND = { ok: ['끝까지 밀었음', 'ok'], fail: ['멈춤', 'fail'], skip: ['빈 칸 — 지나감', 'skip'], pass: ['지나감', 'ok'] };
  function paint() {
    const cur = J.cur ?? atK0();
    const lastOf = (n) => [...J.rows].reverse().find((x) => x.n === n)?.kind;
    left.replaceChildren(
      h('div', { class: 'crs big' }, [0, 1, 2, 3, 4, 5, 6, 7].map((n) => {
        const k = lastOf(n);
        return h('button', { class: `${n === cur ? 'cur' : ''} ${J.empty.has(n) ? 'empty' : k === 'ok' || k === 'pass' ? 'ok' : k === 'fail' ? 'bad' : ''}`, disabled: busy(), title: '누르면 빈 칸 표시를 바꿉니다',
          onclick: () => { if (J.empty.has(n)) J.empty.delete(n); else J.empty.add(n); paint(); } },
        h('i', {}, n), h('span', {}, J.empty.has(n) ? '빈 칸' : k === 'ok' ? '밀었음' : k === 'pass' ? '지나감' : k === 'fail' ? '멈춤' : n === cur ? '깨는 자리' : '앰플'));
      })),
      h('p', { class: 'hint' }, '요람 번호입니다 (자석 요람이 0번). 앰플이 없는 요람은 눌러서 빈 칸으로 표시합니다 — 빈 칸은 깨지 않고 지나갑니다. 한 바퀴를 넘기려면 돌아오는 요람의 깬 앰플을 새것으로 바꿔 끼웁니다.'),
      J.rows.length ? h('div', { class: 'tcol runt' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, '순서'), h('th', {}, '요람'), h('th', {}, '결과'), h('th', {}, '기계의 답'))),
        h('tbody', {}, J.rows.map((x, i) => h('tr', { class: KIND[x.kind][1] }, h('td', { class: 'num' }, i + 1), h('td', { class: 'num' }, x.n ?? '—'), h('td', {}, KIND[x.kind][0]), h('td', {}, h('code', {}, x.raw || '—')))).reverse())))
        : h('p', { class: 'hint runempty' }, '시작하면 칸마다 결과가 여기에 쌓입니다.'));

    const kids = [h('h4', {}, J.dry ? '지나간 칸' : '깬 개수'), h('div', { class: 'big' }, String(J.n), h('small', {}, `/ ${J.want}`))];
    if (J.timed) kids.push(h('p', { class: 'hint' }, `한 개 평균 ${(J.busyMs / J.timed / 1000).toFixed(1)}초 (보내기 · 깨기)`));
    if (J.state === 'idle' || J.state === 'done') {
      const cnt = h('input', { type: 'number', min: 1, max: 30, step: 1, value: J.want, inputmode: 'numeric' });
      cnt.addEventListener('input', () => { const v = Math.round(Number(cnt.value)); if (v >= 1 && v <= 30) J.want = v; });
      kids.push(
        h('div', { class: 'sec' }, '앰플 크기'),
        h('div', { class: 'seg' }, [1, 2, 5].map((n) => h('button', { class: J.size === n ? 'on' : '', onclick: () => { J.size = n; paint(); } }, `${n} mL`))),
        h('div', { class: 'sec' }, J.dry ? '몇 칸 돌릴지' : '몇 개 깰지'),
        h('div', { class: 'inp' }, cnt, h('small', {}, J.dry ? '칸' : '개')),
        h('label', { class: 'switch runsw' }, h('input', { type: 'checkbox', checked: J.dry, onchange: (e) => { J.dry = e.target.checked; if (J.dry) J.want = 8; paint(); } }), h('span', { class: 'tr' }), '깨지 않고 레일만 돌리기'),
        J.dry ? null : h('label', { class: 'switch runsw' }, h('input', { type: 'checkbox', checked: J.fast, onchange: (e) => { J.fast = e.target.checked; localStorage.setItem('ampt.run.fast', J.fast ? '1' : '0'); paint(); } }), h('span', { class: 'tr' }), '빠르게 (빠른 모드)'),
        J.dry || !J.fast ? null : h('p', { class: 'hint' }, '영점을 미리 잡고, 클램프가 다 잡을 때 닿게 끝까지 한 번에 밉니다. 깬 뒤 클램프를 바로 벌립니다. 끝나면 클램프가 쉬는 자리로 갑니다.'),
        h('button', { class: 'btn pri wide', onclick: start }, J.state === 'done' ? '다시 시작하기' : J.dry ? '돌리기' : '시작'));
    } else if (J.state === 'running') {
      kids.push(h('p', { class: 'hint' }, J.soft ? '이번 칸이 끝나면 멈춥니다.' : '도는 중입니다. 바로 멈추려면 정지 (Space)를 누릅니다.'),
        h('button', { class: 'btn wide', disabled: J.soft, onclick: () => { J.soft = true; paint(); } }, '이번 칸까지만 하고 멈추기'));
    } else {
      if (J.err) {
        const x = J.err.x;
        kids.push(h('div', { class: 'runerr' }, h('b', {}, x.title), x.hint ? h('p', {}, x.hint) : null, J.err.r.raw ? h('code', {}, `${J.err.cmd} → ${J.err.r.raw}`) : null,
          x.fix?.cmd ? h('button', { class: 'btn sm', onclick: () => confirmHome(x.fix.cmd).then((ok) => ok && run(x.fix.cmd)) }, x.fix.label) : null));
      } else kids.push(h('p', { class: 'hint' }, '멈춰 있습니다.'));
      kids.push(h('button', { class: 'btn pri wide', onclick: resumeRun }, '이어서 하기'),
        h('button', { class: 'btn wide', onclick: async () => { J.state = 'idle'; J.err = null; paint(); if (pico.link === 'on' && pico.status?.st !== 'STOPPED') await fastOff(); } }, '그만하기'));
    }
    right.replaceChildren(...kids);
  }
  pico.on('link', () => { if (pico.link !== 'on' && J.state === 'running') return; paint(); });
  paint();
  return { show() { paint(); } };
}
