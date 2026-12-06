"""진짜 사진에서 유리를 지워 만든 가짜 '열린 앰플' · '빈 퍽' 사진 (12/6에는 그런 사진이 없어서).

지운 자리는 같은 줄에서 왼쪽으로 떨어진 배경(검은 시트)을 옮겨 붙인다. 깨진 단면의 들쭉날쭉함은 없다 →
기계 시험 때 진짜 사진으로 다시 확인할 것.
"""

from __future__ import annotations

import numpy as np

from . import config as C
from .look import Look


def _erase(up: np.ndarray, look: Look, y_end: int, pad_mm: float = 1.5) -> np.ndarray:
    """윤곽의 y_end 줄 위쪽을 배경으로 덮는다."""
    out = up.copy()
    pts = np.concatenate([c.reshape(-1, 2) for c in look.outline])
    x0, x1 = int(pts[:, 0].min()), int(pts[:, 0].max())
    pad = int(pad_mm * look.px_per_mm)
    x0, x1 = max(x0 - pad, 0), x1 + pad
    shift = (x1 - x0) + 4 * pad
    src0 = x0 - shift
    if src0 < 0:
        raise ValueError("왼쪽에 옮겨 올 배경이 모자람")
    out[:y_end, x0:x1] = up[:y_end, src0:src0 + (x1 - x0)]
    return out


def opened(up: np.ndarray, look: Look, above_neck_mm: float = 0.5) -> np.ndarray:
    """목 조금 위에서 머리를 떼어 낸 앰플."""
    return _erase(up, look, int(look.neck_y - above_neck_mm * look.px_per_mm))


def empty(up: np.ndarray, look: Look) -> np.ndarray:
    """앰플을 뺀 퍽 (기준선 위만 — 그 아래는 원래 앰플을 찾지 않는 곳)."""
    return _erase(up, look, int((C.BASE_MM + 1.0) * look.px_per_mm))
