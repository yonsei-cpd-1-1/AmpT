"""버튼 · 토글 읽기 (Pi GPIO) → 순서 프로그램에 '짧게 · 길게 · 모드'를 알린다.

결선 (배선 페이지 #30): 버튼 = Pi 11번 (GPIO17) ↔ 9번 (GND), 토글 = Pi 13번 (GPIO27) ↔ 14번 (GND). 내부 풀업 — 닫힘 = LOW.
- 길게 = 누른 채 LONG_PRESS_S가 되는 순간 (손을 뗄 때가 아니다). 그 전에 떼면 짧게
- gpiozero가 없으면 `pinctrl` 명령으로 읽고, 그것도 없으면 버튼 없이 돈다 (도구 쪽 /seq/press · /seq/mode로만)
- press() · set_mode()는 선 없이 누르는 길 (시험 · ssh)
"""

from __future__ import annotations

import logging
import shutil
import subprocess
import threading
import time

from . import config as L

log = logging.getLogger("live.inputs")


class GpioZero:
    period = 0.01

    def __init__(self):
        from gpiozero import Button
        self.b = Button(L.BTN_PIN, pull_up=True)
        self.t = Button(L.TOGGLE_PIN, pull_up=True)

    def read(self) -> tuple[bool, bool]:
        return bool(self.b.is_pressed), bool(self.t.is_pressed)


class Pinctrl:
    period = 0.04

    def __init__(self):
        if not shutil.which("pinctrl"):
            raise RuntimeError("pinctrl 없음")
        subprocess.run(["pinctrl", "set", f"{L.BTN_PIN},{L.TOGGLE_PIN}", "ip", "pu"], check=True, timeout=3)

    def read(self) -> tuple[bool, bool]:
        out = subprocess.run(["pinctrl", "get", f"{L.BTN_PIN},{L.TOGGLE_PIN}"], capture_output=True, text=True,
                             timeout=3).stdout
        lo = {}
        for ln in out.splitlines():
            pin, _, rest = ln.partition(":")
            if pin.strip().isdigit():
                lo[int(pin)] = "| lo" in rest
        return lo.get(L.BTN_PIN, False), lo.get(L.TOGGLE_PIN, False)


def hardware():
    for cls in (GpioZero, Pinctrl):
        try:
            r = cls()
            r.read()
            log.info("버튼 · 토글: %s", cls.__name__)
            return r
        except Exception as e:
            log.info("%s 못 씀: %s", cls.__name__, e)
    log.warning("버튼 · 토글을 읽을 길이 없음 — 도구 쪽 /seq/press · /seq/mode로만 움직인다")
    return None


class Inputs(threading.Thread):
    """on_event("short") · ("long") · ("mode", "cont"|"single")를 부른다."""

    def __init__(self, on_event, reader=None, long_s: float | None = None):
        super().__init__(name="inputs", daemon=True)
        self.on_event, self.reader = on_event, reader
        self.long_s = L.LONG_PRESS_S if long_s is None else long_s
        self.mode = "cont"
        self._halt = threading.Event()

    def stop(self):
        self._halt.set()

    # ----- 선 없이 -----
    def press(self, kind: str):
        self.on_event("long" if kind == "long" else "short")

    def set_mode(self, mode: str):
        self.mode = "single" if mode == "single" else "cont"
        self.on_event("mode", self.mode)

    def _mode_of(self, closed: bool) -> str:
        return "cont" if closed == L.TOGGLE_CONT_CLOSED else "single"

    def run(self):
        if self.reader is None:
            self.on_event("mode", self.mode)
            return
        r = self.reader
        down_at = None          # 눌린 시각
        fired = False           # 이번 누름에서 '길게'를 이미 보냈는가
        stable_b, cand_b, cand_t = False, False, 0.0
        tog = None
        while not self._halt.is_set():
            try:
                b, t = r.read()
            except Exception as e:
                log.warning("버튼 읽기: %s", e)
                self._halt.wait(1.0)
                continue
            now = time.monotonic()
            if b != cand_b:
                cand_b, cand_t = b, now
            if cand_b != stable_b and now - cand_t >= 0.03:      # 30 ms 떨림 거름
                stable_b = cand_b
                if stable_b:
                    down_at, fired = now, False
                else:
                    if down_at is not None and not fired:
                        self.on_event("short")
                    down_at = None
            if stable_b and down_at is not None and not fired and now - down_at >= self.long_s:
                fired = True
                self.on_event("long")
            m = self._mode_of(t)
            if m != tog:
                tog = self.mode = m
                self.on_event("mode", m)
            self._halt.wait(r.period)
