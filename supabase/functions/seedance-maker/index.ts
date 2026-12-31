// 시던스 2.5 프롬프트 메이커 — AI 중계 서버 (Supabase Edge Function)
// 브라우저는 키를 모른다. 비밀번호로 로그인하면 12시간짜리 통행증을 받고,
// 그 통행증으로 DeepSeek·Gemini 호출을 이 서버에 맡긴다. 서버가 진짜 키를 붙여 대신 부른다.
//
// 필요한 비밀 값 (Supabase 대시보드 → Edge Functions → Secrets 에서 직접 넣는다. 코드·GitHub에는 없다)
//   MAKER_PASSWORD     로그인 비밀번호
//   DEEPSEEK_API_KEY   DeepSeek 키
//   GEMINI_API_KEY     Gemini 키 (없으면 영상 업그레이드만 못 씀)
//   SUNO_API_KEY       sunoapi.org 키 (없으면 음악 탭만 못 씀)
//   SUNO_DAILY_LIMIT   0 이면 음악 만들기를 끈다 (하루 횟수 한도는 없다)
//   MAKER_ADMIN_PASSWORD  대화 기록을 볼 때와 마스터가 처음 로그인할 때 쓰는 비밀번호 — 팀 비밀번호와 다르게, 12자 이상 (없으면 기록은 쌓이고 보기만 막힘)
//
// 경로 (함수 주소 뒤)
//   POST /login                      { password } → { token, expiresAt, gemini } (공용 비밀번호 — 마스터가 끄면 막힌다)
//                                    { id, password, newPassword? } → 사람별 로그인 (users.ts)
//   GET  /login/options · /users/... 사람별 계정 · 사용자 관리 (users.ts)
//   GET  /session                    (Authorization: Bearer <통행증>) → { ok, app, expiresAt, teamLogin, user? } — 영상 서버가 통행증을 확인할 때
//                                    user = { id, login, name, role, accounts, dailyCredits, monthlyCredits } (사람의 통행증일 때만)
//   POST /deepseek/chat/completions  (Authorization: Bearer <통행증>) — 주소 뒤의 ?log=<대화>~<브라우저>~<탭>~<단계>~<메이커 판> 이 있으면 보낸 글과 답을 내부 과정으로 적는다 (steps.ts)
//                                    ?ticket=1 이면 100초 안에 끝나지 않은 답을 번호표로 준다 → 202 { ticket } (answers.ts · Gemini 의 :generateContent 도)
//   POST /deepseek/beta/chat/completions
//   GET  /answers/<번호표>            (Authorization: Bearer <통행증>) → 202 { wait } · 200 { done, status, body } · POST …/stop 그만 기다리기
//   *    /gemini/v1beta/...           (x-goog-api-key: <통행증>)
//   POST /gemini/upload/v1beta/files
//   GET  /suno/status                (Authorization: Bearer <통행증>) → { configured, credits, usedToday, dailyLimit }
//   POST /suno/generate              { kind, title, style, lyrics?, duration, vocalGender?, negativeTags?,
//                                      variety?(0~4), styleWeight?(0~1), weirdnessConstraint?(0~1) } → { taskId, usedToday, dailyLimit }
//   POST /suno/extend                { taskId, audioId, continueAt(초), title, style?, lyrics?(노래는 필수), negativeTags?, vocalGender?, model?(곡 정보에 모델이 없을 때만 쓴다) }
//                                    → { taskId, usedToday, dailyLimit } (이 서버로 만든 곡의 그 초 뒤만 새로)
//   generate·extend 에 personaId? 를 함께 보내면 등록한 목소리 느낌으로 부른다 (노래만). extend 는 audioWeight?·styleWeight?(0~1)도 받는다
//   generate·extend 에 maxMode: true 를 함께 보내면 고음질(Max Mode)로 만든다 (크레딧 2배)
//   POST /suno/persona               { taskId, audioId, name, description, start?, end?(초, 10~30초 구간), style? } → { personaId } (목소리 등록 · suno-persona.ts)
//   POST /suno/relyric               { mode: 'section'|'whole', taskId, audioId, title, style?, lyrics, negativeTags?,
//                                      vocalGender?, section: start, end(초), fullLyrics, personaId?, audioWeight?, styleWeight? } → { taskId, usedToday, dailyLimit } (노래만)
//   POST /suno/upload?name=<파일 이름>  (본문 = 소리 파일, 25MB까지) → { uploadUrl, uploadSig } — 밖에서 만든 노래. extend·relyric 에 taskId·audioId 대신
//                                    uploadUrl·uploadSig(+ extend 는 kind)를 보내면 그 파일로 한다
//   GET  /suno/task?id=<taskId>      → { status, done, failed, error, model, tracks[{ id, title, audioUrl, streamUrl, imageUrl, duration, tags, lyrics }] }
//   GET  /suno/list                  → { items: [{ taskId, kind, title, at }] } (자기가 만든 것만 · 마스터는 주인 없는 곡도 · 공용 로그인은 모두, 14일)
//   GET  /suno/lyrics-time?id=<taskId>&audio=<곡 id> → { words: [{ w, s, e }], cer } (수노 가사 시간 — 노래 영상 컷 맞추기)
//   POST /suno/callback?seat=&sig=   수노가 완성 알림을 보내는 곳 — 서명이 맞으면 그 자리에 작업 번호만 채운다 (만들기 답을 못 받았을 때 대비).
//                                    곡 상태는 메이커가 /suno/task 로 직접 본다
//   POST /page                       (Authorization: Bearer <통행증>) { url } → 웹 페이지의 글·사진 (page.ts — 대화에 붙인 링크 열기)
//   POST /convo/log                  (Authorization: Bearer <통행증>) AI 대화 기록 하나를 남긴다 (같은 session 이면 새 내용으로 바꾼다)
//   POST /convo/steps                (Authorization: Bearer <통행증>) 메이커 안에서 일어난 과정 — 만들기 요청 · 결과 · 점검 · 오류 (steps.ts)
//   GET  /convo/steps                (Authorization: Bearer <관리자 비밀번호>) 대화 하나의 내부 과정 보기 (steps.ts)
//   GET  /convo/export               (Authorization: Bearer <관리자 비밀번호>) 대화 기록 보기 — convo.ts 와 tools/convo-viewer.html
//   GET  /convo/summary              (Authorization: Bearer <관리자 비밀번호>) 누가 어느 탭에서 무엇을 했나 (사람 × 탭)
//   *    /works/...                  (Authorization: Bearer <사람의 통행증>) 내 작업 기록 — 본인 것만 (works.ts)
import postgres from 'https://deno.land/x/postgresjs@v3.4.5/mod.js';
import { makeConvo } from './convo.ts';
import { makeUsers, maySpend, type MakerUser } from './users.ts';
import { slowJson } from './slow.ts';
import { MAX_BODY, rewrite } from './bigbody.ts';
import { keepRequest, makeSteps, traceOf } from './steps.ts';
import { makeAnswers } from './answers.ts';
import { readPage } from './page.ts';
import { makeWorks } from './works.ts';
import { songModel, sourceModel, SUNO_MODEL } from './suno-model.ts';
import { personaFields, personaRequest } from './suno-persona.ts';

const SESSION_HOURS = 12;
const LOCK_WINDOW_MIN = 15;
const MAX_FAIL_PER_CLIENT = 5;
const MAX_FAIL_GLOBAL = 30;
// 전체 실패가 많을 때(여러 곳에서 나눠 맞혀 보기)는 잠그지 않고 응답만 늦춘다.
// 전체를 잠그면 누구든 틀린 비밀번호 30번으로 팀 전체 로그인을 막을 수 있었다 (2026-12-02 보안 점검)
const GLOBAL_SLOWDOWN_MS = 3000;

const ALLOWED_ORIGINS = [
  /^https:\/\/hamkkebom\.github\.io$/,
  /^https:\/\/dokkaebimarketing1-lang\.github\.io$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
  /^null$/, // file:// 로 연 메이커
];

// 메이커가 실제로 쓰는 것만 열어 둔다 (통행증이 새도 비싼 모델·다른 용도로 못 쓰게)
const DEEPSEEK_PATHS = [/^chat\/completions$/, /^beta\/chat\/completions$/];
const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro'];
const DEEPSEEK_MAX_TOKENS = 393216;   // 모델의 공식 한계 384K (api-docs.deepseek.com/api/create-chat-completion) — 생각 글도 여기에 들어가므로 우리가 따로 줄이지 않는다
const GEMINI_ROUTES = [
  { re: /^v1beta\/models\/gemini-3\.[58]-flash:generateContent$/, methods: ['POST'] },
  { re: /^v1beta\/files\/[\w-]+$/, methods: ['GET'] },
  { re: /^upload\/v1beta\/files$/, methods: ['POST'] },
];

// 큰 파일 이어 올리기 (Gemini 파일 저장소의 공식 방식 · 파일 하나 2GB 까지) — 조각마다 요청이 따로라 함수의 시간 한계에 걸리지 않는다
//   시작 답의 x-goog-upload-url 은 같은 경로에 upload_id 만 붙은 주소라, 메이커는 그 뒤의 ?… 만 떼어 이 서버로 보낸다 (다른 주소로는 못 보낸다)
const GEMINI_UPLOAD_HEADERS = ['x-goog-upload-protocol', 'x-goog-upload-command', 'x-goog-upload-offset', 'x-goog-upload-header-content-length', 'x-goog-upload-header-content-type'];
const GEMINI_UPLOAD_ANSWERS = ['x-goog-upload-url', 'x-goog-upload-status', 'x-goog-upload-size-received', 'x-goog-upload-chunk-granularity'];

// 수노(sunoapi.org) — 메이커가 쓰는 만들기(사용자 지정 모드)와 끝부분 다시 만들기(확장)·가사만 바꾸기(구간 교체·커버)를 연다 — 이 서버로 만든 곡과, 이 서버로 올린 소리 파일(서명 확인)만
const SUNO_BASE = 'https://api.sunoapi.org';
const SUNO_TIMEOUT_MS = 30000;
const SUNO_INFO_MS = 8000;
const SUNO_TASK_ID = /^[A-Za-z0-9_-]{6,80}$/;
// CALLBACK_EXCEPTION(완성 알림 실패)은 곡 실패가 아니다 — 곡이 다 있으면 끝, 아니면 아직 만드는 중으로 본다
const SUNO_FAILED = new Set(['CREATE_TASK_FAILED', 'GENERATE_AUDIO_FAILED', 'SENSITIVE_WORD_ERROR']);
const SUNO_LIST_DAYS = 14;

const env = (name: string) => (Deno.env.get(name) || '').trim();
const enc = new TextEncoder();

let sql: ReturnType<typeof postgres> | null = null;
function db() {
  if (!sql) sql = postgres(env('SUPABASE_DB_URL'), { max: 1, prepare: false });
  return sql;
}

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || 'null';
  const ok = ALLOWED_ORIGINS.some((re) => re.test(origin));
  return ok
    ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': `authorization, content-type, x-goog-api-key, ${GEMINI_UPLOAD_HEADERS.join(', ')}`,
        'Access-Control-Expose-Headers': GEMINI_UPLOAD_ANSWERS.join(', '),
        'Access-Control-Max-Age': '600',
        'Vary': 'Origin',
      }
    : { 'Vary': 'Origin' };
}

function json(req: Request, status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), 'Content-Type': 'application/json; charset=utf-8', ...extra },
  });
}

async function sha256(text: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
function hex(bytes: Uint8Array) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// 통행증 = "만료시각.서명". 서명 열쇠는 비밀번호·DeepSeek 키에서 만든다 — 둘 중 하나를 바꾸면 모든 통행증이 무효가 된다
async function signingKey() {
  const material = await sha256(`seedance-maker|${env('MAKER_PASSWORD')}|${env('DEEPSEEK_API_KEY')}`);
  return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function issueToken() {
  const exp = Date.now() + SESSION_HOURS * 3600_000;
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(), enc.encode(String(exp))));
  return { token: `mk1.${exp}.${hex(sig)}`, expiresAt: exp };
}
// 공용 비밀번호 통행증(mk1)이 진짜면 만료 시각, 아니면 0. 공용 비밀번호가 켜져 있는지는 users.passOf 가 본다
async function teamTokenExp(token: string) {
  // 비밀 값이 비어 있으면 서명 열쇠를 누구나 계산할 수 있다 → 그때는 어떤 통행증도 받지 않는다
  if (!env('MAKER_PASSWORD') || !env('DEEPSEEK_API_KEY')) return 0;
  const m = /^mk1\.(\d{10,16})\.([0-9a-f]{64})$/.exec(token || '');
  if (!m) return 0;
  if (Number(m[1]) < Date.now()) return 0;
  const sig = Uint8Array.from(m[2].match(/../g)!.map((h) => parseInt(h, 16)));
  return (await crypto.subtle.verify('HMAC', await signingKey(), sig, enc.encode(m[1]))) ? Number(m[1]) : 0;
}
const tokenValid = async (token: string | null) => !!(await users.passOf(token));

// 로그인 시도는 IP를 그대로 남기지 않고 해시로만 남긴다
async function clientId(req: Request) {
  // cf-connecting-ip는 앞단(Cloudflare)이 덮어써서 브라우저가 꾸밀 수 없다. 없을 때만 x-forwarded-for 첫 값을 쓴다
  const ip = (req.headers.get('cf-connecting-ip') || '').trim()
    || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  return hex(await sha256(`maker-ip|${ip}`)).slice(0, 32);
}

async function login(req: Request) {
  const raw = await req.text();
  if (raw.length > 2048) return json(req, 413, { error: '요청이 너무 큽니다.' });
  let body: Record<string, unknown> = {};
  try { const b = JSON.parse(raw); if (b && typeof b === 'object') body = b; } catch { /* 빈 비밀번호로 처리 */ }
  if (body.id !== undefined) return await users.login(req, body);
  if (!env('MAKER_PASSWORD') || !env('DEEPSEEK_API_KEY')) {
    return json(req, 503, { error: '서버 설정이 아직 끝나지 않았습니다 (MAKER_PASSWORD·DEEPSEEK_API_KEY 비밀 값 필요).' });
  }
  if (!(await users.teamLoginOn())) return json(req, 403, { error: '공용 비밀번호 로그인은 끝났어요. 내 이름과 비밀번호로 로그인해 주세요.', code: 'team_login_off' });
  const password = typeof body.password === 'string' ? body.password : '';
  const who = await clientId(req);
  const expected = await sha256(env('MAKER_PASSWORD'));
  // 확인과 기록을 한 트랜잭션에서 하나씩 — 동시에 여러 번 보내 잠금을 건너뛰지 못하게
  const { locked, ok, mine, crowded } = await db().begin(async (t) => {
    await t`select pg_advisory_xact_lock(727274)`;
    const [{ mine, all }] = await t`
      select count(*) filter (where client = ${who})::int as mine, count(*) filter (where client not like 'admin:%' and client not like 'user:%')::int as all
      from maker.login_attempts
      where ok = false and at > now() - make_interval(mins => ${LOCK_WINDOW_MIN})`;
    if (mine >= MAX_FAIL_PER_CLIENT) return { locked: true, ok: false, mine, crowded: false };
    const ok = sameBytes(await sha256(password), expected);
    await t`insert into maker.login_attempts (client, ok) values (${who}, ${ok})`;
    await t`delete from maker.login_attempts where at < now() - interval '1 day'`;
    return { locked: false, ok, mine, crowded: all >= MAX_FAIL_GLOBAL };
  });
  // 전체 실패가 많으면 맞든 틀리든 같은 만큼 늦춘다 (맞힌 사람은 들어가고, 나눠 맞혀 보기는 느려진다)
  if (crowded) await new Promise((resolve) => setTimeout(resolve, GLOBAL_SLOWDOWN_MS));
  if (locked) {
    return json(req, 429, { error: `비밀번호를 여러 번 틀려 ${LOCK_WINDOW_MIN}분 동안 잠겼습니다. 잠시 뒤 다시 시도하세요.` }, { 'Retry-After': String(LOCK_WINDOW_MIN * 60) });
  }
  if (!ok) {
    const left = Math.max(0, MAX_FAIL_PER_CLIENT - mine - 1);
    return json(req, 401, { error: left ? `비밀번호가 맞지 않습니다 (${left}번 더 틀리면 잠시 잠깁니다).` : '비밀번호가 맞지 않습니다. 잠시 잠깁니다.' });
  }
  return json(req, 200, { ...(await issueToken()), gemini: !!env('GEMINI_API_KEY') });
}

async function relay(req: Request, upstream: string, headers: Headers, body?: string) {
  const res = await fetch(upstream, {
    method: req.method,
    headers,
    body: body !== undefined ? body : (req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body),
    // @ts-ignore Deno 스트림 전달 (큰 영상도 메모리에 다 올리지 않는다)
    duplex: 'half',
  });
  const out = new Headers(cors(req));
  const type = res.headers.get('content-type');
  if (type) out.set('Content-Type', type);
  for (const name of GEMINI_UPLOAD_ANSWERS) {
    let value = res.headers.get(name);
    if (value && name === 'x-goog-upload-url') { const at = new URL(value); at.searchParams.delete('key'); value = at.toString(); }   // 혹시라도 키가 주소에 섞여 나가지 않게
    if (value) out.set(name, value);
  }
  return new Response(res.body, { status: res.status, headers: out });
}

/* ---------- 수노 (음악) ---------- */
const sunoError = (req: Request, status: number, message: string) => json(req, status, { error: { message } });

// 하루 횟수 한도는 없다 (2026-12-31 사용자: 「한도 없애」). 0 이면 음악 만들기를 끄고, 그 밖의 값은 보지 않는다
// 메이커는 dailyLimit 이 -1 이면 한도를 보이지도 막지도 않는다
const sunoDailyLimit = () => (env('SUNO_DAILY_LIMIT') === '0' ? 0 : -1);

// 오늘(한국 시간 0시부터) 팀이 만든 수 — 접수 전 자리 잡은 것도 센다
const TODAY_KST = `date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul'`;
async function sunoUsedToday(): Promise<number> {
  const [{ n }] = await db().unsafe(`select count(*)::int as n from maker.suno_jobs where at >= ${TODAY_KST}`);
  return n;
}

// 수노 호출 → { status, code, msg, data }. 답은 언제나 { code, msg, data } 봉투다 (code 200 = 성공)
async function sunoCall(path: string, init: RequestInit = {}, waitMs = SUNO_TIMEOUT_MS) {
  const res = await fetch(`${SUNO_BASE}${path}`, {
    ...init,
    headers: { 'Authorization': `Bearer ${env('SUNO_API_KEY')}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(waitMs),
  });
  let body: { code?: unknown; msg?: unknown; data?: unknown } = {};
  try { body = await res.json(); } catch { /* 봉투가 아니면 HTTP 상태로만 판단 */ }
  const code = typeof body.code === 'number' ? body.code : res.status;
  return { status: res.status, code, msg: typeof body.msg === 'string' ? body.msg.slice(0, 200) : '', data: body.data };
}

// 수노의 오류 번호 → 메이커에 보일 말과 상태. 401 은 쓰지 않는다 (메이커는 401 을 「통행증 만료」로 읽는다)
function sunoFailure(req: Request, code: number, msg: string) {
  if (code === 401 || code === 403) return sunoError(req, 502, '서버의 수노 키가 맞지 않아요. 관리자가 Supabase 의 SUNO_API_KEY 를 확인해야 해요.');
  if (code === 429) return sunoError(req, 402, '수노 크레딧이 다 떨어졌어요. 관리자에게 sunoapi.org 충전을 부탁해 주세요.');
  if (code === 405 || code === 430) return sunoError(req, 429, '수노에 요청이 너무 잦아요. 잠시 뒤 다시 해 주세요.');
  if (code === 413) return sunoError(req, 400, '가사나 스타일이 너무 길어요. 줄여서 다시 해 주세요.');
  if (code === 455) return sunoError(req, 503, '수노가 점검 중이에요. 잠시 뒤 다시 해 주세요.');
  if (code === 400) return sunoError(req, 400, `수노가 요청을 받지 않았어요${msg ? ` (${msg})` : ''}. 가수 이름이나 금칙어가 있으면 빼고 다시 해 주세요.`);
  return sunoError(req, 502, '수노 서버에서 오류가 났어요. 잠시 뒤 다시 해 주세요.');
}

// 완성 알림 주소의 자리 서명 — 통행증과 같은 열쇠로. 남이 아무 자리에 작업 번호를 써 넣지 못하게
async function seatSig(id: number) {
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(), enc.encode(`suno-seat|${id}`)));
  return hex(sig).slice(0, 32);
}

// 수노의 완성 알림: 서명이 맞으면 그 자리에 작업 번호를 채운다 (이미 있으면 그대로). 무슨 일이 있어도 200 으로 빨리 답한다
async function sunoCallback(req: Request, url: URL) {
  const ok = () => json(req, 200, { ok: true });
  const seat = Number(url.searchParams.get('seat') || '');
  const sig = url.searchParams.get('sig') || '';
  if (!Number.isInteger(seat) || seat <= 0 || !/^[0-9a-f]{32}$/.test(sig)) return ok();
  if (!env('MAKER_PASSWORD') || !env('DEEPSEEK_API_KEY')) return ok();
  if (!sameBytes(enc.encode(sig), enc.encode(await seatSig(seat)))) return ok();
  const raw = await req.text();
  if (raw.length > 256 * 1024) return ok();
  let taskId = '';
  try {
    const b = JSON.parse(raw);
    const d = b && typeof b === 'object' ? b.data : null;
    taskId = d && typeof d === 'object' ? String(d.task_id || d.taskId || '') : '';
  } catch { /* 모양이 다르면 무시 */ }
  if (SUNO_TASK_ID.test(taskId)) {
    try { await db()`update maker.suno_jobs set task_id = ${taskId} where id = ${seat} and task_id is null`; } catch { /* 같은 번호가 이미 있음 등 */ }
  }
  return ok();
}

// 0~1 사이의 세기 — 안 보내면 undefined, 이상하면 NaN
const unit = (v: unknown) => (v === undefined ? undefined : typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? Math.round(v * 100) / 100 : NaN);
const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim() : '').slice(0, max + 1);

async function sunoStatus(req: Request) {
  const dailyLimit = sunoDailyLimit();
  const usedToday = await sunoUsedToday();
  if (!env('SUNO_API_KEY')) return json(req, 200, { configured: false, credits: null, usedToday, dailyLimit });
  let credits: number | null = null;
  try {
    const out = await sunoCall('/api/v1/generate/credit', { method: 'GET' });
    const d = out.data as unknown;
    if (out.code === 200) {
      if (typeof d === 'number') credits = d;
      else if (d && typeof d === 'object' && typeof (d as { credits?: unknown }).credits === 'number') credits = (d as { credits: number }).credits;
    }
  } catch { /* 크레딧을 못 읽어도 만들기는 막지 않는다 — 메이커가 「확인 못 함」으로 보인다 */ }
  return json(req, 200, { configured: true, credits, usedToday, dailyLimit });
}

// 고음질 (수노 Max Mode) — 처음부터 끝까지 목소리·분위기를 고르게 지킨다. 크레딧이 2배 들어서 보낸 쪽이 켤 때만 붙인다.
// 근거: docs.sunoapi.org 「Generate Music」·「Extend Music」 — maxMode(참·거짓), V6 계열에서만. 모양이 틀리면 null
function maxFields(value: unknown): { maxMode?: true } | null {
  return value === undefined || value === false ? {} : value === true ? { maxMode: true } : null;
}

async function sunoGenerate(req: Request, user: MakerUser | null) {
  if (!env('SUNO_API_KEY')) return sunoError(req, 503, '서버에 수노 키가 아직 없어요. 관리자가 Supabase 에 SUNO_API_KEY 를 넣어야 해요.');
  const raw = await req.text();
  if (raw.length > 32 * 1024) return sunoError(req, 413, '요청이 너무 커요.');
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw); } catch { return sunoError(req, 400, '요청 본문이 JSON 이 아니에요.'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return sunoError(req, 400, '요청 모양이 맞지 않아요.');
  const kind = b.kind === 'bgm' || b.kind === 'song' ? b.kind : '';
  const title = clip(b.title, 80), style = clip(b.style, 1000), negativeTags = clip(b.negativeTags, 1000);
  const lyrics = kind === 'song' ? clip(b.lyrics, 5000) : '';
  const duration = Number(b.duration);
  const vocalGender = kind === 'song' && (b.vocalGender === 'm' || b.vocalGender === 'f') ? b.vocalGender : '';
  // 수노 설정 — 보낸 것만 쓴다. variety 0 = 스타일 문장을 고쳐 쓰지 않는다 (메이커가 만든 프롬프트 그대로)
  const variety = b.variety === undefined ? undefined : Number.isInteger(b.variety) && (b.variety as number) >= 0 && (b.variety as number) <= 4 ? b.variety as number : NaN;
  const styleWeight = unit(b.styleWeight), weirdnessConstraint = unit(b.weirdnessConstraint);
  if (Number.isNaN(variety)) return sunoError(req, 400, '변주(variety)는 0~4 사이의 정수예요.');
  if (Number.isNaN(styleWeight) || Number.isNaN(weirdnessConstraint)) return sunoError(req, 400, '스타일 세기·실험성은 0~1 사이의 숫자예요.');
  if (!kind) return sunoError(req, 400, '종류(배경음악·노래)를 정해 주세요.');
  if (!title || title.length > 80) return sunoError(req, 400, '제목은 1~80자로 써 주세요.');
  if (!style || style.length > 1000) return sunoError(req, 400, '스타일은 1~1000자로 써 주세요.');
  if (negativeTags.length > 1000) return sunoError(req, 400, '빼고 싶은 요소는 1000자까지예요.');
  if (kind === 'song' && (!lyrics || lyrics.length > 5000)) return sunoError(req, 400, '노래는 가사가 있어야 해요 (5000자까지).');
  if (!Number.isInteger(duration) || duration < 10 || duration > 360) return sunoError(req, 400, '길이는 10~360초 사이의 정수로 정해 주세요.');

  const persona = personaFields(kind, b.personaId);
  if (!persona) return sunoError(req, 400, '목소리 번호가 맞지 않아요. 등록한 목소리는 노래에만 쓸 수 있어요.');

  const max = maxFields(b.maxMode);
  if (!max) return sunoError(req, 400, '고음질(maxMode)은 켜기(true)나 끄기(false)로만 보내 주세요.');

  return await sunoSubmit(req, user, kind, title, '/api/v1/generate', {
    ...persona,
    ...max,
    customMode: true, instrumental: kind === 'bgm', model: SUNO_MODEL, title, style, duration,
    // V6 부터 가사를 lyrics 칸으로 받는다. 예전 방식(prompt = 가사)도 3000자까지는 함께 보낸다 (lyrics 가 먼저 쓰인다)
    ...(kind === 'song' ? { lyrics, ...(lyrics.length <= 3000 ? { prompt: lyrics } : {}) } : {}),
    ...(negativeTags ? { negativeTags } : {}),
    ...(vocalGender ? { vocalGender } : {}),
    ...(variety !== undefined ? { variety } : {}),
    ...(styleWeight !== undefined ? { styleWeight } : {}),
    ...(weirdnessConstraint !== undefined ? { weirdnessConstraint } : {}),
  });
}

// 만들기·끝부분 다시 만들기가 함께 쓴다: 자리 잡기 → 수노에 부탁 → 작업 번호 적기
async function sunoSubmit(req: Request, user: MakerUser | null, kind: string, title: string, path: string, fields: Record<string, unknown>) {
  // 자리를 먼저 잡고(잠금 안에서 오늘 만든 수 세기), 수노가 받으면 작업 번호를 적고, 못 받으면 자리를 지운다
  const dailyLimit = sunoDailyLimit();
  const seat = await db().begin(async (t) => {
    await t`select pg_advisory_xact_lock(727275)`;
    const [{ n }] = await t.unsafe(`select count(*)::int as n from maker.suno_jobs where at >= ${TODAY_KST}`);
    if (dailyLimit === 0) return { id: 0, used: n };
    const [row] = await t`insert into maker.suno_jobs (kind, title, user_id) values (${kind}, ${title}, ${user ? user.id : null}::bigint) returning id`;
    await t`delete from maker.suno_jobs where at < now() - interval '60 days'`;
    return { id: Number(row.id), used: n + 1 };
  });
  if (!seat.id) {
    return sunoError(req, 429, '음악 만들기가 꺼져 있어요 (SUNO_DAILY_LIMIT = 0).');
  }
  const release = () => db()`delete from maker.suno_jobs where id = ${seat.id} and task_id is null`.catch(() => {});
  // 완성 알림 주소에 이 자리 번호와 서명을 붙인다 — 답을 못 받아도(시간 초과) 수노가 알림을 보내면 그 자리에 작업 번호가 채워져 목록에 나온다
  const callBackUrl = `${env('SUPABASE_URL')}/functions/v1/seedance-maker/suno/callback?seat=${seat.id}&sig=${await seatSig(seat.id)}`;
  const body = { ...fields, callBackUrl };
  const unknown = () => sunoError(req, 504, '수노가 접수했는지 확인하지 못했어요. 1~2분 안에 왼쪽 목록에 나타나면 접수된 것이니 다시 누르지 마세요. 나타나지 않으면 그때 다시 해 주세요.');
  let out;
  try {
    out = await sunoCall(path, { method: 'POST', body: JSON.stringify(body) });
  } catch {
    // 답을 못 받았다 — 접수됐을 수도 있으니 자리는 남긴다 (한도 쪽으로 안전하게. 접수됐으면 완성 알림이 작업 번호를 채운다)
    return unknown();
  }
  const taskId = out.data && typeof out.data === 'object' ? String((out.data as { taskId?: unknown }).taskId || '') : '';
  // 수노가 분명히 거절했을 때만 자리를 돌려준다. 「성공」인데 작업 번호를 못 읽었으면 접수됐을 수 있다 → 자리를 남긴다
  if (out.code !== 200) { await release(); return sunoFailure(req, out.code, out.msg); }
  if (!SUNO_TASK_ID.test(taskId)) return unknown();
  try {
    await db()`update maker.suno_jobs set task_id = ${taskId} where id = ${seat.id} and task_id is null`;
  } catch (error) {
    console.error('[seedance-maker] suno seat update', error instanceof Error ? error.name : 'error');   // 완성 알림이 다시 채운다
  }
  return json(req, 200, { taskId, usedToday: seat.used, dailyLimit });
}

// 밖에서 만든 노래 파일 올리기 (2026-12-12) — 메이커가 보낸 소리 파일을 수노의 임시 보관함(File Upload API, 3일 뒤 사라짐)에 올리고
// 그 주소와 서명을 돌려준다. 끝부분 다시 만들기·가사 바꾸기는 이 서명이 맞는 주소만 받는다 (아무 주소나 수노에 넘기지 못하게).
// 근거: docs.sunoapi.org 「File Upload API」 — POST <SUNO_FILE_BASE>/api/file-stream-upload (multipart: file·uploadPath·fileName) → data.downloadUrl
const SUNO_FILE_BASE = 'https://sunoapiorg.redpandaai.co';
const SUNO_UPLOAD_MAX = 25 * 1024 * 1024;
const SUNO_UPLOAD_TYPES = /^audio\/(mpeg|mp3|wav|x-wav|wave|mp4|x-m4a|m4a|aac|ogg|flac|x-flac|webm)$/;
async function uploadSig(url: string) {
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(), enc.encode(`suno-upload|${url}`)));
  return hex(sig).slice(0, 32);
}
// 요청의 올린 파일 주소 — 서명이 맞으면 주소, 아니면 ''
async function uploadedUrl(b: Record<string, unknown>) {
  const url = typeof b.uploadUrl === 'string' ? b.uploadUrl : '', sig = typeof b.uploadSig === 'string' ? b.uploadSig : '';
  if (!/^https:\/\/[^\s]{8,600}$/.test(url) || !/^[0-9a-f]{32}$/.test(sig)) return '';
  return sameBytes(enc.encode(sig), enc.encode(await uploadSig(url))) ? url : '';
}
async function sunoUpload(req: Request, url: URL) {
  if (!env('SUNO_API_KEY')) return sunoError(req, 503, '서버에 수노 키가 아직 없어요. 관리자가 Supabase 에 SUNO_API_KEY 를 넣어야 해요.');
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!SUNO_UPLOAD_TYPES.test(type)) return sunoError(req, 400, '소리 파일(mp3·wav·m4a 등)만 올릴 수 있어요.');
  if (Number(req.headers.get('content-length') || 0) > SUNO_UPLOAD_MAX) return sunoError(req, 413, '파일이 너무 커요 (25MB까지). mp3 로 바꿔서 올려 주세요.');
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return sunoError(req, 400, '빈 파일이에요.');
  if (bytes.length > SUNO_UPLOAD_MAX) return sunoError(req, 413, '파일이 너무 커요 (25MB까지). mp3 로 바꿔서 올려 주세요.');
  const ext = (/\.(mp3|wav|m4a|aac|ogg|flac|webm|mp4)$/i.exec(url.searchParams.get('name') || '') || ['', 'mp3'])[1].toLowerCase();
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), `maker-${crypto.randomUUID()}.${ext}`);
  form.append('uploadPath', 'maker');
  let out: { code?: unknown; data?: unknown } = {};
  let status = 0;
  try {
    const res = await fetch(`${SUNO_FILE_BASE}/api/file-stream-upload`, {
      method: 'POST', headers: { 'Authorization': `Bearer ${env('SUNO_API_KEY')}` }, body: form, signal: AbortSignal.timeout(90000),
    });
    status = res.status;
    try { out = await res.json(); } catch { /* 봉투가 아니면 상태로만 */ }
  } catch { return sunoError(req, 502, '파일을 수노에 올리지 못했어요. 잠시 뒤 다시 해 주세요.'); }
  const d = (out.data && typeof out.data === 'object' ? out.data : {}) as Record<string, unknown>;
  const fileUrl = typeof d.downloadUrl === 'string' ? d.downloadUrl : typeof d.fileUrl === 'string' ? d.fileUrl : '';
  if (status === 401 || status === 403 || out.code === 401) return sunoError(req, 502, '서버의 수노 키가 맞지 않아요. 관리자가 Supabase 의 SUNO_API_KEY 를 확인해야 해요.');
  if (!/^https:\/\/[^\s]{8,600}$/.test(fileUrl)) return sunoError(req, 502, '수노가 올린 파일의 주소를 주지 않았어요. 잠시 뒤 다시 해 주세요.');
  return json(req, 200, { uploadUrl: fileUrl, uploadSig: await uploadSig(fileUrl) }, { 'Cache-Control': 'no-store' });
}

// 끝부분 다시 만들기 (2026-12-11) — 이 서버로 만든 곡을 continueAt 초까지 그대로 두고 그 뒤만 새로 만든다 (수노 Extend Music).
// 종류(배경음악·노래)는 원래 곡의 것을 쓴다. 새 곡은 목록에 따로 나오고 원래 곡은 그대로 남는다.
// 근거: docs.sunoapi.org 「Extend Music」 — audioId·model·callBackUrl 필수, continueAt 는 0 보다 크고 곡 길이보다 짧은 초, 모델은 원래 곡과 같아야 한다
async function sunoExtend(req: Request, user: MakerUser | null) {
  if (!env('SUNO_API_KEY')) return sunoError(req, 503, '서버에 수노 키가 아직 없어요. 관리자가 Supabase 에 SUNO_API_KEY 를 넣어야 해요.');
  const raw = await req.text();
  if (raw.length > 32 * 1024) return sunoError(req, 413, '요청이 너무 커요.');
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw); } catch { return sunoError(req, 400, '요청 본문이 JSON 이 아니에요.'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return sunoError(req, 400, '요청 모양이 맞지 않아요.');
  const upload = await uploadedUrl(b);   // 밖에서 만든 파일 (올리기 길이 준 주소·서명) — 있으면 작업 번호 대신 쓴다
  const taskId = typeof b.taskId === 'string' ? b.taskId : '', audioId = typeof b.audioId === 'string' ? b.audioId : '';
  if (!upload && (!SUNO_TASK_ID.test(taskId) || !SUNO_AUDIO_ID.test(audioId))) return sunoError(req, 400, b.uploadUrl ? '올린 파일을 확인하지 못했어요. 파일을 다시 올려 주세요.' : '작업 번호나 곡 번호가 맞지 않아요.');
  const continueAt = typeof b.continueAt === 'number' && Number.isFinite(b.continueAt) ? Math.round(b.continueAt * 100) / 100 : NaN;
  if (!(continueAt >= 1 && continueAt <= 480)) return sunoError(req, 400, '다시 만들 곳(초)은 1초보다 뒤, 곡이 끝나기 전이어야 해요.');
  const title = clip(b.title, 80), style = clip(b.style, 1000), negativeTags = clip(b.negativeTags, 1000), lyrics = clip(b.lyrics, 5000);
  if (!title || title.length > 80) return sunoError(req, 400, '제목은 1~80자로 써 주세요.');
  if (style.length > 1000 || negativeTags.length > 1000) return sunoError(req, 400, '스타일·빼고 싶은 요소는 1000자까지예요.');
  let kind = b.kind === 'song' ? 'song' : 'bgm';   // 올린 파일은 메이커가 종류를 알려 준다
  let madeAt: unknown = null;
  if (!upload) {
    const [row] = await db()`select kind, at from maker.suno_jobs where task_id = ${taskId}`;
    if (!row) return sunoError(req, 404, '이 서버로 만든 곡이 아니에요.');
    kind = row.kind === 'song' ? 'song' : 'bgm';
    madeAt = row.at;
  }
  if (kind === 'song' && (!lyrics || lyrics.length > 5000)) return sunoError(req, 400, '노래는 새 끝부분의 가사가 있어야 해요 (5000자까지).');
  const vocalGender = kind === 'song' && (b.vocalGender === 'm' || b.vocalGender === 'f') ? b.vocalGender : '';
  const persona = personaFields(kind, b.personaId);
  if (!persona) return sunoError(req, 400, '목소리 번호가 맞지 않아요. 등록한 목소리는 노래에만 쓸 수 있어요.');
  // 앞부분을 얼마나 닮게 이을지(audioWeight) · 스타일 글을 얼마나 따를지(styleWeight) — 보낸 것만 쓴다
  const audioWeight = unit(b.audioWeight), styleWeight = unit(b.styleWeight);
  if (Number.isNaN(audioWeight) || Number.isNaN(styleWeight)) return sunoError(req, 400, '닮게 잇는 세기·스타일 세기는 0~1 사이의 숫자예요.');
  const max = maxFields(b.maxMode);
  if (!max) return sunoError(req, 400, '고음질(maxMode)은 켜기(true)나 끄기(false)로만 보내 주세요.');
  // 원래 곡의 모델 — 곡 정보를 읽는 것은 돈이 들지 않는다. 메이커는 45초만 기다리니 짧게 읽고, 못 읽으면 부탁하지 않는다 (모델이 다르면 곡을 버린다)
  let model = SUNO_MODEL;
  if (!upload) {
    const info = await sunoCall(`/api/v1/generate/record-info?taskId=${encodeURIComponent(taskId)}`, { method: 'GET' }, SUNO_INFO_MS).catch(() => null);
    if (!info || info.code !== 200) return sunoError(req, 502, '원래 곡의 정보를 읽지 못해 수노에 부탁하지 않았어요. 잠시 뒤 다시 눌러 주세요.');
    model = sourceModel(info.data, b.model, madeAt);
  }
  return await sunoSubmit(req, user, kind, title, upload ? '/api/v1/generate/upload-extend' : '/api/v1/generate/extend', {
    ...(upload ? { uploadUrl: upload } : { audioId, taskId }), model, instrumental: kind === 'bgm', title, continueAt,
    ...persona,
    ...max,
    ...(audioWeight !== undefined ? { audioWeight } : {}),
    ...(styleWeight !== undefined ? { styleWeight } : {}),
    ...(style ? { style } : {}),
    ...(kind === 'song' ? { lyrics, ...(lyrics.length <= 3000 ? { prompt: lyrics } : {}) } : {}),
    ...(negativeTags ? { negativeTags } : {}),
    ...(vocalGender ? { vocalGender } : {}),
  });
}

// 목소리 등록 (2026-12-31) — 이 서버로 만든 노래의 한 구간을 수노에 등록하고 그 번호를 돌려준다.
// 한 곡은 한 번만 등록되고 번호를 다시 물을 길이 없어서, 답을 넉넉히 기다린다
const SUNO_PERSONA_MS = 100000;
async function sunoPersona(req: Request) {
  if (!env('SUNO_API_KEY')) return sunoError(req, 503, '서버에 수노 키가 아직 없어요. 관리자가 Supabase 에 SUNO_API_KEY 를 넣어야 해요.');
  const raw = await req.text();
  if (raw.length > 32 * 1024) return sunoError(req, 413, '요청이 너무 커요.');
  let b: unknown;
  try { b = JSON.parse(raw); } catch { return sunoError(req, 400, '요청 본문이 JSON 이 아니에요.'); }
  const { error, body } = personaRequest(b);
  if (!body) return sunoError(req, 400, error);
  if (!sunoDailyLimit()) return sunoError(req, 429, '음악 만들기가 꺼져 있어요 (SUNO_DAILY_LIMIT = 0).');
  const [row] = await db()`select kind from maker.suno_jobs where task_id = ${body.taskId}`;
  if (!row) return sunoError(req, 404, '이 서버로 만든 곡이 아니에요.');
  if (row.kind !== 'song') return sunoError(req, 400, '목소리는 노래에서만 등록할 수 있어요.');
  let out;
  try {
    out = await sunoCall('/api/v1/generate/generate-persona', { method: 'POST', body: JSON.stringify(body) }, SUNO_PERSONA_MS);
  } catch {
    return sunoError(req, 504, '목소리를 등록했는지 확인하지 못했어요.');
  }
  if (out.code === 402) return sunoError(req, 402, '수노 크레딧이 다 떨어졌어요. 관리자에게 sunoapi.org 충전을 부탁해 주세요.');
  if (out.code === 409) return sunoError(req, 409, '이 곡의 목소리는 이미 등록돼 있어요.');
  if (out.code === 404 || out.code === 422 || out.code === 451) return sunoError(req, 400, `수노가 이 곡의 목소리를 등록하지 못했어요${out.msg ? ` (${out.msg})` : ''}.`);
  if (out.code !== 200) return sunoFailure(req, out.code, out.msg);
  const personaId = out.data && typeof out.data === 'object' ? String((out.data as { personaId?: unknown }).personaId || '') : '';
  if (!personaFields('song', personaId)?.personaId) return sunoError(req, 502, '수노가 목소리 번호를 주지 않았어요.');
  console.log('[seedance-maker] suno persona', body.taskId, body.audioId, personaId);   // 답이 중간에 끊겨도 서버 기록에서 번호를 찾을 수 있게
  return json(req, 200, { personaId }, { 'Cache-Control': 'no-store' });
}

// 가사만 바꾸기 (2026-12-12) — 이 서버로 만든 「노래」의 멜로디는 두고 가사를 바꿔 다시 부르게 한다.
//   section: 한 구간만 (수노 Replace Section) — start~end 초(10초 이상, 곡의 절반까지)를 새 가사로. fullLyrics = 바꾼 뒤의 전체 가사
//   whole:   곡 전체 (수노 Upload And Cover 의 「있는 곡」 방식) — 멜로디를 지키며 새 가사로 통째로 다시 부른다
// 근거: docs.sunoapi.org 「Replace Section」(taskId·audioId·prompt·tags·title·infillStartS·infillEndS·fullLyrics 필수, model 은 보내지 않는다)
//       「Upload And Cover Audio」(taskId+audioId 또는 uploadUrl, model·callBackUrl 필수, lyrics 가 prompt 보다 먼저)
async function sunoRelyric(req: Request, user: MakerUser | null) {
  if (!env('SUNO_API_KEY')) return sunoError(req, 503, '서버에 수노 키가 아직 없어요. 관리자가 Supabase 에 SUNO_API_KEY 를 넣어야 해요.');
  const raw = await req.text();
  if (raw.length > 64 * 1024) return sunoError(req, 413, '요청이 너무 커요.');
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw); } catch { return sunoError(req, 400, '요청 본문이 JSON 이 아니에요.'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return sunoError(req, 400, '요청 모양이 맞지 않아요.');
  const mode = b.mode === 'section' || b.mode === 'whole' ? b.mode : '';
  if (!mode) return sunoError(req, 400, '바꿀 범위(한 구간·곡 전체)를 정해 주세요.');
  const upload = await uploadedUrl(b);   // 밖에서 만든 파일
  const taskId = typeof b.taskId === 'string' ? b.taskId : '', audioId = typeof b.audioId === 'string' ? b.audioId : '';
  if (!upload && (!SUNO_TASK_ID.test(taskId) || !SUNO_AUDIO_ID.test(audioId))) return sunoError(req, 400, b.uploadUrl ? '올린 파일을 확인하지 못했어요. 파일을 다시 올려 주세요.' : '작업 번호나 곡 번호가 맞지 않아요.');
  const title = clip(b.title, 80), style = clip(b.style, 1000), negativeTags = clip(b.negativeTags, 1000), lyrics = clip(b.lyrics, 5000);
  if (!title || title.length > 80) return sunoError(req, 400, '제목은 1~80자로 써 주세요.');
  if (style.length > 1000 || negativeTags.length > 1000) return sunoError(req, 400, '스타일·빼고 싶은 요소는 1000자까지예요.');
  if (!lyrics || lyrics.length > 5000) return sunoError(req, 400, '새 가사를 적어 주세요 (5000자까지).');
  const vocalGender = b.vocalGender === 'm' || b.vocalGender === 'f' ? b.vocalGender : '';
  // 등록한 목소리·세기는 한 구간 바꾸기에서만 쓴다
  const persona = personaFields(mode === 'section' ? 'song' : '', b.personaId);
  if (!persona) return sunoError(req, 400, '목소리 번호가 맞지 않아요. 등록한 목소리는 한 구간 바꾸기에만 쓸 수 있어요.');
  const audioWeight = unit(b.audioWeight), styleWeight = unit(b.styleWeight);
  if (Number.isNaN(audioWeight) || Number.isNaN(styleWeight)) return sunoError(req, 400, '닮게 부르는 세기·스타일 세기는 0~1 사이의 숫자예요.');
  if (!upload) {
    const [row] = await db()`select kind from maker.suno_jobs where task_id = ${taskId}`;
    if (!row) return sunoError(req, 404, '이 서버로 만든 곡이 아니에요.');
    if (row.kind !== 'song') return sunoError(req, 400, '가사 바꾸기는 가사 있는 노래에서만 돼요.');
  }
  const source = upload ? { uploadUrl: upload } : { taskId, audioId };
  if (mode === 'section') {
    const sec = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 480 ? Math.round(v * 100) / 100 : NaN);
    const start = sec(b.start), end = sec(b.end);
    const fullLyrics = clip(b.fullLyrics, 5000);
    if (Number.isNaN(start) || Number.isNaN(end) || end - start < 10) return sunoError(req, 400, '바꿀 구간은 10초 이상이어야 해요.');
    if (!fullLyrics || fullLyrics.length > 5000) return sunoError(req, 400, '바꾼 뒤의 전체 가사가 있어야 해요 (5000자까지).');
    if (!style) return sunoError(req, 400, '이 곡의 스타일을 몰라 구간을 바꿀 수 없어요. 스타일을 적거나 곡 전체 바꾸기를 써 주세요.');
    return await sunoSubmit(req, user, 'song', title, '/api/v1/generate/replace-section', {
      ...source, ...(upload ? { model: SUNO_MODEL } : {}), title, tags: style, prompt: lyrics, lyrics, infillStartS: start, infillEndS: end, fullLyrics,
      ...persona,
      ...(audioWeight !== undefined ? { audioWeight } : {}),
      ...(styleWeight !== undefined ? { styleWeight } : {}),
      ...(negativeTags ? { negativeTags } : {}),
      ...(vocalGender ? { vocalGender } : {}),
    });
  }
  return await sunoSubmit(req, user, 'song', title, '/api/v1/generate/upload-cover', {
    ...source, model: SUNO_MODEL, instrumental: false, title, lyrics,
    ...(lyrics.length <= 3000 ? { prompt: lyrics } : {}),
    ...(style ? { style } : {}),
    ...(negativeTags ? { negativeTags } : {}),
    ...(vocalGender ? { vocalGender } : {}),
  });
}

async function sunoTask(req: Request, url: URL) {
  if (!env('SUNO_API_KEY')) return sunoError(req, 503, '서버에 수노 키가 아직 없어요.');
  const id = url.searchParams.get('id') || '';
  if (!SUNO_TASK_ID.test(id)) return sunoError(req, 400, '작업 번호가 맞지 않아요.');
  const [row] = await db()`select 1 from maker.suno_jobs where task_id = ${id}`;
  if (!row) return sunoError(req, 404, '이 서버로 만든 곡이 아니에요.');
  const out = await sunoCall(`/api/v1/generate/record-info?taskId=${encodeURIComponent(id)}`, { method: 'GET' });
  if (out.code !== 200) {
    // 상태 읽기는 돈이 들지 않는다 — 만들기용 안내(금칙어·크레딧)를 쓰지 않는다
    if (out.code === 401 || out.code === 403) return sunoError(req, 502, '서버의 수노 키가 맞지 않아요. 관리자가 Supabase 의 SUNO_API_KEY 를 확인해야 해요.');
    if (out.code === 405 || out.code === 430) return sunoError(req, 429, '수노에 요청이 너무 잦아요. 잠시 뒤 다시 볼게요.');
    return sunoError(req, 502, '곡 상태를 읽지 못했어요. 잠시 뒤 다시 볼게요.');
  }
  const d = (out.data && typeof out.data === 'object' ? out.data : {}) as Record<string, unknown>;
  const status = typeof d.status === 'string' ? d.status : '';
  const response = (d.response && typeof d.response === 'object' ? d.response : {}) as Record<string, unknown>;
  const list = Array.isArray(response.sunoData) ? response.sunoData : Array.isArray(response.data) ? response.data : [];
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const tracks = list.filter((t) => t && typeof t === 'object').slice(0, 4).map((t: Record<string, unknown>) => ({
    id: str(t.id),
    title: str(t.title),
    audioUrl: str(t.audio_url) || str(t.audioUrl),
    streamUrl: str(t.stream_audio_url) || str(t.streamAudioUrl),
    imageUrl: str(t.image_url) || str(t.imageUrl),
    duration: Number(t.duration) || 0,
    tags: str(t.tags).slice(0, 1000),
    // 가사 — 수노는 만들 때 받은 가사를 prompt 로 돌려준다 (배경음악은 없음). 메이커가 지난 곡으로 영상을 기획할 때 쓴다 (2026-12-07)
    lyrics: str(t.prompt).slice(0, 5000),
  }));
  const ready = tracks.length > 0 && tracks.every((t) => t.audioUrl);
  const done = status === 'SUCCESS' || (status === 'CALLBACK_EXCEPTION' && ready);
  const failed = !done && SUNO_FAILED.has(status);
  const error = !failed ? '' : status === 'SENSITIVE_WORD_ERROR'
    ? '가사나 스타일에 수노가 받지 않는 말이 있어요 (가수 이름·금칙어 등). 고쳐서 다시 해 주세요.'
    : `수노가 곡을 만들지 못했어요${typeof d.errorMessage === 'string' && d.errorMessage ? ` (${d.errorMessage.slice(0, 200)})` : ''}. 다시 해 주세요.`;
  return json(req, 200, { status, done, failed, error, model: songModel(d), tracks }, { 'Cache-Control': 'no-store' });
}

// 가사 시간 — 수노가 노래에 맞춘 단어별 시간(timestamped lyrics). 메이커가 노래 영상의 컷·편 경계를 실제 가사에 맞춘다 (2026-12-08).
// 이 서버로 만든 곡만 · 단어 글자·시작·끝 초만 돌려준다 (파형은 빼고)
const SUNO_AUDIO_ID = /^[A-Za-z0-9_-]{6,80}$/;
async function sunoLyricsTime(req: Request, url: URL) {
  if (!env('SUNO_API_KEY')) return sunoError(req, 503, '서버에 수노 키가 아직 없어요.');
  const id = url.searchParams.get('id') || '';
  const audio = url.searchParams.get('audio') || '';
  if (!SUNO_TASK_ID.test(id) || !SUNO_AUDIO_ID.test(audio)) return sunoError(req, 400, '작업 번호나 곡 번호가 맞지 않아요.');
  const [row] = await db()`select 1 from maker.suno_jobs where task_id = ${id}`;
  if (!row) return sunoError(req, 404, '이 서버로 만든 곡이 아니에요.');
  const out = await sunoCall('/api/v1/generate/get-timestamped-lyrics', { method: 'POST', body: JSON.stringify({ taskId: id, audioId: audio }) });
  if (out.code !== 200) {
    if (out.code === 401 || out.code === 403) return sunoError(req, 502, '서버의 수노 키가 맞지 않아요.');
    if (out.code === 405 || out.code === 430) return sunoError(req, 429, '수노에 요청이 너무 잦아요. 잠시 뒤 다시 해 주세요.');
    return sunoError(req, 502, '가사 시간을 받지 못했어요.');
  }
  const d = (out.data && typeof out.data === 'object' ? out.data : {}) as Record<string, unknown>;
  const list = Array.isArray(d.alignedWords) ? d.alignedWords : [];
  const words = list.filter((w) => w && typeof w === 'object').slice(0, 3000).map((w: Record<string, unknown>) => ({
    w: typeof w.word === 'string' ? w.word.slice(0, 200) : '',
    s: Number(w.startS),
    e: Number(w.endS),
  })).filter((w) => w.w && Number.isFinite(w.s) && Number.isFinite(w.e));
  return json(req, 200, { words, cer: Number(d.hootCer) || 0 }, { 'Cache-Control': 'no-store' });
}

async function sunoList(req: Request, user: MakerUser | null) {
  const rows = await db()`
    select task_id, kind, title, at from maker.suno_jobs
    where task_id is not null and at > now() - make_interval(days => ${SUNO_LIST_DAYS})
      and (${user ? user.id : null}::bigint is null or user_id = ${user ? user.id : null}::bigint or (user_id is null and ${user?.role === 'master'}::boolean))
    order by at desc limit 30`;
  const items = rows.map((r) => ({ taskId: r.task_id, kind: r.kind, title: r.title, at: new Date(r.at).getTime() }));
  return json(req, 200, { items }, { 'Cache-Control': 'no-store' });
}

const convo = makeConvo({ db, json, tokenValid, env, sha256, sameBytes, clientId, userOf: async (token: string | null) => (await users.passOf(token))?.user ?? null });
// 답을 보낸 뒤에도 끝까지 하게 함수를 살려 둔다 (supabase.com/docs/guides/functions/background-tasks)
const later = (work: Promise<unknown>) => { const rt = (globalThis as any).EdgeRuntime; if (rt && rt.waitUntil) rt.waitUntil(work); };
const steps = makeSteps({
  db, json, tokenValid, sha256, userOf: async (token: string | null) => (await users.passOf(token))?.user ?? null, admin: (req: Request) => convo.admin(req), later,
});
const answers = makeAnswers({
  db, json, later,
  ownerOf: async (token: string) => { const pass = await users.passOf(token); return !pass ? null : pass.user ? `u:${pass.user.id}` : `t:${hex(await sha256(token))}`; },
});
/* 번호표를 아는 메이커(?ticket=1)에게만 — 예전 화면은 하던 대로 */
const slowly = (req: Request, url: URL, token: string, call: (signal: AbortSignal) => Promise<Response>) => slowJson(call, new Headers(cors(req)), url.searchParams.get('ticket') === '1'
  ? { left: req.signal, park: (upstream, stop, leftMs) => answers.park(req, token, new Headers(cors(req)), upstream, stop, leftMs) } : {});
const users = makeUsers({
  db, json, env, clientId, teamTokenExp,
  sign: async (text: string) => hex(new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(), enc.encode(text)))),
  sameText: (a: string, b: string) => sameBytes(enc.encode(a), enc.encode(b)),
  rootCheck: (req: Request) => convo.admin(req),
});
const works = makeWorks({
  db, json, sha256, passOf: users.passOf,
  text: (req: Request, body: string) => new Response(body, { status: 200, headers: { ...cors(req), 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }),
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  const url = new URL(req.url);
  // /functions/v1/seedance-maker/... 또는 /seedance-maker/... 둘 다 받는다
  const path = url.pathname.replace(/^\/(functions\/v1\/)?seedance-maker\/?/, '');
  try {
    if (path === 'login' && req.method === 'POST') return await login(req);
    if (path === 'login/options' && req.method === 'GET') return await users.options(req);
    if (path.startsWith('users/')) return await users.route(req, path.slice('users/'.length));
    if (path === 'health') return json(req, 200, { ok: true, configured: !!(env('MAKER_PASSWORD') && env('DEEPSEEK_API_KEY')), gemini: !!env('GEMINI_API_KEY') });
    // 통행증 확인 — 영상 서버(Railway)가 묻는다. 사람의 통행증이면 지금의 역할 · 크레딧도 함께 준다 (외부 호출 없음)
    // teamLogin 이 false 면 영상 서버는 기억해 둔 공용 통행증을 바로 버린다
    if (path === 'session' && req.method === 'GET') {
      if (!env('MAKER_PASSWORD') || !env('DEEPSEEK_API_KEY')) return json(req, 503, { ok: false, reason: 'not_configured' }, { 'Cache-Control': 'no-store' });
      const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const pass = await users.passOf(bearer);
      if (!pass) return json(req, 401, { ok: false, reason: 'invalid' }, { 'Cache-Control': 'no-store' });
      return json(req, 200, { ok: true, app: 'seedance-maker', expiresAt: pass.exp, teamLogin: pass.teamLogin, ...(pass.user ? { user: pass.user } : {}) }, { 'Cache-Control': 'no-store' });
    }

    if (path.startsWith('deepseek/')) {
      const rest = path.slice('deepseek/'.length);
      if (!DEEPSEEK_PATHS.some((re) => re.test(rest)) || req.method !== 'POST') return json(req, 404, { error: '허용되지 않은 DeepSeek 경로입니다.' });
      const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (!(await tokenValid(bearer))) return json(req, 401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } });
      const tooBig = () => json(req, 413, { error: { message: '요청이 너무 큽니다 (DeepSeek 한도 48MB). 사진 수를 줄여 주세요.' } });
      if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return tooBig();
      let raw: Uint8Array | null = new Uint8Array(await req.arrayBuffer());
      if (raw.length > MAX_BODY) return tooBig();
      const trace = traceOf(url);
      let kept: unknown = null;
      const body = rewrite(raw, (b) => {
        if (!DEEPSEEK_MODELS.includes(String(b.model))) return '허용되지 않은 모델입니다.';
        if (b.stream) return '스트리밍 요청은 받지 않습니다.';
        if (typeof b.max_tokens === 'number' && b.max_tokens > DEEPSEEK_MAX_TOKENS) b.max_tokens = DEEPSEEK_MAX_TOKENS;
        if (trace) try { kept = keepRequest(b); } catch { /* 기록은 덤 */ }
      });
      raw = null;   // 답을 기다리는 동안 받은 본문을 들고 있지 않는다
      if (body === null) return json(req, 400, { error: { message: '요청 본문이 JSON이 아닙니다.' } });
      if (typeof body === 'string') return json(req, 400, { error: { message: body } });
      const headers = new Headers({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${env('DEEPSEEK_API_KEY')}` });
      return await slowly(req, url, bearer, (signal) => {
        const answer = fetch(`https://api.deepseek.com/${rest}`, { method: 'POST', headers, body, signal });
        return trace && kept ? steps.watch(trace, kept, bearer, answer) : answer;
      });
    }
    if (path.startsWith('answers/')) return await answers.route(req, path.slice('answers/'.length));

    if (path.startsWith('gemini/')) {
      const rest = path.slice('gemini/'.length);
      if (!GEMINI_ROUTES.some((r) => r.re.test(rest) && r.methods.includes(req.method))) return json(req, 404, { error: { message: '허용되지 않은 Gemini 경로입니다.' } });
      if (!(await tokenValid(req.headers.get('x-goog-api-key')))) return json(req, 401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } });
      if (!env('GEMINI_API_KEY')) return json(req, 503, { error: { message: '서버에 Gemini 키가 없습니다 (GEMINI_API_KEY 비밀 값 필요).' } });
      const headers = new Headers({ 'x-goog-api-key': env('GEMINI_API_KEY') });
      const type = req.headers.get('content-type');
      if (type) headers.set('Content-Type', type);
      const query = new URLSearchParams(url.search);
      query.delete('key');   // 키는 서버가 헤더로만 붙인다
      query.delete('ticket');
      const qs = query.toString();
      const upstream = `https://generativelanguage.googleapis.com/${rest}${qs ? '?' + qs : ''}`;
      // 긴 영상을 보는 답은 오래 걸린다 — DeepSeek 처럼 끊기지 않게 넘겨준다
      // @ts-ignore Deno 스트림 전달
      if (rest.endsWith(':generateContent')) return await slowly(req, url, req.headers.get('x-goog-api-key') || '', (signal) => fetch(upstream, { method: 'POST', headers, body: req.body, duplex: 'half', signal }));
      for (const name of GEMINI_UPLOAD_HEADERS) { const value = req.headers.get(name); if (value) headers.set(name, value); }
      return await relay(req, upstream, headers);
    }

    if (path.startsWith('suno/')) {
      const rest = path.slice('suno/'.length);
      // 수노의 완성 알림: 통행증이 없다 — 주소의 자리 서명으로만 믿는다. 늘 바로 200
      if (rest === 'callback' && req.method === 'POST') return await sunoCallback(req, url);
      const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const pass = await users.passOf(bearer);
      if (!pass) return json(req, 401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } });
      // 누구나 가입할 수 있으므로, 팀의 수노 크레딧은 크레딧이 있는 사람에게만 연다 (users.ts 의 maySpend)
      if (!maySpend(pass.user) && rest !== 'status') {
        if (rest === 'list' && req.method === 'GET') return json(req, 200, { items: [] }, { 'Cache-Control': 'no-store' });
        return json(req, 403, { error: { message: '아직 쓸 수 있는 크레딧이 없어요. 마스터에게 크레딧을 넣어 달라고 해 주세요.' } });
      }
      if (rest === 'status' && req.method === 'GET') return await sunoStatus(req);
      if (rest === 'generate' && req.method === 'POST') return await sunoGenerate(req, pass.user);
      if (rest === 'extend' && req.method === 'POST') return await sunoExtend(req, pass.user);
      if (rest === 'persona' && req.method === 'POST') return await sunoPersona(req);
      if (rest === 'relyric' && req.method === 'POST') return await sunoRelyric(req, pass.user);
      if (rest === 'upload' && req.method === 'POST') return await sunoUpload(req, url);
      if (rest === 'task' && req.method === 'GET') return await sunoTask(req, url);
      if (rest === 'list' && req.method === 'GET') return await sunoList(req, pass.user);
      if (rest === 'lyrics-time' && req.method === 'GET') return await sunoLyricsTime(req, url);
      return json(req, 404, { error: { message: '허용되지 않은 수노 경로입니다.' } });
    }
    // 링크 열기 — DeepSeek 는 웹을 열지 못하고 브라우저는 다른 사이트를 읽지 못해서 서버가 대신 연다 (page.ts)
    if (path === 'page' && req.method === 'POST') {
      const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (!(await tokenValid(bearer))) return json(req, 401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } });
      let target = '';
      try { target = String((await req.json())?.url || ''); } catch { /* 아래에서 막는다 */ }
      if (!target || target.length > 4000) return json(req, 400, { error: { message: '열 주소가 없어요.' } });
      return json(req, 200, await readPage(target), { 'Cache-Control': 'no-store' });
    }
    if (path === 'convo/steps') return await steps.route(req, url);
    if (path.startsWith('works/')) return await works.route(req, path.slice('works/'.length), url);
    if (path.startsWith('convo/')) return await convo.route(req, path.slice('convo/'.length), url);
    return json(req, 404, { error: '없는 경로입니다.' });
  } catch (error) {
    console.error('[seedance-maker]', error instanceof Error ? error.name : 'error');
    return json(req, 502, { error: { message: '중계 서버에서 오류가 났습니다. 잠시 뒤 다시 시도하세요.' } });
  }
});
