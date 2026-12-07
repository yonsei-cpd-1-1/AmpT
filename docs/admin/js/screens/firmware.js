// 펌웨어 — 지금 버전 보기와, 새 펌웨어 (fw/ampt3.uf2)를 굽는 순서 안내.
// 굽기 모드로 보내는 방법은 tools/pico.py reboot_to_bootsel과 같다 (포트를 1200 bps로 열었다 닫기).

import { h, toast, setText } from '../ui.js';
import { pico, S, disconnect, go } from '../state.js';
import { WebSerialTransport, serialSupported } from '../transport.js';
import { backup } from '../save.js';

export function mountFirmware(root) {
  let info = null, infoState = 'loading';
  const now = h('div', { class: 'result' });
  const file = h('div', { class: 'result' });
  const off = h('input', { type: 'checkbox', onchange: () => paint() });
  const boot = h('button', { class: 'btn pri', onclick: toBoot }, '굽기 모드로 보내기');
  const bak = h('button', { class: 'btn', onclick: async () => { if (await backup('펌웨어 굽기 전')) toast({ title: '지금 값을 파일로 받았습니다' }); } }, '지금 설정값 파일로 받기');
  const dl = h('a', { class: 'btn', href: 'fw/ampt3.uf2', download: 'ampt3.uf2' }, 'ampt3.uf2 내려받기');

  async function toBoot() {
    if (pico.sim) { toast({ kind: 'err', title: '연습 모드에서는 굽지 않습니다', hint: '시작 화면에서 연결을 끊고 실제 Pico로 합니다.' }); return; }
    if (!serialSupported()) return;
    boot.setAttribute('aria-busy', 'true');
    try {
      let port = pico.transport?.port ?? null;
      if (port) await disconnect();
      else port = (await WebSerialTransport.pick())?.port ?? null;
      if (!port) return;
      await WebSerialTransport.rebootToBootsel(port);
      toast({ title: '굽기 모드로 보냈습니다', hint: '몇 초 안에 "RP2350" 드라이브가 뜹니다. 안 뜨면 USB를 뽑고, Pico의 BOOTSEL 버튼을 누른 채 다시 꽂습니다.', ttl: 15000 });
    } catch (e) {
      toast({ kind: 'bad', title: '굽기 모드로 보내지 못했습니다', hint: `USB를 뽑고, Pico의 BOOTSEL 버튼을 누른 채 다시 꽂으면 같은 드라이브가 뜹니다. (${e?.message ?? e})`, ttl: 20000 });
    } finally { boot.removeAttribute('aria-busy'); }
  }

  function paint() {
    const r = pico.ready, on = pico.link === 'on';
    now.replaceChildren(h('dl', {},
      h('dt', {}, 'Pico에 든 것'), h('dd', {}, on ? (pico.sim ? '연습 모드 (가짜 기계)' : r ? `${r.fw} ${r.version}` : 'ampt3') : '연결 안 됨 — 연결하면 보입니다'),
      on && r?.saved != null ? [h('dt', {}, '저장된 값'), h('dd', {}, `${r.saved}개`)] : null));
    if (infoState === 'ok') {
      file.className = 'result';
      file.replaceChildren(h('dl', {},
        h('dt', {}, '올려 둔 파일'), h('dd', {}, `${info.fw} ${info.version} (${info.board})`),
        h('dt', {}, '만든 때'), h('dd', {}, `${info.built}${info.commit ? ` · 소스 ${info.commit}${info.dirty ? ' + 커밋 안 한 변경' : ''}` : ''}`),
        h('dt', {}, '크기'), h('dd', {}, `${Math.round(info.size / 1024)} KB`)));
    } else {
      file.className = 'result bad';
      file.replaceChildren(h('p', {}, infoState === 'loading' ? '파일 정보를 읽는 중입니다.' : '이 주소에는 펌웨어 파일이 아직 없습니다. 펌웨어 담당에게 파일을 받거나, 노트북에서 tools/pico flash ampt3로 굽습니다.'));
    }
    dl.hidden = infoState !== 'ok';
    boot.disabled = !off.checked || !serialSupported();
    bak.disabled = !on;
  }

  const step = (n, title, ...kids) => h('li', {}, h('i', {}, n), h('div', {}, h('h3', {}, title), ...kids));
  root.replaceChildren(
    h('div', { class: 'head' }, h('h2', {}, '펌웨어'), h('span', { class: 'cap' }, 'Pico에 든 프로그램을 새것으로 바꿉니다. 펌웨어 담당이 바꾸라고 했을 때만 합니다')),
    h('div', { class: 'flow' }, h('ol', { class: 'steps-big' },
      step(1, '지금 든 것과 올려 둔 파일을 봅니다', h('p', {}, '버전 숫자가 같아도 만든 때가 다르면 다른 파일일 수 있습니다.'), now, file),
      step(2, '지금 설정값을 파일로 받아 둡니다', h('p', {}, '굽는다고 저장된 값이 지워지지는 않지만, 혹시 몰라 받아 둡니다.'), h('div', { class: 'acts' }, bak)),
      step(3, '12 V 어댑터를 끕니다', h('p', {}, '굽는 동안 모터 드라이버에 전기가 들어가 있으면 안 됩니다. 12 V 플러그를 뽑고 USB만 꽂아 둡니다.'),
        h('div', { class: 'acts' }, h('label', { class: 'switch' }, off, h('span', { class: 'tr' }), h('span', {}, '12 V 플러그를 뽑았습니다')))),
      step(4, 'Pico를 굽기 모드로 보냅니다', h('p', {}, '누르면 연결이 끊기고, 몇 초 뒤 노트북에 "RP2350"이라는 드라이브가 뜹니다 (USB 메모리처럼 보입니다).'), h('div', { class: 'acts' }, boot)),
      step(5, '파일을 그 드라이브에 끌어다 놓습니다', h('p', {}, '아래 파일을 내려받아 "RP2350" 드라이브에 끌어다 놓습니다. 드라이브가 저절로 사라지면 다 구워진 것입니다 (맥은 "제대로 꺼내지 않았다"는 알림이 뜨는데 괜찮습니다).'), h('div', { class: 'acts' }, dl)),
      step(6, '다시 켜고 연결합니다', h('p', {}, 'USB를 뽑고 → 12 V를 켜고 → USB를 꽂은 뒤 시작 화면에서 다시 연결합니다. 연결 결과의 "저장된 값" 개수가 굽기 전과 같은지 봅니다.'),
        h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: () => go('start') }, '시작 화면으로'))))),
    h('aside', { class: 'aside' },
      h('h3', {}, '굽기 모드가 안 될 때'),
      h('ol', {}, h('li', {}, 'USB를 뽑습니다.'), h('li', {}, 'Pico 위의 흰 BOOTSEL 버튼을 누른 채 USB를 다시 꽂습니다.'), h('li', {}, '"RP2350" 드라이브가 뜨면 버튼을 놓고 5번부터 합니다.')),
      h('h3', {}, '구운 뒤 달라지는 것'),
      h('ul', { class: 'plain' }, h('li', {}, '저장된 설정값과 끌림 표는 그대로 남습니다.'), h('li', {}, '원점과 임시값 (책상 시험 모드 등)은 전원을 켤 때마다 처음으로 돌아갑니다.'), h('li', {}, '새 펌웨어에 설정값이 늘었으면 이 웹의 설정값 목록도 같이 올라와 있어야 합니다.'))));

  fetch('fw/ampt3.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j) => { info = j; infoState = 'ok'; }).catch(() => { infoState = 'none'; }).finally(paint);
  pico.on('link', paint); pico.on('ready', paint);
  paint();
  return { show() { paint(); } };
}
