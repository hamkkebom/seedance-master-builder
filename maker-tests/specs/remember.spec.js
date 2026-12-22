import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, openMaker, passGate, MAKER_FILE, MAKER_URL } from './helpers.js';

/* 로그인 기억은 웹 주소로 연 메이커에서만 (파일로 연 메이커는 다른 내려받은 HTML과 저장소를 같이 쓴다) */
const WEB = 'http://localhost:5500/seedance-master-builder.html';
async function serveWeb(page) {
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
}

/* 편의: 비밀번호 로그인은 12시간 기억하고, 대화·기획 카드·메이커 상태는 새로고침해도 이어진다 */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const TOKEN = 'mk1.9999999999999.' + 'b'.repeat(64);
const PLAN = {
  kind: '단편 드라마', goal: '유튜브 쇼츠', ratio: '9:16', duration: '15s',
  subject: '30대 여성', event: '연애운을 보고 안심한다', scene: '저녁 카페', dialog: '역시 사주천궁이네', tone: '따뜻함',
  hook: '', cta: '', ending: '웃는 얼굴',
  cuts: [
    { scene: '카페', dialog: '', narration: false, camera: '', light: '', sound: '' },
    { scene: '결과', dialog: '', narration: false, camera: '', light: '', sound: '' },
    { scene: '안도', dialog: '', narration: false, camera: '', light: '', sound: '' },
    { scene: '웃음', dialog: '역시 사주천궁이네', narration: false, camera: '', light: '', sound: '' }
  ],
  photos: [], open: [], overrides: [],
  axes: { task: ['t2v'], duration: ['15s'], genre: ['drama'], lang: ['ko'] }
};

test('비밀번호로 로그인하면 새로고침해도 다시 묻지 않고, 로그아웃하면 다시 묻는다', async ({ page }) => {
  await blockNetwork(page);
  await serveWeb(page);
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; });   // 이 시험들은 설치 안내 화면을 따로 보지 않는다 (helper-gate.spec.js)
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(await page.inputValue('#aiApiKey')).toBe(TOKEN);
  expect(await page.evaluate(() => window.SeedanceRoute && window.SeedanceRoute.via)).toBe('server');
  await page.evaluate(() => SeedanceGate.logout());
  await expect(page.locator('#keyGate')).toBeVisible();
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect(page.locator('#keyGate')).toBeVisible();
});

test('기한이 지난 로그인 기억은 쓰지 않고, 내 키 로그인은 기억하지 않는다', async ({ page }) => {
  await page.addInitScript(token => {
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('seedanceLogin', JSON.stringify({ token, gemini: false, exp: Date.now() - 1000 })); sessionStorage.setItem('seeded', '1'); }
  }, TOKEN);
  await blockNetwork(page);
  await serveWeb(page);
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; });   // 이 시험들은 설치 안내 화면을 따로 보지 않는다 (helper-gate.spec.js)
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await expect(page.locator('#keyGate')).toBeVisible();   // 기한 지난 기억은 쓰지 않음
  await passGate(page);   // 내 키로 로그인
  expect(await page.evaluate(() => localStorage.getItem('seedanceLogin'))).toBeNull();
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect(page.locator('#keyGate')).toBeVisible();
});

test('대화하다 새로고침해도 대화·메이커 선택이 그대로 이어지고, 「＋ 새 대화」를 누르면 지워진다', async ({ page }) => {
  await openMaker(page);
  await page.route('https://api.deepseek.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '좋아요, 이렇게 짜 봤어요.', suggestions: [], plan: PLAN }) } }] })
  }));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.fill('#aiChatInput', '15초 사주 광고');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('이렇게 짜 봤어요');
  const before = await page.evaluate(() => ({ prompt: buildPrompt(), duration: [...state.duration] }));
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await expect(page.locator('#aiChatLog')).toContainText('15초 사주 광고');
  await expect(page.locator('#aiChatLog')).toContainText('이렇게 짜 봤어요');
  const after = await page.evaluate(() => ({ prompt: buildPrompt(), duration: [...state.duration] }));
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession') || '{}').plan)).toBeNull();   // 「글로 시작」은 숨은 기획 카드가 없다 (2026-12-19) — 답에 plan 이 와도 담지 않는다
  await expect(page.locator('#aiChatPlan')).toContainText('15초 사주 광고');           // 왼쪽 열 「하신 말」
  expect(after.duration).toEqual(before.duration);
  expect(after.prompt).toBe(before.prompt);
  await passGate(page);   // 내 키 로그인은 기억하지 않으므로 다시
  page.once('dialog', dialog => dialog.accept());
  await page.click('#aiChatResetBtn');
  expect(await page.evaluate(() => localStorage.getItem('seedanceChatSession'))).toBeNull();
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await expect(page.locator('#aiChatLog')).not.toContainText('15초 사주 광고');
});

test('파일로 연 메이커는 비밀번호 로그인도 기억하지 않는다', async ({ page }) => {
  await blockNetwork(page);
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('seedanceLogin'))).toBeNull();
});
