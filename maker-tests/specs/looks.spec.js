import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE } from './helpers.js';

/* 「그림으로 시작」 1단계의 느낌 고르기 — 견본을 눌러 고르면 빛·색·질감이 재료 그림·콘티·프롬프트에 들어간다.
   고르지 않은 작업은 예전과 똑같아야 한다. 실제 서버는 부르지 않는다 */
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64');
const BRIEF = { what: '할머니가 전화를 받는다', look: '실사 드라마', ratio: '16:9', total: 8, count: 1 };
const MATS = [{ kind: 'person', name: '순자', look: '70대 한국 할머니', voice: '' }, { kind: 'place', name: '거실', look: '작은 거실', voice: '' }];
const PARTS = [{ no: 1, title: '전화', story: '순자가 전화를 받는다.', feeling: '', sec: 8, uses: ['순자', '거실'], shots: [{ from: 0, to: 8, what: '순자가 전화를 받는다.', says: [] }] }];

async function open(page, { images = true, edit = html => html } = {}) {
  await blockNetwork(page);
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceTestPollMs = 150; });
  const html = edit(readFileSync(MAKER_FILE, 'utf8'));
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.route('http://localhost:5500/looks/*.jpg', route => (images ? route.fulfill({ status: 200, contentType: 'image/jpeg', body: JPG }) : route.fulfill({ status: 404, body: '' })));
  await start(page);
}
async function start(page) {
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabBoard');
}
const set = page => page.evaluate(([brief, mats, parts]) => window.__sbTest.set({ step: 3, view: 1, brief, mats, parts }), [BRIEF, MATS, PARTS]);
const seen = page => page.evaluate(() => { const t = window.__sbTest, m = t.get().mats[0]; return { feel: t.get().feel, refs: t.matRefs(m), prompt: t.matPrompt(m), sig: m.job && m.job.sig }; });

test('견본을 누르면 빛·색·질감이 재료 그림에 들어가고, 다시 누르면 예전 그대로다', async ({ page }) => {
  await open(page);
  await set(page);
  const before = await seen(page);
  expect(before.feel).toBeNull();
  expect(before.prompt).toContain('Visual style: 실사 드라마.');
  const card = page.locator('.sb-look[data-look="neutral-pastel"]');
  await card.click();
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await seen(page)).refs.length).toBe(1);
  const on = await seen(page);
  expect(on.prompt).toContain('Visual style: 실사 드라마 — 차분하고 채도 낮은 색의 필름 질감');
  expect(on.prompt).toContain('style only — do not copy its content');
  await page.locator('.sb-look[data-look="bw"]').click();
  expect((await seen(page)).feel.id).toBe('bw');
  await expect(page.locator('.sb-look[aria-pressed="true"]')).toHaveCount(1);
  await page.locator('.sb-look[data-look="bw"]').click();
  expect(await seen(page)).toEqual(before);
});

test('느낌을 바꾸면 그린 재료 그림은 「내용이 바뀜」이 되고, 이야기 점검은 그대로다', async ({ page }) => {
  await open(page);
  await page.evaluate(([brief, mats, parts]) => window.__sbTest.set({ step: 4, view: 1, brief, mats, parts }), [BRIEF, MATS, PARTS]);
  expect(await page.evaluate(() => window.__sbTest.stepOk(3))).toBe(true);
  await page.locator('.sb-look[data-look="street"]').click();
  expect(await page.evaluate(() => [window.__sbTest.stepOk(2), window.__sbTest.stepOk(3)])).toEqual([true, false]);
});

test('새로 고쳐도 고른 느낌과 견본이 남고, 새로 시작하면 빠진다', async ({ page }) => {
  await open(page);
  await set(page);
  await page.locator('.sb-look[data-look="warm-vivid"]').click();
  await expect.poll(async () => (await seen(page)).refs.length).toBe(1);
  await start(page);
  await expect.poll(async () => (await seen(page)).refs.length).toBe(1);
  expect((await seen(page)).feel.name).toBe('따뜻한 필름');
  page.on('dialog', dialog => dialog.accept());
  await page.click('#sbResetBtn');
  expect(await page.evaluate(() => window.__sbTest.get().feel)).toBeNull();
  await expect(page.locator('.sb-look[aria-pressed="true"]')).toHaveCount(0);
});

test('견본 그림을 못 받아도 이름으로 고르고 글로 따른다', async ({ page }) => {
  await open(page, { images: false });
  await set(page);
  const card = page.locator('.sb-look[data-look="theatrical"]');
  await expect(card.locator('b')).toHaveText('무대 조명');
  await card.click();
  await expect(page.locator('#sbStage')).toContainText('견본 그림을 받지 못해');
  const now = await seen(page);
  expect(now.refs).toEqual([]);
  expect(now.prompt).toContain('한쪽에서 비추는 무대 같은 빛');
  expect(now.prompt).not.toContain('reference image');
  await page.locator('#sbStage').getByRole('button', { name: '빼기', exact: true }).click();
  expect((await seen(page)).feel).toBeNull();
});

test('내 그림을 붙이면 고른 느낌 대신 그 그림을 쓴다', async ({ page }) => {
  await open(page);
  await set(page);
  await page.locator('.sb-look[data-look="bw"]').click();
  await page.setInputFiles('#sbFile', { name: '내그림.jpg', mimeType: 'image/jpeg', buffer: JPG });
  await expect.poll(async () => (await seen(page)).feel).toBeNull();
  expect((await seen(page)).refs).toHaveLength(1);
});

test('느낌 고르기 스크립트가 고장 나도 탭은 그대로다', async ({ page }) => {
  await open(page, { edit: html => html.replace("window.SeedanceLooks = {", "throw new Error('고장 시험');\nwindow.SeedanceLooks = {") });
  await set(page);
  await expect(page.locator('.sb-look')).toHaveCount(0);
  await expect(page.locator('.sb-brief')).toContainText('실사 드라마');
  expect((await seen(page)).prompt).toContain('Visual style: 실사 드라마.');
});

test('느낌 이름·설명은 모두 한국어이고, 좁은 화면에서도 옆으로 넘치지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page);
  const looks = await page.evaluate(() => window.SeedanceLooks.list.map(x => x.name + x.hint + x.text));
  expect(looks).toHaveLength(11);
  looks.forEach(text => expect(text).not.toMatch(/[a-z]/i));
  const files = await page.evaluate(() => window.SeedanceLooks.list.map(x => x.img));
  files.forEach(file => expect(existsSync(new URL(`../../${file}`, import.meta.url)), file).toBe(true));   // 견본 파일이 저장소에 있다
  expect(await page.locator('.sb-looks').evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
});
