"""프리뷰 (사진 → 앰플 둘레 자름 → 세움 → JPEG)와 판정 (analyze → 확정 · 움직임) 스레드."""

from __future__ import annotations

import logging
import threading
import time

import cv2
import numpy as np

from vision.v3 import config as VC
from vision.v3.look import analyze, scale_of, upright

from . import config as L
from . import wire
from .frames import Frame, FrameStore
from .hub import Hub

log = logging.getLogger("live.loop")


class Rate:
    """초당 몇 번인지 (1초 창)."""

    def __init__(self):
        self.n, self.t, self.hz = 0, time.monotonic(), 0.0

    def tick(self):
        self.n += 1
        now = time.monotonic()
        if now - self.t >= 1.0:
            self.hz, self.n, self.t = self.n / (now - self.t), 0, now

    def value(self) -> float:
        return 0.0 if time.monotonic() - self.t > 2.5 else self.hz


class View:
    """화면에 보낼 자리 (앰플 둘레). 앰플 축 x는 확정된 판정 4번의 가운데값으로 한 번 잡고,
    3 mm 넘게 어긋난 판정이 8번 이어질 때만 다시 잡는다 (그림이 떨리지 않게)."""

    def __init__(self):
        self.axis: float | None = None
        self._cand: list[float] = []

    def feed(self, axis_x: float | None, ppm: float):
        if axis_x is None:
            return
        if self.axis is None:
            need = 4
        elif abs(axis_x - self.axis) > 3.0 * ppm:
            need = 8
        else:
            self._cand = []
            return
        self._cand.append(axis_x)
        if len(self._cand) >= need:
            self.axis, self._cand = float(np.median(self._cand)), []

    def rect(self, w_up: int, ppm: float) -> tuple[int, int, int, int]:
        """세운 전체 사진에서의 (x0, y0, w, h) px. 사진 밖으로 나갈 수 있다 (검게 채움)."""
        cx = self.axis if self.axis is not None else w_up * (VC.SEARCH_X[0] + VC.SEARCH_X[1]) / 2
        w = int(round(2 * L.VIEW_HALF_W_MM * ppm))
        h = int(round((L.VIEW_UP_MM + L.VIEW_DOWN_MM) * ppm))
        return int(round(cx - w / 2)), int(round(VC.BASE_MM * ppm - L.VIEW_UP_MM * ppm)), w, h


def upright_shape(raw: np.ndarray) -> tuple[int, int]:
    """세운 사진의 (w, h)."""
    hr, wr = raw.shape[:2]
    return (hr, wr) if VC.ROTATE in ("cw", "ccw") else (wr, hr)


def crop_upright(raw: np.ndarray, rect: tuple[int, int, int, int]) -> np.ndarray:
    """세운 사진의 rect 자리를 잘라 온다. 전체를 돌리지 않고 자를 곳만 돌린다 (Pi에서 빠르게)."""
    x0, y0, w, h = rect
    wu, hu = upright_shape(raw)
    ix0, iy0, ix1, iy1 = max(x0, 0), max(y0, 0), min(x0 + w, wu), min(y0 + h, hu)
    if ix1 <= ix0 or iy1 <= iy0:
        return np.zeros((h, w, 3), np.uint8)
    if VC.ROTATE == "cw":       # 세운 (x, y) = 원본 (y, H - 1 - x)
        hr = raw.shape[0]
        piece = cv2.rotate(raw[hr - ix1:hr - ix0, iy0:iy1], cv2.ROTATE_90_CLOCKWISE)
    else:
        piece = upright(raw)[iy0:iy1, ix0:ix1]
    if piece.shape[:2] != (h, w):
        piece = cv2.copyMakeBorder(piece, iy0 - y0, y0 + h - iy1, ix0 - x0, x0 + w - ix1,
                                   cv2.BORDER_CONSTANT, value=(0, 0, 0))
    return piece


class PreviewLoop(threading.Thread):
    def __init__(self, store: FrameStore, hub: Hub, view: View):
        super().__init__(name="preview", daemon=True)
        self.store, self.hub, self.view = store, hub, view
        self.rate = Rate()
        self.kb = 0.0
        self._halt = threading.Event()

    def stop(self):
        self._halt.set()

    def _make(self, f: Frame, tier: str):
        cfg = L.TIERS[tier]
        if "scale" in cfg:                  # 전체 사진
            s = cfg["scale"]
            up = upright(cv2.resize(f.img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA))
            x0 = y0 = 0
        else:                               # 앰플 둘레
            wu, _ = upright_shape(f.img)
            x0, y0, w, h = self.view.rect(wu, scale_of(f.img))
            s = cfg["h"] / h
            up = cv2.resize(crop_upright(f.img, (x0, y0, w, h)), (int(round(w * s)), cfg["h"]),
                            interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_LINEAR)
        ok, buf = cv2.imencode(".jpg", up, [cv2.IMWRITE_JPEG_QUALITY, cfg["q"]])
        if not ok:
            return None
        return wire.frame_meta(f.seq, self.hub.ts(f.t), up.shape[1], up.shape[0], x0, y0, s), buf.tobytes()

    def run(self):
        last, due = 0, {k: 0.0 for k in L.TIERS}
        while not self._halt.is_set():
            want = self.hub.wanted()
            if not want:                    # 보는 화면이 없으면 쉰다
                self._halt.wait(0.2)
                continue
            f = self.store.wait_newer(last, 1.0)
            if f is None:
                continue
            last, now = f.seq, time.monotonic()
            first = True
            for tier in want:
                gap = 1.0 / L.TIERS[tier]["fps"]
                if now < due[tier]:
                    continue
                due[tier] = max(due[tier] + gap, now - 0.5 * gap)
                try:
                    out = self._make(f, tier)
                except Exception as e:
                    log.warning("프리뷰: %s", e)
                    continue
                if out:
                    self.hub.frame(tier, out[0], out[1])
                    if first:
                        first = False
                        self.rate.tick()
                        self.kb = len(out[1]) / 1024.0


class LookLoop(threading.Thread):
    def __init__(self, store: FrameStore, hub: Hub, view: View):
        super().__init__(name="look", daemon=True)
        self.store, self.hub, self.view = store, hub, view
        self.rate = Rate()
        self.ms = 0.0
        self.last: tuple[Frame, object] | None = None    # (사진, Look) — 도구 쪽 /snap이 저장한다
        self._halt = threading.Event()

    def stop(self):
        self._halt.set()

    def run(self):
        last, prev, sig, n = 0, None, None, 0
        gap = 1.0 / L.LOOK_HZ_MAX
        t_next = 0.0
        while not self._halt.is_set():
            f = self.store.wait_newer(last, 1.0)
            if f is None:
                continue
            wait = t_next - time.monotonic()
            if wait > 0:
                self._halt.wait(wait)
                f = self.store.latest() or f
            # 보는 화면이 없으면 1초에 한 번만 (Pi를 쉬게 한다. 도구 쪽 /state · /snap은 그대로 쓸 수 있다)
            last, t_next = f.seq, time.monotonic() + (gap if self.hub.wanted() else 1.0)
            t0 = time.perf_counter()
            try:
                up = upright(f.img)
                look = analyze(up, already_upright=True)
            except Exception as e:          # 판정이 한 장에서 넘어져도 다음 장으로
                log.warning("판정: %s", e)
                continue
            ms = 1000.0 * (time.perf_counter() - t0)
            self.ms = ms if self.ms == 0 else 0.8 * self.ms + 0.2 * ms

            # 움직이는 중인가: 줄인 흑백 사진에서 많이 바뀐 곳 (위 1 %)의 차이
            thumb = cv2.cvtColor(cv2.resize(f.img, (96, 54), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
            moving = prev is not None and float(np.percentile(cv2.absdiff(thumb, prev), 99)) > L.MOVING_DIFF
            prev = thumb

            s = (look.state, look.size, look.dot)
            n = 1 if (moving or s != sig) else n + 1
            sig = s
            stable = n >= L.STABLE_N
            msg = wire.look_msg(look, f.seq, self.hub.ts(f.t), ms, stable, moving, up.shape)
            if stable and look.state in ("new", "opened"):
                self.view.feed(msg["axis_x"], look.px_per_mm)
            self.last = (f, look)
            self.rate.tick()
            self.hub.state(msg)
