"""k6 정렬 순서 — 사진 판정(Look)을 받아 다음에 퍽을 얼마나 돌릴지 정한다. Pi 순서 프로그램 (live/seq.py)이 쓴다.

    slip = Slip()                       # 앰플이 바뀌어도 이어서 쓴다 (미끄러짐을 배움)
    st = AlignState()
    while True:
        look = analyze(찍기())
        act, deg = next_turn(look, st, slip)
        if act == "turn":  Pico에 f"ALIGN {deg}" → 답을 기다림 → 다시 찍기
        elif act == "jiggle": 레일을 뒤로 갔다 제자리로 (퍽 붙이기) → 다시 찍기
        else:              끝 (act: done · nodot · skip · sign · giveup)

규칙 (FIRMWARE_v39b §4 + 확인 사진 12/6, 미끄러짐 12/8):
- 퍽은 마찰 때문에 모터보다 덜 돈다 (박도울 12/8: 90° → 약 45°). 그래서 명령 = 필요한 각도 ÷ 비율 (처음 0.5),
  돌린 뒤 다시 찍어 실제로 돈 양 ÷ 명령으로 비율을 고친다 (Slip). 맞을 때까지 되풀이 (최대 ALIGN_MAX_FIX번)
- 돌렸는데 점이 거의 그대로면 퍽이 클러치 자석에 덜 붙은 것 (12/8 박도울: "카메라는 기준점에 왔다고 보는데
  요람과 정렬모터 자석이 딱 붙지 않아 퍽이 안 돎") → 'jiggle' (레일을 앞뒤로 움직여 붙인 뒤 다시 돌림).
  비율은 배우지 않는다 (예전엔 비율을 줄여 더 크게 돌렸다 → 붙은 뒤에 너무 많이 돎). ALIGN_JIGGLE_MAX번 넘으면 'giveup'
- 점이 가운데 ±ALIGN_OK_DEG (30°) 안이면 끝 (12/8 박도울)
- 돌렸더니 점이 반대로 가며 더 멀어지면 ALIGN 부호가 반대 → 'sign' (config.ALIGN_SIGN을 뒤집을 것)
- 앞쪽 점이 안 보이면 (뒤쪽 · 없음) 퍽 기준 120°씩 돌리며 찾는다. 뒤쪽 점이 돌린 뒤에도 같은 자리면 안 돈 것 →
  'jiggle'. 세 번 (퍽 기준 한 바퀴) 돌려도 앞쪽 점이 없으면 붙여 보고 다시 (붙이기는 모두 ALIGN_JIGGLE_MAX번까지),
  다 붙여 본 뒤 여섯 번에도 없으면 'nodot' (순서 프로그램은 깨지 않는다 — 12/8 박도울 "점은 무조건 찾도록")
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
STUCK_RATIO = 0.12       # 잰 비율이 이보다 작으면 '거의 안 돎' (퍽이 덜 붙음 → 붙이기)
SIGN_MARGIN_DEG = 10.0   # 돌렸더니 반대로 가며 이만큼 넘게 더 멀어지면 부호가 반대
SEARCH_JIGGLE_AFTER = 3  # 앞쪽 점 없이 이만큼 찾아 돌렸으면 (퍽 기준 한 바퀴) 퍽이 안 붙었을 수 있다 → 한 번 붙여 봄
BACK_SAME_Q = 0.15       # 돌린 뒤에도 뒤쪽 점이 이만큼 안에 그대로 있으면 안 돈 것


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

    def command(self, puck_deg: float) -> float:
        """퍽을 puck_deg만큼 돌리려면 보낼 ALIGN (°)."""
        return round(_clamp(puck_deg / self.ratio, -C.ROT_CMD_MAX, C.ROT_CMD_MAX), 1)


@dataclass
class AlignState:
    shots: int = 0          # 판정한 사진 수
    searches: int = 0       # 점이 안 보여 돌린 횟수
    fixes: int = 0          # 앞쪽 점을 보고 고친 횟수
    jiggles: int = 0        # 퍽 붙이기 (레일 앞뒤) 횟수
    since_jiggle: int = 0   # 마지막 붙이기 뒤 앞쪽 점 없이 찾아 돌린 횟수
    last_back_q: float | None = None  # 지난번 뒤쪽 점 자리 (돌린 뒤 그대로면 안 돈 것)
    last_search: float = 0.0  # 그 뒤에 보낸 찾기 회전
    last_deg: float | None = None  # 지난번 앞쪽 점 각도
    last_cmd: float = 0.0   # 그 뒤에 보낸 ALIGN (앞쪽 점을 보고 고친 것일 때만)
    turned: float = 0.0     # 지금까지 보낸 ALIGN 합 (기록용)
    obs: list = field(default_factory=list)


def _jiggle(st: AlignState) -> tuple[str, float]:
    st.jiggles += 1
    st.since_jiggle = 0
    st.last_deg, st.last_cmd = None, 0.0      # 붙이는 동안 조금 돌았을 수 있다 → 그 전 사진과 비교하지 않음
    st.last_back_q, st.last_search = None, 0.0
    return "jiggle", 0.0


def next_turn(look: Look, st: AlignState, slip: Slip | None = None) -> tuple[str, float]:
    """→ (동작, 각도). 동작: turn (각도만큼 ALIGN 후 다시 찍기) · jiggle (퍽 붙이기 후 다시 찍기) ·
    done · nodot · skip · sign · giveup."""
    slip = slip if slip is not None else Slip()
    st.shots += 1
    if look.state != "new":
        return "skip", 0.0

    if look.dot == "front":
        st.last_back_q, st.last_search = None, 0.0
        st.since_jiggle = 0
        deg = look.dot_deg
        if st.last_deg is not None and abs(st.last_cmd) >= MIN_LEARN_CMD:
            # 명령 m (모터) 뒤 점이 last → deg. 퍽이 돈 양 (명령 단위) = (deg − last) × 부호
            obs = (deg - st.last_deg) * C.ALIGN_SIGN / st.last_cmd
            st.obs.append(round(obs, 3))
            if obs < -0.15 and abs(deg) > abs(st.last_deg) + SIGN_MARGIN_DEG:
                return "sign", 0.0          # 반대로 돌며 더 멀어짐 → 부호가 반대
            if obs < STUCK_RATIO and abs(deg) > C.ALIGN_OK_DEG:
                # 점이 거의 그대로 → 퍽이 클러치에 덜 붙었다. 비율은 그대로 두고 붙인 뒤 같은 식으로 다시
                return _jiggle(st) if st.jiggles < C.ALIGN_JIGGLE_MAX else ("giveup", 0.0)
            if obs >= STUCK_RATIO:
                slip.learn(obs)
        if abs(deg) <= C.ALIGN_OK_DEG:
            return "done", 0.0
        if st.fixes >= C.ALIGN_MAX_FIX:
            return "giveup", 0.0
        st.fixes += 1
        st.last_deg = deg
        st.last_cmd = slip.command(-deg * C.ALIGN_SIGN)
        st.turned += st.last_cmd
        return "turn", st.last_cmd

    # 뒤쪽 · 없음 — 이 사진으로는 얼마나 돌았는지 모른다 (뒤쪽 점이 그대로인지만 본다)
    st.last_deg, st.last_cmd = None, 0.0
    q = getattr(getattr(look, "chosen", None), "q", None) if look.dot == "back" else None
    if (q is not None and st.last_back_q is not None and abs(st.last_search) >= MIN_LEARN_CMD
            and abs(q - st.last_back_q) < BACK_SAME_Q):
        return _jiggle(st) if st.jiggles < C.ALIGN_JIGGLE_MAX else ("giveup", 0.0)
    if st.since_jiggle >= SEARCH_JIGGLE_AFTER and st.jiggles < C.ALIGN_JIGGLE_MAX:
        return _jiggle(st)                  # 퍽 기준 한 바퀴를 찾아도 없음 → 안 붙었을 수 있어 붙여 보고 다시
    if st.since_jiggle >= len(SEARCH_TURNS):
        return "nodot", 0.0
    turn = slip.command(SEARCH_TURNS[st.since_jiggle])
    st.searches += 1
    st.since_jiggle += 1
    st.turned += turn
    st.last_back_q, st.last_search = q, turn
    return "turn", turn
