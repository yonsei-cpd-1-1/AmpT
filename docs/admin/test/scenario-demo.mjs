// LIVE 탭: 주소 넣기 → 닿지 않을 때 → 끼워 보이기 → 전체 화면 → 다른 탭 다녀오기 → 기계가 붙어 있을 때 정지 키 지키기.
//   node docs/admin/test/shots.mjs <그림 폴더> docs/admin/test/scenario-demo.mjs
// 라이브 서버 대신 가짜 페이지를 띄운다. AMPT_LIVE=http://localhost:8000 을 주면 끝에 진짜 라이브 화면 (tools/live.sh sim)도 끼워 본다.

import http from 'node:http';

const FAKE = `<!doctype html><meta charset="utf-8"><title>가짜 라이브</title>
<body style="margin:0;height:100vh;display:grid;place-content:center;background:#0B1618;color:#27D9C6;font:600 40px sans-serif">가짜 라이브 화면</body>`;

export default async function scenario(page) {
  const fake = http.createServer((req, res) => {
    if (req.url.startsWith('/healthz')) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FAKE);
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const LIVE = `http://127.0.0.1:${fake.address().port}/`;
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const src = `${q('#s-demo iframe')}.getAttribute('src')`;

  try {
    // 1) 처음: 주소를 묻는다
    await page.open('#/demo');
    await page.until(`${q('#menu a.on')}?.dataset.r === 'demo'`);
    page.check(await page.js(`return !${q('#s-demo .dsetup')}.hidden && ${q('.dstage')}.hidden;`), '주소가 없으면 주소 칸이 보인다');
    page.check(await page.js(`return !${q('#nav-demo')}.classList.contains('on');`), '서버에 닿기 전에는 빨간 점이 꺼져 있다');
    page.check(await page.js(`return ${q('#stop')}.offsetParent === null;`), '기계가 안 붙어 있으면 시연 탭에 정지 버튼이 없다');
    await page.shot('60_LIVE_주소넣기');

    // 2) 잘못된 주소 → 이유, 닿지 않는 주소 → 기다림
    await page.js(`${q('#s-demo input')}.value = 'ftp://example.com';`);
    await page.click('띄우기');
    page.check(await page.js(`return !${q('.derr')}.hidden;`), '잘못된 주소는 이유를 알린다');
    page.ignore.push(/127\.0\.0\.1:1\/healthz/);                    // 닿지 않는 주소를 일부러 넣는다 → 브라우저가 남기는 오류 줄은 넘긴다
    await page.js(`${q('#s-demo input')}.value = 'http://127.0.0.1:1/';`);
    await page.click('띄우기');
    await page.until(`[...document.querySelectorAll('#s-demo h3')].some((e) => e.offsetParent && e.textContent.includes('닿지 않습니다'))`, 9000);
    await page.shot('61_LIVE_닿지않음');

    // 3) 덱 링크처럼 #/demo?live=… 로 처음 열기 → 묻지 않고 기억하고, 주소 줄에서는 지운다
    await page.js(`localStorage.removeItem('ampt.live');`);
    await page.open(`?first=1#/demo?live=${encodeURIComponent(LIVE)}`);
    await page.until(`${src} === ${JSON.stringify(LIVE)}`, 9000);
    page.check(await page.js(`return !document.querySelector('dialog');`), '처음 여는 링크는 묻지 않는다');
    page.check(await page.js(`return location.hash;`) === '#/demo', '주소 줄에서 live= 를 지운다');
    page.check(await page.js(`return localStorage.getItem('ampt.live');`) === LIVE, '주소를 이 브라우저에 기억한다');
    page.check(await page.js(`return ${q('#nav-demo')}.classList.contains('on') && ${q('.ltitle .ldot')}.classList.contains('on') && document.title.endsWith('LIVE');`), '서버에 닿으면 메뉴 · 제목의 빨간 점이 켜진다');
    await page.shot('62_LIVE_끼워보이기');

    // 3-2) 이미 기억한 주소가 있는데 링크에 다른 주소 → 묻는다 (그대로 두기 / 바꾸기)
    const OTHER = LIVE.replace('127.0.0.1', 'localhost');
    await page.js(`location.hash = '#/demo?live=' + encodeURIComponent(${JSON.stringify(OTHER)});`);
    await page.until(`document.querySelector('dialog')`);
    await page.shot('62b_LIVE_주소바꾸기_묻기');
    await page.click('그대로 두기');
    await page.sleep(300);
    page.check(await page.js(`return ${src};`) === LIVE && await page.js(`return location.hash;`) === '#/demo', '그대로 두면 안 바뀐다');
    await page.js(`location.hash = '#/demo?live=' + encodeURIComponent(${JSON.stringify(OTHER)});`);
    await page.until(`document.querySelector('dialog')`);
    await page.click('바꾸기');
    await page.until(`${src} === ${JSON.stringify(OTHER)}`, 9000);
    await page.js(`location.hash = '#/demo?live=' + encodeURIComponent(${JSON.stringify(LIVE)});`);
    await page.until(`document.querySelector('dialog')`);
    await page.click('바꾸기');
    await page.until(`${src} === ${JSON.stringify(LIVE)}`, 9000);

    // 4) 전체 화면 (헤드리스는 브라우저 전체 화면이 안 되므로 창 안에서 넓히기만 본다)
    await page.click('전체 화면');
    await page.until(`document.body.classList.contains('demo-full')`);
    page.check(await page.js(`return getComputedStyle(${q('nav')}).display === 'none' && ${q('.dstage')}.getBoundingClientRect().width === innerWidth;`), '전체 화면에서는 메뉴가 없고 화면이 창을 채운다');
    await page.shot('63_LIVE_전체화면');
    await page.click('전체 화면 끝내기');
    await page.until(`!document.body.classList.contains('demo-full')`);

    // 5) 다른 탭을 다녀와도 붙어 있다
    await page.js(`location.hash = '#/operate';`);
    await page.until(`${q('#s-demo')}.hidden`);
    page.check(await page.js(`return ${src};`) === LIVE, '다른 탭에 가도 잠깐은 붙여 둔다');
    page.check(await page.js(`return getComputedStyle(${q('#stop')}).height;`) === '76px', '다른 탭의 정지 버튼은 그대로');
    await page.js(`location.hash = '#/demo';`);
    await page.until(`!${q('#s-demo')}.hidden && ${src} === ${JSON.stringify(LIVE)}`);

    // 6) 기계 (연습 모드)가 붙어 있을 때: 작은 정지 버튼, 라이브 화면에 초점이 가면 알리고 되찾는다
    await page.open('?sim=1&speed=10#/demo');
    await page.until(`window.ampt?.pico.link === 'on' && ${src} === ${JSON.stringify(LIVE)}`, 9000);
    page.check(await page.js(`return ${q('#stop')}.offsetParent === null;`), '연습 모드 (가짜 기계)면 LIVE 탭에 정지 버튼이 없다');
    await page.shot('64a_LIVE_연습모드');
    await page.js(`window.ampt.pico.transport.kind = 'serial';`);          // 여기부터는 진짜 기계가 붙은 것처럼
    await page.until(`!document.body.classList.contains('sim')`, 3000);
    page.check(await page.js(`const s = ${q('#stop')}; return s.offsetParent !== null && getComputedStyle(s).height === '54px';`), '기계가 붙어 있으면 작은 정지 버튼이 있다');
    await page.js(`${q('#s-demo iframe')}.focus();`);
    await page.until(`!${q('.dkeys')}.hidden`, 3000);
    await page.shot('64_LIVE_기계연결_초점알림');
    await page.until(`${q('.dkeys')}.hidden && document.activeElement !== ${q('#s-demo iframe')}`, 8000);
    // Space가 다시 정지로 듣는지
    await page.js(`window.ampt.run('JOG rot 360 30');`);
    await page.until(`window.ampt.pico.status?.st === 'BUSY'`, 4000);
    await page.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));`);
    await page.until(`window.ampt.pico.status?.st === 'STOPPED'`, 4000);
    await page.shot('65_LIVE_정지');
    await page.click('다시 시작');

    // 6-2) # 이 없는 링크: …/admin/?live=<주소> → LIVE 탭으로 가고 주소 줄에서 지운다
    await page.js(`localStorage.removeItem('ampt.live');`);
    await page.open(`?live=${encodeURIComponent(LIVE)}`);
    await page.until(`${src} === ${JSON.stringify(LIVE)}`, 9000);
    page.check(await page.js(`return location.search + location.hash;`) === '#/demo', '?live= 로 열어도 LIVE 탭이 뜨고 주소 줄에서 지운다');
    await page.js(`localStorage.removeItem('ampt.live');`);
    await page.open(`?live=${LIVE}&sim=1`);                                  // 주소를 풀어 쓴 모양 + 다른 인자
    await page.until(`${src} === ${JSON.stringify(LIVE)}`, 9000);
    page.check(await page.js(`return location.search + location.hash;`) === '?sim=1#/demo', '다른 인자는 남긴다');

    // 7) 진짜 라이브 화면 (있을 때만)
    if (process.env.AMPT_LIVE) {
      await page.js(`location.hash = '#/demo?live=' + encodeURIComponent(${JSON.stringify(process.env.AMPT_LIVE)});`);
      await page.until(`document.querySelector('dialog')`);
      await page.click('바꾸기');
      await page.until(`(${src} ?? '').startsWith(${JSON.stringify(process.env.AMPT_LIVE)})`, 9000);
      await page.sleep(3500);
      await page.shot('66_LIVE_라이브_탭');
      await page.click('전체 화면');
      await page.sleep(1200);
      await page.shot('67_LIVE_라이브_전체화면');
      await page.click('전체 화면 끝내기');
    }
  } finally { fake.close(); }
}
