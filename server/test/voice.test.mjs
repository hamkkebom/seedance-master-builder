// 목소리 바꾸기 — 서버에만 있는 길 (도우미는 이 경로가 없다).
// 만든 영상을 소리 없는 참조 영상으로 붙여 Seed Audio 1.5 로 새 목소리(WAV)를 만들고, 볼 때는 원본 화면 + 새 목소리를 mp4 로 입혀 준다.
// 어떤 시험도 진짜 인터넷 · 진짜 ffmpeg 에 닿지 않는다: 받기는 가짜 전송(httpsGet), 자르기 · 입히기는 가짜 실행기(ffmpegRun).
// 기대 인자는 Higgsfield CLI 의 seed_audio_1_5 규칙에서 옮겨 적었다 (서버 코드에서 가져오지 않는다):
//   · --mode=generate 는 prompt 가 꼭 있어야 하고, 대화 다듬기를 직접 off 로 적지 않으면 「dubbing settings are only supported for translation」으로 거절된다
//   · 값 묻기는 참조 영상 없이 (가짜 번호를 넣으면 「에셋을 찾을 수 없어요」)
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';

import { assertRefusal } from './helpers/gate-util.mjs';
import { startServer, waitFor } from './helpers/harness.mjs';
import { FAKE, PARITY_LIMITS } from './helpers/parity-cases.mjs';
import { G, auditLines, callsOf, createsOf, expectInput, uniquePrompt } from './helpers/money-util.mjs';

const TEXT = Object.freeze({
  id: '원본 영상 번호가 올바르지 않습니다.',
  missing: '원본 영상을 찾지 못했어요. 「🎞 생성 결과」에 있는지 확인해 주세요.',
  pending: '영상이 다 만들어진 뒤에 목소리를 바꿀 수 있어요.',
  long: '2분이 넘는 영상은 목소리를 바꿀 수 없어요.',
  audioPending: '새 목소리가 아직 만들어지는 중이에요. 다 만들어진 뒤 다시 눌러 주세요.',
  empty: '프롬프트가 비어 있습니다.',
  dash: '프롬프트는 -로 시작할 수 없습니다.',
});
const SRC = 'a0000f11-0000-4000-8000-000000000f11';
const SRC_URL = `https://cdn.example.invalid/videos/${SRC}.mp4`;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const blob = (size) => { const bytes = randomBytes(size); return { bytes, hash: sha256(bytes) }; };
const clipToken = (clip) => `<file:mp4:${clip.bytes.length}:${clip.hash}>`;
const tailArgv = (seconds, input, output) => ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file', '-sseof', `-${seconds}`, '-i', input, '-t', String(seconds),
  '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output];
const mergeArgv = (video, audio, output) => ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file', '-i', video, '-i', audio,
  '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-af', 'apad', '-shortest', '-movflags', '+faststart', output];
const voiceArgv = (prompt, clip) => ['generate', 'create', 'seed_audio_1_5', '--mode=generate', `--prompt=${prompt}`, `--video-references=${clip}`,
  '--dialogue_enhancement=off', '--format=wav', ...G];
const costArgv = (prompt) => ['generate', 'cost', 'seed_audio_1_5', '--mode=generate', `--prompt=${prompt}`, '--dialogue_enhancement=off', '--format=wav', ...G];
const srcRow = (id = SRC, more = {}) => ({
  id, job_type: 'seedance_2_5', status: 'completed', created_at: '2026-12-09T04:00:40Z', result_url: `https://cdn.example.invalid/videos/${id}.mp4`,
  params: { aspect_ratio: '16:9', duration: 30, generate_audio: true, medias: [], prompt: '【人物设定】组长：“아직도 사주 봐?”', resolution: '720p' }, ...more,
});
const voiceRow = (id, more = {}) => ({
  id, job_type: 'seed_audio_1_5', status: 'completed', created_at: '2026-12-09T05:00:00Z', result_url: `https://cdn.example.invalid/audio/${id}.wav`,
  params: { mode: 'generate', prompt: '[Speakers] …', medias: [] }, ...more,
});
const MINE = `seedance-server-${process.pid}-`;
const myFolders = () => readdirSync(tmpdir()).filter((name) => name.startsWith(MINE));

function fakeWorld({ probe = true } = {}) {
  const world = { video: blob(64 * 1024), audio: blob(16 * 1024), fetched: [], runs: [], mergeMode: 'ok' };
  world.httpsGet = async (url, opts = {}) => {
    world.fetched.push({ url, accept: opts.accept });
    const audio = /\.wav$/.test(url);
    const body = audio ? world.audio.bytes : world.video.bytes;
    return { status: 200, headers: { 'content-type': audio ? 'audio/wav' : 'video/mp4', 'content-length': String(body.length) }, body };
  };
  world.run = async (command, args, opts = {}) => {
    if (args.length === 1 && args[0] === '-version') return probe ? { code: 0, signal: null, timedOut: false } : { code: -1, signal: null, timedOut: false, spawnError: 'ENOENT' };
    const inputs = args.flatMap((a, i) => (a === '-i' ? [args[i + 1]] : []));
    const output = args[args.length - 1];
    const run = { command, args: [...args], inputs, output, timeoutMs: opts.timeoutMs, hashes: inputs.map((f) => (existsSync(f) ? sha256(readFileSync(f)) : null)), made: null };
    world.runs.push(run);
    if (inputs.length === 2 && world.mergeMode === 'fail') return { code: 1, signal: null, timedOut: false };
    run.made = blob(8 * 1024);
    writeFileSync(output, run.made.bytes);
    return { code: 0, signal: null, timedOut: false };
  };
  world.reset = () => { world.fetched.length = 0; world.runs.length = 0; };
  return world;
}

async function launch(t, world, more = {}) {
  const server = await startServer({ limits: PARITY_LIMITS, ffmpeg: 'ffmpeg', ffmpegRun: world.run, httpsGet: world.httpsGet, ...more });
  t.after(() => server.close());
  return server;
}
const post = (server, path, body, more = {}) => server.request('POST', path, { body, ...more });

describe('목소리 바꾸기 (/voice/* · /list 의 목소리 변경본 · /health 의 voice)', { concurrency: 1 }, () => {
  it('/health 는 ffmpeg 가 실행될 때만 voice 를 알린다', { timeout: 60000 }, async (t) => {
    const on = await launch(t, fakeWorld());
    assert.ok((await on.request('GET', '/health')).json.features.includes('voice'));
    const off = await launch(t, fakeWorld({ probe: false }));
    assert.equal((await off.request('GET', '/health')).json.features.includes('voice'), false);
  });

  it('만들기: 원본을 받아 소리 없이 다시 인코딩해 참조 영상으로 붙이고, 원본 번호를 기록해 목록에 목소리 변경본으로 보인다', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { limits: { ...PARITY_LIMITS, jobCredits: 100000 }, scenario: { [`generate get ${SRC}`]: { out: srcRow() } } });
    const prompt = uniquePrompt('Korean office ad, 30 seconds. Speak only the dialogue.');
    const r = await post(server, '/voice/generate', { source: SRC, prompt }, { headers: { 'x-maker-client': 'client-voice-1' } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(world.fetched.map((f) => f.url), [SRC_URL]);
    assert.equal(world.runs.length, 1);
    const [cut] = world.runs;
    assert.deepEqual(cut.args, tailArgv(30, cut.inputs[0], cut.output), '영상 전체(30초)를 소리 없이');
    const calls = createsOf(server);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].argv, voiceArgv(prompt, clipToken(cut.made)));
    assert.deepEqual(callsOf(server, 'generate cost').map((c) => c.argv), [costArgv(prompt)], '크레딧은 참조 영상 없이 묻는다');
    await waitFor(() => myFolders().length === 0, { timeoutMs: 3000, message: '임시 폴더가 남았어요' });
    const state = server.files.readState();
    assert.equal(state.jobs[r.json.id].s, SRC, '원본 영상 번호를 적는다');
    assert.equal(state.video.count, 1, '한도는 영상 하나로 센다');
    assert.equal(state.video.seconds, 0, '길이는 세지 않는다');
    const [line] = auditLines(server);
    assert.equal(line.voice, true);
    assert.equal(line.source, SRC);
    // 목록: 영상 목록 + 이 서버가 만든 목소리 변경본만
    const stranger = randomUUID();
    server.setScenario({ 'generate list --audio': { out: [voiceRow(r.json.id), voiceRow(stranger)] } });
    server.resetCalls();
    const list = await server.request('GET', '/list', { headers: { 'x-maker-client': 'client-voice-1' } });
    assert.equal(list.status, 200, list.text);
    const voices = list.json.items.filter((item) => item.job_type === 'voice');
    assert.deepEqual(voices.map((v) => [v.id, v.voice.source, v.mine, v.video_url]), [[r.json.id, SRC, true, '']]);
    assert.ok(list.json.items.some((item) => item.job_type !== 'voice'), '영상 목록도 그대로 있다');
  });

  it('영상 길이를 그대로 따른다: 45초 영상은 45초 전체를 참조 영상으로 붙이고, 자르는 시간도 길이만큼 더 준다', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const long = randomUUID();
    const server = await launch(t, world, {
      limits: { ...PARITY_LIMITS, jobCredits: 100000 },
      scenario: { [`generate get ${long}`]: { out: srcRow(long, { job_type: 'happy_wan', params: { duration: 45, aspect_ratio: '16:9', prompt: 'x' } }) } },
    });
    const src = await server.request('GET', `/voice/source?id=${long}`);
    assert.equal(src.json.duration, 45, '원본 길이를 줄이지 않고 알린다');
    const r = await post(server, '/voice/generate', { source: long, prompt: uniquePrompt('Korean dubbing, 45 seconds. Speak only the dialogue.') });
    assert.equal(r.status, 200, r.text);
    const [cut] = world.runs;
    assert.deepEqual(cut.args, tailArgv(45, cut.inputs[0], cut.output), '영상 전체(45초)를 소리 없이');
    assert.equal(cut.timeoutMs, 110000, '길이만큼 더 주되(45초 × 2.5초) 답할 기한 안인 110초에서 멈춘다');
  });

  it('크레딧 한도는 견적 × 1.8 로 센다 — 견적 6 이면 10.8 이라 한 건 한도 10 을 넘어 받지 않는다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { limits: { ...PARITY_LIMITS, jobCredits: 10 }, scenario: { [`generate get ${SRC}`]: { out: srcRow() }, 'generate cost': { out: { credits: 6 } } } });
    assertRefusal(await post(server, '/voice/generate', { source: SRC, prompt: uniquePrompt('Korean ad. Speak only the dialogue.') }), 'job_too_costly', { vars: { limit: 10 } });
    assert.equal(createsOf(server).length, 0, '만들지 않는다');
  });

  it('목소리 변경본을 만든 적이 없으면 소리 목록은 묻지 않는다', { timeout: 60000 }, async (t) => {
    const server = await launch(t, fakeWorld());
    server.resetCalls();
    assert.equal((await server.request('GET', '/list')).status, 200);
    assert.equal(server.cliCommands().filter((c) => c === 'generate list').length, 1);
    assert.equal(server.cliCalls().some((c) => c.argv.includes('--audio')), false);
  });

  it('거절: 번호 · 프롬프트 · 원본 작업 상태 · 2분 넘는 영상 · ffmpeg 없음 — 받지도 만들지도 않는다', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const making = randomUUID(), long = randomUUID(), board = randomUUID();
    const server = await launch(t, world, {
      timing: { jobTtlMs: 1 },
      scenario: {
        [`generate get ${SRC}`]: { out: srcRow() },
        [`generate get ${making}`]: { out: srcRow(making, { status: 'in_progress', result_url: null }) },
        [`generate get ${long}`]: { out: srcRow(long, { job_type: 'happy_wan', params: { duration: 121, prompt: 'x' } }) },
        [`generate get ${board}`]: { out: srcRow(board, { job_type: 'gpt_image_2_6' }) },
      },
    });
    const rows = [
      ['번호 아님', { source: 'abc', prompt: 'p' }, 400, TEXT.id],
      ['번호 없음', { prompt: 'p' }, 400, TEXT.id],
      ['프롬프트 없음', { source: SRC, prompt: '  ' }, 400, TEXT.empty],
      ['프롬프트가 -로 시작', { source: SRC, prompt: '-x' }, 400, TEXT.dash],
      ['없는 작업', { source: FAKE.missing, prompt: 'p' }, 400, TEXT.missing],
      ['콘티 그림', { source: board, prompt: 'p' }, 400, TEXT.missing],
      ['아직 만드는 중', { source: making, prompt: 'p' }, 409, TEXT.pending],
      ['2분 넘는 영상', { source: long, prompt: 'p' }, 400, TEXT.long],
    ];
    for (const [name, body, status, text] of rows) {
      world.reset();
      server.resetCalls();
      expectInput(await post(server, '/voice/generate', body), status, text, name);
      assert.equal(createsOf(server).length, 0, name);
      assert.deepEqual([world.fetched.length, world.runs.length], [0, 0], name);
    }
    const off = await launch(t, fakeWorld({ probe: false }), { scenario: { [`generate get ${SRC}`]: { out: srcRow() } } });
    off.resetCalls();
    assertRefusal(await post(off, '/voice/generate', { source: SRC, prompt: 'p' }), 'voice_unsupported');
    assert.equal(createsOf(off).length, 0);
  });

  it('/voice/source 는 전체 프롬프트와 길이를, /voice/cost 는 값만 준다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const longPrompt = '镜头 1(0-5秒)：A说：{고민 있어?}。'.repeat(40);
    const server = await launch(t, world, { scenario: { [`generate get ${SRC}`]: { out: srcRow(SRC, { params: { duration: 15, aspect_ratio: '9:16', prompt: longPrompt } }) }, 'generate cost': { out: { credits: 4.76 } } } });
    const src = await server.request('GET', `/voice/source?id=${SRC}`);
    assert.equal(src.status, 200, src.text);
    assert.deepEqual([src.json.prompt, src.json.duration, src.json.aspect_ratio], [longPrompt, 15, '9:16']);
    server.resetCalls();
    const cost = await post(server, '/voice/cost', { prompt: 'Speak only the dialogue.' });
    assert.equal(cost.status, 200, cost.text);
    assert.equal(cost.json.credits, 8.57);   // 4.76 × 1.8 (참조 영상을 붙이면 실제로 더 든다) — 올림
    assert.equal(cost.json.base, 4.76);
    assert.deepEqual(callsOf(server, 'generate cost').map((c) => c.argv), [costArgv('Speak only the dialogue.')]);
    assert.equal(createsOf(server).length, 0, '값만 묻는다');
  });

  it('/voice/video: 원본 화면 + 새 목소리를 입혀 mp4 로 주고, 30분 동안은 다시 받지 않는다. 이 서버가 만든 것만', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { scenario: { [`generate get ${SRC}`]: { out: srcRow() } } });
    const made = await post(server, '/voice/generate', { source: SRC, prompt: uniquePrompt('voice show') });
    assert.equal(made.status, 200, made.text);
    const id = made.json.id;
    const pendingRow = voiceRow(id, { status: 'in_progress', result_url: null });
    server.setScenario({ [`generate get ${SRC}`]: { out: srcRow() }, [`generate get ${id}`]: { out: pendingRow } });
    expectInput(await server.request('GET', `/voice/video?id=${id}`), 409, TEXT.audioPending, '아직 만드는 중');
    server.setScenario({ [`generate get ${SRC}`]: { out: srcRow() }, [`generate get ${id}`]: { out: voiceRow(id) } });
    await new Promise((resolve) => { setTimeout(resolve, 5200); });   // 작업 읽기 5초 기억이 지나게
    world.reset();
    const r = await server.request('GET', `/voice/video?id=${id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.headers['content-type'], 'video/mp4');
    assert.equal(Number(r.headers['content-length']), 8 * 1024);
    assert.deepEqual(world.fetched.map((f) => f.url).sort(), [`https://cdn.example.invalid/audio/${id}.wav`, SRC_URL].sort());
    assert.match(world.fetched.find((f) => f.url.endsWith('.wav')).accept, /audio\/wav/);
    assert.equal(world.runs.length, 1);
    const [merge] = world.runs;
    assert.deepEqual(merge.args, mergeArgv(merge.inputs[0], merge.inputs[1], merge.output));
    assert.deepEqual(merge.hashes, [world.video.hash, world.audio.hash], '받은 원본 영상과 새 목소리를 그대로 입힌다');
    world.reset();
    const again = await server.request('GET', `/voice/video?id=${id}`);
    assert.equal(again.status, 200);
    assert.deepEqual([world.fetched.length, world.runs.length], [0, 0], '두 번째는 기억한 것을 준다');
    assertRefusal(await server.request('GET', `/voice/video?id=${randomUUID()}`), 'voice_not_ours');
    expectInput(await server.request('GET', '/voice/video?id=abc'), 400, '값이 올바르지 않습니다.', '번호 아님');
  });

  it('/voice/video: 입히기에 실패하면 voice_merge 로 답하고 임시 폴더를 지운다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { scenario: { [`generate get ${SRC}`]: { out: srcRow() } } });
    const made = await post(server, '/voice/generate', { source: SRC, prompt: uniquePrompt('voice merge fail') });
    assert.equal(made.status, 200, made.text);
    server.setScenario({ [`generate get ${SRC}`]: { out: srcRow() }, [`generate get ${made.json.id}`]: { out: voiceRow(made.json.id) } });
    world.mergeMode = 'fail';
    assertRefusal(await server.request('GET', `/voice/video?id=${made.json.id}`), 'voice_merge');
    await waitFor(() => myFolders().length === 0, { timeoutMs: 3000, message: '임시 폴더가 남았어요' });
  });
});
