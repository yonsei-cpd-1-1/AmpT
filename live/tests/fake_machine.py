"""순서 프로그램 시험용 가짜 기계 — Pico (ampt3 0.2의 답 모양)와 요람 · 앰플 · 카메라를 한데 묶은 것.

레일 위치 b mm일 때 m번 칸 요람의 앰플은 트랙에서  b − 칸 m + off  에 있다 (칸 = config.RAIL_CELL_MM, 요람 0이 k3 = 0, 파단 k0 = −3칸, 정렬 k6 = −5칸).
시간은 실제로 조금만 흘린다 (움직임마다 수 ms) — 버튼으로 끊는 시험을 하려고.
"""

from __future__ import annotations

import math
import queue
import random
import re
import threading
import time
from types import SimpleNamespace

from live import config as L

RANK = {"0": 0, "1": 1, "2": 2, "5": 3, "10": 4}
CELL, LAP = L.RAIL_CELL_MM, L.RAIL_LAP_MM
K0, K6 = -3 * CELL, -5 * CELL


def wrap(x: float) -> float:
    return (x + LAP / 2) % LAP - LAP / 2


class World:
    def __init__(self, cradles: dict[int, dict], seed: int = 1, k6_k0: float = 2 * CELL, cam: dict | None = None):
        """cradles: 칸 → {"off": mm, "size": "1ml"|None, "state": "new"|"opened", "ang": 점 각도 °,
        "loose": 처음 정렬 자리에 왔을 때 퍽이 클러치에 덜 붙어 안 도는 정도 (레일을 한쪽으로 갔다 돌아올 때마다 1씩 줄고
        0이면 돎), "reloose": 멀리서 정렬 자리에 다시 올 때마다 그 값으로, "seat_from": -1이면 앞으로 갔다 뒤로 돌아올
        때만 붙음 · +1이면 뒤로 갔다 앞으로 올 때만 (12/8 기계)}.
        k6_k0 = 실제 정렬 자리 → 파단 자리 거리. cam = {"ref": 사진 속 기준점 mm, "dir": ±1} — 주면 판정이 cx_mm을 내고
        shift_mm은 엉뚱한 기준 (사진 가운데)으로 낸다 (Pico에 저장한 기준점을 쓰는지 보려고)."""
        self.c = {m: dict(off=0.0, size=None, state="new", ang=0.0, **{}) | v for m, v in cradles.items()}
        self.k0 = K6 + k6_k0
        self.cam = cam
        self.b = 0.0
        self.rng = random.Random(seed)
        self.breaks: list[tuple[int, float, float]] = []     # (칸, 파단 자리에서 어긋남 mm, 그때 점 각도)
        self.dries: list[tuple[int, float, float]] = []      # BREAK … DRY 때 (같은 모양)
        self.crashes: list[str] = []
        self.clutch_miss = 0
        self.rot = dict(ratio=1.0, spread=0.0, dead=0.0)   # 퍽이 모터보다 덜 돎 (12/8)
        self.aligns = 0
        self.loose_aligns = 0                              # 퍽이 안 붙어 모터만 돈 ALIGN 수
        self.seats = 0                                     # 레일 앞뒤로 퍽이 붙은 수

    def at(self, m: int, station: float) -> float:
        """m번 칸 앰플이 station에서 얼마나 지나가 있는지 (+ = 앞)."""
        return wrap(self.b - CELL * m + self.c[m]["off"] - station)

    def nearest(self, station: float):
        m = min(self.c, key=lambda k: abs(self.at(k, station)))
        return m, self.at(m, station)

    def look(self):
        m, e = self.nearest(K6)
        a = self.c[m]
        if a["size"] is None or abs(e) > 24.0:
            return SimpleNamespace(state="empty", size=None, shift_mm=None, cx_mm=None, align_deg=None, edge=False, why="")
        e_seen = e + self.rng.uniform(-0.05, 0.05)
        if abs(e) > 8.0:                                     # 반원 자리 — 멀수록 사진의 거리가 덜 나온다
            e_seen *= 0.9
        cx, shift = None, e_seen
        if self.cam:                                         # 사진 속 가로 자리 (기준점 ref, 레일 + 때 dir 쪽으로)
            cx = self.cam["ref"] + self.cam["dir"] * e_seen
            shift = cx - 37.7                                # 판정 쪽 기준은 사진 가운데 (틀린 값)
        if a["state"] == "opened":
            return SimpleNamespace(state="opened", size=a["size"], shift_mm=shift, cx_mm=cx, align_deg=None, edge=False, why="")
        ang = wrap360(a["ang"])
        if abs(ang) <= 75:
            dot, deg = "front", ang + self.rng.uniform(-3.0, 3.0)
        else:
            dot, deg = ("back" if abs(ang) >= 105 else "none"), None
        return SimpleNamespace(state="new", size=a["size"], shift_mm=shift, cx_mm=cx, dot=dot, dot_deg=deg,
                               align_deg=None, edge=abs(e) > 17.0, why="")


def wrap360(a: float) -> float:
    return (a + 180.0) % 360.0 - 180.0


class FakeAmpt:
    """PicoLink의 transport. fw2=False면 0.1처럼 군다 (GET fast 없음, RAIL의 보정을 못 읽고 무시)."""

    def __init__(self, world: World, fw2: bool = True, step_s: float = 0.002):
        self.w, self.fw2, self.step_s = world, fw2, step_s
        self._out: queue.Queue[bytes] = queue.Queue()
        self._lock = threading.Lock()
        self.homed = False
        self.stopped = "DOOR"                # 리드가 없으니 켜지면 문 열림으로 멈춰 있다
        self.door_ignore = False
        self.fast = False
        self.cell, self.trim = 0, 0.0
        self.z = "10"
        self.servo = "2"
        self.x_out = self.cl_closed = False
        self.cfg = {"cam_ref": None, "cam_dir": 0, "k6_k0": None}   # Pico에 저장된 값 (None = 빈칸)
        self.busy: str | None = None
        self._abort = threading.Event()
        self.history: list[str] = []
        self.emit("READY ampt3 0.2 SAVED=23 NOCAL=- STOPPED=DOOR (HELP)")

    # ----- transport -----
    def read(self, n: int) -> bytes:
        try:
            return self._out.get(timeout=0.01)
        except queue.Empty:
            return b""

    def write(self, data: bytes):
        m = re.match(rb"^#(\d+)\s+(.*)$", data.strip())
        tag, cmd = int(m.group(1)), m.group(2).decode()
        self.history.append(cmd)
        threading.Thread(target=self._do, args=(tag, cmd), daemon=True).start()

    def close(self):
        pass

    def emit(self, line: str):
        self._out.put((line + "\n").encode())

    def jog_rail(self, mm: float):
        """관리자 웹에서 레일을 손으로 돌림 (JOG rail) — 칸 번호는 그대로, 자리만."""
        self.trim += mm
        self.w.b += mm

    def reboot(self):
        self._abort.set()
        self.homed, self.stopped, self.door_ignore, self.fast = False, "DOOR", False, False
        self.emit("READY ampt3 0.2 SAVED=23 NOCAL=- STOPPED=DOOR (HELP)")

    # ----- 명령 -----
    def _reply(self, tag: int, body: str):
        flags = (" !DOOR_IGNORE" if self.door_ignore else "") + (" !FAST" if self.fast else "")
        self.emit(f"#{tag} {body}{flags if body.startswith('OK') else ''}")

    def _sleep(self, steps: int) -> bool:
        """움직이는 동안. STOP이면 False."""
        for _ in range(max(1, steps)):
            if self._abort.wait(self.step_s):
                return False
        return True

    def _do(self, tag: int, cmd: str):
        v = cmd.split()
        op = v[0].upper()
        R = lambda body: self._reply(tag, body)
        if op == "STATUS":
            st = f"STOPPED:{self.stopped}" if self.stopped else f"BUSY:{self.busy}" if self.busy else "IDLE"
            return R(f"OK STATUS ST={st} DOOR=1 HOMED={'XZCR' if self.homed else '-'} X=1.00 Z=1.00 CL=6.20 "
                     f"CELL={self.cell} RAIL={self.w.b:.1f} ROT=0.0 SV=2 SW=000 EN=AB LC=10 F=0.02 HALL=2551 "
                     f"HALLERR=0.00 TICK=9 LOOP=1040 WARN={'DOOR_IGNORE' if self.door_ignore else '-'} NOCAL=-")
        if op == "STOP":
            self._abort.set()
            self.stopped = "STOP"
            return R("OK STOP")
        if op == "SET":
            if v[1] == "door_ignore":
                self.door_ignore = v[2] == "1"
                return R(f"OK SET door_ignore = {v[2]} (저장 안 됨)")
            if v[1] == "fast":
                if not self.fw2:
                    return R("ERR ARG 모르는 이름 fast")
                self.fast = v[2] == "1"
                return R(f"OK SET fast = {v[2]} (저장 안 됨)")
            return R("ERR ARG")
        if op == "GET":
            vals = {"x_park": 7, "cl_rest": 6.2, "cl_open": 10.4}
            if v[1] == "fast" and self.fw2:
                return R(f"OK GET fast = {int(self.fast)}")
            if v[1] in self.cfg and self.fw2:
                x = self.cfg[v[1]]
                return R(f"OK GET {v[1]} = {'빈칸' if x is None else f'{x:g}'}")     # 펌웨어와 같은 모양
            if v[1] in vals:
                return R(f"OK GET {v[1]} = {vals[v[1]]:g}")
            return R(f"ERR ARG 모르는 이름 {v[1]}")
        if op == "RESUME":
            if not self.door_ignore:
                return R("ERR LOCK DOOR")
            self.stopped = None
            self._abort.clear()
            return R("OK RESUME NOTHOMED=-")
        if self.stopped:
            return R(f"ERR STOPPED {self.stopped}")
        with self._lock:
            if self.busy:
                return R(f"ERR BUSY {self.busy}")
            self.busy = op
        try:
            R(self._job(op, v))
        finally:
            self.busy = None

    def _job(self, op: str, v: list[str]) -> str:
        w = self.w
        if op == "HOME":
            if len(v) > 1:
                if v[1] == "x":
                    self.x_out = False
                if v[1] == "cl":
                    self.cl_closed = False
                return "OK HOME" if self._sleep(3) else "ERR STOP"
            if not self._sleep(10):
                return "ERR STOP"
            self.homed, self.cell, self.trim, self.z, self.servo = True, 0, 0.0, "10", "2"
            self.x_out = self.cl_closed = False
            w.b = 0.0
            return "OK HOME HALLW=8.6 HALLBASE=2130"
        if op == "GO":
            if v[1] == "x":
                self.x_out = False
            if v[1] == "cl":
                self.cl_closed = False
            return f"OK GO" if self._sleep(2) else "ERR STOP"
        if not self.homed:
            return "ERR NOTHOMED"
        if op == "ZSET":
            if self.x_out or self.cl_closed:
                return "ERR LOCK X"
            if not self._sleep(3):
                return "ERR STOP"
            self.z = v[1]
            return f"OK ZSET Z=1.00"
        if op == "SERVO":
            self.servo = v[1]
            return "OK SERVO"
        if op == "ALIGN":
            m, e = w.nearest(K6)
            if not self._sleep(2):
                return "ERR STOP"
            w.aligns += 1
            if abs(e) <= 1.0 and w.c[m]["size"] and w.c[m].get("loose", 0) > 0:
                w.loose_aligns += 1                              # 퍽이 클러치 자석에 덜 붙음 — 모터만 돎
            elif abs(e) <= 1.0 and w.c[m]["size"]:
                cmd = float(v[1])
                r = max(0.0, w.rot["ratio"] + w.rng.uniform(-w.rot["spread"], w.rot["spread"]))
                got = max(0.0, abs(cmd) * r - w.rot["dead"])
                from vision.v3 import config as VC
                w.c[m]["ang"] = wrap360(w.c[m]["ang"] + math.copysign(got, cmd) * VC.ALIGN_SIGN)
            else:
                w.clutch_miss += 1
            return "OK ALIGN"
        if op == "RAIL":
            n, size = int(v[1]), (v[2] if len(v) > 2 else "10")
            if self.x_out:
                return "ERR LOCK X"
            if self.cl_closed:
                return "ERR LOCK CLAMP"
            if RANK[size] > RANK[self.z]:
                return "ERR LOCK Z"
            has_trim = self.fw2 and len(v) > 3
            self.cell += n
            if has_trim:
                self.trim = float(v[3])
            elif n > 0:
                self.trim = 0.0
            target, b0 = self.cell * CELL + self.trim, w.b
            steps = max(1, int(abs(target - b0) / 6.0))
            for i in range(1, steps + 1):
                if not self._sleep(1):
                    return "ERR STOP"
                w.b = b0 + (target - b0) * i / steps
                for m, a in w.c.items():                         # 파단 자리를 지나는 앰플이 Z보다 큰가
                    if a["size"] and abs(w.at(m, w.k0)) < 17.0 and RANK[a["size"][:-2]] > RANK[self.z]:
                        w.crashes.append(f"칸 {m} {a['size']} — Z는 {self.z}")
            w.b = target
            m6, e6 = w.nearest(K6)                               # 정렬 자리의 요람: 클러치 자석에 붙었나
            if abs(e6) < 15.0:
                a6 = w.c[m6]
                d = target - b0
                if abs(d) > 30.0:                                # 멀리서 새로 왔다
                    a6["loose"], a6["_out"] = a6.get("reloose", a6.get("loose", 0)), 0
                elif abs(d) > 2.5 and not a6.get("_out"):        # 헐거움보다 크게 한쪽으로 벗어남
                    a6["_out"] = 1 if d > 0 else -1
                elif a6.get("_out") and d * a6["_out"] < 0:      # 벗어났다 반대로 돌아옴 → 다가가는 쪽에서 자석에 붙음
                    came = -a6["_out"]                           # +1 = 뒤에서 앞으로 다가옴 · -1 = 앞에서 뒤로
                    a6["_out"] = 0
                    need = a6.get("seat_from", 0)                # 0 = 어느 쪽이든 · +1 = 뒤에서 와야 · -1 = 앞에서 와야
                    if a6.get("loose", 0) > 0 and need in (0, came):
                        a6["loose"] -= 1
                        w.seats += 1
            return f"OK RAIL CELL={self.cell} CRADLE={(3 + self.cell) % 8}" + (f" TRIM={self.trim:.2f}" if has_trim else "")
        if op == "BREAK":
            size = v[1]
            dry = self.fw2 and len(v) > 2 and v[2].upper() == "DRY"     # 0.1은 뒤 글자를 무시하고 진짜로 깬다
            if self.fw2 and len(v) > 2 and not dry:
                return "ERR ARG BREAK <1|2|5|10> [DRY]"
            if self.z != size:
                return "ERR LOCK Z"
            if self.servo != size:
                return "ERR LOCK SERVO"
            if self.x_out or self.cl_closed:
                return "ERR LOCK X"
            self.x_out = self.cl_closed = True
            if not self._sleep(6):
                return "ERR STOP"
            self.x_out = False
            self.cl_closed = False
            m, e = w.nearest(w.k0)
            a = w.c[m]
            if dry:
                if a["size"]:
                    w.dries.append((m, e, a["ang"]))
                return f"OK BREAK DRY X=7.00"
            if a["size"] and a["state"] == "new" and abs(e) < 2.0:
                a["state"] = "opened"
                w.breaks.append((m, e, a["ang"]))
                self.emit("EV BREAK POS F=0.8")
            return "OK BREAK POS F=0.8 X=4.60 TOUCH=1 SEEN=-" if self.fast else "OK BREAK F=30.0 X=0.50"
        return f"ERR ARG {op}"
