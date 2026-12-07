"""firmware/ampt3/config.h의 설정 표 → 관리자 웹이 읽는 표 (docs/admin/js/config.gen.js).

    python3 tools/config_json.py          # 다시 만들기
    python3 tools/config_json.py --check  # 지금 파일이 config.h와 같은지만 (다르면 1로 끝남)

config.h의 `X(이름, 기본, 최소, 최대, 저장, "설명")` 줄을 그대로 옮긴다. 묶음은 그 위 `/* … */` 주석 순서로 정한다.
config.h를 고치면 이 스크립트를 다시 돌리고 같이 커밋한다 (관리자 웹의 범위 · 기본값 · 연습 모드가 이 표를 쓴다).
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "firmware" / "ampt3" / "config.h"
OUT = ROOT / "docs" / "admin" / "js" / "config.gen.js"

# config.h CFG_LIST 안의 주석 블록 순서 = 묶음 순서
GROUPS = ["dir", "touch", "force", "x", "z", "cl", "rail", "cradle", "rot", "home", "break", "servo", "misc", "temp"]

ROW = re.compile(r'X\(\s*(\w+)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([01])\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)')


def number(tok: str):
    tok = tok.strip()
    if tok == "NAN":
        return None
    v = float(tok[:-1] if tok.endswith("f") else tok)
    return int(v) if v == int(v) and abs(v) < 1e9 else v


def parse() -> dict:
    text = SRC.read_text(encoding="utf-8")
    body = text[text.index("#define CFG_LIST(X)"):text.index("// 그 밖의 상수")]
    rows, group = [], -1
    for line in body.splitlines():
        s = line.strip()
        if s.startswith("/*"):
            group += 1
            continue
        m = ROW.search(s)
        if not m:
            continue
        name, d, lo, hi, keep, desc = m.groups()
        rows.append({"name": name, "def": number(d), "lo": number(lo), "hi": number(hi),
                     "keep": keep == "1", "group": GROUPS[group], "desc": desc})
    if group + 1 != len(GROUPS):
        sys.exit(f"config.h의 주석 블록이 {group + 1}개 — GROUPS({len(GROUPS)}개)를 맞춰 고칠 것")
    fw = re.search(r'#define FW_NAME "(\w+)"', text).group(1)
    ver = re.search(r'#define FW_VERSION "([\w.]+)"', text).group(1)
    lap = float(re.search(r"#define RAIL_LAP_MM ([\d.]+)f?", text).group(1))
    return {"fw": fw, "version": ver, "lap": lap, "rows": rows}


def render(data: dict) -> str:
    rows = ",\n".join("  " + json.dumps(r, ensure_ascii=False) for r in data["rows"])
    return (
        "// tools/config_json.py가 firmware/ampt3/config.h에서 만든 파일 — 손으로 고치지 않는다.\n"
        f"export const FW = {json.dumps({'name': data['fw'], 'version': data['version']})};\n"
        f"export const RAIL = {json.dumps({'lap': data['lap'], 'cell': data['lap'] / 8})};  // 레일 한 바퀴 · 칸 mm (RAIL_LAP_MM)\n"
        f"export const CONFIG = [\n{rows},\n];\n"
    )


def main():
    out = render(parse())
    if "--check" in sys.argv:
        same = OUT.is_file() and OUT.read_text(encoding="utf-8") == out
        print("같음" if same else f"다름 → python3 tools/config_json.py 로 다시 만들 것 ({OUT.relative_to(ROOT)})")
        sys.exit(0 if same else 1)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(out, encoding="utf-8")
    print(f"✓ {OUT.relative_to(ROOT)} — {out.count(chr(10)) - 3}개")


if __name__ == "__main__":
    main()
