// 시험 4 — 서보가 1 mL 때 위 받침을 뒤로 (가이드/wiring3.html gt-4)
import { g, rest, homed, NOT_MOVING, SAVE_STEP } from './common.js';

const find = (key, name) => ({
  fields: [{ key, label: '찾아볼 펄스 폭 (400 ~ 2600)', unit: 'µs' }],
  apply: [
    { label: '이 펄스로 보내 보기', need: key, cmds: (c) => [`SERVO US ${Math.round(c.v[key])}`] },
    { label: `이 값을 ${name} 자리로 넣기`, need: key, cmds: (c) => [`SET ${key === 'us1' ? 'sv_1ml_us' : 'sv_other_us'} ${Math.round(c.v[key])}`] },
  ],
});

export default {
  id: 't4', title: '시험 4 — 서보 (위 받침)', group: 'todo', live: 'door',
  cap: '1 mL일 때 위 받침이 뒤로 빠지고, 2 · 5 mL일 때 앞으로 나오는지 봅니다. 끝에 앞문 스위치도 확인합니다',
  memo: (c) => [['2 · 5 mL 자리 펄스', c.cfg.sv_other_us ?? null, 'sv_other_us', 'µs'], ['1 mL 자리 펄스', c.cfg.sv_1ml_us ?? null, 'sv_1ml_us', 'µs'], ['20번 왕복', c.v.sweep ?? null], ['앞문 스위치', c.v.door ?? null]],
  summary: (c) => `시험 4 서보: sv_other_us ${c.cfg.sv_other_us} · sv_1ml_us ${c.cfg.sv_1ml_us} · 20번 왕복 ${c.v.sweep ?? '?'} · 앞문 ${c.v.door ?? '?'}`,
  steps: [
    { t: '클램프를 쉬는 자리로', small: '앰플을 잡지 않은 상태에서만',
      h: '클램프가 앰플을 잡지 않은 상태에서만 서보를 돌립니다',
      p: '클램프가 닫힌 채 위 받침을 움직이면 받침이 앰플을 밀어냅니다. 깨는 자리에 앰플이 없는지 보고, 클램프를 쉬는 자리로 엽니다.',
      acts: [{ label: '클램프를 쉬는 자리로', pri: true, cmds: (c) => (homed(c, 'C') ? [`GO cl ${g(rest(c.cfg))}`] : ['HOME cl']) }],
      canNext: (c) => homed(c, 'C') && c.st.cl >= rest(c.cfg) - 0.05,
      troubles: [NOT_MOVING] },
    { t: '2 · 5 mL 자리 (앞으로)',
      h: '위 받침을 앞으로 냅니다 (2 · 5 mL 자리)',
      p: '위 받침이 끝까지 앞으로 펴지는지 봅니다. 끝에서 받침을 손으로 밀었을 때 서보가 밀려 돌지 않아야 합니다.',
      acts: [{ label: '2 · 5 mL 자리로', pri: true, cmds: () => ['SERVO 2'] }],
      ask: { q: '위 받침이 끝까지 앞으로 나왔나요?', opts: [
        { label: '끝까지 나왔어요', desc: '손으로 밀어도 서보가 안 밀립니다.', ok: true },
        { label: '덜 갔거나 끝에서 떨어요', desc: '아래에서 펄스 폭을 바꿔 가며 맞는 값을 찾습니다.', stay: true, say: '처음 값은 1000입니다. 50씩 바꿔 가며 "이 펄스로 보내 보기"로 끝 자리를 찾고, 맞으면 "이 값을 … 넣기"를 누른 뒤 위의 "2 · 5 mL 자리로"로 다시 확인합니다.' },
      ] },
      ...find('us2', '2 · 5 mL'),
      troubles: [{ label: '링크가 걸려요', say: '링크 볼트 두 개를 1/4바퀴 더 풉니다 (조립 담당).' }, NOT_MOVING] },
    { t: '1 mL 자리 (뒤로)',
      h: '위 받침을 뒤로 뺍니다 (1 mL 자리)',
      p: '위 받침이 8 mm쯤 뒤로 빠집니다. 1 mL 앰플을 세웠을 때 위 받침이 머리를 막지 않는지 봅니다.',
      acts: [{ label: '1 mL 자리로', pri: true, cmds: () => ['SERVO 1'] }],
      ask: { q: '위 받침이 뒤로 다 빠졌나요?', opts: [
        { label: '다 빠졌어요', desc: '1 mL 앰플 머리를 막지 않습니다.', ok: true },
        { label: '덜 갔거나 끝에서 떨어요', desc: '아래에서 펄스 폭을 바꿔 가며 맞는 값을 찾습니다.', stay: true, say: '처음 값은 2000입니다. 50씩 바꿔 가며 끝 자리를 찾고, 맞으면 "이 값을 … 넣기"를 누른 뒤 위의 "1 mL 자리로"로 다시 확인합니다.' },
      ] },
      ...find('us1', '1 mL'),
      troubles: [{ label: '링크가 걸려요', say: '링크 볼트 두 개를 1/4바퀴 더 풉니다 (조립 담당).' }, NOT_MOVING] },
    { t: '20번 왕복',
      h: '두 자리를 20번 오갑니다',
      p: '걸리는 곳 없이 매번 같은 자리까지 가는지 봅니다. 약 20초 걸립니다.',
      acts: [{ label: '20번 왕복', pri: true, cmds: () => Array(20).fill(['SERVO 1', 'SERVO 2']).flat() }],
      ask: { q: '20번 동안 걸린 적이 있나요?', opts: [
        { label: '한 번도 안 걸렸어요', ok: true, set: { sweep: '걸림 없음' } },
        { label: '걸린 적이 있어요', desc: '링크 볼트를 1/4바퀴 더 풀고 다시 합니다 (조립 담당).', ok: true, set: { sweep: '걸림 있음' } },
      ] } },
    { t: '앞문 스위치',
      h: '앞문 스위치 (리드)에 자석을 댔다 뗐다 해 봅니다',
      p: '오른쪽 "앞문" 값이 자석을 대면 닫힘, 떼면 열림으로 바뀌어야 합니다. 케이스 문을 아직 안 달았으면 책상 시험 모드는 켠 채로 둡니다 (끄면 열림으로 보고 멈춥니다).',
      ask: { q: '자석을 댔다 뗄 때 값이 바뀌었나요?', opts: [
        { label: '닫힘 ↔ 열림으로 바뀌었어요', ok: true, set: { door: '됨' } },
        { label: '안 바뀌어요', desc: '리드 스위치 두 다리의 선 (Pico 26번 · GND)을 봅니다.', ok: true, set: { door: '안 됨' } },
        { label: '리드 스위치를 아직 안 달았어요', ok: true, set: { door: '아직 없음' } },
      ] } },
    SAVE_STEP('서보 펄스 값을 바꿨으면 저장됩니다.'),
  ],
};
