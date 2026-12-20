import { test, expect } from '@playwright/test';
import { blockNetwork, collectErrors, openMaker, writeVariant, passGate, MAKER_URL } from './helpers.js';

/* 📎 영상·음악 첨부 (2026-12-10 팀 제보: 「음악란에는 파일 첨부가 안 되고, 영상란은 사진만 된다」)
   대화하는 AI(DeepSeek)는 글·사진만 받는다 — 영상·음악은 독립 스크립트(SeedanceMedia)가 Gemini로 보고 듣고 적은 글을 메시지에 붙인다.
   진짜 DeepSeek·Gemini·중계 서버는 부르지 않는다 (가짜 응답) */
const FAKE_DS_KEY = 'sk-test-0000-fake-key';
const FAKE_GEMINI_KEY = 'AIzaFAKEfakeFAKEfakeFAKEfake0000';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const GEMINI = 'https://generativelanguage.googleapis.com/**';

const VIDEO_SEEN = { summary: '할머니가 부엌에서 된장찌개를 끓이는 15초 영상', look: '9:16 · 실사 · 따뜻한 노란빛', subjects: '70대 할머니, 회색 단발, 꽃무늬 앞치마', cuts: [{ t: '0:00~0:05', scene: '뚝배기에 된장을 푼다', camera: '클로즈업' }, { t: '0:05~0:15', scene: '맛을 보고 웃는다', camera: '미디엄, 느린 푸시인' }], speech: '역시 이 맛이야', sound: '보글보글 끓는 소리', last: '할머니가 국자를 들고 카메라를 보며 웃는다' };
const SONG_HEARD = { type: 'song', summary: '잔잔한 어쿠스틱 발라드', music: 'acoustic ballad · warm · 72 BPM · major key · acoustic guitar, piano', voice: '여성, 부드럽고 따뜻한 음색', structure: '0:00 전주 / 0:08 1절 / 0:30 후렴 / 0:50 끝', lyrics: '[Verse]\n노을 진 거리를 걸어요', notes: '후렴에서 현악이 더해진다' };
const geminiReply = object => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(object) }] } }] }) });
const deepSeekReply = object => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(object) } }] }) });
const fakeVideo = { name: '된장찌개_1편.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a real video, only bytes for the test') };
const fakeMp3 = { name: '어제 만든 노래.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not a real mp3') };
/* 브라우저가 풀 수 있는 진짜 WAV (1초, 8kHz 모노) */
function makeWav(seconds = 1, rate = 8000) {
  const count = seconds * rate;
  const buf = Buffer.alloc(44 + count * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + count * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) buf.writeInt16LE(Math.round(Math.sin(i / rate * 2 * Math.PI * 220) * 8000), 44 + i * 2);
  return buf;
}
const realWav = { name: '노을 산책.wav', mimeType: 'audio/wav', buffer: makeWav(1) };

/* 내 키 로그인 + Gemini 키 */
async function openWithKeys(page, replies) {
  await openMaker(page);
  const st = { gemini: [], chats: [] };
  await page.route(GEMINI, async route => {
    const request = route.request();
    const body = request.postData() || '';
    st.gemini.push({ url: request.url(), header: request.headers()['x-goog-api-key'], body });
    await route.fulfill(geminiReply(body.includes('"mimeType":"video') ? VIDEO_SEEN : SONG_HEARD));
  });
  await page.route('https://api.deepseek.com/**', async route => {
    st.chats.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill(deepSeekReply(replies[Math.min(st.chats.length, replies.length) - 1]));
  });
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  return st;
}
const lastUser = body => { const m = body.messages[body.messages.length - 1]; return typeof m.content === 'string' ? m.content : m.content.map(part => part.text || '').join(''); };

test('대화 탭: 영상 파일을 첨부하면 Gemini가 본 내용이 칩으로 붙고, 보내면 그 글이 DeepSeek에 함께 간다 (새로 고쳐도 남는다)', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openWithKeys(page, [{ reply: '첨부한 1편을 봤어요. 할머니가 웃는 장면에서 2편을 이어 갈게요.', suggestions: [] }]);
  await page.click('#aiTabChat');
  await expect(page.locator('#aiChatFile')).toHaveAttribute('accept', /video\/\*/);
  await page.setInputFiles('#aiChatFile', fakeVideo);
  const chip = page.locator('#aiChatAttachList .ai-media-chip');
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText('된장찌개_1편.mp4');
  await expect(page.locator('#aiStatus')).toContainText('읽었어요');
  /* Gemini: 키는 헤더로만, 영상은 요청에 담겨 간다 */
  expect(st.gemini).toHaveLength(1);
  expect(st.gemini[0].header).toBe(FAKE_GEMINI_KEY);
  expect(st.gemini[0].url).not.toContain(FAKE_GEMINI_KEY);
  expect(st.gemini[0].body).toContain('"mimeType":"video/mp4"');
  expect(await page.evaluate(() => AITabs.isBusy())).toBe(false);
  await page.fill('#aiChatInput', '이 영상에 이어지는 2편을 만들고 싶어');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('2편을 이어 갈게요');
  /* DeepSeek가 받은 글: 첨부 블록 + 사용자 말. 사진 모델이 아니어도 간다 (글이므로) */
  const said = lastUser(st.chats[0]);
  expect(said).toContain('[첨부 영상 「된장찌개_1편.mp4」');
  expect(said).toContain('마지막 장면: 할머니가 국자를 들고 카메라를 보며 웃는다');
  expect(said).toContain('0:05~0:15 · 맛을 보고 웃는다 · 미디엄, 느린 푸시인');
  expect(said).toContain('이 영상에 이어지는 2편을 만들고 싶어');
  expect(st.chats[0].model).toBe('deepseek-flash');
  /* 보낸 뒤: 칩은 비고, 말풍선에서 AI가 받은 내용을 펼쳐 볼 수 있다 */
  await expect(chip).toHaveCount(0);
  const box = page.locator('#aiChatLog .ai-msg.user details.ai-media');
  await expect(box).toHaveCount(1);
  await expect(box.locator('summary')).toContainText('AI가 본 내용');
  await box.locator('summary').click();
  await expect(box.locator('.ai-media-text')).toContainText('역시 이 맛이야');
  /* 새로 고쳐도 첨부 글이 대화에 남는다 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabChat');
  await expect(page.locator('#aiChatLog .ai-msg.user details.ai-media summary')).toContainText('된장찌개_1편.mp4');
  expect(errors).toEqual([]);
});

test('대화 탭: 음악 파일 — 풀 수 있는 소리는 16kHz WAV로, 못 푸는 파일은 그대로 보낸다 · 글 없이 첨부만 보내도 된다', async ({ page }) => {
  const st = await openWithKeys(page, [{ reply: '노래를 들었어요.', suggestions: [] }]);
  await page.click('#aiTabChat');
  await page.setInputFiles('#aiChatFile', [realWav, fakeMp3]);
  await expect(page.locator('#aiChatAttachList .ai-media-chip')).toHaveCount(2);
  await expect(page.locator('#aiChatAttachList .ai-media-chip').first()).toContainText('노을 산책.wav · 0:01');
  expect(st.gemini).toHaveLength(2);
  expect(st.gemini[0].body).toContain('"mimeType":"audio/wav"');
  expect(st.gemini[1].body).toContain('"mimeType":"audio/mp3"');
  /* ✕ 로 하나 뺀다 */
  await page.locator('#aiChatAttachList .ai-media-del').last().click();
  await expect(page.locator('#aiChatAttachList .ai-media-chip')).toHaveCount(1);
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('노래를 들었어요');
  const said = lastUser(st.chats[0]);
  expect(said).toContain('[첨부 음악 「노을 산책.wav」 0:01');
  expect(said).toContain('가사·말:\n[Verse]\n노을 진 거리를 걸어요');
  expect(said).toContain('첨부한 파일을 참고해 줘.');
  expect(said).not.toContain('어제 만든 노래.mp3');
});

test('대화 탭: Gemini 연결이 없으면 영상·음악은 받지 않고 까닭을 알린다 — 사진 첨부는 그대로 · Gemini가 실패하면 잠금이 풀리고 키가 가려진다', async ({ page }) => {
  await openMaker(page);
  let calls = 0;
  await page.route(GEMINI, route => { calls++; return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: `API key not valid ${FAKE_GEMINI_KEY}` } }) }); });
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabChat');
  await page.setInputFiles('#aiChatFile', fakeVideo);
  await expect(page.locator('#aiStatus')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#aiStatus')).toContainText('다시 로그인해 주세요');
  await expect(page.locator('#aiChatAttachList .ai-media-chip')).toHaveCount(0);
  expect(calls).toBe(0);
  /* 사진은 그대로 */
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#aiChatFile', { name: 'a.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('#aiChatAttachList .ai-thumb')).toHaveCount(1);
  /* 키를 넣었는데 Gemini가 거절 */
  await page.fill('#upGeminiKey', FAKE_GEMINI_KEY);
  await page.setInputFiles('#aiChatFile', fakeVideo);
  await expect(page.locator('#aiStatus')).toContainText('HTTP 400');
  await expect(page.locator('#aiStatus')).not.toContainText(FAKE_GEMINI_KEY);
  await expect(page.locator('#aiChatAttachList .ai-media-chip')).toHaveCount(0);
  await expect(page.locator('#aiChatSendBtn')).toBeEnabled();
  expect(await page.evaluate(() => AITabs.isBusy())).toBe(false);
});

/* 비밀번호 로그인 (중계 서버 · Gemini 연결 있음) */
async function openWithPassword(page, replies) {
  await blockNetwork(page);
  const st = { gemini: [], chats: [] };
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.route(`${PROXY}/gemini/**`, async route => {
    const request = route.request();
    const body = request.postData() || '';
    st.gemini.push({ url: request.url(), header: request.headers()['x-goog-api-key'], body });
    await route.fulfill(geminiReply(body.includes('"mimeType":"video') ? VIDEO_SEEN : SONG_HEARD));
  });
  await page.route(`${PROXY}/deepseek/**`, async route => {
    st.chats.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill(deepSeekReply(replies[Math.min(st.chats.length, replies.length) - 1]));
  });
  await page.route(`${PROXY}/suno/**`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [] }) }));
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; });
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  return st;
}

test('음악 탭: 음악 파일을 첨부해 대화를 이어간다 — 중계 서버의 Gemini가 듣고, 그 글이 음악 도우미에게 간다 (수노에는 파일을 보내지 않는다)', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openWithPassword(page, [{ reply: '어제 곡을 들었어요. 같은 느낌으로 후렴만 더 힘 있게 정할게요 — 똑같은 곡이 아니라 같은 느낌의 새 곡이 돼요.', suggestions: [], ready: false, make: false }]);
  await page.click('#aiTabMusic');
  const btn = page.locator('#muAttachBtn');
  await expect(btn).toBeVisible();
  await expect(btn).toBeEnabled();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), btn.click()]);   // 단추가 파일 고르기를 연다
  await chooser.setFiles(realWav);
  const chip = page.locator('#muAttachList .ai-media-chip');
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText('노을 산책.wav');
  expect(st.gemini).toHaveLength(1);
  expect(st.gemini[0].url).toContain('/gemini/v1beta/models/gemini-3.8-flash:generateContent');
  expect(st.gemini[0].header).toBe(TOKEN);   // 서버에는 통행증만 (Gemini 키는 서버에 있다)
  expect(st.gemini[0].body).toContain('"mimeType":"audio/wav"');
  await page.fill('#muChatInput', '어제 만든 이 노래에서 후렴만 더 힘 있게 다시 만들고 싶어');
  await page.click('#muChatSendBtn');
  await expect(page.locator('#muChatLog .ai-msg.assistant').last()).toContainText('같은 느낌의 새 곡');
  const said = lastUser(st.chats[0]);
  expect(said).toContain('[첨부 음악 「노을 산책.wav」');
  expect(said).toContain('음악: acoustic ballad · warm · 72 BPM · major key · acoustic guitar, piano');
  expect(said).toContain('수노에는 파일을 보낼 수 없어');
  expect(said).toContain('후렴만 더 힘 있게 다시 만들고 싶어');
  await expect(chip).toHaveCount(0);
  await expect(page.locator('#muChatLog .ai-msg.user details.ai-media summary')).toContainText('AI가 들은 내용');
  /* 새 대화: 붙여 둔 첨부도 비운다 */
  await page.setInputFiles('#muFile', fakeVideo);
  await expect(chip).toHaveCount(1);
  await page.click('#muResetBtn');
  await expect(chip).toHaveCount(0);
  /* 사진은 음악 도우미가 쓸 수 없다 — 받지 않고 알린다 */
  await page.setInputFiles('#muFile', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(page.locator('#aiStatus')).toContainText('음악·영상 파일만');
  expect(errors).toEqual([]);
});

test('음악 탭 · 노래 영상 기획: 영상 파일을 첨부해 보내면 기획 대화에 그 내용이 간다', async ({ page }) => {
  const st = await openWithPassword(page, [{ reply: '노래를 읽었어요. 어떤 이야기로 할까요?', suggestions: [] }, { reply: '첨부한 영상의 할머니로 이어서 기획할게요.', suggestions: [] }]);
  await page.click('#aiTabMusic');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail: { id: 'song-1', title: '노을 산책', url: '', seconds: 60, lyrics: '[Verse]\n노을 진 거리', style: 'Korean ballad' } })));
  await expect(page.locator('#mvView')).toBeVisible();
  await expect(page.locator('#mvSendBtn')).toBeEnabled({ timeout: 15000 });
  await expect(page.locator('#mvFile')).toHaveAttribute('accept', /video\/\*/);
  const before = st.chats.length;
  await page.setInputFiles('#mvFile', fakeVideo);
  await expect(page.locator('#mvAttachList .ai-media-chip')).toContainText('된장찌개_1편.mp4');
  await page.fill('#mvInput', '이 영상의 할머니가 주인공이야');
  await page.click('#mvSendBtn');
  await expect(page.locator('#mvLog .ai-msg.user details.ai-media')).toHaveCount(1);
  await expect.poll(() => st.chats.length).toBeGreaterThan(before);
  const said = lastUser(st.chats[before]);
  expect(said).toContain('[첨부 영상 「된장찌개_1편.mp4」');
  expect(said).toContain('나오는 것: 70대 할머니, 회색 단발, 꽃무늬 앞치마');
  expect(said).toContain('이 영상의 할머니가 주인공이야');
  await expect(page.locator('#mvAttachList .ai-media-chip')).toHaveCount(0);
});

test('휴대폰 375px: 대화 탭·음악 탭의 첨부 단추가 44px 이상이고 눌리며, 붙인 칩의 ✕ 도 44px이다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const st = await openWithPassword(page, [{ reply: '들었어요.', suggestions: [], ready: false, make: false }]);
  const size = sel => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }, sel);
  for (const [tab, btn, list] of [['#aiTabChat', '#aiChatAttachBtn', '#aiChatAttachList'], ['#aiTabMusic', '#muAttachBtn', '#muAttachList']]) {
    await page.click(tab);
    await page.locator(btn).scrollIntoViewIfNeeded();
    const s = await size(btn);
    expect(s.w).toBeGreaterThanOrEqual(44);
    expect(s.h).toBeGreaterThanOrEqual(44);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(btn)]);   // 다른 것에 가려지지 않고 눌린다
    await chooser.setFiles(realWav);
    await expect(page.locator(`${list} .ai-media-chip`)).toHaveCount(1);
    const del = await size(`${list} .ai-media-del`);
    expect(del.w).toBeGreaterThanOrEqual(44);
    expect(del.h).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);   // 옆으로 넘치지 않는다
  }
  expect(st.gemini).toHaveLength(2);
});

test('격리: 영상·음악 첨부 스크립트가 고장 나도 대화·음악 탭은 그대로 동작하고, 첨부하면 까닭만 알린다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'media-broken', html => html.replace("const MODEL = 'gemini-3.8-flash';\nconst DIRECT", "throw new Error('고장 시험');\nconst MODEL = 'gemini-3.8-flash';\nconst DIRECT").replace("const MODEL = 'gemini-3.8-flash';\r\nconst DIRECT", "throw new Error('고장 시험');\r\nconst MODEL = 'gemini-3.8-flash';\r\nconst DIRECT"));
  await blockNetwork(page);
  const chats = [];
  await page.route('https://api.deepseek.com/**', async route => { chats.push(JSON.parse(route.request().postData() || '{}')); await route.fulfill(deepSeekReply({ reply: '좋아요.', suggestions: [] })); });
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  expect(await page.evaluate(() => typeof window.SeedanceMedia)).toBe('undefined');
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.click('#aiTabChat');
  await page.setInputFiles('#aiChatFile', fakeVideo);
  await expect(page.locator('#aiStatus')).toContainText('영상·음악 첨부 기능을 불러오지 못했어요');
  await page.fill('#aiChatInput', '비 오는 골목 15초 영상');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('좋아요');
  await page.click('#aiTabMusic');
  await page.setInputFiles('#muFile', realWav);
  await expect(page.locator('#aiStatus')).toContainText('음악·영상 첨부 기능을 불러오지 못했어요');
  await expect(page.locator('#muChatSendBtn')).toBeEnabled();
});
