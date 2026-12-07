// 시험 8 — 크기별 파단. 정한 거리까지 밀어 깨는 방식 (D-124): 깨졌는지는 눈으로 본다.
// 배선 페이지 gt-8 카드의 '힘으로 판정 · f_max 낮춰 보기'는 옛 절차라 쓰지 않는다.
import { NOT_MOVING } from './common.js';

const tally = (c, n) => { const t = c.v[`brk_${n}`] ?? []; return t.length ? `${t.filter((x) => x === 'ok').length} / ${t.length}` : null; };

export default {
  id: 't8', title: '시험 8 — 크기별로 깨기', group: 'todo', live: 'lc',
  cap: '크기마다 세 개씩 깨 보고, 깨졌는지 · 머리와 몸통이 제자리에 남는지 눈으로 봅니다',
  memo: (c) => [...[1, 2, 5].map((n) => [`${n} mL 깨진 수`, tally(c, n)]), ...[1, 2, 5].map((n) => [`${n} mL 미는 거리`, c.cfg[`d_${n}`] ?? null, `d_${n}`, 'mm'])],
  summary: (c) => `시험 8 파단: ${[1, 2, 5].map((n) => `${n} mL ${tally(c, n) ?? '안 함'} (d_${n} ${c.cfg[`d_${n}`]})`).join(' · ')}${c.v.note ? ` · ${c.v.note}` : ''}`,
  steps: [
    { t: '보호구', small: '보안경 · 장갑 · 흡입기',
      h: '보안경과 장갑을 쓰고 흡입기를 켭니다',
      p: '유리 조각이 튈 수 있습니다. 깨는 동안 깨는 자리에 손을 넣지 않습니다. 끌림 표를 잰 뒤에 합니다.',
      list: ['보안경 · 장갑을 씀', '흡입기를 켬', '머리 받는 서랍이 제자리에 있음'] },
    { t: '크기마다 세 개씩', size: true,
      h: (c) => `${c.n} mL 앰플을 깹니다 (${(c.v[`brk_${c.n}`] ?? []).length} / 3)`,
      p: '먼저 높이와 서보를 그 크기에 맞추고, 깨는 자리에 앰플을 세운 뒤 깹니다. 클램프로 잡고 닿는 위치에서 정한 거리만큼 밀어 목을 꺾습니다. 2 · 5 mL는 서보를 단 뒤에 합니다.',
      acts: [
        { label: (c) => `${c.n} mL 높이 · 서보 맞추기`, cmds: (c) => [`ZSET ${c.n}`, `SERVO ${c.n}`] },
        { label: '깨기', pri: true, cmds: (c) => [`BREAK ${c.n}`],
          confirm: (c) => ({ title: `${c.n} mL 앰플을 깰까요?`, checks: ['보안경 · 장갑을 씀', '흡입기를 켬', '깨는 자리에 손이 없음'], ok: '깨기', danger: true }) },
      ],
      ask: { q: '어떻게 됐나요?', repeat: true, opts: [
        { label: '깨끗하게 깨졌어요', desc: '머리는 서랍에, 몸통은 요람에 남았습니다.', ok: true, push: (c) => [`brk_${c.n}`, 'ok'] },
        { label: '깨졌는데 머리 · 몸통이 딴 데로 갔어요', desc: '어디로 갔는지 메모에 적습니다.', ok: true, push: (c) => [`brk_${c.n}`, 'messy'] },
        { label: '안 깨졌어요', desc: '미는 거리를 0.2 mm 늘려 다시 해 봅니다.', ok: true, push: (c) => [`brk_${c.n}`, 'no'],
          say: '설정값 → 깨기에서 그 크기의 "미는 거리"를 0.2 mm 늘립니다. 닿는 위치 + 미는 거리가 푸셔 한계를 넘으면 기계가 거절합니다.' },
      ] },
      fields: [{ key: 'note', label: '적어 둘 것 (머리가 간 곳 · 조각)', text: true }],
      troubles: [NOT_MOVING, { label: '푸셔가 안 움직였다고 떠요', say: 'USB를 뽑고 → 12 V를 껐다 켜고 → 다시 연결한 뒤 푸셔 원점을 찾습니다.' }] },
  ],
};
