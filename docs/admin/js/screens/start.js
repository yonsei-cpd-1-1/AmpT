// 시작 화면: 전원 · 연결을 차례로. 끊겼을 때 되살리는 법과 "OK인데 안 돌 때" 볼 것도 여기에 둔다.

import { h, setText, setClass } from '../ui.js';
import { pico, S, on, go, connectSerial, connectSim, disconnect, setDeskMode } from '../state.js';
import { serialSupported } from '../transport.js';

const SETTING_NAME = {
  dir_x: '푸셔 방향', dir_z: '높이 방향', dir_cl: '클램프 방향', dir_rail: '순환 방향', dir_rot: '회전 방향',
  x_touch_1: '1 mL 닿는 위치', x_touch_2: '2 mL 닿는 위치', x_touch_5: '5 mL 닿는 위치', x_touch_10: '10 mL 닿는 위치 (안 씀)',
  f_max: '힘 한계', lc_cpn: '로드셀 보정값',
};

export function mountStart(root) {
  const ok = serialSupported();
  const connectBtn = h('button', { class: 'btn pri', onclick: async () => { connectBtn.setAttribute('aria-busy', 'true'); await connectSerial(); connectBtn.removeAttribute('aria-busy'); } }, 'Pico 연결');
  const simBtn = h('button', { class: 'btn ghost', onclick: () => connectSim() }, '기계 없이 연습 모드로');
  const dropBtn = h('button', { class: 'btn', onclick: () => disconnect() }, '연결 끊기');
  const result = h('div', { class: 'result', hidden: true });
  let deskBusy = false;
  const desk = h('input', { type: 'checkbox', onchange: async () => { deskBusy = true; desk.disabled = true; await setDeskMode(desk.checked); deskBusy = false; paint(); } });
  const deskNote = h('p', { class: 'note', hidden: true }, '앞문을 안 보는 상태입니다. 케이스 문을 달고 시험할 때는 끕니다.');
  const li = [1, 2, 3, 4, 5].map(() => null);

  li[0] = h('li', {}, h('i', {}, '1'), h('div', {},
    h('h3', {}, '12 V 어댑터를 먼저 켭니다'),
    h('p', {}, 'USB보다 12 V가 먼저입니다. USB가 꽂힌 채 12 V를 켜고 끄면 Pico의 USB가 멈춘 적이 있습니다. 12 V 플러그 옆에 한 사람이 있습니다.')));
  li[1] = h('li', {}, h('i', {}, '2'), h('div', {},
    h('h3', {}, 'Pico의 USB를 이 노트북에 꽂습니다'),
    h('p', {}, '터미널 창 (pico term)이나 다른 탭의 관리자 웹이 열려 있으면 닫습니다. 포트는 한 번에 한 프로그램만 쓸 수 있습니다.')));
  li[2] = h('li', {}, h('i', {}, '3'), h('div', {},
    h('h3', {}, '연결합니다'),
    h('p', {}, ok ? '누르면 브라우저가 포트 목록을 보여 줍니다. "Pico"가 들어간 줄을 고르고 [연결]을 누릅니다.'
      : '이 브라우저는 USB 시리얼을 못 씁니다. 노트북의 크롬이나 엣지로 이 주소를 엽니다 (사파리 · 파이어폭스 · 폰은 안 됩니다).'),
    h('div', { class: 'acts' }, ok ? connectBtn : null, dropBtn, simBtn),
    result));
  li[3] = h('li', {}, h('i', {}, '4'), h('div', {},
    h('h3', {}, '앞문 없이 시험하면 책상 시험 모드를 켭니다'),
    h('p', {}, '앞문 스위치를 달기 전에는 기계가 "문이 열림"으로 보고 움직이지 않습니다. 켜 두면 문을 안 봅니다. 전원을 껐다 켜면 꺼진 상태로 돌아옵니다.'),
    h('div', { class: 'acts' }, h('label', { class: 'switch' }, desk, h('span', { class: 'tr' }), h('span', {}, '책상 시험 모드'))),
    deskNote));
  li[4] = h('li', {}, h('i', {}, '5'), h('div', {},
    h('h3', {}, '조작 화면에서 움직여 봅니다'),
    h('p', {}, '처음에는 축마다 원점을 찾아야 위치를 압니다. 높이 원점은 맨 아래라서, 찾기 전에 깨는 자리를 비웁니다.'),
    h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: () => go('operate') }, '조작 화면으로'))));

  root.append(
    h('div', { class: 'head' }, h('h2', {}, '시작'), h('span', { class: 'cap' }, '켜는 순서는 12 V → USB, 끄는 순서는 USB → 12 V')),
    h('div', { class: 'flow' }, h('ol', { class: 'steps-big' }, li)),
    h('aside', { class: 'aside' },
      h('h3', {}, '연결이 끊겼거나 답이 없을 때'),
      h('ol', {},
        h('li', {}, 'USB를 뽑습니다'),
        h('li', {}, '12 V를 끕니다'),
        h('li', {}, '12 V를 켭니다'),
        h('li', {}, 'USB를 꽂습니다'),
        h('li', {}, '[Pico 연결]을 다시 누릅니다')),
      h('p', {}, '다시 켜면 원점과 책상 시험 모드가 지워집니다. 저장한 설정값은 남습니다.'),
      h('h3', {}, 'OK가 왔는데 축이 안 움직일 때'),
      h('ul', { class: 'plain' },
        h('li', {}, '그 축 드라이버의 EN 점퍼선과 STEP 선이 빠지지 않았는지 봅니다'),
        h('li', {}, '12 V가 켜져 있는지 봅니다'),
        h('li', {}, '푸셔가 안 움직였다고 나오면 (XSTUCK) 위 순서로 12 V까지 껐다 켠 뒤 푸셔 원점을 다시 찾습니다')),
      h('h3', {}, '쉴 때 · 끝낼 때'),
      h('ul', { class: 'plain' },
        h('li', {}, '쉴 때는 12 V를 끕니다 (드라이버가 계속 데워집니다). 끄기 전에 USB부터 뽑습니다'),
        h('li', {}, '선은 12 V를 끈 채 꽂고 뺍니다'),
        h('li', {}, '이상하면 정지, 그래도 안 서면 12 V 플러그를 뽑습니다'))));

  function paint() {
    const link = pico.link, st = pico.status, live = link === 'on';
    setClass(li[2], 'done', live);
    setClass(li[0], 'done', live && !pico.sim);
    setClass(li[1], 'done', live && !pico.sim);
    connectBtn.hidden = live;
    simBtn.hidden = live || link === 'opening';
    dropBtn.hidden = !pico.transport;
    connectBtn.disabled = link === 'opening';
    setText(connectBtn, link === 'opening' ? '연결하는 중…' : link === 'mute' ? '다시 연결' : 'Pico 연결');
    setText(dropBtn, pico.sim ? '연습 모드 끝내기' : '연결 끊기');

    result.hidden = !(live || link === 'mute');
    setClass(result, 'bad', link === 'mute');
    if (live) {
      const r = pico.ready;
      const blanks = (st?.nocal ?? r?.nocal ?? []).filter((k) => k !== 'x_touch_10');
      const rows = [
        ['연결', pico.sim ? '연습 모드 (가짜 기계)' : 'Pico 연결됨'],
        ['펌웨어', r ? `${r.fw} ${r.version}` : 'ampt3'],
        ['저장된 값', r?.saved !== null && r?.saved !== undefined ? `${r.saved}개` : '—'],
        ['아직 안 정한 값', blanks.length ? blanks.map((k) => SETTING_NAME[k] ?? k).join(', ') : '없음', blanks.length ? 'warn' : ''],
      ];
      if (r?.wdt) rows.push(['알림', 'Pico가 스스로 다시 켜진 뒤입니다 — 원점부터 다시', 'warn']);
      if (st?.st === 'STOPPED') rows.push(['상태', st.why === 'DOOR' ? '정지 — 앞문이 열린 것으로 보임 (아래 책상 시험 모드)' : `정지 (${st.why})`, 'warn']);
      const key = JSON.stringify(rows);
      if (result.dataset.k !== key) {
        result.dataset.k = key;
        result.replaceChildren(h('dl', {}, rows.map(([k, v, c]) => [h('dt', {}, k), h('dd', { class: c ?? '' }, v)])));
      }
    } else if (link === 'mute') {
      result.dataset.k = '';
      result.replaceChildren(h('p', {}, '포트는 열렸는데 기계가 답하지 않습니다. 오른쪽 순서대로 USB와 12 V를 껐다 켠 뒤 다시 연결합니다.'));
    }
    const on_ = !!st?.warn.includes('DOOR_IGNORE');
    if (!deskBusy) { desk.checked = live && on_; desk.disabled = !live; }
    deskNote.hidden = !(live && on_);
    setClass(li[3], 'done', live && on_);
  }
  pico.on('link', paint);
  pico.on('status', paint);
  pico.on('ready', paint);
  on('cfg', paint);
  paint();
  return { show: paint };
}
