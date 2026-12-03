// 서버의 Higgsfield 로그인 지키기 시험 — spec 6.5 (볼륨 · 작업공간 · 계정 · 로그인 풀림 · 다시 확인), 9.2 의 T5 · T16.
// 지키려는 것: 볼륨이 없으면 아무것도 쓰지도 띄우지도 않는다 · 작업공간을 추측하지 않는다 · 정해진 계정이 아니면 멈춘다 ·
//             로그인이 풀리면 바로 막고 요청마다 프로그램을 띄우지 않는다 · 연결 문제를 로그인 풀림으로 잘못 보지 않는다.
// 문장은 spec 4.4 의 것을 그대로 적어 두었다 (messages.mjs 에서 가져오지 않는다 — 시험은 spec 을 따른다).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';
import { FAKE_ACCOUNT, FAKE_WORKSPACE, assertNoForbiddenCommands, commandOf, flakySpawn, sleep, startServer, waitFor } from './helpers/harness.mjs';
import { collectLog, emailsIn, removeDir, tempDir, treeOf } from './helpers/login-util.mjs';

const TEXT = {
  no_volume: '서버 저장 공간이 연결되지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-1)',
  state: '서버가 오늘 만든 수를 읽지 못해 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-2)',
  config: '서버 설정이 덜 끝났어요. 관리자에게 알려 주세요. (안내 번호 S-3)',
  hf_login: '서버의 Higgsfield 로그인이 풀렸어요. 관리자에게 알려 주세요. 다시 연결되면 바로 만들 수 있어요. (안내 번호 S-4)',
  hf_account: '서버가 정해진 Higgsfield 계정이 아닌 계정에 연결돼 있어요. 관리자에게 알려 주세요. (안내 번호 S-5)',
  hf_workspace: '서버가 쓸 Higgsfield 작업공간이 정해지지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-6)',
  program_missing: '서버에 Higgsfield 프로그램이 없어요. 관리자에게 알려 주세요. (안내 번호 S-7)',
  auth_unsafe: '로그인 확인 서버가 올바르게 설정되지 않아 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-8)',
  hf_unreachable: 'Higgsfield와 연결이 잠시 안 되고 있어요. 1분 뒤 다시 눌러 주세요.',
  hf_credits: 'Higgsfield 크레딧이 부족해요. 관리자가 충전한 뒤 다시 눌러 주세요.',
  unknown_state: '접수됐는지 확인하지 못했어요. 「생성 결과」에 새 영상이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.',
  not_ready: '서버가 켜지는 중이에요. 잠시 뒤 다시 눌러 주세요.',
  paused: '지금은 관리자가 만들기를 잠시 멈춰 두었어요. 관리자에게 물어봐 주세요.',
};
const RETRY_AFTER = { hf_unreachable: '60', not_ready: '15' };
const FIX = { no_volume: /S-1/, state: /S-2/, config: /S-3/, hf_login: /S-4/, hf_account: /S-5/, hf_workspace: /S-6/, program_missing: /S-7/ };
const NO_RESPONSE = 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login\n';   // 진짜 프로그램이 연결이 안 될 때 하는 말 (spec 2)
const EARLY = 20;   // 타이머가 1~2ms 일찍 울릴 수 있다 — 「간격이 적어도 이만큼」을 볼 때의 여유(ms)

const VIDEO_BODY = { prompt: '바닷가를 걷는 사람', duration: 5, aspect_ratio: '9:16', resolution: '720p' };
const BOARD_BODY = { prompt: '바닷가 콘티 네 컷', aspect_ratio: '16:9' };
const costOf = (seconds) => `/cost?duration=${seconds}&aspect_ratio=9:16&resolution=720p`;
// 통행증 뒤에 있는 모든 경로 — 막혔을 때는 하나도 빠짐없이 같은 답이어야 한다
const GATED = [
  ['GET', '/account'], ['GET', '/accounts'], ['GET', '/list'], ['GET', costOf(5)],
  ['GET', '/storyboard/cost?aspect_ratio=16:9'], ['GET', '/storyboard/list'],
  ['GET', '/storyboard/image?id=b0000009-0000-4000-8000-000000000009'],
  ['POST', '/generate', VIDEO_BODY], ['POST', '/storyboard', BOARD_BODY],
];
const CREATES = GATED.filter(([method]) => method === 'POST');

async function assertBlocked(server, code, routes = GATED) {
  for (const [method, route, body] of routes) {
    const r = await server.request(method, route, body ? { body } : {});
    assert.equal(r.status, 503, `${method} ${route}: ${r.status} ${r.text}`);
    assert.deepEqual(r.json, { error: TEXT[code], code }, `${method} ${route}`);
    assert.equal(r.headers['retry-after'], RETRY_AFTER[code], `${method} ${route} 의 Retry-After`);
  }
}
async function healthOf(server) {
  const r = await server.request('GET', '/health');
  assert.equal(r.status, 200, `/health 는 언제나 200 이어야 해요: ${r.status} ${r.text}`);
  return r.json;
}
async function assertHealthProblem(server, code) {
  const health = await healthOf(server);
  assert.equal(health.ready, false, JSON.stringify(health));
  assert.equal(health.problems[0], code, JSON.stringify(health.problems));
  assert.equal(health.notice, TEXT[code]);
}
async function diagOf(server) {
  const r = await server.request('GET', '/diag');
  assert.equal(r.status, 200, `/diag 는 문제가 있을 때도 답해야 해요: ${r.status} ${r.text}`);
  return r.json;
}
async function assertDiagProblem(server, code) {
  const diag = await diagOf(server);
  assert.equal(diag.problems[0].code, code, JSON.stringify(diag.problems));
  assert.equal(diag.problems[0].message, TEXT[code]);
  assert.match(diag.problems[0].fix, FIX[code]);
  return diag;
}
const ready = (server) => waitFor(async () => (await healthOf(server)).ready === true, { timeoutMs: 20_000, intervalMs: 50, message: () => `준비 상태로 돌아오지 않았어요: ${server.logText()}` });
const named = (records, command) => records.filter((call) => commandOf(call) === command);
const gapsOf = (records) => records.slice(1).map((call, i) => call.at - records[i].at);

// 여러 서버를 한꺼번에 띄워 시간을 아낀다 (서버 하나가 켜지는 데 0.5~1초)
function group(name, define) {
  test(name, { concurrency: true, timeout: 150_000 }, async (t) => {
    const running = [];
    define((subName, fn) => running.push(t.test(subName, fn)));
    await Promise.all(running);
  });
}

/* ============================== 볼륨 (spec 6.5 의 1단계, T5) ============================== */
group('볼륨: 볼륨 안이 아니면 아무것도 쓰지 않고 아무것도 띄우지 않는다', (sub) => {
  sub('볼륨 변수도 허용(allowEphemeral)도 없다: 503 no_volume — 자료 폴더조차 만들지 않고, 프로그램을 한 번도 띄우지 않는다', async (t) => {
    const server = await startServer({ volume: 'missing', seed: { tag: 'never-written' } });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'no_volume');
    await assertHealthProblem(server, 'no_volume');
    const diag = await assertDiagProblem(server, 'no_volume');
    assert.equal(diag.phase, 'degraded');
    assert.equal(diag.volume.ok, false);
    assert.equal(diag.login.file, false);
    assert.deepEqual(server.allCliCalls(), [], '볼륨이 없는데 프로그램을 띄웠어요');
    assert.equal(treeOf(server.paths.dataDir), null, '볼륨이 없는데 자료 폴더를 만들었어요');
  });

  sub('자료 폴더가 볼륨 밖에 있다: no_volume — 쓸 수 있는 폴더라도 믿지 않는다 (로그인 · 한도 · 씨앗 어느 것도 건드리지 않는다)', async (t) => {
    const server = await startServer({ volume: 'elsewhere', seed: { tag: 'never-written' }, state: { video: { count: 2, seconds: 10 } }, start: false });
    t.after(() => server.close());
    mkdirSync(server.paths.candidateDir, { recursive: true });   // 지난번에 남은 것 — 볼륨이 없으면 이것도 치우지 않는다(아무것도 쓰지 않는다)
    const before = treeOf(server.paths.dataDir);
    const login = readFileSync(server.paths.credentials, 'utf8');
    const counted = readFileSync(server.paths.state, 'utf8');
    await server.start();
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'no_volume');
    await assertHealthProblem(server, 'no_volume');
    assert.deepEqual(server.allCliCalls(), [], '볼륨 밖인데 프로그램을 띄웠어요');
    assert.deepEqual(treeOf(server.paths.dataDir), before, '볼륨 밖의 자료 폴더에 무언가 썼어요');
    assert.equal(readFileSync(server.paths.credentials, 'utf8'), login);
    assert.equal(readFileSync(server.paths.state, 'utf8'), counted);
    assert.deepEqual(treeOf(path.join(server.root, 'other-volume')), [], '볼륨 쪽에도 쓴 것이 없어야 해요');
  });

  // 볼륨 「안」이 아닌 자리들 — 글자만 비슷하거나, 볼륨의 윗 폴더이거나, 점 둘로 빠져나간 곳
  const OUTSIDE = {
    '이름만 비슷한 옆 폴더 (vol 과 vol-data)': (base) => ({ dataDir: path.join(base, 'vol-data'), mount: path.join(base, 'vol') }),
    '볼륨의 윗 폴더': (base) => ({ dataDir: base, mount: path.join(base, 'vol') }),
    '볼륨에서 점 둘로 빠져나간 폴더': (base) => ({ dataDir: path.join(base, 'vol', '..', 'out'), mount: path.join(base, 'vol') }),
    '볼륨 옆의 다른 폴더': (base) => ({ dataDir: path.join(base, 'data'), mount: path.join(base, 'vol') }),
  };
  for (const [name, make] of Object.entries(OUTSIDE)) {
    sub(`볼륨 밖: ${name} → no_volume`, async (t) => {
      const base = tempDir('login-out');
      t.after(() => removeDir(base));
      const { dataDir, mount } = make(base);
      mkdirSync(mount, { recursive: true });
      const server = await startServer({ dataDir, allowEphemeral: false, volumeMountPath: mount, login: 'none' });
      t.after(() => server.close());
      const before = treeOf(base);
      assert.equal(server.app.phase(), 'degraded');
      await assertBlocked(server, 'no_volume', [['GET', '/account'], ['POST', '/generate', VIDEO_BODY]]);
      await assertHealthProblem(server, 'no_volume');
      assert.deepEqual(server.allCliCalls(), []);
      assert.deepEqual(treeOf(base), before, '볼륨 밖에 무언가 썼어요');
      assert.equal(existsSync(path.join(server.paths.dataDir, 'hf')), false);
    });
  }

  const INSIDE = {
    '볼륨 = 자료 폴더': (base) => ({ dataDir: path.join(base, 'vol'), mount: path.join(base, 'vol') }),
    '볼륨 안의 폴더': (base) => ({ dataDir: path.join(base, 'vol', 'data'), mount: path.join(base, 'vol') }),
    '볼륨 안의 깊은 폴더': (base) => ({ dataDir: path.join(base, 'vol', 'a', 'b'), mount: path.join(base, 'vol') }),
    '볼륨 경로 끝에 구분자': (base) => ({ dataDir: path.join(base, 'vol', 'data'), mount: `${path.join(base, 'vol')}${path.sep}` }),
    '볼륨 안의, 이름이 점 둘로 시작하는 폴더': (base) => ({ dataDir: path.join(base, 'vol', '..data'), mount: path.join(base, 'vol') }),
  };
  for (const [name, make] of Object.entries(INSIDE)) {
    sub(`볼륨 안: ${name} → 켜진다`, async (t) => {
      const base = tempDir('login-in');
      t.after(() => removeDir(base));
      const { dataDir, mount } = make(base);
      const server = await startServer({ dataDir, allowEphemeral: false, volumeMountPath: mount });
      t.after(() => server.close());
      assert.equal(server.app.phase(), 'ready', server.logText());
      const account = await server.request('GET', '/account');
      assert.equal(account.status, 200, account.text);
      assert.equal((await diagOf(server)).volume.ok, true);
      assert.equal(existsSync(server.paths.home), true, 'hf/home 폴더가 있어야 해요');
    });
  }

  sub('환경 변수에서 그대로: RAILWAY_VOLUME_MOUNT_PATH 도 SEEDANCE_ALLOW_EPHEMERAL=1 도 없으면 no_volume', async (t) => {
    const base = tempDir('login-env');
    t.after(() => removeDir(base));
    // 프로그램은 「없는 파일」로 둔다 — 볼륨이 인정되면 그다음 문제(program_missing)가 보이고, 아무것도 뜨지 않는다
    const boot = async (env) => {
      const config = loadConfig({ SEEDANCE_HF_ACCOUNT: FAKE_ACCOUNT, SEEDANCE_HF_CLI: path.join(base, 'no-such-program'), ...env });
      const app = createApp({ config, log: collectLog().log, fetchImpl: async () => { throw new Error('no network in tests'); } });
      try {
        await app.start();
        return { config, first: app.internals.login.gate('read'), phase: app.phase() };
      } finally { await app.stop({ drainMs: 0 }); }
    };
    const at = (...parts) => path.join(base, ...parts);

    const none = await boot({ SEEDANCE_DATA_DIR: at('a') });
    assert.equal(none.first, 'no_volume');
    assert.equal(none.phase, 'degraded');
    assert.equal(existsSync(at('a')), false, '볼륨이 없는데 자료 폴더를 만들었어요');

    const refused = await boot({ SEEDANCE_DATA_DIR: at('b'), SEEDANCE_ALLOW_EPHEMERAL: '0' });
    assert.equal(refused.first, 'no_volume');
    assert.equal(existsSync(at('b')), false);

    const outside = await boot({ RAILWAY_VOLUME_MOUNT_PATH: at('vol'), SEEDANCE_DATA_DIR: at('vol-data') });
    assert.equal(outside.first, 'no_volume');
    assert.equal(existsSync(at('vol-data')), false);
    assert.equal(existsSync(at('vol')), false);

    const mounted = await boot({ RAILWAY_VOLUME_MOUNT_PATH: at('vol') });   // 자료 폴더를 안 정하면 볼륨 자리 그대로
    assert.equal(mounted.config.dataDir, path.resolve(at('vol')));
    assert.equal(mounted.first, 'program_missing', '볼륨 안인데 no_volume 이거나, 없는 프로그램을 알아채지 못했어요');
    assert.equal(existsSync(at('vol', 'hf', 'home')), true);

    const inside = await boot({ RAILWAY_VOLUME_MOUNT_PATH: at('vol2'), SEEDANCE_DATA_DIR: at('vol2', 'data') });
    assert.equal(inside.first, 'program_missing');
    assert.equal(existsSync(at('vol2', 'data', 'hf', 'home')), true);

    const allowed = await boot({ SEEDANCE_DATA_DIR: at('eph'), SEEDANCE_ALLOW_EPHEMERAL: '1' });
    assert.equal(allowed.first, 'program_missing');
    assert.equal(existsSync(at('eph', 'hf', 'home')), true);
  });
});

/* ============================== 막는 문제 · 급한 순서 (spec 6.5 login.gate) ============================== */
group('막는 문제: 어느 것이 먼저인가 · 무엇을 띄우지 않는가', (sub) => {
  sub('설정 문제(config): 503 config — 로그인 확인도 만들기도 하지 않는다', async (t) => {
    const server = await startServer({ problems: ['config'], configIssues: ['SEEDANCE_HF_ACCOUNT'] });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'config');
    await assertHealthProblem(server, 'config');
    const diag = await assertDiagProblem(server, 'config');
    assert.deepEqual(diag.configIssues, ['SEEDANCE_HF_ACCOUNT']);
    const commands = server.allCliCalls().map(commandOf);
    assert.deepEqual(commands.filter((command) => command !== '--version'), [], `설정이 덜 됐는데 띄운 것: ${commands.join(', ')}`);
  });

  sub('프로그램이 없다(없는 파일): 503 program_missing — /health 의 cli 는 false', async (t) => {
    const base = tempDir('login-noprog');
    t.after(() => removeDir(base));
    const server = await startServer({ cli: { command: path.join(base, 'no-such-program'), prefixArgs: [] } });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'program_missing');
    await assertHealthProblem(server, 'program_missing');
    assert.equal((await healthOf(server)).cli, false);
    const diag = await assertDiagProblem(server, 'program_missing');
    assert.equal(diag.cli.found, false);
    assert.deepEqual(server.allCliCalls(), []);
  });

  sub('프로그램 자리를 정하지 않았다(빈 값): 503 program_missing', async (t) => {
    const server = await startServer({ cli: { command: '', prefixArgs: [] } });
    t.after(() => server.close());
    await assertBlocked(server, 'program_missing', [['GET', '/account'], ['POST', '/generate', VIDEO_BODY]]);
    await assertHealthProblem(server, 'program_missing');
    assert.equal((await healthOf(server)).cli, false);
    assert.deepEqual(server.allCliCalls(), []);
  });

  sub('켤 때 --version 을 잠깐 못 띄웠다(EAGAIN — 자원이 모자람): program_missing 이 아니다. 경고 한 줄만 남기고 그대로 켠다', async (t) => {
    const spawnImpl = flakySpawn({ code: 'EAGAIN', when: (command, argv) => argv.includes('--version') });
    const server = await startServer({ spawnImpl });
    t.after(() => server.close());
    assert.equal(spawnImpl.failed, 1, '--version 이 한 번 못 떴다');
    assert.equal(server.app.phase(), 'ready', server.logText());
    const health = await healthOf(server);
    assert.equal(health.ready, true, JSON.stringify(health));
    assert.equal(health.cli, true, '파일은 있다');
    assert.deepEqual(health.problems, []);
    assert.deepEqual(server.lines().filter((line) => line.msg === 'program check failed').map((line) => [line.level, line.reason]), [['warn', 'EAGAIN']]);
    assert.equal(server.lines().some((line) => line.msg === 'program missing'), false, server.logText());
    const account = await server.request('GET', '/account');
    assert.equal(account.status, 200, account.text);
  });

  sub('--version 의 답이 Higgsfield 의 것이 아니다(같은 이름의 다른 프로그램): 판 번호를 지어내지 않고 경고 한 줄 — 막지는 않는다', async (t) => {
    // 이 PC 의 다른 hf.exe 가 하는 답의 모양: 새 판 안내 한 줄(숫자 셋이 든) 다음에 제 판 번호만
    const server = await startServer({ scenario: { '--version': { err: 'A new version of this tool (1.18.0) is available.\n', out: '1.17.0\n' } } });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    const diag = await diagOf(server);
    assert.equal(diag.cli.found, true);
    assert.equal(diag.cli.version, '', '「higgsfield 숫자.숫자.숫자」 줄이 없으면 판을 모른다');
    assert.deepEqual(server.lines().filter((line) => line.msg === 'program is not higgsfield').map((line) => line.level), ['warn']);
    assert.equal(server.lines().some((line) => line.msg === 'program version differs'), false, '판을 모르면 「판이 다르다」고도 하지 않는다');
  });

  sub('순서: no_volume → state → config → program_missing → (auth_unsafe) → hf_login …', async (t) => {
    const base = tempDir('login-order');
    t.after(() => removeDir(base));
    const missing = { command: path.join(base, 'no-such-program'), prefixArgs: [] };
    const order = (list, ...codes) => {
      const at = codes.map((code) => list.indexOf(code));
      assert.ok(at.every((index, i) => index !== -1 && (i === 0 || index > at[i - 1])), `${codes.join(' → ')} 순서가 아니에요: ${JSON.stringify(list)}`);
    };
    const firstOf = async (options) => {
      const server = await startServer(options);
      try {
        const health = await healthOf(server);
        const r = await server.request('POST', '/generate', { body: VIDEO_BODY });
        assert.equal(r.status, 503, r.text);
        assert.equal(r.json.code, health.problems[0], '만들기가 받은 문제와 /health 의 첫 문제가 달라요');
        return health.problems;
      } finally { await server.close(); }
    };
    // 볼륨이 없으면 다른 것은 보지도 않는다
    assert.equal((await firstOf({ volume: 'elsewhere', state: 'broken{', stateBak: 'broken{', problems: ['config'], cli: missing, paused: true }))[0], 'no_volume');
    // 오늘 만든 수를 못 읽었다 + 설정 문제
    assert.equal((await firstOf({ state: 'broken{', stateBak: 'broken{', problems: ['config'], configIssues: ['PORT'], paused: true }))[0], 'state');
    // 설정 문제 + 프로그램 없음 + 멈춤
    const third = await firstOf({ problems: ['config'], configIssues: ['PORT'], cli: missing, paused: true });
    order(third, 'config', 'program_missing', 'paused');
    assert.equal(third[0], 'config');
    // 프로그램 없음 + 로그인 없음 + 멈춤
    const fourth = await firstOf({ cli: missing, login: 'none', paused: true });
    assert.equal(fourth[0], 'program_missing');
    order(fourth, 'program_missing', 'paused');
    // 로그인 없음 + 멈춤: 만들기는 로그인 문제를 먼저 듣는다
    const fifth = await firstOf({ login: 'none', paused: true });
    assert.equal(fifth[0], 'hf_login');
    order(fifth, 'hf_login', 'paused');
  });

  sub('로그인 확인 서버가 위험하게 설정돼 있으면(auth_unsafe): 로그인 문제보다 먼저 알린다', async (t) => {
    const server = await startServer({ login: 'none' });
    t.after(() => server.close());
    await server.issuer.setMode('accepts-everything');   // 가짜 통행증도 받는 발급처 → 서버의 자기 점검이 「위험」으로 본다
    const r = await server.request('GET', '/account');
    assert.equal(r.status, 503, r.text);
    assert.deepEqual(r.json, { error: TEXT.auth_unsafe, code: 'auth_unsafe' });
    const health = await healthOf(server);
    assert.deepEqual(health.problems.slice(0, 2), ['auth_unsafe', 'hf_login'], JSON.stringify(health.problems));
    assert.equal(health.notice, TEXT.auth_unsafe);
  });

  sub('아직 켜는 중: 503 not_ready(Retry-After 15) — 프로그램을 띄우지 않는다. 다 켜지면 답한다', async (t) => {
    const server = await startServer({ start: false });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'starting');
    await assertBlocked(server, 'not_ready');
    const health = await healthOf(server);
    assert.equal(health.ready, false);
    assert.deepEqual(health.problems, ['not_ready']);
    assert.equal(health.notice, TEXT.not_ready);
    assert.equal((await diagOf(server)).phase, 'starting');
    assert.deepEqual(server.allCliCalls(), [], '켜기 전인데 프로그램을 띄웠어요');
    await server.start();
    await server.start();   // 두 번 불러도 켜는 일은 한 번
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.allCliCalls().map(commandOf), ['--version', 'workspace list', 'account status']);
    const account = await server.request('GET', '/account');
    assert.equal(account.status, 200, account.text);
    assert.deepEqual((await healthOf(server)).problems, []);
  });

  sub('멈춰 둔 서버(paused): 만들기만 503 paused — 읽기는 되고, 만들기 프로그램은 뜨지 않는다', async (t) => {
    const server = await startServer({ paused: true });
    t.after(() => server.close());
    server.resetCalls();
    for (const [method, route, body] of CREATES) {
      const r = await server.request(method, route, { body });
      assert.equal(r.status, 503, `${method} ${route}: ${r.text}`);
      assert.deepEqual(r.json, { error: TEXT.paused, code: 'paused' });
      assert.equal(r.headers['retry-after'], undefined);
    }
    const account = await server.request('GET', '/account');
    assert.equal(account.status, 200, account.text);
    const cost = await server.request('GET', costOf(5));
    assert.equal(cost.status, 200, cost.text);
    const health = await healthOf(server);
    assert.equal(health.ready, false);
    assert.deepEqual(health.problems, ['paused']);
    assert.equal(health.notice, TEXT.paused);
    const diag = await diagOf(server);
    assert.equal(diag.paused, true);
    assert.equal(diag.usage.video.count, 0);
    assert.equal(diag.usage.board.count, 0);
    assert.deepEqual(named(server.cliCalls(), 'generate create'), []);
  });
});

/* ============================== 작업공간 (spec 6.5 의 6단계: 추측하지 않는다) ============================== */
const WS_A = { id: FAKE_WORKSPACE.id, name: 'Maker Team', plan_type: 'team', credits: 10, is_selected: false, user_role: 'owner' };
const WS_B = { id: 'd0000002-0000-4000-8000-000000000002', name: 'Second Team', plan_type: 'free', credits: 99999, is_selected: true, user_role: 'member' };
const WS_C = { id: 'd0000003-0000-4000-8000-00000000000c', name: null, plan_type: 'team', credits: 5, is_selected: false, user_role: 'member' };
const ACCOUNT_CREDITS = 4321.5;   // 가짜 프로그램의 account status 가 주는 크레딧

group('작업공간: 정해 둔 것(이름 · id) 또는 하나뿐일 때만 고른다', (sub) => {
  const PICKS = [
    { name: '하나뿐이면 그것', rows: [WS_B], setting: '', pick: WS_B },
    { name: '이름이 없는(null) 작업공간 하나', rows: [WS_C], setting: '', pick: WS_C },
    { name: '여럿 + 이름으로', rows: [WS_A, WS_B, WS_C], setting: 'Second Team', pick: WS_B },
    { name: '여럿 + 이름 (대소문자 · 목록 쪽 앞뒤 공백이 달라도)', rows: [WS_A, { ...WS_B, name: '  Second Team ' }, WS_C], setting: 'SECOND team', pick: WS_B },
    { name: '여럿 + id 로', rows: [WS_A, WS_B, WS_C], setting: WS_C.id, pick: WS_C },
    { name: '여럿 + id (대문자로 적어도)', rows: [WS_A, WS_B, WS_C], setting: WS_C.id.toUpperCase(), pick: WS_C },
    { name: '하나뿐 + 그 이름', rows: [WS_A], setting: 'maker team', pick: WS_A },
  ];
  for (const one of PICKS) {
    sub(`고른다: ${one.name}`, async (t) => {
      const server = await startServer({ workspace: one.setting, scenario: { 'workspace list': { out: one.rows } } });
      t.after(() => server.close());
      assert.equal(server.app.phase(), 'ready', server.logText());
      const account = await server.request('GET', '/account');
      assert.equal(account.status, 200, account.text);
      // /account 의 작업공간 이름은 정해 둔 서버만 보여 준다 — 도우미와 같다(tools/hf-helper.mjs:468-473, parity.test.mjs 가 견준다).
      // 정해 두지 않은 서버가 무엇을 골랐는지는 아래 /diag 와 프로그램에 넘긴 작업공간으로 본다
      assert.equal(account.json.workspace.trim(), one.setting && one.pick.name ? one.pick.name.trim() : '');
      assert.equal(account.json.workspaceError, '');
      // 작업공간을 정해 둔 서버는 그 작업공간의 크레딧, 아니면 계정의 크레딧 (도우미와 같다)
      assert.equal(account.json.credits, one.setting ? one.pick.credits : ACCOUNT_CREDITS);
      for (const route of ['/list', costOf(5)]) {
        const r = await server.request('GET', route);
        assert.equal(r.status, 200, `${route}: ${r.text}`);
      }
      const diag = await diagOf(server);
      assert.equal(diag.login.workspace.id, one.pick.id);
      assert.equal(diag.login.workspace.name.trim(), one.pick.name ? one.pick.name.trim() : '');
      assert.equal('workspaces' in diag, false, '작업공간 문제가 없으면 목록을 보여 주지 않아요');
      const gated = server.allCliCalls().filter((call) => !['--version', 'workspace list'].includes(commandOf(call)));
      assert.ok(gated.length >= 3, gated.map(commandOf).join(', '));
      for (const call of gated) assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, one.pick.id, `${commandOf(call)} 에 넘긴 작업공간`);
    });
  }

  const NO_PICK = [
    { name: '여럿인데 정해 둔 것이 없다 — 「선택됨」 표시나 크레딧이 많은 것이 있어도 고르지 않는다', rows: [WS_A, WS_B, WS_C], setting: '' },
    { name: '정해 둔 이름이 목록에 없다', rows: [WS_A, WS_B], setting: 'Third Team' },
    { name: '정해 둔 id 가 목록에 없다', rows: [WS_A, WS_B], setting: 'd0000009-0000-4000-8000-000000000009' },
    { name: '하나뿐이지만 정해 둔 것과 다르다', rows: [WS_A], setting: 'Second Team' },
    { name: '이름의 앞부분만 같다', rows: [WS_A, WS_B], setting: 'Second' },
    { name: '작업공간이 하나도 없다', rows: [], setting: '' },
  ];
  for (const one of NO_PICK) {
    sub(`고르지 않는다: ${one.name} → 503 hf_workspace`, async (t) => {
      const server = await startServer({ workspace: one.setting, scenario: { 'workspace list': { out: one.rows } } });
      t.after(() => server.close());
      assert.equal(server.app.phase(), 'degraded');
      await assertBlocked(server, 'hf_workspace');
      await assertHealthProblem(server, 'hf_workspace');
      const diag = await assertDiagProblem(server, 'hf_workspace');
      const shown = one.rows.map((row) => ({ id: row.id, name: row.name || '', plan: row.plan_type, selected: row.is_selected }));
      if (one.rows.length) assert.deepEqual(diag.workspaces, shown, '관리자가 고를 수 있게 목록을 보여 줘야 해요');
      else assert.deepEqual(diag.workspaces || [], []);
      assert.deepEqual(diag.login.workspace, { name: '', id: '' });
      // 못 골랐으면 작업공간이 필요한 명령은 하나도 띄우지 않는다 (아무 작업공간으로나 계정을 확인하지 않는다)
      const calls = server.allCliCalls();
      assert.deepEqual(calls.map(commandOf).filter((command) => !['--version', 'workspace list'].includes(command)), []);
      for (const call of calls) assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, null, `${commandOf(call)} 에 작업공간을 넘겼어요`);
      assertNoForbiddenCommands(calls, 'workspace set 으로 고르면 안 된다');
    });
  }

  sub('모든 명령에 작업공간 번호를 변수로 넘긴다 — workspace list 와 --version 만 빼고. workspace set · auth login · auth logout 은 없다', async (t) => {
    const server = await startServer({ timing: { accountTtlMs: 0, workspaceTtlMs: 0 } });
    t.after(() => server.close());
    const ok = async (method, route, options, status = 200) => {
      const r = await server.request(method, route, options);
      assert.equal(r.status, status, `${method} ${route}: ${r.text}`);
      return r.json;
    };
    await ok('GET', '/account');
    await ok('GET', '/accounts');
    await ok('GET', '/list');
    await ok('GET', costOf(5));
    await ok('GET', '/storyboard/cost?aspect_ratio=16:9');
    await ok('POST', '/generate', { body: VIDEO_BODY });
    await ok('POST', '/generate', { body: { draft_job_id: 'a0000002-0000-4000-8000-000000000002' } });   // 초안 확정 → generate get + create
    const board = await ok('POST', '/storyboard', { body: BOARD_BODY });
    await ok('GET', '/storyboard/list');
    await ok('GET', `/storyboard/image?id=${board.id}`, {}, 409);   // 가짜 프로그램은 이 번호를 모른다 → 「아직」
    const calls = server.allCliCalls();
    const seen = new Set(calls.map(commandOf));
    for (const command of ['--version', 'workspace list', 'account status', 'generate list', 'generate cost', 'generate create', 'generate get']) {
      assert.ok(seen.has(command), `시험이 ${command} 를 한 번도 띄우지 못했어요: ${[...seen].join(', ')}`);
    }
    for (const call of calls) {
      const command = commandOf(call);
      const names = call.envKeys.map((name) => name.toUpperCase());
      if (command === '--version' || command === 'workspace list') {
        assert.equal(names.includes('HIGGSFIELD_WORKSPACE_ID'), false, `${command} 에는 작업공간 번호를 넘기지 않아요`);
      } else {
        assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id, `${command} 에 작업공간 번호가 없어요`);
      }
      assert.equal(existsSync(server.paths.config), false, '작업공간을 설정 파일(config.json)에 적으면 안 돼요 — 매번 변수로 넘긴다');
    }
    assertNoForbiddenCommands(calls, '모든 경로를 한 번씩');
  });
});

/* ============================== 계정 (정해진 계정이 아니면 멈춘다) ============================== */
group('계정: 정해진 Higgsfield 계정이 아니면 503 hf_account — accountOk:false 로 답하지 않는다', (sub) => {
  sub('켤 때 다른 계정이면: 503 hf_account, 이메일은 가린 채로만 보인다', async (t) => {
    const server = await startServer({ account: 'owner@example.com' });   // 가짜 프로그램의 계정은 maker-team@example.com
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    const seen = [];
    for (const [method, route, body] of GATED) {
      const r = await server.request(method, route, body ? { body } : {});
      assert.equal(r.status, 503, `${method} ${route}: ${r.text}`);
      assert.deepEqual(r.json, { error: TEXT.hf_account, code: 'hf_account' });
      assert.equal('accountOk' in r.json, false);
      seen.push(r.text, JSON.stringify(r.headers));
    }
    await assertHealthProblem(server, 'hf_account');
    const diag = await assertDiagProblem(server, 'hf_account');
    // 처방은 변수의 이메일을 「먼저」 확인하게 한다 — 변수가 틀렸을 때 멀쩡한 로그인을 다시 만들지 않도록
    assert.match(diag.problems[0].fix, /SEEDANCE_HF_ACCOUNT.*확인/, diag.problems[0].fix);
    assert.equal(diag.login.account, 'ma***@example.com');
    seen.push(JSON.stringify(diag), JSON.stringify(await healthOf(server)), server.logText());
    assert.deepEqual(emailsIn(seen.join('\n')), [], '이메일 주소가 가려지지 않고 나갔어요');
    // 계정이 다르면 만들기 · 읽기 프로그램을 띄우지 않는다
    assert.deepEqual(server.allCliCalls().map(commandOf), ['--version', 'workspace list', 'account status']);
  });

  sub('이메일의 대소문자만 다르면 같은 계정이다', async (t) => {
    const server = await startServer({ scenario: { 'account status': { out: { credits: 12, email: 'Maker-Team@Example.COM', subscription_plan_type: 'team' } } } });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    const account = await server.request('GET', '/account');
    assert.equal(account.status, 200, account.text);
    assert.equal(account.json.accountOk, true);
    assert.equal(account.json.credits, 12);
  });

  sub('돌던 중에 계정이 바뀌면: 그 요청부터 503 hf_account, 뒤의 요청은 프로그램을 띄우지 않는다 → 제 계정으로 돌아오면 다시 확인해 풀린다', async (t) => {
    const server = await startServer({ timing: { accountTtlMs: 0, reverifyMs: 600, lostRecheckMs: 600 } });
    t.after(() => server.close());
    const fine = await server.request('GET', '/account');
    assert.equal(fine.status, 200, fine.text);
    assert.equal(fine.json.accountOk, true);
    assert.equal(fine.json.account, 'ma***@example.com');
    assert.equal(fine.json.lockedAccount, 'ma***@example.com');
    server.setScenario({ 'account status': { out: { credits: 1, email: 'someone-else@example.com', subscription_plan_type: 'free' } } });
    const texts = [];
    await waitFor(async () => {
      const r = await server.request('GET', '/account');
      texts.push(r.text);
      assert.notEqual(r.json && r.json.accountOk, false, '다른 계정인데 accountOk:false 로 답했어요 — 503 hf_account 여야 해요');
      if (r.status === 200) { assert.equal(r.json.account, 'ma***@example.com', '다른 계정의 정보를 보여 줬어요'); return false; }
      assert.equal(r.status, 503, r.text);
      assert.deepEqual(r.json, { error: TEXT.hf_account, code: 'hf_account' });
      return true;
    }, { timeoutMs: 20_000, intervalMs: 50, message: '계정이 바뀐 것을 알아채지 못했어요' });
    await assertBlocked(server, 'hf_account');
    await assertHealthProblem(server, 'hf_account');
    const diag = await assertDiagProblem(server, 'hf_account');
    assert.equal(diag.login.account, 'so***@example.com');
    const during = server.allCliCalls().map(commandOf);
    assert.equal(during.some((command) => command.startsWith('generate')), false, `다른 계정으로 만들기 · 읽기를 띄웠어요: ${during.join(', ')}`);
    texts.push(JSON.stringify(diag), server.logText());
    assert.deepEqual(emailsIn(texts.join('\n')), [], '다른 계정의 이메일이 가려지지 않고 나갔어요');
    // 제 계정으로 돌아왔다 → 다시 확인하는 때가 오면 풀린다
    server.setScenario({});
    await ready(server);
    const back = await server.request('GET', '/account');
    assert.equal(back.status, 200, back.text);
    assert.equal(back.json.accountOk, true);
  });

  sub('계정 · 크레딧은 20초 기억하고, 여럿이 함께 물어도 한 번만 묻는다 — 만든 뒤에는 새로 묻는다', async (t) => {
    const server = await startServer();
    t.after(() => server.close());
    const burst = async (count) => {
      const all = await Promise.all(Array.from({ length: count }, () => server.request('GET', '/account')));
      for (const r of all) assert.equal(r.status, 200, r.text);
      return all;
    };
    const asked = (command) => named(server.cliCalls(), command).length;
    server.resetCalls();
    await burst(10);
    assert.ok(asked('account status') <= 1, `처음 열 번에 account status 를 ${asked('account status')}번 띄웠어요`);
    server.clock.advance(15_000);   // 20초 안: 묻지 않는다
    server.resetCalls();
    await burst(5);
    assert.deepEqual(server.cliCommands(), []);
    server.clock.advance(6_000);    // 20초가 지났다: 열 명이 함께 물어도 한 번
    server.resetCalls();
    await burst(10);
    assert.equal(asked('account status'), 1);
    assert.ok(asked('workspace list') <= 1);
    server.resetCalls();
    const made = await server.request('POST', '/generate', { body: VIDEO_BODY });
    assert.equal(made.status, 200, made.text);
    const [after] = await burst(1);
    assert.equal(after.json.usedToday, 1, '오늘 만든 수는 언제나 지금 값이어야 해요');
    assert.equal(asked('account status'), 1, '만든 뒤에는 크레딧을 새로 물어야 해요');
  });
});

/* ============================== 로그인이 풀렸을 때 · 연결이 안 될 때 (T16) ============================== */
group('로그인 풀림: 바로 막고, 요청마다 프로그램을 띄우지 않는다 (401 은 쓰지 않는다)', (sub) => {
  const AUTH_TEXTS = {
    'not authenticated': 'Error: not authenticated\n',
    'Session expired': 'Error: Session expired, please sign in again\n',
    '401 Unauthorized': 'Error: request failed: 401 Unauthorized\n',
    '로그인이 필요합니다': 'Error: 로그인이 필요합니다\n',
    '세션이 만료되었습니다': 'Error: 세션이 만료되었습니다\n',
    '색을 입힌 not authenticated': '\u001b[31mError:\u001b[0m not authenticated\n',
  };
  for (const [name, err] of Object.entries(AUTH_TEXTS)) {
    sub(`프로그램이 「${name}」: 503 hf_login — 그 뒤로는 어느 요청도 프로그램을 띄우지 않는다`, async (t) => {
      const server = await startServer({ scenario: { 'generate list': { code: 1, err } } });
      t.after(() => server.close());
      assert.equal(server.app.phase(), 'ready', server.logText());
      const lost = await server.request('GET', '/list');
      assert.equal(lost.status, 503, `로그인이 풀린 것은 401 이 아니라 503 이에요: ${lost.status} ${lost.text}`);
      assert.deepEqual(lost.json, { error: TEXT.hf_login, code: 'hf_login' });
      assert.equal(server.app.phase(), 'degraded');
      await assertHealthProblem(server, 'hf_login');
      server.resetCalls();
      await assertBlocked(server, 'hf_login');
      assert.deepEqual(server.cliCommands(), [], '로그인이 풀린 뒤에도 프로그램을 띄웠어요');
      const diag = await assertDiagProblem(server, 'hf_login');
      assert.equal(diag.login.file, true);
      assert.equal(diag.usage.video.count, 0);
      assert.equal(diag.usage.board.count, 0);
    });
  }

  sub('풀리는 순간 함께 들어온 같은 요청 스무 개: 프로그램은 한 번만 뜨고 모두 503 hf_login', async (t) => {
    const server = await startServer({ scenario: { 'generate list': { code: 1, err: 'Error: not authenticated\n', delayMs: 300 } } });
    t.after(() => server.close());
    server.resetCalls();
    const all = await Promise.all(Array.from({ length: 20 }, () => server.request('GET', '/list')));
    for (const r of all) {
      assert.equal(r.status, 503, r.text);
      assert.equal(r.json.code, 'hf_login');
    }
    assert.deepEqual(server.cliCommands(), ['generate list']);
  });

  sub('만들기에서 「not authenticated」: 503 hf_login, 오늘 만든 수는 되돌린다 — 다음 만들기는 프로그램을 띄우지 않는다', async (t) => {
    const server = await startServer({ scenario: { 'generate create': { code: 1, err: 'Error: not authenticated\n' } } });
    t.after(() => server.close());
    server.resetCalls();
    const first = await server.request('POST', '/generate', { body: VIDEO_BODY });
    assert.equal(first.status, 503, first.text);
    assert.deepEqual(first.json, { error: TEXT.hf_login, code: 'hf_login' });
    assert.deepEqual(server.cliCommands(), ['generate create']);
    assert.equal(server.files.readState().video.count, 0, '만들어지지 않았으니 오늘 만든 수를 되돌려야 해요');
    assert.equal(server.files.readState().video.seconds, 0);
    await assertHealthProblem(server, 'hf_login');
    server.resetCalls();
    await assertBlocked(server, 'hf_login');
    assert.deepEqual(server.cliCommands(), []);
    assert.equal((await diagOf(server)).usage.video.count, 0);
  });

  sub('「응답 없음 + 로그인하라는 힌트」인데 로그인 파일이 그대로다: 읽기는 503 hf_unreachable(Retry-After 60) · 만들기는 504 unknown_state — 로그인이 풀린 것이 아니다', async (t) => {
    const server = await startServer({ scenario: { 'generate list': { code: 2, err: NO_RESPONSE }, 'generate create': { code: 2, err: NO_RESPONSE } } });
    t.after(() => server.close());
    const list = await server.request('GET', '/list');
    assert.equal(list.status, 503, list.text);
    assert.deepEqual(list.json, { error: TEXT.hf_unreachable, code: 'hf_unreachable' });
    assert.equal(list.headers['retry-after'], '60');
    // 만들기는 요청을 보낸 뒤 답만 못 받았을 수 있다 → 접수됐는지 모른다. 자리를 두고, 「먼저 확인」으로 안내한다
    const made = await server.request('POST', '/generate', { body: VIDEO_BODY });
    assert.equal(made.status, 504, made.text);
    assert.deepEqual(made.json, { error: TEXT.unknown_state, code: 'unknown_state' });
    assert.equal(made.headers['retry-after'], undefined);
    assert.equal(server.files.readState().video.count, 1, '접수됐을 수 있으니 오늘 만든 수를 그대로 둬요');
    // 풀린 것이 아니다: 여전히 준비 상태이고, 다음 요청은 프로그램을 띄운다
    assert.equal(server.app.phase(), 'ready');
    const health = await healthOf(server);
    assert.equal(health.ready, true, JSON.stringify(health));
    assert.deepEqual(health.problems, []);
    server.resetCalls();
    const cost = await server.request('GET', costOf(5));
    assert.equal(cost.status, 200, cost.text);
    assert.deepEqual(server.cliCommands(), ['generate cost']);
    assert.equal(existsSync(server.paths.credentials), true);
  });

  sub('같은 말인데 로그인 파일이 사라졌다: 503 hf_login — 다시 확인하지 않는다. 새 씨앗으로 다시 켜야만 돌아온다', async (t) => {
    const server = await startServer({ timing: { lostRecheckMs: 300 }, scenario: { 'generate list': { code: 2, err: NO_RESPONSE, deleteCredentials: true } } });
    t.after(() => server.close());
    const lost = await server.request('GET', '/list');
    assert.equal(lost.status, 503, lost.text);
    assert.deepEqual(lost.json, { error: TEXT.hf_login, code: 'hf_login' });
    assert.equal(existsSync(server.paths.credentials), false);
    await assertHealthProblem(server, 'hf_login');
    server.resetCalls();
    await sleep(1300);   // 다시 확인하는 간격(0.3초)의 네 배
    await assertBlocked(server, 'hf_login', [['GET', '/account'], ['POST', '/generate', VIDEO_BODY]]);
    assert.deepEqual(server.cliCommands(), [], '로그인 파일이 없는데 프로그램을 띄웠어요 (파일이 없으면 새 씨앗만이 답이다)');
    assert.equal((await diagOf(server)).login.file, false);
    // 새 배포: 새 씨앗
    server.setScenario({});
    await server.restart({ seed: { tag: 'rescue' } });
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), server.seed.credentials);
    const list = await server.request('GET', '/list');
    assert.equal(list.status, 200, list.text);
  });

  sub('풀렸다고 본 뒤에도 파일이 남아 있으면 (5분마다) 다시 확인해 스스로 돌아온다', async (t) => {
    const server = await startServer({ timing: { lostRecheckMs: 500 } });
    t.after(() => server.close());
    const refused = { code: 1, err: 'Error: not authenticated\n' };
    server.setScenario({ 'generate list': [{ times: 1, ...refused }], 'workspace list': [{ times: 2, ...refused }] });
    server.resetCalls();
    const lost = await server.request('GET', '/list');
    assert.equal(lost.status, 503, lost.text);
    assert.equal(lost.json.code, 'hf_login');
    await ready(server);   // 다시 확인 세 번째에 풀린다 (두 번은 여전히 거절)
    const calls = server.cliCalls();
    const failing = named(calls, 'generate list')[0];
    const checks = named(calls, 'workspace list');
    assert.equal(checks.length, 3, `다시 확인한 횟수: ${calls.map(commandOf).join(', ')}`);
    for (const gap of gapsOf([failing, ...checks])) assert.ok(gap >= 500 - EARLY, `다시 확인이 너무 빨라요: ${gap}ms (간격 500ms)`);
    assert.deepEqual(calls.map(commandOf), ['generate list', 'workspace list', 'workspace list', 'workspace list', 'account status'], '풀려 있는 동안에는 확인 말고 아무것도 띄우지 않아요');
    assert.equal(server.app.phase(), 'ready');
    const list = await server.request('GET', '/list');
    assert.equal(list.status, 200, list.text);
  });

  sub('켤 때 로그인 파일이 없다: hf_login — 프로그램 확인 말고는 띄우지 않는다', async (t) => {
    const server = await startServer({ login: 'none' });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'hf_login');
    await assertHealthProblem(server, 'hf_login');
    const diag = await assertDiagProblem(server, 'hf_login');
    assert.equal(diag.login.file, false);
    assert.equal(diag.cli.found, true);
    assert.equal(diag.cli.version, '1.1.20');
    assert.deepEqual(server.allCliCalls().map(commandOf), ['--version']);
  });

  sub('켤 때 「로그인이 필요합니다」: hf_login — 계정 확인까지 가지 않고, 요청은 프로그램을 띄우지 않는다', async (t) => {
    const server = await startServer({ scenario: { 'workspace list': { code: 1, err: 'Error: 로그인이 필요합니다\n' } } });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    assert.deepEqual(server.allCliCalls().map(commandOf), ['--version', 'workspace list']);
    server.resetCalls();
    await assertBlocked(server, 'hf_login');
    await assertHealthProblem(server, 'hf_login');
    assert.deepEqual(server.cliCommands(), []);
  });

  sub('켤 때 연결이 안 된다: 503 hf_unreachable — 간격을 늘려 가며(30초 → 60초 → 120초 → 5분) 다시 확인하고, 되면 준비된다', async (t) => {
    const server = await startServer({ timing: { verifyRetryMs: [200, 500, 900] }, scenario: { 'workspace list': { code: 2, err: NO_RESPONSE } } });
    t.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'hf_unreachable');
    await assertHealthProblem(server, 'hf_unreachable');
    const checks = () => named(server.allCliCalls(), 'workspace list');
    await waitFor(() => checks().length >= 5, { timeoutMs: 30_000, message: () => `다시 확인하지 않았어요: ${server.logText()}` });
    const gaps = gapsOf(checks());
    for (const [i, least] of [200, 500, 900, 900].entries()) assert.ok(gaps[i] >= least - EARLY, `${i + 1}번째 다시 확인까지 ${gaps[i]}ms (적어도 ${least}ms)`);
    // 연결이 안 되는 동안 띄운 것은 확인뿐이다 (막힌 요청들은 아무것도 띄우지 않았다)
    assert.deepEqual([...new Set(server.allCliCalls().map(commandOf))].sort(), ['--version', 'workspace list']);
    assert.equal(existsSync(server.paths.credentials), true);
    server.setScenario({});
    await ready(server);
    assert.equal(server.app.phase(), 'ready');
    const account = await server.request('GET', '/account');
    assert.equal(account.status, 200, account.text);
  });

  sub('6시간마다(여기서는 0.5초) 다시 확인한다 — 그때 로그인이 풀렸으면 hf_login', async (t) => {
    const server = await startServer({ timing: { reverifyMs: 500 } });
    t.after(() => server.close());
    const checks = () => named(server.allCliCalls(), 'workspace list');
    await waitFor(() => checks().length >= 3 && named(server.allCliCalls(), 'account status').length >= 3, { timeoutMs: 30_000, message: () => `다시 확인하지 않았어요: ${server.logText()}` });
    for (const gap of gapsOf(checks())) assert.ok(gap >= 500 - EARLY, `다시 확인이 너무 빨라요: ${gap}ms`);
    for (const call of named(server.allCliCalls(), 'account status')) assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id);
    assert.equal(server.app.phase(), 'ready');
    assert.deepEqual((await healthOf(server)).problems, []);
    server.setScenario({ 'workspace list': { code: 1, err: 'Error: session expired\n' } });
    await waitFor(async () => (await healthOf(server)).problems[0] === 'hf_login', { timeoutMs: 20_000, intervalMs: 50, message: '다시 확인에서 로그인이 풀린 것을 알아채지 못했어요' });
    server.resetCalls();
    await assertBlocked(server, 'hf_login');
    assert.deepEqual(server.cliCommands().filter((command) => command !== 'workspace list'), [], '풀린 뒤에는 확인 말고 아무것도 띄우지 않아요');
  });

  sub('다시 확인할 때 연결만 안 되는 것이면: 로그인이 풀렸다고 하지 않는다 — 연결이 돌아오면 그대로 준비 상태', async (t) => {
    const server = await startServer({ timing: { reverifyMs: 400, verifyRetryMs: [300, 300] } });
    t.after(() => server.close());
    server.resetCalls();
    server.setScenario({ 'workspace list': { code: 2, err: NO_RESPONSE } });
    await waitFor(() => named(server.cliCalls(), 'workspace list').length >= 2, { timeoutMs: 30_000, message: () => `다시 확인하지 않았어요: ${server.logText()}` });
    const health = await healthOf(server);
    assert.equal(health.problems.includes('hf_login'), false, `연결 문제를 로그인 풀림으로 봤어요: ${JSON.stringify(health.problems)}`);
    assert.equal(existsSync(server.paths.credentials), true);
    server.setScenario({});
    await ready(server);
    const list = await server.request('GET', '/list');
    assert.equal(list.status, 200, list.text);
  });

  const NO_WORKSPACE = {
    'No workspace selected': 'Error: No workspace selected.\nHint: Run: hf workspace set <workspace_id>\n',
    'workspace was not found': 'Error: Selected workspace was not found or is not available to your account.\n',
  };
  for (const [name, err] of Object.entries(NO_WORKSPACE)) {
    sub(`프로그램이 「${name}」: 503 hf_workspace — workspace set 을 부르지 않고 작업공간을 다시 고른다`, async (t) => {
      const server = await startServer();
      t.after(() => server.close());
      server.setScenario({ 'generate list': [{ times: 1, code: 4, err }], 'generate create': [{ times: 1, code: 4, err }] });
      server.resetCalls();
      const r = await server.request('GET', '/list');
      assert.equal(r.status, 503, r.text);
      assert.deepEqual(r.json, { error: TEXT.hf_workspace, code: 'hf_workspace' });
      await waitFor(() => server.cliCommands().includes('workspace list'), { timeoutMs: 20_000, message: () => `작업공간을 다시 고르지 않았어요: ${server.cliCommands().join(', ')}` });
      await ready(server);
      const list = await server.request('GET', '/list');
      assert.equal(list.status, 200, list.text);
      // 만들기에서 같은 답: 503 hf_workspace, 오늘 만든 수는 되돌린다
      const made = await server.request('POST', '/generate', { body: VIDEO_BODY });
      assert.equal(made.status, 503, made.text);
      assert.deepEqual(made.json, { error: TEXT.hf_workspace, code: 'hf_workspace' });
      assert.equal(server.files.readState().video.count, 0);
      await ready(server);
      assertNoForbiddenCommands(server.allCliCalls(), name);
      assert.equal(existsSync(server.paths.config), false);
    });
  }

  sub('크레딧이 부족하다는 답: 402 hf_credits — 로그인은 그대로이고 오늘 만든 수는 되돌린다', async (t) => {
    const server = await startServer({
      scenario: {
        'generate create': [{ times: 1, code: 1, err: 'Error: insufficient credits\n' }, { times: 1, code: 1, err: 'Error: 크레딧이 부족합니다\n' }],
        'generate cost seedance_2_5 --prompt=cost --duration=7': { code: 1, err: 'Error: not enough credits\n' },
      },
    });
    t.after(() => server.close());
    for (const prompt of ['첫 번째 바닷가', '두 번째 바닷가']) {
      const made = await server.request('POST', '/generate', { body: { ...VIDEO_BODY, prompt } });
      assert.equal(made.status, 402, made.text);
      assert.deepEqual(made.json, { error: TEXT.hf_credits, code: 'hf_credits' });
    }
    assert.equal(server.files.readState().video.count, 0);
    const cost = await server.request('GET', costOf(7));
    assert.equal(cost.status, 402, cost.text);
    assert.deepEqual(cost.json, { error: TEXT.hf_credits, code: 'hf_credits' });
    const health = await healthOf(server);
    assert.equal(health.ready, true, JSON.stringify(health));
    const made = await server.request('POST', '/generate', { body: { ...VIDEO_BODY, prompt: '세 번째 바닷가' } });
    assert.equal(made.status, 200, made.text);
    assert.equal(server.files.readState().video.count, 1);
  });
});
