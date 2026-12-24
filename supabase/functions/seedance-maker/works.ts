// 내 작업 기록 — 글 · 그림 · 음악 · 영상 탭의 작업을 사람마다 저장한다 (2026-12-24 사용자 결정)
//
//   모두 Authorization: Bearer <사람의 통행증>. 공용 비밀번호로는 누구의 작업인지 몰라 403 (code: own_login)
//   GET  /works/list?after=<next>   → { items: [{ key, tab, title, rev, at }], next }   최근에 고친 것부터 50개씩
//   GET  /works/item?key=           → { key, tab, title, rev, at, body }
//   POST /works/save   { key, tab, title, base, body, photos[] } → { ok, rev, missing[] }
//        base = 내가 마지막으로 본 판 (처음이면 0). 그사이 다른 기기에서 고쳤으면 409 { rev, removed } — 덮어쓰지 않는다
//        missing = 아직 서버에 없는 사진 번호 → 메이커가 이어서 올린다
//   POST /works/photo?hash=<sha256>  (본문 = data:image/... 글) → { ok }
//   GET  /works/photo?hash=         → 그 글
//   POST /works/remove { key, undo? } → { ok }   목록에서 숨긴다 (undo: 되돌린다)
//
// 지키는 것
//   · 사람 번호는 통행증에서만 읽는다. 모든 물음에 그 번호를 붙인다 — 남의 작업 번호를 알아도 열리지 않는다
//   · 내용은 그 사람의 글 그대로 (고치거나 지우지 않는다)
//   · 누구나 가입할 수 있으므로 쌓이는 양에 넉넉한 울타리만 둔다. 넘으면 저장만 멈추고 메이커는 그대로 돈다 (브라우저에는 남는다)
// 이 파일은 Deno 와 Node(시험) 둘 다에서 돈다

export const WORK_TABS = ['chat', 'mv', 'board', 'music', 'upgrade'];
export const WORK_MAX_BODY = 12 * 1024 * 1024;
export const PHOTO_MAX = 20 * 1024 * 1024;
export const PERSON_BYTES = 2 * 1024 * 1024 * 1024;       // 한 사람이 쌓아 둘 수 있는 양
export const PERSON_DAILY_BYTES = 500 * 1024 * 1024;      // 한 사람이 하루에 새로 올리는 사진
export const PERSON_DAILY_NEW = 500;                      // 한 사람이 하루에 새로 만드는 작업
const PAGE = 50;
const PHOTOS_MAX = 2000;
const KEY_RE = /^[A-Za-z0-9_-]{6,80}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const AFTER_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00)~(\d{1,18})$/;
const PHOTO_RE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i;
const NO_STORE = { 'Cache-Control': 'no-store' };
const utf8 = new TextEncoder();
const size = (text: string) => utf8.encode(text).length;
const bearerOf = (req: Request) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
// deno-lint-ignore no-control-regex
const titleOf = (value: unknown) => Array.from(String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()).filter((c) => !/^[\uD800-\uDFFF]$/.test(c)).slice(0, 120).join('');

type Deps = {
  db: () => any;
  json: (req: Request, status: number, body: unknown, extra?: Record<string, string>) => Response;
  text: (req: Request, body: string) => Response;
  passOf: (token: string | null) => Promise<{ user: { id: number } | null } | null>;
  sha256: (text: string) => Promise<Uint8Array>;
};

export function makeWorks(deps: Deps) {
  const { db } = deps;
  const answer = (req: Request, status: number, body: unknown) => deps.json(req, status, body, NO_STORE);
  const no = (req: Request, status: number, message: string, more: Record<string, unknown> = {}) => answer(req, status, { error: { message }, ...more });

  /* 본문을 글로. 너무 크면 null */
  async function read(req: Request, max: number): Promise<string | null> {
    if (Number(req.headers.get('content-length') || 0) > max) return null;
    const raw = await req.text();
    return raw.length > max || size(raw) > max ? null : raw;
  }
  async function readJson(req: Request, max: number): Promise<Record<string, unknown> | null | undefined> {
    const raw = await read(req, max);
    if (raw === null) return null;
    try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined; } catch { return undefined; }
  }

  async function list(req: Request, url: URL, me: number) {
    const m = AFTER_RE.exec(url.searchParams.get('after') || '');
    // ::text::timestamptz — 바로 ::timestamptz 로 보내면 드라이버가 Date 로 바꾸다 'infinity' 에서 멈추고, 아래 자리의 마이크로초도 잃는다
    const at = m ? m[1] : 'infinity', id = m ? m[2] : '0';
    const rows = await db()`
      select id, key, tab, title, rev, updated_at, (updated_at at time zone 'UTC')::text || '+00' as mark
      from maker.works
      where user_id = ${me}::bigint and removed_at is null and (updated_at, id) < (${at}::text::timestamptz, ${id}::bigint)
      order by updated_at desc, id desc limit ${PAGE + 1}`;
    const items = rows.slice(0, PAGE);
    const last = items[items.length - 1];
    return answer(req, 200, {
      items: items.map((r: any) => ({ key: r.key, tab: r.tab, title: r.title, rev: Number(r.rev), at: new Date(r.updated_at).getTime() })),
      next: rows.length > PAGE && last ? `${last.mark}~${last.id}` : null,
    });
  }

  async function item(req: Request, url: URL, me: number) {
    const key = url.searchParams.get('key') || '';
    if (!KEY_RE.test(key)) return no(req, 400, '작업 번호가 맞지 않아요.');
    const [row] = await db()`select key, tab, title, rev, updated_at, body from maker.works where user_id = ${me}::bigint and key = ${key} and removed_at is null`;
    if (!row) return no(req, 404, '이 작업을 찾지 못했어요.');
    return answer(req, 200, { key: row.key, tab: row.tab, title: row.title, rev: Number(row.rev), at: new Date(row.updated_at).getTime(), body: row.body });
  }

  async function save(req: Request, me: number) {
    const b = await readJson(req, WORK_MAX_BODY);
    if (b === null) return no(req, 413, '작업이 너무 커서 이 컴퓨터에만 남겨요.', { code: 'too_big' });
    if (!b) return no(req, 400, '작업 형식이 아니에요.');
    const key = String(b.key || ''), tab = String(b.tab || ''), body = b.body, title = titleOf(b.title);
    const base = Number.isSafeInteger(b.base) && Number(b.base) > 0 && Number(b.base) < 2 ** 31 ? Number(b.base) : 0;
    if (!KEY_RE.test(key) || !WORK_TABS.includes(tab) || typeof body !== 'string') return no(req, 400, '작업 형식이 아니에요.');
    try { JSON.parse(body); } catch { return no(req, 400, '작업 내용이 JSON이 아니에요.'); }
    const photos = [...new Set((Array.isArray(b.photos) ? b.photos : []).map(String).filter((h) => HASH_RE.test(h)))].slice(0, PHOTOS_MAX);
    const bytes = size(body), sql = db();
    const [use] = await sql`
      select coalesce(sum(bytes) filter (where key <> ${key}), 0)::bigint
               + (select coalesce(sum(bytes), 0)::bigint from maker.work_photos where user_id = ${me}::bigint) as total,
             (count(*) filter (where created_at > now() - interval '1 day' and key <> ${key}))::int as fresh
      from maker.works where user_id = ${me}::bigint`;
    if (Number(use.total) + bytes > PERSON_BYTES || Number(use.fresh) >= PERSON_DAILY_NEW) return no(req, 429, '저장할 자리가 꽉 찼어요. 이 컴퓨터에는 그대로 남아 있어요.', { code: 'full' });
    let [row] = await sql`
      insert into maker.works (user_id, key, tab, title, body, bytes)
      values (${me}::bigint, ${key}, ${tab}, ${title}, ${body}, ${bytes})
      on conflict (user_id, key) do update
        set title = excluded.title, body = excluded.body, bytes = excluded.bytes, rev = maker.works.rev + 1, updated_at = now()
        where maker.works.rev = ${base} and maker.works.removed_at is null and maker.works.tab = excluded.tab
      returning rev`;
    if (!row) {
      const [now] = await sql`select rev, removed_at, body = ${body} as same from maker.works where user_id = ${me}::bigint and key = ${key}`;
      // 저장은 됐는데 답을 못 받아 다시 보낸 것 — 내용이 같으면 그 판으로 본다
      if (now && now.same && !now.removed_at) row = now;
      else return no(req, 409, '다른 곳에서 먼저 고친 작업이에요.', { code: 'changed', rev: now ? Number(now.rev) : 0, removed: !!(now && now.removed_at) });
    }
    let missing: string[] = [];
    if (photos.length) {
      const have = new Set((await sql`
        select hash from maker.work_photos
        where user_id = ${me}::bigint and hash in (select jsonb_array_elements_text(${JSON.stringify(photos)}::text::jsonb))`).map((r: any) => r.hash));
      missing = photos.filter((h) => !have.has(h));
    }
    return answer(req, 200, { ok: true, rev: Number(row.rev), missing });
  }

  async function putPhoto(req: Request, url: URL, me: number) {
    const hash = url.searchParams.get('hash') || '';
    if (!HASH_RE.test(hash)) return no(req, 400, '사진 번호가 맞지 않아요.');
    const body = await read(req, PHOTO_MAX);
    if (body === null) return no(req, 413, '사진이 너무 커요.', { code: 'too_big' });
    if (!PHOTO_RE.test(body)) return no(req, 400, '사진이 아니에요.');
    const real = Array.from(await deps.sha256(body), (b) => b.toString(16).padStart(2, '0')).join('');
    if (real !== hash) return no(req, 400, '사진 번호가 내용과 달라요.');
    const bytes = body.length, sql = db();
    const [use] = await sql`
      select coalesce(sum(bytes), 0)::bigint + (select coalesce(sum(bytes), 0)::bigint from maker.works where user_id = ${me}::bigint) as total,
             coalesce(sum(bytes) filter (where at > now() - interval '1 day'), 0)::bigint as today
      from maker.work_photos where user_id = ${me}::bigint`;
    if (Number(use.total) + bytes > PERSON_BYTES || Number(use.today) + bytes > PERSON_DAILY_BYTES) return no(req, 429, '사진을 저장할 자리가 꽉 찼어요. 이 컴퓨터에는 그대로 남아 있어요.', { code: 'full' });
    await sql`insert into maker.work_photos (user_id, hash, body, bytes) values (${me}::bigint, ${hash}, ${body}, ${bytes}) on conflict (user_id, hash) do nothing`;
    return answer(req, 200, { ok: true });
  }

  async function getPhoto(req: Request, url: URL, me: number) {
    const hash = url.searchParams.get('hash') || '';
    const [row] = HASH_RE.test(hash) ? await db()`select body from maker.work_photos where user_id = ${me}::bigint and hash = ${hash}` : [];
    return row ? deps.text(req, row.body) : no(req, 404, '사진을 찾지 못했어요.');
  }

  async function remove(req: Request, me: number) {
    const b = await readJson(req, 4096);
    const key = String((b && b.key) || '');
    if (!KEY_RE.test(key)) return no(req, 400, '작업 번호가 맞지 않아요.');
    // 판을 올린다 — 다른 기기에 열려 있던 같은 작업이 모르고 되살리지 않게
    const rows = b!.undo === true
      ? await db()`update maker.works set removed_at = null, rev = rev + 1 where user_id = ${me}::bigint and key = ${key} and removed_at is not null returning rev`
      : await db()`update maker.works set removed_at = now(), rev = rev + 1 where user_id = ${me}::bigint and key = ${key} and removed_at is null returning rev`;
    return answer(req, 200, { ok: true, rev: rows.length ? Number(rows[0].rev) : 0 });
  }

  return {
    async route(req: Request, rest: string, url: URL): Promise<Response> {
      const pass = await deps.passOf(bearerOf(req));
      if (!pass) return no(req, 401, '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.');
      const me = Number(pass.user?.id) || 0;
      if (!me) return no(req, 403, '내 이름으로 로그인해야 작업이 저장돼요.', { code: 'own_login' });
      try {
        if (req.method === 'GET') {
          if (rest === 'list') return await list(req, url, me);
          if (rest === 'item') return await item(req, url, me);
          if (rest === 'photo') return await getPhoto(req, url, me);
        } else if (req.method === 'POST') {
          if (rest === 'save') return await save(req, me);
          if (rest === 'photo') return await putPhoto(req, url, me);
          if (rest === 'remove') return await remove(req, me);
        }
      } catch (e) {
        if (e && typeof e === 'object' && (e as any).code === '42P01') return no(req, 503, '작업 기록을 저장할 준비가 아직 안 됐어요 (데이터베이스 표가 없어요).', { code: 'not_ready' });
        throw e;
      }
      return no(req, 404, '허용되지 않은 작업 경로입니다.');
    },
  };
}
