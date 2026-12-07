// 시험 절차 데이터가 틀 (screens/tests.js)이 기대하는 모양인지, 만들어 내는 명령이 가짜 Pico에서 통하는지.
//   node --test --test-force-exit docs/admin/test/procedures.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { PROCS } from '../js/procedures/index.js';
import { CONFIG } from '../js/config.gen.js';
import { FakePico } from '../js/fake.js';
import { parseLine } from '../js/parse.js';

const defaults = Object.fromEntries(CONFIG.map((c) => [c.name, c.def]));
const val = (x, c) => (typeof x === 'function' ? x(c) : x);
const STATUS = { st: 'IDLE', homed: 'XZCR', x: 1, z: 30, cl: 6.2, cell: 0, rail: 0, sv: 2, door: 0, warn: [], jobs: [] };

function contexts() {
  const cfg = { ...defaults, dir_x: 1, dir_z: 1, dir_cl: 0, dir_rot: 0, cl_open: 10.4, x_touch_1: 11.4, d_1: 4.6 };
  return [
    { cfg, st: null, v: {}, n: 1, last: null, hall: { peak: null, count: null, flipped: false }, did: false },
    { cfg: { ...cfg, dir_rail: 1 }, st: { ...STATUS }, v: { us1: 1900, us2: 1100, hall_peak: -436, hall_count: 1, brk_1: ['ok'], cr: { 3: 'ok' } }, n: 5, last: { ok: true, raw: 'OK DRAG 5 N=3 X=1.10~15.90 STOP=- MAX=6.4@12.80 SPREAD=0.15' }, hall: { peak: -436, count: 1, flipped: false }, did: true },
  ];
}

test('절차마다 틀이 쓰는 칸이 다 있다', () => {
  const ids = new Set();
  for (const p of PROCS) {
    assert.ok(p.id && !ids.has(p.id), `id가 겹치지 않음: ${p.id}`); ids.add(p.id);
    assert.ok(p.title && p.cap && Array.isArray(p.steps) && p.steps.length, `${p.id}: 제목 · 설명 · 단계`);
    assert.equal(typeof p.memo, 'function'); assert.equal(typeof p.summary, 'function');
    assert.ok([null, 'hall', 'lc', 'door', 'cradle'].includes(p.live), `${p.id}: live`);
    for (const c of contexts()) {
      for (const row of p.memo(c)) assert.ok(Array.isArray(row) && typeof row[0] === 'string', `${p.id}: 적은 값 줄`);
      assert.equal(typeof p.summary(c), 'string');
      for (const [i, s] of p.steps.entries()) {
        const at = `${p.id} ${i + 1}단계`;
        assert.ok(s.t, `${at}: 왼쪽 목록 제목`);
        assert.ok(String(val(s.h, c)).length > 4, `${at}: 큰 글`);
        if (s.note) assert.equal(typeof val(s.note, c), 'string');
        if (s.canNext) assert.equal(typeof s.canNext(c), 'boolean', `${at}: canNext`);
        for (const a of [...(s.acts ?? []), ...(s.apply ?? [])]) {
          assert.ok(String(val(a.label, c)).length, `${at}: 버튼 글`);
          if (a.need && c.v[a.need] === undefined) continue;
          const cmds = a.cmds(c);
          assert.ok(Array.isArray(cmds) && cmds.length && cmds.every((x) => typeof x === 'string' && /^[A-Z]+( |$)/.test(x) && !/undefined|null|NaN/.test(x)), `${at}: 명령 ${JSON.stringify(cmds)}`);
          if (a.confirm) assert.ok(a.confirm(c).title, `${at}: 확인 창`);
        }
        for (const o of s.ask?.opts ?? []) {
          assert.ok(o.label, `${at}: 고르는 답`);
          if (o.cmds) assert.ok(o.cmds(c).every((x) => typeof x === 'string' && !/undefined|null|NaN/.test(x)), `${at}: 답이 보내는 명령`);
          if (o.push) assert.equal(o.push(c).length, 2);
        }
        if (s.custom) assert.ok(['save', 'cradles', 'camref'].includes(s.custom), `${at}: custom`);
      }
    }
  }
});

test('절차가 만드는 명령은 가짜 Pico가 알아듣는다 (ERR ARG · 모르는 명령이 없다)', async () => {
  const pico = new FakePico({ timeScale: 200 });
  const got = [];
  pico.onLine = (l) => got.push(parseLine(l));
  pico.start?.();
  let tag = 9000;
  const send = async (cmd) => {
    const mine = ++tag;
    pico.write(`#${mine} ${cmd}`);
    for (let i = 0; i < 4000; i++) { const r = got.find((x) => x.tag === mine && (x.k === 'ok' || x.k === 'err')); if (r) return r; await new Promise((res) => setTimeout(res, 2)); }
    throw new Error(`답 없음: ${cmd}`);
  };
  try {
    const seen = new Set();
    for (const p of PROCS) for (const c of contexts()) for (const s of p.steps) {
      for (const a of [...(s.acts ?? []), ...(s.apply ?? [])]) { if (a.need && c.v[a.need] === undefined) continue; for (const x of a.cmds(c)) seen.add(x); }
      for (const o of s.ask?.opts ?? []) for (const x of o.cmds?.(c) ?? []) seen.add(x);
    }
    await send('SET door_ignore 1'); await send('SET lock_ignore 1');
    for (const cmd of seen) {
      if (/^(BREAK|DRAG|HOME|RAIL|JOG|GO|ZSET|ALIGN)/.test(cmd)) continue;      // 움직이는 명령의 조건은 브라우저 시나리오가 본다
      const r = await send(cmd);
      assert.ok(!/^ERR (ARG|\?|UNKNOWN)/.test(r.raw), `${cmd} → ${r.raw}`);
    }
    for (const cmd of seen) assert.ok(/^(BREAK|DRAG|HOME|RAIL|JOG|GO|ZSET|ALIGN|SET|SERVO|HALL) /.test(`${cmd} `), `알려진 명령: ${cmd}`);
  } finally { pico.stop?.(); }
});

test('앰플 기준점: 레일을 움직인 양과 사진 속 이동으로 카메라 방향을 잡는다', async () => {
  const { dirFromJog, offFromRef } = await import('../js/camref.js');
  assert.equal(dirFromJog(0.5, 0.49), 1);
  assert.equal(dirFromJog(0.5, -0.47), -1);
  assert.equal(dirFromJog(-2, 1.9), -1);
  assert.equal(dirFromJog(0.1, 0.1), 0, '너무 작은 이동은 안 씀 (사진 잡음)');
  assert.equal(dirFromJog(56, 3), 0, '칸을 넘는 이동은 다른 요람이 보임');
  assert.equal(dirFromJog(0.5, 0.05), 0, '거의 안 움직임 = 안 돈 것');
  assert.equal(dirFromJog(0.5, null), 0);
  assert.equal(offFromRef(41.0, 40.5, 1), 0.5);
  assert.equal(offFromRef(41.0, 40.5, -1), -0.5);
  assert.equal(offFromRef(41.0, null, 1), null);
  assert.equal(offFromRef(41.0, 40.5, 0), null);
});
