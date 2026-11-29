import { test, expect } from '@playwright/test';
import { blockNetwork, MAKER_URL } from './helpers.js';

/* Higgsfield 바로 생성: 비밀번호 로그인(서버에 Higgsfield 키 있음) → 복사하면 「바로 생성할까요?」 →
   생성하기를 누르면 서버 /hf/generate 로 프롬프트·길이·비율을 보낸다 → 「생성 결과」 탭에 목록이 보인다.
   실제 서버·Higgsfield는 부르지 않는다 (가짜 응답) */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const TOKEN = 'mk1.9999999999999.' + 'b'.repeat(64);

async function loginWithHiggsfield(page, items) {
  await blockNetwork(page);
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: 9999999999999, gemini: false, higgsfield: true }) }));
  await page.route(`${PROXY}/hf/list`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items }) }));
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.fill('#gatePw', '44134413');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
}

test('복사하면 「바로 생성할까요?」 → 생성하기로 서버에 프롬프트·길이·비율을 보내고 결과 탭으로 간다', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await loginWithHiggsfield(page, []);
  await expect(page.locator('#aiConnectState')).toContainText('Higgsfield ✓');
  let sent = null;
  await page.route(`${PROXY}/hf/generate`, async route => {
    sent = { body: JSON.parse(route.request().postData() || '{}'), auth: route.request().headers().authorization };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ request_id: 'req-123', status: 'queued' }) });
  });
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await page.selectOption('#hfRatio', '9:16');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.auth).toBe(`Bearer ${TOKEN}`);
  expect(sent.body.prompt).toContain('【任务类型】');
  expect(sent.body.aspect_ratio).toBe('9:16');
  expect(sent.body.duration).toBeGreaterThanOrEqual(4);
  await expect(page.locator('#aiPanelResults')).toBeVisible();
});

test('「생성 결과」 탭은 서버 기록을 카드로 보여 준다 (완료는 영상, 대기 중은 취소 버튼)', async ({ page }) => {
  await loginWithHiggsfield(page, [
    { request_id: 'req-a', created_at: '2026-11-29T05:00:00Z', status: 'completed', prompt: '【任务类型】文生视频', params: { duration: 15, aspect_ratio: '9:16', resolution: '720p', generate_audio: true }, video_url: 'https://example.com/a.mp4', expires_at: '2026-12-06T05:00:00Z', error: null },
    { request_id: 'req-b', created_at: '2026-11-29T05:05:00Z', status: 'queued', prompt: '【任务类型】文生视频', params: { duration: 10, aspect_ratio: '16:9', resolution: '720p', generate_audio: false }, video_url: null, expires_at: null, error: null }
  ]);
  await page.click('#aiTabResults');
  await expect(page.locator('.hf-card')).toHaveCount(2);
  await expect(page.locator('.hf-card.st-completed video')).toHaveAttribute('src', 'https://example.com/a.mp4');
  await expect(page.locator('.hf-card.st-queued')).toContainText('취소');
  await expect(page.locator('#hfCount')).toContainText('2개');
});

test('내 키로 로그인하면 Higgsfield 바로 생성은 쓰지 않는다 (복사해도 묻지 않음)', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await blockNetwork(page);
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await page.click('#gateTabKey');
  await page.fill('#gateDsKey', 'sk-test-0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await page.waitForTimeout(600);
  await expect(page.locator('#hfConfirm')).toBeHidden();
  await page.click('#aiTabResults');
  await expect(page.locator('#hfNote')).toContainText('비밀번호');
});
