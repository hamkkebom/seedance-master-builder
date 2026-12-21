import { test, expect } from '@playwright/test';
import { openMaker, chooseChineseHappyWan, chooseCardChat } from './helpers.js';
/* 노래 영상과 같은 기획 카드 길을 시험한다 (「글로 시작」은 2026-12-19 부터 카드 없이 스킬로 — chat-skill.spec.js) */
test.beforeEach(({ page }) => chooseCardChat(page));

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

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

/* 2026-12-15 자유 기획 결정: 바로 반영에서 장르가 비슷한 내장 프리셋으로 빈 축을 채우지 않는다(D4) · 한국어가 아닌 대사도 버리지 않는다(D1) */
test('자유대화 바로 반영: 카드에 없는 축은 프리셋으로 채우지 않고, 영어 대사도 그대로 넣는다 (한자가 섞인 줄만 뺀다)', async ({ page }) => {
  await openMaker(page);
  const plan = Object.assign({}, PLAN, { cuts: PLAN.cuts.map((cut, i) => Object.assign({}, cut, { dialog: i === 1 ? 'See you tomorrow!' : i === 2 ? '我们走吧' : cut.dialog })) });
  await page.route('https://api.deepseek.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '이렇게 짜 봤어요.', suggestions: [], plan }) } }] })
  }));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '15초 드라마, 둘째 컷 대사는 영어로');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiStatus')).toContainText('프롬프트에 바로 반영');
  const r = await page.evaluate(card => ({
    baseline: !!pickBaselinePreset(card, 't2v'),   // 예전에는 장르가 비슷한 프리셋을 몰래 골라 촬영·화질 축을 채웠다
    filled: BASELINE_AXIS_IDS.filter(id => !(card.axes[id]) && state[id] && state[id].size),
    lines: contentInput.timeline.map(entry => entry.dialog)
  }), plan);
  expect(r.baseline).toBe(false);   // 고르지 않은 내장 프리셋은 기준으로 쓰지 않는다 (D4)
  expect(r.filled).toEqual([]);
  expect(r.lines[1]).toBe('See you tomorrow!');
  expect(r.lines[2]).toBe('');                      // 한국어 억양을 골랐는데 한자로 된 줄은 카드에 중국어가 새어 든 것 — 뺀다
  expect(r.lines[3]).toBe('역시 사주천궁이네');
});

/* 2026-12-15 자유 기획 결정: 기획 규칙에 「항상」 박는 문장이 다시 들어오지 않게 (언어·구성·컷 수·흔한 장면 배척) */
test('기획 규칙: 한국어·5막·첫 컷 클로즈업·컷 수는 기본안으로만 적혀 있고, 사용자가 원하면 따른다', async ({ page }) => {
  await openMaker(page);
  const rules = await page.evaluate(() => window.SeedancePlanningRules());
  for (const old of ['[고정: 한국 시청자]', '결과물은 항상 한국 사람이 보는 영상이다', '대사는 한국어다.', '컷 수는 길이로 고정된다', '넓은 풀샷이나 어두운 화면에서 느리게 시작하지 않는다',
    '큰 움직임은 후렴 전환 컷에만 쓴다', '끝 장면의 감정은 가사 마지막 줄의 감정과 같아야 한다', '전환이 될 수 없다', '이야기 뼈대는 5막이다', '"필수" 축은 기획이 끝나기 전에 모두 정한다',
    'plan.axes에 이미 있는 값은 사용자가 바꾸자고 하기 전에는 그대로 둔다', '골목 산책', '두 사람 몫의 찻잔', '胡同']) expect(rules).not.toContain(old);
  expect(rules).toContain('[기본: 한국 시청자]');
  expect(rules).toContain('사용자가 다른 언어(영어 노래·외국어 대사)·외국인 인물·사투리를 원하면 그대로 따른다');
  expect(rules).toContain('컷 수와 컷 길이는 사용자가 정하면 그대로 따르고');
  expect(rules).toContain('보기에 없는 초(예: 25초)');
  expect(rules).toContain('사용자가 원한 구성은 고치지 않는다');
  expect(rules).toContain('스스로 고쳐 쓰지 않는다');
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
  /* 보내면 입력칸을 비우고 답이 올 때까지 잠근다(disabled). 잠긴 칸에 누른 ↑는 버려진다 — 부하가 걸리면 가끔 실패했다 */
  await expect(page.locator('#aiChatInput')).toBeEnabled();
  await page.locator('#aiChatInput').press('ArrowUp');
  await expect(page.locator('#aiChatInput')).toHaveValue('20초짜리 카페 광고');
  await page.fill('#aiChatInput', '아직 안 보낸 글');
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect(page.locator('#aiChatInput')).toHaveValue('아직 안 보낸 글');
});

/* 2026-12-15 자유 기획 결정(D5) 검토: 사용자가 기본안(15초=4컷)보다 많은 컷을 정하면 바로 반영에서도 컷 수를 따르고,
   참조 그림을 붙이려고 작업을 t2v→r2v 로 바꿔도 넘친 컷의 대사가 사라지지 않는다 */
test('자유대화 바로 반영: 카드의 컷이 기본안보다 많으면 그대로 받고, 작업을 바꿔도 넘친 컷 대사가 남는다', async ({ page }) => {
  await openMaker(page);
  const extra = [
    { scene: '문을 나선다', dialog: '다녀올게', narration: false, camera: '고정', light: '', sound: '' },
    { scene: '거리를 걷는다', dialog: '', narration: false, camera: '고정', light: '', sound: '' },
    { scene: '하늘을 본다', dialog: '오늘은 괜찮겠다', narration: false, camera: '고정', light: '', sound: '' }
  ];
  const plan = Object.assign({}, PLAN, { cuts: PLAN.cuts.concat(extra) });
  await page.route('https://api.deepseek.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '7컷으로 짜 봤어요.', suggestions: [], plan }) } }] })
  }));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '15초에 7컷으로');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiStatus')).toContainText('프롬프트에 바로 반영');
  const before = await page.evaluate(() => ({ rows: document.querySelectorAll('#timelineWrap .tl-row').length, last: (contentInput.timeline[6] || {}).dialog }));
  expect(before.rows).toBe(7);
  expect(before.last).toBe('오늘은 괜찮겠다');
  const after = await page.evaluate(() => { toggleOpt('task', 'r2v'); renderPrompt(); return { rows: document.querySelectorAll('#timelineWrap .tl-row').length, prompt: buildPrompt() }; });
  expect(after.rows).toBe(7);
  expect(after.prompt).toContain('오늘은 괜찮겠다');
});
