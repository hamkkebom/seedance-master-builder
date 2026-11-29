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
//   POST /deepseek/chat/completions  (Authorization: Bearer <통행증>)
//   POST /deepseek/beta/chat/completions
//   *    /gemini/v1beta/...           (x-goog-api-key: <통행증>)
//   POST /gemini/upload/v1beta/files
//   POST /hf/generate                (Authorization: Bearer <통행증>) Higgsfield Seedance 2.5 텍스트→영상 접수
//   GET  /hf/list                    최근 생성 기록(서버 DB) + 진행 중인 것 상태 갱신
//   POST /hf/cancel/<request_id>     대기 중인 생성 취소
// Higgsfield 비밀 값: HF_KEY = "KEY_ID:KEY_SECRET", HF_DAILY_LIMIT(선택, 기본 30 — 24시간 생성 수 상한)
import postgres from 'https://deno.land/x/postgresjs@v3.4.5/mod.js';

const SESSION_HOURS = 12;
const LOCK_WINDOW_MIN = 15;
const MAX_FAIL_PER_CLIENT = 5;
const MAX_FAIL_GLOBAL = 30;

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

const HF_BASE = 'https://api.higgsfield.ai';
const HF_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];
const HF_RESOLUTIONS = ['480p', '720p', '1080p'];
const HF_ACTIVE = ['queued', 'in_progress'];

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
  const m = /^mk1\.(\d{10,16})\.([0-9a-f]{64})$/.exec(token || '');
  if (!m) return false;
  if (Number(m[1]) < Date.now()) return false;
  const sig = Uint8Array.from(m[2].match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.verify('HMAC', await signingKey(), sig, enc.encode(m[1]));
}

// 로그인 시도는 IP를 그대로 남기지 않고 해시로만 남긴다
async function clientId(req: Request) {
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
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
  const { locked, ok, mine } = await db().begin(async (t) => {
    await t`select pg_advisory_xact_lock(727274)`;
    const [{ mine, all }] = await t`
      select count(*) filter (where client = ${who})::int as mine, count(*)::int as all
      from maker.login_attempts
      where ok = false and at > now() - make_interval(mins => ${LOCK_WINDOW_MIN})`;
    if (mine >= MAX_FAIL_PER_CLIENT || all >= MAX_FAIL_GLOBAL) return { locked: true, ok: false, mine };
    const ok = sameBytes(await sha256(password), expected);
    await t`insert into maker.login_attempts (client, ok) values (${who}, ${ok})`;
    await t`delete from maker.login_attempts where at < now() - interval '1 day'`;
    return { locked: false, ok, mine };
  });
  if (locked) {
    return json(req, 429, { error: `비밀번호를 여러 번 틀려 ${LOCK_WINDOW_MIN}분 동안 잠겼습니다. 잠시 뒤 다시 시도하세요.` }, { 'Retry-After': String(LOCK_WINDOW_MIN * 60) });
  }
  if (!ok) {
    const left = Math.max(0, MAX_FAIL_PER_CLIENT - mine - 1);
    return json(req, 401, { error: left ? `비밀번호가 맞지 않습니다 (${left}번 더 틀리면 잠시 잠깁니다).` : '비밀번호가 맞지 않습니다. 잠시 잠깁니다.' });
  }
  return json(req, 200, { ...(await issueToken()), gemini: !!env('GEMINI_API_KEY'), higgsfield: !!env('HF_KEY') });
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

// ---------- Higgsfield (Seedance 2.5) ----------
function hfHeaders(extra: Record<string, string> = {}) {
  return { 'Authorization': `Key ${env('HF_KEY')}`, ...extra };
}
function hfMessage(status: number, body: string) {
  let detail = '';
  try { const j = JSON.parse(body); detail = String(j.detail || j.error || j.message || ''); } catch { detail = body.slice(0, 200); }
  detail = detail.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 120);
  if (status === 401) return 'Higgsfield 키가 맞지 않습니다 (서버 HF_KEY 확인).';
  if (status === 403) return 'Higgsfield 잔액이 부족하거나 키가 만료·중지되었습니다.';
  if (status === 429) return 'Higgsfield 대기열이 가득 찼습니다. 잠시 뒤 다시 시도하세요.';
  if (status === 423 || status === 503) return 'Higgsfield 모델이 잠시 준비 중입니다. 잠시 뒤 다시 시도하세요.';
  return `Higgsfield 요청 실패 (HTTP ${status})${detail ? `: ${detail}` : ''}`;
}
async function hfRefresh(row: { request_id: string }) {
  const res = await fetch(`${HF_BASE}/requests/${encodeURIComponent(row.request_id)}/status`, { headers: hfHeaders() });
  if (!res.ok) return null;
  const j = await res.json().catch(() => null);
  if (!j || !j.status) return null;
  let videoUrl: string | null = null;
  try { const u = new URL(String((j.video && j.video.url) || '')); if (u.protocol === 'https:') videoUrl = u.href; } catch { /* 주소 없음 */ }
  const expires = j.expires_at ? new Date(j.expires_at) : null;
  const error = j.error ? String(j.error).replace(/[\u0000-\u001f<>]/g, ' ').slice(0, 300) : null;
  await db()`update maker.generations set status = ${String(j.status)}, video_url = coalesce(${videoUrl}, video_url),
    expires_at = coalesce(${expires}, expires_at), error = ${error}, updated_at = now() where request_id = ${row.request_id}`;
  return true;
}
async function higgsfield(req: Request, sub: string) {
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!(await tokenValid(bearer))) return json(req, 401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } });
  if (!env('HF_KEY')) return json(req, 503, { error: { message: '서버에 Higgsfield 키가 없습니다 (HF_KEY 비밀 값 필요).' } });
  const s = db();

  if (sub === 'generate' && req.method === 'POST') {
    const raw = await req.text();
    if (raw.length > 60000) return json(req, 413, { error: { message: '프롬프트가 너무 깁니다.' } });
    let b: Record<string, unknown>;
    try { b = JSON.parse(raw); } catch { return json(req, 400, { error: { message: '요청 본문이 JSON이 아닙니다.' } }); }
    const prompt = String(b.prompt || '').trim();
    const duration = Math.round(Number(b.duration));
    const aspect = String(b.aspect_ratio || '16:9');
    const resolution = String(b.resolution || '720p');
    const audio = b.generate_audio !== false;
    const idem = /^[\w-]{8,64}$/.test(String(b.idempotency_key || '')) ? String(b.idempotency_key) : crypto.randomUUID();
    if (!prompt) return json(req, 400, { error: { message: '프롬프트가 비어 있습니다.' } });
    if (!(duration >= 4 && duration <= 30)) return json(req, 400, { error: { message: '길이는 4~30초여야 합니다.' } });
    if (!HF_RATIOS.includes(aspect)) return json(req, 400, { error: { message: '허용되지 않은 화면 비율입니다.' } });
    if (!HF_RESOLUTIONS.includes(resolution)) return json(req, 400, { error: { message: '허용되지 않은 해상도입니다.' } });
    const limit = Math.max(1, Number(env('HF_DAILY_LIMIT')) || 30);
    const params = { duration, aspect_ratio: aspect, resolution, generate_audio: audio };
    // 한도 확인과 자리 잡기를 한 잠금 안에서 — 동시에 여러 번 보내 한도를 넘기지 못하게
    const slot = await s.begin(async (t) => {
      await t`select pg_advisory_xact_lock(727275)`;
      const [dup] = await t`select request_id, status from maker.generations where request_id = ${'idem-' + idem}`;
      if (dup) return { dup };
      const [{ n }] = await t`select count(*)::int as n from maker.generations
        where created_at > now() - interval '1 day' and status <> 'submit_failed'`;
      if (n >= limit) return null;
      const [r] = await t`insert into maker.generations (request_id, status, prompt, params)
        values (${'idem-' + idem}, 'submitting', ${prompt}, ${s.json(params)}) returning id`;
      return { id: r.id as number };
    });
    if (!slot) return json(req, 429, { error: { message: `하루 생성 한도(${limit}개)에 닿았습니다. 내일 다시 시도하거나 서버 HF_DAILY_LIMIT를 늘리세요.` } });
    if ('dup' in slot) return json(req, 409, { error: { message: '같은 생성 요청을 이미 받았습니다. 「생성 결과」 탭을 확인하세요.' } });
    const res = await fetch(`${HF_BASE}/bytedance/seedance-2.5/text-to-video`, {
      method: 'POST',
      headers: hfHeaders({ 'Content-Type': 'application/json', 'Idempotency-Key': idem }),
      body: JSON.stringify({ prompt, ...params }),
    });
    const text = await res.text();
    let j: { request_id?: string; status?: string } = {};
    try { j = JSON.parse(text); } catch { /* 아래에서 처리 */ }
    if (!res.ok || !j.request_id) {
      const message = !res.ok ? hfMessage(res.status, text) : 'Higgsfield 응답에 접수 번호가 없습니다.';
      await s`update maker.generations set status = 'submit_failed', error = ${message}, updated_at = now() where id = ${slot.id}`;
      return json(req, res.status === 429 ? 429 : 502, { error: { message } });
    }
    await s`update maker.generations set request_id = ${j.request_id}, status = ${j.status || 'queued'}, updated_at = now() where id = ${slot.id}`;
    return json(req, 200, { request_id: j.request_id, status: j.status || 'queued' });
  }

  if (sub === 'list' && req.method === 'GET') {
    const rows = await s`select request_id, created_at, updated_at, status, left(prompt, 600) as prompt, params, video_url, expires_at, error
      from maker.generations where status not in ('submitting', 'submit_failed') order by created_at desc limit 40`;
    const active = rows.filter((r: { status: string; created_at: Date; updated_at: Date }) => HF_ACTIVE.includes(r.status) && Date.now() - new Date(r.created_at).getTime() < 86400000 && Date.now() - new Date(r.updated_at).getTime() > 5000).slice(0, 8);
    if (active.length) {
      await Promise.all(active.map((r: { request_id: string }) => hfRefresh(r).catch(() => null)));
      const fresh = await s`select request_id, created_at, updated_at, status, left(prompt, 600) as prompt, params, video_url, expires_at, error
        from maker.generations where status not in ('submitting', 'submit_failed') order by created_at desc limit 40`;
      return json(req, 200, { items: fresh });
    }
    return json(req, 200, { items: rows });
  }

  const cancel = /^cancel\/([\w-]{6,80})$/.exec(sub);
  if (cancel && req.method === 'POST') {
    const id = cancel[1];
    const [row] = await s`select request_id from maker.generations where request_id = ${id}`;
    if (!row) return json(req, 404, { error: { message: '없는 생성 기록입니다.' } });
    const res = await fetch(`${HF_BASE}/requests/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: hfHeaders() });
    if (res.status === 202 || res.ok) {
      await s`update maker.generations set status = 'canceled', updated_at = now() where request_id = ${id}`;
      return json(req, 200, { ok: true });
    }
    return json(req, 409, { error: { message: res.status === 400 ? '이미 만들기 시작해서 취소할 수 없습니다.' : hfMessage(res.status, await res.text()) } });
  }
  return json(req, 404, { error: { message: '없는 Higgsfield 경로입니다.' } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  const url = new URL(req.url);
  // /functions/v1/seedance-maker/... 또는 /seedance-maker/... 둘 다 받는다
  const path = url.pathname.replace(/^\/(functions\/v1\/)?seedance-maker\/?/, '');
  try {
    if (path === 'login' && req.method === 'POST') return await login(req);
    if (path === 'health') return json(req, 200, { ok: true, configured: !!(env('MAKER_PASSWORD') && env('DEEPSEEK_API_KEY')), gemini: !!env('GEMINI_API_KEY'), higgsfield: !!env('HF_KEY') });
    if (path.startsWith('hf/')) return await higgsfield(req, path.slice(3));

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
