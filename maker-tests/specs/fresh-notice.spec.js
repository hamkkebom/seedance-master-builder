import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { MAKER_FILE, blockNetwork, collectErrors, openMaker, passGate } from './helpers.js';

/* 새 버전 알림 (2026-12-26): 켜 둔 창이 배포된 때(Last-Modified)를 다시 물어 더 새것이면 한 줄로 알린다. 저절로 새로고침하지 않는다 */
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const T0 = Date.parse('2026-12-24T10:37:40Z'), MIN = 60 * 1000;
async function openWeb(page) {
  const site = { at: T0, heads: 0, loads: 0 };   // at: 지금 서버에 있는 메이커가 배포된 때
  await page.clock.install({ time: T0 + 60 * MIN });
  await blockNetwork(page);
  await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; });
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => {
    const headers = { 'Last-Modified': new Date(site.at).toUTCString() }, head = route.request().method() === 'HEAD';
    if (head) site.heads += 1; else site.loads += 1;
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers, body: head ? '' : html });
  });
  await page.goto(WEB);
  await ready(page);
  return site;
}
const ready = async page => { await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0); await passGate(page); };
const back = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));   // 다른 창에 갔다가 돌아왔다
const bar = page => page.locator('.fresh-bar');

test('새 배포가 나오면 돌아왔을 때 알리고, 누르면 새 메이커로 바뀐다 — 같은 배포의 몇 초 차이는 새것이 아니다', async ({ page }) => {
  const errors = collectErrors(page), site = await openWeb(page);
  site.at = T0 + 4000;                       // 같은 배포인데 다른 서버가 답했다
  await page.clock.fastForward(5 * MIN);
  await back(page);
  await expect.poll(() => site.heads).toBe(1);
  await expect(bar(page)).toHaveCount(0);
  site.at = T0 + 90 * MIN;
  await back(page);                          // 1분 안에 또 묻지 않는다
  expect(site.heads).toBe(1);
  await page.clock.fastForward(2 * MIN);
  await back(page);
  await expect(bar(page)).toContainText('메이커가 새로워졌어요');
  expect(site.loads).toBe(1);                // 저절로 새로고침하지 않는다
  const loaded = page.waitForEvent('load');
  await bar(page).getByRole('button', { name: '새로고침' }).click();
  await loaded;
  expect(site.loads).toBe(2);
  await ready(page);
  await page.clock.fastForward(5 * MIN);
  await back(page);
  await expect.poll(() => site.heads).toBe(3);
  await expect(bar(page)).toHaveCount(0);    // 이제 새것이다
  expect(errors).toEqual([]);
});

test('창을 계속 보고 있어도 10분마다 묻고, 「나중에」를 누르면 한 시간 뒤에 다시 알린다', async ({ page }) => {
  const site = await openWeb(page);
  site.at = T0 + 90 * MIN;
  await page.clock.fastForward(11 * MIN);
  await expect(bar(page)).toBeVisible();
  await bar(page).getByRole('button', { name: '나중에' }).click();
  await expect(bar(page)).toHaveCount(0);
  await page.clock.fastForward(30 * MIN);
  await back(page);
  await expect(bar(page)).toHaveCount(0);
  await page.clock.fastForward(35 * MIN);
  await back(page);
  await expect(bar(page)).toBeVisible();
});

test('AI 가 답을 쓰는 동안에는 띄우지 않고, 끝나면 띄운다 · 배포된 때를 모르거나 인터넷이 끊기면 조용하다', async ({ page }) => {
  const errors = collectErrors(page), site = await openWeb(page);
  await page.evaluate(() => { window.__busy = true; AITabs.isBusy = () => window.__busy; });
  site.at = T0 + 90 * MIN;
  await page.clock.fastForward(5 * MIN);
  await back(page);
  await expect.poll(() => site.heads).toBe(1);
  await page.clock.fastForward(20 * 1000);
  await expect(bar(page)).toHaveCount(0);
  await page.evaluate(() => { window.__busy = false; });
  await page.clock.fastForward(6 * 1000);
  await expect(bar(page)).toBeVisible();
  /* 알림이 뜬 뒤에 AI 를 부르고 새로고침을 눌렀다 — 답을 잃지 않게 막는다 */
  await page.evaluate(() => { window.__busy = true; });
  await bar(page).getByRole('button', { name: '새로고침' }).click();
  await expect(page.locator('#toastMsg')).toContainText('끝난 뒤에 눌러 주세요');
  expect(site.loads).toBe(1);
  await bar(page).getByRole('button', { name: '나중에' }).click();
  await page.route(WEB, route => (route.request().method() === 'HEAD' ? route.abort() : route.fallback()));
  await page.clock.fastForward(70 * MIN);
  await back(page);
  await expect(bar(page)).toHaveCount(0);
  await page.route(WEB, route => (route.request().method() === 'HEAD' ? route.fulfill({ status: 200, body: '' }) : route.fallback()));
  await page.clock.fastForward(5 * MIN);
  await back(page);
  await expect(bar(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('파일로 연 메이커는 묻지 않는다', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => { window.__heads = 0; const real = window.fetch; window.fetch = function (input, init) { if (init && init.method === 'HEAD') window.__heads += 1; return real.call(this, input, init); }; });
  await back(page);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.__heads)).toBe(0);
});
