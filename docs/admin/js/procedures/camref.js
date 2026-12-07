// 앰플 기준점 — 카메라로 정렬 자리 맞추기 (12/8). Pi 순서 프로그램이 앰플마다 이 기준에 맞춰 레일을 더 · 덜 보낸다.
// 카메라를 다시 달거나 고정했으면 2단계 (기준점 잡기)만 다시 하고 저장한다. 3단계 거리는 기구라 카메라와 상관없다.
import { g, rest, railPrep, railOpen, PREP_CONFIRM, NOT_MOVING, SAVE_STEP } from './common.js';

const k60 = (c) => c.cfg.k6_k0 ?? 112;

export default {
  id: 'camref', title: '앰플 기준점 — 카메라로 자리 맞춤', group: 'todo', live: null,
  cap: '앰플이 회전 자리 (클러치 가운데)에 정확히 선 모습을 카메라 기준으로 남깁니다. 카메라를 다시 고정한 뒤에도 이것만 다시 합니다',
  memo: (c) => [
    ['앰플 기준점', c.cfg.cam_ref ?? null, 'cam_ref', 'mm'],
    ['카메라 방향', c.cfg.cam_dir ? (c.cfg.cam_dir > 0 ? '오른쪽' : '왼쪽') : null, 'cam_dir'],
    ['기준점 → 깨는 자리', c.cfg.k6_k0 ?? null, 'k6_k0', 'mm'],
    ['레일 1 mm에 사진 속 앰플이 간 양', c.v.ratio ?? null, '', 'mm'],
    ['깨는 자리에서 본 것', c.v.k0 ?? null],
  ],
  summary: (c) => `앰플 기준점: cam_ref ${c.cfg.cam_ref ?? '?'} mm · cam_dir ${c.cfg.cam_dir ?? '?'} · k6_k0 ${c.cfg.k6_k0 ?? '?'} mm` +
    `${c.v.ratio ? ` · 레일 1 mm → 사진 ${c.v.ratio} mm` : ''}${c.v.k0 ? ` · 깨는 자리 ${c.v.k0}` : ''}`,
  steps: [
    { t: '준비', small: '앰플 하나 · 레일 원점',
      h: '앰플 하나를 요람에 꽂고 레일 원점을 찾습니다',
      p: '아무 요람에나 새 앰플 하나를 꽂습니다 (1 mL 추천). 깨는 자리 (k0)에는 앰플이 없어야 합니다. Pi와 카메라를 켜 두고, LIVE 탭에서 카메라 화면이 뜨는지 먼저 봅니다.',
      acts: [
        { label: '레일을 돌릴 준비', cmds: railPrep, confirm: PREP_CONFIRM },
        { label: '레일 원점 찾기', pri: true, cmds: () => ['HOME rail'], confirm: () => ({ title: '레일 원점을 찾을까요?', body: '레일이 길면 한 바퀴 반을 돕니다.', checks: ['레일 주변에 손 · 공구가 없음'], ok: '원점 찾기' }) },
      ],
      canNext: (c) => !!c.st && c.st.homed.includes('R'),
      troubles: [NOT_MOVING] },
    { t: '기준점 잡기', small: '앰플이 회전 모터 위에 딱', custom: 'camref',
      h: '레일을 조금씩 움직여 앰플을 회전 모터 바로 위에 세웁니다',
      p: '눈으로 보며 앰플 (요람)이 회전 받침 · 클러치 가운데에 딱 올라선 자리에서 멈춥니다. 사진이 멈추면 "여기가 기준점"을 누릅니다. 그 순간 사진 속 앰플 가운데가 기준점으로 들어갑니다.',
      canNext: (c) => c.cfg.cam_ref != null && (c.cfg.cam_dir === 1 || c.cfg.cam_dir === -1),
      troubles: [NOT_MOVING,
        { label: '사진이 안 떠요', say: 'Pi가 켜져 있고 LIVE 탭에서 카메라가 보이는지 봅니다. LIVE 탭은 되는데 여기만 안 되면 Pi 코드가 옛 판입니다 — 펌웨어 담당에게 "라이브 서버 다시 올리기 (tools/live.sh push)"를 부탁합니다.' },
        { label: '앰플이 사진 가장자리에 걸려요', say: '카메라가 많이 돌아간 것입니다. 카메라 각도를 고쳐 앰플이 사진 가운데 근처에 오게 한 뒤 다시 잡습니다. 몇 도 틀어진 정도는 기준점을 다시 잡는 것으로 됩니다.' }] },
    { t: '깨는 자리까지 거리', small: '기구 — 처음 한 번',
      h: (c) => `기준점에서 ${g(k60(c))} mm 보내 앰플이 깨는 자리 가운데에 서는지 봅니다`,
      p: '깨는 자리 = 푸셔 머리 앞 (k0). 지나쳐 멈췄으면 +, 못 미쳤으면 −로 어긋난 양을 넣고 고칩니다. 이 거리는 기구라 카메라를 다시 달아도 바뀌지 않습니다 — 이미 맞췄으면 건너뜁니다. 다 보면 클램프를 쉬는 자리로 돌려 둡니다 (평소엔 벌려 두지 않음).',
      acts: [
        { label: (c) => `깨는 자리로 보내기 (${g(k60(c))} mm)`, pri: true, cmds: (c) => [...railOpen(c), `JOG rail ${g(k60(c))}`],
          confirm: () => ({ title: '앰플을 깨는 자리로 보낼까요?', body: '레일이 천천히 돕니다. 깨지는 않습니다.', checks: ['앰플이 기준점 (회전 자리)에 서 있음', '푸셔는 뒤, 높이는 가장 높게 (1단계 준비)'], ok: '보내기' }) },
        { label: '기준점으로 되돌리기', cmds: (c) => [...railOpen(c), `JOG rail -${g(k60(c))}`] },
        { label: '끝 — 클램프를 쉬는 자리로', cmds: (c) => [`GO cl ${g(rest(c.cfg))}`] },
      ],
      fields: [{ key: 'k0_off', label: '깨는 자리 가운데에서 어긋난 양 — 지나쳤으면 +, 못 미쳤으면 −', unit: 'mm' }],
      apply: [{ label: '거리 고치고 그 자리에서 다시 보기', need: 'k0_off', cmds: (c) => { const d = c.v.k0_off; delete c.v.k0_off; return [`SET k6_k0 ${g(k60(c) - d)}`, ...railOpen(c), `JOG rail ${g(-d)}`]; } }],
      ask: { q: '앰플이 깨는 자리 가운데 (푸셔 머리 앞)에 섰나요?', opts: [
        { label: '가운데에 섰어요', desc: '이 거리를 씁니다.', ok: true, set: { k0: '가운데' } },
        { label: '어긋났어요', desc: '위 칸에 어긋난 양을 넣고 "거리 고치고 다시 보기"를 누릅니다.', stay: true, say: '어긋난 양을 넣고 고친 뒤, 다시 보고 "가운데에 섰어요"를 고릅니다.' },
      ] },
      troubles: [NOT_MOVING] },
    SAVE_STEP('기준점 · 카메라 방향 · 거리가 저장됩니다. Pi 순서 프로그램은 다음에 버튼을 누를 때부터 이 값을 씁니다 (저장 전에도 지금 값을 읽지만, 전원을 끄면 사라집니다).'),
  ],
};
