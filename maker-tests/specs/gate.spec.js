import { test, expect } from '@playwright/test';
import { blockNetwork, MAKER_URL, writeVariant } from './helpers.js';

/* 시작 화면(로그인): 들어오기 전에는 뒤 화면을 쓸 수 없다.
   · 아이디(users.spec.js) 또는 공용 비밀번호 → 중계 서버에서 통행증을 받고, AI 호출은 서버로 간다 (키는 브라우저에 오지 않는다)
   실제 서버는 부르지 않는다 — 서버 주소를 가짜 응답으로 바꾼다 */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const TOKEN = 'mk1.9999999999999.' + 'a'.repeat(64);

async function open(page) {
  await blockNetwork(page);
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
}

test('처음엔 시작 화면(아이디 먼저)이 뜨고, 비밀번호 없이는 넘어가지 않는다', async ({ page }) => {
  await open(page);
  await expect(page.locator('#keyGate')).toBeVisible();
  await expect(page.locator('#gateId')).toBeVisible();
  await page.click('#gateTeam');
  expect(await page.evaluate(() => document.querySelector('.layout').inert)).toBe(true);
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('비밀번호를 넣어 주세요');
  await expect(page.locator('#keyGate')).toBeVisible();
});

test('비밀번호가 틀리면 서버 안내를 보여 주고 들어가지 않는다', async ({ page }) => {
  await open(page);
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: '비밀번호가 맞지 않습니다 (4번 더 틀리면 잠시 잠깁니다).' }) }));
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#gateMsg')).toContainText('4번 더 틀리면');
  await expect(page.locator('#keyGate')).toBeVisible();
});

test('비밀번호로 로그인하면 통행증만 받고, DeepSeek 호출은 중계 서버로 간다 (키는 브라우저에 없음)', async ({ page }) => {
  await open(page);
  let sentPassword = '';
  await page.route(`${PROXY}/login`, async route => {
    sentPassword = JSON.parse(route.request().postData() || '{}').password;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: 9999999999999, gemini: true }) });
  });
  let relayed = null;
  await page.route(`${PROXY}/deepseek/**`, async route => {
    relayed = { url: route.request().url(), auth: route.request().headers().authorization };
    await route.fulfill({ status: 500, body: 'fake' });
  });
  await page.click('#gateTeam');
  await page.fill('#gatePw', '44134413');
  await page.click('#gateGo');
  await expect(page.locator('.gate-card.done .gate-done')).toBeVisible();
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(sentPassword).toBe('44134413');
  expect(await page.evaluate(() => [document.getElementById('aiApiKey').value, document.getElementById('upGeminiKey').value, SeedanceRoute.proxy]))
    .toEqual([TOKEN, TOKEN, PROXY]);
  await expect(page.locator('#aiConnectState')).toContainText('서버 경유');
  await page.fill('#aiChatInput', '비 오는 골목 15초 영상');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  expect(relayed.auth).toBe(`Bearer ${TOKEN}`);
  const [address, query] = relayed.url.split('?');
  expect(address).toBe(`${PROXY}/deepseek/chat/completions`);
  expect(decodeURIComponent(query)).toMatch(/^log=[0-9a-f]{28}~[0-9a-f]{32}~chat~chat\.reply~/);   // 어느 대화 · 어느 단계인지만 (내용은 없다)
});

test('「내 키로 로그인」은 없다: 화면에도 없고, 로그인 전에는 AI를 부르지 못한다', async ({ page }) => {
  await open(page);
  await expect(page.locator('#keyGate')).not.toContainText('내 키');
  await expect(page.locator('#keyGate')).not.toContainText('DeepSeek');
  expect(await page.evaluate(() => [document.getElementById('aiApiKey').closest('.ai-field').hidden, document.getElementById('upGeminiKey').closest('.ai-field').hidden, (window.SeedanceRoute || {}).proxy]))
    .toEqual([true, true, '']);
  await page.evaluate(() => window.SeedanceGate.open('key'));   // 옛 이름으로 열어도 아이디 로그인
  await expect(page.locator('#gateId')).toBeVisible();
});

test('시작 화면 스크립트가 고장 나도 메이커는 그대로 쓸 수 있다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'gate-throws', html => html.replace("const PROXY = typeof MAKER_PROXY_URL === 'string' ? MAKER_PROXY_URL : '';", "throw new Error('고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await expect(page.locator('#keyGate')).toHaveCount(0);
  await expect(page.locator('#aiApiKey').locator('xpath=..')).not.toHaveAttribute('hidden', '');
  await page.click('#aiTabChat');
  await expect(page.locator('#aiPanelChat')).toBeVisible();
});
