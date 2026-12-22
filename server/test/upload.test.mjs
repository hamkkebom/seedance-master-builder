// 큰 파일 먼저 올리기 (POST /upload) · 참고 소리 (refAudios) · 목소리 견본 (/voice/sample · samples) — 서버에만 있는 길
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';

import { createUploads } from '../src/uploads.mjs';
import { startServer, waitFor } from './helpers/harness.mjs';
import { PARITY_LIMITS } from './helpers/parity-cases.mjs';
import { G, createsOf, expectInput, uniquePhoto, uniquePrompt, videoArgv, videoBody, videoCostArgv } from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const WAN = Object.freeze({ model: 'happy_wan' });
const MB = 1024 * 1024;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const box = (type, body) => { const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length, 0); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };
// 본문(mdat)을 앞에, 길이(moov)를 맨 뒤에 둔 MP4 — 흔한 촬영 파일 모양이고, 전체를 읽지 않고도 길이를 알아야 한다
function mp4(seconds, size = 64) {
  const mvhd = Buffer.alloc(96);
  mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  const bytes = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')), box('mdat', randomBytes(size)), box('moov', box('mvhd', mvhd))]);
  return { bytes, token: `<file:mp4:${bytes.length}:${sha256(bytes)}>` };
}
function wav(seconds, rate = 8000) {
  const data = randomBytes(Math.round(seconds * rate) * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(data.length, 40);
  const bytes = Buffer.concat([head, data]);
  return { bytes, url: `data:audio/wav;base64,${bytes.toString('base64')}`, token: `<file:wav:${bytes.length}:${sha256(bytes)}>` };
}
const up = (server, kind, bytes, more = {}) => server.request('POST', `/upload?kind=${kind}`, { rawBody: bytes, headers: { 'content-type': 'application/octet-stream' }, ...more });
const post = (server, path, body) => server.request('POST', path, { body });
const MINE = `seedance-server-${process.pid}-`;
const myFolders = () => readdirSync(tmpdir()).filter((n) => n.startsWith(MINE));

describe('먼저 올리기 · 참고 소리 · 목소리 견본', { concurrency: 1 }, () => {
  it('영상(45MB)·사진·소리를 올린 뒤 번호로 만들면 올린 그대로 넘기고, 끄면 모두 지운다', { timeout: 90000 }, async (t) => {
    const server = await startServer(ROOMY);
    let closed = false;
    t.after(() => (closed ? null : server.close()));
    const big = mp4(20, 45 * MB), photo = uniquePhoto('png'), sound = wav(3);
    const v = await up(server, 'video', big.bytes);
    assert.equal(v.status, 200, v.text);
    assert.equal(v.json.seconds, 20);
    const p = await up(server, 'image', photo.bytes), a = await up(server, 'audio', sound.bytes);
    assert.deepEqual([p.status, a.status, a.json.seconds], [200, 200, 3]);
    for (const round of ['한 번', '같은 번호로 또']) {
      server.resetCalls();
      const prompt = uniquePrompt(round);
      const r = await post(server, '/generate', { ...videoBody(prompt), ...WAN, images: [{ upload: p.json.id }], refVideos: [{ upload: v.json.id }], refAudios: [{ upload: a.json.id }] });
      assert.equal(r.status, 200, r.text);
      const [call] = createsOf(server);
      const want = videoArgv(prompt, { ...WAN, extra: [`--image-references=<file:png:${photo.bytes.length}:${photo.hash}>`, `--audio-references=${sound.token}`, `--video-references=${big.token}`] });
      assert.deepEqual([...call.argv].sort(), [...want, ...G].sort(), round);
    }
    // 콘티도 번호를 받는다
    server.resetCalls();
    assert.equal((await post(server, '/storyboard', { prompt: uniquePrompt('콘티'), aspect_ratio: '16:9', images: [{ upload: p.json.id }] })).status, 200);
    assert.ok(createsOf(server)[0].argv.includes(`--image-references=<file:png:${photo.bytes.length}:${photo.hash}>`));
    await server.close();
    closed = true;
    assert.deepEqual(myFolders(), [], '끄면 올린 파일을 지운다');
  });

  it('올리기 거절: 종류 · 크기 · 모양 · 통행증 — 폴더를 남기지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const before = myFolders().length;
    const rows = [
      ['모르는 종류', 'zip', randomBytes(10), 400, '값이 올바르지 않습니다.'],
      ['빈 파일', 'image', '', 400, '값이 올바르지 않습니다.'],
      ['사진이 아님', 'image', randomBytes(64), 400, '사진은 PNG·JPG·WEBP만 쓸 수 있어요.'],
      ['영상이 아님', 'video', randomBytes(64), 400, '참고 영상 파일이 올바르지 않아요 (길이를 읽지 못했어요).'],
      ['소리가 아님', 'audio', randomBytes(64), 400, '참고 소리는 WAV 파일만 보낼 수 있어요.'],
    ];
    for (const [name, kind, bytes, status, text] of rows) expectInput(await up(server, kind, bytes), status, text, name);
    for (const [kind, max, text] of [['video', 200 * MB, '참고 영상은 한 개 200MB까지예요.'], ['image', 30 * MB, '사진 한 장은 30MB까지예요.'], ['audio', 15 * MB, '참고 소리는 한 개 15MB까지예요.']]) {
      const r = await server.request('POST', `/upload?kind=${kind}`, { headers: { 'content-length': String(max + 1) }, end: false, timeoutMs: 8000 });
      expectInput(r, 413, text, `${kind} 한도 + 1`);
    }
    // 길이를 알리지 않고 계속 보내면 넘는 순간 끊는다
    expectInput(await up(server, 'audio', Buffer.alloc(15 * MB + 1), { chunked: true }), 413, '참고 소리는 한 개 15MB까지예요.', '길이 없이');
    assert.equal((await up(server, 'image', uniquePhoto('png').bytes, { token: null })).status, 401);
    await waitFor(() => myFolders().length === before, { timeoutMs: 3000, message: '거절한 파일이 남았어요' });
    expectInput(await post(server, '/generate', { ...videoBody(uniquePrompt('없는 번호')), images: [{ upload: randomUUID() }] }), 410, '먼저 올려 둔 파일이 사라졌어요. 다시 눌러 주세요 — 파일을 새로 올려요.', '없는 번호');
  });

  it('올린 것은 올린 사람만 · 30분 뒤 지운다 · 쓰는 중인 것은 지우지 않는다', { timeout: 30000 }, async () => {
    let clock = 1_000_000;
    const uploads = createUploads({ now: () => clock, log: { warn() {}, error() {} }, diskFree: () => Infinity });
    const photo = uniquePhoto('png').bytes;
    const receive = (who) => uploads.receive({ who, bodyBytes: photo.length, query: new URLSearchParams('kind=image'), saveBody: async (file) => writeFileSync(file, photo) });
    const { body: { id } } = await receive('a');
    assert.throws(() => uploads.use(id, 'image', 'b'), '다른 사람');
    assert.throws(() => uploads.use(id, 'video', 'a'), '다른 종류');
    const held = uploads.use(id, 'image', 'a');
    clock += 31 * 60_000;
    await receive('a');
    assert.equal(uploads.size(), 2, '쓰는 중이면 남는다');
    held.release();
    clock += 31 * 60_000;
    await receive('a');
    assert.equal(uploads.size(), 1);
    uploads.stop();
    const full = createUploads({ now: () => clock, log: { warn() {}, error() {} }, diskFree: () => 0 });
    await assert.rejects(full.receive({ who: 'a', bodyBytes: 10, query: new URLSearchParams('kind=image'), saveBody: async () => {} }));
    full.stop();
  });

  it('참고 소리: 노래 조각이 @Audio1, 참고 소리는 그 뒤 · 첫/끝 장면 · 개수 · 길이 합계 · 값', { timeout: 90000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const song = wav(4), a = wav(2), b = wav(3);
    const prompt = uniquePrompt('노래 + 소리 둘');
    server.resetCalls();
    const r = await post(server, '/generate', { ...videoBody(prompt), ...WAN, audio: song.url, refAudios: [a.url, b.url] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(createsOf(server)[0].argv, [...videoArgv(prompt, { ...WAN, extra: [song, a, b].map((s) => `--audio-references=${s.token}`) }), ...G]);
    // Seedance · MAGI-2 도 받는다 (한 개 2~30초 · 모두 30초). 올릴 때는 길이를 보지 않는다 — 만들 때 그 모델의 한도로 본다
    const short = wav(1);
    const kept = await up(server, 'audio', short.bytes);
    assert.equal(kept.status, 200, kept.text);
    const keptLong = await up(server, 'audio', b.bytes);   // 먼저 올린 2초 이상 소리로도 만든다
    assert.equal(keptLong.status, 200, keptLong.text);
    for (const [model, sounds, extra, out] of [['seedance_2_5', [a, b], ['--mode=omni_reference'], {}], ['magi_2', [a, b], ['--enhance_prompt=false'], { resolution: '1080p' }]]) {
      const text = uniquePrompt(`${model} 소리`);
      server.resetCalls();
      const made = await post(server, '/generate', { ...videoBody(text), model, refAudios: sounds.map((s) => (s === b ? { upload: keptLong.json.id } : s.url)) });
      assert.equal(made.status, 200, made.text);
      assert.deepEqual(createsOf(server)[0].argv, [...videoArgv(text, { model, ...out, extra: [...extra, ...sounds.map((s) => `--audio-references=${s.token}`)] }), ...G], model);
    }
    expectInput(await post(server, '/generate', { ...videoBody(uniquePrompt('올린 짧은 소리')), ...WAN, refAudios: [{ upload: kept.json.id }] }), 400, '참고 소리는 한 개 2~45초여야 합니다.', '올린 짧은 소리');
    const [p1, p2] = [uniquePhoto('png').url, uniquePhoto('png').url];
    const rows = [
      ['MAGI-2 첫/끝', { model: 'magi_2', images: [p1, p2], frames: true, refAudios: [a.url] }, 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 참고 소리를 함께 쓸 수 없어요.'],
      ['MAGI-2 31초', { model: 'magi_2', refAudios: [wav(31).url] }, '참고 소리는 한 개 2~30초여야 합니다 (MAGI-2).'],
      ['MAGI-2 합계', { model: 'magi_2', audio: song.url, refAudios: [wav(27).url] }, 'MAGI-2는 참고 소리를 노래까지 모두 합쳐 30초까지 받아요.'],
      ['MAGI-2 노래 + 5개', { model: 'magi_2', audio: song.url, refAudios: Array.from({ length: 5 }, () => a.url) }, '참고 소리는 노래까지 5개까지예요 (MAGI-2).'],
      ['Seedance 올린 1초', { refAudios: [{ upload: kept.json.id }] }, '참고 소리는 한 개 2~30초여야 합니다 (Seedance 2.5).'],
      ['Seedance 31초', { refAudios: [wav(31).url] }, '참고 소리는 한 개 2~30초여야 합니다 (Seedance 2.5).'],
      ['Seedance 합계', { audio: song.url, refAudios: [wav(27).url] }, 'Seedance 2.5는 참고 소리를 노래까지 모두 합쳐 30초까지 받아요.'],
      ['Seedance 11개', { refAudios: Array.from({ length: 11 }, () => a.url) }, '참고 소리는 노래까지 10개까지예요.'],
      ['첫/끝', { ...WAN, images: [p1, p2], frames: true, refAudios: [a.url] }, 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 참고 소리를 함께 쓸 수 없어요.'],
      ['11개', { ...WAN, refAudios: Array.from({ length: 11 }, () => a.url) }, '참고 소리는 노래까지 10개까지예요.'],
      ['노래 + 10개', { ...WAN, audio: song.url, refAudios: Array.from({ length: 10 }, () => a.url) }, '참고 소리는 노래까지 10개까지예요.'],
      ['합계', { ...WAN, refAudios: [wav(30).url, wav(20).url] }, '참고 소리는 노래까지 모두 합쳐 45초까지예요.'],
      ['짧음', { ...WAN, refAudios: [wav(1).url] }, '참고 소리는 한 개 2~45초여야 합니다.'],
    ];
    server.resetCalls();
    for (const [name, more, text] of rows) expectInput(await post(server, '/generate', { ...videoBody(uniquePrompt(name)), ...more }), 400, text, name);
    assert.equal(createsOf(server).length, 0);
    await waitFor(() => myFolders().length === 2, { timeoutMs: 3000, message: '올려 둔 소리 둘 말고 폴더가 남았어요' });
    const place = (i) => `--audio-references=00000000-0000-4000-8000-${String(50 + i).padStart(12, '0')}`;
    server.resetCalls();
    assert.equal((await server.request('GET', '/cost?duration=10&aspect_ratio=9:16&resolution=1080p&model=happy_wan&songs=1&audios=2')).status, 200);
    assert.deepEqual(server.cliCalls().find((c) => c.argv[1] === 'cost').argv, [...videoCostArgv({ ...WAN, duration: 10, resolution: '1080p', extra: [0, 1, 2].map(place) }), ...G]);
  });

  it('모델마다 사진 수: Happy Wan 50장 · Seedance 30장 · MAGI-2 10장', { timeout: 90000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    for (const [model, max] of [['happy_wan', 50], ['seedance_2_5', 30], ['magi_2', 10]]) {
      const photos = Array.from({ length: max + 1 }, () => uniquePhoto('png').url);
      server.resetCalls();
      expectInput(await post(server, '/generate', { ...videoBody(uniquePrompt(`${model} 넘침`)), model, images: photos }), 400, `참조 사진은 ${max}장까지예요.`, model);
      const r = await post(server, '/generate', { ...videoBody(uniquePrompt(`${model} 꽉`)), model, images: photos.slice(0, max) });
      assert.equal(r.status, 200, r.text);
      assert.equal(createsOf(server)[0].argv.filter((x) => x.startsWith('--image-references=')).length, max);
    }
  });

  it('목소리 견본: 참조 영상 없이 만들고, 편마다 @Audio 로 붙인다 · 목록에는 나오지 않는다', { timeout: 90000 }, async (t) => {
    const SRC = 'a0000f11-0000-4000-8000-000000000f11';
    const sample = wav(8), clip = randomBytes(4096), film = randomBytes(4096);
    const httpsGet = async (url) => (/\.wav$/.test(url)
      ? { status: 200, headers: { 'content-type': 'audio/wav', 'content-length': String(sample.bytes.length) }, body: sample.bytes }
      : { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(film.length) }, body: film });
    const ffmpegRun = async (_, args) => { if (args[0] !== '-version') writeFileSync(args.at(-1), clip); return { code: 0, signal: null, timedOut: false }; };
    const srcRow = { id: SRC, job_type: 'happy_wan', status: 'completed', created_at: '2026-12-09T04:00:40Z', result_url: 'https://cdn.example.invalid/v.mp4', params: { duration: 10, aspect_ratio: '16:9', prompt: 'x' } };
    const server = await startServer({ limits: { ...PARITY_LIMITS, jobCredits: 100000 }, ffmpeg: 'ffmpeg', ffmpegRun, httpsGet, timing: { jobTtlMs: 1 }, scenario: { [`generate get ${SRC}`]: { out: srcRow } } });
    t.after(() => server.close());
    assert.ok((await server.request('GET', '/health')).json.features.includes('voice-samples'));
    const prompt = uniquePrompt('sample');
    const made = await post(server, '/voice/sample', { prompt });
    assert.equal(made.status, 200, made.text);
    const tail = ['--dialogue_enhancement=off', '--format=wav', ...G];
    assert.deepEqual(createsOf(server)[0].argv, ['generate', 'create', 'seed_audio_1_5', '--mode=generate', `--prompt=${prompt}`, ...tail]);
    const id = made.json.id;
    const row = { id, job_type: 'seed_audio_1_5', status: 'in_progress', created_at: '2026-12-09T05:00:00Z', result_url: null, params: {} };
    server.setScenario({ [`generate get ${SRC}`]: { out: srcRow }, [`generate get ${id}`]: { out: row } });
    assert.equal((await server.request('GET', `/voice/sample?id=${id}`)).json.status, 'in_progress');
    expectInput(await post(server, '/voice/generate', { source: SRC, prompt: uniquePrompt('아직'), samples: [id] }), 409, '목소리 견본이 아직 만들어지는 중이에요.', '아직');
    const done = { ...row, status: 'completed', result_url: 'https://cdn.example.invalid/s.wav' };
    server.setScenario({ [`generate get ${SRC}`]: { out: srcRow }, [`generate get ${id}`]: { out: done }, 'generate list --audio': { out: [done] } });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    const heard = await server.request('GET', `/voice/audio?id=${id}`);
    assert.deepEqual([heard.status, heard.headers['content-type'], Number(heard.headers['content-length'])], [200, 'audio/wav', sample.bytes.length]);
    server.resetCalls();
    const dub = uniquePrompt('dub');
    const r = await post(server, '/voice/generate', { source: SRC, prompt: dub, samples: [id] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(createsOf(server)[0].argv, ['generate', 'create', 'seed_audio_1_5', '--mode=generate', `--prompt=${dub}`,
      `--video-references=<file:mp4:${clip.length}:${sha256(clip)}>`, `--audio-references=${sample.token}`, ...tail]);
    const list = await server.request('GET', '/list');
    assert.equal(list.json.items.some((item) => item.id === id), false, '견본은 만든 영상 목록에 없다');
    for (const samples of [[randomUUID()], [SRC], Array.from({ length: 7 }, () => id), 'x', [r.json.id]]) {
      expectInput(await post(server, '/voice/generate', { source: SRC, prompt: uniquePrompt('거절'), samples }), 400, '목소리 견본을 쓸 수 없어요. 견본을 다시 만들어 주세요.', JSON.stringify(samples));
    }
    await waitFor(() => myFolders().length === 0, { timeoutMs: 3000, message: '폴더가 남았어요' });
  });
});
