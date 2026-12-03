// 같은 「만들기」 요청이 두 번 접수되지 않게 하는 표 (spec 7.5 · 9.2 의 T14) — 표의 모든 상태를 HTTP 로 지나가 본다.
//   접수 중 → 409 in_progress · 번호를 받았지만 답이 전해지지 못함 → 그 번호를 다시 준다 · 전해짐 → 본문 열쇠는 잊는다 ·
//   X-Request-Id → 계속 같은 답 · 결과 모름 → 2분 동안 409 check_first · 만들어지지 않은 것이 확실함 → 지운다
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';

import { createClock, startServer, waitFor } from './helpers/harness.mjs';
import { PARITY_LIMITS } from './helpers/parity-cases.mjs';
import { auditLines, createsOf, expectFail, expectInput, INPUT, settledCreates, uniquePrompt, used, videoBody } from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const SLOW_ONCE = (delayMs) => ({ 'generate create': [{ delayMs, times: 1 }] });   // 첫 만들기만 느리다
const raw = (label, change) => JSON.stringify(videoBody(uniquePrompt(label), change));   // 같은 요청 = 바이트까지 같은 본문
const send = (server, rawBody, more = {}) => server.request('POST', '/generate', { rawBody, ...more });
const requestId = () => `req-${randomBytes(8).toString('hex')}`;
const started = (server, n = 1) => waitFor(() => createsOf(server).length >= n, { timeoutMs: 10000, message: '만들기 프로그램이 뜨지 않았어요' });
const ok = (r, where = '') => { assert.equal(r.status, 200, `${where} ${r.status} ${r.text}`); return r; };

describe('같은 요청 다시 받기 (replay)', { concurrency: 5 }, () => {
  it('T14 접수하는 중에 같은 요청이 또 오면 409 in_progress — 한 번만 띄우고 한 자리만 쓴다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: SLOW_ONCE(2500) });
    t.after(() => server.close());
    server.resetCalls();
    const body = raw('접수 중');
    const first = send(server, body);
    await started(server);
    for (let i = 0; i < 3; i += 1) {
      const dup = await send(server, body);
      expectFail(dup, 'in_progress', { where: `겹친 요청 ${i + 1}` });
      assert.ok(dup.ms < 1500, `기다리게 하지 않고 바로 답한다 (${dup.ms}ms)`);
    }
    assert.deepEqual(used(server), [1, 5, 0]);

    // 본문이 같아도 「같은 요청」이 아닌 것들: 다른 사람(통행증) · 다른 경로 · 요청 번호가 붙은 것 → 저마다 접수된다
    const otherPass = server.mintPass();
    const others = await Promise.all([
      send(server, body, { token: otherPass, ip: server.nextIp() }),
      server.request('POST', '/storyboard', { rawBody: body }),
      send(server, body, { headers: { 'x-request-id': requestId() } }),
    ]);
    for (const r of others) ok(r, '같은 본문 · 다른 요청');
    const firstAnswer = ok(await first, '처음 요청');
    assert.equal(new Set([firstAnswer.json.id, ...others.map((r) => r.json.id)]).size, 4, '저마다 다른 작업이다');
    assert.equal((await settledCreates(server)).length, 4);
    assert.deepEqual(used(server), [3, 15, 1]);
  });

  it('T14 답이 전해진 요청의 본문 열쇠는 잊는다 — 같은 본문으로 다시 누르면 새 영상', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const body = raw('일부러 다시');
    const ids = [];
    for (let i = 0; i < 3; i += 1) ids.push(ok(await send(server, body)).json.id);
    assert.equal(new Set(ids).size, 3, `누를 때마다 새 작업: ${ids.join(', ')}`);
    assert.equal((await settledCreates(server)).length, 3);
    assert.deepEqual(used(server), [3, 15, 0]);
  });

  it('T14 답이 전해지지 못한 결과(받기 전에 끊긴 연결)는 같은 요청에 다시 준다 — 새로 만들지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: SLOW_ONCE(2000) });
    t.after(() => server.close());
    server.resetCalls();
    const body = raw('끊긴 연결');
    const ctrl = new AbortController();
    const gone = send(server, body, { signal: ctrl.signal }).then(() => null, (e) => e);
    await started(server);
    ctrl.abort();   // 사용자가 답을 받기 전에 떠났다 (프로그램은 계속 돈다)
    assert.equal((await gone).name, 'AbortError');
    await server.idle();
    const [line] = await waitFor(() => { const lines = auditLines(server); return lines.length ? lines : null; }, { timeoutMs: 5000, message: '만들기가 끝나지 않았어요' });
    assert.deepEqual(used(server), [1, 5, 0]);

    const again = ok(await send(server, body), '다시 보낸 같은 요청');
    assert.deepEqual(again.json, { id: line.job, status: 'queued' }, '그때 받은 번호를 그대로 준다');
    assert.equal((await settledCreates(server)).length, 1, '다시 띄우지 않는다');
    assert.deepEqual(used(server), [1, 5, 0], '자리도 더 쓰지 않는다');

    // 이번에는 전해졌다 → 본문 열쇠를 잊는다 → 또 누르면 새 영상
    const third = ok(await send(server, body), '세 번째');
    assert.notEqual(third.json.id, line.job);
    assert.equal((await settledCreates(server)).length, 2);
    assert.deepEqual(used(server), [2, 10, 0]);
  });

  it('T14 X-Request-Id 는 본문과 상관없이 같은 요청이다: 접수 중 409, 끝난 뒤에는 몇 번이든 같은 답 (15분 동안)', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: SLOW_ONCE(2000) });
    t.after(() => server.close());
    server.resetCalls();
    const id = requestId();
    const withId = { headers: { 'x-request-id': id } };
    const first = send(server, raw('번호 붙은 요청'), withId);
    await started(server);
    expectFail(await send(server, raw('본문이 달라도'), withId), 'in_progress');
    const answer = ok(await first).json;
    // 답이 전해진 뒤에도 요청 번호는 계속 같은 답을 준다
    for (let i = 0; i < 3; i += 1) assert.deepEqual(ok(await send(server, raw(`또 ${i}`), withId)).json, answer, `${i + 1}번째 다시 보내기`);
    assert.equal((await settledCreates(server)).length, 1, '한 번만 만든다');
    assert.deepEqual(used(server), [1, 5, 0]);

    // 같은 번호라도 다른 사람(통행증)의 것은 다른 요청이다
    const otherPass = server.mintPass();
    const other = ok(await send(server, raw('남의 번호'), { ...withId, token: otherPass, ip: server.nextIp() })).json;
    assert.notEqual(other.id, answer.id);
    // 번호가 다르면 본문이 같아도 다른 요청이다
    const same = raw('같은 본문 · 다른 번호');
    const a = ok(await send(server, same, { headers: { 'x-request-id': requestId() } })).json;
    const b = ok(await send(server, same, { headers: { 'x-request-id': requestId() } })).json;
    assert.notEqual(a.id, b.id);
    assert.equal((await settledCreates(server)).length, 4);

    // 14분 뒤에도 같은 답, 15분이 지나면 잊는다
    server.clock.advance(14 * 60_000);
    assert.deepEqual(ok(await send(server, raw('14분 뒤'), withId)).json, answer);
    server.clock.advance(61_000);
    const fresh = ok(await send(server, raw('15분 뒤'), withId)).json;
    assert.notEqual(fresh.id, answer.id, '15분이 지나면 새 요청으로 받는다');
    assert.equal((await settledCreates(server)).length, 5);
  });

  it('7.5 같은 X-Request-Id 라도 영상(/generate)과 콘티(/storyboard)는 다른 요청이다 — 영상의 답을 콘티에 주지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const withId = { headers: { 'x-request-id': requestId() } };
    const video = ok(await send(server, raw('번호를 같이 쓰는 영상'), withId), '영상').json;
    const board = ok(await server.request('POST', '/storyboard', { rawBody: JSON.stringify({ prompt: uniquePrompt('번호를 같이 쓰는 콘티'), aspect_ratio: '16:9' }), ...withId }), '콘티').json;
    assert.notEqual(board.id, video.id, '콘티는 새로 만든다');
    assert.equal(server.files.readState().jobs[board.id].k, 'board');
    assert.equal((await settledCreates(server)).length, 2);
    assert.deepEqual(used(server), [1, 5, 1]);
    // 경로마다 따로 기억한다: 같은 번호로 다시 보내면 각자의 답
    assert.deepEqual(ok(await send(server, raw('영상 다시'), withId)).json, video);
    assert.deepEqual(ok(await server.request('POST', '/storyboard', { rawBody: JSON.stringify({ prompt: uniquePrompt('콘티 다시'), aspect_ratio: '16:9' }), ...withId })).json, board);
    assert.equal((await settledCreates(server)).length, 2);
  });

  it('7.2-3 모양이 틀린 X-Request-Id(8자 미만 · 64자 초과 · 다른 글자)는 없는 것으로 친다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const bad = ['short', 'x'.repeat(65), 'has space 123456', 'semi;colon-123456', '한글요청번호-12345678'];
    for (const value of bad) {
      // 번호를 열쇠로 썼다면 둘째 요청은 첫째의 답을 받는다 — 받으면 안 된다
      const headers = { 'x-request-id': Buffer.from(value, 'utf8').toString('latin1') };
      const one = ok(await send(server, raw(`틀린 번호 1 ${value.length}`), { headers }), value).json;
      const two = ok(await send(server, raw(`틀린 번호 2 ${value.length}`), { headers }), value).json;
      assert.notEqual(one.id, two.id, `틀린 번호를 열쇠로 쓰면 안 된다: ${value.slice(0, 20)}`);
    }
    assert.equal((await settledCreates(server)).length, bad.length * 2);
    // 맞는 모양의 끝(8자 · 64자)은 받는다
    for (const value of ['a2345678', 'Z'.repeat(64), 'under_score-and-dash']) {
      const headers = { 'x-request-id': value };
      const one = ok(await send(server, raw(`맞는 번호 1 ${value.length}`), { headers })).json;
      assert.deepEqual(ok(await send(server, raw(`맞는 번호 2 ${value.length}`), { headers })).json, one, value);
    }
    assert.equal((await settledCreates(server)).length, bad.length * 2 + 3);
  });

  it('T14 · T15 기한에 504 로 답한 요청: 프로그램이 끝나기 전에는 409 check_first, 번호를 받은 뒤에는 그 번호를 준다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { responseDeadlineMs: 1000 }, scenario: SLOW_ONCE(4000) });
    t.after(() => server.close());
    server.resetCalls();
    const body = raw('기한을 넘긴 요청');
    expectFail(await send(server, body), 'unknown_state');
    const dup = await send(server, body);
    expectFail(dup, 'check_first', { where: '프로그램이 아직 도는 중' });
    // 가짜 프로그램은 떠서야 기록을 쓴다 — 바쁜 컴퓨터에서는 1초 기한보다 늦을 수 있어, 첫 기록을 기다린 뒤 센다
    await started(server);
    assert.equal(createsOf(server).length, 1, '다시 띄우지 않는다');

    await server.idle(15000);
    const [line] = await waitFor(() => { const lines = auditLines(server); return lines.length ? lines : null; }, { timeoutMs: 5000, message: '뒤에서 끝난 만들기의 기록이 없어요' });
    const again = ok(await send(server, body), '프로그램이 끝난 뒤');
    assert.deepEqual(again.json, { id: line.job, status: 'queued' });
    assert.equal((await settledCreates(server)).length, 1);
    assert.deepEqual(used(server), [1, 5, 0]);
    // 전해졌다 → 같은 본문으로 또 누르면 새로 띄운다 (이 서버는 답할 기한이 1초라 답은 200 일 수도 504 일 수도 있다)
    const third = await send(server, body);
    assert.ok([200, 504].includes(third.status), third.text);
    assert.equal((await settledCreates(server)).length, 2);
  });

  it('T14 결과를 모르는 요청(504)은 120초 동안 409 check_first, 그 뒤에는 다시 만들 수 있다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    // createKillMs 는 이 서버의 모든 만들기에 걸린다 — 끝에 「121초 뒤」의 평범한 만들기 셋도 그 안에 끝나야 한다.
    // 1.5초로 두면 바쁜 컴퓨터에서 가짜 프로그램이 뜨는 데만 그만큼 걸려 평범한 만들기까지 죽였다 → 넉넉히 6초 (멈춘 프로그램은 그래도 죽인다)
    const server = await startServer({ ...ROOMY, clock, timing: { createKillMs: 6000, killGraceMs: 1500 }, scenario: { 'generate create': { code: 0, out: 'accepted\n' } } });
    t.after(() => server.close());
    // 번호 없이 0으로 끝남 → 접수됐는지 모른다
    const body = raw('번호 없는 성공');
    const idBody = raw('번호 없는 성공 (요청 번호)');
    const withId = { headers: { 'x-request-id': requestId() } };
    expectFail(await send(server, body), 'unknown_state');
    expectFail(await send(server, idBody, withId), 'unknown_state');
    // 끝나지 않아 죽인 프로그램 → 역시 모른다
    server.setScenario({ 'generate create': { hang: true } });
    const hungBody = raw('시간 초과');
    expectFail(await send(server, hungBody), 'unknown_state');
    await server.idle();
    assert.deepEqual(used(server), [3, 15, 0]);

    server.setScenario({});
    server.resetCalls();
    const all = [[body, {}], [idBody, withId], [hungBody, {}]];
    for (const [b, more] of all) expectFail(await send(server, b, more), 'check_first', { where: '바로 다시' });
    clock.advance(119_000);
    for (const [b, more] of all) expectFail(await send(server, b, more), 'check_first', { where: '119초 뒤' });
    // 요청 번호가 같으면 본문이 달라도 막힌다
    expectFail(await send(server, raw('다른 본문'), withId), 'check_first', { where: '같은 요청 번호 · 다른 본문' });
    assert.equal((await settledCreates(server)).length, 0, '막힌 동안에는 띄우지 않는다');
    assert.deepEqual(used(server), [3, 15, 0]);

    clock.advance(2_000);   // 121초
    for (const [b, more] of all) ok(await send(server, b, more), '121초 뒤');
    assert.equal((await settledCreates(server)).length, 3);
    assert.deepEqual(used(server), [6, 30, 0]);
  });

  it('7.5 만들어지지 않은 것이 확실한 실패는 표에서 지운다 — 같은 요청을 바로 다시 보낼 수 있다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    // 검사에서 떨어진 요청: 몇 번을 보내도 같은 400 (409 가 되면 안 된다)
    const invalid = JSON.stringify(videoBody('', {}));
    for (let i = 0; i < 2; i += 1) expectInput(await send(server, invalid), 400, INPUT.promptEmpty, `빈 프롬프트 ${i + 1}`);
    const withId = { headers: { 'x-request-id': requestId() } };
    for (let i = 0; i < 2; i += 1) expectInput(await send(server, invalid, withId), 400, INPUT.promptEmpty, `빈 프롬프트 + 요청 번호 ${i + 1}`);

    const failures = [
      ['크레딧 부족', { code: 1, err: 'Error: Insufficient credits' }, 'hf_credits'],
      ['연결 실패', { code: 1, err: 'Error: dial tcp 198.51.100.7:443: connect: connection refused' }, 'hf_unreachable'],
      ['그 밖의 거절', { code: 1, err: 'Error: rejected by moderation' }, 'hf_error'],
    ];
    for (const [name, rule, code] of failures) {
      for (const more of [{}, { headers: { 'x-request-id': requestId() } }]) {
        const body = raw(name);
        server.setScenario({ 'generate create': rule });
        expectFail(await send(server, body, more), code, { where: name });
        expectFail(await send(server, body, more), code, { where: `${name} — 다시 보내도 프로그램에 다시 묻는다` });
        server.setScenario({});
        ok(await send(server, body, more), `${name} 뒤 다시`);
      }
    }
    assert.equal((await settledCreates(server)).length, failures.length * 2 * 3);
  });

  it('7.5 줄이 밀려 접수하지 못한 요청(503 busy)도 지운다 — 다시 보내면 접수된다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, createConcurrency: 1, timing: { createWaitMs: 500 }, scenario: SLOW_ONCE(2500) });
    t.after(() => server.close());
    server.resetCalls();
    const first = send(server, raw('앞선 요청'));
    await started(server);
    const body = raw('밀린 요청');
    expectFail(await send(server, body), 'busy');
    ok(await first);
    ok(await send(server, body), '밀렸던 요청을 다시');
    assert.equal((await settledCreates(server)).length, 2);
    assert.deepEqual(used(server), [2, 10, 0]);
  });

  it('7.5 표는 메모리에만 있다 — 서버를 다시 켜면 요청 번호도 새 요청이다 (센 수는 그대로)', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const withId = { headers: { 'x-request-id': requestId() } };
    const before = ok(await send(server, raw('다시 켜기 전'), withId)).json;
    await server.restart();
    const after = ok(await send(server, raw('다시 켠 뒤'), withId)).json;
    assert.notEqual(after.id, before.id);
    assert.deepEqual(used(server), [2, 10, 0]);
  });

  it('7.5 has: 표가 답할 열쇠만 참이다 — 접수 중 · 15분 안의 답 · 2분 안의 「결과 모름」 (보기만 하고 바꾸지 않는다)', { timeout: 30000 }, async () => {
    const { createReplay } = await import('../src/replay.mjs');
    let now = 1_700_000_000_000;
    const replay = createReplay({ now: () => now, ttlMs: 900_000, unknownBlockMs: 120_000, max: 500 });
    const keyOf = (id) => replay.keyFor({ who: 'aaaaaaaa', route: '/generate', requestId: id });
    const [running, done, unknown] = [keyOf('request-running'), keyOf('request-done-01'), keyOf('request-unknown')];
    assert.equal(replay.has(running), false, '처음 보는 번호');
    replay.begin(running);
    replay.begin(done).entry.done({ id: 'job-1', status: 'queued' });
    replay.begin(unknown).entry.unknown();
    assert.deepEqual([replay.has(running), replay.has(done), replay.has(unknown)], [true, true, true]);
    assert.equal(replay.size(), 3);
    now += 120_000;
    assert.deepEqual([replay.has(running), replay.has(done), replay.has(unknown)], [true, true, false], '2분이 지난 「결과 모름」은 다시 해도 된다');
    now += 780_000;
    assert.deepEqual([replay.has(running), replay.has(done)], [true, false], '15분이 지난 답은 잊는다');
    assert.equal(replay.size(), 3, 'has 는 줄을 지우지 않는다');
  });

  it('7.5 표는 500줄까지만 둔다 (replay.mjs 를 직접 — spec 에는 줄 수만 있고 함수 모양은 없다)', { timeout: 30000 }, async () => {
    const { createReplay } = await import('../src/replay.mjs');
    let now = 1_700_000_000_000;
    const replay = createReplay({ now: () => now, ttlMs: 900_000, unknownBlockMs: 120_000, max: 500 });
    const keyOf = (i) => replay.keyFor({ who: 'aaaaaaaa', route: '/generate', requestId: `request-${String(i).padStart(4, '0')}`, rawBody: null });
    for (let i = 0; i < 700; i += 1) {
      const seen = replay.begin(keyOf(i));
      assert.equal(seen.go, true, `새 요청 ${i}`);
      seen.entry.done({ id: `job-${i}`, status: 'queued' });
      seen.entry.delivered();
      now += 10;
      assert.ok(replay.size() <= 500, `${i + 1}번째 뒤 ${replay.size()}줄`);
    }
    const last = replay.begin(keyOf(699));
    assert.deepEqual([last.go, last.result], [false, { id: 'job-699', status: 'queued' }], '가장 새 줄은 남아 있다');
    assert.equal(replay.begin(keyOf(0)).go, true, '가장 오래된 줄은 버렸다');
    // 열쇠: 요청 번호가 없으면 누구 · 경로 · 본문으로 — 셋 중 하나만 달라도 다른 열쇠
    const digest = (who, route, body) => replay.keyFor({ who, route, requestId: '', rawBody: Buffer.from(body) }).key;
    const base = digest('aaaaaaaa', '/generate', '{"prompt":"x"}');
    assert.equal(digest('aaaaaaaa', '/generate', '{"prompt":"x"}'), base);
    for (const other of [digest('bbbbbbbb', '/generate', '{"prompt":"x"}'), digest('aaaaaaaa', '/storyboard', '{"prompt":"x"}'), digest('aaaaaaaa', '/generate', '{"prompt":"x"} ')]) {
      assert.notEqual(other, base);
    }
    // 요청 번호 열쇠도 누구 · 경로마다 다르다
    const named = (who, route) => replay.keyFor({ who, route, requestId: 'request-same-0001', rawBody: null }).key;
    assert.equal(named('aaaaaaaa', '/generate'), named('aaaaaaaa', '/generate'));
    assert.notEqual(named('aaaaaaaa', '/storyboard'), named('aaaaaaaa', '/generate'));
    assert.notEqual(named('bbbbbbbb', '/generate'), named('aaaaaaaa', '/generate'));
  });
});
