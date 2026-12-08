// 노래 조각 (뮤직비디오) — 서버에만 있는 길이다. 도우미(tools/hf-helper.mjs)는 노래를 받지 않는다.
// 메이커가 노래에서 이번 영상 길이만큼 잘라 WAV(data URL)로 보낸다 → 서버가 앞머리 · 길이를 보고 임시 파일로 → --audio-references.
// 기대 값은 Higgsfield CLI 1.1.20 의 인자 규칙에서 옮겨 적었다 (서버 코드에서 가져오지 않는다):
//   · Seedance 는 참조(사진 · 노래)가 하나라도 있으면 --mode=omni_reference 가 한 번 필요하다
//   · MAGI-2 는 --mode 가 없고, 첫 장면 · 끝 장면 사진과 참조를 함께 받지 않는다
//   · 작업의 params.medias 에 노래는 role 'audio' · data.type 'audio_input' 으로 들어 있다
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';

import { startServer, waitFor } from './helpers/harness.mjs';
import { FAKE, PARITY_LIMITS, fileToken, makePhotos } from './helpers/parity-cases.mjs';
import { G, auditLines, createsOf, expectInput, foldersHolding, uniquePhoto, uniquePrompt, videoArgv, videoBody, videoCostArgv } from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const post = (server, body, more = {}) => server.request('POST', '/generate', { body, ...more });
// 만들기가 끝나면 그 노래 파일을 담은 임시 폴더가 없어야 한다 (내용 sha256 으로 가린다 — 다른 시험의 폴더와 섞이지 않게)
const waitForGone = (song, where) => waitFor(() => foldersHolding(song).length === 0, { timeoutMs: 3000, message: `${where}: 노래 임시 폴더가 남아 있어요` });
const SONG_TEXT = Object.freeze({
  type: '노래 조각은 WAV 파일만 보낼 수 있어요.',
  size: '노래 조각은 12MB까지예요.',
  broken: '노래 조각 파일이 올바르지 않아요.',
  long: '노래 조각이 영상 길이보다 길어요.',
  frames: 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 노래를 함께 쓸 수 없어요.',
});

// 이 시험만 아는 WAV: 16비트 PCM. 내용은 무작위라 「내 노래 파일이 남았는가」를 sha256 으로 가릴 수 있다
function wav(seconds, { rate = 8000, channels = 1 } = {}) {
  const frames = Math.round(seconds * rate);
  const data = randomBytes(frames * channels * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * channels * 2, 28); head.writeUInt16LE(channels * 2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii'); head.writeUInt32LE(data.length, 40);
  const bytes = Buffer.concat([head, data]);
  const hash = createHash('sha256').update(bytes).digest('hex');
  return { url: `data:audio/wav;base64,${bytes.toString('base64')}`, bytes, hash, token: `<file:wav:${bytes.length}:${hash}>` };
}
const media = (id) => ({ data: { id, type: 'media_input', url: `https://cdn.example.invalid/inputs/${id}.png` }, role: 'image' });
const tune = (id) => ({ data: { folder_id: null, id, type: 'audio_input', url: `https://cdn.example.invalid/inputs/${id}.wav` }, role: 'audio' });
const SONG_ID = 'e0000001-0000-4000-8000-000000000001';

async function expectArgs(server, body, want, where) {
  server.resetCalls();
  const r = await post(server, body);
  assert.equal(r.status, 200, `${where}: ${r.status} ${r.text}`);
  const calls = createsOf(server);
  assert.equal(calls.length, 1, `${where}: 만들기는 한 번`);
  assert.deepEqual(calls[0].argv, [...want, ...G], where);
  assert.equal(calls[0].argv.filter((a) => a === '--mode=omni_reference').length, want.includes('--mode=omni_reference') ? 1 : 0, `${where}: --mode 는 한 번만`);
  return r;
}

describe('노래 조각 (POST /generate · /list · /cost)', { concurrency: 4 }, () => {
  it('노래를 붙이면 --audio-references 로 넘기고, 끝나면 임시 파일을 지운다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const [p1, p2] = makePhotos(2, 'mixed');
    const rows = [
      ['Seedance + 노래', (s) => ({}), (s) => ['--mode=omni_reference', `--audio-references=${s.token}`], {}],
      ['Seedance + 사진 + 노래: --mode 는 한 번, 사진 다음 노래', (s) => ({ images: [p1, p2] }),
        (s) => ['--mode=omni_reference', `--image-references=${fileToken(p1)}`, `--image-references=${fileToken(p2)}`, `--audio-references=${s.token}`], {}],
      ['Seedance 첫/끝 장면 + 노래', (s) => ({ images: [p1, p2], frames: true }),
        (s) => ['--mode=omni_reference', `--start-image=${fileToken(p1)}`, `--end-image=${fileToken(p2)}`, `--audio-references=${s.token}`], {}],
      ['Seedance 초안 + 노래: --draft 는 맨 뒤', (s) => ({ draft: true }), (s) => ['--mode=omni_reference', `--audio-references=${s.token}`, '--draft=true'], {}],
      ['MAGI-2 + 노래: --mode 없음', (s) => ({ model: 'magi_2' }), (s) => ['--enhance_prompt=false', `--audio-references=${s.token}`], { model: 'magi_2', resolution: '1080p' }],
      ['Happy Wan + 노래: --mode 없음 · 고른 해상도', (s) => ({ model: 'happy_wan' }), (s) => [`--audio-references=${s.token}`], { model: 'happy_wan' }],
      ['MAGI-2 + 참조 사진 + 노래', (s) => ({ model: 'magi_2', images: [p1] }),
        (s) => ['--enhance_prompt=false', `--image-references=${fileToken(p1)}`, `--audio-references=${s.token}`], { model: 'magi_2', resolution: '1080p' }],
    ];
    for (const [name, change, extra, opts] of rows) {
      const song = wav(4.8);
      const prompt = uniquePrompt(name);
      await expectArgs(server, { ...videoBody(prompt), generate_audio: false, audio: song.url, ...change(song) },
        videoArgv(prompt, { audio: false, ...opts, extra: extra(song) }), name);
      await waitForGone(song, name);
    }
    // 감사 로그: 노래를 붙인 만들기에만 song 칸
    const lines = auditLines(server);
    assert.equal(lines.length, rows.length);
    assert.ok(lines.every((line) => line.song === true), '노래를 붙인 만들기는 song: true');
    const plain = await post(server, videoBody(uniquePrompt('노래 없음')));
    assert.equal(plain.status, 200, plain.text);
    const [last] = auditLines(server).filter((line) => line.job === plain.json.id);
    assert.equal('song' in last, false, '노래가 없으면 칸도 없다');
  });

  it('노래 검사: 모양 · 크기 · 길이 · MAGI-2 첫/끝 장면 — 거절하면 띄우지 않고 사진도 지운다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const ok = wav(2);
    const broken = Buffer.from(ok.bytes); broken.write('JUNK', 12, 'ascii'); broken.write('JUNK', 36, 'ascii');   // fmt · data 가 없다
    const liar = Buffer.from(wav(20).bytes); liar.writeUInt32LE(8000 * 2 * 10, 28);   // 20초 노래인데 byteRate 를 10배로 적어 2초인 척
    const stereo24k = wav(5.4, { rate: 24000, channels: 2 });   // 5초 영상에 5.4초 — 반올림 차이로 보고 받는다
    const refused = [
      ['mp3 라고 한 것', { audio: `data:audio/mpeg;base64,${ok.bytes.toString('base64')}` }, 400, SONG_TEXT.type],
      ['data URL 이 아님', { audio: 'https://example.invalid/song.wav' }, 400, SONG_TEXT.type],
      ['글이 아닌 값', { audio: { toString: 1 } }, 400, SONG_TEXT.type],
      ['WAV 앞머리가 아님', { audio: `data:audio/wav;base64,${randomBytes(200).toString('base64')}` }, 400, SONG_TEXT.broken],
      ['fmt · data 가 없음', { audio: `data:audio/wav;base64,${broken.toString('base64')}` }, 400, SONG_TEXT.broken],
      ['byteRate 를 부풀려 길이를 속임', { audio: `data:audio/wav;base64,${liar.toString('base64')}` }, 400, SONG_TEXT.broken],
      ['영상(5초)보다 긴 노래', { audio: wav(6).url }, 400, SONG_TEXT.long],
      ['12MB 넘음', { audio: `data:audio/wav;base64,${Buffer.alloc(12 * 1024 * 1024 + 1).toString('base64')}` }, 413, SONG_TEXT.size],
    ];
    for (const [name, change, status, text] of refused) {
      server.resetCalls();
      expectInput(await post(server, { ...videoBody(uniquePrompt(name)), ...change }), status, text, name);
      assert.equal(server.cliCalls().length, 0, `${name}: 띄우지 않는다`);
    }
    // MAGI-2 + 첫/끝 장면 + 노래 → 거절, 먼저 풀어 둔 사진도 지운다
    const photos = [uniquePhoto('png'), uniquePhoto('jpeg')];
    server.resetCalls();
    expectInput(await post(server, { ...videoBody(uniquePrompt('MAGI 첫끝')), model: 'magi_2', images: photos.map((p) => p.url), frames: true, audio: ok.url }), 400, SONG_TEXT.frames, 'MAGI-2 첫/끝 + 노래');
    assert.equal(server.cliCalls().length, 0);
    for (const p of photos) assert.deepEqual(foldersHolding(p), [], '거절하면 먼저 풀어 둔 사진 폴더도 지운다');
    // Happy Wan 도 첫/끝 장면 사진을 참조와 함께 받지 않는다 (Higgsfield 규칙)
    const wanPhotos = [uniquePhoto('png'), uniquePhoto('jpeg')];
    expectInput(await post(server, { ...videoBody(uniquePrompt('Wan 첫끝')), model: 'happy_wan', images: wanPhotos.map((p) => p.url), frames: true, audio: ok.url }), 400, SONG_TEXT.frames, 'Happy Wan 첫/끝 + 노래');
    assert.equal(server.cliCalls().length, 0);
    for (const p of wanPhotos) assert.deepEqual(foldersHolding(p), [], 'Happy Wan: 거절하면 사진 폴더도 지운다');
    // 노래가 잘못돼도 같이 보낸 사진 폴더는 남지 않는다
    const lonely = uniquePhoto('webp');
    expectInput(await post(server, { ...videoBody(uniquePrompt('사진 + 틀린 노래')), images: [lonely.url], audio: wav(6).url }), 400, SONG_TEXT.long, '사진 + 긴 노래');
    assert.deepEqual(foldersHolding(lonely), [], '노래 검사에 걸려도 사진 폴더를 지운다');
    // 빈 값은 「노래 없음」
    for (const empty of ['', null]) {
      const prompt = uniquePrompt(`빈 노래 ${empty}`);
      await expectArgs(server, { ...videoBody(prompt), audio: empty }, videoArgv(prompt), `빈 노래 ${JSON.stringify(empty)}`);
    }
    const prompt = uniquePrompt('스테레오 24k');
    await expectArgs(server, { ...videoBody(prompt), audio: stereo24k.url }, videoArgv(prompt, { extra: ['--mode=omni_reference', `--audio-references=${stereo24k.token}`] }), '스테레오 24kHz');
  });

  it('초안 확정은 보낸 노래를 쓰지 않고 초안에 붙은 노래 번호를 --audio-references 로 다시 넘긴다 (사진으로 넘기지 않는다)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const id = 'a00000f1-0000-4000-8000-0000000000f1';
    const [img] = FAKE.draftDone.mediaIds;
    const draftJob = {
      id, job_type: 'seedance_2_5', status: 'completed', created_at: '2026-12-04T10:00:00Z', result_url: `https://cdn.example.invalid/videos/${id}.mp4`,
      params: { aspect_ratio: '9:16', draft: true, duration: 15, generate_audio: false, medias: [media(img), tune(SONG_ID)], prompt: '노래 초안', resolution: '480p' },
    };
    server.setScenario({ [`generate get ${id}`]: { out: draftJob } });
    const sent = wav(3);
    await expectArgs(server, { draft_job_id: id, resolution: '720p', audio: sent.url },
      videoArgv('노래 초안', { duration: 15, audio: false,
        extra: ['--mode=omni_reference', `--image-references=${img}`, `--audio-references=${SONG_ID}`, '--draft=false', `--draft_job_id=${id}`] }), '노래 붙은 초안 확정');
    assert.deepEqual(createsOf(server)[0].files, [], '보낸 노래는 올리지 않는다');
    assert.equal(auditLines(server).at(-1).song, true);
  });

  it('목록: 노래를 붙여 만든 영상에 song: true, refs 는 사진만 센다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const [img] = FAKE.draftDone.mediaIds;
    const row = (id, medias) => ({ id, job_type: 'seedance_2_5', status: 'completed', created_at: '2026-12-04T10:00:00Z', result_url: `https://cdn.example.invalid/videos/${id}.mp4`,
      params: { aspect_ratio: '9:16', duration: 15, generate_audio: false, medias, prompt: '노래 영상', resolution: '720p' } });
    const withSong = row('a00000f2-0000-4000-8000-0000000000f2', [media(img), tune(SONG_ID)]);
    const without = row('a00000f3-0000-4000-8000-0000000000f3', [media(img)]);
    server.setScenario({ 'generate list': { out: [withSong, without] } });
    const r = await server.request('GET', '/list');
    assert.equal(r.status, 200, r.text);
    const [a, b] = r.json.items;
    assert.equal(a.song, true);
    assert.equal(a.refs, 1, '노래는 참조 사진으로 세지 않는다');
    assert.equal('song' in b, false, '노래가 없으면 칸도 없다');
    assert.equal(b.refs, 1);
  });

  it('/cost: songs=1 이면 노래 자리를 넣어 묻는다 (Seedance 는 --mode 한 번)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const SONG_PLACE = '--audio-references=00000000-0000-4000-8000-000000000009';
    const asks = [
      ['/cost?duration=30&aspect_ratio=9:16&resolution=720p&songs=1', videoCostArgv({ duration: 30, extra: ['--mode=omni_reference', SONG_PLACE] })],
      ['/cost?duration=30&aspect_ratio=9:16&resolution=720p&images=1&songs=1', videoCostArgv({ duration: 30,
        extra: ['--mode=omni_reference', '--image-references=00000000-0000-4000-8000-000000000000', SONG_PLACE] })],
      ['/cost?duration=30&aspect_ratio=9:16&resolution=720p&model=magi_2&songs=1&generate_audio=false', videoCostArgv({ model: 'magi_2', duration: 30, resolution: '1080p', audio: false, extra: [SONG_PLACE] })],
      ['/cost?duration=15&aspect_ratio=9:16&resolution=720p&songs=7', videoCostArgv({ duration: 15, extra: ['--mode=omni_reference', SONG_PLACE] })],
    ];
    for (const [url, want] of asks) {
      server.resetCalls();
      const r = await server.request('GET', url);
      assert.equal(r.status, 200, `${url}: ${r.text}`);
      const costs = server.cliCalls().filter((c) => c.argv[0] === 'generate' && c.argv[1] === 'cost');
      assert.equal(costs.length, 1, url);
      assert.deepEqual(costs[0].argv, [...want, ...G], url);
    }
  });
});
