"""두 번째 영상 (폰 카메라) — 켜고 끄기와 링크 만들기.

영상 자체는 이 서버를 지나가지 않는다. 폰 브라우저 → VDO.Ninja (WebRTC) → 보는 브라우저.
여기서는 '지금 켜져 있는지'와 스트림 이름만 들고, 화면에 보기 링크를 알려 준다 (메시지 t="cam2").
"""

from __future__ import annotations

import os
import re
import secrets
import string

from . import config as L

ID_OK = re.compile(r"^[A-Za-z0-9]{8,64}$")
_ABC = string.ascii_lowercase + string.digits


def new_id() -> str:
    return "".join(secrets.choice(_ABC) for _ in range(16))


def read() -> str | None:
    try:
        with open(os.path.expanduser(L.CAM2_FILE), encoding="utf-8") as f:
            s = f.read().strip()
    except OSError:
        return None
    return s if ID_OK.match(s) else None


def write(sid: str | None):
    p = os.path.expanduser(L.CAM2_FILE)
    if sid is None:
        if os.path.exists(p):
            os.remove(p)
        return
    if not ID_OK.match(sid):
        raise ValueError("스트림 이름은 영문 · 숫자 8~64자")
    with open(p, "w", encoding="utf-8") as f:
        f.write(sid + "\n")
    os.chmod(p, 0o600)


def push_url(sid: str) -> str:
    return L.CAM2_PUSH.format(id=sid)


def msg(sid: str | None, ts: float = 0.0) -> dict:
    """화면으로 가는 메시지. 꺼져 있으면 view가 None."""
    return {"t": "cam2", "ts": round(ts, 3), "view": L.CAM2_VIEW.format(id=sid) if sid else None,
            "flip": bool(L.CAM2_FLIP)}
