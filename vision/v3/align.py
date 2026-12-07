"""k6 정렬 순서 — 사진 판정(Look)을 받아 다음에 퍽을 얼마나 돌릴지 정한다. Pi 순서 프로그램 (live/seq.py)이 쓴다.

    slip = Slip()                       # 앰플이 바뀌어도 이어서 쓴다 (미끄러짐을 배움)
    st = AlignState()
    while True:
        look = analyze(찍기())
        act, deg = next_turn(look, st, slip)
        if act == "turn":  Pico에 f"ALIGN {deg}" → 답을 기다림 → 다시 찍기
        else:              끝 (act: done · nodot · skip · sign · giveup)

규칙 (FIRMWARE_v39b §4 + 확인 사진 12/6, 미끄러짐 12/8):
- 퍽은 마찰 때문에 모터보다 덜 돈다 (박도울 12/8: 90° → 약 45°). 그래서 명령 = 필요한 각도 ÷ 비율 (처음 0.5),
  돌린 뒤 다시 찍어 실제로 돈 양 ÷ 명령으로 비율을 고친다 (Slip). 맞을 때까지 되풀이 (최대 ALIGN_MAX_FIX번)
- 돌렸는데 거의 안 돌면 비율을 줄여 (= 더 크게 돌려) 다시. ALIGN_STUCK_MAX번 이어지면 포기 → 정렬 없이 깸
- 돌렸더니 점이 반대로 가며 더 멀어지면 ALIGN 부호가 반대 → 'sign' (config.ALIGN_SIGN을 뒤집을 것)
- 앞쪽 점이 안 보이면 (뒤쪽 · 없음) 퍽 기준 120°씩 최대 6번 돌리며 찾고, 그래도 없으면 'nodot'
  (OPC가 아닌 앰플 — 방향 상관없이 깸)
- 빈 · 열림 · 모름은 'skip' (정렬 안 함)
"""

from __future__ import annotations

from dataclasses import dataclass, field

from . import config as C
from .look import Look

SEARCH_TURNS = (120.0,) * 6   # 앞쪽 점이 안 보일 때 퍽을 돌리는 각도 (명령은 ÷ 비율), 최대 6번.
#   180° 배수를 쓰면 비율을 잘못 짐작했을 때 (예: 실제 1.0 · 짐작 0.5 → 360°) 같은 자리만 다시 본다.
#   12/8 비교: 비율 0.25~1.15 · 흩어짐 20 % · 시작 각도 72개 × 씨앗 6 = 3,024번에서 120°만 실패 0
MIN_LEARN_CMD = 12.0     # 이보다 작게 돌린 것으로는 비율을 배우지 않는다 (각도 잡음 ±5°에 묻힘)
STUCK_RATIO = 0.08       # 잰 비율이 이보다 작으면 '거의 안 돎'


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


@dataclass
class Slip:
    """퍽 ÷ 모터 회전 비율. 순서 프로그램 하나가 계속 들고 있으며 배운다."""
    ratio: float = field(default_factory=lambda: C.ROT_RATIO_START)
    seen: list = field(default_factory=list)       # 잰 비율 기록 (최근 것)

    def learn(self, obs: float):
        lo, hi = C.ROT_RATIO_RANGE
        self.seen = (self.seen + [round(obs, 3)])[-20:]
        self.ratio = _clamp((1 - C.ROT_LEARN) * self.ratio + C.ROT_LEARN * _clamp(obs, lo, hi), lo, hi)

    def stuck(self):
        """거의 안 돌았다 → 다음엔 더 크게 (비율을 줄인다)."""
        self.ratio = max(C.ROT_RATIO_RANGE[0], self.ratio * 0.65)

    def command(self, puck_deg: float) -> float:
        """퍽을 puck_deg만큼 돌리려면 보낼 ALIGN (°)."""
        return round(_clamp(puck_deg / self.ratio, -C.ROT_CMD_MAX, C.ROT_CMD_MAX), 1)


@dataclass
class AlignState:
    shots: int = 0          # 판정한 사진 수
    searches: int = 0       # 점이 안 보여 돌린 횟수
    fixes: int = 0          # 앞쪽 점을 보고 고친 횟수
    stuck: int = 0          # 돌렸는데 거의 안 돈 것이 이어진 수
    last_deg: float | None = None  # 지난번 앞쪽 점 각도
    last_cmd: float = 0.0   # 그 뒤에 보낸 ALIGN (앞쪽 점을 보고 고친 것일 때만)
    turned: float = 0.0     # 지금까지 보낸 ALIGN 합 (기록용)
    obs: list = field(default_factory=list)


def next_turn(look: Look, st: AlignState, slip: Slip | None = None) -> tuple[str, float]:
    """→ (동작, 각도). 동작: turn (각도만큼 ALIGN 후 다시 찍기) · done · nodot · skip · sign · giveup."""
    slip = slip if slip is not None else Slip()
    st.shots += 1
    if look.state != "new":
        return "skip", 0.0

    if look.dot == "front":
        deg = look.dot_deg
        if st.last_deg is not None and abs(st.last_cmd) >= MIN_LEARN_CMD:
            # 명령 m (모터) 뒤 점이 last → deg. 퍽이 돈 양 (명령 단위) = (deg − last) × 부호
            obs = (deg - st.last_deg) * C.ALIGN_SIGN / st.last_cmd
            st.obs.append(round(obs, 3))
            if obs < -0.15 and abs(deg) > abs(st.last_deg) + C.ALIGN_OK_DEG:
                return "sign", 0.0          # 반대로 돌며 더 멀어짐 → 부호가 반대
            if obs < STUCK_RATIO:
                st.stuck += 1
                slip.stuck()
            else:
                st.stuck = 0
                slip.learn(obs)
        if abs(deg) <= C.ALIGN_OK_DEG:
            return "done", 0.0
        if st.stuck >= C.ALIGN_STUCK_MAX or st.fixes >= C.ALIGN_MAX_FIX:
            return "giveup", 0.0
        st.fixes += 1
        st.last_deg = deg
        st.last_cmd = slip.command(-deg * C.ALIGN_SIGN)
        st.turned += st.last_cmd
        return "turn", st.last_cmd

    # 뒤쪽 · 없음 — 이 사진으로는 얼마나 돌았는지 모른다
    st.last_deg, st.last_cmd = None, 0.0
    if st.searches >= len(SEARCH_TURNS):
        return "nodot", 0.0
    turn = slip.command(SEARCH_TURNS[st.searches])
    st.searches += 1
    st.turned += turn
    return "turn", turn
