import { test, expect } from '@playwright/test';
import { openMaker, blockNetwork, collectErrors, writeVariant, hideFields } from './helpers.js';

/* 오른쪽 「해석하기」와 모델별로 쓴 글 고르기 (2026-12-24) */
const TEXT = ['[Overview]', 'A quiet rainy night at a bus stop; a girl lends her umbrella to an old man.', '', '[Shots]', 'Mina holds out the umbrella. Mina says in Korean, softly: "이거 쓰세요."', 'No subtitles.'].join('\n');
const part = (tool, prompt, batch) => [{ n: 1, start: 0, seconds: 30, ratio: '16:9', prompt, tool, lang: 'en', batch, skill: true, warn: [], fit: '' }];

/* AI 흉내: 해석하기가 보낸 것을 모으고 정한 답을 준다 */
async function ai(page, reply) {
  const calls = [];
  await page.exposeFunction('__reply', async body => { const b = JSON.parse(body); calls.push(b); return JSON.stringify(await reply(b, calls.length)); });
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      if (!/chat\/completions/.test(String((input && input.url) || input))) return real(input, init);
      const text = JSON.parse(await window.__reply(init.body));
      if (text && text.fail) return new Response(JSON.stringify({ error: { message: '시험 실패' } }), { status: 500 });
      return new Response(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }), { status: 200 });
    };
  });
  return calls;
}
const answer = items => JSON.stringify({ summary: '비 오는 밤 정류장, 소녀가 우산을 빌려주는 이야기', items });
const good = () => answer([
  { n: 1, role: 'place', short: '비 오는 밤 버스 정류장', ko: '비 오는 밤 버스 정류장, 소녀가 노인에게 우산을 빌려준다.', why: '첫 문장에서 무슨 영상인지 알려 줘요.', rule: 'overview', said: [1] },
  { n: 2, role: 'line', short: '미나, 부드럽게 "이거 쓰세요."', ko: '미나가 우산을 내민다. 미나가 한국어로 부드럽게: "이거 쓰세요."', why: '말투를 대사 옆에 붙였어요.', rule: 'line', said: [] },
  { n: 3, role: 'nonsense', short: '자막 없음', ko: '자막 없음.', why: '공식 규칙처럼 보이게 지어낸 번호예요.', rule: 'made_up_rule', said: [9] }
]);
async function start(page, reply, options) {
  await page.addInitScript(() => { window.SeedanceTestPollMs = 5000; });
  const calls = await ai(page, reply || good);
  await openMaker(page, { story: true, ...options });
  await hideFields(page);
  return calls;
}
const finish = (page, tool, prompt, batch = 'b1') => page.evaluate(({ tool, parts }) => {
  const t = window.__chatTest;
  if (!t.all().some(m => m.role === 'user')) t.add({ role: 'user', text: '비 오는 정류장에서 우산 빌려주는 이야기' }, { role: 'assistant', text: '좋아요' });
  setMakerTool(tool, { source: 'work' });
  t.parts(parts); t.versions(Object.assign({}, t.versions(), { [tool]: { parts, turns: t.all().filter(m => m.role === 'user').length } }));
  t.render(); t.showPart(1);
  window.dispatchEvent(new CustomEvent('seedance:finalized'));
}, { tool, parts: part(tool, prompt, batch) });

test('처음 열 때 한 번만 부르고, 한 줄 요약과 역할별 짧은 뜻만 보인다 — 누르면 원문 · 뜻 · 까닭 · 내가 한 말. 공식 가이드는 표에 있는 규칙만', async ({ page }) => {
  const errors = collectErrors(page), calls = await start(page);
  await page.click('#outTabRead');
  await expect(page.locator('#outRead')).toContainText('아직 해석할 프롬프트가 없어요');
  expect(calls).toHaveLength(0);
  await page.click('#outTabText');
  await finish(page, 'happy_wan', TEXT);
  await expect(page.locator('#promptOut')).toContainText('rainy night');
  await page.click('#outTabRead');
  const rows = page.locator('.rd-line'), more = page.locator('.rd-more-box');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('#promptOut')).toBeHidden();
  await expect(page.locator('.rd-sum')).toHaveText('비 오는 밤 정류장, 소녀가 우산을 빌려주는 이야기');
  await expect(page.locator('.rd-role')).toHaveText(['장소', '대사', '그 밖']);   // 모르는 역할은 「그 밖」
  await expect(page.locator('.rd-src:visible')).toHaveCount(0);   // 처음에는 짧은 뜻만
  await rows.nth(0).click();
  await expect(rows.nth(0)).toHaveAttribute('aria-expanded', 'true');
  await expect(more.nth(0).locator('.rd-src')).toContainText('A quiet rainy night');   // 원문은 우리가 나눈 그대로
  await expect(more.nth(0)).toContainText('공식 가이드');
  await expect(more.nth(0).locator('a')).toHaveAttribute('href', /^https:\/\/www\.happywan\.com\//);
  await expect(more.nth(0).locator('.rd-said')).toContainText('비 오는 정류장에서');
  await expect(more.nth(1)).toBeHidden();
  await page.click('.rd-all');
  await expect(page.locator('.rd-src:visible')).toHaveCount(3);
  await expect(more.nth(2)).not.toContainText('공식 가이드');   // 없는 규칙 번호는 버린다
  await expect(more.nth(2).locator('.rd-said')).toHaveCount(0);
  await page.click('.rd-all');
  await expect(page.locator('.rd-src:visible')).toHaveCount(0);
  await page.click('#outTabText');
  await page.click('#outTabRead');
  await expect(rows).toHaveCount(3);
  expect(calls).toHaveLength(1);
  expect(calls[0].messages[1].content).toContain('비 오는 정류장에서');
  expect(errors).toEqual([]);
});

test('복사는 해석을 보고 있어도 언제나 원문이다', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copied.push(t); } }, configurable: true }); });
  await finish(page, 'happy_wan', TEXT);
  await page.click('#outTabRead');
  await expect(page.locator('.rd-line')).toHaveCount(3);
  await page.click('#copyBtn');
  await expect.poll(() => page.evaluate(() => window.__copied[0] || '')).toContain('A quiet rainy night');
  expect(await page.evaluate(() => window.__copied[0])).not.toContain('노인에게 우산을 빌려준다');
});

test('실패하면 까닭과 「다시 해석하기」를 보이고, 다시 누르면 된다', async ({ page }) => {
  const calls = await start(page, (_, n) => (n === 1 ? { fail: true } : good()));
  await finish(page, 'happy_wan', TEXT);
  await page.click('#outTabRead');
  await expect(page.locator('#outRead')).toContainText('해석을 받지 못했어요');
  await page.click('#outTabText'); await page.click('#outTabRead');
  expect(calls).toHaveLength(1);   // 저절로 되풀이하지 않는다
  await page.click('#outRead .btn');
  await expect(page.locator('.rd-line')).toHaveCount(3);
});

test('두 모델로 쓴 글을 골라 본다 — AI를 부르지 않고, 해석도 글마다 따로', async ({ page }) => {
  const errors = collectErrors(page), calls = await start(page);
  await finish(page, 'happy_wan', TEXT);
  await expect(page.locator('#outModels')).toBeHidden();   // 하나뿐이면 고를 것이 없다
  await finish(page, 'kling_4_5_preview', 'Kling text. 0–4 s, wide shot: Mina waits.', 'b2');
  await expect(page.locator('#outModels button')).toHaveCount(2);
  await expect(page.locator('#promptOut')).toContainText('Kling text');
  await page.click('#outModels button[data-tool="happy_wan"]');
  await expect(page.locator('#promptOut')).toContainText('rainy night');
  await expect(page.locator('#outModels button[data-tool="happy_wan"]')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');
  expect(await page.evaluate(() => window.__chatTest.all().filter(m => m.role === 'note').length)).toBe(0);   // 「다시 쓰기」 안내가 남지 않는다
  expect(calls).toHaveLength(0);
  await page.click('#outTabRead');
  await expect(page.locator('.rd-line')).toHaveCount(3);
  await page.click('#outModels button[data-tool="kling_4_5_preview"]');
  await expect(page.locator('#outRead')).toContainText('이 글도 풀어 볼까요');
  expect(calls).toHaveLength(1);   // 글이 바뀌었다고 저절로 부르지 않는다
  /* 새로고침해도 두 글이 남는다 */
  await page.reload();
  await page.waitForFunction(() => window.__chatTest && window.SeedanceRead);
  await expect(page.locator('#outModels button')).toHaveCount(2);
  /* 대화를 더 하면 앞의 글에 표시가 붙는다 */
  await page.evaluate(() => { window.__chatTest.add({ role: 'user', text: '밤 대신 낮으로' }); window.__chatTest.save(); });
  await expect(page.locator('#outModels')).toContainText('이전 대화');
  expect(errors).toEqual([]);
});

test('새 대화를 시작하면 모델별 글도 비운다', async ({ page }) => {
  await start(page);
  await finish(page, 'happy_wan', TEXT);
  await finish(page, 'magi_2', '【整体内容】 雨夜', 'b2');
  await expect(page.locator('#outModels button')).toHaveCount(2);
  await page.evaluate(() => window.__chatTest.reset(''));
  await expect(page.locator('#outModels')).toBeHidden();
  expect(await page.evaluate(() => Object.keys(window.__chatTest.versions()))).toEqual([]);
});

test('긴 줄을 나눠도 원문 글자를 하나도 잃지 않는다 · 줄이 많은 묶음은 「더 보기」', async ({ page }) => {
  const line = Array.from({ length: 24 }, (_, i) => `他说：“走${i}！”。She runs 0.5 m to the left (slowly.) and stops`).join('. ') + '.';
  const calls = await start(page, body => answer(body.messages[1].content.match(/^\[\d+\] /gm).map((_, i) => ({ n: i + 1, role: 'action', short: `움직임 ${i + 1}`, ko: '뜻', why: '', rule: '', said: [] }))));
  await finish(page, 'happy_wan', line);
  await page.click('#outTabRead');
  await expect(page.locator('.rd-more')).toBeVisible();
  await expect(page.locator('.rd-line')).toHaveCount(5);
  await page.click('.rd-more');
  await expect(page.locator('.rd-more')).toHaveCount(0);
  const bare = s => s.replace(/\s/g, '');
  expect(bare((await page.locator('.rd-src').allTextContents()).join(''))).toBe(bare(line));
  expect(calls).toHaveLength(1);
});

test('공식 가이드 표: 도구마다 있고, 주소는 모두 https, 번호는 겹치지 않는다', async ({ page }) => {
  await start(page);
  const guide = await page.evaluate(() => window.SeedanceRead.guide);
  expect(Object.keys(guide).sort()).toEqual(['happy_wan', 'kling_4_5_preview', 'magi_2', 'muse_video_2_0', 'seedance_2_5']);
  for (const rules of Object.values(guide)) {
    expect(new Set(rules.map(r => r[0])).size).toBe(rules.length);
    rules.forEach(r => { expect(r).toHaveLength(4); expect(r[3]).toMatch(/^https:\/\//); });
  }
});

test('해석하기가 고장 나도 프롬프트 보기는 그대로다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'no-read', html => html.replace("const KEEP_KEY = 'seedance.read.v2'", "null.broken; const KEEP_KEY = 'seedance.read.v2'"));
  await page.addInitScript(() => { window.SeedanceTestPollMs = 5000; });
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => window.__chatTest);
  await page.evaluate(() => { document.getElementById('keyGate').hidden = true; document.body.classList.remove('gate-open'); });
  await finish(page, 'happy_wan', TEXT);
  await expect(page.locator('#promptOut')).toContainText('rainy night');
  await expect(page.locator('#outTabRead')).toBeHidden();
});
