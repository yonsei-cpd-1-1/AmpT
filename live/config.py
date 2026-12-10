"""라이브 화면 숫자 — 여기서만 바꾼다. 비전 기준값은 vision/v3/config.py가 주인이다."""

# ---------- 포트 ----------
HOST = "0.0.0.0"         # 보는 쪽 (읽기만). 공개 주소는 이 포트만 가리킨다
PORT = 8000
TOOL_HOST = "127.0.0.1"  # 도구 쪽 (사진 저장 · 폴링 켜고 끄기 · 개수 초기화). ssh로만 닿는다
TOOL_PORT = 8001

# ---------- 영상 ----------
# 화면에는 앰플 둘레만 잘라 보낸다 (전체 사진에서는 앰플이 폭의 15 %뿐이라 작게 보인다).
# 자리 = 앰플 축에서 좌우 VIEW_HALF_W_MM, 기준선(퍽 앞 테두리) 위 VIEW_UP_MM ~ 아래 VIEW_DOWN_MM.
# 축은 확정된 판정에서 저절로 잡고, 기준선은 vision/v3/config.py의 BASE_MM을 따른다
VIEW_HALF_W_MM = 22.0
VIEW_UP_MM = 96.0        # 5 mL 끝 73.8 mm + 여유
VIEW_DOWN_MM = 7.0       # 기준선 아래 (12/6 사진은 기준선 아래로 7.4 mm까지만 찍혔다)
# 등급: h = 내보내는 세로 px (자른 그림), scale = 전체 사진을 줄이는 배율, q = JPEG 품질, fps
#   hi = 같은 망 · mid = 공개 주소 (핫스팟 데이터 · 올리는 속도) · full = 전체 사진 (다시 맞출 때, 화면에서 D 키)
TIERS = {
    "hi": {"h": 1180, "q": 78, "fps": 10.0},
    "mid": {"h": 780, "q": 68, "fps": 8.0},
    "full": {"scale": 0.5, "q": 72, "fps": 10.0},
}
CAM_BUFFERS = 4          # still 설정 그대로 버퍼만 늘림 (2개면 한 장씩 걸러 약 7 fps)
CAM_DEAD_S = 10.0        # 이만큼 새 사진이 없으면 프로세스를 끝내 systemd가 다시 띄우게 한다

# ---------- 판정 ----------
LOOK_HZ_MAX = 6.0        # 판정은 이보다 자주 하지 않는다
STABLE_N = 3             # 같은 판정 (상태 · 크기 · 점)이 이만큼 이어지면 '확정' → 화면의 큰 글자를 바꾼다
MOVING_DIFF = 5.0        # 줄인 흑백 사진의 앞뒤 차이 평균이 이보다 크면 '움직이는 중' (0~255)

# ---------- Pico (읽기만) ----------
PICO_BAUD = 115200
POLL_IDLE_S = 1.0        # 쉴 때 STATUS 묻는 간격
POLL_BUSY_S = 0.25       # 움직일 때
POLL_TIMEOUT_S = 1.0     # 답이 이만큼 없으면 '연결 안 됨'
POLL_FLAG = "~/.ampt_live_poll"   # 이 파일이 있으면 STATUS를 묻는다 (tools/live.sh poll on|off)
RUN_JOBS = ("RAIL", "ALIGN", "BREAK")   # 이 작업이 시작되면 시간 재기 시작. HOME이 시작되면 개수 · 시간을 지운다

# ---------- 진행 ----------
CRADLES = 4              # 요람 수 (D-128, 12/8)
# 레일 한 바퀴 · 칸 — 펌웨어 config.h RAIL_LAP_MM과 같아야 한다 (펌웨어 0.2.2부터 444. 12/8 기계 실측: 설계 448보다 4 mm 짧음)
RAIL_LAP_MM = 444.0
RAIL_CELL_MM = RAIL_LAP_MM / 8   # 55.5

# ---------- 순서 프로그램 (live/seq.py, `--seq`로 켠다) ----------
# 요람이 달린 칸. 자석 요람 = 0, 그 뒤를 따라오는 칸이 1, 2 … 7 (펌웨어 요람 번호와 같다. HOME 직후 요람 0은 k3, k6에는 5번 칸).
# 요람을 손으로 달아 칸 자리에서 어긋나 있어도 된다 — 카메라가 볼 수 있는 ±15 mm 안이면 스스로 맞춘다.
# 더 어긋난 요람은 SEQ_SLOT_OFF에 대강의 값 (mm, + = 칸 자리보다 앞쪽)을 적는다.
SEQ_SLOTS = (2, 4, 6)   # ★ 쓰는 칸 (12/8 박도울: 요람 넷을 한 칸씩 띄움, 자석 요람 0에는 퍽이 없어 2 · 4 · 6에만 꽂음). 8칸 다 보려면 (0, 1, … 7)
SEQ_SLOT_OFF: dict[int, float] = {}
K6_TO_K0_MM = 2 * RAIL_CELL_MM   # ★ 정렬 자리 (k6 클러치 가운데) → 파단 자리 (k0)까지 레일 거리 (칸 둘 = 111). 기계에서 맞춘 값 (Pico k6_k0)이 있으면 그것을 씀
SEQ_LOOK = True          # False = 카메라 없이 (칸 자리 + SEQ_SLOT_OFF로만 보내고 SEQ_BLIND_SIZE로 깬다)
SEQ_BLIND_SIZE = "1"
SEQ_ALIGN = True         # 정렬 자리에 세운 뒤 점을 푸셔 쪽으로 돌린다 (ALIGN). 돌릴 때마다 다시 찍고,
                         # 퍽이 모터보다 덜 도는 비율을 배워 더 돌린다 (vision/v3/align.py · config.py ROT_*)
SEQ_SLIP_FILE = "~/.ampt_rot_ratio2"  # 배운 비율을 남겨 프로그램이 다시 떠도 이어 쓴다 (None = 안 남김).
                         #   (12/8 퍽 붙이기 전 파일 ~/.ampt_rot_ratio는 안 붙어 안 돈 것까지 배워 0.2로 떨어져 있어 버림)
SEQ_JIGGLE_MM = 5.0      # 퍽 붙이기: 돌렸는데 퍽이 안 돌면 레일을 이만큼 뒤로 (짝수 번째는 앞으로) 갔다가 제자리로 (다가가며 자석에 붙게,
                         #   12/8 박도울 제안). 벨트 헐거움 (2 mm 넘음)보다 커야 요람이 실제로 움직인다
SEQ_JIGGLE_STEP_MM = 3.0 # 뒤 · 앞 한 쌍을 거듭할 때마다 이만큼 더 크게 (뒤 5 · 8 · 11 mm)
SEQ_JIGGLE_FWD_MAX_MM = 5.0  # 앞으로 가는 붙이기는 이만큼까지 — 홀 자석 옆 칸에서 크게 앞으로 갔다 오면 자석을 한 번 더 지나 ERR HALL (12/8 기계)
SEQ_ALIGN_FAIL = "skip"  # ★ 붙이기 · 고치기를 다 해도 점을 앞 (±30°)으로 못 돌렸을 때: skip = 안 깨고 다음 앰플로
                         #   (12/8 박도울 "점이 앞으로 안 왔는데 보내 버림"), pause = 멈추고 기다림 (손으로 돌린 뒤 길게 누르면
                         #   다시 정렬부터), break = 그래도 깸 (예전). 점을 끝내 못 찾은 앰플도 같음 (12/8 박도울 "점은 무조건 찾도록")
SEQ_SHORT_MM = 3.0       # 정렬 자리에 일부러 이만큼 못 미치게 보낸다 (마무리를 늘 앞으로 — 뒤로 돌린 뒤의 유격을 없앰)
SEQ_BACK_MM = 2.0        # 지나쳤으면 이만큼 더 물러났다가 앞으로 와서 선다
SEQ_TOL_MM = 0.3         # 정렬 자리에서 이 안이면 맞은 것 (남은 어긋남은 파단 자리로 보낼 때 뺀다)
SEQ_FINE_TRIES = 4       # 자리 맞추기 한도
SEQ_SETTLE_S = 0.15      # 레일이 멈춘 뒤 이만큼 지나 노출을 시작한 사진부터 본다
SEQ_K0_WINDOW_MM = 30.0  # 레일 이동 중 파단 자리 앞뒤 이 안을 지나는 앰플 크기로 Z 높이를 정한다 (v3.9b B6: ±17 + 여유)
SEQ_MAX_SIZE = "5"       # 아직 안 본 앰플은 이 크기로 본다 (10 mL은 뺌, D-121)
SEQ_DRY = False          # 시험 순환 (D-132): 켜면 깨지 않고 (BREAK <크기> DRY = 잡고 닿기 직전까지) 멈출 때까지 돈다.
                         #   보통은 프로그램을 띄운 채 tools/live.sh dry on|off로 켜고 끈다 (이 값은 켤 때의 처음 값)
SEQ_DRY_SCRAMBLE_DEG = (120.0, 300.0)   # 시험 순환 두 바퀴째부터 정렬 전에 모터를 이만큼 (방향 무작위) 돌려
                                        #   점을 흩뜨린다 → 정렬도 매번 시험 (None = 안 흩뜨림)
SEQ_FAST = True          # 펌웨어 0.2면 연속 · 단발을 빠른 모드로 (D-126)
SEQ_FAST_OFF_S = 1.0     # 빠른 모드를 끈 뒤 클램프가 쉬는 자리로 돌아올 때까지 기다림
LONG_PRESS_S = 1.0       # '길게'
BTN_PIN = 17             # 버튼 (Pi 11번 핀)
TOGGLE_PIN = 27          # 토글 (Pi 13번 핀)
TOGGLE_CONT_CLOSED = True   # ★ 토글이 닫힘 (LOW)일 때 연속이면 True, 반대로 달렸으면 False

# ---------- 저장 ----------
SEQ_SAVE_DIR = "~/align"  # 순서 프로그램이 판정한 사진 원본을 남기는 곳 (정렬이 왜 안 됐나 볼 때, None = 안 남김)
SEQ_SAVE_KEEP = 300      # 이보다 많으면 오래된 것부터 지움
SNAP_DIR = "~/k6"        # 도구 쪽 /snap이 원본 사진 + 판정을 저장하는 곳

# ---------- 두 번째 영상 (폰 카메라, VDO.Ninja) ----------
# 폰 Safari가 송출 링크를 열면 영상이 브라우저끼리 바로 간다 (Pi를 거치지 않는다). 화면에는 보기 링크를 칸으로 끼운다.
# 스트림 이름은 이 파일에만 둔다 (저장소에 넣지 않는다). 파일이 있으면 폰 영상 칸이 뜬다 → tools/live.sh cam2 on|off
CAM2_FILE = "~/.ampt_live_cam2"
# 폰 영상을 화면에서 180° 돌려 보여 줄지. 폰의 '세로 방향 고정'이 꺼져 있으면 폰이 어느 쪽으로 눕든 똑바로 보내므로 False.
# 고정이 켜져 있으면 세로 영상을 한쪽으로만 돌려 보내 (forcelandscape) 충전 단자 오른쪽일 때 거꾸로 나온다 → 고정을 끄거나 화면에서 T
CAM2_FLIP = False
CAM2_PUSH = ("https://vdo.ninja/?push={id}&webcam&autostart&facing=rear&audiodevice=0"
             "&quality=1&forcelandscape&maxframerate=30&maxvideobitrate=2500&ptz")   # ptz: 폰이 지원하면 설정(톱니)에 줌이 뜬다
# scale=100: 칸 크기에 맞춰 해상도를 낮추지 않는다 (가로 고정이면 긴 쪽을 잘못 재서 288 × 512까지 내려갔다)
CAM2_VIEW = "https://vdo.ninja/?view={id}&cleanoutput&transparent&noaudio&videobitrate=2500&scale=100&retry=10"
