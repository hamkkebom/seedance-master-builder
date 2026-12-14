import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, openMaker, passGate, writeVariant, MAKER_FILE } from './helpers.js';

/* 🎨 콘티 탭 📎 첨부 (2026-12-14 요청: 「콘티탭에 파일첨부 가능하게」)
   사진·영상·음악·글 파일을 대화에 붙인다. 사진은 AI가 보고, AI가 재료에 이으면 재료 그림을 그릴 때 참고 사진으로 영상 서버에 간다.
   대화 기록에는 파일의 이름·크기·종류만 남는다. 첨부 칸은 따로 떨어진 스크립트라 고장 나도 콘티 대화는 된다.
   진짜 DeepSeek·Gemini·중계 서버·영상 서버는 부르지 않는다 (가짜 응답) */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const FAKE_DS_KEY = 'sk-test-0000-fake-key';

/* 브라우저가 그릴 수 있는 진짜 PNG (1×1) */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const photo = name => ({ name, mimeType: 'image/png', buffer: PNG });
const SCRIPT_TEXT = '순자: 여보세요… 대본고유문장QX';
const script = { name: '대본.txt', mimeType: 'text/plain', buffer: Buffer.from(SCRIPT_TEXT) };

const BRIEF = { what: '할머니가 손녀의 전화를 받고 웃는다', look: '실사 영화', ratio: '16:9', total: 12, count: 1 };
const SUNJA = { kind: 'person', name: '순자', look: '70대 초반 한국 할머니, 짧은 파마 머리, 연보라 카디건', voice: '낮고 따뜻한 목소리' };
const PART = { no: 1, title: '전화', story: '순자가 혼자 밥을 먹다 전화를 받는다.', feeling: '쓸쓸함에서 반가움으로', sec: 12, uses: ['순자'], shots: [
  { from: 0, to: 4, what: '순자가 식탁에서 혼자 밥을 먹는다.', says: [] },
  { from: 4, to: 8, what: '휴대폰이 울리고 순자가 고개를 든다.', says: [] },
  { from: 8, to: 12, what: '순자가 전화를 귀에 댄다.', says: [{ who: '순자', text: '여보세요…' }] }
] };
const lastUserText = body => { const m = body.messages[body.messages.length - 1]; return typeof m.content === 'string' ? m.content : m.content.map(part => part.text || '').join(''); };
const lastUserImages = body => { const m = body.messages[body.messages.length - 1]; return typeof m.content === 'string' ? [] : m.content.filter(part => part.type === 'image_url').map(part => part.image_url.url); };

/* ---------- 비밀번호 로그인 (팀 서버 · 중계 서버 · 대화 기록) ---------- */
async function openServerMode(page, replies) {
  await blockNetwork(page);
  const st = { chats: [], logs: [], boards: [], boardItems: [] };
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: false }) }));
  await page.route(`${PROXY}/deepseek/**`, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    st.chats.push(body);
    const reply = replies[Math.min(st.chats.length, replies.length) - 1];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }] }) });
  });
  await page.route(`${PROXY}/convo/**`, async route => {
    const req = route.request();
    st.logs.push({ raw: req.postData() || '', body: JSON.parse(req.postData() || '{}') });
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: ['video', 'board', 'board-ref'], cli: true, ready: true, notice: '', problems: [], paired: true, auth: 'ok', serverTime: Date.now() });
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: 4645, account: 'me***@gmail.com', locked: true, lockedAccount: 'me***@gmail.com', accountOk: true, activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '', usedToday: 3, dailyLimit: 30, secondsToday: 40, dailySeconds: 600, scope: 'team' });
    if (url.pathname === '/accounts') return ok({ items: [{ id: 'main', account: 'me***@gmail.com', credits: 4645, signedIn: true, ok: true, main: true, active: true }], active: 'main', max: 4, adding: false, addError: '' });
    if (url.pathname === '/list') return ok({ items: [], usedToday: 3, dailyLimit: 30 });
    if (url.pathname === '/storyboard/cost') return ok({ credits: 2 });
    if (url.pathname === '/storyboard/list') return ok({ items: st.boardItems, usedToday: 0, dailyLimit: 40 });
    if (url.pathname === '/storyboard') {
      st.boards.push(JSON.parse(req.postData() || '{}'));
      st.boardItems = [{ id: `board-${st.boards.length}`, status: 'queued', created_at: new Date().toISOString(), image_url: '', mine: true }];
      return ok({ id: `board-${st.boards.length}`, status: 'queued' });
    }
    return ok({ items: [] });
  });
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; window.SeedanceConvoWaitMs = 120; window.SeedanceHelperGateTest = true; });
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  return st;
}

test('콘티 첨부: 사진·글 파일을 붙이면 미리보기가 보이고 ✕로 빠지며, 보내면 AI가 사진과 대본을 받고, 사진을 이은 재료는 참고 사진과 함께 영상 서버로 그린다 — 기록엔 이름·크기·종류만', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openServerMode(page, [
    { reply: '사진 속 할머니를 순자로 잡았어요. 대본의 대사도 그대로 넣을게요.', suggestions: [], brief: BRIEF, parts: [PART], mats: [{ ...SUNJA, photo: 1 }] }
  ]);
  await page.click('#aiTabBoard');
  const attachBtn = page.locator('#sbChatAttachBtn');
  await expect(attachBtn).toBeVisible();
  await expect(page.locator('#sbChatFile')).toHaveAttribute('accept', /image\/jpeg.*video\/\*.*\.txt/);

  /* 미리보기 — 사진은 번호가 붙은 썸네일, 글 파일은 이름 칩 */
  await page.setInputFiles('#sbChatFile', [photo('할머니.png'), script]);
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  await expect(page.locator('#sbAttachList .ai-thumb-num')).toHaveText('1');
  await expect(page.locator('#sbAttachList .sb-doc-chip')).toContainText('대본.txt');
  /* 빼기 — 하나 더 넣었다가 ✕로 뺀다 */
  await page.setInputFiles('#sbChatFile', [photo('잘못 고른 사진.png')]);
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(2);
  await page.locator('#sbAttachList .ai-thumb-del').nth(1).click();
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  await expect(page.locator('#sbAttachList .ai-thumb img')).toHaveAttribute('alt', '사진1');

  /* 보내기 — AI가 사진(그림)과 대본(글)을 받는다 */
  await page.fill('#sbChatInput', '이 할머니가 주인공이에요. 대본대로 12초');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('사진 속 할머니를 순자로 잡았어요');
  expect(st.chats).toHaveLength(1);
  const sent = st.chats[0];
  expect(lastUserImages(sent)).toHaveLength(1);
  expect(lastUserImages(sent)[0]).toMatch(/^data:image\/jpeg;base64,/);
  const said = lastUserText(sent);
  expect(said).toContain('(사진1 첨부)');
  expect(said).toContain('[첨부 글 파일 「대본.txt」');
  expect(said).toContain(SCRIPT_TEXT);
  expect(said).toContain('이 할머니가 주인공이에요');
  expect(sent.messages[0].content).toContain('photo에 사진 번호');
  /* 말풍선에 사진·글 파일이 남고, 첨부 칸은 비었다 */
  const bubble = page.locator('#sbChatLog .ai-msg.user').last();
  await expect(bubble.locator('.ai-thumb img')).toHaveAttribute('alt', '사진1');
  await expect(bubble.locator('details summary')).toContainText('대본.txt');
  await expect(page.locator('#sbAttachList > *')).toHaveCount(0);

  /* 대화 기록: 파일은 이름·크기·종류만 — 사진 데이터·대본 내용은 없다 */
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'board' && l.body.messages.some(m => m.files) && ((l.body.final || {}).mats || []).length).length).toBeGreaterThan(0);   // 답까지 받은 뒤의 기록
  const log = [...st.logs].reverse().find(l => l.body.tab === 'board');
  const user = log.body.messages.find(m => m.role === 'user');
  expect(user.files).toEqual([{ name: '할머니.png', size: PNG.length, type: 'image/png' }, { name: '대본.txt', size: Buffer.byteLength(SCRIPT_TEXT), type: 'text/plain' }]);
  expect(log.raw).not.toContain('대본고유문장QX');
  expect(log.raw).not.toMatch(/data:image|base64,/);
  expect(log.body.final.mats[0].photo).toBe(1);

  /* 재료 그림: 사진을 이은 순자는 참고 사진과 함께 영상 서버(/storyboard)로 */
  const mat = await page.evaluate(() => window.__sbTest.get().mats[0]);
  expect(mat.photo).toMatch(/^p/);
  await page.evaluate(() => { const w = window.__sbTest.get(); w.step = 3; w.view = 3; w.audit = null; window.__sbTest.set(JSON.parse(JSON.stringify(w))); });
  const card = page.locator('#sbStage .sb-mat', { hasText: '순자' });
  await expect(card.locator('.sb-mat-photo')).toContainText('사진1을 참고 사진으로');
  page.once('dialog', d => d.accept());
  await card.locator('button', { hasText: '그리기' }).click();
  await expect.poll(() => st.boards.length).toBe(1);
  expect(st.boards[0].images).toHaveLength(1);
  expect(st.boards[0].images[0]).toBe(lastUserImages(sent)[0]);
  expect(st.boards[0].prompt).toContain('The attached reference photo shows the real 순자');
  /* 그 뒤 「빼기」를 누르면 참고 사진 없이 다시 그릴 수 있다 */
  await card.locator('.sb-mat-photo button', { hasText: '빼기' }).click();
  await expect(card.locator('.sb-mat-photo')).toHaveCount(0);
  expect(await page.evaluate(() => window.__sbTest.matRefs(window.__sbTest.get().mats[0]).length)).toBe(0);
  expect(errors).toEqual([]);
});

/* ---------- 내 키 로그인 ---------- */
async function openKeyMode(page, answer) {
  await openMaker(page);
  const st = { chats: [] };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (!Array.isArray(body.messages)) return route.abort();
    st.chats.push(body);
    await answer(route, st.chats.length, body);
  });
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabBoard');
  return st;
}
const pickModel = (page, model) => page.evaluate(m => { const s = document.getElementById('aiModel'); s.value = m; s.dispatchEvent(new Event('change', { bubbles: true })); }, model);
const reply = (route, object) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(object) } }] }) });

test('콘티 첨부: 사진을 못 보는 모델이면 보내지 않고 알리며, 보내기에 실패하면 첨부가 첨부 칸으로 돌아오고, 새로 시작하면 비워진다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openKeyMode(page, (route, n) => (n === 1
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"잠시 문제"}}' })
    : reply(route, { reply: '사진을 봤어요.', suggestions: [] })));
  await pickModel(page, 'deepseek-v4-pro');
  await page.setInputFiles('#sbChatFile', photo('카페.png'));
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  await page.locator('#sbChatSendBtn').click();                     // 글 없이 사진만
  await expect(page.locator('#aiStatus')).toContainText('사진은 deepseek-flash 모델만');
  expect(st.chats).toHaveLength(0);
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);

  /* 사진 모델로 바꿔 보낸다 — 첫 번째는 실패: 첨부와 말이 되돌아온다 */
  await pickModel(page, 'deepseek-flash');
  await page.fill('#sbChatInput', '이런 분위기의 카페');
  await page.locator('#sbChatSendBtn').click();
  await expect(page.locator('#sbChatLog .chat-failed')).toBeVisible();
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  await expect(page.locator('#sbChatInput')).toHaveValue('이런 분위기의 카페');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceBoardPhotos') || '[]').length)).toBe(0);   // 보내지 못한 사진은 대화에 남지 않는다
  /* 다시 보내면 같이 간다 */
  await page.locator('#sbChatLog .chat-failed button').click();
  await expect(page.locator('#sbChatLog')).toContainText('사진을 봤어요.');
  expect(lastUserImages(st.chats[1])).toHaveLength(1);
  expect(lastUserText(st.chats[1])).toContain('(사진1 첨부)');
  /* 새로 고쳐도 대화의 사진이 남는다 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbChatLog .ai-msg.user .ai-thumb img')).toHaveAttribute('src', /^data:image\/jpeg/);

  /* 새로 시작: 첨부 칸과 대화의 사진을 비운다 */
  await page.setInputFiles('#sbChatFile', photo('다음.png'));
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  page.once('dialog', d => d.accept());
  await page.click('#sbResetBtn');
  await expect(page.locator('#sbAttachList > *')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('seedanceBoardPhotos'))).toBeNull();
  expect(errors).toEqual([]);
});

test('콘티 첨부: 받지 않는 파일은 이름과 까닭을 알리고, 첨부만으로도 보낼 수 있다', async ({ page }) => {
  const st = await openKeyMode(page, route => reply(route, { reply: '대본을 읽었어요.', suggestions: [] }));
  await page.setInputFiles('#sbChatFile', [{ name: '계약서.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') }, script]);
  await expect(page.locator('#aiStatus')).toContainText('계약서.pdf(받지 않는 종류)');
  await expect(page.locator('#sbAttachList .sb-doc-chip')).toHaveCount(1);
  await page.locator('#sbChatSendBtn').click();
  await expect(page.locator('#sbChatLog')).toContainText('대본을 읽었어요.');
  expect(lastUserText(st.chats[0])).toContain('첨부한 파일을 참고해 줘.');
  expect(lastUserText(st.chats[0])).toContain(SCRIPT_TEXT);
  expect(lastUserImages(st.chats[0])).toHaveLength(0);
});

test('콘티 첨부: 첨부 칸 스크립트가 통째로 깨져도 콘티 대화는 글로 되고, 📎 단추는 숨어 있다', async ({ page }) => {
  const url = writeVariant(test.info(), 'board-attach-broken', html => html.replace('/* 콘티 대화에 붙일 파일을 받아 두는 칸.', '))) 문법 오류 /* 콘티 대화에 붙일 파일을 받아 두는 칸.'));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const chats = [];
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (!Array.isArray(body.messages)) return route.abort();
    chats.push(body);
    await reply(route, { reply: '어떤 영상인지 더 말해 주세요.', suggestions: [] });
  });
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabBoard');
  expect(await page.evaluate(() => typeof window.SeedanceBoardAttach)).toBe('undefined');
  await expect(page.locator('#sbChatAttachBtn')).toBeHidden();
  await page.fill('#sbChatInput', '카페 광고 콘티');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('어떤 영상인지 더 말해 주세요.');
  expect(chats).toHaveLength(1);
});
