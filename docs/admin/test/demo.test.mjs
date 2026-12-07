// 시연 탭: 넣은 주소를 받아들이는 규칙.
//   node --test --test-force-exit docs/admin/test/*.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLive } from '../js/screens/demo.js';

test('라이브 주소: 받아들이는 것', () => {
  assert.deepEqual(parseLive('https://example.ts.net', 'http:'), { ok: true, url: 'https://example.ts.net/', origin: 'https://example.ts.net' });
  assert.equal(parseLive('  example.ts.net  ', 'https:').url, 'https://example.ts.net/', '앞머리가 없으면 https');
  assert.equal(parseLive('ampt.local:8000', 'http:').url, 'http://ampt.local:8000/', '.local · localhost는 http');
  assert.equal(parseLive('localhost:8000', 'http:').url, 'http://localhost:8000/');
  assert.equal(parseLive('https://example.ts.net/?poll=1#x', 'http:').url, 'https://example.ts.net/?poll=1', '물음표 뒤는 두고 # 뒤는 뗀다');
  assert.equal(parseLive('http://localhost:8000', 'https:').ok, true, 'https 페이지에서도 이 컴퓨터 주소는 된다');
});

test('라이브 주소: 막는 것과 이유', () => {
  assert.equal(parseLive('', 'http:').ok, false);
  assert.equal(parseLive('ftp://example.com', 'http:').ok, false);
  assert.equal(parseLive('javascript://alert(1)', 'http:').ok, false);
  assert.equal(parseLive('https://user:pw@example.com', 'http:').ok, false);
  const mixed = parseLive('http://ampt.local:8000', 'https:');
  assert.equal(mixed.ok, false);
  assert.match(mixed.why, /https/);
  for (const bad of ['', 'ftp://x', 'http://ampt.local:8000']) assert.equal(typeof parseLive(bad, 'https:').why, 'string');
});
