"""보는 쪽으로 내보내는 곳. 스레드들이 state() · event() · frame()을 던지고 잊으면, 여기서 접속한 화면마다 보낸다.

- 상태형 (look · pico · run · cam · stat): 종류마다 최신 하나만 들고 있다
- 사건형 (ev): 길이 제한 줄에 쌓는다
- 사진: 화면마다 최신 한 장 자리만 둔다 → 느린 화면은 오래된 사진을 건너뛴다 (밀리지 않는다)
던지는 쪽은 절대 막히지 않는다 — 화면이 죽어도 카메라 · 판정 · (나중에) 기계 순서는 계속 돈다.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque

from . import config as L
from . import wire

log = logging.getLogger("live.hub")


def dumps(msg: dict) -> str:
    return json.dumps(msg, ensure_ascii=False, separators=(",", ":"))


class Client:
    def __init__(self, tier: str):
        self.tier = tier
        self.frame: bytes | None = None
        self.state: dict[str, str] = {}
        self.events: deque[str] = deque(maxlen=64)
        self.wake = asyncio.Event()


class Hub:
    def __init__(self, loop: asyncio.AbstractEventLoop, mode: str):
        self.loop = loop
        self.mode = mode
        self.t0 = time.monotonic()
        self.clients: set[Client] = set()
        self.snap: dict[str, dict] = {}                 # 종류 → 최신 메시지
        self.jpeg: dict[str, tuple] = {}                # 등급 → (meta, jpeg)
        self._want: frozenset[str] = frozenset()
        self._http_until: dict[str, float] = {}         # /frame.jpg를 누가 받아 가는 동안 (등급마다)
        self.sent_frames = 0

    # ----- 시각 -----
    def ts(self, t_mono: float | None = None) -> float:
        return (time.monotonic() if t_mono is None else t_mono) - self.t0

    # ----- 던지는 쪽 (어느 스레드에서나) -----
    def state(self, msg: dict):
        self._call(self._state, msg)

    def event(self, msg: dict):
        self._call(self._event, msg)

    def frame(self, tier: str, meta: dict, jpeg: bytes):
        self._call(self._frame, tier, meta, jpeg)

    def wanted(self) -> frozenset[str]:
        """지금 만들어야 하는 영상 등급. 보는 화면이 없으면 비어 있다 (프리뷰가 쉰다)."""
        now = time.monotonic()
        extra = {t for t, until in self._http_until.items() if now < until}
        return self._want | extra if extra else self._want

    def _call(self, fn, *a):
        try:
            self.loop.call_soon_threadsafe(fn, *a)
        except RuntimeError:        # 서버가 내려가는 중
            pass

    # ----- asyncio 쪽 -----
    def _state(self, msg: dict):
        self.snap[msg["t"]] = msg
        s = dumps(msg)
        for c in self.clients:
            c.state[msg["t"]] = s
            c.wake.set()

    def _event(self, msg: dict):
        s = dumps(msg)
        for c in self.clients:
            c.events.append(s)
            c.wake.set()

    def _frame(self, tier, meta, jpeg):
        self.jpeg[tier] = (meta, jpeg)
        pkt = None
        for c in self.clients:
            if c.tier == tier:
                pkt = pkt or wire.frame_packet(meta, jpeg)
                c.frame = pkt
                c.wake.set()

    def http_frame(self, tier: str = "mid"):
        """/frame.jpg — 웹소켓이 안 통하는 망에서 받아 가는 최신 사진. full = 자르지 않은 전체 (관리자 웹 '앰플 기준점')."""
        self._http_until[tier] = time.monotonic() + 3.0
        if tier == "full":
            return self.jpeg.get("full")
        return self.jpeg.get("mid") or self.jpeg.get("hi")

    def hello(self) -> dict:
        return wire.hello(self.mode, self.ts())

    async def serve(self, ws, tier: str):
        """웹소켓 하나를 끝날 때까지 맡는다."""
        c = Client(tier if tier in L.TIERS else "hi")
        c.state = {k: dumps(v) for k, v in self.snap.items()}
        self.clients.add(c)
        self._recount()
        send = asyncio.ensure_future(self._send(ws, c))
        try:
            async for m in ws:      # 들어오는 것은 시계 맞춤(ping)만 받는다. 나머지는 버린다
                if m.type == 1 and len(m.data) < 200:      # WSMsgType.TEXT
                    try:
                        d = json.loads(m.data)
                    except ValueError:
                        continue
                    if isinstance(d, dict) and d.get("t") == "ping":
                        c.events.append(dumps({"t": "pong", "c": d.get("c"), "now": round(self.ts(), 4)}))
                        c.wake.set()
        finally:
            send.cancel()
            self.clients.discard(c)
            self._recount()

    async def _send(self, ws, c: Client):
        try:
            await ws.send_str(dumps(self.hello()))
            while True:
                await c.wake.wait()
                c.wake.clear()
                while c.state or c.events or c.frame is not None:
                    if c.state:
                        items, c.state = list(c.state.values()), {}
                        for s in items:
                            await asyncio.wait_for(ws.send_str(s), 5.0)
                    while c.events:
                        await asyncio.wait_for(ws.send_str(c.events.popleft()), 5.0)
                    if c.frame is not None:
                        pkt, c.frame = c.frame, None
                        await asyncio.wait_for(ws.send_bytes(pkt), 5.0)
                        self.sent_frames += 1
        except asyncio.CancelledError:
            raise
        except Exception as e:      # 느려서 5초 넘게 막힘 · 끊김 → 이 화면만 끊는다
            log.info("화면 하나 끊김: %s", type(e).__name__)
            await ws.close()

    def _recount(self):
        self._want = frozenset(c.tier for c in self.clients)
