// 시험 5 — 레일 한 바퀴 (가이드/wiring3.html gt-5, docs/protocol3.md 10절)
import { g, railPrep, PREP_CONFIRM, NOT_MOVING, ODD_NOISE, SAVE_STEP } from './common.js';
import { RAIL } from '../config.gen.js';

export default {
  id: 't5', title: '시험 5 — 레일 한 바퀴', group: 'todo', live: 'hall',
  cap: '벨트와 요람을 건 뒤 방향을 정하고, 한 바퀴 돌려 걸림과 홀 센서를 봅니다',
  memo: (c) => [['순환 방향', c.cfg.dir_rail ?? null, 'dir_rail'], ['자석이 지날 때 튄 크기', c.v.hall_peak ?? null], ['한 바퀴에 튄 횟수', c.v.hall_count ?? null]],
  summary: (c) => `시험 5 레일 한 바퀴: dir_rail ${c.cfg.dir_rail ?? '?'} · 홀 튄 크기 ${c.v.hall_peak ?? '?'} (${c.v.hall_count ?? '?'}번) · 걸림 ${c.v.jam ?? '?'}${c.v.note ? ` · ${c.v.note}` : ''}`,
  steps: [
    { t: '레일 주변 비우기', small: '손 · 공구 없음, 푸셔 뒤, 클램프 열림',
      h: '레일 위와 요람 사이에 손 · 공구가 없는지 봅니다',
      p: '레일을 손으로 돌리려면 푸셔는 뒤에, 클램프는 지나가는 자리까지 벌어져 있고, 높이는 가장 높은 자리여야 합니다. 아래 버튼이 차례로 맞춰 줍니다. 12 V 플러그 옆에 한 사람이 있습니다.',
      acts: [{ label: '레일을 돌릴 준비', pri: true, cmds: railPrep, confirm: PREP_CONFIRM }],
      troubles: [NOT_MOVING] },
    { t: '도는 방향 정하기',
      h: (c) => (c.did ? '레일을 20 mm 움직였습니다. 뒷줄 요람이 어느 쪽으로 갔나요?' : '레일을 20 mm 움직여 도는 방향을 봅니다'),
      p: '기계 앞에 서서 위에서 내려다본 기준입니다. 못 봤으면 다시 움직여 보세요.',
      acts: [{ label: (c) => (c.did ? '20 mm 다시 움직이기' : '20 mm 움직이기'), pri: true, cmds: (c) => (c.cfg.dir_rail == null ? ['SET dir_rail 0', 'JOG rail 20'] : ['JOG rail 20']) }],
      ask: { q: '뒷줄 요람이 간 방향', opts: [
        { label: '오른쪽에서 왼쪽으로', desc: '맞는 방향입니다. 그대로 둡니다.', ok: true, pic: 'left' },
        { label: '왼쪽에서 오른쪽으로', desc: '반대입니다. 방향 값을 뒤집고 다시 확인합니다.', pic: 'right', stay: true,
          cmds: (c) => [`SET dir_rail ${c.cfg.dir_rail === 1 ? 0 : 1}`], say: '방향 값을 뒤집었습니다. "20 mm 다시 움직이기"로 오른쪽 → 왼쪽으로 가는지 확인합니다.' },
      ] },
      troubles: [NOT_MOVING, ODD_NOISE] },
    { t: '한 바퀴 돌리며 홀 센서 보기',
      h: `천천히 한 바퀴 (${RAIL.lap} mm) 돌립니다 — 약 50초`,
      p: `60 mm씩 일곱 번, 마지막에 ${RAIL.lap - 420} mm를 갑니다. 자석이 달린 요람이 홀 센서 위를 지날 때 오른쪽 그래프가 한 번 크게 튑니다. 도는 동안 손을 넣지 않고, 걸리면 바로 정지 (Space)를 누릅니다.`,
      acts: [{ label: '한 바퀴 돌리기', pri: true, hall: true,
        cmds: () => ['HALL on', ...Array(7).fill('JOG rail 60 10'), `JOG rail ${RAIL.lap - 420} 10`, 'HALL off'],
        after: (c) => { c.v.hall_peak = c.hall.peak; c.v.hall_count = c.hall.count; c.v.hall_flip = c.hall.flipped; } }],
      note: (c) => (c.v.hall_peak == null ? '' : Math.abs(c.v.hall_peak) < (c.cfg.hall_on ?? 150)
        ? `튄 크기가 ${c.v.hall_peak}로 기준 (${g(c.cfg.hall_on ?? 150)})보다 작습니다. 자석 요람이 센서 위를 지났는지 보고, 지났는데도 작으면 펌웨어 담당에게 알립니다 (자석으로 보는 크기를 낮춰야 함).`
        : c.v.hall_count !== 1 ? `홀 값이 ${c.v.hall_count}번 튀었습니다. 한 바퀴에 한 번이어야 합니다 — 자석이 두 개인지, 시작 자리가 자석 위였는지 봅니다.`
          : c.v.hall_flip ? `홀 값이 ${c.v.hall_peak}만큼 벗어났다가 끝에 돌아왔습니다 (기준 ${g(c.cfg.hall_on ?? 150)}). 자석 요람이 센서 위에서 출발해 그래프가 거꾸로 보이는 것이고, 좋습니다.`
            : `홀 값이 한 번, ${c.v.hall_peak}만큼 튀었습니다 (기준 ${g(c.cfg.hall_on ?? 150)}). 좋습니다.`),
      ask: { q: '한 바퀴 동안 걸리거나 멈칫한 곳이 있었나요?', opts: [
        { label: '걸림 없이 돌았어요', desc: '끝에 요람이 처음 자리로 돌아왔습니다.', ok: true, set: { jam: '없음' } },
        { label: '걸린 곳이 있어요', desc: '걸린 요람과 자리를 아래 메모에 적습니다.', ok: true, set: { jam: '있음' } },
      ] },
      troubles: [ODD_NOISE, NOT_MOVING] },
    { t: '벨트 · 요람 살피기',
      h: '풀리 · 클러치 · 벨트 이음매를 눈으로 봅니다',
      list: ['요람이 벨트에서 들뜨거나 기울지 않았는지', '벨트 이빨이 풀리에서 건너뛴 자국이 없는지', '벨트 이음매가 풀리를 지날 때 걸리지 않는지'],
      fields: [{ key: 'note', label: '적어 둘 것 (걸린 요람 · 자리 · 소리)', text: true }] },
    SAVE_STEP('순환 방향이 저장됩니다. 방향을 바꿨으면 레일 원점은 다시 찾아야 합니다 (시험 6의 첫 단계).'),
  ],
};
