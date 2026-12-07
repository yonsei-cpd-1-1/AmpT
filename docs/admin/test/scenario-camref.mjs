// shots.mjs가 도는 순서 — 시험 안내 '앰플 기준점' (12/8). 연습 모드: 가짜 Pico + 가짜 카메라 (camref.js simLook).
//   node docs/admin/test/shots.mjs <그림 폴더> docs/admin/test/scenario-camref.mjs
// 가짜 카메라: 요람 4번이 회전 자리보다 3.1 mm 앞에 달려 있고, 레일 + 때 사진 속 앰플은 왼쪽 (방향 −1), 정확히 서면 37.7 mm.

export default async function run(p) {
  const act = async (text, confirm, ms = 60000) => {
    await p.js(`window.__n = window.ampt.S.log.length;`);
    await p.click(text, `document.querySelector('#s-tests')`);
    if (confirm) { await p.until(`document.querySelector('dialog[open]')`); await p.click(confirm, `document.querySelector('dialog[open]')`); }
    await p.until(`!document.querySelector('#s-tests .now')?.dataset.busy && window.ampt.S.log.length > window.__n`, ms);
  };
  const cfg = (name) => p.js(`return window.ampt.S.cfg[${JSON.stringify(name)}];`);
  const shown = (sel) => p.js(`return document.querySelector(${JSON.stringify(sel)})?.textContent ?? '';`);
  /** 사진이 멈춘 뒤 판정 (버튼이 켜질 때까지) */
  const settled = () => p.until(`(() => { const b = [...document.querySelectorAll('#s-tests .cref button')].find((x) => x.textContent === '여기가 기준점'); return b && !b.disabled; })()`, 15000);

  await p.size(1440, 900);
  await p.open('index.html?sim=1&speed=10#/tests/camref');
  await p.until(`window.ampt.pico.link === 'on' && window.ampt.S.cfgOk && document.querySelector('#s-tests .now h3')`);
  // 실제 기계는 순환 방향을 이미 정했다 (연습 모드의 가짜 기계는 12/7 저장값이라 빈칸)
  await p.js(`await window.ampt.run('SET door_ignore 1'); await window.ampt.run('SET dir_rail 0'); if (window.ampt.pico.status?.st === 'STOPPED') await window.ampt.run('RESUME');`);
  p.check(await p.js(`return document.getElementById('nav-tests').textContent;`) === '0 / 7', '메뉴에 0 / 7');
  p.check(await cfg('cam_ref') === null && 'cam_ref' in (await p.js(`return window.ampt.S.cfg;`)), '기준점은 빈칸으로 시작 (펌웨어에 칸이 있음)');
  await p.shot('50_camref_step1');

  await act('레일을 돌릴 준비', '준비하기');
  await act('레일 원점 찾기', '원점 찾기');
  await p.until(`!document.getElementById('t-next').disabled`);
  await p.click('다음 — 기준점 잡기');
  await p.until(`document.querySelector('#s-tests .cref')`);
  await p.until(`document.querySelector('#s-tests .cref .hint')?.textContent.includes('안 보입니다')`);
  p.check(true, '원점 직후 회전 자리는 빈 칸 (5번) — 앰플이 안 보인다고 알림');
  p.check(await p.js(`return document.getElementById('t-next').disabled;`), '기준점 전에는 다음이 꺼짐');
  await act('한 칸 뒤 (−55.5)');
  await settled();
  const cx0 = Number(await shown('#s-tests .cref-nums .num'));
  p.check(Math.abs(cx0 - (37.7 - 3.1)) < 0.05, `요람 4번이 보임 — 가운데 ${cx0} (기준보다 3.1 mm 앞이라 34.6)`);
  p.check((await shown('#s-tests .cref-nums .txt')).includes('아직 모름'), '카메라 방향은 아직 모름');
  await p.shot('51_camref_seen');

  await act('+0.5');
  await settled();
  p.check((await shown('#s-tests .cref-nums .txt')).includes('왼쪽'), '±0.5 한 번으로 카메라 방향을 잡음 (레일 + → 사진 왼쪽)');
  for (const d of ['−2', '−0.5', '−0.5', '−0.5', '−0.1']) await act(d);          // 버튼 글은 빼기표 (U+2212)
  await settled();
  const cx1 = Number(await shown('#s-tests .cref-nums .num'));
  p.check(Math.abs(cx1 - 37.7) < 0.06, `회전 자리에 정확히 세움 — 가운데 ${cx1}`);
  // 12/8 실제 기계: Pi 서비스가 다시 떠 사진 번호가 처음부터 + 배경 판 없이 크기 모름 → 버튼이 '멈추길 기다리는 중'에 갇혔음
  await p.js(`const S = globalThis.__amptCamrefSim; S.unknown = true; S.frameBack = Math.floor(performance.now() / 50) - 5;`);
  await p.js(`await new Promise((r) => setTimeout(r, 1500));`);   // 새 판정이 화면에 들어올 때까지
  await settled();
  p.check((await shown('#s-tests .cref .hint')).includes('크기 모름'), 'Pi가 다시 떠 사진 번호가 처음부터여도 · 크기를 몰라도 기준점 버튼이 켜짐');
  await act('여기가 기준점');
  await p.js(`globalThis.__amptCamrefSim.unknown = false;`);
  p.check(Math.abs((await cfg('cam_ref')) - 37.7) < 0.06 && (await cfg('cam_dir')) === -1, `기준점 · 방향이 들어감 (${await cfg('cam_ref')} · ${await cfg('cam_dir')})`);
  await p.until(`!document.getElementById('t-next').disabled`);
  p.check((await shown('#s-tests .cref-nums div:nth-child(2) .num')).replace('−', '-') === '0', '기준점에서 0');
  await act('+2');
  await settled();
  p.check((await shown('#s-tests .cref-nums div:nth-child(2) .num')) === '+2', '2 mm 앞으로 보내면 기준점에서 +2');
  await p.shot('52_camref_set');
  await act('−2');

  await p.click('다음 — 깨는 자리까지 거리');
  await act('깨는 자리로 보내기 (112 mm)', '보내기');
  await p.js(`const i = document.querySelector('#s-tests .now input[type=number]'); i.value = '0.6'; i.dispatchEvent(new Event('input'));`);
  await act('거리 고치고 그 자리에서 다시 보기');
  p.check(await cfg('k6_k0') === 111.4, `지나친 0.6 mm만큼 거리를 줄임 (${await cfg('k6_k0')})`);
  p.check(await p.js(`return JSON.parse(localStorage.getItem('ampt.test.camref')).v.k0_off === undefined;`), '고친 뒤 칸은 비움 (두 번 빼지 않게)');
  await p.click('가운데에 섰어요');
  await p.shot('53_camref_k0');
  await p.click('다음 — 저장');
  await p.until(`[...document.querySelectorAll('#s-tests .now .diff li')].length >= 3`);
  await p.shot('54_camref_save');
  const diffs = await p.js(`return [...document.querySelectorAll('#s-tests .now .diff li code')].map((c) => c.textContent);`);
  p.check(['cam_ref', 'cam_dir', 'k6_k0'].every((k) => diffs.includes(k)), `저장할 값 셋 (${diffs.join(', ')})`);
}
