// AmpT 3차 본 펌웨어의 논리 — 아두이노에 의존하지 않는 순수 C++.
// Pico에서는 ampt3.ino가, 맥에서는 firmware/test/sim_ampt3.cpp(가짜 기계)가 아래 hal_* 함수를 만들어 준다.
// 구조 (③-B 7절): 스텝 펄스는 하드웨어 층(코어 1)이 ax[].inc를 보고 만들고,
// 여기서는 1 ms마다 입력 · 안전 → 작업 상태기계 → 속도 계획 순서로 한 걸음씩 간다. 기다리며 막는 코드는 없다.
#pragma once
#include <ctype.h>
#include <math.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "break_detector.h"
#include "config.h"

// ───────────── 하드웨어 층이 만들어 주는 것 ─────────────
enum { SW_X, SW_Z, SW_CL, SW_DOOR, NSW };
enum { P_USB = 1, P_UART = 2, P_BOTH = 3 };
void hal_dir(int ax, bool level);    // DIR 핀
void hal_en(int group, bool on);     // 0 = EN A (X · Z · 클램프 · 회전), 1 = EN B (순환)
bool hal_switch(int k);              // true = HIGH: KW11 눌림(선 빠짐), 앞문 열림(선 빠짐)
int hal_hall();                      // 홀 ADC 0~4095
bool hal_lc_ready();                 // HX711에 새 값이 있나
long hal_lc_read();
void hal_servo_us(int us);
void hal_servo_off();
void hal_write(int port, const char* s);
bool hal_store_read(uint8_t* buf, int n);
bool hal_store_write(const uint8_t* buf, int n);

// ───────────── 설정 표 ─────────────
enum CfgKey {
#define X(name, def, lo, hi, keep, desc) K_##name,
  CFG_LIST(X)
#undef X
      NKEY
};
struct CfgInfo {
  const char* name;
  float def, lo, hi;
  bool keep;
  const char* desc;
};
static const CfgInfo CFG[NKEY] = {
#define X(name, def, lo, hi, keep, desc) {#name, def, lo, hi, keep != 0, desc},
    CFG_LIST(X)
#undef X
};

struct AxInfo {
  const char* name;
  const char* unit;
  float spu;        // 스텝/단위
  uint8_t en;       // EN 묶음
  int8_t sw;        // 원점 스위치 번호, -1 = 없음
  int8_t homeDir;   // 스위치가 있는 쪽 (+1 · -1)
  uint8_t kDir, kV, kA;
  float maxHz;      // 펄스 상한 (스텝 발생기 40 kHz 틱의 정수배)
};
static const AxInfo AXI[NAX] = {
    {"x", "mm", SPU_X, 0, SW_X, -1, K_dir_x, K_x_v, K_x_a, MAX_HZ_X},
    {"z", "mm", SPU_Z, 0, SW_Z, -1, K_dir_z, K_z_v, K_z_a, MAX_STEP_HZ},
    {"cl", "mm", SPU_CL, 0, SW_CL, +1, K_dir_cl, K_cl_v, K_cl_a, MAX_HZ_CL},
    {"rail", "mm", SPU_RAIL, 1, -1, 0, K_dir_rail, K_rail_v, K_rail_a, MAX_STEP_HZ},
    {"rot", "deg", SPU_ROT, 0, -1, 0, K_dir_rot, K_rot_v, K_rot_a, MAX_STEP_HZ},
};
static const int SIZES[4] = {1, 2, 5, 10};
static const uint8_t KZ[4] = {K_z_1, K_z_2, K_z_5, K_z_10};
static const uint8_t KCL[4] = {K_cl_1, K_cl_2, K_cl_5, K_cl_10};
static const uint8_t KXT[4] = {K_x_touch_1, K_x_touch_2, K_x_touch_5, K_x_touch_10};
static const uint8_t KD[4] = {K_d_1, K_d_2, K_d_5, K_d_10};

// 끌림 표 (12/6 밤): 앰플 없이 BREAK와 같게 (같은 Z · 클램프 · 속도) 밀며 잰 X 자리별 힘.
// 앰플이 없어도 X 자리마다 0~6 N이 걸려 (레일 · 나사 정렬로 추정, Q-95) 5 mL 파단이 묻혔다 → BREAK · PROBE가 이만큼 빼고 판정한다
struct DragTab {
  float x0, dx;   // 첫 칸 자리 · 칸 너비 (mm)
  float tareX;    // 영점을 잡은 자리 (멈춰서). 표 값은 이 영점 기준
  float stopX;    // BREAK가 영점을 잡는 자리 (x_touch − x_pre). 여기서 멈춰 잰 힘이 stopF (NAN = 안 멈춤)
  float stopF;
  uint16_t n;     // 칸 수 (0 = 표 없음)
  uint8_t passes, pad;
  int16_t f[DRAG_N];  // 0.01 N
};
static const uint8_t KCR[8] = {K_cr_1, K_cr_1, K_cr_2, K_cr_3, K_cr_4, K_cr_5, K_cr_6, K_cr_7};  // [0]은 안 씀 (요람 0 = 기준)

struct Axis {
  volatile int32_t pos;   // 스텝 발생기만 쓴다 (센 스텝)
  volatile int32_t tgt;
  volatile uint32_t inc;  // 0 = 멈춤. 틱마다 phase에 더해 넘치면 한 스텝
  volatile int8_t sgn;
  uint32_t phase;         // 스텝 발생기만
  float hz, cruiseHz, accHz;
  int32_t slowSteps;      // 끝의 이만큼은 slowHz 아래로 (0 = 없음). 그 앞에서 미리 줄여 둔다
  float slowHz;
  bool moving;
};

struct Job {
  const char* name;
  uint8_t st;    // 0 = 쉼
  int32_t id;    // #n, 없으면 -1
  uint8_t port;
};

struct Machine {
  static constexpr float INC_PER_HZ = 4294967296.0f * TICK_US / 1e6f;
  static constexpr float VMIN_HZ = 100.0f;

  float cfg[NKEY];
  Axis ax[NAX];
  int32_t zero[NAX];     // 논리 위치 0에 해당하는 pos (pos는 다른 코어가 쓰므로 고치지 않고 이 값만 옮긴다)
  bool homed[NAX];
  Job* owner[NAX];
  struct { bool on; uint8_t cnt; } sw[NSW];
  bool enOn[2];
  uint32_t enALast;
  bool stopped;
  char stopWhy[24];
  uint32_t nowMs, lastUs;
  bool started, bootWdt;
  int bootSaved;
  volatile bool doorIgnore;       // 코어 1의 빠른 문 차단이 본다
  volatile bool doorTrip;         // 코어 1이 문 열림(2 ms)으로 펄스를 끊었음 → 코어 0이 문 열림으로 처리하고 내린다
  volatile uint32_t tickMaxUs;    // 하드웨어 층이 채움 (스텝 발생기 한 틱 최대 시간)
  uint32_t loopMaxUs;

  Job jHome, jRail, jZset, jServo, jAlign, jBreak, jMove[NAX];
  Job* jobs[6 + NAX];
  static const int NJOBS = 6 + NAX;

  // 원점
  enum { HS_X, HS_CL, HS_Z, HS_ZUP, HS_SERVO, HS_RAIL, HS_CLPASS, HS_CLREST };
  uint8_t hSeq[8], hN, hIdx, hPh, hTries;
  uint32_t hT;
  char hWhy[120];
  int hMin, hMax;
  int32_t hIn, hOut, hCenter;
  bool hInWin, hOutSet;
  uint8_t hOnN, hOffN, hBackN;   // 원점 찾기: 문턱을 연속으로 넘은 · 내려간 · 다시 넘은 루프 수 (HALL_PERSIST)
  int32_t hOnPos;
  // 레일 · 홀
  int32_t railCell;
  int32_t railTrim;  // RAIL의 보정 mm (스텝). railTrimOn이면 칸 자리 + 이만큼, 요람별 보정 cr은 안 씀 (12/8 Q-104)
  bool railTrimOn;
  int hallRaw, hallBase;
  bool hallBaseOk, hallIn;
  int32_t hallHalfW, hallLastLap, hallExitPos;
  uint8_t hallOnN, hallOffN;   // 운전 중 감시: 연속 루프 수 (HALL_PERSIST)
  int hallBuf[5];               // 최근 5번 읽은 값 → 가운데 값 hallMed (1~2번짜리 튐을 지움, 12/8). 원점 찾기의 기준값에만 —
  int hallMed;                  //   들어감 · 나감 자리는 늦음이 없게 원래 값 + 연속 확인 (HALL_PERSIST)
  uint8_t hallBufN, hallBufI;
  int32_t hallOnPos;
  float hallLastErr;
  bool hallStream;
  int hallStreamBase;
  // 서보
  uint8_t svState, svWant;   // 0 = 모름, 1 = 1 mL 자리, 2 = 그 밖
  uint32_t svT;
  bool svOffPend;            // 서보 펄스 끊기를 모든 축이 멈출 때까지 미룸 (끊는 데 최대 20 ms 걸려 그동안 감시가 멈춘다)
  // 로드셀
  long lcRaw;
  uint32_t lcLastMs, lcRateT0;
  int lcCount;
  float lcRate;
  bool lcSat, lcStream, lcSeen;
  bool lcBad;                // 값이 굳음: 너무 빨리 들어오거나(선 빠짐 · DT 단락) 같은 값이 이어짐
  long lcPrevRaw;
  uint8_t lcFastN, lcSameN;
  double lcZero, lcSum, manSum;
  int lcN, manN;
  uint32_t manEnd;
  uint8_t manPort;
  int32_t manId;
  uint32_t streamT;
  // 파단
  enum { B_CLOSE = 1, B_PUSH, B_BACK, B_DSTOP };
  enum { R_NONE, R_OK, R_FMAX, R_LIMIT, R_LOADCELL, R_SIGN, R_EARLY, R_PROBE, R_NOTOUCH, R_POS, R_DRAG, R_DRAGMAX, R_DRAGNONE, R_XSTUCK, R_DRAGFLAT, R_DRY };
  enum { BM_BREAK, BM_PROBE, BM_DRAG };
  BreakDetector det{1, 1, 0.5f, 1};
  int bSize;
  bool bTareOn, bTouched, bWaiting, bProbe, bXLost;
  double bTareSum, bTare, bBase;
  int bTareN;
  uint32_t bT0, bWaitT, bLcTimeout;
  float bStartX, bTouchX, bEndX, bPeak, bLastF;
  uint8_t bRes;
  // 끌림 빼기 (B) · 위치로 깨기 (A)
  bool bDrag;            // DRAG: 앰플 없이 밀어 끌림 표를 잼
  bool bComp;            // BREAK · PROBE가 끌림 표를 빼는 중
  bool bClip;            // x_touch + d가 x_max에 잘림 → 끝까지 가도 정한 거리가 아님
  float bRef, bBaseX, bEnd, bSeenX, bMaxF, bMaxX, bSpread;
  uint8_t bPhase;        // DRAG: 0 = 영점 기다림, 1 = 멈춤 자리까지, 2 = 끝까지
  int bPasses, bPass, bStopN, bStopBin, bStuckN;
  float bStuckX;         // 안 돎 모양이 처음 보인 X 자리
  double bStopSum, bStopAcc;
  DragTab dTab[4];       // 크기별 끌림 표 (SAVE로 남음)
  DragTab dNew;          // 재는 중
  float pSum[DRAG_N], tSum[DRAG_N], tSq[DRAG_N];
  uint16_t pCnt[DRAG_N];
  uint8_t tN[DRAG_N];
  // 빠른 모드 (12/8): 영점은 X가 후퇴 자리에 선 동안 미리, X는 잡기가 끝날 때 닿게 출발해 끝까지 한 번에
  bool bFast, bHold;     // 빠른 BREAK · X가 기다림 자리 (닿는 위치 − FAST_HOLD_MM)로 가는 중 (잡기가 덜 끝남)
  bool bDry;             // BREAK <크기> DRY: 잡고 닿기 직전까지 다가가기만 하고 밀지 않음 (12/8 시험 순환, D-132)
  uint32_t bXGoMs;       // X가 출발할 시각
  long idleBuf[TARE_SAMPLES];  // X · Z가 서 있는 동안의 최근 로드셀 샘플 (빠른 모드 영점)
  uint8_t idleN, idleK;
  // 원점 어긋남 (HOME 답의 DRIFT_축): 원점을 잡고 있던 축을 다시 찾을 때 스위치가 눌린 자리 − 원래 자리
  bool hPrevHomed, hDriftOk[NAX];
  int32_t hPrevZero;
  float hDrift[NAX];
  // 손 이동
  char mName[NAX][5];
  bool mGuard;
  double mBase;

  // ───────────── 출력 ─────────────
  void emit(int port, const char* fmt, ...) {
    char b[240];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b, sizeof(b) - 1, fmt, ap);
    va_end(ap);
    size_t n = strlen(b);
    b[n] = '\n';
    b[n + 1] = 0;
    hal_write(port, b);
  }

  // 명령에 대한 답. UART로 온 명령의 답은 USB에도 보여 준다 (맥에서 지켜볼 수 있게).
  void reply(int port, int32_t id, const char* fmt, ...) {
    char b[240];
    int n = 0;
    if (id >= 0) n = snprintf(b, sizeof(b), "#%ld ", (long)id);
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b + n, sizeof(b) - n - 56, fmt, ap);  // 뒤 표시 네 개 (최대 42자) 자리
    va_end(ap);
    if (!strncmp(b + n, "OK", 2)) {
      if (cfg[K_door_ignore] > 0.5f) strcat(b, " !DOOR_IGNORE");
      if (cfg[K_lock_ignore] > 0.5f) strcat(b, " !LOCK_IGNORE");
      if (cfg[K_jog_free] > 0.5f) strcat(b, " !JOG_FREE");
      if (cfg[K_fast] > 0.5f) strcat(b, " !FAST");
    }
    strcat(b, "\n");
    hal_write(port == P_UART ? P_BOTH : port, b);
  }

  // ───────────── 설정 ─────────────
  static bool same(float a, float b) { return (isnan(a) && isnan(b)) || a == b; }
  static uint32_t hashName(const char* s) {
    uint32_t h = 2166136261u;
    while (*s) h = (h ^ (uint8_t)*s++) * 16777619u;
    return h;
  }
  int findKey(const char* s) {
    for (int k = 0; k < NKEY; k++)
      if (!strcmp(s, CFG[k].name)) return k;
    return -1;
  }
  bool blank(int k) { return isnan(cfg[k]); }
  void applyFlags() { doorIgnore = cfg[K_door_ignore] > 0.5f; }

  static const uint32_t STORE_MAGIC = 0x33504D41;  // "AMP3"
  static const int STORE_BYTES = 8 + NKEY * 8;
  // 끌림 표는 설정 뒤 1024부터 따로 (설정 칸이 늘어도 안 겹치게, 옛 플래시엔 없음 → 표 없음으로 시작)
  static const uint32_t DRAG_MAGIC = 0x31475244;  // "DRG1"
  static const int DRAG_OFS = 1024;
  static const int STORE_TOTAL = DRAG_OFS + 8 + 4 * (int)sizeof(DragTab);
  static_assert(STORE_BYTES <= DRAG_OFS, "설정이 끌림 표 자리를 넘음");
  static_assert(STORE_TOTAL <= STORE_CAP, "EEPROM이 모자람 (STORE_CAP)");
  uint8_t sbuf[STORE_TOTAL];
  static uint16_t sum16(const uint8_t* p, int n) {
    uint16_t s = 0;
    for (int i = 0; i < n; i++) s = s * 31 + p[i];
    return s;
  }
  int loadStore() {
    for (auto& t : dTab) t.n = 0;
    if (!hal_store_read(sbuf, STORE_TOTAL)) return -1;
    uint32_t dm;
    uint16_t ds;
    memcpy(&dm, sbuf + DRAG_OFS, 4);
    memcpy(&ds, sbuf + DRAG_OFS + 4, 2);
    if (dm == DRAG_MAGIC && ds == sum16(sbuf + DRAG_OFS + 8, (int)sizeof(dTab))) {
      memcpy(dTab, sbuf + DRAG_OFS + 8, sizeof(dTab));
      for (auto& t : dTab)
        if (t.n > DRAG_N || t.n < 2 || !(t.dx > 0)) t.n = 0;
    }
    const uint8_t* buf = sbuf;
    uint32_t magic;
    uint16_t n, sum;
    memcpy(&magic, buf, 4);
    memcpy(&n, buf + 4, 2);
    memcpy(&sum, buf + 6, 2);
    if (magic != STORE_MAGIC || n > NKEY) return -1;
    if (sum16(buf + 8, n * 8) != sum) return -1;
    int used = 0;
    for (int i = 0; i < n; i++) {
      uint32_t h;
      float v;
      memcpy(&h, buf + 8 + i * 8, 4);
      memcpy(&v, buf + 12 + i * 8, 4);
      for (int k = 0; k < NKEY; k++)
        if (CFG[k].keep && hashName(CFG[k].name) == h && v >= CFG[k].lo && v <= CFG[k].hi) {
          cfg[k] = v;
          used++;
        }
    }
    return used;
  }
  int saveStore() {
    uint8_t* buf = sbuf;
    memset(buf, 0xFF, STORE_TOTAL);
    uint16_t n = 0;
    for (int k = 0; k < NKEY; k++) {
      if (!CFG[k].keep || same(cfg[k], CFG[k].def) || isnan(cfg[k])) continue;
      uint32_t h = hashName(CFG[k].name);
      memcpy(buf + 8 + n * 8, &h, 4);
      memcpy(buf + 12 + n * 8, &cfg[k], 4);
      n++;
    }
    uint16_t s = sum16(buf + 8, n * 8);
    uint32_t magic = STORE_MAGIC;
    memcpy(buf, &magic, 4);
    memcpy(buf + 4, &n, 2);
    memcpy(buf + 6, &s, 2);
    memcpy(buf + DRAG_OFS + 8, dTab, sizeof(dTab));
    uint16_t ds = sum16(buf + DRAG_OFS + 8, (int)sizeof(dTab));
    uint32_t dm = DRAG_MAGIC;
    memcpy(buf + DRAG_OFS, &dm, 4);
    memcpy(buf + DRAG_OFS + 4, &ds, 2);
    return hal_store_write(buf, STORE_TOTAL) ? n : -1;
  }
  void listBlank(char* out, size_t cap) {
    out[0] = 0;
    for (int k = 0; k < NKEY; k++)
      if (blank(k) && strlen(out) + strlen(CFG[k].name) + 2 < cap) {
        if (out[0]) strcat(out, ",");
        strcat(out, CFG[k].name);
      }
    if (!out[0]) strcpy(out, "-");
  }

  // ───────────── 시작 ─────────────
  void begin(bool watchdogReboot = false) {
    memset((void*)ax, 0, sizeof(ax));
    for (int k = 0; k < NKEY; k++) cfg[k] = CFG[k].def;
    int loaded = loadStore();
    applyFlags();
    Job* list[NJOBS] = {&jHome, &jRail, &jZset, &jServo, &jAlign, &jBreak,
                        &jMove[0], &jMove[1], &jMove[2], &jMove[3], &jMove[4]};
    static const char* names[6] = {"HOME", "RAIL", "ZSET", "SERVO", "ALIGN", "BREAK"};
    for (int i = 0; i < NJOBS; i++) {
      jobs[i] = list[i];
      jobs[i]->st = 0;
      jobs[i]->id = -1;
      jobs[i]->port = P_USB;
      jobs[i]->name = i < 6 ? names[i] : "MOVE";
    }
    for (int i = 0; i < NAX; i++) {
      zero[i] = 0;
      homed[i] = false;
      owner[i] = nullptr;
    }
    for (int k = 0; k < NSW; k++) {
      sw[k].on = hal_switch(k);
      sw[k].cnt = 0;
    }
    enOn[0] = enOn[1] = false;
    hal_en(0, false);
    hal_en(1, false);
    hal_servo_off();
    enALast = 0;
    nowMs = 0;
    lastUs = 0;
    started = false;
    tickMaxUs = 0;
    loopMaxUs = 0;
    railCell = 0;
    railTrim = 0;
    railTrimOn = false;
    hallRaw = hallBase = 0;
    hallBaseOk = hallIn = hallStream = false;
    hallHalfW = hallLastLap = hallExitPos = 0;
    hOnN = hOffN = hBackN = hallOnN = hallOffN = 0;
    hallBufN = hallBufI = 0;
    hallMed = 0;
    hIn = hOut = hCenter = hOnPos = hallOnPos = 0;
    hallLastErr = 0;
    svState = svWant = 0;
    lcRaw = 0;
    lcLastMs = lcRateT0 = 0;
    lcCount = 0;
    lcRate = 0;
    lcSat = lcStream = lcSeen = lcBad = false;
    lcPrevRaw = 0;
    lcFastN = lcSameN = 0;
    svOffPend = false;
    doorTrip = false;
    lcZero = lcSum = manSum = 0;
    lcN = manN = 0;
    manEnd = 0;
    streamT = 0;
    bRes = R_NONE;
    bFast = bHold = bDry = false;
    idleN = idleK = 0;
    for (int i = 0; i < NAX; i++) hDriftOk[i] = false;
    // 문이 열린 채 켜졌으면 열렸던 것으로 본다 (닫고 RESUME)
    stopped = sw[SW_DOOR].on;
    strcpy(stopWhy, stopped ? "DOOR" : "");
    bootWdt = watchdogReboot;
    bootSaved = loaded < 0 ? 0 : loaded;
    hello(P_BOTH);
  }
  // 켜졌을 때, 그리고 USB 창이 새로 붙을 때 한 줄
  void hello(int port) {
    char nb[200];
    listBlank(nb, sizeof(nb));
    emit(port, "READY %s %s%s SAVED=%d NOCAL=%s%s%s (HELP)", FW_NAME, FW_VERSION, bootWdt ? " WDT" : "", bootSaved, nb,
         stopped ? " STOPPED=" : "", stopped ? stopWhy : "");
  }

  // ───────────── 축 ─────────────
  float posU(int i) { return (float)(ax[i].pos - zero[i]) / AXI[i].spu; }
  bool axIdle(int i) { return !ax[i].moving && !owner[i]; }

  void setEn(int g, bool on) {
    if (enOn[g] == on) return;
    enOn[g] = on;
    hal_en(g, on);
  }

  void moveSteps(int i, int32_t steps, float vU) {
    Axis& a = ax[i];
    if (!steps) return;
    setEn(AXI[i].en, true);
    if (AXI[i].en == 0) enALast = nowMs;
    a.inc = 0;
    a.sgn = steps > 0 ? 1 : -1;
    hal_dir(i, (steps > 0) != (cfg[AXI[i].kDir] > 0.5f));
    a.hz = 0;
    a.cruiseHz = fminf(fmaxf(vU * AXI[i].spu, 20.0f), AXI[i].maxHz);
    a.accHz = cfg[AXI[i].kA] * AXI[i].spu;
    a.tgt = a.pos + steps;
    a.slowSteps = 0;
    a.moving = true;  // 첫 펄스는 다음 속도 계획(≥ 1 ms 뒤)부터 — DIR · EN이 먼저 자리 잡는다
  }
  void moveRel(int i, float dU, float vU) { moveSteps(i, lroundf(dU * AXI[i].spu), vU); }
  void moveTo(int i, float U, float vU) { moveSteps(i, lroundf(U * AXI[i].spu) + zero[i] - ax[i].pos, vU); }
  void moveToPos(int i, int32_t p, float vU) { moveSteps(i, p - ax[i].pos, vU); }

  // 입력을 1 ms마다 보므로 문턱을 넘은 순간은 평균 반 틱 전이다 → 그만큼 되돌린 위치
  // 홀: 최근 5번의 가운데 값. 모터 잡음은 1~2 루프짜리 튐이라 여기서 사라진다 (원점 찾기 기준값 · 흔들림 확인에 씀)
  int hallMedian(int v) {
    hallBuf[hallBufI] = v;
    hallBufI = (hallBufI + 1) % 5;
    if (hallBufN < 5) hallBufN++;
    int t[5], n = hallBufN;
    for (int i = 0; i < n; i++) t[i] = hallBuf[i];
    for (int i = 1; i < n; i++)
      for (int j = i; j > 0 && t[j - 1] > t[j]; j--) {
        int k = t[j - 1];
        t[j - 1] = t[j];
        t[j] = k;
      }
    return t[n / 2];
  }

  int32_t lagPos(int i) { return ax[i].pos - ax[i].sgn * (int32_t)(ax[i].hz * 0.0005f); }

  void halt(int i) {  // 그 자리에서 바로
    Axis& a = ax[i];
    a.inc = 0;
    a.hz = 0;
    a.moving = false;
    a.tgt = a.pos;
  }
  void softStop(int i) {  // 가속도로 줄여서
    Axis& a = ax[i];
    if (!a.moving) return;
    int32_t d = (int32_t)(a.hz * a.hz / (2.0f * a.accHz)) + 1;
    int32_t t = a.pos + a.sgn * d;
    if ((t - a.tgt) * a.sgn < 0) a.tgt = t;
  }

  void planMotion(float dt) {
    for (int i = 0; i < NAX; i++) {
      Axis& a = ax[i];
      if (!a.moving) continue;
      int32_t rem = (a.tgt - a.pos) * a.sgn;
      if (rem <= 0) {
        a.inc = 0;
        a.hz = 0;
        a.moving = false;
        continue;
      }
      float v = a.hz;
      if (v < a.cruiseHz) v = fminf(v + a.accHz * dt, a.cruiseHz);
      else v = fmaxf(v - a.accHz * dt, a.cruiseHz);
      if (a.slowSteps > 0) {                         // 끝 구간 느리게: 구간 앞에서 slowHz까지 줄여 둠
        float over = (float)(rem - a.slowSteps);
        v = fminf(v, over <= 0 ? a.slowHz : sqrtf(a.slowHz * a.slowHz + 2.0f * a.accHz * over));
      }
      v = fminf(v, sqrtf(2.0f * a.accHz * rem));     // 남은 거리에서 멈출 수 있게
      v = fmaxf(v, fminf(VMIN_HZ, a.cruiseHz));
      a.hz = v;
      a.inc = (uint32_t)(v * INC_PER_HZ);
    }
    bool aBusy = false;
    for (int i = 0; i < NAX; i++)
      if (AXI[i].en == 0 && (ax[i].moving || owner[i])) aBusy = true;
    if (aBusy) enALast = nowMs;
    else if (enOn[0] && nowMs - enALast > (uint32_t)cfg[K_en_idle_ms]) setEn(0, false);  // 쉬는 축은 끔 (M8)
  }

  // ───────────── 작업 공통 ─────────────
  void release(Job& j) {
    j.st = 0;
    for (int i = 0; i < NAX; i++)
      if (owner[i] == &j) owner[i] = nullptr;
  }
  void done(Job& j, const char* fmt, ...) {
    char b[160];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b, sizeof(b), fmt, ap);
    va_end(ap);
    int port = j.port;
    int32_t id = j.id;
    release(j);
    reply(port, id, "%s", b);
  }
  void start(Job& j, int port, int32_t id, uint8_t st = 1) {
    j.st = st;
    j.port = port;
    j.id = id;
  }
  void abortJobs(const char* why) {
    for (int i = 0; i < NJOBS; i++)
      if (jobs[i]->st) done(*jobs[i], "ERR %s", why);
  }
  bool anyJob() {
    for (int i = 0; i < NJOBS; i++)
      if (jobs[i]->st) return true;
    return false;
  }
  bool anyMoving() {
    for (int i = 0; i < NAX; i++)
      if (ax[i].moving) return true;
    return false;
  }
  void servoOff() {
    svOffPend = true;
    if (jServo.st) svState = 0;
  }
  void servoUs(int us) {
    svOffPend = false;
    hal_servo_us(us);
  }

  // 그 자리에서 끊음. 빠르게 달리던 축이면 스텝을 잃었을 수 있어 원점을 버린다 (true = 버림)
  bool haltFast(int i) {
    bool lost = ax[i].moving && ax[i].hz > HALT_KEEP_HZ && AXI[i].sw >= 0 && homed[i];
    if (lost) homed[i] = false;
    halt(i);
    return lost;
  }
  // 달리던 축을 그 자리에서 끊음 — 스텝을 잃었을 수 있어 원점을 버린다 (레일은 다음 k3 통과에서 확인)
  void hardStop(const char* why, const char* jobWhy) {
    for (int i = 0; i < NAX; i++) {
      if (ax[i].moving && AXI[i].sw >= 0) homed[i] = false;
      halt(i);
    }
    servoOff();
    abortJobs(jobWhy);
    stopped = true;
    strncpy(stopWhy, why, sizeof(stopWhy) - 1);
    stopWhy[sizeof(stopWhy) - 1] = 0;
  }
  bool doorOpen() { return sw[SW_DOOR].on && cfg[K_door_ignore] < 0.5f; }
  bool lockOff() { return cfg[K_lock_ignore] > 0.5f; }
  bool fastOn() { return cfg[K_fast] > 0.5f; }

  // ───────────── 입력 · 안전 ─────────────
  void inputsTick() {
    if (doorTrip) {  // 3 ms 확인을 못 채운 짧은 열림이라도 코어 1이 이미 펄스를 끊었다 → 다시 달리게 두지 않는다
      if (cfg[K_door_ignore] < 0.5f && !sw[SW_DOOR].on) {
        sw[SW_DOOR].on = true;  // 바로 닫혔으면 아래에서 3 ms 뒤 EV DOOR 0
        sw[SW_DOOR].cnt = 0;
        hardStop("DOOR", "DOOR");
        setEn(0, false);
        if (cfg[K_door_rail_hold] < 0.5f) setEn(1, false);
        emit(P_BOTH, "EV DOOR 1");
      }
      doorTrip = false;  // 축을 다 세운 뒤에 내린다 (아직 열려 있으면 코어 1이 다시 올림)
    }
    for (int k = 0; k < NSW; k++) {
      bool r = hal_switch(k);
      if (r == sw[k].on) {
        sw[k].cnt = 0;
        continue;
      }
      if (++sw[k].cnt < SW_DEBOUNCE_MS) continue;
      sw[k].cnt = 0;
      sw[k].on = r;
      if (k == SW_DOOR) {
        if (cfg[K_door_ignore] > 0.5f) continue;
        if (r) {
          hardStop("DOOR", "DOOR");
          setEn(0, false);
          if (cfg[K_door_rail_hold] < 0.5f) setEn(1, false);
        }
        emit(P_BOTH, "EV DOOR %d", r ? 1 : 0);
      } else if (r) {
        // 원점 찾는 중이 아닌데 스위치가 눌림 (또는 선 빠짐) → 그 축 정지, 위치를 못 믿음
        for (int i = 0; i < NAX; i++) {
          if (AXI[i].sw != k || !ax[i].moving || owner[i] == &jHome) continue;
          if (swExpected(i)) continue;  // 클램프를 스위치 너머 열림 자리로 여는 중
          halt(i);
          homed[i] = false;
          Job* j = owner[i];
          if (j) {
            for (int m = 0; m < NAX; m++)
              if (owner[m] == j) softStop(m);
            done(*j, "ERR LIMIT %s", AXI[i].name);
          }
          emit(P_BOTH, "EV LIMIT %s", AXI[i].name);
        }
      }
    }
  }

  // 요람 0의 자석이 k3를 지날 때마다 (8칸마다) 센 위치와 비교한다.
  void hallTrack() {
    if (!hallBaseOk || !homed[AX_RAIL] || owner[AX_RAIL] == &jHome) return;
    Axis& a = ax[AX_RAIL];
    int dev = abs(hallRaw - hallBase);
    const double lap = RAIL_STEPS_PER_CELL * 8.0;
    // 잡음 한 번은 자석이 아니다: 문턱을 HALL_PERSIST번 연속 넘어야 들어감, 자리는 처음 넘은 순간 (원점 찾기와 같은 규칙)
    if (!hallIn) {
      if (dev > cfg[K_hall_on]) {
        if (hallOnN++ == 0) hallOnPos = lagPos(AX_RAIL);
      } else {
        hallOnN = 0;
      }
    }
    if (!hallIn && hallOnN >= HALL_PERSIST) {
      hallIn = true;
      hallOnN = hallOffN = 0;
      // 서 있을 때, 또는 방금 나온 자리 근처에서 다시 잡힌 것(경계의 잡음)은 비교하지 않는다
      double logical = (double)(hallOnPos + a.sgn * hallHalfW - zero[AX_RAIL]);
      int32_t m = (int32_t)llround(logical / lap);
      if (!a.moving || labs((long)(a.pos - hallExitPos)) < (long)(30.0f * SPU_RAIL)) {
        hallLastLap = m;  // 비교는 안 해도 이 바퀴의 자석은 본 것 (안 그러면 지나간 뒤 MISS로 잘못 멈춤)
        return;
      }
      double e = logical - m * lap;              // 센 값 − 실제
      float eMm = (float)(-e / SPU_RAIL);        // 알릴 때는 실제 − 센 값 (+ = 레일이 센 것보다 앞서 있음)
      hallLastErr = eMm;
      hallLastLap = m;
      if (fabsf(eMm) <= cfg[K_hall_tol]) {
        int32_t c = (int32_t)llround(e);
        zero[AX_RAIL] += c;  // 센 위치를 실제에 맞춤
        if (a.moving) a.tgt += c;
        emit(P_BOTH, "EV HALL ERR=%.2f", eMm);
      } else {
        hardStop("HALL", "HALL");
        homed[AX_RAIL] = false;
        emit(P_BOTH, "EV HALL ERR=%.2f STOP", eMm);
      }
    } else if (hallIn) {
      hallOffN = dev < cfg[K_hall_off] ? hallOffN + 1 : 0;
      if (hallOffN >= HALL_PERSIST) {
        hallIn = false;
        hallOffN = 0;
        hallExitPos = a.pos;
      }
    }
    if (a.moving && a.sgn > 0 && homed[AX_RAIL]) {  // 자석이 와야 할 자리를 지났는데 못 봄
      double logical = (double)(a.pos - zero[AX_RAIL]) - hallHalfW - 3.0 * SPU_RAIL;
      int32_t passed = (int32_t)floor(logical / lap);
      if (passed > hallLastLap) {
        hardStop("HALL", "HALL");
        homed[AX_RAIL] = false;
        emit(P_BOTH, "EV HALL MISS STOP");
      }
    }
  }

  // ───────────── 원점 ─────────────
  float homePos(int i) { return i == AX_CL ? cfg[K_cl_home] : 0.0f; }
  // 클램프는 평소 쉬는 자리 (스위치 안 눌림), 레일이 돌 때만 지나가는 자리 cl_open (12/6 박도울)
  float restPos() { return fminf(cfg[K_cl_rest], cfg[K_cl_open]); }
  float parkPos(int i) { return i == AX_X ? cfg[K_x_park] : i == AX_Z ? cfg[K_z_park] : restPos(); }
  float searchDist(int i) {
    return (i == AX_X ? cfg[K_x_max] : i == AX_Z ? cfg[K_z_max] : cfg[K_cl_home] - cfg[K_cl_min]) + 3.0f;
  }
  bool after(uint32_t t) { return (int32_t)(nowMs - t) >= 0; }

  // 스위치가 눌린 채 시작했을 때 벗어나려고 가는 최대 거리 — 클램프는 열림 자리를 스위치 너머로 둘 수 있어 그만큼 더 (12/6)
  float escDist(int i) { return i == AX_CL ? fmaxf(5.0f, cfg[K_cl_open] - cfg[K_cl_home] + 2.0f) : 5.0f; }
  // 빠르게 닿음 → 물러남 → 천천히 다시 닿음 (그 자리가 기준) → 후퇴 자리. 1 = 끝, -1 = 실패 (hWhy)
  int homeAxis(int i) {
    const AxInfo& A = AXI[i];
    Axis& a = ax[i];
    bool on = sw[A.sw].on;
    float d = A.homeDir, fast = cfg[K_home_v], slow = cfg[K_home_slow], back = cfg[K_home_back];
    switch (hPh) {
      case 0:
        hPrevHomed = homed[i];  // 원점을 잡고 있었으면 다시 찾을 때 어긋남을 잰다 (스텝을 놓쳤는지)
        hPrevZero = zero[i];
        homed[i] = false;
        if (on) {
          moveRel(i, -d * escDist(i), fast);  // 이미 눌려 있음 → 먼저 벗어남
          hPh = 1;
        } else {
          moveRel(i, d * searchDist(i), fast);
          hPh = 3;
        }
        return 0;
      case 1:
        if (!on) {
          halt(i);
          hT = nowMs + 20;
          hPh = 2;
        } else if (!a.moving) {
          snprintf(hWhy, sizeof(hWhy), "%s SWITCH (%.1f mm 물러나도 눌린 채 — 선 빠짐?)", A.name, escDist(i));
          return -1;
        }
        return 0;
      case 2:
        if (after(hT)) {
          moveRel(i, d * searchDist(i), fast);
          hPh = 3;
        }
        return 0;
      case 3:
        if (on) {
          halt(i);
          hT = nowMs + 20;
          hPh = 4;
        } else if (!a.moving) {
          snprintf(hWhy, sizeof(hWhy), "%s NOSWITCH (%.0f mm 가도 안 눌림 — 방향 · 스위치)", A.name, searchDist(i));
          return -1;
        }
        return 0;
      case 4:
        if (after(hT)) {
          moveRel(i, -d * back, fast);
          hPh = 5;
        }
        return 0;
      case 5:
        if (a.moving) return 0;
        if (on) {
          snprintf(hWhy, sizeof(hWhy), "%s SWITCH (%.1f mm 물러나도 눌린 채)", A.name, back);
          return -1;
        }
        moveRel(i, d * (back + 1.0f), slow);
        hPh = 6;
        return 0;
      case 6:
        if (on) {
          halt(i);
          if (hPrevHomed) {
            hDrift[i] = (float)(a.pos - hPrevZero) / A.spu - homePos(i);
            hDriftOk[i] = true;
          }
          zero[i] = a.pos - lroundf(homePos(i) * A.spu);
          homed[i] = true;
          hT = nowMs + 20;
          hPh = 7;
        } else if (!a.moving) {
          snprintf(hWhy, sizeof(hWhy), "%s NOSWITCH (두 번째에 안 눌림)", A.name);
          return -1;
        }
        return 0;
      case 7:
        if (after(hT)) {
          moveTo(i, parkPos(i), fast);
          hPh = 8;
        }
        return 0;
      default:
        if (a.moving) return 0;
        if (sw[A.sw].on && !swExpected(i)) {
          homed[i] = false;
          snprintf(hWhy, sizeof(hWhy), "%s PARK (후퇴 자리에서도 스위치가 눌림 — %s)", A.name,
                   i == AX_CL ? "쉬는 자리 cl_rest를 더 작게" : "후퇴 자리를 더 멀리");
          return -1;
        }
        return 1;
    }
  }

  // 자석 없는 구간에서 기준값 → 한 바퀴 안에서 자석 구간(들어감 · 나감)을 찾아 가운데 = 0 → 뒤에서 다가가 멈춤
  int homeRail() {
    Axis& a = ax[AX_RAIL];
    int h = hallRaw, hm = hallMed;  // hm = 튐을 지운 값 (기준값 · 흔들림 확인)
    switch (hPh) {
      case 0:
        homed[AX_RAIL] = false;
        hallBaseOk = false;
        hTries = 0;
        hMin = hMax = hm;
        moveRel(AX_RAIL, 25.0f, cfg[K_rail_home_v]);
        hPh = 1;
        return 0;
      case 1:
        if (hm < hMin) hMin = hm;
        if (hm > hMax) hMax = hm;
        if (a.moving) return 0;
        if (hMax - hMin < HALL_FLAT) {
          hallBase = (hMin + hMax) / 2;
          hallBaseOk = true;
          hInWin = false;
          hOnN = hOffN = 0;
          moveRel(AX_RAIL, RAIL_LAP_MM + 60.0f, cfg[K_rail_home_v]);
          hPh = 2;
        } else if (++hTries >= 4) {
          snprintf(hWhy, sizeof(hWhy), "rail HALL (값이 계속 흔들림 %d~%d)", hMin, hMax);
          return -1;
        } else {
          hMin = hMax = hm;  // 자석 근처였음 → 25 mm 더 가서 다시
          moveRel(AX_RAIL, 25.0f, cfg[K_rail_home_v]);
        }
        return 0;
      case 2: {
        if (h < hMin) hMin = h;
        if (h > hMax) hMax = h;
        int dev = abs(h - hallBase);
        // 들어감 · 나감을 같은 문턱(hall_on)에서 재야 가운데가 치우치지 않는다. hall_off는 '완전히 지나감' 확인용
        if (!hInWin) {
          if (dev > cfg[K_hall_on]) {
            if (hOnN++ == 0) hOnPos = lagPos(AX_RAIL);   // 자리는 처음 넘은 순간
            if (hOnN >= HALL_PERSIST) {
              hInWin = true;
              hOutSet = false;
              hIn = hOnPos;
              hOnN = hOffN = hBackN = 0;
            }
          } else {
            hOnN = 0;
          }
        } else if (dev >= cfg[K_hall_on]) {
          if (++hBackN >= HALL_PERSIST) hOutSet = false;   // 끝자락의 튐 한 번으로 나간 자리를 지우지 않는다
        } else {
          hBackN = 0;
          if (!hOutSet) {
            hOutSet = true;
            hOut = lagPos(AX_RAIL);
          }
        }
        if (hInWin) hOffN = dev < cfg[K_hall_off] ? hOffN + 1 : 0;
        if (hInWin && hOffN >= HALL_PERSIST) {
          if (!hOutSet) hOut = lagPos(AX_RAIL);
          float w = (hOut - hIn) / SPU_RAIL;
          if (w < 1.0f) {                 // 좁은 튐 (잡음) — 자석이 아니니 무시하고 계속 찾는다 (12/8)
            hInWin = false;
            hOnN = hOffN = 0;
            return 0;
          }
          halt(AX_RAIL);
          if (w > 40.0f) {
            snprintf(hWhy, sizeof(hWhy), "rail HALL (자석 구간 %.1f mm가 이상함)", w);
            return -1;
          }
          hCenter = (hIn + hOut) / 2;
          hallHalfW = (hOut - hIn) / 2;
          hT = nowMs + 30;
          hPh = 3;
          return 0;
        }
        if (!a.moving) {
          snprintf(hWhy, sizeof(hWhy), "rail NOHALL (한 바퀴에 자석 못 봄, 값 %d~%d)", hMin, hMax);
          return -1;
        }
        return 0;
      }
      case 3:
        if (after(hT)) {
          moveToPos(AX_RAIL, hCenter - lroundf(5.0f * SPU_RAIL), cfg[K_rail_home_v]);
          hPh = 4;
        }
        return 0;
      case 4:
        if (!a.moving) {
          moveToPos(AX_RAIL, hCenter, cfg[K_rail_home_slow]);
          hPh = 5;
        }
        return 0;
      default:
        if (a.moving) return 0;
        zero[AX_RAIL] = hCenter;
        railCell = 0;
        railTrim = 0;
        railTrimOn = false;
        homed[AX_RAIL] = true;
        hallIn = true;
        hallOnN = hallOffN = 0;
        hallExitPos = hCenter;
        hallLastLap = 0;
        hallLastErr = 0;
        return 1;
    }
  }

  void homeTick() {
    if (!jHome.st) return;
    int r = 0;
    switch (hSeq[hIdx]) {
      case HS_X: r = homeAxis(AX_X); break;
      case HS_CL: r = homeAxis(AX_CL); break;
      case HS_Z: r = homeAxis(AX_Z); break;
      case HS_ZUP:  // 레일이 돌기 전에 가장 큰 앰플 높이로
        if (hPh == 0) {
          moveTo(AX_Z, cfg[K_z_10], cfg[K_z_v]);
          hPh = 1;
        } else if (!ax[AX_Z].moving) {
          r = 1;
        }
        break;
      case HS_SERVO:
        if (hPh == 0) {
          servoUs((int)cfg[K_sv_other_us]);
          svState = 0;
          hT = nowMs + (uint32_t)cfg[K_sv_ms];
          hPh = 1;
        } else if (after(hT)) {
          svState = 2;
          if (cfg[K_sv_hold] < 0.5f) svOffPend = true;
          r = 1;
        }
        break;
      case HS_RAIL: r = homeRail(); break;
      case HS_CLPASS:  // 레일이 돌기 전에 지나가는 자리로 벌림
      case HS_CLREST:  // 레일이 다 돈 뒤 쉬는 자리로 닫음
        if (hPh == 0) {
          if (!homed[AX_CL]) {
            snprintf(hWhy, sizeof(hWhy), "cl NOTHOMED (클램프 원점부터)");
            r = -1;
            break;
          }
          moveTo(AX_CL, hSeq[hIdx] == HS_CLPASS ? cfg[K_cl_open] : restPos(), cfg[K_cl_v]);
          hPh = 1;
        } else if (!ax[AX_CL].moving) {
          if (hSeq[hIdx] == HS_CLREST && sw[SW_CL].on && !swExpected(AX_CL)) {
            homed[AX_CL] = false;
            snprintf(hWhy, sizeof(hWhy), "cl PARK (쉬는 자리에서도 스위치가 눌림 — 쉬는 자리 cl_rest를 더 작게)");
            r = -1;
          } else {
            r = 1;
          }
        }
        break;
    }
    if (r < 0) {
      for (int i = 0; i < NAX; i++)
        if (owner[i] == &jHome) halt(i);
      done(jHome, "ERR HOME %s", hWhy);
    } else if (r > 0) {
      hIdx++;
      hPh = 0;
      if (hIdx >= hN) {
        char dr[64] = "";  // 원점을 잡고 있던 축: 스텝을 놓쳤으면 0에서 벗어남 (빠르게 돌린 뒤 확인, 12/8)
        for (int i = 0; i < NAX; i++)
          if (hDriftOk[i]) snprintf(dr + strlen(dr), sizeof(dr) - strlen(dr), " DRIFT_%c%s=%+.2f", toupper(AXI[i].name[0]), i == AX_CL ? "L" : "", hDrift[i]);
        if (homed[AX_RAIL] && hSeq[hN - 1] == HS_RAIL)
          done(jHome, "OK HOME HALLW=%.1f HALLBASE=%d%s", 2.0f * hallHalfW / SPU_RAIL, hallBase, dr);
        else
          done(jHome, "OK HOME%s", dr);
      }
    }
  }

  // ───────────── 작업 한 걸음씩 ─────────────
  void jobsTick() {
    homeTick();
    railTick();
    if (jZset.st && !ax[AX_Z].moving) done(jZset, "OK ZSET Z=%.2f", posU(AX_Z));
    if (jAlign.st && !ax[AX_ROT].moving) done(jAlign, "OK ALIGN");
    if (jServo.st && after(svT)) {
      svState = svWant;
      if (cfg[K_sv_hold] < 0.5f) svOffPend = true;
      done(jServo, "OK SERVO");
    }
    for (int i = 0; i < NAX; i++)
      if (jMove[i].st && !ax[i].moving) done(jMove[i], "OK %s %s=%.3f", mName[i], AXI[i].name, posU(i));
    breakTick();
  }

  // RAIL = 클램프를 지나가는 자리로 벌림 → 레일 → 쉬는 자리로 닫음 (평소엔 벌려 두지 않음, 12/6 박도울)
  enum { RJ_OPEN = 1, RJ_MOVE, RJ_CLOSE };
  void railTick() {
    switch (jRail.st) {
      case RJ_OPEN:
        if (ax[AX_CL].moving) return;
        railMove();
        jRail.st = RJ_MOVE;
        return;
      case RJ_MOVE:
        if (ax[AX_RAIL].moving) return;
        if (owner[AX_CL] == &jRail && !fastOn()) {  // 빠른 모드: 지나가는 자리 그대로 두고 BREAK가 거기서 잡음
          moveTo(AX_CL, restPos(), cfg[K_cl_v]);
          jRail.st = RJ_CLOSE;
          return;
        }
        break;
      case RJ_CLOSE:
        if (ax[AX_CL].moving) return;
        break;
      default: return;
    }
    if (railTrimOn) done(jRail, "OK RAIL CELL=%ld CRADLE=%d TRIM=%.2f", (long)railCell, refCradle(), railTrim / SPU_RAIL);
    else done(jRail, "OK RAIL CELL=%ld CRADLE=%d", (long)railCell, refCradle());
  }

  // ───────────── 파단 (③-B 10절) ─────────────
  // ── 끌림 표 ──
  float dPush(int si) { return cfg[KD[si]] > 0 ? cfg[KD[si]] : cfg[K_d_max]; }
  static float dragAt(const DragTab& t, float x) {  // x 자리의 끌림 (칸 사이는 곧게, 밖은 끝 값)
    float u = (x - t.x0) / t.dx;
    if (u <= 0) return t.f[0] * 0.01f;
    if (u >= t.n - 1) return t.f[t.n - 1] * 0.01f;
    int k = (int)u;
    float a = u - k;
    return (t.f[k] * (1 - a) + t.f[k + 1] * a) * 0.01f;
  }
  // xs에서 멈춰 영점을 잡았을 때 그 영점이 표의 어느 값에 해당하나
  static float dragRef(const DragTab& t, float xs) {
    if (fabsf(xs - t.tareX) <= 0.05f) return 0;
    if (!isnan(t.stopX) && fabsf(xs - t.stopX) <= 0.05f) return t.stopF;
    return dragAt(t, xs);
  }
  void dragSetup(int si, float xs, float end, int passes) {
    float stop = blank(KXT[si]) ? NAN : cfg[KXT[si]] - cfg[K_x_pre];
    if (!isnan(stop) && (stop < xs + 0.3f || stop > end - 0.3f)) stop = NAN;
    float dx = fmaxf(0.2f, (end - xs) / (DRAG_N - 1));
    float x0 = isnan(stop) ? xs : stop - floorf((stop - xs) / dx + 1e-3f) * dx;  // 멈춤 자리가 칸 가운데에 오게
    dNew.x0 = x0;
    dNew.dx = dx;
    dNew.tareX = xs;
    dNew.stopX = stop;
    dNew.stopF = NAN;
    int n = (int)floorf((end - x0) / dx + 1e-3f) + 1;
    dNew.n = (uint16_t)(n > DRAG_N ? DRAG_N : n);
    dNew.passes = 0;
    dNew.pad = 0;
    bStopBin = isnan(stop) ? 0 : (int)lroundf((stop - x0) / dx);
    for (int k = 0; k < DRAG_N; k++) {
      tSum[k] = tSq[k] = 0;
      tN[k] = 0;
      dNew.f[k] = 0;
    }
    bPasses = passes;
    bPass = 0;
    bPhase = 0;
    bStopAcc = 0;
  }
  void dragAdd(float x, float F) {
    int k = (int)lroundf((x - dNew.x0) / dNew.dx);
    if (k < 0 || k >= dNew.n) return;
    // 멈춤 자리 칸부터는 다시 출발한 뒤 (BREAK와 같은 상태)의 값만
    if (!isnan(dNew.stopX) && (bPhase == 1 ? k >= bStopBin : k < bStopBin)) return;
    pSum[k] += F;
    pCnt[k]++;
  }
  // 0 = 됨 · R_DRAGNONE = 샘플 모자람 · R_DRAGFLAT = 표가 평평 (X가 안 움직였을 것)
  uint8_t dragFinish() {
    int last = -1, filled = 0;
    float minF = 1e9f;
    bSpread = 0;
    bMaxF = -1e9f;
    bMaxX = 0;
    for (int k = 0; k < dNew.n; k++) {
      if (!tN[k]) continue;
      float mu = tSum[k] / tN[k];
      if (tN[k] > 1) bSpread = fmaxf(bSpread, sqrtf(fmaxf(0.0f, tSq[k] / tN[k] - mu * mu)));
      minF = fminf(minF, mu);
      if (mu > bMaxF) {
        bMaxF = mu;
        bMaxX = dNew.x0 + k * dNew.dx;
      }
      dNew.f[k] = (int16_t)lroundf(fminf(fmaxf(mu, -300.0f), 300.0f) * 100);
      for (int j = last < 0 ? 0 : last + 1; j < k; j++)  // 빈 칸: 양쪽 사이를 곧게 (앞쪽 끝은 첫 값)
        dNew.f[j] = last < 0 ? dNew.f[k] : (int16_t)(dNew.f[last] + (dNew.f[k] - dNew.f[last]) * (j - last) / (k - last));
      last = k;
      filled++;
    }
    if (filled < 2) return R_DRAGNONE;
    if (bMaxF - minF < 1.0f) return R_DRAGFLAT;  // 12/6 기계는 어느 크기든 6 N 넘게 오르내림
    for (int j = last + 1; j < dNew.n; j++) dNew.f[j] = dNew.f[last];
    dNew.stopF = isnan(dNew.stopX) ? NAN : (float)(bStopAcc / bPasses);
    dNew.passes = (uint8_t)bPasses;
    return 0;
  }
  void dragPassEnd() {
    for (int k = 0; k < dNew.n; k++)
      if (pCnt[k]) {
        float mu = pSum[k] / pCnt[k];
        tSum[k] += mu;
        tSq[k] += mu * mu;
        tN[k]++;
      }
    if (++bPass < bPasses) {  // 다음 회차: 영점 자리로 돌아가 영점부터
      bPhase = 0;
      bTareOn = bWaiting = false;
      moveTo(AX_X, dNew.tareX, cfg[K_x_v]);
      jBreak.st = B_CLOSE;
      return;
    }
    uint8_t e = dragFinish();
    startBack(e ? e : R_DRAG);
  }

  // planMotion과 같은 규칙 (1 ms마다 가속 · 남은 거리에서 멈출 수 있게 · 최저 속도)으로 steps만큼 가는 데 걸리는 시간 (s).
  // slowSteps 안에서는 slowHz까지 (클램프 닫힘 끝). reach ≥ 0이면 그 스텝까지 가는 시간
  static float predictS(float steps, float cruiseHz, float accHz, float slowSteps, float slowHz, float reach) {
    float pos = 0, v = 0, cr = cruiseHz;
    int t = 0;
    while (t < 20000) {
      float rem = steps - pos;
      if (rem <= 0.5f || (reach >= 0 && pos >= reach)) break;
      if (slowSteps > 0 && rem <= slowSteps) cr = fminf(cr, slowHz);
      if (v < cr) v = fminf(v + accHz * 0.001f, cr);
      else v = fmaxf(v - accHz * 0.001f, cr);
      v = fminf(v, sqrtf(2.0f * accHz * rem));
      v = fmaxf(v, fminf(VMIN_HZ, cr));
      pos += v * 0.001f;
      t++;
    }
    return t * 0.001f;
  }
  // 빠른 BREAK: 클램프가 다 잡는 시각에 맞춰 X가 출발할 시각을 정한다 — 잡기가 끝나고 FAST_LEAD_MS 뒤에
  // X가 기다림 자리 앞 감속 시작점을 지나게 (그때 목표를 끝으로 바꾸니 안 줄이고 닿음)
  void planFast() {
    Axis& c = ax[AX_CL];
    float tCl = c.moving ? predictS(fabsf((float)(c.tgt - c.pos)), c.cruiseHz, c.accHz, cfg[K_cl_slow_mm] * SPU_CL, cfg[K_cl_slow_v] * SPU_CL, -1) : 0;
    float v = fminf(cfg[K_x_fast_v] * SPU_X, MAX_HZ_X), acc = cfg[K_x_a] * SPU_X;
    float x0 = posU(AX_X);
    float dec = (cfg[KXT[bSize]] - FAST_HOLD_MM - x0) * SPU_X - v * v / (2.0f * acc);
    float tX = dec > 0 ? predictS((bEnd - x0) * SPU_X, v, acc, 0, 0, dec) : 0;
    float wait = tCl + FAST_LEAD_MS * 0.001f - tX;
    bXGoMs = nowMs + (uint32_t)(wait > 0 ? wait * 1000.0f : 0);
    bHold = false;
  }

  // 끌림 표대로라면 e만큼 올라야 하는데 로드셀이 m밖에 안 따라옴 → X가 안 움직임 (드라이버 잠김, Q-98)
  bool xStuck(float e, float m, float x) {
    if (e >= XSTUCK_MIN_N && m < XSTUCK_RATIO * e) {
      if (++bStuckN == 1) bStuckX = x;
      return bStuckN >= XSTUCK_N || (bFast && bStuckN >= 2 && x - bStuckX >= XSTUCK_MM);
    }
    bStuckN = 0;
    return false;
  }

  void startPush() {
    float rate = lcRate > 1.0f ? lcRate : 10.0f;
    float v = bProbe ? cfg[K_x_probe_v] : cfg[K_x_push_v];
    // 80 Hz 보드는 그대로. 개조 안 한 10 Hz 보드면 x_push_v10 (2 mm/s = 샘플 사이 0.2 mm, 2차 D-95)까지만,
    // 10 Hz보다도 느리면 샘플 사이 거리가 0.2 mm를 넘지 않게 비례해서 더 줄인다
    if (rate < 40.0f) v = fminf(v, cfg[K_x_push_v10] * fminf(1.0f, rate / 10.0f));
    if (bFast) v = cfg[K_x_fast_v];  // 빠른 모드: 힘으로 판정하지 않으니 로드셀 샘플률에 안 묶음 (늘 끝까지)
    bLcTimeout = (uint32_t)fmaxf(100.0f, 4000.0f / rate);
    lcLastMs = nowMs;
    jBreak.st = B_PUSH;
    if (bDrag) {  // BREAK와 같은 속도로: 영점 → (BREAK 영점 자리에서 멈춤) → 끝
      if (bPhase == 0) {
        bStartX = posU(AX_X);
        bT0 = nowMs;
        bLastF = 0;
        for (int k = 0; k < DRAG_N; k++) {
          pSum[k] = 0;
          pCnt[k] = 0;
        }
        bPhase = isnan(dNew.stopX) ? 2 : 1;
      } else {
        bPhase = 2;
      }
      moveTo(AX_X, bPhase == 1 ? dNew.stopX : bEnd, v);
      return;
    }
    det = BreakDetector(cfg[K_f_max], cfg[K_f_min], cfg[K_f_drop], (int)cfg[K_f_confirm]);
    bTouched = false;
    bStartX = posU(AX_X);
    bTouchX = bStartX;
    bT0 = nowMs;
    bPeak = bLastF = 0;
    bSeenX = NAN;
    bStuckN = 0;
    bRef = bComp ? dragRef(dTab[bSize], bStartX) : 0;
    if (bFast) {  // 잡기가 덜 끝났으면 기다림 자리까지만 (끝나는 순간 목표를 끝으로 바꿈)
      bHold = ax[AX_CL].moving;
      moveTo(AX_X, bHold ? cfg[KXT[bSize]] - FAST_HOLD_MM : bEnd, v);
      return;
    }
    moveTo(AX_X, bEnd, v);
  }
  void startBack(uint8_t res) {
    bRes = res;
    bEndX = posU(AX_X);
    if (res == R_OK) emit(P_BOTH, "EV BREAK F=%.1f X=%.2f", bPeak, bTouched ? bEndX - bTouchX : 0.0f);
    else if (res == R_POS) emit(P_BOTH, "EV BREAK POS F=%.1f", bPeak);
    else if (res == R_FMAX) emit(P_BOTH, "EV NOBREAK F=%.1f FMAX", bLastF);
    else if (res == R_LIMIT) emit(P_BOTH, "EV NOBREAK F=%.1f LIMIT", bPeak);
    else if (res == R_EARLY) emit(P_BOTH, "EV TOUCH EARLY F=%.1f X=%.2f", bLastF, bEndX);
    else if (res == R_LOADCELL || res == R_SIGN) emit(P_BOTH, "EV LOADCELL");
    else if (res == R_XSTUCK) emit(P_BOTH, "EV XSTUCK");
    bXLost = haltFast(AX_X);  // 파단 속도(2.5 mm/s)에서는 그대로, 빠른 접근 중이면 원점을 버림
    if (ax[AX_CL].moving) halt(AX_CL);
    moveTo(AX_X, cfg[K_x_park], cfg[K_x_v]);
    bool open = (bFast && res == R_POS) || (bDry && res == R_DRY && fastOn());
    moveTo(AX_CL, open ? cfg[K_cl_open] : restPos(), cfg[K_cl_v]);  // 빠른 모드: 다음 RAIL이 벌릴 필요 없게 (C)
    jBreak.st = B_BACK;
  }
  void breakSample(long raw) {
    if (bDry) return;  // 시험 순환은 로드셀을 쓰지 않는다 (밀지 않음)
    if (lcBad && (jBreak.st == B_CLOSE || jBreak.st == B_PUSH || jBreak.st == B_DSTOP)) return startBack(R_LOADCELL);
    if (jBreak.st == B_CLOSE) {
      if (ax[AX_X].moving) {  // 빠르게 다가가는 중인데 벌써 힘이 걸림 = 닿는 위치가 틀림
        if (bDrag) return;    // DRAG는 앰플이 없고 되돌아가는 길도 지난다
        // 표가 없으면 닿는 위치 EARLY_WIN_MM 앞부터만 (x 3~7 끌림 봉우리 4.95 N + 후퇴 뒤 영점 −0.5 N이 5 N을 넘음, 12/6)
        if (!bComp && !bProbe && posU(AX_X) < cfg[KXT[bSize]] - EARLY_WIN_MM) return;
        bLastF = (float)((raw - bBase) / cfg[K_lc_cpn]);
        if (bComp) {
          float e = dragAt(dTab[bSize], posU(AX_X)) - dragRef(dTab[bSize], bBaseX);
          if (xStuck(e, bLastF, posU(AX_X))) return startBack(R_XSTUCK);
          bLastF -= e;
        }
        if (fabsf(bLastF) > EARLY_TOUCH_N) return startBack(R_EARLY);
      } else if (bTareOn) {
        bTareSum += raw;
        bTareN++;
      }
    } else if (jBreak.st == B_DSTOP) {
      bStopSum += (raw - bTare) / cfg[K_lc_cpn];
      bStopN++;
    } else if (jBreak.st == B_PUSH) {
      float Fr = (float)((raw - bTare) / cfg[K_lc_cpn]);  // 로드셀이 실제로 받는 힘 (영점 기준)
      float x = posU(AX_X);
      // 빠른 모드: 10 Hz 샘플은 그 동안의 평균이라 반 샘플만큼 (10 mm/s면 0.45 mm) 뒤의 힘 → 끌림 표는 그 자리에서 읽음
      float xd = bFast ? x - ax[AX_X].hz / SPU_X * 0.5f / fmaxf(lcRate, 5.0f) : x;
      float F = bComp ? Fr - (dragAt(dTab[bSize], xd) - bRef) : Fr;  // 끌림을 뺀 힘 = 앰플이 받는 힘
      if (cfg[K_fstream] > 0.5f) {
        int p = jBreak.port == P_UART ? P_BOTH : jBreak.port;
        if (bComp) emit(p, "FORCE %lu,%.2f,%.3f,%.2f", (unsigned long)(nowMs - bT0), F, x - bStartX, Fr);
        else emit(p, "FORCE %lu,%.2f,%.3f", (unsigned long)(nowMs - bT0), F, x - bStartX);
      }
      bLastF = F;
      if (lcSat) return startBack(R_LOADCELL);
      if (bDrag) {
        if (Fr < -3.0f) return startBack(R_SIGN);
        if (Fr >= fminf(DRAG_MAX_N, cfg[K_f_max])) return startBack(R_DRAGMAX);
        dragAdd(x, Fr);
        return;
      }
      if (bComp && xStuck(dragAt(dTab[bSize], xd) - bRef, Fr, x)) return startBack(R_XSTUCK);
      if (Fr >= cfg[K_f_max]) {  // 한계는 실제로 받는 힘으로
        bLastF = Fr;
        return startBack(R_FMAX);
      }
      if (bFast && x < cfg[KXT[bSize]] - cfg[K_x_pre]) {  // 빠른 모드의 다가가는 몫: 보통 BREAK의 빠른 접근과 같은 검사 (먼저 닿음)
        if ((bComp || x >= cfg[KXT[bSize]] - EARLY_WIN_MM) && fabsf(F) > EARLY_TOUCH_N) return startBack(R_EARLY);
        return;
      }
      if (F < -3.0f) return startBack(bFast && bComp && bStuckN > 0 ? R_XSTUCK : R_SIGN);  // 빠르면 안 돎이 음수로 먼저 보일 수 있음
      if (!bTouched && F >= cfg[K_f_touch]) {
        bTouched = true;
        bTouchX = x;
      }
      if (bProbe) {  // 닿는 위치만 재고 물러남
        if (bTouched) startBack(R_PROBE);
        return;
      }
      // 닿는 위치보다 BRK_GATE_MM 앞부터만 파단을 본다 (그 앞에서 끌림 표 오차가 만든 봉우리를 파단으로 보지 않게)
      if (x < cfg[KXT[bSize]] - BRK_GATE_MM) return;
      BreakDetector::Result r = det.update(F);
      bPeak = det.peak();
      if (r == BreakDetector::BROKE) {
        if (cfg[K_brk_pos] > 1.5f || bFast) {  // 2 · 빠른 모드 = 기록만 하고 끝까지
          if (isnan(bSeenX)) bSeenX = x;
        } else {
          startBack(R_OK);
        }
      } else if (r == BreakDetector::NOBREAK) {
        startBack(R_FMAX);
      }
    }
  }
  void breakTick() {
    Axis& x = ax[AX_X];
    Axis& c = ax[AX_CL];
    // 닫힘 끝은 느리게 — 빠른 모드는 클램프가 닫히는 중에 X가 출발 (B_PUSH)하니 거기서도
    if ((jBreak.st == B_CLOSE || (bFast && jBreak.st == B_PUSH)) && c.moving &&
        fabsf((float)(c.tgt - c.pos)) <= cfg[K_cl_slow_mm] * SPU_CL)
      c.cruiseHz = fminf(c.cruiseHz, cfg[K_cl_slow_v] * SPU_CL);
    switch (jBreak.st) {
      case B_CLOSE:
        if (bDry) {  // 시험 순환: 잡고 닿기 직전 자리에 선 것을 잠깐 보인 뒤 물러남 (영점 · 밀기 없음)
          if (x.moving || c.moving) break;
          if (!bWaiting) {
            bWaiting = true;
            bWaitT = nowMs + DRY_HOLD_MS;
          } else if (after(bWaitT)) {
            startBack(R_DRY);
          }
          break;
        }
        if (bFast) {  // X는 후퇴 자리에 선 채 출발 시각을 기다림. 영점은 서 있는 동안 모인 샘플로
          if (!after(bXGoMs)) break;
          if (idleN < TARE_SAMPLES) {  // 방금 섰으면 샘플이 모일 때까지 (10 Hz면 0.8초)
            if (!bWaiting) {
              bWaiting = true;
              bWaitT = nowMs + 1500;
            } else if (after(bWaitT)) {
              startBack(R_LOADCELL);
            }
            break;
          }
          double s = 0;
          for (int k = 0; k < idleN; k++) s += idleBuf[k];
          bTare = s / idleN;
          startPush();
          break;
        }
        if (!x.moving && !bTareOn) {  // X가 닿기 직전 자리에 멈춘 동안 영점을 잡는다
          bTareOn = true;
          bTareSum = 0;
          bTareN = 0;
        }
        if (!x.moving && !c.moving) {
          if (bTareN >= TARE_SAMPLES) {
            bTare = bTareSum / bTareN;
            startPush();
          } else if (!bWaiting) {
            bWaiting = true;
            bWaitT = nowMs + 1000;
          } else if (after(bWaitT)) {
            startBack(R_LOADCELL);
          }
        }
        break;
      case B_PUSH:
        if (bFast && bHold && !c.moving) {  // 잡기가 끝남 → 기다림 자리 대신 끝까지 (달리던 그대로 이어 감)
          bHold = false;
          if (x.moving) x.tgt = lroundf(bEnd * SPU_X) + zero[AX_X];
          else moveTo(AX_X, bEnd, cfg[K_x_fast_v]);
          break;
        }
        if (!x.moving) {
          if (bFast && bHold) {  // 기다림 자리에서 잡기가 끝나길 기다림
            if (nowMs - lcLastMs > bLcTimeout) startBack(R_LOADCELL);
            break;
          }
          if (bDrag) {
            if (bPhase == 1) {  // BREAK가 영점을 잡는 자리: 멈춘 채 같은 수의 샘플을 잰다
              bStopSum = 0;
              bStopN = 0;
              bWaitT = nowMs + (uint32_t)fmaxf(1500.0f, 2000.0f * TARE_SAMPLES / fmaxf(lcRate, 1.0f));
              jBreak.st = B_DSTOP;
            } else {
              dragPassEnd();
            }
          } else if (bProbe) {
            startBack(R_NOTOUCH);
          } else {
            startBack((cfg[K_brk_pos] > 0.5f || bFast) && !bClip ? R_POS : R_LIMIT);
          }
        } else if (nowMs - lcLastMs > bLcTimeout) {
          startBack(R_LOADCELL);
        }
        break;
      case B_DSTOP:
        if (bStopN >= TARE_SAMPLES) {
          bStopAcc += bStopSum / bStopN;
          startPush();
        } else if (after(bWaitT)) {
          startBack(R_LOADCELL);
        }
        break;
      case B_BACK: {
        if (x.moving || c.moving) break;
        int sz = SIZES[bSize];
        const char* lost = bXLost ? " (빠르게 달리다 끊어 X 원점을 버림 → HOME x)" : "";
        float fromT = bTouched ? bEndX - bTouchX : bEndX - cfg[KXT[bSize]];
        if (bRes == R_OK) done(jBreak, "OK BREAK F=%.1f X=%.2f", bPeak, bTouched ? bEndX - bTouchX : 0.0f);
        else if (bRes == R_DRY) done(jBreak, "OK BREAK DRY X=%.2f", bEndX);
        else if (bRes == R_POS) {
          char seen[16];
          if (isnan(bSeenX)) strcpy(seen, "-");
          else snprintf(seen, sizeof(seen), "%.2f", bSeenX);
          done(jBreak, "OK BREAK POS F=%.1f X=%.2f TOUCH=%d SEEN=%s", bPeak, fromT, bTouched ? 1 : 0, seen);
        } else if (bRes == R_FMAX) done(jBreak, "ERR NOBREAK FMAX F=%.1f%s", bLastF, lost);
        else if (bRes == R_LIMIT) {
          if (bClip) done(jBreak, "ERR NOBREAK LIMIT F=%.1f (x_touch_%d + d가 x_max %.2f를 넘어 정한 거리를 못 감 — d_%d를 줄이기)", bPeak, sz, cfg[K_x_max], sz);
          else done(jBreak, "ERR NOBREAK LIMIT F=%.1f", bPeak);
        } else if (bRes == R_SIGN) {
          if (bComp) done(jBreak, "ERR LOADCELL SIGN (끌림을 뺀 힘이 −3 N 밑 — 끌림 표가 지금과 다름: DRAG %d 다시. 아니면 lc_cpn 부호)", sz);
          else done(jBreak, "ERR LOADCELL SIGN (밀었는데 힘이 음수 — lc_cpn 부호를 반대로)%s", lost);
        } else if (bRes == R_EARLY)
          done(jBreak, "ERR TOUCH EARLY F=%.1f X=%.2f (x_touch보다 먼저 닿음 — PROBE로 다시 재기%s%s)", bLastF, bEndX,
               bXLost ? ", 빠르게 끊어 X 원점을 버림 → HOME x" : "", bComp ? "" : " · 끌림이면 DRAG");
        else if (bRes == R_PROBE) done(jBreak, "OK PROBE X=%.2f (넣으려면 SET x_touch_%d %.2f)", bTouchX, sz, bTouchX);
        else if (bRes == R_NOTOUCH) done(jBreak, "ERR PROBE NOTOUCH (X %.1f까지 가도 안 닿음 — 앰플 · x_max)", bEndX);
        else if (bRes == R_DRAG) {
          dTab[bSize] = dNew;
          char st[24];
          if (isnan(dNew.stopX)) strcpy(st, "-");
          else snprintf(st, sizeof(st), "%.2f/%.2f", dNew.stopX, dNew.stopF);
          done(jBreak, "OK DRAG %d N=%d X=%.2f~%.2f STOP=%s MAX=%.1f@%.2f SPREAD=%.2f (SAVE 해야 남음)", sz, bPasses, dNew.x0,
               dNew.x0 + (dNew.n - 1) * dNew.dx, st, bMaxF, bMaxX, bSpread);
        } else if (bRes == R_DRAGMAX)
          done(jBreak, "ERR DRAG FMAX F=%.1f X=%.2f (앰플이 있거나 걸림 — 표는 그대로)", bLastF, bEndX);
        else if (bRes == R_DRAGNONE) done(jBreak, "ERR DRAG NODATA (로드셀 샘플이 모자람 — 표는 그대로)");
        else if (bRes == R_DRAGFLAT) {
          homed[AX_X] = false;
          done(jBreak, "ERR DRAG FLAT (힘이 1 N도 안 변함 — X가 안 움직인 듯. 12 V까지 껐다 켜고 HOME x, 표는 그대로)");
        } else if (bRes == R_XSTUCK) {
          homed[AX_X] = false;
          done(jBreak, "ERR XSTUCK X=%.2f (힘이 끌림 표를 안 따라옴 — X가 안 움직인 듯. 12 V까지 껐다 켜고 HOME x)", bEndX);
        }
        else done(jBreak, "ERR LOADCELL%s", lost);
        break;
      }
    }
  }

  // ───────────── 로드셀 · 흘려 보기 ─────────────
  void lcPoll() {
    if (!hal_lc_ready()) return;
    long raw = hal_lc_read();
    // HX711은 10 또는 80 Hz다. 5 ms보다 빨리 오거나 같은 값이 이어지면 선이 빠졌거나 DT가 눌린 것
    if (lcSeen && nowMs - lcLastMs < LC_MIN_PERIOD_MS) { if (lcFastN < 255) lcFastN++; } else lcFastN = 0;
    if (lcSeen && raw == lcPrevRaw) { if (lcSameN < 255) lcSameN++; } else lcSameN = 0;
    lcPrevRaw = raw;
    lcBad = lcFastN >= LC_FAST_N || lcSameN >= LC_SAME_N;
    lcRaw = raw;
    lcLastMs = nowMs;
    lcSeen = true;
    lcCount++;
    lcSat = labs(raw) >= LC_SATURATED;
    if (ax[AX_X].moving || ax[AX_Z].moving) idleN = idleK = 0;  // 빠른 모드 영점: X · Z가 서 있는 동안의 최근 샘플만
    else {
      idleBuf[idleK] = raw;
      idleK = (uint8_t)((idleK + 1) % TARE_SAMPLES);
      if (idleN < TARE_SAMPLES) idleN++;
    }
    if (lcStream) {
      lcSum += raw;
      lcN++;
    }
    if (manEnd) {
      manSum += raw;
      manN++;
    }
    breakSample(raw);
    // 손으로 X를 앞으로 보내는 중: 힘 한계에서 멈춤
    if (jMove[AX_X].st && mGuard && ax[AX_X].moving && ax[AX_X].sgn > 0) {
      float F = (float)((raw - mBase) / cfg[K_lc_cpn]);
      float lim = blank(K_f_max) ? 20.0f : cfg[K_f_max];
      if (lcBad || lcSat) {
        haltFast(AX_X);
        done(jMove[AX_X], "ERR LOADCELL x=%.3f (미는 중 로드셀 값이 굳음 · 끝값)", posU(AX_X));
      } else if (fabsf(F) >= lim) {
        bool lost = haltFast(AX_X);
        done(jMove[AX_X], "ERR FORCE F=%.1f x=%.3f (힘 한계에서 멈춤%s)", F, posU(AX_X), lost ? " — 빠르게 끊어 X 원점을 버림, HOME x" : "");
      }
    }
  }
  bool lcAlive() { return lcSeen && nowMs - lcLastMs < 500 && !lcSat && !lcBad && lcRate >= 5.0f && lcRate <= LC_MAX_RATE; }
  float lcForce(double raw) { return blank(K_lc_cpn) ? NAN : (float)((raw - lcZero) / cfg[K_lc_cpn]); }

  void streamsTick() {
    if (nowMs - lcRateT0 >= 1000) {
      lcRate = lcCount * 1000.0f / (nowMs - lcRateT0);
      lcCount = 0;
      lcRateT0 = nowMs;
    }
    if (manEnd && after(manEnd)) {
      manEnd = 0;
      if (manN < 3) reply(manPort, manId, "ERR LOADCELL (값이 안 옴 — DT GP15 · SCK GP16 · 3V3 · GND)");
      else {
        lcZero = manSum / manN;
        reply(manPort, manId, "OK TARE %.0f (샘플 %d)", lcZero, manN);
      }
    }
    if (nowMs - streamT < 200) return;
    streamT = nowMs;
    if (lcStream) {
      if (!lcN) emit(P_USB, "LC 값이 안 옴");
      else {
        double r = lcSum / lcN;
        if (blank(K_lc_cpn)) emit(P_USB, "LC raw=%.0f d=%+.0f rate=%.0f%s", r, r - lcZero, lcRate, lcSat ? " SATURATED" : "");
        else emit(P_USB, "LC raw=%.0f F=%.2f rate=%.0f%s", r, lcForce(r), lcRate, lcSat ? " SATURATED" : "");
      }
      lcSum = 0;
      lcN = 0;
    }
    if (hallStream) {
      int base = hallBaseOk ? hallBase : hallStreamBase;
      emit(P_USB, "HALL raw=%d dev=%+d base=%d%s", hallRaw, hallRaw - base, base, hallIn ? " IN" : "");
    }
  }

  // ───────────── 매번 부르는 것 ─────────────
  void poll(uint32_t nowUs, uint32_t ms) {
    nowMs = ms;
    if (!started) {
      started = true;
      lastUs = nowUs;
      lcRateT0 = ms;
    }
    lcPoll();
    uint32_t el = nowUs - lastUs;
    if (el < 1000) return;
    lastUs = nowUs;
    if (el > loopMaxUs) loopMaxUs = el;
    float dt = fminf(el * 1e-6f, 0.01f);
    inputsTick();
    hallRaw = hal_hall();
    hallMed = hallMedian(hallRaw);
    jobsTick();
    hallTrack();
    planMotion(dt);
    streamsTick();
    if (svOffPend && !anyMoving()) {  // 축이 다 멈춘 뒤에만 (hal_servo_off는 최대 20 ms 걸린다)
      svOffPend = false;
      hal_servo_off();
    }
  }

  // ───────────── 명령 ─────────────
  static bool num(const char* s, float& v) {
    if (!s || !*s) return false;
    char* e;
    v = strtof(s, &e);
    return *e == 0 && !isnan(v) && !isinf(v);
  }
  static int sizeIdx(const char* s) {
    float v;
    if (!num(s, v)) return -1;
    for (int i = 0; i < 4; i++)
      if (v == SIZES[i]) return i;
    return -1;
  }
  int findAxis(const char* s) {
    for (int i = 0; i < NAX; i++)
      if (!strcmp(s, AXI[i].name)) return i;
    return -1;
  }
  // 움직이는 명령의 공통 조건. false면 이미 답했다.
  bool canMove(int port, int32_t id) {
    if (stopped) {
      reply(port, id, "ERR STOPPED %s (RESUME 먼저)", stopWhy);
      return false;
    }
    if (doorOpen()) {
      reply(port, id, "ERR LOCK DOOR");
      return false;
    }
    return true;
  }
  bool needCal(int port, int32_t id, int k) {
    if (!blank(k)) return true;
    reply(port, id, "ERR NOCAL %s (SET %s <값>)", CFG[k].name, CFG[k].name);
    return false;
  }
  bool needHomed(int port, int32_t id, int i) {
    if (homed[i]) return true;
    reply(port, id, "ERR NOTHOMED %s", AXI[i].name);
    return false;
  }
  bool needIdle(int port, int32_t id, int i) {
    if (axIdle(i)) return true;
    reply(port, id, "ERR BUSY %s", AXI[i].name);
    return false;
  }
  // 클램프는 지나가는 자리 (cl_open)를 스위치가 눌리는 곳 (cl_home)보다 더 열 수 있다 — 앰플이 옆으로 들어가게 (12/6).
  // 쉬는 자리보다 더 벌렸고 cl_home − CL_SW_ZONE 이상일 때만 눌린 스위치가 정상. 쉬는 자리에서 눌리면 선 빠짐 · 위치 어긋남.
  bool swExpected(int i) {
    return i == AX_CL && homed[i] && posU(i) > restPos() + POS_TOL && posU(i) >= cfg[K_cl_home] - CL_SW_ZONE;
  }
  // 원점을 잡은 축인데 스위치가 눌려 있음 = 선이 빠졌거나 위치가 어긋남
  bool switchClear(int port, int32_t id, int i) {
    if (AXI[i].sw < 0 || !homed[i] || !sw[AXI[i].sw].on || swExpected(i)) return true;
    homed[i] = false;
    reply(port, id, "ERR LIMIT %s (원점 스위치가 눌려 있음 — 선 · HOME)", AXI[i].name);
    return false;
  }
  bool xBack() { return homed[AX_X] && axIdle(AX_X) && posU(AX_X) <= cfg[K_x_park] + POS_TOL; }
  // clFree = 앰플을 잡지 않음 (쉬는 자리 이상) — Z · 서보 · 깨기 시작. clPass = 지나가는 자리 — 레일을 손으로 돌릴 때
  bool clFree() { return homed[AX_CL] && axIdle(AX_CL) && posU(AX_CL) >= restPos() - POS_TOL; }
  bool clPass() { return homed[AX_CL] && axIdle(AX_CL) && posU(AX_CL) >= cfg[K_cl_open] - POS_TOL; }
  bool zAtLeast(float h) { return homed[AX_Z] && axIdle(AX_Z) && posU(AX_Z) >= h - POS_TOL; }
  bool lock(int port, int32_t id, bool ok, const char* what) {
    if (ok || lockOff()) return true;
    reply(port, id, "ERR LOCK %s", what);
    return false;
  }
  // 축 하나를 움직일 때 다른 축과의 조건 (③-B 8절)
  bool axisLocks(int port, int32_t id, int i) {
    switch (i) {
      case AX_X:
      case AX_CL: return lock(port, id, axIdle(AX_RAIL), "RAIL") && lock(port, id, axIdle(AX_Z), "Z");  // Z가 움직이는 동안은 안 됨
      case AX_ROT: return lock(port, id, axIdle(AX_RAIL), "RAIL");
      case AX_Z:
        return lock(port, id, xBack(), "X") && lock(port, id, clFree(), "CLAMP") && lock(port, id, axIdle(AX_RAIL), "RAIL");
      default:
        return lock(port, id, xBack(), "X") && lock(port, id, clPass(), "CLAMP") && lock(port, id, axIdle(AX_ROT), "ROT") &&
               lock(port, id, zAtLeast(cfg[K_z_10]), "Z");
    }
  }
  float axMin(int i) { return i == AX_X ? 0.2f : i == AX_Z ? 0.3f : cfg[K_cl_min]; }
  float axMax(int i) { return i == AX_X ? cfg[K_x_max] : i == AX_Z ? cfg[K_z_max] : cfg[K_cl_open]; }

  void cmdHome(int port, int32_t id, const char* which) {
    if (!canMove(port, id)) return;
    if (jHome.st) return reply(port, id, "ERR BUSY HOME");
    int n = 0;
    uint8_t seq[8];
    if (!*which) {
      static const uint8_t all[8] = {HS_X, HS_CL, HS_Z, HS_ZUP, HS_SERVO, HS_CLPASS, HS_RAIL, HS_CLREST};
      memcpy(seq, all, 8);
      n = 8;
      for (int i = 0; i < NAX; i++)
        if (!needCal(port, id, AXI[i].kDir)) return;
      if (anyJob() || anyMoving()) return reply(port, id, "ERR BUSY");
      for (int i = 0; i < NAX; i++) owner[i] = &jHome;
    } else {
      int i = findAxis(which);
      if (i != AX_X && i != AX_Z && i != AX_CL && i != AX_RAIL) return reply(port, id, "ERR ARG HOME [x|z|cl|rail]");
      if (!needCal(port, id, AXI[i].kDir) || !needIdle(port, id, i)) return;
      if (i == AX_RAIL && homed[AX_CL]) {  // 레일 원점도 클램프를 벌렸다 닫음
        if (!needIdle(port, id, AX_CL) || !switchClear(port, id, AX_CL)) return;
        if (!lock(port, id, xBack(), "X") || !lock(port, id, clFree(), "CLAMP") || !lock(port, id, axIdle(AX_ROT), "ROT") ||
            !lock(port, id, zAtLeast(cfg[K_z_10]), "Z"))
          return;
        seq[n++] = HS_CLPASS;
        seq[n++] = HS_RAIL;
        seq[n++] = HS_CLREST;
        owner[AX_CL] = &jHome;
      } else {
        if (!axisLocks(port, id, i)) return;
        seq[n++] = i == AX_X ? HS_X : i == AX_Z ? HS_Z : i == AX_CL ? HS_CL : HS_RAIL;
      }
      owner[i] = &jHome;
    }
    memcpy(hSeq, seq, 8);
    for (int i = 0; i < NAX; i++) hDriftOk[i] = false;
    hN = n;
    hIdx = 0;
    hPh = 0;
    hWhy[0] = 0;
    start(jHome, port, id);
  }

  // 레일이 railCell 칸일 때 k<station> 자리에 있는 요람 번호. HOME 직후(0칸) 요람 0은 k3, 한 칸 갈 때마다 k4 → k5 …
  int cradleAt(int station) const { return (int)((((3 + railCell - station) % 8) + 8) % 8); }
  int refCradle() const { return cradleAt((int)cfg[K_cr_k]); }
  // railCell 칸의 목표 스텝 — 맞출 자리(cr_k)에 오는 요람의 보정을 뺀다
  int32_t railTarget() const {
    if (railTrimOn) return (int32_t)llround((double)railCell * RAIL_STEPS_PER_CELL + railTrim) + zero[AX_RAIL];
    int n = refCradle();
    double off = n ? (double)cfg[KCR[n]] * SPU_RAIL : 0.0;
    return (int32_t)llround((double)railCell * RAIL_STEPS_PER_CELL - off) + zero[AX_RAIL];
  }
  // RAIL 이동: 끝의 rail_slow_mm는 rail_slow_v로 — 요람이 두 칸마다라 멈출 때 다음 요람이 k6 자석에 붙는다 (12/8 박도울: 거기서 앰플이 빠짐)
  void railMove() {
    moveToPos(AX_RAIL, railTarget(), cfg[K_rail_v]);
    Axis& a = ax[AX_RAIL];
    if (cfg[K_rail_slow_mm] > 0 && cfg[K_rail_slow_v] < cfg[K_rail_v]) {
      a.slowSteps = lroundf(cfg[K_rail_slow_mm] * SPU_RAIL);
      a.slowHz = cfg[K_rail_slow_v] * SPU_RAIL;
    }
  }
  void cmdRail(int port, int32_t id, int argc, char** v) {
    float k;
    // RAIL 0 = 지금 칸 번호의 자리로 (STOP · 문 열림으로 끊긴 이동을 마저 감)
    if (argc < 2 || !num(v[1], k) || k != floorf(k) || k < 0 || k > 8) return reply(port, id, "ERR ARG RAIL <0~8칸> [k0을 지나는 가장 큰 크기 0|1|2|5|10]");
    int si = 3;
    if (argc > 2) {
      if (!strcmp(v[2], "0")) si = -1;
      else if ((si = sizeIdx(v[2])) < 0) return reply(port, id, "ERR ARG RAIL <칸> [0|1|2|5|10]");
    }
    // 보정 mm (12/8): 칸 자리에서 이만큼 더 (+) · 덜 (−) 간 곳에 선다. Pi가 카메라로 본 어긋남을 넣는다.
    // 주면 요람별 보정 cr은 쓰지 않는다. 안 주면 칸 자리로 (RAIL 0은 지금 보정 그대로).
    float trim = 0;
    bool hasTrim = argc > 3;
    if (hasTrim && (!num(v[3], trim) || fabsf(trim) > RAIL_TRIM_MAX_MM)) return reply(port, id, "ERR ARG RAIL <칸> <크기> [보정 mm ±%.0f]", RAIL_TRIM_MAX_MM);
    if (!canMove(port, id) || !needCal(port, id, K_dir_rail) || !needHomed(port, id, AX_RAIL) || !needIdle(port, id, AX_RAIL)) return;
    if (!lock(port, id, xBack(), "X") || !lock(port, id, clFree(), "CLAMP") || !lock(port, id, axIdle(AX_ROT), "ROT")) return;
    if (!lock(port, id, si < 0 ? axIdle(AX_Z) : zAtLeast(cfg[KZ[si]]), "Z")) return;
    bool clStep = homed[AX_CL];  // 원점 모르는 클램프는 (잠금을 끈 시험 때만 여기 옴) 건드리지 않음
    if (clStep && (!needIdle(port, id, AX_CL) || !switchClear(port, id, AX_CL))) return;
    bool atPass = !clStep || clPass();
    railCell += (int32_t)k;
    if (hasTrim) {
      railTrimOn = true;
      railTrim = (int32_t)lroundf(trim * SPU_RAIL);
    } else if (k > 0) {
      railTrimOn = false;
      railTrim = 0;
    }
    owner[AX_RAIL] = &jRail;
    if (clStep) owner[AX_CL] = &jRail;
    if (atPass) {  // 이미 지나가는 자리 → 바로 레일
      start(jRail, port, id, RJ_MOVE);
      railMove();
    } else {  // 지나가는 자리로 벌림 → railTick이 레일 → 다시 닫음
      start(jRail, port, id, RJ_OPEN);
      moveTo(AX_CL, cfg[K_cl_open], cfg[K_cl_v]);
    }
  }

  void cmdZset(int port, int32_t id, int argc, char** v) {
    int si = argc > 1 ? sizeIdx(v[1]) : -1;
    if (si < 0) return reply(port, id, "ERR ARG ZSET <1|2|5|10>");
    if (!canMove(port, id) || !needCal(port, id, K_dir_z) || !needHomed(port, id, AX_Z) || !needIdle(port, id, AX_Z)) return;
    if (!switchClear(port, id, AX_Z) || !axisLocks(port, id, AX_Z)) return;
    if (cfg[KZ[si]] > cfg[K_z_max]) return reply(port, id, "ERR RANGE z %.2f (~%.2f)", cfg[KZ[si]], cfg[K_z_max]);
    owner[AX_Z] = &jZset;
    start(jZset, port, id);
    moveTo(AX_Z, cfg[KZ[si]], cfg[K_z_v]);
  }

  void cmdServo(int port, int32_t id, int argc, char** v) {
    const char* a1 = argc > 1 ? v[1] : "";
    float us;
    if (!strcmp(a1, "off")) {
      if (jServo.st) return reply(port, id, "ERR BUSY SERVO");
      svOffPend = true;
      return reply(port, id, "OK SERVO OFF");
    }
    if (!strcmp(a1, "us")) {  // 시험용: 펄스 폭을 직접
      if (argc < 3 || !num(v[2], us) || us < 400 || us > 2600) return reply(port, id, "ERR ARG SERVO US <400~2600>");
      if (!canMove(port, id)) return;
      if (jServo.st) return reply(port, id, "ERR BUSY SERVO");
      if (!lock(port, id, clFree(), "CLAMP")) return;
      servoUs((int)us);
      svState = 0;
      return reply(port, id, "OK SERVO US %d", (int)us);
    }
    int si = sizeIdx(a1);
    if (si < 0) return reply(port, id, "ERR ARG SERVO <1|2|5|10> · SERVO US <us> · SERVO OFF");
    if (!canMove(port, id)) return;
    if (jServo.st) return reply(port, id, "ERR BUSY SERVO");
    uint8_t want = si == 0 ? 1 : 2;
    if (svState == want) return reply(port, id, "OK SERVO");
    if (!lock(port, id, clFree(), "CLAMP")) return;  // 닫힌 채 바꾸면 슬라이더가 앰플을 밀어냄
    svWant = want;
    svState = 0;
    servoUs((int)cfg[want == 1 ? K_sv_1ml_us : K_sv_other_us]);
    svT = nowMs + (uint32_t)cfg[K_sv_ms];
    start(jServo, port, id);
  }

  void cmdAlign(int port, int32_t id, int argc, char** v) {
    float deg;
    if (argc < 2 || !num(v[1], deg) || fabsf(deg) > 720) return reply(port, id, "ERR ARG ALIGN <deg -720~720>");
    if (!canMove(port, id) || !needCal(port, id, K_dir_rot) || !needIdle(port, id, AX_ROT)) return;
    if (!lock(port, id, axIdle(AX_RAIL), "RAIL")) return;
    owner[AX_ROT] = &jAlign;
    start(jAlign, port, id);
    moveRel(AX_ROT, deg, cfg[K_rot_v]);
  }

  // BREAK <크기> = 파단. PROBE <크기> = 같은 준비 뒤 천천히 다가가 닿는 위치만 재고 물러남 (x_touch를 채우는 용도)
  // BREAK <크기> DRY = 시험 순환: BREAK와 같은 조건 · 같은 잡기 · 같은 다가가기 (닿기 x_pre 전까지) → 밀지 않고 물러남
  void cmdBreak(int port, int32_t id, int argc, char** v, bool probe) {
    int si = argc > 1 ? sizeIdx(v[1]) : -1;
    bool dry = !probe && argc == 3 && !strcmp(v[2], "dry");
    if (si < 0 || argc > 3 || (argc == 3 && !dry))  // 모르는 글자가 붙으면 진짜 BREAK로 가지 않게 거절
      return reply(port, id, "ERR ARG %s", probe ? "PROBE <1|2|5|10>" : "BREAK <1|2|5|10> [DRY]");
    beginBreak(port, id, si, probe ? BM_PROBE : BM_BREAK, 1, dry);
  }
  // DRAG = 끌림 표: DRAG (목록) · DRAG <크기> [회수 1~5] (앰플 없이 재기) · DRAG <크기> OFF · DRAG <크기> DUMP
  void cmdDrag(int port, int32_t id, int argc, char** v) {
    if (argc < 2) {
      char b[200];
      int n = snprintf(b, sizeof(b), "OK DRAG");
      for (int i = 0; i < 4 && n < (int)sizeof(b) - 40; i++) {
        const DragTab& t = dTab[i];
        if (t.n) n += snprintf(b + n, sizeof(b) - n, " %d:%.2f~%.2f/%d회", SIZES[i], t.x0, t.x0 + (t.n - 1) * t.dx, t.passes);
        else n += snprintf(b + n, sizeof(b) - n, " %d:-", SIZES[i]);
      }
      return reply(port, id, "%s", b);
    }
    int si = sizeIdx(v[1]);
    if (si < 0) return reply(port, id, "ERR ARG DRAG <1|2|5|10> [회수 1~5 | OFF | DUMP]");
    const char* a = argc > 2 ? v[2] : "";
    if (!strcmp(a, "off")) {
      if (jBreak.st) return reply(port, id, "ERR BUSY BREAK");
      dTab[si].n = 0;
      return reply(port, id, "OK DRAG %d OFF (SAVE 해야 남음)", SIZES[si]);
    }
    if (!strcmp(a, "dump")) {
      const DragTab& t = dTab[si];
      for (int k = 0; k < t.n; k++) emit(port == P_UART ? P_BOTH : port, "DRAGPT %d %.2f,%.2f", SIZES[si], t.x0 + k * t.dx, t.f[k] * 0.01f);
      if (!t.n) return reply(port, id, "OK DRAG %d DUMP N=0", SIZES[si]);
      return reply(port, id, "OK DRAG %d DUMP N=%d TARE=%.2f STOP=%.2f/%.2f", SIZES[si], t.n, t.tareX, t.stopX, t.stopF);
    }
    int passes = 1;
    if (*a) {
      char* e;
      long k = strtol(a, &e, 10);
      if (*e || k < 1 || k > 5) return reply(port, id, "ERR ARG DRAG <크기> [회수 1~5 | OFF | DUMP]");
      passes = (int)k;
    }
    beginBreak(port, id, si, BM_DRAG, passes);
  }
  void beginBreak(int port, int32_t id, int si, uint8_t mode, int passes, bool dry = false) {
    bool probe = mode == BM_PROBE, drag = mode == BM_DRAG, brk = mode == BM_BREAK;
    if (!canMove(port, id)) return;
    if (!needCal(port, id, K_dir_x) || !needCal(port, id, K_dir_cl) || (brk && !needCal(port, id, KXT[si])) ||
        (!dry && (!needCal(port, id, K_f_max) || !needCal(port, id, K_lc_cpn))))
      return;
    if (!dry && fabsf(cfg[K_lc_cpn]) < 1.0f) return reply(port, id, "ERR NOCAL lc_cpn (0에 가까움)");
    if (!needHomed(port, id, AX_X) || !needHomed(port, id, AX_CL)) return;
    if (jBreak.st) return reply(port, id, "ERR BUSY BREAK");
    if (!lock(port, id, axIdle(AX_RAIL), "RAIL")) return;  // 레일 작업이 클램프도 쥐고 있어 BUSY보다 먼저 알림
    if (!needIdle(port, id, AX_X) || !needIdle(port, id, AX_CL)) return;
    if (!switchClear(port, id, AX_X) || !switchClear(port, id, AX_CL)) return;
    float pre = brk ? cfg[KXT[si]] - cfg[K_x_pre] : cfg[K_x_park];
    if (brk && (pre < cfg[K_x_park] || cfg[KXT[si]] > cfg[K_x_max]))
      return reply(port, id, "ERR RANGE x_touch %.2f (후퇴 %.2f + %.2f ~ 한계 %.2f)", cfg[KXT[si]], cfg[K_x_park], cfg[K_x_pre], cfg[K_x_max]);
    // 미는 끝: 닿는 위치 + d_크기 (x_max에서 잘림). DRAG는 그보다 0.5 mm 더 (표가 BREAK 끝까지 덮게), 닿는 위치가 빈칸이면 x_max까지
    float end = cfg[K_x_max];
    if (!blank(KXT[si])) end = fminf(cfg[KXT[si]] + dPush(si) + (drag ? 0.5f : 0.0f), cfg[K_x_max]);
    if (drag && end < pre + 1.0f) return reply(port, id, "ERR RANGE DRAG (끝 %.2f가 후퇴 자리 %.2f + 1보다 앞)", end, pre);
    if (!lock(port, id, homed[AX_Z] && axIdle(AX_Z) && fabsf(posU(AX_Z) - cfg[KZ[si]]) <= POS_TOL, "Z")) return;
    if (!lock(port, id, svState == (si == 0 ? 1 : 2), "SERVO")) return;
    if (!lock(port, id, xBack(), "X") || !lock(port, id, clFree(), "CLAMP")) return;
    if (!dry && !lcAlive()) return reply(port, id, "ERR LOADCELL (값이 안 오거나 끝값 · 굳은 값 — LC로 확인)");
    bSize = si;
    bProbe = probe;
    bDrag = drag;
    bEnd = probe ? cfg[K_x_max] : end;
    bClip = brk && cfg[KXT[si]] + dPush(si) > cfg[K_x_max] + 1e-4f;
    bComp = !drag && dTab[si].n > 0;
    bBase = lcRaw;
    bBaseX = posU(AX_X);
    bTareOn = bWaiting = bXLost = false;
    bFast = brk && fastOn() && !dry;  // DRY는 빠른 모드에서도 보통 BREAK처럼 닿기 직전 자리까지 가서 선다
    bDry = dry;
    bStuckN = 0;
    bRes = R_NONE;
    if (drag) dragSetup(si, pre, end, passes);
    owner[AX_X] = owner[AX_CL] = &jBreak;
    start(jBreak, port, id, B_CLOSE);
    moveTo(AX_CL, cfg[KCL[si]], cfg[K_cl_v]);
    if (bFast) planFast();  // X는 후퇴 자리에서 잡기가 끝날 때에 맞춰 출발
    else moveTo(AX_X, pre, cfg[K_x_v]);
  }

  void armGuard() {  // 로드셀이 살아 있고 보정돼 있으면 손 이동에도 힘 한계를 건다
    mGuard = !blank(K_lc_cpn) && fabsf(cfg[K_lc_cpn]) >= 1.0f && lcAlive();
    mBase = lcRaw;
  }
  // JOG <축> <거리> [속도] (지금 자리에서) · GO <축> <위치> [속도] (원점 기준)
  void cmdMove(int port, int32_t id, int argc, char** v, bool absolute) {
    int i = argc > 1 ? findAxis(v[1]) : -1;
    float val, spd = 0;
    if (i < 0 || argc < 3 || !num(v[2], val) || (argc > 3 && (!num(v[3], spd) || spd <= 0)))
      return reply(port, id, "%s", absolute ? "ERR ARG GO <x|z|cl> <mm> [mm/s]" : "ERR ARG JOG <x|z|cl|rail|rot> <mm|deg> [속도]");
    bool lin = AXI[i].sw >= 0;
    if (absolute && !lin) return reply(port, id, "ERR ARG GO는 x · z · cl만 (레일은 RAIL, 회전은 ALIGN · JOG)");
    if (!canMove(port, id) || !needCal(port, id, AXI[i].kDir) || !needIdle(port, id, i)) return;
    if (absolute && !needHomed(port, id, i)) return;
    if (!switchClear(port, id, i) || !axisLocks(port, id, i)) return;
    float vmax = cfg[AXI[i].kV];
    float dflt = lin ? cfg[K_jog_v] : i == AX_RAIL ? cfg[K_rail_home_v] : 180.0f;
    float sp = fminf(spd > 0 ? spd : dflt, vmax);
    if (lin && homed[i]) {
      float t = absolute ? val : posU(i) + val;
      if (t < axMin(i) - 1e-3f || t > axMax(i) + 1e-3f)
        return reply(port, id, "ERR RANGE %s %.3f (%.2f~%.2f)", AXI[i].name, t, axMin(i), axMax(i));
      owner[i] = &jMove[i];
      start(jMove[i], port, id);
      strcpy(mName[i], absolute ? "GO" : "JOG");
      if (i == AX_X) armGuard();
      return moveTo(i, t, sp);
    }
    // 원점 전: 조금씩만, 천천히 (스위치에 닿으면 멈춤)
    float cap = lin ? 5.0f : i == AX_RAIL ? 60.0f : 720.0f;
    if (lin || (i == AX_RAIL && !homed[i])) sp = fminf(sp, lin ? cfg[K_home_v] : cfg[K_rail_home_v]);
    if (i == AX_RAIL && homed[i]) cap = RAIL_LAP_MM;
    if (!lin && !homed[i] && cfg[K_jog_free] > 0.5f) {  // 책상 시험: 원점 전에도 크게 · 빠르게 (속도는 rail_v · rot_v까지)
      cap = i == AX_RAIL ? JOG_FREE_RAIL_MM : JOG_FREE_ROT_DEG;
      sp = fminf(spd > 0 ? spd : dflt, vmax);
    }
    if (fabsf(val) > cap) return reply(port, id, "ERR RANGE %s 한 번에 %.0f까지%s", AXI[i].name, cap, lin ? " (원점 전)" : "");
    owner[i] = &jMove[i];
    start(jMove[i], port, id);
    strcpy(mName[i], "JOG");
    if (i == AX_X) armGuard();
    moveRel(i, val, sp);
  }

  void cmdStop(int port, int32_t id) {
    for (int i = 0; i < NAX; i++) softStop(i);  // 빠르게 줄여 멈춤 — 위치는 그대로 믿는다
    servoOff();
    abortJobs("STOP");
    stopped = true;
    strcpy(stopWhy, "STOP");
    reply(port, id, "OK STOP");
  }
  void cmdResume(int port, int32_t id) {
    if (doorOpen()) return reply(port, id, "ERR LOCK DOOR");
    stopped = false;
    stopWhy[0] = 0;
    if (homed[AX_RAIL]) setEn(1, true);
    char nh[24] = "";
    for (int i = 0; i < NAX - 1; i++)
      if (!homed[i]) {
        if (nh[0]) strcat(nh, ",");
        strcat(nh, AXI[i].name);
      }
    reply(port, id, "OK RESUME NOTHOMED=%s", nh[0] ? nh : "-");
  }
  void cmdFree(int port, int32_t id) {  // 모터를 풀어 손으로 움직일 수 있게
    for (int i = 0; i < NAX; i++) {
      halt(i);
      homed[i] = false;
    }
    servoOff();
    abortJobs("STOP");
    setEn(0, false);
    setEn(1, false);
    reply(port, id, "OK FREE (모든 모터 풀림 · 원점 지워짐)");
  }

  void cmdStatus(int port, int32_t id) {
    char st[80], hm[8] = "", nb[200], warn[64] = "";
    if (stopped) snprintf(st, sizeof(st), "STOPPED:%s", stopWhy);
    else if (anyJob()) {
      strcpy(st, "BUSY:");
      bool first = true;
      for (int i = 0; i < NJOBS; i++)
        if (jobs[i]->st && strlen(st) < 60) {
          if (!first) strcat(st, "+");
          strcat(st, jobs[i]->name);
          first = false;
        }
    } else strcpy(st, anyMoving() ? "BUSY:STOPPING" : "IDLE");
    static const char L[] = "XZCR";
    for (int i = 0; i < 4; i++)
      if (homed[i]) strncat(hm, &L[i], 1);
    if (!hm[0]) strcpy(hm, "-");
    listBlank(nb, sizeof(nb));
    if (cfg[K_door_ignore] > 0.5f) strcat(warn, "DOOR_IGNORE");
    if (cfg[K_lock_ignore] > 0.5f) strcat(warn, warn[0] ? "+LOCK_IGNORE" : "LOCK_IGNORE");
    if (cfg[K_jog_free] > 0.5f) strcat(warn, warn[0] ? "+JOG_FREE" : "JOG_FREE");
    if (cfg[K_fast] > 0.5f) strcat(warn, warn[0] ? "+FAST" : "FAST");
    if (lcBad) strcat(warn, warn[0] ? "+LC_STUCK" : "LC_STUCK");  // 로드셀 값이 굳음 (선 · HX711)
    char b[600];
    snprintf(b, sizeof(b),
             "OK STATUS ST=%s DOOR=%d HOMED=%s X=%.2f Z=%.2f CL=%.2f CELL=%ld RAIL=%.1f ROT=%.1f SV=%d SW=%d%d%d "
             "EN=%s%s LC=%.0f F=%.2f HALL=%d HALLERR=%.2f TICK=%lu LOOP=%lu WARN=%s NOCAL=%s",
             st, sw[SW_DOOR].on ? 1 : 0, hm, posU(AX_X), posU(AX_Z), posU(AX_CL), (long)railCell, posU(AX_RAIL),
             posU(AX_ROT), svState, sw[SW_X].on, sw[SW_Z].on, sw[SW_CL].on, enOn[0] ? "A" : "", enOn[1] ? "B" : "",
             lcRate, blank(K_lc_cpn) ? 0.0f : lcForce(lcRaw), hallRaw, hallLastErr, (unsigned long)tickMaxUs,
             (unsigned long)loopMaxUs, warn[0] ? warn : "-", nb);
    tickMaxUs = 0;
    loopMaxUs = 0;
    char line[640];
    int n = id >= 0 ? snprintf(line, sizeof(line), "#%ld ", (long)id) : 0;
    snprintf(line + n, sizeof(line) - n - 1, "%s", b);
    strcat(line, "\n");
    hal_write(port == P_UART ? P_BOTH : port, line);
  }

  void cmdSet(int port, int32_t id, int argc, char** v) {
    int k = argc > 1 ? findKey(v[1]) : -1;
    if (k < 0) return reply(port, id, "ERR ARG SET <이름> <값|?> — 이름은 CONFIG");
    if (argc < 3) return reply(port, id, "ERR ARG SET %s <값|?>", CFG[k].name);
    if (anyJob() || anyMoving()) return reply(port, id, "ERR BUSY (멈춘 뒤에)");
    float val;
    if (!strcmp(v[2], "?")) val = NAN;
    else if (!num(v[2], val) || val < CFG[k].lo || val > CFG[k].hi)
      return reply(port, id, "ERR RANGE %s (%g~%g)", CFG[k].name, CFG[k].lo, CFG[k].hi);
    if (isnan(val) && !isnan(CFG[k].def)) return reply(port, id, "ERR ARG %s는 비울 수 없음", CFG[k].name);
    cfg[k] = val;
    applyFlags();
    if (k >= K_dir_x && k <= K_dir_rot) homed[k - K_dir_x] = false;  // 방향이 바뀌면 원점을 다시
    if (k == K_door_ignore && val > 0.5f && stopped && !strcmp(stopWhy, "DOOR")) {
      stopped = false;
      stopWhy[0] = 0;
    }
    if (k == K_fast && val < 0.5f && !stopped && !doorOpen() && homed[AX_CL] && posU(AX_CL) > restPos() + POS_TOL) {
      moveTo(AX_CL, restPos(), cfg[K_cl_v]);  // 연속이 끝남 → 평소처럼 쉬는 자리 (12/6 박도울: 평소엔 벌려 두지 않음)
      return reply(port, id, "OK SET fast = 0 (저장 안 됨) · 클램프 쉬는 자리 %.1f로", restPos());
    }
    if (isnan(val)) reply(port, id, "OK SET %s = 빈칸", CFG[k].name);
    else reply(port, id, "OK SET %s = %g%s", CFG[k].name, val, CFG[k].keep ? " (SAVE 해야 남음)" : " (저장 안 됨)");
  }
  void cmdConfig(int port) {
    for (int k = 0; k < NKEY; k++) {
      char val[24], def[24];
      if (blank(k)) strcpy(val, "빈칸");
      else snprintf(val, sizeof(val), "%g", cfg[k]);
      if (isnan(CFG[k].def)) strcpy(def, "빈칸");
      else snprintf(def, sizeof(def), "%g", CFG[k].def);
      emit(port, "%c %-14s %-8s (기본 %s)  %s", same(cfg[k], CFG[k].def) ? ' ' : '*', CFG[k].name, val, def, CFG[k].desc);
    }
    emit(port, "OK CONFIG (* = 기본값과 다름)");
  }

  void cmdHelp(int port) {
    static const char* H[] = {
        "── ampt3 명령 (#n을 앞에 붙이면 답에도 붙음) ──",
        "HOME [x|z|cl|rail]   원점: X → 클램프 → Z → Z 10 mL 높이 → 서보 → 레일 홀. k0을 비우고!",
        "RAIL <칸> [크기] [보정 mm]  칸만큼 앞으로 (0 = 끊긴 이동을 마저). 크기 = k0을 지나는 가장 큰 앰플 (0 = 없음, 빼면 10). 보정 = 칸 자리에서 더 · 덜",
        "ZSET <크기> · SERVO <크기> · ALIGN <deg> · BREAK <크기> [DRY = 밀지 않음]     크기 = 1 · 2 · 5 · 10",
        "PROBE <크기>         X가 닿는 위치 재기: 잡고 → 천천히 다가가 2 N에서 멈춤 → 위치를 알려 주고 물러남",
        "DRAG <크기> [회수]   앰플 없이 BREAK처럼 밀어 X 자리별 끌림을 잼 → BREAK · PROBE가 뺌 (SAVE로 남김) · DRAG · DRAG <크기> OFF|DUMP",
        "STOP · RESUME · STATUS · POS · FREE (모터 풀기)",
        "JOG <x|z|cl|rail|rot> <거리> [속도] · GO <x|z|cl> <위치> [속도]",
        "LC (힘 흘리기) · TARE · HALL (홀 흘리기) · SERVO US <us> · SERVO OFF",
        "SET <이름> <값|?> · GET <이름> · CONFIG · SAVE · DEFAULTS",
        "SET fast 1          연속 동작 빠른 모드 (저장 안 됨): 영점 미리 · 끝까지 한 번에 x_fast_v · 깬 뒤 클램프 cl_open · 0이면 쉬는 자리로",
        "답: OK … / ERR BUSY · LOCK <무엇> · NOCAL <이름> · NOTHOMED <축> · STOPPED · RANGE · ARG",
    };
    for (const char* s : H) emit(port, "%s", s);
  }

  void command(int port, char* line) {
    if (port == P_UART) emit(P_USB, "> %s", line);
    char* v[8];
    int argc = 0;
    for (char* p = line; *p; p++) *p = (char)tolower((unsigned char)*p);
    for (char* t = strtok(line, " \t"); t && argc < 8; t = strtok(nullptr, " \t")) v[argc++] = t;
    if (!argc) return;
    int32_t id = -1;
    if (v[0][0] == '#') {
      char* e;
      long n = strtol(v[0] + 1, &e, 10);
      if (*e || n < 0 || !v[0][1]) return reply(port, -1, "ERR ARG #번호");
      id = (int32_t)n;
      for (int i = 1; i < argc; i++) v[i - 1] = v[i];
      if (!--argc) return reply(port, id, "ERR ARG");
    }
    const char* c = v[0];
    const char* a1 = argc > 1 ? v[1] : "";
    if (!strcmp(c, "ping")) return reply(port, id, "PONG");
    if (!strcmp(c, "help") || !strcmp(c, "?")) return cmdHelp(port);
    if (!strcmp(c, "status")) return cmdStatus(port, id);
    if (!strcmp(c, "stop")) return cmdStop(port, id);
    if (!strcmp(c, "resume")) return cmdResume(port, id);
    if (!strcmp(c, "free")) return cmdFree(port, id);
    if (!strcmp(c, "home")) return cmdHome(port, id, a1);
    if (!strcmp(c, "rail")) return cmdRail(port, id, argc, v);
    if (!strcmp(c, "zset")) return cmdZset(port, id, argc, v);
    if (!strcmp(c, "servo")) return cmdServo(port, id, argc, v);
    if (!strcmp(c, "align")) return cmdAlign(port, id, argc, v);
    if (!strcmp(c, "break")) return cmdBreak(port, id, argc, v, false);
    if (!strcmp(c, "probe")) return cmdBreak(port, id, argc, v, true);
    if (!strcmp(c, "drag")) return cmdDrag(port, id, argc, v);
    if (!strcmp(c, "jog")) return cmdMove(port, id, argc, v, false);
    if (!strcmp(c, "go")) return cmdMove(port, id, argc, v, true);
    if (!strcmp(c, "pos")) {
      char b[160];
      int n = snprintf(b, sizeof(b), "OK POS");
      for (int i = 0; i < NAX; i++) {
        if (AXI[i].sw >= 0 && !homed[i]) n += snprintf(b + n, sizeof(b) - n, " %s=?", AXI[i].name);
        else n += snprintf(b + n, sizeof(b) - n, " %s=%.3f", AXI[i].name, posU(i));
      }
      snprintf(b + n, sizeof(b) - n, " cell=%ld%s", (long)railCell, homed[AX_RAIL] ? "" : "?");
      return reply(port, id, "%s", b);
    }
    if (!strcmp(c, "lc")) {
      lcStream = strcmp(a1, "off") && (!strcmp(a1, "on") || !lcStream);
      lcSum = 0;
      lcN = 0;
      return reply(port, id, "%s", lcStream ? "OK LC ON" : "OK LC OFF");
    }
    if (!strcmp(c, "tare")) {
      if (manEnd) return reply(port, id, "ERR BUSY TARE");
      manEnd = nowMs + 1000;
      manSum = 0;
      manN = 0;
      manPort = (uint8_t)port;
      manId = id;
      return;
    }
    if (!strcmp(c, "hall")) {
      hallStream = strcmp(a1, "off") && (!strcmp(a1, "on") || !hallStream);
      hallStreamBase = hallRaw;
      return reply(port, id, "%s", hallStream ? "OK HALL ON" : "OK HALL OFF");
    }
    if (!strcmp(c, "set")) return cmdSet(port, id, argc, v);
    if (!strcmp(c, "get")) {
      int k = findKey(a1);
      if (k < 0) return reply(port, id, "ERR ARG GET <이름>");
      if (blank(k)) return reply(port, id, "OK GET %s = 빈칸", CFG[k].name);
      return reply(port, id, "OK GET %s = %g", CFG[k].name, cfg[k]);
    }
    if (!strcmp(c, "config")) return cmdConfig(port);
    if (!strcmp(c, "save")) {
      if (anyJob() || anyMoving()) return reply(port, id, "ERR BUSY (멈춘 뒤에)");
      int n = saveStore();
      if (n < 0) return reply(port, id, "ERR SAVE");
      int nd = 0;
      for (auto& t : dTab) nd += t.n > 0;
      return reply(port, id, "OK SAVE %d (기본값과 다른 값 수) DRAG %d (끌림 표 수)", n, nd);
    }
    if (!strcmp(c, "defaults")) {
      if (anyJob() || anyMoving()) return reply(port, id, "ERR BUSY (멈춘 뒤에)");
      for (int k = 0; k < NKEY; k++) cfg[k] = CFG[k].def;
      for (auto& t : dTab) t.n = 0;
      applyFlags();
      for (int i = 0; i < NAX; i++) homed[i] = false;
      return reply(port, id, "OK DEFAULTS (코드 기본값으로 · 끌림 표도 지움 — 플래시까지 지우려면 SAVE)");
    }
    reply(port, id, "ERR UNKNOWN %s (HELP)", c);
  }
};
