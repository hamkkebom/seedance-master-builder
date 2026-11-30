import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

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
    if (name.startsWith('길이')) expect(bodies[1].max_tokens).toBe(16000);   // 잘렸으면 더 길게 다시 받음
  });
}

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

test('마무리: 미정 안내를 한 번 본 뒤 다시 누르면 같은 안내를 되풀이하지 않고 진행한다', async ({ page }) => {
  const seen = await openChatWithPlan(page, OPEN_PLAN);
  await page.click('#aiChatFinalizeBtn');
  await expect(page.locator('#aiChatLog')).toContainText(/아직 \d+가지가 정해지지 않았습니다/);
  expect(seen.finals).toBe(0);                       // 처음엔 묻기만 한다
  await page.click('#aiChatFinalizeBtn');            // 같은 안내를 보고 다시 누름 → 진행
  await expect.poll(() => seen.finals).toBeGreaterThan(0);
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(await page.locator('#aiChatLog').evaluate(el => el.textContent.split('정해지지 않았습니다').length - 1)).toBe(1);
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
