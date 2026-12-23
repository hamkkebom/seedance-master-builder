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
  const st = { replies: opts.replies || [BGM_REPLY, BRIGHT_REPLY], chats: 0, logs: [], steps: [], asked: [], logCode: opts.logCode || 200, logAbort: !!opts.logAbort, generate: [] };
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: false }) }));
  await page.route(`${PROXY}/deepseek/**`, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const first = String(body.messages && body.messages[0] && body.messages[0].content);
    st.asked.push(new URL(route.request().url()).searchParams.get('log') || '');
    if (st.failNext) { st.failNext = false; return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"down"}}' }); }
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
    if (path === '/suno/generate' && opts.sunoFail) return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: '스타일이 너무 길어요' }, code: 'bad' }) });
    if (path === '/suno/generate') { st.generate.push(JSON.parse(req.postData() || '{}')); return json({ taskId: `task-${st.generate.length}`, usedToday: 4, dailyLimit: 20 }); }
    if (path === '/suno/task') return json(st.task || { status: 'FIRST_SUCCESS', done: false, failed: false, error: '', tracks: [] });
    if (path === '/suno/list') return json({ items: [] });
    return json({});
  });
  await page.route(`${PROXY}/convo/**`, async route => {
    const req = route.request();
    if (new URL(req.url()).pathname.endsWith('/convo/steps')) {   // 내부 과정은 따로 모은다
      st.steps.push(...JSON.parse(req.postData() || '{}').steps);
      if (st.logAbort) return route.abort();
      return route.fulfill({ status: st.logCode, contentType: 'application/json', body: '{}' });
    }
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
    if (url.pathname === '/generate') { st.generate.push(JSON.parse(req.postData() || '{}')); if (st.hold) await st.hold; return ok({ id: st.generate.length > 1 ? `job-new-${st.generate.length}` : 'job-new', status: 'queued' }); }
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
  await expect.poll(() => lastLog(st, 'music').body.final.brief.style).toContain('bright');   // 답까지 담긴 기록이 올 때까지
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
  ['고장 난 기록', html => html.replace("window.SeedanceConvoLog = Object.freeze({ save, event, claim, place, key: keyOf, active: on, trace, step, net, shown, gemini });", "const boom = () => { throw new Error('boom'); }; window.SeedanceConvoLog = { place: boom, key: boom, trace: boom, step: boom, net: boom, shown: boom, gemini: boom, save() { throw new Error('boom'); }, event() { throw new Error('boom'); }, claim() { throw new Error('boom'); }, active() { throw new Error('boom'); } };")],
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

/* ---------- 내부 과정 (2026-12-23): AI 부르기마다 어느 대화 · 단계인지, 만들기 실패 · 화면 오류도 ---------- */
test('내부 과정: AI 부르기에 그 대화의 기록 번호와 단계가 붙고, 첫 부르기도 같은 대화다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await expect.poll(() => !!lastLog(st, 'music')).toBe(true);
  const { session, browser } = lastLog(st, 'music').body;
  const first = st.asked[0].split('~');
  expect(first.slice(0, 4)).toEqual([session, browser, 'music', 'music.reply']);
  expect(first[4]).toMatch(/^\d{4}-\d\d-\d\dT/);   // 메이커 판
  expect(errors).toEqual([]);
});

test('내부 과정: 곡 만들기가 실패하면 보낸 것과 까닭이 그 대화에 남는다', async ({ page }) => {
  const st = await setup(page, { sunoFail: true });
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.click('#muGo');
  await expect.poll(() => st.steps.some(s => s.kind === 'make')).toBe(true);
  const made = st.steps.find(s => s.kind === 'make');
  expect(made).toMatchObject({ tab: 'music', step: 'music.suno.generate', ok: false, session: lastLog(st, 'music').body.session });
  expect(made.data.request.style).toContain('lo-fi hip hop');
  expect(made.data.error.status).toBe(400);
  expect(JSON.stringify(st.steps)).not.toContain(TOKEN);
});

test('내부 과정: 화면에 뜬 오류도 남고, 기록 서버가 죽어도 메이커는 그대로', async ({ page }) => {
  const st = await setup(page, { logAbort: true });
  await page.evaluate(() => { showToast('영상을 만들지 못했어요: 크레딧 부족', true); showToast('영상을 만들지 못했어요: 크레딧 부족', true); showToast('복사했어요'); });
  const shown = () => new Set(st.steps.filter(s => s.step === 'maker.shown').map(s => s.data.message));   // 못 받으면 다시 보내므로 같은 것이 또 올 수 있다
  await expect.poll(shown).toEqual(new Set(['영상을 만들지 못했어요: 크레딧 부족']));
  await musicSay(page, '잔잔한 배경음악', 1);
});

test('내부 과정: 영상 만들기의 답 · 실패가 남고, 끝난 결과는 그 대화에 한 번만 적는다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.evaluate(() => {
    const log = window.SeedanceConvoLog, post = body => ({ method: 'POST', body: JSON.stringify(body) });
    log.event('video_make', { id: 'job-9' });
    log.net('maker', '/generate', post({ prompt: 'a cat', images: ['data:image/png;base64,' + 'A'.repeat(500)] }), Promise.resolve({ id: 'job-9' }));
    log.net('maker', '/generate', post({}), Promise.reject(Object.assign(new Error('막힘'), { status: 402 })));
    const list = Promise.resolve({ items: [{ id: 'job-9', status: 'failed', error: '안전 규정' }, { id: 'other', status: 'completed' }] });
    log.net('maker', '/list', undefined, list); log.net('maker', '/list', undefined, list);
  });
  await expect.poll(() => st.steps.filter(s => s.step === 'maker.generate').map(s => [s.ok, s.data.answer ? s.data.answer.id : s.data.error.status])).toEqual([[true, 'job-9'], [false, 402]]);
  await expect.poll(() => st.steps.filter(s => s.kind === 'result').length).toBe(1);
  const result = st.steps.find(s => s.kind === 'result');
  expect(result).toMatchObject({ ok: false, session: lastLog(st, 'music').body.session, data: { id: 'job-9', status: 'failed', error: '안전 규정' } });
  expect(JSON.stringify(st.steps)).not.toContain('AAAAAAAA');   // 사진 데이터는 없다
  await page.waitForTimeout(400);
  expect(st.steps.filter(s => s.kind === 'result')).toHaveLength(1);
});

test('내부 과정: 메이커의 모든 AI 부르기에 단계 이름이 있다', () => {
  const html = readFileSync(MAKER_FILE, 'utf8').replace(/\r\n/g, '\n');
  /* 그 부르기의 괄호 안만 본다 — 뒤에 오는 다른 부르기의 step 으로 지나가지 않게 (글 속의 괄호는 센다고 치지 않는다) */
  const inside = from => {
    let depth = 0, quote = '';
    for (let i = html.indexOf('(', from); i < html.length; i++) {
      const c = html[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; }
      else if ('"\'`'.includes(c)) quote = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) return html.slice(from, i + 1);
    }
    return '';
  };
  const calls = [...html.matchAll(/\bcallDeepSeek\((?!apiKey, model, messages, options)/g)].map(m => inside(m.index)).filter(t => !/^callDeepSeek\(\)/.test(t));
  expect(calls.length).toBeGreaterThan(18);
  calls.forEach(text => expect(text, text.slice(0, 160)).toMatch(/\bstep\b/));
  const asks = [...html.matchAll(/await askJson\(/g)].map(m => inside(m.index));
  expect(asks.length).toBeGreaterThan(5);
  asks.forEach(text => expect(text, text.slice(0, 160)).toMatch(/, '(?:dub|sheet|check|audit|write|reply|reply_again)'\)/));
});

test('관리자 화면: 대화를 고르면 내부 과정이 보이고, 기록 안의 글은 HTML 로 실행되지 않는다', async ({ page }) => {
  await blockNetwork(page);
  const at = Date.now(), base = { browser: 'b'.repeat(32), session: 's'.repeat(28), tab: 'chat', version: '2026-12-23T01:00:00Z' };
  await page.route(`${PROXY}/convo/**`, route => {
    const url = new URL(route.request().url());
    const body = url.pathname.endsWith('/steps') ? { next: null, texts: { h1: '긴 지시문 <img src=x onerror="window.hacked=1">' }, items: [
      { ...base, id: 1, at, kind: 'ai', step: 'chat.reply', ms: 2300, ok: true, data: { request: { settings: { model: 'deepseek-x' }, messages: [{ role: 'system', text: { $text: 'h1' } }] }, thinking: '생각 글', answer: '답 글', usage: { total_tokens: 77 } } },
      { ...base, id: 2, at: at + 1, kind: 'make', step: 'maker.generate', ms: 10, ok: false, data: { request: {}, error: { message: '크레딧 부족' } } },
      { ...base, id: 4, at: at + 3, kind: 'ai', step: 'chat.reply', ms: 'x', ok: true, data: { request: { messages: 'not a list', settings: null }, usage: 7, answer: { odd: true } } },   // 모양이 이상한 것 하나 때문에 나머지가 안 보이면 안 된다
      { ...base, id: 3, at: at + 2, kind: 'check', step: 'chat.final_check', ms: null, ok: false, data: { problems: [{ kind: 'format', text: '대사 줄이 빠졌어요' }] } }] }
      : url.pathname.endsWith('/export') ? { items: [{ id: 1, ...base, turns: 1, updatedAt: at, startedAt: at, data: { messages: [{ role: 'user', text: '안녕' }], events: [] } }], next: null } : { people: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  const viewer = 'http://localhost:5500/tools/convo-viewer.html';
  await page.route(viewer, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(new URL('../../tools/convo-viewer.html', import.meta.url), 'utf8') }));
  await page.goto(viewer);
  await page.fill('#pw', 'x'); await page.click('#go');
  await page.locator('.row').click();
  await expect(page.locator('.step')).toHaveCount(4);
  await expect(page.locator('.step').first()).toContainText('AI 답 쓰기');
  await expect(page.locator('.step').first()).toContainText('긴 지시문 <img');
  await expect(page.locator('.step.bad .why')).toHaveText(['크레딧 부족', '대사 줄이 빠졌어요']);
  expect(await page.evaluate(() => window.hacked)).toBeUndefined();
});

/* ---------- 내부 과정: 자리 · 결과 · 값 · 막힌 까닭 (2026-12-24) ---------- */
const results = st => st.steps.filter(s => s.kind === 'result');

test('내부 과정: 다 만들어진 곡은 한 번만 남는다 — 길이는 있고 주소와 가사는 없다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  st.task = { status: 'SUCCESS', done: true, failed: false, error: '', tracks: [{ id: 'a1', title: '노을 산책', duration: 61.4, audioUrl: 'https://files.example/a1.mp3', streamUrl: 'https://files.example/a1', imageUrl: '', lyrics: '가사 한 줄' }] };
  await expect.poll(() => results(st).length).toBe(1);
  expect(results(st)[0]).toMatchObject({ tab: 'music', step: 'music.result', ok: true, session: lastLog(st, 'music').body.session, data: { job: 'task-1', state: 'SUCCESS', tracks: [{ title: '노을 산책', duration: 61.4 }] } });
  expect(JSON.stringify(st.steps)).not.toContain('files.example');
  expect(JSON.stringify(results(st))).not.toContain('가사 한 줄');
  expect(st.steps.find(s => s.step === 'music.suno.generate').data.job).toBe('task-1');   // 부탁과 결과를 짝지을 수 있다
  await page.evaluate(() => SeedanceConvoLog.net('music', '/suno/task?id=task-1', { method: 'GET' }, Promise.resolve({ status: 'SUCCESS', done: true, tracks: [] })));   // 목록에서 또 눌러도
  await page.waitForTimeout(400);
  expect(results(st)).toHaveLength(1);
});

test('내부 과정: 답이 늦게 와도 누른 때의 대화에 적고, 새로 연 창에서 끝난 것이 보여도 그 대화로 간다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await expect.poll(() => !!lastLog(st, 'music')).toBe(true);
  const first = lastLog(st, 'music').body.session;
  await page.evaluate(() => SeedanceConvoLog.net('maker', '/generate', { method: 'POST', body: JSON.stringify({ prompt: 'a cat' }) }, new Promise(resolve => { window.answerLate = resolve; })));
  await page.click('#muResetBtn');
  await musicSay(page, '이번엔 신나는 노래', 1);
  await expect.poll(() => lastLog(st, 'music').body.session).not.toBe(first);
  await page.evaluate(() => window.answerLate({ id: 'job-7', status: 'queued' }));
  await expect.poll(() => (st.steps.find(s => s.step === 'maker.generate') || {}).session).toBe(first);
  await page.reload();
  await page.waitForFunction(() => window.SeedanceConvoLog && SeedanceConvoLog.active());
  await page.evaluate(() => SeedanceConvoLog.net('maker', '/list', undefined, Promise.resolve({ items: [{ id: 'job-7', status: 'completed', video_url: 'https://files.example/v.mp4', params: { duration: 5, resolution: '720p' } }] })));
  await expect.poll(() => results(st).map(s => [s.session, s.data.params])).toEqual([[first, { duration: 5, resolution: '720p' }]]);
  expect(JSON.stringify(st.steps)).not.toContain('files.example');
  /* 초안 확정 · 목소리 바꾸기는 원래 영상을 부탁한 대화의 일이다 */
  await page.evaluate(() => {
    const post = body => ({ method: 'POST', body: JSON.stringify(body) });
    SeedanceConvoLog.net('maker', '/generate', post({ draft_job_id: 'job-7' }), Promise.resolve({ id: 'job-8' }));
    SeedanceConvoLog.net('maker', '/voice/generate', post({ source: 'job-7' }), Promise.resolve({ id: 'job-9' }), { applied: true });
  });
  await expect.poll(() => st.steps.filter(s => s.kind === 'make' && ['job-8', 'job-9'].includes(s.data.job)).map(s => s.session)).toEqual([first, first]);
  const planned = await page.evaluate(() => { window.SeedanceVoice.source = () => 'job-7'; return new URLSearchParams(SeedanceConvoLog.trace('voice.plan')).get('log').split('~'); });
  expect([planned[0], planned[2], planned[3]]).toEqual([first, 'music', 'voice.plan']);
});

test('내부 과정: 편을 차례로 보내는 사이 새 대화를 열어도 뒤 편까지 누른 때의 대화에 적는다', async ({ page }) => {
  await blockNetwork(page);
  const st = await fakeRelay(page);
  const srv = await fakeVideoServer(page);
  await openWithPassword(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.evaluate(() => {
    __chatTest.add({ role: 'user', text: '비 오는 골목 드라마', images: [] }, { role: 'assistant', text: '두 편으로 썼어요.', images: [] });
    __chatTest.save();
    window.SeedanceVideoPlan = () => ({ total: 20, song: null, parts: [1, 2].map(n => ({ n, start: (n - 1) * 10, seconds: 10, ratio: '9:16', songFrom: null, prompt: `${n}편 글` })) });
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
  });
  await expect.poll(() => !!lastLog(st, 'chat')).toBe(true);
  const first = lastLog(st, 'chat').body.session;
  let open;
  srv.hold = new Promise(resolve => { open = resolve; });
  await page.click('#aiTabChat');
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await page.click('#hfGo');
  await expect.poll(() => srv.generate.length).toBe(1);
  await page.evaluate(() => {
    __chatTest.reset();
    __chatTest.add({ role: 'user', text: '이번엔 바닷가 광고', images: [] }, { role: 'assistant', text: '바닷가로 갈게요.', images: [] });
    __chatTest.save();
  });
  await expect.poll(() => lastLog(st, 'chat').body.session).not.toBe(first);
  open();
  await expect.poll(() => st.steps.filter(s => s.step === 'maker.generate').map(s => [s.session, s.data.request.prompt, s.data.cost])).toEqual([[first, '1편 글', 45], [first, '2편 글', 45]]);   // 창이 물은 값도 붙는다
  await expect.poll(() => ([...st.logs].reverse().find(l => l.body.session === first).body.events || []).map(e => e.detail.part)).toEqual([1, 2]);
});

test('내부 과정: 값을 여러 번 물었어도 보낸 것과 조건이 같은 예상 크레딧을 적는다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(async () => {
    const log = SeedanceConvoLog, post = body => ({ method: 'POST', body: JSON.stringify(body) });
    const ask = (query, credits) => log.net('maker', `/cost?${query}`, undefined, Promise.resolve({ credits }));
    ask('model=happy_wan&duration=15&resolution=720p&images=1', 44);
    ask('model=happy_wan&duration=15&resolution=720p&images=0', 40);
    ask('model=happy_wan&duration=30&resolution=720p&images=1', 88);
    ask('model=happy_wan&duration=15&resolution=1080p&images=1', 77);
    ask('model=magi_2&duration=15&resolution=720p&images=1', 30);
    await new Promise(resolve => setTimeout(resolve, 20));
    log.net('maker', '/generate', post({ model: 'happy_wan', duration: 15, resolution: '720p', prompt: 'x', images: ['data:image/png;base64,AAAA'] }), Promise.resolve({ id: 'job-1' }));
    log.net('maker', '/generate', post({ model: 'muse', duration: 15, prompt: 'x' }), Promise.resolve({ id: 'job-2' }));   // 값을 묻지 않은 모델
    log.net('maker', '/generate', post({ model: 'happy_wan', duration: 15, resolution: '480p', prompt: 'x', images: ['data:image/png;base64,AAAA'] }), Promise.resolve({ id: 'job-4' }));   // 묻지 않은 화질
    log.net('maker', '/generate', post({ model: 'happy_wan', duration: 15, resolution: '720p', prompt: 'x', images: ['data:image/png;base64,AAAA', 'data:image/png;base64,AAAA'] }), Promise.resolve({ id: 'job-5' }));   // 묻지 않은 사진 수
    log.net('board', '/generate', post({ model: 'happy_wan', duration: 15, prompt: 'x' }), Promise.resolve({ id: 'job-3' }));   // 다른 탭이 물은 값은 쓰지 않는다
  });
  await expect.poll(() => st.steps.filter(s => s.kind === 'make').map(s => [s.data.job, s.data.cost])).toEqual([['job-1', 44], ['job-2', undefined], ['job-4', undefined], ['job-5', undefined], ['job-3', undefined]]);
});

test('내부 과정: 값 묻기 · 목록 읽기가 안 되면 까닭을 한 번만 적고, 계정 일은 적지 않는다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    const watch = (path, init, message, status) => { const answer = Promise.reject(Object.assign(new Error(message), { status })); answer.catch(() => {}); SeedanceConvoLog.net('maker', path, init, answer); };
    for (let i = 0; i < 3; i++) watch('/list', undefined, '시험: 목록이 막힘', 502);
    watch('/cost?model=x', undefined, '시험: 값이 막힘', 400);
    for (const path of ['/accounts/add', '/relogin', '/pair']) watch(path, { method: 'POST', body: JSON.stringify({ note: '시험: 계정 일' }) }, '시험: 계정이 막힘', 403);
    watch('/generate', { method: 'POST', body: new Blob(['x']) }, '시험: 올리기가 막힘', 413);   // 파일은 크기만
  });
  const mine = () => st.steps.filter(s => JSON.stringify(s.data).includes('시험:'));
  await expect.poll(() => mine().map(s => [s.kind, s.step, s.ok, (s.data.error || s.data).status])).toEqual([['error', 'maker.list', false, 502], ['error', 'maker.cost', false, 400], ['make', 'maker.generate', false, 413]]);
  expect(mine()[2].data.request).toEqual({ file: true, size: 1 });
  expect(JSON.stringify(st.steps)).not.toContain('계정');
});

test('내부 과정: 만들기 창이 막은 까닭과, 화면에 안 뜨고 넘어간 문제도 한 번씩 남는다', async ({ page }) => {
  const st = await setup(page);
  const said = [];
  page.on('console', message => said.push(message.text()));
  await page.evaluate(() => {
    document.getElementById('hfWarn').textContent = '창이 닫혀 있을 때의 글';
  });
  await page.evaluate(() => {
    document.getElementById('hfConfirm').hidden = false;
    document.getElementById('hfWarn').textContent = '빈칸이 남아 있어요';
    for (let i = 0; i < 2; i++) console.warn('[카메라 구도] 추천받지 못했어요:', { why: 'empty', token: 'abc' });
    console.error('[탭] 그리기 오류', new TypeError('x is not a function'));
    console.log('그냥 안내');
  });
  const texts = step => st.steps.filter(s => s.step === step).map(s => s.data.message);
  await expect.poll(() => texts('maker.quiet').length).toBeGreaterThan(1);
  expect(texts('maker.shown')).toEqual(['빈칸이 남아 있어요']);
  expect(texts('maker.quiet').filter(t => t.startsWith('[카메라 구도]'))).toEqual(['[카메라 구도] 추천받지 못했어요: {"why":"empty","token":"[뺌]"}']);
  expect(texts('maker.quiet').some(t => t.startsWith('[탭] 그리기 오류 TypeError: x is not a function'))).toBe(true);
  expect(JSON.stringify(st.steps)).not.toContain('그냥 안내');
  expect(said.filter(t => t.includes('추천받지 못했어요'))).toHaveLength(2);   // 콘솔에는 그대로 나온다
});

test('내부 과정: 글 속의 "data:… 는 그대로 두고 진짜 파일만 뺀다 · 깊은 편집 문서도 남는다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    const post = body => ({ method: 'POST', body: JSON.stringify(body) });
    SeedanceConvoLog.net('maker', '/generate', post({ prompt: '화면에 "data:image/png;base64,QUJD" 라고 적힌 종이', images: ['data:image/png;base64,' + 'Q'.repeat(4000)], refVideos: [{ data: 'data:video/mp4;base64,' + 'Z'.repeat(4000), seconds: 5 }] }), Promise.resolve({ id: 'job-1' }));
    SeedanceConvoLog.net('edit', '/edit/begin', post({ title: '편집', tracks: [{ kind: 'video', clips: Array.from({ length: 130 }, (_, i) => ({ id: `c${i}`, style: { font: { name: 'KoPub' } } })) }] }), Promise.resolve({ id: 'edit-1' }));
  });
  await expect.poll(() => st.steps.filter(s => s.kind === 'make').length).toBe(2);
  const [video, edit] = st.steps.filter(s => s.kind === 'make').map(s => s.data.request);
  expect(video.prompt).toContain('라고 적힌 종이');
  expect(video.images).toEqual(['[파일 3017바이트 뺌]']);
  expect(video.refVideos).toEqual([{ data: '[파일 3017바이트 뺌]', seconds: 5 }]);
  expect(edit.tracks[0].clips[0].style.font.name).toBe('KoPub');
  expect(edit.tracks[0].clips).toHaveLength(101);
  expect(edit.tracks[0].clips[100]).toBe('…(30개 줄임)');
  expect(st.steps.find(s => s.step === 'edit.edit.begin')).toMatchObject({ tab: 'edit', session: '' });   // 편집 탭에는 대화가 없다
});

test('내부 과정: Gemini 가 쓴 토큰과, 수노에서 가사 시간을 못 받은 까닭이 남는다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    const body = JSON.stringify({ contents: [{ parts: [{ text: '이 영상을 읽어 줘' }, { inlineData: { mimeType: 'video/mp4', data: 'QUJD' } }] }] });
    const reply = JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '밤 골목이에요' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } });
    SeedanceConvoLog.gemini('maker', '참고 영상 읽기', 'https://x.test/models/y:generateContent', { body }, reply, 200, Date.now());
  });
  await expect.poll(() => (st.steps.find(s => s.step === 'maker.gemini') || { data: {} }).data).toMatchObject({ request: [{ text: '이 영상을 읽어 줘' }, { file: 'video/mp4' }], answer: '밤 골목이에요', usage: { in: 10, out: 5, total: 15 } });
  await page.route(`${PROXY}/suno/lyrics-time**`, route => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.click('#aiTabMusic');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail: { id: 'task-1:audio-1', title: '노을 산책', url: 'https://files.example/a1.mp3', seconds: 60, lyrics: '[Verse]\n노을 진 거리', style: 'ballad' } })));
  await expect.poll(() => st.steps.find(s => s.step === 'chat.lyric_times')).toMatchObject({ kind: 'check', tab: 'mv', ok: false, data: { status: 404, lines: null } });
});

test('내부 과정: 노래 영상 기획에서 일어난 일은 음악 대화가 아니라 그 곡의 기획 대화에 적는다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail: { id: 'task-1:audio-1', title: '노을 산책', url: 'https://files.example/a1.mp3', seconds: 60, lyrics: '[Verse]\n노을 진 거리', style: 'ballad' } })));
  await expect.poll(() => !!lastLog(st, 'mv')).toBe(true);
  const { session } = lastLog(st, 'mv').body;
  expect(st.asked.map(log => log.split('~')).filter(log => log[3] === 'chat.reply').map(log => [log[0], log[2]])).toEqual([[session, 'mv']]);
  await page.evaluate(() => showToast('시험: 기획하다 난 오류', true));
  await expect.poll(() => (st.steps.find(s => s.data.message === '시험: 기획하다 난 오류') || {}).session).toBe(session);
});

/* ---------- 내부 과정: 다른 대화에 붙지 않는다 · 잃지 않는다 (2026-12-24 검토) ---------- */
const GEMINI = `${PROXY}/gemini/**`;   // 비밀번호로 로그인하면 Gemini 도 중계 서버를 거친다
const clip = name => ({ name, mimeType: 'video/mp4', buffer: Buffer.from('not a real video') });
async function fakeGemini(page, value) {
  await page.route(GEMINI, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] } }] }) }));
  await page.evaluate(() => { document.getElementById('upGeminiKey').value = 'AIzaFAKEfakeFAKEfakeFAKEfake0000'; });
}
const SEEN = { summary: '골목 영상', look: '9:16', subjects: '한 사람', cuts: [{ t: '0:00~0:05', scene: '걷는다', camera: '고정' }] };
const talkInChat = (page, said) => page.evaluate(text => { __chatTest.add({ role: 'user', text, images: [] }, { role: 'assistant', text: '네', images: [] }); __chatTest.save(); }, said);

test('내부 과정: 영상 A 를 잇달아 넣으면 분석은 저마다 자기 대화에 적는다', async ({ page }) => {
  const st = await setup(page);
  await fakeGemini(page, { seconds: 10, format: 'dialog', summary: '면접 대기실', cuts: [{ start: 0, end: 10, scene: '대기실', camera: '고정', speech: '네!', speaker: '지원', sound: '' }] });
  await page.click('#aiTabUpgrade');
  const seen = () => st.steps.filter(s => s.step === 'upgrade.gemini').map(s => s.session);
  await page.setInputFiles('#upFile', clip('a.mp4'));
  await expect.poll(() => seen().length).toBe(1);
  await expect.poll(() => (lastLog(st, 'upgrade') || { body: {} }).body.session || seen()[0]).toBe(seen()[0]);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#upResetBtn');
  await page.setInputFiles('#upFile', clip('b.mp4'));
  await expect.poll(() => seen().length).toBe(2);
  expect(seen()[0]).toBeTruthy();
  expect(seen()[1]).toBeTruthy();
  expect(seen()[1]).not.toBe(seen()[0]);
});

test('내부 과정: 새 대화에서 첫 말 전에 붙인 파일은 앞 대화가 아니라 그 대화에 적는다 (글로 시작 · 음악)', async ({ page }) => {
  const st = await setup(page);
  await fakeGemini(page, SEEN);
  const read = () => st.steps.filter(s => s.step === 'maker.gemini').map(s => s.session);
  await page.click('#aiTabChat');
  await talkInChat(page, '앞 대화');
  await expect.poll(() => !!lastLog(st, 'chat')).toBe(true);
  const old = lastLog(st, 'chat').body.session;
  await page.evaluate(() => __chatTest.reset());
  await page.setInputFiles('#aiChatFile', clip('c.mp4'));
  await expect.poll(() => read().length).toBe(1);
  expect(read()[0]).not.toBe(old);
  await page.waitForFunction(() => !AITabs.isBusy());
  await talkInChat(page, '이 영상으로');
  await expect.poll(() => lastLog(st, 'chat').body.session).toBe(read()[0]);
  /* 음악 탭도 같다 */
  await musicSay(page, '잔잔한 배경음악', 1);
  await expect.poll(() => !!lastLog(st, 'music')).toBe(true);
  const oldMusic = lastLog(st, 'music').body.session;
  await page.click('#muResetBtn');
  await page.setInputFiles('#muFile', clip('d.mp4'));
  await expect.poll(() => read().length).toBe(2);
  expect(read()[1]).not.toBe(oldMusic);
  await page.waitForFunction(() => !AITabs.isBusy());
  await musicSay(page, '이 느낌으로', 1);
  await expect.poll(() => lastLog(st, 'music').body.session).toBe(read()[1]);
});

test('내부 과정: 새 대화만 열었을 때 만들기를 누르면 메이커를 채운 앞 대화에 적는다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    __chatTest.add({ role: 'user', text: '비 오는 골목', images: [] }, { role: 'assistant', text: '넣었어요', images: [], applied: '드라마 · 15초' });
    __chatTest.save();
  });
  await expect.poll(() => !!lastLog(st, 'chat')).toBe(true);
  const filled = lastLog(st, 'chat').body.session;
  await musicSay(page, '잔잔한 배경음악', 1);
  const places = await page.evaluate(() => {
    const log = SeedanceConvoLog, start = 'fresh-' + 'x'.repeat(8);
    log.save('chat', { messages: [], start });   // 새 대화를 열었다 — 아직 말이 없다
    const empty = log.place({ applied: true }).key;
    log.save('chat', { start, messages: [{ role: 'user', text: '새 말' }, { role: 'assistant', text: '네' }] });
    log.net('maker', '/generate', { method: 'POST', body: JSON.stringify({ prompt: 'p' }) }, Promise.resolve({ id: 'job-1' }), log.place({ applied: true }));
    return [empty, log.place({ applied: true }).key, log.key({ tab: 'chat' })];
  });
  expect(places[1]).toBe(places[0]);
  expect(places[2]).not.toBe(places[0]);
  await expect.poll(() => (st.steps.find(s => s.step === 'maker.generate') || {}).session).toBe(filled);
});

test('내부 과정: AI 작업의 오류는 탭을 옮겨도 그 일을 시작한 대화에 적는다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.click('#aiTabChat');
  await talkInChat(page, '비 오는 골목');
  await expect.poll(() => !!lastLog(st, 'chat')).toBe(true);
  await page.evaluate(() => { runAIJob(() => new Promise((resolve, reject) => { window.failLate = () => reject(new Error('시험: 늦은 오류')); }), []); });
  await page.click('#aiTabMusic');
  await page.evaluate(() => window.failLate());
  const late = () => st.steps.find(s => s.step === 'maker.shown' && s.data.message.includes('시험: 늦은 오류'));
  await expect.poll(() => (late() || {}).session).toBe(lastLog(st, 'chat').body.session);
});

test('내부 과정: 누가 부탁했는지 모르는 옛 영상의 확정 · 목소리 바꾸기는 아무 대화에도 붙이지 않는다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await expect.poll(() => !!lastLog(st, 'music')).toBe(true);
  await page.evaluate(() => {
    const log = SeedanceConvoLog, post = body => ({ method: 'POST', body: JSON.stringify(body) });
    log.net('maker', '/generate', post({ draft_job_id: 'old-1' }), Promise.resolve({ id: 'job-1' }), log.place({ job: 'old-1' }));
    log.net('maker', '/voice/generate', post({ source: 'old-2' }), Promise.resolve({ id: 'job-2' }));
  });
  await expect.poll(() => st.steps.filter(s => s.kind === 'make').map(s => [s.tab, s.session])).toEqual([['maker', ''], ['maker', '']]);
});

test('내부 과정: 결과를 서버가 못 받았으면 다음에 열 때 다시 적고, 받은 뒤에는 다시 보내지 않는다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  const list = () => page.evaluate(() => SeedanceConvoLog.net('maker', '/list', undefined, Promise.resolve({ items: [{ id: 'job-1', status: 'completed' }] })));
  const again = async () => { await page.reload(); await page.waitForFunction(() => window.SeedanceConvoLog && SeedanceConvoLog.active()); st.steps.length = 0; await list(); };
  await page.evaluate(() => SeedanceConvoLog.net('maker', '/generate', { method: 'POST', body: '{}' }, Promise.resolve({ id: 'job-1' })));
  await expect.poll(() => st.steps.some(s => s.kind === 'make')).toBe(true);
  st.logCode = 500;
  await list();
  await expect.poll(() => results(st).length).toBe(3);   // 세 번 해 보고 그만둔다
  st.logCode = 200;
  await again();
  await expect.poll(() => results(st).length).toBe(1);
  await page.waitForTimeout(200);
  await again();
  await page.waitForTimeout(400);
  expect(results(st)).toHaveLength(0);
});

test('내부 과정: 창을 닫을 때 앞의 것이 커도 들어가는 것은 보낸다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    SeedanceConvoLog.step('check', 'maker.big', { text: '가'.repeat(60000) });
    SeedanceConvoLog.step('check', 'maker.small', { text: '작은 것' });
    window.dispatchEvent(new Event('pagehide'));
  });
  await expect.poll(() => st.steps.map(s => s.step)).toContain('maker.small');
});

test('내부 과정: 화면 오류가 쏟아져도 같은 것은 한 번만 적고 만들기 기록을 밀어내지 않는다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    const words = Array.from({ length: 400 }, (_, i) => String.fromCharCode(0xAC00 + i));
    SeedanceConvoLog.net('maker', '/generate', { method: 'POST', body: '{}' }, Promise.resolve({ id: 'job-1' }));
    return new Promise(resolve => setTimeout(() => {
      for (let i = 0; i < 50; i++) window.dispatchEvent(new ErrorEvent('error', { message: `시험 오류 ${i}`, error: new Error(`시험 오류 ${i}`) }));   // 번호만 다른 같은 오류
      words.forEach(word => window.dispatchEvent(new ErrorEvent('error', { message: word, error: new Error(`갈래 ${word}`) })));
      resolve();
    }, 0));
  });
  await expect.poll(() => st.steps.some(s => s.step === 'maker.generate')).toBe(true);
  const same = () => st.steps.filter(s => s.step === 'maker.script' && s.data.message.startsWith('시험 오류'));
  await page.waitForTimeout(900);
  expect(same().length).toBeLessThanOrEqual(1);
  expect(st.steps.some(s => s.step === 'maker.script')).toBe(true);
});

test('내부 과정: 로그아웃하기 전에 부탁한 일의 늦은 답은 다음 사람의 기록에 적지 않는다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.evaluate(() => {
    window.early = SeedanceConvoLog.place({ open: true });
    SeedanceConvoLog.net('maker', '/generate', { method: 'POST', body: JSON.stringify({ prompt: '앞사람 글' }) }, new Promise(resolve => { window.answerLate = resolve; }));
    window.SeedanceGate.logout();
  });
  await expect(page.locator('#keyGate')).toBeVisible();
  await page.waitForTimeout(300);
  st.steps.length = 0;
  if (await page.locator('#gateTeam').isVisible()) await page.click('#gateTeam');
  await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.evaluate(() => {
    window.answerLate({ id: 'job-1' });
    SeedanceConvoLog.step('check', 'chat.final_check', { text: '앞사람 점검' }, { place: window.early });
    SeedanceConvoLog.shown('앞사람 오류', window.early);
    SeedanceConvoLog.step('check', 'chat.final_check', { text: '다음 사람 점검' });
  });
  await expect.poll(() => JSON.stringify(st.steps)).toContain('다음 사람 점검');
  expect(JSON.stringify(st.steps)).not.toContain('앞사람');
});

test('내부 과정: 콘티 탭에 붙인 음악도 읽히고, 첫 말 전이라도 그 작업의 대화에 적는다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await setup(page);
  await fakeGemini(page, { type: 'song', summary: '잔잔한 발라드', music: 'ballad', voice: '여성', structure: '0:00 전주', lyrics: '' });
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.click('#aiTabBoard');
  await page.setInputFiles('#sbChatFile', { name: 'a.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not a real mp3') });
  await expect.poll(() => page.evaluate(() => window.SeedanceBoardAttach.count())).toBe(1);
  const read = () => st.steps.find(s => s.step === 'maker.gemini') || {};
  await expect.poll(() => read().tab).toBe('board');
  await page.fill('#sbChatInput', '이 노래로');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => (lastLog(st, 'board') || { body: {} }).body.session).toBe(read().session);
  expect(errors).toEqual([]);
});

test('내부 과정: 파일을 읽거나 AI 작업이 도는 사이 탭을 옮겨도 뒤의 일까지 시작한 대화에 적는다', async ({ page }) => {
  const st = await setup(page);
  await musicSay(page, '잔잔한 배경음악', 1);
  await page.click('#aiTabChat');
  await talkInChat(page, '비 오는 골목');
  await expect.poll(() => !!lastLog(st, 'chat')).toBe(true);
  const mine = lastLog(st, 'chat').body.session;
  await fakeGemini(page, SEEN);
  let open, asked = 0;
  const gate = new Promise(resolve => { open = resolve; });
  await page.route(GEMINI, async route => { asked++; await gate; return route.fallback(); });
  await page.setInputFiles('#aiChatFile', [clip('a.mp4'), clip('b.mp4')]);
  await expect.poll(() => asked).toBe(1);
  await page.click('#aiTabMusic');
  open();
  await expect.poll(() => st.steps.filter(s => s.step === 'maker.gemini').map(s => s.session)).toEqual([mine, mine]);
  await page.waitForFunction(() => !AITabs.isBusy());
  /* 한 작업 안의 여러 AI 부르기 */
  await page.click('#aiTabChat');
  const logs = await page.evaluate(async () => {
    const out = [];
    await runAIJob(async () => { out.push(aiTrace('maker.compose')); AITabs.select('music'); out.push(aiTrace('maker.writer')); }, []);
    out.push(aiTrace('maker.compose'));
    return out.map(text => new URLSearchParams(text).get('log').split('~')[0]);
  });
  expect(logs).toEqual([mine, mine, lastLog(st, 'music').body.session]);
});
