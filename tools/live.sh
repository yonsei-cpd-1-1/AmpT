#!/usr/bin/env bash
# AmpT 라이브 화면 — 맥에서 Pi로 올리고 다루는 도구. (설명은 live/README.md)
#
#   tools/live.sh sim              맥에서 시뮬레이션 → http://localhost:8000
#   tools/live.sh check            Pi 상태 보기 (OS · 파이썬 묶음 · 카메라 · 시리얼)
#   tools/live.sh push             코드를 Pi로 올리고 서비스 다시 시작
#   tools/live.sh install          (처음 한 번) 서비스 등록 → 전원을 켜면 저절로 뜬다
#   tools/live.sh start|stop|restart|status|logs
#   tools/live.sh url              여는 주소
#   tools/live.sh state            속도 · 판정 · Pico 상태
#   tools/live.sh snap [이름]      지금 사진 원본 + 판정을 저장하고 맥 vision/shots_k6/ 로 가져옴
#   tools/live.sh poll on|off      Pico STATUS 묻기 (맥 USB 창에 줄이 찍히므로 조립 시험 중에는 off)
#   tools/live.sh reset            처리 개수 · 시간 지우기
#   tools/live.sh seq              순서 프로그램 상태 (칸마다 본 것 · 보낸 명령 기록)
#   tools/live.sh btn short|long   버튼을 선 없이 누르기 · tools/live.sh mode cont|single  토글 대신
#   tools/live.sh dry on|off|start 시험 순환 (안 깨고 멈출 때까지 돎, D-132). start = 켜고 · 연속 · 길게 누름. 끝 = mode single
#   tools/live.sh pico '명령'      Pico에 명령 한 줄 (값 맞출 때. 순서 프로그램이 도는 중에는 STOP만)
#   tools/live.sh cam2 on|off      폰 영상 칸 켜기 (폰 Safari로 열 송출 링크가 나온다) · 끄기 (원래 화면으로). 인자 없으면 지금 상태
#   tools/live.sh rec 이름         지금 화면을 테이프로 받아 적기 (맥 tapes/이름, Ctrl+C로 끝)
#   tools/live.sh play 이름        테이프 다시 틀기 → http://localhost:8000
#
# Pi 주소는 AMPT_PI (기본 ampt@ampt.local). 학교 와이파이처럼 이름이 안 잡히면:  AMPT_PI=ampt@172.20.10.3 tools/live.sh push
set -euo pipefail
cd "$(dirname "$0")/.."
PI="${AMPT_PI:-ampt@ampt.local}"
HOST="${PI#*@}"
PY=".venv/bin/python"
SSH=(ssh -o ConnectTimeout=6 "$PI")
tool() { "${SSH[@]}" "curl -s -m 8 -X ${2:-GET} 'http://127.0.0.1:8001$1'"; echo; }

case "${1:-}" in
  sim)     exec "$PY" -m live --sim "${@:2}" ;;
  play)    exec "$PY" -m live --tape "tapes/${2:?테이프 이름}" ;;
  rec)     mkdir -p tapes; exec "$PY" -m live rec "http://$HOST:8000" "tapes/${2:?테이프 이름}" "${@:3}" ;;
  check)
    "${SSH[@]}" '
      . /etc/os-release; echo "OS      $PRETTY_NAME ($(uname -m))"; echo "파이썬  $(python3 -V 2>&1)"
      for m in picamera2 cv2 numpy aiohttp serial; do
        python3 -c "import $m; print(\"묶음    $m\", getattr($m, \"__version__\", \"있음\"))" 2>/dev/null || echo "묶음    $m 없음 ← 설치 필요"
      done
      echo "카메라  $(rpicam-hello --list-cameras 2>&1 | grep -m1 -E "imx|ov|No cameras" || echo 확인 못 함)"
      echo "시리얼  $(ls /dev/serial0 2>/dev/null || echo "/dev/serial0 없음")  $(grep -o "console=serial0[^ ]*" /proc/cmdline || true)"
      echo "전원    $(vcgencmd get_throttled 2>/dev/null || echo ?)  온도 $(vcgencmd measure_temp 2>/dev/null || echo ?)"
      echo "디스크  $(df -h / | tail -1 | awk "{print \$4\" 남음\"}")"
      echo "주소    $(hostname -I)"
      echo "서비스  $(systemctl --user is-active ampt-live 2>/dev/null || true) · 켜질 때 시작 $(loginctl show-user "$USER" -p Linger 2>/dev/null)"
    ' ;;
  push)
    rsync -az -e 'ssh -o ConnectTimeout=6' --delete --exclude __pycache__ --exclude .pytest_cache live/ "$PI:AmpT/live/"
    rsync -az -e 'ssh -o ConnectTimeout=6' --exclude __pycache__ --exclude .pytest_cache vision/v3/ "$PI:AmpT/vision/v3/"
    "${SSH[@]}" 'cd ~/AmpT && python3 -m compileall -q live vision/v3 >/dev/null && echo "문법 확인 통과" && (systemctl --user restart ampt-live 2>/dev/null && echo "서비스 다시 시작" || echo "서비스가 아직 없음 → tools/live.sh install")'
    ;;
  install)
    "${SSH[@]}" 'mkdir -p ~/.config/systemd/user && cp ~/AmpT/live/ampt-live.service ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now ampt-live && sleep 2 && systemctl --user --no-pager status ampt-live | head -n 6; loginctl show-user "$USER" -p Linger'
    ;;
  start|stop|restart) "${SSH[@]}" "systemctl --user $1 ampt-live && echo $1 됨" ;;
  status)  "${SSH[@]}" 'systemctl --user --no-pager status ampt-live | head -n 8' ;;
  logs)    "${SSH[@]}" 'journalctl --user-unit ampt-live -n 40 --no-pager' ;;
  url)     echo "같은 핫스팟: http://$HOST:8000   (이름이 안 잡히면 http://$("${SSH[@]}" "hostname -I | cut -d' ' -f1"):8000)" ;;
  state)   tool /state ;;
  snap)    tool "/snap?name=${2:-k6}" POST; mkdir -p vision/shots_k6; rsync -az -e 'ssh -o ConnectTimeout=6' "$PI:k6/" vision/shots_k6/ && echo "→ vision/shots_k6/" ;;
  poll)    tool "/poll/${2:?on 또는 off}" POST ;;
  reset)   tool /run/reset POST ;;
  seq)     tool /seq ;;
  btn)     tool "/seq/press/${2:?short 또는 long}" POST ;;
  mode)    tool "/seq/mode/${2:?cont 또는 single}" POST ;;
  dry)     case "${2:-}" in
             on|off) tool "/seq/dry/$2" POST ;;
             start)  tool /seq/dry/on POST; tool /seq/mode/cont POST; tool /seq/press/long POST ;;
             *)      echo "dry on|off|start"; exit 1 ;;
           esac ;;
  pico)    "${SSH[@]}" "curl -s -m 150 -X POST -G 'http://127.0.0.1:8001/pico' --data-urlencode \"c=${2:?명령}\" --data-urlencode t=${3:-120}"; echo ;;
  cam2)    case "${2:-}" in
             on)  tool "/cam2/on${3:+?id=$3}" POST ;;
             off) tool /cam2/off POST ;;
             "")  tool /cam2 ;;
             *)   echo "cam2 on|off"; exit 1 ;;
           esac ;;
  *)       sed -n '2,22p' "$0"; exit 1 ;;
esac
