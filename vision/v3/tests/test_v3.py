"""3차 비전 시험.  .venv/bin/python -m pytest vision/v3

- fixtures/: 12/6 사진 7장을 1152 × 648로 줄인 것 (저장소에 들어 있음)
- vision/shots3/ 원본 77장이 있으면 전부 채점 (gf-7 통과 기준: 크기 100 %, 앞쪽 점 ≥ 98 %, 뒤쪽 점을 앞쪽으로 0장)
- 정렬 순서는 가짜 앰플로 모든 시작 각도에서 돌려 봄
"""

import csv
import random
from pathlib import Path

import cv2
import numpy as np
import pytest

from vision.v3 import align, config as C, fake
from vision.v3.align import AlignState, Slip, next_turn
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


def puck_turn(cmd, rng, ratio=1.0, spread=0.0, dead=0.0):
    """모터를 cmd° 돌렸을 때 퍽이 도는 양: 비율 ± 흩어짐, 작은 명령은 마찰에 먹힘 (dead°)."""
    r = max(0.0, ratio + rng.uniform(-spread, spread))
    got = max(0.0, abs(cmd) * r - dead)
    return got if cmd >= 0 else -got


def run(phi0, machine_sign, rng, slip=None, loose=0, **slipkw):
    """machine_sign = 실제 기계에서 ALIGN +가 점을 오른쪽(+)으로 보내면 +1.
    loose = 퍽이 클러치에 덜 붙어 안 도는 정도 — 'jiggle' (레일 앞뒤) 한 번마다 1씩 줄어 0이면 돈다."""
    st, phi = AlignState(), phi0
    for _ in range(40):
        act, deg = next_turn(fake_look(phi, rng), st, slip)
        if act == "jiggle":
            loose = max(0, loose - 1)
            continue
        if act != "turn":
            return act, wrap(phi), st.shots
        if loose == 0:
            phi += puck_turn(deg, rng, **slipkw) * machine_sign
    return "loop", wrap(phi), st.shots


@pytest.mark.parametrize("ratio, spread, dead, worst_max, mean_max", [
    (1.0, 0.0, 0.0, 8, 3.5),      # 미끄러짐 없음 (처음엔 0.5로 보고 두 배를 돌려 한 번 지나침 → 배움)
    (0.5, 0.15, 3.0, 9, 3.6),     # 12/8 박도울: 90° → 약 45°, 매번 조금씩 다름 · 작게 돌리면 마찰에 먹힘
    (0.3, 0.1, 3.0, 10, 4.5),     # 처음 값보다 더 미끄러움
    (0.85, 0.2, 2.0, 9, 4.0),
])
def test_align_converges_with_slip(ratio, spread, dead, worst_max, mean_max):
    """모든 시작 각도에서 · 미끄러짐을 배우며 (앰플이 바뀌어도 같은 Slip을 씀)."""
    rng, slip = random.Random(0), Slip()
    shots = []
    for phi0 in range(-180, 180, 5):
        act, phi, n = run(phi0, C.ALIGN_SIGN, rng, slip, ratio=ratio, spread=spread, dead=dead)
        assert act == "done", (phi0, act, phi, slip.ratio)
        assert abs(phi) <= C.ALIGN_OK_DEG + 5, (phi0, phi)
        shots.append(n)
    assert max(shots) <= worst_max and sum(shots) / len(shots) <= mean_max, (max(shots), sum(shots) / len(shots))
    assert abs(slip.ratio - ratio) <= max(0.12, spread), slip.ratio      # 실제 비율을 배웠다


def test_align_many_ratios_and_seeds():
    """비율 0.25~1.15 · 흩어짐 20 % · 마찰 2° — 3,024번 모두 정렬 (12/8 박도울: 요람이 모터보다 덜 돎)."""
    fails, shots, total = [], 0, 0
    for ratio in (0.25, 0.35, 0.5, 0.65, 0.85, 1.0, 1.15):
        for seed in range(6):
            rng, slip = random.Random(seed), Slip()
            for phi0 in range(-180, 180, 5):
                act, phi, n = run(phi0, C.ALIGN_SIGN, rng, slip, ratio=ratio, spread=0.2 * ratio, dead=2.0)
                total, shots = total + 1, shots + n
                if act != "done" or abs(phi) > C.ALIGN_OK_DEG + 5:
                    fails.append((ratio, seed, phi0, act))
    assert not fails, fails[:5]
    assert shots / total <= 3.2


def test_slip_learned_carries_to_next_ampoule():
    """처음 몇 개를 돌린 뒤에는 한 번에 가깝게 맞는다."""
    rng, slip = random.Random(3), Slip()           # 처음 0.5로 짐작 · 실제 0.25
    first = [run(a, C.ALIGN_SIGN, rng, slip, ratio=0.25, spread=0.03, dead=2.0)[2] for a in (40, -50, 60)]
    later = [run(a, C.ALIGN_SIGN, rng, slip, ratio=0.25, spread=0.03, dead=2.0)[2] for a in (40, -50, 60, -35, 55)]
    assert sum(later) / len(later) <= sum(first) / len(first) and max(later) <= 3, (first, later)


def test_puck_that_never_turns_is_jiggled_then_given_up():
    """퍽이 끝까지 안 돌면 붙이기를 ALIGN_JIGGLE_MAX번 해 보고 포기 — 비율은 안 건드린다 (붙은 뒤 너무 돌지 않게)."""
    rng, slip = random.Random(4), Slip()
    st, phi, acts = AlignState(), 70.0, []
    for _ in range(40):
        act, deg = next_turn(fake_look(phi, rng), st, slip)
        acts.append(act)
        if act not in ("turn", "jiggle"):
            break
    assert act == "giveup" and acts.count("jiggle") == C.ALIGN_JIGGLE_MAX, acts
    assert slip.ratio == C.ROT_RATIO_START
    assert all(abs(slip.command(x)) <= C.ROT_CMD_MAX for x in (-180, 180))


@pytest.mark.parametrize("loose", [1, 2, 3])
def test_loose_puck_is_seated_by_jiggling(loose):
    """12/8 박도울: 카메라는 기준점이라는데 요람이 클러치 자석에 덜 붙어 퍽이 안 돎 → 레일을 앞뒤로 움직여 붙인 뒤 다시."""
    fails = []
    for phi0 in range(-180, 180, 15):
        rng, slip = random.Random(phi0), Slip()
        act, phi, n = run(phi0, C.ALIGN_SIGN, rng, slip, loose=loose, ratio=0.5, spread=0.1, dead=2.0)
        if act != "done" or abs(phi) > C.ALIGN_OK_DEG + 5:
            fails.append((phi0, act, round(phi)))
    assert not fails, fails


def test_back_dot_that_stays_put_means_not_turning():
    """뒤쪽 점이 찾기 회전 뒤에도 그 자리 → 안 돈 것 → 바로 붙이기 (세 번 기다리지 않음)."""
    from vision.v3.look import Blob
    st = AlignState()
    look = Look(state="new", size="1ml", dot="back")
    look.chosen = Blob(x=0, y=0, area_mm2=2.0, light=100, light_rel=0, chroma=30, width_frac=0.2, aspect=1.0, q=0.05, half_mm=5.0, side="back")
    assert next_turn(look, st)[0] == "turn"
    assert next_turn(look, st)[0] == "jiggle"


@pytest.mark.parametrize("ratio", [1.0, 0.5])
def test_align_wrong_sign_is_caught(ratio):
    rng = random.Random(1)
    wrong = done_far = 0
    for phi0 in range(-180, 180, 5):
        act, phi, _ = run(phi0, -C.ALIGN_SIGN, rng, Slip(), ratio=ratio, spread=0.1)
        wrong += act in ("sign", "giveup", "nodot")
        done_far += act == "done" and abs(phi) > C.ALIGN_OK_DEG + 5
    assert done_far == 0      # 부호가 반대여도 '정렬됨'이라며 엉뚱한 곳에서 끝나지는 않음
    # (허용 30°에서는 부호가 반대여도 찾기 회전 중에 ±30° 안에 들어와 끝나는 일이 많아 'sign'이 늘 나오지는 않는다)


def test_skip_when_not_new():
    assert next_turn(Look(state="opened"), AlignState()) == ("skip", 0.0)
    assert next_turn(Look(state="empty"), AlignState()) == ("skip", 0.0)


def test_no_dot_searches_jiggles_then_gives_up():
    """앞쪽 점이 끝내 없으면: 퍽 기준 한 바퀴 (세 번) 찾을 때마다 붙여 보고 (ALIGN_JIGGLE_MAX번까지) → 다시 여섯 번 → 'nodot'."""
    st, acts, turns = AlignState(), [], []
    while True:
        act, deg = next_turn(Look(state="new", size="1ml", dot="none"), st)
        acts.append(act)
        if act not in ("turn", "jiggle"):
            break
        if act == "turn":
            turns.append(deg)
    k, J = align.SEARCH_JIGGLE_AFTER, C.ALIGN_JIGGLE_MAX
    assert act == "nodot" and acts.count("jiggle") == J, acts
    assert [i for i, a in enumerate(acts) if a == "jiggle"] == [(k + 1) * i + k for i in range(J)], acts
    assert len(turns) == k * J + len(align.SEARCH_TURNS), turns


# ---------- 좌우 위치 (12/8, Q-104) ----------

def _shifted(up, dx_px):
    """세운 사진을 옆으로 dx_px 민다 (빈 곳은 배경 색)."""
    m = np.float32([[1, 0, dx_px], [0, 1, 0]])
    bg = [float(x) for x in np.median(up[:200, :200].reshape(-1, 3), axis=0)]
    return cv2.warpAffine(up, m, (up.shape[1], up.shape[0]), borderMode=cv2.BORDER_CONSTANT, borderValue=bg)


@pytest.mark.parametrize("name", ["1ml_dot_02.jpg", "2ml_dot_04.jpg", "5ml_01.jpg"])
@pytest.mark.parametrize("mm", [-12.0, -5.0, -0.5, 0.4, 3.0, 9.0])
def test_shift_follows_the_ampoule(name, mm):
    up = upright(cv2.imread(str(V3 / "fixtures" / name)))
    base = analyze(up, already_upright=True)
    assert base.shift_mm is not None and not base.edge
    moved = analyze(_shifted(up, mm * base.px_per_mm), already_upright=True)
    assert moved.state == base.state and moved.size == base.size
    assert abs((moved.shift_mm - base.shift_mm) - mm * C.SHIFT_SIGN) <= 0.15, (base.shift_mm, moved.shift_mm)


def test_cut_off_ampoule_is_flagged():
    up = upright(cv2.imread(str(V3 / "fixtures" / "5ml_01.jpg")))
    base = analyze(up, already_upright=True)
    w_mm = up.shape[1] / base.px_per_mm
    to_edge = w_mm * C.SEARCH_X[1] - base.cx_mm          # 몸통 가운데가 찾는 범위 오른쪽 끝에 오게
    assert analyze(_shifted(up, to_edge * base.px_per_mm), already_upright=True).edge


def _clutter(up, x_mm, y_mm, ppm, seed=0):
    """세운 사진에 '뒤에서 어른거리는 어두운 색 조각'을 칠한다 — 12/8 기계에서 배경 시트 없이 뒤에 선 사람
    (검은 옷 · 기계 데크: 어두워서 채도가 잡음처럼 튐). 조각이 세로로 길게 이어져 있어 옛 코드는 이것을 가장 큰
    덩어리로 골랐다 (가운데 17 mm, 앰플은 42 mm). 밝기 5~40: 이 사진은 조각 때문에 밝기 맞춤이 1.3배 올라
    7~54가 됨 — 12/8 기계 데크 실측 (중앙 36~41 · 95 % ≤ 59) 범위."""
    out = up.copy()
    rng = np.random.default_rng(seed)
    x0, x1 = (int(v * ppm) for v in x_mm)
    y0, y1 = (int(v * ppm) for v in y_mm)
    small = rng.integers(5, 40, size=(max((y1 - y0) // 12, 1), max((x1 - x0) // 12, 1), 3)).astype(np.uint8)
    out[y0:y1, x0:x1] = cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST)
    return out


@pytest.mark.parametrize("name", ["1ml_dot_02.jpg", "2ml_dot_04.jpg", "5ml_01.jpg"])
def test_moving_background_keeps_position(name):
    """배경 시트 없이 뒤에 어두운 사람 · 데크가 있어도 앰플 가운데는 그대로 (12/8 기준점 잡기). 크기 · 점은 보장 안 함."""
    up = upright(cv2.imread(str(V3 / "fixtures" / name)))
    base = analyze(up, already_upright=True)
    w_mm = up.shape[1] / base.px_per_mm
    left = (w_mm * C.SEARCH_X[0] + 1.0, base.cx_mm - 9.0)          # 앰플 왼쪽, 찾는 범위 안 — 위에서 퍽 높이까지
    busy = _clutter(up, left, (30.0, C.BASE_MM + 0.5), base.px_per_mm)
    got = analyze(busy, already_upright=True)
    assert got.cx_mm == pytest.approx(base.cx_mm, abs=0.3), (base.cx_mm, got.cx_mm)
    assert not got.edge


# ---------- 기계 k6 사진 (12/8, 점 판정 기준을 이 사진으로 다시 맞춤) ----------
# vision/shots_k6는 사람이 찍혀 저장소에 없다 → 사진이 있는 맥에서만 돈다

K6_SHOTS = V3.parent / "shots_k6"
K6_TRUTH = [r for r in csv.DictReader(l for l in open(V3 / "truth_k6.csv", encoding="utf-8") if not l.startswith("#"))]


@pytest.mark.skipif(not K6_SHOTS.is_dir(), reason="vision/shots_k6 없음 (기계 사진은 맥에만)")
@pytest.mark.parametrize("row", K6_TRUTH, ids=[r["name"] for r in K6_TRUTH])
def test_machine_k6_dot_and_size(row, monkeypatch):
    monkeypatch.setattr(C, "BASE_MM", C.BASE_MM_K6)
    img = cv2.imread(str(K6_SHOTS / f"{row['name']}.jpg"))
    look = analyze(cv2.resize(img, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA) if img.shape[1] > 2400 else img)
    assert (look.state, look.size) == ("new", row["size"]), look.why
    if row["dot"] == "F":
        assert look.dot == "front", [(b.side, round(b.score), round(b.chroma)) for b in look.blobs]
        assert look.chosen.chroma >= C.FRONT_CHROMA_MIN          # 흰 반사광이 아니라 칠한 점
    if row["dot"] == "B":
        assert look.dot != "front", [(b.side, round(b.score), round(b.chroma)) for b in look.blobs]

