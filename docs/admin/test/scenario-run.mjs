// shots.mjs가 도는 순서 — 연속 동작 (M5)과 펌웨어 화면 (M6). 연습 모드, 가짜 기계 10배속.
//   node docs/admin/test/shots.mjs <그림 폴더> docs/admin/test/scenario-run.mjs

export default async function run(p) {
  const priText = `document.querySelector('#s-run .live .btn.pri')?.textContent ?? ''`;
  await p.size(1280, 720);
  await p.open('index.html?sim=1&speed=10#/run');
  await p.until(`window.ampt.pico.link === 'on' && window.ampt.S.cfgOk`);
  await p.js(`await window.ampt.run('SET door_ignore 1'); if (window.ampt.pico.status?.st === 'STOPPED') await window.ampt.run('RESUME');`);
  await p.shot('50_run_idle');

  // 원점 전에는 시작하지 않는다
  await p.click('시작', `document.querySelector('#s-run')`);
  await p.until(`document.querySelector('#toasts .toast.err')`);
  p.check(!(await p.js(`return document.querySelector('dialog[open]');`)), '원점 전에는 확인 창도 안 뜸');
  await p.js(`document.querySelectorAll('#toasts .x').forEach((b) => b.click());`);
  await p.js(`await window.ampt.run('SET dir_rail 0'); await window.ampt.run('HOME');`);
  await p.until(`window.ampt.pico.status?.homed === 'XZCR' && window.ampt.pico.status.st === 'IDLE'`, 60000);

  // 빈 칸 둘 (요람 4 · 5) 표시 → 깨지 않고 한 바퀴
  await p.js(`const b = document.querySelectorAll('#s-run .crs button'); b[4].click();`);
  await p.js(`const b = document.querySelectorAll('#s-run .crs button'); b[5].click();`);
  await p.js(`document.querySelector('#s-run .runsw input').click();`);
  await p.click('돌리기', `document.querySelector('#s-run')`);
  await p.until(`document.querySelector('dialog[open]')`);
  await p.shot('51_run_dry_confirm');
  await p.click('돌리기', `document.querySelector('dialog[open]')`);
  await p.until(`(${priText}).includes('다시 시작하기')`, 120000);
  p.check(await p.js(`return document.querySelectorAll('#s-run .runt tr.skip').length;`) >= 2, '빈 칸은 지나감으로 적힘');
  await p.shot('52_run_dry_done');

  // 3개 깨기 — 도중에 Space → 멈춤 안내 → 다시 시작 → 이어서
  await p.js(`document.querySelector('#s-run .runsw input').click();`);
  await p.js(`const i = document.querySelector('#s-run .live input[type=number]'); i.value = '3'; i.dispatchEvent(new Event('input'));`);
  await p.click('다시 시작하기', `document.querySelector('#s-run')`);
  await p.until(`document.querySelector('dialog[open]')`);
  await p.click('시작', `document.querySelector('dialog[open]')`);
  await p.until(`window.ampt.pico.status?.jobs.includes('BREAK')`, 60000);
  await p.shot('53_run_breaking');
  await p.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));`);
  await p.until(`(${priText}).includes('이어서 하기')`, 20000);
  await p.shot('54_run_stopped');
  await p.click('이어서 하기', `document.querySelector('#s-run')`);
  await p.until(`document.querySelector('#toasts .toast.err')`);                     // 정지 상태라 먼저 [다시 시작]
  await p.click('다시 시작');
  await p.until(`window.ampt.pico.status?.st === 'IDLE'`);
  await p.click('이어서 하기', `document.querySelector('#s-run')`);
  await p.until(`(${priText}).includes('다시 시작하기') || (${priText}).includes('이어서 하기')`, 120000);
  await p.shot('55_run_after_resume');
  console.log('  결과 줄:', await p.js(`return [...document.querySelectorAll('#s-run .runt tbody tr')].map((r) => r.textContent.replace(/\\s+/g, ' ').slice(0, 90));`));
  console.log('  멈춤 안내:', await p.js(`return document.querySelector('#s-run .runerr')?.textContent.slice(0, 200) ?? '(없음)';`));

  // 펌웨어
  await p.js(`location.hash = '#/firmware';`);
  await p.until(`!document.getElementById('s-firmware').hidden && document.querySelector('#s-firmware .result dl')`);
  await p.sleep(600);
  await p.shot('56_firmware');
  p.check(await p.js(`return !document.querySelector('#s-firmware a.btn').hidden;`), '올려 둔 UF2 정보가 보임');
  p.check(await p.js(`return document.querySelector('#s-firmware .btn.pri').disabled;`), '12 V를 껐다고 하기 전에는 굽기 모드 버튼이 꺼져 있음');
}
