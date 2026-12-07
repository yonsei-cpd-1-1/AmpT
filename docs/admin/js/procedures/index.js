// 시험 목록 (남은 것부터). 새 시험은 파일을 하나 만들고 여기에 더한다.
import camref from './camref.js';
import t5 from './t5-rail-lap.js';
import t6 from './t6-cradles.js';
import t4 from './t4-servo.js';
import drag from './drag.js';
import t8 from './t8-break.js';
import clutch from './clutch.js';

export const PROCS = [camref, t5, t6, t4, drag, t8, clutch];
// 아직 화면이 없는 것 — 목록에 자리만 보인다
export const LATER = [
  { title: '시험 9 — 10개 연속', cap: '연속 동작 화면에서 합니다 (준비 중).' },
  { title: '다시 하기 — 방향과 원점 처음 한 번 · 시험 1 (푸셔) · 2 (높이) · 3 (클램프) · 7 (첫 파단)', cap: '이미 통과한 시험입니다. 다시 해야 하면 조작 화면과 설정값 화면에서 합니다.' },
];
