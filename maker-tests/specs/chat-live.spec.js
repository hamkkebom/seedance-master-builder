import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

/* 자유대화: 대화할 때마다 기획 카드가 메이커(프롬프트)에 바로 반영된다.
   언어와 무관한 축·길이·컷 수와 한국어 컷 대사만 넣고, 한국어 장면 문장은 중국어 프롬프트에 넣지 않는다 */
const PLAN = {
  kind: '단편 드라마', goal: '유튜브 쇼츠', ratio: '9:16', duration: '15s',
  subject: '30대 여성', event: '연애운을 보고 안심한다', scene: '저녁 카페', dialog: '역시 사주천궁이네', tone: '따뜻함',
  hook: '', cta: '', ending: '웃는 얼굴',
  cuts: [
    { scene: '카페에서 휴대폰을 보는 여자', dialog: '', narration: false, camera: '천천히 밀기', light: '노을', sound: '' },
    { scene: '화면 속 사주 결과', dialog: '', narration: false, camera: '고정', light: '', sound: '' },
    { scene: '안도하며 숨을 내쉰다', dialog: '', narration: false, camera: '고정', light: '', sound: '' },
    { scene: '카메라를 보며 웃는다', dialog: '역시 사주천궁이네', narration: false, camera: '고정', light: '', sound: '' }
  ],
  photos: [], open: [], overrides: [],
  axes: { task: ['t2v'], duration: ['15s'], genre: ['drama'], lang: ['ko'] }
};

test('자유대화 답을 받으면 축·길이·컷 대사가 프롬프트에 바로 들어가고, 한국어 장면 문장은 들어가지 않는다', async ({ page }) => {
  await openMaker(page);
  await page.route('https://api.deepseek.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '좋아요, 이렇게 짜 봤어요.', suggestions: [], plan: PLAN }) } }] })
  }));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '15초 사주 광고, 마지막 대사는 역시 사주천궁이네');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiStatus')).toContainText('프롬프트에 바로 반영');
  const r = await page.evaluate(() => ({
    duration: [...state.duration], genre: [...state.genre], rows: document.querySelectorAll('#timelineWrap .tl-row').length,
    lastDialog: (contentInput.timeline[3] || {}).dialog, prompt: buildPrompt()
  }));
  expect(r.duration).toEqual(['15s']);
  expect(r.genre).toEqual(['drama']);
  expect(r.rows).toBe(4);
  expect(r.lastDialog).toBe('역시 사주천궁이네');
  expect(r.prompt).toContain('역시 사주천궁이네');
  expect(r.prompt).not.toContain('휴대폰을 보는 여자');   // 한국어 장면은 「마무리」에서 중국어로
  expect(r.prompt).toContain('<镜头1画面>');
});

test('입력창: 보내기 전 쓰던 글은 새로고침해도 남고, 비었을 때 ↑로 마지막 보낸 말을 불러온다', async ({ page }) => {
  await openMaker(page);
  await page.route('https://api.deepseek.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '네, 알겠어요.', suggestions: [], plan: PLAN }) } }] })
  }));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '20초짜리 카페 광고');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatInput')).toHaveValue('');
  await page.locator('#aiChatInput').press('ArrowUp');
  await expect(page.locator('#aiChatInput')).toHaveValue('20초짜리 카페 광고');
  await page.fill('#aiChatInput', '아직 안 보낸 글');
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect(page.locator('#aiChatInput')).toHaveValue('아직 안 보낸 글');
});
