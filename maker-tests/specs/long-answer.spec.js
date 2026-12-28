import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

/*
 * 오래 걸리는 AI 답 (2026-12-28 팀 기록: 「마무리」가 150초마다 끊겨 넘어가지 않았다)
 *   중계 서버가 번호표(202)를 주면 다 될 때까지 찾아간다. 예전 서버의 답은 그대로 받는다
 */
const PROXY = 'https://relay.test/fn';
const OK = { choices: [{ finish_reason: 'stop', message: { content: '다 썼어요' } }] };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, x-goog-api-key' };
async function relay(page, answer) {
  const seen = [];
  await page.route(`${PROXY}/**`, async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = req.url().slice(PROXY.length);
    seen.push({ url, method: req.method(), pass: req.headers().authorization || '' });
    const got = await answer(url, seen);
    if (got === 'down') return route.abort('connectionreset');
    return route.fulfill({ status: got[0], headers: cors, contentType: 'application/json', body: typeof got[1] === 'string' ? got[1] : JSON.stringify(got[1]) }).catch(() => {});
  });
  await page.evaluate(proxy => { window.SeedanceRoute = { proxy }; window.SeedanceTestPollMs = 5; }, PROXY);
  return seen;
}
const ID = 'a'.repeat(32);
const talk = page => page.evaluate(() => callDeepSeek('mk2.pass', 'deepseek-flash', [{ role: 'user', content: '안녕' }], { json: false }).then(text => ({ text }), error => ({ error: error.message, status: error.status })));

test('번호표를 받으면 다 될 때까지 찾아간다 — 중간에 연결이 잠깐 끊겨도 · 늦게 온 실패도 읽는다', async ({ page }) => {
  await openMaker(page);
  let last = { done: true, status: 200, body: JSON.stringify(OK) };
  let n = 0;
  const seen = await relay(page, url => {
    if (url.startsWith('/deepseek/')) { n = 0; return [202, { ticket: ID }]; }
    return [[202, { wait: true }], 'down', [503, '<html>'], [200, last]][Math.min(n++, 3)];
  });
  expect(await talk(page)).toEqual({ text: '다 썼어요' });
  expect(seen[0].url).toMatch(/^\/deepseek\/chat\/completions\?(?:.*&)?ticket=1$/);
  expect(seen.slice(1).map(s => `${s.method} ${s.url} ${s.pass}`)).toEqual(Array(4).fill(`GET /answers/${ID} Bearer mk2.pass`));
  last = { done: true, status: 504, body: JSON.stringify({ error: { message: '6분', status: 504 } }) };
  expect((await talk(page)).status).toBe(504);
});

test('번호표를 모르는 예전 서버의 답은 그대로 · 빈칸만 오고 끊기면 까닭을 말한다(504) · 번호표가 사라졌으면 504', async ({ page }) => {
  await openMaker(page);
  let mode = 'old';
  await relay(page, url => (url.startsWith('/answers/') ? [404, { error: { message: '없어요' } }] : mode === 'old' ? [200, OK] : mode === 'cut' ? [200, '      '] : [202, { ticket: ID }]));
  expect(await talk(page)).toEqual({ text: '다 썼어요' });
  mode = 'cut';
  expect(await talk(page)).toEqual({ error: '답이 오래 걸려 중간에 연결이 끊겼어요. 다시 해 주세요.', status: 504 });
  mode = 'gone';
  expect((await talk(page)).status).toBe(504);
});

test('기다리기를 그만두면 서버에도 알려 AI 요청을 끊는다', async ({ page }) => {
  await openMaker(page);
  const seen = await relay(page, async url => { if (url.startsWith('/deepseek/')) return [202, { ticket: ID }]; if (url.endsWith('/stop')) return [200, { ok: true }]; await new Promise(r => setTimeout(r, 200)); return [202, { wait: true }]; });
  const code = await page.evaluate(() => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 400);
    return callDeepSeek('mk2.pass', 'deepseek-flash', [{ role: 'user', content: '안녕' }], { json: false, signal: stop.signal }).then(() => 'ok', error => error.code);
  });
  expect(code).toBe('aborted');
  await expect.poll(() => seen.filter(s => s.method === 'POST' && s.url === `/answers/${ID}/stop` && s.pass === 'Bearer mk2.pass').length).toBe(1);
});
