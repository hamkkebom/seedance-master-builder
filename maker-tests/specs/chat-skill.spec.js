import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMaker, collectErrors, SKILL_FILE, chooseCardChat } from './helpers.js';

/*
 * 「💬 글로 시작」 (2026-12-19 사용자 결정): 숨은 기획 카드 없이 대화는 말만 하고, 「🎬 마무리」에서 공식 Happy Wan 프롬프트 스킬이 쓴다.
 *   ① 스킬 초안 (시스템 = SKILL.en.md 전문 + 메이커 덧붙임, 사용자 = 대화 전체) → ② 편마다 일곱 역할로 한 번 다듬기
 *   코드 점검: 편 형식 · 4~45초 · 화면 비율 · 사용자가 준 대사 · 샷/초 구간 · 붙이지 않은 @ — 걸리면 한 번 다시, 그래도면 ⚠ 를 보인다
 * DeepSeek 는 가짜 답으로만 (진짜 AI · 유료 서비스를 부르지 않는다)
 */
const SKILL = readFileSync(SKILL_FILE, 'utf8');
test.describe.configure({ timeout: 60000 });   // 스킬 글(약 58KB)을 실은 요청이 여러 번 오간다
const TALK = { reply: '좋아요. 퇴근길 버스 정류장 이야기로 갈게요. 길이는 70초를 권해요.', suggestions: ['좋아', '더 짧게'] };
const part = (n, seconds, ratio, body) => `=== Part ${n} ===\nSettings: ${seconds}s, ${ratio}\n${body}`;
const BODY1 = 'A rainy bus stop at night in Seoul. Minji (Korean) [tired but warm; slow; soft]: "오늘도 수고했어" The bus arrives.';
const BODY2 = 'Continuing from the bus doors opening, Minji steps inside and sits by the window as the city lights pass.';

/* 가짜 DeepSeek: 대화 · 스킬 초안 · 다듬기를 system 글로 나눠 순서대로 답한다. 받은 요청은 seen 에 */
async function fake(page, { talk = [TALK], drafts = [], refines = [], writes = [], checks = [], delay = 0 } = {}) {
  const seen = { talk: [], drafts: [], refines: [], writes: [], checks: [], camera: [], other: [], tools: 0 };
  const handler = async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(((body.messages || []).find(m => m.role === 'system') || {}).content || '');
    const send = async content => { if (delay && !sys.startsWith('너는 영상 프롬프트 메이커의')) await new Promise(done => setTimeout(done, delay)); try { await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } }] }) }); } catch (error) { seen.aborted = (seen.aborted || 0) + 1; } };
    if (body.tools) { seen.tools++; return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }); }
    if (sys.startsWith('너는 영상 프롬프트 메이커의 영상 기획 파트너다')) { seen.talk.push(body); return send(talk[Math.min(seen.talk.length, talk.length) - 1]); }
    /* 마지막 확인 — 답을 따로 주지 않으면 고칠 것 없이 그대로 돌려준다. MAGI-2 의 검사는 writes 의 차례에 넣는다 (아래 MAGI-2 시험들) */
    if (sys.includes('=== CHECK PASS ===') && !sys.startsWith('Write one ready-to-use MAGI-2')) { seen.checks.push(body); return send(checks.length ? checks[Math.min(seen.checks.length, checks.length) - 1] : String(body.messages[1].content).split('DRAFT PROMPT TO CHECK:\n')[1]); }
    if (sys.startsWith(SKILL.slice(0, 200)) && sys.includes('Work as this official skill says')) { seen.refines.push(body); return send(refines[Math.min(seen.refines.length, refines.length) - 1]); }
    if (sys.startsWith(SKILL.slice(0, 200))) { seen.drafts.push(body); return send(drafts[Math.min(seen.drafts.length, drafts.length) - 1]); }
    if (sys.startsWith('Write one ready-to-use ')) { seen.writes.push(body); return send(writes[Math.min(seen.writes.length, writes.length) - 1]); }   // Happy Wan 밖의 도구: 그 도구의 공식 쓰는 법으로 한 번
    if (sys.startsWith('You help plan a short film')) { seen.camera.push(body); return send('{}'); }   // 글을 쓰기 전 카메라 구도 추천 — 파일로 연 페이지에서는 부르지 않는다 (camera-presets.spec.js)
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
  expect(sys).toContain('[출력] 사용자에게 보일 한국어 답을 보통 글로만 쓴다(JSON·코드 블록 금지)');
  expect(sys).toContain('맨 마지막 줄에 「▶ 답1 | 답2 | 답3」 꼴 한 줄로 적는다');
  expect(seen.talk[0].response_format).toBeUndefined();   // 보통 글로 묻는다 (아래 「보통 글로」 시험)
  expect(sys).not.toMatch(/"plan"|plan\.|plan\.duration|plan\.total|축 메뉴|cuts\[\]/);
  for (const rule of ['역인터뷰', '초안 먼저', '토막 — 초 — 까닭', '1초에 한글 4자', '1초에 5단어', '질문은 한 번에 하나만', '이미 답한 것은 다시 묻지 않는다']) expect(sys).toContain(rule);
  expect(seen.talk[0].messages.at(-1).content).toContain('영상 도구: Happy Wan (한 번에 4~45초)');
  const after = await page.evaluate(() => ({ seconds: currentDurationPlan().seconds, ratio: document.getElementById('p_ratio').value, cuts: (contentInput.timeline || []).filter(c => c.scene || c.dialog).length, applied: document.querySelectorAll('#aiChatLog .ai-msg-applied').length }));
  expect(after).toEqual({ ...before, applied: 0 });
  await expect(page.locator('#aiChatSuggest .ai-chip')).toHaveCount(2);
  expect(errors).toEqual([]);
});

/* 2026-12-25: 대화를 JSON 모드로 물으면 두 번째 말부터 첫 답이 거의 매번 공백이었다 (실제 시험 6번 중 5번). 보통 글로 묻고, 빠른 답은 맨 끝 ▶ 줄로 받는다 */
async function say(page, text) {
  await page.fill('#aiChatInput', text);
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
}
test('대화는 보통 글로 묻고 받는다 — 맨 끝 ▶ 줄은 빠른 답 단추가 되고, 앞 답도 그 꼴 그대로 다시 보낸다 (JSON 모드 없음)', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  const seen = await fake(page, { talk: [
    '서두르지 않으려면 36초쯤 필요해요.\n▶ 표시는 본문에도 쓸 수 있어요.\n\n늘릴까요, 줄일까요?\n\n▶ 36초로 늘리기 | 30초로 줄이기｜네가 정해 줘',
    '[정한 것] 36초로 갈게요.',
    { ...TALK, suggestions: ['JSON 으로 온 답도 읽는다'] }
  ] });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await say(page, '버스 정류장 이야기 30초');
  const bubble = page.locator('#aiChatLog .ai-msg.assistant').last(), chips = page.locator('#aiChatSuggest .ai-chip');
  await expect(bubble).toContainText('늘릴까요, 줄일까요?');
  await expect(bubble).toContainText('▶ 표시는 본문에도 쓸 수 있어요.');   // 가운데 줄은 그대로 — 맨 끝 줄만 단추가 된다
  await expect(bubble).not.toContainText('36초로 늘리기');
  await expect(chips).toHaveText(['36초로 늘리기', '30초로 줄이기', '네가 정해 줘']);
  await chips.first().click();                                             // 빠른 답을 누르면 그대로 보낸다
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(seen.talk).toHaveLength(2);
  expect(seen.talk[1].messages.at(-1).content).toContain('36초로 늘리기');
  expect(seen.talk[1].messages.at(-2)).toEqual({ role: 'assistant', content: '서두르지 않으려면 36초쯤 필요해요.\n▶ 표시는 본문에도 쓸 수 있어요.\n\n늘릴까요, 줄일까요?\n▶ 36초로 늘리기 | 30초로 줄이기 | 네가 정해 줘' });
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('[정한 것] 36초로 갈게요.');   // 「[」로 시작해도 깨진 JSON 이 아니다 — 다시 묻지 않는다
  await expect(chips).toHaveCount(0);
  await say(page, '좋아');
  expect(seen.talk).toHaveLength(3);
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('퇴근길 버스 정류장 이야기로 갈게요');
  await expect(chips).toHaveText(['JSON 으로 온 답도 읽는다']);
  for (const body of seen.talk) { expect(body.response_format).toBeUndefined(); expect(body.reasoning_effort).toBe('high'); }
  expect(JSON.stringify(seen.talk[2].messages)).not.toContain('\\"reply\\"');
  expect(errors).toEqual([]);
});

test('▶ 를 글머리로 쓴 이야기 토막은 글에 남는다 — 단추가 되는 것은 맨 끝의 「▶ 답1 | 답2」 한 줄뿐이고, 글로 쓰는 AI 도 토막을 본다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { talk: ['초안이에요.\n▶ 민지가 빈 정류장에 앉는다 — 3초\n▶ 가로등이 꺼진다 — 2초\n▶ 민지가 웃는다 — 3초\n\n▶️ 좋아 | 더 짧게'], drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)] });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await say(page, '버스 정류장 이야기. 대사는 「오늘도 수고했어」');
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('가로등이 꺼진다 — 2초');
  await expect(page.locator('#aiChatSuggest .ai-chip')).toHaveText(['좋아', '더 짧게']);
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.drafts[0].messages[1].content).toContain('▶ 가로등이 꺼진다 — 2초');
  expect(await page.evaluate(texts => texts.map(text => { const read = window.SeedanceChatSkill.__test.plain(text); return [read.text, read.chips]; }), [
    '늘릴까요?\n**▶ 43초로 늘릴게 | 30초로 두고 줄일래**', '늘릴까요?\n「▶ 43초로 늘릴게 | 30초로 둘게」', '늘릴까요?\n▶ 60초(두 편)로 늘리기 | 43초 (추천)',
    '어느 쪽이 좋을까요?\n▶ 가안 | 나안\n\n편하게 말씀해 주세요.', '늘릴까요?\n▶ 43초로 늘릴게\n▶ 30초로 둘게',
    '정했어요.\n▶ 「🎬 마무리」를 누르면 프롬프트를 써요', '{제목}은 나중에 정해요.', '비율은 9:16 | 16:9 중에서요.', '▶ 첫 장면 | 5초\n▶ 둘째 | 4초'
  ])).toEqual([
    ['늘릴까요?', ['43초로 늘릴게', '30초로 두고 줄일래']], ['늘릴까요?', ['43초로 늘릴게', '30초로 둘게']], ['늘릴까요?', ['60초(두 편)로 늘리기', '43초 (추천)']],
    ['어느 쪽이 좋을까요?\n\n편하게 말씀해 주세요.', ['가안', '나안']], ['늘릴까요?\n▶ 43초로 늘릴게\n▶ 30초로 둘게', ['43초로 늘릴게', '30초로 둘게']],
    ['정했어요.\n▶ 「🎬 마무리」를 누르면 프롬프트를 써요', []], ['{제목}은 나중에 정해요.', []], ['비율은 9:16 | 16:9 중에서요.', []], ['▶ 첫 장면 | 5초\n▶ 둘째 | 4초', []]
  ]);
});

test('대화: 빈 답이나 깨진 답은 한 번 더 묻고, 마무리 요약의 메이커 단추는 AI 에게 빠른 답으로 보내지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { talk: [' \n ', '좋아요. 정류장 이야기로 갈게요.\n▶ 좋아 | 더 짧게', '{"reply":"잘린', '다시 받은 답이에요.'], drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)] });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await say(page, '버스 정류장에서 민지가 혼잣말을 하는 영상. 대사는 「오늘도 수고했어」');
  expect(seen.talk).toHaveLength(2);
  await expect(page.locator('#aiChatSuggest .ai-chip')).toHaveText(['좋아', '더 짧게']);
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  await expect(page.locator('#aiChatSuggest .ai-chip', { hasText: '프롬프트 복사' })).toBeVisible();
  await say(page, '비를 눈으로 바꿔 줘');
  expect(seen.talk).toHaveLength(4);                                        // 깨진 JSON 한 번 + 다시 물은 답
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('다시 받은 답이에요.');
  await expect(page.locator('#aiChatLog')).not.toContainText('잘린');
  const sent = JSON.stringify(seen.talk[3].messages.slice(1));
  expect(sent).toContain('▶ 좋아 | 더 짧게');
  for (const own of ['📋 프롬프트 복사', '🎞 바로 영상 만들기', '바꾸고 싶은 게 있어']) expect(sent).not.toContain(own);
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
  expect(seen.camera).toHaveLength(0);                    // 파일로 연 페이지: 카메라 구도는 추천하지 않고 바로 쓴다
  expect([seen.drafts[0], seen.refines[0], seen.checks[0]].map(body => body.reasoning_effort)).toEqual(['max', 'max', 'high']);   // 쓰기는 가장 깊게, 마지막 확인은 서버 한계(385초) 안에서
  const draft = seen.drafts[0];
  expect(draft.response_format).toBeUndefined();          // 글로 답한다 (JSON 아님)
  const sys = draft.messages[0].content;
  expect(sys.startsWith(SKILL)).toBe(true);               // 스킬 전문 그대로
  expect(sys).toContain('MAKER ADDITIONS (the owner\'s decisions; they win over the skill where they differ)');
  expect(sys).toContain('Leave camera work, shot division, cuts and timing to the video model');
  expect(sys).toContain('as Name (language) [delivery]: "line"');
  expect(sys).toContain('With nothing said about people, they are Korean. The video model cannot know that, so write it');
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
  expect(retry.at(-1).content).toContain('The user\'s line "오늘도 수고했어" must stand letter for letter');
  await expect(page.locator('#aiChatLog')).toContainText('⚠ 하신 대사 「오늘도 수고했어」이(가) 글자 그대로 들어가지 않았어요');
  expect(await page.evaluate(() => lastPromptCn)).toContain('오늘도 수고했어요');   // 몰래 예전 방식으로 바꾸지 않고 글은 보인다
  await expect(page.locator('#formatMemo .fm-red')).toContainText('하신 대사 「오늘도 수고했어」');
});

test('샷 번호 · 초 구간 · 붙이지 않은 @ 재료는 코드가 잡아 한 번 다시 쓰게 하고, 고친 글을 쓴다', async ({ page }) => {
  await openMaker(page);
  const bad = part(1, 12, '9:16', `Shot 1 (0–4s): ${BODY1} @Image2 lights the room.`);
  const seen = await fake(page, { drafts: [bad, part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', `${BODY1} done`)] });
  await talkThenFinalize(page);
  expect(seen.drafts.map(body => body.reasoning_effort)).toEqual(['max', 'high']);   // 걸린 곳만 고치는 두 번째는 덜 깊게
  const asked = seen.drafts[1].messages.at(-1).content;
  expect(asked).toContain('take out shot numbers and the times in seconds that the user did not give');
  expect(asked).toContain('@Image2 is not attached (attached: none)');
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${BODY1} done`);
  await expect(page.locator('#aiChatLog')).not.toContainText('⚠ 확인해 주세요');
});

test('오래 생각하다 서버 한계(6분)에 걸리면 조금 짧게 생각하고 한 번 더 쓴다 — 다른 오류는 되풀이하지 않는다', async ({ page }) => {
  await openMaker(page);
  await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', `${BODY1} done`)] });
  const asked = [];
  let status = 504;
  await page.route('https://api.deepseek.com/**', async route => {
    const body = route.request().postDataJSON(), sys = String(body.messages[0].content);
    const step = sys.includes('=== CHECK PASS ===') ? 'check' : sys.includes('Work as this official skill says') ? 'refine' : sys.startsWith(SKILL.slice(0, 200)) ? 'draft' : '';
    if (step) asked.push(`${step} ${body.reasoning_effort}`);
    /* 중계 서버는 이미 200 으로 답을 시작했으므로 실패를 본문에 적는다 (supabase/functions/seedance-maker/slow.ts) */
    if (step === 'draft' && body.reasoning_effort === 'max') return route.fulfill({ status: 200, contentType: 'application/json', body: `   ${JSON.stringify({ error: { message: '답이 6분 넘게 걸려 서버가 더 기다릴 수 없어요. 다시 보내 주세요.', status } })}` });
    return route.fallback();
  });
  await talkThenFinalize(page);
  expect(asked).toEqual(['draft max', 'draft high', 'refine high', 'check high']);   // 한 번 걸렸으면 남은 글도 조금 짧게 — 또 6분을 기다리게 하지 않는다
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${BODY1} done`);
  await expect(page.locator('#aiChatLog')).not.toContainText('⚠ 확인해 주세요');
  status = 402;
  asked.length = 0;
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(asked).toEqual(['draft max']);
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${BODY1} done`);   // 앞서 쓴 글은 그대로
});

test('다듬기를 끝내 마치지 못해도 쓴 글은 버리지 않는다 — 건너뛰었다고 알리고, 뒤 편은 조금 짧게 생각한다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { drafts: [`${part(1, 45, '16:9', BODY1)}\n\n${part(2, 25, '16:9', BODY2)}`], refines: [part(2, 25, '16:9', `${BODY2} R2`)] });
  const asked = [];
  await page.route('https://api.deepseek.com/**', async route => {
    const body = route.request().postDataJSON();
    if (!String(body.messages[0].content).includes('Work as this official skill says')) return route.fallback();
    asked.push(body.reasoning_effort);
    if (body.messages[1].content.includes('THIS IS PART 1 OF 2.')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ error: { message: '답이 6분 넘게 걸려 서버가 더 기다릴 수 없어요.', status: 504 } }) });
    return route.fallback();
  });
  await talkThenFinalize(page, '70초짜리로 만들어 줘. 대사는 「오늘도 수고했어」');
  expect(seen.drafts.map(body => body.reasoning_effort)).toEqual(['high']);   // 여러 편을 한 번에 쓰는 첫 글은 서버 한계에 걸리기 쉽다
  expect(asked).toEqual(['max', 'high', 'high']);
  expect((await page.evaluate(() => window.SeedanceVideoPlan())).parts.map(p => p.prompt)).toEqual([BODY1, `${BODY2} R2`]);
  expect(seen.checks).toHaveLength(1);
  await expect(page.locator('#aiChatLog')).toContainText('1편: 다듬는 단계를 마치지 못해 건너뛰었어요');
  await expect(page.locator('#aiChatLog')).not.toContainText('2편: 다듬는 단계');
});

test('다듬다가 잔액이 떨어지면(402) 쓴 글은 남기고 남은 단계를 부르지 않는다 — 까닭도 알린다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { drafts: [`${part(1, 45, '16:9', BODY1)}\n\n${part(2, 25, '16:9', BODY2)}`] });
  let asked = 0;
  await page.route('https://api.deepseek.com/**', async route => {
    if (!String(route.request().postDataJSON().messages[0].content).includes('Work as this official skill says')) return route.fallback();
    asked++;
    return route.fulfill({ status: 402, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Insufficient Balance' } }) });
  });
  await talkThenFinalize(page, '70초짜리로 만들어 줘. 대사는 「오늘도 수고했어」');
  expect(asked).toBe(1);
  expect(seen.checks).toHaveLength(0);
  expect((await page.evaluate(() => window.SeedanceVideoPlan())).parts.map(p => p.prompt)).toEqual([BODY1, BODY2]);
  await expect(page.locator('#aiChatLog')).toContainText('다듬는 단계를 마치지 못해 건너뛰었어요');
  await expect(page.locator('#aiChatLog')).toContainText('초안을 썼어요 (다듬기는 마치지 못했어요)');
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts.flatMap(p => p.warn || []).join('\n') + document.getElementById('formatMemo').textContent)).not.toMatch(/와 달리 모두|2편: 하신 대사/);   // 건너뛴 편을 영상 전체로 보고 틀린 ⚠ 를 붙이지 않는다
});

test('분으로 말한 긴 영상(「1분 영상」)도 여러 편이다 — 첫 글을 max 로 부르지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { drafts: [`${part(1, 30, '16:9', BODY1)}\n\n${part(2, 30, '16:9', BODY2)}`], refines: [part(1, 30, '16:9', BODY1), part(2, 30, '16:9', BODY2)] });
  await talkThenFinalize(page, '1분 영상 만들어줘. 대사는 「오늘도 수고했어」');
  expect(seen.drafts.map(body => body.reasoning_effort)).toEqual(['high']);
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
  await openMaker(page);
  await page.evaluate(() => { window.__skillMissing = true; });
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

test('붙인 사진과 화면에서 고른 길이 · 비율(대화를 열기 전에 고른 것도)은 마무리에 넘기고, 사진 수만큼만 @Image 를 쓸 수 있다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { talk: [TALK], drafts: [part(1, 18, '1:1', `${BODY1} @Image1 is the bus stop sign.`)], refines: [part(1, 18, '1:1', `${BODY1} @Image1 sign.`)] });
  /* 대화를 열기 전에 화면에서 고른다 (사용자가 손으로) */
  await page.locator('#p_ratio').evaluate(select => { select.value = '1:1'; select.dispatchEvent(new Event('change', { bubbles: true })); });   // 접힌 파라미터 칸의 선택 (사용자가 고른 것과 같은 알림)
  await page.evaluate(() => toggleOpt('duration', 'custom'));
  await page.locator('#durCustomInput').evaluate(input => { input.value = '18'; input.dispatchEvent(new Event('change', { bubbles: true })); });   // 직접 입력 칸에 18초
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#aiChatFile', { name: 'sign.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('#aiChatAttachList .ai-thumb')).toHaveCount(1);
  await page.fill('#aiChatInput', '이 정류장 표지판으로');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  const sys = seen.drafts[0].messages[0].content, user = seen.drafts[0].messages[1].content;
  expect(sys).toContain('in this order: @Image1 = photo 1 of the conversation (사진1)');
  expect(user).toContain('[User]\n(사진1 첨부)\n이 정류장 표지판으로');
  expect(user).toContain('USER\'S SCREEN SETTINGS (the user chose these in the maker and has not changed them in the talk since; keep them — if the user\'s later chat words ask for something else, the later words win): length 18 seconds (the whole film), aspect ratio 1:1');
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

/* ===== 2026-12-22 검토 반영 ===== */
/* 2026-12-22 사용자 결정 「지금 고치기」: Seedance 2.5 는 단계(阶段)로 쓰고, 공식 권장 500자를 넘으면 알리기만 한다. MAGI-2 는 그대로 */
const ZH_LONG = `阶段一：${'雨夜的公交站里她慢慢抬头。'.repeat(45)}结束时：她在微笑。台词语言：韩语，她轻声说：{오늘도 수고했어}`;
for (const [tool, name, body, staged, told] of [
  ['seedance_2_5', '긴 글', ZH_LONG, true, true],
  ['seedance_2_5', '짧은 글', '阶段一：首尔夜晚的公交站，她坐下。结束时：她低着头。台词语言：韩语，她说：{오늘도 수고했어}', true, false],
  ['magi_2', '긴 글', ZH_LONG, false, false]
]) {
  test(`단계 쓰기 · 권장 500자 (${tool} · ${name}): Seedance 2.5 에만 말하고, 넘으면 다시 쓰지 않고 알리기만 한다`, async ({ page }) => {
    await openMaker(page);
    const seen = await fake(page, { writes: [part(1, 12, '9:16', body)] });
    await page.evaluate(id => { setMakerTool(id, { source: 'picker', persist: false }); AITabs.select('chat'); }, tool);
    await page.fill('#aiChatInput', '퇴근길 정류장 영상. 대사는 「오늘도 수고했어」');
    await page.click('#aiChatSendBtn');
    await page.waitForTimeout(150);
    await page.waitForFunction(() => !AITabs.isBusy());
    await page.click('#aiChatFinalizeBtn');
    await expect.poll(() => seen.writes.length).toBeGreaterThan(0);
    await page.waitForFunction(() => !AITabs.isBusy());
    if (staged) {
      expect(await page.evaluate(() => lastPromptCn)).toBe(body);
      expect(seen.writes).toHaveLength(1);   // 길다고 다시 쓰게 하지 않는다
    }
    const sys = seen.writes[0].messages[0].content;
    expect(sys.includes('阶段一')).toBe(staged);
    expect(sys.includes('at most 500 Chinese characters')).toBe(staged);
    const log = await page.locator('#aiChatLog').innerText();
    expect(log.includes('공식 권장은 500자 안이에요 (대사 · 문장부호까지 센 수)')).toBe(told);
    if (staged) expect(log).not.toContain('⚠ 확인해 주세요');
  });
}
/* 2026-12-22 사용자 결정: 「글로 시작」은 어느 영상 도구든 카드 없이 — 대화 전체 + 그 도구의 공식 쓰는 법으로 한 번 쓰고, 그 글을 그대로 */
const ZH = '首尔夜晚的公交站，敏智疲惫地坐在长椅上。台词语言：韩语，自然的首尔口音，她轻声说：{오늘도 수고했어}<公交车驶来的刹车声>。';
/* MAGI-2 (2026-12-22): 시간 구간 · 따옴표 대사 · 다 쓴 뒤 한 번 검사 */
const magiBody = (end = '12.0', ratio = '9:16', line = '오늘도 수고했어') => `【整体内容】\n${parseFloat(end)}秒，${ratio}，写实电影质感。首尔夜晚的公交站，敏智独自坐在长椅上，公交车进站后她站起来。\n【画面过程】\n0.0—6.0秒\n敏智低头坐着，用韩语轻声说：“${line}”。\n6.0—${end}秒\n公交车从左侧驶来停下，车门打开，她站起来。\n【声音】\n6.0秒起刹车声由远到近。`;
const MUSE = 'A rainy bus stop at night in Seoul. Minji says in Korean, tired and warm: "오늘도 수고했어". Sound: the bus brakes as it arrives.';
for (const [tool, name, body, lang, frame, rule] of [
  ['seedance_2_5', 'Seedance 2.5', ZH, 'zh', 'Write one ready-to-use Seedance 2.5 video prompt in Simplified Chinese', '[영상 도구: Seedance 2.5] 한 편은 4~30초로'],
  ['magi_2', 'MAGI-2', magiBody(), 'zh', 'Write one ready-to-use MAGI-2 video prompt in Simplified Chinese natural sentences', '[영상 도구: MAGI-2] 한 편은 4~30초로'],
  ['muse_video_2_0', 'Muse Video 2', MUSE, 'en', 'Write one ready-to-use Muse Video 2 prompt in English', '[Muse Video 2 공식 가이드대로 기획]']
]) {
  test(`${name}: 「글로 시작」 마무리는 그 도구의 공식 쓰는 법으로 한 번 쓰고 그 글을 그대로 — 카드 · 스킬 · 다듬기 없음`, async ({ page }) => {
    const errors = collectErrors(page);
    await openMaker(page);
    const seen = await fake(page, { writes: [part(1, 12, '9:16', body)] });
    await page.evaluate(id => { setMakerTool(id, { source: 'picker', persist: false }); AITabs.select('chat'); }, tool);
    await page.evaluate(() => { window.SeedancePartChain = Object.assign({}, window.SeedancePartChain, { extend: () => true }); });   // 이어 만들 수 있는 연결인 척
    await page.fill('#aiChatInput', '퇴근길 버스 정류장에서 민지가 혼잣말을 하는 영상. 대사는 「오늘도 수고했어」');
    await page.click('#aiChatSendBtn');
    await page.waitForTimeout(150);
    await page.waitForFunction(() => !AITabs.isBusy());
    expect(seen.talk[0].messages.at(-1).content).toContain(`영상 도구: ${name} (한 번에 4~30초)`);
    await page.click('#aiChatFinalizeBtn');
    await page.waitForTimeout(150);
    await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
    expect(seen.writes).toHaveLength(tool === 'magi_2' ? 2 : 1);   // MAGI-2 는 다 쓴 글을 한 번 검사한다
    expect(seen.checks).toHaveLength(tool === 'magi_2' ? 0 : 1);   // 다른 도구도 마지막에 한 번 확인한다 (2026-12-22 「다섯 가지 고쳐」)
    expect(seen.drafts.length + seen.refines.length + seen.tools + seen.other.length).toBe(0);
    const sys = seen.writes[0].messages[0].content, user = seen.writes[0].messages[1].content;
    expect(sys.startsWith(frame)).toBe(true);
    expect(sys).toContain(rule);   // 메이커가 공식 가이드에서 옮긴 그 도구의 규칙 조각 (TOOL_RULES)
    expect(sys).toContain(`One generation is 4–30 seconds (${name});`);
    expect(sys).toContain('=== MAKER ADDITIONS');
    expect(sys.includes('40 seconds = 30 + 10')).toBe(tool === 'muse_video_2_0');   // 긴 첫 편 + 8~10초는 Muse 만
    if (tool === 'muse_video_2_0') { expect(sys).toContain('a prompt is at most 32,000 characters'); expect(sys).toContain('as Name says in <language>'); }
    else if (tool === 'magi_2') {
      expect(sys).toContain('a prompt is at most 15,000 characters'); expect(sys).toContain('inside quotation marks “ ”'); expect(sys).not.toContain('inside {}');
      expect(sys).toContain('write the time segments'); expect(sys).not.toContain('Write no seconds');
      expect(sys).not.toContain('=== CHECK PASS ===');
      expect(seen.writes[1].messages[0].content).toContain('=== CHECK PASS ===');
      expect(seen.writes[1].messages[1].content).toContain(`DRAFT PROMPT TO CHECK:\n=== Part 1 ===\nSettings: 12s, 9:16\n${body}`);
    } else { expect(sys).toContain('no seconds or time ranges of your own'); expect(sys).toContain('inside {}'); expect(sys).not.toContain('at most 25,000'); }
    expect(user).toContain(`VIDEO TOOL: ${name} (one generation 4–30 seconds)`);
    const out = await page.evaluate(() => ({ text: lastPromptCn, tool: lastPromptTool, plan: window.SeedanceVideoPlan(), memo: document.getElementById('formatMemo').textContent, meta: document.getElementById('metaBar').textContent, en: !!(window.SeedanceSkillText && window.SeedanceSkillText(lastPromptCn)) }));
    expect(out.text).toBe(body);
    expect(out.tool).toBe(tool);
    expect(out.plan.parts.map(p => [p.seconds, p.ratio, p.skill, p.lang, p.tool])).toEqual([[12, '9:16', true, lang, tool]]);
    expect(out.memo).toContain(`${name} 공식 쓰는 법대로 쓴 글이에요`);
    expect(out.meta).toContain(`${name} — 「💬 글로 시작」 대화로 쓴 글`);
    expect(out.meta).not.toContain('운경');
    expect(out.en).toBe(lang === 'en');
    await expect(page.locator('#aiChatLog')).toContainText(`🎬 대화로 ${name} 프롬프트를 썼어요`);
    await expect(page.locator('#aiStatus')).toContainText('프롬프트를 썼어요');
    expect(errors).toEqual([]);
  });
}

/* MAGI-2 마무리 한 번: 답을 차례로 주고 결과를 본다 */
async function magiFinalize(page, writes, say = '버스 정류장. 대사는 「오늘도 수고했어」') {
  await openMaker(page);
  const seen = await fake(page, { writes });
  await page.evaluate(() => { setMakerTool('magi_2', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', say);
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  return { seen, out: await page.evaluate(() => ({ text: lastPromptCn, memo: document.getElementById('formatMemo').textContent, log: document.getElementById('aiChatLog').textContent })) };
}
test('MAGI-2: 검사에서 고친 글이 프롬프트가 된다 · 대사는 따옴표로 읽어 시간을 잰다', async ({ page }) => {
  const fixed = magiBody().replace('她站起来。\n【声音】', '她抬头看车，再站起来。\n【声音】');
  const { seen, out } = await magiFinalize(page, [part(1, 12, '9:16', magiBody()), part(1, 12, '9:16', fixed)]);
  expect(seen.writes).toHaveLength(2);
  expect(out.text).toBe(fixed);
  expect(out.log).toContain('MAGI-2 공식 쓰는 법대로 쓰고, 한 번 검사해서 고쳤어요');
  expect(out.log).not.toContain('⚠');
  const note = await page.evaluate(() => ['她用韩语轻声说：“가나다라마바사아자차카타파하가나다라마바사아자차카타파하”。', '街道旁，她问了一句，牌子上写着“가나다라마바사아자차카타파하가나다라마바사아자차카타파하”。'].map(text => window.SeedanceChatSkill.__test.speechNote(text, 4, true)));
  expect(note[0]).not.toBe('');
  expect(note[1]).toBe('');   // 화면 글자는 대사가 아니다
});
test('MAGI-2: 시간 구간이 비거나 샷 번호가 있으면 한 번 다시', async ({ page }) => {
  const gap = magiBody().replace('6.0—12.0秒', '镜头2\n7.0—12.0秒');
  const { seen, out } = await magiFinalize(page, [part(1, 12, '9:16', gap), part(1, 12, '9:16', magiBody())]);
  expect(seen.writes).toHaveLength(3);   // 쓰기 · 다시 · 검사
  const asked = seen.writes[1].messages.at(-1).content;
  expect(asked).toContain('the timeline is not complete: 6 is followed by 7');
  expect(asked).toContain('take out the shot numbers');
  expect(asked).not.toContain('take out shot numbers and times in seconds');
  expect(out.text).toBe(magiBody());
  expect(await page.evaluate(() => {
    const t = window.SeedanceChatSkill.__test.timeline, wrap = rows => `【画面过程】\n${rows.join('\n她走。\n')}\n她停。\n【声音】\n3.0—9.0秒\n雨声`;
    return [t(wrap(['0.0—4.0秒', '4.0—10.0秒']), 10), t(wrap(['0-4秒', '4-10秒']), 10), t(wrap(['1.0—4.0秒']), 4), t(wrap(['0.0—4.0秒']), 10), t(wrap(['0.0—4.0秒', '3.0—10.0秒']), 10), t('她走。', 10),
      t(wrap(['**0.0—4.0秒**', '【4.0—10.0秒】']), 10), t(wrap(['0.0—4.0秒\n【CAMERA 1】', '4.0—10.0秒']), 10)].map(Boolean);
  })).toEqual([false, false, true, true, true, true, false, false]);
});
test('MAGI-2: 검사가 실패하거나 더 나빠지면 처음 쓴 글을 지킨다', async ({ page }) => {
  const broken = await magiFinalize(page, [part(1, 12, '9:16', magiBody()), '고쳤습니다.']);
  expect(broken.seen.writes).toHaveLength(3);   // 쓰기 · 검사 · 검사 다시
  expect(broken.out.text).toBe(magiBody());
  expect(broken.out.memo).toContain('마지막 확인 단계를 마치지 못해 고치기 전 글 그대로예요');
  expect(broken.out.log).not.toContain('한 번 검사해서 고쳤어요');
});
test('MAGI-2: 사용자가 샷을 나눠 달라고 했으면 샷 번호를 두고, 아니면 「镜头2米外」 같은 말은 샷 번호로 보지 않는다', async ({ page }) => {
  const shots = magiBody().replace('敏智低头', '镜头1：敏智低头').replace('公交车从左侧', '镜头2：公交车从左侧');
  const asked = await magiFinalize(page, [part(1, 12, '9:16', shots)], '버스 정류장을 두 컷으로 나눠 줘. 대사는 「오늘도 수고했어」');
  expect(asked.seen.writes).toHaveLength(2);
  expect(asked.out.text).toBe(shots);
  expect(asked.out.log).not.toContain('⚠');
});
test('MAGI-2: 「镜头2米外」는 샷 번호가 아니다 · 형식 칩은 Seedance 와 같은 글이라고 하지 않는다', async ({ page }) => {
  const far = magiBody().replace('公交车从左侧', '离镜头2米外，公交车从左侧');
  const { seen, out } = await magiFinalize(page, [part(1, 12, '9:16', far)]);
  expect(seen.writes).toHaveLength(2);
  expect(out.text).toBe(far);
  await expect(page.locator('#formatChip')).toHaveText('✍️ MAGI-2 형식');
});
test('MAGI-2: 두 편도 한 번에 검사하고, 초안의 문제를 고치면서 새 문제를 만들면 처음 쓴 글을 지킨다', async ({ page }) => {
  const two = [part(1, 12, '9:16', magiBody()), part(2, 10, '9:16', magiBody('10.0'))].join('\n\n');
  const ok = await magiFinalize(page, [two]);
  expect(ok.seen.writes).toHaveLength(2);
  expect(ok.seen.writes[1].messages[1].content).toContain('=== Part 2 ===');
  const plan = await page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => [p.start, p.seconds]));
  expect(plan).toEqual([[0, 12], [12, 10]]);
});
test('MAGI-2: 초안과 검사의 ⚠ 수가 같아도 새 문제면 처음 쓴 글을 지킨다', async ({ page }) => {
  const gap = magiBody().replace('6.0—12.0秒', '7.0—12.0秒'), lost = magiBody('12.0', '9:16', '수고했어요');
  const { out } = await magiFinalize(page, [part(1, 12, '9:16', gap), part(1, 12, '9:16', gap), part(1, 12, '9:16', lost)]);
  expect(out.text).toBe(gap);
  expect(out.memo).toContain('코드 점검에 새로 걸려 고치기 전 글을 그대로 뒀어요');
});
test('MAGI-2: 너무 긴 글을 검사가 줄였으면 아직 길어도 줄인 글을 쓴다', async ({ page }) => {
  const long = n => `${magiBody()}\n【全局画面】\n${'雨'.repeat(n)}`;
  const { out } = await magiFinalize(page, [part(1, 12, '9:16', long(17000)), part(1, 12, '9:16', long(17000)), part(1, 12, '9:16', long(15500))]);
  expect(out.text).toBe(long(15500));
  expect(out.memo).not.toContain('고치기 전 글을 그대로 뒀어요');
});
test('MAGI-2: 검사가 사용자 대사를 바꾸면 처음 쓴 글을 지킨다', async ({ page }) => {
  const { out } = await magiFinalize(page, [part(1, 12, '9:16', magiBody()), part(1, 12, '9:16', magiBody('12.0', '9:16', '수고했어요'))]);
  expect(out.text).toBe(magiBody());
  expect(out.memo).toContain('고치기 전 글을 그대로 뒀어요');
});
test('MAGI-2: 검사가 편 길이를 바꾸면 처음 쓴 글을 지킨다', async ({ page }) => {
  const { seen, out } = await magiFinalize(page, [part(1, 12, '9:16', magiBody()), part(1, 10, '9:16', magiBody('10.0'))]);
  expect(seen.writes[2].messages.at(-1).content).toContain('keep this part at 12 seconds');
  expect(out.text).toBe(magiBody());
});

test('Seedance 2.5 글도 코드가 본다: 镜头 번호 · 초 구간 · 붙이지 않은 图 는 한 번 다시 · 대사가 바뀌면 ⚠', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { writes: [part(1, 10, '16:9', `镜头1（0-4秒）：${ZH}图2是公交站。`), part(1, 10, '16:9', ZH.replace('오늘도 수고했어', '수고했어요'))] });
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장. 대사는 「오늘도 수고했어」');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes).toHaveLength(2);
  const asked = seen.writes[1].messages.at(-1).content;
  expect(asked).toContain('take out shot numbers and the times in seconds that the user did not give');
  expect(asked).toContain('图2 is not attached (attached: none)');
  expect(seen.writes[0].messages[0].content).toContain('use 图1… / 视频1… / 音频1… for them');
  await expect(page.locator('#formatMemo .fm-red')).toContainText('하신 대사 「오늘도 수고했어」이(가) 글자 그대로 들어가지 않았어요');
});

test('마무리한 뒤 다른 도구를 고르면 그 도구로 다시 쓸지 단추로 묻고 (저절로 쓰지 않는다), 누르면 그 도구 글로 새로 쓴다 — 지난 요약은 AI 에게 넘기지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)], writes: [part(1, 12, '9:16', ZH)] });
  await talkThenFinalize(page);
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker', persist: false }));
  await expect(page.locator('#aiChatLog')).toContainText('영상 도구를 Seedance 2.5(으)로 바꿨어요. 지금 쓴 프롬프트는 Happy Wan 글이에요');
  expect(seen.writes).toHaveLength(0);
  expect(await page.evaluate(() => window.SeedanceChatPrompt())).toBeNull();   // Happy Wan 글을 Seedance 글처럼 보이지 않는다
  expect(await page.evaluate(() => lastPromptCn)).not.toBe(BODY1);
  await page.locator('#aiChatSuggest .ai-chip', { hasText: '🎬 Seedance 2.5로 다시 쓰기' }).click();
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes).toHaveLength(1);
  expect(seen.writes[0].messages[1].content).not.toContain('🎬 대화로 프롬프트를 썼어요');   // 마무리 요약은 대화가 아니다
  expect(await page.evaluate(() => ({ text: lastPromptCn, tool: lastPromptTool }))).toEqual({ text: ZH, tool: 'seedance_2_5' });
  /* 영상 창의 「다시 쓰기」(메이커 칸으로 다시 그리기)는 대화로 쓴 편에는 못 한다 — 무엇을 누르면 되는지 알린다 */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:rewrite-parts', { detail: { tool: 'magi_2' } })));
  await expect(page.locator('#toastMsg')).toContainText('「🎬 MAGI-2로 다시 쓰기」나 「🎬 마무리」로 MAGI-2 글을 새로 써요');
});

test('편이 다섯 개 넘으면 「"5편 보기"라고 쓰기」를 알린다', async ({ page }) => {
  await openMaker(page);
  const six = [1, 2, 3, 4, 5, 6].map(n => part(n, 5, '16:9', `${ZH}${n}`)).join('\n\n');
  await fake(page, { writes: [six], drafts: [part(1, 2, '9:16', BODY1)], refines: [part(1, 2, '9:16', BODY1)] });
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '30초. 대사는 「오늘도 수고했어」');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  await expect(page.locator('#aiChatLog')).toContainText('「📄 N편 보기」(또는 "5편 보기"라고 쓰기)');
  await page.fill('#aiChatInput', '6편 보기');
  await page.click('#aiChatSendBtn');
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${ZH}6`);
});

test('[길이 권하기] 규칙: Happy Wan 은 서버가 받는 4~45초 · 토막마다 초를 보이는 어림 기준', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page);
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장 이야기');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  const sys = seen.talk[0].messages[0].content;
  expect(sys).toContain('[길이 권하기] 이번 영상은 Happy Wan로 만든다 — 한 번에 4~45초를 만들고');
  /* 2026-12-25: 말한 길이에 맞춰 토막의 초를 깎고 「딱 들어가요」라고 하던 것 — 먼저 재고, 넘치면 첫 줄에 알리고, 고르는 것은 사용자 */
  for (const rule of ['길이는 이야기에서 나온다', '먼저 그 길이를 보지 않고', '말한 길이에 맞추려고 토막의 초를 깎지 않는다', '1.2배', '서두르지 않으려면 N초쯤 필요해요', '다시 묻지 않는다', '정하는 것은 사용자다']) expect(sys).toContain(rule);
  for (const rule of ['토막 — 초 — 까닭', '1초에 한글 4자', '1초에 5단어', '줄마다 앞뒤 숨·반응 1초', '[대사 다듬기]', '「원래 문장」 → 「수정 문장」', '그 말이 허락이다']) expect(sys).toContain(rule);
});

test('대사만 어림한 시간이 편 길이의 4분의 3을 넘으면 그 편 메모에 ⏱ 한 줄 (막지 않고 AI 에게 되돌리지 않는다)', async ({ page }) => {
  await openMaker(page);
  const LONG = 'Minji (Korean) [tired; slow]: "오늘도 정말 수고 많았어 내일은 조금 더 일찍 들어가자 알았지" Junho (Korean) [warm]: "응 그래 너도 오늘 정말 고생 많았어"';
  const seen = await fake(page, { drafts: [part(1, 8, '9:16', LONG)], refines: [part(1, 8, '9:16', LONG)] });
  await talkThenFinalize(page, '버스 정류장 두 사람 이야기');
  expect(seen.drafts).toHaveLength(1);
  expect(seen.refines).toHaveLength(1);   // 되돌려 보내지 않았다
  await expect(page.locator('#formatMemo .fm-red')).toContainText('⏱ 대사만 어림해도 약');
  await expect(page.locator('#aiChatLog')).toContainText('⏱ 대사만 어림해도 약');
  const fit = await page.evaluate(() => [window.SeedanceChatSkill.__test.speechNote('A (Korean) [calm]: "안녕"', 10), window.SeedanceChatSkill.__test.speechNote('A (English) [calm]: "one two three four five six seven eight nine ten"', 3)]);
  expect(fit[0]).toBe('');
  expect(fit[1]).toContain('영어 10단어');
});

test('사용자 대사 고르기: 말하는 줄만 지키고, 나중에 뺀 줄은 목록에서 빠지고, 다듬은 줄은 둘 중 하나면 된다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const run = list => window.SeedanceChatSkill.__test.quotes(list.map(([role, text]) => ({ role, text, images: [] }))).map(item => item.alts.join(' | '));
    return {
      speaker: run([['user', '엄마: "밥 먹었니?" 그리고 대사는 「잘 자」']]),
      mood: run([['user', '분위기는 "잔잔하게", 제목은 「퇴근길」, 그냥 "느긋한" 느낌으로']]),
      removed: run([['user', '엄마: "밥 먹었니?" 아빠: "잘 자"'], ['user', '"밥 먹었니?"는 빼 줘']]),
      swapped: run([['user', '엄마: "밥 먹었니?"'], ['user', '"밥 먹었니?" 말고 "밥은 먹었어?"로 해 줘']]),
      changed: run([['user', '엄마: "밥 먹었니?"'], ['user', '"밥 먹었니?"를 "밥 먹었어?"로 바꿔 줘']]),
      musicOff: run([['user', '아빠: "잘 자" 음악 없이 가자']]),
      said: run([['user', '민지가 "오늘도 수고했어"라고 혼잣말을 한다']]),
      revised: run([['user', '엄마: "그동안 정말 고마웠어요 다음에 또 와 주세요" 최적화해서 고쳐줘'], ['assistant', '1컷: 「그동안 정말 고마웠어요 다음에 또 와 주세요」 → 「고마웠어요.」']])
    };
  });
  expect(out.speaker).toEqual(['밥 먹었니?', '잘 자']);
  expect(out.mood).toEqual([]);                       // 분위기 · 제목 낱말은 지키라는 대사가 아니다 (⚠ 도 없다)
  expect(out.removed).toEqual(['잘 자']);             // 뺀 줄은 목록에서 빠지고 다른 줄은 그대로
  expect(out.swapped).toEqual(['밥은 먹었어?']);
  expect(out.changed).toEqual(['밥 먹었어?']);
  expect(out.musicOff).toEqual(['잘 자']);            // 「음악 없이」가 있어도 그 메시지의 대사는 본다
  expect(out.said).toEqual(['오늘도 수고했어']);
  expect(out.revised).toEqual(['그동안 정말 고마웠어요 다음에 또 와 주세요 | 고마웠어요.']);
});

test('답 읽기: 꾸민 머리 · Settings 줄을 받아 주고, 닫는 ``` 뒤 · 끝의 설명은 잘라 ⚠ 메모로 알린다', async ({ page }) => {
  await openMaker(page);
  const parsed = await page.evaluate(() => [
    window.SeedanceChatSkill.__test.parse('**=== Part 1 ===**\n**Settings:** 12s, 9:16\n```\nA calm bus stop.\n```\nI kept the line as given.'),
    window.SeedanceChatSkill.__test.parse('# === Part 1 ===\nSettings - 10s, 16:9\nRain on the glass.\n\nNotes: I removed the camera moves.\n\n### === Part 2 ===\n*Settings: 8 s, 16:9*\nThe bus leaves.\n---\nMedia note: none.'),
    window.SeedanceChatSkill.__test.parse('=== Part 1 ===\n- Settings — 5s, 1:1\nA cup on a table.')
  ]);
  expect(parsed[0]).toEqual([{ n: 1, settings: true, seconds: 12, ratio: '9:16', prompt: 'A calm bus stop.', cut: 'I kept the line as given.' }]);
  expect(parsed[1].map(p => [p.n, p.seconds, p.ratio, p.prompt, p.cut])).toEqual([[1, 10, '16:9', 'Rain on the glass.', 'Notes: I removed the camera moves.'], [2, 8, '16:9', 'The bus leaves.', 'Media note: none.']]);
  expect(parsed[2][0]).toMatchObject({ seconds: 5, ratio: '1:1', prompt: 'A cup on a table.', cut: '' });
  const seen = await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [`**=== Part 1 ===**\n**Settings:** 12s, 9:16\n\`\`\`\n${BODY1}\n\`\`\`\nI tightened the story.`] });
  await talkThenFinalize(page);
  expect(seen.refines).toHaveLength(1);
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
  await expect(page.locator('#formatMemo .fm-red')).toContainText('글 끝에 붙은 AI 설명을 글에서 뺐어요 — 「I tightened the story.」');
});

test('초 점검: 말하지 않은 초 · 샷 번호는 다시 쓰게 한다 · 길이 소개 · 화면 비율 · 연대는 잡지 않는다', async ({ page }) => {
  await openMaker(page);
  const marks = await page.evaluate(() => ['(0–4s) she waits.', 'Shot 2: the bus.', 'At 19 seconds he brakes.', 'In the last 4 seconds the screen splits.', 'Around the 20-second mark she turns.',
    'A 30-second ad in 16:9.', 'Songs of the 1970s–1980s play.', 'Fashion of the 80s–90s.', 'She is in her 20s.', 'He waits a few seconds.'].map(window.SeedanceChatSkill.__test.timed));
  expect(marks).toEqual([true, true, true, true, true, false, false, false, false, false]);
  /* 말하지 않은 초는 Happy Wan 도 다시 쓰게 한다 */
  const seen = await fake(page, { drafts: [part(1, 12, '9:16', `At 3 seconds the bus arrives. ${BODY1}`), part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)] });
  await talkThenFinalize(page);
  expect(seen.drafts).toHaveLength(2);
  expect(seen.drafts[1].messages.at(-1).content).toContain('the user gave none');
});

test('말한 시간만 적기 (Happy Wan, 2026-12-22): 사용자가 말한 초는 글에 남고, 다듬기도 그대로 지킨다', async ({ page }) => {
  await openMaker(page);
  const timed = `At 3 seconds the bus arrives. ${BODY1}`;
  const seen = await fake(page, { drafts: [part(1, 12, '9:16', timed)], refines: [part(1, 12, '9:16', `At 7 seconds the bus arrives. ${BODY1}`), part(1, 12, '9:16', timed)] });
  await talkThenFinalize(page, '3초에 버스가 오고, 대사는 「오늘도 수고했어」');
  expect(seen.drafts).toHaveLength(1);
  expect(seen.refines).toHaveLength(2);   // 7초는 말하지 않았다
  const sys = seen.drafts[0].messages[0].content;
  expect(sys).toContain('keep exactly that time');
  expect(sys).not.toContain('not even for a moment the user timed');
  expect(await page.evaluate(() => lastPromptCn)).toBe(timed);
  await expect(page.locator('#aiChatLog')).not.toContainText('⚠ 확인해 주세요');
});

/* 2026-12-22 「다섯 가지 고쳐」 — 네 도구의 글쓰기 공통 */
async function finalizeWith(page, tool, answers, say) {
  await openMaker(page);
  const seen = await fake(page, answers);
  await page.evaluate(id => { setMakerTool(id, { source: 'picker', persist: false }); AITabs.select('chat'); }, tool);
  await page.fill('#aiChatInput', say);
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  return { seen, out: await page.evaluate(() => ({ text: lastPromptCn, log: document.getElementById('aiChatLog').textContent, parts: window.SeedanceVideoPlan().parts.map(p => [p.seconds, p.prompt]) })) };
}
for (const [tool, body, korean] of [['seedance_2_5', ZH, '一位三十多岁的韩国女性'], ['muse_video_2_0', MUSE, 'a Korean woman in her thirties'], ['happy_wan', BODY1, 'a Korean woman in her thirties']]) {
  test(`${tool}: 한국 사람 · 홀로 서는 뒤 편 · 편 길이의 합을 지시하고, 마지막 확인에서 고친 글이 프롬프트가 된다`, async ({ page }) => {
    const fixed = `${body} FIXED`, answer = part(1, 12, '9:16', body);
    const { seen, out } = await finalizeWith(page, tool, { drafts: [answer], refines: [answer], writes: [answer], checks: [part(1, 12, '9:16', fixed)] }, '버스 정류장. 대사는 「오늘도 수고했어」');
    const sys = (seen.writes[0] || seen.drafts[0]).messages[0].content;
    expect(sys).toContain(korean);
    expect(sys).toContain('written for a model that reads only that part\'s text');
    expect(sys).toContain('add up to exactly the film\'s length');
    expect(seen.checks).toHaveLength(1);
    expect([(seen.writes[0] || seen.drafts[0]).reasoning_effort, seen.checks[0].reasoning_effort]).toEqual(['max', 'high']);
    expect(seen.checks[0].messages[1].content).toContain(`DRAFT PROMPT TO CHECK:\n=== Part 1 ===\nSettings: 12s, 9:16\n${body}`);
    expect(out.text).toBe(fixed);
    expect(out.log).not.toContain('⚠');
  });
  test(`${tool}: 마지막 확인이 글을 줄여 답하면 고치기 전 글을 지킨다`, async ({ page }) => {
    const answer = part(1, 12, '9:16', body);
    const { out } = await finalizeWith(page, tool, { drafts: [answer], refines: [answer], writes: [answer], checks: [part(1, 12, '9:16', '(unchanged)')] }, '버스 정류장 이야기');
    expect(out.text).toBe(body);
  });
  test(`${tool}: 마지막 확인이 사용자 대사를 바꾸면 고치기 전 글을 지키고 알린다`, async ({ page }) => {
    const answer = part(1, 12, '9:16', body);
    const { out } = await finalizeWith(page, tool, { drafts: [answer], refines: [answer], writes: [answer], checks: [part(1, 12, '9:16', body.replace('오늘도 수고했어', '수고했어요'))] }, '버스 정류장. 대사는 「오늘도 수고했어」');
    expect(out.text).toBe(body);
    expect(out.log).toContain('고치기 전 글을 그대로 뒀어요');
  });
}
test('Happy Wan 두 편: 마지막 확인은 두 편을 한 번에 보고, 실패하면 다듬은 글이 남는다', async ({ page }) => {
  const { seen, out } = await finalizeWith(page, 'happy_wan', { drafts: [`${part(1, 45, '16:9', BODY1)}\n\n${part(2, 25, '16:9', BODY2)}`], refines: [part(1, 45, '16:9', `${BODY1} R1`), part(2, 25, '16:9', `${BODY2} R2`)], checks: ['고쳤습니다.'] }, '70초 이야기. 대사는 「오늘도 수고했어」');
  expect(seen.checks[0].messages[1].content).toContain(`=== Part 2 ===\nSettings: 25s, 16:9\n${BODY2} R2`);
  expect(out.parts).toEqual([[45, `${BODY1} R1`], [25, `${BODY2} R2`]]);
  expect(out.log).toContain('마지막 확인 단계를 마치지 못해');
});
test('말한 시간은 Seedance · Muse 글에도 남는다 · 말하지 않은 초는 다시 쓰게 한다', async ({ page }) => {
  const { seen, out } = await finalizeWith(page, 'seedance_2_5', { writes: [part(1, 12, '9:16', `第3秒公交车进站。${ZH}`)] }, '3초에 버스가 와. 대사는 「오늘도 수고했어」');
  expect(seen.writes).toHaveLength(1);
  expect(out.text).toBe(`第3秒公交车进站。${ZH}`);
  expect(await page.evaluate(() => {
    const t = window.SeedanceChatSkill.__test.unsaid;
    return [t('第5秒灯亮。', ['5초에 켜져'], 0, 'zh'), t('第6秒灯亮。', ['5초에 켜져'], 0, 'zh'), t('5-8秒灯亮着。', ['5초부터 8초까지'], 0, 'zh'), t('镜头2：第5秒灯亮。', ['5초에 켜져'], 0, 'zh'), t('5秒时灯亮。', ['25초에 켜져'], 20, 'zh'), t('灯亮。', [], 0, 'zh'), t('1分5秒时门打开。', ['1분 5초에 문이 열려'], 0, 'zh')];
  })).toEqual([false, true, false, true, false, false, false]);
});
test('사용자가 말한 전체 길이와 편 길이의 합이 다르면 한 번 다시', async ({ page }) => {
  const two = (a, b) => `${part(1, a, '16:9', MUSE)}\n\n${part(2, b, '16:9', 'Minji sits by the bus window.')}`;
  const { seen, out } = await finalizeWith(page, 'muse_video_2_0', { writes: [two(19, 19), two(20, 20)] }, '40초 가로 이야기. 대사는 「오늘도 수고했어」');
  expect(seen.writes[1].messages.at(-1).content).toContain('must add up to exactly 40 seconds (they add up to 38)');
  expect(out.parts.map(p => p[0])).toEqual([20, 20]);
  expect(await page.evaluate(() => [['40초 가로 실사 느낌의 SF'], ['30초짜리로'], ['20초 영상', '30초로 만들어 줘'], ['처음 5초 영상은 어둡게'], ['30초 영상 두 편'], ['1분 영상'], ['5초에 문이 열려'], ['a 30-second film'], ['첨부한 15초 영상을 참고해서'], ['20~30초 영상'], ['마지막 컷 길이는 3초로 해줘'], ['편마다 15초 영상으로'], ['15초 영상을 참고해서 만들어줘'], ['20초 영상인데 30초로 늘려줘'], ['15초 영상 말고 더 길게'], ['30초 영상을 20초로 줄여줘'], ['20초 세로 영상. 5초에 김이 오르고 12초에 비가 그쳐']].map(window.SeedanceChatSkill.__test.saidLength))).toEqual([40, 30, 0, 0, 0, 0, 0, 30, 0, 0, 0, 0, 0, 0, 0, 0, 20]);
  /* 이야기 속의 영상 · 묻는 말은 만들 영상의 길이가 아니다 */
  const length = texts => page.evaluate(list => list.map(text => window.SeedanceChatSkill.__test.saidLength([text])), texts);
  expect(await length(['휴대폰으로 15초 영상을 찍는 카페 이야기', '15초 광고를 보는 남자 이야기를 만들어줘', '20초 영상 통화를 하는 커플', '30초 광고 모델이 된 배우', '총 20초 만에 끝난 경기', '20초 세로 영상을 찍는 학생들', '30초 가로 광고판 앞에서 춤추는 사람', '45초로 만들면 얼마나 걸려?', '45초로 만들지 마'])).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(await length(['30초 영상을 만들어 줘', '30초 영상을 하나 만들어줘', '30초 광고를 찍고 싶어', '30초 영상이고 세로로', '카페 이야기. 30초로 만들어줘', '15초 쇼츠로 만들고 싶어', '저희 홍보영상 컨셉 길이 15초입니다', '삼촌 이야기를 30초 분량으로 만들고 싶어요'])).toEqual([30, 30, 30, 30, 30, 15, 15, 30]);
  expect(await length(['아이가 태블릿으로 20초 영상 보며 밥 먹는 이야기', '30초 홍보 영상 납품하는 날 컴퓨터가 고장난 디자이너 이야기', '총 50초 걸리는 엘리베이터 안에서 벌어지는 일', '40초 가로등이 꺼졌다 켜지는 골목', '할머니가 처음 만든 20초 영상 이야기', '20초 영상 보내는 남자 이야기 만들어줘', '15초 광고 계약을 따낸 회사 이야기', '삼촌이 만들어 준 20초 영상', '심판이 외친다. 10초로 줄여!', '그의 기록은 총 40초.'])).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

/* 2026-12-25: 대화가 「서두르지 않으려면 N초쯤 필요해요」라고 길이를 권한다 — 그 답(「43초로 늘릴게」)을 고른 길이로 못 읽어 다 쓴 글의 길이를 점검하지 않았다 */
test('도우미가 권한 길이에 한 답도 고른 길이로 읽는다 — 장면의 초 · 분명하지 않은 답 · 그 뒤 바뀐 길이는 짐작하지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const chosen = window.SeedanceChatSkill.__test.chosen, u = text => ({ role: 'user', text }), a = text => ({ role: 'assistant', text });
    const first = u('30초 가로 영상. 가운데서 5초쯤 멈춰 서.'), offer = a('서두르지 않으려면 43초쯤 필요해요. 말씀하신 30초보다 13초 길어요.\n43초로 늘릴까요, 30초로 두고 짧게 지나갈까요?');
    const after = (...rows) => chosen([first, offer, ...rows]);
    return {
      picked: ['43초로 늘릴게', '39초로 늘려줘', '30초로 두고 줄일래', '30초로 짧게 지나가기', '네, 36초로 늘려 주세요', '30초에서 43초로 늘려', '43초 말고 36초로', '43초', '그대로 30초', '43초가 좋아', '43초로 하고 5초에 문이 열려', '늘려 줘', '응 늘리자', '그대로 갈게', '40초로 해 줘'].map(text => after(u(text))),
      unclear: ['좋아', '좋아. 옷은 남색으로', '5초로 늘려 줘', '43초는 너무 길어', '43초로 늘리지 마', '늘려도 돼?', '20초 뒤에 문이 열려', '1분으로 늘려 줘', '옷은 남색으로 해 줘'].map(text => after(u(text))),
      /* 잘못 읽으면 고르지 않은 길이로 고쳐 쓰게 된다 — 받아들이는 말 · 싫다는 말 · 묻는 말은 어느 쪽으로도 못 박지 않는다 */
      vague: ['네네', '넹', '알겠어', '부탁해', '추천대로 가자', '두 편으로 나눠줘', '30초씩 두 편으로', '30초로 두 편', '늘리기 싫어', '늘리는 건 좀...', '늘리는 것보다 빼는 게 나아', '43초로 늘리기 싫어', '43초로 늘리는 건 부담돼', '43초? 너무 길어', '43초도 좋은데 30초가 더 좋아', '43초로 늘리면 비싸져?', '43초로 만들면 얼마나 걸려?', '43초가 좋은 이유를 말해줘', '늘리는 게 나을까?', '43초로 늘리자니 돈이 아깝다', '43초로 늘리기는 힘들어', '43초로 만들 필요 없어', '43초로 가기 전에 이야기를 다시 보자', '늘려 줘 편지 장면만', '늘려 줘 조금만', '43초로 할게. 잠깐, 원래대로 하자'].map(text => [after(u(text)), after(u(text), a('네. 옷은 무슨 색이 좋을까요?'), u('남색'))]).flat(),
      other: chosen([first, a('이 이야기는 43초가 알맞아요. 43초로 늘릴까요, 아니면 30초로 둘까요?'), u('네네')]),   // 다른 말투로 권해도
      minutes: ['좋아', '늘려 줘', '그대로 갈게'].map(text => chosen([first, a('서두르지 않으려면 1분쯤 필요해요. 1분으로 늘릴까요, 30초로 두고 줄일까요?'), u(text), a('네.')])),
      parts: ['60초로 늘려 두 편으로', '60초(두 편)로 늘리기'].map(text => chosen([first, a('서두르지 않으려면 60초쯤 필요해요. 60초로 늘릴까요, 30초로 두고 줄일까요?'), u(text)])),
      withdrawn: ['시간은 네가 정해줘', '시간은 상관없어', '몇 초든 괜찮아', '좀 더 길어도 돼', '30초는 취소할게', '30초 넘어도 돼', '시간은 나중에 다시 정할게요', '손자가 보낸 25초 영상 틀어 놓고 웃는 걸로', '더 긴 걸로 해줘', '두 배로 해줘', '45로 해줘'].map(text => chosen([first, a('좋아요. 이렇게 잡아 봤어요.'), u(text)])),
      later: [
        after(u('43초로 늘릴게'), a('좋아요, 43초로 잡을게요. 옷은 무슨 색이 좋을까요?'), u('남색')),
        after(u('43초로 늘릴게'), a('뒤돌아보는 걸 넣으면 45초가 돼요.'), u('좋아')),
        after(u('43초로 늘릴게'), a('네.'), u('조금 더 짧게 해 줘')),
        after(u('43초로 늘릴게'), a('네.'), u('7초에 전화가 울려'))
      ],
      first: [chosen([first]), chosen([first, a('합 35초라 말씀하신 30초로 될 것 같아요.')]), chosen([first, a('합 35초라 말씀하신 30초로 될 것 같아요.'), u('옷은 남색으로 해 줘')])],
      scene: [chosen([u('강아지 영상'), a('마지막 정적은 몇 초로 할까요?'), u('5초로 늘려 줘')]), chosen([u('강아지 영상'), a('서두르지 않으려면 1분 10초쯤 필요해요.'), u('늘려 줘')])],
      beat: chosen([first, a('마지막 정적은 얼마나 길게 갈까요?'), u('12초로 해줘')]),   // 한 장면의 길이를 물은 것
      back: ['그냥 원래대로', '방금 늘린 거 취소'].map(text => after(u('43초로 늘릴게'), a('네.'), u(text))),
      done: chosen([first, { role: 'assistant', text: '메이커의 길이를 45초로 맞췄어요.', done: true }, u('옷은 남색으로 해 줘')])   // 마무리 요약은 대화가 아니다
    };
  });
  expect(out.picked).toEqual([43, 39, 30, 30, 36, 43, 36, 43, 30, 43, 43, 43, 43, 30, 40]);
  expect(out.unclear).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(out.vague).toEqual(out.vague.map(() => 0));
  expect(out.other).toBe(0);
  expect(out.minutes).toEqual([0, 0, 30]);
  expect(out.parts).toEqual([60, 60]);
  expect(out.withdrawn).toEqual(out.withdrawn.map(() => 0));
  expect(out.later).toEqual([43, 0, 0, 43]);
  expect(out.first).toEqual([30, 30, 30]);
  expect(out.scene).toEqual([0, 0]);
  expect(out.beat).toBe(30);
  expect(out.back).toEqual([0, 0]);
  expect(out.done).toBe(30);
});
test('화면에서 20초를 고른 뒤 도우미의 권유에 「늘려 줘」라고 하면 대화가 이긴다 — 20초로 되돌리지 않고 권한 길이로 쓰는지 본다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { talk: ['서두르지 않으려면 24초쯤 필요해요. 24초로 늘릴까요, 20초로 두고 줄일까요?\n▶ 24초로 늘리기 | 20초로 두기', '좋아요, 24초로 잡을게요.'], writes: [part(1, 20, '9:16', ZH), part(1, 24, '9:16', ZH)] });
  await page.evaluate(() => toggleOpt('duration', 'custom'));
  await page.locator('#durCustomInput').evaluate(input => { input.value = '20'; input.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await say(page, '버스 정류장. 대사는 「오늘도 수고했어」');
  await say(page, '응 늘려 줘');
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes[0].messages[1].content).not.toContain('length 20 seconds');
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].messages.at(-1).content).toContain('must add up to exactly 24 seconds (they add up to 20)');
  expect((await page.evaluate(() => window.SeedanceVideoPlan())).parts[0].seconds).toBe(24);
  await expect(page.locator('#aiChatLog')).toContainText('ℹ 화면에서 고르신 길이(20초) 대신, 그 뒤 대화에서 하신 말을 따라 써요.');
});

for (const [answer, seconds] of [['추천대로 가자', 24], ['24초로 늘리기 싫어', 20], ['20초로 두기', 20]]) {
  test(`화면에서 20초를 고른 뒤 권유에 「${answer}」 — 분명히 못 읽은 답으로 길이를 고치게 하지 않는다`, async ({ page }) => {
    await openMaker(page);
    const seen = await fake(page, { talk: ['서두르지 않으려면 24초쯤 필요해요. 24초로 늘릴까요, 20초로 두고 줄일까요?\n▶ 24초로 늘리기 | 20초로 두기', '네, 알겠어요.'], writes: [part(1, seconds, '9:16', ZH)] });
    await page.evaluate(() => toggleOpt('duration', 'custom'));
    await page.locator('#durCustomInput').evaluate(input => { input.value = '20'; input.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
    await say(page, '버스 정류장. 대사는 「오늘도 수고했어」');
    await say(page, answer);
    await page.click('#aiChatFinalizeBtn');
    await page.waitForTimeout(150);
    await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
    expect(seen.writes).toHaveLength(1);
    expect(seen.writes[0].messages[1].content).toContain('length 20 seconds');   // 고른 길이는 그대로 알리고, 그 뒤의 말은 AI 가 읽는다
    expect((await page.evaluate(() => window.SeedanceVideoPlan())).parts[0].seconds).toBe(seconds);
    await expect(page.locator('#aiChatLog')).not.toContainText('화면에서 고르신 길이');
  });
}

test('말한 시간 읽기와 견주기', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const t = window.SeedanceChatSkill.__test;
    return {
      said: [['5초에 문이 열려'], ['19~20초에 밟는 순간'], ['1분 5초쯤 암전'], ['오 초에 꺼지고 십이 초에 켜져'], ['0:12에 멈춤'], ['the last 4 seconds'], ['2초부터 6초까지'], ['화면비 16:9 로'], ['초록 이 초상화'], ['1분 5~10초'], ['1 minute and 5 seconds'], ['2, 5, 8초에 번쩍'], ['삼 초가 지나면'], ['last four seconds'], ['30초짜리 광고'], ['길이는 40초, 7초에 정전'], ['사진 3 초록색으로'], ['마지막 5초엔 로고'], ['5초경 암전'], ['30초로 만들어줘'], ['30초 광고'], ['3초짜리 정적 뒤에'], ['전체 5초 동안 어둡게'], ['다섯 초에'], ['5초랑 8초'], ['문 여는 시점은 5초로 해줘'], ['로고는 8초로 만들어줘'], ['버스 이야기, 30초로 만들어줘'], ['at 2, 5, and 8 seconds'], ['five or six seconds'], ['2/5/8초'], ['열두 초에'], ['스무 초에'], ['두 초 뒤'], ['5초 광고판이 켜져'], ['30초 세로 영상으로 해줘'], ['a 30-second vertical video'], ['총 1분 30초'], ['네 초록 우산'], ['9'.repeat(30000) + ' '.repeat(30000)]].map(t.said),
      unsaid: [
        ['At 5 seconds the door opens.', ['5초에 문이 열려'], 0], ['At 6 seconds the door opens.', ['5초에 문이 열려'], 0],
        ['Shot 1: at 5 seconds the door opens.', ['5초에 문이 열려'], 0], ['(0–5s) dark.', ['처음 5초는 어둡게'], 0], ['(0–4s) dark.', ['처음 5초는 어둡게'], 0],
        ['At 5 seconds it stops.', ['50초에 멈춰'], 45], ['At 5 seconds it stops.', ['50초에 멈춰'], 0], ['A 30-second ad.', [], 0], ['Fashion of the 80s–90s.', [], 0],
        ['At 5 seconds it opens and at 9 seconds it shuts.', ['5초에 열려'], 0], ['From 0:19 to 0:20 he brakes.', ['19~20초'], 0],
        ['0.5–3s dark.', ['0.5초부터 3초까지'], 0], ['At 30 seconds it ends.', ['30초짜리 광고'], 0]
      ].map(a => t.unsaid(...a))
    };
  });
  expect(out.said).toEqual([[5], [19, 20], [65], [5, 12], [12], [4], [2, 6], [], [], [65, 70], [65], [2, 5, 8], [3], [4], [], [7], [], [5], [5], [], [], [3], [5], [5], [5, 8], [5], [8], [], [2, 5, 8], [5, 6], [2, 5, 8], [12], [20], [2], [5], [], [], [], [], []]);
  expect(out.unsaid).toEqual([false, true, true, false, true, false, true, false, false, true, false, false, true]);
});

test('여러 편: 편마다 다듬고 · 새로고침해도 편 · 글 · 메모가 남고 · 어느 편에도 없는 대사 ⚠ 는 편마다 보인다', async ({ page }) => {
  await openMaker(page);
  await fake(page, { drafts: [`${part(1, 45, '16:9', BODY2)}\n\n${part(2, 25, '16:9', BODY2)}`], refines: [part(1, 45, '16:9', `${BODY2} R1`), part(2, 25, '16:9', `${BODY2} R2`)] });
  await talkThenFinalize(page, '70초짜리로 만들어 줘. 대사는 「오늘도 수고했어」');
  await expect(page.locator('#formatMemo .fm-red')).toContainText('어느 편에도 — 하신 대사 「오늘도 수고했어」');
  await page.locator('#aiChatSuggest .ai-chip', { hasText: '📄 2편 보기' }).click();
  await expect(page.locator('#formatMemo .fm-red')).toContainText('어느 편에도');   // 2편 메모에도
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${BODY2} R2`);
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && typeof window.SeedanceVideoPlan === 'function');
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ text: lastPromptCn, plan: window.SeedanceVideoPlan() }));
  expect([`${BODY2} R1`, `${BODY2} R2`]).toContain(after.text);
  expect(after.plan.parts.map(p => [p.n, p.seconds, p.skill])).toEqual([[1, 45, true], [2, 25, true]]);
  await expect(page.locator('#formatMemo .fm-red')).toContainText('어느 편에도');
});

test('편 이어 만들기: 스킬 편은 영어 이음 줄(Extend @Video1 forward)을 맨 앞에 · 사용자의 참고 영상은 @Video2 부터 · 한글로 보기는 영어 글로', async ({ page }) => {
  await openMaker(page);
  await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)] });
  await talkThenFinalize(page);
  const out = await page.evaluate(() => {
    const chain = window.SeedancePartChain, rv = window.SeedanceRefVideos;
    const text = 'A rainy bus stop. Her walk follows @Video1.';
    const joined = chain.withPrevLine(text, 1, 5, true), moved = chain.withPrevLine('She now wears a red coat and arrives at the beach.', 1, 5, true);
    return { joined, moved, again: chain.withPrevLine(joined, 1, 5, true), off: chain.withoutPrevLine(joined), need: rv.need(joined), renumbered: rv.renumber(joined, true), zh: chain.withPrevLine('【生成目标】x', 1, 5, false).includes('视频1') };
  });
  expect(out.joined).toBe('Extend @Video1 forward: @Video1 is the last 5 seconds of finished part 1. Pick up from its final frame; characters, clothing, hairstyles, setting, light and weather match @Video1; do not repeat the shots in @Video1.\nA rainy bus stop. Her walk follows @Video1.');
  expect(out.moved.startsWith('Extend @Video1 forward across cuts: @Video1 is the last 5 seconds of finished part 1.')).toBe(true);
  expect(out.again).toBe(out.joined);   // 두 번 붙이지 않는다
  expect(out.off).toBe('A rainy bus stop. Her walk follows @Video1.');
  expect(out.need).toBe(1);             // 이음 줄의 @Video1 은 사용자 참고 영상으로 세지 않는다
  expect(out.renumbered.split('\n')[0].startsWith('Extend @Video1 forward:')).toBe(true);
  expect(out.renumbered.split('\n')[1]).toBe('A rainy bus stop. Her walk follows @Video2.');
  expect(out.zh).toBe(true);            // 예전 중국어 글은 예전 줄 그대로
});

test('마무리한 뒤 영상 창에서 노래를 붙여도 편은 그대로 · 마무리를 다시 누르라고 알리고 · 대화 규칙도 카드로 바뀌지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { talk: [TALK, TALK], drafts: [part(1, 12, '9:16', BODY1), part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1), part(1, 12, '9:16', BODY1)] });
  await talkThenFinalize(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'video', title: '퇴근 노래', seconds: 40 } })));
  await expect(page.locator('#aiChatLog')).toContainText('이미 쓴 프롬프트는 그대로 두었어요');
  expect(await page.evaluate(() => ({ text: lastPromptCn, parts: window.SeedanceVideoPlan().parts.length }))).toEqual({ text: BODY1, parts: 1 });
  await page.fill('#aiChatInput', '노래에 맞게 해 줘');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(seen.talk[1].messages[0].content.startsWith('너는 영상 프롬프트 메이커의 영상 기획 파트너다')).toBe(true);
  expect(seen.tools).toBe(0);
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.drafts).toHaveLength(2);
  expect(seen.drafts[1].messages[1].content).toContain('SONG: the user attached the song "퇴근 노래" (40 seconds)');
  expect(seen.drafts[1].messages[0].content).toContain('@Audio1 = the song "퇴근 노래" attached in the video window');   // 노래는 만들 때 첫 소리
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => p.songFrom))).toEqual([0]);   // 그 노래가 영상과 함께 간다
});

test('이 결정 전에 저장한 「글로 시작」 대화의 기획 카드는 버린다 (노래 없는 대화)', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('seedanceChatSession', JSON.stringify({ v: 1, at: Date.now(), messages: [{ role: 'user', text: '버스 정류장 이야기' }, { role: 'assistant', text: '좋아요' }], plan: { duration: '30s', ratio: '9:16', axes: {}, cuts: [{ scene: '정류장', dialog: '안녕' }] } }));
  });
  await openMaker(page);
  await page.waitForTimeout(200);
  await page.evaluate(() => window.SeedanceChatSkill.__test.save());
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')));
  expect(saved.plan).toBeNull();
  expect(saved.cardMode).toBe(false);
  expect(saved.messages.map(m => m.text)).toEqual(['버스 정류장 이야기', '좋아요']);
});

test('쓰는 사이 로그아웃 · 도구 바꿈이면 마무리 요청을 끊고 편을 만들지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)], delay: 1500 });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장 이야기');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await expect.poll(() => seen.drafts.length).toBe(1);
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker', persist: false }));
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 15000 });
  await expect(page.locator('#aiChatLog')).toContainText('쓰는 사이 영상 도구가 바뀌어 마무리를 멈췄어요');
  await expect(page.locator('#aiStatus')).toContainText('마무리를 멈췄어요');
  await expect(page.locator('#aiStatus')).not.toContainText('프롬프트를 썼어요');
  expect(seen.refines).toHaveLength(0);
  expect(await page.evaluate(() => window.SeedanceVideoPlan())).toBeNull();
  /* 로그아웃 (새 대화와 같은 비우기 — 쓰는 동안에도 일어난다) */
  await page.evaluate(() => setMakerTool('happy_wan', { source: 'picker', persist: false }));
  await page.click('#aiChatFinalizeBtn');
  await expect.poll(() => seen.drafts.length).toBe(2);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 15000 });
  await page.waitForTimeout(1800);
  expect(seen.refines).toHaveLength(0);
  expect(await page.evaluate(() => ({ plan: window.SeedanceVideoPlan(), msgs: document.querySelectorAll('#aiChatLog .ai-msg.user').length }))).toMatchObject({ plan: null, msgs: 0 });
  await expect(page.locator('#aiStatus')).not.toContainText('끊었습니다');
});

test('화면에서 고르신 비율은 그대로 맞추고, 고르신 길이와 다르게 쓰면 한 번 다시 묻고 그래도 다르면 ⚠ (몰래 덮지 않는다)', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { writes: [part(1, 12, '16:9', ZH), part(1, 12, '16:9', ZH)] });
  await page.locator('#p_ratio').evaluate(select => { select.value = '9:16'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.evaluate(() => toggleOpt('duration', 'custom'));
  await page.locator('#durCustomInput').evaluate(input => { input.value = '20'; input.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장. 대사는 「오늘도 수고했어」');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes).toHaveLength(2);
  const asked = seen.writes[1].messages.at(-1).content;
  expect(asked).toContain('the user chose the aspect ratio 9:16 in the maker; use it.');
  expect(asked).toContain('the parts must add up to exactly 20 seconds (they add up to 12)');
  const plan = await page.evaluate(() => window.SeedanceVideoPlan());
  expect(plan.parts[0].ratio).toBe('9:16');   // 비율은 고르신 것
  await expect(page.locator('#formatMemo .fm-red')).toContainText('화면에서 고르신 길이 20초와 달리 모두 12초로 썼어요');
  await expect(page.locator('#formatMemo')).not.toContainText('화면 비율');
  await expect(page.locator('#aiChatLog')).toContainText('화면 비율은 고르신 9:16 그대로예요');
});

test('노래를 붙인 대화(카드 길)도 기획 카드의 대사가 길이에 넘치면 ⏱ 안내 줄', async ({ page }) => {
  await chooseCardChat(page);
  await openMaker(page);
  const long = '오늘도 정말 수고 많았어 내일은 조금 더 일찍 들어가자 알았지 정말로 고마워';
  await fake(page, { talk: [{ reply: '좋아요', suggestions: [], plan: { total: 5, ratio: '9:16', cuts: [{ scene: '정류장', dialog: long, speaker: '민지' }, { scene: '버스', dialog: long, speaker: '민지' }] } }] });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '5초 영상');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#aiChatLog')).toContainText('⏱ 대사만 어림해도 약');
});

test('도구를 바꾸면 영상 창 편 목록(SeedanceVideoPlan)도 비고, 편의 도구로 돌아오면 다시 편이 되고 「다시 쓰기」 안내가 빠진다', async ({ page }) => {
  await openMaker(page);
  await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)] });
  await talkThenFinalize(page);
  expect((await page.evaluate(() => window.SeedanceVideoPlan())).parts[0].prompt).toBe(BODY1);
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker', persist: false }));
  expect(await page.evaluate(() => window.SeedanceVideoPlan())).toBeNull();   // 빈 메이커 틀을 Happy Wan 편으로 보내지 않는다
  await expect(page.locator('#aiChatLog')).toContainText('영상 도구를 Seedance 2.5(으)로 바꿨어요');
  await page.evaluate(() => setMakerTool('happy_wan', { source: 'picker', persist: false }));
  const plan = await page.evaluate(() => window.SeedanceVideoPlan());
  expect(plan.parts[0]).toMatchObject({ prompt: BODY1, tool: 'happy_wan', skill: true });
  await expect(page.locator('#aiChatLog')).not.toContainText('영상 도구를 Seedance 2.5(으)로 바꿨어요');
  await expect(page.locator('#aiChatSuggest')).not.toContainText('다시 쓰기');
});

test('참고 영상 · 참고 소리는 네 도구 모두 재료로 알리고, Muse 에는 「붙이는 줄」을 직접 쓰라고 한다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { writes: [part(1, 12, '9:16', ZH), part(1, 12, '9:16', BODY1)] });
  await page.evaluate(() => { window.SeedanceRefVideos.list = () => [{ id: 'v1', name: 'walk.mp4', seconds: 6 }]; });
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장. 대사는 「오늘도 수고했어」');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes[0].messages[0].content).toContain('the user\'s reference video "walk.mp4"');
  await page.evaluate(() => setMakerTool('muse_video_2_0', { source: 'picker', persist: false }));
  await page.locator('#aiChatSuggest .ai-chip', { hasText: '🎬 Muse Video 2로 다시 쓰기' }).click();
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  const muse = seen.writes[1].messages[0].content;
  expect(muse).toContain('@Video1 = the user\'s reference video "walk.mp4"');
  expect(muse).toContain('On this path the maker adds no lines to your prompt');
  expect(muse).toContain('"Copy the audio from @Audio1 exactly without any changes."');
});

test('화면에서 고른 비율 뒤에 대화로 다른 비율을 말하면 대화가 이긴다 — 코드가 덮지 않고, 비율만 다르면 다시 묻지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { writes: [part(1, 12, '16:9', ZH)] });
  await page.locator('#p_ratio').evaluate(select => { select.value = '9:16'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장을 가로 16:9로. 대사는 「오늘도 수고했어」');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes).toHaveLength(1);
  expect(seen.writes[0].messages[1].content).not.toContain('aspect ratio 9:16');
  expect((await page.evaluate(() => window.SeedanceVideoPlan())).parts[0].ratio).toBe('16:9');
  await expect(page.locator('#aiChatLog')).not.toContainText('고르신 9:16 그대로');
  await expect(page.locator('#aiChatLog')).toContainText('ℹ 화면에서 고르신 비율(9:16) 대신, 그 뒤 대화에서 하신 말을 따라 써요.');   // 뺀 것은 한 줄로 알린다
});

test('대화가 화면의 길이 · 비율을 이기는 말은 분명한 요청만 — 장면 속 「3초 동안」 · 시각은 아니다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const t = window.SeedanceChatSkill.__test.talk;
    return {
      yes: ['전체 30초로', '30초짜리로 만들어 줘', '1분 영상', '길이는 짧게', '비율은 세로로', '16:9로', '9:16', '세로 영상으로', '정사각형으로', 'a 30-second video'].map(text => [text, t(text)]),
      no: ['3초 동안 웃어', '3시 30분에 만나', '5초 뒤에 뛰어', '3:30에 버스가 와', '세로로 긴 간판', '10분 만에 도착'].map(text => [text, t(text)])
    };
  });
  out.yes.forEach(([text, r]) => expect(r.ratio || r.length, text).toBe(true));
  out.no.forEach(([text, r]) => expect(r.ratio || r.length, text).toBe(false));
});

test('비율만 다르면(고른 뒤 대화로 바꾸지 않았어도) 다시 묻지 않고 코드가 맞춘다 · 되살린 저장본의 빈 값이 그 뒤에 고른 값을 덮지 않는다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { writes: [part(1, 12, '16:9', ZH)] });
  await page.locator('#p_ratio').evaluate(select => { select.value = '9:16'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); AITabs.select('chat'); });
  /* 예전에 저장한 (빈) 고른 값으로 되살려도 방금 고른 9:16 이 남는다 */
  expect(await page.evaluate(() => { const t = window.SeedanceChatSkill.__test, key = t.storeKey(); const data = JSON.parse(localStorage.getItem(key) || '{}'); data.pick = { seconds: 0, ratio: '', ratioT: 1, secondsT: 1 }; data.messages = data.messages || []; localStorage.setItem(key, JSON.stringify(data)); t.restore(); return t.pick().ratio; })).toBe('9:16');
  await page.fill('#aiChatInput', '버스 정류장. 대사는 「오늘도 수고했어」');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes).toHaveLength(1);   // 비율만 달라서는 요금 드는 다시 쓰기를 하지 않는다
  expect((await page.evaluate(() => window.SeedanceVideoPlan())).parts[0].ratio).toBe('9:16');
});

test('Seedance 2.5 · MAGI-2 글이 {} 밖에서 중국어가 아니면 한 번 다시 · 그래도면 ⚠ · 중국어 시각 꼴은 중국어 글에만', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { writes: [part(1, 12, '9:16', BODY1), part(1, 12, '9:16', BODY1)] });
  await page.evaluate(() => { setMakerTool('magi_2', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', '버스 정류장. 대사는 「오늘도 수고했어」');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
  expect(seen.writes).toHaveLength(4);   // 쓰기 · 다시 · 검사 · 검사 다시
  expect(seen.writes[1].messages.at(-1).content).toContain('write the prompt in Simplified Chinese');
  await expect(page.locator('#formatMemo .fm-red').filter({ hasText: '글이 중국어가 아니에요' })).toHaveCount(1);
  expect(await page.evaluate(() => [window.SeedanceChatSkill.__test.timed('She waits （0:05） by the door.', 'en'), window.SeedanceChatSkill.__test.timed('她等着（0:05）', 'zh'), window.SeedanceChatSkill.__test.timed('镜头1 她等着', 'en')])).toEqual([false, true, false]);
});
