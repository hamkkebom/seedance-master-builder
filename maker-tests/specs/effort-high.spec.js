/* 생각 깊이는 어디서나 high (2026-12-17 사용자 결정) — 시간이 넘으면 한 번만 low, 거부·잘림이면 생각 없이 다시 */
import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

const answer = (content, finish = 'stop') => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: finish, message: { content } }] }) });
async function listen(page, reply) {
  const bodies = [];
  await page.route('https://api.deepseek.com/**', route => {
    const body = JSON.parse(route.request().postData() || '{}');
    bodies.push(body);
    const out = reply(body, bodies.length);
    if (out) route.fulfill(out);   // 없으면 답하지 않고 둔다 (시간 넘김)
  });
  return bodies;
}
const ask = (page, opts) => page.evaluate(async o => {
  const notes = [];
  try { return { text: await callDeepSeek('sk-test', 'deepseek-flash', [{ role: 'user', content: 'x' }], Object.assign({ onNote: n => notes.push(n) }, o)), notes }; }
  catch (error) { return { error: error.message, code: error.code || '', status: error.status || 0, notes }; }
}, opts);

test('메이커 안의 모든 딥시크 호출이 high 로 묻는다 — 낮음은 시간이 넘었을 때만, 끔은 다시 물을 때만', async ({ page }) => {
  await openMaker(page);
  const source = await page.evaluate(() => Array.from(document.scripts).map(s => s.textContent).join('\n'));
  expect(source.match(/effort: 'low'/g)).toHaveLength(1);           // callDeepSeek 의 시간 넘김 길 하나뿐
  /* 호출 자리마다(여러 줄로 쓴 것도) 바로 뒤에 처음 나오는 effort 를 본다 */
  const first = Array.from(source.matchAll(/(?:await|return) callDeepSeek\(/g), m => (source.slice(m.index, m.index + 600).match(/effort: ('\w+'|\w+)/) || [])[1]);
  expect(first.length).toBeGreaterThanOrEqual(12);
  first.forEach(effort => expect(["'high'", 'MU_EFFORT']).toContain(effort));
  expect(source).toContain("const MU_EFFORT = 'high'");
});

test('시간이 넘으면(300초) 한 번만 low 로 다시 묻고 알린다', async ({ page }) => {
  await page.clock.install();
  await openMaker(page);
  const bodies = await listen(page, body => body.reasoning_effort === 'low' ? answer('{"ok":1}') : null);
  const asking = ask(page, { effort: 'high' });
  await expect.poll(() => bodies.length).toBe(1);
  await page.clock.fastForward(290000);
  await page.waitForTimeout(300);
  expect(bodies).toHaveLength(1);                                   // 290초까지는 기다린다
  await page.clock.fastForward(301000);
  const out = await asking;
  expect(out.text).toBe('{"ok":1}');
  expect(out.notes.join()).toContain('오래 걸려');
  expect(bodies.map(b => b.reasoning_effort)).toEqual(['high', 'low']);
});

test('low 로도 시간이 넘으면 그만두고, 참고용 채점(noShorten)은 다시 묻지 않는다', async ({ page }) => {
  await page.clock.install();
  await openMaker(page);
  const bodies = await listen(page, () => null);
  const first = ask(page, { effort: 'high' });
  await expect.poll(() => bodies.length).toBe(1);
  await page.clock.fastForward(301000);
  await expect.poll(() => bodies.length).toBe(2);
  await page.clock.fastForward(301000);
  expect((await first).code).toBe('timeout');
  const once = ask(page, { effort: 'high', noShorten: true });
  await expect.poll(() => bodies.length).toBe(3);
  await page.clock.fastForward(301000);
  expect((await once).code).toBe('timeout');
  expect(bodies).toHaveLength(3);
});

test('생각 모드가 거부되거나 답이 잘리면 생각 없이 한 번 더 — plain 이 없으면 부른 쪽에 넘긴다', async ({ page }) => {
  await openMaker(page);
  let bad = { status: 400, contentType: 'application/json', body: '{"error":{"message":"rejected"}}' };
  const bodies = await listen(page, body => body.thinking ? answer('{"ok":2}') : bad);
  expect((await ask(page, { effort: 'high', maxTokens: 16000, plain: { temperature: 1.3 } })).text).toBe('{"ok":2}');
  expect(bodies[1]).toMatchObject({ thinking: { type: 'disabled' }, temperature: 1.3, max_tokens: 16000 });
  expect(bodies[1].reasoning_effort).toBeUndefined();
  bad = answer('', 'length');
  expect((await ask(page, { effort: 'high', plain: {} })).text).toBe('{"ok":2}');
  expect((await ask(page, { effort: 'high' })).code).toBe('length');
  /* 형식 강제 호출의 400 은 callComposer 가 받아 JSON 방식으로 바꾼다 */
  bad = { status: 400, contentType: 'application/json', body: '{}' };
  expect((await ask(page, { effort: 'high', plain: {}, tools: [] })).status).toBe(400);
});

for (const item of [{ name: '504', end: route => route.fulfill({ status: 504, contentType: 'application/json', body: '{}' }) }, { name: '연결 끊김', end: route => route.abort() }, { name: '답 도중 끊김', end: route => route.fulfill({ status: 200, contentType: 'application/json', body: '\n\n' }) }]) {
  test(`중계 서버가 오래 걸려 먼저 끊어도(${item.name}) low 로 다시 묻는다 — 바로 난 오류는 다시 묻지 않는다`, async ({ page }) => {
    await page.clock.install();
    await openMaker(page);
    const bodies = []; let held = null, quick = false;
    await page.route('https://api.deepseek.com/**', route => {
      const body = JSON.parse(route.request().postData() || '{}');
      bodies.push(body.reasoning_effort);
      if (quick) return item.end(route);
      if (body.reasoning_effort === 'low') return route.fulfill(answer('{"ok":3}'));
      held = route;
    });
    const asking = ask(page, { effort: 'high' });
    await expect.poll(() => !!held).toBe(true);
    await page.clock.fastForward(150000);
    await item.end(held);
    expect((await asking).text).toBe('{"ok":3}');
    expect(bodies).toEqual(['high', 'low']);
    quick = true;
    expect((await ask(page, { effort: 'high' })).code).not.toBe('timeout');
    expect(bodies).toHaveLength(3);
  });
}
