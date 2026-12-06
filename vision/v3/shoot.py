"""Pi에서 k6 카메라로 찍고 바로 판정 (Pi 순서 프로그램 gf-8도 Camera를 그대로 쓴다). ★ 12/6 작성, Pi에서 아직 안 돌려 봄.

    cd ~/AmpT
    python3 -m vision.v3.shoot                 # 한 장 찍어 판정 한 줄 + ~/k6/k6_NN.jpg (그린 사진은 _look)
    python3 -m vision.v3.shoot --watch         # Ctrl+C 할 때까지 1초마다 (카메라 · 퍽 맞출 때)
    python3 -m vision.v3.shoot --auto          # 노출 · 화이트밸런스 자동으로 찍고 그 값을 보여 줌 → config CAM_* 에 넣을 값
    python3 -m vision.v3.shoot --name 1ml      # 이름을 붙여 저장 (1ml_01, 1ml_02 …) — 기계 사진 모으기

필요한 것 (한 번): sudo apt install -y python3-picamera2 python3-opencv python3-numpy
"""

from __future__ import annotations

import argparse
import subprocess
import time
from pathlib import Path

import cv2
import numpy as np

from . import config as C
from .look import analyze, draw, upright


class Camera:
    """카메라를 한 번 열어 두고 찍는다 (picamera2). 초점 · 노출 · 화이트밸런스는 config CAM_* 로 고정."""

    def __init__(self, auto: bool = False):
        from libcamera import controls
        from picamera2 import Picamera2

        self.cam = Picamera2()
        cfg = self.cam.create_still_configuration(main={"size": tuple(C.CAM_SIZE), "format": "RGB888"}, buffer_count=2)
        self.cam.configure(cfg)
        ctl = {"AfMode": controls.AfModeEnum.Manual, "LensPosition": float(C.CAM_LENS)}
        if not auto and C.CAM_EXPOSURE_US:
            ctl.update(AeEnable=False, ExposureTime=int(C.CAM_EXPOSURE_US), AnalogueGain=float(C.CAM_GAIN))
        if not auto and C.CAM_COLOUR_GAINS:
            ctl.update(AwbEnable=False, ColourGains=tuple(float(x) for x in C.CAM_COLOUR_GAINS))
        self.cam.set_controls(ctl)
        self.cam.start()
        time.sleep(1.5)  # 자동 노출 · 초점 렌즈가 자리 잡을 때까지

    def grab(self) -> np.ndarray:
        """퍽이 멈춘 '뒤에' 노출을 시작한 사진 (돌던 중 찍힌 묵은 사진은 버림). BGR."""
        try:
            req = self.cam.capture_request(flush=True)
        except TypeError:          # flush가 없는 옛 picamera2 → 두 장 버림
            for _ in range(2):
                self.cam.capture_request().release()
            req = self.cam.capture_request()
        try:
            return req.make_array("main").copy()   # RGB888 = 메모리상 B, G, R 순서 (OpenCV와 같음)
        finally:
            req.release()

    def metadata(self) -> dict:
        return self.cam.capture_metadata()

    def close(self):
        self.cam.stop()
        self.cam.close()


def grab_once_rpicam() -> np.ndarray:
    """picamera2가 없을 때 한 장만 (느림 ~2초)."""
    out = subprocess.run(
        ["rpicam-still", "-n", "-t", "1500", "--autofocus-mode", "manual", "--lens-position", str(C.CAM_LENS),
         "--width", str(C.CAM_SIZE[0]), "--height", str(C.CAM_SIZE[1]), "-e", "png", "-o", "-"],
        capture_output=True, check=True).stdout
    return cv2.imdecode(np.frombuffer(out, np.uint8), cv2.IMREAD_COLOR)


def line(look) -> str:
    s = f"{look.state:<7} {look.size or '-':<4} 지름 {look.diameter_mm or 0:5.1f} · 끝 {look.height_mm or 0:5.1f} mm  점 {look.dot:<5}"
    if look.dot_deg is not None:
        s += f" {look.dot_deg:+6.1f}°"
    if look.align_deg is not None:
        s += f"  → ALIGN {look.align_deg:g}"
    return s + f"   [{look.why}]  배경 {look.background}"


def next_path(folder: Path, name: str) -> Path:
    n = 1
    while (folder / f"{name}_{n:02d}.jpg").exists():
        n += 1
    return folder / f"{name}_{n:02d}.jpg"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", default="k6", help="저장 이름 (번호는 저절로)")
    ap.add_argument("--out", type=Path, default=Path.home() / "k6")
    ap.add_argument("--watch", action="store_true", help="1초마다 계속")
    ap.add_argument("--auto", action="store_true", help="노출 · 화이트밸런스 자동 → 값 보여 주기")
    ap.add_argument("--rpicam", action="store_true", help="picamera2 없이 rpicam-still로 한 장")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    if args.rpicam:
        img = grab_once_rpicam()
        look = analyze(img)
        p = next_path(args.out, args.name)
        cv2.imwrite(str(p), img)
        cv2.imwrite(str(p.with_name(p.stem + "_look.jpg")), draw(upright(img), look))
        print(f"{p.name}  {line(look)}")
        return

    cam = Camera(auto=args.auto)
    try:
        if args.auto:
            md = cam.metadata()
            print("자동으로 잡힌 값 → config.py에 넣으면 고정됨:")
            print(f"  CAM_EXPOSURE_US = {md.get('ExposureTime')}")
            print(f"  CAM_GAIN = {md.get('AnalogueGain', 1.0):.2f}")
            cg = md.get("ColourGains")
            print(f"  CAM_COLOUR_GAINS = ({cg[0]:.3f}, {cg[1]:.3f})" if cg else "  CAM_COLOUR_GAINS = (못 읽음)")
        while True:
            t0 = time.perf_counter()
            img = cam.grab()
            t1 = time.perf_counter()
            look = analyze(img)
            t2 = time.perf_counter()
            p = next_path(args.out, args.name)
            cv2.imwrite(str(p), img)
            cv2.imwrite(str(p.with_name(p.stem + "_look.jpg")), draw(upright(img), look))
            print(f"{p.name}  {line(look)}  (찍기 {1000 * (t1 - t0):.0f} ms · 판정 {1000 * (t2 - t1):.0f} ms)")
            if not args.watch:
                break
            time.sleep(1.0)
    except KeyboardInterrupt:
        pass
    finally:
        cam.close()


if __name__ == "__main__":
    main()
