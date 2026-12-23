// 대화 기록 — 팀원이 메이커 AI와 나눈 대화를 남겨, 나중에 규칙·프롬프트를 고치는 데 쓴다 (2026-12-09 사용자 결정)
//
//   POST /convo/log      (Authorization: Bearer <통행증>)
//                        { session, browser, tab, ctx?, startedAt, messages[], final?, events[], choices? } → { ok: true }
//                        같은 session 으로 다시 보내면 그 기록을 새 내용으로 바꾼다 (대화가 늘 때마다 통째로 보낸다)
//   GET  /convo/export   (Authorization: Bearer <관리자 비밀번호>)
//                        ?tab=&from=YYYY-MM-DD&to=YYYY-MM-DD&before=<id>&limit=(1~50, 기본 20) — 한 번에 20MB 안쪽까지
//                        → { items: [{ id, session, browser, tab, ctx, startedAt, updatedAt, turns, data }], next }
//
// 지키는 것
//   · 사람 이름은 메이커에게서 받지 않는다 — 사람별 계정의 통행증에서 서버가 읽은 사람 번호만 남긴다 (2026-12-18). 내보내기·요약에는 그 사람의 이름이 붙는다
//     browser 는 브라우저마다 메이커가 만든 무작위 번호 (계정이 없는 기록을 묶는 데 쓴다)
//   · 비밀번호·키·통행증처럼 보이는 글자는 서버에서도 한 번 더 지운다 (메이커가 먼저 지우고 보낸다)
//   · 사진·노래 파일은 받지 않는다 — 이름·크기·종류만. data: 주소(사진 데이터)는 글에서 지운다
//   · 지우지 않는다 (보관 기간 없음 — 사용자 결정). 대신 하루 상한을 둔다 (통행증이 새어 쓰레기가 쌓이지 않게):
//     새 기록 전체 3000개 · 한 브라우저 300개 · 하루 동안 바뀐 기록의 크기 합 300MB
//   · 관리자 비밀번호(MAKER_ADMIN_PASSWORD)는 팀 비밀번호와 달라야 하고, 틀리면 잠근다 (한 곳에서 5번 → 15분, 모두 합쳐 20번 → 1시간)
//
// 이 파일은 Deno(Supabase)와 Node(시험) 둘 다에서 돈다 — 바깥 모듈을 불러오지 않고, 지울 수 있는 타입 표기만 쓴다

export const CONVO_TABS = ['chat', 'mv', 'board', 'upgrade', 'music'];
export const CONVO_MAX_BODY = 600 * 1024;
export const CONVO_DAILY_NEW = 3000;
export const CONVO_DAILY_NEW_PER_BROWSER = 300;
export const CONVO_DAILY_BYTES = 300 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ROLES = ['user', 'assistant', 'note'];
const MAX_MESSAGES = 400;
const MAX_TEXT = 20000;
const MAX_EVENTS = 300;
const MAX_FILES = 12;
const EXPORT_MAX = 50;
const EXPORT_DEFAULT = 20;
const EXPORT_BYTES = 20 * 1024 * 1024;
const ADMIN_LOCK_MIN = 15;
const ADMIN_MAX_FAIL = 5;
const ADMIN_GLOBAL_MIN = 60;
const ADMIN_GLOBAL_FAIL = 20;
const ADMIN_MIN_LENGTH = 12;
const utf8 = new TextEncoder();
const byteLength = (text: string) => utf8.encode(text).length;   // 크기 상한은 글자 수가 아니라 바이트로 (한글은 한 글자에 3바이트)

/* 비밀처럼 보이는 글자를 지운다 — 대화에 키나 비밀번호를 붙여 넣는 일이 있다 (메이커의 대화 기록 스크립트와 같은 규칙)
   비밀번호 말 뒤의 값은 「:」·「=」·「은/는/이/가」 뒤에 오는 영문·숫자 값만 지운다 — 「secret garden」·「암호 해독」 같은 말은 그대로 둔다 */
const longValue = (m: string) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[긴 값 뺌]' : m);
const SECRET_RES: [RegExp, string | ((m: string) => string)][] = [
  [/data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=\s]{16,}/g, '[파일 데이터 뺌]'],
  [/mk[12]\.[\d.]{10,45}\.[0-9a-f]{16,}/gi, '[통행증 뺌]'],
  [/\bBearer\s+[^\s"']{8,}/gi, 'Bearer [뺌]'],
  [/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}/g, '[키 뺌]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[키 뺌]'],
  [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}/g, '[키 뺌]'],
  [/(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, '[토큰 뺌]'],   // \b 로 시작하면 「-eyJ…-eyJ…」 같은 글에서 아주 느려진다
  [/((?:비밀\s*번호|비번|패스워드|암호|password|passwd|api\s*key|api\s*키|access\s*key|secret|시크릿|토큰|token)\s*(?:은|는|이|가|:|=|：)\s*)["'「]?[!#-&(-+\--~]{4,}/gi, '$1[뺌]'],
  [/\b[0-9a-f]{32,}\b/gi, longValue],
  [/[A-Za-z0-9_-]{40,}/g, longValue],
];
export function redact(text: unknown): string {
  let out = String(text == null ? '' : text);
  for (const [re, to] of SECRET_RES) out = out.replace(re, to as any);
  return out;
}
/* 먼저 자르고 지운다 (아주 긴 글을 통째로 검사하지 않게) */
function cut(text: unknown, max: number): string {
  const s = String(text == null ? '' : text);
  return s.length > max ? `${redact(s.slice(0, max))}…(${s.length - max}자 줄임)` : redact(s);
}
function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
/* 선택값·최종 결과 같은 작은 객체 — 깊이·개수·길이를 묶고 글자는 모두 비밀 지우기를 거친다 */
const SECRET_KEY_RE = /^(?:pass(?:word|wd)?|pw|.*password.*|.*token.*|.*secret.*|.*api.?key.*|.*credential.*|authorization|cookie)$/i;
function tidy(value: unknown, depth = 0): unknown {
  if (value == null) return null;
  if (typeof value === 'string') return value.startsWith('data:') ? `[파일 ${Math.round(value.length * 0.75)}바이트 뺌]` : cut(value, MAX_TEXT);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= 5) return null;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => tidy(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
      const k = String(key).slice(0, 60);
      out[cut(k, 60)] = SECRET_KEY_RE.test(k) ? '[뺌]' : tidy(item, depth + 1);
    }
    return out;
  }
  return null;
}
function files(list: unknown) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_FILES).map((f) => {
    const item = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
    return { name: cut(item.name || '', 120), size: num(item.size), type: cut(item.type || '', 60) };
  });
}

export type ConvoRow = {
  session: string; browser: string; tab: string; ctx: string; startedAt: Date; turns: number;
  data: { messages: unknown[]; final: unknown; events: unknown[]; choices: unknown };
};

/* 메이커가 보낸 기록을 검사하고 정리한다. 틀리면 { ok: false, error } */
export function cleanLog(raw: unknown, now = Date.now()): { ok: true; row: ConvoRow } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '기록 형식이 아니에요.' };
  const body = raw as Record<string, unknown>;
  const session = String(body.session || '');
  const browser = String(body.browser || '');
  if (!ID_RE.test(session) || !ID_RE.test(browser)) return { ok: false, error: '기록 번호가 맞지 않아요.' };
  const tab = String(body.tab || '');
  if (!CONVO_TABS.includes(tab)) return { ok: false, error: '모르는 탭이에요.' };
  if (!Array.isArray(body.messages) || !body.messages.length) return { ok: false, error: '대화가 비어 있어요.' };
  // 사용자 말이 없어도 받는다 — 영상 업그레이드는 AI 분석과 「B 만들기」만으로 끝나기도 한다 (그때는 만들기 기록이 있다)
  let list = body.messages.filter((m) => m && typeof m === 'object' && ROLES.includes(String((m as Record<string, unknown>).role)));
  if (list.length > MAX_MESSAGES) list = list.slice(0, 20).concat(list.slice(-(MAX_MESSAGES - 20)));   // 앞(처음 요청)과 끝(마지막 선택)을 남긴다
  const messages = list.map((m) => {
    const item = m as Record<string, unknown>;
    const out: Record<string, unknown> = { role: String(item.role), text: cut(item.text || '', MAX_TEXT) };
    const at = num(item.at);
    if (at) out.at = at;
    const fs = files(item.files);
    if (fs.length) out.files = fs;
    if (item.extra && typeof item.extra === 'object') out.extra = tidy(item.extra);   // 카드·바뀐 점 같은 덧붙임
    return out;
  });
  const events = (Array.isArray(body.events) ? body.events : []).slice(-MAX_EVENTS)
    .filter((e) => e && typeof e === 'object' && /^[a-z][a-z0-9_-]{1,39}$/.test(String((e as Record<string, unknown>).type)))
    .map((e) => {
      const item = e as Record<string, unknown>;
      return { type: String(item.type), at: num(item.at), detail: tidy(item.detail) };
    });
  const started = num(body.startedAt);
  const startedAt = new Date(started && started > now - 400 * 86400_000 && started <= now + 60_000 ? started : now);
  return {
    ok: true,
    row: {
      session, browser, tab,
      ctx: cut(body.ctx || '', 160),
      startedAt,
      turns: messages.filter((m) => m.role === 'user').length,
      data: { messages, final: tidy(body.final), events, choices: tidy(body.choices) },
    },
  };
}

export function parseExportQuery(url: URL) {
  const q = url.searchParams;
  const tab = q.get('tab') || '';
  // 달력에 있는 날만 (2026-02-31 같은 날은 버린다 — 데이터베이스가 날짜로 못 바꿔 오류가 나지 않게)
  const day = (v: string | null) => {
    if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && d.getUTCFullYear() >= 2000 ? v : '';
  };
  const limit = Math.min(EXPORT_MAX, Math.max(1, Math.floor(num(q.get('limit')) || EXPORT_DEFAULT)));
  const before = Math.floor(num(q.get('before')) || 0);
  const user = Math.floor(num(q.get('user')) || 0);
  const browser = q.get('browser') || '';
  return {
    tab: CONVO_TABS.includes(tab) ? tab : '', from: day(q.get('from')), to: day(q.get('to')), limit, before: before > 0 && before <= Number.MAX_SAFE_INTEGER ? before : 0,
    user: user > 0 && user <= Number.MAX_SAFE_INTEGER ? user : 0,   // 사람 번호로 거르기
    browser: ID_RE.test(browser) ? browser : '',                     // 로그인 계정이 없는 기록은 브라우저 번호로 거른다
  };
}

/* 요약 줄을 사람별로 묶는다. 사람 = 계정 번호, 계정이 없으면 브라우저 번호. 가장 최근에 쓴 사람이 먼저 */
export function summarize(rows: any[], made: any[]) {
  const keyOf = (userId: unknown, browser: unknown) => (userId == null ? `b:${browser}` : `u:${userId}`);
  const people = new Map<string, any>();
  for (const r of rows || []) {
    const key = keyOf(r.user_id, r.browser);
    if (!people.has(key)) people.set(key, { userId: r.user_id == null ? null : Number(r.user_id), name: String(r.user_name || ''), browser: String(r.browser || ''), convos: 0, turns: 0, last: 0, tabs: [] });
    const p = people.get(key);
    const last = r.last ? new Date(r.last).getTime() : 0;
    p.tabs.push({ tab: String(r.tab), convos: Number(r.convos) || 0, turns: Number(r.turns) || 0, last, made: {} as Record<string, number> });
    p.convos += Number(r.convos) || 0; p.turns += Number(r.turns) || 0; p.last = Math.max(p.last, last);
  }
  for (const m of made || []) {
    const p = people.get(keyOf(m.made_user, m.browser));
    const t = p && p.tabs.find((x: any) => x.tab === String(m.tab));
    if (t && m.type) t.made[String(m.type)] = (t.made[String(m.type)] || 0) + (Number(m.n) || 0);
  }
  const list = Array.from(people.values());
  list.forEach((p) => p.tabs.sort((a: any, b: any) => b.last - a.last));
  return list.sort((a, b) => b.last - a.last);
}

type Deps = {
  db: () => any;
  json: (req: Request, status: number, body: unknown, extra?: Record<string, string>) => Response;
  tokenValid: (token: string | null) => Promise<boolean>;
  userOf?: (token: string | null) => Promise<{ id: number } | null>;   // 사람별 계정의 통행증이면 그 사람 (공용 비밀번호면 null)
  env: (name: string) => string;
  sha256: (text: string) => Promise<Uint8Array>;
  sameBytes: (a: Uint8Array, b: Uint8Array) => boolean;
  clientId: (req: Request) => Promise<string>;
};

const NO_STORE = { 'Cache-Control': 'no-store' };
const SUMMARY_DEFAULT_DAYS = 30;
const noColumn = (e: unknown) => !!e && typeof e === 'object' && (e as any).code === '42703';   // 새 칸(user_id)이 아직 없다 — 마이그레이션 전
const bearerOf = (req: Request) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');

export function makeConvo(deps: Deps) {
  const { db, json } = deps;

  async function save(req: Request) {
    if (!(await deps.tokenValid(bearerOf(req)))) return json(req, 401, { error: { message: '로그인이 만료되었습니다.' } });
    const raw = await req.text();
    if (raw.length > CONVO_MAX_BODY || byteLength(raw) > CONVO_MAX_BODY) return json(req, 413, { error: { message: '기록이 너무 커요.' } });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json(req, 400, { error: { message: '기록이 JSON이 아니에요.' } }); }
    const checked = cleanLog(body);
    if (!checked.ok) return json(req, 400, { error: { message: checked.error } });
    const row = checked.row;
    const data = JSON.stringify(row.data);
    const size = byteLength(data);
    const sql = db();
    const [{ fresh, today, mine, size: daySize }] = await sql`
      select not exists (select 1 from maker.convo_logs where session_id = ${row.session}) as fresh,
             (select count(*)::int from maker.convo_logs where created_at > now() - interval '1 day') as today,
             (select count(*)::int from maker.convo_logs where browser_id = ${row.browser} and created_at > now() - interval '1 day') as mine,
             (select coalesce(sum(bytes), 0)::bigint from maker.convo_logs where updated_at > now() - interval '1 day') as size`;
    if (Number(daySize) + size > CONVO_DAILY_BYTES) return json(req, 429, { error: { message: '오늘 기록이 너무 커요.' } });
    if (fresh && (today >= CONVO_DAILY_NEW || mine >= CONVO_DAILY_NEW_PER_BROWSER)) return json(req, 429, { error: { message: '오늘 기록이 너무 많아요.' } });
    // 다른 브라우저가 남의 기록 번호로 덮어쓰지 못하게: 같은 브라우저일 때만 바꾼다
    // data 는 ::text::jsonb 로 — ::jsonb 로 바로 받으면 postgres.js 가 글자를 JSON 으로 한 번 더 감싸 「글자 한 덩어리」로 저장된다 (2026-12-09 실제 기록에서 발견)
    // 누가: 사람별 계정으로 로그인했으면 그 사람 번호. 알아내지 못해도 기록은 남긴다
    let uid: number | null = null;
    try { const user = deps.userOf ? await deps.userOf(bearerOf(req)) : null; uid = user ? Number(user.id) || null : null; } catch { uid = null; }
    try {
      // 한 번 적힌 사람은 지우지 않는다 (같은 대화를 공용 비밀번호로 이어 써도 남는다)
      await sql`
        insert into maker.convo_logs (session_id, browser_id, tab, ctx, started_at, turns, data, bytes, user_id)
        values (${row.session}, ${row.browser}, ${row.tab}, ${row.ctx}, ${row.startedAt}, ${row.turns}, ${data}::text::jsonb, ${size}, ${uid}::bigint)
        on conflict (session_id) do update
          set tab = excluded.tab, ctx = excluded.ctx, turns = excluded.turns, data = excluded.data,
              bytes = excluded.bytes, updated_at = now(), user_id = coalesce(excluded.user_id, maker.convo_logs.user_id)
          where maker.convo_logs.browser_id = excluded.browser_id`;
    } catch (e) {
      // 23503: 사람을 확인한 직후에 그 사람이 지워졌다 — 드물지만 기록을 잃지 않게 사람 없이 남긴다
      if (!noColumn(e) && !(e && typeof e === 'object' && (e as any).code === '23503')) throw e;
      // 새 칸이 아직 없으면 예전처럼 사람 없이 남긴다 — 기록을 잃지 않는다
      await sql`
        insert into maker.convo_logs (session_id, browser_id, tab, ctx, started_at, turns, data, bytes)
        values (${row.session}, ${row.browser}, ${row.tab}, ${row.ctx}, ${row.startedAt}, ${row.turns}, ${data}::text::jsonb, ${size})
        on conflict (session_id) do update
          set tab = excluded.tab, ctx = excluded.ctx, turns = excluded.turns, data = excluded.data,
              bytes = excluded.bytes, updated_at = now()
          where maker.convo_logs.browser_id = excluded.browser_id`;
    }
    return json(req, 200, { ok: true }, NO_STORE);
  }

  /* 관리자 확인 — 맞으면 null, 아니면 돌려줄 답 */
  async function admin(req: Request): Promise<Response | null> {
    const expected = deps.env('MAKER_ADMIN_PASSWORD');
    if (!expected) return json(req, 503, { error: { message: '관리자 비밀번호가 아직 없어요. Supabase 비밀 값 MAKER_ADMIN_PASSWORD 를 넣어 주세요.' } }, NO_STORE);
    if (expected.length < ADMIN_MIN_LENGTH || expected === deps.env('MAKER_PASSWORD')) {
      return json(req, 503, { error: { message: `관리자 비밀번호는 팀 비밀번호와 달라야 하고 ${ADMIN_MIN_LENGTH}자 이상이어야 해요.` } }, NO_STORE);
    }
    const given = bearerOf(req);
    const who = `admin:${await deps.clientId(req)}`;
    const want = await deps.sha256(expected);
    const { locked, ok } = await db().begin(async (t: any) => {
      await t`select pg_advisory_xact_lock(727275)`;
      // 한 곳에서 여러 번 틀리면 15분, 여러 곳에서 나눠 틀려도 모두 합쳐 많으면 1시간 잠근다
      const [{ fails, all }] = await t`
        select count(*) filter (where client = ${who} and at > now() - make_interval(mins => ${ADMIN_LOCK_MIN}))::int as fails,
               count(*)::int as all
        from maker.login_attempts
        where client like 'admin:%' and ok = false and at > now() - make_interval(mins => ${ADMIN_GLOBAL_MIN})`;
      if (fails >= ADMIN_MAX_FAIL || all >= ADMIN_GLOBAL_FAIL) return { locked: true, ok: false };
      const ok = deps.sameBytes(await deps.sha256(given), want);
      await t`insert into maker.login_attempts (client, ok) values (${who}, ${ok})`;
      return { locked: false, ok };
    });
    if (locked) return json(req, 429, { error: { message: '관리자 비밀번호를 여러 번 틀려 잠겼어요. 15분~1시간 뒤에 다시 해 주세요.' } }, { ...NO_STORE, 'Retry-After': String(ADMIN_LOCK_MIN * 60) });
    if (!ok) return json(req, 401, { error: { message: '관리자 비밀번호가 맞지 않아요.' } }, NO_STORE);
    return null;
  }

  async function exportLogs(req: Request, url: URL) {
    const denied = await admin(req);
    if (denied) return denied;
    const q = parseExportQuery(url);
    const sql = db();
    // 날짜는 한국 시간으로 자른다 (to 는 그날 끝까지)
    let rows;
    try {
      rows = await sql`
        select l.id, l.session_id, l.browser_id, l.tab, l.ctx, l.started_at, l.updated_at, l.turns, l.bytes, l.data,
               l.user_id, coalesce(nullif(u.name, ''), u.login, '') as user_name
        from maker.convo_logs l left join maker.users u on u.id = l.user_id
        where (${q.tab} = '' or l.tab = ${q.tab})
          and (${q.from} = '' or l.started_at >= (${q.from || '1970-01-01'}::date)::timestamp at time zone 'Asia/Seoul')
          and (${q.to} = '' or l.started_at < ((${q.to || '1970-01-01'}::date + 1)::timestamp at time zone 'Asia/Seoul'))
          and (${q.user}::bigint = 0 or l.user_id = ${q.user}::bigint)
          and (${q.browser} = '' or (l.user_id is null and l.browser_id = ${q.browser}))
          and (${q.before}::bigint = 0 or l.id < ${q.before}::bigint)
        order by l.id desc
        limit ${q.limit + 1}`;
    } catch (e) {
      if (noColumn(e)) return json(req, 503, { error: { message: '데이터베이스에 새 칸(user_id)이 아직 없어요. 마이그레이션을 먼저 적용해 주세요.' } }, NO_STORE);
      throw e;
    }
    // 한 번에 너무 크게 보내지 않는다 — 크기 합이 넘으면 거기서 끊고 「다음」으로 이어 받는다
    let kept = 0, total = 0;
    for (const r of rows.slice(0, q.limit)) {
      total += Number(r.bytes) || 0;
      if (kept && total > EXPORT_BYTES) break;
      kept++;
    }
    const more = rows.length > kept;
    const items = rows.slice(0, kept).map((r: any) => ({
      id: Number(r.id), session: r.session_id, browser: r.browser_id, tab: r.tab, ctx: r.ctx,
      userId: r.user_id == null ? null : Number(r.user_id), userName: String(r.user_name || ''),
      startedAt: new Date(r.started_at).getTime(), updatedAt: new Date(r.updated_at).getTime(),
      turns: r.turns, data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data,
    }));
    return json(req, 200, { items, next: more ? items[items.length - 1].id : null }, NO_STORE);
  }

  /* 누가 어느 탭에서 무엇을 했나 — 사람(계정이 없으면 브라우저) × 탭마다 대화 수 · 말 수 · 만든 것의 종류별 수 */
  async function summary(req: Request, url: URL) {
    const denied = await admin(req);
    if (denied) return denied;
    const q = parseExportQuery(url);
    // 날짜를 안 적으면 최근 30일만 — 만든 것 세기는 기록의 data 를 풀어 읽어서, 전체 기간을 매번 읽지 않는다
    if (!q.from && !q.to) q.from = new Date(Date.now() + 9 * 3600_000 - SUMMARY_DEFAULT_DAYS * 86400_000).toISOString().slice(0, 10);
    const sql = db();
    let rows, made;
    try {
      rows = await sql`
        select l.user_id, coalesce(nullif(u.name, ''), u.login, '') as user_name,
               case when l.user_id is null then l.browser_id else '' end as browser, l.tab,
               count(*)::int as convos, coalesce(sum(l.turns), 0)::int as turns, max(l.updated_at) as last
        from maker.convo_logs l left join maker.users u on u.id = l.user_id
        where (${q.from} = '' or l.started_at >= (${q.from || '1970-01-01'}::date)::timestamp at time zone 'Asia/Seoul')
          and (${q.to} = '' or l.started_at < ((${q.to || '1970-01-01'}::date + 1)::timestamp at time zone 'Asia/Seoul'))
        group by 1, 2, 3, 4`;
      made = await sql`
        select l.user_id as made_user, case when l.user_id is null then l.browser_id else '' end as browser, l.tab,
               e->>'type' as type, count(*)::int as n
        from maker.convo_logs l
        cross join lateral jsonb_array_elements(case when jsonb_typeof(l.data->'events') = 'array' then l.data->'events' else '[]'::jsonb end) e
        where (${q.from} = '' or l.started_at >= (${q.from || '1970-01-01'}::date)::timestamp at time zone 'Asia/Seoul')
          and (${q.to} = '' or l.started_at < ((${q.to || '1970-01-01'}::date + 1)::timestamp at time zone 'Asia/Seoul'))
        group by 1, 2, 3, 4`;
    } catch (e) {
      if (noColumn(e)) return json(req, 503, { error: { message: '데이터베이스에 새 칸(user_id)이 아직 없어요. 마이그레이션을 먼저 적용해 주세요.' } }, NO_STORE);
      throw e;
    }
    return json(req, 200, { people: summarize(rows, made), from: q.from, to: q.to }, NO_STORE);
  }

  return {
    admin,   // 마스터의 첫 로그인(users.ts)도 같은 확인 · 같은 잠금을 쓴다
    async route(req: Request, rest: string, url: URL): Promise<Response> {
      if (rest === 'log' && req.method === 'POST') return save(req);
      if (rest === 'export' && req.method === 'GET') return exportLogs(req, url);
      if (rest === 'summary' && req.method === 'GET') return summary(req, url);
      return json(req, 404, { error: { message: '허용되지 않은 기록 경로입니다.' } });
    },
  };
}
