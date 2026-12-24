import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, MAKER_FILE } from './helpers.js';

/* 왼쪽 「내 작업 기록」 (2026-12-24): 저절로 담고, 누르면 이어 하고, 다른 기기에서도 이어진다. 내 이름으로 로그인한 사람만 · 자기 것만.
   서버의 규칙은 supabase/test/works.test.mjs — 여기서는 화면이 그 답을 제대로 쓰는지 본다 (가짜 서버) */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const HTML = readFileSync(MAKER_FILE, 'utf8');
const PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const token = id => `mk2.${id}.1.9999999999999.${'d'.repeat(64)}`;

/* 작업 서버 흉내 — 여러 기기(페이지)가 함께 쓴다 */
function makeServer() {
  const s = { works: new Map(), photos: new Map(), calls: [], down: false, status: 0, hold: null, broken: null, clock: Date.now() };
  s.mine = id => Array.from(s.works.values()).filter(w => w.who === id && !w.removed);
  s.answer = (path, url, auth, text) => {
    const who = (/^Bearer mk2\.(\w+)\./.exec(auth) || [])[1];
    s.calls.push({ path, who, auth });
    if (s.status) return [s.status, { error: { message: '시험' }, code: s.status === 503 ? 'not_ready' : '' }];
    if (!who) return [403, { error: { message: '내 이름으로 로그인해 주세요' }, code: 'own_login' }];
    const id = key => `${who}|${key}`, body = path === 'photo' ? null : JSON.parse(text || '{}');
    if (path === 'list') return [200, { items: s.mine(who).sort((a, b) => b.at - a.at).map(({ key, tab, title, rev, at }) => ({ key, tab, title, rev, at })), next: null }];
    if (path === 'item') { const w = s.works.get(id(url.searchParams.get('key'))); return w && !w.removed ? [200, { key: w.key, tab: w.tab, title: w.title, rev: w.rev, at: w.at, body: w.body }] : [404, { error: { message: '없는 작업이에요' } }]; }
    if (path === 'save') {
      const old = s.works.get(id(body.key));
      if (old && (old.removed || (old.rev !== body.base && old.body !== body.body))) return [409, { error: { message: '다른 곳에서 고쳤어요' }, code: 'changed', rev: old.rev, removed: !!old.removed }];
      const rev = (old ? old.rev : 0) + 1;
      s.works.set(id(body.key), { who, key: body.key, tab: body.tab, title: body.title, body: body.body, rev, at: ++s.clock });
      return [200, { ok: true, rev, missing: body.photos.filter(h => !s.photos.has(id(h))) }];
    }
    if (path === 'remove') { const w = s.works.get(id(body.key)); if (w) { w.removed = true; w.rev += 1; } return [200, { ok: true, rev: w ? w.rev : 0 }]; }
    if (path === 'photo') {
      const h = url.searchParams.get('hash');
      if (text === null) return s.photos.has(id(h)) ? [200, s.photos.get(id(h))] : [404, { error: { message: '없는 사진' } }];
      s.photos.set(id(h), text); return [200, { ok: true }];
    }
    return [404, {}];
  };
  return s;
}
async function device(browserOrPage, server, { who = '2', init = null, html = x => x } = {}) {
  const page = browserOrPage.newContext ? await (await browserOrPage.newContext({ locale: 'ko-KR' })).newPage() : browserOrPage;
  await blockNetwork(page);
  await page.route(`${PROXY}/**`, async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.split('/seedance-maker/')[1] || '';
    if (!path.startsWith('works/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    if (server.hold && server.hold.path === path.slice(6)) { const h = server.hold; server.hold = null; h.seen(); await h.go; }   // 느린 서버
    if (server.down) return route.abort();
    if (server.broken && server.broken(path.slice(6), req.postData() || '')) return route.fulfill({ status: 502, contentType: 'application/json', body: '{}' });
    const [status, body] = server.answer(path.slice(6), url, req.headers().authorization || '', req.method() === 'POST' ? req.postData() : null);
    return route.fulfill({ status, contentType: typeof body === 'string' ? 'text/plain' : 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body) });
  });
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; window.SeedanceTestWorksMs = 60; window.SeedanceTestPollMs = 5000; });
  if (init) await page.addInitScript(init);
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html(HTML) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await signIn(page, who);
  return page;
}
/* 로그인 화면이 하는 일을 직접 한다 (로그인 자체는 users.spec.js) */
const signIn = (page, who) => page.evaluate(({ who, pass, proxy }) => {
  document.getElementById('keyGate').hidden = true; document.body.classList.remove('gate-open');
  document.querySelectorAll('header, .layout, .pane-tabs, .toast').forEach(el => { el.inert = false; });
  if (window.SeedancePass) { window.__pass = pass; try { window.SeedancePass.token = () => window.__pass; } catch (e) { /* 얼려 둔 표 */ } if (window.SeedancePass.token() !== pass) window.SeedancePass = Object.assign({}, window.SeedancePass, { token: () => window.__pass, accountKey: () => (/^mk2\.(\d+)\./.exec(window.__pass) || ['', ''])[1] }); }
  window.SeedanceRoute = { proxy, via: 'server', user: who ? { id: who, login: `u${who}`, name: `사람${who}`, role: 'trainee' } : null };
  window.dispatchEvent(new CustomEvent('seedance:login', { detail: { via: 'server', gemini: true } }));
}, { who, pass: who ? token(who) : `mk1.1.${'a'.repeat(64)}`, proxy: PROXY });
const signOut = page => page.evaluate(() => { window.dispatchEvent(new CustomEvent('seedance:logout')); window.SeedanceRoute = { proxy: '', via: 'server', user: null }; });
const idle = page => page.evaluate(() => window.__works.idle());
/* 글로 시작에서 한마디 한 상태 (AI 는 부르지 않는다) */
const talk = (page, text, extra = {}) => page.evaluate(({ text, extra }) => {
  __chatTest.add({ role: 'user', text, ...extra }, { role: 'assistant', text: `네, ${text}` });
  __chatTest.render(); __chatTest.save();
}, { text, extra });
/* 서버가 이 물음에 늦게 답하게 한다 → { asked: 물음이 온 때, release() } */
function slow(server, path) {
  let release, seen;
  const go = new Promise(r => { release = r; }), asked = new Promise(r => { seen = r; });
  server.hold = { path, go, seen };
  return { asked, release };
}
const titles = page => page.locator('#wkList .wk-open b').allTextContents();
const item = (page, title) => page.locator('#wkList .wk-item', { hasText: title });

test('글로 시작한 말이 저절로 쌓이고, 새 작업을 한 뒤 눌러서 이어 한다 — 사진도 그대로', async ({ page }) => {
  const errors = collectErrors(page), server = makeServer();
  await device(page, server);
  await expect(page.locator('#wkList')).toContainText('아직 작업이 없어요');
  await talk(page, '바닷가 카페 이야기', { images: [PIC] });
  await expect(item(page, '바닷가 카페 이야기')).toBeVisible();
  await idle(page);
  expect(server.mine('2')).toHaveLength(1);
  expect(server.mine('2')[0].body).not.toContain('data:image');   // 사진은 번호로 바꿔 따로 올린다
  expect(server.photos.size).toBe(1);
  await page.click('#wkNew');
  await expect(page.locator('#aiChatLog')).not.toContainText('바닷가 카페');
  await talk(page, '비 오는 정류장');
  await expect(page.locator('#wkList .wk-item')).toHaveCount(2);
  await expect(item(page, '비 오는 정류장')).toHaveAttribute('data-on', '1');
  await item(page, '바닷가 카페').locator('.wk-open').click();
  await expect(page.locator('#aiChatLog')).toContainText('바닷가 카페 이야기');
  await expect(page.locator('#aiChatLog')).not.toContainText('비 오는 정류장');
  expect(await page.evaluate(() => __chatTest.all().find(m => m.role === 'user').images)).toEqual([PIC]);
  await idle(page);
  expect(server.mine('2')).toHaveLength(2);   // 열기만 해서는 새로 생기지 않는다
  expect(server.mine('2').map(w => w.rev)).toEqual([1, 1]);
  await talk(page, '갈매기도 나오게');
  await idle(page);
  expect(server.mine('2').find(w => w.title === '바닷가 카페 이야기').rev).toBe(2);
  expect(errors).toEqual([]);
});

test('다른 컴퓨터에서 이어 하고, 두 곳에서 따로 고치면 둘 다 남는다', async ({ browser }) => {
  const server = makeServer(), a = await device(browser, server), b = await device(browser, server);
  await talk(a, '등대 이야기', { images: [PIC] });
  await idle(a);
  await b.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await item(b, '등대 이야기').locator('.wk-open').click();
  await expect(b.locator('#aiChatLog')).toContainText('등대 이야기');
  expect(await b.evaluate(() => __chatTest.all().find(m => m.role === 'user').images)).toEqual([PIC]);
  await talk(b, '밤으로 바꿔 줘');
  await expect.poll(() => server.mine('2')[0].rev).toBe(2);
  expect(server.mine('2')).toHaveLength(1);
  await talk(a, '아침으로 바꿔 줘');   // a 는 b 가 고친 것을 모른다
  await idle(a);
  await idle(a);
  expect(server.mine('2')).toHaveLength(2);
  const bodies = server.mine('2').map(w => w.body);
  expect(bodies.filter(x => x.includes('밤으로 바꿔 줘'))).toHaveLength(1);
  expect(bodies.filter(x => x.includes('아침으로 바꿔 줘'))).toHaveLength(1);
  await expect(a.locator('#wkList .wk-item')).toHaveCount(2);
  await talk(a, '더 밝게');
  await idle(a);
  expect(server.mine('2')).toHaveLength(2);   // 갈라진 뒤에는 새 번호로 이어진다
});

test('서버가 안 되면 이 컴퓨터에 남기고, 되면 저절로 올린다 — 작업은 막지 않는다', async ({ page }) => {
  const server = makeServer();
  server.down = true;
  await device(page, server);
  await talk(page, '산속 오두막');
  await expect(item(page, '산속 오두막')).toBeVisible();
  await expect(page.locator('#wkNote')).toContainText('이 컴퓨터에만');
  expect(server.works.size).toBe(0);
  server.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => server.mine('2').length).toBe(1);
  await expect(page.locator('#wkNote')).toBeEmpty();
});

test('서버에 기록 자리가 아직 없으면(503) 이 컴퓨터의 것으로 이어 한다', async ({ page }) => {
  const server = makeServer();
  server.status = 503;
  await device(page, server);
  await talk(page, '첫째 작업');
  await page.click('#wkNew');
  await talk(page, '둘째 작업');
  await item(page, '첫째 작업').locator('.wk-open').click();
  await expect(page.locator('#aiChatLog')).toContainText('첫째 작업');
  await expect(page.locator('#aiChatLog')).not.toContainText('둘째 작업');
});

test('로그아웃하면 다음 사람에게 보이지 않고, 자기 것만 보인다', async ({ page }) => {
  const server = makeServer();
  await device(page, server);
  await talk(page, '내 비밀 기획');
  await idle(page);
  await talk(page, '마지막 한마디');   // 아직 안 담긴 채 로그아웃
  await signOut(page);
  await expect(page.locator('#wkList .wk-item')).toHaveCount(0);
  await expect.poll(() => server.mine('2')[0].body).toContain('마지막 한마디');
  await expect.poll(() => page.evaluate(async () => (await window.__works.mine('meta', { id: '2' })).length + (await window.__works.mine('body', { id: '2' })).length + (await window.__works.mine('photos', { id: '2' })).length)).toBe(0);
  await page.evaluate(() => __chatTest.reset(''));
  await signIn(page, '3');
  await expect(page.locator('#wkList')).toContainText('아직 작업이 없어요');
  await talk(page, '다른 사람 기획');
  await idle(page);
  expect(server.mine('3')).toHaveLength(1);
  expect(server.mine('2')).toHaveLength(1);
});

test('공용 비밀번호로 들어온 사람에게는 이름 로그인을 권하고, 서버에 아무것도 보내지 않는다', async ({ page }) => {
  const server = makeServer();
  await device(page, server, { who: null });
  await expect(page.locator('#wkNote')).toContainText('내 이름으로 로그인하면');
  await talk(page, '공용 작업');
  await page.waitForTimeout(300);
  expect(server.calls).toHaveLength(0);
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.click('#wkNew');
  expect(asked).toContain('비우고');
  await expect(page.locator('#aiChatLog')).toContainText('공용 작업');
});

test('지우면 목록과 서버에서 빠지고, 지금 열어 둔 것이면 새 작업이 된다', async ({ page }) => {
  const server = makeServer();
  await device(page, server);
  await talk(page, '지울 작업');
  await idle(page);
  page.once('dialog', d => d.accept());
  await item(page, '지울 작업').locator('.wk-del').click();
  await expect(page.locator('#wkList .wk-item')).toHaveCount(0);
  await expect(page.locator('#aiChatLog')).not.toContainText('지울 작업');
  await idle(page);
  expect(server.mine('2')).toHaveLength(0);
});

test('로그인이 끝나면(401) 이 컴퓨터에만 두고, 다시 로그인하면 이어서 올린다', async ({ page }) => {
  const server = makeServer();
  await device(page, server);
  server.status = 401;
  await talk(page, '끊긴 작업');
  await expect(page.locator('#wkNote')).toContainText('다시 로그인');
  const before = server.calls.length;
  await talk(page, '한마디 더');
  await page.waitForTimeout(250);
  expect(server.calls.length).toBe(before);   // 끝난 통행증으로 계속 두드리지 않는다
  server.status = 0;
  await page.evaluate(t => { window.__pass = t; window.dispatchEvent(new CustomEvent('seedance:login', { detail: { via: 'server' } })); }, `mk2.2.2.9999999999999.${'e'.repeat(64)}`);
  await expect.poll(() => server.mine('2').length).toBe(1);
  expect(server.mine('2')[0].body).toContain('한마디 더');
});

test('그림 · 음악 · 영상 탭도 담기고, 누르면 그 탭으로 돌아가 이어진다', async ({ page }) => {
  const errors = collectErrors(page), server = makeServer();
  await device(page, server);
  for (const [tab, make] of [
    ['board', () => { AITabs.select('board'); const t = window.SeedanceWorkTabs.board; t.open({ work: { v: 1, brief: {}, talk: [{ role: 'user', text: '콘티 여섯 칸' }, { role: 'assistant', text: '네' }], step: 1 }, photos: {} }, {}, 'board-abc12345'); }],
    ['music', () => { window.SeedanceWorkTabs.music.open({ talk: [{ role: 'user', text: '신나는 여름 노래' }, { role: 'assistant', text: '좋아요' }], brief: null, jobs: [] }, {}, 'music-abc12345'); }],
    ['upgrade', () => { window.SeedanceWorkTabs.upgrade.open({ source: 'file', file: { name: 'a.mp4', size: 10 }, analysis: { cuts: [] }, analysisText: '컷 1', chat: [{ role: 'user', text: '색을 따뜻하게' }], brief: {} }, {}, 'upgrade-abc12345'); }]
  ]) {
    await page.evaluate(make);
    await page.evaluate(tab => window.dispatchEvent(new CustomEvent('seedance:work-changed', { detail: { tab } })), tab);
    await idle(page);
  }
  await page.evaluate(() => AITabs.select('chat'));
  await talk(page, '글 작업');
  await idle(page);
  await expect(page.locator('#wkList .wk-item')).toHaveCount(4);
  expect(server.mine('2').map(w => w.tab).sort()).toEqual(['board', 'chat', 'music', 'upgrade']);
  for (const [title, tab, shown] of [['콘티 여섯 칸', 'board', '콘티 여섯 칸'], ['신나는 여름 노래', 'music', '신나는 여름 노래'], ['색을 따뜻하게', 'upgrade', '색을 따뜻하게'], ['글 작업', 'chat', '글 작업']]) {
    await item(page, title).locator('.wk-open').click();
    await expect.poll(() => page.evaluate(() => AITabs.active)).toBe(tab);
    await expect(item(page, title)).toHaveAttribute('data-on', '1');
    await expect(page.locator('.chat-col, main').first()).toContainText(shown);
  }
  await idle(page);
  expect(server.mine('2').map(w => w.rev)).toEqual([1, 1, 1, 1]);
  await item(page, '신나는 여름').locator('.wk-open').click();
  await page.click('#wkNew');
  await expect.poll(() => page.evaluate(() => AITabs.active)).toBe('music');
  expect(await page.evaluate(() => window.SeedanceWorkTabs.music.key())).toBe('');
  await expect(page.locator('#wkList .wk-item')).toHaveCount(4);
  expect(errors).toEqual([]);
});

test('AI가 일하는 동안에는 다른 작업으로 바꾸지 않는다', async ({ page }) => {
  const server = makeServer();
  await device(page, server);
  await talk(page, '하나');
  await page.click('#wkNew');
  await talk(page, '둘');
  await idle(page);
  await page.evaluate(() => { AITabs.isBusy = () => true; });
  if (await page.evaluate(() => AITabs.isBusy())) {
    await item(page, '하나').locator('.wk-open').click();
    await expect(page.locator('.toast')).toContainText('AI가 일하고 있어요');
    await expect(page.locator('#aiChatLog')).toContainText('둘');
  }
});

test('이 칸이 망가져도 메이커의 다른 곳은 그대로 돈다', async ({ page }) => {
  const server = makeServer();
  await device(page, server, { html: h => h.replace("const TABS = () => window.SeedanceWorkTabs || {};", 'null.broken; const TABS = () => ({});') });
  await talk(page, '그래도 된다');
  await expect(page.locator('#aiChatLog')).toContainText('그래도 된다');
  expect(await page.evaluate(() => !!localStorage.getItem('seedanceChatSession'))).toBe(true);
  expect(server.calls).toHaveLength(0);
});

/* 휴대폰: ☰ 메뉴의 「작업 기록」 */
const toWorks = async page => { await page.click('#mkMenuBtn'); await page.click('#mkSheet [data-mk="left"]'); };
test('휴대폰: 작업을 누르면 가운데 화면으로 넘어간다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const server = makeServer();
  await device(page, server);
  await talk(page, '폰 작업');
  await idle(page);
  await toWorks(page);
  await expect(page.locator('#wkList')).toBeVisible();
  await page.click('#wkNew');
  await expect(page.locator('#aiChatLog')).toBeVisible();
  await expect(page.locator('#aiChatLog')).not.toContainText('폰 작업');
  await toWorks(page);
  await item(page, '폰 작업').locator('.wk-open').click();
  await expect(page.locator('#aiChatLog')).toBeVisible();
  await expect(page.locator('#aiChatLog')).toContainText('폰 작업');
});

test('저장이 도는 사이 더 말하고 로그아웃해도 마지막 말까지 서버에 남는다', async ({ page }) => {
  const server = makeServer(), wait = slow(server, 'save');
  await device(page, server);
  await talk(page, '첫 말');
  await wait.asked;
  await talk(page, '로그아웃 직전의 말');
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await signOut(page);
  await page.waitForTimeout(300);
  wait.release();
  await expect.poll(() => server.mine('2').some(w => w.body.includes('로그아웃 직전의 말'))).toBe(true);
  await idle(page);
  expect(await page.evaluate(async () => (await window.__works.mine('meta', { id: '2' })).length)).toBe(0);   // 다 보냈으면 이 컴퓨터에는 남기지 않는다
});

test('열어 둔 작업을 다른 기기에서도 고쳤을 때 — 방금 쓴 말은 따로 남기고 그쪽 것을 연다', async ({ browser }) => {
  const server = makeServer(), a = await device(browser, server), b = await device(browser, server);
  await talk(a, '등대 이야기');
  await idle(a);
  await b.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await item(b, '등대 이야기').locator('.wk-open').click();
  await expect(b.locator('#aiChatLog')).toContainText('등대 이야기');
  await talk(b, '밤으로 바꿔 줘');
  await expect.poll(() => server.mine('2')[0].rev).toBe(2);
  await a.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await expect(item(a, '등대 이야기')).toContainText('다른 기기에서 더 썼어요');
  await a.evaluate(() => {   // 방금 쓴 말이 담기기 전에 곧바로 누른다
    __chatTest.add({ role: 'user', text: '방금 쓴 말' }, { role: 'assistant', text: '네' }); __chatTest.render(); __chatTest.save();
    document.querySelector('#wkList .wk-open').click();
  });
  await expect(a.locator('#aiChatLog')).toContainText('밤으로 바꿔 줘');
  await idle(a); await idle(a);
  const bodies = server.mine('2').map(w => w.body);
  expect(bodies).toHaveLength(2);
  expect(bodies.filter(x => x.includes('방금 쓴 말'))).toHaveLength(1);
  expect(bodies.filter(x => x.includes('밤으로 바꿔 줘'))).toHaveLength(1);
});

test('사진을 잠깐 못 받으면 사진 없이 열지 않는다 — 다시 누르면 사진까지 열린다', async ({ browser }) => {
  const server = makeServer(), a = await device(browser, server), b = await device(browser, server);
  await talk(a, '사진 이야기', { images: [PIC] });
  await idle(a);
  await b.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  server.broken = path => path === 'photo';
  await item(b, '사진 이야기').locator('.wk-open').click();
  await expect(b.locator('#toastMsg')).toContainText('사진을 받지 못했어요');
  await expect(b.locator('#aiChatLog')).not.toContainText('사진 이야기');
  server.broken = null;
  await item(b, '사진 이야기').locator('.wk-open').click();
  await expect(b.locator('#aiChatLog')).toContainText('사진 이야기');
  expect(await b.evaluate(() => __chatTest.all().find(m => m.role === 'user').images)).toEqual([PIC]);
  await talk(b, '더 밝게');
  await idle(b);
  expect(server.mine('2')[0].body).toContain('wk-photo:');
});

test('작업 하나가 서버에서 자꾸 걸려도 다른 작업은 올라간다', async ({ page }) => {
  const server = makeServer();
  server.broken = (path, body) => path === 'save' && body.includes('걸리는 작업');
  await device(page, server);
  await talk(page, '걸리는 작업');
  await page.click('#wkNew');
  await talk(page, '멀쩡한 작업');
  await idle(page);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => server.mine('2').map(w => w.title)).toEqual(['멀쩡한 작업']);
  await expect(page.locator('#wkList .wk-item')).toHaveCount(2);
});

test('여는 동안 음악 탭에서 쓴 말도 사라지지 않는다', async ({ page }) => {
  const server = makeServer();
  await device(page, server);
  const both = await page.evaluate(() => { const seen = []; window.addEventListener('seedance:work-closing', e => seen.push([e.detail.tab, e.detail.keep]));
    const m = window.SeedanceWorkTabs.music, u = window.SeedanceWorkTabs.upgrade;
    m.open({ talk: [{ role: 'user', text: '가' }] }, {}, 'music-aaaaaaaa1'); u.open({ chat: [{ role: 'user', text: '나' }] }, {}, 'upgrade-aaaaaaaa1'); return seen; });
  expect(both[0]).toEqual(['music', true]);   // 바꾸기 바로 전에 지금 것을 담는다
  expect(both).toContainEqual(['upgrade', true]);
});

test('지우는 답이 늦게 와도 그사이 시작한 새 작업은 비우지 않는다', async ({ page }) => {
  const server = makeServer();
  await device(page, server);
  page.on('dialog', d => d.accept());
  await talk(page, '지울 이야기');
  await idle(page);
  const wait = slow(server, 'remove');
  await item(page, '지울 이야기').locator('.wk-del').click();
  await wait.asked;
  await page.click('#wkNew');
  await item(page, '지울 이야기').locator('.wk-open').click();   // 지우는 중인 것은 열리지 않는다
  await expect(page.locator('#aiChatLog')).not.toContainText('지울 이야기');
  await talk(page, '새로 시작한 이야기');
  wait.release();
  await expect(item(page, '지울 이야기')).toHaveCount(0);
  await expect(page.locator('#aiChatLog')).toContainText('새로 시작한 이야기');
  await expect.poll(() => server.mine('2').map(w => w.title)).toEqual(['새로 시작한 이야기']);
});

test('사진이 아직 서버에 없으면 물어보고, 취소하면 열지 않는다', async ({ browser }) => {
  const server = makeServer(), a = await device(browser, server), b = await device(browser, server), asked = [];
  await talk(a, '큰 사진 이야기', { images: [PIC] });
  await idle(a);
  server.photos.clear();   // 아직 올리는 중
  b.on('dialog', d => { asked.push(d.message()); d.dismiss(); });
  await b.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await item(b, '큰 사진 이야기').locator('.wk-open').click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toContain('사진 1장이 아직 서버에 없어요');
  await expect(b.locator('#aiChatLog')).not.toContainText('큰 사진 이야기');
  await idle(b);
  expect(server.mine('2')[0].body).toContain('wk-photo:');
});
