import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, openMaker, chooseShots, chooseSeedance, MAKER_FILE } from './helpers.js';

/* 빈 양식으로는 영상을 만들지 않는다 (2026-12-23) — 이야기 칸이 비면 메이커는 자리표시자(<主体> · <fill in: subject>)를 넣는데, 만들기 창이 알리기만 해서
   그 글 그대로 영상이 만들어졌다. 대화(구도 고르기 전)의 경우는 camera-presets.spec.js. 여기서는 이야기를 채워 주는 준비(writeStoryBeforeMake)를 쓰지 않는다 */
const WEB = 'http://localhost:5500/seedance-master-builder.html', HELPER = 'http://127.0.0.1:8766', CODE = 'K7M2Q9XA';
async function open(page, { fail = false } = {}) {
  const sent = [];
  let release = () => {};
  const held = new Promise(resolve => { release = resolve; });
  await chooseShots(page);
  await blockNetwork(page);
  await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }); });
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(MAKER_FILE, 'utf8') }));
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version: 14, cli: true, paired: req.headers()['x-helper-token'] === CODE });
    if (path === '/pair-confirm') return ok({ code: CODE });
    if (path === '/account') return ok({ signedIn: true, plan: 'team', credits: 500, usedToday: 0, dailyLimit: 30, account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true });
    if (path === '/list') return ok({ items: [] });
    if (path === '/cost') return ok({ credits: 10 });
    if (path === '/generate') { sent.push(JSON.parse(req.postData() || '{}').prompt); if (fail) { await held; return ok({ error: '접수하지 못했어요' }, 500); } return ok({ id: 'job-1', status: 'queued' }); }
    return ok({}, 404);
  });
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE.toLowerCase());
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await page.click('#aiTabChat');
  return { sent, release };
}
const story = (page, on) => page.evaluate(filled => {
  document.getElementById('ci_subject').value = filled ? 'a young baker' : '';
  document.getElementById('ci_event').value = filled ? 'bakes the first loaf' : '';
  document.querySelectorAll('#timelineWrap .tl-scene').forEach(el => { el.value = filled ? 'the baker works at the oven' : ''; });
  renderPrompt();
}, on);

test('다른 화면이 만들기 창을 열어도 빈 양식은 막힌다 — 단추를 억지로 켜도 보내지 않는다', async ({ page }) => {
  const { sent } = await open(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:make-video', { detail: { prompt: lastPromptCn } })));
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfWarn')).toContainText('비어 있는 곳: ');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await expect(page.locator('#hfFinish')).toBeHidden();   // 나눈 대화가 없으면 마무리할 것도 없다
  await page.evaluate(() => { const go = document.getElementById('hfGo'); go.disabled = false; go.click(); });
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.waitForTimeout(300);
  expect(sent).toEqual([]);
});

test('앞 접수가 실패한 뒤에도 그 사이 빈 글로 다시 연 창의 단추는 켜지지 않는다', async ({ page }) => {
  const { sent, release } = await open(page, { fail: true });
  await story(page, true);
  await page.evaluate(() => { document.getElementById('hfMakeBtn').click(); });
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.length).toBe(1);
  await page.click('#hfCancel');
  await story(page, false);
  await page.evaluate(() => { document.getElementById('hfMakeBtn').click(); });
  release();
  await expect(page.locator('#hfWarn')).toContainText('접수하지 못했어요');   // 앞 접수가 어떻게 됐는지도 함께 남는다
  await expect(page.locator('#hfWarn')).toContainText('아직 프롬프트가 완성되지 않아');
  await expect(page.locator('#hfGo')).toBeDisabled();
  expect(sent.length).toBe(1);
});

test('편으로 만들기: 고른 편에 빈 자리가 있으면 막고, 그 편을 빼면 만들 수 있다', async ({ page }) => {
  await chooseSeedance(page);
  await page.addInitScript(() => localStorage.setItem('seedanceChatSession', JSON.stringify({ v: 1, at: Date.now(), finalized: true, messages: [{ role: 'assistant', text: '2편', applied: '', suggestions: ['📄 1편 보기', '📄 2편 보기'], images: [] }], plan: null, overrides: [], song: null, shownPart: 0, review: null,
    parts: [1, 2].map(n => ({ n, start: (n - 1) * 10, seconds: 10, prompt: n === 1 ? '【任务类型】文生视频\n女孩在雨中等人。' : '【任务类型】文生视频\n<镜头2画面>', value: { axes: { task: ['t2v'], duration: ['10s'] }, content: { subject: '女孩', event: '等人' }, timeline: [{ scene: '女孩', dialog: '' }] }, song: null, ratio: '9:16', batch: 'b', tool: 'seedance_2_5' })) })));
  await open(page);
  await page.locator('#aiChatSuggest .ai-chip', { hasText: '📄 1편 보기' }).click();
  await page.evaluate(() => { document.getElementById('hfMakeBtn').click(); });
  await expect(page.locator('#hfConfirm')).toHaveClass(/parts/);
  await expect(page.locator('#hfWarn')).toContainText('비어 있는 곳: 구간 2 장면');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.locator('#hfPartsBox input[type="checkbox"]').nth(1).uncheck();
  await expect(page.locator('#hfWarn')).not.toContainText('비어 있는 곳');
  await expect(page.locator('#hfGo')).toBeEnabled();
  /* 빈 편이 있는 동안 감춘 「다시 쓸까요?」 상자는 그 편을 빼면 다시 나온다 */
  await page.locator('#hfPartsBox input[type="checkbox"]').nth(1).check();
  await page.evaluate(() => { const other = document.querySelector('input[name="hfModel"][value="happy_wan"]'); other.checked = true; other.dispatchEvent(new Event('change', { bubbles: true })); });
  await expect(page.locator('#hfRetool')).toBeHidden();
  await page.locator('#hfPartsBox input[type="checkbox"]').nth(1).uncheck();
  await expect(page.locator('#hfRetool')).toBeVisible();
});

test('아무것도 안 썼으면 복사하지 않고 한글 번역도 부르지 않는다 · 한 칸이라도 쓰면 글과 남은 자리를 보여 준다', async ({ page }) => {
  await openMaker(page);
  let calls = 0;
  await page.route('https://api.deepseek.com/**', route => { calls += 1; return route.abort(); });
  await page.evaluate(() => { window.__copied = []; navigator.clipboard.writeText = async text => { window.__copied.push(text); }; document.getElementById('copyBtn').click(); });
  await expect(page.locator('.toast').last()).toContainText('아직 프롬프트가 없어요');
  await page.evaluate(() => { document.getElementById('langToggleBtn') && document.getElementById('langToggleBtn').click(); renderPrompt(); });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.__copied)).toEqual([]);
  expect(calls).toBe(0);
  await expect(page.locator('#promptOut')).toBeEmpty();
  await page.evaluate(() => { document.getElementById('ci_ending').value = 'they smile at each other'; renderPrompt(); });
  await expect(page.locator('#promptOut')).not.toBeEmpty();
  await expect(page.locator('#placeholderWarn')).toContainText('주체');
});
