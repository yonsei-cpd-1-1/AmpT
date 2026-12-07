// 화면들이 같이 쓰는 것: Pico 하나, 지금 설정값, 기록, 그리고 화면에서 명령을 보내는 길 (run).

import { Pico } from './pico.js';
import { WebSerialTransport, FakeTransport, serialSupported } from './transport.js';
import { explain, AXIS_NAME } from './errors.js';
import { toast, confirmBox } from './ui.js';
import { CONFIG } from './config.gen.js';

export const pico = new Pico();

export const S = {
  cfg: {},                 // 이름 → 값 (null = 빈칸). CONFIG로 읽고 SET 답으로 고친다
  cfgChanged: new Set(),   // 기본값과 다른 이름 (CONFIG의 별표)
  cfgOk: false,
  saved: {},               // 기계에 저장된 값으로 보는 기준 (연결했을 때 읽은 값 → SAVE할 때마다 새로)
  savedOk: false,
  savedDoubt: false,       // 연결 전에 바꾸고 저장하지 않은 값이 있어 보임 (READY의 SAVED 수와 다름)
  log: [],                 // 주고받은 모든 줄 { at, dir, text, quiet }
  recent: [],              // 조작 화면 아래에 보이는 최근 명령 { at, cmd, raw, ok }
  lastForce: [],           // 마지막으로 민 동안의 FORCE 줄 [ms, N, mm, (로드셀 N)]
  lastForceCmd: '',
  wanted: false,           // 사용자가 연결을 원한 상태 (끊기면 다시 붙으려고)
};

// ───────────── 화면끼리 알리기 ─────────────
const subs = new Map();
export function on(ev, fn) {
  if (!subs.has(ev)) subs.set(ev, new Set());
  subs.get(ev).add(fn);
  return () => subs.get(ev).delete(fn);
}
export function emit(ev, data) {
  for (const fn of subs.get(ev) ?? []) {
    try { fn(data); } catch (e) { console.error(`[app] ${ev}`, e); }
  }
}

export function go(route) { location.hash = `#/${route}`; }

// ───────────── 기록 ─────────────
const LOG_CAP = 8000;
pico.on('log', (e) => {
  S.log.push(e);
  if (S.log.length > LOG_CAP) S.log.splice(0, S.log.length - LOG_CAP);
  emit('log', e);
});
function note(cmd, raw, ok) {
  S.recent.push({ at: Date.now(), cmd, raw, ok });
  if (S.recent.length > 40) S.recent.shift();
  emit('recent');
}
pico.on('ev', (p) => note('', p.raw, !/STOP|NOBREAK|LIMIT|XSTUCK|LOADCELL|EARLY/.test(p.raw)));
pico.on('force', (p) => { S.lastForce.push(p.v); });
pico.on('ready', (p) => {
  if (pico.link === 'on' && p.wdt) toast({ kind: 'bad', title: 'Pico가 스스로 다시 켜졌습니다', hint: '원점이 지워졌습니다. 원점부터 다시 찾습니다.', ttl: 15000 });
});

// ───────────── 명령 보내기 ─────────────
const SET_REPLY = /^OK SET (\w+) = (\S+)/;

/**
 * 화면에서 누른 명령. 답이 ERR면 "먼저 무엇을 하세요" 알림을 띄운다 (opt.silent면 안 띄움).
 * 돌려주는 것은 pico.send와 같다.
 */
export async function run(cmd, opt = {}) {
  if (/^(break|probe|drag \d+( \d+)?$)/i.test(cmd)) { S.lastForce = []; S.lastForceCmd = cmd; emit('force-reset'); }
  const r = await pico.send(cmd, opt);
  if (!opt.quiet) note(r.cmd, r.raw, r.ok);
  const m = r.ok && SET_REPLY.exec(r.raw);
  if (m) {
    S.cfg[m[1]] = m[2] === '빈칸' ? null : Number(m[2]);
    emit('cfg', { name: m[1] });
  }
  if (r.ok && /^defaults/i.test(cmd)) refreshConfig();
  if (!r.ok && !opt.silent) showError(r);
  return r;
}

export function showError(r) {
  if (r.code === 'STOP') return;                         // 정지를 눌러 끊긴 것은 알림이 필요 없다
  const x = explain(r, { cfg: S.cfg, status: pico.status });
  const actions = [];
  if (x.fix?.cmd) actions.push({ label: x.fix.label, run: () => confirmHome(x.fix.cmd).then((ok) => ok && run(x.fix.cmd)) });
  else if (x.fix?.go) actions.push({ label: x.fix.label, run: () => go(x.fix.go), pri: false });
  toast({ kind: r.lost || r.timeout ? 'bad' : 'err', title: x.title, hint: x.hint, raw: r.lost || r.timeout ? '' : `${r.cmd} → ${r.raw}`, actions, key: `err:${r.code}:${x.title}` });
}

/** 높이 원점 · 전체 원점은 깨는 자리를 비웠는지 묻고 보낸다 */
export async function confirmHome(cmd) {
  const c = cmd.trim().toLowerCase();
  if (c === 'home z') return confirmBox({ title: '높이 원점을 찾을까요?', body: '받침이 맨 아래까지 내려갑니다.', checks: ['깨는 자리 (k0)에 앰플이 없음', '받침 아래에 손 · 공구가 없음'], ok: '원점 찾기' });
  if (c === 'home') return confirmBox({ title: '전체 원점을 찾을까요?', body: '푸셔 → 클램프 → 높이 → 서보 → 레일 순서로 약 20초 움직입니다.', checks: ['깨는 자리 (k0)에 앰플이 없음', '레일 주변에 손 · 공구가 없음', '12 V 플러그 옆에 한 사람'], ok: '전체 원점 찾기' });
  if (c === 'home rail') return confirmBox({ title: '레일 원점을 찾을까요?', body: '자석이 달린 요람이 홀 센서에 올 때까지 레일이 돕니다 (길면 한 바퀴 반).', checks: ['레일 주변에 손 · 공구가 없음', '푸셔는 뒤, 클램프는 열림'], ok: '원점 찾기' });
  return true;
}

export async function refreshConfig() {
  const r = await pico.readConfig();
  if (r.ok) {
    S.cfg = r.values;
    S.cfgChanged = r.changed;
    S.cfgOk = true;
    if (!S.savedOk) {
      S.saved = { ...r.values };
      S.savedOk = true;
      const kept = CONFIG.filter((c) => c.keep && r.changed.has(c.name)).length;
      S.savedDoubt = pico.ready?.saved != null && pico.ready.saved !== kept;
    }
    emit('cfg', {});
  }
  return r;
}

/** 저장된 기준과 다른 값들 (저장되는 값만) → [{ name, was, now }] */
export function unsaved() {
  if (!S.savedOk) return [];
  return CONFIG.filter((c) => c.keep && (S.cfg[c.name] ?? null) !== (S.saved[c.name] ?? null))
    .map((c) => ({ name: c.name, was: S.saved[c.name] ?? null, now: S.cfg[c.name] ?? null }));
}
/** SAVE가 끝난 뒤: 지금 값이 새 기준 */
export function markSaved(count) {
  S.saved = { ...S.cfg };
  S.savedDoubt = false;
  if (pico.ready && Number.isFinite(count)) pico.ready.saved = count;
  emit('cfg', {});
}
pico.on('link', ({ link }) => { if (link === 'off') { S.savedOk = false; S.cfgOk = false; } });

// ───────────── 연결 ─────────────
async function finish(t) {
  const r = await pico.connect(t);
  if (r.ok) {
    S.wanted = true;
    await refreshConfig();
    emit('connected');
    return r;
  }
  S.wanted = false;
  if (r.reason === 'open') {
    toast({ kind: 'bad', title: '포트를 열지 못했습니다', hint: '다른 프로그램이 쓰고 있습니다. 터미널 창 (pico term), 다른 탭의 관리자 웹을 닫고 다시 누릅니다.', ttl: 15000, key: 'open' });
  } else if (r.reason === 'firmware') {
    toast({ kind: 'bad', title: '3차 본 펌웨어 (ampt3)가 아닙니다', hint: `Pico가 "${r.fw || '다른 펌웨어'}"로 답했습니다. 펌웨어 화면에서 ampt3를 굽습니다.`, ttl: 15000, key: 'fw' });
  } else {
    toast({ kind: 'bad', title: 'Pico가 답하지 않습니다', hint: 'USB를 뽑고 → 12 V를 껐다 켜고 → USB를 꽂은 뒤 다시 연결합니다.', ttl: 15000, key: 'silent' });
  }
  return r;
}

/** [Pico 연결] — 누른 순간에만 부를 수 있다 */
export async function connectSerial() {
  if (!serialSupported()) return { ok: false, reason: 'unsupported' };
  let t;
  try { t = await WebSerialTransport.pick(); } catch (e) {
    toast({ kind: 'bad', title: '포트 창을 열지 못했습니다', hint: String(e?.message ?? e) });
    return { ok: false, reason: 'open' };
  }
  if (!t) return { ok: false, reason: 'cancel' };
  return finish(t);
}
/** 전에 허락한 Pico가 꽂혀 있으면 묻지 않고 붙는다 */
export async function reconnectSerial() {
  if (!serialSupported() || pico.transport) return { ok: false };
  const t = await WebSerialTransport.remembered();
  return t ? finish(t) : { ok: false };
}
export function connectSim(opt = {}) { return finish(new FakeTransport(opt)); }
export async function disconnect() {
  S.wanted = false;
  try { localStorage.removeItem('ampt.auto'); } catch { /* 저장소를 못 쓰는 환경 */ }
  await pico.disconnect();
}

/** 책상 시험 모드 = 앞문을 안 봄 (저장되지 않아 켤 때마다 다시). 문 때문에 서 있었으면 Pico가 스스로 푼다 */
export async function setDeskMode(on) {
  const r = await run(`SET door_ignore ${on ? 1 : 0}`);
  if (r.ok && on && pico.status?.st === 'STOPPED') await run('RESUME');
  return r;
}

export async function resume() {
  const r = await run('RESUME');
  if (!r.ok) return r;
  const nh = String(r.f.nothomed ?? '-');
  if (nh !== '-') {
    const axes = nh.split(',');
    toast({ title: '다시 시작했습니다', hint: `원점을 아직 안 찾은 축: ${axes.map((a) => AXIS_NAME[a] ?? a).join(', ')}`, key: 'resume',
      actions: axes.map((a) => ({ label: `${AXIS_NAME[a] ?? a} 원점`, pri: false, run: () => confirmHome(`HOME ${a}`).then((ok) => ok && run(`HOME ${a}`)) })) });
  }
  return r;
}
