// 통행증 확인(spec 5) 시험.
//   앞쪽: auth.mjs 하나만 — 답을 손으로 정하는 가짜 발급처(fetch)와 손으로 옮기는 시계로, 규칙 하나하나를 본다
//   뒤쪽: 서버를 통째로 — 같은 규칙이 HTTP 답(401 · 503)으로 나오는지 (harness 의 가짜 발급처 · 가짜 CLI)
// 기대 값은 spec 5 의 글에서 옮겼다. 통행증은 전부 시험이 그 자리에서 만든 가짜다 (무작위 열쇠로 서명).
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAuth } from '../src/auth.mjs';
import { GATED_ROUTES, SPEC_MESSAGES, assertRefusal, collectLog, scriptedIssuer, sha256Hex } from './helpers/gate-util.mjs';
import { sleep, startServer, waitFor } from './helpers/harness.mjs';

const MIN = 60_000, HOUR = 3_600_000;
const MAX_AHEAD = 12 * HOUR + 5 * MIN;   // spec 5: 이보다 먼 만료는 진짜일 수 없다
const PASS_SHAPE = /^mk1\.(\d{10,16})\.([0-9a-f]{64})$/;
const T0 = 1_800_000_000_000;
const NO_CLI = '/storyboard/list';   // 만든 콘티가 없으면 CLI 를 부르지 않는 경로 — 통행증만 본다

// auth 하나 + 가짜 발급처 + 손으로 옮기는 시계
function setup({ rule, timing, authUrl } = {}) {
  let at = T0;
  const clock = { now: () => at, advance(ms) { at += ms; return at; } };
  const issuer = scriptedIssuer({ now: clock.now });
  if (rule) issuer.setRule(rule);
  const logged = collectLog();
  const auth = createAuth({ authUrl: authUrl === undefined ? issuer.authUrl : authUrl, fetchImpl: issuer.fetchImpl, now: clock.now, log: logged.log, ...(timing ? { timing } : {}) });
  return { clock, issuer, logged, auth, check: (token, ip = '198.51.100.7') => auth.check(token, ip) };
}
const okResult = (token) => ({ state: 'ok', exp: Number(PASS_SHAPE.exec(token)[1]), who: sha256Hex(token).slice(0, 8) });
// 가짜 통행증은 평소처럼 거절하고(자체 점검은 통과), 진짜 통행증에만 정한 답을 준다
const onlyForReal = (answer) => (call, issuer) => (call.signedBy === 'real' ? answer(call, issuer) : issuer.refuse());
const acceptReal = onlyForReal((call, issuer) => issuer.accept(call));
async function until(check, label) {
  const stop = Date.now() + 3000;
  for (;;) {
    if (await check()) return;
    if (Date.now() > stop) assert.fail(`기다리던 일이 일어나지 않았어요: ${label}`);
    await sleep(5);
  }
}
// 정해진 시간 안에 끝나야 하는 일 (발급처를 잡아 둔 채로도 답이 나와야 할 때). 끝나면 기한 타이머를 바로 치운다
function soon(promise, label, ms = 2000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new assert.AssertionError({ message: `${ms}ms 안에 끝나지 않았어요: ${label}` })), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/* ================= auth.mjs 하나만 ================= */

test('모양: 통행증 모양이 아니면 missing — 어디에도 보내지 않고 로그에도 남기지 않는다', async () => {
  const { check, issuer, logged } = setup();
  const hex = 'ab'.repeat(32);
  const future = T0 + HOUR;
  const notPasses = [
    undefined, null, '', 0, 123, true, {}, [], [`mk1.${future}.${hex}`], { toString: () => `mk1.${future}.${hex}` },
    'ORACLE22',                                           // 8글자 짝맞춤 코드 (PC 도우미의 것)
    'sk-test-FAKE-not-a-real-key-0000000000000000',       // API 열쇠처럼 보이는 글
    'hf_FAKE_not_a_real_key_000000000000',
    `mk1.${future}.${hex.slice(1)}`, `mk1.${future}.${hex}0`,   // 서명 63 · 65글자
    `mk1.${future}.${hex.toUpperCase()}`,                 // 대문자 서명
    `mk1.${future}.${'zz'.repeat(32)}`,                   // 16진수가 아님
    `mk1.123456789.${hex}`, `mk1.${'9'.repeat(17)}.${hex}`,   // 만료 9 · 17자리
    `MK1.${future}.${hex}`, `mk2.${future}.${hex}`, `mk1.${future}`, `mk1..${hex}`, `mk1.${future}.${hex}.extra`,
    ` mk1.${future}.${hex}`, `mk1.${future}.${hex} `, `mk1.${future}.${hex}\n`, `Bearer mk1.${future}.${hex}`,
    `mk1.${future}.${hex}, mk1.${future}.${hex}`, `mk1.-${String(future).slice(1)}.${hex}`, `mk1.${future}e0.${hex}`,
  ];
  for (const token of notPasses) {
    assert.deepEqual(await check(token), { state: 'missing' }, `받은 것: ${String(token).slice(0, 40)}`);
  }
  assert.equal(issuer.calls().length, 0, '모양이 아닌 것을 발급처에 보냈어요');
  const text = logged.text();
  for (const piece of ['ORACLE22', 'sk-test-FAKE', 'hf_FAKE', hex.slice(0, 32)]) assert.equal(text.includes(piece), false, `로그에 통행증 자리의 글이 남았어요: ${piece}`);
});

test('만료: exp <= now 는 expired, exp > now + 12시간 5분은 invalid — 둘 다 발급처에 보내지 않는다', async () => {
  const { check, issuer, clock } = setup();
  // 서명까지 진짜인 통행증으로 본다 (서명이 틀려서 거절된 것이 아니다)
  const cases = [
    [issuer.mint({ exp: T0 }), { state: 'expired' }],                 // 정확히 지금
    [issuer.mint({ exp: T0 - 1 }), { state: 'expired' }],
    [issuer.mint({ exp: T0 - 13 * HOUR }), { state: 'expired' }],
    [issuer.mint({ exp: 1234567890 }), { state: 'expired' }],         // 10자리 만료 (1970년)
    [issuer.mint({ exp: T0 + MAX_AHEAD + 1 }), { state: 'invalid' }],
    [issuer.mint({ exp: T0 + 13 * HOUR }), { state: 'invalid' }],
    [issuer.mint({ exp: T0 + 365 * 24 * HOUR }), { state: 'invalid' }],
    [`mk1.${'9'.repeat(16)}.${'cd'.repeat(32)}`, { state: 'invalid' }],   // 16자리 만료
  ];
  for (const [token, expected] of cases) assert.deepEqual(await check(token), expected, token.slice(0, 24));
  assert.equal(issuer.calls().length, 0, '지났거나 너무 먼 통행증을 발급처에 보냈어요');
  // 경계 바로 안쪽은 발급처에 묻는다: now + 1ms, 그리고 정확히 now + 12시간 5분
  const justAlive = issuer.mint({ exp: T0 + 1 });
  const farthest = issuer.mint({ exp: T0 + MAX_AHEAD });
  assert.deepEqual(await check(justAlive), okResult(justAlive));
  assert.deepEqual(await check(farthest), okResult(farthest));
  assert.equal(issuer.callsFor(justAlive).length, 1);
  assert.equal(issuer.callsFor(farthest).length, 1);
  // 메이커의 통행증은 12시간짜리다 — 막 받은 것이 통과한다
  const fresh = issuer.mint({ expInMs: 12 * HOUR });
  assert.deepEqual(await check(fresh), okResult(fresh));
  clock.advance(1);
  assert.deepEqual(await check(justAlive), { state: 'expired' }, '기억해 둔 통행증도 자기 만료 시각부터는 받지 않는다');
});

test('묻는 방법: GET {authUrl}/session · Authorization: Bearer · redirect: error · 끊을 수 있는 signal', async () => {
  const { check, issuer } = setup();
  const pass = issuer.mint();
  assert.deepEqual(await check(pass), okResult(pass));
  const calls = issuer.calls();
  assert.ok(calls.length >= 1);
  for (const call of calls) {
    assert.equal(call.url, `${issuer.authUrl}/session`);
    assert.equal(call.method.toUpperCase(), 'GET');
    assert.equal(new Headers(call.init.headers).get('authorization'), `Bearer ${call.token}`);
    assert.equal(call.init.redirect, 'error', '다른 주소로 넘기는 답을 따라가면 안 된다');
    assert.ok(call.init.signal instanceof AbortSignal, '시간 초과로 끊을 signal 이 있어야 해요');
    assert.equal(call.init.body === undefined || call.init.body === null, true);
    assert.equal(call.url.includes(call.token), false, '통행증을 주소에 넣지 않는다');
  }
});

test('결과 모양: ok 는 { state, exp, who } 뿐이고 who 는 sha256(통행증)의 앞 8글자 · 나머지는 { state } 뿐', async () => {
  const { check, issuer } = setup();
  const pass = issuer.mint();
  const first = await check(pass);
  assert.deepEqual(first, okResult(pass));
  assert.match(first.who, /^[0-9a-f]{8}$/);
  assert.deepEqual(await check(pass), first, '기억한 답도 같은 모양');
  assert.equal(issuer.callsFor(pass).length, 1, '10분 안에는 다시 묻지 않는다');
  const wrong = issuer.mint({ key: 'wrong' });
  assert.deepEqual(await check(wrong), { state: 'invalid' });
  assert.deepEqual(await check('nope'), { state: 'missing' });
});

test('「맞다」는 답: 200 · JSON · ok === true · app === seedance-maker · expiresAt === exp 가 모두 맞을 때만', async (t) => {
  const good = (call) => ({ ok: true, app: 'seedance-maker', expiresAt: call.exp });
  const weird = [
    ['ok 가 없다', (c, i) => i.json(200, { app: 'seedance-maker', expiresAt: c.exp })],
    ['ok 가 글자 "true"', (c, i) => i.json(200, { ...good(c), ok: 'true' })],
    ['ok 가 1', (c, i) => i.json(200, { ...good(c), ok: 1 })],
    ['ok 가 false', (c, i) => i.json(200, { ...good(c), ok: false })],
    ['app 이 없다', (c, i) => i.json(200, { ok: true, expiresAt: c.exp })],
    ['app 이 다르다', (c, i) => i.json(200, { ...good(c), app: 'another-app' })],
    ['expiresAt 이 없다', (c, i) => i.json(200, { ok: true, app: 'seedance-maker' })],
    ['expiresAt 이 글자', (c, i) => i.json(200, { ...good(c), expiresAt: String(c.exp) })],
    ['expiresAt 이 1ms 크다', (c, i) => i.json(200, { ...good(c), expiresAt: c.exp + 1 })],
    ['expiresAt 이 1ms 작다', (c, i) => i.json(200, { ...good(c), expiresAt: c.exp - 1 })],
    ['HTML 200', () => new Response('<!doctype html><title>ok</title><p>ok</p>', { status: 200, headers: { 'content-type': 'text/html' } })],
    ['JSON 배열', (c, i) => i.json(200, [good(c)])],
    ['JSON null', (c, i) => i.json(200, null)],
    ['빈 본문 200', () => new Response('', { status: 200 })],
    ['201 + 맞는 본문', (c, i) => i.json(201, good(c))],
    ['202 + 맞는 본문', (c, i) => i.json(202, good(c))],
    ['204', () => new Response(null, { status: 204 })],
  ];
  for (const [label, answer] of weird) {
    await t.test(label, async () => {
      const { check, issuer, logged } = setup({ rule: onlyForReal(answer) });
      const pass = issuer.mint();
      assert.deepEqual(await check(pass), { state: 'unavailable' });
      const afterFirst = logged.lines.length;
      assert.ok(afterFirst >= 1, '확인하지 못한 이유를 한 줄 남겨야 해요');
      assert.deepEqual(await check(pass), { state: 'unavailable' });
      assert.equal(issuer.callsFor(pass).length, 2, '「확인 못 함」은 기억하지 않는다 — 다시 물어야 한다');
      // 두 번째에는 자체 점검이 없다(방금 통과) → 늘어난 줄은 「확인 못 함」의 이유 한 줄뿐이어야 한다 (필드 이름은 보지 않는다)
      assert.equal(logged.lines.length - afterFirst, 1, `확인 못 한 일마다 이유 한 줄: ${logged.text()}`);
      assert.equal(logged.text().includes(pass), false);
      issuer.setRule('ok');
      assert.deepEqual(await check(pass), okResult(pass), '발급처가 제대로 답하면 바로 통과');
    });
  }
});

test('「틀리다」는 답: 401 · JSON · ok === false · reason === invalid 일 때만 — 60초 동안 기억한다', async () => {
  const { check, issuer, clock } = setup({ rule: 'refuse-all' });
  const pass = issuer.mint();
  assert.deepEqual(await check(pass), { state: 'invalid' });
  assert.deepEqual(await check(pass), { state: 'invalid' });
  clock.advance(59_999);
  assert.deepEqual(await check(pass), { state: 'invalid' });
  assert.equal(issuer.callsFor(pass).length, 1, '60초 안에는 다시 묻지 않는다');
  issuer.setRule('ok');
  clock.advance(2);   // 60.001초
  assert.deepEqual(await check(pass), okResult(pass), '60초가 지나면 다시 묻는다');
  assert.equal(issuer.callsFor(pass).length, 2);
});

test('표식 없는 거절은 「틀리다」가 아니라 「확인 못 함」이다 (기억하지 않는다)', async (t) => {
  const marker = { ok: false, reason: 'invalid' };
  const notRefusals = [
    ['표식 없는 401', (c, i) => i.json(401, { error: { message: '로그인이 만료되었습니다.' } })],
    ['401 ok:false 뿐', (c, i) => i.json(401, { ok: false })],
    ['401 reason 이 다르다', (c, i) => i.json(401, { ok: false, reason: 'expired' })],
    ['401 ok 가 없다', (c, i) => i.json(401, { reason: 'invalid' })],
    ['401 ok 가 글자', (c, i) => i.json(401, { ok: 'false', reason: 'invalid' })],
    ['401 JSON 이 아니다', () => new Response('Unauthorized', { status: 401 })],
    ['403 + 표식', (c, i) => i.json(403, marker)],
    ['400 + 표식', (c, i) => i.json(400, marker)],
    ['200 + 표식', (c, i) => i.json(200, marker)],
    ['500', (c, i) => i.json(500, { error: 'internal' })],
    ['502 HTML', () => new Response('<html>Bad Gateway</html>', { status: 502 })],
    ['503 not_configured', (c, i) => i.json(503, { ok: false, reason: 'not_configured' })],
    ['307 넘기기', () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/session' } })],
    ['연결 실패', () => new TypeError('fetch failed')],
  ];
  for (const [label, answer] of notRefusals) {
    await t.test(label, async () => {
      const { check, issuer } = setup({ rule: onlyForReal(answer) });
      const pass = issuer.mint();
      assert.deepEqual(await check(pass), { state: 'unavailable' });
      assert.deepEqual(await check(pass), { state: 'unavailable' });
      assert.equal(issuer.callsFor(pass).length, 2, '기억하지 않는다');
      issuer.setRule('ok');
      assert.deepEqual(await check(pass), okResult(pass));
    });
  }
});

test('404 는 route_missing 이라는 이유로 한 줄 남긴다 (발급처가 아직 옛 버전)', async () => {
  const { check, issuer, logged } = setup({ rule: (call, i) => i.json(404, { error: '허용되지 않은 경로입니다.' }) });
  const pass = issuer.mint();
  assert.deepEqual(await check(pass), { state: 'unavailable' });
  assert.ok(logged.text().includes('route_missing'), `route_missing 이라는 이유가 로그에 있어야 해요: ${logged.text()}`);
  assert.equal(logged.text().includes(pass), false);
  // 가짜 통행증은 제대로 거절하고(자체 점검 통과) 진짜에만 404 → 이유 한 줄만 남는다
  const only = setup({ rule: onlyForReal((call, i) => i.json(404, { error: '허용되지 않은 경로입니다.' })) });
  const other = only.issuer.mint();
  assert.deepEqual(await only.check(other), { state: 'unavailable' });
  const before = only.logged.lines.length;
  assert.deepEqual(await only.check(other), { state: 'unavailable' });
  assert.equal(only.logged.lines.length - before, 1, `확인 못 한 일마다 한 줄: ${only.logged.text()}`);
  assert.ok(only.logged.text().includes('route_missing'));
});

test('시간 초과: 답이 없거나 본문이 오다 멈추면 기한 뒤에 「확인 못 함」 — 요청은 끊는다', { timeout: 20000 }, async () => {
  // 답 자체가 없다
  const silent = setup({ rule: 'hang', timing: { issuerTimeoutMs: 120 } });
  const pass = silent.issuer.mint();
  let started = performance.now();
  // 기한이 아예 없으면 끝나지 않는다 → 시험 쪽에도 기한을 둔다 (「취소됨」이 아니라 실패로 보이게)
  assert.deepEqual(await soon(silent.check(pass), '답이 없는 발급처를 기한 뒤에 놓아준다', 5000), { state: 'unavailable' });
  let took = performance.now() - started;
  assert.ok(took >= 90 && took < 3000, `timing.issuerTimeoutMs(120ms)를 따라야 해요: ${Math.round(took)}ms`);
  await until(() => silent.issuer.callsFor(pass).every((call) => call.init.signal.aborted), '끊긴 요청');
  silent.issuer.setRule('ok');
  assert.deepEqual(await silent.check(pass), okResult(pass), '기억하지 않는다');

  // 머리말은 왔는데 본문이 끝나지 않는다
  const stalled = setup({
    timing: { issuerTimeoutMs: 120 },
    rule: onlyForReal((call) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ok":true,'));
        const { signal } = call.init;
        if (signal) signal.addEventListener('abort', () => { try { controller.error(signal.reason); } catch { /* 이미 닫힘 */ } }, { once: true });
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })),
  });
  const slow = stalled.issuer.mint();
  started = performance.now();
  assert.deepEqual(await soon(stalled.check(slow), '본문이 멈춘 답을 기한 뒤에 놓아준다', 5000), { state: 'unavailable' });
  took = performance.now() - started;
  assert.ok(took >= 90 && took < 3000, `본문을 기다리는 것도 기한 안에서: ${Math.round(took)}ms`);
});

test('시간 초과: 기본 기한은 4.5초다', { timeout: 20000 }, async () => {
  const { check, issuer } = setup({ rule: 'hang' });
  const pass = issuer.mint();
  const started = performance.now();
  assert.deepEqual(await soon(check(pass), '기본 기한(4.5초) 뒤에 놓아준다', 9000), { state: 'unavailable' });
  const took = performance.now() - started;
  assert.ok(took >= 4300 && took < 7000, `4.5초쯤 기다려야 해요: ${Math.round(took)}ms`);
});

/* ---------- 발급처 자체 점검 ---------- */
test('자체 점검: 「맞다」를 처음 믿기 전에 가짜 통행증 두 장을 보내 본다 — 무작위 서명 한 장, 빈 비밀 값 열쇠 한 장', async () => {
  const { check, issuer, clock } = setup();
  const pass = issuer.mint();
  assert.deepEqual(await check(pass), okResult(pass));
  const forged = issuer.forged();
  assert.equal(forged.length, 2, `가짜 통행증은 두 장: ${forged.map((call) => call.signedBy)}`);
  assert.deepEqual(forged.map((call) => call.signedBy).sort(), ['empty', 'other']);
  for (const call of forged) {
    assert.match(call.token, PASS_SHAPE, '가짜도 통행증 모양이어야 발급처의 서명 검사까지 간다');
    assert.ok(call.exp > clock.now() && call.exp <= clock.now() + MAX_AHEAD, '가짜의 만료는 「아직 살아 있는」 시각이어야 한다 (지난 것은 고장 난 발급처도 거절한다)');
    assert.notEqual(call.token, pass);
    assert.equal(call.url, `${issuer.authUrl}/session`);
  }
  assert.notEqual(forged[0].token, forged[1].token);
});

test('자체 점검: 가짜 두 장의 답이 오기 전에는 「맞다」를 내주지 않는다', async () => {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const { check, issuer } = setup({ rule: async (call, i) => { if (call.signedBy !== 'real') await gate; return i.likeSpec(call); } });
  const pass = issuer.mint();
  let done = false;
  const pending = check(pass).then((result) => { done = true; return result; });
  await until(() => issuer.callsFor(pass).length === 1 && issuer.callsFor(pass)[0].answered, '진짜 통행증의 답');
  await sleep(50);
  assert.equal(done, false, '가짜 통행증의 답을 받기 전에 통과시켰어요');
  open();
  assert.deepEqual(await soon(pending, '가짜 답 뒤의 결과'), okResult(pass));
});

test('자체 점검: 빈 비밀 값 열쇠로 서명한 통행증을 받아 주는 발급처 → unsafe (그 통행증도, 다른 통행증도)', async () => {
  // 비밀 값이 빠진 발급처: 「빈 열쇠」가 곧 그곳의 진짜 열쇠다 → 누구나 통행증을 만들 수 있다
  const broken = setup({ rule: 'accepts-empty-key' });
  const anyone = broken.issuer.mint({ key: 'empty' });
  assert.deepEqual(await broken.check(anyone), { state: 'unsafe' });
  assert.deepEqual(await broken.check(anyone), { state: 'unsafe' });
  assert.deepEqual(await broken.check(broken.issuer.mint({ key: 'empty' })), { state: 'unsafe' });
  assert.ok(broken.issuer.forged().some((call) => call.signedBy === 'empty'), '빈 열쇠 통행증을 보내 봤어야 해요');
  // 진짜 열쇠도 받고 빈 열쇠도 받는 발급처
  const both = setup({ rule: (call, i) => (call.signedBy === 'real' || call.signedBy === 'empty' ? i.accept(call) : i.refuse()) });
  const real = both.issuer.mint();
  assert.deepEqual(await both.check(real), { state: 'unsafe' });
  assert.deepEqual(await both.check(both.issuer.mint()), { state: 'unsafe' });
});

test('자체 점검: 무작위 서명을 받아 주는 발급처 → unsafe', async () => {
  const everything = setup({ rule: 'accepts-everything' });
  assert.deepEqual(await everything.check(everything.issuer.mint({ key: 'wrong' })), { state: 'unsafe' });
  assert.deepEqual(await everything.check(everything.issuer.mint()), { state: 'unsafe' });
  // 빈 열쇠는 거절하지만 무작위 서명은 받는 발급처 (둘 중 하나만 받아도 믿지 않는다)
  const random = setup({ rule: (call, i) => (call.signedBy === 'empty' ? i.refuse() : i.accept(call)) });
  assert.deepEqual(await random.check(random.issuer.mint()), { state: 'unsafe' });
});

test('자체 점검: unsafe 인 동안은 기억해 둔 통행증도 받지 않고, 뒤의 점검이 통과하면 다시 받는다', async () => {
  const { check, issuer, clock } = setup();
  const first = issuer.mint();
  assert.deepEqual(await check(first), okResult(first));
  clock.advance(5 * HOUR + 55 * MIN);
  const cached = issuer.mint();
  assert.deepEqual(await check(cached), okResult(cached));
  assert.equal(issuer.forged().length, 2, '6시간 안에는 다시 점검하지 않는다');
  // 6시간이 지났고, 그사이 발급처가 고장 났다 (무엇이든 받는다)
  clock.advance(6 * MIN);
  issuer.setRule('accepts-everything');
  const fresh = issuer.mint();
  assert.deepEqual(await check(fresh), { state: 'unsafe' });
  assert.ok(issuer.forged().length >= 4, '6시간마다 다시 점검한다');
  assert.deepEqual(await check(cached), { state: 'unsafe' }, '6분 전에 확인한 통행증도 받지 않는다');
  assert.deepEqual(await check(issuer.mint()), { state: 'unsafe' });
  // 발급처를 고쳤다 → 뒤의 점검이 통과하면 풀린다
  issuer.setRule('ok');
  clock.advance(6 * HOUR + MIN);
  const after = issuer.mint();
  assert.deepEqual(await check(after), okResult(after));
});

test('자체 점검: 가짜 통행증의 답을 받지 못하면(연결 문제 · 5xx · 표식 없는 401) 진짜 통행증도 「확인 못 함」', async () => {
  const troubles = [
    ['연결 실패', () => new TypeError('fetch failed')],
    ['500', (call, i) => i.json(500, { error: 'internal' })],
    ['표식 없는 401', (call, i) => i.json(401, { error: 'no' })],
    ['404', (call, i) => i.json(404, { error: 'no route' })],
  ];
  for (const [label, forgedAnswer] of troubles) {
    const { check, issuer } = setup({ rule: (call, i) => (call.signedBy === 'real' ? i.accept(call) : forgedAnswer(call, i)) });
    const pass = issuer.mint();
    assert.deepEqual(await check(pass), { state: 'unavailable' }, `${label}: 점검이 끝나지 않았는데 통과시키면 안 된다`);
    assert.deepEqual(await check(pass), { state: 'unavailable' }, label);
    const before = issuer.forged().length;
    issuer.setRule('ok');
    assert.deepEqual(await check(pass), okResult(pass), `${label}: 발급처가 돌아오면 통과`);
    assert.ok(issuer.forged().length >= before + 2, `${label}: 통과시키기 전에 가짜 두 장을 다시 보내 봤어야 해요`);
  }
});

test('자체 점검: 한 번에 하나만 돈다 — 새 통행증 20장이 한꺼번에 와도 가짜는 두 장', async () => {
  const { check, issuer, clock } = setup();
  issuer.hold();
  const passes = Array.from({ length: 20 }, () => issuer.mint());
  const pending = passes.map((pass, index) => check(pass, `198.51.100.${index + 1}`));
  await until(() => issuer.real().length === 20, '진짜 통행증 20장의 요청');
  issuer.release();
  const results = await soon(Promise.all(pending), '20장의 결과');
  results.forEach((result, index) => assert.deepEqual(result, okResult(passes[index])));
  assert.equal(issuer.forged().length, 2);
  // 6시간 안의 새 통행증은 점검 없이, 6시간이 지나면 다시 두 장
  clock.advance(5 * HOUR + 59 * MIN);
  const within = issuer.mint();
  assert.deepEqual(await check(within), okResult(within));
  assert.equal(issuer.forged().length, 2);
  clock.advance(2 * MIN);
  const later = issuer.mint();
  assert.deepEqual(await check(later), okResult(later));
  assert.equal(issuer.forged().length, 4);
});

/* ---------- 기억하는 시간 (10분 · 60분) ---------- */
test('T3 10분 안: 다시 묻지 않는다 · 10~60분: 바로 받고 뒤에서 한 번만 다시 묻는다 (맞으면 시각을 새로 적는다)', async () => {
  const { check, issuer, clock } = setup();
  const pass = issuer.mint({ expInMs: 12 * HOUR });
  const ok = okResult(pass);
  assert.deepEqual(await check(pass), ok);
  clock.advance(10 * MIN - 1);
  assert.deepEqual(await check(pass), ok);
  assert.equal(issuer.callsFor(pass).length, 1, '9분 59.999초: 묻지 않는다');
  // 정확히 10분: 바로 받고 뒤에서 한 번 묻는다. 발급처가 답을 미뤄도 손님은 기다리지 않는다
  clock.advance(1);
  issuer.hold();
  const burst = await soon(Promise.all(Array.from({ length: 10 }, () => check(pass))), '발급처가 답하기 전의 열 번');
  for (const result of burst) assert.deepEqual(result, ok);
  await sleep(20);
  assert.equal(issuer.callsFor(pass).length, 2, '뒤에서 다시 묻는 것은 한 번뿐 (같은 통행증은 동시에 하나)');
  issuer.release();
  await until(() => issuer.callsFor(pass).every((call) => call.answered), '뒤에서 물은 것의 답');
  await sleep(10);
  // 「맞다」를 받았으니 그때부터 다시 10분
  clock.advance(10 * MIN - 1);
  assert.deepEqual(await check(pass), ok);
  assert.equal(issuer.callsFor(pass).length, 2, '새로 적은 시각부터 10분 안: 묻지 않는다');
  clock.advance(1);
  assert.deepEqual(await check(pass), ok);
  await until(() => issuer.callsFor(pass).length === 3, '다시 10분이 지난 뒤의 확인');
});

test('T3 10~60분에 발급처가 401(표식)로 거절하면 통행증을 버린다', async () => {
  const { check, issuer, clock } = setup();
  const pass = issuer.mint({ expInMs: 12 * HOUR });
  assert.deepEqual(await check(pass), okResult(pass));
  clock.advance(15 * MIN);
  issuer.setRule('refuse-all');   // 비밀번호가 바뀌었다
  assert.deepEqual(await check(pass), okResult(pass), '이번 요청은 바로 받는다 (뒤에서 묻는다)');
  await until(() => issuer.callsFor(pass).length === 2 && issuer.callsFor(pass)[1].answered, '뒤에서 물은 것의 답');
  await sleep(10);
  assert.deepEqual(await check(pass), { state: 'invalid' }, '거절을 받은 뒤로는 통과시키지 않는다');
  clock.advance(MIN + 1);
  assert.deepEqual(await check(pass), { state: 'invalid' });
});

test('T3 발급처가 죽어 있으면: 60분까지는 기억한 통행증을 받고, 60분부터는 「확인 못 함」', async () => {
  const { check, issuer, clock } = setup();
  const pass = issuer.mint({ expInMs: 12 * HOUR });
  const ok = okResult(pass);
  assert.deepEqual(await check(pass), ok);
  issuer.setRule('down');
  clock.advance(9 * MIN);     // 9분
  assert.deepEqual(await check(pass), ok);
  clock.advance(6 * MIN);     // 15분 — 뒤에서 물어도 닿지 않는다 → 그대로 둔다
  assert.deepEqual(await check(pass), ok);
  await until(() => issuer.callsFor(pass).length >= 2, '뒤에서 물어 본 흔적');
  await sleep(10);
  clock.advance(30 * MIN);    // 45분
  assert.deepEqual(await check(pass), ok);
  await sleep(10);
  clock.advance(15 * MIN - 1);   // 59분 59.999초
  assert.deepEqual(await check(pass), ok, '60분이 되기 전까지는 받는다');
  await sleep(10);
  clock.advance(1);           // 60분
  assert.deepEqual(await check(pass), { state: 'unavailable' }, '60분부터는 답을 받아야만 통과');
  clock.advance(5 * MIN);
  assert.deepEqual(await check(pass), { state: 'unavailable' });
  // 발급처가 돌아오면 다시 통과하고, 그때부터 다시 10분
  issuer.setRule('ok');
  assert.deepEqual(await check(pass), ok);
  const asked = issuer.callsFor(pass).length;
  clock.advance(9 * MIN);
  assert.deepEqual(await check(pass), ok);
  assert.equal(issuer.callsFor(pass).length, asked);
});

test('T3 60분이 지난 통행증은 답을 기다린다: 401(표식)이면 invalid', async () => {
  const { check, issuer, clock } = setup();
  const pass = issuer.mint({ expInMs: 12 * HOUR });
  assert.deepEqual(await check(pass), okResult(pass));
  clock.advance(61 * MIN);
  issuer.setRule('refuse-all');
  assert.deepEqual(await check(pass), { state: 'invalid' });
});

test('T3 기억해 둔 통행증도 자기 만료 시각부터는 받지 않는다 (10분 안 · 10~60분 · 답을 기다리는 사이)', async () => {
  // 10분 안
  const a = setup();
  const short = a.issuer.mint({ expInMs: 5 * MIN });
  assert.deepEqual(await a.check(short), okResult(short));
  a.clock.advance(5 * MIN - 1);
  assert.deepEqual(await a.check(short), okResult(short));
  a.clock.advance(1);
  assert.deepEqual(await a.check(short), { state: 'expired' });
  a.clock.advance(HOUR);
  assert.deepEqual(await a.check(short), { state: 'expired' });
  assert.equal(a.issuer.callsFor(short).length, 1, '지난 통행증은 발급처에 묻지도 않는다');

  // 10~60분 (발급처는 죽어 있다 — 뒤에서 묻는 것과 상관없이)
  const b = setup();
  const medium = b.issuer.mint({ expInMs: 30 * MIN });
  assert.deepEqual(await b.check(medium), okResult(medium));
  b.issuer.setRule('down');
  b.clock.advance(30 * MIN - 1);
  assert.deepEqual(await b.check(medium), okResult(medium));
  b.clock.advance(1);
  assert.deepEqual(await b.check(medium), { state: 'expired' });

  // 발급처의 답을 기다리는 사이에 만료 — 발급처가 「맞다」고 해도 받지 않는다
  const c = setup({ rule: acceptReal });
  const racing = c.issuer.mint({ expInMs: 1000 });
  c.issuer.hold();
  const pending = c.check(racing);
  await until(() => c.issuer.callsFor(racing).length === 1, '발급처에 간 요청');
  c.clock.advance(2000);
  c.issuer.release();
  assert.deepEqual(await soon(pending, '만료된 통행증의 결과'), { state: 'expired' });
  assert.deepEqual(await c.check(racing), { state: 'expired' });
});

test('기억하는 수: 맞는 통행증은 500장까지 (오래된 것부터 잊는다)', async () => {
  const { check, issuer } = setup();
  const passes = Array.from({ length: 501 }, () => issuer.mint());
  for (let index = 0; index < passes.length; index += 1) {
    assert.equal((await check(passes[index], `10.1.${index >> 8}.${index & 255}`)).state, 'ok');
  }
  assert.equal(issuer.real().length, 501);
  assert.equal((await check(passes[500], '10.9.9.9')).state, 'ok');
  assert.equal(issuer.callsFor(passes[500]).length, 1, '가장 새것은 기억하고 있다');
  assert.equal((await check(passes[250], '10.9.9.9')).state, 'ok');
  assert.equal(issuer.callsFor(passes[250]).length, 1);
  assert.equal((await check(passes[0], '10.9.9.9')).state, 'ok');
  assert.equal(issuer.callsFor(passes[0]).length, 2, '가장 오래된 것은 잊었다 → 다시 묻는다');
});

test('기억하는 수: 틀린 통행증은 2000장까지', async () => {
  const { check, issuer } = setup();
  const passes = Array.from({ length: 2001 }, () => issuer.mint({ key: 'wrong' }));
  for (let from = 0; from < passes.length; from += 200) {
    const results = await Promise.all(passes.slice(from, from + 200).map((pass, offset) => check(pass, `10.2.${(from + offset) >> 8}.${(from + offset) & 255}`)));
    for (const result of results) assert.deepEqual(result, { state: 'invalid' });
  }
  assert.deepEqual(await check(passes[2000], '10.9.9.9'), { state: 'invalid' });
  assert.equal(issuer.callsFor(passes[2000]).length, 1, '가장 새것은 기억하고 있다');
  assert.deepEqual(await check(passes[0], '10.9.9.9'), { state: 'invalid' });
  assert.equal(issuer.callsFor(passes[0]).length, 2, '가장 오래된 것은 잊었다 → 다시 묻는다');
});

/* ---------- 처음 보는 통행증: 손님마다 1분에 10번 (「맞다」는 답을 받은 것은 돌려준다) ---------- */
// 예산을 바닥내려면 틀린(가짜) 통행증을 쓴다 — 맞는 통행증은 답이 「맞다」면 쓴 한 번을 돌려받아 예산이 줄지 않는다
test('예산: 처음 보는 통행증은 손님마다 1분에 10번까지만 발급처에 묻는다 — 넘으면 「확인 못 함」, 남의 예산은 건드리지 않는다', async () => {
  const { check, issuer, clock } = setup();
  const mine = '203.0.113.50';
  const known = issuer.mint();
  assert.deepEqual(await check(known, mine), okResult(known));
  const first = Array.from({ length: 10 }, () => issuer.mint({ key: 'wrong' }));
  for (const pass of first) assert.deepEqual(await check(pass, mine), { state: 'invalid' });
  const eleventh = issuer.mint();
  assert.deepEqual(await check(eleventh, mine), { state: 'unavailable' });
  assert.equal(issuer.callsFor(eleventh).length, 0, '예산을 넘긴 통행증은 발급처에 보내지 않는다');
  const twelfth = issuer.mint({ key: 'wrong' });
  assert.deepEqual(await check(twelfth, mine), { state: 'unavailable' });
  assert.equal(issuer.callsFor(twelfth).length, 0);
  // 이미 확인한 통행증은 예산과 상관없다 (맞는 것은 기억에서 · 틀린 것은 「틀림」 기억에서 바로 답한다)
  assert.deepEqual(await check(known, mine), okResult(known));
  assert.deepEqual(await check(first[3], mine), { state: 'invalid' });
  assert.equal(issuer.callsFor(first[3]).length, 1);
  // 다른 손님은 그대로 쓸 수 있다 (전체 상한은 없다 — 한 사람이 모두를 잠글 수 없다)
  for (let client = 0; client < 40; client += 1) {
    for (let n = 0; n < 10; n += 1) {
      const pass = issuer.mint({ key: 'wrong' });
      assert.deepEqual(await check(pass, `198.18.${client}.1`), { state: 'invalid' }, `손님 ${client} 의 ${n + 1}번째`);
      assert.equal(issuer.callsFor(pass).length, 1, `손님 ${client} 의 ${n + 1}번째는 발급처에 물었다`);
    }
  }
  // 1분이 지나면 다시 물을 수 있다 — 막혔던 통행증도 (기억하지 않는다)
  clock.advance(59_000);
  assert.deepEqual(await check(issuer.mint(), mine), { state: 'unavailable' }, '59초: 아직 같은 1분');
  clock.advance(1001);
  assert.deepEqual(await check(eleventh, mine), okResult(eleventh));
  assert.equal(issuer.callsFor(eleventh).length, 1);
});

test('예산: 「맞다」는 답을 받은 통행증은 쓴 한 번을 돌려받는다 — 한 곳에서 맞는 통행증 11장 · 25장도 모두 통과, client_budget 로그 없음', async () => {
  for (const count of [11, 25]) {
    const { check, issuer, logged } = setup();
    const mine = '203.0.113.53';
    for (let n = 0; n < count; n += 1) {
      const pass = issuer.mint();
      assert.deepEqual(await check(pass, mine), okResult(pass), `${count}장 가운데 ${n + 1}번째`);
    }
    assert.equal(issuer.real().length, count, '하나하나 발급처에 물었다');
    assert.equal(logged.lines.filter((line) => line.reason === 'client_budget').length, 0, logged.text());
  }
});

test('예산: 「틀림」 · 「확인 못 함」은 돌려받지 않는다 — 틀린 통행증 10장 뒤의 11번째는 발급처에 묻기 전에 막힌다', async () => {
  const wrongs = setup();
  const mine = '203.0.113.54';
  for (let n = 0; n < 10; n += 1) assert.deepEqual(await wrongs.check(wrongs.issuer.mint({ key: 'wrong' }), mine), { state: 'invalid' });
  const after = wrongs.issuer.mint();   // 맞는 통행증이어도
  assert.deepEqual(await wrongs.check(after, mine), { state: 'unavailable' });
  assert.equal(wrongs.issuer.callsFor(after).length, 0, '11번째는 발급처에 보내지 않는다');

  // 발급처가 닿지 않을 때(확인 못 함)도 한 번씩 쓴다 → 발급처가 돌아와도 같은 1분 안의 11번째는 막힌다
  const down = setup({ rule: 'down' });
  for (let n = 0; n < 10; n += 1) assert.deepEqual(await down.check(down.issuer.mint(), mine), { state: 'unavailable' });
  down.issuer.setRule('ok');
  const back = down.issuer.mint();
  assert.deepEqual(await down.check(back, mine), { state: 'unavailable' });
  assert.equal(down.issuer.callsFor(back).length, 0);
});

test('예산: 「맞다」를 받은 뒤 기다리는 사이에 만료돼 expired 로 답해도 쓴 한 번은 돌려받는다', async () => {
  const { check, issuer, clock } = setup({ rule: acceptReal });   // 발급처는 진짜 서명이면 (늦게 와도) 「맞다」
  const mine = '203.0.113.55';
  const racing = issuer.mint({ expInMs: 1000 });
  issuer.hold();
  const pending = check(racing, mine);
  await until(() => issuer.callsFor(racing).length >= 1, '발급처에 간 요청');
  clock.advance(2000);
  issuer.release();
  assert.deepEqual(await soon(pending, '만료된 통행증의 결과'), { state: 'expired' });
  // 돌려받았으면 틀린 통행증 10장이 모두 발급처에 가고, 11번째가 막힌다
  for (let n = 0; n < 10; n += 1) {
    const wrong = issuer.mint({ key: 'wrong' });
    assert.deepEqual(await check(wrong, mine), { state: 'invalid' }, `틀린 통행증 ${n + 1}번째`);
  }
  assert.deepEqual(await check(issuer.mint({ key: 'wrong' }), mine), { state: 'unavailable' });
});

test('예산: client_budget 로그는 한 곳 · 1분에 한 줄 — 손님은 가린 이름(16자리 16진수)으로만 남는다', async () => {
  const { check, issuer, logged, clock } = setup();
  const mine = '203.0.113.56';
  const budgetLines = () => logged.lines.filter((line) => line.reason === 'client_budget');
  for (let n = 0; n < 10; n += 1) await check(issuer.mint({ key: 'wrong' }), mine);
  assert.equal(budgetLines().length, 0, '예산 안에서는 남기지 않는다');
  for (let n = 0; n < 300; n += 1) assert.deepEqual(await check(issuer.mint({ key: 'wrong' }), mine), { state: 'unavailable' });
  assert.equal(budgetLines().length, 1, `300번 막혀도 한 줄: ${budgetLines().length}`);
  const [line] = budgetLines();
  assert.equal(line.level, 'warn');
  assert.equal(line.msg, 'pass check unavailable');
  assert.match(String(line.client), /^[0-9a-f]{16}$/, '손님은 가린 이름으로');
  assert.equal(logged.text().includes(mine), false, '접속 주소가 로그에 그대로 남았어요');
  // 다른 손님은 따로 센다 — 그 손님의 첫 막힘은 다른 이름으로 한 줄
  const other = '203.0.113.57';
  for (let n = 0; n < 11; n += 1) await check(issuer.mint({ key: 'wrong' }), other);
  assert.equal(budgetLines().length, 2);
  assert.notEqual(budgetLines()[1].client, line.client, '손님마다 다른 이름');
  // 다음 1분: 다시 한 줄
  clock.advance(60_001);
  for (let n = 0; n < 11; n += 1) await check(issuer.mint({ key: 'wrong' }), mine);
  assert.equal(budgetLines().length, 3, '새 1분의 첫 막힘은 다시 한 줄');
  assert.equal(budgetLines()[2].client, line.client, '같은 손님은 같은 이름');
});

test('예산: 「처음 보는」 통행증에만 든다 — 60분이 지나 다시 묻는 통행증은 예산이 바닥나도 묻는다', async () => {
  const { check, issuer, clock } = setup();
  const mine = '203.0.113.51';
  const known = issuer.mint({ expInMs: 12 * HOUR });
  assert.deepEqual(await check(known, mine), okResult(known));
  clock.advance(61 * MIN);
  for (let n = 0; n < 10; n += 1) {
    const pass = issuer.mint({ key: 'wrong' });
    assert.deepEqual(await check(pass, mine), { state: 'invalid' });
  }
  assert.deepEqual(await check(issuer.mint(), mine), { state: 'unavailable' }, '예산이 바닥났다');
  assert.deepEqual(await check(known, mine), okResult(known), '아는 통행증의 다시 확인은 예산 밖이다');
  assert.equal(issuer.callsFor(known).length, 2);
});

test('한 번에 하나: 새 통행증 하나로 50번이 한꺼번에 와도 발급처에는 한 번만 묻고, 예산도 한 번만 쓴다', async () => {
  const { check, issuer } = setup();
  const mine = '203.0.113.52';
  const pass = issuer.mint();
  issuer.hold();
  const pending = Array.from({ length: 50 }, () => check(pass, mine));
  await until(() => issuer.callsFor(pass).length >= 1, '발급처에 간 요청');
  await sleep(20);
  assert.equal(issuer.callsFor(pass).length, 1, '같은 통행증은 동시에 한 번만 묻는다');
  issuer.release();
  for (const result of await soon(Promise.all(pending), '50번의 결과')) assert.deepEqual(result, okResult(pass));
  assert.equal(issuer.callsFor(pass).length, 1);
  // 50번이 쓴 한 번은 「맞다」를 받아 돌려받았다 → 틀린 통행증 10장이 모두 발급처에 가고(10번째도), 11번째가 막힌다
  for (let n = 0; n < 10; n += 1) {
    const next = issuer.mint({ key: 'wrong' });
    assert.deepEqual(await check(next, mine), { state: 'invalid' }, `${n + 1}번째 틀린 통행증`);
    assert.equal(issuer.callsFor(next).length, 1, `${n + 1}번째 틀린 통행증은 발급처에 물었다`);
  }
  const blocked = issuer.mint({ key: 'wrong' });
  assert.deepEqual(await check(blocked, mine), { state: 'unavailable' });
  assert.equal(issuer.callsFor(blocked).length, 0);

  // 틀린 통행증 · 죽은 발급처도 마찬가지로 한 번만
  const other = setup();
  const wrong = other.issuer.mint({ key: 'wrong' });
  other.issuer.hold();
  const wrongs = Array.from({ length: 50 }, () => other.check(wrong, mine));
  await until(() => other.issuer.callsFor(wrong).length >= 1, '틀린 통행증의 요청');
  await sleep(20);
  other.issuer.release();
  for (const result of await soon(Promise.all(wrongs), '틀린 통행증 50번')) assert.deepEqual(result, { state: 'invalid' });
  assert.equal(other.issuer.callsFor(wrong).length, 1);
  // 50번이 예산을 한 번만 썼다면(틀림은 돌려받지 않는다) 틀린 통행증 9장이 더 발급처에 가고, 그다음 것이 막힌다
  for (let n = 0; n < 9; n += 1) assert.deepEqual(await other.check(other.issuer.mint({ key: 'wrong' }), mine), { state: 'invalid' }, `${n + 2}번째 틀린 통행증`);
  assert.deepEqual(await other.check(other.issuer.mint({ key: 'wrong' }), mine), { state: 'unavailable' });

  const dead = setup({ rule: 'down' });
  const lost = dead.issuer.mint();
  dead.issuer.hold();
  const losts = Array.from({ length: 50 }, () => dead.check(lost, mine));
  await until(() => dead.issuer.callsFor(lost).length >= 1, '죽은 발급처로 간 요청');
  await sleep(20);
  dead.issuer.release();
  for (const result of await soon(Promise.all(losts), '죽은 발급처 50번')) assert.deepEqual(result, { state: 'unavailable' });
  assert.equal(dead.issuer.callsFor(lost).length, 1);
});

/* ---------- 남기지 않는 것 · 서로 물들지 않는 것 ---------- */
test('통행증은 어떤 경우에도 로그에 남지 않는다 (맞음 · 틀림 · 확인 못 함 · unsafe · 예산 초과 · status())', async () => {
  const { check, issuer, logged, auth, clock } = setup();
  const used = [];
  const mint = (options) => { const pass = issuer.mint(options); used.push(pass); return pass; };
  assert.equal((await check(mint())).state, 'ok');
  assert.equal((await check(mint({ key: 'wrong' }))).state, 'invalid');
  issuer.setRule('down');
  assert.equal((await check(mint())).state, 'unavailable');
  issuer.setRule((call, i) => i.json(404, {}));
  assert.equal((await check(mint())).state, 'unavailable');
  issuer.setRule('ok');
  for (let n = 0; n < 12; n += 1) await check(mint({ key: 'wrong' }), '203.0.113.60');   // 예산 초과 (틀린 통행증만 예산을 쓴다)
  assert.ok(logged.lines.some((line) => line.reason === 'client_budget'), '이 시험이 헛돌지 않게: 예산 초과 줄이 남았다');
  clock.advance(6 * HOUR + MIN);
  issuer.setRule('accepts-everything');
  assert.equal((await check(mint())).state, 'unsafe');
  const text = `${logged.text()}\n${JSON.stringify(auth.status())}`;
  assert.ok(logged.lines.length >= 3, '이 시험이 헛돌지 않게: 로그가 실제로 남았다');
  for (const pass of [...used, ...issuer.forged().map((call) => call.token)]) {
    assert.equal(text.includes(pass), false, '통행증이 로그에 그대로 남았어요');
    assert.equal(text.includes(pass.split('.')[2]), false, '통행증의 서명이 로그에 남았어요');
  }
  assert.doesNotMatch(text, /Bearer|mk1\.\d/);
});

test('두 개를 만들어도 서로 물들지 않는다 (기억 · unsafe · 예산)', async () => {
  let at = T0;
  const now = () => at;
  const issuer = scriptedIssuer({ now });
  const one = createAuth({ authUrl: issuer.authUrl, fetchImpl: issuer.fetchImpl, now, log: collectLog().log });
  const two = createAuth({ authUrl: issuer.authUrl, fetchImpl: issuer.fetchImpl, now, log: collectLog().log });
  const pass = issuer.mint();
  assert.equal((await one.check(pass, 'a')).state, 'ok');
  assert.equal((await two.check(pass, 'a')).state, 'ok');
  assert.equal(issuer.callsFor(pass).length, 2, '저마다 따로 기억한다');
  assert.equal(issuer.forged().length, 4, '저마다 따로 점검한다');
  // 하나의 예산이 바닥나도 다른 하나는 그대로 (예산은 틀린 통행증으로 바닥낸다 — 맞는 것은 돌려받는다)
  for (let n = 0; n < 10; n += 1) assert.equal((await one.check(issuer.mint({ key: 'wrong' }), 'a')).state, 'invalid');
  assert.equal((await one.check(issuer.mint(), 'a')).state, 'unavailable');
  assert.equal((await two.check(issuer.mint({ key: 'wrong' }), 'a')).state, 'invalid');
  assert.equal((await two.check(issuer.mint(), 'a')).state, 'ok');
  // 하나가 unsafe 가 되어도 다른 하나는 그대로
  at += 6 * HOUR + MIN;
  issuer.setRule('accepts-everything');
  assert.equal((await one.check(issuer.mint(), 'b')).state, 'unsafe');
  issuer.setRule('ok');
  assert.equal((await two.check(issuer.mint(), 'b')).state, 'ok');
});

test('확인할 주소가 없으면(설정이 받지 않은 주소) 아무 데도 묻지 않고 「확인 못 함」', async () => {
  const { check, issuer } = setup({ authUrl: '' });
  assert.deepEqual(await check(issuer.mint()), { state: 'unavailable' });
  assert.equal(issuer.calls().length, 0);
});

/* ================= 서버를 통째로 ================= */

test('HTTP: 빈 비밀 값 열쇠 통행증을 받는 발급처 → 모든 경로 503 auth_unsafe, CLI 는 한 번도 뜨지 않는다', { timeout: 60000 }, async (t) => {
  const server = await startServer({ timing: { issuerTimeoutMs: 1500 } });
  t.after(() => server.close());
  await server.issuer.setMode('accepts-empty-key');
  server.resetCalls();
  const forged = server.mintPass({ key: 'empty' });   // 누구나 만들 수 있는 통행증 (비밀 값을 몰라도 된다)
  for (const route of GATED_ROUTES) {
    const r = await server.request(route.method, route.path, { token: forged, body: route.body });
    assertRefusal(r, 'auth_unsafe', { where: `${route.method} ${route.path}`, cors: server.origin });
  }
  // 발급처가 거절하는 진짜 통행증도 통과하지 못한다 (401 이든 503 이든)
  const real = await server.request('GET', NO_CLI, { ip: server.nextIp() });
  assert.ok([401, 503].includes(real.status), real.text);
  const health = await server.request('GET', '/health', { token: forged });
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.paired, false);
  assert.notEqual(health.json.auth, 'ok');
  assert.equal(Object.hasOwn(health.json, 'expiresAt'), false);
  assert.ok(health.json.problems.includes('auth_unsafe'), health.text);
  assert.equal(health.json.ready, false);
  assert.equal(health.json.notice, SPEC_MESSAGES.auth_unsafe[2]);
  assert.deepEqual(server.cliCommands(), [], 'CLI 를 띄웠어요');
  assert.equal(server.logText().includes(forged), false);
});

test('HTTP: 무작위 서명을 받는 발급처 → 503 auth_unsafe · 고친 뒤 다음 점검이 통과하면 다시 열린다', { timeout: 60000 }, async (t) => {
  const server = await startServer({ timing: { issuerTimeoutMs: 1500 } });
  t.after(() => server.close());
  await server.issuer.setMode('accepts-everything');
  const random = server.mintPass({ key: 'wrong' });
  assertRefusal(await server.request('GET', NO_CLI, { token: random }), 'auth_unsafe', { cors: server.origin });
  assertRefusal(await server.request('POST', '/generate', { token: random, body: GATED_ROUTES[5].body }), 'auth_unsafe');
  assertRefusal(await server.request('GET', NO_CLI), 'auth_unsafe');   // 진짜 통행증도 지금은 받지 않는다
  assert.equal(server.cliCommands().filter((name) => name.startsWith('generate')).length, 0);
  // 발급처를 고치고 6시간 뒤(다음 점검)
  await server.issuer.setMode('ok');
  server.clock.advance(6 * HOUR + MIN);
  server.pass = server.mintPass();
  const again = await server.request('GET', NO_CLI);
  assert.equal(again.status, 200, again.text);
  assertRefusal(await server.request('GET', NO_CLI, { token: server.mintPass({ key: 'wrong' }), ip: server.nextIp() }), 'pass_invalid');
});

test('HTTP: 발급처가 죽어 있으면 503 auth_unavailable (Retry-After 60) — 기억하지 않아 돌아오면 바로 통과', { timeout: 60000 }, async (t) => {
  const server = await startServer({ timing: { issuerTimeoutMs: 1500 } });
  t.after(() => server.close());
  await server.issuer.setMode('down');
  server.resetCalls();
  for (const route of GATED_ROUTES) {
    const r = await server.request(route.method, route.path, { body: route.body });
    assertRefusal(r, 'auth_unavailable', { where: `${route.method} ${route.path}`, cors: server.origin });
  }
  assert.deepEqual(server.cliCommands(), []);
  const health = await server.request('GET', '/health');
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.auth, 'unavailable');
  assert.equal(health.json.paired, false);
  await server.issuer.setMode('ok');
  const back = await server.request('GET', NO_CLI, { ip: server.nextIp() });
  assert.equal(back.status, 200, back.text);
});

test('HTTP T3: 기억한 통행증 — 발급처가 죽은 채 11분 · 59분은 통과, 61분은 503 · 다시 확인에서 401 이면 버린다 · 자기 만료 시각에는 401', { timeout: 60000 }, async (t) => {
  const server = await startServer({ timing: { issuerTimeoutMs: 1500 } });
  t.after(() => server.close());
  const { issuer, clock } = server;
  const pass = server.mintPass({ expInMs: 6 * HOUR });
  const ask = () => server.request('GET', NO_CLI, { token: pass });
  assert.equal((await ask()).status, 200);
  assert.equal(issuer.callsFor(pass).length, 1);
  await issuer.setMode('down');
  clock.advance(9 * MIN);
  assert.equal((await ask()).status, 200, '9분');
  clock.advance(2 * MIN);
  assert.equal((await ask()).status, 200, '11분: 바로 받는다');
  await sleep(100);   // 뒤에서 묻던 것이 실패로 끝나기를 잠깐 기다린다
  clock.advance(48 * MIN - 5000);
  assert.equal((await ask()).status, 200, '59분');
  await sleep(100);
  clock.advance(2 * MIN);
  assertRefusal(await ask(), 'auth_unavailable', { where: '61분', cors: server.origin });
  await issuer.setMode('ok');
  assert.equal((await ask()).status, 200, '발급처가 돌아오면 통과');
  // 11분 뒤: 발급처가 이제 이 통행증을 거절한다 (비밀번호가 바뀌었다)
  clock.advance(11 * MIN);
  await issuer.setMode('refuse-all');
  assert.equal((await ask()).status, 200, '이번 요청은 바로 받고 뒤에서 묻는다');
  await waitFor(() => issuer.callsFor(pass).some((call) => call.mode === 'refuse-all' && call.status === 401), { message: '뒤에서 다시 물은 흔적이 없어요' });
  await waitFor(async () => (await ask()).status === 401, { message: '거절된 통행증이 계속 통과해요' });
  assertRefusal(await ask(), 'pass_invalid', { cors: server.origin });

  // 자기 만료 시각: 기억하고 있어도 그 시각부터는 401 pass_expired (발급처에 다시 묻지 않는다)
  await issuer.setMode('ok');
  const short = server.mintPass({ expInMs: 5 * MIN });
  const second = server.nextIp();
  assert.equal((await server.request('GET', NO_CLI, { token: short, ip: second })).status, 200);
  clock.advance(5 * MIN - 3000);
  assert.equal((await server.request('GET', NO_CLI, { token: short, ip: second })).status, 200, '만료 3초 전');
  clock.advance(3001);
  assertRefusal(await server.request('GET', NO_CLI, { token: short, ip: second }), 'pass_expired', { cors: server.origin });
  assert.equal(issuer.callsFor(short).length, 1);
  const health = await server.request('GET', '/health', { token: short });
  assert.equal(health.json.auth, 'expired');
  assert.equal(health.json.paired, false);
});

test('HTTP: 너무 먼 만료 · 통행증 모양이 아닌 글(짝맞춤 코드 · API 열쇠처럼 보이는 글)은 발급처에 가지 않고 로그에도 없다', { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  assert.equal((await server.request('GET', NO_CLI)).status, 200);   // 자체 점검까지 끝낸 뒤에 센다
  const before = server.issuer.calls().length;
  server.resetCalls();
  // 진짜 열쇠로 서명했지만 13시간 뒤에 끝나는 통행증 — 메이커는 12시간짜리만 만든다
  const far = server.mintPass({ expInMs: 13 * HOUR });
  for (const route of GATED_ROUTES) {
    const r = await server.request(route.method, route.path, { token: far, body: route.body });
    assertRefusal(r, 'pass_invalid', { where: `${route.method} ${route.path}`, cors: server.origin });
  }
  assert.equal(server.issuer.callsFor(far).length, 0, '너무 먼 통행증을 발급처에 보냈어요');
  const farHealth = await server.request('GET', '/health', { token: far });
  assert.equal(farHealth.json.auth, 'invalid');
  // 12시간짜리는 받는다
  assert.equal((await server.request('GET', NO_CLI, { token: server.mintPass({ expInMs: 12 * HOUR }), ip: server.nextIp() })).status, 200);
  const afterValid = server.issuer.calls().length;
  assert.equal(afterValid, before + 1);

  const good = server.pass;
  const [, exp, signature] = good.split('.');
  const notPasses = [
    'ORACLE22', 'A1B2C3D4',                                // 8글자 짝맞춤 코드
    'sk-test-FAKE-not-a-real-key-0000000000000000', 'hf_FAKE_not_a_real_key_000000000000',
    `Bearer ${good}`, `${good}x`, `mk1.${exp}.${signature.toUpperCase()}`, `mk1.${exp}.${signature.slice(1)}`, `MK1.${exp}.${signature}`,
    `${good}, ${good}`, `mk1.${exp}`, `${exp}.${signature}`,
  ];
  for (const token of notPasses) {
    for (const route of [GATED_ROUTES[3], GATED_ROUTES[5]]) {   // 읽기 하나 · 만들기 하나
      const r = await server.request(route.method, route.path, { token, body: route.body });
      assertRefusal(r, 'pass_missing', { where: `${route.method} ${route.path} (${token.slice(0, 12)}…)`, cors: server.origin });
    }
    const health = await server.request('GET', '/health', { token });
    assert.equal(health.status, 200);
    assert.equal(health.json.auth, 'none', token.slice(0, 12));
    assert.equal(health.json.paired, false);
  }
  assert.equal(server.issuer.calls().length, afterValid, '통행증 모양이 아닌 글을 발급처에 보냈어요');
  const log = server.logText();
  for (const token of ['ORACLE22', 'A1B2C3D4', 'sk-test-FAKE', 'hf_FAKE', far, good, signature]) assert.equal(log.includes(token), false, `로그에 남았어요: ${token.slice(0, 16)}`);
  assert.deepEqual(server.cliCommands(), [], 'CLI 를 띄웠어요');
});

test('HTTP: 통행증은 X-Helper-Token 머리말에서만 읽는다 (Authorization · 쿠키 · 주소 · 본문은 보지 않는다)', { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const pass = server.pass;
  assert.equal((await server.request('GET', NO_CLI)).status, 200);
  const elsewhere = [
    ['Authorization', { headers: { authorization: `Bearer ${pass}` } }, NO_CLI],
    ['Cookie', { headers: { cookie: `X-Helper-Token=${pass}; token=${pass}` } }, NO_CLI],
    ['X-Token', { headers: { 'x-token': pass, 'x-auth-token': pass, 'x-maker-token': pass } }, NO_CLI],
    ['주소', {}, `${NO_CLI}?token=${pass}&x-helper-token=${pass}`],
  ];
  for (const [label, options, target] of elsewhere) {
    assertRefusal(await server.request('GET', target, { token: null, ...options }), 'pass_missing', { where: label, cors: server.origin });
  }
  const inBody = await server.request('POST', '/generate', { token: null, body: { ...GATED_ROUTES[5].body, token: pass, 'X-Helper-Token': pass } });
  assertRefusal(inBody, 'pass_missing', { where: '본문', cors: server.origin });
  // 머리말 이름은 대소문자를 가리지 않는다 (HTTP)
  assert.equal((await server.request('GET', NO_CLI, { token: null, headers: { 'X-HELPER-TOKEN': pass } })).status, 200);
});

test('HTTP 예산: 같은 X-Real-IP 로 틀린 통행증 10장 → 11번째(맞는 것이어도)는 503 · 맞는 통행증은 예산을 줄이지 않는다 · 다른 주소는 그대로', { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const mine = server.nextIp();
  // 맞는 통행증은 몇 장이든 통과한다 (「맞다」를 받으면 쓴 한 번을 돌려받는다)
  const known = Array.from({ length: 12 }, () => server.mintPass());
  for (const pass of known) assert.equal((await server.request('GET', NO_CLI, { token: pass, ip: mine })).status, 200);
  for (let n = 0; n < 10; n += 1) {
    assertRefusal(await server.request('GET', NO_CLI, { token: server.mintPass({ key: 'wrong' }), ip: mine }), 'pass_invalid', { where: `틀린 통행증 ${n + 1}`, cors: server.origin });
  }
  const blocked = server.mintPass();
  assertRefusal(await server.request('GET', NO_CLI, { token: blocked, ip: mine }), 'auth_unavailable', { cors: server.origin });
  assert.equal(server.issuer.callsFor(blocked).length, 0);
  // 이미 확인한 통행증은 그대로 통과
  assert.equal((await server.request('GET', NO_CLI, { token: known[0], ip: mine })).status, 200);
  // 소켓 주소는 모두 같아도(127.0.0.1) X-Real-IP 가 다르면 다른 손님이다 — 그 손님의 틀린 통행증은 발급처에 묻고 401 로 답한다
  for (let n = 0; n < 15; n += 1) {
    const wrong = server.mintPass({ key: 'wrong' });
    assertRefusal(await server.request('GET', NO_CLI, { token: wrong, ip: server.nextIp() }), 'pass_invalid', { where: `다른 손님 ${n + 1}`, cors: server.origin });
    assert.equal(server.issuer.callsFor(wrong).length, 1, `다른 손님 ${n + 1}`);
  }
  // 1분 뒤에는 막혔던 통행증도 통과한다
  server.clock.advance(61_000);
  assert.equal((await server.request('GET', NO_CLI, { token: blocked, ip: mine })).status, 200);
});

test('HTTP 예산: X-Real-IP 가 없으면 소켓 주소로 센다 (머리말을 빼서 빠져나갈 수 없다)', { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const statuses = [];
  for (let n = 0; n < 12; n += 1) statuses.push((await server.request('GET', NO_CLI, { token: server.mintPass({ key: 'wrong' }) })).status);   // ip 를 주지 않는다
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 503, 503]);
});

test('HTTP 한 번에 하나: 새 통행증 하나로 50개 요청이 한꺼번에 → 발급처 요청은 1번(+ 자체 점검 2번)', { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  await server.issuer.setMode('slow', { slowMs: 400 });
  server.issuer.resetCalls();
  const pass = server.mintPass();
  const answers = await Promise.all(Array.from({ length: 50 }, () => server.request('GET', NO_CLI, { token: pass })));
  assert.deepEqual([...new Set(answers.map((r) => r.status))], [200], answers.find((r) => r.status !== 200)?.text);
  assert.equal(server.issuer.callsFor(pass).length, 1, '같은 통행증으로 발급처를 여러 번 불렀어요');
  assert.equal(server.issuer.calls().length, 3, '통행증 1번 + 가짜 통행증 2번');
  assert.deepEqual(server.issuer.calls().map((call) => call.signedBy).sort(), ['empty', 'other', 'real']);
});
