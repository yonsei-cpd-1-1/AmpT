"""AmpT 라이브 화면 — k6 카메라 영상과 비전 판정 값을 웹 페이지로 내보낸다 (12/7).

    python3 -m live --sim            # 맥에서 사진 · 가짜 Pico로 전체를 돌려 봄
    python3 -m live                  # Pi에서 실제 카메라
    python3 -m live --pico /dev/serial0

이 서버는 기계를 움직이는 명령을 보내지 않는다 (읽기만). 쓰는 법은 live/README.md.
"""
