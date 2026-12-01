import { test, expect } from '@playwright/test';
import { MAKER_URL, blockNetwork } from './helpers.js';

/* 도우미가 설치되지 않은 컴퓨터는 메이커를 쓰기 전에(대화도 하기 전에) 설치부터 안내하고,
   도우미가 뜨면 저절로 걷힌다. 파일로 연 메이커는 원래 덮지 않으므로 시험 표시로 켠다. */
async function open(page, { health, token } = {}) {
  await blockNetwork(page);
  const state = { health: health || null, started: 0 };
  await page.route('http://127.0.0.1:8766/**', route => state.health
    ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(state.health) })
    : route.abort());
  await page.addInitScript(t => {
    window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 150; window.SeedanceTestLaunchMs = 800;
    if (!window.SeedanceTestLocalAccess) window.SeedanceTestLocalAccess = () => '';   // 시험 브라우저의 실제 허용 상태에 흔들리지 않게 (허용 시험은 따로 정한다)
    if (t) localStorage.setItem('seedanceHfHelperToken', t);
  }, token || '');
  page.on('request', r => { if (r.url().startsWith('seedance-helper:')) state.started++; });
  await page.goto(MAKER_URL);
  return state;
}
const OK = { ok: true, app: 'seedance-hf-helper', version: 6, cli: true, paired: false };

test('도우미가 없으면 설치 안내가 화면을 덮어 대화를 못 하고, 도우미가 뜨면 저절로 걷힌다', async ({ page }) => {
  const state = await open(page);
  const gate = page.locator('#helperGate');
  await expect(gate).toBeVisible();
  await expect(gate).toContainText('먼저 「도우미」를 설치해 주세요');
  await expect(page.locator('#hgDownload')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');
  await expect(page.locator('#aiChatInput')).not.toBeEditable({ timeout: 1000 }).catch(() => {});
  expect(await page.evaluate(() => document.querySelector('.layout').inert)).toBe(true);   // 뒤쪽 메이커는 누를 수 없음
  state.health = OK;                                                                      // 설치가 끝나 도우미가 뜸
  await expect(gate).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector('.layout').inert)).toBe(false);
});

test('도우미가 이미 켜져 있으면 안내가 뜨지 않는다', async ({ page }) => {
  await open(page, { health: OK });
  await page.waitForFunction(() => !!window.SeedanceHelperGate);
  await page.waitForTimeout(400);
  await expect(page.locator('#helperGate')).toHaveCount(0);
});

test('예전 판 도우미면 새 판 설치를 안내한다', async ({ page }) => {
  const state = await open(page, { health: { ...OK, version: 5 } });
  await expect(page.locator('#helperGate')).toContainText('새 판으로 바꿔 주세요');
  state.health = OK;
  await expect(page.locator('#helperGate')).toHaveCount(0);
});

test('연결한 적이 있는 컴퓨터는 설치 대신 도우미를 저절로 켜고, 안 켜지면 설치 안내로 바꾼다', async ({ page }) => {
  await open(page, { token: 'ABCD1234' });
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('도우미를 켜는 중이에요');
  await expect(gate).toContainText('먼저 「도우미」를 설치해 주세요', { timeout: 5000 });
});

/* 실제 Chrome 158에서 본 문제: 「로컬 네트워크 접근」 허용 전에는 도우미가 켜져 있어도 접속이 막혀 「설치해 주세요」로 잘못 안내했다.
   허용 상태를 먼저 보고, 아직 안 물었으면 허용 안내, 차단이면 푸는 방법을 보여 준다 */
async function openWithAccess(page, access) {
  await page.addInitScript(a => { window.__access = a; window.SeedanceTestLocalAccess = () => window.__access; }, access);
  return open(page);
}
test('브라우저 허용 전이면 「설치」가 아니라 「허용을 눌러 주세요」를 보여 주고, 허용 뒤 도우미가 보이면 걷힌다', async ({ page }) => {
  const state = await openWithAccess(page, 'prompt');
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('브라우저에서 「허용」을 눌러 주세요');
  await expect(gate).not.toContainText('설치 파일 받기');
  await expect(page.locator('#hgAllow')).toBeVisible();
  await page.click('#hgAllow');                             // 누르면 접속을 시도한다 (실제로는 이때 브라우저가 허용 창을 띄움)
  await expect(gate).toContainText('허용을 기다리고 있어요');
  state.health = OK;                                        // 허용해서 접속이 되기 시작함
  await expect(gate).toHaveCount(0);
});

test('브라우저가 차단한 상태면 푸는 방법을 안내하고, 허용으로 바뀌면 설치 안내로 넘어간다', async ({ page }) => {
  await openWithAccess(page, 'denied');
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('브라우저가 도우미 연결을 막고 있어요');
  await expect(gate).toContainText('사이트 설정');
  await page.evaluate(() => { window.__access = 'granted'; });
  await expect(gate).toContainText('먼저 「도우미」를 설치해 주세요');   // 허용됐는데 도우미가 없으면 그때 설치 안내
});
