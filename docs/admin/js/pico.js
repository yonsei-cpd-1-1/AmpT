// 규약 층: 명령에 #번호를 붙여 보내고, 같은 번호의 OK / ERR만 그 명령의 답으로 돌려준다.
// Pico가 먼저 보내는 줄 (READY · EV · FORCE · LC · HALL)은 사건으로 나눠 준다.
// 기준: docs/protocol3.md, firmware/ampt3/machine.h command().
//
//   const pico = new Pico();
//   pico.on('status', (s) => …);
//   await pico.connect(transport);
//   const r = await pico.send('JOG rot 90');     // { ok, raw, code, f, flags, … } — 던지지 않는다
//   pico.stop();                                  // 언제나 바로 나간다

import { parseLine, fields } from './parse.js';

// 번호 범위: Pi의 라이브 화면이 UART로 1~999를 쓴다 (그 답이 USB 창에도 보임) → 겹치지 않게 5001부터
const TAG_LO = 5001, TAG_HI = 8999;
const POLL_IDLE_MS = 500, POLL_BUSY_MS = 250;

/** 명령별 제한 시간 (ms). 오래 걸리는 명령은 끝났을 때 답한다. */
export function timeoutFor(cmd) {
  const v = cmd.trim().toLowerCase().split(/\s+/);
  const n = (i, d) => (Number.isFinite(Number(v[i])) && v[i] !== undefined ? Math.abs(Number(v[i])) : d);
  switch (v[0]) {
    case 'home': return v[1] === 'rail' ? 45000 : v[1] ? 20000 : 70000;      // 레일은 30 mm/s로 한 바퀴 반까지
    case 'break': case 'probe': return 40000;
    case 'drag': return /^\d+$/.test(v[1] ?? '') && !['off', 'dump'].includes(v[2]) ? 20000 + 25000 * n(2, 1) : 5000;
    case 'rail': return 25000;
    case 'zset': return 15000;
    case 'servo': return 6000;
    case 'align': return 12000;
    case 'jog': {
      const dflt = v[1] === 'rail' ? 30 : v[1] === 'rot' ? 180 : 5;
      return 6000 + (n(2, 5) / Math.max(0.2, n(3, dflt))) * 1500;
    }
    case 'go': return 6000 + (40 / Math.max(0.2, n(3, 5))) * 1500;
    case 'tare': return 4000;
    case 'save': case 'defaults': return 4000;
    default: return 2500;
  }
}

export class Pico {
  constructor() {
    this.transport = null;
    this.link = 'off';             // off · opening · on · mute(열렸는데 답이 없음)
    this.ready = null;             // READY 줄에서 읽은 것 (펌웨어 이름 · 버전 · 저장값 수)
    this.status = null;            // 마지막 STATUS
    this.statusAt = 0;
    this.flags = [];               // OK 줄 꼬리표 (DOOR_IGNORE · LOCK_IGNORE · JOG_FREE)
    this.pending = new Map();      // 번호 → { cmd, resolve, timer, t0, quiet }
    this.collector = null;         // 번호 없는 여러 줄 답 (CONFIG · HELP · DRAG DUMP)을 모으는 중
    this.lock = Promise.resolve(); // 여러 줄 답은 한 번에 하나만
    this.tag = TAG_LO - 1;
    this.listeners = new Map();
    this.pollTimer = null;
    this.pollMiss = 0;
    this.writeChain = Promise.resolve();
  }

  // ───────────── 사건 ─────────────
  on(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
    this.listeners.get(ev).add(fn);
    return () => this.listeners.get(ev)?.delete(fn);
  }
  emit(ev, data) {
    for (const fn of this.listeners.get(ev) ?? []) {
      try { fn(data); } catch (e) { console.error(`[pico] ${ev} 처리 중 오류`, e); }
    }
  }
  get connected() { return this.link === 'on' || this.link === 'mute'; }
  get sim() { return this.transport?.kind === 'fake'; }

  // ───────────── 연결 ─────────────
  /**
   * 열고 → READY 줄을 기다리고 → PING으로 확인. 돌려주는 것: { ok, reason }
   * reason: open(포트를 못 엶) · silent(답이 없음) · firmware(다른 펌웨어)
   */
  async connect(transport) {
    if (this.transport) await this.disconnect();
    this.transport = transport;
    this.ready = null;
    this.status = null;
    this.flags = [];
    this.setLink('opening');
    transport.onLine = (s) => this.onLine(s);
    transport.onClose = (why) => this.onLost(why);
    try {
      await transport.open();
    } catch (e) {
      this.transport = null;
      this.setLink('off');
      return { ok: false, reason: 'open', error: e };
    }
    // READY는 포트가 열릴 때 Pico가 먼저 낸다. 조금 기다렸다가, 안 왔어도 PING으로 살아 있는지 본다
    if (!this.ready) await new Promise((r) => {
      const off = this.on('ready', () => { off(); r(); });
      setTimeout(() => { off(); r(); }, 1200);
    });
    let pong = await this.send('PING', { quiet: true, timeout: 1500 });
    if (!pong.ok) pong = await this.send('PING', { quiet: true, timeout: 1500 });
    if (!this.transport) return { ok: false, reason: 'open' };
    if (!pong.ok) {
      this.setLink('mute');
      return { ok: false, reason: 'silent' };
    }
    const st = await this.send('STATUS', { quiet: true });
    if (!st.ok || !this.status || (this.ready && this.ready.fw !== 'ampt3')) {
      this.setLink('mute');
      return { ok: false, reason: 'firmware', fw: this.ready?.fw ?? '' };
    }
    this.setLink('on');
    this.startPolling();
    return { ok: true };
  }

  async disconnect() {
    this.stopPolling();
    const t = this.transport;
    this.transport = null;
    this.failAll('closed');
    if (t) { t.onClose = () => {}; try { await t.close(); } catch { /* */ } }
    this.setLink('off');
  }

  onLost(why) {
    this.stopPolling();
    this.transport = null;
    this.failAll('lost');
    this.setLink('off', why || 'lost');
  }

  setLink(link, why = '') {
    this.link = link;
    this.emit('link', { link, why });
  }

  failAll(why) {
    for (const [tag, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(tag);
      p.resolve(this.result(p, { ok: false, lost: true, raw: `(연결이 끊김: ${why})`, code: 'LOST' }));
    }
    if (this.collector) { const c = this.collector; this.collector = null; clearTimeout(c.timer); c.resolve(null); }
  }

  // ───────────── 보내기 ─────────────
  write(text, quiet) {
    const t = this.transport;
    if (!t) return Promise.reject(new Error('연결 안 됨'));
    this.emit('log', { at: Date.now(), dir: 'tx', text, quiet: !!quiet });
    this.writeChain = this.writeChain.then(() => t.writeLine(text)).catch((e) => { this.emit('log', { at: Date.now(), dir: 'err', text: `보내기 실패: ${e?.message ?? e}` }); });
    return this.writeChain;
  }

  result(p, extra) {
    return { cmd: p.cmd, ok: false, raw: '', code: '', f: {}, flags: [], timeout: false, lost: false, ms: Date.now() - p.t0, ...extra };
  }

  /**
   * 명령 하나. 답이 올 때까지 (또는 제한 시간까지) 기다린 뒤 결과를 돌려준다 — 실패해도 던지지 않는다.
   * 결과: { cmd, ok, raw('OK JOG x=8.000'), code(ERR 뒤 첫 낱말), f({ x: 8 }), flags, timeout, lost, ms }
   */
  send(cmd, opt = {}) {
    const text = cmd.trim().replace(/\s+/g, ' ');
    if (!this.transport) {
      return Promise.resolve({ cmd: text, ok: false, raw: '(연결 안 됨)', code: 'LOST', f: {}, flags: [], timeout: false, lost: true, ms: 0 });
    }
    this.tag = this.tag >= TAG_HI ? TAG_LO : this.tag + 1;
    const tag = this.tag;
    return new Promise((resolve) => {
      const p = { cmd: text, resolve, t0: Date.now(), quiet: !!opt.quiet, timer: null };
      p.timer = setTimeout(() => {
        this.pending.delete(tag);
        const r = this.result(p, { timeout: true, code: 'TIMEOUT', raw: '(답이 없음)' });
        if (!p.quiet) this.emit('log', { at: Date.now(), dir: 'err', text: `${text} → 답이 없음 (${Math.round(r.ms / 100) / 10}초)` });
        this.emit('reply', r);
        resolve(r);
      }, opt.timeout ?? timeoutFor(text));
      this.pending.set(tag, p);
      this.write(`#${tag} ${text}`, p.quiet);
    });
  }

  /** 정지. 기다리는 것 없이 바로 나간다 — 돌던 명령들은 Pico가 ERR STOP으로 답한다. */
  stop() {
    this.emit('stopping', {});
    return this.send('STOP', { timeout: 2000 });
  }

  // ───────────── 여러 줄 답 ─────────────
  exclusive(fn) {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => {});
    return run;
  }
  collect(until, ms) {
    return new Promise((resolve) => {
      const c = { lines: [], until, resolve: (v) => resolve(v), timer: null };
      c.timer = setTimeout(() => { if (this.collector === c) { this.collector = null; resolve(null); } }, ms);
      this.collector = c;
    });
  }

  /** CONFIG → { ok, values: { 이름: 값|null }, changed: Set(기본과 다른 이름), raw: [줄…] } */
  readConfig() {
    return this.exclusive(async () => {
      if (!this.transport) return { ok: false, values: {}, changed: new Set(), raw: [] };
      const got = this.collect((p) => p.k === 'ok' && p.raw.startsWith('OK CONFIG'), 5000);
      this.write('CONFIG', true);
      const lines = await got;
      if (!lines) return { ok: false, values: {}, changed: new Set(), raw: [] };
      const values = {}, changed = new Set();
      for (const p of lines) {
        if (p.k !== 'cfg') continue;
        values[p.name] = p.value;
        if (p.changed) changed.add(p.name);
      }
      const r = { ok: Object.keys(values).length > 0, values, changed, raw: lines.map((p) => p.line) };
      if (r.ok) this.emit('config', r);
      return r;
    });
  }

  /** HELP → 줄 목록 (끝 표시가 없어서 뒤에 PING을 보내 끝을 안다) */
  help() {
    return this.exclusive(async () => {
      const c = this.collect(() => false, 4000);
      this.write('HELP', true);
      await this.send('PING', { quiet: true });
      const col = this.collector;
      this.collector = null;
      if (col) { clearTimeout(col.timer); col.resolve(col.lines); }
      return ((await c) ?? []).map((p) => p.line);
    });
  }

  /** DRAG <크기> DUMP → { ok, points: [[mm, N]…], raw } */
  dragDump(size) {
    return this.exclusive(async () => {
      const c = this.collect(() => false, 6000);
      const r = await this.send(`DRAG ${size} DUMP`);
      const col = this.collector;
      this.collector = null;
      if (col) { clearTimeout(col.timer); col.resolve(col.lines); }
      const lines = (await c) ?? [];
      return { ok: r.ok, raw: r.raw, points: lines.filter((p) => p.k === 'dragpt' && p.size === Number(size)).map((p) => [p.x, p.f]) };
    });
  }

  // ───────────── 상태 묻기 ─────────────
  startPolling() {
    this.stopPolling();
    const tick = async () => {
      this.pollTimer = null;
      if (!this.transport) return;
      const r = await this.send('STATUS', { quiet: true, timeout: 1500 });
      if (!this.transport) return;
      if (r.ok) {
        this.pollMiss = 0;
        if (this.link === 'mute') this.setLink('on');
      } else if (r.timeout && ++this.pollMiss >= 3 && this.link === 'on') {
        this.setLink('mute', 'silent');      // 포트는 열려 있는데 답이 없다 (USB가 멈췄거나 다른 프로그램이 같이 씀)
      }
      this.pollTimer = setTimeout(tick, this.status?.st === 'BUSY' ? POLL_BUSY_MS : POLL_IDLE_MS);
    };
    this.pollTimer = setTimeout(tick, 0);
  }
  stopPolling() {
    clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.pollMiss = 0;
  }

  // ───────────── 받기 ─────────────
  onLine(line) {
    const p = parseLine(line);
    p.line = line;
    const mine = p.tag !== null ? this.pending.get(p.tag) : null;
    const quiet = mine ? mine.quiet : p.k === 'status' || p.k === 'lc' || p.k === 'hall' || (p.k === 'pong' && !mine) || (this.collector && p.tag === null && (p.k === 'cfg' || p.k === 'ok' || p.k === 'other' || p.k === 'dragpt'));
    this.emit('log', { at: Date.now(), dir: 'rx', text: line, k: p.k, quiet: !!quiet, cmd: mine?.cmd });

    if (p.k === 'ok' || p.k === 'status' || p.k === 'pong') {
      if (p.flags.join() !== this.flags.join()) { this.flags = p.flags; this.emit('flags', p.flags); }
    }
    if (p.k === 'status') {
      this.status = p;
      this.statusAt = Date.now();
      this.emit('status', p);
    }
    if (mine && (p.k === 'ok' || p.k === 'err' || p.k === 'pong' || p.k === 'status')) {
      clearTimeout(mine.timer);
      this.pending.delete(p.tag);
      const ok = p.k !== 'err';
      const r = this.result(mine, { ok, raw: p.raw, code: ok ? '' : (p.raw.split(/\s+/)[1] ?? ''), f: fields(p.raw), flags: p.flags });
      this.emit('reply', r);
      mine.resolve(r);
      return;
    }
    if (p.tag === null && this.collector && ['cfg', 'ok', 'err', 'other', 'dragpt'].includes(p.k)) {
      const c = this.collector;
      c.lines.push(p);
      if (c.until(p)) { this.collector = null; clearTimeout(c.timer); c.resolve(c.lines); }
      return;
    }
    switch (p.k) {
      case 'ready': this.ready = p; this.emit('ready', p); break;
      case 'ev': this.emit('ev', p); break;
      case 'force': this.emit('force', p); break;
      case 'lc': this.emit('lc', p); break;
      case 'hall': this.emit('hall', p); break;
      default: break;                          // > 메아리 (Pi가 UART로 보낸 명령) · 남의 번호가 붙은 답은 기록에만 남는다
    }
  }
}
