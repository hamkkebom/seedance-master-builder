// 시던스 2.5 프롬프트 메이커 — AI 중계 서버 (Supabase Edge Function)
// 브라우저는 키를 모른다. 비밀번호로 로그인하면 12시간짜리 통행증을 받고,
// 그 통행증으로 DeepSeek·Gemini 호출을 이 서버에 맡긴다. 서버가 진짜 키를 붙여 대신 부른다.
//
// 필요한 비밀 값 (Supabase 대시보드 → Edge Functions → Secrets 에서 직접 넣는다. 코드·GitHub에는 없다)
//   MAKER_PASSWORD     로그인 비밀번호
//   DEEPSEEK_API_KEY   DeepSeek 키
//   GEMINI_API_KEY     Gemini 키 (없으면 영상 업그레이드만 못 씀)
//
// 경로 (함수 주소 뒤)
//   POST /login                      { password } → { token, expiresAt, gemini }
//   GET  /session                    (Authorization: Bearer <통행증>) → { ok, app, expiresAt } — 영상 서버가 통행증을 확인할 때
//   POST /deepseek/chat/completions  (Authorization: Bearer <통행증>)
//   POST /deepseek/beta/chat/completions
//   *    /gemini/v1beta/...           (x-goog-api-key: <통행증>)
//   POST /gemini/upload/v1beta/files
import postgres from 'https://deno.land/x/postgresjs@v3.4.5/mod.js';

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
const DEEPSEEK_MAX_TOKENS = 16000;
const DEEPSEEK_MAX_BODY = 15 * 1024 * 1024;   // 자유대화에 첨부한 사진(base64)까지 담을 크기
const GEMINI_ROUTES = [
  { re: /^v1beta\/models\/gemini-3\.5-flash:generateContent$/, methods: ['POST'] },
  { re: /^v1beta\/files\/[\w-]+$/, methods: ['GET'] },
  { re: /^upload\/v1beta\/files$/, methods: ['POST'] },
];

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
        'Access-Control-Allow-Headers': 'authorization, content-type, x-goog-api-key',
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
async function tokenValid(token: string | null) {
  // 비밀 값이 비어 있으면 서명 열쇠를 누구나 계산할 수 있다 → 그때는 어떤 통행증도 받지 않는다
  if (!env('MAKER_PASSWORD') || !env('DEEPSEEK_API_KEY')) return false;
  const m = /^mk1\.(\d{10,16})\.([0-9a-f]{64})$/.exec(token || '');
  if (!m) return false;
  if (Number(m[1]) < Date.now()) return false;
  const sig = Uint8Array.from(m[2].match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.verify('HMAC', await signingKey(), sig, enc.encode(m[1]));
}

// 로그인 시도는 IP를 그대로 남기지 않고 해시로만 남긴다
async function clientId(req: Request) {
  // cf-connecting-ip는 앞단(Cloudflare)이 덮어써서 브라우저가 꾸밀 수 없다. 없을 때만 x-forwarded-for 첫 값을 쓴다
  const ip = (req.headers.get('cf-connecting-ip') || '').trim()
    || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  return hex(await sha256(`maker-ip|${ip}`)).slice(0, 32);
}

async function login(req: Request) {
  if (!env('MAKER_PASSWORD') || !env('DEEPSEEK_API_KEY')) {
    return json(req, 503, { error: '서버 설정이 아직 끝나지 않았습니다 (MAKER_PASSWORD·DEEPSEEK_API_KEY 비밀 값 필요).' });
  }
  const raw = await req.text();
  if (raw.length > 1024) return json(req, 413, { error: '요청이 너무 큽니다.' });
  let password = '';
  try { password = String(JSON.parse(raw).password || ''); } catch { /* 빈 비밀번호로 처리 */ }
  const who = await clientId(req);
  const expected = await sha256(env('MAKER_PASSWORD'));
  // 확인과 기록을 한 트랜잭션에서 하나씩 — 동시에 여러 번 보내 잠금을 건너뛰지 못하게
  const { locked, ok, mine, crowded } = await db().begin(async (t) => {
    await t`select pg_advisory_xact_lock(727274)`;
    const [{ mine, all }] = await t`
      select count(*) filter (where client = ${who})::int as mine, count(*)::int as all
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
  return new Response(res.body, { status: res.status, headers: out });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  const url = new URL(req.url);
  // /functions/v1/seedance-maker/... 또는 /seedance-maker/... 둘 다 받는다
  const path = url.pathname.replace(/^\/(functions\/v1\/)?seedance-maker\/?/, '');
  try {
    if (path === 'login' && req.method === 'POST') return await login(req);
    if (path === 'health') return json(req, 200, { ok: true, configured: !!(env('MAKER_PASSWORD') && env('DEEPSEEK_API_KEY')), gemini: !!env('GEMINI_API_KEY') });
    // 통행증 확인 — 영상 서버(Railway)가 묻는다. DB·외부 호출 없음
    if (path === 'session' && req.method === 'GET') {
      if (!env('MAKER_PASSWORD') || !env('DEEPSEEK_API_KEY')) return json(req, 503, { ok: false, reason: 'not_configured' }, { 'Cache-Control': 'no-store' });
      const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const m = /^mk1\.(\d{10,16})\./.exec(bearer);
      if (!m || !(await tokenValid(bearer))) return json(req, 401, { ok: false, reason: 'invalid' }, { 'Cache-Control': 'no-store' });
      return json(req, 200, { ok: true, app: 'seedance-maker', expiresAt: Number(m[1]) }, { 'Cache-Control': 'no-store' });
    }

    if (path.startsWith('deepseek/')) {
      const rest = path.slice('deepseek/'.length);
      if (!DEEPSEEK_PATHS.some((re) => re.test(rest)) || req.method !== 'POST') return json(req, 404, { error: '허용되지 않은 DeepSeek 경로입니다.' });
      const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (!(await tokenValid(bearer))) return json(req, 401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } });
      const raw = await req.text();
      if (raw.length > DEEPSEEK_MAX_BODY) return json(req, 413, { error: { message: '요청이 너무 큽니다.' } });
      let body: Record<string, unknown>;
      try { body = JSON.parse(raw); } catch { return json(req, 400, { error: { message: '요청 본문이 JSON이 아닙니다.' } }); }
      if (!DEEPSEEK_MODELS.includes(String(body.model))) return json(req, 400, { error: { message: '허용되지 않은 모델입니다.' } });
      if (body.stream) return json(req, 400, { error: { message: '스트리밍 요청은 받지 않습니다.' } });
      if (typeof body.max_tokens === 'number' && body.max_tokens > DEEPSEEK_MAX_TOKENS) body.max_tokens = DEEPSEEK_MAX_TOKENS;
      const headers = new Headers({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${env('DEEPSEEK_API_KEY')}` });
      return await relay(req, `https://api.deepseek.com/${rest}`, headers, JSON.stringify(body));
    }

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
      const qs = query.toString();
      return await relay(req, `https://generativelanguage.googleapis.com/${rest}${qs ? '?' + qs : ''}`, headers);
    }
    return json(req, 404, { error: '없는 경로입니다.' });
  } catch (error) {
    console.error('[seedance-maker]', error instanceof Error ? error.name : 'error');
    return json(req, 502, { error: { message: '중계 서버에서 오류가 났습니다. 잠시 뒤 다시 시도하세요.' } });
  }
});
