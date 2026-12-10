"""k6 사진 한 장 → 빈 · 새 · 열림, 크기, 목의 점 (앞 · 뒤 · 없음), ALIGN 각도.

    from vision.v3.look import analyze
    look = analyze(cv2.imread("1ml_dot_01.jpg"))   # Look(state='new', size='1ml', dot='front', dot_deg=…, align_deg=…)

순서
1. 사진을 돌려 머리를 위로 (config.ROTATE), 배율은 사진 크기로 맞춤 → 이후 길이는 전부 mm
2. 채도가 높은 덩어리 = 갈색 유리. 없으면 '빈'
3. 끝 높이 (기준선 = 퍽 앞 테두리 위) + 몸통 지름 → 크기, 같은 지름의 새 앰플보다 많이 낮으면 '열림'
4. 머리 ~ 목에서 유리 색과 다른 점을 찾음. 띠(앰플 폭에 걸친 것)는 뺌
5. 둘레 유리보다 밝고 색이 진한 점 = 앞쪽 → 각도 θ = asin(옆으로 치우친 거리 ÷ 반지름) (원근 보정).
   어둡고 갈색에 묻힌 점은 유리 너머로 비친 뒤쪽 점
6. ALIGN: 앞쪽이면 −θ, 뒤쪽 · 없음이면 180° (FIRMWARE §4: 돌린 뒤 다시 찍음)

각도 부호: + = 세운 사진에서 점이 앰플 가운데보다 오른쪽.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import cv2
import numpy as np

from . import config as C

_ROT = {"cw": cv2.ROTATE_90_CLOCKWISE, "ccw": cv2.ROTATE_90_COUNTERCLOCKWISE, "180": cv2.ROTATE_180}


@dataclass
class Blob:
    """점 후보 하나 (세운 사진, 원본 px)."""
    x: float
    y: float
    area_mm2: float
    light: float        # Lab L (0~255) 중앙값
    light_rel: float    # 점 밝기 − 둘레 유리 밝기 (앞쪽 점은 밝고, 유리 너머 뒤쪽 점은 어둡다)
    chroma: float       # 유리 색과의 거리 (Lab a·b)
    width_frac: float   # 가로 폭 ÷ 그 높이의 앰플 폭
    aspect: float       # 가로 ÷ 세로 (점이 옆으로 갈수록 납작 → 각도 확인용)
    q: float            # (점 x − 앰플 가운데) ÷ 반폭, −1 ~ 1
    half_mm: float      # 그 높이의 앰플 반폭
    side: str = ""      # front · back · ring · small

    @property
    def score(self) -> float:
        """앞쪽 점 점수 = 유리 색과의 차이 + 둘레 유리보다 밝은 정도 × FRONT_LIGHT_W (12/8 기계 사진으로 다시 맞춤)."""
        return self.chroma + C.FRONT_LIGHT_W * self.light_rel


@dataclass
class Look:
    state: str                       # empty · new · opened · unknown
    size: str | None = None          # 1ml · 2ml · 5ml · 10ml
    diameter_mm: float | None = None
    height_mm: float | None = None   # 기준선(퍽 앞 테두리) 위 끝 높이
    neck_mm: float | None = None     # 기준선 위 목 (어깨 바로 위 가장 잘록한 곳) 높이
    cx_mm: float | None = None       # 몸통 가운데 — 세운 사진 왼쪽 끝에서 (mm)
    shift_mm: float | None = None    # 기준선에서 레일 방향으로 어긋난 양 (+ = 파단 자리 쪽으로 더 가 있음)
    edge: bool = False               # 유리가 찾는 범위 끝에 닿음 (잘렸을 수 있어 shift_mm을 믿지 말 것)
    dot: str = "none"                # front · back · none
    dot_deg: float | None = None     # 앞쪽 점 각도 (원근 보정)
    align_deg: float | None = None   # Pico ALIGN에 보낼 값. 0 = 이미 정렬됨
    why: str = ""                    # 판정 이유 (사람이 읽는 한 줄)
    px_per_mm: float = 0.0
    background: tuple = ()           # 찾는 곳의 채널별 중앙값 (B, G, R) — 기계에서 BG_REF를 정할 때
    gains: tuple = (1.0, 1.0, 1.0)  # 배경 맞춤 배율 (B, G, R) — 1에서 멀면 카메라 노출 · 화이트밸런스를 고칠 것
    glass_v: float | None = None     # 머리 유리 밝기 (V 0~255, 배경 맞춤 뒤)
    clipped: float = 0.0             # 머리 유리 중 하얗게 날아간 비율
    # 그림 · 시험용
    outline: list = field(default_factory=list)   # 윤곽 (세운 사진 px)
    tip_y: float | None = None
    neck_y: float | None = None
    zone: tuple | None = None        # 점을 찾은 사각형 (x0, y0, x1, y1)
    blobs: list = field(default_factory=list)
    chosen: Blob | None = None


def upright(img: np.ndarray) -> np.ndarray:
    """머리가 위로 오게 돌린 사진."""
    return cv2.rotate(img, _ROT[C.ROTATE]) if C.ROTATE in _ROT else img


def scale_of(img: np.ndarray) -> float:
    """이 사진의 px/mm (앰플 축 자리)."""
    return C.PX_PER_MM_FULL * max(img.shape[:2]) / C.FULL_LONG_SIDE


# ---------- 윤곽 ----------

def _spans(mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """줄마다 왼쪽 끝 · 오른쪽 끝 x (없으면 −1)."""
    any_ = mask.any(axis=1)
    left = np.where(any_, mask.argmax(axis=1), -1)
    right = np.where(any_, mask.shape[1] - 1 - mask[:, ::-1].argmax(axis=1), -1)
    return left, right


def _background(small: np.ndarray) -> np.ndarray:
    """찾는 곳의 채널별 (B, G, R) 중앙값 = 대부분 검은 시트 (앰플은 15 % 아래라 중앙값을 거의 안 바꾼다)."""
    h, w = small.shape[:2]
    region = small[: int(C.BASE_MM * C.SEG_PX_PER_MM), int(C.SEARCH_X[0] * w):int(C.SEARCH_X[1] * w)]
    return np.maximum(np.median(region.reshape(-1, 3), axis=0), 1.0)


def _apply(img: np.ndarray, gains) -> np.ndarray:
    return np.clip(img.astype(np.float32) * np.asarray(gains, np.float32), 0, 255).astype(np.uint8)


def _glass(img: np.ndarray, ppm: float):
    """줄인 사진에서 유리 덩어리 → ((덩어리 마스크, 메우기 전 마스크, 줄인 배율, 채널 배율), 배경) · 없으면 (None, 배경).
    먼저 배경이 BG_REF 회색이 되게 채널마다 곱한다 (화이트밸런스 + 노출 맞춤) → 조명 색이 바뀌어도 시트가
    채도를 띠지 않고, 노출이 바뀌어도 점 점수가 그대로다."""
    f = C.SEG_PX_PER_MM / ppm
    small = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    bg = _background(small)
    gains = np.clip(C.BG_REF / bg, 0.33, 3.0)
    raw_small = small
    small = _apply(small, gains)
    yellow = cv2.cvtColor(cv2.GaussianBlur(raw_small, (3, 3), 0), cv2.COLOR_BGR2LAB)[..., 2].astype(np.int16) - 128
    s = cv2.cvtColor(cv2.GaussianBlur(small, (3, 3), 0), cv2.COLOR_BGR2HSV)[..., 1]
    m = (s > C.GLASS_S_MIN).astype(np.uint8)
    h, w = m.shape
    m[:, : int(C.SEARCH_X[0] * w)] = 0
    m[:, int(C.SEARCH_X[1] * w):] = 0
    m[int((C.BASE_MM + 1.0) * C.SEG_PX_PER_MM):, :] = 0
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    z0, z1 = _stand_rows(m.shape[0])
    # 퍽 바로 위 (몸통 · 가운데를 재는 줄)는 노란기가 없는 px를 뺀다 — 어두운 데크 · 옷은 채도(HSV)가 잡음처럼 튀지만
    # 노란기(Lab b*, 밝기 맞춤 전)는 0 근처다. 밝기 맞춤 배율은 배경에 따라 0.8~2배로 바뀌어 밝기 기준은 못 쓴다 (12/8)
    m[z0:z1] &= (yellow[z0:z1] >= C.STAND_B_MIN).astype(np.uint8)
    band = _stand_band(m)
    if band is None:
        return None, bg
    m[:, : band[0]] = 0                                  # 띠 밖 (뒤 배경의 색 물건)은 잇기 전에 지운다
    m[:, band[1]:] = 0
    kh = int(C.BAND_BRIDGE_MM * C.SEG_PX_PER_MM) | 1
    closed = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((kh, 5), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(closed)
    if n < 2:
        return None, bg
    foot = np.bincount(lab[z0:z1].ravel(), minlength=n)[1:]  # 덩어리마다 퍽 바로 위에 있는 px
    i = 1 + int(np.argmax(foot))
    if foot[i - 1] == 0 or st[i, cv2.CC_STAT_AREA] / C.SEG_PX_PER_MM**2 < C.MIN_GLASS_MM2:
        return None, bg
    comp = lab == i
    return (comp, (m > 0) & comp, f, gains), bg


def _stand_rows(h: int) -> tuple[int, int]:
    """줄인 사진에서 '퍽 바로 위' 줄 범위 (기준선 위 STAND_MM ~ 기준선 아래 1 mm)."""
    return max(int((C.BASE_MM - C.STAND_MM) * C.SEG_PX_PER_MM), 0), min(int((C.BASE_MM + 1.0) * C.SEG_PX_PER_MM), h)


def _stand_band(m: np.ndarray) -> tuple[int, int] | None:
    """퍽 바로 위 줄에서 유리 px가 가장 많은 세로 띠 (x0, x1, 양옆 여유 포함) — 앰플 몸통. 없으면 None.
    12/8 기계: 배경 시트 없이 뒤에서 사람이 움직이면 그 조각들이 세로로 이어져 앰플보다 큰 덩어리가 됐다 →
    가장 큰 덩어리 대신 '퍽 위에 선 것'을 먼저 고른다."""
    z0, z1 = _stand_rows(m.shape[0])
    col = m[z0:z1].sum(axis=0).astype(np.int64)
    on = col > 0
    if not on.any():
        return None
    gap = max(int(0.5 * C.SEG_PX_PER_MM), 1)             # 0.5 mm까지 빈 열은 같은 띠
    runs, start, last = [], None, None
    for x in np.flatnonzero(on):
        if start is None or x - last > gap:
            if start is not None:
                runs.append((start, last + 1))
            start = x
        last = x
    runs.append((start, last + 1))
    wmax = C.GLASS_W_MAX_MM * C.SEG_PX_PER_MM
    runs = [r for r in runs if r[1] - r[0] <= wmax] or runs
    x0, x1 = max(runs, key=lambda r: int(col[r[0]:r[1]].sum()))
    pad = int(round(C.BAND_PAD_MM * C.SEG_PX_PER_MM))
    return max(x0 - pad, 0), min(x1 + pad, m.shape[1])


def _width_profile(comp: np.ndarray, raw: np.ndarray) -> np.ndarray:
    """줄마다 앰플 폭 (px, 줄인 사진). 띠에 끊긴 줄만 메운 덩어리 폭을 쓰고, 목의 잘록함은 그대로 둔다."""
    lc, rc = _spans(comp)
    lr, rr = _spans(raw)
    wc = np.where(lc >= 0, rc - lc + 1, 0).astype(float)
    wr = np.where(lr >= 0, rr - lr + 1, 0).astype(float)
    return np.where(wr >= 0.6 * wc, wr, wc)


# ---------- 점 ----------

def _theta(q: float, half_mm: float) -> float:
    """옆으로 치우친 비율 q → 원통 위 각도 (°). 카메라가 CAM_DIST_MM에 있어 앞쪽 반보다 조금 덜 보이는 것까지 보정."""
    D = C.CAM_DIST_MM
    r = half_mm * D / math.hypot(D, half_mm)           # 보이는 반폭 → 실제 반지름
    q = max(-1.0, min(1.0, q))
    t_max = math.acos(r / D)                            # 보이는 가장자리 (90°보다 조금 작음)

    def f(t):
        return math.sin(t) * math.sqrt(D * D - r * r) / (D - r * math.cos(t))

    lo, hi = -t_max, t_max
    for _ in range(40):
        mid = (lo + hi) / 2
        if f(mid) < q:
            lo = mid
        else:
            hi = mid
    return math.degrees((lo + hi) / 2)


def _blobs(img: np.ndarray, ppm: float, zone: tuple[int, int, int, int], gains, look: Look) -> list[Blob]:
    x0, y0, x1, y1 = zone
    g = min(1.0, C.DOT_PX_PER_MM / ppm)
    crop = img[y0:y1, x0:x1]
    if g < 1.0:
        crop = cv2.resize(crop, None, fx=g, fy=g, interpolation=cv2.INTER_AREA)
    pm = ppm * g                                         # 이 조각의 px/mm
    crop = _apply(crop, gains)
    blur = cv2.GaussianBlur(crop, (3, 3), 0)
    s = cv2.cvtColor(blur, cv2.COLOR_BGR2HSV)[..., 1]
    glass = cv2.morphologyEx((s > C.GLASS_S_MIN).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    left, right = _spans(glass > 0)
    filled = np.zeros_like(glass)
    for y in np.flatnonzero(left >= 0):
        filled[y, left[y]:right[y] + 1] = 1
    if not filled.any():
        return []
    v = blur.max(axis=2)[filled > 0]
    look.glass_v = float(np.median(v))
    look.clipped = float(np.mean(v >= 250))
    lab = cv2.cvtColor(blur, cv2.COLOR_BGR2LAB).astype(np.float32)
    a0 = float(np.median(lab[..., 1][filled > 0]))
    b0 = float(np.median(lab[..., 2][filled > 0]))
    l0 = float(np.median(lab[..., 0][filled > 0]))
    chroma = np.hypot(lab[..., 1] - a0, lab[..., 2] - b0)
    cand = ((chroma > C.DOT_CHROMA_MIN) & (filled > 0)).astype(np.uint8)
    cand = cv2.morphologyEx(cand, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, labels, st, cen = cv2.connectedComponentsWithStats(cand)
    out = []
    for i in range(1, n):
        area = st[i, cv2.CC_STAT_AREA] / pm**2
        cx, cy = cen[i]
        yy = int(round(cy))
        rows = slice(max(yy - 2, 0), yy + 3)
        ls, rs = left[rows], right[rows]
        ls, rs = ls[ls >= 0], rs[rs >= 0]
        if ls.size == 0:
            continue
        l, r = float(np.median(ls)), float(np.median(rs))
        half = (r - l + 1) / 2
        sel = labels == i
        b = Blob(
            x=x0 + cx / g, y=y0 + cy / g, area_mm2=float(area),
            light=float(np.median(lab[..., 0][sel])), light_rel=float(np.median(lab[..., 0][sel]) - l0),
            chroma=float(np.median(chroma[sel])),
            width_frac=float(st[i, cv2.CC_STAT_WIDTH] / (2 * half)),
            aspect=float(st[i, cv2.CC_STAT_WIDTH] / st[i, cv2.CC_STAT_HEIGHT]),
            q=float((cx - (l + r) / 2) / half), half_mm=float(half / pm),
        )
        if area < C.DOT_MIN_MM2:
            b.side = "small"
        elif b.width_frac >= C.RING_MIN_FRAC:
            b.side = "ring"
        else:
            b.side = "front" if (b.chroma >= C.FRONT_CHROMA_MIN and b.score >= C.FRONT_SCORE_MIN
                                 and area >= C.FRONT_AREA_MM2) else "back"
        out.append(b)
    return out


def _pick(blobs: list[Blob]) -> Blob | None:
    """앞쪽 점이 있으면 그중 가장 큰 것, 없으면 가장 큰 뒤쪽 점."""
    for side in ("front", "back"):
        c = [b for b in blobs if b.side == side]
        if c:
            return max(c, key=lambda b: b.area_mm2 * b.chroma)
    return None


# ---------- 전체 ----------

def analyze(img: np.ndarray, already_upright: bool = False) -> Look:
    up = img if already_upright else upright(img)
    ppm = scale_of(up)
    look = Look(state="empty", px_per_mm=ppm)

    seg, bg = _glass(up, ppm)
    look.background = tuple(round(float(x), 1) for x in bg)
    look.gains = tuple(round(float(x), 2) for x in np.clip(C.BG_REF / bg, 0.33, 3.0))
    if max(look.gains) > C.GAIN_WARN or min(look.gains) < 1 / C.GAIN_WARN:
        look.why = f"배경 {look.background}가 기준 {C.BG_REF:.0f}과 많이 다름 — 노출 · 화이트밸런스 또는 BG_REF 확인. "
    if seg is None:
        look.why += "유리 없음"
        return look
    comp, raw, f, gains = seg
    k = 1 / C.SEG_PX_PER_MM                                       # 줄인 사진 1 px = k mm
    cs, _ = cv2.findContours(comp.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    look.outline = [(c / f).astype(np.int32) for c in cs]

    width = _width_profile(comp, raw) * k                         # mm, 줄마다
    rows = np.flatnonzero(width > 0)
    tip = int(rows[0])
    look.tip_y = tip / f
    look.height_mm = round(C.BASE_MM - tip * k, 1)

    z0, z1 = (int((C.BASE_MM - C.BODY_ZONE_MM[1]) / k), int((C.BASE_MM - C.BODY_ZONE_MM[0]) / k))
    body = width[max(z0, tip):z1]
    body = body[body > 0]
    if body.size == 0:
        look.state = "unknown"
        look.why += "몸통이 안 보임"
        return look
    dia = float(np.percentile(body, C.BODY_PCT))
    look.diameter_mm = round(dia, 2)

    # 좌우 위치: 몸통 구간에서 폭이 거의 다 보이는 줄 (퍽 날개에 안 가린 줄)의 좌우 끝 가운데
    lc, rc = _spans(comp)
    zr = np.arange(max(z0, tip), min(z1, len(width)))
    zr = zr[(lc[zr] >= 0) & (width[zr] >= 0.9 * dia)]
    if zr.size:
        cx = float(np.median((lc[zr] + rc[zr] + 1) / 2.0)) * k
        ref = C.REF_X_MM if C.REF_X_MM is not None else comp.shape[1] * k / 2.0
        look.cx_mm = round(cx, 2)
        look.shift_mm = round(C.SHIFT_SIGN * (cx - ref), 2)
        w_s = comp.shape[1]
        e = C.EDGE_MM / k
        look.edge = bool(lc[zr].min() <= C.SEARCH_X[0] * w_s + e or rc[zr].max() >= C.SEARCH_X[1] * w_s - 1 - e)

    # 크기 · 새 · 열림
    group = {n: v for n, v in C.SIZES.items() if v[0][0] <= dia < v[0][1]}
    if not group:
        look.state = "unknown"
        look.why += f"지름 {dia:.1f} mm는 표에 없음"
        return look
    h = look.height_mm
    best = min(group, key=lambda n: abs(h - group[n][1]))
    if abs(h - group[best][1]) <= C.HEIGHT_TOL_MM:
        look.state, look.size = "new", best
    elif h < min(v[1] for v in group.values()) - C.OPENED_GAP_MM:
        look.state = "opened"
        look.size = min(group, key=lambda n: abs(h - group[n][2]))
        look.why += f"끝 높이 {h:.1f} mm — 새 앰플보다 낮음"
        return look
    else:
        look.state = "unknown"
        look.why += f"끝 높이 {h:.1f} mm가 {'·'.join(group)} 어디에도 안 맞음"
        return look

    # 목: 어깨(몸통 폭의 80 %) 바로 위에서 가장 잘록한 줄
    sm = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(width, 2, mode="edge"), 5), axis=1)
    after = np.flatnonzero(sm[tip + int(3 / k):] >= 0.8 * dia)
    if after.size == 0:
        look.state = "unknown"
        look.why += "어깨를 못 찾음"
        return look
    shoulder = tip + int(3 / k) + int(after[0])
    a = max(tip + 1, shoulder - int(C.NECK_SEARCH_MM / k))
    neck = a + int(np.argmin(sm[a:shoulder]))
    look.neck_y = neck / f
    look.neck_mm = round(C.BASE_MM - neck * k, 1)

    # 점
    zy0 = int((tip + C.DOT_ZONE[0] * (neck - tip)) / f)
    zy1 = int((neck + C.DOT_ZONE[1] / k) / f)
    lc, rc = _spans(comp[int(zy0 * f):int(zy1 * f) + 1])
    xs = np.concatenate([lc[lc >= 0], rc[rc >= 0]])
    pad = int(1.0 * ppm)
    zx0, zx1 = max(int(xs.min() / f) - pad, 0), min(int(xs.max() / f) + pad, up.shape[1])
    look.zone = (zx0, zy0, zx1, zy1)
    look.blobs = _blobs(up, ppm, look.zone, gains, look)
    if look.clipped > C.CLIPPED_MAX:
        look.why += f"머리 유리의 {look.clipped:.0%}가 하얗게 날아감 — 노출을 줄일 것. "
    dot = _pick(look.blobs)
    look.chosen = dot
    if dot is None:
        look.dot, look.align_deg = "none", 180.0
        look.why += "점 없음 → 180° 돌려 다시"
    elif dot.side == "back":
        look.dot, look.align_deg = "back", 180.0
        look.why += "뒤쪽 점 → 180° 돌려 다시"
    else:
        look.dot = "front"
        look.dot_deg = round(_theta(dot.q, dot.half_mm), 1)
        done = abs(look.dot_deg) <= C.ALIGN_OK_DEG
        look.align_deg = 0.0 if done else round(-look.dot_deg * C.ALIGN_SIGN, 1)
        look.why += "정렬됨" if done else f"점 {look.dot_deg:+.1f}° → ALIGN {look.align_deg:+.1f}"
    return look


def draw(up: np.ndarray, look: Look) -> np.ndarray:
    """세운 사진에 판정을 그림 (putText는 한글을 못 써서 영어)."""
    out = up.copy()
    t = max(2, int(look.px_per_mm / 10))
    cv2.drawContours(out, look.outline, -1, (255, 160, 0), t)
    if look.tip_y is not None:
        cv2.line(out, (0, int(look.tip_y)), (out.shape[1], int(look.tip_y)), (255, 160, 0), t)
    if look.neck_y is not None:
        cv2.line(out, (0, int(look.neck_y)), (out.shape[1], int(look.neck_y)), (0, 200, 255), t)
    if look.zone:
        x0, y0, x1, y1 = look.zone
        cv2.rectangle(out, (x0, y0), (x1, y1), (200, 200, 200), t)
    col = {"front": (0, 255, 0), "back": (0, 140, 255), "ring": (255, 0, 255), "small": (128, 128, 128)}
    for b in look.blobs:
        cv2.circle(out, (int(b.x), int(b.y)), int(1.5 * look.px_per_mm), col.get(b.side, (255, 255, 255)), t)
    label = f"{look.state} {look.size or ''} d{look.diameter_mm} h{look.height_mm}  dot {look.dot}"
    if look.dot_deg is not None:
        label += f" {look.dot_deg:+.0f}deg"
    cv2.putText(out, label, (20, int(4 * look.px_per_mm)), cv2.FONT_HERSHEY_SIMPLEX, look.px_per_mm / 12, (0, 0, 255), t)
    return out
