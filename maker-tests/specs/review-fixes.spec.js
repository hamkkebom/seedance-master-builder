import { test, expect } from '@playwright/test';
import { MAKER_URL, blockNetwork, openMaker, passGate, chooseChineseHappyWan, chooseCardChat } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 2026-12-02 점검에서 찾은 버그들 — 고친 것이 다시 깨지지 않게 */
const cut = (scene, dialog = '') => ({ scene, dialog, narration: false, camera: '', light: '', sound: '' });
const PLAN = {
  kind: '단편 드라마', goal: '유튜브 쇼츠', ratio: '9:16', duration: '15s',
  subject: '30대 여성', event: '연애운을 보고 안심한다', scene: '저녁 카페', dialog: '역시 사주천궁이네', tone: '따뜻함',
  hook: '', cta: '', ending: '웃는 얼굴',
  cuts: [cut('카페'), cut('결과'), cut('안도'), cut('웃음', '역시 사주천궁이네')],
  photos: [], open: [], overrides: [],
  axes: { task: ['t2v'], duration: ['15s'], genre: ['drama'], lang: ['ko'] }
};

/* 대화 요청(기획 도우미)과 마무리 요청(장면을 중국어로 쓰는 AI)을 나눠 센다 */
async function openChat(page) {
  await chooseCardChat(page);   // 노래 영상과 같은 기획 카드 길 (「글로 시작」은 2026-12-19 부터 카드 없이 스킬로 — chat-skill.spec.js)
  await openMaker(page);
  const seen = { chat: 0, finals: 0 };
  await page.route('https://api.deepseek.com/**', route => {
    const body = route.request().postData() || '';
    if (!body.includes('[만든 뒤 수정]')) { seen.finals++; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }) }); }
    seen.chat++;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: `답 ${seen.chat}`, suggestions: [], plan: PLAN }) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  return seen;
}
async function send(page, text, reply) {
  await page.fill('#aiChatInput', text);
  await page.click('#aiChatSendBtn');
  if (reply) await expect(page.locator('#aiChatLog')).toContainText(reply);
  await page.waitForFunction(() => !AITabs.isBusy());
}

/* 버그: 대화 한 턴마다 프롬프트에 바로 반영할 때 인물표를 넘기지 않아, 마무리에서 만든 인물표가 지워졌다
   → 인물별 성별·목소리 줄이 빠지고 他说/她说 짐작으로 돌아갔다 */
test('마무리 뒤 대화를 더 해도 인물표(이름·성별·목소리)가 남는다', async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => {
    const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
    const row = (scene, dialog, speaker) => ({ scene, dialog, speaker, cam: '', narration: false, light: '', sfx: '', hands: '' });
    applyAIComposition({
      axes: { task: ['t2v'], duration: ['15s'], genre: ['drama'], lang: ['ko'] }, content,
      cast: [{ name: '瑞妍', gender: 'f', voice: '二十多岁，声音明亮' }, { name: '民俊', gender: 'm', voice: '三十岁，声音低沉' }],
      timeline: [row('她看着窗外', '오늘 만날 수 있을까', '瑞妍'), row('他走进来', '늦어서 미안해', '民俊'), row('两人对视', '', ''), row('她笑了', '역시 사주천궁이네', '瑞妍')]
    });
  });
  await send(page, '좋아요 고마워요', '답 1');   // 카드가 프롬프트에 바로 반영되는 턴
  const after = await page.evaluate(() => ({ cast: contentInput.cast.map(c => c.name), out: buildPrompt() }));
  expect(after.cast).toEqual(['瑞妍', '民俊']);
  expect(after.out).toContain('瑞妍（女声，二十多岁，声音明亮）');
  expect(after.out).toContain('民俊（男声，三十岁，声音低沉）');
});

/* 버그: 「음악은 알아서 해줘」처럼 한 가지만 맡기는 말도 끝이 「알아서 해줘」라서 대화 없이 바로 마무리됐다 */
test('「음악은 알아서 해줘」는 마무리하지 않고 대화로 보낸다', async ({ page }) => {
  const seen = await openChat(page);
  await send(page, '15초 사주 광고', '답 1');
  await send(page, '음악은 알아서 해줘', '답 2');
  expect(seen.chat).toBe(2);
  expect(seen.finals).toBe(0);
});
for (const typed of ['알아서 해줘', '그냥 알아서 해줘', '네 바로 만들어주세요']) {
  test(`「${typed}」처럼 문장 전체가 맡김이면 바로 마무리한다`, async ({ page }) => {
    const seen = await openChat(page);
    await send(page, '15초 사주 광고', '답 1');
    await page.fill('#aiChatInput', typed);
    await page.click('#aiChatSendBtn');
    await expect.poll(() => seen.finals).toBeGreaterThan(0);
    expect(seen.chat).toBe(1);
  });
}

/* 버그: 로그아웃이 저장소만 지우고 메모리의 대화·기획은 남겨, 다음 화면 그리기에서 다시 저장되고 다음 사람에게 보였다 */
test('로그아웃하면 대화·쓰던 글이 화면과 저장소에서 모두 사라지고 다시 저장되지 않는다', async ({ page }) => {
  await openChat(page);
  await send(page, '비밀 기획 이야기', '답 1');
  await page.fill('#aiChatInput', '보내지 않은 글');
  await page.evaluate(() => SeedanceGate.logout());
  await expect(page.locator('#aiChatLog')).not.toContainText('비밀 기획 이야기');
  expect(await page.inputValue('#aiChatInput')).toBe('');
  /* 다른 탭에 갔다 오는 등 다시 그려져도 저장되지 않는다 */
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(300);
  const stored = await page.evaluate(() => ({ session: localStorage.getItem('seedanceChatSession'), draft: localStorage.getItem('seedanceChatDraft') }));
  expect(stored.session).toBeNull();
  expect(stored.draft).toBeNull();
});

/* 버그: 도우미 설치 안내가 메이커 전체를 덮어 프롬프트도 못 썼고, 30분 뒤에는 찾기를 멈춘 채 덮개가 남았다 */
async function openGate(page, { pollMs = 150 } = {}) {
  await blockNetwork(page);
  const state = { health: null };
  await page.route('http://127.0.0.1:8766/**', route => state.health
    ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(state.health) })
    : route.abort());
  await page.addInitScript(ms => {
    window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = ms; window.SeedanceTestLaunchMs = 800;
    window.SeedanceTestLocalAccess = () => '';
    window.__helperReady = 0; window.addEventListener('seedance:helper-ready', () => { window.__helperReady++; });
  }, pollMs);
  await page.goto(MAKER_URL);
  await passGate(page);   // 설치 안내는 「내 키로 로그인」한 뒤에 시작한다 (팀 영상 서버가 있으므로)
  return state;
}
test('도우미 안내의 「나중에」를 누르면 프롬프트를 쓸 수 있고, 뒤에서 계속 찾다가 도우미가 켜지면 알린다', async ({ page }) => {
  const state = await openGate(page);
  await expect(page.locator('#helperGate')).toBeVisible();
  await page.click('#hgSkip');
  await expect(page.locator('#helperGate')).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector('.layout').inert)).toBe(false);
  await page.waitForTimeout(500);
  await expect(page.locator('#helperGate')).toHaveCount(0);            // 찾기가 돌아도 다시 덮지 않는다
  state.health = { ok: true, app: 'seedance-hf-helper', version: 6, cli: true, paired: false };
  await expect.poll(() => page.evaluate(() => window.__helperReady)).toBe(1);
  await page.reload();                                                  // 같은 탭에서는 다시 묻지 않는다
  state.health = null;
  await passGate(page);
  await page.waitForFunction(() => !!window.SeedanceHelperGate);
  await page.waitForTimeout(500);
  await expect(page.locator('#helperGate')).toHaveCount(0);
});

test('도우미 안내는 30분이 지나도 찾기를 멈추지 않아, 그 뒤에 켜도 저절로 걷힌다', async ({ page }) => {
  await page.clock.install();
  const state = await openGate(page);
  await expect(page.locator('#helperGate')).toBeVisible();
  /* 31분을 0.15초 간격으로 한 번씩 돌리면 찾기가 1만 번을 넘어 느린 CI에서 30초 제한에 걸렸다(2026-12-03).
     시계만 31분 뒤로 넘기고, 그 뒤 느린 찾기(30초)가 도는지 본다 */
  await page.clock.fastForward(31 * 60000);                             // 빠른 찾기 시간이 지남
  state.health = { ok: true, app: 'seedance-hf-helper', version: 6, cli: true, paired: false };
  await expect(async () => {
    await page.clock.runFor(31000);                                     // 느린 찾기(30초) 한 번
    await expect(page.locator('#helperGate')).toHaveCount(0, { timeout: 700 });
  }).toPass({ timeout: 20000 });
});
