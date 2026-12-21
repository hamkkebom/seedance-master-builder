import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, MAKER_FILE, chooseSeedance } from './helpers.js';

/* 사람별 계정: 이름으로 로그인 · 첫 비밀번호 정하기 · 크레딧이 있는 사람만 만들기 · 관리자 화면.
   권한은 서버가 정한다 (server/test/users.test.mjs · supabase/test/users.test.mjs) — 여기서는 화면이 서버의 답을 제대로 쓰는지 본다.
   진짜 서버는 부르지 않는다 (가짜 응답) */
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TAG1 = '1'.repeat(16), TAG2 = '2'.repeat(16), GONE = '9'.repeat(16);
const RESET = Date.now() + 14.5 * 86400000;   // 다음 초기화
const tokenOf = u => `mk2.${u.id}.${u.ver}.9999999999999.${'d'.repeat(64)}`;
const SLOTS = [
  { id: 'main', number: 1, tag: TAG1, account: 'on***@example.com', credits: 4000, signedIn: true, ok: true },
  { id: 'slot-2', number: 2, tag: TAG2, account: 'tw***@example.com', credits: 900, signedIn: true, ok: true }
];

test.beforeEach(({ page }) => chooseSeedance(page));

/* 두 서버를 흉내 낸다: 사람 · 크레딧 · 중지를 요청마다 본다 */
async function world(page, opts = {}) {
  const w = {
    calls: [], logins: [], changes: [], generated: [], teamLogin: opts.teamLogin !== false, signup: !!opts.signup, adminDown: false,
    people: opts.people || [
      { id: '1', login: 'boss', name: '마스터', password: 'boss-pass-1', role: 'master', active: true, ver: 1, dailyCredits: null, monthlyCredits: null, extraCredits: 0 },
      { id: '2', login: 'minsu', name: '김민수', password: 'minsu-pass-1', role: 'trainee', active: true, ver: 1, dailyCredits: 100, monthlyCredits: 1000, extraCredits: 500 }
    ]
  };
  const view = u => ({ id: u.id, login: u.login, name: u.name, role: u.role, active: u.active, password: u.mustChange ? 'waiting' : 'set', selfSignup: !!u.selfSignup, dailyCredits: u.dailyCredits, monthlyCredits: u.monthlyCredits, extraCredits: u.extraCredits || 0, onlyAccounts: u.onlyAccounts || [], lastLoginAt: null });
  const byToken = t => w.people.find(u => u.active && tokenOf(u) === t);
  const reply = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  await page.route(`${PROXY}/**`, async route => {
    const req = route.request(), path = new URL(req.url()).pathname.split('/seedance-maker')[1];
    const body = JSON.parse(req.postData() || '{}'), auth = (req.headers().authorization || '').replace('Bearer ', '');
    w.calls.push({ at: 'relay', path, auth });
    if (path === '/login/options') return reply(route, { teamLogin: w.teamLogin, signup: w.signup });
    if (path === '/login') {
      w.logins.push(body);
      if (!('id' in body)) return reply(route, { token: `mk1.${Date.now() + 3600000}.${'a'.repeat(64)}`, expiresAt: Date.now() + 3600000, gemini: true });
      const u = w.people.find(x => x.login === body.id && (x.password ? x.password === body.password : x.role !== 'master' || body.password === 'server-root-pass'));
      if (w.signup && !w.people.some(x => x.login === body.id)) {
        if (!body.newPassword) return reply(route, { mustChange: true, signup: true, name: body.id });
        const made = { id: String(w.people.length + 10), login: body.id, name: body.id, password: body.newPassword, role: 'trainee', active: true, ver: 1, dailyCredits: null, monthlyCredits: 0 };
        w.people.push(made);
        return reply(route, { token: tokenOf(made), expiresAt: Date.now() + 3600000, gemini: true, user: view(made) });
      }
      if (!u && !body.password) return reply(route, { error: '비밀번호를 넣어 주세요. 이름만으로는 처음이거나 초기화한 사람만 들어올 수 있어요.', code: 'need_password' }, 401);
      if (!u) return reply(route, { error: '이름이나 비밀번호가 맞지 않습니다 (4번 더 틀리면 잠시 잠깁니다).' }, 401);
      if (!u.active) return reply(route, { error: '중지된 계정이에요. 마스터에게 물어봐 주세요.', code: 'stopped' }, 403);
      if (u.mustChange && !body.newPassword) return reply(route, { mustChange: true, name: u.name });
      if (body.newPassword) { u.password = body.newPassword; u.mustChange = false; u.ver += 1; }
      return reply(route, { token: tokenOf(u), expiresAt: Date.now() + 3600000, gemini: true, user: view(u) });
    }
    if (path.startsWith('/users/')) {
      const me = byToken(auth);
      if (!me || me.role !== 'master') return reply(route, { error: '마스터만 할 수 있어요.', code: 'admin_only' }, me ? 403 : 401);
      if (path === '/users/list') return reply(route, { users: w.people.map(view), teamLogin: w.teamLogin, signup: w.signup, resetAt: RESET });
      w.changes.push({ path, body });
      if (path === '/users/signup') { w.signup = body.enabled; return reply(route, { signup: w.signup }); }
      if (path === '/users/team-login') { w.teamLogin = body.enabled; return reply(route, { teamLogin: w.teamLogin }); }
      if (path === '/users/add') {
        if (w.people.some(u => u.login === body.name)) return reply(route, { error: '이미 있는 이름이에요.' }, 409);
        const u = { id: String(w.people.length + 10), login: body.name, name: body.name, password: '', role: body.role, active: true, ver: 1, mustChange: true, dailyCredits: body.dailyCredits, monthlyCredits: body.monthlyCredits, extraCredits: body.extraCredits, onlyAccounts: body.onlyAccounts };
        w.people.push(u);
        return reply(route, { user: view(u) });
      }
      const u = w.people.find(x => x.id === body.id);
      if (path === '/users/reset') { Object.assign(u, { password: '', mustChange: true, ver: u.ver + 1 }); return reply(route, { user: view(u) }); }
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
    const mine = u && (u.monthlyCredits === null || u.monthlyCredits + (u.extraCredits || 0) > 0) ? SLOTS.filter(s => !(w.gone || []).includes(s.tag) && (!(u.onlyAccounts || []).length || u.onlyAccounts.includes(s.tag))).map(s => ({ ...s, credits: (w.left || {})[s.id] ?? s.credits, ...((w.closed || []).includes(s.id) ? { ok: false, signedIn: false, credits: null, problem: 'hf_login' } : {}) })) : [];
    const no = (status, code, error) => reply(route, { error, code }, status);
    if (path === '/health') return reply(route, { ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: ['video', 'board', 'board-ref', 'user-accounts', 'happy-wan', 'accounts'], cli: true, ready: mine.length > 0, notice: mine.length ? '' : '아직 쓸 수 있는 크레딧이 없어요.', paired: !!u, auth: u ? 'ok' : 'invalid' });
    if (!u) return no(401, 'pass_invalid', '로그인 정보가 더는 맞지 않아요. 다시 로그인해 주세요.');
    if (path.startsWith('/admin/')) {
      if (u.role !== 'master') return no(403, 'admin_only', '마스터만 볼 수 있어요.');
      if (w.adminDown) return no(503, 'hf_unreachable', '지금은 볼 수 없어요.');
      if (path === '/admin/accounts') return reply(route, { items: SLOTS });
      const month = url.searchParams.get('month') || '2026-12';
      return reply(route, month !== '2026-12' ? { month, total: 0, totals: [], rows: [] } : { month, total: 2,
        totals: [{ user: '2', login: 'minsu', account: TAG1, count: 1, credits: 45, unpriced: 0 }, { user: '', login: '', account: TAG2, count: 1, credits: 0, unpriced: 1 }],
        rows: [{ at: Date.parse('2026-12-16T03:00:00Z'), user: '2', login: 'minsu', account: TAG1, kind: 'video', model: 'seedance_2_5', seconds: 5, credits: 45, result: 'made', job: 'a' },
          { at: Date.parse('2026-12-15T03:00:00Z'), user: '', login: '', account: TAG2, kind: 'board', model: 'x', seconds: 0, credits: null, result: 'unknown', job: '' }] });
    }
    if (path === '/accounts') return reply(route, { items: mine.map(({ tag, number, ...s }) => s), active: (mine[0] || { id: '' }).id, max: mine.length, personal: true });
    if (path === '/accounts/select') { if (w.holdSelect) await w.holdSelect; return reply(route, { ok: true, active: JSON.parse(req.postData()).id }); }   // holdSelect: 답을 늦게 보내는 시험
    if (!mine.length) return no(403, 'account_none', '아직 쓸 수 있는 크레딧이 없어요. 마스터에게 크레딧을 넣어 달라고 해 주세요.');
    const slot = wanted ? mine.find(s => s.id === wanted) : mine[0];
    if (!slot) return no(403, 'account_not_yours', '이 Higgsfield 계정은 쓸 수 없어요.');
    if (path === '/account') return reply(route, { signedIn: true, credits: slot.credits, account: slot.account, locked: true, lockedAccount: slot.account, accountOk: true, activeAccount: slot.id, accountCount: mine.length, usedToday: 1, dailyLimit: 30, me: { login: u.login, today: 45, month: 300, dailyCredits: u.dailyCredits, monthlyCredits: u.monthlyCredits, extraCredits: u.extraCredits || 0, resetAt: RESET } });
    if (path === '/list' && w.made) return reply(route, { items: w.made.filter(x => x.by === u.login || (u.role === 'master' && url.searchParams.get('all') === '1')).map(({ by, ...x }) => ({ ...x, mine: by === u.login })).slice(0, Number(url.searchParams.get('size')) || 100), ...(w.made.filter(x => x.by === u.login).length > (Number(url.searchParams.get('size')) || 100) ? { more: true } : {}), usedToday: 1, dailyLimit: 30 });
    if (path === '/list' || path === '/storyboard/list') return reply(route, { items: [], usedToday: 1, dailyLimit: 30 });
    if (path === '/cost') return reply(route, { credits: 45 });
    if (path === '/generate' && (w.refuse || {})[slot.id]) { w.refused = (w.refused || []).concat(slot.id); return no(...w.refuse[slot.id]); }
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
  await page.click('#hdUser');
  await page.click('#hdMe [data-hd=admin]');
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
  await page.click('#hdUser');
  await expect(page.locator('#hdMe [data-hd=logout]')).toBeVisible();
  await expect(page.locator('#hdMe [data-hd=admin]')).toHaveCount(0);
  await page.keyboard.press('Escape');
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
  await page.click('#hdUser');
  await expect(page.locator('#hdMe [data-hd=logout]')).toBeVisible();
  await expect(page.locator('#hdMe [data-hd=admin]')).toHaveCount(0);
  await page.keyboard.press('Escape');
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

test('처음 온 사람은 이름을 넣으면 바로 가입한다. 이름을 잘못 썼으면 되돌아갈 수 있다', async ({ page }) => {
  const errors = collectErrors(page);
  await blockNetwork(page);
  const w = await world(page, { signup: true });
  await open(page);
  await expect(page.locator('#gateHint')).toContainText('바로 가입돼요');
  await login(page, '이하니', '');
  await expect(page.locator('#gateSub')).toHaveText('이하니 님, 비밀번호는 무엇으로 하시겠습니까?');
  await expect(page.locator('#gateHint')).toContainText('처음 보는 이름이에요');
  await page.click('#gateUser');   // 이름 다시 쓰기
  await expect(page.locator('#gateId')).toBeVisible();
  expect(w.people).toHaveLength(2);
  await login(page, '이하나', '');
  await expect(page.locator('#gateGo')).toContainText('가입하고 들어가기');
  await page.fill('#gateNew', 'my-new-pass-1'); await page.fill('#gateNew2', 'my-new-pass-1'); await page.click('#gateGo');
  await expect(page.locator('#gateDoneText')).toHaveText('이하나 님, 가입했어요');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(w.people.map(u => u.name)).toEqual(['마스터', '김민수', '이하나']);
  await page.click('#hdUser');
  await expect(page.locator('#hdMe')).toContainText('마스터에게 크레딧을 넣어 달라고');
  expect(errors).toEqual([]);
});

test('마스터는 설정에서 바로 가입을 끄고 켠다', async ({ page }) => {
  const w = await start(page, { signup: true }, ['boss', 'boss-pass-1']);
  w.people[1].selfSignup = true;
  await openAdmin(page);
  await expect(page.locator('#admGrid tr[data-user=minsu]')).toContainText('직접 가입');
  await page.click('#admTabSet');
  await expect(page.locator('#admSignup')).toContainText('켜져 있음');
  await page.click('#admSignupBtn');
  await expect(page.locator('#admSignup')).toContainText('꺼져 있음');
  expect(w.changes).toEqual([{ path: '/users/signup', body: { enabled: false } }]);
});

test('마스터의 첫 로그인: 이름만으로는 안 되고, 서버의 관리자 비밀번호를 함께 넣어야 비밀번호를 정한다', async ({ page }) => {
  await blockNetwork(page);
  const w = await world(page);
  Object.assign(w.people[0], { login: '홍길동', name: '홍길동', password: '', mustChange: true });
  await open(page);
  await login(page, '홍길동', '');
  await expect(page.locator('#gateMsg')).toContainText('비밀번호를 넣어 주세요');
  await login(page, '홍길동', 'server-root-pass');
  await expect(page.locator('#gateSub')).toHaveText('홍길동 님, 비밀번호는 무엇으로 하시겠습니까?');
  await page.fill('#gateNew', 'my-new-pass-1'); await page.fill('#gateNew2', 'my-new-pass-1'); await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await openAdmin(page);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('server-root-pass');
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

test('공용 비밀번호는 켜져 있을 때만 나오고, 로그인 화면에서 마스터를 만드는 길은 없다', async ({ page }) => {
  await blockNetwork(page);
  const w = await world(page, { teamLogin: false });
  await open(page);
  await expect.poll(() => w.calls.filter(c => c.path === '/login/options').length).toBe(1);
  await expect(page.locator('#gateTeam')).toBeHidden();

  w.teamLogin = true;
  await page.reload();
  await expect(page.locator('#gateTeam')).toBeVisible();
  await expect(page.locator('#keyGate')).not.toContainText('만들기');
  await expect(page.locator('#keyGate button:visible')).toHaveText([/로그인/, '공용 비밀번호로 로그인']);
});

test('쓸 계정: 크레딧이 가장 많이 남은 계정을 저절로 고르고, 바꿀 수 있으며, 고른 계정이 사라지면 남은 것으로 옮긴다', async ({ page }) => {
  const w = await start(page);
  await page.click('#aiTabResults');
  const box = page.locator('#hfHelper'), sel = page.locator('#hfAccountSel');
  await expect(box).toContainText('내가 쓴 크레딧 오늘 45/100');
  await expect(box).toContainText('이번 달 300/1,500');
  await expect(box).not.toContainText('팀 전체');
  await expect(sel.locator('option')).toHaveText([/on\*\*\*/, /tw\*\*\*/]);
  await expect(sel).toHaveValue('main');
  await sel.selectOption('slot-2');
  await expect(page.locator('#toastMsg')).toHaveText('👤 쓸 계정을 바꿨어요');   // 서버 답까지 기다린다 — tw***·slot-2 는 고르자마자 이미 보여서 기다려 주지 않는다 (CI 에서 가끔 main 으로 만들었다)
  await expect(box).toContainText('tw***@example.com');
  await expect(sel).toHaveValue('slot-2');
  await page.evaluate(() => window.SeedanceHFApi.call('/generate', { method: 'POST', body: '{}' }));
  expect(w.generated).toEqual([{ who: 'minsu', slot: 'slot-2', wanted: 'slot-2' }]);

  /* 콘티 탭도 같은 계정으로 */
  await page.click('#aiTabBoard');
  await expect.poll(() => w.calls.filter(c => c.path === '/storyboard/list').map(c => c.wanted)).toContain('slot-2');

  /* 새로고침해도 고른 그대로 → 그 계정이 서버에서 빠지면 남은 계정으로 */
  await page.reload();
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  await expect(sel).toHaveValue('slot-2');
  w.gone = [TAG2];
  w.left = { main: 10 };
  await page.evaluate(() => window.SeedanceHFApi.reload());
  await expect(sel.locator('option')).toHaveText([/on\*\*\*/]);
  await page.evaluate(() => window.SeedanceHFApi.call('/generate', { method: 'POST', body: '{}' }));
  expect(w.generated.at(-1)).toEqual({ who: 'minsu', slot: 'main', wanted: 'main' });
  /* 처음 고를 때는 순서가 아니라 남은 크레딧으로 */
  w.gone = [];
  await page.evaluate(() => window.SeedanceGate.logout());
  await login(page, 'boss', 'boss-pass-1');
  await expect(sel).toHaveValue('slot-2');
});

test('만든 영상: 내가 만든 것만 보이고, 마스터만 「모두가 만든 것 보기」로 바꿀 수 있다. 다른 사람이 들어오면 꺼진다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  const made = (id, by) => ({ id, by, status: 'completed', job_type: 'seedance_2_5', created_at: '2026-12-16T03:00:00Z', params: {}, prompt: `${by}의 영상` });
  w.made = [made('a', 'boss'), made('b', 'minsu')];
  await page.click('#aiTabResults');
  await page.evaluate(() => window.SeedanceHFApi.reload());
  const list = page.locator('#hfList'), box = page.locator('#hfHelper');
  await expect(list.locator('.hf-card')).toHaveCount(1);
  await expect(list).toContainText('boss의 영상');
  await expect(box).toContainText('내가 만든 영상만 보여요');
  await expect(list).not.toContainText('내가 만듦');
  await page.click('#hfAllMakers');
  await expect(list.locator('.hf-card')).toHaveCount(2);
  await expect(list.locator('.hf-mine-badge')).toHaveCount(1);
  await expect(page.locator('#hfAllMakers')).toHaveText('🙋 내가 만든 것만 보기');
  await page.evaluate(() => window.SeedanceGate.logout());
  w.calls.length = 0;
  await login(page, 'minsu', 'minsu-pass-1');
  await expect(list).toContainText('minsu의 영상');
  await expect(list.locator('.hf-card')).toHaveCount(1);
  await expect(page.locator('#hfAllMakers')).toHaveCount(0);
});

test('만든 영상: 100개가 넘으면 「더 보기」로 100개씩 이어서 보인다. 실패하면 받아 둔 것은 그대로 두고 다시 누를 수 있다', async ({ page }) => {
  const w = await start(page);
  w.made = Array.from({ length: 230 }, (_, i) => ({ id: `v${i}`, by: 'minsu', status: 'failed', job_type: 'seedance_2_5', created_at: '2026-12-16T03:00:00Z', params: {}, prompt: `영상 ${i}` }));
  const cards = page.locator('#hfList .hf-card'), more = page.locator('#hfMore');
  await page.evaluate(() => window.SeedanceHFApi.reload());
  await expect(cards).toHaveCount(100);
  let fail = true;
  await page.route('**/list?size=200', route => (fail ? route.abort() : route.fallback()));
  await page.evaluate(() => document.getElementById('hfMore').click());
  await expect(more).toContainText('다시 해 보세요');
  await expect(cards).toHaveCount(100);
  fail = false;
  await page.evaluate(() => document.getElementById('hfMore').click());
  await expect(cards).toHaveCount(200);
  await expect(more).toContainText('더 보기');
  await page.evaluate(() => document.getElementById('hfMore').click());
  await expect(cards).toHaveCount(230);
  await expect(more).toHaveText('');
});

test('고른 계정이 막히면 다른 계정으로 넘어가 만든다. 접수됐는지 모르면 넘어가지 않고, 갈 곳이 없으면 처음 까닭을 알린다', async ({ page }) => {
  const w = await start(page), sel = page.locator('#hfAccountSel');
  await page.click('#aiTabResults');
  await expect(sel).toHaveValue('main');
  const make = () => page.evaluate(() => window.SeedanceHFApi.call('/generate', { method: 'POST', body: '{}' }, { long: true, requestId: 'same-request-01' }).then(r => r.id, e => e.code));
  const left = () => page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('seedanceHfAccount.')).map(k => sessionStorage.getItem(k))[0]);

  w.refuse = { main: [504, 'unknown_state', '접수됐는지 확인하지 못했어요.'] };
  expect(await make()).toBe('unknown_state');
  expect([w.refused, w.generated, await left()]).toEqual([['main'], [], 'main']);   // 두 번 만들지 않는다
  w.refuse = { main: [429, 'user_limit_month', '이번 달 한도를 넘어요.'] };
  expect(await make()).toBe('user_limit_month');
  expect(w.generated).toEqual([]);   // 내 한도는 계정을 바꿔도 같다

  w.refuse = { main: [402, 'hf_credits', '크레딧이 부족해요.'] };
  expect(await make()).toBe('job-1');
  expect(w.generated).toEqual([{ who: 'minsu', slot: 'slot-2', wanted: 'slot-2' }]);
  await expect(page.locator('body')).toContainText('tw***@example.com 계정으로 바꿨어요');
  expect(await left()).toBe('slot-2');

  w.refuse = { 'slot-2': [402, 'hf_credits', '2번도 부족해요.'], main: [409, 'draft_other_account', '이 초안은 다른 계정'] };
  expect(await make()).toBe('hf_credits');
  expect(await left()).toBe('slot-2');   // 처음 자리로
  w.refuse = { 'slot-2': [409, 'draft_other_account', '이 초안은 다른 계정으로 만들었어요.'] };
  expect(await make()).toBe('job-1');   // 초안을 만든 계정을 찾아간다
  expect(w.generated.at(-1).slot).toBe('main');
  expect(await left()).toBe('slot-2');   // 고른 계정은 그대로
  /* 같이 보낸 두 요청이 함께 막혀도 둘 다 넘어간다 */
  w.refuse = { 'slot-2': [503, 'hf_login', '로그인이 풀렸어요.'] };
  expect(await Promise.all([make(), make()])).toEqual(['job-1', 'job-1']);
  expect(await left()).toBe('main');

  /* 로그인이 풀린 계정은 새로고침만 해도 다른 계정으로 */
  w.refuse = {}; w.closed = ['main'];
  await page.evaluate(() => window.SeedanceHFApi.reload());
  await expect(sel).toHaveValue('slot-2');
});

test('콘티 그림 요청(/storyboard)도 고른 계정이 막히면 다른 계정으로 넘어간다', async ({ page }) => {
  const w = await start(page);
  await page.click('#aiTabResults');
  await expect(page.locator('#hfAccountSel')).toHaveValue('main');
  await page.click('#aiTabBoard');
  let first = true;
  await page.route('**/storyboard', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const slot = route.request().headers()['x-maker-account'];
    (w.boards = w.boards || []).push(slot);
    const bad = first; first = false;
    return route.fulfill({ status: bad ? 503 : 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(bad ? { code: 'hf_login', error: '로그인이 풀렸어요.' } : { id: 'b1', status: 'queued' }) });
  });
  expect(await page.evaluate(() => typeof window.SeedanceHFApi.elsewhere)).toBe('function');
  await page.evaluate(() => window.SeedanceHFApi.call('/storyboard', { method: 'POST', body: '{}' }));
  expect(w.boards).toEqual(['main', 'slot-2']);
});

test('크레딧이 없으면 까닭이 보이고, 중지되면 다시 로그인으로 간다. 다른 탭은 그대로 쓴다', async ({ page }) => {
  const w = await start(page, { people: people([['boss', '이하나', { monthlyCredits: 0 }]]) }, ['boss', 'boss-pass-1']);
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('아직 쓸 수 있는 크레딧이 없어요');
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
  w.people.push({ id: '3', login: 'jiyu', name: '이지유', password: 'jiyu-pass-1', role: 'trainee', active: true, ver: 1, dailyCredits: null, monthlyCredits: 10 });
  await page.click('#aiTabResults');
  await page.locator('#hfAccountSel').selectOption('slot-2');
  await expect(page.locator('#toastMsg')).toHaveText('👤 쓸 계정을 바꿨어요');   // 앞 사람이 정말 바꾼 뒤에 나간다
  await expect(page.locator('#hfHelper')).toContainText('900');
  await page.evaluate(() => window.SeedanceGate.logout());
  w.calls.length = 0;
  await login(page, 'jiyu', 'jiyu-pass-1');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#hfHelper')).toContainText('on***@example.com');
  expect(w.calls.filter(c => c.at === 'video' && c.wanted === 'slot-2')).toEqual([]);
});

test('계정을 바꾸는 답이 늦게 와도, 그사이 들어온 다음 사람의 계정으로 기억하지 않는다', async ({ page }) => {
  const w = await start(page);
  w.people.push({ id: '3', login: 'jiyu', name: '이지유', password: 'jiyu-pass-1', role: 'trainee', active: true, ver: 1, dailyCredits: null, monthlyCredits: 10 });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfAccountSel')).toHaveValue('main');
  let release;
  w.holdSelect = new Promise(r => { release = r; });
  await page.locator('#hfAccountSel').selectOption('slot-2');
  await expect.poll(() => w.calls.some(c => c.path === '/accounts/select')).toBe(true);   // 앞 사람의 요청은 나갔고 답은 아직
  await page.evaluate(() => window.SeedanceGate.logout());
  await login(page, 'jiyu', 'jiyu-pass-1');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#hfHelper')).toContainText('on***@example.com');
  w.calls.length = 0;
  release();   // 이제 앞 사람의 답이 온다 → 화면은 목록을 다시 묻는다
  await expect.poll(() => w.calls.some(c => c.path === '/account')).toBe(true);
  expect(w.calls.filter(c => c.at === 'video' && c.wanted === 'slot-2')).toEqual([]);
  await expect(page.locator('#toastMsg')).not.toHaveText('👤 쓸 계정을 바꿨어요');
  await page.evaluate(() => window.SeedanceHFApi.call('/generate', { method: 'POST', body: '{}' }));
  expect(w.generated).toEqual([{ who: 'jiyu', slot: 'main', wanted: 'main' }]);
});

const dots = async (page, login, act) => { await page.locator(`tr[data-user=${login}] [data-act=more]`).click(); await page.locator(`#admMenu [data-act=${act}]`).click(); };   // 줄 끝의 「⋯」
const cell = (page, login, name) => page.locator(`#admGrid tr[data-user=${login}]`).getByLabel(name);
const blank = (page, name) => page.locator('#admGrid tr.new').last().getByLabel(name);
const addPerson = async page => { await page.click('#admAdd'); await expect(blank(page, '새 사람 이름')).toBeFocused(); };
const paste = (locator, text) => locator.evaluate((n, t) => { const d = new DataTransfer(); d.setData('text/plain', t); n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, text);
const people = list => list.map(([login, name, more], i) => ({ id: String(i + 1), login, name, password: `${login}-pass-1`, role: 'trainee', active: true, ver: 1, dailyCredits: null, monthlyCredits: null, extraCredits: 0, ...more }));

test('관리자 화면: 표에서 바로 고치고 한 번에 저장한다 — 바뀐 것만 보내고, 비밀번호를 초기화할 수 있다', async ({ page }) => {
  const errors = collectErrors(page);
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await expect(page.locator('#admSaveBar')).toBeHidden();   // 고친 것이 있을 때만 나온다
  await expect(page.locator('#admCredit')).toContainText('15일 뒤');   // 다음 초기화
  await expect(page.locator('#admCredit')).toContainText('1번 on***@example.com 4,000');
  await expect(page.locator('tr[data-user=minsu] .adm-used')).toContainText('45 / 1,500');   // 한 달 1,000 + 추가 500
  await expect(page.locator('tr[data-user=minsu] .adm-used')).toContainText('1,455 남음');
  await expect(page.locator('tr[data-user=boss] .adm-used')).toContainText('제한 없음');

  // 「사람 추가」로 새 줄을 만든다. 비어 있는 새 줄이 있으면 또 만들지 않는다
  await addPerson(page);
  await page.click('#admAdd');
  await expect(page.locator('#admGrid tr.new')).toHaveCount(1);
  await blank(page, '새 사람 이름').fill('<img src=x onerror=__xss=1>');
  const jiyu = page.locator('#admGrid tr.new').first();
  await expect(jiyu).toContainText('첫 로그인 때 비밀번호를 정해요');
  await jiyu.getByLabel(/하루 한도/).fill('50');
  await cell(page, 'minsu', /이번 달 추가/).fill('700');
  await cell(page, 'minsu', /한 달 크레딧/).fill('2,000');
  await expect(page.locator('#admSaveBar')).toContainText('고친 사람 2명');
  await expect(page.locator('#admGrid td.changed')).toHaveCount(4);
  expect(w.changes).toEqual([]);   // 저장 전에는 아무것도 보내지 않는다
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('2명을 저장했어요');
  expect(w.changes).toEqual([
    { path: '/users/update', body: { id: '2', monthlyCredits: 2000, extraCredits: 700 } },
    { path: '/users/add', body: { name: '<img src=x onerror=__xss=1>', role: 'trainee', dailyCredits: 50, monthlyCredits: 0, extraCredits: 0, onlyAccounts: [] } }
  ]);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  await expect(page.locator('#admMsg')).toContainText('이름으로 로그인해서 비밀번호를 정하면');
  await expect(page.locator('#admGrid')).toContainText('첫 로그인 전');
  await page.click('#admRefresh');
  await expect(page.locator('#admSaveBar')).toBeHidden();

  // 중지는 한 번 더 묻는다
  await dots(page, 'minsu', 'stop');
  await expect(page.locator('tr[data-user=minsu]')).toContainText('⛔ 중지');
  page.once('dialog', d => d.dismiss());
  await page.click('#admSave');
  expect(w.changes).toHaveLength(2);
  page.on('dialog', d => d.accept());
  await page.click('#admSave');
  await expect(page.locator('tr[data-user=minsu]')).toHaveClass(/off/);
  await expect(page.locator('#admMsg')).toContainText('1명을 저장했어요');
  expect(w.changes.at(-1).body).toEqual({ id: '2', active: false });
  await dots(page, 'minsu', 'reset');
  await expect(page.locator('#admMsg')).toContainText('김민수 님의 비밀번호를 초기화했어요');
  await dots(page, 'minsu', 'stop');   // 다시 쓰게 하면 첫 로그인을 기다린다
  await expect(page.locator('tr[data-user=minsu]')).toContainText('첫 로그인 전');
  expect(errors).toEqual([]);
});

test('관리자 표: 팀을 고르고 팀별로 본다. 마스터는 바꿀 수도 만들 수도 없다. 이름을 바꿀 때는 한 번 묻는다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await expect(page.locator('tr[data-user=boss]')).toContainText('⭐ 마스터');
  await expect(page.locator('tr[data-user=boss] select')).toHaveCount(0);
  await page.locator('tr[data-user=boss] [data-act=more]').click();
  await expect(page.locator('#admMenu button')).toHaveText(['🔑 비밀번호 초기화']);   // 마스터는 중지할 수 없다
  await page.keyboard.press('Escape');   // 메뉴만 닫힌다
  await expect(page.locator('#admMenu')).toHaveCount(0);
  await expect(page.locator('#admin')).toBeVisible();
  await addPerson(page);
  await expect(blank(page, '새 사람 팀').locator('option')).toHaveText(['관리팀', '교육생']);
  await expect(page.locator('#admin [data-team]')).toHaveText(['모두', '관리팀 0', '교육생 1']);
  await page.click('#admin [data-team=trainee]');
  await expect(page.locator('tr[data-user=boss]')).toBeHidden();
  await expect(page.locator('tr[data-user=minsu]')).toBeVisible();

  await cell(page, 'minsu', '김민수 이름').fill('김민수2');
  await cell(page, 'minsu', '김민수 팀').selectOption('staff');
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.click('#admSave');
  expect(asked).toContain('김민수 → 김민수2');
  expect(w.changes).toEqual([]);
  page.once('dialog', d => d.accept());
  await page.click('#admSave');
  await expect(page.locator('#admin [data-team]')).toHaveText(['모두', '관리팀 1', '교육생 0']);
  expect(w.changes).toEqual([{ path: '/users/update', body: { id: '2', name: '김민수2', role: 'staff' } }]);
});

test('관리자 표: 엑셀에서 복사한 칸을 붙여 넣으면 여러 사람이 한 번에 채워진다. 틀린 칸이 있으면 아무것도 보내지 않는다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await addPerson(page);
  await paste(blank(page, '새 사람 이름'), '박지유\t교육생\t2,000\t100\r\n이하나\t관리팀\tabc\t\r\n최도윤\t없는팀\t\r\n');
  await expect(page.locator('#admGrid tr.new')).toHaveCount(3);
  await expect(page.locator('#admMsg')).toContainText('넣을 수 없는 칸 1개');   // 없는 팀
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('빨간 칸을 고쳐 주세요');
  await expect(page.locator('#admGrid td.bad')).toHaveCount(1);
  expect(w.changes).toEqual([]);
  await page.locator('#admGrid td.bad input').fill('');
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.accept(); });   // 비우면 제한 없음이라 한 번 묻는다
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('3명을 저장했어요');
  expect(w.changes.map(c => c.body)).toEqual([
    { name: '박지유', role: 'trainee', dailyCredits: null, monthlyCredits: 2000, extraCredits: 100, onlyAccounts: [] },
    { name: '이하나', role: 'staff', dailyCredits: null, monthlyCredits: null, extraCredits: 0, onlyAccounts: [] },
    { name: '최도윤', role: 'trainee', dailyCredits: null, monthlyCredits: 0, extraCredits: 0, onlyAccounts: [] }
  ]);
  expect(asked).toContain('이하나 님은 한 달 크레딧이 비어');
});

test('관리자 표: 붙여 넣을 때 빈 크레딧 칸은 그대로 둔다 (제한 없음이 되지 않게)', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await paste(cell(page, 'minsu', '김민수 이름'), '김민수\t교육생\t\t\t45\t70');
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('1명을 저장했어요');
  expect(w.changes.at(-1).body).toEqual({ id: '2', dailyCredits: 70 });
});

test('관리자 표: 위아래 칸 옮기기 · 칸 되돌리기 · 찾기 · 정렬 · 엑셀로 받기', async ({ page }) => {
  const w = await start(page, { people: people([['boss', '마스터', { role: 'master' }], ['minsu', '김민수'], ['jiyu', '=박지유'], ['hana', '이하나', { role: 'staff' }]]) }, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await cell(page, 'minsu', /하루 한도/).fill('10');
  await cell(page, 'minsu', /하루 한도/).press('Enter');
  await expect(cell(page, 'jiyu', /하루 한도/)).toBeFocused();
  await page.keyboard.type('20');
  await page.keyboard.press('ArrowUp');
  await expect(cell(page, 'minsu', /하루 한도/)).toBeFocused();
  await page.keyboard.press('Escape');   // 그 칸만 되돌리고 창은 그대로
  await expect(cell(page, 'minsu', /하루 한도/)).toHaveValue('');
  await expect(page.locator('#admSaveBar')).toContainText('고친 사람 1명');

  await page.fill('#admFind', '하나');
  await expect(page.locator('tr[data-user=minsu]')).toBeHidden();
  await cell(page, 'hana', /이번 달 추가/).fill('30');
  await page.fill('#admFind', '');

  await page.getByRole('button', { name: '이름', exact: true }).click();
  const order = () => page.locator('#admGrid tr[data-user]').evaluateAll(rows => rows.map(r => r.dataset.user));
  expect(await order()).toEqual(['jiyu', 'minsu', 'boss', 'hana']);
  await page.getByRole('button', { name: '이름 ▲' }).click();
  expect(await order()).toEqual(['hana', 'boss', 'minsu', 'jiyu']);
  await expect(cell(page, 'hana', /이번 달 추가/)).toHaveValue('30');   // 정렬해도 고친 것이 남는다

  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#admSheet')]);
  const text = readFileSync(await file.path(), 'utf8');
  expect(text.charCodeAt(0)).toBe(0xFEFF);
  expect(text).toContain('"이하나","관리팀","","30"');
  expect(text).toContain(`"'=박지유"`);   // 엑셀이 수식으로 읽지 않게

  // 저장하지 않고 닫으려 하면 묻는다
  page.once('dialog', d => d.dismiss());
  await page.click('#admClose');
  await expect(page.locator('#admin')).toBeVisible();
  page.once('dialog', d => d.accept());
  await page.click('#admUndo');
  await expect(page.locator('#admSaveBar')).toBeHidden();
  expect(w.changes).toEqual([]);
});

test('관리자 표: 일부만 저장되면 나머지 고침은 남고 까닭이 보인다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await cell(page, 'minsu', '김민수 이름').fill('김민수2');
  await addPerson(page);
  await blank(page, '새 사람 이름').fill('boss');
  page.once('dialog', d => d.accept());   // 이름을 바꿀까요?
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('1명을 저장했고 1명은 저장하지 못했어요');
  await expect(page.locator('#admMsg')).toContainText('이미 있는 이름이에요');
  await expect(page.locator('#admGrid tr.new').first().getByLabel('새 사람 이름')).toHaveValue('boss');
  await expect(page.locator('#admSaveBar')).toContainText('고친 사람 1명');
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
  await expect(page.locator('#admTeam')).toHaveCount(0);
  await page.click('#admTabSet');
  page.once('dialog', d => d.accept());
  w.calls.length = 0;
  await page.click('#admTeamBtn');
  await expect(page.locator('#admTeam')).toContainText('꺼져 있음');
  expect(w.calls.findIndex(c => c.path === '/health')).toBeGreaterThan(w.calls.findIndex(c => c.path === '/users/team-login'));
  await page.click('#admTabUsage');
  await expect(page.locator('#admTotals')).toContainText('김민수 (교육생)');
  await expect(page.locator('#admTotals')).toContainText('1번 on***@example.com');
  await expect(page.locator('#admTotals')).toContainText('공용 로그인');
  await expect(page.locator('#admRows')).toContainText('확인 못 함');
  await page.getByText('‹ 지난달').click();
  await expect(page.locator('#admTotals')).toContainText('이 달에는 만든 것이 없어요');
  await expect(page.locator('#admin')).toContainText('2026년 11월');
});

test('관리자 화면: 영상 서버가 안 돼도 사용자는 관리할 수 있다. 마스터가 아니면 열리지 않는다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  w.adminDown = true;
  await openAdmin(page);
  await expect(page.locator('#admin')).toContainText('크레딧을 불러오지 못했어요');
  await cell(page, 'minsu', '김민수 이름').fill('김민수2');
  page.once('dialog', d => d.accept());   // 이름을 바꿀까요?
  await page.click('#admSave');
  await expect(page.locator('#admMsg')).toContainText('저장했어요');
  expect(w.changes.at(-1).body).toEqual({ id: '2', name: '김민수2' });
  /* 그사이 마스터가 아니게 됐다 → 서버가 막은 까닭이 보인다 */
  w.people[0].role = 'staff';
  await page.click('#admRefresh');
  await expect(page.locator('#admMsg')).toContainText('마스터만 할 수 있어요');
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
  await page.click('#hdUser');
  await expect(page.locator('#hdMe [data-hd=admin]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('Higgsfield');
});

for (const width of [360, 412]) {
  test(`휴대폰 ${width}px: 관리자 화면이 옆으로 넘치지 않고 입력창은 16px · 단추는 44px 이상이다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await start(page, {}, ['boss', 'boss-pass-1']);
    await page.click('#mkMenuBtn');
    await page.click('.mk-item[data-mk=me]');
    await expect(page.locator('#hdMe')).toContainText('마스터');
    await page.click('#hdMe [data-hd=admin]');
    await expect(page.locator('#admGrid')).toBeVisible();
    const look = () => page.evaluate(() => {
      const box = document.getElementById('admin');
      const parts = [...box.querySelectorAll('input:not([type=checkbox]), select, button, .adm-accts label')].filter(n => n.getClientRects().length);
      return { wide: box.scrollWidth - box.clientWidth, text: parts.filter(n => n.matches('input, select') && parseFloat(getComputedStyle(n).fontSize) < 16).length, tap: parts.filter(n => n.getBoundingClientRect().height < 43.5).map(n => n.textContent) };
    });
    expect(await look()).toEqual({ wide: 0, text: 0, tap: [] });
    await cell(page, 'minsu', /하루 한도/).fill('10');   // 저장 막대도 같이 본다
    await expect(page.locator('#admSave')).toBeVisible();
    await page.locator('tr[data-user=minsu] [data-act=more]').click();
    expect(await look()).toEqual({ wide: 0, text: 0, tap: [] });
    const menu = await page.locator('#admMenu').boundingBox();
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
    await page.click('#admTabUsage');
    await expect(page.locator('#admRows')).toBeVisible();
    expect(await look()).toEqual({ wide: 0, text: 0, tap: [] });
  });
}

/* ---------- 윗줄 (2026-12-17) ---------- */
for (const width of [1001, 1180, 1440]) {
  test(`윗줄 ${width}px: 탭 여섯 개(편집 포함)와 단추 셋이 잘리지 않고 한 줄에 다 보인다`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await start(page, { people: people([['minsu', '아주아주긴이름을가진사람이에요정말로', {}]]) });
    const r = await page.evaluate(() => {
      const box = n => n.getBoundingClientRect(), tabs = [...document.querySelectorAll('#aiTabs .ai-tab')], nav = document.querySelector('.top-tabs');
      const all = [...tabs, ...['hdTool', 'hdMenu', 'hdUser'].map(id => document.getElementById(id))].map(box);
      return {
        names: tabs.map(n => getComputedStyle(n, '::after').content.replace(/"/g, '').replace(/^\S+\s+/, '')),
        seen: all.every(b => b.width > 30 && b.left >= 0 && b.right <= innerWidth), apart: all.every((b, i) => !i || b.left >= all[i - 1].right - 1),
        scrolls: nav.scrollWidth > nav.clientWidth + 1 || document.getElementById('aiTabs').scrollWidth > document.getElementById('aiTabs').clientWidth + 1,
        buttons: [...document.querySelectorAll('.header-actions button, .header-actions a')].filter(n => box(n).width).map(n => n.id), high: box(document.querySelector('header')).height < 70
      };
    });
    expect(r).toEqual({ names: ['글로 시작', '그림으로 시작', '음악으로 시작', '영상으로 시작', '만든 영상', '편집'], seen: true, apart: true, scrolls: false, buttons: ['hdTool', 'hdMenu', 'hdUser'], high: true });
  });
}

test('윗줄: 도구 메뉴는 원래 단추를 눌러 주고, 판은 하나만 열리며 바깥 · Esc 로 닫힌다', async ({ page }) => {
  const errors = collectErrors(page);
  await start(page);
  await page.click('#hdTool');
  await expect(page.locator('#toolPicker .tp-btn')).toHaveCount(4);   // Happy Wan · Seedance 2.5 · MAGI-2 · Muse Video 2 (2026-12-20)
  await page.click('#hdMenu');
  await expect(page.locator('#toolPicker')).toBeHidden();
  await expect(page.locator('#hdMenuPanel .hd-item')).toHaveText(['👁️ 현재 선택 보기', '📁 프리셋', '📘 공식 가이드', '📖 사용 가이드', '↺ 초기화']);
  await page.click('#hdMenuPanel [data-hd=summary]');
  await expect(page.locator('#summaryBar')).toHaveClass(/show/);
  await page.click('#hdMenu');
  await expect(page.locator('#hdMenuPanel [data-hd=summary]')).toHaveText('👁️ 현재 선택 감추기');
  await page.click('#hdMenuPanel [data-hd=preset]');
  await expect(page.locator('#presetPop')).toBeVisible();
  await page.click('#hdMenu');
  await page.keyboard.press('Escape');
  await expect(page.locator('#hdMenuPanel')).toBeHidden();
  await expect(page.locator('#hdMenu')).toBeFocused();
  await page.click('#hdMenu');
  await page.mouse.click(700, 600);
  await expect(page.locator('#hdMenuPanel')).toBeHidden();
  await page.click('#hdTool');
  await page.click('#toolPicker [data-tool=magi_2]');
  await expect(page.locator('#hdTool')).toContainText('MAGI-2');
  await expect(page.locator('#toolPicker')).toBeHidden();
  expect(errors).toEqual([]);
});

test('쓸 계정: 기본은 모든 계정이고, 번호를 고르면 그 계정만 쓴다. 없는 계정은 조용히 지우지 않고, 붙여 넣기도 된다', async ({ page }) => {
  const w = await start(page, {}, ['boss', 'boss-pass-1']);
  w.people[1].onlyAccounts = [GONE];
  await openAdmin(page);
  const boss = name => cell(page, 'boss', name), min = name => cell(page, 'minsu', name), row = page.locator('tr[data-user=minsu]');
  await expect(boss(/모든 계정/)).toBeChecked();
  await expect(row).toContainText('없는 계정 9999');
  await expect(min(/모든 계정/)).not.toBeChecked();
  await min(/2번 tw/).check();
  await page.click('#admSave');
  await expect.poll(() => w.changes.at(-1) && w.changes.at(-1).body).toEqual({ id: '2', onlyAccounts: [TAG2, GONE] });
  await min(/지금 서버에 없는/).uncheck();
  await expect(min(/모든 계정/)).not.toBeChecked();
  await min(/2번 tw/).uncheck();
  await expect(min(/모든 계정/)).toBeChecked();   // 다 빼면 모든 계정
  await min(/1번 on/).check();
  await min(/1번 on/).press('Escape');   // 저장된 값으로 되돌린다
  await expect(min(/2번 tw/)).toBeChecked();
  await expect(page.locator('#admSaveBar')).toBeHidden();
  await paste(min('김민수 이름'), '김민수\t교육생\t1000\t500\t45\t100\t2번');
  await page.click('#admSave');
  await expect.poll(() => w.changes.at(-1).body).toEqual({ id: '2', onlyAccounts: [TAG2] });
  await page.click('#admClose');
  await page.evaluate(() => window.SeedanceGate.logout());
  await login(page, 'minsu', 'minsu-pass-1');
  await page.click('#aiTabResults');
  await expect(page.locator('#hfAccountSel option')).toHaveText([/tw\*\*\*/]);
});

test('이름 메뉴: 남은 크레딧 · 쓴 양 · 추가 · 새로 시작하는 날이 보이고, 크레딧이 없으면 알려 준다. 공용 로그인은 값이 없다', async ({ page }) => {
  const w = await start(page), me = page.locator('#hdMe');
  await expect(page.locator('#hdUser')).toHaveText('👤 김민수');
  await page.click('#hdUser');
  await expect(me).toContainText('남은 크레딧1,200');
  await expect(me).toContainText('300 / 1,500');
  await expect(me).toContainText('매달 1,000 + 이번 달 추가 500');
  await expect(me).toContainText('45 / 100');
  await expect(me).toContainText('15일 뒤');
  await page.keyboard.press('Escape');
  Object.assign(w.people[1], { monthlyCredits: null });
  await page.click('#hdUser');
  await expect(me).toContainText('남은 크레딧제한 없음');
  await page.keyboard.press('Escape');
  Object.assign(w.people[1], { monthlyCredits: 0, extraCredits: 0 });
  await page.click('#hdUser');
  await expect(me).toContainText('마스터에게 크레딧을 넣어 달라고');
  await page.click('#hdMe [data-hd=logout]');
  await expect(page.locator('#hdUser')).toHaveText('로그인');
  await expect(page.locator('#keyGate')).toBeVisible();
  await expect(me).toBeHidden();
  await page.click('#gateTeam');
  await page.fill('#gatePw', 'team-pass-1'); await page.click('#gateGo');
  await expect(page.locator('#hdUser')).toHaveText('👤 공용 로그인');
  await page.click('#hdUser');
  await expect(me).toContainText('자기 이름으로 들어오면');
  await expect(page.locator('#hdMe [data-hd=admin]')).toHaveCount(0);
});

test('관리자 화면: 위의 숫자를 누르면 그 사람들만 보이고, 고치는 동안 줄이 사라지지 않는다', async ({ page }) => {
  await start(page, { people: people([['boss', '마스터', { role: 'master' }], ['minsu', '김민수', { monthlyCredits: 100 }], ['jiyu', '박지유', { mustChange: true, password: '', monthlyCredits: 0 }], ['hana', '이하나', { active: false, monthlyCredits: 0 }]]) }, ['boss', 'boss-pass-1']);
  await openAdmin(page);
  await expect(page.locator('.adm-cards button')).toHaveText(['전체4명', '첫 로그인 전1명', '크레딧 없음1명']);   // 중지한 사람은 할 일로 세지 않는다
  await expect(page.locator('#admGrid thead th')).toHaveCount(9);
  await page.click('.adm-cards [data-only=none]');
  await expect(page.locator('#admGrid tr[data-user]:visible')).toHaveCount(1);
  await expect(page.locator('tr[data-user=jiyu]')).toContainText('크레딧 없음');
  await cell(page, 'jiyu', /이번 달 추가/).fill('20');
  await expect(page.locator('tr[data-user=jiyu]')).toBeVisible();
  await page.click('#admSave');
  await expect(page.locator('.adm-cards [data-only=none]')).toHaveText('크레딧 없음0명');
  await page.click('.adm-cards [data-only=all]');
  await expect(page.locator('#admGrid tr[data-user]:visible')).toHaveCount(4);
});

test('윗줄 정리 스크립트가 고장 나도 예전 윗줄로 쓸 수 있고, 마스터는 「AI 연결」에서 사용자 관리를 연다', async ({ page }) => {
  await blockNetwork(page);
  await world(page);
  await open(page, html => {
    const broken = html.replace("const actions = document.querySelector('.header-actions'), picker", "throw new Error('고장 시험'); const actions = document.querySelector('.header-actions'), picker");
    expect(broken).not.toBe(html);
    return broken;
  });
  await login(page, 'boss', 'boss-pass-1');
  await expect(page.locator('#keyGate')).toBeHidden();
  await expect(page.locator('#presetBtn')).toBeVisible();
  await expect(page.locator('#toolPicker .tp-btn').first()).toBeVisible();
  await page.evaluate(() => { document.getElementById('railTabAxes').click(); document.getElementById('aiConnect').open = true; });
  await page.click('#acAdminBtn');
  await expect(page.locator('#admGrid')).toBeVisible();
});
