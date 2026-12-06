"""테이프 — 화면이 받은 것을 그대로 받아 적었다가 다시 튼다 (리허설 녹화 = 발표 때 대비책).

    python3 -m live rec http://ampt.local:8000 tapes/rehearsal1      # 받아 적기 (Ctrl+C로 끝)
    python3 -m live --tape tapes/rehearsal1                          # 맥에서 다시 틀기 → http://localhost:8000

화면이 받는 메시지를 그대로 적으므로 서버 안쪽을 고친 뒤에도 틀 수 있다. 틀 때는 화면에 '녹화'가 뜬다.
폴더: tape.jsonl (한 줄에 하나: {"t": 초, "k": "j", "m": 메시지} 또는 {"t": 초, "k": "f", "m": 사진 머리, "file"})
      f/000001.jpg …
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import threading
import time
from pathlib import Path

from . import config as L
from . import wire
from .hub import Hub

log = logging.getLogger("live.tape")


async def record(url: str, out: Path, seconds: float | None):
    import aiohttp

    ws_url = url.rstrip("/").replace("http://", "ws://").replace("https://", "wss://") + "/ws?q=hi"
    (out / "f").mkdir(parents=True, exist_ok=True)
    n = nj = 0
    t0 = time.monotonic()
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(ws_url, max_msg_size=0, heartbeat=10.0) as ws:
            print(f"받아 적는 중: {ws_url} → {out}  (Ctrl+C로 끝)")
            with open(out / "tape.jsonl", "w", encoding="utf-8") as f:
                async for m in ws:
                    t = round(time.monotonic() - t0, 3)
                    if m.type == aiohttp.WSMsgType.TEXT:
                        f.write(json.dumps({"t": t, "k": "j", "m": json.loads(m.data)}, ensure_ascii=False) + "\n")
                        nj += 1
                    elif m.type == aiohttp.WSMsgType.BINARY:
                        n += 1
                        name = f"f/{n:06d}.jpg"
                        (out / name).write_bytes(m.data[wire.HEAD.size:])
                        f.write(json.dumps({"t": t, "k": "f", "m": wire.unpack_head(m.data), "file": name}) + "\n")
                    else:
                        break
                    if seconds and t >= seconds:
                        break
    print(f"끝: {time.monotonic() - t0:.1f}초 · 사진 {n}장 · 메시지 {nj}개")


def rec_main(argv: list[str]):
    ap = argparse.ArgumentParser(prog="live rec")
    ap.add_argument("url", help="예: http://ampt.local:8000")
    ap.add_argument("out", type=Path, help="테이프 폴더")
    ap.add_argument("--seconds", type=float, help="이만큼만 받고 끝")
    a = ap.parse_args(argv)
    try:
        asyncio.run(record(a.url, a.out, a.seconds))
    except KeyboardInterrupt:
        pass


class TapePlayer(threading.Thread):
    def __init__(self, hub: Hub, folder: Path):
        super().__init__(name="tape", daemon=True)
        self.hub, self.folder = hub, folder
        self.items = [json.loads(x) for x in (folder / "tape.jsonl").read_text(encoding="utf-8").splitlines() if x]
        self.hello = next((i["m"] for i in self.items if i["k"] == "j" and i["m"].get("t") == "hello"), None)
        self._halt = threading.Event()

    def stop(self):
        self._halt.set()

    def run(self):
        if not self.items:
            log.warning("빈 테이프")
            return
        while not self._halt.is_set():
            t0 = time.monotonic()
            for it in self.items:
                wait = t0 + it["t"] - time.monotonic()
                if wait > 0 and self._halt.wait(wait):
                    return
                if it["k"] == "f":
                    jpeg = (self.folder / it["file"]).read_bytes()
                    for tier in L.TIERS:
                        self.hub.frame(tier, it["m"], jpeg)
                else:
                    m = it["m"]
                    kind = m.get("t")
                    if kind in ("hello", "pong", "cam2"):      # 녹화에는 폰 영상이 없다 → 칸을 띄우지 않는다
                        continue
                    (self.hub.event if kind == "ev" else self.hub.state)(m)
            self._halt.wait(1.5)
