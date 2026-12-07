"""웹 앱 둘.

- 보는 쪽 (0.0.0.0:8000): 페이지 · /ws · /api/state · /frame.jpg. 읽기만 — 공개 주소가 가리키는 것은 이 포트뿐이다
- 도구 쪽 (127.0.0.1:8001): 사진 저장 · STATUS 묻기 켜고 끄기 · 개수 지우기 · 폰 영상 칸 켜고 끄기 · 속도 보기. Pi 안에서만 닿는다 (ssh)
어느 쪽에도 기계를 움직이는 길은 없다.
"""

from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import statistics
import time
from pathlib import Path

import cv2
from aiohttp import web

from . import cam2 as C2
from . import config as L
from .hub import Hub, dumps

STATIC = Path(__file__).parent / "static"


def viewer_app(hub: Hub) -> web.Application:
    mimetypes.add_type("text/javascript", ".js")        # Lite에서는 .js가 octet-stream으로 나가 모듈이 막힌다
    mimetypes.add_type("font/woff2", ".woff2")

    @web.middleware
    async def headers(request, handler):
        resp = await handler(request)
        if not resp.prepared:
            font = request.path.endswith(".woff2")
            resp.headers.setdefault("Cache-Control", "public, max-age=86400" if font else "no-cache")
            if request.path in ("/api/state", "/frame.jpg"):       # 관리자 웹 '앰플 기준점'이 읽는다 (읽기만, 12/8)
                resp.headers["Access-Control-Allow-Origin"] = "*"
                resp.headers["Access-Control-Expose-Headers"] = "X-Frame"
        return resp

    async def index(request):
        return web.FileResponse(STATIC / "index.html")

    async def ws(request):
        w = web.WebSocketResponse(compress=False, heartbeat=10.0, max_msg_size=4096)
        await w.prepare(request)
        await hub.serve(w, request.query.get("q", "hi"))
        return w

    async def state(request):
        f = hub.jpeg.get("mid") or hub.jpeg.get("hi")
        body = {"hello": hub.hello(), "frame": f[0] if f else None}
        body.update(hub.snap)
        return web.json_response(body, dumps=dumps)

    async def frame(request):
        f = hub.http_frame("full" if request.query.get("q") == "full" else "mid")
        if not f:
            return web.Response(status=503, text="no frame yet")
        return web.Response(body=f[1], content_type="image/jpeg",
                            headers={"X-Frame": dumps(f[0]), "Cache-Control": "no-store"})

    async def health(request):
        return web.Response(text="ok")

    app = web.Application(middlewares=[headers])
    app.router.add_get("/", index)
    app.router.add_get("/ws", ws)
    app.router.add_get("/api/state", state)
    app.router.add_get("/frame.jpg", frame)
    app.router.add_get("/healthz", health)
    app.router.add_static("/static/", STATIC)
    return app


def tool_app(hub: Hub, look_loop=None, pico=None, cam=None, preview=None, seq=None, inputs=None) -> web.Application:
    async def snap(request):
        """지금 사진 원본 + 판정을 저장 (기계에서 다시 맞출 때). vision.v3.shoot과 같은 이름 규칙."""
        if look_loop is None or look_loop.last is None:
            return web.json_response({"ok": False, "why": "아직 사진이 없음"}, status=503, dumps=dumps)
        from vision.v3.look import draw, upright
        from vision.v3.shoot import line, next_path

        f, look = look_loop.last
        folder = Path(os.path.expanduser(L.SNAP_DIR))
        folder.mkdir(parents=True, exist_ok=True)
        p = next_path(folder, request.query.get("name", "k6"))

        def save():
            cv2.imwrite(str(p), f.img)
            cv2.imwrite(str(p.with_name(p.stem + "_look.jpg")), draw(upright(f.img), look))

        await asyncio.get_running_loop().run_in_executor(None, save)
        return web.json_response({"ok": True, "file": str(p), "line": line(look),
                                  "cam": getattr(cam, "info", None)}, dumps=dumps)

    async def poll(request):
        if pico is None:
            return web.json_response({"ok": False, "why": "--pico 없이 떠 있음"}, status=409, dumps=dumps)
        on = request.match_info["onoff"] == "on"
        pico.set_poll(on)
        return web.json_response({"ok": True, "poll": on}, dumps=dumps)

    async def run_reset(request):
        if pico is None:
            return web.json_response({"ok": False, "why": "--pico 없이 떠 있음"}, status=409, dumps=dumps)
        pico.reset_run()
        return web.json_response({"ok": True}, dumps=dumps)

    async def state(request):
        body = {"mode": hub.mode, "clients": len(hub.clients), "stat": hub.snap.get("stat"),
                "cam": getattr(cam, "info", None), "look": None, "pico": None}
        lk = hub.snap.get("look")
        if lk:
            body["look"] = {k: lk.get(k) for k in ("state", "size", "diameter_mm", "height_mm", "neck_mm", "dot",
                                                    "dot_deg", "align_deg", "why", "ms", "stable", "bg", "gains",
                                                    "clipped", "ppm", "cx_mm", "shift_mm", "edge")}
        if pico is not None:
            lu = pico.loop_us
            body["pico"] = {"link": pico.link, "poll": pico.polling(), "status": hub.snap.get("pico"),
                            "loop_us": {"n": len(lu), "median": statistics.median(lu) if lu else None,
                                        "max": max(lu) if lu else None}}
        return web.json_response(body, dumps=lambda o: json.dumps(o, ensure_ascii=False, indent=1))

    async def cam2_on(request):
        """폰 영상 칸 켜기. id가 없으면 쓰던 이름, 그것도 없으면 새로 만든다."""
        sid = request.query.get("id") or C2.read() or C2.new_id()
        try:
            C2.write(sid)
        except ValueError as e:
            return web.json_response({"ok": False, "why": str(e)}, status=400, dumps=dumps)
        hub.state(C2.msg(sid, hub.ts()))
        return web.json_response({"ok": True, "on": True, "push": C2.push_url(sid)}, dumps=dumps)

    async def cam2_off(request):
        C2.write(None)
        hub.state(C2.msg(None, hub.ts()))
        return web.json_response({"ok": True, "on": False}, dumps=dumps)

    async def cam2_get(request):
        sid = C2.read()
        return web.json_response({"ok": True, "on": bool(sid), "push": C2.push_url(sid) if sid else None}, dumps=dumps)

    # ----- 순서 프로그램 (--seq) -----
    def need_seq():
        return None if seq is not None else web.json_response({"ok": False, "why": "--seq 없이 떠 있음"}, status=409, dumps=dumps)

    async def seq_get(request):
        return need_seq() or web.json_response(seq.snapshot(), dumps=lambda o: json.dumps(o, ensure_ascii=False, indent=1))

    async def seq_press(request):
        """선 없이 버튼 누르기 (시험 · 버튼이 고장 났을 때)."""
        if seq is None:
            return need_seq()
        inputs.press(request.match_info["kind"])
        return web.json_response({"ok": True, "state": seq.state, "text": seq.text}, dumps=dumps)

    async def seq_mode(request):
        if seq is None:
            return need_seq()
        inputs.set_mode(request.match_info["mode"])
        return web.json_response({"ok": True, "mode": seq.mode}, dumps=dumps)

    async def seq_dry(request):
        """시험 순환 켜고 끄기 (D-132). 준비 · 원점 전에서만 바뀐다."""
        if seq is None:
            return need_seq()
        seq.on_input("dry", request.match_info["onoff"] == "on")
        return web.json_response({"ok": True, "dry": seq.dry, "state": seq.state, "text": seq.text}, dumps=dumps)

    async def pico_cmd(request):
        """Pico에 명령 한 줄을 보내고 답을 돌려준다 (기계에서 값 맞출 때. ssh로만 닿는다)."""
        if pico is None:
            return web.json_response({"ok": False, "why": "--pico 없이 떠 있음"}, status=409, dumps=dumps)
        c = request.query.get("c", "").strip()
        if not c or "\n" in c:
            return web.json_response({"ok": False, "why": "c=명령"}, status=400, dumps=dumps)
        if seq is not None and seq.state in ("run", "homing", "moving") and c.upper() != "STOP":
            return web.json_response({"ok": False, "why": "순서 프로그램이 도는 중"}, status=409, dumps=dumps)
        t = float(request.query.get("t", "60"))
        try:
            r = await asyncio.get_running_loop().run_in_executor(None, pico.request, c, t)
        except Exception as e:
            return web.json_response({"ok": False, "why": f"답 없음 ({type(e).__name__})"}, status=504, dumps=dumps)
        return web.json_response({"ok": True, "reply": r}, dumps=dumps)

    app = web.Application()
    app.router.add_get("/seq", seq_get)
    app.router.add_post("/seq/press/{kind:short|long}", seq_press)
    app.router.add_post("/seq/mode/{mode:cont|single}", seq_mode)
    app.router.add_post("/seq/dry/{onoff:on|off}", seq_dry)
    app.router.add_post("/pico", pico_cmd)
    app.router.add_post("/cam2/on", cam2_on)
    app.router.add_post("/cam2/off", cam2_off)
    app.router.add_get("/cam2", cam2_get)
    app.router.add_post("/snap", snap)
    app.router.add_post("/poll/{onoff:on|off}", poll)
    app.router.add_post("/run/reset", run_reset)
    app.router.add_get("/state", state)
    return app


def _temp() -> float | None:
    try:
        with open("/sys/class/thermal/thermal_zone0/temp") as f:
            return round(int(f.read()) / 1000.0, 1)
    except (OSError, ValueError):
        return None


async def ticker(hub: Hub, store=None, cam=None, preview=None, look_loop=None, pi_camera: bool = False):
    """1초마다 속도 · 카메라 값을 내보내고, 카메라 스레드가 굳었으면 프로세스를 끝낸다 (systemd가 다시 띄움)."""
    while True:
        await asyncio.sleep(1.0)
        f = store.latest() if store is not None else None
        age = None if f is None else time.monotonic() - f.t
        hub.state({"t": "stat", "ts": round(hub.ts(), 3),
                   "fps": round(preview.rate.value(), 1) if preview else None,
                   "look_hz": round(look_loop.rate.value(), 1) if look_loop else None,
                   "look_ms": round(look_loop.ms, 1) if look_loop else None,
                   "jpeg_kb": round(preview.kb, 1) if preview else None,
                   "clients": len(hub.clients), "temp": _temp(),
                   "cam_ok": bool(age is not None and age < 2.0), "frame_age": None if age is None else round(age, 2)})
        info = getattr(cam, "info", None)
        if info and not info.get("sim"):
            hub.state({"t": "cam", **info})
        if pi_camera and getattr(cam, "ok", False) and age is not None and age > L.CAM_DEAD_S:
            os._exit(3)
