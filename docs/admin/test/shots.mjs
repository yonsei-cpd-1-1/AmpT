// 연습 모드 화면을 헤드리스 크롬으로 띄워 눌러 보고 그림으로 남긴다 (브라우저 조종 도구 없이 크롬 원격 디버깅만 씀).
//   node docs/admin/test/shots.mjs [그림을 둘 폴더] [시나리오 파일.mjs]
// 하는 일: docs/admin을 localhost에 띄움 → 크롬 → 시나리오의 단계마다 화면 그림 + 콘솔 오류 모으기. 오류가 있으면 1로 끝난다.

import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..');
const OUT = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'ampt-admin-shots'));
const SCN = process.argv[3] ? path.resolve(process.argv[3]) : path.join(HERE, 'scenario.mjs');
const PORT = 8765 + Math.floor(Math.random() * 200), DBG = 9333 + Math.floor(Math.random() * 200);
const CHROME = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
if (!CHROME) { console.error('크롬을 못 찾음 — CHROME=경로 로 알려 주기'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', SITE], { stdio: 'ignore' });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'ampt-chrome-'))}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=2', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
const done = (code) => { server.kill(); chrome.kill(); process.exit(code); };

let target;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(250);
  try { target = (await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* 아직 안 뜸 */ }
}
if (!target) { console.error('크롬 디버깅 포트가 안 열림'); done(2); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const waits = new Map(), errors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
};
const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waits.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });

const page = {
  base: `http://127.0.0.1:${PORT}/`,
  async size(w, h) { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false }); },
  async open(rel) { await cdp('Page.navigate', { url: this.base + rel }); await sleep(900); },
  /** 페이지 안에서 식을 돌린다 (약속이면 기다림). 던지면 오류로 적는다 */
  async js(expr) {
    const r = await cdp('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) { errors.push(`js: ${r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text}\n   ${expr.slice(0, 120)}`); return undefined; }
    return r.result?.result?.value;
  },
  /** 글자로 버튼 찾아 누르기 (없으면 오류) */
  click(text, within = 'document') {
    return this.js(`const norm = (b) => b.textContent.replace(/\\s+/g, ' ').trim();
      const all = [...${within}.querySelectorAll('button, a')].filter((b) => !b.disabled && b.offsetParent !== null);
      const el = all.find((b) => norm(b) === ${JSON.stringify(text)}) ?? all.find((b) => norm(b).includes(${JSON.stringify(text)}));
      if (!el) throw new Error('버튼 없음: ' + ${JSON.stringify(text)}); el.click();`);
  },
  /** 조건이 참이 될 때까지 (ms 안에) */
  async until(expr, ms = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await this.js(`return !!(${expr});`)) return true; await sleep(120); }
    errors.push(`기다렸지만 안 됨: ${expr}`);
    return false;
  },
  async shot(name) {
    await sleep(350);
    const r = await cdp('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(r.result.data, 'base64'));
    console.log(`· ${name}.png`);
  },
  sleep,
  ignore: [],                     // 시나리오가 일부러 낸 오류 줄 (정규식) — 끝에 셀 때 뺀다
  check(cond, what) { if (!cond) errors.push(`확인 실패: ${what}`); },
};

await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable');
await page.size(1440, 900);
try {
  const scn = await import(pathToFileURL(SCN).href);
  await scn.default(page);
} catch (e) { errors.push(`시나리오 오류: ${e?.stack ?? e}`); }

const real = errors.filter((e) => !page.ignore.some((re) => re.test(e)));
console.log(real.length ? `\n오류 ${real.length}개\n - ${real.join('\n - ')}` : `\n오류 없음 — 그림: ${OUT}`);
done(real.length ? 1 : 0);
