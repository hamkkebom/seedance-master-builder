import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE } from './helpers.js';

/* 🎨 콘티 탭: 지금 메이커의 컷 구성으로 「콘티 한 장」을 로컬 도우미(v5)에 부탁한다.
   실제 도우미·Higgsfield는 부르지 않는다 (가짜 응답) */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';

async function openWebMaker(page) {
  await blockNetwork(page);
  await page.addInitScript(code => { sessionStorage.setItem('seedanceHfSetupLater', '1'); localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceTestPollMs = 150; }, CODE);
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; });   // 이 시험들은 설치 안내 화면을 따로 보지 않는다 (helper-gate.spec.js)
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}
async function fakeHelper(page, { version = 5 } = {}) {
  const sent = { board: null, boards: [], cost: null, lists: 0 };
  const made = [];
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const paired = req.headers()['x-helper-token'] === CODE;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"짝맞춤 코드가 맞지 않습니다."}' });
    if (url.pathname === '/account') return ok({ signedIn: true, credits: 120, accountOk: true });
    if (url.pathname === '/list') return ok({ items: [] });
    if (url.pathname === '/storyboard/cost') { sent.cost = Object.fromEntries(url.searchParams); return ok({ credits: 2 }); }
    if (url.pathname === '/storyboard/list') {
      sent.lists++;
      // 처음엔 그리는 중, 다음 확인 때 완료 (새것이 위)
      const items = made.map(item => (item.seen++ ? { ...item, status: 'completed', image_url: `https://cdn.example/${item.id}.png` } : item)).reverse();
      return ok({ items, usedToday: made.length, dailyLimit: 40 });
    }
    if (url.pathname === '/storyboard') {
      sent.board = JSON.parse(req.postData() || '{}');
      sent.boards.push(sent.board);
      const id = `board-${made.length + 1}`;
      made.push({ id, status: 'queued', created_at: new Date().toISOString(), aspect_ratio: sent.board.aspect_ratio, image_url: '', seen: 0 });
      return ok({ id, status: 'queued' });
    }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
// 마무리까지 끝난 4컷짜리 15초 세로 영상 프롬프트가 메이커에 있는 상태
async function seedCuts(page) {
  await page.evaluate(() => {
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama');
    const axes = Object.assign({}, pr.basic, { duration: ['15s'] });
    const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
    content.subject = '七十岁出头的韩国奶奶';
    applyAIComposition({ axes, content, timeline: [
      { scene: '她独自坐在餐桌前吃早饭', dialog: '자식들 다 키워 보내고 나니,', cam: '中景，缓慢推近', narration: false, light: '清晨冷光', sfx: '' },
      { scene: '她坐在沙发上看手机', dialog: '', cam: '中近景，向右横移', narration: false, light: '', sfx: '' },
      { scene: '她把手机放到耳边', dialog: '여보세요…', cam: '固定镜头', narration: false, light: '', sfx: '' },
      { scene: '她在窗边微笑', dialog: '', cam: '全景，缓慢拉远', narration: false, light: '', sfx: '' },
    ] });
    setMakerRatio('9:16');
  });
}

test('콘티 탭: 대화 없이도 메이커에 있는 컷으로 그린다 — 값을 보여 주고 확인을 받은 뒤 도우미에 보내고, 그림은 대화에 뜬다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbChatLog')).toContainText('콘티 한 장');
  await expect(page.locator('#sbGo')).toBeDisabled();
  await seedCuts(page);
  await page.click('#sbRefresh');
  await expect(page.locator('#sbChatLog')).toContainText('메이커에 이미 컷이 있어요');
  await expect(page.locator('#sbCost')).toContainText('2 크레딧');
  await expect(page.locator('#sbGo')).toBeEnabled();
  const cuts = await page.evaluate(() => contentInput.timeline.length);
  expect(cuts).toBeGreaterThan(1);

  // [취소]를 누르면 만들지 않는다
  page.once('dialog', dialog => dialog.dismiss());
  await page.click('#sbGo');
  await expect(page.locator('#aiStatus')).toContainText('콘티를 그리지 않았어요');
  expect(sent.board).toBeNull();

  const asked = [];
  page.once('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  await page.click('#sbGo');
  await expect.poll(() => sent.board && sent.board.aspect_ratio).toBeTruthy();
  expect(asked[0]).toContain('2 크레딧');
  expect(asked[0]).toContain('실사 스틸');
  expect(sent.board.aspect_ratio).toBe(sent.cost.aspect_ratio);          // 값을 물은 종이 비율 그대로
  expect(sent.board.prompt).toContain(`exactly ${cuts} panels`);
  expect(sent.board.prompt).toContain('9:16 aspect ratio (vertical');     // 칸은 영상 비율
  expect(sent.board.prompt).toContain('photorealistic cinematic film stills');   // 기본은 실사 스틸 (영상과 같은 느낌)
  expect(sent.board.prompt).toContain('她独自坐在餐桌前吃早饭');           // 컷의 장면
  expect(sent.board.prompt).toContain('缓慢推近');                         // 컷의 카메라
  expect(sent.board.images || []).toEqual([]);

  // 그리는 중 → 다 되면 그림과 컷 표가 대화에 보이고, 지난 콘티 목록에도 남는다
  await expect(page.locator('#sbChatLog img.ai-msg-board')).toHaveAttribute('src', 'https://cdn.example/board-1.png');
  await expect(page.locator('#sbList .sb-table')).toContainText('자식들 다 키워 보내고 나니,');   // 컷 표는 왼쪽 「🎨 콘티」 칸에
  await expect(page.locator('#railBoard')).toBeVisible();
  await expect(page.locator('#railTabPlan')).toContainText('🎨 콘티');
  await expect(page.locator('#sbList img.sb-img')).toHaveAttribute('src', 'https://cdn.example/board-1.png');
  await expect(page.locator('#sbList .sb-table tr')).toHaveCount(cuts + 1);
  await expect(page.locator('#sbGo')).toHaveText('🎨 다시 그리기');
});

test('콘티 탭: 대화로 기획 → 콘티 그리기 → 대화로 컷 고치기 → 다시 그리기 → 이 콘티로 영상 만들기', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  const plan = cam3 => ({
    kind: '감성 쇼츠', goal: '유튜브 쇼츠', ratio: '9:16', duration: '15s', subject: '70대 할머니', event: '자식 전화를 받고 웃는다', scene: '아파트 거실', dialog: '여보세요', tone: '따뜻함', hook: '혼자 먹는 아침', cta: '', ending: '창가 미소', cast: [],
    cuts: [
      { scene: '할머니가 혼자 아침을 먹는다', dialog: '', camera: '미디엄, 천천히 다가감' },
      { scene: '소파에서 휴대폰을 본다', dialog: '', camera: '옆으로 이동' },
      { scene: '휴대폰을 귀에 댄다', dialog: '여보세요…', camera: cam3 },
      { scene: '창가에서 웃는다', dialog: '', camera: '풀샷, 천천히 멀어짐' }
    ], open: [], overrides: [], axes: {}
  });
  const replies = [
    { reply: '4컷 초안이에요. 콘티로 그려 볼까요?', suggestions: ['좋아요'], plan: plan('고정'), draw: false, boardStyle: 'photo' },
    { reply: '3번 컷을 클로즈업으로 바꾸고 연필 콘티로 다시 그릴게요.', suggestions: [], plan: plan('클로즈업, 고정'), draw: true, boardStyle: 'pencil' },
    { reply: '좋아요. 그대로 두면 돼요.', suggestions: [], plan: plan('클로즈업, 고정'), draw: false, boardStyle: 'pencil' },
    { reply: '네, 이대로 영상을 만들면 돼요.', suggestions: [], plan: plan('클로즈업, 고정'), draw: false, boardStyle: 'pencil' },
    { reply: '메이커 내용이 바뀌었네요. 다시 그릴까요?', suggestions: [], plan: plan('클로즈업, 고정'), draw: false, boardStyle: 'pencil' }
  ];
  const chats = [];
  await page.route('https://api.deepseek.com/**', async route => {
    chats.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(replies[chats.length - 1]) } }] }) });
  });
  /* 장면 채우기(메이커 구성)는 가짜로 — 기획 카드의 컷대로 메이커에 넣는다 */
  await page.evaluate(() => {
    window.__composed = [];
    window.__made = [];
    window.addEventListener('seedance:make-video', event => window.__made.push(event.detail));
    window.runAIComposer = async (apiKey, model, request, opts) => {
      window.__composed.push({ request, cuts: opts.plan.cuts.map(cut => cut.camera) });
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'drama').basic, { duration: ['15s'] });
      const content = {}; AI_CONTENT_FIELDS.forEach(field => { content[field] = ''; });
      applyAIComposition({ axes, content, timeline: opts.plan.cuts.map((cut, index) => ({ scene: `奶奶镜头${index + 1}`, dialog: cut.dialog, cam: cut.camera.includes('클로즈업') ? '特写' : '中景', narration: false, light: '', sfx: '' })) });
      return { task: 't2v', value: { axes } };
    };
  });
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });

  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');   // 키 칸은 「⚙ 세부 조정」 안 — 콘티 탭으로 가면 왼쪽 열이 콘티로 바뀐다
  await page.click('#aiTabBoard');
  await page.fill('#sbChatInput', '할머니가 자식 전화를 받고 웃는 15초 쇼츠');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('4컷 초안이에요');
  expect(chats[0].messages[0].content).toContain('[콘티 탭 — 위 규칙보다 우선]');
  expect(chats[0].messages[0].content).toContain('[길이와 컷]');               // 자유대화와 같은 기획 규칙
  expect(chats[0].messages.at(-1).content).toContain('콘티: 아직 그리지 않았다');
  expect(chats[0]).toMatchObject({ reasoning_effort: 'low', max_tokens: 16000 });
  await expect(page.locator('#sbGo')).toBeEnabled();

  /* 빠른 답 「🎨 콘티 그리기」 → 장면 채우기 → 확인 → 그리기 */
  await page.locator('#sbChatSuggest .ai-chip', { hasText: '🎨 콘티 그리기' }).click();
  await expect.poll(() => sent.boards.length).toBe(1);
  expect(await page.evaluate(() => window.__composed.length)).toBe(1);
  expect(asked.at(-1)).toContain('4컷 · 실사 스틸');
  expect(sent.boards[0].prompt).toContain('photorealistic');
  expect(sent.boards[0].prompt).toContain('奶奶镜头1');
  expect(sent.boards[0].prompt).toContain('9:16 aspect ratio (vertical');
  await expect(page.locator('#sbChatLog img.ai-msg-board')).toHaveAttribute('src', 'https://cdn.example/board-1.png');
  await expect(page.locator('#sbChatLog')).toContainText('콘티가 나왔어요 — 4컷 · 실사 스틸');

  /* 대화로 3번 컷 고치기 + 연필로 다시 그려 달라 → 바뀐 카드로 장면을 다시 채우고 다시 그린다 */
  await page.fill('#sbChatInput', '3번 컷은 클로즈업으로, 연필 콘티로 다시 그려 줘');
  await page.click('#sbChatSendBtn');
  await expect.poll(() => sent.boards.length).toBe(2);
  expect(chats[1].messages.at(-1).content).toContain('콘티: 지금 기획 카드대로 그린 콘티가 있다');
  /* 다시 그리는 장면 채우기에는 지난번 구성이 고른 축이 함께 간다 (기획 카드 자체에는 넣지 않는다) */
  expect(await page.evaluate(() => window.__composed[1].request)).toContain('"stylelock":["both"]');
  expect(await page.evaluate(() => window.__composed[0].request)).not.toContain('"stylelock":["both"]');
  expect(await page.evaluate(() => window.__composed.map(item => item.cuts[2]))).toEqual(['고정', '클로즈업, 고정']);
  expect(asked.at(-1)).toContain('연필 콘티');
  expect(sent.boards[1].prompt).toContain('hand-drawn film storyboard');
  expect(sent.boards[1].prompt).toContain('特写');
  await expect(page.locator('#sbChatLog img.ai-msg-board')).toHaveCount(2);
  await expect(page.locator('#sbChatLog img.ai-msg-board').last()).toHaveAttribute('src', 'https://cdn.example/board-2.png');

  /* 같은 기획으로 대화를 더 해도 "기획이 바뀌었다"고 하지 않는다 (축 순서가 달라지거나 AI가 축을 빼도) */
  for (const text of ['좋아요', '이대로 괜찮아?']) {
    await page.fill('#sbChatInput', text);
    await page.locator('#sbChatInput').press('Enter');
    await expect(page.locator('#sbChatInput')).toHaveValue('');
    await expect(page.locator('#sbChatSendBtn')).toBeEnabled();
  }
  expect(chats).toHaveLength(4);
  expect(chats[3].messages.at(-1).content).toContain('콘티: 지금 기획 카드대로 그린 콘티가 있다');
  await expect(page.locator('#sbGo')).toHaveText('🎨 다시 그리기');

  /* 마지막 콘티로 영상 만들기 → 「🎞 생성 결과」 탭에 만들기만 부탁한다. 콘티 그림은 넘기지 않으니
     연필 콘티여도 묻지 않고, 기획은 그대로라 「바뀌었어요」도 묻지 않는다 */
  const askedBefore = asked.length;
  await page.locator('#sbChatLog .sb-msg-board').last().locator('.ai-chip', { hasText: '이 콘티로 영상 만들기' }).click();
  await expect.poll(() => page.evaluate(() => window.__made.length)).toBe(1);
  expect(asked.slice(askedBefore)).toHaveLength(0);
  expect(await page.evaluate(() => window.__made[0])).toEqual({ refs: [] });   // 대화 탭 사진도 붙이지 않는다
  expect(await page.evaluate(() => window.__composed.length)).toBe(2);

  /* 다른 탭(자유대화 등)이 메이커를 바꾸면 알아챈다 — 다시 그리면 이 기획으로 장면을 다시 채운다 */
  await page.evaluate(() => {
    const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'drama').basic, { duration: ['15s'] });
    const content = {}; AI_CONTENT_FIELDS.forEach(field => { content[field] = ''; });
    applyAIComposition({ axes, content, timeline: [1, 2, 3, 4].map(n => ({ scene: `别的视频${n}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '' })) });
  });
  await page.click('#aiTabBoard');   // 영상 만들기는 「🎞 생성 결과」 탭으로 넘어가므로 콘티 탭으로 돌아온다
  await page.fill('#sbChatInput', '그대로야?');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('메이커 내용이 바뀌었네요');
  expect(chats[4].messages.at(-1).content).toContain('콘티를 그린 뒤 기획 카드나 메이커 내용이 바뀌었다');
  await page.click('#sbGo');
  await expect.poll(() => sent.boards.length).toBe(3);
  expect(await page.evaluate(() => window.__composed.length)).toBe(3);
  expect(sent.boards[2].prompt).toContain('奶奶镜头1');
  expect(sent.boards[2].prompt).not.toContain('别的视频');

  /* 로그아웃하면 콘티 대화를 비운다 (같은 컴퓨터의 다음 사람에게 보이지 않게) */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  await expect(page.locator('#sbChatLog')).not.toContainText('콘티가 나왔어요');
  await expect(page.locator('#sbChatLog')).toContainText('어떤 영상을 만들고 싶으세요?');
});

test('콘티 탭: 30초 넘는 기획은 그리지 않고 30초로 줄이거나 편으로 나눠 그리라고 안내한다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  const cuts = Array.from({ length: 12 }, (_, i) => ({ scene: `장면 ${i + 1}`, dialog: '', camera: '미디엄' }));
  await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
    reply: '1분짜리로 짰어요.', suggestions: [], draw: true, boardStyle: 'photo',
    plan: { kind: '노래 영상', goal: '쇼츠', ratio: '9:16', total: 60, subject: '가수', event: '노래', scene: '무대', dialog: '', tone: '밝음', hook: '첫 소절', cta: '', ending: '인사', cast: [], cuts, open: [], overrides: [], axes: {} }
  }) } }] }) }));
  let drawAsked = false;
  page.on('dialog', dialog => { drawAsked = true; dialog.dismiss(); });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.fill('#sbChatInput', '1분짜리 노래 영상 콘티');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('1분짜리로 짰어요.');
  await expect(page.locator('#sbChatLog')).toContainText('이 탭의 기획은 한 장에 30초(6컷)까지 그려요');
  await expect(page.locator('#sbChatLog')).toContainText('노래 영상 편은 45초까지');
  await expect(page.locator('#aiStatus')).toContainText('30초 이하로 줄여');
  await expect(page.locator('#sbChatSuggest .ai-chip', { hasText: '🎨 콘티 그리기' })).toHaveCount(0);
  expect(drawAsked).toBe(false);
  expect(sent.board).toBeNull();
});

test('콘티 탭: 그린 뒤 메이커가 바뀌면 「이 콘티로 영상 만들기」 전에 묻는다 · 값을 못 받아도 확인 창에 비용 안내가 있다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  await page.route(`${HELPER}/storyboard/cost**`, route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"잠시 후 다시"}' }));
  await page.evaluate(photo => {
    window.__made = []; window.addEventListener('seedance:make-video', event => window.__made.push(event.detail));
    window.SeedanceChatPhotos = () => [photo];   // 대화 탭에 얼굴 사진 — 콘티도 이 사진을 참조로 그린다
  }, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==');
  await page.click('#aiTabBoard');
  await seedCuts(page);
  await page.click('#sbRefresh');
  await expect(page.locator('#sbGo')).toBeEnabled();
  const asked = [];
  page.once('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  await page.click('#sbGo');
  await expect.poll(() => sent.boards.length).toBe(1);
  expect(asked[0]).toContain('비용을 확인하지 못했어요');
  expect(asked[0]).toContain('참조 사진 1장');
  await expect(page.locator('#sbChatLog img.ai-msg-board')).toHaveAttribute('src', 'https://cdn.example/board-1.png');

  /* 그대로면 묻지 않고 연다 */
  const makeChip = () => page.locator('#sbChatLog .sb-msg-board').last().locator('.ai-chip', { hasText: '이 콘티로 영상 만들기' });
  await makeChip().click();
  await expect.poll(() => page.evaluate(() => window.__made.length)).toBe(1);
  expect(asked).toHaveLength(1);
  /* 참조는 그린 때를 따른다 — 사진으로 그렸으니 그 사진을 붙이고, 그 기록은 표에 남는다 */
  expect(await page.evaluate(() => window.__made[0].refs)).toEqual(['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==']);
  expect(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('seedanceBoards') || '{}')).map(t => t.photos))).toEqual([1]);

  /* 다른 탭이 메이커를 바꾸면 → 묻고, [취소]면 열지 않는다 */
  await page.evaluate(() => {
    const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'drama').basic, { duration: ['15s'] });
    const content = {}; AI_CONTENT_FIELDS.forEach(field => { content[field] = ''; });
    applyAIComposition({ axes, content, timeline: [1, 2, 3, 4].map(n => ({ scene: `别的视频${n}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '' })) });
  });
  await page.click('#aiTabBoard');
  page.once('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  await makeChip().click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toContain('메이커 내용이 바뀌어서');
  expect(await page.evaluate(() => window.__made.length)).toBe(1);
});

test('콘티 탭: 콘티 목록을 못 불러오면 "찾을 수 없다" 대신 연결을 확인하라고 한다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  await page.route(`${HELPER}/storyboard/list**`, route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"목록 오류"}' }));
  await page.click('#aiTabBoard');
  await seedCuts(page);
  await page.click('#sbRefresh');
  await expect(page.locator('#sbGo')).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await page.click('#sbGo');
  await expect.poll(() => sent.boards.length).toBe(1);
  await expect(page.locator('#sbChatLog')).toContainText('콘티 목록을 불러오지 못해');
  await expect(page.locator('#sbChatLog')).not.toContainText('찾을 수 없');
});

test('콘티 탭: 칸 배치는 영상 비율에 맞는 종이 비율을 고른다', async ({ page }) => {
  await openWebMaker(page);
  const layouts = await page.evaluate(() => ({
    v7: SeedanceBoard.layout(7, '9:16'), h4: SeedanceBoard.layout(4, '16:9'), h6: SeedanceBoard.layout(6, '16:9'),
  }));
  expect(layouts.v7).toMatchObject({ cols: 4, rows: 2, sheet: '9:8' });     // 세로 7컷 → 4×2칸
  expect(layouts.h4).toMatchObject({ cols: 2, rows: 2, sheet: '16:9' });    // 가로 4컷 → 2×2칸
  expect(layouts.h6.cols * layouts.h6.rows).toBeGreaterThanOrEqual(6);
});

test('콘티 탭: 예전 도우미(v4)면 새 판 설치를 안내하고 만들기를 막는다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page, { version: 4 });
  await seedCuts(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbState')).toContainText('새 판 도우미');
  await expect(page.locator('#sbState a')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');
  await expect(page.locator('#sbGo')).toBeDisabled();
  expect(sent.board).toBeNull();
});
