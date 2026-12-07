// 기계 상태 (Pico STATUS)와 진행 (처리 개수 · 시간). 연결이 없으면 지어내지 않고 "—".

const AX = { x: { max: 16, home: "X" }, cl: { max: 10.4, home: "C" }, z: { max: 35, home: "Z" }, rot: {} };
const WHY = { DOOR: "문이 열려 멈춤", HALL: "레일 위치가 어긋나 멈춤", STOP: "정지 명령으로 멈춤" };

export function drawMachine(root, pico, fresh, seq) {
  const live = !!pico && pico.link === "ok" && fresh;
  root.classList.toggle("off", !live);
  const jobs = live ? pico.jobs : [];
  for (const li of root.querySelectorAll("#steps li")) li.classList.toggle("on", jobs.includes(li.dataset.job));

  const st = root.querySelector("#m-state");
  let txt = "", warn = false;
  if (!pico || pico.link === "none") txt = "기계 값은 연결하지 않았습니다";
  else if (pico.link === "off") txt = "기계 값 읽기가 꺼져 있습니다";
  else if (pico.link === "wait" || !fresh) { txt = "기계가 답하지 않습니다"; warn = true; }
  else if (pico.st === "STOPPED") { txt = WHY[pico.why] || `멈춤 (${pico.why})`; warn = true; }
  else if (pico.st === "BUSY") txt = jobs.includes("HOME") ? "원점 잡는 중" : jobs.includes("STOPPING") ? "멈추는 중" : "움직이는 중";
  else txt = pico.door && !(pico.warn || []).includes("DOOR_IGNORE") ? "대기 (문 열림)" : "대기";
  // 순서 프로그램이 돌면 그 한 줄을 띄운다 (원점 전 · 준비 · 연속 … · 멈춤)
  if (live && seq && seq.text && seq.state !== "off" && !(pico.st === "STOPPED" && seq.state === "run")) {
    txt = seq.text;
    warn = seq.state === "pause" || seq.state === "error";
  }
  st.textContent = txt;
  st.classList.toggle("warn", warn);

  for (const row of root.querySelectorAll("#axes > div")) {
    const k = row.dataset.ax, a = AX[k], b = row.querySelector(".num b"), fill = row.querySelector(".bar i");
    let v = live ? pico[k] : null;
    if (v != null && a.home && !(pico.homed || "").includes(a.home)) v = null;      // 원점 전이면 값이 뜻이 없다
    b.classList.toggle("none", v == null);
    if (v == null) { b.textContent = "—"; if (fill) fill.style.width = "0"; continue; }
    if (k === "rot") { b.textContent = (((v % 360) + 360) % 360).toFixed(0); continue; }
    b.textContent = v.toFixed(1);
    if (fill) fill.style.width = `${Math.max(0, Math.min(1, v / a.max)) * 100}%`;
  }
}

let lastN = -1, popAt = 0;

export function drawRun(root, run, total, sinceMs) {
  const n = run ? run.n : null, fail = run ? run.fail : 0;
  const cnt = root.querySelector("#r-count b");
  cnt.textContent = n == null ? "—" : String(n);
  cnt.classList.toggle("none", n == null);
  root.querySelector("#r-count span").textContent = `/ ${total}`;

  const ol = root.querySelector("#r-slots");
  if (ol.children.length !== total) ol.innerHTML = "<li></li>".repeat(total);
  // 처리한 순서대로 채운다 (성공 · 실패가 섞인 순서는 laps 길이로만 알 수 있어 실패는 뒤에 둔다)
  if (n != null && n > lastN && lastN >= 0) popAt = performance.now();
  if (n != null) lastN = n;
  const popping = performance.now() - popAt < 600;
  [...ol.children].forEach((li, i) => {
    let cls = n != null && i < n ? "done" : n != null && i < n + fail ? "fail" : "";
    if (popping && i === n - 1) cls += " pop";
    if (li.className !== cls) li.className = cls;
  });

  let el = run ? run.elapsed : null;
  if (el != null && run.running) el += sinceMs / 1000;
  const lap = run ? run.lap_avg : null, tb = root.querySelector("#r-total b"), lb = root.querySelector("#r-lap b");
  tb.textContent = el == null ? "—" : el.toFixed(1);
  tb.classList.toggle("none", el == null);
  lb.textContent = lap == null ? "—" : lap.toFixed(1);
  lb.classList.toggle("none", lap == null);
}
