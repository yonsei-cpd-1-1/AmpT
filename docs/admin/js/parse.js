// Pico (펌웨어 ampt3)가 보내는 줄 읽기. live/pico.py의 parse_status · parse_line · _parse_ev를 옮긴 것이고
// 관리자 웹에 필요한 줄 (READY · LC · HALL · CONFIG · DRAGPT)을 더했다. 줄 형식의 기준은 docs/protocol3.md와 firmware/ampt3/machine.h.

const FLOATS = ['X', 'Z', 'CL', 'RAIL', 'ROT', 'LC', 'F', 'HALLERR'];
const INTS = ['DOOR', 'CELL', 'SV', 'HALL', 'TICK', 'LOOP'];
const TAG = /^#(\d+)\s+/;

function num(s) {
  if (s === undefined || s === '' || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
  return Number(s);
}

/** 'OK STATUS ST=IDLE DOOR=0 …' → 객체. 없는 칸은 null. */
export function parseStatus(body) {
  const kv = {};
  for (const tok of body.split(/\s+/).slice(2)) {
    const i = tok.indexOf('=');
    if (i > 0) kv[tok.slice(0, i)] = tok.slice(i + 1);
  }
  const d = {};
  const st = kv.ST ?? '?';
  const c = st.indexOf(':');
  const head = c < 0 ? st : st.slice(0, c);
  const rest = c < 0 ? '' : st.slice(c + 1);
  d.st = head;                                              // IDLE · BUSY · STOPPED
  d.jobs = head === 'BUSY' ? rest.split('+').filter(Boolean) : [];
  d.why = head === 'STOPPED' ? rest : '';
  const hm = kv.HOMED ?? '-';
  d.homed = hm === '-' ? '' : hm;                           // X · Z · C(클램프) · R(레일)
  for (const k of FLOATS) d[k.toLowerCase()] = num(kv[k]);
  for (const k of INTS) { const v = num(kv[k]); d[k.toLowerCase()] = v === null ? null : Math.trunc(v); }
  d.sw = kv.SW ?? '';
  d.en = kv.EN ?? '';
  const w = kv.WARN ?? '-';
  d.warn = w === '-' ? [] : w.split('+');
  const nc = kv.NOCAL ?? '-';
  d.nocal = nc === '-' ? [] : nc.split(',');
  return d;
}

/** 'EV BREAK POS F=0.8' → { kind: 'BREAK', words: ['POS'], f: 0.8 } */
export function parseEv(s) {
  const toks = s.split(/\s+/).slice(1);
  const d = { kind: toks[0] ?? '?', words: [] };
  for (const t of toks.slice(1)) {
    const i = t.indexOf('=');
    if (i > 0) {
      const v = num(t.slice(i + 1));
      d[t.slice(0, i).toLowerCase()] = v === null ? t.slice(i + 1) : v;
    } else d.words.push(t);
  }
  if (d.kind === 'DOOR' && d.words.length) d.open = d.words[0] === '1';
  return d;
}

/** 'READY ampt3 0.1 WDT SAVED=11 NOCAL=dir_rail,dir_rot STOPPED=DOOR (HELP)' */
export function parseReady(s) {
  const toks = s.split(/\s+/);
  const d = { fw: toks[1] ?? '', version: toks[2] ?? '', wdt: toks.includes('WDT'), saved: null, nocal: [], stopped: '' };
  for (const t of toks.slice(3)) {
    if (t.startsWith('SAVED=')) d.saved = num(t.slice(6));
    else if (t.startsWith('NOCAL=')) d.nocal = t.slice(6) === '-' ? [] : t.slice(6).split(',');
    else if (t.startsWith('STOPPED=')) d.stopped = t.slice(8);
  }
  return d;
}

/** 답 줄의 'KEY=값' 칸들 → { key: 숫자 또는 글자 } (소문자). 예: 'OK RAIL CELL=12 CRADLE=7' → { cell: 12, cradle: 7 } */
export function fields(raw) {
  const d = {};
  for (const t of raw.split(/\s+/)) {
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const v = num(t.slice(i + 1));
    d[t.slice(0, i).toLowerCase()] = v === null ? t.slice(i + 1) : v;
  }
  return d;
}

// CONFIG 한 줄: '   * dir_x          1        (기본 빈칸)  설명' — 맨 앞 별표는 기본과 다름. 값 '빈칸' = 안 정함
const CFG_LINE = /^\s*(\*)?\s*([a-z][a-z0-9_]*)\s+(\S+)\s+\(기본 ([^)]*)\)/;

export function parseConfigLine(s) {
  const m = CFG_LINE.exec(s);
  if (!m) return null;
  return { name: m[2], value: m[3] === '빈칸' ? null : num(m[3]), changed: !!m[1], def: m[4] === '빈칸' ? null : num(m[4]) };
}

/**
 * Pico 한 줄 → { k, tag, raw, flags, … }
 * k = status · ev · force · ready · echo · ok · err · pong · lc · hall · cfg · dragpt · other
 */
export function parseLine(line) {
  let s = line.replace(/[\r\n]+$/, '').trim();
  let tag = null;
  const m = TAG.exec(s);
  if (m) { tag = Number(m[1]); s = s.slice(m[0].length); }
  const toks = s.split(/\s+/);
  const flags = toks.filter((t) => /^![A-Z_]+$/.test(t)).map((t) => t.slice(1));   // 꼬리표 !DOOR_IGNORE !LOCK_IGNORE !JOG_FREE
  if (flags.length) s = toks.filter((t) => !/^![A-Z_]+$/.test(t)).join(' ');
  const out = { tag, raw: s, flags };
  if (s.startsWith('OK STATUS')) Object.assign(out, { k: 'status' }, parseStatus(s));
  else if (s.startsWith('EV ')) Object.assign(out, { k: 'ev' }, parseEv(s));
  else if (s.startsWith('FORCE ')) {
    const v = s.slice(6).split(',').map(num);
    if (v.length >= 3 && v.every((x) => x !== null)) Object.assign(out, { k: 'force', v });
    else out.k = 'other';
  } else if (s.startsWith('READY')) Object.assign(out, { k: 'ready' }, parseReady(s));
  else if (s.startsWith('>')) out.k = 'echo';
  else if (s === 'PONG') out.k = 'pong';
  else if (s.startsWith('OK')) out.k = 'ok';
  else if (s.startsWith('ERR')) out.k = 'err';
  else if (s.startsWith('LC raw=') || s.startsWith('LC 값이')) {
    const f = fields(s);
    Object.assign(out, { k: 'lc', lcRaw: f.raw ?? null, f: typeof f.f === 'number' ? f.f : null,
      d: typeof f.d === 'number' ? f.d : null, rate: f.rate ?? null, sat: s.includes('SATURATED'), none: s.includes('안 옴') });
  } else if (s.startsWith('HALL raw=')) {
    const f = fields(s);
    Object.assign(out, { k: 'hall', hallRaw: f.raw ?? null, dev: f.dev ?? null, base: f.base ?? null, inMagnet: / IN$/.test(s) });
  } else if (s.startsWith('DRAGPT ')) {
    const p = s.split(/\s+/);
    const xy = (p[2] ?? '').split(',').map(num);
    Object.assign(out, { k: 'dragpt', size: num(p[1]), x: xy[0] ?? null, f: xy[1] ?? null });
  } else {
    const c = parseConfigLine(s);
    if (c) Object.assign(out, { k: 'cfg' }, c);
    else out.k = 'other';
  }
  return out;
}
