#!/usr/bin/env python3
"""(Pi에서) 3차 벤치 시험 — 버튼 · 토글 입력 로그, Pico와 UART 확인.

    python3 ~/AmpT/tools/pi_inputs.py          # 버튼 · 토글을 누르고 뗄 때마다 한 줄 (끝내기 Ctrl+C)
    python3 ~/AmpT/tools/pi_inputs.py --ping   # /dev/serial0으로 PING → Pico(bench3)가 PONG을 돌려주는지

결선 (③ E-6 #30): 버튼 = Pi 11번 (GPIO17) ↔ 9번 (GND), 토글 = Pi 13번 (GPIO27) ↔ 14번 (GND).
내부 풀업이라 안 누름 = HIGH, 누름 = LOW. 버튼 · 토글은 Pi에 달려 있어서 Pico bench3로는 못 본다.
UART (③ E-6 #10 · #11): Pi 8번 (TXD) → Pico 2번 (GP1), Pi 10번 (RXD) ← Pico 1번 (GP0).
먼저 raspi-config에서 시리얼 포트 하드웨어를 켜고 로그인 셸은 끈다 (wiring3 ga-12).
"""

import sys
import time

BUTTON, TOGGLE = 17, 27


def inputs():
    try:
        from gpiozero import Button
    except ImportError:
        sys.exit("gpiozero가 없음 → sudo apt install python3-gpiozero")
    pins = {"버튼 (GPIO17)": Button(BUTTON, pull_up=True, bounce_time=0.02),
            "토글 (GPIO27)": Button(TOGGLE, pull_up=True, bounce_time=0.02)}
    counts = {name: 0 for name in pins}

    def pressed(name):
        def f():
            counts[name] += 1
            print(f"{time.strftime('%H:%M:%S')}  {name} 누름 (LOW) #{counts[name]}", flush=True)
        return f

    def released(name):
        return lambda: print(f"{time.strftime('%H:%M:%S')}  {name} 뗌 (HIGH)", flush=True)

    for name, b in pins.items():
        b.when_pressed = pressed(name)
        b.when_released = released(name)
        print(f"{name}: 지금 {'누름' if b.is_pressed else '뗌'}")
    print("누름 / 뗌을 10회씩 해 보세요. 끝내기 Ctrl+C", flush=True)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\n" + " · ".join(f"{n} {c}회" for n, c in counts.items()))


def ping(port="/dev/serial0"):
    try:
        import serial
    except ImportError:
        sys.exit("pyserial이 없음 → sudo apt install python3-serial")
    try:
        s = serial.Serial(port, 115200, timeout=0.2)
    except serial.SerialException as e:
        sys.exit(f"{port}를 못 엶: {e}\n→ raspi-config에서 시리얼 포트 하드웨어 켜기 · 재부팅 (wiring3 ga-12)")
    ok = 0
    for i in range(1, 6):
        s.reset_input_buffer()
        s.write(b"PING\n")
        end = time.time() + 1.0
        got = b""
        while time.time() < end and b"PONG" not in got:
            got += s.read(64)
        good = b"PONG" in got
        ok += good
        print(f"PING {i}/5 → {'PONG' if good else '응답 없음'}", flush=True)
    s.close()
    if ok == 5:
        print("✓ Pi ↔ Pico UART 됨")
    else:
        print("✗ 응답 없음 → Pico에 bench3를 올렸는지, TX↔RX 엇갈림 (Pi 8 → Pico 2, Pi 10 ← Pico 1), GND 공통인지")


if __name__ == "__main__":
    ping() if "--ping" in sys.argv else inputs()
