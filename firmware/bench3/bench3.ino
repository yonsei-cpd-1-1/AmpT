// AmpT 3차 (v3.9c) 벤치 시험 펌웨어 — Pico 2, 3차 핀
// 배선 체크리스트(wiring3)의 점검 · A 벤치 · 홀 센서 항목용. 본 펌웨어가 아니다 (원점 · 인터록 · 파단 없음).
// 핀 기준: 윤정호 가이드3 전기 ③ (12/1) E-6 · ③-B 6쪽, 전기 서브가이드 (12/2). 둘이 다르면 ③.
//   KW11 원점 ×3: C → GND, NC → Pico, 내부 풀업 → 평소 LOW · 눌림(또는 선 빠짐) HIGH
//   (서브가이드 S-6의 "내부 풀다운"은 이 결선으로는 눌림을 못 읽음 + RP2350 내부 풀다운 결함)
//   앞문 리드: GND ↔ GP20, 내부 풀업 → 닫힘 LOW · 열림(또는 선 빠짐) HIGH
// 굽기: tools/pico.sh flash bench3 (윈도우 .\tools\pico flash bench3) → tools/pico.sh term
// 명령은 USB와 UART(GP0 TX · GP1 RX, 115200) 둘 다에서 받는다. HELP로 목록.
//
// 구조 (③-B 8쪽): 코어 1 = 40 kHz 스텝 발생기 (누적기, 펄스 폭 25 µs), 코어 0 = 1 ms마다 속도 계획 · 입력 · 명령.
// HX711 라이브러리는 읽는 동안 인터럽트를 끄지만 코어 0만 멈추므로 스텝 펄스는 흔들리지 않는다.

#include <Arduino.h>
#include <HX711.h>
#include <Servo.h>
#include <stdarg.h>
#include "hardware/gpio.h"

// ───────────── 핀 (③ E-6 · ③-B 6쪽) ─────────────
const uint8_t PIN_UART_TX = 0;   // → Pi 10번 (RXD)
const uint8_t PIN_UART_RX = 1;   // ← Pi 8번 (TXD)
const uint8_t PIN_EN_A = 12;     // X · Z · 클램프 · 회전 EN, LOW = 켬, 10 kΩ → 3V3
const uint8_t PIN_EN_B = 13;     // 순환 EN
const uint8_t PIN_SERVO = 14;    // MG90S 주황
const uint8_t PIN_HX_DT = 15;
const uint8_t PIN_HX_SCK = 16;
const uint8_t PIN_HALL = 26;     // ADC0, 49E OUT

// ───────────── 축 (③-B 2쪽 표, DIP는 ③-A 5 · 7쪽) ─────────────
// 방향(invert)은 T2에서 본 뒤 여기서 고친다. 바꾸면 본 펌웨어에도 같은 값.
struct Axis {
  const char* name;      // 명령 이름
  const char* label;     // 보여 줄 이름
  uint8_t stp, dir;
  uint8_t en;            // 0 = EN A, 1 = EN B
  int8_t home;           // IN[] 번호, -1 = 원점 스위치 없음
  uint32_t spr;          // 한 바퀴 스텝 (마이크로스텝 포함)
  float perUnit;         // 스텝/mm (회전은 스텝/°)
  const char* unit;      // "mm" · "deg"
  float goalHz;          // ③-B 목표 속도의 스텝 주파수 = 이 시험의 최대
  float accRev;          // 가속 rev/s²
  bool invert;
  // ── 실행 중 ──
  volatile int32_t pos, tgt;   // pos는 코어 1만 씀
  volatile uint32_t inc;       // 0 = 멈춤
  volatile int8_t sgn;
  uint32_t phase;              // 코어 1만
  float hz, cruiseHz;
  bool moving;
};

Axis AX[5] = {
  //  이름    보여 줄 이름   STEP DIR EN 원점  스텝/바퀴  스텝/단위  단위   목표Hz  가속   뒤집기
  {"x",    "X 푸셔 #3",    2,  3,  0,  0,   1600,  200.0f,   "mm",  8000, 20.0f, false},  // 1/8, T8 리드 8
  {"z",    "Z #0",         4,  5,  0,  1,   800,   533.333f, "mm",  8000, 20.0f, false},  // 1/4, TMR8 리드 1.5
  {"cl",   "클램프 #1",    6,  7,  0,  2,   800,   800.0f,   "mm",  8000, 20.0f, false},  // 1/4, M6 피치 1 (조 하나)
  {"rail", "순환 레일 #2", 8,  9,  1,  -1,  3200,  26.6667f, "mm",  3900, 8.33f, false},  // 1/16, GT2 60T (0.145 m/s · 1 m/s²)
  {"rot",  "회전 #5",      10, 11, 0,  -1,  1600,  4.44444f, "deg", 8000, 20.0f, false},  // 1/8, 직결
};
const int NAX = 5;
const float MAX_REV_PER_CMD = 10.0f;  // 벤치: 한 명령에 10바퀴까지
const float VMIN_HZ = 100.0f;
const float DEFAULT_RPM = 60.0f;
const uint32_t TICK_US = 25;           // 40 kHz
const int32_t T2_STEPS = 3200;         // ③ E3 T2: 정 · 역 3,200 스텝 × 5회

// ───────────── 입력 (KW11 ×3 · 리드) ─────────────
struct Input {
  const char* name;
  uint8_t pin;
  bool reed;             // true = 리드 (LOW 닫힘 · HIGH 열림), false = KW11 (LOW 뗌 · HIGH 눌림)
  uint8_t raw, stable, cnt;
  uint32_t count;        // KW11은 눌림 횟수, 리드는 닫힘 횟수
};
Input IN[4] = {
  {"X원점",      17, false},
  {"Z원점",      18, false},
  {"클램프원점", 19, false},
  {"앞문리드",   20, true},
};
const int NIN = 4;
const int REED = 3;

// ───────────── 핀 깜박용 표 ─────────────
struct PinInfo { uint8_t gp, phys; const char* what; bool input; };
const PinInfo PINS[] = {
  {0, 1, "UART TX → Pi 10번", false},  {1, 2, "UART RX ← Pi 8번", true},
  {2, 4, "X STEP (#3)", false},        {3, 5, "X DIR (#3)", false},
  {4, 6, "Z STEP (#0)", false},        {5, 7, "Z DIR (#0)", false},
  {6, 9, "클램프 STEP (#1)", false},   {7, 10, "클램프 DIR (#1)", false},
  {8, 11, "순환 STEP (#2)", false},    {9, 12, "순환 DIR (#2)", false},
  {10, 14, "회전 STEP (#5)", false},   {11, 15, "회전 DIR (#5)", false},
  {12, 16, "EN A", false},             {13, 17, "EN B", false},
  {14, 19, "서보 PWM", false},         {15, 20, "HX711 DT", true},
  {16, 21, "HX711 SCK", false},        {17, 22, "X 원점 KW11", true},
  {18, 24, "Z 원점 KW11", true},       {19, 25, "클램프 원점 KW11", true},
  {20, 26, "앞문 리드", true},         {21, 27, "(안 씀)", false},
  {22, 29, "(안 씀)", false},          {26, 31, "홀 OUT (ADC0)", true},
  {27, 32, "(안 씀)", false},          {28, 34, "(안 씀)", false},
};
const int NPINS = sizeof(PINS) / sizeof(PINS[0]);

// ───────────── 상태 ─────────────
volatile bool ready = false;
volatile bool pinTest = false;   // 핀 깜박 중이면 코어 1이 STEP 핀을 건드리지 않음
bool enOn[2] = {false, false};
bool uartSeen = false;           // UART로 한 줄이라도 받으면 답도 UART로 보냄
bool safeOn = false;
uint32_t safeTrips = 0;
bool ioLog = false;

int t2Axis = -1, t2Leg = 0;
int32_t t2Start = 0;

HX711 lc;
bool lcStream = false;
enum Collect { C_NONE, C_TARE, C_PT, C_NOISE } col = C_NONE;
uint32_t colEnd = 0;
double colSum = 0, colSum2 = 0;
int colN = 0;
float ptGrams = 0;
double strSum = 0;
int strN = 0;
uint32_t rateCount = 0, rateT0 = 0, lastSampleMs = 0, lastLcPrint = 0;
float rateHz = 0;
bool noDataShown = false, satShown = false;
bool cal = false, tared = false;
float cpn = 0, offset = 0;       // counts/N, 영점 counts
struct Pt { float grams, mean, sd; };
Pt pts[24];
int npts = 0;
const float G = 9.80665f;
const long SAT = 8300000;

bool hallOn = false, hallFresh = true;
int hallBase = 0, hallMin = 4095, hallMax = 0;
uint32_t hallLast = 0;

Servo sv;
bool svOn = false;
int svMin = 1000, svMax = 2000;  // ③-B: 1~2 ms. MG90S가 180°까지 안 돌면 SERVO range로 넓힘
int sweepTotal = 0, sweepHalf = 0;
uint32_t sweepNext = 0;

int pinsIdx = -1;                // PINS GO 진행 중이면 PINS[] 번호
bool pinsHigh = false;
uint32_t pinsNext = 0;
int blinkGp = -1;
bool blinkHigh = false;
uint32_t blinkNext = 0;

char bufUsb[96], bufUart[96];
int lenUsb = 0, lenUart = 0;

// ───────────── 출력 ─────────────
void out(const char* fmt, ...) {
  char b[400];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(b, sizeof(b), fmt, ap);
  va_end(ap);
  Serial.print(b);
  if (uartSeen && !pinTest) Serial1.print(b);
}

// ───────────── 코어 1: 스텝 발생기 ─────────────
void setup1() {
  while (!ready) tight_loop_contents();
}

void loop1() {
  static uint32_t next = time_us_32();
  uint32_t now = time_us_32();
  if ((int32_t)(now - next) < 0) return;
  next += TICK_US;
  if ((int32_t)(now - next) > 1000) next = now + TICK_US;  // 크게 밀렸으면 다시 맞춤
  if (pinTest) return;
  for (int i = 0; i < NAX; i++) {
    Axis& a = AX[i];
    gpio_put(a.stp, 0);  // 지난 틱의 펄스를 내림 (폭 25 µs ≥ DRV8825 최소 1.9 µs)
    uint32_t inc = a.inc;
    if (!inc || a.pos == a.tgt) continue;
    uint32_t old = a.phase;
    a.phase += inc;
    if (a.phase < old) {
      gpio_put(a.stp, 1);
      a.pos += a.sgn;
    }
  }
}

// ───────────── 축 ─────────────
uint32_t hzToInc(float hz) { return (uint32_t)((double)hz * 4294967296.0 / (1000000.0 / TICK_US)); }

void setEn(int g, bool on) {
  enOn[g] = on;
  digitalWrite(g == 0 ? PIN_EN_A : PIN_EN_B, on ? LOW : HIGH);
}

bool anyMoving() {
  for (int i = 0; i < NAX; i++)
    if (AX[i].moving) return true;
  return false;
}

void haltAxis(Axis& a) {
  a.inc = 0;
  a.tgt = a.pos;
  a.hz = 0;
  a.moving = false;
}

void stopAxis(int i, const char* why) {
  Axis& a = AX[i];
  if (!a.moving) return;
  haltAxis(a);
  if (t2Axis == i) {
    out("T2 %s 중단\n", a.name);
    t2Axis = -1;
  }
  out("%s 멈춤 (%s) — 위치 %ld 스텝\n", a.name, why, (long)a.pos);
}

void stopMotion() {
  for (int i = 0; i < NAX; i++) haltAxis(AX[i]);
  t2Axis = -1;
  setEn(0, false);
  setEn(1, false);
}

bool doorOpen() { return IN[REED].stable == HIGH; }

bool startMove(int i, int32_t steps) {
  Axis& a = AX[i];
  if (pinTest) { out("ERR 핀 시험 중 — STOP 먼저\n"); return false; }
  if (a.moving) { out("ERR BUSY %s 움직이는 중\n", a.name); return false; }
  if (safeOn && doorOpen()) { out("ERR DOOR 앞문 리드가 열림 (SAFE on)\n"); return false; }
  if (steps == 0) { out("%s 0 스텝 — 그대로\n", a.name); return false; }
  if (labs(steps) > (long)(MAX_REV_PER_CMD * a.spr)) {
    out("ERR 너무 멂: 한 번에 %.0f바퀴 (%ld 스텝)까지\n", MAX_REV_PER_CMD, (long)(MAX_REV_PER_CMD * a.spr));
    return false;
  }
  setEn(a.en, true);
  a.sgn = steps > 0 ? 1 : -1;
  digitalWrite(a.dir, ((steps > 0) != a.invert) ? HIGH : LOW);
  delayMicroseconds(5);  // DIR 준비 (DRV8825 650 ns)
  a.hz = 0;
  a.tgt = a.pos + steps;
  a.moving = true;
  return true;
}

void moveDone(int i) {
  Axis& a = AX[i];
  if (t2Axis == i) {
    t2Leg++;
    if (t2Leg % 2 == 0) out("T2 %s 왕복 %d/5\n", a.name, t2Leg / 2);
    if (t2Leg < 10) {
      if (!startMove(i, (t2Leg % 2 == 0) ? T2_STEPS : -T2_STEPS)) {
        t2Axis = -1;
        out("T2 %s 중단 (위 ERR)\n", a.name);
      }
    } else {
      t2Axis = -1;
      out("T2 %s 끝 — 펌웨어가 센 위치는 출발점 %+ld 스텝. 0인데 축 표시가 테이프에서 어긋났으면 탈조\n", a.name,
          (long)(a.pos - t2Start));
    }
    return;
  }
  out("%s 끝: 위치 %ld 스텝 (%.2f바퀴)\n", a.name, (long)a.pos, (float)a.pos / a.spr);
}

void planMotion(float dt) {
  for (int i = 0; i < NAX; i++) {
    Axis& a = AX[i];
    if (!a.moving) continue;
    int32_t rem = (a.tgt - a.pos) * a.sgn;
    if (rem <= 0) {
      a.inc = 0;
      a.hz = 0;
      a.moving = false;
      moveDone(i);
      continue;
    }
    float acc = a.accRev * a.spr;
    float v = a.hz + acc * dt;                 // 가속
    v = fminf(v, a.cruiseHz);                  // 일정
    v = fminf(v, sqrtf(2.0f * acc * rem));     // 감속 (남은 거리에서 멈출 수 있게)
    v = fmaxf(v, fminf(VMIN_HZ, a.cruiseHz));
    a.hz = v;
    a.inc = hzToInc(v);
  }
}

// ───────────── 입력 ─────────────
const char* inText(const Input& s, uint8_t level) {
  if (s.reed) return level == HIGH ? "열림" : "닫힘";
  return level == HIGH ? "눌림" : "뗌";
}

void pollInputs() {
  for (int k = 0; k < NIN; k++) {
    Input& s = IN[k];
    uint8_t r = digitalRead(s.pin);
    if (r == s.stable) { s.cnt = 0; continue; }
    if (++s.cnt < 5) continue;  // 5 ms 같아야 바뀐 것으로 (떨림 거르기)
    s.cnt = 0;
    uint8_t was = s.stable;
    s.stable = r;
    bool event = s.reed ? (r == LOW) : (r == HIGH);
    if (event) s.count++;
    if (ioLog) {
      if (event) out("IO %s %s #%lu\n", s.name, inText(s, r), (unsigned long)s.count);
      else out("IO %s %s\n", s.name, inText(s, r));
    }
    // 움직이는 축의 원점 스위치가 LOW → HIGH (눌림 · 선 빠짐) → 그 축만 멈춤
    if (!s.reed && was == LOW && r == HIGH)
      for (int i = 0; i < NAX; i++)
        if (AX[i].home == k && AX[i].moving) stopAxis(i, "원점 스위치 HIGH");
  }
  if (safeOn && doorOpen() && (enOn[0] || enOn[1] || anyMoving())) {
    stopMotion();
    safeTrips++;
    out("DOOR OPEN → EN A · B 꺼짐 #%lu\n", (unsigned long)safeTrips);
  }
}

void printInputs() {
  for (int k = 0; k < NIN; k++)
    out("  %s = %s (%s, GP%d) · 횟수 %lu\n", IN[k].name, inText(IN[k], IN[k].stable),
        IN[k].stable == HIGH ? "HIGH" : "LOW", IN[k].pin, (unsigned long)IN[k].count);
}

// ───────────── 로드셀 ─────────────
const char* NODATA = "HX711 값이 안 옴 → DT = GP15 (20번) · SCK = GP16 (21번) · VCC = 36번 (3V3) · GND 확인";
const char* SATMSG = "SATURATED: 값이 끝값에 붙음 → 로드셀 선 (E+ E− A+ A−) 또는 HX711 보드";

bool lcBusy() { return lcStream || col != C_NONE; }

void lcStartWatch() {
  lastSampleMs = millis();
  noDataShown = satShown = false;
}

void startCollect(Collect c, uint32_t ms) {
  if (col != C_NONE) { out("ERR 로드셀이 다른 값을 모으는 중\n"); return; }
  col = c;
  colSum = colSum2 = 0;
  colN = 0;
  colEnd = millis() + ms;
  lcStartWatch();
}

float countsToN(float c) { return (c - offset) / cpn; }

void lcSample(float r) {
  lastSampleMs = millis();
  rateCount++;
  if (labs((long)r) >= SAT && !satShown) {
    out("%s\n", SATMSG);
    satShown = true;
  }
  if (lcStream) { strSum += r; strN++; }
  if (col != C_NONE) { colSum += r; colSum2 += (double)r * r; colN++; }
}

void finishCollect() {
  Collect c = col;
  col = C_NONE;
  if (colN < 3) {
    out("ERR 샘플 %d개뿐 — %s\n", colN, NODATA);
    return;
  }
  double mean = colSum / colN;
  double var = colSum2 / colN - mean * mean;
  double sd = var > 0 ? sqrt(var) : 0;
  float secs = (c == C_NOISE) ? 2.0f : 1.0f;
  if (c == C_TARE) {
    offset = mean;
    tared = true;
    out("TARE 영점 = %.0f counts (샘플 %d, 흔들림 ±%.0f)\n", mean, colN, sd);
  } else if (c == C_PT) {
    if (npts >= 24) { out("ERR 점이 24개 꽉 참 — PT CLEAR\n"); return; }
    pts[npts++] = {ptGrams, (float)mean, (float)sd};
    out("PT %d: %.0f g (%.3f N) → %.0f counts (샘플 %d, 흔들림 ±%.0f)\n", npts, ptGrams, ptGrams / 1000.0f * G, mean,
        colN, sd);
  } else if (c == C_NOISE) {
    float rate = colN / secs;
    out("NOISE 샘플 %d개 / %.0f초 = %.0f샘플/s %s\n", colN, secs, rate,
        rate >= 75 ? "(80 Hz OK)" : "← 80이 아님: HX711 RATE 핀 (10 Hz면 개조 안 된 보드)");
    if (cal) {
      float sdN = sd / fabsf(cpn);
      out("NOISE 흔들림 (표준편차) %.0f counts = %.3f N → T3 %s (≤ 0.2 N)\n", sd, sdN, sdN <= 0.2f ? "통과" : "실패");
    } else {
      out("NOISE 흔들림 (표준편차) %.0f counts — N으로 보려면 PT · FIT 먼저\n", sd);
    }
  }
}

void doFit() {
  if (npts < 2) { out("ERR 점이 2개 이상 필요 — PT <g>로 기록\n"); return; }
  double sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (int i = 0; i < npts; i++) {
    double x = pts[i].grams / 1000.0 * G, y = pts[i].mean;
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  double n = npts, den = n * sxx - sx * sx;
  if (fabs(den) < 1e-9) { out("ERR 무게가 모두 같음 — 다른 무게로 PT\n"); return; }
  double m = (n * sxy - sx * sy) / den, b = (sy - m * sx) / n;
  double my = sy / n, ssr = 0, sst = 0;
  for (int i = 0; i < npts; i++) {
    double x = pts[i].grams / 1000.0 * G, y = pts[i].mean, f = b + m * x;
    ssr += (y - f) * (y - f);
    sst += (y - my) * (y - my);
  }
  double r2 = sst > 0 ? 1 - ssr / sst : 0;
  cpn = m;
  offset = b;
  cal = tared = true;
  out("FIT 점 %d개: %.1f counts/N, 영점 %.0f counts\n", npts, m, b);
  out("FIT R² = %.5f → T3 %s (≥ 0.999)\n", r2, r2 >= 0.999 ? "통과" : "실패");
  for (int i = 0; i < npts; i++) {
    double x = pts[i].grams / 1000.0 * G;
    out("  %.0f g: 직선에서 %+.3f N\n", pts[i].grams, (pts[i].mean - (b + m * x)) / m);
  }
  out(">> 본 펌웨어에 넣을 값: LOADCELL_COUNTS_PER_N = %.1f\n", m);
  if (m < 0) out("WARN 기울기가 음수: 이 방향이 미는 방향이면 A+ · A−를 바꾸거나 scale을 음수로\n");
}

void serviceLoadcell() {
  if (pinTest) return;
  if (lcBusy() && lc.is_ready()) lcSample(lc.read());
  uint32_t now = millis();
  if (now - rateT0 >= 1000) {
    rateHz = rateCount * 1000.0f / (now - rateT0);
    rateCount = 0;
    rateT0 = now;
  }
  if (lcBusy() && !noDataShown && now - lastSampleMs > 1500) {
    out("%s\n", NODATA);
    noDataShown = true;
  }
  if (col != C_NONE && (int32_t)(now - colEnd) >= 0) finishCollect();
  if (lcStream && now - lastLcPrint >= 100) {
    lastLcPrint = now;
    if (strN == 0) return;
    float r = strSum / strN;
    strSum = 0;
    strN = 0;
    if (cal) {
      float n = countsToN(r);
      out("LC raw %.0f  %.2f N (%.0f g)  %.0f샘플/s\n", r, n, n / G * 1000.0f, rateHz);
    } else if (tared) {
      out("LC raw %.0f  영점에서 %+.0f counts  %.0f샘플/s (보정 전)\n", r, r - offset, rateHz);
    } else {
      out("LC raw %.0f  %.0f샘플/s (TARE · FIT 전)\n", r, rateHz);
    }
  }
}

// ───────────── 홀 ─────────────
void serviceHall() {
  if (!hallOn || pinTest) return;
  uint32_t now = millis();
  if (now - hallLast < 100) return;
  hallLast = now;
  long s = 0;
  for (int i = 0; i < 16; i++) s += analogRead(PIN_HALL);
  int raw = s / 16;
  if (hallFresh) {
    hallBase = raw;
    hallMin = hallMax = raw;
    hallFresh = false;
  }
  if (raw < hallMin) hallMin = raw;
  if (raw > hallMax) hallMax = raw;
  int d = raw - hallBase;
  const char* tag = "";
  if (raw < 150 || raw > 3950) tag = "  ← 0 V · 3.3 V 고정? VCC · GND 바뀜 또는 OUT 선이 붙음";
  else if (d >= 250) tag = "  자석 + (값이 오름)";
  else if (d <= -250) tag = "  자석 − (값이 내림)";
  else if (abs(d) >= 60) tag = "  조금 변함 (칩이 누웠거나 자석이 멂)";
  out("HALL raw %4d  %.3f V  기준에서 %+5d  (최소 %d · 최대 %d)%s\n", raw, raw * 3.3f / 4095.0f, d, hallMin, hallMax,
      tag);
}

// ───────────── 서보 ─────────────
void servoAttach() {
  if (!svOn) {
    sv.attach(PIN_SERVO, svMin, svMax);
    svOn = true;
  }
}

void servoOff() {
  sweepTotal = 0;
  if (svOn) sv.detach();
  svOn = false;
}

void serviceSweep() {
  if (!sweepTotal || (int32_t)(millis() - sweepNext) < 0) return;
  sweepHalf++;
  sweepNext = millis() + 700;
  sv.write(sweepHalf % 2 ? 180 : 0);
  if (sweepHalf % 2 == 0) {
    out("SWEEP %d/%d\n", sweepHalf / 2, sweepTotal);
    if (sweepHalf / 2 >= sweepTotal) {
      sweepTotal = 0;
      out("SWEEP 끝 — 스톨 시험: 혼을 손으로 막은 채 SERVO 180 · SERVO 0, 그동안 Pi 5 V ≥ 4.75 V\n");
    }
  }
}

// ───────────── 핀 시험 ─────────────
const PinInfo* pinInfo(int gp) {
  for (int i = 0; i < NPINS; i++)
    if (PINS[i].gp == gp) return &PINS[i];
  return nullptr;
}

void initIo() {
  pinMode(PIN_EN_A, OUTPUT);
  pinMode(PIN_EN_B, OUTPUT);
  setEn(0, false);
  setEn(1, false);
  for (int i = 0; i < NAX; i++) {
    pinMode(AX[i].stp, OUTPUT);
    pinMode(AX[i].dir, OUTPUT);
    digitalWrite(AX[i].stp, LOW);
    digitalWrite(AX[i].dir, LOW);
  }
  for (int k = 0; k < NIN; k++) {
    pinMode(IN[k].pin, INPUT_PULLUP);
    delayMicroseconds(50);
    IN[k].raw = IN[k].stable = digitalRead(IN[k].pin);
    IN[k].cnt = 0;
  }
  lc.begin(PIN_HX_DT, PIN_HX_SCK);
  pinMode(PIN_HX_DT, INPUT_PULLUP);  // HX711이 없으면 HIGH = "준비 안 됨"으로 읽혀 쓰레기 값을 안 읽음
  for (const auto& p : PINS)
    if (p.gp == 21 || p.gp == 22 || p.gp == 27 || p.gp == 28) pinMode(p.gp, INPUT);
  analogReadResolution(12);
  Serial1.setTX(PIN_UART_TX);
  Serial1.setRX(PIN_UART_RX);
  Serial1.begin(115200);
}

void enterPinTest() {
  stopMotion();
  servoOff();
  lcStream = false;
  col = C_NONE;
  hallOn = false;
  Serial1.end();
  pinTest = true;
}

void endPinTest() {
  if (!pinTest) return;
  for (int i = 0; i < NPINS; i++) pinMode(PINS[i].gp, INPUT);
  pinsIdx = -1;
  blinkGp = -1;
  pinTest = false;
  initIo();
  out("핀 시험 끝 — 핀 설정을 원래대로 (EN 꺼짐)\n");
}

void servicePins() {
  uint32_t now = millis();
  if (pinsIdx >= 0 && (int32_t)(now - pinsNext) >= 0) {
    const PinInfo& p = PINS[pinsIdx];
    if (!pinsHigh) {
      pinMode(p.gp, OUTPUT);
      digitalWrite(p.gp, HIGH);
      pinsHigh = true;
      pinsNext = now + 1000;
      out("PINS GP%-2d = 물리 %2d번 = %s → HIGH 1초\n", p.gp, p.phys, p.what);
    } else {
      digitalWrite(p.gp, LOW);
      pinMode(p.gp, INPUT);
      pinsHigh = false;
      pinsNext = now + 300;
      pinsIdx = (pinsIdx + 1) % NPINS;
      if (pinsIdx == 0) out("PINS 한 바퀴 끝 — 처음부터 다시 (멈추려면 PINS 또는 STOP)\n");
    }
  }
  if (blinkGp >= 0 && (int32_t)(now - blinkNext) >= 0) {
    blinkNext = now + 500;
    blinkHigh = !blinkHigh;
    digitalWrite(blinkGp, blinkHigh ? HIGH : LOW);
  }
}

// ───────────── 명령 ─────────────
int findAxis(const char* s) {
  for (int i = 0; i < NAX; i++)
    if (!strcmp(s, AX[i].name)) return i;
  return -1;
}

bool toLong(const char* s, long& v) {
  if (!s || !*s) return false;
  char* e;
  v = strtol(s, &e, 10);
  return *e == 0;
}

bool toFloat(const char* s, float& v) {
  if (!s || !*s) return false;
  char* e;
  v = strtof(s, &e);
  return *e == 0;
}

void printHelp() {
  out("── bench3 명령 (AmpT 3차 핀) ──\n");
  out("STATUS · STOP (모든 축 정지 + EN 끔 + 서보 · 핀 시험 끝) · PING\n");
  out("핀:   PINS GO (맨 Pico만! 모든 GP 차례로) · BLINK <GP> · BLINK OFF\n");
  out("축:   x · z · cl · rail · rot   예) z 800 · z -800 · z rev 1 · z mm 2 · rot deg 90\n");
  out("      z spd 60 (rpm) · z spd max (③ 목표 속도) · z (축 정보) · T2 z (±3200 스텝 × 5 왕복)\n");
  out("      EN A on|off · EN B on|off   (축을 움직이면 그 묶음이 자동으로 켜짐)\n");
  out("로드셀: LC (흘리기) · TARE · PT <g> · PT CLEAR · FIT · NOISE\n");
  out("입력: IO (바뀔 때마다 로그) · IO RESET · SAFE on|off (리드 열림 → EN 끔)\n");
  out("홀:   HALL (10 Hz) · HALL ZERO\n");
  out("서보: SERVO <deg> · SERVO us <µs> · SERVO range <최소µs> <최대µs> · SERVO off · SWEEP <n>\n");
}

void printStatus() {
  out("EN A %s · EN B %s · SAFE %s (열림 정지 %lu회)\n", enOn[0] ? "켜짐" : "꺼짐", enOn[1] ? "켜짐" : "꺼짐",
      safeOn ? "on" : "off", (unsigned long)safeTrips);
  for (int i = 0; i < NAX; i++)
    out("  %-4s %-12s 위치 %7ld 스텝 · %s · 속도 %.0f rpm%s\n", AX[i].name, AX[i].label, (long)AX[i].pos,
        AX[i].moving ? "움직이는 중" : "멈춤", AX[i].cruiseHz * 60.0f / AX[i].spr, AX[i].invert ? " · 방향 뒤집음" : "");
  printInputs();
  out("  로드셀 %s · 서보 %s (%d~%d µs) · UART %s\n", cal ? "보정됨" : (tared ? "영점만" : "보정 전"),
      svOn ? "켜짐" : "꺼짐", svMin, svMax, uartSeen ? "받음" : "아직 없음");
}

void printAxis(int i) {
  Axis& a = AX[i];
  out("%s = %s: STEP GP%d · DIR GP%d · EN %c · %lu 스텝/바퀴 · %.3f 스텝/%s\n", a.name, a.label, a.stp, a.dir,
      a.en ? 'B' : 'A', (unsigned long)a.spr, a.perUnit, a.unit);
  out("  지금 속도 %.0f rpm (%.0f Hz = %.1f %s/s) · 목표(max) %.0f rpm (%.0f Hz) · 위치 %ld 스텝\n",
      a.cruiseHz * 60.0f / a.spr, a.cruiseHz, a.cruiseHz / a.perUnit, a.unit, a.goalHz * 60.0f / a.spr, a.goalHz,
      (long)a.pos);
}

void axisCommand(int i, int argc, char** argv) {
  Axis& a = AX[i];
  if (argc == 1) { printAxis(i); return; }
  const char* k = argv[1];
  long n;
  float f;
  if (argc == 2 && toLong(k, n)) {
    if (startMove(i, n)) out("%s %+ld 스텝\n", a.name, n);
    return;
  }
  if (argc == 3 && !strcmp(k, "rev") && toFloat(argv[2], f)) {
    long s = lroundf(f * a.spr);
    if (startMove(i, s)) out("%s %+.2f바퀴 = %+ld 스텝 (정확히 이만큼 돌면 DIP가 맞음)\n", a.name, f, s);
    return;
  }
  if (argc == 3 && !strcmp(k, a.unit) && toFloat(argv[2], f)) {
    long s = lroundf(f * a.perUnit);
    if (startMove(i, s)) out("%s %+.2f %s = %+ld 스텝\n", a.name, f, a.unit, s);
    return;
  }
  if (argc == 3 && !strcmp(k, "spd")) {
    float hz;
    if (!strcmp(argv[2], "max")) hz = a.goalHz;
    else if (toFloat(argv[2], f) && f > 0) hz = f / 60.0f * a.spr;
    else { out("ERR spd <rpm> 또는 spd max\n"); return; }
    if (hz > a.goalHz) {
      out("%s: ③ 목표 %.0f Hz를 넘어서 거기로 맞춤\n", a.name, a.goalHz);
      hz = a.goalHz;
    }
    if (hz < 20) hz = 20;
    a.cruiseHz = hz;
    out("%s 속도 %.0f rpm = %.0f Hz = %.1f %s/s\n", a.name, hz * 60.0f / a.spr, hz, hz / a.perUnit, a.unit);
    return;
  }
  out("ERR %s 뒤에: <스텝> · rev <n> · %s <n> · spd <rpm|max>\n", a.name, a.unit);
}

void handle(char* line) {
  char* argv[6];
  int argc = 0;
  for (char* p = line; *p; p++) *p = tolower(*p);
  for (char* t = strtok(line, " \t"); t && argc < 6; t = strtok(nullptr, " \t")) argv[argc++] = t;
  if (!argc) return;
  const char* c = argv[0];
  const char* a1 = argc > 1 ? argv[1] : "";

  if (!strcmp(c, "help") || !strcmp(c, "?")) { printHelp(); return; }
  if (!strcmp(c, "ping")) { out("PONG\n"); return; }
  if (!strcmp(c, "status")) { printStatus(); return; }
  if (!strcmp(c, "stop")) {
    bool wasPin = pinTest;
    stopMotion();
    servoOff();
    endPinTest();
    out("STOP: 모든 축 정지 · EN A · B 꺼짐 · 서보 꺼짐%s\n", wasPin ? " · 핀 시험 끝" : "");
    return;
  }

  if (!strcmp(c, "pins")) {
    if (pinsIdx >= 0) { endPinTest(); return; }
    if (strcmp(a1, "go")) {
      out("PINS는 아무 선도 안 꽂은 Pico에서만 씁니다 — 입력 핀(GP1 · 15 · 17~20 · 26)까지 HIGH로 만들어\n");
      out("선이 꽂혀 있으면 스위치 · HX711 · 홀 출력과 맞부딪힙니다. 맨 Pico가 맞으면: PINS GO\n");
      return;
    }
    if (blinkGp >= 0) endPinTest();
    enterPinTest();
    pinsIdx = 0;
    pinsHigh = false;
    pinsNext = millis();
    out("PINS 시작: GP0~22 · 26~28을 1초씩 HIGH (UART는 끝날 때까지 끊김). 멈춤 = PINS 또는 STOP\n");
    return;
  }
  if (!strcmp(c, "blink")) {
    long gp;
    if (!strcmp(a1, "off")) { endPinTest(); return; }
    const PinInfo* p = toLong(a1, gp) ? pinInfo(gp) : nullptr;
    if (!p) { out("ERR BLINK <GP 번호> (0~22 · 26~28) 또는 BLINK OFF\n"); return; }
    if (p->input) {
      out("ERR GP%ld = %s는 입력 핀이라 깜박이지 않음 (선이 꽂혀 있으면 맞부딪힘). 맨 Pico면 PINS GO\n", gp, p->what);
      return;
    }
    if (pinsIdx >= 0 || blinkGp >= 0) endPinTest();
    enterPinTest();
    blinkGp = gp;
    pinMode(gp, OUTPUT);
    digitalWrite(gp, LOW);
    blinkHigh = false;
    blinkNext = millis();
    out("BLINK GP%ld = 물리 %d번 = %s, 1 Hz. 멈춤 = BLINK OFF 또는 STOP\n", gp, p->phys, p->what);
    if (gp == PIN_EN_A || gp == PIN_EN_B) out("  (EN 핀: LOW인 동안 그 묶음 드라이버가 켜짐)\n");
    return;
  }
  if (pinTest) { out("ERR 핀 시험 중 — STOP (또는 PINS · BLINK OFF) 먼저\n"); return; }

  int ai = findAxis(c);
  if (ai >= 0) { axisCommand(ai, argc, argv); return; }
  if (!strcmp(c, "t2")) {
    int i = findAxis(a1);
    if (i < 0) { out("ERR T2 <x|z|cl|rail|rot>\n"); return; }
    if (t2Axis >= 0) { out("ERR T2 %s 진행 중\n", AX[t2Axis].name); return; }
    t2Start = AX[i].pos;
    t2Leg = 0;
    if (startMove(i, T2_STEPS)) {
      t2Axis = i;
      out("T2 %s: ±%ld 스텝 × 5 왕복, %.0f rpm. 출발점에 테이프 표시를 해 두세요\n", AX[i].name, (long)T2_STEPS,
          AX[i].cruiseHz * 60.0f / AX[i].spr);
    }
    return;
  }
  if (!strcmp(c, "en")) {
    int g = !strcmp(a1, "a") ? 0 : !strcmp(a1, "b") ? 1 : -1;
    const char* v = argc > 2 ? argv[2] : "";
    bool on = !strcmp(v, "on");
    if (g < 0 || (!on && strcmp(v, "off"))) { out("ERR EN A|B on|off\n"); return; }
    if (on && safeOn && doorOpen()) { out("ERR DOOR 앞문 리드가 열림 (SAFE on)\n"); return; }
    if (!on)
      for (int i = 0; i < NAX; i++)
        if (AX[i].en == g) stopAxis(i, "EN 끔");
    setEn(g, on);
    out("EN %c %s (GP%d = %s)\n", g ? 'B' : 'A', on ? "켜짐" : "꺼짐", g ? PIN_EN_B : PIN_EN_A, on ? "LOW" : "HIGH");
    return;
  }

  if (!strcmp(c, "lc")) {
    lcStream = !lcStream;
    strSum = 0;
    strN = 0;
    if (lcStream) lcStartWatch();
    out(lcStream ? "LC 켜짐 (0.1초 평균)\n" : "LC 꺼짐\n");
    return;
  }
  if (!strcmp(c, "tare")) { startCollect(C_TARE, 1000); out("TARE: 아무것도 안 건 채로 1초 재는 중…\n"); return; }
  if (!strcmp(c, "pt")) {
    float g;
    if (!strcmp(a1, "clear")) { npts = 0; out("PT 점을 모두 지움\n"); return; }
    if (!toFloat(a1, g) || g < 0) { out("ERR PT <g> (지금 건 무게, 0도 됨) · PT CLEAR\n"); return; }
    ptGrams = g;
    startCollect(C_PT, 1000);
    out("PT %.0f g: 1초 재는 중… (흔들리지 않게)\n", g);
    return;
  }
  if (!strcmp(c, "fit")) { doFit(); return; }
  if (!strcmp(c, "noise")) { startCollect(C_NOISE, 2000); out("NOISE: 아무것도 안 건 채로 2초 재는 중…\n"); return; }

  if (!strcmp(c, "io")) {
    if (!strcmp(a1, "reset")) {
      for (int k = 0; k < NIN; k++) IN[k].count = 0;
      safeTrips = 0;
      out("IO 횟수를 0으로\n");
      return;
    }
    ioLog = !ioLog;
    out(ioLog ? "IO 로그 켜짐 — KW11은 평소 LOW · 눌림 HIGH, 리드는 닫힘 LOW · 열림 HIGH. 선이 없는 입력은 HIGH로 읽힘\n"
              : "IO 로그 꺼짐\n");
    if (ioLog) printInputs();
    return;
  }
  if (!strcmp(c, "safe")) {
    if (!strcmp(a1, "on")) safeOn = true;
    else if (!strcmp(a1, "off")) safeOn = false;
    else { out("ERR SAFE on|off\n"); return; }
    out("SAFE %s%s\n", safeOn ? "on — 리드가 열리면 (HIGH) 모든 축 정지 + EN A · B 끔" : "off",
        safeOn && doorOpen() ? " (지금 열림으로 읽힘)" : "");
    return;
  }
  if (!strcmp(c, "hall")) {
    if (!strcmp(a1, "zero")) { hallFresh = true; hallOn = true; out("HALL 기준을 지금 값으로\n"); return; }
    hallOn = !hallOn;
    hallFresh = true;
    out(hallOn ? "HALL 켜짐 — 자석 없음 ≈ 2050 (1.4~1.9 V), 자석 5 mm ≈ ±400\n" : "HALL 꺼짐\n");
    return;
  }

  if (!strcmp(c, "servo")) {
    long v, w;
    if (!strcmp(a1, "off")) { servoOff(); out("서보 꺼짐 (펄스 끊음)\n"); return; }
    if (!strcmp(a1, "us")) {
      if (argc < 3 || !toLong(argv[2], v) || v < 400 || v > 2600) { out("ERR SERVO us <400~2600>\n"); return; }
      sweepTotal = 0;
      servoAttach();
      sv.writeMicroseconds(v);
      out("서보 %ld µs\n", v);
      return;
    }
    if (!strcmp(a1, "range")) {
      if (argc < 4 || !toLong(argv[2], v) || !toLong(argv[3], w) || v < 400 || w > 2600 || v >= w) {
        out("ERR SERVO range <최소µs> <최대µs> (400~2600)\n");
        return;
      }
      bool was = svOn;
      servoOff();
      svMin = v;
      svMax = w;
      if (was) servoAttach();
      out("서보 0° = %d µs · 180° = %d µs\n", svMin, svMax);
      return;
    }
    if (!toLong(a1, v) || v < 0 || v > 180) { out("ERR SERVO <0~180> · us <µs> · range <a> <b> · off\n"); return; }
    sweepTotal = 0;
    servoAttach();
    sv.write(v);
    out("서보 %ld° (%ld µs)\n", v, svMin + (svMax - svMin) * v / 180);
    return;
  }
  if (!strcmp(c, "sweep")) {
    long n = 20;
    if (argc > 1 && (!toLong(a1, n) || n < 1 || n > 200)) { out("ERR SWEEP <1~200>\n"); return; }
    servoAttach();
    sv.write(0);
    sweepTotal = n;
    sweepHalf = 0;
    sweepNext = millis() + 700;
    out("SWEEP 0° ↔ 180° %ld회 (0.7초씩)\n", n);
    return;
  }
  out("? 모르는 명령 — HELP\n");
}

void readPort(Stream& s, char* buf, int& len, bool uart) {
  while (s.available()) {
    char ch = s.read();
    if (ch == '\n' || ch == '\r') {
      if (len) {
        buf[len] = 0;
        if (uart) uartSeen = true;
        handle(buf);
        len = 0;
      }
    } else if (ch == '\b' || ch == 0x7F) {
      if (len) len--;
    } else if (ch >= 0x20 && ch < 0x7F && len < 90) {  // 제어 문자 · 한글은 버림
      buf[len++] = ch;
    }
  }
}

// ───────────── 코어 0 ─────────────
void setup() {
  // EN을 가장 먼저 HIGH (풀업이 이미 잡고 있지만 확실히)
  pinMode(PIN_EN_A, OUTPUT);
  pinMode(PIN_EN_B, OUTPUT);
  digitalWrite(PIN_EN_A, HIGH);
  digitalWrite(PIN_EN_B, HIGH);
  Serial.begin(115200);
  initIo();
  for (int i = 0; i < NAX; i++) {
    AX[i].cruiseHz = fminf(DEFAULT_RPM / 60.0f * AX[i].spr, AX[i].goalHz);
    AX[i].pos = AX[i].tgt = 0;
  }
  pinMode(LED_BUILTIN, OUTPUT);
  rateT0 = millis();
  ready = true;
  out("READY bench3 (AmpT 3차 핀) — HELP\n");
}

void loop() {
  static uint32_t lastUs = micros();
  readPort(Serial, bufUsb, lenUsb, false);
  if (!pinTest) readPort(Serial1, bufUart, lenUart, true);

  uint32_t now = micros();
  if (now - lastUs >= 1000) {
    float dt = fminf((now - lastUs) * 1e-6f, 0.01f);
    lastUs = now;
    if (!pinTest) {
      pollInputs();
      planMotion(dt);
    }
  }
  serviceLoadcell();
  serviceHall();
  serviceSweep();
  servicePins();

  static uint32_t lastBlink = 0;  // 보드 LED 0.5초 깜박 = 살아 있음
  if (millis() - lastBlink >= 500) {
    lastBlink = millis();
    digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
  }
}
