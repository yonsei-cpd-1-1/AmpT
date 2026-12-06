"""맥에서 Pico(ampt3)에 명령을 보내고 OK/ERR 답까지 받아 찍는다 — 기계 시험을 Claude가 직접 할 때 쓰는 도구.

  .venv/bin/python tools/pico_send.py "SET door_ignore 1" "SET lock_ignore 1" "RESUME" "STATUS"
  .venv/bin/python tools/pico_send.py --wait 10 "JOG x -5 4"      10초 뒤에 보냄 (사람이 보고 있을 시간)
  .venv/bin/python tools/pico_send.py --watch 30                  30초 동안 0.5초마다 STATUS의 SW (원점 스위치) 기록
  .venv/bin/python tools/pico_send.py --lc 25                     TARE 뒤 25초 동안 로드셀 힘 기록

- tools/pico.sh term 창이 열려 있으면 닫는다 (포트는 한 번에 한 프로그램만).
- 켜는 순서는 12 V → USB, 끄는 순서는 USB → 12 V (USB가 꽂힌 채 12 V를 켜고 끄면 Pico USB가 멈춤 — 12/6).
- 한 명령의 답이 40초 안에 안 오면 거기서 멈춘다. 같은 결과를 보기 전에 다음 이동 명령을 잇지 않는다.
- 값 읽기는 `CONFIG` (`SET <이름> ?`은 그 값을 **비운다** — 12/6 x_touch_2를 비웠다가 되돌림).
"""
import glob
import re
import sys
import time

import serial


def port():
    ps = sorted(glob.glob("/dev/cu.usbmodem*")) or sorted(glob.glob("/dev/ttyACM*"))
    if not ps:
        sys.exit("Pico가 안 보임 — USB를 꽂았는지 (12 V 먼저 켜고 USB)")
    return ps[0]


def open_port():
    s = serial.Serial(port(), 115200, timeout=0.05)
    time.sleep(0.3)
    s.reset_input_buffer()
    return s


def send(s, cmd, tmo=40.0):
    s.write((cmd + "\n").encode())
    print(">", cmd, flush=True)
    t0, buf = time.time(), b""
    while time.time() - t0 < tmo:
        buf += s.read(4096)
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            l = line.decode("utf-8", "replace").strip()
            if not l:
                continue
            print("  ", l, flush=True)
            if l.startswith("OK") or l.startswith("ERR"):
                return l
    print("   (시간 초과)", flush=True)
    return None


def watch(s, sec):
    end, miss = time.time() + sec, 0
    while time.time() < end:
        r = send_quiet(s, "STATUS", 0.5)
        if r:
            miss = 0
            f = dict(x.split("=", 1) for x in r.split() if "=" in x)
            print(time.strftime("%H:%M:%S"), "SW=" + f.get("SW", ""), "DOOR=" + f.get("DOOR", ""), "F=" + f.get("F", ""), flush=True)
        else:
            miss += 1
            print(time.strftime("%H:%M:%S"), "답 없음", flush=True)
            if miss >= 6:
                print("끊김 — USB 뽑기 → 12 V 끄기 → 12 V 켜기 → USB 꽂기")
                return


def send_quiet(s, cmd, tmo):
    s.write((cmd + "\n").encode())
    t0, buf = time.time(), b""
    while time.time() - t0 < tmo:
        buf += s.read(4096)
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            l = line.decode("utf-8", "replace").strip()
            if l.startswith("OK") or l.startswith("ERR"):
                return l
    return None


def lc(s, sec):
    print(send(s, "TARE"))
    s.write(b"LC on\n")
    end, buf, fs = time.time() + sec, b"", []
    while time.time() < end:
        buf += s.read(4096)
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            l = line.decode("utf-8", "replace").strip()
            m = re.search(r"F=(-?[0-9.]+)", l)
            if l.startswith("LC") and m:
                fs.append(float(m.group(1)))
                print(time.strftime("%H:%M:%S"), "F=%6.2f" % fs[-1], flush=True)
    s.write(b"LC off\n")
    time.sleep(0.3)
    if fs:
        print("샘플 %d개, 최대 %.2f N, 최소 %.2f N" % (len(fs), max(fs), min(fs)))


def main():
    a = sys.argv[1:]
    wait = 0.0
    if a[:1] == ["--wait"]:
        wait, a = float(a[1]), a[2:]
    s = open_port()
    if wait:
        print("%g초 뒤에 보냄" % wait, flush=True)
        time.sleep(wait)
    if a[:1] == ["--watch"]:
        watch(s, float(a[1]))
    elif a[:1] == ["--lc"]:
        lc(s, float(a[1]))
    else:
        for c in a:
            if send(s, c) is None:
                break
            time.sleep(0.15)
    s.close()


if __name__ == "__main__":
    main()
