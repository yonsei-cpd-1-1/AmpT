// 클러치 — 빨리 돌려도 퍽이 미끄러지지 않는지 (docs/protocol3.md 9절: 통과하면 rot_v 1800 · rot_a 18000)
import { NOT_MOVING, SAVE_STEP } from './common.js';

export default {
  id: 'clutch', title: '클러치 미끄럼', group: 'todo', live: null,
  cap: '회전 받침을 180°씩 10번 돌려 퍽이 미끄러지지 않고 같은 각도에 서는지 종이 각도기로 봅니다',
  memo: (c) => [['지금 회전 속도', c.cfg.rot_v ?? null, 'rot_v', '°/s'], ['느린 속도 오차', c.v.slow ?? null, '', '°'], ['빠른 속도 오차', c.v.fast ?? null, '', '°']],
  summary: (c) => `클러치: 느린 속도 오차 ${c.v.slow ?? '?'}° · 빠른 속도 오차 ${c.v.fast ?? '?'}° · 지금 rot_v ${c.cfg.rot_v} rot_a ${c.cfg.rot_a}`,
  steps: [
    { t: '지금 속도로 10번',
      h: '지금 속도로 180°씩 10번 돌립니다',
      p: '퍽에 표시를 하고 종이 각도기를 받칩니다. 10번 (다섯 바퀴) 돈 뒤 표시가 처음 자리에서 얼마나 벗어났는지 봅니다.',
      acts: [{ label: '180°씩 10번', pri: true, cmds: () => Array(10).fill('ALIGN 180') }],
      fields: [{ key: 'slow', label: '10번 뒤 벗어난 각도', unit: '°' }],
      troubles: [NOT_MOVING] },
    { t: '빠른 속도로 10번',
      h: '속도를 두 배로 올려 다시 10번 돌립니다',
      p: '180°를 0.2초에 도는 속도입니다 (속도 1800 · 가속 18000). 퍽이 미끄러지면 표시가 크게 벗어납니다.',
      acts: [{ label: '빠르게 180°씩 10번', pri: true, cmds: () => ['SET rot_v 1800', 'SET rot_a 18000', ...Array(10).fill('ALIGN 180')] }],
      fields: [{ key: 'fast', label: '10번 뒤 벗어난 각도', unit: '°' }],
      ask: { q: '빠른 속도에서 퍽이 미끄러졌나요?', opts: [
        { label: '안 미끄러졌어요', desc: '빠른 속도를 그대로 씁니다.', ok: true },
        { label: '미끄러졌어요', desc: '원래 속도로 되돌립니다.', ok: true, cmds: () => ['SET rot_v 900', 'SET rot_a 4500'], say: '원래 속도 (900 · 4500)로 되돌렸습니다.' },
      ] },
      troubles: [NOT_MOVING] },
    SAVE_STEP('빠른 속도를 쓰기로 했으면 회전 속도 · 가속이 저장됩니다.'),
  ],
};
