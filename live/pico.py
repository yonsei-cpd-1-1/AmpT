"""Pico (펌웨어 ampt3) 줄 읽기 — 읽기 전용.

이 모듈이 Pico로 보내는 것은 `#n STATUS` 한 가지뿐이다 (PicoLink._ask). 움직이는 명령은 보내지 않는다.
- EV 줄 (파단 · 문 · 홀)은 Pico가 USB · UART 양쪽에 늘 보내므로, 묻지 않아도 받는다 → 처리 개수
- STATUS는 물어야 온다. UART로 물은 답은 맥 USB 창에도 찍히므로 기본은 꺼 두고
  `tools/live.sh poll on`으로 켠다 (config.POLL_FLAG 파일이 있으면 묻는다). 늘 `#n`을 붙인다
줄 형식의 기준은 docs/protocol3.md와 firmware/ampt3/machine.h.
"""

from __future__ import annotations

import logging
import os
import re
import threading
import time

from . import config as L
from .hub import Hub

log = logging.getLogger("live.pico")

_TAG = re.compile(r"^#(\d+)\s+")
_FLOATS = ("X", "Z", "CL", "RAIL", "ROT", "LC", "F", "HALLERR")
_INTS = ("DOOR", "CELL", "SV", "HALL", "TICK", "LOOP")


def parse_status(body: str) -> dict:
    """'OK STATUS ST=IDLE DOOR=0 …' → dict. 모르는 칸은 그대로 글자로 둔다."""
    kv = {}
    for tok in body.split()[2:]:
        if "=" in tok:
            k, v = tok.split("=", 1)
            kv[k] = v
    d: dict = {}
    st = kv.get("ST", "?")
    head, _, rest = st.partition(":")
    d["st"] = head                                          # IDLE · BUSY · STOPPED
    d["jobs"] = [j for j in rest.split("+") if j] if head == "BUSY" else []
    d["why"] = rest if head == "STOPPED" else ""
    hm = kv.get("HOMED", "-")
    d["homed"] = "" if hm == "-" else hm                    # X · Z · C(클램프) · R(레일)
    for k in _FLOATS:
        try:
            d[k.lower()] = float(kv[k])
        except (KeyError, ValueError):
            d[k.lower()] = None
    for k in _INTS:
        try:
            d[k.lower()] = int(kv[k])
        except (KeyError, ValueError):
            d[k.lower()] = None
    d["sw"] = kv.get("SW", "")
    d["en"] = kv.get("EN", "")
    w = kv.get("WARN", "-")
    d["warn"] = [] if w == "-" else w.split("+")
    nc = kv.get("NOCAL", "-")
    d["nocal"] = [] if nc == "-" else nc.split(",")
    return d


def parse_line(raw: str) -> dict:
    """Pico 한 줄 → {"k": status · ev · force · ready · echo · ok · err · pong · other, "tag": n|None, …}."""
    s = raw.strip()
    tag = None
    m = _TAG.match(s)
    if m:
        tag, s = int(m.group(1)), s[m.end():]
    toks = s.split()
    flags = [t[1:] for t in toks if t.startswith("!")]      # 꼬리표 !DOOR_IGNORE !LOCK_IGNORE
    if flags:
        s = " ".join(t for t in toks if not t.startswith("!"))
    out: dict = {"tag": tag, "raw": s, "flags": flags}
    if s.startswith("OK STATUS"):
        out.update(k="status", **parse_status(s))
    elif s.startswith("EV "):
        out.update(k="ev", **_parse_ev(s))
    elif s.startswith("FORCE "):
        try:
            out.update(k="force", v=[float(x) for x in s[6:].split(",")])
        except ValueError:
            out["k"] = "other"
    elif s.startswith("READY"):
        out["k"] = "ready"
    elif s.startswith(">"):
        out["k"] = "echo"
    elif s == "PONG":
        out["k"] = "pong"
    elif s.startswith("OK"):
        out["k"] = "ok"
    elif s.startswith("ERR"):
        out["k"] = "err"
    else:
        out["k"] = "other"
    return out


def _parse_ev(s: str) -> dict:
    """'EV BREAK POS F=0.8' → kind=BREAK, pos=True, f=0.8 …"""
    toks = s.split()[1:]
    d: dict = {"kind": toks[0] if toks else "?", "words": []}
    for t in toks[1:]:
        if "=" in t:
            k, v = t.split("=", 1)
            try:
                d[k.lower()] = float(v)
            except ValueError:
                d[k.lower()] = v
        else:
            d["words"].append(t)
    if d["kind"] == "DOOR" and d["words"]:
        d["open"] = d["words"][0] == "1"
    return d


class Run:
    """진행: 처리 개수 · 개당 시간 · 전체 시간. 모두 Pico가 보낸 줄로만 센다 (지어내지 않는다).

    - HOME이 시작되면 지운다 (새 회차)
    - RAIL · ALIGN · BREAK가 처음 시작된 때가 0초 (STATUS를 물을 때만 알 수 있다 → 안 물으면 전체 시간은 빈칸)
    - EV BREAK마다 +1, 앞 파단 (또는 0초)부터의 시간이 그 앰플의 시간
    - 멈춘 채 3초가 지나면 시계를 멈춘 때로 되돌려 세운다. 다시 움직이면 이어 간다
    """

    def __init__(self, total: int):
        self.total = total
        self.reset()

    def reset(self):
        self.n = self.fail = 0
        self.t0 = self.t_last = self.t_end = self.t_idle = None
        self.laps: list[float | None] = []
        self._home = False

    def on_status(self, st: str, jobs: list[str], now: float) -> bool:
        ch = False
        home = st == "BUSY" and "HOME" in jobs
        if home and not self._home:
            self.reset()
            ch = True
        self._home = home
        work = st == "BUSY" and any(j in L.RUN_JOBS for j in jobs)
        if work:
            if self.t0 is None:
                self.t0, ch = now, True
            if self.t_idle is not None:
                self.t_idle, ch = None, True
        elif self.t0 is not None and self.t_idle is None and self.t_end is None:
            self.t_idle, ch = now, True
        return ch

    def on_ev(self, kind: str, now: float) -> bool:
        if kind not in ("BREAK", "NOBREAK"):
            return False
        if kind == "BREAK":
            self.n += 1
        else:
            self.fail += 1
        ref = self.t_last if self.t_last is not None else self.t0
        self.laps.append(None if ref is None else round(now - ref, 2))
        self.t_last = now
        if self.n + self.fail >= self.total and self.t_end is None:
            self.t_end = now
        return True

    def msg(self, now: float) -> dict:
        stop = self.t_end
        if stop is None and self.t_idle is not None and now - self.t_idle > 3.0:
            stop = self.t_idle
        el = None if self.t0 is None else round((stop if stop is not None else now) - self.t0, 2)
        laps = [x for x in self.laps if x is not None]
        return {"t": "run", "ts": round(now, 3), "n": self.n, "fail": self.fail, "total": self.total,
                "elapsed": el, "running": self.t0 is not None and stop is None,
                "laps": self.laps[-self.total:], "lap_avg": round(sum(laps) / len(laps), 2) if laps else None}


class PicoLink(threading.Thread):
    """transport = read(n) · write(bytes) · close()가 있는 것 (pyserial Serial 또는 sim.FakePico)."""

    def __init__(self, hub: Hub, port: str | None = None, transport=None, poll: bool | None = None):
        super().__init__(name="pico", daemon=True)
        self.hub, self.port, self._given, self._poll = hub, port, transport, poll
        self.run_state = Run(L.CRADLES)
        self.link = "off"
        self.loop_us: list[int] = []           # 최근 LOOP= 값 (폴링 부담 확인용, 도구 쪽 /state)
        self._flag = os.path.expanduser(L.POLL_FLAG)
        self._halt = threading.Event()
        self._tag = 0
        self._pending: tuple[int, float] | None = None
        self._busy = False
        self._err = ""

    def stop(self):
        self._halt.set()

    def polling(self) -> bool:
        return self._poll if self._poll is not None else os.path.exists(self._flag)

    def set_poll(self, on: bool):
        """도구 쪽에서 켜고 끈다. 파일로 남겨 서비스가 다시 떠도 그대로다."""
        if on:
            open(self._flag, "w").close()
        elif os.path.exists(self._flag):
            os.remove(self._flag)

    def reset_run(self):
        self.run_state.reset()
        self.hub.state(self.run_state.msg(self.hub.ts()))

    def run(self):
        self._say("off")
        self.hub.state(self.run_state.msg(self.hub.ts()))
        while not self._halt.is_set():
            tr = None
            try:
                tr = self._given or self._open()
                self._loop(tr)
            except Exception as e:      # 포트가 없거나 빠짐 → 서버는 계속 돌고 2초 뒤 다시
                if str(e) != self._err:
                    self._err = str(e)
                    log.warning("Pico: %s", e)
                self._say("off")
            finally:
                if tr is not None and tr is not self._given:
                    try:
                        tr.close()
                    except Exception:
                        pass
            self._halt.wait(2.0)

    def _open(self):
        import serial
        return serial.Serial(self.port, L.PICO_BAUD, timeout=0.05)

    def _ask(self, tr):
        """Pico로 나가는 유일한 글자."""
        self._tag = self._tag % 999 + 1
        tr.write(f"#{self._tag} STATUS\n".encode())
        self._pending = (self._tag, time.monotonic())

    def _loop(self, tr):
        buf, due, t_run = b"", 0.0, 0.0
        while not self._halt.is_set():
            data = tr.read(256)
            if data:
                buf += data
                *lines, buf = buf.split(b"\n")
                for ln in lines:
                    self._handle(ln.decode("utf-8", "replace"))
                buf = buf[-2000:]
            now = time.monotonic()
            if self.polling():
                if self._pending and now - self._pending[1] > L.POLL_TIMEOUT_S:
                    self._pending = None
                    self._say("wait")           # 물었는데 답이 없다 (선 · 전원)
                if not self._pending and now >= due:
                    self._ask(tr)
                    due = now + (L.POLL_BUSY_S if self._busy else L.POLL_IDLE_S)
            elif self.link != "off":
                self._pending = None
                self._say("off")
            if now - t_run >= 0.5:              # 시계가 멈췄는지 (멈춘 채 3초) 반영
                t_run = now
                self.hub.state(self.run_state.msg(self.hub.ts()))

    def _handle(self, line: str):
        if not line.strip():
            return
        p = parse_line(line)
        now = self.hub.ts()
        if p["k"] == "status":
            if not self._pending or p["tag"] != self._pending[0]:
                return                          # 우리가 물은 것이 아님
            self._pending = None
            self._busy = p["st"] == "BUSY"
            self.link = "ok"
            if p.get("loop") is not None:
                self.loop_us = (self.loop_us + [p["loop"]])[-240:]
            msg = {"t": "pico", "link": "ok", "ts": round(now, 3)}
            msg.update({k: v for k, v in p.items() if k not in ("k", "tag", "raw")})
            self.hub.state(msg)
            if self.run_state.on_status(p["st"], p["jobs"], now):
                self.hub.state(self.run_state.msg(now))
        elif p["k"] == "ev":
            ev = {"t": "ev", "ts": round(now, 3), "raw": p["raw"]}
            ev.update({k: v for k, v in p.items() if k not in ("k", "tag", "raw", "flags", "words")})
            self.hub.event(ev)
            if self.run_state.on_ev(p["kind"], now):
                self.hub.state(self.run_state.msg(now))
        elif p["k"] == "ready":
            self.hub.event({"t": "ev", "ts": round(now, 3), "kind": "READY", "raw": p["raw"]})

    def _say(self, link: str):
        self.link = link
        self.hub.state({"t": "pico", "link": link, "ts": round(self.hub.ts(), 3)})
