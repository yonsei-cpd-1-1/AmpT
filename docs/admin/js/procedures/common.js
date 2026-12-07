// 시험 절차들이 같이 쓰는 조각. 절차는 데이터다 — 단계마다 할 말 · 버튼 (명령) · 눈으로 본 것 고르기 · 적을 값.
// 틀은 screens/tests.js. ctx = { cfg, st(STATUS), v(이 시험에서 적은 값), n(고른 크기), last(마지막 답), hall }

export const g = (v) => String(Number(Number(v).toFixed(3)));
export const homed = (ctx, L) => !!ctx.st && ctx.st.homed.includes(L);
export const rest = (cfg) => Math.min(cfg.cl_rest ?? 6.2, cfg.cl_open ?? 6.2);

export const NOT_MOVING = { label: '명령은 됐다는데 안 움직였어요', say: '그 축 드라이버의 EN 점퍼선과 STEP 선이 빠지지 않았는지, 12 V가 켜져 있는지 봅니다. 고친 뒤 이 단계를 다시 합니다.' };
export const ODD_NOISE = { label: '이상한 소리가 났어요', say: '정지를 누르고 어디서 났는지 봅니다. 벨트 이빨이 건너뛰는 소리면 벨트 장력 (조립 담당), 요람이 걸리는 소리면 걸린 요람과 자리를 메모에 적습니다.' };

/** 레일을 손으로 돌리기 전에 갖출 것: 푸셔 뒤 · 클램프 지나가는 자리 · 높이 가장 높게 */
export function railPrep(ctx) {
  const { cfg, st } = ctx;
  const out = [];
  if (!homed(ctx, 'X')) out.push('HOME x'); else if (st.x > (cfg.x_park ?? 1) + 0.05) out.push(`GO x ${g(cfg.x_park ?? 1)}`);
  if (!homed(ctx, 'C')) out.push('HOME cl');
  if (!homed(ctx, 'Z')) out.push('HOME z');
  out.push('ZSET 10', `GO cl ${g(cfg.cl_open ?? 6.2)}`);
  return out;
}
/** 레일을 JOG로 돌리기 바로 전: 빠진 것만 (푸셔 뒤 · 높이 10 mL 이상 · 클램프 지나가는 자리). 원점은 이미 찾았다고 본다.
 *  레일 원점 찾기 (HOME rail)는 끝나면 클램프를 쉬는 자리로 닫으니, 그 뒤 첫 JOG 앞에서 다시 벌린다 */
export function railOpen(ctx) {
  const { cfg, st } = ctx;
  if (!st) return [];
  const out = [];
  if (st.x > (cfg.x_park ?? 1) + 0.05) out.push(`GO x ${g(cfg.x_park ?? 1)}`);
  if (cfg.z_10 != null && st.z < cfg.z_10 - 0.05) out.push('ZSET 10');
  if (st.cl < (cfg.cl_open ?? 6.2) - 0.05) out.push(`GO cl ${g(cfg.cl_open ?? 6.2)}`);
  return out;
}
export const PREP_CONFIRM = () => ({ title: '레일을 돌릴 준비를 할까요?', body: '푸셔를 뒤로, 높이를 가장 높은 자리로, 클램프를 지나가는 자리로 옮깁니다. 원점을 안 찾은 축은 원점부터 찾습니다 (높이 원점은 맨 아래).', checks: ['깨는 자리 (k0)에 앰플이 없음', '레일 위와 요람 사이에 손 · 공구가 없음'], ok: '준비하기' });

export const SAVE_STEP = (p) => ({ t: '저장', custom: 'save', h: '정한 값을 기계에 저장합니다', p: p ?? '저장해야 전원을 껐다 켜도 남습니다. 저장하기 전 값은 파일로 자동 백업됩니다.' });
