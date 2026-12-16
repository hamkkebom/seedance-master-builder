import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, MAKER_FILE, chooseSeedance } from './helpers.js';

/* 사람별 계정: 이름으로 로그인 · 첫 비밀번호 정하기 · 배정된 Higgsfield 계정만 보이고 그 계정으로 만들기 · 관리자 화면.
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
  const view = u => ({ id: u.id, login: u.login, name: u.name, role: u.role, active: u.active, password: u.mustChange ? (u.password ? 'temp' : 'waiting') : 'set', accounts: u.accounts, dailyCredits: u.dailyCredits, monthlyCredits: u.monthlyCredits, lastLoginAt: null });
  const byToken = t => w.people.find(u => u.active && tokenOf(u) === t);
  const reply = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  await page.route(`${PROXY}/**`, async route => {
    const req = route.request(), path = new URL(req.url()).pathname.split('/seedance-maker')[1];
    const body = JSON.parse(req.postData() || '{}'), auth = (req.headers().authorization || '').replace('Bearer ', '');
    w.calls.push({ at: 'relay', path, auth });
    if (path === '/login/options') return reply(route, { teamLogin: w.teamLogin, setup: w.setup });
    if (path === '/login') {
      w.logins.push(body);
      if (!('id' in body)) return reply(route, { token: `mk1.${Date.now() + 3600000}.${'a'.repeat(64)}`, expiresAt: Date.now() + 3600000, gemini: true });
      const u = w.people.find(x => x.login === body.id && (!x.password || x.password === body.password));
      if (!u && !body.password) return reply(route, { error: '비밀번호를 넣어 주세요. 이름만으로는 처음이거나 초기화한 사람만 들어올 수 있어요.', code: 'need_password' }, 401);
      if (!u) return reply(route, { error: '이름이나 비밀번호가 맞지 않습니다 (4번 더 틀리면 잠시 잠깁니다).' }, 401);
      if (!u.active) return reply(route, { error: '중지된 계정이에요. 관리자에게 물어봐 주세요.', code: 'stopped' }, 403);
      if (u.mustChange && !body.newPassword) return reply(route, { mustChange: true, name: u.name });
      if (body.newPassword) { u.password = body.newPassword; u.mustChange = false; u.ver += 1; }
      return reply(route, { token: tokenOf(u), expiresAt: Date.now() + 3600000, gemini: true, user: view(u) });
    }
    if (path === '/users/bootstrap') {
      if (auth !== 'root-secret') return reply(route, { error: '관리자 비밀번호가 맞지 않습니다.' }, 401);
      w.setup = false;
      w.people.push({ id: '5', login: body.name, name: body.name, password: body.password, role: 'admin', active: true, ver: 1, accounts: [], dailyCredits: null, monthlyCredits: null });
      return reply(route, { user: {} });
    }
    if (path.startsWith('/users/')) {
      const me = byToken(auth);
      if (!me || me.role !== 'admin') return reply(route, { error: '관리자만 할 수 있어요.', code: 'admin_only' }, me ? 403 : 401);
      if (path === '/users/list') return reply(route, { users: w.people.map(view), teamLogin: w.teamLogin });
      w.changes.push({ path, body });
      if (path === '/users/team-login') { w.teamLogin = body.enabled; return reply(route, { teamLogin: w.teamLogin }); }
      if (path === '/users/add') {
        if (w.people.some(u => u.login === body.name)) return reply(route, { error: '이미 있는 이름이에요.' }, 409);
        const u = { id: String(w.people.length + 10), login: body.name, name: body.name, password: body.role === 'admin' ? 'temp-aaaa-bbbb' : '', role: body.role, active: true, ver: 1, mustChange: true, accounts: body.accounts, dailyCredits: body.dailyCredits, monthlyCredits: body.monthlyCredits };
        w.people.push(u);
        return reply(route, { user: view(u), ...(u.password ? { tempPassword: u.password } : {}) });
      }
      const u = w.people.find(x => x.id === body.id);
      if (path === '/users/reset') { Object.assign(u, { password: u.role === 'admin' ? 'temp-cccc-dddd' : '', mustChange: true, ver: u.ver + 1 }); return reply(route, { user: view(u), ...(u.password ? { tempPassword: u.password } : {}) }); }
      const { id, ...change } = body;
      const up = change.role === 'admin' && u.role !== 'admin';
      Object.assign(u, change, up ? { password: 'temp-eeee-ffff', mustChange: true, ver: u.ver + 1 } : {});
      return reply(route, { user: view(u), ...(up ? { tempPassword: u.password } : {}) });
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
  await expect(page.locator('#admGrid')).toBeVisible();
};

test('이름으로 로그인: 틀리면 안내, 맞으면 이름이 보이고 새로고침해도 이어진다. 비밀번호는 브라우저에 남지 않는다', async ({ page }) => {
  const errors = collectErrors(page);
  await blockNetwork(page);
  const w = await world(page);
  await open(page);
  await expect(page.locator('#gateId')).toBeVisible();
  await expect(page.locator('#keyGate input:visible')).toHaveCount(2);
  await expect(page.locator('#keyGate')).not.toContainText('내 키');
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('이름을 넣어');
  await login(page, 'minsu', '');
  await expect(page.locator('#gateMsg')).toContainText('비밀번호를 넣어 주세요');
  await expect(page.locator('#gatePw')).toBeFocused();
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
  expect(w.logins).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('처음이면 이름만 쓰고 들어와 「비밀번호는 무엇으로 하시겠습니까?」에서 정한다', async ({ page }) => {
  await blockNetwork(page);
  const w = await world(page);
  Object.assign(w.people[1], { login: '김민수', password: '', mustChange: true });
  await open(page);
  await expect(page.locator('#gateHint')).toContainText('처음이면 이름만');
  await login(page, '김민수', '');
  await expect(page.locator('#gateSub')).toHaveText('김민수 님, 비밀번호는 무엇으로 하시겠습니까?');
  await expect(page.locator('#gatePw')).toBeHidden();
  await expect(page.locator('#gateNew')).toBeFocused();
  await page.fill('#gateNew', 'short'); await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('8자 이상');
  await page.fill('#gateNew', 'my-new-pass-1'); await page.fill('#gateNew2', 'my-new-pass-2'); await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('서로 달라요');
  await page.fill('#gateNew2', 'my-new-pass-1'); await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(w.logins.at(-1)).toEqual({ id: '김민수', password: '', newPassword: 'my-new-pass-1' });
});

test('비밀번호를 정하는 사이 다른 곳에서 먼저 정했으면 처음 화면으로 돌아가 까닭을 보여 준다', async ({ page }) => {
  await blockNetwork(page);
  const w = await world(page);
  Object.assign(w.people[1], { password: '', mustChange: true });
  await open(page);
  await login(page, 'minsu', '');
  await expect(page.locator('#gateNew')).toBeVisible();
  Object.assign(w.people[1], { password: 'someone-else-1', mustChange: false });
  await page.fill('#gateNew', 'my-new-pass-1'); await page.fill('#gateNew2', 'my-new-pass-1'); await page.click('#gateGo');
  await expect(page.locator('#gatePw')).toBeVisible();
  await expect(page.locator('#gateMsg')).toContainText('비밀번호를 넣어 주세요');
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
  await page.fill('#gateRoot', 'wrong'); await page.fill('#gateId', '새관리자');
  await page.fill('#gateNew', 'boss-pass-22'); await page.fill('#gateNew2', 'boss-pass-22');
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('관리자 비밀번호가 맞지 않습니다');
  await page.fill('#gateRoot', 'root-secret');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#aiConnectState')).toContainText('새관리자 님');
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

const cell = (page, login, name) => page.locator(`#admGrid tr[data-user=${login}]`).getByLabel(name);
const blank = (page, name) => page.locator('#admGrid tr.new').last().getByLabel(name);
const paste = (locator, text) => locator.evaluate((n, t) => { const d = new DataTransfer(); d.setData('text/plain', t); n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, text);
const people = list => list.map(([login, name, more], i) => ({ id: String(i + 1), login, name, password: `${login}-pass-1`, role: 'user', active: true, ver: 1, accounts: [], dailyCredits: null, monthlyCredits: null, ...more }));

test('관리자 화면: 표에서 바로 고치고 한 번에 저장한다 — 바뀐 것만 보내고, 비밀번호는 초기화할 수 있고, 관리자의 임시 비밀번호는 닫을 때까지만 보인다', async ({ page }) => {
  const errors = collectErrors(page);
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  w.people[1].accounts = [TAG1, GONE];
  await openAdmin(page);
  await expect(page.locator('#admSave')).toBeDisabled();
  await expect(page.locator('#admGrid')).toContainText('지금 서버에 없는 계정 (999999)');
  await expect(page.locator('tr[data-user=minsu]')).toContainText('45');   // 이번 달 사용

  // 맨 아래 빈 줄에 쓰면 새 사람이 되고, 빈 줄이 또 생긴다
  await blank(page, '새 사람 이름').fill('<img src=x onerror=__xss=1>');
  await expect(page.locator('#admGrid tr.new')).toHaveCount(2);
  const jiyu = page.locator('#admGrid tr.new').first();
  await expect(jiyu).toContainText('첫 로그인 때 본인이 정해요');
  await jiyu.getByLabel(/2번 tw/).check();
  await jiyu.getByLabel(/하루 한도/).fill('50');
  await cell(page, 'minsu', /2번 tw/).check();
  await cell(page, 'minsu', /한 달 한도/).fill('1,000');
  await expect(page.locator('#admSave')).toHaveText('💾 변경 저장 (2명)');
  await expect(page.locator('#admGrid td.changed')).toHaveCount(5);
  expect(w.changes).toEqual([]);   // 저장 전에는 아무것도 보내지 않는다
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('2명을 저장했어요');
  expect(w.changes).toEqual([
    { path: '/users/update', body: { id: '2', monthlyCredits: 1000, accounts: [TAG1, TAG2, GONE] } },
    { path: '/users/add', body: { name: '<img src=x onerror=__xss=1>', role: 'user', accounts: [TAG2], dailyCredits: 50, monthlyCredits: null } }
  ]);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await expect(page.locator('#admTemp')).toHaveCount(0);   // 보통 사람은 임시 비밀번호가 없다
  await expect(page.locator('#admMsg')).toContainText('이름으로 로그인해서 비밀번호를 정하면');
  await expect(page.locator('#admGrid')).toContainText('첫 로그인을 기다려요');
  await page.click('#admRefresh');
  await expect(page.locator('#admSave')).toBeDisabled();

  // 중지는 한 번 더 묻는다
  await cell(page, 'minsu', /상태/).selectOption('off');
  page.once('dialog', d => d.dismiss());
  await page.click('#admSave');
  expect(w.changes).toHaveLength(2);
  page.on('dialog', d => d.accept());
  await page.click('#admSave');
  await expect(page.locator('tr[data-user=minsu]')).toHaveClass(/off/);
  await expect(page.locator('#admMsg')).toContainText('1명을 저장했어요');
  expect(w.changes.at(-1).body).toEqual({ id: '2', active: false });
  await page.locator('tr[data-user=minsu] [data-act=reset]').click();
  await expect(page.locator('#admMsg')).toContainText('김민수 님의 비밀번호를 초기화했어요');
  await expect(page.locator('tr[data-user=minsu]')).toContainText('첫 로그인을 기다려요');
  // 관리자만 임시 비밀번호를 받는다
  await blank(page, '새 사람 이름').fill('박관리');
  await page.locator('#admGrid tr.new').first().getByLabel('새 사람 역할').selectOption('admin');
  await page.click('#admSave');
  await expect(page.locator('#admTemp')).toContainText('박관리');
  await expect(page.locator('#admTemp')).toContainText('temp-aaaa-bbbb');
  await page.click('#admRefresh');
  await expect(page.locator('#admTemp')).toBeVisible();

  await page.click('#admClose');
  await expect(page.locator('#admin')).toBeHidden();
  expect(await page.evaluate(() => document.getElementById('admin').textContent + JSON.stringify({ ...localStorage }))).not.toContain('temp-');
  await openAdmin(page);
  await expect(page.locator('#admTemp')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('관리자 표: 이름을 바꾸거나 관리자로 올릴 때는 한 번 묻고, 올린 사람의 임시 비밀번호를 보여 준다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  const row = page.locator('tr[data-user=minsu]');
  await row.getByLabel(/이름/).fill('김민수2');
  await row.getByLabel(/역할/).selectOption('admin');
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.click('#admSave');
  expect(asked).toContain('김민수 → 김민수2');
  expect(asked).toContain('관리자로 바꿀까요?');
  expect(w.changes).toEqual([]);
  page.once('dialog', d => d.accept());
  await page.click('#admSave');
  await expect(page.locator('#admTemp')).toContainText('temp-eeee-ffff');
  expect(w.changes).toEqual([{ path: '/users/update', body: { id: '2', name: '김민수2', role: 'admin' } }]);
});

test('관리자 표: 엑셀에서 복사한 칸을 붙여 넣으면 여러 사람이 한 번에 채워진다. 틀린 칸이 있으면 아무것도 보내지 않는다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await paste(blank(page, '새 사람 이름'), '박지유\t사용자\t\tO\t\t100\t2000\r\n이하나\t관리자\t\t\tO\tabc\t\r\n');
  await expect(page.locator('#admGrid tr.new')).toHaveCount(3);
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('빨간 칸을 고쳐 주세요');
  await expect(page.locator('#admGrid td.bad')).toHaveCount(1);
  expect(w.changes).toEqual([]);
  await page.locator('#admGrid td.bad input').fill('');
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('2명을 저장했어요');
  expect(w.changes.map(c => c.body)).toEqual([
    { name: '박지유', role: 'user', accounts: [TAG1], dailyCredits: 100, monthlyCredits: 2000 },
    { name: '이하나', role: 'admin', accounts: [TAG2], dailyCredits: null, monthlyCredits: null }
  ]);
  await expect(page.locator('#admTemp code')).toHaveCount(1);
});

test('관리자 표: 위아래 칸 옮기기 · 칸 되돌리기 · 찾기 · 정렬 · 한꺼번에 배정 · 엑셀로 받기', async ({ page }) => {
  const w = await start(page, { people: people([['boss', '관리자', { role: 'admin' }], ['minsu', '김민수'], ['jiyu', '=박지유'], ['hana', '이하나']]) }, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await cell(page, 'minsu', /하루 한도/).fill('10');
  await cell(page, 'minsu', /하루 한도/).press('Enter');
  await expect(cell(page, 'jiyu', /하루 한도/)).toBeFocused();
  await page.keyboard.type('20');
  await page.keyboard.press('ArrowUp');
  await expect(cell(page, 'minsu', /하루 한도/)).toBeFocused();
  await page.keyboard.press('Escape');   // 그 칸만 되돌리고 창은 그대로
  await expect(cell(page, 'minsu', /하루 한도/)).toHaveValue('');
  await expect(page.locator('#admSave')).toHaveText('💾 변경 저장 (1명)');

  await page.fill('#admFind', '하나');
  await expect(page.locator('tr[data-user=minsu]')).toBeHidden();
  await page.getByRole('button', { name: /^1번 on/ }).click();   // 보이는 사람만
  await page.fill('#admFind', '');
  await expect(cell(page, 'hana', /1번 on/)).toBeChecked();
  await expect(cell(page, 'minsu', /1번 on/)).not.toBeChecked();

  await page.getByRole('button', { name: '이름', exact: true }).click();
  const order = () => page.locator('#admGrid tr[data-user]').evaluateAll(rows => rows.map(r => r.dataset.user));
  expect(await order()).toEqual(['jiyu', 'boss', 'minsu', 'hana']);
  await page.getByRole('button', { name: '이름 ▲' }).click();
  expect(await order()).toEqual(['hana', 'minsu', 'boss', 'jiyu']);
  await expect(cell(page, 'hana', /1번 on/)).toBeChecked();   // 정렬해도 고친 것이 남는다

  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#admSheet')]);
  const text = readFileSync(await file.path(), 'utf8');
  expect(text.charCodeAt(0)).toBe(0xFEFF);
  expect(text).toContain('"이하나","사용자","사용 중","O"');
  expect(text).toContain(`"'=박지유"`);   // 엑셀이 수식으로 읽지 않게

  // 저장하지 않고 닫으려 하면 묻는다
  page.once('dialog', d => d.dismiss());
  await page.click('#admClose');
  await expect(page.locator('#admin')).toBeVisible();
  page.once('dialog', d => d.accept());
  await page.click('#admUndo');
  await expect(page.locator('#admSave')).toBeDisabled();
  expect(w.changes).toEqual([]);
});

test('관리자 표: 일부만 저장되면 나머지 고침은 남고 까닭이 보인다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await cell(page, 'minsu', '김민수 이름').fill('김민수2');
  await blank(page, '새 사람 이름').fill('boss');
  page.once('dialog', d => d.accept());   // 이름을 바꿀까요?
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('1명을 저장했고 1명은 저장하지 못했어요');
  await expect(page.locator('#admMsg')).toContainText('이미 있는 이름이에요');
  await expect(page.locator('#admGrid tr.new').first().getByLabel('새 사람 이름')).toHaveValue('boss');
  await expect(page.locator('#admSave')).toHaveText('💾 변경 저장 (1명)');
  expect(w.people[1].name).toBe('김민수2');
});

test('다른 사람이 「다시 로그인」으로 들어오면 앞 사람의 작업을 비우고, 같은 사람이면 그대로 둔다', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { window.__out = 0; window.addEventListener('seedance:logout', () => { window.__out += 1; }); });
  const again = async (id, pw) => { await page.evaluate(() => window.SeedanceGate.open()); await login(page, id, pw); await expect(page.locator('#keyGate')).toBeHidden(); };
  await again('minsu', 'minsu-pass-1');
  expect(await page.evaluate(() => window.__out)).toBe(0);
  await again('boss', 'boss-pass-1');
  expect(await page.evaluate(() => window.__out)).toBe(1);
  await expect(page.locator('#acAdminBtn')).not.toHaveAttribute('hidden', '');
  // 로그아웃한 뒤 다른 사람이 공용으로 일하다가 자기 이름으로 옮겨 오면, 그 사람의 작업은 지우지 않는다
  await page.evaluate(() => window.SeedanceGate.logout());
  expect(await page.evaluate(() => window.__out)).toBe(2);
  await login(page, 'minsu', 'minsu-pass-1');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(await page.evaluate(() => window.__out)).toBe(2);
  // 로그아웃하지 않고 공용으로 바꿔 들어오면 앞 사람의 작업을 비운다. 공용에서 자기 이름으로 옮기는 것은 그대로
  await page.evaluate(() => window.SeedanceGate.open());
  await page.click('#gateTeam');
  await page.fill('#gatePw', 'team-pass-1'); await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(await page.evaluate(() => window.__out)).toBe(3);
  await again('boss', 'boss-pass-1');
  expect(await page.evaluate(() => window.__out)).toBe(3);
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
  await expect(page.locator('#admTotals')).toContainText('김민수');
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
  await expect(page.locator('#admin')).toContainText('계정 목록을 불러오지 못했어요');
  await cell(page, 'minsu', '김민수 이름').fill('김민수2');
  page.once('dialog', d => d.accept());   // 이름을 바꿀까요?
  await page.click('#admSave');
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
    await expect(page.locator('#admGrid')).toBeVisible();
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
