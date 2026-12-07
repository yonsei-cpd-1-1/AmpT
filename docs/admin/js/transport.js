// Pico와 줄을 주고받는 길. 둘 다 같은 모양이다:
//   open() · close() · writeLine(글) · onLine(글) · onClose(이유) · kind · label
//   WebSerialTransport — 크롬 · 엣지의 Web Serial (USB로 꽂은 진짜 Pico)
//   FakeTransport      — 가짜 Pico (연습 모드)
// 나중 자리: Pi에 띄울 때의 WsTransport (같은 모양으로 만들면 된다).

import { FakePico } from './fake.js';

export const PICO_USB_VENDOR = 0x2E8A;            // Raspberry Pi (main/pico_link.py pico_ports와 같은 기준)
export const serialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator;

export class WebSerialTransport {
  kind = 'serial';
  label = 'Pico';
  onLine = () => {};
  onClose = () => {};

  /** @param {SerialPort} port navigator.serial.requestPort() · getPorts()가 준 것 */
  constructor(port) {
    this.port = port;
    this.reader = null;
    this.writer = null;
    this.closing = false;
    this.readLoop = null;
  }

  /** 사용자가 누른 순간에만 부를 수 있다 (브라우저 규칙). 고르지 않고 닫으면 null. */
  static async pick() {
    try {
      const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: PICO_USB_VENDOR }] });
      return new WebSerialTransport(port);
    } catch (e) {
      if (e?.name === 'NotFoundError') return null;     // 창을 그냥 닫음
      throw e;
    }
  }
  /** 전에 허락한 Pico가 꽂혀 있으면 그것 (없으면 null) — 묻지 않고 다시 붙을 때 */
  static async remembered() {
    const ports = await navigator.serial.getPorts();
    const port = ports.find((p) => p.getInfo().usbVendorId === PICO_USB_VENDOR);
    return port ? new WebSerialTransport(port) : null;
  }

  async open() {
    // 버퍼를 넉넉히: CONFIG 답이 약 5 KB를 한꺼번에 낸다
    await this.port.open({ baudRate: 115200, bufferSize: 16384 });
    // 펌웨어는 USB 창이 붙은 것을 DTR로 알고 READY 한 줄을 낸다 (ampt3.ino loop)
    try { await this.port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch { /* 일부 드라이버는 신호를 못 바꿈 */ }
    this.writer = this.port.writable.getWriter();
    this.closing = false;
    this.readLoop = this.#read();
  }

  async #read() {
    const dec = new TextDecoder('utf-8');
    let buf = '';
    let why = 'closed';
    try {
      while (this.port.readable && !this.closing) {
        this.reader = this.port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await this.reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop().slice(-2000);
            for (const ln of lines) {
              const s = ln.replace(/\r/g, '');
              if (s.trim()) this.onLine(s);
            }
          }
        } catch (e) {
          // 잠깐 깨진 것 (BufferOverrun · Framing 등)은 readable이 다시 살아나 바깥 루프가 이어 읽는다. 뽑혔으면 readable이 null
          why = e?.name === 'NetworkError' ? 'lost' : `error: ${e?.message ?? e}`;
        } finally {
          try { this.reader.releaseLock(); } catch { /* 이미 풀림 */ }
          this.reader = null;
        }
        if (this.closing) break;
      }
    } finally {
      if (!this.closing) {
        await this.#shut();
        this.onClose(why === 'closed' ? 'lost' : why);
      }
    }
  }

  async writeLine(text) {
    if (!this.writer) throw new Error('포트가 닫혀 있음');
    await this.writer.write(new TextEncoder().encode(text + '\n'));
  }

  async #shut() {
    try { this.writer?.releaseLock(); } catch { /* */ }
    this.writer = null;
    try { await this.port.close(); } catch { /* 이미 닫혔거나 뽑힘 */ }
  }

  async close() {
    this.closing = true;
    try { await this.reader?.cancel(); } catch { /* */ }
    try { await this.readLoop; } catch { /* */ }
    await this.#shut();
  }

  /** 굽기 모드 (BOOTSEL)로 다시 켜기: 1200 bps로 열었다 닫는다 (tools/pico.py reboot_to_bootsel과 같은 방법) */
  static async rebootToBootsel(port) {
    await port.open({ baudRate: 1200 });
    try { await port.setSignals({ dataTerminalReady: false }); } catch { /* */ }
    await port.close();
  }
}

export class FakeTransport {
  kind = 'fake';
  label = '연습 모드';
  onLine = () => {};
  onClose = () => {};

  constructor(opt = {}) {
    this.pico = opt.pico ?? new FakePico(opt);
    this.opened = false;
  }
  async open() {
    this.opened = true;
    this.pico.onLine = (s) => { if (this.opened) this.onLine(s); };
    this.pico.start();
    this.pico.hello();
  }
  async writeLine(text) {
    if (!this.opened) throw new Error('포트가 닫혀 있음');
    this.pico.write(text);
  }
  async close() {
    this.opened = false;
    this.pico.stop();
  }
  /** USB가 뽑힌 것처럼 */
  unplug() {
    if (!this.opened) return;
    this.opened = false;
    this.pico.stop();
    this.onClose('lost');
  }
}
