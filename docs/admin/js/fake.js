// 가짜 Pico — '연습 모드'. 기계 없이 화면을 눌러 보고, 자동 확인에도 쓴다.
// firmware/ampt3/machine.h의 명령 · 답 · 인터록을 줄 단위로 흉내 낸다 (스텝 · 가속 · 스위치 물리는 없고 시간만 맞춘다).
// 진짜와 다른 점: 가속 없이 일정한 속도, 원점 스위치 오류 · 홀 오차 · 로드셀 고장은 일어나지 않는다, 앰플은 늘 깨진다.

import { CONFIG, FW, RAIL } from './config.gen.js';

// 12/7 기계에 저장된 값 (logs/pico_config_20261207_after_drag.txt + 그날 낮 dir_rot 0). 순환 방향만 아직 빈칸
export const MACHINE_SAVED = {
  dir_x: 1, dir_z: 1, dir_cl: 0, dir_rot: 0, x_touch_1: 11.4, x_touch_2: 11.7, x_touch_5: 11.5, f_max: 40, lc_cpn: 22500,
  x_max: 16, d_1: 4.6, d_2: 4.3, d_5: 4.5, brk_pos: 2, z_2: 12, z_5: 19.5, z_park: 3,
  cl_1: 1.5, cl_2: 2.3, cl_5: 4.6, cl_open: 10.4, f_min: 1, f_touch: 0.8,
};

const AX = ['x', 'z', 'cl', 'rail', 'rot'];
const LIN = { x: true, z: true, cl: true };
const SIZES = [1, 2, 5, 10];
const LAP = RAIL.lap, CELL = RAIL.cell, POS_TOL = 0.05;
const HELP = [
  '── ampt3 명령 (#n을 앞에 붙이면 답에도 붙음) ──',
  'HOME [x|z|cl|rail]   원점: X → 클램프 → Z → Z 10 mL 높이 → 서보 → 레일 홀. k0을 비우고!',
  'RAIL <칸> [크기]     칸만큼 앞으로 (0 = 끊긴 이동을 마저). 크기 = k0을 지나는 가장 큰 앰플 (0 = 없음, 빼면 10)',
  'ZSET <크기> · SERVO <크기> · ALIGN <deg> · BREAK <크기>     크기 = 1 · 2 · 5 · 10',
  'PROBE <크기>         X가 닿는 위치 재기: 잡고 → 천천히 다가가 2 N에서 멈춤 → 위치를 알려 주고 물러남',
  'DRAG <크기> [회수]   앰플 없이 BREAK처럼 밀어 X 자리별 끌림을 잼 → BREAK · PROBE가 뺌 (SAVE로 남김) · DRAG · DRAG <크기> OFF|DUMP',
  'STOP · RESUME · STATUS · POS · FREE (모터 풀기)',
  'JOG <x|z|cl|rail|rot> <거리> [속도] · GO <x|z|cl> <위치> [속도]',
  'LC (힘 흘리기) · TARE · HALL (홀 흘리기) · SERVO US <us> · SERVO OFF',
  'SET <이름> <값|?> · GET <이름> · CONFIG · SAVE · DEFAULTS',
  '답: OK … / ERR BUSY · LOCK <무엇> · NOCAL <이름> · NOTHOMED <축> · STOPPED · RANGE · ARG',
];

class Abort extends Error {}

const fmtG = (v) => String(Number(Number(v).toPrecision(6)));
const isNum = (s) => typeof s === 'string' && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s);

export class FakePico {
  /** @param {{ saved?: object, timeScale?: number, seed?: number }} opt */
  constructor(opt = {}) {
    this.onLine = () => {};
    this.timeScale = opt.timeScale ?? 1;
    this.info = new Map(CONFIG.map((c) => [c.name, c]));
    this.flash = { ...(opt.saved ?? MACHINE_SAVED) };          // '플래시'에 남은 값
    this.flashDrag = new Set(opt.dragSaved ?? [1, 2, 5]);
    this._seed = opt.seed ?? 7;
    this._timer = null;
    this.boot(false);
  }

  // ───────────── 켜짐 ─────────────
  boot(wdt) {
    this.cfg = {};
    for (const c of CONFIG) this.cfg[c.name] = c.def;
    for (const [k, v] of Object.entries(this.flash)) if (this.info.get(k)?.keep) this.cfg[k] = v;
    this.drag = new Set(this.flashDrag);
    this.t = 0;
    this.ax = {};
    for (const a of AX) this.ax[a] = { pos: 0, tgt: 0, v: 0, moving: false, owner: null, done: null, fail: null };
    this.phys = { x: 2.5, z: 4.0, cl: 5.5 };                   // 원점 전: 스위치까지 실제 거리를 모른다 (원점 찾는 시간에만 씀)
    this.homed = { x: false, z: false, cl: false, rail: false, rot: false };
    this.jobs = new Map();                                     // 이름 → { tag, dead, waits }
    this.stopped = false;
    this.stopWhy = '';
    this.doorOpen = false;
    this.railCell = 0;
    this.magAhead = 133;                                       // 요람 0의 자석이 홀 센서 (k3) 가운데까지 남은 거리 mm
    this.hallBase = 2086;
    this.hallBaseOk = false;
    this.hallErr = 0;
    this.sv = 0;
    this.lcStream = false;
    this.hallStream = false;
    this.streamT = 0;
    this.force = 0;                                            // 지금 로드셀 힘 (영점 기준)
    this.sleeps = [];
    this.bootWdt = wdt;
    this.enALast = -1e9;
  }

  start() {
    if (this._timer) return;
    let last = Date.now(), busy = false;
    this._timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      const now = Date.now();
      let dt = Math.min(200, now - last) * this.timeScale;
      last = now;
      while (dt > 0 && this._timer) {
        const s = Math.min(20, dt);
        this.tick(s);
        dt -= s;
        // 빨리 감기 (자동 확인): 한 걸음마다 기다리던 작업들이 이어 가게 자리를 내준다 — 안 그러면 힘 샘플이 듬성듬성해진다
        if (this.timeScale > 1) for (let i = 0; i < 8; i++) await null;
      }
      busy = false;
    }, 20);
  }
  stop() { clearInterval(this._timer); this._timer = null; }

  /** USB 창이 붙음 → READY 한 줄 */
  hello() {
    const nb = this.blanks();
    this.emit(`READY ${FW.name} ${FW.version}${this.bootWdt ? ' WDT' : ''} SAVED=${Object.keys(this.flash).length} NOCAL=${nb}` +
      `${this.stopped ? ' STOPPED=' + this.stopWhy : ''} (HELP)`);
  }

  // ───────────── 시간 ─────────────
  rnd() { this._seed = (this._seed * 1103515245 + 12345) & 0x7fffffff; return this._seed / 0x7fffffff - 0.5; }

  tick(dt) {
    this.t += dt;
    for (const name of AX) {
      const a = this.ax[name];
      if (!a.moving) continue;
      const step = a.v * dt / 1000;
      const left = a.tgt - a.pos;
      const d = Math.abs(left) <= step ? left : Math.sign(left) * step;
      a.pos += d;
      if (name in this.phys) this.phys[name] += d;
      if (name === 'rail') this.railMoved(d);
      if (LIN[name] || name === 'rot') this.enALast = this.t;
      if (Math.abs(a.tgt - a.pos) < 1e-9) {
        a.pos = a.tgt;
        a.moving = false;
        const done = a.done;
        a.done = a.fail = null;
        if (done) done();
      }
    }
    const due = this.sleeps.filter((s) => s.at <= this.t);
    if (due.length) {
      this.sleeps = this.sleeps.filter((s) => s.at > this.t);
      for (const s of due) s.ok();
    }
    if (this.t - this.streamT >= 200) {
      this.streamT = this.t;
      if (this.lcStream) {
        const f = this.force + this.rnd() * 0.04;
        this.emit(`LC raw=${Math.round(84000 + f * this.cfg.lc_cpn)} F=${f.toFixed(2)} rate=12`);
      }
      if (this.hallStream) {
        const raw = this.hallRaw();
        const dev = raw - this.hallBase;
        this.emit(`HALL raw=${raw} dev=${dev >= 0 ? '+' : ''}${dev} base=${this.hallBase}${Math.abs(dev) > this.cfg.hall_on ? ' IN' : ''}`);
      }
    }
  }

  railMoved(d) {
    const before = this.magAhead;
    this.magAhead = (((this.magAhead - d) % LAP) + LAP) % LAP;
    // 자석이 k3를 지나감 (앞으로 돌 때) → 원점을 잡은 뒤면 오차 한 줄
    if (d > 0 && before - d <= 0 && this.homed.rail && this.ax.rail.owner !== 'HOME') {
      this.hallErr = Math.round(this.rnd() * 20) / 100;
      this.emit(`EV HALL ERR=${this.hallErr.toFixed(2)}`);
    }
  }
  hallRaw() {
    const dist = Math.min(this.magAhead, LAP - this.magAhead);
    return Math.round(this.hallBase + this.rnd() * 14 - 458 * Math.exp(-((dist / 4.2) ** 2)));
  }

  // ───────────── 축 · 작업 ─────────────
  axIdle(a) { return !this.ax[a].moving && !this.ax[a].owner; }
  anyMoving() { return AX.some((a) => this.ax[a].moving); }
  anyJob() { return this.jobs.size > 0; }

  move(job, name, target, v) {
    const a = this.ax[name];
    return new Promise((ok, fail) => {
      if (job.dead) return fail(new Abort(job.dead));
      if (Math.abs(target - a.pos) < 1e-9 || !(v > 0)) return ok();
      a.tgt = target; a.v = v; a.moving = true; a.done = ok; a.fail = fail;
    });
  }
  sleep(job, ms) {
    return new Promise((ok, fail) => {
      if (job.dead) return fail(new Abort(job.dead));
      const s = { at: this.t + ms, ok, fail, job };
      this.sleeps.push(s);
    });
  }
  /** 작업 하나를 돌린다. 끝나면 답, STOP · 문으로 끊기면 ERR <이유>. */
  run(name, tag, axes, body) {
    const job = { name, tag, axes, dead: null };
    this.jobs.set(name, job);
    for (const a of axes) this.ax[a].owner = name;
    const end = (text) => {
      if (this.jobs.get(name) !== job) return;
      this.jobs.delete(name);
      for (const a of AX) if (this.ax[a].owner === name) this.ax[a].owner = null;
      this.reply(tag, text);
    };
    body(job).then(end, (e) => {
      if (e instanceof Abort) end(`ERR ${e.message}`);
      else end(`ERR FAKE ${e?.message ?? e}`);
    });
  }
  abortJobs(why) {
    for (const job of [...this.jobs.values()]) job.dead = why;
    for (const name of AX) {
      const a = this.ax[name];
      if (!a.moving) continue;
      a.moving = false;
      const fail = a.fail;
      a.done = a.fail = null;
      if (fail) fail(new Abort(why));
    }
    const sl = this.sleeps;
    this.sleeps = [];
    for (const s of sl) s.fail(new Abort(why));
  }

  // ───────────── 출력 ─────────────
  emit(text) { queueMicrotask(() => this.onLine(text)); }
  reply(tag, text) {
    let s = (tag === null ? '' : `#${tag} `) + text;
    if (text.startsWith('OK')) {
      if (this.cfg.door_ignore > 0.5) s += ' !DOOR_IGNORE';
      if (this.cfg.lock_ignore > 0.5) s += ' !LOCK_IGNORE';
      if (this.cfg.jog_free > 0.5) s += ' !JOG_FREE';
      if (this.cfg.fast > 0.5) s += ' !FAST';
    }
    this.emit(s);
  }
  blank(k) { return this.cfg[k] === null; }
  blanks() { return CONFIG.filter((c) => this.blank(c.name)).map((c) => c.name).join(',') || '-'; }

  // ───────────── 조건 (machine.h canMove · needCal · lock …) ─────────────
  restPos() { return Math.min(this.cfg.cl_rest, this.cfg.cl_open); }
  xBack() { return this.homed.x && this.axIdle('x') && this.ax.x.pos <= this.cfg.x_park + POS_TOL; }
  clFree() { return this.homed.cl && this.axIdle('cl') && this.ax.cl.pos >= this.restPos() - POS_TOL; }
  clPass() { return this.homed.cl && this.axIdle('cl') && this.ax.cl.pos >= this.cfg.cl_open - POS_TOL; }
  zAtLeast(h) { return this.homed.z && this.axIdle('z') && this.ax.z.pos >= h - POS_TOL; }
  /** 조건들을 차례로 본다. 처음 걸린 것의 ERR 글을 돌려준다 (없으면 null). */
  check(...tests) {
    for (const t of tests) { const r = t(); if (r) return r; }
    return null;
  }
  canMove = () => (this.stopped ? `ERR STOPPED ${this.stopWhy} (RESUME 먼저)` : this.doorOpen && this.cfg.door_ignore < 0.5 ? 'ERR LOCK DOOR' : null);
  needCal = (k) => () => (this.blank(k) ? `ERR NOCAL ${k} (SET ${k} <값>)` : null);
  needHomed = (a) => () => (this.homed[a] ? null : `ERR NOTHOMED ${a}`);
  needIdle = (a) => () => (this.axIdle(a) ? null : `ERR BUSY ${a}`);
  lock = (ok, what) => () => (ok() || this.cfg.lock_ignore > 0.5 ? null : `ERR LOCK ${what}`);
  axisLocks(a) {
    const L = this.lock;
    if (a === 'x' || a === 'cl') return [L(() => this.axIdle('rail'), 'RAIL'), L(() => this.axIdle('z'), 'Z')];
    if (a === 'rot') return [L(() => this.axIdle('rail'), 'RAIL')];
    if (a === 'z') return [L(() => this.xBack(), 'X'), L(() => this.clFree(), 'CLAMP'), L(() => this.axIdle('rail'), 'RAIL')];
    return [L(() => this.xBack(), 'X'), L(() => this.clPass(), 'CLAMP'), L(() => this.axIdle('rot'), 'ROT'), L(() => this.zAtLeast(this.cfg.z_10), 'Z')];
  }
  axMin(a) { return a === 'x' ? 0.2 : a === 'z' ? 0.3 : this.cfg.cl_min; }
  axMax(a) { return a === 'x' ? this.cfg.x_max : a === 'z' ? this.cfg.z_max : this.cfg.cl_open; }
  vOf(a) { return this.cfg[`${a}_v`]; }
  cradleAt(station) { return (((3 + this.railCell - station) % 8) + 8) % 8; }

  // ───────────── 명령 ─────────────
  /** 한 줄 받기 (transport가 부른다) */
  write(line) {
    const v = line.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!v.length) return;
    let tag = null;
    if (v[0][0] === '#') {
      if (!/^#\d+$/.test(v[0])) return this.reply(null, 'ERR ARG #번호');
      tag = Number(v[0].slice(1));
      v.shift();
      if (!v.length) return this.reply(tag, 'ERR ARG');
    }
    const c = v[0], a1 = v[1] ?? '';
    const R = (text) => this.reply(tag, text);
    switch (c) {
      case 'ping': return R('PONG');
      case 'help': case '?': return HELP.forEach((h) => this.emit(h));
      case 'status': return this.emit((tag === null ? '' : `#${tag} `) + this.statusLine());
      case 'stop':
        this.abortJobs('STOP');
        this.stopped = true; this.stopWhy = 'STOP';
        return R('OK STOP');
      case 'resume': {
        if (this.doorOpen && this.cfg.door_ignore < 0.5) return R('ERR LOCK DOOR');
        this.stopped = false; this.stopWhy = '';
        const nh = ['x', 'z', 'cl', 'rail'].filter((a) => !this.homed[a]).join(',');
        return R(`OK RESUME NOTHOMED=${nh || '-'}`);
      }
      case 'free':
        this.abortJobs('STOP');
        for (const a of AX) this.homed[a] = false;
        return R('OK FREE (모든 모터 풀림 · 원점 지워짐)');
      case 'home': return this.cmdHome(tag, a1);
      case 'rail': return this.cmdRail(tag, v);
      case 'zset': return this.cmdZset(tag, v);
      case 'servo': return this.cmdServo(tag, v);
      case 'align': return this.cmdAlign(tag, v);
      case 'break': return this.cmdBreak(tag, v, 'BREAK');
      case 'probe': return this.cmdBreak(tag, v, 'PROBE');
      case 'drag': return this.cmdDrag(tag, v);
      case 'jog': return this.cmdMove(tag, v, false);
      case 'go': return this.cmdMove(tag, v, true);
      case 'pos': {
        let b = 'OK POS';
        for (const a of AX) b += LIN[a] && !this.homed[a] ? ` ${a}=?` : ` ${a}=${this.ax[a].pos.toFixed(3)}`;
        return R(`${b} cell=${this.railCell}${this.homed.rail ? '' : '?'}`);
      }
      case 'lc':
        this.lcStream = a1 !== 'off' && (a1 === 'on' || !this.lcStream);
        return R(this.lcStream ? 'OK LC ON' : 'OK LC OFF');
      case 'tare':
        if (this.jobs.has('TARE')) return R('ERR BUSY TARE');
        return this.run('TARE', tag, [], async (job) => { await this.sleep(job, 1000); this.force = 0; return 'OK TARE 84012 (샘플 12)'; });
      case 'hall':
        this.hallStream = a1 !== 'off' && (a1 === 'on' || !this.hallStream);
        return R(this.hallStream ? 'OK HALL ON' : 'OK HALL OFF');
      case 'set': return this.cmdSet(tag, v);
      case 'get': {
        if (!this.info.has(a1)) return R('ERR ARG GET <이름>');
        return R(`OK GET ${a1} = ${this.blank(a1) ? '빈칸' : fmtG(this.cfg[a1])}`);
      }
      case 'config': {
        for (const k of CONFIG) {
          const val = this.blank(k.name) ? '빈칸' : fmtG(this.cfg[k.name]);
          const def = k.def === null ? '빈칸' : fmtG(k.def);
          this.emit(`${this.cfg[k.name] === k.def ? ' ' : '*'} ${k.name.padEnd(14)} ${val.padEnd(8)} (기본 ${def})  ${k.desc}`);
        }
        return this.emit('OK CONFIG (* = 기본값과 다름)');
      }
      case 'save': {
        if (this.busyAny()) return R('ERR BUSY (멈춘 뒤에)');
        this.flash = {};
        for (const k of CONFIG) if (k.keep && this.cfg[k.name] !== null && this.cfg[k.name] !== k.def) this.flash[k.name] = this.cfg[k.name];
        this.flashDrag = new Set(this.drag);
        return R(`OK SAVE ${Object.keys(this.flash).length} (기본값과 다른 값 수) DRAG ${this.drag.size} (끌림 표 수)`);
      }
      case 'defaults':
        if (this.busyAny()) return R('ERR BUSY (멈춘 뒤에)');
        for (const k of CONFIG) this.cfg[k.name] = k.def;
        this.drag.clear();
        for (const a of AX) this.homed[a] = false;
        return R('OK DEFAULTS (코드 기본값으로 · 끌림 표도 지움 — 플래시까지 지우려면 SAVE)');
      default: return R(`ERR UNKNOWN ${c} (HELP)`);
    }
  }
  busyAny() { return [...this.jobs.keys()].some((n) => n !== 'TARE') || this.anyMoving(); }

  statusLine() {
    let st;
    if (this.stopped) st = `STOPPED:${this.stopWhy}`;
    else {
      const names = [...this.jobs.keys()].filter((n) => n !== 'TARE').map((n) => (n.startsWith('MOVE') ? 'MOVE' : n));
      st = names.length ? `BUSY:${names.join('+')}` : this.anyMoving() ? 'BUSY:STOPPING' : 'IDLE';
    }
    const hm = ['x', 'z', 'cl', 'rail'].map((a, i) => (this.homed[a] ? 'XZCR'[i] : '')).join('') || '-';
    const warn = [];
    if (this.cfg.door_ignore > 0.5) warn.push('DOOR_IGNORE');
    if (this.cfg.lock_ignore > 0.5) warn.push('LOCK_IGNORE');
    if (this.cfg.jog_free > 0.5) warn.push('JOG_FREE');
    if (this.cfg.fast > 0.5) warn.push('FAST');
    const swCl = this.homed.cl && this.ax.cl.pos >= this.cfg.cl_home - 1e-6 ? 1 : 0;
    const enA = this.t - this.enALast < this.cfg.en_idle_ms ? 'A' : '';
    const enB = this.homed.rail || this.ax.rail.moving ? 'B' : '';
    const f = this.blank('lc_cpn') ? 0 : this.force + this.rnd() * 0.04;
    return `OK STATUS ST=${st} DOOR=${this.doorOpen ? 1 : 0} HOMED=${hm} X=${this.ax.x.pos.toFixed(2)} Z=${this.ax.z.pos.toFixed(2)} ` +
      `CL=${this.ax.cl.pos.toFixed(2)} CELL=${this.railCell} RAIL=${this.ax.rail.pos.toFixed(1)} ROT=${this.ax.rot.pos.toFixed(1)} ` +
      `SV=${this.sv} SW=00${swCl} EN=${enA}${enB} LC=12 F=${f.toFixed(2)} HALL=${this.hallRaw()} HALLERR=${this.hallErr.toFixed(2)} ` +
      `TICK=9 LOOP=1040 WARN=${warn.join('+') || '-'} NOCAL=${this.blanks()}`;
  }

  cmdSet(tag, v) {
    const R = (t) => this.reply(tag, t);
    const k = this.info.get(v[1]);
    if (!k) return R('ERR ARG SET <이름> <값|?> — 이름은 CONFIG');
    if (v.length < 3) return R(`ERR ARG SET ${k.name} <값|?>`);
    if (this.busyAny()) return R('ERR BUSY (멈춘 뒤에)');
    let val;
    if (v[2] === '?') val = null;
    else if (!isNum(v[2]) || Number(v[2]) < k.lo || Number(v[2]) > k.hi) return R(`ERR RANGE ${k.name} (${fmtG(k.lo)}~${fmtG(k.hi)})`);
    else val = Number(v[2]);
    if (val === null && k.def !== null) return R(`ERR ARG ${k.name}는 비울 수 없음`);
    this.cfg[k.name] = val;
    const di = ['dir_x', 'dir_z', 'dir_cl', 'dir_rail', 'dir_rot'].indexOf(k.name);
    if (di >= 0) this.homed[AX[di]] = false;                   // 방향이 바뀌면 원점을 다시
    if (k.name === 'door_ignore' && val > 0.5 && this.stopped && this.stopWhy === 'DOOR') { this.stopped = false; this.stopWhy = ''; }
    // 빠른 모드를 끄면 클램프가 쉬는 자리로 (machine.h cmdSet)
    if (k.name === 'fast' && val < 0.5 && !this.stopped && !this.doorOpen && this.homed.cl && this.ax.cl.pos > this.restPos() + POS_TOL) {
      this.move({ dead: null }, 'cl', this.restPos(), this.cfg.cl_v).catch(() => {});
      return R(`OK SET fast = 0 (저장 안 됨) · 클램프 쉬는 자리 ${this.restPos().toFixed(1)}로`);
    }
    if (val === null) return R(`OK SET ${k.name} = 빈칸`);
    return R(`OK SET ${k.name} = ${fmtG(val)}${k.keep ? ' (SAVE 해야 남음)' : ' (저장 안 됨)'}`);
  }

  cmdHome(tag, which) {
    const R = (t) => this.reply(tag, t);
    let e = this.check(this.canMove);
    if (e) return R(e);
    if (this.jobs.has('HOME')) return R('ERR BUSY HOME');
    let seq, own;
    if (!which) {
      e = this.check(...AX.map((a) => this.needCal(`dir_${a}`)));
      if (e) return R(e);
      if (this.anyJob() || this.anyMoving()) return R('ERR BUSY');
      seq = ['x', 'cl', 'z', 'zup', 'servo', 'clpass', 'rail', 'clrest'];
      own = [...AX];
    } else {
      if (!['x', 'z', 'cl', 'rail'].includes(which)) return R('ERR ARG HOME [x|z|cl|rail]');
      e = this.check(this.needCal(`dir_${which}`), this.needIdle(which));
      if (e) return R(e);
      if (which === 'rail' && this.homed.cl) {
        const L = this.lock;
        e = this.check(this.needIdle('cl'), L(() => this.xBack(), 'X'), L(() => this.clFree(), 'CLAMP'), L(() => this.axIdle('rot'), 'ROT'),
          L(() => this.zAtLeast(this.cfg.z_10), 'Z'));
        if (e) return R(e);
        seq = ['clpass', 'rail', 'clrest'];
        own = ['rail', 'cl'];
      } else {
        e = this.check(...this.axisLocks(which));
        if (e) return R(e);
        seq = [which];
        own = [which];
      }
    }
    this.run('HOME', tag, own, async (job) => {
      const c = this.cfg;
      for (const s of seq) {
        if (LIN[s]) {
          // 스위치까지 → 물러남 → 천천히 다시 → 0 맞춤 → 서는 자리
          const sw = s === 'cl' ? c.cl_home : 0;
          const a = this.ax[s];
          await this.move(job, s, a.pos + (sw - this.phys[s]), c.home_v);
          const back = s === 'cl' ? -c.home_back : c.home_back;
          await this.move(job, s, a.pos + back, c.home_v);
          await this.move(job, s, a.pos - back, c.home_slow);
          a.pos = a.tgt = sw; this.phys[s] = sw;
          this.homed[s] = true;
          await this.move(job, s, s === 'x' ? c.x_park : s === 'z' ? c.z_park : this.restPos(), this.vOf(s));
        } else if (s === 'zup') await this.move(job, 'z', c.z_10, c.z_v);
        else if (s === 'servo') { this.sv = 0; await this.sleep(job, c.sv_ms); this.sv = 2; }
        else if (s === 'clpass' || s === 'clrest') {
          if (!this.homed.cl) throw new Abort('HOME cl NOTHOMED (클램프 원점부터)');
          await this.move(job, 'cl', s === 'clpass' ? c.cl_open : this.restPos(), c.cl_v);
        } else if (s === 'rail') {
          this.homed.rail = false;
          const a = this.ax.rail;
          const far = this.magAhead < 12 ? this.magAhead + LAP : this.magAhead;      // 자석 위에서 시작하면 한 바퀴
          await this.move(job, 'rail', a.pos + far - 6, c.rail_home_v);
          await this.move(job, 'rail', a.pos + 6, c.rail_home_slow);
          a.pos = a.tgt = 0; this.magAhead = 0; this.railCell = 0;
          this.hallBaseOk = true; this.hallErr = 0;
          this.homed.rail = true;
        }
      }
      // machine.h homeTick: 마지막 단계가 레일일 때만 (클램프 원점 전의 HOME rail) 홀 값을 붙인다
      return this.homed.rail && seq[seq.length - 1] === 'rail' ? `OK HOME HALLW=8.6 HALLBASE=${this.hallBase}` : 'OK HOME';
    });
  }

  cmdRail(tag, v) {
    const R = (t) => this.reply(tag, t);
    if (v.length < 2 || !/^[0-8]$/.test(v[1])) return R('ERR ARG RAIL <0~8칸> [k0을 지나는 가장 큰 크기 0|1|2|5|10]');
    const k = Number(v[1]);
    let size = 10;
    if (v.length > 2) {
      if (v[2] === '0') size = 0;
      else if (SIZES.includes(Number(v[2]))) size = Number(v[2]);
      else return R('ERR ARG RAIL <칸> [0|1|2|5|10]');
    }
    const L = this.lock;
    const e = this.check(this.canMove, this.needCal('dir_rail'), this.needHomed('rail'), this.needIdle('rail'),
      L(() => this.xBack(), 'X'), L(() => this.clFree(), 'CLAMP'), L(() => this.axIdle('rot'), 'ROT'),
      L(() => (size === 0 ? this.axIdle('z') : this.zAtLeast(this.cfg[`z_${size}`])), 'Z'),
      () => (this.homed.cl ? this.needIdle('cl')() : null));
    if (e) return R(e);
    const clStep = this.homed.cl;
    const atPass = !clStep || this.clPass();
    this.railCell += k;
    this.run('RAIL', tag, clStep ? ['rail', 'cl'] : ['rail'], async (job) => {
      const c = this.cfg;
      if (!atPass) await this.move(job, 'cl', c.cl_open, c.cl_v);
      const n = this.cradleAt(c.cr_k);
      await this.move(job, 'rail', this.railCell * CELL - (n ? c[`cr_${n}`] : 0), c.rail_v);
      if (clStep && !(c.fast > 0.5)) await this.move(job, 'cl', this.restPos(), c.cl_v);   // 빠른 모드: 벌린 채 (BREAK가 거기서 잡음)
      return `OK RAIL CELL=${this.railCell} CRADLE=${this.cradleAt(c.cr_k)}`;
    });
  }

  cmdZset(tag, v) {
    const R = (t) => this.reply(tag, t);
    if (!SIZES.includes(Number(v[1]))) return R('ERR ARG ZSET <1|2|5|10>');
    const h = this.cfg[`z_${Number(v[1])}`];
    const e = this.check(this.canMove, this.needCal('dir_z'), this.needHomed('z'), this.needIdle('z'), ...this.axisLocks('z'));
    if (e) return R(e);
    if (h > this.cfg.z_max) return R(`ERR RANGE z ${h.toFixed(2)} (~${this.cfg.z_max.toFixed(2)})`);
    this.run('ZSET', tag, ['z'], async (job) => {
      await this.move(job, 'z', h, this.cfg.z_v);
      return `OK ZSET Z=${this.ax.z.pos.toFixed(2)}`;
    });
  }

  cmdServo(tag, v) {
    const R = (t) => this.reply(tag, t);
    const a1 = v[1] ?? '';
    if (a1 === 'off') return R(this.jobs.has('SERVO') ? 'ERR BUSY SERVO' : 'OK SERVO OFF');
    if (a1 === 'us') {
      if (!isNum(v[2]) || Number(v[2]) < 400 || Number(v[2]) > 2600) return R('ERR ARG SERVO US <400~2600>');
      const e = this.check(this.canMove, () => (this.jobs.has('SERVO') ? 'ERR BUSY SERVO' : null), this.lock(() => this.clFree(), 'CLAMP'));
      if (e) return R(e);
      this.sv = 0;
      return R(`OK SERVO US ${Math.trunc(Number(v[2]))}`);
    }
    if (!SIZES.includes(Number(a1))) return R('ERR ARG SERVO <1|2|5|10> · SERVO US <us> · SERVO OFF');
    let e = this.check(this.canMove, () => (this.jobs.has('SERVO') ? 'ERR BUSY SERVO' : null));
    if (e) return R(e);
    const want = Number(a1) === 1 ? 1 : 2;
    if (this.sv === want) return R('OK SERVO');
    e = this.check(this.lock(() => this.clFree(), 'CLAMP'));
    if (e) return R(e);
    this.sv = 0;
    this.run('SERVO', tag, [], async (job) => { await this.sleep(job, this.cfg.sv_ms); this.sv = want; return 'OK SERVO'; });
  }

  cmdAlign(tag, v) {
    const R = (t) => this.reply(tag, t);
    if (!isNum(v[1]) || Math.abs(Number(v[1])) > 720) return R('ERR ARG ALIGN <deg -720~720>');
    const e = this.check(this.canMove, this.needCal('dir_rot'), this.needIdle('rot'), this.lock(() => this.axIdle('rail'), 'RAIL'));
    if (e) return R(e);
    this.run('ALIGN', tag, ['rot'], async (job) => {
      await this.move(job, 'rot', this.ax.rot.pos + Number(v[1]), this.cfg.rot_v);
      return 'OK ALIGN';
    });
  }

  // 앰플 없이도 걸리는 끌림 (12/6 기록의 모양: x 3~7 봉우리, 12.8 근처 최고 6.4 N)
  dragAt(x) { return 4.9 * Math.exp(-(((x - 5) / 1.8) ** 2)) + 6.4 * Math.exp(-(((x - 12.8) / 2.6) ** 2)); }

  cmdBreak(tag, v, mode, passes = 1) {
    const R = (t) => this.reply(tag, t);
    const size = Number(v[1]);
    if (!SIZES.includes(size)) return R(`ERR ARG ${mode} <1|2|5|10>`);
    const c = this.cfg, L = this.lock;
    const kxt = `x_touch_${size}`;
    const brk = mode === 'BREAK', drag = mode === 'DRAG', probe = mode === 'PROBE';
    let e = this.check(this.canMove, this.needCal('dir_x'), this.needCal('dir_cl'), brk ? this.needCal(kxt) : () => null,
      this.needCal('f_max'), this.needCal('lc_cpn'), this.needHomed('x'), this.needHomed('cl'),
      () => (this.jobs.has('BREAK') ? 'ERR BUSY BREAK' : null), L(() => this.axIdle('rail'), 'RAIL'), this.needIdle('x'), this.needIdle('cl'));
    if (e) return R(e);
    const pre = brk ? c[kxt] - c.x_pre : c.x_park;
    if (brk && (pre < c.x_park || c[kxt] > c.x_max)) return R(`ERR RANGE x_touch ${c[kxt].toFixed(2)} (후퇴 ${c.x_park.toFixed(2)} + ${c.x_pre.toFixed(2)} ~ 한계 ${c.x_max.toFixed(2)})`);
    const d = c[`d_${size}`] > 0 ? c[`d_${size}`] : c.d_max;
    let end = c.x_max;
    if (!this.blank(kxt)) end = Math.min(c[kxt] + d + (drag ? 0.5 : 0), c.x_max);
    if (drag && end < pre + 1) return R(`ERR RANGE DRAG (끝 ${end.toFixed(2)}가 후퇴 자리 ${pre.toFixed(2)} + 1보다 앞)`);
    e = this.check(L(() => this.homed.z && this.axIdle('z') && Math.abs(this.ax.z.pos - c[`z_${size}`]) <= POS_TOL, 'Z'),
      L(() => this.sv === (size === 1 ? 1 : 2), 'SERVO'), L(() => this.xBack(), 'X'), L(() => this.clFree(), 'CLAMP'));
    if (e) return R(e);
    const clip = brk && c[kxt] + d > c.x_max + 1e-4;
    const comp = !drag && this.drag.has(size);
    const touch = this.blank(kxt) ? 11.5 : c[kxt];             // 가짜 앰플이 실제로 닿는 자리
    const fast = brk && c.fast > 0.5;                          // 빠른 모드 (protocol3 7절)
    this.run('BREAK', tag, ['x', 'cl'], async (job) => {
      const x = this.ax.x;
      const vPush = fast ? c.x_fast_v : probe ? Math.min(c.x_probe_v, c.x_push_v10) : Math.min(c.x_push_v, c.x_push_v10);   // 로드셀 10 Hz 보드
      if (fast) {  // 영점은 후퇴 자리에서 미리, X는 잡기가 끝나고 0.08초 뒤에 닿게 출발해 끝까지 한 번에
        const tCl = Math.abs(c[`cl_${size}`] - this.ax.cl.pos) / c.cl_v * 1000;
        this.move(job, 'cl', c[`cl_${size}`], c.cl_v).catch(() => {});
        await this.sleep(job, Math.max(0, tCl + 80 - (touch - x.pos) / vPush * 1000));
      } else await Promise.all([this.move(job, 'cl', c[`cl_${size}`], c.cl_v), this.move(job, 'x', pre, c.x_v)]);
      let res = '', peak = 0, touched = false, touchX = NaN, lastF = 0;
      for (let pass = 0; pass < (drag ? passes : 1); pass++) {
        if (pass) await this.move(job, 'x', pre, c.x_v);
        if (!fast) await this.sleep(job, 700);                  // 영점 샘플 8개 (빠른 모드는 후퇴 자리에서 미리)
        const startX = x.pos, t0 = this.t;
        const going = this.move(job, 'x', probe ? c.x_max : end, vPush);
        let arrived = false;
        going.then(() => { arrived = true; }, () => {});
        while (!arrived) {
          await Promise.race([this.sleep(job, 89), going]);
          if (job.dead) throw new Abort(job.dead);
          const xp = x.pos;
          // 12/7 기계: 로드셀이 미는 힘을 거의 못 읽는다 (최고 1 N 안팎)
          const amp = drag ? 0 : xp < touch ? 0 : xp < touch + 0.7 ? 1.4 * (xp - touch) : Math.max(0.1, 1.0 - 0.6 * (xp - touch - 0.7));
          const fr = this.dragAt(xp) - this.dragAt(startX) + amp + this.rnd() * 0.06;
          const f = comp ? amp + this.rnd() * 0.08 : fr;
          lastF = f;
          this.force = fr;
          if (c.fstream > 0.5) this.emit(`FORCE ${Math.round(this.t - t0)},${f.toFixed(2)},${(xp - startX).toFixed(3)}${comp ? ',' + fr.toFixed(2) : ''}`);
          if (drag) { if (fr > 20) { res = 'DRAGMAX'; break; } continue; }
          if (f > peak) peak = f;
          if (!touched && f >= c.f_touch) { touched = true; touchX = xp; }
          if (probe && f >= 2.0) { touchX = xp; res = 'PROBE'; break; }
          if (fr >= c.f_max) { res = 'FMAX'; break; }
        }
        if (res) { x.moving = false; x.done = x.fail = null; break; }
      }
      const endX = x.pos;
      if (!res) res = drag ? 'DRAG' : probe ? 'NOTOUCH' : clip || (c.brk_pos < 0.5 && !fast) ? 'LIMIT' : 'POS';
      if (res === 'POS') this.emit(`EV BREAK POS F=${peak.toFixed(1)}`);
      else if (res === 'LIMIT') this.emit(`EV NOBREAK F=${peak.toFixed(1)} LIMIT`);
      else if (res === 'FMAX') this.emit(`EV NOBREAK F=${lastF.toFixed(1)} FMAX`);
      this.force = 0;
      await Promise.all([this.move(job, 'x', c.x_park, c.x_v), this.move(job, 'cl', fast && res === 'POS' ? c.cl_open : this.restPos(), c.cl_v)]);
      const fromT = touched ? endX - touchX : endX - (this.blank(kxt) ? endX : c[kxt]);
      switch (res) {
        case 'POS': return `OK BREAK POS F=${peak.toFixed(1)} X=${fromT.toFixed(2)} TOUCH=${touched ? 1 : 0} SEEN=-`;
        case 'LIMIT': return clip
          ? `ERR NOBREAK LIMIT F=${peak.toFixed(1)} (x_touch_${size} + d가 x_max ${c.x_max.toFixed(2)}를 넘어 정한 거리를 못 감 — d_${size}를 줄이기)`
          : `ERR NOBREAK LIMIT F=${peak.toFixed(1)}`;
        case 'FMAX': return `ERR NOBREAK FMAX F=${lastF.toFixed(1)}`;
        case 'PROBE': return `OK PROBE X=${touchX.toFixed(2)} (넣으려면 SET x_touch_${size} ${touchX.toFixed(2)})`;
        case 'NOTOUCH': return `ERR PROBE NOTOUCH (X ${endX.toFixed(1)}까지 가도 안 닿음 — 앰플 · x_max)`;
        case 'DRAGMAX': return `ERR DRAG FMAX F=${lastF.toFixed(1)} X=${endX.toFixed(2)} (앰플이 있거나 걸림 — 표는 그대로)`;
        default:
          this.drag.add(size);
          return `OK DRAG ${size} N=${passes} X=${(pre + 0.1).toFixed(2)}~${(end - 0.1).toFixed(2)} STOP=${this.blank(kxt) ? '-' : (c[kxt] - c.x_pre).toFixed(2) + '/3.46'} MAX=6.4@12.80 SPREAD=0.15 (SAVE 해야 남음)`;
      }
    });
  }

  cmdDrag(tag, v) {
    const R = (t) => this.reply(tag, t);
    if (v.length < 2) return R('OK DRAG' + SIZES.map((s) => ` ${s}:${this.drag.has(s) ? '1.10~15.90/3회' : '-'}`).join(''));
    const size = Number(v[1]);
    if (!SIZES.includes(size)) return R('ERR ARG DRAG <1|2|5|10> [회수 1~5 | OFF | DUMP]');
    const a = v[2] ?? '';
    if (a === 'off') {
      if (this.jobs.has('BREAK')) return R('ERR BUSY BREAK');
      this.drag.delete(size);
      return R(`OK DRAG ${size} OFF (SAVE 해야 남음)`);
    }
    if (a === 'dump') {
      if (!this.drag.has(size)) return R(`OK DRAG ${size} DUMP N=0`);
      for (let k = 0; k < 75; k++) this.emit(`DRAGPT ${size} ${(1.1 + k * 0.2).toFixed(2)},${(this.dragAt(1.1 + k * 0.2) - this.dragAt(1)).toFixed(2)}`);
      return R(`OK DRAG ${size} DUMP N=75 TARE=1.00 STOP=10.50/3.46`);
    }
    if (a && !/^[1-5]$/.test(a)) return R('ERR ARG DRAG <크기> [회수 1~5 | OFF | DUMP]');
    this.cmdBreak(tag, v, 'DRAG', a ? Number(a) : 1);
  }

  cmdMove(tag, v, absolute) {
    const R = (t) => this.reply(tag, t);
    const a = v[1];
    if (!AX.includes(a) || !isNum(v[2]) || (v.length > 3 && (!isNum(v[3]) || Number(v[3]) <= 0)))
      return R(absolute ? 'ERR ARG GO <x|z|cl> <mm> [mm/s]' : 'ERR ARG JOG <x|z|cl|rail|rot> <mm|deg> [속도]');
    const val = Number(v[2]), spd = v.length > 3 ? Number(v[3]) : 0;
    const lin = !!LIN[a];
    if (absolute && !lin) return R('ERR ARG GO는 x · z · cl만 (레일은 RAIL, 회전은 ALIGN · JOG)');
    const c = this.cfg;
    const e = this.check(this.canMove, this.needCal(`dir_${a}`), this.needIdle(a), absolute ? this.needHomed(a) : () => null, ...this.axisLocks(a));
    if (e) return R(e);
    const vmax = this.vOf(a);
    const dflt = lin ? c.jog_v : a === 'rail' ? c.rail_home_v : 180;
    let sp = Math.min(spd > 0 ? spd : dflt, vmax);
    const name = absolute ? 'GO' : 'JOG';
    const go = (target) => this.run(`MOVE_${a}`, tag, [a], async (job) => {
      await this.move(job, a, target, sp);
      return `OK ${name} ${a}=${this.ax[a].pos.toFixed(3)}`;
    });
    if (lin && this.homed[a]) {
      const t = absolute ? val : this.ax[a].pos + val;
      if (t < this.axMin(a) - 1e-3 || t > this.axMax(a) + 1e-3)
        return R(`ERR RANGE ${a} ${t.toFixed(3)} (${this.axMin(a).toFixed(2)}~${this.axMax(a).toFixed(2)})`);
      return go(t);
    }
    // 원점 전: 조금씩만, 천천히
    let cap = lin ? 5 : a === 'rail' ? 60 : 720;
    if (lin || (a === 'rail' && !this.homed[a])) sp = Math.min(sp, lin ? c.home_v : c.rail_home_v);
    if (a === 'rail' && this.homed[a]) cap = LAP;
    if (!lin && !this.homed[a] && c.jog_free > 0.5) {
      cap = a === 'rail' ? 1200 : 3600;
      sp = Math.min(spd > 0 ? spd : dflt, vmax);
    }
    if (Math.abs(val) > cap) return R(`ERR RANGE ${a} 한 번에 ${cap}까지${lin ? ' (원점 전)' : ''}`);
    go(this.ax[a].pos + val);
  }

  // ───────────── 연습 · 시험용 손잡이 ─────────────
  /** 앞문 열기 · 닫기 (리드 스위치) */
  door(open) {
    if (open === this.doorOpen) return;
    this.doorOpen = open;
    if (this.cfg.door_ignore > 0.5) return;
    if (open) {
      for (const a of ['x', 'z', 'cl']) if (this.ax[a].moving) this.homed[a] = false;
      this.abortJobs('DOOR');
      this.stopped = true; this.stopWhy = 'DOOR';
    }
    this.emit(`EV DOOR ${open ? 1 : 0}`);
  }
  /** 전원을 껐다 켬: 임시값 · 원점이 사라지고 저장된 값으로 시작 */
  power() { this.abortJobs('STOP'); this.boot(false); this.hello(); }
}
