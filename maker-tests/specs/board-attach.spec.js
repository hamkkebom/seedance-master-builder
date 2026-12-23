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
  const st = { chats: [], writes: [], sheets: [], logs: [], boards: [], boardItems: [] };
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: false }) }));
  await page.route(`${PROXY}/deepseek/**`, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const system = String(body.messages[0].content), input = () => JSON.parse(body.messages[1].content);
    let reply;
    /* 프롬프트 쓰기 · 콘티 칸 쓰기는 대화가 아니라 따로 답한다 */
    if (system.includes('프롬프트의 재료를 영어로')) {
      st.writes.push(input());
      reply = { grade: 'A 12-second realistic film scene', arc: 'lonely to glad', overall: 'Sunja gets a call', scene: 'a kitchen', aesthetic: 'soft light', refs: input().materials.map(m => ({ name: m.name, en: 'Sunja', look: 'a grandmother' })), absent: [], camera: '', continues: true, lang: 'Korean', speech: '',
        shots: input().part.shots.map(shot => ({ from: shot.from, to: shot.to, cut: '', text: `Scene of ${shot.what.includes('주름진') ? 'wrinkled hands' : 'Sunja'}. ${shot.says.map(line => `Sunja (Korean) [soft; speaking]: "${line.tag}"`).join(' ')}` })), meanings: { L1: 'Hello' }, sfx: '', music: '', mix: '', subtitle: '' };
    } else if (system.includes('콘티 그림의 칸 설명으로 옮기는')) {
      st.sheets.push(input());
      reply = { scene: 'a kitchen', names: [{ name: '순자', called: 'Sunja' }], panels: Array.from({ length: input().shots || 1 }, (_, i) => ({ moment: (input().prompt.match(/^Shot \d+ \([^)]*\): (.*)$/gm) || [])[i] || 'Sunja sits', framing: '' })) };
    } else { st.chats.push(body); reply = replies[Math.min(st.chats.length, replies.length) - 1]; }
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
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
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
  expect(st.boards[0].prompt).toContain('The attached reference photo is a photo of the real 순자, and this must be the very same person');
  expect(st.boards[0].prompt).toContain('keep the exact face');
  expect(st.boards[0].prompt).not.toContain('Full body from head to toe');   // 전신으로 작게 그리면 얼굴이 바뀐다
  /* 그 뒤 「빼기」를 누르면 참고 사진 없이 다시 그릴 수 있다 */
  await card.locator('.sb-mat-photo button', { hasText: '빼기' }).click();
  await expect(card.locator('.sb-mat-photo')).toHaveCount(0);
  expect(await page.evaluate(() => window.__sbTest.matRefs(window.__sbTest.get().mats[0]).length)).toBe(0);
  expect(errors).toEqual([]);
});

/* 사진 그대로 쓰기 (2026-12-14 요청: 「그리는게아니고 그대로 사용해」 「얼굴이 완전히 똑같아야해」)
   AI가 asis 로 잇거나, 재료 카드에서 바로 올린 사진은 그리지 않고 그대로 재료 그림이 된다 — 크레딧 없이, 콘티·영상에 그 사진이 붙는다 */
test('콘티 사진 그대로: 「그대로 써」라고 하면 사진이 그리지 않고 재료 그림이 되고, 카드에서 올린 사진도 그대로 쓰며, 콘티·영상에 그 사진이 붙는다', async ({ page }) => {
  const errors = collectErrors(page);
  const PHONE = { kind: 'prop', name: '휴대폰', look: '검은 스마트폰', voice: '' };
  const st = await openServerMode(page, [
    { reply: '사진을 그리지 않고 그대로 순자 재료 그림으로 쓸게요.', suggestions: [], brief: BRIEF, parts: [{ ...PART, uses: ['순자', '휴대폰'] }], mats: [{ ...SUNJA, photo: 1, asis: true }, PHONE] }
  ]);
  await page.click('#aiTabBoard');
  await page.setInputFiles('#sbChatFile', [photo('마담K.png')]);
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  await page.fill('#sbChatInput', '그리는게아니고 그대로 사용해');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('그대로 순자 재료 그림으로');
  expect(st.chats[0].messages[0].content).toContain('"asis":true');
  expect(st.chats[0].messages[0].content).toContain('사진을 그대로 쓸 수 없다고 말하지 않는다');
  expect(st.chats[0].messages[0].content).toContain('[다시 쓰기]');   // 원한 게 아니면 덧붙이지 말고 의도대로 처음부터
  expect(st.chats[0].messages[0].content).toContain('사진의 배경·자세·표정·조명은 쓰지 않는다');
  const sentPhoto = lastUserImages(st.chats[0])[0];
  await expect.poll(() => st.logs.some(l => l.body.tab === 'board' && (((l.body.final || {}).mats || [])[0] || {}).asis === true)).toBe(true);

  /* 3 재료 그림: 순자는 사진 그대로 — 그리지 않았는데 그림 칸에 사진이 있다 */
  await page.evaluate(() => { const w = window.__sbTest.get(); w.step = 3; w.view = 3; w.audit = null; window.__sbTest.set(JSON.parse(JSON.stringify(w))); });
  const sunja = page.locator('#sbStage .sb-mat', { hasText: '순자' });
  await expect(sunja.locator('.sb-mat-photo')).toContainText('사진1을 그리지 않고 그대로 재료 그림으로');
  await expect(sunja.locator('.sb-mat-top em')).toHaveText('사진 그대로');
  await expect(sunja.locator('img.sb-img')).toHaveAttribute('src', sentPhoto);
  await expect(sunja.locator('button', { hasText: '사진 참고해 새로 그리기' })).toBeVisible();

  /* 휴대폰은 카드에서 바로 사진을 올린다 — 사진2, 그대로 재료 그림 */
  const phone = page.locator('#sbStage .sb-mat', { hasText: '휴대폰' });
  await expect(phone.locator('button', { hasText: '📷 사진 올리기' })).toBeVisible();
  await phone.locator('input.sb-mat-file').setInputFiles(photo('내 폰.png'));
  await expect(phone.locator('.sb-mat-photo')).toContainText('사진2을 그리지 않고 그대로 재료 그림으로');
  await expect(phone.locator('img.sb-img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await expect(phone.locator('button', { hasText: '📷 사진 바꾸기' })).toBeVisible();
  expect(st.boards).toHaveLength(0);   // 하나도 그리지 않았다 (크레딧 없음)
  expect(await page.evaluate(() => window.__sbTest.stepOk(3))).toBeTruthy();   // 재료 그림 단계를 넘길 수 있다

  /* 영상에 붙는 그림 = 그 사진 그대로 */
  const att = await page.evaluate(async () => {
    const w = window.__sbTest.get(), ph = window.__sbTest.photos();
    return (await window.__sbTest.attachImages(w.parts[0])).map(x => ({ label: x.label, same: ph.some(p => p.data === x.data) }));
  });
  expect(att).toEqual([{ label: '순자 (인물)', same: true }, { label: '휴대폰 (소품)', same: true }]);

  /* 콘티를 그릴 때도 그 사진들이 붙는다 */
  await page.evaluate(() => { const w = window.__sbTest.get(); w.step = 5; w.view = 5; window.SeedanceCheckLoop = null; window.__sbTest.set(JSON.parse(JSON.stringify(w))); });
  page.once('dialog', d => d.accept());
  await page.locator('#sbStage .sb-card button', { hasText: '그리기' }).first().click();
  await expect.poll(() => st.boards.length).toBe(1);
  expect(st.boards[0].images).toHaveLength(2);
  expect(st.boards[0].images[0]).toBe(sentPhoto);

  /* 카드 사진을 빼면 그 재료는 다시 「아직 안 그림」, 쓰지 않는 사진은 저장 칸에서 지운다 */
  await page.evaluate(() => { const w = window.__sbTest.get(); w.view = 3; window.__sbTest.set(JSON.parse(JSON.stringify(w))); });
  await phone.locator('.sb-mat-photo button', { hasText: '빼기' }).click();
  await expect(phone.locator('.sb-mat-photo')).toHaveCount(0);
  await expect(phone.locator('button', { hasText: '📷 사진 올리기' })).toBeVisible();
  expect(await page.evaluate(() => [window.__sbTest.get().mats[1].job || null, window.__sbTest.photos().length])).toEqual([null, 1]);
  expect(errors).toEqual([]);
});

/* 말로 부탁한 일 (2026-12-14 요청: 「3 재료 그림으로」를 네 번 말해도 안 넘어가고 이야기만 다시 썼다)
   AI가 do 로 적으면 화면 단추와 같은 일을 한다 — 넘기기(점검만 남았으면 점검부터) · 그리기(값 확인 뒤) · 못 넘기면 까닭 */
test('콘티 말로 행동: 「넘어가」는 점검을 돌려 통과하면 넘기고, 「그려 줘」는 값을 확인받고 그 재료를 그리며, 못 넘어가면 까닭을 말한다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openServerMode(page, [
    { reply: '재료 그림 단계로 넘길게요.', suggestions: [], do: 'next', targets: [] },
    { gaps: [] },
    { reply: '순자 재료 그림 값을 먼저 보여 드릴게요.', suggestions: [], do: 'draw', targets: ['순자'] },
    { reply: '다음 단계로 넘길게요.', suggestions: [], do: 'next', targets: [] }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mat]) => window.__sbTest.set({ step: 2, view: 2, brief, parts: [part], mats: [mat] }), [BRIEF, PART, SUNJA]);
  await expect(page.locator('#sbGo')).toBeDisabled();   // 점검 전이라 단추로는 못 넘어간다

  await page.fill('#sbChatInput', '3 재료 그림으로');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => page.evaluate(() => window.__sbTest.get().step)).toBe(3);
  expect(st.chats).toHaveLength(2);                                     // 대화 + 점검
  expect(st.chats[0].messages[0].content).toContain('[행동 do]');
  expect(lastUserText(st.chats[0])).toContain('넘어가기: 불가');
  await expect(page.locator('#sbChatLog')).toContainText('재료 그림 단계예요');
  expect(await page.evaluate(() => window.__sbTest.get().parts[0].story)).toBe(PART.story);   // 이야기는 건드리지 않았다

  /* 「순자 그려 줘」 — 값을 확인받고 그 재료만 그린다 */
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });
  await page.fill('#sbChatInput', '순자 그려 줘');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => st.boards.length).toBe(1);
  expect(asked[0]).toContain('순자(인물)');
  expect(asked[0]).toContain('크레딧');
  expect(st.boards[0].prompt).toContain('순자');
  const steps = () => st.logs.flatMap(l => l.body.steps || []);
  await expect.poll(() => steps().filter(s => s.step === 'board.storyboard').map(s => [s.kind, s.ok, s.data.cost, !!s.session])).toEqual([['make', true, 2, true]]);   // 내부 과정 기록

  /* 그림이 아직이라 못 넘어간다 — 까닭을 말한다 */
  await page.fill('#sbChatInput', '넘어가');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('아직 4단계로 넘어갈 수 없어요 — 재료 그림을 모두 그리거나 「재료 그림 없이 진행」을 고르면 넘어갈 수 있어요');
  expect(await page.evaluate(() => window.__sbTest.get().step)).toBe(3);
  expect(errors).toEqual([]);
});

/* 그림을 보고 말로 고치기 (2026-12-14 요청: 「만든 콘티를 기반으로 대화 피드백하면 고치도록」)
   3단계부터 지금 화면의 그림(콘티·재료 그림)을 AI에 함께 보여 주고, AI가 고친 편의 콘티를 다시 그린다 — 이야기를 고쳐 점검이 풀리면 점검을 다시 돌려 올라간다 */
test('콘티 그림 보고 고치기: 콘티를 보고 말하면 AI가 그 콘티 그림을 함께 받고, 고친 이야기로 점검을 다시 통과해 그 편 콘티를 다시 그린다', async ({ page }) => {
  const errors = collectErrors(page);
  const FIXED = { ...PART, shots: [PART.shots[0], { from: 4, to: 8, what: '식탁 위 휴대폰이 울리고, 주름진 손의 순자가 고개를 든다.', says: [] }, PART.shots[2]] };
  const st = await openServerMode(page, [
    { reply: '콘티에서 순자가 젊어 보이고 휴대폰이 안 보였어요. 2번 샷에 휴대폰과 주름진 손을 넣었어요. 1편 콘티를 다시 그릴게요.', suggestions: [], parts: [FIXED], do: 'boards', targets: ['1'] },
    { gaps: [] }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mat]) => { window.SeedanceCheckLoop = null; window.__sbTest.set({ step: 6, view: 5, brief, parts: [part], mats: [mat] }); }, [BRIEF, PART, SUNJA]);
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });

  await page.fill('#sbChatInput', '1편 콘티에서 할머니가 너무 젊어 보이고 휴대폰이 안 보여');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => st.boards.length).toBe(1);

  /* AI는 화면의 콘티 그림을 함께 받았다 */
  const sent = st.chats[0];
  expect(sent.messages[0].content).toContain('[그림 보고 고치기]');
  expect(lastUserText(sent)).toContain('[화면 그림]');
  expect(lastUserText(sent)).toContain('그림 A = 1편 콘티');
  expect(lastUserImages(sent)).toHaveLength(1);
  expect(lastUserImages(sent)[0]).toMatch(/^data:image\//);
  /* 이야기를 고쳐 점검이 풀렸다 → 점검을 다시 돌리고, 고친 이야기로 프롬프트를 새로 쓴 뒤, 그 프롬프트로 1편 콘티를 다시 그린다 (값 확인 뒤) */
  expect(st.chats).toHaveLength(2);
  await expect(page.locator('#sbChatLog')).toContainText('빈 구간 점검을 다시 통과해 4단계(프롬프트)로 돌아왔어요');
  expect(st.writes).toHaveLength(1);
  expect(st.writes[0].part.shots[1].what).toBe(FIXED.shots[1].what);
  expect(st.sheets[0].prompt).toContain('wrinkled hands');
  expect(asked[0]).toContain('1편 콘티');
  expect(st.boards[0].prompt).toContain('wrinkled hands');
  expect(await page.evaluate(() => [window.__sbTest.get().step, window.__sbTest.get().parts[0].shots[1].what])).toEqual([5, FIXED.shots[1].what]);

  /* 3단계 화면이면 재료 그림을 보여 준다 */
  const msgs = await page.evaluate(() => { const w = window.__sbTest.get(); w.view = 3; w.talk.push({ role: 'user', text: '순자 머리가 짧아' }); return window.__sbTest.apiMessages(true, [{ label: '재료 그림 「순자」(인물)', data: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }]); });
  const last = msgs[msgs.length - 1];
  expect(last.content.find(x => x.type === 'text').text).toContain('그림 A = 재료 그림 「순자」(인물)');
  /* 사진을 못 보는 모델이면 그림을 붙이지 않는다 */
  const blind = await page.evaluate(() => window.__sbTest.apiMessages(false, [{ label: '1편 콘티', data: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }]));
  expect(typeof blind[blind.length - 1].content).toBe('string');
  expect(errors).toEqual([]);
});

/* 사진 연결은 화면이 확인해 적는다 (2026-12-14 마담K 작업: AI는 「사진3을 붙였어요」라 했지만 타로 그림 7장 모두 사진 0장)
   AI가 "사진3"처럼 글자로 적어도 잇고, 없는 사진이면 그렇다고 적고, 붙였다고만 하고 잇지 않았으면 알린다.
   사진은 큰 저장 칸(IndexedDB)에 두어 새로 고쳐도 남는다 */
test('콘티 사진 확인: 이어진 사진은 화면이 말풍선에 적고, 못 이은 사진·말만 한 연결은 알리며, 사진은 새로 고쳐도 남는다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openServerMode(page, [
    { reply: '사진1을 순자에 붙였어요.', suggestions: [], brief: BRIEF, parts: [PART], mats: [{ ...SUNJA, photo: '사진1' }] },
    { reply: '사진5를 붙였어요.', suggestions: [], mats: [{ ...SUNJA, photo: 5 }] },
    { reply: '사진 번호 1도 붙여 두었어요.', suggestions: [] }
  ]);
  await page.click('#aiTabBoard');
  await page.setInputFiles('#sbChatFile', [photo('순자.png')]);
  await page.fill('#sbChatInput', '이 사진이 순자야');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('📷 순자 ← 사진1 연결됨 — 그릴 때 참고 사진으로 붙어요');
  const linked = await page.evaluate(() => window.__sbTest.get().mats[0].photo);
  expect(linked).toBeTruthy();
  expect(st.chats[0].messages[0].content).toContain('[사진 확인]');

  await page.fill('#sbChatInput', '사진5로 바꿔');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('⚠ 순자: 사진5을 찾지 못해 잇지 못했어요 (이 브라우저에 남은 사진 1장)');
  expect(await page.evaluate(() => window.__sbTest.get().mats[0].photo)).toBe(linked);   // 있던 사진은 그대로

  await page.fill('#sbChatInput', '붙였어?');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('⚠ 화면 확인: 이번 답에서 새로 이어진 사진은 없어요');

  /* 큰 저장 칸: 작은 칸(localStorage)에는 사진이 없고, 새로 고쳐도 사진이 남는다 */
  await expect.poll(() => page.evaluate(() => localStorage.getItem('seedanceBoardPhotos'))).toBeNull();
  await page.reload();
  await page.waitForFunction(() => window.__sbTest && window.__sbTest.photos().length === 1);
  expect(await page.evaluate(() => window.__sbTest.photos()[0].id)).toBe(linked);
  expect(errors).toEqual([]);
});

/* 여러 장 그려 고르기 (2026-12-14 요청: 「여러가지 버전으로」) · 보낸 콘티 그림의 칸 순서·구도대로 다시 그리기 (「4번사진 콘티 구성으로 변경해줘 순서나 구도 모두」) */
test('콘티 여러 장·구도: 「여러 장」은 그 재료를 값 확인 뒤 여러 장 그리고 카드에서 고르며, 보낸 콘티 그림은 그 편 콘티의 구도 참고로 맨 앞에 붙는다', async ({ page }) => {
  const errors = collectErrors(page);
  const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const st = await openServerMode(page, [
    { reply: '순자를 세 장 그릴게요. 마음에 드는 걸 고르세요.', suggestions: [], do: 'draw', targets: ['순자'], versions: 3 },
    { reply: '사진1의 칸 순서와 구도대로 1편 콘티를 다시 그릴게요.', suggestions: [], parts: [{ ...PART, layout: 1 }], do: 'boards', targets: ['1'] }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mat, gif]) => window.__sbTest.set({ step: 4, view: 3, brief, parts: [part], mats: [{ ...mat, job: { id: 'old-1', at: 1, sig: '', url: gif } }] }), [BRIEF, PART, SUNJA, GIF]);
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });

  await page.fill('#sbChatInput', '순자 여러 가지 버전으로 그려 줘');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => st.boards.length).toBe(3);
  expect(asked[0]).toContain('재료 그림 3장');
  expect(asked[0]).toContain('순자(인물) 1/3, 순자(인물) 2/3, 순자(인물) 3/3');
  expect(st.chats[0].messages[0].content).toContain('[여러 장·구도]');
  /* 서버가 세 번째를 받은 뒤 화면이 그 답을 적을 때까지 기다린다 */
  await expect.poll(() => page.evaluate(() => { const m = window.__sbTest.get().mats[0]; return { job: m.job.id, alts: (m.alts || []).map(j => j.id) }; })).toEqual({ job: 'board-3', alts: ['board-2', 'board-1', 'old-1'] });

  /* 카드의 다른 그림 줄에서 예전 그림을 고르면 그걸 쓰고, 지금 그림은 다른 그림으로 내려간다 */
  const card = page.locator('#sbStage .sb-mat', { hasText: '순자' });
  await expect(card.locator('.sb-alts')).toContainText('다른 그림 3장');
  await expect(card.locator('button', { hasText: '여러 장 그려 고르기' })).toBeVisible();
  await card.locator('.sb-alts button[aria-label*="이 그림으로 쓰기"]').click();
  expect(await page.evaluate(() => { const m = window.__sbTest.get().mats[0]; return [m.job.id, m.alts.map(j => j.id)]; })).toEqual(['old-1', ['board-3', 'board-2', 'board-1']]);

  /* 보낸 콘티 그림(사진1)의 구도대로 1편 콘티 (새로 그리는 동안 3단계로 내려왔던 것을 다시 5단계로) */
  await page.evaluate(() => { const w = window.__sbTest.get(); w.step = 5; w.view = 5; window.SeedanceCheckLoop = null; window.__sbTest.set(JSON.parse(JSON.stringify(w))); });
  await page.setInputFiles('#sbChatFile', [photo('내 콘티.png')]);
  await page.fill('#sbChatInput', '1편 콘티를 이 그림 구성으로 바꿔 줘 순서나 구도 모두');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => st.boards.length).toBe(4);
  expect(st.boards[3].images.length).toBeGreaterThanOrEqual(2);
  expect(await page.evaluate(src => window.__sbTest.photos().some(p => p.data === src), st.boards[3].images[0])).toBe(true);   // 맨 앞 = 보낸 콘티 그림
  expect(st.boards[3].prompt).toContain('Reference image 1 is a storyboard sheet the user made for this scene');
  expect(st.boards[3].prompt).toContain('Reference image 2 shows only the appearance of Sunja');
  await expect(page.locator('#sbChatLog')).toContainText('📐 1편 콘티 ← 사진1의 칸 순서·구도를 따라 그려요');
  const board = page.locator('#sbStage .sb-card[data-part="1"]');
  await expect(board.locator('.sb-mat-photo')).toContainText('📐 사진1의 칸 순서·구도를 따라 그려요');
  /* 빼면 구도 사진이 떨어진다 */
  await board.locator('.sb-mat-photo button', { hasText: '빼기' }).click();
  expect(await page.evaluate(() => window.__sbTest.get().layouts)).toEqual({});
  expect(errors).toEqual([]);
});

/* AI 자기 점검 (2026-12-14 기록 289: 「2-6을 두 손으로 감싸 잡게 바꿨어요」를 두 번 말했지만 값은 그대로 — 사용자가 「안 바뀌었잖아」를 되풀이)
   콘티 대화는 깊게 생각(high)하고, 말한 고침이 값에 없으면 화면이 한 번 되물어 받아 넣으며, 실제로 바뀐 글을 말풍선에 적는다.
   "1편"처럼 적은 편 번호도 알아듣고, 빠뜨린 칸(줄거리·모습 글)은 지우지 않는다 */
test('콘티 AI 자기 점검: 바꿨다고 하고 값을 안 보내면 화면이 되물어 받아 넣고, 실제로 바뀐 글을 적으며, 빠뜨린 칸은 그대로 둔다', async ({ page }) => {
  const errors = collectErrors(page);
  const NEW2 = '식탁 위 휴대폰이 울리고, 주름진 손의 순자가 고개를 든다.';
  const st = await openServerMode(page, [
    { reply: '1편 2번 샷을 휴대폰이 울리게 바꿨어요.', suggestions: [] },
    { reply: '1편 2번 샷에 울리는 휴대폰을 넣었어요. 순자 목소리도 더 낮게 적었어요.', suggestions: [], parts: [{ no: '1편', shots: [PART.shots[0], { from: 4, to: 8, what: NEW2, says: [] }, PART.shots[2]] }], mats: [{ name: '순자', voice: '아주 낮고 느린 목소리' }] }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mat]) => window.__sbTest.set({ step: 2, view: 2, brief, parts: [part], mats: [mat] }), [BRIEF, PART, SUNJA]);

  await page.fill('#sbChatInput', '2번 샷에 휴대폰이 울리는 게 안 보여');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('✏ 바뀐 글: 1편 샷 2, 재료 「순자」 목소리 글');
  expect(st.chats).toHaveLength(2);
  expect(st.chats[0].reasoning_effort).toBe('high');                 // 깊게 생각한다
  expect(st.chats[0].messages[0].content).toContain('[자기 점검]');
  // 2026-12-15 기록 321: look의 자세·얼룩이 그림에 박히고, 카드 한 벌에 한 장 그림을 정해 카드가 복사돼 보였다
  expect(st.chats[0].messages[0].content).toContain('[재료 글]');
  expect(st.chats[0].messages[0].content).toContain('하나하나 겉모습(그림·무늬·표지·글자)이 서로 다르다');
  expect(st.chats[0].messages[0].content).toContain('앞선 답에서 고쳤다고 말한 것이');
  // 범용 프로그램이다: 규칙 예시에 특정 작업의 이름이 들어가면 AI가 다른 기획에도 끌어온다
  expect(st.chats[0].messages[0].content).toContain('[사용자 뜻이 먼저]');
  expect(st.chats[0].messages[0].content).not.toMatch(/마담K|내담자|타로|별 카드|가온/);
  const ask = st.chats[1].messages[st.chats[1].messages.length - 1].content;
  expect(ask).toContain('[화면 확인]');
  expect(ask).toContain('바꿨다고 말했지만, 받은 값(parts·mats·brief)에는 실제로 바뀐 것이 하나도 없다');
  await expect(page.locator('#sbChatLog')).toContainText('울리는 휴대폰을 넣었어요');            // 다시 받은 답을 보여 준다
  await expect(page.locator('#sbChatLog')).not.toContainText('휴대폰이 울리게 바꿨어요');
  const w = await page.evaluate(() => { const x = window.__sbTest.get(); return { story: x.parts[0].story, title: x.parts[0].title, shot: x.parts[0].shots[1].what, look: x.mats[0].look, voice: x.mats[0].voice }; });
  expect(w).toEqual({ story: PART.story, title: PART.title, shot: NEW2, look: SUNJA.look, voice: '아주 낮고 느린 목소리' });
  expect(errors).toEqual([]);
});

/* 짚은 곳만 그대로 (2026-12-15 기록: 「카드 앞면을 고쳤습니다」라며 다른 재료만 바뀌고 앞면 글은 옛 뒷면 그대로 — 그려도 계속 뒷면,
   「2편 6번 샷을 바꿨어요」 — 그 편의 다른 칸만 바뀌어 샷은 그대로). 다른 곳이 바뀌었어도 짚은 곳이 그대로면 되묻고,
   그래도 그대로면 무엇이 그대로인지 적으며, 옛 글로 그리지 않는다(크레딧을 쓰지 않는다) */
const CARD = { kind: 'prop', name: '카드', look: '남색 바탕에 해와 달 무늬가 있는 카드 뒷면', voice: '' };
const BACK = { kind: 'prop', name: '카드 뒷면', look: '남색 바탕에 해와 달 무늬', voice: '' };
test('콘티 AI 자기 점검: 다른 곳만 바뀌고 짚은 재료·샷이 그대로면 되묻고, 그래도 그대로면 그대로인 곳을 적고 그리지 않는다', async ({ page }) => {
  const errors = collectErrors(page);
  const claim = { reply: '카드 앞면을 사진처럼 고쳤어요. 1편 2번 샷도 바꿨어요. 다시 그릴게요.', suggestions: [], mats: [{ ...BACK, look: '진한 남색 바탕에 해와 달 무늬' }], parts: [{ no: 1, title: '전화 한 통' }], do: 'draw', targets: ['카드'] };
  const st = await openServerMode(page, [claim, claim]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mats]) => window.__sbTest.set({ step: 3, view: 3, brief, parts: [part], mats }), [BRIEF, { ...PART, uses: ['순자', '카드'] }, [SUNJA, CARD, BACK]]);
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });

  await page.fill('#sbChatInput', '카드 앞면을 사진처럼 바꿔 줘');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('말한 고침이 실제 값에 들어가지 않았어요 — 그대로인 곳: 재료 「카드」 모습 글, 1편 2번 샷');
  await expect(page.locator('#sbChatLog')).toContainText('그래서 그리기는 하지 않았어요');
  expect(st.chats).toHaveLength(2);
  const ask = st.chats[1].messages[st.chats[1].messages.length - 1].content;
  expect(ask).toContain('값이 그대로인 곳이 있다: 재료 「카드」 모습 글, 1편 2번 샷');
  await page.waitForTimeout(400);
  expect(asked).toEqual([]);              // 값 확인 창도 없다
  expect(st.boards).toHaveLength(0);      // 옛 글로 그리지 않았다
  expect(await page.evaluate(() => window.__sbTest.get().mats.find(m => m.name === '카드').look)).toBe(CARD.look);
  expect(errors).toEqual([]);
});

test('콘티 AI 자기 점검: 되물어 짚은 재료의 글을 받으면 값 확인 뒤 새 글로 그린다', async ({ page }) => {
  const errors = collectErrors(page);
  const FRONT = '흰 바탕에 금색 테두리, 가운데에 웃는 여인이 그려진 카드 앞면';
  const st = await openServerMode(page, [
    { reply: '카드 앞면을 고쳤어요. 다시 그릴게요.', suggestions: [], mats: [{ ...BACK, look: '진한 남색 바탕' }], do: 'draw', targets: ['카드'] },
    { reply: '카드의 모습 글을 앞면으로 고쳤어요. 값을 먼저 보여 드릴게요.', suggestions: [], mats: [{ name: '카드', look: FRONT }], do: 'draw', targets: ['카드'] }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mats]) => window.__sbTest.set({ step: 3, view: 3, brief, parts: [part], mats }), [BRIEF, PART, [SUNJA, CARD, BACK]]);
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });
  await page.fill('#sbChatInput', '카드 앞면으로 다시 그려 줘');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => st.boards.length).toBe(1);
  expect(st.chats).toHaveLength(2);
  expect(asked[0]).toContain('카드(소품)');
  expect(st.boards[0].prompt).toContain(FRONT);                  // 방금 고친 글로 그린다
  expect(st.boards[0].prompt).not.toContain('해와 달');
  await expect(page.locator('#sbChatLog')).not.toContainText('말한 고침이 실제 값에 들어가지 않았어요');
  expect(errors).toEqual([]);
});

/* 사진 그대로·단추 미루기·지우고 새로 (2026-12-15 기록: 「사진 그대로 쓰는 건 제 쪽에서 안 돼요」, 「다시 그리기를 몇 번 누르세요」,
   「기존 재료 지우고 사진3번으로 새로 만들어」) */
test('콘티 대화: 「그대로 쓸게요」만 하고 asis가 없으면 되물어 사진 그대로 넣고, 그리기 단추를 누르라고 하면 되물어 do로 여러 장 그린다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openServerMode(page, [
    { reply: '사진을 그대로 순자 재료 그림으로 쓸게요.', suggestions: [] },
    { reply: '사진1을 그리지 않고 그대로 순자 재료 그림으로 넣었어요.', suggestions: [], mats: [{ name: '순자', photo: 1, asis: true }] },
    { reply: '카드를 여러 버전으로 보려면 「다시 그리기」를 몇 번 누르세요.', suggestions: [] },
    { reply: '카드를 세 장 그릴게요. 값을 먼저 보여 드릴게요.', suggestions: [], do: 'draw', targets: ['카드'], versions: 3 }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mats]) => window.__sbTest.set({ step: 3, view: 3, brief, parts: [part], mats }), [BRIEF, PART, [SUNJA, CARD]]);
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });

  await page.setInputFiles('#sbChatFile', [photo('얼굴.png')]);
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  await page.fill('#sbChatInput', '그리는 게 아니고 이 사진 그대로 사용해');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('📷 순자 ← 사진1 연결됨 — 그리지 않고 그대로 재료 그림으로 써요');
  expect(st.chats).toHaveLength(2);
  expect(st.chats[1].messages[st.chats[1].messages.length - 1].content).toContain('사진을 그대로 재료 그림으로 쓴다고 말했지만 그렇게 된 재료가 없다');
  expect(st.chats[0].messages[0].content).toContain('「이 사진 그대로 쓰기」');
  expect(await page.evaluate(() => !!window.__sbTest.get().mats[0].job.photo)).toBe(true);
  expect(st.boards).toHaveLength(0);       // 사진 그대로는 크레딧 없음

  await page.fill('#sbChatInput', '카드 여러가지 버전으로');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => st.boards.length).toBe(3);
  expect(st.chats).toHaveLength(4);
  expect(st.chats[3].messages[st.chats[3].messages.length - 1].content).toContain('그리기 단추를 누르라고 했다');
  expect(st.chats[2].messages[0].content).toContain('그리기 단추를 누르라고 하지 말고 do를 적는다');
  expect(asked[0]).toContain('카드(소품) 1/3, 카드(소품) 2/3, 카드(소품) 3/3');
  await expect(page.locator('#sbChatLog')).not.toContainText('몇 번 누르세요');
  expect(errors).toEqual([]);
});

test('콘티 대화: 같은 답에 drop과 mats로 같은 재료를 보내면 옛 글·그림을 버리고 새로 만들고, drop만 보내면 그 재료와 그 사진을 지운다', async ({ page }) => {
  const errors = collectErrors(page);
  const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const FRONT = '흰 바탕에 금색 테두리 카드 앞면';
  const st = await openServerMode(page, [
    { reply: '옛 카드 재료를 지우고 사진1로 새로 만들었어요.', suggestions: [], drop: ['카드'], mats: [{ kind: 'prop', name: '카드', look: FRONT, photo: 1, asis: true }] },
    { reply: '카드 뒷면 재료를 지웠어요.', suggestions: [], drop: ['카드 뒷면'] }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mats, gif]) => window.__sbTest.set({ step: 3, view: 3, brief, parts: [part], mats: [mats[0], { ...mats[1], job: { id: 'old-card', at: 1, sig: '', url: gif }, alts: [{ id: 'older', at: 1, sig: '', url: gif }] }, mats[2]] }), [BRIEF, PART, [SUNJA, CARD, BACK], GIF]);

  await page.setInputFiles('#sbChatFile', [photo('앞면.png')]);
  await expect(page.locator('#sbAttachList .ai-thumb')).toHaveCount(1);
  await page.fill('#sbChatInput', '기존 카드 재료 지우고 이 사진으로 앞면 새로 만들어');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('📷 카드 ← 사진1 연결됨');
  const card = await page.evaluate(() => { const m = window.__sbTest.get().mats.find(x => x.name === '카드'); return m ? { look: m.look, photo: !!m.job.photo, alts: m.alts || [] } : null; });
  expect(card).toEqual({ look: FRONT, photo: true, alts: [] });
  expect(st.chats).toHaveLength(1);        // 말한 대로 바뀌었으니 되묻지 않는다

  await page.fill('#sbChatInput', '카드 뒷면 재료는 지워');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('재료 「카드 뒷면」 뺌');
  expect(await page.evaluate(() => window.__sbTest.get().mats.map(m => m.name))).toEqual(['순자', '카드']);
  expect(st.chats).toHaveLength(2);
  expect(st.chats[0].messages[0].content).toContain('drop과 mats에 같은 이름을 함께 보낸다');
  expect(errors).toEqual([]);
});

test('콘티 대화: 카드에서 올린 사진을 가진 재료를 지우고 그 사진 번호로 새로 만들면, 번호가 당겨지지 않고 같은 사진이 이어진다', async ({ page }) => {
  const errors = collectErrors(page);
  const FRONT = '흰 바탕에 금색 테두리 카드 앞면';
  const st = await openServerMode(page, [
    { reply: '옛 카드 재료를 지우고 사진1로 새로 만들었어요.', suggestions: [], drop: ['카드'], mats: [{ kind: 'prop', name: '카드', look: FRONT, photo: 1, asis: true }] }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, part, mats]) => window.__sbTest.set({ step: 3, view: 3, brief, parts: [part], mats }), [BRIEF, PART, [SUNJA, CARD]]);
  const card = page.locator('#sbStage .sb-mat', { hasText: '카드' });
  await card.locator('input.sb-mat-file').setInputFiles(photo('앞면.png'));     // 카드에서 바로 올린 사진 = 사진1
  await expect(card.locator('.sb-mat-photo')).toContainText('사진1');
  const id = await page.evaluate(() => window.__sbTest.get().mats.find(m => m.name === '카드').photo);

  await page.fill('#sbChatInput', '기존 카드 재료 지우고 사진1번으로 새로 만들어');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('📷 카드 ← 사진1 연결됨');
  await expect(page.locator('#sbChatLog')).not.toContainText('찾지 못해');
  const w = await page.evaluate(() => { const m = window.__sbTest.get().mats.find(x => x.name === '카드'); return { look: m.look, photo: m.photo, asis: m.job.photo, kept: window.__sbTest.photos().length }; });
  expect(w).toEqual({ look: FRONT, photo: id, asis: id, kept: 1 });
  expect(st.chats).toHaveLength(1);
  expect(errors).toEqual([]);
});

/* 대상이 아닌 말은 「고쳤다」의 대상으로 세지 않는다 — 괜히 되묻거나 맞는 그리기를 막지 않게 (리뷰 H2·M1~M4) */
test('콘티 AI 자기 점검: 「3편에 나오는」·「장면에 맞게」·「샷에 맞춰」·「5편 중」·짧은 재료 이름·「2-3번 더」·단추 설명은 되묻지 않고, 그대로 두었다는 마디 밖의 고침은 잡는다', async ({ page }) => {
  const errors = collectErrors(page);
  const KEY = { kind: 'prop', name: '열쇠', look: '낡은 놋쇠 열쇠', voice: '' };
  const CAFE = { kind: 'place', name: '카페', look: '창이 큰 동네 카페', voice: '' };
  const DOOR = { kind: 'prop', name: '문', look: '나무 현관문', voice: '' };
  const six = Array.from({ length: 6 }, (_, i) => ({ from: i * 2, to: i * 2 + 2, what: `장면 ${i + 1}`, says: [] }));
  const parts = [1, 2, 3, 4, 5].map(no => ({ ...PART, no, title: `${no}편`, uses: ['순자', '열쇠'], shots: six }));
  const key = look => ({ mats: [{ name: '열쇠', look }] });
  const st = await openServerMode(page, [
    { reply: '3편에 나오는 열쇠를 고쳤어요. 값을 먼저 보여 드릴게요.', suggestions: [], ...key('녹슨 놋쇠 열쇠'), do: 'draw', targets: ['열쇠'] },
    { reply: '카페 장면에 맞게 순자 옷을 바꿨어요.', suggestions: [], mats: [{ name: '순자', look: '70대 할머니, 회색 코트' }] },
    { reply: '2편 6번 샷에 맞춰 열쇠 look을 고쳤어요.', suggestions: [], ...key('녹슨 놋쇠 열쇠, 붉은 끈') },
    { reply: '열쇠의 문구를 고쳤어요.', suggestions: [], ...key('녹슨 놋쇠 열쇠, 붉은 끈, 「101」 새김') },
    { reply: '전체 5편 중 2편을 고쳤어요.', suggestions: [], parts: [{ no: 2, story: '순자가 열쇠를 찾는다.' }] },
    { reply: '2-3번 더 고쳤어요.', suggestions: [], parts: [{ no: 2, title: '열쇠 찾기' }] },
    { reply: '콘티 그리기 단추를 누르면 그 편이 다시 그려져요.', suggestions: [] },
    { reply: '다른 건 그대로 두고 카드 앞면만 바꿨어요.', suggestions: [], ...key('은빛 열쇠') },
    { reply: '다른 건 그대로 두고 카드 앞면만 바꿨어요.', suggestions: [], ...key('은빛 열쇠') }
  ]);
  await page.click('#aiTabBoard');
  await page.evaluate(([brief, parts, mats]) => window.__sbTest.set({ step: 3, view: 3, brief, parts, mats }), [{ ...BRIEF, total: 60, count: 5 }, parts, [SUNJA, KEY, CAFE, DOOR, CARD]]);
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.accept(); });
  const say = async (text, n) => {
    await page.fill('#sbChatInput', text);
    await page.locator('#sbChatInput').press('Enter');
    await expect.poll(() => st.chats.length).toBe(n);
    await expect(page.locator('#sbChatSendBtn')).toBeEnabled();
  };
  await say('열쇠 고쳐서 그려 줘', 1);
  await expect.poll(() => st.boards.length).toBe(1);                 // 그리기의 대상(열쇠)은 실제로 바뀌었으니 막지 않는다
  expect(asked[0]).toContain('열쇠(소품)');
  for (const [i, text] of ['순자 옷', '열쇠 끈', '열쇠 글자', '2편', '2-3', '단추 어디'].entries()) await say(text, i + 2);
  await expect(page.locator('#sbChatLog')).not.toContainText('말한 고침이 실제 값에 들어가지 않았어요');
  expect(st.chats).toHaveLength(7);                                  // 하나도 되묻지 않았다
  /* 「그대로 두고」 마디만 빼고 본다 — 「카드 앞면만 바꿨어요」는 카드가 그대로라 되묻고 알린다 */
  await say('카드 앞면만', 9);
  await expect(page.locator('#sbChatLog')).toContainText('그대로인 곳: 재료 「카드」 모습 글');
  expect(st.chats[8].messages[st.chats[8].messages.length - 1].content).toContain('재료 「카드」 모습 글');
  await expect(page.locator('#sbChatLog')).toContainText('짚어 다시 말해 주세요');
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
