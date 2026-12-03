// 끄기 — spec 3.1 의 stop({ drainMs }) · 3.2 의 준비 상태 · 4.4 의 draining · 6.1 의 기다리는 시간 · 6.3 의 idle() · 9.2 「shutdown」.
// 앞쪽은 시험 프로세스 안에서 앱을 끄고(server.app.stop), 뒤쪽은 src/main.mjs 를 진짜 자식 프로세스로 띄워 꺼지라는 신호를 보낸다.
// 문장은 spec 4.4 의 글자를 그대로 적는다 (messages.mjs 에서 가져오지 않는다 — 시험은 spec 을 따른다).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { FAKE_ACCOUNT, commandOf, makeCredentials, sleep, startServer, waitFor } from './helpers/harness.mjs';
import { fakeProgram, freePort, removeDir, runStub, startMain, tempDir, unexpectedEnvNames } from './helpers/login-util.mjs';

const TEXT = {
  draining: '서버를 새로 켜는 중이에요. 1분 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.',
  unknown_state: '접수됐는지 확인하지 못했어요. 「생성 결과」에 새 영상이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.',
  unknown_state_board: '접수됐는지 확인하지 못했어요. 콘티 목록에 새 그림이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ALLOWED_ORIGIN = 'https://hamkkebom.github.io';   // spec 6.1 의 기본 허용 출처
const NETWORK_DOWN = { code: 2, err: 'Error: connection refused\n' };
const ONLY_CANDIDATE = { HIGGSFIELD_CREDENTIALS_PATH: 'candidate' };

const videoBody = (prompt) => ({ prompt, duration: 5, aspect_ratio: '9:16', resolution: '720p' });
const boardBody = (prompt) => ({ prompt, aspect_ratio: '16:9' });
const costOf = (seconds) => `/cost?duration=${seconds}&aspect_ratio=9:16&resolution=720p`;
const named = (records, command) => records.filter((record) => commandOf(record) === command);
const creates = (server) => named(server.allCliCalls(), 'generate create');

function assertDraining(r, where) {
  assert.equal(r.status, 503, `${where}: ${r.text}`);
  assert.deepEqual(r.json, { error: TEXT.draining, code: 'draining' }, where);
  assert.equal(r.headers['retry-after'], '60', `${where}: Retry-After`);
}
// 기다리되 끝이 있게 (못 끝나면 시험이 멈춰 서지 않고 실패한다). 이긴 뒤에는 타이머를 지워 시험 프로세스가 바로 끝나게 한다
async function within(promise, ms, message) {
  const timer = new AbortController();
  try {
    return await Promise.race([promise, sleep(ms, null, { signal: timer.signal }).then(() => assert.fail(message))]);
  } finally { timer.abort(); }
}
// 가짜 프로그램이 (느리게 한 만큼) 다 끝날 때까지 — 닫기 전에 기다린다 (남은 프로그램이 폴더를 잡고 있지 않게)
async function programsEnded(calls, delays) {
  const last = Math.max(0, ...calls.filter((call) => call.rule).map((call) => call.at + (delays[commandOf(call)] || 0)));
  await sleep(Math.max(0, last + 300 - Date.now()));
}
function group(name, define) {
  test(name, { concurrency: true, timeout: 120_000 }, async (t) => {
    const running = [];
    define((subName, fn) => running.push(t.test(subName, fn)));
    await Promise.all(running);
  });
}

/* ============================== 끄는 중 ============================== */
group('끄기: 새 만들기는 받지 않고, 돌고 있는 프로그램이 끝나기를 기다렸다가 돌아온다', (sub) => {
  sub('도는 프로그램이 있으면 끝날 때까지 기다린다 — 그 사이 만들기는 503(draining), 상태 확인은 200, 읽기는 그대로', async (t) => {
    const DELAY = 3500;   // 끄는 중에 여러 가지를 물어볼 틈
    const server = await startServer({ scenario: { 'generate create': { delayMs: DELAY } } });
    t.after(() => server.close());
    const first = server.request('POST', '/generate', { body: videoBody('바닷가를 걷는 사람') });
    await waitFor(() => creates(server).length === 1, { message: '첫 만들기가 뜨지 않았어요' });

    const began = performance.now();
    let stopped = null;
    const stopping = server.app.stop({ drainMs: 20_000 }).then(() => { stopped = { ms: performance.now() - began, at: Date.now() }; });
    const again = server.app.stop({ drainMs: 20_000 });   // 두 번 불러도 된다
    assert.equal(server.app.phase(), 'draining', 'stop 을 부르자마자 「끄는 중」이어야 해요');

    // 새로 만들기: 접수하지 않는다
    assertDraining(await server.request('POST', '/generate', { body: videoBody('끄는 중에 온 영상') }), 'POST /generate');
    assertDraining(await server.request('POST', '/storyboard', { body: boardBody('끄는 중에 온 콘티') }), 'POST /storyboard');
    // 상태 확인: 언제나 200, 준비는 안 됨
    const health = await server.request('GET', '/health');
    assert.equal(health.status, 200, health.text);
    assert.equal(health.json.ready, false);
    assert.deepEqual(health.json.problems, ['draining']);
    assert.equal(health.json.notice, TEXT.draining);
    const bare = await server.request('GET', '/health', { token: '', origin: '' });
    assert.equal(bare.status, 200, bare.text);
    assert.equal(bare.json.ready, false);
    const diag = await server.request('GET', '/diag');
    assert.equal(diag.status, 200, diag.text);
    assert.equal(diag.json.phase, 'draining');
    assert.deepEqual(diag.json.problems.map((problem) => [problem.code, problem.message]), [['draining', TEXT.draining]]);
    // 읽기: 끄는 중에 거절하는 것은 「만들기」뿐이다 (spec 3.2-6 · 6.5).
    // (답을 받은 뒤에도 stop 이 아직 안 돌아왔을 때만 본다 — 컴퓨터가 아주 바빠 그새 다 꺼졌다면 그 답은 「끄는 중」의 답이 아니다)
    const list = await server.request('GET', '/list');
    if (stopped === null) assert.equal(list.status, 200, list.text);
    const account = await server.request('GET', '/account');
    if (stopped === null) assert.equal(account.status, 200, account.text);

    // 프로그램이 아직 도는 것이 확실한 때(뜬 시각 + 걸리는 시간보다 한참 앞)라면 stop 은 돌아오지 않았어야 한다
    if (Date.now() < creates(server)[0].at + DELAY - 300) assert.equal(stopped, null, '프로그램이 아직 도는데 stop 이 돌아왔어요');
    const made = await within(first, 15_000, '먼저 보낸 만들기가 답을 받지 못했어요');
    assert.equal(made.status, 200, `돌고 있던 만들기는 끝까지 답해야 해요: ${made.text}`);
    assert.match(made.json.id, UUID);
    await within(Promise.all([stopping, again]), 15_000, 'stop 이 15초가 지나도 돌아오지 않았어요');

    const [create] = creates(server);
    assert.ok(stopped.at >= create.at + DELAY - 100, `프로그램이 끝나기 전에 stop 이 돌아왔어요 (프로그램 시작 뒤 ${stopped.at - create.at}ms, 프로그램은 ${DELAY}ms 짜리)`);
    assert.ok(stopped.ms < 12_000, `프로그램은 ${DELAY}ms 만에 끝났는데 stop 은 ${Math.round(stopped.ms)}ms 걸렸어요`);
    assert.equal(creates(server).length, 1, '끄는 중에 만들기를 새로 띄웠어요');
    assert.equal(server.files.readState().video.count, 1);
    assert.equal(server.app.phase(), 'draining');
  });

  for (const kind of [
    { name: '영상', route: '/generate', body: videoBody('바닷가를 걷는 사람'), code: 'unknown_state', counter: 'video' },
    { name: '콘티', route: '/storyboard', body: boardBody('바닷가 콘티 네 컷'), code: 'unknown_state_board', counter: 'board' },
  ]) {
    sub(`기다림에는 끝이 있다(drainMs) — 그때까지 안 끝난 ${kind.name} 만들기에는 「확인 못 함」(504)으로 답하고 자리는 그대로 둔다`, async (t) => {
      const DELAY = 4000;
      const server = await startServer({ scenario: { 'generate create': { delayMs: DELAY } } });
      t.after(async () => {
        await programsEnded(server.allCliCalls(), { 'generate create': DELAY });
        await server.close();
      });
      const pending = server.request('POST', kind.route, { body: kind.body });
      await waitFor(() => creates(server).length === 1, { message: '만들기가 뜨지 않았어요' });

      const began = performance.now();
      await within(server.app.stop({ drainMs: 500 }), 10_000, 'stop 이 10초가 지나도 돌아오지 않았어요');
      const ms = performance.now() - began;
      const returnedAt = Date.now();
      assert.ok(ms >= 450, `기다리기로 한 시간(500ms)을 채우지 않고 돌아왔어요: ${Math.round(ms)}ms`);
      // 프로그램이 끝나는 때(뜬 시각 + DELAY)보다 한참 앞서 돌아왔어야 한다 — 고정된 숫자가 아니라 프로그램의 시각에 견준다 (컴퓨터가 바빠도 틀리지 않게)
      assert.ok(returnedAt < creates(server)[0].at + DELAY - 300, `프로그램(${DELAY}ms)이 끝날 때까지 기다렸어요 — drainMs 가 끝이어야 해요: ${Math.round(ms)}ms`);

      // 띄운 뒤라 「접수되지 않았다」고는 할 수 없다. 접수됐는지 모른다고 답한다
      const answer = await within(pending, 10_000, '기다리던 만들기가 답을 받지 못했어요');
      assert.equal(answer.status, 504, answer.text);
      assert.deepEqual(answer.json, { error: TEXT[kind.code], code: kind.code });
      assert.equal(server.files.readState()[kind.counter].count, 1, '접수됐을 수도 있는 것의 자리를 돌려줬어요');

      // 다 꺼진 뒤: 무엇이 와도 프로그램을 새로 띄우지 않는다
      server.resetCalls();
      assertDraining(await server.request('POST', kind.route, { body: { ...kind.body, prompt: '다 꺼진 뒤에 온 요청' } }), '다 꺼진 뒤의 만들기');
      const read = await server.request('GET', costOf(7));
      assert.ok([200, 503].includes(read.status), read.text);
      assert.deepEqual(server.cliCommands(), [], '다 꺼진 뒤에 프로그램을 띄웠어요');
    });
  }

  sub('줄 서 있던 만들기 — 「접수되지 않았다」고 답했으면 정말 띄우지 않았고 자리도 쓰지 않았다', async (t) => {
    const DELAY = 2500;   // 두 번째 만들기가 줄에 서는 것을 볼 틈
    const server = await startServer({ createConcurrency: 1, scenario: { 'generate create': { delayMs: DELAY } } });
    t.after(() => server.close());
    const first = server.request('POST', '/generate', { body: videoBody('첫 번째 영상') });
    await waitFor(() => creates(server).length === 1, { message: '첫 만들기가 뜨지 않았어요' });
    const second = server.request('POST', '/generate', { body: videoBody('두 번째 영상') });
    await waitFor(async () => (await server.request('GET', '/diag')).json.queue.waiting === 1, { message: '두 번째 만들기가 줄에 서지 않았어요' });

    const stopping = server.app.stop({ drainMs: 20_000 });
    const [a, b] = await within(Promise.all([first, second]), 20_000, '만들기가 답을 받지 못했어요');
    await within(stopping, 15_000, 'stop 이 돌아오지 않았어요');
    assert.equal(a.status, 200, `돌고 있던 만들기는 끝까지 답해야 해요: ${a.text}`);
    const spawned = creates(server).length;
    const used = server.files.readState().video.count;
    if (b.status === 200) {   // 끝까지 해 준 경우: 띄웠고, 자리도 썼어야 한다
      assert.equal(spawned, 2);
      assert.equal(used, 2);
    } else {
      assertDraining(b, '줄 서 있던 만들기');
      assert.equal(spawned, 1, '「접수되지 않았다」고 답한 만들기를 띄웠어요');
      assert.equal(used, 1, '「크레딧도 쓰이지 않았다」고 답한 만들기가 오늘 자리를 썼어요');
    }
  });

  sub('문제의 순서 — 더 근본적인 문제가 먼저, 그다음 「끄는 중」, 그다음 「잠시 멈춤」', async (t) => {
    const paused = await startServer({ paused: true });
    t.after(() => paused.close());
    await within(paused.app.stop({ drainMs: 1000 }), 8000, 'stop 이 돌아오지 않았어요');
    assertDraining(await paused.request('POST', '/generate', { body: videoBody('잠시 멈춘 서버에 온 영상') }), '잠시 멈춘 서버');
    const pausedHealth = await paused.request('GET', '/health');
    assert.deepEqual(pausedHealth.json.problems, ['draining', 'paused']);
    assert.equal(pausedHealth.json.notice, TEXT.draining);

    const noLogin = await startServer({ login: 'none' });
    t.after(() => noLogin.close());
    await within(noLogin.app.stop({ drainMs: 1000 }), 8000, 'stop 이 돌아오지 않았어요');
    const refused = await noLogin.request('POST', '/generate', { body: videoBody('로그인 없는 서버에 온 영상') });
    assert.equal(refused.status, 503, refused.text);
    assert.equal(refused.json.code, 'hf_login');
    assert.deepEqual((await noLogin.request('GET', '/health')).json.problems, ['hf_login', 'draining']);
  });
});

/* ============================== 타이머 ============================== */
group('끈 뒤에는 아무것도 다시 돌지 않는다 — 다시 확인하려고 걸어 둔 타이머를 모두 지운다', (sub) => {
  const TIMERS = [
    { name: '때마다 하는 로그인 확인(운영에서는 6시간마다)', options: { timing: { reverifyMs: 250 } } },
    { name: '로그인이 풀린 뒤의 다시 확인(5분마다)', options: { timing: { lostRecheckMs: 250 }, scenario: { 'workspace list': { code: 1, err: 'Error: not authenticated\n' } } } },
    { name: '연결 문제 뒤의 다시 확인(30초 → … → 5분)', options: { timing: { verifyRetryMs: [250] }, scenario: { 'workspace list': NETWORK_DOWN } } },
    { name: '새 로그인(씨앗) 다시 가리기(1분 → … → 10분)', options: { seed: true, timing: { seedRetryMs: [250] }, scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, ...NETWORK_DOWN }] } } },
  ];
  for (const timer of TIMERS) {
    sub(timer.name, async (t) => {
      const server = await startServer(timer.options);
      t.after(() => server.close());
      // 켜져 있는 동안에는 정말 되풀이된다 (그래야 이 시험이 뜻이 있다)
      await waitFor(() => named(server.allCliCalls(), 'workspace list').length >= 3, { timeoutMs: 10_000, message: '타이머가 돌지 않아요 — 시험 준비가 잘못됐어요' });
      await within(server.app.stop({ drainMs: 5000 }), 10_000, 'stop 이 돌아오지 않았어요');
      await sleep(1000);   // 끄는 순간 막 뜬 것이 있으면 기록을 남기고 끝나게 둔다
      server.resetCalls();
      await sleep(1300);   // 타이머 다섯 번쯤
      // 살아 있는 타이머는 때마다 workspace list 부터 띄운다 (네 가지 모두 그렇다).
      // 끄는 순간 「이어서」 뜬 account status 하나는 타이머의 일이 아니다(아래 「이어서 띄우는 프로그램」에서 따로 본다) —
      // 컴퓨터가 바쁘면 그 기록이 1초 넘게 늦게 남기도 하므로 여기서는 세지 않는다. 다만 하나를 넘으면 되풀이되고 있는 것이다
      const after = server.cliCommands();
      assert.deepEqual(after.filter((command) => command === 'workspace list'), [], `끈 뒤에도 프로그램을 띄웠어요 (지우지 않은 타이머가 있다): ${after.join(', ')}`);
      assert.ok(after.length <= 1, `끈 뒤에도 프로그램을 거듭 띄웠어요: ${after.join(', ')}`);
      assert.equal(server.app.phase(), 'draining');
    });
  }
});

/* ============================== 이어서 띄우는 프로그램 ============================== */
// spec 3.1: stop 은 cli.idle() 을 drainMs 까지 기다린다 · 6.1: 끌 때 「돌고 있는 CLI 호출」을 기다린다.
// 서버가 스스로 하는 일(켜기 · 로그인 확인)은 프로그램을 잇달아 띄운다. 앞의 것이 끝난 틈에 「아무것도 안 돈다」고 보고
// 돌아오면, 곧바로 뜬 다음 프로그램은 서버 없이 남는다(로그인 파일을 고쳐 쓰는 중일 수 있다) — 기다릴 시간이 남았는데도.
group('끄기는 서버가 잇달아 띄우는 프로그램도 기다린다 — stop 이 돌아온 순간(기다릴 시간이 남았다면) 도는 프로그램이 없다', (sub) => {
  // stop 이 돌아온 바로 그때 도는 프로그램이 있는가 — 두 가지로 본다:
  //  · idle: spec 6.3 의 cli.idle()(「돌거나 기다리는 것이 없을 때 풀린다」)이 곧바로 풀리는가. 컴퓨터가 바빠도 틀리지 않는다
  //  · running: 가짜 CLI 의 기록으로 본 이름. 가짜 CLI 는 뜨고 나서야(0.1초쯤, 바쁘면 1초 넘게 뒤) 기록을 남기므로 잠깐 기다렸다 읽는다.
  //    끝나는 때 = 기록의 시작 시각 + 시나리오로 늦춘 시간. (늦게 남은 기록은 놓칠 수 있다 — 그래서 idle 이 먼저다)
  const idleNow = (server) => Promise.race([server.app.internals.cli.idle().then(() => true), sleep(200, false)]);
  const settle = () => sleep(1500);
  const stillRunning = (calls, delays, at) => calls.filter((call) => call.rule && at < call.at + delays[commandOf(call)] - 150).map(commandOf);

  sub('로그인 확인 도중(workspace list → account status)에 끄면', async (t) => {
    const DELAYS = { 'workspace list': 700, 'account status': 1500 };
    const server = await startServer({ timing: { reverifyMs: 300 } });
    t.after(async () => {
      await programsEnded(server.allCliCalls(), DELAYS);
      await server.close();
    });
    server.setScenario({ 'workspace list': { delayMs: DELAYS['workspace list'] }, 'account status': { delayMs: DELAYS['account status'] } });
    server.resetCalls();
    await waitFor(() => server.cliCalls().some((call) => call.rule === 'workspace list'), { timeoutMs: 10_000, message: '로그인 확인이 다시 돌지 않았어요' });

    const began = Date.now();
    await within(server.app.stop({ drainMs: 15_000 }), 14_000, 'stop 이 돌아오지 않았어요');
    const ended = Date.now();
    const idle = await idleNow(server);
    await settle();
    assert.deepEqual({ idle, running: stillRunning(server.cliCalls(), DELAYS, ended) }, { idle: true, running: [] },
      `stop 이 ${ended - began}ms 만에 돌아왔는데(기다릴 수 있는 시간 15000ms) 아직 도는 프로그램이 있어요`);
  });

  sub('켜는 도중(--version → workspace list)에 끄면 — 그리고 start() 는 거절하지 않고 끝난다', async (t) => {
    const DELAYS = { '--version': 600, 'workspace list': 1500 };
    const server = await startServer({ start: false, scenario: { '--version': { delayMs: DELAYS['--version'] }, 'workspace list': { delayMs: DELAYS['workspace list'] } } });
    t.after(async () => {
      await programsEnded(server.allCliCalls(), DELAYS);
      await server.close();
    });
    const started = server.app.start().then(() => 'resolved', () => 'rejected');
    await waitFor(() => server.allCliCalls().length >= 1, { timeoutMs: 10_000, message: '켜기가 프로그램을 띄우지 않았어요' });

    const began = Date.now();
    await within(server.app.stop({ drainMs: 15_000 }), 14_000, 'stop 이 돌아오지 않았어요');
    const ended = Date.now();
    const idle = await idleNow(server);
    await settle();
    const running = stillRunning(server.allCliCalls(), DELAYS, ended);
    assert.equal(await within(started, 10_000, 'start() 가 끝나지 않아요'), 'resolved', 'start() 는 거절하지 않는다 (spec 3.1)');
    assert.deepEqual({ idle, running }, { idle: true, running: [] }, `stop 이 ${ended - began}ms 만에 돌아왔는데(기다릴 수 있는 시간 15000ms) 아직 도는 프로그램이 있어요`);
  });
});

/* ============================== 프로세스가 끝나는가 ============================== */
// 시험용 자식 프로그램(login-util.mjs 의 exit-after-stop)이 서버를 띄웠다 끄고, process.exit 없이 스스로 끝나는지 본다.
// 타이머 · 자식 프로세스 · 소켓 가운데 하나라도 붙잡고 있으면 끝나지 않는다 → 시간 초과로 드러난다
group('끈 뒤에는 프로세스가 스스로 끝난다 (process.exit 없이)', (sub) => {
  const reportOf = (run) => {
    const lines = run.stdout.split('\n').filter((line) => line.trim().startsWith('{'));
    try { return JSON.parse(lines[lines.length - 1]); } catch { return null; }
  };
  const CASES = [
    { name: '끝나지 않는 프로그램이 남아 있어도 — 기다리는 시간만 쓰고 끝난다', options: { hang: true, drainMs: 400 } },
    { name: '다시 확인하는 타이머가 걸려 있어도', options: { timing: { reverifyMs: 300, lostRecheckMs: 300 }, drainMs: 400 } },
  ];
  for (const one of CASES) {
    sub(one.name, async (t) => {
      const run = await runStub('exit-after-stop', [JSON.stringify(one.options)], { timeoutMs: 18_000 });
      const report = reportOf(run);
      t.after(async () => { if (report && report.root) await removeDir(report.root); });
      assert.equal(run.timedOut, false, `끈 뒤에도 프로세스가 끝나지 않았어요 (무엇인가 붙잡고 있다)\n${run.stdout}\n${run.stderr}`);
      assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
      assert.ok(report, `자식 프로그램이 결과를 찍지 않았어요\n${run.stdout}\n${run.stderr}`);
      assert.equal(report.phase, 'ready');
      if (one.options.hang) {
        assert.ok(report.stopMs >= 350, `기다리기로 한 시간(400ms)을 채우지 않았어요: ${report.stopMs}ms`);
        assert.ok(report.stopMs < 4000, `끝나지 않는 프로그램을 너무 오래 기다렸어요: ${report.stopMs}ms`);
        assert.ok(report.answered === 503 || report.answered === 'cut', `끝나지 않는 읽기를 기다리던 요청이 받은 답: ${report.answered}`);
      } else {
        assert.ok(report.stopMs < 4000, `도는 프로그램이 없는데 stop 이 ${report.stopMs}ms 걸렸어요`);
      }
    });
  }
});

/* ============================== 기다리는 시간 ============================== */
test('기다리는 시간 — RAILWAY_DEPLOYMENT_DRAINING_SECONDS 에서 10초를 뺀 만큼(적어도 5초), 없으면 20초 (spec 6.1)', async (t) => {
  const base = tempDir('shutdown-config');
  t.after(() => removeDir(base));
  const env = { SEEDANCE_HF_ACCOUNT: FAKE_ACCOUNT, SEEDANCE_ALLOW_EPHEMERAL: '1', SEEDANCE_DATA_DIR: path.join(base, 'data'), SEEDANCE_HF_CLI: path.join(base, 'no-such-program') };
  for (const [value, seconds] of [[undefined, 20], ['200', 190], ['30', 20], ['16', 6], ['15', 5], ['12', 5]]) {
    const config = loadConfig({ ...env, ...(value === undefined ? {} : { RAILWAY_DEPLOYMENT_DRAINING_SECONDS: value }) });
    assert.equal(config.drainSeconds, seconds, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=${value}`);
    assert.equal([...config.problems].includes('config'), false, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=${value} 는 올바른 값이에요`);
  }
});

/* ============================== 진짜 프로세스 (src/main.mjs) ============================== */
// main.mjs 를 자식으로 띄운다. 프로그램은 node 자신이고(가짜 CLI 로 넘겨주는 조각을 cwd 에 둔다 — login-util.mjs 의 fakeProgram),
// 통행증을 확인할 곳에는 닿지 않는다(미리 실은 조각이 fetch 를 막는다. 통행증을 보내지도 않는다).
// 꺼지라는 신호: POSIX 는 진짜 SIGTERM. Windows 는 신호를 전할 방법이 없어(child.kill 은 처리기를 돌리지 않고 바로 끝낸다)
// 자식 안에서 같은 신호를 일으킨다 — main.mjs 가 건 처리기와 그 뒤의 흐름은 똑같이 돈다.
async function bootMain(t, { scenario = {}, env = {}, login = true } = {}) {
  const base = tempDir('shutdown-main');
  const program = fakeProgram(base);
  program.setScenario(scenario);
  const dataDir = path.join(base, 'data');
  if (login) {
    mkdirSync(path.join(dataDir, 'hf'), { recursive: true });
    writeFileSync(path.join(dataDir, 'hf', 'credentials.json'), JSON.stringify(makeCredentials({ tag: 'main-process' })));
  }
  const main = startMain({
    port: await freePort(), cwd: program.cwd, tmp: base,
    env: { SEEDANCE_ALLOW_EPHEMERAL: '1', SEEDANCE_DATA_DIR: dataDir, SEEDANCE_HF_ACCOUNT: FAKE_ACCOUNT, SEEDANCE_HF_CLI: program.command, ...env },
  });
  t.after(async () => {
    await main.stop();
    await removeDir(base);   // 남은 가짜 프로그램은 부른 쪽이 사라진 것을 1초 안에 알아채고 끝난다 — 그때까지 다시 해 본다
  });
  return { base, dataDir, program, main };
}
// 끝날 때까지 기다린다 (못 끝나면 null)
async function exitWithin(main, ms) {
  const timer = new AbortController();
  try { return await Promise.race([main.exited, sleep(ms, null, { signal: timer.signal })]); } catch { return null; } finally { timer.abort(); }
}
// 끝나기 바로 전의 'stopped' 줄 — 기다린 시간(waitedMs)이 남는다 (Railway 가 실제로 얼마나 기다려 주었는지 볼 자리)
function stoppedLine(main) {
  const lines = main.lines().filter((line) => line.msg === 'stopped');
  assert.equal(lines.length, 1, `'stopped' 줄이 한 번 있어야 해요\n${main.text()}`);
  const [line] = lines;
  assert.equal(line.level, 'info');
  assert.ok(Number.isInteger(line.waitedMs) && line.waitedMs >= 0, `waitedMs: ${JSON.stringify(line)}`);
  const all = main.lines();
  assert.equal(all[all.length - 1].msg, 'stopped', '마지막 줄이어야 해요');
  return line;
}

group('node src/main.mjs — 꺼지라는 신호(SIGTERM)를 받으면', (sub) => {
  sub('새 로그인으로 켜져서 준비가 되고, 프로그램에는 서버의 변수를 넘기지 않으며, 신호를 받으면 0 으로 끝난다', async (t) => {
    const seed = makeCredentials({ tag: 'main-seed' });
    const { main, program, dataDir } = await bootMain(t, {
      login: false,
      env: {
        HIGGSFIELD_CREDENTIALS_JSON: JSON.stringify(seed), MAKER_UNRELATED_SETTING: 'value-one',
        RAILWAY_SERVICE_NAME: 'seedance-server-test', SOME_PARENT_ONLY_VARIABLE: 'value-two',
      },
    });
    const health = await main.waitForHealth((json) => json.ready === true, 20_000);
    assert.equal(health.json.app, 'seedance-hf-helper');
    assert.equal(health.json.cli, true);
    assert.deepEqual(health.json.problems, []);
    // 문은 닫혀 있다: 통행증 없이는 401, 모르는 출처는 403
    const noPass = await main.request('GET', '/account', { origin: ALLOWED_ORIGIN });
    assert.equal(noPass.status, 401, noPass.text);
    assert.equal((await main.request('GET', '/account', { origin: 'https://elsewhere.example.com' })).status, 403);

    // 프로그램이 받은 환경 (T12 — 진짜 프로세스에서)
    const calls = program.calls();
    assert.deepEqual(calls.map(commandOf), ['workspace list', 'account status', 'workspace list', 'account status'], '새 로그인 가리기 + 로그인 확인');
    const inside = (file) => { const rel = path.relative(dataDir, String(file)); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); };
    for (const call of calls) {
      const command = commandOf(call);
      const names = call.envKeys.map((name) => name.toUpperCase());
      assert.deepEqual(unexpectedEnvNames(call.envKeys), [], `${command}: 넘기면 안 되는 변수`);
      assert.deepEqual(names.filter((name) => /^(MAKER_|RAILWAY_|SEEDANCE_)/.test(name) || name === 'HIGGSFIELD_CREDENTIALS_JSON' || name === 'PORT'), [], `${command}: 서버의 변수가 넘어갔어요`);
      assert.ok(inside(call.env.HIGGSFIELD_CREDENTIALS_PATH), `${command}: 로그인 파일 자리 ${call.env.HIGGSFIELD_CREDENTIALS_PATH}`);
      assert.ok(inside(call.env.HIGGSFIELD_CONFIG_PATH), `${command}: 설정 파일 자리 ${call.env.HIGGSFIELD_CONFIG_PATH}`);
      assert.notEqual(call.stdin, 'pipe', `${command}: stdin 이 파이프예요`);
    }

    const began = Date.now();
    main.signal('SIGTERM');
    const exit = await exitWithin(main, 10_000);
    assert.ok(exit, `신호를 받고 10초가 지나도 끝나지 않았어요\n${main.text()}\n${main.errText()}`);
    assert.equal(exit.code, 0, `끝난 번호 ${exit.code} (신호 ${exit.signal})\n${main.text()}\n${main.errText()}`);
    assert.ok(exit.at - began < 5000, `도는 프로그램이 없는데 끝나는 데 ${exit.at - began}ms 걸렸어요`);
    assert.deepEqual(main.lines().filter((line) => line.raw !== undefined), [], '로그는 한 줄에 JSON 하나여야 해요');
    const stopped = stoppedLine(main);
    assert.ok(stopped.waitedMs < 5000, `도는 프로그램이 없는데 ${stopped.waitedMs}ms 기다렸다고 남았어요`);
  });

  sub('도는 프로그램이 있으면 — 끝날 때까지 기다렸다가 0 으로 끝난다', async (t) => {
    const DELAY = 2000;
    const { main, program } = await bootMain(t, { scenario: { 'account status': { delayMs: DELAY } } });
    const call = await waitFor(() => program.calls().find((one) => commandOf(one) === 'account status'), { timeoutMs: 15_000, message: 'main.mjs 가 프로그램을 띄우지 않았어요' });
    const began = Date.now();
    main.signal('SIGTERM');
    const exit = await exitWithin(main, 15_000);
    assert.ok(exit, `신호를 받고 15초가 지나도 끝나지 않았어요\n${main.text()}\n${main.errText()}`);
    assert.equal(exit.code, 0, `끝난 번호 ${exit.code} (신호 ${exit.signal})\n${main.text()}\n${main.errText()}`);
    assert.ok(exit.at >= call.at + DELAY - 100, `프로그램이 끝나기 전에 서버가 꺼졌어요 (프로그램 시작 뒤 ${exit.at - call.at}ms, 프로그램은 ${DELAY}ms 짜리)`);
    assert.ok(exit.at - began < 9000, `프로그램은 ${DELAY}ms 짜리인데 끝나는 데 ${exit.at - began}ms 걸렸어요`);
    const stopped = stoppedLine(main);
    // 신호가 닿기까지의 틈을 넉넉히 빼고 본다 (재는 것은 서버가 신호를 받은 때부터)
    assert.ok(stopped.waitedMs >= call.at + DELAY - began - 300, `프로그램이 끝날 때까지 기다린 시간이어야 해요: ${stopped.waitedMs}ms`);
    assert.ok(stopped.waitedMs <= exit.at - began, `끝나기 전에 잰 시간이어야 해요: ${stopped.waitedMs}ms > ${exit.at - began}ms`);
  });

  sub('끝나지 않는 프로그램이 있어도 — 기다리는 시간(여기서는 5초)이 지나면 0 으로 끝난다', async (t) => {
    const { main, program } = await bootMain(t, { scenario: { 'account status': { hang: true } }, env: { RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '15' } });
    await waitFor(() => program.calls().some((one) => commandOf(one) === 'account status'), { timeoutMs: 15_000, message: 'main.mjs 가 프로그램을 띄우지 않았어요' });
    const began = Date.now();
    main.signal('SIGTERM');
    const exit = await exitWithin(main, 16_000);
    assert.ok(exit, `신호를 받고 16초가 지나도 끝나지 않았어요\n${main.text()}\n${main.errText()}`);
    assert.equal(exit.code, 0, `끝난 번호 ${exit.code} (신호 ${exit.signal})\n${main.text()}\n${main.errText()}`);
    const waited = exit.at - began;
    assert.ok(waited >= 4500, `기다리기로 한 5초(15 − 10)를 채우지 않고 꺼졌어요: ${waited}ms`);
    assert.ok(waited < 12_000, `5초만 기다리기로 했는데 ${waited}ms 걸렸어요`);
    const stopped = stoppedLine(main);
    assert.ok(stopped.waitedMs >= 4900 && stopped.waitedMs <= waited, `waitedMs 가 5초쯤이어야 해요: ${stopped.waitedMs}ms (끝날 때까지 ${waited}ms)`);
  });

  // README 3-4 가 운영자에게 하는 말을 못 박는다: 기다리는 동안 새로 누른 요청은 「새로 켜는 중」 안내가 아니라 연결 오류를 받는다
  // (main.mjs 가 신호를 받자마자 듣기를 멈춘다 — 접수되지 않으니 크레딧도 쓰지 않는다). 이 순서를 바꾸면 README 도 함께 고쳐야 한다
  sub('기다리는 동안에는 새 연결을 받지 않는다 — 새로 온 요청은 연결이 거절되고, 기다림은 그대로 이어진다', async (t) => {
    const { main, program } = await bootMain(t, { scenario: { 'account status': { hang: true } }, env: { RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '15' } });
    await waitFor(() => program.calls().some((one) => commandOf(one) === 'account status'), { timeoutMs: 15_000, message: 'main.mjs 가 프로그램을 띄우지 않았어요' });
    let exitedAt = 0;
    main.exited.then((exit) => { exitedAt = exit.at; });
    main.signal('SIGTERM');
    await main.waitForLine((line) => line.msg === 'shutting down', 10_000);
    await assert.rejects(main.request('GET', '/health'), (e) => e.code === 'ECONNREFUSED', '기다리는 동안 새 연결이 거절되어야 해요');
    const refusedAt = Date.now();
    assert.equal(exitedAt, 0, '연결이 거절된 것은 서버가 아직 기다리는 동안이어야 해요 (이미 꺼진 뒤가 아니라)');
    const exit = await exitWithin(main, 16_000);
    assert.ok(exit, `신호를 받고 16초가 지나도 끝나지 않았어요\n${main.text()}\n${main.errText()}`);
    assert.equal(exit.code, 0, `끝난 번호 ${exit.code} (신호 ${exit.signal})\n${main.text()}\n${main.errText()}`);
    assert.ok(exit.at >= refusedAt, '거절된 뒤에 꺼졌다');
    stoppedLine(main);
  });
});
