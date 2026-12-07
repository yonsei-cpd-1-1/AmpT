// 시험 결과 요약 — 시험을 끝낼 때 한 줄씩 남기고, 시험 목록 · 기록 화면에서 [복사]로 가져간다 (이 브라우저에만 남는다).

const KEY = 'ampt.results';

function read() { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } }

export function setResult(id, title, text) {
  const all = read();
  all[id] = { at: Date.now(), title, text };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* 저장소를 못 쓰는 환경 */ }
}
export function getResult(id) { return read()[id] ?? null; }
export function listResults() { return Object.entries(read()).map(([id, r]) => ({ id, ...r })).sort((a, b) => a.at - b.at); }

const stamp = (ms) => { const d = new Date(ms); const two = (n) => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`; };
export { stamp };

/** 단톡 · 메모에 붙일 글 */
export function resultsText() {
  const list = listResults();
  if (!list.length) return '';
  return ['AmpT 시험 결과 (관리자 웹)', ...list.map((r) => `- ${r.text} (${stamp(r.at)})`)].join('\n');
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 권한이 없으면 옛 방식으로 */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}
