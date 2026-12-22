import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chooseSeedance, openMaker } from './helpers.js';

/* 앞 0.5초 무음 + 1.5초 소리(220Hz)가 든 2초짜리 WebM — CI 브라우저도 풀 수 있는 형식 */
const VOICE_FIXTURE = new URL('../fixtures/voice-sample.webm', import.meta.url);

/* 실제 API는 부르지 않는다 — DeepSeek·Gemini 주소를 가짜 응답으로 바꿔 잠금·오류 처리·키 가림을 확인한다 */
const FAKE_DS_KEY = 'sk-test-0000-fake-key';
const FAKE_GEMINI_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfake0000';

function geminiReply(object) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(object) }] } }] }) };
}
function deepSeekReply(object) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(object) } }] }) };
}
/* 업그레이드 대화 요청인지 (B 구성 요청과 구분) */
const isUpgradeChat = body => body.includes('업그레이드 도우미');

async function expectUnlocked(page) {
  for (const id of ['#aiApiKey', '#aiChatFinalizeBtn', '#aiChatSendBtn', '#upChatSendBtn', '#upLink']) await expect(page.locator(id)).toBeEnabled();
}

test('자유대화: 실패해도 잠금이 풀리고 오류 메시지에서 키가 가려진다', async ({ page }) => {
  await openMaker(page);
  let locked = null;
  await page.route('https://api.deepseek.com/**', async route => {
    locked = await page.evaluate(() => ({ busy: AITabs.isBusy(), chat: document.getElementById('aiChatFinalizeBtn').disabled, up: document.getElementById('upChatSendBtn').disabled }));
    await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { message: `bad key ${FAKE_DS_KEY}` } }) });
  });
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.fill('#aiChatInput', '비 오는 골목 15초 영상');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  expect(locked).toEqual({ busy: true, chat: true, up: true });   // 호출 중에는 모든 탭이 잠긴다
  await expect(page.locator('#aiStatus')).not.toContainText(FAKE_DS_KEY);
  await expectUnlocked(page);
  expect(await page.evaluate(() => AITabs.isBusy())).toBe(false);
});

test('자유대화: 실패하면 보낸 메시지가 입력칸으로 되돌아오고 잠금이 풀린다', async ({ page }) => {
  await openMaker(page);
  await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 500, body: 'server error' }));
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabChat');
  await page.fill('#aiChatInput', '쇼츠 광고를 만들고 싶어');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#aiChatInput')).toHaveValue('쇼츠 광고를 만들고 싶어');
  await expectUnlocked(page);
});

test('영상 업그레이드: 파일을 넣으면 바로 분석하고, 대화로 정리한 바꿀 점으로 B를 만든다 (B 적용이 실패해도 대조표가 남고 잠금이 풀린다)', async ({ page }) => {
  await openMaker(page);
  const geminiRequests = [];
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    const request = route.request();
    geminiRequests.push({ url: request.url(), header: request.headers()['x-goog-api-key'], body: request.postData() || '' });
    const isPlan = (request.postData() || '').includes('광고주 피드백');
    await route.fulfill(isPlan
      ? geminiReply({ changes: [{ feedback: '강렬함이 부족', change: '컷 4에 아빠의 강한 대사 추가' }], plan: { subject: '한국 가족', cuts: Array.from({ length: 6 }, (_, i) => ({ scene: `장면 ${i + 1}`, dialog: i === 3 ? '사주천궁이 오케이면, 나도 오케이!' : '', narration: false })) }, voiceNote: '아빠: 굵은 목소리', musicNote: '코믹', editNotes: ['OK! 효과자막'] })
      : geminiReply({ seconds: 17.6, format: 'dialog', summary: '결혼 반대 → 궁합 결과로 허락', cuts: [{ start: 0, end: 4, scene: '거실', camera: '풀샷', speech: '이 결혼 절대 허락 못한다!', speaker: '아빠', sound: '' }], issues: ['아빠 반응이 약함'] }));
  });
  const chatBodies = [];
  await page.route('https://api.deepseek.com/**', async route => {
    const body = route.request().postData() || '';
    if (!isUpgradeChat(body)) return route.fulfill({ status: 503, body: 'busy' });   // B 구성(메이커 적용)은 실패시킨다
    chatBodies.push(JSON.parse(body));
    await route.fulfill(deepSeekReply({
      reply: '좋아요. 컷 4에 "사주천궁이 오케이면, 나도 오케이!"를 넣고 23초로 만들게요.',
      suggestions: ['좋아요'],
      brief: { feedback: '- 강렬함이 부족\n- 컷 4: "사주천궁이 오케이면, 나도 오케이!"', keep: '- 인물 그대로', seconds: 23, format: 'dialog', keepVoice: false, usePhoto: false },
      ready: false
    }));
  });

  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);   // 키 칸은 「⚙ 세부 조정」 안 — 탭을 바꾸면 왼쪽 열이 「🎬 영상 A」로 바뀐다
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabUpgrade');
  await expect(page.locator('#upChatLog')).toContainText('고칠 영상 A를 넣어 주세요');
  /* 왼쪽 열: 기획 카드 자리에 영상 A(링크·첨부)가 나온다 */
  await expect(page.locator('#railUpgrade')).toBeVisible();
  await expect(page.locator('#railPlan')).toBeHidden();
  await expect(page.locator('#railTabPlan')).toContainText('🎬 영상 A');
  await expect(page.locator('#upLink')).toBeVisible();
  /* 대화창의 「📎 영상 파일 첨부」로도 넣을 수 있다 (휴대폰은 왼쪽 열이 따로 있어서) */
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#upChatSuggest .ai-chip', { hasText: '📎 영상 파일 첨부' }).click();
  await (await chooser).setFiles({ name: 'a.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not really a video') });
  /* 넣자마자 분석 → 도우미가 A 요약과 고칠 점으로 말을 건다 */
  await expect(page.locator('#upAnalysis')).toHaveValue(/이 결혼 절대 허락 못한다!/);
  await expect(page.locator('#upChatLog')).toContainText('영상 A를 봤어요. 결혼 반대 → 궁합 결과로 허락');
  await expect(page.locator('#upChatLog')).toContainText('아빠 반응이 약함');
  await expect(page.locator('#upChatSuggest')).toContainText('A 목소리 그대로');   // 파일이라 목소리 유지를 고를 수 있다
  expect(geminiRequests[0].header).toBe(FAKE_GEMINI_KEY);
  expect(geminiRequests[0].url).not.toContain(FAKE_GEMINI_KEY);
  expect(geminiRequests[0].body).toContain('inlineData');

  await page.fill('#upChatInput', '강렬함이 부족하대. 4번째에 사주천궁이라면 ok 넣어 주고 23초로');
  await page.locator('#upChatInput').press('Enter');
  await expect(page.locator('#upChatLog')).toContainText('23초로 만들게요');
  await expect(page.locator('#upChatInput')).toHaveValue('');
  /* 대화 요청: A 분석은 system에, 지금까지의 brief는 마지막 사용자 말 앞에 붙는다 · 생각 모드(low) · JSON 모드 */
  expect(chatBodies).toHaveLength(1);
  expect(chatBodies[0].messages[0].content).toContain('이 결혼 절대 허락 못한다!');
  expect(chatBodies[0].messages.at(-1).content).toContain('[지금까지 정리한 brief]');
  expect(chatBodies[0].messages.at(-1).content).toContain('4번째에 사주천궁이라면 ok');
  expect(chatBodies[0]).toMatchObject({ reasoning_effort: 'high', max_tokens: 393216, response_format: { type: 'json_object' } });

  /* 빠른 답의 「🎬 B 만들기」 → 정리한 바꿀 점·길이로 B 기획 요청 */
  await page.locator('#upChatSuggest .ai-chip', { hasText: '🎬 B 만들기' }).click();
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  const plan = geminiRequests.find(item => item.body.includes('광고주 피드백'));
  expect(plan.body).toContain('사주천궁이 오케이면, 나도 오케이!');
  expect(plan.body).toContain('B 길이는 23초');
  expect(plan.body).toContain('인물 그대로');
  await expect(page.locator('#upResult')).toContainText('컷 4에 아빠의 강한 대사 추가');
  await expect(page.locator('#upResult')).toContainText('사주천궁이 오케이면, 나도 오케이!');
  await expect(page.locator('#aiStatus')).not.toContainText(FAKE_DS_KEY);
  await expectUnlocked(page);
  /* 실패는 대화에도 남고(키는 가린다), 「🎬 B 만들기」로 다시 한다 — 이 말풍선은 대화 AI 에게 보내지 않는다 */
  await expect(page.locator('#upChatLog')).toContainText('⚠ 영상 B를 만들지 못했어요');
  await expect(page.locator('#upChatLog')).not.toContainText(FAKE_DS_KEY);
  await expect(page.locator('#upChatSuggest .ai-chip', { hasText: '🎬 B 만들기' })).toBeVisible();
  await page.fill('#upChatInput', '좋아요');
  await page.locator('#upChatInput').press('Enter');
  await expect.poll(() => chatBodies.length).toBe(2);
  expect(JSON.stringify(chatBodies[1].messages)).not.toContain('영상 B를 만들지 못했어요');
});

/* B 구성(메이커 적용)을 가짜로 성공시킨다 — 기획 카드의 컷대로 메이커에 넣는다 */
async function fakeComposer(page) {
  await page.evaluate(() => {
    window.__made = [];
    window.addEventListener('seedance:make-video', event => window.__made.push(event.detail || null));
    window.runAIComposer = async (apiKey, model, request, opts) => {
      const plan = opts.plan;
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'drama').basic, plan.axes);
      const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
      content.subject = '韩国家庭';
      const value = { axes, content, timeline: plan.cuts.map((cut, i) => ({ scene: `家人镜头${i + 1}`, dialog: cut.dialog || '', cam: '中景', narration: false, light: '', sfx: '' })) };
      applyAIComposition(value);
      return { task: plan.axes.task ? plan.axes.task[0] : 't2v', value };
    };
  });
}

test('영상 업그레이드: B 적용이 성공하면 — 30초 넘는 A는 30초로 줄였다고 알리고, 소리 생성을 켜고, 「바로 영상 만들기」는 대화 탭 사진 없이 연다 · 로그아웃하면 결과도 비운다', async ({ page }) => {
  await chooseSeedance(page);   // 30초가 한계인 도구
  await openMaker(page);
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    const isPlan = (route.request().postData() || '').includes('광고주 피드백');
    await route.fulfill(isPlan
      ? geminiReply({ changes: [{ feedback: '더 밝게', change: '컷 1 조명을 밝게' }], plan: { subject: '한국 가족', cuts: Array.from({ length: 6 }, (_, i) => ({ scene: `장면 ${i + 1}`, dialog: '', narration: false })) }, voiceNote: '', musicNote: '', editNotes: [] })
      : geminiReply({ seconds: 45, format: 'dialog', summary: '가족 광고', cuts: [{ start: 0, end: 45, scene: '거실', camera: '풀샷', speech: '안녕', speaker: '아빠', sound: '' }] }));
  });
  const chatBodies = [];
  await page.route('https://api.deepseek.com/**', async route => {
    chatBodies.push(route.request().postData() || '');
    await route.fulfill(deepSeekReply({ reply: '더 밝게 바꿀게요. 바로 만들게요.', suggestions: [], brief: { feedback: '- 더 밝게', keep: '', seconds: null, format: 'dialog', keepVoice: false, usePhoto: false }, ready: true }));
  });
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await fakeComposer(page);
  await page.evaluate(() => { document.getElementById('p_audio').value = 'false'; window.SeedanceChatPhotos = () => ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='];
  });
  await page.click('#aiTabUpgrade');
  await page.setInputFiles('#upFile', { name: 'a.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not really a video') });
  await expect(page.locator('#upAnalysis')).toHaveValue(/가족 광고|안녕/);
  await page.fill('#upChatInput', '더 밝게, 바로 만들어 줘');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#upChatLog')).toContainText('영상 B 프롬프트를 메이커에 적용했어요 — 30초');
  await expect(page.locator('#upChatLog')).toContainText('⚠ 45초는 한 번에 만들 수 없어 30초로 줄였어요');
  expect(chatBodies[0]).toContain('B는 한 번에 30초까지만 만들 수 있다');
  expect(await page.evaluate(() => document.getElementById('p_audio').value)).toBe('true');   // 결과 안내의 「소리 생성 켬」 그대로
  await expect(page.locator('#upResult')).toContainText('소리 생성 켬');
  /* 바로 영상 만들기 — 대화 탭의 사진을 B의 참조로 붙이지 않는다 */
  await page.locator('#upChatSuggest .ai-chip', { hasText: '🎞 바로 영상 만들기' }).click();
  await expect.poll(() => page.evaluate(() => window.__made.length)).toBe(1);
  expect(await page.evaluate(() => window.__made[0])).toEqual({ refs: [] });
  expect(await page.evaluate(() => window.SeedanceMakerRefs)).toEqual({ refs: [] });   // 다른 입구로 열어도 사진을 붙이지 않는다
  /* 로그아웃하면 결과 내용도 지운다 (숨기기만 하지 않는다) */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  expect(await page.evaluate(() => document.getElementById('upResult').textContent)).toBe('');
});

test('영상 업그레이드: A 목소리를 쓰는 B는 「바로 영상 만들기」를 내지 않고 고른 영상 도구(기본 Happy Wan)에 직접 올리라고 알린다 (만들기 창은 음성 참조를 받지 않는다)', async ({ page }) => {
  await openMaker(page);
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    const isPlan = (route.request().postData() || '').includes('광고주 피드백');
    await route.fulfill(isPlan
      ? geminiReply({ changes: [], plan: { subject: '상담사', cuts: Array.from({ length: 3 }, (_, i) => ({ scene: `장면 ${i + 1}`, dialog: i === 0 ? '안녕하세요' : '', narration: false })) }, voiceNote: '음성 1 그대로', musicNote: '', editNotes: [] })
      : geminiReply({ seconds: 2, format: 'dialog', summary: '상담사 소개', cuts: [{ start: 0, end: 2, scene: '상담사', camera: '고정', speech: '안녕하세요', speaker: '상담사', sound: '' }] }));
  });
  await page.route('https://api.deepseek.com/**', route => route.fulfill(deepSeekReply({ reply: '목소리 그대로 만들게요.', suggestions: [], brief: { feedback: '', keep: '', seconds: null, format: 'dialog', keepVoice: true, usePhoto: false }, ready: true })));
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await fakeComposer(page);
  await page.click('#aiTabUpgrade');
  await page.setInputFiles('#upFile', { name: 'voice-sample.webm', mimeType: 'video/webm', buffer: readFileSync(VOICE_FIXTURE) });
  await expect(page.locator('#upAnalysis')).toHaveValue(/안녕하세요/);
  await page.fill('#upChatInput', '목소리 그대로 바로 만들어 줘');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#upChatLog')).toContainText('영상 B 프롬프트를 메이커에 적용했어요');
  await expect(page.locator('#upChatLog')).toContainText('「🎞 바로 영상 만들기」로는 만들 수 없어요');
  await expect(page.locator('#upChatSuggest .ai-chip', { hasText: '📋 작업 기록 복사' })).toBeVisible();
  await expect(page.locator('#upChatSuggest .ai-chip', { hasText: '🎞 바로 영상 만들기' })).toHaveCount(0);
  await expect(page.locator('#upResult')).toContainText('이미지 참조는 넣지 않습니다');
  /* 손으로 쳐도 열지 않는다 */
  await page.fill('#upChatInput', '🎞 바로 영상 만들기');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#aiStatus')).toContainText('Happy Wan에 직접 올려 주세요');
  expect(await page.evaluate(() => window.__made.length)).toBe(0);
  /* 복사 단추·「영상 만들기」 같은 다른 입구도 막는다 (만들기 창이 이것을 본다) */
  expect(await page.evaluate(() => window.SeedanceMakerRefs && window.SeedanceMakerRefs.block)).toContain('Happy Wan에 직접 올려 주세요');
});

test('영상 업그레이드: 길이를 말했다가 "A 길이대로"로 바꾸면 지난번 길이로 "줄였어요"라고 하지 않는다', async ({ page }) => {
  await chooseSeedance(page);   // 30초가 한계인 도구
  await openMaker(page);
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    const isPlan = (route.request().postData() || '').includes('광고주 피드백');
    await route.fulfill(isPlan
      ? geminiReply({ changes: [], plan: { subject: '한국 가족', cuts: Array.from({ length: 4 }, (_, i) => ({ scene: `장면 ${i + 1}`, dialog: '', narration: false })) }, voiceNote: '', musicNote: '', editNotes: [] })
      : geminiReply({ seconds: 20, format: 'dialog', summary: '가족 광고', cuts: [{ start: 0, end: 20, scene: '거실', camera: '풀샷', speech: '안녕', speaker: '아빠', sound: '' }] }));
  });
  const briefs = [{ seconds: 45 }, { seconds: null }];
  let turn = 0;
  await page.route('https://api.deepseek.com/**', async route => {
    const brief = Object.assign({ feedback: '- 더 밝게', keep: '', format: 'dialog', keepVoice: false, usePhoto: false }, briefs[Math.min(turn++, 1)]);
    await route.fulfill(deepSeekReply({ reply: '바로 만들게요.', suggestions: [], brief, ready: true }));
  });
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await fakeComposer(page);
  await page.click('#aiTabUpgrade');
  await page.setInputFiles('#upFile', { name: 'a.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not really a video') });
  await expect(page.locator('#upAnalysis')).toHaveValue(/가족 광고|안녕/);
  await page.fill('#upChatInput', '45초로 바로 만들어 줘');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#upChatLog')).toContainText('⚠ 45초는 한 번에 만들 수 없어 30초로 줄였어요');
  await page.fill('#upChatInput', '아니 A 길이대로 해 줘');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#upChatLog')).toContainText('영상 B 프롬프트를 메이커에 적용했어요 — 20초');
  const log = await page.locator('#upChatLog').textContent();
  expect(log.split('줄였어요').length - 1).toBe(1);   // 첫 번째 B 에만
});

test('영상 업그레이드: 유튜브 링크는 Gemini가 직접 보고(파일을 올리지 않음), 길이·비율은 분석 결과로 채운다', async ({ page }) => {
  await openMaker(page);
  const bodies = [];
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    bodies.push(route.request().postData() || '');
    await route.fulfill(geminiReply({ seconds: 15, ratio: '9:16', format: 'song', summary: '치킨 CM송', cuts: [{ start: 0, end: 15, scene: '치킨집', camera: '클로즈업', speech: '바삭바삭 치킨', speaker: '보컬', sound: '' }] }));
  });
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.click('#aiTabUpgrade');
  /* 아직 영상 A가 없을 때 대화창에 링크를 보내도 그 영상으로 시작한다 */
  await page.fill('#upChatInput', 'https://youtu.be/AbCdEfGhI_1?si=xyz 이거 고쳐 줘');
  await page.locator('#upChatInput').press('Enter');
  await expect(page.locator('#upChatLog')).toContainText('영상 A를 봤어요. 치킨 CM송');
  expect(bodies).toHaveLength(1);
  const request = JSON.parse(bodies[0]);
  expect(request.contents[0].parts[0]).toEqual({ fileData: { fileUri: 'https://www.youtube.com/watch?v=AbCdEfGhI_1' } });
  expect(bodies[0]).not.toContain('inlineData');
  await expect(page.locator('#upLink')).toHaveValue('https://www.youtube.com/watch?v=AbCdEfGhI_1');
  await expect(page.locator('#upMeta')).toHaveText('유튜브 · 15초 · 9:16 · 컷 1개');
  await expect(page.locator('#upAnalysis')).toHaveValue(/CM송 · 길이 15초 · 비율 9:16/);
  await expect(page.locator('#upChatSuggest')).not.toContainText('A 목소리 그대로');   // 링크는 목소리를 뽑을 수 없다
  await expect(page.locator('#upBuildBtn')).toBeEnabled();

  await expect(page.locator('#upChatInput')).toHaveValue('이거 고쳐 줘');   // 링크와 함께 쓴 말은 입력칸에 남는다

  /* 같은 링크를 다시 넣어도 대화를 지우거나 다시 분석하지 않는다 */
  await page.click('#upLinkBtn');
  await expect(page.locator('#aiStatus')).toContainText('이미 넣어서 분석한 영상 A');
  expect(bodies).toHaveLength(1);
  await expect(page.locator('#upChatLog')).toContainText('치킨 CM송');

  /* 유튜브가 아닌 링크(비슷한 주소 포함)는 파일로 넣으라고 알린다 */
  for (const link of ['https://example.com/video.mp4', 'https://notyoutube.com/watch?v=AbCdEfGhI_9', 'https://youtu.be/AbCdEfGhI_12x']) {
    await page.fill('#upLink', link);
    await page.click('#upLinkBtn');
    await expect(page.locator('#aiStatus')).toContainText('파일 첨부');
  }
  expect(bodies).toHaveLength(1);
  await expect(page.locator('#upChatLog')).toContainText('치킨 CM송');   // 넣었던 A는 그대로

  /* 로그아웃하면 영상 A·대화를 비운다 (같은 컴퓨터의 다음 사람에게 보이지 않게) */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  await expect(page.locator('#upChatLog')).not.toContainText('치킨 CM송');
  await expect(page.locator('#upLink')).toHaveValue('');
  await expect(page.locator('#upAnalysis')).toHaveValue('');
  await expect(page.locator('#upMeta')).toHaveText('');
});

test('영상 업그레이드: Gemini 키 없이 넣으면 「다시 분석하기」로 이어서 분석하고, 「＋ 새로 시작」은 대화까지 비운다', async ({ page }) => {
  await openMaker(page);
  let calls = 0;
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    calls++;
    await route.fulfill(geminiReply({ seconds: 10, format: 'dialog', summary: '상담 광고', cuts: [{ start: 0, end: 10, scene: '상담실', camera: '미디엄', speech: '안녕하세요', speaker: '상담사', sound: '' }] }));
  });
  await page.click('#aiTabUpgrade');
  await page.fill('#upLink', 'https://www.youtube.com/shorts/AbCdEfGhI_2');
  await page.click('#upLinkBtn');
  await expect(page.locator('#aiStatus')).toContainText('영상 분석은 Gemini가 하는데');
  await expect(page.locator('#upGeminiKey')).toBeFocused();   // 왼쪽 열이 「⚙ 세부 조정」으로 바뀌고 키 칸에 커서
  await expect(page.locator('#upGeminiKey')).toBeVisible();
  expect(calls).toBe(0);
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.locator('#upChatLog .ai-chip', { hasText: '다시 분석하기' }).click();
  await expect(page.locator('#upChatLog')).toContainText('영상 A를 봤어요. 상담 광고');
  expect(calls).toBe(1);

  await page.click('#upResetBtn');
  await expect(page.locator('#upChatLog')).toContainText('고칠 영상 A를 넣어 주세요');
  await expect(page.locator('#upChatLog')).not.toContainText('상담 광고');
  await expect(page.locator('#upLink')).toHaveValue('');
  await expect(page.locator('#upBuildBtn')).toBeDisabled();
  await expect(page.locator('#upMeta')).toHaveText('');
});

test('영상 업그레이드: Kling 4.5 는 참고 소리를 받지 않아 A 목소리 유지면 B 기획(요금)을 부르기 전에 멈추고 까닭을 알린다', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => setMakerTool('kling_4_5_preview', { source: 'picker', persist: false }));
  let plans = 0;
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    if ((route.request().postData() || '').includes('광고주 피드백')) plans += 1;
    await route.fulfill(geminiReply({ seconds: 2, format: 'dialog', summary: '상담사 소개', cuts: [{ start: 0, end: 2, scene: '굿당 앞 상담사', camera: '고정 미디엄', speech: '안녕하세요', speaker: '상담사', sound: '' }] }));
  });
  await page.route('https://api.deepseek.com/**', route => route.fulfill(deepSeekReply({ reply: '바로 만들게요.', suggestions: [], brief: { feedback: '- 더 자연스럽게', keep: '', seconds: null, format: 'dialog', keepVoice: true, usePhoto: false }, ready: true })));
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabUpgrade');
  await page.setInputFiles('#upFile', { name: 'voice-sample.webm', mimeType: 'video/webm', buffer: readFileSync(VOICE_FIXTURE) });
  await expect(page.locator('#upAnalysis')).toHaveValue(/안녕하세요/);
  await page.fill('#upChatInput', '목소리는 그대로. 바로 만들어 줘');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#aiStatus')).toContainText('Kling 4.5는 참고 소리를 받지 않아');
  expect(plans).toBe(0);
  await expectUnlocked(page);
});

test('영상 업그레이드 · 목소리 음색 유지: 대화로 정한 목소리 유지면 A에서 목소리 WAV를 뽑고, B를 참조 영상(음성 1)으로 구성 요청한다', async ({ page }) => {
  await openMaker(page);
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    const isPlan = (route.request().postData() || '').includes('광고주 피드백');
    await route.fulfill(isPlan
      ? geminiReply({ changes: [{ feedback: '더 자연스럽게, 카메라 움직임', change: '컷마다 느린 푸시인·옆으로 이동' }], plan: { subject: '한복 입은 상담사', cuts: Array.from({ length: 4 }, (_, i) => ({ scene: `장면 ${i + 1}`, dialog: i === 0 ? '안녕하세요, 용신당입니다.' : '', narration: false, camera: '느린 푸시인' })) }, voiceNote: '음성 1(A 목소리)의 음색 그대로, 차분하게', musicNote: '잔잔한 국악', editNotes: [] })
      : geminiReply({ seconds: 2, format: 'dialog', summary: '상담사 소개', cuts: [{ start: 0, end: 2, scene: '굿당 앞 상담사', camera: '고정 미디엄', speech: '안녕하세요', speaker: '상담사', sound: '' }] }));
  });
  let composerBody = '';
  await page.route('https://api.deepseek.com/**', async route => {
    const body = route.request().postData() || '';
    if (isUpgradeChat(body)) {
      return route.fulfill(deepSeekReply({ reply: 'A 목소리 그대로, 더 자연스럽게 카메라를 움직일게요. 바로 만들게요.', suggestions: [], brief: { feedback: '- 더 자연스럽게, 카메라 움직임', keep: '', seconds: null, format: 'dialog', keepVoice: true, usePhoto: false }, ready: true }));
    }
    composerBody = body;
    await route.fulfill({ status: 503, body: 'busy' });
  });

  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabUpgrade');
  await page.setInputFiles('#upFile', { name: 'voice-sample.webm', mimeType: 'video/webm', buffer: readFileSync(VOICE_FIXTURE) });
  await expect(page.locator('#upAnalysis')).toHaveValue(/안녕하세요/);
  /* 「바로 만들어 줘」 → 도우미가 ready를 주면 B 만들기가 이어서 돈다 */
  await page.fill('#upChatInput', '더 자연스럽게 카메라 움직이고 목소리는 그대로. 바로 만들어 줘');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');   // B 구성(DeepSeek)은 가짜로 실패시킴

  /* 목소리 파일: 앞 무음을 건너뛰어 약 0.4초부터, 1.5초 남짓, 올바른 WAV */
  const link = page.locator('#upVoiceDownload');
  await expect(link).toHaveAttribute('download', '음성1_A목소리.wav');
  await expect(page.locator('#upResult')).toContainText('음성 1로 올립니다');
  const wav = await page.evaluate(async href => {
    const bytes = new Uint8Array(await (await fetch(href)).arrayBuffer());
    const view = new DataView(bytes.buffer);
    return { riff: String.fromCharCode(...bytes.slice(0, 4)), wave: String.fromCharCode(...bytes.slice(8, 12)), channels: view.getUint16(22, true), rate: view.getUint32(24, true), dataBytes: view.getUint32(40, true) };
  }, await link.getAttribute('href'));
  expect(wav.riff).toBe('RIFF');
  expect(wav.wave).toBe('WAVE');
  expect(wav.channels).toBe(1);
  const seconds = wav.dataBytes / 2 / wav.rate;
  expect(seconds).toBeGreaterThan(1.3);
  expect(seconds).toBeLessThan(1.8);

  /* DeepSeek 구성 요청은 참조 영상(r2v) + 음성 참조로 간다 */
  expect(composerBody).toContain('r2v');
  expect(composerBody).toContain('audiovoice');
  expect(composerBody).toContain('음성 1');
  await expectUnlocked(page);
});
