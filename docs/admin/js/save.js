// 기계에 저장 (SAVE): 비교 목록 확인 → 저장 전 값 백업 (파일 + 브라우저) → SAVE → 다시 읽어 확인.
// 설정값 화면과 시험 안내의 '저장' 단계가 같이 쓴다.

import { confirmBox, toast, download, trim } from './ui.js';
import { pico, S, run, refreshConfig, unsaved, markSaved } from './state.js';
import { CONFIG } from './config.gen.js';
import { easy } from './config-names.js';

export const showVal = (v) => (v === null || v === undefined ? '빈칸' : trim(v, 4));
export const plain = (v) => String(Number(Number(v).toPrecision(7)));          // 명령에 넣는 글 (− 대신 -)

/** 저장 비교 창에서 한 번 더 알릴 것 */
export function warnFor(name, now) {
  if (name === 'f_max' && now !== null && now < 40) return '힘 한계가 40 N보다 낮습니다 — 시험하려고 낮춘 값이면 저장하지 않습니다';
  if (name.startsWith('dir_')) return '방향을 바꾸면 그 축의 원점이 지워집니다';
  if (name === 'lc_cpn') return '힘 센서 보정값입니다 — 부호가 바뀌면 힘이 거꾸로 읽힙니다';
  if (now === null) return '비우면 이 값을 쓰는 동작이 막힙니다';
  return '';
}

/** 지금 CONFIG를 파일 + 브라우저 저장소에 남긴다. 돌려주는 것: 성공 여부 */
export async function backup(why, diffs = []) {
  const r = await pico.readConfig();
  if (!r.ok) { toast({ kind: 'bad', title: '값을 읽지 못해 백업을 못 했습니다', hint: '연결을 확인하고 다시 누릅니다.' }); return false; }
  const at = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}_${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
  const head = [`# AmpT 설정값 백업 — ${why} (${at.toLocaleString('ko-KR')})`, `# 펌웨어 ${pico.ready ? `${pico.ready.fw} ${pico.ready.version}` : 'ampt3'}${pico.sim ? ' · 연습 모드' : ''}`];
  if (diffs.length) {
    head.push('# 이번에 저장하며 바뀌는 값 (저장 전 → 저장 후):');
    for (const d of diffs) head.push(`#   ${d.name}: ${d.was === null ? '빈칸' : plain(d.was)} → ${d.now === null ? '빈칸' : plain(d.now)}`);
    head.push('# 저장 전으로 되돌리려면:');
    for (const d of diffs) head.push(`#   SET ${d.name} ${d.was === null ? '?' : plain(d.was)}`);
  }
  head.push('# 아래는 백업한 순간의 CONFIG 출력 (* = 기본값과 다름)');
  download(`ampt_config_${stamp}.txt`, `${head.join('\n')}\n${r.raw.join('\n')}\n`);
  try {
    const list = JSON.parse(localStorage.getItem('ampt.backups') || '[]');
    list.push({ at: at.getTime(), why, values: r.values, before: Object.fromEntries(diffs.map((d) => [d.name, d.was])) });
    localStorage.setItem('ampt.backups', JSON.stringify(list.slice(-20)));
  } catch { /* 저장소가 가득 찼거나 막힘 — 파일은 받았다 */ }
  return true;
}

/**
 * 바뀐 값을 기계에 저장. 돌려주는 것: 'saved' · 'none'(바뀐 값 없음) · 'cancel' · 'fail'
 * force = 바뀐 값이 없어 보여도 지금 값 그대로 저장 (끌림 표 · 연결 전에 바꾼 값)
 */
export async function saveToMachine({ force = false, why = '저장 전' } = {}) {
  if (pico.link !== 'on') return 'fail';
  await refreshConfig();               // 다른 길 (터미널 · 다른 화면)로 바뀐 값까지 지금 기계 값으로 비교한다
  const diffs = unsaved();
  if (!diffs.length && !force) return 'none';
  const lines = diffs.slice(0, 14).map((d) => { const w = warnFor(d.name, d.now); return `${easy(d.name)}: ${showVal(d.was)} → ${showVal(d.now)}${w ? ` — ${w}` : ''}`; });
  if (diffs.length > 14) lines.push(`… 그 밖에 ${diffs.length - 14}개`);
  const ok = await confirmBox(diffs.length
    ? { title: `${diffs.length}개 값을 기계에 저장할까요?`, body: '저장하면 전원을 껐다 켜도 이 값으로 시작합니다. 저장하기 전 값은 파일로 자동 백업됩니다.', checks: lines, ok: `${diffs.length}개 저장` }
    : { title: '지금 값을 기계에 저장할까요?', body: '바뀐 설정값은 없지만, 끌림 표나 연결 전에 바꾼 값까지 지금 상태 그대로 저장합니다. 저장 전에 지금 값을 파일로 백업합니다.', ok: '저장' });
  if (!ok) return 'cancel';
  const want = { ...S.cfg };
  if (!(await backup(why, diffs))) return 'fail';
  const r = await run('SAVE');
  if (!r.ok) return 'fail';
  const back = await refreshConfig();
  const off = back.ok ? CONFIG.filter((c) => c.keep && (back.values[c.name] ?? null) !== (want[c.name] ?? null)).map((c) => c.name) : ['(다시 읽기 실패)'];
  if (off.length) { toast({ kind: 'bad', title: '저장 뒤 다시 읽은 값이 다릅니다', hint: off.join(', '), ttl: 20000 }); return 'fail'; }
  markSaved(Number(/^OK SAVE (\d+)/.exec(r.raw)?.[1]));
  toast({ title: diffs.length ? `${diffs.length}개 값을 기계에 저장했습니다` : '지금 값을 기계에 저장했습니다', hint: '저장 전 값은 내려받은 백업 파일에 있습니다.' });
  return 'saved';
}
