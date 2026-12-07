// AmpT 관리자 웹 — 틀: 메뉴 · 위 상태 줄 · 정지 · 화면 바꾸기.
// 주소 뒤 ?sim=1 이면 연습 모드로 바로 연다 (&speed=10 = 가짜 기계 빨리 감기 — 자동 확인용).

import { h, setText, setClass, toast } from './ui.js';
import { pico, S, on, go, run, connectSim, reconnectSerial, resume, unsaved } from './state.js';
import { serialSupported } from './transport.js';
import { mountStart } from './screens/start.js';
import { mountOperate } from './screens/operate.js';
import { mountSettings } from './screens/settings.js';
import { mountTests, testsBadge } from './screens/tests.js';
import { mountLog } from './screens/log.js';
import { mountRun } from './screens/run.js';
import { mountFirmware } from './screens/firmware.js';
import { mountDemo } from './screens/demo.js';

const $ = (id) => document.getElementById(id);
const JOB = { HOME: '원점 찾는 중', RAIL: '레일 도는 중', ZSET: '높이 맞추는 중', SERVO: '서보 도는 중', ALIGN: '회전 중', BREAK: '미는 중', MOVE: '움직이는 중', STOPPING: '멈추는 중' };
const WHY = { STOP: '정지를 눌렀습니다.', DOOR: '앞문이 열렸습니다. 문을 닫고 누릅니다.', HALL: '레일 위치가 어긋났습니다. 요람 · 벨트를 살핀 뒤 누르고, 레일 원점을 다시 찾습니다.' };
const SOON = {};                 // 아직 없는 화면 (이름: [제목, 설명]) — 지금은 없다

// ───────────── 화면 ─────────────
const screens = {
  start: { el: $('s-start'), mount: mountStart },
  operate: { el: $('s-operate'), mount: mountOperate },
  settings: { el: $('s-settings'), mount: mountSettings },
  tests: { el: $('s-tests'), mount: mountTests },
  log: { el: $('s-log'), mount: mountLog },
  run: { el: $('s-run'), mount: mountRun },
  firmware: { el: $('s-firmware'), mount: mountFirmware },
  demo: { el: $('s-demo'), mount: mountDemo },
};
export function register(name, el, mount) { screens[name] = { el, mount }; }

let shownScreen = null;
function route() {
  // 주소: #/화면 또는 #/화면/안쪽 (예: #/tests/t5)
  let [r, sub] = location.hash.replace(/^#\//, '').split('?')[0].split('/');
  if (!r) r = pico.link === 'on' ? 'operate' : 'start';
  if (!screens[r] && !SOON[r]) { r = 'start'; sub = undefined; }
  for (const a of document.querySelectorAll('#menu a')) setClass(a, 'on', a.dataset.r === r);
  for (const sc of document.querySelectorAll('main > .screen')) sc.hidden = true;
  document.body.dataset.screen = r;                  // 화면마다 틀을 다르게 (LIVE 탭: 정지 버튼을 작게)
  const sc = screens[r];
  if (shownScreen && shownScreen !== sc) shownScreen.api?.hide?.();
  shownScreen = sc ?? null;
  if (sc) {
    if (!sc.api) sc.api = sc.mount(sc.el) ?? {};
    sc.el.hidden = false;
    sc.api.show?.(sub);
  } else {
    const [t, p] = SOON[r];
    $('s-soon').replaceChildren(h('div', { class: 'empty' }, h('h2', {}, t), h('p', {}, p), h('button', { class: 'btn', onclick: () => go('operate') }, '조작 화면으로')));
    $('s-soon').hidden = false;
  }
  setText($('nav-tests'), testsBadge());
  document.title = `AmpT 기계 관리 — ${[...(document.querySelector('#menu a.on')?.childNodes ?? [])].find((n) => n.nodeType === 3)?.textContent ?? ''}`;
}
window.addEventListener('hashchange', route);

// ───────────── 위 상태 줄 · 왼쪽 아래 연결 표시 ─────────────
function paint() {
  const st = pico.status, link = pico.link, live = link === 'on' && !!st;
  setClass($('hdr'), 'off', !live);
  const stEl = $('h-st');
  if (!live) setText(stEl, link === 'opening' ? '연결하는 중' : link === 'mute' ? '답이 없음' : '연결 안 됨');
  else if (st.st === 'IDLE') setText(stEl, '쉬는 중');
  else if (st.st === 'STOPPED') setText(stEl, '정지됨');
  else setText(stEl, [...new Set(st.jobs.map((j) => JOB[j] ?? j))].join(' · ') || '움직이는 중');
  setClass(stEl, 'bad', live && st.st === 'STOPPED' || link === 'mute');
  [...$('h-homed').children].forEach((el, i) => setClass(el, 'on', live && st.homed.includes('XZCR'[i])));
  const door = $('h-door');
  setText(door, !live ? '—' : st.warn.includes('DOOR_IGNORE') ? '안 봄' : st.door ? '열림' : '닫힘');
  setClass(door, 'warn', live && (st.door === 1 || st.warn.includes('DOOR_IGNORE')));
  setText($('h-hall'), live ? String(st.hall ?? '—') : '—');

  setClass(document.body, 'sim', !!(pico.sim && pico.transport));      // 연습 모드 (LIVE 탭: 가짜 기계면 정지 버튼을 안 띄운다)
  const modes = [];
  // 연습 모드는 위에 띠를 띄우지 않는다 — 왼쪽 아래 연결 표시 (주황 점 '연습 모드')로만 알린다
  if (live) {
    const w = [];
    if (st.warn.includes('DOOR_IGNORE')) w.push('앞문');
    if (st.warn.includes('LOCK_IGNORE')) w.push('축 사이 안전장치');
    if (w.length) modes.push(`책상 시험 모드 — ${w.join(' · ')}${w.length > 1 ? '를' : '을'} 끈 상태`);
    if (st.warn.includes('JOG_FREE')) modes.push('돌리기 한도를 푼 상태');
    if (st.warn.includes('FAST')) modes.push('빠른 모드 — 연속 동작용 (끄면 클램프가 쉬는 자리로)');
    if (st.warn.includes('LC_STUCK')) modes.push('힘 센서 값이 굳음 — 로드셀 선 확인');
  }
  const box = $('h-modes'), key = modes.join('|');
  if (box.dataset.k !== key) { box.dataset.k = key; box.replaceChildren(...modes.map((m) => h('div', { class: 'mode', title: m }, m))); }

  const port = $('port');
  port.className = `port ${link === 'on' ? (pico.sim ? 'sim' : 'on') : link === 'mute' ? 'mute' : ''}`;
  setText($('port-t'), link === 'on' ? (pico.sim ? '연습 모드' : 'Pico 연결됨') : link === 'opening' ? '연결하는 중…' : link === 'mute' ? '답이 없음' : '연결 안 됨');
  const r = pico.ready;
  setText($('port-s'), link === 'on' ? `${r ? `${r.fw} ${r.version}` : 'ampt3'}${r?.saved != null ? ` · 저장값 ${r.saved}개` : ''}` : link === 'mute' ? 'USB · 12 V를 껐다 켜기' : serialSupported() ? '시작 화면에서 연결합니다' : '크롬 · 엣지에서 열어야 합니다');

  // 정지
  $('stop').disabled = !pico.transport || link === 'opening';
  const stopped = live && st.st === 'STOPPED';
  $('stopped').hidden = !stopped;
  if (stopped) setText($('stopped-p'), WHY[st.why] ?? `이유: ${st.why}`);
}
pico.on('status', paint);
pico.on('link', paint);
pico.on('ready', paint);
const badge = () => { const n = pico.link === 'on' ? unsaved().length : 0; setText($('nav-unsaved'), n ? `저장 전 ${n}` : ''); paint(); };
on('cfg', badge);
pico.on('link', badge);

// ───────────── 정지 · 다시 시작 ─────────────
async function stopNow() {
  if (!pico.transport) return;
  const r = await pico.stop();
  S.recent.push({ at: Date.now(), cmd: 'STOP', raw: r.raw, ok: r.ok });
  if (!r.ok) toast({ kind: 'bad', title: '정지 명령에 답이 없습니다', hint: '멈추지 않았으면 12 V 플러그를 뽑습니다.', ttl: 20000, key: 'stopfail' });
}
$('stop').addEventListener('click', stopNow);
$('resume').addEventListener('click', async () => { $('resume').setAttribute('aria-busy', 'true'); await resume(); $('resume').removeAttribute('aria-busy'); });
// Space · Esc = 정지. 글자를 넣는 칸에서는 Space를 그대로 둔다. 버튼에 초점이 있어도 Space가 그 버튼을 누르지 않게 막는다
window.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLElement && (e.target.matches('input:not([type=checkbox]):not([type=range]), textarea, select') || e.target.isContentEditable);
  if (e.key === 'Escape' || ((e.key === ' ' || e.code === 'Space') && !typing)) {
    if (e.key !== 'Escape') { e.preventDefault(); e.stopPropagation(); }
    if (!e.repeat) stopNow();
  }
}, true);
window.addEventListener('keyup', (e) => {            // 버튼은 Space를 뗄 때 눌린다 → 그것도 막는다
  if ((e.key === ' ' || e.code === 'Space') && e.target instanceof HTMLElement && e.target.matches('button, [role=button], a')) { e.preventDefault(); e.stopPropagation(); }
}, true);

// ───────────── 끊김 · 다시 붙기 ─────────────
pico.on('link', ({ link, why }) => {
  if (link === 'off' && why && S.wanted) {
    toast({ kind: 'bad', title: 'Pico 연결이 끊겼습니다', hint: 'USB를 다시 꽂으면 저절로 붙습니다. 12 V가 켜져 있으면 USB를 뽑은 채 12 V부터 껐다 켭니다.', ttl: 20000, key: 'lost',
      actions: [{ label: '시작 화면으로', pri: false, run: () => go('start') }] });
  }
  if (link === 'on' && location.hash === '') route();
});
if (serialSupported()) {
  navigator.serial.addEventListener('connect', () => { if (S.wanted && !pico.transport) setTimeout(() => reconnectSerial(), 600); });
}
on('connected', () => { if ((location.hash || '#/start') === '#/start' && !pico.sim) toast({ title: '연결됐습니다', hint: '조작 화면에서 움직여 볼 수 있습니다.', actions: [{ label: '조작 화면으로', run: () => go('operate') }], key: 'conn' }); });

// ───────────── 시작 ─────────────
const q = new URLSearchParams(location.search);
if (q.has('live')) {             // …/admin/?live=<주소> — # 이 없는 모양 (발표 덱 · 문서의 링크가 # 뒤를 잘라먹어도 되게). LIVE 탭으로 넘긴다
  const v = q.get('live');
  q.delete('live');
  const rest = q.toString();
  history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}#/demo?live=${encodeURIComponent(v)}`);
}
screens.demo.api = mountDemo(screens.demo.el);       // LIVE 탭은 미리 만들어 둔다 — 메뉴의 빨간 점이 라이브 서버가 살아 있는지 알려 준다
paint();
route();
if (q.has('sim')) connectSim({ timeScale: Number(q.get('speed')) || 1 }).then(() => { if (!location.hash) go('operate'); });
else if (serialSupported() && localStorage.getItem('ampt.auto') === '1') reconnectSerial();
on('connected', () => { if (!pico.sim) localStorage.setItem('ampt.auto', '1'); });

window.ampt = { pico, S, run };      // 개발자 도구 · 자동 확인에서 들여다보는 손잡이
