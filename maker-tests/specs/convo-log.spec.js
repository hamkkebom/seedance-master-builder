import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, openMaker, MAKER_FILE, chooseSeedance, writeStoryBeforeMake } from './helpers.js';

test.beforeEach(({ page }) => writeStoryBeforeMake(page));   // 빈 양식으로는 만들 수 없다
/* 이 파일은 Seedance 2.5 흐름을 시험한다 — 기본 도구가 Happy Wan(2026-12-15)이 되어 Seedance 를 골라 둔 사람으로 연다 */
test.beforeEach(({ page }) => chooseSeedance(page));

/* 대화 기록 (2026-12-09): 비밀번호로 로그인한 팀원이 메이커 AI와 나눈 대화·최종 결과·만들기 기록을 중계 서버(/convo/log)에 남긴다.
   이름 없음(브라우저 번호) · 비밀처럼 보이는 글자·사진 데이터는 빼고 · 「내 키로 로그인」은 기록 안 함 · 실패해도 메이커는 그대로.
   진짜 중계 서버·DeepSeek·수노·영상 서버는 부르지 않는다 (가짜 응답) */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);

const BGM = {
  axes: { kind: ['bgm'], model: ['v6'], length: ['auto'], variety: ['exact'] },
  slots: { use: 'unobtrusive background', exclude: 'vocals', tempo: 'relaxed, 85 BPM', genre: 'lo-fi hip hop', inst: 'electric piano, drums', mood: 'calm, warm', prod: 'lo-fi texture' },
  title: '노을 산책', lyrics: '', detail: '', durationSec: 0
};
const BGM_REPLY = { reply: '20초짜리 잔잔한 배경음악으로 정했어요. 이대로 만들까요?', suggestions: ['조금 더 밝게'], brief: BGM, ready: true, make: false };
const BRIGHT_REPLY = { reply: '조금 더 밝게 바꿨어요.', suggestions: [], brief: Object.assign({}, BGM, { slots: Object.assign({}, BGM.slots, { mood: 'bright, warm' }) }), ready: true, make: false };

/* 가짜 중계 서버: 로그인 · DeepSeek · 수노 · 대화 기록(/convo/log) — 받은 기록을 모두 적어 둔다 */
async function fakeRelay(page, opts = {}) {
  const st = { replies: opts.replies || [BGM_REPLY, BRIGHT_REPLY], chats: 0, logs: [], logCode: opts.logCode || 200, logAbort: !!opts.logAbort, generate: [] };
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: false }) }));
  await page.route(`${PROXY}/deepseek/**`, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const first = String(body.messages && body.messages[0] && body.messages[0].content);
    if (first.startsWith('[음악감독 검수]')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{}' } }] }) });
    st.chats++;
    const reply = st.replies[Math.min(st.chats, st.replies.length) - 1];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }] }) });
  });
  await page.route(`${PROXY}/suno/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*\/suno\//, '/suno/');
    const json = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/suno/status') return json({ configured: true, credits: 1234, usedToday: 3, dailyLimit: 20 });
    if (path === '/suno/generate') { st.generate.push(JSON.parse(req.postData() || '{}')); return json({ taskId: `task-${st.generate.length}`, usedToday: 4, dailyLimit: 20 }); }
    if (path === '/suno/task') return json({ status: 'FIRST_SUCCESS', done: false, failed: false, error: '', tracks: [] });
    if (path === '/suno/list') return json({ items: [] });
    return json({});
  });
  await page.route(`${PROXY}/convo/**`, async route => {
    const req = route.request();
    st.logs.push({ auth: req.headers()['authorization'] || '', raw: req.postData() || '', body: JSON.parse(req.postData() || '{}') });
    if (st.logAbort) return route.abort();
    return route.fulfill({ status: st.logCode, contentType: 'application/json', body: JSON.stringify(st.logCode === 200 ? { ok: true } : { error: { message: '기록 실패' } }) });
  });
  return st;
}

/* 가짜 팀 영상 서버 (만들기 창이 쓰는 것만) */
async function fakeVideoServer(page) {
  const st = { generate: [] };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: ['video', 'board', 'board-ref'], cli: true, ready: true, notice: '', problems: [], paired: true, auth: 'ok', serverTime: Date.now() });
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: 4645, account: 'me***@gmail.com', locked: true, lockedAccount: 'me***@gmail.com', accountOk: true, activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '', usedToday: 3, dailyLimit: 30, secondsToday: 40, dailySeconds: 600, scope: 'team' });
    if (url.pathname === '/accounts') return ok({ items: [{ id: 'main', account: 'me***@gmail.com', credits: 4645, signedIn: true, ok: true, main: true, active: true }], active: 'main', max: 4, adding: false, addError: '' });
    if (url.pathname === '/list') return ok({ items: [], usedToday: 3, dailyLimit: 30 });
    if (url.pathname === '/cost') return ok({ credits: 45 });
    if (url.pathname === '/generate') { st.generate.push(JSON.parse(req.postData() || '{}')); return ok({ id: 'job-new', status: 'queued' }); }
    return ok({ items: [] });
  });
  return st;
}

/* 비밀번호로 로그인한 메이커 — 기록은 짧게 기다렸다 보낸다 */
async function openWithPassword(page, transform) {
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; window.SeedanceConvoWaitMs = 120; window.SeedanceHelperGateTest = true; });
  const html = (transform || (h => h))(readFileSync(MAKER_FILE, 'utf8'));
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
}
async function setup(page, opts = {}, transform) {
  await blockNetwork(page);
  const st = await fakeRelay(page, opts);
  await openWithPassword(page, transform);
  return st;
}
async function musicSay(page, text, cards) {
  await page.click('#aiTabMusic');
  await page.fill('#muChatInput', text);
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(cards);
}
const lastLog = (st, tab) => [...st.logs].reverse().find(l => !tab || l.body.tab === tab);

test('대화 기록: 비밀번호로 들어오면 안내 한 줄이 보이고, 음악 대화가 늘 때마다 같은 기록 번호로 통째로 보낸다 — 이름·통행증·키는 없다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await setup(page);
  await expect(page.locator('#convoNote')).toBeVisible();
  await expect(page.locator('#convoNote')).toContainText('기록돼요');
  await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  await expect.poll(() => (lastLog(st, 'music') || { body: { messages: [] } }).body.messages.some(m => m.extra && m.extra.card)).toBe(true);   // 카드까지 담긴 기록
  const first = lastLog(st, 'music');
  expect(first.auth).toBe(`Bearer ${TOKEN}`);                              // 통행증은 머리글로만
  expect(first.raw).not.toContain(TOKEN);                                   // 기록 안에는 없다
  expect(first.body.browser).toMatch(/^[0-9a-f]{32}$/);
  expect(first.body.session).toMatch(/^[0-9a-f]{28}$/);
  expect(first.body.messages.find(m => m.role === 'user').text).toBe('할머니 영상에 쓸 잔잔한 배경음악');
  expect(first.body.messages.some(m => m.extra && m.extra.card && /lo-fi hip hop/.test(m.extra.card.style))).toBe(true);   // 카드 = 수노에 보낼 내용
  expect(first.body.final.brief.title).toBe('노을 산책');

  /* 「이건 아니다」로 고친 말도 같은 기록에 — 붙여 넣은 키는 지운다 */
  await musicSay(page, '이게 아니라 조금 더 밝게, secret garden 느낌. 참고로 내 키 sk-abcdefghijklmnop123456', 2);
  await expect.poll(() => lastLog(st, 'music').body.messages.filter(m => m.role === 'user').length).toBe(2);
  const second = lastLog(st, 'music');
  expect(second.body.session).toBe(first.body.session);
  expect(second.body.browser).toBe(first.body.browser);
  expect(second.raw).not.toContain('sk-abcdefghijklmnop123456');
  expect(second.raw).toContain('[키 뺌]');
  expect(second.raw).toContain('secret garden 느낌');                  // 보통 말은 지우지 않는다
  expect(second.body.final.brief.style).toContain('bright');

  /* 만들기를 누르면 그 대화에 만들기 기록이 붙는다 (보낸 스타일·모델 그대로) */
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  await expect.poll(() => (lastLog(st, 'music').body.events || []).length).toBe(1);
  const made = lastLog(st, 'music').body.events[0];
  expect(made.type).toBe('music_make');
  expect(made.detail.taskId).toBe('task-1');
  expect(made.detail.style).toContain('bright');
  expect(made.detail.model).toBe(st.generate[0].model);
  expect(errors).toEqual([]);
});

test('대화 기록: 첫 말과 첫 답이 똑같은 음악 대화 둘도(같은 칩으로 시작) 기록이 섞이지 않는다', async ({ page }) => {
  const st = await setup(page, { replies: [BGM_REPLY, BGM_REPLY] });
  await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  await expect.poll(() => st.logs.length).toBeGreaterThan(0);
  const first = lastLog(st, 'music').body.session;
  await page.click('#muResetBtn');
  await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  await expect.poll(() => new Set(st.logs.map(l => l.body.session)).size).toBe(2);
  expect(lastLog(st, 'music').body.session).not.toBe(first);
  expect(lastLog(st, 'music').body.events || []).toEqual([]);           // 앞 대화의 만들기 기록이 따라오지 않는다
});

test('대화 기록: 자유대화의 사진은 이름·크기·종류만, 새 대화는 새 기록 번호', async ({ page }) => {
  const st = await setup(page);
  const png = 'data:image/png;base64,' + 'iVBORw0KGgo'.repeat(40);
  await page.evaluate(png => {
    __chatTest.add({ role: 'user', text: '이 사진처럼 비 오는 골목', images: [png] }, { role: 'assistant', text: '좋아요, 비 오는 골목으로 갈게요.', images: [] });
    __chatTest.save();
  }, png);
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'chat').length).toBe(1);
  const one = lastLog(st, 'chat');
  expect(one.raw).not.toContain('iVBORw0KGgo');
  expect(one.body.messages[0].files).toEqual([{ name: '사진 1', size: Math.round(png.length * 0.75), type: 'image/png' }]);
  expect(one.body.ctx).toBe('');
  await page.evaluate(() => {
    __chatTest.reset();
    __chatTest.add({ role: 'user', text: '이번엔 바닷가 광고', images: [] }, { role: 'assistant', text: '바닷가로 갈게요.', images: [] });
    __chatTest.save();
  });
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'chat').length).toBe(2);
  expect(lastLog(st, 'chat').body.session).not.toBe(one.body.session);
});

test('대화 기록: 콘티 탭의 대화도 탭 이름(board)으로 남긴다', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '어떤 장면부터 볼까요?', suggestions: [] }] });
  await page.click('#aiTabBoard');
  await page.fill('#sbChatInput', '카페 광고 콘티');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#aiPanelBoard')).toContainText('어떤 장면부터 볼까요?');
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'board').length).toBeGreaterThan(0);
  const log = lastLog(st, 'board');
  expect(log.body.messages.filter(m => m.role === 'user').map(m => m.text)).toEqual(['카페 광고 콘티']);
});

test('대화 기록: 영상 만들기를 누르면 메이커에 프롬프트를 넣은 대화에 모델·길이·보낸 프롬프트가 붙는다 (그 뒤에 음악 대화를 했어도)', async ({ page }) => {
  await blockNetwork(page);
  const st = await fakeRelay(page);
  const srv = await fakeVideoServer(page);
  await openWithPassword(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.evaluate(() => {
    __chatTest.add({ role: 'user', text: '비 오는 골목 드라마', images: [] }, { role: 'assistant', text: '메이커에 넣었어요.', images: [], applied: '드라마 · 15초' });
    __chatTest.save();
  });
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'chat').length).toBe(1);
  await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'music').length).toBeGreaterThan(0);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await page.click('#hfGo');
  await expect.poll(() => srv.generate.length).toBe(1);
  await expect.poll(() => (lastLog(st, 'chat').body.events || []).length).toBe(1);
  const ev = lastLog(st, 'chat').body.events[0];
  expect(lastLog(st, 'music').body.events || []).toEqual([]);
  expect(ev.type).toBe('video_make');
  expect(ev.detail.model).toBe(srv.generate[0].model);
  expect(ev.detail.duration).toBe(srv.generate[0].duration);
  expect(ev.detail.prompt).toBe(srv.generate[0].prompt);
});

test('대화 기록: 「내 키로 로그인」은 기록하지 않고 안내도 없다', async ({ page }) => {
  let hits = 0;
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; });
  await openMaker(page);
  await page.route(`${PROXY}/convo/**`, route => { hits++; return route.abort(); });
  await page.evaluate(() => { window.SeedanceConvoWaitMs = 50; });
  await expect(page.locator('#convoNote')).toBeHidden();
  expect(await page.evaluate(() => window.SeedanceConvoLog.active())).toBe(false);
  await page.evaluate(() => {
    __chatTest.add({ role: 'user', text: '내 키로 하는 대화', images: [] }, { role: 'assistant', text: '네', images: [] });
    __chatTest.save();
  });
  await page.waitForTimeout(400);
  expect(hits).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('seedanceConvoSessions'))).toBeNull();   // 이 브라우저에도 적지 않는다
});

for (const [name, opts] of [['500', { logCode: 500 }], ['끊김', { logAbort: true }]]) test(`대화 기록: 서버가 기록을 받지 못해도(${name}) 음악 대화는 그대로 이어진다`, async ({ page }) => {
  {
    const errors = collectErrors(page);
    const st = await setup(page, opts);
    await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
    await expect.poll(() => st.logs.length).toBeGreaterThan(0);
    await musicSay(page, '조금 더 밝게', 2);
    await expect(page.locator('#muChatLog')).toContainText('조금 더 밝게 바꿨어요');
    expect(errors).toEqual([]);
  }
});

const BROKEN = [
  ['고장 난 기록', html => html.replace("window.SeedanceConvoLog = Object.freeze({ save, event, claim, key: keyOf, active: on });", "window.SeedanceConvoLog = { save() { throw new Error('boom'); }, event() { throw new Error('boom'); }, claim() { throw new Error('boom'); }, active() { throw new Error('boom'); } };")],
  ['기록 없음', html => html.replace('(function convoLog() {', '(function convoLog() { return;')],
];
for (const [name, transform] of BROKEN) test(`대화 기록: ${name} — 기록 스크립트가 없거나 고장 나도 음악 대화·만들기는 그대로 된다 (탭 격리)`, async ({ page }) => {
  {
    expect(transform(readFileSync(MAKER_FILE, 'utf8'))).not.toBe(readFileSync(MAKER_FILE, 'utf8'));
    const st = await setup(page, {}, transform);
    await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
    await page.click('#muGo');
    await expect.poll(() => st.generate.length).toBe(1);
    await page.click('#aiTabChat');
    await page.evaluate(() => {
      __chatTest.add({ role: 'user', text: '고장 시험', images: [] }, { role: 'assistant', text: '네', images: [] });
      __chatTest.save();
    });
    if (transform === BROKEN[1][1]) await expect(page.locator('#convoNote')).toHaveCount(0);   // 기록 스크립트가 없으면 안내도 없다
  }
});

test('관리자 화면(tools/convo-viewer.html): 관리자 비밀번호로 불러오고, 탭으로 거르고, 더 보기로 이어 받으며, 대화 글을 HTML로 실행하지 않는다', async ({ page }) => {
  const VIEWER = 'http://localhost:5500/tools/convo-viewer.html';
  const ADMIN_TEST = 'viewer-test-admin-pass';   // 시험용 값 (진짜 관리자 비밀번호 아님)
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
  const item = (id, tab, text) => ({ id, session: `sess-${id}`.padEnd(12, '0'), browser: 'b'.repeat(32), tab, ctx: '', startedAt: Date.now() - 60000, updatedAt: Date.now(), turns: 1,
    data: { messages: [{ role: 'user', text }, { role: 'assistant', text: '네' }], final: { prompt: 'p' }, events: [{ type: 'music_make', at: Date.now(), detail: { model: 'V6' } }], choices: {} } });
  const asked = [];
  await blockNetwork(page);
  const viewerFile = MAKER_FILE.replace(/seedance-master-builder\.html$/, 'tools/convo-viewer.html');
  await page.route(VIEWER, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(viewerFile, 'utf8') }));
  await page.route(`${PROXY}/convo/export**`, route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    asked.push({ auth: req.headers()['authorization'], tab: url.searchParams.get('tab'), before: url.searchParams.get('before') });
    if (req.headers()['authorization'] !== `Bearer ${ADMIN_TEST}`) return route.fulfill({ status: 401, headers: cors, contentType: 'application/json', body: JSON.stringify({ error: { message: '관리자 비밀번호가 맞지 않아요.' } }) });
    const body = url.searchParams.get('before') ? { items: [item(3, 'music', '두 번째 쪽')], next: null } : { items: [item(9, 'music', '<img src=x onerror="window.__xss=1">잔잔한 BGM')], next: 9 };
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(VIEWER);
  await page.fill('#url', PROXY);
  await page.fill('#pw', 'wrong-password-xx');
  await page.click('#go');
  await expect(page.locator('#state')).toContainText('관리자 비밀번호가 맞지 않아요');
  await page.fill('#pw', ADMIN_TEST);
  await page.selectOption('#tab', 'music');
  await page.click('#go');
  await expect(page.locator('#list')).toContainText('잔잔한 BGM');
  expect(asked.at(-1)).toEqual({ auth: `Bearer ${ADMIN_TEST}`, tab: 'music', before: null });
  await page.click('#more');
  await expect(page.locator('#list')).toContainText('두 번째 쪽');
  expect(asked.at(-1).before).toBe('9');
  await page.locator('#list').getByText('잔잔한 BGM').click();
  await expect(page.locator('#detail')).toContainText('<img src=x onerror=');   // 글자 그대로 보인다
  await expect(page.locator('#detail img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).not.toContain(ADMIN_TEST);   // 비밀번호는 저장하지 않는다
});

test('대화 기록: 로그아웃하면 기다리던 기록을 보내고, 이 브라우저에 적은 것을 비운다 (다음 사람에게 이어지지 않게)', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => { window.SeedanceConvoWaitMs = 60000; });   // 기다리는 동안 로그아웃
  await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('seedanceConvoSessions'))).toContain('music_make');
  expect(st.logs.length).toBe(0);
  await page.evaluate(() => window.SeedanceGate.logout());
  await expect.poll(() => st.logs.length).toBe(1);                        // 방금까지 쓰던 통행증으로 보냈다
  expect(st.logs[0].auth).toBe(`Bearer ${TOKEN}`);
  expect(st.logs[0].body.events.map(e => e.type)).toEqual(['music_make']);
  expect(await page.evaluate(() => localStorage.getItem('seedanceConvoSessions'))).toBeNull();
});

test('대화 기록: 영상 만들기 기록은 메이커를 채운 쪽을 따라간다 — 메이커를 비우면 마지막으로 쓴 대화로', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    __chatTest.add({ role: 'user', text: '비 오는 골목 드라마', images: [] }, { role: 'assistant', text: '메이커에 넣었어요.', images: [], applied: '드라마 · 15초' });
    __chatTest.save();
  });
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'chat').length).toBe(1);
  await musicSay(page, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  await expect.poll(() => st.logs.filter(l => l.body.tab === 'music').length).toBeGreaterThan(0);
  await page.evaluate(() => SeedanceConvoLog.event('video_make', { prompt: 'p1' }, { applied: true }));
  await expect.poll(() => (lastLog(st, 'chat').body.events || []).map(e => e.detail.prompt)).toEqual(['p1']);
  await page.evaluate(() => { SeedanceConvoLog.claim(null); SeedanceConvoLog.event('video_make', { prompt: 'p2' }, { applied: true }); });   // 메이커를 비운 뒤
  await expect.poll(() => (lastLog(st, 'music').body.events || []).map(e => e.detail.prompt)).toEqual(['p2']);
  await page.evaluate(() => { SeedanceConvoLog.claim({ tab: 'chat' }); SeedanceConvoLog.event('video_make', { prompt: 'p3' }, { applied: true }); });
  await expect.poll(() => (lastLog(st, 'chat').body.events || []).map(e => e.detail.prompt)).toEqual(['p1', 'p3']);
});

test('관리자 화면: 누가 어느 탭에서 무엇을 했는지 표로 보이고, 사람을 누르면 그 사람의 대화만 불러온다', async ({ page }) => {
  const VIEWER = 'http://localhost:5500/tools/convo-viewer.html';
  const ADMIN_TEST = 'viewer-test-admin-pass';   // 시험용 값
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
  const asked = [];
  await blockNetwork(page);
  const viewerFile = MAKER_FILE.replace(/seedance-master-builder\.html$/, 'tools/convo-viewer.html');
  await page.route(VIEWER, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(viewerFile, 'utf8') }));
  const item = (id, userId, userName, text) => ({ id, session: `sess-${id}`.padEnd(12, '0'), browser: 'b'.repeat(32), userId, userName, tab: 'music', ctx: '', startedAt: Date.now() - 60000, updatedAt: Date.now(), turns: 1, data: { messages: [{ role: 'user', text }], final: {}, events: [], choices: {} } });
  await page.route(`${PROXY}/convo/**`, route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    const send = body => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/summary')) return send({ people: [
      { userId: 7, name: '<b>가람</b>', browser: '', convos: 3, turns: 9, last: Date.now(), tabs: [{ tab: 'music', convos: 2, turns: 6, last: Date.now(), made: { music_make: 2 } }, { tab: 'chat', convos: 1, turns: 3, last: Date.now() - 5000, made: {} }] },
      { userId: null, name: '', browser: 'c'.repeat(32), convos: 1, turns: 1, last: Date.now() - 9000, tabs: [{ tab: 'board', convos: 1, turns: 1, last: Date.now() - 9000, made: {} }] } ] });
    asked.push({ user: url.searchParams.get('user'), browser: url.searchParams.get('browser') });
    return send({ items: url.searchParams.get('user') === '7' ? [item(5, 7, '가람', '가람의 대화')] : [item(5, 7, '가람', '가람의 대화'), item(4, null, '', '이름 없는 대화')], next: null });
  });
  await page.goto(VIEWER);
  await page.fill('#url', PROXY);
  await page.fill('#pw', ADMIN_TEST);
  await page.click('#go');
  const table = page.locator('#whoTable tbody');
  await expect(table.locator('tr')).toHaveCount(3);
  await expect(table).toContainText('<b>가람</b>');                      // 이름도 글자 그대로
  await expect(table.locator('b')).toHaveCount(0);
  await expect(table.locator('tr').first()).toContainText('🎵 음악 만들기 2번');
  await expect(table).toContainText('브라우저 cccccc (계정 없음)');
  await expect(page.locator('#list')).toContainText('이름 없는 대화');
  await expect(page.locator('#list .row').first()).toContainText('가람');
  await table.getByRole('button', { name: '<b>가람</b>' }).click();
  await expect(page.locator('#list .row')).toHaveCount(1);
  expect(asked.at(-1)).toEqual({ user: '7', browser: null });
  await page.click('#whoAll');
  await expect(page.locator('#list .row')).toHaveCount(2);
  expect(asked.at(-1)).toEqual({ user: null, browser: null });
});
