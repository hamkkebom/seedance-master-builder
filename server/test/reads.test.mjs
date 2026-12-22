// 읽기 경로 (spec 4.3 · 7.3 · 9.2 의 「reads」) — 모든 사용자가 함께 쓰는 기억(캐시)과 「한 번만 띄우기」.
//   /list 5초 · generate get 5초(번호마다) · /cost 10분(인자마다) · 계정 20초, 실패했을 때 60초 안의 옛 답, 「내가 만든 것」 표시.
// 시계를 멈춰 두고(clock frozen) 손으로 옮긴다 — 기억한 시간은 서버가 받은 시계로만 잰다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { assertNoSpawns, createClock, startServer, waitFor } from './helpers/harness.mjs';
import { FAKE, PARITY_LIMITS, pngBytes } from './helpers/parity-cases.mjs';
import {
  argvOf, assertJsonAnswer, callsOf, clientTag, expectFail, expectInput, INPUT, placeholders, uniquePrompt, used, videoBody, videoCostArgv,
} from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const BASE = 'duration=5&aspect_ratio=9:16&resolution=720p';
const LIST_ARGV = Object.freeze(['generate', 'list', '--video', '--size', '40']);
const ok = (r, where = '') => { assert.equal(r.status, 200, `${where} ${r.status} ${r.text}`); assertJsonAnswer(r, where); return r; };
const list = (server, more) => server.request('GET', '/list', more);
const cost = (server, query = BASE) => server.request('GET', `/cost?${query}`);
const generateCalls = (server) => server.cliCalls().filter((call) => call.argv[0] === 'generate');
const lists = (server) => callsOf(server, 'generate list');
const costs = (server) => callsOf(server, 'generate cost');
const gets = (server, id) => callsOf(server, 'generate get').filter((call) => call.argv[2] === id);
const idsOf = (r) => r.json.items.map((item) => item.id);
// 통행증을 먼저 한 번 확인시켜 둔다 (발급처에 묻는 일이 읽기 시험에 섞이지 않게) — 검사에서 떨어지는 요청이라 프로그램은 뜨지 않는다
async function warm(server) {
  expectInput(await server.request('GET', '/cost'), 400, INPUT.value, '준비');
  server.resetCalls();
}

describe('읽기: 함께 쓰는 기억과 한 번만 띄우기', { concurrency: 5 }, () => {
  it('7.3 GET /list: 10명이 한꺼번에 물어도 프로그램은 한 번만 뜬다 — 읽는 중에 온 요청도 그 읽기에 탄다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    await warm(server);
    const answers = await Promise.all(Array.from({ length: 10 }, () => list(server)));
    for (const r of answers) {
      ok(r);
      assert.deepEqual(Object.keys(r.json).sort(), ['dailyLimit', 'items', 'usedToday']);
      assert.deepEqual(idsOf(r), FAKE.listIds);
      assert.deepEqual([r.json.usedToday, r.json.dailyLimit], [0, PARITY_LIMITS.videos]);
    }
    await server.idle();
    assert.deepEqual(generateCalls(server).map(argvOf), [[...LIST_ARGV]], '10개의 요청에 프로그램 한 번');

    // 느린 프로그램: 먼저 온 다섯이 기다리는 중에 다섯이 더 와도 새로 띄우지 않는다
    server.clock.advance(6000);   // 기억한 목록이 지났다
    server.setScenario({ 'generate list': { delayMs: 900 } });
    server.resetCalls();
    const firstWave = Array.from({ length: 5 }, () => list(server));
    await waitFor(() => lists(server).length >= 1, { message: '목록을 읽는 프로그램이 뜨지 않았어요' });
    const secondWave = Array.from({ length: 5 }, () => list(server));
    for (const r of await Promise.all([...firstWave, ...secondWave])) assert.deepEqual(idsOf(ok(r)), FAKE.listIds);
    await server.idle();
    assert.deepEqual(generateCalls(server).map(argvOf), [[...LIST_ARGV]]);
    assert.deepEqual(used(server), [0, 0, 0], '읽기는 오늘 만든 수를 건드리지 않는다');
  });

  it('7.3 GET /list 는 5초 동안 기억한다 — 4.9초 뒤에는 기억한 답, 5.1초 뒤에는 다시 묻는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({ ...ROOMY, clock });
    t.after(() => server.close());
    await warm(server);
    assert.deepEqual(idsOf(ok(await list(server))), FAKE.listIds);
    assert.equal(lists(server).length, 1);
    server.setScenario({ 'generate list': { out: [] } });   // 그사이 Higgsfield 쪽 목록이 바뀌었다
    clock.advance(4900);
    assert.deepEqual(idsOf(ok(await list(server), '4.9초 뒤')), FAKE.listIds, '아직 기억한 답이다');
    assert.equal(lists(server).length, 1, '4.9초 뒤에는 묻지 않는다');
    clock.advance(200);
    assert.deepEqual(idsOf(ok(await list(server), '5.1초 뒤')), [], '새로 읽은 답이다');
    assert.equal(lists(server).length, 2, '5.1초 뒤에는 다시 묻는다');
  });

  it('7.3 · 7.2 만들기가 끝나면(성공 · 결과 모름) 목록 기억을 버린다 — 5초 안에 다시 봐도 새 영상이 보이고, 읽던 목록에 타지 않는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({ ...ROOMY, clock });
    t.after(() => server.close());
    await warm(server);
    const [old, made, unsure, late] = Array.from({ length: 4 }, () => randomUUID());
    const row = (id) => ({ id, job_type: 'seedance_2_5', status: 'queued', created_at: '2026-12-04T01:00:00.000000Z', params: { prompt: '목록 시험', duration: 5 } });
    const create = (label) => server.request('POST', '/generate', { body: videoBody(uniquePrompt(label)) });
    server.setScenario({ 'generate list': { out: [row(old)] } });
    assert.deepEqual(idsOf(ok(await list(server))), [old]);
    // 성공 → 바로 다음 목록에 보인다 (「만든 영상」에 방금 만든 영상이 5초 동안 안 보이면 또 누른다)
    server.setScenario({ 'generate create': { out: [made] }, 'generate list': { out: [row(made), row(old)] } });
    assert.equal(ok(await create('목록에 바로')).json.id, made);
    assert.deepEqual(idsOf(ok(await list(server), '만든 바로 뒤')), [made, old]);
    assert.equal(lists(server).length, 2);
    // 결과 모름(504) → 「목록을 먼저 보라」고 했으니 기억한 목록을 주면 안 된다
    server.setScenario({ 'generate create': { code: 0, out: '{}' }, 'generate list': { out: [row(unsure), row(made), row(old)] } });
    expectFail(await create('결과 모름'), 'unknown_state');
    assert.deepEqual(idsOf(ok(await list(server), '결과 모름 바로 뒤')), [unsure, made, old]);
    assert.equal(lists(server).length, 3);
    // 만들기 전에 시작한 느린 목록 읽기: 만든 뒤에 온 요청은 그 읽기에 타지 않고 새로 읽는다
    clock.advance(6000);
    server.setScenario({
      'generate create': { out: [late] },
      'generate list': [{ delayMs: 1500, out: [row(unsure), row(made), row(old)], times: 1 }, { out: [row(late), row(unsure), row(made), row(old)] }],
    });
    server.resetCalls();
    const slow = list(server);
    await waitFor(() => lists(server).length >= 1, { message: '목록 프로그램이 뜨지 않았어요' });
    assert.equal(ok(await create('읽는 중에 만듦')).json.id, late);
    assert.deepEqual(idsOf(ok(await list(server), '만든 뒤 (먼저 시작한 읽기가 아직 도는 중)')), [late, unsure, made, old]);
    assert.deepEqual(idsOf(ok(await slow)), [unsure, made, old], '먼저 물은 요청은 그때 읽은 답');
    assert.deepEqual(idsOf(ok(await list(server), '그 뒤')), [late, unsure, made, old], '만들기 전에 시작한 읽기의 답은 기억하지 않는다');
    assert.equal(lists(server).length, 2);
  });

  it('4.3 GET /list: 프로그램이 실패해도 60초 안에 읽어 둔 답이 있으면 그것을 준다 — 60초가 지나면 오류', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({ ...ROOMY, clock });
    t.after(() => server.close());
    await warm(server);
    const fresh = ok(await list(server)).json;
    const readAt = clock.now();   // 마지막으로 잘 읽은 때 (시계는 멈춰 있다)
    const other = { 'generate list': { code: 1, err: 'Error: upstream exploded' } };
    const network = { 'generate list': { code: 1, err: 'Error: dial tcp 198.51.100.7:443: connect: connection refused' } };
    const garbage = { 'generate list': { code: 0, out: '<html>502 Bad Gateway</html>' } };   // 0으로 끝났지만 JSON 이 아니다

    for (const [name, after, scenario] of [['그 밖의 실패', 6_000, other], ['연결 실패', 30_000, network], ['JSON 이 아닌 답', 45_000, garbage], ['그 밖의 실패(59초)', 59_000, other]]) {
      clock.set(readAt + after);
      server.setScenario(scenario);
      const before = lists(server).length;
      const r = ok(await list(server), `${name} · ${after / 1000}초 뒤`);
      assert.deepEqual(r.json.items, fresh.items, `${name}: 읽어 둔 답을 준다`);
      assert.equal(lists(server).length, before + 1, `${name}: 새로 읽으려 하긴 했다`);
    }

    clock.set(readAt + 61_000);   // 마지막으로 잘 읽은 지 61초
    server.setScenario(other);
    expectFail(await list(server), 'hf_error', { where: '61초 뒤 · 그 밖의 실패' });
    server.setScenario(network);
    expectFail(await list(server), 'hf_unreachable', { where: '61초 뒤 · 연결 실패' });
    server.setScenario(garbage);
    expectFail(await list(server), 'hf_error', { where: '61초 뒤 · JSON 이 아닌 답' });
    // 실패는 기억하지 않는다 — 고쳐지면 바로 새 답
    server.setScenario({});
    const before = lists(server).length;
    assert.deepEqual(idsOf(ok(await list(server), '다시 살아난 뒤')), FAKE.listIds);
    assert.equal(lists(server).length, before + 1);
  });

  it('4.3 · 6.3 읽기 줄이 밀렸을 때: 읽어 둔 답이 있으면 그것을, 없으면 503 — 프로그램을 더 띄우지 않는다', { timeout: 60000 }, async (t) => {
    // 느린 프로그램(4초)과 기다림(0.4초) 사이를 넉넉히 둔다 — 바쁠 때 답이 늦어도 「느린 프로그램을 기다렸다」와 헷갈리지 않게
    const server = await startServer({ ...ROOMY, readConcurrency: 1, timing: { readWaitMs: 400 }, scenario: { 'generate cost': [{ delayMs: 4000, times: 1 }] } });
    t.after(() => server.close());
    await warm(server);
    const fresh = ok(await list(server)).json;
    const slow = cost(server);   // 하나뿐인 읽기 자리를 4초 동안 차지한다
    await waitFor(() => costs(server).length >= 1, { message: '값을 묻는 프로그램이 뜨지 않았어요' });
    server.clock.advance(6000);   // 목록은 5초가 지났다 (60초는 안 지났다)
    const [stale, nothing] = await Promise.all([list(server), cost(server, BASE.replace('duration=5', 'duration=6'))]);
    assert.deepEqual(ok(stale, '읽어 둔 목록이 있는 요청').json.items, fresh.items);
    // 읽어 둔 답이 없는 요청: 기다리다(0.4초) 503. spec 은 코드를 정하지 않았다 → 목록(4.4)의 두 503 중 하나면 된다
    assert.equal(nothing.status, 503, nothing.text);
    assert.ok(['busy', 'hf_unreachable'].includes(nothing.json.code), nothing.text);
    expectFail(nothing, nothing.json.code, { where: '읽어 둔 답이 없는 요청' });
    assert.ok(nothing.ms < 3000, `느린 프로그램(4초)이 끝나기를 기다리지 않는다 (${nothing.ms}ms)`);
    assert.deepEqual(ok(await slow, '자리를 차지했던 요청').json, { credits: FAKE.cost.video });
    assert.deepEqual(generateCalls(server).map((call) => call.argv[1]), ['list', 'cost'], '밀린 요청들은 프로그램을 띄우지 않았다');
    // 밀려서 못 읽은 것은 기억하지 않는다 → 자리가 나면 바로 읽는다
    assert.deepEqual(ok(await cost(server, BASE.replace('duration=5', 'duration=6'))).json, { credits: FAKE.cost.video });
    assert.equal(costs(server).length, 2);
  });

  it('6.3 줄에서 기다리던 읽기는 앞의 읽기가 「다른 계정」을 알아챈 뒤에 띄울지 정한다 → 503 hf_account, 목록 프로그램은 뜨지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, readConcurrency: 1, timing: { accountTtlMs: 0, workspaceTtlMs: 0, listTtlMs: 0 } });
    t.after(() => server.close());
    await warm(server);
    server.setScenario({ 'account status': { delayMs: 600, out: { credits: 1, email: 'someone-else@example.com', subscription_plan_type: 'free' } } });
    const account = server.request('GET', '/account');   // 계정(0.6초) → 작업공간 목록 차례로 하나뿐인 읽기 자리를 쓴다
    await waitFor(() => callsOf(server, 'account status').length >= 1, { message: '계정을 묻는 프로그램이 뜨지 않았어요' });
    const listed = list(server);   // 그 뒤에 줄을 선다
    const [a, l] = await Promise.all([account, listed]);
    for (const [r, where] of [[a, '/account'], [l, '/list']]) {
      assert.equal(r.status, 503, `${where}: ${r.text}`);
      assert.equal(r.json.code, 'hf_account', `${where}: ${r.text}`);
    }
    await server.idle();
    assert.deepEqual(lists(server), [], '다른 계정인 것을 알고도 줄에서 기다리던 목록 읽기를 띄웠어요');
    assert.deepEqual(server.cliCommands(), ['account status', 'workspace list']);
  });

  it('6.3 줄에 선 읽기 열두 개 가운데 로그인이 풀리면: 이미 떠 있던 셋 말고는 띄우지 않고 나머지는 503 hf_login', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, readConcurrency: 3 });
    t.after(() => server.close());
    await warm(server);
    server.setScenario({ 'generate cost': { code: 1, err: 'Error: not authenticated', delayMs: 1500 } });
    const durations = Array.from({ length: 12 }, (_, i) => i + 4);   // 4 … 15초 — 저마다 다른 물음 (함께 쓰는 읽기가 아니다)
    const asks = durations.map((seconds) => cost(server, BASE.replace('duration=5', `duration=${seconds}`)));
    const stats = () => server.app.internals.cli.stats();
    await waitFor(() => stats().running === 3 && stats().waiting === 9, { timeoutMs: 15_000, message: () => `셋이 돌고 아홉이 기다리는 때가 오지 않았어요: ${JSON.stringify(stats())}` });
    const answers = await Promise.all(asks);
    await server.idle();
    const spawned = costs(server).length;
    assert.ok(spawned >= 1 && spawned <= 3, `떠 있던 셋 말고는 띄우지 않아야 해요 (뜬 수 ${spawned})`);
    const failed = server.lines().filter((line) => line.msg === 'cli read failed' && line.kind === 'auth');
    assert.equal(failed.length, spawned, '뜬 것마다 「로그인 안 됨」 한 줄');
    answers.forEach((r, i) => expectFail(r, 'hf_login', { where: `${durations[i]}초` }));
    server.resetCalls();
    expectFail(await cost(server, BASE.replace('duration=5', 'duration=20')), 'hf_login');
    await assertNoSpawns(server, '풀린 뒤의 읽기');
  });

  it('7.3 읽기는 프로그램을 기한까지만 기다린다 → 503 hf_unreachable (60초 안에 읽어 둔 답이 있으면 그것)', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { readDeadlineMs: 2000 } });
    t.after(() => server.close());
    await warm(server);
    // 바쁠 때는 처음 목록 읽기(가짜 프로그램)마저 기한(2초)을 넘겨 503 이 될 수 있다 → 읽어 둔 목록이 생길 때까지 다시 묻는다
    // (늦게 끝난 그 읽기도 답을 기억해 두므로 다음 물음은 곧 200 이다)
    const fresh = (await waitFor(async () => { const r = await list(server); return r.status === 200 ? ok(r, '처음 목록') : null; },
      { timeoutMs: 20000, intervalMs: 200, message: '처음 목록을 읽어 두지 못했어요' })).json;
    server.clock.advance(6000);
    server.setScenario({ 'generate list': { delayMs: 4500 }, 'generate cost': { delayMs: 4500 } });
    server.resetCalls();
    const [stale, late, alsoLate] = await Promise.all([list(server), cost(server), cost(server)]);
    assert.deepEqual(ok(stale, '읽어 둔 목록').json.items, fresh.items);
    for (const r of [late, alsoLate]) {
      expectFail(r, 'hf_unreachable', { where: '읽어 둔 답이 없는 요청' });
      assert.ok(r.ms >= 1500 && r.ms < 4000, `기한(2초)에 답한다 — 프로그램(4.5초)이 끝나기 전에 (${r.ms}ms)`);
    }
    assert.ok(stale.ms < 4000, `옛 답도 기한에 준다 (${stale.ms}ms)`);
    await server.idle(15000);
    assert.deepEqual(generateCalls(server).map((call) => call.argv[1]).sort(), ['cost', 'list'], '기다리던 둘이 프로그램 하나를 함께 썼다');
  });

  it('7.3 GET /cost 는 마지막 인자 배열마다 10분 기억한다 — 같은 인자가 되는 물음은 함께 쓰고, 다르면 따로 묻는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({ ...ROOMY, clock });
    t.after(() => server.close());
    await warm(server);
    const credits = { credits: FAKE.cost.video };
    // 도우미 490–504번째 줄대로 풀면 모두 같은 인자가 된다
    const same = [
      BASE,
      'resolution=720p&aspect_ratio=9:16&duration=5',
      BASE.replace('duration=5', 'duration=5.4'), BASE.replace('duration=5', 'duration=4.5'),
      `${BASE}&model=seedance_2_5`, `${BASE}&model=sora`,
      `${BASE}&generate_audio=true`, `${BASE}&generate_audio=1`,
      `${BASE}&images=0`, `${BASE}&images=abc`, `${BASE}&images=-3`, `${BASE}&images=0.4`,
      `${BASE}&draft=false`, `${BASE}&draft=1`, `${BASE}&something=else`,
    ];
    for (const query of same) assert.deepEqual(ok(await cost(server, query), query).json, credits, query);
    assert.deepEqual(costs(server).map(argvOf), [videoCostArgv()], '같은 인자는 한 번만 묻는다');

    // 인자가 달라지면 따로 묻는다 (그리고 정확히 그 인자로)
    const different = [
      [BASE.replace('duration=5', 'duration=6'), videoCostArgv({ duration: 6 })],
      [BASE.replace('720p', '1080p'), videoCostArgv({ resolution: '1080p' })],
      [BASE.replace('9:16', '16:9'), videoCostArgv({ aspect: '16:9' })],
      [`${BASE}&generate_audio=false`, videoCostArgv({ audio: false })],
      [`${BASE}&draft=true`, videoCostArgv({ extra: ['--draft=true'] })],
      [`${BASE}&images=2`, videoCostArgv({ extra: ['--mode=omni_reference', ...placeholders(2)] })],
      [`${BASE}&images=40`, videoCostArgv({ extra: ['--mode=omni_reference', ...placeholders(30)] })],
      [`${BASE}&draft_job_id=${FAKE.video.draftDone}`, videoCostArgv({ extra: ['--draft=false', `--draft_job_id=${FAKE.video.draftDone}`, '--mode=omni_reference', ...placeholders(2)] })],   // 초안에 붙은 사진 두 장
      [`${BASE}&model=magi_2`, videoCostArgv({ model: 'magi_2', resolution: '1080p' })],
      [`${BASE}&model=happy_wan&images=2&draft=true`, videoCostArgv({ model: 'happy_wan', extra: placeholders(2) })],   // 초안 · --mode 없음
      [BASE.replace('duration=5', 'duration=45') + '&model=happy_wan', videoCostArgv({ model: 'happy_wan', duration: 45 })],
    ];
    const seen = [videoCostArgv()];
    for (const [query, argv] of different) {
      assert.deepEqual(ok(await cost(server, query), query).json, credits, query);
      assert.deepEqual(ok(await cost(server, query), `${query} (두 번째)`).json, credits, query);
      seen.push(argv);
      assert.deepEqual(costs(server).map(argvOf), seen, query);
    }
    // MAGI-2 는 언제나 1080p · 초안 없음 → 해상도나 초안이 달라도 같은 인자다
    for (const query of ['model=magi_2&duration=5&aspect_ratio=9:16&resolution=480p', `${BASE}&model=magi_2&draft=true`, `${BASE}&model=magi_2&draft_job_id=not-a-uuid`]) {
      assert.deepEqual(ok(await cost(server, query), query).json, credits, query);
    }
    assert.equal(costs(server).length, seen.length, 'MAGI-2 의 같은 인자는 다시 묻지 않는다');

    // 10분: 9분 59초 뒤에는 기억한 답, 10분 1초 뒤에는 다시 묻는다
    clock.advance(599_000);
    for (const query of [BASE, `${BASE}&images=2`]) ok(await cost(server, query), '9분 59초 뒤');
    assert.equal(costs(server).length, seen.length, '10분 안에는 묻지 않는다');
    clock.advance(2_000);
    ok(await cost(server, BASE), '10분 1초 뒤');
    assert.deepEqual(costs(server).map(argvOf), [...seen, videoCostArgv()], '10분이 지나면 다시 묻는다');

    // 틀린 값은 400 이고 프로그램을 띄우지 않는다
    const before = server.cliCalls().length;
    for (const query of ['', 'duration=3&aspect_ratio=9:16&resolution=720p', 'duration=31&aspect_ratio=9:16&resolution=720p', 'duration=5&aspect_ratio=2:1&resolution=720p',
      'duration=5&aspect_ratio=9:16&resolution=4k', `${BASE}&draft_job_id=not-a-uuid`, 'duration=5&aspect_ratio=9:16', 'duration=--draft%3Dtrue&aspect_ratio=9:16&resolution=720p',
      'duration=46&aspect_ratio=9:16&resolution=720p&model=happy_wan', 'duration=45&aspect_ratio=9:16&resolution=720p&model=magi_2']) {
      expectInput(await cost(server, query), 400, INPUT.value, query);
    }
    assert.equal(server.cliCalls().length, before, '틀린 값에는 프로그램을 띄우지 않는다');
  });

  it('7.3 GET /cost: 한꺼번에 온 같은 물음은 한 번만 띄우고, 실패한 답은 기억하지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate cost': { delayMs: 700 } } });
    t.after(() => server.close());
    await warm(server);
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => cost(server, i % 2 ? BASE : `${BASE}&images=0`)));
    for (const r of answers) assert.deepEqual(ok(r).json, { credits: FAKE.cost.video });
    await server.idle();
    assert.deepEqual(costs(server).map(argvOf), [videoCostArgv()], '10개의 물음에 프로그램 한 번');

    const failures = [
      ['그 밖의 실패', { code: 1, err: 'Error: upstream exploded' }, 'hf_error'],
      ['JSON 이 아닌 답', { code: 0, out: 'ok\n' }, 'hf_error'],
      ['숫자가 아닌 값', { out: { credits: '35' } }, 'hf_error'],
      ['값이 없는 답', { out: {} }, 'hf_error'],
      ['연결 실패', { code: 1, err: 'Error: higgsfield: request failed (no response received)' }, 'hf_unreachable'],
      ['크레딧 부족', { code: 1, err: 'Error: Insufficient credits' }, 'hf_credits'],
    ];
    let duration = 6;
    for (const [name, rule, code] of failures) {
      const query = BASE.replace('duration=5', `duration=${duration}`);
      duration += 1;
      server.resetCalls();
      server.setScenario({ 'generate cost': rule });
      expectFail(await cost(server, query), code, { where: name });
      expectFail(await cost(server, query), code, { where: `${name} (두 번째)` });
      assert.equal(costs(server).length, 2, `${name}: 실패한 답은 기억하지 않는다 — 다시 물었다`);
      server.setScenario({});
      assert.deepEqual(ok(await cost(server, query), `${name} 뒤`).json, { credits: FAKE.cost.video });
      assert.equal(costs(server).length, 3, name);
      assert.deepEqual(ok(await cost(server, query), `${name} 뒤 (기억한 답)`).json, { credits: FAKE.cost.video });
      assert.equal(costs(server).length, 3, `${name}: 성공한 답은 기억한다`);
    }
  });

  it('7.3 generate get 은 번호마다 5초 기억한다 (콘티 그림 받기로 확인) — 한꺼번에 와도 한 번만', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const ids = [randomUUID(), randomUUID()];
    const row = (id) => ({ id, job_type: 'gpt_image_2_6', status: 'completed', created_at: '2026-12-02T09:30:12.640000Z',
      params: { aspect_ratio: '16:9', prompt: '콘티 4컷' }, result_url: `https://cdn.example.invalid/images/${id}.png`, min_result_url: null });
    const downloads = [];
    const httpsGet = async (url) => { downloads.push(url); return { status: 200, headers: { 'content-type': 'image/png' }, body: pngBytes(7) }; };
    const server = await startServer({
      ...ROOMY, clock, httpsGet,
      state: { jobs: Object.fromEntries(ids.map((id) => [id, { k: 'board', at: clock.now(), c: '' }])) },
      scenario: Object.fromEntries(ids.map((id) => [`generate get ${id}`, { out: row(id), delayMs: 300 }])),
    });
    t.after(() => server.close());
    await warm(server);
    const image = (id) => server.request('GET', `/storyboard/image?id=${id}`);
    const data = `data:image/png;base64,${pngBytes(7).toString('base64')}`;
    // 둘이 한꺼번에 (그림 받기는 한 번에 둘까지라 — spec 7.4 — 셋부터는 503 busy 다)
    for (const r of await Promise.all([image(ids[0]), image(ids[0])])) assert.deepEqual(ok(r).json, { data });
    assert.equal(gets(server, ids[0]).length, 1, '둘이 한꺼번에 물어도 한 번');
    assert.deepEqual(argvOf(gets(server, ids[0])[0]), ['generate', 'get', ids[0]]);
    ok(await image(ids[0]));
    assert.equal(gets(server, ids[0]).length, 1, '바로 다시 물으면 기억한 답');
    ok(await image(ids[1]));
    assert.equal(gets(server, ids[1]).length, 1, '다른 번호는 따로 묻는다');
    clock.advance(4900);
    ok(await image(ids[0]));
    assert.equal(gets(server, ids[0]).length, 1, '4.9초 뒤에도 기억한 답');
    clock.advance(200);
    ok(await image(ids[0]));
    assert.equal(gets(server, ids[0]).length, 2, '5.1초 뒤에는 다시 묻는다');
    assert.ok(downloads.every((url) => url === `https://cdn.example.invalid/images/${ids[0]}.png` || url === `https://cdn.example.invalid/images/${ids[1]}.png`), downloads.join(', '));
  });

  it('7.3 generate get 5초 기억은 초안 확정에도 똑같다 — 같은 초안을 5초 안에 두 번 확정해도 초안은 한 번만 읽는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({ ...ROOMY, clock });
    t.after(() => server.close());
    await warm(server);
    const confirm = (resolution) => server.request('POST', '/generate', { body: { draft_job_id: FAKE.video.draftDone, resolution } });
    ok(await confirm('720p'), '첫 확정');
    ok(await confirm('1080p'), '둘째 확정');
    await server.idle();
    assert.equal(callsOf(server, 'generate create').length, 2, '확정은 둘 다 접수된다');
    assert.equal(gets(server, FAKE.video.draftDone).length, 1, 'spec 7.3: generate get 은 번호마다 5초 기억한다 (7.2-5 의 초안 읽기도 「읽기」다)');
    clock.advance(5100);
    ok(await confirm('480p'), '5.1초 뒤');
    await server.idle();
    assert.equal(gets(server, FAKE.video.draftDone).length, 2, '5초가 지나면 다시 읽는다');
  });

  it('4.3 GET /account: 프로그램에 묻는 부분은 20초 기억 · 한 번만 띄우기 · 만들기가 성공하면 버린다 — 오늘 만든 수는 언제나 지금 값', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({ ...ROOMY, clock });
    t.after(() => server.close());
    await warm(server);
    const account = () => server.request('GET', '/account');
    const statusCalls = () => callsOf(server, 'account status').length;
    const counters = (r) => ({ usedToday: r.json.usedToday, dailyLimit: r.json.dailyLimit, secondsToday: r.json.secondsToday, dailySeconds: r.json.dailySeconds, scope: r.json.scope, limits: r.json.limits });
    const expected = (videos, seconds, boards) => ({
      usedToday: videos, dailyLimit: PARITY_LIMITS.videos, secondsToday: seconds, dailySeconds: PARITY_LIMITS.seconds, scope: 'team',
      limits: { video: { used: videos, limit: PARITY_LIMITS.videos, seconds, secondsLimit: PARITY_LIMITS.seconds }, board: { used: boards, limit: PARITY_LIMITS.boards } },
    });

    clock.advance(61_000);   // 켤 때 읽어 둔 것(계정 20초 · 작업공간 60초)이 모두 지났다
    const answers = await Promise.all(Array.from({ length: 10 }, () => account()));
    for (const r of answers) {
      ok(r);
      assert.deepEqual(Object.keys(r.json).sort(), ['account', 'accountCount', 'accountOk', 'activeAccount', 'credits', 'dailyLimit', 'dailySeconds', 'limits',
        'locked', 'lockedAccount', 'plan', 'scope', 'secondsToday', 'signedIn', 'usedToday', 'workspace', 'workspaceError']);
      assert.deepEqual([r.json.signedIn, r.json.plan, r.json.credits, r.json.account, r.json.locked, r.json.lockedAccount, r.json.accountOk, r.json.activeAccount, r.json.accountCount, r.json.workspaceError],
        [true, FAKE.plan, FAKE.credits, FAKE.maskedEmail, true, FAKE.maskedEmail, true, 'main', 1, '']);
      assert.equal(typeof r.json.workspace, 'string');
      assert.deepEqual(counters(r), expected(0, 0, 0));
      assert.ok(!r.text.includes(FAKE.email), '계정 주소는 가려서만 준다');
    }
    await server.idle();
    assert.equal(statusCalls(), 1, '10개의 요청에 account status 한 번');
    assert.ok(callsOf(server, 'workspace list').length <= 1, 'workspace list 도 많아야 한 번');

    clock.advance(19_000);
    ok(await account());
    assert.equal(statusCalls(), 1, '19초 뒤에는 기억한 답');
    clock.advance(2_000);
    ok(await account());
    assert.equal(statusCalls(), 2, '21초 뒤에는 다시 묻는다');
    assert.ok(callsOf(server, 'workspace list').length <= 1, '작업공간 목록은 60초 기억한다');

    // 만들기가 성공하면(크레딧이 바뀌었다) 20초가 안 지났어도 다시 묻는다
    ok(await server.request('POST', '/generate', { body: videoBody(uniquePrompt('계정 기억 버리기')) }), '만들기');
    const afterCreate = ok(await account(), '만든 뒤');
    assert.equal(statusCalls(), 3, '성공한 만들기 뒤에는 다시 묻는다');
    assert.deepEqual(counters(afterCreate), expected(1, 5, 0));
    ok(await account());
    assert.equal(statusCalls(), 3, '그 뒤 20초 동안은 다시 기억한다');

    // 오늘 만든 수는 기억하지 않는다: 거절된 만들기(자리는 그대로 — 7.2-12)와 콘티 뒤에도 바로 지금 값이다
    server.setScenario({ 'generate create seedance_2_5': { code: 1, err: 'Error: rejected by moderation' } });
    expectFail(await server.request('POST', '/generate', { body: videoBody(uniquePrompt('거절되는 만들기'), { duration: 7 }) }), 'hf_error');
    assert.deepEqual(counters(ok(await account(), '거절된 만들기 뒤')), expected(2, 12, 0));
    server.setScenario({});
    ok(await server.request('POST', '/storyboard', { body: { prompt: uniquePrompt('콘티'), aspect_ratio: '16:9' } }), '콘티');
    assert.deepEqual(counters(ok(await account(), '콘티 뒤')), expected(2, 12, 1));
    assert.deepEqual(used(server), [2, 12, 1]);
  });

  it('4.3 X-Maker-Client: 이 서버로 만든 작업에만 mine 이 붙고, 값은 요청마다 다르다 (기억한 목록을 함께 써도)', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const alice = `maker-${randomUUID()}`;   // 메이커가 브라우저마다 만들어 보내는 번호 (8~64자)
    const bob = `maker_${randomUUID().replace(/-/g, '_')}`;
    const server = await startServer({
      ...ROOMY, clock,
      state: { jobs: {
        [FAKE.video.plain]: { k: 'video', at: clock.now(), c: clientTag(alice) },
        [FAKE.video.queued]: { k: 'video', at: clock.now(), c: clientTag(bob) },
        [FAKE.video.magi]: { k: 'video', at: clock.now(), c: '' },   // 번호 없이 만든 작업
      } },
    });
    t.after(() => server.close());
    await warm(server);
    const mineOf = (r) => Object.fromEntries(r.json.items.filter((item) => 'mine' in item).map((item) => [item.id, item.mine]));
    const as = (client) => list(server, client === null ? {} : { headers: { 'x-maker-client': client } });

    assert.deepEqual(mineOf(ok(await as(alice))), { [FAKE.video.plain]: true, [FAKE.video.queued]: false, [FAKE.video.magi]: false });
    assert.deepEqual(mineOf(ok(await as(bob))), { [FAKE.video.plain]: false, [FAKE.video.queued]: true, [FAKE.video.magi]: false });
    // 번호가 없거나 모양이 틀리면(8자 미만 · 64자 초과 · 다른 글자) mine 은 아예 붙지 않는다
    for (const client of [null, 'short', 'x'.repeat(65), 'has space 12345678', 'semi;colon-12345678']) {
      const r = ok(await as(client), String(client));
      assert.deepEqual(mineOf(r), {}, `mine 이 붙으면 안 된다: ${client}`);
      assert.deepEqual(idsOf(r), FAKE.listIds);
    }
    // 모양의 끝(8자 · 64자)은 받는다 — 남의 번호이므로 false
    for (const client of ['a2345678', 'Z'.repeat(64)]) {
      assert.deepEqual(mineOf(ok(await as(client), client)), { [FAKE.video.plain]: false, [FAKE.video.queued]: false, [FAKE.video.magi]: false });
    }
    assert.equal(lists(server).length, 1, '목록은 모두가 함께 쓴다 — mine 만 요청마다 다르다');
    for (const r of [await as(alice), await as(null)]) assert.deepEqual(idsOf(ok(r)), FAKE.listIds, '목록의 줄 수 · 순서는 같다');

    // 처음부터 끝까지: alice 가 만든 영상은 alice 에게만 true, 서버는 번호의 sha256 앞 8글자만 적어 둔다
    server.setScenario({ 'generate create': { out: [FAKE.video.failed] } });
    assert.equal(ok(await server.request('POST', '/generate', { body: videoBody(uniquePrompt('내 영상')), headers: { 'x-maker-client': alice } })).json.id, FAKE.video.failed);
    server.setScenario({});
    clock.advance(6000);
    assert.equal(mineOf(ok(await as(alice)))[FAKE.video.failed], true);
    assert.equal(mineOf(ok(await as(bob)))[FAKE.video.failed], false);
    const saved = server.files.readState().jobs[FAKE.video.failed];
    assert.deepEqual([saved.k, saved.c], ['video', clientTag(alice)]);
    assert.match(saved.c, /^[0-9a-f]{8}$/);
    const stateText = readFileSync(server.paths.state, 'utf8');
    for (const client of [alice, bob]) {
      assert.ok(!stateText.includes(client), 'state.json 에 메이커 번호를 그대로 적으면 안 된다');
      assert.ok(!server.logText().includes(client), '로그에도 그대로 적으면 안 된다');
    }
  });

  it('4.3 GET /list: 걸러 내기와 줄 모양은 도우미 278–292 · 487번째 줄 그대로 (시험이 정한 줄들로)', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const [a1, a2, a3, a4, a6] = Array.from({ length: 5 }, () => randomUUID());
    const [m1, m2, m3] = FAKE.media;
    const rows = [
      { id: a1, created_at: '2026-12-02T01:02:03.000000Z', status: 'completed', job_type: 'seedance_2_5', result_url: 'https://cdn.example.invalid/v/1.mp4', min_result_url: 'https://cdn.example.invalid/v/1_min.mp4',
        display_name: 'Seedance 2.5', thumbnail_url: 'https://cdn.example.invalid/v/1.jpg', secret_note: '목록에 나가면 안 되는 칸',
        params: { prompt: '가'.repeat(700), duration: 5, aspect_ratio: '9:16', resolution: '720p', generate_audio: true, draft: 'true', draft_job_id: a2, batch_size: 1,
          medias: [{ data: { id: m1, type: 'media_input' }, role: 'image' }, { id: m2 }, m3, 'nope', null, { data: { id: 'bad' } }] } },
      { id: a2, created_at: '2026-12-01T23:00:00.000000Z', status: 'in_progress', job_type: 'magi_2', result_url: 'http://insecure.example.invalid/v/2.mp4',
        params: { prompt: '镜头缓慢推进', duration: 10, aspect_ratio: '16:9', resolution: '1080p', generate_audio: 'False', draft: false, draft_job_id: 'not-a-uuid', image_references: [m1, 'x'] } },
      { id: a3, created_at: '2026-12-01T22:00:00.000000Z', status: 'completed', job_type: 'kling_3_0', result_url: 'https://cdn.example.invalid/v/3.mp4', params: { prompt: '다른 모델' } },
      { id: a4, job_type: 'seedance_2_0' },                                              // 거의 빈 줄
      { id: randomUUID(), status: 'completed', params: { prompt: '모델 이름이 없는 줄' } },   // job_type 없음 → 빠진다
      { id: a6, created_at: '2026-11-30T00:00:00.000000Z', status: 'failed', job_type: 'seedance_pro_next', result_url: null, params: { prompt: 'seedance 로 시작하면 모두', draft: true, medias: 'not-a-list', image_references: [m3] } },
      { id: randomUUID(), status: 'completed', job_type: 'gpt_image_2_6', params: { prompt: '그림' } },
      { id: randomUUID(), status: 'completed', job_type: 'MAGI_2', params: { prompt: '대문자는 다른 이름이다' } },
    ];
    const expected = [
      { id: a1, created_at: '2026-12-02T01:02:03.000000Z', status: 'completed', job_type: 'seedance_2_5', prompt: '가'.repeat(600),
        params: { duration: 5, aspect_ratio: '9:16', resolution: '720p', generate_audio: true }, draft: true, from_draft: true, refs: 3, video_url: 'https://cdn.example.invalid/v/1.mp4' },
      { id: a2, created_at: '2026-12-01T23:00:00.000000Z', status: 'in_progress', job_type: 'magi_2', prompt: '镜头缓慢推进',
        params: { duration: 10, aspect_ratio: '16:9', resolution: '1080p', generate_audio: 'False' }, draft: false, from_draft: false, refs: 1, video_url: '' },
      { id: a4, created_at: null, status: '', job_type: 'seedance_2_0', prompt: '', params: {}, draft: false, from_draft: false, refs: 0, video_url: '' },
      { id: a6, created_at: '2026-11-30T00:00:00.000000Z', status: 'failed', job_type: 'seedance_pro_next', prompt: 'seedance 로 시작하면 모두', params: {}, draft: true, from_draft: false, refs: 1, video_url: '' },
    ];
    const server = await startServer({ ...ROOMY, clock, state: { video: { count: 7, seconds: 61 } }, scenario: { 'generate list': { out: rows } } });
    t.after(() => server.close());
    await warm(server);
    // 프로그램이 주는 세 가지 모양: 배열 · { items } · { jobs }
    for (const [name, out] of [['배열', rows], ['items', { items: rows, total: rows.length }], ['jobs', { jobs: rows }]]) {
      server.setScenario({ 'generate list': { out } });
      clock.advance(6000);
      assert.deepEqual(ok(await list(server), name).json, { items: expected, usedToday: 7, dailyLimit: PARITY_LIMITS.videos }, name);
    }
    for (const [name, out] of [['빈 배열', []], ['줄이 없는 객체', { total: 0 }]]) {
      server.setScenario({ 'generate list': { out } });
      clock.advance(6000);
      assert.deepEqual(ok(await list(server), name).json, { items: [], usedToday: 7, dailyLimit: PARITY_LIMITS.videos }, name);
    }
    assert.ok(lists(server).every((call) => JSON.stringify(argvOf(call)) === JSON.stringify(LIST_ARGV)), '목록 인자는 언제나 같다');
  });

  it('GET /list?size: 40개가 꽉 차면 more 를 알리고, 더 물으면 100개까지 받는다 — 그 밖의 값은 40개로 본다', { timeout: 60000 }, async (t) => {
    const row = (i) => ({ id: randomUUID(), created_at: `2026-12-01T00:00:${String(i % 60).padStart(2, '0')}.000000Z`, status: 'completed', job_type: 'seedance_2_5', params: { prompt: `영상 ${i}` } });
    const forty = Array.from({ length: 40 }, (_, i) => row(i));
    const hundred = Array.from({ length: 100 }, (_, i) => row(i));
    const clock = createClock(Date.parse('2026-12-01T03:00:00Z'));
    const server = await startServer({ ...ROOMY, clock, scenario: { 'generate list': { out: forty } } });
    t.after(() => server.close());
    await warm(server);
    const BIG = ['generate', 'list', '--video', '--size', '100'];
    const first = ok(await list(server), '꽉 찬 40개');
    assert.equal(first.json.items.length, 40);
    assert.equal(first.json.more, true, '물은 만큼 꽉 찼으면 더 있을 수 있다');
    // 메이커 밖에서 만든 영상(다른 모델)이 섞여 화면에 보이는 수가 줄어도, 받은 줄 수가 꽉 찼으면 more 다
    server.setScenario({ 'generate list': { out: [...forty.slice(0, 30), ...Array.from({ length: 10 }, (_, i) => ({ ...row(i), job_type: 'kling_o3_flf' }))] } });
    clock.advance(6000);
    const mixed = ok(await list(server), '다른 모델이 섞인 40줄');
    assert.deepEqual([mixed.json.items.length, mixed.json.more], [30, true]);
    // 더 묻기: 프로그램에 100개를 묻고, 최대이므로 more 는 없다
    server.setScenario({ 'generate list': { out: hundred } });
    server.resetCalls();
    const big = ok(await server.request('GET', '/list?size=100'), '100개');
    assert.equal(big.json.items.length, 100);
    assert.equal(Object.hasOwn(big.json, 'more'), false, '최대까지 받았으면 more 칸이 없다');
    assert.equal(big.json.full, true, '100개가 꽉 찼으면 full');
    assert.equal(Object.hasOwn(first.json, 'full'), false);
    assert.deepEqual(lists(server).map(argvOf), [BIG]);
    ok(await server.request('GET', '/list?size=100'));
    assert.equal(lists(server).length, 1, '큰 목록도 5초 동안 기억한다');
    // 40보다 큰 수는 모두 100, 그 밖(작은 수·글자·네 자리)은 40
    for (const [query, argv] of [['size=41', BIG], ['size=999', BIG], ['size=40', LIST_ARGV], ['size=5', LIST_ARGV], ['size=abc', LIST_ARGV], ['size=1000', LIST_ARGV], ['size=-100', LIST_ARGV], ['size=', LIST_ARGV]]) {
      clock.advance(6000);
      server.resetCalls();
      ok(await server.request('GET', `/list?${query}`), query);
      assert.deepEqual(lists(server).map(argvOf), [[...argv]], query);
    }
    // 덜 찬 목록에는 more 칸이 없다
    server.setScenario({ 'generate list': { out: forty.slice(0, 39) } });
    clock.advance(6000);
    assert.equal(Object.hasOwn(ok(await list(server), '39개').json, 'more'), false);
    clock.advance(6000);
    const loose = ok(await server.request('GET', '/list?size=100'), '100개를 물었는데 39개').json;
    assert.deepEqual([Object.hasOwn(loose, 'more'), Object.hasOwn(loose, 'full')], [false, false]);
  });
});
