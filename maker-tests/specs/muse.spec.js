import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMaker, blockNetwork, passGate, collectErrors, MAKER_FILE, writeStoryBeforeMake } from './helpers.js';

test.beforeEach(({ page }) => writeStoryBeforeMake(page));   // 빈 양식으로는 만들 수 없다

/*
 * Muse Video 2 (Higgsfield muse_video_2_0) — 2026-12-20 추가.
 * 근거: Meta 공식 안내 https://dev.meta.ai/docs/muse-video · https://dev.meta.ai/docs/skills/muse-video-2-guide.md
 *       Higgsfield https://higgsfield.ai/blog/muse-2-0-on-higgsfield · https://higgsfield.ai/guides/muse-video-2
 *  · 글: 영어 (Overview → Reference Mapping → Overall Setup → Shots 차례는 Happy Wan 영어와 같다 — 만들기 창·이어 만들기가 그 머리를 읽는다)
 *  · 대사: 「Name says in Korean, 말투: "…".」 (Meta: 말하는 사람 + 따옴표 · 뜻풀이와 대괄호 없음) · 소리: 「Sound: ….」
 *  · 만들기 창: 4~30초 · 720p 고정 · 소리 늘 켜짐 · 참조 사진 20장 · 참고 영상 5개(한 개 4초 이상 · 모두 30초) · 참고 소리 5개(노래 포함)
 * 실제 도우미·Higgsfield·DeepSeek 는 부르지 않는다 (가짜 응답) — 생성 크레딧을 쓰지 않는다
 */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const MUSE = 'muse_video_2_0';

const ROWS = [
  { scene: 'Minsu sits at the kitchen table and looks up at the door', dialog: '너 언제 놨어?', speaker: 'Minsu', delivery: 'low and flat; suspicious; slow; quiet', cam: 'slow push in on Minsu, from a medium shot to a close-up', narration: false, light: 'warm lamp light', sfx: '{door creak}', hands: '' },
  { scene: 'Jiyoung stands in the doorway holding a wet umbrella', dialog: '아까부터.', speaker: 'Jiyoung', delivery: 'calm; a little tired; normal pace; soft', cam: 'static medium shot of Jiyoung', narration: false, light: 'cold hallway light', sfx: '', hands: '' },
  { scene: 'Rain runs down the kitchen window', dialog: '그날 밤이 마지막이었다.', speaker: '', delivery: 'restrained; looking back; slow; low', cam: 'locked-off wide shot of the window', narration: true, light: 'blue night light', sfx: '', hands: '' }
];

/* 메이커에 구성을 올리고 고른 도구로 쓴 글 */
async function compose(page, { tool = MUSE, part = null, song = null, seconds = 15, axes = {}, content = {}, timeline = ROWS } = {}) {
  return page.evaluate(([toolId, partInfo, songPart, sec, moreAxes, moreContent, rows]) => {
    setMakerTool(toolId, { source: 'picker', persist: false });
    const preset = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const fields = {}; AI_CONTENT_FIELDS.forEach(f => { fields[f] = ''; });
    Object.assign(fields, { subject: 'a young Korean couple', event: 'a quiet argument in the kitchen at night', scene: 'a small apartment kitchen on a rainy night' }, moreContent);
    const args = { axes: Object.assign({}, preset.full, { duration: ['15s'] }, moreAxes), content: fields, timeline: rows };
    applyAIComposition(args); applyAIComposition(args);
    if (sec !== 15) setMakerDurationSeconds(sec);
    if (partInfo) setMakerPartInfo(partInfo);
    if (songPart) setMakerSongPart(songPart);
    renderPrompt();
    return { text: lastPromptCn, tool: lastPromptTool, chip: (document.getElementById('formatChip') || {}).textContent || '' };
  }, [tool, part, song, seconds, axes, content, timeline]);
}
const outsideQuotes = text => text.replace(/"[^"\n]*"/g, '""');

test('Muse 글: 영어 차례 · 대사는 「says in Korean, 말투:」 · 뜻풀이·대괄호 없음 · 소리는 Sound 문장 · 나레이터는 입을 닫은 목소리', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  const { text, tool, chip } = await compose(page);
  expect(tool).toBe(MUSE);
  expect(chip).toBe('✍️ Muse Video 2 형식');
  const lines = text.split('\n');
  const order = ['Overview: ', 'Overall Setup', 'Scene: ', 'Subject: ', 'Global controls: ', 'Shots', 'Shot 1 (0:00–'].map(head => lines.findIndex(line => line.startsWith(head)));
  expect(order.every(i => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(outsideQuotes(text)).not.toMatch(/[㐀-鿿가-힣（）；：，。「」［］]/);
  expect(text).toContain('Minsu says in Korean, low and flat, suspicious, slow, quiet: "너 언제 놨어?".');
  expect(text).toContain('Jiyoung says in Korean, calm, a little tired, normal pace, soft: "아까부터.".');
  expect(text).toContain('An unseen narrator says in Korean, restrained, looking back, slow, low, as a voice-over with every mouth on screen closed: "그날 밤이 마지막이었다.".');
  expect(text).toContain('Sound: door creak.');
  expect(text).not.toMatch(/\(Korean\)|\[[^\]]*\]|\{|Voiceover \(VO/);   // Happy Wan 모양(언어 괄호 · 말투 대괄호 · 효과음 중괄호)이 남지 않는다
  expect(errors).toEqual([]);
});

test('Muse 글: 화풍 유행어(cinematic · film grain · 50mm …)는 적지 않고 메모로 알린다 (Higgsfield 블로그) · 편 글에 「part X of Y」를 넣지 않는다', async ({ page }) => {
  await openMaker(page);
  const { text } = await compose(page, { content: { aesthetic: 'cinematic, film grain, warm practical light, 50mm lens' } });
  expect(text).toMatch(/^Aesthetics: warm practical light\.$/m);
  expect(text).not.toMatch(/cinematic|film grain|50mm/i);
  const parted = await compose(page, { part: { part: 1, parts: 2 } });
  expect(parted.text).not.toContain('This is part 1 of 2');
});

test('Muse 글: 첫·끝 장면은 「opens directly on @Image1 and ends on @Image2」 · 대사 없음은 「No speech」 · 한 컷 20초 이상은 「One continuous shot, no cuts」', async ({ page }) => {
  await openMaker(page);
  const frames = await compose(page, { axes: { task: ['fl'] } });
  expect(frames.text).toContain('The clip opens directly on @Image1 and ends on @Image2.');
  expect(frames.text).not.toContain('is the first frame');
  const mute = await compose(page, { axes: { lang: ['none'] }, timeline: ROWS.map(row => Object.assign({}, row, { dialog: '', speaker: '', delivery: '', narration: false })) });
  expect(mute.text).toMatch(/\bNo speech\b/);
  const long = await compose(page, { seconds: 25, timeline: [Object.assign({}, ROWS[0], { dialog: '', speaker: '', delivery: '' })] });
  expect(long.text).toContain('One continuous shot, no cuts.');
});

test('Muse 글: 노래를 붙이면 끝줄에 「Copy the audio from @Audio1 exactly without any changes.」 (Meta 가이드 — 따로 끝줄)', async ({ page }) => {
  await openMaker(page);
  const { text } = await compose(page, { song: { seconds: 15, from: 12, to: 27, lyrics: ['노을 진 거리', '', '너를 기다려'], timed: true, part: 1, parts: 1 } });
  const rows = text.trim().split('\n');
  expect(rows[rows.length - 1]).toBe('Copy the audio from @Audio1 exactly without any changes.');
  expect(text).toMatch(/^@Audio1: /m);
  expect(text).not.toContain('Lyrics of @Audio1 here');   // Happy Wan 의 가사 줄 모양이 아니다
});

test('Happy Wan 글은 그대로 (Muse 를 더해도 Happy Wan 의 대사 모양 · 효과음 중괄호가 바뀌지 않는다)', async ({ page }) => {
  await openMaker(page);
  const { text, tool } = await compose(page, { tool: 'happy_wan' });
  expect(tool).toBe('happy_wan');
  expect(text).toContain('Minsu (Korean) [low and flat; suspicious; slow; quiet; speaking]: "너 언제 놨어?"');
  expect(text).toContain('{door creak}');
  expect(text).not.toContain('says in Korean');
});

test('기획 규칙: Muse 를 고르면 DeepSeek 에 Muse 공식 가이드 규칙을 보낸다 (Happy Wan 규칙과 다르다) · 안내 탭에 Muse 원문 링크', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const muse = window.SeedanceToolGuideRules('muse_video_2_0'), wan = window.SeedanceToolGuideRules('happy_wan');
    return { muse, wan, lang: composeLang('muse_video_2_0') };
  });
  expect(r.muse).toMatch(/^\[Muse Video 2 공식 가이드대로 기획\]/);
  expect(r.muse).not.toBe(r.wan);
  expect(r.muse).toContain('참고 영상 5개(한 개 4초 이상, 모두 30초까지)');
  expect(r.muse).toContain('says in Korean');
  expect(r.lang).toBe('en');
  await page.click('#hdTool'); await page.click('#toolPicker .tp-btn[data-tool="muse_video_2_0"]');
  await page.click('#hdMenu'); await page.click('#hdMenuPanel [data-hd=guide]');
  const dlg = page.locator('#toolGuide');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.tg-tab').first()).toHaveAttribute('data-tool', 'muse_video_2_0');   // 고른 도구 칸이 먼저
  const hrefs = await dlg.locator('.tg-body a').evaluateAll(as => as.map(a => a.getAttribute('href')));
  expect(hrefs).toEqual(expect.arrayContaining(['https://dev.meta.ai/docs/muse-video', 'https://dev.meta.ai/docs/skills/muse-video-2-guide.md']));
});

test('Muse 로 쓰면 이야기 글 상자가 없다 (이야기 중심 쓰기는 Happy Wan 만)', async ({ page }) => {
  await openMaker(page, { story: true });
  await compose(page);
  expect(await page.evaluate(() => { try { return window.SeedanceStory ? window.SeedanceStory.supported(lastPromptFacts) && window.SeedanceStory.active() : false; } catch (e) { return false; } })).toBe(false);
});

test('목소리 바꾸기: Muse 글의 대사 · 소리를 읽는다 (who 에서 「speaks with the voice of @AudioN」 · 「inner voice」 · 「unseen」을 뗀다)', async ({ page }) => {
  await openMaker(page);
  const html = readFileSync(MAKER_FILE, 'utf8');
  const code = html.slice(html.indexOf('function parseLinesEn(shot)'), html.indexOf('function parseShots(prompt, duration)'));
  const text = ' Minsu speaks with the voice of @Audio2 and says in Korean, quietly: "괜찮아?". Subtitle at the bottom of the screen: "Are you ok?". Sound: a cup clinks, rain on the window. Jiwoo\'s inner voice says in Korean, as a voice-over while Jiwoo\'s mouth stays closed: "거짓말." An unseen narrator says in Korean, as a voice-over with every mouth on screen closed: "그날 밤." Mina sings with the original vocals of @Audio1, in Korean: "라라".';
  const r = await page.evaluate(([src, shot]) => {
    const moodOf = () => '', moodOfSay = () => 'normal pace';   // eslint-disable-line no-unused-vars
    const parse = new Function('moodOf', 'moodOfSay', `${src}; return parseLinesEn;`)(moodOf, moodOfSay);
    return parse({ text: shot });
  }, [code, text]);
  expect(r.lines.map(line => `${line.who}:${line.say}`)).toEqual(['Minsu:괜찮아?', 'Jiwoo:거짓말.', 'Narrator:그날 밤.']);
  expect(r.sfx).toEqual(['a cup clinks, rain on the window']);
});

/* ---------- 만들기 창 ---------- */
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
async function fakeHelper(page, { version = 12 } = {}) {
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
    if (path === '/cost') { const q = Object.fromEntries(new URL(req.url()).searchParams); sent.costs.push(q); return ok({ credits: q.model === MUSE ? Number(q.duration) : 10 }); }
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
async function useMuseDrama(page) {
  await page.evaluate(() => {
    setMakerTool('muse_video_2_0', { source: 'picker', persist: false });
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama');
    applySelection({ axes: pr.basic });
  });
  await page.click('#outGatePeek');
}

test('만들기 창: 옛 도우미(11판)는 Muse 를 고르지 못한다 — 새 판을 설치하라고 알린다', async ({ page }) => {
  await openWebMaker(page, () => fakeHelper(page, { version: 11 }));
  await pair(page);
  await useMuseDrama(page);
  await page.click('#hfMakeBtn');
  await expect(page.locator(`input[name="hfModel"][value="${MUSE}"]`)).toBeDisabled();
  await expect(page.locator('#hfModelMuse')).toHaveClass(/off/);
  await expect(page.locator('#hfModelMuse small')).toContainText('PC 도우미를 새 판으로 설치하면');
});

test('만들기 창: Muse — 쓴 도구라 먼저 골라지고, 720p 고정 · 소리 켠 채 잠금 · 초안 없음 · 30초까지, 보낼 때 model 과 720p', async ({ page }) => {
  const errors = collectErrors(page);
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useMuseDrama(page);
  await page.click('#hfMakeBtn');
  await expect(page.locator(`input[name="hfModel"][value="${MUSE}"]`)).toBeChecked();
  await expect(page.locator('#hfRetool')).toBeHidden();   // 같은 도구로 쓴 글 — 다시 쓸까요? 를 묻지 않는다
  await expect(page.locator('#hfRes')).toBeDisabled();
  await expect(page.locator('#hfRes')).toHaveValue('720p');
  await expect(page.locator('#hfAudio')).toBeChecked();
  await expect(page.locator('#hfAudio')).toBeDisabled();
  await expect(page.locator('#hfDraftRow')).toBeHidden();
  await expect(page.locator('#hfDur option[value="45"]')).toHaveAttribute('disabled', '');
  await expect(page.locator('#hfModelMuse small')).toContainText('720p 고정');
  await expect(page.locator('#hfCostMuse')).toContainText('크레딧');
  const museCost = sent.costs.find(q => q.model === MUSE);
  expect(museCost.resolution).toBe('720p');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.model).toBe(MUSE);
  expect(sent.generate.body.resolution).toBe('720p');
  expect(sent.generate.body.draft).toBe(false);
  expect(sent.generate.body.prompt).toMatch(/^Overview: /);
  expect(errors).toEqual([]);
});

test('만들기 창: Muse 에서 Happy Wan 으로 바꾸면 해상도 1080p 선택지 하나 · 소리 칸이 다시 풀리고 사용자가 고른 값으로 돌아간다', async ({ page }) => {
  await openWebMaker(page, () => fakeHelper(page));
  await pair(page);
  await useMuseDrama(page);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfAudio')).toBeDisabled();
  await page.click('.hf-model:has(input[value="happy_wan"])');
  await expect(page.locator('#hfRes')).toBeEnabled();
  await expect(page.locator('#hfRes option')).toHaveCount(1);
  await expect(page.locator('#hfRes')).toHaveValue('1080p');
  await expect(page.locator('#hfAudio')).toBeEnabled();
  await page.uncheck('#hfAudio');
  await page.click('.hf-model:has(input[value="muse_video_2_0"])');
  await expect(page.locator('#hfAudio')).toBeChecked();   // Muse 는 늘 켜짐
  await page.click('.hf-model:has(input[value="happy_wan"])');
  await expect(page.locator('#hfAudio')).not.toBeChecked();   // 돌아오면 끈 그대로
});

test('만들기 창: Muse 는 참조 사진 20장까지 · Muse 프롬프트는 32,000자까지 (넘으면 막는다)', async ({ page }) => {
  await openWebMaker(page, () => fakeHelper(page));
  await pair(page);
  await useMuseDrama(page);
  await page.click('#hfMakeBtn');
  await expect(page.locator(`input[name="hfModel"][value="${MUSE}"]`)).toBeChecked();
  const html = readFileSync(MAKER_FILE, 'utf8');
  expect(html).toContain("({ happy_wan: 50, magi_2: 10, muse_video_2_0: 20, kling_4_5_preview: 10 })[chosenModel()]");
  await page.evaluate(() => { const dlg = document.getElementById('hfConfirm'); dlg.dataset.prompt = `Overview: ${'a'.repeat(32001)}`; });
  await page.click('.hf-model:has(input[value="happy_wan"])');
  await page.click('.hf-model:has(input[value="muse_video_2_0"])');
  await expect(page.locator('#hfWarn')).toContainText('Muse Video 2는 32,000자까지라 만들 수 없어요');
  await expect(page.locator('#hfGo')).toBeDisabled();
});

/* ---------- 참고 영상 · 소리 (Muse 한도) ---------- */
function fakeMp4(seconds, pad = 64) {
  const ftyp = Buffer.from('00000014667479706d703432000000006d703432', 'hex');
  const mvhd = Buffer.alloc(108);
  mvhd.writeUInt32BE(108, 0); mvhd.write('mvhd', 4, 'latin1');
  mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(Math.round(seconds * 1000), 24);
  const moov = Buffer.concat([Buffer.alloc(8), mvhd]);
  moov.writeUInt32BE(moov.length, 0); moov.write('moov', 4, 'latin1');
  return Buffer.concat([ftyp, moov, Buffer.alloc(pad)]);
}
const mp4File = (name, seconds) => ({ name, mimeType: 'video/mp4', buffer: fakeMp4(seconds) });

test('참고 영상: Muse 로 쓰면 한 개 4초 이상 · 영어 @Video 줄 · 보낼 때 Muse 한도(5개 · 앞 편 영상까지 30초), Happy Wan 한도는 그대로', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  await page.evaluate(() => { setMakerTool('muse_video_2_0', { source: 'picker', persist: false }); const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.setInputFiles('#rvFormBox .rv-file', mp4File('short.mp4', 3));
  await expect(page.locator('#rvFormBox .rv-note')).toContainText('한 개 4~30초여야 해요 (Muse Video 2 한계)');
  await page.setInputFiles('#rvFormBox .rv-file', [mp4File('a.mp4', 8), mp4File('b.mp4', 8), mp4File('c.mp4', 8)]);
  await expect(page.locator('#rvFormBox .rv-tag').first()).toHaveText('@Video1');
  await expect(page.locator('#rvFormBox .rv-sub').first()).toContainText('/ 30초 — Muse Video 2 글에 @Video 줄로');
  await expect.poll(() => page.evaluate(() => { renderPrompt(); return lastPromptCn; })).toContain('\nReference Mapping\n@Video1: ');
  const r = await page.evaluate(() => {
    const text = lastPromptCn, rv = window.SeedanceRefVideos;
    return { need: rv.need(text), muse: rv.check(text, 0, undefined, 'muse_video_2_0'), musePrev: rv.check(text, 15, undefined, 'muse_video_2_0'), wanPrev: rv.check(text, 15, undefined, 'happy_wan') };
  });
  expect(r.need).toBe(3);
  expect(r.muse).toBe('');
  expect(r.musePrev).toContain('Muse Video 2는 합쳐서 30초까지예요');   // 8×3 + 앞 편 15초 = 39초
  expect(r.wanPrev).toBe('');                                          // Happy Wan 은 45초까지
  expect(errors).toEqual([]);
});

test('참고 소리: Muse 는 노래까지 5개 (Happy Wan 은 10개 · 45초)', async ({ page }) => {
  await openMaker(page);
  const html = readFileSync(MAKER_FILE, 'utf8');
  /* 소리 파일을 브라우저에서 풀어야 붙는다(OfflineAudioContext) — 한도 표와 점검 글을 본다 */
  expect(await page.evaluate(() => [window.SeedanceRefLimits.muse_video_2_0.audio, window.SeedanceRefLimits.happy_wan.audio])).toEqual([
    { name: 'Muse Video 2', is: 'Muse Video 2는', count: 5, min: 0, max: Infinity, total: Infinity },
    { name: 'Happy Wan', is: 'Happy Wan은', count: 10, min: 2, max: 45, total: 45 }
  ]);
  expect(html).toContain("return refAudios().check(parts && songAttached() ? Math.max(0, ...pickedParts().map(part => part.seconds)) : 0, model);");
});
