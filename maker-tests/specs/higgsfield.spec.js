import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openMaker, blockNetwork, passGate, MAKER_FILE } from './helpers.js';

/* Higgsfield 바로 생성: 각자 자기 컴퓨터의 로컬 도우미(127.0.0.1:8766)가 자기 CLI로 만든다.
   짝맞춤 코드 → 복사하면 「바로 생성할까요?」 → 도우미 /generate 로 프롬프트·길이·비율을 보낸다 → 「생성 결과」 탭.
   실제 도우미·Higgsfield는 부르지 않는다 (가짜 응답) */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';

/* 도우미는 웹 주소로 연 메이커에서만 쓴다 → 같은 HTML을 localhost 주소로 내어 준다 */
async function openWebMaker(page, hash = '', beforeLoad = null, platform = 'Win32', setupLater = true) {
  await blockNetwork(page);
  // 설치 안내는 Windows에서만 보인다 → CI(리눅스)에서도 Windows PC처럼 보이게
  await page.addInitScript(p => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => p }); }, platform);
  // 로그인 직후 설치 안내 창은 따로 시험한다 → 다른 시험에서는 「나중에」를 눌러 둔 것처럼
  if (setupLater) await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); });
  if (beforeLoad) await beforeLoad();
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB + hash);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}

async function fakeHelper(page, { items = [], running = true, account = { account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true } } = {}) {
  const sent = { generate: null };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!running) return route.abort();
    const paired = req.headers()['x-helper-token'] === CODE;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version: 1, cli: true, paired });
    if (path === '/pair-confirm') { sent.confirmed = (sent.confirmed || 0) + 1; return ok({ code: CODE }); }
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: '짝맞춤 코드가 맞지 않습니다.' }) });
    if (path === '/account') return ok(Object.assign({ signedIn: true, plan: 'team', credits: 120, usedToday: 1, dailyLimit: 30 }, account));
    if (path === '/list') return ok({ items });
    if (path === '/cost') return ok({ credits: 45 });
    if (path === '/relogin') { sent.relogin = true; return route.fulfill({ status: 202, contentType: 'application/json', body: '{"ok":true}' }); }
    if (path === '/generate') { sent.generate = { body: JSON.parse(req.postData() || '{}'), token: req.headers()['x-helper-token'] }; return ok({ id: 'job-123', status: 'queued' }); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
async function pair(page) {
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE.toLowerCase());
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
}

test('짝맞춤 후 복사하면 「바로 생성할까요?」 → 생성하기로 도우미에 프롬프트·길이·비율을 보내고 결과 탭으로 간다', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfCost')).toContainText('45 크레딧');
  await page.selectOption('#hfRatio', '9:16');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.token).toBe(CODE);
  expect(sent.generate.body.prompt).toContain('【任务类型】');
  expect(sent.generate.body.aspect_ratio).toBe('9:16');
  expect(sent.generate.body.duration).toBeGreaterThanOrEqual(4);
  await expect(page.locator('#aiPanelResults')).toBeVisible();
});

test('「생성 결과」 탭은 내 Higgsfield 기록을 카드로 보여 주고, https가 아닌 영상 주소는 쓰지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page, { items: [
    { id: 'job-a', created_at: '2026-11-29T05:00:00Z', status: 'completed', prompt: '【任务类型】文生视频', params: { duration: 15, aspect_ratio: '9:16', resolution: '720p', generate_audio: true }, video_url: 'https://example.com/a.mp4' },
    { id: 'job-b', created_at: '2026-11-29T05:05:00Z', status: 'in_progress', prompt: '【任务类型】文生视频', params: { duration: 10, aspect_ratio: '16:9', resolution: '720p', generate_audio: false }, video_url: '' },
    { id: 'job-c', created_at: '2026-11-29T05:06:00Z', status: 'completed', prompt: 'x', params: {}, video_url: 'javascript:alert(1)' }
  ] });
  await pair(page);
  await expect(page.locator('.hf-card')).toHaveCount(3);
  await expect(page.locator('.hf-card.st-completed video').first()).toHaveAttribute('src', 'https://example.com/a.mp4');
  await expect(page.locator('.hf-card.st-completed video')).toHaveCount(1);
  await expect(page.locator('.hf-card.st-in_progress')).toContainText('만드는 중');
  await expect(page.locator('#hfCount')).toContainText('3개');
});

test('도우미가 꺼져 있으면 설치·실행 안내를 보이고, 복사해도 생성을 묻지 않는다', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWebMaker(page);
  await fakeHelper(page, { running: false });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('한 번만 설치');
  await expect(page.locator('#hfHelper a[download="시던스-도우미-설치.cmd"]')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');
  await expect(page.locator('#hfHelper a[href="seedance-helper://start"]')).toBeVisible();
  await page.click('#aiTabChat');
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await page.waitForTimeout(600);
  await expect(page.locator('#hfConfirm')).toBeHidden();
});

test('틀린 짝맞춤 코드는 연결되지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', 'WRONG000');
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfPairInput')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('seedanceHfHelperToken'))).toBeNull();
});

test('파일로 연 메이커는 도우미에 짝맞춤 코드를 보내지 않고 웹 주소로 열라고 안내한다', async ({ page }) => {
  await openMaker(page);
  let calls = 0;
  await page.route(`${HELPER}/**`, route => { calls++; return route.abort(); });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('웹 주소로 연 메이커에서만');
  await expect(page.locator('#hfPairInput')).toHaveCount(0);
  expect(calls).toBe(0);
});

test('도우미가 정해진 계정으로 고정돼 있는데 다른 계정으로 로그인돼 있으면 바꾸라고 안내하고 생성을 묻지 않는다', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWebMaker(page);
  const sent = await fakeHelper(page, { account: { account: 'me***@gmail.com', locked: true, lockedAccount: 'te***@team.com', accountOk: false } });
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE);
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('정해진 Higgsfield 계정(te***@team.com)으로 로그인해 주세요');
  await page.click('#hfHelper button:has-text("다시 로그인")');
  await expect.poll(() => sent.relogin).toBe(true);
  await expect(page.locator('.hf-card')).toHaveCount(0);
  await page.click('#aiTabChat');
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await page.waitForTimeout(600);
  await expect(page.locator('#hfConfirm')).toBeHidden();
});

test('설치 스크립트가 연 주소(#hfpair=코드)로 들어오면 코드를 넣지 않아도 연결되고, 주소에서 코드가 지워진다', async ({ page }) => {
  await openWebMaker(page, `#hfpair=${CODE}`, () => fakeHelper(page));
  expect(page.url()).not.toContain('hfpair');
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await expect(page.locator('#hfPairInput')).toHaveCount(0);
});

test('도우미 설치 파일의 지문(SHA-256)이 지금 파일과 맞는다 — 고친 뒤 node tools/stamp-helper.mjs 를 잊지 않게', () => {
  const script = fileURLToPath(new URL('../../tools/stamp-helper.mjs', import.meta.url));
  expect(() => execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' })).not.toThrow();
});

test('주소에 틀린 코드(#hfpair=)를 심어도 저장하지 않는다 (다른 사이트가 연결을 끊지 못하게)', async ({ page }) => {
  await openWebMaker(page, '#hfpair=WRONG000', () => fakeHelper(page));
  expect(page.url()).not.toContain('hfpair');
  expect(await page.evaluate(() => localStorage.getItem('seedanceHfHelperToken'))).toBeNull();
});

test('Windows가 아닌 컴퓨터에는 설치 버튼 대신 「Windows에서만」 안내를 보인다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page, { running: false }), 'MacIntel');
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('Windows 컴퓨터에서만');
  await expect(page.locator('#hfHelper a[download]')).toHaveCount(0);
});

test('비밀번호(또는 키)로 로그인했는데 도우미가 없으면 바로 설치 안내 창이 뜨고, 「나중에」로 닫힌다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page, { running: false }), 'Win32', false);
  const dlg = page.locator('#hfSetup');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('한 번만 설치');
  await expect(dlg.locator('a[download="시던스-도우미-설치.cmd"]')).toBeVisible();
  await dlg.locator('button:has-text("나중에")').click();
  await expect(dlg).toHaveCount(0);
});

test('로그인했을 때 도우미가 이미 연결돼 있으면 설치 안내 창을 띄우지 않는다', async ({ page }) => {
  await page.addInitScript(code => { localStorage.setItem('seedanceHfHelperToken', code); }, CODE);
  await openWebMaker(page, '', () => fakeHelper(page), 'Win32', false);
  await page.waitForTimeout(800);
  await expect(page.locator('#hfSetup')).toHaveCount(0);
});

test('「🔗 이 컴퓨터와 연결하기」를 누르면 (도우미 화면 확인 뒤) 코드를 넣지 않아도 연결되고 「🎞 영상 만들기」 버튼이 생긴다', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page); });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfMakeBtn')).toBeHidden();
  await page.click('#hfConnectBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  expect(sent.confirmed).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('seedanceHfHelperToken'))).toBe(CODE);
  await expect(page.locator('#hfMakeBtn')).toBeVisible();
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
});

test('로그인했는데 도우미는 있고 연결이 안 돼 있으면, 로그인 직후 창에 「연결하기」 버튼이 뜬다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page), 'Win32', false);
  const dlg = page.locator('#hfSetup');
  await expect(dlg).toBeVisible();
  await dlg.locator('#hfConnectBtn').click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('#hfMakeBtn')).toBeVisible();
});
