"""순서 프로그램 시험 — 가짜 기계 (fake_machine.py)로 버튼부터 파단까지.  .venv/bin/python -m pytest live/tests/test_seq.py"""

import asyncio
import threading
import time

import pytest

from live import config as L
from live.pico import PicoLink
from live.seq import Sequencer
from vision.v3 import config as VC

from .fake_machine import K6, FakeAmpt, World


class Hub:
    def __init__(self):
        self.msgs, self.t0 = [], time.monotonic()

    def ts(self, t=None):
        return (time.monotonic() if t is None else t) - self.t0

    def state(self, m):
        self.msgs.append(m)

    def event(self, m):
        pass


class Rig:
    def __init__(self, cradles, slots=None, fw2=True, look=True, monkeypatch=None, **cfg):
        monkeypatch.setattr(L, "SEQ_SLOTS", tuple(slots if slots is not None else sorted(cradles)))
        monkeypatch.setattr(L, "SEQ_SLOT_OFF", cfg.pop("slot_off", {}))
        monkeypatch.setattr(L, "SEQ_LOOK", look)
        monkeypatch.setattr(L, "POLL_IDLE_S", 0.02)
        monkeypatch.setattr(L, "POLL_BUSY_S", 0.02)
        monkeypatch.setattr(L, "SEQ_SLIP_FILE", None)
        rot = cfg.pop("rot", None)
        for k, v in cfg.items():
            monkeypatch.setattr(L, k, v)
        self.w = World(cradles)
        if rot:
            self.w.rot.update(rot)
        self.fake = FakeAmpt(self.w, fw2=fw2)
        self.hub = Hub()
        self.pico = PicoLink(self.hub, transport=self.fake, poll=True)
        self.seq = Sequencer(self.hub, self.pico, look_fn=self.w.look)
        self.pico.start()
        self.seq.start()

    def until(self, state, timeout=20.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.seq.state == state:
                return
            time.sleep(0.005)
        raise AssertionError(f"{state}가 안 됨 — 지금 {self.seq.state}: {self.seq.text}\n" + "\n".join(self.seq.log[-25:]))

    def press(self, kind="short"):
        self.seq.on_input(kind)

    def go(self, kind="long", timeout=20.0):
        """누르고 → 움직이기 시작한 뒤 → 다시 준비가 될 때까지."""
        self.press(kind)
        end = time.monotonic() + 2.0
        while self.seq.state == "ready" and time.monotonic() < end:
            time.sleep(0.002)
        self.until("ready", timeout)

    def home(self):
        self.until("nohome")
        self.press()
        self.until("ready")

    def close(self):
        self.seq.stop()
        self.pico.stop()


@pytest.fixture
def rig(monkeypatch):
    made = []

    def make(cradles, **kw):
        r = Rig(cradles, monkeypatch=monkeypatch, **kw)
        made.append(r)
        return r

    yield make
    for r in made:
        r.close()


FOUR = {0: dict(off=3.1, size="1ml", ang=40), 2: dict(off=-4.4, size="1ml", ang=-120),
        4: dict(off=6.0, size="1ml", ang=5), 6: dict(off=-1.2, size="1ml", ang=170)}


def test_boot_sets_door_ignore_and_first_press_homes(rig):
    r = rig(FOUR)
    r.until("nohome")
    assert r.fake.door_ignore and not r.fake.stopped
    assert "HOME" not in r.fake.history
    r.press()
    r.until("ready")
    assert r.fake.homed and r.seq.mode == "cont"


def test_continuous_four_uneven_cradles(rig):
    """손으로 달아 어긋난 요람 넷 — 전부 정렬 자리에 세워 돌리고, 파단 자리에 ±0.3 mm 안으로."""
    r = rig(FOUR)
    r.home()
    r.go("long")
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6], r.seq.log[-20:]
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks
    assert all(abs(a) <= VC.ALIGN_OK_DEG + 4 for _, _, a in r.w.breaks), r.w.breaks       # 점이 푸셔 쪽 (판정 ±30 + 사진 잡음)
    assert r.w.clutch_miss == 0                                            # 정렬 자리에 세운 뒤에만 돌렸다
    assert not r.w.crashes
    assert r.seq.n_ok == 4 and "4개" in r.seq.text
    assert not r.fake.fast                                                 # 끝나면 빠른 모드를 끈다
    assert r.w.b <= L.RAIL_LAP_MM + 2 * L.RAIL_CELL_MM + 60                                         # 한 바퀴 남짓


def test_all_eight_slots_scanned_with_empty_and_opened(rig):
    """쓰는 칸을 안 알려 줘도 (8칸 전부) — 빈 요람 · 열린 앰플 · 요람 없는 칸은 건너뛴다."""
    cr = {0: dict(off=2.0, size="2ml"), 1: dict(off=-3.0, size=None), 3: dict(off=5.0, size="1ml", state="opened"),
          6: dict(off=-6.5, size="5ml", ang=90)}
    r = rig(cr, slots=range(8))
    r.home()
    r.go("long")
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 6]
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks)
    assert not r.w.crashes, r.w.crashes                                    # 크기가 섞여도 Z가 먼저 올라가 있다
    assert r.seq.slot[1]["st"] == "empty" and r.seq.slot[3]["st"] == "opened"


def test_mixed_sizes_never_pass_under_low_gantry(rig):
    cr = {0: dict(off=1.0, size="1ml"), 2: dict(off=-2.0, size="5ml"), 4: dict(off=0.5, size="2ml"),
          6: dict(off=4.0, size="1ml")}
    r = rig(cr)
    r.home()
    r.go("long")
    assert len(r.w.breaks) == 4 and not r.w.crashes, (r.w.breaks, r.w.crashes)


def test_far_off_cradle_is_walked_in(rig):
    """15 mm 어긋난 요람 (반원 자리라 사진 거리가 덜 나옴) — 몇 번 나눠 다가가 맞춘다."""
    cr = {0: dict(off=-15.0, size="1ml"), 4: dict(off=12.0, size="1ml")}
    r = rig(cr)
    r.home()
    r.go("long")
    assert len(r.w.breaks) == 2 and all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks


def test_button_during_run_stops_and_long_press_resumes(rig):
    r = rig(FOUR)
    r.home()
    r.press("long")
    r.until("run", 2)
    while not r.w.breaks:                       # 첫 앰플을 깬 뒤 아무 때나 누른다
        time.sleep(0.002)
    time.sleep(0.02)
    r.press("short")
    r.until("pause")
    assert r.fake.stopped == "STOP"
    n = len(r.w.breaks)
    time.sleep(0.1)
    assert len(r.w.breaks) == n                 # 멈춘 동안 아무것도 안 한다
    r.press("short")                            # 짧게는 안 이어짐
    time.sleep(0.1)
    assert r.seq.state == "pause"
    r.go("long")
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6]
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks
    assert not r.w.crashes


@pytest.mark.parametrize("delay", [0.0, 0.01, 0.03, 0.05, 0.08, 0.12, 0.2])
def test_stop_at_any_moment_never_loses_or_double_moves(rig, delay):
    r = rig(FOUR)
    r.home()
    r.press("long")
    r.until("run", 2)
    time.sleep(delay)
    r.press("short")
    r.until("pause")
    r.go("long")
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6], (delay, r.seq.log[-30:])
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks


def test_single_mode_one_per_press(rig):
    r = rig(FOUR)
    r.home()
    r.seq.on_input("mode", "single")
    for k in range(1, 5):
        r.go("short")
        assert len(r.w.breaks) == k
    r.go("short")                               # 다 깬 뒤 — 한 바퀴 다시 보지만 전부 열려 있다
    assert len(r.w.breaks) == 4 and "없습니다" in r.seq.text


def test_toggle_to_single_finishes_current_then_stops(rig):
    r = rig(FOUR)
    r.home()
    r.press("long")
    r.until("run", 2)
    r.seq.on_input("mode", "single")
    r.until("ready")
    assert len(r.w.breaks) == 1


def test_short_press_in_cont_rotates_four_cells(rig):
    r = rig(FOUR)
    r.home()
    r.go("short")
    assert abs(r.w.b - 4 * L.RAIL_CELL_MM) < 0.01 and not r.w.breaks


def test_pico_reboot_goes_back_to_unhomed(rig):
    r = rig(FOUR)
    r.home()
    r.fake.reboot()
    r.until("nohome")
    assert r.fake.door_ignore and not r.fake.stopped


def test_firmware_01_runs_on_the_grid(rig):
    """0.1 (빠른 모드 · RAIL 보정 없음): 칸 자리로만 — 어긋남이 없는 요람이면 그대로 된다."""
    cr = {0: dict(size="1ml"), 2: dict(size="1ml", ang=60), 4: dict(size="1ml"), 6: dict(size="1ml")}
    r = rig(cr, fw2=False)
    r.home()
    r.go("long")
    assert len(r.w.breaks) == 4 and all(abs(e) < 0.01 for _, e, _ in r.w.breaks)
    assert not any(c.startswith("SET fast") for c in r.fake.history)
    assert all(len(c.split()) == 3 for c in r.fake.history if c.startswith("RAIL"))


def test_blind_mode_uses_written_offsets(rig):
    r = rig(FOUR, look=False, slot_off={0: 3.1, 2: -4.4, 4: 6.0, 6: -1.2})
    r.home()
    r.go("long")
    assert len(r.w.breaks) == 4 and all(abs(e) <= 0.05 for _, e, _ in r.w.breaks), r.w.breaks


# ---------- 카메라 · 도구 쪽 ----------

def test_camera_look_takes_a_frame_exposed_after_the_stop(monkeypatch):
    import cv2
    from pathlib import Path
    from live.frames import FrameStore
    from live.seq import camera_look

    monkeypatch.setattr(L, "SEQ_SETTLE_S", 0.05)
    img = cv2.imread(str(Path(__file__).resolve().parents[2] / "vision" / "v3" / "fixtures" / "1ml_dot_02.jpg"))
    store = FrameStore()
    store.put(img[:, ::-1].copy())                       # 멈추기 전의 사진 (뒤집은 것) — 이것을 쓰면 안 된다
    threading.Timer(0.12, lambda: store.put(img)).start()
    lk = camera_look(store)()
    assert lk is not None and lk.state == "new" and lk.size == "1ml" and lk.shift_mm is not None


def test_tool_endpoints_press_mode_and_raw_command(rig):
    from aiohttp import ClientSession, web
    from live.inputs import Inputs
    from live.web import tool_app

    r = rig(FOUR)
    r.until("nohome")
    inputs = Inputs(r.seq.on_input, reader=None)

    async def go():
        runner = web.AppRunner(tool_app(r.hub, None, r.pico, None, None, r.seq, inputs))
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        out = {}
        async with ClientSession() as s:
            async with s.post(f"http://127.0.0.1:{port}/seq/press/short") as resp:
                out["press"] = await resp.json()
            for _ in range(400):
                if r.seq.state == "ready":
                    break
                await asyncio.sleep(0.01)
            async with s.post(f"http://127.0.0.1:{port}/seq/mode/single") as resp:
                out["mode"] = await resp.json()
            async with s.post(f"http://127.0.0.1:{port}/pico", params={"c": "GET x_park", "t": "5"}) as resp:
                out["pico"] = await resp.json()
            async with s.get(f"http://127.0.0.1:{port}/seq") as resp:
                out["seq"] = await resp.json()
        await runner.cleanup()
        return out

    out = asyncio.run(go())
    assert out["press"]["ok"] and out["mode"]["mode"] == "single"
    assert out["pico"]["reply"].startswith("OK GET x_park")
    assert out["seq"]["state"] == "ready" and out["seq"]["mode"] == "single" and r.fake.homed
    assert any(m.get("t") == "seq" and m.get("state") == "homing" for m in r.hub.msgs)


def test_long_press_fires_while_held_and_short_on_release():
    from live.inputs import Inputs

    class Reader:
        period = 0.002
        def __init__(self):
            self.b = self.t = False
        def read(self):
            return self.b, self.t

    got, rd = [], Reader()
    inp = Inputs(lambda *a: got.append(a), reader=rd, long_s=0.15)
    inp.start()
    time.sleep(0.05)
    assert got == [("mode", "single" if L.TOGGLE_CONT_CLOSED else "cont")]
    rd.b = True; time.sleep(0.06); rd.b = False; time.sleep(0.06)           # 짧게
    assert got[-1] == ("short",)
    rd.b = True; time.sleep(0.25)                                            # 누른 채 → 길게가 먼저 온다
    assert got[-1] == ("long",)
    rd.b = False; time.sleep(0.06)
    assert got.count(("long",)) == 1 and got.count(("short",)) == 1          # 뗄 때 짧게가 또 오지 않는다
    rd.b = True; time.sleep(0.01); rd.b = False; time.sleep(0.05)            # 10 ms 떨림은 무시
    assert got.count(("short",)) == 1
    rd.t = True; time.sleep(0.03)
    assert got[-1] == ("mode", "cont" if L.TOGGLE_CONT_CLOSED else "single")
    inp.stop()


@pytest.mark.parametrize("ratio, spread", [(0.5, 0.15), (0.3, 0.08), (0.9, 0.2)])
def test_slipping_puck_is_aligned_by_looking_again(rig, ratio, spread):
    """12/8 박도울: 정렬 모터를 90° 돌려도 요람은 45°쯤만 돎 — 다시 찍으며 더 돌려 맞춘다."""
    r = rig(FOUR, rot=dict(ratio=ratio, spread=spread, dead=2.0))
    r.home()
    r.go("long", timeout=40)
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6], r.seq.log[-30:]
    assert all(abs(a) <= VC.ALIGN_OK_DEG + 4 for _, _, a in r.w.breaks), (r.w.breaks, r.seq.slip.ratio)
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks)
    assert abs(r.seq.slip.ratio - ratio) <= max(0.15, spread + 0.05), r.seq.slip.ratio
    assert r.w.aligns <= 4 * 4, r.w.aligns                     # 앰플마다 평균 네 번 안쪽


def test_slip_ratio_survives_restart(rig, tmp_path, monkeypatch):
    r = rig(FOUR, rot=dict(ratio=0.3, spread=0.0))
    monkeypatch.setattr(L, "SEQ_SLIP_FILE", str(tmp_path / "ratio"))
    r.home()
    r.go("long", timeout=40)
    assert abs(float((tmp_path / "ratio").read_text()) - 0.3) < 0.1
    assert abs(Sequencer._load_slip().ratio - 0.3) < 0.1


# ---------- 앰플 기준점 (Pico에 저장, D-131) · 손으로 돌린 레일 ----------

def test_reference_point_and_distance_from_pico(rig):
    """사진 판정의 shift_mm은 틀린 기준 (사진 가운데) — Pico에 저장한 cam_ref · cam_dir · k6_k0으로 맞춘다."""
    r = rig(FOUR)
    r.w.cam = {"ref": 41.3, "dir": -1}
    r.w.k0 = K6 + 113.6                                    # 실제 정렬 자리 → 파단 자리 (live/config 111과 다름)
    r.fake.cfg.update(cam_ref=41.3, cam_dir=-1, k6_k0=113.6)
    r.home()
    r.go("long", timeout=30)
    assert r.seq.cal == {"cam_ref": 41.3, "cam_dir": -1, "k6_k0": 113.6}
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6], r.seq.log[-30:]
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks


def test_reference_point_saved_while_ready_is_picked_up(rig):
    """준비 상태에서 관리자 웹으로 기준점을 바꿔 저장 → 다음 누름부터 그 값."""
    r = rig(FOUR)
    r.home()
    r.w.cam = {"ref": 30.0, "dir": 1}
    r.fake.cfg.update(cam_ref=30.0, cam_dir=1)
    r.go("long", timeout=30)
    assert r.seq.cal["cam_ref"] == 30.0 and len(r.w.breaks) == 4
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks


def test_rail_jogged_by_hand_while_ready(rig):
    """준비 상태에서 관리자 웹으로 레일을 40 mm 돌려 놓아도 (카메라 시야 밖) — STATUS로 자리를 다시 읽는다."""
    r = rig(FOUR)
    r.home()
    r.fake.jog_rail(40.0)
    r.go("long", timeout=30)
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6], r.seq.log[-30:]
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks
    assert any("손으로 움직였음" in s for s in r.seq.log)


# ---------- 시험 순환 (안 깨고 계속, D-132) ----------

def _dry_until(r, n, timeout=60.0):
    end = time.monotonic() + timeout
    while len(r.w.dries) < n and time.monotonic() < end:
        assert r.seq.state in ("run", "ready"), (r.seq.state, r.seq.text, r.seq.log[-20:])
        time.sleep(0.005)
    assert len(r.w.dries) >= n, (len(r.w.dries), r.seq.text, r.seq.log[-20:])


def test_dry_loop_runs_laps_until_toggled_to_single(rig):
    r = rig(FOUR, rot=dict(ratio=0.5, spread=0.1, dead=2.0))
    r.home()
    r.seq.on_input("dry", True)
    assert r.seq.dry and "시험 순환" in r.seq.text
    r.press("long")
    r.until("run", 2)
    _dry_until(r, 4 * 3 + 1)                                   # 세 바퀴 넘게
    assert r.seq.state == "run" and r.seq.lap >= 3
    r.seq.on_input("mode", "single")                           # 끝내기 = 단발로
    r.until("ready", 20)
    assert not r.w.breaks and all(a["state"] == "new" for a in r.w.c.values())   # 하나도 안 깸
    assert not any(c.startswith("BREAK") and not c.endswith("DRY") for c in r.fake.history)
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.dries), r.w.dries
    assert all(abs(a) <= VC.ALIGN_OK_DEG + 4 for _, _, a in r.w.dries), r.w.dries          # 매번 점이 푸셔 쪽
    assert r.seq.n_dry == len(r.w.dries) and "시험 순환 끝" in r.seq.text
    assert not r.w.crashes and r.w.clutch_miss == 0


def test_dry_scrambles_dot_from_second_lap(rig):
    """두 바퀴째부터는 정렬 전에 점을 흩뜨린다 → 정렬이 매번 실제로 돈다."""
    r = rig(FOUR, rot=dict(ratio=0.5, spread=0.0))
    r.home()
    r.seq.on_input("dry", True)
    r.press("long")
    r.until("run", 2)
    _dry_until(r, 4)
    a1 = r.w.aligns
    _dry_until(r, 8)
    r.seq.on_input("mode", "single")
    r.until("ready", 20)
    lap2 = [c for c in r.fake.history if c.startswith("ALIGN")][a1:]
    assert len(lap2) >= 8, lap2                                # 흩뜨리기 + 다시 맞추기, 앰플마다
    assert all(abs(a) <= VC.ALIGN_OK_DEG + 4 for _, _, a in r.w.dries), r.w.dries


def test_dry_stop_and_resume_keeps_looping(rig):
    r = rig(FOUR)
    r.home()
    r.seq.on_input("dry", True)
    r.press("long")
    r.until("run", 2)
    _dry_until(r, 5)
    r.press("short")
    r.until("pause")
    r.seq.on_input("dry", False)                               # 멈춘 동안은 못 바꿈 (이어 가면 진짜로 깰 수 있으니)
    assert r.seq.dry
    r.press("long")
    r.until("run", 2)
    n = len(r.w.dries)
    _dry_until(r, n + 5)
    r.seq.on_input("mode", "single")
    r.until("ready", 20)
    assert not r.w.breaks


def test_dry_refused_on_firmware_01(rig):
    """0.1은 BREAK 뒤 글자를 무시하고 진짜로 깬다 → 시험 순환을 시작하지 않는다."""
    cr = {0: dict(size="1ml"), 2: dict(size="1ml")}
    r = rig(cr, fw2=False)
    r.home()
    r.seq.on_input("dry", True)
    r.go("long")
    assert not r.w.breaks and not r.w.dries and "0.2" in r.seq.text
    assert not any(c.startswith("BREAK") for c in r.fake.history)


def test_dry_toggle_by_tool_endpoint(rig):
    from aiohttp import ClientSession, web
    from live.inputs import Inputs
    from live.web import tool_app

    r = rig(FOUR)
    r.home()
    inputs = Inputs(r.seq.on_input, reader=None)

    async def go():
        runner = web.AppRunner(tool_app(r.hub, None, r.pico, None, None, r.seq, inputs))
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        async with ClientSession() as s:
            async with s.post(f"http://127.0.0.1:{port}/seq/dry/on") as resp:
                on = await resp.json()
            async with s.get(f"http://127.0.0.1:{port}/seq") as resp:
                snap = await resp.json()
            async with s.post(f"http://127.0.0.1:{port}/seq/dry/off") as resp:
                off = await resp.json()
        await runner.cleanup()
        return on, snap, off

    on, snap, off = asyncio.run(go())
    assert on["dry"] is True and "시험 순환" in on["text"] and snap["dry"] is True
    assert off["dry"] is False and "시험 순환" not in off["text"]


# ---------- 퍽이 클러치 자석에 덜 붙음 (12/8 박도울) ----------

def test_loose_puck_is_seated_by_moving_rail_back_and_forth(rig):
    """카메라는 기준점에 왔다는데 요람이 클러치 자석에 덜 붙어 퍽이 안 돎 → 레일을 뒤로 갔다 앞으로 와서 붙이고 다시 돌린다."""
    cr = {0: dict(off=3.1, size="1ml", ang=60, loose=1), 2: dict(off=-4.4, size="1ml", ang=-50, loose=2),
          4: dict(off=6.0, size="1ml", ang=-70), 6: dict(off=-1.2, size="1ml", ang=45, loose=3)}
    r = rig(cr, rot=dict(ratio=0.5, spread=0.1, dead=2.0))
    r.home()
    r.go("long", timeout=40)
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6], r.seq.log[-30:]
    assert all(abs(a) <= VC.ALIGN_OK_DEG + 4 for _, _, a in r.w.breaks), r.w.breaks
    assert all(abs(e) <= 0.3 for _, e, _ in r.w.breaks), r.w.breaks
    assert r.w.seats == 1 + 2 + 3 and r.w.loose_aligns >= 3, (r.w.seats, r.w.loose_aligns)
    assert r.seq.slip.ratio >= 0.35, r.seq.slip.ratio              # 안 돈 것으로 비율을 깎지 않았다
    assert any("퍽 붙이기" in t for t in r.seq.log) or r.w.seats > 0
    assert not r.w.crashes and r.seq.n_skip == 0


def test_puck_that_seats_only_from_the_front_is_seated_by_moving_rail_forward(rig):
    """12/8 기계: 뒤로 갔다 와서는 안 붙는 퍽 — 앞으로도 갔다 와 본다 (박도울 "앞으로도 보내봐야지")."""
    cr = {0: dict(off=3.1, size="1ml", ang=60, loose=1, seat_from=-1), 2: dict(off=-4.4, size="2ml", ang=-50),
          4: dict(off=6.0, size="1ml", ang=-70), 6: dict(off=-1.2, size="1ml", ang=45, loose=2, seat_from=-1)}
    r = rig(cr, rot=dict(ratio=0.5, spread=0.1, dead=2.0))
    r.home()
    r.go("long", timeout=60)
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2, 4, 6], r.seq.log[-30:]
    assert all(abs(a) <= VC.ALIGN_OK_DEG + 4 for _, _, a in r.w.breaks), r.w.breaks
    assert r.w.seats == 1 + 2 and r.seq.n_skip == 0, (r.w.seats, r.seq.n_skip)
    assert not r.w.crashes


def test_puck_that_never_seats_is_skipped_not_broken(rig):
    """붙이기를 다 해도 안 돌면 점이 앞으로 안 온 채 깨지 않는다 — 그 앰플만 남기고 나머지는 깸 (SEQ_ALIGN_FAIL = skip)."""
    cr = {0: dict(off=3.1, size="1ml", ang=60), 2: dict(off=-4.4, size="1ml", ang=-50, loose=99, reloose=99),
          4: dict(off=6.0, size="1ml", ang=-70), 6: dict(off=-1.2, size="1ml", ang=45)}
    r = rig(cr, rot=dict(ratio=0.5, spread=0.0))
    r.home()
    r.go("long", timeout=60)
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 4, 6], r.seq.log[-30:]
    assert r.w.c[2]["state"] == "new" and r.seq.slot[2]["st"] == "noalign"
    assert r.seq.n_skip == 1 and "정렬 못 해 넘김 1" in r.seq.text, r.seq.text
    assert not r.w.crashes


def test_puck_that_never_seats_pauses_when_asked(rig):
    """SEQ_ALIGN_FAIL = pause: 멈추고 기다림 → 손으로 돌린 (여기선 붙인) 뒤 길게 누르면 다시 정렬부터."""
    cr = {0: dict(off=3.1, size="1ml", ang=60, loose=99, reloose=99), 2: dict(off=-4.4, size="1ml", ang=-50)}
    r = rig(cr, SEQ_ALIGN_FAIL="pause", rot=dict(ratio=0.5, spread=0.0))
    r.home()
    r.press("long")
    r.until("pause", 40)
    assert "점을 앞으로 못 돌림" in r.seq.text and not r.w.breaks
    r.w.c[0]["loose"] = r.w.c[0]["reloose"] = 0                   # 손으로 붙임
    r.press("long")
    r.until("ready", 40)
    assert sorted(m for m, _, _ in r.w.breaks) == [0, 2], r.seq.log[-30:]
    assert all(abs(a) <= VC.ALIGN_OK_DEG + 4 for _, _, a in r.w.breaks), r.w.breaks

