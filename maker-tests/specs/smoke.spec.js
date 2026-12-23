import { test, expect } from '@playwright/test';
import { collectErrors, openMaker, chooseSeedance } from './helpers.js';
/* 이 파일은 Seedance 2.5 흐름을 시험한다 — 기본 도구가 Happy Wan(2026-12-15)이 되어 Seedance 를 골라 둔 사람으로 연다 */
test.beforeEach(({ page }) => chooseSeedance(page));

test('메이커가 오류 없이 열리고 탭 6개(글·그림·음악·영상으로 시작·만든 영상·편집)가 순서대로 등록된다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  expect(await page.evaluate(() => AITabs.list())).toEqual(['chat', 'board', 'music', 'upgrade', 'results', 'edit']);
  await expect(page.locator('#aiTabs .ai-tab')).toHaveText(['💬 글로 시작', '🎨 그림으로 시작', '🎵 음악으로 시작', '🎬 영상으로 시작', '🎞 만든 영상', '✂ 편집']);
  await expect(page.locator('#aiPanelChat')).toBeVisible();   // 자유대화가 기본
  await expect(page.locator('#aiPanelUpgrade')).toBeHidden();
  expect(await page.evaluate(() => AXES.length)).toBe(44);
  expect(await page.evaluate(() => lastPromptCn)).toContain('【任务类型】');
  expect(errors).toEqual([]);
});

test('탭 전환·방향키가 동작하고 자유대화 탭을 열면 대화창이 그려진다', async ({ page }) => {
  await openMaker(page);
  await page.click('#aiTabChat');
  await expect(page.locator('#aiPanelChat')).toBeVisible();
  await expect(page.locator('#aiPanelUpgrade')).toBeHidden();
  await expect(page.locator('#aiChatLog > *').first()).toBeVisible();
  await page.locator('#aiTabChat').press('ArrowRight');
  await expect(page.locator('#aiTabBoard')).toBeFocused();
  await expect(page.locator('#aiPanelBoard')).toBeVisible();
  await page.click('#aiTabUpgrade');
  await expect(page.locator('#aiPanelUpgrade')).toBeVisible();
  /* 왼쪽 열의 기획 카드 자리는 탭마다 바뀐다: 업그레이드 = 영상 A, 콘티 = 콘티, 음악 = 음악 목록, 자유대화 = 기획 카드 */
  await expect(page.locator('#railUpgrade')).toBeVisible();
  await expect(page.locator('#railTabPlan')).toHaveText(/🎬 영상 A/);
  await page.click('#aiTabBoard');
  await expect(page.locator('#railBoard')).toBeVisible();
  await expect(page.locator('#railUpgrade')).toBeHidden();
  await expect(page.locator('#railTabPlan')).toHaveText(/🎨 콘티/);
  /* 세부 조정을 보고 있다가 음악 탭으로 가도 왼쪽은 음악 목록으로 바로 바뀐다 */
  await page.click('#railTabAxes');
  await page.click('#aiTabMusic');
  await expect(page.locator('#railMusic')).toBeVisible();
  await expect(page.locator('#railBoard')).toBeHidden();
  await expect(page.locator('#railTabPlan')).toHaveText(/🎵 음악/);
  await expect(page.locator('#railTabPlan')).toHaveAttribute('aria-selected', 'true');
  await page.click('#aiTabChat');
  await expect(page.locator('#railPlan')).toBeVisible();
  await expect(page.locator('#railBoard')).toBeHidden();
  await expect(page.locator('#railMusic')).toBeHidden();
  await expect(page.locator('#railTabPlan')).toHaveText(/📝 하신 말/);
});

test('업그레이드 탭 입력칸에서 Enter를 눌러도 페이지가 새로고침되거나 다른 탭이 실행되지 않는다', async ({ page }) => {
  await openMaker(page);
  await page.click('#aiTabUpgrade');
  await page.evaluate(() => { window.__alive = true; });
  const statusBefore = await page.locator('#aiStatus').textContent();
  await page.locator('#upLink').press('Enter');   // 왼쪽 「🎬 영상 A」의 빈 링크 칸 — 아무 일도 없어야 한다
  expect(await page.evaluate(() => window.__alive)).toBe(true);
  await expect(page.locator('#aiStatus')).toHaveText(statusBefore);
  /* 가운데 대화 입력칸(만들기 폼 안)의 Enter는 이 탭이 받는다 — 폼 제출(다른 탭 실행)로 번지지 않는다 */
  await page.locator('#upChatInput').press('Enter');
  expect(await page.evaluate(() => window.__alive)).toBe(true);
  await expect(page.locator('#aiStatus')).toContainText('메시지를 입력하세요');
});

test('저장 프리셋 이름의 HTML은 글자로만 보이고 실행되지 않는다', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => {
    localStorage.setItem('seedance_presets_v1', JSON.stringify([{ name: '<img src=x onerror="window.__xss=1">위험', axes: {} }]));
  });
  await page.click('#hdMenu');
  await page.click('#hdMenuPanel [data-hd=preset]');
  await expect(page.locator('#presetList .pi-name')).toHaveText('<img src=x onerror="window.__xss=1">위험');
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
});
