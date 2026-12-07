// 시험 6 — 요람이 칸마다 제자리에 (가이드/wiring3.html gt-6, docs/protocol3.md 10절 「요람별 보정」)
import { railPrep, PREP_CONFIRM, NOT_MOVING, SAVE_STEP } from './common.js';

export default {
  id: 't6', title: '시험 6 — 칸 맞춤', group: 'todo', live: 'cradle',
  cap: '레일 원점을 찾고, 한 칸씩 보내며 요람이 깨는 자리 가운데에 서는지 자로 봅니다',
  memo: (c) => [['가장 큰 어긋남', c.v.worst ?? null, '', 'mm'], ...[1, 2, 3, 4, 5, 6, 7].filter((n) => (c.cfg[`cr_${n}`] ?? 0) !== 0).map((n) => [`요람 ${n} 보정`, c.cfg[`cr_${n}`], `cr_${n}`, 'mm'])],
  summary: (c) => `시험 6 칸 맞춤: 가장 큰 어긋남 ${c.v.worst ?? '?'} mm · 보정 ${[1, 2, 3, 4, 5, 6, 7].filter((n) => (c.cfg[`cr_${n}`] ?? 0) !== 0).map((n) => `cr_${n}=${c.cfg[`cr_${n}`]}`).join(' ') || '없음'} · 빈 칸 ${Object.entries(c.v.cr ?? {}).filter(([, s]) => s === 'empty').map(([n]) => n).join(',') || '없음'} · 퍽 ${c.v.puck ?? '?'}`,
  steps: [
    { t: '레일 원점 찾기', small: '자석 요람을 홀 센서 가운데로',
      h: '레일 원점을 찾습니다',
      p: '먼저 푸셔 · 클램프 · 높이를 레일이 돌 수 있는 자리로 옮기고, 자석이 달린 요람 (0번)이 홀 센서 가운데에 올 때까지 레일을 돌립니다. 길면 한 바퀴 반, 20초쯤 걸립니다.',
      acts: [
        { label: '레일을 돌릴 준비', cmds: railPrep, confirm: PREP_CONFIRM },
        { label: '레일 원점 찾기', pri: true, cmds: () => ['HOME rail'], confirm: () => ({ title: '레일 원점을 찾을까요?', body: '레일이 길면 한 바퀴 반을 돕니다.', checks: ['레일 주변에 손 · 공구가 없음'], ok: '원점 찾기' }) },
      ],
      canNext: (c) => !!c.st && c.st.homed.includes('R'),
      troubles: [NOT_MOVING, { label: '"자석을 못 봤습니다"가 떠요', say: '시험 5의 "한 바퀴 돌리며 홀 센서 보기"부터 합니다. 홀 값이 한 번도 안 튀면 자석 요람이 센서 위를 지나는지, 홀 센서 선을 봅니다.' }] },
    { t: '한 칸씩 보며 맞추기', small: '자로 ±0.5 mm', custom: 'cradles',
      h: '한 칸씩 보내며 요람 가운데가 깨는 자리에 오는지 봅니다',
      p: '깨는 자리 = 푸셔 머리 앞 (k0). 요람이 자리를 지나쳐 멈췄으면 +, 못 미쳤으면 −로 어긋난 양을 넣습니다. 요람은 6개라 두 칸은 빈 칸으로 지나갑니다. 자석 요람이 0번이고, 원점을 찾은 직후 깨는 자리에는 3번이 있습니다.' },
    { t: '퍽이 같이 도는지', small: '회전 자리 (k6)',
      h: '회전 받침을 한 바퀴 돌려 퍽이 같이 도는지 봅니다',
      p: '회전 자리 (카메라 앞, k6)에 요람이 와 있어야 합니다. 위에서 보아 반시계로 한 바퀴 돕니다.',
      acts: [{ label: '한 바퀴 돌리기', pri: true, cmds: () => ['JOG rot 360'] }],
      ask: { q: '퍽이 어떻게 돌았나요?', opts: [
        { label: '같이, 반시계로 돌았어요', desc: '좋습니다.', ok: true, set: { puck: '같이 돎' } },
        { label: '같이 돌았는데 시계 방향이에요', desc: '회전 방향 값을 뒤집습니다.', stay: true, cmds: (c) => [`SET dir_rot ${c.cfg.dir_rot === 1 ? 0 : 1}`], say: '회전 방향 값을 뒤집었습니다. 다시 돌려 반시계인지 확인합니다.' },
        { label: '받침만 돌고 퍽은 안 돌아요', desc: '클러치 높이 문제입니다 (조립 담당).', ok: true, set: { puck: '안 돎 — 클러치 높이' } },
      ] },
      troubles: [NOT_MOVING] },
    SAVE_STEP('요람 보정과 회전 방향이 저장됩니다.'),
  ],
};
