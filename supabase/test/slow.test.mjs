// 오래 걸리는 AI 답 넘겨주기(slow.ts) 시험 — node --test supabase/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slowJson, HOLD_MS, END_MS } from '../functions/seedance-maker/slow.ts';

const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fast = { holdMs: 30, beatMs: 10, endMs: 400 };

test('기다리는 시간이 Supabase 한계(150초 · 400초) 안쪽이다', () => { assert.ok(HOLD_MS < 150_000); assert.equal(END_MS, 390_000); assert.ok(END_MS < 400_000); });

test('제때 온 답은 상태 번호와 본문을 그대로 넘긴다', async () => {
  const ok = await slowJson(async () => answer({ a: 1 }), new Headers({ 'X-Cors': '1' }), fast);
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('x-cors'), '1'); assert.deepEqual(await ok.json(), { a: 1 });
  const bad = await slowJson(async () => answer({ error: { message: 'no' } }, 429), new Headers(), fast);
  assert.equal(bad.status, 429);
});

test('늦은 답은 빈칸을 먼저 흘려보내고, 끝나면 온전한 JSON 이다', async () => {
  const res = await slowJson(() => later(400, answer({ a: 2 })), new Headers({ 'X-Cors': '1' }), { ...fast, endMs: 5000 });   // 느린 컴퓨터에서도 빈칸이 두 번은 나올 만큼
  assert.equal(res.status, 200); assert.equal(res.headers.get('x-cors'), '1');
  const text = await res.text();
  assert.match(text, /^ {2,}\{/); assert.deepEqual(JSON.parse(text), { a: 2 });
});

test('늦게 온 실패 · 연결 끊김 · 한계 시간은 까닭을 적어 끝낸다', async () => {
  const run = async (call) => JSON.parse(await (await slowJson(call, new Headers(), fast)).text()).error;
  assert.deepEqual(await run(() => later(60, answer({ error: { message: 'busy' } }, 503))), { message: 'busy', status: 503 });
  assert.equal((await run(() => later(60).then(() => { throw new Error('x'); }))).status, 502);
  let signal;
  assert.equal((await run((s) => { signal = s; return new Promise(() => {}); })).status, 504);
  assert.equal(signal.aborted, true);
});

test('메이커가 그만 기다리면 AI 요청도 끊는다 — 끊은 뒤에 오류가 새지 않는다', async () => {
  const leaks = [], leak = (e) => leaks.push(e);
  process.on('unhandledRejection', leak);
  let signal;
  const res = await slowJson((s) => { signal = s; return new Promise((_, no) => s.addEventListener('abort', () => no(new Error('aborted')))); }, new Headers(), fast);
  await res.body.cancel();
  assert.equal(signal.aborted, true);
  await later(40);
  process.off('unhandledRejection', leak);
  assert.deepEqual(leaks, []);
});

test('제때 시작된 답도 메이커가 떠나면 끊는다 — 답을 옆에서 적는 복사본이 있어도', async () => {
  let signal, copy;
  const res = await slowJson(async (s) => {
    signal = s;
    const body = new ReadableStream({ start(ctl) { ctl.enqueue(new TextEncoder().encode(' ')); s.addEventListener('abort', () => ctl.error(new Error('aborted'))); } });
    const first = new Response(body);
    copy = first.clone().text().then(() => 'done', () => 'cut');
    return first;
  }, new Headers(), fast);
  const reader = res.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), ' ');
  await reader.cancel();
  assert.equal(signal.aborted, true);
  assert.equal(await copy, 'cut');
});
