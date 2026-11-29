import { test, expect } from '@playwright/test';
import { blockNetwork, MAKER_URL, writeVariant } from './helpers.js';

/* 시작 화면(키 로그인): 들어오기 전에는 뒤 화면을 쓸 수 없고, 키로 로그인하거나
   이 브라우저에 비밀번호로 잠가 둔 키를 풀어서 들어온다. 키는 파일·네트워크로 새지 않는다 */
const DS = 'sk-test-gate-1111';
const GM = 'AIzaGATEgateGATEgate1111';

async function open(page) {
  await blockNetwork(page);
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
}

test('처음엔 시작 화면이 뜨고, DeepSeek 키 없이는 넘어가지 않는다', async ({ page }) => {
  await open(page);
  await expect(page.locator('#keyGate')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('.layout').inert)).toBe(true);
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('DeepSeek API 키를 넣어 주세요');
  await expect(page.locator('#keyGate')).toBeVisible();
});

test('한글이 섞인 키는 「확인 못 함」으로 넘기지 않고 바로 알려 준다', async ({ page }) => {
  await open(page);
  await page.fill('#gateDsKey', 'sk-ㅅㄷㄴㅅ1234');
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('한글이나 빈칸');
  await expect(page.locator('#keyGate')).toBeVisible();
});

test('키로 로그인하면 두 키가 입력칸에 들어가고 확인 표시 뒤 화면이 열린다', async ({ page }) => {
  await open(page);
  await page.fill('#gateDsKey', DS);
  await page.fill('#gateGmKey', GM);
  await page.click('#gateGo');
  await expect(page.locator('.gate-card.done .gate-done')).toBeVisible();
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(await page.evaluate(() => [document.getElementById('aiApiKey').value, document.getElementById('upGeminiKey').value, document.querySelector('.layout').inert]))
    .toEqual([DS, GM, false]);
  await expect(page.locator('#aiConnectState')).toContainText('DeepSeek ✓');
  await expect(page.locator('#aiConnectState')).toContainText('Gemini ✓');
  expect(await page.evaluate(() => localStorage.getItem('seedance_keyvault_v1'))).toBeNull();   // 저장을 켜지 않으면 남기지 않는다
});

test('비밀번호(4413)로 잠가 저장하면 암호문만 남고, 다음엔 비밀번호로 열린다 (틀리면 안 열림)', async ({ page }) => {
  await open(page);
  await page.fill('#gateDsKey', DS);
  await page.fill('#gateGmKey', GM);
  await page.check('#gateSave');
  await page.fill('#gateNewPw', '4413');
  await page.fill('#gateNewPw2', '4413');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  const stored = await page.evaluate(() => localStorage.getItem('seedance_keyvault_v1'));
  expect(stored).toBeTruthy();
  expect(stored).not.toContain(DS);
  expect(stored).not.toContain(GM);

  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect(page.locator('#gateTabPw')).toHaveAttribute('aria-selected', 'true');   // 저장해 둔 키가 있으면 비밀번호부터
  await page.fill('#gatePw', '4414');
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('비밀번호가 맞지 않습니다');
  await expect(page.locator('#keyGate')).toBeVisible();
  await page.fill('#gatePw', '4413');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(await page.evaluate(() => [document.getElementById('aiApiKey').value, document.getElementById('upGeminiKey').value])).toEqual([DS, GM]);
});

test('시작 화면 스크립트가 고장 나도 메이커는 그대로 쓸 수 있다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'gate-throws', html => html.replace("const VAULT_KEY = 'seedance_keyvault_v1';", "throw new Error('고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await expect(page.locator('#keyGate')).toHaveCount(0);
  await page.click('#aiTabChat');
  await expect(page.locator('#aiPanelChat')).toBeVisible();
});
