"""로드셀 힘을 시간과 함께 CSV로 남기고, 멈춘 구간 (힘이 0.5초 넘게 거의 같은 곳)마다 평균을 찍는다.
손으로 축을 한 칸씩 돌리고 손을 뗀 채 기다리는 시험용 (12/6 끌림 점검).

  .venv/bin/python tools/lc_log.py 120 logs/drag_hand.csv      TARE 뒤 120초 기록

- 12 V를 끈 채 USB만으로도 된다 (HX711은 Pico 3V3로 켜짐).
- TARE는 시작할 때 한 번. 시작 전에 손을 떼고 둔다.
"""
import re
import sys
import time

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import pico_send as ps  # noqa: E402


def main():
    sec = float(sys.argv[1]) if len(sys.argv) > 1 else 60
    out = sys.argv[2] if len(sys.argv) > 2 else None
    s = ps.open_port()
    print(ps.send(s, "TARE"))
    s.write(b"LC on\n")
    t0 = time.time()
    end, buf, rows = t0 + sec, b"", []
    nxt = t0
    while time.time() < end:
        buf += s.read(4096)
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            l = line.decode("utf-8", "replace").strip()
            m = re.search(r"F=(-?[0-9.]+)", l)
            if l.startswith("LC") and m:
                rows.append((time.time() - t0, float(m.group(1))))
        if time.time() >= nxt:
            if rows:
                print("%5.1f s  F=%6.2f" % rows[-1], flush=True)
            nxt += 2.0
    s.write(b"LC off\n")
    time.sleep(0.3)
    s.close()
    if out:
        with open(out, "w") as f:
            f.write("t_s,F_N\n")
            for t, F in rows:
                f.write("%.3f,%.3f\n" % (t, F))
        print("저장:", out, len(rows), "샘플")
    # 멈춘 구간: 0.6초 넘게 ±0.15 N 안에 머문 곳
    segs, i = [], 0
    while i < len(rows):
        j = i
        while j + 1 < len(rows) and abs(rows[j + 1][1] - rows[i][1]) < 0.15:
            j += 1
        if rows[j][0] - rows[i][0] >= 0.6:
            seg = rows[i:j + 1]
            segs.append((seg[0][0], seg[-1][0], sum(x[1] for x in seg) / len(seg)))
        i = j + 1
    print("멈춘 구간 (시작 s ~ 끝 s : 평균 N)")
    for a, b, F in segs:
        print("  %5.1f ~ %5.1f : %6.2f" % (a, b, F))


if __name__ == "__main__":
    main()
