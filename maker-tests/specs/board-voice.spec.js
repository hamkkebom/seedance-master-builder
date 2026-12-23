import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, catchSteps, MAKER_FILE, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 🎨 콘티 탭 8단계 — 목소리 교체.
   합격된 편의 대사를 인물별로 정한 목소리로 다시 입힌다 (팀 영상 서버의 /voice/* · Seed Audio 1.5).
   대사 글자는 이야기의 원문을 코드가 끼우고, AI 는 줄 번호로 연기 지문만 쓴다. 값은 만들기 전에 보여 주고 확인받는다.
   진짜 서버·Higgsfield·DeepSeek 는 부르지 않는다 (가짜 응답) */

const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const VID1 = 'a0000f11-0000-4000-8000-000000000001', VID2 = 'a0000f11-0000-4000-8000-000000000002';

const BRIEF = { what: '할머니가 손녀의 전화를 받고 웃는다', look: '극장용 3D 애니메이션', ratio: '16:9', total: 57, count: 2 };
const MATS = [
  { kind: 'person', name: '순자', look: '70대 할머니, 흰 파마머리', voice: '느리고 정다운 목소리' },
  { kind: 'person', name: '민지', look: '9살 여자아이, 양갈래 머리', voice: '' }
];
/* 1편은 45초 (30초를 넘는다) · 대사 한 줄 */
const P1 = { no: 1, title: '혼자 먹는 아침', story: '순자가 혼자 아침을 먹다가 전화를 받는다.', feeling: '쓸쓸함에서 놀람으로', sec: 45, uses: ['순자'], shots: [
  { from: 0, to: 6, what: '순자가 식탁에서 혼자 밥을 먹다가 길게 한숨을 쉰다.', says: [] },
  { from: 6, to: 12, what: '휴대폰이 울린다. 순자가 고개를 든다.', says: [] },
  { from: 12, to: 18, what: '순자가 휴대폰을 귀에 댄다.', says: [{ who: '순자', text: '여보세요…' }] },
  { from: 18, to: 24, what: '순자가 창밖을 본다.', says: [] }, { from: 24, to: 30, what: '순자가 일어선다.', says: [] },
  { from: 30, to: 36, what: '순자가 걷는다.', says: [] }, { from: 36, to: 42, what: '순자가 창가에 선다.', says: [] }, { from: 42, to: 45, what: '순자가 웃는다.', says: [] }
] };
const P2 = { no: 2, title: '손녀의 목소리', story: '손녀 목소리를 듣고 순자가 웃는다.', feeling: '놀람에서 기쁨으로', sec: 12, uses: ['순자', '민지'], shots: [
  { from: 0, to: 6, what: '민지가 전화기에 대고 외친다.', says: [{ who: '민지', text: '할머니! 나 3등 했어!' }] },
  { from: 6, to: 12, what: '순자의 눈이 커지고 웃는다.', says: [{ who: '순자', text: '아이고, 우리 강아지!' }, { who: '순자', text: '밥은 먹었고?' }] }
] };
const GOOD = {
  1: { speakers: [{ name: '순자', arc: 'lonely at first, then startled and hopeful' }], lines: [{ n: 1, tag: 'wary and a little hoarse, slow, a short pause after 「여보세요」, pitch rises at the end', ko: '조심스럽고 살짝 쉰 목소리, 느리게' }], pauses: [{ shot: 1, sound: '순자 lets out one long tired sigh' }, { shot: 3, sound: 'ignored — this shot has a line' }] },
  2: { speakers: [{ name: '민지', arc: 'bursting with pride throughout' }, { name: '순자', arc: 'startled, then melting with joy' }],
    lines: [{ n: 1, tag: 'bursting with pride, brisk, stress on 「3등」, a quick giggle after the line', ko: '자랑스러워 터질 듯, 빠르게' },
      { n: 2, tag: 'melting with joy, unhurried, voice lifts on 「강아지」, a warm chuckle before speaking', ko: '기뻐 녹아내리듯' },
      { n: 3, tag: 'fussing fondly, normal pace, stress on 「밥은」, pitch rises at the end', ko: '다정하게 챙기듯' }], pauses: [] }
};

async function fakeServer(page, opts = {}) {
  const st = { calls: [], voiceCost: [], voice: [], shown: [], features: opts.features || ['video', 'board', 'board-ref', 'happy-wan', 'voice'], credits: opts.credits === undefined ? 14.56 : opts.credits, voices: [], fail: opts.fail || null };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request(), url = new URL(req.url()), h = req.headers();
    st.calls.push({ path: url.pathname, token: h['x-helper-token'] || '', rid: h['x-request-id'] || '' });
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: st.features, cli: true, ready: true, notice: '', problems: [], paired: h['x-helper-token'] === TOKEN, auth: 'ok', serverTime: Date.now() });
    if (url.pathname === '/storyboard/list') return ok({ items: [] });
    if (url.pathname === '/list') return ok({ items: [
      { id: VID1, status: 'completed', job_type: 'happy_wan', video_url: `https://cdn.example/${VID1}.mp4` }, { id: VID2, status: 'completed', job_type: 'happy_wan', video_url: `https://cdn.example/${VID2}.mp4` },
      ...st.voices.map(v => ({ id: v.id, status: v.status, job_type: 'voice', video_url: '', voice: { source: v.source } }))] });
    if (url.pathname === '/voice/cost') { st.voiceCost.push(JSON.parse(req.postData() || '{}')); return ok({ credits: st.credits, base: 8.09 }); }
    if (url.pathname === '/voice/generate') {
      const body = JSON.parse(req.postData() || '{}');
      st.voice.push({ body, rid: h['x-request-id'] || '' });
      if (st.hold) await st.hold;                                       // 시험이 풀어 줄 때까지 답하지 않는다 (원본 영상 준비가 길다)
      if (st.fail) { const f = st.fail; st.fail = null; return ok(f.body, f.status); }
      const id = `voice-${st.voice.length}`;
      st.voices.push({ id, source: body.source, status: 'queued' });
      return ok({ id, status: 'queued' });
    }
    if (url.pathname === '/voice/video') { st.shown.push(url.searchParams.get('id')); return route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.from('not a real video') }); }
    return ok({ items: [] });
  });
  return st;
}
async function fakeAI(page, answers = GOOD) {
  const calls = [];
  await page.route(`${PROXY}/deepseek/**`, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (!Array.isArray(body.messages)) return route.abort();
    calls.push(body);
    const no = Number((body.messages[1].content.match(/^\[(\d+)편/) || [])[1]) || 0;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(typeof answers === 'function' ? answers(no) : answers[no]) } }] }) });
  });
  return calls;
}
/* 비밀번호로 로그인한 메이커에서, 두 편이 모두 합격된 7단계 작업을 연다 */
async function openPassed(page, { serverOpts = {}, answers = GOOD, parts = [P1, P2], brief = BRIEF, transform = html => html } = {}) {
  await blockNetwork(page);
  const st = await fakeServer(page, serverOpts);
  st.steps = await catchSteps(page);
  const ai = await fakeAI(page, answers);
  const html = transform(readFileSync(MAKER_FILE, 'utf8'));
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; });
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, mats, parts, ids }) => {
    const t = window.__sbTest;
    t.set({ step: 6, view: 6, brief, mats, parts });
    const w = t.get();
    w.parts.forEach((part, i) => { w.videos[part.no] = { id: ids[i], at: Date.now(), url: `https://cdn.example/${ids[i]}.mp4`, pass: true, sig: '' }; });
    w.parts.forEach(part => { w.videos[part.no].sig = t.videoSig(part); });
    w.step = 7; w.view = 7; w.sound = 'voice';   // 목소리만 담는 길 (효과음까지 · 견본은 full-limits.spec.js)
    t.set(w);
  }, { brief, mats: MATS, parts, ids: [VID1, VID2] });
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('7편별 생성');
  return { st, ai };
}
const card = (page, no) => page.locator(`#sbStage .sb-vcard[data-part="${no}"]`);
const built = (page, no) => page.evaluate(n => { const t = window.__sbTest; return t.dubBuild(t.get().parts.find(part => part.no === n)); }, no);

test('목소리 교체: 인물 목소리 → 연기 지문 → 값 확인 뒤 만들기 → 듣고 확인. 45초 편도 그 길이 그대로, 새 소리는 목소리만', async ({ page }) => {
  const { st, ai } = await openPassed(page);
  await page.locator('#sbGo').click();
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('8목소리 교체');
  /* 인물별 목소리 — 재료의 생김새에서 어림해 둔다 */
  const rows = page.locator('#sbStage .sb-voice');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('select')).toHaveValue('f60');
  await expect(rows.nth(1).locator('select')).toHaveValue('girl');
  await expect(card(page, 1)).toContainText('지문 아직 안 씀');
  await expect(card(page, 1).locator('button', { hasText: '목소리 만들기' })).toHaveCount(0);

  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (2편)' }).click();
  await expect(card(page, 2)).toContainText('아직 안 만듦');
  expect(ai.length).toBe(2);
  /* AI 에게는 대사를 줄 번호로 주고, 규칙은 사용자의 연기 지문 규칙 */
  expect(ai[0].messages[0].content).toContain('감정 → 빠르기 → 전달 방식');
  expect(ai[1].messages[1].content).toContain('줄 1 · 민지: 할머니! 나 3등 했어!');
  await expect(card(page, 2)).toContainText('자랑스러워 터질 듯, 빠르게');

  const one = await built(page, 1);
  expect(one.issues).toEqual([]);
  const text = one.text.split('\n');
  expect(text[0]).toContain('45 seconds');
  expect(text[0]).toContain('Output speech only: no music, no sound effects');
  expect(text[0]).toContain('not a read-aloud');
  expect(one.text).toContain('순자: the on-screen 순자. Elderly female voice');
  expect(one.text).toContain('Emotion through this scene: lonely at first, then startled and hopeful.');
  expect(one.text).toContain('00:00–00:45 [Background] Dry studio voice recording only');
  expect(one.text).toContain('00:00–00:06 [Pause] Nobody speaks; only this is heard: 순자 lets out one long tired sigh.');
  expect(one.text).toContain('00:12–00:18 순자 (wary and a little hoarse, slow, a short pause after 「여보세요」, pitch rises at the end): "여보세요…"');
  expect(one.text).not.toContain('ignored');                           // 대사가 있는 샷의 pauses 는 버린다
  expect(one.text).not.toMatch(/\[(Music|Sound Effect)\]/);
  expect(text[text.length - 1]).toBe('00:44–00:45 [Ending] Everyone stops speaking; complete silence.');
  const two = await built(page, 2);
  expect(two.issues).toEqual([]);
  expect(two.text).toContain('"할머니! 나 삼 등 했어!"');                 // 숫자는 한글로 (대사의 다른 글자는 그대로)
  expect(two.text).toContain('"아이고, 우리 강아지!"');

  /* 목소리를 바꾸면 그 인물이 나오는 모든 편에 같은 글이 들어간다 */
  await rows.nth(0).locator('select').selectOption('f40');
  expect((await built(page, 1)).text).toContain('순자: the on-screen 순자. Middle-aged female voice');
  expect((await built(page, 2)).text).toContain('순자: the on-screen 순자. Middle-aged female voice');

  /* 만들기: 값을 보여 주고 확인받은 뒤에만 */
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.accept(); });
  await card(page, 1).locator('button', { hasText: '1편 목소리 만들기' }).click();
  await expect.poll(() => st.voice.length).toBe(1);
  expect(asked).toContain('14.56 크레딧');
  expect(asked).toContain('45초');
  expect(asked).toContain('목소리만');
  expect(st.voice[0].body).toEqual({ source: VID1, prompt: (await built(page, 1)).text });
  expect(st.voice[0].rid).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(st.voiceCost[0].prompt).toBe(st.voice[0].body.prompt);
  await expect.poll(() => st.steps.filter(s => s.step === 'board.voice.generate').map(s => [s.kind, s.ok, s.data.cost])).toEqual([['make', true, 14.56]]);   // 내부 과정 기록
  await expect(card(page, 1)).toContainText('만드는 중');
  await expect(card(page, 1).locator('button', { hasText: '다시 만들기' })).toBeDisabled();

  st.voices[0].status = 'completed';
  await expect(card(page, 1)).toContainText('완성 — 듣기 전');
  /* 들어 보기 전에는 확인할 수 없다 */
  await expect(card(page, 1).locator('button', { hasText: '들어 봤어요' })).toBeDisabled();
  await card(page, 1).locator('button', { hasText: '목소리 입힌 영상 보기' }).click();
  await expect(card(page, 1).locator('video')).toHaveCount(1);
  expect(st.shown).toEqual(['voice-1']);
  await card(page, 1).locator('button', { hasText: '들어 봤어요' }).click();
  await expect(card(page, 1)).toContainText('확인함');
  await expect(page.locator('#sbStage .sb-done')).toHaveCount(0);        // 2편이 남았다

  page.once('dialog', d => d.accept());
  await card(page, 2).locator('button', { hasText: '2편 목소리 만들기' }).click();
  await expect.poll(() => st.voice.length).toBe(2);
  expect(st.voice[1].body.source).toBe(VID2);
  st.voices[1].status = 'completed';
  await card(page, 2).locator('button', { hasText: '목소리 입힌 영상 보기' }).click();
  await card(page, 2).locator('button', { hasText: '들어 봤어요' }).click();
  await expect(page.locator('#sbStage .sb-done')).toContainText('모든 편의 새 목소리를 확인했어요');
  expect(await page.evaluate(() => window.__sbTest.stepOk(8))).toBe(true);

  /* 목소리를 바꾸면 이미 만든 편은 「내용이 바뀜」 — 그대로 쓰더라도 확인은 다시 */
  await rows.nth(1).locator('select').selectOption('boy');
  await expect(card(page, 2)).toContainText('내용이 바뀜');
  await expect(card(page, 1)).toContainText('확인함');                  // 민지는 1편에 나오지 않는다
  await expect(page.locator('#sbStage .sb-done')).toHaveCount(0);
  await card(page, 2).locator('button', { hasText: '이 목소리 그대로 쓰기' }).click();
  await expect(card(page, 2).locator('button', { hasText: '들어 봤어요' })).toBeVisible();
  expect(await page.evaluate(() => window.__sbTest.stepOk(8))).toBe(false);
});

test('목소리 교체: 값을 모르면 만들지 않고, 확인 창에서 취소해도 만들지 않는다', async ({ page }) => {
  const { st } = await openPassed(page, { serverOpts: { credits: 0 } });
  await page.locator('#sbGo').click();
  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (2편)' }).click();
  let dialogs = 0;
  page.on('dialog', d => { dialogs++; d.dismiss(); });
  await card(page, 1).locator('button', { hasText: '1편 목소리 만들기' }).click();
  await expect(page.locator('#sbState')).toContainText('목소리 값을 확인하지 못해 만들지 않았어요');
  expect(dialogs).toBe(0);
  expect(st.voice.length).toBe(0);
  st.credits = 9;
  await card(page, 1).locator('button', { hasText: '1편 목소리 만들기' }).click();
  await expect.poll(() => dialogs).toBe(1);
  await page.waitForTimeout(300);
  expect(st.voice.length).toBe(0);
  await expect(card(page, 1)).toContainText('아직 안 만듦');
});

test('목소리 교체: 서버 답을 못 받으면 같은 요청 번호로 다시 보낸다', async ({ page }) => {
  const { st } = await openPassed(page, { serverOpts: { fail: { status: 504, body: { error: '접수됐는지 확인하지 못했어요.', code: 'unknown_state_voice' } } } });
  await page.locator('#sbGo').click();
  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (2편)' }).click();
  page.on('dialog', d => d.accept());
  await card(page, 1).locator('button', { hasText: '1편 목소리 만들기' }).click();
  await expect(page.locator('#sbState')).toContainText('접수됐는지 확인하지 못했어요');
  await card(page, 1).locator('button', { hasText: '1편 목소리 만들기' }).click();
  await expect.poll(() => st.voice.length).toBe(2);
  expect(st.voice[1].rid).toBe(st.voice[0].rid);
  await expect(card(page, 1)).toContainText('만드는 중');
});

/* 2026-12-15 자유 기획 결정 D6: 지문 3~5구절·차분 겹침·같은 지문은 기본안 — 알리기만 하고 막지 않는다. 지문이 빠진 줄은 막는다 */
test('목소리 교체: 지문이 기본안과 다르면 알리기만 하고, 지문이 빠진 줄만 만들기를 막는다', async ({ page }) => {
  const bad = no => (no === 1 ? { speakers: [], lines: [{ n: 1, tag: 'calm and composed, slow', ko: '' }], pauses: [] }
    : { speakers: [], lines: [{ n: 2, tag: 'warm, slow, stress on 「강아지」', ko: '' }, { n: 3, tag: 'warm, slow, stress on 「강아지」', ko: '' }], pauses: [] });
  await openPassed(page, { answers: bad });
  await page.locator('#sbGo').click();
  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (2편)' }).click();
  await expect(card(page, 1).locator('.sb-notes')).toContainText('1번째 대사의 지문이 2구절이에요 (기본안은 3~5구절)');
  await expect(card(page, 1).locator('.sb-notes')).toContainText('차분함을 뜻하는 말이 겹쳐요');
  await expect(card(page, 1).locator('.sb-issues')).toHaveCount(0);
  await expect(card(page, 1).locator('button', { hasText: '1편 목소리 만들기' })).toBeEnabled();   // 알림만 — 막지 않는다
  await expect(card(page, 2).locator('.sb-issues')).toContainText('1번째 대사에 연기 지문이 없어요');
  await expect(card(page, 2).locator('.sb-notes')).toContainText('순자의 2번째·3번째 대사가 같은 지문이에요');
  await expect(card(page, 2).locator('button', { hasText: '2편 목소리 만들기' })).toBeDisabled();
  await expect(page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (1편)' })).toBeVisible();   // 막힌 편만 다시 쓴다
});

test('목소리 교체: 대사가 없는 편은 바꿀 것이 없다 · 영상 합격을 취소하면 7단계로 돌아온다', async ({ page }) => {
  const silent = { ...P1, sec: 12, shots: [{ from: 0, to: 6, what: '순자가 밥을 먹는다.', says: [] }, { from: 6, to: 12, what: '순자가 창밖을 본다.', says: [] }] };
  const { ai } = await openPassed(page, { parts: [silent, P2], brief: { ...BRIEF, total: 24 } });
  await page.locator('#sbGo').click();
  await expect(card(page, 1)).toContainText('대사 없음');
  await expect(card(page, 1).locator('button')).toHaveCount(0);
  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (1편)' }).click();
  await expect(card(page, 2)).toContainText('아직 안 만듦');
  expect(ai.length).toBe(1);
  await page.evaluate(() => { const t = window.__sbTest, w = t.get(); w.videos[2].pass = false; t.set(w); });
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('7편별 생성');
});

test('목소리 교체: 서버가 목소리를 모르면 까닭을 알리고 단추를 잠근다', async ({ page }) => {
  await openPassed(page, { serverOpts: { features: ['video', 'board', 'happy-wan'] } });
  await page.locator('#sbGo').click();
  await expect(page.locator('#sbStage')).toContainText('팀 영상 서버가 아직 목소리를 바꿀 수 없어요');
  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (2편)' }).click();   // 지문은 쓸 수 있다 (크레딧 없음)
  await expect(card(page, 1).locator('button', { hasText: '1편 목소리 만들기' })).toBeDisabled();
});

test('격리: 「🎙 목소리 변경」 스크립트가 없어도 콘티 탭은 7단계까지 그대로 되고, 8단계만 쉰다', async ({ page }) => {
  await openPassed(page, { transform: html => html.replace('window.SeedanceVoiceKit = {', 'window.SeedanceVoiceKitOff = {') });
  await expect(card(page, 1)).toContainText('합격');
  await page.locator('#sbGo').click();
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('8목소리 교체');
  await expect(page.locator('#sbStage')).toContainText('목소리 변경 기능을 불러오지 못했어요');
  await expect(page.locator('#sbStage .sb-vcard')).toHaveCount(0);
});

test('목소리 교체: 요청 번호는 보내기 전에 적어 둔다 (답을 기다리다 새로고침해도 같은 번호) · 영상을 다시 만들면 옛 목소리는 그대로 쓸 수 없다', async ({ page }) => {
  const { st } = await openPassed(page);
  await page.locator('#sbGo').click();
  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (2편)' }).click();
  let release;
  st.hold = new Promise(resolve => { release = resolve; });
  page.on('dialog', d => d.accept());
  await card(page, 1).locator('button', { hasText: '1편 목소리 만들기' }).click();
  await expect.poll(() => st.voice.length).toBe(1);
  const kept = await page.evaluate(() => JSON.parse(sessionStorage.getItem('seedanceBoardPending') || '{}'));
  expect(kept.voice1.id).toBe(st.voice[0].rid);                         // 서버가 답하기 전인데 이미 적혀 있다
  release(); st.hold = null;
  await expect(card(page, 1)).toContainText('만드는 중');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('seedanceBoardPending') || '{}').voice1)).toBeUndefined();
  st.voices[0].status = 'completed';
  await expect(card(page, 1)).toContainText('완성 — 듣기 전');
  /* 1편 영상을 다시 만들었다 (번호가 바뀜) → 옛 영상에 입힌 목소리는 다시 만들어야 한다 */
  await page.evaluate(() => {
    const t = window.__sbTest, w = t.get();
    w.videos[1].id = 'a0000f11-0000-4000-8000-0000000000aa';
    w.parts.forEach(part => { w.videos[part.no].sig = t.videoSig(part); });
    t.set(w);
  });
  await expect(card(page, 1)).toContainText('내용이 바뀜');
  await expect(card(page, 1)).toContainText('새 영상에 맞춰 목소리도 다시 만들어 주세요');
  await expect(card(page, 1).locator('button', { hasText: '이 목소리 그대로 쓰기' })).toHaveCount(0);
  await expect(card(page, 1).locator('button', { hasText: '들어 봤어요' })).toHaveCount(0);
  await expect(card(page, 1).locator('button', { hasText: '다시 만들기' })).toBeEnabled();
});

test('목소리 교체: 목록에서 밀려난 목소리는 다시 만들기 전에 바로 들어 볼 수 있다', async ({ page }) => {
  const { st } = await openPassed(page);
  await page.locator('#sbGo').click();
  await page.locator('#sbStage button', { hasText: '연기 지문 쓰기 (2편)' }).click();
  await expect(card(page, 2)).toContainText('아직 안 만듦');
  await page.evaluate(() => {
    const t = window.__sbTest, w = t.get(), part = w.parts[0];
    w.dubs[1].job = { id: 'voice-gone', at: Date.now() - 3600000, sig: t.dubJobSig(part, t.dubBuild(part).text), source: String(w.videos[1].id), done: false, ok: false };
    t.set(w);
  });
  await expect(card(page, 1)).toContainText('목록에서 못 찾음');
  await card(page, 1).locator('button', { hasText: '목소리 입힌 영상 보기' }).click();
  await expect(card(page, 1).locator('video')).toHaveCount(1);
  await expect(card(page, 1)).toContainText('완성 — 듣기 전');
  expect(st.voice.length).toBe(0);
});

test('이야기 단계에서 미리 알린다: 샷에 대사가 너무 많으면(줄 수·글자 수) 막지 않고 알린다 · 목소리 시간줄은 그대로', async ({ page }) => {
  await openPassed(page);
  const issues = await page.evaluate(() => {
    const t = window.__sbTest;
    const say = text => ({ who: '순자', text });
    const part = { no: 3, sec: 9, shots: [
      { from: 0, to: 3, what: 'a', says: [say('하나'), say('둘'), say('셋'), say('넷')] },
      { from: 3, to: 6, what: 'b', says: [say('가나다라마바사아자차카타파하가나다라마바사아자차카타파하')] },
      { from: 6, to: 9, what: 'c', says: [say('하나'), say('둘'), say('셋')] }] };
    if (t.shotIssues(part).length) return ['막았다'];   // 2026-12-15 자유 기획 결정 D5: 대사 분량은 막지 않는다
    return t.shotNotes({ no: 3, sec: 9, shots: [
      { from: 0, to: 3, what: 'a', says: [say('하나'), say('둘'), say('셋'), say('넷')] },
      { from: 3, to: 6, what: 'b', says: [say('가나다라마바사아자차카타파하가나다라마바사아자차카타파하')] },
      { from: 6, to: 9, what: 'c', says: [say('하나'), say('둘'), say('셋')] }] });
  });
  expect(issues).toEqual([
    '3편 샷 1: 3초에 대사가 4줄이에요 — 목소리 교체(8단계)를 하려면 한 줄에 1초 이상이 필요해요',
    '3편 샷 2: 3초에 대사가 28자예요 — 1초에 7자를 넘으면 급하게 들릴 수 있어요']);   // 샷 3: 마지막 1초의 침묵은 대사가 빠듯하면 풀린다 (2026-12-17)
  /* 시간줄: 줄마다 1초 이상, 겹침 없이, 끝 1초는 끝맺음 */
  const text = await page.evaluate(() => {
    const t = window.__sbTest, w = t.get();
    w.parts[1].shots = [{ from: 0, to: 6, what: 'x', says: [{ who: '민지', text: '할머니!' }, { who: '민지', text: '나 일 등 했어, 진짜야!' }] }, { from: 6, to: 12, what: 'y', says: [{ who: '순자', text: '아이고!' }, { who: '순자', text: '밥은 먹었고?' }] }];
    t.set(w);
    const part = t.get().parts[1];
    t.applyDubScript(part, { speakers: [], lines: [1, 2, 3, 4].map(n => ({ n, tag: `feeling ${n}, slow, stress on the word, a breath before speaking` })), pauses: [] });
    return t.dubBuild(part).text;
  });
  const rows = text.split('\n').filter(line => /^00:/.test(line)).slice(1).map(line => line.slice(0, 11));
  expect(rows).toEqual(['00:00–00:01', '00:01–00:06', '00:06–00:08', '00:08–00:11', '00:11–00:12']);
});
