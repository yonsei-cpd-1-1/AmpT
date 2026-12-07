// Pico의 ERR 답 → 화면에 보일 말 ("먼저 무엇을 하세요"). 설계/12 4-3절 표 · docs/protocol3.md 4 · 6절.
// explain(답, { cfg, status }) → { title, hint, fix }
//   fix = { label, cmd } (누르면 그 명령을 보냄) · { label, go } (그 화면으로) · {} (할 일이 글에 있음)

export const AXIS_NAME = { x: '푸셔', z: '높이', cl: '클램프', rail: '순환 레일', rot: '회전' };

const SETTING_NAME = {
  dir_x: '푸셔 방향', dir_z: '높이 방향', dir_cl: '클램프 방향', dir_rail: '순환 방향', dir_rot: '회전 방향',
  x_touch_1: '1 mL 닿는 위치', x_touch_2: '2 mL 닿는 위치', x_touch_5: '5 mL 닿는 위치', x_touch_10: '10 mL 닿는 위치',
  f_max: '힘 한계', lc_cpn: '로드셀 보정값',
};

const g = (v) => String(Number(Number(v).toFixed(2)));

/** 명령에서 앰플 크기를 찾는다: BREAK 5 → 5, RAIL 1 2 → 2, RAIL 1 → 10 (빼면 10으로 본다) */
function sizeOf(cmd) {
  const v = cmd.toLowerCase().split(/\s+/);
  if (['break', 'probe', 'drag', 'zset', 'servo'].includes(v[0])) return Number(v[1]) || null;
  if (v[0] === 'rail') return v[2] === undefined ? 10 : Number(v[2]) || null;
  if (v[0] === 'jog' && v[1] === 'rail') return 10;
  if (v[0] === 'home') return 10;
  return null;
}

export function explain(r, ctx = {}) {
  const cfg = ctx.cfg ?? {};
  const homed = ctx.status?.homed ?? '';
  const w = r.raw.split(/\s+/);          // ERR <code> <무엇> …
  const what = (w[2] ?? '').replace(/[^A-Za-z0-9_]/g, '');
  const cmd = r.cmd ?? '';
  const detail = r.raw.replace(/^ERR\s+/, '');

  if (r.lost) return { title: '연결이 끊겼습니다', hint: 'USB를 뽑았다 꽂은 뒤 다시 연결합니다. 12 V가 켜져 있으면 USB부터 뽑습니다.', fix: { label: '연결 화면으로', go: 'start' } };
  if (r.timeout) return { title: '기계가 답하지 않습니다', hint: `${cmd} — 정해 둔 시간 안에 답이 없었습니다. 움직이고 있으면 정지를 누르고, 계속 답이 없으면 USB를 뽑았다 다시 연결합니다.`, fix: {} };

  switch (r.code) {
    case 'NOCAL': {
      const name = SETTING_NAME[what] ?? what;
      if (what.startsWith('dir_')) return { title: `${name}을 아직 안 정했습니다`, hint: '조금 움직여 보고 어느 쪽으로 갔는지 고르면 정해집니다. 시험 안내에서 합니다.', fix: { label: '시험 안내 열기', go: 'tests' } };
      if (what.startsWith('x_touch_')) return { title: `${name}를 아직 안 쟀습니다`, hint: '앰플을 꽂고 "닿는 위치 재기"로 잰 값을 넣습니다.', fix: { label: '설정값 열기', go: 'settings' } };
      return { title: `${name}이 비어 있습니다`, hint: '설정값에서 넣습니다.', fix: { label: '설정값 열기', go: 'settings' } };
    }
    case 'NOTHOMED': {
      const ax = what.toLowerCase();
      return { title: `${AXIS_NAME[ax] ?? ax} 원점을 먼저 찾아야 합니다`, hint: ax === 'z' ? '높이 원점은 맨 아래입니다. 깨는 자리 (k0)를 비우고 누릅니다.' : '원점을 찾아야 위치를 압니다.',
        fix: { label: `${AXIS_NAME[ax] ?? ax} 원점 찾기`, cmd: `HOME ${ax}` } };
    }
    case 'STOPPED': {
      const why = { STOP: '정지를 눌렀습니다.', DOOR: '앞문이 열렸습니다. 문을 닫고 누릅니다.', HALL: '레일 위치가 어긋났습니다. 요람과 벨트를 살핀 뒤 누르고, 레일 원점을 다시 찾습니다.' }[what] ?? '';
      return { title: '정지 상태입니다', hint: `${why} 다시 시작한 뒤에 움직일 수 있습니다.`.trim(), fix: { label: '다시 시작', cmd: 'RESUME' } };
    }
    case 'LOCK':
      switch (what) {
        case 'X':
          if (!homed.includes('X')) return { title: '푸셔 원점을 먼저 찾아야 합니다', hint: '푸셔가 뒤로 빠져 있는지 알 수 없습니다.', fix: { label: '푸셔 원점 찾기', cmd: 'HOME x' } };
          return { title: '푸셔가 앞으로 나와 있습니다', hint: '푸셔를 뒤로 뺀 다음에 움직일 수 있습니다.', fix: { label: '푸셔를 뒤로', cmd: `GO x ${g(cfg.x_park ?? 1)}` } };
        case 'CLAMP': {
          if (!homed.includes('C')) return { title: '클램프 원점을 먼저 찾아야 합니다', hint: '클램프가 열려 있는지 알 수 없습니다.', fix: { label: '클램프 원점 찾기', cmd: 'HOME cl' } };
          const rail = /^jog rail/i.test(cmd);
          const rest = Math.min(cfg.cl_rest ?? 6.2, cfg.cl_open ?? 6.2);
          return rail
            ? { title: '클램프를 더 벌려야 합니다', hint: '레일을 손으로 돌릴 때는 클램프가 "지나가는 자리"까지 벌어져 있어야 합니다.', fix: { label: '지나가는 자리로 벌리기', cmd: `GO cl ${g(cfg.cl_open ?? 6.2)}` } }
            : { title: '클램프가 앰플을 잡고 있습니다', hint: '클램프를 쉬는 자리로 연 다음에 움직일 수 있습니다.', fix: { label: '클램프를 쉬는 자리로', cmd: `GO cl ${g(rest)}` } };
        }
        case 'Z': {
          if (/^(jog|go) (x|cl)/i.test(cmd)) return { title: '높이가 움직이는 중입니다', hint: '끝난 뒤에 다시 누릅니다.', fix: {} };
          if (!homed.includes('Z')) return { title: '높이 원점을 먼저 찾아야 합니다', hint: '깨는 자리 (k0)를 비우고 누릅니다.', fix: { label: '높이 원점 찾기', cmd: 'HOME z' } };
          const size = sizeOf(cmd);
          if (size) return { title: '높이가 맞지 않습니다', hint: `${size} mL 높이로 맞춘 다음에 할 수 있습니다.`, fix: { label: `${size} mL 높이로`, cmd: `ZSET ${size}` } };
          return { title: '높이가 맞지 않습니다', hint: '앰플 크기에 맞는 높이로 먼저 맞춥니다.', fix: {} };
        }
        case 'SERVO': {
          const size = sizeOf(cmd);
          return { title: '위 받침 (서보)이 그 크기 자리가 아닙니다', hint: '1 mL는 뒤로, 2 · 5 mL는 앞으로 와 있어야 합니다.', fix: size ? { label: `${size} mL 자리로`, cmd: `SERVO ${size}` } : {} };
        }
        case 'DOOR': return { title: '앞문이 열려 있습니다', hint: '문을 닫고 다시 누릅니다. 문 없이 책상에서 시험하는 중이면 시작 화면에서 책상 시험 모드를 켭니다.', fix: { label: '시작 화면으로', go: 'start' } };
        case 'RAIL': return { title: '레일이 도는 중입니다', hint: '끝난 뒤에 다시 누릅니다.', fix: {} };
        case 'ROT': return { title: '회전 받침이 도는 중입니다', hint: '끝난 뒤에 다시 누릅니다.', fix: {} };
        default: return { title: '다른 부품 때문에 막혔습니다', hint: detail, fix: {} };
      }
    case 'BUSY': return { title: '아직 움직이는 중입니다', hint: '끝난 뒤에 다시 누릅니다. 멈추려면 정지.', fix: {} };
    case 'LIMIT': {
      const ax = what.toLowerCase();
      return { title: `${AXIS_NAME[ax] ?? ax} 원점 스위치가 예상 밖에서 눌렸습니다`, hint: '스위치 선이 빠지지 않았는지 보고, 그 축 원점을 다시 찾습니다.', fix: AXIS_NAME[ax] ? { label: `${AXIS_NAME[ax]} 원점 찾기`, cmd: `HOME ${ax}` } : {} };
    }
    case 'RANGE': return { title: '갈 수 있는 범위 밖입니다', hint: `${detail.replace(/^RANGE\s+/, '')} — 원점을 찾기 전에는 푸셔 · 높이 · 클램프 5 mm, 레일 60 mm까지만 움직입니다.`, fix: {} };
    case 'XSTUCK':
      return { title: '푸셔가 실제로는 안 움직였습니다', hint: 'USB를 뽑고 → 12 V를 껐다 켜고 → USB를 꽂아 다시 연결한 뒤 푸셔 원점을 찾습니다.', fix: { label: '연결 화면으로', go: 'start' } };
    case 'DRAG':
      if (what === 'FLAT') return { title: '푸셔가 실제로는 안 움직였습니다', hint: '힘이 전혀 안 변했습니다. USB를 뽑고 → 12 V를 껐다 켜고 → 다시 연결한 뒤 푸셔 원점을 찾습니다.', fix: { label: '연결 화면으로', go: 'start' } };
      if (what === 'FMAX') return { title: '끌림을 재는 중 힘이 너무 컸습니다', hint: '앰플이 꽂혀 있으면 빼고 다시 합니다. 표는 그대로입니다.', fix: {} };
      return { title: '끌림 표를 못 쟀습니다', hint: detail, fix: {} };
    case 'LOADCELL':
      if (what === 'SIGN') return { title: '힘 센서 값의 부호가 반대입니다', hint: '끌림 표를 다시 재거나 (기계를 손본 뒤라면), 로드셀 보정값의 부호를 바꿉니다.', fix: { label: '설정값 열기', go: 'settings' } };
      return { title: '힘 센서 (로드셀) 값이 안 옵니다', hint: '깨는 자리 패널의 힘 그래프를 켜 값이 흔들리는지 봅니다. 안 흔들리면 로드셀 선 4가닥을 확인합니다.', fix: {} };
    case 'HOME': {
      const ax = what.toLowerCase();
      const why = w[3] ?? '';
      if (ax === 'rail' && why === 'NOHALL') return { title: '한 바퀴를 돌아도 자석을 못 봤습니다', hint: '시험 5의 홀 센서 확인부터 합니다 (자석이 달린 요람이 센서 위를 지나는지).', fix: { label: '시험 안내 열기', go: 'tests' } };
      if (why === 'NOSWITCH') return { title: `${AXIS_NAME[ax] ?? ax}: 끝까지 가도 원점 스위치가 안 눌렸습니다`, hint: '방향 값이 반대이거나 스위치 선이 문제입니다. 축이 실제로 움직였는지도 봅니다.', fix: {} };
      if (why === 'SWITCH') return { title: `${AXIS_NAME[ax] ?? ax}: 물러나도 스위치가 눌린 채입니다`, hint: '스위치 선이 빠졌을 수 있습니다.', fix: {} };
      if (why === 'PARK') return { title: `${AXIS_NAME[ax] ?? ax}: 쉬는 자리에서도 스위치가 눌려 있습니다`, hint: '쉬는 자리 값을 스위치에서 더 멀리 잡습니다.', fix: { label: '설정값 열기', go: 'settings' } };
      return { title: '원점을 못 찾았습니다', hint: detail, fix: {} };
    }
    case 'NOBREAK':
      if (what === 'FMAX') return { title: '힘 한계에 닿아 멈췄습니다', hint: '앰플이 안 깨졌습니다. 눈으로 확인하고, 닿는 위치와 높이를 다시 봅니다.', fix: {} };
      return { title: '정한 거리까지 밀었지만 깨지지 않은 것으로 나왔습니다', hint: detail.replace(/^NOBREAK\s+/, ''), fix: {} };
    case 'TOUCH': return { title: '닿는 위치보다 먼저 닿았습니다', hint: '닿는 위치를 다시 잽니다. 푸셔 원점을 다시 찾으라고 나오면 그것부터.', fix: /HOME x/.test(r.raw) ? { label: '푸셔 원점 찾기', cmd: 'HOME x' } : {} };
    case 'FORCE': return { title: '힘 한계에서 멈췄습니다', hint: '푸셔가 무언가에 닿았습니다. 뒤로 뺀 뒤 확인합니다.', fix: /HOME x/.test(r.raw) ? { label: '푸셔 원점 찾기', cmd: 'HOME x' } : {} };
    case 'PROBE': return { title: '끝까지 가도 앰플에 안 닿았습니다', hint: '깨는 자리에 앰플이 있는지, 높이가 맞는지 봅니다.', fix: {} };
    case 'STOP': return { title: '정지로 끊겼습니다', hint: '', fix: {} };
    case 'DOOR': return { title: '앞문이 열려 끊겼습니다', hint: '문을 닫고 다시 시작한 뒤, 원점이 지워진 축은 다시 찾습니다.', fix: { label: '다시 시작', cmd: 'RESUME' } };
    case 'HALL': return { title: '레일 위치가 어긋나 멈췄습니다', hint: '요람과 벨트를 살핀 뒤 다시 시작하고, 레일 원점을 다시 찾습니다.', fix: { label: '다시 시작', cmd: 'RESUME' } };
    case 'ARG': case 'UNKNOWN': return { title: '기계가 알아듣지 못한 명령입니다', hint: detail, fix: {} };
    default: return { title: '기계가 거절했습니다', hint: detail, fix: {} };
  }
}
