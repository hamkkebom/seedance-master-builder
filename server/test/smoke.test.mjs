// 연기 시험(smoke): 씨앗 하나로 켜서 「준비 됨」까지 → /health → 통행증 없는 요청 → 통행증으로 읽기 · 만들기 → 끄기.
// 서버 한 대를 처음부터 끝까지 이어서 쓴다 (아래 시험들은 적힌 순서대로 돈다). 기대 값은 spec 에서 가져온다.
// 그 뒤의 「시험 도구」 시험들은 harness.mjs 가 맨 위에 적어 둔 대로 움직이는지 본다 (다른 시험 파일들이 그것을 믿고 쓴다).
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ALLOWED_ORIGIN, DEFAULT_LOGIN_SECONDS, FAKE_ACCOUNT, FAKE_CLI_FILE, FAKE_WORKSPACE, FORBIDDEN_COMMANDS, ISSUER_MODES,
  assertNoForbiddenCommands, commandOf, createClock, encodeSeed, forbiddenCalls, kstDay, makeCredentials, makeState, passExp, seedIdOf,
  sleep, startIssuer, startServer, waitFor, whoOf,
} from './helpers/harness.mjs';
import { FAKE, UUID_RE, generateArgv, pngBytes } from './helpers/parity-cases.mjs';

const G = ['--json', '--no-color'];
const MASKED = 'ma***@example.com';   // maskEmail('maker-team@example.com') — 앞 두 글자 + ***@도메인 (spec 4.3)
const TEXT = {   // spec 4.4 의 문장 그대로
  pass_missing: '영상을 만들려면 메이커에 비밀번호로 로그인해 주세요.',
  draining: '서버를 새로 켜는 중이에요. 1분 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.',
};
const CORS = {   // spec 4.1-2
  'access-control-allow-origin': ALLOWED_ORIGIN,
  vary: 'Origin',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-helper-token, x-request-id, x-maker-client, x-maker-account',
  'access-control-expose-headers': 'retry-after',
  'access-control-max-age': '600',
};
const CLIENT = 'smoke-client-0001';   // X-Maker-Client (spec 4.3: ^[A-Za-z0-9_-]{8,64}$)
const CLIENT_TAG = createHash('sha256').update(CLIENT).digest('hex').slice(0, 8);
const VIDEO_PROMPT = '연기 시험 — 골목길을 걷는 고양이, 저녁 노을';
const BOARD_PROMPT = '연기 시험 콘티 — 4컷: 창가, 비, 손, 미소';
const videoBody = () => ({ prompt: VIDEO_PROMPT, duration: 5, aspect_ratio: '9:16', resolution: '720p' });
const mode = (file) => statSync(file).mode & 0o777;
const pick = (headers, names) => Object.fromEntries(names.map((name) => [name, headers[name]]));

// 모든 답에 붙는 머리말 (spec 4): JSON · 저장 금지
function assertJsonHeaders(r, where) {
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8', where);
  assert.equal(r.headers['cache-control'], 'no-store', where);
}

test('연기 시험: 씨앗으로 켜서 준비 → /health → 통행증 → 읽기 · 만들기 → 끄기', { timeout: 120000 }, async (t) => {
  const server = await startServer({ login: 'seed' });
  t.after(() => server.close());
  const calls = () => server.cliCalls();
  let videoId = '';

  await t.test('씨앗으로 켜면 준비 됨: 새 로그인을 따로 확인한 뒤 제자리에 놓는다 (spec 6.5)', () => {
    assert.equal(server.app.phase(), 'ready', server.logText());
    const boot = calls();
    // --version → 새 로그인 확인(workspace list · account status) → 제자리의 로그인 확인(workspace list · account status)
    assert.deepEqual(boot.map(commandOf), ['--version', 'workspace list', 'account status', 'workspace list', 'account status']);
    assert.deepEqual(boot.map((call) => call.argv), [['--version'], ['workspace', 'list', ...G], ['account', 'status', ...G], ['workspace', 'list', ...G], ['account', 'status', ...G]]);
    // 새 로그인은 candidate 자리에서 본다 — 확인이 끝나기 전에는 쓰던 자리에 닿지 않는다
    assert.deepEqual(boot.map((call) => call.env.HIGGSFIELD_CREDENTIALS_PATH),
      [server.paths.credentials, server.paths.candidate, server.paths.candidate, server.paths.credentials, server.paths.credentials]);
    // 작업공간 변수: workspace list 에는 없고, 고른 뒤의 account status 에는 있다 (spec 6.3)
    assert.deepEqual(boot.map((call) => call.env.HIGGSFIELD_WORKSPACE_ID), [null, null, FAKE_WORKSPACE.id, null, FAKE_WORKSPACE.id]);
    for (const call of boot) {
      assert.equal(call.env.HOME, server.paths.home);
      assert.equal(call.env.HIGGSFIELD_CONFIG_PATH, server.paths.config);
      assert.equal(call.stdin, 'ignored');   // stdio: ['ignore', …]
    }
    // 파일: 씨앗이 제자리에, 가리던 파일은 없고, 기록에는 applied 한 줄
    assert.deepEqual(server.files.readLogin(), server.seed.credentials);
    assert.equal(existsSync(server.paths.candidate), false);
    assert.equal(existsSync(server.paths.previous), false);   // 쓰던 로그인이 없었으니 옛것도 없다
    const history = server.files.readSeedHistory();
    assert.equal(history.v, 1);
    assert.deepEqual(history.seeds.map((row) => [row.id, row.result]), [[server.seed.id, 'applied']]);
    if (process.platform !== 'win32') {
      assert.equal(mode(server.paths.credentials), 0o600);
      assert.equal(mode(server.paths.hf), 0o700);
      assert.equal(mode(server.paths.home), 0o700);
    }
    // 로그: 「seed applied」 한 줄. 토큰 · 이메일 전체는 어디에도 없다
    assert.equal(server.lines().filter((line) => line.msg === 'seed applied').length, 1, server.logText());
    const logged = server.logText();
    for (const secret of [server.seed.credentials.access_token, server.seed.credentials.refresh_token, FAKE_ACCOUNT]) {
      assert.ok(!logged.includes(secret), `로그에 적히면 안 되는 값이 있다: ${secret}`);
    }
  });

  await t.test('GET /health — 언제나 200, 정해진 모양 (spec 4.2). 아무것도 띄우지 않는다', async () => {
    server.resetCalls();
    // ① 플랫폼의 상태 확인: Origin 도 통행증도 없다
    const before = server.clock.now();
    let r = await server.request('GET', '/health', { origin: null, token: null });
    const after = server.clock.now();
    assert.equal(r.status, 200, r.text);
    assertJsonHeaders(r, '/health');
    assert.equal(r.headers['access-control-allow-origin'], undefined);
    assert.deepEqual(r.json, {
      ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: ['video', 'board', 'board-ref', 'song-ref', 'user-accounts', 'credits', 'happy-wan', 'ref-video', 'upload', 'ref-audio', 'board-quality', 'muse-video', 'ref-all', 'kling-video'],
      cli: true, ready: true, notice: '', problems: [], paired: false, auth: 'none', serverTime: r.json.serverTime,
    });
    assert.ok(Number.isInteger(r.json.serverTime) && r.json.serverTime >= before && r.json.serverTime <= after, `serverTime ${r.json.serverTime}`);

    // ② 메이커: 허용된 Origin + 맞는 통행증
    r = await server.request('GET', '/health');
    assert.equal(r.status, 200, r.text);
    assertJsonHeaders(r, '/health');
    assert.deepEqual(pick(r.headers, Object.keys(CORS)), CORS);
    assert.equal(r.headers['access-control-allow-private-network'], undefined);
    assert.deepEqual(r.json, {
      ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: ['video', 'board', 'board-ref', 'song-ref', 'user-accounts', 'credits', 'happy-wan', 'ref-video', 'upload', 'ref-audio', 'board-quality', 'muse-video', 'ref-all', 'kling-video'],
      cli: true, ready: true, notice: '', problems: [], paired: true, auth: 'ok', expiresAt: passExp(server.pass), serverTime: r.json.serverTime,
    });
    // 서버는 맞는 통행증을 믿기 전에, 발급처가 가짜 통행증 두 장(무작위 서명 · 빈 비밀 값 열쇠)을 거절하는지 본다 (spec 5)
    const asked = server.issuer.calls();
    assert.deepEqual(asked.filter((call) => call.signedBy !== 'real').map((call) => [call.signedBy, call.status]).sort(), [['empty', 401], ['other', 401]]);
    assert.deepEqual(server.issuer.callsFor(server.pass).map((call) => call.status), [200]);

    // ③ 통행증이 없거나 모양이 아니면 none (발급처에 묻지 않는다), 서명이 틀리면 invalid, 지났으면 expired
    server.issuer.resetCalls();
    r = await server.request('GET', '/health', { token: null });
    assert.deepEqual([r.status, r.json.auth, r.json.paired, 'expiresAt' in r.json], [200, 'none', false, false]);
    r = await server.request('GET', '/health', { token: 'ORACLE22' });   // 도우미의 짝맞춤 코드 모양
    assert.deepEqual([r.status, r.json.auth, r.json.paired, 'expiresAt' in r.json], [200, 'none', false, false]);
    assert.equal(server.issuer.calls().length, 0);
    r = await server.request('GET', '/health', { token: server.mintPass({ key: 'wrong' }) });
    assert.deepEqual([r.status, r.json.auth, r.json.paired, 'expiresAt' in r.json], [200, 'invalid', false, false]);
    r = await server.request('GET', '/health', { token: server.mintPass({ expInMs: -60_000 }) });
    assert.deepEqual([r.status, r.json.auth, r.json.paired, 'expiresAt' in r.json], [200, 'expired', false, false]);

    assert.deepEqual(calls(), [], '/health 는 프로그램을 띄우지 않는다');
  });

  await t.test('통행증 없이 막힌 길을 부르면 401 pass_missing — 프로그램도 발급처도 부르지 않는다', async () => {
    server.resetCalls();
    server.issuer.resetCalls();
    const gated = [
      ['GET', '/account'], ['GET', '/accounts'], ['GET', '/list'], ['GET', '/diag'], ['GET', '/cost?duration=5&aspect_ratio=9:16&resolution=720p'],
      ['GET', '/storyboard/list'], ['GET', '/storyboard/cost?aspect_ratio=16:9'], ['GET', `/storyboard/image?id=${FAKE.board.done}`],
      ['POST', '/generate', videoBody()], ['POST', '/storyboard', { prompt: BOARD_PROMPT, aspect_ratio: '16:9' }],
    ];
    for (const [method, path, body] of gated) {
      const r = await server.request(method, path, { token: null, body });
      assert.equal(r.status, 401, `${method} ${path} → ${r.status} ${r.text}`);
      assert.deepEqual(r.json, { error: TEXT.pass_missing, code: 'pass_missing' }, `${method} ${path}`);
      assertJsonHeaders(r, `${method} ${path}`);
      assert.equal(r.headers['access-control-allow-origin'], ALLOWED_ORIGIN);   // 메이커가 문장을 읽을 수 있어야 한다
    }
    assert.deepEqual(calls(), []);
    assert.equal(server.issuer.calls().length, 0);
  });

  await t.test('GET /account · GET /accounts — 도우미 모양 + 팀 정보 (spec 4.3)', async () => {
    server.resetCalls();
    let r = await server.request('GET', '/account');
    assert.equal(r.status, 200, r.text);
    assertJsonHeaders(r, '/account');
    assert.ok(r.json.workspace === '' || r.json.workspace === FAKE_WORKSPACE.name, `workspace: ${r.json.workspace}`);   // 어느 쪽인지는 parity.test.mjs 가 본다
    assert.deepEqual(r.json, {
      signedIn: true, plan: FAKE.plan, credits: FAKE.credits, account: MASKED, locked: true, lockedAccount: MASKED, accountOk: true,
      activeAccount: 'main', accountCount: 1, workspace: r.json.workspace, workspaceError: '',
      usedToday: 0, dailyLimit: 30, secondsToday: 0, dailySeconds: 600,
      scope: 'team', limits: { video: { used: 0, limit: 30, seconds: 0, secondsLimit: 600 }, board: { used: 0, limit: 40 } },
    });
    r = await server.request('GET', '/accounts');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, {
      items: [{ id: 'main', account: MASKED, credits: FAKE.credits, signedIn: true, ok: true, main: true, active: true }],
      active: 'main', max: 1, adding: false, addError: '',
    });
    // 읽기는 account status · workspace list 뿐이고, 고른 작업공간을 넘긴다
    for (const call of calls()) {
      assert.ok(['account status', 'workspace list'].includes(commandOf(call)), commandOf(call));
      if (commandOf(call) === 'account status') assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id);
    }
  });

  await t.test('GET /list · GET /cost — 도우미와 같은 명령, 같은 모양', async () => {
    server.resetCalls();
    let r = await server.request('GET', '/list');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.json).sort(), ['dailyLimit', 'items', 'usedToday']);
    assert.deepEqual([r.json.usedToday, r.json.dailyLimit], [0, 30]);
    assert.deepEqual(r.json.items.map((item) => item.id), FAKE.listIds);
    assert.ok(r.json.items.every((item) => !('mine' in item)), 'X-Maker-Client 가 없으면 mine 을 붙이지 않는다');
    r = await server.request('GET', '/cost?duration=5&aspect_ratio=9:16&resolution=720p');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { credits: FAKE.cost.video });
    assert.deepEqual(generateArgv(calls()), [
      ['generate', 'list', '--video', '--size', '40'],
      ['generate', 'cost', 'seedance_2_5', '--prompt=cost', '--duration=5', '--aspect_ratio=9:16', '--resolution=720p', '--generate_audio=true'],
    ]);
    for (const call of calls()) assert.deepEqual(call.argv.slice(-2), G);
  });

  await t.test('POST /generate — 한 번 만들기: 명령 · 답 · 오늘 만든 수 · 등록 · 감사 로그 (spec 7.2)', async () => {
    server.resetCalls();
    server.clearLines();
    const r = await server.request('POST', '/generate', { body: videoBody(), headers: { 'X-Maker-Client': CLIENT } });
    assert.equal(r.status, 200, r.text);
    assertJsonHeaders(r, '/generate');
    assert.deepEqual(Object.keys(r.json).sort(), ['id', 'status']);
    assert.match(r.json.id, UUID_RE);
    assert.equal(r.json.status, 'queued');
    videoId = r.json.id;

    const made = calls().filter((call) => commandOf(call) === 'generate create');
    assert.equal(made.length, 1);
    assert.deepEqual(made[0].argv, ['generate', 'create', 'seedance_2_5', `--prompt=${VIDEO_PROMPT}`, '--duration=5', '--aspect_ratio=9:16', '--resolution=720p', '--generate_audio=true', ...G]);
    assert.equal(made[0].env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id);
    assert.equal(made[0].env.HIGGSFIELD_CREDENTIALS_PATH, server.paths.credentials);
    assert.equal(made[0].stdin, 'ignored');

    // 오늘 만든 수와 작업 등록부 (spec 6.2) — 프롬프트는 어디에도 남기지 않는다
    const state = server.files.readState();
    assert.equal(state.v, 1);
    assert.equal(state.day, kstDay(server.clock.now()));
    assert.deepEqual([state.video.count, state.video.seconds, state.board.count], [1, 5, 0]);
    assert.deepEqual(Object.keys(state.jobs), [videoId]);
    assert.deepEqual([state.jobs[videoId].k, state.jobs[videoId].c], ['video', CLIENT_TAG]);
    assert.ok(!JSON.stringify(state).includes('골목길'));
    if (process.platform !== 'win32') assert.equal(mode(server.paths.state), 0o600);

    // 감사 로그 한 줄 — 누가(통행증의 앞 8글자) 무엇을. 프롬프트는 없다
    const audit = server.lines().filter((line) => line.msg === 'create');
    assert.equal(audit.length, 1, server.logText());
    assert.deepEqual(pick(audit[0], ['kind', 'model', 'seconds', 'resolution', 'draft', 'fromDraft', 'refs', 'job', 'who', 'client']),
      { kind: 'video', model: 'seedance_2_5', seconds: 5, resolution: '720p', draft: false, fromDraft: false, refs: 0, job: videoId, who: whoOf(server.pass), client: CLIENT_TAG });
    assert.ok(!server.logText().includes('골목길'), '로그에 프롬프트가 있다');
    assert.ok(!server.logText().includes(server.pass), '로그에 통행증이 있다');

    // 수는 바로 보인다 (CLI 쪽 답은 기억해 두어도 수는 늘 새로 읽는다)
    const account = await server.request('GET', '/account');
    assert.deepEqual([account.json.usedToday, account.json.secondsToday, account.json.limits.video.used, account.json.limits.video.seconds], [1, 5, 1, 5]);
  });

  await t.test('POST /storyboard · GET /storyboard/list — 만든 콘티만 목록에 나온다 (spec 7.4)', async () => {
    // 만든 콘티가 없으면 프로그램을 띄우지 않고 빈 목록
    server.resetCalls();
    let r = await server.request('GET', '/storyboard/list');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { items: [], usedToday: 0, dailyLimit: 40 });
    assert.deepEqual(calls(), []);

    // 가짜 CLI 가 목록에 있는 번호로 답하게 한다 → 등록된 콘티가 목록에 보인다
    server.setScenario({ 'generate create': { out: [FAKE.board.done] } });
    server.clearLines();
    r = await server.request('POST', '/storyboard', { body: { prompt: BOARD_PROMPT, aspect_ratio: '16:9' } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { id: FAKE.board.done, status: 'queued' });
    assert.deepEqual(generateArgv(calls()), [['generate', 'create', 'gpt_image_2_6', `--prompt=${BOARD_PROMPT}`, '--aspect_ratio=16:9', '--quality=high', '--resolution=2k']]);
    const state = server.files.readState();
    assert.deepEqual([state.board.count, state.video.count], [1, 1]);
    assert.equal(state.jobs[FAKE.board.done].k, 'board');
    assert.deepEqual(server.lines().filter((line) => line.msg === 'create').map((line) => [line.kind, line.job, line.who]), [['board', FAKE.board.done, whoOf(server.pass)]]);

    server.setScenario({});
    server.resetCalls();
    r = await server.request('GET', '/storyboard/list');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, {
      items: [{   // 도우미의 toBoard() 모양 그대로 (oracle.test.mjs 가 도우미에 물어 확인한 값)
        id: FAKE.board.done, created_at: '2026-12-02T09:30:12.640000Z', status: 'completed', aspect_ratio: '16:9', prompt: '콘티 4컷: 창가의 찻잔, 비, 손, 미소.',
        image_url: `https://cdn.example.invalid/images/${FAKE.board.done}.png`, thumb_url: `https://cdn.example.invalid/images/${FAKE.board.done}_min.webp`,
      }],
      usedToday: 1, dailyLimit: 40,
    });
    assert.deepEqual(generateArgv(calls()), [['generate', 'list', '--image', '--size', '60']]);
  });

  await t.test('GET /diag — 관리자용 진단: 정해진 항목이 있고 비밀 값은 없다 (spec 4.3)', async () => {
    const r = await server.request('GET', '/diag');
    assert.equal(r.status, 200, r.text);
    const d = r.json;
    assert.equal(d.phase, 'ready');
    assert.deepEqual(d.problems, []);
    assert.deepEqual([d.cli.found, d.cli.expected], [true, '1.1.20']);
    assert.ok(String(d.cli.version).includes('1.1.20'), `cli.version: ${d.cli.version}`);
    assert.deepEqual(d.volume, { ok: true, path: server.dataDir });
    assert.equal(d.login.file, true);
    const wholeMin = DEFAULT_LOGIN_SECONDS / 60;   // 시험 도구가 만든 씨앗의 남은 시간
    assert.ok(d.login.expiresInMin > wholeMin - 5 && d.login.expiresInMin <= wholeMin, `expiresInMin: ${d.login.expiresInMin}`);
    assert.equal(typeof d.login.lastOkAt, 'number');
    assert.equal(d.login.account, MASKED);
    assert.deepEqual(d.login.workspace, { name: FAKE_WORKSPACE.name, id: FAKE_WORKSPACE.id });
    assert.equal('workspaces' in d, false);   // 작업공간 문제가 있을 때만
    assert.equal(d.auth.selfTest, 'ok');
    assert.equal(typeof d.auth.lastIssuerOkAt, 'number');
    assert.deepEqual(pick(d.limits, ['videos', 'seconds', 'boards']), { videos: 30, seconds: 600, boards: 40 });
    assert.deepEqual([d.usage.video.count, d.usage.video.seconds, d.usage.board.count], [1, 5, 1]);
    assert.deepEqual(d.queue, { running: 0, waiting: 0 });
    assert.equal(d.paused, false);
    assert.ok(Number.isFinite(d.uptimeSec) && d.uptimeSec >= 0);
    assert.equal(d.node, process.version);
    for (const key of ['phase', 'problems', 'cli', 'volume', 'login', 'auth', 'limits', 'usage', 'queue', 'paused', 'uptimeSec', 'node']) assert.ok(key in d, `/diag 에 ${key} 가 없다`);
    // 토큰 · 이메일 전체 · 통행증 · 프롬프트는 없다
    for (const secret of [server.seed.credentials.access_token, server.seed.credentials.refresh_token, FAKE_ACCOUNT, server.pass, '골목길', '4컷']) {
      assert.ok(!r.text.includes(secret), `/diag 에 있으면 안 되는 값: ${secret}`);
    }
  });

  await t.test('stop() — 끄는 중: 새 만들기는 503 draining, /health 는 그래도 200', async () => {
    server.resetCalls();
    await server.app.stop({ drainMs: 2000 });
    assert.equal(server.app.phase(), 'draining');
    let r = await server.request('GET', '/health', { origin: null, token: null });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.ok, r.json.ready, r.json.notice], [true, false, TEXT.draining]);
    assert.ok(r.json.problems.includes('draining'), JSON.stringify(r.json.problems));
    r = await server.request('POST', '/generate', { body: { ...videoBody(), prompt: `${VIDEO_PROMPT} (끄는 중)` } });
    assert.equal(r.status, 503, r.text);
    assert.deepEqual(r.json, { error: TEXT.draining, code: 'draining' });
    assert.equal(r.headers['retry-after'], '60');
    assert.deepEqual(calls(), [], '끄는 중에는 프로그램을 띄우지 않는다');
    await server.app.stop({ drainMs: 0 });   // 두 번 불러도 된다

    // 처음부터 끝까지 로그인 · 로그아웃 · 작업공간 바꾸기를 한 번도 부르지 않았다 (close() 도 다시 본다)
    const all = server.allCliCalls();
    assertNoForbiddenCommands(all, 'smoke');
    assert.ok(all.length >= 8, `기록된 호출이 너무 적다: ${all.length}`);
    assert.equal(all.filter((call) => commandOf(call) === 'generate create').length, 2);
  });
});

/* ====================================================================================================================
 * 시험 도구(harness.mjs) 확인 — 맨 위에 적어 둔 대로 움직이는가. 서버 쪽 기대 값은 여기서도 spec 에서 가져온다.
 * ==================================================================================================================== */
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const INVALID = { ok: false, reason: 'invalid' };   // spec 8: 틀린 통행증에 대한 답 (401 + 이 표식)
const SESSION = '/functions/v1/seedance-maker/session';
const EMPTY_LIST = '/storyboard/list';   // 만든 콘티가 없으면 프로그램을 띄우지 않는 길 — 통행증 확인만 볼 때 쓴다
const quickVideo = (prompt) => ({ prompt, duration: 5, aspect_ratio: '9:16', resolution: '720p' });

// 발급처에 직접 묻는다 (서버가 하는 것과 같은 요청). 연결이 안 되거나 timeoutMs 안에 답이 없으면 status 'X'
function askIssuer(issuer, token, { path: route = '/session', method = 'GET', timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    const started = performance.now();
    const url = new URL(issuer.url + route);
    let timer = null;
    const finish = (value) => { clearTimeout(timer); resolve({ ...value, ms: performance.now() - started }); };
    const gone = () => finish({ status: 'X', json: null, text: '', headers: {} });
    const req = http.request({ host: url.hostname, port: url.port, path: url.pathname, method, agent: false, headers: token ? { authorization: `Bearer ${token}` } : {} }, (res) => {
      const parts = [];
      res.on('data', (chunk) => parts.push(chunk));
      res.on('error', gone);
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* JSON 이 아닌 답 */ }
        finish({ status: res.statusCode, json, text, headers: res.headers });
      });
    });
    timer = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs);   // 연결을 기다리는 동안에도 듣는 기한
    req.on('error', gone);
    req.end();
  });
}

test('시험 도구 — 가짜 발급처: spec 8 대로 답하고, 방식마다 적어 둔 대로 답한다', { timeout: 60000 }, async (t) => {
  const clock = createClock();
  const issuer = await startIssuer({ now: clock.now, slowMs: 150 });
  t.after(() => issuer.close());
  assert.equal(issuer.url, `http://127.0.0.1:${issuer.port}/functions/v1/seedance-maker`);
  assert.ok(Number.isInteger(issuer.port) && issuer.port > 0);
  const real = issuer.mintPass();
  const wrong = issuer.mintPass({ key: 'wrong' });
  const empty = issuer.mintPass({ key: 'empty' });
  const accepted = (token, fields = {}) => ({ ok: true, app: 'seedance-maker', expiresAt: passExp(token), ...fields });

  await t.test("통행증 만들기: 모양 · 만료 · 열쇠 ('real' | 'empty' | 'wrong' | Buffer) · 겹치지 않음", () => {
    for (const pass of [real, wrong, empty]) assert.match(pass, /^mk1\.\d{13}\.[0-9a-f]{64}$/);
    assert.ok(Math.abs(passExp(real) - (clock.now() + 3_600_000)) < 5000);
    const emptyKey = createHash('sha256').update('seedance-maker||').digest();   // 누구나 계산할 수 있는 열쇠 (spec 5 · 8)
    assert.deepEqual(issuer.keys.empty, emptyKey);
    assert.equal(empty.split('.')[2], createHmac('sha256', emptyKey).update(String(passExp(empty))).digest('hex'));
    assert.equal(real.split('.')[2], createHmac('sha256', issuer.keys.real).update(String(passExp(real))).digest('hex'));
    assert.notDeepEqual(issuer.keys.real, emptyKey);
    assert.notEqual(wrong.split('.')[2], createHmac('sha256', issuer.keys.real).update(String(passExp(wrong))).digest('hex'));
    const own = Buffer.alloc(32, 7);
    const custom = issuer.mintPass({ key: own, exp: 1_800_000_000_000 });
    assert.equal(custom, `mk1.1800000000000.${createHmac('sha256', own).update('1800000000000').digest('hex')}`);
    assert.ok(passExp(issuer.mintPass({ expInMs: -60_000 })) < clock.now());
    assert.equal(new Set(Array.from({ length: 50 }, () => issuer.mintPass())).size, 50);
    assert.throws(() => issuer.mintPass({ key: 'nope' }), TypeError);
  });

  await t.test("'ok' — 맞으면 200 { ok, app, expiresAt }, 아니면 401 { ok:false, reason:'invalid' }, 늘 no-store", async () => {
    let r = await askIssuer(issuer, real);
    assert.deepEqual([r.status, r.json], [200, accepted(real)]);
    assert.deepEqual([r.headers['content-type'], r.headers['cache-control']], ['application/json; charset=utf-8', 'no-store']);
    for (const token of [wrong, empty, issuer.mintPass({ expInMs: -1000 }), '', 'ORACLE22', 'mk1.123.abc', `mk1.${passExp(real)}.`]) {
      r = await askIssuer(issuer, token);
      assert.deepEqual([r.status, r.json, r.headers['cache-control']], [401, INVALID, 'no-store'], `통행증: ${token.slice(0, 20)}`);
    }
    assert.equal((await askIssuer(issuer, real, { method: 'POST' })).status, 404);
    assert.equal((await askIssuer(issuer, real, { path: '/health' })).status, 404);
  });

  await t.test('방식마다: 맞는 통행증 · 서명이 틀린 통행증 · 빈 열쇠 통행증에 대한 답', async () => {
    const table = {   // 'X' = 연결이 안 되거나 답이 없다
      ok: [200, 401, 401], down: ['X', 'X', 'X'], error500: [500, 500, 500], slow: [200, 401, 401], hang: ['X', 'X', 'X'],
      html: [200, 200, 200], 'no-ok': [200, 200, 200], 'wrong-expires': [200, 401, 401], 'wrong-app': [200, 401, 401], redirect: [307, 307, 307],
      'accepts-everything': [200, 200, 200], 'accepts-empty-key': [401, 401, 200], 'refuse-all': [401, 401, 401],
      'not-configured': [503, 503, 503], 'unmarked-401': [401, 401, 401], 'not-found': [404, 404, 404],
    };
    assert.deepEqual(Object.keys(table).sort(), [...ISSUER_MODES].sort());
    const seen = {};
    for (const mode of ISSUER_MODES) {
      await issuer.setMode(mode);
      assert.equal(issuer.mode(), mode);
      const timeoutMs = mode === 'hang' || mode === 'down' ? 300 : 2000;
      const answers = await Promise.all([real, wrong, empty].map((token) => askIssuer(issuer, token, { timeoutMs })));
      assert.deepEqual(answers.map((r) => r.status), table[mode], mode);
      seen[mode] = answers;
    }
    assert.deepEqual(seen.ok[0].json, accepted(real));
    assert.ok(seen.slow.every((r) => r.ms >= 140), `'slow' 는 slowMs 뒤에 답한다: ${seen.slow.map((r) => Math.round(r.ms))}`);
    assert.deepEqual(seen.slow.map((r) => r.json), [accepted(real), INVALID, INVALID]);
    assert.ok(seen.error500.every((r) => r.json && !('ok' in r.json)));
    assert.ok(seen.html.every((r) => r.json === null && /^text\/html/.test(r.headers['content-type'])));
    assert.ok(seen['no-ok'].every((r) => r.json && !('ok' in r.json) && r.json.app === 'seedance-maker'));
    assert.deepEqual(seen['wrong-expires'].map((r) => r.json), [accepted(real, { expiresAt: passExp(real) + 1000 }), INVALID, INVALID]);
    assert.deepEqual(seen['wrong-app'].map((r) => r.json), [accepted(real, { app: 'another-app' }), INVALID, INVALID]);
    assert.deepEqual(seen['accepts-everything'].map((r) => r.json), [accepted(real), accepted(wrong), accepted(empty)]);
    assert.deepEqual(seen['accepts-empty-key'].map((r) => r.json), [INVALID, INVALID, accepted(empty)]);
    assert.deepEqual(seen['refuse-all'].map((r) => r.json), [INVALID, INVALID, INVALID]);
    assert.ok(seen['not-configured'].every((r) => r.json.ok === false && r.json.reason === 'not_configured'));
    assert.ok(seen['unmarked-401'].every((r) => r.json && !('ok' in r.json) && !('reason' in r.json)));
    const moved = new URL(seen.redirect[0].headers.location);   // 따라가는 서버는 속는다
    assert.equal(moved.pathname, `${SESSION}-moved`);
    assert.deepEqual((await askIssuer(issuer, real, { path: '/session-moved' })).json, accepted(real));
    await assert.rejects(issuer.setMode('no-such-mode'), TypeError);
    const url = issuer.url;   // 'down' 을 다녀와도 같은 주소에서 다시 답한다
    await issuer.setMode('down');
    await issuer.setMode('ok');
    assert.equal(issuer.url, url);
    assert.equal((await askIssuer(issuer, real)).status, 200);
    await issuer.setMode('slow', { slowMs: 30 });   // slowMs 는 setMode 로도 바꾼다
    assert.ok((await askIssuer(issuer, real)).ms < 140);
    await issuer.setMode('ok');
  });

  await t.test('calls() — 온 요청을 적어 둔다 (통행증 자체는 적지 않는다) · 시계 · 열쇠 바꾸기', async () => {
    issuer.resetCalls();
    for (const token of [real, wrong, empty, 'hello']) await askIssuer(issuer, token);
    const calls = issuer.calls();
    assert.deepEqual(calls.map((call) => [call.signedBy, call.status, call.mode, call.method, call.path]), [
      ['real', 200, 'ok', 'GET', SESSION], ['other', 401, 'ok', 'GET', SESSION], ['empty', 401, 'ok', 'GET', SESSION], ['', 401, 'ok', 'GET', SESSION],
    ]);
    assert.deepEqual(calls.map((call) => call.pass), [real, wrong, empty, 'hello'].map((token) => sha256(token).slice(0, 16)));
    assert.deepEqual(calls.map((call) => call.exp), [passExp(real), passExp(wrong), passExp(empty), null]);
    assert.ok(calls.every((call) => Number.isInteger(call.at)));
    assert.ok(!JSON.stringify(calls).includes(real.split('.')[2]), '기록에 통행증의 서명이 있다');
    assert.deepEqual(issuer.callsFor(real).map((call) => call.status), [200]);
    issuer.resetCalls();
    assert.deepEqual(issuer.calls(), []);
    const short = issuer.mintPass({ expInMs: 60_000 });   // 지났는지는 발급처의 시계(now)로 본다
    assert.equal((await askIssuer(issuer, short)).status, 200);
    clock.advance(61_000);
    assert.deepEqual((await askIssuer(issuer, short)).json, INVALID);
    const before = issuer.keys.real;   // 열쇠를 바꾸면 이미 내준 통행증은 틀린 것이 된다
    issuer.rotateKey();
    assert.notDeepEqual(issuer.keys.real, before);
    assert.deepEqual((await askIssuer(issuer, real)).json, INVALID);
    const fresh = issuer.mintPass();
    assert.deepEqual((await askIssuer(issuer, fresh)).json, accepted(fresh));
    await issuer.close();
    await issuer.close();   // 두 번 불러도 된다
    assert.equal((await askIssuer(issuer, fresh, { timeoutMs: 300 })).status, 'X');
  });
});

test('시험 도구 — 시계 · 자료 만들기 · 금지 명령 확인', () => {
  const clock = createClock();
  assert.ok(Math.abs(clock.now() - Date.now()) < 100);
  assert.equal(clock.frozen, false);
  const { now } = clock;   // this 없이 불러도 된다
  clock.advance(3_600_000);
  assert.ok(Math.abs(now() - (Date.now() + 3_600_000)) < 100);
  clock.set(Date.UTC(2026, 11, 3, 14, 59, 50));   // 한국 시각 12월 3일 23:59:50
  assert.ok(now() >= Date.UTC(2026, 11, 3, 14, 59, 50) && now() < Date.UTC(2026, 11, 3, 14, 59, 55));
  assert.equal(kstDay(now()), '2026-12-03');
  assert.equal(kstDay(clock.advance(10_000)), '2026-12-04');
  const stopped = clock.freeze();
  assert.deepEqual([clock.frozen, now(), clock.advance(500), now(), clock.advance(-500)], [true, stopped, stopped + 500, stopped + 500, stopped]);
  assert.equal(clock.freeze(), stopped);   // 이미 멈춰 있으면 그대로
  assert.equal(clock.set(1_800_000_000_000), 1_800_000_000_000);
  clock.resume();
  assert.equal(clock.frozen, false);
  assert.ok(now() >= 1_800_000_000_000 && now() < 1_800_000_005_000);
  const fixed = createClock({ startAt: 1_764_800_000_000, frozen: true });
  assert.deepEqual([fixed.now(), fixed.frozen], [1_764_800_000_000, true]);
  const moving = createClock({ startAt: 1_764_800_000_000 });
  assert.ok(moving.now() >= 1_764_800_000_000 && moving.now() < 1_764_800_005_000 && !moving.frozen);
  assert.deepEqual([kstDay(Date.UTC(2026, 11, 3, 14, 59, 59, 999)), kstDay(Date.UTC(2026, 11, 3, 15, 0, 0))], ['2026-12-03', '2026-12-04']);

  const credentials = makeCredentials({ tag: 'unit', expiresInSec: 600, now: fixed.now });
  assert.deepEqual(credentials, { access_token: 'fake-access-unit', auth_version: 2, expires_at: 1_764_800_600, refresh_token: 'fake-refresh-unit', scope: 'openid', token_type: 'Bearer' });
  assert.equal(makeCredentials({ now: fixed.now }).expires_at, 1_764_800_000 + DEFAULT_LOGIN_SECONDS);
  assert.equal(DEFAULT_LOGIN_SECONDS, 30 * 86400);
  const raw = encodeSeed(credentials);
  const encoded = encodeSeed(credentials, { base64: true });
  assert.deepEqual(JSON.parse(raw), credentials);
  assert.deepEqual(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')), credentials);
  assert.match(encoded, /^[A-Za-z0-9+/=]+$/);
  assert.deepEqual([seedIdOf(credentials), seedIdOf(raw), seedIdOf(encoded)], Array(3).fill(sha256('fake-refresh-unit')));   // refresh_token 값의 sha256 (spec 6.5)

  assert.deepEqual(makeState({}, { now: fixed.now }), { v: 1, day: kstDay(1_764_800_000_000), video: { count: 0, seconds: 0, credits: 0 }, board: { count: 0, credits: 0 }, jobs: {} });
  assert.deepEqual(makeState({ day: '2026-01-02', video: { count: 3 }, board: { credits: 4 }, jobs: { x: { k: 'video', at: 1, c: '' } } }),
    { v: 1, day: '2026-01-02', video: { count: 3, seconds: 0, credits: 0 }, board: { count: 0, credits: 4 }, jobs: { x: { k: 'video', at: 1, c: '' } } });

  const pass = `mk1.1764800000000.${'a'.repeat(64)}`;
  assert.deepEqual([passExp(pass), passExp('ORACLE22'), passExp(''), passExp(undefined)], [1_764_800_000_000, null, null, null]);
  assert.equal(whoOf(pass), sha256(pass).slice(0, 8));
  const record = (...argv) => ({ argv });
  assert.deepEqual([
    commandOf(record('generate', 'create', 'seedance_2_5', '--prompt=x', '--json', '--no-color')), commandOf(record('--version')),
    commandOf(record('account', 'status', '--json', '--no-color')), commandOf(['workspace', 'list', '--json', '--no-color']), commandOf({}),
  ], ['generate create', '--version', 'account status', 'workspace list', '']);
  assert.deepEqual(FORBIDDEN_COMMANDS, ['auth login', 'auth logout', 'workspace set']);
  const harmless = [record('--version'), record('workspace', 'list', '--json', '--no-color'), record('account', 'status', '--json', '--no-color'), record('generate', 'create', 'm', '--prompt=auth logout')];
  assert.deepEqual(forbiddenCalls(harmless), []);
  assert.doesNotThrow(() => assertNoForbiddenCommands(harmless));
  for (const banned of [record('auth', 'login', '--json', '--no-color'), record('auth', 'logout'), record('workspace', 'set', FAKE_WORKSPACE.id, '--json', '--no-color')]) {
    assert.deepEqual(forbiddenCalls([...harmless, banned]), [banned]);
    assert.throws(() => assertNoForbiddenCommands([...harmless, banned], '시험'), /불러서는 안 되는 명령/);
  }
});

test('시험 도구 — waitFor · sleep', async () => {
  const began = performance.now();
  await sleep(30);
  assert.ok(performance.now() - began >= 25, `sleep(30) 이 ${performance.now() - began}ms 만에 끝났다`);
  let n = 0;
  assert.equal(await waitFor(() => { n += 1; return n >= 3 ? `${n}번째` : null; }, { intervalMs: 5 }), '3번째');
  assert.equal(await waitFor(async () => 7), 7);
  await assert.rejects(waitFor(() => false, { timeoutMs: 60, intervalMs: 10, message: '끝내 오지 않았다' }), { name: 'AssertionError', message: '끝내 오지 않았다' });
  await assert.rejects(waitFor(() => 0, { timeoutMs: 30, intervalMs: 10, message: () => `만든 글 ${n}` }), { message: `만든 글 ${n}` });
});

// 아래 시험들은 서로 다른 서버를 쓰므로 한꺼번에 돌린다 (서버 하나가 켜지는 데 가짜 CLI 세 번 = 0.5초쯤)
test('시험 도구 — 서버와 함께: 미리 넣기 · 시계 · 다시 켜기 · 요청 선택 · 닫기', { concurrency: true, timeout: 120000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => { running.push(t.test(name, fn)); };

  sub('미리 넣은 오늘 수가 보이고, 다시 켜도 남고, 한국 자정이 지나면 0 (spec 6.2)', async () => {
    const clock = createClock({ startAt: Date.UTC(2026, 11, 3, 14, 55, 0) });   // 한국 시각 12월 3일 23:55
    const server = await startServer({ clock, state: { video: { count: 3, seconds: 20 }, board: { count: 2 } }, limits: { videos: 5 } });
    try {
      assert.equal(server.clock, clock);
      const counts = async () => {
        const r = await server.request('GET', '/account');
        assert.equal(r.status, 200, r.text);
        return [r.json.usedToday, r.json.secondsToday, r.json.limits.board.used, r.json.dailyLimit, r.json.dailySeconds];
      };
      assert.deepEqual(await counts(), [3, 20, 2, 5, 600]);
      const before = { dataDir: server.dataDir, app: server.app, lines: server.lines().length };
      assert.equal(await server.restart({ limits: { seconds: 100 } }), server);   // 설정은 이전 것에 합친다: videos 5 는 그대로
      assert.equal(server.app.phase(), 'ready', server.logText());
      assert.notEqual(server.app, before.app);
      assert.equal(server.dataDir, before.dataDir);
      assert.equal(server.baseUrl, `http://127.0.0.1:${server.port}`);
      assert.equal(server.httpServer.address().port, server.port);
      assert.deepEqual([server.config.limits.videos, server.config.limits.seconds, server.config.limits.boards], [5, 100, 40]);
      assert.ok(server.lines().length > before.lines, '로그는 다시 켜도 이어서 모은다');
      assert.deepEqual(await counts(), [3, 20, 2, 5, 100]);
      assert.equal(kstDay(clock.now()), '2026-12-03');
      clock.advance(6 * 60_000);
      assert.equal(kstDay(clock.now()), '2026-12-04');
      assert.deepEqual(await counts(), [0, 0, 0, 5, 100]);
    } finally { await server.close(); }
    assert.equal(existsSync(server.root), false);
    await server.close();   // 두 번 불러도 된다
  });

  sub('start: false → 자료를 넣고 → start()', async () => {
    const server = await startServer({ start: false, login: 'none' });
    try {
      assert.equal(server.app.phase(), 'starting');
      let r = await server.request('GET', '/health', { token: null });
      assert.deepEqual([r.status, r.json.ready, r.json.problems], [200, false, ['not_ready']]);
      assert.deepEqual(server.cliCalls(), []);
      assert.equal(server.files.readLogin(), null);
      assert.equal(server.files.readState(), null);
      server.files.writeLogin({ tag: 'first' });
      server.files.removeLogin();
      assert.equal(server.files.readLogin(), null);
      const written = server.files.writeLogin({ tag: 'late', expiresInSec: 7200 });
      assert.deepEqual(server.files.readLogin(), written);
      assert.equal(written.refresh_token, 'fake-refresh-late');
      assert.ok(Math.abs(written.expires_at - (server.clock.now() / 1000 + 7200)) < 5, `expires_at: ${written.expires_at}`);
      server.files.writeState('{ 깨진 파일');   // 읽지 못하면 .bak 에서 읽는다 (spec 6.2)
      server.files.writeStateBak({ video: { count: 7, seconds: 35 } });
      assert.equal(server.files.readState(), null);
      const bak = JSON.parse(readFileSync(server.paths.stateBak, 'utf8'));
      assert.deepEqual([bak.v, bak.day, bak.video, bak.board], [1, kstDay(server.clock.now()), { count: 7, seconds: 35, credits: 0 }, { count: 0, credits: 0 }]);
      assert.equal(await server.start(), server);
      assert.equal(server.app.phase(), 'ready', server.logText());
      r = await server.request('GET', '/account');
      assert.deepEqual([r.status, r.json.usedToday, r.json.secondsToday], [200, 7, 35]);
      assert.deepEqual(server.cliCommands().slice(0, 1), ['--version']);
    } finally { await server.close(); }
  });

  sub('login · volume · state 선택 (spec 6.2 · 6.5 · T5): 로그인 없음 → hf_login, 볼륨 없음 → no_volume, 깨진 상태 → state', async () => {
    const look = async (options) => {
      const server = await startServer(options);
      try {
        const health = await server.request('GET', '/health', { token: null });
        const list = await server.request('GET', '/list');
        return { phase: server.app.phase(), problems: health.json.problems, status: list.status, code: list.json && list.json.code, commands: server.cliCommands(), dataDir: existsSync(server.dataDir), config: server.config };
      } finally { await server.close(); }
    };
    const [noLogin, missing, elsewhere, mounted, parent, broken] = await Promise.all([
      look({ login: 'none' }), look({ volume: 'missing' }), look({ volume: 'elsewhere' }), look({ volume: 'mounted' }), look({ volume: 'parent' }),
      look({ state: '{ 깨진 파일', stateBak: '이것도 깨졌다' }),
    ]);
    assert.deepEqual([noLogin.phase, noLogin.problems, noLogin.status, noLogin.code], ['degraded', ['hf_login'], 503, 'hf_login']);
    assert.ok(!noLogin.commands.includes('generate list'));
    assert.deepEqual([missing.phase, missing.problems, missing.status, missing.code, missing.commands, missing.dataDir], ['degraded', ['no_volume'], 503, 'no_volume', [], false]);
    assert.deepEqual([missing.config.allowEphemeral, missing.config.volumeMountPath], [false, '']);
    assert.deepEqual([elsewhere.problems, elsewhere.status, elsewhere.code, elsewhere.commands], [['no_volume'], 503, 'no_volume', []]);
    for (const [volume, seen] of [['mounted', mounted], ['parent', parent]]) {
      assert.deepEqual([seen.phase, seen.problems, seen.status, seen.config.allowEphemeral], ['ready', [], 200, false], volume);
    }
    assert.deepEqual([broken.phase, broken.problems, broken.status, broken.code, broken.commands], ['degraded', ['state'], 503, 'state', []]);
    // 잘못 쓴 선택은 띄우기 전에 던진다. start: false — 시험 도구가 고장 나 던지지 않더라도 아무것도 띄우지 않고, 뜬 서버는 닫는다
    const mustRefuse = async (options, expected, label) => {
      let made = null;
      try { await assert.rejects(startServer({ start: false, ...options }).then((server) => { made = server; }), expected, label); }
      finally { if (made) await made.close({ checkCommands: false }); }
    };
    await mustRefuse({ noSuchOption: 1 }, TypeError, 'noSuchOption');
    await mustRefuse({ volume: 'nope' }, TypeError, 'volume');
    await mustRefuse({ login: 'nope' }, TypeError, 'login');
    await mustRefuse({ seed: true, seedSecret: 'x' }, TypeError, 'seed + seedSecret');
    // 진짜 Higgsfield 프로그램처럼 보이는 command (이름만 본다 — 여기 적은 길은 어디에도 없는 것이다)
    for (const command of [path.join(tmpdir(), 'seedance-no-such-folder', 'hf.exe'), 'C:\\no-such-folder\\HF.EXE', '/no-such-folder/higgsfield', 'higgsfield.cmd', 'hf',
      'C:\\no-such-folder\\node_modules\\@higgsfield\\cli\\vendor\\tool.exe']) {
      await mustRefuse({ cli: { command } }, /진짜 Higgsfield 프로그램/, command);
    }
    await mustRefuse({ cli: { prefixArgs: ['/no-such-folder/node_modules/@higgsfield/cli/run.js'] } }, /진짜 Higgsfield 프로그램/, 'prefixArgs');
  });

  sub('씨앗 선택: 파일 + 씨앗 → 새 로그인이 들어가고 옛것은 prev 로, 다시 켜면 그대로, 새 씨앗이면 바뀐다 (spec 6.5)', async () => {
    const server = await startServer({ login: { tag: 'old' }, seed: { tag: 'new', base64: true } });
    try {
      assert.equal(server.app.phase(), 'ready', server.logText());
      assert.equal(server.config.seedSecret, server.seed.secret);
      assert.deepEqual(JSON.parse(Buffer.from(server.seed.secret, 'base64').toString('utf8')), server.seed.credentials);
      assert.equal(server.seed.id, sha256('fake-refresh-new'));
      assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-new');
      assert.equal(JSON.parse(readFileSync(server.paths.previous, 'utf8')).refresh_token, 'fake-refresh-old');
      assert.deepEqual(server.files.readSeedHistory().seeds.map((row) => [row.id, row.result]), [[server.seed.id, 'applied']]);
      await server.restart();   // 같은 씨앗 변수 그대로
      assert.equal(server.app.phase(), 'ready', server.logText());
      assert.equal(server.files.readSeedHistory().seeds.length, 1);
      assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-new');
      await server.restart({ seed: { tag: 'third' } });
      assert.equal(server.seed.id, sha256('fake-refresh-third'));
      assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-third');
      assert.deepEqual(server.files.readSeedHistory().seeds.map((row) => row.result), ['applied', 'applied']);
      await server.restart({ seed: false });
      assert.deepEqual([server.seed, server.config.seedSecret, server.app.phase()], [null, '', 'ready']);
    } finally { await server.close(); }
    const broken = await startServer({ login: 'none', seed: { raw: '이것은 씨앗이 아니다' } });
    try {
      assert.deepEqual([broken.config.seedSecret, broken.seed.id, broken.seed.credentials, broken.app.phase()], ['이것은 씨앗이 아니다', null, null, 'degraded']);
    } finally { await broken.close(); }
    const history = [{ id: 'a'.repeat(64), at: 1_764_800_000_000, result: 'applied' }];   // seedHistory 미리 넣기 — 줄 배열은 { v:1, seeds } 로 쓴다
    const seeded = await startServer({ start: false, seedHistory: history });
    try { assert.deepEqual(seeded.files.readSeedHistory(), { v: 1, seeds: history }); } finally { await seeded.close(); }
  });

  sub('request 선택: token · origin · headers · rawBody · chunked · end · signal · onRequest · ip', async () => {
    const server = await startServer();
    try {
      let r = await server.request('GET', EMPTY_LIST);
      assert.deepEqual([r.status, r.json.items], [200, []]);
      assert.ok(r.ms >= 0 && typeof r.text === 'string' && r.headers['content-type'].startsWith('application/json'));
      for (const options of [{ token: null }, { token: '' }, { headers: { 'X-Helper-Token': null } }]) {
        r = await server.request('GET', EMPTY_LIST, options);
        assert.deepEqual([r.status, r.json.code], [401, 'pass_missing'], JSON.stringify(options));
      }
      for (const origin of [null, '', 'https://evil.example.com']) {   // spec 4.1-2
        r = await server.request('GET', EMPTY_LIST, { origin });
        assert.deepEqual([r.status, r.json.code, r.headers['access-control-allow-origin']], [403, 'origin', undefined], String(origin));
      }
      r = await server.request('GET', EMPTY_LIST, { headers: { Origin: null } });
      assert.equal(r.status, 403);
      r = await server.request('GET', '/health', { token: null, origin: null });
      assert.equal(r.status, 200);
      let sent = null;   // 실제로 보낸 요청: 길이 머리말 · 조각 보내기 · 본문을 끝냈는가 (onRequest 로 들여다본다)
      const peek = (req) => { sent = { length: req.getHeader('content-length'), encoding: req.getHeader('transfer-encoding'), ended: req.writableEnded }; };
      r = await server.request('POST', '/generate', { rawBody: '', onRequest: peek });   // 빈 본문도 본문이다 (Content-Length: 0) — spec 7.1
      assert.deepEqual([r.status, r.json], [400, { error: '요청 본문이 JSON이 아니거나 너무 큽니다.', code: 'bad_input' }]);
      assert.deepEqual(sent, { length: '0', encoding: undefined, ended: true });
      r = await server.request('POST', '/generate', { rawBody: Buffer.from('{"prompt": "깨진 본문", ') });
      assert.deepEqual([r.status, r.json.code], [400, 'bad_input']);
      const asText = JSON.stringify(quickVideo('시험 도구 확인 — 글 그대로 보낸 본문'));
      r = await server.request('POST', '/generate', { rawBody: asText, onRequest: peek });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(sent, { length: String(Buffer.byteLength(asText)), encoding: undefined, ended: true });
      r = await server.request('POST', '/generate', { body: quickVideo('시험 도구 확인 — 강가의 자전거'), chunked: true, onRequest: peek });   // Content-Length 없이도 받는다 (spec 7.1)
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(sent, { length: undefined, encoding: 'chunked', ended: true });

      const connectionsBefore = server.connections().length;   // end: false — 본문 없이 큰 Content-Length 만 (spec 4.1)
      r = await server.request('POST', '/generate', { token: null, headers: { 'Content-Length': '100000000' }, end: false, timeoutMs: 5000, onRequest: peek });
      assert.deepEqual([r.status, r.json.code], [401, 'pass_missing']);
      assert.deepEqual(sent, { length: '100000000', encoding: undefined, ended: false });
      const connections = server.connections();
      assert.equal(connections.length, connectionsBefore + 1);
      assert.ok(connections[connections.length - 1].bytesRead < 2000, `서버가 읽은 바이트: ${connections[connections.length - 1].bytesRead}`);
      assert.ok(connections[connections.length - 1].bytesWritten > 0);

      let handed = null;   // onRequest
      r = await server.request('POST', '/generate', { headers: { 'Content-Length': '2' }, end: false, onRequest: (req) => { handed = req; req.end('{}'); } });
      assert.ok(handed instanceof http.ClientRequest);
      assert.deepEqual([r.status, r.json.error], [400, '프롬프트가 비어 있습니다.']);

      server.setScenario({ 'generate create': { delayMs: 500 } });   // signal
      server.resetCalls();
      const leaving = new AbortController();
      const pending = server.request('POST', '/generate', { body: quickVideo('끊고 떠나는 요청'), signal: leaving.signal });
      await waitFor(() => server.cliCalls().some((call) => commandOf(call) === 'generate create'), { message: '만들기가 시작되지 않았다' });
      leaving.abort();
      await assert.rejects(pending, { name: 'AbortError' });
      await server.idle();
      assert.deepEqual(server.app.internals.cli.stats(), { running: 0, waiting: 0 });
      server.setScenario({});
      const gone = new AbortController();   // 이미 끊긴 signal
      gone.abort();
      await assert.rejects(server.request('GET', EMPTY_LIST, { signal: gone.signal }), { name: 'AbortError' });

      server.setScenario({ 'generate list': { delayMs: 800 } });   // timeoutMs — 그 안에 답이 없으면 그만둔다
      await assert.rejects(server.request('GET', '/list', { timeoutMs: 150 }), /150ms 안에 답하지 않았어요/);
      await server.idle();
      server.setScenario({});

      // ip · nextIp — 처음 보는 통행증은 손님마다 1분에 10번까지만 발급처에 묻는다 (spec 5).
      // 「맞다」는 답을 받은 통행증은 쓴 한 번을 돌려받으므로, 예산은 틀린 통행증(key: 'wrong')으로 바닥낸다
      const answers = [];
      for (let i = 0; i < 14; i += 1) answers.push(await server.request('GET', EMPTY_LIST, { token: server.mintPass({ key: 'wrong' }) }));
      assert.deepEqual([answers[0].status, answers[0].json.code], [401, 'pass_invalid'], answers[0].text);
      assert.ok(answers.every((one) => (one.status === 401 && one.json.code === 'pass_invalid') || (one.status === 503 && one.json.code === 'auth_unavailable')), answers.map((one) => one.status).join(' '));
      assert.ok(answers.filter((one) => one.status === 401).length <= 10, answers.map((one) => one.status).join(' '));
      assert.deepEqual([answers[13].status, answers[13].json.code, answers[13].headers['retry-after']], [503, 'auth_unavailable', '60']);
      for (let i = 0; i < 14; i += 1) {
        r = await server.request('GET', EMPTY_LIST, { token: server.mintPass({ key: 'wrong' }), ip: server.nextIp() });
        assert.deepEqual([r.status, r.json.code], [401, 'pass_invalid'], `${i}: 새 주소는 새 예산 — ${r.text}`);
      }
      server.ip = server.nextIp();
      r = await server.request('GET', EMPTY_LIST, { token: server.mintPass({ key: 'wrong' }) });
      assert.deepEqual([r.status, r.json.code], [401, 'pass_invalid'], r.text);
      r = await server.request('GET', EMPTY_LIST, { token: server.mintPass() });
      assert.equal(r.status, 200, r.text);
      assert.equal(new Set(Array.from({ length: 300 }, () => server.nextIp())).size, 300);
    } finally { await server.close(); }
  });

  sub('issuer · clock · dataDir 를 직접 주기: 두 서버가 한 발급처 · 한 시계를 쓰고, 직접 준 것은 close() 가 닫지도 지우지도 않는다', async () => {
    const clock = createClock();
    const issuer = await startIssuer({ now: clock.now });
    const kept = mkdtempSync(path.join(tmpdir(), 'seedance-harness-kept-'));
    try {
      const first = await startServer({ issuer, clock, dataDir: kept });
      const second = await startServer({ issuer, clock });
      try {
        assert.deepEqual([first.issuer, first.clock, first.dataDir, first.config.dataDir], [issuer, clock, kept, kept]);
        assert.deepEqual([second.config.authUrl, second.dataDir], [issuer.url, path.join(second.root, 'data')]);
        const pass = issuer.mintPass();   // 한 발급처가 내준 통행증은 두 서버 모두에서 통한다
        for (const server of [first, second]) {
          const r = await server.request('GET', EMPTY_LIST, { token: pass });
          assert.equal(r.status, 200, r.text);
        }
      } finally { await first.close(); await second.close(); }
      assert.deepEqual([existsSync(first.root), existsSync(second.root)], [false, false]);
      assert.ok(existsSync(path.join(kept, 'hf', 'credentials.json')), '직접 준 자료 폴더는 남는다');
      assert.equal((await askIssuer(issuer, issuer.mintPass())).status, 200, '직접 준 발급처는 닫지 않는다');
    } finally {
      await issuer.close();
      rmSync(kept, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  sub('close() — 기록에 금지 명령이 있으면 알린다 (임시 폴더는 그래도 지운다) · stop() 뒤에도 자료는 남는다', async () => {
    const server = await startServer();
    await server.stop();
    await server.stop();   // 두 번 불러도 된다
    assert.equal(server.app.phase(), 'draining');
    assert.ok(existsSync(server.paths.credentials), 'stop() 은 자료 폴더를 지우지 않는다');
    await assert.rejects(server.request('GET', '/health', { timeoutMs: 5000 }));   // stop() 뒤에는 듣지 않는다
    appendFileSync(server.paths.cliLog, `${JSON.stringify({ argv: ['auth', 'logout', '--json', '--no-color'] })}\n`);   // 서버가 불렀다고 치고
    await assert.rejects(server.close(), /불러서는 안 되는 명령[\s\S]*auth logout/);
    assert.equal(existsSync(server.root), false);

    const quiet = await startServer({ start: false });
    appendFileSync(quiet.paths.cliLog, `${JSON.stringify({ argv: ['workspace', 'set', 'x'] })}\n`);
    await quiet.close({ checkCommands: false });   // 일부러 끈 경우
    assert.equal(existsSync(quiet.root), false);
  });

  await Promise.all(running);
});

// 발급처에 붙는 기한(issuerTimeoutMs)을 줄여 쓰는 시험이라 다른 시험과 같이 돌리지 않는다
test('시험 도구 — 발급처 방식을 바꾸면 서버의 답이 바뀐다 · 처음 시나리오 · 가짜 CLI 에 환경 변수 더 넘기기 · 로그 모으기', { timeout: 60000 }, async () => {
  const server = await startServer({ cliEnv: { HARNESS_MARK: '1' }, scenario: { '--version': { delayMs: 1 } }, timing: { issuerTimeoutMs: 1000 } });
  try {
    assert.equal(server.app.phase(), 'ready', server.logText());
    const boot = server.cliCalls();
    assert.ok(boot.length >= 3 && boot.every((call) => call.envKeys.includes('HARNESS_MARK') && call.envKeys.includes('FAKE_CLI_LOG')));
    assert.ok(boot.every((call) => call.argv.length > 0 && typeof call.pid === 'number'));
    assert.deepEqual(boot.map((call) => call.rule), boot.map((call) => (commandOf(call) === '--version' ? '--version' : null)));   // 처음 시나리오는 켜는 동안에도 듣는다
    assert.equal(server.config.cli.command, process.execPath);
    assert.deepEqual(server.config.cli.prefixArgs, [FAKE_CLI_FILE]);
    assert.equal(server.config.authUrl, server.issuer.url);
    assert.equal(server.config.timing.issuerTimeoutMs, 1000);

    server.resetCalls();   // setScenario 는 다음 호출부터 듣는다
    server.setScenario({ 'generate list': { delayMs: 1 } });
    let r = await server.request('GET', '/list');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(server.cliCalls().filter((call) => commandOf(call) === 'generate list').map((call) => call.rule), ['generate list']);
    server.setScenario({});

    const logged = server.lines().length;
    for (const mode of ['down', 'error500', 'hang']) {
      await server.issuer.setMode(mode);
      r = await server.request('GET', EMPTY_LIST, { token: server.mintPass(), ip: server.nextIp() });
      assert.deepEqual([r.status, r.json.code, r.headers['retry-after']], [503, 'auth_unavailable', '60'], mode);
    }
    await server.issuer.setMode('ok');
    r = await server.request('GET', EMPTY_LIST, { token: server.mintPass(), ip: server.nextIp() });
    assert.equal(r.status, 200, r.text);

    const lines = server.lines();
    assert.ok(lines.length > logged, '발급처가 답하지 않으면 까닭을 한 줄 남긴다 (spec 5)');
    assert.ok(lines.every((line) => ['info', 'warn', 'error'].includes(line.level) && typeof line.msg === 'string'));
    assert.equal(server.logText().split('\n').length, lines.length);
    assert.deepEqual(server.logText().split('\n').map((line) => JSON.parse(line)).map((line) => [line.level, line.msg]), lines.map((line) => [line.level, line.msg]));
    server.clearLines();
    assert.deepEqual([server.lines(), server.logText()], [[], '']);
    const total = server.allCliCalls().length;   // resetCalls 는 기록을 지우지 않는다
    server.resetCalls();
    assert.deepEqual([server.cliCalls(), server.cliCommands(), server.allCliCalls().length], [[], [], total]);
  } finally { await server.close(); }
});

// fetchImpl(발급처에 묻는 fetch) · httpsGet(콘티 그림을 받는 전송)은 createApp 에 그대로 간다 — 시험이 바꿔 끼울 수 있어야 한다
test('시험 도구 — fetchImpl · httpsGet 을 바꿔 끼우기', { timeout: 60000 }, async () => {
  const asked = [];     // 서버가 발급처에 물은 주소
  const fetched = [];   // 서버가 그림을 받으러 간 주소
  const picture = pngBytes(7);
  const server = await startServer({
    scenario: { 'generate create': { out: [FAKE.board.done] } },   // 가짜 CLI 가 「다 그려진 콘티」로 아는 번호로 답하게
    fetchImpl: (url, init) => { asked.push(String(url)); return fetch(url, init); },
    httpsGet: async (url) => { fetched.push(String(url)); return { status: 200, headers: { 'content-type': 'image/png' }, body: picture }; },
  });
  try {
    let r = await server.request('POST', '/storyboard', { body: { prompt: BOARD_PROMPT, aspect_ratio: '16:9' } });
    assert.equal(r.status, 200, r.text);
    // 맞는 통행증 한 번 + 그것을 믿기 전의 자체 점검 두 번 (spec 5) — 모두 바꿔 끼운 fetch 로
    assert.ok(asked.length >= 3 && asked.every((url) => url === `${server.issuer.url}/session`), JSON.stringify(asked));
    assert.equal(server.issuer.calls().length, asked.length);
    server.setScenario({});
    r = await server.request('GET', `/storyboard/image?id=${FAKE.board.done}`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { data: `data:image/png;base64,${picture.toString('base64')}` });   // spec 7.4
    assert.deepEqual(fetched, [`https://cdn.example.invalid/images/${FAKE.board.done}.png`]);
  } finally { await server.close(); }
});
