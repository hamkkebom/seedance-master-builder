// 참고 영상 (Happy Wan @视频N) — POST /generate 의 refVideos: ['data:video/mp4;base64,…'] → 임시 파일 → --video-references.
// 기대 값은 Happy Wan 공식 API 문서(reference_video)와 이번 기능의 약속에서 옮겨 적었다 (서버 코드에서 가져오지 않는다):
//   · 네 모델이 모두 받는다 (Higgsfield 모델 표, 2026-12-22). Happy Wan · MAGI-2 는 첫 장면 · 끝 장면 사진과 함께 쓸 수 없다 (first_frame/last_frame 与 reference_* 互斥)
//   · Happy Wan: 한 개 2~45초, 앞 편 영상까지 모두 합쳐 45초 이하, 10개까지 · MAGI-2: 한 개 2~30초 · 모두 30초 · 5개 · Seedance: 한 개 2~30초 · 모두 30초 · 10개 (만든 곳의 사용 설명 seedance-2-5-and-2-6). 파일은 MP4 · MOV, 한 개 200MB
//   · 앞 편 영상이 붙으면 그것이 @视频1 — --video-references 에서 앞 편이 먼저, 참고 영상은 그 뒤
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';

import { mp4Seconds } from '../src/images.mjs';
import { startServer, waitFor } from './helpers/harness.mjs';
import { PARITY_LIMITS, fileToken, makePhotos } from './helpers/parity-cases.mjs';
import { G, auditLines, createsOf, expectInput, uniquePrompt, videoArgv, videoBody, videoCostArgv } from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const WAN = Object.freeze({ model: 'happy_wan' });
const TEXT = Object.freeze({
  type: '참고 영상은 MP4·MOV만 보낼 수 있어요.',
  size: '참고 영상은 한 개 200MB까지예요.',
  broken: '참고 영상 파일이 올바르지 않아요 (길이를 읽지 못했어요).',
  length: '참고 영상은 한 개 2~45초여야 합니다.',
  total: '참고 영상은 모두 합쳐 45초까지예요.',
  frames: 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 참고 영상을 함께 쓸 수 없어요.',
  count: (n) => `참고 영상은 ${n}개까지예요.`,
});
const post = (server, body) => server.request('POST', '/generate', { body });
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const box = (type, body) => { const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length, 0); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };

// 이 시험만 아는 MP4: ftyp + moov(mvhd: timescale 1000) + 무작위 free 상자 — 내용이 달라 「내 파일이 남았나」를 sha256 으로 가린다
function mp4(seconds, { mime = 'mp4', version = 0 } = {}) {
  const mvhd = Buffer.alloc(version ? 108 : 96);
  mvhd[0] = version;
  if (version) { mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(0, 24); mvhd.writeUInt32BE(Math.round(seconds * 1000), 28); }
  else { mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(Math.round(seconds * 1000), 16); }
  const bytes = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')), box('moov', box('mvhd', mvhd)), box('free', randomBytes(64))]);
  const ext = mime === 'quicktime' ? 'mov' : 'mp4';
  return { bytes, url: `data:video/${mime};base64,${bytes.toString('base64')}`, token: `<file:${ext}:${bytes.length}:${sha256(bytes)}>` };
}
// 서버는 이 시험 프로세스 안에서 돈다 → 서버의 임시 폴더 이름엔 이 프로세스 번호가 있다. 이 파일은 하나씩 돈다
const MINE = `seedance-server-${process.pid}-`;
const myFolders = () => readdirSync(tmpdir()).filter((n) => n.startsWith(MINE));
const waitForNoFolders = (where) => waitFor(() => myFolders().length === 0, { timeoutMs: 3000, message: () => `${where}: 임시 폴더가 남아 있어요 ${myFolders().join(', ')}` });

async function expectArgs(server, body, want, where) {
  server.resetCalls();
  const r = await post(server, body);
  assert.equal(r.status, 200, `${where}: ${r.status} ${r.text}`);
  const calls = createsOf(server);
  assert.equal(calls.length, 1, `${where}: 만들기는 한 번`);
  assert.deepEqual(calls[0].argv, [...want, ...G], where);
  return r;
}

describe('참고 영상 (POST /generate 의 refVideos · /cost?videos)', { concurrency: 1 }, () => {
  it('길이 읽기: mvhd 0판 · 1판, 앞머리가 아니면 null', () => {
    assert.equal(mp4Seconds(mp4(4.5).bytes), 4.5);
    assert.equal(mp4Seconds(mp4(12, { version: 1 }).bytes), 12);
    assert.equal(mp4Seconds(randomBytes(300)), null);
    assert.equal(mp4Seconds(Buffer.from(box('ftyp', Buffer.alloc(8)))), null, 'moov 가 없다');
  });

  it('Happy Wan + 참고 영상 → --video-references (붙인 순서대로) · MOV 도 받고 · 끝나면 임시 파일을 지운다 · 감사 로그에 수', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const [p1] = makePhotos(1, 'mixed');
    const a = mp4(5), b = mp4(3, { mime: 'quicktime' }), c = mp4(10, { version: 1 });
    const rows = [
      ['영상 하나', { refVideos: [a.url] }, [`--video-references=${a.token}`]],
      ['영상 셋: 붙인 순서', { refVideos: [a.url, b.url, c.url] }, [a, b, c].map((v) => `--video-references=${v.token}`)],
      ['사진 + 영상: 사진 다음 영상', { images: [p1], refVideos: [a.url] }, [`--image-references=${fileToken(p1)}`, `--video-references=${a.token}`]],
    ];
    for (const [name, more, extra] of rows) {
      const prompt = uniquePrompt(name);
      await expectArgs(server, { ...videoBody(prompt), ...WAN, ...more }, videoArgv(prompt, { ...WAN, extra }), name);
      await waitForNoFolders(name);
    }
    // 빈 값은 「참고 영상 없음」 — 어떤 모델이든
    for (const empty of [[], null, '']) {
      const prompt = uniquePrompt(`빈 ${JSON.stringify(empty)}`);
      await expectArgs(server, { ...videoBody(prompt), refVideos: empty }, videoArgv(prompt), `Seedance 빈 refVideos ${JSON.stringify(empty)}`);
    }
    const lines = auditLines(server).filter((l) => l.model === 'happy_wan');
    assert.deepEqual(lines.map((l) => l.refVideos), [1, 3, 1]);
  });

  it('검사: 첫/끝 장면 · 모양 · 길이 · 합계 · 개수 · 크기 — 거절하면 띄우지 않고 임시 폴더도 남지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const [p1, p2] = makePhotos(2, 'mixed');
    const ok = mp4(3);
    const refused = [
      ['MAGI-2 첫/끝 장면', { model: 'magi_2', images: [p1, p2], frames: true, refVideos: [ok.url] }, 400, TEXT.frames],
      ['Happy Wan 첫/끝 장면', { ...WAN, images: [p1, p2], frames: true, refVideos: [ok.url] }, 400, TEXT.frames],
      ['배열이 아님', { ...WAN, refVideos: ok.url }, 400, TEXT.type],
      ['webm', { ...WAN, refVideos: [`data:video/webm;base64,${ok.bytes.toString('base64')}`] }, 400, TEXT.type],
      ['주소', { ...WAN, refVideos: ['https://example.invalid/a.mp4'] }, 400, TEXT.type],
      ['글이 아닌 값', { ...WAN, refVideos: [{ toString: 1 }] }, 400, TEXT.type],
      ['MP4 앞머리가 아님', { ...WAN, refVideos: [`data:video/mp4;base64,${randomBytes(200).toString('base64')}`] }, 400, TEXT.broken],
      ['1.5초', { ...WAN, refVideos: [mp4(1.5).url] }, 400, TEXT.length],
      ['46초', { ...WAN, refVideos: [mp4(46).url] }, 400, TEXT.length],
      ['30 + 20초', { ...WAN, refVideos: [mp4(30).url, mp4(20).url] }, 400, TEXT.total],
      ['11개', { ...WAN, refVideos: Array.from({ length: 11 }, () => mp4(2).url) }, 400, TEXT.count(10)],
    ];
    for (const [name, more, status, text] of refused) {
      server.resetCalls();
      expectInput(await post(server, { ...videoBody(uniquePrompt(name)), ...more }), status, text, name);
      assert.equal(server.cliCalls().length, 0, `${name}: 띄우지 않는다`);
      await waitForNoFolders(name);
    }
    // 경계: 2초 · 45초 · 합쳐 45초 · 10개는 받는다
    for (const [name, list] of [['2초', [mp4(2)]], ['45초', [mp4(45)]], ['25 + 20초', [mp4(25), mp4(20)]], ['10개', Array.from({ length: 10 }, () => mp4(2))]]) {
      const prompt = uniquePrompt(name);
      await expectArgs(server, { ...videoBody(prompt), ...WAN, refVideos: list.map((v) => v.url) },
        videoArgv(prompt, { ...WAN, extra: list.map((v) => `--video-references=${v.token}`) }), name);
      await waitForNoFolders(name);
    }
  });

  it('앞 편 영상 + 참고 영상: 앞 편이 먼저(@视频1) · 개수와 45초에 앞 편도 든다', { timeout: 60000 }, async (t) => {
    const PREV = 'a0000f01-0000-4000-8000-000000000f01';
    const run = async (command, args) => {
      if (args.length === 1 && args[0] === '-version') return { code: 0, signal: null, timedOut: false };
      writeFileSync(args[args.length - 1], clip);
      return { code: 0, signal: null, timedOut: false };
    };
    const clip = randomBytes(8 * 1024);
    const source = randomBytes(32 * 1024);
    const httpsGet = async () => ({ status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(source.length) }, body: source });
    const server = await startServer({
      limits: PARITY_LIMITS, ffmpeg: 'ffmpeg', ffmpegRun: run, httpsGet,
      scenario: { [`generate get ${PREV}`]: { out: { id: PREV, job_type: 'happy_wan', status: 'completed', created_at: '2026-12-04T10:00:00Z',
        result_url: `https://cdn.example.invalid/videos/${PREV}.mp4`, params: { aspect_ratio: '9:16', duration: 15, medias: [], prompt: '1편', resolution: '720p' } } } },
    });
    t.after(() => server.close());
    const ref = mp4(8);
    const prompt = uniquePrompt('앞 편 + 참고');
    await expectArgs(server, { ...videoBody(prompt), ...WAN, prev: { job: PREV, seconds: 15 }, refVideos: [ref.url] },
      videoArgv(prompt, { ...WAN, extra: [`--video-references=<file:mp4:${clip.length}:${sha256(clip)}>`, `--video-references=${ref.token}`] }), '앞 편 + 참고');
    await waitForNoFolders('앞 편 + 참고');
    // 앞 편 15초 + 참고 31초 = 46초 → 거절 (앞 편을 받으러 가기 전에)
    server.resetCalls();
    expectInput(await post(server, { ...videoBody(uniquePrompt('합계')), ...WAN, prev: { job: PREV, seconds: 15 }, refVideos: [mp4(31).url] }), 400, TEXT.total, '앞 편까지 합계');
    assert.equal(createsOf(server).length, 0);
    // 앞 편이 있으면 참고 영상은 9개까지
    expectInput(await post(server, { ...videoBody(uniquePrompt('개수')), ...WAN, prev: { job: PREV, seconds: 2 }, refVideos: Array.from({ length: 10 }, () => mp4(2).url) }), 400, TEXT.count(9), '앞 편 + 10개');
    await waitForNoFolders('거절');
  });

  it('Seedance · MAGI-2 도 받는다: 모두 30초까지인 Seedance · MAGI-2 · 앞 편도 한도에 든다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const long = [mp4(2), mp4(28)];   // 꼭 30초
    let prompt = uniquePrompt('Seedance');
    await expectArgs(server, { ...videoBody(prompt), refVideos: long.map((v) => v.url) }, videoArgv(prompt, { extra: ['--mode=omni_reference', ...long.map((v) => `--video-references=${v.token}`)] }), 'Seedance');
    const edge = [mp4(2), mp4(28)];
    prompt = uniquePrompt('MAGI-2');
    await expectArgs(server, { ...videoBody(prompt), model: 'magi_2', refVideos: edge.map((v) => v.url) },
      videoArgv(prompt, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false', ...edge.map((v) => `--video-references=${v.token}`)] }), 'MAGI-2');
    await waitForNoFolders('받음');
    const prev = { job: 'a0000f01-0000-4000-8000-000000000f01', seconds: 15 };
    server.resetCalls();
    for (const [name, more, text] of [
      ['MAGI-2 31초', { model: 'magi_2', refVideos: [mp4(31).url] }, '참고 영상은 한 개 2~30초여야 합니다 (MAGI-2).'],
      ['MAGI-2 앞 편 15 + 16초', { model: 'magi_2', prev, refVideos: [mp4(16).url] }, 'MAGI-2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.'],
      ['MAGI-2 앞 편 + 5개', { model: 'magi_2', prev, refVideos: Array.from({ length: 5 }, () => mp4(2).url) }, TEXT.count(4)],
      ['Seedance 1초', { refVideos: [mp4(1).url] }, '참고 영상은 한 개 2~30초여야 합니다 (Seedance 2.5).'],
      ['Seedance 31초', { refVideos: [mp4(31).url] }, '참고 영상은 한 개 2~30초여야 합니다 (Seedance 2.5).'],
      ['Seedance 16 + 15초', { refVideos: [mp4(16).url, mp4(15).url] }, 'Seedance 2.5는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.'],
      ['Seedance 앞 편 15 + 16초', { prev, refVideos: [mp4(16).url] }, 'Seedance 2.5는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.'],
      ['Seedance 앞 편 + 10개', { prev, refVideos: Array.from({ length: 10 }, () => mp4(2).url) }, TEXT.count(9)],
    ]) expectInput(await post(server, { ...videoBody(uniquePrompt(name)), ...more }), 400, text, name);
    assert.equal(createsOf(server).length, 0);
    await waitForNoFolders('거절');
  });

  it('/cost: videos=N 이면 영상 자리를 N개 넣어 묻는다 (10개까지)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const place = (i) => `--video-references=00000000-0000-4000-8000-${String(60 + i).padStart(12, '0')}`;
    const asks = [
      ['/cost?duration=10&aspect_ratio=9:16&resolution=720p&model=happy_wan&videos=3', videoCostArgv({ ...WAN, duration: 10, extra: [0, 1, 2].map(place) })],
      ['/cost?duration=10&aspect_ratio=9:16&resolution=720p&model=happy_wan&videos=99', videoCostArgv({ ...WAN, duration: 10, extra: Array.from({ length: 10 }, (_, i) => place(i)) })],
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
