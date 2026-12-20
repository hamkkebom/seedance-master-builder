// 「앞문」 시험(gate · auth · config · messages)이 함께 쓰는 도구.
// 이 파일을 그냥 실행하면 아무 일도 하지 않는다 (「node --test」가 test/ 아래 파일을 모두 돌려도 괜찮게 — 맨 위에서 하는 일이 없다).
// 공용 도구(harness.mjs)에 없어서 여기 둔 것:
//   · spec 4.4 의 문장 목록 (spec 파일은 저장소 밖에 있어 CI 에는 없다 → 여기 옮겨 적었다. 서버 코드에서 가져오지 않는다)
//   · 금지 낱말(spec 0) 검사 · 거절 답의 모양 검사 · CORS 머리말
//   · 날 소켓 HTTP 손님: 이상한 요청 줄, 머리말만 보내고 본문은 나중에, 서버가 연결을 닫는 때를 본다
//   · 강제 GC 뒤 메모리 재기 (본문을 쌓아 두지 않는지)
//   · 손으로 답을 정하는 가짜 발급처(fetch 한 개) — auth.mjs 를 서버 없이 시험한다
//   · 소스의 문자열 리터럴 훑기 (목록을 거치지 않는 한국어 문장 찾기)
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import v8 from 'node:v8';
import vm from 'node:vm';

/* ---------- spec 4.4: 코드 → [상태, Retry-After(없으면 0), 문장] ---------- */
export const SPEC_MESSAGES = Object.freeze({
  origin: [403, 0, '메이커에서만 쓸 수 있어요.'],
  not_found: [404, 0, '없는 경로입니다.'],
  local_only_pair: [501, 0, '팀 서버는 연결하기가 필요 없어요. 메이커에 로그인만 하면 돼요.'],
  local_only_account: [501, 0, '팀 서버의 Higgsfield 계정은 관리자가 서버 설정에서 관리해요. 계정을 더하거나 다시 로그인하려면 관리자에게 말해 주세요.'],
  // 계정 고르기 (서버에 Higgsfield 계정이 둘 이상일 때만)
  account_unknown: [404, 0, '없는 계정이에요.'],
  account_busy: [409, 0, '지금 만들기 요청을 접수하고 있어요. 끝난 뒤 계정을 바꿔 주세요.'],
  account_check_first: [409, 0, '방금 요청이 접수됐는지 아직 확인하지 못했어요. 목록을 먼저 확인하고, 2분 뒤 계정을 바꿔 주세요.'],
  account_not_ready: [409, 0, '그 계정은 지금 쓸 수 없어요. 관리자에게 알려 주세요.'],
  account_save_failed: [500, 0, '고른 계정을 저장하지 못해 바꾸지 않았어요. 관리자에게 알려 주세요.'],
  account_changed: [409, 0, '접수하는 사이에 계정이 바뀌었어요. 접수되지 않았고 크레딧도 쓰이지 않았어요. 계정을 확인하고 다시 눌러 주세요.'],
  account_none: [403, 0, '아직 쓸 수 있는 크레딧이 없어요. 마스터에게 크레딧을 넣어 달라고 해 주세요.'],
  account_gone: [403, 0, '마스터가 정해 준 Higgsfield 계정이 지금 서버에 없어요. 마스터에게 「쓸 계정」을 다시 정해 달라고 해 주세요.'],
  account_not_yours: [403, 0, '이 Higgsfield 계정은 쓸 수 없어요. 계정이 바뀌었을 수 있으니 다시 골라 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  account_choose: [409, 0, '어느 Higgsfield 계정으로 만들지 먼저 골라 주세요 (🎞 만든 영상 → 👤 내가 쓸 계정). 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  job_not_yours: [403, 0, '내가 쓸 수 없는 Higgsfield 계정으로 만든 것이라 가져올 수 없어요.'],
  admin_only: [403, 0, '마스터만 볼 수 있어요.'],
  user_limit_day: [429, 0, '오늘 내가 쓸 수 있는 크레딧({limit})을 넘어요 (지금까지 {used}). 내일 다시 만들거나 마스터에게 하루 한도를 늘려 달라고 해 주세요.'],
  user_limit_month: [429, 0, '이번 달 내가 쓸 수 있는 크레딧({limit})을 넘어요 (지금까지 {used}). 다음 달 1일에 새로 시작해요. 더 필요하면 마스터에게 추가 크레딧을 부탁해 주세요.'],
  usage_failed: [500, 0, '크레딧 사용 기록을 적지 못해 만들지 않았어요. 관리자에게 알려 주세요.'],
  account_missing: [409, 0, '이것을 만든 Higgsfield 계정이 지금 서버에 없어요. 관리자에게 알려 주세요.'],
  draft_other_account: [409, 0, '이 초안은 다른 Higgsfield 계정({account})으로 만들었어요. 그 계정을 고른 뒤 확정해 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  pass_missing: [401, 0, '영상을 만들려면 메이커에 비밀번호로 로그인해 주세요.'],
  pass_expired: [401, 0, '로그인한 지 12시간이 지났어요. 다시 로그인해 주세요. 만들던 영상은 그대로 있어요.'],
  pass_invalid: [401, 0, '로그인 정보가 더는 맞지 않아요(비밀번호가 바뀌었을 수 있어요). 다시 로그인해 주세요.'],
  auth_unavailable: [503, 60, '로그인 확인이 잠시 안 되고 있어요. 1분 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  busy: [503, 30, '지금 다른 분의 요청을 처리하고 있어요. 30초쯤 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  not_ready: [503, 15, '서버가 켜지는 중이에요. 잠시 뒤 다시 눌러 주세요.'],
  draining: [503, 60, '서버를 새로 켜는 중이에요. 1분 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  paused: [503, 0, '지금은 관리자가 만들기를 잠시 멈춰 두었어요. 관리자에게 물어봐 주세요.'],
  no_volume: [503, 0, '서버 저장 공간이 연결되지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-1)'],
  state: [503, 0, '서버가 오늘 만든 수를 읽지 못해 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-2)'],
  config: [503, 0, '서버 설정이 덜 끝났어요. 관리자에게 알려 주세요. (안내 번호 S-3)'],
  hf_login: [503, 0, '서버의 Higgsfield 로그인이 풀렸어요. 관리자에게 알려 주세요. 다시 연결되면 바로 만들 수 있어요. (안내 번호 S-4)'],
  hf_account: [503, 0, '서버가 정해진 Higgsfield 계정이 아닌 계정에 연결돼 있어요. 관리자에게 알려 주세요. (안내 번호 S-5)'],
  hf_workspace: [503, 0, '서버가 쓸 Higgsfield 작업공간이 정해지지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-6)'],
  program_missing: [503, 0, '서버에 Higgsfield 프로그램이 없어요. 관리자에게 알려 주세요. (안내 번호 S-7)'],
  auth_unsafe: [503, 0, '로그인 확인 서버가 올바르게 설정되지 않아 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-8)'],
  hf_unreachable: [503, 60, 'Higgsfield와 연결이 잠시 안 되고 있어요. 1분 뒤 다시 눌러 주세요.'],
  hf_credits: [402, 0, 'Higgsfield 크레딧이 부족해요. 관리자가 충전한 뒤 다시 눌러 주세요.'],
  hf_error: [502, 0, 'Higgsfield가 요청을 받지 않았어요. 잠시 뒤 다시 눌러 주세요.'],
  unknown_state: [504, 0, '접수됐는지 확인하지 못했어요. 「만든 영상」에 새 영상이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.'],
  unknown_state_board: [504, 0, '접수됐는지 확인하지 못했어요. 콘티 목록에 새 그림이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.'],
  in_progress: [409, 0, '같은 요청을 이미 접수하고 있어요. 잠시 뒤 목록을 확인해 주세요.'],
  check_first: [409, 0, '방금 요청이 접수됐는지 확인하지 못했어요. 목록을 먼저 확인하고, 없으면 2분 뒤 다시 눌러 주세요.'],
  limit_video: [429, 0, '오늘 팀 전체가 만들 수 있는 영상 수({limit}개)를 다 썼어요. 내일 0시부터 다시 만들 수 있어요. 급하면 관리자에게 한도를 늘려 달라고 해 주세요.'],
  limit_seconds: [429, 0, '오늘 팀 전체 영상 길이 한도({limit}초 중 {used}초 사용)를 넘어요. 더 짧게 만들거나 내일 만들어 주세요.'],
  limit_board: [429, 0, '오늘 팀 전체가 만들 수 있는 콘티 수({limit}장)를 다 썼어요. 내일 0시부터 다시 만들 수 있어요. 급하면 관리자에게 한도를 늘려 달라고 해 주세요.'],
  limit_credits: [429, 0, '오늘 팀 전체 크레딧 한도({limit})를 넘어요. 내일 다시 만들거나 관리자에게 알려 주세요.'],
  job_too_costly: [400, 0, '이 설정은 한 번에 쓸 수 있는 크레딧({limit})을 넘어요. 길이나 해상도를 낮춰 주세요.'],
  save_failed: [500, 0, '오늘 만든 수를 기록하지 못해 만들지 않았어요. 관리자에게 알려 주세요.'],
  slow_upload: [408, 0, '사진을 올리는 데 너무 오래 걸렸어요. 인터넷 연결을 확인하고 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  board_not_ours: [404, 0, '메이커로 만든 콘티가 아니라서 가져올 수 없어요.'],
  // 앞 편 영상 이어 받기 (서버에만 — 긴 노래 영상을 나눠 만들 때)
  prev_other_account: [409, 0, '앞 편 영상은 다른 Higgsfield 계정({account})으로 만들었어요. 그 계정을 고른 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  prev_fetch: [502, 0, '앞 편 영상을 받지 못했어요. 잠시 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  prev_cut: [500, 0, '앞 편 영상의 끝부분을 잘라 내지 못했어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  prev_unsupported: [503, 0, '이 서버는 아직 앞 편 영상을 이어 받을 수 없어요. 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  // 목소리 바꾸기 (서버에만)
  voice_other_account: [409, 0, '이 영상은 다른 Higgsfield 계정({account})으로 만들었어요. 그 계정을 고른 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  voice_unsupported: [503, 0, '이 서버는 아직 목소리를 바꿀 수 없어요. 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  voice_fetch: [502, 0, '원본 영상을 받지 못했어요. 잠시 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  voice_cut: [500, 0, '원본 영상을 준비하지 못했어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.'],
  voice_not_ours: [404, 0, '메이커에서 목소리를 바꾼 영상이 아니라서 보여 줄 수 없어요.'],
  voice_show_fetch: [502, 0, '원본 영상이나 새 목소리를 받지 못했어요. 잠시 뒤 다시 눌러 주세요.'],
  edit_unsupported: [503, 0, '이 서버는 아직 완성본을 구울 수 없어요. 관리자에게 알려 주세요.'],
  edit_busy: [503, 60, '지금 굽고 있는 영상이 많아요. 앞의 것이 끝난 뒤 다시 눌러 주세요.'],
  edit_gone: [404, 0, '굽던 작업을 찾지 못했어요. 서버가 새로 켜졌거나 시간이 오래 지났어요. 「완성본 굽기」를 다시 눌러 주세요.'],
  edit_failed: [500, 0, '완성본을 굽지 못했어요. 재료 파일이 온전한지 확인하고 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요.'],
  edit_slow: [500, 0, '굽는 데 너무 오래 걸려 멈췄어요. 길이를 나눠 굽거나 잠시 뒤 다시 눌러 주세요.'],
  voice_merge: [500, 0, '새 목소리를 영상에 입히지 못했어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요.'],
  unknown_state_voice: [504, 0, '접수됐는지 확인하지 못했어요. 「만든 영상」에 새 목소리 변경본이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.'],
  internal: [500, 0, '서버에서 오류가 났어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요.'],
});

// spec 4.4 의 입력 검사 문장 (code 는 모두 bad_input). 「참조 사진은 N장까지예요.」는 N 자리에 숫자가 들어간다
export const SPEC_INPUT_TEXTS = Object.freeze([
  '값이 올바르지 않습니다.',
  '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진·영상은 하나씩 먼저 올려요.',
  '요청 본문이 JSON이 아니거나 너무 큽니다.',
  '초안 번호가 올바르지 않습니다.',
  '확정할 초안을 찾지 못했어요.',
  '초안이 다 만들어진 뒤에 확정할 수 있어요.',
  '프롬프트가 비어 있습니다.',
  '프롬프트가 너무 깁니다.',
  '프롬프트는 -로 시작할 수 없습니다.',
  '길이는 4~30초여야 합니다.',
  '허용되지 않은 화면 비율입니다.',
  '허용되지 않은 해상도입니다.',
  '사진은 PNG·JPG·WEBP만 쓸 수 있어요.',
  '사진 한 장은 30MB까지예요.',
  '사진 파일이 올바르지 않아요.',
  '콘티 번호가 올바르지 않습니다.',
  '콘티가 다 그려진 뒤에 쓸 수 있어요.',
  '콘티 그림을 받지 못했어요.',
  '콘티 그림이 30MB를 넘어 참조로 쓸 수 없어요.',
  '콘티 그림을 받지 못했어요. 잠시 뒤 다시 눌러 주세요.',
  '콘티 프롬프트가 비어 있습니다.',
  '콘티 프롬프트가 너무 깁니다.',
  '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진은 하나씩 먼저 올려요.',
  '프롬프트에 쓸 수 없는 글자가 들어 있어요.',
]);
export const SPEC_PHOTO_COUNT_TEXT = /^참조 사진은 (\d+|\$\{\})장까지예요\.$/;   // 숫자 또는 템플릿 자리
// spec 4.4: 도우미의 이 문장은 서버에서 쓰지 않는다 (그림은 서버가 받는다)
export const SPEC_REPLACED_TEXT = '콘티 그림을 받지 못했어요. 인터넷 연결을 확인해 주세요.';

/* ---------- spec 0: 서버 문장에 들어가면 안 되는 낱말 ---------- */
export const BANNED_WORDS = Object.freeze(['도우미', '이 컴퓨터', '터미널', 'npm', 'CLI', 'SEEDANCE_', 'HIGGSFIELD_', 'Railway', 'Supabase']);
const BANNED_CHECKS = Object.freeze([
  ['도우미', /도우미/], ['이 컴퓨터', /이\s*컴퓨터/], ['터미널', /터미널/], ['npm', /\bnpm\b/i], ['CLI', /\bcli\b/i],
  ['SEEDANCE_', /SEEDANCE_/], ['HIGGSFIELD_', /HIGGSFIELD_/], ['Railway', /railway/i], ['Supabase', /supabase/i],
]);
// 글에 들어 있는 금지 낱말들 (없으면 빈 배열). npm · CLI · Railway · Supabase 는 대소문자를 가리지 않는다 — 「railway」도 같은 낱말이다
export function findBanned(text) {
  const value = String(text ?? '');
  return BANNED_CHECKS.filter(([, pattern]) => pattern.test(value)).map(([word]) => word);
}
export function assertNoBannedWord(text, where = '') {
  assert.deepEqual(findBanned(text), [], `서버 문장에 금지 낱말(spec 0)이 있어요${where ? ` — ${where}` : ''}: ${String(text).slice(0, 200)}`);
}

/* ---------- spec 4.1 · 4.2 의 값 ---------- */
export const corsFor = (origin) => ({
  'access-control-allow-origin': origin,
  vary: 'Origin',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-helper-token, x-request-id, x-maker-client, x-maker-account',
  'access-control-expose-headers': 'retry-after',
  'access-control-max-age': '600',
});
export const HEALTH_KEYS = Object.freeze(['app', 'auth', 'cli', 'features', 'notice', 'ok', 'paired', 'problems', 'ready', 'server', 'serverTime', 'version']);
export const HEALTH_AUTH_VALUES = Object.freeze(['none', 'ok', 'expired', 'invalid', 'unavailable']);

const BOARD_ID = 'b0000000-0000-4000-8000-00000000000b';   // 모양만 맞는 번호 (어디에도 없는 콘티)
// 통행증 뒤의 경로 전부 (spec 4.3). 본문은 「통과했다면 정말 만들었을」 온전한 요청이다 — 막지 못하면 CLI 기록에 남는다
export const GATED_ROUTES = Object.freeze([
  { method: 'GET', path: '/diag' },
  { method: 'GET', path: '/accounts' },
  { method: 'GET', path: '/account' },
  { method: 'GET', path: '/list' },
  { method: 'GET', path: '/cost?duration=5&aspect_ratio=9:16&resolution=720p' },
  { method: 'POST', path: '/generate', body: { prompt: '앞문 시험 — 창가의 고양이', duration: 5, aspect_ratio: '9:16', resolution: '720p' }, create: true },
  { method: 'GET', path: '/storyboard/cost?aspect_ratio=16:9' },
  { method: 'GET', path: '/storyboard/list' },
  { method: 'POST', path: '/storyboard', body: { prompt: '앞문 시험 콘티 — 4컷', aspect_ratio: '16:9' }, create: true },
  { method: 'GET', path: `/storyboard/image?id=${BOARD_ID}` },
]);
// PC 전용 경로 (spec 4.1-3): 통행증을 보기 전에 501. 계정 고르기(/accounts/select)는 계정이 하나인 서버에서만 501 이다
export const LOCAL_ONLY_ROUTES = Object.freeze([
  ['/pair-confirm', 'local_only_pair'], ['/unpair', 'local_only_pair'],
  ['/accounts/add', 'local_only_account'], ['/accounts/select', 'local_only_account'], ['/accounts/remove', 'local_only_account'], ['/relogin', 'local_only_account'],
]);

/* ---------- 답의 모양 ---------- */
export function assertJsonHeaders(r, where = '') {
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8', `Content-Type ${where}`);
  assert.equal(r.headers['cache-control'], 'no-store', `Cache-Control ${where}`);
}
export const specText = (code, vars = {}) => SPEC_MESSAGES[code][2].replace(/\{(\w+)\}/g, (_, name) => String(vars[name]));

// 거절 답 하나가 spec 대로인가: 상태 · { error, code } · 문장 · Retry-After · 머리말 · 금지 낱말
// cors: 출처 글자(그 출처의 CORS 머리말이 있어야 한다) | false(CORS 머리말이 하나도 없어야 한다) | undefined(보지 않는다)
export function assertRefusal(r, code, { vars, where = '', cors } = {}) {
  const [status, retryAfter] = SPEC_MESSAGES[code];
  const label = `${where} → ${r.status} ${r.text.slice(0, 160)}`;
  assert.equal(r.status, status, label);
  assert.ok(r.json && typeof r.json === 'object', `JSON 본문이 아니에요 ${label}`);
  assert.deepEqual(Object.keys(r.json).sort(), ['code', 'error'], label);
  assert.equal(r.json.code, code, label);
  assert.equal(r.json.error, specText(code, vars), label);
  assert.equal(r.headers['retry-after'], retryAfter ? String(retryAfter) : undefined, `Retry-After ${label}`);
  assertJsonHeaders(r, label);
  assertNoBannedWord(r.json.error, label);
  if (cors === false) assertNoCors(r, label);
  else if (cors) assertCors(r, cors, label);
}
export function assertCors(r, origin, where = '') {
  for (const [name, value] of Object.entries(corsFor(origin))) assert.equal(r.headers[name], value, `${name} ${where}`);
  assert.equal(r.headers['access-control-allow-private-network'], undefined, `사설망 머리말은 없어야 해요 ${where}`);
}
export function assertNoCors(r, where = '') {
  const names = Object.keys(r.headers).filter((name) => name.startsWith('access-control-'));
  assert.deepEqual(names, [], `허용하지 않은 출처에는 CORS 머리말이 없어야 해요 ${where}`);
}

/* ---------- 날 소켓 HTTP 손님 ---------- */
// 요청 줄과 머리말을 글자 그대로 만든다. headers: [[이름, 값], …] (같은 이름을 두 번 보낼 수 있다) 또는 객체
export function rawHead({ method = 'GET', target = '/', headers = [], version = '1.1' } = {}) {
  const lines = [`${method} ${target} HTTP/${version}`];
  for (const [name, value] of Array.isArray(headers) ? headers : Object.entries(headers)) lines.push(`${name}: ${value}`);
  return `${lines.join('\r\n')}\r\n\r\n`;
}

// 연결 하나를 열어 손으로 쓴다.
//   write(data) → 다 내보냈으면 true, 연결이 이미 끊겼으면 false (던지지 않는다)
//   response    → 답 하나 { status, headers(소문자), rawHeaders, text, json, ms } (Content-Length 만큼 읽으면 끝난 것으로 본다)
//   closed      → 연결이 닫히면 { ms(연 뒤로), byPeer(서버가 먼저 끝냈는가) }
export function rawOpen(port) {
  const started = performance.now();
  const socket = net.connect({ port, host: '127.0.0.1' });
  socket.setNoDelay(true);
  let buffer = Buffer.alloc(0);
  let head = null;
  let bodyAt = -1;
  let settled = false;
  let peerEnded = false;
  let resolveResponse, rejectResponse, resolveClosed;
  const response = new Promise((resolve, reject) => { resolveResponse = resolve; rejectResponse = reject; });
  response.catch(() => {});   // 답을 기다리지 않는 시험에서 「처리 안 된 거절」이 되지 않게
  const closed = new Promise((resolve) => { resolveClosed = resolve; });

  function tryFinish(final) {
    if (settled) return;
    if (!head) {
      const at = buffer.indexOf('\r\n\r\n');
      if (at === -1) {
        if (final) { settled = true; rejectResponse(new Error(`답 없이 연결이 끝났어요 (${buffer.length}바이트 받음)`)); }
        return;
      }
      const lines = buffer.subarray(0, at).toString('latin1').split('\r\n');
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0]);
      if (!m) { settled = true; rejectResponse(new Error(`HTTP 답이 아니에요: ${lines[0].slice(0, 80)}`)); return; }
      const rawHeaders = lines.slice(1).map((line) => { const cut = line.indexOf(':'); return [line.slice(0, cut).trim(), line.slice(cut + 1).trim()]; });
      const headers = {};
      for (const [name, value] of rawHeaders) { const key = name.toLowerCase(); headers[key] = key in headers ? `${headers[key]}, ${value}` : value; }
      head = { status: Number(m[1]), headers, rawHeaders };
      bodyAt = at + 4;
    }
    const declared = head.headers['content-length'] === undefined ? null : Number(head.headers['content-length']);
    const have = buffer.length - bodyAt;
    const empty = head.status === 204 || head.status === 304 || declared === 0;
    if (!empty && !final && (declared === null || have < declared)) return;
    settled = true;
    const text = buffer.subarray(bodyAt, declared === null ? buffer.length : bodyAt + declared).toString('utf8');
    let json = null;
    try { json = JSON.parse(text); } catch { /* JSON 이 아닌 답 */ }
    resolveResponse({ ...head, text, json, ms: Math.round(performance.now() - started) });
  }

  socket.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); tryFinish(false); });
  socket.on('end', () => { peerEnded = true; tryFinish(true); });
  socket.on('error', () => { /* 서버가 먼저 끊으면 쓰기 오류가 난다 — close 가 알린다 */ });
  socket.on('close', () => { tryFinish(true); resolveClosed({ ms: Math.round(performance.now() - started), byPeer: peerEnded }); });

  return {
    socket, response, closed,
    write(data) {
      return new Promise((resolve) => {
        if (socket.destroyed || socket.writableEnded) { resolve(false); return; }
        socket.write(data, (error) => resolve(!error));
      });
    },
    destroy() { socket.destroy(); },
  };
}

// 요청 하나를 보내고 답을 받는다. 본문을 다 보내지 않으려면 body 를 일부만 주고 keep: true (연결을 돌려받아 더 쓴다)
export async function rawRequest(port, { method = 'GET', target = '/', headers = [], body, keep = false, version } = {}) {
  const conn = rawOpen(port);
  const list = Array.isArray(headers) ? headers.slice() : Object.entries(headers);
  if (!list.some(([name]) => name.toLowerCase() === 'host')) list.unshift(['Host', `127.0.0.1:${port}`]);
  await conn.write(rawHead({ method, target, headers: list, version }));
  if (body !== undefined && body !== null) await conn.write(body);
  try {
    const answer = await conn.response;
    return keep ? { ...answer, conn } : answer;
  } finally {
    if (!keep) conn.destroy();
  }
}

/* ---------- 메모리 ---------- */
let collect = null;
// 플래그 없이 띄운 시험 프로세스에서도 GC 를 부른다
export function forceGc() {
  if (!collect) { v8.setFlagsFromString('--expose-gc'); collect = vm.runInNewContext('gc'); }
  collect();
  collect();
}
// 지금 살아 있는 것의 크기(MB): JS 힙 + Buffer 같은 바깥 메모리. 받은 본문을 쌓아 두면 여기에 그대로 보인다
export function liveMemoryMb() {
  forceGc();
  const m = process.memoryUsage();
  return Math.round((m.heapUsed + m.external) / 1048576);
}

/* ---------- 로그 모으기 ---------- */
export function collectLog() {
  const lines = [];
  const add = (level) => (msg, fields) => { lines.push({ level, msg, ...(fields && typeof fields === 'object' ? fields : {}) }); };
  return { log: { info: add('info'), warn: add('warn'), error: add('error') }, lines, text: () => lines.map((line) => JSON.stringify(line)).join('\n') };
}

/* ---------- 손으로 답을 정하는 가짜 발급처 (fetch 한 개) ---------- */
const PASS_SHAPE = /^mk1\.(\d{10,16})\.([0-9a-f]{64})$/;
export const sha256Hex = (text) => createHash('sha256').update(String(text)).digest('hex');
export const EMPTY_SECRET_KEY = () => createHash('sha256').update('seedance-maker||').digest();   // spec 5: 비밀 값이 빈 발급처의 열쇠
export const signPass = (key, exp) => createHmac('sha256', key).update(String(exp)).digest('hex');

// 진짜 fetch 처럼: 기다리는 동안 signal 이 끊기면 그 이유로 거절한다
function untilAbort(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const cut = () => reject(signal.reason || new DOMException('aborted', 'AbortError'));
    if (signal.aborted) { cut(); return; }
    signal.addEventListener('abort', cut, { once: true });
    promise.then((value) => { signal.removeEventListener('abort', cut); resolve(value); }, (error) => { signal.removeEventListener('abort', cut); reject(error); });
  });
}

// scriptedIssuer({ now }) → { authUrl, fetchImpl, mint, calls, callsFor, real, forged, reset, setRule, hold, release, json, accept, refuse, likeSpec }
//   규칙 이름: 'ok'(spec 8 그대로) · 'down'(연결 실패) · 'hang'(답 없음 — signal 로만 끝난다) · 'refuse-all' · 'accepts-everything' · 'accepts-empty-key'
//   규칙 함수: (call, issuer) => Response | Error(던진다) | Promise   — call = { url, init, method, token, exp, signedBy: 'real'|'empty'|'other'|'' }
export function scriptedIssuer({ now, authUrl = 'https://issuer-fake.supabase.co/functions/v1/seedance-maker' } = {}) {
  const realKey = randomBytes(32);   // 띄울 때마다 새 열쇠 — 파일에 비밀 값처럼 보이는 글자를 두지 않는다
  const emptyKey = EMPTY_SECRET_KEY();
  const records = [];
  const minted = new Set();
  let rule = 'ok';
  let gate = null;
  const signerOf = (token) => {
    const m = PASS_SHAPE.exec(token);
    if (!m) return '';
    if (m[2] === signPass(realKey, m[1])) return 'real';
    return m[2] === signPass(emptyKey, m[1]) ? 'empty' : 'other';
  };
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
  const refuse = () => json(401, { ok: false, reason: 'invalid' });
  const accept = (call, more = {}) => json(200, { ok: true, app: 'seedance-maker', expiresAt: call.exp, ...more });
  // spec 8 의 판정: 모양 · 만료(지금보다 작으면 틀림) · 서명
  const likeSpec = (call, key = realKey) => (call.exp !== null && call.exp >= now() && call.signature === signPass(key, call.exp) ? accept(call) : refuse());
  const named = {
    ok: (call) => likeSpec(call),
    down: () => new TypeError('fetch failed'),
    hang: (call) => untilAbort(new Promise(() => {}), call.init.signal),
    'refuse-all': () => refuse(),
    'accepts-everything': (call) => (call.exp !== null ? accept(call) : refuse()),
    'accepts-empty-key': (call) => likeSpec(call, emptyKey),
  };
  const issuer = {
    authUrl, json, accept, refuse, likeSpec,
    async fetchImpl(url, init = {}) {
      const bearer = String(new Headers(init.headers || {}).get('authorization') || '').replace(/^Bearer\s+/i, '');
      const m = PASS_SHAPE.exec(bearer);
      const call = { url: String(url), init, method: String(init.method || 'GET'), token: bearer, exp: m ? Number(m[1]) : null, signature: m ? m[2] : '', signedBy: signerOf(bearer), at: now(), answered: false };
      records.push(call);
      if (gate) await untilAbort(gate.promise, init.signal);
      const answer = await (typeof rule === 'function' ? rule(call, issuer) : named[rule](call));
      call.answered = true;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    mint({ expInMs = 3_600_000, exp, key = 'real' } = {}) {
      let at = exp === undefined ? Math.floor(now() + Number(expInMs)) : Number(exp);
      if (exp === undefined) { while (minted.has(`${key}:${at}`)) at += 1; }   // 연달아 만든 통행증이 같지 않게
      minted.add(`${key}:${at}`);
      const signature = key === 'wrong' ? randomBytes(32).toString('hex') : signPass(key === 'empty' ? emptyKey : realKey, at);
      return `mk1.${at}.${signature}`;
    },
    calls: () => records.slice(),
    callsFor: (token) => records.filter((call) => call.token === token),
    real: () => records.filter((call) => call.signedBy === 'real'),
    forged: () => records.filter((call) => call.signedBy !== 'real'),
    reset() { records.length = 0; },
    setRule(next) {
      if (typeof next !== 'function' && !named[next]) throw new TypeError(`모르는 규칙: ${next}`);
      rule = next;
    },
    // 답을 잡아 둔다 (요청은 기록된다) → release() 때 한꺼번에 답한다
    hold() { if (!gate) { let open; const promise = new Promise((resolve) => { open = resolve; }); gate = { promise, open }; } },
    release() { if (gate) { const { open } = gate; gate = null; open(); } },
  };
  return issuer;
}

/* ---------- 앱 하나를 http 로 (harness 를 거치지 않고 loadConfig 로 만든 설정을 시험할 때) ---------- */
export async function serveApp(app) {
  const server = http.createServer(app.handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const { port } = server.address();
  return {
    port,
    request: (method, target, { headers = [], body } = {}) => {
      const list = Array.isArray(headers) ? headers.slice() : Object.entries(headers);
      const payload = body === undefined ? undefined : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      if (payload) list.push(['Content-Type', 'application/json'], ['Content-Length', String(payload.length)]);
      return rawRequest(port, { method, target, headers: list, body: payload });
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(() => resolve()); });
    },
  };
}

/* ---------- 소스의 문자열 리터럴 훑기 ---------- */
const WORD = /[A-Za-z0-9_$]/;
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
export const HANGUL = /[가-힣]/;

// JS 소스에서 주석 · 문자열 · 템플릿 · 정규식을 가려낸다 → [{ type: 'string'|'template'|'regex'|'comment', text, start, end, line, closed }]
//   string · template 의 text 는 따옴표 안쪽 그대로 (템플릿의 ${…} 는 '${}' 로 줄이고 그 안의 문자열은 따로 낸다)
//   closed 가 false 인 것이 있으면 훑기가 길을 잃은 것이다 (시험이 그것부터 확인한다)
export function scanLiterals(source) {
  const found = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  let last = '';   // 바로 앞의 뜻 있는 토큰 — 「/」가 정규식의 시작인지 나눗셈인지 가른다
  const regexHere = () => last === '' || (WORD.test(last[0]) ? REGEX_AFTER_WORD.has(last) : !')]}'.includes(last));

  function quoted(quote) {
    const start = i, startLine = line;
    let text = '';
    i += 1;
    while (i < n && source[i] !== quote && source[i] !== '\n') {
      if (source[i] === '\\') { text += source.slice(i, i + 2); i += 2; continue; }
      text += source[i];
      i += 1;
    }
    const closed = source[i] === quote;
    if (closed) i += 1;
    found.push({ type: 'string', text, start, end: i, line: startLine, closed });
  }
  function template() {
    const start = i, startLine = line;
    let text = '';
    let closed = false;
    i += 1;
    while (i < n) {
      const c = source[i];
      if (c === '\\') { text += source.slice(i, i + 2); i += 2; continue; }
      if (c === '`') { i += 1; closed = true; break; }
      if (c === '$' && source[i + 1] === '{') { i += 2; text += '${}'; code(true); continue; }
      if (c === '\n') line += 1;
      text += c;
      i += 1;
    }
    found.push({ type: 'template', text, start, end: i, line: startLine, closed });
  }
  function regex() {
    const start = i, startLine = line;
    let inClass = false, closed = false;
    i += 1;
    while (i < n && source[i] !== '\n') {
      const c = source[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { i += 1; closed = true; break; }
      i += 1;
    }
    while (i < n && /[a-z]/.test(source[i])) i += 1;   // 깃발
    found.push({ type: 'regex', text: source.slice(start, i), start, end: i, line: startLine, closed });
  }
  function code(inTemplate) {
    let depth = 0;
    while (i < n) {
      const c = source[i], d = source[i + 1];
      if (c === '\n') { line += 1; i += 1; continue; }
      if (c === '/' && d === '/') {
        const end = source.indexOf('\n', i);
        const stop = end === -1 ? n : end;
        found.push({ type: 'comment', text: source.slice(i, stop), start: i, end: stop, line, closed: true });
        i = stop;
        continue;
      }
      if (c === '/' && d === '*') {
        const end = source.indexOf('*/', i + 2);
        const stop = end === -1 ? n : end + 2;
        const text = source.slice(i, stop);
        found.push({ type: 'comment', text, start: i, end: stop, line, closed: end !== -1 });
        for (const ch of text) if (ch === '\n') line += 1;
        i = stop;
        continue;
      }
      if (c === '\'' || c === '"') { quoted(c); last = ')'; continue; }
      if (c === '`') { template(); last = ')'; continue; }
      if (c === '/' && regexHere()) { regex(); last = ')'; continue; }
      if (inTemplate && c === '{') depth += 1;
      if (inTemplate && c === '}') {
        if (depth === 0) { i += 1; return; }
        depth -= 1;
      }
      if (/\s/.test(c)) { i += 1; continue; }
      if (WORD.test(c)) {
        let j = i;
        while (j < n && WORD.test(source[j])) j += 1;
        last = source.slice(i, j);
        i = j;
        continue;
      }
      last = c;
      i += 1;
    }
  }
  code(false);
  return found.sort((a, b) => a.start - b.start);
}

// 주석 · 문자열 · 템플릿 · 정규식 자리를 빈칸으로 바꾼 「코드만」 (길이와 줄은 그대로 — 자리로 원문을 다시 찾을 수 있다)
export function codeOnly(source, tokens = scanLiterals(source)) {
  const chars = source.split('');
  for (const token of tokens) {
    for (let at = token.start; at < token.end; at += 1) if (chars[at] !== '\n') chars[at] = ' ';
  }
  return chars.join('');
}
