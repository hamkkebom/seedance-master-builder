// 수노 모델 — 새 곡은 언제나 V6.1 하나로 만든다 (2026-12-31 사용자: 「6.1만」).
//   근거: docs.sunoapi.org 「Generate Music」(2026-12) — V6_1. help.suno.com 「v6.1 FAQ」 — [꼬리표]를 더 잘 따르고 듀엣이 나아졌다
export const SUNO_MODEL = 'V6_1';
// 이 날 전에 만든 곡은 V6 가 기본이었다
const SINCE_V6_1 = Date.parse('2026-12-31T12:00:00+09:00');

const MODEL_NAME = /^V\d+(?:_[A-Z0-9]+)*$/;
const nameOf = (value: unknown) => (typeof value === 'string' && MODEL_NAME.test(value) ? value : '');

// 수노의 곡 정보(record-info)에 있는 부탁 글(param, JSON 글자)에서 그 곡의 모델을 읽는다. 없으면 빈 글자
export function songModel(info: unknown) {
  let param: unknown = info && typeof info === 'object' ? (info as Record<string, unknown>).param : null;
  if (typeof param === 'string') { try { param = JSON.parse(param); } catch { param = null; } }
  return nameOf(param && typeof param === 'object' ? (param as Record<string, unknown>).model : '');
}

// 이어 만들기는 원래 곡과 같은 모델이어야 한다 (docs.sunoapi.org 「Extend Music」).
// 곡 정보 → 메이커가 보낸 값 → 만든 날 차례로 본다. 옛 곡(V6·V6_WILD·V6_MINI)도 그대로 이어 만들 수 있다
export function sourceModel(info: unknown, told: unknown, madeAt: unknown) {
  const at = madeAt instanceof Date ? madeAt.getTime() : Date.parse(String(madeAt ?? ''));
  return songModel(info) || nameOf(told) || (at < SINCE_V6_1 ? 'V6' : SUNO_MODEL);
}
