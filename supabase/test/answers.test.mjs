// 오래 걸리는 AI 답의 번호표(answers.ts · slow.ts) 시험 — 진짜 DB·AI 에는 닿지 않는다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeAnswers, TICKET_RE } from '../functions/seedance-maker/answers.ts';
import { slowJson } from '../functions/seedance-maker/slow.ts';

const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function setup(times = {}) {
  const rows = new Map(), waiting = [];
  const sql = async (strings, ...v) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    if (sql.fail) throw Object.assign(new Error('no table'), { code: '42P01' });
    if (q.startsWith('insert into maker.ai_answers')) { rows.set(v[0], { owner: v[1], status: null, body: null, beat: Date.now() }); return []; }
    if (q.startsWith('update maker.ai_answers set beat_at')) { const r = rows.get(v[0]); if (!r || r.status != null) return []; r.beat = Date.now(); return [{ id: v[0] }]; }
    if (q.startsWith('update maker.ai_answers set status')) { if (sql.flaky) { sql.flaky--; throw new Error('잠깐 끊김'); } const r = rows.get(v[2]); if (r) Object.assign(r, { status: v[0], body: v[1] }); return []; }
    if (q.startsWith('select status, body')) { const r = rows.get(v[1]); return r && r.owner === v[2] ? [{ status: r.status, body: r.body, lost: Date.now() - r.beat > v[0] * 1000 }] : []; }
    if (q.startsWith("delete from maker.ai_answers where at <")) { sql.cleaned = true; return []; }
    if (q.startsWith('delete from maker.ai_answers where id')) { const r = rows.get(v[0]); if (r && r.owner === v[1]) rows.delete(v[0]); return []; }
    throw new Error(`모르는 쿼리: ${q}`);
  };
  const answers = makeAnswers({
    db: () => sql, later: (w) => waiting.push(w), ownerOf: async (t) => ({ kim: 'u:1', lee: 'u:2' })[t] || null,
    json: (req, status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: extra }),
    times: { beatMs: 20, lostMs: 5000, lookMs: 10, waitMs: 60, ...times },
  });
  const req = new Request('https://x.test/');
  const send = (call, token = 'kim', options = {}) => slowJson(call, new Headers({ 'X-Cors': '1' }), { holdMs: 40, beatMs: 10, endMs: 3000, park: (up, stop, left) => answers.park(req, token, new Headers({ 'X-Cors': '1' }), up, stop, left), ...options });
  const ask = (id, token = 'kim', act = '') => answers.route(new Request('https://x.test/', { method: act ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}` } }), id + act);
  const until = async (id) => { for (;;) { const res = await ask(id); if (res.status !== 202) return res.json(); } };
  return { sql, rows, waiting, send, ask, until };
}

test('제때 끝난 답은 예전처럼 그대로 — 번호표를 만들지 않는다', async () => {
  const s = setup(), res = await s.send(async () => answer({ a: 1 }, 429));
  assert.equal(res.status, 429); assert.equal(res.headers.get('x-cors'), '1'); assert.deepEqual(await res.json(), { a: 1 });
  assert.equal(s.rows.size, 0);
});

test('늦은 답은 번호표를 주고, 다 되면 찾아간다 — 남은 찾지 못한다', async () => {
  const s = setup(), res = await s.send(() => later(250, answer({ a: 2 })));
  assert.equal(res.status, 202); assert.equal(res.headers.get('x-cors'), '1');
  const { ticket } = await res.json();
  assert.match(ticket, TICKET_RE);
  assert.equal((await s.ask(ticket)).status, 202);                     // 아직 쓰는 중
  assert.equal((await s.ask(ticket, 'lee')).status, 404);
  assert.equal((await s.ask(ticket, 'x')).status, 401);
  const done = await s.until(ticket);
  assert.deepEqual([done.done, done.status, JSON.parse(done.body)], [true, 200, { a: 2 }]);
  assert.equal(s.sql.cleaned, true);
  assert.equal((await s.ask(ticket, 'lee')).status, 404);
});

test('시작만 하고 빈 줄을 보내는 답도 끝나지 않았으면 번호표로 — 그 요청이 150초에 끊기지 않게', async () => {
  const s = setup(), enc = new TextEncoder();
  const res = await s.send(async () => new Response(new ReadableStream({ async start(ctl) { ctl.enqueue(enc.encode('\n')); await later(120); ctl.enqueue(enc.encode('{"a":3}')); ctl.close(); } }), { status: 200 }));
  assert.equal(res.status, 202);
  assert.deepEqual(JSON.parse((await s.until((await res.json()).ticket)).body), { a: 3 });
});

test('늦게 온 실패 · 연결 끊김 · 한계 시간도 번호표로 알린다', async () => {
  const s = setup(), run = async (call, options) => { const res = await s.send(call, 'kim', options); return s.until((await res.json()).ticket); };
  assert.equal((await run(() => later(80, answer({ error: { message: 'busy' } }, 503)))).status, 503);
  assert.equal((await run(() => later(80).then(() => { throw new Error('x'); }))).status, 502);
  let signal;
  assert.equal((await run((x) => { signal = x; return new Promise(() => {}); }, { endMs: 120 })).status, 504);
  assert.equal(signal.aborted, true);
});

test('메이커가 그만 기다리면 AI 요청도 끊는다 — 남이 끊지는 못한다', async () => {
  const s = setup();
  let signal;
  const { ticket } = await (await s.send((x) => { signal = x; return new Promise((_, no) => x.addEventListener('abort', () => no(new Error('aborted')))); })).json();
  await s.ask(ticket, 'lee', '/stop'); await later(60);
  assert.equal(signal.aborted, false);
  assert.equal((await s.ask(ticket, 'kim', '/stop')).status, 200); await later(60);
  assert.equal(signal.aborted, true);
  await Promise.all(s.waiting);
  assert.equal((await s.ask(ticket)).status, 404);
});

test('번호표를 받기 전에 떠나면 AI 요청을 끊고, 번호표를 받은 뒤 그 요청이 닫혀도 끊지 않는다', async () => {
  const s = setup(), away = new AbortController(), closed = new AbortController();
  let first, second;
  const gone = s.send((x) => { first = x; return new Promise((_, no) => x.addEventListener('abort', () => no(new Error('aborted')))); }, 'kim', { left: away.signal });
  away.abort();
  await assert.rejects(gone);
  assert.equal(first.aborted, true);
  const res = await s.send((x) => { second = x; return later(150, answer({ a: 4 })); }, 'kim', { left: closed.signal });
  closed.abort();
  assert.equal(second.aborted, false);
  assert.equal((await s.until((await res.json()).ticket)).status, 200);
});

test('기다리던 서버가 꺼졌으면 504 로 알린다 — 끝없이 기다리지 않는다', async () => {
  const s = setup({ lostMs: 30, beatMs: 10_000 });
  const { ticket } = await (await s.send(() => later(400, answer({ a: 5 })))).json();
  await later(50);
  assert.equal((await (await s.ask(ticket)).json()).status, 504);
});

test('표가 없으면 예전 방식(빈칸)으로 넘기고, 저장이 잠깐 실패하면 다시 한다', async () => {
  const s = setup();
  s.sql.fail = true;
  const res = await s.send(() => later(120, answer({ a: 6 })));
  assert.equal(res.status, 200); assert.deepEqual(JSON.parse(await res.text()), { a: 6 });
  s.sql.fail = false; s.sql.flaky = 1;
  const { ticket } = await (await s.send(() => later(80, answer({ a: 7 })))).json();
  assert.equal((await s.until(ticket)).status, 200);
});

test('번호표 모양이 아니거나 모르는 경로는 받지 않는다', async () => {
  const s = setup();
  for (const [id, act] of [['x', ''], ["' or 1=1", ''], ['a'.repeat(32), '/other'], ['a'.repeat(32), '/stop/more']]) assert.equal((await s.ask(id, 'kim', act)).status, 404);
});
