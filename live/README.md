# live — 라이브 화면

정렬 칸 카메라 영상과 비전 판정 값을 웹 페이지로 보여 준다. 발표 시연 때 화면에 띄우는 용도이고, 카메라를 기계에 단 뒤 비전 값을 다시 맞출 때도 쓴다.

**이 서버는 기계를 움직이지 않는다.** Pico로 보내는 것은 상태를 묻는 `#n STATUS` 한 가지뿐이다 (`pico.py`의 `_ask`). 기계는 지금처럼 USB로 명령을 보내 움직인다.

## 화면에 나오는 것

| 묶음 | 내용 | 어디서 오나 |
|---|---|---|
| 카메라 | 앰플 둘레를 자른 영상 + 윤곽 · 끝 · 목 · 지름 · 점 | Pi 카메라, `vision/v3/look.py`의 `analyze()` |
| 판정 | 크기, 새 앰플 · 열린 앰플 · 빈 칸, 점이 얼마나 돌아가 있는지 | 같은 판정이 3번 이어질 때만 바뀐다 |
| 크기 판정 근거 | 지름 · 끝 높이가 어느 크기 구간에 드는지 | `vision/v3/config.py`의 `SIZES` |
| 점 각도 | 위에서 본 그림. 아래가 카메라, 청록 부채꼴이 허용 범위 | `Look.dot_deg` |
| 기계 | 지금 하는 일, 푸셔 · 클램프 · Z · 퍽 회전 | Pico `STATUS` (묻기를 켰을 때만) |
| 진행 | 처리 개수, 전체 시간, 한 개당 시간 | Pico `EV BREAK` 줄을 센다 |

값이 안 들어오면 지어내지 않고 `—`로 둔다. 시뮬레이션과 녹화는 화면 위에 그렇게 표시된다.

화면은 두 가지 판이 있다. 가로 창(프로젝터 · 노트북)은 1920 × 1080 판, 세로 창(폰 · 세운 태블릿)은 720 × 1440 세로 판 (왼쪽 카메라, 오른쪽 판정 · 점 각도 · 진행, 아래 크기 근거 · 기계). 창에서 더 크게 보이는 판을 저절로 고른다.

키: `F` 전체 화면 · `D` 다시 맞출 때 보는 화면 (전체 사진, 찾는 범위, 점 후보 점수, 노출) · `2` 영상과 윤곽만 · `1` 되돌리기 · `R` 폰 영상 다시 붙이기 · `T` 폰 영상 180° 돌리기

## 맥에서 돌려 보기 (Pi · 기계 없이)

```
.venv/bin/pip install -r requirements.txt
tools/live.sh sim                # → http://localhost:8000
.venv/bin/python -m pytest live/tests
```

`vision/shots3` (없으면 `vision/v3/fixtures`) 사진을 차례로 보여 주고 가짜 Pico가 한 회차를 연기한다. 여기 나오는 시간 · 위치는 화면을 시험하려는 연기이고 기계 성능이 아니다.

사진 한 장만 붙들고 보려면 `.venv/bin/python -m live --sim --still 사진.jpg`.

## Pi에 올리기

1. Pi에서 한 번 (sudo):
   `sudo apt update && sudo apt install -y --no-install-recommends python3-picamera2 python3-opencv python3-numpy python3-aiohttp python3-serial && sudo loginctl enable-linger ampt`
2. 맥에서: `tools/live.sh check` → `tools/live.sh push` → `tools/live.sh install`
3. 같은 핫스팟의 컴퓨터에서 `http://ampt.local:8000` (이름이 안 잡히면 `tools/live.sh url`이 알려 주는 숫자 주소)

고친 뒤에는 `tools/live.sh push`만 하면 된다. 그 밖의 명령은 `tools/live.sh`를 인자 없이 치면 나온다.

- 카메라는 한 프로그램만 열 수 있다. 서비스가 도는 동안 `python3 -m vision.v3.shoot`은 안 열린다 → 사진은 `tools/live.sh snap`으로 찍거나 `tools/live.sh stop` 뒤에 쓴다.
- 기계 값: `tools/live.sh poll on`. UART로 물은 답이 맥 USB 창에도 찍히므로 조립 시험 중에는 `poll off`.
- 포트: 8000은 보기만 하는 쪽이라 밖에 열어도 된다. 8001은 Pi 안에서만 열리는 도구 쪽 (사진 저장 · 묻기 켜고 끄기 · 개수 지우기).

## 폰 카메라 영상 같이 띄우기

기계를 바깥에서 찍는 폰 영상을 화면 가운데에 같이 띄울 수 있다. 영상은 Pi를 거치지 않고 폰 브라우저 → VDO.Ninja → 보는 브라우저로 바로 간다.

```
tools/live.sh cam2 on            # 화면에 폰 영상 칸이 뜬다. 나오는 "push" 주소를 아이폰 Safari로 연다
tools/live.sh cam2 off           # 칸을 없애고 원래 화면으로
```

- 폰: Safari에서 송출 주소를 열고 카메라를 허용한다 (뒷카메라 · 소리 없음 · 720p · 가로 고정). Safari가 화면에 떠 있는 동안만 나간다 → 방해금지 모드, 자동 잠금 안 함
- **폰 영상은 공개 주소 (https)로 연 화면에서만 나온다.** `http://ampt.local:8000`에서는 브라우저 보안 규칙 때문에 칸이 '기다리는 중'에 머문다
- 폰은 '세로 방향 고정'을 끄고 가로로 눕혀 든다 → 어느 쪽으로 눕혀도 똑바로 나온다 (1280 × 720). 고정이 켜져 있으면 충전 단자가 왼쪽일 때만 똑바로 나온다 → 거꾸로면 고정을 끄거나 화면에서 `T`
- 폰이 꺼지면 칸에 "폰 영상을 기다리는 중"이 뜨고, 다시 켜면 저절로 붙는다 (안 붙으면 화면에서 `R`)
- 켜면 크기 근거 막대와 축 막대가 빠진다 (지름 · 끝 · 목은 카메라 위 라벨에 남는다)
- 스트림 이름은 Pi의 `~/.ampt_live_cam2`에만 둔다. 저장소 · 문서에 적지 않는다

## 버튼으로 기계 돌리기 (순서 프로그램, 12/8)

서비스가 `--seq`로 뜨면 같은 프로그램이 버튼 · 토글을 읽어 Pico에 명령을 보낸다 (`live/seq.py`). 화면의 기계 상태 줄에 '원점 전 · 준비 · 연속 … · 멈춤'이 뜬다. 펌웨어는 0.2 (빠른 모드 · `RAIL` 보정)여야 카메라로 자리를 맞춘다 — 0.1이면 칸 자리로만 간다.

| 언제 | 누름 | 하는 일 |
|---|---|---|
| 켠 뒤 (원점 전) | 아무렇게나 | 원점 잡기 (`HOME`). **요람을 비우고** — Z가 맨 아래까지 내려간다 |
| 준비 · 토글 연속 | 짧게 | 4칸 돌림 (앰플 넣기 · 꺼내기) |
| 준비 · 토글 연속 | 길게 (1초, 누른 채 1초가 되는 순간) | 넣은 앰플을 한 번씩 다 깨고 멈춤 |
| 준비 · 토글 단발 | 아무렇게나 | 다음 앰플 하나 |
| 도는 중 | 아무렇게나 | 바로 멈춤 (`STOP`) → 길게 누르면 이어서 |
| 도는 중 | 토글을 단발로 | 지금 앰플까지 하고 멈춤 |

앰플 하나의 순서: 정렬 자리 (k6)에 3 mm 못 미치게 → 사진으로 어긋남 → 그만큼 더 가서 세움 → 점 돌리기 → 정확히 `k6_k0` (112) mm → 높이 · 서보 · 파단. 빈 요람 · 열린 앰플은 건너뛴다.

**시험 순환 (안 깸, D-132)** — 순환 · 정렬만 계속 시험: `tools/live.sh dry start` (= 켜고 · 연속 · 길게 누름). 파단 자리에서 `BREAK <크기> DRY` (같은 조건으로 잡고 푸셔가 닿기 1 mm 전까지만 갔다가 물러남)로 바꾸고, 바퀴가 끝나도 다음 바퀴로 계속 돈다. 두 바퀴째부터는 정렬 전에 점을 일부러 흩뜨려 정렬도 매번 시험한다. 멈춤 = 버튼 (또는 `tools/live.sh btn short`) → 길게 누르면 이어서. **끝내기** = `tools/live.sh mode single` (토글 단발 — 지금 앰플까지 하고 준비로). 다시 깨려면 `tools/live.sh dry off`. 펌웨어 0.1이면 시작하지 않는다.

선 없이 누르기 (버튼을 아직 안 달았거나 고장일 때, 맥에서): `tools/live.sh btn short|long` · `tools/live.sh mode cont|single` · 상태 `tools/live.sh seq`. Pico에 명령 한 줄: `tools/live.sh pico 'STATUS'`.

**기계에서 한 번 맞출 것** (`live/config.py` · `vision/v3/config.py`의 ★, 고치면 `tools/live.sh push`)
1. 비전 값 — 아래 '기계에서 다시 잴 것' (방향 · 배율 · 기준선 · 배경 · 초점). 화면에서 판정이 맞게 나올 때까지.
2. · 3. **앰플 기준점 · 카메라 방향 (12/8 D-131)** — 관리자 웹 시험 안내 '앰플 기준점'에서 한다 (레일을 조금씩 움직여 앰플이 회전 모터 바로 위에 섰을 때 '여기가 기준점' → Pico에 `cam_ref` · `cam_dir` 저장). 순서 프로그램은 누를 때마다 Pico에서 읽으니 Pi 코드를 고칠 일이 없다. 카메라를 다시 달거나 고정하면 이것만 다시. (빈칸일 때만 `vision/v3/config.py` `REF_X_MM` · `SHIFT_SIGN`을 쓴다.)
4. `ALIGN_SIGN` — `tools/live.sh pico 'ALIGN 60'` 뒤 화면의 점이 오른쪽으로 갔으면 +1, 왼쪽이면 −1. 퍽이 모터보다 덜 돌아도 (12/8: 90° → 약 45°) 프로그램이 다시 찍으며 비율을 배운다 — 처음 값은 `vision/v3/config.py` `ROT_RATIO_START` (0.5), 배운 값은 Pi `~/.ampt_rot_ratio`와 `tools/live.sh seq`의 `rot_ratio`.
5. **기준점 → 파단 자리 거리 `k6_k0`** — 같은 관리자 웹 시험의 3단계 (기준점에서 보내 보고 어긋난 양으로 고침, Pico에 저장). 처음 값 112. (`live/config.py` `K6_TO_K0_MM`은 펌웨어 0.1일 때만.)
6. `SEQ_SLOTS` — 요람이 달린 칸 (자석 요람 0, 그 뒤로 1 … 7). 안 고치면 8칸을 다 본다 (빈 칸에서 한 번씩 멈춤).
7. `TOGGLE_CONT_CLOSED` — 토글을 넘겨 `tools/live.sh seq`의 `mode`가 반대로 나오면 False.

카메라를 못 달았으면 `SEQ_LOOK = False` — 칸 자리 + `SEQ_SLOT_OFF` (요람마다 눈으로 잰 어긋남)로만 보내고 `SEQ_BLIND_SIZE`로 깬다.

시험: `.venv/bin/python -m pytest live/tests/test_seq.py` (가짜 기계 `live/tests/fake_machine.py` — 어긋난 요람 넷 · 크기 섞임 · 아무 때나 멈췄다 잇기 · Pico에 저장한 기준점 · 손으로 돌린 레일 · 시험 순환).

관리자 웹 '앰플 기준점'은 이 서버의 `/api/state` · `/frame.jpg?q=full`을 다른 주소 (GitHub Pages)에서 읽는다 — 이 둘만 `Access-Control-Allow-Origin: *` (읽기만). 고친 뒤 처음 쓰기 전에 `tools/live.sh push`.

## 녹화해 두기

```
tools/live.sh rec 리허설1        # 지금 화면이 받는 것을 그대로 받아 적는다 (Ctrl+C로 끝)
tools/live.sh play 리허설1       # 맥에서 다시 튼다 → http://localhost:8000
```

발표 때 망이나 Pi가 죽으면 이 테이프를 튼다. `tapes/`는 저장소에 넣지 않는다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `__main__.py` | 실행 인자, 스레드와 웹 서버 시작 |
| `config.py` | 포트, 영상 크기 · 품질, 자르는 자리, 묻는 간격 |
| `camera.py` | Pi 카메라 (설정은 `vision/v3/shoot.py`와 같고 버퍼만 4개), 사진 재생 |
| `frames.py` | 최신 사진 한 장을 여러 스레드가 나눠 보는 곳. `wait_after()` = 그 시각 뒤에 노출을 시작한 사진 |
| `loops.py` | 프리뷰 (자름 → 세움 → JPEG), 판정 (확정 · 움직임) |
| `pico.py` | Pico 줄 읽기, `STATUS` 묻기, 진행 세기 |
| `wire.py` | 내보내는 메시지 모양 (유일한 정의처) |
| `hub.py` | 접속한 화면마다 보내기. 느린 화면은 오래된 사진을 건너뛴다 |
| `web.py` | 보는 쪽 · 도구 쪽 웹 앱 |
| `cam2.py` | 폰 카메라 영상 칸 켜고 끄기, 송출 · 보기 링크 |
| `tape.py` | 받아 적기 · 다시 틀기 |
| `sim.py` | 가짜 Pico와 연기 순서 |
| `static/` | 화면 (빌드 없음). 글꼴은 Pretendard · Barlow Condensed (SIL OFL, `static/fonts/`에 라이선스) |

## 막힐 때

| 증상 | 볼 것 |
|---|---|
| 화면에 "카메라 화면이 들어오지 않습니다" | `tools/live.sh logs`. 카메라 선, 다른 프로그램이 카메라를 쥐고 있는지 |
| 판정이 "확인 중"에 머문다 | `D` 키. 배경 맞춤 배율이 1에서 멀면 노출 · `BG_REF`, 기준선이 퍽 앞 테두리와 안 맞으면 `BASE_MM` (`vision/v3/config.py`의 ★ 값) |
| "기계 읽지 않음" | `tools/live.sh poll on`, Pi ↔ Pico UART 선 (`python3 tools/pi_inputs.py --ping`) |
| 주소가 안 열린다 | 맥과 Pi가 같은 핫스팟인지, 핫스팟 화면이 켜져 있는지, `tools/live.sh url`의 숫자 주소 |
