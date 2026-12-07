// 화면 공용 도구: 요소 만들기 · 숫자 쓰기 · 알림 · 확인 창.

/** h('div', { class: 'a', onclick: fn, 'data-x': 1 }, '글', 요소, [요소…]) */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
export function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs ?? {})) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v);
  for (const kid of kids.flat(3)) if (kid) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

/** 숫자를 자릿수에 맞춰. 빼기 부호는 − (U+2212) */
export function fmt(v, digits = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const t = Number(v).toFixed(digits);
  return (Number(t) === 0 ? t.replace('-', '') : t).replace('-', '−');
}
/** 필요 없는 0을 뗀 숫자: 6.20 → 6.2 */
export const trim = (v, digits = 2) => (v === null || v === undefined ? '—' : String(Number(Number(v).toFixed(digits))).replace('-', '−'));
export const clock = (ms) => new Date(ms).toTimeString().slice(0, 8);

/** 글자만 다를 때 바꾼다 (같은 글을 다시 쓰면 고르던 글자 선택이 풀린다) */
export function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
export function setClass(el, name, on) { if (el.classList.contains(name) !== !!on) el.classList.toggle(name, !!on); }

// ───────────── 알림 ─────────────
const live = new Map();   // key → 요소 (같은 알림은 하나만)

/**
 * toast({ title, hint, raw, kind: 'info'|'err'|'bad', actions: [{ label, run, pri }], ttl, key })
 * 할 일 버튼이 있거나 오류면 닫을 때까지 조금 더 오래 둔다.
 */
export function toast(o) {
  const box = document.getElementById('toasts');
  if (!box) return null;
  const key = o.key ?? `${o.title}|${o.hint ?? ''}`;
  live.get(key)?.remove();
  const close = () => {
    if (!el.isConnected) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 160);
    if (live.get(key) === el) live.delete(key);
    clearTimeout(timer);
  };
  const el = h('div', { class: `toast ${o.kind ?? 'info'}`, role: o.kind === 'info' || !o.kind ? 'status' : 'alert' },
    h('button', { class: 'x', 'aria-label': '닫기', onclick: close }, '×'),
    h('b', {}, o.title),
    o.hint ? h('p', {}, o.hint) : null,
    o.raw ? h('code', {}, o.raw) : null,
    o.actions?.length ? h('div', { class: 'acts' }, o.actions.map((a) => h('button', {
      class: `btn sm ${a.pri === false ? '' : 'pri'}`, onclick: () => { close(); a.run(); },
    }, a.label))) : null);
  box.append(el);
  while (box.children.length > 3) box.firstElementChild.remove();
  live.set(key, el);
  const ttl = o.ttl ?? (o.actions?.length ? 20000 : o.kind && o.kind !== 'info' ? 9000 : 4000);
  const timer = setTimeout(close, ttl);
  return close;
}

// ───────────── 확인 창 ─────────────
/** confirmBox({ title, body, checks: ['…'], ok: '깨기', danger }) → 눌렀으면 true */
export function confirmBox(o) {
  return new Promise((resolve) => {
    const dlg = h('dialog', {},
      h('div', { class: 'in' },
        h('h3', {}, o.title),
        o.body ? h('p', {}, o.body) : null,
        o.checks?.length ? h('ul', {}, o.checks.map((c) => h('li', {}, c))) : null,
        h('div', { class: 'acts' },
          h('button', { class: 'btn ghost', onclick: () => dlg.close('no') }, o.cancel ?? '취소'),
          h('button', { class: `btn ${o.danger ? 'danger' : 'pri'}`, onclick: () => dlg.close('yes') }, o.ok ?? '확인'))));
    dlg.addEventListener('close', () => { dlg.remove(); resolve(dlg.returnValue === 'yes'); });
    document.body.append(dlg);
    dlg.showModal();
    dlg.querySelector('.acts .btn:last-child').focus();
  });
}

/** 파일로 내려받기 */
export function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
