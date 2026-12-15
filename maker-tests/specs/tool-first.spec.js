import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMaker, blockNetwork, passGate, collectErrors, writeVariant, MAKER_FILE } from './helpers.js';

/*
 * 영상 도구 먼저 고르기 (tool-first) — .omc/plans/tool-first-prompt.md
 * 시작할 때 도구(Seedance 2.5 · MAGI-2 · Happy Wan)를 고르고, 그 도구 형식으로 프롬프트를 쓴다.
 * 실제 도우미·Higgsfield·DeepSeek 는 부르지 않는다 (가짜 응답) — 생성 크레딧을 쓰지 않는다
 */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';

async function openWebMaker(page, beforeLoad = null) {
  await blockNetwork(page);
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }); });
  await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; });
  if (beforeLoad) await beforeLoad();
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}
async function fakeHelper(page, { version = 8 } = {}) {
  const sent = { generate: null, costs: [] };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const paired = req.headers()['x-helper-token'] === CODE;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (path === '/pair-confirm') return ok({ code: CODE });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"x"}' });
    if (path === '/account') return ok({ signedIn: true, plan: 'team', credits: 500, usedToday: 1, dailyLimit: 30, account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true });
    if (path === '/list') return ok({ items: [] });
    if (path === '/cost') { const q = Object.fromEntries(new URL(req.url()).searchParams); sent.costs.push(q); return ok({ credits: 10 }); }
    if (path === '/generate') { sent.generate = { body: JSON.parse(req.postData() || '{}') }; return ok({ id: 'job-1', status: 'queued' }); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
async function pair(page) {
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE.toLowerCase());
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await page.click('#aiTabChat');
}
const pickTool = (page, id) => page.click(`#toolPicker .tp-btn[data-tool="${id}"]`);
async function useDrama(page, seconds) {
  await page.evaluate(sec => {
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama');
    applySelection({ axes: pr.basic });
    if (sec) setMakerDurationSeconds(sec, toolMax());
  }, seconds || 0);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
}

/* ---------- 1단계: 도구 상태 · 고르기 · 길이 · 만들기 창 기본값 ---------- */

test('처음 열면 헤더에 도구 세 개가 있고 Seedance 2.5가 골라져 있다 · 고른 값은 새로고침 뒤에도 남는다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  await expect(page.locator('#toolPicker .tp-btn')).toHaveCount(3);
  await expect(page.locator('#toolPicker .tp-btn b')).toHaveText(['Seedance 2.5', 'MAGI-2', 'Happy Wan']);
  await expect(page.locator('#toolPicker .tp-btn[data-tool="seedance_2_5"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
  await pickTool(page, 'happy_wan');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('seedance.videoTool.v1'))).toBe('happy_wan');
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

test('VIDEO_TOOLS 와 결과 탭의 VIDEO_MODELS 는 id · 한 번에 만드는 길이가 같다', async ({ page }) => {
  await openMaker(page);
  const tools = await page.evaluate(() => VIDEO_TOOLS.map(t => `${t.id}:${t.max}`));
  /* VIDEO_MODELS 는 결과 탭 스크립트 안에 있어 밖에서 안 보인다 — 파일 글에서 읽는다 */
  const html = readFileSync(MAKER_FILE, 'utf8');
  const block = html.slice(html.indexOf('const VIDEO_MODELS = ['), html.indexOf('];', html.indexOf('const VIDEO_MODELS = [')));
  const models = Array.from(block.matchAll(/\{ id: '([a-z0-9_]+)'[^\n]*?max: (\d+)/g)).map(m => `${m[1]}:${m[2]}`);
  expect(models.length).toBe(3);
  expect(tools).toEqual(models);
});

test('길이 상한은 고른 도구를 따른다: Seedance 직접 입력 30초까지 · Happy Wan 45초까지, 편 나누기도 도구 한계로', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const box = document.createElement('input');
    const typed = value => { box.value = String(value); onCustomDurationInput(box, true); return customDurationSeconds; };
    const seedance = { custom: typed(42), p40: planVideoParts({ total: 40 }).map(p => p.seconds), p30: planVideoParts({ total: 30 }).map(p => p.seconds) };
    setMakerTool('happy_wan', { source: 'picker' });
    const wan = { custom: typed(42), over: typed(50), p40: planVideoParts({ total: 40 }).map(p => p.seconds), p60: planVideoParts({ total: 60 }).map(p => p.seconds) };
    return { seedance, wan };
  });
  expect(r.seedance).toEqual({ custom: 30, p40: [30, 10], p30: [30] });
  expect(r.wan).toEqual({ custom: 42, over: 45, p40: [40], p60: [30, 30] });
});

test('Happy Wan 40초에서 Seedance를 고르면 먼저 묻고, 답하기 전에는 도구·길이가 그대로 · 「30초로 줄이기」면 30초', async ({ page }) => {
  await openMaker(page);
  await pickTool(page, 'happy_wan');
  await page.evaluate(() => setMakerDurationSeconds(40, toolMax()));
  expect(await page.evaluate(() => currentDurationPlan().seconds)).toBe(40);
  await pickTool(page, 'seedance_2_5');
  const ask = page.locator('#toolAsk');
  await expect(ask).toContainText('Seedance 2.5는 한 번에 30초까지예요 (지금 40초)');
  expect(await page.evaluate(() => [getMakerTool(), currentDurationPlan().seconds])).toEqual(['happy_wan', 40]);
  /* 「도구 그대로 두기」면 아무것도 바뀌지 않는다 */
  await ask.locator('button', { hasText: '도구 그대로 두기' }).click();
  expect(await page.evaluate(() => [getMakerTool(), currentDurationPlan().seconds])).toEqual(['happy_wan', 40]);
  await pickTool(page, 'seedance_2_5');
  await page.locator('#toolAsk button', { hasText: '30초로 줄이기' }).click();
  expect(await page.evaluate(() => [getMakerTool(), currentDurationPlan().seconds])).toEqual(['seedance_2_5', 30]);
});

test('만들기 창은 고른 도구를 기본 모델로 연다 (세 도구 각각) · Happy Wan 40초는 40초 그대로', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  for (const id of ['seedance_2_5', 'magi_2', 'happy_wan']) {
    await page.evaluate(tool => setMakerTool(tool, { source: 'picker' }), id);
    await page.click('#hfMakeBtn');
    await expect(page.locator(`input[name="hfModel"][value="${id}"]`)).toBeChecked();
    await page.click('#hfCancel');
  }
  /* Happy Wan + 40초 → 창도 40초 · Happy Wan, 31~45초 보기가 보인다 */
  await page.evaluate(() => setMakerDurationSeconds(40, toolMax()));
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfDur')).toHaveValue('40');
  await expect(page.locator('#hfDur option[value="45"]')).not.toHaveAttribute('disabled', '');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body).toMatchObject({ model: 'happy_wan', duration: 40 });
});

test('도우미 옛 판(Happy Wan 모름)에서 Happy Wan을 고르면 칸에 안내가 뜨고, 만들기 창은 쓸 수 있는 모델로 연다', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page, { version: 7 }); });
  await pair(page);
  await useDrama(page);
  await pickTool(page, 'happy_wan');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"] small')).toHaveText('PC 도우미 새 판이 있어야 만들 수 있어요');
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');   // 고르는 것은 막지 않는다 (복사해서 다른 곳에 쓸 수 있다)
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeDisabled();
});

test('노래 영상 기획을 시작하면 도구가 Happy Wan이 되고 알림이 뜬다 · 그 곡에서 Seedance로 바꾸면 다시 열어도 Seedance · 자유대화는 전역 값', async ({ page }) => {
  await openMaker(page);
  await page.click('#aiTabMusic');
  const open = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail: { id: 'song-t1', title: '노을 산책', url: '', seconds: 60, lyrics: '[Verse]\n노을 진 거리', style: 'ballad' } })));
  await open();
  await page.waitForFunction(() => getMakerTool() === 'happy_wan');
  await expect(page.locator('#toastMsg')).toContainText('노래 영상은 Happy Wan으로 시작해요');
  expect(await page.evaluate(() => localStorage.getItem('seedance.videoTool.v1'))).toBeNull();   // 전역 값은 건드리지 않는다
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker' }));
  await page.click('#mvBack');
  await page.click('#aiTabChat');
  await page.waitForFunction(() => getMakerTool() === 'seedance_2_5');
  await page.click('#aiTabMusic');
  await open();
  await page.waitForFunction(() => window.SeedanceChatIsMV && window.SeedanceChatIsMV());
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
});

test('격리: 도구 고르기 스크립트가 고장 나도 프롬프트가 그려지고 메이커는 저장된 도구로 동작한다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'picker-broken', html => html.replace("if (typeof VIDEO_TOOLS === 'undefined' || typeof setMakerTool !== 'function') return;", "throw new Error('고르기 고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await expect(page.locator('#toolPicker .tp-btn')).toHaveCount(0);
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  expect(await page.evaluate(() => lastPromptCn)).toContain('【任务类型】');
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
});

/* ---------- 2단계: 📘 공식 가이드 창 ---------- */

test('공식 가이드: Happy Wan 공식 주소 둘이 정확하고 새 창(noopener)으로 · 확인한 날과 「번역본이 아닙니다」 · 창 글자 수 3,000자 이하', async ({ page }) => {
  await openMaker(page);
  await page.click('#toolGuideBtn');
  const dlg = page.locator('#toolGuide');
  await expect(dlg).toBeVisible();
  await dlg.locator('.tg-tab[data-tool="happy_wan"]').click();
  const links = dlg.locator('.tg-body a');
  const hrefs = await links.evaluateAll(as => as.map(a => [a.getAttribute('href'), a.target, a.rel]));
  expect(hrefs.slice(0, 2).map(h => h[0])).toEqual([
    'https://help.aliyun.com/zh/model-studio/happywan-video-generation-prompt-guide',
    'https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-prompt-guide'
  ]);
  for (const [, target, rel] of hrefs) { expect(target).toBe('_blank'); expect(rel).toContain('noopener'); }
  await expect(dlg).toContainText('2026-12-12');
  await expect(dlg).toContainText('번역본이 아닙니다');
  /* 세 칸 모두 합쳐도 상한 이하 (공식 예시·표를 옮기지 않는다) */
  let total = 0;
  for (const id of ['seedance_2_5', 'magi_2', 'happy_wan']) { await dlg.locator(`.tg-tab[data-tool="${id}"]`).click(); total += (await dlg.innerText()).length; }
  expect(total).toBeLessThanOrEqual(3000);
  /* Seedance 칸은 링크 없이 요약만 (사용자 결정) */
  await dlg.locator('.tg-tab[data-tool="seedance_2_5"]').click();
  await expect(dlg.locator('.tg-body a')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  /* 바깥을 눌러도 닫힌다 */
  await page.click('#toolGuideBtn');
  await page.mouse.click(5, 5);
  await expect(page.locator('#toolGuide')).toHaveCount(0);
});

test('공식 가이드: Happy Wan을 고른 채 열면 Happy Wan 칸이 먼저 · 도구 칸을 다시 그려도 단추가 남는다', async ({ page }) => {
  await openMaker(page);
  await pickTool(page, 'happy_wan');
  await expect(page.locator('#toolGuideBtn')).toHaveCount(1);
  await page.click('#toolGuideBtn');
  await expect(page.locator('#toolGuide .tg-tab').first()).toHaveAttribute('data-tool', 'happy_wan');
  await expect(page.locator('#toolGuide .tg-tab[data-tool="happy_wan"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#toolGuide')).toContainText('（韩语）');
});

test('격리: 공식 가이드 스크립트가 고장 나도 도구 고르기와 메이커는 동작한다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'guide-broken', html => html.replace('const GUIDE_INFO = Object.freeze({', "throw new Error('가이드 고장 시험'); const GUIDE_INFO = Object.freeze({"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await expect(page.locator('#toolGuideBtn')).toHaveCount(0);
  await pickTool(page, 'happy_wan');
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  expect(await page.evaluate(() => lastPromptCn.length)).toBeGreaterThan(100);
});
