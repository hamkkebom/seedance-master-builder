import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, MAKER_FILE, chooseSeedance } from './helpers.js';

/* 사람별 계정: 아이디로 로그인 · 첫 비밀번호 정하기 · 배정된 Higgsfield 계정만 보이고 그 계정으로 만들기 · 관리자 화면.
   권한은 서버가 정한다 (server/test/users.test.mjs · supabase/test/users.test.mjs) — 여기서는 화면이 서버의 답을 제대로 쓰는지 본다.
   진짜 서버는 부르지 않는다 (가짜 응답) */
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TAG1 = '1'.repeat(16), TAG2 = '2'.repeat(16), GONE = '9'.repeat(16);
const tokenOf = u => `mk2.${u.id}.${u.ver}.9999999999999.${'d'.repeat(64)}`;
const SLOTS = [
  { id: 'main', number: 1, tag: TAG1, account: 'on***@example.com', credits: 4000, signedIn: true, ok: true },
  { id: 'slot-2', number: 2, tag: TAG2, account: 'tw***@example.com', credits: 900, signedIn: true, ok: true }
];

test.beforeEach(({ page }) => chooseSeedance(page));

/* 두 서버를 흉내 낸다: 사람 · 배정 · 중지를 요청마다 본다 */
async function world(page, opts = {}) {
  const w = {
    calls: [], logins: [], changes: [], generated: [], teamLogin: opts.teamLogin !== false, setup: !!opts.setup, adminDown: false,
    people: opts.people || [
      { id: '1', login: 'boss', name: '관리자', password: 'boss-pass-1', role: 'admin', active: true, ver: 1, accounts: [], dailyCredits: null, monthlyCredits: null },
      { id: '2', login: 'minsu', name: '김민수', password: 'minsu-pass-1', role: 'user', active: true, ver: 1, accounts: [TAG1, TAG2], dailyCredits: 100, monthlyCredits: null }
    ]
  };
  const view = u => ({ id: u.id, login: u.login, name: u.name, role: u.role, active: u.active, mustChange: !!u.mustChange, accounts: u.accounts, dailyCredits: u.dailyCredits, monthlyCredits: u.monthlyCredits, lastLoginAt: null });
  const byToken = t => w.people.find(u => u.active && tokenOf(u) === t);
  const reply = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  await page.route(`${PROXY}/**`, async route => {
    const req = route.request(), path = new URL(req.url()).pathname.split('/seedance-maker')[1];
    const body = JSON.parse(req.postData() || '{}'), auth = (req.headers().authorization || '').replace('Bearer ', '');
    w.calls.push({ at: 'relay', path, auth });
    if (path === '/login/options') return reply(route, { teamLogin: w.teamLogin, setup: w.setup });
    if (path === '/login') {
      w.logins.push(body);
      const u = w.people.find(x => x.login === body.id && x.password === body.password);
      if (!u) return reply(route, { error: '아이디나 비밀번호가 맞지 않습니다 (4번 더 틀리면 잠시 잠깁니다).' }, 401);
      if (!u.active) return reply(route, { error: '중지된 계정이에요. 관리자에게 물어봐 주세요.', code: 'stopped' }, 403);
      if (u.mustChange && !body.newPassword) return reply(route, { mustChange: true, name: u.name });
      if (body.newPassword) { u.password = body.newPassword; u.mustChange = false; u.ver += 1; }
      return reply(route, { token: tokenOf(u), expiresAt: Date.now() + 3600000, gemini: true, user: view(u) });
    }
    if (path === '/users/bootstrap') {
      if (auth !== 'root-secret') return reply(route, { error: '관리자 비밀번호가 맞지 않습니다.' }, 401);
      w.setup = false;
      w.people.push({ id: '5', login: body.id, name: body.name, password: body.password, role: 'admin', active: true, ver: 1, accounts: [], dailyCredits: null, monthlyCredits: null });
      return reply(route, { user: {} });
    }
    if (path.startsWith('/users/')) {
      const me = byToken(auth);
      if (!me || me.role !== 'admin') return reply(route, { error: '관리자만 할 수 있어요.', code: 'admin_only' }, me ? 403 : 401);
      if (path === '/users/list') return reply(route, { users: w.people.map(view), teamLogin: w.teamLogin });
      w.changes.push({ path, body });
      if (path === '/users/team-login') { w.teamLogin = body.enabled; return reply(route, { teamLogin: w.teamLogin }); }
      if (path === '/users/add') {
        if (w.people.some(u => u.login === body.id)) return reply(route, { error: '이미 있는 아이디예요.' }, 409);
        const u = { id: String(w.people.length + 10), login: body.id, name: body.name, password: 'temp-aaaa-bbbb', role: body.role, active: true, ver: 1, mustChange: true, accounts: body.accounts, dailyCredits: body.dailyCredits, monthlyCredits: body.monthlyCredits };
        w.people.push(u);
        return reply(route, { user: view(u), tempPassword: u.password });
      }
      const u = w.people.find(x => x.id === body.id);
      if (path === '/users/reset') { Object.assign(u, { password: 'temp-cccc-dddd', mustChange: true, ver: u.ver + 1 }); return reply(route, { user: view(u), tempPassword: u.password }); }
      const { id, ...change } = body;
      Object.assign(u, change);
      return reply(route, { user: view(u) });
    }
    return reply(route, {}, 404);
  });

  await page.route(`${SRV}/**`, async route => {
    const req = route.request(), url = new URL(req.url()), h = req.headers(), path = url.pathname, wanted = h['x-maker-account'] || '';
    w.calls.push({ at: 'video', path, wanted, token: h['x-helper-token'] || '' });
    const u = byToken(h['x-helper-token']);
    const mine = u ? SLOTS.filter(s => u.accounts.includes(s.tag)) : [];
    const no = (status, code, error) => reply(route, { error, code }, status);
    if (path === '/health') return reply(route, { ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: ['video', 'board', 'board-ref', 'user-accounts', 'happy-wan', 'accounts'], cli: true, ready: mine.length > 0, notice: mine.length ? '' : '아직 쓸 수 있는 계정이 없어요.', paired: !!u, auth: u ? 'ok' : 'invalid' });
    if (!u) return no(401, 'pass_invalid', '로그인 정보가 더는 맞지 않아요. 다시 로그인해 주세요.');
    if (path.startsWith('/admin/')) {
      if (u.role !== 'admin') return no(403, 'admin_only', '관리자만 볼 수 있어요.');
      if (w.adminDown) return no(503, 'hf_unreachable', '지금은 볼 수 없어요.');
      if (path === '/admin/accounts') return reply(route, { items: SLOTS });
      const month = url.searchParams.get('month') || '2026-12';
      return reply(route, month !== '2026-12' ? { month, total: 0, totals: [], rows: [] } : { month, total: 2,
        totals: [{ user: '2', login: 'minsu', account: TAG1, count: 1, credits: 45, unpriced: 0 }, { user: '', login: '', account: TAG2, count: 1, credits: 0, unpriced: 1 }],
        rows: [{ at: Date.parse('2026-12-16T03:00:00Z'), user: '2', login: 'minsu', account: TAG1, kind: 'video', model: 'seedance_2_5', seconds: 5, credits: 45, result: 'made', job: 'a' },
          { at: Date.parse('2026-12-15T03:00:00Z'), user: '', login: '', account: TAG2, kind: 'board', model: 'x', seconds: 0, credits: null, result: 'unknown', job: '' }] });
    }
    if (path === '/accounts') return reply(route, { items: mine.map(({ tag, number, ...s }) => s), active: (mine[0] || { id: '' }).id, max: mine.length, personal: true });
    if (path === '/accounts/select') return reply(route, { ok: true, active: JSON.parse(req.postData()).id });
    if (!mine.length) return no(403, 'account_none', '아직 쓸 수 있는 Higgsfield 계정이 없어요. 관리자에게 배정해 달라고 해 주세요.');
    const slot = wanted ? mine.find(s => s.id === wanted) : mine[0];
    if (!slot) return no(403, 'account_not_yours', '이 Higgsfield 계정은 쓸 수 없어요.');
    if (path === '/account') return reply(route, { signedIn: true, credits: slot.credits, account: slot.account, locked: true, lockedAccount: slot.account, accountOk: true, activeAccount: slot.id, accountCount: mine.length, usedToday: 1, dailyLimit: 30, me: { login: u.login, today: 45, month: 300, dailyCredits: u.dailyCredits, monthlyCredits: u.monthlyCredits } });
    if (path === '/list' || path === '/storyboard/list') return reply(route, { items: [], usedToday: 1, dailyLimit: 30 });
    if (path === '/cost') return reply(route, { credits: 45 });
    if (path === '/generate') { w.generated.push({ who: u.login, slot: slot.id, wanted }); return reply(route, { id: 'job-1', status: 'queued' }); }
    return no(404, 'not_found', '없는 경로입니다.');
  });
  return w;
}

const makerHtml = readFileSync(MAKER_FILE, 'utf8');
async function open(page, transform = html => html) {
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; });
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: transform(makerHtml) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
}
async function login(page, id, password) {
  await page.fill('#gateId', id);
  await page.fill('#gatePw', password);
  await page.click('#gateGo');
}
async function start(page, opts = {}, who = ['minsu', 'minsu-pass-1']) {
  await blockNetwork(page);
  const w = await world(page, opts);
  await open(page);
  await login(page, ...who);
  await expect(page.locator('#keyGate')).toBeHidden();
  return w;
}
const openAdmin = async page => {
  await page.evaluate(() => { document.getElementById('railTabAxes').click(); document.getElementById('aiConnect').open = true; });
  await page.click('#acAdminBtn');
  await expect(page.locator('#admAdd')).toBeVisible();
};

test('아이디로 로그인: 틀리면 안내, 맞으면 이름이 보이고 새로고침해도 이어진다. 비밀번호는 브라우저에 남지 않는다', async ({ page }) => {
  const errors = collectErrors(page);
  await blockNetwork(page);
  const w = await world(page);
  await open(page);
  await expect(page.locator('#gateId')).toBeVisible();
  await expect(page.locator('#keyGate input:visible')).toHaveCount(2);
  await expect(page.locator('#keyGate')).not.toContainText('내 키');
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('아이디를 넣어');
  await login(page, 'minsu', 'wrong');
  await expect(page.locator('#gateMsg')).toContainText('4번 더 틀리면');
  await login(page, 'minsu', 'minsu-pass-1');
  await expect(page.locator('#gateDoneText')).toContainText('김민수 님');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#aiConnectState')).toContainText('김민수 님');
  await expect(page.locator('#acAdminBtn')).toBeHidden();
  expect(await page.evaluate(() => document.getElementById('gatePw').value)).toBe('');
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(kept).toContain('mk2.2.1.');
  expect(kept).not.toContain('minsu-pass-1');
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && window.SeedanceHF && window.SeedanceHF.connected);
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#aiConnectState')).toContainText('김민수 님');
  await page.evaluate(() => { document.getElementById('railTabAxes').click(); document.getElementById('aiConnect').open = true; });
  await expect(page.locator('#acLogoutBtn')).toBeVisible();
  await expect(page.locator('#aiApiKey')).toBeHidden();   // 펼쳐도 키 칸과 관리자 단추는 없다
  await expect(page.locator('#upGeminiKey')).toBeHidden();
  await expect(page.locator('#acAdminBtn')).toBeHidden();
  expect(w.logins).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('임시 비밀번호로 처음 들어오면 새 비밀번호를 정해야 한다', async ({ page }) => {
  await blockNetwork(page);
  const w = await world(page);
  Object.assign(w.people[1], { password: 'temp-1234-5678', mustChange: true });
  await open(page);
  await login(page, 'minsu', 'temp-1234-5678');
  await expect(page.locator('#gateSub')).toContainText('앞으로 쓸 비밀번호');
  await expect(page.locator('#gatePw')).toBeHidden();
  await page.fill('#gateNew', 'short'); await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('8자 이상');
  await page.fill('#gateNew', 'my-new-pass-1'); await page.fill('#gateNew2', 'my-new-pass-2'); await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('서로 달라요');
  await page.fill('#gateNew2', 'my-new-pass-1'); await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(w.logins.at(-1)).toEqual({ id: 'minsu', password: 'temp-1234-5678', newPassword: 'my-new-pass-1' });
});

test('공용 비밀번호는 켜져 있을 때만 나오고, 처음 관리자 만들기는 관리자가 없을 때만 나온다', async ({ page }) => {
  await blockNetwork(page);
  const w = await world(page, { teamLogin: false });
  await open(page);
  await expect.poll(() => w.calls.filter(c => c.path === '/login/options').length).toBe(1);
  await expect(page.locator('#gateTeam')).toBeHidden();
  await expect(page.locator('#gateSetup')).toBeHidden();

  w.people = []; w.setup = true; w.teamLogin = true;
  await page.reload();
  await expect(page.locator('#gateTeam')).toBeVisible();
  await page.click('#gateSetup');
  await page.fill('#gateRoot', 'wrong'); await page.fill('#gateId', 'boss2'); await page.fill('#gateName', '새 관리자');
  await page.fill('#gateNew', 'boss-pass-22'); await page.fill('#gateNew2', 'boss-pass-22');
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('관리자 비밀번호가 맞지 않습니다');
  await page.fill('#gateRoot', 'root-secret');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#aiConnectState')).toContainText('새 관리자 님');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('root-secret');
});

test('내 계정만: 여러 개면 골라야 하고, 고른 계정이 요청에 실리며, 배정에서 빠지면 바로 사라진다', async ({ page }) => {
  const w = await start(page);
  await page.click('#aiTabResults');
  const box = page.locator('#hfHelper'), sel = page.locator('#hfAccountSel');
  await expect(box).toContainText('내가 쓴 크레딧 오늘 45/100');
  await expect(box).toContainText('이번 달 300');
  await expect(box).not.toContainText('팀 전체');
  await expect(sel.locator('option')).toHaveText(['골라 주세요', /on\*\*\*/, /tw\*\*\*/]);
  await expect(box).toContainText('먼저 골라 주세요');
  await sel.selectOption('slot-2');
  await expect(box).toContainText('tw***@example.com');
  await expect(sel).toHaveValue('slot-2');
  await page.evaluate(() => window.SeedanceHFApi.call('/generate', { method: 'POST', body: '{}' }));
  expect(w.generated).toEqual([{ who: 'minsu', slot: 'slot-2', wanted: 'slot-2' }]);

  /* 콘티 탭도 같은 계정으로 */
  await page.click('#aiTabBoard');
  await expect.poll(() => w.calls.filter(c => c.path === '/storyboard/list').map(c => c.wanted)).toContain('slot-2');

  /* 새로고침해도 고른 그대로 → 관리자가 2번을 빼면 다음에는 1번만 */
  await page.reload();
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  await expect(sel).toHaveValue('slot-2');
  w.people[1].accounts = [TAG1];
  await page.evaluate(() => window.SeedanceHFApi.call('/generate', { method: 'POST', body: '{}' }).catch(e => { window.__no = e.code; }));
  expect(await page.evaluate(() => window.__no)).toBe('account_not_yours');
  await page.evaluate(() => window.SeedanceHFApi.reload());
  await expect(sel.locator('option')).toHaveText([/on\*\*\*/]);
  await expect(box).not.toContainText('tw***');
  expect(w.generated).toHaveLength(1);
});

test('배정이 없으면 까닭이 보이고, 중지되면 다시 로그인으로 간다. 다른 탭은 그대로 쓴다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('아직 쓸 수 있는 Higgsfield 계정이 없어요');
  await expect(page.locator('#hfAccountSel')).toHaveCount(0);
  w.people[0].active = false;
  await page.evaluate(() => window.SeedanceHFApi.reload());
  await expect(page.locator('#hfRelogin')).toBeVisible();
  await page.click('#aiTabChat');
  await expect(page.locator('#aiPanelChat')).toBeVisible();
  await page.click('#aiTabResults');
  await page.click('#hfRelogin');
  await login(page, 'boss', 'boss-pass-1');
  await expect(page.locator('#gateMsg')).toContainText('중지된 계정');
});

test('다른 사람이 같은 브라우저로 들어오면 앞 사람이 고른 계정이 따라가지 않는다', async ({ page }) => {
  const w = await start(page);
  w.people.push({ id: '3', login: 'jiyu', name: '이지유', password: 'jiyu-pass-1', role: 'user', active: true, ver: 1, accounts: [TAG1], dailyCredits: null, monthlyCredits: null });
  await page.click('#aiTabResults');
  await page.locator('#hfAccountSel').selectOption('slot-2');
  await expect(page.locator('#hfHelper')).toContainText('900');
  await page.evaluate(() => window.SeedanceGate.logout());
  w.calls.length = 0;
  await login(page, 'jiyu', 'jiyu-pass-1');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#hfHelper')).toContainText('on***@example.com');
  expect(w.calls.filter(c => c.at === 'video' && c.wanted)).toEqual([]);
});

test('관리자 화면: 사용자 추가 → 임시 비밀번호 한 번 → 배정 · 한도 · 중지 · 재설정은 바뀐 것만 보낸다', async ({ page }) => {
  const errors = collectErrors(page);
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  w.people[1].accounts = [TAG1, GONE];
  await openAdmin(page);
  const add = page.locator('#admAdd');
  await add.locator('input').nth(0).fill('jiyu');
  await add.locator('input').nth(1).fill('<img src=x onerror=window.__xss=1>');
  await add.getByText('2번 tw***@example.com').click();
  await add.getByLabel('하루 크레딧 한도').fill('50');
  await add.locator('button[type=submit]').click();
  await expect(page.locator('#admTemp')).toContainText('temp-aaaa-bbbb');
  expect(w.changes[0]).toEqual({ path: '/users/add', body: { id: 'jiyu', name: '<img src=x onerror=window.__xss=1>', role: 'user', accounts: [TAG2], dailyCredits: 50, monthlyCredits: null } });
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await page.click('#admRefresh');
  await expect(page.locator('#admTemp')).toBeVisible();   // 새로 읽어도 닫기 전까지는 보인다

  const min = page.locator('[data-user=minsu]');
  await expect(min).toContainText('지금 서버에 없는 계정 (999999)');
  await min.locator('[data-act=save]').click();
  await expect(page.locator('#admMsg')).toContainText('바꾼 것이 없어요');
  await min.getByText('2번 tw***@example.com').click();
  await min.getByLabel('한 달 크레딧 한도').fill('1000');
  await min.locator('[data-act=save]').click();
  await expect(page.locator('#admMsg')).toContainText('저장했어요');
  expect(w.changes.at(-1)).toEqual({ path: '/users/update', body: { id: '2', monthlyCredits: 1000, accounts: [TAG1, TAG2, GONE] } });

  page.on('dialog', d => d.accept());
  await min.locator('[data-act=stop]').click();
  await expect(min).toContainText('중지됨');
  expect(w.changes.at(-1).body).toEqual({ id: '2', active: false });
  await min.locator('[data-act=reset]').click();
  await expect(page.locator('#admTemp')).toContainText('temp-cccc-dddd');

  await page.click('#admClose');
  await expect(page.locator('#admin')).toBeHidden();
  expect(await page.evaluate(() => document.getElementById('admin').textContent + JSON.stringify({ ...localStorage }))).not.toContain('temp-');
  await openAdmin(page);
  await expect(page.locator('#admTemp')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('관리자 화면: 공용 비밀번호를 끄면 영상 서버도 바로 알게 하고, 사용 기록은 누가 · 어느 계정인지 보인다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  page.once('dialog', d => d.accept());
  w.calls.length = 0;
  await page.click('#admTeamBtn');
  await expect(page.locator('#admTeam')).toContainText('꺼져 있음');
  expect(w.calls.findIndex(c => c.path === '/health')).toBeGreaterThan(w.calls.findIndex(c => c.path === '/users/team-login'));
  await page.click('#admTabUsage');
  await expect(page.locator('#admTotals')).toContainText('김민수 (minsu)');
  await expect(page.locator('#admTotals')).toContainText('1번 on***@example.com');
  await expect(page.locator('#admTotals')).toContainText('공용 로그인');
  await expect(page.locator('#admRows')).toContainText('확인 못 함');
  await page.getByText('‹ 지난달').click();
  await expect(page.locator('#admTotals')).toContainText('이 달에는 만든 것이 없어요');
  await expect(page.locator('#admin')).toContainText('2026년 11월');
});

test('관리자 화면: 영상 서버가 안 돼도 사용자는 관리할 수 있고 배정이 지워지지 않는다. 관리자가 아니면 열리지 않는다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  w.adminDown = true;
  await openAdmin(page);
  const min = page.locator('[data-user=minsu]');
  await expect(min).toContainText('계정 목록을 불러오지 못했어요');
  await min.getByLabel('이름').fill('김민수2');
  await min.locator('[data-act=save]').click();
  await expect(page.locator('#admMsg')).toContainText('저장했어요');
  expect(w.changes.at(-1).body).toEqual({ id: '2', name: '김민수2' });
  /* 그사이 관리자에서 빠졌다 → 서버가 막은 까닭이 보인다 */
  w.people[0].role = 'user';
  await page.click('#admRefresh');
  await expect(page.locator('#admMsg')).toContainText('관리자만 할 수 있어요');
  await expect(page.locator('[data-user]')).toHaveCount(0);
});

test('관리자 화면 스크립트가 고장 나도 로그인과 다른 탭은 그대로다', async ({ page }) => {
  await blockNetwork(page);
  await world(page);
  await open(page, html => {
    const broken = html.replace("const row = document.querySelector('#aiConnect .ac-actions');", "throw new Error('고장 시험');");
    expect(broken).not.toBe(html);
    return broken;
  });
  await login(page, 'boss', 'boss-pass-1');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#acAdminBtn')).toHaveCount(0);
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('Higgsfield');
});

for (const width of [360, 412]) {
  test(`휴대폰 ${width}px: 관리자 화면이 옆으로 넘치지 않고 입력창은 16px · 단추는 44px 이상이다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await start(page, {}, ['boss', 'boss-pass-1']);
    await page.evaluate(() => document.getElementById('acAdminBtn').click());
    await expect(page.locator('#admAdd')).toBeVisible();
    const look = () => page.evaluate(() => {
      const box = document.getElementById('admin');
      const parts = [...box.querySelectorAll('input:not([type=checkbox]), select, button')];
      return { wide: box.scrollWidth - box.clientWidth, text: parts.filter(n => n.matches('input, select') && parseFloat(getComputedStyle(n).fontSize) < 16).length, tap: parts.filter(n => n.getBoundingClientRect().height < 43.5).map(n => n.textContent) };
    });
    expect(await look()).toEqual({ wide: 0, text: 0, tap: [] });
    await page.click('#admTabUsage');
    await expect(page.locator('#admRows')).toBeVisible();
    expect(await look()).toEqual({ wide: 0, text: 0, tap: [] });
  });
}
