// 설정 읽기(spec 6.1 · 3.1) 시험 — loadConfig(env) 와 makeConfig(overrides).
// 환경은 언제나 시험이 만든 객체다: 진짜 process.env 는 넘기지 않는다 (진짜 비밀 값 · 진짜 프로그램 자리에 닿지 않게).
// 기대 값은 spec 의 표에서 옮겨 적었다.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/app.mjs';
import { loadConfig, makeConfig } from '../src/config.mjs';
import { SPEC_MESSAGES, assertRefusal, collectLog, scriptedIssuer, serveApp } from './helpers/gate-util.mjs';

const ACCOUNT = 'maker-team@example.com';
const DEFAULT_ORIGIN = 'https://hamkkebom.github.io';
const DEFAULT_AUTH_URL = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const GOOD_AUTH_URL = 'https://team-fake.supabase.co/functions/v1/seedance-maker';
const BASE = Object.freeze({ SEEDANCE_HF_ACCOUNT: ACCOUNT });
const load = (more = {}) => loadConfig({ ...BASE, ...more });

// spec 3.1 의 설정 모양과 timing 표
const SPEC_KEYS = ['port', 'dataDir', 'allowEphemeral', 'volumeMountPath', 'allowedOrigins', 'authUrl', 'cli', 'account', 'workspace', 'limits',
  'createConcurrency', 'readConcurrency', 'paused', 'drainSeconds', 'seedSecret', 'problems', 'timing'];
const SPEC_TIMING = Object.freeze({
  issuerTimeoutMs: 4500, authFreshMs: 600000, authStaleMs: 3600000, authNegativeMs: 60000, selfTestEveryMs: 21600000,
  createWaitMs: 45000, readWaitMs: 20000, cliKillMs: 90000, createKillMs: 170000, killGraceMs: 30000, closeGraceMs: 5000,
  responseDeadlineMs: 200000, readDeadlineMs: 45000, bodyDeadlineMs: 285000, bodyIdleMs: 60000, largeBodyWaitMs: 20000,
  accountTtlMs: 20000, workspaceTtlMs: 60000, listTtlMs: 5000, jobTtlMs: 5000, costTtlMs: 600000, staleServeMs: 60000,
  refreshWindowMs: 120000, reverifyMs: 21600000, lostRecheckMs: 300000, replayTtlMs: 900000, unknownBlockMs: 120000,
  // 거절한 요청의 연결을 열어 두는 시간 · 콘티 그림 한 장을 받는 시간 (gate 시험은 이 길을 짧게 줄여서 보므로 운영 값은 여기서 지킨다)
  rejectLingerMs: 15000, imageFetchMs: 60000,
});

// spec 6.1: https · 호스트가 .supabase.co 로 끝남 · 경로가 /functions/v1/seedance-maker 로 끝남
function acceptableAuthUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname.endsWith('.supabase.co') && u.pathname.replace(/\/+$/, '').endsWith('/functions/v1/seedance-maker') && !u.username && !u.password;
  } catch { return false; }
}

const tempDir = (t, tag) => {
  const dir = mkdtempSync(path.join(tmpdir(), `seedance-config-test-${tag}-`));   // seedance-server- 로 시작하면 서버가 「남은 사진 폴더」로 지운다
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
};

// 자리(폴더 · 파일)는 같은 곳을 가리키면 된다 — spec 은 적힌 그대로 둘지 절대 경로로 풀지를 정하지 않는다
function samePlace(actual, expected, message) {
  assert.equal(typeof actual, 'string', message);
  assert.equal(path.resolve(actual), path.resolve(expected), message);
}
// 씨앗이 설정에 담겼는지 — 넣은 글 그대로이거나, 풀어 둔 같은 JSON 이면 된다 (spec 은 어느 쪽인지 정하지 않는다)
function holdsSeed(kept, seed, entered = seed) {
  const text = String(kept).trim();
  if (text === entered || text === seed) return true;
  try { assert.deepEqual(JSON.parse(text), JSON.parse(seed)); return true; } catch { return false; }
}

/* ---------- 기본값 · 모양 ---------- */
test('loadConfig: 변수를 안 쓰면 spec 6.1 의 기본값이다', () => {
  const env = { ...BASE };
  const config = loadConfig(env);
  assert.equal(config.port, 8080);
  samePlace(config.dataDir, '/data', '자료 폴더의 기본값은 /data');
  assert.equal(config.allowEphemeral, false);
  assert.ok(!config.volumeMountPath, '볼륨 변수가 없으면 볼륨 자리도 없다');
  assert.deepEqual(config.allowedOrigins, [DEFAULT_ORIGIN]);
  assert.equal(config.authUrl, DEFAULT_AUTH_URL);
  assert.equal(config.account, ACCOUNT);
  assert.ok(!config.workspace, '작업 공간은 안 쓰면 비어 있다');
  assert.deepEqual(config.limits, { videos: 30, seconds: 600, boards: 40, credits: null, jobCredits: null });
  assert.equal(config.createConcurrency, 2);
  assert.equal(config.readConcurrency, 3);
  assert.equal(config.paused, false);
  assert.equal(config.drainSeconds, 20);
  assert.equal(config.seedSecret, '');
  assert.deepEqual(config.problems, []);
  assert.deepEqual(config.cli.prefixArgs, []);
  assert.ok(!config.cli.command, 'PATH 를 주지 않았으니 프로그램을 찾지 못한다');
  assert.ok(!config.cli.expectedVersion);
  assert.deepEqual(env, BASE, '넘겨받은 환경을 바꾸지 않는다 (씨앗 변수만 지운다)');
});

test('loadConfig: 설정의 모양이 spec 3.1 과 같다 (열쇠 · 값의 종류)', () => {
  const config = load({ SEEDANCE_HF_WORKSPACE: 'Maker Team', SEEDANCE_HF_CLI_VERSION: '1.1.20', SEEDANCE_HF_CLI: '/usr/local/bin/fake-program' });
  for (const key of SPEC_KEYS) assert.ok(Object.hasOwn(config, key), `설정에 ${key} 가 없어요`);
  for (const key of ['videos', 'seconds', 'boards', 'credits', 'jobCredits']) assert.ok(Object.hasOwn(config.limits, key), `limits.${key} 가 없어요`);
  for (const key of ['command', 'prefixArgs', 'expectedVersion']) assert.ok(Object.hasOwn(config.cli, key), `cli.${key} 가 없어요`);
  samePlace(config.cli.command, '/usr/local/bin/fake-program', 'SEEDANCE_HF_CLI 로 적은 자리');
  assert.equal(config.cli.expectedVersion, '1.1.20');
  assert.equal(config.workspace, 'Maker Team');
  assert.ok(Array.isArray(config.allowedOrigins) && Array.isArray(config.problems) && Array.isArray(config.cli.prefixArgs));
  for (const key of ['port', 'createConcurrency', 'readConcurrency', 'drainSeconds']) assert.ok(Number.isInteger(config[key]), key);
  for (const key of ['allowEphemeral', 'paused']) assert.equal(typeof config[key], 'boolean', key);
  for (const key of ['dataDir', 'authUrl', 'account', 'workspace', 'seedSecret']) assert.equal(typeof config[key], 'string', key);
});

test('loadConfig: timing 은 spec 3.1 의 표 그대로다', () => {
  const { timing } = load();
  for (const [name, value] of Object.entries(SPEC_TIMING)) assert.equal(timing[name], value, `timing.${name}`);
  assert.deepEqual(makeConfig({ dataDir: path.join(tmpdir(), 'unused') }).timing, timing, 'makeConfig 의 기본 timing 도 같다');
});

test('loadConfig: 돌려준 설정은 속까지 얼어 있다', () => {
  const config = load({ SEEDANCE_ALLOWED_ORIGINS: 'https://a.example.com,https://b.example.com' });
  for (const part of [config, config.limits, config.timing, config.cli, config.cli.prefixArgs, config.allowedOrigins, config.problems]) assert.ok(Object.isFrozen(part));
  assert.throws(() => { config.port = 1; }, TypeError);
  assert.throws(() => { config.paused = false; }, TypeError);
  assert.throws(() => { config.limits.videos = 9999; }, TypeError);
  assert.throws(() => { config.timing.issuerTimeoutMs = 1; }, TypeError);
  assert.throws(() => { config.allowedOrigins.push('https://evil.example'); }, TypeError);
  assert.throws(() => { config.problems.length = 0; }, TypeError);
  assert.throws(() => { config.cli.command = 'x'; }, TypeError);
  assert.equal(config.limits.videos, 30);
  assert.deepEqual(config.allowedOrigins, ['https://a.example.com', 'https://b.example.com']);
});

/* ---------- 로그인 씨앗 ---------- */
test('loadConfig: 씨앗은 한 번 읽고 환경에서 지운다 — 설정이 온전하든 문제가 있든', () => {
  const seed = JSON.stringify({ access_token: 'fake-access-config-test', auth_version: 2, expires_at: 1900000000, refresh_token: 'fake-refresh-config-test', scope: 'openid', token_type: 'Bearer' });
  const cases = [
    ['온전한 설정', { ...BASE }],
    ['계정이 빠진 설정', {}],
    ['숫자가 틀린 설정', { ...BASE, PORT: 'abc', SEEDANCE_HF_DAILY_LIMIT: '-1' }],
    ['주소가 틀린 설정', { ...BASE, MAKER_AUTH_URL: 'http://plain.example/functions/v1/seedance-maker' }],
  ];
  for (const [label, base] of cases) {
    const env = { ...base, HIGGSFIELD_CREDENTIALS_JSON: seed, OTHER_VARIABLE: 'kept' };
    const config = loadConfig(env);
    assert.equal(Object.hasOwn(env, 'HIGGSFIELD_CREDENTIALS_JSON'), false, `${label}: 씨앗 변수가 환경에 남아 있어요`);
    assert.equal(env.HIGGSFIELD_CREDENTIALS_JSON, undefined, label);
    assert.ok(holdsSeed(config.seedSecret, seed), `${label}: 씨앗이 설정(seedSecret)에 담기지 않았어요`);
    assert.equal(env.OTHER_VARIABLE, 'kept', '다른 변수는 지우지 않는다');
    // 같은 환경으로 다시 읽으면 씨앗은 없다 (한 번만 읽는다)
    assert.equal(loadConfig(env).seedSecret, '', label);
  }
  // 빈 씨앗 변수도 지운다
  const blank = { ...BASE, HIGGSFIELD_CREDENTIALS_JSON: '' };
  assert.equal(loadConfig(blank).seedSecret, '');
  assert.equal(Object.hasOwn(blank, 'HIGGSFIELD_CREDENTIALS_JSON'), false);
  // base64 로 넣은 씨앗도 담고(넣은 글 그대로이거나 풀어 둔 JSON) 지운다
  const asBase64 = Buffer.from(seed, 'utf8').toString('base64');
  const encoded = { ...BASE, HIGGSFIELD_CREDENTIALS_JSON: asBase64 };
  assert.ok(holdsSeed(loadConfig(encoded).seedSecret, seed, asBase64), 'base64 로 넣은 씨앗이 설정에 담기지 않았어요');
  assert.equal(Object.hasOwn(encoded, 'HIGGSFIELD_CREDENTIALS_JSON'), false);
});

test('loadConfig: 값을 어디에도 찍지 않는다 (stdout · stderr · console) — 틀린 값도', () => {
  const env = {
    SEEDANCE_HF_ACCOUNT: 'canary-account@example.com', SEEDANCE_HF_WORKSPACE: 'canary-workspace-name',
    HIGGSFIELD_CREDENTIALS_JSON: '{"refresh_token":"canary-seed-refresh","access_token":"canary-seed-access"}',
    MAKER_AUTH_URL: 'https://canary-auth.example/functions/v1/seedance-maker', SEEDANCE_ALLOWED_ORIGINS: 'https://canary-origin.example/path, canary-not-an-origin',
    SEEDANCE_HF_DAILY_LIMIT: 'canary-limit', PORT: 'canary-port', SEEDANCE_HF_CLI: '/canary/program/path', SEEDANCE_DATA_DIR: '/canary-data-dir',
    SEEDANCE_CREATE_CONCURRENCY: '77', RAILWAY_DEPLOYMENT_DRAINING_SECONDS: 'canary-drain', SEEDANCE_PAUSED: 'canary-paused',
  };
  const written = [];
  const real = { out: process.stdout.write, err: process.stderr.write, log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const grab = (...parts) => { written.push(parts.map(String).join(' ')); return true; };
  let config;
  try {   // loadConfig 는 한 번에 끝난다(기다림 없음) → 그사이 시험 보고서가 끼어들지 않는다
    process.stdout.write = grab; process.stderr.write = grab;
    console.log = grab; console.info = grab; console.warn = grab; console.error = grab; console.debug = grab;
    config = loadConfig(env);
  } finally {
    process.stdout.write = real.out; process.stderr.write = real.err;
    console.log = real.log; console.info = real.info; console.warn = real.warn; console.error = real.error; console.debug = real.debug;
  }
  assert.doesNotMatch(written.join('\n'), /canary/i, '설정을 읽으며 값을 찍었어요');
  assert.deepEqual(config.problems, ['config'], 'problems 에는 코드만 담는다');
  // 받지 않은 값은 쓰이는 자리에 들어가지 않는다 (닫힌 쪽으로): 틀린 주소 · 출처가 아닌 것 · 숫자가 아닌 것
  assert.equal(String(config.authUrl).includes('canary-auth.example'), false, '받지 않은 확인 주소를 쓰고 있어요');
  for (const junk of ['canary-not-an-origin', 'https://canary-origin.example/path']) assert.equal(config.allowedOrigins.includes(junk), false, `출처가 아닌 것이 허용 목록에 들어갔어요: ${junk}`);
  assert.ok(Number.isInteger(config.port), `port: ${config.port}`);
  assert.ok(Number.isFinite(config.limits.videos), `limits.videos: ${config.limits.videos}`);
  assert.ok(Number.isFinite(config.drainSeconds), `drainSeconds: ${config.drainSeconds}`);
  assert.equal(typeof config.paused, 'boolean');
});

/* ---------- 통행증 확인 주소 ---------- */
test('MAKER_AUTH_URL: 정해진 모양이 아니면 config 문제이고, 그 주소는 쓰지 않는다 (닫힌 쪽으로)', () => {
  const bad = [
    'http://team-fake.supabase.co/functions/v1/seedance-maker',                 // https 가 아님
    'https://team-fake.supabase.co.evil.example/functions/v1/seedance-maker',   // 끝이 .supabase.co 가 아님
    'https://evilsupabase.co/functions/v1/seedance-maker',                      // 점 없이 붙인 이름
    'https://supabase.co/functions/v1/seedance-maker',                          // 「.supabase.co」로 끝나지 않는다
    'https://team-fake.supabase.co@evil.example/functions/v1/seedance-maker',   // 사용자 이름 자리에 숨긴 호스트
    'https://evil.example\\.supabase.co/functions/v1/seedance-maker',           // 역슬래시로 숨긴 호스트
    'https://evil.example/functions/v1/seedance-maker',
    'https://evil.example/?x=.supabase.co/functions/v1/seedance-maker',
    'https://team-fake.supabase.co/functions/v1/other-function',
    'https://team-fake.supabase.co/functions/v1/seedance-maker-evil',
    'https://team-fake.supabase.co/functions/v1/seedance-maker/extra',
    'https://team-fake.supabase.co/functions/v1/',
    'https://team-fake.supabase.co',
    'ftp://team-fake.supabase.co/functions/v1/seedance-maker',
    'file:///functions/v1/seedance-maker',
    'team-fake.supabase.co/functions/v1/seedance-maker',                        // 주소가 아님 (방식 없음)
    '//team-fake.supabase.co/functions/v1/seedance-maker',
    'not a url',
  ];
  for (const value of bad) {
    const config = load({ MAKER_AUTH_URL: value });
    assert.ok(config.problems.includes('config'), `「${value}」 → problems 에 config 가 있어야 해요 (${JSON.stringify(config.problems)})`);
    assert.notEqual(config.authUrl, value, `「${value}」 를 그대로 쓰면 안 돼요`);
    assert.ok(!config.authUrl || acceptableAuthUrl(config.authUrl), `「${value}」 → 쓸 주소가 정해진 모양이 아니에요: ${config.authUrl}`);
    assert.equal(/evil|plain|ftp:|file:/.test(String(config.authUrl || '')), false, `「${value}」 → ${config.authUrl}`);
  }
});

test('MAKER_AUTH_URL: 정해진 모양이면 그대로 쓰고 문제가 없다', () => {
  const config = load({ MAKER_AUTH_URL: GOOD_AUTH_URL });
  assert.deepEqual(config.problems, []);
  assert.equal(config.authUrl, GOOD_AUTH_URL);
  assert.deepEqual(load({ MAKER_AUTH_URL: DEFAULT_AUTH_URL }).problems, []);
  // 받은 주소는 어느 것이든 「…/session」을 붙일 수 있는 모양이다
  for (const value of [GOOD_AUTH_URL, DEFAULT_AUTH_URL]) {
    const { authUrl } = load({ MAKER_AUTH_URL: value });
    assert.equal(new URL(`${authUrl}/session`).pathname, '/functions/v1/seedance-maker/session');
  }
});

/* ---------- 계정 ---------- */
test('SEEDANCE_HF_ACCOUNT: 꼭 있어야 한다(없으면 config) · 소문자로 바꾼다', () => {
  assert.ok(loadConfig({}).problems.includes('config'), '계정이 없으면 config 문제');
  assert.ok(loadConfig({ SEEDANCE_HF_ACCOUNT: '' }).problems.includes('config'));
  assert.ok(loadConfig({ SEEDANCE_HF_ACCOUNT: '   ' }).problems.includes('config'));
  const mixed = loadConfig({ SEEDANCE_HF_ACCOUNT: 'Maker-Team@Example.COM' });
  assert.equal(mixed.account, ACCOUNT);
  assert.deepEqual(mixed.problems, []);
  // 계정이 빠져도 다른 값은 그대로 읽는다 (문제 하나 때문에 나머지를 잃지 않는다)
  const partial = loadConfig({ SEEDANCE_HF_DAILY_LIMIT: '5', SEEDANCE_PAUSED: '1' });
  assert.equal(partial.limits.videos, 5);
  assert.equal(partial.paused, true);
});

/* ---------- 숫자 ---------- */
test('숫자 변수: 읽을 수 없거나 범위를 벗어나면 config 문제다 — 조용히 기본값으로 넘어가지 않는다', () => {
  const table = [
    ['PORT', ['abc', '-1', '65536', '70000', '80.5', '8080abc'], (c) => c.port],
    ['SEEDANCE_HF_DAILY_LIMIT', ['abc', '-1', 'NaN', '10abc', '3 0'], (c) => c.limits.videos],
    ['SEEDANCE_HF_DAILY_SECONDS', ['abc', '-600', 'NaN', '600s'], (c) => c.limits.seconds],
    ['SEEDANCE_HF_DAILY_BOARDS', ['abc', '-1', 'NaN', '40장'], (c) => c.limits.boards],
    ['SEEDANCE_HF_DAILY_CREDITS', ['abc', '-5', 'NaN', '5,000'], (c) => c.limits.credits],
    ['SEEDANCE_HF_MAX_JOB_CREDITS', ['abc', '-5', 'NaN', '300크레딧'], (c) => c.limits.jobCredits],
    ['SEEDANCE_CREATE_CONCURRENCY', ['0', '5', '99', '-1', 'abc'], (c) => c.createConcurrency],   // 1–4
    ['RAILWAY_DEPLOYMENT_DRAINING_SECONDS', ['x', 'NaN', '200s'], (c) => c.drainSeconds],   // 음수는 넣지 않았다: spec 에 범위가 없고 max(5, n − 10) 은 음수에도 값이 있다
  ];
  for (const [name, values, read] of table) {
    for (const value of values) {
      const config = load({ [name]: value });
      assert.ok(config.problems.includes('config'), `${name}=${value} → config 문제여야 해요 (${JSON.stringify(config.problems)})`);
      const got = read(config);
      assert.ok(got === null || Number.isFinite(got), `${name}=${value} → 설정에 숫자가 아닌 값이 들어갔어요: ${got}`);
    }
  }
  // 코드는 한 번만 (같은 문제를 여러 번 적지 않는다)
  const many = load({ PORT: 'abc', SEEDANCE_HF_DAILY_LIMIT: '-1', SEEDANCE_CREATE_CONCURRENCY: '9' });
  assert.deepEqual(many.problems, ['config']);
});

// README 7 의 「넣을 수 있는 값」 표를 못 박는다: 수 한도는 0 이상의 정수(0 = 그 종류를 아예 못 만든다),
// 크레딧 한도는 0.01 이상의 소수도 되고 0 은 설정 문제(S-3)다 — 크레딧을 막으려면 0 이 아니라 SEEDANCE_PAUSED=1 을 쓴다
test('한도 변수가 받는 값: 수 한도는 0 이상 정수, 크레딧 한도는 0.01 이상(소수 가능) — 크레딧 0 은 config 문제', () => {
  for (const name of ['SEEDANCE_HF_DAILY_CREDITS', 'SEEDANCE_HF_MAX_JOB_CREDITS']) {
    const key = name === 'SEEDANCE_HF_DAILY_CREDITS' ? 'credits' : 'jobCredits';
    for (const [value, expected] of [['12.5', 12.5], ['0.01', 0.01], ['300', 300]]) {
      const config = load({ [name]: value });
      assert.equal(config.limits[key], expected, `${name}=${value}`);
      assert.deepEqual(config.configIssues, [], `${name}=${value} 는 올바른 값이에요`);
      assert.deepEqual(config.problems, [], `${name}=${value}`);
    }
    for (const value of ['0', '0.0', '0.001']) {
      const config = load({ [name]: value });
      assert.ok(config.configIssues.includes(name), `${name}=${value} → configIssues 에 이름이 있어야 해요 (${JSON.stringify(config.configIssues)})`);
      assert.ok(config.problems.includes('config'), `${name}=${value} → config 문제`);
    }
  }
  for (const [name, key] of [['SEEDANCE_HF_DAILY_LIMIT', 'videos'], ['SEEDANCE_HF_DAILY_SECONDS', 'seconds'], ['SEEDANCE_HF_DAILY_BOARDS', 'boards']]) {
    const zero = load({ [name]: '0' });
    assert.equal(zero.limits[key], 0, `${name}=0 은 그 종류를 막는 값이에요`);
    assert.deepEqual(zero.configIssues, [], `${name}=0 은 올바른 값이에요`);
    assert.deepEqual(zero.problems, [], `${name}=0`);
    const decimal = load({ [name]: '2.5' });
    assert.ok(decimal.configIssues.includes(name), `${name}=2.5 → 수 한도에 소수는 config 문제여야 해요`);
  }
});

test('숫자 변수: 맞는 값은 그대로 쓴다 · 안 쓴 변수는 기본값 (문제 없음)', () => {
  const config = load({
    PORT: '3000', SEEDANCE_HF_DAILY_LIMIT: '5', SEEDANCE_HF_DAILY_SECONDS: '120', SEEDANCE_HF_DAILY_BOARDS: '7',
    SEEDANCE_HF_DAILY_CREDITS: '5000', SEEDANCE_HF_MAX_JOB_CREDITS: '300', SEEDANCE_CREATE_CONCURRENCY: '4',
  });
  assert.deepEqual(config.problems, []);
  assert.equal(config.port, 3000);
  assert.deepEqual(config.limits, { videos: 5, seconds: 120, boards: 7, credits: 5000, jobCredits: 300 });
  assert.equal(config.createConcurrency, 4);
  assert.equal(load({ SEEDANCE_CREATE_CONCURRENCY: '1' }).createConcurrency, 1);
  assert.deepEqual(load({ SEEDANCE_CREATE_CONCURRENCY: '1' }).problems, []);
  assert.equal(load({ PORT: '65535' }).port, 65535);
  assert.equal(load({ PORT: ' 8081 ' }).port, 8081, '앞뒤 빈칸은 봐준다');
});

test('RAILWAY_DEPLOYMENT_DRAINING_SECONDS: 끄기 기다림은 max(5, n − 10)초, 안 쓰면 20초', () => {
  const table = [[undefined, 20], ['200', 190], ['30', 20], ['16', 6], ['15', 5], ['10', 5], ['0', 5]];
  for (const [value, expected] of table) {
    const config = value === undefined ? load() : load({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS: value });
    assert.equal(config.drainSeconds, expected, `n=${value}`);
    assert.deepEqual(config.problems, [], `n=${value}`);
  }
});

/* ---------- 스위치 ---------- */
test('SEEDANCE_PAUSED · SEEDANCE_ALLOW_EPHEMERAL: 「1」일 때만 켜진다', () => {
  assert.equal(load().paused, false);
  const paused = load({ SEEDANCE_PAUSED: '1' });
  assert.equal(paused.paused, true);
  assert.deepEqual(paused.problems, []);
  assert.equal(load().allowEphemeral, false);
  assert.equal(load({ SEEDANCE_ALLOW_EPHEMERAL: '1' }).allowEphemeral, true);
  assert.equal(load({ SEEDANCE_ALLOW_EPHEMERAL: '0' }).allowEphemeral, false);
  assert.equal(load({ SEEDANCE_ALLOW_EPHEMERAL: '' }).allowEphemeral, false);
  // 볼륨 없이 도는 것은 「1」이라고 또렷이 쓴 때만이다 (true · yes 같은 말로는 켜지지 않는다)
  for (const value of ['true', 'yes', 'on', '2']) assert.equal(load({ SEEDANCE_ALLOW_EPHEMERAL: value }).allowEphemeral, false, value);
  // 못 알아보는 값을 써도 죽지 않고, 멈춤 값은 참 · 거짓 가운데 하나다
  for (const value of ['true', 'yes', '2', 'off']) assert.equal(typeof load({ SEEDANCE_PAUSED: value }).paused, 'boolean', value);
});

/* ---------- 허용 출처 ---------- */
test('SEEDANCE_ALLOWED_ORIGINS: 쉼표 목록 · 글자 그대로 · 하나하나가 출처 모양이어야 한다', () => {
  assert.deepEqual(load().allowedOrigins, [DEFAULT_ORIGIN]);
  const two = load({ SEEDANCE_ALLOWED_ORIGINS: ' https://a.example.com , http://localhost:5500 ' });
  assert.deepEqual(two.allowedOrigins, ['https://a.example.com', 'http://localhost:5500']);
  assert.deepEqual(two.problems, []);
  assert.deepEqual(load({ SEEDANCE_ALLOWED_ORIGINS: DEFAULT_ORIGIN }).allowedOrigins, [DEFAULT_ORIGIN]);
  // 출처가 아닌 것이 섞이면 문제로 남기고, 그것은 허용 목록에 넣지 않는다
  for (const junk of ['*', 'null', 'not-a-url', 'https://', 'hamkkebom.github.io', 'https://a.example.com/maker/index.html']) {
    const config = load({ SEEDANCE_ALLOWED_ORIGINS: `https://a.example.com,${junk}` });
    assert.ok(config.problems.includes('config'), `「${junk}」 → config 문제여야 해요`);
    assert.equal(config.allowedOrigins.includes(junk), false, `「${junk}」 가 허용 목록에 들어갔어요`);
    assert.equal(config.allowedOrigins.includes('*'), false);
    assert.equal(config.allowedOrigins.includes('null'), false);
  }
});

test('SEEDANCE_ALLOWED_ORIGINS: 쓸 수 있는 출처가 하나도 없는 값(「,」)은 조용히 넘어가지 않는다', () => {
  // spec 은 이 경우를 말하지 않는다. 가장 방어적인 읽기: 변수를 썼는데 출처가 0개면 기본값으로 돌아가거나 config 문제로 알린다.
  // (빈 목록 + 문제 없음이면 /health 는 「준비 됨」인데 어떤 메이커도 들어오지 못한다)
  for (const value of [',', ' , ', ',,,']) {
    const config = load({ SEEDANCE_ALLOWED_ORIGINS: value });
    assert.ok(config.allowedOrigins.length > 0 || config.problems.includes('config'),
      `SEEDANCE_ALLOWED_ORIGINS=「${value}」 → 허용 출처 ${JSON.stringify(config.allowedOrigins)}, problems ${JSON.stringify(config.problems)}`);
  }
});

/* ---------- 자료 폴더 · 프로그램 자리 ---------- */
test('SEEDANCE_DATA_DIR: 안 쓰면 볼륨 자리, 그것도 없으면 /data', () => {
  samePlace(load().dataDir, '/data', '둘 다 없으면 /data');
  const volumeOnly = load({ RAILWAY_VOLUME_MOUNT_PATH: '/vol' });
  samePlace(volumeOnly.dataDir, '/vol', '자료 폴더를 안 쓰면 볼륨 자리');
  samePlace(volumeOnly.volumeMountPath, '/vol', '볼륨 자리');
  const both = load({ RAILWAY_VOLUME_MOUNT_PATH: '/vol', SEEDANCE_DATA_DIR: '/vol/seedance' });
  samePlace(both.dataDir, '/vol/seedance', '적어 준 자료 폴더가 먼저다');
  samePlace(both.volumeMountPath, '/vol', '볼륨 자리');
  const noVolume = load({ SEEDANCE_DATA_DIR: '/elsewhere' });
  samePlace(noVolume.dataDir, '/elsewhere', '적어 준 자료 폴더');
  assert.ok(!noVolume.volumeMountPath, '볼륨 변수가 없으면 볼륨 자리도 없다');
});

test('프로그램 자리: SEEDANCE_HF_CLI 가 먼저, 없으면 PATH 에서 higgsfield 만 찾는다 (실행하지는 않는다)', (t) => {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const empty = tempDir(t, 'path-a'), withLong = tempDir(t, 'path-b'), withShort = tempDir(t, 'path-c');
  // 빈 파일이다 — 이름만 같다. 진짜 프로그램이 아니다 (PATH 에서 「실행 파일」만 찾는 구현도 지나가도록 실행 표시는 해 둔다)
  writeFileSync(path.join(withLong, `higgsfield${exe}`), '', { mode: 0o755 });
  // hf · hf.exe 는 다른 프로그램(Hugging Face 의 hf)도 쓰는 이름이다 — 두 모양을 다 놓아 두어도 고르지 않아야 한다
  writeFileSync(path.join(withShort, 'hf'), '', { mode: 0o755 });
  writeFileSync(path.join(withShort, 'hf.exe'), '', { mode: 0o755 });
  const join = (...dirs) => dirs.join(path.delimiter);
  samePlace(load({ PATH: join(empty, withLong) }).cli.command, path.join(withLong, `higgsfield${exe}`), 'PATH 에서 higgsfield 를 찾는다');
  assert.equal(load({ PATH: join(empty, withShort) }).cli.command, '', 'PATH 에 hf · hf.exe 만 있으면 고르지 않는다 (program_missing)');
  samePlace(load({ PATH: join(withShort, withLong) }).cli.command, path.join(withLong, `higgsfield${exe}`), 'hf 가 앞 폴더에 있어도 뒤의 higgsfield 를 고른다');
  assert.ok(!load({ PATH: empty }).cli.command, '어디에도 없으면 빈 값');
  assert.ok(!load({ PATH: '' }).cli.command);
  samePlace(load({ PATH: join(withLong), SEEDANCE_HF_CLI: '/fixed/place/program' }).cli.command, '/fixed/place/program', 'SEEDANCE_HF_CLI 가 PATH 보다 먼저다');
  assert.deepEqual(load({ PATH: join(empty, withLong) }).problems, [], '프로그램을 찾았는지는 config 문제가 아니다 (없으면 program_missing)');
  assert.deepEqual(load({ PATH: empty }).problems, []);
});

/* ---------- makeConfig ---------- */
test('makeConfig: dataDir 이 꼭 있어야 하고, 같은 모양에 시험용 기본값을 준다', () => {
  assert.throws(() => makeConfig({}));
  assert.throws(() => makeConfig());
  assert.throws(() => makeConfig({ dataDir: '' }));
  const dataDir = path.join(tmpdir(), 'seedance-config-test-unused');
  const made = makeConfig({ dataDir });
  const loaded = load();
  assert.deepEqual(Object.keys(made).sort(), Object.keys(loaded).sort(), 'loadConfig 와 같은 열쇠');
  for (const part of ['limits', 'cli', 'timing']) assert.deepEqual(Object.keys(made[part]).sort(), Object.keys(loaded[part]).sort(), part);
  assert.equal(made.allowEphemeral, true, '시험용 기본값: 볼륨 없이 돈다');
  samePlace(made.dataDir, dataDir, '넘겨준 자료 폴더');
  assert.deepEqual(made.problems, []);
  assert.deepEqual(made.limits, { videos: 30, seconds: 600, boards: 40, credits: null, jobCredits: null });
  assert.equal(made.readConcurrency, 3);
  assert.equal(made.paused, false);
  assert.equal(made.seedSecret, '');
});

test('makeConfig: timing · limits · cli 는 기본값 위에 합친다', () => {
  const dataDir = path.join(tmpdir(), 'seedance-config-test-unused');
  const made = makeConfig({ dataDir, timing: { listTtlMs: 50, issuerTimeoutMs: 300 }, limits: { videos: 2 }, cli: { command: 'x' }, paused: true, problems: ['config'] });
  assert.equal(made.timing.listTtlMs, 50);
  assert.equal(made.timing.issuerTimeoutMs, 300);
  for (const [name, value] of Object.entries(SPEC_TIMING)) {
    if (name !== 'listTtlMs' && name !== 'issuerTimeoutMs') assert.equal(made.timing[name], value, `timing.${name}`);
  }
  assert.deepEqual(made.limits, { videos: 2, seconds: 600, boards: 40, credits: null, jobCredits: null });
  assert.equal(made.cli.command, 'x');
  assert.deepEqual(made.cli.prefixArgs, []);
  assert.equal(made.paused, true);
  assert.deepEqual(made.problems, ['config']);
  // 두 설정은 서로 물들지 않는다
  const other = makeConfig({ dataDir });
  assert.equal(other.timing.listTtlMs, SPEC_TIMING.listTtlMs);
  assert.equal(other.limits.videos, 30);
});

/* ---------- 설정 → 서버 ---------- */
// loadConfig 가 만든 설정으로 앱을 띄운다. 프로그램 자리는 「없는 파일」이다 → 아무것도 띄우지 않는다 (program_missing)
async function bootFromEnv(t, more, fetchImpl) {
  const dataDir = tempDir(t, 'app');
  const env = { SEEDANCE_DATA_DIR: dataDir, SEEDANCE_ALLOW_EPHEMERAL: '1', SEEDANCE_HF_CLI: path.join(dataDir, 'no-such-program'), ...more };
  const config = loadConfig(env);
  const logged = collectLog();
  const app = createApp({ config, log: logged.log, fetchImpl });
  await app.start();
  const http = await serveApp(app);
  t.after(async () => { await http.close(); await app.stop({ drainMs: 0 }); });
  return { config, app, http, logged };
}
const ORIGIN = ['Origin', DEFAULT_ORIGIN];
const fakePass = () => `mk1.${Date.now() + 3_600_000}.${'ab'.repeat(32)}`;   // 모양만 통행증 (어디서도 받아 주지 않는다)

test('설정 → 서버: 받지 않은 확인 주소로는 통행증을 한 번도 보내지 않는다', { timeout: 30000 }, async (t) => {
  const asked = [];
  const fetchImpl = async (url) => { asked.push(String(url)); return new Response('{"ok":true}', { status: 200 }); };
  for (const value of ['https://evil.example/functions/v1/seedance-maker', 'http://team-fake.supabase.co/functions/v1/seedance-maker', 'https://team-fake.supabase.co.evil.example/functions/v1/seedance-maker']) {
    const { http, logged } = await bootFromEnv(t, { ...BASE, MAKER_AUTH_URL: value }, fetchImpl);
    const r = await http.request('GET', '/list', { headers: [ORIGIN, ['X-Helper-Token', fakePass()]] });
    assert.equal(r.status, 503, `${value}: ${r.text}`);
    assert.ok(['config', 'auth_unavailable'].includes(r.json.code), `${value}: ${r.text}`);
    assert.equal(r.json.error, SPEC_MESSAGES[r.json.code][2]);
    const health = await http.request('GET', '/health', { headers: [['X-Helper-Token', fakePass()]] });
    assert.equal(health.status, 200, health.text);
    assert.ok(health.json.problems.includes('config'), health.text);
    assert.equal(health.json.ready, false);
    assert.notEqual(health.json.auth, 'ok');
    assert.deepEqual(asked, [], `받지 않은 주소(${value})로 통행증을 보냈어요`);
    assert.equal(logged.text().includes(new URL(value).host), false, '받지 않은 주소를 로그에 찍었어요');
    // 통행증이 없으면 여전히 401 (통행증 확인이 준비 상태보다 먼저다)
    assertRefusal(await http.request('GET', '/list', { headers: [ORIGIN] }), 'pass_missing', { cors: DEFAULT_ORIGIN });
  }
});

test('설정 → 서버: 받은 확인 주소는 그대로 「…/session」에 묻는다 · 계정이 빠지면 503 config', { timeout: 30000 }, async (t) => {
  const issuer = scriptedIssuer({ now: Date.now, authUrl: GOOD_AUTH_URL });
  // 계정 없음 → config (안내 번호 S-3). 통행증은 맞다
  const broken = await bootFromEnv(t, { MAKER_AUTH_URL: GOOD_AUTH_URL }, issuer.fetchImpl);
  const pass = issuer.mint();
  const refused = await broken.http.request('GET', '/list', { headers: [ORIGIN, ['X-Helper-Token', pass]] });
  assertRefusal(refused, 'config', { cors: DEFAULT_ORIGIN });
  assert.ok(issuer.callsFor(pass).length >= 1, '통행증은 발급처에 물었다');
  for (const call of issuer.calls()) assert.equal(call.url, `${GOOD_AUTH_URL}/session`);
  const health = await broken.http.request('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.problems[0], 'config', health.text);
  assert.equal(health.json.notice, SPEC_MESSAGES.config[2]);
  // 계정까지 맞으면 config 문제는 없다 — 남는 것은 「프로그램 없음」뿐이다 (S-7)
  const fine = await bootFromEnv(t, { ...BASE, MAKER_AUTH_URL: GOOD_AUTH_URL }, issuer.fetchImpl);
  assertRefusal(await fine.http.request('GET', '/list', { headers: [ORIGIN, ['X-Helper-Token', issuer.mint()]] }), 'program_missing', { cors: DEFAULT_ORIGIN });
  const fineHealth = await fine.http.request('GET', '/health');
  assert.deepEqual(fineHealth.json.problems, ['program_missing'], fineHealth.text);
  assert.equal(fineHealth.json.cli, false);
});
