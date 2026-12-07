"""라이브 화면 서버 시험 — 맥에서 `pytest live/tests` (카메라 · Pico 없이).

보는 것: Pico 줄을 문서 · 실제 기록대로 읽는가, 진행을 제대로 세는가, 메시지가 JSON으로 나가는가,
자른 그림이 '전체를 세운 뒤 자른 것'과 같은가, 멈춘 뒤 노출한 사진을 고르는가.
"""

import json
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import pytest

from live import wire
from live.frames import FrameStore
from live.loops import View, crop_upright, upright_shape
from live.pico import Run, parse_line
from live.sim import FakePico
from vision.v3 import config as VC
from vision.v3.look import analyze, upright

ROOT = Path(__file__).resolve().parents[2]
FIX = sorted((ROOT / "vision" / "v3" / "fixtures").glob("*.jpg"))
DOC = ("OK STATUS ST=IDLE DOOR=0 HOMED=XZCR X=1.00 Z=34.50 CL=6.20 CELL=0 RAIL=0.0 ROT=0.0 SV=2 SW=000 EN=B "
       "LC=80 F=0.01 HALL=2551 HALLERR=0.00 TICK=9 LOOP=1040 WARN=- NOCAL=-")      # docs/protocol3.md


# ---------- Pico 줄 ----------

def test_status_doc_example():
    p = parse_line(DOC)
    assert p["k"] == "status" and p["tag"] is None
    assert (p["st"], p["jobs"], p["homed"]) == ("IDLE", [], "XZCR")
    assert (p["x"], p["z"], p["cl"], p["cell"], p["rot"]) == (1.0, 34.5, 6.2, 0, 0.0)
    assert (p["tick"], p["loop"], p["warn"], p["nocal"]) == (9, 1040, [], [])


def test_status_tagged_busy_flags_blank():
    line = ("#12 OK STATUS ST=BUSY:BREAK+ALIGN DOOR=1 HOMED=- X=4.31 Z=1.00 CL=1.50 CELL=5 RAIL=280.0 ROT=-35.5 SV=1 "
            "SW=010 EN=AB LC=10 F=0.21 HALL=2551 HALLERR=0.12 TICK=11 LOOP=1200 WARN=DOOR_IGNORE+LOCK_IGNORE "
            "NOCAL=dir_rail,dir_rot,x_touch_10 !DOOR_IGNORE !LOCK_IGNORE")
    p = parse_line(line)
    assert p["tag"] == 12 and p["st"] == "BUSY" and p["jobs"] == ["BREAK", "ALIGN"]
    assert p["homed"] == "" and p["door"] == 1 and p["rot"] == -35.5
    assert p["warn"] == ["DOOR_IGNORE", "LOCK_IGNORE"] and p["nocal"] == ["dir_rail", "dir_rot", "x_touch_10"]
    assert p["flags"] == ["DOOR_IGNORE", "LOCK_IGNORE"]


def test_status_stopped():
    p = parse_line(DOC.replace("ST=IDLE", "ST=STOPPED:DOOR"))
    assert p["st"] == "STOPPED" and p["why"] == "DOOR" and p["jobs"] == []


@pytest.mark.parametrize("line, kind, extra", [
    ("EV BREAK F=34.2 X=0.44", "BREAK", {"f": 34.2, "x": 0.44}),
    ("EV BREAK POS F=0.8", "BREAK", {"f": 0.8}),
    ("EV NOBREAK F=78.3 FMAX", "NOBREAK", {"f": 78.3}),
    ("EV DOOR 1", "DOOR", {"open": True}),
    ("EV HALL ERR=2.03 STOP", "HALL", {"err": 2.03}),
    ("EV XSTUCK", "XSTUCK", {}),
])
def test_ev(line, kind, extra):
    p = parse_line(line)
    assert p["k"] == "ev" and p["kind"] == kind
    for k, v in extra.items():
        assert p[k] == v


def test_other_lines_do_not_crash():
    for s in ["", "#3 OK RAIL CELL=5 CRADLE=2", "ERR NOBREAK LIMIT F=1.2", "PONG", "> STATUS", "READY ampt3 0.1 SAVED=11",
              "FORCE 89,0.23,0.174,0.28", "FORCE x,y", "쓰레기 \x00 줄", "OK STATUS", "#x OK"]:
        assert "k" in parse_line(s)
    assert parse_line("FORCE 89,0.23,0.174,0.28")["v"] == [89.0, 0.23, 0.174, 0.28]
    assert parse_line("OK BREAK POS F=0.8 X=0.78 TOUCH=1 SEEN=- !DOOR_IGNORE !LOCK_IGNORE")["k"] == "ok"


def test_real_log():
    """12/7 기계 기록 (앞의 숫자는 받은 시각)."""
    log = ROOT / "logs" / "force_20261207_1ml_break16_raw.txt"
    if not log.exists():
        pytest.skip("기록 파일 없음")
    kinds = [parse_line(x.split(" ", 1)[1])["k"] for x in log.read_text(encoding="utf-8").splitlines() if " " in x]
    assert kinds.count("force") >= 20 and kinds.count("ev") == 1 and kinds[-1] == "ok"
    assert "other" not in kinds


def test_fake_pico_speaks_like_firmware():
    f = FakePico()
    f.job("BREAK", True)
    f.write(b"#7 STATUS\n")
    p = parse_line(f.read(256).decode())
    assert p["k"] == "status" and p["tag"] == 7 and p["jobs"] == ["BREAK"] and p["x"] == 1.0
    f.write(b"BREAK 1\n")                      # 움직이는 명령에는 답하지 않는다 (서버가 보내지도 않는다)
    assert f.read(1) == b""


# ---------- 진행 ----------

def test_run_counts_and_times():
    r = Run(6)
    assert r.msg(0.0)["elapsed"] is None and r.msg(0.0)["n"] == 0
    r.on_status("BUSY", ["HOME"], 1.0)
    r.on_status("IDLE", [], 3.0)
    assert r.msg(5.0)["elapsed"] is None                 # HOME은 시간에 넣지 않는다
    r.on_status("BUSY", ["RAIL"], 10.0)
    assert r.msg(12.0)["elapsed"] == 2.0 and r.msg(12.0)["running"]
    r.on_ev("BREAK", 14.0)
    r.on_ev("NOBREAK", 17.0)
    r.on_ev("DOOR", 17.5)                                # 파단이 아닌 사건은 세지 않는다
    m = r.msg(18.0)
    assert (m["n"], m["fail"], m["laps"], m["lap_avg"]) == (1, 1, [4.0, 3.0], 3.5)
    r.on_status("IDLE", [], 20.0)
    assert r.msg(21.0)["running"] and r.msg(21.0)["elapsed"] == 11.0
    assert not r.msg(24.0)["running"] and r.msg(24.0)["elapsed"] == 10.0     # 멈춘 채 3초 → 멈춘 때로
    r.on_status("BUSY", ["BREAK", "ALIGN"], 30.0)
    assert r.msg(31.0)["running"] and r.msg(31.0)["elapsed"] == 21.0
    for t in (32, 33, 34, 35):
        r.on_ev("BREAK", float(t))
    m = r.msg(99.0)
    assert m["n"] == 5 and not m["running"] and m["elapsed"] == 25.0        # 6개째에서 시계가 선다
    r.on_status("BUSY", ["HOME"], 100.0)
    assert r.msg(101.0)["n"] == 0 and r.msg(101.0)["elapsed"] is None       # HOME = 새 회차


def test_run_without_status():
    """STATUS를 안 물으면 0초를 모른다 → 전체 시간은 빈칸, 앰플 사이 시간만."""
    r = Run(6)
    r.on_ev("BREAK", 5.0)
    r.on_ev("BREAK", 9.5)
    m = r.msg(10.0)
    assert m["n"] == 2 and m["elapsed"] is None and m["laps"] == [None, 4.5] and m["lap_avg"] == 4.5


# ---------- 메시지 ----------

def test_frame_packet_roundtrip():
    m = wire.frame_meta(123456, 12.345, 504, 1180, -12, 526, 0.66591)
    pkt = wire.frame_packet(m, b"JPEG")
    assert len(pkt) == 24 + 4 and pkt[24:] == b"JPEG"
    back = wire.unpack_head(pkt)
    assert back["seq"] == 123456 and back["x0"] == -12 and back["y0"] == 526 and abs(back["scale"] - 0.66591) < 1e-5


@pytest.mark.parametrize("path", FIX, ids=[p.stem for p in FIX])
def test_look_msg_is_json_and_inside(path):
    up = upright(cv2.imread(str(path)))
    look = analyze(up, already_upright=True)
    m = wire.look_msg(look, 1, 0.5, 20.0, True, False, up.shape)
    json.loads(json.dumps(m, ensure_ascii=False))
    w, h = m["img"]
    assert (w, h) == (up.shape[1], up.shape[0])
    assert m["state"] == "new" and m["size"] == path.stem.split("_")[0]
    assert m["outline"] and 0 < m["axis_x"] < w and 0 < m["tip_y"] < m["neck_y"] < m["base_y"] <= h + 1
    for c in m["outline"]:
        assert len(c) >= 3 and all(0 <= x <= w and 0 <= y <= h for x, y in c)
    if m["chosen"] is not None:
        b = m["blobs"][m["chosen"]]
        assert 0 < b["x"] < w and m["tip_y"] < b["y"] < m["neck_y"] + 3 * m["ppm"]


def test_hello_has_thresholds():
    h = wire.hello("live", 1.0)
    json.dumps(h)
    assert set(h["sizes"]) == {"1ml", "2ml", "5ml"} and h["align_ok"] == VC.ALIGN_OK_DEG and h["cradles"] == 4


# ---------- 자르기 · 사진 고르기 ----------

@pytest.mark.parametrize("rect", [(100, 200, 300, 500), (-40, -30, 200, 300), (500, 900, 300, 400), (5000, 0, 10, 10)])
def test_crop_matches_full_rotate(rect):
    rng = np.random.default_rng(1)
    raw = rng.integers(0, 255, (648, 1152, 3), dtype=np.uint8)
    up = upright(raw)
    x0, y0, w, h = rect
    big = cv2.copyMakeBorder(up, 6000, 6000, 6000, 6000, cv2.BORDER_CONSTANT)
    want = big[y0 + 6000:y0 + 6000 + h, x0 + 6000:x0 + 6000 + w]
    got = crop_upright(raw, rect)
    assert got.shape == (h, w, 3) and np.array_equal(got, want)
    assert upright_shape(raw) == (up.shape[1], up.shape[0])


def test_view_locks_then_holds():
    v = View()
    assert v.rect(1296, 17.2)[0] == round(1296 * 0.5 - 22 * 17.2)      # 축을 모르면 찾는 범위 가운데
    for x in (750, 752, 751, 749):
        v.feed(x, 17.2)
    assert v.axis == 750.5
    for x in (751, 900, 753):                 # 한 번 튄 값으로는 안 옮긴다
        v.feed(x, 17.2)
    assert v.axis == 750.5
    for _ in range(8):
        v.feed(900, 17.2)
    assert v.axis == 900


def test_wait_after_picks_frame_exposed_after():
    s = FrameStore()
    img = np.zeros((2, 2, 3), np.uint8)
    s.put(img, exp_start_ns=1_000)
    assert s.wait_after(2_000, timeout=0.05) is None       # 그 전에 노출한 사진은 안 준다
    threading.Timer(0.05, lambda: s.put(img, exp_start_ns=3_000)).start()
    f = s.wait_after(2_000, timeout=1.0)
    assert f is not None and f.exp_start_ns == 3_000
    assert s.wait_newer(f.seq, timeout=0.02) is None


# ---------- 두 번째 영상 (폰 카메라) ----------
def test_cam2_id_and_links(tmp_path, monkeypatch):
    from live import cam2, config
    monkeypatch.setattr(config, "CAM2_FILE", str(tmp_path / "cam2"))
    assert cam2.read() is None
    assert cam2.msg(None)["view"] is None                    # 꺼져 있으면 화면은 원래 배치
    sid = cam2.new_id()
    assert cam2.ID_OK.match(sid) and sid != cam2.new_id()
    cam2.write(sid)
    assert cam2.read() == sid
    m = cam2.msg(sid, 1.5)
    assert m["t"] == "cam2" and f"view={sid}&" in m["view"] and "noaudio" in m["view"]
    assert f"push={sid}&" in cam2.push_url(sid) and "audiodevice=0" in cam2.push_url(sid)
    cam2.write(None)
    assert cam2.read() is None
    cam2.write(None)                                         # 없는데 또 꺼도 괜찮다


def test_cam2_rejects_bad_id(tmp_path, monkeypatch):
    import pytest
    from live import cam2, config
    monkeypatch.setattr(config, "CAM2_FILE", str(tmp_path / "cam2"))
    for bad in ("", "short", "has space12345", "a&view=x12345678", "x" * 65):
        with pytest.raises(ValueError):
            cam2.write(bad)
    (tmp_path / "cam2").write_text("<script>\n")           # 손으로 잘못 고친 파일은 없는 것으로 본다
    assert cam2.read() is None
