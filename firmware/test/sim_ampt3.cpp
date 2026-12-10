// 맥에서 3차 본 펌웨어의 논리(firmware/ampt3/machine.h)를 가짜 기계로 돌려 본다.
//   clang++ -std=c++17 -O1 -Wall -Wextra firmware/test/sim_ampt3.cpp -o /tmp/sim_ampt3 && /tmp/sim_ampt3
//   (-v를 붙이면 Pico가 보낸 줄을 모두 보여 준다)
// 가짜 기계: 축마다 "펌웨어가 센 위치"와 따로 "실제 위치"를 두고, 스위치 · 홀 자석 · 로드셀(앰플 힘 곡선)을
// 실제 위치로 계산한다. 부딪히는 조합(레일이 도는데 X가 나와 있음 등)이 생기면 오류로 적는다.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "../ampt3/machine.h"

static const double LAP = RAIL_LAP_MM, CELL = RAIL_LAP_MM / 8.0;  // 한 바퀴 · 칸 (12/8 실측 444 · 55.5)

static Machine* M = nullptr;
static bool verbose = false;
static int failures = 0, checks = 0;

struct Line {
  uint32_t ms;
  int port;
  std::string s;
};

struct World {
  uint32_t ms = 0;
  double phys[NAX] = {0, 0, 0, 0, 0};  // 실제 위치 (스텝, 각 축의 + 방향 기준)
  double frac[NAX] = {0, 0, 0, 0, 0};
  bool dirLevel[NAX] = {false, false, false, false, false};
  bool dirInv[NAX] = {true, false, true, false, false};  // 실제 배선: DIR HIGH가 − 방향인 축
  bool en[2] = {false, false};
  bool swOn[3] = {false, false, false};
  bool swBroken[3] = {false, false, false};  // 선 빠짐 = 늘 HIGH
  bool door = false;
  uint32_t firstStep[NAX] = {0, 0, 0, 0, 0}, lastStep[NAX] = {0, 0, 0, 0, 0};
  // 홀
  double hallAt = 300.0;  // 자석이 센서 위에 오는 레일 위치 (mm)
  double beltLap = 0;     // 실제 벨트 한 바퀴 mm (0 = 펌웨어 RAIL_LAP_MM과 같음). 12/8 기계는 펌웨어 448 · 벨트 444였음
  bool magnet = true;
  double hallBias = 0;     // 잡음 한 번 (ADC)
  double hallAmp = 420.0;  // 자석 꼭대기 (12/7 책상 5 mm: 458, 12/8 기계: +60)
  int spikeEvery = 0, spikeLen = 0;  // 모터 잡음 흉내: spikeEvery ms마다 spikeLen ms 동안 spikeAmp
  double spikeAmp = 0;
  // 로드셀 · 앰플
  double lcPeriod = 12.5, lcNext = 0;
  bool lcReady = false, lcDead = false;
  bool lcStuck = false;    // SCK 선 빠짐 · DT가 GND에 닿음: 늘 '준비됨'이고 값은 0
  int doorMs = 0;          // 문이 이어서 열려 있던 시간 (코어 1의 빠른 차단 흉내)
  long lcRaw = 0;
  double cpn = 45000, lcZero = -598000;
  bool amp = false, broken = false;
  double touch = 8.0, stiff = 80, breakN = 35;
  double maxF = 0, maxX = 0;
  double vPush = 0, winX = 0, winF = 0;  // 앰플을 누르는 동안 X 속도 최대 (100 ms 창, mm/s)
  double dieAtX = 1e9;  // X가 여기를 넘으면 로드셀이 끊김
  // 끌림 (12/6 밤 실측 모양): 앰플이 없어도 X 자리마다 걸리는 힘
  bool drag = false;
  double dragScale = 1, dragShift = 0, dragWob = 0, dragPhase = 0;  // 잰 때와 달라진 정도 (배율 · 밀림 mm · 물결 N)
  double dragFric = 0.4, dragH = 0;  // 움직이는 방향 몫 (멈추면 일부 풀림)
  bool xWasMoving = false;
  bool xStuck = false;     // X 드라이버가 잠겨 펄스를 받아도 안 돎 (Q-98)
  double hiX = 14.0;       // X 기계 끝 (옛 CAD). 12/6 기계는 x_max 16까지 감
  bool lcAvg = false;      // HX711처럼 한 샘플 동안의 평균을 냄
  double lcNoise = 0.05;   // 샘플 잡음 (± N, 고르게)
  double fSum = 0;
  int fN = 0;
  // 충돌 검사
  bool checkLocks = true;
  double needZ = 0;  // 레일이 돌 때 필요한 Z 높이 (지나가는 앰플)
  double needCl = 5.5;    // 레일이 돌 때 필요한 클램프 열림 (앰플이 옆으로 지나감)
  double xRailMax = 1.5;  // 레일이 돌 때 X가 이보다 나와 있으면 부딪힘 (x_park 7은 기계에서 확인 전)
  double clHi = 7.4;      // 클램프 기계 끝 (12/6부터 스위치 너머 10.4까지 억지로 벌림 — 빠른 모드 시험)
  double minClRail = 99;  // 레일이 도는 동안 본 가장 닫힌 클램프 자리
  int servoUs = 0;
  bool servoOn = false;
  std::vector<std::string> errors;
  std::vector<Line> out;
  uint8_t store[2048];
  bool storeOk = false;
  uint32_t rng = 12345;
  double rnd() {  // -1 ~ 1
    rng = rng * 1664525u + 1013904223u;
    return ((rng >> 8) & 0xFFFF) / 32768.0 - 1.0;
  }
  double mm(int i) const { return phys[i] / AXI[i].spu; }
  void err(const std::string& e) {
    if (errors.empty() || errors.back() != e) errors.push_back(e);
  }
} W;

// ───────────── 하드웨어 층 (가짜) ─────────────
void hal_dir(int ax, bool level) { W.dirLevel[ax] = level; }
void hal_en(int g, bool on) { W.en[g] = on; }
bool hal_switch(int k) {
  if (k == SW_DOOR) return W.door;
  return W.swBroken[k] || W.swOn[k];
}
int hal_hall() {
  double v = 2130;
  if (W.magnet) {
    double d = remainder(W.mm(AX_RAIL) - W.hallAt, W.beltLap > 0 ? W.beltLap : LAP);
    v += W.hallAmp * exp(-d * d / 18.0);
  }
  if (W.spikeEvery && (int)(W.ms % W.spikeEvery) < W.spikeLen) v += W.spikeAmp;
  return (int)lround(v + W.hallBias + 6.0 * W.rnd());
}
bool hal_lc_ready() { return W.lcStuck || W.lcReady; }
long hal_lc_read() {
  W.lcReady = false;
  return W.lcStuck ? 0 : W.lcRaw;
}
void hal_servo_us(int us) {
  if (W.checkLocks && W.servoUs && us != W.servoUs && W.mm(AX_CL) < 5.5) W.err("서보를 바꿈 + 클램프 닫힘");
  W.servoUs = us;
  W.servoOn = true;
}
void hal_servo_off() {
  // 실제 보드에서는 이 호출이 코어 0을 최대 20 ms 세운다 → 축이 도는 동안에는 부르면 안 됨
  if (M)
    for (int i = 0; i < NAX; i++)
      if (M->ax[i].moving) W.err("축이 도는 중에 서보 펄스를 끊음 (20 ms 멈춤)");
  W.servoOn = false;
}
void hal_write(int port, const char* s) {
  std::string t(s);
  while (!t.empty() && t.back() == '\n') t.pop_back();
  W.out.push_back({W.ms, port, t});
  if (verbose) printf("    [%7.3f %s] %s\n", W.ms / 1000.0, port == P_USB ? "usb " : port == P_UART ? "uart" : "both", t.c_str());
}
bool hal_store_read(uint8_t* buf, int n) {
  if (!W.storeOk) return false;
  memcpy(buf, W.store, n);
  return true;
}
bool hal_store_write(const uint8_t* buf, int n) {
  memcpy(W.store, buf, n);
  W.storeOk = true;
  return true;
}

// ───────────── 가짜 기계 1 ms ─────────────
// 12/6 밤 앰플 없이 2 mm/s로 민 힘 (x_park 1에서 영점, logs/drag_20261206_2245…watched.csv 앞으로 구간). 13 너머는 이어 올림 [가정]
static const double DRAG_X[] = {1.0, 1.3, 1.6, 2.1, 2.5, 2.8, 3.3, 3.7, 4.0, 4.4, 4.9, 5.3, 5.6, 6.0, 6.5, 6.9, 7.2, 7.7,
                                8.1, 8.4, 8.8, 9.3, 9.7, 10.1, 10.4, 10.9, 11.3, 11.7, 12.0, 12.5, 12.9, 13.5, 14.5, 16.0, 30.0};
static const double DRAG_F[] = {0, 0.01, 0.08, 0.19, 0.67, 1.63, 2.55, 3.47, 4.19, 4.62, 4.77, 4.95, 4.87, 4.48, 3.81, 3.18, 2.92, 2.38,
                                1.89, 1.37, 1.25, 1.37, 1.47, 1.51, 1.88, 2.90, 3.99, 4.83, 5.29, 5.72, 6.36, 6.8, 7.3, 7.6, 7.6};
static double dragProfile(double x) {
  const int n = sizeof(DRAG_X) / sizeof(DRAG_X[0]);
  if (x <= DRAG_X[0]) return DRAG_F[0];
  for (int i = 1; i < n; i++)
    if (x <= DRAG_X[i]) return DRAG_F[i - 1] + (DRAG_F[i] - DRAG_F[i - 1]) * (x - DRAG_X[i - 1]) / (DRAG_X[i] - DRAG_X[i - 1]);
  return DRAG_F[n - 1];
}
// 자리 몫 P(x) + 방향 몫 (앞으로 +, 뒤로 −, 멈추면 0.4배로 풀림 — 12/6 13 mm에서 멈추자 6.3 → 5.6)
static double dragForce() {
  if (!W.drag) return 0;
  bool mv = M && M->ax[AX_X].moving;
  if (mv) W.dragH = M->ax[AX_X].sgn > 0 ? W.dragFric : -W.dragFric;
  else if (W.xWasMoving) W.dragH *= 0.4;
  W.xWasMoving = mv;
  double x = W.mm(AX_X) - W.dragShift;
  return W.dragScale * (dragProfile(x) - W.dragFric) + W.dragWob * sin(2.1 * x + W.dragPhase) + W.dragH;
}
static double ampForce() {
  if (!W.amp || W.broken) return 0;
  double f = W.stiff * (W.mm(AX_X) - W.touch);
  return f > 0 ? f : 0;
}

static void physics() {
  bool stepped[NAX] = {false, false, false, false, false};
  // 코어 1: 문이 2 ms 내내 열려 있으면 펄스를 끊고 코어 0에 알림 (ampt3.ino loop1과 같은 규칙)
  W.doorMs = W.door ? W.doorMs + 1 : 0;
  if (W.doorMs >= 2 && !M->doorIgnore) M->doorTrip = true;
  for (int i = 0; i < NAX; i++) {
    Axis& a = M->ax[i];
    if (M->doorTrip || !a.inc || a.pos == a.tgt) continue;
    double hz = a.inc / (double)Machine::INC_PER_HZ;
    if (hz > AXI[i].maxHz + 1) W.err(std::string(AXI[i].name) + " 스텝 주파수 > 상한");
    W.frac[i] += hz * 0.001;
    int n = (int)floor(W.frac[i]);
    W.frac[i] -= n;
    int rem = abs(a.tgt - a.pos);
    if (n > rem) n = rem;
    if (!n) continue;
    if (!W.en[AXI[i].en]) W.err(std::string(AXI[i].name) + " EN이 꺼진 채 스텝");
    a.pos += a.sgn * n;
    if (i == AX_X && W.xStuck) continue;
    W.phys[i] += n * ((W.dirLevel[i] != W.dirInv[i]) ? 1 : -1);
    stepped[i] = true;
    if (!W.firstStep[i]) W.firstStep[i] = W.ms;
    W.lastStep[i] = W.ms;
  }
  // 기계 끝 (넘어가면 부딪힘)
  static const double LO[3] = {-1.0, -1.0, -4.2};
  const double HI[3] = {W.hiX, 37.0, W.clHi};
  for (int i = 0; i < 3; i++) {
    if (W.mm(i) < LO[i]) { W.phys[i] = LO[i] * AXI[i].spu; W.err(std::string(AXI[i].name) + " 기계 끝에 부딪힘 (−)"); }
    if (W.mm(i) > HI[i]) { W.phys[i] = HI[i] * AXI[i].spu; W.err(std::string(AXI[i].name) + " 기계 끝에 부딪힘 (+)"); }
  }
  // 원점 스위치 (눌리는 곳과 떨어지는 곳이 다름)
  for (int k = 0; k < 2; k++) {
    if (W.mm(k) <= 0) W.swOn[k] = true;
    else if (W.mm(k) > 0.4) W.swOn[k] = false;
  }
  if (W.mm(AX_CL) >= 6.7) W.swOn[SW_CL] = true;
  else if (W.mm(AX_CL) < 6.3) W.swOn[SW_CL] = false;
  // 부딪히는 조합
  if (W.checkLocks) {
    if (stepped[AX_RAIL]) {
      if (W.mm(AX_X) > W.xRailMax) W.err("레일이 도는데 X가 나와 있음");
      if (W.mm(AX_CL) < W.needCl) W.err("레일이 도는데 클램프가 닫혀 있음");
      if (W.mm(AX_CL) < W.minClRail) W.minClRail = W.mm(AX_CL);
      if (stepped[AX_ROT]) W.err("레일이 도는데 회전도 돎");
      if (W.mm(AX_Z) < W.needZ - 0.3) W.err("레일이 도는데 Z가 지나가는 앰플보다 낮음");
    }
    if (stepped[AX_Z] && W.mm(AX_X) > W.xRailMax) W.err("Z가 움직이는데 X가 나와 있음");
  }
  // 앰플 · 로드셀
  double f = ampForce();
  if (f >= W.breakN) {
    W.broken = true;
    f = 0;
  }
  if (f > W.maxF) W.maxF = f;
  if (W.mm(AX_X) > W.maxX) W.maxX = W.mm(AX_X);
  if (W.ms % 100 == 0) {
    if (f > 0 && W.winF > 0) W.vPush = std::max(W.vPush, (W.mm(AX_X) - W.winX) / 0.1);
    W.winX = W.mm(AX_X);
    W.winF = f;
  }
  double fl = f + dragForce();
  W.fSum += fl;
  W.fN++;
  if (W.ms >= W.lcNext) {
    W.lcNext += W.lcPeriod;
    double fs = W.lcAvg && W.fN ? W.fSum / W.fN : fl;
    W.fSum = 0;
    W.fN = 0;
    if (!W.lcDead && W.mm(AX_X) < W.dieAtX) {
      W.lcRaw = lround(W.lcZero + (fs + W.lcNoise * W.rnd()) * W.cpn);
      W.lcReady = true;
    }
  }
}

static void run(int ms) {
  for (int i = 0; i < ms; i++) {
    W.ms++;
    physics();
    M->poll(W.ms * 1000u, W.ms);
  }
}

// ───────────── 시험 도구 ─────────────
static int nextId = 1;
static void check(bool ok, const char* name, const std::string& detail = "") {
  checks++;
  if (!ok) failures++;
  if (!ok || verbose) printf("  %s %s%s%s\n", ok ? "PASS" : "FAIL", name, detail.empty() ? "" : " — ", detail.c_str());
}
static void raw(const std::string& s, int port = P_USB) {
  char buf[128];
  snprintf(buf, sizeof(buf), "%s", s.c_str());
  M->command(port, buf);
}
// 줄이 올 때까지 가짜 시간을 돌린다. from = 찾기 시작할 출력 번호
static bool waitFor(const std::string& prefix, int timeoutMs, std::string* got = nullptr, size_t from = 0) {
  size_t i = from;
  for (int t = 0; t <= timeoutMs; t++) {
    for (; i < W.out.size(); i++)
      if (W.out[i].s.compare(0, prefix.size(), prefix) == 0) {
        if (got) *got = W.out[i].s;
        return true;
      }
    run(1);
  }
  return false;
}
// 번호를 붙여 보내고 그 번호의 답을 돌려준다 ("#n " 뺀 나머지). 못 받으면 "TIMEOUT"
static std::string send(const std::string& s, int timeoutMs = 3000, int port = P_USB) {
  int id = nextId++;
  size_t from = W.out.size();
  raw("#" + std::to_string(id) + " " + s, port);
  std::string got, pre = "#" + std::to_string(id) + " ";
  if (!waitFor(pre, timeoutMs, &got, from)) return "TIMEOUT";
  return got.substr(pre.size());
}
static int sendAsync(const std::string& s) {
  int id = nextId++;
  raw("#" + std::to_string(id) + " " + s);
  return id;
}
static std::string answer(int id, int timeoutMs, size_t from = 0) {
  std::string got, pre = "#" + std::to_string(id) + " ";
  if (!waitFor(pre, timeoutMs, &got, from)) return "TIMEOUT";
  return got.substr(pre.size());
}
static bool has(const std::string& s, const std::string& sub) { return s.find(sub) != std::string::npos; }
static bool starts(const std::string& s, const std::string& pre) { return s.compare(0, pre.size(), pre) == 0; }
static bool seen(const std::string& sub, size_t from) {
  for (size_t i = from; i < W.out.size(); i++)
    if (has(W.out[i].s, sub)) return true;
  return false;
}
static std::string lastWith(const std::string& sub, size_t from) {
  for (size_t i = W.out.size(); i-- > from;)
    if (has(W.out[i].s, sub)) return W.out[i].s;
  return "";
}
static double field(const std::string& s, const std::string& key) {
  size_t p = s.find(key + "=");
  return p == std::string::npos ? NAN : atof(s.c_str() + p + key.size() + 1);
}
static bool near(double a, double b, double tol) { return fabs(a - b) <= tol; }
static std::string num(double v) {
  char b[32];
  snprintf(b, sizeof(b), "%.3f", v);
  return b;
}
static void noErrors(const char* name) {
  std::string all;
  for (auto& e : W.errors) all += e + "; ";
  check(W.errors.empty(), name, all);
  W.errors.clear();
}

static void boot() {
  delete M;
  M = new Machine();
  W.en[0] = W.en[1] = false;
  M->begin();
  run(5);
}
static void freshWorld() {
  uint8_t keep[sizeof(W.store)];
  memcpy(keep, W.store, sizeof(keep));
  W = World();
  memcpy(W.store, keep, sizeof(keep));
  W.storeOk = false;
  // 처음 자리: X 9 mm · Z 20 mm · 클램프 Δ 2.0 · 레일 123 mm
  W.phys[AX_X] = 9.0 * SPU_X;
  W.phys[AX_Z] = 20.0 * SPU_Z;
  W.phys[AX_CL] = 2.0 * SPU_CL;
  W.phys[AX_RAIL] = 123.0 * SPU_RAIL;
  for (int k = 0; k < 2; k++) W.swOn[k] = false;
  nextId = 1;
  boot();
}
static void calibrate() {
  static const char* ax[NAX] = {"x", "z", "cl", "rail", "rot"};
  for (int i = 0; i < NAX; i++) send(std::string("SET dir_") + ax[i] + (W.dirInv[i] ? " 1" : " 0"));
  send("SET x_touch_1 8.0");
  send("SET x_touch_2 8.0");
  send("SET x_touch_5 8.0");
  send("SET x_touch_10 8.0");
  send("SET f_max 78");
  send("SET lc_cpn 45000");
}
static void homed() {
  freshWorld();
  calibrate();
  std::string r = send("HOME", 60000);
  check(starts(r, "OK HOME"), "준비: HOME", r);
  W.errors.clear();
}
static void ampoule(double stiff, double breakN) {
  W.amp = true;
  W.broken = false;
  W.stiff = stiff;
  W.breakN = breakN;
  W.maxF = 0;
  W.maxX = 0;
  W.vPush = 0;
  W.winF = 0;
}

// ───────────── 시험 ─────────────
static void t_boot() {
  printf("1. 켜기 · 빈칸\n");
  freshWorld();
  check(has(W.out[0].s, "READY ampt3") && has(W.out[0].s, "NOCAL=dir_x"), "READY 줄에 빈칸 목록", W.out[0].s);
  std::string r = send("HOME");
  check(starts(r, "ERR NOCAL dir_x"), "방향을 안 채우면 HOME 거절", r);
  r = send("JOG x 1");
  check(starts(r, "ERR NOCAL dir_x"), "방향을 안 채우면 JOG 거절", r);
  calibrate();
  send("SET x_touch_2 ?");
  r = send("HOME", 60000);
  check(starts(r, "OK HOME"), "HOME", r);
  send("ZSET 2", 6000);
  r = send("BREAK 2");
  check(starts(r, "ERR NOCAL x_touch_2"), "X 닿는 위치가 빈칸이면 BREAK 거절", r);
  r = send("SET f_max 500");
  check(starts(r, "ERR RANGE"), "범위 밖 값 거절", r);
  r = send("PING");
  check(r == "PONG", "PING", r);
  r = send("STATUS");
  check(has(r, "ST=IDLE") && has(r, "HOMED=XZCR") && has(r, "NOCAL=x_touch_2"), "STATUS", r);
}

static void t_home() {
  printf("2. HOME 순서 · 정확도\n");
  freshWorld();
  calibrate();
  W.needZ = 0;
  std::string r = send("HOME", 60000);
  check(starts(r, "OK HOME"), "HOME 끝", r);
  check(near(W.mm(AX_X), 1.0, 0.03), "X = 후퇴 자리 1.0", num(W.mm(AX_X)));
  check(near(W.mm(AX_Z), 34.5, 0.03), "Z = 10 mL 높이 34.5", num(W.mm(AX_Z)));
  check(near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "클램프 = 쉬는 자리 6.2 (스위치 안 눌림)", num(W.mm(AX_CL)));
  double d = remainder(W.mm(AX_RAIL) - W.hallAt, LAP);
  check(fabs(d) < 0.1, "레일 = 자석 가운데 (요람 0 = k3)", num(d));
  check(W.firstStep[AX_X] < W.firstStep[AX_CL] && W.firstStep[AX_CL] < W.firstStep[AX_Z] &&
            W.firstStep[AX_Z] < W.firstStep[AX_RAIL],
        "순서 X → 클램프 → Z → 레일");
  check(W.lastStep[AX_Z] < W.firstStep[AX_RAIL], "레일은 Z가 다 올라간 뒤에 돎");
  check(W.servoUs == 1000 && !W.servoOn, "서보 0도 자리 → 펄스 끊음");
  noErrors("부딪힘 · EN · 주파수 오류 없음");
  printf("     HOME %.1f s (%s)\n", W.ms / 1000.0, r.c_str());
  run(2500);
  check(!W.en[0] && W.en[1], "2초 쉬면 EN A 꺼짐 · EN B(레일)는 붙잡음");

  // 스위치가 눌린 채 시작
  freshWorld();
  calibrate();
  W.phys[AX_X] = -0.2 * SPU_X;
  W.swOn[SW_X] = true;
  r = send("HOME x", 20000);
  check(starts(r, "OK HOME") && near(W.mm(AX_X), 1.0, 0.03), "스위치가 눌린 채 시작해도 HOME x", r + " X=" + num(W.mm(AX_X)));
  // 방향을 틀리게 넣음 → 스위치 반대로 가다 못 찾음
  freshWorld();
  calibrate();
  send("SET dir_x 0");
  W.phys[AX_X] = 3.0 * SPU_X;
  r = send("HOME x", 20000);
  check(starts(r, "ERR HOME x NOSWITCH"), "방향이 틀리면 ERR HOME NOSWITCH", r);
  check(!W.errors.empty(), "(그때 실제로는 기계 끝에 부딪힘 — 그래서 방향은 빈칸으로 둠)");
  W.errors.clear();
  // 선 빠짐
  freshWorld();
  calibrate();
  send("HOME x", 20000);
  send("HOME cl", 20000);
  W.swBroken[SW_Z] = true;
  run(10);
  r = send("HOME z", 20000);
  check(starts(r, "ERR HOME z SWITCH"), "Z 스위치 선이 빠지면 ERR HOME SWITCH", r);
  check(W.mm(AX_Z) > 20.0, "그때 Z는 내려가지 않고 위로만 5 mm", num(W.mm(AX_Z)));
  // 클램프: 평소엔 쉬는 자리 (스위치 안 눌림), 레일이 돌 때만 스위치 너머 지나가는 자리 (12/6)
  freshWorld();
  calibrate();
  send("SET cl_open 7.1");
  send("HOME x", 20000);
  r = send("HOME cl", 20000);
  check(starts(r, "OK HOME") && near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "지나가는 자리가 7.1이어도 HOME cl은 쉬는 자리 6.2에서 끝 · 스위치 안 눌림", r + " CL=" + num(W.mm(AX_CL)));
  r = send("GO cl 7.1", 6000);
  check(starts(r, "OK GO") && near(W.mm(AX_CL), 7.1, 0.03) && W.swOn[SW_CL], "손으로 스위치 너머 7.1까지 열기 (ERR LIMIT 아님)", r);
  r = send("GO cl 7.3", 6000);
  check(starts(r, "ERR RANGE cl"), "지나가는 자리보다 더는 못 엶", r);
  r = send("GO cl 4.0", 6000);
  check(starts(r, "OK GO") && near(W.mm(AX_CL), 4.0, 0.03), "스위치가 눌린 자리에서 닫기", r);
  send("GO cl 7.1", 6000);
  r = send("HOME cl", 20000);
  check(starts(r, "OK HOME") && near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "스위치 너머에서 다시 HOME cl → 쉬는 자리", r + " CL=" + num(W.mm(AX_CL)));
  send("GO cl 3.0", 6000);
  W.phys[AX_CL] += 3.5 * SPU_CL;  // 스텝을 잃어 실제는 6.5
  r = send("GO cl 3.6", 6000);
  check(starts(r, "ERR LIMIT cl"), "닫힌 쪽 (센 위치 3.x)에서 스위치가 눌리면 여전히 ERR LIMIT", r);
  W.errors.clear();
  send("HOME cl", 20000);
  send("SET cl_rest 6.6");
  r = send("HOME cl", 20000);
  check(starts(r, "ERR HOME cl PARK") && has(r, "cl_rest"), "쉬는 자리에서도 스위치가 눌려 있으면 ERR HOME cl PARK (cl_rest를 더 작게)", r);
  send("SET cl_rest 6.2");
  r = send("SET cl_open 50.5");
  check(starts(r, "ERR RANGE"), "지나가는 자리 범위 검사 (50)", r);
  r = send("SET cl_rest 10.5");
  check(starts(r, "ERR RANGE"), "쉬는 자리 범위 검사 (10)", r);
  W.errors.clear();
  // 홀이 없음
  freshWorld();
  calibrate();
  W.magnet = false;
  r = send("HOME", 60000);
  check(starts(r, "ERR HOME rail NOHALL"), "자석을 못 보면 ERR HOME NOHALL", r);
}

static void t_rail() {
  printf("3. RAIL 칸 · 밀림 감시\n");
  homed();
  W.needZ = 34.5;
  double p0 = W.mm(AX_RAIL);
  uint32_t t0 = W.ms;
  std::string r = send("RAIL 1");
  uint32_t t1 = W.ms - t0;
  check(starts(r, "OK RAIL CELL=1"), "RAIL 1", r);
  printf("     1칸 %.2f s\n", t1 / 1000.0);
  size_t from = W.out.size();
  for (int i = 0; i < 7; i++) r = send("RAIL 1");
  check(starts(r, "OK RAIL CELL=8") && near(W.mm(AX_RAIL) - p0, LAP, 0.15), "8칸 = 한 바퀴", num(W.mm(AX_RAIL) - p0));
  std::string ev = lastWith("EV HALL ERR", from);
  check(!ev.empty() && fabs(field(ev, "ERR")) < 0.3, "한 바퀴마다 EV HALL (오차 작음)", ev);
  t0 = W.ms;
  for (int i = 0; i < 4; i++) r = send("RAIL 2");
  printf("     2칸 %.2f s\n", (W.ms - t0) / 4000.0);
  for (int i = 0; i < 2; i++) r = send("RAIL 4");
  check(starts(r, "OK RAIL CELL=24") && near(W.mm(AX_RAIL) - p0, 3 * LAP, 0.15), "24칸 뒤에도 칸 자리 (밀림 없음)", num(W.mm(AX_RAIL) - p0));
  noErrors("오류 없음");

  // 0.6 mm 밀림 → 고침
  W.phys[AX_RAIL] += 0.6 * SPU_RAIL;
  from = W.out.size();
  for (int i = 0; i < 8; i++) r = send("RAIL 1");
  ev = lastWith("EV HALL ERR", from);
  check(near(field(ev, "ERR"), 0.6, 0.2) && !has(ev, "STOP"), "0.6 mm 밀림 → EV HALL ERR ≈ 0.6, 계속", ev);
  check(near(W.mm(AX_RAIL) - p0, LAP * 4, 0.2), "고친 뒤 실제 자리가 칸에 맞음", num(W.mm(AX_RAIL) - p0 - LAP * 4));

  // 3.5 mm 밀림 → 정지 (hall_tol 2.5 — 벨트 장력으로 바퀴마다 ±0.8 흔들림, 12/8 기계)
  W.phys[AX_RAIL] += 3.5 * SPU_RAIL;
  from = W.out.size();
  for (int i = 0; i < 8; i++) {
    r = send("RAIL 1");
    if (!starts(r, "OK")) break;
  }
  ev = lastWith("EV HALL ERR", from);
  check(starts(r, "ERR HALL") && has(ev, "STOP") && near(field(ev, "ERR"), 3.5, 0.3), "3.5 mm 밀림 → 전부 정지", r + " / " + ev);
  r = send("STATUS");
  check(has(r, "ST=STOPPED:HALL") && has(r, "HOMED=XZC "), "STOPPED:HALL · 레일 원점 지워짐", r);
  r = send("RAIL 1");
  check(starts(r, "ERR STOPPED"), "RESUME 전에는 거절", r);
  send("RESUME");
  r = send("RAIL 1");
  check(starts(r, "ERR NOTHOMED rail"), "RESUME 뒤에도 레일은 HOME부터", r);
  r = send("HOME rail", 60000);
  check(starts(r, "OK HOME"), "HOME rail로 복구", r);

  // 자석이 떨어짐
  W.magnet = false;
  from = W.out.size();
  for (int i = 0; i < 9; i++) {
    r = send("RAIL 1");
    if (!starts(r, "OK")) break;
  }
  check(starts(r, "ERR HALL") && seen("EV HALL MISS", from), "자석이 안 보이면 EV HALL MISS → 정지", r);
  W.errors.clear();
}

static void t_locks() {
  printf("4. 인터록 (③-B 8절)\n");
  homed();
  W.needZ = 34.5;
  std::string r = send("RAIL 1 10");
  check(starts(r, "OK"), "Z가 10 mL 높이면 RAIL 1 10", r);
  r = send("ZSET 1", 6000);
  check(starts(r, "OK ZSET") && near(W.mm(AX_Z), 1.0, 0.03), "ZSET 1", r);
  r = send("RAIL 1");
  check(starts(r, "ERR LOCK Z"), "크기를 안 주면 10 mL로 봄 → Z가 낮아 거절", r);
  r = send("RAIL 1 2");
  check(starts(r, "ERR LOCK Z"), "2 mL가 지나가는데 Z가 1 mL 높이 → 거절", r);
  W.needZ = 1.0;
  r = send("RAIL 1 1");
  check(starts(r, "OK"), "1 mL만 지나가면 통과", r);
  W.needZ = 0;
  r = send("RAIL 1 0");
  check(starts(r, "OK"), "아무것도 안 지나가면 통과", r);
  r = send("RAIL 9");
  check(starts(r, "ERR ARG"), "칸 수 범위", r);

  r = send("BREAK 2");
  check(starts(r, "ERR LOCK Z"), "Z가 다른 크기 높이면 BREAK 거절", r);
  r = send("BREAK 1");
  check(starts(r, "ERR LOCK SERVO"), "서보가 다른 자리면 BREAK 거절", r);
  r = send("SERVO 1");
  check(starts(r, "OK SERVO") && W.servoUs == 2000, "SERVO 1 → 180도 자리", r);
  ampoule(80, 35);
  int b = sendAsync("BREAK 1");
  run(350);  // 클램프가 닫히는 중
  r = send("SERVO 2");
  check(starts(r, "ERR LOCK CLAMP"), "클램프가 닫힌 동안 SERVO 거절", r);
  r = send("RAIL 1 0");
  check(starts(r, "ERR LOCK"), "BREAK 중 RAIL 거절", r);
  r = send("ZSET 2");
  check(starts(r, "ERR LOCK"), "BREAK 중 ZSET 거절", r);
  r = send("BREAK 1");
  check(starts(r, "ERR BUSY"), "BREAK 중 BREAK는 BUSY", r);
  r = send("JOG x 1");
  check(starts(r, "ERR BUSY x"), "BREAK 중 JOG x는 BUSY", r);
  int a = sendAsync("ALIGN 180");
  r = send("STATUS");
  check(has(r, "BUSY:") && has(r, "ALIGN") && has(r, "BREAK"), "BREAK와 ALIGN이 동시에 돎", r);
  r = answer(a, 3000);
  check(starts(r, "OK ALIGN") && near(W.phys[AX_ROT] / SPU_ROT, 180.0, 0.3), "ALIGN 180", r + " " + num(W.phys[AX_ROT] / SPU_ROT));
  r = answer(b, 8000);
  check(starts(r, "OK BREAK"), "BREAK 1 끝", r);
  int rl = sendAsync("RAIL 1 0");
  run(100);
  r = send("ALIGN 10");
  check(starts(r, "ERR LOCK RAIL"), "레일이 도는 동안 ALIGN 거절", r);
  r = send("BREAK 1");
  check(starts(r, "ERR LOCK RAIL"), "레일이 도는 동안 BREAK 거절", r);
  r = answer(rl, 3000);
  check(starts(r, "OK RAIL"), "RAIL 끝", r);
  noErrors("인터록 덕에 부딪힘 없음");
}

// 레일이 돌 때만 클램프를 지나가는 자리로 벌리고, 끝나면 쉬는 자리로 닫음 (12/6 박도울: 평소엔 벌려 두지 않음)
static void t_pass() {
  printf("4-2. 클램프 지나가는 자리 (레일이 돌 때만)\n");
  freshWorld();
  calibrate();
  send("SET cl_open 7.1");
  W.needCl = 7.0;
  W.needZ = 0;
  std::string r = send("HOME", 60000);
  check(starts(r, "OK HOME") && near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "HOME 끝 = 쉬는 자리 6.2 · 스위치 안 눌림", r + " CL=" + num(W.mm(AX_CL)));
  check(W.minClRail > 7.05, "레일 원점을 찾는 동안 클램프는 늘 지나가는 자리 7.1", num(W.minClRail));
  noErrors("HOME — 부딪힘 없음");
  W.minClRail = 99;
  r = send("RAIL 1 0", 8000);
  check(starts(r, "OK RAIL CELL=1") && near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "RAIL: 벌림 → 레일 → 쉬는 자리로 닫고 끝", r + " CL=" + num(W.mm(AX_CL)));
  check(W.minClRail > 7.05, "레일이 도는 동안 클램프 7.1", num(W.minClRail));
  r = send("JOG rail 5");
  check(starts(r, "ERR LOCK CLAMP"), "쉬는 자리에서는 레일을 손으로 못 돌림", r);
  send("GO cl 7.1", 6000);
  r = send("JOG rail 5", 6000);
  check(starts(r, "OK JOG"), "지나가는 자리로 벌린 뒤에는 JOG rail", r);
  r = send("RAIL 0 0", 8000);
  check(starts(r, "OK RAIL CELL=1") && near(W.mm(AX_CL), 6.2, 0.03), "RAIL 0 → 칸 자리로 돌아오고 쉬는 자리로 닫음", r + " CL=" + num(W.mm(AX_CL)));
  noErrors("RAIL · JOG rail — 부딪힘 없음");
  // 레일이 도는 중 STOP → 클램프는 벌린 채 (앰플이 걸쳐 있을 수 있어 닫지 않음) → RAIL 0으로 마저 가면 닫힘
  int id = sendAsync("RAIL 4 0");
  run(600);
  send("STOP");
  r = answer(id, 3000);
  check(starts(r, "ERR"), "STOP → RAIL 끊김", r);
  check(W.mm(AX_CL) > 7.05, "끊긴 뒤 클램프는 지나가는 자리에 남음", num(W.mm(AX_CL)));
  run(1500);
  send("RESUME");
  r = send("RAIL 0 0", 8000);
  check(starts(r, "OK RAIL CELL=5") && near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "RAIL 0으로 마저 가면 쉬는 자리로 닫힘", r + " CL=" + num(W.mm(AX_CL)));
  // 쉬는 자리에서 Z · 서보 · 깨기가 되고, 깨기 끝도 쉬는 자리
  r = send("ZSET 1", 8000);
  check(starts(r, "OK ZSET"), "쉬는 자리에서 ZSET", r);
  r = send("SERVO 1", 3000);
  check(starts(r, "OK SERVO"), "쉬는 자리에서 SERVO", r);
  ampoule(80, 35);
  r = send("BREAK 1", 10000);
  check(starts(r, "OK BREAK") && near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "BREAK 끝 = 쉬는 자리 6.2 (지나가는 자리 아님)", r + " CL=" + num(W.mm(AX_CL)));
  W.amp = false;
  // HOME rail만 해도 벌렸다 닫음
  send("ZSET 10", 8000);
  W.minClRail = 99;
  r = send("HOME rail", 30000);
  check(starts(r, "OK HOME") && near(W.mm(AX_CL), 6.2, 0.03) && W.minClRail > 7.05, "HOME rail도 벌렸다 닫음", r + " CL=" + num(W.mm(AX_CL)) + " min=" + num(W.minClRail));
  noErrors("부딪힘 없음");
  W.needCl = 5.5;
}

static void t_review() {
  printf("11. 검토에서 나온 것\n");
  homed();
  W.needZ = 0;
  std::string r;
  // Z가 움직이는 동안 X · 클램프 손 이동
  send("ZSET 1", 8000);
  int id = sendAsync("ZSET 10");
  run(300);
  r = send("GO x 9");
  check(starts(r, "ERR LOCK Z"), "Z가 움직이는 동안 GO x 거절", r);
  r = send("GO cl -2");
  check(starts(r, "ERR LOCK Z"), "Z가 움직이는 동안 GO cl 거절", r);
  r = send("JOG x 1");
  check(starts(r, "ERR LOCK Z"), "Z가 움직이는 동안 JOG x 거절", r);
  r = answer(id, 8000);
  check(starts(r, "OK ZSET"), "ZSET은 끝까지", r);

  // 서보 펄스 끊기는 축이 다 멈춘 뒤에만 (hal_servo_off가 W.err로 잡는다)
  id = sendAsync("ZSET 1");
  r = send("SERVO 1", 3000);
  check(starts(r, "OK SERVO") && W.servoOn, "Z가 도는 중 SERVO 끝 → 펄스는 아직 유지", r);
  answer(id, 8000);
  run(5);
  check(!W.servoOn, "Z가 멈추자 펄스 끊음");
  send("ZSET 10", 8000);
  send("SERVO 0", 3000);
  id = sendAsync("RAIL 2 0");
  run(200);
  send("SERVO OFF");
  check(starts(answer(id, 5000), "OK RAIL"), "레일이 도는 중 SERVO OFF → 레일은 그대로");
  id = sendAsync("RAIL 8 0");
  run(400);
  r = send("STOP");
  run(1500);
  send("RESUME");
  send("RAIL 0 0", 8000);
  noErrors("축이 도는 중에는 서보 펄스를 끊지 않음 · 부딪힘 없음");

  // 가장 긴 답이 출력 버퍼(8192)에 들어가는지
  size_t from = W.out.size();
  raw("CONFIG");
  size_t bytes = 0;
  for (size_t i = from; i < W.out.size(); i++) bytes += W.out[i].s.size() + 1;
  check(bytes > 1000 && bytes < 7600 && seen("OK CONFIG", from), "CONFIG 전체가 출력 버퍼 안 (8192)", std::to_string(bytes) + " 바이트");
  from = W.out.size();
  raw("HELP");
  bytes = 0;
  for (size_t i = from; i < W.out.size(); i++) bytes += W.out[i].s.size() + 1;
  check(bytes > 300 && bytes < 7600, "HELP 전체가 출력 버퍼 안", std::to_string(bytes) + " 바이트");

  // 레일이 자석 구간 경계 바로 앞에 선 채 잡음으로 '들어감'이 켜져도 다음 통과에서 MISS로 멈추지 않음
  homed();
  W.needZ = 0;
  send("RAIL 7 0", 8000);
  from = W.out.size();
  send("JOG rail " + std::to_string(LAP - 7 * CELL - 4.7), 8000);  // 자석 가운데 4.7 mm 앞 (홀 ≈ 기준 + 123: 들어감 150 · 나감 100 사이)
  run(300);
  check(!M->hallIn, "(준비: 아직 자석 구간 밖)");
  W.hallBias = 60;  // 선 채로 잡음
  run(5);
  W.hallBias = 0;
  run(200);
  check(M->hallIn, "(준비: 선 채로 '들어감'이 켜짐)");
  r = send("RAIL 1 0", 8000);
  std::string r2 = send("RAIL 1 0", 8000);
  check(starts(r, "OK RAIL CELL=8") && starts(r2, "OK RAIL CELL=9") && !seen("EV HALL MISS", from), "그래도 MISS 오탐 없음", r + " / " + r2);
  for (int k = 0; k < 16 && starts(r, "OK"); k++) r = send("RAIL 1 0", 8000);
  check(starts(r, "OK RAIL") && !seen("STOP", from) && seen("EV HALL ERR", from), "그 뒤 두 바퀴도 정상 (EV HALL 다시 나옴)", r);

  // 요람별 보정 (12/3 가이드 시험 6): 요람 n = 요람 0 뒤에서 n번째, HOME 직후 k0에는 요람 3
  homed();
  W.needZ = 0;
  {
    double p0 = W.mm(AX_RAIL);
    send("SET cr_5 0.4");
    send("SET cr_6 -0.3");
    r = send("RAIL 2 0", 8000);
    check(starts(r, "OK RAIL CELL=2 CRADLE=5") && near(W.mm(AX_RAIL) - p0, 2 * CELL - 0.4, 0.06), "요람 5가 k0에 올 때 0.4 mm 덜 감", r + " " + num(W.mm(AX_RAIL) - p0));
    r = send("RAIL 1 0", 8000);
    check(starts(r, "OK RAIL CELL=3 CRADLE=6") && near(W.mm(AX_RAIL) - p0, 3 * CELL + 0.3, 0.06), "요람 6은 0.3 mm 더 감", r + " " + num(W.mm(AX_RAIL) - p0));
    r = send("RAIL 1 0", 8000);
    check(starts(r, "OK RAIL CELL=4 CRADLE=7") && near(W.mm(AX_RAIL) - p0, 4 * CELL, 0.06), "보정 없는 요람은 칸 자리 그대로", r + " " + num(W.mm(AX_RAIL) - p0));
    from = W.out.size();
    r = send("RAIL 6 0", 8000);  // 10칸 = 요람 5가 다시 k0 (자석도 한 번 지나감)
    std::string ev = lastWith("EV HALL", from);
    // 자석을 지나며 홀로 고친 만큼은 1 ms 읽기 간격 (145 mm/s → 0.145 mm) 안에서 흔들림 → 0.2. 그 뒤 요람 보정은 이 자리 기준으로 정확히
    check(starts(r, "OK RAIL CELL=10 CRADLE=5") && near(W.mm(AX_RAIL) - p0, 10 * CELL - 0.4, 0.2) && !ev.empty() && fabs(field(ev, "ERR")) < 0.3 && !has(ev, "STOP"),
          "한 바퀴 뒤에도 같은 자리 · 홀 오차는 그대로 작음", r + " / " + ev + " " + num(W.mm(AX_RAIL) - p0));
    double p10 = W.mm(AX_RAIL);  // 요람 5가 k0 (cr_5 0.4)
    send("SET cr_5 0.9");
    r = send("RAIL 0 0", 8000);
    check(near(W.mm(AX_RAIL) - p10, -0.5, 0.06), "값을 고치고 RAIL 0 → 그 자리에서 바로 다시 맞춤 (0.5 mm 더 덜 감)", num(W.mm(AX_RAIL) - p10));
    send("SET cr_k 6");  // 회전 자리 k6 기준: 10칸이면 k6에는 요람 7
    send("SET cr_7 -0.5");
    r = send("RAIL 0 0", 8000);
    check(starts(r, "OK RAIL CELL=10 CRADLE=7") && near(W.mm(AX_RAIL) - p10, 0.4 + 0.5, 0.06), "cr_k 6 = 회전 자리에 온 요람으로 맞춤", r + " " + num(W.mm(AX_RAIL) - p10));
    r = send("SET cr_3 9");
    check(starts(r, "ERR RANGE"), "보정은 ±5 mm 안", r);
    noErrors("오류 없음");
  }

  // 가이드 시험 7: 손 조작으로 한 번 깨기 (protocol3.md 10절 순서 그대로)
  homed();
  ampoule(80, 35);
  {
    const char* seq[] = {"ZSET 5", "SERVO 5", "PROBE 5", "SET x_touch_5 8.03", "SET f_max 40", "GO cl 0", "GO x 7.03", "JOG x 3 2.5", "GO x 1", "GO cl 6.2"};
    std::string bad;
    for (const char* c : seq) {
      r = send(c, 20000);
      if (!starts(r, "OK")) bad += std::string(c) + " → " + r + "; ";
    }
    check(bad.empty() && W.broken, "손 조작 순서로 파단 (PROBE → GO cl → GO x → JOG x)", bad);
    ampoule(80, 1000);  // 안 깨지는 앰플 → 손 이동도 f_max 40에서 멈춤
    send("GO cl 0", 8000);
    send("GO x 7.03", 8000);
    r = send("JOG x 3 2.5", 8000);
    check(starts(r, "ERR FORCE") && W.maxF < 40 + 2 * 80 * 2.5 / 80.0 + 1, "안 깨지면 손 이동도 40 N에서 멈춤", r + " 실제 " + num(W.maxF));
    send("GO x 1", 8000);
    send("GO cl 6.2", 8000);
    W.amp = false;
    noErrors("오류 없음");
  }

  // 로드셀 값이 굳은 채 '준비됨' (SCK 빠짐 · DT 단락)
  homed();
  send("ZSET 2", 8000);
  ampoule(80, 1000);
  W.lcStuck = true;
  run(1500);
  W.maxX = 0;
  r = send("BREAK 2", 10000);
  check(starts(r, "ERR LOADCELL") && W.maxX < 1.1, "굳은 로드셀이면 BREAK를 시작하지 않음", r);
  r = send("STATUS");
  check(has(r, "WARN=") && has(r, "LC"), "STATUS에 로드셀 경고", r);
  W.lcStuck = false;
  run(2500);  // 샘플률을 1초 창으로 재니 정상으로 돌아온 뒤 최대 2초는 거절한다
  check(!has(send("STATUS"), "LC_STUCK"), "선을 고치면 경고가 풀림");
  // 미는 중에 굳음
  ampoule(80, 1000);
  W.maxF = 0;
  id = sendAsync("BREAK 2");
  for (int t = 0; t < 8000 && W.mm(AX_X) < 8.1; t++) run(1);
  check(W.mm(AX_X) >= 8.1 && W.maxF > 3, "(준비: 밀기 시작함)", num(W.mm(AX_X)) + " mm · " + num(W.maxF) + " N");
  uint32_t tStuck = W.ms;
  W.lcStuck = true;
  for (int t = 0; t < 2000 && M->ax[AX_X].sgn > 0; t++) run(1);  // 뒤로 돌아설 때까지
  uint32_t tBack = W.ms;
  r = answer(id, 10000);
  check(starts(r, "ERR LOADCELL") && tBack - tStuck <= 20 && W.maxF < 15, "미는 중 굳으면 20 ms 안에 멈추고 후퇴",
        r + " · " + std::to_string((int)(tBack - tStuck)) + " ms · 실제 최고 " + num(W.maxF) + " N");
  check(near(W.mm(AX_X), 1.0, 0.03) && near(W.mm(AX_CL), 6.2, 0.03), "X 후퇴 · 클램프 열림");
  W.lcStuck = false;
  run(2500);
  W.amp = false;

  // 문이 2 ms만 열렸다 닫힘 (리드 스위치 튐) — 코어 1은 끊었는데 코어 0이 모르고 지나가면 안 됨
  send("RAIL 0 0", 8000);
  from = W.out.size();
  id = sendAsync("RAIL 4 0");
  run(300);
  W.door = true;
  run(2);
  W.door = false;
  run(30);
  r = answer(id, 10, from);
  check(starts(r, "ERR DOOR") && seen("EV DOOR 1", from) && seen("EV DOOR 0", from), "2 ms 문 튐 → ERR DOOR · EV DOOR 1 · 0", r);
  r = send("STATUS");
  check(has(r, "ST=STOPPED:DOOR") && !M->ax[AX_RAIL].moving, "멈춘 채로 남음 (다시 달리지 않음)", r);
  send("RESUME");
  r = send("RAIL 0 0", 8000);
  check(starts(r, "OK RAIL CELL=4"), "RESUME → RAIL 0으로 마저", r);
  // 1 ms 튐은 무시
  from = W.out.size();
  id = sendAsync("RAIL 1 0");
  run(100);
  W.door = true;
  run(1);
  W.door = false;
  r = answer(id, 5000, from);
  check(starts(r, "OK RAIL") && !seen("EV DOOR", from), "1 ms 튐은 무시", r);
  noErrors("오류 없음");
}

static void t_break() {
  printf("5. BREAK (파단 판정)\n");
  homed();
  send("ZSET 2", 6000);
  ampoule(80, 35);
  size_t from = W.out.size();
  uint32_t t0 = W.ms;
  std::string r = send("BREAK 2", 10000);
  check(starts(r, "OK BREAK") && near(field(r, "F"), 35, 3), "파단: 최고 힘 ≈ 35 N", r);
  check(near(field(r, "X"), 35.0 / 80 - 2.0 / 80, 0.12), "민 거리 (닿음 → 파단)", r);
  check(seen("EV BREAK F=", from), "EV BREAK");
  int forces = 0;
  for (size_t i = from; i < W.out.size(); i++) forces += starts(W.out[i].s, "FORCE ");
  check(forces > 15, "FORCE 줄 (샘플마다)", std::to_string(forces));
  check(W.maxX - (W.touch + 35.0 / 80) < 0.15, "깨진 뒤 더 간 거리 < 0.15 mm", num(W.maxX - (W.touch + 35.0 / 80)));
  check(near(W.mm(AX_X), 1.0, 0.03) && near(W.mm(AX_CL), 6.2, 0.03), "X 후퇴 · 클램프 열림");
  printf("     BREAK 2 mL %.2f s (%s)\n", (W.ms - t0) / 1000.0, r.c_str());

  ampoule(150, 1000);  // 안 깨지는 것
  from = W.out.size();
  r = send("BREAK 2", 10000);
  check(starts(r, "ERR NOBREAK FMAX"), "안 깨지면 힘 한계에서 멈춤", r);
  check(W.maxF < 78 + 2 * 150 * 2.5 / 80 + 1, "실제 최고 힘이 한계 + 샘플 2개분 안", num(W.maxF));
  check(seen("EV NOBREAK", from) && near(W.mm(AX_X), 1.0, 0.03) && near(W.mm(AX_CL), 6.2, 0.03), "EV NOBREAK · 후퇴 · 열림");

  W.amp = false;  // 앰플 없음
  W.maxX = 0;
  r = send("BREAK 2", 12000);
  check(starts(r, "ERR NOBREAK LIMIT"), "앰플이 없으면 거리 한계에서 멈춤", r);
  check(W.maxX <= 12.55, "X 한계(12.5)를 안 넘음", num(W.maxX));

  ampoule(80, 12);  // 10 mL 값표 (클램프 Δ +1.5)
  send("ZSET 10", 6000);
  int b = sendAsync("BREAK 10");
  double minCl = 99;
  for (int i = 0; i < 6000 && M->jBreak.st; i++) {
    run(1);
    if (W.mm(AX_CL) < minCl) minCl = W.mm(AX_CL);
  }
  r = answer(b, 100);
  check(starts(r, "OK BREAK") && near(minCl, 1.5, 0.02), "10 mL: 클램프가 Δ +1.5까지만 닫힘", r + " Δ=" + num(minCl));

  // 로드셀
  send("ZSET 2", 6000);
  W.lcDead = true;
  run(700);
  W.maxX = 0;
  r = send("BREAK 2", 5000);
  check(starts(r, "ERR LOADCELL") && W.maxX < 1.1, "로드셀 값이 안 오면 밀지 않음", r);
  W.lcDead = false;
  run(1200);
  ampoule(80, 35);
  W.dieAtX = 8.2;
  r = send("BREAK 2", 10000);
  check(starts(r, "ERR LOADCELL") && W.maxX < 8.2 + 0.5, "미는 중 끊기면 멈추고 후퇴", r + " maxX=" + num(W.maxX));
  check(near(W.mm(AX_X), 1.0, 0.03), "후퇴함");
  W.dieAtX = 1e9;
  run(1200);
  ampoule(80, 35);
  W.cpn = -45000;  // 부호가 반대인 로드셀
  r = send("BREAK 2", 10000);
  check(starts(r, "ERR LOADCELL SIGN"), "힘 부호가 반대면 알려 줌", r);
  check(W.maxF < 10, "그때도 3 N쯤에서 멈춤", num(W.maxF));
  W.cpn = 45000;

  // 닿는 위치 재기 (PROBE)
  ampoule(80, 35);
  r = send("PROBE 2", 20000);
  check(starts(r, "OK PROBE") && near(field(r, "X"), 8.0 + 2.0 / 80, 0.05), "PROBE: 닿는 위치 ≈ 8.03", r);
  check(W.maxF < 5 && !W.broken && near(W.mm(AX_X), 1.0, 0.03) && near(W.mm(AX_CL), 6.2, 0.03), "PROBE: 5 N 안에서 멈추고 물러남", num(W.maxF));
  W.amp = false;
  r = send("PROBE 2", 30000);
  check(starts(r, "ERR PROBE NOTOUCH"), "PROBE: 앰플이 없으면 NOTOUCH", r);
  // x_touch를 잘못 넣음 (실제는 6.5에서 닿음) → 빠른 접근 중 멈춤
  ampoule(80, 1000);
  W.touch = 6.5;
  size_t f2 = W.out.size();
  r = send("BREAK 2", 10000);
  check(starts(r, "ERR TOUCH EARLY") && seen("EV TOUCH EARLY", f2), "닿는 위치가 틀리면 빠른 접근 중 멈춤", r);
  printf("     (닿는 위치가 1.5 mm 틀렸을 때 실제 최고 힘 %.0f N)\n", W.maxF);
  check(near(W.mm(AX_X), 1.0, 0.03), "후퇴함");
  check(has(r, "HOME x") && !has(send("STATUS"), "HOMED=X"), "40 mm/s에서 끊었으니 X 원점을 버림", r);
  r = send("HOME x", 20000);
  check(starts(r, "OK HOME"), "HOME x로 복구", r);
  W.touch = 8.0;
  // 손 이동에도 힘 한계
  ampoule(150, 1000);
  r = send("GO x 12", 10000);
  check(starts(r, "ERR FORCE") && W.maxF < 78 + 2 * 150 * 5 / 80.0 + 1, "GO x로 밀어도 힘 한계에서 멈춤", r + " 실제 " + num(W.maxF));
  send("GO x 1", 5000);

  // 로드셀 샘플률별 파단 속도: 80 Hz = x_push_v 2.5, 개조 안 한 10 Hz 보드 = x_push_v10 2.0 (D-95), 더 느리면 비례
  {
    struct { double period; double v; const char* name; } C[] = {
        {12.5, 2.5, "80 Hz → 2.5 mm/s 그대로"},
        {83.3, 2.0, "12 Hz (새 보드 실측) → 2.0 mm/s"},
        {100, 2.0, "10 Hz → 2.0 mm/s"},
        {180, 2.0 * (1000 / 180.0) / 10, "5.6 Hz → 샘플 사이 0.2 mm로 비례 (1.1 mm/s)"},
    };
    for (auto& c : C) {
      W.lcPeriod = c.period;
      run(2500);
      ampoule(20, 35);  // 무른 앰플: 닿고 1.75 mm 더 밀어야 깨짐
      t0 = W.ms;
      r = send("BREAK 2", 30000);
      check(starts(r, "OK BREAK") && near(W.vPush, c.v, 0.12), c.name, r + " 속도 " + num(W.vPush) + " · " + num((W.ms - t0) / 1000.0) + " s");
    }
    W.lcPeriod = 12.5;
    run(2500);
  }
  noErrors("오류 없음");
}

// 끌림 빼기 (B) · 위치로 깨기 (A) — 12/6 밤: 앰플 없이도 X 자리마다 0~6 N이 걸려 5 mL 파단 (닿은 뒤 1.8 N)이 묻힘
static void dragMachine() {  // 기계와 같게: x_touch_5 11.5 · x_max 16 · f_max 40 · 10 Hz 로드셀 · 오늘 잰 끌림
  homed();
  send("SET x_touch_5 11.5");
  send("SET x_touch_1 11.4");
  send("SET x_max 16");
  send("SET f_max 40");
  send("SET d_5 2");
  send("SET d_1 2");
  send("ZSET 5", 8000);
  W.lcPeriod = 89;
  W.lcAvg = true;
  W.lcNoise = 0.15;  // 샘플마다 잡음 (두 번 잰 사이 차이는 아래 '끌림이 달라졌을 때'에서 따로)
  W.drag = true;
  W.hiX = 17.0;
  W.touch = 11.5;
  run(3000);
  W.errors.clear();
}
static int commas(const std::string& t) { return (int)std::count(t.begin(), t.end(), ','); }
static void t_drag() {
  printf("5-2. 끌림 빼기 (DRAG) · 위치로 깨기 (brk_pos)\n");
  dragMachine();
  std::string r;
  // 표 없이 (지금 기계). 빠른 접근 중 끌림 봉우리 (x 5, 4.95 N) + 후퇴 뒤 영점 (−0.5 N)이 '먼저 닿음' 5 N을 넘는다
  // → 표가 없으면 닿는 위치 4 mm 앞부터만 봄
  r = send("PROBE 5", 30000);
  check(starts(r, "OK PROBE") && field(r, "X") < 5, "표 없이 PROBE: 끌림 (x 3 근처 2 N)에서 멈춰 틀린 자리를 알려 줌", r);
  send("SET brk_pos 0");
  ampoule(2.5, 1.8);
  r = send("BREAK 5", 30000);
  check(starts(r, "ERR NOBREAK") && W.broken, "표 없이 · brk_pos 0: 5 mL는 깨졌는데 ERR NOBREAK (12/6 기계와 같음)", r);
  send("SET brk_pos 1");
  ampoule(2.5, 1.8);
  W.maxX = 0;
  r = send("BREAK 5", 30000);
  check(starts(r, "OK BREAK POS") && W.broken && near(W.maxX, 13.5, 0.05) && has(r, "TOUCH=1"),
        "위치로 깨기 (brk_pos 1): 닿는 위치 + d_5 = 13.5까지 밀고 OK BREAK POS", r + " maxX=" + num(W.maxX));
  check(near(field(r, "X"), 13.5 - 11.5, 0.6), "POS의 X = 닿은 자리부터 민 거리", r);
  send("SET d_5 6");
  ampoule(2.5, 1.8);
  r = send("BREAK 5", 30000);
  check(starts(r, "ERR NOBREAK LIMIT") && has(r, "d_5"), "x_touch + d가 x_max를 넘으면 POS가 아니라 ERR NOBREAK LIMIT (d_5를 줄이라고)", r);
  send("SET d_5 2");
  // 표 없이도 닿는 위치가 4 mm 안에서 틀리면 여전히 멈춤
  ampoule(80, 1000);
  W.touch = 9.0;
  r = send("BREAK 5", 30000);
  check(starts(r, "ERR TOUCH EARLY"), "표 없이: 실제 닿는 자리가 2.5 mm 앞이면 ERR TOUCH EARLY", r);
  W.touch = 11.5;
  send("HOME x", 20000);

  // 앰플 없이 끌림 표 (B)
  W.amp = false;
  size_t from = W.out.size();
  r = send("DRAG 5 3", 120000);
  check(starts(r, "OK DRAG 5 N=3") && has(r, "STOP=10.50/") && field(r, "X") <= 1.2 && has(r, "~13.9"), "DRAG 5 3: 세 번 밀어 표 (BREAK 영점 자리 10.5에서 멈춰 잼, 끝 ≈ 13.5 + 0.5)", r);
  check(field(r, "SPREAD") < 0.35, "세 번 사이 차이 작음", r);
  check(near(W.mm(AX_X), 1.0, 0.03) && near(W.mm(AX_CL), 6.2, 0.03) && !seen("EV ", from), "끝나면 후퇴 · 쉬는 자리, EV 줄 없음");
  int forces = 0;
  for (size_t i = from; i < W.out.size(); i++) forces += starts(W.out[i].s, "FORCE ");
  check(forces > 60, "DRAG도 FORCE 줄", std::to_string(forces));
  from = W.out.size();
  r = send("DRAG 5 DUMP");
  {
    std::vector<double> d;
    for (size_t i = from; i < W.out.size(); i++)
      if (starts(W.out[i].s, "DRAGPT 5 ")) {
        double x, F;
        sscanf(W.out[i].s.c_str() + 9, "%lf,%lf", &x, &F);
        if (x < 1.6 || (x > 10.3 && x < 10.9)) continue;  // 출발 · 멈췄다 다시 출발하는 구간
        d.push_back(F - dragProfile(x));
      }
    double mu = 0, worst = 0;
    for (double v : d) mu += v / d.size();
    for (double v : d) worst = std::max(worst, fabs(v - mu));
    check(d.size() > 50 && worst < 0.5, "표 모양 = 실제 끌림 모양 (오차 0.5 N 안 — 10 Hz 샘플이 0.09 mm 늦게 읽는 몫 포함, BREAK도 같음)", std::to_string(d.size()) + "칸, 최대 " + num(worst));
  }
  r = send("DRAG");
  check(starts(r, "OK DRAG") && has(r, " 5:1.10~13.90/3회") && has(r, " 1:-"), "DRAG 목록", r);

  // 표를 빼고 힘으로 잡음
  send("SET f_min 1.0");  // 10 Hz로 본 5 mL 최고 힘이 1.2~1.5라서 (아래 비교: 1.0이 거짓 OK 없이 가장 많이 힘으로 잡음)
  send("SET f_touch 0.8");
  ampoule(2.5, 1.8);
  W.maxX = 0;
  from = W.out.size();
  r = send("BREAK 5", 30000);
  double xb = 11.5 + 1.8 / 2.5;
  check(starts(r, "OK BREAK F=") && W.broken, "표를 빼면 5 mL 파단을 힘으로 잡음 (POS 아님)", r);
  check(near(field(r, "F"), 1.4, 0.45), "최고 힘 1~1.9 N (끌림을 뺀 앰플 몫 — 10 Hz라 깨지기 직전 샘플은 1.8보다 작음)", r);
  check(W.maxX < xb + 0.6, "깨진 뒤 0.6 mm 안에 물러남", num(W.maxX - xb));
  check(commas(lastWith("FORCE ", from)) == 3, "FORCE 줄에 뺀 힘 · 날 힘 둘 다", lastWith("FORCE ", from));
  // PROBE도 끌림을 빼고
  ampoule(2.5, 1000);
  r = send("PROBE 5", 30000);
  check(starts(r, "OK PROBE") && near(field(r, "X"), 11.5 + 0.8 / 2.5, 0.3), "표를 빼면 PROBE가 진짜 닿는 자리 (11.5 + 0.8 N 몫)", r);
  // brk_pos 2: 힘은 기록만, 늘 끝까지
  send("SET brk_pos 2");
  ampoule(2.5, 1.8);
  W.maxX = 0;
  r = send("BREAK 5", 30000);
  check(starts(r, "OK BREAK POS") && W.broken && near(W.maxX, 13.5, 0.05) && near(field(r, "SEEN"), xb, 0.6),
        "brk_pos 2: 끝까지 밀고, 힘으로 본 파단 자리는 SEEN=", r);
  send("SET brk_pos 1");
  // 1 mL (표는 크기마다)
  send("ZSET 1", 8000);
  send("SERVO 1", 3000);
  W.amp = false;
  r = send("DRAG 1 2", 90000);
  check(starts(r, "OK DRAG 1 N=2") && has(r, "STOP=10.40/"), "DRAG 1 2", r);
  ampoule(3.0, 3.5);
  W.touch = 11.4;
  r = send("BREAK 1", 30000);
  check(starts(r, "OK BREAK F=") && W.broken && near(field(r, "F"), 3.5, 0.6), "1 mL도 힘으로 잡음", r);
  W.touch = 11.5;
  send("SERVO 5", 3000);
  send("ZSET 5", 8000);

  // 끌림이 잴 때와 달라졌을 때 (12/6 두 번 잰 차이: 대부분 0.4 N 안, 가장 큰 곳 약 1 N) — f_min 1.2 · 1.0 비교
  for (double fmin : {1.2, 1.0}) {
    send("SET f_min " + num(fmin));
    int byF = 0, byPos = 0, wrong = 0, errs = 0;
    std::string bad;
    for (int k = 0; k < 24; k++) {
      W.dragScale = 1 + 0.08 * W.rnd();
      W.dragShift = 0.15 * W.rnd();
      W.dragWob = 0.3 * fabs(W.rnd());
      W.dragPhase = 3 * W.rnd();
      ampoule(2.5, 1.8);
      r = send("BREAK 5", 30000);
      if (starts(r, "OK BREAK") && !W.broken) wrong++, bad += r + "; ";
      else if (starts(r, "OK BREAK POS")) byPos++;
      else if (starts(r, "OK BREAK F")) byF++;
      else errs++, bad += r + "; ";
    }
    printf("     f_min %.1f, 끌림이 ±8 %% · ±0.15 mm · 물결 0.3 N 달라져도 (24번): 힘으로 %d · 위치로 %d · 안 깨졌는데 OK %d · 오류 %d\n", fmin, byF, byPos, wrong, errs);
    check(wrong == 0 && errs == 0, fmin > 1.1 ? "f_min 1.2: 끌림이 달라져도 안 깨진 채 OK가 없고 오류도 없음" : "f_min 1.0: 〃", bad);
  }
  send("SET f_min 1.0");
  W.dragScale = 1;
  W.dragShift = W.dragWob = 0;

  // X 드라이버가 잠겨 안 돎 (Q-98, 12/7 밤 BREAK 5가 그대로 OK BREAK POS를 냄) → 표로 알아챔
  ampoule(2.5, 1.8);
  W.xStuck = true;
  r = send("BREAK 5", 30000);
  check(starts(r, "ERR XSTUCK") && !W.broken, "X가 안 돌면 OK가 아니라 ERR XSTUCK", r);
  check(!has(send("STATUS"), "HOMED=X"), "그때 X 원점을 버림");
  W.amp = false;
  r = send("DRAG 5", 60000);
  check(starts(r, "ERR NOTHOMED x"), "원점 없으면 DRAG 안 함", r);
  W.xStuck = false;
  send("HOME x", 20000);
  std::string tab = send("DRAG");
  W.xStuck = true;
  r = send("DRAG 5", 60000);
  check(starts(r, "ERR DRAG FLAT"), "X가 안 돌 때 DRAG = ERR DRAG FLAT", r);
  check(send("DRAG") == tab, "그때 표는 그대로", tab);
  W.xStuck = false;
  W.phys[AX_X] = 1.0 * SPU_X;
  send("HOME x", 20000);
  // 표가 있어도 닿는 위치가 틀리면 빠른 접근 중 멈춤
  ampoule(80, 1000);
  W.touch = 8.0;
  r = send("BREAK 5", 30000);
  check(starts(r, "ERR TOUCH EARLY"), "표가 있어도 x_touch가 틀리면 ERR TOUCH EARLY", r);
  W.touch = 11.5;
  send("HOME x", 20000);
  // 앰플이 있거나 걸리면 DRAG가 멈추고 표는 그대로
  std::string before = send("DRAG");
  ampoule(150, 1000);
  r = send("DRAG 5", 60000);
  check(starts(r, "ERR DRAG FMAX") && W.maxF < 40, "DRAG 중 20 N 넘으면 멈춤 (ERR DRAG FMAX)", r + " 실제 " + num(W.maxF));
  check(send("DRAG") == before, "그때 표는 그대로", before);
  W.amp = false;
  // STOP으로 끊어도 표는 그대로
  int id = sendAsync("DRAG 5 2");
  run(4000);
  send("STOP");
  r = answer(id, 3000);
  check(starts(r, "ERR"), "STOP → DRAG 끊김", r);
  run(2000);  // STOP은 서서히 세움
  send("RESUME");
  check(send("DRAG") == before, "끊긴 DRAG는 표를 안 바꿈", before);
  // 저장 · 지우기
  r = send("SAVE");
  check(starts(r, "OK SAVE") && has(r, "DRAG 2"), "SAVE가 끌림 표 둘도 저장", r);
  boot();
  r = send("DRAG");
  check(has(r, " 5:1.10~13.90/3회") && has(r, " 1:1.00~13.80/2회"), "다시 켜도 표가 남음", r);
  r = send("DRAG 5 OFF");
  check(starts(r, "OK DRAG 5 OFF") && has(send("DRAG"), " 5:-"), "DRAG 5 OFF", r);
  send("DEFAULTS");
  r = send("DRAG");
  check(has(r, " 1:-") && has(r, " 5:-"), "DEFAULTS는 표도 지움", r);
  send("SAVE");
  boot();
  check(has(send("DRAG"), " 1:-"), "DEFAULTS → SAVE면 플래시에서도 지워짐");
  W.drag = false;
  W.lcAvg = false;
  W.lcNoise = 0.05;
}

static void t_door() {
  printf("6. 앞문 · STOP\n");
  homed();
  W.needZ = 0;
  double p0 = W.mm(AX_RAIL);
  size_t from = W.out.size();
  int id = sendAsync("RAIL 4 0");
  run(300);
  W.door = true;
  uint32_t tDoor = W.ms;
  run(50);
  std::string r = answer(id, 10, from);
  check(starts(r, "ERR DOOR") && seen("EV DOOR 1", from), "문 열림 → 작업 ERR DOOR · EV DOOR 1", r);
  check(W.lastStep[AX_RAIL] <= tDoor + 5, "5 ms 안에 펄스 끊김", std::to_string((int)(W.lastStep[AX_RAIL] - tDoor)) + " ms");
  check(!W.en[0] && !W.en[1], "EN A · B 꺼짐");
  r = send("RAIL 1 0");
  check(starts(r, "ERR STOPPED DOOR"), "열린 동안 거절", r);
  r = send("RESUME");
  check(starts(r, "ERR LOCK DOOR"), "열린 채 RESUME 거절", r);
  W.door = false;
  run(20);
  check(seen("EV DOOR 0", from), "EV DOOR 0");
  r = send("RAIL 1 0");
  check(starts(r, "ERR STOPPED"), "닫아도 RESUME 전에는 거절", r);
  r = send("RESUME");
  check(starts(r, "OK RESUME") && W.en[1], "RESUME → EN B 다시 켜짐", r);
  r = send("RAIL 0 0");
  check(starts(r, "OK RAIL CELL=4") && near(W.mm(AX_RAIL) - p0, 4 * CELL, 0.15), "RAIL 0 = 끊긴 이동을 칸 자리까지 마저", r + " " + num(W.mm(AX_RAIL) - p0));

  // Z가 움직이던 중 문 열림 → Z 원점 버림
  id = sendAsync("ZSET 1");
  run(400);
  W.door = true;
  run(20);
  W.door = false;
  run(20);
  r = send("RESUME");
  check(has(r, "NOTHOMED=z"), "달리던 Z는 원점을 다시 (스텝을 잃었을 수 있음)", r);
  r = send("ZSET 1");
  check(starts(r, "ERR NOTHOMED z"), "ZSET 거절", r);
  r = send("HOME z", 20000);
  check(starts(r, "OK HOME"), "HOME z", r);

  // STOP은 줄여서 멈춤 → 위치 유지
  send("ZSET 10", 6000);
  id = sendAsync("ZSET 1");
  run(500);
  from = W.out.size();
  r = send("STOP");
  check(starts(r, "OK STOP") && starts(answer(id, 10, from - 0), "ERR STOP"), "STOP → 작업 ERR STOP", r);
  run(500);
  check(!M->ax[AX_Z].moving && near(M->posU(AX_Z), W.mm(AX_Z), 0.01), "멈춘 뒤 센 위치 = 실제 위치", num(M->posU(AX_Z)) + " / " + num(W.mm(AX_Z)));
  check(W.mm(AX_Z) > 2 && W.mm(AX_Z) < 34, "중간에 멈춤", num(W.mm(AX_Z)));
  r = send("ZSET 1");
  check(starts(r, "ERR STOPPED STOP"), "STOP 뒤 거절", r);
  send("RESUME");
  r = send("ZSET 1", 6000);
  check(starts(r, "OK ZSET") && near(W.mm(AX_Z), 1.0, 0.03), "RESUME 뒤 HOME 없이 ZSET", r);

  // 예상 밖 스위치 (스텝을 잃어 실제가 3 mm 낮음)
  send("ZSET 2", 6000);
  W.phys[AX_Z] -= 3.0 * SPU_Z;
  from = W.out.size();
  r = send("ZSET 1", 6000);
  check(starts(r, "ERR LIMIT z") && seen("EV LIMIT z", from), "원점 스위치가 예상 밖에서 눌림 → 그 축 정지", r);
  check(W.mm(AX_Z) > -0.3, "스위치를 지나 더 내려가지 않음", num(W.mm(AX_Z)));
  r = send("STATUS");
  check(has(r, "HOMED=XCR"), "Z 원점 지워짐", r);
  W.errors.clear();

  // 문이 없는 기계 (케이스 전)
  freshWorld();
  W.door = true;
  boot();
  check(seen("STOPPED=DOOR", 0), "문이 열린 채 켜짐");
  calibrate();
  r = send("HOME x");
  check(starts(r, "ERR STOPPED DOOR"), "문이 열려 있으면 거절", r);
  r = send("SET door_ignore 1");
  check(starts(r, "OK SET"), "SET door_ignore 1", r);
  r = send("HOME x", 20000);
  check(starts(r, "OK HOME") && has(r, "!DOOR_IGNORE"), "리드를 안 보는 동안 OK 줄에 표시", r);
}

static void t_config() {
  printf("7. 설정 저장\n");
  freshWorld();
  calibrate();
  send("SET x_touch_5 9.25");
  send("SET door_ignore 1");
  std::string r = send("SAVE");
  check(starts(r, "OK SAVE 11"), "SAVE (기본값과 다른 11개)", r);
  boot();
  r = send("GET x_touch_5");
  check(has(r, "= 9.25"), "껐다 켜도 남음", r);
  r = send("GET door_ignore");
  check(has(r, "= 0"), "door_ignore는 안 남음", r);
  r = send("GET dir_x");
  check(has(r, "= 1"), "방향도 남음", r);
  int id = sendAsync("JOG rot 90");
  r = send("SET rot_v 100");
  check(starts(r, "ERR BUSY"), "움직이는 중 SET 거절", r);
  answer(id, 3000);
  send("DEFAULTS");
  send("SAVE");
  boot();
  r = send("GET x_touch_5");
  check(has(r, "빈칸"), "DEFAULTS → SAVE로 지움", r);
}

static void t_jog() {
  printf("8. 손 이동 · 덜 조립된 기계\n");
  freshWorld();
  calibrate();
  std::string r = send("GO x 5");
  check(starts(r, "ERR NOTHOMED x"), "원점 전 GO 거절", r);
  r = send("JOG x 10");
  check(starts(r, "ERR RANGE"), "원점 전 JOG는 5 mm까지", r);
  r = send("JOG x -2", 5000);
  check(starts(r, "OK JOG") && near(W.mm(AX_X), 7.0, 0.03), "원점 전 JOG x -2", r);
  r = send("JOG z 2");
  check(starts(r, "ERR LOCK X"), "X 원점 전에는 Z 손 이동 거절", r);
  W.checkLocks = false;
  send("SET lock_ignore 1");
  r = send("JOG z 2", 5000);
  check(starts(r, "OK JOG") && has(r, "!LOCK_IGNORE") && near(W.mm(AX_Z), 22.0, 0.03), "lock_ignore면 통과 + 표시", r);
  r = send("HOME rail", 60000);
  check(starts(r, "OK HOME"), "갠트리 없이 레일만 HOME (lock_ignore)", r);
  send("SET lock_ignore 0");
  W.checkLocks = true;
  r = send("HOME", 60000);
  check(starts(r, "OK HOME"), "HOME", r);
  send("ZSET 2", 6000);
  r = send("GO x 12.6");
  check(starts(r, "ERR RANGE x"), "GO 범위 밖 거절", r);
  r = send("GO x 7.8", 5000);
  check(starts(r, "OK GO") && near(W.mm(AX_X), 7.8, 0.01), "GO x 7.8 (닿는 위치 재기)", r);
  r = send("JOG x 0.2", 5000);
  check(starts(r, "OK JOG x=8.000"), "JOG x 0.2 → 답에 위치", r);
  r = send("ZSET 5");
  check(starts(r, "ERR LOCK X"), "X가 나와 있으면 ZSET 거절", r);
  r = send("RAIL 1 0");
  check(starts(r, "ERR LOCK X"), "X가 나와 있으면 RAIL 거절", r);
  send("GO x 1", 5000);
  r = send("GO cl 0", 5000);
  check(starts(r, "OK GO") && near(W.mm(AX_CL), 0.0, 0.01), "GO cl 0", r);
  r = send("RAIL 1 0");
  check(starts(r, "ERR LOCK CLAMP"), "클램프가 닫혀 있으면 RAIL 거절", r);
  send("GO cl 6.2", 5000);
  r = send("POS");
  check(starts(r, "OK POS x=1.000 z=11.00") && has(r, "cl=6.200"), "POS", r);
  r = send("FREE");
  check(starts(r, "OK FREE") && !W.en[0] && !W.en[1], "FREE → 모터 풀림", r);
  r = send("ZSET 2");
  check(starts(r, "ERR NOTHOMED"), "FREE 뒤에는 HOME부터", r);
  // 책상 시험 jog_free: 원점 전 순환 · 정렬을 한 번에 10바퀴까지
  W.checkLocks = false;
  send("SET lock_ignore 1");
  r = send("JOG rail 120");
  check(starts(r, "ERR RANGE rail"), "원점 전 순환 JOG는 60 mm까지", r);
  double r0 = W.mm(AX_RAIL), q0 = W.mm(AX_ROT);
  r = send("SET jog_free 1");
  check(starts(r, "OK SET jog_free") && has(r, "!JOG_FREE"), "jog_free 켜면 OK 줄에 표시", r);
  r = send("JOG rail -1200 145", 20000);
  check(starts(r, "OK JOG") && near(W.mm(AX_RAIL), r0 - 1200, 0.1), "jog_free면 순환 10바퀴 (145 mm/s)", r);
  r = send("JOG rail 1300");
  check(starts(r, "ERR RANGE rail"), "jog_free도 한 번에 10바퀴까지", r);
  r = send("JOG rot 3600", 30000);
  check(starts(r, "OK JOG") && near(W.mm(AX_ROT), q0 + 3600, 0.5), "jog_free면 정렬 10바퀴", r);
  r = send("STATUS");
  check(has(r, "JOG_FREE"), "STATUS WARN에 JOG_FREE", r);
  send("SET jog_free 0");
  r = send("JOG rail 120");
  check(starts(r, "ERR RANGE rail"), "jog_free 끄면 다시 60 mm까지", r);
  send("SET lock_ignore 0");
  W.checkLocks = true;
  // UART로 온 명령
  size_t from = W.out.size();
  raw("#77 PING", P_UART);
  check(W.out.size() >= from + 2 && W.out[from].port == P_USB && starts(W.out[from].s, "> ") && W.out[from + 1].port == P_BOTH,
        "UART 명령은 USB에 비추고 답은 양쪽으로");
  noErrors("오류 없음");
}

// docs/protocol3.md 1절 「방향과 원점」을 그대로 따라 함 (방향은 0부터 넣어 보고 틀리면 1)
static void t_first() {
  printf("10. 처음 한 번 — 방향과 원점 (문서 순서 그대로)\n");
  freshWorld();
  W.door = true;  // 문이 아직 없는 기계
  boot();
  std::string r = send("SET door_ignore 1");
  struct Step { const char* ax; const char* jog; int i; double d; const char* home; };
  const Step steps[] = {{"x", "JOG x 1", AX_X, 1, "HOME x"}, {"cl", "JOG cl 1", AX_CL, 1, "HOME cl"},
                        {"z", "JOG z 1", AX_Z, 1, "HOME z"}, {"rail", "JOG rail 20", AX_RAIL, 20, "HOME rail"},
                        {"rot", "JOG rot 90", AX_ROT, 90, ""}};
  bool all = true;
  for (const Step& st : steps) {
    if (!strcmp(st.ax, "rail")) {
      r = send("ZSET 10", 8000);
      all &= starts(r, "OK ZSET");
    }
    send(std::string("SET dir_") + st.ax + " 0");
    double p0 = W.mm(st.i);
    r = send(st.jog, 8000);
    bool okJog = starts(r, "OK JOG");
    double moved = W.mm(st.i) - p0;
    if (moved < 0) {  // 반대로 감 → 1
      send(std::string("SET dir_") + st.ax + " 1");
      p0 = W.mm(st.i);
      r = send(st.jog, 8000);
      okJog = starts(r, "OK JOG");
      moved = W.mm(st.i) - p0;
    }
    bool okHome = true;
    if (*st.home) {
      r = send(st.home, 60000);
      okHome = starts(r, "OK HOME");
    }
    if (!(okJog && near(moved, st.d, 0.05) && okHome)) {
      all = false;
      printf("     %s: %s (움직임 %.2f)\n", st.ax, r.c_str(), moved);
    }
  }
  check(all, "축마다 방향 확인 → HOME이 순서대로 됨");
  r = send("SAVE");
  check(starts(r, "OK SAVE"), "SAVE", r);
  r = send("STATUS");
  check(has(r, "HOMED=XZCR") && has(r, "WARN=DOOR_IGNORE"), "전부 원점 · 경고 표시", r);
  noErrors("부딪힘 없음");
}

// Pi 순서 관리자가 보낼 명령 순서를 흉내 (③-B 12 · 13절)
static void t_modes() {
  printf("9. 단발 · 연속 명령 순서\n");
  homed();
  send("ZSET 2", 6000);
  W.needZ = 11.0;
  // 단발: 버튼 = [k0에 정렬된 앰플이 있으면 BREAK] → RAIL 2 → k6 ALIGN
  int ok = 0;
  for (int press = 0; press < 6; press++) {
    if (press >= 1) {
      ampoule(80, 30 + press);
      std::string r = send("BREAK 2", 10000);
      ok += starts(r, "OK BREAK");
    }
    std::string r = send("RAIL 2 2");
    ok += starts(r, "OK RAIL");
    r = send("ALIGN -37.5");
    ok += starts(r, "OK ALIGN");
  }
  check(ok == 17, "단발 6번: BREAK 5 · RAIL 6 · ALIGN 6 모두 OK", std::to_string(ok));
  // 연속: RAIL 1 → (BREAK ∥ ALIGN) 둘 다 끝나면 다음
  uint32_t t0 = W.ms;
  ok = 0;
  for (int i = 0; i < 8; i++) {
    std::string r = send("RAIL 1 2");
    ok += starts(r, "OK RAIL");
    ampoule(80, 35);
    int b = sendAsync("BREAK 2"), a = sendAsync("ALIGN 180");
    ok += starts(answer(a, 5000), "OK ALIGN");
    ok += starts(answer(b, 10000), "OK BREAK");
  }
  check(ok == 24, "연속 8칸: RAIL · BREAK · ALIGN 모두 OK", std::to_string(ok));
  printf("     연속 한 개당 %.2f s (가정 속도 · 가짜 앰플)\n", (W.ms - t0) / 8000.0);
  // 크기가 섞임: 다음에 10 mL가 들어옴 → Z를 먼저 올림
  std::string r = send("RAIL 1 10");
  check(starts(r, "ERR LOCK Z"), "10 mL가 들어오는데 Z가 2 mL 높이 → 거절", r);
  W.needZ = 34.5;
  r = send("ZSET 10", 6000);
  r = send("RAIL 1 10");
  check(starts(r, "OK RAIL"), "ZSET 10 뒤 통과", r);
  ampoule(80, 12);
  r = send("BREAK 10", 10000);
  check(starts(r, "OK BREAK"), "10 mL BREAK", r);
  noErrors("부딪힘 없음");
}


// 빠른 모드 (12/8 박도울 "최대한 동시에 · 영점 빼기 · 일정한 속도로 쭉 · 모터 최대한") — 기계와 같은 값으로
static void fastMachine(double park) {
  homed();
  send("SET x_touch_1 11.4");
  send("SET x_touch_2 11.7");
  send("SET x_max 16");
  send("SET d_1 4.6");
  send("SET d_2 4.3");
  send("SET brk_pos 2");
  send("SET f_min 1.0");
  send("SET f_touch 0.8");
  send("SET cl_1 1.5");
  send("SET cl_2 2.3");
  send("SET cl_open 10.4");
  send("SET x_park " + num(park));
  W.clHi = 10.6;          // 12/6부터 스위치 너머 10.4까지 억지로 벌려 씀
  W.xRailMax = park + 0.5;  // x_park 7은 기계에서 눈으로 확인 전 (레일 · Z와 안 부딪히는지)
  W.needCl = 10.3;
  W.needZ = 0;
  send("GO x " + num(park), 5000);
  send("GO cl 6.2", 5000);
  send("ZSET 1", 8000);
  send("SERVO 1", 3000);
  W.lcPeriod = 89;  // 10 Hz 보드 (11 샘플/s)
  W.lcAvg = true;
  W.lcNoise = 0.15;
  W.hiX = 17.0;
  W.touch = 11.4;
  run(1500);
  W.errors.clear();
}
static void fastDone() {
  W.drag = false;
  W.lcAvg = false;
  W.lcNoise = 0.05;
  W.lcPeriod = 12.5;
  W.clHi = 7.4;
  W.xRailMax = 1.5;
  W.needCl = 5.5;
  W.hiX = 14.0;
  W.xStuck = false;
  W.amp = false;
}
// RAIL 1 → BREAK를 n번, 한 개당 시간 (s). 잡기가 끝난 시각 · 닿은 시각 · X가 멈췄다 간 횟수도 잼
struct Cyc { double per; int ok; double gapMin, gapMax, vTouch; int xStops; std::string last; };
static Cyc cycles(int n, const char* size, double breakN = 3.5) {
  Cyc c{0, 0, 1e9, -1e9, 0, 0, ""};
  uint32_t t0 = W.ms;
  for (int k = 0; k < n; k++) {
    std::string r = send(std::string("RAIL 1 ") + size, 8000);
    if (!starts(r, "OK RAIL")) { c.last = r; break; }
    ampoule(3.0, breakN);
    int id = sendAsync(std::string("BREAK ") + size);
    size_t from = W.out.size();
    long tGrip = -1, tTouch = -1;
    double xTouch = 0;
    bool xRan = false, wasMoving = false;
    for (int t = 0; t < 15000; t++) {
      run(1);
      bool xm = M->ax[AX_X].moving;
      if (tGrip < 0 && !M->ax[AX_CL].moving && W.mm(AX_CL) < 5) tGrip = W.ms;
      if (tTouch < 0 && W.mm(AX_X) >= W.touch) tTouch = W.ms, xTouch = W.mm(AX_X);
      if (tTouch >= 0 && (long)W.ms == tTouch + 20) c.vTouch = (W.mm(AX_X) - xTouch) / 0.02;  // 닿은 뒤 20 ms 동안의 속도
      if (xm) xRan = true;
      if (xRan && wasMoving && !xm && W.mm(AX_X) < 15.9 && tTouch < 0) c.xStops++;
      wasMoving = xm;
      bool got = false;
      for (size_t i = from; i < W.out.size(); i++)
        if (starts(W.out[i].s, "#" + std::to_string(id) + " ")) got = true;
      if (got) break;
    }
    r = answer(id, 10, from);
    c.last = r;
    if (starts(r, "OK BREAK") && W.broken) c.ok++;
    if (tGrip >= 0 && tTouch >= 0) {
      double g = (tTouch - tGrip) / 1000.0;
      c.gapMin = std::min(c.gapMin, g);
      c.gapMax = std::max(c.gapMax, g);
    }
  }
  c.per = (W.ms - t0) / 1000.0 / n;
  return c;
}
static void t_fast() {
  printf("12. 빠른 모드 (fast 1)\n");
  fastMachine(7.0);
  std::string r;
  r = send("STATUS");
  check(!has(r, "FAST"), "켜면 빠른 모드는 꺼져 있음", r);
  // 보통 모드 4개 (비교용)
  Cyc n = cycles(4, "1");
  check(n.ok == 4, "보통 모드 4개 다 OK · 깨짐", n.last);
  check(near(W.mm(AX_CL), 6.2, 0.03), "보통 모드는 쉬는 자리에서 끝남", num(W.mm(AX_CL)));
  r = send("SET fast 1");
  check(starts(r, "OK SET fast = 1") && has(r, "저장 안 됨") && has(r, "!FAST"), "SET fast 1 — 저장 안 됨, OK 줄에 !FAST", r);
  check(has(send("STATUS"), "WARN=FAST"), "STATUS WARN에 FAST");
  // 빠른 모드 4개
  W.minClRail = 99;
  Cyc f = cycles(4, "1");
  check(f.ok == 4 && has(f.last, "OK BREAK POS") && has(f.last, "!FAST"), "빠른 모드 4개 다 OK BREAK POS · 깨짐", f.last);
  check(f.gapMin >= 0.0 && f.gapMax < 0.15, "X는 클램프가 다 잡은 뒤 0.15초 안에 닿음 (잡기 전에 안 닿음)", num(f.gapMin) + " ~ " + num(f.gapMax) + " s");
  check(f.xStops == 0, "X가 후퇴 자리에서 끝까지 멈추지 않고 한 번에 감", std::to_string(f.xStops));
  check(near(f.vTouch, 10.0, 0.3), "닿을 때 속도 = x_fast_v 10 mm/s (다가갈 때와 같은 속도로 쭉)", num(f.vTouch));
  check(near(W.maxX, 16.0, 0.03), "끝 = x_touch_1 + d_1 = 16.0까지 밂", num(W.maxX));
  check(W.minClRail > 10.35 && near(W.mm(AX_CL), 10.4, 0.03), "클램프는 깬 뒤 바로 10.4로 벌리고 RAIL 뒤에도 안 닫음", "레일 도는 동안 최소 " + num(W.minClRail) + " · 끝 " + num(W.mm(AX_CL)));
  check(near(W.mm(AX_X), 7.0, 0.03), "X는 후퇴 자리 7", num(W.mm(AX_X)));
  noErrors("빠른 모드 — 부딪힘 · 주파수 오류 없음");
  printf("     1 mL 한 개: 보통 %.2f s → 빠른 모드 %.2f s (x_park 7 · 클램프 10 mm/s · 닿기는 잡기 끝 %.2f~%.2f s 뒤)\n", n.per, f.per, f.gapMin, f.gapMax);
  check(f.per < 3.45, "빠른 모드 한 개 3.45 s 안 (계산 3.3 + 닿기 여유)", num(f.per));
  // 끝 값이 바뀌면 그대로 따라감 (저장값으로 매번 계산)
  send("SET d_1 4.0");
  ampoule(3.0, 1000);
  W.maxX = 0;
  send("RAIL 1 1", 8000);
  r = send("BREAK 1", 10000);
  check(starts(r, "OK BREAK POS") && near(W.maxX, 15.4, 0.03), "d_1 4.0이면 끝 15.4까지 (펌웨어는 그대로)", r + " maxX=" + num(W.maxX));
  send("SET d_1 4.6");
  // 클램프 · X를 올린 값 (탈조 시험 뒤에 쓸 것): 가속 300 · 잡기 끝 0.5 mm · 클램프 12.5 · X 물러남 16.7
  r = send("SET cl_v 13");
  check(starts(r, "ERR RANGE cl_v"), "클램프는 12.5 mm/s까지", r);
  send("SET cl_v 12.5");
  send("SET cl_a 300");
  send("SET cl_slow_mm 0.5");
  r = send("SET x_v 16.7");
  check(starts(r, "OK SET x_v"), "X 접근 · 후퇴 16.7까지", r);
  Cyc q = cycles(4, "1");
  check(q.ok == 4 && q.gapMin >= 0.0 && q.gapMax < 0.15 && q.xStops == 0, "올린 값으로도 4개 OK · 잡기 뒤에 닿음", q.last + " gap " + num(q.gapMin) + "~" + num(q.gapMax));
  noErrors("올린 값 — 주파수 상한 (X 13.3 kHz · 클램프 10 kHz) 안, 부딪힘 없음");
  printf("     올린 값 (클램프 12.5 mm/s · 가속 300 · 잡기 끝 0.5 mm · X 후퇴 16.7): 한 개 %.2f s\n", q.per);
  check(q.per < 2.85, "올린 값 한 개 2.85 s 안 (계산 2.70)", num(q.per));
  send("SET cl_v 10");
  send("SET cl_a 100");
  send("SET cl_slow_mm 1");
  send("SET x_v 10");
  // 크기가 바뀜: 2 mL가 들어옴 → ZSET · SERVO (클램프가 벌려진 채라 됨) → RAIL → BREAK
  r = send("ZSET 2", 8000);
  check(starts(r, "OK ZSET"), "빠른 모드: 클램프가 10.4에 있어도 ZSET", r);
  r = send("SERVO 2", 3000);
  check(starts(r, "OK SERVO"), "SERVO 2", r);
  W.touch = 11.7;
  Cyc s2 = cycles(1, "2");
  check(s2.ok == 1, "2 mL로 바뀌어도 OK", s2.last);
  W.touch = 11.4;
  send("ZSET 1", 8000);
  send("SERVO 1", 3000);
  // 잡기가 늦으면 X는 닿는 위치 0.5 mm 앞에서 기다림 (출발 시각을 일부러 당겨 봄)
  send("RAIL 1 1", 8000);
  ampoule(3.0, 3.5);
  int id = sendAsync("BREAK 1");
  run(2);
  M->bXGoMs = M->nowMs;
  double xBeforeGrip = 0;
  bool touchedEarly = false;
  for (int t = 0; t < 6000 && M->ax[AX_CL].moving; t++) {
    run(1);
    xBeforeGrip = std::max(xBeforeGrip, W.mm(AX_X));
    if (W.maxF > 0.01) touchedEarly = true;
  }
  r = answer(id, 10000);
  check(xBeforeGrip <= 11.4 - 0.5 + 0.02 && !touchedEarly, "잡기가 안 끝났으면 X는 10.9에서 기다림 (앰플에 안 닿음)", num(xBeforeGrip));
  check(starts(r, "OK BREAK POS") && W.broken, "잡기가 끝나면 이어서 끝까지", r);
  // 영점: X가 방금 섰으면 샘플이 모일 때까지 기다렸다 감
  send("GO x 5", 5000);
  send("GO x 7", 5000);
  send("RAIL 1 1", 8000);
  send("GO x 6.9", 5000);
  send("GO x 7", 5000);
  ampoule(3.0, 3.5);
  r = send("BREAK 1", 10000);
  check(starts(r, "OK BREAK POS") && W.broken, "X가 방금 섰어도 영점 샘플 8개를 모은 뒤 OK", r);
  // 로드셀이 죽으면 밀지 않음
  send("RAIL 1 1", 8000);
  W.lcDead = true;
  run(700);
  W.maxX = 0;
  r = send("BREAK 1", 5000);
  check(starts(r, "ERR LOADCELL") && W.maxX < 7.1, "로드셀 값이 안 오면 밀지 않음", r);
  W.lcDead = false;
  run(1500);
  // 힘 한계는 그대로 (빠르면 샘플 사이 0.9 mm라 늦게 걸림 — 무른 걸림으로 봄)
  send("SET f_max 40");
  ampoule(20, 1000);
  r = send("BREAK 1", 10000);
  check(starts(r, "ERR NOBREAK FMAX") && has(r, "HOME x"), "안 깨지면 힘 한계에서 멈춤 · 빠르게 끊어 X 원점을 버림 → HOME x", r);
  check(W.maxF < 40 + 1.5 * 0.9 * 20 + 1 && near(W.mm(AX_CL), 6.2, 0.03), "한계 + 샘플 1.5개 (10 Hz 평균이라 반 샘플 늦음, 0.9 mm × 20 N/mm) 안 · 오류 때 클램프는 쉬는 자리", num(W.maxF) + " CL=" + num(W.mm(AX_CL)));
  printf("     (빠른 모드 힘 한계 40 N, 무른 걸림 20 N/mm에서 실제 최고 %.0f N)\n", W.maxF);
  send("SET f_max 78");
  send("HOME x", 20000);
  send("GO x 7", 5000);
  // 끌림 표가 있으면 모터 안 돎 (XSTUCK) · 먼저 닿음 (EARLY)도 그대로
  W.drag = true;
  W.amp = false;
  r = send("DRAG 1 2", 90000);
  check(starts(r, "OK DRAG 1 N=2"), "끌림 표 (후퇴 자리 7부터)", r);
  ampoule(3.0, 3.5);
  W.xStuck = true;
  r = send("BREAK 1", 10000);
  check(starts(r, "ERR XSTUCK") && !W.broken, "빠른 모드에서도 X가 안 돌면 ERR XSTUCK", r);
  W.xStuck = false;
  W.phys[AX_X] = 7.0 * SPU_X;
  send("HOME x", 20000);
  send("GO x 7", 5000);
  ampoule(3.0, 3.5);
  W.dragScale = 1 + 0.08 * W.rnd();
  r = send("BREAK 1", 10000);
  check(starts(r, "OK BREAK POS") && W.broken, "끌림 표가 있어도 빠른 모드 OK (끌림이 조금 달라도)", r);
  W.dragScale = 1;
  ampoule(80, 1000);
  W.touch = 9.5;
  r = send("BREAK 1", 10000);
  check(starts(r, "ERR TOUCH EARLY") && W.maxF < 40, "닿는 위치가 틀리면 빠른 모드에서도 먼저 닿음으로 멈춤", r + " 실제 " + num(W.maxF));
  printf("     (닿는 위치가 1.9 mm 틀렸을 때 빠른 모드 실제 최고 힘 %.0f N — 보통 모드 빠른 접근과 같은 속도)\n", W.maxF);
  W.touch = 11.4;
  send("HOME x", 20000);
  send("GO x 7", 5000);
  noErrors("빠른 모드 오류 처리 — 부딪힘 없음");
  // 끄면 클램프가 쉬는 자리로, 다음 RAIL은 다시 닫음
  W.amp = false;
  send("RAIL 1 1", 8000);
  check(near(W.mm(AX_CL), 10.4, 0.03), "끄기 전: 클램프 10.4", num(W.mm(AX_CL)));
  r = send("SET fast 0");
  check(starts(r, "OK SET fast = 0") && has(r, "쉬는 자리"), "SET fast 0 → 클램프 쉬는 자리로", r);
  run(1500);
  check(near(W.mm(AX_CL), 6.2, 0.03) && !W.swOn[SW_CL], "클램프 6.2 · 스위치 안 눌림", num(W.mm(AX_CL)));
  r = send("RAIL 1 1", 8000);
  check(starts(r, "OK RAIL") && !has(r, "!FAST") && near(W.mm(AX_CL), 6.2, 0.03), "끈 뒤 RAIL은 다시 쉬는 자리로 닫음", r);
  // 저장 안 됨
  send("SET fast 1");
  send("SAVE");
  boot();
  check(has(send("GET fast"), "= 0"), "SAVE 뒤 다시 켜도 빠른 모드는 꺼짐");
  noErrors("부딪힘 없음");
  fastDone();
}

// 원점 어긋남: 원점을 잡고 있던 축을 다시 찾을 때 스위치가 눌린 자리 − 원래 자리 (빠르게 돌린 뒤 스텝을 놓쳤는지)
static void t_trim() {
  printf("14. RAIL 보정 mm (카메라로 본 어긋남, Q-104)\n");
  homed();
  W.needZ = 34.5;
  double p0 = W.mm(AX_RAIL);
  std::string r = send("RAIL 2 0 -3.2");
  check(starts(r, "OK RAIL CELL=2") && near(field(r, "TRIM"), -3.2, 0.03) && near(W.mm(AX_RAIL) - p0, 2 * CELL - 3.2, 0.1), "RAIL 2 0 -3.2 = 두 칸 − 3.2 mm", r + " " + num(W.mm(AX_RAIL) - p0));
  r = send("RAIL 0 0 1.5");
  check(starts(r, "OK RAIL CELL=2") && near(W.mm(AX_RAIL) - p0, 2 * CELL + 1.5, 0.1), "RAIL 0 0 1.5 = 같은 칸에서 앞으로 4.7", num(W.mm(AX_RAIL) - p0));
  r = send("RAIL 0 0 -2");
  check(starts(r, "OK") && near(W.mm(AX_RAIL) - p0, 2 * CELL - 2.0, 0.1), "보정을 줄이면 뒤로", num(W.mm(AX_RAIL) - p0));
  r = send("RAIL 0 0");
  check(starts(r, "OK") && near(W.mm(AX_RAIL) - p0, 2 * CELL - 2.0, 0.1), "RAIL 0 (보정 안 줌) = 지금 보정 그대로", num(W.mm(AX_RAIL) - p0));
  r = send("RAIL 1 0");
  check(starts(r, "OK RAIL CELL=3") && !has(r, "TRIM") && near(W.mm(AX_RAIL) - p0, 3 * CELL, 0.1), "보정 없이 RAIL 1 = 칸 자리로 돌아옴", r);
  r = send("RAIL 1 0 40");
  check(starts(r, "ERR ARG"), "한도 (±28) 밖은 거절", r);
  check(near(W.mm(AX_RAIL) - p0, 3 * CELL, 0.1), "거절하면 안 움직임", num(W.mm(AX_RAIL) - p0));
  // 보정을 준 채 여러 바퀴: 홀 감시가 칸 자리가 아니라 실제 위치로 비교하는지
  size_t from = W.out.size();
  for (int i = 0; i < 12; i++) r = send(i % 2 ? "RAIL 2 0 7.5" : "RAIL 2 0 -9");
  check(starts(r, "OK RAIL CELL=27") && near(W.mm(AX_RAIL) - p0, 27 * CELL + 7.5, 0.15), "보정을 섞어 24칸 — 밀림 없음", num(W.mm(AX_RAIL) - p0 - 27 * CELL));
  check(lastWith("STOP", from).empty() && !lastWith("EV HALL ERR", from).empty(), "보정 중에도 홀 감시는 정상 (멈춤 없음)", lastWith("EV HALL", from));
  send("SET cr_3 2");
  r = send("RAIL 1 0 0");
  check(near(W.mm(AX_RAIL) - p0, 28 * CELL, 0.1), "보정 0을 주면 요람별 보정 cr은 안 씀", num(W.mm(AX_RAIL) - p0 - 28 * CELL));
  send("SET cr_3 0");
  // 자석 요람이 홀 센서 위에 있을 때 (HOME 직후 = 칸 0, 한 바퀴마다) 앞뒤로 조금씩 — 오판으로 멈추면 안 된다
  homed();
  W.needZ = 34.5;
  p0 = W.mm(AX_RAIL);
  from = W.out.size();
  const char* wig[] = {"RAIL 0 0 3", "RAIL 0 0 -3", "RAIL 0 0 6.5", "RAIL 0 0 -6", "RAIL 0 0 -8", "RAIL 0 0 -6", "RAIL 0 0 12", "RAIL 0 0 -12", "RAIL 0 0 0.4"};
  bool allOk = true;
  for (const char* c : wig) allOk = allOk && starts(send(c), "OK RAIL");
  check(allOk && near(W.mm(AX_RAIL) - p0, 0.4, 0.1), "자석 위에서 앞뒤로 9번 — 제자리", num(W.mm(AX_RAIL) - p0));
  check(lastWith("STOP", from).empty(), "자석 위에서 앞뒤로 움직여도 홀 감시가 멈추지 않음", lastWith("EV HALL", from));
  r = send("RAIL 8 0 -2", 8000);
  check(starts(r, "OK RAIL CELL=8") && near(W.mm(AX_RAIL) - p0, LAP - 2.0, 0.15), "그 뒤 한 바퀴 − 2 mm (자석을 다시 지남)", r + " " + num(W.mm(AX_RAIL) - p0));
  for (const char* c : wig) allOk = allOk && starts(send(c), "OK RAIL");
  r = send("RAIL 8 0 0", 8000);
  check(allOk && starts(r, "OK RAIL CELL=16") && near(W.mm(AX_RAIL) - p0, 2 * LAP, 0.15), "한 바퀴 뒤 자석 위에서 또 앞뒤로 → 두 바퀴 자리", r + " " + num(W.mm(AX_RAIL) - p0 - 2 * LAP));
}

static void t_dry() {
  printf("15. BREAK DRY (시험 순환: 잡고 다가가기만, 밀지 않음)\n");
  homed();
  send("ZSET 2", 6000);
  ampoule(80, 35);
  size_t from = W.out.size();
  double minCl = 99, maxX = 0;
  int b = sendAsync("BREAK 2 DRY");
  for (int i = 0; i < 10000 && M->jBreak.st; i++) {
    run(1);
    if (W.mm(AX_CL) < minCl) minCl = W.mm(AX_CL);
    if (W.mm(AX_X) > maxX) maxX = W.mm(AX_X);
  }
  std::string r = answer(b, 100);
  check(starts(r, "OK BREAK DRY") && near(field(r, "X"), 7.0, 0.03), "BREAK 2 DRY → OK BREAK DRY X=7.00", r);
  check(near(maxX, 7.0, 0.03) && W.maxF < 0.01 && !W.broken, "X는 닿기 1 mm 전 (x_touch − x_pre)까지만 — 밀지 않음 · 안 깨짐",
        num(maxX) + " F=" + num(W.maxF));
  check(near(minCl, -2.6, 0.03), "클램프는 BREAK처럼 그 크기 자리 (cl_2)까지 닫힘", num(minCl));
  check(near(W.mm(AX_X), 1.0, 0.03) && near(W.mm(AX_CL), 6.2, 0.03), "끝나면 X 후퇴 · 클램프 쉬는 자리");
  check(!seen("EV BREAK", from) && !seen("EV NOBREAK", from), "EV BREAK 없음 (라이브 화면의 연 개수에 안 들어감)");

  W.lcDead = true;  // 로드셀 값이 안 와도
  run(700);
  r = send("BREAK 2 DRY", 10000);
  check(starts(r, "OK BREAK DRY"), "로드셀이 죽어 있어도 DRY는 됨 (로드셀을 안 씀)", r);
  r = send("BREAK 2", 5000);
  check(starts(r, "ERR LOADCELL"), "그 뒤 진짜 BREAK는 그대로 로드셀을 봄", r);
  W.lcDead = false;
  run(1200);

  W.maxX = 0;
  r = send("BREAK 2 DRYRUN");
  check(starts(r, "ERR ARG BREAK <1|2|5|10> [DRY]") && W.maxX < 1.1, "모르는 글자가 붙으면 거절 (진짜 BREAK로 가지 않음)", r);
  r = send("BREAK 2 DRY 3");
  check(starts(r, "ERR ARG"), "인자가 더 붙어도 거절", r);
  r = send("PROBE 2 DRY");
  check(starts(r, "ERR ARG PROBE"), "PROBE에는 DRY 없음", r);

  send("ZSET 5", 8000);
  r = send("BREAK 2 DRY");
  check(starts(r, "ERR LOCK Z"), "잠금은 BREAK와 같음 — Z가 그 크기 높이가 아니면 거절", r);
  send("ZSET 2", 8000);
  W.amp = false;
  r = send("BREAK 2 DRY", 10000);
  check(starts(r, "OK BREAK DRY"), "앰플이 없어도 같은 움직임", r);

  // 빠른 모드: 클램프는 지나가는 자리로 (다음 RAIL이 안 벌려도 됨), X는 보통 BREAK처럼 닿기 직전에 섬
  fastMachine(7.0);
  send("SET fast 1");
  run(3000);
  ampoule(3.0, 3.5);
  maxX = 0;
  b = sendAsync("BREAK 1 DRY");
  for (int i = 0; i < 10000 && M->jBreak.st; i++) {
    run(1);
    if (W.mm(AX_X) > maxX) maxX = W.mm(AX_X);
  }
  r = answer(b, 100);
  check(starts(r, "OK BREAK DRY") && near(maxX, 11.4 - 1.0, 0.03) && !W.broken, "빠른 모드에서도 닿기 직전까지만", r + " maxX=" + num(maxX));
  check(near(W.mm(AX_CL), 10.4, 0.03) && near(W.mm(AX_X), 7.0, 0.03), "빠른 모드: 클램프는 지나가는 자리 (10.4) · X 후퇴", num(W.mm(AX_CL)));
  r = send("RAIL 1 1", 8000);
  check(starts(r, "OK RAIL"), "그 뒤 RAIL 1 칸", r);
  r = send("BREAK 1 DRY", 10000);
  check(starts(r, "OK BREAK DRY"), "다음 칸도 DRY", r);
  send("SET fast 0");
  run(3000);
  check(near(W.mm(AX_CL), 6.2, 0.03), "빠른 모드를 끄면 클램프는 쉬는 자리로", num(W.mm(AX_CL)));
  noErrors("부딪힘 없음");
}

static void t_drift() {
  printf("13. HOME 답의 원점 어긋남 (DRIFT)\n");
  freshWorld();
  calibrate();
  std::string r = send("HOME", 60000);
  check(starts(r, "OK HOME") && !has(r, "DRIFT"), "처음 HOME엔 어긋남 없음 (원점을 몰랐으니)", r);
  r = send("HOME cl", 20000);
  check(starts(r, "OK HOME DRIFT_CL=") && fabs(field(r, "DRIFT_CL")) < 0.02, "스텝을 안 놓쳤으면 DRIFT_CL ≈ 0", r);
  W.phys[AX_CL] -= 0.5 * SPU_CL;  // 클램프가 열면서 0.5 mm만큼 스텝을 놓침 (센 것보다 덜 열림)
  r = send("HOME cl", 20000);
  check(near(field(r, "DRIFT_CL"), 0.5, 0.03), "0.5 mm 놓치면 DRIFT_CL=+0.50", r);
  r = send("HOME cl", 20000);
  check(fabs(field(r, "DRIFT_CL")) < 0.02, "다시 찾은 뒤엔 0으로 돌아옴", r);
  W.phys[AX_X] += 0.3 * SPU_X;
  send("ZSET 10", 8000);
  r = send("HOME", 60000);
  check(has(r, "DRIFT_X=") && has(r, "DRIFT_CL=") && has(r, "DRIFT_Z=") && near(field(r, "DRIFT_X"), -0.3, 0.03), "전체 HOME은 X · 클램프 · Z 모두 (X 0.3 mm 더 나가 있었으면 −0.30)", r);
  noErrors("부딪힘 없음");
}

static void t_hallnoise() {
  printf("15. 약한 자석 + 모터 잡음 (12/8 기계: 자석 +60, 문턱 35 · 20)\n");
  freshWorld();
  calibrate();
  W.hallAmp = 60;
  send("SET hall_on 35");
  send("SET hall_off 20");
  W.needZ = 34.5;
  W.spikeEvery = 23;  // 23 ms마다 2 ms 동안 +45 — 문턱을 넘는 짧은 튐
  W.spikeLen = 2;
  W.spikeAmp = 45;
  std::string r = send("HOME", 60000);
  double off = remainder(W.mm(AX_RAIL) - W.hallAt, LAP);
  check(starts(r, "OK HOME") && fabs(off) < 0.5, "짧은 튐이 있어도 HOME → 원점 = 자석 가운데", r + " 어긋남 " + num(off));
  size_t from = W.out.size();
  for (int i = 0; i < 16; i++) {
    r = send("RAIL 1");
    if (!starts(r, "OK")) break;
  }
  std::string ev = lastWith("EV HALL ERR", from);
  check(starts(r, "OK RAIL CELL=16") && lastWith("STOP", from).empty(), "두 바퀴 돌아도 홀 감시가 잘못 멈추지 않음", r);
  check(!ev.empty() && fabs(field(ev, "ERR")) < 0.5, "바퀴마다 EV HALL, 오차 작음", ev);
  W.spikeEvery = 300;  // 6 ms짜리 튐 (연속 확인을 지나감) — 원점 찾기는 1 mm보다 좁은 구간을 무시하고 계속
  W.spikeLen = 6;
  W.spikeAmp = 40;
  r = send("HOME rail", 60000);
  off = remainder(W.mm(AX_RAIL) - W.hallAt, LAP);
  check(starts(r, "OK HOME") && fabs(off) < 0.5, "6 ms 튐도 원점 찾기는 무시하고 자석을 찾음", r + " 어긋남 " + num(off));
  W.spikeEvery = 0;
  W.hallAmp = 420;
  noErrors("부딪힘 없음");
}

// 12/8 기계: 펌웨어는 한 바퀴 448로 알았는데 벨트는 444 → 원점 뒤 첫 바퀴에 자석이 4 mm 일찍 와 ERR HALL (HALLERR +4.6 · +3.3).
// 같은 어긋남을 가짜 기계로 만들어 부호 · 크기가 기계와 같은지, 허용 오차 안의 차이는 바퀴마다 고치며 계속 도는지 본다
static void t_beltlap() {
  printf("16. 벨트 한 바퀴가 펌웨어와 다를 때 (12/8 기계 4 mm)\n");
  freshWorld();
  calibrate();
  W.needZ = 34.5;
  W.beltLap = LAP - 4.0;
  std::string r = send("HOME", 60000);
  check(starts(r, "OK HOME"), "HOME", r);
  size_t from = W.out.size();
  r = send("RAIL 8", 30000);
  std::string ev = lastWith("EV HALL ERR", from);
  check(starts(r, "ERR HALL") && has(ev, "STOP") && near(field(ev, "ERR"), 4.0, 0.4), "벨트가 4 mm 짧으면 첫 바퀴에 +4 (기계와 같은 부호)로 멈춤", r + " / " + ev);
  send("RESUME");
  W.beltLap = LAP - 1.5;
  r = send("HOME rail", 60000);
  from = W.out.size();
  for (int i = 0; i < 3 && starts(r, "OK"); i++) r = send("RAIL 8", 30000);
  ev = lastWith("EV HALL ERR", from);
  check(starts(r, "OK RAIL CELL=24") && lastWith("STOP", from).empty() && near(field(ev, "ERR"), 1.5, 0.4),
        "1.5 mm 차이는 허용 오차(2.5) 안 — 바퀴마다 고치며 세 바퀴", r + " / " + ev);
  W.beltLap = 0;
  noErrors("부딪힘 없음");
}

// 12/8 박도울 "자석쯤 올 때 감속": RAIL 끝의 rail_slow_mm는 rail_slow_v 아래로, 그 앞에서 미리 줄여 둠
static void t_railslow() {
  printf("17. RAIL 끝 느린 구간 (k6 자석에 붙을 때 앰플이 빠짐)\n");
  homed();
  W.needZ = 34.5;
  send("SET rail_v 40");
  send("SET rail_a 80");
  send("SET rail_slow_mm 15");
  send("SET rail_slow_v 10");
  auto go = [](const char* cmd, double dist, double& vSlow, double& vMax, double& sec) {
    double p0 = W.mm(AX_RAIL);
    size_t from = W.out.size();
    uint32_t t0 = W.ms;
    vSlow = vMax = 0;
    raw(cmd);
    for (int i = 0; i < 30000 && lastWith("OK RAIL", from).empty(); i++) {
      run(1);
      double v = M->ax[AX_RAIL].hz / SPU_RAIL, rem = p0 + dist - W.mm(AX_RAIL);
      vMax = std::max(vMax, v);
      if (rem <= 15.0) vSlow = std::max(vSlow, v);
    }
    sec = (W.ms - t0) / 1000.0;
    return lastWith("OK RAIL", from);
  };
  double vs, vm, sec, p0 = W.mm(AX_RAIL);
  std::string r = go("RAIL 2", 2 * CELL, vs, vm, sec);
  check(starts(r, "OK RAIL CELL=2") && near(W.mm(AX_RAIL) - p0, 2 * CELL, 0.1), "두 칸 끝까지 감", r);
  check(vs <= 10.3 && vm > 35.0, "마지막 15 mm는 10 mm/s 아래, 그 앞은 40 근처", "끝 " + num(vs) + " · 최고 " + num(vm));
  printf("     두 칸 %.2f s (끝 15 mm 느리게)\n", sec);
  check(sec < 6.0, "두 칸이 6초 안 (전부 15 mm/s면 7.7초)", num(sec));
  r = go("RAIL 0 0 3", 3.0, vs, vm, sec);
  check(starts(r, "OK RAIL") && vm <= 10.3, "짧은 보정 이동은 전부 느린 속도", "최고 " + num(vm));
  send("SET rail_slow_mm 0");
  r = go("RAIL 2", 2 * CELL - 3.0, vs, vm, sec);
  check(starts(r, "OK RAIL CELL=4") && vs > 15.0, "0 = 끔 (끝에서도 빠름)", "끝 " + num(vs));
  send("SET rail_v 145");
  send("SET rail_a 1000");
  send("SET rail_slow_v 10");
  noErrors("부딪힘 없음");
}

int main(int argc, char** argv) {
  verbose = argc > 1 && !strcmp(argv[1], "-v");
  t_boot();
  t_home();
  t_rail();
  t_locks();
  t_pass();
  t_break();
  t_drag();
  t_door();
  t_config();
  t_jog();
  t_modes();
  t_first();
  t_review();
  t_fast();
  t_drift();
  t_trim();
  t_dry();
  t_hallnoise();
  t_beltlap();
  t_railslow();
  printf(failures ? "\n%d / %d 실패\n" : "\n모두 통과 (%d / %d)\n", failures ? failures : checks, checks);
  return failures ? 1 : 0;
}
