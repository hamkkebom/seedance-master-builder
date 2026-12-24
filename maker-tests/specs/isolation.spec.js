import { test, expect } from '@playwright/test';
import { blockNetwork, passGate, writeVariant, chooseSeedance } from './helpers.js';
/* 이 파일은 Seedance 2.5 흐름을 시험한다 — 기본 도구가 Happy Wan(2026-12-15)이 되어 Seedance 를 골라 둔 사람으로 연다 */
test.beforeEach(({ page }) => chooseSeedance(page));

/* 탭 스크립트 하나를 일부러 고장 내도 메이커 본체와 다른 탭은 그대로 동작해야 한다 */
async function expectMakerAlive(page) {
  await page.waitForFunction(() => document.querySelectorAll('#slots > *').length > 0);
  expect(await page.evaluate(() => lastPromptCn)).toContain('【任务类型】');   // 이야기를 쓰기 전이라 화면에는 내지 않는다
  expect(await page.evaluate(() => typeof renderBuiltinPresets)).toBe('function');   // 본체 뒷부분(프리셋)까지 실행됨
}

test('업그레이드 탭이 불러오는 중 오류를 내면 그 탭만 빠진다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'upgrade-throws', html =>
    html.replace("const GEMINI_MODEL = 'gemini-3.8-flash';", "throw new Error('고장 시험');\nconst GEMINI_MODEL = 'gemini-3.8-flash';"));
  await blockNetwork(page);
  await page.goto(url);
  await expectMakerAlive(page);
  expect(await page.evaluate(() => AITabs.list())).toEqual(['chat', 'board', 'music', 'results', 'edit']);
  await expect(page.locator('#aiPanelUpgrade')).toBeHidden();
  await expect(page.locator('#aiStatus')).toContainText('「영상으로 시작」 탭을 불러오지 못했습니다');
  await passGate(page);
  await page.click('#aiTabChat');
  await expect(page.locator('#aiPanelChat')).toBeVisible();
});

test('로그인 통행증 표가 고장 나도 메이커 본체와 글로 시작 탭은 불러온다 (표 둘은 서로 다른 script)', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'pass-throws', html => html.replace('window.SeedancePass = (() => {', "throw new Error('고장 시험');\nwindow.SeedancePass = (() => {"));
  await blockNetwork(page);
  await page.goto(url);
  await expectMakerAlive(page);
  expect(await page.evaluate(() => [typeof window.SeedancePass, Object.keys(window.SeedanceModels).length, AITabs.list()])).toEqual(['undefined', 5, ['chat', 'music', 'upgrade']]);
});

test('자유대화 탭에 문법 오류가 있어도 나머지는 동작한다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'chat-syntax', html =>
    html.replace('let chatDefaultOverrides = new Set();', 'let chatDefaultOverrides = new Set(;'));
  await blockNetwork(page);
  await page.goto(url);
  await expectMakerAlive(page);
  expect(await page.evaluate(() => AITabs.list())).toEqual(['board', 'music', 'upgrade', 'results', 'edit']);
  await expect(page.locator('#aiStatus')).toContainText('「글로 시작」 탭을 불러오지 못했습니다');
  await passGate(page);
  /* 시즌2에서 「자유대화로 기획」 바로가기는 화면에 내지 않지만(AI 탭과 중복) 처리기는 남아 있다 — 대화 탭이 없어도 오류를 내지 않는지 그대로 본다 */
  await page.locator('#chatOpenBtn').dispatchEvent('click');
  await page.click('#aiTabUpgrade');
  await expect(page.locator('#aiPanelUpgrade')).toBeVisible();
});

test('콘티 탭이 불러오는 중 오류를 내도 음악 탭은 제자리에 등록된다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'board-throws', html =>
    html.replace("const LABEL_KEY = 'seedanceBoards';", "throw new Error('고장 시험');\nconst LABEL_KEY = 'seedanceBoards';"));
  await blockNetwork(page);
  await page.goto(url);
  await expectMakerAlive(page);
  expect(await page.evaluate(() => AITabs.list())).toEqual(['chat', 'music', 'upgrade', 'results', 'edit']);
  await expect(page.locator('#aiStatus')).toContainText('「그림으로 시작」 탭을 불러오지 못했습니다');
  await passGate(page);
  await page.click('#aiTabMusic');
  await expect(page.locator('#aiPanelMusic')).toBeVisible();
  await expect(page.locator('#muChatLog')).toContainText('배경음악');
});

test('음악 탭이 불러오는 중 오류를 내면 그 탭만 빠진다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'music-throws', html =>
    html.replace('const MU_POLL_MS = 10000;', "throw new Error('고장 시험');\nconst MU_POLL_MS = 10000;"));
  await blockNetwork(page);
  await page.goto(url);
  await expectMakerAlive(page);
  expect(await page.evaluate(() => AITabs.list())).toEqual(['chat', 'board', 'upgrade', 'results', 'edit']);
  await expect(page.locator('#aiPanelMusic')).toBeHidden();
  await expect(page.locator('#aiStatus')).toContainText('「음악으로 시작」 탭을 불러오지 못했습니다');
  await passGate(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#aiPanelBoard')).toBeVisible();
});

test('탭 스크립트 안의 이름은 밖으로 새지 않는다 (다른 스크립트와 이름이 겹쳐도 안전)', async ({ page }) => {
  await blockNetwork(page);
  await page.goto(writeVariant(test.info(), 'same', html => html.replace('<title>', '<title> ')));
  await expectMakerAlive(page);
  const leaked = await page.evaluate(() => ['upAnalyze', 'callGemini', 'sendChatMessage', 'chatPlan', 'onceSubmit', 'muSend', 'muBrief', 'muMake'].filter(name => {
    try { return typeof eval(name) !== 'undefined'; } catch { return false; }
  }));
  expect(leaked).toEqual([]);
});
