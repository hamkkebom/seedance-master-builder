// 문장 목록(spec 4.4)과 금지 낱말(spec 0) 시험.
//   · 목록: 모든 코드에 상태 · 문장이 있고 spec 의 표와 한 글자도 다르지 않다. 401 은 통행증 문제 세 가지뿐이다
//   · 금지 낱말: 목록의 문장, 숫자를 채운 문장, Higgsfield 가 한 말을 옮긴 「(원문: …)」 어디에도 없다
//   · 소스 훑기: 목록을 거치지 않고 사용자에게 갈 수 있는 한국어 문장이 server/src 에 없다
// 기대 값은 spec 에서 옮겨 적은 것(helpers/gate-util.mjs)이다 — 서버 코드의 값을 믿지 않는다.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import * as messages from '../src/messages.mjs';
import {
  BANNED_WORDS, HANGUL, SPEC_INPUT_TEXTS, SPEC_MESSAGES, SPEC_PHOTO_COUNT_TEXT, SPEC_REPLACED_TEXT,
  assertNoBannedWord, assertRefusal, codeOnly, findBanned, scanLiterals, specText,
} from './helpers/gate-util.mjs';
import { startServer } from './helpers/harness.mjs';

const SRC_DIR = path.join(import.meta.dirname, '..', 'src');
const CATALOGUE_FILE = 'messages.mjs';
const sourceFiles = () => readdirSync(SRC_DIR).filter((name) => name.endsWith('.mjs')).sort();
const readSource = (name) => readFileSync(path.join(SRC_DIR, name), 'utf8');
// 목록에서 오류 하나를 만든다 (fail 이 던지든 돌려주든 같은 것으로 본다)
const made = (code, vars, detail) => { try { return messages.fail(code, vars, detail); } catch (e) { return e; } };
const codes = Object.keys(SPEC_MESSAGES);

/* ---------- 목록 ---------- */
test('목록: 코드 · 상태 · Retry-After · 문장이 spec 4.4 의 표와 같다', () => {
  assert.ok(messages.MESSAGES && typeof messages.MESSAGES === 'object', 'messages.mjs 가 목록(MESSAGES)을 내보내야 해요');
  assert.deepEqual(Object.keys(messages.MESSAGES).sort(), codes.slice().sort(), '코드 이름들이 spec 과 달라요 (빠졌거나 spec 에 없는 코드)');
  for (const code of codes) {
    const [status, retryAfter, text] = SPEC_MESSAGES[code];
    const entry = messages.MESSAGES[code];
    assert.equal(entry.status, status, `${code} 의 상태`);
    assert.equal(entry.text, text, `${code} 의 문장`);
    assert.equal(entry.retryAfter || 0, retryAfter, `${code} 의 Retry-After`);
  }
});

test('목록: 모든 코드에 상태(4xx · 5xx)와 한국어 문장이 있다', () => {
  for (const [code, entry] of Object.entries(messages.MESSAGES)) {
    assert.ok(Number.isInteger(entry.status) && entry.status >= 400 && entry.status <= 599, `${code} 의 상태: ${entry.status}`);
    assert.equal(typeof entry.text, 'string', code);
    assert.ok(entry.text.trim().length >= 5 && HANGUL.test(entry.text), `${code} 의 문장이 비었거나 한국어가 아니에요`);
    assert.equal(entry.text, entry.text.trim(), `${code} 의 문장 앞뒤에 빈칸이 있어요`);
    if (entry.retryAfter !== undefined) assert.ok(Number.isInteger(entry.retryAfter) && entry.retryAfter > 0, `${code} 의 Retry-After`);
    assert.match(code, /^[a-z_]+$/, '코드 이름은 소문자와 밑줄');
  }
});

test('목록: 401 은 통행증 문제 세 가지에만 쓴다 (spec 4.1-5)', () => {
  const with401 = Object.entries(messages.MESSAGES).filter(([, entry]) => entry.status === 401).map(([code]) => code).sort();
  assert.deepEqual(with401, ['pass_expired', 'pass_invalid', 'pass_missing']);
});

test('fail(code): 목록의 상태 · 문장 · Retry-After 를 그대로 가진 오류를 만든다', () => {
  assert.equal(typeof messages.fail, 'function', 'messages.mjs 가 fail() 을 내보내야 해요 (spec 3)');
  for (const code of codes) {
    const [status, retryAfter, text] = SPEC_MESSAGES[code];
    const error = made(code, { limit: 7, used: 3 });
    assert.ok(error instanceof Error, `${code}: 오류 객체여야 해요`);
    assert.equal(error.code, code);
    assert.equal(error.status, status, code);
    assert.equal(error.retryAfter || 0, retryAfter, code);
    assert.equal(error.message, text.replace(/\{(\w+)\}/g, (_, name) => ({ limit: '7', used: '3' })[name] ?? ''), code);   // 주지 않은 자리는 빈칸
  }
});

test('fail(code, vars): {limit} · {used} · {account} 자리에 값이 들어가고 중괄호가 남지 않는다', () => {
  const cases = [
    ['limit_video', { limit: 30 }, '영상 수(30개)'],
    ['limit_seconds', { limit: 600, used: 598 }, '한도(600초 중 598초 사용)'],
    ['limit_board', { limit: 40 }, '콘티 수(40장)'],
    ['limit_credits', { limit: 5000 }, '크레딧 한도(5000)'],
    ['job_too_costly', { limit: 300 }, '크레딧(300)'],
    ['draft_other_account', { account: 'ot***@example.com' }, '계정(ot***@example.com)'],
    ['prev_other_account', { account: 'ot***@example.com' }, '계정(ot***@example.com)'],
    ['voice_other_account', { account: 'ot***@example.com' }, '계정(ot***@example.com)'],
    ['user_limit_day', { limit: 100, used: 80 }, '크레딧(100)을 넘어요 (지금까지 80)'],
    ['user_limit_month', { limit: 500, used: 480 }, '크레딧(500)을 넘어요 (지금까지 480)'],
  ];
  for (const [code, vars, piece] of cases) {
    const error = made(code, vars);
    assert.equal(error.message, specText(code, vars), code);
    assert.ok(error.message.includes(piece), `${code}: ${error.message}`);
    assert.doesNotMatch(error.message, /[{}]/, code);
  }
  // 자리가 있는 코드는 이 여덟뿐이다 — 다른 문장에 중괄호가 섞여 들어가지 않았다
  const withSlots = codes.filter((code) => /[{}]/.test(SPEC_MESSAGES[code][2])).sort();
  assert.deepEqual(withSlots, cases.map(([code]) => code).sort());
});

test('fail(): 목록에 없는 코드는 그 이름을 사용자에게 내보내지 않는다', () => {
  for (const code of ['no_such_code', 'toString', 'constructor', '__proto__', '']) {
    const error = made(code);
    assert.ok(error instanceof Error, code);
    assert.ok(Object.hasOwn(SPEC_MESSAGES, error.code), `「${code}」 → 목록에 있는 코드로 답해야 해요 (받은 것: ${error.code})`);
    assert.equal(error.status, SPEC_MESSAGES[error.code][0]);
    assert.equal(error.message, SPEC_MESSAGES[error.code][2]);
    assert.notEqual(error.status, 401, '모르는 오류를 401 로 답하면 메이커가 로그인을 지운다');
  }
});

/* ---------- 금지 낱말 ---------- */
test('금지 낱말 찾기 자체가 맞게 움직인다 (시험 도구 확인)', () => {
  for (const word of BANNED_WORDS) assert.deepEqual(findBanned(`앞 ${word} 뒤`), [word], word);
  assert.deepEqual(findBanned('Railway 서비스에 볼륨을 붙이고 다시 배포하세요 (README S-1)'), ['Railway']);
  assert.deepEqual(findBanned('서버의 Higgsfield 로그인이 풀렸어요. click · client · 컴퓨터 · railroad'), []);   // 닮은 낱말은 걸리지 않는다
  assert.deepEqual(findBanned('SEEDANCE_PAUSED 와 HIGGSFIELD_CREDENTIALS_JSON').sort(), ['HIGGSFIELD_', 'SEEDANCE_']);
});

test('금지 낱말(spec 0): 목록의 문장 · 숫자를 채운 문장 · 입력 검사 문장 어디에도 없다', () => {
  for (const [code, entry] of Object.entries(messages.MESSAGES)) {
    assertNoBannedWord(entry.text, `목록 ${code}`);
    assertNoBannedWord(made(code, { limit: 30, used: 12 }).message, `fail(${code})`);
  }
  for (const text of SPEC_INPUT_TEXTS) assertNoBannedWord(text, 'spec 의 입력 검사 문장');
  // 서버가 실제로 가진 입력 문장 (내보내는 이름은 spec 에 없다 → 문자열 값을 모두 본다)
  for (const [name, value] of Object.entries(messages)) {
    if (name === 'MESSAGES' || name === 'FIXES') continue;   // FIXES = 관리자용 처방 (/diag 의 fix) — 아래 시험이 따로 본다
    const texts = typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).filter((item) => typeof item === 'string') : [];
    for (const text of texts) assertNoBannedWord(text, `messages.${name}`);
  }
  if (typeof messages.photoCountText === 'function') assertNoBannedWord(messages.photoCountText(9), 'photoCountText');
});

test('금지 낱말: Higgsfield 가 한 말에 들어 있으면 「(원문: …)」으로 옮기지 않는다', { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const base = SPEC_MESSAGES.hf_error[2];
  // 낱말마다 다른 길이로 물어 같은 답을 기억해 쓰지 않게 한다 (값은 인자마다 따로 기억한다 — spec 4.3)
  const lines = [
    ['도우미', '도우미를 다시 설치해 주세요'],
    ['이 컴퓨터', '이 컴퓨터에서는 쓸 수 없는 기능이에요'],
    ['터미널', '터미널에서 다시 실행해 주세요'],
    ['npm', 'run npm install -g to update'],
    ['CLI', 'this CLI version is too old'],
    ['SEEDANCE_', 'SEEDANCE_HF_PLAN is not set'],
    ['HIGGSFIELD_', 'HIGGSFIELD_API_BASE is invalid'],
    ['Railway', 'Railway proxy rejected the request'],
    ['Supabase', 'Supabase function returned an error'],
  ];
  let duration = 4;
  for (const [word, line] of lines) {
    server.setScenario({ 'generate cost': { code: 1, err: `Error: ${line}\n` } });
    const r = await server.request('GET', `/cost?duration=${duration}&aspect_ratio=9:16&resolution=720p`);
    duration += 1;
    assert.equal(r.status, 502, `${word}: ${r.text}`);
    assert.equal(r.json.code, 'hf_error', word);
    assert.ok(r.json.error.startsWith(base), `${word}: ${r.json.error}`);
    assertNoBannedWord(r.json.error, `Higgsfield 가 「${line}」이라고 했을 때`);
  }
  // 견줄 것: 해롭지 않은 말은 목록 문장 그대로이거나 그 뒤에 원문이 붙는다 (spec 6.4 — 붙이는 것은 선택)
  server.setScenario({ 'generate cost': { code: 3, err: 'Error: duration: Input should be less than or equal to 30\n' } });
  const plain = await server.request('GET', `/cost?duration=${duration}&aspect_ratio=9:16&resolution=720p`);
  assert.equal(plain.status, 502, plain.text);
  assert.ok(plain.json.error === base || plain.json.error === `${base} (원문: duration: Input should be less than or equal to 30)`, plain.json.error);
  // 명령을 시키는 말(spec 6.4)도 옮기지 않는다
  server.setScenario({ 'generate cost': { code: 1, err: 'Error: please run hf auth status first\n' } });
  const command = await server.request('GET', `/cost?duration=${duration + 1}&aspect_ratio=9:16&resolution=720p`);
  assert.equal(command.status, 502, command.text);
  assert.equal(command.json.error, base);
});

/* ---------- /diag 의 처방(fix)과 안내 번호 ---------- */
const TWO_WORKSPACES = [
  { id: 'd0000001-0000-4000-8000-000000000001', name: 'Maker Team', plan_type: 'team', credits: 100, is_selected: true, user_role: 'owner' },
  { id: 'd0000002-0000-4000-8000-000000000002', name: 'Other Team', plan_type: 'free', credits: 5, is_selected: false, user_role: 'member' },
];
const NUMBERED = [   // 안내 번호 S-n → 그 문제를 만드는 방법
  ['no_volume', 1, { volume: 'missing' }],
  ['state', 2, { state: '{ broken', stateBak: 'broken too' }],
  ['config', 3, { problems: ['config'] }],
  ['hf_login', 4, { login: 'none' }],
  ['hf_account', 5, { account: 'someone-else@example.com' }],
  ['hf_workspace', 6, { scenario: { 'workspace list': { out: TWO_WORKSPACES } } }],
  ['program_missing', 7, { cli: { command: '' } }],
];

test('안내 번호: 사용자 문장의 (안내 번호 S-n)과 /diag 의 처방 (README S-n)이 같은 번호를 가리킨다', { timeout: 90000 }, async () => {
  await Promise.all(NUMBERED.map(async ([code, number, options]) => {
    const server = await startServer(options);
    try {
      const text = SPEC_MESSAGES[code][2];
      assert.ok(text.endsWith(`(안내 번호 S-${number})`), code);
      const health = await server.request('GET', '/health', { token: null });
      assert.equal(health.status, 200, `${code}: ${health.text}`);
      assert.equal(health.json.problems[0], code, `${code}: ${health.text}`);
      assert.equal(health.json.notice, text, code);
      const diag = await server.request('GET', '/diag');
      assert.equal(diag.status, 200, `${code}: ${diag.text}`);
      const first = diag.json.problems[0];
      assert.deepEqual(Object.keys(first).sort(), ['code', 'fix', 'message'], code);
      assert.equal(first.code, code);
      assert.equal(first.message, text, code);
      assert.equal(typeof first.fix, 'string', code);
      assert.ok(first.fix.includes(`README S-${number}`), `${code} 의 처방이 README S-${number} 을 가리켜야 해요: ${first.fix}`);
      assert.notEqual(health.json.notice, first.fix, '처방은 /diag 에만 나온다');
      // 막힌 경로의 답은 사용자 문장이다 (처방이 아니다)
      const gated = await server.request('GET', '/list');
      assertRefusal(gated, code, { where: `GET /list (${code})` });
    } finally {
      await server.close();
    }
  }));
});

test('안내 번호: S-8(auth_unsafe)의 처방 · 운영 안내서(README)에 S-1…S-8 이 모두 있다', () => {
  if (messages.FIXES) {   // 그 상태에서는 /diag 에도 들어갈 수 없다(통행증을 받지 않는다) → 내보낸 표로만 볼 수 있다
    assert.match(String(messages.FIXES.auth_unsafe), /README S-8/);
    assert.equal(messages.FIXES.no_volume, 'Railway 서비스에 볼륨을 붙이고 다시 배포하세요 (README S-1)');   // spec 4.4 의 예
  }
  const readme = readFileSync(path.join(import.meta.dirname, '..', 'README.md'), 'utf8');
  for (let number = 1; number <= 8; number += 1) assert.ok(readme.includes(`S-${number}`), `README.md 에 S-${number} 절이 없어요`);
});

/* ---------- 숫자 자리를 실제 답에서 ---------- */
test('한도 문장: 실제 답에서도 {limit} · {used} 가 숫자로 채워진다 (만들기는 띄우지 않는다)', { timeout: 60000 }, async (t) => {
  const zero = await startServer({ limits: { videos: 0, boards: 0 } });
  t.after(() => zero.close());
  const short = await startServer({ limits: { seconds: 4 } });
  t.after(() => short.close());
  zero.resetCalls();
  short.resetCalls();
  const video = { prompt: '문장 시험 — 바닷가', duration: 5, aspect_ratio: '9:16', resolution: '720p' };
  assertRefusal(await zero.request('POST', '/generate', { body: video }), 'limit_video', { vars: { limit: 0 }, cors: zero.origin });
  assertRefusal(await zero.request('POST', '/storyboard', { body: { prompt: '문장 시험 콘티', aspect_ratio: '16:9' } }), 'limit_board', { vars: { limit: 0 }, cors: zero.origin });
  assertRefusal(await short.request('POST', '/generate', { body: video }), 'limit_seconds', { vars: { limit: 4, used: 0 }, cors: short.origin });
  const creates = [...zero.cliCalls(), ...short.cliCalls()].filter((call) => call.argv.slice(0, 2).join(' ') === 'generate create');
  assert.equal(creates.length, 0, '한도에 걸린 요청은 만들기를 띄우지 않는다');
});

/* ---------- 소스 훑기 ---------- */
test('소스 훑기 도구: 주석 · 문자열 · 템플릿 · 정규식을 가려낸다 (시험 도구 확인)', () => {
  const Q = String.fromCharCode(39), D = String.fromCharCode(34), B = String.fromCharCode(92), T = String.fromCharCode(96);
  const sample = [
    `const a = ${Q}it${B}${Q}s 가${Q}; // 주석 ${Q}아님${Q}`,
    `const b = ${D}나${D} + ${T}다 \${c ? ${Q}라${Q} : ${T}마 \${d}${T}} 바${T};`,
    `const re = /[${Q}${D}${T}${B}/]사/g; const e = x / y / z; const f = ${Q}아${Q};`,
    `/* ${Q}자${Q} */ const g = [1, 2].map((v) => v / 2) // ${Q}차${Q}`,
    `const h = cond ? /[/${Q}${D}]/.test(s) : ${Q}카${Q};`,
  ].join('\n');
  const tokens = scanLiterals(sample);
  assert.ok(tokens.every((token) => token.closed), JSON.stringify(tokens.filter((token) => !token.closed)));
  const of = (type) => tokens.filter((token) => token.type === type).map((token) => token.text);
  assert.deepEqual(of('string'), [`it${B}${Q}s 가`, '나', '라', '아', '카']);
  assert.deepEqual(of('template').sort(), ['다 ${} 바', '마 ${}']);
  assert.equal(of('regex').length, 2);
  assert.equal(of('comment').length, 3);
  assert.deepEqual(tokens.filter((token) => token.type === 'string').map((token) => token.line), [1, 2, 2, 3, 5]);
  const bare = codeOnly(sample, tokens);
  assert.equal(bare.length, sample.length);
  assert.doesNotMatch(bare, /[가-힣]/);
  assert.match(bare, /const e = x \/ y \/ z;/);
});

test('소스 훑기: server/src 의 모든 파일을 끝까지 읽어 냈다 (헛도는 시험이 아니다)', () => {
  const files = sourceFiles();
  assert.ok(files.includes(CATALOGUE_FILE) && files.includes('app.mjs') && files.length >= 10, files.join(', '));
  let strings = 0;
  for (const name of files) {
    const tokens = scanLiterals(readSource(name));
    const lost = tokens.filter((token) => !token.closed).map((token) => `${name}:${token.line} ${token.type} ${token.text.slice(0, 40)}`);
    assert.deepEqual(lost, [], '닫히지 않은 문자열 = 훑기가 길을 잃었다');
    strings += tokens.filter((token) => token.type === 'string').length;
  }
  assert.ok(strings > 300, `문자열 리터럴이 너무 적어요: ${strings}`);
  const inCatalogue = scanLiterals(readSource(CATALOGUE_FILE)).filter((token) => token.type === 'string' && HANGUL.test(token.text));
  assert.ok(inCatalogue.length >= codes.length + SPEC_INPUT_TEXTS.length, `목록 파일의 한국어 문장: ${inCatalogue.length}`);
  assert.ok(scanLiterals(readSource('log.mjs')).some((token) => token.text === '[가림]'), 'log.mjs 의 가림 표시를 찾지 못했어요');
});

test('소스 훑기: 목록 파일 밖의 한국어 문자열은 사용자에게 가지 않는 것뿐이다', () => {
  // 허용: (가) 가림 표시 (나) 금지 낱말 목록 그 자체 (다) 코드 실수를 알리는 TypeError 등 — 파이프라인이 「internal」 문장으로 바꿔 답한다
  const MARKERS = ['[가림]', '[생략]'];
  const offenders = [];
  for (const name of sourceFiles()) {
    if (name === CATALOGUE_FILE) continue;
    const source = readSource(name);
    for (const token of scanLiterals(source)) {
      if ((token.type !== 'string' && token.type !== 'template') || !HANGUL.test(token.text)) continue;
      if (MARKERS.includes(token.text) || BANNED_WORDS.includes(token.text)) continue;
      const before = source.slice(Math.max(0, token.start - 40), token.start);
      if (/new (Type|Range|Syntax)?Error\(\s*$/.test(before)) continue;
      offenders.push(`${name}:${token.line} ${token.text.slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, [], '목록(messages.mjs)을 거치지 않는 한국어 문장이 있어요');
});

test('소스 훑기: 오류는 목록으로만 만든다 — AppError 를 직접 만들지 않고, badInput 에 문장을 바로 적지 않고, error 본문을 손으로 쓰지 않는다', () => {
  const direct = [], literalInput = [], handWritten = [];
  for (const name of sourceFiles()) {
    const source = readSource(name);
    const tokens = scanLiterals(source);
    const bare = codeOnly(source, tokens);
    if (name !== CATALOGUE_FILE) {
      for (const m of bare.matchAll(/new\s+AppError\s*\(/g)) direct.push(`${name}:${source.slice(0, m.index).split('\n').length}`);
      for (const m of bare.matchAll(/\bbadInput\s*\(/g)) {
        // 닫는 괄호까지 (문자열을 지운 글에서 세므로 문자열 속 괄호에 속지 않는다)
        let depth = 0, end = m.index + m[0].length - 1;
        for (; end < bare.length; end += 1) {
          if (bare[end] === '(') depth += 1;
          else if (bare[end] === ')') { depth -= 1; if (depth === 0) break; }
        }
        const inside = tokens.filter((token) => (token.type === 'string' || token.type === 'template') && token.start > m.index && token.end <= end);
        if (inside.length) literalInput.push(`${name}:${inside[0].line} ${inside[0].text.slice(0, 40)}`);
      }
    }
    for (const token of tokens) {
      if (token.type !== 'string' && token.type !== 'template') continue;
      if (/\berror\s*:\s*$/.test(bare.slice(Math.max(0, token.start - 20), token.start))) handWritten.push(`${name}:${token.line} ${token.text.slice(0, 40)}`);
    }
  }
  assert.deepEqual(direct, [], 'AppError 는 messages.mjs 안에서만 만든다');
  assert.deepEqual(literalInput, [], 'badInput 의 문장은 목록(INPUT)에서 가져온다');
  assert.deepEqual(handWritten, [], '{ error: "문장" } 을 손으로 쓴 곳');
});

test('소스 훑기: fail(\'코드\') 에 적힌 코드는 모두 목록에 있고, 401 은 목록의 세 곳과 발급처 답을 읽는 곳에만 나온다', () => {
  const unknown = [], stray = [];
  let used = 0;
  for (const name of sourceFiles()) {
    const source = readSource(name);
    const bare = codeOnly(source);
    for (const m of source.matchAll(/\bfail\(\s*'([^']*)'/g)) {
      used += 1;
      if (!Object.hasOwn(SPEC_MESSAGES, m[1])) unknown.push(`${name}: fail('${m[1]}')`);
    }
    const count = (bare.match(/\b401\b/g) || []).length;
    if (name === CATALOGUE_FILE) assert.equal(count, 3, 'messages.mjs 의 401 은 통행증 문제 세 줄뿐');
    else if (name !== 'auth.mjs' && count) stray.push(`${name} (${count}번)`);
  }
  assert.ok(used >= 15, `fail('…') 호출을 거의 찾지 못했어요: ${used}`);
  assert.deepEqual(unknown, []);
  assert.deepEqual(stray, [], '401 을 쓰는 다른 곳');
});

test('소스 훑기: spec 의 입력 검사 문장이 그대로 있고, 바꾸기로 한 옛 문장은 없다', () => {
  const texts = new Set();
  const templates = [];
  for (const name of sourceFiles()) {
    for (const token of scanLiterals(readSource(name))) {
      if (token.type === 'string') texts.add(token.text);
      if (token.type === 'template') templates.push(token.text);
    }
  }
  for (const text of SPEC_INPUT_TEXTS) assert.ok(texts.has(text), `입력 검사 문장이 없어요: ${text}`);
  assert.ok([...texts, ...templates].some((text) => SPEC_PHOTO_COUNT_TEXT.test(text)), '「참조 사진은 N장까지예요.」');
  assert.equal(texts.has(SPEC_REPLACED_TEXT), false, `「${SPEC_REPLACED_TEXT}」은 서버에서 쓰지 않는다 (spec 4.4)`);
  for (const name of sourceFiles()) assert.equal(readSource(name).includes('인터넷 연결을 확인해 주세요'), false, name);
});

test('소스 훑기: 목록 파일의 한국어 문장에는 금지 낱말이 없다 (관리자용 처방은 /diag 에만 나오므로 뺀다)', () => {
  const fixes = new Set(Object.values(messages.FIXES || {}));
  const offenders = [];
  for (const token of scanLiterals(readSource(CATALOGUE_FILE))) {
    if ((token.type !== 'string' && token.type !== 'template') || !HANGUL.test(token.text) || fixes.has(token.text)) continue;
    const banned = findBanned(token.text);
    if (banned.length) offenders.push(`${CATALOGUE_FILE}:${token.line} [${banned.join(', ')}] ${token.text.slice(0, 60)}`);
  }
  assert.deepEqual(offenders, []);
});
