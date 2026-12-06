"""가장 최근 사진 한 장을 여러 스레드가 나눠 보는 곳.

카메라는 한 스레드만 읽어 put() 하고, 프리뷰 · 판정 · (나중에) 순서 프로그램이 기다렸다 가져간다.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass

import numpy as np


@dataclass
class Frame:
    seq: int
    t: float                        # 받은 시각 (time.monotonic 초)
    img: np.ndarray                 # BGR, 카메라 방향 그대로 (세우기 전)
    exp_start_ns: int | None = None  # 노출을 시작한 시각 (monotonic ns). 모르면 None
    meta: dict | None = None        # 카메라 메타데이터 (노출 · 게인 등)


class FrameStore:
    def __init__(self):
        self._c = threading.Condition()
        self._f: Frame | None = None
        self._seq = 0

    def put(self, img: np.ndarray, exp_start_ns: int | None = None, meta: dict | None = None) -> Frame:
        with self._c:
            self._seq += 1
            self._f = Frame(self._seq, time.monotonic(), img, exp_start_ns, meta)
            self._c.notify_all()
            return self._f

    def latest(self) -> Frame | None:
        with self._c:
            return self._f

    def wait_newer(self, seq: int, timeout: float = 1.0) -> Frame | None:
        """seq보다 새 사진. 시간 안에 없으면 None."""
        with self._c:
            self._c.wait_for(lambda: self._f is not None and self._f.seq > seq, timeout)
            f = self._f
            return f if f is not None and f.seq > seq else None

    def wait_after(self, t_ns: int, timeout: float = 2.0) -> Frame | None:
        """t_ns '뒤에 노출을 시작한' 첫 사진 (퍽이 멈춘 뒤의 사진을 고를 때). picamera2의 flush와 같은 기준.
        노출 시각을 모르는 사진은 받은 시각으로 대신한다."""
        end = time.monotonic() + timeout

        def ok():
            f = self._f
            if f is None:
                return False
            start = f.exp_start_ns if f.exp_start_ns is not None else int(f.t * 1e9)
            return start >= t_ns

        with self._c:
            while not ok():
                left = end - time.monotonic()
                if left <= 0:
                    return None
                self._c.wait(left)
            return self._f
