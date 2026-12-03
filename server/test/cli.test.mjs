// Higgsfield 프로그램을 띄우는 자리 시험 — spec 6.3(실행 · 줄 세우기), 6.4(실패 가르기 · 원문 한 줄 · 가리기), 9.2 의 T12 · scheduler.
// 지키려는 것: 자식 프로그램은 서버의 비밀 값을 보지 못한다 · 토큰을 갱신할 때는 한 번에 하나만 돈다 · 줄이 차면 띄우지 않고 거절한다.
// createCli 를 직접 만들어 가짜 CLI(fake-cli.cjs)를 띄운다. 「원문 한 줄」만 서버를 띄워 실제 답 문장으로 본다.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { classify, createCli } from '../src/cli.mjs';
import { redact } from '../src/log.mjs';
import { FAKE_CLI_FILE, FAKE_WORKSPACE, createClock, flakySpawn, makeCredentials, sleep, startServer, waitFor } from './helpers/harness.mjs';
import { readCliLog, writeScenario } from './helpers/oracle.mjs';
import { FIXED_CHILD_ENV, collectLog, removeDir, stubCli, tempDir, unexpectedEnvNames } from './helpers/login-util.mjs';

const MB = 1024 * 1024;
const JOB = (n) => `a1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CREATE = (n) => ['generate', 'create', 'seedance_2_5', `--prompt=${n}`];
const withoutFlags = (argv) => argv.filter((arg) => arg !== '--json' && arg !== '--no-color');
const nameOf = (record) => withoutFlags(record.argv).slice(0, 2).join(' ');

// 임시 자료 폴더 + 가짜 CLI 기록 · 시나리오 + createCli 하나. login: {} 로그인 파일을 쓴다(30일짜리) · null 안 쓴다 · 글자면 그대로
function setup(t, { scenario = {}, concurrency = {}, timing = {}, login = {}, clock = createClock(), workspace = FAKE_WORKSPACE.id, program, spawnImpl } = {}) {
  const root = tempDir('cli');
  const dataDir = path.join(root, 'data');
  const hf = path.join(dataDir, 'hf');
  mkdirSync(path.join(hf, 'home'), { recursive: true });
  const logFile = path.join(root, 'cli.log');
  const scenarioFile = path.join(root, 'scenario.json');
  writeFileSync(logFile, '');
  writeScenario(scenarioFile, scenario);
  const credentials = path.join(hf, 'credentials.json');
  const writeLogin = (value = {}) => writeFileSync(credentials, typeof value === 'string' ? value : JSON.stringify(makeCredentials({ now: clock.now, ...value })));
  if (login !== null) writeLogin(login);
  const sink = collectLog();
  const cli = createCli({
    ...(program || { command: process.execPath, prefixArgs: [FAKE_CLI_FILE] }),
    dataDir, now: clock.now, log: sink.log, concurrency, timing,
    extraEnv: { FAKE_CLI_LOG: logFile, FAKE_CLI_SCENARIO: scenarioFile },
    ...(spawnImpl ? { spawnImpl } : {}),
  });
  if (workspace) cli.setWorkspace(workspace);
  t.after(async () => { cli.stop(); await removeDir(root); });
  return {
    root, dataDir, hf, cli, clock, sink, credentials, writeLogin,
    calls: () => readCliLog(logFile),
    setScenario: (rules) => writeScenario(scenarioFile, rules),
  };
}

// 자식은 기록의 at(뜬 시각)부터 적어도 delayMs 동안 살아 있다 → 그 구간들이 가장 많이 겹친 수 = 「함께 떠 있던 수」(의 아래쪽 값)
function maxOverlap(records, delayMs) {
  const points = [];
  for (const record of records) points.push([record.at, 1], [record.at + delayMs, -1]);
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);   // 같은 시각이면 끝난 것을 먼저 센다
  let alive = 0, most = 0;
  for (const [, step] of points) { alive += step; most = Math.max(most, alive); }
  return most;
}
// 「함께 돈다」를 볼 때 프로그램을 늦추는 시간. 함께 띄운 프로그램들이 실제로 뜨는 때는 조금씩 다르다(컴퓨터가 바쁘면 수백 ms) —
// 그 차이보다 넉넉히 길어야 「함께 떠 있던 수」를 놓치지 않는다
const TOGETHER = 1500;
// 하나씩만 돌았는가: 뜬 시각 순서대로, 앞의 것이 끝난(at + delayMs) 뒤에야 다음 것이 떴다
function assertOneAtATime(records, delayMs, what) {
  const starts = records.map((record) => record.at).sort((a, b) => a - b);
  for (let i = 1; i < starts.length; i += 1) {
    assert.ok(starts[i] - starts[i - 1] >= delayMs - 15, `${what}: ${i}번째와 ${i + 1}번째가 함께 떠 있었어요 (${starts[i] - starts[i - 1]}ms 차이, 한 번에 ${delayMs}ms 걸리는 프로그램)`);
  }
}
const busy = (promise) => promise.then(() => null, (e) => e);
function assertBusy(error, what) {
  assert.ok(error, `${what}: 거절돼야 해요`);
  assert.equal(error.name, 'BusyError', `${what}: ${error && error.stack}`);
  assert.equal(error.spawned, false, `${what}: 띄우지 않았다는 표시(spawned:false)가 있어야 해요`);
}

/* ---------- 띄우기 ---------- */
test('인자 끝에 --json --no-color 를 붙이고(--version 은 빼고), 결과는 { code, out, err, timedOut, truncated, ms }', async (t) => {
  const env = setup(t, { scenario: { 'generate get': { code: 3, err: 'Error: 작업을 찾을 수 없어요\n' } } });
  const status = await env.cli.run(['account', 'status']);
  const version = await env.cli.run(['--version']);
  const missing = await env.cli.run(['generate', 'get', JOB(1)]);
  assert.deepEqual(env.calls().map((call) => call.argv), [
    ['account', 'status', '--json', '--no-color'],
    ['--version'],
    ['generate', 'get', JOB(1), '--json', '--no-color'],
  ]);
  assert.equal(status.code, 0);
  assert.deepEqual(JSON.parse(status.out), { credits: 4321.5, email: 'maker-team@example.com', subscription_plan_type: 'team' });
  assert.equal(status.err, '');
  assert.equal(status.timedOut, false);
  assert.equal(status.truncated, false);
  assert.ok(Number.isFinite(status.ms) && status.ms >= 0, `ms: ${status.ms}`);
  assert.match(version.out, /^higgsfield 1\.1\.20 /);
  // 실패(0 이 아닌 종료)도 던지지 않고 결과로 돌려준다 — 가르는 것은 부르는 쪽이다
  assert.equal(missing.code, 3);
  assert.equal(missing.out, '');
  assert.match(missing.err, /작업을 찾을 수 없어요/);
  assert.equal(missing.timedOut, false);
});

test('인자는 셸을 거치지 않는다 — 줄바꿈 · 빈 줄 · 따옴표 · $() 가 든 프롬프트도 글자 그대로 한 덩어리', async (t) => {
  const env = setup(t);
  const prompt = '골목을 걷는 고양이.\n\n[0-4초] "안녕" 하고 말한다 $(whoami) `id` %PATH% ; rm -rf / && echo \'x\' | more > out.txt --resolution=1080p';
  const r = await env.cli.run(['generate', 'create', 'seedance_2_5', `--prompt=${prompt}`, '--duration=5'], { lane: 'create' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(env.calls()[0].argv, ['generate', 'create', 'seedance_2_5', `--prompt=${prompt}`, '--duration=5', '--json', '--no-color']);
});

test('stdin 은 닫아 둔다 (파이프가 아니다) — 프로그램이 입력을 기다리며 멈추지 않게 (T12)', async (t) => {
  const env = setup(t);
  await env.cli.run(['account', 'status']);
  await env.cli.run(['generate', 'create', 'seedance_2_5'], { lane: 'create' });   // --prompt 가 없는 만들기: 진짜 프로그램은 stdin 이 파이프면 기다린다
  await env.cli.run(['workspace', 'list'], { lane: 'admin' });
  for (const call of env.calls()) {
    assert.equal(call.hasStdin, false, `${nameOf(call)}: stdin 이 파이프예요`);
    assert.notEqual(call.stdin, 'pipe');
  }
  assert.equal(env.calls().length, 3);
});

// 부모(서버)의 환경에 있어도 자식에게는 가면 안 되는 것들
const PARENT_ONLY = {
  HIGGSFIELD_CREDENTIALS_JSON: '{"refresh_token":"parent-only-seed"}', HIGGSFIELD_API_KEY: 'parent-only',
  MAKER_PASSWORD: 'parent-only', MAKER_AUTH_URL: 'https://parent-only.invalid/functions/v1/seedance-maker', MAKER_ANYTHING: '1',
  RAILWAY_VOLUME_MOUNT_PATH: '/parent-only', RAILWAY_SERVICE_NAME: 'parent-only', RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '30', RAILWAY_TOKEN: 'parent-only',
  SEEDANCE_HF_ACCOUNT: 'parent-only@example.com', SEEDANCE_PAUSED: '1', SEEDANCE_DATA_DIR: '/parent-only', SEEDANCE_HF_WORKSPACE: 'parent-only',
  DEEPSEEK_API_KEY: 'parent-only', SUPABASE_SERVICE_ROLE_KEY: 'parent-only', CI: 'true', NODE_OPTIONS: '--no-warnings',
  HTTPS_PROXY: 'http://parent-only.invalid:1', ARBITRARY_PARENT_VARIABLE: 'parent-only',
};
// 허용 목록에 있어 그대로 넘어가야 하는 것들 (값까지)
const PASSED_ON = { LANG: 'ko_KR.UTF-8', LC_ALL: 'ko_KR.UTF-8', SSL_CERT_FILE: '/etc/ssl/certs/test-bundle.pem', SSL_CERT_DIR: '/etc/ssl/test-certs' };

test('자식의 환경 변수는 허용 목록뿐이다 — 씨앗 · MAKER_* · RAILWAY_* · SEEDANCE_* · CI · 그 밖의 부모 변수는 가지 않는다 (T12)', async (t) => {
  const saved = {};
  const planted = { ...PARENT_ONLY, ...PASSED_ON, HIGGSFIELD_WORKSPACE_ID: 'parent-only-workspace', HOME: process.env.HOME || '/parent-home' };
  for (const [name, value] of Object.entries(planted)) { saved[name] = process.env[name]; process.env[name] = value; }
  t.after(() => { for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });

  const expectValues = { ...PASSED_ON, HIGGSFIELD_NO_UPDATE_CHECK: '1', HIGGSFIELD_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' };
  const env = setup(t, { scenario: { '*': [{ whenEnv: expectValues, delayMs: 1 }] } });   // 값이 모두 맞을 때만 이 규칙이 잡힌다 (기록의 rule)
  await env.cli.run(['--version'], { lane: 'admin' });
  await env.cli.run(['workspace', 'list'], { lane: 'admin' });
  await env.cli.run(['account', 'status']);
  await env.cli.run(CREATE('환경'), { lane: 'create' });
  const calls = env.calls();
  assert.equal(calls.length, 4);
  for (const call of calls) {
    const name = nameOf(call);
    const upper = call.envKeys.map((key) => key.toUpperCase());
    for (const banned of Object.keys(PARENT_ONLY)) assert.equal(upper.includes(banned), false, `${name}: 자식이 ${banned} 를 봤어요`);
    assert.deepEqual(unexpectedEnvNames(call.envKeys), [], `${name}: 허용 목록에 없는 변수가 넘어갔어요`);
    assert.equal(upper.some((key) => /^(MAKER_|RAILWAY_|SEEDANCE_)/.test(key)), false, name);
    for (const fixed of FIXED_CHILD_ENV) assert.ok(call.envKeys.includes(fixed), `${name}: ${fixed} 가 없어요`);
    for (const passed of Object.keys(PASSED_ON)) assert.ok(upper.includes(passed), `${name}: 허용 목록의 ${passed} 가 넘어가지 않았어요`);
    assert.equal(call.rule, '*', `${name}: 넘어간 값이 달라요 (허용 목록의 값은 그대로, 알림 끄기 셋은 1)`);
    // 로그인 · 설정 파일 · HOME 은 언제나 자료 폴더 안 (부모의 HOME 이 아니다)
    assert.equal(call.env.HIGGSFIELD_CREDENTIALS_PATH, path.join(env.dataDir, 'hf', 'credentials.json'), name);
    assert.equal(call.env.HIGGSFIELD_CONFIG_PATH, path.join(env.dataDir, 'hf', 'config.json'), name);
    assert.equal(call.env.HOME, path.join(env.dataDir, 'hf', 'home'), name);
  }
  // 부모에 있던 HIGGSFIELD_WORKSPACE_ID 는 쓰지 않는다: 고른 것만 넘기고, 넘기지 않을 명령에는 아예 없다
  const byName = Object.fromEntries(calls.map((call) => [nameOf(call), call]));
  assert.equal(byName['account status'].env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id);
  assert.equal(byName['generate create'].env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id);
  assert.equal(byName['workspace list'].envKeys.includes('HIGGSFIELD_WORKSPACE_ID'), false);
  assert.equal(byName['--version'].envKeys.includes('HIGGSFIELD_WORKSPACE_ID'), false);
});

test('작업공간 번호: 고른 뒤에는 모든 호출에 넘기고, workspace list · --version 에는 넘기지 않는다', async (t) => {
  const env = setup(t, { workspace: '' });
  await env.cli.run(['account', 'status']);   // 아직 고르기 전
  assert.equal(env.calls()[0].envKeys.includes('HIGGSFIELD_WORKSPACE_ID'), false, '고르기 전에는 변수가 없어야 해요');
  env.cli.setWorkspace(FAKE_WORKSPACE.id);
  const gated = [['account', 'status'], ['generate', 'list', '--video', '--size', '40'], ['generate', 'cost', 'seedance_2_5', '--prompt=cost'], ['generate', 'get', JOB(1)]];
  await Promise.all([
    ...gated.map((args) => env.cli.run(args)),
    env.cli.run(CREATE('작업공간'), { lane: 'create' }),
    env.cli.run(['workspace', 'list'], { lane: 'admin' }),
  ]);
  await env.cli.run(['--version'], { lane: 'admin' });
  const later = env.calls().slice(1);
  assert.equal(later.length, 7);
  for (const call of later) {
    const name = nameOf(call);
    if (name === 'workspace list' || name === '--version') {
      assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, null, `${name}: 작업공간 번호를 넘기면 안 돼요`);
      assert.equal(call.envKeys.includes('HIGGSFIELD_WORKSPACE_ID'), false, name);
    } else {
      assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id, `${name}: 작업공간 번호가 없어요`);
    }
  }
  assert.deepEqual(later.map(nameOf).sort(), ['--version', 'account status', 'generate cost', 'generate create', 'generate get', 'generate list', 'workspace list']);
});

test('호출마다 바꿔 줄 수 있다 — 새 로그인을 가릴 때 쓰는 credentialsPath · workspaceId (다음 호출에는 남지 않는다)', async (t) => {
  const env = setup(t);
  const candidate = path.join(env.hf, 'candidate', 'credentials.json');
  mkdirSync(path.dirname(candidate));
  writeFileSync(candidate, JSON.stringify(makeCredentials({ tag: 'candidate' })));
  const other = 'd0000002-0000-4000-8000-000000000002';
  await env.cli.run(['workspace', 'list'], { lane: 'admin', credentialsPath: candidate, workspaceId: '' });
  await env.cli.run(['account', 'status'], { lane: 'admin', credentialsPath: candidate, workspaceId: other });
  await env.cli.run(['account', 'status'], { lane: 'admin', workspaceId: '' });
  await env.cli.run(['account', 'status'], { lane: 'admin' });
  const calls = env.calls();
  assert.equal(calls[0].env.HIGGSFIELD_CREDENTIALS_PATH, candidate);
  assert.equal(calls[0].envKeys.includes('HIGGSFIELD_WORKSPACE_ID'), false);
  assert.equal(calls[1].env.HIGGSFIELD_CREDENTIALS_PATH, candidate);
  assert.equal(calls[1].env.HIGGSFIELD_WORKSPACE_ID, other);
  assert.equal(calls[2].env.HIGGSFIELD_CREDENTIALS_PATH, env.credentials);
  assert.equal(calls[2].envKeys.includes('HIGGSFIELD_WORKSPACE_ID'), false, "workspaceId: '' 는 「이번에는 넘기지 않는다」예요");
  assert.equal(calls[3].env.HIGGSFIELD_CREDENTIALS_PATH, env.credentials, '바꿔 준 자리는 그 호출에만 써요');
  assert.equal(calls[3].env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id);
  for (const call of calls) assert.equal(call.env.HIGGSFIELD_CONFIG_PATH, path.join(env.hf, 'config.json'));
});

test('출력은 stdout 4MB · stderr 64KB 까지만 모으고 truncated 로 알린다 (넘쳐도 프로그램은 끝까지 돈다)', async (t) => {
  const env = setup(t, {
    scenario: {
      'generate list': { out: 'x'.repeat(4 * MB + 4096) },
      'generate get': { code: 3, err: 'e'.repeat(64 * 1024 + 1) },
      'generate cost': { code: 3, err: 'e'.repeat(64 * 1024) },
    },
  });
  // 경우마다 따로 본다 (하나가 틀려도 나머지 결과가 보이게)
  await t.test('stdout 이 4MB 를 넘으면: 4MB 까지만, truncated: true, 프로그램은 끝까지', async () => {
    const big = await env.cli.run(['generate', 'list']);
    assert.equal(big.code, 0, '넘친 뒤에도 계속 읽어 줘야 프로그램이 막히지 않고 끝나요');
    assert.ok(Buffer.byteLength(big.out) <= 4 * MB, `stdout ${Buffer.byteLength(big.out)}바이트`);
    assert.ok(Buffer.byteLength(big.out) > 2 * MB, '4MB 까지는 모아야 해요');
    assert.equal(big.truncated, true, `4MB + 4096바이트를 찍었는데(모은 것 ${Buffer.byteLength(big.out)}바이트) 잘렸다는 표시가 없어요`);
  });
  await t.test('stderr 가 64KB 를 넘으면: 64KB 까지만, truncated: true', async () => {
    const loud = await env.cli.run(['generate', 'get', JOB(1)]);
    assert.equal(loud.code, 3);
    assert.ok(Buffer.byteLength(loud.err) <= 64 * 1024, `stderr ${Buffer.byteLength(loud.err)}바이트`);
    assert.ok(Buffer.byteLength(loud.err) > 32 * 1024);
    assert.equal(loud.truncated, true, `64KB + 1바이트를 찍었는데(모은 것 ${Buffer.byteLength(loud.err)}바이트) 잘렸다는 표시가 없어요`);
  });
  await t.test('딱 64KB 는 넘친 것이 아니다', async () => {
    const exact = await env.cli.run(['generate', 'cost', 'seedance_2_5']);
    assert.equal(exact.truncated, false);
    assert.equal(Buffer.byteLength(exact.err), 64 * 1024);
  });
  await t.test('작은 출력은 그대로', async () => {
    const small = await env.cli.run(['account', 'status']);
    assert.equal(small.truncated, false);
    assert.equal(small.code, 0);
  });
});

test('프로그램은 끝났는데 그것이 띄운 손자 프로세스가 출력 통로를 물고 있으면: closeGraceMs 뒤에 통로를 닫고 끝난 것으로 본다', { timeout: 30_000 }, async (t) => {
  const BOUND = 600;
  const dir = tempDir('cli-pipes');
  t.after(() => removeDir(dir));
  // 번호를 찍고 0으로 끝나지만, 그 전에 출력 통로를 물려받은 손자를 (BOUND + 3초) 동안 살려 둔다 — 손자는 그 뒤 스스로 끝난다
  const stub = path.join(dir, 'holds-pipes.cjs');
  writeFileSync(stub, [
    "const { spawn } = require('node:child_process');",
    `const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${BOUND + 3000})'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });`,
    'grandchild.unref();',
    `process.stdout.write(JSON.stringify(['${JOB(7)}']) + '\\n', () => process.exit(0));`,
    '',
  ].join('\n'));
  const env = setup(t, { timing: { closeGraceMs: BOUND }, program: { command: process.execPath, prefixArgs: [stub] } });
  const began = Date.now();
  const r = await env.cli.run(CREATE('손자'), { lane: 'create' });
  const took = Date.now() - began;
  assert.ok(took < BOUND + 2000, `손자가 끝나기를 기다리지 않는다 (${took}ms)`);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.signal, null);
  assert.equal(r.timedOut, false);
  assert.deepEqual(JSON.parse(r.out), [JOB(7)], '그때까지 받은 출력은 그대로');
  assert.equal(r.truncated, true, '다 받았는지 모른다는 표시');
  assert.deepEqual(env.cli.stats(), { running: 0, waiting: 0 }, '줄 자리를 돌려받았다');
  await env.cli.idle();
  assert.deepEqual(env.sink.lines.filter((line) => line.msg === 'cli pipes held open').map((line) => line.level), ['warn']);
});

test('NUL 이 든 인자는 띄우지 않는다 (줄도 막히지 않는다)', async (t) => {
  const env = setup(t);
  await assert.rejects(env.cli.run(['generate', 'create', 'seedance_2_5', '--prompt=앞\u0000뒤'], { lane: 'create' }));
  await assert.rejects(env.cli.run(['account\u0000', 'status']));
  await assert.rejects(env.cli.run(['generate', 'get', `${JOB(1)}\u0000`], { lane: 'admin' }));
  assert.deepEqual(env.calls(), [], 'NUL 이 든 인자로 프로그램이 떴어요');
  const ok = await env.cli.run(['account', 'status']);
  assert.equal(ok.code, 0);
  assert.equal((await env.cli.run(CREATE('다음'), { lane: 'create' })).code, 0);
  assert.equal(env.calls().length, 2);
});

test('프로그램이 없으면: 던지지도 멈추지도 않고 「못 띄웠다」로 끝난다', { timeout: 20_000 }, async (t) => {
  const nowhere = tempDir('cli-none');
  t.after(() => removeDir(nowhere));
  const env = setup(t, { program: { command: path.join(nowhere, process.platform === 'win32' ? 'no-such-program.exe' : 'no-such-program'), prefixArgs: [] } });
  const first = await env.cli.run(['--version'], { lane: 'admin' });
  assert.notEqual(first.code, 0);
  assert.equal(first.out, '');
  const second = await env.cli.run(['account', 'status']);   // 자리를 돌려받았다
  assert.notEqual(second.code, 0);
  await env.cli.idle();
});

test('「못 띄웠다」 가르기: 파일이 없거나 띄울 수 없는 파일만 missing, 잠깐 자원이 모자란 것(EAGAIN · EMFILE …)은 busy', (t) => {
  const env = setup(t);
  const failed = (spawnError) => env.cli.failure({ code: -1, signal: null, out: '', err: '', timedOut: false, spawnError });
  // 고쳐야 낫는 것 (이미지 · 설정 문제). EINVAL: Windows 에서 .cmd 를 셸 없이 띄우면 · ERR_INVALID_ARG_*: 경로 값이 틀렸으면 — 둘 다 다시 해도 같다
  for (const code of ['ENOENT', 'EACCES', 'ENOEXEC', 'ENOTDIR', 'EISDIR', 'EPERM', 'EINVAL', 'ERR_INVALID_ARG_VALUE', 'ERR_INVALID_ARG_TYPE']) {
    assert.equal(failed(code), 'missing', code);
  }
  // 잠깐 모자란 것 · 모르는 것 → 「프로그램이 없다」로 서버를 막지 않는다
  for (const code of ['EAGAIN', 'EMFILE', 'ENFILE', 'ENOMEM', 'E2BIG', 'spawn', 'Error']) assert.equal(failed(code), 'busy', code);
});

test('띄우다 자원이 모자라면(EMFILE: 출력 통로도 없다 · EAGAIN): 던지지도 멈추지도 않고 「못 띄웠다」로 끝나고 자리를 돌려준다', { timeout: 20_000 }, async (t) => {
  for (const code of ['EMFILE', 'EAGAIN']) {
    const spawnImpl = flakySpawn({ code, times: 1 });
    const env = setup(t, { spawnImpl, concurrency: { read: 1 } });
    // 결과가 오지 않으면(자리가 새면) 5초 뒤에 실패로 본다 — 끝없이 기다리지 않게
    const late = new Promise((resolve) => { setTimeout(resolve, 5000, 'never settled').unref(); });
    const first = await Promise.race([env.cli.run(['account', 'status']).catch((e) => `rejected: ${e && e.stack}`), late]);
    assert.equal(typeof first, 'object', `${code}: ${first}`);
    assert.equal(first.spawnError, code, code);
    assert.equal(first.out, '');
    assert.equal(first.err, '');
    assert.equal(spawnImpl.failed, 1);
    assert.deepEqual(env.cli.stats(), { running: 0, waiting: 0 }, `${code}: 자리를 돌려받았다`);
    assert.equal(env.cli.failure(first), 'busy', code);
    assert.deepEqual(env.sink.lines.filter((line) => line.msg === 'cli spawn failed').map((line) => line.reason), [code]);
    const next = await env.cli.run(['account', 'status']);   // 읽기 줄이 하나뿐이어도 다음 것이 뜬다
    assert.equal(next.code, 0, `${code}: ${next.err}`);
    assert.equal(env.calls().length, 1);
    await env.cli.idle();
  }
});

test('줄의 다음 차례는 부른 쪽이 결과를 다 본 뒤에 정한다 — await 가 여러 겹이어도 「로그인 풀림」을 적기 전에 다음 것을 띄우지 않는다', { timeout: 30_000 }, async (t) => {
  const refused = { code: 1, err: 'Error: not authenticated' };
  const env = setup(t, {
    concurrency: { read: 3 },
    scenario: { 'account status': [{ times: 1, delayMs: 100, ...refused }, { times: 1, delayMs: 200, ...refused }, { delayMs: 300, ...refused }] },
  });
  let lost = false;
  const beforeSpawn = () => { if (lost) throw new Error('login lost'); };   // 서버의 gate 와 같은 일
  // 서버에서도 결과는 몇 겹의 async 함수를 거쳐 「로그인 풀림」을 적는 곳에 닿는다 (읽기 → 기억 → 경로)
  const hop1 = async (p) => await p;
  const hop2 = async (p) => await hop1(p);
  const hop3 = async (p) => await hop2(p);
  const one = async () => {
    const r = await hop3(env.cli.run(['account', 'status'], { beforeSpawn }));
    if (r.code !== 0) lost = true;
    return r;
  };
  const results = await Promise.allSettled(Array.from({ length: 12 }, one));
  await env.cli.idle();
  assert.equal(env.calls().length, 3, `떠 있던 셋 말고는 띄우지 않아야 해요 (뜬 수 ${env.calls().length})`);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3);
  assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.message === 'login lost'));
});

/* ---------- 기한 ---------- */
test('기한: 끝나지 않는 프로그램은 정해진 때에 끝낸다 (읽기 90초 · 만들기 170초 · --version 15초 — 시험은 줄여서)', { concurrency: true, timeout: 60_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));

  sub('읽기는 cliKillMs, 만들기는 createKillMs', async (t2) => {
    // 두 기한을 넉넉히 벌려 둔다(0.4초 · 5초) — 컴퓨터가 바빠 끝내는 일이 늦어져도 어느 기한으로 끝냈는지 헷갈리지 않게
    const env = setup(t2, { concurrency: { create: 1 }, timing: { cliKillMs: 400, createKillMs: 5000, killGraceMs: 20_000 }, scenario: { 'generate list': { hang: true }, 'generate create': { hang: true } } });
    const began = performance.now();
    const timed = (promise) => promise.then((r) => ({ r, ms: performance.now() - began }));
    const [read, create] = await Promise.all([timed(env.cli.run(['generate', 'list'])), timed(env.cli.run(CREATE('멈춤'), { lane: 'create' }))]);
    assert.equal(read.r.timedOut, true);
    assert.notEqual(read.r.code, 0);
    assert.ok(read.ms >= 380 && read.ms < 4500, `읽기는 0.4초쯤에 끝내야 해요 (${Math.round(read.ms)}ms)`);
    assert.equal(create.r.timedOut, true);
    assert.ok(create.ms >= 4950, `만들기는 createKillMs 까지 기다려야 해요 (${Math.round(create.ms)}ms) — 읽기 기한으로 끊으면 접수된 영상을 놓쳐요`);
    assert.ok(create.ms < 14_000, `${Math.round(create.ms)}ms`);
    assert.ok(env.sink.lines.some((line) => line.level !== 'info'), '기한으로 끝낸 것은 로그에 남아야 해요');
    // 자리를 돌려받았다: 도는 것이 없고(idle), 하나뿐인 만들기 자리에서 다음 만들기가 돈다.
    // (다음 호출을 읽기로 하지 않는 까닭: 읽기에는 0.4초 기한이 그대로 걸려, 컴퓨터가 바쁘면 가짜 프로그램이 제때 답하지 못한다)
    env.setScenario({});
    assert.equal(await Promise.race([env.cli.idle().then(() => 'idle'), sleep(5000, 'timer', { ref: false })]), 'idle', '끝낸 프로그램의 자리를 돌려받지 못했어요 (아직 도는 것으로 센다)');
    const next = await env.cli.run(CREATE('다음'), { lane: 'create' });
    assert.equal(next.code, 0);
    assert.equal(next.timedOut, false);
  });

  sub('--version 은 15초 (cliKillMs 가 더 길어도)', async (t2) => {
    const env = setup(t2, { timing: { cliKillMs: 60_000, createKillMs: 60_000, killGraceMs: 20_000 }, scenario: { '--version': { hang: true } } });
    const began = performance.now();
    const r = await env.cli.run(['--version'], { lane: 'admin' });
    const ms = performance.now() - began;
    assert.equal(r.timedOut, true);
    assert.ok(ms >= 14_500 && ms < 25_000, `--version 은 15초에 끝내야 해요 (${Math.round(ms)}ms)`);
  });

  sub('기한 안에 끝난 프로그램은 timedOut 이 아니다', async (t2) => {
    const env = setup(t2, { timing: { cliKillMs: 5000, createKillMs: 5000 }, scenario: { 'generate list': { delayMs: 300 } } });
    const r = await env.cli.run(['generate', 'list']);
    assert.equal(r.timedOut, false);
    assert.equal(r.code, 0);
    assert.ok(r.ms >= 290, `ms 는 프로그램이 돈 시간이에요 (${r.ms})`);
  });

  await Promise.all(running);
});

test('마지막 수단: 끝내라는 신호를 무시하는 프로그램은 killGraceMs 뒤에 강제로 끝낸다', {
  skip: process.platform === 'win32' ? 'Windows 에는 무시할 수 있는 종료 신호가 없다 (kill 은 늘 강제 종료) — Linux · macOS 에서만 돈다' : false,
  timeout: 30_000,
}, async (t) => {
  // 첫 신호까지 3초: 그 안에 자식이 떠서 「신호를 무시한다」고 걸어 두고 제 번호를 찍어야 한다 (컴퓨터가 바빠도 넉넉하게)
  const env = setup(t, { program: stubCli('ignore-term'), timing: { cliKillMs: 3000, killGraceMs: 800 } });
  const began = performance.now();
  const r = await env.cli.run(['account', 'status']);
  const ms = performance.now() - began;
  assert.equal(r.timedOut, true);
  assert.ok(ms >= 3750, `첫 신호(3초) 뒤 0.8초를 더 기다린 다음에야 강제로 끝내야 해요 (${Math.round(ms)}ms)`);
  assert.ok(ms < 14_000, `${Math.round(ms)}ms`);
  const pid = Number(r.out.trim());
  assert.ok(pid > 0, `자식 번호를 받지 못했어요: ${JSON.stringify(r.out)}`);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, '프로그램이 아직 살아 있어요');
  assert.ok(env.sink.lines.some((line) => line.level === 'error'), '강제로 끝낸 것은 오류로 남아야 해요 (로그인을 잃었을 수 있다)');
});

/* ---------- 줄 세우기 ---------- */
test('줄: 만들기 · 읽기는 정해진 수까지만 함께 돈다', { concurrency: true, timeout: 60_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));

  sub('만들기 2개까지 (createConcurrency: 2)', async (t2) => {
    const env = setup(t2, { concurrency: { create: 2 }, scenario: { 'generate create': { delayMs: TOGETHER } } });
    const results = await Promise.all([1, 2, 3, 4].map((n) => env.cli.run(CREATE(n), { lane: 'create' })));
    assert.deepEqual(results.map((r) => r.code), [0, 0, 0, 0]);
    const calls = env.calls();
    assert.equal(calls.length, 4);
    assert.equal(maxOverlap(calls, TOGETHER), 2, '둘은 함께 돌아야 하고, 셋이 함께 돌면 안 돼요');
  });

  sub('만들기 1개씩 (createConcurrency: 1) — 앞의 것이 정말 끝나야 다음이 뜬다', async (t2) => {
    const env = setup(t2, { concurrency: { create: 1 }, scenario: { 'generate create': { delayMs: 400 } } });
    await Promise.all([1, 2, 3].map((n) => env.cli.run(CREATE(n), { lane: 'create' })));
    assert.equal(env.calls().length, 3);
    assertOneAtATime(env.calls(), 400, '만들기 1개씩');
    assert.deepEqual(env.calls().map((call) => call.argv[3]), ['--prompt=1', '--prompt=2', '--prompt=3'], '온 순서대로 띄워야 해요');
  });

  sub('읽기 3개까지', async (t2) => {
    const env = setup(t2, { scenario: { 'generate get': { delayMs: TOGETHER } } });
    await Promise.all([1, 2, 3, 4, 5, 6].map((n) => env.cli.run(['generate', 'get', JOB(n)])));
    const calls = env.calls();
    assert.equal(calls.length, 6);
    assert.equal(maxOverlap(calls, TOGETHER), 3, '셋은 함께 돌아야 하고, 넷이 함께 돌면 안 돼요');
  });

  sub('읽기가 꽉 차 있어도 만들기 줄은 따로 돈다', async (t2) => {
    const env = setup(t2, { concurrency: { create: 1 }, scenario: { 'generate get': { delayMs: TOGETHER }, 'generate create': { delayMs: 100 } } });
    const reads = [1, 2, 3, 4, 5].map((n) => env.cli.run(['generate', 'get', JOB(n)]));
    const create = await env.cli.run(CREATE('먼저'), { lane: 'create' });
    assert.equal(create.code, 0);
    const calls = env.calls();
    const mine = calls.find((call) => nameOf(call) === 'generate create');
    const lateReads = calls.filter((call) => nameOf(call) === 'generate get');
    assert.ok(lateReads.length <= 3, `만들기가 끝났을 때 읽기는 아직 첫 3개만 떠 있어야 해요 (${lateReads.length}개)`);
    assert.ok(mine, '만들기가 읽기 뒤에 줄 서지 않고 떴어야 해요');
    await Promise.all(reads);
  });

  await Promise.all(running);
});

test('줄이 꽉 차거나 오래 기다리면 띄우지 않고 거절한다 (BusyError, spawned:false)', { concurrency: true, timeout: 60_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));

  sub('만들기: 도는 2 + 기다리는 4 다음은 바로 거절', async (t2) => {
    const env = setup(t2, { concurrency: { create: 2 }, scenario: { 'generate create': { delayMs: 400 } } });
    const accepted = [0, 1, 2, 3, 4, 5].map((n) => env.cli.run(CREATE(n), { lane: 'create' }));
    const began = performance.now();
    const refused = await busy(env.cli.run(CREATE('일곱째'), { lane: 'create' }));
    const waited = performance.now() - began;
    assertBusy(refused, '일곱 번째 만들기');
    assert.ok(waited < 300, `줄이 꽉 찼으면 기다리게 하지 말고 바로 거절해야 해요 (${Math.round(waited)}ms)`);
    const results = await Promise.all(accepted);
    assert.deepEqual(results.map((r) => r.code), [0, 0, 0, 0, 0, 0]);
    await env.cli.idle();
    assert.deepEqual(env.calls().map((call) => call.argv[3]).sort(), [0, 1, 2, 3, 4, 5].map((n) => `--prompt=${n}`), '거절한 요청은 끝까지 뜨지 않아야 해요');
    // 줄이 비면 다시 받는다
    assert.equal((await env.cli.run(CREATE('다시'), { lane: 'create' })).code, 0);
  });

  sub('읽기: 도는 3 + 기다리는 30 다음은 바로 거절', async (t2) => {
    const env = setup(t2);
    const accepted = Array.from({ length: 33 }, (_, n) => env.cli.run(['generate', 'get', JOB(n)]));
    const refused = await busy(env.cli.run(['generate', 'get', JOB(99)]));
    assertBusy(refused, '서른네 번째 읽기');
    await Promise.all(accepted);
    await env.cli.idle();
    const asked = env.calls().map((call) => call.argv[2]);
    assert.equal(asked.length, 33);
    assert.equal(asked.includes(JOB(99)), false);
  });

  sub('만들기: createWaitMs 를 넘겨 기다리면 거절 — 그 뒤에도 뜨지 않는다', async (t2) => {
    const env = setup(t2, { concurrency: { create: 1 }, timing: { createWaitMs: 300 }, scenario: { 'generate create': { delayMs: 2000 } } });
    let firstEnded = false;
    const first = env.cli.run(CREATE('first'), { lane: 'create' }).then((r) => { firstEnded = true; return r; });
    const began = performance.now();
    const late = await busy(env.cli.run(CREATE('late'), { lane: 'create' }));
    const waited = performance.now() - began;
    assertBusy(late, '기다리다 끝난 만들기');
    assert.ok(waited >= 280, `createWaitMs(300ms)까지는 기다려야 해요 (${Math.round(waited)}ms)`);
    // 시간의 길이가 아니라 일의 순서로 본다 (컴퓨터가 바빠도 틀리지 않게): 포기했을 때 앞의 프로그램(2초짜리)은 아직 돌고 있었다
    assert.equal(firstEnded, false, `앞의 프로그램이 끝나기(2초) 전에 포기해야 해요 (${Math.round(waited)}ms)`);
    assert.equal((await first).code, 0);
    await env.cli.idle();
    assert.deepEqual(env.calls().map((call) => call.argv[3]), ['--prompt=first'], '기다리다 거절된 요청이 나중에 떴어요 (사용자는 이미 「접수 안 됨」을 봤다)');
  });

  sub('읽기: readWaitMs 를 넘겨 기다리면 거절', async (t2) => {
    const env = setup(t2, { timing: { readWaitMs: 300 }, scenario: { 'generate get': { delayMs: 2000 } } });
    let ended = 0;
    const first = [1, 2, 3].map((n) => env.cli.run(['generate', 'get', JOB(n)]).then((r) => { ended += 1; return r; }));
    const began = performance.now();
    const late = await busy(env.cli.run(['generate', 'get', JOB(4)]));
    const waited = performance.now() - began;
    assertBusy(late, '기다리다 끝난 읽기');
    assert.ok(waited >= 280, `readWaitMs(300ms)까지는 기다려야 해요 (${Math.round(waited)}ms)`);
    assert.equal(ended, 0, `앞의 프로그램들이 끝나기(2초) 전에 포기해야 해요 (${Math.round(waited)}ms)`);
    await Promise.all(first);
    await env.cli.idle();
    assert.equal(env.calls().length, 3);
  });

  sub('admin 줄(켤 때 · 로그인 확인)은 끝없이 기다린다', async (t2) => {
    const env = setup(t2, { timing: { createWaitMs: 150, readWaitMs: 150 }, scenario: { 'workspace list': { delayMs: 500 } } });
    const results = await Promise.all([1, 2, 3, 4].map(() => busy(env.cli.run(['workspace', 'list'], { lane: 'admin' }).then((r) => { if (r.code !== 0) throw new Error(`code ${r.code}`); }))));
    assert.deepEqual(results, [null, null, null, null], '읽기 · 만들기의 기다림 한도(150ms)가 admin 줄에 걸리면 안 돼요');
    assert.equal(env.calls().length, 4);
  });

  await Promise.all(running);
});

/* ---------- 토큰 갱신 때는 하나씩 ---------- */
test('토큰이 곧 끝나면(120초 안) 줄이 달라도 한 번에 하나만 띄운다', { concurrency: true, timeout: 60_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));
  const mixed = (env) => Promise.all([
    env.cli.run(['generate', 'get', JOB(1)]), env.cli.run(['generate', 'get', JOB(2)]),
    env.cli.run(CREATE('a'), { lane: 'create' }), env.cli.run(CREATE('b'), { lane: 'create' }),
    env.cli.run(['workspace', 'list'], { lane: 'admin' }),
  ]);

  sub('만료 60초 전: 읽기 2 · 만들기 2 · admin 1 이 하나씩', async (t2) => {
    const env = setup(t2, { login: { expiresInSec: 60 }, concurrency: { create: 2 }, scenario: { '*': { delayMs: 350 } } });
    await mixed(env);
    assert.equal(env.calls().length, 5);
    assertOneAtATime(env.calls(), 350, '만료 60초 전');
  });

  sub('견주기: 만료가 멀면(30일) 같은 요청들이 함께 돈다', async (t2) => {
    const env = setup(t2, { concurrency: { create: 2 }, scenario: { '*': { delayMs: TOGETHER } } });
    await mixed(env);
    assert.ok(maxOverlap(env.calls(), TOGETHER) >= 3, `함께 돈 수: ${maxOverlap(env.calls(), TOGETHER)}`);
  });

  sub('이미 끝난 토큰(만료가 지났다)도 하나씩', async (t2) => {
    const env = setup(t2, { login: { expiresInSec: -3600 }, scenario: { '*': { delayMs: 350 } } });
    await Promise.all([1, 2, 3].map((n) => env.cli.run(['generate', 'get', JOB(n)])));
    assertOneAtATime(env.calls(), 350, '끝난 토큰');
  });

  sub('로그인 파일을 읽을 수 없으면(깨짐) 하나씩', async (t2) => {
    const env = setup(t2, { login: '{ "access_token": "fake', scenario: { '*': { delayMs: 350 } } });
    await Promise.all([1, 2, 3].map((n) => env.cli.run(['generate', 'get', JOB(n)])));
    assert.equal(env.calls().length, 3);
    assertOneAtATime(env.calls(), 350, '깨진 로그인 파일');
  });

  sub('expires_at 이 없는 파일도 「모름」이다 → 하나씩', async (t2) => {
    const env = setup(t2, { login: JSON.stringify({ access_token: 'fake-access', refresh_token: 'fake-refresh' }), scenario: { '*': { delayMs: 350 } } });
    await Promise.all([1, 2, 3].map((n) => env.cli.run(['generate', 'get', JOB(n)])));
    assertOneAtATime(env.calls(), 350, 'expires_at 없는 파일');
  });

  sub('시각은 넘겨받은 시계로 잰다: 시계를 만료 1분 전으로 옮기면 그때부터 하나씩', async (t2) => {
    const clock = createClock({ startAt: Date.now(), frozen: true });
    const env = setup(t2, { clock, login: { expiresInSec: 600 }, scenario: { '*': { delayMs: TOGETHER } } });
    await Promise.all([1, 2].map((n) => env.cli.run(['generate', 'get', JOB(n)])));
    assert.equal(maxOverlap(env.calls(), TOGETHER), 2, '만료 10분 전에는 함께 돌아요');
    clock.advance(9 * 60_000);
    env.setScenario({ '*': { delayMs: 350 } });
    await Promise.all([3, 4, 5].map((n) => env.cli.run(['generate', 'get', JOB(n)])));
    assertOneAtATime(env.calls().slice(2), 350, '만료 1분 전');
  });

  sub('첫 프로그램이 토큰을 갱신해 파일을 바꾸면, 그 뒤로는 다시 함께 돈다', async (t2) => {
    const env = setup(t2, {
      login: { expiresInSec: 30 },
      scenario: { 'generate get': [{ delayMs: 400, touchCredentials: true, times: 1 }, { delayMs: TOGETHER }] },
    });
    await Promise.all([1, 2, 3].map((n) => env.cli.run(['generate', 'get', JOB(n)])));
    const calls = env.calls().slice().sort((a, b) => a.at - b.at);
    assert.equal(calls.length, 3);
    assert.ok(calls[1].at - calls[0].at >= 385, `갱신하는 프로그램은 혼자 돌아야 해요 (${calls[1].at - calls[0].at}ms)`);
    assert.equal(maxOverlap(calls.slice(1), TOGETHER), 2, '갱신이 끝났으면(만료가 하루 뒤) 남은 둘은 함께 돌아요');
  });

  await Promise.all(running);
});

/* ---------- exclusive · idle ---------- */
test('exclusive(fn): 도는 것이 끝나기를 기다렸다가 혼자 돌고, 그동안 새로 띄우지 않는다', { timeout: 30_000 }, async (t) => {
  const env = setup(t, { scenario: { 'generate list': { delayMs: 700 } } });
  const stamps = {};
  const slow = env.cli.run(['generate', 'list']);
  await waitFor(() => env.calls().length === 1, { message: '느린 읽기가 뜨지 않았어요' });
  const held = env.cli.exclusive(async () => {
    stamps.start = Date.now();
    await sleep(500);
    stamps.end = Date.now();
    return 'swapped';
  });
  const blocked = env.cli.run(['account', 'status']);   // exclusive 를 청한 뒤에 온 호출
  assert.equal(await held, 'swapped', 'fn 이 돌려준 값을 그대로 돌려줘야 해요');
  assert.equal((await slow).code, 0);
  assert.equal((await blocked).code, 0);
  const [first, second] = env.calls();
  assert.ok(stamps.start >= first.at + 700 - 15, `fn 은 돌던 프로그램이 끝난 뒤에 시작해야 해요 (프로그램이 뜬 지 ${stamps.start - first.at}ms 만에 시작)`);
  assert.equal(nameOf(second), 'account status');
  assert.ok(second.at >= stamps.end, `fn 이 도는 동안 새 프로그램이 떴어요 (fn 이 끝나기 ${stamps.end - second.at}ms 전)`);
});

test('exclusive: fn 이 던지면 그대로 거절되고, 그 뒤에도 줄은 돈다. 여럿이면 하나씩', { timeout: 30_000 }, async (t) => {
  const env = setup(t);
  await assert.rejects(env.cli.exclusive(async () => { throw new Error('boom-async'); }), /boom-async/);
  await assert.rejects(env.cli.exclusive(() => { throw new Error('boom-sync'); }), /boom-sync/);
  assert.equal((await env.cli.run(['account', 'status'])).code, 0, '던진 뒤에 줄이 막혔어요');
  const order = [];
  await Promise.all([
    env.cli.exclusive(async () => { order.push('a-start'); await sleep(200); order.push('a-end'); }),
    env.cli.exclusive(async () => { order.push('b-start'); await sleep(50); order.push('b-end'); }),
  ]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
});

test('idle(): 돌거나 기다리는 것이 하나도 없을 때 풀린다', { timeout: 30_000 }, async (t) => {
  const env = setup(t, { concurrency: { create: 1 }, scenario: { 'generate create': { delayMs: 300 } } });
  assert.equal(await Promise.race([env.cli.idle().then(() => 'idle'), sleep(1000).then(() => 'timer')]), 'idle', '아무것도 없으면 바로 풀려야 해요');
  let finished = 0;
  const runs = [1, 2, 3].map((n) => env.cli.run(CREATE(n), { lane: 'create' }).then(() => { finished += 1; }));
  assert.equal(await Promise.race([env.cli.idle().then(() => 'idle'), sleep(150).then(() => 'timer')]), 'timer', '도는 것이 있는데 풀렸어요');
  await env.cli.idle();
  await sleep(0);
  assert.equal(finished, 3, 'idle 은 줄에 선 것까지 다 끝난 뒤에 풀려야 해요');
  assert.equal(env.calls().length, 3);
  await Promise.all(runs);
});

/* ---------- 실패 가르기 (spec 6.4) ---------- */
const HINT = 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login';
const CLASSIFY = [
  // [이름, err, out, 기대]
  ['영어: not authenticated', 'Error: not authenticated', '', 'auth'],
  ['영어: Not Authenticated (대소문자)', 'Error: Not Authenticated. Please sign in.', '', 'auth'],
  ['영어: session expired', 'Error: Your session expired', '', 'auth'],
  ['영어: unauthorized', 'Error: 401 Unauthorized', '', 'auth'],
  ['한국어: 로그인이 필요', 'Error: 로그인이 필요합니다', '', 'auth'],
  ['한국어: 세션이 만료', 'Error: 세션이 만료되었습니다. 다시 로그인하세요', '', 'auth'],
  ['stdout 에 찍힌 것도 본다', '', 'not authenticated', 'auth'],
  ['색 코드가 낱말 사이에 끼어 있어도', '\u001b[31mError:\u001b[0m not\u001b[1m authenticated\u001b[0m', '', 'auth'],
  ['작업공간: none selected', 'Error: No workspace selected.\nHint: Run: hf workspace set <workspace_id>', '', 'no_workspace'],
  ['작업공간: was not found', 'Error: Selected workspace was not found or is not available to your account.', '', 'no_workspace'],
  ['작업공간: not available to your account', 'Error: this model is not available to your account', '', 'no_workspace'],
  ['크레딧: insufficient', 'Error: Insufficient credits', '', 'credits'],
  ['크레딧: not enough credits', 'Error: You do not have not enough credits to run this job', '', 'credits'],
  ['크레딧: balance', 'Error: Your balance is too low', '', 'credits'],
  ['크레딧: 한국어', 'Error: 크레딧이 부족합니다', '', 'credits'],
  ['연결: no response received (+ 로그인 힌트)', HINT, '', 'network'],
  ['연결: timeout', 'Error: request timeout', '', 'network'],
  ['연결: timed out', 'Error: context deadline exceeded: request timed out', '', 'network'],
  ['연결: connection refused', 'Error: connect: connection refused', '', 'network'],
  ['연결: ECONNRESET', 'Error: read ECONNRESET', '', 'network'],
  ['연결: EAI_AGAIN', 'Error: getaddrinfo EAI_AGAIN api.example.invalid', '', 'network'],
  ['연결: dial tcp', 'Error: dial tcp 203.0.113.9:443: i/o error', '', 'network'],
  ['연결: TLS', 'Error: TLS handshake failed', '', 'network'],
  ['연결: tls (소문자)', 'Error: remote error: tls: bad certificate', '', 'network'],
  ['그 밖: 작업 없음(한국어)', 'Error: 작업을 찾을 수 없어요', '', 'other'],
  ['그 밖: 입력 오류', 'Error: duration: Input should be less than or equal to 30', '', 'other'],
  ['그 밖: 모르는 명령', 'Error: unknown command "x" for "higgsfield"', '', 'other'],
  ['그 밖: 아무 말 없음', '', '', 'other'],
  // 여럿이 겹치면 spec 에 적힌 순서: auth → no_workspace → credits → network
  ['순서: auth 가 작업공간보다 먼저', 'Error: unauthorized: selected workspace was not found', '', 'auth'],
  ['순서: 작업공간이 크레딧보다 먼저', 'Error: No workspace selected (balance: 0)', '', 'no_workspace'],
  ['순서: 크레딧이 연결보다 먼저', 'Error: insufficient credits (request timed out while charging)', '', 'credits'],
  ['순서: auth 가 연결보다 먼저', 'Error: session expired (connection refused on refresh)', '', 'auth'],
];

test('classify: 영어 · 한국어 실패 글을 다섯 가지로 가른다', async (t) => {
  const dir = tempDir('classify');
  t.after(() => removeDir(dir));
  const present = path.join(dir, 'credentials.json');
  writeFileSync(present, JSON.stringify(makeCredentials()));
  const gone = path.join(dir, 'gone', 'credentials.json');
  for (const [name, err, out, expected] of CLASSIFY) {
    await t.test(name, () => {
      assert.equal(classify({ code: 1, err, out }, { credentialsPath: present }), expected);
    });
  }
  await t.test('로그인 파일이 사라졌으면 무슨 말을 했든 auth', () => {
    for (const [, err, out] of CLASSIFY) assert.equal(classify({ code: 1, err, out }, { credentialsPath: gone }), 'auth', err || out || '(빈 글)');
  });
  await t.test('「응답 없음 + 로그인하라는 힌트」: 파일이 있으면 연결 문제, 없으면 로그인 문제 (T16)', () => {
    assert.equal(classify({ code: 2, err: HINT, out: '' }, { credentialsPath: present }), 'network');
    assert.equal(classify({ code: 2, err: HINT, out: '' }, { credentialsPath: gone }), 'auth');
  });
});

/* ---------- 원문 한 줄 (서버의 실제 답으로) ---------- */
const BASE = 'Higgsfield가 요청을 받지 않았어요. 잠시 뒤 다시 눌러 주세요.';
const BANNED_WORDS = ['도우미', '이 컴퓨터', '터미널', 'npm', 'CLI', 'SEEDANCE_', 'HIGGSFIELD_', 'Railway', 'Supabase'];

test('hf_error 의 「(원문: …)」: 첫 Error 줄 → 없으면 마지막 줄(Hint 빼고), 명령이 보이면 통째로 뺀다, 가리고, 160자까지', { timeout: 60_000 }, async (t) => {
  const fakePass = `mk1.${Date.now() + 3_600_000}.${'ab'.repeat(32)}`;
  const fakeJwt = `${[{ alg: 'none', typ: 'JWT' }, { sub: 'nobody' }].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')}.c2lnbg`;
  const fakeToken = `fake0123456789${'abcdefghij'.repeat(2)}`;
  const long = '가나다라 '.repeat(80).trim();
  // [길이(초) — 경우마다 다른 값으로 물어 시나리오 규칙을 따로 건다, stderr, 기대: 글자 = 원문 그대로 · null = 원문 없음 · 함수 = 직접 확인 · undefined = 공통 확인만]
  const cases = [
    [4, 'Error: duration: Input should be less than or equal to 30\n', 'duration: Input should be less than or equal to 30'],
    [5, 'Error: 작업을 찾을 수 없어요\n', '작업을 찾을 수 없어요'],
    [6, 'warning: something minor\nError: first reason\nError: second reason\nHint: look at the docs\n', 'first reason'],
    [7, 'line one\nline two\nHint: look at the docs\n\n', 'line two'],
    [8, 'Error: please run hf auth login first\n', null],
    [9, 'Error: use higgsfield generate list to see your jobs\n', null],
    [10, 'Error: user someone@example.com is not allowed here\n', 'user ***@*** is not allowed here'],
    [11, `Error: key ${fakeToken} was refused\n`, 'key [가림] was refused'],
    [12, 'Error: field <prompt> is <b>required</b>\n', (line) => { assert.doesNotMatch(line, /[<>]/); assert.match(line, /field/); assert.match(line, /prompt/); assert.match(line, /required/); }],
    [13, `Error: ${long}\n`, (line) => { assert.ok(line.length <= 160, `원문 ${line.length}자`); assert.ok(line.length >= 150); assert.ok(long.startsWith(line.trim())); }],
    [14, '\u001b[31mError:\u001b[0m something went wrong\n', 'something went wrong'],
    [15, 'Hint: nothing else was printed\n', null],
    [16, '', null],
    [17, `Error: header ${fakePass} rejected\n`, 'header [가림] rejected'],
    [18, `Error: bearer ${fakeJwt} rejected\n`, 'bearer [가림] rejected'],
    // 서버 안쪽 낱말이 든 줄: 어떻게 빼든 사용자 문장에 그 낱말만 없으면 된다 (아래의 금지 낱말 확인이 본다)
    [19, 'Error: this CLI needs an npm update\n', undefined],
    [20, 'Error: HIGGSFIELD_WORKSPACE_ID is not valid\n', undefined],
    [21, 'Error: ask in the Railway or Supabase console\n', undefined],
  ];
  const scenario = {};
  for (const [duration, err] of cases) scenario[`generate cost seedance_2_5 --prompt=cost --duration=${duration}`] = { code: 3, err };
  const server = await startServer({ scenario });
  t.after(() => server.close());
  const answers = await Promise.all(cases.map(([duration]) => server.request('GET', `/cost?duration=${duration}&aspect_ratio=9:16&resolution=720p`)));
  for (const [i, [duration, err, expected]] of cases.entries()) {
    const r = answers[i];
    const what = `duration=${duration} (${JSON.stringify(err).slice(0, 60)})`;
    assert.equal(r.status, 502, `${what}: ${r.text}`);
    assert.equal(r.json.code, 'hf_error', what);
    assert.ok(r.json.error.startsWith(BASE), `${what}: ${r.json.error}`);
    assert.doesNotMatch(r.json.error, /\u001b/, what);
    for (const word of BANNED_WORDS) assert.equal(r.json.error.includes(word), false, `${what}: 사용자에게 가는 문장에 「${word}」가 있어요: ${r.json.error}`);
    const m = /^ \(원문: ([\s\S]*)\)$/.exec(r.json.error.slice(BASE.length));
    if (expected === undefined) continue;
    if (expected === null) assert.equal(r.json.error, BASE, `${what}: 원문을 붙이면 안 되는 경우예요`);
    else {
      assert.ok(m, `${what}: 「 (원문: …)」이 붙어야 해요: ${r.json.error}`);
      if (typeof expected === 'function') expected(m[1]); else assert.equal(m[1], expected, what);
    }
  }
  // 가린 것은 답에도 로그에도 없다
  const everything = `${answers.map((r) => r.text).join('\n')}\n${server.logText()}`;
  for (const secret of ['someone@example.com', fakeToken, fakePass, fakeJwt]) assert.equal(everything.includes(secret), false, `가려야 할 글자가 답이나 로그에 그대로 있어요: ${secret.slice(0, 12)}…`);
  assert.equal(server.app.phase(), 'ready', '「그 밖의 실패」는 로그인 상태를 건드리지 않아요');
});

/* ---------- redact (spec 6.4) ---------- */
test('redact: 이메일 → ***@***, 통행증 · JWT · 글자와 숫자가 섞인 24자 이상 덩어리 → [가림]', () => {
  const pass = `mk1.${1_764_800_000_000}.${'0f'.repeat(32)}`;
  const jwt = `${[{ alg: 'none' }, { sub: 'nobody' }].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')}.c2ln`;
  const lettersOnlyJwt = `eyJ${'abcdefghijklmnopqrstuvwxyz'}`;
  const table = [
    ['contact someone@example.com now', 'contact ***@*** now'],
    ['a@example.com, b.c+tag@mail.example.com', '***@***, ***@***'],
    ['로그인: maker-team@example.com 입니다', '로그인: ***@*** 입니다'],
    [`token ${pass} end`, 'token [가림] end'],
    [`Authorization: Bearer ${jwt}`, 'Authorization: Bearer [가림]'],
    [`jwt ${lettersOnlyJwt}`, 'jwt [가림]'],
    ['refresh fake-refresh-0123456789abcdefghij done', 'refresh [가림] done'],
    ['exactly24 abcdefghijkl012345678901 x', 'exactly24 [가림] x'],
    ['only23 abcdefghijkl01234567890 x', 'only23 abcdefghijkl01234567890 x'],
    ['letters abcdefghijklmnopqrstuvwxyzabcdefgh x', 'letters abcdefghijklmnopqrstuvwxyzabcdefgh x'],
    ['digits 123456789012345678901234567890 x', 'digits 123456789012345678901234567890 x'],
    ['Error: 작업을 찾을 수 없어요', 'Error: 작업을 찾을 수 없어요'],
    ['Error: duration: Input should be less than or equal to 30', 'Error: duration: Input should be less than or equal to 30'],
    ['', ''],
    // 표준 base64 (+ / =) 도 한 덩어리로 본다 — 끝의 = 하나 남기거나, + / 에서 잘려 짧은 조각으로 새지 않는다
    [`Error: token ${Buffer.from('fake-secret-for-tests?>').toString('base64')} was refused`, 'Error: token [가림] was refused'],
    [`token ${Buffer.from('fake~secret~value~4~tests~?>').toString('base64')} end`, 'token [가림] end'],
    ['key ab12+cd34/ef56+gh78/ij90+kl12/mn34== refused', 'key [가림] refused'],
    // 받아들인 부작용 (일부러 적어 둔다): 글자와 숫자가 섞인 긴 주소 경로 · 임시 폴더 경로 · model=…/duration=… 도 가려진다
    ['GET https://api.example.com/v1/generations/abc123/status failed', 'GET https:[가림] failed'],
    ['open /tmp/seedance-server-AbC123/ref-1.png: no such file', 'open [가림]: no such file'],
    ['bad args model=bytedance-seedance-2/duration=12', 'bad args [가림]'],
    // 그대로 두어야 하는 것: 옵션 이름 · 연결 오류의 주소
    ['Error: invalid value for --aspect_ratio: 16:9', 'Error: invalid value for --aspect_ratio: 16:9'],
    ['Error: --resolution must be one of 480p, 720p, 1080p', 'Error: --resolution must be one of 480p, 720p, 1080p'],
    ['dial tcp 203.0.113.9:443: connect: connection refused', 'dial tcp 203.0.113.9:443: connect: connection refused'],
  ];
  for (const [input, expected] of table) {
    assert.equal(redact(input), expected, JSON.stringify(input));
    assert.equal(redact(redact(input)), expected, `두 번 가려도 같아야 해요: ${JSON.stringify(input)}`);
  }
  const line = redact(`Error: refresh failed for maker-team@example.com (token fake-refresh-0123456789abcdefghijkl) ${pass} ${jwt}`);
  assert.equal(line, 'Error: refresh failed for ***@*** (token [가림]) [가림] [가림]');
});
