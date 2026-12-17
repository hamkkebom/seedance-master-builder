// 사람별 계정(통행증 mk2) — 관리자가 배정한 Higgsfield 계정만 쓰고, 누가 얼마를 썼는지 남는다.
// 지키는 것 (여기서 본다)
//   · 배정되지 않은 계정으로 온 만들기 · 읽기는 서버가 거절하고 프로그램을 띄우지 않는다. 배정이 없으면 아무것도 못 만든다
//   · 중지 · 배정 해제 · 한도는 이미 로그인한 사람의 다음 요청부터, 줄에서 기다리던 만들기에는 띄우기 직전에 듣는다
//   · 확인하지 못하면 만들지 않는다. 공용 비밀번호를 끄면 기억해 둔 공용 통행증도 버린다
//   · 사용 기록(usage.jsonl): 만들기마다 한 건, 사람별 하루 · 한 달 한도는 동시에 눌러도 넘지 않는다
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createUsage } from '../src/usage.mjs';
import { assertRefusal } from './helpers/gate-util.mjs';
import { commandOf, createClock, encodeSeed, makeCredentials, startServer, waitFor } from './helpers/harness.mjs';

const MAIN = 'maker-team@example.com', SECOND = 'second-team@example.com';
const tagOf = (email) => createHash('sha256').update(email).digest('hex').slice(0, 16);
const SLOT2_DIR = `${path.sep}hf-2${path.sep}`;
const SECOND_STATUS = { credits: 120, email: SECOND, subscription_plan_type: 'pro' };
const body = (prompt) => ({ prompt, duration: 5, aspect_ratio: '9:16', resolution: '720p' });
const ok = (r, where = '') => { assert.equal(r.status, 200, `${where} ${r.status} ${r.text}`); return r.json; };
const creates = (server) => server.cliCalls().filter((call) => commandOf(call) === 'generate create');
const usageLines = (server) => {
  const file = path.join(server.dataDir, 'usage.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
};

async function start(t, { scenario, ...rest } = {}) {
  const server = await startServer({
    scenario: { 'account status': [{ whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: SECOND_STATUS }], ...scenario },
    extraAccounts: [{ account: SECOND, seedSecret: encodeSeed(makeCredentials({ tag: 'second' })) }], ...rest,
  });
  t.after(() => server.close());
  assert.equal(server.app.phase(), 'ready', server.logText());
  // 한 사람이 되어 부른다
  const as = (id, changes) => {
    server.issuer.setUser(id, changes);
    const token = server.issuer.mintUser(id);
    const call = (method, where, { account, ...opts } = {}) => server.request(method, where, { token, ...opts, headers: { ...(account ? { 'x-maker-account': account } : {}), ...opts.headers } });
    return Object.assign(call, { token, make: (prompt, account) => call('POST', '/generate', { body: body(prompt), account }) });
  };
  return { server, as };
}

test('배정된 계정만: 만들기 · 읽기 · 목록 · 고르기 · 상태', { timeout: 120000 }, async (t) => {
  const { server, as } = await start(t);
  const none = as(1), one = as(2, { accounts: [tagOf(SECOND)] }), both = as(3, { accounts: [tagOf(MAIN), tagOf(SECOND)] });
  server.resetCalls();

  // 배정이 없는 사람
  for (const [method, where] of [['GET', '/account'], ['GET', '/list'], ['GET', '/cost'], ['GET', '/storyboard/list'], ['POST', '/generate'], ['POST', '/storyboard'], ['POST', '/voice/generate']]) {
    assertRefusal(await none(method, where, method === 'POST' ? { body: body('x') } : {}), 'account_none');
    assertRefusal(await none(method, where, { account: 'main', ...(method === 'POST' ? { body: body('x') } : {}) }), 'account_none');
  }
  assert.deepEqual(ok(await none('GET', '/accounts')).items, []);
  const idle = ok(await none('GET', '/health'));
  assert.deepEqual([idle.auth, idle.ready, idle.problems], ['ok', false, ['account_none']]);

  // 2번 계정만 배정된 사람이 1번 계정으로
  for (const account of ['main', 'slot-9', '__proto__', tagOf(MAIN)]) assertRefusal(await one.make('남의 계정으로', account), 'account_not_yours');
  assertRefusal(await one('GET', '/list', { account: 'main' }), 'account_not_yours');
  assertRefusal(await one('POST', '/accounts/select', { body: { id: 'main' } }), 'account_not_yours');
  assert.deepEqual(creates(server), [], '거절한 요청이 프로그램을 띄웠다');
  const seen = ok(await one('GET', '/accounts', { account: 'main' }));
  assert.deepEqual([seen.items.map((item) => item.id), seen.active, seen.personal], [['slot-2'], 'slot-2', true]);
  assert.ok(!JSON.stringify(seen).includes('ma***'), '배정되지 않은 계정이 보인다');

  // 고르지 않아도 하나뿐이면 그 계정, 팀이 고른 계정(main)과 상관없다
  const job = ok(await one.make('2번 계정으로'));
  let made = creates(server);
  assert.equal(made.length, 1);
  assert.ok(made[0].env.HIGGSFIELD_CREDENTIALS_PATH.includes(SLOT2_DIR));
  assert.equal(server.app.internals.accounts.activeId(), 'main');

  // 둘 다 배정된 사람은 골라야 하고, 고른 대로 간다
  assertRefusal(await both.make('안 고름'), 'account_choose');
  ok(await both.make('1번으로', 'main'));
  made = creates(server);
  assert.equal(made.length, 2);
  assert.ok(!made[1].env.HIGGSFIELD_CREDENTIALS_PATH.includes(SLOT2_DIR));
  assert.deepEqual(ok(await both('POST', '/accounts/select', { body: { id: 'slot-2' } })), { ok: true, active: 'slot-2' });
  assert.equal(server.app.internals.accounts.activeId(), 'main', '한 사람이 골라도 팀의 선택은 그대로');
  const account = ok(await both('GET', '/account', { account: 'slot-2' }));
  assert.deepEqual([account.activeAccount, account.accountCount, account.credits], ['slot-2', 2, 120]);

  // 배정되지 않은 계정이 만든 것은 가져올 수 없고, 어느 계정인지도 알려 주지 않는다
  const other = as(4, { accounts: [tagOf(MAIN)] });
  const refused = await other('POST', '/generate', { body: { draft_job_id: job.id } });
  assertRefusal(refused, 'job_not_yours');
  assert.ok(!refused.text.includes('***'));
});

test('콘티 그림: 배정되지 않은 계정이 만든 콘티는 받지 못한다', { timeout: 60000 }, async (t) => {
  const { as } = await start(t);
  const maker = as(1, { accounts: [tagOf(SECOND)] }), other = as(2, { accounts: [tagOf(MAIN)] });
  const job = ok(await maker('POST', '/storyboard', { body: { prompt: '콘티', aspect_ratio: '16:9' } }));
  assertRefusal(await other('GET', `/storyboard/image?id=${job.id}`), 'job_not_yours');
});

test('중지 · 배정 해제 · 만료는 이미 로그인한 사람의 바로 다음 요청부터', { timeout: 60000 }, async (t) => {
  const clock = createClock();
  const { server, as } = await start(t, { clock });
  const min = as(1, { accounts: [tagOf(MAIN), tagOf(SECOND)] });
  ok(await min('GET', '/account', { account: 'slot-2' }));
  server.issuer.setUser(1, { accounts: [tagOf(MAIN)] });
  server.resetCalls();
  assertRefusal(await min.make('해제된 계정', 'slot-2'), 'account_not_yours');
  assertRefusal(await min('GET', '/account', { account: 'slot-2' }), 'account_not_yours');
  ok(await min('GET', '/account', { account: 'main' }));
  server.issuer.setUser(1, { active: false });
  assertRefusal(await min.make('중지된 사람', 'main'), 'pass_invalid');
  server.issuer.setUser(1, { active: true, ver: 2 });
  assertRefusal(await min('GET', '/account'), 'pass_invalid');

  const fresh = server.issuer.mintUser(1, { expInMs: 60_000 });
  ok(await server.request('GET', '/accounts', { token: fresh }));
  clock.advance(61_000);
  assertRefusal(await server.request('POST', '/generate', { token: fresh, body: body('만료') }), 'pass_expired');
  // 서명이 다른 통행증 · 남의 번호로 바꾼 통행증
  assertRefusal(await server.request('GET', '/account', { token: server.issuer.mintUser(1, { key: 'wrong-key' }) }), 'pass_invalid');
  server.issuer.setUser(9, { accounts: [tagOf(SECOND)] });
  assertRefusal(await server.request('GET', '/account', { token: server.issuer.mintUser(1).replace('mk2.1.', 'mk2.9.') }), 'pass_invalid');
  assert.deepEqual(creates(server), []);
});

test('띄우기 직전에 한 번 더: 접수한 뒤 해제 · 중지 · 확인 못 함이면 만들지 않고 자리도 남기지 않는다', { timeout: 60000 }, async (t) => {
  const { server, as } = await start(t);
  const min = as(1, { accounts: [tagOf(MAIN)] });
  ok(await min('GET', '/account'));
  server.resetCalls();
  const second = (change) => { let asked = 0; server.issuer.onAsk(() => { asked += 1; if (asked === 2) change(); }); };
  second(() => server.issuer.setUser(1, { accounts: [] }));
  assertRefusal(await min.make('접수 뒤 해제'), 'account_not_yours');
  server.issuer.setUser(1, { accounts: [tagOf(MAIN)] });
  second(() => server.issuer.setUser(1, { active: false }));
  assertRefusal(await min.make('접수 뒤 중지'), 'pass_invalid');
  server.issuer.onAsk(null);
  server.issuer.setUser(1, { active: true, ver: 2 });
  const again = as(1);
  let count = 0;
  server.issuer.onAsk(() => { count += 1; if (count === 1) setImmediate(() => server.issuer.setMode('error500')); });
  assertRefusal(await again.make('확인 못 함'), 'auth_unavailable');
  await server.issuer.setMode('ok');
  server.issuer.onAsk(null);
  assert.deepEqual(creates(server), []);
  assert.deepEqual(usageLines(server), []);
  assert.equal(server.app.internals.state.usage().video.count, 0);
  ok(await again.make('이제 된다'));   // 줄의 자리도 돌아왔다
});

test('발급한 곳이 이상한 사용자 정보를 주면 믿지 않는다', { timeout: 60000 }, async (t) => {
  const { server, as } = await start(t);
  for (const bad of [{ accounts: 'all' }, { accounts: ['main'] }, { role: 'root' }, { dailyCredits: '100' }, { dailyCredits: -1 }, { monthlyCredits: undefined }, { extraCredits: '5' }, { extraCredits: null }, { extraCredits: -1 }, { onlyAccounts: ['main'] }, { onlyAccounts: null }]) {
    const call = as(1, { accounts: [], role: 'trainee', dailyCredits: null, monthlyCredits: null, extraCredits: 0, onlyAccounts: [], ...bad });
    assertRefusal(await call('GET', '/accounts', { ip: server.nextIp() }), 'auth_unavailable');
  }
});

test('공용 비밀번호를 끄면 기억해 둔 공용 통행증도 바로 버린다', { timeout: 60000 }, async (t) => {
  const { server, as } = await start(t);
  const admin = as(1, { role: 'master' });
  server.issuer.setTeamLogin(true);
  ok(await server.request('GET', '/accounts'));
  ok(await server.request('GET', '/accounts'));
  assert.equal(server.issuer.callsFor(server.pass).length, 1, '공용 통행증은 예전처럼 기억한다');
  server.issuer.setTeamLogin(false);
  ok(await admin('GET', '/health'));   // 관리자 화면이 끈 뒤 한 번 부른다
  assertRefusal(await server.request('POST', '/generate', { body: body('꺼진 뒤') }), 'pass_invalid');
});

test('공용 비밀번호를 끄면 이미 접수해 줄에 선 만들기도 띄우지 않는다. 잠깐 확인하지 못하는 것으로는 막지 않는다', { timeout: 60000 }, async (t) => {
  const { server } = await start(t);
  ok(await server.request('GET', '/account'));   // 통행증을 기억해 둔다
  server.resetCalls();
  let asked = 0;
  server.issuer.onAsk(() => { asked += 1; if (asked === 1) server.issuer.setTeamLogin(false); });
  assertRefusal(await server.request('POST', '/generate', { body: body('끈 뒤') }), 'pass_invalid');
  assert.deepEqual(creates(server), []);
  assert.equal(server.app.internals.state.usage().video.count, 0);
});

test('Supabase 가 잠깐 안 돼도 확인해 둔 공용 통행증은 예전처럼 만든다', { timeout: 60000 }, async (t) => {
  const { server } = await start(t);
  ok(await server.request('GET', '/account'));
  await server.issuer.setMode('error500');
  ok(await server.request('POST', '/generate', { body: body('잠깐 안 됨') }));
});

test('같은 요청 번호는 계정을 바꿔 와도 한 번만 만든다 (막힌 계정에서 넘어가며 두 번 쓰지 않게). 새 요청이면 다른 계정에서도 만든다', { timeout: 60000 }, async (t) => {
  const clock = createClock();
  const { server, as } = await start(t, { clock });
  const min = as(1, { accounts: [tagOf(MAIN), tagOf(SECOND)] });
  const send = (id, request = 'same-request-0001') => min('POST', '/generate', { body: body('같은 것'), headers: { 'x-request-id': request, 'x-maker-account': id } });
  const made = ok(await send('main')).id;
  ok(await send('main'));
  assert.equal(creates(server).length, 1, '같은 계정의 같은 요청은 한 번만');
  assert.equal(ok(await send('slot-2')).id, made);
  assert.equal(creates(server).length, 1);
  ok(await send('slot-2', 'other-request-0002'));
  assert.equal(creates(server).length, 2);
  // 접수됐는지 모르는 요청도 다른 계정에서 다시 만들지 않는다
  server.setScenario({ 'account status': [{ whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: SECOND_STATUS }], 'generate create': { code: 1, err: 'Error: server error (status 502)' } });
  assertRefusal(await send('main', 'lost-request-0003'), 'unknown_state');
  assertRefusal(await send('slot-2', 'lost-request-0003'), 'check_first');
  assert.equal(creates(server).length, 3);
  clock.advance(5 * 60_000);   // 같은 계정이면 2분 뒤 다시 할 수 있지만, 다른 계정에서는 15분 동안 막는다
  assertRefusal(await send('slot-2', 'lost-request-0003'), 'check_first');
  assert.equal(creates(server).length, 3);
  clock.advance(11 * 60_000);
  assertRefusal(await send('slot-2', 'lost-request-0003'), 'unknown_state');   // 다시 시도는 했다 (가짜 서버가 늘 502 를 준다)
  assert.equal(creates(server).length, 4);
});

test('관리 경로: 관리자의 통행증만. 공용 통행증 · 일반 사용자 · 로그인 없음은 막힌다', { timeout: 60000 }, async (t) => {
  const { server, as } = await start(t);
  const user = as(1, { accounts: [tagOf(MAIN)] }), admin = as(2, { role: 'master' });
  for (const where of ['/admin/accounts', '/admin/usage']) {
    assertRefusal(await server.request('GET', where), 'admin_only');
    assertRefusal(await user('GET', where), 'admin_only');
    assertRefusal(await server.request('GET', where, { token: '' }), 'pass_missing');
    ok(await admin('GET', where));
  }
  assertRefusal(await user('GET', '/diag'), 'admin_only');
  ok(await admin('GET', '/diag'));
  ok(await server.request('GET', '/diag'));
  const { items } = ok(await admin('GET', '/admin/accounts'));
  assert.deepEqual(items.map(({ id, number, tag, account, credits }) => [id, number, tag, account, credits]), [
    ['main', 1, tagOf(MAIN), MAIN, items[0].credits], ['slot-2', 2, tagOf(SECOND), SECOND, 120]]);
  assert.ok(!/refresh|access_token/.test(JSON.stringify(items)));
  // 이메일 전체는 관리 화면에서만 — 일반 사용자의 답과 로그에는 가려서 나온다
  assert.equal(ok(await user('GET', '/accounts')).items[0].account, 'ma***@example.com');
  assert.ok(!/(maker|second)-team@/.test(JSON.stringify(ok(await user('GET', '/account')))));
  // 관리자도 배정이 없으면 만들지 못한다
  assertRefusal(await admin.make('관리자'), 'account_none');
  // 관리자에서 빼면 다음 요청부터
  server.issuer.setUser(2, { role: 'trainee' });
  assertRefusal(await admin('GET', '/admin/usage'), 'admin_only');
});

test('사용 기록과 사람별 한도: 동시에 눌러도 넘지 않고, 다시 켜도 이어진다', { timeout: 120000 }, async (t) => {
  const clock = createClock({ startAt: Date.parse('2026-12-16T03:00:00Z') });
  const { server, as } = await start(t, { clock, scenario: { 'generate cost': { out: { credits: 40 } } } });
  const min = as(1, { login: 'minsu', accounts: [tagOf(MAIN)], dailyCredits: 100 });
  const free = as(2, { login: 'free', accounts: [tagOf(SECOND)] });
  const admin = as(3, { role: 'master' });
  const answers = await Promise.all(['하나', '둘', '셋', '넷'].map((prompt) => min.make(prompt)));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 200, 429, 429]);
  assertRefusal(answers.find((r) => r.status === 429), 'user_limit_day', { vars: { limit: 100, used: 80 } });
  assert.match(answers.find((r) => r.status === 429).json.error, /100.*80/);
  assert.equal(creates(server).length, 2);
  assert.equal(server.app.internals.state.usage().video.count, 2, '한도에 걸린 요청은 팀의 자리도 쓰지 않는다');
  ok(await free.make('한도 없는 사람'));
  ok(await server.request('POST', '/generate', { body: body('공용 로그인') }));
  assert.deepEqual(ok(await min('GET', '/account')).me, { login: 'minsu', today: 80, month: 80, dailyCredits: 100, monthlyCredits: null, extraCredits: 0, resetAt: Date.parse('2026-12-31T15:00:00Z') });
  assert.equal(ok(await server.request('GET', '/account')).me, undefined);

  const report = ok(await admin('GET', '/admin/usage'));
  assert.deepEqual([report.month, report.total], ['2026-12', 4]);
  assert.deepEqual(report.totals.map(({ user, login, account, count, credits, unpriced }) => [user, login, account, count, credits, unpriced]), [
    ['1', 'minsu', tagOf(MAIN), 2, 80, 0], ['2', 'free', tagOf(SECOND), 1, 40, 0], ['', '', tagOf(MAIN), 1, 0, 1]]);
  assert.ok(report.rows.every((row) => row.result === 'made' && row.job && row.kind === 'video' && row.seconds === 5));
  assert.ok(!readFileSync(path.join(server.dataDir, 'usage.jsonl'), 'utf8').includes('하나'), '프롬프트가 남았다');

  await server.restart();
  assertRefusal(await min.make('다시 켠 뒤'), 'user_limit_day', { vars: { limit: 100, used: 80 } });
  clock.advance(24 * 3_600_000);   // 다음 날: 하루 한도는 새로, 한 달 한도는 이어진다
  const next = as(1, { monthlyCredits: 100 });
  assertRefusal(await next.make('다음 날'), 'user_limit_month', { vars: { limit: 100, used: 80 } });
  server.issuer.setUser(1, { monthlyCredits: 500 });
  ok(await next.make('한도를 늘린 뒤'));
  assert.deepEqual(ok(await as(3)('GET', '/admin/usage?month=2025-01')).rows, []);
});

test('크레딧이 있으면 배정 없이 모든 계정을 쓴다. 한 달 크레딧에 이번 달 추가를 더해 막고, 다음 달 1일(한국 시각)에 새로 시작한다', { timeout: 60000 }, async (t) => {
  const clock = createClock({ startAt: Date.parse('2026-12-31T14:00:00Z') });   // 한국 12월 31일 밤 11시
  const { server, as } = await start(t, { clock, scenario: { 'generate cost': { out: { credits: 40 } } } });
  const credits = { accounts: [], allAccounts: true, monthlyCredits: 50, extraCredits: 40 };
  const min = as(1, credits);
  assert.equal(ok(await min('GET', '/accounts')).items.length, 2);
  ok(await min.make('하나', 'main'));
  ok(await min.make('둘', 'slot-2'));
  assertRefusal(await min.make('셋', 'main'), 'user_limit_month', { vars: { limit: 90, used: 80 } });
  const { me } = ok(await min('GET', '/account', { account: 'main' }));
  assert.deepEqual([me.month, me.monthlyCredits, me.extraCredits, me.resetAt], [80, 50, 40, Date.parse('2026-12-31T15:00:00Z')]);
  clock.advance(3_600_000);   // 1월 1일 0시
  const next = as(1, { extraCredits: 0 });
  const now = ok(await next('GET', '/account', { account: 'main' })).me;
  assert.deepEqual([now.month, now.resetAt], [0, Date.parse('2027-01-31T15:00:00Z')]);
  ok(await next.make('새 달', 'main'));
  assertRefusal(await next.make('새 달 둘', 'main'), 'user_limit_month', { vars: { limit: 50, used: 40 } });
  // 크레딧이 0 이 되면 만들지는 못하고, 전에 만든 사람은 보기만 된다
  const spentAll = as(1, { allAccounts: false, monthlyCredits: 0 });
  ok(await spentAll('GET', '/list', { account: 'main' }));
  assert.equal(ok(await spentAll('GET', '/account', { account: 'main' })).me.monthlyCredits, 0);
  assertRefusal(await spentAll.make('0 이 된 뒤', 'main'), 'account_none');
  assertRefusal(await as(2, { allAccounts: false, monthlyCredits: 0 })('GET', '/list'), 'account_none');
  // 크레딧이 없는 사람
  assertRefusal(await as(2, { allAccounts: false, monthlyCredits: 0 }).make('크레딧 없음', 'main'), 'account_none');
  assert.equal(creates(server).length, 3);
});

test('목록: 자기가 만든 것만 보인다. 마스터만 모두를 볼 수 있고, 공용 로그인은 예전처럼 모두 보인다', { timeout: 90000 }, async (t) => {
  const { server, as } = await start(t);
  const all = { allAccounts: true, monthlyCredits: null };
  const min = as(1, all), hana = as(2, all), boss = as(3, { ...all, role: 'master' });
  const tab = { 'x-maker-client': 'old-browser-0001' };
  const old = ok(await server.request('POST', '/generate', { body: body('공용으로 만든 것'), headers: tab })).id;
  const a = ok(await min.make('민수 영상', 'main')).id, b = ok(await hana.make('하나 영상', 'main')).id;
  const pa = ok(await min('POST', '/storyboard', { account: 'main', body: { prompt: '민수 콘티', aspect_ratio: '16:9' } })).id;
  const row = (id, type) => ({ id, job_type: type, status: 'completed', created_at: '2026-12-16T03:00:00Z', params: { prompt: 'x', duration: 5 }, result_url: 'https://cdn.example.com/x' });
  server.setScenario({
    'account status': [{ whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: SECOND_STATUS }],
    'generate list': { out: [row(b, 'seedance_2_5'), row(a, 'seedance_2_5'), row(old, 'seedance_2_5'), row(pa, 'gpt_image_2_6')] },
  });
  const ids = async (call, where, more = {}) => ok(await call('GET', where, { account: 'main', ...more })).items.map((item) => item.id);
  assert.deepEqual(await ids(min, '/list'), [a]);
  assert.deepEqual(await ids(min, '/list?all=1'), [a], '마스터가 아니면 모두 보기는 듣지 않는다');
  assert.deepEqual(await ids(hana, '/list'), [b]);
  assert.deepEqual(await ids(hana, '/list', { headers: tab }), [b, old], '공용으로 만든 것은 같은 브라우저에서만 내 것');
  assert.deepEqual(await ids(boss, '/list'), []);
  const every = ok(await boss('GET', '/list?all=1', { account: 'main' })).items;
  assert.deepEqual(every.map((item) => [item.id, item.mine]), [[b, false], [a, false], [old, false]]);
  assert.equal(ok(await server.request('GET', '/list')).items.length, 3);
  assert.deepEqual([await ids(min, '/storyboard/list'), await ids(hana, '/storyboard/list')], [[pa], []]);
  await server.restart();
  assert.deepEqual(await ids(min, '/list'), [a], '다시 켜도 이어진다');
});

test('목록: 접수됐는지 모르는 채 끝난 영상 · 콘티도 만든 사람에게 보인다 (다시 눌러 두 번 쓰지 않게). 남과 다른 때의 것은 보이지 않는다', { timeout: 90000 }, async (t) => {
  const clock = createClock({ startAt: Date.parse('2026-12-16T03:00:00Z') });
  const { server, as } = await start(t, { clock });
  const all = { allAccounts: true, monthlyCredits: null };
  const min = as(1, all), hana = as(2, all);
  const lost = randomUUID(), outside = randomUUID(), board = randomUUID();
  const row = (id, type, created_at, prompt = 'x') => ({ id, job_type: type, status: 'completed', created_at, params: { prompt, duration: 5 }, result_url: 'https://cdn.example.com/x' });
  const scenario = (more) => server.setScenario({ 'account status': [{ whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: SECOND_STATUS }], ...more });
  scenario({ 'generate create': { code: 1, err: 'Error: server error (status 502)' } });
  assertRefusal(await min.make('모름', 'main'), 'unknown_state');
  assertRefusal(await min('POST', '/storyboard', { account: 'main', body: { prompt: '모르는 콘티', aspect_ratio: '16:9' } }), 'unknown_state_board');
  scenario({ 'generate list': { out: [row(lost, 'seedance_2_5', '2026-12-16T03:00:05Z'), row(outside, 'seedance_2_5', '2026-12-16T01:00:00Z'), row(board, 'gpt_image_2_6', '2026-12-16T03:00:05Z', '모르는 콘티')] } });
  const ids = async (call, where) => ok(await call('GET', where, { account: 'main' })).items.map((item) => [item.id, item.mine]);
  assert.deepEqual([await ids(min, '/list'), await ids(hana, '/list')], [[[lost, true]], []]);
  assert.deepEqual([await ids(min, '/storyboard/list'), await ids(hana, '/storyboard/list')], [[[board, true]], []]);
  await server.restart();
  assert.deepEqual([await ids(min, '/list'), await ids(min, '/storyboard/list')], [[[lost, true]], [[board, true]]], '다시 켜도 보인다');
});

test('목록: Higgsfield 가 주는 100개보다 오래된 내 것도 이어서 보인다. 지운 것은 되살리지 않고, 못 적은 것은 번호로 되찾는다', { timeout: 120000 }, async (t) => {
  const clock = createClock({ startAt: Date.parse('2026-12-16T03:00:00Z') });
  const { server, as } = await start(t, { clock });
  const all = { allAccounts: true, monthlyCredits: null };
  const min = as(1, all), hana = as(2, all), boss = as(3, { ...all, role: 'master' });
  const row = (id, at, type = 'seedance_2_5', status = 'completed') => ({ id, job_type: type, status, created_at: new Date(at).toISOString(), params: { prompt: `글 ${id}`, duration: 5 }, result_url: `https://cdn.example.com/${id}.mp4` });
  const t0 = clock.now();
  const old = ok(await min.make('오래된 것', 'main')).id, deleted = ok(await min.make('지울 것', 'main')).id, unseen = ok(await min.make('아무도 안 본 것', 'main')).id;
  const board = ok(await min('POST', '/storyboard', { account: 'main', body: { prompt: '옛 콘티', aspect_ratio: '16:9' } })).id;
  const scenario = (rows, more = {}) => server.setScenario({ 'account status': [{ whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR }, out: SECOND_STATUS }], 'generate list': { out: rows }, ...more });
  const ids = async (call, where) => ok(await call('GET', where, { account: 'main' })).items.map((item) => item.id);
  const others = (from, n = 100) => Array.from({ length: n }, (_, i) => row(randomUUID(), from + (n - i) * 1000));

  scenario([row(deleted, t0 + 30_000), row(old, t0), row(board, t0, 'gpt_image_2_6')]);
  assert.deepEqual(await ids(hana, '/list'), []);   // 남이 열어도 주인의 것으로 적어 둔다
  assert.deepEqual(await ids(min, '/storyboard/list'), [board]);
  clock.advance(60_000);
  // 남의 영상 100개가 덮었다. 「지울 것」의 때는 받은 줄의 때 안이다 → Higgsfield 에서 지운 것
  scenario(others(t0 + 4000), { 'generate get': { out: row(unseen, t0 + 1000) } });
  assert.deepEqual(await ids(min, '/list'), [old]);
  await waitFor(async () => { clock.advance(10_000); return (await ids(min, '/list')).length === 2; });
  assert.deepEqual(await ids(min, '/list'), [unseen, old]);
  const items = ok(await min('GET', '/list', { account: 'main' })).items;
  assert.deepEqual([items[1].mine, items[1].prompt, items[1].video_url], [true, `글 ${old}`, `https://cdn.example.com/${old}.mp4`]);
  assert.deepEqual(await ids(min, '/storyboard/list'), [board]);
  assert.deepEqual(await ids(hana, '/list'), []);
  assert.deepEqual((await ids(boss, '/list?all=1&size=200')).slice(-2), [unseen, old]);
  const first = ok(await boss('GET', '/list?all=1', { account: 'main' }));
  assert.deepEqual([first.items.length, first.more], [100, true]);
  assert.equal(ok(await boss('GET', '/list?all=1&size=200', { account: 'main' })).more, undefined);
  await server.restart();
  assert.deepEqual(await ids(min, '/list'), [unseen, old], '다시 켜도 남는다');
  scenario(others(t0 + 200_000));   // 「지운 것」의 때까지 100개 밖으로 밀려났다
  assert.deepEqual(await ids(min, '/list'), [unseen, old], '지운 것이 되살아났다');
  assert.ok(!server.logText().includes(`글 ${old}`), '프롬프트가 로그에 남았다');
});

test('마스터가 정해 준 계정만: 전에 만든 적이 있어도 보기까지 그 계정뿐이고, 그 계정이 서버에 없으면 까닭을 알려 준다', { timeout: 60000 }, async (t) => {
  const { server, as } = await start(t);
  const min = as(1, { allAccounts: true, monthlyCredits: 500 });
  ok(await min.make('모든 계정일 때', 'main'));
  as(1, { allAccounts: false, accounts: [tagOf(SECOND)] });
  for (const where of ['/list', '/account', '/storyboard/list']) assertRefusal(await min('GET', where, { account: 'main' }), 'account_not_yours');
  assert.deepEqual(ok(await min('GET', '/accounts')).items.map((item) => item.id), ['slot-2']);
  assertRefusal(await min.make('막힌 계정', 'main'), 'account_not_yours');
  ok(await min.make('정해 준 계정', 'slot-2'));
  // 크레딧이 0 이 되어도 볼 수 있는 것은 정해 준 계정뿐
  as(1, { accounts: [], onlyAccounts: [tagOf(SECOND)], monthlyCredits: 0 });
  assertRefusal(await min('GET', '/list', { account: 'main' }), 'account_not_yours');
  ok(await min('GET', '/list', { account: 'slot-2' }));
  assert.deepEqual(ok(await min('GET', '/accounts')).items.map((item) => item.id), ['slot-2']);
  assertRefusal(await min.make('크레딧 없음', 'slot-2'), 'account_none');
  as(1, { monthlyCredits: 500, onlyAccounts: ['9'.repeat(16)], accounts: ['9'.repeat(16)] });
  assertRefusal(await min.make('없는 계정'), 'account_gone');
  assert.deepEqual(ok(await min('GET', '/health')).problems, ['account_gone']);
  assert.equal(creates(server).length, 2);
});

test('여러 계정: 목록은 쓸 수 있는 모든 계정의 내 것을 합치고, 못 읽는 계정은 적어 둔 것으로 준다. 정해 준 계정이 있으면 그 계정 것만', { timeout: 90000 }, async (t) => {
  const { server, as } = await start(t);
  const min = as(1, { allAccounts: true, monthlyCredits: null });
  const a = ok(await min.make('1번에서', 'main')).id, b = ok(await min.make('2번에서', 'slot-2')).id;
  const board = ok(await min('POST', '/storyboard', { account: 'slot-2', body: { prompt: '콘티', aspect_ratio: '16:9' } })).id;
  const row = (id, at, type = 'seedance_2_5') => ({ id, job_type: type, status: 'completed', created_at: at, params: { prompt: 'x', duration: 5 }, result_url: 'https://cdn.example.com/x' });
  const second = { whenEnv: { HIGGSFIELD_CREDENTIALS_PATH: SLOT2_DIR } };
  const scenario = (two) => server.setScenario({ 'account status': [{ ...second, out: SECOND_STATUS }], 'generate list': [{ ...second, ...two }, { out: [row(a, '2026-12-16T03:00:00Z')] }] });
  const ids = async (where, account) => ok(await min('GET', where, { account })).items.map((item) => item.id);
  scenario({ out: [row(b, '2026-12-16T04:00:00Z'), row(board, '2026-12-16T04:00:00Z', 'gpt_image_2_6')] });
  assert.deepEqual([await ids('/list', 'main'), await ids('/list', 'slot-2')], [[b, a], [b, a]]);
  assert.deepEqual(await ids('/storyboard/list', 'main'), [board]);
  as(1, { allAccounts: false, accounts: [tagOf(MAIN)], onlyAccounts: [tagOf(MAIN)] });
  assert.deepEqual(await ids('/list', 'main'), [a]);
  as(1, { allAccounts: true, accounts: [], onlyAccounts: [] });
  await server.restart();
  scenario({ code: 1, err: 'Error: server error (status 502)' });
  assert.deepEqual(await ids('/list', 'main'), [b, a], '다른 계정을 못 읽으면 적어 둔 목록으로 대신한다');
  assert.notEqual((await min('GET', '/list', { account: 'slot-2' })).status, 200, '고른 계정을 못 읽으면 예전처럼 알린다');
});

test('한도가 있는데 값을 모르면 만들지 않는다. 한도가 없으면 모름으로 적고 만든다', { timeout: 60000 }, async (t) => {
  const { server, as } = await start(t, { scenario: { 'generate cost': { code: 1, err: 'Error: something odd' } } });
  assertRefusal(await as(1, { accounts: [tagOf(MAIN)], monthlyCredits: 10 }).make('한도 있음'), 'hf_unreachable');
  assert.equal(creates(server).length, 0);
  ok(await as(2, { accounts: [tagOf(MAIN)] }).make('한도 없음'));
  assert.equal(usageLines(server)[0].c, null);
});

test('결과에 따라 세기: 거절은 빼고, 모르면 쓴 것으로 세고 2분 동안 다른 계정으로 만들지 못한다', { timeout: 60000 }, async (t) => {
  const clock = createClock();
  const { server, as } = await start(t, { clock, scenario: { 'generate cost': { out: { credits: 10 } }, 'generate create': { code: 1, err: 'Error: insufficient credits' } } });
  const min = as(1, { accounts: [tagOf(MAIN), tagOf(SECOND)], dailyCredits: 10 });
  assert.equal((await min.make('거절', 'main')).status, 402);
  assert.equal(usageLines(server).at(-1).r, 'none');
  server.setScenario({ 'generate cost': { out: { credits: 10 } }, 'generate create': { code: 1, err: 'Error: server error (status 502)' } });
  assertRefusal(await min.make('모름', 'main'), 'unknown_state');
  assert.equal(usageLines(server).at(-1).r, 'unknown');
  server.issuer.setUser(1, { dailyCredits: null });
  server.setScenario({ 'generate cost': { out: { credits: 10 } } });
  assertRefusal(await min.make('다른 계정으로', 'slot-2'), 'account_check_first');
  ok(await as(2, { accounts: [tagOf(SECOND)] }).make('다른 사람은 그대로'));
  clock.advance(121_000);
  ok(await min.make('2분 뒤', 'slot-2'));
});

test('사용 기록을 적지 못하면 사람별 계정은 만들지 않는다 (공용 로그인은 예전대로)', { timeout: 60000 }, async (t) => {
  const { server, as } = await start(t);
  mkdirSync(path.join(server.dataDir, 'usage.jsonl'));   // 파일 자리에 폴더 → 읽지도 쓰지도 못한다
  assertRefusal(await as(1, { accounts: [tagOf(MAIN)] }).make('기록 못 함'), 'usage_failed');
  assert.deepEqual(creates(server), []);
  assert.equal(server.app.internals.state.usage().video.count, 0);
  ok(await server.request('POST', '/generate', { body: body('공용') }));
});

test('usage.jsonl: 끝 줄이 없으면 쓴 것으로 · 잘린 줄 · 오래된 줄', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'seedance-usage-'));
  try {
    const at = Date.parse('2026-12-16T03:00:00Z');
    const make = () => createUsage({ dataDir: dir, now: () => at, log: { warn() {}, error() {} } });
    const line = (fields) => `${JSON.stringify({ t: 's', i: randomUUID(), at, u: '1', l: 'a', a: tagOf(MAIN), k: 'video', m: 'm', sec: 5, c: 7, ...fields })}\n`;
    writeFileSync(path.join(dir, 'usage.jsonl'), line({}) + line({ at: at - 500 * 86_400_000 }) + line({ u: '2' }) + '{"t":"s","i":"잘');
    let usage = make();
    assert.deepEqual(usage.spent('1'), { day: 7, month: 7 });
    const id = usage.start({ user: '1', login: 'a', account: tagOf(MAIN), kind: 'board', model: 'x', seconds: 0, credits: 3 });
    assert.deepEqual(usage.spent('1'), { day: 10, month: 10 });
    usage.finish(id, 'none');
    usage = make();
    assert.deepEqual([usage.spent('1'), usage.report('2026-12').total], [{ day: 7, month: 7 }, 3]);
    // 줄바꿈 없이 끊긴 파일에 이어 적어도 새 줄이 상하지 않는다
    appendFileSync(path.join(dir, 'usage.jsonl'), '{"t":"s"');
    usage = make();
    usage.start({ user: '1', kind: 'video', credits: 1 });
    assert.equal(make().spent('1').day, 8);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CORS: 메이커가 고른 계정 머리말을 보낼 수 있다', { timeout: 60000 }, async (t) => {
  const { server } = await start(t);
  const r = await server.request('OPTIONS', '/generate');
  assert.match(r.headers['access-control-allow-headers'], /x-maker-account/);
  await waitFor(() => true);
});
