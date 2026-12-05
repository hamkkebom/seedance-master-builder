'use strict';
// 가짜 Higgsfield CLI — 시험 전용. 네트워크·크레딧·진짜 로그인 파일을 쓰지 않는다.
//
// 한 파일을 두 가지로 쓴다
//   (a) 스크립트    node fake-cli.cjs account status --json --no-color
//                   서버 시험: command = process.execPath, prefixArgs = [이 파일]
//   (b) 미리 싣기   NODE_OPTIONS=--require <이 파일>, SEEDANCE_HF_CLI = process.execPath
//                   손대지 않은 도우미(tools/hf-helper.mjs)가 「node account status …」로 부르면, Node가
//                   'account'라는 스크립트를 찾기 전에 여기서 답하고 끝낸다.
//                   도우미 자신에게 실릴 때는 아무것도 하지 않는다.
//
// 부를 때마다 FAKE_CLI_LOG 파일에 JSON 한 줄을 붙인다 (없으면 97로 끝낸다 — 기록 없이 도는 CLI는
// 「한 번도 안 불렸다」는 시험을 거짓으로 통과시킨다. 손으로 돌릴 때만 FAKE_CLI_LOG=off)
// 하나만 다르다: 인자도 FAKE_CLI_LOG 도 없이 「node fake-cli.cjs」로 실행되면 아무것도 하지 않고 0으로 끝난다
// (인자 없는 「node --test」는 test/ 아래 파일을 모두 시험 파일로 돌린다. npm test 는 test/*.test.mjs 만 돌리지만,
//  누가 손으로 인자 없이 쳐도 깨지지 않게 — 맨 아래 참고)
//   { argv, envKeys, env, stdin, hasStdin, at, pid, files, rule }
//   argv     받은 인자 그대로. 사진 · 노래 · 영상 인자(--image-references= · --start-image= · --end-image= · --audio-references= · --video-references=)의 값이
//            실제 파일이면 --이름=<file:확장자:바이트:sha256> 으로 바꾼다 (임시 폴더가 달라도 같게 비교)
//   envKeys  환경 변수 「이름」만, 정렬. 값은 적지 않는다
//   env      시험이 값을 확인하는 네 가지만: HIGGSFIELD_CREDENTIALS_PATH · HIGGSFIELD_CONFIG_PATH ·
//            HIGGSFIELD_WORKSPACE_ID · HOME (없으면 null)
//   stdin    'pipe' | 'ignored' | 'tty'      hasStdin = (stdin === 'pipe')
//   files    사진 인자의 진짜 경로 [{ flag, path, ext, bytes, sha256 }] — 끝난 뒤 지워졌는지 볼 때
//   rule     적용한 시나리오 규칙의 키 (기본 동작이면 null)
//
// 동작은 FAKE_CLI_SCENARIO(JSON 파일 경로 — 부를 때마다 다시 읽는다)로 바꾼다
//   { "<명령 앞부분>": 규칙 | [규칙, …] }      예: "account status", "generate create",
//                                               "generate get <id>", "--version", "*"(모든 명령)
//   규칙 = { code, out, err, delayMs, hang, deleteCredentials, touchCredentials, times, whenEnv }
//   · 낱말 단위로 앞부분이 같으면 맞는다. 더 긴 키가 먼저, 같은 키 안에서는 배열 순서대로
//   · code/out/err 가 하나도 없으면 「평소 답 + 그 동작」(예: { delayMs: 500 } = 느리지만 성공)
//     하나라도 있으면 code 기본 0, err 기본 '', out 은 code 0 일 때만 평소 답
//   · out 이 문자열이 아니면 JSON 으로 찍는다
//   · hang: 죽일 때까지 끝나지 않는다 (아무것도 찍지 않는다). 부른 쪽이 먼저 죽으면 1초 안에 99로 따라 끝난다
//   · deleteCredentials: 끝내기 전에 HIGGSFIELD_CREDENTIALS_PATH 파일을 지운다 (갱신 거절 흉내)
//   · touchCredentials(= rewriteCredentials): 같은 파일을 expires_at 만 하루 뒤로 바꿔 다시 쓴다 (갱신 흉내)
//   · times: 이 규칙을 N번만 쓰고, 그 뒤로는 다음 규칙·더 짧은 키·기본 동작으로 내려간다
//     (횟수는 <시나리오 파일>.uses/ 에 적는다. 시나리오 파일을 다시 쓰면 0부터)
//   · whenEnv: { 이름: '들어 있어야 할 글자' | null(없어야 함) | true(있어야 함) } — 맞을 때만 쓴다
//
// 시나리오가 없을 때의 답은 진짜 CLI 1.1.20 의 모양을 따른다 (아래 「기본 자료」).
// 로그인 (account · generate · workspace list — --version 은 늘 된다)
//   · HIGGSFIELD_CREDENTIALS_PATH 를 받았는데 그 파일이 없으면 2번
//     「Error: higgsfield: request failed (no response received) / Hint: Run: hf auth login」 (진짜 CLI가 로그인 없을 때 하는 답)
//   · 변수를 받지 않았으면 검사하지 않는다. FAKE_CLI_NO_LOGIN_CHECK=1 로도 끈다
// 작업공간 (account · generate 명령만 — workspace list 는 작업공간 없이도 된다)
//   · HIGGSFIELD_WORKSPACE_ID 도 없고 HIGGSFIELD_CONFIG_PATH 파일도 없으면 4번 「No workspace selected.」
//   · HIGGSFIELD_WORKSPACE_ID 가 「없는 작업공간」이면 4번 「Selected workspace was not found …」.
//     있는 작업공간 = 기본 작업공간, 그리고 시나리오가 workspace list 의 out 에 적어 둔 id 들
//     (서버가 id 대신 이름을 넘기는 실수가 시험에서 드러나게)
//   · FAKE_CLI_NO_WORKSPACE_CHECK=1 이면 두 검사를 다 끈다 (도우미는 작업공간 변수를 넘기지 않는다)
// 진짜 CLI의 기본 자리(…/.config/higgsfield/…)는 어떤 경우에도 보지도 건드리지도 않는다.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const tty = require('node:tty');

const VERSION_LINE = 'higgsfield 1.1.20 (3f9c2ab) built 2026-07-27T23:05:11Z';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERBS = ['account', 'workspace', 'generate', 'auth'];
const MEDIA_FLAGS = ['--image-references', '--start-image', '--end-image', '--audio-references', '--video-references'];
const FATAL = 97;   // 가짜 CLI 자신의 문제(설정·시나리오)로 끝낼 때
// 부른 쪽의 번호는 뜨자마자 적어 둔다 — 나중에(hang 에 들어가서) 물으면, 그 사이 부른 쪽이 죽은 경우
// Linux 에서는 새 부모(1번)가 나와 「부른 쪽이 죽었다」를 영영 알아채지 못한다
const PARENT = process.ppid;

/* ---------- 기본 자료 (시나리오가 없을 때의 답) — 값을 바꾸면 parity-cases.mjs 의 FAKE 도 같이 ---------- */
const ACCOUNT = { credits: 4321.5, email: 'maker-team@example.com', subscription_plan_type: 'team' };
const WORKSPACE = { id: 'd0000001-0000-4000-8000-000000000001', name: 'Maker Team', plan_type: 'team', credits: 4321.5, user_role: 'owner' };
const CDN = 'https://cdn.example.invalid';   // .invalid — 실수로 받으려 해도 어디에도 닿지 않는다
const V = {
  plain: 'a0000001-0000-4000-8000-000000000001',
  draftDone: 'a0000002-0000-4000-8000-000000000002',
  draftPending: 'a0000003-0000-4000-8000-000000000003',
  fromDraft: 'a0000004-0000-4000-8000-000000000004',
  magi: 'a0000005-0000-4000-8000-000000000005',
  other: 'a0000006-0000-4000-8000-000000000006',
  failed: 'a0000007-0000-4000-8000-000000000007',
  old: 'a0000008-0000-4000-8000-000000000008',
  draftLegacy: 'a0000009-0000-4000-8000-000000000009',
  queued: 'a000000a-0000-4000-8000-00000000000a',
};
const M = ['b0000001-0000-4000-8000-000000000001', 'b0000002-0000-4000-8000-000000000002',
  'b0000003-0000-4000-8000-000000000003', 'b0000004-0000-4000-8000-000000000004'];
const B = {
  done: 'c0000001-0000-4000-8000-000000000001',
  pending: 'c0000002-0000-4000-8000-000000000002',
  otherType: 'c0000003-0000-4000-8000-000000000003',
  http: 'c0000004-0000-4000-8000-000000000004',
  unregistered: 'c0000005-0000-4000-8000-000000000005',
};
const media = (id) => ({ data: { id, type: 'media_input', url: `${CDN}/inputs/${id}.png` }, role: 'image' });
function video(id, jobType, name, status, createdAt, params, urls = {}) {
  const done = status === 'completed';
  return {
    created_at: createdAt, display_name: name, id, job_type: jobType,
    min_result_url: urls.min !== undefined ? urls.min : (done ? `${CDN}/videos/${id}_min.mp4` : null),
    params: { batch_size: 1, enhance_prompt: false, ...params },
    result_url: urls.result !== undefined ? urls.result : (done ? `${CDN}/videos/${id}.mp4` : null),
    status,
    thumbnail_url: done ? `${CDN}/videos/${id}.jpg` : null,
  };
}
function board(id, jobType, name, status, createdAt, params, urls = {}) {
  const done = status === 'completed';
  return {
    created_at: createdAt, display_name: name, id, job_type: jobType,
    min_result_url: urls.min !== undefined ? urls.min : (done ? `${CDN}/images/${id}_min.webp` : null),
    params: { batch_size: 1, medias: [], quality: 'high', resolution: '2k', ...params },
    result_url: done ? `${CDN}/images/${id}.png` : null,
    status,
    thumbnail_url: done ? `${CDN}/images/${id}_min.webp` : null,
  };
}
const DRAFT_PROMPT = '图1의 인물이 图2의 골목을 걷는다.\n\n[0-4초] 뒤에서 따라가는 카메라\n[4-8초] 돌아보며 웃는다 "안녕" --resolution=1080p';
// 새것부터. Seedance·MAGI 사이에 상관없는 모델 하나, 초안·초안 확정·참조 사진 붙은 것·실패한 것이 섞여 있다
const VIDEO_ROWS = [
  video(V.queued, 'seedance_2_5', 'Seedance 2.5', 'queued', '2026-12-02T09:58:02.118204Z',
    { aspect_ratio: '9:16', duration: 6, generate_audio: true, medias: [], prompt: '비 오는 창가, 김이 오르는 찻잔.', resolution: '720p' }),
  video(V.plain, 'seedance_2_5', 'Seedance 2.5', 'completed', '2026-12-02T09:40:11.482913Z',
    { aspect_ratio: '9:16', duration: 5, generate_audio: true, medias: [], prompt: '골목길을 걷는 고양이, 저녁 노을.\n\n카메라가 천천히 따라간다.', resolution: '720p' }),
  video(V.draftDone, 'seedance_2_5', 'Seedance 2.5', 'completed', '2026-12-02T09:12:45.004120Z',
    { aspect_ratio: '16:9', draft: true, duration: 8, generate_audio: true, medias: [media(M[0]), { id: M[1] }, { data: { id: 'not-a-media-id' }, role: 'image' }], prompt: DRAFT_PROMPT, resolution: '480p' }),
  video(V.draftPending, 'seedance_2_5', 'Seedance 2.5', 'in_progress', '2026-12-02T09:05:30.771000Z',
    { aspect_ratio: '1:1', draft: true, duration: 4, generate_audio: false, medias: [], prompt: '초안: 파도가 치는 해변.', resolution: '480p' }),
  video(V.fromDraft, 'seedance_2_5', 'Seedance 2.5', 'completed', '2026-12-01T22:31:09.250000Z',
    { aspect_ratio: '16:9', draft: false, draft_job_id: V.draftDone, duration: 8, generate_audio: true, medias: [media(M[0]), media(M[1])], prompt: DRAFT_PROMPT, resolution: '1080p' }),
  video(V.magi, 'magi_2', 'MAGI-2', 'completed', '2026-12-01T20:02:57.630418Z',
    { aspect_ratio: '9:16', duration: 10, generate_audio: true, medias: [M[2]], prompt: '镜头缓慢推进，图1中的女人抬头微笑。', resolution: '1080p' }),
  video(V.other, 'kling_3_0', 'Kling 3.0', 'completed', '2026-12-01T18:44:00.000001Z',
    { aspect_ratio: '16:9', duration: 5, generate_audio: false, medias: [], prompt: 'A drone shot over a city at night.', resolution: '1080p' }),
  video(V.failed, 'seedance_2_5', 'Seedance 2.5', 'failed', '2026-12-01T17:20:33.900000Z',
    { aspect_ratio: '4:3', duration: 12, generate_audio: true, medias: [], prompt: '실패한 요청.', resolution: '720p' }),
  video(V.old, 'seedance_2_0', 'Seedance 2.0', 'completed', '2026-11-30T11:11:11.111111Z',
    { aspect_ratio: '21:9', duration: 15, generate_audio: 'False', medias: [], prompt: '긴 프롬프트 '.repeat(120).trim(), resolution: '720p' },
    { result: `http://cdn.example.invalid/videos/${V.old}.mp4` }),
  video(V.draftLegacy, 'seedance_2_5', 'Seedance 2.5', 'completed', '2026-11-29T08:00:00.500000Z',
    { aspect_ratio: '9:16', draft: 'true', duration: 5, generate_audio: 'False', image_references: [M[3], 'not-a-media-id'], prompt: '초안(옛 모양): 눈 내리는 지붕 위의 참새.', resolution: '480p' }),
];
const IMAGE_ROWS = [
  board(B.pending, 'gpt_image_2_6', 'GPT Image 2.6', 'in_progress', '2026-12-02T09:50:41.000300Z',
    { aspect_ratio: '16:9', prompt: '콘티 6컷: 골목 → 고양이 → 노을.' }),
  board(B.done, 'gpt_image_2_6', 'GPT Image 2.6', 'completed', '2026-12-02T09:30:12.640000Z',
    { aspect_ratio: '16:9', prompt: '콘티 4컷: 창가의 찻잔, 비, 손, 미소.' }),
  board(B.otherType, 'nano_banana_2', 'Nano Banana 2', 'completed', '2026-12-02T08:15:00.120000Z',
    { aspect_ratio: '1:1', prompt: 'A product photo of a ceramic cup.' }),
  board(B.http, 'gpt_image_2_6', 'GPT Image 2.6', 'completed', '2026-12-01T21:07:19.330000Z',
    { aspect_ratio: '9:16', medias: [media(M[0]), media(M[1])], prompt: '긴 콘티 프롬프트 '.repeat(50).trim() },
    { min: `http://cdn.example.invalid/images/${B.http}_min.webp` }),
  board(B.unregistered, 'gpt_image_2_6', 'GPT Image 2.6', 'completed', '2026-12-01T10:00:00.000000Z',
    { aspect_ratio: '4:5', prompt: '다른 곳에서 만든 그림.' }),
];

/* ---------- 작은 도구 ---------- */
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
function sleep(ms) {   // 미리 실린 상태에서는 비동기로 기다릴 수 없다(곧바로 Node가 스크립트를 찾는다) → 막고 기다린다
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function writeAll(fd, text) {
  if (!text) return;
  const buf = Buffer.from(String(text), 'utf8');
  let offset = 0;
  while (offset < buf.length) {
    try { offset += fs.writeSync(fd, buf, offset, buf.length - offset); }
    catch (e) {
      if (e && e.code === 'EAGAIN') { sleep(5); continue; }   // 받는 쪽이 아직 못 읽음
      return;                                                  // 받는 쪽이 닫음 — 더 쓸 곳이 없다
    }
  }
}
function finish(code, out, err) {
  writeAll(1, out);
  writeAll(2, err);
  process.exit(code);
}
function fatal(message) { finish(FATAL, '', `fake-cli: ${message}\n`); }
function stdinKind() {
  try {
    if (tty.isatty(0)) return 'tty';
    const type = fs.fstatSync(0).mode & 0o170000;   // isFIFO()는 Windows에서 늘 false라 종류 비트를 직접 본다
    return type === 0o010000 || type === 0o140000 ? 'pipe' : 'ignored';
  } catch { return 'ignored'; }   // 0번이 아예 없음
}

/* ---------- 이 프로세스가 「CLI를 부른 것」인가 ---------- */
function invocation() {
  const first = process.argv[1];
  if (!first) return null;
  if (require.main === module) return process.argv.slice(2);   // (a) 스크립트로 실행
  let real = '';
  try { real = fs.realpathSync(first); } catch { /* 없는 경로 → (b) 후보 */ }
  if (real) return samePath(real, __filename) ? process.argv.slice(2) : null;   // 진짜 스크립트(도우미 자신 등)면 손대지 않는다
  const verb = path.basename(first);
  return VERBS.includes(verb) ? [verb, ...process.argv.slice(2)] : null;       // (b) node account status …
}

/* ---------- 인자 ---------- */
function normalizeMedia(rawArgs) {
  const files = [];
  const argv = rawArgs.map((arg) => {
    const eq = arg.indexOf('=');
    const flag = eq > 0 ? arg.slice(0, eq) : '';
    const value = eq > 0 ? arg.slice(eq + 1) : '';
    if (!MEDIA_FLAGS.includes(flag) || !value || UUID.test(value)) return arg;
    let buf;
    try { if (!fs.statSync(value).isFile()) return arg; buf = fs.readFileSync(value); } catch { return arg; }
    const info = { ext: path.extname(value).slice(1).toLowerCase(), bytes: buf.length, sha256: sha256(buf) };
    files.push({ flag, path: value, ...info });
    return `${flag}=<file:${info.ext}:${info.bytes}:${info.sha256}>`;
  });
  return { argv, files };
}
function withoutGlobalFlags(argv) {
  const tokens = argv.slice();
  while (tokens.length && ['--json', '--no-color'].includes(tokens[tokens.length - 1])) tokens.pop();
  return tokens;
}

/* ---------- 시나리오 ---------- */
function loadScenario() {
  const file = process.env.FAKE_CLI_SCENARIO;
  if (!file) return null;
  let lastError = '';
  for (let attempt = 0; attempt < 25; attempt++) {   // 시험이 파일을 고쳐 쓰는 순간과 겹칠 수 있다 → 잠깐 다시 읽는다
    let text = '', stamp = '';
    try {
      const fd = fs.openSync(file, 'r');
      try { const st = fs.fstatSync(fd); text = fs.readFileSync(fd, 'utf8'); stamp = `${st.mtimeMs}:${st.size}`; }
      finally { fs.closeSync(fd); }
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;   // 아직 안 만든 시나리오 = 기본 동작
      lastError = String((e && e.code) || e); sleep(10); continue;
    }
    text = text.replace(/^\uFEFF/, '');
    if (!text.trim()) { if (attempt < 5) { sleep(10); continue; } return null; }   // 빈 파일 = 규칙 없음
    try {
      const rules = JSON.parse(text);
      if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('top level must be an object');
      return { file, rules, version: sha256(`${stamp}\n${text}`).slice(0, 16) };
    } catch (e) { lastError = e.message; sleep(10); }
  }
  throw new Error(`cannot read FAKE_CLI_SCENARIO: ${lastError}`);
}
function envMatches(when) {
  if (!when || typeof when !== 'object') return true;
  return Object.keys(when).every((name) => {
    const have = process.env[name], want = when[name];
    if (want === null || want === false) return !have;
    if (want === true) return !!have;
    return typeof have === 'string' && have.includes(String(want));   // 부분 일치 — 임시 폴더 경로는 매번 다르다
  });
}
// 「N번만」: 파일을 '없을 때만 만들기'로 차지한다 → 동시에 여러 CLI가 떠도 정확히 N번
function claim(scenario, key, index, times) {
  const dir = path.join(`${scenario.file}.uses`, scenario.version);
  fs.mkdirSync(dir, { recursive: true });
  const name = sha256(`${key}\n${index}`).slice(0, 16);
  for (let n = 0; n < times; n++) {
    try { fs.closeSync(fs.openSync(path.join(dir, `${name}.${n}`), 'wx')); return true; }
    catch (e) { if (!e || e.code !== 'EEXIST') throw e; }
  }
  return false;
}
function pickRule(scenario, tokens) {
  if (!scenario) return null;
  const hits = [];
  for (const key of Object.keys(scenario.rules)) {
    const want = key.trim() === '*' ? [] : key.trim().split(/\s+/).filter(Boolean);
    if (want.length <= tokens.length && want.every((word, i) => word === tokens[i])) hits.push({ key, size: want.length });
  }
  hits.sort((a, b) => b.size - a.size);   // 더 자세한 키가 먼저
  for (const hit of hits) {
    const list = Array.isArray(scenario.rules[hit.key]) ? scenario.rules[hit.key] : [scenario.rules[hit.key]];
    for (let i = 0; i < list.length; i++) {
      const spec = list[i];
      if (!spec || typeof spec !== 'object' || !envMatches(spec.whenEnv)) continue;
      if (spec.times === undefined || spec.times === null) return { key: hit.key, spec };
      if (claim(scenario, hit.key, i, Math.max(0, Math.floor(Number(spec.times)) || 0))) return { key: hit.key, spec };
    }
  }
  return null;
}

/* ---------- 기본 답 ---------- */
const json = (value) => ({ code: 0, out: `${JSON.stringify(value)}\n`, err: '' });
const fail = (code, message) => ({ code, out: '', err: `${message}\n` });
const REAL_PLACE = /[\\/]\.config[\\/]higgsfield([\\/]|$)/i;   // 진짜 CLI의 기본 자리처럼 보이는 경로 — 있는지조차 보지 않는다
const NO_LOGIN = 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login';
function loggedIn() {
  const file = process.env.HIGGSFIELD_CREDENTIALS_PATH;
  if (!file || process.env.FAKE_CLI_NO_LOGIN_CHECK === '1' || REAL_PLACE.test(file)) return true;   // 변수로 받은 자리만 본다
  return fs.existsSync(file);
}
function hasWorkspace() {
  if (process.env.FAKE_CLI_NO_WORKSPACE_CHECK === '1' || process.env.HIGGSFIELD_WORKSPACE_ID) return true;
  const config = process.env.HIGGSFIELD_CONFIG_PATH;
  return !!config && !REAL_PLACE.test(config) && fs.existsSync(config);   // 변수로 받은 자리만 본다
}
// 변수로 받은 작업공간 id 가 「있는」 것인가. 시나리오는 들여다보기만 한다 (「N번만」 횟수를 쓰지 않는다)
function workspaceKnown(scenario) {
  const wanted = String(process.env.HIGGSFIELD_WORKSPACE_ID || '').toLowerCase();
  if (!wanted || process.env.FAKE_CLI_NO_WORKSPACE_CHECK === '1' || wanted === WORKSPACE.id) return true;
  const rules = (scenario && scenario.rules) || {};
  for (const key of Object.keys(rules)) {
    const want = key.trim() === '*' ? [] : key.trim().split(/\s+/).filter(Boolean);
    if (want.length > 2 || !want.every((word, i) => word === ['workspace', 'list'][i])) continue;
    for (const spec of Array.isArray(rules[key]) ? rules[key] : [rules[key]]) {
      let value = spec && spec.out;
      if (typeof value === 'string') { try { value = JSON.parse(value); } catch { value = null; } }
      const rows = Array.isArray(value) ? value : (value && Array.isArray(value.items) ? value.items : []);
      if (rows.some((row) => row && String(row.id || '').toLowerCase() === wanted)) return true;
    }
  }
  return false;
}
function option(tokens, name) {   // --size 40 · --size=40 둘 다
  const at = tokens.indexOf(name);
  if (at >= 0 && at + 1 < tokens.length) return tokens[at + 1];
  const hit = tokens.find((t) => t.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : '';
}
function defaultAnswer(tokens, scenario) {
  const [verb, sub] = tokens;
  if (verb === '--version' || verb === 'version') return { code: 0, out: `${VERSION_LINE}\n`, err: '' };
  if (verb === 'workspace' && sub === 'list') {
    if (!loggedIn()) return fail(2, NO_LOGIN);
    const wanted = process.env.HIGGSFIELD_WORKSPACE_ID || '';
    return json([{ ...WORKSPACE, is_selected: hasWorkspace() && (!wanted || wanted === WORKSPACE.id) }]);
  }
  // 아래 셋은 서버가 절대 부르면 안 되는 명령 — 기록만 남기고 아무 일도 하지 않는다 (로그인 파일도 그대로)
  if (verb === 'workspace' && sub === 'set') return json({ workspace_id: String(tokens[2] || '') });
  if (verb === 'auth' && (sub === 'login' || sub === 'logout')) return json({ ok: true });
  if (verb !== 'account' && verb !== 'generate') return fail(1, `Error: unknown command "${tokens.join(' ')}" for "higgsfield"`);
  if (!loggedIn()) return fail(2, NO_LOGIN);
  if (!hasWorkspace()) return fail(4, 'Error: No workspace selected.\nHint: Run: hf workspace set <workspace_id>');
  if (!workspaceKnown(scenario)) return fail(4, 'Error: Selected workspace was not found or is not available to your account.');
  if (verb === 'account' && sub === 'status') return json(ACCOUNT);
  if (verb === 'generate' && sub === 'list') {
    const rows = tokens.includes('--image') ? IMAGE_ROWS : tokens.includes('--video') ? VIDEO_ROWS : [...VIDEO_ROWS, ...IMAGE_ROWS];
    const size = Math.floor(Number(option(tokens, '--size')));
    return json(size > 0 ? rows.slice(0, size) : rows);
  }
  if (verb === 'generate' && sub === 'get') {
    const row = [...VIDEO_ROWS, ...IMAGE_ROWS].find((job) => job.id === String(tokens[2] || '').toLowerCase());
    return row ? json(row) : fail(3, 'Error: 작업을 찾을 수 없어요');
  }
  if (verb === 'generate' && sub === 'cost') return json({ credits: tokens[2] === 'gpt_image_2_6' ? 2 : 35 });
  if (verb === 'generate' && sub === 'create') return json([crypto.randomUUID()]);
  return fail(1, `Error: unknown command "${tokens.join(' ')}" for "higgsfield"`);
}

/* ---------- 로그인 파일 흉내 ---------- */
function credentialsFile() {
  const file = process.env.HIGGSFIELD_CREDENTIALS_PATH;
  if (!file || !path.isAbsolute(file)) return '';   // 변수로 받은 자리만 — 기본 자리를 짐작하지 않는다
  if (REAL_PLACE.test(file)) fatal('refusing to touch a real login location');
  return file;
}
function deleteCredentials() {
  const file = credentialsFile();
  if (file) fs.rmSync(file, { force: true });
}
function touchCredentials() {   // 진짜 CLI처럼: 잠금 파일 → 같은 폴더의 임시 파일 → 이름 바꾸기
  const file = credentialsFile();
  if (!file) return;
  let login;
  try { login = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }   // 로그인이 없으면 갱신할 것도 없다
  if (!login || typeof login !== 'object') return;
  login.expires_at = Math.floor(Date.now() / 1000) + 86400;
  fs.closeSync(fs.openSync(`${file}.lock`, 'a'));
  const temp = path.join(path.dirname(file), `credentials.${process.pid}${Date.now()}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(login), { mode: 0o600 });
  fs.renameSync(temp, file);
}
function hangForever() {
  for (;;) {
    // 부른 쪽이 죽었으면 따라 끝낸다 (시험이 중간에 죽어도 프로세스가 남지 않게).
    // POSIX: 부모 번호가 바뀐다 · Windows: 번호는 그대로라 그 프로세스가 아직 있는지 물어본다
    if (process.ppid !== PARENT) process.exit(99);
    try { process.kill(PARENT, 0); } catch (e) { if (e && e.code === 'ESRCH') process.exit(99); }
    sleep(1000);
  }
}

/* ---------- 실행 ---------- */
function run(rawArgs) {
  const at = Date.now();
  const { argv, files } = normalizeMedia(rawArgs);
  const tokens = withoutGlobalFlags(argv);
  const stdin = stdinKind();
  let scenario = null, rule = null, broken = '';
  try { scenario = loadScenario(); rule = pickRule(scenario, tokens); } catch (e) { broken = e.message; }

  const value = (name) => (process.env[name] ? process.env[name] : null);
  const record = {
    argv,
    envKeys: Object.keys(process.env).sort(),
    env: {
      HIGGSFIELD_CREDENTIALS_PATH: value('HIGGSFIELD_CREDENTIALS_PATH'), HIGGSFIELD_CONFIG_PATH: value('HIGGSFIELD_CONFIG_PATH'),
      HIGGSFIELD_WORKSPACE_ID: value('HIGGSFIELD_WORKSPACE_ID'), HOME: value('HOME'),
    },
    stdin, hasStdin: stdin === 'pipe', at, pid: process.pid, files, rule: rule ? rule.key : null,
  };
  const log = process.env.FAKE_CLI_LOG;
  if (!log) fatal('FAKE_CLI_LOG is not set — every call must be recorded (FAKE_CLI_LOG=off only when running by hand)');
  if (log !== 'off') {
    try { fs.appendFileSync(log, `${JSON.stringify(record)}\n`); }
    catch (e) { fatal(`cannot append to FAKE_CLI_LOG (${(e && e.code) || e})`); }
  }
  if (broken) fatal(broken);

  const spec = rule ? rule.spec : {};
  const base = defaultAnswer(tokens, scenario);
  let answer = base;
  if (spec.code !== undefined || spec.out !== undefined || spec.err !== undefined) {
    const code = Number.isInteger(spec.code) ? spec.code : 0;
    const out = spec.out === undefined ? (code === 0 ? base.out : '') : (typeof spec.out === 'string' ? spec.out : `${JSON.stringify(spec.out)}\n`);
    answer = { code, out, err: spec.err === undefined ? '' : String(spec.err) };
  }
  sleep(Number(spec.delayMs) || 0);
  if (spec.hang) hangForever();
  if (spec.deleteCredentials) deleteCredentials();
  if (spec.touchCredentials || spec.rewriteCredentials) touchCredentials();
  finish(answer.code, answer.out, answer.err);
}

const args = invocation();
// 인자도 없고 기록할 곳도 받지 않았다 = CLI를 부른 것이 아니다. 인자 없는 「node --test」는 test/ 아래의 .cjs·.mjs 를
// 모두 시험 파일로 여겨 「node fake-cli.cjs」로 실행한다 (npm test 는 test/*.test.mjs 만 돌리지만 손으로 그렇게 칠 수 있다)
// — 그때 97로 끝나면 시험 전체가 깨진다. 아무것도 하지 않는다
// (process.exit 도 부르지 않는다 — 시험 러너가 이 파일을 제 프로세스 안에 싣는 방식에서도 러너를 끝내지 않게).
// 인자가 하나라도 있거나 FAKE_CLI_LOG 를 받았으면 평소대로다: 기록 없는 호출은 여전히 97, 인자 없는 호출도 적는다
const idle = !!args && args.length === 0 && !process.env.FAKE_CLI_LOG;
if (args && !idle) {
  try { run(args); } catch (e) { fatal((e && e.stack) || String(e)); }
}
