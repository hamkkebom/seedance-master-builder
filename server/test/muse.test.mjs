// Muse Video 2 (muse_video_2_0) — 팀 영상 서버에만 있는 길: 참고 영상 · 앞 편 영상 · 참고 소리 · 노래 조각 · 값 묻기.
// 기대 값은 공식 문서에서 옮겨 적었다 (서버 코드에서 가져오지 않는다):
//   · Higgsfield 모델 표 (2026-12-20 확인): 인자는 mode · duration(4~30초)뿐 — 해상도 · 소리 켜기 칸이 없다. 첫·끝 장면 칸도 없다
//   · dev.meta.ai/docs/muse-video: reference_images 20 · reference_videos 5 (한 개 4초 이상, 모두 30초까지) · reference_audios 5
//     (참고 소리의 길이 한도는 문서에 없다 — 개수만 본다)
//   · Higgsfield 블로그 「Muse 2.0 on Higgsfield」 설정 표: 프롬프트 32,000자
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';

import { startServer, waitFor } from './helpers/harness.mjs';
import { PARITY_LIMITS, fileToken, makePhotos } from './helpers/parity-cases.mjs';
import { G, auditLines, createsOf, expectInput, uniquePrompt, videoBody } from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const MUSE = Object.freeze({ model: 'muse_video_2_0' });
const TEXT = Object.freeze({
  length: '참고 영상은 한 개 4초 이상이어야 합니다 (Muse Video 2).',
  total: 'Muse Video 2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.',
  count: (n) => `참고 영상은 ${n}개까지예요.`,
  audioCount: '참고 소리는 노래까지 5개까지예요 (Muse Video 2).',
  photos: (n) => `참조 사진은 ${n}장까지예요.`,
});
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const box = (type, body) => { const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length, 0); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };
function mp4(seconds) {
  const mvhd = Buffer.alloc(96);
  mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  const bytes = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')), box('moov', box('mvhd', mvhd)), box('free', randomBytes(64))]);
  return { bytes, url: `data:video/mp4;base64,${bytes.toString('base64')}`, token: `<file:mp4:${bytes.length}:${sha256(bytes)}>` };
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
// Muse 의 만들기 인자: 해상도 · 소리 켜기 없이
const museArgv = (prompt, { duration = 5, aspect = '9:16', extra = [] } = {}) => ['generate', 'create', 'muse_video_2_0', `--prompt=${prompt}`, `--duration=${duration}`, `--aspect_ratio=${aspect}`, ...extra];
const post = (server, body) => server.request('POST', '/generate', { body });
const MINE = `seedance-server-${process.pid}-`;
const myFolders = () => readdirSync(tmpdir()).filter((n) => n.startsWith(MINE));
const noFolders = (where) => waitFor(() => myFolders().length === 0, { timeoutMs: 3000, message: () => `${where}: 임시 폴더가 남아 있어요 ${myFolders().join(', ')}` });

async function expectArgs(server, body, want, where) {
  server.resetCalls();
  const r = await post(server, body);
  assert.equal(r.status, 200, `${where}: ${r.status} ${r.text}`);
  const calls = createsOf(server);
  assert.equal(calls.length, 1, `${where}: 만들기는 한 번`);
  assert.deepEqual(calls[0].argv, [...want, ...G], where);
}

describe('Muse Video 2 (팀 영상 서버)', { concurrency: 1 }, () => {
  it('/health 가 muse-video 를 알린다', { timeout: 30000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const r = await server.request('GET', '/health');
    assert.ok(r.json.features.includes('muse-video'), JSON.stringify(r.json.features));
  });

  it('해상도 · 소리 켜기 없이 · 첫/끝 장면은 참조 사진 두 장 · 사진 20장까지 · 감사 로그는 720p', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const two = makePhotos(2, 'mixed');
    let prompt = uniquePrompt('Muse 글만');
    await expectArgs(server, { ...videoBody(prompt), ...MUSE, resolution: '1080p', generate_audio: false, draft: true }, museArgv(prompt), '글만');
    prompt = uniquePrompt('Muse 첫/끝');
    await expectArgs(server, { ...videoBody(prompt), ...MUSE, frames: true, images: two }, museArgv(prompt, { extra: two.map((p) => `--image-references=${fileToken(p)}`) }), '첫/끝 → 참조 사진');
    await noFolders('사진');
    const line = auditLines(server).filter((l) => l.model === 'muse_video_2_0').pop();
    assert.deepEqual([line.resolution, line.draft, line.refs], ['720p', false, 2]);
    server.resetCalls();
    expectInput(await post(server, { ...videoBody(uniquePrompt('21장')), ...MUSE, images: makePhotos(21, 'mixed') }), 400, TEXT.photos(20), '21장');
    assert.equal(createsOf(server).length, 0);
  });

  it('참고 영상: 5개 · 한 개 4초 이상 · 모두 30초까지 — 경계는 받고 넘으면 띄우지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const refused = [
      ['3.5초', [mp4(3.5)], TEXT.length],
      ['20 + 11초', [mp4(20), mp4(11)], TEXT.total],
      ['31초 하나', [mp4(31)], TEXT.length],
      ['6개', Array.from({ length: 6 }, () => mp4(4)), TEXT.count(5)],
    ];
    for (const [name, list, text] of refused) {
      server.resetCalls();
      expectInput(await post(server, { ...videoBody(uniquePrompt(name)), ...MUSE, refVideos: list.map((v) => v.url) }), 400, text, name);
      assert.equal(server.cliCalls().length, 0, `${name}: 띄우지 않는다`);
      await noFolders(name);
    }
    for (const [name, list] of [['4초', [mp4(4)]], ['30초', [mp4(30)]], ['6초 다섯 개', Array.from({ length: 5 }, () => mp4(6))]]) {
      const prompt = uniquePrompt(name);
      await expectArgs(server, { ...videoBody(prompt), ...MUSE, refVideos: list.map((v) => v.url) }, museArgv(prompt, { extra: list.map((v) => `--video-references=${v.token}`) }), name);
      await noFolders(name);
    }
  });

  it('앞 편 영상 + 참고 영상: 앞 편이 먼저(@Video1) · 30초와 5개에 앞 편도 든다', { timeout: 60000 }, async (t) => {
    const PREV = 'a0000f02-0000-4000-8000-000000000f02';
    const clip = randomBytes(8 * 1024);
    const source = randomBytes(32 * 1024);
    const run = async (command, args) => {
      if (args.length === 1 && args[0] === '-version') return { code: 0, signal: null, timedOut: false };
      writeFileSync(args[args.length - 1], clip);
      return { code: 0, signal: null, timedOut: false };
    };
    const httpsGet = async () => ({ status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(source.length) }, body: source });
    const server = await startServer({
      limits: PARITY_LIMITS, ffmpeg: 'ffmpeg', ffmpegRun: run, httpsGet,
      scenario: { [`generate get ${PREV}`]: { out: { id: PREV, job_type: 'muse_video_2_0', status: 'completed', created_at: '2026-12-20T10:00:00Z',
        result_url: `https://cdn.example.invalid/videos/${PREV}.mp4`, params: { aspect_ratio: '9:16', duration: 30, medias: [], prompt: '1편' } } } },
    });
    t.after(() => server.close());
    const ref = mp4(8);
    const prompt = uniquePrompt('Muse 앞 편 + 참고');
    await expectArgs(server, { ...videoBody(prompt), ...MUSE, prev: { job: PREV, seconds: 15 }, refVideos: [ref.url] },
      museArgv(prompt, { extra: [`--video-references=<file:mp4:${clip.length}:${sha256(clip)}>`, `--video-references=${ref.token}`] }), '앞 편 + 참고');
    await noFolders('앞 편 + 참고');
    server.resetCalls();
    expectInput(await post(server, { ...videoBody(uniquePrompt('합계')), ...MUSE, prev: { job: PREV, seconds: 15 }, refVideos: [mp4(16).url] }), 400, TEXT.total, '앞 편 15 + 16초');
    expectInput(await post(server, { ...videoBody(uniquePrompt('개수')), ...MUSE, prev: { job: PREV, seconds: 4 }, refVideos: Array.from({ length: 5 }, () => mp4(4).url) }), 400, TEXT.count(4), '앞 편 + 5개');
    assert.equal(createsOf(server).length, 0);
    await noFolders('거절');
  });

  it('참고 소리: 노래까지 5개 · 길이 한도 없음(Happy Wan 의 45초 합계를 쓰지 않는다)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const song = wav(5), long = [wav(20), wav(20), wav(20)];
    const prompt = uniquePrompt('Muse 노래 + 소리 셋');
    await expectArgs(server, { ...videoBody(prompt), ...MUSE, audio: song.url, refAudios: long.map((s) => s.url) },
      museArgv(prompt, { extra: [song, ...long].map((s) => `--audio-references=${s.token}`) }), '노래 + 20초 셋 (모두 65초)');
    await noFolders('소리');
    server.resetCalls();
    const a = wav(2);
    expectInput(await post(server, { ...videoBody(uniquePrompt('6개')), ...MUSE, refAudios: Array.from({ length: 6 }, () => a.url) }), 400, TEXT.audioCount, '6개');
    expectInput(await post(server, { ...videoBody(uniquePrompt('노래 + 5개')), ...MUSE, audio: song.url, refAudios: Array.from({ length: 5 }, () => a.url) }), 400, TEXT.audioCount, '노래 + 5개');
    assert.equal(createsOf(server).length, 0);
    await noFolders('거절');
  });

  it('/cost: 해상도 · 소리 켜기 없이 묻고, 사진 20 · 영상 5 · 소리 5 자리까지', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const img = (i) => `--image-references=00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const vid = (i) => `--video-references=00000000-0000-4000-8000-${String(60 + i).padStart(12, '0')}`;
    const aud = (i) => `--audio-references=00000000-0000-4000-8000-${String(50 + i).padStart(12, '0')}`;
    server.resetCalls();
    const r = await server.request('GET', '/cost?duration=10&aspect_ratio=16:9&resolution=720p&generate_audio=false&model=muse_video_2_0&images=30&videos=9&songs=1&audios=9');
    assert.equal(r.status, 200, r.text);
    const want = ['generate', 'cost', 'muse_video_2_0', '--prompt=cost', '--duration=10', '--aspect_ratio=16:9',
      ...Array.from({ length: 20 }, (_, i) => img(i)), ...Array.from({ length: 5 }, (_, i) => vid(i)), ...Array.from({ length: 5 }, (_, i) => aud(i))];
    assert.deepEqual(server.cliCalls().find((c) => c.argv[1] === 'cost').argv, [...want, ...G]);
  });
});
