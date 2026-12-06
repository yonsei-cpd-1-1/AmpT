"""3차 비전 시험.  .venv/bin/python -m pytest vision/v3

- fixtures/: 12/6 사진 7장을 1152 × 648로 줄인 것 (저장소에 들어 있음)
- vision/shots3/ 원본 77장이 있으면 전부 채점 (gf-7 통과 기준: 크기 100 %, 앞쪽 점 ≥ 98 %, 뒤쪽 점을 앞쪽으로 0장)
- 정렬 순서는 가짜 앰플로 모든 시작 각도에서 돌려 봄
"""

import random
from pathlib import Path

import cv2
import pytest

from vision.v3 import align, config as C, fake
from vision.v3.align import AlignState, next_turn
from vision.v3.evaluate import load_truth
from vision.v3.look import Look, analyze, upright

V3 = Path(__file__).resolve().parents[1]
SHOTS = V3.parent / "shots3"
TRUTH = load_truth(V3 / "truth.csv")
FIX = sorted((V3 / "fixtures").glob("*.jpg"))


@pytest.mark.parametrize("path", FIX, ids=[p.stem for p in FIX])
def test_fixture(path):
    t = TRUTH[path.stem]
    look = analyze(cv2.imread(str(path)))
    assert (look.state, look.size) == ("new", t["size"]), look.why
    if t["dot"] == "F":
        assert look.dot == "front"
        if t["deg"]:
            assert look.dot_deg == pytest.approx(float(t["deg"]), abs=15)
            want = 0.0 if abs(look.dot_deg) <= C.ALIGN_OK_DEG else -look.dot_deg * C.ALIGN_SIGN
            assert look.align_deg == pytest.approx(want, abs=0.1)
    elif t["dot"] == "B":
        assert look.dot != "front"
        assert look.align_deg == 180.0


@pytest.mark.parametrize("name", ["2ml_dot_04", "5ml_01"])
def test_fake_opened_and_empty(name):
    up = upright(cv2.imread(str(V3 / "fixtures" / f"{name}.jpg")))
    look = analyze(up, already_upright=True)
    o = analyze(fake.opened(up, look), already_upright=True)
    assert o.state == "opened" and o.size == TRUTH[name]["size"]
    assert analyze(fake.empty(up, look), already_upright=True).state == "empty"


def test_blank_image_is_empty():
    assert analyze(cv2.imread(str(FIX[0])) * 0).state == "empty"


@pytest.mark.parametrize("scale", [1.0, 0.5])
def test_all_shots3(scale):
    if not SHOTS.is_dir():
        pytest.skip("vision/shots3 없음 (원본 사진은 커밋 안 함)")
    size_bad, f_miss, b_bad, f_n = [], [], [], 0
    for name, t in TRUTH.items():
        img = cv2.imread(str(SHOTS / f"{name}.jpg"))
        if scale != 1.0:
            img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        look = analyze(img)
        if (look.state, look.size) != ("new", t["size"]):
            size_bad.append(name)
        if t["dot"] == "F":
            f_n += 1
            if look.dot != "front":
                f_miss.append(name)
        if t["dot"] == "B" and look.dot == "front":
            b_bad.append(name)
    assert not size_bad
    assert len(f_miss) <= 0.02 * f_n, f_miss
    assert not b_bad


# ---------- 정렬 순서 (가짜 앰플) ----------

def wrap(a):
    return (a + 180) % 360 - 180


def fake_look(phi, rng, noise=5.0):
    """점이 실제로 phi°에 있을 때 사진 판정 흉내: 앞쪽 ±75° 안만 보이고 각도에 잡음, 가장자리는 못 봄."""
    phi = wrap(phi)
    if abs(phi) <= 75:
        return Look(state="new", size="2ml", dot="front", dot_deg=phi + rng.uniform(-noise, noise))
    return Look(state="new", size="2ml", dot="back" if abs(phi) >= 105 else "none")


def run(phi0, machine_sign, rng):
    """machine_sign = 실제 기계에서 ALIGN +가 점을 오른쪽(+)으로 보내면 +1."""
    st, phi = AlignState(), phi0
    for _ in range(10):
        act, deg = next_turn(fake_look(phi, rng), st)
        if act != "turn":
            return act, wrap(phi), st.shots
        phi += deg * machine_sign
    return "loop", wrap(phi), st.shots


def test_align_converges_from_any_angle():
    rng = random.Random(0)
    worst = 0
    for phi0 in range(-180, 180, 5):
        act, phi, shots = run(phi0, C.ALIGN_SIGN, rng)
        assert act == "done", (phi0, act)
        assert abs(phi) <= C.ALIGN_OK_DEG + 5, (phi0, phi)
        worst = max(worst, shots)
    assert worst <= 5          # 최악: 0 · 180 · 270(·90)° 찾기 + 고침 + 확인


def test_align_wrong_sign_is_caught():
    rng = random.Random(1)
    wrong = done_far = 0
    for phi0 in range(-180, 180, 5):
        act, phi, _ = run(phi0, -C.ALIGN_SIGN, rng)
        wrong += act in ("sign", "giveup", "nodot")
        done_far += act == "done" and abs(phi) > C.ALIGN_OK_DEG + 5
    assert done_far == 0      # 부호가 반대여도 '정렬됨'이라며 엉뚱한 곳에서 끝나지는 않음
    assert wrong > 0


def test_skip_when_not_new():
    assert next_turn(Look(state="opened"), AlignState()) == ("skip", 0.0)
    assert next_turn(Look(state="empty"), AlignState()) == ("skip", 0.0)


def test_no_dot_gives_up_after_four_shots():
    st = AlignState()
    turns = []
    while True:
        act, deg = next_turn(Look(state="new", size="1ml", dot="none"), st)
        if act != "turn":
            break
        turns.append(deg)
    assert act == "nodot" and turns == list(align.SEARCH_TURNS) and st.shots == 4
