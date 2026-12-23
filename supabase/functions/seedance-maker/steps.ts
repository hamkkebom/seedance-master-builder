// 내부 과정 기록 — 결과가 이상할 때 어느 단계에서 틀어졌는지 나중에 볼 수 있게 한다 (2026-12-23 사용자 결정)
//
//   DeepSeek 는 이 서버가 부르므로 여기서 바로 적는다: 보낸 글 전체 · 생각 · 답 · 걸린 시간 · 쓴 토큰 · 오류
//     메이커는 주소 뒤에 ?log=<대화>~<브라우저>~<탭>~<단계>~<메이커 판> 만 붙인다 (본문 · 머리글은 그대로 — 예전 서버도 그냥 넘긴다)
//   POST /convo/steps   (통행증)  { browser, steps: [{ session, tab, kind, step, version, at, ms, ok, dedupe?, data }] } → { ok: true }
//                       서버가 모르는 것: 만들기 요청과 실패 · 최종 결과 · 코드 점검 · 화면에 뜬 오류 · Gemini 가 읽은 것
//   GET  /convo/steps   (관리자)  ?session=&browser=&after=<next> → { items, texts, next }   대화 하나의 과정을 차례로
//                                 ?loose=1&from=&to=&after=<next> → 저장된 대화에 딸리지 않은 과정을 새것부터 (날짜를 안 적으면 최근 30일)
//                                 한 번에 200개 · 20MB 안쪽까지
//
// 지키는 것
//   · 기록이 실패해도(표가 없어도) 메이커의 답은 그대로 나간다. 답을 기다리게 하지 않는다
//   · 사진 · 파일 데이터는 남기지 않는다. 비밀처럼 보이는 글자는 convo.ts 와 같은 규칙으로 지운다
//   · 긴 글은 한 번만 저장한다 (지시문과 앞선 대화는 부를 때마다 되풀이된다)
//   · 하루 상한을 둔다: 모두 300MB · 5만 줄, 한 사람(또는 한 브라우저) 5천 줄 — 넘으면 기록만 멈추고 메이커는 그대로 돈다
// 이 파일은 Deno 와 Node(시험) 둘 다에서 돈다
import { redact, parseExportQuery } from './convo.ts';

export const STEPS_MAX_BODY = 1024 * 1024;
export const STEPS_DAILY_BYTES = 300 * 1024 * 1024;
export const STEPS_DAILY_ROWS = 50_000;
export const STEPS_DAILY_PER_PERSON = 5000;   // 계정 또는 브라우저 — 브라우저 번호는 보내는 쪽이 정하므로 계정으로도 센다
const ROW_COST = 400;   // 내용이 거의 없는 줄도 이만큼은 차지한다 (줄 머리 · 색인)
const KINDS = ['ai', 'make', 'check', 'result', 'error'];
const MAX_STEPS = 60;
const MAX_TEXT = 200_000;
const MAX_REQUEST = 2_000_000;   // AI 에 보낸 글에서 남기는 글자 수의 합
const MAX_ALL = 3_000_000;       // 한 번에 적는 글자 수의 합 (보낸 글 + 답)
const SHARE_FROM = 400;   // 이보다 긴 글은 run_texts 에 한 번만
const PAGE = 200;
const READ_BYTES = 20 * 1024 * 1024;
const LOOSE_DAYS = 30;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const TAB_RE = /^[a-z]{2,12}$/;
const STEP_RE = /^[a-z][a-z0-9_.-]{1,59}$/;
const VERSION_RE = /^[0-9TZ:-]{8,24}$/;
const SECRET_KEY_RE = /^(?:pass(?:word|wd)?|pw|.*password.*|(?:access|refresh|auth|api|id)?_?token|.*secret.*|.*api.?key.*|.*credential.*|authorization|cookie)$/i;
const NO_STORE = { 'Cache-Control': 'no-store' };
const utf8 = new TextEncoder();
const size = (text: string) => utf8.encode(text).length;

export type Trace = { session: string; browser: string; tab: string; step: string; version: string };
type Row = Trace & { kind: string; at: number; ms: number | null; ok: boolean; dedupe: string; data: unknown };

/* 주소의 ?log= 를 읽는다. 모양이 틀리면 null — 기록만 하지 않고 요청은 그대로 간다 */
export function traceOf(url: URL): Trace | null {
  const [session = '', browser = '', tab = '', step = '', version = ''] = (url.searchParams.get('log') || '').split('~');
  if (!ID_RE.test(browser) || (session && !ID_RE.test(session)) || !TAB_RE.test(tab) || !STEP_RE.test(step)) return null;
  return { session, browser, tab, step, version: VERSION_RE.test(version) ? version : '' };
}

/* Postgres 의 jsonb 가 받지 않는 글자(NUL · 짝 없는 서러게이트)를 빼고 비밀을 지운다 */
const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…(${text.length - max}자 줄임)` : text);
function plain(text: string, max = MAX_TEXT): string {
  if (/^data:[\w.+-]+\/[\w.+-]+[;,]/.test(text)) return '[파일 데이터 뺌]';
  const s = shorten(text, max);
  // deno-lint-ignore no-control-regex
  return redact(s.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD'));
}
type Bag = { texts: Map<string, number>; left: number };   // 한 번만 저장할 긴 글들 · 더 남길 수 있는 글자 수
function clean(value: unknown, bag: Bag, depth = 0): unknown {
  bag.left -= 4;
  if (value == null) return null;
  if (typeof value === 'string') {
    const s = plain(value, Math.max(0, Math.min(MAX_TEXT, bag.left)));
    bag.left -= s.length;
    if (s.length < SHARE_FROM) return s;
    if (!bag.texts.has(s)) bag.texts.set(s, bag.texts.size);
    return { $text: bag.texts.get(s) };
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'object' || depth >= 8 || bag.left <= 0) return null;
  if (Array.isArray(value)) return value.slice(0, 1000).map((item) => clean(item, bag, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value as Record<string, unknown>).slice(0, 120)) {
    const key = name.slice(0, 60), k = plain(key);
    if (k === '$text') continue;   // 글 번호 자리는 이 파일만 쓴다
    bag.left -= k.length;
    // 이름에 token 이 든 글은 뺀다. 숫자는 남긴다 — 쓴 토큰 수(prompt_tokens …)다
    out[k] = SECRET_KEY_RE.test(key) || (typeof item === 'string' && /token/i.test(key)) ? '[뺌]' : clean(item, bag, depth + 1);
  }
  return out;
}
const point = (value: unknown, hashes: string[]): unknown => {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => point(item, hashes));
  const o = value as Record<string, unknown>;
  if (typeof o.$text === 'number') return { $text: hashes[o.$text] };
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, point(v, hashes)]));
};

/* DeepSeek 에 보내는 본문에서 남길 것 — 사진은 몇 장인지만. 너무 길면 맨 앞 글(지시문)과 최근 글부터 남긴다 */
export function keepRequest(body: Record<string, unknown>) {
  const { messages, ...settings } = body;
  const all = Array.isArray(messages) ? messages : [];
  const list = (all.length > 1000 ? [all[0], ...all.slice(-999)] : all).map((m) => {
    const item = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
    if (!Array.isArray(item.content)) return { role: String(item.role || ''), text: String(item.content ?? '') };
    const parts = item.content as Record<string, unknown>[];
    return {
      role: String(item.role || ''),
      text: parts.filter((p) => p && typeof p.text === 'string').map((p) => p.text).join('\n'),
      photos: parts.filter((p) => p && typeof p.text !== 'string').length,
    };
  });
  let left = MAX_REQUEST;
  for (const m of [...list.slice(0, 1), ...list.slice(1).reverse()]) {
    const max = Math.min(MAX_TEXT - 50, left);   // 50: 「…자 줄임」 이 붙은 글이 적을 때 또 잘리지 않게
    left -= Math.min(m.text.length, max);
    m.text = shorten(m.text, max);
  }
  return { messages: list, settings };
}
/* 답에서 남길 것 — 생각 글도 남긴다 (왜 그렇게 썼는지 보려고) */
export function keepAnswer(status: number, raw: string) {
  let j: any = null;
  try { j = JSON.parse(raw); } catch { /* 글이 아닌 답 */ }
  const choice = j && Array.isArray(j.choices) ? j.choices[0] : null;
  const message = choice && choice.message;
  if (!message) return { ok: false, data: { status, error: String((j && j.error && j.error.message) || raw || '').slice(0, 2000) } };
  const tools = Array.isArray(message.tool_calls) ? message.tool_calls.map((t: any) => String(t?.function?.arguments ?? '')) : [];
  return {
    ok: status >= 200 && status < 300 && choice.finish_reason !== 'length',
    data: { status, finish: choice.finish_reason ?? '', thinking: message.reasoning_content ?? '', answer: message.content ?? '', ...(tools.length ? { tools } : {}), usage: j.usage ?? null },
  };
}

/* 저장된 내용이 가리키는 긴 글들의 번호 */
function textsIn(value: any): string[] {
  if (!value || typeof value !== 'object') return [];
  return typeof value.$text === 'string' ? [value.$text] : Object.values(value).flatMap(textsIn);
}
/* 앞에서부터 몇 줄까지 한 번에 보낼 수 있나 — 큰 줄이라도 적어도 하나는 */
function fit(rows: any[], weigh: (row: any) => number): number {
  let n = 0, total = 0;
  for (const row of rows) { total += weigh(row); if (n && total > READ_BYTES) break; n++; }
  return n;
}

type Deps = {
  db: () => any;
  json: (req: Request, status: number, body: unknown, extra?: Record<string, string>) => Response;
  tokenValid: (token: string | null) => Promise<boolean>;
  userOf: (token: string | null) => Promise<{ id: number } | null>;
  admin: (req: Request) => Promise<Response | null>;
  sha256: (text: string) => Promise<Uint8Array>;
  later: (work: Promise<unknown>) => void;   // 답을 보낸 뒤에도 끝까지 하게 맡긴다
};
const bearerOf = (req: Request) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');

export function makeSteps(deps: Deps) {
  const { json } = deps;

  /* 적었으면 true, 하루 상한에 걸렸으면 false */
  async function store(rows: Row[], token: string | null): Promise<boolean> {
    const bag: Bag = { texts: new Map(), left: MAX_ALL };
    const cleaned = rows.map((r) => ({ ...r, data: clean(r.data, bag) }));
    const texts = [...bag.texts.keys()];
    const hashes = await Promise.all(texts.map(async (t) => Array.from(await deps.sha256(t), (b) => b.toString(16).padStart(2, '0')).join('')));
    let uid: number | null = null;
    try { uid = Number((await deps.userOf(token))?.id) || null; } catch { /* 누구인지 몰라도 남긴다 */ }
    const list = cleaned.map((r) => {
      const data = point(r.data, hashes);
      return { ...r, data, bytes: size(JSON.stringify(data)), dedupe: r.dedupe || null, at: new Date(r.at).toISOString() };
    });
    // 번호 차례로 넣는다 — 같은 지시문들을 두 곳에서 한꺼번에 적을 때 서로 기다리다 막히지 않게
    const shared = texts.map((body, i) => ({ hash: hashes[i], body, bytes: size(body) })).sort((a, b) => (a.hash < b.hash ? -1 : 1));
    const adding = [...list, ...shared].reduce((sum, item) => sum + item.bytes, 0);
    const write = (who: number | null): Promise<boolean> => deps.db().begin(async (t: any) => {
      // 이 함수의 연결은 하나뿐이다 — 기록이 오래 붙들면 로그인 확인까지 밀리므로 짧게 끊는다
      await t`select set_config('statement_timeout', '3s', true), set_config('idle_in_transaction_session_timeout', '5s', true)`;
      const [day] = await t`
        select coalesce(sum(bytes + ${ROW_COST}::int), 0)::bigint
                 + (select coalesce(sum(bytes), 0)::bigint from maker.run_texts where at > now() - interval '1 day') as total,
               count(*)::int as count,
               (count(*) filter (where browser_id = ${rows[0].browser} or user_id = ${who}::bigint))::int as mine
        from maker.run_steps where created_at > now() - interval '1 day'`;
      const total = Number(day.total) + adding, count = Number(day.count) + rows.length, mine = Number(day.mine) + rows.length;
      if (total > STEPS_DAILY_BYTES || count > STEPS_DAILY_ROWS || mine > STEPS_DAILY_PER_PERSON) {
        console.error('[seedance-maker] steps over daily limit', { total, count, mine });
        return false;
      }
      // ::text::jsonb — ::jsonb 로 바로 받으면 postgres.js 가 한 번 더 감싼다 (convo.ts 의 같은 자리 참고)
      if (shared.length) {
        await t`
          insert into maker.run_texts (hash, body, bytes)
          select t->>'hash', t->>'body', (t->>'bytes')::int from jsonb_array_elements(${JSON.stringify(shared)}::text::jsonb) t
          on conflict (hash) do nothing`;
      }
      await t`
        insert into maker.run_steps (at, browser_id, session_id, user_id, tab, kind, step, version, ms, ok, dedupe, bytes, data)
        select (s->>'at')::timestamptz, s->>'browser', s->>'session', ${who}::bigint, s->>'tab', s->>'kind', s->>'step', s->>'version',
               (s->>'ms')::int, (s->>'ok')::boolean, s->>'dedupe', (s->>'bytes')::int, s->'data'
        from jsonb_array_elements(${JSON.stringify(list)}::text::jsonb) with ordinality x(s, n) order by n
        on conflict (dedupe) do nothing`;
      return true;
    });
    try { return await write(uid); } catch (e) {
      // 23503: 사람을 확인한 직후에 그 사람이 지워졌다 — 기록을 잃지 않게 사람 없이 남긴다 (convo.ts 와 같다)
      if (uid && e && typeof e === 'object' && (e as any).code === '23503') return await write(null);
      throw e;
    }
  }

  /* DeepSeek 부르기 하나를 지켜본다. 돌려주는 답은 손대지 않는다 */
  function watch(trace: Trace, request: unknown, token: string | null, call: Promise<Response>): Promise<Response> {
    const at = Date.now();
    const write = (ok: boolean, data: Record<string, unknown>) => store([{ ...trace, kind: 'ai', at, ms: Date.now() - at, ok, dedupe: '', data: { ...data, request } }], token)
      .catch((e) => { console.error('[seedance-maker] step not saved', e && (e.code || e.name)); });
    return call.then((res) => {
      try {
        const copy = res.clone();
        deps.later(copy.text().then(
          (raw) => { const kept = keepAnswer(copy.status, raw); return write(kept.ok && copy.ok, kept.data); },
          () => write(false, { status: 0, error: '답을 받다가 끊겼다 (기다리기를 그만뒀거나 연결이 끊김)' }),
        ));
      } catch { /* 기록은 덤 */ }
      return res;
    }, (error) => {
      deps.later(write(false, { status: 0, error: `답을 받지 못했다 (${(error && error.name) || 'error'})` }));
      throw error;
    });
  }

  function checkBody(body: unknown, now = Date.now()): Row[] | null {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const browser = String(b.browser || '');
    if (!ID_RE.test(browser) || !Array.isArray(b.steps)) return null;
    return b.steps.slice(0, MAX_STEPS).filter((s) => s && typeof s === 'object').map((raw) => {
      const s = raw as Record<string, unknown>;
      const at = Number(s.at), ms = Number(s.ms);
      return {
        browser, session: String(s.session || ''), tab: String(s.tab || ''), kind: String(s.kind || ''), step: String(s.step || ''),
        version: VERSION_RE.test(String(s.version || '')) ? String(s.version) : '',
        at: at > now - 7 * 86400_000 && at <= now + 60_000 ? at : now,
        ms: s.ms != null && ms >= 0 && ms < 86400_000 ? Math.round(ms) : null,
        ok: s.ok !== false,
        dedupe: s.dedupe ? `${browser}:${String(s.dedupe).slice(0, 160)}` : '',   // 브라우저를 붙여 남의 결과를 미리 막지 못하게
        data: s.data ?? null,
      };
    }).filter((s) => (!s.session || ID_RE.test(s.session)) && TAB_RE.test(s.tab) && KINDS.includes(s.kind) && STEP_RE.test(s.step));
  }

  async function receive(req: Request) {
    const token = bearerOf(req);
    if (!(await deps.tokenValid(token))) return json(req, 401, { error: { message: '로그인이 만료되었습니다.' } });
    if (Number(req.headers.get('content-length') || 0) > STEPS_MAX_BODY) return json(req, 413, { error: { message: '기록이 너무 커요.' } });
    const raw = await req.text();
    if (size(raw) > STEPS_MAX_BODY) return json(req, 413, { error: { message: '기록이 너무 커요.' } });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json(req, 400, { error: { message: '기록이 JSON이 아니에요.' } }); }
    const rows = checkBody(body);
    if (!rows || !rows.length) return json(req, 400, { error: { message: '기록 형식이 아니에요.' } });
    if (!(await store(rows, token))) return json(req, 429, { error: { message: '오늘 기록이 너무 많아요.' } });
    return json(req, 200, { ok: true }, NO_STORE);
  }

  async function read(req: Request, url: URL) {
    const denied = await deps.admin(req);
    if (denied) return denied;
    const q = url.searchParams;
    const session = q.get('session') || '', browser = q.get('browser') || '', loose = q.get('loose') === '1';
    if (!loose && (!ID_RE.test(session) || !ID_RE.test(browser))) return json(req, 400, { error: { message: '대화 번호가 맞지 않아요.' } }, NO_STORE);
    const after = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(Number(q.get('after')) || 0)));
    const range = parseExportQuery(url);
    const recent = new Date(Date.now() + 9 * 3600_000 - LOOSE_DAYS * 86400_000).toISOString().slice(0, 10);   // 한국 날짜
    const from = range.from || (range.to ? '2000-01-01' : recent), to = range.to || '2999-12-31';
    const sql = deps.db();
    let rows: any[], texts: any[] = [], more = false;
    try {
      // 먼저 번호와 크기만 보고 한 번에 보낼 만큼 끊는다 — 큰 줄이 많아도 함수의 메모리를 넘지 않게
      const heads = loose
        ? await sql`
          select s.id, s.bytes from maker.run_steps s
          where (${after}::bigint = 0 or s.id < ${after}::bigint)
            and s.created_at >= (${from}::date)::timestamp at time zone 'Asia/Seoul'
            and s.created_at < ((${to}::date + 1)::timestamp at time zone 'Asia/Seoul')
            and (s.session_id = '' or not exists (select 1 from maker.convo_logs c where c.session_id = s.session_id and c.browser_id = s.browser_id))
          order by s.id desc limit ${PAGE + 1}`
        // 브라우저도 같이 맞춘다 — 남의 대화 번호를 적어 보낸 줄이 그 대화에 섞이지 않게
        : await sql`
          select s.id, s.bytes from maker.run_steps s
          where s.session_id = ${session} and s.browser_id = ${browser} and s.id > ${after}::bigint
          order by s.id limit ${PAGE + 1}`;
      const ids = heads.slice(0, fit(heads.slice(0, PAGE), (h) => Number(h.bytes) || 0)).map((h: any) => Number(h.id));
      const found = new Map<number, any>((ids.length ? await sql`
        select s.id, s.at, s.browser_id, s.session_id, s.tab, s.kind, s.step, s.version, s.ms, s.ok, s.bytes, s.data,
               s.user_id, coalesce(nullif(u.name, ''), u.login, '') as user_name
        from maker.run_steps s left join maker.users u on u.id = s.user_id
        where s.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::text::jsonb)::bigint)` : []).map((r: any) => [Number(r.id), r]));
      rows = ids.map((id: number) => found.get(id)).filter(Boolean);
      // 그 줄들이 가리키는 긴 글까지 더해 한 번 더 끊는다
      const all = [...new Set(rows.flatMap((r) => textsIn(r.data)))];
      if (all.length) {
        const sizes = new Map<string, number>((await sql`
          select hash, bytes from maker.run_texts where hash in (select jsonb_array_elements_text(${JSON.stringify(all)}::text::jsonb))`).map((t: any) => [t.hash, Number(t.bytes) || 0]));
        const seen = new Set<string>();
        rows = rows.slice(0, fit(rows, (r) => textsIn(r.data).reduce((sum, h) => { const add = seen.has(h) ? 0 : sizes.get(h) || 0; seen.add(h); return sum + add; }, Number(r.bytes) || 0)));
        const need = [...new Set(rows.flatMap((r) => textsIn(r.data)))];
        if (need.length) texts = await sql`select hash, body from maker.run_texts where hash in (select jsonb_array_elements_text(${JSON.stringify(need)}::text::jsonb))`;
      }
      more = heads.length > rows.length;
    } catch (e) {
      if (e && typeof e === 'object' && (e as any).code === '42P01') return json(req, 503, { error: { message: '데이터베이스에 과정 기록 표가 아직 없어요. 마이그레이션을 먼저 적용해 주세요.' } }, NO_STORE);
      throw e;
    }
    const items = rows.map((r: any) => ({
      id: Number(r.id), at: new Date(r.at).getTime(), browser: r.browser_id, session: r.session_id, tab: r.tab, kind: r.kind, step: r.step,
      version: r.version, ms: r.ms, ok: r.ok, data: r.data, userId: r.user_id == null ? null : Number(r.user_id), userName: String(r.user_name || ''),
    }));
    return json(req, 200, { items, texts: Object.fromEntries(texts.map((t) => [t.hash, t.body])), next: more && items.length ? items[items.length - 1].id : null }, NO_STORE);
  }

  return {
    watch,
    async route(req: Request, url: URL): Promise<Response> {
      if (req.method === 'POST') return receive(req);
      if (req.method === 'GET') return read(req, url);
      return json(req, 404, { error: { message: '허용되지 않은 기록 경로입니다.' } });
    },
  };
}
