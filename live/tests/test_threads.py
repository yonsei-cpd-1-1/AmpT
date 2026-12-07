"""threading.Thread를 물려받은 클래스가 파이썬 내부 이름을 덮지 않는지.

12/8: Pi (파이썬 3.13)의 Thread는 자기 안에 `_handle` 칸을 두는데, PicoLink에도 `_handle` 함수가 있어
함수가 가려졌다 → Pico 줄을 받을 때마다 "'_thread._ThreadHandle' object is not callable" → link off.
맥 (3.14)은 그 칸 이름이 `_os_thread_handle`이라 시험이 다 통과했다. 그래서 판과 상관없이 잡히게
3.10~3.14의 내부 이름을 적어 두고, 지금 돌리는 파이썬의 이름도 더한다.
"""

import ast
import threading
from pathlib import Path

LIVE = Path(__file__).resolve().parents[1]

# 3.10~3.14 Thread가 쓰는 밑줄 이름 (인스턴스 칸 + 클래스 함수). 3.13 = `_handle`, 3.14 = `_os_thread_handle`.
KNOWN = set("""
_after_fork _args _bootstrap _bootstrap_inner _context _daemonic _delete _handle _ident _initialized
_invoke_excepthook _is_stopped _join_os_thread _kwargs _name _native_id _os_thread_handle
_reset_internal_locks _set_ident _set_native_id _set_os_name _set_tstate_lock _started _stderr _stop
_target _tstate_lock _wait_for_tstate_lock
""".split())


def _internal() -> set[str]:
    now = set(vars(threading.Thread())) | {n for n in vars(threading.Thread) if n.startswith("_") and not n.startswith("__")}
    return KNOWN | now


def _thread_classes():
    for f in sorted(LIVE.glob("*.py")):
        tree = ast.parse(f.read_text(encoding="utf-8"))
        for c in (n for n in ast.walk(tree) if isinstance(n, ast.ClassDef)):
            if any(ast.unparse(b) in ("threading.Thread", "Thread") for b in c.bases):
                yield f.name, c


def _own_names(c: ast.ClassDef) -> set[str]:
    names = {n.name for n in c.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    for n in ast.walk(c):
        if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name) and n.value.id == "self" and isinstance(n.ctx, ast.Store):
            names.add(n.attr)
    return names


def test_thread_classes_found():
    found = {c.name for _, c in _thread_classes()}
    assert {"PicoLink", "Sequencer"} <= found


def test_no_thread_internal_names():
    bad = {f"{f}:{c.name}": sorted(_own_names(c) & _internal()) for f, c in _thread_classes()}
    bad = {k: v for k, v in bad.items() if v}
    assert not bad, f"Thread 내부 이름을 덮음 (파이썬 판에 따라 함수가 가려짐): {bad}"
