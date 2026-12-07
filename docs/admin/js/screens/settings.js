// 설정값 화면 (시안 2). 바꾸면 바로 SET (기계에 적용), 저장은 따로 — 비교 목록 · 백업 · SAVE · 다시 읽어 확인.
// 주의: `SET 이름 ?`은 읽기가 아니라 값을 비우는 명령이다 → '비우기' 버튼으로만, 빈칸이 기본인 값에만.

import { h, trim, setText, setClass, confirmBox, toast } from '../ui.js';
import { pico, S, on, run, refreshConfig, unsaved } from '../state.js';
import { backup, saveToMachine, warnFor, showVal as show, plain } from '../save.js';
import { CONFIG } from '../config.gen.js';
import { NAMES, VIEW_GROUPS, viewGroup, easy, unitOf, isFlag } from '../config-names.js';

export function mountSettings(root) {
  let group = localStorage.getItem('ampt.group') || 'dir';
  let adv = false;
  const byGroup = {};
  for (const c of CONFIG) (byGroup[viewGroup(c)] ??= []).push(c);

  const groups = h('ul', { class: 'groups' });
  const cap = h('span', { class: 'cap' }, '바꾼 값은 바로 기계에 적용되고, 저장해야 전원을 꺼도 남습니다');
  const tbody = h('tbody');
  const table = h('table', {}, h('thead', {}, h('tr', {},
    h('th', { style: 'width:40%' }, '무엇'), h('th', { style: 'width:24%' }, '지금 값'), h('th', { style: 'width:12%' }, '처음 값'), h('th', {}, '넣을 수 있는 범위'))), tbody);
  const advBox = h('div', { class: 'advbox', hidden: true });
  const diffList = h('ul', { class: 'diff' });
  const saveP = h('p');
  const saveBtn = h('button', { class: 'btn pri', onclick: saveAll }, '저장');
  const revertBtn = h('button', { class: 'btn', onclick: revertAll }, '저장된 값으로 되돌리기');
  const dumpBtn = h('button', { class: 'btn ghost', onclick: () => backup('지금 값') }, '지금 값 파일로 받기');
  const advSw = h('input', { type: 'checkbox', onchange: () => { adv = advSw.checked; if (!adv && group === 'adv') group = 'dir'; paint(true); } });

  root.append(
    h('div', { class: 'head' }, h('h2', {}, '설정값'), cap),
    h('div', { class: 'gcol' }, groups, h('label', { class: 'switch adv' }, advSw, h('span', { class: 'tr' }), h('span', {}, '고급'))),
    h('div', { class: 'tcol' }, table, advBox),
    h('aside', { class: 'save' }, h('h3', {}, '기계에 저장'), saveP, diffList, saveBtn, revertBtn, dumpBtn));

  // ───────────── 한 줄 ─────────────
  const rows = new Map();     // 이름 → { tr, paint }
  function makeRow(c) {
    const flag = isFlag(c);
    const was = h('span', { class: 'was' });
    const msg = h('span', { class: 'was bad' });
    let input, commitBusy = false;
    async function commit(text) {
      if (commitBusy) return;
      const cur = S.cfg[c.name] ?? null;
      if (text === '' || text === null) { r.paint(); return; }
      const v = Number(text);
      if (!Number.isFinite(v)) { setText(msg, '숫자를 넣습니다'); return; }
      if (v < c.lo || v > c.hi) { setText(msg, `${trim(c.lo, 4)} ~ ${trim(c.hi, 4)} 사이로`); return; }
      setText(msg, '');
      if (v === cur) { r.paint(); return; }
      if (c.name.startsWith('dir_') && cur !== null && !(await confirmBox({ title: `${easy(c.name)}을 바꿀까요?`, body: '방향을 바꾸면 그 축의 원점이 지워져 원점을 다시 찾아야 합니다.', ok: '바꾸기' }))) { r.paint(); return; }
      commitBusy = true;
      await run(`SET ${c.name} ${plain(v)}`);
      commitBusy = false;
      r.paint();
    }
    if (flag) {
      input = h('div', { class: 'seg flag' }, [0, 1].map((v) => h('button', { onclick: () => commit(String(v)) }, String(v))));
    } else {
      const inp = h('input', { type: 'number', step: 'any', inputmode: 'decimal', 'aria-label': easy(c.name) });
      inp.addEventListener('change', () => commit(inp.value.trim()));
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { r.paint(); inp.blur(); } });
      input = h('label', { class: 'val' }, inp, h('small', {}, unitOf(c.name)));
    }
    const clear = c.def === null ? h('button', { class: 'btn ghost sm clr', title: `SET ${c.name} ?`, onclick: async () => {
      if (!(await confirmBox({ title: `${easy(c.name)}을 비울까요?`, body: '비우면 이 값이 필요한 동작이 "아직 안 정한 값"으로 막힙니다. 다시 재서 넣을 때만 비웁니다.', ok: '비우기', danger: true }))) return;
      await run(`SET ${c.name} ?`); r.paint();
    } }, '비우기') : null;
    const mark = h('i'), dmark = h('u');
    const wide = c.hi - c.lo > 1e5;
    const bar = wide ? h('span', { class: 'cap' }, '제한 없음') : h('div', { class: 'rng' }, mark, dmark, h('span', {}, trim(c.lo, 4)), h('span', { class: 'r' }, trim(c.hi, 4)));
    const tr = h('tr', {},
      h('td', {}, h('div', { class: 'k' }, easy(c.name)), h('code', {}, c.name), NAMES[c.name]?.[2] ? h('div', { class: 'why' }, NAMES[c.name][2]) : null),
      h('td', {}, h('div', { class: 'vrow' }, input, clear), was, msg),
      h('td', { class: 'def' }, c.def === null ? '빈칸' : trim(c.def, 4)),
      h('td', {}, bar));
    const pos = (v) => `${Math.max(0, Math.min(100, ((v - c.lo) / (c.hi - c.lo)) * 100)).toFixed(1)}%`;
    const r = {
      tr,
      paint(lock) {
        const v = S.cfg[c.name] ?? null, sv = S.saved[c.name] ?? null;
        const chg = c.keep && S.savedOk && v !== sv;
        setClass(tr, 'chg', chg);
        setClass(tr, 'blank', v === null);
        setText(was, chg ? `저장된 값 ${show(sv)}` : !c.keep && v ? '켜 둔 상태 (저장되지 않음)' : '');
        if (flag) [...input.children].forEach((b, i) => { setClass(b, 'on', v === i); b.disabled = !!lock; });
        else {
          const inp = input.firstChild;
          if (document.activeElement !== inp) inp.value = v === null ? '' : plain(v);
          inp.placeholder = v === null ? '빈칸' : '';
          inp.disabled = !!lock;
        }
        if (clear) clear.disabled = !!lock || v === null;
        if (!wide) {
          mark.hidden = v === null; dmark.hidden = c.def === null;
          if (v !== null) mark.style.left = pos(v);
          if (c.def !== null) dmark.style.left = pos(c.def);
        }
      },
    };
    return r;
  }

  // ───────────── 고급 묶음 아래의 동작 ─────────────
  function buildAdv() {
    const raw = h('input', { type: 'text', placeholder: '명령을 그대로 (예: POS)', 'aria-label': '명령', spellcheck: 'false', autocomplete: 'off' });
    const out = h('code', { class: 'rawout' });
    const sendRaw = async () => {
      const cmd = raw.value.trim();
      if (!cmd) return;
      if (/[^\x20-\x7e]/.test(cmd)) { setText(out, '한글은 기계가 버립니다 — 영문 · 숫자로'); return; }
      if (/^(config|help|\?)$/i.test(cmd)) { setText(out, (/^config$/i.test(cmd) ? (await pico.readConfig()).raw : await pico.help()).join('\n')); return; }
      const r = await run(cmd, { silent: true });
      setText(out, `${r.cmd} → ${r.raw}`);
      if (/^(set|defaults)\b/i.test(cmd)) paint(true);
    };
    raw.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendRaw(); });
    advBox.replaceChildren(
      h('h4', {}, '고급 동작'),
      h('div', { class: 'advrow' },
        h('div', {}, h('b', {}, '모터 풀기'), h('p', {}, '모든 모터의 힘을 빼 손으로 움직일 수 있게 합니다. 원점이 전부 지워집니다.')),
        h('button', { class: 'btn', onclick: async () => { if (await confirmBox({ title: '모터를 모두 풀까요?', body: '원점이 전부 지워집니다. 높이 받침이 내려앉을 수 있으니 깨는 자리를 비웁니다.', ok: '모터 풀기', danger: true })) run('FREE'); } }, '모터 풀기')),
      h('div', { class: 'advrow' },
        h('div', {}, h('b', {}, '처음 값으로 되돌리기'), h('p', {}, '모든 값을 펌웨어의 처음 값으로 바꾸고 끌림 표를 지웁니다. 이어서 저장하면 기계에 저장된 값이 전부 사라집니다.')),
        h('button', { class: 'btn', onclick: defaults }, '처음 값으로')),
      h('div', { class: 'advrow col' },
        h('div', {}, h('b', {}, '명령 직접 보내기'), h('p', {}, '명령표 (docs/protocol3.md)의 명령을 그대로 보냅니다. 움직이는 명령도 그대로 나갑니다.')),
        h('div', { class: 'field' }, h('label', { class: 'inp txt' }, raw), h('button', { class: 'btn', onclick: sendRaw }, '보내기')),
        out));
  }
  async function defaults() {
    const n = unsaved().length;
    if (!(await confirmBox({ title: '모든 값을 처음 값으로 되돌릴까요?', body: '방향 · 닿는 위치 · 높이 · 잡는 자리 같은 지금 값이 전부 처음 값 (빈칸 포함)으로 바뀌고, 끌림 표와 원점도 지워집니다.', checks: ['아직 기계에 저장하기 전까지는, 전원을 껐다 켜면 저장된 값으로 돌아옵니다', n ? `저장하지 않은 바뀐 값 ${n}개도 사라집니다` : '지금 값을 파일로 받아 두고 합니다'], ok: '계속', danger: true }))) return;
    if (!(await confirmBox({ title: '정말 처음 값으로 되돌릴까요?', body: '한 번 더 확인합니다. 되돌린 뒤 [저장]을 누르면 기계에 저장된 값 전부와 끌림 표가 사라집니다.', ok: '처음 값으로 되돌리기', danger: true }))) return;
    await backup('처음 값으로 되돌리기 전');
    const r = await run('DEFAULTS');
    if (r.ok) { await refreshConfig(); toast({ kind: 'err', title: '처음 값으로 되돌렸습니다', hint: '저장하기 전에는 전원을 껐다 켜면 저장된 값으로 돌아옵니다.', ttl: 12000 }); }
  }

  // ───────────── 저장 ─────────────
  async function saveAll() {
    saveBtn.setAttribute('aria-busy', 'true');
    await saveToMachine({ force: S.savedDoubt });
    saveBtn.removeAttribute('aria-busy');
    paint(true);
  }

  async function revertAll() {
    const diffs = unsaved();
    if (!diffs.length) return;
    if (!(await confirmBox({ title: `바꾼 값 ${diffs.length}개를 저장된 값으로 되돌릴까요?`, checks: diffs.slice(0, 14).map((d) => `${easy(d.name)}: ${show(d.now)} → ${show(d.was)}`), ok: '되돌리기' }))) return;
    for (const d of diffs) {
      const r = await run(`SET ${d.name} ${d.was === null ? '?' : plain(d.was)}`);
      if (!r.ok) break;
    }
    paint(true);
  }

  // ───────────── 그리기 ─────────────
  function paint(rebuild) {
    const live = pico.link === 'on' && S.cfgOk;
    const busy = pico.status?.st === 'BUSY';
    const diffs = live ? unsaved() : [];
    const per = {};
    for (const d of diffs) { const g = viewGroup(CONFIG.find((c) => c.name === d.name)); per[g] = (per[g] ?? 0) + 1; }

    const gkey = `${adv}|${group}|${JSON.stringify(per)}`;
    if (groups.dataset.k !== gkey) {
      groups.dataset.k = gkey;
      groups.replaceChildren(...VIEW_GROUPS.filter(([id]) => id !== 'adv' || adv).map(([id, name]) =>
        h('li', {}, h('button', { class: id === group ? 'on' : '', onclick: () => { group = id; localStorage.setItem('ampt.group', id); paint(true); } },
          name, per[id] ? h('small', {}, String(per[id])) : null))));
    }
    if (rebuild || tbody.dataset.g !== group) {
      tbody.dataset.g = group;
      rows.clear();
      const list = byGroup[group] ?? [];
      for (const c of list) rows.set(c.name, makeRow(c));
      tbody.replaceChildren(...[...rows.values()].map((r) => r.tr));
      advBox.hidden = group !== 'adv';
      if (group === 'adv' && !advBox.firstChild) buildAdv();
      root.querySelector('.tcol').scrollTop = 0;
    }
    for (const r of rows.values()) r.paint(!live || busy);
    for (const el of advBox.querySelectorAll('button, input')) el.disabled = !live;

    setText(cap, !live ? '연결하면 기계의 값이 보입니다' : busy ? '움직이는 중에는 값을 바꿀 수 없습니다' : '바꾼 값은 바로 기계에 적용되고, 저장해야 전원을 꺼도 남습니다');
    setClass(cap, 'warn', live && busy);

    // 저장 패널
    const dkey = JSON.stringify(diffs) + live + busy + S.savedDoubt;
    if (diffList.dataset.k !== dkey) {
      diffList.dataset.k = dkey;
      diffList.replaceChildren(...diffs.map((d) => {
        const w = warnFor(d.name, d.now);
        return h('li', {}, h('span', {}, easy(d.name)), h('span', { class: 'num' }, `${show(d.was)} → `, h('b', {}, show(d.now))), w ? h('small', {}, w) : null);
      }));
      setText(saveP, !live ? '연결하면 저장된 값과 바뀐 값을 비교해 보여 줍니다.'
        : diffs.length ? '저장하면 전원을 껐다 켜도 이 값으로 시작합니다. 저장하기 전 값은 파일로 자동 백업됩니다.'
          : S.savedDoubt ? '이 화면에서 바꾼 값은 없습니다. 다만 연결하기 전에 바꾸고 저장하지 않은 값이 있어 보입니다 (기계가 켜질 때 읽은 저장값 수와 다름) — 저장하면 지금 값이 그대로 남습니다.'
            : '지금 값이 기계에 저장된 값과 같습니다.');
      setText(saveBtn, diffs.length ? `${diffs.length}개 저장` : S.savedDoubt ? '지금 값 저장' : '저장할 것 없음');
    }
    saveBtn.disabled = !live || busy || (!diffs.length && !S.savedDoubt);
    revertBtn.disabled = !live || busy || !diffs.length;
    dumpBtn.disabled = !live;
  }
  pico.on('link', () => paint(true));
  let lastBusy = null;
  pico.on('status', (st) => { const b = st.st === 'BUSY'; if (b !== lastBusy) { lastBusy = b; paint(); } });
  on('cfg', () => paint());
  paint(true);
  return { show: () => { paint(true); if (pico.link === 'on' && pico.status?.st !== 'BUSY') refreshConfig(); } };
}
