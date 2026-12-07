// 시험 안내 — 시험 목록과, 한 시험을 단계로 따라가는 화면. 절차 내용은 procedures/*.js (데이터)에 있고 여기는 틀이다.
// 어디까지 했는지 · 적은 값은 이 브라우저에 남는다 (ampt.test.<id>). 기계 설정값은 SET으로 바로 들어가고, 저장은 '저장' 단계에서.

import { h, s, fmt, trim, setText, setClass, toast, confirmBox } from '../ui.js';
import { pico, S, on, go, run, unsaved } from '../state.js';
import { lineChart } from '../chart.js';
import { saveToMachine, showVal } from '../save.js';
import { easy } from '../config-names.js';
import { PROCS, LATER } from '../procedures/index.js';
import { setResult, listResults, resultsText, copyText, stamp } from '../results.js';
import { camrefCtl } from '../camref.js';

const val = (x, c) => (typeof x === 'function' ? x(c) : x);
const tie = (t) => String(t).replace(/(\d) (mm|mL|N|초|번|개|칸)/g, '$1\u00A0$2');      // 숫자와 단위가 줄 끝에서 갈라지지 않게
const blank = () => ({ step: 0, v: {}, pick: {}, did: {}, say: {}, n: 1, finished: 0 });
function load(id) { try { return { ...blank(), ...JSON.parse(localStorage.getItem(`ampt.test.${id}`) || '{}') }; } catch { return blank(); } }
function keep(id, st) { try { localStorage.setItem(`ampt.test.${id}`, JSON.stringify(st)); } catch { /* 저장소를 못 쓰는 환경 */ } }

/** 같은 명령이 이어지면 ×n으로 줄여 쓴다 */
function compress(cmds) {
  const out = [];
  for (const c of cmds) { const l = out[out.length - 1]; if (l && l[0] === c) l[1] += 1; else out.push([c, 1]); }
  // 두 명령이 번갈아 되풀이되면 (SERVO 1 → SERVO 2 → …) 그것도 묶는다
  if (out.length >= 6 && out.every((x, i) => x[1] === 1 && x[0] === out[i % 2][0])) return `(${out[0][0]} → ${out[1][0]}) ×${out.length / 2}`;
  return out.map(([c, n]) => (n > 1 ? `${c} ×${n}` : c)).join(' → ');
}

const PIC = {
  left: () => s('svg', { viewBox: '0 0 260 74' }, s('rect', { x: 20, y: 12, width: 220, height: 50, rx: 25, fill: 'none', stroke: '#2A3E41', 'stroke-width': 2 }),
    s('path', { d: 'M185 12H80', stroke: 'currentColor', 'stroke-width': 3 }), s('path', { d: 'M92 4l-13 8 13 8', fill: 'none', stroke: 'currentColor', 'stroke-width': 3 }),
    s('circle', { cx: 150, cy: 12, r: 9, fill: '#0B1618', stroke: 'currentColor', 'stroke-width': 2 })),
  right: () => s('svg', { viewBox: '0 0 260 74' }, s('rect', { x: 20, y: 12, width: 220, height: 50, rx: 25, fill: 'none', stroke: '#2A3E41', 'stroke-width': 2 }),
    s('path', { d: 'M75 12h105', stroke: 'currentColor', 'stroke-width': 3 }), s('path', { d: 'M168 4l13 8-13 8', fill: 'none', stroke: 'currentColor', 'stroke-width': 3 }),
    s('circle', { cx: 110, cy: 12, r: 9, fill: '#0B1618', stroke: 'currentColor', 'stroke-width': 2 })),
};

export function mountTests(root) {
  let P = null;            // 지금 연 시험
  let st = null;           // 그 시험의 진행 상태
  let running = null;      // { i, n, cmd } — 버튼 하나가 명령 여러 개를 차례로 보내는 중
  let last = null;         // 마지막 답
  let lastCmds = null;
  let hallRes = { peak: null, count: null, flipped: false };
  let chart = null, t0 = performance.now(), forceAt = 0, visible = false;
  const el = {};

  const ctx = () => ({ cfg: S.cfg, st: pico.status, v: st.v, n: st.n, last, hall: hallRes, did: !!st.did[st.step] });
  const store = () => keep(P.id, st);
  const cref = camrefCtl({ send: (cmds) => send(cmds), store: () => store() });     // '앰플 기준점' 단계 (Pi 카메라)

  // ───────────── 목록 ─────────────
  function renderList() {
    const rows = PROCS.map((p) => {
      const t = load(p.id);
      const state = t.finished ? ['done', `끝남 · ${stamp(t.finished)}`] : (t.step > 0 || Object.keys(t.did).length) ? ['doing', `${t.step + 1} / ${p.steps.length} 단계`] : ['', '안 함'];
      return h('a', { class: 'trow', href: `#/tests/${p.id}` }, h('b', {}, p.title), h('span', { class: `tstate ${state[0]}` }, state[1]), h('p', {}, p.cap));
    });
    const later = LATER.map((p) => h('div', { class: 'trow later' }, h('b', {}, p.title), h('p', {}, p.cap)));
    const res = listResults();
    root.className = 'screen list';
    root.replaceChildren(
      h('div', { class: 'head' }, h('h2', {}, '시험'), h('span', { class: 'cap' }, '남은 시험을 단계로 안내합니다. 하다가 닫아도 어디까지 했는지 이 브라우저에 남습니다')),
      h('div', { class: 'tlist' }, rows, later),
      h('aside', { class: 'live' },
        h('h4', {}, '끝낸 시험의 결과'),
        res.length ? h('ul', { class: 'reslist' }, res.map((r) => h('li', {}, r.text, h('small', {}, stamp(r.at))))) : h('p', { class: 'hint' }, '시험을 끝내면 정한 값과 본 것이 한 줄씩 여기에 모입니다.'),
        res.length ? h('button', { class: 'btn', onclick: async () => { const ok = await copyText(resultsText()); toast(ok ? { title: '결과를 복사했습니다', hint: '단톡이나 메모에 붙여 넣습니다.' } : { kind: 'bad', title: '복사하지 못했습니다', hint: '기록 화면에서 글을 직접 골라 복사합니다.' }); } }, '결과 복사') : null));
    const n = PROCS.filter((p) => load(p.id).finished).length;
    setText(document.getElementById('nav-tests'), `${n} / ${PROCS.length}`);
  }

  // ───────────── 한 시험 ─────────────
  function open(p) {
    P = p; st = load(p.id); running = null; last = null; lastCmds = null; hallRes = { peak: null, count: null, flipped: false };
    if (st.step >= p.steps.length) st.step = 0;
    root.className = 'screen proc';
    el.steps = h('ol', { class: 'steps' });
    el.now = h('div', { class: 'now' });
    el.live = h('aside', { class: 'live' });
    root.replaceChildren(
      h('div', { class: 'head' }, h('a', { class: 'back', href: '#/tests' }, '시험 목록'), h('h2', {}, p.title), h('span', { class: 'cap' }, p.cap),
        h('button', { class: 'btn sm ghost sp', onclick: restart }, '처음부터 다시')),
      el.steps, el.now, el.live);
    buildLive();
    renderSteps(); renderNow(); renderMemo(); paintLive();
  }

  async function restart() {
    if (running) return;
    if (!(await confirmBox({ title: '이 시험을 처음부터 다시 할까요?', body: '여기서 고른 답과 적은 메모가 지워집니다. 기계에 넣은 설정값은 그대로입니다.', ok: '처음부터' }))) return;
    st = blank(); store(); renderSteps(); renderNow(); renderMemo();
  }

  function renderSteps() {
    el.steps.replaceChildren(...P.steps.map((sp, i) => h('li', { class: i === st.step ? 'on' : i < st.step ? 'done' : '' },
      h('button', { onclick: () => goStep(i), 'aria-current': i === st.step ? 'step' : null }, h('i', {}, i + 1), sp.t, sp.small ? h('small', {}, sp.small) : null))));
  }
  function goStep(i) {
    if (running) return;
    st.step = Math.max(0, Math.min(P.steps.length - 1, i));
    store(); renderSteps(); renderNow();
    el.now.scrollTop = 0;
  }

  const nowKey = () => { const sp = P.steps[st.step]; return `${st.step}|${nextOK(sp, st.step, ctx())}|${sp.custom === 'cradles' ? atK0(pico.status) : ''}`; };
  function nextOK(sp, i, c) {
    if (sp.canNext && !sp.canNext(c)) return false;
    if (sp.custom === 'cradles') return Object.keys(st.v.cr ?? {}).length >= 8;
    if (sp.ask && !sp.ask.repeat) { const o = sp.ask.opts[st.pick[i]]; return !!o?.ok; }
    return true;
  }

  // ───────────── 명령 차례로 보내기 ─────────────
  async function send(cmds, { hall, after, confirm } = {}) {
    if (running) return false;
    if (pico.link !== 'on') { toast({ kind: 'bad', title: 'Pico가 연결되지 않았습니다', hint: '시작 화면에서 연결한 뒤 누릅니다.', key: 'nolink', actions: [{ label: '시작 화면으로', run: () => go('start') }] }); return false; }
    if (confirm && !(await confirmBox(confirm))) return false;
    const mine = P;
    const track = hall ? trackHall() : null;
    running = { i: 0, n: cmds.length, cmd: '' };
    const box = el.now; box.dataset.busy = '1';
    let ok = true;
    for (const [i, cmd] of cmds.entries()) {
      running.i = i; running.cmd = cmd; paintRun();
      last = await run(cmd);
      if (!last.ok) { ok = false; break; }
    }
    if (track) { if (!ok) await run('HALL off', { silent: true }); hallRes = track.stop(); }
    if (cmds.some((c) => !/^(set|get|hall|tare|lc)\b/i.test(c))) await freshStatus();       // 움직였으면 새 상태 (칸 번호 · 원점)를 받고 그린다
    running = null; lastCmds = cmds; delete box.dataset.busy;
    if (P !== mine) return ok;                       // 그 사이 다른 시험으로 갔다
    if (ok) { st.did[st.step] = true; after?.(ctx()); }
    store(); renderNow(); renderMemo();
    return ok;
  }
  const freshStatus = () => new Promise((resolve) => {
    const off = pico.on('status', () => { off(); clearTimeout(t); resolve(); });
    const t = setTimeout(() => { off(); resolve(); }, 900);
  });
  function paintRun() {
    for (const b of el.now.querySelectorAll('button')) b.disabled = true;
    const sp = el.now.querySelector('.sent');
    if (sp && running) sp.replaceChildren(`보내는 중 ${running.i + 1} / ${running.n} `, h('code', {}, running.cmd));
  }

  /** 한 바퀴 도는 동안 홀 값을 지켜본다: 가장 크게 벗어난 값 · 자석으로 본 횟수 */
  function trackHall() {
    const onV = S.cfg.hall_on ?? 150, offV = S.cfg.hall_off ?? 100;
    let peak = 0, edges = 0, inside = false, n = 0, far = 0;
    const off = pico.on('hall', (p) => {
      if (typeof p.dev !== 'number') return;
      n += 1;
      const a = Math.abs(p.dev);
      if (a > Math.abs(peak)) peak = p.dev;
      if (a >= onV) far += 1;
      if (!inside && a >= onV) { inside = true; edges += 1; } else if (inside && a < offV) inside = false;
    });
    // HALL on은 켠 순간의 값을 기준으로 잡는다 → 자석 위에서 출발하면 (레일 원점 직후) 그래프가 거꾸로 보인다
    return { stop() { off(); return n ? { peak, count: edges, flipped: far > n / 2 } : { peak: null, count: null, flipped: false }; } };
  }

  // ───────────── 가운데: 지금 단계 ─────────────
  function renderNow() {
    const i = st.step, sp = P.steps[i], c = ctx();
    const kids = [h('h3', {}, tie(val(sp.h, c)))];
    if (sp.p) kids.push(h('p', {}, tie(val(sp.p, c))));
    if (sp.list) kids.push(h('ul', { class: 'checks' }, sp.list.map((t) => h('li', {}, t))));
    if (sp.size) {
      kids.push(h('div', { class: 'sizes' }, h('span', {}, '앰플 크기'), h('div', { class: 'seg' }, [1, 2, 5].map((n) => h('button', { class: st.n === n ? 'on' : '', onclick: () => { if (running) return; st.n = n; store(); renderNow(); } }, `${n} mL`)))));
    }
    if (sp.custom === 'cradles') kids.push(cradlesUI(c));
    if (sp.custom === 'save') kids.push(saveUI());
    if (sp.custom === 'camref') kids.push(cref.ui(st)); else cref.stop();
    if (sp.acts) {
      kids.push(h('div', { class: 'did' },
        sp.acts.map((a) => h('button', { class: `btn ${a.pri ? 'pri' : ''}`, onclick: () => send(a.cmds(ctx()), { hall: a.hall, after: a.after, confirm: a.confirm?.(ctx()) }) }, val(a.label, c))),
        h('span', { class: 'sent' }, lastCmds && st.did[i] ? ['방금 보낸 명령 ', h('code', {}, compress(lastCmds))] : null)));
    }
    const note = sp.note ? val(sp.note, c) : '';
    if (note) kids.push(h('p', { class: 'note' }, note));
    if (sp.fields) {
      const need = new Map();
      const box = h('div', { class: 'tfields' }, sp.fields.map((f) => {
        const inp = h('input', f.text ? { type: 'text', value: st.v[f.key] ?? '', placeholder: '없으면 비워 둡니다', maxlength: 200 } : { type: 'number', step: 'any', inputmode: 'decimal', value: st.v[f.key] ?? '', placeholder: '숫자' });
        inp.addEventListener('input', () => {
          if (f.text) st.v[f.key] = inp.value.trim() || undefined;
          else st.v[f.key] = inp.value === '' || Number.isNaN(Number(inp.value)) ? undefined : Number(inp.value);
          store(); renderMemo();
          for (const [b, k] of need) b.disabled = st.v[k] === undefined;
        });
        return h('label', { class: f.text ? 'wide' : '' }, h('span', {}, f.label), h('div', { class: `inp ${f.text ? 'txt' : ''}` }, inp, f.unit ? h('small', {}, f.unit) : null));
      }));
      kids.push(box);
      if (sp.apply) {
        kids.push(h('div', { class: 'did' }, sp.apply.map((a) => {
          const b = h('button', { class: 'btn sm', disabled: a.need && st.v[a.need] === undefined, onclick: () => send(a.cmds(ctx())) }, a.label);
          if (a.need) need.set(b, a.need);
          return b;
        })));
      }
    }
    if (sp.ask) {
      kids.push(h('div', { class: 'q' }, val(sp.ask.q, c)));
      kids.push(h('div', { class: `pick ${sp.ask.opts.length === 3 ? 'three' : ''}` }, sp.ask.opts.map((o, oi) => h('button', { class: st.pick[i] === oi ? 'sel' : '', onclick: () => pick(oi) },
        o.pic ? PIC[o.pic]() : null, h('b', {}, o.label), o.desc ? h('p', {}, o.desc) : null))));
    }
    if (st.say[i]) kids.push(h('p', { class: 'say', role: 'status' }, st.say[i]));
    const lastStep = i === P.steps.length - 1;
    const ok = nextOK(sp, i, c);
    kids.push(h('div', { class: 'foot' },
      h('button', { class: 'btn pri', id: 't-next', disabled: !ok, onclick: () => (lastStep ? finish() : goStep(i + 1)) }, lastStep ? '시험 끝내기' : `다음 — ${P.steps[i + 1].t}`),
      !ok && !lastStep ? h('button', { class: 'btn ghost', onclick: () => goStep(i + 1) }, '이 단계 건너뛰기') : null,
      (sp.troubles ?? []).map((t) => h('button', { class: 'btn ghost', onclick: () => { st.say[i] = t.say; store(); renderNow(); } }, t.label))));
    el.now.replaceChildren(...kids);
    el.nowKey = nowKey();
  }

  async function pick(oi) {
    if (running) return;
    const i = st.step, sp = P.steps[i], o = sp.ask.opts[oi], c = ctx();
    if (o.cmds && !(await send(o.cmds(c)))) return;
    if (o.set) Object.assign(st.v, o.set);
    if (o.push) { const [k, v] = o.push(c); (st.v[k] ??= []).push(v); }
    st.say[i] = o.say ?? '';
    if (sp.ask.repeat) delete st.pick[i]; else st.pick[i] = oi;
    store(); renderNow(); renderMemo();
  }

  // 요람 칸 맞춤 (시험 6): 한 칸씩 보내며 맞음 · 빈 칸 · 어긋남을 적는다
  const atK0 = (stt) => (stt && stt.homed.includes('R') && stt.cell != null ? (((3 + stt.cell) % 8) + 8) % 8 : null);
  function cradlesUI(c) {
    const cur = atK0(c.st), cr = st.v.cr ?? {};
    const tag = { ok: '맞음', empty: '빈 칸', fixed: '보정함' };
    const chips = h('div', { class: 'crs' }, [0, 1, 2, 3, 4, 5, 6, 7].map((n) => h('div', { class: `${n === cur ? 'cur' : ''} ${cr[n] ?? ''}` }, h('i', {}, n), h('span', {}, cr[n] ? tag[cr[n]] : n === cur ? '지금' : '—'))));
    if (cur === null) return h('div', {}, chips, h('p', { class: 'note' }, '레일 원점을 아직 찾지 않았습니다. 앞 단계에서 레일 원점부터 찾습니다.'));
    const mark = (state) => async () => {
      if (!(await send(['RAIL 1 0']))) return;
      (st.v.cr ??= {})[cur] = state; store(); renderNow();
    };
    const off = h('input', { type: 'number', step: 'any', inputmode: 'decimal', placeholder: '예: 0.4 또는 −0.3' });
    const fix = async () => {
      const d = Number(off.value);
      if (off.value === '' || Number.isNaN(d) || d === 0) { toast({ kind: 'err', title: '어긋난 양을 숫자로 넣습니다', hint: '지나쳐 멈췄으면 +, 못 미쳤으면 −입니다.' }); return; }
      const now = S.cfg[`cr_${cur}`] ?? 0, next = Number((now + d).toFixed(2));
      if (Math.abs(next) > 5) { toast({ kind: 'err', title: '보정은 ±5 mm까지입니다', hint: `지금 보정 ${trim(now)} mm에 ${trim(d)} mm를 더하면 범위를 넘습니다. 요람이 벨트에 제대로 걸렸는지 봅니다.` }); return; }
      if (!(await send([`SET cr_${cur} ${next}`, 'RAIL 0 0']))) return;
      st.v.worst = Math.max(st.v.worst ?? 0, Math.abs(d));
      (st.v.cr ??= {})[cur] = 'fixed'; store(); renderNow(); renderMemo();
    };
    return h('div', {}, chips,
      h('div', { class: 'q' }, Object.keys(cr).length >= 8 ? `여덟 칸을 다 봤습니다. 지금 깨는 자리에는 요람 ${cur}번이 있습니다. 더 보려면 계속 보낼 수 있습니다.` : `지금 깨는 자리에 요람 ${cur}번이 와 있습니다. 가운데에 섰나요?`),
      h('div', { class: 'did' },
        h('button', { class: 'btn pri', onclick: mark(cr[cur] === 'fixed' ? 'fixed' : 'ok') }, '맞아요 — 다음 칸으로'),
        h('button', { class: 'btn', onclick: mark('empty') }, '빈 칸이에요 — 다음 칸으로')),
      cur === 0
        ? h('p', { class: 'hint' }, '요람 0번 (자석 요람)은 기준이라 보정값이 없습니다. 0번이 어긋나 있으면 메모에 적고 펌웨어 담당에게 알립니다.')
        : h('div', { class: 'tfields' }, h('label', {}, h('span', {}, `어긋난 양 — 지나쳤으면 +, 못 미쳤으면 − (지금 보정 ${trim(S.cfg[`cr_${cur}`] ?? 0)} mm)`), h('div', { class: 'inp' }, off, h('small', {}, 'mm'))),
          h('button', { class: 'btn', onclick: fix }, '보정 넣고 그 자리에서 다시 맞추기')));
  }

  function saveUI() {
    const diffs = pico.link === 'on' ? unsaved() : [];
    const force = !!P.forceSave;
    return h('div', {},
      diffs.length ? h('ul', { class: 'diff' }, diffs.map((d) => h('li', {}, h('span', {}, easy(d.name), ' ', h('code', {}, d.name)), h('span', { class: 'num' }, showVal(d.was), ' → ', h('b', {}, showVal(d.now))))))
        : h('p', { class: 'note' }, pico.link !== 'on' ? '연결한 뒤에 저장할 수 있습니다.' : force ? '바뀐 설정값은 없습니다. 끌림 표를 남기려면 그래도 저장합니다.' : '바뀐 값이 없어 저장할 것이 없습니다.'),
      h('div', { class: 'did' }, h('button', { class: 'btn pri', disabled: pico.link !== 'on' || (!diffs.length && !force), onclick: async () => {
        const r = await saveToMachine({ force, why: P.title });
        if (r === 'saved') { st.did[st.step] = true; store(); }
        renderNow(); renderMemo();
      } }, diffs.length ? `${diffs.length}개 값 기계에 저장` : '기계에 저장')));
  }

  async function finish() {
    const text = P.summary(ctx());
    setResult(P.id, P.title, text);
    st.finished = Date.now(); store();
    toast({ title: `${P.title} — 끝냈습니다`, hint: text, ttl: 7000, key: 'fin', actions: [{ label: '결과 복사', pri: false, run: async () => { await copyText(resultsText()); toast({ title: '결과를 복사했습니다' }); } }] });
    go('tests');
  }

  // ───────────── 오른쪽: 실시간 값 · 적은 값 ─────────────
  const LIVE = {
    hall: { title: '홀 센서 — 기준에서 벗어난 양', chart: () => ({ span: 55, minSpan: 400, guides: [{ y: S.cfg.hall_on ?? 150 }, { y: -(S.cfg.hall_on ?? 150) }] }), sub: '돌리는 동안 그래프가 그려집니다' },
    lc: { title: '푸셔 힘', chart: () => ({ span: 25, minSpan: 2 }), sub: '' },
    door: { title: '앞문', sub: '' },
    cradle: { title: '깨는 자리에 온 요람', sub: '' },
  };
  function buildLive() {
    const L = LIVE[P.live];
    chart = null; t0 = performance.now();
    el.big = h('div', { class: 'big' });
    el.sub = h('p', { class: 'hint' }, L?.sub ?? '');
    el.memo = h('div', { class: 'memo' });
    const kids = [];
    if (L) {
      kids.push(h('h4', {}, L.title), el.big, el.sub);
      if (L.chart) { const svg = s('svg', {}); kids.push(svg); chart = lineChart(svg, L.chart()); }
    }
    kids.push(el.memo);
    el.live.replaceChildren(...kids);
    setClass(el.memo, 'top', !L);
  }
  const bigText = (v, unit) => { el.big.replaceChildren(...(unit ? [v, h('small', {}, unit)] : [v])); };
  function paintLive() {
    if (!P || !visible) return;
    const stt = pico.status, live = pico.link === 'on' && !!stt;
    if (P.live === 'lc') {
      bigText(live ? fmt(stt.f) : '—', 'N');
      if (live && performance.now() - forceAt > 400) chart.push((performance.now() - t0) / 1000, stt.f ?? 0);
    } else if (P.live === 'door') {
      bigText(!live ? '—' : stt.door ? '열림' : '닫힘');
      setText(el.sub, !live ? '' : `위 받침: ${stt.sv === 1 ? '1 mL 자리 (뒤)' : stt.sv === 2 ? '2 · 5 mL 자리 (앞)' : '자리 모름'}${stt.warn.includes('DOOR_IGNORE') ? ' · 책상 시험 모드라 열려도 멈추지 않습니다' : ''}`);
    } else if (P.live === 'cradle') {
      const n = live ? atK0(stt) : null;
      bigText(n === null ? '—' : String(n), n === null ? '' : '번');
      setText(el.sub, !live ? '' : n === null ? '레일 원점을 찾으면 보입니다' : `원점에서 ${stt.cell}칸 · 레일 ${trim(stt.rail, 1)} mm`);
    } else if (P.live === 'hall' && !el.big.firstChild) bigText('—');
    // 다음 버튼이 켜질 조건 (원점을 찾았는지 등)이 바뀌면 그 단계만 다시 그린다 — 글자를 넣는 중이면 건드리지 않는다
    if (!running && !el.now.contains(document.activeElement?.matches?.('input') ? document.activeElement : null) && nowKey() !== el.nowKey) renderNow();
  }
  function renderMemo() {
    if (!P) return;
    const rows = P.memo(ctx());
    el.memo.replaceChildren(...rows.map(([label, v, code, unit]) => h('div', {}, h('span', {}, label, code ? [' ', h('code', {}, code)] : null),
      h('span', { class: `mv ${v === null || v === undefined ? 'none' : ''} ${typeof v === 'string' && v.length > 7 ? 'txt' : ''}` }, v === null || v === undefined ? '—' : typeof v === 'number' ? trim(v, 3) : String(v), unit && v !== null && v !== undefined ? h('small', {}, unit) : null))));
  }

  pico.on('status', paintLive);
  pico.on('link', () => { if (visible && P) { paintLive(); if (!running) renderNow(); } });
  pico.on('hall', (p) => { if (!visible || P?.live !== 'hall' || typeof p.dev !== 'number') return; bigText(fmt(p.dev, 0), '지금'); chart.push((performance.now() - t0) / 1000, p.dev); });
  pico.on('force', (p) => { if (!visible || P?.live !== 'lc') return; forceAt = performance.now(); chart.push((forceAt - t0) / 1000, p.v[1]); });
  on('cfg', () => { if (!visible || !P) return; renderMemo(); if (P.steps[st.step].custom === 'camref') cref.paint(); if (!running && !el.now.contains(document.activeElement?.matches?.('input') ? document.activeElement : null) && P.steps[st.step].custom === 'save') renderNow(); });

  return {
    show(sub) {
      visible = true;
      const p = PROCS.find((x) => x.id === sub);
      if (!p) { P = null; renderList(); return; }
      if (P !== p || !root.classList.contains('proc')) open(p); else { renderNow(); renderMemo(); paintLive(); }
    },
    hide() { visible = false; cref.stop(); },
  };
}

/** 메뉴 옆 '끝낸 시험 n / m' — 화면을 열기 전에도 보이게 */
export function testsBadge() {
  let n = 0;
  for (const p of PROCS) { try { if (JSON.parse(localStorage.getItem(`ampt.test.${p.id}`) || '{}').finished) n += 1; } catch { /* 넘어감 */ } }
  return `${n} / ${PROCS.length}`;
}
