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
CRADLES = 6              # 요람 수 (D-122)

# ---------- 저장 ----------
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
