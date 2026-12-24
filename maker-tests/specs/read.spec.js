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
      if (text && text.fail) return new Response(JSON.stringify({ error: { message: '시험 실패' } }), { status: text.status || 500 });
      return new Response(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }), { status: 200 });
    };
  });
  return calls;
}
/* 이번에 물은 줄 번호 · 그 줄들만 답하기 */
const asked = body => body.messages[1].content.split('EXPLAIN: ')[1].split(', ').map(Number);
const all = (body, more = () => ({})) => answer(asked(body).map(n => ({ n, role: 'action', short: `움직임 ${n}`, ko: '뜻', why: '', rule: '', said: [], ...more(n) })));
const answer = items => JSON.stringify({ summary: '비 오는 밤 정류장, 소녀가 우산을 빌려주는 이야기', items });
const good = () => answer([
  { n: 1, role: 'place', short: '비 오는 밤 버스 정류장', ko: '비 오는 밤 버스 정류장, 소녀가 노인에게 우산을 빌려준다.', why: '첫 문장에서 무슨 영상인지 알려 줘요.', rule: 'overview', said: ['비 오는  정류장', '하신 적 없는 말'] },
  { n: 2, role: 'line', short: '미나, 부드럽게 "이거 쓰세요."', ko: '미나가 우산을 내민다. 미나가 한국어로 부드럽게: "이거 쓰세요."', why: '말투를 대사 옆에 붙였어요.', rule: 'line', said: [] },
  { n: 3, role: 'nonsense', short: '자막 없음', ko: '자막 없음.', why: '공식 규칙처럼 보이게 지어낸 번호예요.', rule: 'made_up_rule', said: ['자막은 빼 주세요'], picks: [7] }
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
  await expect(more.nth(0).locator('.rd-said')).toHaveText('내가 한 말「비 오는 정류장」');   // 하신 말에 정말 있는 것만, 그 부분만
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
  const calls = await start(page, body => all(body));
  await finish(page, 'happy_wan', line);
  await page.click('#outTabRead');
  await expect(page.locator('.rd-more')).toBeVisible();
  await expect(page.locator('.rd-line')).toHaveCount(5);
  await page.click('.rd-more');
  await expect(page.locator('.rd-more')).toHaveCount(0);
  const bare = s => s.replace(/\s/g, '');
  expect(bare((await page.locator('.rd-src').allTextContents()).join(''))).toBe(bare(line));
  /* 여러 번에 나눠 물어도 줄마다 한 번씩만 */
  expect(calls.flatMap(asked).sort((a, b) => a - b)).toEqual((await page.locator('.rd-src').allTextContents()).map((_, i) => i + 1));
});

test('어느 언어의 글이든 새 순간(시간 · 샷)에서 줄을 나누고, 원문은 그대로다', async ({ page }) => {
  await start(page, body => all(body));
  for (const [text, heads] of [
    ['0–4秒：薄膜起伏，波纹扩散。4–8秒：薄膜裂成小球，按节拍聚散。8–12秒：小球重新融合。', ['0–4秒', '4–8秒', '8–12秒']],
    ['0-4s: foam slides in. 4-9s: a kite string hums. 9-15s: the camera rises.', ['0-4s', '4-9s', '9-15s']],
    ['Shot 1. Buds push the moss apart. Shot 2. The gills unfurl.', ['Shot 1', 'Shot 2']],
    ['0–4秒：薄膜起伏；4–8秒：裂成小球；8–12秒：重新融合。', ['0–4秒', '4–8秒', '8–12秒']],
    ['0-4s: foam slides in\n4-9s: a kite hums\n9-15s: the camera rises', ['0-4s', '4-9s', '9-15s']],
    ['**Shot 1:** Buds push up. **Shot 2:** The gills open.', ['**Shot 1:**', '**Shot 2:**']],
    ['[Shots]\nShot 1\nBuds push the moss apart.\nShot 2\nThe gills unfurl.', ['[Shots]\nShot 1', 'Buds push', 'Shot 2\nThe gills']],
    ['[0-4s] Foam slides in (slow)\n[4-9s] A kite hums', ['[0-4s]', '[4-9s]']],
    ['- 0-4s: foam\n- 4-9s: kite', ['- 0-4s', '- 4-9s']],
    ['She waits 3-4 seconds by the door. Then she leaves.', ['She waits']]
  ]) {
    await finish(page, 'happy_wan', text, `b${text.length}`);
    await page.evaluate(() => window.SeedanceRead.open());
    await expect(page.locator('.rd-src')).toHaveCount(heads.length);
    const rows = await page.locator('.rd-src').allTextContents();
    rows.forEach((row, i) => expect(row.startsWith(heads[i])).toBe(true));
    expect(rows.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
  }
});

test('「내가 한 말」은 닫는 따옴표까지, AI가 풀어 적은 첨부 설명은 하신 말이 아니다', async ({ page }) => {
  const quotes = ['아이 대사 이거 쓰세요', '느린 신스 패드', '밤이면 좋겠어', '5초', '5배'];
  await start(page, body => all(body, n => ({ said: [quotes[n - 1]] })));
  await page.evaluate(() => { const tab = window.SeedanceWorkTabs.chat; tab.said = () => ['[첨부 음악 「a.mp3」 — AI가 적은 내용]\n느린 신스 패드\n[첨부 끝]\n아이 대사: 「이거 쓰세요.」 밤이면   좋겠어! 15초로 1.5배 빠르게']; });
  await finish(page, 'happy_wan', 'First thing.\nSecond thing.\nThird thing.\nFourth thing.\nFifth thing.');
  await page.click('#outTabRead');
  await expect(page.locator('.rd-said')).toHaveText(['내가 한 말「아이 대사: 「이거 쓰세요.」」', '내가 한 말「밤이면 좋겠어!」']);
});

test('묶음 하나가 실패해도 나머지는 보이고, 못 받은 줄만 다시 받는다', async ({ page }) => {
  let broken = true;
  const line = Array.from({ length: 12 }, (_, i) => `Row ${i + 1}: a quiet thing happens here.`).join('\n');
  const calls = await start(page, body => (broken && asked(body).includes(1) ? { fail: true } : all(body)));
  await finish(page, 'happy_wan', line);
  await page.click('#outTabRead');
  await expect(page.locator('#outRead')).toContainText('4줄은 해석을 받지 못했어요');
  await expect(page.locator('.rd-line')).toHaveCount(9);   // 받은 8줄(5줄 + 더 보기) + 못 받은 4줄은 원문으로
  const before = calls.length;
  broken = false;
  await page.click('#outRead .btn');
  await expect(page.locator('#outRead')).not.toContainText('받지 못했어요');
  expect(calls.slice(before).map(asked)).toEqual([[1, 2, 3, 4]]);
});

test('로그인이 풀리면 더 부르지 않고 까닭을 보인다 — 받은 줄은 남는다', async ({ page }) => {
  let out = false;
  const line = Array.from({ length: 80 }, (_, i) => `Row ${i + 1}: a quiet thing happens here.`).join('\n');
  const calls = await start(page, async (body, n) => { if (n > 1 && !out) await new Promise(r => setTimeout(r, 300)); if (n > 1) { out = true; return { fail: true, status: 401 }; } return all(body); });
  await finish(page, 'happy_wan', line);
  await page.click('#outTabRead');
  await expect(page.locator('#outRead')).toContainText('76줄은 해석을 받지 못했어요 — ');
  expect(calls.length).toBeLessThanOrEqual(9);   // 처음 함께 나간 것까지만
  const before = calls.length;
  await page.click('#outRead .btn');
  await expect(page.locator('#outRead .btn')).toBeVisible();
  expect(calls.length - before).toBeLessThanOrEqual(8);
});

test('풀어 쓰는 동안 다른 글을 보다 돌아와도 그 글의 자리가 보인다 · 로그아웃하면 남기지 않는다', async ({ page }) => {
  let go; const wait = new Promise(r => { go = r; });
  await start(page, async body => { await wait; return all(body); });
  await finish(page, 'happy_wan', 'First thing.\nSecond thing.');
  await page.click('#outTabRead');
  await expect(page.locator('#outRead')).toContainText('풀어 쓰고 있어요');
  await finish(page, 'kling_4_5_preview', 'Kling text.', 'b2');
  await expect(page.locator('#outRead')).toContainText('이 글도 풀어 볼까요');
  await page.click('#outTabText');
  await page.click('#outModels button[data-tool="happy_wan"]');
  await page.click('#outTabRead');
  await expect(page.locator('#outRead')).toContainText('풀어 쓰고 있어요');
  go();
  await expect(page.locator('.rd-line')).toHaveCount(2);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  await expect(page.locator('#outRead')).toBeEmpty();
  expect(await page.evaluate(() => localStorage.getItem('seedance.read.v4'))).toBeNull();
});

test('「내가 고른 것」은 고른 카메라 구도가 그 줄에 있을 때만 — 말로 적는 도구는 AI가 짚은 것만', async ({ page }) => {
  await start(page, body => all(body, i => ({ picks: i === 2 ? [1] : [] })));
  await page.evaluate(() => {
    const t = window.SeedanceCameraPresets, [a] = t.list();
    localStorage.setItem('seedanceCameraPicks', JSON.stringify({ b1: { t: 1, tool: 'happy_wan', cams: [{ tag: 1, id: a.id, scene: 'opening', written: '' }] }, b2: { t: 1, tool: 'kling_4_5_preview', cams: [{ tag: 1, id: a.id, scene: 'opening', written: a.id }] } }));
    window.__name = a.ko;
  });
  const name = await page.evaluate(() => window.__name), open = () => page.evaluate(() => { window.SeedanceRead.open(); });
  await finish(page, 'happy_wan', 'A lamp glows.\n[[CAMERA 1]]\nThe lamp goes out.', 'b1');
  await open();
  await expect(page.locator('.rd-said')).toHaveCount(1);
  await expect(page.locator('.rd-more-box', { hasText: '@Video1' }).locator('.rd-said')).toContainText(`카메라 구도 「${name}」`);
  await finish(page, 'kling_4_5_preview', 'A lamp glows.\n[[CAMERA 1]] The camera drifts closer.\nThe lamp goes out.', 'b2');
  await open();
  await expect(page.locator('.rd-more-box', { hasText: 'drifts closer' }).locator('.rd-said')).toContainText(`카메라 구도 「${name}」`);
  await expect(page.locator('.rd-said')).toHaveCount(1);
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

test('모델 이야기는 문서에 있는 것만: 모델마다 그 모델의 규칙만 보내고, 「왜」에 모델의 특징을 짐작한 문장은 빼고 보인다', async ({ page }) => {
  const calls = await start(page, body => all(body, n => (n === 1
    ? { rule: 'timeline', why: '전기가 끊긴 순간을 알려 줘요. 이 모델은 시간을 잘 알아들어서 이렇게 써요. 다음 장면으로 이어져요.' }
    : { why: '패션 모델이 불빛처럼 규칙적으로 천천히 돌아서요.', ko: '패션 모델이 돌아선다.' })));
  await finish(page, 'magi_2', 'The lights go out.\nA fashion model turns around.');
  await page.click('#outTabRead');
  await page.click('.rd-all');
  const more = page.locator('.rd-more-box');
  await expect(more.nth(0)).toContainText('왜전기가 끊긴 순간을 알려 줘요. 다음 장면으로 이어져요.');
  await expect(more.nth(0)).not.toContainText('알아들어서');
  await expect(more.nth(1)).toContainText('패션 모델이 불빛처럼 규칙적으로 천천히 돌아서요.');   // 영상에 정말 나오는 모델은 둔다
  const guide = await page.evaluate(() => window.SeedanceRead.guide), sent = calls[0].messages[1].content;
  guide.magi_2.forEach(r => expect(sent).toContain(`${r[0]}: ${r[1]}`));
  expect(sent).not.toContain(guide.seedance_2_5.find(r => r[0] === 'marks')[1]);
});

test('「왜」 거르기: 낱말 속에 우연히 든 글자에 속지 않고, 영상 이야기는 지우지 않는다', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('seedance.read.v3', '[]'); });
  const why = ['AI가 헷갈리지 않게 적었어요.', '이 모델은 짧은 문장을 잘 알아들어요.', '불규칙하게 깜빡여 불안해 보여요.', '다음에 나올 패션 모델을 기다리게 해요.', 'Muse는 이런 글을 좋아해요.', '아이 모델이 환하게 웃어요.', '클링은 짧은 문장을 잘 알아들어요.'];
  await start(page, body => all(body, n => ({ why: why[n - 1], rule: n === 1 ? 'action' : '', ko: n === 2 ? '패션 모델이 돌아선다.' : n === 6 ? '아이 모델이 웃는다.' : '뜻' })));
  await page.evaluate(() => window.__chatTest.add({ role: 'user', text: '클링 같은 AI 영상 만들어줘' }, { role: 'assistant', text: '좋아요' }));   // 하신 말에 도구 이름이 있어도 속지 않는다
  await finish(page, 'magi_2', 'Rain falls on her hair.\nA fashion model turns.\nThe lamp flickers.\nThe runway is empty.\nInside a museum.\nA child model smiles.\nThe door closes.');
  await page.click('#outTabRead');
  await page.click('.rd-all');
  const reason = n => page.locator('.rd-more-box').nth(n).locator('.rd-why', { hasText: /^왜/ });
  await expect(page.locator('.rd-line')).toHaveCount(7);
  for (const n of [0, 1, 4, 6]) await expect(reason(n)).toHaveCount(0);
  await expect(page.locator('.rd-more-box').nth(0)).toContainText('공식 가이드');   // 「왜」가 비어도 문서의 규칙은 보인다
  await expect(reason(2)).toContainText(why[2]);
  await expect(reason(3)).toContainText(why[3]);
  await expect(reason(5)).toContainText(why[5]);
  await expect(page.locator('#outRead')).not.toContainText('Higgsfield');
  expect(await page.evaluate(() => localStorage.getItem('seedance.read.v3'))).toBeNull();
});

test('만든 회사가 아닌 곳의 글은 「서비스 안내」로 나눠 보인다', async ({ page }) => {
  await start(page, body => all(body, n => ({ rule: n === 1 ? 'timecode' : 'silence' })));
  await finish(page, 'muse_video_2_0', '0-4s: foam slides in.\nNo speech, no music at all.');
  await page.click('#outTabRead');
  await page.click('.rd-all');
  const more = page.locator('.rd-more-box');
  await expect(more.nth(0).locator('.rd-tag.guide')).toHaveText('서비스 안내');
  await expect(more.nth(1).locator('.rd-tag.guide')).toHaveText('공식 가이드');
  await expect(page.locator('#outRead')).toContainText('Higgsfield가 써 보고 적은 규칙');
});

test('해석하기가 고장 나도 프롬프트 보기는 그대로다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'no-read', html => html.replace("const KEEP_KEY = 'seedance.read.v4'", "null.broken; const KEEP_KEY = 'seedance.read.v4'"));
  await page.addInitScript(() => { window.SeedanceTestPollMs = 5000; });
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => window.__chatTest);
  await page.evaluate(() => { document.getElementById('keyGate').hidden = true; document.body.classList.remove('gate-open'); });
  await finish(page, 'happy_wan', TEXT);
  await expect(page.locator('#promptOut')).toContainText('rainy night');
  await expect(page.locator('#outTabRead')).toBeHidden();
});
