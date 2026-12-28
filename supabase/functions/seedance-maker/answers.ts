// 오래 걸리는 AI 답의 번호표 (2026-12-28)
//   Supabase 는 요청 하나를 150초에 끊는다. 빈칸을 흘려보내도(slow.ts) 끊겼다 — 12월 24~28일 기록에서 150초를 넘긴 답은 하나도 가지 못했다.
//   → 100초가 지나도 답이 안 끝나면 번호표를 주고, 함수는 뒤에서 답을 끝까지 받아 maker.ai_answers 에 둔다. 메이커가 번호표로 찾아간다.
//     POST …/chat/completions?ticket=1      → 202 { ticket } (제때 끝나면 예전처럼 답 그대로)
//     GET  /answers/<ticket>                → 202 { wait: true } · 200 { done: true, status, body } · 404 (없거나 남의 것)
//     POST /answers/<ticket>/stop           → 메이커가 그만 기다린다 — AI 요청도 끊는다
//   표가 없거나 데이터베이스가 안 되면 번호표 없이 예전 방식으로 넘긴다
// 이 파일은 Deno 와 Node(시험) 둘 다에서 돈다
export const TICKET_RE = /^[0-9a-f]{32}$/;
export type Times = { beatMs: number; lostMs: number; lookMs: number; waitMs: number };
const TIMES: Times = { beatMs: 15_000, lostMs: 60_000, lookMs: 2_000, waitMs: 25_000 };
const NO_STORE = { 'Cache-Control': 'no-store' };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const failure = (status: number, message: string) => ({ status, body: JSON.stringify({ error: { message, status } }) });

type Deps = {
  db: () => any;
  json: (req: Request, status: number, body: unknown, extra?: Record<string, string>) => Response;
  ownerOf: (token: string) => Promise<string | null>;   // 통행증의 주인. 틀리거나 끝난 통행증이면 null
  later: (work: Promise<unknown>) => void;              // 답을 보낸 뒤에도 끝까지 하게 맡긴다
  times?: Partial<Times>;
};
const bearerOf = (req: Request) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');

export function makeAnswers({ db, json, ownerOf, later, times }: Deps) {
  const { beatMs, lostMs, lookMs, waitMs } = { ...TIMES, ...times };

  /* 뒤에서 답을 끝까지 받아 둔다. 줄이 없어졌으면(그만 기다린다) AI 요청도 끊는다 */
  async function finish(id: string, upstream: Promise<Response>, stop: AbortController, leftMs: number) {
    let end: ReturnType<typeof setTimeout> | undefined;
    const beat = setInterval(async () => {
      try { if (!(await db()`update maker.ai_answers set beat_at = now() where id = ${id} and status is null returning id`).length) stop.abort(); } catch { /* 다음 번에 */ }
    }, beatMs);
    const tooLong = new Promise<{ status: number; body: string }>((resolve) => {
      end = setTimeout(() => { resolve(failure(504, '답이 6분 30초 넘게 걸려 서버가 더 기다릴 수 없어요. 다시 보내 주세요.')); stop.abort(); }, Math.max(0, leftMs));
    });
    const answer = await Promise.race([
      upstream.then(async (res) => ({ status: res.status, body: await res.text() })).catch(() => failure(502, 'AI 서버와 연결이 끊겼어요. 다시 보내 주세요.')),
      tooLong,
    ]);
    clearTimeout(end);
    clearInterval(beat);
    // NUL 은 Postgres 의 글에 들어가지 못한다
    const body = answer.body.replace(/\u0000/g, '');
    for (let i = 0; i < 3; i++) {
      try { await db()`update maker.ai_answers set status = ${answer.status}, body = ${body}, beat_at = now() where id = ${id}`; return; } catch (e) {
        console.error('[seedance-maker] answer not saved', e && ((e as any).code || (e as any).name));
        await sleep(500 * (i + 1));
      }
    }
  }

  /* 번호표를 만들고 뒷일을 맡긴다. 못 만들면 null — 부른 쪽이 예전 방식으로 넘긴다 */
  async function park(req: Request, token: string, cors: Headers, upstream: Promise<Response>, stop: AbortController, leftMs: number): Promise<Response | null> {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      const owner = await ownerOf(token);
      if (!owner) return null;
      await db()`insert into maker.ai_answers (id, owner) values (${id}, ${owner})`;
    } catch (e) {
      console.error('[seedance-maker] no ticket', e && ((e as any).code || (e as any).name));
      return null;
    }
    later(finish(id, upstream, stop, leftMs));
    later(db()`delete from maker.ai_answers where at < now() - interval '1 hour'`.then(() => {}, () => {}));
    const out = new Headers(cors);
    out.set('Content-Type', 'application/json; charset=utf-8');
    out.set('Cache-Control', 'no-store');
    return new Response(JSON.stringify({ ticket: id }), { status: 202, headers: out });
  }

  /* rest: <번호표> · <번호표>/stop */
  async function route(req: Request, rest: string): Promise<Response> {
    const [id, act, more] = rest.split('/');
    const get = req.method === 'GET' && act === undefined, end = req.method === 'POST' && act === 'stop' && more === undefined;
    if (!TICKET_RE.test(id) || (!get && !end)) return json(req, 404, { error: { message: '허용되지 않은 경로입니다.' } }, NO_STORE);
    const owner = await ownerOf(bearerOf(req));
    if (!owner) return json(req, 401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } }, NO_STORE);
    if (end) {
      await db()`delete from maker.ai_answers where id = ${id} and owner = ${owner}`;
      return json(req, 200, { ok: true }, NO_STORE);
    }
    const until = Date.now() + waitMs;
    for (;;) {   // 다 될 때까지 잠깐 붙들고 본다 — 메이커가 자주 묻지 않아도 되게
      const [row] = await db()`select status, body, beat_at < now() - make_interval(secs => ${lostMs / 1000}) as lost from maker.ai_answers where id = ${id} and owner = ${owner}`;
      if (!row) return json(req, 404, { error: { message: '맡겨 둔 답이 없어요. 다시 보내 주세요.' } }, NO_STORE);
      if (row.status != null) return json(req, 200, { done: true, status: Number(row.status), body: row.body }, NO_STORE);
      if (row.lost) return json(req, 200, { done: true, ...failure(504, '답을 기다리던 서버가 꺼졌어요. 다시 보내 주세요.') }, NO_STORE);
      if (Date.now() + lookMs > until) return json(req, 202, { wait: true }, NO_STORE);
      await sleep(lookMs);
    }
  }

  return { park, route };
}
