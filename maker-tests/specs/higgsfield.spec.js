import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openMaker, blockNetwork, passGate, MAKER_FILE, chooseSeedance, chooseChineseHappyWan, writeStoryBeforeMake } from './helpers.js';

test.beforeEach(({ page }) => writeStoryBeforeMake(page));   // 빈 양식으로는 만들 수 없다

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));
/* 이 파일은 Seedance 2.5 흐름을 시험한다 — 기본 도구가 Happy Wan(2026-12-15)이 되어 Seedance 를 골라 둔 사람으로 연다 */
test.beforeEach(({ page }) => chooseSeedance(page));

/* Higgsfield 바로 생성: 각자 자기 컴퓨터의 로컬 도우미(127.0.0.1:8766)가 자기 CLI로 만든다.
   짝맞춤 코드 → 복사하면 「바로 생성할까요?」 → 도우미 /generate 로 프롬프트·길이·비율을 보낸다 → 「만든 영상」 탭.
   실제 도우미·Higgsfield는 부르지 않는다 (가짜 응답) */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';

/* 도우미는 웹 주소로 연 메이커에서만 쓴다 → 같은 HTML을 localhost 주소로 내어 준다 */
async function openWebMaker(page, hash = '', beforeLoad = null, platform = 'Win32', setupLater = true) {
  await blockNetwork(page);
  // 설치 안내는 Windows에서만 보인다 → CI(리눅스)에서도 Windows PC처럼 보이게
  await page.addInitScript(p => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => p }); }, platform);
  // 로그인 직후 설치 안내 창은 따로 시험한다 → 다른 시험에서는 「나중에」를 눌러 둔 것처럼
  if (setupLater) await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); });
  if (beforeLoad) await beforeLoad();
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; });   // 이 시험들은 설치 안내 화면을 따로 보지 않는다 (helper-gate.spec.js)
  await page.goto(WEB + hash);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}

async function fakeHelper(page, { items = [], running = true, version = 1, account = { account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true } } = {}) {
  const sent = { generate: null };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!running) return route.abort();
    const paired = req.headers()['x-helper-token'] === CODE;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (path === '/pair-confirm') { sent.confirmed = (sent.confirmed || 0) + 1; return ok({ code: CODE }); }
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: '짝맞춤 코드가 맞지 않습니다.' }) });
    if (path === '/account') return ok(Object.assign({ signedIn: true, plan: 'team', credits: 120, usedToday: 1, dailyLimit: 30 }, account));
    if (path === '/list') return ok({ items: typeof items === 'function' ? items() : items });
    if (path === '/cost') {
      const q = Object.fromEntries(new URL(req.url()).searchParams);
      sent.costBy = sent.costBy || {}; sent.costBy[q.model || 'seedance_2_5'] = q;
      if ((q.model || 'seedance_2_5') === 'seedance_2_5') sent.cost = q;
      sent.costs = (sent.costs || []).concat([q]);
      return ok({ credits: q.model === 'magi_2' ? 12 : q.model === 'happy_wan' ? Number(q.duration) * 2 : 45 });
    }
    if (path === '/relogin') { sent.relogin = true; return route.fulfill({ status: 202, contentType: 'application/json', body: '{"ok":true}' }); }
    if (path === '/generate') { sent.generate = { body: JSON.parse(req.postData() || '{}'), token: req.headers()['x-helper-token'] }; return ok({ id: 'job-123', status: 'queued' }); }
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
}

test('짝맞춤 후 복사하면 「바로 생성할까요?」 → 생성하기로 도우미에 프롬프트·길이·비율을 보내고 결과 탭으로 간다', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfCost')).toContainText('45 크레딧');
  await page.selectOption('#hfRatio', '9:16');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.token).toBe(CODE);
  expect(sent.generate.body.prompt).toContain('【任务类型】');
  expect(sent.generate.body.aspect_ratio).toBe('9:16');
  expect(sent.generate.body.duration).toBeGreaterThanOrEqual(4);
  await expect(page.locator('#aiPanelResults')).toBeVisible();
});

test('「만든 영상」 탭은 내 Higgsfield 기록을 카드로 보여 주고, https가 아닌 영상 주소는 쓰지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page, { items: [
    { id: 'job-a', created_at: '2026-11-29T05:00:00Z', status: 'completed', prompt: '【任务类型】文生视频', params: { duration: 15, aspect_ratio: '9:16', resolution: '720p', generate_audio: true }, video_url: 'https://example.com/a.mp4' },
    { id: 'job-b', created_at: '2026-11-29T05:05:00Z', status: 'in_progress', prompt: '【任务类型】文生视频', params: { duration: 10, aspect_ratio: '16:9', resolution: '720p', generate_audio: false }, video_url: '' },
    { id: 'job-c', created_at: '2026-11-29T05:06:00Z', status: 'completed', prompt: 'x', params: {}, video_url: 'javascript:alert(1)' }
  ] });
  await pair(page);
  await expect(page.locator('.hf-card')).toHaveCount(3);
  await expect(page.locator('.hf-card.st-completed video').first()).toHaveAttribute('src', 'https://example.com/a.mp4');
  await expect(page.locator('.hf-card.st-completed video')).toHaveCount(1);
  await expect(page.locator('.hf-card.st-in_progress')).toContainText('만드는 중');
  await expect(page.locator('#hfCount')).toContainText('3개');
});

test('도우미가 꺼져 있으면 설치·실행 안내를 보이고, 복사해도 생성을 묻지 않는다', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWebMaker(page);
  await fakeHelper(page, { running: false });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('한 번만 설치');
  await expect(page.locator('#hfHelper a[download="시던스-도우미-설치.cmd"]')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');
  await expect(page.locator('#hfHelper a[href="seedance-helper://start"]')).toBeVisible();
  await page.click('#aiTabChat');
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await page.waitForTimeout(600);
  await expect(page.locator('#hfConfirm')).toBeHidden();
});

test('틀린 짝맞춤 코드는 연결되지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', 'WRONG000');
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfPairInput')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('seedanceHfHelperToken'))).toBeNull();
});

test('파일로 연 메이커는 도우미에 짝맞춤 코드를 보내지 않고 웹 주소로 열라고 안내한다', async ({ page }) => {
  await openMaker(page);
  let calls = 0;
  await page.route(`${HELPER}/**`, route => { calls++; return route.abort(); });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('웹 주소로 연 메이커에서만');
  await expect(page.locator('#hfPairInput')).toHaveCount(0);
  expect(calls).toBe(0);
});

test('도우미가 정해진 계정으로 고정돼 있는데 다른 계정으로 로그인돼 있으면 바꾸라고 안내하고 생성을 묻지 않는다', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openWebMaker(page);
  const sent = await fakeHelper(page, { account: { account: 'me***@gmail.com', locked: true, lockedAccount: 'te***@team.com', accountOk: false } });
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE);
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('정해진 Higgsfield 계정(te***@team.com)으로 로그인해 주세요');
  await page.click('#hfHelper button:has-text("다시 로그인")');
  await expect.poll(() => sent.relogin).toBe(true);
  await expect(page.locator('.hf-card')).toHaveCount(0);
  await page.click('#aiTabChat');
  await page.click('#outGatePeek');
  await page.click('#copyBtn');
  await page.waitForTimeout(600);
  await expect(page.locator('#hfConfirm')).toBeHidden();
});

test('설치 스크립트가 연 주소(#hfpair=코드)로 들어오면 코드를 넣지 않아도 연결되고, 주소에서 코드가 지워진다', async ({ page }) => {
  await openWebMaker(page, `#hfpair=${CODE}`, () => fakeHelper(page));
  expect(page.url()).not.toContain('hfpair');
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await expect(page.locator('#hfPairInput')).toHaveCount(0);
});

test('도우미 설치 파일의 지문(SHA-256)이 지금 파일과 맞는다 — 고친 뒤 node tools/stamp-helper.mjs 를 잊지 않게', () => {
  const script = fileURLToPath(new URL('../../tools/stamp-helper.mjs', import.meta.url));
  expect(() => execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' })).not.toThrow();
});

test('주소에 틀린 코드(#hfpair=)를 심어도 저장하지 않는다 (다른 사이트가 연결을 끊지 못하게)', async ({ page }) => {
  await openWebMaker(page, '#hfpair=WRONG000', () => fakeHelper(page));
  expect(page.url()).not.toContain('hfpair');
  expect(await page.evaluate(() => localStorage.getItem('seedanceHfHelperToken'))).toBeNull();
});

test('Windows가 아닌 컴퓨터에는 설치 버튼 대신 「Windows에서만」 안내를 보인다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page, { running: false }), 'MacIntel');
  await page.click('#aiTabResults');
  await expect(page.locator('#hfHelper')).toContainText('Windows 컴퓨터에서만');
  await expect(page.locator('#hfHelper a[download]')).toHaveCount(0);
});

test('비밀번호(또는 키)로 로그인했는데 도우미가 없으면 바로 설치 안내 창이 뜨고, 「나중에」로 닫힌다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page, { running: false }), 'Win32', false);
  const dlg = page.locator('#hfSetup');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('한 번만 설치');
  await expect(dlg.locator('a[download="시던스-도우미-설치.cmd"]')).toBeVisible();
  await dlg.locator('button:has-text("나중에")').click();
  await expect(dlg).toHaveCount(0);
});

test('로그인했을 때 도우미가 이미 연결돼 있으면 설치 안내 창을 띄우지 않는다', async ({ page }) => {
  await page.addInitScript(code => { localStorage.setItem('seedanceHfHelperToken', code); }, CODE);
  await openWebMaker(page, '', () => fakeHelper(page), 'Win32', false);
  await page.waitForTimeout(800);
  await expect(page.locator('#hfSetup')).toHaveCount(0);
});

test('「🔗 이 컴퓨터와 연결하기」를 누르면 (도우미 화면 확인 뒤) 코드를 넣지 않아도 연결되고 「🎞 영상 만들기」 버튼이 생긴다', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page); });
  await page.click('#aiTabResults');
  await expect(page.locator('#hfMakeBtn')).toBeHidden();
  await page.click('#hfConnectBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  expect(sent.confirmed).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('seedanceHfHelperToken'))).toBe(CODE);
  await expect(page.locator('#hfMakeBtn')).toBeVisible();
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
});

test('로그인했는데 도우미는 있고 연결이 안 돼 있으면, 로그인 직후 창에 「연결하기」 버튼이 뜬다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page), 'Win32', false);
  const dlg = page.locator('#hfSetup');
  await expect(dlg).toBeVisible();
  await dlg.locator('#hfConnectBtn').click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('#hfMakeBtn')).toBeVisible();
});

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('사진 참조: 대화에 넣은 사진이 참조 사진으로 들어가고, 초안을 켜면 초안으로 도우미에 보낸다', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page); });
  await pair(page);
  await page.evaluate(src => { window.SeedanceChatPhotos = () => [src, src]; }, PNG);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(2);
  await expect(page.locator('#hfDraft')).not.toBeChecked();   // 기본은 초안 끔 · 1080p
  await expect(page.locator('#hfRes')).toHaveValue('1080p');
  await page.check('#hfDraft');
  await expect.poll(() => sent.cost && sent.cost.draft).toBe('true');
  expect(sent.cost.images).toBe('2');
  await page.locator('#hfRefsList .hf-ref-x').first().click();
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(1);
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.images).toHaveLength(1);
  expect(sent.generate.body.images[0]).toBe(PNG);
  expect(sent.generate.body.draft).toBe(true);
});

test('사진이 필요한 작업(참조)인데 사진이 없으면 만들지 못하게 막고, 사진을 넣으면 풀린다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page));
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { state.task = new Set(['r2v']); renderSlots(); renderPrompt(); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText('참조 사진이 필요');
  await expect(page.locator('#hfGo')).toBeDisabled();
  const png = Buffer.from(PNG.split(',')[1], 'base64');
  await page.setInputFiles('#hfRefsFile', { name: 'face.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(1);
  await expect(page.locator('#hfGo')).toBeEnabled();
});

test('초안이 완성되면 「✅ 이걸로 확정」 → 해상도만 골라 초안 번호로 확정을 보낸다', async ({ page }) => {
  let sent;
  const draft = { id: 'aaaaaaaa-0000-4000-8000-000000000001', created_at: '2026-11-29T05:00:00Z', status: 'completed', prompt: '【任务类型】文生视频', params: { duration: 10, aspect_ratio: '9:16', resolution: '480p', generate_audio: true }, draft: true, refs: 1, video_url: 'https://example.com/d.mp4' };
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page, { items: [draft] }); });
  await pair(page);
  const card = page.locator('.hf-card').first();
  await expect(card).toContainText('✏️ 초안');
  await card.locator('button:has-text("이걸로 확정")').click();
  await expect(page.locator('#hfConfirmTitle')).toContainText('확정');
  await expect(page.locator('#hfRefsBox')).toBeHidden();
  await expect(page.locator('#hfDraftRow')).toBeHidden();
  await expect.poll(() => sent.cost && sent.cost.draft_job_id).toBe(draft.id);
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body).toEqual({ draft_job_id: draft.id, resolution: '1080p' });
});

test('만드는 중이던 영상이 완성되면 결과 탭을 안 열고 있어도 알려 주고, 탭에 표시한다', async ({ page }) => {
  let done = false;
  const job = () => ({ id: 'bbbbbbbb-0000-4000-8000-000000000002', created_at: '2026-11-29T05:00:00Z', status: done ? 'completed' : 'in_progress', prompt: 'x', params: { duration: 5 }, draft: false, video_url: done ? 'https://example.com/b.mp4' : '' });
  await page.addInitScript(() => { window.SeedanceTestPollMs = 400; });   // 20초 대신 짧게 다시 확인 (가짜 시계 없이)
  await openWebMaker(page, '', () => fakeHelper(page, { items: () => [job()] }));
  await pair(page);
  await expect(page.locator('#aiTabResults')).toContainText('⏳1');
  await page.click('#aiTabChat');
  done = true;
  await expect(page.locator('#toast')).toContainText('영상이 완성됐어요');
  await expect(page.locator('#aiTabResults')).toContainText('✅1');
  await page.click('#aiTabResults');
  await expect(page.locator('#aiTabResults')).not.toContainText('✅');
});

test('대화의 「🎞 바로 영상 만들기」(seedance:make-video)는 연결돼 있으면 확인 창을 연다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page));
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:make-video')));
  await expect(page.locator('#hfConfirm')).toBeVisible();
});

test('영상 만들기: Seedance 2.5 / MAGI-2 중 고르고, 두 모델 가격과 현재 크레딧이 보이며, MAGI-2는 1080p·초안 없이 보낸다', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page); });
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfCostSeedance')).toContainText('45 크레딧');
  await expect(page.locator('#hfCostMagi')).toContainText('12 크레딧');
  await expect(page.locator('#hfBalance')).toContainText('현재 크레딧 120');
  await expect(page.locator('#hfCost')).toContainText('이번에 45 크레딧 → 만든 뒤 75 남음');
  await page.click('.hf-model:has(input[value="magi_2"])');
  await expect(page.locator('#hfDraftRow')).toBeHidden();
  await expect(page.locator('#hfRes')).toBeDisabled();
  await expect(page.locator('#hfRes')).toHaveValue('1080p');
  await expect(page.locator('#hfCost')).toContainText('이번에 12 크레딧 → 만든 뒤 108 남음');
  expect(sent.costBy.magi_2.resolution).toBe('1080p');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.model).toBe('magi_2');
  expect(sent.generate.body.draft).toBe(false);
  expect(sent.generate.body.resolution).toBe('1080p');
  // 다음에 열면 다시 기본 설정(Seedance 2.5 · 1080p · 초안 끔)으로 시작한다
  await page.click('#aiTabChat');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('#hfRes')).toBeEnabled();
  await expect(page.locator('#hfRes')).toHaveValue('1080p');
  await expect(page.locator('#hfDraft')).not.toBeChecked();
  await expect(page.locator('#hfDraftRow')).toBeVisible();
});

test('영상 만들기: Happy Wan — 아는 도우미(8판)에서만 고르고, 31~45초를 고를 수 있으며 초안 없이 늘 1080p로 보낸다', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page, { version: 8 }); });
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeEnabled();
  await expect(page.locator('#hfWanNote')).toContainText('한 번에 45초까지');
  /* 다른 모델에서는 31초 넘는 길이가 없다 */
  await expect(page.locator('#hfDur option[value="45"]')).toHaveAttribute('disabled', '');
  await page.click('.hf-model:has(input[value="happy_wan"])');
  /* tool-first(2026-12-15): Seedance 도구로 쓴 글이라 「다시 쓸까요?」가 뜬다 — 이 시험은 글 그대로 보낸다 */
  await page.click('#hfRetool button:has-text("그대로 보내기")');
  await expect(page.locator('#hfDraftRow')).toBeHidden();
  await expect(page.locator('#hfRes')).toBeEnabled();
  await expect(page.locator('#hfRes option')).toHaveCount(1);              // 영상 화질은 1080p 로 고정 (2026-12-17 사용자 결정)
  await page.selectOption('#hfDur', '45');
  await expect(page.locator('#hfCostWan')).toContainText('90 크레딧');
  await expect(page.locator('#hfCost')).toContainText('이번에 90 크레딧 → 만든 뒤 30 남음');
  /* 45초는 Happy Wan 에만 묻는다 (다른 모델은 30초까지라 CLI 가 거절한다) */
  expect(sent.costs.filter(q => q.duration === '45').map(q => q.model)).toEqual(['happy_wan']);
  expect(sent.costBy.happy_wan.resolution).toBe('1080p');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body).toMatchObject({ model: 'happy_wan', duration: 45, resolution: '1080p', draft: false });
  /* 다시 열어 Seedance 로 바꾸면 길이는 30초로 */
  await page.click('#aiTabChat');
  await page.click('#hfMakeBtn');
  await page.click('.hf-model:has(input[value="happy_wan"])');
  await page.selectOption('#hfDur', '40');
  await page.click('.hf-model:has(input[value="seedance_2_5"])');
  await expect(page.locator('#hfDur')).toHaveValue('30');
});

test('영상 만들기: Happy Wan 으로 보낼 때만 첨부를 「图片1」로 부르고, 그 밖에는 프롬프트를 그대로 보낸다 (얼굴·입 금지를 덧붙이지 않는다)', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page, { version: 8 }); });
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  const song = '【生成目标】一段MV\n【参考素材】图 1是女孩，音频1是歌\n镜头 1(0-5秒)：女孩走在雨中。\n镜头 2：手拿伞。';
  const send = async (model, text = song) => {
    await page.click('#hfMakeBtn');
    await page.evaluate((p) => { document.getElementById('hfConfirm').dataset.prompt = p; }, text);
    await page.click(`.hf-model:has(input[value="${model}"])`);
    /* tool-first(2026-12-15): 글(Seedance 도구)과 형식이 다른 모델이면 「다시 쓸까요?」 — 이 시험은 그대로 보낸다 */
    const keep = page.locator('#hfRetool button:has-text("그대로 보내기")');
    if (await keep.isVisible()) await keep.click();
    await page.click('#hfGo');
    await expect(page.locator('#hfConfirm')).toBeHidden();
    return sent.generate.body.prompt;
  };
  const wan = await send('happy_wan');
  expect(wan).toContain('图片1是女孩');
  expect(wan).not.toContain('图 1');
  expect(wan).toBe(song.replace('图 1', '图片1'));   // 얼굴·입 금지는 덧붙이지 않는다
  /* Seedance 는 화면의 프롬프트 그대로 */
  await page.click('#aiTabChat');
  expect(await send('seedance_2_5')).toBe(song);
  /* 노래가 아닌 영상은 얼굴 금지를 붙이지 않는다 */
  await page.click('#aiTabChat');
  expect(await send('happy_wan', '镜头 1：女孩微笑。')).toBe('镜头 1：女孩微笑。');
});

test('영상 만들기: 예전 도우미는 Happy Wan 을 몰라(모르는 모델을 Seedance 로 만든다) 고르지 못하게 하고 새 판을 안내한다', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page, { version: 7 }); });
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfCostSeedance')).toContainText('45 크레딧');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeDisabled();
  await expect(page.locator('#hfModelWan')).toHaveClass(/off/);
  await expect(page.locator('#hfWanNote')).toContainText('PC 도우미를 새 판으로');
  await expect(page.locator('#hfCostWan')).toHaveText('—');
  expect(sent.costBy.happy_wan).toBeUndefined();
});

test('결과 카드에 어느 모델로 만들었는지 표시한다', async ({ page }) => {
  await openWebMaker(page, '', () => fakeHelper(page, { items: [
    { id: 'm1', job_type: 'magi_2', created_at: '2026-11-30T05:00:00Z', status: 'completed', prompt: 'x', params: { duration: 30 }, video_url: 'https://example.com/m.mp4' },
    { id: 's1', job_type: 'seedance_2_5', created_at: '2026-11-30T04:00:00Z', status: 'completed', prompt: 'y', params: { duration: 15 }, video_url: 'https://example.com/s.mp4' },
    { id: 'w1', job_type: 'happy_wan', created_at: '2026-11-30T03:00:00Z', status: 'completed', prompt: 'z', params: { duration: 45 }, video_url: 'https://example.com/w.mp4' },
  ] }));
  await pair(page);
  await expect(page.locator('.hf-card').nth(0)).toContainText('MAGI-2');
  await expect(page.locator('.hf-card').nth(1)).toContainText('Seedance 2.5');
  await expect(page.locator('.hf-card').nth(2)).toContainText('Happy Wan');
});

test('연결한 적이 있으면 도우미가 꺼져 있어도 「영상 만들기」가 보이고, 누르면 도우미를 켠 뒤 만들기 창이 열린다', async ({ page }) => {
  // 예전에 연결해 둔 컴퓨터(코드가 저장돼 있음)에서, 재부팅 뒤 도우미가 아직 안 뜬 상태
  let up = false;
  await openWebMaker(page, '', async () => {
    await page.addInitScript(code => { localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceTestPollMs = 150; }, CODE);
  });
  await page.route(`${HELPER}/**`, async route => {
    if (!up) return route.abort();
    const path = new URL(route.request().url()).pathname;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version: 4, cli: true, paired: true });
    if (path === '/account') return ok({ signedIn: true, credits: 120, accountOk: true, locked: false });
    if (path === '/cost') return ok({ credits: 45 });
    if (path === '/list') return ok({ items: [] });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#aiTabResults');   // 도우미를 찾아본다 → 꺼져 있음
  await page.click('#aiTabChat');
  await page.click('#outGatePeek');
  await expect(page.locator('#hfMakeBtn')).toBeVisible();          // 꺼져 있어도 버튼은 보인다
  await expect(page.locator('#hfMakeBtn')).toHaveAttribute('data-helper', 'off');
  // 누르면 도우미 켜기(seedance-helper://)를 부른다 → 조금 뒤 도우미가 뜬다
  await page.evaluate(() => { window.__started = 0; document.addEventListener('click', e => { const a = e.target.closest && e.target.closest('a[href^="seedance-helper://"]'); if (a) { e.preventDefault(); window.__started++; } }, true); });
  await page.click('#hfMakeBtn');
  // 버튼은 먼저 도우미를 한 번 더 찾아본 뒤에 켠다 → 느린 컴퓨터(CI)에서는 조금 뒤에 불린다
  await expect.poll(() => page.evaluate(() => window.__started)).toBe(1);
  await expect(page.locator('#hfConfirm')).toBeHidden();
  up = true;
  await expect(page.locator('#hfConfirm')).toBeVisible();          // 켜지면 바로 만들기 창
});

test('연결한 적이 없는 컴퓨터에서는 도우미가 꺼져 있으면 「영상 만들기」를 보이지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await page.route(`${HELPER}/**`, route => route.abort());
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#aiTabResults');
  await page.click('#aiTabChat');
  await page.click('#outGatePeek');
  await expect(page.locator('#hfMakeBtn')).toBeHidden();
});

/* 버그(사용자 제보 2026-12-03): 만든 영상에서 영상을 재생하다가 멈췄다.
   만드는 중인 영상이 있으면 목록을 10초마다 새로 받는데, 그때마다 카드를 모두 지우고 다시 그려 보고 있던 영상까지 새로 만들었다 */
test('결과 목록을 새로 받아도 그대로인 카드는 다시 그리지 않아, 보고 있던 영상이 그대로 남는다', async ({ page }) => {
  let n = 0, finish = false;
  const base = { created_at: '2026-12-03T01:00:00Z', job_type: 'seedance_2_5', prompt: '镜头', params: { duration: 10, aspect_ratio: '9:16', resolution: '1080p' } };
  await openWebMaker(page, '', async () => { await page.addInitScript(code => { localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceTestPollMs = 150; }, CODE); });
  // 가짜 도우미는 메이커를 연 뒤에 붙인다 (먼저 붙이면 네트워크 차단이 덮는다)
  await fakeHelper(page, { items: () => { n++; return [
    Object.assign({}, base, { id: 'job-wait', status: finish ? 'completed' : 'in_progress', video_url: finish ? 'https://example.com/new.mp4?sig=1' : '' }),
    Object.assign({}, base, { id: 'job-done', status: 'completed', video_url: `https://example.com/a.mp4?sig=${n}` }),   // 받을 때마다 주소의 서명이 바뀐다
  ]; } });
  await page.click('#aiTabResults');
  const done = page.locator('.hf-card[data-id="job-done"] video');
  await expect(done).toHaveCount(1);
  await page.evaluate(() => { document.querySelector('.hf-card[data-id="job-done"] video').__watching = true; });   // 지금 보고 있는 영상에 표시
  const before = n;
  await expect.poll(() => n).toBeGreaterThan(before + 3);                 // 목록을 여러 번 새로 받은 뒤에도
  expect(await page.evaluate(() => document.querySelector('.hf-card[data-id="job-done"] video').__watching)).toBe(true);   // 같은 영상 그대로다
  await expect(page.locator('.hf-card')).toHaveCount(2);
  finish = true;                                                           // 만들던 영상이 완성되면
  await expect(page.locator('.hf-card[data-id="job-wait"] video')).toHaveCount(1);   // 그 카드만 바뀌고
  expect(await page.evaluate(() => document.querySelector('.hf-card[data-id="job-done"] video').__watching)).toBe(true);   // 보고 있던 영상은 그대로다
  expect(await page.evaluate(() => Array.from(document.querySelectorAll('.hf-card')).map(c => c.dataset.id))).toEqual(['job-wait', 'job-done']);
});

/* 2026-12-15 사용자 결정: 생성은 45초까지 — Happy Wan 을 고르면 일반 영상도 한 번에 45초까지 (Seedance 2.5 · MAGI-2 는 30초까지) */
test('영상 만들기: 메이커 길이가 31~45초면 창이 Happy Wan 으로 시작해 그 길이 그대로 보내고, Seedance 로 바꾸면 30초로', async ({ page }) => {
  let sent;
  await openWebMaker(page, '', async () => { sent = await fakeHelper(page, { version: 8 }); });
  await pair(page);
  await page.click('#aiTabChat');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); setMakerDurationSeconds(40, GEN_MAX); });
  expect(await page.evaluate(() => currentDurationPlan().seconds)).toBe(40);
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfDur')).toHaveValue('40');
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeEnabled();   // 다른 모델도 고를 수 있다
  /* tool-first(2026-12-15): 글은 Seedance 도구로 썼고 모델은 Happy Wan — 「다시 쓸까요?」에 답하기 전에는 보내지 않는다. 여기서는 그대로 보낸다 */
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfRetool button:has-text("그대로 보내기")');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body).toMatchObject({ model: 'happy_wan', duration: 40 });
  await page.click('#aiTabChat');
  await page.click('#hfMakeBtn');
  await page.click('.hf-model:has(input[value="seedance_2_5"])');
  await expect(page.locator('#hfDur')).toHaveValue('30');
});

/* tool-first(2026-12-15): 길이 상한은 고른 영상 도구를 따른다 — 이 시험은 Happy Wan 을 고른 경우다 (Seedance 30초 상한은 tool-first.spec.js) */
test('길이: Happy Wan 이면 직접 입력은 4~45초 · 45초 이하 긴 기획은 나누지 않고 한 편 · 그보다 길면 예전처럼 30초씩', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    setMakerTool('happy_wan', { source: 'picker' });
    const box = document.createElement('input'); box.value = '42';
    onCustomDurationInput(box, true);
    return {
      custom: customDurationSeconds, over: (() => { box.value = '50'; onCustomDurationInput(box, true); return customDurationSeconds; })(),
      p40: planVideoParts({ total: 40 }).map(p => p.seconds), p45: planVideoParts({ total: 45 }).map(p => p.seconds), p60: planVideoParts({ total: 60 }).map(p => p.seconds)
    };
  });
  expect(r.custom).toBe(42);
  expect(r.over).toBe(45);
  expect(r.p40).toEqual([40]);
  expect(r.p45).toEqual([45]);
  expect(r.p60).toEqual([30, 30]);
});

test('만든 영상: 안 만들어진 까닭을 아는 만큼 보인다 — 같은 글로 거듭 실패하면 다시 눌러도 소용없다고 알린다', async ({ page }) => {
  const job = (id, status, prompt) => ({ id, status, prompt, created_at: '2026-12-22T13:05:00Z', job_type: 'happy_wan', params: { duration: 37, aspect_ratio: '16:9', resolution: '1080p' }, draft: false, refs: 0, video_url: '' });
  await openWebMaker(page);
  await fakeHelper(page, { version: 14, items: [job('a1', 'failed', '같은 글'), job('a2', 'failed', '같은 글'), job('b1', 'failed', '다른 글'), job('c1', 'nsfw', '셋째'), job('d1', 'ip_detected', '넷째'), job('e1', 'canceled', '다섯째'), job('f1', 'queued', '같은 글'), job('g1', 'failed', '여섯째'), job('g2', 'failed', '여섯째'), job('g3', 'completed', '여섯째')] });
  await pair(page);
  const card = id => page.locator(`.hf-card[data-id="${id}"]`);
  await expect(card('a1').locator('.hf-why')).toContainText('같은 글로 2번 만들지 못했어요');
  await expect(card('b1').locator('.hf-why')).toContainText('까닭을 알려 주지 않고 실패로 끝냈어요');
  await expect(card('b1').locator('.hf-why')).not.toContainText('같은 글로');
  await expect(card('c1').locator('.hf-why')).toContainText('안전 검사');
  await expect(card('d1')).toContainText('저작권 검사에 막힘');
  await expect(card('d1').locator('.hf-why')).toContainText('이름이나 사진을 빼 보세요');
  await expect(card('g1').locator('.hf-why')).not.toContainText('같은 글로');   // 같은 글이 된 적이 있다
  for (const id of ['e1', 'f1']) await expect(card(id).locator('.hf-why')).toHaveCount(0);
});
