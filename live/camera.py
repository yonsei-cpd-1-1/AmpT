"""사진이 나오는 곳 — Pi 카메라 (PiCamSource) 또는 저장된 사진 (PhotoSource, 맥에서 --sim).

둘 다 스레드 하나가 FrameStore에 최신 한 장을 넣는다. 카메라는 이 스레드만 읽는다
(libcamera 카메라는 한 프로세스만 열 수 있고, 두 스레드가 나눠 읽으면 사진을 나눠 가진다).
"""

from __future__ import annotations

import logging
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from vision.v3 import config as VC

from . import config as L
from .frames import FrameStore

log = logging.getLogger("live.cam")


class PiCamSource(threading.Thread):
    """picamera2. 설정은 vision/v3/shoot.py의 Camera와 같고 (still · 2304 × 1296 · 수동 초점), 버퍼만 늘렸다.
    video 설정은 쓰지 않는다 — 잡음 제거 · 명암 곡선이 달라져 판정 기준이 둘이 된다."""

    def __init__(self, store: FrameStore):
        super().__init__(name="cam", daemon=True)
        self.store = store
        self.info: dict = {}          # 가장 최근 노출 · 게인 (화면 · 재보정용)
        self.ok = False
        self._halt = threading.Event()
        self._cam = None

    def stop(self):
        self._halt.set()

    def run(self):
        while not self._halt.is_set():
            try:
                self._open()
                self._loop()
            except Exception as e:      # 카메라가 없거나 빠짐 → 서버는 계속 돌고 2초 뒤 다시 연다
                log.warning("카메라: %s", e)
            finally:
                self.ok = False
                self._close()
            self._halt.wait(2.0)

    def _open(self):
        from libcamera import controls
        from picamera2 import Picamera2

        cam = Picamera2()
        cfg = cam.create_still_configuration(main={"size": tuple(VC.CAM_SIZE), "format": "RGB888"},
                                             buffer_count=L.CAM_BUFFERS)
        cam.configure(cfg)
        ctl = {"AfMode": controls.AfModeEnum.Manual, "LensPosition": float(VC.CAM_LENS)}
        if VC.CAM_EXPOSURE_US:
            ctl.update(AeEnable=False, ExposureTime=int(VC.CAM_EXPOSURE_US), AnalogueGain=float(VC.CAM_GAIN))
        if VC.CAM_COLOUR_GAINS:
            ctl.update(AwbEnable=False, ColourGains=tuple(float(x) for x in VC.CAM_COLOUR_GAINS))
        cam.set_controls(ctl)
        cam.start()
        self._cam = cam
        log.info("카메라 열림: %s", cam.camera_configuration().get("main"))

    def _loop(self):
        cam = self._cam
        while not self._halt.is_set():
            req = cam.capture_request()
            try:
                md = req.get_metadata()
                img = req.make_array("main")        # RGB888 = 메모리상 B, G, R (OpenCV와 같음). 이미 복사본
            finally:
                req.release()
            ts, exp = md.get("SensorTimestamp"), md.get("ExposureTime")
            start = int(ts - 1000 * exp) if ts is not None and exp is not None else None
            self.store.put(img, start, md)
            self.ok = True
            cg = md.get("ColourGains")
            self.info = {
                "exp_us": exp, "gain": round(float(md.get("AnalogueGain", 0.0)), 2),
                "cg": [round(float(x), 3) for x in cg] if cg else None,
                "lens": md.get("LensPosition"), "lux": round(float(md.get("Lux", 0.0)), 1),
                "fixed": bool(VC.CAM_EXPOSURE_US),
            }

    def _close(self):
        cam, self._cam = self._cam, None
        if cam is not None:
            try:
                cam.stop()
                cam.close()
            except Exception:
                pass


# ---------- 저장된 사진 (--sim) ----------

def load_photo(path: Path) -> np.ndarray:
    """카메라가 주는 크기 (CAM_SIZE)에 가깝게 읽는다. 4608 px 원본은 읽을 때 절반으로."""
    big = cv2.imread(str(path), cv2.IMREAD_REDUCED_COLOR_2)
    if big is not None and max(big.shape[:2]) >= max(VC.CAM_SIZE):
        return big
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if img is None:
        raise OSError(f"사진을 못 읽음: {path}")
    return img


class PhotoSource(threading.Thread):
    """사진을 카메라처럼 초당 fps장 내보낸다. show()로 바꾸면 fade 초 동안 겹쳐 넘어간다 (퍽이 도는 동안처럼)."""

    def __init__(self, store: FrameStore, first: Path, fps: float = 10.0):
        super().__init__(name="photo", daemon=True)
        self.store = store
        self.fps = fps
        self.ok = True
        self.info = {"sim": True}
        self._lock = threading.Lock()
        self._cur = load_photo(first)
        self._old: np.ndarray | None = None
        self._t0 = 0.0
        self._fade = 0.0
        self._halt = threading.Event()

    def stop(self):
        self._halt.set()

    def show(self, what, fade: float = 0.35):
        """what = 사진 경로 또는 이미 읽은 사진 (카메라 방향 BGR)."""
        img = what if isinstance(what, np.ndarray) else load_photo(what)
        with self._lock:
            if img.shape != self._cur.shape:
                img = cv2.resize(img, (self._cur.shape[1], self._cur.shape[0]), interpolation=cv2.INTER_AREA)
            self._old, self._cur = self._cur, img
            self._t0, self._fade = time.monotonic(), fade

    def run(self):
        step = 1.0 / self.fps
        nxt = time.monotonic()
        while not self._halt.is_set():
            with self._lock:
                cur, old, t0, fade = self._cur, self._old, self._t0, self._fade
            k = (time.monotonic() - t0) / fade if fade > 0 else 1.0
            if old is not None and k < 1.0:
                img = cv2.addWeighted(old, 1.0 - k, cur, k, 0.0)
            else:
                img = cur
                with self._lock:
                    self._old = None
            self.store.put(img, None, None)
            nxt += step
            self._halt.wait(max(0.0, nxt - time.monotonic()))
