import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMaker, collectErrors, SKILL_FILE } from './helpers.js';

/*
 * 「💬 글로 시작」 (2026-12-19 사용자 결정): 숨은 기획 카드 없이 대화는 말만 하고, 「🎬 마무리」에서 공식 Happy Wan 프롬프트 스킬이 쓴다.
 *   ① 스킬 초안 (시스템 = SKILL.en.md 전문 + 메이커 덧붙임, 사용자 = 대화 전체) → ② 편마다 일곱 역할로 한 번 다듬기
 *   코드 점검: 편 형식 · 4~45초 · 화면 비율 · 사용자가 따옴표로 준 말 · 샷/초 구간 · 붙이지 않은 @ — 걸리면 한 번 다시, 그래도면 ⚠ 를 보인다
 * DeepSeek 는 가짜 답으로만 (진짜 AI · 유료 서비스를 부르지 않는다)
 */
const SKILL = readFileSync(SKILL_FILE, 'utf8');
test.describe.configure({ timeout: 60000 });   // 스킬 글(약 58KB)을 실은 요청이 여러 번 오간다
const TALK = { reply: '좋아요. 퇴근길 버스 정류장 이야기로 갈게요. 길이는 70초를 권해요.', suggestions: ['좋아', '더 짧게'] };
const part = (n, seconds, ratio, body) => `=== Part ${n} ===\nSettings: ${seconds}s, ${ratio}\n${body}`;
const BODY1 = 'A rainy bus stop at night in Seoul. Minji (Korean) [tired but warm; slow; soft]: "오늘도 수고했어" The bus arrives.';
const BODY2 = 'Continuing from the bus doors opening, Minji steps inside and sits by the window as the city lights pass.';

/* 가짜 DeepSeek: 대화 · 스킬 초안 · 다듬기를 system 글로 나눠 순서대로 답한다. 받은 요청은 seen 에 */
async function fake(page, { talk = [TALK], drafts = [], refines = [] } = {}) {
  const seen = { talk: [], drafts: [], refines: [], other: [], tools: 0 };
  const handler = async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(((body.messages || []).find(m => m.role === 'system') || {}).content || '');
    const send = content => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } }] }) });
    if (body.tools) { seen.tools++; return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }); }
    if (sys.startsWith('너는 영상 프롬프트 메이커의 영상 기획 파트너다')) { seen.talk.push(body); return send(talk[Math.min(seen.talk.length, talk.length) - 1]); }
    if (sys.startsWith(SKILL.slice(0, 200)) && sys.includes('Work as this official skill says')) { seen.refines.push(body); return send(refines[Math.min(seen.refines.length, refines.length) - 1]); }
    if (sys.startsWith(SKILL.slice(0, 200))) { seen.drafts.push(body); return send(drafts[Math.min(seen.drafts.length, drafts.length) - 1]); }
    seen.other.push(sys.slice(0, 80));
    return send('{}');
  };
  await page.route('https://api.deepseek.com/**', handler);
  await page.route('**/deepseek/**', handler);
  return seen;
}
async function talkThenFinalize(page, text = '퇴근길 버스 정류장에서 민지가 혼잣말을 하는 영상. 대사는 「오늘도 수고했어」') {
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', text);
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
}

test('대화하는 동안 도우미는 말만 한다 — 카드 규칙이 없고, 답에 plan 이 와도 메이커 칸을 채우지 않는다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  const seen = await fake(page, { talk: [{ ...TALK, plan: { duration: '30s', ratio: '9:16', axes: { task: ['t2v'], duration: ['30s'] }, cuts: [{ scene: '정류장', dialog: '안녕' }] } }] });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  const before = await page.evaluate(() => ({ seconds: currentDurationPlan().seconds, ratio: document.getElementById('p_ratio').value, cuts: (contentInput.timeline || []).filter(c => c.scene || c.dialog).length }));
  await page.fill('#aiChatInput', '버스 정류장 이야기');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('퇴근길 버스 정류장 이야기로 갈게요');
  await page.waitForFunction(() => !AITabs.isBusy());
  const sys = seen.talk[0].messages[0].content;
  expect(sys).toContain('{"reply":"사용자에게 보일 한국어 답","suggestions":["답1","답2"]}');
  expect(sys).not.toMatch(/"plan"|plan\.|plan\.duration|plan\.total|축 메뉴|cuts\[\]/);
  for (const rule of ['역인터뷰', '초안 먼저', '토막 — 초 — 까닭', '1초에 한글 4자', '1초에 5단어', '질문은 한 번에 하나만', '이미 답한 것은 다시 묻지 않는다']) expect(sys).toContain(rule);
  expect(seen.talk[0].messages.at(-1).content).toContain('영상 도구: Happy Wan (한 번에 4~45초)');
  const after = await page.evaluate(() => ({ seconds: currentDurationPlan().seconds, ratio: document.getElementById('p_ratio').value, cuts: (contentInput.timeline || []).filter(c => c.scene || c.dialog).length, applied: document.querySelectorAll('#aiChatLog .ai-msg-applied').length }));
  expect(after).toEqual({ ...before, applied: 0 });
  await expect(page.locator('#aiChatSuggest .ai-chip')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('마무리: 스킬 전문 + 메이커 덧붙임 + 대화 전체로 초안을 쓰고, 한 번 다듬은 글이 프롬프트 칸에 · Settings 가 길이 · 비율을 맞춘다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  const seen = await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', `${BODY1} (refined)`)] });
  await talkThenFinalize(page);
  expect(seen.drafts).toHaveLength(1);
  expect(seen.refines).toHaveLength(1);
  expect(seen.tools).toBe(0);                              // 구성 AI(기획 카드 → 메이커 칸)는 부르지 않는다
  expect(seen.other).toEqual([]);                          // 기획 대조 · 이야기 글 같은 예전 길도 없다
  const draft = seen.drafts[0];
  expect(draft.response_format).toBeUndefined();          // 글로 답한다 (JSON 아님)
  const sys = draft.messages[0].content;
  expect(sys.startsWith(SKILL)).toBe(true);               // 스킬 전문 그대로
  expect(sys).toContain('MAKER ADDITIONS (the owner\'s decisions; they win over the skill where they differ)');
  expect(sys).toContain('Leave camera work, shot division, cuts and timing to the video model');
  expect(sys).toContain('as Name (language) [delivery]: "line"');
  expect(sys).toContain('With nothing said about people, they are Korean.');
  expect(sys).toContain('One generation is 4–45 seconds (Happy Wan)');
  expect(sys).toContain('Reference assets: the maker attaches the user\'s photos/videos/audio in this order: none');
  const user = draft.messages[1].content;
  expect(user).toContain('[User]\n퇴근길 버스 정류장에서 민지가 혼잣말을 하는 영상. 대사는 「오늘도 수고했어」');
  expect(user).toContain(`[Assistant]\n${TALK.reply}`);   // 도우미의 말도 (사용자가 고른 안을 알아보게)
  expect(user).toContain('VIDEO TOOL: Happy Wan (one generation 4–45 seconds)');
  expect(user).not.toContain('USER\'S SCREEN SETTINGS');  // 화면에서 바꾸지 않았으면 넘기지 않는다
  const refine = seen.refines[0];
  expect(refine.messages[0].content.startsWith(`${SKILL}\n\n=== MAKER ADDITIONS`)).toBe(true);
  for (const role of ['1. 이야기:', '2. 짜임·빠르기:', '3. 카메라:', '4. 그림·빛:', '5. 연기·동작:', '6. 소리·대사:', '7. 앞뒤:', 'as chief editor, refine the draft once', 'Write in English, dialogue in its original language.']) expect(refine.messages[0].content).toContain(role);
  expect(refine.messages[1].content).toContain('THIS IS PART 1 OF 1.');
  expect(refine.messages[1].content).toContain(`DRAFT PROMPT TO REFINE:\n${part(1, 12, '9:16', BODY1)}`);
  /* 프롬프트 칸 · 길이 · 비율 */
  const state = await page.evaluate(() => ({ text: lastPromptCn, out: document.getElementById('promptOut').textContent, seconds: currentDurationPlan().seconds, ratio: document.getElementById('p_ratio').value, memo: document.getElementById('formatMemo').innerText }));
  expect(state.text).toBe(`${BODY1} (refined)`);
  expect(state.out).toBe(state.text);
  expect(state.seconds).toBe(12);
  expect(state.ratio).toBe('9:16');
  expect(state.memo).toContain('공식 Happy Wan 프롬프트 스킬이 쓴 글');
  await expect(page.locator('#aiChatLog')).toContainText('공식 Happy Wan 프롬프트 스킬로 초안을 쓰고');
  await expect(page.locator('#storyMode')).toBeHidden();
  /* 대화 기록에 마지막 글과 편이 남는다 · 새로고침해도 그대로 */
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')));
  expect(saved.parts).toHaveLength(1);
  expect(saved.parts[0]).toMatchObject({ n: 1, seconds: 12, ratio: '9:16', prompt: `${BODY1} (refined)`, skill: true });
  expect(saved.plan).toBeNull();
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => ({ text: lastPromptCn, seconds: currentDurationPlan().seconds }))).toEqual({ text: `${BODY1} (refined)`, seconds: 12 });
  expect(errors).toEqual([]);
});

test('70초 영상은 45초 이하 두 편 — 편마다 다듬고(뒤 편은 앞 편 글을 받는다), 두 편 모두 영상 창 편 목록에 간다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, {
    drafts: [`${part(1, 45, '16:9', BODY1)}\n\n${part(2, 25, '16:9', BODY2)}`],
    refines: [part(1, 45, '16:9', `${BODY1} R1`), part(2, 25, '16:9', `${BODY2} R2`)]
  });
  await talkThenFinalize(page, '70초짜리로 만들어 줘. 대사는 「오늘도 수고했어」');
  expect(seen.refines).toHaveLength(2);
  expect(seen.refines[0].messages[1].content).toContain('THIS IS PART 1 OF 2.');
  expect(seen.refines[0].messages[1].content).not.toContain('PREVIOUS PART');
  expect(seen.refines[1].messages[1].content).toContain('THIS IS PART 2 OF 2.');
  expect(seen.refines[1].messages[1].content).toContain(`PREVIOUS PART'S FINAL PROMPT:\n${BODY1} R1`);
  expect(seen.refines[1].messages[1].content).toContain(`DRAFT PROMPT TO REFINE:\n${part(2, 25, '16:9', BODY2)}`);
  const plan = await page.evaluate(() => window.SeedanceVideoPlan());
  expect(plan.total).toBe(70);
  expect(plan.parts.map(p => ({ n: p.n, start: p.start, seconds: p.seconds, ratio: p.ratio, prompt: p.prompt, tool: p.tool })))
    .toEqual([{ n: 1, start: 0, seconds: 45, ratio: '16:9', prompt: `${BODY1} R1`, tool: 'happy_wan' }, { n: 2, start: 45, seconds: 25, ratio: '16:9', prompt: `${BODY2} R2`, tool: 'happy_wan' }]);
  expect(await page.evaluate(() => ({ text: lastPromptCn, seconds: currentDurationPlan().seconds }))).toEqual({ text: `${BODY1} R1`, seconds: 45 });
  await page.locator('#aiChatSuggest .ai-chip', { hasText: '📄 2편 보기' }).click();
  expect(await page.evaluate(() => ({ text: lastPromptCn, seconds: currentDurationPlan().seconds, shown: window.SeedanceVideoPlan().shown }))).toEqual({ text: `${BODY2} R2`, seconds: 25, shown: 2 });
  await expect(page.locator('#formatMemo')).toContainText('2편 중 2편');
});

test('사용자가 준 대사가 바뀌면 그 부름을 한 번 다시 하고, 그래도 바뀌면 글은 보이고 ⚠ 를 붙인다', async ({ page }) => {
  await openMaker(page);
  const altered = part(1, 12, '9:16', BODY1.replace('오늘도 수고했어', '오늘도 수고했어요'));
  const seen = await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [altered, altered] });
  await talkThenFinalize(page);
  expect(seen.drafts).toHaveLength(1);
  expect(seen.refines).toHaveLength(2);   // 한 번만 다시
  const retry = seen.refines[1].messages;
  expect(retry.at(-2)).toMatchObject({ role: 'assistant', content: altered });
  expect(retry.at(-1).content).toContain('The user\'s words "오늘도 수고했어" must stand letter for letter');
  await expect(page.locator('#aiChatLog')).toContainText('⚠ 하신 말 「오늘도 수고했어」이(가) 글자 그대로 들어가지 않았어요');
  expect(await page.evaluate(() => lastPromptCn)).toContain('오늘도 수고했어요');   // 몰래 예전 방식으로 바꾸지 않고 글은 보인다
  await expect(page.locator('#formatMemo .fm-red')).toContainText('하신 말 「오늘도 수고했어」');
});

test('샷 번호 · 초 구간 · 붙이지 않은 @ 재료는 코드가 잡아 한 번 다시 쓰게 하고, 고친 글을 쓴다', async ({ page }) => {
  await openMaker(page);
  const bad = part(1, 12, '9:16', `Shot 1 (0–4s): ${BODY1} @Image2 lights the room.`);
  const seen = await fake(page, { drafts: [bad, part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', `${BODY1} done`)] });
  await talkThenFinalize(page);
  expect(seen.drafts).toHaveLength(2);
  const asked = seen.drafts[1].messages.at(-1).content;
  expect(asked).toContain('take out shot numbers and time ranges in seconds');
  expect(asked).toContain('@Image2 is not attached (attached: none)');
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${BODY1} done`);
  await expect(page.locator('#aiChatLog')).not.toContainText('⚠ 확인해 주세요');
});

test('형식이 두 번 다 틀리면(45초 넘는 편) 멈추고 한국어로 알린다 — 편도 프롬프트도 만들지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { drafts: [part(1, 70, '16:9', BODY1), part(1, 70, '16:9', BODY1)] });
  await talkThenFinalize(page);
  expect(seen.drafts).toHaveLength(2);
  expect(seen.drafts[1].messages.at(-1).content).toContain('Split the film into parts of at most 45 seconds.');
  expect(seen.refines).toHaveLength(0);
  await expect(page.locator('#aiStatus')).toContainText('AI 답의 형식이 맞지 않아 프롬프트를 쓰지 못했어요');
  expect(await page.evaluate(() => window.SeedanceVideoPlan())).toBeNull();
});

test('스킬 파일을 못 읽으면 아무것도 보내지 않고 한국어로 알린다 (예전 방식으로 대신 쓰지 않는다)', async ({ page }) => {
  await openMaker(page, { skill: false });
  await page.route('**/skills/happywan-pe/SKILL.en.md', route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }));
  const seen = await fake(page);
  await talkThenFinalize(page);
  expect(seen.talk).toHaveLength(1);
  expect(seen.drafts).toHaveLength(0);
  expect(seen.refines).toHaveLength(0);
  expect(seen.tools).toBe(0);
  expect(seen.other).toEqual([]);
  await expect(page.locator('#aiStatus')).toContainText('공식 프롬프트 스킬 파일(skills/happywan-pe/SKILL.en.md)을 불러오지 못해');
  await expect(page.locator('#aiChatLog')).toContainText('⚠ 공식 프롬프트 스킬 파일');
  expect(await page.evaluate(() => window.SeedanceVideoPlan())).toBeNull();
});

test('붙인 사진과 화면에서 바꾼 길이 · 비율은 마무리에 넘기고, 사진 수만큼만 @Image 를 쓸 수 있다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { talk: [TALK], drafts: [part(1, 20, '1:1', `${BODY1} @Image1 is the bus stop sign.`)], refines: [part(1, 20, '1:1', `${BODY1} @Image1 sign.`)] });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#aiChatFile', { name: 'sign.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('#aiChatAttachList .ai-thumb')).toHaveCount(1);
  await page.fill('#aiChatInput', '이 정류장 표지판으로');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.evaluate(() => { setMakerRatio('1:1'); setMakerDurationSeconds(18); });
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  const sys = seen.drafts[0].messages[0].content, user = seen.drafts[0].messages[1].content;
  expect(sys).toContain('in this order: @Image1 = photo 1 of the conversation (사진1)');
  expect(user).toContain('[User]\n(사진1 첨부)\n이 정류장 표지판으로');
  expect(user).toContain('USER\'S SCREEN SETTINGS (the user set these in the maker): length 18 seconds, aspect ratio 1:1');
  expect(seen.drafts).toHaveLength(1);   // @Image1 은 붙인 사진이라 다시 쓰지 않는다
  expect(await page.evaluate(() => lastPromptCn)).toContain('@Image1 sign.');
});

test('새 대화 · 로그아웃은 마무리한 편과 글을 비운다', async ({ page }) => {
  await openMaker(page);
  await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)] });
  await talkThenFinalize(page);
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
  page.once('dialog', dialog => dialog.accept());
  await page.click('#aiChatResetBtn');
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => ({ plan: window.SeedanceVideoPlan(), text: lastPromptCn.includes('오늘도 수고했어'), saved: localStorage.getItem('seedanceChatSession') }))).toEqual({ plan: null, text: false, saved: null });
});

test('「마무리」를 글로 쳐도 버튼과 같다 · 마무리한 뒤 대화로 고쳐도 몰래 다시 쓰지 않고 「🎬 마무리」를 다시 누르라고 한다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { talk: [TALK, { reply: '바닷가로 바꿀게요. 다 정해지면 마무리를 다시 눌러 주세요.', suggestions: [] }], drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)] });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장 이야기');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.fill('#aiChatInput', '마무리해줘');
  await page.click('#aiChatSendBtn');
  await expect.poll(() => seen.refines.length).toBe(1);
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(seen.talk).toHaveLength(1);                       // 대화로 보내지 않았다
  await page.fill('#aiChatInput', '장소를 바닷가로 바꿔 줘');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('바닷가로 바꿀게요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(seen.drafts).toHaveLength(1);                     // 다시 쓰지 않는다
  await expect(page.locator('#aiStatus')).toContainText('「🎬 마무리」를 다시 누르세요');
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
});
