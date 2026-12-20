// 완성본 굽기 (/edit/*) — 편집 문서 검사 · 올린 파일 알아보기 · 실행 인자 · 경로.
// 맨 아래 한 묶음만 진짜 ffmpeg 를 띄운다 (PATH 에 없으면 건너뛴다). 나머지는 가짜 실행기(ffmpegRun)를 쓴다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAss, buildRender, EDIT_LIMITS, pickFont, readDoc, readProgress, sniff } from '../src/edit-render.mjs';
import { TMP_PREFIX } from '../src/images.mjs';
import { INPUT } from '../src/messages.mjs';
import { startServer, waitFor } from './helpers/harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HULBERT = path.join(HERE, '..', '..', 'maker-tests', 'fixtures', 'hulbert-edit.json');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(2000, 7)]);
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WAVEfmt '), Buffer.alloc(2000, 1)]);
const png = (w, h) => { const b = Buffer.alloc(200, 2); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const PNG = png(640, 360);

const smallDoc = (more = {}) => ({
  format: 'maker-edit', version: 1, title: '시험', width: 640, height: 360, fps: 24, seq: 9,
  assets: {
    v1: { kind: 'video', name: '비밀 이름.mp4', src: 'C:/어디/비밀 이름.mp4', duration: 2, hasAudio: true },
    s1: { kind: 'audio', name: '소리', src: 's.wav', duration: 2, hasAudio: true },
  },
  tracks: [
    { id: 't-cap', kind: 'caption', name: '자막', clips: [{ id: 'c1', start: 0.2, dur: 1, text: '첫 {줄}\n둘째 \\N 줄', x: 0.5, y: 0.88 }] },
    { id: 't-v', kind: 'video', name: '영상', volume: 1, clips: [{ id: 'a', asset: 'v1', start: 0, in: 0, dur: 1, volume: 1, x: 0.5, y: 0.5, scale: 1 }, { id: 'b', asset: 'v1', start: 1, in: 0.5, dur: 1, volume: 0, x: 0.25, y: 0.5, scale: 0.5 }] },
    { id: 't-a', kind: 'audio', name: '소리', volume: 0.5, clips: [{ id: 'm', asset: 's1', start: 0.5, in: 0, dur: 1.5, volume: 1 }] },
  ],
  ...more,
});
const raw = (doc) => Buffer.from(JSON.stringify(doc), 'utf8');
const refused = (fn, text) => assert.throws(fn, (e) => e.status === 400 && e.message === text, text);
const myFolders = () => readdirSync(tmpdir()).filter((name) => name.startsWith(`${TMP_PREFIX}${process.pid}-edit-`));

describe('편집 문서 읽기 (readDoc)', () => {
  it('헐버트 이어보기 4차: 길이 · 쓰는 재료 · 소리 나는 조각만 고른다', () => {
    const plan = readDoc(readFileSync(HULBERT));
    assert.deepEqual([plan.width, plan.height, plan.fps, plan.total], [1280, 720, 24, 233.168]);
    assert.equal(plan.visuals.length, 7);
    assert.equal(plan.sounds.length, 5, '줄 소리가 0 인 목소리만 · 배경소리만 줄은 굽지 않는다');
    assert.equal(plan.texts.length, 26);
    assert.equal(plan.assets.length, 12, '영상 7 + 섞은소리 5 — 들리지 않는 재료는 올리라고 하지 않는다');
    assert.deepEqual(plan.visuals.filter((p) => p.volume > 0).map((p) => p.start), [219.168], '다리 조각만 제 소리를 낸다');
  });

  it('모양이 틀린 문서 · 숫자가 아닌 값 · 없는 재료는 400', () => {
    refused(() => readDoc(Buffer.from('{')), INPUT.edit_shape);
    refused(() => readDoc(raw({ format: 'other' })), INPUT.edit_shape);
    const cases = [
      (d) => { d.tracks[1].clips[0].start = '0'; },
      (d) => { d.tracks[1].clips[0].dur = 1e12; },
      (d) => { d.tracks[1].clips[0].start = -1; },
      (d) => { d.tracks[1].clips[0].asset = 'constructor'; },
      (d) => { d.tracks[1].clips[0].asset = 'nope'; },
      (d) => { d.tracks[1].clips[0].scale = 0; },
      (d) => { d.tracks[1].kind = 'weird'; },
      (d) => { d.tracks[1].clips[0].asset = 's1'; },       // 영상 줄에 소리 재료
      (d) => { d.tracks[0].clips[0].text = 7; },
      (d) => { d.tracks[0].style = { size: 'big' }; },
      (d) => { d.fps = 0; },
    ];
    for (const change of cases) { const d = smallDoc(); change(d); refused(() => readDoc(raw(d)), INPUT.edit_shape); }
  });

  it('한도: 15분 · 화면 크기 · 조각 수 · 빈 문서', () => {
    const long = smallDoc(); long.tracks[1].clips[1].start = 900;
    refused(() => readDoc(raw(long)), INPUT.edit_long);
    refused(() => readDoc(raw(smallDoc({ width: 4000 }))), INPUT.edit_size);
    const many = smallDoc(); many.tracks[1].clips = Array.from({ length: EDIT_LIMITS.media + 1 }, (_, i) => ({ id: `k${i}`, asset: 'v1', start: i, in: 0, dur: 1 }));
    refused(() => readDoc(raw(many)), INPUT.edit_many);
    const empty = smallDoc(); empty.tracks[1].clips = []; empty.tracks[2].clips = [];
    refused(() => readDoc(raw(empty)), INPUT.edit_empty);
    assert.equal(readDoc(raw(smallDoc({ width: 641, height: 361 }))).width, 642, '홀수 크기는 짝수로 맞춘다');
    const huge = smallDoc(); huge.tracks[1].clips[0].scale = 5;
    refused(() => readDoc(raw(huge)), INPUT.edit_scale);
  });
});

describe('올린 파일 알아보기 (sniff)', () => {
  it('앞머리로 형식을 정한다 — 재생 목록 · 글 파일은 받지 않는다', () => {
    assert.deepEqual(sniff(MP4), { format: 'mov', ext: 'mp4', kinds: ['video', 'audio'] });
    assert.equal(sniff(WAV).format, 'wav');
    assert.equal(sniff(PNG).ext, 'png');
    assert.equal(sniff(Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00', 'latin1')).format, 'mp3');
    assert.equal(sniff(Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0])).format, 'mp3');
    assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])).ext, 'jpg');
    for (const text of ['#EXTM3U\n#EXT-X-TARGETDURATION:1\nfile:///etc/passwd', 'ffconcat version 1.0\nfile /data/hf/credentials.json', '<svg xmlns="http://www.w3.org/2000/svg">', '[Script Info]\nTitle: x\n']) {
      assert.equal(sniff(Buffer.from(text)), null, text.slice(0, 12));
    }
    assert.equal(sniff(Buffer.from('short')), null);
  });
});

describe('실행 인자 (buildRender · buildAss)', () => {
  const files = new Map([['v1', { name: 'in-0.mp4', format: 'mov', hasAudio: true }], ['s1', { name: 'in-1.wav', format: 'wav', hasAudio: true }]]);

  it('문서의 이름 · 경로는 인자에 들어가지 않고, 입력마다 형식을 못 박고 파일만 읽게 한다', () => {
    const plan = readDoc(raw(smallDoc()));
    const { args, graph, inputs } = buildRender(plan, files);
    const joined = args.join('\n');
    assert.equal(joined.includes('비밀'), false);
    assert.equal(joined.includes('어디'), false);
    assert.equal(inputs, 3);
    assert.equal(args.filter((a) => a === '-i').length, 3);
    assert.equal(args.filter((a) => a === '-protocol_whitelist').length, 3);
    assert.equal(args.filter((a) => a === '-codec_whitelist').length, 3, '입력마다 흔한 코덱만 풀게 한다');
    assert.ok(args.includes('-fs'), '구운 영상의 크기에 한도를 둔다');
    args.forEach((a, i) => { if (a === '-i') assert.match(args[i + 1], /^in-\d+\.(mp4|wav)$/); });
    assert.deepEqual(args.slice(-1), ['out.mp4']);
    assert.equal(graph.filter((g) => g.includes('overlay=')).length, 2);
    assert.ok(graph.some((g) => g.includes('overlay=x=160-w/2:y=180-h/2')), '둘째 조각은 왼쪽 1/4 자리');
    assert.ok(graph.some((g) => g.includes('scale=w=320:h=180')), '둘째 조각은 절반 크기');
    assert.ok(graph.some((g) => g.includes('amix=inputs=2')), '첫 조각의 제 소리 + 소리 줄 (둘째 조각은 소리 0)');
    assert.ok(graph.some((g) => g.includes('volume=0.5,adelay=500:all=1')), '소리 줄 크기 0.5 · 0.5초부터');
    assert.ok(graph.some((g) => g.endsWith('ass=f=subs.ass[vout]')));
  });

  it('영상에 소리가 없다고 확인되면 그 소리는 섞지 않는다 · 글자가 없으면 자막 단계를 뺀다', () => {
    const doc = smallDoc(); doc.tracks.shift();
    const plan = readDoc(raw(doc));
    const quiet = new Map(files); quiet.set('v1', { name: 'in-0.mp4', format: 'mov', hasAudio: false });
    const { args, graph } = buildRender(plan, quiet);
    assert.equal(graph.some((g) => g.includes('amix')), false);
    assert.equal(graph.some((g) => g.includes('ass=')), false);
    assert.equal(graph.filter((g) => g.includes(':a:0]')).length, 1);
    assert.ok(args.includes('[b2]'));
  });

  it('자막: 글자는 글자 그대로(꾸밈 · 줄 넘김 표시로 읽히지 않게), 없는 글꼴은 가까운 것으로', () => {
    const doc = smallDoc(); doc.tracks[0].style = { font: 'KoPub Batang', weight: 700, size: 10, color: '#d9b873' };
    const ass = buildAss(readDoc(raw(doc)));
    const line = ass.text.split('\n').find((l) => l.startsWith('Dialogue:'));
    assert.ok(line.includes('첫 \\{줄\\}\\N둘째 \\\u2060N 줄'), line);
    assert.ok(line.includes('\\pos(320,316.8)') && line.includes('\\fnNanumMyeongjo') && line.includes('\\b700') && line.includes('\\1c&H73B8D9&'), line);
    assert.ok(line.startsWith('Dialogue: 3,0:00:00.20,0:00:01.20,'));
    assert.deepEqual(ass.swaps, [{ from: 'KoPub Batang', to: 'NanumMyeongjo' }]);
    assert.equal(pickFont('pretendard'), 'Pretendard');
    assert.equal(pickFont('Some Sans; rm -rf'), 'Pretendard');
    assert.equal(pickFont(undefined), 'Pretendard');
  });

  it('진행: 마지막으로 적힌 시각 ÷ 길이', () => {
    assert.equal(readProgress('frame=1\nout_time_us=1000000\nprogress=continue\nout_time_us=5000000\nprogress=continue\n', 10), 50);
    assert.equal(readProgress('', 10), 0);
    assert.equal(readProgress('out_time_us=99000000\n', 10), 100);
  });
});

/* ---------- 경로 (가짜 실행기) ---------- */
function fakeWorld() {
  const world = { runs: [], mode: 'ok', hold: null };
  world.run = async (command, args, opts = {}) => {
    if (args[0] === '-version') return { code: 0, signal: null, timedOut: false };
    world.runs.push({ args, cwd: opts.cwd || '' });
    if (args[args.length - 1] !== 'out.mp4') return { code: world.mode === 'silent' ? 1 : 0, signal: null, timedOut: false };   // 소리 있는지 묻기
    if (world.hold) await world.hold;
    if (opts.signal && opts.signal.aborted) return { code: -1, signal: 'SIGKILL', timedOut: false };
    if (world.mode === 'fail') return { code: 1, signal: null, timedOut: false };
    if (world.mode === 'slow') return { code: -1, signal: 'SIGKILL', timedOut: true };
    writeFileSync(path.join(opts.cwd, 'progress.txt'), 'out_time_us=1000000\n');
    writeFileSync(path.join(opts.cwd, 'out.mp4'), Buffer.alloc(4096, 9));
    return { code: 0, signal: null, timedOut: false };
  };
  return world;
}
async function launch(t, world, more = {}) {
  const server = await startServer({ ffmpeg: 'ffmpeg', ffmpegRun: world.run, ...more });
  t.after(() => server.close());
  return server;
}
const upload = (server, id, n, bytes, more = {}) => server.request('POST', `/edit/asset?id=${id}&n=${n}`, { rawBody: bytes, headers: { 'content-type': 'application/octet-stream' }, ...more });
async function ready(server, doc = smallDoc()) {
  const begun = await server.request('POST', '/edit/begin', { body: doc });
  assert.equal(begun.status, 200, begun.text);
  return begun.json;
}

describe('/edit/* 경로', () => {
  it('문서 → 재료 올리기 → 굽기 → 받기, 그리고 끝나면 재료는 지운다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world);
    const health = await server.request('GET', '/health');
    assert.ok(health.json.features.includes('edit-render'));
    const job = await ready(server);
    assert.match(job.id, /^[0-9a-f]{24}$/);
    assert.deepEqual(job.need.map((x) => [x.n, x.kind]), [[0, 'audio'], [1, 'video']]);
    assert.equal(job.seconds, 2);
    assert.deepEqual(job.fonts, []);

    const early = await server.request('POST', `/edit/start?id=${job.id}`);
    assert.deepEqual([early.status, early.json.error], [409, INPUT.edit_missing]);
    const wrongKind = await upload(server, job.id, 1, WAV);
    assert.deepEqual([wrongKind.status, wrongKind.json.error], [400, INPUT.edit_kind], '영상 자리에 소리 파일');
    const playlist = await upload(server, job.id, 1, Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n'.padEnd(64, '\n')));
    assert.deepEqual([playlist.status, playlist.json.error], [400, INPUT.edit_kind]);
    assert.equal((await upload(server, job.id, 7, MP4)).json.error, INPUT.edit_order);
    assert.equal((await upload(server, job.id, 0, WAV)).json.left, 1);
    assert.equal((await upload(server, job.id, 1, MP4)).json.left, 0);
    const dir = path.join(tmpdir(), myFolders()[0]);
    assert.deepEqual(readdirSync(dir).sort(), ['in-0.wav', 'in-1.mp4'], '거절한 파일은 남기지 않는다');

    const started = await server.request('POST', `/edit/start?id=${job.id}`);
    assert.equal(started.status, 200, started.text);
    const done = await waitFor(async () => { const r = await server.request('GET', `/edit/status?id=${job.id}`); return r.json.state === 'done' ? r.json : null; }, { message: '굽기가 끝나지 않았어요' });
    assert.deepEqual([done.percent, done.bytes, done.error], [100, 4096, '']);
    const render = world.runs.find((r) => r.args[r.args.length - 1] === 'out.mp4');
    assert.equal(render.cwd, dir, '작업 폴더에서 띄운다');
    assert.ok(world.runs.some((r) => r.args.includes('null')), '소리가 있는지 먼저 물었다');
    assert.deepEqual(readdirSync(dir).sort(), ['out.mp4', 'progress.txt', 'subs.ass']);
    const file = await server.request('GET', `/edit/file?id=${job.id}`);
    assert.deepEqual([file.status, file.headers['content-type'], file.body.length], [200, 'video/mp4', 4096]);
    assert.equal((await upload(server, job.id, 0, WAV)).json.error, INPUT.edit_started);
  });

  it('남의 작업은 없는 작업이다 · 번호가 이상하면 400 · 그만두면 폴더를 지운다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world);
    const job = await ready(server);
    const other = server.mintPass();
    for (const [method, route] of [['GET', 'status'], ['GET', 'file'], ['POST', 'start'], ['POST', 'cancel']]) {
      const r = await server.request(method, `/edit/${route}?id=${job.id}`, { token: other });
      assert.deepEqual([r.status, r.json.code], [404, 'edit_gone'], route);
    }
    assert.equal((await upload(server, job.id, 0, WAV, { token: other })).json.code, 'edit_gone');
    assert.equal((await server.request('GET', '/edit/status?id=../../etc')).json.error, INPUT.edit_id);
    assert.equal((await server.request('GET', '/edit/status?id=' + 'a'.repeat(24))).json.code, 'edit_gone');
    assert.equal(myFolders().length, 1);
    assert.equal((await server.request('POST', `/edit/cancel?id=${job.id}`)).json.state, 'gone');
    assert.equal(myFolders().length, 0);
    assert.equal((await server.request('GET', `/edit/status?id=${job.id}`)).json.code, 'edit_gone');
  });

  it('굽기에 실패하면 까닭을 알려 주고, 굽는 중에 그만두면 프로그램을 멈춘다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world);
    world.mode = 'fail';
    const job = await ready(server);
    await upload(server, job.id, 0, WAV); await upload(server, job.id, 1, MP4);
    await server.request('POST', `/edit/start?id=${job.id}`);
    const failed = await waitFor(async () => { const r = await server.request('GET', `/edit/status?id=${job.id}`); return r.json.state === 'failed' ? r.json : null; });
    assert.match(failed.error, /굽지 못했어요/);
    assert.equal((await server.request('GET', `/edit/file?id=${job.id}`)).json.code, 'edit_failed');

    world.mode = 'ok';
    let release;
    world.hold = new Promise((resolve) => { release = resolve; });
    const second = await ready(server);
    await upload(server, second.id, 0, WAV); await upload(server, second.id, 1, MP4);
    await server.request('POST', `/edit/start?id=${second.id}`);
    await waitFor(async () => (await server.request('GET', `/edit/status?id=${second.id}`)).json.state === 'rendering');
    assert.equal((await server.request('GET', `/edit/file?id=${second.id}`)).json.error, INPUT.edit_pending);
    assert.equal((await server.request('POST', `/edit/cancel?id=${second.id}`)).status, 200);
    release();
    assert.equal((await server.request('GET', `/edit/status?id=${second.id}`)).json.code, 'edit_gone');
  });

  it('너무 큰 문서 · 잘못된 문서 · 굽는 프로그램이 없는 서버', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world);
    const bad = await server.request('POST', '/edit/begin', { body: { format: 'maker-edit' } });
    assert.deepEqual([bad.status, bad.json.error], [400, INPUT.edit_shape]);
    const big = await server.request('POST', '/edit/begin', { rawBody: Buffer.alloc(EDIT_LIMITS.docBytes + 1, 0x20) });
    assert.deepEqual([big.status, big.json.error], [413, INPUT.edit_doc_big]);
    assert.equal(myFolders().length, 0);
    const none = await startServer({});
    t.after(() => none.close());
    const r = await none.request('POST', '/edit/begin', { body: smallDoc() });
    assert.deepEqual([r.status, r.json.code], [503, 'edit_unsupported']);
    assert.equal((await none.request('GET', '/health')).json.features.includes('edit-render'), false);
  });

  it('그림: 너무 큰 그림 · 크기를 읽을 수 없는 그림은 받지 않는다', { timeout: 60000 }, async (t) => {
    const server = await launch(t, fakeWorld());
    const doc = smallDoc();
    doc.assets.p1 = { kind: 'image', name: '그림' };
    doc.tracks[1].clips = [{ id: 'p', asset: 'p1', start: 0, dur: 2 }]; doc.tracks[2].clips = [];
    const job = await ready(server, doc);
    assert.deepEqual(job.need.map((x) => x.kind), ['image']);
    assert.equal((await upload(server, job.id, 0, png(20000, 100))).json.error, INPUT.edit_image_big);
    assert.equal((await upload(server, job.id, 0, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]))).json.error, INPUT.edit_kind);
    assert.equal((await upload(server, job.id, 0, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(64)]))).json.error, INPUT.edit_kind);
    assert.equal((await upload(server, job.id, 0, PNG)).json.left, 0);
  });

  it('한꺼번에 올려도 재료를 합친 한도를 넘지 않는다 (올리는 중인 몫을 미리 잡아 둔다)', async () => {
    const { createEditJobs } = await import('../src/routes-edit.mjs');
    const jobs = createEditJobs({ command: 'ffmpeg', usable: () => true, log: { info() {}, warn() {}, error() {} } });
    const doc = smallDoc();
    for (let i = 0; i < 6; i += 1) { doc.assets[`x${i}`] = { kind: 'audio', name: 'x' }; doc.tracks[2].clips.push({ id: `x${i}`, asset: `x${i}`, start: 10 + i * 2, in: 0, dur: 1 }); }
    const job = jobs.begin('me', readDoc(raw(doc)));
    try {
      const given = [];
      const save = async (file, max) => { given.push(max); await new Promise((r) => setTimeout(r, 30)); throw new Error('stop here'); };
      const results = await Promise.allSettled([0, 1, 2, 3, 4, 5].map((n) => jobs.addAsset(job, n, save)));
      assert.ok(given.reduce((a, b) => a + b, 0) <= EDIT_LIMITS.jobBytes, `받겠다고 한 합: ${given}`);
      assert.ok(results.some((r) => r.status === 'rejected' && r.reason.message === INPUT.edit_total));
      assert.equal(job.reserved, 0);
    } finally { jobs.stop(); }
  });

  it('관리자가 멈춰 두면 굽기도 받지 않는다', { timeout: 60000 }, async (t) => {
    const server = await launch(t, fakeWorld(), { paused: true });
    const r = await server.request('POST', '/edit/begin', { body: smallDoc() });
    assert.deepEqual([r.status, r.json.code], [503, 'paused']);
  });

  it('서버를 끄면 굽던 것을 멈추고 폴더를 지운다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world);
    const job = await ready(server);
    await upload(server, job.id, 0, WAV);
    assert.equal(myFolders().length, 1);
    await server.close();
    assert.equal(myFolders().length, 0);
  });
});

/* ---------- 진짜 ffmpeg (있을 때만) ---------- */
const FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' }).status === 0;
describe('진짜 ffmpeg 로 굽기', { skip: FFMPEG ? false : 'ffmpeg 가 없어요' }, () => {
  it('2초짜리 편집을 실제로 구워 영상 · 소리 · 길이가 맞는 mp4 를 돌려준다', { timeout: 180000 }, async (t) => {
    const work = mkdtempSync(path.join(tmpdir(), 'edit-real-'));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const make = (args) => assert.equal(spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: work }).status, 0, args.join(' '));
    make(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'v.mp4']);
    make(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=2', 's.wav']);
    const server = await startServer({ ffmpeg: 'ffmpeg' });
    t.after(() => server.close());
    const job = await ready(server);
    assert.equal((await upload(server, job.id, 0, readFileSync(path.join(work, 's.wav')))).status, 200);
    assert.equal((await upload(server, job.id, 1, readFileSync(path.join(work, 'v.mp4')))).status, 200);
    assert.equal((await server.request('POST', `/edit/start?id=${job.id}`)).status, 200);
    const end = await waitFor(async () => { const r = await server.request('GET', `/edit/status?id=${job.id}`); return ['done', 'failed'].includes(r.json.state) ? r.json : null; }, { timeoutMs: 120000, intervalMs: 300 });
    assert.equal(end.state, 'done', end.error);
    const file = await server.request('GET', `/edit/file?id=${job.id}`);
    assert.equal(file.status, 200);
    const out = path.join(work, 'out.mp4');
    writeFileSync(out, file.body);
    const probe = spawnSync('ffmpeg', ['-hide_banner', '-i', out, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], { encoding: 'utf8' });
    assert.equal(probe.status, 0, probe.stderr);
    assert.match(probe.stderr, /Video: h264.*640x360/s);
    assert.match(probe.stderr, /Duration: 00:00:02\.0/);
    assert.equal(existsSync(out), true);
  });
});
