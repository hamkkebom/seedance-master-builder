// 하루 한도(팀 전체) · 자리 잡기와 돌려주기 · 크레딧 한도 · state.json
// (spec 6.2 · 7.2 의 2 · 8 · 9 · 10, 9.2 의 T4 · T6). 기대 값은 spec 에서 옮겨 적었다 — 서버 코드에서 가져오지 않는다.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { describe, it } from 'node:test';

import { createClock, kstDay, sleep, startServer, waitFor } from './helpers/harness.mjs';
import { FAKE, PARITY_LIMITS, makePhotos } from './helpers/parity-cases.mjs';
import {
  G, auditLines, boardBody, boardCostArgv, callsOf, clientTag, counts, createsOf, expectFail, placeholders, settledCreates, uniquePrompt, used,
  videoBody, videoCostArgv,
} from './helpers/money-util.mjs';

const video = (server, change = {}, more = {}) => server.request('POST', '/generate', { body: videoBody(uniquePrompt('영상'), change), ...more });
const board = (server, change = {}, more = {}) => server.request('POST', '/storyboard', { body: boardBody(uniquePrompt('콘티'), change), ...more });
const ok = (r, where = '') => { assert.equal(r.status, 200, `${where} ${r.status} ${r.text}`); return r; };
const account = async (server) => ok(await server.request('GET', '/account'), '/account').json;
const CREDITS_REFUSED = { code: 1, err: 'Error: Insufficient credits to run this generation' };

describe('하루 한도와 state.json', { concurrency: 5 }, () => {
  /* ---------- T4: 한도 ---------- */
  it('T4 영상 수 한도에 닿으면 429 이고 띄우지 않는다 — 서버를 다시 켜도 센 수가 그대로다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { videos: 2 } });
    t.after(() => server.close());
    ok(await video(server));
    ok(await video(server));
    server.resetCalls();
    expectFail(await video(server), 'limit_video', { vars: { limit: 2 } });
    assert.equal((await settledCreates(server)).length, 0, '한도에 닿은 뒤에는 만들기를 띄우지 않는다');
    const a = await account(server);
    assert.deepEqual([a.usedToday, a.dailyLimit, a.secondsToday, a.dailySeconds, a.scope], [2, 2, 10, 600, 'team']);
    assert.deepEqual(a.limits, { video: { used: 2, limit: 2, seconds: 10, secondsLimit: 600 }, board: { used: 0, limit: 40 } });
    const list = ok(await server.request('GET', '/list')).json;
    assert.deepEqual([list.usedToday, list.dailyLimit], [2, 2]);

    // 새 앱 · 같은 자료 폴더
    await server.restart();
    server.resetCalls();
    expectFail(await video(server), 'limit_video', { vars: { limit: 2 } });
    assert.equal((await settledCreates(server)).length, 0);
    assert.equal((await account(server)).usedToday, 2, '다시 켜도 오늘 만든 수는 그대로');
    assert.deepEqual(used(server), [2, 10, 0]);

    // 한도를 늘려 다시 켜면 이어서 센다
    await server.restart({ limits: { videos: 3 } });
    ok(await video(server));
    expectFail(await video(server), 'limit_video', { vars: { limit: 3 } });
    assert.deepEqual(used(server), [3, 15, 0]);
  });

  it('T4 영상 길이 한도: 넘는 요청만 429 (몇 초 썼는지 문장에 나온다), 꼭 맞는 요청은 된다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { seconds: 12 } });
    t.after(() => server.close());
    ok(await video(server, { duration: 8 }));
    server.resetCalls();
    expectFail(await video(server, { duration: 5 }), 'limit_seconds', { vars: { limit: 12, used: 8 } });
    assert.equal((await settledCreates(server)).length, 0);
    assert.deepEqual(used(server), [1, 8, 0], '거절한 요청은 세지 않는다');
    ok(await video(server, { duration: 4 }), '8 + 4 = 12초는 한도 안이다');
    expectFail(await video(server, { duration: 4 }), 'limit_seconds', { vars: { limit: 12, used: 12 } });
    assert.deepEqual(used(server), [2, 12, 0]);
    await server.restart();
    expectFail(await video(server, { duration: 4 }), 'limit_seconds', { vars: { limit: 12, used: 12 } });
  });

  it('T4 콘티 수 한도에 닿으면 429 이고 띄우지 않는다 — 영상 한도와는 따로 센다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { boards: 1 } });
    t.after(() => server.close());
    ok(await board(server));
    server.resetCalls();
    expectFail(await board(server), 'limit_board', { vars: { limit: 1 } });
    assert.equal((await settledCreates(server)).length, 0);
    ok(await video(server), '콘티 한도가 찼어도 영상은 된다');
    assert.deepEqual(used(server), [1, 5, 1]);
    const a = await account(server);
    assert.deepEqual(a.limits.board, { used: 1, limit: 1 });
    await server.restart();
    expectFail(await board(server), 'limit_board', { vars: { limit: 1 } });
    assert.deepEqual(used(server), [1, 5, 1]);
  });

  it('7.2-2 · 7.5 한도가 막 찼어도 이미 접수한 요청 번호(X-Request-Id)는 기억한 답을 준다 — 새 번호는 본문을 읽지 않고 429', { timeout: 60000 }, async (t) => {
    // 마지막 자리를 쓴 요청의 답이 전해지지 못해 메이커가 같은 번호로 다시 보낸다 → 「한도를 다 썼어요」가 아니라 그 작업 번호
    const server = await startServer({ limits: { videos: 1, boards: 1 } });
    t.after(() => server.close());
    const cases = [
      ['영상', video, '/generate', 'limit_video', 'video-request-0001', 'video-request-0002'],
      ['콘티', board, '/storyboard', 'limit_board', 'board-request-0001', 'board-request-0002'],
    ];
    for (const [name, send, route, limitCode, known, fresh] of cases) {
      const first = ok(await send(server, {}, { headers: { 'x-request-id': known } }), `${name}: 마지막 자리`).json;
      server.resetCalls();
      assert.deepEqual(ok(await send(server, {}, { headers: { 'x-request-id': known } }), `${name}: 같은 번호로 다시`).json, first);
      // 새 번호: 100MB 를 보내겠다고만 하고 보내지 않는다 — 본문을 기다렸다면 답이 오지 않는다
      const unread = await server.request('POST', route, { headers: { 'x-request-id': fresh, 'content-length': '100000000' }, end: false, timeoutMs: 8000 });
      expectFail(unread, limitCode, { vars: { limit: 1 }, where: `${name}: 새 번호` });
      assert.equal((await settledCreates(server)).length, 0, `${name}: 다시 띄우지 않는다`);
    }
    assert.deepEqual(used(server), [1, 5, 1]);
  });

  it('T4 날짜는 한국 시간 자정에 넘어간다 (14:59 UTC → 15:00 UTC) — UTC 자정에는 넘어가지 않는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ startAt: Date.UTC(2026, 11, 3, 14, 59, 59, 999), frozen: true });   // 한국 시간 12월 3일 23:59:59.999
    const server = await startServer({ clock, limits: { videos: 1, boards: 1 } });
    t.after(() => server.close());
    assert.equal(kstDay(clock.now()), '2026-12-03');
    const first = [ok(await video(server)).json.id, ok(await board(server)).json.id];
    expectFail(await video(server), 'limit_video', { vars: { limit: 1 } });
    expectFail(await board(server), 'limit_board', { vars: { limit: 1 } });
    assert.equal(server.files.readState().day, '2026-12-03');

    clock.advance(1);   // 한국 시간 12월 4일 0시 정각
    const a = await account(server);
    assert.deepEqual([a.usedToday, a.secondsToday, a.limits.board.used], [0, 0, 0], '자정이 지나면 0부터');
    const second = [ok(await video(server)).json.id, ok(await board(server)).json.id];
    const state = server.files.readState();
    assert.equal(state.day, '2026-12-04');
    assert.deepEqual([state.video.count, state.video.seconds, state.board.count], [1, 5, 1]);
    for (const id of [...first, ...second]) assert.ok(state.jobs[id], '작업 번호는 날짜가 바뀌어도 남는다');
    expectFail(await video(server), 'limit_video', { vars: { limit: 1 } });

    // UTC 자정(한국 시간 오전 9시)에는 아무 일도 없다
    clock.set(Date.UTC(2026, 11, 3, 23, 59, 59, 999));
    server.pass = server.mintPass();   // 통행증은 1시간짜리다
    expectFail(await video(server), 'limit_video', { vars: { limit: 1 } });
    clock.advance(1);
    expectFail(await video(server), 'limit_video', { vars: { limit: 1 } });
    assert.equal((await account(server)).usedToday, 1);
    // 다음 한국 자정 직전까지 그대로, 지나면 다시 0
    clock.set(Date.UTC(2026, 11, 4, 14, 59, 59, 999));
    server.pass = server.mintPass();
    assert.equal((await account(server)).usedToday, 1);
    clock.advance(1);
    assert.equal((await account(server)).usedToday, 0);
    ok(await video(server));
    assert.equal(server.files.readState().day, '2026-12-05');
  });

  it('6.2 자정을 넘겨 실패한 요청의 자리를 돌려줄 때 오늘 센 수를 줄이지 않는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ startAt: Date.UTC(2026, 11, 3, 14, 59, 59, 0), frozen: true });
    const server = await startServer({ clock, limits: PARITY_LIMITS, scenario: { 'generate create magi_2': { delayMs: 2000, ...CREDITS_REFUSED } } });
    t.after(() => server.close());
    server.resetCalls();
    const slow = video(server, { model: 'magi_2' });   // 어제(12월 3일) 자리를 잡고, 자정이 지난 뒤 「크레딧 부족」으로 끝난다
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '만들기가 뜨지 않았어요' });
    assert.deepEqual([server.files.readState().day, ...used(server)], ['2026-12-03', 1, 5, 0]);
    clock.advance(1000);
    ok(await video(server));   // 오늘(12월 4일)의 첫 영상
    assert.deepEqual([server.files.readState().day, ...used(server)], ['2026-12-04', 1, 5, 0]);
    expectFail(await slow, 'hf_credits');
    assert.deepEqual([server.files.readState().day, ...used(server)], ['2026-12-04', 1, 5, 0], '어제 자리를 돌려준다고 오늘 수가 줄면 안 된다');
  });

  it('T4 크레딧 부족 · 로그인 풀림은 자리를 돌려주고, 시간 초과는 돌려주지 않는다 (한도 1개로 확인)', { timeout: 60000 }, async (t) => {
    // 크레딧 부족 → 돌려받은 자리로 다시 만들 수 있다
    const credits = await startServer({ limits: { videos: 1 }, scenario: { 'generate create': CREDITS_REFUSED } });
    t.after(() => credits.close());
    expectFail(await video(credits), 'hf_credits');
    assert.deepEqual(used(credits), [0, 0, 0]);
    credits.setScenario({});
    ok(await video(credits), '돌려받은 자리');
    expectFail(await video(credits), 'limit_video', { vars: { limit: 1 } });

    // 로그인 풀림 → 자리를 돌려준다
    const auth = await startServer({ limits: { videos: 1 }, scenario: { 'generate create': { code: 1, err: 'Error: session expired, not authenticated' } } });
    t.after(() => auth.close());
    expectFail(await video(auth), 'hf_login');
    assert.deepEqual(used(auth), [0, 0, 0]);

    // 시간 초과 → 접수됐을 수 있다. 자리는 그대로 → 다음 요청은 429 이고 띄우지 않는다
    const hung = await startServer({ limits: { videos: 1 }, timing: { createKillMs: 1500, killGraceMs: 1500 }, scenario: { 'generate create': { hang: true } } });
    t.after(() => hung.close());
    expectFail(await video(hung), 'unknown_state');
    assert.deepEqual(used(hung), [1, 5, 0]);
    hung.setScenario({});
    await hung.idle();
    hung.resetCalls();
    expectFail(await video(hung), 'limit_video', { vars: { limit: 1 } });
    assert.equal((await settledCreates(hung)).length, 0);
  });

  /* ---------- T6: 마지막 한 자리 ---------- */
  it('T6 한 자리 남았을 때 다섯이 한꺼번에 눌러도 만들기는 정확히 한 번 뜬다 (영상 수 · 콘티 수)', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { videos: 3, boards: 1 }, state: { video: { count: 2, seconds: 10 } } });
    t.after(() => server.close());
    await account(server);   // 통행증 확인을 먼저 끝내 둔다
    server.resetCalls();
    const videos = await Promise.all(Array.from({ length: 5 }, () => video(server)));
    assert.deepEqual(videos.map((r) => r.status).sort(), [200, 429, 429, 429, 429], videos.map((r) => r.text).join(' / '));
    for (const r of videos.filter((x) => x.status === 429)) expectFail(r, 'limit_video', { vars: { limit: 3 } });
    assert.equal((await settledCreates(server)).length, 1, '영상 만들기는 한 번만');
    assert.deepEqual(used(server), [3, 15, 0]);

    server.resetCalls();
    const boards = await Promise.all(Array.from({ length: 5 }, () => board(server)));
    assert.deepEqual(boards.map((r) => r.status).sort(), [200, 429, 429, 429, 429], boards.map((r) => r.text).join(' / '));
    for (const r of boards.filter((x) => x.status === 429)) expectFail(r, 'limit_board', { vars: { limit: 1 } });
    assert.equal((await settledCreates(server)).length, 1, '콘티 만들기는 한 번만');
    assert.deepEqual(used(server), [3, 15, 1]);
    assert.equal(counts(server).jobs.length, 2, '만들어진 둘만 적는다');
  });

  it('T6 길이 한도에 한 번 들어갈 만큼 남았을 때 다섯이 한꺼번에 눌러도 한 번만 뜬다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { videos: 100, seconds: 14 }, state: { video: { count: 1, seconds: 5 } } });
    t.after(() => server.close());
    await account(server);
    server.resetCalls();
    const answers = await Promise.all(Array.from({ length: 5 }, () => video(server)));
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 429, 429, 429, 429], answers.map((r) => r.text).join(' / '));
    for (const r of answers.filter((x) => x.status === 429)) expectFail(r, 'limit_seconds', { vars: { limit: 14, used: 10 } });
    assert.equal((await settledCreates(server)).length, 1);
    assert.deepEqual(used(server), [2, 10, 0]);
  });

  /* ---------- 7.2-9 · 10: 줄 서기와 자리 잡기 ---------- */
  it('7.2-10 자리는 줄에서 차례가 와 띄우기 바로 전에 잡는다 — 기다리는 동안에는 세지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: PARITY_LIMITS, createConcurrency: 1, scenario: { 'generate create': [{ delayMs: 2500, times: 1 }] } });
    t.after(() => server.close());
    server.resetCalls();
    const first = video(server);
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '첫 만들기가 뜨지 않았어요' });
    const second = video(server);
    await sleep(600);   // 둘째는 줄에서 기다리는 중이다
    assert.equal(createsOf(server).length, 1, '한 번에 하나만 띄운다');
    assert.deepEqual(used(server), [1, 5, 0], '기다리는 요청은 아직 세지 않는다');
    ok(await first);
    ok(await second);
    const creates = await settledCreates(server);
    assert.equal(creates.length, 2);
    assert.ok(creates[1].at - creates[0].at >= 2000, `둘째는 첫째가 끝난 뒤에 뜬다 (${creates[1].at - creates[0].at}ms 뒤)`);
    assert.deepEqual(used(server), [2, 10, 0]);
  });

  it('7.2-9 줄이 꽉 찼으면 바로 503 busy — 접수되지 않았고 자리도 쓰지 않는다 (기다리던 넷은 차례로 만들어진다)', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: PARITY_LIMITS, createConcurrency: 1, scenario: { 'generate create': [{ delayMs: 3000, times: 1 }] } });
    t.after(() => server.close());
    server.resetCalls();
    const first = video(server);
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '첫 만들기가 뜨지 않았어요' });
    const waiting = Array.from({ length: 4 }, () => video(server));   // 기다리는 자리는 넷
    await sleep(400);
    const extra = await video(server);
    expectFail(extra, 'busy');
    assert.ok(extra.ms < 1500, `줄이 꽉 찼으면 기다리지 않고 바로 답한다 (${extra.ms}ms)`);
    assert.deepEqual(used(server), [1, 5, 0], '거절한 요청 · 기다리는 요청은 세지 않는다');
    for (const r of await Promise.all([first, ...waiting])) ok(r);
    assert.equal((await settledCreates(server)).length, 5);
    assert.deepEqual(used(server), [5, 25, 0]);
  });

  it('7.2-9 줄에서 기다리다 시간이 다 되면 503 busy (Retry-After 30) — 자리를 쓰지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: PARITY_LIMITS, createConcurrency: 1, timing: { createWaitMs: 600 }, scenario: { 'generate create': [{ delayMs: 3000, times: 1 }] } });
    t.after(() => server.close());
    server.resetCalls();
    const first = video(server);
    await waitFor(() => createsOf(server).length === 1, { timeoutMs: 10000, message: '첫 만들기가 뜨지 않았어요' });
    const late = await video(server);
    expectFail(late, 'busy');
    assert.ok(late.ms >= 500 && late.ms < 2500, `기다릴 수 있는 시간(0.6초)만큼 기다린 뒤 답한다 (${late.ms}ms)`);
    ok(await first);
    await sleep(300);
    assert.equal((await settledCreates(server)).length, 1, '기다리다 끝난 요청은 끝내 뜨지 않는다');
    assert.deepEqual(used(server), [1, 5, 0]);
  });

  /* ---------- 7.2-8: 크레딧 한도 (기본은 꺼져 있다) ---------- */
  it('7.2-8 크레딧 한도는 기본으로 꺼져 있다 — 만들기 전에 값을 묻지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: PARITY_LIMITS });
    t.after(() => server.close());
    assert.deepEqual([server.config.limits.credits, server.config.limits.jobCredits], [null, null]);
    assert.deepEqual([server.config.limits.videos, server.config.limits.seconds, server.config.limits.boards], [500, 20000, 500]);
    server.resetCalls();
    ok(await video(server, { duration: 30, resolution: '1080p' }));
    ok(await board(server));
    await server.idle();
    assert.deepEqual(callsOf(server, 'generate cost'), [], '값을 묻는 호출이 없어야 한다');
    assert.equal(createsOf(server).length, 2);
  });

  it('7.2-8 한 번에 쓸 수 있는 크레딧(SEEDANCE_HF_MAX_JOB_CREDITS): 넘으면 400 job_too_costly — 값은 /cost 와 같은 인자로 묻고 함께 기억한다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { ...PARITY_LIMITS, jobCredits: 30 } });
    t.after(() => server.close());
    server.resetCalls();
    const photos = makePhotos(2);
    const settings = { duration: 6, aspect_ratio: '16:9', resolution: '1080p', draft: true, images: photos };
    expectFail(await video(server, settings), 'job_too_costly', { vars: { limit: 30 } });   // 가짜 CLI 의 영상 값은 35
    await server.idle();
    const wantCost = videoCostArgv({ duration: 6, aspect: '16:9', resolution: '1080p', extra: ['--draft=true', '--mode=omni_reference', ...placeholders(2)] });
    assert.deepEqual(server.cliCalls().map((c) => c.argv), [[...wantCost, ...G]], '값만 묻고 만들지는 않는다');
    assert.deepEqual(used(server), [0, 0, 0]);

    // 같은 설정의 /cost 는 기억해 둔 값을 쓴다 (프로그램을 다시 띄우지 않는다) — 거꾸로도 마찬가지
    server.resetCalls();
    const cost = ok(await server.request('GET', '/cost?duration=6&aspect_ratio=16:9&resolution=1080p&draft=true&images=2'));
    assert.deepEqual(cost.json, { credits: FAKE.cost.video });
    expectFail(await video(server, settings), 'job_too_costly', { vars: { limit: 30 } });
    await server.idle();
    assert.equal(server.cliCalls().length, 0, '10분 동안은 같은 인자의 값을 다시 묻지 않는다');

    // MAGI 는 MAGI 의 인자로 묻는다 (언제나 1080p · 초안 없음)
    expectFail(await video(server, { model: 'magi_2', resolution: '480p', draft: true }), 'job_too_costly', { vars: { limit: 30 } });
    await server.idle();
    assert.deepEqual(server.cliCalls().map((c) => c.argv), [[...videoCostArgv({ model: 'magi_2', resolution: '1080p' }), ...G]]);

    // 콘티(2크레딧)는 한도 안이다
    server.resetCalls();
    ok(await board(server, { aspect_ratio: '4:5', images: photos }));
    await server.idle();
    assert.deepEqual(server.cliCalls().map((c) => c.argv.slice(0, 3).join(' ')), ['generate cost gpt_image_2_6', 'generate create gpt_image_2_6'], '값을 먼저 묻고 만든다');
    assert.deepEqual(server.cliCalls()[0].argv, [...boardCostArgv({ aspect: '4:5', extra: placeholders(2) }), ...G]);

    // 값이 한도와 같으면 된다 (넘을 때만 거절)
    await server.restart({ limits: { jobCredits: 35 } });
    const made = ok(await video(server));
    assert.equal(auditLines(server).find((line) => line.job === made.json.id).credits, FAKE.cost.video, '감사 로그에 예상 크레딧을 남긴다');
  });

  it('7.2-8 하루 크레딧 한도(SEEDANCE_HF_DAILY_CREDITS): 받아들인 만들기의 예상 값을 더해 넘으면 429 limit_credits', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { ...PARITY_LIMITS, credits: 80 } });
    t.after(() => server.close());
    const made = [ok(await video(server)), ok(await video(server))];   // 35 + 35 = 70
    server.resetCalls();
    expectFail(await video(server), 'limit_credits', { vars: { limit: 80 } });   // 105 > 80
    assert.equal((await settledCreates(server)).length, 0, '넘으면 띄우지 않는다');
    made.push(ok(await board(server)));   // 70 + 2 = 72 — 영상과 콘티를 함께 센다
    let state = server.files.readState();
    assert.deepEqual([state.video, state.board], [{ count: 2, seconds: 10, credits: 70 }, { count: 1, credits: 2 }]);
    assert.deepEqual(made.map((r) => auditLines(server).find((line) => line.job === r.json.id).credits), [35, 35, 2]);

    // 만들어지지 않은 것이 확실하면 크레딧도 돌려준다
    server.setScenario({ 'generate create': CREDITS_REFUSED });
    expectFail(await board(server), 'hf_credits');
    state = server.files.readState();
    assert.deepEqual([state.video, state.board], [{ count: 2, seconds: 10, credits: 70 }, { count: 1, credits: 2 }]);
    // 접수됐는지 모르면 그대로 둔다
    server.setScenario({ 'generate create': { code: 0, out: 'accepted\n' } });
    expectFail(await board(server), 'unknown_state_board');
    assert.deepEqual(server.files.readState().board, { count: 2, credits: 4 });

    // 다음 날에는 0부터
    server.setScenario({});
    server.clock.advance(24 * 3_600_000);
    server.pass = server.mintPass();
    ok(await video(server));
    state = server.files.readState();
    assert.deepEqual([state.video, state.board], [{ count: 1, seconds: 5, credits: 35 }, { count: 0, credits: 0 }]);
  });

  it('7.2-8 크레딧 한도를 켰는데 값을 알 수 없으면 만들지 않는다 → 503 hf_unreachable (값을 모른 채 돈을 쓰지 않는다)', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { ...PARITY_LIMITS, credits: 100000 } });
    t.after(() => server.close());
    const broken = [
      ['연결 실패', { code: 1, err: 'Error: dial tcp 198.51.100.7:443: connect: connection refused' }],
      ['그 밖의 실패', { code: 1, err: 'Error: something went wrong' }],
      ['숫자가 아닌 값', { out: { credits: 'many' } }],
      ['값이 없다', { out: { price: 35 } }],
      ['JSON 이 아니다', { out: 'thirty-five credits\n' }],
    ];
    for (const [name, rule] of broken) {
      server.setScenario({ 'generate cost': rule });
      server.resetCalls();
      expectFail(await video(server), 'hf_unreachable', { where: `영상 · ${name}` });
      expectFail(await board(server), 'hf_unreachable', { where: `콘티 · ${name}` });
      assert.equal((await settledCreates(server)).length, 0, `${name}: 만들기를 띄우지 않는다`);
      assert.equal(callsOf(server, 'generate cost').length, 2, `${name}: 실패한 값은 기억하지 않고 다시 묻는다`);
    }
    assert.deepEqual(used(server), [0, 0, 0]);
    server.setScenario({});
    ok(await video(server), '값이 다시 나오면 만든다');
  });

  it('7.2-8 값을 묻다 생긴 문제 가운데 뜻이 분명한 것은 그대로 알린다 — 크레딧 부족 402 · 줄이 밀림 503 busy · 다른 계정 503 hf_account', { timeout: 60000 }, async (t) => {
    // 「Higgsfield와 연결이 안 돼요(1분 뒤)」로 뭉뚱그리면 충전 · 잠깐 기다리기 · 관리자 부르기 중 무엇을 할지 모른다
    const limits = { ...PARITY_LIMITS, credits: 100000 };
    // 크레딧 부족
    const poor = await startServer({ limits, scenario: { 'generate cost': { code: 1, err: 'Error: insufficient credits' } } });
    t.after(() => poor.close());
    expectFail(await video(poor), 'hf_credits', { where: '영상 · 크레딧 부족' });
    expectFail(await board(poor), 'hf_credits', { where: '콘티 · 크레딧 부족' });
    assert.equal((await settledCreates(poor)).length, 0);
    assert.deepEqual(used(poor), [0, 0, 0]);
    // 읽기 줄이 밀림: 하나뿐인 읽기 자리를 느린 목록이 차지한 사이 값을 묻는다
    const crowded = await startServer({ limits, readConcurrency: 1, timing: { readWaitMs: 300 }, scenario: { 'generate list': [{ delayMs: 2500, times: 1 }] } });
    t.after(() => crowded.close());
    const slowList = crowded.request('GET', '/list');
    await waitFor(() => callsOf(crowded, 'generate list').length >= 1, { message: '목록 프로그램이 뜨지 않았어요' });
    expectFail(await video(crowded), 'busy', { where: '줄이 밀림' });
    assert.equal((await slowList).status, 200);
    assert.equal((await settledCreates(crowded)).length, 0);
    assert.deepEqual(used(crowded), [0, 0, 0]);
    // 다른 계정: 앞선 계정 확인이 「다른 계정」을 알아챈 뒤라 값을 묻는 프로그램은 뜨지 않는다
    const stranger = await startServer({ limits, readConcurrency: 1, timing: { accountTtlMs: 0, workspaceTtlMs: 0 } });
    t.after(() => stranger.close());
    stranger.setScenario({ 'account status': { delayMs: 600, out: { credits: 1, email: 'someone-else@example.com', subscription_plan_type: 'free' } } });
    const checking = stranger.request('GET', '/account');
    await waitFor(() => callsOf(stranger, 'account status').length >= 1, { message: '계정을 묻는 프로그램이 뜨지 않았어요' });
    const made = await video(stranger);
    assert.equal(made.status, 503, made.text);
    assert.equal(made.json.code, 'hf_account', made.text);
    assert.equal((await checking).json.code, 'hf_account');
    await stranger.idle();
    assert.equal(callsOf(stranger, 'generate cost').length, 0);
    assert.equal((await settledCreates(stranger)).length, 0);
    assert.deepEqual(used(stranger), [0, 0, 0]);
  });

  /* ---------- 6.2: state.json ---------- */
  it('6.2 state.json 의 모양 · 쓰는 법: 처음에는 「first use」, 정해진 칸만, .bak 은 바로 전 내용, 임시 파일은 남지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: PARITY_LIMITS });
    t.after(() => server.close());
    assert.ok(server.lines().some((line) => /first use/i.test(line.msg)), '파일이 없던 서버는 로그에 first use 를 남긴다');
    const client = 'maker-client-state-01';
    const v = ok(await video(server, { duration: 9 }, { headers: { 'x-maker-client': client } })).json.id;
    const b = ok(await board(server)).json.id;
    const state = JSON.parse(readFileSync(server.paths.state, 'utf8'));
    assert.deepEqual(Object.keys(state).sort(), ['board', 'day', 'jobs', 'v', 'video']);
    assert.deepEqual({ v: state.v, day: state.day, video: state.video, board: state.board },
      { v: 1, day: kstDay(server.clock.now()), video: { count: 1, seconds: 9, credits: 0 }, board: { count: 1, credits: 0 } });
    assert.deepEqual(Object.keys(state.jobs).sort(), [v, b].sort());
    assert.deepEqual({ k: state.jobs[v].k, c: state.jobs[v].c }, { k: 'video', c: clientTag(client) });
    assert.deepEqual({ k: state.jobs[b].k, c: state.jobs[b].c }, { k: 'board', c: '' });
    for (const id of [v, b]) {
      assert.deepEqual(Object.keys(state.jobs[id]).sort(), ['at', 'c', 'k'], '번호마다 k · at · c 만');
      assert.ok(Number.isFinite(state.jobs[id].at) && Math.abs(state.jobs[id].at - server.clock.now()) < 60000);
    }
    // 마지막 쓰기(콘티 번호 적기)의 바로 전 내용 = 콘티 자리는 잡았지만 번호는 아직 없다
    const bak = JSON.parse(readFileSync(server.paths.stateBak, 'utf8'));
    assert.deepEqual({ v: bak.v, day: bak.day, video: bak.video, board: bak.board, jobs: Object.keys(bak.jobs) },
      { v: 1, day: state.day, video: state.video, board: { count: 1, credits: 0 }, jobs: [v] });
    assert.equal(existsSync(`${server.paths.state}.tmp`), false, '임시 파일은 이름을 바꿔 끼운 뒤 남지 않는다');
    if (process.platform !== 'win32') {
      assert.equal(statSync(server.paths.state).mode & 0o777, 0o600);
      assert.equal(statSync(server.paths.stateBak).mode & 0o777, 0o600);
    }
  });

  it('6.2 state.json 이 깨졌으면 .bak 으로 이어 간다 (센 수 · 작업 번호 모두)', { timeout: 60000 }, async (t) => {
    const boardId = 'e0000017-0000-4000-8000-000000000017';
    const server = await startServer({
      limits: { videos: 3 }, state: '{"v":1,"day":',
      stateBak: { video: { count: 2, seconds: 10 }, jobs: { [boardId]: { k: 'board', at: Date.now() - 1000, c: '' } } },
    });
    t.after(() => server.close());
    assert.equal((await account(server)).usedToday, 2);
    ok(await video(server));
    expectFail(await video(server), 'limit_video', { vars: { limit: 3 } });
    const state = server.files.readState();
    assert.deepEqual([state.video.count, state.video.seconds], [3, 15]);
    assert.ok(state.jobs[boardId], '.bak 에 있던 작업 번호도 이어진다');
  });

  it('6.2 state.json 도 .bak 도 읽지 못하면 닫힌 채로 선다: 503 state · 만들기도 프로그램 띄우기도 없다', { timeout: 60000 }, async () => {
    const broken = [
      ['둘 다 깨졌다', { state: 'garbage', stateBak: '{"v":2,"day":"2026-12-03"}' }],
      ['state.json 이 깨졌고 .bak 은 없다', { state: '[]' }],
      ['JSON 이지만 모양이 틀리다', { state: JSON.stringify({ v: 1, day: 'today', video: {}, board: {}, jobs: {} }), stateBak: '' }],
    ];
    for (const [name, files] of broken) {
      const server = await startServer({ limits: PARITY_LIMITS, ...files });
      try {
        expectFail(await video(server), 'state', { where: `${name} · 영상` });
        expectFail(await board(server), 'state', { where: `${name} · 콘티` });
        expectFail(await server.request('GET', '/list'), 'state', { where: `${name} · 목록` });
        await server.idle();
        assert.deepEqual(server.allCliCalls().map((c) => c.argv.slice(0, 2).join(' ')), [], `${name}: 프로그램을 한 번도 띄우지 않는다`);
        const health = (await server.request('GET', '/health')).json;
        assert.deepEqual([health.ready, health.problems.includes('state')], [false, true], name);
      } finally { await server.close(); }
    }
  });

  it('6.2 파일의 날짜가 지난 날이면 센 수는 0부터, 작업 번호는 그대로', { timeout: 60000 }, async (t) => {
    const boardId = 'e0000019-0000-4000-8000-000000000019';
    const entry = { k: 'board', at: Date.now() - 3 * 86_400_000, c: 'abcd1234' };
    const server = await startServer({
      limits: { videos: 1, boards: 1 },
      state: { day: '2020-01-01', video: { count: 1, seconds: 600, credits: 9 }, board: { count: 1, credits: 9 }, jobs: { [boardId]: entry } },
    });
    t.after(() => server.close());
    const a = await account(server);
    assert.deepEqual([a.usedToday, a.secondsToday, a.limits.board.used], [0, 0, 0]);
    ok(await video(server));
    ok(await board(server));
    const state = server.files.readState();
    assert.deepEqual({ day: state.day, video: state.video, board: state.board },
      { day: kstDay(server.clock.now()), video: { count: 1, seconds: 5, credits: 0 }, board: { count: 1, credits: 0 } });
    assert.deepEqual(state.jobs[boardId], entry);
  });

  it('6.2 센 수를 파일에 적지 못하면 만들지 않는다 → 500 save_failed, 띄우지 않고 수도 그대로', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: PARITY_LIMITS, state: { video: { count: 4, seconds: 20 } } });
    t.after(() => server.close());
    const blocker = `${server.paths.state}.tmp`;   // 임시 파일 자리에 폴더를 둔다 → 쓰기가 실패한다
    mkdirSync(blocker);
    server.resetCalls();
    expectFail(await video(server), 'save_failed');
    expectFail(await board(server), 'save_failed');
    assert.equal((await settledCreates(server)).length, 0, '적지 못했으면 띄우지 않는다');
    assert.deepEqual(used(server), [4, 20, 0]);
    assert.equal((await account(server)).usedToday, 4, '메모리의 수도 올라가지 않았다');
    rmSync(blocker, { recursive: true, force: true });
    ok(await video(server));
    assert.deepEqual(used(server), [5, 25, 0]);
  });

  it('6.2 작업 번호는 400일까지 · 20,000개까지만 둔다 (오래된 것부터 버린다)', { timeout: 60000 }, async (t) => {
    const day = 86_400_000;
    const now = Date.now();
    const old = { 'e0000021-0000-4000-8000-000000000001': { k: 'video', at: now - 401 * day, c: '' }, 'e0000021-0000-4000-8000-000000000002': { k: 'board', at: now - 500 * day, c: 'aaaa1111' } };
    const recent = { 'e0000021-0000-4000-8000-000000000003': { k: 'video', at: now - 399 * day, c: '' }, 'e0000021-0000-4000-8000-000000000004': { k: 'board', at: now - day, c: 'bbbb2222' } };
    const aged = await startServer({ limits: PARITY_LIMITS, state: { jobs: { ...old, ...recent } } });
    t.after(() => aged.close());
    const made = ok(await video(aged)).json.id;
    assert.deepEqual(Object.keys(aged.files.readState().jobs).sort(), [...Object.keys(recent), made].sort(), '400일이 넘은 번호만 버린다');

    const idOf = (i) => `f${String(i).padStart(7, '0')}-0000-4000-8000-000000000000`;
    const many = {};
    for (let i = 0; i < 20000; i += 1) many[idOf(i)] = { k: i % 2 ? 'board' : 'video', at: now - (20000 - i) * 1000, c: '' };   // 0번이 가장 오래됐다
    const full = await startServer({ limits: PARITY_LIMITS, state: { jobs: many } });
    t.after(() => full.close());
    const one = ok(await board(full)).json.id;
    let jobs = full.files.readState().jobs;
    assert.equal(Object.keys(jobs).length, 20000);
    assert.deepEqual([idOf(0) in jobs, idOf(1) in jobs, one in jobs], [false, true, true], '가장 오래된 것 하나를 버리고 새 번호를 적는다');
    const two = ok(await video(full)).json.id;
    jobs = full.files.readState().jobs;
    assert.equal(Object.keys(jobs).length, 20000);
    assert.deepEqual([idOf(1) in jobs, idOf(2) in jobs, one in jobs, two in jobs], [false, true, true, true]);
  });
});
