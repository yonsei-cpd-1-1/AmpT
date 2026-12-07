# tools

Pico 굽기 · 시리얼 창 · 촬영 스크립트.

| 파일 | 어디서 | 내용 |
|---|---|---|
| `pico.py` | 맥 · 윈도우 | `setup` = arduino-cli 코어 · 라이브러리 설치, `doctor` = 설치 · 연결 점검, `flash bench · bench3 · desk · ampt` = 컴파일해서 Pico 2에 굽기, `term` = 시리얼 창, `admin` = 관리자 웹(`docs/admin`)을 이 컴퓨터에서 띄우고 크롬으로 열기 |
| `pico.sh` | 맥 | `pico.py`를 `.venv`로 부른다. `tools/pico.sh doctor` |
| `pico.bat` | 윈도우 | `pico.py`를 `.venv`로 부른다. `.\tools\pico doctor` |
| `config_json.py` | 맥 · 윈도우 | `firmware/ampt3/config.h`의 설정값 목록 → 관리자 웹의 `docs/admin/js/config.gen.js`. `--check` = 같은지만 확인 |
| `admin_fw.py` | 맥 · 윈도우 | `pico build ampt3`로 만든 UF2 → `docs/admin/fw/ampt3.uf2` + 어느 소스로 만들었는지(`ampt3.json`). 관리자 웹 펌웨어 화면이 내려 주는 파일 |
| `pi_shoot.sh` | Pi | 카메라 모듈 3로 사진 찍기. 이름은 `vision/detect.py` 규칙 (`5ml_back_000_01.jpg`). 초점은 `LENS`로 고정 (기본 6.25 = 16 cm) |
| `pi_inputs.py` | Pi | 3차 벤치: 버튼(GPIO17) · 토글(GPIO27) 누름 / 뗌 로그, `--ping` = `/dev/serial0`으로 Pico(bench3)에 PING → PONG |
