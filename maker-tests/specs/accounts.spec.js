import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE } from './helpers.js';

/* 👤 Higgsfield 계정 여러 개 (도우미 v7): 이 컴퓨터에 계정을 더해 두고 골라서 쓴다.
   실제 도우미·Higgsfield는 부르지 않는다 (가짜 응답). 로그인 자체는 도우미가 브라우저로 여는 것이라 여기서는 요청만 본다 */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';

async function openWebMaker(page, { version = 7 } = {}) {
  await blockNetwork(page);
  const st = {
    active: 'main', adding: false, addError: '', calls: [],
    items: [{ id: 'main', account: 'me***@gmail.com', credits: 4645, signedIn: true, ok: true, main: true }, { id: 'abc12345', account: 'ha***@gmail.com', credits: 900, signedIn: true, ok: true, main: false }],
  };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const paired = req.headers()['x-helper-token'] === CODE;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (!paired) return ok({ error: 'no' }, 401);
    const cur = st.items.find(i => i.id === st.active);
    if (url.pathname === '/account') return ok({ signedIn: true, credits: cur.credits, account: cur.account, accountOk: true, activeAccount: st.active, accountCount: st.items.length });
    if (url.pathname === '/list' || url.pathname === '/storyboard/list') return ok({ items: [] });
    if (url.pathname === '/cost' || url.pathname === '/storyboard/cost') return ok({ credits: 10 });
    if (url.pathname === '/accounts' && req.method() === 'GET') {
      if (st.adding && ++st.addingPolls >= 2) { st.adding = false; st.items.push({ id: 'new00001', account: 'te***@naver.com', credits: 50, signedIn: true, ok: true, main: false }); st.active = 'new00001'; }
      return ok({ items: st.items.map(i => ({ ...i, active: i.id === st.active })), active: st.active, max: 8, adding: st.adding, addError: st.addError });
    }
    const body = req.method() === 'POST' ? JSON.parse(req.postData() || '{}') : {};
    st.calls.push([url.pathname, body.id || '']);
    if (url.pathname === '/accounts/select') { st.active = body.id; return ok({ ok: true, active: st.active }); }
    if (url.pathname === '/accounts/remove') { st.items = st.items.filter(i => i.id !== body.id); st.active = 'main'; return ok({ ok: true, active: 'main' }); }
    if (url.pathname === '/accounts/add') { st.adding = true; st.addingPolls = 0; return ok({ ok: true }, 202); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.addInitScript(code => { sessionStorage.setItem('seedanceHfSetupLater', '1'); localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceTestPollMs = 150; window.SeedanceHelperGateOff = true; }, CODE);
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.evaluate(() => AITabs.select('results'));
  return st;
}

test('계정 고르기: 더해 둔 계정이 목록에 보이고, 고르면 도우미에 알린 뒤 그 계정의 크레딧으로 바뀐다', async ({ page }) => {
  const st = await openWebMaker(page);
  const sel = page.locator('#hfAccountSel');
  await expect(sel.locator('option')).toHaveCount(2);
  await expect(sel.locator('option').first()).toContainText('me***@gmail.com');
  await expect(sel.locator('option').first()).toContainText('설치한 계정');
  await expect(page.locator('#hfAccountRemove')).toHaveCount(0);          // 설치한 계정은 뺄 수 없다
  await sel.selectOption('abc12345');
  await expect.poll(() => st.calls.some(c => c[0] === '/accounts/select' && c[1] === 'abc12345')).toBe(true);
  await expect(page.locator('#hfHelper')).toContainText('ha***@gmail.com');   // 연결됨 줄이 고른 계정으로
  await expect(page.locator('#hfHelper')).toContainText('크레딧 900');
  await expect(page.locator('#hfAccountRemove')).toBeVisible();           // 더한 계정은 뺄 수 있다
});

test('계정 추가: 누르면 도우미가 로그인 창을 열고, 로그인이 끝나면 새 계정이 골라진 채 목록에 들어온다', async ({ page }) => {
  const st = await openWebMaker(page);
  await page.click('#hfAccountAdd');
  await expect.poll(() => st.calls.some(c => c[0] === '/accounts/add')).toBe(true);
  await expect(page.locator('#hfAccountSel option')).toHaveCount(3);
  await expect(page.locator('#hfAccountSel')).toHaveValue('new00001');
  await expect(page.locator('#hfHelper')).toContainText('te***@naver.com');
});

test('계정 빼기: 확인을 받은 뒤 도우미에 알리고 설치한 계정으로 돌아간다', async ({ page }) => {
  const st = await openWebMaker(page);
  await page.locator('#hfAccountSel').selectOption('abc12345');
  await expect(page.locator('#hfAccountRemove')).toBeVisible();
  page.once('dialog', d => d.accept());
  await page.click('#hfAccountRemove');
  await expect.poll(() => st.calls.some(c => c[0] === '/accounts/remove' && c[1] === 'abc12345')).toBe(true);
  await expect(page.locator('#hfAccountSel option')).toHaveCount(1);
  await expect(page.locator('#hfAccountSel')).toHaveValue('main');
});

test('예전 판 도우미(v6)에는 계정 고르기가 보이지 않는다', async ({ page }) => {
  await openWebMaker(page, { version: 6 });
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await expect(page.locator('#hfAccounts')).toHaveCount(0);
});
