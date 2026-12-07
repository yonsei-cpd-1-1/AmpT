"""--sim: Pi · 기계 없이 화면 전체를 돌려 보는 가짜 기계.

- FakePico: ampt3와 같은 모양의 줄 (`#n OK STATUS …`, `EV BREAK POS …`)을 낸다. PicoLink가 진짜처럼 읽는다
- Director: 저장된 사진 (vision/shots3 또는 fixtures)을 미리 판정해 두고, 한 회차를 연기한다
    레일 한 칸 → k6에 새 앰플 (점이 옆 · 뒤) → ALIGN → 정렬된 사진 / 동시에 k0에서 두 칸 앞 앰플 파단
여기 숫자 (시간 · 위치)는 화면을 시험하려는 연기다. 기계 성능이 아니다 — 화면에 '시뮬레이션'이 뜬다.
"""

from __future__ import annotations

import logging
import queue
import random
import re
import threading
import time
from pathlib import Path

import cv2

from vision.v3 import config as VC
from vision.v3 import fake
from vision.v3.look import analyze, upright

from . import config as L
from .camera import PhotoSource, load_photo

log = logging.getLogger("live.sim")

_UNROT = {"cw": cv2.ROTATE_90_COUNTERCLOCKWISE, "ccw": cv2.ROTATE_90_CLOCKWISE, "180": cv2.ROTATE_180}
_STATUS = re.compile(rb"^#(\d+)\s+STATUS\s*$", re.I)

# 12/7 Pico 설정에 있던 값 (logs/pico_config_20261207_after_drag.txt) — 연기용
CL = {"1ml": 1.5, "2ml": 2.3, "5ml": 4.6}
Z = {"1ml": 1.0, "2ml": 12.0, "5ml": 19.5}
X_TOUCH = {"1ml": 11.4, "2ml": 11.7, "5ml": 11.5}
X_PARK, X_END, CL_REST, CL_OPEN, CELL_MM = 1.0, 16.0, 6.2, 10.4, L.RAIL_CELL_MM


class FakePico:
    def __init__(self):
        self._out: queue.Queue[bytes] = queue.Queue()
        self._lock = threading.Lock()
        self._tw: dict[str, tuple] = {}             # 값 → (처음, 끝, 시작 시각, 걸리는 시간)
        self._v = {"X": X_PARK, "Z": Z["1ml"], "CL": CL_REST, "RAIL": 0.0, "ROT": 0.0}
        self.jobs: list[str] = []
        self.cell = 0
        self.sv = 2
        self.homed = "XZCR"

    # ----- PicoLink가 쓰는 쪽 -----
    def read(self, n: int) -> bytes:
        try:
            return self._out.get(timeout=0.05)
        except queue.Empty:
            return b""

    def write(self, data: bytes):
        m = _STATUS.match(data.strip())
        if m:
            self._out.put(f"#{int(m.group(1))} {self.status_line()}\n".encode())

    def close(self):
        pass

    # ----- Director가 쓰는 쪽 -----
    def emit(self, line: str):
        self._out.put((line + "\n").encode())

    def move(self, key: str, to: float, dur: float):
        with self._lock:
            self._tw[key] = (self._get(key), to, time.monotonic(), max(dur, 1e-3))

    def job(self, name: str, on: bool):
        with self._lock:
            if on and name not in self.jobs:
                self.jobs.append(name)
            elif not on and name in self.jobs:
                self.jobs.remove(name)

    def _get(self, key: str) -> float:
        tw = self._tw.get(key)
        if tw:
            a, b, t0, d = tw
            k = min(1.0, (time.monotonic() - t0) / d)
            self._v[key] = a + (b - a) * k
            if k >= 1.0:
                del self._tw[key]
        return self._v[key]

    def status_line(self) -> str:
        with self._lock:
            st = "BUSY:" + "+".join(self.jobs) if self.jobs else "IDLE"
            v = {k: self._get(k) for k in self._v}
            return (f"OK STATUS ST={st} DOOR=0 HOMED={self.homed} X={v['X']:.2f} Z={v['Z']:.2f} CL={v['CL']:.2f} "
                    f"CELL={self.cell} RAIL={v['RAIL']:.1f} ROT={v['ROT']:.1f} SV={self.sv} SW=000 EN=AB LC=10 F=0.02 "
                    f"HALL=2551 HALLERR=0.00 TICK=9 LOOP=1040 WARN=- NOCAL=-")


class Director(threading.Thread):
    def __init__(self, cam: PhotoSource, pico: FakePico, photos: list[Path], seed: int = 7):
        super().__init__(name="director", daemon=True)
        self.cam, self.pico, self.photos = cam, pico, photos
        self.rng = random.Random(seed)
        self._halt = threading.Event()
        self.index: list[dict] = []
        self.empty_img = None

    def stop(self):
        self._halt.set()

    # ----- 사진 미리 판정 -----
    def _build(self):
        for p in self.photos:
            if self._halt.is_set():
                return
            try:
                img = load_photo(p)
                look = analyze(upright(img), already_upright=True)
            except Exception as e:
                log.warning("%s: %s", p.name, e)
                continue
            if look.state != "new" or look.size not in CL:
                continue
            self.index.append({"path": p, "size": look.size, "dot": look.dot, "deg": look.dot_deg,
                               "align": look.align_deg})
            if self.empty_img is None:              # 빈 퍽 사진은 없어서 첫 사진에서 앰플을 지워 만든다
                up = fake.empty(upright(img), look)
                self.empty_img = cv2.rotate(up, _UNROT[VC.ROTATE]) if VC.ROTATE in _UNROT else up
        log.info("사진 %d장 판정 끝", len(self.index))

    def _pick(self, size: str, kind: str) -> dict:
        same = [e for e in self.index if e["size"] == size] or self.index
        if kind == "good":
            c = [e for e in same if e["dot"] == "front" and abs(e["deg"]) <= 8]
        elif kind == "off":
            c = [e for e in same if e["dot"] == "front" and 14 <= abs(e["deg"]) <= 60]
        else:
            c = [e for e in same if e["dot"] != "front"]
        return self.rng.choice(c or same)

    def _sleep(self, s: float):
        self._halt.wait(s)

    # ----- 한 회차 -----
    def run(self):
        self._build()
        if not self.index:
            log.warning("쓸 사진이 없어 연기를 안 한다")
            return
        while not self._halt.is_set():
            self._round()

    def _round(self):
        P, cam = self.pico, self.cam
        sizes = ["2ml", "1ml", "5ml", "2ml", "5ml", "1ml"][: L.CRADLES]
        if self.empty_img is not None:
            cam.show(self.empty_img, 0.4)
        P.job("HOME", True)                     # 새 회차 (개수 · 시간이 지워진다)
        P.cell = 0
        P.move("RAIL", 0.0, 0.01)
        P.move("X", X_PARK, 0.6)
        P.move("CL", CL_REST, 0.6)
        self._sleep(1.6)
        P.job("HOME", False)
        self._sleep(1.4)

        n = len(sizes)
        for j in range(n + 2):                  # k6 (정렬)에서 k0 (파단)까지 두 칸
            if self._halt.is_set():
                return
            at_k6 = sizes[j] if j < n else None
            at_k0 = sizes[j - 2] if 0 <= j - 2 < n else None

            # 레일 한 칸
            P.job("RAIL", True)
            P.move("CL", CL_OPEN, 0.15)
            P.move("RAIL", (P.cell + 1) * CELL_MM, 0.55)
            if at_k6:
                first = self._pick(at_k6, "back" if j % 3 == 2 else "off")
                cam.show(first["path"], 0.5)
            elif self.empty_img is not None:
                cam.show(self.empty_img, 0.5)
            self._sleep(0.6)
            P.cell += 1
            P.move("CL", CL_REST, 0.15)
            self._sleep(0.2)
            P.job("RAIL", False)
            self._sleep(0.15)

            # k0 파단과 k6 정렬을 같이
            t0 = time.monotonic()
            plan: list[tuple[float, object]] = []
            if at_k0:
                touch = X_TOUCH[at_k0]
                push = (X_END - (touch - 1.0)) / 2.0            # 2 mm/s로 16 mm까지
                plan += [
                    (0.0, lambda: (P.job("BREAK", True), P.move("CL", CL[at_k0], 0.35),
                                   P.move("X", touch - 1.0, 0.95))),
                    (1.0, lambda: P.move("X", X_END, push)),
                    (1.0 + push, lambda: (P.emit("EV BREAK POS F=0.8"), P.move("X", X_PARK, 1.0),
                                          P.move("CL", CL_REST, 0.5))),
                    (2.0 + push, lambda: P.job("BREAK", False)),
                ]
            if at_k6:
                steps = [first]
                if first["dot"] != "front":                     # 뒤 · 없음 → 180° 돌려 다시 보고 → 한 번 더
                    steps.append(self._pick(at_k6, "off"))
                steps.append(self._pick(at_k6, "good"))
                t = 0.9                                         # 판정이 확정되기를 기다림
                for a, b in zip(steps, steps[1:]):
                    deg = a["align"] or 0.0
                    dur = 0.25 + abs(deg) / 400.0
                    plan += [
                        (t, lambda deg=deg, dur=dur, b=b: (P.job("ALIGN", True),
                                                             P.move("ROT", P._v["ROT"] + deg, dur),
                                                             cam.show(b["path"], dur))),
                        (t + dur + 0.05, lambda: P.job("ALIGN", False)),
                    ]
                    t += dur + 0.95
                plan.append((t, lambda: None))
            for at, fn in sorted(plan, key=lambda x: x[0]):
                self._sleep(max(0.0, t0 + at - time.monotonic()))
                if self._halt.is_set():
                    return
                fn()
            self._sleep(0.25)
        self._sleep(5.0)


def find_photos(root: Path) -> list[Path]:
    """vision/shots3 (원본, 저장소에 없을 수 있음) → 없으면 vision/v3/fixtures."""
    for d in (root / "vision" / "shots3", root / "vision" / "v3" / "fixtures"):
        ps = sorted(p for p in d.glob("*.jpg") if not p.name.startswith(("ruler", "test")))
        if ps:
            return ps
    return []
