import { test, expect } from '@playwright/test';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockNetwork, passGate, openMaker, MAKER_FILE, SKILL_FILE, chooseShots } from './helpers.js';

/*
 * 🎥 카메라 프리셋 137개 (2026-12-22 사장님 결정 — github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5, MIT)
 *   「💬 글로 시작」 마무리 뒤 따로 한 번 AI 가 편마다 프리셋 하나(또는 none)와 한국어 까닭을 고른다 — 실패해도 마무리는 그대로
 *   사용자는 편마다 「바꾸기」(137개 · 묶음별 · 찾기) · 「빼기」. 만들 때 pill.mp4 를 참고 영상 맨 뒤에 붙이고 그 도구의 말로 한 줄
 *   참고 영상을 받지 않는 도구(Seedance 2.5 · MAGI-2)나 한도를 넘는 편에는 붙이지 않고 까닭을 보인다
 * DeepSeek · 도우미는 가짜 응답으로만 (진짜 AI · 유료 서비스를 부르지 않는다)
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const INDEX = JSON.parse(readFileSync(join(ROOT, 'camera-presets', 'index.json'), 'utf8'));
const SKILL = readFileSync(SKILL_FILE, 'utf8');
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
test.describe.configure({ timeout: 60000 });

const part = (n, seconds, ratio, body) => `=== Part ${n} ===\nSettings: ${seconds}s, ${ratio}\n${body}`;
const BODY1 = 'A rainy bus stop at night in Seoul. Minji (Korean) [tired but warm; slow; soft]: "오늘도 수고했어" The bus arrives.';
const BODY2 = 'Continuing from the bus doors opening, Minji steps inside and sits by the window as the city lights pass.';
const ZH = '首尔夜晚的公交站，敏智疲惫地坐在长椅上。台词语言：韩语，自然的首尔口音，她轻声说：{오늘도 수고했어}<公交车驶来的刹车声>。';
const LINE = n => `Follow the camera movement and framing of @Video${n} only; ignore its subject and set (the grey capsule in @Video${n} is only a stand-in).`;

/* 가짜 DeepSeek — 대화 · 스킬 초안 · 다듬기 · 다른 도구 쓰기 · 카메라 고르기를 system 글로 나눈다 */
async function fake(page, { drafts = [], refines = [], writes = [], camera = [] } = {}) {
  const seen = { camera: [], writes: [], refines: 0 };
  const handler = async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(((body.messages || []).find(m => m.role === 'system') || {}).content || '');
    const send = content => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } }] }) }).catch(() => {});
    const nth = (list, i) => list[Math.min(i, list.length) - 1];
    if (sys.startsWith('너는 영상 프롬프트 메이커의 영상 기획 파트너다')) return send({ reply: '좋아요. 정류장 이야기로 갈게요.', suggestions: ['좋아'] });
    if (sys.startsWith('You choose a camera preset')) {
      seen.camera.push(body);
      const answer = nth(camera, seen.camera.length);
      if (answer && answer.status) return route.fulfill({ status: answer.status, contentType: 'application/json', body: '{"error":{"message":"busy"}}' });
      return send(answer || '{}');
    }
    if (sys.startsWith(SKILL.slice(0, 200)) && sys.includes('Work as this official skill says')) { seen.refines += 1; return send(nth(refines, seen.refines)); }
    if (sys.startsWith(SKILL.slice(0, 200))) return send(nth(drafts, 1));
    if (sys.startsWith('Write one ready-to-use ')) { seen.writes.push(body); return send(nth(writes, seen.writes.length)); }
    return send('{}');
  };
  await page.route('https://api.deepseek.com/**', handler);
  await page.route('**/deepseek/**', handler);
  return seen;
}
async function fakeHelper(page) {
  const sent = { generate: [], costs: [] };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const paired = req.headers()['x-helper-token'] === CODE;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version: 12, cli: true, paired });
    if (path === '/pair-confirm') return ok({ code: CODE });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"x"}' });
    if (path === '/account') return ok({ signedIn: true, plan: 'team', credits: 500, usedToday: 1, dailyLimit: 30, account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true });
    if (path === '/list') return ok({ items: [] });
    if (path === '/cost') { sent.costs.push(Object.fromEntries(new URL(req.url()).searchParams)); return ok({ credits: 10 }); }
    if (path === '/generate') { sent.generate.push(JSON.parse(req.postData() || '{}')); return ok({ id: `job-${sent.generate.length}`, status: 'queued' }); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
/* 웹 주소로 연 메이커 (파일로 열면 카메라 클립을 읽지 못한다) — 페이지 · 스킬 · 카메라 클립은 저장소의 진짜 파일 */
async function openWeb(page, before = null) {
  await chooseShots(page);
  await blockNetwork(page);
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }); });
  await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; });
  if (before) await before();
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(MAKER_FILE, 'utf8') }));
  await page.route('http://localhost:5500/skills/happywan-pe/SKILL.en.md', route => route.fulfill({ status: 200, contentType: 'text/markdown; charset=utf-8', body: SKILL }));
  await page.route('http://localhost:5500/camera-presets/**', route => {
    const file = join(ROOT, decodeURIComponent(new URL(route.request().url()).pathname.slice(1)));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: file.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg', body: readFileSync(file) });
  });
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}
async function pair(page) {
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE.toLowerCase());
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await page.click('#aiTabChat');
}
async function finalize(page, tool = 'happy_wan', text = '퇴근길 버스 정류장에서 민지가 혼잣말을 하는 영상. 대사는 「오늘도 수고했어」') {
  await page.evaluate(id => { setMakerTool(id, { source: 'picker', persist: false }); AITabs.select('chat'); }, tool);
  await page.fill('#aiChatInput', text);
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 });
}
const TWO = { drafts: [`${part(1, 45, '16:9', BODY1)}\n\n${part(2, 25, '16:9', BODY2)}`], refines: [part(1, 45, '16:9', BODY1), part(2, 25, '16:9', BODY2)] };

test('저장소의 137개: index.json = 메이커 안의 목록 · 편마다 pill.mp4 와 poster.jpg · 출처와 MIT 라이선스', async ({ page }) => {
  expect(INDEX.presets).toHaveLength(137);
  expect(new Set(INDEX.presets.map(p => p.id)).size).toBe(137);
  for (const p of INDEX.presets) {
    for (const f of ['pill.mp4', 'poster.jpg']) expect(statSync(join(ROOT, 'camera-presets', p.id, f)).size, `${p.id}/${f}`).toBeGreaterThan(1000);
    for (const k of ['family', 'name', 'ko', 'koDesc', 'says', 'use', 'avoid']) expect(String(p[k] || '').trim(), `${p.id}.${k}`).not.toBe('');
    expect(INDEX.families[p.family], p.id).toBeTruthy();
    expect(p.seconds).toBeGreaterThanOrEqual(4);
    expect(p.seconds).toBeLessThanOrEqual(30);
  }
  expect(INDEX.presets.find(p => p.id === 'STORY03-TheGap').name).toBe('The gap');   // 원본 목록의 이름 오류를 고쳤다
  expect(readFileSync(join(ROOT, 'camera-presets', 'LICENSE'), 'utf8')).toContain('Copyright (c) 2026 Sirio Berati');
  const readme = readFileSync(join(ROOT, 'camera-presets', 'README.md'), 'utf8');
  for (const word of ['sirioberati/ai-filmmaking-camera-control-seedance-2-5', 'MIT', 'Remotion', 'E.T. dataset']) expect(readme).toContain(word);
  const html = readFileSync(MAKER_FILE, 'utf8');
  const embedded = JSON.parse(html.match(/<script type="application\/json" id="camPresetData">([\s\S]*?)<\/script>/)[1].replace(/<\\\//g, '</'));
  expect(embedded).toEqual(INDEX);
});

test('마무리 뒤 AI 가 편마다 고른다 (목록 · 편 글을 한 번에) — 목록에 없는 id 는 받지 않고, 고른 편에는 그림 · 한국어 이름 · 까닭', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...TWO, camera: [{ parts: [{ n: 1, id: 'CAM06-Orbit', why: '정류장에서 혼자인 민지를 감싸 돌아요' }, { n: 2, id: 'CAM99-Nope', why: '없는 것' }] }] }); });
  await finalize(page);
  await expect(page.locator('#camChatBox .cam-row')).toHaveCount(2);
  expect(seen.camera).toHaveLength(1);
  const sys = seen.camera[0].messages[0].content, user = seen.camera[0].messages[1].content;
  expect(sys).toContain('copy only its camera movement and framing');
  expect(sys).toContain('say nothing about seconds or timing');
  expect(user).toContain('Part 1 (45 s)');
  expect(user).toContain('Part 2 (25 s) — allowed: presets of at most 30 s');   // Happy Wan 45초 − 앞 편 이음 15초
  expect(user).toContain(BODY2.slice(0, 40));
  expect(user).toContain('CAM06-Orbit | Camera moves | says: Everything turns around this person');
  const first = page.locator('#camChatBox .cam-row[data-part="1"]');
  await expect(first).toContainText('1편 · ');
  await expect(first).toContainText(INDEX.presets.find(p => p.id === 'CAM06-Orbit').ko);
  await expect(first).toContainText('정류장에서 혼자인 민지를 감싸 돌아요');
  await expect(first.locator('.cam-thumb img')).toHaveAttribute('src', 'camera-presets/CAM06-Orbit/poster.jpg');
  await first.locator('.cam-thumb').click();   // 눌러서 클립 보기
  await expect(first.locator('.cam-thumb video')).toHaveAttribute('src', 'camera-presets/CAM06-Orbit/pill.mp4');
  await expect(page.locator('#camChatBox .cam-row[data-part="2"]')).toContainText('카메라 없음');
  await expect(page.locator('#camChatBox .cam-row[data-part="2"]')).toContainText('목록에 없는 프리셋');
  /* 새로 고쳐도 남는다 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await page.evaluate(() => AITabs.select('chat'));
  await expect(page.locator('#camChatBox .cam-row[data-part="1"]')).toContainText('정류장에서 혼자인 민지를 감싸 돌아요');
});

test('고르기가 실패해도 마무리 글은 그대로 — 까닭을 보이고 손으로 고를 수 있다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)], camera: [{ status: 400 }] }); });
  await finalize(page);
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
  await expect(page.locator('#aiChatLog')).toContainText('🎬 대화로 프롬프트를 썼어요');
  await expect(page.locator('#camChatBox .cam-note.bad')).toContainText('AI가 카메라를 고르지 못했어요');
  await expect(page.locator('#camChatBox .cam-row[data-part="1"] .cam-change')).toHaveText('고르기');
});

test('바꾸기: 137개를 묶음별로 · 한국어 · 영어로 찾고 · 고르면 그 편에 · 빼기면 카메라 없음', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)], camera: [{ parts: [{ n: 1, id: 'ANG05-Medium', why: '기본 균형' }] }] }); });
  await finalize(page);
  const row = page.locator('#camChatBox .cam-row[data-part="1"]');
  await expect(row).toContainText(INDEX.presets.find(p => p.id === 'ANG05-Medium').ko);
  await row.locator('.cam-change').click();
  await expect(page.locator('#camPicker')).toBeVisible();
  await expect(page.locator('#camPickerTitle')).toHaveText('1편 카메라 고르기');
  await expect(page.locator('#camPicker .cam-card')).toHaveCount(137);
  await expect(page.locator('#camPicker .cam-family')).toHaveCount(Object.keys(INDEX.families).length);
  await expect(page.locator('#camPicker .cam-card.on')).toHaveAttribute('data-id', 'ANG05-Medium');
  const orbit = INDEX.presets.find(p => p.id === 'CAM06-Orbit');
  await page.fill('#camPickerSearch', orbit.ko);
  await expect(page.locator('#camPicker .cam-card[data-id="CAM06-Orbit"]')).toBeVisible();
  await page.fill('#camPickerSearch', 'drone');
  await expect(page.locator('#camPicker .cam-card:visible').first()).toBeVisible();
  expect(await page.locator('#camPicker .cam-card:visible').count()).toBeLessThan(137);
  await page.fill('#camPickerSearch', 'orbit');
  await page.locator('#camPicker .cam-card[data-id="CAM06-Orbit"]').click();
  await expect(page.locator('#camPicker')).toBeHidden();
  await expect(row).toContainText(orbit.ko);
  await expect(row).toContainText('직접 고르셨어요');
  await row.locator('.cam-drop').click();
  await expect(row).toContainText('카메라 없음');
  await expect(row).toContainText('직접 빼셨어요');
  /* 모바일 너비에서도 고르기 창이 화면을 채운다 */
  await page.setViewportSize({ width: 375, height: 760 });
  await row.locator('.cam-change').click();
  const box = await page.locator('#camPicker .cam-panel').boundingBox();
  expect(box.width).toBeGreaterThan(360);
  await page.keyboard.press('Escape');
  await expect(page.locator('#camPicker')).toBeHidden();
});

test('번호와 줄: 앞 편 이음이 있으면 @Video2 · 없으면 @Video1 · 사용자 참고 영상 다음 · 도구의 말로 한 줄 (영어 · 중국어) · 한도를 넘으면 까닭', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, TWO); });
  await finalize(page);
  const out = await page.evaluate(([LINE1]) => {
    const cam = window.SeedanceCameraPresets, plan = window.SeedanceVideoPlan();
    const [p1, p2] = plan.parts;
    cam.__test.set(p1, { id: 'CAM06-Orbit', why: '', by: 'user' });
    cam.__test.set(p2, { id: 'STORY03-TheGap', why: '', by: 'user' });   // 30초 클립
    const r = {
      hwNoPrev: cam.plan(p1, { model: 'happy_wan', prevSeconds: 0, canRef: true }),
      hwPrev: cam.plan(p1, { model: 'happy_wan', prevSeconds: 15, canRef: true }),
      museLong: cam.plan(p2, { model: 'muse_video_2_0', prevSeconds: 15, canRef: true }),
      hwLong: cam.plan(p2, { model: 'happy_wan', prevSeconds: 15, canRef: true }),
      seedance: cam.plan(p1, { model: 'seedance_2_5', prevSeconds: 0, canRef: true }),
      oldHelper: cam.plan(p1, { model: 'happy_wan', prevSeconds: 0, canRef: false }),
      zh: cam.lineFor('zh', 2),
      afterPrev: cam.withLine('Extend @Video1 forward: @Video1 is the last 15 seconds of finished part 1. x\nBody.', LINE1),
      top: cam.withLine('Body.', LINE1)
    };
    /* 사용자가 붙인 참고 영상(글에 @Video1)이 있으면 카메라는 그 다음 */
    const rv = window.SeedanceRefVideos, list = rv.list;
    rv.list = () => [{ id: 'u', name: 'walk.mp4', seconds: 6 }];
    r.withUser = cam.plan(p1, { model: 'happy_wan', prevSeconds: 15, canRef: true, prompt: 'Her walk follows @Video2.' });
    rv.list = list;
    return r;
  }, [LINE(1)]);
  expect(out.hwNoPrev).toMatchObject({ attach: true, n: 1, line: LINE(1) });
  expect(out.hwPrev).toMatchObject({ attach: true, n: 2, line: LINE(2) });
  expect(out.withUser).toMatchObject({ attach: true, n: 3, line: LINE(3) });
  expect(out.museLong.attach).toBe(false);
  expect(out.museLong.why).toContain('15초까지');           // Muse 합쳐서 30초 − 앞 편 이음 15초
  expect(out.hwLong).toMatchObject({ attach: true, n: 2 });  // Happy Wan 은 45초까지라 붙는다
  expect(out.seedance.attach).toBe(false);
  expect(out.seedance.why).toContain('Seedance 2.5는 참고 영상을 받지 못해');
  expect(out.oldHelper.why).toContain('참고 영상을 아직 받지 못해요');
  expect(out.zh).toBe('只参考视频2的运镜和构图，不参考视频2中的主体和场景（画面里的灰色胶囊只是替身）。');
  expect(out.afterPrev.split('\n')[1]).toBe(LINE(1));
  expect(out.top.split('\n')[0]).toBe(LINE(1));
});

test('참고 영상을 받지 않는 도구(Seedance 2.5)는 고르지 않고 까닭만 — AI 를 부르지 않는다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { writes: [part(1, 12, '9:16', ZH)] }); });
  await finalize(page, 'seedance_2_5');
  await expect(page.locator('#camChatBox')).toContainText('Seedance 2.5는 참고 영상을 받지 못해 카메라 프리셋을 붙이지 않아요');
  await expect(page.locator('#camChatBox .cam-row')).toHaveCount(0);
  expect(seen.camera).toHaveLength(0);
});

test('만들기: 고른 클립(pill.mp4 그대로)이 참고 영상으로 가고 글 앞에 한 줄 · 값도 영상 수로 · 빼면 줄도 영상도 없다', async ({ page }) => {
  let sent;
  await openWeb(page, async () => { await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)], camera: [{ parts: [{ n: 1, id: 'CAM06-Orbit', why: '감싸 돌아요' }] }] }); sent = await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await expect(page.locator('#camChatBox .cam-row[data-part="1"]')).toContainText('감싸 돌아요');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfPartsList .cam-row')).toContainText(`🎥 보낼 때 @Video1로 붙이고 글 앞에 한 줄: ${LINE(1)}`);
  await expect.poll(() => sent.costs.some(q => q.model === 'happy_wan' && q.videos === '1')).toBe(true);
  /* 만들기 창에서 Seedance 2.5 를 고르면 붙이지 않는다고 보인다 */
  await page.check('input[name="hfModel"][value="seedance_2_5"]', { force: true });
  await expect(page.locator('#hfPartsList .cam-row .cam-note.bad')).toContainText('Seedance 2.5는 참고 영상을 받지 못해');
  await page.check('input[name="hfModel"][value="happy_wan"]', { force: true });
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  const body = sent.generate[0];
  expect(body.model).toBe('happy_wan');
  expect(body.prompt.split('\n')[0]).toBe(LINE(1));
  expect(body.prompt).toContain(BODY1);
  expect(body.refVideos).toHaveLength(1);
  expect(Buffer.from(body.refVideos[0].split(',')[1], 'base64').equals(readFileSync(join(ROOT, 'camera-presets', 'CAM06-Orbit', 'pill.mp4')))).toBe(true);
  /* 빼고 다시 만들면 줄도 영상도 없다 */
  await page.waitForFunction(() => document.getElementById('hfConfirm').hidden);
  await page.evaluate(() => AITabs.select('chat'));
  await page.locator('#camChatBox .cam-row[data-part="1"] .cam-drop').click();
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .cam-row')).toHaveCount(0);
  await page.locator('#hfPartsList input[type=checkbox]').check();
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(2);
  expect(sent.generate[1].prompt).not.toContain('camera movement and framing of @Video');
  expect(sent.generate[1].refVideos).toBeUndefined();
});

test('파일로 연 페이지: 고른 카메라는 보이지만 붙이지 않는다고 까닭을 · 시험 고리가 있으면 이음 줄 다음에 한 줄', async ({ page }) => {
  await openMaker(page);
  await fake(page, { drafts: [part(1, 12, '9:16', BODY1)], refines: [part(1, 12, '9:16', BODY1)], camera: [{ parts: [{ n: 1, id: 'CAM03-PushIn', why: '깨닫는 순간' }] }] });
  await finalize(page);
  await expect(page.locator('#camChatBox .cam-row[data-part="1"]')).toContainText('깨닫는 순간');
  const out = await page.evaluate(async () => {
    const cam = window.SeedanceCameraPresets, p = window.SeedanceVideoPlan().parts[0];
    const before = cam.plan(p, { model: 'happy_wan', prevSeconds: 0, canRef: true });
    window.SeedanceTestCameraClip = async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' });
    const prompt = 'Extend @Video1 forward: @Video1 is the last 15 seconds of finished part 1. x\nBody.';
    const got = await cam.attach(p, { model: 'happy_wan', prevSeconds: 15, canRef: true, prompt, blobs: true });
    return { before, text: got.text, n: got.n, blob: got.video instanceof Blob };
  });
  expect(out.before.attach).toBe(false);
  expect(out.before.why).toContain('파일로 연 페이지라');
  expect(out.n).toBe(2);
  expect(out.blob).toBe(true);
  expect(out.text.split('\n')).toEqual(['Extend @Video1 forward: @Video1 is the last 15 seconds of finished part 1. x', LINE(2), 'Body.']);
});
