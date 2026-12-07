# AmpT — 유리 앰플 자동 개봉기

연세대학교 기계공학부 창의제품설계(종합설계) 1분반 1조

OPC 유리 앰플을 한 개씩 자동으로 굽혀 따고, 파편은 그 자리에서 흡입하는 장비의 소프트웨어 저장소.

## 구조

| 폴더 | 내용 | 언어 |
|---|---|---|
| `firmware/` | Pico 2 제어 코드 — **3차 `ampt3`** (스텝 5축 · 서보 · 로드셀 · 홀 · 앞문, 맥 시뮬레이터 시험 포함) · 3차 벤치 시험 `bench3` · 2차 `ampt`(Z · X 스텝모터, 회전 28BYJ, 클램프 N20) | Arduino C++ |
| `vision/` | OPC 점·규격 인식 — **3차 `vision/v3/`** (k6 카메라: 빈 · 새 · 열림 · 크기 · 점 앞뒤 · ALIGN 각도, 정렬 순서, Pi 촬영) · 2차 `vision/*.py` | Python + OpenCV |
| `main/` | Pi에서 도는 전체 순서 프로그램 | Python |
| `tools/` | Pico 굽기 · 시리얼 창 · 촬영 스크립트 | Python · 셸 |
| `docs/admin/` | **관리자 웹** — 크롬 · 엣지에서 열어 3차 기계를 USB로 조작 · 시험 · 설정 (설치 없음, 아래 「관리자 웹」) | HTML · JS (빌드 없음) |
| `docs/` | 3차 명령표(`protocol3.md`), 2차 핀 배치표(`pins.md`) · 명령표(`protocol.md`), 시험 기록(`testlog.md`), **사용 가이드(`AmpT_사용가이드.pdf`, 2차)** | — |

## 처음 세팅

필요한 것: Python 3.10 이상, Git, arduino-cli. 맥은 `brew install arduino-cli`, 윈도우는 공식 MSI를 쓴다.

```bash
# 맥
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
tools/pico.sh setup    # 보드 코어 · 라이브러리 설치
tools/pico.sh doctor   # 점검
```

```bat
:: 윈도우 — 저장소를 C:\AmpT처럼 한글 없는 경로에 clone 한다 (컴파일러가 한글 경로를 못 읽는다)
py -3 -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\tools\pico setup
.\tools\pico doctor
```

윈도우에서는 `.venv/bin/python` 대신 `.\.venv\Scripts\python`, `tools/pico.sh` 대신 `.\tools\pico`를 쓴다.

## 자주 쓰는 명령

```bash
# 시험
.venv/bin/python -m pytest vision/v3                         # 3차 비전 (사진 7장 · 원본 77장이 있으면 전부 · 정렬 순서)
.venv/bin/python -m pytest vision/tests main/tests           # 2차 비전 (가짜 앰플 그림) · Pico 응답 대기
clang++ -std=c++17 firmware/test/test_break_detector.cpp -o /tmp/tb && /tmp/tb   # 파단 판정
clang++ -std=c++17 -O1 firmware/test/sim_ampt3.cpp -o /tmp/sim_ampt3 && /tmp/sim_ampt3   # 3차 본 펌웨어를 가짜 기계로 (-v = 주고받는 줄 전부)

# 비전 (3차)
.venv/bin/python -m vision.v3.evaluate --scale 0.5           # 12/6 사진 77장 채점 (vision/shots3 필요)
python3 -m vision.v3.shoot                                   # Pi: k6 카메라로 찍고 판정 한 줄

# 비전 (2차)
.venv/bin/python vision/live.py --list                       # 카메라 번호 찾기 (아이폰 연속성 카메라 포함)
.venv/bin/python vision/live.py --camera 1 --prefix 5ml_000  # 미리보기, b/f로 역광/정면광 저장
.venv/bin/python vision/detect.py vision/samples/ --bg vision/samples/bg_back_000_01.jpg --debug vision/samples/debug
.venv/bin/python vision/calib.py vision/samples/calib_*.jpg -o vision/calib.npz
bash ~/AmpT/tools/pi_shoot.sh 5ml_000                        # (Pi에서) Pi 카메라로 역광 · 정면광 한 쌍 → ~/samples/

# 펌웨어 — 처음 한 번은 BOOTSEL을 누른 채 USB를 꽂는다. 기구에 달 때는 bench로 방향을 본 뒤 ampt (desk 금지)
tools/pico.sh flash bench    # 책상 시험 스케치 (스위치 · 모터 n바퀴 · 로드셀 보정)
tools/pico.sh flash bench3   # 3차(v3.9c) 핀 벤치 시험 — 핀 깜박 · 축 조그 · HX711 · 입력 · 홀 · 서보 (HELP)
tools/pico.sh flash ampt3    # 3차(v3.9c) 본 펌웨어 — 명령은 docs/protocol3.md (처음엔 1절 「빈칸 채우기」부터)
tools/pico.sh build ampt3    # Pico 없이 컴파일만
tools/pico.sh flash desk     # 2차 본 펌웨어, 책상 모드 (-DDESK_TEST: PUSH 위치 제한 30 mm)
tools/pico.sh flash ampt     # 2차 본 펌웨어
tools/pico.sh term           # 시리얼 창 — HOME, STATUS 등을 직접 쳐 보기, 끝내기 Ctrl+]

# 전체 순서 (부품 없이 가짜 Pico로)
.venv/bin/python main/cycle.py --fake --back <역광.jpg> --front <정면광.jpg> --bg <빈칸.jpg>
.venv/bin/python main/cycle.py --port auto --back <역광.jpg> --front <정면광.jpg> --bg <빈칸.jpg>   # Pico 연결
.venv/bin/python main/cycle.py --port auto --dual --size 5ml --back <역광.jpg> --bg <빈칸.jpg>   # 2차 발표 시연: 촬영 자리 · 파단 자리 동시 (파단 자리 앰플은 따로, 점은 손으로)
```

- 3차 숫자(핀 · 스텝/mm · 속도 · 크기별 값)는 `firmware/ampt3/config.h` — 기계에서 `SET` · `SAVE`로 바꾼 값은 그 Pico 플래시에만 있으니 굳으면 이 파일에 옮긴다.
- 2차 숫자(스텝/mm, 정지값 43 N, 핀 등)는 `firmware/ampt/config.h`, 비전 조정값은 `vision/config.py`에 모았다. `TODO`는 실측 · 확인 전 값. `firmware/bench/bench.ino`는 같은 핀을 따로 적고, 앰플 치수는 `vision/specs.py`, 카메라 각도는 `main/cycle.py`에 있다.
- 시험 사진(`vision/samples/`)은 저장소에 들어 있다. 로그(`logs/`)와 판별 그림(`vision/samples/debug/`)은 올리지 않는다.

## 관리자 웹 (3차 기계 조작 · 시험 · 설정값)

터미널에 명령을 치는 대신 화면으로 하는 도구다. 노트북의 **크롬 · 엣지**에서 열고, Pico의 USB를 그 노트북에 꽂는다 (Web Serial — 사파리 · 파이어폭스 · 폰은 안 된다). 설치할 것은 없다.

```bash
tools/pico.sh admin          # 맥 (윈도우: .\tools\pico admin) — 이 컴퓨터에서 띄우고 크롬으로 연다. 끝내기 Ctrl+C
```

- 화면: **시작**(전원 · 연결 순서, 끊겼을 때) · **조작**(그림에서 부품을 골라 움직이기, 힘 · 홀 그래프) · **설정값**(쉬운 이름 표, 저장 전 비교 · 자동 백업) · **시험**(남은 시험을 단계로 안내) · **연속 동작**(한 칸 보내고 깨기 되풀이) · **펌웨어**(굽는 순서) · **기록**(주고받은 줄 내려받기, 시험 결과 복사) · **LIVE**(라이브 화면 `live/`을 이 탭 안에 띄우기).
- **LIVE 탭**은 Pi가 내보내는 라이브 화면 (기계 안 카메라 · 폰 카메라 · 판정)을 그대로 끼워 보인다 (보기만 — Pico를 연결하지 않아도 열리고 기계를 움직이지 않는다). 메뉴의 점은 라이브 서버에 닿을 때만 빨갛게 켜진다. 처음 한 번 탭에서 라이브 화면 주소를 넣으면 그 브라우저가 기억한다. `…/admin/#/demo?live=<주소>`로 열어도 된다 (기억한 뒤 주소 줄에서 지운다). 주소는 저장소에 적지 않는다. 폰 영상은 https 공개 주소일 때만 나온다. 라이브 화면의 키 (`D` · `T` · `R`)는 그 화면을 한 번 누른 뒤에 듣는다 — 기계가 연결돼 있으면 그동안 Space 정지가 안 들으므로 5초 뒤 저절로 되돌린다.
- **정지는 Space · Esc 또는 오른쪽 아래 빨간 버튼.** 그래도 안 멈추면 12 V 플러그를 뽑는다.
- 전원 순서는 12 V → USB. 포트는 한 프로그램만 쓸 수 있으니 `pico term` 창과 다른 탭의 관리자 웹은 닫는다.
- 기계 없이 눌러 보기: 시작 화면의 [기계 없이 연습 모드로] (가짜 기계 — 아무것도 움직이지 않는다).
- 웹은 `SET`으로 값을 넣고 [저장]에서 `SAVE`한다. 굳은 값을 `firmware/ampt3/config.h` 기본값으로 옮기는 일은 여전히 손으로 한다.
- 고칠 때: 프레임워크 · 빌드 없이 `docs/admin/js/`의 ES 모듈이다. 줄 규약은 `js/parse.js` · `js/pico.js`, 시험 절차는 `js/procedures/*.js` (데이터), 가짜 기계는 `js/fake.js`.
  - `config.h`의 설정값을 바꿨으면 `python3 tools/config_json.py` (→ `js/config.gen.js`), 새 이름이면 `js/config-names.js`에 쉬운 이름도.
  - 펌웨어를 바꿨으면 `tools/pico.sh build ampt3` → `python3 tools/admin_fw.py` (→ `docs/admin/fw/`, 펌웨어 화면이 내려 주는 파일).
  - 확인: `node --test --test-force-exit docs/admin/test/*.test.mjs`, 화면은 `node docs/admin/test/shots.mjs <그림 폴더> [docs/admin/test/scenario-*.mjs]` (헤드리스 크롬, 연습 모드). LIVE 탭에 진짜 라이브 화면까지 끼워 보려면 `tools/live.sh sim`을 띄우고 `AMPT_LIVE=http://localhost:8000/`을 앞에 붙여 `scenario-demo.mjs`를 돌린다.

## 규칙

1. 작업 전에 항상 Pull.
2. 커밋 메시지는 한 일을 한 줄로. 예: `로드셀 80SPS 읽기 추가`
3. 큰 작업은 브랜치를 따로 만든다.
4. CAD 원본, 대용량 사진·영상, 비밀번호는 올리지 않는다.
5. 명령어·핀 번호를 바꾸면 노션의 제품 스펙 문서와 `docs/`를 같이 고친다.
