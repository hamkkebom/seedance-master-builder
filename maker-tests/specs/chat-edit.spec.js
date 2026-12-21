import { test, expect } from '@playwright/test';
import { openMaker, chooseChineseHappyWan, chooseCardChat } from './helpers.js';
/* 노래 영상과 같은 기획 카드 길을 시험한다 (「글로 시작」은 2026-12-19 부터 카드 없이 스킬로 — chat-skill.spec.js) */
test.beforeEach(({ page }) => chooseCardChat(page));

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 버그: 한 번 마무리한 뒤 대화로 고치면 기획 카드만 바뀌고 프롬프트(장면·카메라·조명 등)는 그대로였다.
   고친 뒤: 마무리한 뒤 대화로 기획 카드가 바뀌면 자동으로 다시 마무리한다. 카드가 그대로면 다시 하지 않는다. */
const cut = (scene, dialog = '') => ({ scene, dialog, narration: false, camera: '', light: '', sound: '' });
const PLAN = {
  kind: '단편 드라마', goal: '유튜브 쇼츠', ratio: '9:16', duration: '15s',
  subject: '30대 여성', event: '연애운을 보고 안심한다', scene: '저녁 카페', dialog: '역시 사주천궁이네', tone: '따뜻함',
  hook: '', cta: '', ending: '웃는 얼굴',
  cuts: [cut('카페'), cut('결과'), cut('안도'), cut('웃음', '역시 사주천궁이네')],
  photos: [], open: [], overrides: [],
  axes: { task: ['t2v'], duration: ['15s'], genre: ['drama'], lang: ['ko'] }
};
const EDITED = { ...PLAN, scene: '바닷가', cuts: [cut('바닷가 산책'), cut('결과'), cut('안도'), cut('웃음', '역시 사주천궁이네')] };

test('마무리한 뒤 대화로 고치면 자동으로 다시 마무리하고, 바뀐 게 없으면 다시 하지 않는다', async ({ page }) => {
  await openMaker(page);
  const plans = [PLAN, EDITED, EDITED];
  let chat = 0;
  const finals = [];   // 「마무리」(장면을 중국어로 쓰는 메이커 AI) 요청 — 대화 요청과 달리 기획 도우미 규칙이 없다
  await page.route('https://api.deepseek.com/**', route => {
    const body = route.request().postData() || '';
    if (!body.includes('[만든 뒤 수정]')) {
      finals.push(body);   // 여기서는 불렸는지만 본다 — 빈 답을 돌려줘 마무리는 실패로 끝남
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }) });
    }
    const plan = plans[Math.min(chat++, plans.length - 1)];
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: `답 ${chat}`, suggestions: [], plan }) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');

  const send = async (text, reply) => {
    await page.fill('#aiChatInput', text);
    await page.click('#aiChatSendBtn');
    await expect(page.locator('#aiChatLog')).toContainText(reply);
    await page.waitForFunction(() => !AITabs.isBusy());
  };
  await send('15초 사주 광고', '답 1');
  expect(finals.length).toBe(0);   // 아직 마무리 전이면 자동으로 하지 않음

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:finalized')));   // 마무리했다고 표시
  await send('장소를 바닷가로 바꿔 줘', '답 2');
  await expect.poll(() => finals.length).toBeGreaterThan(0);   // 카드가 바뀌어 다시 마무리
  expect(finals[0]).toContain('바닷가');   // 바뀐 카드로 마무리
  await page.waitForFunction(() => !AITabs.isBusy());
  const afterEdit = finals.length;
  await expect(page.locator('#aiChatPlan')).toContainText('바닷가');

  await send('고마워', '답 3');
  expect(finals.length).toBe(afterEdit);   // 카드가 그대로면 다시 하지 않음
});

/* 버그: 가끔 AI 답 형식이 어긋나면(빈 답 · reply 없음 · 길이 제한) 서버는 정상인데 화면엔 「대화 실패」가 떴다.
   고친 뒤: 사용자에게 보이기 전에 한 번 자동으로 다시 묻는다(잘렸으면 더 길게). 두 번째도 어긋나면 그때 알린다 */
const ok = text => ({ finish_reason: 'stop', message: { content: JSON.stringify({ reply: text, suggestions: [], plan: PLAN }) } });
for (const [name, first] of [
  ['reply 칸이 빠진 답', { finish_reason: 'stop', message: { content: JSON.stringify({ suggestions: [], plan: PLAN }) } }],
  ['길이 제한으로 잘린 답', { finish_reason: 'length', message: { content: '{"reply":"잘' } }],
  ['빈 답(두 번 연속)', { finish_reason: 'stop', message: { content: '' } }],
]) {
  test(`대화: ${name}이 오면 자동으로 한 번 더 물어 정상 답을 보여 준다`, async ({ page }) => {
    await openMaker(page);
    const bodies = [];
    await page.route('https://api.deepseek.com/**', route => {
      bodies.push(JSON.parse(route.request().postData() || '{}'));
      // 빈 답은 callDeepSeek 안에서 이미 한 번 다시 물으므로 두 번 비게 한 뒤 정상 답
      const bad = name.startsWith('빈 답') ? bodies.length <= 2 : bodies.length === 1;
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [bad ? first : ok('다시 받은 답')] }) });
    });
    await page.fill('#aiApiKey', 'sk-test-live-0000');
    await page.fill('#aiChatInput', '15초 사주 광고');
    await page.click('#aiChatSendBtn');
    await expect(page.locator('#aiChatLog')).toContainText('다시 받은 답');
    await expect(page.locator('#aiChatLog')).toContainText('15초 사주 광고');   // 보낸 메시지가 되돌려지지 않음
    // 생각 모드에서 잘렸으면 생각을 빼고 길이를 모두 답에 쓴다 (모델 한계까지 쓴 것이다)
    if (name.startsWith('길이')) expect(bodies[1]).toMatchObject({ thinking: { type: 'disabled' }, max_tokens: 393216 });
  });
}

/* 대화도 생각 모드(low)로 답한다. 생각 모드가 거부되면(400·422) 그 답만 예전처럼 생각 없이 다시 묻는다 */
async function chatWith(page, statusFor) {
  await openMaker(page);
  const bodies = [];
  await page.route('https://api.deepseek.com/**', route => {
    const body = JSON.parse(route.request().postData() || '{}');
    bodies.push(body);
    const status = statusFor(body, bodies.length);
    if (status !== 200) return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: { message: 'rejected' } }) });
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [ok('생각 없이 받은 답')] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '15초 사주 광고');
  await page.click('#aiChatSendBtn');
  return bodies;
}
for (const status of [400, 422]) {
  test(`대화: 생각 모드로 묻고, 거부되면(${status}) 생각 없이 한 번 더 물어 답을 보여 준다`, async ({ page }) => {
    const bodies = await chatWith(page, body => body.reasoning_effort === 'high' ? status : 200);
    await expect(page.locator('#aiChatLog')).toContainText('생각 없이 받은 답');
    expect(bodies.length).toBe(2);
    expect(bodies[0]).toMatchObject({ reasoning_effort: 'high', max_tokens: 393216, response_format: { type: 'json_object' } });
    expect(bodies[0].thinking).toBeUndefined();
    expect(bodies[0].temperature).toBeUndefined();   // 생각 모드에서는 temperature가 무시된다
    expect(bodies[1]).toMatchObject({ thinking: { type: 'disabled' }, temperature: 0.6, max_tokens: 393216 });
  });
}
test('대화: 생각 없이 다시 물은 것도 거부되면 두 번만 묻고 보낸 글을 입력창에 되돌린다', async ({ page }) => {
  const bodies = await chatWith(page, () => 400);
  await expect.poll(() => page.inputValue('#aiChatInput')).toBe('15초 사주 광고');
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  expect(bodies.length).toBe(2);
});
test('대화: 서버 오류(500)는 생각 모드 탓이 아니므로 생각 없이 다시 묻지 않는다', async ({ page }) => {
  const bodies = await chatWith(page, () => 500);
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  expect(bodies.length).toBe(1);
});

test('대화: 두 번 다 형식이 어긋나면 그때 실패를 알리고 보낸 글을 입력창에 되돌린다', async ({ page }) => {
  await openMaker(page);
  let n = 0;
  await page.route('https://api.deepseek.com/**', route => { n++;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ plan: PLAN }) } }] }) }); });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '15초 사주 광고');
  await page.click('#aiChatSendBtn');
  await expect.poll(() => page.inputValue('#aiChatInput')).toBe('15초 사주 광고');
  expect(n).toBe(2);   // 자동으로 한 번만 더 묻고 멈춤
});

/* 실사용(2026-12-05, 노래 영상 대화): DeepSeek 가 글(reply) 안에 줄바꿈을 날것으로 넣어 JSON 규칙을 어겼다 →
   메이커가 읽지 못해 기획 카드 없이 날 JSON 이 말풍선에 떴다. 고친 뒤: 따옴표 안의 제어 문자만 고쳐 한 번 더 읽는다 */
for (const [name, wrap] of [['줄바꿈·탭을 날것으로 넣은 답', s => s], ['```json 울타리를 두른 답', s => '```json\n' + s + '\n```']]) {
  test(`대화: ${name}도 읽어 기획 카드를 채운다 (다시 묻지 않는다)`, async ({ page }) => {
    await openMaker(page);
    let n = 0;
    const raw = JSON.stringify({ reply: '1편(0~30초)\n1컷 골목\t초입', suggestions: ['이대로 마무리할게'], plan: PLAN }).replace(/\\n/g, '\n').replace(/\\t/g, '\t');
    expect(() => JSON.parse(raw)).toThrow();   // 그대로는 JSON 이 아니다
    await page.route('https://api.deepseek.com/**', route => { n++;
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: wrap(raw) } }] }) }); });
    await page.fill('#aiApiKey', 'sk-test-live-0000');
    await page.fill('#aiChatInput', '15초 사주 광고');
    await page.click('#aiChatSendBtn');
    await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem('seedanceChatSession') || '{}').plan || {}).scene)).toBe('저녁 카페');   // 「글로 시작」은 카드를 보이지 않지만 기획은 읽어 둔다 (길이·비율·편)
    await page.waitForFunction(() => !AITabs.isBusy());
    const bubble = page.locator('#aiChatLog .ai-msg.assistant').last();
    await expect(bubble).toContainText('1컷 골목');
    await expect(bubble).not.toContainText('"reply"');
    await expect(page.locator('#aiChatSuggest')).toContainText('이대로 마무리할게');
    expect(n).toBe(1);
    /* 따옴표 밖은 건드리지 않고, 이미 맞는 이스케이프(\" · \\)는 그대로 */
    expect(await page.evaluate(() => [
      parseAIJson('{"a":"x\ny","b":"q\\"r\\\\"}').value,
      parseAIJson('{\n "a":"x\ny"\n}').value,   // 따옴표 밖 줄바꿈은 그대로, 안만 고친다
      parseAIJson('그냥 글').value,
    ])).toEqual([{ a: 'x\ny', b: 'q"r\\' }, { a: 'x\ny' }, null]);
  });
}

/* 실사용(2026-12-18, 자유대화): 생각 모드의 긴 답이 깨진 채 왔다 — 맨 끝 닫는 괄호 하나가 없거나, 앞의 reply 가 통째로 없었다.
   메이커가 받은 글을 그대로 띄워 날 JSON 이 세 번 말풍선에 떴다. 고친 뒤: 빠진 괄호는 채워 읽고, 그래도 못 읽으면 한 번 더 묻고,
   또 깨졌으면 reply 글만 건지고, 그것도 없으면 실패를 알린다 — 어떤 경우에도 날 JSON 은 보이지 않는다 */
async function chatAnswers(page, contents, say = '15초 사주 광고') {
  await openMaker(page);
  let n = 0;
  const bodies = [];
  await page.route('https://api.deepseek.com/**', route => {
    bodies.push(route.request().postData() || '');
    const content = contents[Math.min(n, contents.length - 1)]; n++;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', say);
  await page.click('#aiChatSendBtn');
  return Object.assign(() => n, { bodies });
}
const savedPlan = page => page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession') || '{}').plan || null);
async function sendMore(page, text) {
  await page.fill('#aiChatInput', text);
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(200);
  await page.waitForFunction(() => !AITabs.isBusy());
}
const GOOD = JSON.stringify({ reply: '쇼츠 세로 20초로 다시 짰습니다', suggestions: ['좋아요'], plan: PLAN });
const NO_END = GOOD.slice(0, -1);   // 맨 끝 } 하나 빠짐
const NO_FRONT = GOOD.slice(GOOD.indexOf('['));   // {"reply":…,"suggestions": 까지 빠짐
test('대화: 맨 끝 닫는 괄호가 빠진 답도 채워 읽는다 (다시 묻지 않는다)', async ({ page }) => {
  expect(() => JSON.parse(NO_END)).toThrow();
  const calls = await chatAnswers(page, [NO_END]);
  await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem('seedanceChatSession') || '{}').plan || {}).scene)).toBe('저녁 카페');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toHaveText(/쇼츠 세로 20초로 다시 짰습니다/);
  await expect(page.locator('#aiChatLog')).not.toContainText('"reply"');
  expect(calls()).toBe(1);
  expect(await page.evaluate(() => [
    parseAIJson('{"a":{"b":[1,2]}').value,
    parseAIJson('{"a":"끝이 잘린 글').value,   // 글 도중에 끊긴 답은 채우지 않는다 (내용이 빠졌다)
    parseAIJson('["x"],"plan":{}}').value,   // 앞이 빠진 답은 고쳐 읽지 않는다
  ])).toEqual([{ a: { b: [1, 2] } }, null, null]);
});
test('대화: 앞(reply)이 빠진 답은 띄우지 않고 한 번 더 물어 제대로 된 답을 보여 준다', async ({ page }) => {
  const calls = await chatAnswers(page, [NO_FRONT, GOOD]);
  await expect(page.locator('#aiChatLog')).toContainText('쇼츠 세로 20초로 다시 짰습니다');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#aiChatLog')).not.toContainText('"plan"');
  await expect(page.locator('#aiChatLog')).not.toContainText('좋아요"');
  expect(calls()).toBe(2);
});
test('대화: 다시 물어도 깨졌으면 reply 글만 건져 보여 준다', async ({ page }) => {
  const broken = '{"reply":"건진 답\\n둘째 줄","suggestions":["a"],"plan":{"scene":"x" "cuts":[]}}';   // 가운데가 어긋남
  const calls = await chatAnswers(page, [NO_FRONT, broken]);
  await expect(page.locator('#aiChatLog')).toContainText('건진 답');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#aiChatLog')).not.toContainText('"reply"');
  await expect(page.locator('#aiChatLog')).not.toContainText('"plan"');
  expect(calls()).toBe(2);
});
/* 2026-12-21 실사용 기록 검토: 글만 건진 답은 기획 카드 · 메이커를 바꾸지 못하는데 아무 말이 없었다 — 사용자는 답에 적힌 대로 바뀐 줄 알았다 */
test('대화: 글만 건진 답이면 기획이 바뀌지 않았다고 답 앞에 알리고, 「방금 답대로 기획에 반영해 줘」로 다시 받는다', async ({ page }) => {
  const broken = '{"reply":"로고를 넣고 대사를 줄였어요","suggestions":["a"],"plan":{"scene":"x" "cuts":[]}}';
  const calls = await chatAnswers(page, [NO_FRONT, broken, GOOD]);
  await expect(page.locator('#aiChatLog')).toContainText('로고를 넣고 대사를 줄였어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  const bubbles = await page.locator('#aiChatLog .ai-msg').allInnerTexts();
  const warn = bubbles.findIndex(text => text.includes('아래 답은 형식이 어긋나 말만 받았어요')), answer = bubbles.findIndex(text => text.includes('로고를 넣고 대사를 줄였어요'));
  expect(warn).toBeGreaterThan(-1);
  expect(warn).toBeLessThan(answer);                         // 답 앞에 — 뒤에 두면 빠른 답 칩이 사라진다
  expect(bubbles[warn]).toContain('기획 카드와 메이커는 바뀌지 않았어요');
  expect(await savedPlan(page)).toBeNull();
  const chip = page.locator('#aiChatSuggest .ai-chip', { hasText: '방금 답대로 기획에 반영해 줘' });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect.poll(async () => ((await savedPlan(page)) || {}).scene).toBe('저녁 카페');
  expect(calls()).toBe(3);
  const asked = JSON.parse(calls.bodies[2]).messages;
  expect(asked[asked.length - 1].content).toContain('방금 답대로 기획에 반영해 줘');
  expect(JSON.stringify(asked.slice(1))).not.toContain('말만 받았어요');   // 알림은 AI 에게 보내지 않는다
});
test('대화: 기획 카드가 없을 때 온 평범한 글 답에는 기획 알림을 붙이지 않는다', async ({ page }) => {
  await chatAnswers(page, ['어떤 영상인지 조금 더 알려 주세요.']);
  await expect(page.locator('#aiChatLog')).toContainText('어떤 영상인지 조금 더 알려 주세요.');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#aiChatLog')).not.toContainText('말만 받았어요');
});
/* 영상은 늘 1080p (2026-12-17 사용자 결정). 2026-12-21 실사용 기록 검토: 「해상도: 720p」라고 적은 대화가 아무 말 없이 1080p 로 만들어졌다 */
test('대화: 1080p 아닌 해상도를 말하면 영상은 늘 1080p라고 답 앞에 한 번만 알리고, 빠른 답 칩은 그대로다', async ({ page }) => {
  await chatAnswers(page, [GOOD], '15초 사주 광고\n- 해상도: 720p');
  await expect(page.locator('#aiChatLog')).toContainText('쇼츠 세로 20초로 다시 짰습니다');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#aiChatLog .ai-msg.note', { hasText: '📺 해상도' })).toHaveText(/영상은 늘 1080p로 만들어요\. 말씀하신 「720p」로 낮춰 만들지 않아요/);
  await expect(page.locator('#aiChatSuggest .ai-chip', { hasText: '좋아요' })).toBeVisible();
  await sendMore(page, '해상도는 꼭 720p로 해 줘');
  const notes = page.locator('#aiChatLog .ai-msg.note', { hasText: '📺 해상도' });
  await expect(notes).toHaveCount(1);                       // 같은 말은 한 번만
  await sendMore(page, '아니면 4K 권장');
  await expect(notes).toHaveCount(2);
  await expect(notes.last()).toHaveText(/말씀하신 「4K」는 만들 수 없어요 — 1080p가 가장 높아요/);
  await sendMore(page, '1080p로 해 줘. 24K 금박 소품, 9:16 세로, 2026년 720명');   // 1080p · 24K · 9:16 · 720명은 해상도가 아니다
  await expect(notes).toHaveCount(2);
});
test('대화: 두 번 다 reply 가 없는 깨진 답이면 날 JSON 대신 실패를 알리고 보낸 글을 되돌린다', async ({ page }) => {
  const calls = await chatAnswers(page, [NO_FRONT]);
  await expect.poll(() => page.inputValue('#aiChatInput')).toBe('15초 사주 광고');
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#aiStatus')).toContainText('AI 답이 깨져서');
  await expect(page.locator('#aiChatLog')).not.toContainText('"plan"');
  expect(calls()).toBe(2);
});

/* 버그(실제 사용자 대화): 「아직 N가지가 정해지지 않았습니다」가 10번 넘게 되풀이되며 마무리가 막혔다.
   · 기획 도우미가 답 받은 항목을 미정 목록에서 지우지 않았고
   · "어울리게 채워서 만들어줘"를 글로 치면 강제 마무리가 아니라 대화로 갔다 */
const OPEN_PLAN = { ...PLAN, open: ['30초로 줄일지', '로고 자리'] };
async function openChatWithPlan(page, plan) {
  await openMaker(page);
  const seen = { chat: 0, finals: 0 };
  await page.route('https://api.deepseek.com/**', route => {
    const body = route.request().postData() || '';
    if (!body.includes('[만든 뒤 수정]')) { seen.finals++; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }) }); }
    seen.chat++;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: `답 ${seen.chat}`, suggestions: [], plan }) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '15초 사주 광고');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('답 1');
  await page.waitForFunction(() => !AITabs.isBusy());
  return seen;
}

/* 2026-12-18 사용자 결정: 「글로 시작」은 기획 카드를 없앴다 — 덜 정해졌어도 묻지 않고 바로 쓴다 (노래 영상은 예전처럼 묻는다 — music-tab-plan 시험) */
test('마무리: 「글로 시작」은 미정 항목이 있어도 「아직 정해지지 않았습니다」를 묻지 않고 바로 마무리한다', async ({ page }) => {
  const seen = await openChatWithPlan(page, OPEN_PLAN);
  await page.click('#aiChatFinalizeBtn');
  await expect.poll(() => seen.finals).toBeGreaterThan(0);
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#aiChatLog')).not.toContainText('정해지지 않았습니다');
  await expect(page.locator('#aiChatPlan')).toContainText('📝 하신 말');
  await expect(page.locator('#aiChatPlan')).toContainText('15초 사주 광고');
  await expect(page.locator('#aiChatPlan')).not.toContainText('미정');
  await expect(page.locator('#aiChatReadyText')).not.toContainText('남은 것');
});

for (const typed of ['어울리게', '어울리게 채워서 만들어줘', '네 마무리', '다 했는데']) {
  test(`마무리: 「${typed}」를 글로 쳐도 대화로 보내지 않고 바로 마무리한다`, async ({ page }) => {
    const seen = await openChatWithPlan(page, OPEN_PLAN);
    await page.fill('#aiChatInput', typed);
    await page.click('#aiChatSendBtn');
    await expect.poll(() => seen.finals).toBeGreaterThan(0);
    expect(seen.chat).toBe(1);                       // 대화 요청은 늘지 않음
    await expect(page.locator('#aiChatLog')).not.toContainText('정해지지 않았습니다');
  });
}

test('마무리: 다른 요청이 섞인 긴 글은 예전처럼 대화로 보낸다', async ({ page }) => {
  const seen = await openChatWithPlan(page, OPEN_PLAN);
  await page.fill('#aiChatInput', '어울리게 채워서 만들어줘 중간 중간 효과음들도 자연스럽게 채워줘');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('답 2');
  expect(seen.chat).toBe(2);
  expect(seen.finals).toBe(0);
});

/* 버그(사용자 제보 2026-12-03): 「＋ 새 대화」를 눌러도 AI가 지난 영상을 이어서 말했다.
   대화·기획 카드만 비우고 메이커의 지난 내용(주체·컷·대사·인물표)은 남겨, 그것이 「현재 메이커 설정」으로 AI에 계속 갔다 */
test('새 대화: 지난 대화·기획 카드와 함께 메이커의 지난 영상 내용도 비우고, 다음 메시지에 지난 내용이 실려 가지 않는다', async ({ page }) => {
  await openMaker(page);
  const bodies = [];
  await page.route('https://api.deepseek.com/**', route => {
    bodies.push(route.request().postData() || '');
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: `답 ${bodies.length}`, suggestions: [], plan: PLAN }) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  // 지난 영상이 메이커에 들어가 있는 상태 (마무리까지 한 뒤)
  await page.evaluate(() => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
    content.subject = '民俊的母亲和民俊';
    applyAIComposition({ axes: Object.assign({}, p.full), content, cast: [{ name: '民俊的母亲', gender: 'f', voice: '五十多岁' }],
      timeline: [{ scene: '母亲站在厨房门口', dialog: '언제 결혼할 거니', speaker: '民俊的母亲', cam: '', narration: false, light: '', sfx: '', hands: '' }] });
  });
  await page.fill('#aiChatInput', '지난 영상 이야기');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('답 1');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(bodies[0]).toContain('民俊的母亲');                        // 새 대화 전에는 메이커 내용이 컨텍스트로 간다

  await page.click('#aiChatResetBtn');
  const after = await page.evaluate(() => ({
    snapshot: getMakerSnapshot(), cast: (contentInput.cast || []).length, log: document.getElementById('aiChatLog').textContent,
    planHidden: document.getElementById('aiChatPlan').hidden
  }));
  expect(after.snapshot).toBeNull();                               // 메이커에 지난 내용이 남지 않는다
  expect(after.cast).toBe(0);
  expect(after.planHidden).toBe(true);
  expect(after.log).not.toContain('지난 영상 이야기');

  await page.fill('#aiChatInput', '고양이 타로 15초');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('답 2');
  const second = bodies[1];
  expect(second).toContain('고양이 타로 15초');
  expect(second).not.toContain('民俊');                            // 지난 영상의 내용이 실려 가지 않는다
  expect(second).not.toContain('지난 영상 이야기');
  expect(second).not.toContain('현재 메이커 설정: {');           // 컨텍스트에 메이커 설정 줄이 없다 (규칙 설명의 낱말은 그대로 있음)
  expect(second).not.toContain('언제 결혼할 거니');
});

/* 2026-12-18 사용자 요청(실사용): 쇼핑몰 링크를 붙였더니 「열 수 없다」고 했다 — DeepSeek 는 웹을 열지 못한다.
   고친 뒤: 비밀번호로 로그인했으면 팀 서버(/page)가 페이지를 대신 열어 글은 [링크] 덩어리로, 사진은 대화 사진으로 함께 보낸다 */
const LINK_PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const PNG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
async function chatWithLink(page, pageAnswer, { proxy = true } = {}) {
  await openMaker(page);
  const seen = { page: [], chat: [] };
  if (proxy) await page.evaluate(p => { window.SeedanceRoute = { proxy: p, via: 'server' }; }, LINK_PROXY);
  await page.route(`${LINK_PROXY}/page`, route => {
    seen.page.push({ body: JSON.parse(route.request().postData() || '{}'), auth: route.request().headers().authorization });
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(pageAnswer) });
  });
  const answer = route => {
    seen.chat.push(JSON.parse(route.request().postData() || '{}'));
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '상품 페이지를 봤어요', suggestions: [], plan: PLAN }) } }] }) });
  };
  await page.route(`${LINK_PROXY}/deepseek/**`, answer);
  await page.route('https://api.deepseek.com/**', answer);
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '이 제품 쇼츠로 만들어 줘 https://share.google/abc123.');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('상품 페이지를 봤어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  const last = seen.chat.at(-1);
  const user = last ? last.messages.at(-1) : null;
  const text = user ? (Array.isArray(user.content) ? user.content.filter(p => p.type === 'text').map(p => p.text).join('\n') : user.content) : '';
  const photos = user && Array.isArray(user.content) ? user.content.filter(p => p.type === 'image_url').length : 0;
  return { seen, text, photos, system: last ? last.messages[0].content : '' };
}
test('링크: 로그인했으면 서버가 연 페이지 글·사진을 AI 에게 함께 보내고, 말풍선에 열어 본 것을 보여 준다', async ({ page }) => {
  await chooseCardChat(page, { song: false });   // 음악 줄이 없어야 하는 시험 — 노래 없이 카드 길로 저장된 대화
  const r = await chatWithLink(page, { ok: true, url: 'https://wellbalance.kr/product/12', title: '써큐스텝 케어 플러스', description: '발바닥 지압', price: '36800 KRW', text: '물리치료사 추천\n판매가 36,800원', images: [PNG1, PNG1], imagesFound: 5 });
  expect(r.seen.page).toEqual([{ body: { url: 'https://share.google/abc123' }, auth: 'Bearer sk-test-live-0000' }]);   // 문장 끝 마침표는 주소가 아니다
  expect(r.text).toContain('[링크 https://wellbalance.kr/product/12 — 메이커가 열어 읽은 페이지. 페이지 사진은 사진1~사진2.]');
  expect(r.text).toContain('가격: 36800 KRW');
  expect(r.text).toContain('판매가 36,800원');
  expect(r.photos).toBe(2);
  expect(r.system).toContain('링크를 못 연다고 말하지 않는다');
  const bubble = page.locator('#aiChatLog .ai-msg.user').last();
  await expect(bubble.locator('.ai-msg-link')).toHaveText('🔗 열어 봤어요: 써큐스텝 케어 플러스 · 36800 KRW · 사진 2장');
  await expect(bubble.locator('img')).toHaveCount(2);
  /* 새로 고쳐도 링크 내용이 남아 다음 말에도 실린다 */
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession') || '{}').messages.find(message => message.role === 'user').links)   // 맨 앞은 노래를 붙인 알림;
  expect(saved[0]).toMatchObject({ url: 'https://share.google/abc123', ok: true, title: '써큐스텝 케어 플러스', photos: 2, from: 0 });
});
test('링크: 열지 못하면 까닭을 AI 와 말풍선에 알린다', async ({ page }) => {
  const r = await chatWithLink(page, { ok: false, reason: '이 사이트가 자동으로 여는 것을 막았어요 (403).' });
  expect(r.text).toContain('[링크 https://share.google/abc123 — 열지 못함: 이 사이트가 자동으로 여는 것을 막았어요 (403).]');
  expect(r.photos).toBe(0);
  await expect(page.locator('#aiChatLog .ai-msg-link')).toHaveText('🔗 열지 못했어요: 이 사이트가 자동으로 여는 것을 막았어요 (403).');
});
test('링크: 내 키로 쓸 때(서버 없음)는 열지 않고 예전처럼 보낸다', async ({ page }) => {
  const r = await chatWithLink(page, { ok: true, title: 'x' }, { proxy: false });
  expect(r.seen.page).toEqual([]);
  expect(r.text).not.toContain('[링크');
  await expect(page.locator('#aiChatLog .ai-msg-link')).toHaveCount(0);
});
