// 끌림 표 — 앰플 없이 밀어 자리별 힘을 재 둔다 (docs/protocol3.md 2절 「끌림 빼기」)
import { NOT_MOVING, SAVE_STEP } from './common.js';

export default {
  id: 'drag', title: '끌림 표 재기', group: 'todo', live: 'lc', forceSave: true,
  cap: '앰플 없이도 푸셔 자리마다 걸리는 힘을 재 둡니다. 높이 · 클램프 자리 · 닿는 위치를 바꿨거나 기계를 손봤으면 다시 잽니다',
  memo: (c) => [1, 2, 5].map((n) => [`${n} mL`, c.v[`drag_${n}`] ?? null]),
  summary: (c) => `끌림 표: ${[1, 2, 5].map((n) => `${n} mL ${c.v[`drag_${n}`] ?? '안 잼'}`).join(' · ')}`,
  steps: [
    { t: '앰플 빼기', small: '끼운 채 재면 깨집니다',
      h: '깨는 자리에서 앰플을 뺍니다',
      p: '끌림은 앰플 없이 잽니다. 앰플을 끼운 채 재면 깨집니다. 푸셔 · 클램프 · 높이 원점을 찾아 둔 상태여야 합니다.',
      list: ['깨는 자리 (k0)에 앰플이 없음', '푸셔 앞에 걸리는 것이 없음'] },
    { t: '크기마다 재기', size: true,
      h: (c) => `${c.n} mL 자리에서 끌림을 잽니다`,
      p: '그 크기의 높이 · 서보 · 클램프 자리로 맞춘 뒤, 깰 때와 같은 속도로 끝까지 세 번 밀어 평균을 냅니다. 한 크기에 30초쯤 걸립니다. 위에서 크기를 바꿔 1 · 2 · 5 mL를 다 잽니다 (2 · 5 mL는 서보를 단 뒤).',
      acts: [{ label: (c) => `${c.n} mL 끌림 재기`, pri: true, cmds: (c) => [`ZSET ${c.n}`, `SERVO ${c.n}`, `DRAG ${c.n} 3`],
        confirm: (c) => ({ title: `${c.n} mL 끌림을 잴까요?`, body: '푸셔가 끝까지 세 번 밉니다.', checks: ['깨는 자리에 앰플이 없음'], ok: '재기' }),
        after: (c) => { const m = /MAX=([\d.]+)@([\d.]+) SPREAD=([\d.]+)/.exec(c.last?.raw ?? ''); if (c.last?.ok && m) c.v[`drag_${c.n}`] = `최고 ${m[1]} N (${m[2]} mm) · 차이 ${m[3]} N`; } }],
      note: (c) => (c.v[`drag_${c.n}`] ? `${c.n} mL: ${c.v[`drag_${c.n}`]}. 세 번 사이 차이가 0.5 N보다 크면 한 번 더 잽니다.` : ''),
      troubles: [NOT_MOVING, { label: '"힘이 너무 컸습니다"가 떠요', say: '앰플이 꽂혀 있거나 푸셔가 무언가에 걸렸습니다. 빼고 다시 잽니다.' }] },
    SAVE_STEP('끌림 표는 설정값과 함께 저장됩니다. 바뀐 설정값이 없어도 저장해야 표가 남습니다.'),
  ],
};
