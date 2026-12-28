import { test, expect } from '@playwright/test';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockNetwork, passGate, openMaker, MAKER_FILE, SKILL_FILE, chooseShots, peek } from './helpers.js';

/*
 * 🎥 카메라 프리셋 137개 (2026-12-22 사장님 결정 — github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5, MIT)
 *   「💬 글로 시작」의 마무리를 누르면 글을 쓰기 전에 AI 가 장면마다 후보를 추천하고, 사람이 고른 뒤에 그 구도를 알고 글을 쓴다
 *   글의 [[CAMERA n]] 자리는 보이기 · 복사 · 보내기 때 진짜 영상 번호의 한 줄이 된다. pill.mp4 는 참고 영상 맨 뒤에 (앞 편 이음 → 사용자 영상 → 구도)
 *   한도를 넘으면 덜 중요한 장면의 구도부터 저절로 빼고 알린다 (2026-12-24 — 만들기를 막지 않는다). 받지 못하는 예전 서버 · 도우미면 까닭을 보이고 막는다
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
const LINE = n => `Follow the camera movement and framing of @Video${n} only; ignore its subject and set. The plain 3D shapes in @Video${n} are only stand-ins.`;
/* 글 속 장면 줄 — 도구마다 그 공식 문서의 꼴 (2026-12-25). 볼 구간(span)은 클립마다 다르다 */
const spanOf = id => INDEX.presets.find(p => p.id === id).span || null;
const cast = n => `The plain 3D shapes in @Video${n} are only stand-ins.`, castZh = n => `视频${n}中的简单3D模型只是替身。`;
const SCENE = (n, id = 'CAM06-Orbit') => `For this scene, use only the camera movement and framing ${spanOf(id) ? `shown at ${spanOf(id).join('–')} seconds in` : 'of'} @Video${n}; ignore its subject and set. ${cast(n)}`;
const SCENE_MUSE = n => `This scene recreates only the framing and camera move of @Video${n}; ignore its subject and set. ${cast(n)}`;
const SCENE_ZH = (n, id = 'CAM06-Orbit') => `这一场以白模参考视频${n}${spanOf(id) ? `中第${spanOf(id).join('至')}秒` : ''}的运镜和构图作为参考，不参考视频${n}中的主体和场景；${castZh(n)}`;
const SCENE_MAGI = n => `这一场只参考视频${n}的运镜和构图，不参考视频${n}中的主体、场景、光线和声音；${castZh(n)}`;
const MAGI = '【整体内容】12秒，9:16，写实。首尔夜晚的公交站，敏智坐在长椅上。\n【画面过程】\n0.0—12.0秒\n敏智用韩语轻声说：“오늘도 수고했어”。公交车从左侧驶来停下，她站起来。\n【声音】\n公交车刹车声由远到近。';   // MAGI-2: 시간 구간 · 따옴표 대사 (2026-12-22)

/* 가짜 DeepSeek — 대화 · 스킬 초안 · 다듬기 · 다른 도구 쓰기 · 카메라 고르기를 system 글로 나눈다 */
async function fake(page, { drafts = [], refines = [], writes = [], camera = [], checks = [] } = {}) {
  const seen = { chat: [], camera: [], writes: [], drafts: [], refineBodies: [], refines: 0, checks: [] };
  const handler = async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(((body.messages || []).find(m => m.role === 'system') || {}).content || '');
    const send = content => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } }] }) }).catch(() => {});
    const nth = (list, i) => list[Math.min(i, list.length) - 1];
    if (sys.startsWith('너는 영상 프롬프트 메이커의 영상 기획 파트너다')) { seen.chat.push(body); return send({ reply: '좋아요. 정류장 이야기로 갈게요.', suggestions: ['좋아'] }); }
    if (sys.startsWith('You help plan a short film')) {
      seen.camera.push(body);
      const answer = nth(camera, seen.camera.length);
      if (answer && answer.hang) return;
      if (answer && answer.status) return route.fulfill({ status: answer.status, contentType: 'application/json', body: '{"error":{"message":"busy"}}' });
      return send(answer || '{}');
    }
    if (sys.includes('=== CHECK PASS ===')) { seen.checks.push(body); return send(checks.length ? nth(checks, seen.checks.length) : String(body.messages[1].content).split('DRAFT PROMPT TO CHECK:\n')[1]); }   // 마지막 확인 — 따로 주지 않으면 고칠 것 없음
    if (sys.startsWith(SKILL.slice(0, 200)) && sys.includes('Work as this official skill says')) { seen.refines += 1; seen.refineBodies.push(body); return send(nth(refines, seen.refines)); }
    if (sys.startsWith(SKILL.slice(0, 200))) { seen.drafts.push(body); return send(nth(drafts, 1)); }
    if (sys.startsWith('Write one ready-to-use ')) { seen.writes.push(body); return send(nth(writes, seen.writes.length)); }
    return send('{}');
  };
  await page.route('https://api.deepseek.com/**', handler);
  await page.route('**/deepseek/**', handler);
  return seen;
}
async function fakeHelper(page, version = 13) {
  const sent = { generate: [], costs: [] };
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
    if (path === '/cost') { sent.costs.push(Object.fromEntries(new URL(req.url()).searchParams)); return ok({ credits: 10 }); }
    if (path === '/generate') { sent.generate.push(JSON.parse(req.postData() || '{}')); return ok({ id: `job-${sent.generate.length}`, status: 'queued' }); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
/* 웹 주소로 연 메이커 (파일로 열면 카메라 클립을 읽지 못한다) — 페이지 · 스킬 · 카메라 클립은 저장소의 진짜 파일 */
async function openWeb(page, before = null, change = html => html) {
  await chooseShots(page);
  await blockNetwork(page);
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }); });
  await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; });
  if (before) await before();
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: change(readFileSync(MAKER_FILE, 'utf8')) }));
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

test('저장소의 137개: index.json = 메이커 안의 목록 · 편마다 pill.mp4 와 poster.jpg · 출처와 MIT 라이선스', async ({ page }) => {
  expect(INDEX.presets).toHaveLength(137);
  expect(new Set(INDEX.presets.map(p => p.id)).size).toBe(137);
  for (const p of INDEX.presets) {
    /* 볼 구간(span · tools/camera-spans.py 가 잰 값): 클립 안의 정수 초, 2초 이상, 여러 컷(SC · STORY · SHOW)에는 없다 */
    if (p.span) { expect(p.span.every(Number.isInteger), p.id).toBe(true); expect(p.span[0], p.id).toBeGreaterThanOrEqual(0); expect(p.span[1] - p.span[0], p.id).toBeGreaterThanOrEqual(2); expect(p.span[1], p.id).toBeLessThanOrEqual(p.seconds); expect(p.id, p.id).not.toMatch(/^(SC|STORY|SHOW)\d/); }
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

/* 추천 답 */
const cam = (id, why) => ({ id, why });
const ASK = (...scenes) => ({ scenes: scenes.map(([scene, ...cameras]) => ({ scene, cameras })) });
const ORBIT = ASK(['정류장에 혼자 앉은 민지', cam('CAM06-Orbit', '혼자인 느낌이 커져요'), cam('CAM03-PushIn', '표정에 다가가요')]);
const T1 = '[[CAMERA 1]]', T2 = '[[CAMERA 2]]';
const TAGGED = `${T1} ${BODY1}`;
const one = (body, seconds = 12) => ({ drafts: [part(1, seconds, '9:16', body)], refines: [part(1, seconds, '9:16', body)] });
const box = page => page.locator('#camChatBox');
const idle = async page => { await page.waitForTimeout(150); await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 }); };
const press = async (page, cls) => { await box(page).locator(cls).click(); await idle(page); };
const PILL = id => readFileSync(join(ROOT, 'camera-presets', id, 'pill.mp4'));
const bytes = src => Buffer.from(src.split(',')[1], 'base64');
const secs = id => INDEX.presets.find(p => p.id === id).seconds;
const ko = id => INDEX.presets.find(p => p.id === id).ko;
const addVideo = (page, seconds) => page.evaluate(sec => {
  const buf = new Uint8Array(400), v = new DataView(buf.buffer), put = (at, s) => { for (let i = 0; i < s.length; i++) buf[at + i] = s.charCodeAt(i); };
  v.setUint32(0, 24); put(4, 'ftypmp42'); put(16, 'mp42'); v.setUint32(24, 116); put(28, 'moov'); v.setUint32(32, 108); put(36, 'mvhd'); v.setUint32(52, 1000); v.setUint32(56, Math.round(sec * 1000));
  return window.SeedanceRefVideos.add([new File([buf], 'walk.mp4', { type: 'video/mp4' })]);
}, seconds);

test('마무리를 누르면 글보다 먼저 추천한다 — 대화 전체와 목록을 보내고, 고르기 전에는 아무것도 쓰지 않는다 · 목록 밖 id 는 받지 않는다 · 첫 후보가 골라져 있다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [{ scenes: [
    { scene: '정류장에 혼자 앉은 민지', cameras: [cam('CAM99-Nope', '없는 것'), cam('CAM06-Orbit', '혼자인 느낌이 커져요'), cam('CAM03-PushIn', '표정에 다가가요'), cam('STORY03-TheGap', '빼 둔 것')] },
    { scene: '버스가 온다', cameras: [], none: '평범한 구도가 나아요' }] }] }); });
  await page.evaluate(() => { window.__logged = []; window.SeedanceConvoLog = { event: (type, detail, ctx) => window.__logged.push({ type, detail, ctx }) }; });
  await finalize(page);
  expect(seen.camera).toHaveLength(1);
  expect(seen.drafts).toHaveLength(0);
  const [sys, user] = seen.camera[0].messages.map(m => m.content);
  expect(sys).toContain('say nothing about seconds or timing');
  expect(sys).toContain('recommend a camera preset for every main scene');       // 2026-12-23 사장님 결정: 한두 순간이 아니라 주요 장면마다
  expect(sys).toContain('that wish wins over everything above');                 // 원테이크 · 구도 없이를 원하면 그 말이 먼저
  expect(user).toContain('In generation 1 there is room for 10 clips, 45 seconds in all');
  expect(seen.camera[0].response_format).toEqual({ type: 'json_object' });
  expect(user).toContain('퇴근길 버스 정류장에서 민지가 혼잣말을 하는 영상');       // 대화 전체
  expect(user).toContain('좋아요. 정류장 이야기로 갈게요.');
  expect(user).toContain('CAM06-Orbit | Camera moves | says: Everything turns around this person');
  expect(user).toMatch(/^CAM06-Orbit \|.*\| clip: [\d.]+s$/m);
  expect(user).not.toContain('STORY03-TheGap');
  expect(user.split('PRESETS (id')[1].split('\n').slice(1).filter(line => / \| says: /.test(line))).toHaveLength(136);
  const first = box(page).locator('.cam-scene[data-scene="1"]');
  await expect(first.locator('legend')).toHaveText('1. 정류장에 혼자 앉은 민지');
  await expect(first.locator('.cam-cand')).toHaveCount(3);                    // 후보 둘 + 없음
  await expect(first.locator('.cam-cand[data-id="CAM06-Orbit"]')).toContainText(ko('CAM06-Orbit'));
  await expect(first.locator('.cam-cand[data-id="CAM06-Orbit"]')).toContainText('혼자인 느낌이 커져요');
  await expect(first.locator('.cam-cand[data-id="CAM06-Orbit"] input')).toBeChecked();
  await expect(first.locator('video')).toHaveCount(0);                        // 올리거나 누를 때만 돈다
  await first.locator('.cam-cand[data-id="CAM06-Orbit"] .cam-art').hover();
  await expect(first.locator('.cam-cand[data-id="CAM06-Orbit"] video')).toHaveAttribute('src', 'camera-presets/CAM06-Orbit/pill.mp4');
  const second = box(page).locator('.cam-scene[data-scene="2"]');
  await expect(second).toContainText('평범한 구도가 나아요');
  await expect(second.locator('.cam-cand[data-id="none"] input')).toBeChecked();
  await expect(page.locator('#aiChatLog')).not.toContainText('🎬 대화로 프롬프트를 썼어요');
  await expect(page.locator('#aiStatus')).toContainText('「🎬 마무리」를 한 번 더 누르세요');
  /* 고른 것을 보면서 마무리를 또 누르면 그 구도로 바로 쓴다 — 추천을 다시 부르지 않는다 (2026-12-28) */
  await page.click('#aiChatFinalizeBtn');
  await idle(page);
  expect(seen.camera).toHaveLength(1);
  expect(seen.drafts).toHaveLength(1);
  const rules = seen.drafts[0].messages[0].content;
  expect(rules).toContain('- CHOSEN CAMERAS:');
  expect(rules).toContain(`[[CAMERA 1: …]] — scene: 정류장에 혼자 앉은 민지 | what this camera says: Everything turns around this person`);
  expect(rules).not.toContain(T2);                                             // 「없음」인 장면은 넘기지 않는다
  expect(seen.refineBodies[0].messages[1].content).toContain(`CAMERA TAGS IN THIS PART: ${T1} — keep each exactly once`);
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE(1)} ${BODY1}`);
  await expect(page.locator('#aiChatLog')).toContainText('고르신 카메라 구도 1개에 맞춰 썼어요');
  await expect(box(page).locator('.cam-row')).toContainText(ko('CAM06-Orbit'));
  await expect(box(page).locator('.cam-moved')).toHaveCount(0);
  const logged = await page.evaluate(() => window.__logged.filter(item => item.type === 'camera_pick'));
  expect(logged).toHaveLength(2);                                              // 추천 답 · 사용자가 고른 것
  expect(logged[0]).toMatchObject({ ctx: { tab: 'chat' }, detail: { tool: 'happy_wan' } });
  expect(logged[1].detail.chosen).toEqual([{ scene: '정류장에 혼자 앉은 민지', id: 'CAM06-Orbit' }]);
});

for (const [tool, model, body, line] of [
  ['happy_wan', 'happy_wan', BODY1, n => SCENE(n, 'CAM03-PushIn')], ['muse_video_2_0', 'muse_video_2_0', BODY1, SCENE_MUSE],
  ['seedance_2_5', 'seedance_2_5', ZH, n => SCENE_ZH(n, 'CAM03-PushIn')], ['magi_2', 'magi_2', MAGI, SCENE_MAGI]]) {
  test(`${tool}: 추천 → 다른 후보 고르기 → 글 → 만들기 — 고른 클립 그대로 · 번호가 맞고 · 복사한 글 = 보낸 글`, async ({ page }) => {
    let seen, sent;
    const text = `${T1} ${body}`;
    await openWeb(page, async () => { seen = await fake(page, { ...one(text), writes: [part(1, 12, '9:16', text)], camera: [ORBIT] }); sent = await fakeHelper(page); });
    await pair(page);
    await finalize(page, tool);
    await box(page).locator('.cam-cand[data-id="CAM03-PushIn"] input').check();
    await press(page, '.cam-write');
    if (tool !== 'happy_wan') expect(seen.writes[0].messages[0].content).toContain('- CHOSEN CAMERAS:');
    const shown = await page.evaluate(() => lastPromptCn);
    expect(shown).toBe(`${line(1)} ${body}`);
    await page.click('#hfMakeBtn');
    await expect(page.locator(`input[name="hfModel"][value="${model}"]`)).toBeChecked();
    await expect(page.locator('#hfPartsList .cam-row')).toContainText('1로 붙여요');
    await expect.poll(() => sent.costs.some(q => q.model === model && q.videos === '1')).toBe(true);
    await expect(page.locator('#hfGo')).toBeEnabled();
    await page.click('#hfGo');
    await expect.poll(() => sent.generate.length).toBe(1);
    expect(sent.generate[0].model).toBe(model);
    expect(sent.generate[0].prompt).toBe(shown);
    expect(sent.generate[0].refVideos).toHaveLength(1);
    expect(bytes(sent.generate[0].refVideos[0]).equals(PILL('CAM03-PushIn'))).toBe(true);
  });
}

test('MAGI-2 대화 글: 다른 중국어 도구를 고르면 같은 글이라고 하지 않고, 15,000자를 넘으면 만들지 못한다', async ({ page }) => {
  const long = `${MAGI}\n【全局画面】\n${'雨'.repeat(15000)}`;
  await openWeb(page, async () => { await fake(page, { writes: [part(1, 12, '9:16', long)], camera: [{ scenes: [], none: '없음' }] }); await fakeHelper(page); });
  await pair(page);
  await finalize(page, 'magi_2');
  await press(page, '.cam-none');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText('MAGI-2');
  await expect(page.locator('#hfWarn')).toContainText('15,000자까지라 만들 수 없어요');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.locator('input[name="hfModel"][value="seedance_2_5"]').check({ force: true });
  await expect(page.locator('#hfRetool')).toContainText('MAGI-2 쓰는 법으로 쓴 중국어 글을 그대로 보내요');
  await expect(page.locator('#hfRetool')).not.toContainText('같은 형식이에요');
});

test('구도 없음: 영상 전체가 없음이면 「구도 없이 쓰기」만 — 글 쓰는 AI 에게 구도 이야기를 하지 않고 영상도 붙이지 않는다', async ({ page }) => {
  let seen, sent;
  await openWeb(page, async () => { seen = await fake(page, { ...one(BODY1), camera: [{ scenes: [], none: '말없이 바라보는 이야기라서요' }] }); sent = await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await expect(box(page)).toContainText('구도 참고가 없어도 좋대요 — 말없이 바라보는 이야기라서요');
  await expect(box(page).locator('.cam-write')).toHaveCount(0);
  await press(page, '.cam-none');
  expect(seen.drafts[0].messages[0].content).not.toContain('CHOSEN CAMERAS');
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
  await expect(box(page)).toBeHidden();
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  expect(sent.generate[0].prompt).toBe(BODY1);
  expect(sent.generate[0].refVideos).toBeUndefined();
});

test('추천이 실패하면 까닭을 보이고 「다시 추천」 · 「구도 없이 쓰기」 — 저절로 쓰지 않는다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(BODY1), camera: [{ status: 400 }, { parts: [] }, ORBIT] }); });
  await finalize(page);
  await expect(box(page).locator('.cam-note.bad')).toContainText('카메라 구도를 추천받지 못했어요 — ');
  expect(seen.drafts).toHaveLength(0);
  await press(page, '.cam-again');
  await expect(box(page).locator('.cam-note.bad')).toContainText('답에 장면 목록이 없어요');
  await press(page, '.cam-again');
  await expect(box(page).locator('.cam-scene')).toHaveCount(1);
  expect(seen.camera).toHaveLength(3);
  await press(page, '.cam-none');
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
});

test('고르는 중에 새로 고쳐도 추천과 고른 것이 남는다 · 추천을 받다 닫혔으면 「다시 추천」', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await box(page).locator('.cam-cand[data-id="CAM03-PushIn"] input').check();
  const reopen = async () => { await page.reload(); await page.waitForFunction(() => typeof AITabs !== 'undefined'); await passGate(page); await page.evaluate(() => AITabs.select('chat')); };
  await reopen();
  await expect(box(page).locator('.cam-cand[data-id="CAM03-PushIn"] input')).toBeChecked();
  await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('seedanceCameraPending')); p.state = 'asking'; localStorage.setItem('seedanceCameraPending', JSON.stringify(p)); });
  await reopen();
  await expect(box(page).locator('.cam-note.bad')).toContainText('추천을 받다 멈췄어요');
  await press(page, '.cam-again');
  await expect(box(page).locator('.cam-cand[data-id="CAM06-Orbit"] input')).toBeChecked();
  await press(page, '.cam-write');
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE(1)} ${BODY1}`);
  expect(await page.evaluate(() => localStorage.getItem('seedanceCameraPending'))).toBeNull();
});

test('고르지 않고 대화를 이어 가도 고른 구도는 그대로 — 마무리를 누르면 그 구도로 쓰고, 「다시 추천」은 눌러야만 (2026-12-28 팀 기록)', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await expect(box(page).locator('.cam-again')).toHaveCount(0);
  const say = async text => { await page.fill('#aiChatInput', text); await page.click('#aiChatSendBtn'); await idle(page); };
  await say('마지막은 조금 더 조용하게 해 줘');
  await expect(box(page).locator('.cam-cand[data-id="CAM06-Orbit"] input')).toBeChecked();
  await expect(box(page).locator('.cam-talked')).toContainText('고른 구도는 그대로 뒀어요');
  await expect(page.locator('#aiStatus')).toContainText('고른 카메라 구도는 그대로 있어요');
  expect(seen.chat[1].messages.at(-1).content).toContain('프롬프트를 아직 쓰지 않았다 (카메라 구도를 골라 두고 기다리는 중)');
  await press(page, '.cam-again');                                              // 장면이 바뀌었을 때만 사람이 누른다
  expect(seen.camera).toHaveLength(2);
  expect(seen.camera[1].messages[1].content).toContain('마지막은 조금 더 조용하게 해 줘');
  await expect(box(page).locator('.cam-talked')).toHaveCount(0);
  await say('비가 오면 좋겠어');
  expect(seen.drafts).toHaveLength(0);
  await page.click('#aiChatFinalizeBtn');
  await idle(page);
  expect(seen.camera).toHaveLength(2);
  expect(seen.drafts).toHaveLength(1);
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE(1)} ${BODY1}`);
});

test('고르는 중에 「그대로 하고 싶어」 · 「마무리 눌렀어」라고 쓰면 그 구도로 쓴다 — 다른 말이 섞이면 대화로 보낸다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  for (const [i, text] of ['그래 그대로 하고 싶어', '마무리 눌렀어'].entries()) {
    await finalize(page);
    await page.fill('#aiChatInput', text);
    await page.click('#aiChatSendBtn');
    await idle(page);
    expect(seen.drafts).toHaveLength(i + 1);
    await page.click('#aiChatResetBtn');
  }
  await finalize(page);
  const talks = seen.chat.length;
  await page.fill('#aiChatInput', '그대로 하고 비만 빼 줘');
  await page.click('#aiChatSendBtn');
  await idle(page);
  expect(seen.chat).toHaveLength(talks + 1);
  expect(seen.drafts).toHaveLength(2);
});

test('쓰다가 실패하면 대화에 남기고 고른 구도도 그대로 — 마무리를 다시 누르면 추천 없이 이어서 쓴다', async ({ page }) => {
  let seen, broken = true;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  const cut = route => (broken ? route.fulfill({ status: 200, contentType: 'application/json', body: '   ' }) : route.fallback());   // 빈칸만 오고 끊겼다
  for (const url of ['https://api.deepseek.com/**', '**/deepseek/**']) await page.route(url, cut);
  await page.click('#aiChatFinalizeBtn');
  await idle(page);
  await expect(page.locator('#aiChatLog')).toContainText('⚠ 프롬프트를 다 쓰지 못했어요 — 답이 오래 걸려 중간에 연결이 끊겼어요');
  await expect(box(page).locator('.cam-write')).toBeVisible();
  broken = false;
  await page.click('#aiChatFinalizeBtn');
  await idle(page);
  expect(seen.camera).toHaveLength(1);
  await expect(page.locator('#aiChatLog')).not.toContainText('다 쓰지 못했어요');
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE(1)} ${BODY1}`);
});

test('고르다가 도구를 바꾸면 추천을 접고 알린다 · 새 대화 · 로그아웃은 말끔히', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await expect(box(page).locator('.cam-scene')).toHaveCount(1);
  await page.evaluate(() => setMakerTool('magi_2', { source: 'picker', persist: false }));
  await expect(box(page)).toBeHidden();
  await expect(page.locator('#aiChatLog')).toContainText('영상 도구가 바뀌어 카메라 구도 추천은 접었어요');
  for (const act of ['#aiChatResetBtn', 'logout']) {
    await finalize(page);
    await expect(box(page).locator('.cam-scene')).toHaveCount(1);
    if (act === 'logout') await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout'))); else await page.click(act);
    await expect(box(page)).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('seedanceCameraPending'))).toBeNull();
    await expect(page.locator('#aiChatLog')).not.toContainText('접었어요');
  }
  expect(seen.drafts).toHaveLength(0);
});

test('추천을 받는 사이 도구를 바꾸면 요청을 끊고 흔적을 남기지 않는다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [{ hang: true }] }); });
  await page.evaluate(() => AITabs.select('chat'));
  await page.fill('#aiChatInput', '정류장 이야기');
  await page.click('#aiChatSendBtn');
  await idle(page);
  await page.click('#aiChatFinalizeBtn');
  await expect(box(page)).toContainText('이야기에 맞는 카메라 구도를 찾고 있어요');
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker', persist: false }));
  await idle(page);
  await expect(box(page)).toBeHidden();
  await expect(page.locator('#aiChatLog')).toContainText('마무리를 멈췄어요');
});

test('한 편에 구도 둘 · 사용자 영상까지: 번호는 사용자 영상 → 글에 나온 차례의 구도 · 만들기 요청도 그 차례', async ({ page }) => {
  let sent;
  const text = `She walks like @Video1. ${T2} Minji sits on the bench.\n${T1}\n${BODY1}`;
  await openWeb(page, async () => { await fake(page, { ...one(text), camera: [ASK(['버스가 온다', cam('CAM06-Orbit', '가')], ['벤치에 앉는다', cam('CAM03-PushIn', '나')])] }); sent = await fakeHelper(page); });
  await pair(page);
  expect(await addVideo(page, 6)).toEqual([]);
  await finalize(page);
  await press(page, '.cam-write');
  const shown = await page.evaluate(() => lastPromptCn);
  expect(shown).toBe(`She walks like @Video1. ${SCENE(2, 'CAM03-PushIn')} Minji sits on the bench.\n${SCENE(3)}\n${BODY1}`);
  await page.click('#hfMakeBtn');
  await expect.poll(() => sent.costs.some(q => q.model === 'happy_wan' && q.videos === '3')).toBe(true);
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  expect(sent.generate[0].prompt).toBe(shown);
  expect(sent.generate[0].refVideos).toHaveLength(3);
  expect(bytes(sent.generate[0].refVideos[0])).toHaveLength(400);              // 사용자 영상
  expect(bytes(sent.generate[0].refVideos[1]).equals(PILL('CAM03-PushIn'))).toBe(true);
  expect(bytes(sent.generate[0].refVideos[2]).equals(PILL('CAM06-Orbit'))).toBe(true);
});

test('두 편을 이어 만들기: 뒤 편은 앞 편 이음(1번) → 사용자 영상 → 구도 — 중국어 글도 같다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { drafts: [`${part(1, 45, '16:9', TAGGED)}\n\n${part(2, 25, '16:9', `${BODY2} ${T2} She waves like @Video1.`)}`], refines: [part(1, 45, '16:9', TAGGED), part(2, 25, '16:9', `${BODY2} ${T2} She waves like @Video1.`)],
    camera: [ASK(['정류장', cam('CAM06-Orbit', '가')], ['버스 안', cam('CAM03-PushIn', '나')])] }); });
  expect(await addVideo(page, 6)).toEqual([]);
  await finalize(page);
  await press(page, '.cam-write');
  await expect(box(page).locator('.cam-row[data-part="1"]')).toContainText(ko('CAM06-Orbit'));
  await expect(box(page).locator('.cam-row[data-part="2"]')).toContainText(ko('CAM03-PushIn'));
  const out = await page.evaluate(async () => {
    const C = window.SeedanceCameraPresets, p = window.SeedanceVideoPlan().parts[1], rv = window.SeedanceRefVideos;
    const joined = `Extend @Video1 forward: @Video1 is the last 15 seconds of finished part 1. Go on.\n${p.prompt}`;
    const user = await rv.payload(joined, { prevSeconds: 15, model: 'happy_wan', skill: true });
    const got = await C.attach(p, { model: 'happy_wan', prevSeconds: 15, canRef: true, prompt: user.text });
    const zh = { ...p, lang: 'zh', prompt: '[[CAMERA 2]]她挥手，动作参考视频1。' };
    const zhUser = await rv.payload(`【参考素材】视频1是第1段成片的最后15秒。\n${zh.prompt}`, { prevSeconds: 15, model: 'seedance_2_5', skill: true });
    const zhGot = await C.attach(zh, { model: 'seedance_2_5', prevSeconds: 15, canRef: true, prompt: zhUser.text });
    return { text: got.text, videos: got.videos.length, user: user.videos.length, zh: zhGot.text };
  });
  expect(out).toMatchObject({ videos: 1, user: 1 });
  expect(out.text).toBe(`Extend @Video1 forward: @Video1 is the last 15 seconds of finished part 1. Go on.\n${BODY2} ${SCENE(3, 'CAM03-PushIn')} She waves like @Video2.`);
  expect(out.zh).toBe(`【参考素材】视频1是第1段成片的最后15秒。\n${SCENE_ZH(3, 'CAM03-PushIn')}她挥手，动作参考视频2。`);
});

test('한도를 넘으면 저절로 빼고 알린다 — 만들기를 막지 않고, 붙인 것만 글과 요청에 간다 · 바꾸기에는 남은 자리만', async ({ page }) => {
  let sent;
  const long = INDEX.presets.filter(p => p.seconds === 10).slice(0, 2).map(p => p.id);   // 사용자 영상 15초 + 10초는 되고, 10초 하나 더면 35초
  expect(long).toHaveLength(2);
  await openWeb(page, async () => { await fake(page, { writes: [part(1, 12, '9:16', `${T1} ${BODY1} ${T2} The bus leaves.`)], camera: [ASK(['정류장', cam(long[0], '가')], ['버스가 떠난다', cam(long[1], '나')])] }); sent = await fakeHelper(page); });
  await pair(page);
  expect(await addVideo(page, 15)).toEqual([]);
  await page.evaluate(() => { const rv = window.SeedanceRefVideos; rv.need = () => 1; rv.used = () => rv.list(); rv.tags = () => [1]; rv.payload = async text => ({ text, videos: ['data:video/mp4;base64,AAAA'] }); });   // 글이 사용자 영상 15초를 부른다
  await finalize(page, 'muse_video_2_0');
  await expect(box(page).locator('.cam-over')).toContainText('올린 참고 영상 · 앞 편 이음을 빼면 4개 · 15초');
  await press(page, '.cam-write');
  await expect(box(page).locator('.cam-note.bad')).toHaveCount(0);
  const left = box(page).locator('.cam-row', { has: page.locator('.cam-left') });
  await expect(left).toHaveCount(1);
  await expect(left).toContainText('참고 영상이 모두 35초예요 — Muse Video 2는 합쳐서 30초까지예요');
  const shown = await page.evaluate(() => lastPromptCn);
  expect(shown).toBe(`${SCENE_MUSE(2)} ${BODY1} The bus leaves.`);
  await left.locator('.cam-change').click();
  await expect(page.locator('#camPickerNote')).toContainText('이 편에는 5초까지의 클립을 붙일 수 있어요');
  await page.click('#camPickerClose');
  await page.click('#hfMakeBtn');
  const row = page.locator('#hfPartsList .cam-row', { has: page.locator('.cam-left') });
  await expect(row).toContainText('버스가 떠난다');
  await expect(row).toContainText('이 구도는 빼고 만들어요');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  expect(sent.generate[0].prompt).toBe(shown);
  expect(sent.generate[0].refVideos).toHaveLength(2);
});

test('47초를 고른 45초 편(2026-12-24 팀원 화면): 덜 중요한 장면의 구도만 빼고 만든다 · 사람이 바꾼 구도는 남긴다 · 번호는 글의 차례', async ({ page }) => {
  let sent;
  const sec = n => INDEX.presets.filter(p => p.seconds === n && !/^(SC|STORY)/.test(p.id)).map(p => p.id);
  const ids = [...sec(6).slice(0, 6), INDEX.presets.find(p => p.seconds === 10).id];   // 6 × 6 + 10 = 46초
  const text = ids.map((id, i) => `[[CAMERA ${i + 1}]] Beat ${i + 1}.`).join(' ');
  const ranks = [2, 3, 7, 4, 5, 6, 1];
  /* AI 가 두 편으로 나눠 셌지만 글은 한 편으로 나왔다 — 추천할 때의 셈을 빠져나간다 */
  const scenes = ids.map((id, i) => ({ scene: `장면 ${i + 1}`, part: i < 4 ? 1 : 2, rank: ranks[i], cameras: [cam(id, '가')] }));
  await openWeb(page, async () => { await fake(page, { ...one(`${text}\n${BODY1}`), camera: [{ scenes }] }); sent = await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await press(page, '.cam-write');
  const left = box(page).locator('.cam-row', { has: page.locator('.cam-left') });
  await expect(left).toHaveCount(1);
  await expect(left).toContainText('장면 3');                                  // 순위가 가장 낮은 장면 (맨 뒤 장면이 아니다)
  const want = drop => { let n = 0; return `${ids.map((id, i) => (i + 1 === drop ? `Beat ${i + 1}.` : `${SCENE(n += 1, id)} Beat ${i + 1}.`)).join(' ')}\n${BODY1}`; };
  expect(await page.evaluate(() => lastPromptCn)).toBe(want(3));
  /* 저절로 뺀 줄에는 「빼기」가 없다 — 보내는 것은 같은데 다른 편으로 보여 또 사게 된다 */
  await expect(left.locator('.cam-drop')).toHaveCount(0);
  await expect(box(page).locator('.cam-drop')).toHaveCount(6);
  /* 사람이 바꾼 구도가 먼저 자리를 받는다 → 그 다음으로 덜 중요한 장면 6 이 빠진다 */
  const other = sec(6)[6];
  await page.evaluate(id => { const C = window.SeedanceCameraPresets; C.__test.set(window.SeedanceVideoPlan().parts[0], 3, id); }, other);
  await expect(left).toHaveCount(1);
  await expect(left).toContainText('장면 6');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length, { timeout: 30000 }).toBe(1);   // 클립 6개를 실어 보낸다
  expect(sent.generate[0].prompt).toBe(want(6));
  const clips = ids.map((id, i) => (i === 2 ? other : id)).filter((id, i) => i !== 5);
  expect(sent.generate[0].refVideos).toHaveLength(6);
  sent.generate[0].refVideos.forEach((v, i) => expect(bytes(v).equals(PILL(clips[i]))).toBe(true));
  /* 그 구도로 글을 다시 써도 사람이 고른 것이 남는다 */
  await page.keyboard.press('Escape');
  await page.evaluate(() => { document.getElementById('hfConfirm').hidden = true; AITabs.select('chat'); });
  await press(page, '.cam-rewrite');
  await expect(left).toHaveCount(1);
  await expect(left).toContainText('장면 6');
});

/* 2026-12-24 팀원 화면: 「알아서 만들어줘」라고 써도 추천이 접히고 처음으로 돌아가, 고르기 → 접힘이 되풀이됐다 */
test('「알아서 해줘」: 떠 있는 추천이면 골라진 구도로 바로 쓰고, 없으면 추천받아 바로 쓴다 · 못 받으면 구도 없이 쓰고 알린다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT, ORBIT, { status: 400 }] }); });
  const say = async text => { await page.fill('#aiChatInput', text); await page.click('#aiChatSendBtn'); await page.waitForTimeout(200); await expect.poll(() => page.evaluate(() => AITabs.isBusy()), { timeout: 45000 }).toBe(false); await page.waitForTimeout(200); await idle(page); };
  await finalize(page);
  await box(page).locator('.cam-cand[data-id="CAM03-PushIn"] input').check();   // 사람이 바꿔 둔 것도 그대로 쓴다
  await say('제발 알아서 만들어줘');
  expect(seen.camera).toHaveLength(1);
  await expect(box(page).locator('.cam-row')).toContainText(ko('CAM03-PushIn'));
  await say('그냥 빼고 알아서 해달라고요ㅠㅠㅠ');
  expect(seen.camera).toHaveLength(2);
  await expect(box(page).locator('.cam-row')).toContainText(ko('CAM06-Orbit'));
  await say('알아서 수정해서 만들어달라고...');
  await expect(page.locator('#aiChatLog')).toContainText('카메라 구도를 추천받지 못해 구도 없이 써요');
  expect(seen.drafts.length).toBeGreaterThanOrEqual(3);
  await expect(box(page).locator('.cam-scene')).toHaveCount(0);
  /* 한 가지만 맡기거나 다른 부탁이 섞인 말은 그대로 대화로 간다 */
  for (const text of ['음악은 알아서 해줘', '노래는 빼고 알아서 해줘', '어울리게 만들고 효과음도 넣어줘', '그냥 빼고', '바로 앞 장면을 만들어줘', '그럼 네가 추천한 대로 해줘', '알아서 고쳐줘', '응 그냥 써줘', '그냥 빼고 해줘']) {
    const [cams, chats] = [seen.camera.length, seen.chat.length];
    await say(text);
    expect([seen.camera.length, seen.chat.length], text).toEqual([cams, chats + 1]);
  }
  /* 이미 쓴 글이 있다는 것을 대화 AI 도 안다 */
  expect(JSON.stringify(seen.chat.at(-1).messages.at(-1).content)).toContain('프롬프트를 이미 써 두었다 (1편 12초)');
});

test('추천이 떠 있을 때 「추천한 대로 해줘」는 그대로 쓰고, 다 쓴 뒤 「알아서 만들어줘」는 만들기 창을 연다 — 다시 쓰지도, 저절로 만들지도 않는다', async ({ page }) => {
  let seen, sent;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); sent = await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  const chats = seen.chat.length;
  await page.fill('#aiChatInput', '그럼 네가 추천한 대로 해줘');
  await page.click('#aiChatSendBtn');
  await idle(page);
  await expect(box(page).locator('.cam-row')).toContainText(ko('CAM06-Orbit'));
  const drafts = seen.drafts.length;
  await page.evaluate(() => AITabs.select('chat'));
  await page.fill('#aiChatInput', '제발 알아서 만들어줘');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#hfGo')).toBeEnabled();
  expect([seen.chat.length, seen.camera.length, seen.drafts.length, sent.generate.length]).toEqual([chats, 1, drafts, 0]);
  /* 「마무리」를 다시 눌러 새 추천이 떠 있으면 옛 글로 만들지 않고 새로 쓴다 */
  await page.evaluate(() => { document.getElementById('hfConfirm').hidden = true; AITabs.select('chat'); });
  await page.click('#aiChatFinalizeBtn');
  await idle(page);
  await expect(box(page).locator('.cam-write')).toBeVisible();
  await page.fill('#aiChatInput', '제발 알아서 만들어줘');
  await page.click('#aiChatSendBtn');
  await idle(page);
  expect(seen.drafts.length).toBeGreaterThan(drafts);
  await expect(page.locator('#hfConfirm')).toBeHidden();
});

test('구도 고르는 칸이 길어도 그 안에서 스크롤되고 「이대로 프롬프트 쓰기」는 늘 보인다', async ({ page }) => {
  const ids = INDEX.presets.filter(p => p.seconds === 6).slice(0, 7).map(p => p.id);
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ASK(...ids.map((id, i) => [`장면 ${i + 1}`, cam(id, '가')]))] }); });
  await page.setViewportSize({ width: 1366, height: 720 });
  await finalize(page);
  await expect(box(page).locator('.cam-write')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#aiChatInput')).toBeInViewport({ ratio: 1 });
  await expect(box(page).locator('.cam-scene').last()).not.toBeInViewport();
  await box(page).hover();
  await page.mouse.wheel(0, 5000);
  await expect(box(page).locator('.cam-add input')).toBeInViewport({ ratio: 1 });
  await box(page).locator('.cam-scene').last().locator('.cam-cand[data-id="none"] input').check();
  await expect(box(page).locator('.cam-write')).toBeInViewport({ ratio: 1 });
  expect(await box(page).evaluate(n => n.scrollTop)).toBeGreaterThan(0);          // 고르던 자리를 잃지 않는다
  await page.screenshot({ path: process.env.CAM_SHOT || test.info().outputPath('pick.png') });
});

test('옛 도우미(12판): Seedance 2.5 로는 구도를 보낼 수 없다고 알린다 — 빼면 만들 수 있고 글에 표시가 남지 않는다', async ({ page }) => {
  let sent;
  await openWeb(page, async () => { await fake(page, { writes: [part(1, 12, '9:16', `${T1}${ZH}`)], camera: [ORBIT] }); sent = await fakeHelper(page, 12); });
  await pair(page);
  await finalize(page, 'seedance_2_5');
  await press(page, '.cam-write');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText('Seedance 2.5에 카메라 구도를 보내려면 새 판 도우미가 필요해요');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.locator('#hfPartsList .cam-drop').click();
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  expect(sent.generate[0].prompt).toBe(ZH);
  expect(sent.generate[0].refVideos).toBeUndefined();
});

test('표시가 빠지거나 두 번 있거나 모르는 번호면 한 번 다시 쓰게 하고, 그래도 남으면 ⚠ — 표시는 화면에 나가지 않는다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { writes: [part(1, 12, '9:16', ZH), part(1, 12, '9:16', `${T1}${ZH}`), part(1, 12, '9:16', ZH), part(1, 12, '9:16', `[[CAMERA 7]]${ZH}`)], camera: [ORBIT] }); });
  await finalize(page, 'seedance_2_5');
  await press(page, '.cam-write');
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].messages[3].content).toContain(`The tag [[CAMERA 1: …]] is missing; put it exactly once`);
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE_ZH(1)}${ZH}`);
  await page.click('#aiChatFinalizeBtn');
  await idle(page);
  await press(page, '.cam-write');
  expect(seen.writes).toHaveLength(4);
  await expect(page.locator('#aiChatLog')).toContainText(`고르신 카메라 구도 「${ko('CAM06-Orbit')}」 (정류장에 혼자 앉은 민지)의 자리가 글에 없어요`);
  await expect(page.locator('#aiChatLog')).toContainText('제자리가 아닌 카메라 표시가 글에 있어 지웠어요');
  expect(await page.evaluate(() => lastPromptCn)).toBe(ZH);
  await expect(box(page)).toContainText('글에 자리가 없어 붙이지 않아요');
  await expect(box(page).locator('.cam-rewrite')).toBeVisible();
});

test('글을 쓴 뒤 구도 바꾸기: 클립만 바뀌고 글은 그대로라고 알린다 — 「다시 쓰기」를 눌러야 새 구도로 쓴다 (추천은 다시 부르지 않는다) · 빼면 줄이 사라진다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await press(page, '.cam-write');
  const row = box(page).locator('.cam-row[data-part="1"]');
  await row.locator('.cam-change').click();
  await expect(page.locator('#camPickerTitle')).toHaveText('1편 카메라 고르기');
  await page.locator('#camPicker .cam-card[data-id="CAM03-PushIn"] .cam-choose').click();
  await expect(row).toContainText(ko('CAM03-PushIn'));
  await expect(box(page).locator('.cam-moved')).toContainText(`글은 「${ko('CAM06-Orbit')}」에 맞춰 쓴 그대로예요`);
  expect(seen.drafts).toHaveLength(1);
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE(1, 'CAM03-PushIn')} ${BODY1}`);
  await press(page, '.cam-rewrite');
  expect(seen.camera).toHaveLength(1);
  expect(seen.drafts).toHaveLength(2);
  expect(seen.drafts[1].messages[0].content).toContain(`what this camera says: ${INDEX.presets.find(p => p.id === 'CAM03-PushIn').says}`);
  await expect(box(page).locator('.cam-moved')).toHaveCount(0);
  await row.locator('.cam-drop').click();
  await expect(row).toContainText('카메라 없음');
  await expect.poll(() => page.evaluate(() => lastPromptCn)).toBe(BODY1);
});

test('다른 구도: 137개를 묶음별로 · 한국어 · 영어로 찾고 · 고르면 그 장면에 · 손가락은 미리 보기만', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await box(page).locator('.cam-other').click();
  await expect(page.locator('#camPickerTitle')).toHaveText('「정류장에 혼자 앉은 민지」 구도 고르기');
  await expect(page.locator('#camPicker .cam-card')).toHaveCount(137);
  await expect(page.locator('#camPicker .cam-family')).toHaveCount(Object.keys(INDEX.families).length);
  await expect(page.locator('#camPicker .cam-card.on')).toHaveAttribute('data-id', 'CAM06-Orbit');
  await expect(page.locator('#camPickerCredit')).toHaveText('출처: Sirio Berati, ai-filmmaking-camera-control-seedance-2-5 (MIT)');
  await page.evaluate(() => { const card = document.querySelector('#camPicker .cam-card[data-id="ACT01-BulletTimeOrbit"]'); card.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })); card.click(); });
  await expect(page.locator('#camPicker')).toBeVisible();
  await expect(page.locator('#camPicker .cam-card[data-id="ACT01-BulletTimeOrbit"] video')).toHaveCount(1);
  await page.fill('#camPickerSearch', ko('CAM06-Orbit'));
  await expect(page.locator('#camPicker .cam-card[data-id="CAM06-Orbit"]')).toBeVisible();
  await page.fill('#camPickerSearch', 'drone');
  await expect(page.locator('#camPicker .cam-card:visible').first()).toBeVisible();
  expect(await page.locator('#camPicker .cam-card:visible').count()).toBeLessThan(137);
  await page.fill('#camPickerSearch', '');
  await page.locator('#camPicker .cam-card[data-id="ANG05-Medium"] .cam-choose').click();
  await expect(page.locator('#camPicker')).toBeHidden();
  await expect(box(page).locator('.cam-cand[data-id="ANG05-Medium"]')).toContainText('직접 고르셨어요');
  await expect(box(page).locator('.cam-cand[data-id="ANG05-Medium"] input')).toBeChecked();
  /* 모바일 너비에서도 고르기 창이 화면을 채운다 */
  await page.setViewportSize({ width: 375, height: 760 });
  await box(page).locator('.cam-other').click();
  expect((await page.locator('#camPicker .cam-panel').boundingBox()).width).toBeGreaterThan(360);
  await page.keyboard.press('Escape');
  await expect(page.locator('#camPicker')).toBeHidden();
  expect(await box(page).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await press(page, '.cam-write');
  expect(seen.drafts[0].messages[0].content).toContain(`what this camera says: ${INDEX.presets.find(p => p.id === 'ANG05-Medium').says}`);
});

test('그림을 못 읽으면 🎥 와 「미리 보기를 불러오지 못했어요」 — 그래도 고를 수 있다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await page.route('http://localhost:5500/camera-presets/CAM06-Orbit/*', route => route.fulfill({ status: 404, body: '' }));
  await finalize(page);
  await expect(box(page).locator('.cam-cand[data-id="CAM06-Orbit"]')).toContainText('미리 보기를 불러오지 못했어요');
  await expect(box(page).locator('.cam-write')).toBeEnabled();
});

test('예전에 저장한 대화(글을 쓴 뒤 편마다 하나를 고르던 때): 그대로 열고, 글 앞에 한 줄을 붙여 보낸다 · 바꾸기 · 빼기도 된다', async ({ page }) => {
  let sent;
  await openWeb(page, async () => { await fake(page, { ...one(BODY1), camera: [{ scenes: [], none: '없음' }] }); sent = await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await press(page, '.cam-none');
  /* 그때 이미 만든 편이다 — 옛 서명(초|글, 구도 없이)으로 적혀 있다. 새 판에서도 만든 것으로 보여야 두 번 사지 않는다 */
  await page.evaluate(() => {
    const p = window.SeedanceVideoPlan().parts[0], s = `${p.seconds}|${p.prompt}`; let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    localStorage.setItem('seedance.partJobs.v1', JSON.stringify({ [`${p.n}:${h}`]: { id: 'job-old', at: Date.now() } }));
  });
  await page.evaluate(() => { const batch = window.SeedanceVideoPlan().parts[0].batch; localStorage.setItem('seedanceCameraPicks', JSON.stringify({ [batch]: { tool: 'happy_wan', state: 'done', parts: { 1: { id: 'CAM06-Orbit', why: '감싸 돌아요', by: 'ai' } }, t: Date.now() } })); });
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await passGate(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.evaluate(() => AITabs.select('chat'));
  await expect(box(page).locator('.cam-row[data-part="1"]')).toContainText('감싸 돌아요');
  await peek(page);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .cam-row')).toContainText(`🎥 보낼 때 @Video1로 붙이고 글 앞에 한 줄: ${LINE(1)}`);
  await expect(page.locator('#hfPartsList')).toContainText('접수함');
  await page.locator('#hfPartsList input[type="checkbox"]').first().check();
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  expect(sent.generate[0].prompt).toBe(`${LINE(1)}\n${BODY1}`);
  expect(bytes(sent.generate[0].refVideos[0]).equals(PILL('CAM06-Orbit'))).toBe(true);
  await page.waitForFunction(() => document.getElementById('hfConfirm').hidden);
  await page.evaluate(() => AITabs.select('chat'));
  await box(page).locator('.cam-drop').click();
  await expect(box(page).locator('.cam-row')).toContainText('직접 빼셨어요');
});

test('파일로 연 페이지: 클립을 읽지 못하니 추천하지 않고 바로 쓰며 그렇게 알린다', async ({ page }) => {
  await openMaker(page);
  const seen = await fake(page, { ...one(BODY1), camera: [ORBIT] });
  await finalize(page);
  expect(seen.camera).toHaveLength(0);
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
  await expect(page.locator('#aiChatLog')).toContainText('파일로 연 페이지라 카메라 구도는 추천하지 않았어요');
});

test('격리: 카메라 스크립트가 고장 나도 마무리는 추천 없이 그대로 쓴다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); }, html => html.replace("const PEND_KEY = 'seedanceCameraPending';", "throw new Error('고장 시험');"));
  expect(await page.evaluate(() => typeof window.SeedanceCameraPresets)).toBe('undefined');
  await finalize(page);
  expect(seen.camera).toHaveLength(0);
  expect(await page.evaluate(() => lastPromptCn)).toBe(BODY1);
});

/* ---------- 리뷰 반영 (2026-12-22) ---------- */
const TWO = ASK(['정류장', cam('CAM06-Orbit', '가')], ['버스 안', cam('CAM03-PushIn', '나')]);
const byCode = page => page.evaluate(() => { window.dispatchEvent(new CustomEvent('seedance:camera-again')); });
const pickInStore = (page, id) => page.evaluate(preset => window.SeedanceCameraPresets.__test.set(window.SeedanceVideoPlan().parts[0], 1, preset), id);

test('휴대폰: 「프롬프트」 칸에서 다시 마무리하면 고르기 화면이 있는 「대화」 칸으로 옮긴다 — 추천을 받을 때도, 이미 받아 둔 추천이 있을 때도', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await press(page, '.cam-write');
  await page.setViewportSize({ width: 390, height: 800 });
  const out = () => page.evaluate(() => document.querySelector('.pane-tab[data-pane="out"]').click());   // 새 휴대폰 화면은 아래 탭바를 숨기고 제 단추로 이 탭을 누른다
  await out();
  await expect(box(page)).toBeHidden();
  await byCode(page);
  await idle(page);
  await expect(box(page).locator('.cam-write')).toBeInViewport();
  await out();
  await page.evaluate(() => document.getElementById('aiChatFinalizeBtn').click());   // 받아 둔 추천이 기다린다 — 안 보이던 것이라 쓰지 않고 먼저 보여 준다
  await expect(box(page).locator('.cam-write')).toBeVisible();
  await expect(page.locator('#aiStatus')).toContainText('한 번 더 누르세요');
});

test('다듬다가 다른 편의 표시가 섞이면 그 편에서 지우고 한 줄로 알린다 — 「두 번 있어요」로 헷갈리게 하지 않는다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { drafts: [`${part(1, 45, '16:9', TAGGED)}\n\n${part(2, 25, '16:9', `${T2} ${BODY2}`)}`],
    refines: [part(1, 45, '16:9', TAGGED), part(2, 25, '16:9', `${T1} ${T2} ${BODY2}`)], camera: [TWO] }); });
  await finalize(page);
  await press(page, '.cam-write');
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => p.prompt))).toEqual([TAGGED, `${T2} ${BODY2}`]);
  await expect(page.locator('#aiChatLog')).toContainText('2편: 제자리가 아닌 카메라 표시가 글에 있어 지웠어요');
  await expect(page.locator('#aiChatLog')).not.toContainText('두 번 있어요');
  await expect(box(page).locator('.cam-row')).toHaveCount(2);
});

test('만든 뒤 클립만 바꿔도 다른 편이다 — 「접수함」이 사라지고, 되돌리면 다시 보인다', async ({ page }) => {
  let sent;
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); sent = await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await press(page, '.cam-write');
  await page.click('#hfMakeBtn');
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  await page.waitForFunction(() => document.getElementById('hfConfirm').hidden);
  await page.evaluate(() => AITabs.select('chat'));
  const list = page.locator('#hfPartsList');
  const reopen = async () => { await page.click('#hfMakeBtn'); await expect(list).toBeVisible(); };
  await reopen();
  await expect(list).toContainText('접수함');
  await page.click('#hfCancel');
  await pickInStore(page, 'CAM03-PushIn');
  await reopen();
  await expect(list).not.toContainText('접수함');
  await expect(list.locator('input[type=checkbox]')).toBeChecked();
  await page.click('#hfCancel');
  await pickInStore(page, 'CAM06-Orbit');
  await reopen();
  await expect(list).toContainText('접수함');
});

test('글자 수 한도는 구도의 줄까지 넣은 보낼 글로 센다', async ({ page }) => {
  const body = `${BODY1} ${'rain '.repeat(6000)}`.slice(0, 24900).trim();
  await openWeb(page, async () => { await fake(page, { ...one(`${T1} ${body}`), camera: [ORBIT] }); await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await press(page, '.cam-write');
  const shown = await page.evaluate(() => [window.SeedanceVideoPlan().parts[0].prompt.length, lastPromptCn.length]);
  expect(shown[0]).toBeLessThan(25000);
  expect(shown[1]).toBeGreaterThan(25000);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText(`프롬프트가 ${shown[1].toLocaleString('ko-KR')}자예요`);
  await expect(page.locator('#hfGo')).toBeDisabled();
});

test('글쇠로 후보를 고르면 초점이 그대로고 고른 것만 돈다 · 단추는 따라 바뀐다 · 새로 고쳐도 남는다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await box(page).locator('.cam-cand[data-id="CAM06-Orbit"] input').focus();
  await page.keyboard.press('ArrowDown');
  const on = () => page.evaluate(() => { const a = document.activeElement, card = a && a.closest('.cam-cand'); return card && a.checked && card.classList.contains('on') ? card.dataset.id : ''; });
  expect(await on()).toBe('CAM03-PushIn');
  await expect(box(page).locator('.cam-cand[data-id="CAM03-PushIn"] video')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  expect(await on()).toBe('none');
  await page.waitForTimeout(100);
  await expect(box(page).locator('.cam-cand.on')).toHaveCount(1);
  await expect(box(page).locator('video')).toHaveCount(1);
  await expect(box(page).locator('.cam-write')).toHaveCount(0);
  await expect(box(page).locator('.cam-none')).toHaveClass(/primary/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceCameraPending')).scenes[0].id)).toBeNull();
});

for (const near of ['[CAMERA 1]', '【CAMERA 1】']) test(`괄호를 다르게 쓴 표시 ${near} 도 같은 표시로 읽는다 — 다시 쓰게 하지 않고, 글에 남지도 않는다`, async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { writes: [part(1, 12, '9:16', `${near}${ZH}`)], camera: [ORBIT] }); });
  await finalize(page, 'seedance_2_5');
  await press(page, '.cam-write');
  expect(seen.writes).toHaveLength(1);
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE_ZH(1)}${ZH}`);
  await box(page).locator('.cam-drop').click();
  await expect.poll(() => page.evaluate(() => lastPromptCn)).toBe(ZH);
});

test('대화 보내기가 실패하면 받아 둔 추천은 그대로 — 답을 받은 뒤에만 접는다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  const down = route => route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":{"message":"no"}}' });
  for (const url of ['https://api.deepseek.com/**', '**/deepseek/**']) await page.route(url, down);
  await page.fill('#aiChatInput', '비가 오는 날로 바꿔 줘');
  await page.click('#aiChatSendBtn');
  await idle(page);
  await expect(box(page).locator('.cam-write')).toBeVisible();
  await expect(page.locator('#aiChatLog')).not.toContainText('추천은 접었어요');
});

test('이미 쓴 프롬프트가 있으면 「그대로 두기」로 돌아간다 — 다시 쓰지 않는다', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await finalize(page);
  await expect(box(page).locator('.cam-keep')).toHaveCount(0);                  // 돌아갈 글이 없다
  await press(page, '.cam-write');
  await page.click('#aiChatFinalizeBtn');
  await idle(page);
  await press(page, '.cam-keep');
  await expect(box(page).locator('.cam-row')).toContainText(ko('CAM06-Orbit'));
  await expect(box(page).locator('.cam-scene')).toHaveCount(0);
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE(1)} ${BODY1}`);
  expect(seen.drafts).toHaveLength(1);
});

test('고른 기록이 사라진 표시: 말없이 구도 없이 보내지 않는다 — 다시 고르거나 빼야 만들 수 있다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await press(page, '.cam-write');
  await page.evaluate(() => { localStorage.removeItem('seedanceCameraPicks'); window.SeedanceCameraPresets.__test.render(); });
  await expect(box(page).locator('.cam-row')).toContainText('고른 기록이 남아 있지 않아요');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText('1편 🎥 카메라 구도의 고른 기록이 없어');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.locator('#hfPartsList .cam-drop').click();
  await expect(page.locator('#hfGo')).toBeEnabled();
});

test('고른 클립을 모두 합친 길이가 한 편의 한도를 넘으면 알리기만 한다 — 줄이면 사라진다', async ({ page }) => {
  const big = INDEX.presets.filter(p => p.seconds >= 17 && p.id !== 'STORY03-TheGap').slice(0, 3).map(p => p.id);
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ASK(...big.map((id, i) => [`장면 ${i + 1}`, cam(id, '가')]))] }); });
  await finalize(page);
  await expect(box(page).locator('.cam-over')).toContainText('Happy Wan은 한 편에 합쳐서 45초까지라');
  await expect(box(page).locator('.cam-write')).toBeEnabled();
  for (const n of [1, 2]) await box(page).locator(`.cam-scene[data-scene="${n}"] .cam-cand[data-id="none"] input`).check();
  await expect(box(page).locator('.cam-over')).toHaveCount(0);
});

test('추천이 한 편의 자리를 넘으면: 더 짧은 후보로 바꾸고, 그래도 넘으면 덜 중요한 장면부터 비운다 — 편마다 따로 센다', async ({ page }) => {
  const sec = id => INDEX.presets.find(p => p.id === id).seconds;
  const scene = (n, part, rank, ...ids) => ({ scene: `장면 ${n}`, part, rank, cameras: ids.map(id => cam(id, '가')) });
  const six = INDEX.presets.filter(p => p.family === 'ANG' && p.seconds === 6).map(p => p.id);
  expect(sec('SC01-ForestClearing')).toBe(22);
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [
    { scenes: [scene(1, 1, 2, 'SC01-ForestClearing', six[0]), scene(2, 1, 1, six[1]), scene(3, 1, 5, six[2]), scene(4, 1, 3, six[3]), scene(5, 1, 4, six[4]), scene(6, 1, 6, six[5]), scene(7, 2, 7, 'SC01-ForestClearing')] }] }); });
  await finalize(page, 'seedance_2_5');                                        // 한 편에 합쳐서 30초
  const picked = () => page.evaluate(() => window.SeedanceCameraPresets.__test.pending().scenes.map(s => s.id));
  expect(await picked()).toEqual([six[0], six[1], six[2], six[3], six[4], null, 'SC01-ForestClearing']);
  await expect(box(page).locator('.cam-scene[data-scene="1"] .cam-cut')).toContainText('다른 후보로 골라 뒀어요');
  await expect(box(page).locator('.cam-scene[data-scene="6"] .cam-cut')).toContainText('비워 뒀어요');
  await expect(box(page).locator('.cam-cut')).toHaveCount(2);
  await expect(box(page).locator('.cam-over')).toHaveCount(0);
  await box(page).locator(`.cam-scene[data-scene="6"] .cam-cand[data-id="${six[5]}"] input`).check();
  await expect(box(page).locator('.cam-scene[data-scene="6"] .cam-cut')).toHaveCount(0);   // 사람이 골랐으니 까닭도 사라진다
  await expect(box(page).locator('.cam-over')).toContainText('1편에 고른 클립이 모두 6개 · 36초예요');
  await box(page).locator('.cam-scene[data-scene="3"] .cam-cand[data-id="none"] input').check();
  await expect(box(page).locator('.cam-over')).toHaveCount(0);
});

test('자리 맞추기: 너무 긴 구도 하나가 다른 장면을 비우지 않는다 · 같은 클립은 한 번만 · 이상한 편 번호 · 편 번호가 없는 답 · 이어 만드는 뒤 편', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, {}); });
  const got = await page.evaluate(() => {
    const cams = window.SeedanceCameraPresets, six = cams.list().filter(p => p.seconds === 6).map(p => p.id), long = 'SC01-ForestClearing';
    const S = (part, rank, ...ids) => ({ part, rank, id: ids[0], cameras: ids.map(id => ({ id })) });
    const run = (scenes, tool = 'seedance_2_5') => { const t = performance.now(), out = cams.__test.fit(scenes, tool).map(s => (s.id ? (s.id === long ? 'L' : six.indexOf(s.id)) : null)); return { out, slow: performance.now() - t > 500 }; };
    const rv = window.SeedanceRefVideos, base = {
      same: run([S(1, 1, long), S(1, 2, six[0]), S(1, 3, six[1]), S(1, 4, long)]),
      tie: run([0, 1, 2, 3, 4, 5].map(i => S(1, 1, six[i]))),
      huge: run([S(1, 1, six[0]), S(20251223, 2, six[1]), S(Number.MAX_SAFE_INTEGER, 3, six[2])]),
      none: run([S(0, 1, long), S(0, 2, long), S(1, 3, six[0]), S(0, 4, 'STORY02-DiveToShutter')])
    };
    const later = [S(1, 9, six[5]), S(2, 1, long), S(2, 2, six[0]), S(2, 3, six[1])], chain = window.SeedancePartChain;
    window.SeedancePartChain = { ready: () => true, seconds: 15 };
    base.chained = run(later);
    window.SeedancePartChain = chain;
    window.SeedanceRefVideos = Object.assign({}, rv, { list: () => [{ seconds: 2 }, { seconds: 2 }, { seconds: 2 }] });
    base.count = run([S(1, 1, 'CAM03-PushIn', six[0]), S(1, 2, 'CAM06-Orbit', six[1]), S(1, 3, six[2])], 'magi_2');
    window.SeedanceRefVideos = rv;
    return base;
  });
  expect(got.same).toEqual({ out: ['L', 0, null, 'L'], slow: false });
  expect(got.tie).toEqual({ out: [0, 1, 2, 3, 4, null], slow: false });        // 같은 무게면 뒤 장면부터
  expect(got.huge).toEqual({ out: [0, 1, 2], slow: false });
  expect(got.none.out).toEqual(['L', 'L', 0, -1]);                             // 편을 모르면 어림해 비우지 않는다
  expect(got.chained.out).toEqual([5, null, 0, 1]);                            // 30초 - 이음 15초: 22초짜리만 비운다
  expect(got.count.out).toEqual([-1, -1, null]);                               // 개수만 찼다 — 첫 후보를 짧은 것으로 바꾸지 않는다
});

test('여러 편: 손으로 넣은 장면은 세지 않았다고 알리고, 편 계획은 글 쓰는 AI 에게 간다 · 올린 영상이 바뀌면 다시 센다', async ({ page }) => {
  let seen;
  const six = INDEX.presets.filter(p => p.family === 'ANG' && p.seconds === 6).map(p => p.id);
  await openWeb(page, async () => { seen = await fake(page, { writes: [part(1, 30, '16:9', ZH)], camera: [{ scenes: [
    { scene: '앞', part: 1, rank: 1, cameras: [cam(six[0], '가')] }, { scene: '뒤', part: 2, rank: 2, cameras: [cam(six[1], '나')] }] }] }); });
  await finalize(page, 'seedance_2_5');
  await box(page).locator('.cam-add input').fill('더 넣은 장면');
  await page.keyboard.press('Enter');
  await page.locator(`#camPicker .cam-card[data-id="${six[2]}"] .cam-choose`).click();
  await expect(box(page).locator('.cam-unknown')).toContainText('세지 않았어요');
  await page.evaluate(() => { const rv = window.SeedanceRefVideos; window.SeedanceRefVideos = Object.assign({}, rv, { list: () => [{ seconds: 28 }] }); window.dispatchEvent(new CustomEvent('seedance:ref-videos', { detail: {} })); });
  await expect(box(page).locator('.cam-over')).toHaveCount(2);
  await press(page, '.cam-write');
  const rules = seen.writes[0].messages[0].content;
  expect(rules).toContain('scene: 앞 | planned part: 1 |');
  expect(rules).toContain('scene: 뒤 | planned part: 2 |');
  expect(rules).toContain('scene: 더 넣은 장면 | what this camera says');
});

test('Kling 4.5(글로 적는 도구): 클립 자리를 세지 않는다 — 추천한 장면을 비우지 않는다', async ({ page }) => {
  const ids = INDEX.presets.filter(p => p.family === 'CAM').slice(0, 9).map(p => p.id);
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { camera: [ASK(...ids.map((id, i) => [`장면 ${i + 1}`, cam(id, '가')]))] }); });
  await finalize(page, 'kling_4_5_preview');
  expect(await page.evaluate(() => window.SeedanceCameraPresets.__test.pending().scenes.map(s => s.id))).toEqual(ids);
  expect(seen.camera[0].messages[1].content).not.toContain('ROOM FOR CLIPS');
  await expect(box(page).locator('.cam-over')).toHaveCount(0);
});

test('대화 기록: 끊긴 추천은 「취소」로, 부른 때의 대화에 적는다', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [{ hang: true }] }); });
  await page.evaluate(() => { window.__logged = []; window.SeedanceConvoLog = { key: () => 'chat||first', event: (type, detail, where) => window.__logged.push({ type, detail, where }) }; AITabs.select('chat'); });
  await page.fill('#aiChatInput', '정류장 이야기');
  await page.click('#aiChatSendBtn');
  await idle(page);
  await page.click('#aiChatFinalizeBtn');
  await expect(box(page)).toContainText('찾고 있어요');
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker', persist: false }));
  await expect.poll(() => page.evaluate(() => window.__logged.filter(x => x.type === 'camera_pick'))).toEqual([{ type: 'camera_pick', detail: { tool: 'happy_wan', cancelled: true }, where: { tab: 'chat', key: 'chat||first' } }]);
});

test('사용자 영상 중 2번만 부른 글: 그 영상만 1번으로 보내고 구도는 그 다음', async ({ page }) => {
  let sent;
  await openWeb(page, async () => { await fake(page, { ...one(`${TAGGED} She walks like @Video2.`), camera: [ORBIT] }); sent = await fakeHelper(page); });
  await pair(page);
  expect(await addVideo(page, 6)).toEqual([]);
  expect(await addVideo(page, 9)).toEqual([]);
  await finalize(page);
  await press(page, '.cam-write');
  expect(await page.evaluate(() => lastPromptCn)).toBe(`${SCENE(3)} ${BODY1} She walks like @Video2.`);   // 화면은 칸의 번호 그대로
  await page.click('#hfMakeBtn');
  await expect.poll(() => sent.costs.some(q => q.model === 'happy_wan' && q.videos === '2')).toBe(true);
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  expect(sent.generate[0].prompt).toBe(`${SCENE(2)} ${BODY1} She walks like @Video1.`);
  expect(sent.generate[0].refVideos).toHaveLength(2);
  expect(bytes(sent.generate[0].refVideos[0]).readUInt32BE(56)).toBe(9000);
});

test('미리 보기: 마우스는 올리면 돌고 벗어나면 멈춘다 · 손가락은 누르면 돌고 고르며 다시 누르면 멈춘다 · 한 번에 하나만', async ({ page }) => {
  await openWeb(page, async () => { await fake(page, { ...one(TAGGED), camera: [ORBIT] }); });
  await page.emulateMedia({ reducedMotion: 'reduce' });   // 움직임 줄이기를 켠 컴퓨터에서도 직접 올리면 돈다
  await finalize(page);
  const card = id => box(page).locator(`.cam-cand[data-id="${id}"]`), moving = id => page.waitForFunction(i => { const v = document.querySelector(`#camChatBox .cam-cand[data-id="${i}"] video`); return v && !v.paused; }, id);
  await card('CAM06-Orbit').locator('.cam-art').hover();
  await moving('CAM06-Orbit');
  await card('CAM03-PushIn').locator('.cam-art').hover();
  await moving('CAM03-PushIn');
  await expect(box(page).locator('video')).toHaveCount(1);
  await card('CAM03-PushIn').locator('.cam-art').click();
  await expect(card('CAM03-PushIn').locator('input')).toBeChecked();
  await expect(card('CAM03-PushIn').locator('video')).toHaveCount(1);
  await page.mouse.move(2, 2);
  await expect(box(page).locator('video')).toHaveCount(0);
  await expect(card('CAM03-PushIn').locator('img')).toHaveCount(1);
  const tap = id => page.evaluate(i => { const art = document.querySelector(`#camChatBox .cam-cand[data-id="${i}"] .cam-art`); art.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })); art.click(); }, id);
  await tap('CAM06-Orbit');
  await expect(card('CAM06-Orbit').locator('input')).toBeChecked();
  await expect(card('CAM06-Orbit').locator('video')).toHaveCount(1);
  await tap('CAM06-Orbit');
  await expect(box(page).locator('video')).toHaveCount(0);
  await expect(card('CAM06-Orbit').locator('input')).toBeChecked();
});

test('AI 가 고르지 않은 장면에도 직접 넣는다 — 글 쓰는 AI 에게 그 장면으로 간다 · 빼기 · 추천이 하나도 없을 때도', async ({ page }) => {
  let seen;
  await openWeb(page, async () => { seen = await fake(page, { ...one(TAGGED), camera: [{ scenes: [], none: '가만히 앉은 이야기라서요' }] }); });
  await finalize(page);
  await box(page).locator('.cam-add-go').click();
  await expect(page.locator('#camPicker')).toHaveCount(0);                    // 장면을 적기 전에는 열지 않는다
  const add = async (scene, id) => { await box(page).locator('.cam-add input').fill(scene); await page.keyboard.press('Enter'); await expect(page.locator('#camPickerTitle')).toHaveText(`「${scene}」 구도 고르기`); await page.locator(`#camPicker .cam-card[data-id="${id}"] .cam-choose`).click(); };
  await add('버스 문이 열리는 장면', 'CAM06-Orbit');
  await add('창밖을 보는 장면', 'CAM03-PushIn');
  await expect(box(page).locator('.cam-scene')).toHaveCount(2);
  await box(page).locator('.cam-scene[data-scene="2"] .cam-unadd').click();
  await expect(box(page).locator('.cam-scene')).toHaveCount(1);
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await passGate(page);
  await page.evaluate(() => AITabs.select('chat'));
  await expect(box(page).locator('.cam-scene legend')).toHaveText('1. 버스 문이 열리는 장면');
  await press(page, '.cam-write');
  expect(seen.drafts[0].messages[0].content).toContain('[[CAMERA 1: …]] — scene: 버스 문이 열리는 장면');
});

test('카메라 표시의 「: 누구」 — 클립 속 3D 모형이 누구인지가 그 장면의 줄에 들어가고, 단계 머리 앞의 표시는 단계 안으로 (2026-12-22)', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const t = window.SeedanceChatSkill.__test, tag = window.SeedanceCameraTag;
    return {
      read: t.camera('A. [[CAMERA 1: the robot]] B. [[CAMERA 2]] 【CAMERA 3：机器人】 [[CAMERA 4 — the woman [Mina]]] [[CAMERA 5: the\nman]]'),
      heading: tag.strip('【CAMERA 1】\n【画面过程】她走。'),
      strip: [tag.strip('[[CAMERA 1: the robot]]\nGo.'), tag.strip('Go. [[CAMERA 1: the robot]] Stop.')],
      moved: t.inScene('阶段一：开门。\n[[CAMERA 1: 机器人]]\n阶段二：灯灭。'), kept: t.inScene('阶段一：[[CAMERA 1: 机器人]]开门。'),
      lines: [['en', 'happy_wan', [1, 7]], ['en', 'happy_wan', null], ['en', 'muse_video_2_0', [1, 7]], ['zh', 'seedance_2_5', [1, 7]], ['zh', 'seedance_2_5', null], ['zh', 'magi_2', [1, 7]]]
        .map(([lang, tool, span]) => window.SeedanceCameraPresets.lineFor(lang, 2, true, lang === 'zh' ? '机器人（左）。' : 'the robot', { tool, preset: { span } })),
      bare: window.SeedanceCameraPresets.lineFor('en', 1, true, '', { tool: 'happy_wan', preset: { span: [1, 7] } }), old: window.SeedanceCameraPresets.lineFor('en', 1)
    };
  });
  expect(out.read).toEqual([[1, 'the robot'], [2, ''], [3, '机器人'], [4, 'the woman [Mina]'], [5, 'the\nman']]);
  expect(out.heading).toBe('【画面过程】她走。');
  expect(out.strip).toEqual(['Go.', 'Go. Stop.']);
  expect(out.moved).toBe('阶段一：开门。\n阶段二：[[CAMERA 1: 机器人]]灯灭。');
  expect(out.kept).toBe('阶段一：[[CAMERA 1: 机器人]]开门。');
  /* 도구마다 그 공식 문서의 꼴 — 볼 구간은 Happy Wan · Seedance 만 (문서에 그렇게 적는 법이 있는 두 도구) */
  const who = 'The plain 3D shapes in @Video2 stand for the robot.', whoZh = '视频2中的简单3D模型对应机器人 左。';
  expect(out.lines).toEqual([
    `For this scene, use only the camera movement and framing shown at 1–7 seconds in @Video2; ignore its subject and set. ${who}`,
    `For this scene, use only the camera movement and framing of @Video2; ignore its subject and set. ${who}`,
    `This scene recreates only the framing and camera move of @Video2; ignore its subject and set. ${who}`,
    `这一场以白模参考视频2中第1至7秒的运镜和构图作为参考，不参考视频2中的主体和场景；${whoZh}`,
    `这一场以白模参考视频2的运镜和构图作为参考，不参考视频2中的主体和场景；${whoZh}`,
    `这一场只参考视频2的运镜和构图，不参考视频2中的主体、场景、光线和声音；${whoZh}`]);
  expect(out.bare).toBe('For this scene, use only the camera movement and framing shown at 1–7 seconds in @Video1; ignore its subject and set. The plain 3D shapes in @Video1 are only stand-ins.');
  expect(out.old).toBe(LINE(1));                                               // 옛 저장본의 한 줄은 예전 그대로
});

test('구도를 고르지 않은 채 만들기를 누르면 빈 양식을 보내지 않는다 — 까닭을 말하고 고르기 화면으로 데려간다 (2026-12-22 팀 기록)', async ({ page }) => {
  let seen, sent;
  await openWeb(page, async () => { seen = await fake(page, { ...one(BODY1), camera: [{ scenes: [], none: '없어도 좋아요' }] }); sent = await fakeHelper(page); });
  await pair(page);
  await expect(page.locator('#promptOut')).toBeEmpty();
  await finalize(page);                                   // 추천까지만 — 아직 아무것도 쓰지 않았다
  await peek(page);
  await expect(page.locator('#promptOut')).toBeEmpty();
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText('아직 프롬프트가 완성되지 않아 만들 수 없어요');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await pickAnyOther(page);                               // 창의 다른 것을 바꿔도 풀리지 않는다
  await expect(page.locator('#hfGo')).toBeDisabled();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/blank-dialog.png` });
  await page.click('#hfFinish');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  await idle(page);
  expect(seen.camera.length).toBe(1);                     // 요금이 드는 추천을 또 부르지 않고, 보이는 대로 바로 쓴다
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/blank-after.png` });
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfFinish')).toBeHidden();
  await page.click('#hfGo');
  await expect.poll(() => sent.generate.length).toBe(1);
  expect(sent.generate[0].prompt).toBe(BODY1);
});
async function pickAnyOther(page) {
  await page.locator('#hfRatio').selectOption('16:9');
  await page.evaluate(() => { const other = document.querySelector('input[name="hfModel"][value="seedance_2_5"]'); other.checked = true; other.dispatchEvent(new Event('change', { bubbles: true })); });
}

test('다 쓴 뒤 다른 영상 도구를 고르면 그 도구 글은 아직 없다 — 빈 양식을 보이거나 만들지 않는다 · 되돌리면 그대로 만든다', async ({ page }) => {
  let sent;
  await openWeb(page, async () => { await fake(page, { ...one(BODY1), camera: [{ scenes: [], none: '없어도 좋아요' }] }); sent = await fakeHelper(page); });
  await pair(page);
  await finalize(page);
  await press(page, '.cam-none');
  await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker', persist: false }); renderPrompt(); });
  await expect(page.locator('#promptOut')).toBeEmpty();
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfCancel');
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); renderPrompt(); });
  await expect(page.locator('#promptOut')).toContainText('A rainy bus stop');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfGo')).toBeEnabled();
  expect(sent.generate.length).toBe(0);
});

test('빈 자리 찾기: 정해진 자리표시자만 본다 — 공식 효과음 표기를 빈 자리로 잘못 보고 막지 않는다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ['Overview: <fill in: subject>, <fill in: event>. Shot 7: <fill in: shot 7>.', '核心主体是<主体>，<镜头2画面>', '<低声台词><画面外的敲门声>', '"<sigh>" A calm bus stop.', '<fill in: something new>', '<subtitle text pending>', 'On-screen text: "<CTA 문구>"'].map(blankSpots));
  expect(r).toEqual([['주체', '사건', '구간 7 장면'], ['구간 2 장면', '주체'], [], [], ['내용'], [], ['클릭 유도 (CTA) 문구']]);
});
