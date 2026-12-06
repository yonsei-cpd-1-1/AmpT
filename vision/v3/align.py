"""k6 정렬 순서 — 사진 판정(Look)을 받아 다음에 퍽을 얼마나 돌릴지 정한다. Pi 순서 프로그램(배선 페이지 gf-8)이 쓴다.

    st = AlignState()
    while True:
        look = analyze(찍기())
        act, deg = next_turn(look, st)
        if act == "turn":  Pico에 f"ALIGN {deg}" → 답을 기다림 → 다시 찍기
        else:              끝 (act: done · nodot · skip · sign · giveup)

규칙 (FIRMWARE_v39b §4 + 확인 사진, 12/6 Claude):
- 앞쪽 점: −θ만큼 돌리고 한 장 더 찍어 |θ| ≤ ALIGN_OK_DEG인지 본다. 안 맞으면 다시 고침 (최대 MAX_FIX번)
- 고쳤는데 앞쪽 점이 가운데서 더 멀어지면 ALIGN 부호가 반대 → 'sign' (config.ALIGN_SIGN을 뒤집을 것).
  부호는 조립 시험에서 한 번 확인하면 바뀌지 않는다 — 그 뒤로 'sign'이 나오면 회전 모터 배선 · 설정을 볼 것
- 앞쪽 점이 안 보이면 (뒤쪽 · 없음) 180° → 90° → 180° 돌리며 최대 4장 (0 · 180 · 270 · 90°), 그래도 없으면 'nodot'
  (OPC가 아닌 앰플 — 방향 상관없이 깸)
- 빈 · 열림 · 모름은 'skip' (정렬 안 함)
"""

from __future__ import annotations

from dataclasses import dataclass

from . import config as C
from .look import Look

MAX_FIX = 2                       # 앞쪽 점을 보고 고치는 최대 횟수 (첫 회전 포함)
SEARCH_TURNS = (180.0, 90.0, 180.0)  # 앞쪽 점이 안 보일 때 차례로 돌리는 각도 → 0 · 180 · 270 · 90° 네 방향


@dataclass
class AlignState:
    shots: int = 0          # 판정한 사진 수
    searches: int = 0       # 점이 안 보여 돌린 횟수
    fixes: int = 0          # 앞쪽 점을 보고 고친 횟수
    last_deg: float | None = None  # 지난번 앞쪽 점 각도 (부호 확인용)
    turned: float = 0.0     # 지금까지 돌린 합 (기록용)


def next_turn(look: Look, st: AlignState) -> tuple[str, float]:
    """→ (동작, 각도). 동작: turn (각도만큼 ALIGN 후 다시 찍기) · done · nodot · skip · sign · giveup."""
    st.shots += 1
    if look.state != "new":
        return "skip", 0.0

    if look.dot == "front":
        deg = look.dot_deg
        if abs(deg) <= C.ALIGN_OK_DEG:
            return "done", 0.0
        if st.last_deg is not None and abs(deg) > abs(st.last_deg) + C.ALIGN_OK_DEG:
            return "sign", 0.0          # 고쳤더니 더 멀어짐 → 부호가 반대
        if st.fixes >= MAX_FIX:
            return "giveup", 0.0
        st.fixes += 1
        st.last_deg = deg
        turn = round(-deg * C.ALIGN_SIGN, 1)
        st.turned += turn
        return "turn", turn

    # 뒤쪽 · 없음
    st.last_deg = None
    if st.searches >= len(SEARCH_TURNS):
        return "nodot", 0.0
    turn = SEARCH_TURNS[st.searches]
    st.searches += 1
    st.turned += turn
    return "turn", turn
