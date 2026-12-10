"""사진 폴더 + 정답표 → 크기 · 점 맞은 장수, 각도 오차, 시간. 배선 페이지 gf-7 통과 기준 (크기 100 %, 점 ≥ 98 %).

    .venv/bin/python -m vision.v3.evaluate                       # vision/shots3 + vision/v3/truth.csv
    .venv/bin/python -m vision.v3.evaluate --scale 0.5           # Pi에서 찍을 2304 × 1296로 줄여서
    .venv/bin/python -m vision.v3.evaluate --debug /tmp/v3dbg    # 판정을 그린 사진 + 규격별 모음

채점
- 크기: 사진마다 '새 앰플 + 맞는 크기'여야 맞음
- 점: F(앞쪽)는 앞쪽 점으로 찾아야 맞음 · B(뒤쪽)는 앞쪽이라고 하면 틀림 · S(가장자리)는 어느 쪽이든 맞음
- 각도: F에 눈대중 각도가 있으면 차이 (눈대중이 ±15°라 참고용). 또 점이 옆으로 갈수록 납작해지는 정도로 본 |각도|
  = acos(가로÷세로 ÷ 정면일 때 가로÷세로)와 비교 (20° 넘는 것만 — 정면 가까이는 모양이 거의 안 변함)
- 가짜 열린 앰플 · 빈 퍽 (fake.py): 크기 사진 15장으로 만들어 '열림' · '빈'이 나오는지
"""

from __future__ import annotations

import argparse
import csv
import math
import time
from pathlib import Path

import cv2
import numpy as np

from . import config as C
from . import fake
from .look import analyze, draw, upright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def load_truth(path: Path) -> dict[str, dict]:
    with open(path, encoding="utf-8") as f:
        return {r["name"]: r for r in csv.DictReader(line for line in f if not line.startswith("#"))}


def thumb(img: np.ndarray, look, w: int = 360) -> np.ndarray:
    """앰플 둘레만 잘라 작게."""
    pts = np.concatenate([c.reshape(-1, 2) for c in look.outline]) if look.outline else None
    if pts is None:
        crop = img
    else:
        x0, x1 = pts[:, 0].min(), pts[:, 0].max()
        cx, half = (x0 + x1) // 2, int(12 * look.px_per_mm)
        y0 = max(int(look.tip_y or 0) - int(5 * look.px_per_mm), 0)
        crop = img[y0:int((C.BASE_MM + 3) * look.px_per_mm), max(cx - half, 0):cx + half]
    return cv2.resize(crop, (w, int(crop.shape[0] * w / crop.shape[1])))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", nargs="?", type=Path, default=ROOT / "vision" / "shots3")
    ap.add_argument("--truth", type=Path, default=HERE / "truth.csv")
    ap.add_argument("--scale", type=float, default=1.0, help="사진을 이 비율로 줄여서 (0.5 = Pi 2304 × 1296)")
    ap.add_argument("--debug", type=Path, help="그린 사진을 저장할 폴더")
    args = ap.parse_args()
    if args.folder.resolve() == (ROOT / "vision" / "shots3").resolve():
        C.BASE_MM = C.BASE_MM_DESK   # 12/6 책상 사진은 그 기준선으로 (config.BASE_MM은 기계 k6 값)
    truth = load_truth(args.truth)
    if args.debug:
        args.debug.mkdir(parents=True, exist_ok=True)

    size_ok = size_n = 0
    f_ok = f_n = b_bad = b_n = 0
    s_seen = s_n = 0
    ang_err, shapes, times = [], [], []
    f_scores, b_scores = [], []
    fails = []
    sheets: dict[str, list] = {}
    fakes = []
    meas: dict[str, list] = {}
    bgs = []

    print(f"{'사진':<12} {'정답':<9} {'판정':<20} {'지름':>5} {'끝':>5} {'목':>5}  {'점':<6} {'각도':>6} {'눈':>4} {'점수':>4}  ms")
    for name, t in truth.items():
        p = args.folder / f"{name}.jpg"
        img = cv2.imread(str(p))
        if img is None:
            print(f"{name:<12} 사진 없음")
            continue
        if args.scale != 1.0:
            img = cv2.resize(img, None, fx=args.scale, fy=args.scale, interpolation=cv2.INTER_AREA)
        up = upright(img)
        t0 = time.perf_counter()
        look = analyze(up, already_upright=True)
        times.append((time.perf_counter() - t0) * 1000)

        bgs.append(look.background)
        if look.diameter_mm is not None:
            meas.setdefault(t["size"], []).append((look.diameter_mm, look.height_mm, look.neck_mm))
        size_n += 1
        good_size = look.state == "new" and look.size == t["size"]
        size_ok += good_size
        if not good_size:
            fails.append(f"{name}: 크기 {look.state} {look.size} ({look.why})")

        mark = ""
        d = t["dot"]
        ch = look.chosen
        if d == "F":
            f_n += 1
            hit = look.dot == "front"
            f_ok += hit
            mark = "✓" if hit else "✗"
            if not hit:
                fails.append(f"{name}: 앞쪽 점을 못 찾음 ({look.dot})")
            if hit and t["deg"]:
                ang_err.append(look.dot_deg - float(t["deg"]))
            if hit:
                shapes.append((t["size"], look.dot_deg, ch.aspect))
            front = [b.score for b in look.blobs if b.side in ("front", "back")]
            if front:
                f_scores.append(max(front))
        elif d == "B":
            b_n += 1
            bad = look.dot == "front"
            b_bad += bad
            mark = "✗" if bad else "✓"
            if bad:
                fails.append(f"{name}: 뒤쪽 점을 앞쪽으로 봄 ({look.dot_deg:+.0f}°)")
            sc = [b.score for b in look.blobs if b.side in ("front", "back")]
            if sc:
                b_scores.append(max(sc))
        elif d == "S":
            s_n += 1
            s_seen += look.dot == "front"
            mark = "~"

        verdict = f"{look.state} {look.size or ''}"
        ang = f"{look.dot_deg:+.0f}" if look.dot_deg is not None else "-"
        sc = f"{ch.score:.0f}" if ch else "-"
        print(f"{name:<12} {t['size'] + ' ' + d:<9} {verdict:<20} {look.diameter_mm or 0:>5.1f} {look.height_mm or 0:>5.1f} "
              f"{look.neck_mm or 0:>5.1f}  {look.dot + mark:<6} {ang:>6} {t['deg'] or '-':>4} {sc:>4}  {times[-1]:.0f}")

        if args.debug:
            pic = draw(up, look)
            cv2.imwrite(str(args.debug / f"{name}.jpg"), pic, [cv2.IMWRITE_JPEG_QUALITY, 85])
            th = thumb(pic, look)
            cv2.putText(th, f"{name} [{d}]", (6, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 255), 2)
            sheets.setdefault(t["size"], []).append(th)

        # 크기 사진 (앞쪽 점 · 퍽을 안 돌린 것)으로 가짜 열린 앰플 · 빈 퍽
        if "_dot_" not in name and name[:1].isdigit() and look.state == "new":
            for kind, make, want in (("열림", fake.opened, "opened"), ("빈", fake.empty, "empty")):
                fl = analyze(make(up, look), already_upright=True)
                fakes.append((name, kind, fl.state == want, fl))

    print()
    print(f"크기:            {size_ok}/{size_n} 맞음")
    print(f"앞쪽 점 (F):     {f_ok}/{f_n} 찾음 ({100 * f_ok / max(f_n, 1):.1f} %)")
    print(f"뒤쪽 점 (B):     {b_n - b_bad}/{b_n} 앞쪽이라고 안 함")
    print(f"가장자리 (S):    {s_seen}/{s_n} 앞쪽으로 찾음 (어느 쪽이든 맞음)")
    if f_scores and b_scores:
        print(f"점수:            앞쪽 {min(f_scores):.0f}~{max(f_scores):.0f} · 뒤쪽 비침 {min(b_scores):.0f}~{max(b_scores):.0f} "
              f"(기준 {C.FRONT_SCORE_MIN:.0f})")
    if ang_err:
        e = np.array(ang_err)
        print(f"각도 − 눈대중:   평균 {e.mean():+.1f}°, 절대 평균 {np.abs(e).mean():.1f}°, 최대 {np.abs(e).max():.1f}° ({len(e)}장)")
    shape_err = []
    for size in {s for s, _, _ in shapes}:
        a0 = [a for s, d, a in shapes if s == size and abs(d) < 10]
        if not a0:
            continue
        a0 = float(np.median(a0))
        shape_err += [abs(d) - math.degrees(math.acos(min(1.0, a / a0))) for s, d, a in shapes if s == size and abs(d) >= 20]
    if shape_err:
        e = np.array(shape_err)
        print(f"|각도| − 모양:   평균 {e.mean():+.1f}°, 절대 평균 {np.abs(e).mean():.1f}°, 최대 {np.abs(e).max():.1f}° "
              f"({len(e)}장, 점이 납작한 정도로 본 각도)")
    if fakes:
        ok = sum(f[2] for f in fakes)
        print(f"가짜 열림 · 빈:  {ok}/{len(fakes)} 맞음")
        for name, kind, good, fl in fakes:
            if not good:
                fails.append(f"{name} 가짜 {kind}: {fl.state} ({fl.why})")
    print("\n잰 값 (기계 사진이면 config.SIZES를 이 범위로 고친다):")
    for size, v in sorted(meas.items()):
        a = np.array([[x if x is not None else np.nan for x in r] for r in v], float)
        lo, hi = np.nanmin(a, axis=0), np.nanmax(a, axis=0)
        print(f"  {size:<5} 지름 {lo[0]:.1f}~{hi[0]:.1f} · 끝 높이 {lo[1]:.1f}~{hi[1]:.1f} · 목 높이 {lo[2]:.1f}~{hi[2]:.1f} mm ({len(v)}장)")
    if bgs:
        b = np.array(bgs, float)
        print(f"  배경 (B, G, R) 중앙값 {np.median(b, axis=0).round(0)} — 지금 BG_REF {C.BG_REF:.0f}. "
              f"기계 사진이면 BG_REF = {np.median(b):.0f}")
    print(f"시간:            장당 평균 {np.mean(times):.0f} ms (이 맥, 사진 읽기 · 돌리기 빼고)")
    if fails:
        print("\n틀린 것:")
        for f in fails:
            print("  " + f)

    if args.debug and sheets:
        for size, ths in sheets.items():
            w = max(t.shape[1] for t in ths)
            h = max(t.shape[0] for t in ths)
            ths = [cv2.copyMakeBorder(t, 0, h - t.shape[0], 0, w - t.shape[1], cv2.BORDER_CONSTANT) for t in ths]
            cols = 9
            while len(ths) % cols:
                ths.append(np.zeros_like(ths[0]))
            rows = [np.hstack(ths[i:i + cols]) for i in range(0, len(ths), cols)]
            cv2.imwrite(str(args.debug / f"_모음_{size}.jpg"), np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 85])
        print(f"\n그린 사진: {args.debug}")


if __name__ == "__main__":
    main()
