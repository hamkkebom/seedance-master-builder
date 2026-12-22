// 앞문(spec 4.1 · 4.2) 시험 — 요청 하나가 지나는 길의 순서와 그 길에서 나가는 답.
//   경로 → 출처 → 경로표(PC 전용 경로는 501) → /health → 통행증 → 준비 상태
//   T1(통행증 없이는 CLI 가 뜨지 않는다) · T2(큰 본문을 쌓지 않고 바로 거절) · T8(PC 전용 경로) · T13(/health 는 언제나 200)
// 기대 값은 spec 에서 옮겨 적은 것(helpers/gate-util.mjs)이다. 서버는 harness 가 띄운다 (가짜 발급처 · 가짜 CLI).
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  GATED_ROUTES, HEALTH_AUTH_VALUES, HEALTH_KEYS, LOCAL_ONLY_ROUTES, SPEC_MESSAGES,
  assertCors, assertJsonHeaders, assertNoBannedWord, assertNoCors, assertRefusal, corsFor, liveMemoryMb, rawHead, rawOpen, rawRequest,
} from './helpers/gate-util.mjs';
import { ALLOWED_ORIGIN, passExp, startServer, waitFor } from './helpers/harness.mjs';

const HOUR = 3_600_000;
const NO_CLI = '/storyboard/list';   // 만든 콘티가 없으면 CLI 를 부르지 않는 경로
const VIDEO = GATED_ROUTES.find((route) => route.path === '/generate');
const BOARD = GATED_ROUTES.find((route) => route.path === '/storyboard');
const MAX_GEN_BODY = 180 * 1024 * 1024;     // 이보다 큰 첨부는 먼저 올린다
const MAX_BOARD_BODY = MAX_GEN_BODY;
const TWO_WORKSPACES = [
  { id: 'd0000001-0000-4000-8000-000000000001', name: 'Maker Team', plan_type: 'team', credits: 100, is_selected: true, user_role: 'owner' },
  { id: 'd0000002-0000-4000-8000-000000000002', name: 'Other Team', plan_type: 'free', credits: 5, is_selected: false, user_role: 'member' },
];
// 기한 안에 일어나야 하는 일. 일어나면 기한 타이머를 바로 치운다 (남겨 두면 시험이 끝난 뒤에도 프로세스가 그만큼 살아 있다)
function soon(promise, label, ms = 5000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new assert.AssertionError({ message: `${ms}ms 안에 일어나지 않았어요: ${label}` })), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// 날 소켓으로 요청 하나 (요청 줄을 글자 그대로 보낸다). token · origin 을 null 로 주면 그 머리말을 뺀다
function raw(server, method, target, { token = server.pass, origin = server.origin, headers = [], body, keep } = {}) {
  const list = [];
  if (origin) list.push(['Origin', origin]);
  if (token) list.push(['X-Helper-Token', token]);
  return rawRequest(server.port, { method, target, headers: [...list, ...headers], body, keep });
}

/* ---------- 순서 ---------- */
test('순서(spec 4.1): 경로 → 출처 → 경로표 → 통행증 → 준비 상태', { timeout: 90000 }, async (t) => {
  const [ready, cold, paused] = await Promise.all([startServer(), startServer({ start: false }), startServer({ paused: true })]);
  t.after(() => Promise.all([ready.close(), cold.close(), paused.close()]));
  assert.equal((await ready.request('GET', NO_CLI)).status, 200);
  ready.resetCalls();
  const wrong = ready.mintPass({ key: 'wrong' });
  const expired = ready.mintPass({ expInMs: -1000 });

  await t.test('1 → 2: 받지 않는 경로는 출처를 보기 전에 404 (CORS 머리말 없이)', async () => {
    for (const target of ['//generate', '/GENERATE', '/storyboard//list', '/li%73t', '/list.json', '/a1']) {
      assertRefusal(await raw(ready, 'GET', target, { origin: 'https://evil.example' }), 'not_found', { where: `남의 출처 ${target}`, cors: false });
      assertRefusal(await raw(ready, 'POST', target, { origin: null }), 'not_found', { where: `출처 없음 ${target}`, cors: false });
      assertRefusal(await raw(ready, 'OPTIONS', target), 'not_found', { where: `OPTIONS ${target}`, cors: ready.origin });
    }
  });

  await t.test('2 → 3: 출처가 맞지 않으면 어떤 경로든 403 — 없는 경로 · PC 전용 경로 · 맞는 통행증이어도', async () => {
    for (const origin of ['https://evil.example', null]) {
      const cases = [['GET', '/nope'], ['POST', '/relogin'], ['POST', '/pair-confirm'], ['GET', '/list'], ['GET', '/diag'], ['POST', '/generate'], ['OPTIONS', '/generate'], ['POST', '/health'], ['OPTIONS', '/health']];
      for (const [method, target] of cases) {
        const withPass = await ready.request(method, target, { origin, body: method === 'POST' ? VIDEO.body : undefined });
        assertRefusal(withPass, 'origin', { where: `${method} ${target} (출처: ${origin})`, cors: false });
        const noPass = await ready.request(method, target, { origin, token: null });
        assertRefusal(noPass, 'origin', { where: `${method} ${target} 통행증 없음 (출처: ${origin})`, cors: false });
      }
    }
    assert.deepEqual(ready.cliCommands(), []);
  });

  await t.test('3 → 5: 없는 경로 · 틀린 방식은 통행증을 보기 전에 404, PC 전용 경로는 501 (401 이 아니다)', async () => {
    const unknown = [['GET', '/nope'], ['GET', '/'], ['GET', '/generate'], ['POST', '/list'], ['PUT', '/account'], ['DELETE', '/list'], ['PATCH', '/generate'], ['GET', '/storyboard'],
      ['POST', '/storyboard/list'], ['POST', '/health'], ['GET', '/health/extra'], ['GET', '/relogin'], ['DELETE', '/relogin'], ['PUT', '/pair-confirm'], ['POST', '/diag']];
    for (const token of [null, 'ORACLE22', wrong, expired, ready.pass]) {
      for (const [method, target] of unknown) {
        assertRefusal(await ready.request(method, target, { token }), 'not_found', { where: `${method} ${target}`, cors: ready.origin });
      }
      for (const [target, code] of LOCAL_ONLY_ROUTES) {
        assertRefusal(await ready.request('POST', target, { token, body: {} }), code, { where: `POST ${target}`, cors: ready.origin });
      }
    }
    assert.equal(ready.issuer.callsFor(wrong).length, 0, '통행증을 볼 일이 없는 경로에서 발급처에 물었어요');
    assert.deepEqual(ready.cliCommands(), []);
  });

  await t.test('5 → 6: 통행증 문제가 준비 상태보다 먼저다 (켜지는 중 · 멈춤이어도 통행증이 없으면 401)', async () => {
    for (const server of [cold, paused]) {
      for (const route of GATED_ROUTES) {
        assertRefusal(await server.request(route.method, route.path, { token: null, body: route.body }), 'pass_missing', { where: `${route.method} ${route.path}`, cors: server.origin });
      }
      assertRefusal(await server.request('POST', '/generate', { token: server.mintPass({ key: 'wrong' }), body: VIDEO.body }), 'pass_invalid', { cors: server.origin });
      assertRefusal(await server.request('GET', '/list', { token: server.mintPass({ expInMs: -5000 }) }), 'pass_expired', { cors: server.origin });
    }
    // 맞는 통행증이면 그다음 문(준비 상태)에서 막힌다
    for (const route of GATED_ROUTES.filter((item) => item.path !== '/diag')) {
      assertRefusal(await cold.request(route.method, route.path, { body: route.body }), 'not_ready', { where: `${route.method} ${route.path}`, cors: cold.origin });
    }
    for (const route of [VIDEO, BOARD]) assertRefusal(await paused.request(route.method, route.path, { body: route.body }), 'paused', { where: route.path, cors: paused.origin });
    assert.equal((await paused.request('GET', '/list')).status, 200, '멈춤은 만들기만 막는다');
    assert.equal((await cold.request('GET', '/diag')).status, 200, '/diag 는 준비 상태와 상관없이 본다');
    assert.deepEqual(cold.allCliCalls(), [], '켜지 않은 서버가 CLI 를 띄웠어요');
    assert.equal(paused.cliCommands().filter((name) => name === 'generate create').length, 0);
  });

  await t.test('4: /health 는 통행증 문보다 앞이다 — 통행증이 틀려도 200', async () => {
    for (const token of [null, 'ORACLE22', wrong, expired]) {
      const r = await ready.request('GET', '/health', { token });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.paired, false);
    }
  });

  await t.test('2: 허용한 출처의 OPTIONS 는 경로표 · 통행증을 보기 전에 204', async () => {
    const unseen = ready.mintPass({ key: 'wrong' });   // 서버가 아직 보지 못한 통행증 — OPTIONS 가 통행증을 본다면 발급처에 간다
    for (const target of ['/generate', '/list', '/relogin', '/nope', '/health', '/storyboard/image?id=x']) {
      for (const token of [null, unseen]) {
        const r = await ready.request('OPTIONS', target, { token, headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-helper-token' } });
        assert.equal(r.status, 204, `OPTIONS ${target}: ${r.text}`);
        assert.equal(r.text, '');
        assertCors(r, ready.origin, `OPTIONS ${target}`);
        assert.equal(r.headers['cache-control'], 'no-store');
      }
    }
    assert.equal(ready.issuer.callsFor(unseen).length, 0, 'OPTIONS 때문에 발급처에 물었어요');
    assert.deepEqual(ready.cliCommands(), []);
  });
});

/* ---------- CORS ---------- */
test('CORS 표(spec 4.1-2): 허용한 출처 · 남의 출처 · 출처 없음 · 미리 묻기 · /health', { timeout: 90000 }, async (t) => {
  const SECOND = 'http://localhost:5500';
  const [server, cold, multi] = await Promise.all([startServer(), startServer({ start: false }), startServer({ allowedOrigins: [ALLOWED_ORIGIN, SECOND] })]);
  t.after(() => Promise.all([server.close(), cold.close(), multi.close()]));

  await t.test('허용한 출처: 성공이든 거절이든 모든 답에 CORS 머리말이 붙는다', async () => {
    const answers = [
      [200, await server.request('GET', NO_CLI)],
      [200, await server.request('GET', '/health')],
      [401, await server.request('GET', '/list', { token: null })],
      [404, await server.request('GET', '/nope')],
      [501, await server.request('POST', '/relogin', { body: {} })],
      [400, await server.request('GET', '/cost?duration=3&aspect_ratio=9:16&resolution=720p')],
      [503, await cold.request('GET', '/list')],
    ];
    for (const [status, r] of answers) {
      assert.equal(r.status, status, r.text);
      assertCors(r, ALLOWED_ORIGIN, `${status}`);
      assertJsonHeaders(r, `${status}`);
      const names = Object.keys(r.headers).filter((name) => name.startsWith('access-control-')).sort();
      assert.deepEqual(names, Object.keys(corsFor(ALLOWED_ORIGIN)).filter((name) => name.startsWith('access-control-')).sort(), `spec 에 없는 CORS 머리말 (${status})`);
    }
    // 브라우저가 Retry-After 를 읽을 수 있다
    const waitMore = answers[6][1];
    assert.equal(waitMore.headers['retry-after'], '15');
    assert.equal(waitMore.headers['access-control-expose-headers'], 'retry-after');
  });

  await t.test('남의 출처 · 닮은 출처는 403 origin — CORS 머리말이 하나도 없다', async () => {
    const foreign = [
      'https://evil.example', 'http://hamkkebom.github.io', 'https://hamkkebom.github.io/', 'https://hamkkebom.github.io:443', 'https://HAMKKEBOM.github.io',
      'HTTPS://hamkkebom.github.io', 'https://hamkkebom.github.io.evil.example', 'https://evil-hamkkebom.github.io', 'https://sub.hamkkebom.github.io',
      'https://hamkkebom.github.io@evil.example', 'https://evil.example/?https://hamkkebom.github.io', 'https://hamkkebom.github.io, https://evil.example',
      'null', '*', 'hamkkebom.github.io', 'http://localhost:5500', 'http://127.0.0.1:5500', 'file://',
    ];
    for (const origin of foreign) {
      assertRefusal(await server.request('GET', '/list', { origin }), 'origin', { where: `출처 ${origin}`, cors: false });
      assertRefusal(await server.request('GET', '/health', { origin }), 'origin', { where: `/health 출처 ${origin}`, cors: false });
      assertRefusal(await server.request('OPTIONS', '/generate', { origin }), 'origin', { where: `OPTIONS 출처 ${origin}`, cors: false });
    }
    // Origin 머리말이 두 번 온 요청: 「글자 그대로 같을 때만」 허용이다
    const twice = await raw(server, 'GET', '/list', { origin: null, headers: [['Origin', ALLOWED_ORIGIN], ['Origin', 'https://evil.example']] });
    assertRefusal(twice, 'origin', { where: 'Origin 두 번', cors: false });
  });

  await t.test('출처 없음: GET /health 만 받는다 (플랫폼의 상태 확인) — 나머지는 맞는 통행증이어도 403', async () => {
    const health = await server.request('GET', '/health', { origin: null, token: null });
    assert.equal(health.status, 200, health.text);
    assertNoCors(health, '/health');
    assertJsonHeaders(health, '/health');
    for (const route of GATED_ROUTES) {
      assertRefusal(await server.request(route.method, route.path, { origin: null, body: route.body }), 'origin', { where: `${route.method} ${route.path}`, cors: false });
    }
    for (const [target] of LOCAL_ONLY_ROUTES) assertRefusal(await server.request('POST', target, { origin: null, body: {} }), 'origin', { where: target, cors: false });
    assertRefusal(await server.request('POST', '/health', { origin: null }), 'origin', { cors: false });
    assertRefusal(await server.request('OPTIONS', '/health', { origin: null }), 'origin', { cors: false });
    const allowed = await server.request('GET', '/health', { token: null });
    assert.equal(allowed.status, 200);
    assertCors(allowed, ALLOWED_ORIGIN, '/health 허용한 출처');
  });

  await t.test('미리 묻기(preflight): 204 · CORS 머리말 · 본문 없음 · 사설망 머리말 없음', async () => {
    const r = await server.request('OPTIONS', '/generate', {
      token: null,
      headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type, x-helper-token, x-request-id, x-maker-client, x-maker-account', 'access-control-request-private-network': 'true' },
    });
    assert.equal(r.status, 204, r.text);
    assert.equal(r.text, '');
    assert.deepEqual(Object.fromEntries(Object.keys(corsFor(ALLOWED_ORIGIN)).map((name) => [name, r.headers[name]])), corsFor(ALLOWED_ORIGIN));
    assert.equal(r.headers['access-control-allow-private-network'], undefined);
    assert.equal(r.headers['access-control-allow-credentials'], undefined);
    assert.equal(r.headers['cache-control'], 'no-store');
    // 메이커가 보내는 머리말이 모두 허용 목록에 있다
    const allowedHeaders = r.headers['access-control-allow-headers'].split(',').map((name) => name.trim());
    for (const name of ['content-type', 'x-helper-token', 'x-request-id', 'x-maker-client']) assert.ok(allowedHeaders.includes(name), name);
  });

  await t.test('허용 출처가 둘이면 온 출처를 그대로 돌려준다 (목록이나 * 를 보내지 않는다)', async () => {
    for (const origin of [ALLOWED_ORIGIN, SECOND]) {
      const r = await multi.request('GET', NO_CLI, { origin });
      assert.equal(r.status, 200, r.text);
      assertCors(r, origin, origin);
      const pre = await multi.request('OPTIONS', '/generate', { origin, token: null });
      assert.equal(pre.status, 204);
      assert.equal(pre.headers['access-control-allow-origin'], origin);
      assert.equal(pre.headers.vary, 'Origin');
    }
    assertRefusal(await multi.request('GET', NO_CLI, { origin: 'http://localhost:5501' }), 'origin', { cors: false });
    assertRefusal(await multi.request('GET', NO_CLI, { origin: `${ALLOWED_ORIGIN}, ${SECOND}` }), 'origin', { cors: false });
  });
});

/* ---------- 404 · 경로의 여러 모양 ---------- */
test('경로(spec 4.1-1): 끝의 빗금은 떼고, 겹친 빗금 · 대문자 · 그 밖의 글자는 404', { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  assert.equal((await server.request('GET', NO_CLI)).status, 200);
  server.resetCalls();
  const longPath = `/${'a'.repeat(5000)}`;
  const notFound = [
    ['GET', '/'], ['GET', '/nope'], ['GET', '/LIST'], ['GET', '/List'], ['GET', '/Storyboard/list'], ['GET', '/storyboard/LIST'], ['GET', '/Health'], ['GET', '/HEALTH'],
    ['GET', '//storyboard/list'], ['GET', '/storyboard//list'], ['GET', '/storyboard///list'], ['GET', '//'], ['GET', '///'], ['GET', '//health'], ['GET', '//health/'],
    ['GET', '/storyboard/li%73t'], ['GET', '/storyboard%2Flist'], ['GET', '/storyboard/list%2F'], ['GET', '/storyboard/list;v=1'], ['GET', '/storyboard/list.json'],
    ['GET', '/storyboard/list_x'], ['GET', '/storyboard/list+'], ['GET', '/storyboard/./list'], ['GET', '/storyboard/../storyboard/list'], ['GET', '/v1/storyboard/list'],
    ['GET', '/storyboard/list/extra'], ['GET', '/a1'], ['GET', '/list2'], ['GET', '/storyboard/list@'], ['GET', '/storyboard/list:80'], ['GET', '/~list'], ['GET', longPath],
    ['GET', '/%68ealth'], ['GET', '/health.'], ['GET', '/health%00'], ['GET', '/h%65alth'],
    ['POST', '//relogin'], ['POST', '/RELOGIN'], ['POST', '/Relogin'], ['POST', '/%72elogin'], ['POST', '/relogin%2F'], ['POST', '/relogin/x'],
    ['POST', '/accounts//add'], ['POST', '/accounts/ADD'], ['POST', '/accounts'], ['POST', '/accounts/'], ['POST', '/pair_confirm'], ['POST', '/PAIR-CONFIRM'],
  ];
  for (const [method, target] of notFound) {
    assertRefusal(await raw(server, method, target), 'not_found', { where: `${method} ${target.slice(0, 60)}`, cors: server.origin });
  }
  // 끝에 빗금이 둘 이상: spec 4.1-1 의 두 문장(「끝의 빗금을 뗀다」 · 「// 가 든 경로는 404」) 가운데 무엇이 먼저인지 적혀 있지 않다
  // → 404 이거나 빗금을 뗀 경로와 같은 답. 그 밖의 답은 어느 쪽으로 읽어도 틀리다
  const doubled = [
    ['GET', '/storyboard/list//', null], ['GET', '/storyboard/list///', null], ['GET', '/health//', null],
    ['POST', '/relogin//', 'local_only_account'], ['POST', '/accounts/add//', 'local_only_account'], ['POST', '/pair-confirm///', 'local_only_pair'],
  ];
  for (const [method, target, code] of doubled) {
    const r = await raw(server, method, target);
    if (r.status === 404) assertRefusal(r, 'not_found', { where: `${method} ${target}`, cors: server.origin });
    else if (code) assertRefusal(r, code, { where: `${method} ${target}`, cors: server.origin });
    else assert.equal(r.status, 200, `${method} ${target}: ${r.text}`);
  }
  // 끝의 빗금 하나 · 물음표 뒤(쿼리)는 경로가 아니다
  for (const target of ['/storyboard/list/', '/storyboard/list?x=1', '/storyboard/list/?x=1', '/storyboard/list?', '/storyboard/list?next=//elsewhere&A=B.c', '/health/', '/health?probe=1', '/health/?x=//y']) {
    const r = await raw(server, 'GET', target);
    assert.equal(r.status, 200, `GET ${target}: ${r.text}`);
    assertCors(r, server.origin, target);
  }
  // 출처 없는 상태 확인도 끝의 빗금 · 쿼리가 붙은 채로 받는다 (경로는 같은 /health 다)
  for (const target of ['/health/', '/health?probe=1']) {
    const r = await raw(server, 'GET', target, { origin: null, token: null });
    assert.equal(r.status, 200, `출처 없는 GET ${target}: ${r.text}`);
  }
  for (const [target, code] of LOCAL_ONLY_ROUTES) {
    for (const variant of [`${target}/`, `${target}?x=1`, `${target}/?x=//y`]) assertRefusal(await raw(server, 'POST', variant), code, { where: `POST ${variant}`, cors: server.origin });
  }
  // 경로표에 없는 방식(HEAD · PUT · DELETE · PATCH)은 있는 경로에도 404 다 (HEAD 의 답에는 본문이 없다)
  for (const target of ['/health', '/list', '/storyboard/list']) {
    const head = await server.request('HEAD', target);
    assert.equal(head.status, 404, `HEAD ${target}`);
    assert.equal(head.text, '', `HEAD ${target}`);
    for (const method of ['PUT', 'DELETE', 'PATCH']) assertRefusal(await server.request(method, target), 'not_found', { where: `${method} ${target}`, cors: server.origin });
  }
  assert.deepEqual(server.cliCommands(), [], 'CLI 를 띄웠어요');
});

/* ---------- T1 ---------- */
test('T1: 통행증 뒤의 모든 경로 × 통행증 문제 → 401 또는 503, CLI 는 한 번도 뜨지 않는다', { timeout: 120000 }, async (t) => {
  const server = await startServer({ timing: { issuerTimeoutMs: 1000 } });
  t.after(() => server.close());
  const { issuer } = server;
  // 먼저 맞는 통행증으로 한 번 — 발급처 자체 점검까지 끝나 있어야 「이 답 하나 때문에 막혔다」를 볼 수 있다
  assert.equal((await server.request('GET', NO_CLI)).status, 200);
  server.resetCalls();
  const boot = server.allCliCalls().length;

  async function sweep(label, makeToken, code) {
    const used = await Promise.all(GATED_ROUTES.map(async (route) => {
      const token = makeToken();
      const r = await server.request(route.method, route.path, { token, body: route.body, ip: server.nextIp() });
      assertRefusal(r, code, { where: `${label}: ${route.method} ${route.path}`, cors: server.origin });
      return token;
    }));
    assert.deepEqual(server.cliCommands(), [], `${label}: CLI 를 띄웠어요`);
    return used.filter(Boolean);
  }

  await t.test('통행증 없음 · 모양이 아님 → 401 pass_missing (발급처에도 가지 않는다)', async () => {
    const before = issuer.calls().length;
    await sweep('통행증 없음', () => null, 'pass_missing');
    for (const token of ['ORACLE22', 'mk1.123.abc', `mk1.${Date.now() + HOUR}.${'g'.repeat(64)}`, `${server.pass}x`, 'undefined', 'null', 'x'.repeat(4000)]) {
      await sweep(`모양이 아님(${token.slice(0, 10)})`, () => token, 'pass_missing');
    }
    assert.equal(issuer.calls().length, before);
  });

  await t.test('지난 통행증 → 401 pass_expired (발급처에 가지 않는다)', async () => {
    const before = issuer.calls().length;
    await sweep('방금 지남', () => server.mintPass({ expInMs: -1000 }), 'pass_expired');
    await sweep('13시간 전에 지남', () => server.mintPass({ expInMs: -13 * HOUR }), 'pass_expired');
    assert.equal(issuer.calls().length, before);
  });

  await t.test('발급처가 401(표식)로 거절 → 401 pass_invalid', async () => {
    const wrong = await sweep('서명이 틀림', () => server.mintPass({ key: 'wrong' }), 'pass_invalid');
    for (const token of wrong) assert.equal(issuer.callsFor(token).length, 1);
    await issuer.setMode('refuse-all');
    await sweep('발급처가 이제 거절', () => server.mintPass(), 'pass_invalid');
    await issuer.setMode('ok');
  });

  const unavailable = [
    ['error500', '발급처 5xx'], ['not-configured', '발급처에 비밀 값 없음(503)'], ['hang', '발급처가 답하지 않음(시간 초과)'],
    ['no-ok', '200 인데 ok:true 가 없음'], ['wrong-expires', '200 인데 expiresAt 이 다름'], ['wrong-app', '200 인데 app 이 다름'],
    ['redirect', '다른 주소로 넘김'], ['html', '200 HTML'], ['unmarked-401', '표식 없는 401'], ['not-found', '404'], ['down', '연결 거절'],
  ];
  for (const [mode, label] of unavailable) {
    await t.test(`${label} → 503 auth_unavailable`, async () => {
      await issuer.setMode(mode);
      const tokens = await sweep(label, () => server.mintPass(), 'auth_unavailable');
      // 「확인 못 함」은 기억하지 않는다: 발급처가 돌아오면 같은 통행증이 통과한다
      await issuer.setMode('ok');
      const r = await server.request('GET', NO_CLI, { token: tokens[0], ip: server.nextIp() });
      assert.equal(r.status, 200, `${label} 뒤: ${r.text}`);
    });
  }

  assert.equal(server.allCliCalls().length, boot, '이 시험 동안 CLI 가 떴어요');
  assert.equal(server.logText().includes(server.pass), false, '통행증이 로그에 남았어요');
});

/* ---------- T2 ---------- */
test('T2: 통행증이 틀린 요청이 100MB 를 보내겠다고 해도 바로 401 — 본문은 쌓지 않고 버린다', { timeout: 120000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  assert.equal((await server.request('GET', NO_CLI)).status, 200);
  server.resetCalls();
  const issuerCalls = server.issuer.calls().length;
  const TOTAL = 100_000_000;
  const chunk = Buffer.alloc(65536, 0x20);
  const head = (token) => rawHead({ method: 'POST', target: '/generate', headers: [
    ['Host', `127.0.0.1:${server.port}`], ['Origin', server.origin], ...(token ? [['X-Helper-Token', token]] : []), ['Content-Type', 'application/json'], ['Content-Length', String(TOTAL)],
  ] });

  // 재는 도구가 듣는가: 시험이 64MB 를 잡으면 그만큼 보인다
  const idle = liveMemoryMb();
  let ballast = Buffer.alloc(64 * 1048576, 1);
  const loaded = liveMemoryMb();
  assert.ok(loaded - idle >= 50, `메모리 재기가 버퍼를 보지 못해요: ${idle} → ${loaded}MB (${ballast.length})`);
  ballast = null;

  const before = liveMemoryMb();
  const conn = rawOpen(server.port);
  t.after(() => conn.destroy());
  await conn.write(head('ORACLE22'));
  for (let n = 0; n < 16; n += 1) await conn.write(chunk);   // 1MB 만 보낸 채로
  const answer = await soon(conn.response, '401 답');
  assertRefusal(answer, 'pass_missing', { cors: server.origin });
  assert.ok(answer.ms < 4000, `본문을 기다리지 않고 바로 답해야 해요: ${answer.ms}ms`);
  assert.equal(String(answer.headers.connection).toLowerCase(), 'close');

  // 나머지 99MB 를 보낸다. 서버는 받는 대로 버려야 한다 — 올리는 동안 메모리가 늘지 않는다
  let sent = 16 * chunk.length;
  let peak = before;
  let nextSample = 20_000_000;
  let accepted = true;
  // 서버가 읽지 않고 세워 두면 여기서 멈춘다 → 기한을 둔다
  await soon((async () => {
    while (sent < TOTAL && accepted) {
      const size = Math.min(chunk.length, TOTAL - sent);
      accepted = await conn.write(size === chunk.length ? chunk : chunk.subarray(0, size));
      sent += size;
      if (sent >= nextSample) { peak = Math.max(peak, liveMemoryMb()); nextSample += 20_000_000; }
    }
  })(), '남은 99MB 를 서버가 받아서 버린다', 20_000);
  assert.ok(accepted && sent === TOTAL, `올리는 도중에 연결이 끊겼어요 (${sent}바이트에서)`);
  await soon(conn.closed, '본문이 끝난 뒤 서버가 연결을 닫는다');
  const after = liveMemoryMb();
  assert.ok(peak - before < 40, `올리는 동안 메모리가 늘었어요: ${before} → ${peak}MB`);
  assert.ok(after - before < 30, `끝난 뒤에도 메모리가 남았어요: ${before} → ${after}MB`);

  // 통행증 없음 · 지난 통행증 · 서명이 틀린 통행증(발급처에 물어본 뒤)도 본문을 기다리지 않고 바로 401
  const variants = [[null, 'pass_missing'], [server.mintPass({ expInMs: -1000 }), 'pass_expired'], [server.mintPass({ key: 'wrong' }), 'pass_invalid']];
  for (const [token, code] of variants) {
    const other = rawOpen(server.port);
    try {
      await other.write(head(token));
      await other.write(chunk);
      const r = await soon(other.response, `${code} 답`);
      assertRefusal(r, code, { where: code, cors: server.origin });
      assert.ok(r.ms < 4000, `${code}: ${r.ms}ms`);
      assert.equal(String(r.headers.connection).toLowerCase(), 'close', code);
    } finally {
      other.destroy();
    }
  }
  assert.equal(server.issuer.calls().length, issuerCalls + 1, '발급처에는 서명이 틀린 통행증 한 번만 간다');
  assert.deepEqual(server.cliCommands(), [], 'CLI 를 띄웠어요');
});

/* ---------- 본문을 읽지 않고 거절하기 ---------- */
// 머리말과 본문 64KB 만 보내고 답을 받는다 → { conn, answer }
async function sendHeadOnly(server, { method = 'POST', target = '/generate', origin = server.origin, token = server.pass, declared, chunked = false }) {
  const conn = rawOpen(server.port);
  const headers = [['Host', `127.0.0.1:${server.port}`]];
  if (origin) headers.push(['Origin', origin]);
  if (token) headers.push(['X-Helper-Token', token]);
  headers.push(['Content-Type', 'application/json'], chunked ? ['Transfer-Encoding', 'chunked'] : ['Content-Length', String(declared)]);
  await conn.write(rawHead({ method, target, headers }));
  const first = Buffer.alloc(65536, 0x20);
  await conn.write(chunked ? Buffer.concat([Buffer.from('10000\r\n'), first, Buffer.from('\r\n')]) : first);
  try {
    return { conn, answer: await soon(conn.response, `${method} ${target} 의 답`) };
  } catch (e) {
    conn.destroy();
    throw e;
  }
}
// 남은 본문을 끝까지 보낸다 → 서버가 끝까지 받아 주었는가
async function finishBody(conn, { declared, chunked = false }) {
  const piece = Buffer.alloc(65536, 0x20);
  let accepted = true;
  if (chunked) {
    for (let n = 0; n < 40 && accepted; n += 1) accepted = await conn.write(Buffer.concat([Buffer.from('10000\r\n'), piece, Buffer.from('\r\n')]));
    if (accepted) accepted = await conn.write('0\r\n\r\n');
    return accepted;
  }
  for (let sent = piece.length; sent < declared && accepted;) {
    const size = Math.min(piece.length, declared - sent);
    accepted = await conn.write(size === piece.length ? piece : piece.subarray(0, size));
    sent += size;
  }
  return accepted;
}

test('본문을 읽지 않고 거절(spec 4.1): 답을 먼저 보내고(Connection: close) 남은 본문은 버린 뒤 연결을 닫는다', { timeout: 120000 }, async (t) => {
  const [ready, cold, paused, full] = await Promise.all([startServer({ timing: { issuerTimeoutMs: 1000 } }), startServer({ start: false }), startServer({ paused: true }), startServer({ limits: { videos: 0, boards: 0 } })]);
  t.after(() => Promise.all([ready.close(), cold.close(), paused.close(), full.close()]));
  for (const server of [ready, paused, full]) {
    assert.equal((await server.request('GET', NO_CLI)).status, 200);
    server.resetCalls();
  }
  const DECLARED = 5_000_000;
  const cases = [
    ['1 경로: 겹친 빗금', ready, { target: '//generate' }, 'not_found'],
    ['2 출처: 남의 출처', ready, { origin: 'https://evil.example' }, 'origin'],
    ['2 출처: 없음', ready, { origin: null }, 'origin'],
    ['3 경로표: 없는 경로', ready, { target: '/nope' }, 'not_found'],
    ['3 경로표: PC 전용 경로', ready, { target: '/relogin' }, 'local_only_account'],
    ['3 경로표: PC 전용 경로(통행증 없음)', ready, { target: '/pair-confirm', token: null }, 'local_only_pair'],
    ['5 통행증: 없음', ready, { token: null }, 'pass_missing'],
    ['5 통행증: 없음 (길이를 모르는 본문)', ready, { token: null, chunked: true }, 'pass_missing'],
    ['5 통행증: 지남', ready, { token: ready.mintPass({ expInMs: -1000 }) }, 'pass_expired'],
    ['5 통행증: 서명이 틀림', ready, { token: ready.mintPass({ key: 'wrong' }) }, 'pass_invalid'],
    ['5 통행증: 콘티 만들기', ready, { target: '/storyboard', token: 'ORACLE22' }, 'pass_missing'],
    ['6 준비 상태: 켜지는 중', cold, {}, 'not_ready'],
    ['6 준비 상태: 멈춤', paused, {}, 'paused'],
    ['6 준비 상태: 멈춤 (콘티)', paused, { target: '/storyboard' }, 'paused'],
    ['429 미리 확인: 오늘 영상 수를 다 씀', full, {}, 'limit_video', { limit: 0 }],
    ['429 미리 확인: 오늘 콘티 수를 다 씀', full, { target: '/storyboard' }, 'limit_board', { limit: 0 }],
  ];
  for (const [label, server, options, code, vars] of cases) {
    await t.test(label, async () => {
      const { conn, answer } = await sendHeadOnly(server, { declared: DECLARED, ...options });
      try {
        const allowed = options.origin === undefined;
        assertRefusal(answer, code, { where: label, vars, cors: allowed ? server.origin : false });
        assert.ok(answer.ms < 4000, `본문을 기다리지 않고 바로 답해야 해요: ${answer.ms}ms`);
        if (label.startsWith('1 ')) return;   // spec 의 「Connection: close → 버리기 → 닫기」는 2~6단계와 413/429 에 대해 적혀 있다. 1단계는 바로 답하는 것만 본다
        assert.equal(String(answer.headers.connection).toLowerCase(), 'close', '답에 Connection: close');
        const accepted = await soon(finishBody(conn, { declared: DECLARED, chunked: options.chunked }), '남은 본문을 서버가 받아서 버린다', 10_000);
        assert.ok(accepted, '15초가 되기 전에는 남은 본문을 끝까지 받아서 버려야 한다 (도중에 끊으면 손님은 답을 못 본다)');
        await soon(conn.closed, '본문이 끝난 뒤 서버가 연결을 닫는다');
      } finally {
        conn.destroy();
      }
    });
  }

  await t.test('5 통행증: 발급처가 죽어 있음 → 503 도 본문을 기다리지 않는다', async () => {
    await ready.issuer.setMode('down');
    const { conn, answer } = await sendHeadOnly(ready, { declared: DECLARED, token: ready.mintPass() });
    try {
      assertRefusal(answer, 'auth_unavailable', { cors: ready.origin });
      assert.equal(String(answer.headers.connection).toLowerCase(), 'close');
      assert.ok(await finishBody(conn, { declared: DECLARED }));
      await soon(conn.closed, '연결 닫힘');
    } finally {
      conn.destroy();
      await ready.issuer.setMode('ok');
    }
  });

  await t.test('413 미리 확인: Content-Length 가 한도를 넘으면 맞는 통행증이어도 읽지 않고 413', async () => {
    const tooBig = [
      ['/generate', MAX_GEN_BODY + 1, '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진·영상은 하나씩 먼저 올려요.'],
      ['/generate', 500_000_000, '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진·영상은 하나씩 먼저 올려요.'],
      ['/storyboard', MAX_BOARD_BODY + 1, '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진은 하나씩 먼저 올려요.'],
    ];
    for (const [target, declared, text] of tooBig) {
      const { conn, answer } = await sendHeadOnly(ready, { target, declared });
      try {
        assert.equal(answer.status, 413, `${target} ${declared}: ${answer.text}`);
        assert.deepEqual(answer.json, { error: text, code: 'bad_input' });
        assert.ok(answer.ms < 4000, `${answer.ms}ms`);
        assert.equal(String(answer.headers.connection).toLowerCase(), 'close');
        assertCors(answer, ready.origin, target);
        assertJsonHeaders(answer, target);
      } finally {
        conn.destroy();   // 126MB 를 실제로 올리지는 않는다
      }
    }
  });

  for (const server of [ready, paused, full]) assert.equal(server.cliCommands().filter((name) => name.startsWith('generate')).length, 0, '거절한 요청이 CLI 를 띄웠어요');
  assert.deepEqual(cold.allCliCalls(), []);
});

/* ---------- 통행증 확인을 기다리는 사이에 떠난 손님은 큰 본문 자리를 잡지 않는다 ---------- */
test('통행증 확인이 느린 사이에 끊긴 큰 요청 둘: 큰 본문 자리를 붙들지 않는다 → 바로 뒤의 진짜 큰 만들기는 200 (spec 7.1)', { timeout: 60000 }, async (t) => {
  // 통행증 확인 1.2초 · 큰 본문 자리 기다림 1초 · 본문이 멈춘 채 5초면 끊는다
  const server = await startServer({ timing: { bodyIdleMs: 5000, largeBodyWaitMs: 1000 } });
  t.after(() => server.close());
  assert.equal((await server.request('GET', '/account')).status, 200);   // 기본 통행증(server.pass)은 미리 확인해 둔다
  await server.issuer.setMode('slow', { slowMs: 1200 });
  const MB = 1024 * 1024;
  // 끊기 전에 보낸 본문: 없음 / 32KB (대조 — 본문이 소켓에 걸려 있으면 서버는 읽기를 시작한 뒤에야 끊긴 것을 알아챈다.
  // 그때는 읽는 동안의 'close' 가 자리를 돌려준다. 둘 다 바로 뒤의 큰 만들기를 막으면 안 된다)
  for (const [label, sent] of [['본문 없이', ''], ['32KB 를 보낸 뒤', 'x'.repeat(32 * 1024)]]) {
    server.resetCalls();
    const leavers = [0, 1].map(() => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 300);   // 통행증 확인(1.2초)이 끝나기 전에 떠난다
      const done = server.request('POST', '/generate', {
        token: server.mintPass(), ip: server.nextIp(), rawBody: sent,
        headers: { 'content-type': 'application/json', 'content-length': '2000000' }, end: false, signal: ctrl.signal, timeoutMs: 10000,
      }).then((r) => r, (e) => e).finally(() => clearTimeout(timer));
      return done;
    });
    for (const result of await Promise.all(leavers)) assert.equal(result.name, 'AbortError', `${label}: ${result.status} ${result.text}`);
    await new Promise((resolve) => { setTimeout(resolve, 1500); });   // 떠난 요청들의 통행증 확인이 끝나 본문 읽기에 닿을 때까지
    const prompt = `큰 본문 자리 — ${label} 끊긴 요청 뒤`;
    const big = await server.request('POST', '/generate', { body: { ...VIDEO.body, prompt, padding: 'x'.repeat(2 * MB) }, timeoutMs: 20000 });
    assert.equal(big.status, 200, `${label}: 떠난 요청이 큰 본문 자리를 붙들고 있어요 → ${big.status} ${big.text}`);
    await server.idle();
    assert.equal(server.cliCommands().filter((name) => name === 'generate create').length, 1, `${label}: 만들기는 진짜 요청 하나뿐`);
  }
});

/* ---------- T8 ---------- */
test('T8: PC 전용 경로와 그 변형 — 맞는 통행증이어도 501/404, 발급처에도 CLI 에도 닿지 않는다', { timeout: 90000 }, async (t) => {
  const states = [['준비 됨', {}], ['켜지기 전', { start: false }], ['로그인 없음', { login: 'none' }], ['볼륨 없음', { volume: 'missing' }], ['멈춤', { paused: true }]];
  const servers = await Promise.all(states.map(([, options]) => startServer(options)));
  t.after(() => Promise.all(servers.map((server) => server.close())));   // close() 가 금지 명령(auth login · auth logout · workspace set)이 없었는지도 본다
  for (const [index, server] of servers.entries()) {
    const label = states[index][0];
    server.resetCalls();
    server.issuer.resetCalls();
    const fresh = server.mintPass();   // 서버가 한 번도 보지 못한 맞는 통행증 — 501 이 통행증 확인보다 먼저라면 발급처에 갈 일이 없다
    for (const [target, code] of LOCAL_ONLY_ROUTES) {
      for (const variant of [target, `${target}/`, `${target}?x=1`]) {
        for (const token of [fresh, null, 'ORACLE22', server.mintPass({ expInMs: -1000 })]) {
          const r = await server.request('POST', variant, { token, body: { account: 'main', code: 'ORACLE22' } });
          assertRefusal(r, code, { where: `${label}: POST ${variant}`, cors: server.origin });
        }
      }
      for (const variant of [`/${target}`, target.toUpperCase(), target.replace(/^\/(.)/, (_, first) => `/${first.toUpperCase()}`)]) {
        assertRefusal(await raw(server, 'POST', variant, { token: fresh }), 'not_found', { where: `${label}: POST ${variant}`, cors: server.origin });
      }
      // 끝에 빗금 둘: spec 4.1-1 을 어느 순서로 읽느냐에 따라 404 이거나 501 — 어느 쪽이든 통행증은 보지 않는다 (아래의 발급처 · CLI 확인)
      const doubled = await raw(server, 'POST', `${target}//`, { token: fresh });
      assertRefusal(doubled, doubled.status === 404 ? 'not_found' : code, { where: `${label}: POST ${target}//`, cors: server.origin });
      for (const method of ['GET', 'PUT', 'DELETE']) {
        assertRefusal(await server.request(method, target, { token: fresh }), 'not_found', { where: `${label}: ${method} ${target}`, cors: server.origin });
      }
    }
    assert.equal(server.issuer.calls().length, 0, `${label}: PC 전용 경로 때문에 발급처에 물었어요`);
    assert.deepEqual(server.cliCommands(), [], `${label}: CLI 를 띄웠어요`);
  }
  // 발급처가 죽어 있어도 501 은 그대로다 (통행증을 보지 않으니까)
  const [ready] = servers;
  await ready.issuer.setMode('down');
  assertRefusal(await ready.request('POST', '/relogin', { token: ready.mintPass(), body: {} }), 'local_only_account', { cors: ready.origin });
  assertRefusal(await ready.request('POST', '/unpair', { token: ready.mintPass(), body: {} }), 'local_only_pair', { cors: ready.origin });
  await ready.issuer.setMode('ok');
  // 문장: 서버에서는 뜻이 없는 일임을 알려 준다 — PC 의 낱말을 쓰지 않는다
  for (const code of ['local_only_pair', 'local_only_account']) assertNoBannedWord(SPEC_MESSAGES[code][2], code);
});

/* ---------- T13 · 401 은 통행증 문제에만 ---------- */
// problems: 그 상태에서 /health 가 적을 문제 코드 (spec 6.5 의 순서). loose: 문제가 겹친 상태 — 첫 문제와 순서만 본다 (뒤의 것까지 다 적을지는 spec 에 없다)
// phase: app.phase() — 「멈춤」은 로그인 상태가 아니라서 ready 인지 degraded 인지 spec 에 없다 (둘 다 받는다)
const STATES = [
  { name: '준비 됨', options: {}, problems: [], phase: 'ready', cli: true },
  { name: '켜지기 전', options: { start: false }, problems: ['not_ready'], phase: 'starting' },
  { name: '로그인 없음', options: { login: 'none' }, problems: ['hf_login'], phase: 'degraded' },
  { name: '멈춤', options: { paused: true }, problems: ['paused'], phase: ['ready', 'degraded'], cli: true },
  { name: '볼륨 없음', options: { volume: 'missing' }, problems: ['no_volume'], phase: 'degraded' },
  { name: '상태 파일 깨짐', options: { state: '{ broken', stateBak: 'broken too' }, problems: ['state'], phase: 'degraded' },
  { name: '설정 문제', options: { problems: ['config'] }, problems: ['config'], phase: 'degraded' },
  { name: '프로그램 없음', options: { cli: { command: '' } }, problems: ['program_missing'], phase: 'degraded', cli: false },
  { name: '설정 문제 + 프로그램 없음', options: { problems: ['config'], cli: { command: '' } }, problems: ['config', 'program_missing'], loose: true, phase: 'degraded' },
  { name: '다른 계정', options: { account: 'someone-else@example.com' }, problems: ['hf_account'], phase: 'degraded' },
  { name: '작업공간 여럿', options: { scenario: { 'workspace list': { out: TWO_WORKSPACES } } }, problems: ['hf_workspace'], phase: 'degraded' },
  { name: 'Higgsfield 연결 안 됨', options: { scenario: { 'workspace list': { code: 2, err: 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login\n' } } }, problems: ['hf_unreachable'], phase: 'degraded' },
  { name: '로그인 없음 + 멈춤', options: { login: 'none', paused: true }, problems: ['hf_login', 'paused'], loose: true, phase: 'degraded' },
  { name: '켜지기 전 + 멈춤', options: { start: false, paused: true }, problems: ['not_ready', 'paused'], loose: true, phase: 'starting' },
];

// /health 답 하나가 spec 4.2 대로인가
function assertHealth(r, server, { problems, loose = false, auth, where }) {
  assert.equal(r.status, 200, `${where}: ${r.text}`);
  assertJsonHeaders(r, where);
  assert.equal(r.headers['retry-after'], undefined, where);
  const body = r.json;
  assert.deepEqual(Object.keys(body).sort(), auth === 'ok' ? [...HEALTH_KEYS, 'expiresAt'].sort() : HEALTH_KEYS, `${where}: 적어 둔 열쇠만 (spec 4.2)`);
  assert.equal(body.ok, true, where);
  assert.equal(body.app, 'seedance-hf-helper', where);
  assert.equal(body.server, true, where);
  assert.equal(body.version, 6, where);
  assert.deepEqual(body.features, ['video', 'board', 'board-ref', 'song-ref', 'user-accounts', 'credits', 'happy-wan', 'ref-video', 'upload', 'ref-audio', 'board-quality', 'muse-video', 'ref-all', 'kling-video'], where);
  assert.equal(typeof body.cli, 'boolean', where);
  assert.ok(Array.isArray(body.problems), `${where}: problems 는 코드 목록`);
  if (problems && loose) {
    assert.equal(body.problems[0], problems[0], `${where}: 첫 문제`);
    assert.deepEqual(body.problems, problems.filter((code) => body.problems.includes(code)), `${where}: 문제의 순서 (spec 6.5)`);
  } else if (problems) {
    assert.deepEqual(body.problems, problems, where);
  }
  for (const code of body.problems) assert.ok(Object.hasOwn(SPEC_MESSAGES, code), `${where}: 목록에 없는 코드 ${code}`);
  assert.equal(body.ready, body.problems.length === 0, where);
  assert.equal(body.notice, body.problems.length ? SPEC_MESSAGES[body.problems[0]][2] : '', where);
  assertNoBannedWord(body.notice, where);
  assert.ok(HEALTH_AUTH_VALUES.includes(body.auth), `${where}: auth=${body.auth}`);
  if (auth) assert.equal(body.auth, auth, where);
  assert.equal(body.paired, body.auth === 'ok', where);
  assert.equal(typeof body.serverTime, 'number', where);
  assert.ok(Math.abs(body.serverTime - server.clock.now()) < 10_000, `${where}: serverTime 은 넘겨준 시계의 지금`);
}

test('T13 · 401: 만들 수 있는 모든 상태에서 /health 는 200 · 적어 둔 열쇠만 · CLI 를 띄우지 않고, 401 은 통행증 문제에만 나온다', { timeout: 120000 }, async (t) => {
  const servers = await Promise.all(STATES.map((state) => startServer(state.options)));
  t.after(() => Promise.all(servers.map((server) => server.close())));
  for (const [index, state] of STATES.entries()) {
    const server = servers[index];
    await t.test(state.name, async () => {
      assert.ok([state.phase].flat().includes(server.app.phase()), `phase() = ${server.app.phase()}`);
      server.resetCalls();
      const expected = { problems: state.problems, loose: state.loose };
      // 출처도 통행증도 없는 상태 확인 (플랫폼이 보내는 모양)
      const bare = await server.request('GET', '/health', { token: null, origin: null });
      assertHealth(bare, server, { ...expected, auth: 'none', where: `${state.name} /health` });
      assertNoCors(bare, state.name);
      if (state.cli !== undefined) assert.equal(bare.json.cli, state.cli, 'cli');
      // 메이커가 보내는 모양: 허용한 출처 + 통행증
      const paired = await server.request('GET', '/health');
      assertHealth(paired, server, { ...expected, auth: 'ok', where: `${state.name} /health + 통행증` });
      assert.equal(paired.json.expiresAt, passExp(server.pass));
      assertCors(paired, server.origin, state.name);
      const wrong = await server.request('GET', '/health', { token: server.mintPass({ key: 'wrong' }) });
      assertHealth(wrong, server, { ...expected, auth: 'invalid', where: `${state.name} /health + 틀린 통행증` });
      const old = await server.request('GET', '/health', { token: server.mintPass({ expInMs: -1000 }) });
      assertHealth(old, server, { ...expected, auth: 'expired', where: `${state.name} /health + 지난 통행증` });
      const junk = await server.request('GET', '/health', { token: 'ORACLE22' });
      assertHealth(junk, server, { ...expected, auth: 'none', where: `${state.name} /health + 통행증 모양이 아닌 글` });
      assert.deepEqual(server.cliCommands(), [], '/health 가 CLI 를 띄웠어요');

      // 401 은 통행증 문제에만: 통행증이 없으면 어느 상태든 401, 맞는 통행증이면 어느 상태든 401 이 아니다
      const blocking = state.problems.filter((code) => code !== 'paused');
      for (const route of GATED_ROUTES) {
        const where = `${state.name}: ${route.method} ${route.path}`;
        assertRefusal(await server.request(route.method, route.path, { token: null, body: route.body }), 'pass_missing', { where, cors: server.origin });
        const r = await server.request(route.method, route.path, { body: route.body });
        assert.notEqual(r.status, 401, `${where} — 맞는 통행증인데 401: ${r.text}`);
        assertJsonHeaders(r, where);
        if (route.path === '/diag') assert.equal(r.status, 200, `${where}: ${r.text}`);
        else if (blocking.length) assertRefusal(r, blocking[0], { where, cors: server.origin });
        else if (route.create && state.problems.includes('paused')) assertRefusal(r, 'paused', { where, cors: server.origin });
        else assert.ok(r.status < 500, `${where}: ${r.status} ${r.text.slice(0, 200)}`);
        if (r.json && typeof r.json.error === 'string') assertNoBannedWord(r.json.error, where);
      }
      for (const [target, code] of LOCAL_ONLY_ROUTES) assertRefusal(await server.request('POST', target, { body: {} }), code, { where: `${state.name}: POST ${target}`, cors: server.origin });
      assertRefusal(await server.request('GET', '/nope'), 'not_found', { where: state.name, cors: server.origin });
      if (blocking.length || state.problems.includes('paused')) {
        assert.equal(server.cliCommands().filter((name) => name === 'generate create').length, 0, '막힌 상태에서 만들기를 띄웠어요');
      }
    });
  }
});

test('T13: /health — 켜지는 도중 · 끄는 중 · 발급처가 죽었거나 답이 없을 때 · 가짜를 받는 발급처일 때도 200', { timeout: 120000 }, async (t) => {
  await t.test('켜지는 도중(첫 확인이 아직 안 끝남): not_ready → 끝나면 ready', async () => {
    const server = await startServer({ start: false, scenario: { '--version': { delayMs: 1500 } } });   // 느린 기계에서도 「도중」을 볼 수 있게 넉넉히
    t.after(() => server.close());
    const booting = server.start();
    const during = await server.request('GET', '/health', { token: null, origin: null });
    assertHealth(during, server, { problems: ['not_ready'], auth: 'none', where: '켜지는 도중' });
    assert.equal(server.app.phase(), 'starting');
    assertRefusal(await server.request('GET', '/list'), 'not_ready', { cors: server.origin });
    await booting;
    assertHealth(await server.request('GET', '/health', { token: null, origin: null }), server, { problems: [], auth: 'none', where: '켜진 뒤' });
  });

  await t.test('끄는 중: draining — 만들기는 503 draining, /health 는 200', async () => {
    const server = await startServer();
    t.after(() => server.close());
    assert.equal((await server.request('GET', NO_CLI)).status, 200);
    await server.app.stop({ drainMs: 0 });   // http 서버는 그대로 듣는다
    server.resetCalls();
    assert.equal(server.app.phase(), 'draining');
    assertHealth(await server.request('GET', '/health', { token: null, origin: null }), server, { problems: ['draining'], auth: 'none', where: '끄는 중' });
    assertHealth(await server.request('GET', '/health'), server, { problems: ['draining'], auth: 'ok', where: '끄는 중 + 통행증' });
    for (const route of [VIDEO, BOARD]) {
      assertRefusal(await server.request(route.method, route.path, { body: route.body }), 'draining', { where: route.path, cors: server.origin });
      assertRefusal(await server.request(route.method, route.path, { token: null, body: route.body }), 'pass_missing', { where: route.path, cors: server.origin });
    }
    assertRefusal(await server.request('POST', '/relogin', { body: {} }), 'local_only_account', { cors: server.origin });
    assert.notEqual((await server.request('GET', '/list')).status, 401);
    assert.deepEqual(server.cliCommands(), [], '끄는 중에 CLI 를 띄웠어요');
  });

  await t.test('발급처가 죽었거나 답이 없어도 200 — 통행증이 있으면 한 번만(기한 안에서) 기다린다', async () => {
    const server = await startServer({ timing: { issuerTimeoutMs: 1000 } });
    t.after(() => server.close());
    const { issuer } = server;
    // 먼저 한 번 통과시켜 발급처 자체 점검까지 끝낸다 — 여기서 보는 것은 「통행증 하나를 확인하지 못함」이다
    assert.equal((await server.request('GET', NO_CLI)).status, 200);
    server.resetCalls();
    await issuer.setMode('down');
    issuer.resetCalls();
    assertHealth(await server.request('GET', '/health', { token: null, origin: null }), server, { problems: [], auth: 'none', where: '발급처 죽음 · 통행증 없음' });
    assertHealth(await server.request('GET', '/health', { token: 'ORACLE22' }), server, { problems: [], auth: 'none', where: '발급처 죽음 · 통행증 모양이 아님' });
    assertHealth(await server.request('GET', '/health'), server, { problems: [], auth: 'ok', where: '발급처 죽음 · 방금 확인한 통행증(10분 안)' });
    assertHealth(await server.request('GET', '/health', { token: server.mintPass(), ip: server.nextIp() }), server, { problems: [], auth: 'unavailable', where: '발급처 죽음 · 처음 보는 통행증' });
    await issuer.setMode('hang');
    const waited = await server.request('GET', '/health', { token: server.mintPass(), ip: server.nextIp() });
    assertHealth(waited, server, { problems: [], auth: 'unavailable', where: '발급처가 답하지 않음' });
    assert.ok(waited.ms < 4000, `기한(1초) 안에서만 기다린다: ${waited.ms}ms`);
    // 발급처는 답하지 않는 상태(hang)다 — 기다렸다면 기한(1초)을 넘는다. 바쁠 때의 느림을 봐주되 그 기한 아래로 잰다
    assert.ok((await server.request('GET', '/health', { token: null, origin: null })).ms < 900, '통행증이 없으면 발급처를 기다리지 않는다');
    for (const mode of ['error500', 'html', 'redirect', 'not-found', 'unmarked-401', 'not-configured', 'no-ok', 'wrong-app', 'wrong-expires']) {
      await issuer.setMode(mode);
      assertHealth(await server.request('GET', '/health', { token: server.mintPass(), ip: server.nextIp() }), server, { problems: [], auth: 'unavailable', where: `발급처 ${mode}` });
    }
    await issuer.setMode('ok');
    assertHealth(await server.request('GET', '/health', { token: server.mintPass(), ip: server.nextIp() }), server, { problems: [], auth: 'ok', where: '발급처가 돌아옴' });
    assert.deepEqual(server.cliCommands(), [], '/health 가 CLI 를 띄웠어요');
  });

  await t.test('켠 뒤로 발급처에 한 번도 닿지 못함(자체 점검도 못 함): /health 는 200 · 통행증 뒤 경로는 503 — 돌아오면 바로 풀린다', async () => {
    const server = await startServer({ timing: { issuerTimeoutMs: 1000 } });
    t.after(() => server.close());
    await server.issuer.setMode('down');
    server.resetCalls();
    assertHealth(await server.request('GET', '/health', { token: null, origin: null }), server, { problems: [], auth: 'none', where: '처음부터 죽음 · 통행증 없음' });
    assertHealth(await server.request('GET', '/health'), server, { problems: [], auth: 'unavailable', where: '처음부터 죽음 · 통행증 있음' });
    for (const route of GATED_ROUTES) {
      assertRefusal(await server.request(route.method, route.path, { body: route.body, ip: server.nextIp() }), 'auth_unavailable', { where: `${route.method} ${route.path}`, cors: server.origin });
      assertRefusal(await server.request(route.method, route.path, { token: null, body: route.body }), 'pass_missing', { where: `${route.method} ${route.path}`, cors: server.origin });
    }
    assert.deepEqual(server.cliCommands(), [], '통행증을 확인하지 못했는데 CLI 를 띄웠어요');
    await server.issuer.setMode('ok');
    assertHealth(await server.request('GET', '/health', { ip: server.nextIp() }), server, { problems: [], auth: 'ok', where: '발급처가 돌아옴' });
    assert.equal((await server.request('GET', NO_CLI, { ip: server.nextIp() })).status, 200);
  });

  await t.test('켠 뒤로 발급처가 무엇에든 200 HTML 만 준다: /health 는 200 · 어떤 통행증도 통과하지 못한다', async () => {
    const server = await startServer({ timing: { issuerTimeoutMs: 1000 } });
    t.after(() => server.close());
    await server.issuer.setMode('html');
    server.resetCalls();
    const health = await server.request('GET', '/health');
    assertHealth(health, server, { where: '200 HTML · 통행증 있음' });
    assert.notEqual(health.json.auth, 'ok');
    assertHealth(await server.request('GET', '/health', { token: null, origin: null }), server, { auth: 'none', where: '200 HTML · 통행증 없음' });
    for (const route of GATED_ROUTES) {
      const r = await server.request(route.method, route.path, { body: route.body, ip: server.nextIp() });
      // spec 5 는 「가짜 통행증에 200」이면 unsafe 라고만 한다 (본문이 JSON 이 아닐 때는 적혀 있지 않다) → 둘 다 받아들인다
      assert.ok(['auth_unsafe', 'auth_unavailable'].includes(r.json && r.json.code), `${route.method} ${route.path}: ${r.status} ${r.text}`);
      assertRefusal(r, r.json.code, { where: `${route.method} ${route.path}`, cors: server.origin });
    }
    assert.deepEqual(server.cliCommands(), [], '통행증을 확인하지 못했는데 CLI 를 띄웠어요');
  });

  await t.test('가짜 통행증을 받는 발급처: auth_unsafe 가 problems 에 있고 ready 는 false', async () => {
    const server = await startServer();
    t.after(() => server.close());
    await server.issuer.setMode('accepts-everything');
    const forged = server.mintPass({ key: 'wrong' });
    const first = await server.request('GET', '/health', { token: forged });
    assertHealth(first, server, { where: '가짜를 받는 발급처 · 첫 요청' });   // auth 는 적어 둔 다섯 값 가운데 하나다 (「unsafe」라는 값은 없다)
    assert.notEqual(first.json.auth, 'ok');
    assert.equal(Object.hasOwn(first.json, 'expiresAt'), false);
    const after = await server.request('GET', '/health', { token: null, origin: null });
    assertHealth(after, server, { problems: ['auth_unsafe'], auth: 'none', where: 'unsafe' });
    // unsafe 인 동안: 가짜 통행증이든 진짜 통행증이든 paired 가 아니고, auth 값은 여전히 적어 둔 값 안에 있다
    for (const token of [forged, server.pass, server.mintPass()]) {
      const again = await server.request('GET', '/health', { token, ip: server.nextIp() });
      assertHealth(again, server, { problems: ['auth_unsafe'], where: 'unsafe · 통행증 있음' });
      assert.notEqual(again.json.auth, 'ok');
      assert.equal(again.json.paired, false);
    }
    assertRefusal(await server.request('GET', '/list', { token: forged }), 'auth_unsafe', { cors: server.origin });
  });

  await t.test('쓰는 도중 로그인이 풀림(CLI 가 「not authenticated」): 503 hf_login 이지 401 이 아니다 · /health 는 200', async () => {
    const server = await startServer();
    t.after(() => server.close());
    server.setScenario({ '*': { code: 1, err: 'Error: not authenticated\nHint: Run: hf auth login\n' } });
    assertRefusal(await server.request('GET', '/cost?duration=7&aspect_ratio=9:16&resolution=720p'), 'hf_login', { cors: server.origin });
    assertHealth(await server.request('GET', '/health', { token: null, origin: null }), server, { problems: ['hf_login'], auth: 'none', where: '로그인이 풀린 뒤' });
    server.resetCalls();
    for (const route of GATED_ROUTES.filter((item) => item.path !== '/diag')) {
      assertRefusal(await server.request(route.method, route.path, { body: route.body }), 'hf_login', { where: `${route.method} ${route.path}`, cors: server.origin });
    }
    assert.deepEqual(server.cliCommands(), [], '로그인이 풀린 뒤에는 CLI 를 띄우지 않는다');
  });

  await t.test('serverTime · expiresAt 은 넘겨준 시계와 통행증을 따른다', async () => {
    const server = await startServer();
    t.after(() => server.close());
    const pass = server.mintPass({ expInMs: 3 * HOUR });
    const before = await server.request('GET', '/health', { token: pass });
    assert.equal(before.json.expiresAt, passExp(pass));
    server.clock.advance(2 * HOUR);
    const later = await server.request('GET', '/health', { token: pass, ip: server.nextIp() });
    assert.equal(later.status, 200);
    assert.ok(later.json.serverTime - before.json.serverTime >= 2 * HOUR, 'serverTime 이 시계를 따라 2시간 넘게 지났다');
    assert.ok(Math.abs(later.json.serverTime - server.clock.now()) < 10_000);
  });
});

/* ---------- 거절한 요청의 연결: 정해 둔 시간 뒤에 서버가 끊는다 ---------- */
// 운영 값은 15초(timing.rejectLingerMs)다. 진짜로 15초를 기다리지 않고, 같은 길을 1.5초로 줄여서 본다
// (값이 운영에서 15초인지는 config.test.mjs 의 SPEC_TIMING 이 지킨다)
test('본문을 끝내지 않는 손님: 답은 바로 보내고, 연결은 rejectLingerMs 뒤에 서버가 끊는다 (spec 4.1)', { timeout: 60000 }, async (t) => {
  const server = await startServer({ start: false, timing: { rejectLingerMs: 1500 } });   // 켜지 않은 서버 — CLI 는 한 번도 뜨지 않는다
  let conn = null;
  t.after(async () => { if (conn) conn.destroy(); await server.close(); });
  conn = rawOpen(server.port);
  // 통행증 없이 1MB 를 보내겠다고만 하고 본문은 끝내 보내지 않는다
  await conn.write(rawHead({ method: 'POST', target: '/generate', headers: [['Host', `127.0.0.1:${server.port}`], ['Origin', server.origin], ['Content-Type', 'application/json'], ['Content-Length', '1000000']] }));
  const answer = await conn.response;
  const answeredAt = performance.now();
  const closed = conn.closed.then(() => performance.now() - answeredAt);
  assertRefusal(answer, 'pass_missing', { cors: server.origin });
  assert.ok(answer.ms < 4000, `${answer.ms}ms`);
  assert.equal(String(answer.headers.connection).toLowerCase(), 'close');
  const after = await soon(closed, '서버가 연결을 끊는다', 25_000);
  assert.ok(after >= 1000 && after <= 8000, `1.5초쯤 뒤에 끊어야 해요: ${Math.round(after)}ms`);
  await waitFor(() => server.connections().every((item) => item.destroyed), { message: '서버 쪽 연결이 닫히지 않았어요' });
  assert.deepEqual(server.allCliCalls(), []);
});
