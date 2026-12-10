"""12/6 책상 사진 (vision/shots_v3)을 쓰는 시험은 그 사진의 기준선으로 돌린다 — config.BASE_MM은 기계 k6 값 (12/8)."""

import pytest

from vision.v3 import config as C


@pytest.fixture(autouse=True)
def _desk_baseline(monkeypatch):
    monkeypatch.setattr(C, "BASE_MM", C.BASE_MM_DESK)
