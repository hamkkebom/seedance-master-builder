import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, openMaker, MAKER_FILE } from './helpers.js';

/* 🎬 완성본 굽기 — 「✂ 편집」 탭의 문서를 팀 영상 서버(/edit/*)가 영상 한 편으로 굽는다.
   문서 보내기 → 서버가 말한 재료만 올리기 → 굽기 → 진행 → 받기. 진짜 서버는 부르지 않는다 (가짜 응답) */
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);              // 공용 비밀번호
const PERSON = 'mk2.7.1.9999999999999.' + 'd'.repeat(64);          // 사람별 계정
const JOB = 'ab'.repeat(12);
const dataUrl = (type, text) => `data:${type};base64,${Buffer.from(text).toString('base64')}`;
const DOC = {
  format: 'maker-edit', version: 1, title: '굽기 시험: 1/2', width: 1280, height: 720, fps: 24, seq: 5,
  assets: {
    v1: { kind: 'video', name: '영상 하나', src: dataUrl('video/mp4', 'VIDEO-BYTES-1'), duration: 5, hasAudio: true },
    s1: { kind: 'audio', name: '소리 하나', src: dataUrl('audio/mpeg', 'SOUND-BYTES-1'), duration: 5, hasAudio: true },
    s2: { kind: 'audio', name: '안 들리는 소리', src: dataUrl('audio/mpeg', 'SILENT'), duration: 5, hasAudio: true },
  },
  tracks: [
    { id: 't-cap', kind: 'caption', name: '자막', volume: 1, style: { font: 'KoPub Batang' }, clips: [{ id: 'c1', start: 0, dur: 2, text: '자막', x: 0.5, y: 0.88 }] },
    { id: 't-v', kind: 'video', name: '영상', volume: 1, clips: [{ id: 'k1', asset: 'v1', start: 0, in: 0, dur: 5, volume: 0, x: 0.5, y: 0.5, scale: 1 }] },
    { id: 't-a', kind: 'audio', name: '소리', volume: 1, clips: [{ id: 'k2', asset: 's1', start: 0, in: 0, dur: 5, volume: 1 }] },
    { id: 't-b', kind: 'audio', name: '끈 소리', volume: 0, clips: [{ id: 'k3', asset: 's2', start: 0, in: 0, dur: 5, volume: 1 }] },
  ],
};

async function fakeServer(page, opts = {}) {
  const token = opts.person ? PERSON : TOKEN;
  const stuck = opts.stuck || [];   // 로그인 확인이 계속 안 되는 경로
  const hiccups = new Set(opts.hiccups || []);   // 로그인 확인이 한 번 안 되는 경로 (/health 는 답을 막지 않고 「확인 못 함」이라고만 한다)
  const st = { calls: [], begun: null, uploads: [], polls: 0, cancels: 0, features: opts.features || ['video', 'board', 'edit-render'], states: opts.states || [{ state: 'queued', ahead: 1 }, { state: 'rendering', percent: 40 }, { state: 'done', percent: 100, bytes: 9 }] };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const h = req.headers();
    st.calls.push(`${req.method()} ${url.pathname}`);
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const good = h['x-helper-token'] === token;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: st.features, cli: true, ready: true, notice: '', problems: [], paired: good, auth: hiccups.has('/health') ? 'unavailable' : good ? 'ok' : 'none', serverTime: Date.now() });
    if (!good) return ok({ error: '다시 로그인해 주세요.', code: 'pass_expired' }, 401);
    if (hiccups.delete(url.pathname) || stuck.includes(url.pathname)) return ok({ error: '로그인 확인이 잠시 안 되고 있어요.', code: 'auth_unavailable' }, 503);
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: 100, account: 'me***@gmail.com', locked: true, lockedAccount: 'me***@gmail.com', accountOk: true, activeAccount: 'main', accountCount: 1 });
    if (url.pathname === '/list') return ok({ items: [], usedToday: 0, dailyLimit: 30 });
    if (url.pathname === '/storyboard/list') return ok({ items: [], usedToday: 0, dailyLimit: 40 });
    if (url.pathname === '/edit/begin') {
      st.begun = JSON.parse(req.postData() || '{}');
      return ok({ id: JOB, seconds: 5, width: 1280, height: 720, need: [{ n: 0, asset: 's1', name: '소리 하나', kind: 'audio' }, { n: 1, asset: 'v1', name: '영상 하나', kind: 'video' }], fonts: [{ from: 'KoPub Batang', to: 'NanumMyeongjo' }], maxBytes: 600 * 1048576 });
    }
    if (url.pathname === '/edit/asset') { st.uploads.push({ id: url.searchParams.get('id'), n: url.searchParams.get('n'), type: h['content-type'], body: (req.postDataBuffer() || Buffer.alloc(0)).toString('utf8') }); return ok({ left: 2 - st.uploads.length }); }
    if (url.pathname === '/edit/start') return ok({ state: 'queued' });
    if (url.pathname === '/edit/status') { const s = st.states[Math.min(st.polls, st.states.length - 1)]; st.polls += 1; return ok({ percent: 0, ahead: 0, bytes: 0, error: '', seconds: 5, ...s }); }
    if (url.pathname === '/edit/file') return route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.from('BAKED-MP4') });
    if (url.pathname === '/edit/cancel') { st.cancels += 1; return ok({ state: 'gone' }); }
    return ok({ error: '없는 경로입니다.', code: 'not_found' }, 404);
  });
  return st;
}

async function setup(page, opts = {}) {
  await blockNetwork(page);
  const st = await fakeServer(page, opts);
  await page.route('http://127.0.0.1:8766/**', route => route.abort());
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; window.SeedanceTestLocalAccess = () => 'prompt'; });
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(opts.person
    ? { token: PERSON, expiresAt: Date.now() + 3600000, gemini: true, user: { id: '7', login: 'minsu', name: '김민수', role: 'trainee', active: true, password: 'set', dailyCredits: null, monthlyCredits: 100, extraCredits: 0, onlyAccounts: [] } }
    : { token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  if (opts.person) await page.fill('#gateId', 'minsu'); else await page.click('#gateTeam');
  await page.fill('#gatePw', opts.person ? 'minsu-pass-1' : '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.click('#aiTabEdit');
  await page.evaluate(doc => MakerEdit.load(doc), DOC);
  await expect(page.locator('#edMeta')).toContainText('자막 1개');
  return st;
}

test('완성본 굽기: 문서(재료 주소는 빼고) → 서버가 말한 재료만 올리기 → 굽기 → 내려받기', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await setup(page);
  const download = page.waitForEvent('download');
  await page.click('#edBakeBtn');
  const file = await download;
  expect(file.suggestedFilename()).toBe('굽기 시험 1 2.mp4');
  expect(readFileSync(await file.path(), 'utf8')).toBe('BAKED-MP4');
  await expect(page.locator('#edStatus')).toContainText('완성본을 구웠습니다');
  await expect(page.locator('#edStatus')).toContainText('KoPub Batang → NanumMyeongjo');
  await expect(page.locator('#edBakeLink')).toBeVisible();
  await expect(page.locator('#edBakeBtn')).toHaveText('🎬 완성본 굽기');
  /* 서버로 간 것 */
  expect(st.begun.format).toBe('maker-edit');
  expect(st.begun.tracks.length).toBe(4);
  expect(Object.values(st.begun.assets).every(a => a.src === undefined), '재료 주소(내 PC 경로)는 보내지 않는다').toBe(true);
  expect(JSON.stringify(st.begun)).not.toContain('base64');
  expect(st.uploads).toEqual([
    { id: JOB, n: '0', type: 'application/octet-stream', body: 'SOUND-BYTES-1' },
    { id: JOB, n: '1', type: 'application/octet-stream', body: 'VIDEO-BYTES-1' }]);
  const order = st.calls.filter(c => c.includes('/edit/'));
  expect(order.slice(0, 4)).toEqual(['POST /edit/begin', 'POST /edit/asset', 'POST /edit/asset', 'POST /edit/start']);
  expect(order[order.length - 1]).toBe('GET /edit/file');
  expect(st.cancels).toBe(0);
  /* 굽기는 편집 문서를 바꾸지 않는다 */
  expect(await page.evaluate(() => MakerEdit.history().length)).toBe(0);
  expect(errors).toEqual([]);
});

/* 2026-12-16 에 사람별 계정이 생겼는데 편집 탭만 공용 통행증만 알아봐서, 로그인한 사람에게 「로그인해 주세요」라고 했다 (2026-12-23 고침) */
test('개인 계정으로 로그인한 사람도 완성본을 굽는다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await setup(page, { person: true });
  const download = page.waitForEvent('download');
  await page.click('#edBakeBtn');
  expect(readFileSync(await (await download).path(), 'utf8')).toBe('BAKED-MP4');   // 가짜 서버는 그 사람의 통행증이 아니면 401 을 준다
  await expect(page.locator('#edStatus')).toContainText('완성본을 구웠습니다');
  expect(st.uploads.length).toBe(2);
  expect(errors).toEqual([]);
});

/* 사람별 계정은 영상 서버가 요청마다 로그인을 확인한다 — 한 번 삐끗했다고 다 올린 재료와 굽던 것을 버리면 처음부터 다시 올려야 한다 */
test('로그인 확인이 잠깐 안 돼도 굽던 것을 버리지 않고 이어 간다', async ({ page }) => {
  const st = await setup(page, { person: true, hiccups: ['/health', '/edit/asset', '/edit/status', '/edit/file'], states: [{ state: 'done', percent: 100, bytes: 9 }] });
  const download = page.waitForEvent('download');
  await page.click('#edBakeBtn');
  expect(readFileSync(await (await download).path(), 'utf8')).toBe('BAKED-MP4');
  await expect(page.locator('#edStatus')).toContainText('완성본을 구웠습니다');
  expect(st.uploads.map(u => u.n)).toEqual(['0', '1']);
  expect(st.calls.filter(c => c === 'POST /edit/asset').length).toBe(3);   // 거절된 첫 번째만 다시 보냈다
  expect(st.cancels).toBe(0);
});

test('로그인 확인은 메이커 어디서나 공용 · 개인 통행증을 모두 알아본다', () => {
  const shapes = readFileSync(MAKER_FILE, 'utf8').match(/\/\^(?:\(\?:)?mk1\\\.[^\n]*?\$\//g) || [];
  expect(shapes.length).toBeGreaterThan(0);
  for (const shape of shapes) {
    const re = new RegExp(shape.slice(1, -1));
    expect([re.test(TOKEN), re.test(PERSON)], shape).toEqual([true, true]);
  }
});

test('굽다가 실패하면 서버가 말한 까닭을 보여 주고, 서버에 남은 것을 치운다', async ({ page }) => {
  const st = await setup(page, { states: [{ state: 'rendering', percent: 10 }, { state: 'failed', error: '완성본을 굽지 못했어요. 재료 파일이 온전한지 확인하고 다시 눌러 주세요.' }] });
  await page.click('#edBakeBtn');
  await expect(page.locator('#edStatus')).toContainText('재료 파일이 온전한지');
  await expect(page.locator('#edStatus')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#edBakeLink')).toBeHidden();
  await expect.poll(() => st.cancels).toBe(1);
  await expect(page.locator('#edBakeBtn')).toHaveText('🎬 완성본 굽기');
});

test('굽는 중에 단추를 다시 누르면 멈추고 서버에도 알린다', async ({ page }) => {
  const st = await setup(page, { states: [{ state: 'rendering', percent: 5 }] });
  await page.click('#edBakeBtn');
  await expect(page.locator('#edStatus')).toContainText('굽는 중 5%');
  await expect(page.locator('#edBakeBtn')).toHaveText('■ 굽기 멈추기');
  await page.click('#edBakeBtn');
  await expect(page.locator('#edStatus')).toContainText('굽기를 멈췄습니다');
  await expect(page.locator('#edBakeBtn')).toHaveText('🎬 완성본 굽기');
  expect(st.cancels).toBe(1);
  expect(st.calls).not.toContain('GET /edit/file');
});

test('서버가 아직 굽기를 모르면 올리지 않고 알려 준다 · 파일로 연 메이커에서는 굽지 않는다', async ({ page }) => {
  const st = await setup(page, { features: ['video', 'board'] });
  await page.click('#edBakeBtn');
  await expect(page.locator('#edStatus')).toContainText('아직 완성본 굽기를 지원하지 않습니다');
  expect(st.calls.some(c => c.includes('/edit/'))).toBe(false);
  /* 파일로 연 메이커 */
  await openMaker(page);
  expect(await page.evaluate(doc => { MakerEdit.load(doc); return MakerEdit.bake(); }, DOC)).toBe(false);
  await expect(page.locator('#edStatus')).toContainText('웹 주소로 연 메이커');
});

test('로그인 확인이 계속 안 되면 끝없이 묻지 않고 까닭을 알린다', async ({ page }) => {
  const st = await setup(page, { person: true, stuck: ['/edit/begin'] });
  await page.click('#edBakeBtn');
  await expect(page.locator('#edStatus')).toContainText('로그인 확인이 잠시 안 되고 있어요', { timeout: 15000 });
  await expect(page.locator('#edStatus')).toHaveAttribute('data-state', 'error');
  expect(st.calls.filter(c => c === 'POST /edit/begin').length).toBe(8);
  await expect(page.locator('#edBakeBtn')).toHaveText('🎬 완성본 굽기');
});

test('다시 묻기를 기다리는 중에도 「멈추기」가 바로 듣고, 치우라는 말은 한 번 막혀도 다시 보낸다', async ({ page }) => {
  const st = await setup(page, { person: true, stuck: ['/edit/status'], hiccups: ['/edit/cancel'] });
  await page.evaluate(() => { window.SeedanceTestPollMs = 60000; });   // 다시 묻기까지 1분
  const asked = page.waitForResponse(response => response.url().includes('/edit/status'));
  await page.click('#edBakeBtn');
  await asked;
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
  await page.evaluate(() => { window.SeedanceTestPollMs = 50; });
  await page.click('#edBakeBtn');
  await expect(page.locator('#edStatus')).toContainText('굽기를 멈췄습니다');
  await expect(page.locator('#edBakeBtn')).toHaveText('🎬 완성본 굽기');
  await expect.poll(() => st.cancels).toBe(1);
  expect(st.calls.filter(c => c === 'POST /edit/cancel').length).toBe(2);
});

/* 편집 탭에는 대화가 없다 — 굽기는 「대화 밖의 과정」으로 남는다 (convo-log.spec.js 의 내부 과정) */
test('굽기 과정도 남는다: 보낸 편집 문서 · 시작 · 다 구워졌는지', async ({ page }) => {
  await setup(page);
  const steps = [];
  await page.route(`${PROXY}/convo/steps`, route => { steps.push(...JSON.parse(route.request().postData() || '{}').steps); return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); });
  await page.evaluate(() => { window.SeedanceConvoWaitMs = 50; });
  await page.click('#edBakeBtn');
  await expect(page.locator('#edStatus')).toContainText('완성본을 구웠습니다');
  await expect.poll(() => steps.filter(s => s.step.startsWith('edit.')).map(s => [s.kind, s.step, s.ok, s.session])).toEqual([
    ['make', 'edit.edit.begin', true, ''], ['make', 'edit.edit.start', true, ''], ['result', 'edit.result', true, '']]);
  expect(steps[0].data.request.tracks[0].clips[0].text).toBe('자막');
  expect(JSON.stringify(steps)).not.toContain('base64');
});
