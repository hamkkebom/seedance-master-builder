// Higgsfield 계정 여러 개 — 서버 변수 SEEDANCE_HF_ACCOUNT_2 · HIGGSFIELD_CREDENTIALS_JSON_2 … 로 더한 계정을 팀이 메이커에서 골라 쓴다.
// 지키는 것 (여기서 본다)
//   · 고른 계정은 팀 전체에 하나이고 state.json 에 남는다 (다시 켜도 같은 계정)
//   · 만들기는 그 순간 고른 계정의 로그인 폴더(hf · hf-2 …)로만 간다. 하루 한도는 팀 전체 하나다
//   · 만들기를 접수하는 중 · 결과를 모르는 만들기가 있을 때 · 고를 계정이 준비되지 않았을 때는 바꾸지 않는다
//   · 한 계정의 문제는 그 계정만 멈춘다. 초안 확정은 초안을 만든 계정에서만, 콘티 그림은 만든 계정으로 읽는다
//   · 같은 씨앗을 두 자리에 넣거나 다른 자리가 쓴 씨앗을 넣으면 쓰지 않는다 (한 로그인 두 곳 = 한쪽이 풀린다)
// 계정이 하나뿐인 서버가 예전 그대로인지(501 · features · state.json 모양)는 gate · smoke · limits 시험이 본다.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { FIXES, fixFor } from '../src/messages.mjs';
import { assertRefusal } from './helpers/gate-util.mjs';
import { commandOf, createClock, encodeSeed, makeCredentials, seedIdOf, startServer, waitFor } from './helpers/harness.mjs';
import { FAKE, pngBytes } from './helpers/parity-cases.mjs';

const SECOND = 'second-team@example.com';
const THIRD = 'third-team@example.com';
const MAIN_MASKED = 'ma***@example.com';
const SECOND_MASKED = 'se***@example.com';
const tagOf = (email) => createHash('sha256').update(email).digest('hex').slice(0, 16);   // 작업 기록의 계정 꼬리표
const SLOT2_DIR = `${path.sep}hf-2${path.sep}`;
const SLOT3_DIR = `${path.sep}hf-3${path.sep}`;
const SECOND_STATUS = Object.freeze({ credits: 120, email: SECOND, subscription_plan_type: 'pro' });

const videoBody = (prompt) => ({ prompt, duration: 5, aspect_ratio: '9:16', resolution: '720p' });
const select = (server, id) => server.request('POST', '/accounts/select', { body: { id } });
const callsNamed = (server, name) => server.cliCalls().filter((call) => commandOf(call) === name);
const credentialsOf = (call) => call.env.HIGGSFIELD_CREDENTIALS_PATH;
const ok = (r, where = '') => { assert.equal(r.status, 200, `${where} ${r.status} ${r.text}`); return r; };
const boardRow = (id) => ({
  id, created_at: '2026-12-02T09:30:12.640000Z', job_type: 'gpt_image_2_6', status: 'completed',
  params: { aspect_ratio: '16:9', prompt: '콘티 4컷', quality: 'high', resolution: '2k', medias: [] },
  result_url: `https://cdn.example.invalid/images/${id}.png`, min_result_url: `https://cdn.example.invalid/images/${id}_min.webp`,
});

// 2번 자리의 로그인 파일(hf-2/…)로 부른 account status 에는 2번 계정으로 답하는 가짜 CLI. 나머지는 기본 답(1번 계정)
const twoAccounts = (more = {}) => ({ 'account status': [{ whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: SECOND_STATUS }], ...more });
const secondSlot = (tag = 'second') => ({ account: SECOND, seedSecret: encodeSeed(makeCredentials({ tag })) });

async function startTwo(t, { scenario, extra, ...rest } = {}) {
  const server = await startServer({ scenario: twoAccounts(scenario), extraAccounts: extra || [secondSlot()], ...rest });
  t.after(() => server.close());
  return server;
}

test('설정: …_2 · _3 · _4 를 계정 자리로 읽고, 번호 붙은 씨앗은 모두 환경에서 지운다. 틀린 자리는 그 자리만 멈춘다', () => {
  const env = {
    SEEDANCE_HF_ACCOUNT: 'Main@Example.com', HIGGSFIELD_CREDENTIALS_JSON: 'seed-1',
    SEEDANCE_HF_ACCOUNT_2: 'Second-Team@Example.com', SEEDANCE_HF_WORKSPACE_2: 'Team Two', HIGGSFIELD_CREDENTIALS_JSON_2: 'seed-2',
    SEEDANCE_HF_ACCOUNT_3: 'main@example.com',            // 1번과 같은 계정 → 3번만 멈춘다
    HIGGSFIELD_CREDENTIALS_JSON_4: 'seed-4',              // 계정 이름이 없다 → 4번만 멈춘다
    HIGGSFIELD_CREDENTIALS_JSON_5: 'seed-5', SEEDANCE_HF_ACCOUNT_02: 'x@example.com', SEEDANCE_HF_WORKSPACE_1: 'w',   // 모르는 번호
  };
  const config = loadConfig(env);
  assert.equal(config.account, 'main@example.com');
  assert.deepEqual(config.extraAccounts, [
    { n: 2, id: 'slot-2', account: 'second-team@example.com', workspace: 'Team Two', seedSecret: 'seed-2', issues: [] },
    { n: 3, id: 'slot-3', account: 'main@example.com', workspace: '', seedSecret: '', issues: ['SEEDANCE_HF_ACCOUNT_3'] },
    { n: 4, id: 'slot-4', account: '', workspace: '', seedSecret: 'seed-4', issues: ['SEEDANCE_HF_ACCOUNT_4'] },
  ]);
  assert.deepEqual(config.ignoredVariables, ['HIGGSFIELD_CREDENTIALS_JSON_5', 'SEEDANCE_HF_ACCOUNT_02', 'SEEDANCE_HF_WORKSPACE_1']);
  assert.deepEqual(Object.keys(env).filter((name) => name.startsWith('HIGGSFIELD_CREDENTIALS_JSON')), [], '씨앗은 번호와 상관없이 모두 지운다');
  assert.ok(!config.configIssues.some((name) => /_\d+$/.test(name)), `1번 계정까지 멈추면 안 된다: ${config.configIssues}`);

  const single = loadConfig({ SEEDANCE_HF_ACCOUNT: 'main@example.com' });
  assert.deepEqual([single.extraAccounts, single.ignoredVariables], [[], []]);
});

test('계정 둘: 목록 · 고르기 · 고른 계정으로 만들기 · 다시 켜도 그 계정 · 한도는 팀 전체 하나', { timeout: 120000 }, async (t) => {
  const server = await startTwo(t, { limits: { videos: 2 } });
  assert.equal(server.app.phase(), 'ready', server.logText());
  const hf2 = path.join(server.dataDir, 'hf-2');

  await t.test('켜기: 2번 계정은 자기 폴더(hf-2)에 씨앗을 넣고, 1번 폴더는 그대로다', () => {
    assert.equal(JSON.parse(readFileSync(path.join(hf2, 'credentials.json'), 'utf8')).refresh_token, 'fake-refresh-second');
    assert.deepEqual(JSON.parse(readFileSync(path.join(hf2, 'seed-history.json'), 'utf8')).seeds.map((row) => row.result), ['applied']);
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-file');
    assert.ok(server.lines().some((line) => line.msg === 'login ready' && line.slot === 'slot-2'), server.logText());
  });

  await t.test('/health 에 accounts 가 붙는다 (version 은 6 그대로) · /accounts 는 두 계정', async () => {
    let r = ok(await server.request('GET', '/health'));
    assert.deepEqual([r.json.version, r.json.server, r.json.features, r.json.ready, r.json.problems], [6, true, ['video', 'board', 'board-ref', 'song-ref', 'user-accounts', 'credits', 'happy-wan', 'ref-video', 'upload', 'ref-audio', 'board-quality', 'muse-video', 'ref-all', 'kling-video', 'accounts'], true, []]);
    r = ok(await server.request('GET', '/accounts'));
    assert.deepEqual(r.json, {
      items: [
        { id: 'main', account: MAIN_MASKED, credits: FAKE.credits, signedIn: true, ok: true, main: true, active: true },
        { id: 'slot-2', account: SECOND_MASKED, credits: 120, signedIn: true, ok: true, main: false, active: false },
      ],
      active: 'main', max: 2, adding: false, addError: '',
    });
  });

  await t.test('고르기: 없는 계정은 404 · JSON 이 아니면 400 · 고르면 state.json 에 남는다', async () => {
    assertRefusal(await select(server, 'slot-9'), 'account_unknown');
    assertRefusal(await select(server, ''), 'account_unknown');
    const bad = await server.request('POST', '/accounts/select', { rawBody: '{ 깨진' });
    assert.deepEqual([bad.status, bad.json.code], [400, 'bad_input']);
    assert.deepEqual(ok(await select(server, 'main')).json, { ok: true, active: 'main' });   // 이미 고른 계정
    assert.equal((server.files.readState() || {}).active, undefined, '1번 계정이면 적지 않는다');
    assert.deepEqual(ok(await select(server, 'slot-2')).json, { ok: true, active: 'slot-2' });
    assert.equal(server.files.readState().active, 'slot-2');
    const r = ok(await server.request('GET', '/account'));
    assert.deepEqual([r.json.activeAccount, r.json.account, r.json.lockedAccount, r.json.accountCount, r.json.credits, r.json.plan],
      ['slot-2', SECOND_MASKED, SECOND_MASKED, 2, 120, 'pro']);
    assert.ok(server.lines().some((line) => line.msg === 'account selected' && line.from === 'main' && line.to === 'slot-2'));
  });

  let secondJob = '', mainJob = '';
  await t.test('만들기는 고른 계정의 로그인 폴더로 간다 · 작업에 계정 꼬리표', async () => {
    server.resetCalls();
    let r = ok(await server.request('POST', '/generate', { body: videoBody('2번 계정으로 — 바닷가의 등대') }));
    secondJob = r.json.id;
    let made = callsNamed(server, 'generate create');
    assert.equal(made.length, 1);
    assert.equal(credentialsOf(made[0]), path.join(hf2, 'credentials.json'));
    assert.equal(server.files.readState().jobs[secondJob].a, tagOf(SECOND));

    ok(await select(server, 'main'));
    server.resetCalls();
    r = ok(await server.request('POST', '/generate', { body: videoBody('1번 계정으로 — 숲속의 오두막') }));
    mainJob = r.json.id;
    made = callsNamed(server, 'generate create');
    assert.equal(credentialsOf(made[0]), server.paths.credentials);
    const state = server.files.readState();
    assert.equal(state.jobs[mainJob].a, tagOf(FAKE.email), '계정이 둘 이상이면 1번 계정 작업에도 꼬리표');
    assert.equal(state.video.count, 2);
  });

  await t.test('하루 한도는 계정마다가 아니라 팀 전체 하나다', async () => {
    ok(await select(server, 'slot-2'));
    server.resetCalls();
    assertRefusal(await server.request('POST', '/generate', { body: videoBody('세 번째 — 한도를 넘는다') }), 'limit_video', { vars: { limit: 2, used: 2 } });
    assert.deepEqual(callsNamed(server, 'generate create'), []);
  });

  await t.test('/diag: 지금 고른 계정 · 계정마다 오늘 만든 수 · 이메일 전체는 없다', async () => {
    const r = ok(await server.request('GET', '/diag'));
    assert.equal(r.json.active, 'slot-2');
    assert.deepEqual(r.json.accounts.map((a) => [a.id, a.account, a.active, a.madeToday, a.problems, a.seed.result]), [
      ['main', MAIN_MASKED, false, { video: 1, board: 0 }, [], ''],
      ['slot-2', SECOND_MASKED, true, { video: 1, board: 0 }, [], 'applied'],   // 씨앗으로 켠 계정
    ]);
    assert.equal(r.json.login.account, SECOND_MASKED, '위쪽은 지금 고른 계정의 것');
    for (const secret of [SECOND, FAKE.email, 'fake-refresh-second', 'fake-access-second']) assert.ok(!r.text.includes(secret), secret);
    assert.equal('ignoredVariables' in r.json, false);
  });

  await t.test('다시 켜도 고른 계정 그대로 · 계정 자리를 빼고 켜면 1번 계정으로 돌아가고 고르기는 501', async () => {
    await server.restart();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.equal(ok(await server.request('GET', '/accounts')).json.active, 'slot-2');
    assert.equal(ok(await server.request('GET', '/account')).json.activeAccount, 'slot-2');

    await server.restart({ extraAccounts: [] });
    assert.ok(server.lines().some((line) => line.msg === 'chosen account is not configured: using the first account' && line.account === 'slot-2'), server.logText());
    assert.equal(server.files.readState().active, undefined, '뺀 계정의 고르기는 파일에서도 지운다 (계정이 하나인 서버의 파일 모양)');
    const health = ok(await server.request('GET', '/health'));
    assert.deepEqual([health.json.features, health.json.ready], [['video', 'board', 'board-ref', 'song-ref', 'user-accounts', 'credits', 'happy-wan', 'ref-video', 'upload', 'ref-audio', 'board-quality', 'muse-video', 'ref-all', 'kling-video'], true]);
    assert.equal(ok(await server.request('GET', '/account')).json.activeAccount, 'main');
    assertRefusal(await select(server, 'main'), 'local_only_account');

    await server.restart({ extraAccounts: [secondSlot()] });   // 같은 번호에 계정을 다시 넣어도
    assert.equal(ok(await server.request('GET', '/accounts')).json.active, 'main', '아무도 고르지 않은 계정이 저절로 골라지면 안 된다');
  });
});

test('계정을 바꾸지 않는 때: 만들기를 접수하는 중 · 결과를 모르는 만들기가 있을 때 · 고를 계정이 준비되지 않았을 때', { timeout: 120000 }, async (t) => {
  const clock = createClock();
  const server = await startTwo(t, { clock, extra: [secondSlot(), { account: THIRD }], scenario: { 'generate create': { delayMs: 1500 } } });
  assert.equal(server.app.phase(), 'ready', server.logText());
  const accounts = server.app.internals.accounts;

  await t.test('3번 계정은 로그인이 없어 멈췄지만 1번 계정은 그대로 쓴다', async () => {
    const health = ok(await server.request('GET', '/health'));
    assert.deepEqual([health.json.ready, health.json.problems], [true, []]);
    const list = ok(await server.request('GET', '/accounts')).json;
    assert.deepEqual(list.items[2], { id: 'slot-3', account: 'th***@example.com', credits: null, signedIn: false, ok: false, main: false, active: false, problem: 'hf_login' });
    assertRefusal(await select(server, 'slot-3'), 'account_not_ready');
    assert.equal(accounts.activeId(), 'main');
    const diag = ok(await server.request('GET', '/diag')).json;
    // 처방은 그 계정의 번호로: 변수 이름에 _3, 로그인 만들기는 3번 계정으로
    assert.deepEqual(diag.accounts[2].problems.map((p) => [p.code, p.fix]), [['hf_login',
      'PC에서 「서버용 로그인 만들기」를 3번 계정으로 실행해 새 값을 HIGGSFIELD_CREDENTIALS_JSON_3 에 넣고 다시 배포하세요 (README S-4)']]);
  });

  await t.test('만들기를 접수하는 동안 409 account_busy — 끝나면 바꿀 수 있다', async () => {
    const pending = server.request('POST', '/generate', { body: videoBody('천천히 접수되는 영상') });
    await waitFor(() => accounts.creating() > 0, { message: '만들기가 시작되지 않았다' });
    assertRefusal(await select(server, 'slot-2'), 'account_busy');
    ok(await pending);
    await waitFor(() => accounts.creating() === 0, { message: '만들기가 끝났는데 잡아 둔 표가 남았다' });
    assert.deepEqual(ok(await select(server, 'slot-2')).json, { ok: true, active: 'slot-2' });
  });

  await t.test('결과를 모르는 만들기(504)가 있으면 2분 동안 409 account_check_first', async () => {
    server.setScenario(twoAccounts({ 'generate create': { out: '번호가 없는 답' } }));
    assertRefusal(await server.request('POST', '/generate', { body: videoBody('결과를 모르는 영상') }), 'unknown_state');
    await waitFor(() => accounts.creating() === 0);
    assertRefusal(await select(server, 'main'), 'account_check_first');
    clock.advance(server.config.timing.unknownBlockMs + 1000);
    assert.deepEqual(ok(await select(server, 'main')).json, { ok: true, active: 'main' });
  });
});

test('작업을 만든 계정: 초안 확정은 그 계정에서만 · 콘티 그림은 만든 계정으로 읽는다 · 꼬리표 없는 옛 기록은 1번 계정', { timeout: 120000 }, async (t) => {
  const clock = createClock();
  const at = clock.now();
  const boardTwo = randomUUID(), boardGone = randomUUID(), draftGone = randomUUID();
  const gone = 'f'.repeat(16);   // 지금 서버에 없는 계정의 꼬리표
  const server = await startTwo(t, {
    clock,
    scenario: { [`generate get ${boardTwo}`]: { out: boardRow(boardTwo) } },
    httpsGet: async () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: pngBytes(1) }),
    state: {
      jobs: {
        [FAKE.video.draftDone]: { k: 'video', at, c: '' },              // 옛 기록 = 1번 계정
        [FAKE.board.done]: { k: 'board', at, c: '' },
        [boardTwo]: { k: 'board', at, c: '', a: tagOf(SECOND) },
        [boardGone]: { k: 'board', at, c: '', a: gone },
        [draftGone]: { k: 'video', at, c: '', a: gone },
      },
    },
  });
  const image = (id) => server.request('GET', `/storyboard/image?id=${id}`);
  const getsBy = () => callsNamed(server, 'generate get').map(credentialsOf);
  const hf2File = path.join(server.dataDir, 'hf-2', 'credentials.json');

  await t.test('1번 계정을 고른 채: 2번 계정의 콘티는 hf-2 로, 옛 콘티는 hf 로 읽는다 · 없는 계정의 것은 409', async () => {
    server.resetCalls();
    assert.match(ok(await image(boardTwo)).json.data, /^data:image\/png;base64,/);
    assert.deepEqual(getsBy(), [hf2File]);
    server.resetCalls();
    ok(await image(FAKE.board.done));
    assert.deepEqual(getsBy(), [server.paths.credentials]);
    server.resetCalls();
    assertRefusal(await image(boardGone), 'account_missing');
    assert.deepEqual(server.cliCalls(), []);
  });

  await t.test('2번 계정을 고른 채: 1번 계정의 초안은 확정하지 않는다 (접수 · 한도 · 프로그램 모두 없음)', async () => {
    ok(await select(server, 'slot-2'));
    clock.advance(server.config.timing.jobTtlMs + 1000);   // 앞에서 읽은 작업의 기억(5초)을 지나 다시 읽게
    server.resetCalls();
    ok(await image(FAKE.board.done));
    assert.deepEqual(getsBy(), [server.paths.credentials], '고른 계정이 바뀌어도 만든 계정으로 읽는다');
    server.resetCalls();
    const before = server.files.readState().video;
    assertRefusal(await server.request('POST', '/generate', { body: { draft_job_id: FAKE.video.draftDone, resolution: '1080p' } }),
      'draft_other_account', { vars: { account: MAIN_MASKED } });
    assertRefusal(await server.request('POST', '/generate', { body: { draft_job_id: draftGone, resolution: '1080p' } }), 'account_missing');
    assert.deepEqual(server.cliCalls(), []);
    assert.deepEqual(server.files.readState().video, before);
  });

  await t.test('고른 계정(2번)의 로그인이 풀려도 1번 계정이 만든 콘티 그림은 받는다 · 2번 계정의 것과 목록은 막힌다', async () => {
    server.app.internals.accounts.slots[1].login.markLost('test');
    clock.advance(server.config.timing.jobTtlMs + 1000);
    server.resetCalls();
    ok(await image(FAKE.board.done));
    assert.deepEqual(getsBy(), [server.paths.credentials]);
    server.resetCalls();
    assertRefusal(await image(boardTwo), 'hf_login');
    assertRefusal(await server.request('GET', '/storyboard/list'), 'hf_login');
    assert.deepEqual(server.cliCalls(), []);
  });

  await t.test('초안을 만든 계정을 고르면 확정한다', async () => {
    ok(await select(server, 'main'));
    server.resetCalls();
    ok(await server.request('POST', '/generate', { body: { draft_job_id: FAKE.video.draftDone, resolution: '1080p' } }));
    const made = callsNamed(server, 'generate create');
    assert.equal(made.length, 1);
    assert.equal(credentialsOf(made[0]), server.paths.credentials);
    assert.ok(made[0].argv.includes(`--draft_job_id=${FAKE.video.draftDone}`));
  });
});

test('씨앗: 같은 씨앗이 두 변수에 있으면 어느 쪽도 쓰지 않고, 다른 계정 자리가 쓴 씨앗도 쓰지 않는다', { timeout: 120000 }, async (t) => {
  await t.test('같은 씨앗 두 변수 → 둘 다 쓰지 않는다 (1번은 쓰던 로그인 그대로, 2번은 로그인 없음)', async () => {
    const shared = makeCredentials({ tag: 'shared' });
    const server = await startServer({ scenario: twoAccounts(), seed: { credentials: shared }, extraAccounts: [{ account: SECOND, seedSecret: encodeSeed(shared) }] });
    try {
      assert.equal(server.app.phase(), 'ready', server.logText());
      assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-file');
      assert.equal(existsSync(path.join(server.dataDir, 'hf-2', 'credentials.json')), false);
      assert.deepEqual(server.lines().filter((line) => line.msg === 'seed in two variables: not used').map((line) => line.slot || 'main').sort(), ['main', 'slot-2']);
      const diag = ok(await server.request('GET', '/diag')).json;
      assert.deepEqual(diag.accounts.map((a) => [a.id, a.seed.result, a.problems.map((p) => p.code)]), [['main', 'duplicate', []], ['slot-2', 'duplicate', ['hf_login']]]);
      assert.ok(!JSON.stringify(server.files.readSeedHistory() || {}).includes(seedIdOf(shared)), '쓰지 않은 씨앗은 기록하지 않는다');
    } finally { await server.close(); }
  });

  await t.test('1번 자리가 이미 쓴 씨앗을 2번 자리에 넣으면 쓰지 않는다', async () => {
    const used = makeCredentials({ tag: 'used-by-main' });
    const server = await startServer({
      scenario: twoAccounts(), seedHistory: [{ id: seedIdOf(used), at: Date.now(), result: 'applied' }],
      extraAccounts: [{ account: SECOND, seedSecret: encodeSeed(used) }],
    });
    try {
      assert.equal(server.app.phase(), 'ready', server.logText());
      assert.ok(server.lines().some((line) => line.msg === 'seed already used by another account: not used' && line.slot === 'slot-2'), server.logText());
      assert.equal(existsSync(path.join(server.dataDir, 'hf-2', 'credentials.json')), false);
      const list = ok(await server.request('GET', '/accounts')).json;
      assert.deepEqual(list.items.map((item) => [item.id, item.ok, item.problem]), [['main', true, undefined], ['slot-2', false, 'hf_login']]);
    } finally { await server.close(); }
  });
});

test('씨앗: 다른 자리의 기록을 못 읽으면 그 씨앗만 쓰지 않는다 (이 자리를 멈추지 않는다) · 설정에서 뺀 번호의 폴더도 본다', { timeout: 120000 }, async (t) => {
  await t.test('1번 자리의 씨앗 기록이 깨졌어도 2번 자리는 멈추지 않고, 새 씨앗만 쓰지 않는다', async () => {
    const server = await startServer({ scenario: twoAccounts(), seedHistory: 'broken{', extraAccounts: [secondSlot('fresh')] });
    try {
      assert.equal(server.app.phase(), 'ready', server.logText());
      const line = server.lines().find((row) => row.msg === 'seed not used: other seed history unreadable');
      assert.ok(line && line.slot === 'slot-2' && line.other === 'main', server.logText());
      const diag = ok(await server.request('GET', '/diag')).json;
      assert.deepEqual(diag.accounts.map((a) => [a.id, a.seed.result, a.problems.map((p) => p.code)]),
        [['main', '', []], ['slot-2', 'elsewhere_unknown', ['hf_login']]], '2번은 로그인이 없을 뿐 state(S-2)로 멈추지 않는다');
      assert.equal(existsSync(path.join(server.dataDir, 'hf-2', 'credentials.json')), false);

      // 2번 자리가 가리다 만 것(candidate)이 있어도 지우지 않는다 — 유일하게 살아 있는 사본일 수 있다
      const candidate = path.join(server.dataDir, 'hf-2', 'candidate');
      mkdirSync(candidate, { recursive: true });
      writeFileSync(path.join(candidate, 'seed-id'), 'earlier-seed');
      writeFileSync(path.join(candidate, 'credentials.json'), JSON.stringify(makeCredentials({ tag: 'half-checked' })));
      await server.restart();
      assert.ok(server.lines().filter((row) => row.msg === 'seed not used: other seed history unreadable').length >= 2, server.logText());
      assert.equal(readFileSync(path.join(candidate, 'seed-id'), 'utf8'), 'earlier-seed');
      assert.ok(existsSync(path.join(candidate, 'credentials.json')));
    } finally { await server.close(); }
  });

  await t.test('3번 계정을 뺀 뒤 그 계정이 쓴 씨앗을 2번에 넣어도 쓰지 않는다', async () => {
    const third = makeCredentials({ tag: 'third' });
    const scenario = { 'account status': [
      { whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT3_DIR }, out: { credits: 50, email: THIRD, subscription_plan_type: 'pro' } },
      { whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: SECOND_STATUS },
    ] };
    const server = await startServer({ scenario, extraAccounts: [{ n: 3, account: THIRD, seedSecret: encodeSeed(third) }] });
    try {
      assert.equal(server.app.phase(), 'ready', server.logText());
      const hf3 = JSON.parse(readFileSync(path.join(server.dataDir, 'hf-3', 'seed-history.json'), 'utf8'));
      assert.deepEqual(hf3.seeds.map((row) => [row.id, row.result]), [[seedIdOf(third), 'applied']]);
      await server.restart({ extraAccounts: [{ account: SECOND, seedSecret: encodeSeed(third) }] });
      const line = server.lines().filter((row) => row.msg === 'seed already used by another account: not used').at(-1);
      assert.ok(line && line.slot === 'slot-2' && line.other === 'hf-3', server.logText());
      assert.equal(existsSync(path.join(server.dataDir, 'hf-2', 'credentials.json')), false);
    } finally { await server.close(); }
  });
});

test('결과를 모르는 만들기: 프로그램이 늦게 끝나도 끝난 때부터 2분 동안 계정을 바꾸지 않는다', { timeout: 120000 }, async (t) => {
  const clock = createClock();
  const server = await startTwo(t, { clock, timing: { responseDeadlineMs: 300 }, scenario: { 'generate create': { delayMs: 1500, out: '번호가 없는 답' } } });
  const accounts = server.app.internals.accounts;
  assertRefusal(await server.request('POST', '/generate', { body: videoBody('늦게 끝나는 영상') }), 'unknown_state');   // 기한(0.3초)에 먼저 504
  clock.advance(server.config.timing.unknownBlockMs + 1000);   // 그 504 의 2분은 지났다 — 프로그램은 아직 돈다
  assertRefusal(await select(server, 'slot-2'), 'account_busy');
  await waitFor(() => accounts.creating() === 0, { message: '프로그램이 끝나지 않았다' });
  assertRefusal(await select(server, 'slot-2'), 'account_check_first');   // 결과를 모르게 끝난 때부터 다시 2분
  clock.advance(server.config.timing.unknownBlockMs + 1000);
  assert.deepEqual(ok(await select(server, 'slot-2')).json, { ok: true, active: 'slot-2' });
});

test('처방(fix)은 그 계정의 번호로 — 변수 이름도 로그인 폴더도', () => {
  assert.equal(fixFor('state', 3), FIXES.state.replace('hf/seed-history.json', 'hf-3/seed-history.json'));
  assert.ok(fixFor('state', 3).includes('hf-3/seed-history.json'));
  assert.equal(fixFor('state', 1), FIXES.state);
  assert.equal(fixFor('hf_workspace', 2), FIXES.hf_workspace.replace('SEEDANCE_HF_WORKSPACE', 'SEEDANCE_HF_WORKSPACE_2'));
});

test('모르는 번호의 계정 변수(_5 · _02 …)는 쓰지 않고, 이름만 로그와 /diag 에 남긴다', async (t) => {
  const server = await startServer({ ignoredVariables: ['HIGGSFIELD_CREDENTIALS_JSON_5', 'SEEDANCE_HF_ACCOUNT_02'] });
  t.after(() => server.close());
  assert.equal(server.app.phase(), 'ready', server.logText());
  const line = server.lines().find((row) => row.msg === 'account variables ignored');
  assert.ok(line, server.logText());
  assert.deepEqual(line.variables, ['HIGGSFIELD_CREDENTIALS_JSON_5', 'SEEDANCE_HF_ACCOUNT_02']);
  const diag = ok(await server.request('GET', '/diag')).json;
  assert.deepEqual(diag.ignoredVariables, ['HIGGSFIELD_CREDENTIALS_JSON_5', 'SEEDANCE_HF_ACCOUNT_02']);
  assert.equal('accounts' in diag, false, '계정이 하나뿐이면 계정 목록을 붙이지 않는다');
});
