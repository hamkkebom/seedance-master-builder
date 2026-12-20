import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { chooseSeedance, openMaker, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 2026-12-16 사용자 결정 「업그레이드 탭도 Happy Wan 가이드대로」 — 영상 A 분석 → 대화 → B 기획(Gemini) → 구성(DeepSeek) → 프롬프트를 끝까지 돌린다 (AI 요청만 가짜 답) */
const FIX = new URL('../fixtures/hw-grading2/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, FIX), 'utf8'));
test.setTimeout(90000);   // 분석·대화·기획·구성을 끝까지 돌려서 컴퓨터가 바쁘면 30초를 넘긴다
const SLOW = { timeout: 30000 };
const CUT_SECS = [4, 6, 4, 5, 6];   // S4: 25초 5컷

async function runUpgrade(page, { aSeconds = 25, brief = {}, secs = CUT_SECS, composer = true, before, onComposer } = {}) {
  await openMaker(page);
  if (before) await page.evaluate(before);
  const seen = { plan: '', chat: '', composer: '' };
  const plan = read('S4_planner.json').plan;
  plan.cuts = plan.cuts.map((cut, i) => ({ ...cut, sec: secs[i] }));
  const gemini = value => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] } }] }) });
  await page.route('https://generativelanguage.googleapis.com/**', route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const text = (body.contents || []).flatMap(c => c.parts).map(p => p.text || '').join('\n');
    if (!text.includes('[광고주 피드백]')) return route.fulfill(gemini({ seconds: aSeconds, format: 'dialog', summary: '면접 대기실', cuts: [{ start: 0, end: aSeconds, scene: '대기실', camera: '고정', speech: '네!', speaker: '지원', sound: '' }] }));
    seen.plan = text;
    return route.fulfill(gemini({ changes: [{ feedback: '더 긴장되게', change: '컷 2 속마음' }], plan, voiceNote: '', musicNote: '', editNotes: [] }));
  });
  const reply = (message, finish) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: finish, message }] }) });
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const system = String(body.messages[0].content);
    if (body.tools) {
      seen.composer = body.messages.map(m => m.content).join('\n');
      if (onComposer) await onComposer();
      if (!composer) return route.fulfill({ status: 503, body: 'busy' });
      return route.fulfill(reply({ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: body.tools[0].function.name, arguments: JSON.stringify(read('S4_composer.json')) } }] }, 'tool_calls'));
    }
    if (system.includes('업그레이드 도우미')) {
      seen.chat = system;
      return route.fulfill(reply({ role: 'assistant', content: JSON.stringify({ reply: '바로 만들게요.', suggestions: [], brief: { feedback: '- 더 긴장되게', keep: '', seconds: null, format: 'dialog', keepVoice: false, usePhoto: false, ...brief }, ready: true }) }, 'stop'));
    }
    const lines = JSON.parse(body.messages.at(-1).content);
    return route.fulfill(reply({ role: 'assistant', content: JSON.stringify({ items: lines.map((_, i) => `译文${i + 1}`) }) }, 'stop'));
  });
  await page.fill('#upGeminiKey', 'AIzaFAKEfakeFAKEfakeFAKEfake0000');
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabUpgrade');
  await page.setInputFiles('#upFile', { name: 'a.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not really a video') });
  await expect(page.locator('#upAnalysis')).toHaveValue(/면접 대기실/, SLOW);
  await page.fill('#upChatInput', '더 긴장되게 바로 만들어 줘');
  await page.click('#upChatSendBtn');
  if (composer) await expect(page.locator('#upChatLog')).toContainText('영상 B 프롬프트를 메이커에 적용했어요', SLOW);
  else await expect(page.locator('#upChatLog')).toContainText('⚠ 영상 B를 만들지 못했어요', SLOW);
  await page.waitForFunction(() => !AITabs.isBusy());
  return { seen, text: await page.evaluate(() => lastPromptCn), log: await page.locator('#upChatLog').textContent(), seconds: await page.evaluate(() => currentDurationPlan().seconds) };
}

test('업그레이드 · Happy Wan: B 기획 지시에 공식 가이드 규칙과 컷 길이·말하는 방식·속마음 칸이 있고, 컷을 고르게 나누라고 하지 않는다', async ({ page }) => {
  const { seen } = await runUpgrade(page);
  expect(seen.plan).toContain('공식 가이드대로 기획');
  expect(seen.plan).toContain('박자 먼저');
  for (const field of ['"speaker":""', '"inner":false', '"delivery":""', '"sec":0']) expect(seen.plan).toContain(field);
  expect(seen.plan).toContain('합이 정확히 25초');
  expect(seen.plan).not.toContain('컷은 정확히');
  expect(seen.plan).not.toContain('plan.total');   // 대화 탭 양식에만 있는 칸
  expect(seen.chat).toContain('4~45 사이 정수');
  expect(seen.composer).toContain('이 영상은 25초다');
  expect(seen.composer).toContain('[대사 방식]');
});

test('업그레이드 · Happy Wan: 기획한 컷 길이·말하는 방식·속마음이 프롬프트까지 간다', async ({ page }) => {
  const r = await runUpgrade(page);
  expect(r.seconds).toBe(25);
  for (const slot of ['（0:00–0:04）', '（0:04–0:10）', '（0:10–0:14）', '（0:14–0:19）', '（0:19–0:25）']) expect(r.text).toContain(slot);
  expect(r.text).toMatch(/智媛（内心独白，韩语）［[^］]+；说］：「떨지 마/);
  expect(r.text.split('［').length - 1).toBe(3);
  await expect(page.locator('#upResult')).toContainText('2 (4-10초)');   // B 컷 구성 표도 같은 시간
});

test('업그레이드 · Happy Wan: 45초 A 는 줄이지 않고 45초로', async ({ page }) => {
  const long = await runUpgrade(page, { aSeconds: 45 });
  expect(long.seconds).toBe(45);
  expect(long.log).not.toContain('줄였어요');
  expect(long.seen.plan).toContain('합이 정확히 45초');
});
test('업그레이드 · Happy Wan: 60초를 말하면 45초로 줄였다고 알린다', async ({ page }) => {
  const r = await runUpgrade(page, { brief: { seconds: 60 } });
  expect(r.seconds).toBe(45);
  expect(r.log).toContain('⚠ 60초는 한 번에 만들 수 없어 45초로 줄였어요 (B는 4~45초)');
});
test('업그레이드 · Happy Wan: 8초 A 는 10초로 늘리지 않는다', async ({ page }) => {
  const r = await runUpgrade(page, { aSeconds: 8 });
  expect(r.seconds).toBe(8);
  expect(r.log).not.toContain('늘렸어요');
});

test('업그레이드 · Happy Wan: 컷 길이 합이 어긋나면 비율을 지켜 영상 길이에 맞춘 카드를 구성 AI 에 넘긴다', async ({ page }) => {
  const { seen } = await runUpgrade(page, { secs: [8, 12, 8, 10, 12], composer: false });
  const card = JSON.parse(/\[기획 카드\]\n(\{.*\})/.exec(seen.composer)[1]);
  expect(card.cuts.map(cut => cut.sec)).toEqual(CUT_SECS);
  expect(card.seconds).toBe(25);
  expect(card.total).toBeUndefined();
});

test('업그레이드: 대화 탭의 가이드 규칙을 못 읽어도 B 는 만들어지고, 컷 길이·말하는 방식 칸은 남는다 (탭 격리)', async ({ page }) => {
  const r = await runUpgrade(page, { before: () => { delete window.SeedanceToolGuideRules; } });
  expect(r.seen.plan).not.toContain('박자 먼저');
  expect(r.seen.plan).toContain('"delivery":""');
  expect(r.text).toContain('（0:04–0:10）');
});

test('업그레이드 · Seedance 2.5: 예전 지시 그대로 — 10~30초 · 고른 컷 · Happy Wan 칸 없음', async ({ page }) => {
  await chooseSeedance(page);
  const r = await runUpgrade(page, { aSeconds: 45 });
  expect(r.seconds).toBe(30);
  expect(r.log).toContain('⚠ 45초는 한 번에 만들 수 없어 30초로 줄였어요 (B는 10~30초)');
  expect(r.seen.plan).toContain('컷은 정확히 6개');
  expect(r.seen.plan).not.toContain('공식 가이드대로 기획');
  expect(r.seen.plan).not.toContain('"delivery"');
  expect(r.seen.composer).not.toContain('[대사 방식]');
  expect(r.text).not.toContain('分镜设计');
});

test('업그레이드 · MAGI-2: 예전 지시 그대로 — Happy Wan 칸 없음 · 30초까지', async ({ page }) => {
  const r = await runUpgrade(page, { aSeconds: 45, before: () => { setMakerTool('magi_2', { source: 'picker' }); } });
  expect(await page.evaluate(() => getMakerTool())).toBe('magi_2');
  expect(r.seconds).toBe(30);
  expect(r.seen.plan).toContain('컷은 정확히 6개');
  expect(r.seen.plan).not.toContain('"delivery"');
  expect(r.seen.composer).not.toContain('[컷과 길이]');
});

test('업그레이드 · Happy Wan: 10초가 안 되는 B 는 30s(6컷) 키가 아니라 10s 키로 구성한다', async ({ page }) => {
  const { seen } = await runUpgrade(page, { aSeconds: 8, composer: false });
  const card = JSON.parse(/\[기획 카드\]\n(\{.*\})/.exec(seen.composer)[1]);
  expect(card.duration).toBe('10s');
  expect(card.seconds).toBe(8);
  expect(card.cuts.map(cut => cut.sec).reduce((a, b) => a + b, 0)).toBe(8);
});

test('업그레이드 · Happy Wan: CM송이면 노래하는 컷의 말투 칸을 비우게 하고 대사용 지시를 넣지 않는다', async ({ page }) => {
  const { seen } = await runUpgrade(page, { brief: { format: 'song' }, composer: false });
  expect(seen.plan).toContain('노래하는 컷의 delivery는 비우고');
  expect(seen.plan).not.toContain('컷마다 speaker에');
});

test('업그레이드 · Happy Wan: 만드는 사이 30초까지인 도구로 바꾸면 30초를 넘기지 않는다', async ({ page }) => {
  const r = await runUpgrade(page, { aSeconds: 40, onComposer: () => page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker' }); }) });
  expect(r.seconds).toBe(30);
  expect(r.log).toContain('영상 도구가 Seedance 2.5로 바뀌었어요');
  expect(r.log).toContain('메이커에 적용했어요 — 30초');
  expect(r.log).toContain('⚠ 40초는 한 번에 만들 수 없어 30초로 줄였어요');
});

test('컷 길이: 0.1초 단위 합의 계산 오차 때문에 정수 초로 반올림하지 않는다', async ({ page }) => {
  await openMaker(page);
  const secs = [5.3, 6.3, 6.8, 2.9, 1.7];   // 컴퓨터로 더하면 22.999999999999996
  expect(await page.evaluate(list => rescaleCutSeconds(list, 23), secs)).toEqual(secs);
});

test('공식 가이드 창의 이름을 다른 탭이 덮어쓰지 않는다 (형식 칩의 「📘 공식 가이드」)', async ({ page }) => {
  await openMaker(page);
  expect(await page.evaluate(() => typeof window.SeedanceToolGuide.open)).toBe('function');
  await page.evaluate(() => window.SeedanceToolGuide.open());
  await expect(page.locator('#toolGuide .tg-tab').first()).toBeVisible();
});
