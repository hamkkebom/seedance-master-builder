import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE, chooseSeedance, writeStoryBeforeMake, peek } from './helpers.js';

/* 「만든 영상」에는 오른쪽 칸이 없다 (2026-12-24) — 다시 만들 때는 「글로 시작」으로 돌아가 누른다 */
const openMake = async page => { await page.click('#aiTabChat'); await page.click('#hfMakeBtn'); };

test.beforeEach(({ page }) => writeStoryBeforeMake(page));   // 빈 양식으로는 만들 수 없다
/* 이 파일은 Seedance 2.5 흐름을 시험한다 — 기본 도구가 Happy Wan(2026-12-15)이 되어 Seedance 를 골라 둔 사람으로 연다 */
test.beforeEach(({ page }) => chooseSeedance(page));

/* 팀 영상 서버: 비밀번호로 로그인하면 「🎞 만든 영상」·「🎨 콘티」가 이 컴퓨터의 도우미 대신 팀 영상 서버(Railway)로 만든다.
   통행증(mk1.…)으로 들어가고 설치·연결은 없다. 「내 키로 로그인」은 예전처럼 이 컴퓨터의 도우미.
   진짜 서버·도우미·Higgsfield는 부르지 않는다 (가짜 응답) */
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const HELPER = 'http://127.0.0.1:8766';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const CODE = 'K7M2Q9XA';

const job = (id, status, mine, extra = {}) => ({ id, status, mine, created_at: '2026-12-04T03:00:00Z', prompt: `prompt-${id}`, params: { duration: 5, aspect_ratio: '9:16', resolution: '1080p' }, video_url: status === 'completed' ? `https://cdn.example/${id}.mp4` : '', ...extra });

/* 가짜 팀 영상 서버 — 받은 요청을 모두 적어 둔다 */
async function fakeServer(page, opts = {}) {
  const st = {
    calls: [], generate: [], boards: [], selects: [], listQueries: [], list: opts.list || null,
    expired: !!opts.expired, ready: opts.ready !== false, notice: opts.notice || '',
    features: opts.features || ['video', 'board', 'board-ref'],
    items: opts.items || [], boardItems: [], active: 'main',
    accounts: [{ id: 'main', account: 'me***@gmail.com', credits: 4645, signedIn: true, ok: true, main: true }, { id: 'slot-2', account: 'ha***@gmail.com', credits: 900, signedIn: true, ok: true, main: false }],
    generateFails: opts.generateFails || 0,
  };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const h = req.headers();
    st.calls.push({ path: url.pathname, method: req.method(), token: h['x-helper-token'] || '', client: h['x-maker-client'] || '', rid: h['x-request-id'] || '' });
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const good = h['x-helper-token'] === TOKEN && !st.expired;
    if (url.pathname === '/health') {
      const auth = !h['x-helper-token'] ? 'none' : st.expired ? 'expired' : good ? 'ok' : 'invalid';
      return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: st.features, cli: true, ready: st.ready, notice: st.notice, problems: st.ready ? [] : ['hf_login'], paired: good, auth, serverTime: Date.now() });
    }
    if (!good) return ok({ error: '로그인한 지 12시간이 지났어요. 다시 로그인해 주세요. 만들던 영상은 그대로 있어요.', code: 'pass_expired' }, 401);
    const cur = st.accounts.find(a => a.id === st.active);
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: cur.credits, account: cur.account, locked: true, lockedAccount: cur.account, accountOk: true, activeAccount: st.active, accountCount: st.accounts.length, workspace: '', workspaceError: '', usedToday: 3, dailyLimit: 30, secondsToday: 40, dailySeconds: 600, scope: 'team' });
    if (url.pathname === '/accounts') return ok({ items: st.accounts.map(a => ({ ...a, active: a.id === st.active })), active: st.active, max: 4, adding: false, addError: '' });
    if (url.pathname === '/accounts/select') { const b = JSON.parse(req.postData() || '{}'); st.selects.push(b.id); st.active = b.id; return ok({ ok: true, active: st.active }); }
    if (url.pathname === '/list') { st.listQueries.push(url.search); if (st.list) return st.list(url, ok); }
    if (url.pathname === '/list') return ok({ items: typeof st.items === 'function' ? st.items() : st.items, usedToday: 3, dailyLimit: 30 });
    if (url.pathname === '/cost') return ok({ credits: new URL(req.url()).searchParams.get('model') === 'magi_2' ? 12 : 45 });
    if (url.pathname === '/storyboard/cost') return ok({ credits: 2 });
    if (url.pathname === '/storyboard/list') return ok({ items: st.boardItems, usedToday: 0, dailyLimit: 40 });
    if (url.pathname === '/generate') {
      st.generate.push({ body: JSON.parse(req.postData() || '{}'), rid: h['x-request-id'] || '' });
      if (st.hold) await st.hold;                                       // 시험이 풀어 줄 때까지 답하지 않는다 (사진 올리기처럼 오래 걸리는 접수)
      if (st.generateFails > 0) { st.generateFails--; return ok({ error: '접수됐는지 확인하지 못했어요. 「만든 영상」에 새 영상이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.', code: 'unknown_state' }, 504); }
      return ok({ id: 'job-new', status: 'queued' });
    }
    if (url.pathname === '/storyboard') {
      st.boards.push({ body: JSON.parse(req.postData() || '{}'), rid: h['x-request-id'] || '' });
      st.boardItems = [{ id: 'board-1', status: 'queued', created_at: new Date().toISOString(), image_url: '', mine: true }];
      return ok({ id: 'board-1', status: 'queued' });
    }
    return ok({ error: '없는 경로입니다.', code: 'not_found' }, 404);
  });
  return st;
}

/* 이 컴퓨터의 도우미에 간 요청을 센다 (비밀번호 로그인에서는 0이어야 한다) */
async function watchHelper(page, answer = null) {
  const seen = { hits: 0 };
  await page.route(`${HELPER}/**`, route => {
    seen.hits++;
    if (!answer) return route.abort();
    return answer(route);
  });
  return seen;
}

async function serveWeb(page, transform = html => html) {
  const html = transform(readFileSync(MAKER_FILE, 'utf8'));
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
}

/* 비밀번호로 로그인한 메이커 (Windows PC처럼 — 설치 안내가 돌 수 있는 환경에서도 도우미에 닿지 않는지 본다) */
async function openWithPassword(page, { platform = 'Win32', restored = false } = {}) {
  await page.addInitScript(p => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => p });
    window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300;
    window.SeedanceTestLocalAccess = () => 'prompt';   // 도우미에 접속하면 브라우저가 허용 창을 띄울 상태
  }, platform);
  if (restored) await page.addInitScript(token => { localStorage.setItem('seedanceLogin', JSON.stringify({ token, gemini: true, exp: Date.now() + 3600000 })); }, TOKEN);
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  if (!restored) {
    await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
    await page.click('#gateGo');
  }
  await expect(page.locator('#keyGate')).toBeHidden();
}

async function setup(page, serverOpts = {}, openOpts = {}) {
  await blockNetwork(page);
  const st = await fakeServer(page, serverOpts);
  const helper = await watchHelper(page);
  await serveWeb(page);
  await openWithPassword(page, openOpts);
  return { st, helper };
}

test('비밀번호로 로그인하면 팀 영상 서버에 통행증으로 붙고, 이 컴퓨터의 도우미에는 한 번도 접속하지 않으며 설치 안내도 없다', async ({ page }) => {
  const { st, helper } = await setup(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  const box = page.locator('#hfHelper');
  await expect(box).toContainText('팀 영상 서버');
  await expect(box).toContainText('me***@gmail.com');
  await expect(box).toContainText('크레딧 4,645');
  await expect(box).toContainText('오늘 팀 전체 3/30개');
  await expect(box).not.toContainText('설치');
  await expect(box.locator('button:has-text("연결 끊기")')).toHaveCount(0);
  const health = st.calls.find(c => c.path === '/health');
  expect(health.token).toBe(TOKEN);                                   // 통행증으로 들어간다
  expect(health.client).toMatch(/^[A-Za-z0-9_-]{8,64}$/);              // 이 브라우저의 표시
  expect(new Set(st.calls.map(c => c.client)).size).toBe(1);           // 늘 같은 표시
  await page.waitForTimeout(1200);                                     // 설치 안내의 찾기 간격(300ms)이 여러 번 지나도
  expect(helper.hits).toBe(0);                                         // 도우미(127.0.0.1)에는 가지 않는다 → 허용 창도 안 뜬다
  await expect(page.locator('#helperGate')).toHaveCount(0);
  await expect(page.locator('#hfSetup')).toHaveCount(0);
});

test('Mac에서도 비밀번호로 로그인하면 바로 영상을 만들 수 있다 (설치가 필요 없다)', async ({ page }) => {
  const { helper } = await setup(page, {}, { platform: 'MacIntel' });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await expect(page.locator('#hfMakeBtn')).toBeVisible();
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('팀 영상 서버');
  await expect(page.locator('#hfHelper')).not.toContainText('Windows');
  expect(helper.hits).toBe(0);
});

test('만들기는 팀 서버로 요청 번호와 함께 보내고, 접수됐는지 모르면(504) 같은 설정으로 다시 누를 때 같은 번호로 보낸다', async ({ page }) => {
  const { st, helper } = await setup(page, { generateFails: 1 });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await peek(page);
  await openMake(page);
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfCost')).toContainText('45 크레딧');
  await expect(page.locator('#hfBalance')).toContainText('me***@gmail.com');
  await page.click('#hfGo');
  await expect(page.locator('#hfWarn')).toContainText('접수됐는지 확인하지 못했어요');   // 서버의 문장 그대로
  await expect(page.locator('#hfConfirm')).toBeVisible();
  expect(st.generate).toHaveLength(1);
  expect(st.generate[0].rid).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(st.generate[0].body.prompt).toContain('【任务类型】');
  await page.click('#hfGo');                                           // 목록에 없어서 다시 누름
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(st.generate).toHaveLength(2);
  expect(st.generate[1].rid).toBe(st.generate[0].rid);                  // 같은 번호 → 서버가 두 번 만들지 않는다
  /* 목록에 없던 영상 번호가 왔다 = 서버가 이번에 만든 것 (처음 것은 접수되지 않았다) → 보통 안내 */
  await expect(page.locator('#toastMsg')).toContainText('생성을 접수했어요');
  await openMake(page);                                      // 접수된 뒤 새로 누르면 새 번호
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  await expect(page.locator('#toastMsg')).toContainText('생성을 접수했어요');
  expect(st.generate).toHaveLength(3);
  expect(st.generate[2].rid).not.toBe(st.generate[0].rid);
  expect(st.calls.filter(c => c.path === '/generate').every(c => c.token === TOKEN)).toBe(true);
  expect(helper.hits).toBe(0);
});

test('접수됐는지 모르던 요청이 실제로는 접수돼 목록에 있으면, 다시 눌렀을 때 「이미 접수돼 있었어요」라고 알린다', async ({ page }) => {
  const { st } = await setup(page, { generateFails: 1 });
  st.items = () => (st.generate.length ? [job('job-new', 'in_progress', true)] : []);   // 첫 요청이 실제로는 접수됐다
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await peek(page);
  await openMake(page);
  await page.click('#hfGo');
  await expect(page.locator('#hfWarn')).toContainText('접수됐는지 확인하지 못했어요');
  await expect(page.locator('#aiTabResults')).toContainText('⏳1');     // 목록을 새로 받아 보니 있다
  await page.click('#hfGo');                                           // 그래도 다시 누름 → 같은 번호
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(st.generate[1].rid).toBe(st.generate[0].rid);
  await expect(page.locator('#toastMsg')).toContainText('이미 접수돼 있었어요');
});

/* 검토에서 찾은 문제: 사진을 올리면 접수가 몇 분 걸린다. 그동안 창을 닫았다 다시 열면 「만들기」가 다시 눌렸고,
   누를 때마다 새 요청 번호라 서버도 같은 요청인 줄 몰라 두 번 만들어 크레딧이 두 번 나갔다 */
test('접수를 기다리는 동안 만들기 창을 닫았다 다시 열어도 다시 누를 수 없다 — 두 번 만들지 않는다', async ({ page }) => {
  const { st } = await setup(page);
  let release;
  st.hold = new Promise(r => { release = r; });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await peek(page);
  await openMake(page);
  await page.click('#hfGo');
  await expect.poll(() => st.generate.length).toBe(1);
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfCancel');                                       // 기다리다 창을 닫고
  await openMake(page);                                      // 다시 연다
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfGo')).toBeDisabled();                  // 아직 누를 수 없다
  await expect(page.locator('#hfWarn')).toContainText('접수하는 중');
  await page.evaluate(() => document.getElementById('hfGo').click());
  await page.waitForTimeout(300);
  expect(st.generate).toHaveLength(1);
  release();                                                           // 앞의 접수가 끝나면
  await expect(page.locator('#hfConfirm')).toBeHidden();
  await expect(page.locator('#toastMsg')).toContainText('생성을 접수했어요');
  st.hold = null;
  await openMake(page);                                      // 그 뒤에는 다시 만들 수 있다 (새 요청)
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => st.generate.length).toBe(2);
  expect(st.generate[1].rid).not.toBe(st.generate[0].rid);
});

test('목록에는 팀 전체 영상이 보이고, 완성 알림은 이 브라우저에서 만든 것만 띄운다', async ({ page }) => {
  let done = false;
  const items = () => [job('mine-1', done ? 'completed' : 'in_progress', true), job('other-1', done ? 'completed' : 'in_progress', false)];
  await page.addInitScript(() => { window.SeedanceTestPollMs = 300; });
  const { st } = await setup(page, { items });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await expect(page.locator('#aiTabResults')).toContainText('⏳2');   // 로그인하자마자 목록을 받아 둔다 (탭을 안 열어도)
  await page.evaluate(() => {   // 알림을 띄울 때마다 센다 (같은 문장이 두 번 떠도 두 번으로)
    window.__toasts = [];
    const show = window.showToast;
    window.showToast = (msg, err) => { window.__toasts.push(String(msg)); return show(msg, err); };
  });
  done = true;
  await expect(page.locator('#aiTabResults')).toContainText('✅1');     // 내 것 하나만 센다
  await page.waitForTimeout(800);
  const toasts = await page.evaluate(() => window.__toasts.filter(t => t.includes('완성')));
  expect(toasts).toHaveLength(1);                                      // 완성 알림은 한 번 (내 것)
  await page.click('#aiTabResults');
  await expect(page.locator('.hf-card')).toHaveCount(2);               // 목록에는 둘 다
  await expect(page.locator('.hf-card[data-id="mine-1"]')).toContainText('내가 만듦');
  await expect(page.locator('.hf-card[data-id="other-1"]')).not.toContainText('내가 만듦');
  expect(st.calls.some(c => c.path === '/list')).toBe(true);
});

test('통행증이 끝났으면 「다시 로그인」을 보이고, 누르면 시작 화면이 열린다', async ({ page }) => {
  const { helper } = await setup(page, { expired: true }, { restored: true });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('12시간');
  await expect(page.locator('#hfRelogin')).toBeVisible();
  expect(await page.evaluate(() => window.SeedanceHF && window.SeedanceHF.connected)).toBe(false);
  await page.click('#hfRelogin');
  await expect(page.locator('#keyGate')).toBeVisible();
  expect(helper.hits).toBe(0);
});

test('만드는 도중 통행증이 끝나면(401) 만들기 창에 이유를 보이고 「다시 로그인」으로 바뀐다', async ({ page }) => {
  const { st } = await setup(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await peek(page);
  await openMake(page);
  await expect(page.locator('#hfConfirm')).toBeVisible();
  st.expired = true;
  await page.click('#hfGo');
  await expect(page.locator('#hfWarn')).toContainText('다시 로그인해 주세요');
  expect(await page.evaluate(() => window.SeedanceHF.connected)).toBe(false);
  await page.click('#hfCancel');
  await page.click('#aiTabResults');
  await expect(page.locator('#hfRelogin')).toBeVisible();
});

test('서버가 준비되지 않았으면 서버의 안내를 그대로 보이되 목록은 그대로 본다', async ({ page }) => {
  const notice = '서버의 Higgsfield 로그인이 풀렸어요. 관리자에게 알려 주세요. 다시 연결되면 바로 만들 수 있어요. (안내 번호 S-4)';
  await setup(page, { ready: false, notice, items: [job('old-1', 'completed', false)] });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('안내 번호 S-4');
  await expect(page.locator('.hf-card')).toHaveCount(1);
});

test('서버에 계정이 둘 이상이면 팀이 쓸 계정을 고를 수 있다 — 확인을 받고, 더하기·빼기는 없다', async ({ page }) => {
  const { st } = await setup(page, { features: ['video', 'board', 'board-ref', 'accounts'] });
  await page.click('#aiTabResults');
  const sel = page.locator('#hfAccountSel');
  await expect(sel.locator('option')).toHaveCount(2);
  await expect(sel.locator('option').first()).toContainText('기본 계정');
  await expect(page.locator('#hfAccountAdd')).toHaveCount(0);
  await expect(page.locator('#hfAccountRemove')).toHaveCount(0);
  await expect(page.locator('#hfAccounts')).toContainText('관리자');
  page.once('dialog', d => d.dismiss());                               // 취소하면 바꾸지 않는다
  await sel.selectOption('slot-2');
  await expect(sel).toHaveValue('main');
  expect(st.selects).toEqual([]);
  page.once('dialog', d => { expect(d.message()).toContain('팀 전체'); d.accept(); });
  await sel.selectOption('slot-2');
  await expect.poll(() => st.selects).toEqual(['slot-2']);
  await expect(page.locator('#hfHelper')).toContainText('ha***@gmail.com');
});

test('계정이 하나인 서버에는 계정 고르기가 보이지 않는다', async ({ page }) => {
  await setup(page);
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('팀 영상 서버');
  await expect(page.locator('#hfAccounts')).toHaveCount(0);
});

test('콘티 탭도 비밀번호 로그인이면 팀 서버로 요청 번호와 함께 보낸다 (도우미·설치 문구 없음)', async ({ page }) => {
  const { st, helper } = await setup(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbState')).toContainText('순서로 영상을 만들어요');
  await expect(page.locator('#sbState')).not.toContainText('도우미');
  /* 재료 그림 단계까지 온 작업 — 그리기 단추가 팀 서버로 보낸다 */
  await page.evaluate(() => window.__sbTest.set({ step: 3, view: 3, brief: { what: '할머니의 아침', look: '실사 영화', ratio: '16:9', total: 6, count: 1 },
    parts: [{ no: 1, title: '', story: '할머니가 아침을 먹는다.', sec: 6, uses: ['순자'], shots: [{ from: 0, to: 6, what: '순자가 밥을 먹는다.', says: [] }] }],
    mats: [{ kind: 'person', name: '순자', look: '70대 할머니', voice: '' }] }));
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.accept(); });
  await page.locator('#sbStage button', { hasText: '안 그린 재료 모두 그리기 (1장)' }).click();
  await expect.poll(() => st.boards.length).toBe(1);
  expect(asked).toContain('2 크레딧');
  expect(st.boards[0].rid).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(st.calls.filter(c => c.path.startsWith('/storyboard')).every(c => c.token === TOKEN)).toBe(true);
  expect(helper.hits).toBe(0);
});

test('「내 키로 로그인」은 예전처럼 이 컴퓨터의 도우미로 만들고, 팀 서버에는 가지 않는다', async ({ page }) => {
  await blockNetwork(page);
  const st = await fakeServer(page);
  const helper = await watchHelper(page, route => {
    const paired = route.request().headers()['x-helper-token'] === CODE;
    const path = new URL(route.request().url()).pathname;
    const body = path === '/health' ? { ok: true, app: 'seedance-hf-helper', version: 7, cli: true, paired }
      : path === '/account' ? { signedIn: true, credits: 120, account: 'my***@gmail.com', accountOk: true }
      : path === '/accounts' ? { items: [{ id: 'main', account: 'my***@gmail.com', ok: true, main: true }], active: 'main', max: 8 }
      : { items: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await serveWeb(page);
  await page.addInitScript(code => { sessionStorage.setItem('seedanceHfSetupLater', '1'); localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceHelperGateOff = true; }, CODE);
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.waitForTimeout(500);
  expect(helper.hits).toBe(0);                                         // 로그인 전에는 도우미에도 접속하지 않는다
  await passGate(page);                                                // 내 키로 로그인
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('my***@gmail.com 연결됨');
  await expect(page.locator('#hfAccountAdd')).toBeVisible();           // 도우미 v7 의 계정 더하기는 그대로
  expect(helper.hits).toBeGreaterThan(0);
  expect(st.calls).toHaveLength(0);                                    // 내 키(DeepSeek)는 물론 아무것도 팀 서버로 가지 않는다
});

test('로그아웃하면 팀 서버의 목록·연결이 지워지고, 내 키로 다시 들어오면 도우미로 바뀐다', async ({ page }) => {
  const { st, helper } = await setup(page, { items: [job('team-1', 'completed', false)] });
  await page.click('#aiTabResults');
  await expect(page.locator('.hf-card')).toHaveCount(1);
  await page.evaluate(() => SeedanceGate.logout());
  await expect(page.locator('#keyGate')).toBeVisible();
  await expect(page.locator('.hf-card')).toHaveCount(0);
  expect(await page.evaluate(() => window.SeedanceHF.connected)).toBe(false);
  const before = st.calls.length;
  await passGate(page);                                                // 내 키로 다시 로그인
  await expect.poll(() => helper.hits).toBeGreaterThan(0);             // 이번엔 이 컴퓨터의 도우미를 찾는다
  /* 「만든 영상」 탭도 도우미 쪽으로 바뀌었다 (설치 안내가 위를 덮고 있어 글만 읽는다) */
  await expect.poll(() => page.evaluate(() => document.getElementById('hfHelper').textContent)).toContain('도우미');
  expect(await page.evaluate(() => document.getElementById('hfHelper').textContent)).not.toContain('팀 영상 서버');
  expect(st.calls.length).toBe(before);                                // 팀 서버에는 더 가지 않는다
});

test('서버 주소를 비우면(되돌리기) 비밀번호로 로그인해도 예전처럼 도우미를 쓴다', async ({ page }) => {
  await blockNetwork(page);
  const st = await fakeServer(page);
  const helper = await watchHelper(page, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, app: 'seedance-hf-helper', version: 7, cli: true, paired: false }) }));
  await serveWeb(page, html => {
    const next = html.replace("const MAKER_HF_SERVER_URL = 'https://video-server-production-48af057e.up.railway.app';", "const MAKER_HF_SERVER_URL = '';");
    if (next === html) throw new Error('서버 주소 줄을 찾지 못했습니다');
    return next;
  });
  await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; });
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect.poll(() => helper.hits).toBeGreaterThan(0);             // 예전처럼 열자마자 도우미를 찾는다
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('이 컴퓨터의 도우미와 연결해 주세요');
  await page.click('#aiTabBoard');                                     // 콘티 탭도 예전처럼 도우미
  await expect(page.locator('#sbState')).toContainText('도우미');
  await page.evaluate(() => SeedanceGate.logout());                    // 로그아웃해도 콘티 탭은 예전처럼 그대로 둔다
  await expect(page.locator('#keyGate')).toBeVisible();
  await expect(page.locator('#sbState')).not.toContainText('로그인하면 콘티를');
  expect(st.calls).toHaveLength(0);
});

/* 만든 영상 목록: 처음엔 최근 40개. 서버가 「더 있다」고 하면 끝까지 내렸을 때 100개로 다시 받는다 (2026-12-14 사용자 제보: 30개쯤에서 끊긴다) */
const many = n => Array.from({ length: n }, (_, i) => job(`v-${String(i).padStart(3, '0')}`, 'completed', false));
test('만든 영상: 서버가 더 있다고 하면 아래로 내렸을 때 100개까지 이어서 불러오고, 끝에서는 한도를 알린다', async ({ page }) => {
  const all = many(100);
  const { st } = await setup(page, { list: (url, ok) => (url.searchParams.get('size') === '100' ? ok({ items: all, usedToday: 3, dailyLimit: 30, full: true }) : ok({ items: all.slice(0, 40), usedToday: 3, dailyLimit: 30, more: true })) });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  expect(st.listQueries.every(q => q === '')).toBe(true);             // 탭을 열기 전에는 큰 목록을 묻지 않는다
  await page.click('#aiTabResults');
  await expect(page.locator('.hf-card')).toHaveCount(40);
  await expect(page.locator('#hfMore')).toContainText('더 보기');
  await page.locator('#hfMore').scrollIntoViewIfNeeded();
  await expect(page.locator('.hf-card')).toHaveCount(100);
  await expect(page.locator('#hfMore')).toContainText('최근 100개까지만');
  expect(st.listQueries).toContain('?size=100');
  await expect(page.locator('.hf-card').first()).toHaveAttribute('data-id', 'v-000');   // 앞의 카드는 그대로 (다시 그리지 않는다)
  // 새로고침해도 큰 목록을 유지한다
  const before = st.listQueries.length;
  await page.click('#hfRefresh');
  await expect.poll(() => st.listQueries.length).toBeGreaterThan(before);
  expect(st.listQueries.at(-1)).toBe('?size=100');
  await expect(page.locator('.hf-card')).toHaveCount(100);
});

test('만든 영상: 서버가 더 있다고 하지 않으면(옛 서버·적은 목록) 큰 목록을 묻지 않고 안내도 없다', async ({ page }) => {
  const { st } = await setup(page, { items: many(12) });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  await expect(page.locator('.hf-card')).toHaveCount(12);
  await expect(page.locator('#hfMore')).toBeEmpty();
  await page.locator('#hfList').evaluate(node => node.lastElementChild.scrollIntoView());
  await page.waitForTimeout(600);
  expect(st.listQueries.every(q => q === '')).toBe(true);
});

test('만든 영상: 더 불러오기에 실패하면 받아 둔 40개는 그대로 두고, 눌러서 다시 해 볼 수 있다', async ({ page }) => {
  const all = many(100);
  let fail = true;
  const { st } = await setup(page, { list: (url, ok) => {
    if (url.searchParams.get('size') !== '100') return ok({ items: all.slice(0, 40), usedToday: 3, dailyLimit: 30, more: true });
    if (fail) return ok({ error: '잠시 뒤 다시 해 주세요.', code: 'hf_unreachable' }, 503);
    return ok({ items: all, usedToday: 3, dailyLimit: 30 });
  } });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  await expect(page.locator('.hf-card')).toHaveCount(40);
  await page.locator('#hfMore').scrollIntoViewIfNeeded();
  await expect.poll(() => st.listQueries.includes('?size=100')).toBe(true);
  await expect(page.locator('#hfMore')).toContainText('더 불러오지 못했어요');
  await expect(page.locator('.hf-card')).toHaveCount(40);
  await page.waitForTimeout(700);
  expect(st.listQueries.filter(q => q === '?size=100')).toHaveLength(1);   // 실패했다고 혼자 되풀이해 묻지 않는다
  fail = false;
  await page.click('#hfMore');
  await expect(page.locator('.hf-card')).toHaveCount(100);
});

test('만든 영상: 최근 40개가 모두 메이커 밖에서 만든 영상이라 보이는 게 없어도, 더 있다고 하면 바로 더 받아 보여 준다 — 꽉 차지 않았으면 한도 안내는 없다', async ({ page }) => {
  const older = many(7);
  const { st } = await setup(page, { list: (url, ok) => (url.searchParams.get('size') === '100' ? ok({ items: older, usedToday: 3, dailyLimit: 30 }) : ok({ items: [], usedToday: 3, dailyLimit: 30, more: true })) });
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  await expect(page.locator('.hf-card')).toHaveCount(7);
  expect(st.listQueries).toContain('?size=100');
  await expect(page.locator('#hfMore')).toBeEmpty();
});

/* 휴대폰: 만들기 창이 길어 이번에 드는 크레딧이 맨 아래에 숨어 있었다 (2026-12-23 사용자 제보) */
for (const size of [{ width: 375, height: 812 }, { width: 360, height: 640 }]) {
  test(`휴대폰 ${size.width}x${size.height}: 만들기 창을 어디까지 내려도 이번에 드는 크레딧과 만들기 단추가 보인다`, async ({ page }) => {
    await page.setViewportSize(size);
    await setup(page);
    await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
    await page.evaluate(() => document.getElementById('hfMakeBtn').click());
    await expect(page.locator('#hfCost')).toContainText('이번에 45 크레딧');
    for (const part of [0, 0.5, 1]) {
      const seen = await page.evaluate(at => {
        const box = document.querySelector('#hfConfirm .hf-dialog');
        box.scrollTop = (box.scrollHeight - box.clientHeight) * at;
        const edge = box.getBoundingClientRect();
        return ['hfCost', 'hfGo'].map(id => {
          const el = document.getElementById(id), r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return r.height > 0 && r.top >= edge.top && r.bottom <= edge.bottom + 1 && (top === el || el.contains(top));
        });
      }, part);
      expect(seen, `스크롤 ${part}`).toEqual([true, true]);
    }
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/after${size.width}.png` });
  });
}

test('이번에 드는 크레딧을 알아내지 못하면 비워 두지 않고 그렇게 말한다', async ({ page }) => {
  await setup(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.route(url => url.pathname === '/cost', route => route.abort());
  await page.evaluate(() => document.getElementById('hfMakeBtn').click());
  await expect(page.locator('#hfCost')).toHaveText('이번에 드는 크레딧을 확인하지 못했어요');
});
