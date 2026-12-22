import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, openMaker, collectErrors, MAKER_FILE, passGate } from './helpers.js';

/* 🔓 우리가 만든 제한 없애기 — 2026-12-17 사용자 결정 「전부! 모델의 능력으로 바꿔줘」
   남는 것은 외부 서비스의 공식 한도뿐: DeepSeek 사진 600장 · 본문 48MiB, Gemini 파일 2GB, Happy Wan 참고 소리 10개 · 45초, Seed Audio 견본 6개 · 10,000자.
   진짜 서버 · AI 는 부르지 않는다 (가짜 응답) */
const GEMINI = 'https://generativelanguage.googleapis.com';
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const json = (body, status = 200, headers = {}) => ({ status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', ...headers }, body: JSON.stringify(body) });

function makeWav(seconds, rate = 8000) {
  const count = Math.round(seconds * rate), buf = Buffer.alloc(44 + count * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + count * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) buf.writeInt16LE(Math.round(Math.sin(i / 6) * 8000), 44 + i * 2);
  return buf;
}

test('사진: 본문이 한도를 넘을 때만 큰 사진부터 줄이고, 작은 사진과 글은 그대로 둔다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(async () => {
    const draw = side => {
      const c = document.createElement('canvas'); c.width = c.height = side; const x = c.getContext('2d'), d = x.createImageData(side, side);
      for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : (Math.imul(i, 2654435761) >>> 24); x.putImageData(d, 0, 0); return c.toDataURL('image/jpeg', 0.9);
    };
    const big = draw(700), small = draw(40);
    const list = [{ role: 'system', content: '규칙' }, { role: 'user', content: [{ type: 'text', text: '사진' }].concat([big, small, big].map(url => ({ type: 'image_url', image_url: { url } }))) }];
    const max = Math.round(big.length * 1.2), fit = window.SeedancePhotoFit;
    const out = await fit.messages(list, max), same = await fit.messages(list);
    return { same: same === list, size: JSON.stringify(out).length, max, big: big.length, small: out[1].content[2].image_url.url === small, text: out[1].content[0].text, kept: list[1].content[1].image_url.url === big,
      shrunk: out[1].content[1].image_url.url.length, level: fit.levelOf([10, 100, 100], 110) };
  });
  expect(r.same).toBe(true);
  expect(r.size).toBeLessThanOrEqual(r.max);
  expect(r.shrunk).toBeLessThan(r.big);
  expect(r.small && r.kept).toBe(true);
  expect(r.text).toBe('사진');
  expect(r.level).toBe(50);
});

test('대화 사진: 6장 · 12장에서 막지 않고, 많아도 새로 고친 뒤에 남는다 (큰 저장 칸). 새 대화에서 지워진다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  await page.click('#aiTabChat');
  const sent = [];
  await page.route('https://api.deepseek.com/**', route => { sent.push(JSON.parse(route.request().postData() || '{}')); return route.fulfill(json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ reply: '사진을 봤어요.', suggestions: [] }) } }] })); });
  const shots = await page.evaluate(async () => {
    const out = [];
    for (let n = 0; n < 14; n++) {
      const c = document.createElement('canvas'); c.width = c.height = 420; const x = c.getContext('2d'), d = x.createImageData(420, 420);
      for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : (Math.imul(i + n * 977, 2654435761) >>> 24); x.putImageData(d, 0, 0);
      out.push(c.toDataURL('image/jpeg', 0.95).split(',')[1]);
    }
    return out;
  });
  await page.setInputFiles('#aiChatFile', shots.map((b64, n) => ({ name: `p${n}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') })));
  await expect(page.locator('#aiChatAttachList .ai-thumb')).toHaveCount(14);
  await page.fill('#aiChatInput', '사진 열네 장');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog .ai-msg.assistant').last()).toContainText('사진을 봤어요');
  const photosIn = body => body.messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(p => p.type === 'image_url');
  expect(photosIn(sent[0])).toHaveLength(14);
  expect(JSON.stringify(sent[0]).length).toBeGreaterThan(1000000);
  await page.evaluate(() => window.SeedancePhotoStore.idle());
  expect(await page.evaluate(() => localStorage.getItem('seedanceChatSession').length)).toBeLessThan(200000);
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabChat');
  await expect(page.locator('#aiChatLog .ai-msg.user .ai-thumb')).toHaveCount(14);
  await expect(page.locator('#aiChatLog .ai-msg.user')).toContainText('사진 열네 장');
  const left = () => page.evaluate(() => new Promise(done => { const req = indexedDB.open('seedanceChatPhotos', 1); req.onsuccess = () => { const all = req.result.transaction('pics').objectStore('pics').count(); all.onsuccess = () => { req.result.close(); done(all.result); }; }; }));
  expect(await left()).toBe(14);
  await page.click('#aiChatResetBtn');
  await expect.poll(left).toBe(0);
  expect(errors).toEqual([]);
});

test('Gemini: 큰 파일은 조각으로 이어 올리고, 끊기면 받은 데부터 잇는다', async ({ page }) => {
  await openMaker(page);
  await page.fill('#upGeminiKey', 'AIzaFAKEfakeFAKEfakeFAKEfake0000');
  const calls = [];
  let cut = true, got = 0;
  await page.route(`${GEMINI}/**`, async route => {
    const req = route.request(), h = req.headers(), command = h['x-goog-upload-command'] || '';
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    if (command) calls.push([command, h['x-goog-upload-offset'] || '', h['x-goog-upload-header-content-length'] || '']);
    if (command === 'start') return route.fulfill(json({}, 200, { 'x-goog-upload-url': `${GEMINI}/upload/v1beta/files?upload_id=abc&upload_protocol=resumable` }));
    if (command === 'query') return route.fulfill(json({}, 200, { 'x-goog-upload-status': 'active', 'x-goog-upload-size-received': String(got) }));
    if (command) {
      if (Number(h['x-goog-upload-offset']) > 0 && cut) { cut = false; return route.abort(); }
      got = Number(h['x-goog-upload-offset']) + 16 * 1048576;
      return route.fulfill(json(command.includes('finalize') ? { file: { name: 'files/x1', state: 'PROCESSING' } } : {}));
    }
    return route.fulfill(json({ name: 'files/x1', state: 'ACTIVE', uri: `${GEMINI}/v1beta/files/x1`, mimeType: 'video/mp4' }));
  });
  const size = 20 * 1048576;
  const out = await page.evaluate(async n => { window.SeedanceTestPollMs = 5; return window.SeedanceMedia.upload(new Blob([new Uint8Array(n)]), 'video/mp4', '긴 영상.mp4'); }, size);
  expect(out).toEqual({ fileData: { fileUri: `${GEMINI}/v1beta/files/x1`, mimeType: 'video/mp4' } });
  const last = ['upload, finalize', String(16 * 1048576), ''];
  expect(calls).toEqual([['start', '', String(size)], ['upload', '0', ''], last, ['query', '', ''], last]);
});

test('Gemini: 이어 올리기를 모르는 예전 서버면 한 번에 올리고, 200 뒤에 온 실패는 까닭을 알린다', async ({ page }) => {
  await openMaker(page);
  await page.fill('#upGeminiKey', 'AIzaFAKEfakeFAKEfakeFAKEfake0000');
  const seen = [];
  await page.route(`${GEMINI}/**`, async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    if (req.headers()['x-goog-upload-command']) { seen.push('start'); return route.fulfill(json({ error: { message: 'no' } }, 400)); }
    if (req.url().includes('uploadType=multipart')) { seen.push('whole'); return route.fulfill(json({ file: { name: 'files/x1', state: 'ACTIVE', uri: 'u', mimeType: 'video/mp4' } })); }
    seen.push('ask');
    return route.fulfill({ ...json({}), body: `    ${JSON.stringify({ error: { message: '답이 6분 넘게 걸렸어요', status: 504 } })}` });
  });
  expect(await page.evaluate(() => { window.SeedanceTestPollMs = 5; return window.SeedanceMedia.upload(new Blob(['x']), 'video/mp4', 'a.mp4'); })).toEqual({ fileData: { fileUri: 'u', mimeType: 'video/mp4' } });
  const why = await page.evaluate(() => window.SeedanceMedia.analyze(new File(['x'], 'a.mp4', { type: 'video/mp4' })).then(() => '', e => e.message));
  expect(why).toContain('답이 6분 넘게 걸렸어요');
  expect(seen.slice(0, 2)).toEqual(['start', 'whole']);
});

test('등장인물 · 컷 수를 자르지 않는다 (영상이 45초라 한 컷 1초면 45컷까지)', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const plan = normalizePlanCard({ duration: '45', cuts: Array.from({ length: 40 }, (_, i) => ({ scene: `장면 ${i + 1}` })), cast: Array.from({ length: 11 }, (_, i) => ({ name: `사람${i + 1}`, gender: '', voice: '' })) }, null);
    return { cuts: plan.cuts.length, cast: plan.cast.length };
  });
  expect(r.cuts).toBe(40);
  expect(r.cast).toBe(11);
});

/* ---------- 팀 영상 서버로 ---------- */
async function openServer(page, features) {
  await blockNetwork(page);
  const st = { uploads: [], generate: [], costs: [], samples: [], voice: [], voiceCost: [] };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request(), url = new URL(req.url());
    const ok = body => route.fulfill(json(body));
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 10, features, cli: true, ready: true, notice: '', problems: [], paired: true, auth: 'ok' });
    if (url.pathname === '/upload') { const body = req.postDataBuffer() || Buffer.alloc(0); st.uploads.push({ kind: url.searchParams.get('kind'), size: body.length, type: req.headers()['content-type'] }); return ok({ id: `up-${st.uploads.length}`, seconds: 5 }); }
    if (url.pathname === '/cost') { st.costs.push(Object.fromEntries(url.searchParams)); return ok({ credits: 180 }); }
    if (url.pathname === '/generate') { st.generate.push(JSON.parse(req.postData() || '{}')); return ok({ id: 'job-1', status: 'queued' }); }
    if (url.pathname === '/voice/cost') { st.voiceCost.push(JSON.parse(req.postData() || '{}')); return ok({ credits: 3.2 }); }
    if (url.pathname === '/voice/sample' && req.method() === 'POST') { st.samples.push(JSON.parse(req.postData() || '{}')); return ok({ id: `smp-${st.samples.length}`, status: 'queued' }); }
    if (url.pathname === '/voice/sample') return ok({ id: url.searchParams.get('id'), status: 'completed' });
    if (url.pathname === '/voice/audio') return route.fulfill({ status: 200, contentType: 'audio/wav', body: makeWav(3) });
    if (url.pathname === '/voice/generate') { st.voice.push(JSON.parse(req.postData() || '{}')); return ok({ id: 'voice-1', status: 'queued' }); }
    return ok({ items: [], signedIn: true, credits: 900, plan: 'team', accountOk: true });
  });
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; });
  await page.route(`${PROXY}/login`, route => route.fulfill(json({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true })));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000'); await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  return st;
}
const ALL = ['video', 'board', 'board-ref', 'happy-wan', 'ref-video', 'voice', 'upload', 'ref-audio', 'voice-samples'];

test('큰 첨부는 먼저 올리고 번호만 보낸다. 같은 파일은 다시 올리지 않고, 작은 것은 글에 담는다', async ({ page }) => {
  const st = await openServer(page, ALL);
  const out = await page.evaluate(async () => {
    const api = window.SeedanceHFApi, big = new Blob([new Uint8Array(2 * 1048576)], { type: 'video/mp4' });
    const ctx = { call: api.call, features: api.features() };
    const body = { prompt: 'x', images: ['data:image/png;base64,AAAA'], refVideos: [big] };
    const one = await window.SeedanceUpload.pack(body, ctx), two = await window.SeedanceUpload.pack(body, ctx);
    const old = await window.SeedanceUpload.pack(body, { call: api.call, features: [] });
    return { one, two, old: old.refVideos[0].slice(0, 22) };
  });
  expect(out.one).toEqual({ prompt: 'x', images: ['data:image/png;base64,AAAA'], refVideos: [{ upload: 'up-1' }] });
  expect(out.two).toEqual(out.one);
  expect(out.old).toBe('data:video/mp4;base64,');
  expect(st.uploads).toEqual([{ kind: 'video', size: 2 * 1048576, type: 'application/octet-stream' }]);
});

test('먼저 올린 파일이 서버에서 사라졌으면(410) 한 번 새로 올려 다시 보낸다. 서명은 올린 번호가 아니라 파일로 본다', async ({ page }) => {
  const st = await openServer(page, ALL);
  const out = await page.evaluate(async () => {
    const api = window.SeedanceHFApi, up = window.SeedanceUpload, big = new Blob([new Uint8Array(2 * 1048576)], { type: 'video/mp4' });
    const ctx = { call: api.call, features: api.features() }, body = { prompt: 'x', refVideos: [big] }, before = up.sign(body), posts = [];
    const done = await up.send(body, ctx, async (text, again) => { posts.push([JSON.parse(text).refVideos[0].upload, again]); if (!again) throw Object.assign(new Error('gone'), { status: 410 }); return 'ok'; });
    const other = up.sign({ prompt: 'x', refVideos: [new Blob(['y'])] });
    const busy = await up.send(body, ctx, async () => { throw Object.assign(new Error('busy'), { status: 503 }); }).catch(e => e.message);
    return { done, posts, same: before === up.sign(body), other: other === before, busy };
  });
  expect(out).toEqual({ done: 'ok', posts: [['up-1', false], ['up-2', true]], same: true, other: false, busy: 'busy' });
  expect(st.uploads).toHaveLength(2);
});

test('참고 소리: 쓰임을 고른 만큼만 글에 한 줄씩, 노래가 있으면 @Audio2 부터. 합계 45초를 넘으면 알린다', async ({ page }) => {
  await openServer(page, ALL);
  const wav = makeWav(6).toString('base64');
  const r = await page.evaluate(async b64 => {
    const file = name => new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], name, { type: 'audio/wav' });
    const store = window.SeedanceRefAudios.board;
    await store.add([file('엄마.wav'), file('문.wav')]);
    const text = 'Overview: a home.\nReference Mapping\n@Image1: the mother\nOverall Setup\nwarm';
    const two = await store.payload(text, 0), song = await store.payload(text, 10);
    const tooLong = store.check(40);
    await store.add(Array.from({ length: 9 }, (_, i) => file(`${i}.wav`)));
    const count = store.count();
    store.clear();
    return { two: two.text, n: two.audios.length, type: two.audios[0].type, song: song.text, tooLong, count, none: (await store.payload(text, 0)).text === text };
  }, wav);
  expect(r.two).toBe('Overview: a home.\nReference Mapping\n@Image1: the mother\n@Audio1: the speaking voice of the speaker follows @Audio1.\n@Audio2: the speaking voice of the speaker follows @Audio2.\nOverall Setup\nwarm');
  expect(r.n).toBe(2);
  expect(r.type).toBe('audio/wav');
  expect(r.song).toContain('@Audio2: the speaking voice');
  expect(r.song).not.toContain('@Audio1:');
  expect(r.tooLong).toContain('45초');
  expect(r.count).toBeLessThanOrEqual(10);
  expect(r.none).toBe(true);
});

test('참고 소리: Seedance 2.5 는 한 개 2초부터 · 노래까지 30초 — 구간으로 못 고치는 때는 빼거나 바꾸라고 알린다', async ({ page }) => {
  await openServer(page, ALL);
  const [short, six] = [makeWav(1).toString('base64'), makeWav(6).toString('base64')];
  const r = await page.evaluate(async ([a, b]) => {
    const file = (b64, name) => new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], name, { type: 'audio/wav' });
    const store = window.SeedanceRefAudios.board, id = 'seedance_2_5';
    await store.add([file(b, '목소리.wav')]);
    const out = { ok: store.check(24, id), over: store.check(26, id), full: store.check(30, id) };
    store.clear();
    document.querySelector('input[name="hfModel"][value="muse_video_2_0"]').checked = true;   // 짧은 소리를 받는 Muse 에서 넣고 Seedance 로 보낼 때
    await window.SeedanceRefAudios.chat.add([file(a, '딸깍.wav')]);
    out.short = window.SeedanceRefAudios.chat.check(0, id);
    return out;
  }, [short, six]);
  expect(r.ok).toBe('');
  expect(r.over).toContain('구간을 줄여 주세요');
  expect(r.full).toContain('참고 소리를 빼거나 영상을 짧게');
  expect(r.short).toContain('한 개 2초 이상이어야 해요');
});

test('참고 소리 줄은 글이 아니라 보낼 모델의 꼴로 — Seedance · MAGI-2 는 @ 없는 音频N, Muse 는 영어 · 칸의 번호도 같다', async ({ page }) => {
  await openServer(page, ALL);
  const wav = makeWav(6).toString('base64');
  const r = await page.evaluate(async b64 => {
    const store = window.SeedanceRefAudios.chat;
    await store.add([new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], '엄마.wav', { type: 'audio/wav' })]);
    const line = async (text, model) => (await store.payload(text, 0, model)).text.split('\n').filter(row => /音频|@Audio/.test(row));
    const radio = document.querySelector('input[name="hfModel"][value="seedance_2_5"]') || Object.assign(document.body.appendChild(document.createElement('input')), { type: 'radio', name: 'hfModel', value: 'seedance_2_5' });
    radio.checked = true;
    store.render();
    return { hand: await line('一个女孩在雨中。', 'seedance_2_5'), magi: await line('一个女孩在雨中。', 'magi_2'), form: await line('【生成目标】x\n【画面】y', 'seedance_2_5'), wan: await line('概要：x\n整体设定\ny', 'happy_wan'), muse: await line('A girl in the rain.', 'muse_video_2_0'),
      tag: document.querySelector('#raDialogBox .rv-tag').textContent };
  }, wav);
  const zh = '【参考素材】音频1：说话人的说话音色参考音频1。';
  expect(r).toEqual({ hand: [zh], magi: [zh], form: [zh], wan: ['@音频1：说话人的说话音色参考@音频1。'], muse: ['@Audio1: the speaking voice of the speaker follows @Audio1.'], tag: '音频1' });
});

test('콘티 8단계: 목소리 견본을 만들어 듣고 정하면 편마다 @Audio N 으로 붙고, 효과음을 함께 만들 수 있다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await openServer(page, ALL);
  await page.click('#aiTabBoard');
  await page.evaluate(() => {
    const t = window.__sbTest;
    t.set({ step: 6, view: 6, brief: { what: '전화', look: '극장용 3D 애니메이션', ratio: '16:9', total: 12, count: 1 }, mats: [{ kind: 'person', name: '순자', look: '70대 할머니', voice: '느리고 정다운 목소리' }],
      parts: [{ no: 1, title: '전화', story: '순자가 전화를 받는다.', feeling: '놀람', sec: 12, uses: ['순자'], shots: [
        { from: 0, to: 6, what: '휴대폰이 울린다.', says: [] }, { from: 6, to: 12, what: '순자가 받는다.', says: [{ who: '순자', text: '여보세요, 누구세요?' }] }] }] });
    const w = t.get();
    w.sound = 'fx';
    w.videos[1] = { id: 'a0000f11-0000-4000-8000-000000000001', at: Date.now(), url: 'https://cdn.example/1.mp4', pass: true, sig: '' };
    w.videos[1].sig = t.videoSig(w.parts[0]);
    w.step = 8; w.view = 8;
    t.set(w);
  });
  const row = page.locator('#sbStage .sb-sample');
  await expect(row).toHaveCount(1);
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.accept(); });
  await row.locator('button', { hasText: '견본 만들기' }).click();
  await expect.poll(() => st.samples.length).toBe(1);
  expect(asked).toContain('3.2 크레딧');
  expect(st.voiceCost[0].sample).toBe(true);
  expect(st.samples[0].prompt).toContain('"여보세요, 누구세요?');
  expect(st.samples[0].prompt).toContain('Output speech only');
  await expect(row.locator('button', { hasText: '이 목소리로' })).toBeDisabled();       // 들어 보기 전에는 정할 수 없다
  await row.locator('button', { hasText: '들어 보기' }).click();
  await expect(row.locator('audio')).toHaveCount(1);
  await row.locator('button', { hasText: '이 목소리로' }).click();
  await expect(row).toContainText('모든 편에 붙여요');

  const text = await page.evaluate(() => {
    const t = window.__sbTest, w = t.get(), part = w.parts[0];
    w.dubs[1] = { script: { sig: t.dubScriptSig(part), tags: { 1: 'startled, quick, pitch rises at the end' }, ko: {}, arcs: {}, sounds: {}, effects: { 1: 'a phone buzzing hard against a wooden table' }, ambience: 'a quiet kitchen with a humming fridge' } };
    t.set(w);
    return t.dubBuild(t.get().parts[0]);
  });
  expect(text.issues).toEqual([]);
  expect(text.text).toContain('Same voice as @Audio 1.');
  expect(text.text).toContain('순자 (@Audio 1, startled, quick, pitch rises at the end): "여보세요, 누구세요?"');
  expect(text.text).toContain('00:00–00:06 [Sound Effect] a phone buzzing hard against a wooden table.');
  expect(text.text).toContain('[Background] a quiet kitchen with a humming fridge');
  expect(text.text).not.toContain('Output speech only');
  page.once('dialog', d => { asked = d.message(); d.accept(); });
  await page.locator('#sbStage .sb-vcard[data-part="1"] button', { hasText: '1편 목소리 만들기' }).click();
  await expect.poll(() => st.voice.length).toBe(1);
  expect(st.voice[0].samples).toEqual(['smp-1']);
  expect(asked).toContain('효과음');
  /* 목소리 글을 바꾸면 그 견본은 쓰지 않는다 */
  await page.locator('#sbStage .sb-voice select').first().selectOption('f40');
  await expect(row).toContainText('견본을 다시 만들어야');
  expect((await page.evaluate(() => { const t = window.__sbTest; return t.dubBuild(t.get().parts[0]).text; }))).not.toContain('@Audio');
  expect(errors).toEqual([]);
});
