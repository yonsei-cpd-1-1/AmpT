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
  bool magnet = true;
  double hallBias = 0;     // 잡음 한 번 (ADC)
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
  // 충돌 검사
  bool checkLocks = true;
  double needZ = 0;  // 레일이 돌 때 필요한 Z 높이 (지나가는 앰플)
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
    double d = remainder(W.mm(AX_RAIL) - W.hallAt, 448.0);
    v += 420.0 * exp(-d * d / 18.0);
  }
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
    if (hz > MAX_STEP_HZ + 1) W.err(std::string(AXI[i].name) + " 스텝 주파수 > 8 kHz");
    W.frac[i] += hz * 0.001;
    int n = (int)floor(W.frac[i]);
    W.frac[i] -= n;
    int rem = abs(a.tgt - a.pos);
    if (n > rem) n = rem;
    if (!n) continue;
    if (!W.en[AXI[i].en]) W.err(std::string(AXI[i].name) + " EN이 꺼진 채 스텝");
    a.pos += a.sgn * n;
    W.phys[i] += n * ((W.dirLevel[i] != W.dirInv[i]) ? 1 : -1);
    stepped[i] = true;
    if (!W.firstStep[i]) W.firstStep[i] = W.ms;
    W.lastStep[i] = W.ms;
  }
  // 기계 끝 (넘어가면 부딪힘)
  static const double LO[3] = {-1.0, -1.0, -4.2}, HI[3] = {14.0, 37.0, 7.4};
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
      if (W.mm(AX_X) > 1.5) W.err("레일이 도는데 X가 나와 있음");
      if (W.mm(AX_CL) < 5.5) W.err("레일이 도는데 클램프가 닫혀 있음");
      if (stepped[AX_ROT]) W.err("레일이 도는데 회전도 돎");
      if (W.mm(AX_Z) < W.needZ - 0.3) W.err("레일이 도는데 Z가 지나가는 앰플보다 낮음");
    }
    if (stepped[AX_Z] && W.mm(AX_X) > 1.5) W.err("Z가 움직이는데 X가 나와 있음");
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
  if (W.ms >= W.lcNext) {
    W.lcNext += W.lcPeriod;
    if (!W.lcDead && W.mm(AX_X) < W.dieAtX) {
      W.lcRaw = lround(W.lcZero + (f + 0.05 * W.rnd()) * W.cpn);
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
  check(near(W.mm(AX_CL), 6.2, 0.03), "클램프 = 열림 6.2", num(W.mm(AX_CL)));
  double d = remainder(W.mm(AX_RAIL) - W.hallAt, 448.0);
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
  check(starts(r, "OK RAIL CELL=8") && near(W.mm(AX_RAIL) - p0, 448.0, 0.15), "8칸 = 448 mm", num(W.mm(AX_RAIL) - p0));
  std::string ev = lastWith("EV HALL ERR", from);
  check(!ev.empty() && fabs(field(ev, "ERR")) < 0.3, "한 바퀴마다 EV HALL (오차 작음)", ev);
  t0 = W.ms;
  for (int i = 0; i < 4; i++) r = send("RAIL 2");
  printf("     2칸 %.2f s\n", (W.ms - t0) / 4000.0);
  for (int i = 0; i < 2; i++) r = send("RAIL 4");
  check(starts(r, "OK RAIL CELL=24") && near(W.mm(AX_RAIL) - p0, 1344.0, 0.15), "24칸 뒤에도 칸 자리 (밀림 없음)", num(W.mm(AX_RAIL) - p0));
  noErrors("오류 없음");

  // 0.6 mm 밀림 → 고침
  W.phys[AX_RAIL] += 0.6 * SPU_RAIL;
  from = W.out.size();
  for (int i = 0; i < 8; i++) r = send("RAIL 1");
  ev = lastWith("EV HALL ERR", from);
  check(near(field(ev, "ERR"), 0.6, 0.2) && !has(ev, "STOP"), "0.6 mm 밀림 → EV HALL ERR ≈ 0.6, 계속", ev);
  check(near(W.mm(AX_RAIL) - p0, 448.0 * 4, 0.2), "고친 뒤 실제 자리가 칸에 맞음", num(W.mm(AX_RAIL) - p0 - 448.0 * 4));

  // 2 mm 밀림 → 정지
  W.phys[AX_RAIL] += 2.0 * SPU_RAIL;
  from = W.out.size();
  for (int i = 0; i < 8; i++) {
    r = send("RAIL 1");
    if (!starts(r, "OK")) break;
  }
  ev = lastWith("EV HALL ERR", from);
  check(starts(r, "ERR HALL") && has(ev, "STOP") && near(field(ev, "ERR"), 2.0, 0.3), "2 mm 밀림 → 전부 정지", r + " / " + ev);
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
  send("JOG rail 51.3", 8000);  // 자석 가운데 4.7 mm 앞 (홀 ≈ 기준 + 123: 들어감 150 · 나감 100 사이)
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
    check(starts(r, "OK RAIL CELL=2 CRADLE=5") && near(W.mm(AX_RAIL) - p0, 112.0 - 0.4, 0.06), "요람 5가 k0에 올 때 0.4 mm 덜 감", r + " " + num(W.mm(AX_RAIL) - p0));
    r = send("RAIL 1 0", 8000);
    check(starts(r, "OK RAIL CELL=3 CRADLE=6") && near(W.mm(AX_RAIL) - p0, 168.0 + 0.3, 0.06), "요람 6은 0.3 mm 더 감", r + " " + num(W.mm(AX_RAIL) - p0));
    r = send("RAIL 1 0", 8000);
    check(starts(r, "OK RAIL CELL=4 CRADLE=7") && near(W.mm(AX_RAIL) - p0, 224.0, 0.06), "보정 없는 요람은 칸 자리 그대로", r + " " + num(W.mm(AX_RAIL) - p0));
    from = W.out.size();
    r = send("RAIL 6 0", 8000);  // 10칸 = 요람 5가 다시 k0 (자석도 한 번 지나감)
    std::string ev = lastWith("EV HALL", from);
    check(starts(r, "OK RAIL CELL=10 CRADLE=5") && near(W.mm(AX_RAIL) - p0, 560.0 - 0.4, 0.08) && !ev.empty() && fabs(field(ev, "ERR")) < 0.3 && !has(ev, "STOP"),
          "한 바퀴 뒤에도 같은 자리 · 홀 오차는 그대로 작음", r + " / " + ev);
    send("SET cr_5 0.9");
    r = send("RAIL 0 0", 8000);
    check(near(W.mm(AX_RAIL) - p0, 560.0 - 0.9, 0.08), "값을 고치고 RAIL 0 → 그 자리에서 바로 다시 맞춤", num(W.mm(AX_RAIL) - p0));
    send("SET cr_k 6");  // 회전 자리 k6 기준: 10칸이면 k6에는 요람 7
    send("SET cr_7 -0.5");
    r = send("RAIL 0 0", 8000);
    check(starts(r, "OK RAIL CELL=10 CRADLE=7") && near(W.mm(AX_RAIL) - p0, 560.0 + 0.5, 0.08), "cr_k 6 = 회전 자리에 온 요람으로 맞춤", r + " " + num(W.mm(AX_RAIL) - p0));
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
  check(starts(r, "OK RAIL CELL=4") && near(W.mm(AX_RAIL) - p0, 224.0, 0.15), "RAIL 0 = 끊긴 이동을 칸 자리까지 마저", r + " " + num(W.mm(AX_RAIL) - p0));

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

int main(int argc, char** argv) {
  verbose = argc > 1 && !strcmp(argv[1], "-v");
  t_boot();
  t_home();
  t_rail();
  t_locks();
  t_break();
  t_door();
  t_config();
  t_jog();
  t_modes();
  t_first();
  t_review();
  printf(failures ? "\n%d / %d 실패\n" : "\n모두 통과 (%d / %d)\n", failures ? failures : checks, checks);
  return failures ? 1 : 0;
}
