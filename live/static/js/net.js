// 서버와의 연결. 웹소켓 하나로 사진(바이너리)과 값(JSON)을 받는다.
// 웹소켓이 안 통하는 망에서는 /api/state + /frame.jpg를 받아 오는 방식으로 저절로 내려간다.

const HEAD = 24;   // u32 seq · f64 t_ms · u16 w · u16 h · i16 x0 · i16 y0 · f32 scale  (live/wire.py)

export function connect({ tier, onJson, onFrame, onLink }) {
  let ws = null, fails = 0, pollTimer = null, pollSeq = -1, closedByUs = false;
  const httpOnly = new URLSearchParams(location.search).has("poll");

  function open() {
    closedByUs = false;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const sock = new WebSocket(`${proto}://${location.host}/ws?q=${tier()}`);
    ws = sock;
    sock.binaryType = "arraybuffer";
    const giveUp = setTimeout(() => { if (sock.readyState !== 1) sock.close(); }, 4000);
    sock.onopen = () => { clearTimeout(giveUp); fails = 0; stopPoll(); onLink("ws"); };
    sock.onmessage = (e) => {
      if (typeof e.data === "string") { onJson(JSON.parse(e.data)); return; }
      const v = new DataView(e.data);
      const meta = { seq: v.getUint32(0, true), ts: v.getFloat64(4, true) / 1000, w: v.getUint16(12, true),
        h: v.getUint16(14, true), x0: v.getInt16(16, true), y0: v.getInt16(18, true), scale: v.getFloat32(20, true) };
      onFrame(meta, new Blob([new Uint8Array(e.data, HEAD)], { type: "image/jpeg" }));
    };
    sock.onclose = () => {
      clearTimeout(giveUp);
      if (ws !== sock) return;
      if (closedByUs) { open(); return; }
      fails += 1;
      if (fails >= 2) startPoll(); else onLink("off");
      setTimeout(open, Math.min(4000, 600 * fails));
    };
  }

  function startPoll() {
    if (pollTimer) return;
    let busy = false;
    pollTimer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const st = await (await fetch("/api/state", { cache: "no-store" })).json();
        onLink("http");
        for (const k of ["hello", "look", "pico", "run", "cam", "stat", "cam2"]) if (st[k]) onJson(st[k]);
        if (st.frame && st.frame.seq !== pollSeq) {
          const r = await fetch("/frame.jpg", { cache: "no-store" });
          if (r.ok) {
            const meta = JSON.parse(r.headers.get("X-Frame"));
            pollSeq = meta.seq;
            onFrame(meta, await r.blob());
          }
        }
      } catch (err) {
        onLink("off");
      }
      busy = false;
    }, 250);
  }

  function stopPoll() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  if (httpOnly) startPoll(); else open();
  return {
    reopen() { closedByUs = true; if (ws) ws.close(); },          // 영상 등급을 바꿀 때
    ping(c) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: "ping", c })); },
  };
}
