// 관리자 웹의 줄 해석 · 규약 층 · 가짜 Pico 자동 확인 (브라우저 없이).
//   node --test docs/admin/test/
// 보는 것: 문서 (docs/protocol3.md)와 실제 기록 (logs/)의 줄을 제대로 읽는가, 번호로 답을 짝짓는가,
// 정지 · 끊김 · 답 없음을 견디는가, 가짜 Pico가 펌웨어처럼 답하는가.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { parseLine, parseConfigLine, fields } from '../js/parse.js';
import { Pico, timeoutFor } from '../js/pico.js';
import { FakeTransport } from '../js/transport.js';
import { CONFIG, FW } from '../js/config.gen.js';
import { explain } from '../js/errors.js';
import { NAMES, VIEW_GROUPS, viewGroup } from '../js/config-names.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DOC = 'OK STATUS ST=IDLE DOOR=0 HOMED=XZCR X=1.00 Z=34.50 CL=6.20 CELL=0 RAIL=0.0 ROT=0.0 SV=2 SW=000 EN=B ' +
  'LC=80 F=0.01 HALL=2551 HALLERR=0.00 TICK=9 LOOP=1040 WARN=- NOCAL=-';       // docs/protocol3.md

// ───────────── 줄 해석 (live/tests/test_live.py와 같은 예시) ─────────────

test('STATUS: 문서 예시', () => {
  const p = parseLine(DOC);
  assert.equal(p.k, 'status');
  assert.equal(p.tag, null);
  assert.deepEqual([p.st, p.jobs, p.homed], ['IDLE', [], 'XZCR']);
  assert.deepEqual([p.x, p.z, p.cl, p.cell, p.rot], [1, 34.5, 6.2, 0, 0]);
  assert.deepEqual([p.tick, p.loop, p.warn, p.nocal], [9, 1040, [], []]);
});

test('STATUS: 번호 · 움직이는 중 · 꼬리표 · 빈칸', () => {
  const p = parseLine('#12 OK STATUS ST=BUSY:BREAK+ALIGN DOOR=1 HOMED=- X=4.31 Z=1.00 CL=1.50 CELL=5 RAIL=280.0 ROT=-35.5 SV=1 ' +
    'SW=010 EN=AB LC=10 F=0.21 HALL=2551 HALLERR=0.12 TICK=11 LOOP=1200 WARN=DOOR_IGNORE+LOCK_IGNORE ' +
    'NOCAL=dir_rail,dir_rot,x_touch_10 !DOOR_IGNORE !LOCK_IGNORE');
  assert.equal(p.tag, 12);
  assert.equal(p.st, 'BUSY');
  assert.deepEqual(p.jobs, ['BREAK', 'ALIGN']);
  assert.deepEqual([p.homed, p.door, p.rot], ['', 1, -35.5]);
  assert.deepEqual(p.warn, ['DOOR_IGNORE', 'LOCK_IGNORE']);
  assert.deepEqual(p.nocal, ['dir_rail', 'dir_rot', 'x_touch_10']);
  assert.deepEqual(p.flags, ['DOOR_IGNORE', 'LOCK_IGNORE']);
});

test('STATUS: 정지 상태', () => {
  const p = parseLine(DOC.replace('ST=IDLE', 'ST=STOPPED:DOOR'));
  assert.deepEqual([p.st, p.why, p.jobs], ['STOPPED', 'DOOR', []]);
});

test('EV 줄', () => {
  const cases = [
    ['EV BREAK F=34.2 X=0.44', 'BREAK', { f: 34.2, x: 0.44 }],
    ['EV BREAK POS F=0.8', 'BREAK', { f: 0.8 }],
    ['EV NOBREAK F=78.3 FMAX', 'NOBREAK', { f: 78.3 }],
    ['EV DOOR 1', 'DOOR', { open: true }],
    ['EV HALL ERR=2.03 STOP', 'HALL', { err: 2.03 }],
    ['EV XSTUCK', 'XSTUCK', {}],
  ];
  for (const [line, kind, extra] of cases) {
    const p = parseLine(line);
    assert.equal(p.k, 'ev');
    assert.equal(p.kind, kind);
    for (const [k, v] of Object.entries(extra)) assert.equal(p[k], v, line);
  }
  assert.deepEqual(parseLine('EV BREAK POS F=0.8').words, ['POS']);
  assert.deepEqual(parseLine('EV HALL MISS STOP').words, ['MISS', 'STOP']);
});

test('그 밖의 줄: 깨지지 않고 종류를 가른다', () => {
  for (const s of ['', '#3 OK RAIL CELL=5 CRADLE=2', 'ERR NOBREAK LIMIT F=1.2', 'PONG', '> STATUS', 'READY ampt3 0.1 SAVED=11',
    'FORCE 89,0.23,0.174,0.28', 'FORCE x,y', '쓰레기 \x00 줄', 'OK STATUS', '#x OK']) assert.ok('k' in parseLine(s), s);
  assert.deepEqual(parseLine('FORCE 89,0.23,0.174,0.28').v, [89, 0.23, 0.174, 0.28]);
  assert.equal(parseLine('FORCE x,y').k, 'other');
  assert.equal(parseLine('OK BREAK POS F=0.8 X=0.78 TOUCH=1 SEEN=- !DOOR_IGNORE !LOCK_IGNORE').k, 'ok');
  assert.equal(parseLine('> #12 RAIL 1').k, 'echo');
  assert.deepEqual(fields('OK RAIL CELL=12 CRADLE=7'), { cell: 12, cradle: 7 });
  assert.deepEqual(fields('OK BREAK POS F=0.8 X=0.78 TOUCH=1 SEEN=-'), { f: 0.8, x: 0.78, touch: 1, seen: '-' });
});

test('READY · LC · HALL · DRAGPT', () => {
  const r = parseLine('READY ampt3 0.1 WDT SAVED=23 NOCAL=dir_rail,x_touch_10 STOPPED=DOOR (HELP)');
  assert.deepEqual([r.k, r.fw, r.version, r.wdt, r.saved, r.stopped], ['ready', 'ampt3', '0.1', true, 23, 'DOOR']);
  assert.deepEqual(r.nocal, ['dir_rail', 'x_touch_10']);
  assert.deepEqual(parseLine('READY ampt3 0.1 SAVED=0 NOCAL=- (HELP)').nocal, []);
  const lc = parseLine('LC raw=84210 F=0.42 rate=12');
  assert.deepEqual([lc.k, lc.f, lc.rate], ['lc', 0.42, 12]);
  const lc0 = parseLine('LC raw=84210 d=+210 rate=12');
  assert.deepEqual([lc0.f, lc0.d], [null, 210]);
  assert.equal(parseLine('LC 값이 안 옴').none, true);
  const h = parseLine('HALL raw=1628 dev=-458 base=2086 IN');
  assert.deepEqual([h.k, h.hallRaw, h.dev, h.base, h.inMagnet], ['hall', 1628, -458, 2086, true]);
  assert.equal(parseLine('HALL raw=2090 dev=+4 base=2086').inMagnet, false);
  const d = parseLine('DRAGPT 5 12.70,6.31');
  assert.deepEqual([d.k, d.size, d.x, d.f], ['dragpt', 5, 12.7, 6.31]);
});

// ───────────── 실제 기록 ─────────────

const stamp = (ln) => ln.replace(/^\s*\d+\.\d+\s+/, '');     // 앞의 숫자 = 받은 시각

test('12/7 CONFIG 기록: 저장값 · 빈칸 · 별표', () => {
  const lines = readFileSync(path.join(ROOT, 'logs/pico_config_20261207_after_drag.txt'), 'utf8').split('\n');
  const got = {};
  for (const ln of lines) { const c = parseConfigLine(ln); if (c) got[c.name] = c; }
  assert.equal(Object.keys(got).length, 79);                  // 그 뒤에 생긴 값 (jog_free 등)은 없는 기록
  for (const name of Object.keys(got)) assert.ok(CONFIG.some((c) => c.name === name), name);
  assert.deepEqual([got.dir_x.value, got.dir_x.changed, got.dir_x.def], [1, true, null]);
  assert.deepEqual([got.dir_rail.value, got.dir_rail.changed], [null, false]);
  assert.deepEqual([got.x_max.value, got.x_max.def], [16, 12.5]);
  assert.deepEqual([got.cl_2.value, got.cl_2.def], [2.3, -2.6]);
  assert.deepEqual([got.cl_min.value, got.cl_min.changed], [-3.5, false]);
  assert.equal(got.lc_cpn.value, 22500);
  assert.equal(Object.values(got).filter((c) => c.changed).length, 24);   // 저장 22 + 임시 2 (door_ignore · lock_ignore)
  assert.equal(parseLine(lines.find((l) => l.includes('OK CONFIG'))).k, 'ok');
});

test('기계 기록 전부: 모르는 줄 없이 읽힌다', () => {
  const dir = path.join(ROOT, 'logs');
  const seen = {};
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => /^(force_.*_raw|drag_.*_raw|rail_jog_|rot_jog_).*\.txt$/.test(x))) {
    for (const ln of readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!ln.trim() || ln.startsWith('# ')) continue;        // '# DUMP' = 기록에 손으로 넣은 구분 줄
      const p = parseLine(stamp(ln));
      seen[p.k] = (seen[p.k] ?? 0) + 1;
      n += 1;
      assert.notEqual(p.k, 'other', `${f}: ${ln}`);
    }
  }
  assert.ok(n > 500, `줄 수 ${n}`);
  assert.ok(seen.force > 100 && seen.ok >= 10 && seen.dragpt > 100, JSON.stringify(seen));
  const brk = parseLine('5.936 OK BREAK POS F=1.1 X=0.68 TOUCH=1 SEEN=- !DOOR_IGNORE !LOCK_IGNORE'.replace(/^\S+\s/, ''));
  assert.deepEqual(brk.flags, ['DOOR_IGNORE', 'LOCK_IGNORE']);
  assert.equal(brk.raw, 'OK BREAK POS F=1.1 X=0.68 TOUCH=1 SEEN=-');
});

// ───────────── 제한 시간 ─────────────

test('명령별 제한 시간', () => {
  assert.equal(timeoutFor('HOME'), 70000);
  assert.equal(timeoutFor('home rail'), 45000);
  assert.equal(timeoutFor('HOME x'), 20000);
  assert.equal(timeoutFor('BREAK 5'), 40000);
  assert.equal(timeoutFor('DRAG 5 3'), 95000);
  assert.equal(timeoutFor('DRAG 5 DUMP'), 5000);
  assert.equal(timeoutFor('DRAG'), 5000);
  assert.equal(timeoutFor('JOG rail 60 10'), 15000);          // 6초 걸리는 이동
  assert.ok(timeoutFor('JOG x 1') < 7000);
  assert.equal(timeoutFor('STATUS'), 2500);
});

// ───────────── 규약 층 + 가짜 Pico ─────────────

// 시험이 실패해도 가짜 Pico의 타이머가 남지 않게 (남으면 프로세스가 안 끝난다)
const open = [];
afterEach(async () => { for (const p of open.splice(0)) await p.disconnect(); });

async function rig(opt = {}) {
  const pico = new Pico();
  open.push(pico);
  const tr = new FakeTransport({ timeScale: 40, ...opt });
  const log = [];
  pico.on('log', (e) => log.push(e));
  const r = await pico.connect(tr);
  return { pico, tr, fake: tr.pico, log, r };
}

test('연결: READY · 저장값 · 빈칸 · 상태', async () => {
  const { pico, r } = await rig();
  assert.deepEqual(r, { ok: true });
  assert.equal(pico.link, 'on');
  assert.deepEqual([pico.ready.fw, pico.ready.version, pico.ready.saved], ['ampt3', FW.version, 23]);
  assert.deepEqual(pico.ready.nocal, ['dir_rail', 'x_touch_10', 'cam_ref']);     // 앰플 기준점은 잡기 전까지 빈칸
  assert.equal(pico.status.st, 'IDLE');
  assert.equal(pico.status.homed, '');
  await pico.disconnect();
  assert.equal(pico.link, 'off');
});

test('M1 확인 순서: JOG rot 90 → 정지 → 다시 시작', async () => {
  const { pico } = await rig({ timeScale: 4 });
  const jog = pico.send('JOG rot 360 60');                    // 6초짜리 (4배속이면 1.5초)
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(pico.status.st, 'BUSY');
  assert.deepEqual(pico.status.jobs, ['MOVE']);
  const stop = await pico.stop();
  assert.equal(stop.raw, 'OK STOP');
  const j = await jog;
  assert.deepEqual([j.ok, j.code, j.raw], [false, 'STOP', 'ERR STOP']);
  const blocked = await pico.send('JOG rot 90');
  assert.deepEqual([blocked.ok, blocked.code], [false, 'STOPPED']);
  const res = await pico.send('RESUME');
  assert.equal(res.f.nothomed, 'x,z,cl,rail');
  const again = await pico.send('JOG rot 90');
  assert.equal(again.ok, true);
  assert.ok(Math.abs(again.f.rot - (pico.status.rot ?? 0)) < 400);
  await pico.disconnect();
});

test('번호로만 짝짓는다: 남의 답 · 메아리 · 번호 없는 답은 내 답이 아니다', async () => {
  const { pico, tr } = await rig();
  pico.stopPolling();
  const p = pico.send('PING');
  const mine = pico.tag;
  tr.onLine('> #12 RAIL 1');                                   // Pi가 UART로 보낸 명령의 메아리
  tr.onLine('#12 ERR NOCAL dir_rail (SET dir_rail <값>)');     // 그 답 (USB에도 보임)
  tr.onLine('OK HOME');                                        // 번호 없는 답
  const r = await p;
  assert.deepEqual([r.ok, r.raw], [true, 'PONG']);
  assert.ok(mine >= 5001);
  await pico.disconnect();
});

test('답이 없으면 제한 시간 뒤 실패로 돌려준다', async () => {
  const pico = new Pico();
  open.push(pico);
  const dead = { kind: 'serial', open: async () => {}, close: async () => {}, writeLine: async () => {}, onLine: null, onClose: null };
  pico.transport = dead;
  const r = await pico.send('PING', { timeout: 60 });
  assert.deepEqual([r.ok, r.timeout, r.code], [false, true, 'TIMEOUT']);
  assert.equal(pico.pending.size, 0);
  const c = await pico.connect({ ...dead });                   // 열리지만 조용한 포트 (다른 펌웨어 · 멈춘 USB)
  assert.deepEqual(c, { ok: false, reason: 'silent' });
  assert.equal(pico.link, 'mute');
  await pico.disconnect();
});

test('USB가 뽑히면 기다리던 명령이 끊김으로 끝난다', async () => {
  const { pico, tr } = await rig({ timeScale: 1 });
  const links = [];
  pico.on('link', (e) => links.push(e.link));
  const p = pico.send('JOG rot 360 30');
  await new Promise((r) => setTimeout(r, 100));
  tr.unplug();
  const r = await p;
  assert.deepEqual([r.ok, r.lost], [false, true]);
  assert.equal(pico.link, 'off');
  assert.deepEqual(links, ['off']);
  assert.equal((await pico.send('PING')).lost, true);
});

test('CONFIG · HELP · DRAG DUMP: 번호 없는 여러 줄 답', async () => {
  const { pico } = await rig();
  const [cfg, help, dump] = await Promise.all([pico.readConfig(), pico.help(), pico.dragDump(5)]);   // 겹쳐 불러도 섞이지 않는다
  assert.equal(cfg.ok, true);
  assert.equal(Object.keys(cfg.values).length, CONFIG.length);
  assert.equal(cfg.values.dir_rail, null);
  assert.equal(cfg.values.x_touch_5, 11.5);
  assert.equal(cfg.values.cl_min, -3.5);
  assert.equal(cfg.changed.size, 23);
  assert.equal(help.length, 11);
  assert.ok(help[1].startsWith('HOME'));
  assert.equal(dump.ok, true);
  assert.equal(dump.points.length, 75);
  await pico.disconnect();
});

test('설정: SET · 꼬리표 · 범위 · 움직이는 중 잠금 · SAVE', async () => {
  const { pico } = await rig({ timeScale: 4 });
  const flags = [];
  pico.on('flags', (f) => flags.push(f.join('+')));
  let r = await pico.send('SET door_ignore 1');
  assert.equal(r.raw, 'OK SET door_ignore = 1 (저장 안 됨)');
  assert.deepEqual(r.flags, ['DOOR_IGNORE']);
  assert.deepEqual(flags, ['DOOR_IGNORE']);
  r = await pico.send('SET cl_5 99');
  assert.deepEqual([r.ok, r.code, r.raw], [false, 'RANGE', 'ERR RANGE cl_5 (-4~7)']);
  r = await pico.send('SET cl_5 ?');
  assert.equal(r.raw, 'ERR ARG cl_5는 비울 수 없음');
  const jog = pico.send('JOG rot 360 60');
  r = await pico.send('SET cl_5 4.4');
  assert.deepEqual([r.ok, r.code], [false, 'BUSY']);
  await pico.stop(); await jog; await pico.send('RESUME');
  r = await pico.send('SET cl_5 4.4');
  assert.equal(r.raw, 'OK SET cl_5 = 4.4 (SAVE 해야 남음)');
  r = await pico.send('SAVE');
  assert.deepEqual([r.f.save ?? null, r.raw.startsWith('OK SAVE 23 ')], [null, true]);
  r = await pico.send('GET cl_5');
  assert.equal(r.raw, 'OK GET cl_5 = 4.4');
  await pico.disconnect();
});

test('막힘 안내에 쓰는 ERR들: NOCAL · NOTHOMED · LOCK · RANGE', async () => {
  const { pico } = await rig();
  let r = await pico.send('RAIL 1 5');
  assert.equal(r.code, 'NOCAL');
  assert.equal(explain(r).fix.cmd, undefined);
  assert.match(explain(r).title, /순환 방향/);
  r = await pico.send('GO x 5');
  assert.deepEqual([r.code, r.raw], ['NOTHOMED', 'ERR NOTHOMED x']);
  assert.equal(explain(r).fix.cmd, 'HOME x');
  r = await pico.send('JOG z 1');                              // 푸셔 · 클램프 원점 전 → 높이는 막힌다
  assert.deepEqual([r.code, r.raw], ['LOCK', 'ERR LOCK X']);
  r = await pico.send('JOG x 9');
  assert.equal(r.raw, 'ERR RANGE x 한 번에 5까지 (원점 전)');
  r = await pico.send('BOGUS');
  assert.equal(r.code, 'UNKNOWN');
  await pico.disconnect();
});

test('처음부터 한 개 깨기까지: 원점 → 높이 → 서보 → 깨기 → 다음 칸', async () => {
  const { pico } = await rig({ timeScale: 60 });
  const force = [], ev = [];
  pico.on('force', (p) => force.push(p.v));
  pico.on('ev', (p) => ev.push(p.raw));
  let r = await pico.send('HOME');
  assert.equal(r.raw, 'ERR NOCAL dir_rail (SET dir_rail <값>)');
  await pico.send('SET dir_rail 0');
  r = await pico.send('HOME');
  assert.equal(r.raw, 'OK HOME');
  assert.equal(pico.status === null, false);
  await pico.send('STATUS');
  assert.deepEqual([pico.status.homed, pico.status.z, pico.status.cl, pico.status.sv, pico.status.cell], ['XZCR', 34.5, 6.2, 2, 0]);
  r = await pico.send('BREAK 5');
  assert.equal(r.raw, 'ERR LOCK Z');
  assert.equal(explain(r, { status: pico.status }).fix.cmd, 'ZSET 5');
  r = await pico.send('ZSET 5');
  assert.equal(r.raw, 'OK ZSET Z=19.50');
  r = await pico.send('BREAK 1');
  assert.equal(r.raw, 'ERR LOCK Z');
  r = await pico.send('BREAK 5');
  assert.ok(r.ok, r.raw);
  assert.match(r.raw, /^OK BREAK POS F=\d\.\d X=\d\.\d\d TOUCH=1 SEEN=-$/);
  assert.ok(force.length > 20, `FORCE 줄 ${force.length}`);
  assert.equal(force[0].length, 4);                            // 끌림 표를 빼는 중이면 네 칸
  assert.ok(ev.some((e) => e.startsWith('EV BREAK POS F=')));
  r = await pico.send('RAIL 1 5');
  assert.equal(r.raw, 'OK RAIL CELL=1 CRADLE=4');
  r = await pico.send('RAIL 1 10');
  assert.equal(r.raw, 'ERR LOCK Z');                           // 10 mL가 지나가려면 더 높아야
  r = await pico.send('SERVO 1');
  assert.equal(r.raw, 'OK SERVO');
  await pico.send('STATUS');
  assert.equal(pico.status.sv, 1);
  await pico.disconnect();
});

test('앞문: 열리면 정지, 닫고 다시 시작하면 움직이던 축의 원점을 다시', async () => {
  const { pico, fake } = await rig({ timeScale: 20 });
  const ev = [];
  pico.on('ev', (p) => ev.push(p.raw));
  await pico.send('HOME x');
  const go = pico.send('GO x 12 1');
  await new Promise((r) => setTimeout(r, 120));
  fake.door(true);
  const r = await go;
  assert.equal(r.raw, 'ERR DOOR');
  await pico.send('STATUS');
  assert.deepEqual([pico.status.st, pico.status.why, pico.status.door, pico.status.homed], ['STOPPED', 'DOOR', 1, '']);
  assert.equal((await pico.send('RESUME')).raw, 'ERR LOCK DOOR');
  fake.door(false);
  assert.equal((await pico.send('RESUME')).f.nothomed, 'x,z,cl,rail');
  assert.deepEqual(ev, ['EV DOOR 1', 'EV DOOR 0']);
  await pico.disconnect();
});

test('설정값마다 쉬운 이름과 화면 묶음이 있다', () => {
  const groups = new Set(VIEW_GROUPS.map((g) => g[0]));
  for (const c of CONFIG) {
    assert.ok(NAMES[c.name]?.[0], `${c.name}: 쉬운 이름 없음`);
    assert.ok(groups.has(viewGroup(c)), `${c.name}: 묶음 ${viewGroup(c)}`);
  }
  assert.deepEqual(Object.keys(NAMES).filter((k) => !CONFIG.some((c) => c.name === k)), []);
  assert.equal(CONFIG.filter((c) => c.def === null).length, 12);       // 빈칸이 기본인 값 (12/8 cam_ref 더함)
});
