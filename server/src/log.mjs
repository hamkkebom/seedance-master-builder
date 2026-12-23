// 로그는 한 줄에 JSON 하나 (Railway 로그 화면이 그대로 읽는다).
// 지키는 것: 통행증 · 토큰 · 프롬프트 · 이메일 전체는 로그에 남기지 않는다.
//   · 바깥 프로그램(Higgsfield)이 찍은 글은 redact() 를 거친 것만 넘긴다 (부르는 쪽 책임)
//   · 그래도 실수로 섞여 들어온 이메일 · 통행증 · JWT 는 guardLog() 가 마지막에 한 번 더 가린다

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const PASS = /mk[12]\.[\d.]{6,45}\.[0-9a-f]{16,}/gi;   // 공용 비밀번호(mk1) · 사람별 계정(mk2)
const JWT = /eyJ[A-Za-z0-9_\-.]{10,}/g;
// 토큰처럼 보이는 긴 덩어리. 표준 base64 의 + / = 도 넣는다 — 빼면 그 자리에서 잘려 짧은 조각 · 끝의 = 가 그대로 샌다
// (대신 글자와 숫자가 섞인 긴 주소 경로 · 파일 경로도 가려진다 — 받아들인 부작용)
const LONG_RUN = /[A-Za-z0-9_\-.+/=]{24,}/g;
const HIDDEN = '[가림]';

// 꼭 가려야 하는 세 가지만 (작업 번호 같은 긴 값은 그대로 둔다 — 감사 로그에 필요하다)
function scrub(text) {
  return String(text).replace(EMAIL, '***@***').replace(PASS, HIDDEN).replace(JWT, HIDDEN);
}

// 바깥에서 온 글을 로그·응답에 쓰기 전에: 이메일, 통행증, JWT, 글자와 숫자가 섞인 24자 이상 덩어리를 가린다
export function redact(text) {
  return scrub(text ?? '').replace(LONG_RUN, (run) => (/[A-Za-z]/.test(run) && /\d/.test(run) ? HIDDEN : run));
}

// 예상 못 한 오류는 이름 · 코드 · 난 자리만 남긴다. message 에는 입력값(프롬프트 등)이 섞일 수 있어 쓰지 않는다
export function describeError(error) {
  if (!error || typeof error !== 'object') return { name: typeof error };
  const line = String(error.stack || '').split('\n').slice(1).find((l) => /:\d+:\d+\)?\s*$/.test(l)) || '';
  const frame = /([^\\/()\s]+:\d+:\d+)\)?\s*$/.exec(line);   // 폴더는 빼고 「파일:줄:칸」만
  return {
    name: String(error.name || 'Error'),
    ...(error.code ? { errorCode: String(error.code) } : {}),
    ...(frame ? { at: frame[1] } : {}),
  };
}

function clean(value, depth = 0) {
  if (typeof value === 'string') return scrub(value);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) return describeError(value);
  if (depth >= 4) return '[생략]';
  if (Array.isArray(value)) return value.map((item) => clean(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = clean(item, depth + 1);
  return out;
}

// 어떤 기록기를 받든(시험이 넣은 것 포함) 넘기기 전에 값을 한 번 더 가린다
export function guardLog(log) {
  const pass = (level) => (msg, fields) => {
    try { log[level](String(msg), fields === undefined ? {} : clean(fields)); }
    catch { /* 로그를 못 남겨도 요청 처리는 계속한다 — 알릴 다른 길이 없다 */ }
  };
  return { info: pass('info'), warn: pass('warn'), error: pass('error') };
}

export function createLogger({ write } = {}) {
  const out = write || ((line) => { process.stdout.write(`${line}\n`); });
  const emit = (level) => (msg, fields = {}) => {
    out(JSON.stringify({ t: new Date().toISOString(), level, msg: String(msg), ...fields }));
  };
  return { info: emit('info'), warn: emit('warn'), error: emit('error') };
}
