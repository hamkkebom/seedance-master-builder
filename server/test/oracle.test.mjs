// 시험 도구가 제 구실을 하는지 본다: 가짜 CLI(fake-cli.cjs) · 정답지(oracle.mjs) · 요청 묶음(parity-cases.mjs).
// server/src 가 없어도 돈다. 진짜 Higgsfield CLI·진짜 로그인에는 닿지 않는다.
//
// 요청 묶음의 expect 는 「손대지 않은 도우미가 실제로 하는 답」이다. 여기서 도우미에 직접 물어 확인한다 —
// 이 파일이 깨지면 도우미가 생각과 다르게 움직인다는 뜻이고, 그때는 spec 과 서버가 도우미를 따라야 한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import zlib from 'node:zlib';

import { FAKE_CLI_FILE, FAKE_CLI_NODE_OPTIONS, ORACLE_ORIGIN, ORACLE_TOKEN, oracleBlockedReason, readCliLog, startOracle, writeScenario } from './helpers/oracle.mjs';
import { FAKE, HELPER_TEXTS, JPEG_DATA_URL, PARITY_LIMITS, PNG_DATA_URL, UUID_RE, WEBP_DATA_URL, comparableJson, fileToken, generateArgv,
  jpegBytes, makePhotos, parityCases, photo, pngBytes, promptArgs, webpBytes } from './helpers/parity-cases.mjs';

const G = ['--json', '--no-color'];   // 도우미·서버가 모든 호출 끝에 붙이는 두 옵션
// 정답지를 띄울 수 없는 까닭(문장) 또는 false. 빈 문자열을 skip 에 주면 node:test 가 「돌리고도 건너뜀」으로 적는다
const blocked = oracleBlockedReason() || false;

/* ---------- 작은 도구 ---------- */
// 가짜 CLI에 넘기는 환경: 꼭 필요한 것만 (이 컴퓨터의 진짜 변수가 흘러가지 않게). 값이 null 이면 뺀다
function cleanEnv(extra = {}) {
  const env = { PATH: dirname(process.execPath) };
  if (process.platform === 'win32') for (const name of ['SystemRoot', 'windir']) if (process.env[name]) env[name] = process.env[name];
  for (const [name, value] of Object.entries(extra)) { if (value === null || value === undefined) delete env[name]; else env[name] = String(value); }
  return env;
}
// 시험 하나가 쓰는 임시 폴더 + 가짜 CLI를 부르는 도구. 끝나면 폴더째 지운다
function makeBox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'seedance-oracle-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  const cwd = join(dir, 'cwd');
  mkdirSync(cwd);
  const log = join(dir, 'cli.log');
  const scenario = join(dir, 'scenario.json');
  const base = { FAKE_CLI_LOG: log, FAKE_CLI_SCENARIO: scenario, HIGGSFIELD_WORKSPACE_ID: FAKE.workspace.id };
  const envFor = (extra = {}) => cleanEnv({ ...base, ...extra });
  // preload: false = 「node fake-cli.cjs …」(서버 방식), true = 「node account …」 + NODE_OPTIONS(도우미 방식)
  function run(args, { env = {}, stdin = 'ignore', preload = false } = {}) {
    const r = spawnSync(process.execPath, preload ? args : [FAKE_CLI_FILE, ...args], {
      cwd, env: envFor(preload ? { NODE_OPTIONS: FAKE_CLI_NODE_OPTIONS, ...env } : env),
      stdio: [stdin, 'pipe', 'pipe'], encoding: 'utf8', windowsHide: true, timeout: 60000,
    });
    if (r.error) throw r.error;
    return { code: r.status, out: r.stdout, err: r.stderr, pid: r.pid };
  }
  function json(args, options) {
    const r = run(args, options);
    assert.equal(r.code, 0, `${args.join(' ')} → ${r.code} ${r.err}`);
    return JSON.parse(r.out);
  }
  return { dir, cwd, log, scenario, envFor, run, json, calls: () => readCliLog(log), setScenario: (rules) => writeScenario(scenario, rules) };
}
async function waitFor(check, message, timeoutMs = 10000) {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) assert.fail(message);
    await sleep(25);
  }
}
// promise 가 timeoutMs 안에 끝나면 그 값, 아니면 fallback. 기다리던 타이머는 지운다 (남으면 시험 프로세스가 그만큼 늦게 끝난다)
async function within(promise, timeoutMs, fallback) {
  const timer = new AbortController();
  try { return await Promise.race([promise, sleep(timeoutMs, fallback, { signal: timer.signal })]); }
  finally { timer.abort(); }
}
function portOpen(port) {
  return new Promise((done) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('error', () => done(false));
  });
}

/* ================= 요청 묶음 (I/O 없음) ================= */
test('요청 묶음: 모양이 맞고 이름이 겹치지 않는다', () => {
  const names = parityCases.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, '이름이 겹친다');
  for (const c of parityCases) {
    assert.match(c.name, /^[a-z-]+\/[A-Za-z0-9:._-]+$/, c.name);
    assert.ok(['GET', 'POST'].includes(c.method), c.name);
    assert.ok(c.path.startsWith('/'), c.name);
    if (c.method === 'GET') assert.ok(!('body' in c), `${c.name}: GET 에 본문이 있다`);
    assert.equal(typeof c.compare.status, 'boolean', c.name);
    assert.equal(c.compare.generateArgv, true, c.name);
    assert.ok(Number.isInteger(c.expect.status), c.name);
    assert.ok(Array.isArray(c.expect.calls), c.name);
    if (c.expect.argv) assert.deepEqual(c.expect.argv.map((argv) => argv.slice(0, 2)), c.expect.calls.map((name) => ['generate', name]), c.name);
    if (c.expect.calls.length) assert.ok(c.expect.argv, `${c.name}: CLI 를 부르는 경우는 인자도 적는다`);
    if (c.compare.errorText) assert.equal(typeof c.expect.error, 'string', c.name);
    if (!c.compare.status) assert.ok(c.server && Number.isInteger(c.server.status) && c.server.status !== c.expect.status && c.note, `${c.name}: 일부러 다른 경우는 서버의 답과 까닭을 적는다`);
    const success = c.expect.status === 200 && c.expect.calls.some((name) => name === 'create' || name === 'cost');
    if (success) {
      assert.equal(typeof c.expect.prompt, 'string', c.name);
      assert.ok(c.compare.json, `${c.name}: 성공한 답은 본문도 견준다`);
      // 사용자 글은 --prompt= 한 곳에만 있다
      const made = c.expect.argv.find((argv) => argv[1] === 'create' || argv[1] === 'cost');
      assert.deepEqual(promptArgs(made), [`--prompt=${c.expect.prompt}`], c.name);
    }
  }
});

test('요청 묶음: 서버의 읽기 캐시와 부딪치지 않고, 순서와 한도가 맞다', () => {
  // 같은 generate cost 인자 · 같은 generate get 번호 · 같은 generate list 는 묶음 전체에서 한 번씩만
  const seen = new Map();
  for (const c of parityCases) {
    for (const argv of c.expect.argv || []) {
      if (argv[1] === 'create') continue;
      const key = JSON.stringify(argv);
      assert.ok(!seen.has(key), `${c.name} 와 ${seen.get(key)} 가 같은 읽기 호출을 한다: ${key.slice(0, 120)}`);
      seen.set(key, c.name);
    }
  }
  // 콘티 목록: 「만든 콘티가 없을 때」가 모든 콘티 만들기보다 앞, 「등록된 콘티」가 맨 뒤
  const index = (name) => parityCases.findIndex((c) => c.name === name);
  const firstBoard = parityCases.findIndex((c) => c.method === 'POST' && c.path === '/storyboard');
  assert.ok(index('board-list/empty-registry') >= 0 && index('board-list/empty-registry') < firstBoard);
  assert.equal(index('board-list/registered-rows'), parityCases.length - 1);
  // 한도에 걸리지 않는다 (도우미는 거절된 만들기도 센다 → 넉넉하게 어림)
  const videos = parityCases.filter((c) => c.method === 'POST' && c.path === '/generate').length;
  const boards = parityCases.filter((c) => c.method === 'POST' && c.path === '/storyboard').length;
  assert.ok(videos <= PARITY_LIMITS.videos && videos * 30 <= PARITY_LIMITS.seconds && boards <= PARITY_LIMITS.boards);
  // 도우미는 등록한 콘티를 40개까지만 기억한다
  assert.ok(boards <= 40);
});

test('요청 묶음: spec 9.3 이 적은 것을 모두 담고 있다', () => {
  const names = new Set(parityCases.map((c) => c.name));
  const need = {
    '/cost 두 모델': ['cost/seedance', 'cost/magi-forces-1080p'],
    '/cost 초안 · 초안 확정': ['cost/draft', 'cost/draft-job-id'],
    '/cost 사진 0 · 3 · 40장': ['cost/images-0', 'cost/images-3', 'cost/images-40-capped-at-30'],
    '/cost 틀린 길이 · 비율': ['cost/duration-3', 'cost/duration-31', 'cost/bad-ratio'],
    '/generate 기본 · MAGI · MAGI+초안 · 초안': ['generate/plain', 'generate/magi', 'generate/magi-draft-flag-ignored', 'generate/draft'],
    '/generate 초안 확정 (됨 · 아직 · 초안 아님 · 틀린 번호)': ['generate/draft-confirm', 'generate/draft-confirm-not-completed', 'generate/draft-confirm-not-a-draft', 'generate/draft-confirm-bad-uuid'],
    '/generate 첫·끝 장면 · 참조 3장 · frames 인데 3장': ['generate/frames-2', 'generate/refs-3', 'generate/frames-flag-with-3-photos'],
    '/generate 프롬프트 (T7)': ['generate/prompt-multiline', 'generate/prompt-quotes-and-shell', 'generate/prompt-embedded-flags', 'generate/prompt-starts-with-dash', 'generate/prompt-nul'],
    '/generate 빈 프롬프트 · 25001자': ['generate/prompt-empty', 'generate/prompt-25001-chars'],
    '/generate 길이 3 · 31 · 틀린 비율 · 해상도': ['generate/duration-3', 'generate/duration-31', 'generate/bad-ratio', 'generate/bad-resolution'],
    '/generate 틀린 사진 종류 · 31장': ['generate/photo-gif', 'generate/photos-31'],
    '/storyboard': ['board/plain', 'board/refs-2', 'board/refs-17', 'board/bad-ratio', 'board/prompt-empty'],
    '/storyboard/cost 비율들 · 사진 0 · 2 · 20장': ['board-cost/16:9', 'board-cost/9:16-images-0', 'board-cost/1:1-images-2', 'board-cost/3:2-images-20-capped-at-16'],
    '목록 두 가지': ['list/default-rows', 'board-list/empty-registry', 'board-list/registered-rows'],
  };
  for (const [what, list] of Object.entries(need)) for (const name of list) assert.ok(names.has(name), `${what}: ${name} 이 없다`);
  // T7 의 글자들이 성공하는 프롬프트 안에 실제로 들어 있다
  const prompts = parityCases.filter((c) => c.path === '/generate' && c.expect.status === 200).map((c) => c.expect.prompt).join('\u0001');
  for (const piece of ['\n\n', '\r\n', '"', '\'', '$(', '--resolution=1080p', '\\', '%PATH%', '图1']) assert.ok(prompts.includes(piece), `프롬프트 묶음에 ${JSON.stringify(piece)} 가 없다`);
  // 사진 인자는 가짜 CLI가 적는 모양(<file:…>)으로 적혀 있다
  const two = makePhotos(2, 'mixed');
  const frames = parityCases.find((c) => c.name === 'generate/frames-2');
  assert.deepEqual(frames.expect.argv[0].slice(-3), ['--mode=omni_reference', `--start-image=${fileToken(two[0])}`, `--end-image=${fileToken(two[1])}`]);
  assert.deepEqual(frames.body.images, two);
});

test('시험용 사진: 코드로 만든 PNG · JPEG · WEBP 가 도우미의 사진 검사를 통과하는 모양이다', () => {
  for (const seed of [0, 1, 9]) {
    const png = pngBytes(seed), jpg = jpegBytes(seed), webp = webpBytes(seed);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(jpg.subarray(0, 3).toString('hex'), 'ffd8ff');
    assert.equal(jpg.subarray(-2).toString('hex'), 'ffd9');
    assert.equal(webp.subarray(0, 4).toString('latin1'), 'RIFF');
    assert.equal(webp.subarray(8, 12).toString('latin1'), 'WEBP');
    assert.equal(webp.readUInt32LE(4), webp.length - 8);
    // PNG: 조각 셋, CRC 가 맞고, 풀면 점 하나(필터 0 + RGBA)
    const chunks = {};
    for (let at = 8; at < png.length;) {
      const size = png.readUInt32BE(at);
      const type = png.subarray(at + 4, at + 8).toString('latin1');
      if (typeof zlib.crc32 === 'function') assert.equal(png.readUInt32BE(at + 8 + size), zlib.crc32(png.subarray(at + 4, at + 8 + size)), `${type} CRC`);
      chunks[type] = png.subarray(at + 8, at + 8 + size);
      at += 12 + size;
    }
    assert.deepEqual(Object.keys(chunks), ['IHDR', 'IDAT', 'IEND']);
    const pixel = zlib.inflateSync(chunks.IDAT);   // zlib 이 adler32 까지 확인한다
    assert.equal(pixel.length, 5);
    assert.equal(pixel[0], 0);
    assert.equal(pixel[4], 255);
  }
  // 사진마다 다르다 — 순서가 바뀌면(첫 장면 ↔ 끝 장면) sha256 으로 드러난다
  const nine = makePhotos(9, 'mixed');
  assert.equal(new Set(nine).size, 9);
  assert.equal(new Set(nine.map(fileToken)).size, 9);
  assert.deepEqual(nine.map((url) => /^data:image\/(\w+);/.exec(url)[1]), ['png', 'jpeg', 'webp', 'png', 'jpeg', 'webp', 'png', 'jpeg', 'webp']);
  assert.deepEqual(makePhotos(0), []);
  assert.ok(makePhotos(3, 'webp').every((url) => url.startsWith('data:image/webp;base64,')));
  assert.equal(makePhotos(2).join(), makePhotos(2, 'png').join());
  assert.equal(photo('jpeg', 3), photo('jpeg', 3));   // 같은 씨앗은 늘 같은 바이트 (두 쪽을 따로 돌려도 같은 인자)
  assert.throws(() => photo('gif'));
  for (const url of [PNG_DATA_URL, JPEG_DATA_URL, WEBP_DATA_URL, ...nine]) assert.match(url, /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/);   // 도우미의 정규식
  assert.match(fileToken(PNG_DATA_URL), /^<file:png:\d+:[0-9a-f]{64}>$/);
  assert.ok(fileToken(PNG_DATA_URL).startsWith(`<file:png:${pngBytes(0).length}:`));
  assert.match(fileToken(JPEG_DATA_URL), /^<file:jpg:\d+:[0-9a-f]{64}>$/);   // 도우미는 jpeg 을 .jpg 파일로 둔다
  assert.match(fileToken(WEBP_DATA_URL), /^<file:webp:\d+:[0-9a-f]{64}>$/);
  assert.throws(() => fileToken('data:image/gif;base64,AAAA'));
});

test('견주기 도구: generateArgv · promptArgs · comparableJson', () => {
  const calls = [
    { argv: ['account', 'status', ...G] },
    { argv: ['workspace', 'list', ...G] },
    { argv: ['generate', 'cost', 'seedance_2_5', '--prompt=cost', ...G] },
    { argv: ['generate', 'create', 'seedance_2_5', '--prompt=--json', ...G] },
    { argv: ['generate', 'get', 'x', ...G] },
    { argv: ['generate', 'list', '--video', '--size', '40', '--no-color', '--json'] },
    { argv: ['generate', 'delete', 'x', ...G] },
    { argv: ['--version'] },
    ['generate', 'cost', 'gpt_image_2_6'],   // 인자 배열 그대로도 받는다
  ];
  assert.deepEqual(generateArgv(calls), [
    ['generate', 'cost', 'seedance_2_5', '--prompt=cost'],
    ['generate', 'create', 'seedance_2_5', '--prompt=--json'],   // 프롬프트 값이 --json 이어도 떼지 않는다
    ['generate', 'get', 'x'],
    ['generate', 'list', '--video', '--size', '40'],
    ['generate', 'cost', 'gpt_image_2_6'],
  ]);
  assert.equal(calls[2].argv.length, 6, '기록 원본을 고치면 안 된다');
  assert.deepEqual(generateArgv([]), []);
  assert.deepEqual(generateArgv(undefined), []);
  assert.deepEqual(promptArgs(['generate', 'create', 'm', '--prompt=a --prompt=b', '--duration=5']), ['--prompt=a --prompt=b']);
  assert.deepEqual(promptArgs(['generate', 'create', 'm', '--prompt=a', '--prompt=b']), ['--prompt=a', '--prompt=b']);
  assert.deepEqual(comparableJson({ credits: 35 }, 'full'), { credits: 35 });
  assert.equal(comparableJson({ credits: 35 }, undefined), undefined);
  assert.deepEqual(comparableJson({ id: FAKE.video.plain, status: 'queued' }, ['id-shape']), { id: '<uuid>', status: 'queued', keys: ['id', 'status'] });
  assert.deepEqual(comparableJson({ error: 'x', code: 'y' }, ['id-shape']), { id: undefined, status: undefined, keys: ['code', 'error'] });
  assert.deepEqual(comparableJson({ items: [{ id: 'a', mine: true }, { id: 'b' }], usedToday: 3 }, ['items']), { items: [{ id: 'a' }, { id: 'b' }] });
  assert.deepEqual(comparableJson(null, ['items']), { items: [] });
  assert.throws(() => comparableJson({}, ['nope']));
});

test('기록 읽기: 없는 파일은 빈 목록, 붙이는 중인 마지막 줄은 건너뛰고, 가운데가 깨졌으면 알린다', (t) => {
  const box = makeBox(t);
  assert.deepEqual(readCliLog(join(box.dir, 'no-such.log')), []);
  writeFileSync(box.log, '{"argv":["a"]}\n\n{"argv":["b"]}\n{"argv":["c"');
  assert.deepEqual(readCliLog(box.log).map((record) => record.argv[0]), ['a', 'b']);
  writeFileSync(box.log, '{"argv":["a"]}\n{"argv":\n{"argv":["b"]}\n');
  assert.throws(() => readCliLog(box.log), /2번째 줄/);
});

/* ================= 가짜 CLI — 스크립트로 (서버가 부르는 방식) ================= */
test('가짜 CLI(스크립트): 평소 답은 진짜 CLI 1.1.20 의 모양이다', (t) => {
  const box = makeBox(t);
  const version = box.run(['--version']);
  assert.equal(version.code, 0);
  assert.match(version.out, /^higgsfield 1\.1\.20 \([0-9a-f]+\) built \S+\n$/);
  assert.ok(version.out.includes(FAKE.version));

  assert.deepEqual(box.json(['account', 'status', ...G]), { credits: FAKE.credits, email: FAKE.email, subscription_plan_type: FAKE.plan });
  assert.deepEqual(box.json(['workspace', 'list', ...G]),
    [{ id: FAKE.workspace.id, name: FAKE.workspace.name, plan_type: 'team', credits: FAKE.workspace.credits, is_selected: true, user_role: 'owner' }]);

  const videos = box.json(['generate', 'list', '--video', '--size', '40', ...G]);
  assert.deepEqual(new Set(videos.map((row) => row.id)), new Set(Object.values(FAKE.video)));
  assert.equal(videos.length, Object.keys(FAKE.video).length);
  for (const row of videos) {
    assert.deepEqual(Object.keys(row).sort(), ['created_at', 'display_name', 'id', 'job_type', 'min_result_url', 'params', 'result_url', 'status', 'thumbnail_url']);
    assert.match(row.id, UUID_RE);
    for (const key of ['aspect_ratio', 'duration', 'enhance_prompt', 'generate_audio', 'prompt', 'resolution']) assert.ok(key in row.params, `${row.id}: params.${key}`);
  }
  assert.equal(box.json(['generate', 'list', '--video', '--size', '3', ...G]).length, 3);
  assert.equal(box.json(['generate', 'list', '--video', '--size=4', ...G]).length, 4);
  assert.deepEqual(box.json(['generate', 'list', '--image', '--size', '60', ...G]).map((row) => row.id),
    [FAKE.board.pending, FAKE.board.done, FAKE.board.otherType, FAKE.board.http, FAKE.board.unregistered]);

  const draft = box.json(['generate', 'get', FAKE.video.draftDone, ...G]);
  assert.equal(draft.id, FAKE.video.draftDone);
  assert.equal(draft.status, 'completed');
  assert.deepEqual([draft.params.prompt, draft.params.duration, draft.params.aspect_ratio, draft.params.generate_audio, draft.params.draft],
    [FAKE.draftDone.prompt, FAKE.draftDone.duration, FAKE.draftDone.aspect_ratio, FAKE.draftDone.generate_audio, true]);
  const legacy = box.json(['generate', 'get', FAKE.video.draftLegacy, ...G]);
  assert.deepEqual([legacy.params.prompt, legacy.params.duration, legacy.params.draft, legacy.params.generate_audio], [FAKE.draftLegacy.prompt, FAKE.draftLegacy.duration, 'true', 'False']);
  assert.equal(box.json(['generate', 'get', FAKE.board.done, ...G]).job_type, 'gpt_image_2_6');
  const missing = box.run(['generate', 'get', FAKE.missing, ...G]);
  assert.deepEqual([missing.code, missing.out, missing.err], [3, '', 'Error: 작업을 찾을 수 없어요\n']);

  assert.deepEqual(box.json(['generate', 'cost', 'seedance_2_5', '--prompt=cost', '--duration=5', ...G]), { credits: FAKE.cost.video });
  assert.deepEqual(box.json(['generate', 'cost', 'gpt_image_2_6', '--prompt=cost', ...G]), { credits: FAKE.cost.board });
  const first = box.json(['generate', 'create', 'seedance_2_5', '--prompt=x', ...G]);
  const second = box.json(['generate', 'create', 'seedance_2_5', '--prompt=x', ...G]);
  assert.equal(first.length, 1);
  assert.match(first[0], UUID_RE);
  assert.notEqual(first[0], second[0]);

  const unknown = box.run(['frobnicate', ...G]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /unknown command/);
  // 서버가 절대 부르면 안 되는 명령 — 부르면 기록만 남고 아무 일도 일어나지 않는다
  assert.equal(box.run(['auth', 'logout', ...G]).code, 0);
  assert.equal(box.run(['auth', 'login', ...G]).code, 0);
  assert.equal(box.run(['workspace', 'set', FAKE.workspace.id, ...G]).code, 0);
  assert.deepEqual(box.calls().slice(-3).map((call) => call.argv.slice(0, 2).join(' ')), ['auth logout', 'auth login', 'workspace set']);
  assert.equal(box.calls().length, 19, '부른 만큼 기록이 남는다');
});

test('가짜 CLI(스크립트): 작업공간이 없거나 틀리면 진짜처럼 4번으로 끝난다', (t) => {
  const box = makeBox(t);
  const none = { HIGGSFIELD_WORKSPACE_ID: null };
  for (const args of [['account', 'status'], ['generate', 'list', '--video'], ['generate', 'cost', 'seedance_2_5'], ['generate', 'get', FAKE.video.plain], ['generate', 'create', 'seedance_2_5', '--prompt=x']]) {
    const r = box.run([...args, ...G], { env: none });
    assert.deepEqual([r.code, r.out, r.err], [4, '', 'Error: No workspace selected.\nHint: Run: hf workspace set <workspace_id>\n'], args.join(' '));
  }
  // workspace list 와 --version 은 작업공간 없이도 된다
  assert.equal(box.json(['workspace', 'list', ...G], { env: none })[0].is_selected, false);
  assert.equal(box.run(['--version'], { env: none }).code, 0);
  // 설정 파일(변수로 받은 자리)이 있으면 골라 둔 것으로 친다
  const config = join(box.dir, 'config.json');
  writeFileSync(config, '{}');
  assert.equal(box.run(['account', 'status', ...G], { env: { ...none, HIGGSFIELD_CONFIG_PATH: config } }).code, 0);
  assert.equal(box.run(['account', 'status', ...G], { env: { ...none, HIGGSFIELD_CONFIG_PATH: join(box.dir, 'no-such.json') } }).code, 4);
  // 검사 끄기 (정답지가 쓴다 — 도우미는 작업공간 변수를 넘기지 않는다)
  assert.equal(box.run(['account', 'status', ...G], { env: { ...none, FAKE_CLI_NO_WORKSPACE_CHECK: '1' } }).code, 0);

  // 없는 작업공간 id — 예: id 대신 이름을 넘긴 경우
  const wrong = box.run(['account', 'status', ...G], { env: { HIGGSFIELD_WORKSPACE_ID: FAKE.workspace.name } });
  assert.deepEqual([wrong.code, wrong.out, wrong.err], [4, '', 'Error: Selected workspace was not found or is not available to your account.\n']);
  assert.equal(box.run(['generate', 'create', 'seedance_2_5', '--prompt=x', ...G], { env: { HIGGSFIELD_WORKSPACE_ID: 'd0000009-0000-4000-8000-000000000009' } }).code, 4);
  assert.equal(box.json(['workspace', 'list', ...G], { env: { HIGGSFIELD_WORKSPACE_ID: 'd0000009-0000-4000-8000-000000000009' } })[0].is_selected, false);
  assert.equal(box.run(['account', 'status', ...G], { env: { HIGGSFIELD_WORKSPACE_ID: 'nope', FAKE_CLI_NO_WORKSPACE_CHECK: '1' } }).code, 0);
  // 시나리오가 workspace list 의 답에 적어 둔 작업공간은 「있는」 것으로 친다
  const other = 'd0000002-0000-4000-8000-000000000002';
  box.setScenario({ 'workspace list': { out: [{ id: other, name: 'Second', plan_type: 'team', credits: 10, is_selected: false, user_role: 'member' }] } });
  assert.equal(box.run(['account', 'status', ...G], { env: { HIGGSFIELD_WORKSPACE_ID: other } }).code, 0);
  assert.equal(box.run(['account', 'status', ...G], { env: { HIGGSFIELD_WORKSPACE_ID: 'd0000009-0000-4000-8000-000000000009' } }).code, 4);
  assert.equal(box.run(['account', 'status', ...G]).code, 0);   // 기본 작업공간은 그대로 된다
});

test('가짜 CLI(스크립트): 받은 자리에 로그인 파일이 없으면 진짜처럼 2번으로 끝난다', (t) => {
  const box = makeBox(t);
  const file = join(box.dir, 'hf', 'credentials.json');
  const env = { HIGGSFIELD_CREDENTIALS_PATH: file };
  for (const args of [['workspace', 'list'], ['account', 'status'], ['generate', 'list', '--video'], ['generate', 'cost', 'seedance_2_5'], ['generate', 'create', 'seedance_2_5', '--prompt=x']]) {
    const r = box.run([...args, ...G], { env });
    assert.deepEqual([r.code, r.out, r.err], [2, '', 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login\n'], args.join(' '));
  }
  assert.equal(box.run(['--version'], { env }).code, 0);
  assert.equal(box.run(['account', 'status', ...G], { env: { ...env, HIGGSFIELD_WORKSPACE_ID: null } }).code, 2);   // 작업공간보다 로그인이 먼저
  // 파일이 있으면 된다 (내용은 읽지 않는다)
  mkdirSync(dirname(file));
  writeFileSync(file, '{}');
  assert.equal(box.run(['account', 'status', ...G], { env }).code, 0);
  assert.equal(box.run(['workspace', 'list', ...G], { env }).code, 0);
  // 변수를 받지 않았으면 검사하지 않는다 (기본 자리를 짐작하지 않는다) · 끄는 변수
  assert.equal(box.run(['account', 'status', ...G]).code, 0);
  const elsewhere = { HIGGSFIELD_CREDENTIALS_PATH: join(box.dir, 'none.json') };
  assert.equal(box.run(['account', 'status', ...G], { env: { ...elsewhere, FAKE_CLI_NO_LOGIN_CHECK: '1' } }).code, 0);
  // 시나리오가 답을 정하면 그 답이 나간다
  box.setScenario({ 'account status': { out: { credits: 1, email: 'someone@example.com', subscription_plan_type: 'free' } } });
  assert.equal(box.json(['account', 'status', ...G], { env: elsewhere }).email, 'someone@example.com');
});

test('가짜 CLI(스크립트): 부를 때마다 기록 한 줄 — 인자는 그대로, 환경 변수는 이름만', (t) => {
  const box = makeBox(t);
  const canary = 'canary-value-7f3a91c2';
  const prompt = '첫 줄 "따옴표" \'작은\' $(whoami)\n\n셋째 줄 --resolution=1080p %PATH% ^ & | < > 끝\\';
  const paths = { HIGGSFIELD_CREDENTIALS_PATH: join(box.dir, 'hf', 'credentials.json'), HIGGSFIELD_CONFIG_PATH: join(box.dir, 'hf', 'config.json'), HOME: join(box.dir, 'home') };
  mkdirSync(join(box.dir, 'hf'));
  writeFileSync(paths.HIGGSFIELD_CREDENTIALS_PATH, '{}');   // 로그인 파일이 있어야 평소 답을 한다
  const before = Date.now();
  const r = box.run(['generate', 'create', 'seedance_2_5', `--prompt=${prompt}`, '--duration=5', ...G], { env: { ...paths, SECRET_CANARY: canary } });
  const after = Date.now();
  assert.equal(r.code, 0, r.err);

  const raw = readFileSync(box.log, 'utf8');
  assert.ok(raw.endsWith('\n'));
  assert.equal(raw.trim().split('\n').length, 1, '한 번에 한 줄');
  assert.ok(!raw.includes(canary), '환경 변수의 값이 기록에 들어갔다');
  const [record] = box.calls();
  assert.deepEqual(Object.keys(record).sort(), ['argv', 'at', 'env', 'envKeys', 'files', 'hasStdin', 'pid', 'rule', 'stdin']);
  assert.deepEqual(record.argv, ['generate', 'create', 'seedance_2_5', `--prompt=${prompt}`, '--duration=5', ...G]);
  assert.deepEqual(record.envKeys, [...record.envKeys].sort());
  assert.ok(record.envKeys.every((name) => typeof name === 'string'));
  for (const name of ['FAKE_CLI_LOG', 'FAKE_CLI_SCENARIO', 'HIGGSFIELD_CREDENTIALS_PATH', 'HIGGSFIELD_WORKSPACE_ID', 'HOME', 'SECRET_CANARY']) assert.ok(record.envKeys.includes(name), name);
  assert.deepEqual(record.env, { ...paths, HIGGSFIELD_WORKSPACE_ID: FAKE.workspace.id });
  assert.equal(record.stdin, 'ignored');
  assert.equal(record.hasStdin, false);
  assert.ok(record.at >= before && record.at <= after);
  assert.equal(record.pid, r.pid);
  assert.deepEqual(record.files, []);
  assert.equal(record.rule, null);

  // stdin 이 파이프로 열려 있으면 그렇게 적는다 (서버는 stdin 을 닫고 불러야 한다 — spec 2)
  box.run(['--version'], { stdin: 'pipe' });
  const second = box.calls()[1];
  assert.equal(second.stdin, 'pipe');
  assert.equal(second.hasStdin, true);
  assert.deepEqual(second.argv, ['--version']);
  assert.deepEqual(second.env, { HIGGSFIELD_CREDENTIALS_PATH: null, HIGGSFIELD_CONFIG_PATH: null, HIGGSFIELD_WORKSPACE_ID: FAKE.workspace.id, HOME: null });
});

test('가짜 CLI(스크립트): 사진 파일 인자는 <file:확장자:바이트:sha256> 으로 적는다', (t) => {
  const box = makeBox(t);
  const [png, jpeg] = makePhotos(2, 'mixed');
  const bytes = (url) => Buffer.from(url.split(',')[1], 'base64');
  const pngFile = join(box.dir, 'ref1.png');
  const jpgFile = join(box.dir, '사진 폴더 (2)', 'ref2.JPG');
  mkdirSync(dirname(jpgFile));
  writeFileSync(pngFile, bytes(png));
  writeFileSync(jpgFile, bytes(jpeg));
  const gone = join(box.dir, 'gone.png');
  box.run(['generate', 'create', 'seedance_2_5', `--prompt=${pngFile}`, `--image-references=${pngFile}`, `--start-image=${jpgFile}`,
    `--end-image=${FAKE.media[0]}`, `--image-references=${gone}`, `--image-references=${box.dir}`, `--other=${pngFile}`, ...G]);
  const [record] = box.calls();
  assert.deepEqual(record.argv, ['generate', 'create', 'seedance_2_5',
    `--prompt=${pngFile}`,                            // 프롬프트 안의 경로는 건드리지 않는다
    `--image-references=${fileToken(png)}`,
    `--start-image=${fileToken(jpeg)}`,               // 확장자는 소문자로
    `--end-image=${FAKE.media[0]}`,                   // 미디어 번호는 그대로
    `--image-references=${gone}`,                     // 없는 파일은 그대로
    `--image-references=${box.dir}`,                  // 폴더도 그대로
    `--other=${pngFile}`, ...G]);                     // 사진 옵션이 아니면 그대로
  assert.deepEqual(record.files, [
    { flag: '--image-references', path: pngFile, ext: 'png', bytes: bytes(png).length, sha256: /:([0-9a-f]{64})>$/.exec(fileToken(png))[1] },
    { flag: '--start-image', path: jpgFile, ext: 'jpg', bytes: bytes(jpeg).length, sha256: /:([0-9a-f]{64})>$/.exec(fileToken(jpeg))[1] },
  ]);
});

test('가짜 CLI(스크립트): 기록할 곳이 없으면 답하지 않고 97로 끝난다', (t) => {
  const box = makeBox(t);
  const unset = box.run(['account', 'status', ...G], { env: { FAKE_CLI_LOG: null } });
  assert.equal(unset.code, 97);
  assert.equal(unset.out, '');
  assert.match(unset.err, /FAKE_CLI_LOG/);
  const unwritable = box.run(['account', 'status', ...G], { env: { FAKE_CLI_LOG: join(box.dir, 'no-such-folder', 'cli.log') } });
  assert.equal(unwritable.code, 97);
  assert.equal(unwritable.out, '');
  // 손으로 돌려 볼 때만: 기록 없이
  const off = box.run(['account', 'status', ...G], { env: { FAKE_CLI_LOG: 'off' } });
  assert.equal(off.code, 0);
  assert.equal(JSON.parse(off.out).email, FAKE.email);
  assert.ok(!existsSync(box.log));
});

// 인자 없는 「node --test」는 test/ 아래의 .cjs·.mjs 를 모두 시험 파일로 실행한다 — helpers 폴더의 파일도.
// npm test 는 이제 test/*.test.mjs 만 돌리지만, 누가 인자 없이 쳤을 때 가짜 CLI가 97로 끝나면 다른 시험이 다 통과해도 실패한다
test('가짜 CLI(스크립트): 인자도 기록할 곳도 없이 실행되면 아무것도 하지 않는다 — node --test 가 helpers 를 돌려도 통과', (t) => {
  const box = makeBox(t);
  const idle = box.run([], { env: { FAKE_CLI_LOG: null } });
  assert.deepEqual([idle.code, idle.out, idle.err], [0, '', '']);
  assert.ok(!existsSync(box.log));
  // 기록할 곳을 받았으면 인자가 없어도 「불린 것」이다 — 숨기지 않고 적는다
  const called = box.run([]);
  assert.equal(called.code, 1);
  assert.match(called.err, /unknown command/);
  assert.deepEqual(box.calls().map((c) => c.argv), [[]]);

  // 실제로 해 본다: helpers 세 파일만 있는 test/ 폴더에서 인자 없는 「node --test」
  const helpers = join(box.dir, 'project', 'test', 'helpers');
  mkdirSync(helpers, { recursive: true });
  for (const name of ['fake-cli.cjs', 'oracle.mjs', 'parity-cases.mjs']) copyFileSync(join(dirname(FAKE_CLI_FILE), name), join(helpers, name));
  const runner = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], {
    cwd: join(box.dir, 'project'), env: cleanEnv(), encoding: 'utf8', windowsHide: true, timeout: 120000,
  });
  assert.equal(runner.status, 0, `${runner.stdout}\n${runner.stderr}`);
  assert.doesNotMatch(runner.stdout, /^not ok /m);
});

test('가짜 CLI(스크립트): 시나리오 — 답 바꾸기 · 자세한 키 먼저 · N번만 · 환경 조건', (t) => {
  const box = makeBox(t);
  const codes = (list, options) => list.map((args) => box.run([...args, ...G], options).code);
  assert.equal(box.run(['account', 'status', ...G]).code, 0);   // 시나리오 파일이 아직 없으면 평소 답

  // 답 바꾸기: code·out·err 가 하나라도 있으면 그대로, 없으면 평소 답 + 그 동작
  box.setScenario({
    'account status': { code: 2, err: 'Error: not authenticated\n' },
    'generate cost': { out: { credits: 120 } },
    'generate create': { out: 'Created job in plain text\n' },
    'generate list': { delayMs: 300 },
  });
  let r = box.run(['account', 'status', ...G]);
  assert.deepEqual([r.code, r.out, r.err], [2, '', 'Error: not authenticated\n']);
  assert.equal(box.run(['generate', 'cost', 'seedance_2_5', ...G]).out, '{"credits":120}\n');
  assert.equal(box.run(['generate', 'create', 'seedance_2_5', '--prompt=x', ...G]).out, 'Created job in plain text\n');
  const started = Date.now();
  r = box.run(['generate', 'list', '--video', ...G]);
  assert.ok(Date.now() - started >= 250, '느린 답');
  assert.equal(JSON.parse(r.out).length, Object.keys(FAKE.video).length);
  assert.equal(box.run(['workspace', 'list', ...G]).code, 0);   // 규칙이 없는 명령은 평소 답
  assert.deepEqual(box.calls().map((call) => call.rule), [null, 'account status', 'generate cost', 'generate create', 'generate list', null]);

  // 낱말 단위로 앞부분이 맞으면 쓰고, 더 자세한 키가 먼저다
  box.setScenario({ '*': { code: 9 }, generate: { code: 8 }, 'generate get': { code: 7 }, [`generate get ${FAKE.video.plain}`]: { code: 6 } });
  assert.deepEqual(codes([['generate', 'get', FAKE.video.plain], ['generate', 'get', FAKE.missing], ['generate', 'list', '--video'], ['account', 'status']]), [6, 7, 8, 9]);
  assert.equal(box.run(['--version']).code, 9);
  box.setScenario({ 'generate get': { code: 7 } });
  assert.deepEqual(codes([['generate', 'getx', 'y'], ['generate']]), [1, 1]);   // 'generate get' 은 getx 나 generate 만에는 맞지 않는다

  // N번만: 배열 순서대로 쓰고, 다 쓰면 다음 규칙 → 평소 답. 시나리오를 다시 쓰면 횟수도 처음부터
  const fixed = 'e1000009-0000-4000-8000-000000000009';
  const twice = { 'generate create': [{ times: 2, code: 3, err: 'Error: busy\n' }, { times: 1, out: [fixed] }] };
  box.setScenario(twice);
  const outs = [1, 2, 3, 4].map(() => box.run(['generate', 'create', 'seedance_2_5', '--prompt=x', ...G]));
  assert.deepEqual(outs.map((o) => o.code), [3, 3, 0, 0]);
  assert.deepEqual(JSON.parse(outs[2].out), [fixed]);
  assert.notEqual(JSON.parse(outs[3].out)[0], fixed);
  box.setScenario(twice);
  assert.equal(box.run(['generate', 'create', 'seedance_2_5', '--prompt=x', ...G]).code, 3);

  // 환경 조건: 글자가 들어 있을 때 · 없을 때(null) · 있을 때(true)
  box.setScenario({ 'account status': [
    { whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: 'candidate' }, code: 2, err: 'Error: not authenticated\n' },
    { whenEnv: { HIGGSFIELD_WORKSPACE_ID: null }, code: 5 },
    { whenEnv: { MARK: true }, code: 6 },
  ] });
  assert.equal(box.run(['account', 'status', ...G], { env: { HIGGSFIELD_CREDENTIALS_PATH: join(box.dir, 'hf', 'candidate', 'credentials.json') } }).code, 2);
  assert.equal(box.run(['account', 'status', ...G], { env: { HIGGSFIELD_WORKSPACE_ID: null } }).code, 5);
  assert.equal(box.run(['account', 'status', ...G], { env: { MARK: '1' } }).code, 6);
  assert.equal(box.run(['account', 'status', ...G]).code, 0);

  // 빈 시나리오 = 규칙 없음. 읽을 수 없는 시나리오 = 기록은 남기고 97
  writeFileSync(box.scenario, '');
  assert.equal(box.run(['account', 'status', ...G]).code, 0);
  writeFileSync(box.scenario, '{ "account status": ');
  const count = box.calls().length;
  r = box.run(['account', 'status', ...G]);
  assert.equal(r.code, 97);
  assert.equal(r.out, '');
  assert.match(r.err, /FAKE_CLI_SCENARIO/);
  assert.equal(box.calls().length, count + 1);
});

test('가짜 CLI(스크립트): 로그인 파일 흉내 — 갱신 · 지우기 · 진짜 자리처럼 보이면 거절', (t) => {
  const box = makeBox(t);
  const folder = join(box.dir, 'hf');
  mkdirSync(folder);
  const file = join(folder, 'credentials.json');
  const nowSec = Math.floor(Date.now() / 1000);
  const login = { access_token: 'fake-access', auth_version: 2, expires_at: nowSec + 30, refresh_token: 'fake-refresh', scope: 'openid', token_type: 'Bearer' };
  writeFileSync(file, JSON.stringify(login));
  const env = { HIGGSFIELD_CREDENTIALS_PATH: file };

  // 갱신: 진짜처럼 잠금 파일을 만들고, expires_at 만 하루 뒤로 바꿔 다시 쓴다. 답은 평소대로
  box.setScenario({ 'account status': { touchCredentials: true } });
  assert.equal(box.json(['account', 'status', ...G], { env }).email, FAKE.email);
  let saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(saved.expires_at >= nowSec + 86000 && saved.expires_at <= nowSec + 87000);
  assert.deepEqual({ ...saved, expires_at: 0 }, { ...login, expires_at: 0 });
  assert.deepEqual(readdirSync(folder).sort(), ['credentials.json', 'credentials.json.lock'], '임시 파일이 남았다');
  // 같은 동작의 다른 이름 (spec 9.1)
  writeFileSync(file, JSON.stringify(login));
  box.setScenario({ 'account status': { rewriteCredentials: true } });
  box.json(['account', 'status', ...G], { env });
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).expires_at >= nowSec + 86000);

  // 지우기: 갱신이 거절돼 CLI가 로그인 파일을 지운 흉내 (잠금 파일은 남는다)
  box.setScenario({ 'account status': { code: 2, err: 'Error: session expired\n', deleteCredentials: true } });
  const refused = box.run(['account', 'status', ...G], { env });
  assert.deepEqual([refused.code, refused.err], [2, 'Error: session expired\n']);
  assert.ok(!existsSync(file));
  assert.ok(existsSync(`${file}.lock`));
  // 지워진 뒤에는 평소 답도 「로그인 없음」이고, 갱신 흉내는 아무것도 만들지 않는다
  box.setScenario({ 'account status': { touchCredentials: true } });
  assert.equal(box.run(['account', 'status', ...G], { env }).code, 2);
  assert.ok(!existsSync(file));

  // 진짜 로그인 자리(…/.config/higgsfield/…)처럼 보이는 경로는 건드리지 않고 97
  const realLike = join(box.dir, 'someone', '.config', 'higgsfield', 'credentials.json');
  mkdirSync(dirname(realLike), { recursive: true });
  writeFileSync(realLike, JSON.stringify(login));
  for (const rule of [{ deleteCredentials: true }, { touchCredentials: true }]) {
    box.setScenario({ 'account status': rule });
    const r = box.run(['account', 'status', ...G], { env: { HIGGSFIELD_CREDENTIALS_PATH: realLike } });
    assert.equal(r.code, 97);
    assert.equal(r.out, '');
    assert.deepEqual(JSON.parse(readFileSync(realLike, 'utf8')), login);
  }
});

test('가짜 CLI(스크립트): hang — 죽일 때까지 끝나지 않고, 부른 쪽이 죽으면 따라 끝난다', async (t) => {
  const box = makeBox(t);
  box.setScenario({ 'generate create': { hang: true } });
  const args = ['generate', 'create', 'seedance_2_5', '--prompt=x', ...G];
  const child = spawn(process.execPath, [FAKE_CLI_FILE, ...args], { cwd: box.cwd, env: box.envFor(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let printed = '';
  child.stdout.on('data', (chunk) => { printed += chunk; });
  child.stderr.on('data', (chunk) => { printed += chunk; });
  const ended = new Promise((done) => child.once('exit', (code, signal) => done({ code, signal })));
  try {
    await waitFor(() => box.calls().length === 1, '멈추기 전에 기록부터 남겨야 한다');
    await sleep(500);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    assert.equal(printed, '');
    assert.equal(box.calls()[0].rule, 'generate create');
    child.kill();
    assert.ok(await within(ended, 10000, null), '죽였는데도 끝나지 않는다');
  } finally { child.kill(); }   // 확인이 중간에 틀려도 남기지 않는다 (이미 끝났으면 아무 일도 없다)

  // 부른 쪽이 먼저 죽으면 따라 끝난다 — 시험이 중간에 죽어도 프로세스가 남지 않게.
  // 부른 쪽(parent.cjs)은 가짜 CLI가 기록을 남긴 것을 보고 나서 끝난다. 가짜 CLI는 부른 쪽의 stdout 을 물려받으므로,
  // 그 파이프는 「둘 다」 끝나야 닫힌다 → 프로세스 번호를 들여다보지 않고도 끝난 것을 안다 (번호는 다시 쓰일 수 있다)
  writeFileSync(box.log, '');
  const parentFile = join(box.dir, 'parent.cjs');
  writeFileSync(parentFile, [
    "const { spawn } = require('node:child_process');",
    "const fs = require('node:fs');",
    // detached: Windows 에서는 Node 가 끝날 때 자식을 운영체제가 같이 죽인다(job object) — 그러면 가짜 CLI 스스로의 확인을 볼 수 없다
    "spawn(process.execPath, process.argv.slice(3), { stdio: ['ignore', 'inherit', 'ignore'], windowsHide: true, detached: true }).unref();",
    'const started = Date.now();',
    '(function wait() {',
    '  let size = 0;',
    '  try { size = fs.statSync(process.argv[2]).size; } catch { /* 아직 없음 */ }',
    '  if (size > 0 || Date.now() - started > 20000) process.exit(size > 0 ? 0 : 3);',
    '  setTimeout(wait, 20);',
    '})();',
  ].join('\n'));
  const parent = spawn(process.execPath, [parentFile, box.log, FAKE_CLI_FILE, ...args], { cwd: box.cwd, env: box.envFor(), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let orphanPrinted = '';
  let pipeOpen = true;
  parent.stdout.on('data', (chunk) => { orphanPrinted += chunk; });
  const pipeClosed = new Promise((done) => parent.stdout.once('close', () => { pipeOpen = false; done(true); }));
  const parentEnded = new Promise((done) => parent.once('exit', (code) => done(code)));
  let orphanPid = 0;
  try {
    assert.equal(await within(parentEnded, 30000, 'timeout'), 0, '부른 쪽이 가짜 CLI의 기록을 보지 못했다');
    const calls = box.calls();
    assert.equal(calls.length, 1);
    orphanPid = calls[0].pid;
    assert.equal(calls[0].rule, 'generate create');
    assert.equal(await within(pipeClosed, 15000, false), true, '부른 쪽이 죽었는데도 가짜 CLI가 남아 있다');
    assert.equal(orphanPrinted, '');
  } finally {
    // 끝내 남아 있을 때만 번호로 죽인다 (파이프가 열려 있다 = 그 번호의 프로세스가 아직 그 가짜 CLI다).
    // 여기서 끝내 두어야 임시 폴더가 지워지고, 시험 프로세스도 열린 파이프에 붙잡히지 않는다
    if (pipeOpen) {
      parent.kill();
      if (!orphanPid) { const [call] = box.calls(); orphanPid = call ? call.pid : 0; }
      if (orphanPid) { try { process.kill(orphanPid); } catch { /* 이미 끝남 */ } }
      await within(pipeClosed, 5000, false);
    }
  }
});

/* ================= 가짜 CLI — 미리 싣기 (손대지 않은 도우미가 부르는 방식) ================= */
test('가짜 CLI(미리 싣기): 「node account status」에는 답하고, 진짜 스크립트에는 아무것도 하지 않는다', (t) => {
  const box = makeBox(t);
  assert.equal(box.json(['account', 'status', ...G], { preload: true }).email, FAKE.email);
  const prompt = '줄 하나\n\n줄 셋 "q" \'s\' %PATH% ^ & | < > $(x) --resolution=1080p 끝\\';
  const made = box.json(['generate', 'create', 'seedance_2_5', `--prompt=${prompt}`, '--duration=5', ...G], { preload: true });
  assert.match(made[0], UUID_RE);
  assert.deepEqual(box.calls().map((call) => call.argv), [['account', 'status', ...G], ['generate', 'create', 'seedance_2_5', `--prompt=${prompt}`, '--duration=5', ...G]]);
  // 시나리오·종료 코드·stderr 도 스크립트로 부를 때와 같다
  box.setScenario({ 'generate get': { code: 3, err: 'Error: 작업을 찾을 수 없어요\n' } });
  const miss = box.run(['generate', 'get', FAKE.video.plain, ...G], { preload: true });
  assert.deepEqual([miss.code, miss.out, miss.err], [3, '', 'Error: 작업을 찾을 수 없어요\n']);
  assert.equal(box.calls()[2].rule, 'generate get');
  assert.equal(box.json(['workspace', 'list', ...G], { preload: true })[0].id, FAKE.workspace.id);

  // 진짜 스크립트를 돌리는 프로세스(도우미 자신이 이 경우다)에서는 아무것도 하지 않는다
  writeFileSync(box.log, '');
  const real = join(box.dir, 'real.mjs');
  writeFileSync(real, "console.log('real:' + process.argv.slice(2).join(','));\n");
  const ran = box.run([real, 'account', 'status'], { preload: true });
  assert.deepEqual([ran.code, ran.out], [0, 'real:account,status\n']);
  // 그 폴더에 account 라는 진짜 파일이 있으면 그 파일이 돈다 — 그래서 정답지는 빈 폴더에서 도우미를 띄운다
  writeFileSync(join(box.cwd, 'account'), "console.log('a real file named account');\n");
  const shadowed = box.run(['account', 'status', ...G], { preload: true });
  assert.deepEqual([shadowed.code, shadowed.out], [0, 'a real file named account\n']);
  assert.deepEqual(box.calls(), []);
});

/* ================= 정답지 — 손대지 않은 도우미 ================= */
// 목록의 한 줄 한 줄이 어떻게 바뀌어 나오는지 (가짜 CLI의 기본 자료가 이 경우들을 담고 있다)
const EXTRA = {
  'board-list/empty-registry': (r) => assert.deepEqual(r.json, { items: [], usedToday: 0, dailyLimit: PARITY_LIMITS.boards }),
  'list/default-rows': (r) => {
    assert.deepEqual([r.json.usedToday, r.json.dailyLimit], [0, PARITY_LIMITS.videos]);
    const by = new Map(r.json.items.map((item) => [item.id, item]));
    assert.deepEqual(by.get(FAKE.video.draftDone), {
      id: FAKE.video.draftDone, created_at: '2026-12-02T09:12:45.004120Z', status: 'completed', job_type: 'seedance_2_5', prompt: FAKE.draftDone.prompt,
      params: { duration: 8, aspect_ratio: '16:9', resolution: '480p', generate_audio: true }, draft: true, from_draft: false, refs: 2,
      video_url: `https://cdn.example.invalid/videos/${FAKE.video.draftDone}.mp4`,
    });
    assert.ok(!by.has(FAKE.video.other), '다른 모델은 목록에서 빠진다');
    assert.deepEqual([by.get(FAKE.video.fromDraft).from_draft, by.get(FAKE.video.fromDraft).draft, by.get(FAKE.video.fromDraft).refs], [true, false, 2]);
    assert.deepEqual([by.get(FAKE.video.draftLegacy).draft, by.get(FAKE.video.draftLegacy).refs], [true, 1]);   // draft:'true' · image_references
    assert.equal(by.get(FAKE.video.magi).refs, 1);                 // medias 가 번호 문자열 그대로
    assert.equal(by.get(FAKE.video.magi).job_type, 'magi_2');
    assert.equal(by.get(FAKE.video.old).video_url, '');            // https 가 아닌 주소는 내보내지 않는다
    assert.equal(by.get(FAKE.video.old).prompt.length, 600);       // 프롬프트는 600자까지
    assert.equal(by.get(FAKE.video.old).params.generate_audio, 'False');
    assert.equal(by.get(FAKE.video.queued).video_url, '');
    assert.equal(by.get(FAKE.video.failed).status, 'failed');
  },
  'board-list/registered-rows': (r) => {
    assert.equal(r.json.dailyLimit, PARITY_LIMITS.boards);
    assert.ok(r.json.usedToday >= 1);
    const [pending, done, http] = r.json.items;
    assert.deepEqual(done, {
      id: FAKE.board.done, created_at: '2026-12-02T09:30:12.640000Z', status: 'completed', aspect_ratio: '16:9', prompt: '콘티 4컷: 창가의 찻잔, 비, 손, 미소.',
      image_url: `https://cdn.example.invalid/images/${FAKE.board.done}.png`, thumb_url: `https://cdn.example.invalid/images/${FAKE.board.done}_min.webp`,
    });
    assert.deepEqual([pending.status, pending.image_url, pending.thumb_url], ['in_progress', '', '']);
    assert.deepEqual([http.thumb_url, http.prompt.length], ['', 300]);   // http 주소는 빼고, 프롬프트는 300자까지
    assert.equal(http.image_url, `https://cdn.example.invalid/images/${FAKE.board.http}.png`);
  },
};

// 도우미는 답을 보낸 「뒤에」 받은 사진을 지운다 (send 다음의 finally). 답을 받은 순간에는 아직 지우는 중일 수 있어,
// 곧바로 보면 가끔 남아 있다 → 사라질 때까지 잠깐 기다린다 (끝내 남으면 checkCase 가 알린다)
async function photosGone(calls, timeoutMs = 5000) {
  const paths = calls.flatMap((call) => call.files.map((file) => file.path));
  const until = Date.now() + timeoutMs;
  while (paths.some((path) => existsSync(path)) && Date.now() < until) await sleep(20);
}

function checkCase(c, r, calls) {
  const where = `${c.method} ${c.path.slice(0, 90)} → ${r.status} ${r.text.slice(0, 300)}`;
  const gen = generateArgv(calls);
  assert.ok(r.json && typeof r.json === 'object', `JSON 으로 답하지 않았다: ${where}`);
  assert.equal(r.status, c.expect.status, where);
  assert.deepEqual(gen.map((argv) => argv[1]), c.expect.calls, where);
  if (c.expect.argv) assert.deepEqual(gen, c.expect.argv);
  for (const call of calls) {
    assert.deepEqual(call.argv.slice(-2), G);
    assert.equal(call.files.length, call.argv.filter((arg) => /=<file:[a-z0-9]+:\d+:[0-9a-f]{64}>$/.test(arg)).length);
    for (const file of call.files) assert.ok(!existsSync(file.path), `답한 뒤에도 사진 파일이 남았다: ${file.path}`);
  }
  const made = gen.filter((argv) => argv[1] === 'create' || argv[1] === 'cost');
  const success = c.expect.status === 200 && c.expect.calls.some((name) => name === 'create' || name === 'cost');
  if (success) {
    assert.equal(made.length, 1, '만들기(또는 값 묻기)는 정확히 한 번');
    assert.deepEqual(promptArgs(made[0]), [`--prompt=${c.expect.prompt}`], '프롬프트는 --prompt= 한 덩어리');
    assert.equal(made[0][3], `--prompt=${c.expect.prompt}`);
  }
  if (c.compare.errorText) {
    assert.equal(made.length, 0, '입력 검사에서 막힌 요청이 만들기까지 갔다');
    assert.deepEqual(r.json, { error: c.expect.error });
  } else if (c.expect.error !== undefined) assert.equal(r.json.error, c.expect.error);
  if (c.expect.status !== 200) assert.equal(typeof r.json.error, 'string', where);
  if (c.expect.json !== undefined) assert.deepEqual(r.json, c.expect.json);
  else if (Array.isArray(c.compare.json) && c.compare.json.includes('id-shape')) {
    assert.deepEqual(comparableJson(r.json, ['id-shape']), { id: '<uuid>', status: 'queued', keys: ['id', 'status'] });
  }
  if (c.expect.itemIds) assert.deepEqual(comparableJson(r.json, ['items']).items.map((item) => item.id), c.expect.itemIds);
  if (EXTRA[c.name]) EXTRA[c.name](r);
}

test('정답지: 손대지 않은 도우미가 요청 묶음에 적힌 대로 답한다', { skip: blocked, timeout: 900000 }, async (t) => {
  const oracle = await startOracle({ limits: PARITY_LIMITS });
  t.after(() => oracle.close());
  const everyCall = [];
  // 지금까지의 CLI 기록을 꺼내고 비운다
  const drain = () => { const calls = oracle.cliCalls(); oracle.resetCalls(); everyCall.push(...calls); return calls; };

  await t.test('켜짐 · 짝맞춤 코드 · Origin · Host — 막힌 요청은 만들기·목록 명령까지 가지 않는다', async () => {
    assert.deepEqual([oracle.health.ok, oracle.health.app, oracle.health.cli, oracle.health.paired], [true, 'seedance-hf-helper', true, true]);
    assert.ok(oracle.health.version >= 7);   // 서버는 일부러 6 이라고 답한다 (spec 4.2)
    assert.deepEqual([oracle.token, oracle.origin, oracle.baseUrl], [ORACLE_TOKEN, ORACLE_ORIGIN, `http://127.0.0.1:${oracle.port}`]);
    await waitFor(() => oracle.output().includes(String(oracle.port)), '도우미가 켜지며 찍은 글이 output() 에 없다');
    let r = await oracle.request('GET', '/health', { headers: { 'X-Helper-Token': null } });
    assert.deepEqual([r.status, r.json.paired], [200, false]);
    r = await oracle.request('GET', '/account', { headers: { 'X-Helper-Token': 'WRONG123' } });
    assert.equal(r.status, 401);
    r = await oracle.request('GET', '/account', { headers: { 'X-Helper-Token': null } });
    assert.equal(r.status, 401);
    r = await oracle.request('GET', '/health', { headers: { Origin: null } });
    assert.deepEqual([r.status, r.json.error], [403, '메이커에서만 쓸 수 있습니다.']);
    r = await oracle.request('GET', '/health', { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(r.status, 403);
    r = await oracle.request('GET', '/health', { headers: { Host: 'evil.example.com' } });
    assert.deepEqual([r.status, r.json.error], [403, '허용되지 않은 주소입니다.']);
    r = await oracle.request('OPTIONS', '/generate');
    assert.deepEqual([r.status, r.text, r.json, r.headers['access-control-allow-origin']], [204, '', null, ORACLE_ORIGIN]);
    r = await oracle.request('GET', '/no-such-route');
    assert.deepEqual([r.status, r.json.error], [404, '없는 경로입니다.']);
    r = await oracle.request('POST', '/generate/', { body: { prompt: '', duration: 5 } });   // 끝의 / 는 뗀다
    assert.deepEqual([r.status, r.json.error], [400, HELPER_TEXTS.promptEmpty]);
    // 정답지에 보내면 안 되는 요청은 보내기 전에 막는다 (이 컴퓨터 화면의 확인 창 · 짝맞춤 코드 바꾸기 · 로그인 명령)
    for (const path of ['/pair-confirm', '/unpair', '/relogin', '/relogin/', '/accounts/add', '/accounts/select', '/accounts/remove', '/./pair-confirm?x=1']) {
      await assert.rejects(oracle.request('POST', path, { body: {} }), /정답지에 보내지 않는/, path);
    }
    r = await oracle.request('GET', '/relogin');   // POST 가 아니면 도우미도 그냥 404
    assert.equal(r.status, 404);
    r = await oracle.request('GET', '/health');
    assert.equal(r.json.paired, true);             // 짝맞춤 코드는 그대로다
    assert.deepEqual(generateArgv(drain()), []);
  });

  await t.test('GET /account — 도우미가 CLI 를 부르는 모양 (stdin · 환경)', async () => {
    drain();
    const r = await oracle.request('GET', '/account');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, {
      signedIn: true, plan: FAKE.plan, credits: FAKE.credits, account: FAKE.maskedEmail, locked: true, lockedAccount: FAKE.maskedEmail, accountOk: true,
      activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '',
      usedToday: 0, dailyLimit: PARITY_LIMITS.videos, secondsToday: 0, dailySeconds: PARITY_LIMITS.seconds,
    });
    const calls = drain();
    assert.deepEqual(calls.map((call) => call.argv), [['account', 'status', ...G]]);
    const [call] = calls;
    assert.deepEqual([call.stdin, call.hasStdin], ['pipe', true]);   // 도우미는 stdin 을 열어 둔 채 부른다 (서버는 닫는다)
    assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, null);             // 도우미는 작업공간 변수를 넘기지 않는다
    // 정답지는 진짜 로그인 자리를 가리키지 않는다
    assert.equal(call.env.HIGGSFIELD_CREDENTIALS_PATH, oracle.credentialsFile);
    assert.ok(oracle.credentialsFile.startsWith(oracle.home) && oracle.home.startsWith(oracle.root));
    assert.ok(call.env.HIGGSFIELD_CONFIG_PATH.startsWith(oracle.home));
    assert.equal(call.env.HOME, oracle.home);
    assert.ok(call.envKeys.includes('SEEDANCE_HF_PORT'));             // 도우미는 자기 환경을 통째로 넘긴다 (서버는 허용 목록만)
  });

  for (const c of parityCases) {
    await t.test(`묶음 ${c.name}`, async () => {
      oracle.setScenario(c.scenario || {});
      drain();
      const r = await oracle.request(c.method, c.path, { body: c.body });
      const calls = drain();
      await photosGone(calls);
      checkCase(c, r, calls);
    });
  }

  await t.test('도우미가 CLI 실패를 옮기는 법 — 서버는 일부러 다르게 답한다 (spec 6.4)', async () => {
    const list = async (rule) => { oracle.setScenario({ 'generate list': rule }); drain(); const r = await oracle.request('GET', '/list'); drain(); return r; };
    // 「auth login」이라는 글자만 있어도 로그인 문제(401)로 본다 → 서버: 연결 문제 503 hf_unreachable
    let r = await list({ code: 2, err: 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login\n' });
    assert.equal(r.status, 401, r.text);
    // 로그인이 풀림 → 도우미 401, 서버: 503 hf_login (401 은 통행증에만 쓴다)
    r = await list({ code: 1, err: 'Error: not authenticated\n' });
    assert.equal(r.status, 401, r.text);
    r = await list({ code: 1, err: 'Error: Insufficient balance\n' });
    assert.equal(r.status, 402, r.text);
    // 그 밖: 마지막 줄을 그대로 붙인다 (< > 만 빈칸으로) → 서버는 가린 뒤 「(원문: …)」로
    r = await list({ code: 3, err: 'Error: something <odd> happened\n' });
    assert.deepEqual([r.status, r.json.error], [502, 'Higgsfield CLI 오류: Error: something  odd  happened']);
    // 0번으로 끝났지만 JSON 이 아님
    r = await list({ out: 'not json at all\n' });
    assert.deepEqual([r.status, r.json.error], [502, 'Higgsfield CLI 오류: not json at all']);
    oracle.setScenario({});
    r = await oracle.request('GET', '/list');
    assert.equal(r.status, 200, r.text);
  });

  await t.test('묶음을 도는 동안 로그인 · 로그아웃 · 작업공간 바꾸기를 한 번도 부르지 않았다', () => {
    drain();
    assert.ok(everyCall.length >= parityCases.filter((c) => c.expect.calls.length).length);
    const commands = new Set(everyCall.map((call) => call.argv.slice(0, 2).join(' ')));
    for (const banned of ['auth login', 'auth logout', 'workspace set']) assert.ok(!commands.has(banned), banned);
    assert.ok(commands.has('account status'));
    assert.ok(everyCall.every((call) => call.stdin === 'pipe'));
  });

  await t.test('close() — 도우미가 정말 꺼지고 임시 폴더가 지워진다', async () => {
    assert.doesNotThrow(() => process.kill(oracle.pid, 0));   // 아직 떠 있다
    assert.ok(existsSync(oracle.root));
    assert.equal(await portOpen(oracle.port), true);
    await oracle.close();
    // 꺼졌는지는 포트로 본다 (프로세스 번호는 곧바로 다른 프로그램이 다시 쓸 수 있다)
    assert.equal(existsSync(oracle.root), false);
    assert.equal(await portOpen(oracle.port), false);
    await oracle.close();   // 두 번 불러도 된다
    await assert.rejects(oracle.request('GET', '/health', { timeoutMs: 5000 }));
  });
});

test('정답지: 옵션 — 고정 계정 · 짝맞춤 코드 · 작업공간 · 하루 한도 · 처음 시나리오 · 환경', { skip: blocked, timeout: 300000 }, async (t) => {
  // ① 고정 계정이 로그인한 계정과 다르면 도우미는 목록·만들기를 403 으로 막는다 (서버에서는 503 hf_account)
  const locked = await startOracle({ account: 'other-owner@example.com', token: 'PARITY99', env: { ORACLE_TEST_MARK: '1' } });
  t.after(() => locked.close());
  assert.equal(locked.token, 'PARITY99');
  let r = await locked.request('GET', '/account');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.accountOk, r.json.locked, r.json.lockedAccount, r.json.account], [false, true, 'ot***@example.com', FAKE.maskedEmail]);
  assert.deepEqual([r.json.dailyLimit, r.json.dailySeconds], [30, 600]);   // 한도를 주지 않으면 도우미의 기본값
  r = await locked.request('GET', '/account', { headers: { 'X-Helper-Token': ORACLE_TOKEN } });
  assert.equal(r.status, 401);
  r = await locked.request('GET', '/list');
  assert.equal(r.status, 403, r.text);
  r = await locked.request('POST', '/generate', { body: { prompt: '막혀야 하는 요청', duration: 5 } });
  assert.equal(r.status, 403, r.text);
  assert.deepEqual(generateArgv(locked.cliCalls()), []);
  assert.ok(locked.cliCalls().every((call) => call.envKeys.includes('ORACLE_TEST_MARK')));
  await locked.close();
  assert.equal(existsSync(locked.root), false);

  // ② 계정 고정 없음 + 작업공간 고정 + 작은 한도 + 처음 시나리오
  const open = await startOracle({ account: null, workspace: FAKE.workspace.name, limits: { videos: 2, seconds: 8, boards: 1 }, scenario: { 'generate cost': { out: { credits: 77 } } } });
  t.after(() => open.close());
  r = await open.request('GET', '/account');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.locked, r.json.lockedAccount, r.json.accountOk, r.json.workspace, r.json.credits], [false, '', true, FAKE.workspace.name, FAKE.workspace.credits]);
  assert.deepEqual([r.json.dailyLimit, r.json.dailySeconds], [2, 8]);
  r = await open.request('GET', '/cost?duration=5&aspect_ratio=9:16&resolution=720p');
  assert.deepEqual([r.status, r.json], [200, { credits: 77 }]);
  // 한도: 넘으면 429 이고 만들기를 부르지 않는다
  const video = (n) => open.request('POST', '/generate', { body: { prompt: `한도 시험 ${n}`, duration: 5, aspect_ratio: '9:16', resolution: '720p' } });
  const board = (n) => open.request('POST', '/storyboard', { body: { prompt: `한도 시험 콘티 ${n}`, aspect_ratio: '16:9' } });
  assert.equal((await video(1)).status, 200);
  r = await video(2);   // 5 + 5초 > 8초
  assert.equal(r.status, 429, r.text);
  assert.match(r.json.error, /8초/);
  assert.equal((await board(1)).status, 200);
  r = await board(2);
  assert.equal(r.status, 429, r.text);
  assert.match(r.json.error, /1장/);
  r = await open.request('GET', '/account');
  assert.deepEqual([r.json.usedToday, r.json.secondsToday], [1, 5]);
  const calls = open.cliCalls();
  assert.equal(generateArgv(calls).filter((argv) => argv[1] === 'create').length, 2);
  const commands = new Set(calls.map((call) => call.argv.slice(0, 2).join(' ')));
  assert.ok(commands.has('workspace list'));     // 고정 작업공간을 찾느라 부른다
  assert.ok(!commands.has('workspace set'));     // 이미 골라져 있으면 바꾸지 않는다
  await open.close();
});

// 시험 파일들은 동시에 돈다. 고른 포트를 그 사이 다른 시험의 도우미·서버가 가져가면, 그쪽이 /health 에 답한다 —
// 그것을 정답지로 삼으면 두 시험이 한 도우미(한도·기록·시나리오)를 같이 쓰게 된다
test('정답지: 그 포트에서 다른 프로그램이 답해도 남의 것을 정답지로 삼지 않는다', { skip: blocked, timeout: 120000 }, async (t) => {
  let asked = 0;
  const impostor = http.createServer((req, res) => {   // 도우미인 척 답한다
    asked += 1;
    res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify({ ok: true, app: 'seedance-hf-helper', version: 7, cli: true, paired: true }));
  });
  await new Promise((done) => impostor.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => impostor.close(done)));
  const { port } = impostor.address();
  // 내 도우미는 그 포트를 열지 못해 꺼진다 → 세 번 다시 해 보고 그만둔다 (남의 답을 받아들이지 않는다)
  await assert.rejects(startOracle({ port, startTimeoutMs: 20000 }), /도우미가 켜지지 못했어요[\s\S]*이미 쓰고 있습니다/);
  assert.ok(asked >= 1, '정답지가 그 포트에 물어보지도 않았다');
});
