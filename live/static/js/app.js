// AmpT 라이브 화면. 서버가 보낸 사진과 값을 그리기만 한다 (이 화면은 기계로 아무것도 보내지 않는다).
// 키: F 전체 화면 · D 다시 맞출 때 보는 화면 (전체 사진 + 찾는 범위 · 점수) · 1 전체 · 2 영상과 윤곽만 · R 폰 영상 다시 붙이기 · T 폰 영상 180° 돌리기

import { connect } from "./net.js";
import { drawHud } from "./hud.js";
import { drawBars, drawDial } from "./gauges.js";
import { drawMachine, drawRun } from "./machine.js";

const $ = (s) => document.querySelector(s);
const query = new URLSearchParams(location.search);
const now = () => performance.now();

const S = {
  hello: null, look: null, shown: null, pico: null, run: null, stat: null, cam: null, frame: null,
  at: { frame: 0, look: 0, pico: 0, run: 0 },
  link: "off", debug: query.has("debug"), clock: null, lag: null, frames: 0,
};

// ---------- 무대 크기 ----------
// 가로 판 1920 × 1080 (프로젝터)과 세로 판 720 × 1440 (폰) 중 이 창에서 더 크게 보이는 쪽을 쓴다.
function fit() {
  const kL = Math.min(innerWidth / 1920, innerHeight / 1080), kP = Math.min(innerWidth / 720, innerHeight / 1440);
  const portrait = kP > kL;
  document.body.classList.toggle("portrait", portrait);
  document.documentElement.style.setProperty("--k", portrait ? kP : kL);
}
addEventListener("resize", fit);
fit();

// ---------- 영상 ----------
const cv = $("#video"), ctx = cv.getContext("2d");
let pending = null, decoding = false;

async function pump() {
  decoding = true;
  while (pending) {
    const { meta, blob } = pending;
    pending = null;
    try {
      const bmp = await createImageBitmap(blob);
      if (cv.width !== meta.w || cv.height !== meta.h) { cv.width = meta.w; cv.height = meta.h; }
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const moved = !S.frame || S.frame.x0 !== meta.x0 || S.frame.y0 !== meta.y0 || S.frame.scale !== meta.scale
        || S.frame.w !== meta.w;
      S.frame = meta;
      S.at.frame = now();
      S.frames += 1;
      if (S.clock != null) S.lag = now() / 1000 + S.clock - meta.ts;
      if (moved) hud();
    } catch (e) { /* 깨진 사진 한 장은 건너뛴다 */ }
  }
  decoding = false;
}

function onFrame(meta, blob) {
  pending = { meta, blob };          // 풀고 있는 동안 온 사진은 최신 한 장만 남긴다
  if (!decoding) pump();
}

// ---------- 값 ----------
const mix = (a, b, k) => (a == null || b == null ? b : a + (b - a) * k);

// 확정된 판정만 큰 글자에 쓴다. 같은 판정이 이어지는 동안은 숫자를 부드럽게 따라가게 한다 (끝자리 떨림 방지).
function settle(m) {
  const sig = `${m.state}|${m.size}|${m.dot}`, prev = S.shown;
  const v = { ...m, sig };
  if (prev && prev.sig === sig) {
    for (const k of ["diameter_mm", "height_mm", "neck_mm"]) v[k] = mix(prev[k], m[k], 0.4);
    if (m.dot_deg != null && prev.dot_deg != null && Math.abs(m.dot_deg - prev.dot_deg) < 6) {
      v.dot_deg = mix(prev.dot_deg, m.dot_deg, 0.4);
    }
  }
  S.shown = v;
}

function onJson(m) {
  switch (m.t) {
    case "hello":
      S.hello = m;
      S.clock = m.now - now() / 1000;
      mode();
      vision();
      run();
      break;
    case "look":
      S.look = m;
      S.at.look = now();
      if (m.stable) { settle(m); vision(); }
      hud();
      break;
    case "pico": S.pico = m; S.at.pico = now(); machine(); break;
    case "run": S.run = m; S.at.run = now(); run(); break;
    case "seq": S.seq = m; machine(); break;
    case "cam2": cam2(m); break;
    case "stat": S.stat = m; break;
    case "cam": S.cam = m; break;
    case "pong": {
      const rt = now() / 1000 - m.c;
      S.clock = m.now + rt / 2 - now() / 1000;
      break;
    }
    default: break;
  }
}

// ---------- 그리기 ----------
function hud() {
  drawHud($("#hud"), S.look, S.frame, S.hello, { debug: S.debug });
}

const fx = (v, n = 1) => (v == null ? "—" : v.toFixed(n));

function put(sel, v, n = 1) {       // 값이 없으면 흐린 줄표
  const el = $(sel);
  el.textContent = fx(v, n);
  el.classList.toggle("none", v == null);
}

function vision() {
  const h = S.hello, okDeg = h ? h.align_ok : 10;
  const stale = now() - S.at.look > 1500;
  const v = stale ? null : S.shown;

  // 판정 한 줄
  let size = "", state = "—", line = "", cls = "none wait";
  if (!v) line = S.at.look && stale ? "판정이 들어오지 않습니다." : "";
  else if (v.state === "empty") { state = "빈 칸"; line = "앰플이 없습니다."; cls = "none"; }
  else if (v.state === "unknown") { state = "확인 중"; line = "앰플을 알아보지 못했습니다."; }
  else {
    size = `<b>${v.size.replace("ml", "")}</b><small>mL</small>`;
    if (v.state === "opened") { state = "열린 앰플"; line = "이미 열려 있어 건너뜁니다."; cls = "warn"; }
    else {
      state = "새 앰플";
      cls = "";
      const d = v.dot_deg;
      if (v.dot === "front" && Math.abs(d) <= okDeg) line = "점이 정면에 있습니다. 정렬됐습니다.";
      else if (v.dot === "front") {
        line = `점이 ${d > 0 ? "오른쪽" : "왼쪽"}으로 <b>${fx(Math.abs(d))}°</b> 돌아가 있습니다. `
          + `${d > 0 ? "시계" : "반시계"} 방향으로 돌리면 정면입니다.`;
      } else if (v.dot === "back") line = "점이 뒤쪽에 있습니다. 반 바퀴 돌린 뒤 다시 봅니다.";
      else line = "점이 보이지 않습니다. 반 바퀴 돌린 뒤 다시 봅니다.";
    }
  }
  $("#verdict").className = `vision ${cls}`;
  $("#v-size").innerHTML = size;
  $("#v-state").textContent = state;
  $("#v-line").innerHTML = line;

  // 크기 판정 근거
  const amp = v && (v.state === "new" || v.state === "opened") ? v : null;
  put("#ev-dia .ev-val b", amp ? amp.diameter_mm : null);
  put("#ev-h .ev-val b", amp ? amp.height_mm : null);
  put("#ev-neck .ev-val b", amp && amp.state === "new" ? amp.neck_mm : null);
  if (h) {
    const dia = amp ? amp.diameter_mm : null, names = Object.keys(h.sizes), groups = new Map();
    for (const n of names) {
      const key = h.sizes[n][0].join("~");
      if (!groups.has(key)) groups.set(key, { a: h.sizes[n][0][0], b: h.sizes[n][0][1], names: [] });
      groups.get(key).names.push(n);
    }
    const inG = (g) => dia != null && dia >= g.a && dia < g.b;
    drawBars($("#ev-dia .ev-bar"), 8, 20, [...groups.values()].map((g) => ({
      a: g.a, b: g.b, on: inG(g), label: g.names.map((n) => n.replace("ml", "")).join(", ") + " mL",
    })), dia);
    const cand = new Set([...groups.values()].filter(inG).flatMap((g) => g.names));
    drawBars($("#ev-h .ev-bar"), 44, 84, names.map((n) => ({
      a: h.sizes[n][1] - h.height_tol, b: h.sizes[n][1] + h.height_tol, label: n.replace("ml", " mL"),
      on: !!amp && amp.state === "new" && amp.size === n, cand: cand.has(n),
    })), amp ? amp.height_mm : null);
  }

  // 점 각도
  drawDial($("#dial"), v, okDeg);
  const deg = $("#a-deg b"), al = $("#a-line");
  deg.className = "";
  al.className = "";
  if (!v || v.state !== "new") { deg.textContent = "—"; deg.className = "none"; al.textContent = ""; }
  else if (v.dot === "front") {
    const d = v.dot_deg, ok = Math.abs(d) <= okDeg;
    deg.textContent = `${d > 0.05 ? "+" : d < -0.05 ? "−" : ""}${fx(Math.abs(d))}°`;
    al.textContent = ok ? `허용 범위 ±${okDeg}° 안` : `${d > 0 ? "시계" : "반시계"} 방향으로 ${fx(Math.abs(d))}°`;
    al.className = ok ? "ok" : "warn";
  } else {
    deg.textContent = v.dot === "back" ? "뒤쪽" : "점 없음";
    deg.className = "word";
    al.textContent = "반 바퀴 돌린 뒤 다시 확인";
    al.className = "warn";
  }
}

function machine() {
  const fresh = now() - S.at.pico < 2600;
  drawMachine($("#machine"), S.pico, fresh, S.seq);
}

function run() {
  drawRun($("#run"), S.run, S.hello ? S.hello.cradles : 6, now() - S.at.run);
}

// 두 번째 영상 (폰 카메라). 서버가 보기 링크를 주면 칸을 띄우고 배치를 바꾼다. 없으면 원래 배치.
function cam2(m) {
  const on = !!(m && m.view), sec = $("#cam2"), fr = sec.querySelector("iframe");
  document.body.classList.toggle("two", on);
  S.flipBase = !!(m && m.flip);
  flip2();
  sec.hidden = !on;
  if (on && fr.dataset.view !== m.view) { fr.dataset.view = m.view; fr.src = m.view; }
  if (!on && fr.dataset.view) { delete fr.dataset.view; fr.removeAttribute("src"); }
}

// 폰 영상 방향: 서버가 정한 기본 (폰을 드는 방향)을 T 키로 뒤집을 수 있다 (이 브라우저에 기억)
function flip2() {
  let t = false;
  try { t = !!localStorage.getItem("ampt.flip2"); } catch (err) { /* 무시 */ }
  document.body.classList.toggle("flip2", !!S.flipBase !== t);
}

function mode() {
  const el = $("#mode"), m = S.hello ? S.hello.mode : "live";
  el.hidden = m === "live";
  el.textContent = m === "sim" ? "시뮬레이션" : m === "tape" ? "녹화" : "";
}

function setLink(id, cls, txt) {
  const li = $(id);
  li.className = cls;
  li.querySelector("b").textContent = txt;
}

function links() {
  const t = now(), st = S.stat || {};
  const camOk = t - S.at.frame < 1500;
  setLink("#l-cam", camOk ? "ok" : "bad", camOk ? `초당 ${fx(st.fps, 0)}장` : "끊김");
  $("#cam-off").hidden = camOk || !S.at.frame && t < 4000;
  const lookOk = t - S.at.look < 1500;
  setLink("#l-look", lookOk ? "ok" : "bad", lookOk ? `${fx(st.look_ms, 0)} ms` : "멈춤");
  const p = S.pico, picoOk = p && p.link === "ok" && t - S.at.pico < 2600;
  if (picoOk) setLink("#l-pico", "ok", "연결됨");
  else if (!p || p.link === "none" || p.link === "off") setLink("#l-pico", "", "읽지 않음");
  else setLink("#l-pico", "warn", "응답 없음");
  $("#net-off").hidden = S.link !== "off" || t < 3000;
}

function debugText() {
  const el = $("#debug");
  el.hidden = !S.debug;
  if (!S.debug) return;
  const l = S.look || {}, st = S.stat || {}, c = S.cam || {}, f = S.frame || {};
  el.textContent = [
    `연결 ${S.link} · 등급 ${tier()} · 사진 ${f.w}×${f.h} (x0 ${f.x0}, y0 ${f.y0}, 배율 ${fx(f.scale, 3)}) · 지연 ${S.lag == null ? "—" : (S.lag * 1000).toFixed(0)} ms`,
    `서버: 초당 ${st.fps}장 · 판정 ${st.look_hz} Hz ${st.look_ms} ms · JPEG ${st.jpeg_kb} KB · 보는 화면 ${st.clients} · ${st.temp ?? "—"} ℃`,
    `카메라: 노출 ${c.exp_us ?? "—"} µs · 게인 ${c.gain ?? "—"} · 색 게인 ${c.cg ?? "—"} · 초점 ${c.lens ?? "—"} · ${c.fixed ? "고정" : "자동"}`,
    `판정: ${l.state} ${l.size ?? ""} 지름 ${l.diameter_mm} 끝 ${l.height_mm} 목 ${l.neck_mm} 점 ${l.dot} ${l.dot_deg ?? ""} → ALIGN ${l.align_deg ?? ""}`,
    `       확정 ${l.stable} 움직임 ${l.moving} · ${l.why ?? ""}`,
    `배경 (B,G,R) ${l.bg} · 맞춤 배율 ${l.gains} · 날아감 ${l.clipped} · ${l.ppm} px/mm · 축 x ${l.axis_x}`,
  ].join("\n");
}

// ---------- 연결 ----------
function tier() {
  if (S.debug) return "full";
  if (query.get("q")) return query.get("q");
  const h = location.hostname;
  const near = h === "localhost" || h.endsWith(".local") || /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h);
  return near ? "hi" : "mid";      // 공개 주소로 볼 때는 가벼운 영상 (핫스팟 데이터)
}

const net = connect({ tier, onJson, onFrame, onLink: (s) => { S.link = s; } });

setInterval(() => {
  links();
  machine();
  run();
  if (now() - S.at.look > 1500) vision();
  debugText();
}, 250);
setInterval(() => net.ping(now() / 1000), 2000);

addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "f") {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen();
  } else if (k === "d") {
    S.debug = !S.debug;
    net.reopen();
    hud();
  } else if (k === "t") {            // 폰 영상이 거꾸로면 180° 돌린다 (이 브라우저에 기억)
    try { localStorage.setItem("ampt.flip2", localStorage.getItem("ampt.flip2") ? "" : "1"); } catch (err) { /* 무시 */ }
    flip2();
  } else if (k === "r") {            // 폰 영상이 멈춰 있으면 다시 붙인다
    const fr = $("#cam2 iframe");
    if (fr.dataset.view) fr.src = fr.dataset.view;
  } else if (k === "1" || k === "2") {
    document.body.classList.toggle("lv2", k === "2");
  }
});
