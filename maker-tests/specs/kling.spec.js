import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockNetwork, passGate, openMaker, collectErrors, MAKER_FILE, SKILL_FILE, chooseShots } from './helpers.js';

/*
 * Kling 4.5 Preview (Higgsfield kling_4_5_preview) — 2026-12-22 사용자 결정.
 *  · 글쓰기: 공개된 공식 자료를 모은 skills/kling-4-5/PROMPT_GUIDE.en.md 전문. 장면마다 초와 카메라를 적는다 (다른 도구와 다르다)
 *  · 참고 영상을 받지 않는다 → 고른 카메라 구도는 camera-presets/words.json 의 설명으로 글에 적고, 표시만 지우고 보낸다
 *  · 참고 영상 · 참고 소리 · 노래 · 앞 편 이음은 까닭을 알리고 막는다 (말없이 빼지 않는다)
 * DeepSeek · 도우미는 가짜 응답으로만
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const GUIDE = read('skills', 'kling-4-5', 'PROMPT_GUIDE.en.md');
const WORDS = read('camera-presets', 'words.json');
const INDEX = JSON.parse(read('camera-presets', 'index.json'));
const WEB = 'http://localhost:5500/seedance-master-builder.html', HELPER = 'http://127.0.0.1:8766', CODE = 'K7M2Q9XA', KLING = 'kling_4_5_preview';
test.describe.configure({ timeout: 60000 });

const part = (n, seconds, body) => `=== Part ${n} ===\nSettings: ${seconds}s, 9:16\n${body}`;
const text = (cam = '', end = 12) => `[Overall Settings]
A ${end}-second live-action film, 9:16, at a rainy bus stop in Seoul at night. Minji, a Korean woman in her thirties, wears a grey coat.

[Sequence of Events]
0–5 s, wide shot: ${cam}The camera circles Minji slowly at waist height. She sits on the bench.
5–${end} s, close-up: a still camera. Minji says in Korean with a natural Seoul accent, softly: "오늘도 수고했어" The bus arrives.

[Audio]
Rain on the roof. No burned-in subtitles, clean frame.`;
const T1 = '[[CAMERA 1]] ';
const ORBIT = { scenes: [{ scene: '정류장에 혼자 앉은 민지', cameras: [{ id: 'CAM06-Orbit', why: '혼자인 느낌이 커져요' }, { id: 'SC04-CarInterior', why: '여러 컷' }, { id: 'CAM03-PushIn', why: '표정' }] }] };

async function open(page, { writes = [], camera = [ORBIT], version = 14, guide = true } = {}) {
  const seen = { camera: [], writes: [], checks: [], generate: [], costs: [] };
  await chooseShots(page);
  await blockNetwork(page);
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }); sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; });
  const nth = (list, i) => list[Math.min(i, list.length) - 1];
  const ai = async route => {
    const body = JSON.parse(route.request().postData() || '{}'), sys = String(body.messages[0].content || '');
    const send = c => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof c === 'string' ? c : JSON.stringify(c) } }] }) });
    if (sys.startsWith('너는 영상 프롬프트 메이커의 영상 기획 파트너다')) { seen.talk = sys; return send({ reply: '좋아요. 정류장 이야기로 갈게요.', suggestions: ['좋아'] }); }
    if (sys.startsWith('You help plan a short film')) { seen.camera.push(body); return send(nth(camera, seen.camera.length)); }
    if (sys.includes('=== CHECK PASS ===')) { seen.checks.push(body); return send(String(body.messages[1].content).split('DRAFT PROMPT TO CHECK:\n')[1]); }
    if (sys.startsWith(GUIDE.trim().slice(0, 200))) { seen.writes.push(body); return send(nth(writes, seen.writes.length)); }
    return send('{}');
  };
  await page.route('https://api.deepseek.com/**', ai);
  await page.route('**/deepseek/**', ai);
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request(), path = new URL(req.url()).pathname, paired = req.headers()['x-helper-token'] === CODE;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (path === '/pair-confirm') return ok({ code: CODE });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"x"}' });
    if (path === '/account') return ok({ signedIn: true, plan: 'team', credits: 500, usedToday: 1, dailyLimit: 30, account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true });
    if (path === '/list') return ok({ items: [] });
    if (path === '/cost') { seen.costs.push(Object.fromEntries(new URL(req.url()).searchParams)); return ok({ credits: 30 }); }
    if (path === '/generate') { seen.generate.push(JSON.parse(req.postData() || '{}')); return ok({ id: `job-${seen.generate.length}`, status: 'queued' }); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  const file = (url, body, type) => page.route(`http://localhost:5500/${url}`, r => (body ? r.fulfill({ status: 200, contentType: type, body }) : r.fulfill({ status: 404, body: '' })));
  await file('seedance-master-builder.html', readFileSync(MAKER_FILE, 'utf8'), 'text/html; charset=utf-8');
  await file('skills/kling-4-5/PROMPT_GUIDE.en.md', guide && GUIDE, 'text/markdown; charset=utf-8');
  await file('skills/happywan-pe/SKILL.en.md', readFileSync(SKILL_FILE, 'utf8'), 'text/markdown; charset=utf-8');
  await file('camera-presets/words.json', WORDS, 'application/json; charset=utf-8');
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE.toLowerCase());
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await page.click('#aiTabChat');
  return seen;
}
const idle = async page => { await page.waitForTimeout(150); await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 45000 }); };
async function finalize(page, say = '퇴근길 버스 정류장에서 민지가 혼잣말을 하는 12초 영상. 대사는 「오늘도 수고했어」') {
  await page.evaluate(id => { setMakerTool(id, { source: 'picker', persist: false }); AITabs.select('chat'); }, KLING);
  await page.fill('#aiChatInput', say);
  await page.click('#aiChatSendBtn'); await idle(page);
  await page.click('#aiChatFinalizeBtn'); await idle(page);
}
const press = async (page, cls) => { await page.locator('#camChatBox').locator(cls).click(); await idle(page); };
const shown = page => page.evaluate(() => lastPromptCn);

test('카메라 설명 137개가 구도 목록과 짝이 맞는다 · 출처와 라이선스', () => {
  const words = JSON.parse(WORDS);
  expect(words.cameras.map(c => c.id).sort()).toEqual(INDEX.presets.map(p => p.id).sort());
  for (const c of words.cameras) expect(c.camera.length, c.id).toBeGreaterThan(20);
  expect(words.licence).toContain('MIT');
  const readme = read('skills', 'kling-4-5', 'README.md');
  for (const w of ['공식 스킬이 아니다', '@klingai/plugin-global', '1.3.21', 'MIT', '2026-12-22']) expect(readme).toContain(w);
});

test('글로 시작: 안내 글 전문 + 카메라 설명을 주고, 초 · 카메라를 적게 한다 → 표시 없이 보이고 클립 없이 1080p 로 보낸다', async ({ page }) => {
  const errors = collectErrors(page);
  const seen = await open(page, { writes: [part(1, 12, text(T1))] });
  await finalize(page);
  expect(seen.talk).toContain('[Kling 4.5가 못 받는 것]');
  const ask = seen.camera[0].messages.map(m => m.content).join('\n');
  expect(ask).toContain('the video model receives no clip');
  expect(ask).not.toContain('SC04-CarInterior');                       // 여러 컷 구도는 권하지 않는다
  await expect(page.locator('#camChatBox .cam-cand[data-id="SC04-CarInterior"]')).toHaveCount(0);
  await press(page, '.cam-write');
  const rules = seen.writes[0].messages[0].content;
  expect(rules).toContain(GUIDE.trim().slice(0, 3000));
  expect(rules).toContain(JSON.parse(WORDS).cameras.find(c => c.id === 'CAM06-Orbit').camera);
  expect(rules).toContain('Write the seconds and the camera of every segment');
  expect(rules).not.toMatch(/Leave camera work|leave (?:the )?(?:camera|timing)/i);
  expect(rules).toContain('takes no reference video');
  expect(seen.writes).toHaveLength(1);                                 // 고칠 것이 없으면 다시 부르지 않는다
  expect(seen.checks[0].messages[0].content).toContain('8 Segments:');
  const copy = await shown(page);
  expect(copy).toBe(text());
  await expect(page.locator('#aiChatLog')).toContainText('글에 말로 적었어요');
  await expect(page.locator('#camChatBox')).toContainText('카메라 클립을 받지 않아요');
  await page.click('#hfMakeBtn');
  await expect(page.locator(`input[name="hfModel"][value="${KLING}"]`)).toBeChecked();
  await expect(page.locator('#hfRes')).toHaveValue('1080p');
  await expect(page.locator('#hfAudio')).toBeDisabled();
  await expect(page.locator('#hfDraftRow')).toBeHidden();
  await expect(page.locator('#hfPartsList .cam-row')).toContainText('클립은 붙이지 않아요');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect.poll(() => seen.generate.length).toBe(1);
  const sent = seen.generate[0];
  expect(sent).toMatchObject({ model: KLING, resolution: '1080p', draft: false, prompt: copy });
  expect(sent.refVideos || []).toHaveLength(0);
  expect(seen.costs.filter(q => q.model === KLING).every(q => !Number(q.videos))).toBe(true);
  expect(errors).toEqual([]);
});

test('구도를 바꾸면 글과 달라지므로 만들지 못하고, 다시 쓰면 풀린다', async ({ page }) => {
  const seen = await open(page, { writes: [part(1, 12, text(T1))] });
  await finalize(page);
  await press(page, '.cam-write');
  const pick = page.locator('#camChatBox .cam-row');
  await pick.locator('button:has-text("바꾸기")').click();
  await page.locator('#camPicker [data-id="CAM03-PushIn"] button:has-text("고르기"), #camPicker [data-id="CAM03-PushIn"] .cam-pick').first().click();
  await expect(page.locator('#camChatBox .cam-moved')).toContainText('다시 쓰기 전에는 만들 수 없어요');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText('글에 말로 적힌 구도');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.evaluate(() => { document.getElementById('hfConfirm').hidden = true; });
  await press(page, '.cam-rewrite');
  expect(seen.writes[1].messages[0].content).toContain(JSON.parse(WORDS).cameras.find(c => c.id === 'CAM03-PushIn').camera);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfGo')).toBeEnabled();
});

test('시간 토막이 비거나 카메라 표시가 빠지면 까닭을 주고 다시 쓰게 한다 · NOTE TO USER 는 글에 넣지 않는다', async ({ page }) => {
  const seen = await open(page, { writes: [part(1, 12, text('').replace('5–12 s', '6–12 s')), `${part(1, 12, text(T1))}\nNOTE TO USER: The line fits.`] });
  await finalize(page);
  await press(page, '.cam-write');
  const again = JSON.stringify(seen.writes[1].messages);
  expect(again).toContain('5 is followed by 6');
  expect(again).toContain('[[CAMERA 1]] is missing');
  expect(await shown(page)).toBe(text());
});

test('안내 글을 못 읽으면 쓰지 않고 알린다', async ({ page }) => {
  const seen = await open(page, { writes: [part(1, 12, text())], guide: false, camera: [{ scenes: [], none: '없음' }] });
  await finalize(page);
  await press(page, '.cam-none');
  expect(seen.writes).toHaveLength(0);
  await expect(page.locator('#aiChatLog')).toContainText('Kling 4.5 글쓰기 안내 파일(skills/kling-4-5/PROMPT_GUIDE.en.md)을 불러오지 못해');
});

test('옛 도우미(13판)는 Kling 을 고르지 못한다', async ({ page }) => {
  await open(page, { version: 13 });
  await page.evaluate(() => { setMakerTool('kling_4_5_preview', { source: 'picker', persist: false }); applySelection({ axes: BUILTIN_PRESETS.find(i => i.id === 'drama').basic }); });
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator(`input[name="hfModel"][value="${KLING}"]`)).toBeDisabled();
  await expect(page.locator('#hfModelKling small')).toContainText('PC 도우미를 새 판으로 설치하면');
});

test('한 편 글: Kling 형식 · 노래를 넣지 않고 알림 · 자막 없음 줄 · 사진 이름은 보낼 때 <<<image_N>>>, 첫·끝 장면이면 말로', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  const r = await page.evaluate(() => {
    setMakerTool('kling_4_5_preview', { source: 'picker', persist: false });
    const preset = BUILTIN_PRESETS.find(i => i.id === 'kdrama'), fields = {}; AI_CONTENT_FIELDS.forEach(f => { fields[f] = ''; });
    Object.assign(fields, { subject: 'a young Korean couple', event: 'a quiet argument', scene: 'a small kitchen on a rainy night' });
    const args = { axes: { ...preset.full, duration: ['15s'], textgen: [] }, content: fields, timeline: [{ scene: 'Minsu looks up at the door', dialog: '너 언제 놨어?', speaker: 'Minsu', delivery: 'low and flat; slow', cam: 'slow push in on Minsu', narration: false, light: 'warm lamp light', sfx: '{door creak}', hands: '' }] };
    applyAIComposition(args); applyAIComposition(args); renderPrompt();
    const plain = lastPromptCn, chip = document.getElementById('formatChip').textContent;
    setMakerSongPart({ seconds: 15, from: 0, to: 15, lyrics: [], timed: false, part: 1, parts: 1 }); renderPrompt();
    return { plain, chip, song: lastPromptCn, rules: window.SeedanceToolGuideRules('kling_4_5_preview'), limits: window.SeedanceRefLimits.kling_4_5_preview, body: document.body.textContent };
  });
  expect(r.chip).toBe('✍️ Kling 4.5 형식');
  expect(r.plain).toContain('Minsu says in Korean, low and flat, slow: "너 언제 놨어?"');
  expect(r.plain).toContain('No burned-in subtitles, clean frame.');
  expect(r.song).not.toContain('@Audio');
  expect(r.body).toContain('Kling 4.5는 노래를 받지 않아 노래 줄을 넣지 않았어요');
  expect(r.rules).toMatch(/^\[Kling 4\.5 공식 가이드대로 기획\]/);
  expect([r.limits.video.count, r.limits.audio.count]).toEqual([0, 0]);
  const html = readFileSync(MAKER_FILE, 'utf8');
  const src = html.slice(html.indexOf('function adaptPrompt(modelId, text, frames)'), html.indexOf('const sendsFrames'));
  const adapt = new Function('modelSpec', `${src}; return adaptPrompt;`)(() => ({ imageTags: true }));
  expect(adapt(KLING, '@Image1 defines Mina. @Image12 is the cup.')).toBe('<<<image_1>>> defines Mina. <<<image_12>>> is the cup.');
  expect(adapt(KLING, 'The clip opens directly on @Image1 and ends on @Image2.', true)).toBe('The clip opens directly on the first frame and ends on the last frame.');
  expect(errors).toEqual([]);
});

test('참고 영상 칸: Kling 이면 받지 않는다고 알리고 붙이지 않는다', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => { setMakerTool('kling_4_5_preview', { source: 'picker', persist: false }); applySelection({ axes: BUILTIN_PRESETS.find(i => i.id === 'drama').basic }); });
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.setInputFiles('#rvFormBox .rv-file', { name: 'a.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(200) });
  await expect(page.locator('#rvFormBox .rv-note')).toContainText('Kling 4.5는 참고 영상을 받지 않아요');
  expect(await page.evaluate(() => window.SeedanceRefVideos.count())).toBe(0);
});

test('시간 토막 읽기: 표시 · 목록 꼴 · 0:05 꼴을 받고, 「2–3 seconds later」는 토막이 아니다', async ({ page }) => {
  await openMaker(page);
  const gaps = await page.evaluate(() => {
    const gap = window.SeedanceChatSkill.__test.segments, body = (a, b) => `[Sequence of Events]\n${a}\n${b}\n[Audio]\nRain.`;
    return [body('[[CAMERA 1]] 0–5 s, wide shot: a', '5–12 s: b'), body('### 0–5 s', '**5–12 s**: b'), body('1. 0–5 s: a', '2. 5–12 s: b'), body('[0–5 s] a', '[5–12 s] b'), body('0:00–0:05, wide: a', '0:05–0:12: b'),
      body('0–12 s, wide: a', '2–3 seconds later he turns.'), body('0–5 s: a', '6–12 s: b'), body('0–5 s: a', '5–10 s: b')].map(text => gap(text, 12));
  });
  expect(gaps).toEqual(['', '', '', '', '', '', '5 is followed by 6', 'it ends at 10, but the part is 12 seconds long']);
});

test('한 편 글: 참고 자료 축의 목소리 줄(@Audio1)을 넣지 않고 붉은 메모로 알린다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    setMakerTool('kling_4_5_preview', { source: 'picker', persist: false });
    applySelection({ axes: { ...BUILTIN_PRESETS.find(i => i.id === 'drama').basic, task: ['r2v'], refmat: ['imgface', 'audiovoice'] } }); renderPrompt();
    const kling = lastPromptCn, page = document.body.textContent;
    setMakerTool('muse_video_2_0', { source: 'picker', persist: false }); renderPrompt();
    return { kling, page, muse: lastPromptCn };
  });
  expect(r.kling).toMatch(/^Overview: /);
  expect(r.kling).not.toMatch(/@Audio|@Video/);
  expect(r.page).toContain('Kling 4.5는 참고 영상과 참고 소리를 받지 않아 그 줄');
  expect(r.muse).toContain('@Audio1');   // 다른 도구는 그대로
});

test('글로 시작: 붙여 둔 노래는 영상에 들어가지 않는다고 AI 와 사용자에게 알린다', async ({ page }) => {
  const seen = await open(page, { writes: [part(1, 12, text())], camera: [{ scenes: [], none: '없음' }] });
  await finalize(page);   // 대화를 시작한 뒤에 노래를 붙인다
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'video', title: '노을 산책', seconds: 60, file: new File(['x'], 'a.mp3') } })));
  await expect(page.locator('#aiChatLog')).toContainText('Kling 4.5는 노래를 받지 않아 영상에 들어가지 않아요');
  await press(page, '.cam-none');
  const ask = seen.writes[0].messages[1].content;
  expect(ask).toContain('this song will NOT be in the video');
  expect(ask).not.toContain("the maker adds it as the film's music");
  await expect(page.locator('#aiChatLog')).toContainText('붙여 두신 노래: Kling 4.5가 받지 않아');
});

test('구도 기록이 지워진 뒤 빼도 다시 쓰기 전에는 만들지 못한다', async ({ page }) => {
  await open(page, { writes: [part(1, 12, text(T1))] });
  await finalize(page);
  await press(page, '.cam-write');
  await page.evaluate(() => { localStorage.removeItem('seedanceCameraPicks'); window.dispatchEvent(new CustomEvent('seedance:camera-changed')); });
  const problem = () => page.evaluate(() => { const p = window.SeedanceVideoPlan().parts[0]; return window.SeedanceCameraPresets.problem(p, { model: 'kling_4_5_preview' }); });
  expect(await problem()).toBe('');
  await page.evaluate(() => { const p = window.SeedanceVideoPlan().parts[0], all = { [p.batch]: { tool: p.tool, t: Date.now(), cams: [{ tag: 1, scene: '', id: null, written: '?', why: '', by: 'user' }] } }; localStorage.setItem('seedanceCameraPicks', JSON.stringify(all)); });
  expect(await problem()).toContain('글에 말로 적힌 구도를 바꾸거나 뺐어요');
});
