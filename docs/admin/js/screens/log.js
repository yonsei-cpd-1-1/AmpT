// 기록 — Pico와 주고받은 모든 줄 (시각과 함께) 보기 · 내려받기, 끝낸 시험의 결과 요약 복사.
// 상태를 묻는 줄 (STATUS)과 흘러오는 값 (LC · HALL)은 많아서 평소엔 숨긴다. 내려받는 파일에는 다 들어간다.

import { h, toast, download, setText } from '../ui.js';
import { pico, S, on } from '../state.js';
import { listResults, resultsText, copyText, stamp } from '../results.js';

const SHOW_MAX = 1500;
const two = (n) => String(n).padStart(2, '0');
const hms = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
const hmsm = (ms) => `${hms(ms)}.${String(new Date(ms).getMilliseconds()).padStart(3, '0')}`;

export function mountLog(root) {
  let visible = false, hideQuiet = true, shown = 0;
  const lines = h('div', { class: 'lines', tabindex: 0, 'aria-label': '주고받은 줄' });
  const count = h('span', { class: 'cap' });
  const res = h('div', {});
  const quiet = h('input', { type: 'checkbox', checked: true, onchange: () => { hideQuiet = quiet.checked; rebuild(); } });

  const row = (e) => {
    const bad = e.dir === 'err' || /^(#\d+ )?ERR/.test(e.text);
    const ev = /^EV /.test(e.text);
    return h('div', { class: `ln ${e.dir} ${bad ? 'bad' : ev ? 'ev' : ''} ${e.quiet ? 'quiet' : ''}` }, h('time', {}, hms(e.at)), h('i', {}, e.dir === 'tx' ? '→' : e.dir === 'rx' ? '←' : '!'), h('span', {}, e.text));
  };
  const want = (e) => !(hideQuiet && (e.quiet || e.k === 'force'));        // 미는 동안의 FORCE 줄 (1초에 11줄)도 흘러오는 값이다
  function rebuild() {
    const list = S.log.filter(want).slice(-SHOW_MAX);
    lines.replaceChildren(...(list.length ? list.map(row) : [h('p', { class: 'hint' }, pico.link === 'on' ? '아직 주고받은 줄이 없습니다.' : '연결하면 주고받는 줄이 여기에 쌓입니다.')]));
    shown = list.length;
    lines.scrollTop = lines.scrollHeight;
    paintCount();
  }
  function paintCount() { setText(count, `모두 ${S.log.length.toLocaleString('ko-KR')}줄${hideQuiet ? ` · 보이는 줄 ${shown.toLocaleString('ko-KR')}` : ''}`); }
  on('log', (e) => {
    if (!visible) return;
    if (want(e)) {
      const stick = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40;       // 맨 아래를 보고 있을 때만 따라 내려간다
      if (!shown) lines.replaceChildren();
      lines.append(row(e)); shown += 1;
      if (shown > SHOW_MAX + 200) { for (let i = 0; i < 200; i++) lines.firstElementChild.remove(); shown -= 200; }
      if (stick) lines.scrollTop = lines.scrollHeight;
    }
    paintCount();
  });

  function save() {
    if (!S.log.length) { toast({ title: '내려받을 줄이 없습니다' }); return; }
    const d = new Date();
    const name = `ampt_log_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.txt`;
    const head = [`# AmpT 관리자 웹 기록 — ${d.toLocaleString('ko-KR')}${pico.sim ? ' · 연습 모드 (가짜 기계)' : ''}`, `# 펌웨어 ${pico.ready ? `${pico.ready.fw} ${pico.ready.version}` : '?'} · > 보낸 줄, < 받은 줄, ! 웹이 남긴 말`];
    const rt = resultsText();
    if (rt) head.push(...rt.split('\n').map((l) => `# ${l}`));
    download(name, `${head.join('\n')}\n${S.log.map((e) => `${hmsm(e.at)} ${e.dir === 'tx' ? '>' : e.dir === 'rx' ? '<' : '!'} ${e.text}`).join('\n')}\n`);
  }

  function renderResults() {
    const list = listResults();
    res.replaceChildren(
      h('h4', {}, '끝낸 시험의 결과'),
      list.length ? h('ul', { class: 'reslist' }, list.map((r) => h('li', {}, r.text, h('small', {}, stamp(r.at))))) : h('p', { class: 'hint' }, '시험 화면에서 시험을 끝내면 정한 값과 본 것이 한 줄씩 여기에 모입니다.'),
      list.length ? h('button', { class: 'btn', onclick: async () => { const ok = await copyText(resultsText()); toast(ok ? { title: '결과를 복사했습니다', hint: '단톡이나 메모에 붙여 넣습니다.' } : { kind: 'bad', title: '복사하지 못했습니다', hint: '위 글을 직접 골라 복사합니다.' }); } }, '결과 복사') : null);
  }

  root.replaceChildren(
    h('div', { class: 'head' }, h('h2', {}, '기록'), count,
      h('label', { class: 'switch sp' }, quiet, h('span', { class: 'tr' }), '상태 묻는 줄 · 흘러오는 값 숨기기'),
      h('button', { class: 'btn sm', onclick: save }, '전체 내려받기')),
    lines,
    h('aside', { class: 'live' }, res,
      h('p', { class: 'hint' }, '기록은 이 탭을 닫으면 사라집니다. 남겨야 하면 [전체 내려받기]로 파일을 받아 둡니다. 가장 오래된 줄부터 8,000줄까지만 가지고 있습니다.')));

  return { show() { visible = true; rebuild(); renderResults(); }, hide() { visible = false; } };
}
