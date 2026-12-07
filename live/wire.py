"""보내는 메시지의 모양 — 여기가 유일한 정의처다 (서버 · 테이프 · 프런트가 이 모양을 믿는다).

바이너리: 머리 24바이트 (u32 seq · f64 t_ms · u16 w · u16 h · i16 x0 · i16 y0 · f32 scale, 리틀 엔디언) + JPEG
        x0 · y0 = 이 그림의 왼쪽 위가 '세운 전체 사진'의 어디인지 (px), scale = 그림 px ÷ 전체 사진 px
        → 판정 좌표 (X, Y)는 그림의 ((X − x0) × scale, (Y − y0) × scale)에 그린다
글자(JSON): {"t": 종류, …}
  hello  접속하면 한 번. 방식(live · sim · tape), 기준값 (크기 표 · 허용 각도 · 요람 수)
  look   판정 한 번. 좌표는 전부 '판정한 세운 사진'의 px, 그 크기는 img = [w, h]
  pico   Pico STATUS 한 번 (link = ok · wait · off)
  ev     Pico가 먼저 보낸 EV 줄
  run    진행 (처리 개수 · 시간)
  seq    순서 프로그램 상태 (state = boot · nohome · homing · ready · moving · run · pause · error, text = 화면에 띄울 한 줄)
  cam    카메라 노출 · 게인
  stat   서버 속도 (fps · 판정 Hz · ms)
"""

from __future__ import annotations

import struct

import cv2
import numpy as np

from vision.v3 import config as VC

from . import config as L

HEAD = struct.Struct("<IdHHhhf")


def frame_meta(seq: int, ts: float, w: int, h: int, x0: int = 0, y0: int = 0, scale: float = 1.0) -> dict:
    return {"seq": int(seq), "ts": round(float(ts), 3), "w": int(w), "h": int(h),
            "x0": int(x0), "y0": int(y0), "scale": round(float(scale), 5)}


def frame_packet(m: dict, jpeg: bytes) -> bytes:
    return HEAD.pack(m["seq"] & 0xFFFFFFFF, m["ts"] * 1000.0, m["w"], m["h"], m["x0"], m["y0"], m["scale"]) + jpeg


def unpack_head(data: bytes) -> dict:
    seq, t_ms, w, h, x0, y0, scale = HEAD.unpack_from(data)
    return frame_meta(seq, t_ms / 1000.0, w, h, x0, y0, scale)


def hello(mode: str, now: float) -> dict:
    return {
        "t": "hello", "mode": mode, "now": round(now, 3),
        "sizes": {k: [list(v[0]), v[1], v[2]] for k, v in VC.SIZES.items() if k != "10ml"},   # 10 mL은 뺌 (D-121)
        "height_tol": VC.HEIGHT_TOL_MM, "opened_gap": VC.OPENED_GAP_MM,
        "align_ok": VC.ALIGN_OK_DEG, "base_mm": VC.BASE_MM,
        "front_score_min": VC.FRONT_SCORE_MIN, "search_x": list(VC.SEARCH_X),
        "cradles": L.CRADLES,
        "view_mm": [L.VIEW_HALF_W_MM * 2, L.VIEW_UP_MM + L.VIEW_DOWN_MM],
    }


def _r(v, n=1):
    return None if v is None else round(float(v), n)


def _outline(look) -> list:
    """윤곽 점을 줄인다 (0.15 mm 안의 굴곡은 버림)."""
    eps = max(1.0, 0.15 * look.px_per_mm)
    out = []
    for c in look.outline:
        c = np.asarray(c, np.int32).reshape(-1, 1, 2)
        if len(c) < 3:
            continue
        a = cv2.approxPolyDP(c, eps, True).reshape(-1, 2)
        if len(a) >= 3:
            out.append(a.tolist())
    return out


def _axis_x(look, base_y: float) -> float | None:
    """앰플 축의 x (몸통 구간 윤곽의 좌우 끝 가운데)."""
    if not look.outline:
        return None
    pts = np.concatenate([np.asarray(c).reshape(-1, 2) for c in look.outline])
    ppm = look.px_per_mm
    body = pts[(pts[:, 1] >= base_y - VC.BODY_ZONE_MM[1] * ppm) & (pts[:, 1] <= base_y - VC.BODY_ZONE_MM[0] * ppm)]
    if len(body) < 2:
        body = pts
    return float(body[:, 0].min() + body[:, 0].max()) / 2.0


def look_msg(look, frame_seq: int, ts: float, ms: float, stable: bool, moving: bool, shape) -> dict:
    h, w = shape[:2]
    ppm = look.px_per_mm
    base_y = VC.BASE_MM * ppm
    blobs = [{"x": _r(b.x), "y": _r(b.y), "side": b.side, "area_mm2": _r(b.area_mm2, 2), "score": _r(b.score),
              "q": _r(b.q, 3), "half_mm": _r(b.half_mm, 2)} for b in look.blobs]
    chosen = next((i for i, b in enumerate(look.blobs) if b is look.chosen), None)
    return {
        "t": "look", "frame": frame_seq, "ts": round(ts, 3), "ms": round(ms, 1),
        "stable": bool(stable), "moving": bool(moving), "img": [int(w), int(h)],
        "state": look.state, "size": look.size,
        "diameter_mm": _r(look.diameter_mm, 2), "height_mm": _r(look.height_mm), "neck_mm": _r(look.neck_mm),
        "dot": look.dot, "dot_deg": _r(look.dot_deg), "align_deg": _r(look.align_deg), "why": look.why,
        "ppm": round(ppm, 3), "tip_y": _r(look.tip_y), "neck_y": _r(look.neck_y), "base_y": _r(base_y),
        "axis_x": _r(_axis_x(look, base_y)), "zone": list(look.zone) if look.zone else None,
        "outline": _outline(look), "blobs": blobs, "chosen": chosen,
        "cx_mm": _r(getattr(look, "cx_mm", None), 2), "shift_mm": _r(getattr(look, "shift_mm", None), 2),
        "edge": bool(getattr(look, "edge", False)),
        "bg": list(look.background), "gains": list(look.gains), "clipped": round(float(look.clipped), 3),
    }
