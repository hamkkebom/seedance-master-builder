// POST /generate — 본문 받기 · 일의 순서 · 프로그램 인자 · 실패 가르기 · 사진 · 답할 기한 · 감사 로그
// (spec 6.6 · 7.1 · 7.2, 9.2 의 T7 · T9 · T15). 기대 값은 spec 과 PC 도우미(tools/hf-helper.mjs)에서 옮겨 적었다 —
// 서버 코드에서 가져오지 않는다. 깨지는 시험은 「spec 과 다르다」는 뜻이다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assertNoSpawns, commandOf, flakySpawn, sleep, startServer, waitFor, whoOf } from './helpers/harness.mjs';
import { FAKE, PARITY_LIMITS, fileToken, makePhotos } from './helpers/parity-cases.mjs';
import {
  G, INPUT, MAX_GEN_BODY, MB, PHOTO_MAX, PHOTO_PREFIX, auditLines, clientTag, counts, createsOf, expectFail, expectInput, foldersHolding,
  settledCreates, uniquePhoto, uniquePrompt, used, videoArgv, videoBody,
} from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });   // 한도에 걸리지 않게 넉넉히
const post = (server, body, more = {}) => server.request('POST', '/generate', { body, ...more });
const plus = (before, videos, seconds) => [before[0] + videos, before[1] + seconds, before[2]];

// spec 6.3 의 인자 규칙: 사용자가 쓴 글은 --prompt= 의 값으로만 나타난다. 나머지 인자는 정해진 낱말 · 검사한 숫자 · 고른 값 · UUID · 서버가 만든 파일뿐
const FILE = '<file:(png|jpg|webp):\\d+:[0-9a-f]{64}>';
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ARG_SHAPES = [
  /^--duration=([4-9]|[12]\d|30)$/, /^--aspect_ratio=(16:9|4:3|1:1|3:4|9:16|21:9)$/, /^--resolution=(480p|720p|1080p)$/, /^--generate_audio=(true|false)$/,
  /^--enhance_prompt=false$/, /^--mode=omni_reference$/, new RegExp(`^--(start-image|end-image)=${FILE}$`),
  new RegExp(`^--image-references=(${FILE}|${ID})$`), /^--draft=(true|false)$/, new RegExp(`^--draft_job_id=${ID}$`),
];
function assertArgvRule(argv, prompt, where) {
  assert.deepEqual(argv.slice(0, 2), ['generate', 'create'], where);
  assert.ok(['seedance_2_5', 'magi_2', 'happy_wan'].includes(argv[2]), `${where}: 모델 자리에 ${argv[2]}`);
  assert.equal(argv[3], `--prompt=${prompt}`, where);
  assert.deepEqual(argv.slice(-2), [...G], where);
  for (const arg of argv.slice(4, -2)) {
    const wanLong = argv[2] === 'happy_wan' && /^--duration=(3[1-9]|4[0-5])$/.test(arg);   // Happy Wan 만 31~45초
    assert.ok(wanLong || ARG_SHAPES.some((shape) => shape.test(arg)), `${where}: 정해진 모양이 아닌 인자 ${JSON.stringify(arg)}`);
  }
  assert.equal(argv.filter((arg) => arg.startsWith('--prompt=')).length, 1, `${where}: --prompt= 은 하나뿐이어야 한다`);
}

// 만들기 한 번 → 200 이고 가짜 CLI 가 받은 인자가 정확히 want 인가
async function expectCreate(server, body, want, where, more) {
  server.resetCalls();
  const r = await post(server, body, more);
  assert.equal(r.status, 200, `${where}: ${r.status} ${r.text}`);
  const calls = createsOf(server);
  assert.equal(calls.length, 1, `${where}: 만들기는 한 번만 떠야 한다`);
  assert.deepEqual(calls[0].argv, [...want, ...G], where);
  assertArgvRule(calls[0].argv, want[3].slice('--prompt='.length), where);
  assert.equal(calls[0].hasStdin, false, `${where}: stdin 은 닫혀 있어야 한다`);
  return { r, call: calls[0] };
}

describe('POST /generate', { concurrency: 5 }, () => {
  /* ---------- T7: 프로그램 인자 ---------- */
  it('T7 프롬프트는 무엇이 들어 있어도 통째로 --prompt= 한 인자다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const cases = [
      ['줄바꿈 · 빈 줄 · 따옴표 · $() · 끼워 넣은 --resolution', '첫 줄\n\n셋째 줄 "큰따옴표" \'작은따옴표\' $(whoami) `id` --resolution=1080p'],
      ['셸이 뜻을 두는 글자', 'a; b & c | d > e < f ^ g %PATH% $HOME !x! (y) * ? ~ # && || \\\\server\\share'],
      ['플래그처럼 보이는 낱말', '고양이 --draft=true --image-references=/etc/passwd --duration=30 --json --no-color'],
      ['역슬래시와 따옴표, 끝의 역슬래시', 'C:\\temp\\"x" 끝이 역슬래시다 \\'],
      ['탭과 CRLF', '첫 줄\r\n\t둘째 줄'],
      ['한자 · 이모지', '图1의 인물이 图2의 골목을 걷는다 😀 ①'],
      ['앞뒤 공백만 뗀다', '  \n 가운데만 남는다 \n\n ', '가운데만 남는다'],
      ['글자가 아닌 값은 글자로 바꾼다', 12345, '12345'],
      ['25000자', '가'.repeat(25000)],
    ];
    for (const [name, sent, want = sent] of cases) {
      const { r } = await expectCreate(server, videoBody(sent), videoArgv(want), name);
      assert.match(r.json.id, new RegExp(`^${ID}$`), name);
    }
    assert.deepEqual(used(server), [cases.length, cases.length * 5, 0]);
  });

  it('T7 프롬프트가 아닌 칸에 넣은 글은 인자가 되지 못한다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const prompt = uniquePrompt('끼워 넣기');
    // 받아들여지는 것: 글자로 온 숫자 → 숫자, 그 밖의 칸은 정확히 true/false 일 때만 듣는다
    await expectCreate(server, {
      prompt, duration: '6', aspect_ratio: '16:9', resolution: '480p', generate_audio: 'false --draft=true',
      draft: 'true', frames: 'true', images: 'data:image/png;base64,AAAA', extra: '--image-references=/etc/passwd', '--draft': true,
    }, videoArgv(prompt, { duration: 6, aspect: '16:9', resolution: '480p', audio: true }), '모르는 칸 · 글자로 온 값');
    // 거절되는 것: 검사를 통과하지 못하면 아예 띄우지 않는다
    server.resetCalls();
    const before = used(server);
    const refused = [
      ['모델에 인자', { model: '--draft=true' }, INPUT.modelUnknown],
      ['모르는 모델', { model: 'sora' }, INPUT.modelUnknown],
      ['글로 바꿀 수 없는 모델', { model: { toString: 1, valueOf: 1 } }, INPUT.modelUnknown],
      ['길이에 덧붙임', { duration: '5 --resolution=1080p' }, INPUT.duration],
      ['길이에 명령', { duration: '5; rm -rf /' }, INPUT.duration],
      ['비율에 덧붙임', { aspect_ratio: '16:9 --draft=true' }, INPUT.ratio],
      ['비율 앞 공백', { aspect_ratio: ' 16:9' }, INPUT.ratio],
      ['해상도에 줄바꿈', { resolution: '720p\n--draft=true' }, INPUT.resolution],
      ['해상도에 NUL', { resolution: '720p\u0000' }, INPUT.resolution],
      ['초안 번호에 덧붙임', { draft_job_id: `${FAKE.video.draftDone} --draft=true` }, INPUT.draftId],
      ['초안 번호가 경로', { draft_job_id: '../../etc/passwd' }, INPUT.draftId],
    ];
    for (const [name, change, text] of refused) expectInput(await post(server, { ...videoBody(uniquePrompt(name)), ...change }), 400, text, name);
    assert.equal(server.cliCalls().length, 0, '거절한 요청은 프로그램을 띄우지 않는다');
    assert.deepEqual(used(server), before);
  });

  it('T7 모델 · 초안 · 첫/끝 장면 · 참조 사진의 인자 (도우미 555–563번째 줄 그대로)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const [p1, p2, p3] = makePhotos(3, 'mixed');   // png · jpeg · webp
    const refs = (...photos) => photos.map((p) => `--image-references=${fileToken(p)}`);
    const row = (name, change, argvOptions) => { const prompt = uniquePrompt(name); return [name, { ...videoBody(prompt), ...change }, videoArgv(prompt, argvOptions)]; };
    const cases = [
      row('기본값: 비율 9:16 · 720p · 소리 켬', { aspect_ratio: undefined, resolution: undefined, duration: 7 }, { duration: 7 }),
      row('소리 끔', { generate_audio: false }, { audio: false }),
      row('길이는 반올림 (4.4 → 4)', { duration: 4.4 }, { duration: 4 }),
      row('길이는 반올림 (29.6 → 30)', { duration: 29.6 }, { duration: 30 }),
      row('모든 비율 · 해상도 중 하나', { aspect_ratio: '21:9', resolution: '1080p' }, { aspect: '21:9', resolution: '1080p' }),
      row('참조 사진 3장', { images: [p1, p2, p3] }, { extra: ['--mode=omni_reference', ...refs(p1, p2, p3)] }),
      row('첫 장면 · 끝 장면', { images: [p1, p2], frames: true },
        { extra: ['--mode=omni_reference', `--start-image=${fileToken(p1)}`, `--end-image=${fileToken(p2)}`] }),
      row('frames 인데 사진이 3장이면 참조 사진으로', { images: [p1, p2, p3], frames: true }, { extra: ['--mode=omni_reference', ...refs(p1, p2, p3)] }),
      row('frames 인데 사진이 1장이면 참조 사진으로', { images: [p3], frames: true }, { extra: ['--mode=omni_reference', ...refs(p3)] }),
      row('초안', { draft: true }, { extra: ['--draft=true'] }),
      row('초안 + 참조 사진: --draft 는 맨 뒤', { draft: true, images: [p2] }, { extra: ['--mode=omni_reference', ...refs(p2), '--draft=true'] }),
      row('MAGI: 언제나 1080p · enhance_prompt=false · 초안 없음', { model: 'magi_2', resolution: '480p', draft: true },
        { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false'] }),
      row('MAGI: 틀린 해상도를 보내도 1080p', { model: 'magi_2', resolution: 'bogus' }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false'] }),
      row('MAGI + 참조 사진: --mode 없음', { model: 'magi_2', images: [p1, p2] }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false', ...refs(p1, p2)] }),
      row('MAGI + 첫/끝 장면: --mode 없음', { model: 'magi_2', images: [p1, p2], frames: true },
        { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false', `--start-image=${fileToken(p1)}`, `--end-image=${fileToken(p2)}`] }),
      row('Happy Wan: 고른 해상도 · 초안 없음 · enhance_prompt 없음', { model: 'happy_wan', resolution: '480p', draft: true }, { model: 'happy_wan', resolution: '480p' }),
      row('Happy Wan: 45초까지', { model: 'happy_wan', duration: 45 }, { model: 'happy_wan', duration: 45 }),
      row('Happy Wan + 참조 사진: --mode 없음 (기본 generate)', { model: 'happy_wan', images: [p1, p2] }, { model: 'happy_wan', extra: refs(p1, p2) }),
      row('Happy Wan + 첫/끝 장면: --mode 없음', { model: 'happy_wan', images: [p1, p2], frames: true },
        { model: 'happy_wan', extra: [`--start-image=${fileToken(p1)}`, `--end-image=${fileToken(p2)}`] }),
      row('모델을 비우면 기본 모델로', { model: '' }, {}),
    ];
    for (const [name, body, want] of cases) {
      const { call } = await expectCreate(server, body, want, name);
      assert.ok(!call.argv.includes('--draft=true') || !['magi_2', 'happy_wan'].includes(body.model), `${name}: MAGI · Happy Wan 에는 --draft 가 없어야 한다`);
    }
  });

  it('T7 초안 확정은 초안의 프롬프트 · 길이 · 비율 · 사진 번호를 쓴다 (도우미 520–529번째 줄)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const [p1] = makePhotos(1);
    const idRefs = (ids) => ids.map((id) => `--image-references=${id}`);

    // 보낸 프롬프트 · 길이 · 비율 · 사진 · 모델 · 초안 표시는 버리고, 해상도만 보낸 것을 쓴다
    const done = FAKE.video.draftDone;
    let before = used(server);
    const { call } = await expectCreate(server,
      { draft_job_id: done, prompt: '이 글은 쓰이지 않는다', duration: 30, aspect_ratio: '1:1', resolution: '1080p', generate_audio: false, images: [p1], model: 'magi_2', draft: true, frames: true },
      videoArgv(FAKE.draftDone.prompt, { duration: 8, aspect: '16:9', resolution: '1080p', audio: true,
        extra: ['--mode=omni_reference', ...idRefs(FAKE.draftDone.mediaIds), '--draft=false', `--draft_job_id=${done}`] }), '다 된 초안');
    assert.deepEqual(call.files, [], '초안 확정에는 보낸 사진을 올리지 않는다');
    assert.deepEqual(server.cliCalls().map(commandOf), ['generate get', 'generate create'], '초안을 먼저 읽고 만든다');
    assert.deepEqual(server.cliCalls()[0].argv, ['generate', 'get', done, ...G]);
    assert.deepEqual(used(server), plus(before, 1, 8), '길이는 초안의 길이(8초)로 센다');

    // 옛 모양의 초안: draft:'true' · generate_audio:'False' · image_references
    const legacy = FAKE.video.draftLegacy;
    await expectCreate(server, { draft_job_id: legacy },
      videoArgv(FAKE.draftLegacy.prompt, { duration: 5, aspect: '9:16', resolution: '720p', audio: false,
        extra: ['--mode=omni_reference', ...idRefs(FAKE.draftLegacy.mediaIds), '--draft=false', `--draft_job_id=${legacy}`] }), '옛 모양의 초안');

    // 확정할 수 없는 것들 — 초안은 읽지만 만들지는 않는다
    before = used(server);
    const refused = [
      ['아직 만드는 초안', FAKE.video.draftPending, 409, INPUT.draftPending],
      ['초안이 아닌 영상', FAKE.video.plain, 400, INPUT.draftMissing],
      ['다른 모델(MAGI)의 영상', FAKE.video.magi, 400, INPUT.draftMissing],
      ['없는 번호', FAKE.missing, 400, INPUT.draftMissing],
    ];
    for (const [name, id, status, text] of refused) {
      server.resetCalls();
      expectInput(await post(server, { ...videoBody(uniquePrompt(name)), draft_job_id: id }), status, text, name);
      assert.deepEqual(server.cliCalls().map((c) => c.argv), [['generate', 'get', id, ...G]], `${name}: 초안만 읽는다`);
    }
    // 모양이 틀린 번호는 프로그램을 띄우지도 않는다
    server.resetCalls();
    expectInput(await post(server, { ...videoBody(uniquePrompt('틀린 번호')), draft_job_id: 'not-a-uuid' }), 400, INPUT.draftId);
    assert.equal(server.cliCalls().length, 0);
    assert.deepEqual(used(server), before, '거절한 초안 확정은 세지 않는다');
  });

  /* ---------- 입력 검사 (도우미 530–543번째 줄의 순서 · 문장) ---------- */
  it('T7 잘못된 입력은 400/413 이고 프로그램을 띄우지 않는다 (-로 시작 · 3초 · 31초 · 비율 · 해상도 · NUL)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const ok = videoBody('멀쩡한 프롬프트');
    const cases = [
      ['빈 프롬프트', { prompt: '' }, 400, INPUT.promptEmpty],
      ['공백뿐인 프롬프트', { prompt: ' \n\t ' }, 400, INPUT.promptEmpty],
      ['프롬프트 칸이 없다', { prompt: undefined }, 400, INPUT.promptEmpty],
      ['25001자', { prompt: '가'.repeat(25001) }, 413, INPUT.promptLong],
      ['-로 시작', { prompt: '--draft=true 고양이' }, 400, INPUT.promptDash],
      ['공백 뒤 -로 시작 (공백을 떼고 본다)', { prompt: '   -x 고양이' }, 400, INPUT.promptDash],
      ['NUL 이 든 프롬프트', { prompt: '고양이\u0000--draft=true' }, 400, INPUT.promptChars],
      ['3초', { duration: 3 }, 400, INPUT.duration],
      ['31초', { duration: 31 }, 400, INPUT.duration],
      ['3.4초 (반올림하면 3)', { duration: 3.4 }, 400, INPUT.duration],
      ['30.5초 (반올림하면 31)', { duration: 30.5 }, 400, INPUT.duration],
      ['길이가 글자', { duration: 'abc' }, 400, INPUT.duration],
      ['길이 칸이 없다', { duration: undefined }, 400, INPUT.duration],
      ['길이가 null', { duration: null }, 400, INPUT.duration],
      ['Happy Wan 46초', { model: 'happy_wan', duration: 46 }, 400, INPUT.durationWan],
      ['Happy Wan 3초', { model: 'happy_wan', duration: 3 }, 400, INPUT.durationWan],
      ['Seedance 45초 (45초는 Happy Wan 만)', { duration: 45 }, 400, INPUT.duration],
      ['MAGI-2 31초', { model: 'magi_2', duration: 31 }, 400, INPUT.duration],
      ['없는 비율', { aspect_ratio: '2:1' }, 400, INPUT.ratio],
      ['콘티에만 있는 비율', { aspect_ratio: '4:5' }, 400, INPUT.ratio],
      ['없는 해상도', { resolution: '4k' }, 400, INPUT.resolution],
      ['대문자 해상도', { resolution: '720P' }, 400, INPUT.resolution],
      // 순서: 프롬프트(빔 → 김 → -) → 길이 → 비율 → 해상도 → 사진
      ['순서 1: 프롬프트가 먼저', { prompt: '', duration: 3, aspect_ratio: 'x', resolution: 'y', images: ['bad'] }, 400, INPUT.promptEmpty],
      ['순서 2: 너무 긴 것이 -보다 먼저', { prompt: `-${'가'.repeat(25000)}` }, 413, INPUT.promptLong],
      ['순서 3: 길이가 비율보다 먼저', { duration: 3, aspect_ratio: 'x', resolution: 'y', images: ['bad'] }, 400, INPUT.duration],
      ['순서 4: 비율이 해상도보다 먼저', { aspect_ratio: 'x', resolution: 'y', images: ['bad'] }, 400, INPUT.ratio],
      ['순서 5: 해상도가 사진보다 먼저', { resolution: 'y', images: ['bad'] }, 400, INPUT.resolution],
      ['순서 6: 마지막이 사진', { images: ['bad'] }, 400, INPUT.photoType],
    ];
    for (const [name, change, status, text] of cases) expectInput(await post(server, { ...ok, ...change }), status, text, name);
    assert.equal(server.cliCalls().length, 0, '검사에서 떨어진 요청은 프로그램을 한 번도 띄우지 않는다');
    assert.deepEqual(used(server), [0, 0, 0], '세지도 않는다');
    assert.deepEqual(counts(server).jobs, []);
    assert.equal(auditLines(server).length, 0);
  });

  /* ---------- 7.1: 본문 ---------- */
  it('7.1 본문: 길이를 알리지 않아도 받는다 · 빈 본문 · JSON 이 아닌 본문 · 알린 길이가 한도를 넘으면 읽지 않고 413', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    // Content-Length 없이 (프록시가 다시 포장한 요청)
    const prompt = uniquePrompt('chunked');
    await expectCreate(server, videoBody(prompt), videoArgv(prompt), 'Content-Length 없는 요청', { chunked: true });
    server.resetCalls();
    const before = used(server);

    expectInput(await server.request('POST', '/generate', { rawBody: '' }), 400, INPUT.json, '빈 본문 (Content-Length: 0)');
    expectInput(await server.request('POST', '/generate'), 400, INPUT.json, '본문이 아예 없다');
    expectInput(await server.request('POST', '/generate', { rawBody: '', chunked: true, headers: { 'transfer-encoding': 'chunked' } }), 400, INPUT.json, '빈 본문 (길이 모름)');
    for (const raw of ['{"prompt":', 'not json at all', '{prompt: "x"}', `${JSON.stringify(videoBody('두 번'))}${JSON.stringify(videoBody('두 번'))}`]) {
      expectInput(await server.request('POST', '/generate', { rawBody: raw }), 400, INPUT.json, `JSON 이 아님: ${raw.slice(0, 20)}`);
    }
    // JSON 이기는 하지만 객체가 아니다 — spec 에 따로 적혀 있지 않다. 400(입력 오류)이어야 하고 500 이면 안 된다
    for (const raw of ['null', '[]', '"글자"', '42', 'true', '[{"prompt":"x","duration":5}]']) {
      const r = await server.request('POST', '/generate', { rawBody: raw });
      assert.equal(r.status, 400, `객체가 아닌 JSON ${raw}: ${r.status} ${r.text}`);
      assert.equal(r.json.code, 'bad_input', raw);
      assert.ok([INPUT.json, INPUT.promptEmpty].includes(r.json.error), `객체가 아닌 JSON ${raw}: ${r.json.error}`);
    }

    // 알린 길이가 한도보다 크다 → 본문을 한 글자도 보내지 않았는데 바로 413 (기다렸다면 답이 오지 않는다)
    const big = await server.request('POST', '/generate', { headers: { 'content-length': String(MAX_GEN_BODY + 1) }, end: false, timeoutMs: 8000 });
    expectInput(big, 413, INPUT.bigVideo, '한도 + 1바이트');
    assert.equal(big.headers.connection, 'close', '읽지 않고 거절한 연결은 닫는다 (spec 4.1)');
    const huge = await server.request('POST', '/generate', { headers: { 'content-length': '100000000000' }, end: false, timeoutMs: 8000 });
    expectInput(huge, 413, INPUT.bigVideo, '100GB');

    assert.equal(server.cliCalls().length, 0);
    assert.deepEqual(used(server), before);
  });

  it('7.1 본문: 느린 올리기는 408 slow_upload (멈춘 시간 · 전체 시간), 한도와 같은 길이는 413 이 아니다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { bodyIdleMs: 500, bodyDeadlineMs: 1500 } });
    t.after(() => server.close());
    server.resetCalls();

    // 조금 보내고 멈춘다 → 멈춘 지 0.5초 뒤 408
    const stalled = await server.request('POST', '/generate', { rawBody: '{"prompt":"올리다 멈', headers: { 'content-length': '5000' }, end: false, timeoutMs: 10000 });
    expectFail(stalled, 'slow_upload', { where: '멈춘 올리기' });
    assert.ok(stalled.ms >= 400, `멈춘 시간이 지나야 한다 (${stalled.ms}ms)`);

    // 한 글자도 보내지 않는다. 알린 길이는 한도와 똑같다 → 413 이 아니라, 받으려고 기다리다 408
    const atCap = await server.request('POST', '/generate', { headers: { 'content-length': String(MAX_GEN_BODY) }, end: false, timeoutMs: 10000 });
    expectFail(atCap, 'slow_upload', { where: '한도와 같은 길이' });

    // 0.1초마다 한 글자씩 — 멈춘 적은 없지만 전체 기한(1.5초)을 넘긴다
    let drip = null;
    const slow = await server.request('POST', '/generate', {
      rawBody: '{"prompt":"', headers: { 'content-length': '100000' }, end: false, timeoutMs: 15000,
      onRequest: (req) => { drip = setInterval(() => { if (!req.destroyed) req.write('가'); }, 100); },
    });
    clearInterval(drip);
    expectFail(slow, 'slow_upload', { where: '느리게 계속 올리기' });
    assert.ok(slow.ms >= 1300, `전체 기한이 지나야 한다 (${slow.ms}ms)`);

    assert.equal(server.cliCalls().length, 0, '받다 만 요청은 프로그램을 띄우지 않는다');
    assert.deepEqual(used(server), [0, 0, 0]);
    // 서버는 멀쩡하다
    const prompt = uniquePrompt('느린 올리기 뒤');
    await expectCreate(server, videoBody(prompt), videoArgv(prompt), '그 뒤의 보통 요청');
  });

  it('7.1 큰 본문(1MB 초과)은 한 번에 둘까지 — 셋째는 기다리다 503 busy, 작은 본문은 기다리지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { largeBodyWaitMs: 700 } });
    t.after(() => server.close());
    assert.equal((await server.request('GET', '/list')).status, 200);   // 통행증 확인을 먼저 끝내 둔다
    server.resetCalls();
    const bigLength = String(2 * MB);
    // 2MB 를 보내겠다고 알리고 조금만 보낸 채 붙들고 있는 두 요청
    const holders = [0, 1].map(() => {
      const ctrl = new AbortController();
      const done = server.request('POST', '/generate', { rawBody: '{"prompt":"', headers: { 'content-length': bigLength }, end: false, signal: ctrl.signal, timeoutMs: 20000 })
        .then((r) => r, (e) => e);
      return { ctrl, done };
    });
    await sleep(300);   // 두 요청이 자리를 잡을 때까지
    const prompt = uniquePrompt('작은 본문');
    const [third, small] = await Promise.all([
      server.request('POST', '/generate', { headers: { 'content-length': bigLength }, end: false, timeoutMs: 10000 }),
      post(server, videoBody(prompt)),
    ]);
    expectFail(third, 'busy', { where: '셋째 큰 본문' });
    assert.ok(third.ms >= 600, `자리를 기다린 뒤에 거절한다 (${third.ms}ms)`);
    assert.equal(small.status, 200, `작은 본문은 기다리지 않는다: ${small.text}`);

    // 붙들던 요청이 떠나면 자리가 돌아온다 → 진짜 큰 본문(2MB 남짓)이 들어간다
    for (const h of holders) h.ctrl.abort();
    for (const h of holders) assert.equal((await h.done).name, 'AbortError');
    const padded = uniquePrompt('큰 본문');
    const r = await post(server, { ...videoBody(padded), padding: 'x'.repeat(2 * MB) });
    assert.equal(r.status, 200, `자리가 돌아와야 한다: ${r.text}`);
    const creates = await settledCreates(server);
    assert.deepEqual(creates.map((c) => c.argv[3]), [`--prompt=${prompt}`, `--prompt=${padded}`]);
    assert.deepEqual(used(server), [2, 10, 0]);
  });

  it('7.1 서버 설정: 머리말 15초 · 요청 290초 · 연결 유지 65초 · 소켓 시간제한 없음 — src/main.mjs 가 여는 진짜 http 서버에서 읽는다', { timeout: 30000 }, async (t) => {
    // 다른 시험들은 시험장(harness)이 같은 값으로 연 서버에 붙는다 → 운영에서 쓰는 값은 여기서만 본다
    const dir = mkdtempSync(path.join(tmpdir(), 'seedance-money-main-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // 먼저 읽히는 조각: 듣기 시작하려는 순간의 서버 설정을 적고 끝낸다. 진짜로 듣지 않고, 밖으로 나가는 길(프로그램 띄우기 · 인터넷)은 모두 막아 둔다
    const preload = `
      import http from 'node:http';
      import net from 'node:net';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const refuse = (what) => () => { throw new Error('blocked in test: ' + what); };
      for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) childProcess[name] = refuse(name);
      net.Socket.prototype.connect = function connect() { queueMicrotask(() => this.destroy(new Error('blocked in test: connect'))); return this; };
      globalThis.fetch = async () => { throw new Error('blocked in test: fetch'); };
      http.Server.prototype.listen = function listen() {
        setImmediate(() => {
          const seen = { headersTimeout: this.headersTimeout, requestTimeout: this.requestTimeout, keepAliveTimeout: this.keepAliveTimeout, timeout: this.timeout };
          process.stdout.write('\\nSETTINGS ' + JSON.stringify(seen) + '\\n', () => process.exit(0));
        });
        return this;
      };
      syncBuiltinESMExports();
    `;
    const env = {
      SystemRoot: process.env.SystemRoot || '', TEMP: dir, TMP: dir, TMPDIR: dir, PATH: '',   // 임시 폴더도 PATH 도 이 시험의 것 — 진짜 프로그램을 찾지 못한다
      SEEDANCE_DATA_DIR: path.join(dir, 'data'), SEEDANCE_ALLOW_EPHEMERAL: '1', SEEDANCE_HF_ACCOUNT: 'maker-team@example.com', SEEDANCE_HF_CLI: path.join(dir, 'no-such-program'),
    };
    const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, fileURLToPath(new URL('../src/main.mjs', import.meta.url))],
      { env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    t.after(() => { child.kill(); });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error(`main.mjs 가 끝나지 않았어요\n${out}\n${err}`)); }, 15000);
      child.once('error', reject);
      child.once('close', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
    });
    const line = out.split('\n').find((text) => text.startsWith('SETTINGS '));
    assert.ok(line, `main.mjs 가 http 서버로 듣기 시작하지 않았어요 (exit ${code})\n${out}\n${err}`);
    assert.deepEqual(JSON.parse(line.slice('SETTINGS '.length)), { headersTimeout: 15_000, requestTimeout: 290_000, keepAliveTimeout: 65_000, timeout: 0 }, 'spec 7.1 의 서버 설정');
  });

  /* ---------- 7.2: 일의 순서 ---------- */
  it('7.2-2 오늘 한도가 찼으면 본문을 읽지 않고 429 — 본문 크기 · 본문 내용보다 먼저', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { videos: 3 }, state: { video: { count: 3, seconds: 15 } } });
    t.after(() => server.close());
    server.resetCalls();
    const text = { vars: { limit: 3 } };
    // 100MB 를 보내겠다고만 하고 보내지 않는다 — 본문을 기다렸다면 답이 오지 않는다
    const unread = await server.request('POST', '/generate', { headers: { 'content-length': '100000000' }, end: false, timeoutMs: 8000 });
    expectFail(unread, 'limit_video', { ...text, where: '보내지 않은 100MB' });
    assert.equal(unread.headers.connection, 'close');
    expectFail(await server.request('POST', '/generate', { headers: { 'content-length': String(MAX_GEN_BODY + 1) }, end: false, timeoutMs: 8000 }),
      'limit_video', { ...text, where: '한도를 넘는 길이 (413 보다 먼저)' });
    expectFail(await server.request('POST', '/generate', { rawBody: 'not json' }), 'limit_video', { ...text, where: 'JSON 이 아닌 본문 (400 보다 먼저)' });
    expectFail(await post(server, videoBody('')), 'limit_video', { ...text, where: '빈 프롬프트 (400 보다 먼저)' });
    assert.equal(server.cliCalls().length, 0);
    assert.deepEqual(used(server), [3, 15, 0]);
  });

  it('7.2-4 글로 바꿀 수 없는 값(toString · valueOf 가 함수가 아닌 객체)은 그 칸의 400 — 500 internal 로 떨어지지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const odd = { toString: 1, valueOf: 1 };   // JSON 으로 보낼 수 있고, String() · Number() 가 TypeError 를 던진다
    const video = (more) => ['/generate', videoBody(uniquePrompt('이상한 값'), more)];
    const board = (more) => ['/storyboard', { prompt: uniquePrompt('이상한 콘티 값'), aspect_ratio: '16:9', ...more }];
    const cases = [
      ['영상 prompt', video({ prompt: odd }), INPUT.promptEmpty],
      ['영상 duration', video({ duration: odd }), INPUT.duration],
      ['영상 aspect_ratio', video({ aspect_ratio: odd }), INPUT.ratio],
      ['영상 resolution', video({ resolution: odd }), INPUT.resolution],
      ['영상 draft_job_id', video({ draft_job_id: odd }), INPUT.draftId],
      ['영상 draft_job_id = {}', video({ draft_job_id: {} }), INPUT.draftId],
      ['영상 model', video({ model: odd }), INPUT.modelUnknown],
      ['영상 사진', video({ images: [odd] }), INPUT.photoType],
      ['콘티 prompt', board({ prompt: odd }), INPUT.boardPromptEmpty],
      ['콘티 aspect_ratio', board({ aspect_ratio: odd }), INPUT.ratio],
      ['콘티 사진', board({ images: [odd] }), INPUT.photoType],
    ];
    for (const [name, [route, body], text] of cases) expectInput(await server.request('POST', route, { body }), 400, text, name);
    assert.equal(createsOf(server).length, 0, '띄우지 않는다');
    assert.deepEqual(used(server), [0, 0, 0], '자리를 쓰지 않는다');
    assert.deepEqual(server.lines().filter((line) => line.msg === 'request failed'), [], '코드 오류(500)로 떨어진 요청이 없다');
  });

  it('7.2-1 멈춰 둔 서버(paused)는 만들기만 거절한다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, paused: true });
    t.after(() => server.close());
    server.resetCalls();
    expectFail(await post(server, videoBody(uniquePrompt('paused'))), 'paused');
    assert.equal(createsOf(server).length, 0);
    assert.deepEqual(used(server), [0, 0, 0]);
    assert.equal((await server.request('GET', '/list')).status, 200, '읽기는 된다');
  });

  /* ---------- 7.2-12: 결과 ---------- */
  it('7.2-12 작업 번호 꺼내기 (도우미 565–567번째 줄): 배열 · 객체 · job_id · jobs · 글 속의 번호', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const cases = [
      ['["<번호>"] — CLI 1.1.20 의 답', (id) => [id], 'queued'],
      ['[{ id, status }]', (id) => [{ id, status: 'in_progress' }], 'in_progress'],
      ['{ id }', (id) => ({ id }), 'queued'],
      ['{ job_id, status }', (id) => ({ job_id: id, status: 'waiting' }), 'waiting'],
      ['{ jobs: [{ id, status }] }', (id) => ({ jobs: [{ id, status: 'queued' }, { id: randomUUID() }] }), 'queued'],
      ['JSON 이 아닌 글 속의 번호', (id) => `Created job ${id} (queued)\n`, 'queued'],
    ];
    for (const [name, out, status] of cases) {
      const id = randomUUID();
      server.setScenario({ 'generate create': { out: out(id) } });
      const r = await post(server, videoBody(uniquePrompt(name)), { headers: { 'x-maker-client': 'maker-client-ids' } });
      assert.equal(r.status, 200, `${name}: ${r.text}`);
      assert.deepEqual(r.json, { id, status }, name);
      const entry = server.files.readState().jobs[id];
      assert.ok(entry, `${name}: 작업 번호를 적어 둔다`);
      assert.deepEqual(Object.keys(entry).sort(), ['at', 'c', 'k'], name);
      assert.equal(entry.k, 'video', name);
      assert.equal(entry.c, clientTag('maker-client-ids'), name);
      assert.ok(Math.abs(entry.at - server.clock.now()) < 60000, name);
    }
    assert.deepEqual(used(server), [cases.length, cases.length * 5, 0]);
    assert.equal(auditLines(server).length, cases.length);
  });

  it('7.2-12 실패 가르기: 크레딧 · 연결 전 실패는 자리를 돌려주고, 그 밖 · 번호 없는 성공 · 보낸 뒤 끊김은 자리를 둔다 (상태 코드 · 문장까지)', { timeout: 90000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const strayId = randomUUID();
    const steps = [
      { name: '크레딧 부족 (영어)', rule: { code: 1, err: 'Error: Insufficient credits to run this generation' }, code: 'hf_credits', refund: true },
      { name: '크레딧 부족 (한국어)', rule: { code: 1, err: '크레딧이 부족합니다.' }, code: 'hf_credits', refund: true },
      { name: '연결 실패 — 아무 답도 받기 전', rule: { code: 1, err: 'Error: dial tcp 198.51.100.7:443: connect: connection refused' }, code: 'hf_unreachable', refund: true },
      // 요청을 보낸 뒤 답만 못 받았을 수 있다 → 접수됐는지 모른다 (로그인 파일은 그대로다 → 로그인 풀림도 아니다)
      { name: '응답 없음 + 로그인 힌트 → 접수됐는지 모른다', code: 'unknown_state', refund: false,
        rule: { code: 2, err: 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login' } },
      { name: '연결 실패지만 이미 답을 받기 시작한 뒤 → 접수됐는지 모른다', rule: { code: 1, out: 'uploading reference 1/2\n', err: 'Error: request timed out' }, code: 'unknown_state', refund: false },
      { name: '그 밖의 거절 — Error: 줄을 원문으로', rule: { code: 1, err: 'Error: prompt rejected by moderation\nHint: change the prompt' }, code: 'hf_error',
        detail: 'prompt rejected by moderation', refund: false },
      { name: 'Error: 줄이 없으면 Hint 가 아닌 마지막 줄', rule: { code: 1, err: 'first line\nsomething odd happened\nHint: try again later\n' }, code: 'hf_error',
        detail: 'something odd happened', refund: false },
      { name: '명령을 시키는 말은 원문을 통째로 뺀다', rule: { code: 1, err: 'Error: please run hf generate list to see your jobs' }, code: 'hf_error', detail: null, refund: false },
      { name: '이메일은 가린다', rule: { code: 1, err: 'Error: account owner-person@example.com cannot create jobs' }, code: 'hf_error',
        detail: 'account ***@*** cannot create jobs', refund: false },
      { name: '꺾쇠는 뺀다', rule: { code: 1, err: 'Error: field <duration> is invalid' }, code: 'hf_error', detail: 'field duration is invalid', refund: false },
      { name: '0으로 끝났지만 번호가 없다 → 접수됐는지 모른다', rule: { code: 0, out: '{"ok":true}\n' }, code: 'unknown_state', refund: false },
      { name: '0으로 끝났지만 아무것도 찍지 않았다', rule: { code: 0, out: '' }, code: 'unknown_state', refund: false },
      // 번호가 보이면 만들어졌을 수 있다 → 성공으로 보지도, 실패로 풀어 주지도 않는다 (번호는 적어 둔다)
      { name: '번호를 찍었지만 0이 아닌 값으로 끝났다 → 접수됐는지 모른다', rule: { code: 1, out: `["${strayId}"]\n`, err: 'Error: upstream said no' }, code: 'unknown_state', refund: false },
    ];
    for (const step of steps) {
      server.setScenario({ 'generate create': step.rule });
      server.resetCalls();
      const before = used(server);
      const r = await post(server, videoBody(uniquePrompt(step.name)));
      expectFail(r, step.code, { detail: step.detail, where: step.name });
      assert.equal(createsOf(server).length, 1, `${step.name}: 프로그램은 한 번 떴다`);
      assert.deepEqual(used(server), step.refund ? before : plus(before, 1, 5), `${step.name}: ${step.refund ? '자리를 돌려준다' : '자리를 그대로 둔다'}`);
    }
    // 원문은 160자까지
    server.setScenario({ 'generate create': { code: 1, err: `Error: ${'long words here '.repeat(30)}` } });
    const long = await post(server, videoBody(uniquePrompt('긴 원문')));
    assert.equal(long.status, 502, long.text);
    const detail = /^Higgsfield가 요청을 받지 않았어요\. 잠시 뒤 다시 눌러 주세요\. \(원문: (.*)\)$/.exec(long.json.error);
    assert.ok(detail, long.json.error);
    assert.ok(detail[1].length > 0 && detail[1].length <= 160 && 'long words here '.repeat(30).startsWith(detail[1]), `원문은 160자까지: ${detail[1].length}자`);

    assert.deepEqual(counts(server).jobs, [strayId], '0이 아닌 값으로 끝났어도 보인 번호는 적어 둔다 (목록 · 다운로드가 우리 것으로 알아본다)');
    assert.equal(server.files.readState().jobs[strayId].k, 'video');
    assert.equal(auditLines(server).length, 0, '성공하지 않은 만들기는 감사 로그에 create 줄을 남기지 않는다');
    // 「응답 없음 + 로그인 힌트」를 로그인 풀림으로 보지 않았다 → 다음 만들기가 된다
    server.setScenario({});
    const ok = await post(server, videoBody(uniquePrompt('실패들 뒤')));
    assert.equal(ok.status, 200, ok.text);
  });

  it('7.2-12 요청을 보낸 뒤의 문제(서버 오류 · 응답 못 읽음 · 끊김 · 번호 보임)는 「접수됐는지 모른다」 — 자리를 두고, 2분 동안 같은 요청을 막는다', { timeout: 90000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const strayId = randomUUID();
    // 진짜 프로그램이 이럴 때 하는 말들. 크레딧 낱말(balance)이 섞인 프롬프트가 되돌아와도 「크레딧 부족」으로 풀어 주지 않는다
    const maybe = [
      ['답 없이 멈춤', { code: 2, err: 'Error: higgsfield: timed out' }],
      ['응답 없음', { code: 2, err: 'Error: higgsfield: request failed (no response received)' }],
      ['게이트웨이 시간 초과(504)', { code: 1, err: 'Error: Gateway Timeout (status 504)' }],
      ['응답을 읽지 못함', { code: 1, err: 'Error: Failed to read Higgsfield API response.' }],
      ['번호를 돌려주지 않음', { code: 1, err: 'Error: Higgsfield API did not return a job id.' }],
      ['서버 오류', { code: 1, err: 'Error: higgsfield: server error' }],
      ['번호가 보이는데 실패로 끝남', { code: 1, out: `["${strayId}"]\n`, err: 'Error: upstream said no' }],
      ['응답 풀이 실패 + 프롬프트가 되돌아옴', { code: 1, err: 'Error: Failed to decode response. Body: {"params":{"prompt":"work-life balance"}}' }],
    ];
    for (const [name, rule] of maybe) {
      server.setScenario({ 'generate create': rule });
      server.resetCalls();
      const before = used(server);
      const body = videoBody(uniquePrompt(`${name} work-life balance`));
      expectFail(await post(server, body), 'unknown_state', { where: name });
      assert.equal((await settledCreates(server)).length, 1, `${name}: 프로그램은 한 번 떴다`);
      assert.deepEqual(used(server), plus(before, 1, 5), `${name}: 자리를 그대로 둔다`);
      server.setScenario({});
      expectFail(await post(server, body), 'check_first', { where: `${name} — 같은 요청을 바로 다시` });
      assert.equal((await settledCreates(server)).length, 1, `${name}: 다시 눌러도 띄우지 않는다`);
      assert.equal(server.app.phase(), 'ready', `${name}: 로그인 풀림으로 보지 않는다`);
    }
    assert.equal(server.files.readState().jobs[strayId].k, 'video', '보인 번호는 적어 둔다');
    assert.ok(!server.logText().includes('work-life balance'), '되돌아온 프롬프트는 로그에 남기지 않는다');
    // 견주기: 연결도 못 한 실패 · 크레딧 부족은 예전처럼 확실한 실패다
    const sure = [
      ['연결 전 실패', { code: 1, err: 'Error: dial tcp 198.51.100.7:443: connect: connection refused' }, 'hf_unreachable'],
      ['크레딧 부족', { code: 1, err: 'Error: Not enough credits' }, 'hf_credits'],
    ];
    for (const [name, rule, code] of sure) {
      server.setScenario({ 'generate create': rule });
      server.resetCalls();
      const before = used(server);
      const body = videoBody(uniquePrompt(name));
      expectFail(await post(server, body), code, { where: name });
      assert.deepEqual(used(server), before, `${name}: 자리를 돌려준다`);
      server.setScenario({});
      const again = await post(server, body);
      assert.equal(again.status, 200, `${name}: 같은 요청을 다시 보내면 만든다 — ${again.text}`);
    }
  });

  it('7.2-12 로그인 풀림(auth) → 503 hf_login · 자리를 돌려준다 · 다음 만들기는 띄우지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': { code: 1, err: 'Error: not authenticated' } } });
    t.after(() => server.close());
    server.resetCalls();
    expectFail(await post(server, videoBody(uniquePrompt('auth'))), 'hf_login');
    assert.equal((await settledCreates(server)).length, 1);
    assert.deepEqual(used(server), [0, 0, 0], '자리를 돌려준다');
    server.resetCalls();
    expectFail(await post(server, videoBody(uniquePrompt('auth 뒤'))), 'hf_login');
    assert.equal((await settledCreates(server)).length, 0, '로그인이 풀린 뒤에는 만들기를 띄우지 않는다');
    assert.deepEqual(used(server), [0, 0, 0]);
  });

  it('6.3 줄에 선 만들기 여섯 개 가운데 로그인이 풀리면: 이미 떠 있던 둘 말고는 띄우지 않고 503 hf_login · 자리는 하나도 쓰지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, createConcurrency: 2, scenario: { 'generate create': { code: 1, err: 'Error: not authenticated', delayMs: 1500 } } });
    t.after(() => server.close());
    server.resetCalls();
    const posts = Array.from({ length: 6 }, (_, i) => post(server, videoBody(uniquePrompt(`줄 ${i + 1}`))));
    const stats = () => server.app.internals.cli.stats();
    await waitFor(() => stats().running === 2 && stats().waiting === 4, { timeoutMs: 15_000, message: () => `둘이 돌고 넷이 기다리는 때가 오지 않았어요: ${JSON.stringify(stats())}` });
    const answers = await Promise.all(posts);
    answers.forEach((r, i) => expectFail(r, 'hf_login', { where: `${i + 1}번째` }));
    const spawned = (await settledCreates(server)).length;
    assert.ok(spawned >= 1 && spawned <= 2, `떠 있던 둘 말고는 띄우지 않아야 해요 (뜬 수 ${spawned})`);
    assert.deepEqual(used(server), [0, 0, 0], '자리는 하나도 쓰지 않는다 (뜬 것도 돌려준다)');
    server.resetCalls();
    expectFail(await post(server, videoBody(uniquePrompt('풀린 뒤'))), 'hf_login');
    await assertNoSpawns(server, '풀린 뒤의 만들기');
  });

  it('7.2-12 프로그램이 로그인 파일을 지우고 끝났다(갱신 거절) → 503 hf_login · 자리를 돌려준다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': { code: 1, err: 'Error: token refresh was refused', deleteCredentials: true } } });
    t.after(() => server.close());
    expectFail(await post(server, videoBody(uniquePrompt('지워진 로그인'))), 'hf_login');
    assert.deepEqual(used(server), [0, 0, 0]);
  });

  it('7.2-12 작업공간 없음(no_workspace) → 503 hf_workspace · 자리를 돌려준다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': { code: 4, err: 'Error: No workspace selected.\nHint: Run: hf workspace set <workspace_id>' } } });
    t.after(() => server.close());
    expectFail(await post(server, videoBody(uniquePrompt('workspace'))), 'hf_workspace');
    await server.idle();
    assert.deepEqual(used(server), [0, 0, 0]);
  });

  it('7.2-12 만들기를 잠깐 못 띄웠다(EAGAIN — 자원이 모자람) → 503 busy · 자리를 돌려준다 · 서버는 그대로 준비됨, 다음 만들기는 된다', { timeout: 60000 }, async (t) => {
    const spawnImpl = flakySpawn({ code: 'EAGAIN', when: (command, argv) => argv.includes('create') });
    const server = await startServer({ ...ROOMY, spawnImpl });
    t.after(() => server.close());
    server.resetCalls();
    expectFail(await post(server, videoBody(uniquePrompt('EAGAIN'))), 'busy');
    assert.equal(spawnImpl.failed, 1);
    assert.equal((await settledCreates(server)).length, 0, '프로그램은 뜨지 않았다');
    assert.deepEqual(used(server), [0, 0, 0], '자리를 돌려준다');
    assert.deepEqual(server.lines().filter((line) => line.msg === 'cli spawn failed').map((line) => line.reason), ['EAGAIN']);
    const health = await server.request('GET', '/health');
    assert.equal(health.json.ready, true, health.text);
    assert.deepEqual(health.json.problems, [], '「프로그램이 없다」로 서버를 막지 않는다');
    const ok = await post(server, videoBody(uniquePrompt('EAGAIN 뒤')));
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await settledCreates(server)).length, 1);
    assert.deepEqual(used(server), [1, 5, 0]);
  });

  it('7.2-12 끝나지 않는 프로그램: 기한에 끝내고 504 unknown_state — 자리는 돌려주지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { createKillMs: 1500, killGraceMs: 1500 }, scenario: { 'generate create': { hang: true } } });
    t.after(() => server.close());
    server.resetCalls();
    const r = await post(server, videoBody(uniquePrompt('hang')));
    expectFail(r, 'unknown_state');
    assert.ok(r.ms >= 1300, `기한(1.5초)이 지난 뒤에 답한다 (${r.ms}ms)`);
    // 몹시 바쁠 때는 가짜 프로그램이 제 기록을 적기도 전에 기한(1.5초)이 와서 죽는다 → 띄운 기록 수(0 또는 1)가 아니라
    // 서버가 「기한에 끝냈다」고 남긴 줄을 센다. 띄운 기록은 많아야 하나다 (다시 띄우지 않는다)
    await server.idle(15000);
    const timedOut = server.lines().filter((line) => line.msg === 'cli timed out' && line.command === 'generate create');
    assert.equal(timedOut.length, 1, '기한에 한 번 끝냈다');
    assert.ok(createsOf(server).length <= 1, `다시 띄우지 않는다 (${createsOf(server).length})`);
    assert.deepEqual(used(server), [1, 5, 0], '접수됐을 수 있다 → 자리를 둔다');
    assert.deepEqual(counts(server).jobs, []);
  });

  it('7.2-12 밖에서 죽은 프로그램 → 자리는 돌려주지 않는다 (POSIX: 504 unknown_state)', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': { delayMs: 15000 } } });
    t.after(() => server.close());
    server.resetCalls();
    const pending = post(server, videoBody(uniquePrompt('killed')));
    const [call] = await waitFor(() => { const c = createsOf(server); return c.length ? c : null; }, { timeoutMs: 10000, message: '만들기 프로그램이 뜨지 않았어요' });
    process.kill(call.pid);
    const r = await pending;
    // Windows 는 「밖에서 죽었다」와 「1로 끝났다」를 가릴 수 없다 (신호가 없다) → 502 도 받아들인다. 어느 쪽이든 자리는 그대로여야 한다
    if (process.platform === 'win32') assert.ok([502, 504].includes(r.status), `${r.status} ${r.text}`);
    else expectFail(r, 'unknown_state');
    assert.deepEqual(used(server), [1, 5, 0]);
    assert.deepEqual(counts(server).jobs, []);
  });

  /* ---------- 6.6 · T9: 사진 ---------- */
  it('6.6 사진 검사: 도우미의 문장 · 상태 그대로, 띄우지 않고 폴더도 남기지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const good = uniquePhoto('png');
    const jpegAsPng = `data:image/png;base64,${uniquePhoto('jpeg').bytes.toString('base64')}`;
    const riffNotWebp = `data:image/webp;base64,${Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WAVEfmt ', 'latin1'), randomBytes(8)]).toString('base64')}`;
    const cases = [
      ['31장', makePhotos(31), 400, INPUT.photos30],
      ['GIF', [`data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`], 400, INPUT.photoType],
      ['SVG', ['data:image/svg+xml;base64,PHN2Zy8+'], 400, INPUT.photoType],
      ['주소', ['https://example.com/a.png'], 400, INPUT.photoType],
      ['base64 가 아닌 글자', ['data:image/png;base64,not base64!!'], 400, INPUT.photoType],
      ['뒤에 덧붙인 글자', [`${good.url}\n--draft=true`], 400, INPUT.photoType],
      ['숫자', [42], 400, INPUT.photoType],
      ['null', [null], 400, INPUT.photoType],
      ['빈 사진', ['data:image/png;base64,===='], 413, INPUT.photoSize],
      ['PNG 라고 했지만 JPEG', [jpegAsPng], 400, INPUT.photoBroken],
      ['WEBP 라고 했지만 다른 RIFF', [riffNotWebp], 400, INPUT.photoBroken],
      ['앞머리가 없는 PNG', [`data:image/png;base64,${randomBytes(64).toString('base64')}`], 400, INPUT.photoBroken],
      ['둘째 사진이 틀림 (첫째는 이미 파일로 옮긴 뒤)', [good.url, 'data:image/gif;base64,AAAA'], 400, INPUT.photoType],
      ['셋째 사진이 깨짐', [good.url, good.url, jpegAsPng], 400, INPUT.photoBroken],
    ];
    for (const [name, images, status, text] of cases) expectInput(await post(server, videoBody(uniquePrompt(name), { images })), status, text, name);
    assert.equal(server.cliCalls().length, 0);
    assert.deepEqual(used(server), [0, 0, 0]);
    assert.deepEqual(foldersHolding(good), [], '검사에서 떨어지면 이미 옮긴 사진도 지운다');
  });

  it('6.6 사진 한 장은 30MB 까지 — 꼭 30MB 는 되고 1바이트 더 크면 413', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const over = uniquePhoto('png', PHOTO_MAX + 1);
    expectInput(await post(server, videoBody(uniquePrompt('10MB+1'), { images: [over.url] })), 413, INPUT.photoSize);
    assert.equal(server.cliCalls().length, 0);
    assert.deepEqual(foldersHolding(over), []);

    const exact = uniquePhoto('jpeg', PHOTO_MAX);
    const r = await post(server, videoBody(uniquePrompt('10MB'), { images: [exact.url] }));
    assert.equal(r.status, 200, r.text);
    const [call] = createsOf(server);
    assert.equal(call.files.length, 1);
    assert.deepEqual({ bytes: call.files[0].bytes, sha256: call.files[0].sha256, ext: call.files[0].ext }, { bytes: PHOTO_MAX, sha256: exact.hash, ext: 'jpg' });
    assert.equal(existsSync(call.files[0].path), false);
  });

  it('T9 올린 사진: 프로그램이 도는 동안 임시 폴더에 있고, 성공해도 실패해도 끝나면 지운다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const outcomes = [
      ['성공', {}, 200],
      ['크레딧 부족', { 'generate create': { code: 1, err: 'Error: insufficient credits' } }, 402],
      ['그 밖의 거절', { 'generate create': { code: 1, err: 'Error: rejected' } }, 502],
      ['번호 없는 성공', { 'generate create': { code: 0, out: 'ok\n' } }, 504],
    ];
    for (const [name, scenario, status] of outcomes) {
      server.setScenario(scenario);
      server.resetCalls();
      const photos = [uniquePhoto('png'), uniquePhoto('jpeg'), uniquePhoto('webp')];
      const r = await post(server, videoBody(uniquePrompt(name), { images: photos.map((p) => p.url) }));
      assert.equal(r.status, status, `${name}: ${r.text}`);
      const [call] = createsOf(server);
      // 가짜 CLI 는 뜨는 순간 사진 파일을 읽어 적어 둔다 → 그때 파일이 있었고 내용이 보낸 것과 같았다
      assert.deepEqual(call.files.map((f) => [f.flag, path.basename(f.path), f.bytes, f.sha256]),
        photos.map((p, i) => ['--image-references', `ref${i + 1}.${p.ext}`, p.bytes.length, p.hash]), `${name}: 프로그램이 받은 사진`);
      const folders = [...new Set(call.files.map((f) => path.dirname(f.path)))];
      assert.equal(folders.length, 1, `${name}: 한 요청의 사진은 한 폴더에`);
      assert.equal(path.dirname(folders[0]), path.resolve(tmpdir()), `${name}: os.tmpdir() 바로 아래`);
      assert.ok(path.basename(folders[0]).startsWith(PHOTO_PREFIX), `${name}: 폴더 이름 ${path.basename(folders[0])}`);
      assert.ok(!folders[0].startsWith(server.dataDir), `${name}: 볼륨(자료 폴더)에는 두지 않는다`);
      // 답이 왔다 = 프로그램은 끝났다 → 폴더째 없어야 한다
      await waitFor(() => !existsSync(folders[0]), { timeoutMs: 3000, message: `${name}: 사진 폴더가 남아 있어요 (${folders[0]})` });
      for (const photo of photos) assert.deepEqual(foldersHolding(photo), [], name);
    }
  });

  it('T9 줄에서 기다리다 끝난 요청(503 busy)의 사진도 지운다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, createConcurrency: 1, timing: { createWaitMs: 500 }, scenario: { 'generate create': { delayMs: 2500 } } });
    t.after(() => server.close());
    server.resetCalls();
    const first = post(server, videoBody(uniquePrompt('먼저')));
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '첫 만들기가 뜨지 않았어요' });
    const waited = uniquePhoto('png');
    const r = await post(server, videoBody(uniquePrompt('기다리다 끝'), { images: [waited.url] }));
    expectFail(r, 'busy');
    await waitFor(() => foldersHolding(waited).length === 0, { timeoutMs: 3000, message: '기다리다 끝난 요청의 사진이 남아 있어요' });
    assert.equal((await first).status, 200);
    assert.equal((await settledCreates(server)).length, 1);
    assert.deepEqual(used(server), [1, 5, 0], '기다리다 끝난 요청은 자리를 쓰지 않는다');
  });

  it('T9 사진을 옮긴 뒤 한도에 걸린 요청(429)의 사진도 지운다', { timeout: 60000 }, async (t) => {
    // 값 확인(크레딧 한도)을 켜면 사진을 옮긴 뒤 · 띄우기 전에 기다리는 틈이 생긴다 → 두 요청이 함께 그 틈에 들어간다
    const server = await startServer({ limits: { ...PARITY_LIMITS, videos: 1, jobCredits: 1000 } });
    t.after(() => server.close());
    server.resetCalls();
    const photos = [uniquePhoto('png'), uniquePhoto('jpeg')];
    const answers = await Promise.all(photos.map((p, i) => post(server, videoBody(uniquePrompt(`남은 한 자리 ${i}`), { images: [p.url] }))));
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 429], answers.map((r) => r.text).join(' / '));
    expectFail(answers.find((r) => r.status === 429), 'limit_video', { vars: { limit: 1 } });
    assert.equal((await settledCreates(server)).length, 1, '한 번만 띄운다');
    for (const p of photos) await waitFor(() => foldersHolding(p).length === 0, { timeoutMs: 3000, message: '사진이 남아 있어요' });
    assert.deepEqual(used(server), [1, 5, 0]);
  });

  it('T9 켤 때 남은 사진 폴더(seedance-server-…)를 지운다', { timeout: 60000 }, async (t) => {
    // 갑자기 꺼진 서버가 남긴 폴더들: 이름에 프로세스 번호가 없는 것, 죽은 프로세스 번호가 붙은 것
    const leftovers = [`${PHOTO_PREFIX}leftover-${randomBytes(4).toString('hex')}`, `${PHOTO_PREFIX}2147483646-${randomBytes(3).toString('hex')}`]
      .map((name) => path.join(tmpdir(), name));
    for (const dir of leftovers) { mkdirSync(dir); writeFileSync(path.join(dir, 'ref1.png'), uniquePhoto('png').bytes); }
    // 이름이 비슷하지만 사진 폴더가 아닌 것은 건드리지 않는다
    const bystander = path.join(tmpdir(), `seedance-keep-${randomBytes(4).toString('hex')}`);
    mkdirSync(bystander);
    t.after(() => { for (const dir of [...leftovers, bystander]) rmSync(dir, { recursive: true, force: true }); });
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    for (const dir of leftovers) assert.equal(existsSync(dir), false, `남은 폴더를 지워야 한다: ${path.basename(dir)}`);
    assert.equal(existsSync(bystander), true, '다른 이름의 폴더는 그대로다');
  });

  it('6.6 · 3.1 다른 앱이 같은 프로세스에서 켜져도, 지금 올리는 중인 사진 폴더는 지우지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': { delayMs: 4000 } } });
    t.after(() => server.close());
    server.resetCalls();
    const photos = [uniquePhoto('png'), uniquePhoto('jpeg')];
    const pending = post(server, videoBody(uniquePrompt('올리는 중'), { images: photos.map((p) => p.url) }));
    const [call] = await waitFor(() => { const c = createsOf(server); return c.length ? c : null; }, { timeoutMs: 10000, message: '만들기 프로그램이 뜨지 않았어요' });
    // 죽은 프로세스 번호가 붙은 폴더 하나를 심어 둔다 — 두 번째 앱이 정말로 「남은 폴더」를 치웠는지 보는 표지
    const sentinel = path.join(tmpdir(), `${PHOTO_PREFIX}2147483645-${randomBytes(3).toString('hex')}`);
    mkdirSync(sentinel);
    t.after(() => rmSync(sentinel, { recursive: true, force: true }));
    // 두 번째 앱은 프로그램 없이 켠다: 켜는 동안 CLI 를 세 번 부르지 않아 바쁠 때도 금방 켜진다
    // (늦게 켜지면 첫 만들기(4초)가 먼저 끝나 사진이 지워진 뒤라 이 시험이 아무것도 보지 못한다). 남은 폴더 치우기는 프로그램 확인보다 먼저다
    const other = await startServer({ ...ROOMY, cli: { command: '' } });   // 켜면서 「남은 폴더」를 지운다
    t.after(() => other.close());
    assert.equal(existsSync(sentinel), false, '두 번째 앱이 켜지며 남은 폴더를 치웠다');
    for (const file of call.files) assert.equal(existsSync(file.path), true, `다른 앱이 켜지며 올리는 중인 사진을 지웠어요: ${path.basename(file.path)}`);
    const r = await pending;
    assert.equal(r.status, 200, r.text);
    await waitFor(() => !existsSync(path.dirname(call.files[0].path)), { timeoutMs: 3000, message: '끝난 뒤에는 지워야 한다' });
  });

  /* ---------- 7.2-13 · T15: 답할 기한 ---------- */
  it('T15 답할 기한: 느린 프로그램 → 기한에 504 unknown_state, 자리는 그대로, 사진은 프로그램이 끝난 뒤에 지우고, 결과는 뒤에서 적어 둔다', { timeout: 60000 }, async (t) => {
    // 프로그램(6초)과 기한(1초) 사이를 넉넉히 둔다 — 바쁠 때 답이 늦어도 「프로그램을 기다렸다」와 헷갈리지 않게
    const server = await startServer({ ...ROOMY, timing: { responseDeadlineMs: 1000 }, scenario: { 'generate create': { delayMs: 6000 } } });
    t.after(() => server.close());
    server.resetCalls();
    const photos = [uniquePhoto('png'), uniquePhoto('webp')];
    const raw = JSON.stringify(videoBody(uniquePrompt('느린 접수'), { images: photos.map((p) => p.url) }));
    const r = await server.request('POST', '/generate', { rawBody: raw, headers: { 'x-maker-client': 'maker-client-slow' } });
    expectFail(r, 'unknown_state');
    assert.ok(r.ms >= 900 && r.ms < 5000, `기한(1초)에 답한다 — 프로그램(6초)을 기다리지 않는다 (${r.ms}ms)`);
    const [call] = await waitFor(() => { const c = createsOf(server); return c.length ? c : null; }, { timeoutMs: 10000, message: '만들기 프로그램이 뜨지 않았어요' });
    // 답은 보냈지만 프로그램은 아직 돈다 → 사진은 그대로 있어야 한다 (올리는 중일 수 있다)
    for (const file of call.files) assert.equal(existsSync(file.path), true, `프로그램이 끝나기 전에 사진을 지웠어요: ${path.basename(file.path)}`);
    assert.deepEqual(used(server), [1, 5, 0], '자리는 그대로');
    assert.equal(auditLines(server).length, 0, '아직 결과를 모른다');
    assert.deepEqual(counts(server).jobs, []);

    // 프로그램이 끝나면: 번호를 적고, 감사 로그를 남기고, 사진을 지운다
    await server.idle(15000);
    const [line] = await waitFor(() => { const lines = auditLines(server); return lines.length ? lines : null; }, { timeoutMs: 3000, message: '뒤에서 끝난 만들기의 감사 로그가 없어요' });
    assert.match(line.job, new RegExp(`^${ID}$`));
    assert.equal(line.client, clientTag('maker-client-slow'));
    assert.deepEqual(server.files.readState().jobs[line.job].k, 'video');
    await waitFor(() => call.files.every((f) => !existsSync(f.path)) && !existsSync(path.dirname(call.files[0].path)),
      { timeoutMs: 3000, message: '프로그램이 끝난 뒤에는 사진을 지워야 한다' });
    assert.deepEqual(used(server), [1, 5, 0]);
    // 같은 요청을 다시 보내면 새로 만들지 않고 그 번호를 돌려준다 (spec 7.5: 전해지지 못한 결과)
    const again = await server.request('POST', '/generate', { rawBody: raw, headers: { 'x-maker-client': 'maker-client-slow' } });
    assert.equal(again.status, 200, again.text);
    assert.deepEqual(again.json, { id: line.job, status: 'queued' });
    assert.equal((await settledCreates(server)).length, 1, '다시 띄우지 않는다');
    assert.deepEqual(used(server), [1, 5, 0]);
  });

  it('T15 답할 기한: 아직 띄우지 못한 요청 → 503 busy, 그 뒤로도 띄우지 않고 자리도 쓰지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, createConcurrency: 1, timing: { responseDeadlineMs: 1000 }, scenario: { 'generate create': { delayMs: 3500 } } });
    t.after(() => server.close());
    server.resetCalls();
    const firstPrompt = uniquePrompt('앞선 요청');
    const first = post(server, videoBody(firstPrompt));
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '첫 만들기가 뜨지 않았어요' });
    const photo = uniquePhoto('png');
    const queued = await post(server, videoBody(uniquePrompt('줄 선 요청'), { images: [photo.url] }));
    expectFail(queued, 'busy');
    assert.ok(queued.ms >= 900 && queued.ms < 3000, `기한(1초)에 답한다 (${queued.ms}ms)`);
    expectFail(await first, 'unknown_state');
    // 앞선 프로그램이 끝나 차례가 와도 띄우지 않는다
    await server.idle(15000);
    await sleep(300);
    const creates = await settledCreates(server);
    assert.deepEqual(creates.map((c) => c.argv[3]), [`--prompt=${firstPrompt}`], '기한에 포기한 요청은 끝내 뜨지 않는다');
    assert.deepEqual(used(server), [1, 5, 0], '포기한 요청은 자리를 쓰지 않는다');
    await waitFor(() => foldersHolding(photo).length === 0, { timeoutMs: 3000, message: '포기한 요청의 사진이 남아 있어요' });
  });

  it('T15 · 7.5 답할 기한에 503 busy 로 포기한 요청은 바로 다시 보내도 된다 — 409 in_progress 로 막지 않는다', { timeout: 60000 }, async (t) => {
    // 「접수되지 않았어요」라고 답했으니 같은 요청을 다시 받아야 한다. 앞선 프로그램(6초)이 끝나기 전에 다시 보낸다.
    // 기한 4초: 줄 선 요청은 앞선 것보다 2초 먼저 포기하고, 다시 보낸 요청은 앞선 것이 끝난 뒤에도 2초 넘게 남는다 (바쁜 컴퓨터의 여유)
    const server = await startServer({ ...ROOMY, createConcurrency: 1, timing: { responseDeadlineMs: 4000 }, scenario: { 'generate create': [{ delayMs: 6000, times: 1 }] } });
    t.after(() => server.close());
    server.resetCalls();
    const blocker = post(server, videoBody(uniquePrompt('앞선 요청')));
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '첫 만들기가 뜨지 않았어요' });
    const raw = JSON.stringify(videoBody(uniquePrompt('포기한 뒤 다시')));
    const send = () => server.request('POST', '/generate', { rawBody: raw });
    expectFail(await send(), 'busy', { where: '기한까지 차례가 오지 않았다' });
    const again = await send();
    assert.equal(again.status, 200, `포기한 요청을 바로 다시 보냄: ${again.text}`);
    expectFail(await blocker, 'unknown_state');
    assert.equal((await settledCreates(server)).length, 2, '앞선 요청 하나 + 다시 보낸 요청 하나');
    assert.deepEqual(used(server), [2, 10, 0]);
  });

  it('7.2-13 답할 기한에 포기한(아직 띄우지 못한) 요청의 사진은 그때 지운다 — 앞선 프로그램이 끝나 줄이 빌 때까지 두지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, createConcurrency: 1, timing: { responseDeadlineMs: 1000 }, scenario: { 'generate create': { delayMs: 5000 } } });
    t.after(() => server.close());
    server.resetCalls();
    const first = post(server, videoBody(uniquePrompt('앞선 요청')));   // 5초 동안 하나뿐인 자리를 쓴다
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '첫 만들기가 뜨지 않았어요' });
    const photo = uniquePhoto('png');
    const queued = await post(server, videoBody(uniquePrompt('줄 선 요청'), { images: [photo.url] }));
    expectFail(queued, 'busy');
    assert.ok(queued.ms < 3000, `기한(1초)에 답한다 (${queued.ms}ms)`);
    // spec 7.2-13: 「process not spawned → cleanup + 503 busy」 — 답할 때 지운다. 앞선 프로그램은 아직 3초 넘게 더 돈다
    await waitFor(() => foldersHolding(photo).length === 0, { timeoutMs: 1500, message: '503 busy 로 답한 뒤에도 그 요청의 사진 폴더가 남아 있어요 (앞선 프로그램이 끝나기를 기다리는 중)' });
    assert.equal(createsOf(server).length, 1, '그사이 새로 띄운 것은 없다');
    expectFail(await first, 'unknown_state');
    await server.idle(15000);
  });

  /* ---------- 7.2-12: 감사 로그 ---------- */
  it('7.2-12 감사 로그: 받아들인 만들기마다 create 한 줄 — 작업 번호 · 누구인지는 있고 프롬프트는 없다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const canary = `CANARY${randomBytes(8).toString('hex')}`;
    const client = `maker-${randomBytes(6).toString('hex')}`;
    const [p1, p2] = makePhotos(2, 'mixed');
    const KEYS = ['client', 'credits', 'draft', 'fromDraft', 'job', 'kind', 'model', 'msg', 'refs', 'resolution', 'rid', 'seconds', 'who'];
    const lineOf = (r) => {
      const lines = auditLines(server).filter((line) => line.job === r.json.id);
      assert.equal(lines.length, 1, `작업 ${r.json.id} 의 create 줄은 하나여야 한다`);
      const { level, ...line } = lines[0];
      assert.equal(typeof level, 'string');
      assert.deepEqual(Object.keys(line).sort(), KEYS, 'spec 7.2-12 의 칸 그대로');
      assert.ok(line.credits === null || line.credits === 0, '크레딧 한도를 켜지 않았으면 값을 묻지 않는다');
      delete line.credits;
      return line;
    };
    const who = whoOf(server.pass);

    const a = await post(server, videoBody(`${canary} 골목길을 걷는 고양이`, { duration: 7, resolution: '1080p', draft: true, images: [p1, p2] }),
      { headers: { 'x-maker-client': client, 'x-railway-request-id': 'rw-req-0001' } });
    assert.equal(a.status, 200, a.text);
    assert.deepEqual(lineOf(a), { msg: 'create', kind: 'video', model: 'seedance_2_5', seconds: 7, resolution: '1080p', draft: true, fromDraft: false, refs: 2,
      job: a.json.id, who, client: clientTag(client), rid: 'rw-req-0001' });

    const b = await post(server, videoBody(`${canary} MAGI`, { model: 'magi_2', resolution: '480p' }));
    assert.deepEqual(lineOf(b), { msg: 'create', kind: 'video', model: 'magi_2', seconds: 5, resolution: '1080p', draft: false, fromDraft: false, refs: 0,
      job: b.json.id, who, client: '', rid: '' });

    const c = await post(server, { draft_job_id: FAKE.video.draftDone, resolution: '720p' }, { headers: { 'x-maker-client': 'short' } });
    assert.deepEqual(lineOf(c), { msg: 'create', kind: 'video', model: 'seedance_2_5', seconds: 8, resolution: '720p', draft: false, fromDraft: true, refs: 2,
      job: c.json.id, who, client: '', rid: '' });   // 모양이 틀린 X-Maker-Client 는 없는 것으로 친다

    // 다른 통행증 = 다른 who
    const otherPass = server.mintPass();
    const d = await post(server, videoBody(`${canary} 다른 사람`), { token: otherPass, ip: server.nextIp() });
    assert.equal(lineOf(d).who, whoOf(otherPass));

    assert.equal(auditLines(server).length, 4);
    // 프롬프트 · 메이커 번호 원래 값 · 통행증은 로그에도 state.json 에도 없다
    const haystack = `${server.logText()}\n${readFileSync(server.paths.state, 'utf8')}`;
    for (const secret of [canary, '골목길', client, server.pass, otherPass, FAKE.draftDone.prompt.slice(0, 12)]) {
      assert.ok(!haystack.includes(secret), `로그나 state.json 에 있으면 안 되는 글: ${secret.slice(0, 16)}…`);
    }
  });
});
