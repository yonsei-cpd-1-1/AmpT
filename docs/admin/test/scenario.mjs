// shots.mjs가 도는 순서 (연습 모드, 가짜 기계 8배속).
// M1: 시작 → 연습 모드 → 조작 (회전 90° → 정지 → 다시 시작 → 막힘 안내 → 원점 → 깨는 자리)

export default async function run(p) {
  await p.open('index.html');
  await p.shot('01_start_off');

  await p.open('index.html?sim=1&speed=8#/start');
  await p.until(`window.ampt.pico.link === 'on' && window.ampt.S.cfgOk`);
  await p.shot('02_start_sim');
  // 책상 시험 모드
  await p.js(`document.querySelector('.switch input').click();`);
  await p.until(`window.ampt.pico.status?.warn.includes('DOOR_IGNORE')`);

  await p.click('조작 화면으로');
  await p.until(`!document.getElementById('s-operate').hidden`);
  await p.js(`document.querySelector('#map [data-part=rot]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await p.shot('03_operate_rot');

  // M1 확인: JOG rot 360 (느리게) → 정지 → 정지 상태 → 다시 시작
  await p.js(`const r = document.querySelector('.side input[type=range]'); r.value = 30; r.dispatchEvent(new Event('input'));`);
  await p.click('+360');
  await p.until(`window.ampt.pico.status?.st === 'BUSY'`);
  await p.shot('04_rot_moving');
  await p.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));`);
  await p.until(`window.ampt.pico.status?.st === 'STOPPED'`);
  await p.shot('05_stopped');
  await p.click('다시 시작');
  await p.until(`window.ampt.pico.status?.st === 'IDLE'`);
  p.check(await p.js(`return window.ampt.S.recent.some((e) => e.cmd.startsWith('JOG rot 360') && e.raw === 'ERR STOP');`), '회전이 ERR STOP으로 끝남');

  // 막힘 안내: 레일 (방향 빈칸) → 알림
  await p.js(`document.querySelector('#map [data-part=rail]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await p.click('+20');
  await p.until(`document.querySelector('#toasts .toast.err')`);
  await p.shot('06_rail_nocal');
  await p.js(`document.querySelectorAll('#toasts .x').forEach((b) => b.click());`);

  // 푸셔: 원점 → 값
  await p.js(`document.querySelector('.axes button').click();`);
  await p.click('원점 찾기');
  await p.until(`window.ampt.pico.status?.homed.includes('X') && window.ampt.pico.status.st === 'IDLE'`, 15000);
  await p.click('+5');
  await p.until(`window.ampt.pico.status?.x > 5.9 && window.ampt.pico.status.st === 'IDLE'`);
  await p.shot('07_pusher_homed');
  await p.click('뒤로 빼기');
  await p.until(`window.ampt.pico.status?.x < 1.1 && window.ampt.pico.status.st === 'IDLE'`);

  // 전체 원점 (순환 방향을 정한 뒤) → 깨는 자리 → 깨기
  await p.js(`await window.ampt.pico.send('SET dir_rail 0');`);   // 화면 밖 (터미널 등)에서 바꾼 값 — 저장할 때 다시 읽어 잡아내야 한다
  await p.click('전체 원점 찾기');
  await p.until(`document.querySelector('dialog[open]')`);
  await p.shot('08_home_confirm');
  await p.click('전체 원점 찾기', `document.querySelector('dialog')`);
  await p.until(`window.ampt.pico.status?.homed === 'XZCR' && window.ampt.pico.status.st === 'IDLE'`, 30000);
  await p.js(`document.querySelector('#map [data-part=rail]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await p.click('다음 칸으로');
  await p.until(`window.ampt.pico.status?.cell === 1 && window.ampt.pico.status.st === 'IDLE'`, 15000);
  await p.shot('09_rail_homed');

  await p.js(`document.querySelector('#map [data-part=break]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await p.click('깨기');
  await p.until(`document.querySelector('dialog[open]')`);
  await p.click('깨기', `document.querySelector('dialog')`);
  await p.until(`document.querySelector('#toasts .toast.err')`);       // 높이가 안 맞음 → 안내
  await p.shot('10_break_lock_z');
  await p.click('5 mL 높이로');
  await p.until(`Math.abs(window.ampt.pico.status?.z - 19.5) < 0.01 && window.ampt.pico.status.st === 'IDLE'`, 15000);
  await p.click('힘 흘려 보기');
  await p.click('깨기');
  await p.click('깨기', `document.querySelector('dialog')`);
  await p.until(`window.ampt.S.recent.some((e) => e.raw.startsWith('OK BREAK POS'))`, 30000);
  await p.shot('11_break_done');
  p.check(await p.js(`return window.ampt.S.lastForce.length > 20;`), 'FORCE 줄을 받음');

  // ── M2 설정값: 값 바꾸기 → 비교 → 저장 (백업) → 다시 읽어 확인, 범위 밖, 비우기, 고급 ──
  await p.js(`document.querySelectorAll('#toasts .x').forEach((b) => b.click()); location.hash = '#/settings';`);
  await p.until(`!document.getElementById('s-settings').hidden && document.querySelectorAll('#s-settings tbody tr').length === 5`);
  await p.shot('13_settings_dir');
  await p.click('클램프');
  await p.until(`document.querySelector('#s-settings tbody code')?.textContent === 'cl_1'`);
  const setVal = (name, v) => p.js(`const tr = [...document.querySelectorAll('#s-settings tbody tr')].find((t) => t.querySelector('code').textContent === ${JSON.stringify(name)}); const i = tr.querySelector('input'); i.focus(); i.value = ${JSON.stringify(String(v))}; i.dispatchEvent(new Event('change', { bubbles: true })); i.blur();`);
  await setVal('cl_5', 4.4);
  await setVal('cl_open', 9.8);
  await p.until(`window.ampt.S.cfg.cl_5 === 4.4 && window.ampt.S.cfg.cl_open === 9.8`);
  await setVal('cl_1', 99);                                             // 범위 밖 → 보내지 않고 알림
  await p.until(`document.querySelector('#s-settings .was.bad')?.textContent.includes('사이로')`);
  p.check(await p.js(`return window.ampt.S.cfg.cl_1 === 1.5 && document.getElementById('nav-unsaved').textContent === '저장 전 3';`), '범위 밖 값은 안 나가고, 메뉴에 저장 전 3 (화면 밖에서 바꾼 순환 방향 포함)');
  await p.shot('14_settings_changed');
  await p.click('3개 저장');
  await p.until(`document.querySelector('dialog[open]')`);
  await p.shot('15_settings_save_confirm');
  await p.click('3개 저장', `document.querySelector('dialog')`);
  await p.until(`window.ampt.S.saved.cl_5 === 4.4 && document.getElementById('nav-unsaved').textContent === ''`);
  p.check(await p.js(`const b = JSON.parse(localStorage.getItem('ampt.backups')); return b.length === 1 && b[0].before.cl_5 === 4.6 && b[0].before.dir_rail === null && window.ampt.pico.ready.saved === 24;`), '백업이 남고 저장값 수가 맞음');
  await setVal('cl_5', 4.6);
  await setVal('cl_open', 10.4);
  await p.until(`window.ampt.S.cfg.cl_open === 10.4`);
  await p.click('저장된 값으로 되돌리기');
  await p.click('되돌리기', `document.querySelector('dialog')`);
  await p.until(`window.ampt.S.cfg.cl_5 === 4.4 && window.ampt.S.cfg.cl_open === 9.8`);
  await p.js(`document.querySelector('.switch.adv input').click();`);
  await p.click('고급');
  await p.until(`document.querySelector('#s-settings .advbox h4')`);
  await p.js(`const i = document.querySelector('.advbox input[type=text]'); i.value = 'POS'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));`);
  await p.until(`document.querySelector('.rawout').textContent.includes('OK POS')`);
  await p.shot('16_settings_advanced');

  // 좁은 노트북 (1280 × 720)
  await p.js(`location.hash = '#/operate';`);
  await p.size(1280, 720);
  await p.js(`document.querySelector('#map [data-part=cl]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await p.shot('12_small_laptop');
  await p.size(1440, 900);
}
