"""관리자 웹의 펌웨어 화면이 내려 주는 파일을 갱신한다.

    python3 tools/pico.py build ampt3      # 먼저 컴파일
    python3 tools/admin_fw.py              # build/pico2/ampt3/ampt3.ino.uf2 → docs/admin/fw/ampt3.uf2 + ampt3.json

ampt3.json에는 어느 소스로 만든 파일인지 (firmware/ampt3의 마지막 커밋 · 커밋 안 한 변경이 있었는지)를 적는다.
설정값 목록 (docs/admin/js/config.gen.js)이 config.h와 다르면 멈춘다 — tools/config_json.py를 먼저 돌린다.
"""

import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BOARD = "pico2"
SRC = ROOT / "build" / BOARD / "ampt3" / "ampt3.ino.uf2"
OUT = ROOT / "docs" / "admin" / "fw"
FW = ROOT / "firmware" / "ampt3"


def git(*args: str) -> str:
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True).stdout.strip()


def main() -> None:
    if not SRC.is_file():
        sys.exit(f"{SRC.relative_to(ROOT)} 가 없음 → 먼저 python3 tools/pico.py build ampt3")
    newest = max(p.stat().st_mtime for p in FW.iterdir() if p.is_file())
    if SRC.stat().st_mtime < newest:
        sys.exit("UF2가 펌웨어 소스보다 오래됨 → 먼저 python3 tools/pico.py build ampt3")
    if subprocess.run([sys.executable, str(ROOT / "tools" / "config_json.py"), "--check"], capture_output=True).returncode != 0:
        sys.exit("docs/admin/js/config.gen.js가 config.h와 다름 → 먼저 python3 tools/config_json.py")
    version = re.search(r'#define\s+FW_VERSION\s+"([^"]+)"', (FW / "config.h").read_text(encoding="utf-8")).group(1)
    data = SRC.read_bytes()
    OUT.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(SRC, OUT / "ampt3.uf2")
    info = {
        "fw": "ampt3",
        "version": version,
        "board": BOARD,
        "built": time.strftime("%Y-%m-%d %H:%M", time.localtime(SRC.stat().st_mtime)),
        "commit": git("log", "-1", "--format=%h", "--", "firmware/ampt3"),
        "dirty": bool(git("status", "--porcelain", "--", "firmware/ampt3")),
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    (OUT / "ampt3.json").write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"docs/admin/fw/ampt3.uf2 ({len(data):,} B) · {info['version']} · 소스 {info['commit']}{' + 커밋 안 한 변경' if info['dirty'] else ''} · {info['built']}")


if __name__ == "__main__":
    main()
