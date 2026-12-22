// 앞 편 영상 이어 받기 (긴 노래 영상을 30초씩 나눠 만들 때) — 서버에만 있는 길이다. 도우미(tools/hf-helper.mjs)는 prev 를 받지 않는다.
// POST /generate 의 prev: { job, seconds? } → 서버가 앞 편의 완성 영상을 받아 끝 N초(기본 15초)를 다시 인코딩해 잘라 --video-references 로 넘긴다.
// 어떤 시험도 진짜 인터넷 · 진짜 ffmpeg 에 닿지 않는다: 받기는 가짜 전송(httpsGet), 자르기는 가짜 실행기(ffmpegRun)를 끼운다.
// 기대 값은 Higgsfield CLI 1.1.20 의 인자 규칙과 이번 기능의 약속에서 옮겨 적었다 (서버 코드에서 가져오지 않는다):
//   · Seedance 는 참조(사진 · 영상 · 노래)가 하나라도 있으면 --mode=omni_reference 가 한 번 필요하다. 순서: 사진 → 영상 → 노래 → 초안
//   · 참조 영상은 2~30초 — 그래서 끝부분만 자른다. 그대로 복사하면 키프레임에 맞춰 길어질 수 있어 다시 인코딩한다. 소리는 뺀다(-an)
//   · MAGI-2 는 --mode 가 없고, 첫 장면 · 끝 장면 사진과 참조를 함께 받지 않는다
//   · 작업의 params.medias 에 참조 영상은 role 'video' · data.type 'video_input' 으로 들어 있다
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import { createVideoFetcher, FetchError } from '../src/fetch-image.mjs';
import { createPrevClipper, runProgram } from '../src/prev-clip.mjs';
import { mediaIds, songIds, toItem, videoIds } from '../src/routes-video.mjs';
import { assertRefusal } from './helpers/gate-util.mjs';
import { encodeSeed, makeCredentials, startServer, waitFor } from './helpers/harness.mjs';
import { FAKE, PARITY_LIMITS, fileToken, makePhotos } from './helpers/parity-cases.mjs';
import { G, auditLines, callsOf, createsOf, deferred, expectInput, foldersHolding, uniquePhoto, uniquePrompt, videoArgv, videoBody, videoCostArgv } from './helpers/money-util.mjs';

const PREV_TEXT = Object.freeze({
  id: '앞 편 영상 번호가 올바르지 않습니다.',
  seconds: '앞 편에서 가져올 길이는 2~30초여야 합니다.',
  missing: '앞 편 영상을 찾지 못했어요. 「🎞 만든 영상」에 있는지 확인해 주세요.',
  pending: '앞 편 영상이 아직 만들어지는 중이에요. 다 만들어진 뒤 다시 보내 주세요.',
  frames: 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 앞 편 영상을 함께 쓸 수 없어요.',
});
const BASE_FEATURES = Object.freeze(['video', 'board', 'board-ref', 'song-ref', 'user-accounts', 'credits', 'happy-wan', 'ref-video', 'upload', 'ref-audio', 'board-quality', 'muse-video', 'ref-all', 'kling-video']);
const PREV = 'a0000f01-0000-4000-8000-000000000f01';
const PREV_URL = `https://cdn.example.invalid/videos/${PREV}.mp4`;
const VIDEO_ID = 'e0000002-0000-4000-8000-000000000002';   // 초안에 붙어 있던 참조 영상의 미디어 번호
const SONG_ID = 'e0000001-0000-4000-8000-000000000001';
const IMAGE_PLACE = '--image-references=00000000-0000-4000-8000-000000000000';
const SONG_PLACE = '--audio-references=00000000-0000-4000-8000-000000000050';
const VIDEO_PLACE = '--video-references=00000000-0000-4000-8000-000000000060';   // 사진(0~49) · 소리(50~59)와 겹치지 않는 자리
const SECOND = 'second-team@example.com';
const SLOT2_DIR = `${path.sep}hf-2${path.sep}`;
const tagOf = (email) => createHash('sha256').update(email).digest('hex').slice(0, 16);   // 작업 기록의 계정 꼬리표

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const blob = (size) => { const bytes = randomBytes(size); return { bytes, hash: sha256(bytes) }; };
const clipToken = (clip) => `<file:mp4:${clip.bytes.length}:${clip.hash}>`;   // 가짜 CLI 가 영상 파일을 기록에 적는 모양
const post = (server, body, more = {}) => server.request('POST', '/generate', { body, ...more });
const tailArgv = (seconds, input, output) => ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file', '-sseof', `-${seconds}`, '-i', input, '-t', String(seconds),
  '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output];
const prevRow = (id = PREV, more = {}) => ({
  id, job_type: 'seedance_2_5', status: 'completed', created_at: '2026-12-04T10:00:00Z', result_url: `https://cdn.example.invalid/videos/${id}.mp4`,
  params: { aspect_ratio: '9:16', duration: 30, generate_audio: false, medias: [], prompt: '노래 영상 1편', resolution: '720p' }, ...more,
});
const media = (id) => ({ data: { id, type: 'media_input', url: `https://cdn.example.invalid/inputs/${id}.png` }, role: 'image' });
const tune = (id) => ({ data: { folder_id: null, id, type: 'audio_input', url: `https://cdn.example.invalid/inputs/${id}.wav` }, role: 'audio' });
const clipMedia = (id) => ({ data: { id, type: 'video_input', url: `https://cdn.example.invalid/inputs/${id}.mp4` }, role: 'video' });

// 이 시험만 아는 WAV (song.test.mjs 와 같은 모양) — 16비트 PCM
function wav(seconds, { rate = 8000 } = {}) {
  const data = randomBytes(Math.round(seconds * rate) * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(data.length, 40);
  const bytes = Buffer.concat([head, data]);
  return { url: `data:audio/wav;base64,${bytes.toString('base64')}`, token: `<file:wav:${bytes.length}:${sha256(bytes)}>` };
}

// 서버는 이 시험 프로세스 안에서 돈다 → 서버가 만든 임시 폴더는 이름에 이 프로세스 번호가 들어 있다 (사진 · 노래 · 앞 편 영상 모두).
// 이 파일의 시험은 하나씩 돈다(concurrency 1) — 요청이 끝난 뒤에는 그런 폴더가 하나도 없어야 한다
const MINE = `seedance-server-${process.pid}-`;
const myFolders = () => readdirSync(tmpdir()).filter((name) => name.startsWith(MINE));
const waitForNoFolders = (where) => waitFor(() => myFolders().length === 0, { timeoutMs: 3000, message: () => `${where}: 임시 폴더가 남아 있어요 ${myFolders().join(', ')}` });

// 가짜 바깥 세상: 영상을 주는 전송(httpsGet)과 ffmpeg 대신 도는 실행기(run). 기록을 남긴다
function fakeWorld({ probe = true } = {}) {
  const world = {
    source: blob(64 * 1024),   // 앞 편 영상이라고 줄 내용
    fetched: [], probes: [], cuts: [],
    respond: null,             // (url) => 답 — 없으면 source 를 video/mp4 로
    gate: null,                // (url) => Promise — 답하기 전에 기다린다
    cutMode: 'ok',             // 'ok' | 'fail' | 'timeout' | 'tiny' | 'missing'
  };
  world.httpsGet = async (url, opts = {}) => {
    world.fetched.push({ url, accept: opts.accept });
    if (world.gate) await world.gate(url);
    if (world.respond) return world.respond(url);
    return { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(world.source.bytes.length) }, body: world.source.bytes };
  };
  world.run = async (command, args, opts = {}) => {
    if (args.length === 1 && args[0] === '-version') {
      world.probes.push(command);
      return probe ? { code: 0, signal: null, timedOut: false } : { code: -1, signal: null, timedOut: false, spawnError: 'ENOENT' };
    }
    const input = args[args.indexOf('-i') + 1];
    const output = args[args.length - 1];
    const cut = { command, args: [...args], input, output, timeoutMs: opts.timeoutMs, inputHash: existsSync(input) ? sha256(readFileSync(input)) : null, clip: null };
    world.cuts.push(cut);
    if (world.cutMode === 'timeout') return { code: -1, signal: 'SIGKILL', timedOut: true };
    if (world.cutMode === 'missing') return { code: -1, signal: null, timedOut: false, spawnError: 'ENOENT' };
    cut.clip = blob(world.cutMode === 'tiny' ? 10 : world.cutMode === 'fail' ? 2048 : 8 * 1024);   // 실패해도 반쯤 쓴 파일이 남을 수 있다
    writeFileSync(output, cut.clip.bytes);
    return world.cutMode === 'fail' ? { code: 1, signal: null, timedOut: false } : { code: 0, signal: null, timedOut: false };
  };
  world.reset = () => { world.fetched.length = 0; world.cuts.length = 0; };
  return world;
}

async function launch(t, world, more = {}) {
  const server = await startServer({ limits: PARITY_LIMITS, ffmpeg: 'ffmpeg', ffmpegRun: world.run, httpsGet: world.httpsGet, ...more });
  t.after(() => server.close());
  return server;
}

// 거절된 요청: 받지도(또는 받기만) · 자르지도 · 만들지도 않았고, 보낸 사진 폴더도 남지 않았다
async function assertNothingMade(server, world, where, { fetched = 0, cuts = 0, photos = [] } = {}) {
  assert.equal(createsOf(server).length, 0, `${where}: 만들기를 띄우지 않는다`);
  assert.equal(world.fetched.length, fetched, `${where}: 앞 편 영상을 받으러 간 수`);
  assert.equal(world.cuts.length, cuts, `${where}: 자르기를 띄운 수`);
  for (const photo of photos) assert.deepEqual(foldersHolding(photo), [], `${where}: 먼저 풀어 둔 사진 폴더도 지운다`);
  await waitForNoFolders(where);
}

describe('앞 편 영상 이어 받기 (POST /generate 의 prev · /cost?videos · /health 의 prev-ref)', { concurrency: 1 }, () => {
  it('prev 를 붙이면 앞 편 영상을 받아 끝 N초(기본 15초)를 잘라 --video-references 로 넘기고, 끝나면 임시 파일을 모두 지운다', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, {
      limits: { ...PARITY_LIMITS, jobCredits: 100000 },   // 크레딧을 먼저 묻는 서버 — 묻는 인자에도 영상 자리가 들어간다
      scenario: { [`generate get ${PREV}`]: { out: prevRow() } },
    });
    const [p1, p2] = makePhotos(2, 'mixed');
    const MAGI = { model: 'magi_2', resolution: '1080p' };
    const rows = [
      ['Seedance + 앞 편 (기본 15초)', {}, () => ({}), 15, (c) => ['--mode=omni_reference', `--video-references=${c}`], {}],
      ['seconds 8', { seconds: 8 }, () => ({}), 8, (c) => ['--mode=omni_reference', `--video-references=${c}`], {}],
      ['seconds 2 (가장 짧게)', { seconds: 2 }, () => ({}), 2, (c) => ['--mode=omni_reference', `--video-references=${c}`], {}],
      ['seconds 30 (가장 길게)', { seconds: 30 }, () => ({}), 30, (c) => ['--mode=omni_reference', `--video-references=${c}`], {}],
      ['seconds null 은 기본값', { seconds: null }, () => ({}), 15, (c) => ['--mode=omni_reference', `--video-references=${c}`], {}],
      ['사진 + 앞 편 + 노래: --mode 는 한 번, 사진 → 영상 → 노래', {}, (s) => ({ images: [p1, p2], audio: s.url, generate_audio: false }), 15,
        (c, s) => ['--mode=omni_reference', `--image-references=${fileToken(p1)}`, `--image-references=${fileToken(p2)}`, `--video-references=${c}`, `--audio-references=${s.token}`], { audio: false }],
      ['Seedance 첫/끝 장면 + 앞 편', {}, () => ({ images: [p1, p2], frames: true }), 15,
        (c) => ['--mode=omni_reference', `--start-image=${fileToken(p1)}`, `--end-image=${fileToken(p2)}`, `--video-references=${c}`], {}],
      ['Seedance 초안 + 앞 편: --draft 는 맨 뒤', {}, () => ({ draft: true }), 15, (c) => ['--mode=omni_reference', `--video-references=${c}`, '--draft=true'], {}],
      ['MAGI-2 + 앞 편: --mode 없음', {}, () => ({ model: 'magi_2' }), 15, (c) => ['--enhance_prompt=false', `--video-references=${c}`], MAGI],
      ['MAGI-2 + 참조 사진 + 앞 편', {}, () => ({ model: 'magi_2', images: [p1] }), 15,
        (c) => ['--enhance_prompt=false', `--image-references=${fileToken(p1)}`, `--video-references=${c}`], MAGI],
    ];
    let costsSeen = 0;
    for (const [name, prevMore, change, seconds, extra, opts] of rows) {
      world.reset();
      server.resetCalls();
      const song = wav(4.8);
      const prompt = uniquePrompt(name);
      const r = await post(server, { ...videoBody(prompt), ...change(song), prev: { job: PREV, ...prevMore } });
      assert.equal(r.status, 200, `${name}: ${r.status} ${r.text}`);
      // 받기: 앞 편 작업의 결과 주소 하나를, 영상으로 달라고
      assert.deepEqual(world.fetched.map((f) => f.url), [PREV_URL], name);
      assert.match(world.fetched[0].accept, /video\/mp4/, name);
      // 자르기: 끝 N초 · 소리 없이 · 다시 인코딩. 받은 파일 그대로를 자르고, 둘 다 사진과 같은 임시 폴더에 둔다
      assert.equal(world.cuts.length, 1, name);
      const [cut] = world.cuts;
      assert.equal(cut.command, 'ffmpeg', name);
      assert.deepEqual(cut.args, tailArgv(seconds, cut.input, cut.output), name);
      assert.equal(cut.timeoutMs, 60000, `${name}: 자르기는 60초 안에`);
      assert.equal(cut.inputHash, world.source.hash, `${name}: 받은 영상 그대로를 자른다`);
      assert.ok(path.isAbsolute(cut.input) && path.basename(path.dirname(cut.input)).startsWith(MINE), `${name}: ${cut.input}`);
      assert.equal(path.dirname(cut.output), path.dirname(cut.input), name);
      assert.ok(cut.output.endsWith('.mp4') && cut.output !== cut.input, name);
      // 만들기: 자른 영상을 --video-references 로
      const calls = createsOf(server);
      assert.equal(calls.length, 1, `${name}: 만들기는 한 번`);
      const want = extra(clipToken(cut.clip), song);
      assert.deepEqual(calls[0].argv, [...videoArgv(prompt, { ...opts, extra: want }), ...G], name);
      assert.equal(calls[0].argv.filter((a) => a === '--mode=omni_reference').length, want.includes('--mode=omni_reference') ? 1 : 0, `${name}: --mode 는 한 번만`);
      assert.deepEqual(calls[0].files.filter((f) => f.flag === '--video-references').map((f) => f.sha256), [cut.clip.hash], name);
      for (const call of callsOf(server, 'generate cost')) {
        costsSeen += 1;
        assert.ok(call.argv.includes(VIDEO_PLACE), `${name}: 크레딧을 물을 때도 영상 자리를 넣는다 ${JSON.stringify(call.argv)}`);
      }
      await waitForNoFolders(name);
    }
    assert.ok(costsSeen >= 1, '크레딧 확인이 한 번은 있었다');
    // 감사 로그: 앞 편 영상을 쓴 만들기에만 prev 칸
    const lines = auditLines(server);
    assert.equal(lines.length, rows.length);
    assert.ok(lines.every((line) => line.prev === true), '앞 편 영상을 쓴 만들기는 prev: true');
    // 빈 값은 「앞 편 없음」 — 받지도 자르지도 않고, 로그에 prev 칸도 없다
    for (const empty of ['', null]) {
      world.reset();
      server.resetCalls();
      const prompt = uniquePrompt(`빈 prev ${JSON.stringify(empty)}`);
      const r = await post(server, { ...videoBody(prompt), prev: empty });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(createsOf(server)[0].argv, [...videoArgv(prompt), ...G]);
      assert.deepEqual([world.fetched.length, world.cuts.length], [0, 0]);
      const [last] = auditLines(server).filter((line) => line.job === r.json.id);
      assert.equal('prev' in last, false, '앞 편 영상이 없으면 칸도 없다');
    }
  });

  it('받은 원본은 자르자마자 지우고, 자른 영상은 만들기가 끝난 뒤에 지운다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { scenario: { [`generate get ${PREV}`]: { out: prevRow() }, 'generate create': { delayMs: 1500 } } });
    const pending = post(server, { ...videoBody(uniquePrompt('원본 지우기')), prev: { job: PREV } });
    await waitFor(() => world.cuts.length === 1 && world.cuts[0].clip && existsSync(world.cuts[0].output) && !existsSync(world.cuts[0].input),
      { timeoutMs: 15000, intervalMs: 5, message: '만들기가 도는 동안: 자른 영상은 있고 받은 원본은 없어야 해요' });
    const r = await pending;
    assert.equal(r.status, 200, r.text);
    assert.equal(existsSync(world.cuts[0].output), false, '만들기가 끝나면 자른 영상도 지운다');
    await waitForNoFolders('끝난 뒤');
  });

  it('prev 모양 검사: 번호 · 길이 — 거절하면 받지도 자르지도 띄우지도 않는다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { scenario: { [`generate get ${PREV}`]: { out: prevRow() } } });
    const refused = [
      ['글', 'abc', PREV_TEXT.id], ['번호 글', PREV, PREV_TEXT.id], ['배열', [PREV], PREV_TEXT.id], ['숫자', 7, PREV_TEXT.id], ['false', false, PREV_TEXT.id],
      ['job 없음', {}, PREV_TEXT.id], ['job 이 UUID 아님', { job: 'not-a-uuid' }, PREV_TEXT.id], ['job 이 숫자', { job: 12345 }, PREV_TEXT.id],
      ['job 이 글로 바꿀 수 없는 값', { job: { toString: 1 } }, PREV_TEXT.id],
      ['seconds 1', { job: PREV, seconds: 1 }, PREV_TEXT.seconds], ['seconds 31', { job: PREV, seconds: 31 }, PREV_TEXT.seconds],
      ['seconds 0', { job: PREV, seconds: 0 }, PREV_TEXT.seconds], ['seconds -15', { job: PREV, seconds: -15 }, PREV_TEXT.seconds],
      ['seconds 2.5', { job: PREV, seconds: 2.5 }, PREV_TEXT.seconds], ['seconds 글 "15"', { job: PREV, seconds: '15' }, PREV_TEXT.seconds],
      ['seconds false', { job: PREV, seconds: false }, PREV_TEXT.seconds],
    ];
    for (const [name, prev, text] of refused) {
      world.reset();
      server.resetCalls();
      const photo = uniquePhoto('png');
      expectInput(await post(server, { ...videoBody(uniquePrompt(name)), images: [photo.url], prev }), 400, text, name);
      assert.deepEqual(server.cliCalls(), [], `${name}: 작업을 읽지도 않는다`);
      await assertNothingMade(server, world, name, { photos: [photo] });
    }
  });

  it('앞 편 작업 검사: 없음 · 영상이 아님 · 결과 주소 · 아직 만드는 중(409) · MAGI-2 첫/끝 장면 — 받지 않고 사진도 지운다. 409 뒤 다 되면 같은 요청을 다시 받는다', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const board = randomUUID(), plainHttp = randomUUID(), making = randomUUID(), failed = randomUUID(), magi = randomUUID();
    const scenario = {
      [`generate get ${PREV}`]: { out: prevRow() },
      [`generate get ${board}`]: { out: prevRow(board, { job_type: 'gpt_image_2_6', result_url: `https://cdn.example.invalid/images/${board}.png` }) },
      [`generate get ${plainHttp}`]: { out: prevRow(plainHttp, { result_url: `http://cdn.example.invalid/videos/${plainHttp}.mp4` }) },
      [`generate get ${making}`]: { out: prevRow(making, { status: 'in_progress', result_url: null }) },
      [`generate get ${failed}`]: { out: prevRow(failed, { status: 'failed', result_url: null }) },
      [`generate get ${magi}`]: { out: prevRow(magi, { job_type: 'magi_2' }) },
    };
    const server = await launch(t, world, { timing: { jobTtlMs: 1 }, scenario });
    const refused = [
      ['없는 작업', FAKE.missing, 400, PREV_TEXT.missing],
      ['콘티 그림 작업', board, 400, PREV_TEXT.missing],
      ['https 가 아닌 결과 주소', plainHttp, 400, PREV_TEXT.missing],
      ['아직 만드는 중', making, 409, PREV_TEXT.pending],
      ['실패한 작업', failed, 409, PREV_TEXT.pending],
    ];
    for (const [name, id, status, text] of refused) {
      world.reset();
      server.resetCalls();
      const photo = uniquePhoto('jpeg');
      expectInput(await post(server, { ...videoBody(uniquePrompt(name)), images: [photo.url], prev: { job: id } }), status, text, name);
      await assertNothingMade(server, world, name, { photos: [photo] });
    }
    // MAGI-2 + 첫/끝 장면 + 앞 편 → 거절 (작업을 읽지도 않는다), 먼저 풀어 둔 사진도 지운다
    world.reset();
    server.resetCalls();
    const photos = [uniquePhoto('png'), uniquePhoto('webp')];
    expectInput(await post(server, { ...videoBody(uniquePrompt('MAGI 첫끝')), model: 'magi_2', images: photos.map((p) => p.url), frames: true, prev: { job: PREV } }),
      400, PREV_TEXT.frames, 'MAGI-2 첫/끝 + 앞 편');
    assert.deepEqual(server.cliCalls(), []);
    await assertNothingMade(server, world, 'MAGI-2 첫/끝 + 앞 편', { photos });
    // MAGI-2 로 만든 앞 편도 영상이다
    world.reset();
    server.resetCalls();
    const fromMagi = await post(server, { ...videoBody(uniquePrompt('MAGI 앞 편')), prev: { job: magi } });
    assert.equal(fromMagi.status, 200, fromMagi.text);
    assert.equal(world.cuts.length, 1);
    // 409 뒤에 다 되면 같은 본문을 그대로 다시 보내도 받는다 (같은 요청 표에서 빠졌다 — 「접수 중」으로 막지 않는다)
    const body = { ...videoBody(uniquePrompt('다 되면 다시')), prev: { job: making } };
    expectInput(await post(server, body), 409, PREV_TEXT.pending, '아직');
    server.setScenario({ ...scenario, [`generate get ${making}`]: { out: prevRow(making) } });
    world.reset();
    server.resetCalls();
    const again = await post(server, body);
    assert.equal(again.status, 200, again.text);
    assert.equal(createsOf(server).length, 1);
    await waitForNoFolders('다시 보낸 뒤');
  });

  it('앞 편을 만든 계정: 다른 계정이면 409 prev_other_account, 그 계정이 서버에 없으면 409 account_missing — 그 계정을 고르면 받는다', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const at = Date.now();
    const two = randomUUID(), gone = randomUUID();
    const server = await launch(t, world, {
      scenario: {
        'account status': [{ whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: { credits: 120, email: SECOND, subscription_plan_type: 'pro' } }],
        [`generate get ${two}`]: { out: prevRow(two) },
      },
      extraAccounts: [{ account: SECOND, seedSecret: encodeSeed(makeCredentials({ tag: 'second' })) }],
      state: { jobs: { [two]: { k: 'video', at, c: '', a: tagOf(SECOND) }, [gone]: { k: 'video', at, c: '', a: 'f'.repeat(16) } } },
    });
    server.resetCalls();
    const photo = uniquePhoto('png');
    assertRefusal(await post(server, { ...videoBody(uniquePrompt('다른 계정')), images: [photo.url], prev: { job: two } }), 'prev_other_account', { vars: { account: 'se***@example.com' } });
    assertRefusal(await post(server, { ...videoBody(uniquePrompt('없는 계정')), prev: { job: gone } }), 'account_missing');
    assert.deepEqual(server.cliCalls(), [], '작업을 읽지도 않는다');
    await assertNothingMade(server, world, '계정', { photos: [photo] });
    // 그 계정을 고르면 받는다
    const picked = await server.request('POST', '/accounts/select', { body: { id: 'slot-2' } });
    assert.equal(picked.status, 200, picked.text);
    server.resetCalls();
    const r = await post(server, { ...videoBody(uniquePrompt('그 계정으로')), prev: { job: two } });
    assert.equal(r.status, 200, r.text);
    assert.equal(world.cuts.length, 1);
    assert.ok(createsOf(server)[0].argv.includes(`--video-references=${clipToken(world.cuts[0].clip)}`));
    await waitForNoFolders('그 계정으로');
  });

  it('앞 편 영상을 받지 못하면 502 prev_fetch — 띄우지 않고, 받다 만 파일 · 사진도 남지 않는다. 받을 수 있게 되면 같은 요청을 다시 받는다', { timeout: 90000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { scenario: { [`generate get ${PREV}`]: { out: prevRow() } } });
    const broken = [
      ['404', () => ({ status: 404, headers: { 'content-type': 'text/html' }, body: 'not found' }), 1],
      ['영상이 아닌 종류', () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: '<html></html>' }), 1],
      ['빈 답', () => ({ status: 200, headers: { 'content-type': 'video/mp4' }, body: Buffer.alloc(0) }), 1],
      ['연결 실패', () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); }, 1],
      ['400MB 를 넘는다고 알림', () => ({ status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(400 * 1024 * 1024 + 1) }, body: Buffer.alloc(16) }), 1],
      ['안쪽 주소로 넘기기', () => ({ status: 302, headers: { location: 'https://127.0.0.1/videos/x.mp4' }, body: '' }), 1],
      ['받는 중에 끊김', () => ({ status: 200, headers: { 'content-type': 'video/mp4' }, body: Readable.from((async function* cutOff() { yield randomBytes(4096); throw new Error('socket hang up'); })()) }), 1],
    ];
    for (const [name, respond, fetched] of broken) {
      world.reset();
      world.respond = respond;
      server.resetCalls();
      server.clearLines();
      const photo = uniquePhoto('webp');
      assertRefusal(await post(server, { ...videoBody(uniquePrompt(name)), images: [photo.url], prev: { job: PREV } }), 'prev_fetch', { where: name });
      await assertNothingMade(server, world, name, { fetched, photos: [photo] });
      assert.ok(server.lines().some((line) => line.msg === 'prev video not fetched' && typeof line.reason === 'string'), `${name}: 로그에 까닭을 남긴다`);
    }
    world.reset();
    world.respond = broken[0][1];
    const body = { ...videoBody(uniquePrompt('다시 받기')), prev: { job: PREV } };
    assertRefusal(await post(server, body), 'prev_fetch');
    world.respond = null;
    const again = await post(server, body);
    assert.equal(again.status, 200, again.text);
    await waitForNoFolders('다시 받은 뒤');
  });

  it('끝부분을 자르지 못하면 500 prev_cut — 띄우지 않고, 받은 원본 · 반쯤 자른 파일 · 사진도 남지 않는다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world, { scenario: { [`generate get ${PREV}`]: { out: prevRow() } } });
    for (const mode of ['fail', 'timeout', 'tiny', 'missing']) {
      world.reset();
      world.cutMode = mode;
      server.resetCalls();
      server.clearLines();
      const photo = uniquePhoto('png');
      assertRefusal(await post(server, { ...videoBody(uniquePrompt(`자르기 ${mode}`)), images: [photo.url], prev: { job: PREV } }), 'prev_cut', { where: mode });
      await assertNothingMade(server, world, mode, { fetched: 1, cuts: 1, photos: [photo] });
      assert.ok(server.lines().some((line) => line.msg === 'prev clip not cut'), `${mode}: 로그에 남긴다`);
    }
  });

  it('한 번에 둘까지만 받고 자른다 — 셋째는 503 busy (받으러 가지 않는다), 자리가 나면 같은 요청을 다시 받는다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const hold = deferred();
    world.gate = () => hold.promise;
    const server = await launch(t, world, { scenario: { [`generate get ${PREV}`]: { out: prevRow() } } });
    const first = post(server, { ...videoBody(uniquePrompt('하나')), prev: { job: PREV } });
    const second = post(server, { ...videoBody(uniquePrompt('둘')), prev: { job: PREV } });
    await waitFor(() => world.fetched.length === 2, { timeoutMs: 15000, message: '두 요청이 받기를 시작하지 않았어요' });
    const third = { ...videoBody(uniquePrompt('셋')), prev: { job: PREV } };
    assertRefusal(await post(server, third), 'busy');
    assert.equal(world.fetched.length, 2, '셋째는 받으러 가지 않는다');
    hold.resolve();
    for (const r of await Promise.all([first, second])) assert.equal(r.status, 200, r.text);
    world.gate = null;
    const again = await post(server, third);
    assert.equal(again.status, 200, again.text);
    await waitForNoFolders('셋 다 끝난 뒤');
  });

  it('자르는 프로그램이 없는 서버: /health 에 prev-ref 가 없고 prev 는 503 prev_unsupported (작업을 읽지도 받지도 않는다) — prev 없이는 그대로 만든다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld({ probe: false });
    const server = await launch(t, world, { scenario: { [`generate get ${PREV}`]: { out: prevRow() } } });
    assert.deepEqual(world.probes, ['ffmpeg'], '켤 때 한 번 실행해 본다');
    const health = await server.request('GET', '/health', { token: null });
    assert.deepEqual(health.json.features, [...BASE_FEATURES]);
    assert.ok(server.lines().some((line) => line.msg === 'ffmpeg not usable'), '관리자가 알 수 있게 로그에 남긴다');
    server.resetCalls();
    const photo = uniquePhoto('jpeg');
    assertRefusal(await post(server, { ...videoBody(uniquePrompt('프로그램 없음')), images: [photo.url], prev: { job: PREV } }), 'prev_unsupported');
    assert.deepEqual(server.cliCalls(), []);
    await assertNothingMade(server, world, '프로그램 없음', { photos: [photo] });
    const plain = await post(server, videoBody(uniquePrompt('앞 편 없이')));
    assert.equal(plain.status, 200, plain.text);
    // 프로그램 자리를 정하지 않은 서버(시험의 기본값)는 실행해 보지도 않는다
    const bare = fakeWorld();
    const none = await startServer({ limits: PARITY_LIMITS, ffmpegRun: bare.run, httpsGet: bare.httpsGet, scenario: { [`generate get ${PREV}`]: { out: prevRow() } } });
    t.after(() => none.close());
    assert.deepEqual(bare.probes, []);
    assert.deepEqual((await none.request('GET', '/health', { token: null })).json.features, [...BASE_FEATURES]);
    assertRefusal(await post(none, { ...videoBody(uniquePrompt('자리 없음')), prev: { job: PREV } }), 'prev_unsupported');
  });

  it('/health: 켤 때 자르는 프로그램이 실행되면 features 에 prev-ref · voice (한 번만 실행해 본다)', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world);
    for (let i = 0; i < 3; i += 1) {
      const health = await server.request('GET', '/health', { token: null });
      assert.equal(health.status, 200, health.text);
      assert.deepEqual(health.json.features, [...BASE_FEATURES, 'prev-ref', 'prev-extend', 'voice', 'voice-samples', 'edit-render']);   // voice · edit-render = 목소리 바꾸기 · 완성본 굽기도 같은 프로그램을 쓴다
    }
    assert.deepEqual(world.probes, ['ffmpeg'], '켤 때 한 번만');
  });

  it('초안 확정: 보낸 prev 는 보지 않고 초안에 붙은 참조 영상 번호를 --video-references 로 다시 넘긴다 (사진으로 넘기지 않는다) · 크레딧 확인에도 센다', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const id = 'a00000f4-0000-4000-8000-0000000000f4';
    const [img] = FAKE.draftDone.mediaIds;
    const draftJob = {
      id, job_type: 'seedance_2_5', status: 'completed', created_at: '2026-12-04T10:00:00Z', result_url: `https://cdn.example.invalid/videos/${id}.mp4`,
      params: { aspect_ratio: '9:16', draft: true, duration: 15, generate_audio: false, medias: [media(img), clipMedia(VIDEO_ID), tune(SONG_ID)], prompt: '앞 편 초안', resolution: '480p' },
    };
    const server = await launch(t, world, { limits: { ...PARITY_LIMITS, jobCredits: 100000 }, scenario: { [`generate get ${id}`]: { out: draftJob } } });
    server.resetCalls();
    const r = await post(server, { draft_job_id: id, resolution: '720p', prev: { job: 'not-a-uuid', seconds: 99 } });   // 틀린 prev 라도 초안 확정은 보지 않는다
    assert.equal(r.status, 200, r.text);
    const [create] = createsOf(server);
    assert.deepEqual(create.argv, [...videoArgv('앞 편 초안', { duration: 15, audio: false,
      extra: ['--mode=omni_reference', `--image-references=${img}`, `--video-references=${VIDEO_ID}`, `--audio-references=${SONG_ID}`, '--draft=false', `--draft_job_id=${id}`] }), ...G]);
    assert.deepEqual(create.files, [], '올리는 파일이 없다');
    const costs = callsOf(server, 'generate cost');
    assert.equal(costs.length, 1);
    assert.deepEqual(costs[0].argv, [...videoCostArgv({ duration: 15, audio: false,
      extra: ['--draft=false', `--draft_job_id=${id}`, '--mode=omni_reference', IMAGE_PLACE, VIDEO_PLACE, SONG_PLACE] }), ...G]);
    assert.deepEqual([world.fetched.length, world.cuts.length], [0, 0], '받지도 자르지도 않는다');
    const last = auditLines(server).at(-1);
    assert.deepEqual([last.prev, last.song, last.refs], [true, true, 1]);
  });

  it('mediaIds 는 참조 영상을 사진으로 세지 않고 videoIds 가 따로 센다 · 목록의 prev 표시 (없으면 칸도 없다)', { timeout: 60000 }, async (t) => {
    const [img] = FAKE.draftDone.mediaIds;
    const v2 = randomUUID(), v3 = randomUUID();
    const p = { medias: [media(img), clipMedia(VIDEO_ID), tune(SONG_ID), { id: v2, role: 'video' }, { data: { id: v3, type: 'video_input' } }] };
    assert.deepEqual(mediaIds(p), [img]);
    assert.deepEqual(videoIds(p), [VIDEO_ID, v2, v3]);
    assert.deepEqual(songIds(p), [SONG_ID]);
    assert.deepEqual(videoIds({ video_references: [VIDEO_ID, 'not-an-id'] }), [VIDEO_ID], 'medias 가 없는 모양');
    assert.deepEqual(videoIds({}), []);
    assert.deepEqual(mediaIds({ image_references: [img] }), [img], '옛 모양은 그대로');
    const withPrev = toItem(prevRow(randomUUID(), { params: { ...prevRow().params, medias: [media(img), clipMedia(VIDEO_ID)] } }));
    assert.deepEqual([withPrev.prev, withPrev.refs], [true, 1]);
    assert.equal('prev' in toItem(prevRow()), false);
    // 목록에서도
    const world = fakeWorld();
    const a = prevRow('a00000f2-0000-4000-8000-0000000000f2', { params: { ...prevRow().params, medias: [media(img), clipMedia(VIDEO_ID), tune(SONG_ID)] } });
    const b = prevRow('a00000f3-0000-4000-8000-0000000000f3', { params: { ...prevRow().params, medias: [media(img)] } });
    const server = await launch(t, world, { scenario: { 'generate list': { out: [a, b] } } });
    const r = await server.request('GET', '/list');
    assert.equal(r.status, 200, r.text);
    const [first, second] = r.json.items;
    assert.deepEqual([first.prev, first.song, first.refs], [true, true, 1], '참조 영상 · 노래는 참조 사진으로 세지 않는다');
    assert.equal('prev' in second, false);
    assert.equal(second.refs, 1);
  });

  it('/cost: videos=1 이면 영상 자리를 넣어 묻는다 (Seedance 는 --mode 한 번, 순서는 사진 → 영상 → 노래)', { timeout: 60000 }, async (t) => {
    const world = fakeWorld();
    const server = await launch(t, world);
    const asks = [
      ['/cost?duration=30&aspect_ratio=9:16&resolution=720p&videos=1', videoCostArgv({ duration: 30, extra: ['--mode=omni_reference', VIDEO_PLACE] })],
      ['/cost?duration=29&aspect_ratio=9:16&resolution=720p&images=1&songs=1&videos=1', videoCostArgv({ duration: 29, extra: ['--mode=omni_reference', IMAGE_PLACE, VIDEO_PLACE, SONG_PLACE] })],
      ['/cost?duration=28&aspect_ratio=9:16&resolution=720p&model=magi_2&videos=1&generate_audio=false', videoCostArgv({ model: 'magi_2', duration: 28, resolution: '1080p', audio: false, extra: [VIDEO_PLACE] })],
      ['/cost?duration=27&aspect_ratio=9:16&resolution=720p&videos=2', videoCostArgv({ duration: 27, extra: ['--mode=omni_reference', VIDEO_PLACE, VIDEO_PLACE.replace(/60$/, '61')] })],
      ['/cost?duration=26&aspect_ratio=9:16&resolution=720p&videos=0', videoCostArgv({ duration: 26 })],
      ['/cost?duration=25&aspect_ratio=9:16&resolution=720p&videos=abc', videoCostArgv({ duration: 25 })],
    ];
    for (const [url, want] of asks) {
      server.resetCalls();
      const r = await server.request('GET', url);
      assert.equal(r.status, 200, `${url}: ${r.text}`);
      const costs = callsOf(server, 'generate cost');
      assert.equal(costs.length, 1, url);
      assert.deepEqual(costs[0].argv, [...want, ...G], url);
    }
  });

  /* ---------- 부품을 직접 ---------- */
  it('영상 받기(fetch-image.mjs): https 만 · 안쪽 주소 금지 · 넘기기 두 번 · 종류 · 크기 · 기한 — 메모리가 아니라 파일로 받는다', { timeout: 30000 }, async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'seedance-prevtest-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let n = 0;
    const file = () => { n += 1; return path.join(dir, `v${n}.mp4`); };
    const bytes = randomBytes(5000);
    const answer = (more = {}) => async () => ({ status: 200, headers: { 'content-type': 'video/mp4' }, body: bytes, ...more });
    const refuse = async (fetcher, url, kind, where) => {
      await assert.rejects(fetcher.fetchVideo(url, file()), (e) => e instanceof FetchError && e.kind === kind, where);
    };
    // 받는다: Buffer · 스트림 · application/octet-stream · 넘기기 두 번까지
    const accepts = [];
    const plain = createVideoFetcher({ httpsGet: async (url, opts) => { accepts.push(opts.accept); return answer()(); } });
    const f1 = file();
    assert.deepEqual(await plain.fetchVideo('https://cdn.example.invalid/a.mp4', f1), { bytes: 5000 });
    assert.deepEqual(readFileSync(f1), bytes);
    assert.match(accepts[0], /^video\/mp4/);
    const streamed = createVideoFetcher({ httpsGet: async () => ({ status: 200, headers: { 'content-type': 'application/octet-stream' }, body: Readable.from([bytes.subarray(0, 1200), bytes.subarray(1200)]) }) });
    const f2 = file();
    assert.deepEqual(await streamed.fetchVideo('https://cdn.example.invalid/b.mp4', f2), { bytes: 5000 });
    assert.deepEqual(readFileSync(f2), bytes);
    const hops = [];
    const twice = createVideoFetcher({ httpsGet: async (url) => {
      hops.push(url);
      return hops.length < 3 ? { status: 302, headers: { location: `/hop${hops.length}.mp4` }, body: '' } : answer({ headers: { 'content-type': 'video/quicktime; codecs=avc1' } })();
    } });
    assert.deepEqual(await twice.fetchVideo('https://cdn.example.invalid/start.mp4', file()), { bytes: 5000 });
    assert.deepEqual(hops, ['https://cdn.example.invalid/start.mp4', 'https://cdn.example.invalid/hop1.mp4', 'https://cdn.example.invalid/hop2.mp4']);
    // 가지 않는다: http · 숫자로 적은 안쪽 주소 · 사용자 이름 · 주소가 아님 (전송을 부르지도 않는다)
    let called = 0;
    const counting = createVideoFetcher({ httpsGet: async () => { called += 1; return answer()(); } });
    for (const url of ['http://cdn.example.invalid/a.mp4', 'https://127.0.0.1/a.mp4', 'https://10.0.0.5/a.mp4', 'https://[::1]/a.mp4', 'https://169.254.169.254/latest',
      'https://user:pw@cdn.example.invalid/a.mp4', 'not a url']) await refuse(counting, url, 'blocked', url);
    assert.equal(called, 0, '전송을 부르지 않는다');
    // 넘기기: 안쪽 주소로 넘기면 거기서 멈춘다 · 세 번이면 그만둔다
    await refuse(createVideoFetcher({ httpsGet: async () => ({ status: 307, headers: { location: 'https://192.168.0.10/x.mp4' }, body: '' }) }), 'https://cdn.example.invalid/a.mp4', 'blocked', '안쪽으로 넘기기');
    await refuse(createVideoFetcher({ httpsGet: async () => ({ status: 302, headers: { location: '/again.mp4' }, body: '' }) }), 'https://cdn.example.invalid/a.mp4', 'bad', '끝없는 넘기기');
    // 종류 · 상태 · 크기
    await refuse(createVideoFetcher({ httpsGet: answer({ headers: { 'content-type': 'text/html' } }) }), 'https://cdn.example.invalid/a.mp4', 'bad', 'html');
    await refuse(createVideoFetcher({ httpsGet: answer({ headers: { 'content-type': 'image/png' } }) }), 'https://cdn.example.invalid/a.mp4', 'bad', 'png');
    await refuse(createVideoFetcher({ httpsGet: answer({ status: 500 }) }), 'https://cdn.example.invalid/a.mp4', 'bad', '500');
    await refuse(createVideoFetcher({ httpsGet: answer({ body: Buffer.alloc(0) }) }), 'https://cdn.example.invalid/a.mp4', 'bad', '빈 답');
    await refuse(createVideoFetcher({ maxBytes: 1000, httpsGet: answer({ headers: { 'content-type': 'video/mp4', 'content-length': '1001' } }) }), 'https://cdn.example.invalid/a.mp4', 'too_big', '알린 크기');
    let pulled = 0;
    const endless = async function* endless() { for (;;) { pulled += 1; yield randomBytes(600); } };
    await refuse(createVideoFetcher({ maxBytes: 1000, httpsGet: async () => ({ status: 200, headers: { 'content-type': 'video/mp4' }, body: Readable.from(endless()) }) }), 'https://cdn.example.invalid/a.mp4', 'too_big', '받는 중에 넘음');
    assert.ok(pulled <= 3, `넘는 순간 그만 받는다 (${pulled})`);
    // 기한: 답하지 않는 전송을 끝없이 기다리지 않는다
    const started = Date.now();
    await refuse(createVideoFetcher({ timeoutMs: 300, httpsGet: () => new Promise(() => {}) }), 'https://cdn.example.invalid/a.mp4', 'failed', '기한');
    assert.ok(Date.now() - started < 5000, '기한(0.3초)에 끊는다');
  });

  it('runProgram: 셸 없이 인자 배열로 띄우고 끝난 값을 돌려준다 · 기한이 지나면 죽인다 · 없는 프로그램은 spawnError', { timeout: 30000 }, async () => {
    const exited = await runProgram(process.execPath, ['-e', 'process.exit(3)'], { timeoutMs: 10000 });
    assert.deepEqual([exited.code, exited.timedOut, exited.spawnError], [3, false, undefined]);
    // 셸을 거치지 않는다: 인자 속 ; · $( ) 는 글자 그대로 간다
    const odd = 'a; exit 7 $(echo b) `c`';
    const literal = await runProgram(process.execPath, ['-e', `process.exit(process.argv[1] === ${JSON.stringify(odd)} ? 0 : 1)`, odd], { timeoutMs: 10000 });
    assert.equal(literal.code, 0);
    const started = Date.now();
    const slow = await runProgram(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeoutMs: 300 });
    assert.equal(slow.timedOut, true);
    assert.notEqual(slow.code, 0);
    assert.ok(Date.now() - started < 10000, '기한에 죽인다');
    const ctrl = new AbortController();
    const stopping = runProgram(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeoutMs: 20000, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 200);
    const stopped = await stopping;
    assert.notEqual(stopped.code, 0, '서버가 꺼질 때 죽인다');
    const missing = await runProgram(path.join(tmpdir(), `no-such-ffmpeg-${randomUUID()}`), ['-version'], { timeoutMs: 5000 });
    assert.equal(missing.spawnError, 'ENOENT');
  });

  it('자르는 중에 답할 기한이 지나면(요청을 버림) ffmpeg 를 바로 멈추고 busy — 자리와 임시 파일을 남기지 않는다', { timeout: 30000 }, async () => {
    let gone = false;
    let killed = 0;
    let mode = 'hang';
    const inputs = [];
    const clipper = createPrevClipper({
      command: 'ffmpeg-fake', timeoutMs: 20000, log: { warn: () => {} },
      fetchVideo: async (url, file) => { writeFileSync(file, Buffer.alloc(4096)); },
      run: (command, args, { signal } = {}) => {
        if (args[0] === '-version') return Promise.resolve({ code: 0, signal: null, timedOut: false });
        inputs.push(args[args.indexOf('-i') + 1]);
        if (mode === 'ok') { writeFileSync(args[args.length - 1], Buffer.alloc(2048)); return Promise.resolve({ code: 0, signal: null, timedOut: false }); }
        return new Promise((resolve) => signal.addEventListener('abort', () => { killed += 1; resolve({ code: -1, signal: 'SIGKILL', timedOut: false }); }, { once: true }));
      },
    });
    assert.equal(await clipper.probe(), true);
    const started = Date.now();
    setTimeout(() => { gone = true; }, 300);
    await assert.rejects(clipper.make(PREV_URL, 15, { abandoned: () => gone }), (e) => e.code === 'busy');
    assert.equal(killed, 1, '버린 요청의 ffmpeg 는 기한(20초)까지 기다리지 않고 죽인다');
    assert.ok(Date.now() - started < 5000);
    assert.equal(existsSync(path.dirname(inputs[0])), false, '받은 원본 · 임시 폴더를 지운다');
    // 자리(한 번에 둘)를 돌려줬다 — 다음 둘은 함께 받는다
    mode = 'ok';
    const both = await Promise.all([clipper.make(PREV_URL, 15), clipper.make(PREV_URL, 10)]);
    for (const made of both) { assert.equal(existsSync(made.path), true); assert.equal(made.cleanup(), true); assert.equal(existsSync(made.path), false); }
  });
});
