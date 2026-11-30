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
