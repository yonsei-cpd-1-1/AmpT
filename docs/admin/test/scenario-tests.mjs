// shots.mjs가 도는 순서 — 시험 안내 (M4)와 기록 화면 (M3). 연습 모드, 가짜 기계 10배속.
//   node docs/admin/test/shots.mjs <그림 폴더> docs/admin/test/scenario-tests.mjs

export default async function run(p) {
  const act = async (text, confirm, ms = 60000) => {
    await p.js(`window.__n = window.ampt.S.log.length;`);
    await p.click(text, `document.querySelector('#s-tests')`);
    if (confirm) { await p.until(`document.querySelector('dialog[open]')`); await p.click(confirm, `document.querySelector('dialog[open]')`); }
    await p.until(`!document.querySelector('#s-tests .now')?.dataset.busy && window.ampt.S.log.length > window.__n`, ms);
  };
  const cfg = (name) => p.js(`return window.ampt.S.cfg[${JSON.stringify(name)}];`);
  const v = (id) => p.js(`return JSON.parse(localStorage.getItem('ampt.test.${id}') || '{}');`);

  await p.size(1280, 720);
  await p.open('index.html?sim=1&speed=10#/tests');
  await p.until(`window.ampt.pico.link === 'on' && window.ampt.S.cfgOk`);
  await p.js(`await window.ampt.run('SET door_ignore 1'); if (window.ampt.pico.status?.st === 'STOPPED') await window.ampt.run('RESUME');`);
  await p.shot('20_tests_list');
  p.check(await p.js(`return document.getElementById('nav-tests').textContent;`) === '0 / 6', '메뉴에 0 / 6');

  // ── 시험 5 ──
  await p.click('시험 5 — 레일 한 바퀴');
  await p.until(`document.querySelector('#s-tests .now h3')`);
  await p.shot('21_t5_step1');
  await act('레일을 돌릴 준비', '준비하기');
  p.check(await p.js(`const s = window.ampt.pico.status; return s.homed.includes('X') && s.homed.includes('Z') && s.homed.includes('C');`), '준비 뒤 푸셔 · 높이 · 클램프 원점');
  await p.click('다음 — 도는 방향 정하기');
  await act('20 mm 움직이기');
  p.check(await cfg('dir_rail') === 0, '빈칸이던 순환 방향을 0으로 넣고 움직임');
  await act('왼쪽에서 오른쪽으로');
  p.check(await cfg('dir_rail') === 1, '반대라고 하면 방향을 뒤집음');
  p.check(await p.js(`return document.getElementById('t-next').disabled;`), '뒤집은 직후에는 다음으로 못 감');
  await p.shot('22_t5_dir_flipped');
  await act('20 mm 다시 움직이기');
  await p.click('오른쪽에서 왼쪽으로');
  p.check(!(await p.js(`return document.getElementById('t-next').disabled;`)), '맞는 방향을 고르면 다음이 켜짐');
  await p.shot('23_t5_dir_ok');
  await p.click('다음 — 한 바퀴');
  await p.js(`window.__n = window.ampt.S.log.length;`);
  await p.click('한 바퀴 돌리기');
  await p.sleep(2500);
  await p.shot('24_t5_lap_running');
  await p.until(`!document.querySelector('#s-tests .now')?.dataset.busy && window.ampt.S.log.length > window.__n`, 90000);
  const t5 = await v('t5');
  p.check(Math.abs(t5.v.hall_peak) >= 150 && t5.v.hall_count === 1, `한 바퀴에 홀이 한 번 튐 (peak ${t5.v?.hall_peak} · ${t5.v?.hall_count}번)`);
  await p.shot('25_t5_lap_done');
  await p.click('걸림 없이 돌았어요');
  await p.click('다음 — 벨트');
  await p.js(`const i = document.querySelector('#s-tests .now input[type=text]'); i.value = '요람 5 살짝 기움'; i.dispatchEvent(new Event('input'));`);
  await p.click('다음 — 저장');
  await p.shot('26_t5_save');
  await p.click('기계에 저장', `document.querySelector('#s-tests')`);
  await p.until(`document.querySelector('dialog[open]')`);
  await p.shot('27_t5_save_confirm');
  await p.click('저장', `document.querySelector('dialog[open]')`);
  await p.until(`window.ampt.S.saved.dir_rail === 1`, 15000);
  await p.click('시험 끝내기');
  await p.until(`document.querySelector('#s-tests.list')`);
  p.check((await p.js(`return localStorage.getItem('ampt.results');`))?.includes('dir_rail 1'), '결과 요약에 dir_rail 1');
  await p.shot('28_tests_list_one_done');

  // ── 시험 6 ──
  await p.click('시험 6 — 칸 맞춤');
  await p.until(`document.querySelector('#s-tests .now h3')`);
  p.check(await p.js(`return document.getElementById('t-next').disabled;`), '레일 원점 전에는 다음이 꺼짐');
  await act('레일 원점 찾기', '원점 찾기');
  await p.until(`!document.getElementById('t-next').disabled`);
  await p.click('다음 — 한 칸씩');
  await p.shot('29_t6_cradles');
  await act('맞아요 — 다음 칸으로');                        // 요람 3 → 4
  await p.js(`const i = document.querySelector('#s-tests .now input[type=number]'); i.value = '0.4'; i.dispatchEvent(new Event('input'));`);
  await act('보정 넣고 그 자리에서 다시 맞추기');
  p.check(await cfg('cr_4') === 0.4 && (await cfg('cr_3')) === 0, `요람 4 보정 0.4 (지금 ${await cfg('cr_4')}, 요람 3 ${await cfg('cr_3')})`);
  await p.shot('30_t6_cradle_fixed');
  await act('맞아요 — 다음 칸으로');                        // 4 → 5
  await act('빈 칸이에요 — 다음 칸으로');                    // 5 → 6
  await act('빈 칸이에요 — 다음 칸으로');                    // 6 → 7
  for (let i = 0; i < 4; i++) await act('맞아요 — 다음 칸으로');   // 7 · 0 · 1 · 2
  const t6 = await v('t6');
  p.check(Object.keys(t6.v.cr ?? {}).length === 8, `여덟 칸을 다 봄 (${JSON.stringify(t6.v.cr)})`);
  await p.shot('31_t6_cradles_done');
  await p.click('다음 — 퍽이');
  await act('한 바퀴 돌리기');
  await p.click('같이, 반시계로 돌았어요');
  await p.shot('32_t6_puck');
  await p.click('다음 — 저장');
  await p.shot('33_t6_save');

  // ── 시험 4 ──
  await p.open('index.html?sim=1&speed=10#/tests/t4');
  await p.until(`window.ampt.pico.link === 'on' && window.ampt.S.cfgOk && document.querySelector('#s-tests .now h3')`);
  await p.js(`await window.ampt.run('SET door_ignore 1'); if (window.ampt.pico.status?.st === 'STOPPED') await window.ampt.run('RESUME');`);
  await act('클램프를 쉬는 자리로');
  await p.until(`!document.getElementById('t-next').disabled`);
  await p.click('다음 — 2 · 5 mL');
  await act('2 · 5 mL 자리로');
  await p.click('덜 갔거나 끝에서 떨어요');
  await p.js(`const i = document.querySelector('#s-tests .now input[type=number]'); i.value = '1050'; i.dispatchEvent(new Event('input'));`);
  await act('이 펄스로 보내 보기');
  await act('이 값을 2 · 5 mL 자리로 넣기');
  p.check(await cfg('sv_other_us') === 1050, '서보 펄스 값을 넣음');
  await p.shot('34_t4_servo_find');
  await act('2 · 5 mL 자리로');
  await p.click('끝까지 나왔어요');
  await p.click('다음 — 1 mL');
  await act('1 mL 자리로');
  await p.click('다 빠졌어요');
  await p.click('다음 — 20번');
  await act('20번 왕복');
  await p.shot('35_t4_sweep');
  await p.click('한 번도 안 걸렸어요');
  await p.click('다음 — 앞문');
  await p.shot('36_t4_door');

  // ── 끌림 표 · 시험 8 · 클러치 ──
  await p.js(`location.hash = '#/tests/drag';`);
  await p.until(`document.querySelector('#s-tests .now h3')?.textContent.includes('앰플을 뺍니다')`);
  await p.js(`for (const c of ['HOME x', 'HOME z']) await window.ampt.run(c);`);
  await p.click('다음 — 크기마다');
  await act('1 mL 끌림 재기', '재기', 120000);
  p.check(/최고/.test((await v('drag')).v?.drag_1 ?? ''), '끌림 결과를 적음');
  await p.shot('37_drag');
  await p.js(`location.hash = '#/tests/t8';`);
  await p.until(`document.querySelector('#s-tests .now h3')?.textContent.includes('보안경')`);
  await p.click('다음 — 크기마다');
  await act('1 mL 높이 · 서보 맞추기');
  await act('깨기', '깨기', 120000);
  await p.click('깨끗하게 깨졌어요');
  p.check((await v('t8')).v?.brk_1?.[0] === 'ok', '깬 결과를 셈');
  await p.shot('38_t8_break');
  await p.js(`location.hash = '#/tests/clutch';`);
  await p.until(`document.querySelector('#s-tests .now h3')?.textContent.includes('180')`);
  await act('180°씩 10번');
  await p.shot('39_clutch');

  // ── 기록 ──
  await p.js(`location.hash = '#/log';`);
  await p.until(`!document.getElementById('s-log').hidden && document.querySelectorAll('#s-log .ln').length > 10`);
  await p.shot('40_log');
  p.check(await p.js(`return [...document.querySelectorAll('#s-log .ln')].every((l) => !l.classList.contains('quiet'));`), '상태 묻는 줄은 숨김');
}
