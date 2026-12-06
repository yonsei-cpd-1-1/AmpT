// AmpT 3차 (v3.9c) 본 펌웨어 — Pico 2
// 굽기: tools/pico.sh flash ampt3 (윈도우 .\tools\pico flash ampt3) → tools/pico.sh term → HELP
// 명령표 docs/protocol3.md, 숫자 config.h, 논리 machine.h (맥에서 firmware/test/sim_ampt3.cpp로 시험).
//
// 이 파일은 하드웨어 층이다 (③-B 7절).
//   코어 1: 25 µs마다 축 5개의 스텝 펄스 (누적기). 앞문 리드도 여기서 직접 보고 2 ms 열려 있으면 펄스를 끊고
//           코어 0에 알린다 (doorTrip) — 코어 0이 문 열림으로 처리할 때까지 펄스는 끊긴 채다.
//   코어 0: 명령 받기 → machine.h (1 ms마다 입력 · 안전 · 작업 · 속도 계획) → 출력. 워치독 100 ms.
// 출력은 버퍼에 쌓아 조금씩 보낸다 — 긴 글이 UART에서 막혀 안전 확인이 늦어지지 않게.

#include <Arduino.h>
#include <EEPROM.h>
#include <HX711.h>
#include <Servo.h>
#include "hardware/gpio.h"
#include "hardware/watchdog.h"

#include "machine.h"

Machine M;
static const uint8_t STP[NAX] = PINS_STEP, DIRP[NAX] = PINS_DIR;
static const uint8_t SWPIN[NSW] = {PIN_SW_X, PIN_SW_Z, PIN_SW_CL, PIN_DOOR};
static const uint32_t WATCHDOG_MS = 100;
HX711 lc;
Servo sv;
bool svAttached = false;
volatile bool ready = false;

// ───────────── 출력 버퍼 ─────────────
// 가장 긴 답은 CONFIG (약 5.3 KB — 맥 시험이 8 KB 안인지 확인한다)
struct Ring {
  static const uint16_t N = 8192, MASK = N - 1;
  char b[N];
  uint16_t head = 0, tail = 0;
  bool lost = false;
  uint16_t used() const { return (uint16_t)(head - tail) & MASK; }
  void put(const char* s) {
    size_t n = strlen(s);
    if (lost && used() + n + 48 < MASK) {
      lost = false;
      put("EV LOST (출력이 넘쳐 줄이 빠짐)\n");
    }
    if (used() + n >= MASK) {
      lost = true;
      return;
    }
    for (size_t i = 0; i < n; i++) {
      b[head] = s[i];
      head = (head + 1) & MASK;
    }
  }
  void drain(Stream& out, int room) {  // 한 글자씩이 아니라 이어진 덩어리로 (USB는 쓸 때마다 일이 많다)
    while (room > 0 && tail != head) {
      int n = head > tail ? head - tail : N - tail;
      if (n > room) n = room;
      out.write((const uint8_t*)b + tail, (size_t)n);
      tail = (tail + n) & MASK;
      room -= n;
    }
  }
};
Ring rUsb, rUart;

// ───────────── machine.h가 부르는 것 ─────────────
void hal_dir(int ax, bool level) { gpio_put(DIRP[ax], level); }
void hal_en(int group, bool on) { digitalWrite(group ? PIN_EN_B : PIN_EN_A, on ? LOW : HIGH); }
bool hal_switch(int k) { return gpio_get(SWPIN[k]); }
int hal_hall() {
  int s = 0;
  for (int i = 0; i < 8; i++) s += analogRead(PIN_HALL);
  return s / 8;
}
bool hal_lc_ready() { return lc.is_ready(); }
long hal_lc_read() { return lc.read(); }  // 읽는 동안(약 0.1 ms) 인터럽트를 끄지만 코어 0뿐이라 스텝 펄스는 그대로
void hal_servo_us(int us) {
  if (!svAttached) {
    sv.attach(PIN_SERVO, 400, 2600);
    svAttached = true;
  }
  sv.writeMicroseconds(us);
}
void hal_servo_off() {
  if (svAttached) sv.detach();
  svAttached = false;
}
void hal_write(int port, const char* s) {
  if (port & P_USB) rUsb.put(s);
  if (port & P_UART) rUart.put(s);
}
bool hal_store_read(uint8_t* buf, int n) {
  for (int i = 0; i < n; i++) buf[i] = EEPROM.read(i);
  return true;
}
bool hal_store_write(const uint8_t* buf, int n) {
  for (int i = 0; i < n; i++) EEPROM.write(i, buf[i]);
  watchdog_disable();  // 플래시를 쓰는 동안 두 코어가 잠깐 선다 (모든 축이 멈춘 때만 부른다)
  bool ok = EEPROM.commit();
  watchdog_enable(WATCHDOG_MS, true);
  return ok;
}

// ───────────── 코어 1: 스텝 발생기 ─────────────
void setup1() {
  while (!ready) tight_loop_contents();
}

void loop1() {
  static uint32_t next = time_us_32();
  static uint8_t doorHigh = 0;
  uint32_t now = time_us_32();
  if ((int32_t)(now - next) < 0) return;
  next += TICK_US;
  if ((int32_t)(now - next) > 1000) next = now + TICK_US;  // 크게 밀렸으면 다시 맞춤
  // 앞문: 80틱(2 ms) 내내 열림이면 코어 0을 기다리지 않고 끊는다
  if (gpio_get(PIN_DOOR)) {
    if (doorHigh < 255) doorHigh++;
  } else {
    doorHigh = 0;
  }
  if (doorHigh >= 80 && !M.doorIgnore) M.doorTrip = true;  // 코어 0이 축을 다 세운 뒤에 내린다 — 잠깐 열렸다 닫혀도 다시 달리지 않음
  bool cut = M.doorTrip;
  for (int i = 0; i < NAX; i++) {
    Axis& a = M.ax[i];
    gpio_put(STP[i], 0);  // 지난 틱의 펄스를 내림 (폭 25 µs ≥ DRV8825 최소 1.9 µs)
    uint32_t inc = a.inc;
    if (cut || !inc || a.pos == a.tgt) continue;
    uint32_t old = a.phase;
    a.phase += inc;
    if (a.phase < old) {
      gpio_put(STP[i], 1);
      a.pos += a.sgn;
    }
  }
  uint32_t took = time_us_32() - now;
  if (took > M.tickMaxUs) M.tickMaxUs = took;  // STATUS의 TICK (25보다 한참 작아야 함)
}

// ───────────── 코어 0 ─────────────
char bufUsb[104], bufUart[104];
int lenUsb = 0, lenUart = 0;

void readPort(Stream& s, char* buf, int& len, int port) {
  while (s.available()) {
    char ch = s.read();
    if (ch == '\n' || ch == '\r') {
      if (len) {
        buf[len] = 0;
        len = 0;
        M.command(port, buf);
      }
    } else if (ch == '\b' || ch == 0x7F) {
      if (len) len--;
    } else if (ch >= 0x20 && ch < 0x7F && len < 100) {  // 제어 문자 · 한글은 버림
      buf[len++] = ch;
    }
  }
}

void setup() {
  // EN을 가장 먼저 HIGH (풀업이 이미 잡고 있지만 확실히)
  pinMode(PIN_EN_A, OUTPUT);
  pinMode(PIN_EN_B, OUTPUT);
  digitalWrite(PIN_EN_A, HIGH);
  digitalWrite(PIN_EN_B, HIGH);
  for (int i = 0; i < NAX; i++) {
    pinMode(STP[i], OUTPUT);
    pinMode(DIRP[i], OUTPUT);
    digitalWrite(STP[i], LOW);
    digitalWrite(DIRP[i], LOW);
  }
  for (int k = 0; k < NSW; k++) pinMode(SWPIN[k], INPUT_PULLUP);
  delayMicroseconds(100);
  lc.begin(PIN_HX_DT, PIN_HX_SCK, true);  // true = 클록 사이에 1 µs씩 쉼 (150 MHz에서는 안 쉬면 HX711 규격보다 빨리 읽는다)
  pinMode(PIN_HX_DT, INPUT_PULLUP);  // HX711이 없으면 HIGH = "준비 안 됨"으로 읽혀 쓰레기 값을 안 읽음
  analogReadResolution(12);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(115200);
  Serial1.setTX(PIN_UART_TX);
  Serial1.setRX(PIN_UART_RX);
  Serial1.begin(115200);
  EEPROM.begin(STORE_CAP);  // 설정 + 끌림 표
  M.begin(watchdog_enable_caused_reboot());
  ready = true;
  watchdog_enable(WATCHDOG_MS, true);  // 루프가 100 ms 넘게 멈추면 다시 켜짐 → EN 풀업으로 모터가 꺼짐
}

void loop() {
  watchdog_update();
  readPort(Serial, bufUsb, lenUsb, P_USB);
  readPort(Serial1, bufUart, lenUart, P_UART);
  M.poll(micros(), millis());

  static bool usbWas = false;
  bool usb = Serial;
  if (usb && !usbWas) M.hello(P_USB);  // 시리얼 창이 새로 붙음
  usbWas = usb;
  if (usb) rUsb.drain(Serial, Serial.availableForWrite());
  else rUsb.tail = rUsb.head;  // 맥이 안 붙어 있으면 버림
  rUart.drain(Serial1, Serial1.availableForWrite());

  static uint32_t lastBlink = 0;  // 보드 LED: 0.5초 깜박 = 정상, 빠르게 = 정지 상태 (RESUME 필요)
  if (millis() - lastBlink >= (M.stopped ? 100u : 500u)) {
    lastBlink = millis();
    digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
  }
}
