"""순서 프로그램 — 버튼 · 토글로 기계를 돌린다 (12/8, D-127 · D-128 · Q-104).

    python3 -m live --pico /dev/serial0 --seq

하는 일
- Pico가 켜질 때마다 `SET door_ignore 1` · `RESUME` (시연은 앞문을 열고 한다, D-127)
- 켠 뒤 첫 누름 = `HOME` (요람을 비우고 — Z가 맨 아래까지 내려간다)
- 연속 + 짧게 = 4칸 돌림 (넣기 · 꺼내기) / 연속 + 길게 = 넣은 앰플을 한 번씩 다 깨고 멈춤 / 단발 = 누를 때마다 하나
- 도는 중 버튼 = 바로 `STOP` → 길게 누르면 이어서. 도는 중 토글을 단발로 = 지금 앰플까지 하고 멈춤
- 시험 순환 (D-132, `tools/live.sh dry on`): 깨지 않고 (`BREAK <크기> DRY` = 잡고 닿기 직전까지만) 멈출 때까지
  계속 돈다. 두 바퀴째부터는 정렬 전에 점을 일부러 흩뜨려 정렬도 매번 시험한다. 끝내기 = 토글을 단발로
  (멈춰 있으면 단발로 두고 길게 → 지금 앰플까지 하고 멈춤)

앰플 하나 (요람이 칸 자리에서 어긋나 있어도 되게, Q-104)
 1. 정렬 자리 (k6, 클러치 위)에 조금 못 미치게 보낸다
 2. 사진 → 빈 · 열림이면 건너뜀. 새 앰플이면 기준선에서 어긋난 양 e
 3. e만큼 더 보내 정렬 자리에 세우고 다시 찍는다 (지나쳤으면 더 물러났다가 앞으로)
 4. 점을 푸셔 쪽으로 돌린다 (`ALIGN`, 돌릴 때마다 다시 찍음)
 5. 정확히 k6_k0 − (남은 e)만큼 보내 파단 자리에 세우고 `ZSET` · `SERVO` · `BREAK`
기준점 (사진 속 '정렬 자리에 정확히 선 앰플'의 가로 자리) · 방향 · k6_k0은 관리자 웹 '앰플 기준점'에서 정해
Pico에 저장한다 (`GET cam_ref` · `cam_dir` · `k6_k0`, D-131). 빈칸이면 vision/v3/config.py · live/config.py 값.

레일 위치는 '칸 × 55.5 + 보정 mm'으로 Pico에 보낸다 (`RAIL <칸> <크기> <보정>`, 펌웨어 0.2).
펌웨어 0.1이면 보정을 못 보내므로 칸 자리로만 간다 (사진은 빈 · 크기 · 점만 쓴다).
칸 번호: 자석 요람 = 0, 그 뒤를 따라오는 칸이 1 … 7. 레일 위치 b mm일 때 n번 칸은
  정렬 자리에  b ≡ 55.5 (n + 3),  파단 자리에  b ≡ 55.5 (n + 5)   (mod 444, 펌웨어 0.2.2 — config.RAIL_LAP_MM)  − 그 요람의 어긋남 (+ = 칸 자리보다 앞에 달림)
"""

from __future__ import annotations

import logging
import math
import os
import queue
import random
import threading
import time

from . import config as L
from vision.v3.align import AlignState, Slip, next_turn

from .pico import PicoGone

log = logging.getLogger("live.seq")

CELL, LAP = L.RAIL_CELL_MM, L.RAIL_LAP_MM
RANK = {"0": 0, "1": 1, "2": 2, "5": 3, "10": 4}
SIZE = {"1ml": "1", "2ml": "2", "5ml": "5", "10ml": "10"}
MODE_KO = {"cont": "연속", "single": "단발"}


class Paused(Exception):
    """STOP으로 멈춤."""


class Fault(Exception):
    """Pico가 명령을 거절했거나 작업이 오류로 끝남."""


class AlignPause(Paused):
    """점을 앞으로 못 돌려 멈춤 (SEQ_ALIGN_FAIL = pause)."""


class DryUnknown(Fault):
    """BREAK … DRY를 모르는 펌웨어가 진짜로 깼다."""


def field(reply: str, key: str) -> str | None:
    for tok in reply.split():
        if tok.startswith(key + "="):
            return tok[len(key) + 1:]
    return None


def bigger(a: str, b: str) -> str:
    return a if RANK[a] >= RANK[b] else b


class Sequencer(threading.Thread):
    def __init__(self, hub, pico, look_fn=None, wait=None):
        super().__init__(name="seq", daemon=True)
        self.hub, self.pico, self.look_fn = hub, pico, look_fn
        self.state, self.text, self.mode = "boot", "기계 연결을 기다리는 중", "cont"
        self.cell, self.trim = 0, 0.0
        self.zsize = "10"
        self.fw2 = False                 # 펌웨어 0.2 (빠른 모드 · RAIL 보정)
        self.cal = {"cam_ref": None, "cam_dir": 0, "k6_k0": None}   # Pico에 저장된 기준 (관리자 웹 '앰플 기준점')
        self.fast = False
        self.dry = bool(L.SEQ_DRY)       # 시험 순환: 깨지 않고 멈출 때까지 돈다 (D-132)
        self.lap = 0                     # 시험 순환 바퀴 (0부터)
        self.lap_did = False             # 이번 바퀴에 앰플을 하나라도 했나
        self.n_dry = 0
        self.park = {"x": None, "cl_rest": None, "cl_open": None}
        self.slot: dict[int, dict] = {}
        self.visited: set[int] = set()
        self.cur: dict | None = None     # 지금 하던 앰플 (멈췄다 이을 때)
        self.rail_pending: str | None = None   # 끊긴 레일 이동의 크기 (RAIL 0으로 마저 간다)
        self.n_ok = self.n_fail = self.n_seen = 0
        self.n_skip = 0                  # 점을 앞으로 못 돌려 안 깨고 넘긴 수
        self.slip = self._load_slip()            # 퍽 ÷ 모터 회전 비율 (배운 값)
        self.log: list[str] = []
        self._evq: queue.Queue = queue.Queue()
        self._stop_req = False
        self._finish = False
        self.one = False
        self._ready_n = -1
        self._halt = threading.Event()
        self._wait = wait or (lambda s: self._halt.wait(s))
        self._reset_slots()

    def stop(self):
        self._halt.set()

    # ---------- 바깥에서 (버튼 스레드 · 도구 쪽) ----------
    def on_input(self, kind: str, val=None):
        if kind == "mode":
            self.mode = val
            if self.state == "run" and val == "single":
                self._finish = True
            self._say()
            return
        if kind == "dry":                                   # 시험 순환 켜고 끄기 — 준비 · 원점 전에서만
            if self.state in ("run", "homing", "moving", "pause"):
                self._note("시험 순환은 멈춰 있을 때 (준비) 바꾼다")
                return
            self.dry = bool(val)
            self._note(f"시험 순환 {'켬' if self.dry else '끔'}")
            return self._ready() if self.state == "ready" else self._say()
        if self.state in ("run", "homing", "moving"):      # 도는 중의 누름 = 바로 멈춤
            self._stop_req = True
            self.pico.post("STOP")
            self._note("버튼 → STOP")
            return
        self._evq.put(kind)

    def snapshot(self) -> dict:
        return {"state": self.state, "mode": self.mode, "text": self.text, "pos": round(self.pos, 2),
                "cell": self.cell, "trim": round(self.trim, 2), "z": self.zsize, "fw2": self.fw2, "fast": self.fast,
                "ok": self.n_ok, "fail": self.n_fail, "seen": self.n_seen, "skip": self.n_skip,
                "dry": self.dry, "lap": self.lap, "n_dry": self.n_dry,
                "cal": dict(self.cal), "rot_ratio": round(self.slip.ratio, 3), "rot_seen": list(self.slip.seen),
                "slots": {n: dict(v) for n, v in self.slot.items()}, "log": self.log[-30:]}

    # ---------- 알림 ----------
    def _say(self, state: str | None = None, text: str | None = None):
        if state is not None:
            self.state = state
        if text is not None:
            self.text = text
        self.hub.state({"t": "seq", "ts": round(self.hub.ts(), 3), "state": self.state, "mode": self.mode,
                        "text": self.text, "ok": self.n_ok, "fail": self.n_fail, "seen": self.n_seen, "skip": self.n_skip,
                        "dry": self.dry, "lap": self.lap, "n_dry": self.n_dry})

    def _note(self, s: str):
        log.info("%s", s)
        self.log = (self.log + [f"{time.strftime('%H:%M:%S')} {s}"])[-200:]

    # ---------- Pico ----------
    def _raw(self, cmd: str, timeout: float) -> str:
        r = self.pico.request(cmd, timeout)
        self._note(f"{cmd} → {r}")
        return r

    def _cmd(self, cmd: str, timeout: float = 15.0) -> str:
        if self._stop_req:
            raise Paused(cmd)
        r = self._raw(cmd, timeout)
        if r.startswith("OK"):
            return r
        if self._stop_req or r.startswith("ERR STOP"):       # ERR STOP (돌던 작업) · ERR STOPPED STOP (정지 상태)
            raise Paused(cmd)
        raise Fault(f"{cmd} → {r}")

    @property
    def pos(self) -> float:
        return self.cell * CELL + self.trim

    def _reset_slots(self):
        self.slot = {n: {"st": None, "size": None, "off": float(L.SEQ_SLOT_OFF.get(n, 0.0)), "dry_n": 0}
                     for n in L.SEQ_SLOTS}
        self.visited = set()
        self.cur = None

    # ---------- 배운 회전 비율 ----------
    @staticmethod
    def _load_slip() -> Slip:
        slip = Slip()
        if L.SEQ_SLIP_FILE:
            import os
            try:
                with open(os.path.expanduser(L.SEQ_SLIP_FILE)) as f:
                    v = float(f.read().strip())
                lo, hi = __import__("vision.v3.config", fromlist=["x"]).ROT_RATIO_RANGE
                if lo <= v <= hi:
                    slip.ratio = v
            except (OSError, ValueError):
                pass
        return slip

    def _save_slip(self):
        if not L.SEQ_SLIP_FILE:
            return
        import os
        try:
            with open(os.path.expanduser(L.SEQ_SLIP_FILE), "w") as f:
                f.write(f"{self.slip.ratio:.3f}\n")
        except OSError:
            pass

    # ---------- 주 루프 ----------
    def run(self):
        self._say()
        while not self._halt.is_set():
            try:
                self._step()
            except PicoGone as e:
                self._note(f"Pico 답 없음: {e}")
                self._ready_n = -1
                self._say("boot", "기계가 답하지 않습니다")
                self._wait(1.0)
            except Exception as e:           # 여기서 죽으면 버튼이 먹통이 된다
                log.exception("순서 프로그램")
                self._say("error", f"프로그램 오류: {e}")
                self._wait(1.0)

    def _event(self, timeout: float = 0.2):
        try:
            return self._evq.get(timeout=timeout)
        except queue.Empty:
            return None

    def _drain(self):
        while self._event(0) is not None:
            pass

    def _step(self):
        if self.pico.link != "ok":
            if self.state != "boot":
                self._ready_n = -1
                self._say("boot", "기계 연결을 기다리는 중")
            self._wait(0.3)
            return
        if self.state == "boot" or self.pico.ready_n != self._ready_n:
            return self._setup()
        ev = self._event()
        if ev is None:
            return
        if self.state in ("nohome", "error"):
            return self._home()
        if self.state == "pause":
            if ev == "long":
                self._resume()
            return
        if self.state != "ready":
            return
        st = self._sync()                                        # 기다리는 동안 손으로 움직였을 수 있다
        if "R" not in st.get("homed", ""):
            return self._say("nohome", "원점이 풀렸습니다 — 요람을 비우고 버튼을 누르면 원점부터")
        self._load_cal()
        if self.mode == "single":
            self._run(one=True)
        elif ev == "long":
            self._run(one=False)
        else:
            self._rotate4()

    # ---------- 켜질 때 ----------
    def _setup(self):
        self._ready_n = self.pico.ready_n
        self._stop_req = self._finish = False
        self.rail_pending = None
        self._raw("SET door_ignore 1", 5)                       # 시연은 앞문을 열고 한다 (D-127)
        self._raw("RESUME", 5)
        self.fw2 = self._raw("GET fast", 5).startswith("OK")
        if self.fw2:
            self._raw("SET fast 0", 8)
        self.fast = False
        for key, name in (("x", "x_park"), ("cl_rest", "cl_rest"), ("cl_open", "cl_open")):
            self.park[key] = self._get_num(name)
        self._load_cal()
        st = self._sync()
        if all(c in st.get("homed", "") for c in "XZCR") and st.get("st") == "IDLE":
            self.zsize = "0"                                     # Z 높이를 모른다 → 첫 이동 전에 올린다
            self._reset_slots()
            self._drain()
            self._ready()
        else:
            self._drain()
            self._say("nohome", "원점 전 — 요람을 비우고 버튼을 누르면 원점을 잡습니다")

    def _get_num(self, name: str) -> float | None:
        """GET 이름 → 숫자. 빈칸 · 없는 이름 (옛 펌웨어)이면 None."""
        r = self._raw(f"GET {name}", 5)
        try:
            return float(r.split("=")[1].split()[0]) if r.startswith("OK") else None
        except (IndexError, ValueError):
            return None

    def _load_cal(self):
        """관리자 웹에서 정해 Pico에 저장한 기준 (없으면 vision · live config 값)."""
        self.cal["cam_ref"] = self._get_num("cam_ref")
        d = self._get_num("cam_dir")
        self.cal["cam_dir"] = int(d) if d in (-1.0, 1.0) else 0
        self.cal["k6_k0"] = self._get_num("k6_k0")

    def _k6_to_k0(self) -> float:
        return self.cal["k6_k0"] if self.cal["k6_k0"] is not None else L.K6_TO_K0_MM

    def _shift(self, lk) -> float | None:
        """기준점에서 어긋난 양 (+ = 파단 자리 쪽으로 더 가 있음). 기준점이 저장돼 있으면 그것으로 다시 계산한다."""
        ref, d = self.cal["cam_ref"], self.cal["cam_dir"]
        cx = getattr(lk, "cx_mm", None)
        if ref is not None and cx is not None:
            from vision.v3 import config as VC
            return (d or VC.SHIFT_SIGN) * (cx - ref)
        return lk.shift_mm

    def _sync(self):
        """레일 자리를 Pico에서 다시 읽는다 (관리자 웹 · 터미널에서 손으로 움직였을 수 있다).
        STATUS의 RAIL은 0.1 mm까지라 그보다 크게 다를 때만 바꾼다 (보낸 보정값을 그대로 두려고)."""
        st = self._status()
        if "R" in st.get("homed", "") and st.get("cell") is not None and st.get("rail") is not None:
            cell, rail = int(st["cell"]), float(st["rail"])
            if cell != self.cell or abs(rail - self.pos) > 0.15:
                if abs(rail - self.pos) > 0.15:
                    self._note(f"레일이 손으로 움직였음: {self.pos:.1f} → {rail:.1f} mm")
                self.cell, self.trim = cell, rail - cell * CELL
        return st

    def _status(self) -> dict:
        from .pico import parse_line
        return parse_line(self.pico.request("STATUS", 5))

    def _ready(self, extra: str = ""):
        self._say("ready", f"준비 · {MODE_KO[self.mode]}" + (" · 시험 순환 (안 깸)" if self.dry else "") +
                  (f" — {extra}" if extra else ""))

    # ---------- 원점 ----------
    def _home(self):
        self._stop_req = False
        self._say("homing", "원점 잡는 중")
        try:
            self._cmd("RESUME", 5)
            self._cmd("HOME", 150)
        except Paused:
            self._raw("RESUME", 5)
            self._stop_req = False
            self._drain()
            return self._say("nohome", "원점 잡기를 멈췄습니다 — 버튼을 누르면 다시")
        except Fault as e:
            self._drain()
            return self._say("error", f"원점 실패 ({self._short(e)}) — 버튼을 누르면 다시")
        self.cell, self.trim, self.zsize = 0, 0.0, "10"
        self.rail_pending = None
        self.n_ok = self.n_fail = self.n_seen = self.n_skip = 0
        self._reset_slots()
        self._drain()
        self._ready()

    @staticmethod
    def _short(e) -> str:
        s = str(e)
        return s.split("→", 1)[1].strip() if "→" in s else s

    # ---------- 움직임 ----------
    def _zset(self, size: str):
        self._cmd(f"ZSET {size}", 60)
        self.zsize = size

    def _rail_to(self, target: float, size: str):
        """레일을 위치 target (mm, 원점부터)으로. size = 이 이동으로 파단 자리를 지나는 가장 큰 앰플."""
        if RANK[size] > RANK[self.zsize]:
            self._zset(size)
        cell = max(self.cell, int(math.floor(target / CELL + 0.5)))
        trim = target - cell * CELL
        if not self.fw2:
            trim = 0.0
        if abs(trim) > 27.9:
            raise Fault(f"레일 보정 {trim:.1f} mm가 한도 밖")
        n = cell - self.cell
        if n == 0 and abs(trim - self.trim) < 0.02:
            return
        cmd = f"RAIL {n} {size} {trim:.2f}" if self.fw2 else f"RAIL {n} {size}"
        if self._stop_req:
            raise Paused(cmd)
        r = self._raw(cmd, 40)
        if r.startswith("OK"):
            self.cell, self.trim = cell, trim
            return
        if r.startswith("ERR STOP") and not r.startswith("ERR STOPPED"):    # 가다가 끊김 — Pico의 칸 번호는 이미 바뀌었다
            self.cell, self.trim = cell, trim
            self.rail_pending = size
            raise Paused(cmd)
        if self._stop_req or r.startswith("ERR STOPPED"):
            raise Paused(cmd)
        raise Fault(f"{cmd} → {r}")

    def _k6_target(self, n: int) -> float:
        """n번 칸이 정렬 자리에 오는 레일 위치 중, 지금 자리에서 20 mm 뒤보다 앞에 있는 가장 가까운 것."""
        base = CELL * (n + 3) - self.slot[n]["off"]          # 요람이 앞에 달렸으면 (+) 레일은 그만큼 덜 가야 정렬 자리
        return base + LAP * math.ceil((self.pos - 20.0 - base) / LAP)

    def _pass_size(self, b0: float, b1: float, skip: int | None = None) -> str:
        """레일이 b0 → b1로 가는 동안 파단 자리 앞뒤를 지나는 앰플 중 가장 큰 크기 ('0' = 없음)."""
        lo, hi = min(b0, b1) - L.SEQ_K0_WINDOW_MM, max(b0, b1) + L.SEQ_K0_WINDOW_MM
        out = "0"
        for m, s in self.slot.items():
            if m == skip or s["st"] == "empty":
                continue
            c = CELL * (m + 5) - s["off"]
            j = math.ceil((lo - c) / LAP)
            if c + LAP * j < hi:
                out = bigger(out, s["size"] or L.SEQ_MAX_SIZE)
        return out

    def _look(self):
        if self.look_fn is None:
            raise Fault("카메라가 없음")
        self._wait(0)                       # (시험에서 시간을 흘린다)
        lk = self.look_fn()
        if lk is None:
            raise Fault("카메라 사진이 오지 않음")
        return lk

    def _look_new(self):
        """정렬 중 다시 찍기 — 새 앰플로 판정될 때까지 두 번. 안 되면 None."""
        for _ in range(2):
            lk = self._look()
            if lk.state == "new" and self._shift(lk) is not None:
                return lk
        return None

    def _jiggle(self, k: int):
        """퍽 붙이기: 레일을 j mm 비켰다가 제자리로 — 다시 다가가며 요람이 클러치 자석에 붙는다 (12/8 박도울).
        홀수 번째는 뒤로 갔다 앞으로, 짝수 번째는 앞으로 갔다 뒤로 (12/8 박도울 "뒤로만 보내는데, 앞으로도 보내봐야지").
        벨트가 헐거워 (2 mm 넘음) 조금 움직여서는 요람이 안 움직이므로 j는 그보다 크게, 한 쌍마다 더 크게 (뒤 5 · 8 · 11, 앞은 5까지)."""
        here = self.pos
        j = L.SEQ_JIGGLE_MM + L.SEQ_JIGGLE_STEP_MM * ((k - 1) // 2)
        way = -1.0 if k % 2 else 1.0
        if way > 0:                                           # 앞으로는 크게 안 간다 — 홀 자석을 한 번 더 지나 ERR HALL (12/8)
            j = min(j, L.SEQ_JIGGLE_FWD_MAX_MM)
        if self.fw2:                                          # 보정 한도 (±28) 안에서
            j = min(j, self.trim + 27.0) if way < 0 else min(j, 27.0 - self.trim)
        if j < 1.0:
            self._note("퍽 붙이기 건너뜀 (레일 보정 한도)")
            return
        there = here + way * j
        self._rail_to(there, self._pass_size(here, there))
        self._rail_to(here, self._pass_size(there, here))

    # ---------- 4칸 돌림 ----------
    def _rotate4(self):
        self._stop_req = False
        self._say("moving", "4칸 돌리는 중")
        try:
            self._cmd("RESUME", 5)
            self._rail_to(self.pos + 4 * CELL, L.SEQ_MAX_SIZE)
        except Paused:
            return self._pause("멈춤")
        except Fault as e:
            return self._pause(f"오류: {self._short(e)}")
        self._reset_marks()
        self._drain()
        self._ready()

    def _reset_marks(self):
        """앰플을 넣고 뺐을 수 있다 → 본 것을 잊는다 (요람의 어긋남은 기억)."""
        for s in self.slot.values():
            s["st"], s["size"] = None, None
        self.visited = set()
        self.cur = None

    # ---------- 연속 · 단발 ----------
    def _run(self, one: bool):
        if self.dry and not self.fw2:
            return self._ready("시험 순환은 펌웨어 0.2부터 (지금 펌웨어는 DRY를 몰라 진짜로 깸)")
        self._stop_req = self._finish = False
        if not one or len(self.visited) >= len(self.slot):
            self._reset_marks()
            if not one:
                self.n_ok = self.n_fail = self.n_seen = self.n_skip = 0
                self.lap, self.n_dry = 0, 0
        self.lap_did = False
        self.one = one
        self._loop()

    def _loop(self):
        one = self.one
        self._say("run", ("시험 순환 · " if self.dry else "") + f"{MODE_KO['single' if one else 'cont']} 시작")
        try:
            self._cmd("RESUME", 5)
            if self.rail_pending is not None:                    # 끊긴 레일 이동을 마저
                size, self.rail_pending = self.rail_pending, None
                self._cmd(f"RAIL 0 {size}", 40)
            if self.fw2 and L.SEQ_FAST and not self.fast:
                self._cmd("SET fast 1", 5)
                self.fast = True
            did = False
            while not self._halt.is_set():
                c = self.cur
                if c is None:
                    left = [n for n in self.slot if n not in self.visited]
                    if not left:
                        if self.dry and not one and not self._finish and self.lap_did:
                            self.visited = set()                 # 시험 순환: 멈출 때까지 다음 바퀴 (본 크기 · 어긋남은 기억)
                            self.lap += 1
                            self.lap_did = False
                            self._note(f"시험 순환 {self.lap + 1}바퀴째")
                            continue
                        break
                    n = min(left, key=self._k6_target)
                    c = self.cur = {"n": n, "phase": "k6", "size": None, "e": 0.0}
                if c["phase"] == "k6":
                    found = self._at_k6(c) if L.SEQ_LOOK else self._blind(c)
                    if not found:
                        self.visited.add(c["n"])
                        self.cur = None
                        continue
                    c["phase"] = "go"
                if c["phase"] == "go":
                    self._to_k0(c)
                    c["phase"] = "k0"
                self._break(c)
                self.visited.add(c["n"])
                self.cur = None
                did = self.lap_did = True
                if one or self._finish:
                    break
            self._end(did)
        except AlignPause as e:
            self._pause(f"{e} — 퍽을 손으로 돌려 점을 앞으로")
        except Paused:
            self._pause("멈춤")
        except DryUnknown as e:                                  # 이어 가면 진짜로 깨니 여기서 끝낸다
            self.cur, self.rail_pending = None, None
            self._end(True, warn=str(e))
        except Fault as e:
            c = self.cur
            if c is not None and c["phase"] == "k0":             # 깨다가 난 오류 → 그 앰플은 실패로 두고 넘어간다
                self.slot[c["n"]]["st"] = "fail"
                self.visited.add(c["n"])
                self.n_fail += 1
                self.cur = None
            self._pause(f"오류: {self._short(e)}")

    def _end(self, did: bool, warn: str = ""):
        if self.fast:
            try:
                self._cmd("SET fast 0", 8)                       # 클램프가 쉬는 자리로 돌아간다
                self._wait(L.SEQ_FAST_OFF_S)                     # (답은 바로 오고 클램프는 그 뒤에 움직인다)
            except (Paused, Fault):
                pass
            self.fast = False
        self._drain()
        if warn:
            self._ready(warn)
        elif self.dry:
            self._ready(f"시험 순환 끝 · {self.lap + 1}바퀴 · {self.n_dry}번" + (f" · 정렬 못 해 넘김 {self.n_skip}" if self.n_skip else "")
                        if did else "돌릴 앰플이 없습니다")
        elif self.one and not did:
            self._ready("깰 앰플이 없습니다")
        elif self.one:
            self._ready(f"{self.n_ok}개 열림")
        else:
            self._ready(f"끝 · {self.n_ok}개 열림" + (f" · 실패 {self.n_fail}" if self.n_fail else "")
                        + (f" · 정렬 못 해 넘김 {self.n_skip}" if self.n_skip else ""))

    def _pause(self, why: str):
        self._drain()
        self._say("pause", f"{why} — 길게 누르면 이어서")

    def _resume(self):
        self._stop_req = False
        if self.mode == "single":                               # 멈춘 사이 토글을 단발로 = 지금 앰플까지 하고 멈춤
            self._finish = True
        self._say("run", "이어서")
        try:
            r = self._raw("RESUME", 5)
            nh = field(r, "NOTHOMED") or "-"
            if "z" in nh or "rail" in nh:
                self.cur, self.rail_pending = None, None
                return self._say("error", "원점이 풀렸습니다 — 요람을 비우고 버튼을 누르면 원점부터")
            for ax in ("x", "cl"):
                if ax in nh.split(","):
                    self._cmd(f"HOME {ax}", 60)
            if self.park["x"] is not None:
                self._cmd(f"GO x {self.park['x']:g}", 30)
            else:
                self._cmd("HOME x", 60)
            cl = self.park["cl_open" if self.fast else "cl_rest"]
            if cl is not None:
                self._cmd(f"GO cl {cl:g}", 30)
            else:
                self._cmd("HOME cl", 60)
        except Paused:
            return self._pause("멈춤")
        except Fault as e:
            return self._pause(f"오류: {self._short(e)}")
        self._loop()

    # ---------- 앰플 하나 ----------
    def _status_text(self, c: dict, what: str):
        if self.dry:
            return self._say(text=f"시험 순환 {self.lap + 1}바퀴 · {what}" + (f" ({self.n_dry}번 잡음)" if self.n_dry else ""))
        self._say(text=f"{MODE_KO['single' if self.one else 'cont']} · {what}" +
                       (f" ({self.n_ok}개 열림)" if self.n_ok else ""))

    def _at_k6(self, c: dict) -> bool:
        """정렬 자리에 세우고 점을 돌린다. 새 앰플이 아니면 False."""
        n, s = c["n"], self.slot[c["n"]]
        self._status_text(c, "앰플 확인")
        t = self._k6_target(n) - L.SEQ_SHORT_MM
        if t > self.pos + 0.5:
            self._rail_to(t, self._pass_size(self.pos, t))
        lk, unknown = None, 0
        for i in range(L.SEQ_FINE_TRIES + 1):
            lk = self._look()
            if lk.state == "empty":
                s["st"] = "empty"
                return False
            if lk.state == "opened":
                s["st"], s["size"] = "opened", SIZE.get(lk.size)
                return False
            if lk.state != "new" or lk.size not in SIZE or self._shift(lk) is None:
                unknown += 1
                if unknown >= 2:
                    s["st"], s["size"] = "unknown", None
                    self._note(f"칸 {n}: 판정 못 함 ({getattr(lk, 'why', '')})")
                    return False
                continue
            s["st"], s["size"] = "new", SIZE[lk.size]
            e = self._shift(lk)
            if not self.fw2 or (abs(e) <= L.SEQ_TOL_MM and not lk.edge) or i == L.SEQ_FINE_TRIES:
                break
            if lk.edge:                                          # 잘려 보임 → 가운데 쪽으로 크게 옮겨 다시
                e = math.copysign(max(abs(e), 8.0), e)
            self._status_text(c, "자리 맞춤")
            want = self.pos - e                                  # 레일을 d 보내면 사진의 앰플도 d만큼 간다
            if e > 0:                                            # 지나쳤다 → 더 물러났다가 앞으로
                self._rail_to(want - L.SEQ_BACK_MM, self._pass_size(self.pos, want - L.SEQ_BACK_MM))
            self._rail_to(want, self._pass_size(self.pos, want))
        self.n_seen += 1
        if L.SEQ_ALIGN:
            if self.dry and L.SEQ_DRY_SCRAMBLE_DEG and s.get("dry_n", 0) > 0:
                lk = self._scramble(c, lk)
            # 퍽이 모터보다 덜 돈다 (12/8) → 필요한 각도 ÷ 배운 비율만큼 돌리고, 다시 찍어 맞을 때까지.
            # 돌렸는데 점이 그대로면 퍽이 클러치 자석에 덜 붙은 것 → 레일을 앞뒤로 움직여 붙인 뒤 다시 (12/8 박도울)
            self._status_text(c, "점 정렬")
            st = AlignState()
            act = "turn"
            while True:
                act, deg = next_turn(lk, st, self.slip)
                if act == "jiggle":
                    self._status_text(c, f"퍽 붙이기 {st.jiggles}번째")
                    self._jiggle(st.jiggles)
                elif act == "turn":
                    try:
                        self._cmd(f"ALIGN {deg:.1f}", 20)
                    except Fault as ex:                          # 회전이 안 되면 (방향 빈칸 등)
                        self._note(f"정렬 안 됨: {ex}")
                        act = "giveup"
                        break
                    if st.fixes + st.searches >= 2:
                        self._status_text(c, f"점 정렬 {st.fixes + st.searches + 1}번째")
                else:
                    break
                nxt = self._look_new()
                if nxt is None:                                  # 두 번 찍어도 판정 못 함 — 점이 어디 있는지 모른다
                    act = "lost"
                    break
                lk = nxt
            self._save_slip()
            self._note(f"칸 {n} 정렬 {act} · 사진 {st.shots}장 · 붙이기 {st.jiggles} · 회전 비율 {self.slip.ratio:.2f}"
                       + (" — ALIGN_SIGN이 반대인 듯" if act == "sign" else ""))
            if act in ("giveup", "sign", "lost", "nodot") and L.SEQ_ALIGN_FAIL != "break":   # 점을 못 찾아도 깨지 않음 (12/8 박도울)
                if L.SEQ_ALIGN_FAIL == "pause":
                    raise AlignPause(f"칸 {n} 점을 앞으로 못 돌림")
                s["st"] = "noalign"
                self.n_skip += 1
                self._note(f"칸 {n}: 점을 앞으로 못 돌려 안 깨고 넘어감")
                return False
        c["size"], c["e"] = SIZE[lk.size], float(self._shift(lk)) if self.fw2 else 0.0
        # 이 요람의 어긋남을 기억한다 (다음 바퀴에 바로 근처로 간다)
        base = CELL * (n + 3)
        s["off"] = -((self.pos - c["e"] - base + LAP / 2) % LAP - LAP / 2)
        return True

    def _scramble(self, c: dict, lk):
        """시험 순환: 이미 맞춰 본 앰플은 점을 일부러 흩뜨려 정렬도 매번 시험한다."""
        lo, hi = L.SEQ_DRY_SCRAMBLE_DEG
        deg = random.uniform(lo, hi) * random.choice((-1.0, 1.0))
        self._status_text(c, "점 흩뜨리기")
        try:
            self._cmd(f"ALIGN {deg:.1f}", 20)
        except Fault as ex:
            self._note(f"흩뜨리기 건너뜀: {ex}")
            return lk
        for _ in range(2):
            nxt = self._look()
            if nxt.state == "new" and self._shift(nxt) is not None:
                return nxt
        self._note(f"칸 {c['n']}: 흩뜨린 뒤 사진 판정 못 함 — 흩뜨리기 전 사진으로 정렬")
        return lk

    def _blind(self, c: dict) -> bool:
        """카메라 없이: 칸 자리 (+ 적어 둔 어긋남)로만 보낸다."""
        n, s = c["n"], self.slot[c["n"]]
        s["st"], s["size"] = "new", L.SEQ_BLIND_SIZE
        c["size"], c["e"] = L.SEQ_BLIND_SIZE, 0.0
        c["t"] = self._k6_target(n) + self._k6_to_k0()       # 정렬 자리에 서지 않고 바로 파단 자리로
        self.n_seen += 1
        return True

    def _to_k0(self, c: dict):
        self._status_text(c, "파단 자리로")
        if "t" not in c:                                         # 멈췄다 이어도 같은 자리로 (두 번 더하지 않게)
            c["t"] = self.pos + self._k6_to_k0() - c["e"]
        t = c["t"]
        self._rail_to(t, bigger(c["size"], self._pass_size(self.pos, t, skip=c["n"])))

    def _break(self, c: dict):
        size = c["size"]
        self._status_text(c, f"{size} mL 파단")
        if self.rail_pending is not None:
            sz, self.rail_pending = self.rail_pending, None
            self._cmd(f"RAIL 0 {sz}", 40)
        if self.zsize != size:
            self._zset(size)
        self._cmd(f"SERVO {size}", 20)
        if self._stop_req:
            raise Paused("BREAK")
        s = self.slot[c["n"]]
        if self.dry:
            return self._dry_break(size, s)
        r = self._raw(f"BREAK {size}", 60)
        if r.startswith("OK"):
            s["st"] = "broken"
            self.n_ok += 1
        elif r.startswith("ERR NOBREAK"):                        # 안 깨짐 — 기계는 제자리로 돌아와 있다
            s["st"] = "fail"
            self.n_fail += 1
        elif self._stop_req or r.startswith("ERR STOP"):
            raise Paused("BREAK")
        else:
            raise Fault(f"BREAK {size} → {r}")
        self._say()


    def _dry_break(self, size: str, s: dict):
        """시험 순환: 같은 조건으로 잡고 닿기 직전까지 다가갔다가 물러난다 (밀지 않음)."""
        r = self._raw(f"BREAK {size} DRY", 60)
        if r.startswith("OK BREAK DRY"):
            s["st"] = "dry"
            s["dry_n"] = s.get("dry_n", 0) + 1
            self.n_dry += 1
            return self._say()
        if r.startswith("OK"):                                   # DRY를 모르는 펌웨어 — 진짜로 깼다
            s["st"] = "broken"
            self.n_ok += 1
            self.dry = False
            raise DryUnknown("펌웨어가 DRY를 몰라 진짜로 깼습니다 — 시험 순환을 껐습니다 (펌웨어 0.2 굽기)")
        if self._stop_req or r.startswith("ERR STOP"):
            raise Paused("BREAK")
        raise Fault(f"BREAK {size} DRY → {r}")


def camera_look(store):
    """레일이 멈춘 뒤 노출을 시작한 첫 사진을 판정한다. SEQ_SAVE_DIR이 있으면 원본을 남긴다 (원인 볼 때)."""
    from vision.v3.look import analyze, upright

    keep = os.path.expanduser(L.SEQ_SAVE_DIR) if getattr(L, "SEQ_SAVE_DIR", None) else None
    n = [0]

    def save(img, name):
        try:
            import cv2
            os.makedirs(keep, exist_ok=True)
            cv2.imwrite(os.path.join(keep, name), img)
            old = sorted(os.listdir(keep))
            for x in old[:max(0, len(old) - L.SEQ_SAVE_KEEP)]:
                os.remove(os.path.join(keep, x))
        except Exception:                   # 사진 남기기가 순서 프로그램을 멈추게 하지 않는다
            pass

    def fn():
        f = store.wait_after(time.monotonic_ns() + int(L.SEQ_SETTLE_S * 1e9), timeout=3.0)
        if f is None:
            return None
        lk = analyze(upright(f.img), already_upright=True)
        if keep:
            n[0] += 1
            deg = "" if lk.dot_deg is None else f"{lk.dot_deg:+.0f}"
            name = f"{time.strftime('%m%d_%H%M%S')}_{n[0]:04d}_{lk.size or lk.state}_{lk.dot}{deg}.jpg"
            threading.Thread(target=save, args=(f.img, name), daemon=True).start()
        return lk

    return fn
