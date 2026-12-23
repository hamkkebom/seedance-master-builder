import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMaker, blockNetwork, passGate, collectErrors, writeVariant, MAKER_FILE, chooseSeedance, chooseChineseHappyWan, writeStoryBeforeMake } from './helpers.js';

test.beforeEach(({ page }) => writeStoryBeforeMake(page));   // 빈 양식으로는 만들 수 없다

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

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
const pickTool = async (page, id) => { await page.click('#hdTool'); await page.click(`#toolPicker .tp-btn[data-tool="${id}"]`); };
const openGuide = async page => { await page.click('#hdMenu'); await page.click('#hdMenuPanel [data-hd=guide]'); };   // 윗줄의 「☰ 도구」 안에 있다
async function useDrama(page, seconds) {
  await page.evaluate(sec => {
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama');
    applySelection({ axes: pr.basic });
    if (sec) setMakerDurationSeconds(sec, toolMax());
  }, seconds || 0);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
}

/* ---------- 1단계: 도구 상태 · 고르기 · 길이 · 만들기 창 기본값 ---------- */

test('처음 쓰는 사람은 Happy Wan으로 시작한다 (2026-12-15 기본) · 헤더에 도구 다섯 개 · 고른 값은 새로고침 뒤에도 남는다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  await expect(page.locator('#toolPicker .tp-btn')).toHaveCount(5);
  await expect(page.locator('#toolPicker .tp-btn b')).toHaveText(['Happy Wan', 'Seedance 2.5', 'MAGI-2', 'Muse Video 2', 'Kling 4.5']);   // Happy Wan 이 맨 앞 · 나중에 더한 것이 뒤 (Kling 4.5 2026-12-22)
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => [getMakerTool(), localStorage.getItem('seedance.videoTool.v2')])).toEqual(['happy_wan', null]);   // 기본값일 뿐 — 저장하지 않는다
  /* 첫 화면의 글도 Happy Wan 형식 */
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  expect(await page.evaluate(() => [lastPromptTool, lastPromptCn.includes('\n分镜设计\n'), lastPromptCn.includes('【任务类型】')])).toEqual(['happy_wan', true, false]);
  await pickTool(page, 'seedance_2_5');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="seedance_2_5"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('seedance.videoTool.v2'))).toBe('seedance_2_5');
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="seedance_2_5"]')).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

test('기본을 바꾸기 전(v1)에 골라 둔 Seedance 는 읽지 않아 Happy Wan 이 골라져 있다 · 만들기 창 선택지도 Happy Wan 이 맨 앞 (2026-12-16)', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('seedance.videoTool.v1', 'seedance_2_5'); localStorage.removeItem('seedance.videoTool.v2'); } catch (error) { /* 저장소 없음 */ } });
  await openMaker(page);
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');
  await expect(page.locator('#toolPicker .tp-btn').first()).toHaveAttribute('data-tool', 'happy_wan');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => [...document.querySelectorAll('#hfModels input[name="hfModel"]')].map(i => i.value))).toEqual(['happy_wan', 'seedance_2_5', 'magi_2', 'muse_video_2_0', 'kling_4_5_preview']);
});

test('이미 골라 둔 도구는 기본값이 바뀌어도 그대로 (Seedance · MAGI-2) · Seedance 글은 buildPrompt 글과 한 글자도 같다', async ({ page }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem('picked')) { localStorage.setItem('seedance.videoTool.v2', 'magi_2'); sessionStorage.setItem('picked', '1'); } });
  await openMaker(page);
  expect(await page.evaluate(() => getMakerTool())).toBe('magi_2');
  await page.addInitScript(() => localStorage.setItem('seedance.videoTool.v2', 'seedance_2_5'));   // 새로고침 직전에 적으면 저장이 늦어 옛 값을 읽을 때가 있다 — 페이지가 열릴 때 적는다
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const r = await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); return { tool: getMakerTool(), written: lastPromptTool, same: lastPromptCn === buildPrompt() }; });
  expect(r).toEqual({ tool: 'seedance_2_5', written: 'seedance_2_5', same: true });
  /* 알 수 없는 값이 저장돼 있으면 기본(Happy Wan) */
  await page.addInitScript(() => localStorage.setItem('seedance.videoTool.v2', 'no_such_tool'));
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');
});

test('도구 표시 없는 글은 여전히 Seedance 형식으로 본다: 상수 LEGACY_TOOL · toolFormatGroup("") · Happy Wan 쓰기 실패 글의 표시', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({ def: DEFAULT_TOOL, legacy: LEGACY_TOOL, empty: toolFormatGroup(''), none: toolFormatGroup(undefined), edit: (() => { applySelection({ axes: { task: ['edit'] } }); return [getMakerTool(), lastPromptTool, lastPromptCn === buildPrompt()]; })() }));
  expect(r).toEqual({ def: 'happy_wan', legacy: 'seedance_2_5', empty: 'seedance', none: 'seedance', edit: ['happy_wan', 'seedance_2_5', true] });
  await expect(page.locator('#formatWarn')).toContainText('아직 Happy Wan 형식으로 못 써요');
});

test('격리: 처음 쓰는 사람(Happy Wan 기본)에서 Happy Wan 쓰기 조각이 고장 나면 Seedance 글 · lastPromptTool 은 seedance_2_5 · 칩도 Seedance 형식', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'writer-broken-default', html => html.replace("if (!f) throw new Error('빌더 재료가 없습니다');", "throw new Error('쓰기 고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const r = await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); return { tool: getMakerTool(), written: lastPromptTool, same: lastPromptCn === buildPrompt() }; });
  expect(r).toEqual({ tool: 'happy_wan', written: 'seedance_2_5', same: true });
  await expect(page.locator('#formatWarn')).toContainText('Happy Wan 형식 쓰기에 문제가 생겨 Seedance 형식으로 보여요');
  await expect(page.locator('#formatChip')).toContainText('Seedance 형식');
});

test('만들기 창(처음 쓰는 사람): Happy Wan을 아는 도우미면 Happy Wan으로 열고 그대로 보낸다 — 초안 확정은 여전히 Seedance만', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toBeHidden();
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.model).toBe('happy_wan');
  expect(sent.generate.body.prompt).toContain('\n分镜设计\n');
  const html = readFileSync(MAKER_FILE, 'utf8');
  expect(html).toContain("if (dlg && dlg.dataset.mode === 'finalize') return DEFAULT_MODEL.id;");
  expect(html).toContain("const DEFAULT_MODEL = VIDEO_MODELS.find(m => m.id === 'seedance_2_5');");   // 초안 확정 · 모르는 id 는 그대로 Seedance
  expect(html).toMatch(/const VIDEO_MODELS = \[[^\n]*\n\s*\{ id: 'happy_wan'/);   // 창의 선택지는 Happy Wan 이 맨 앞
});

test('만들기 창(처음 쓰는 사람): 도우미 옛 판(Happy Wan 모름)이면 Seedance로 열고, Happy Wan 글이라 「다시 쓸까요?」로 알린다', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page, { version: 7 }); });
  await pair(page);
  await useDrama(page);
  expect(await page.evaluate(() => lastPromptTool)).toBe('happy_wan');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeDisabled();
  await expect(page.locator('#hfRetool')).toContainText('이 프롬프트는 Happy Wan 형식으로 쓰였어요. Seedance 2.5 형식으로 다시 쓸까요?');
  await expect(page.locator('#hfGo')).toBeDisabled();
});

test('만들기 창(처음 쓰는 사람): 도구 표시 없는 예전 편(노래 영상 밖)은 Seedance로 열고 묻지 않는다 · Happy Wan을 고르면 「Seedance 2.5 형식 · 예전 글」 제안만', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  const old = [{ n: 1, start: 0, seconds: 20, ratio: '9:16', prompt: '【任务类型】文生视频\n1편 예전 글' }, { n: 2, start: 20, seconds: 20, ratio: '9:16', prompt: '【任务类型】文生视频\n2편 예전 글' }];
  await page.evaluate(list => {
    window.SeedanceVideoPlan = () => ({ mv: false, total: 40, song: null, parts: list });
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
  }, old);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .hf-part')).toHaveCount(2);
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toBeHidden();
  await expect(page.locator('#hfGo')).toBeEnabled();
  await pickModel(page, 'happy_wan');
  await expect(page.locator('#hfRetool')).toContainText('이 프롬프트는 Seedance 2.5 형식으로 쓰였어요');
  await expect(page.locator('#hfRetool')).toContainText('도구 표시가 없는 예전 글이에요');
  await expect(page.locator('#hfGo')).toBeEnabled();   // 예전 글은 제안만
});

test('기획 규칙(처음 쓰는 사람): 도구를 넘기지 않으면 Happy Wan 조각', async ({ page }) => {
  await openMaker(page);
  const now = await page.evaluate(() => window.SeedancePlanningRules());
  expect(now).toContain('[영상 도구: Happy Wan]');
  expect(now).not.toContain('[영상 도구: Seedance 2.5]');
});

test('VIDEO_TOOLS 와 결과 탭의 VIDEO_MODELS 는 id · 한 번에 만드는 길이가 같다', async ({ page }) => {
  await openMaker(page);
  const tools = await page.evaluate(() => VIDEO_TOOLS.map(t => `${t.id}:${t.max}`));
  /* VIDEO_MODELS 는 결과 탭 스크립트 안에 있어 밖에서 안 보인다 — 파일 글에서 읽는다 */
  const html = readFileSync(MAKER_FILE, 'utf8');
  const block = html.slice(html.indexOf('const VIDEO_MODELS = ['), html.indexOf('];', html.indexOf('const VIDEO_MODELS = [')));
  const models = Array.from(block.matchAll(/\{ id: '([a-z0-9_]+)'[^\n]*?max: (\d+)/g)).map(m => `${m[1]}:${m[2]}`);
  expect(models.length).toBe(5);   // Happy Wan · Seedance 2.5 · MAGI-2 · Muse Video 2 · Kling 4.5
  expect(tools).toEqual(models);
});

test('길이 상한은 고른 도구를 따른다: Seedance 직접 입력 30초까지 · Happy Wan 45초까지, 편 나누기도 도구 한계로', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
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
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  await openMaker(page);
  await page.click('#aiTabMusic');
  const open = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail: { id: 'song-t1', title: '노을 산책', url: '', seconds: 60, lyrics: '[Verse]\n노을 진 거리', style: 'ballad' } })));
  await open();
  await page.waitForFunction(() => getMakerTool() === 'happy_wan');
  await expect(page.locator('#toastMsg')).toContainText('노래 영상은 Happy Wan으로 시작해요');
  expect(await page.evaluate(() => localStorage.getItem('seedance.videoTool.v2'))).toBe('seedance_2_5');   // 전역 값(골라 둔 Seedance)은 건드리지 않는다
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
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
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
  await openGuide(page);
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
  await openGuide(page);
  await page.mouse.click(5, 5);
  await expect(page.locator('#toolGuide')).toHaveCount(0);
});

test('공식 가이드: Happy Wan을 고른 채 열면 Happy Wan 칸이 먼저 · 도구 칸을 다시 그려도 단추가 남는다', async ({ page }) => {
  await openMaker(page);
  await pickTool(page, 'happy_wan');
  await expect(page.locator('#toolGuideBtn')).toHaveCount(1);
  await openGuide(page);
  await expect(page.locator('#toolGuide .tg-tab').first()).toHaveAttribute('data-tool', 'happy_wan');
  await expect(page.locator('#toolGuide .tg-tab[data-tool="happy_wan"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#toolGuide')).toContainText('(Korean)');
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

/* ---------- 3단계: 재료 목록 + Happy Wan 쓰기 조각 ---------- */

/* 스냅샷의 「콘텐츠·타임라인·23초」 사례 (prompt-snapshot.spec.js 와 같은 값) — 두 사람이 한국어로 말한다 */
async function fillSaju(page) {
  await page.evaluate(() => {
    const preset = BUILTIN_PRESETS.find(item => item.id === 'saju_v3');
    applySelection({ axes: preset.full });
    setMakerDurationSeconds(23);
    setMakerRatio('9:16');
    const fill = (id, value) => { const el = document.getElementById(id); if (el) el.value = value; };
    fill('ci_subject', '韩国年轻情侣与女方父母');
    fill('ci_event', '父亲反对后因사주천궁的궁합结果转为支持');
    fill('ci_scene', '白天的韩国家庭客厅');
    renderPrompt();
    const rows = document.querySelectorAll('#timelineWrap .tl-row');
    rows[0].querySelector('.tl-scene').value = '父亲站起来指着男友';
    rows[0].querySelector('.tl-dialog').value = '이 결혼 절대 허락 못한다!';
    rows[1].querySelector('.tl-scene').value = '手机屏幕显示사주천궁';
    rows[1].querySelector('.tl-dialog').value = '두 분 궁합은 천생연분입니다!';
    rows[1].querySelector('.tl-mode').value = 'vo';
    rows[1].querySelector('.tl-sfx').value = '<手机铃声>';
    renderPrompt();
  });
}
const writeAs = (page, tool) => page.evaluate(id => { setMakerTool(id, { source: 'picker' }); renderPrompt(); return { text: lastPromptCn, tool: lastPromptTool, seedance: buildPrompt() }; }, tool);

test('MAGI-2 글은 모든 프리셋에서 Seedance 글과 한 글자도 같다', async ({ page }) => {
  await openMaker(page);
  const diffs = await page.evaluate(() => BUILTIN_PRESETS.flatMap(p => ['basic', 'full'].filter(m => p[m]).map(m => {
    applySelection(Object.assign({ axes: p[m] }, p.params ? { params: p.params } : {}));
    setMakerTool('seedance_2_5', { source: 'picker' }); renderPrompt(); const a = lastPromptCn;
    setMakerTool('magi_2', { source: 'picker' }); renderPrompt(); const b = lastPromptCn;
    return a === b && a === buildPrompt() ? null : `${p.id}-${m}`;
  })).filter(Boolean));
  expect(diffs).toEqual([]);
});

test('Happy Wan 글: 공식 고급 공식 차례 · 시간 붙은 컷 머리 · 컷 수가 Seedance와 같다 · Seedance 칸 이름은 없다', async ({ page }) => {
  await openMaker(page);
  await fillSaju(page);
  const r = await writeAs(page, 'happy_wan');
  expect(r.tool).toBe('happy_wan');
  for (const head of ['概要：', '\n整体设定\n', '\n分镜设计\n']) expect(r.text).toContain(head);
  for (const head of ['【概述】', '【全局设定】', '【分镜】']) expect(r.text).not.toContain(head);
  for (const head of ['【任务类型】', '【负向控制】', '【生成目标】', '【声音】']) expect(r.text).not.toContain(head);
  expect(r.text).toMatch(/镜头 1（0:00–0:0\d）[^：]/);
  expect((r.text.match(/^镜头 \d+/gm) || []).length).toBe((r.seedance.match(/^镜头 \d+/gm) || []).length);
  await expect(page.locator('#formatChip')).toHaveText('✍️ Happy Wan 형식');
});

test('Happy Wan 대사: 한국어는 글자 그대로 「」 안 · 줄마다 （韩语） · 한글 든 { } 없음 · 효과음 {手机铃声} · 내레이션은 旁白（画外音', async ({ page }) => {
  await openMaker(page);
  await fillSaju(page);
  const { text } = await writeAs(page, 'happy_wan');
  const line = text.split('\n').find(l => l.includes('이 결혼 절대 허락 못한다!'));
  expect(line).toContain('「이 결혼 절대 허락 못한다!」');
  expect(line).toContain('（韩语）');
  expect(text).not.toMatch(/\{[^}]*[가-힣][^}]*\}/);
  expect(text).toContain('{手机铃声}');
  expect(text).not.toContain('<手机铃声>');
  const vo = text.split('\n').find(l => l.includes('두 분 궁합은 천생연분입니다!'));
  expect(vo).toContain('旁白（画外音，韩语');
  expect(vo).not.toContain('口型');
});

/* 2026-12-15 독립 채점 결함3: 말투·빠르기 축 한 문장을 모든 대사 ［］에 복사하던 것을 고쳤다 — 그 사람의 말하는 방식은 主体 에 한 번, ［］는 줄마다의 delivery 만 (원문 p5:1966–1967) */
test('Happy Wan 대사 언어: 영어는 （英语）, 중국어는 언어 표시 없음 · 말투·빠르기 축은 대사마다 ［］로 복사하지 않고 主体 에 한 번', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const setup = (lang, extra) => {
      applySelection({ axes: Object.assign({ task: ['t2v'], duration: ['10s'], lang: [lang] }, extra || {}) });
      const rows = document.querySelectorAll('#timelineWrap .tl-row');
      rows[0].querySelector('.tl-scene').value = '女孩看着镜头';
      rows[0].querySelector('.tl-dialog').value = lang === 'zh' ? '你好啊' : 'Hello there';
      setMakerTool('happy_wan', { source: 'picker' });
      renderPrompt();
      return lastPromptCn;
    };
    const voiceKey = AXES.find(a => a.id === 'voice').options[0].k;
    const speedKey = AXES.find(a => a.id === 'speaker').options.find(o => /语速/.test(o.value)).k;
    return { en: setup('en'), zh: setup('zh'), plain: setup('ko'), directed: setup('ko', { voice: [voiceKey], speaker: [speedKey] }) };
  });
  expect(r.en).toContain('（英语）');
  expect(r.zh).toContain('「你好啊」');
  expect(r.zh).not.toMatch(/（[^）]*语）：/);
  expect(r.plain).not.toContain('［');
  expect(r.plain).not.toContain('表演提示');
  expect(r.directed).not.toContain('［');
  expect(r.directed.startsWith('概要：')).toBe(true);
  expect(r.directed.split('\n').find(l => l.startsWith('主体：'))).toContain('说话方式：');
});

test('Happy Wan: 축을 최소로(작업·길이만) 고르면 늘 붙는 문장(不要·口型·字幕)이 하나도 없다', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    applySelection({ axes: { task: ['t2v'], duration: ['10s'] } });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  });
  for (const word of ['不要', '口型', '字幕']) expect(text).not.toContain(word);
});

test('Happy Wan 노래 편: @音频1 · 가사 시간 목록 · 얼굴·입·립싱크 금지 문구 없음', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    applySelection({ axes: { task: ['t2v'], duration: ['30s'], lang: ['none'] } });
    setMakerSongPart({ seconds: 30, from: 12, to: 42, lyrics: ['노을 진 거리', '', '너를 기다려'], part: 1, parts: 2, timed: true });
    setMakerPartInfo({ part: 1, parts: 2 });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  });
  expect(text).toContain('@音频1：使用@音频1作为整段视频的背景音乐（共30秒）');   // 새 이야기 채점 D: 잘라 붙인 소리라 「第12秒到第42秒」를 쓰지 않는다 (원문 p2:555·p2:563)
  expect(text).not.toContain('第12秒到第42秒');
  expect(text).toContain('背景音乐就是@音频1这首歌');
  expect(text).toMatch(/镜头 1（0:00–[^\n]*「노을 진 거리」/);   // 2026-12-15 독립 채점 결함9: 가사는 컷 안에 「」로 (예전 【歌曲】 시간 목록 대신)
  expect(text).toContain('是全片2段中的第1段');   // 5회차 채점 2: 편 概要 은 그 편 이야기만
  for (const ban of ['不唱歌', '不对口型', '不开口说话', '面部特写', '不张嘴', '【禁止】']) expect(text).not.toContain(ban);
});

test('Happy Wan: 사진 참조는 처음부터 @图片1 로 쓰고, 보낼 때 바꾸는 adaptPrompt 는 그 글을 건드리지 않는다', async ({ page }, testInfo) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    applySelection({ axes: { task: ['r2v'], duration: ['10s'], refmat: [AXES.find(a => a.id === 'refmat').options.find(o => /^图N/.test(o.value)).k] } });
    const box = document.getElementById('ci_refcount'); if (box) box.value = '2';
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  });
  expect(text).toContain('@图片1');
  expect(text).not.toMatch(/图(?!片)\s*\d/);
  /* adaptPrompt 는 결과 탭 안에 있어 밖에서 안 보인다 — 같은 정규식을 파일에서 꺼내 시험한다 */
  const html = readFileSync(MAKER_FILE, 'utf8');
  const body = /if \(m\.typedRefs\) out = out(\.replace\([^\n]+\));/.exec(html)[1];
  const adapt = new Function('out', `return out${body};`);
  expect(adapt(text)).toBe(text);
});

test('Happy Wan: 글이 25,000자를 넘으면 붉은 경고가 뜨고 만들기 창에서 Happy Wan으로 만들 수 없다', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.evaluate(() => {
    setMakerTool('happy_wan', { source: 'picker' });
    document.getElementById('ci_subject').value = '很长的主体描述'.repeat(4000);
    renderPrompt();
  });
  expect(await page.evaluate(() => lastPromptCn.length)).toBeGreaterThan(25000);
  await expect(page.locator('#formatMemo .fm-red')).toContainText('25,000자까지');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfGo')).toBeDisabled();
  await expect(page.locator('#hfWarn')).toContainText('25,000자');
  expect(sent.generate).toBeNull();
});

test('Happy Wan: 영상 편집·연장 작업은 안내 문구와 함께 Seedance 글을 보인다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    applySelection({ axes: { task: ['edit'] } });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return { text: lastPromptCn, tool: lastPromptTool, seedance: buildPrompt() };
  });
  expect(r.text).toBe(r.seedance);
  expect(r.tool).toBe('seedance_2_5');
  await expect(page.locator('#formatWarn')).toBeVisible();
  await expect(page.locator('#formatWarn')).toContainText('아직 Happy Wan 형식으로 못 써요');
});

test('격리: Happy Wan 쓰기 조각이 고장 나면 Seedance 글 + 경고 띠, lastPromptTool 은 seedance_2_5 · 나머지 메이커는 동작', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'writer-broken', html => html.replace("if (!f) throw new Error('빌더 재료가 없습니다');", "throw new Error('쓰기 고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const r = await page.evaluate(() => {
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return { text: lastPromptCn, tool: lastPromptTool, seedance: buildPrompt() };
  });
  expect(r.text).toBe(r.seedance);
  expect(r.tool).toBe('seedance_2_5');
  await expect(page.locator('#formatWarn')).toContainText('Happy Wan 형식 쓰기에 문제가 생겨 Seedance 형식으로 보여요');
  await expect(page.locator('#formatChip')).toContainText('Seedance 형식');
});

test('Happy Wan: 한국어 보기에서 개요·전체 설정·샷 설계가 보이고, 채우지 않은 자리 경고도 그 글에서 뜬다', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => { applySelection({ axes: { task: ['t2v'], duration: ['10s'] } }); setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); });
  expect(await page.evaluate(() => lastPromptCn)).toContain('<主体>');
  await expect(page.locator('#placeholderWarn')).toBeEmpty();   // 이야기를 하나도 안 썼으면 아직 프롬프트가 아니다 — 빈 양식도 경고도 내지 않는다
  const ko = await page.evaluate(() => { document.getElementById('ci_scene').value = '白天的客厅'; renderPrompt(); return translateToKorean(lastPromptCn); });
  await expect(page.locator('#placeholderWarn')).toContainText('주체');   // 손으로 쓰는 중이면 남은 자리를 알려 준다
  expect(ko).toContain('장소: 白天的客厅');
  for (const head of ['개요: ', '\n전체 설정\n', '\n샷 설계\n']) expect(ko).toContain(head);
});

test('Happy Wan 뜻풀이: AI 로 대사를 한 번에 옮겨 （意为：…）를 붙이고, AI 가 실패하면 뜻풀이 없이 쓰고 빠졌다고 알린다', async ({ page }) => {
  await openMaker(page);
  let calls = 0, fail = false;
  await page.route('https://api.deepseek.com/**', route => {
    calls++;
    const body = JSON.parse(route.request().postData() || '{}');
    const lines = JSON.parse(body.messages.at(-1).content);
    if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"boom"}}' });
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: lines.map((l, i) => `意思${i + 1}`) }) } }] }) });
  });
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 10; document.getElementById('aiApiKey').value = 'sk-test-live-0000'; });
  await fillSaju(page);
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); });
  await page.waitForFunction(() => lastPromptCn.includes('（意为：'));
  expect(calls).toBe(1);   // 두 줄을 한 번에
  const text = await page.evaluate(() => lastPromptCn);
  expect(text).toContain('「이 결혼 절대 허락 못한다!」（意为：意思1）');
  expect(text).toContain('「두 분 궁합은 천생연분입니다!」（意为：意思2）');
  /* 실패: 새 대사는 뜻풀이 없이 쓰고, 프롬프트 칸에 빠졌다고 보인다 */
  fail = true;
  await page.evaluate(() => { document.querySelector('#timelineWrap .tl-row .tl-dialog').value = '새 대사예요'; renderPrompt(); });
  await expect(page.locator('#formatMemo')).toContainText('뜻풀이（意为）가 빠졌어요');
  const after = await page.evaluate(() => lastPromptCn);
  expect(after).toContain('「새 대사예요」');
  expect(after).not.toContain('「새 대사예요」（意为');
});

test('Happy Wan 대사 양: 영어 대사가 컷 길이(1초 5단어)보다 많으면 알림만 하고 글은 그대로', async ({ page }) => {
  await openMaker(page);
  const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty';
  const text = await page.evaluate(line => {
    applySelection({ axes: { task: ['t2v'], duration: ['10s'], lang: ['en'] } });
    document.querySelector('#timelineWrap .tl-row .tl-dialog').value = line;
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  }, long);
  expect(text).toContain(`「${long}」`);
  await expect(page.locator('#formatMemo')).toContainText('대사가 컷 길이에 비해 많아요 (1번 컷)');
});

/* ---------- 4단계: 만들기 창 「다시 쓸까요?」 · 편 다시 쓰기 · 예전 저장본 · 기록 ---------- */
const pickModel = (page, id) => page.click(`.hf-model:has(input[value="${id}"])`);
/* 대화에서 마무리한 편 두 개(10초씩)가 저장된 상태로 연다 — 구성 AI 없이, 편마다 메이커에 다시 띄울 구성(value)을 저장본에 직접 넣는다.
   tool 이 없으면 도구 표시 없는 예전 편. 「📄 1편 보기」로 메이커에 1편을 띄운다 */
function savedChatParts(tool) {
  const value = n => ({ axes: { task: ['t2v'], duration: ['10s'], lang: ['ko'], audio: ['amb'] }, content: { subject: '撑伞的女孩', event: '女孩在雨中等人' },
    timeline: [{ scene: `女孩镜头${n}-1`, dialog: `${n}편 첫 대사예요` }, { scene: `女孩镜头${n}-2`, dialog: '' }, { scene: `女孩镜头${n}-3`, dialog: '' }] });
  return { v: 1, at: Date.now(), finalized: true, messages: [{ role: 'assistant', text: '2편의 프롬프트를 모두 만들었습니다.', applied: '', suggestions: ['📄 1편 보기', '📄 2편 보기'], images: [] }],
    plan: null, overrides: [], song: null, shownPart: 0, review: null,
    parts: [1, 2].map(n => Object.assign({ n, start: (n - 1) * 10, seconds: 10, prompt: `【任务类型】文生视频\n${n}편 Seedance 글`, value: value(n), song: null, ratio: '9:16', batch: 'b-test' }, tool ? { tool } : {})) };
}
async function seedChatParts(page) {
  await page.click('#aiTabChat');
  await page.locator('#aiChatSuggest .ai-chip', { hasText: '📄 1편 보기' }).click();
  await page.waitForFunction(() => !!window.SeedanceVideoPlan());
}
const partsInit = page => page.addInitScript(data => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('seedanceChatSession', JSON.stringify(data)); sessionStorage.setItem('seeded', '1'); } }, savedChatParts('seedance_2_5'));
const partsNow = page => page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => [p.tool, p.prompt]));

test('만들기 창: Seedance로 쓴 글에 Happy Wan을 고르면 「다시 쓸까요?」가 뜨고 답 전엔 만들기가 막힌다 · 「그대로 보내기」는 원래 글 그대로', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.click('#hfMakeBtn');
  const seedance = await page.evaluate(() => lastPromptCn);
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toBeHidden();
  await pickModel(page, 'happy_wan');
  await expect(page.locator('#hfRetool')).toContainText('이 프롬프트는 Seedance 2.5 형식으로 쓰였어요. Happy Wan 형식으로 다시 쓸까요?');
  await expect(page.locator('#hfGo')).toBeDisabled();
  /* 원래 도구로 되돌리면 상자가 사라지고 다시 만들 수 있다 */
  await pickModel(page, 'seedance_2_5');
  await expect(page.locator('#hfRetool')).toBeHidden();
  await expect(page.locator('#hfGo')).toBeEnabled();
  await pickModel(page, 'happy_wan');
  await page.click('#hfRetool button:has-text("그대로 보내기")');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.model).toBe('happy_wan');
  expect(sent.generate.body.prompt).toBe(seedance.replace(/图(?!片)\s*(\d+)/g, '图片$1'));   // 图N→图片N 만 다르다 (예전부터 정해진 동작)
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
});

test('만들기 창: 「✍️ 다시 쓰기」면 Happy Wan 형식(分镜设计)으로 보내고 헤더 도구도 Happy Wan이 된다', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.click('#hfMakeBtn');
  await pickModel(page, 'happy_wan');
  await page.click('#hfRetool button:has-text("다시 쓰기")');
  await expect(page.locator('#hfRetool')).toContainText('Happy Wan 형식으로 다시 썼어요');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.prompt).toContain('\n分镜设计\n');
  expect(sent.generate.body.prompt).not.toContain('【任务类型】');
  expect(await page.evaluate(() => [getMakerTool(), lastPromptTool])).toEqual(['happy_wan', 'happy_wan']);
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
});

test('만들기 창: Seedance ↔ MAGI-2는 같은 형식이라 묻지 않는다 (한 줄 안내만)', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.click('#hfMakeBtn');
  await pickModel(page, 'magi_2');
  await expect(page.locator('#hfRetool')).toContainText('같은 형식이에요');
  await expect(page.locator('#hfRetool button')).toHaveCount(0);
  await expect(page.locator('#hfGo')).toBeEnabled();
});

test('편 여러 개: 만들기 창에서 Happy Wan으로 다시 쓰면 모든 편 글이 Happy Wan 형식, 편마다 tool 기록, 편 목록을 새로 그린다', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  await openWebMaker(page, async () => { await fakeHelper(page); await partsInit(page); });
  await pair(page);
  await seedChatParts(page);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  expect((await partsNow(page)).map(([tool, prompt]) => [tool, prompt.includes('【任务类型】')])).toEqual([['seedance_2_5', true], ['seedance_2_5', true]]);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .hf-part')).toHaveCount(2);
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await pickModel(page, 'happy_wan');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfRetool button:has-text("다시 쓰기")');
  const parts = (await partsNow(page)).map(([tool, prompt], i) => [tool, prompt.includes('\n分镜设计\n'), prompt.includes(`${i + 1}편 첫 대사예요`)]);
  expect(parts).toEqual([['happy_wan', true, true], ['happy_wan', true, true]]);
  /* 저장본에도 남는다 (새로 고쳐도 Happy Wan 편) */
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')).parts.map(p => p.tool))).toEqual(['happy_wan', 'happy_wan']);
  await expect(page.locator('#hfPartsList .hf-part')).toHaveCount(2);
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toContainText('다시 썼어요');
  await expect(page.locator('#hfGo')).toBeEnabled();
});

test('도구 표시 없는 예전 노래 영상 편: 모델은 Happy Wan으로 열리고 상자는 제안만 — 글은 안 바뀌고 만들기도 막지 않는다', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  const old = [{ n: 1, start: 0, seconds: 30, ratio: '9:16', songFrom: 12, prompt: '【生成目标】1편\n镜头 1(0-5秒)：女孩。' }, { n: 2, start: 30, seconds: 15, ratio: '9:16', songFrom: 42, prompt: '【生成目标】2편\n镜头 1(0-5秒)：女孩。' }];
  await page.evaluate(list => {
    window.SeedanceVideoPlan = () => ({ mv: true, total: 45, song: { title: '노을 산책', seconds: 60 }, songStart: 12, parts: list });
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
  }, old);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toContainText('도구 표시가 없는 예전 글이에요');
  await expect(page.locator('#hfGo')).toBeEnabled();
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => p.prompt))).toEqual(old.map(p => p.prompt));
});

test('헤더에서 도구를 바꾸면 마무리한 편이 있을 때 「편도 다시 쓸까요?」 · 「나중에」면 편 글 그대로 · 「다시 쓰기」면 모두 바뀐다', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  await partsInit(page);
  await openMaker(page);
  await seedChatParts(page);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')).parts.map(p => [p.tool, p.prompt]));
  const before = await saved();
  await pickTool(page, 'happy_wan');
  const ask = page.locator('#toolAsk');
  await expect(ask).toContainText('마무리한 편 2개도 Happy Wan 형식으로 다시 쓸까요?');
  await ask.locator('button', { hasText: '나중에' }).click();
  expect(await saved()).toEqual(before);
  /* Seedance ↔ MAGI-2 는 같은 형식이라 묻지 않는다 */
  await pickTool(page, 'magi_2');
  await expect(page.locator('#toolAsk')).toHaveCount(0);
  await pickTool(page, 'happy_wan');
  await page.locator('#toolAsk button', { hasText: '다시 쓰기' }).click();
  expect((await saved()).map(([tool, prompt]) => [tool, prompt.includes('\n分镜设计\n')])).toEqual([['happy_wan', true], ['happy_wan', true]]);
});

test('대화 기록: 만들기 이벤트에 prompt_tool 과 model 이 함께 남는다 (형식과 모델이 다른 「그대로 보내기」도 보인다)', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.evaluate(() => { window.__events = []; window.SeedanceConvoLog = { event: (type, data) => window.__events.push([type, data]) }; });
  await page.click('#hfMakeBtn');
  await pickModel(page, 'happy_wan');
  await page.click('#hfRetool button:has-text("그대로 보내기")');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  const made = await page.evaluate(() => window.__events.find(e => e[0] === 'video_make'));
  expect(made[1]).toMatchObject({ model: 'happy_wan', prompt_tool: 'seedance_2_5' });
});

/* ---------- 5단계: AI 기획 규칙을 도구별로 ---------- */

test('기획 규칙: Happy Wan 조각엔 45초 · Seedance 조각엔 30초와 「Happy Wan으로 바꾸면」 · 공통부에 「Seedance 2.5 프롬프트 메이커 전용」 없음', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({ wan: window.SeedancePlanningRules('happy_wan'), sd: window.SeedancePlanningRules('seedance_2_5'), magi: window.SeedancePlanningRules('magi_2') }));
  expect(r.wan).toContain('[영상 도구: Happy Wan] 한 편은 4~45초로 한 번에 만든다');
  expect(r.wan).toContain('중국어 1초 10자·영어 1초 5단어');
  expect(r.wan).not.toContain('[영상 도구: Seedance 2.5]');
  expect(r.sd).toContain('[영상 도구: Seedance 2.5] 한 편은 4~30초로 한 번에 만든다');
  expect(r.sd).toContain('영상 도구를 Happy Wan으로 바꾸면 한 번에 만들 수 있다');
  expect(r.magi).toContain('[영상 도구: MAGI-2]');
  for (const text of [r.wan, r.sd, r.magi]) {
    expect(text).not.toContain('Seedance 2.5 프롬프트 메이커 전용');
    expect(text).not.toContain('{{영상 도구}}');
  }
});

/* 2026-12-15 「무조건 원문을 기반으로 기획」: Happy Wan 조각은 공식 가이드의 쓰는 법으로 기획하게 한다 — 줄마다 원문 자리 주석 */
test('기획 규칙: Happy Wan 조각은 공식 가이드대로(고급 공식·박자·컷 시간·카메라·감정·대사·소리·금지·같게 둘 것·참조) — Seedance·MAGI-2 조각엔 없다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({ wan: window.SeedancePlanningRules('happy_wan'), sd: window.SeedancePlanningRules('seedance_2_5'), magi: window.SeedancePlanningRules('magi_2') }));
  const official = ['概要 → 参考素材绑定 → 整体设定(场景·主体·美学·全局控制) → 分镜设计', '박자(관객이 느끼는 변화 한 번', '빈틈없이 이어 붙이고', '화면 크기 + 움직임', '보이는 반응 한두 개',
    '감정과 세기 / 말투와 의도 / 빠르기 / 크기', '입을 맞추지 않고', '한국어 숫자는 없다', '어디서 나는지와 언제', '들어오고 나가는 때', '남길 것도 함께', '같은 이름으로', '고정된 물건을 기준으로',
    '대상 + 참고할 내용 + 쓰는 범위', '느슨한 안내', '엄격한 기준', '25,000자', '4~45초'];
  for (const word of official) { expect(r.wan, word).toContain(word); expect(r.sd).not.toContain(word); expect(r.magi).not.toContain(word); }
  /* 원문 자리 주석이 규칙 줄마다 있다 */
  const html = readFileSync(MAKER_FILE, 'utf8');
  const block = html.slice(html.indexOf('  happy_wan: ['), html.indexOf("].join('\\n')", html.indexOf('  happy_wan: [')));
  expect((block.match(/\/\/ 원문: p\d_[a-z_]+\.txt/g) || []).length).toBeGreaterThanOrEqual(12);
});

test('기획 규칙: 도구를 바꾸면 다음 요청의 시스템 프롬프트가 바뀌고, 컨텍스트에 「영상 도구:」 줄이 있다', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  await openMaker(page);
  const sent = [];
  await page.route('https://api.deepseek.com/**', route => {
    sent.push(JSON.parse(route.request().postData() || '{}'));
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '네, 어떤 영상인가요?', suggestions: [] }) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.click('#aiTabChat');
  const say = async text => {
    const before = sent.length;
    await page.fill('#aiChatInput', text); await page.click('#aiChatSendBtn');
    await expect.poll(() => sent.length).toBeGreaterThan(before);
    await page.waitForFunction(() => !AITabs.isBusy());
  };
  await say('비 오는 날 우산 광고를 만들고 싶어');
  await pickTool(page, 'happy_wan');
  await say('40초로 해 줘');
  const sys = sent.map(body => body.messages[0].content);
  /* 「글로 시작」 대화 규칙(2026-12-19)은 도구의 이름과 한 번 길이만 말한다 */
  expect(sys[0]).toContain('이번 영상은 Seedance 2.5로 만든다 — 한 번에 4~30초');
  expect(sys[1]).toContain('이번 영상은 Happy Wan로 만든다 — 한 번에 4~45초');
  expect(sent[0].messages.at(-1).content).toContain('영상 도구: Seedance 2.5 (한 번에 4~30초)');
  expect(sent[1].messages.at(-1).content).toContain('영상 도구: Happy Wan (한 번에 4~45초)');
});

test('기획 규칙: 다른 탭이 쓰는 SeedancePlanningRules 는 도구를 넘기면 그 도구 조각을 준다 (안 넘기면 지금 도구)', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  await openMaker(page);
  const r = await page.evaluate(() => ({ wan: window.SeedancePlanningRules('happy_wan'), now: window.SeedancePlanningRules() }));
  expect(r.wan).toContain('[영상 도구: Happy Wan]');
  expect(r.now).toContain('[영상 도구: Seedance 2.5]');
});

/* ---------- 리뷰 고침 (2026-12-15) ---------- */
/* 결과 탭 스크립트 안의 작은 함수는 페이지 밖에서 꺼내 시험한다 (IIFE 안이라 페이지에서 못 부른다) */
function resultFn(startMark, endMark, name) {
  const html = readFileSync(MAKER_FILE, 'utf8');
  const from = html.indexOf(startMark), to = html.indexOf(endMark, from);
  return new Function(`${html.slice(from, to)}\nreturn ${name};`)();
}
const glossRoute = (page, state) => page.route('https://api.deepseek.com/**', async route => {
  const body = JSON.parse(route.request().postData() || '{}');
  if (!Array.isArray(body.messages) || !String(body.messages[0] && body.messages[0].content).startsWith('너는 번역기다')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }) });
  state.calls.push(body);
  if (state.gate) await state.gate;   // 시험이 열어 줄 때까지 답하지 않는다
  if (state.fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"boom"}}' });
  const lines = JSON.parse(body.messages.at(-1).content);
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: lines.map((l, i) => `意思${i + 1}`) }) } }] }) });
});
const partSigOf = part => { let h = 5381; const s = `${part.seconds}|${part.prompt}`; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return `${part.n}:${h}`; };

test('편 이어 만들기: Happy Wan 2편은 공식 차례를 지켜 参考素材绑定 첫 줄에 @视频1 · 노래 줄만 있던 참조 묶음은 머리도 뺀다', () => {
  const withPrevLine = resultFn('const PART_CHANGE_RE', '/* 결과 탭 위의 한 줄', 'withPrevLine');
  const withoutSongLines = resultFn('function withoutSongLines', '/* 앞 편 참고 영상', 'withoutSongLines');
  const hw = '概要：一段30秒短视频，女孩在雨中等人。\n参考素材绑定\n@音频1：本段背景音乐（共30秒）。\n整体设定\n场景：雨中的街道。\n分镜设计\n镜头 1（0:00–0:05）女孩撑伞。\n';
  const out = withPrevLine(hw, 1, 15).split('\n');
  expect(out[0].startsWith('概要：')).toBe(true);
  expect(out[1]).toBe('参考素材绑定');
  expect(out[2]).toMatch(/^@视频1：第1段成片的最后15秒。本段紧接@视频1的最后一个画面继续/);
  expect(out.join('\n')).not.toContain('【参考素材】');
  /* 참조 묶음이 없으면 概要 바로 뒤에 만든다 */
  const bare = withPrevLine('概要：一段短视频。\n分镜设计\n镜头 1（0:00–0:05）女孩。', 1, 15).split('\n');
  expect(bare.slice(0, 3).map(l => l.slice(0, 6))).toEqual(['概要：一段短', '参考素材绑定', '@视频1：第']);
  /* 전에 저장한 옛 머리(【概述】【参考对应】【分镜】) 글도 같은 자리에 */
  const old = withPrevLine('【概述】短视频。\n【分镜】\n镜头 1（0:00–0:05）：女孩。', 1, 15).split('\n');
  expect(old.slice(0, 3).map(l => l.slice(0, 6))).toEqual(['【概述】短视', '【参考对应】', '@视频1：第']);
  /* Seedance 글은 예전 그대로 */
  expect(withPrevLine('【生成目标】一段MV\n镜头 1(0-5秒)：女孩。', 1, 15).split('\n')[1]).toMatch(/^【参考素材】视频1是第1段/);
  /* 노래를 못 붙이면 @音频1 줄을 빼고, 비어 버린 参考素材绑定 머리도 뺀다 */
  const noSong = withoutSongLines(hw);
  expect(noSong).not.toContain('@音频1');
  expect(noSong).not.toContain('参考素材绑定');
  expect(noSong).toContain('整体设定');
  expect(withoutSongLines('【概述】短视频。\n【参考对应】\n@音频1：这首歌。\n【全局设定】\n场景：街道。')).not.toContain('【参考对应】');
});

test('Happy Wan 쓰기 고침: 전체 효과음 {…} · 말하는 사람 없으면 대명사 대신 说话人 + 메모 · 지도2는 그대로 · 사진 50장 · 노래 있으면 목소리 @音频2 · 【歌曲】 묶음 없음', async ({ page }) => {
  await openMaker(page);
  await fillSaju(page);
  const r = await page.evaluate(() => {
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    const shown = lastPromptCn;
    const f = JSON.parse(JSON.stringify(lastPromptFacts));
    f.fx = '<门铃声><脚步声>';
    f.cuts[2].scene = '女孩看着地图2号线和插图3';
    f.task = 'r2v'; f.refCount = 40; f.subjects = [{ name: '女孩', img: '1', aud: '1' }];
    f.song = { seconds: 23, from: 0, to: 23 }; f.songLyrics = ['0:01 노을이 지면'];
    const out = window.SeedanceHappyWan.write(f);
    return { shown, text: out.text, notes: out.notes.map(n => (typeof n === 'string' ? n : n.text)).join('\n') };
  });
  expect(r.shown).toContain('说话人（韩语）：「이 결혼 절대 허락 못한다!」');
  expect(r.shown).not.toMatch(/[他她]（韩语）/);
  await expect(page.locator('#formatMemo')).toContainText('1번 컷 대사의 말하는 사람이 정해지지 않았어요');
  expect(r.text).toContain('@图片40');
  expect(r.text).toContain('女孩看着地图2号线和插图3');
  expect(r.text).not.toContain('地@图片');
  expect(r.text).toContain('女孩的外貌参考@图片1，说话音色参考@音频2');
  expect(r.text).not.toContain('【歌曲】');   // 2026-12-15 독립 채점 결함9: 가사는 컷 안에 (공식 차례 밖 묶음을 없앴다)
  /* 노래가 없으면 전체 효과음이 { } 로 */
  const g = await page.evaluate(() => { const f = JSON.parse(JSON.stringify(lastPromptFacts)); f.fx = '<门铃声><脚步声>'; return window.SeedanceHappyWan.write(f).text; });
  expect(g).toContain('音效：{门铃声}{脚步声}');
  expect(g).not.toContain('<门铃声>');
});

test('뜻풀이: 대화 탭의 글 모델로 묻고, 실패하면 형식 메모의 「다시 시도」로 다시 묻는다', async ({ page }) => {
  await openMaker(page);
  const state = { calls: [], fail: true };
  await glossRoute(page, state);
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 10; document.getElementById('aiApiKey').value = 'sk-test-live-0000'; document.getElementById('aiModel').value = 'deepseek-v4-pro'; });
  await fillSaju(page);
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); });
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  const retry = page.locator('#formatMemo button', { hasText: '다시 시도' });
  await expect(retry).toBeVisible();
  expect(state.calls[0].model).toBe('deepseek-v4-pro');
  state.fail = false;
  await retry.click();
  await page.waitForFunction(() => lastPromptCn.includes('（意为：'));
  expect(state.calls.length).toBe(2);
});

test('만들기 창: 뜻풀이가 창을 연 뒤에 와도 보내는 글에는 뜻풀이가 들어간다', async ({ page }) => {
  let sent;
  let answer;
  const state = { calls: [], gate: new Promise(resolve => { answer = resolve; }) };
  await openWebMaker(page, async () => { sent = await fakeHelper(page); await glossRoute(page, state); });
  await pair(page);
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 10; document.getElementById('aiApiKey').value = 'sk-test-live-0000'; });
  await fillSaju(page);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); });
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  expect(await page.evaluate(() => document.getElementById('hfConfirm').dataset.prompt)).not.toContain('（意为：');
  answer();
  await page.waitForFunction(() => document.getElementById('hfConfirm').dataset.prompt.includes('（意为：'));
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.prompt).toContain('「이 결혼 절대 허락 못한다!」（意为：');
});

test('만들기 창: 다시 쓰면 길이가 줄어들 때 미리 말하고 단추 이름도 「30초로 줄이고 다시 쓰기」', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  await page.evaluate(() => { window.__leaveBlank = true; setMakerTool('happy_wan', { source: 'picker' }); });   // 컷 수가 기본안일 때의 말을 본다 (만들지는 않는다)
  await useDrama(page, 40);
  await page.click('#hfMakeBtn');
  await page.evaluate(() => { document.getElementById('hfConfirm').dataset.prompt = '一位年轻的面包师烤好当天的第一炉面包。'; });   // 빈 양식이면 「다시 쓸까요?」를 묻지 않는다
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await pickModel(page, 'seedance_2_5');
  await expect(page.locator('#hfRetool')).toContainText('다시 쓰면 30초로 줄여요 (컷 8개 → 6개)');
  const yes = page.locator('#hfRetool button', { hasText: '30초로 줄이고 다시 쓰기' });
  await expect(yes).toBeVisible();
  await yes.click();
  expect(await page.evaluate(() => [currentDurationPlan().seconds, currentDurationPlan().count, getMakerTool()])).toEqual([30, 6, 'seedance_2_5']);
});

/* 편 저장본을 바꿔 넣는다 (길이·도구) */
const partsInitWith = (page, edit) => page.addInitScript(data => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('seedanceChatSession', JSON.stringify(data)); sessionStorage.setItem('seeded', '1'); } }, edit(savedChatParts('seedance_2_5')));

test('편 다시 쓰기: 편이 그 도구의 한 번 길이보다 길면 막고 「편을 30초씩 다시 나눠야 해요」 — 편 글은 그대로', async ({ page }) => {
  await openWebMaker(page, async () => {
    await fakeHelper(page);
    await partsInitWith(page, data => { data.parts.forEach((p, i) => { p.tool = 'happy_wan'; p.seconds = 40; p.start = i * 40; p.prompt = `【概述】${p.n}편\n【分镜】\n镜头 1（0:00–0:05）：女孩。`; }); return data; });
  });
  await pair(page);
  await seedChatParts(page);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')).parts.map(p => p.prompt));
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeDisabled();   // 창에서는 40초 편에 Seedance 를 아예 못 고른다
  await page.click('#hfCancel').catch(() => page.keyboard.press('Escape'));
  /* 헤더 도구 고르기의 「편도 다시 쓰기」 길: 막고 알린다 */
  const detail = await page.evaluate(() => new Promise(resolve => {
    window.addEventListener('seedance:parts-rewritten', e => resolve(e.detail), { once: true });
    window.dispatchEvent(new CustomEvent('seedance:rewrite-parts', { detail: { tool: 'seedance_2_5' } }));
  }));
  expect(detail).toMatchObject({ count: 0, blocked: true });
  await expect(page.getByText('편을 30초씩 다시 나눠야 해요 — 대화에서 다시 마무리해 주세요')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')).parts.map(p => p.prompt))).toEqual(before);
});

test('편 도구가 섞이면(예전 편 포함) 늘 묻는다 — 「예전 편 포함」 · 답 전엔 만들기 막힘', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  await page.evaluate(() => {
    window.SeedanceVideoPlan = () => ({ total: 20, parts: [{ n: 1, start: 0, seconds: 10, ratio: '9:16', tool: 'happy_wan', prompt: '【概述】1\n【分镜】\n镜头 1：女孩。' }, { n: 2, start: 10, seconds: 10, ratio: '9:16', prompt: '【生成目标】2\n镜头 1(0-5秒)：女孩。' }] });
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
  });
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfRetool')).toContainText('도구 표시 없는 예전 편 포함');
  await expect(page.locator('#hfGo')).toBeDisabled();
});

test('편 다시 쓰기: 키가 없으면 「N편에 뜻풀이가 빠졌어요」 · 이미 접수한 편은 다시 써도 「접수함」 · 고른 체크도 그대로', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); await partsInit(page); });
  await pair(page);
  await seedChatParts(page);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  /* 1편은 이미 접수한 편 (편 서명으로 적힌 작업 번호) */
  const first = await page.evaluate(() => window.SeedanceVideoPlan().parts[0]);
  await page.evaluate(([sig]) => localStorage.setItem('seedance.partJobs.v1', JSON.stringify({ [sig]: { id: 'job-old', at: Date.now() } })), [partSigOf(first)]);
  await page.click('#hfMakeBtn');
  const box = n => page.locator(`#hfPartsList input[data-n="${n}"]`);
  await expect(page.locator('#hfPartsList .hf-part').nth(0)).toContainText('접수함');
  await expect(box(1)).not.toBeChecked();
  await expect(box(2)).toBeChecked();
  await box(2).uncheck();
  await pickModel(page, 'happy_wan');
  await page.click('#hfRetool button:has-text("다시 쓰기")');
  expect((await partsNow(page)).every(([tool, prompt]) => tool === 'happy_wan' && prompt.includes('\n分镜设计\n'))).toBe(true);
  await expect(page.locator('#hfPartsList .hf-part').nth(0)).toContainText('접수함');
  await expect(box(1)).not.toBeChecked();
  await expect(box(2)).not.toBeChecked();
  await expect(page.locator('#hfPartsNote')).toContainText('1편·2편에 뜻풀이가 빠졌어요 (그대로 만들 수 있어요)');
});

test('편 뜻풀이: 마무리한 편 모두의 대사를 한 번에 옮겨 모든 편에 （意为）가 붙는다 (마지막 편만이 아니라)', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 를 골라 둔 사람 (기본 도구는 Happy Wan — 2026-12-15)
  const state = { calls: [] };
  await openWebMaker(page, async () => { await fakeHelper(page); await partsInit(page); await glossRoute(page, state); });
  await pair(page);
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 60000; document.getElementById('aiApiKey').value = 'sk-test-live-0000'; });
  await seedChatParts(page);
  await pickTool(page, 'happy_wan');
  await page.locator('#toolAsk button', { hasText: '다시 쓰기' }).click();
  await page.waitForFunction(() => window.SeedanceVideoPlan().parts.every(p => p.prompt.includes('（意为：')));
  const parts = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')).parts.map(p => p.prompt));
  expect(parts[0]).toContain('「1편 첫 대사예요」（意为：');
  expect(parts[1]).toContain('「2편 첫 대사예요」（意为：');
  expect(state.calls.length).toBe(1);
  expect(JSON.parse(state.calls[0].messages.at(-1).content)).toEqual(['1편 첫 대사예요', '2편 첫 대사예요']);
});
