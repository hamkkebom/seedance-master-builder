// 내부 과정 기록(steps.ts) 시험 — 진짜 DB·DeepSeek 에는 닿지 않는다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepAnswer, keepRequest, makeSteps, traceOf, STEPS_DAILY_BYTES, STEPS_DAILY_PER_PERSON, STEPS_DAILY_ROWS } from '../functions/seedance-maker/steps.ts';

const PASS = 'pass', S = 's'.repeat(28), B = 'b'.repeat(32);
function setup(over = {}) {
  const texts = new Map(), rows = [], waiting = [];
  const sql = async (strings, ...values) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    if (sql.fail) throw Object.assign(new Error('no table'), { code: '42P01' });
    if (q.startsWith('select set_config')) { sql.timed = q; return []; }
    if (q.startsWith('select coalesce(sum(bytes')) return [{ total: String(sql.total ?? 0), count: sql.count ?? 0, mine: sql.mine ?? 0 }];
    if (q.startsWith('insert into maker.run_texts')) { for (const t of JSON.parse(values[0])) if (!texts.has(t.hash)) texts.set(t.hash, t.body); return []; }
    if (q.startsWith('insert into maker.run_steps')) {
      assert.ok(q.includes('?::text::jsonb'));
      if (sql.gone && values[0] === sql.gone) throw Object.assign(new Error('fk'), { code: '23503' });
      for (const s of JSON.parse(values[1])) if (!s.dedupe || !rows.some((r) => r.dedupe === s.dedupe)) rows.push({ id: rows.length + 1, ...s, browser_id: s.browser, session_id: s.session, user_id: values[0], user_name: '시험 사람' });
      return [];
    }
    if (q.startsWith('select s.id, s.bytes')) {   // 번호와 크기만: 대화 밖(새것부터) · 대화 하나(차례로)
      sql.asked = values;
      const picked = q.includes('not exists') ? rows.filter((r) => (!values[0] || r.id < values[0]) && !r.session_id).reverse() : rows.filter((r) => r.session_id === values[0] && r.browser_id === values[1] && r.id > values[2]);
      return picked.slice(0, values.at(-1)).map((r) => ({ id: String(r.id), bytes: r.bytes }));
    }
    if (q.startsWith('select s.id, s.at, s.browser_id')) return rows.filter((r) => JSON.parse(values[0]).includes(r.id)).reverse();   // 데이터베이스는 차례를 지켜 주지 않는다
    if (q.startsWith('select hash, bytes')) return JSON.parse(values[0]).map((hash) => ({ hash, bytes: Buffer.byteLength(texts.get(hash) || '') }));
    if (q.startsWith('select hash, body')) return JSON.parse(values[0]).filter((h) => texts.has(h)).map((hash) => ({ hash, body: texts.get(hash) }));
    throw new Error(`모르는 쿼리: ${q}`);
  };
  sql.begin = (work) => work(sql);
  const steps = makeSteps({
    db: () => sql,
    json: (req, status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: extra }),
    tokenValid: async (t) => t === PASS, userOf: async () => ({ id: 7 }),
    admin: async (req) => (req.headers.get('authorization') === 'Bearer admin' ? null : new Response('{}', { status: 401 })),
    sha256: async (t) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))),
    later: (w) => waiting.push(w), ...over,
  });
  const url = (q = '') => new URL(`https://x.test/convo/steps${q}`);
  const post = (body, token = PASS) => steps.route(new Request(url(), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), url());
  const get = (q, token = 'admin') => steps.route(new Request(url(q), { headers: { authorization: `Bearer ${token}` } }), url(q));
  return { sql, steps, texts, rows, waiting, post, get, done: () => Promise.all(waiting) };
}
const trace = { session: S, browser: B, tab: 'chat', step: 'chat.reply', version: '' };
const step = (more = {}) => ({ session: S, tab: 'chat', kind: 'make', step: 'maker.generate', at: Date.now(), ms: 5, ok: true, data: { a: 1 }, ...more });
const answer = (content, thinking = '') => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content, reasoning_content: thinking } }], usage: { prompt_tokens: 5, total_tokens: 9 } });

test('주소의 ?log= : 모양이 맞을 때만 읽는다', () => {
  const at = (log) => traceOf(new URL(`https://x.test/deepseek/chat/completions?log=${encodeURIComponent(log)}`));
  assert.deepEqual(at([S, B, 'chat', 'chat.reply', '2026-12-23T01:00:00Z'].join('~')), { ...trace, version: '2026-12-23T01:00:00Z' });
  assert.equal(at(['', B, 'edit', 'edit.command'].join('~')).session, '');
  assert.equal(at('x'), null);
  assert.equal(at([S, B, 'chat', "a'; drop"].join('~')), null);
  assert.equal(traceOf(new URL('https://x.test/deepseek/chat/completions')), null);
});

test('AI 부르기: 답은 그대로 나가고 보낸 글 · 생각 · 답이 남는다. 되풀이되는 긴 지시문은 한 번만', async () => {
  const s = setup(), guide = '지시문 '.repeat(200);
  const request = keepRequest({ model: 'm', messages: [{ role: 'system', content: guide }, { role: 'user', content: [{ type: 'text', text: '안녕' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }] });
  for (const word of ['하나', '둘']) assert.equal(await (await s.steps.watch(trace, request, PASS, Promise.resolve(new Response(answer(word, '생각'))))).text(), answer(word, '생각'));
  await s.done();
  assert.equal(s.rows.length, 2);
  assert.equal(s.texts.size, 1);
  assert.equal(s.rows[0].user_id, 7);
  assert.match(s.sql.timed, /statement_timeout/);   // 연결이 하나뿐이라 오래 붙들지 않는다
  assert.equal(s.rows[1].data.answer, '둘');
  assert.equal(s.rows[1].data.thinking, '생각');
  assert.equal(s.rows[1].data.usage.prompt_tokens, 5);
  assert.deepEqual(s.rows[0].data.request.messages[1], { role: 'user', text: '안녕', photos: 1 });
  assert.doesNotMatch(JSON.stringify(s.rows), /AAAA/);
  const read = await (await s.get(`?session=${S}&browser=${B}`)).json();
  assert.equal(read.texts[read.items[0].data.request.messages[0].text.$text], guide);
});

test('AI 부르기: 기록이 실패해도 답은 그대로, 부르기 실패는 그 오류 그대로 던지고 남긴다', async () => {
  const broken = setup(); broken.sql.fail = true;
  assert.equal(await (await broken.steps.watch(trace, {}, PASS, Promise.resolve(new Response('ok')))).text(), 'ok');
  await broken.done();
  const s = setup(), boom = Object.assign(new Error('x'), { name: 'AbortError' });
  await assert.rejects(s.steps.watch(trace, {}, PASS, Promise.reject(boom)), (e) => e === boom);
  await s.done();
  assert.equal(s.rows[0].ok, false);
  assert.match(s.rows[0].data.error, /AbortError/);
});

test('잘린 답과 오류 답은 문제로 적는다', () => {
  assert.equal(keepAnswer(200, JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: 'x' } }] })).ok, false);
  assert.deepEqual(keepAnswer(429, '{"error":{"message":"busy"}}'), { ok: false, data: { status: 429, error: 'busy' } });
});

test('메이커가 보낸 과정: 통행증이 있어야 하고, 비밀 · 파일 데이터 · 못 넣는 글자는 뺀다', async () => {
  const s = setup();
  assert.equal((await s.post({ browser: B, steps: [step()] }, 'bad')).status, 401);
  assert.equal((await s.post({ browser: 'x', steps: [step()] })).status, 400);
  assert.equal((await s.post({ browser: B, steps: [step({ kind: 'hack' })] })).status, 400);
  const res = await s.post({ browser: B, steps: [step({ data: { password: 'abcd1234', key: 'sk-abcdefghijklmnop1234', img: 'data:image/png;base64,QUJD', odd: 'a\u0000b\uD800', $text: 'x' } })] });
  assert.equal(res.status, 200);
  const text = JSON.stringify(s.rows[0].data);
  assert.doesNotMatch(text, /abcd1234|sk-abc|QUJD|\\u0000|\\ud800|\$text/i);
  // 이름에 token 이 든 글은 빼고, 쓴 토큰 수는 남긴다
  await s.post({ browser: B, steps: [step({ data: { session_token: 'plain words', usage: { prompt_tokens: 12, completion_tokens_details: { reasoning_tokens: 3 } } } })] });
  assert.deepEqual(s.rows[1].data, { session_token: '[뺌]', usage: { prompt_tokens: 12, completion_tokens_details: { reasoning_tokens: 3 } } });
});

test('아주 긴 요청: 맨 앞 지시문과 최근 글부터 남기고, 남기는 크기에 끝이 있다', async () => {
  const s = setup(), long = (c) => c.repeat(150_000);
  const messages = [{ role: 'system', content: '맨 앞 지시문' }, ...Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: long(String.fromCharCode(0xAC00 + i)) })), { role: 'user', content: '마지막 말' }];
  const kept = keepRequest({ messages, model: 'm' });
  assert.equal(messages[1].content.length, 150_000);   // AI 에 보내는 글은 건드리지 않는다
  assert.equal(kept.messages[0].text, '맨 앞 지시문');
  assert.equal(kept.messages.at(-1).text, '마지막 말');
  assert.equal(kept.messages.at(-2).text.length, 150_000);
  assert.match(kept.messages[1].text, /^…\(150000자 줄임\)$/);
  assert.ok(kept.messages.reduce((n, m) => n + m.text.length, 0) < 2_010_000);
  // 답은 요청이 아무리 커도 남는다
  await (await s.steps.watch(trace, keepRequest({ messages, junk: Array.from({ length: 900 }, () => long('가')) }), PASS, Promise.resolve(new Response(answer('끝까지 남는 답'))))).text();
  await s.done();
  assert.equal(s.rows[0].data.answer, '끝까지 남는 답');
  assert.ok([...s.texts.values()].reduce((n, t) => n + t.length, 0) < 3_100_000);
});

test('이상하게 만든 긴 이름 · 글에도 느려지지 않는다', async () => {
  const s = setup(), t0 = performance.now();
  await s.post({ browser: B, steps: [step({ data: { [`${'password'.repeat(60_000)}\nx`]: 'a', b: '-eyJaaaaaaaa'.repeat(30_000) } })] });
  assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)}ms`);
});

test('최종 결과는 한 번만, 남의 브라우저가 미리 막지 못한다', async () => {
  const s = setup(), result = step({ kind: 'result', step: 'chat.result', dedupe: 'job-1:completed' });
  await s.post({ browser: 'c'.repeat(32), steps: [result] });
  await s.post({ browser: B, steps: [result] }); await s.post({ browser: B, steps: [result] });
  assert.equal(s.rows.length, 2);
  const mine = await (await s.get(`?session=${S}&browser=${B}`)).json();
  assert.equal(mine.items.length, 1);   // 남이 내 대화 번호로 적은 줄은 섞이지 않는다
  assert.deepEqual([mine.items[0].userId, mine.items[0].userName], [7, '시험 사람']);
});

test('사람을 확인한 직후 그 사람이 지워져도 기록은 남는다', async () => {
  const s = setup(); s.sql.gone = 7;
  assert.equal((await s.post({ browser: B, steps: [step()] })).status, 200);
  assert.equal(s.rows[0].user_id, null);
});

test('읽기: 한 번에 보낼 만큼 끊고 이어 읽는다. 대화 밖의 과정은 최근 30일을 새것부터', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) await s.post({ browser: B, steps: [step({ data: { n: i, long: `${i}`.repeat(500) } })] });
  s.rows.slice(1, 3).forEach((r) => { r.bytes = 15 * 1024 * 1024; });
  const seen = [];
  let after = 0, pages = 0;
  do {
    const page = await (await s.get(`?session=${S}&browser=${B}&after=${after}`)).json();
    page.items.forEach((item) => { seen.push(item.data.n); assert.equal(page.texts[item.data.long.$text], `${item.data.n}`.repeat(500)); });
    after = page.next; pages++;
  } while (after);
  assert.deepEqual(seen, [0, 1, 2, 3, 4]);
  assert.equal(pages, 2);

  for (const n of [1, 2, 3]) await s.post({ browser: B, steps: [step({ session: '', tab: 'edit', data: { n } })] });
  const loose = await (await s.get('?loose=1')).json();
  assert.deepEqual(loose.items.map((i) => i.data.n), [3, 2, 1]);
  assert.match(s.sql.asked[2], /^\d{4}-\d{2}-\d{2}$/);
  const days = (Date.now() + 9 * 3600_000 - Date.parse(s.sql.asked[2])) / 86400_000;
  assert.ok(days >= 30 && days < 31, `${days}일 전부터`);
  await s.get('?loose=1&to=2026-12-01');
  assert.deepEqual(s.sql.asked.slice(2, 4), ['2000-01-01', '2026-12-01']);
});

test('하루 상한 · 관리자만 읽기 · 표가 없을 때', async () => {
  const s = setup(), said = [], error = console.error;
  console.error = (...a) => said.push(a);
  try {
    for (const over of [{ total: STEPS_DAILY_BYTES }, { count: STEPS_DAILY_ROWS }, { mine: STEPS_DAILY_PER_PERSON }]) {
      Object.assign(s.sql, { total: 0, count: 0, mine: 0 }, over);
      assert.equal((await s.post({ browser: B, steps: [step()] })).status, 429, JSON.stringify(over));
    }
    // AI 답은 상한에 걸려도 그대로 나간다 — 못 적었다는 줄만 서버 기록에 남는다
    assert.equal(await (await s.steps.watch(trace, {}, PASS, Promise.resolve(new Response(answer('답'))))).text(), answer('답'));
    await s.done();
  } finally { console.error = error; }
  assert.equal(said.length, 4);
  assert.equal(s.rows.length, 0);
  assert.equal((await s.get(`?session=${S}&browser=${B}`, 'pass')).status, 401);
  assert.equal((await s.get('?session=1')).status, 400);
  s.sql.fail = true;
  assert.equal((await s.get(`?session=${S}&browser=${B}`)).status, 503);
});
