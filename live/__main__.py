"""python3 -m live …  (AmpT 폴더에서)

    python3 -m live                               Pi: 실제 카메라
    python3 -m live --pico /dev/serial0           + Pico 읽기 (STATUS는 tools/live.sh poll on 뒤에 묻는다)
    python3 -m live --pico /dev/serial0 --seq     + 순서 프로그램 (버튼 · 토글로 기계를 돌린다, live/seq.py)
    python3 -m live --sim                         맥: 사진 + 가짜 Pico로 전체
    python3 -m live --tape tapes/이름             녹화 다시 틀기
    python3 -m live rec http://ampt.local:8000 tapes/이름     받아 적기
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import signal
import sys
from pathlib import Path

from . import config as L

ROOT = Path(__file__).resolve().parent.parent


async def serve(a):
    from aiohttp import web

    from .frames import FrameStore
    from .hub import Hub
    from .web import ticker, tool_app, viewer_app

    loop = asyncio.get_running_loop()
    mode = "tape" if a.tape else "sim" if a.sim else "live"
    hub = Hub(loop, mode)
    store = cam = preview = look = pico = seq = inputs = None
    threads = []

    if a.tape:
        from .tape import TapePlayer
        player = TapePlayer(hub, a.tape)
        if player.hello:                    # 녹화 때의 기준값으로 그린다
            base = dict(player.hello, mode="tape")
            hub.hello = lambda: dict(base, now=round(hub.ts(), 3))
        threads.append(player)
    else:
        from .loops import LookLoop, PreviewLoop, View
        from .pico import PicoLink
        store = FrameStore()
        if a.sim:
            from .camera import PhotoSource
            from .sim import Director, FakePico, find_photos
            photos = [p for p in sorted(a.photos.glob("*.jpg"))] if a.photos else find_photos(ROOT)
            if not photos:
                sys.exit("사진이 없음 (vision/shots3 또는 vision/v3/fixtures)")
            if a.still:
                cam = PhotoSource(store, a.still)
                hub.state({"t": "pico", "link": "none", "ts": 0.0})
            else:
                cam = PhotoSource(store, photos[0])
                fake = FakePico()
                pico = PicoLink(hub, transport=fake, poll=True)
                threads += [Director(cam, fake, photos)]
        else:
            from .camera import PiCamSource
            cam = PiCamSource(store)
            if a.pico:
                pico = PicoLink(hub, port=a.pico, poll=True if (a.poll or a.seq) else None)
                if a.seq:                   # 버튼 · 토글 → 기계 (순서 프로그램은 늘 STATUS를 묻는다)
                    from .inputs import Inputs, hardware
                    from .seq import Sequencer, camera_look
                    seq = Sequencer(hub, pico, look_fn=camera_look(store))
                    inputs = Inputs(seq.on_input, reader=hardware())
            else:
                hub.state({"t": "pico", "link": "none", "ts": 0.0})
        view = View()
        preview, look = PreviewLoop(store, hub, view), LookLoop(store, hub, view)
        threads += [cam, preview, look] + ([pico] if pico else []) + ([seq, inputs] if seq else [])
    if not a.tape:                          # 폰 영상 칸 (tools/live.sh cam2 on|off, 시험은 --cam2 이름)
        from . import cam2 as C2
        hub.state(C2.msg(a.cam2 or C2.read()))
    for t in threads:
        t.start()

    runners = []
    for app, host, port in ((viewer_app(hub), a.host, a.port),
                            (tool_app(hub, look, pico, cam, preview, seq, inputs), L.TOOL_HOST, a.tool_port)):
        r = web.AppRunner(app, access_log=None)
        await r.setup()
        await web.TCPSite(r, host, port).start()
        runners.append(r)
    logging.getLogger("live").info("보는 쪽 http://%s:%d · 도구 쪽 http://%s:%d · 방식 %s",
                                   a.host, a.port, L.TOOL_HOST, a.tool_port, mode)

    tick = asyncio.ensure_future(ticker(hub, store, cam, preview, look, pi_camera=(mode == "live")))
    done = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, done.set)
        except NotImplementedError:
            pass
    await done.wait()
    tick.cancel()
    for t in threads:
        t.stop()
    for r in runners:
        await r.cleanup()


def main():
    if sys.argv[1:2] == ["rec"]:
        from .tape import rec_main
        return rec_main(sys.argv[2:])
    ap = argparse.ArgumentParser(prog="live", description="AmpT 라이브 화면 서버")
    ap.add_argument("--sim", action="store_true", help="사진 + 가짜 Pico (맥)")
    ap.add_argument("--photos", type=Path, help="--sim에 쓸 사진 폴더 (기본: vision/shots3 → fixtures)")
    ap.add_argument("--still", type=Path, help="--sim에서 이 사진 한 장만 계속 보여 준다 (가짜 기계 없음)")
    ap.add_argument("--tape", type=Path, help="녹화 폴더를 다시 튼다")
    ap.add_argument("--pico", help="Pico 시리얼 포트 (Pi: /dev/serial0)")
    ap.add_argument("--poll", action="store_true", help="STATUS를 늘 묻는다 (기본: tools/live.sh poll on 했을 때만)")
    ap.add_argument("--seq", action="store_true", help="순서 프로그램을 켠다 (--pico와 같이. 버튼 · 토글로 기계가 움직인다)")
    ap.add_argument("--cam2", help="폰 영상 칸을 이 스트림 이름으로 켠다 (시험용. 평소에는 tools/live.sh cam2 on)")
    ap.add_argument("--host", default=L.HOST)
    ap.add_argument("--port", type=int, default=L.PORT)
    ap.add_argument("--tool-port", type=int, default=L.TOOL_PORT)
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args()
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO,
                        format="%(asctime)s %(name)s %(message)s", datefmt="%H:%M:%S")
    asyncio.run(serve(a))


if __name__ == "__main__":
    main()
