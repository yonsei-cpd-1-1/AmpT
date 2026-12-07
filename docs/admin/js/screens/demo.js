// LIVE — Pi가 내보내는 라이브 화면 (live/: 정렬 칸 카메라 · 폰 카메라 · 판정)을 이 탭 안에 그대로 띄운다. 기계는 여기서 움직이지 않는다.
// 메뉴와 제목의 빨간 점은 라이브 서버에 닿을 때만 켜진다 (탭을 열기 전에도 15초마다 본다).
// 라이브 화면은 따로 도는 서버라 여기서는 끼워 보이기만 한다. Pico 연결과는 상관없이 열린다.
//   주소는 이 브라우저에만 기억한다 (localStorage 'ampt.live'). 저장소 · 문서에 적지 않는다.
//   …/admin/?live=<주소> (또는 #/demo?live=<주소>)로 열면 그 주소를 기억하고 주소 줄에서는 지운다 (발표 덱 링크용).

import { h, setText, setClass, confirmBox } from '../ui.js';
import { pico } from '../state.js';

const KEY = 'ampt.live';
const KEEP_MS = 60_000;          // 다른 탭으로 가도 이만큼은 붙여 둔다 (오갈 때 바로 보이게). 그 뒤에는 뗀다 — 핫스팟 데이터
const IDLE_CHECK_MS = 15_000;    // 탭을 안 보고 있을 때 서버가 살아 있는지 보는 간격
const REFOCUS_MS = 5000;         // 라이브 화면을 눌러 그쪽 키를 쓴 뒤, 이만큼 지나면 Space 정지가 다시 듣게 초점을 가져온다

const isLocal = (host) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

/** 넣은 글 → { ok, url, origin } 또는 { ok: false, why } */
export function parseLive(text, pageProtocol = location.protocol) {
  let t = String(text ?? '').trim();
  if (!t) return { ok: false, why: '주소를 넣습니다.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `${/^(localhost|127\.|\[::1\]|[^/]*\.local\b)/i.test(t) ? 'http' : 'https'}://${t}`;
  let u;
  try { u = new URL(t); } catch { return { ok: false, why: '주소 모양이 아닙니다. https://… 로 시작하는 주소를 넣습니다.' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, why: 'http · https 주소만 됩니다.' };
  if (u.username || u.password) return { ok: false, why: '주소에 아이디 · 비밀번호를 넣지 않습니다.' };
  if (pageProtocol === 'https:' && u.protocol === 'http:' && !isLocal(u.hostname)) {
    return { ok: false, why: '이 관리자 웹은 https로 열려 있어 http 주소는 브라우저가 막습니다. https 공개 주소를 넣습니다.' };
  }
  u.hash = '';
  return { ok: true, url: u.href, origin: u.origin };
}

function load() { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } }
function save(url) { try { if (url) localStorage.setItem(KEY, url); else localStorage.removeItem(KEY); } catch { /* 저장소를 못 쓰는 환경 */ } }

/** 서버가 살아 있는지 (다른 주소라 답은 못 읽고, 닿는지만 안다) */
async function reachable(origin, ms = 4000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { await fetch(`${origin}/healthz`, { mode: 'no-cors', cache: 'no-store', signal: ctl.signal, referrerPolicy: 'no-referrer' }); return true; }
  catch { return false; }
  finally { clearTimeout(timer); }
}

export function mountDemo(root) {
  let live = parseLive(load());                 // 지금 주소
  let state = live.ok ? 'checking' : 'setup';   // setup | checking | down | on
  let shown = false, editing = false;
  let checkTimer = 0, keepTimer = 0, refocusTimer = 0, misses = 0, tries = 0, checkRun = 0;

  // ── 화면 조각 ──
  const frame = h('iframe', { title: 'AmpT 라이브 화면', allow: 'autoplay; fullscreen', referrerpolicy: 'no-referrer' });
  const dot = h('i', { class: 'ldot' });
  const link = h('div', { class: 'dlink', hidden: true }, '서버 응답 없음');
  const keys = h('div', { class: 'dkeys', hidden: true }, '라이브 화면 키를 쓰는 중 — Space 정지는 화면 밖을 한 번 누르면 다시 듣습니다');
  const bReload = h('button', { class: 'btn sm', onclick: () => reload() }, '다시 붙이기');
  const bAddr = h('button', { class: 'btn sm ghost', onclick: () => { editing = true; paint(); input.focus(); input.select(); } }, '주소 바꾸기');
  const bFull = h('button', { class: 'btn sm pri', onclick: () => full(true) }, '전체 화면');
  const head = h('div', { class: 'head' }, h('h2', { class: 'ltitle' }, dot, 'LIVE'), h('span', { class: 'cap' }, '기계 안 카메라와 바깥 폰 카메라를 실시간으로 봅니다'),
    h('span', { class: 'sp' }), link, bReload, bAddr, bFull);
  const exit = h('div', { class: 'dexit' }, h('button', { class: 'btn sm', onclick: () => full(false) }, '전체 화면 끝내기'));
  const stage = h('div', { class: 'dstage' }, frame, keys, exit);

  const input = h('input', { type: 'url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://…', 'aria-label': '라이브 화면 주소',
    onkeydown: (e) => { if (e.key === 'Enter') apply(input.value); } });
  const err = h('p', { class: 'derr', role: 'alert', hidden: true });
  const picks = h('div', { class: 'dpicks' });
  const bCancel = h('button', { class: 'btn ghost', onclick: () => { editing = false; err.hidden = true; paint(); } }, '취소');
  const setup = h('div', { class: 'dsetup' },
    h('h3', {}, '라이브 화면 주소'),
    h('p', {}, 'Pi가 내보내는 라이브 화면의 주소를 넣습니다. 이 브라우저에만 기억하고, 다음부터는 탭을 열면 바로 뜹니다.'),
    h('div', { class: 'dfield' }, h('div', { class: 'inp' }, input), h('button', { class: 'btn pri', onclick: () => apply(input.value) }, '띄우기'), bCancel),
    err, picks,
    h('ul', { class: 'plain' },
      h('li', {}, '폰 카메라 영상은 https 공개 주소로 띄웠을 때만 같이 나옵니다.'),
      h('li', {}, '이 탭은 보기만 합니다. Pico를 연결하지 않아도 열리고, 기계를 움직이지 않습니다.')));

  const downT = h('h3', {});
  const downP = h('p', {});
  const down = h('div', { class: 'dsetup' }, downT, downP,
    h('ul', { class: 'plain' },
      h('li', {}, 'Pi 전원이 켜져 있는지 (초록 불이 깜빡임)'),
      h('li', {}, 'Pi가 물리는 핫스팟이 켜져 있는지'),
      h('li', {}, 'Pi를 방금 켰다면 그대로 둡니다 — Pi가 꺼져 있을 때 이 주소를 한 번이라도 열었으면, 학교망은 "없는 주소"로 5분쯤 기억합니다. 그 뒤 저절로 뜹니다')),
    h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: () => { tries = 0; check(); } }, '지금 다시 보기'),
      h('button', { class: 'btn ghost', onclick: () => { editing = true; paint(); input.focus(); input.select(); } }, '주소 바꾸기')));

  root.replaceChildren(head, stage, setup, down);

  // ── 주소 ──
  function quick() {
    const list = [];
    if (location.protocol === 'http:') list.push(['같은 핫스팟의 Pi', 'http://ampt.local:8000/']);
    if (isLocal(location.hostname)) list.push(['이 컴퓨터의 연습 화면', 'http://localhost:8000/']);
    picks.replaceChildren(...list.map(([label, url]) => h('button', { class: 'btn sm', onclick: () => apply(url) }, label, h('small', {}, url.replace(/^https?:\/\/|\/$/g, '')))));
    picks.hidden = !list.length;
  }

  function apply(text) {
    const p = parseLive(text);
    if (!p.ok) { setText(err, p.why); err.hidden = false; return false; }
    err.hidden = true; editing = false;
    live = p; save(p.url);
    unload(); state = 'checking'; tries = 0; misses = 0;
    paint(); check();
    return true;
  }

  /** #/demo?live=… 로 들어왔으면 기억하고 주소 줄에서 지운다 (프로젝터에 주소가 남지 않게) */
  function fromHash() {
    const q = location.hash.split('?')[1];
    if (!q) return;
    const v = new URLSearchParams(q).get('live');
    history.replaceState(null, '', `${location.pathname}${location.search}#/demo`);
    if (!v) return;
    const p = parseLive(v);
    // 이미 기억한 주소를 링크가 말없이 바꾸지 못하게 한 번 묻는다
    if (p.ok && live.ok && p.url !== live.url) {
      confirmBox({ title: '라이브 화면 주소를 바꿀까요?', body: `연 링크에 지금 기억한 것과 다른 주소가 들어 있습니다: ${p.origin}`, ok: '바꾸기', cancel: '그대로 두기' })
        .then((yes) => { if (yes) apply(v); });
    } else apply(v);
  }

  // ── 붙이기 · 떼기 ──
  function attach() { if (frame.dataset.src !== live.url) { frame.dataset.src = live.url; frame.src = live.url; } }
  function unload() { if (frame.dataset.src) { delete frame.dataset.src; frame.removeAttribute('src'); } }
  function reload() { if (state !== 'on') { tries = 0; check(); return; } delete frame.dataset.src; attach(); }

  async function check() {
    clearTimeout(checkTimer);
    if (!live.ok) return;
    const mine = ++checkRun;
    const ok = await reachable(live.origin);
    if (mine !== checkRun) return;                             // 그 사이 주소가 바뀌었거나 새로 묻기 시작함
    if (ok) {
      misses = 0;
      if (state !== 'on') { state = 'on'; if (shown) attach(); }
    } else if (state === 'on') {
      misses += 1;                                               // 한두 번 놓친 것은 넘긴다 (라이브 화면도 스스로 다시 붙는다)
    } else { state = 'down'; tries += 1; }
    paint();
    checkTimer = setTimeout(check, !shown && !frame.dataset.src ? IDLE_CHECK_MS : state === 'on' ? 5000 : 3000);
  }

  // ── 전체 화면: 메뉴 · 상태 줄을 감추고 라이브 화면만. 브라우저 전체 화면이 안 되면 창 안에서만 넓힌다 ──
  function full(on) {
    setClass(document.body, 'demo-full', on);
    if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) setClass(document.body, 'demo-full', false); });

  // ── 초점: 라이브 화면 (다른 주소)을 누르면 Space · Esc가 이쪽으로 안 온다 → 기계가 붙어 있으면 알리고 곧 되찾는다 ──
  function focusBack() { clearTimeout(refocusTimer); if (document.activeElement === frame) { frame.blur(); window.focus(); } keys.hidden = true; }
  window.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement !== frame || !pico.transport || pico.sim) return;      // 진짜 기계가 붙어 있을 때만
      keys.hidden = false;
      clearTimeout(refocusTimer);
      refocusTimer = setTimeout(focusBack, REFOCUS_MS);
    }, 0);
  });
  window.addEventListener('focus', () => { clearTimeout(refocusTimer); keys.hidden = true; });

  // ── 그리기 ──
  function paint() {
    const view = editing || !live.ok ? 'setup' : state === 'on' ? 'on' : 'wait';
    stage.hidden = view !== 'on';
    setup.hidden = view !== 'setup';
    down.hidden = view !== 'wait';
    bCancel.hidden = !live.ok;
    if (view === 'setup' && document.activeElement !== input && !input.value) input.value = live.ok ? live.url : '';
    if (view === 'wait') {
      setText(downT, state === 'checking' ? '라이브 화면을 찾는 중입니다' : '라이브 화면에 닿지 않습니다');
      setText(downP, state === 'checking' ? '잠시만 기다립니다.' : `3초마다 다시 봅니다 (${tries}번째). 닿으면 저절로 뜹니다.`);
    }
    const lost = state === 'on' && misses >= 3;
    const air = state === 'on' && !lost;                        // 라이브 서버에 닿는 중
    link.hidden = !(view === 'on' && lost);
    setClass(dot, 'on', air); setClass(dot, 'lost', lost);
    bReload.hidden = bFull.hidden = view !== 'on';
    bAddr.hidden = view === 'setup';
    const nav = document.getElementById('nav-demo');
    if (nav) { setClass(nav, 'on', air); setClass(nav, 'lost', lost); }
    if (view !== 'on' && document.body.classList.contains('demo-full')) full(false);
  }

  quick();
  paint();
  if (live.ok) check();
  return {
    show() {
      shown = true;
      clearTimeout(keepTimer);
      fromHash();
      if (live.ok) { if (state === 'on') attach(); check(); }
      paint();
    },
    hide() {
      shown = false;
      full(false);
      focusBack();
      clearTimeout(keepTimer);
      keepTimer = setTimeout(() => { if (!shown) { unload(); paint(); } }, KEEP_MS);
    },
  };
}
