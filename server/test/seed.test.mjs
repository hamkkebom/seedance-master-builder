// 로그인 씨앗(HIGGSFIELD_CREDENTIALS_JSON) 시험 — spec 6.5 의 4 · 5 단계, 9.2 의 T10.
// 지키려는 것: 한 번 쓴 씨앗은 다시 쓰지 않는다(로그인 파일이 사라졌어도) · 새 씨앗은 옆 자리에서 확인한 뒤에만 끼운다 ·
//             거절된 씨앗 때문에 잘 돌던 로그인을 잃지 않는다 · 연결 문제로는 씨앗을 버리지 않는다.
// 위쪽은 decideSeed(순수 함수)의 표, 아래쪽은 서버를 같은 자료 폴더로 여러 번 다시 켜 보는 한살이 시험이다.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { makeConfig } from '../src/config.mjs';
import { decideSeed } from '../src/login.mjs';
import { FAKE_WORKSPACE, commandOf, makeCredentials, sleep, startServer, waitFor } from './helpers/harness.mjs';
import { decisionOf, emailsIn, modeOf, removeDir, sha256, tempDir } from './helpers/login-util.mjs';

const HF_LOGIN = '서버의 Higgsfield 로그인이 풀렸어요. 관리자에게 알려 주세요. 다시 연결되면 바로 만들 수 있어요. (안내 번호 S-4)';   // spec 4.4
const HF_WORKSPACE = '서버가 쓸 Higgsfield 작업공간이 정해지지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-6)';
const STATE = '서버가 오늘 만든 수를 읽지 못해 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-2)';
const NO_RESPONSE = 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login\n';   // 진짜 프로그램이 연결이 안 될 때 하는 말 (spec 2)
const ONLY_CANDIDATE = { HIGGSFIELD_CREDENTIALS_PATH: 'candidate' };   // 가짜 CLI 규칙을 「새 로그인을 가리는 호출」에만 건다

/* ============================== decideSeed — 파일도 시계도 보지 않는 표 ============================== */
const NOW = Date.UTC(2026, 11, 3, 3, 0, 0);
const CREDS = Object.freeze(makeCredentials({ tag: 'table', now: () => NOW }));
const SEED_ID = sha256(CREDS.refresh_token);   // 씨앗의 이름 = 갱신 토큰 「값」의 sha256 (spec 6.5)
const row = (result, id = SEED_ID) => ({ id, at: NOW - 86_400_000, result });
const history = (...rows) => ({ v: 1, seeds: rows });
const EMPTY = history();
const UNREADABLE = null;       // 기록 파일이 있는데 읽지 못했다 (없는 것은 undefined 또는 빈 기록)
const decide = (secret, past = EMPTY) => decisionOf(decideSeed({ secret, history: past, now: NOW }));
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const without = (key) => { const copy = { ...CREDS }; delete copy[key]; return JSON.stringify(copy); };
const withValue = (key, value) => JSON.stringify({ ...CREDS, [key]: value });
const pretty = JSON.stringify(CREDS, null, 2);
// 같은 씨앗을 다르게 적은 것들 — 줄바꿈 · 공백 · BOM · base64 가 달라도 같은 씨앗이다
const SAME_SEED = {
  '한 줄 JSON': JSON.stringify(CREDS),
  '여러 줄 JSON': pretty,
  '앞뒤 공백 · 줄바꿈': `\n\n   ${JSON.stringify(CREDS)}  \n`,
  'BOM + CRLF': `﻿${pretty.replace(/\n/g, '\r\n')}\r\n`,
  'base64': b64(JSON.stringify(CREDS)),
  'base64 + 끝의 줄바꿈': `${b64(JSON.stringify(CREDS))}\n`,
  'base64(여러 줄 JSON)': b64(pretty),
  'base64 를 76자마다 줄바꿈': b64(pretty).replace(/(.{76})/g, '$1\n'),
  '열쇠 순서가 다름': JSON.stringify(Object.fromEntries(Object.entries(CREDS).reverse())),
  '갱신 토큰만 같고 나머지는 다름': JSON.stringify({ ...CREDS, access_token: 'fake-access-later', expires_at: CREDS.expires_at + 86_400 }),
};
const INVALID = {
  'JSON 이 아님': 'this is not json',
  '잘린 JSON': JSON.stringify(CREDS).slice(0, 40),
  '배열': JSON.stringify([CREDS]),
  '글자': '"fake-refresh-table"',
  '숫자': '12345',
  'null': 'null',
  '빈 객체': '{}',
  'refresh_token 없음': without('refresh_token'),
  'refresh_token 이 빈 글자': withValue('refresh_token', ''),
  'refresh_token 이 숫자': withValue('refresh_token', 12345),
  'refresh_token 이 null': withValue('refresh_token', null),
  'access_token 없음': without('access_token'),
  'access_token 이 숫자': withValue('access_token', 12345),
  'expires_at 없음': without('expires_at'),
  'expires_at 이 글자': withValue('expires_at', String(CREDS.expires_at)),
  'expires_at 이 null': withValue('expires_at', null),
  'auth_version 없음': without('auth_version'),
  'auth_version 이 글자': withValue('auth_version', '2'),
  'base64 인데 속이 JSON 이 아님': b64('this is not json'),
  'base64 인데 refresh_token 이 없음': b64(without('refresh_token')),
};

test('decideSeed: 씨앗이 없으면 none (기록을 읽지 못해도)', () => {
  for (const secret of [undefined, null, '']) {
    assert.equal(decide(secret), 'none', JSON.stringify(secret));
    assert.equal(decide(secret, UNREADABLE), 'none', `${JSON.stringify(secret)} + 읽지 못한 기록`);
    assert.equal(decide(secret, history(row('applied'))), 'none');
  }
  assert.ok(['none', 'invalid'].includes(decide('  \n\t  ')), '공백뿐인 값은 「없음」이거나 「읽을 수 없음」이에요 — 어느 쪽이든 쓰지 않는다');
});

test('decideSeed: 읽을 수 없거나 꼭 있어야 할 것이 빠진 씨앗은 invalid', async (t) => {
  for (const [name, secret] of Object.entries(INVALID)) {
    await t.test(name, () => {
      assert.equal(decide(secret), 'invalid');
      assert.equal(decide(secret, history(row('applied'))), 'invalid', '기록이 무엇이든 못 읽는 씨앗은 못 읽는 씨앗이에요');
    });
  }
});

test('decideSeed: 처음 보는 멀쩡한 씨앗은 probe — JSON 그대로든 base64 든', async (t) => {
  for (const [name, secret] of Object.entries(SAME_SEED)) {
    await t.test(name, () => {
      assert.equal(decide(secret), 'probe');
      assert.equal(decide(secret, undefined), 'probe', '기록 파일이 아직 없을 때');
      assert.equal(decide(secret, history(row('applied', sha256('fake-refresh-another')), row('rejected_auth', sha256('fake-refresh-third')))), 'probe', '다른 씨앗의 기록은 상관없어요');
    });
  }
  await t.test('access_token 은 빈 글자여도 된다 (글자이기만 하면)', () => assert.equal(decide(withValue('access_token', '')), 'probe'));
  await t.test('이미 만료된 씨앗도 가려 본다 (갱신은 프로그램이 한다)', () => assert.equal(decide(withValue('expires_at', 1_600_000_000)), 'probe'));
  await t.test('모르는 항목이 더 있어도 된다', () => assert.equal(decide(JSON.stringify({ ...CREDS, extra: { anything: true } })), 'probe'));
});

test('decideSeed: 이미 쓴 씨앗(applied)은 keep — 적는 모양이 달라도 같은 씨앗이다', async (t) => {
  const used = history(row('rejected_account', sha256('fake-refresh-another')), row('applied'));
  for (const [name, secret] of Object.entries(SAME_SEED)) {
    await t.test(name, () => assert.equal(decide(secret, used), 'keep'));
  }
});

test('decideSeed: 거절된 씨앗(rejected_auth · rejected_account)은 skip', async (t) => {
  for (const result of ['rejected_auth', 'rejected_account']) {
    for (const [name, secret] of Object.entries(SAME_SEED)) {
      await t.test(`${result} · ${name}`, () => assert.equal(decide(secret, history(row(result))), 'skip'));
    }
  }
});

test('decideSeed: 씨앗의 이름은 갱신 토큰 「값」의 sha256 이다 (적은 글 전체의 sha256 이 아니다)', () => {
  const text = JSON.stringify(CREDS);
  assert.equal(decide(text, history(row('applied', sha256(text)))), 'probe', '글 전체의 해시로 적힌 기록을 같은 씨앗으로 봤어요');
  assert.equal(decide(text, history(row('applied', sha256(b64(text))))), 'probe');
  assert.equal(decide(text, history(row('applied', sha256(CREDS.access_token)))), 'probe');
  assert.equal(decide(text, history(row('applied', sha256(CREDS.refresh_token)))), 'keep');
  const answer = decideSeed({ secret: text, history: EMPTY, now: NOW });
  if (answer && typeof answer === 'object' && answer.id !== undefined) assert.equal(answer.id, SEED_ID, '돌려준 id 가 sha256(refresh_token) 이 아니에요');
});

test('decideSeed: 기록을 읽지 못하면 blocked (썼는지 모르는 씨앗은 쓰지 않는다)', async (t) => {
  for (const [name, secret] of Object.entries(SAME_SEED)) {
    await t.test(name, () => assert.equal(decide(secret, UNREADABLE), 'blocked'));
  }
});

test('decideSeed: 받은 것을 바꾸지 않고, 같은 입력에는 같은 답 (파일 · 시계를 보지 않는다)', () => {
  const past = history(row('applied', sha256('fake-refresh-another')));
  const frozen = Object.freeze({ v: 1, seeds: Object.freeze(past.seeds.map((r) => Object.freeze({ ...r }))) });
  const before = JSON.stringify(frozen);
  const first = decide(JSON.stringify(CREDS), frozen);
  const second = decide(JSON.stringify(CREDS), frozen);
  assert.equal(first, 'probe');
  assert.equal(second, first);
  assert.equal(JSON.stringify(frozen), before);
  assert.equal(decisionOf(decideSeed({ secret: JSON.stringify(CREDS), history: history(row('applied')) })), 'keep', 'now 를 주지 않아도 답이 같아야 해요');
});

test('다시 해 보는 간격의 기본값은 spec 의 숫자다: 씨앗 60초 · 2분 · 5분 · 10분, 로그인 확인 30초 · 60초 · 120초 · 5분', (t) => {
  const dir = tempDir('seed-config');
  t.after(() => removeDir(dir));
  const timing = makeConfig({ dataDir: dir }).timing;
  assert.deepEqual([...timing.seedRetryMs], [60_000, 120_000, 300_000, 600_000]);
  assert.deepEqual([...timing.verifyRetryMs], [30_000, 60_000, 120_000, 300_000]);
  assert.equal(timing.reverifyMs, 6 * 3_600_000);
  assert.equal(timing.lostRecheckMs, 5 * 60_000);
});

/* ============================== 한살이 — 서버를 띄워서 ============================== */
const candidateCalls = (server, records = server.cliCalls()) => records.filter((call) => call.env.HIGGSFIELD_CREDENTIALS_PATH === server.paths.candidate);
// 서버를 만든 뒤로 새 로그인을 가리려고 띄운 workspace list 들 (가짜 CLI 는 답을 찍기 전에 기록을 남긴다 → 기록이 없으면 아직 답도 없다)
const probeLists = (server) => candidateCalls(server, server.allCliCalls()).filter((call) => commandOf(call) === 'workspace list');
const seedLines = (server) => server.lines().map((line) => line.msg).filter((msg) => /^seed (applied|rejected)|^existing login kept/.test(msg));
const waitingLines = (server) => server.lines().filter((line) => line.msg === 'seed waiting (workspace)');
const rows = (server) => { const saved = server.files.readSeedHistory(); return saved ? saved.seeds.map(({ id, result }) => ({ id, result })) : []; };
const refreshOf = (file) => JSON.parse(readFileSync(file, 'utf8')).refresh_token;
const notLeftBehind = (server) => {
  assert.equal(existsSync(server.paths.candidate), false, '가리던 새 로그인 파일(hf/candidate/credentials.json)이 남아 있어요');
};
async function assertServing(server, what) {
  const r = await server.request('GET', '/account');
  assert.equal(r.status, 200, `${what}: ${r.text}`);
  assert.equal(r.json.accountOk, true);
  assert.equal(r.json.account, 'ma***@example.com');
}
async function assertBlocked(server, code, text) {
  for (const [method, route, body] of [['GET', '/account'], ['GET', '/list'], ['POST', '/generate', { prompt: '바닷가', duration: 5, aspect_ratio: '9:16', resolution: '720p' }]]) {
    const r = await server.request(method, route, body ? { body } : {});
    assert.equal(r.status, 503, `${method} ${route}: ${r.text}`);
    assert.deepEqual(r.json, { error: text, code }, `${method} ${route}`);
  }
  const health = await server.request('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ready, false);
  assert.equal(health.json.problems[0], code);
}
const TWO_WORKSPACES = [
  { id: FAKE_WORKSPACE.id, name: 'Maker Team', plan_type: 'team', credits: 10, is_selected: false, user_role: 'owner' },
  { id: 'd0000002-0000-4000-8000-000000000002', name: 'Second Team', plan_type: 'free', credits: 99999, is_selected: true, user_role: 'member' },
];

test('씨앗: 끼우기 · 다시 켜기', { concurrency: true, timeout: 120_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));

  sub('새 씨앗(로그인 없음): 옆 자리에서 확인하고 제자리에 끼운다 — 기록 applied, 한 줄 로그', async (t2) => {
    const server = await startServer({ login: 'seed' });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), server.seed.credentials, '씨앗의 내용이 그대로 로그인 파일이 돼야 해요');
    const saved = server.files.readSeedHistory();
    assert.equal(saved.v, 1);
    assert.equal(saved.seeds.length, 1);
    assert.deepEqual(Object.keys(saved.seeds[0]).sort(), ['at', 'id', 'result']);
    assert.equal(saved.seeds[0].id, server.seed.id);
    assert.equal(saved.seeds[0].id, sha256(server.seed.credentials.refresh_token));
    assert.equal(saved.seeds[0].result, 'applied');
    assert.ok(Math.abs(saved.seeds[0].at - server.clock.now()) < 60_000, `at: ${saved.seeds[0].at}`);
    const historyText = readFileSync(server.paths.history, 'utf8');
    assert.equal(historyText.includes(server.seed.credentials.refresh_token), false, '기록에 토큰 값을 적으면 안 돼요 (해시만)');
    assert.equal(historyText.includes(server.seed.credentials.access_token), false);
    notLeftBehind(server);
    assert.equal(existsSync(server.paths.previous), false, '앞선 로그인이 없었으니 prev 파일도 없어야 해요');
    // 켜는 동안 띄운 것: 프로그램 확인 → 새 로그인 가리기(옆 자리) → 지금 로그인 확인(제자리)
    const calls = server.allCliCalls();
    assert.deepEqual(calls.map(commandOf), ['--version', 'workspace list', 'account status', 'workspace list', 'account status']);
    const [, probeList, probeStatus, verifyList, verifyStatus] = calls;
    assert.equal(probeList.env.HIGGSFIELD_CREDENTIALS_PATH, server.paths.candidate);
    assert.equal(probeList.envKeys.includes('HIGGSFIELD_WORKSPACE_ID'), false, 'workspace list 에는 작업공간 번호를 넘기지 않아요');
    assert.equal(probeStatus.env.HIGGSFIELD_CREDENTIALS_PATH, server.paths.candidate);
    assert.equal(probeStatus.env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id, '새 로그인의 계정 확인은 고른 작업공간 번호와 함께');
    assert.equal(verifyList.env.HIGGSFIELD_CREDENTIALS_PATH, server.paths.credentials);
    assert.equal(verifyStatus.env.HIGGSFIELD_CREDENTIALS_PATH, server.paths.credentials);
    assert.equal(verifyStatus.env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id);
    assert.deepEqual(seedLines(server), ['seed applied']);
    if (process.platform !== 'win32') {
      assert.equal(modeOf(server.paths.credentials), 0o600, 'credentials.json 권한');
      assert.equal(modeOf(server.paths.history), 0o600, 'seed-history.json 권한');
      assert.equal(modeOf(server.paths.hf), 0o700, 'hf/ 권한');
      assert.equal(modeOf(server.paths.home), 0o700, 'hf/home/ 권한');
    }
    await assertServing(server, '끼운 뒤');
  });

  sub('base64 로 적은 씨앗도 똑같이 끼운다', async (t2) => {
    const server = await startServer({ login: 'none', seed: { base64: true, tag: 'encoded' } });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), server.seed.credentials);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    await assertServing(server, 'base64 씨앗');
  });

  sub('로그인이 이미 있을 때의 새 씨앗: 갈아 끼우고, 옛 파일은 credentials.prev.json 으로 남긴다', async (t2) => {
    const server = await startServer({ login: { tag: 'old' }, seed: { tag: 'new' } });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), server.seed.credentials);
    assert.equal(existsSync(server.paths.previous), true, 'credentials.prev.json 이 없어요');
    assert.equal(refreshOf(server.paths.previous), 'fake-refresh-old');
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    assert.deepEqual(seedLines(server), ['seed applied']);
    notLeftBehind(server);
    if (process.platform !== 'win32') {
      assert.equal(modeOf(server.paths.credentials), 0o600);
      assert.equal(modeOf(server.paths.previous), 0o600, 'credentials.prev.json 권한');
    }
    await assertServing(server, '갈아 끼운 뒤');
  });

  sub('다시 켜기: 갱신된 파일은 그대로 → 새 씨앗만 갈아 끼움 → 파일이 사라져도 쓴 씨앗은 다시 쓰지 않음(hf_login) → 옛 씨앗을 다시 넣어도 마찬가지', async (t2) => {
    const server = await startServer({ login: 'seed' });
    t2.after(() => server.close());
    const first = server.seed;
    assert.deepEqual(rows(server), [{ id: first.id, result: 'applied' }]);

    // 1) 그사이 프로그램이 토큰을 갱신했다 → 파일은 씨앗과 다르다. 같은 씨앗으로 다시 켜면 파일을 건드리지 않는다
    const refreshed = server.files.writeLogin({ tag: 'refreshed' });
    server.resetCalls();
    server.clearLines();
    await server.restart();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), refreshed, '쓴 씨앗으로 갱신된 로그인을 덮어썼어요 (옛 토큰을 다시 내밀면 로그인 전체가 끊길 수 있다)');
    assert.deepEqual(candidateCalls(server), [], '이미 쓴 씨앗을 다시 가렸어요');
    assert.deepEqual(server.cliCommands(), ['--version', 'workspace list', 'account status']);
    assert.deepEqual(seedLines(server), ['existing login kept']);
    assert.deepEqual(rows(server), [{ id: first.id, result: 'applied' }]);

    // 2) 새 씨앗 → 갈아 끼우고, 방금까지 쓰던 파일은 prev 로
    server.resetCalls();
    server.clearLines();
    await server.restart({ seed: { tag: 'second' } });
    const second = server.seed;
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), second.credentials);
    assert.equal(refreshOf(server.paths.previous), 'fake-refresh-refreshed');
    assert.deepEqual(rows(server), [{ id: first.id, result: 'applied' }, { id: second.id, result: 'applied' }], '기록은 줄이지 않고 이어 적어요');
    assert.deepEqual(seedLines(server), ['seed applied']);
    assert.equal(candidateCalls(server).length, 2);

    // 3) 로그인 파일이 사라졌다 (갱신이 거절되면 프로그램이 지운다). 같은 씨앗으로 다시 켜도 그 씨앗은 죽은 씨앗이다
    server.files.removeLogin();
    server.resetCalls();
    server.clearLines();
    await server.restart();
    assert.equal(server.app.phase(), 'degraded');
    assert.equal(existsSync(server.paths.credentials), false, '쓴 씨앗을 다시 끼웠어요');
    assert.deepEqual(server.cliCommands(), ['--version'], '로그인 파일이 없으면 프로그램 확인 말고는 띄울 것이 없어요');
    assert.deepEqual(rows(server), [{ id: first.id, result: 'applied' }, { id: second.id, result: 'applied' }]);
    assert.equal(seedLines(server).includes('seed applied'), false);
    await assertBlocked(server, 'hf_login', HF_LOGIN);
    const diag = await server.request('GET', '/diag');
    assert.equal(diag.status, 200, diag.text);
    assert.equal(diag.json.login.file, false);
    assert.equal(diag.json.problems[0].code, 'hf_login');
    assert.match(diag.json.problems[0].fix, /S-4/);
    assert.deepEqual(server.cliCommands(), ['--version'], '막힌 요청들이 프로그램을 띄웠어요');

    // 4) 맨 처음 씨앗을 다시 넣어 배포했다 → 그것도 이미 쓴 씨앗이다
    server.resetCalls();
    server.clearLines();
    await server.restart({ seed: { credentials: first.credentials } });
    assert.equal(server.app.phase(), 'degraded');
    assert.equal(existsSync(server.paths.credentials), false, '옛 씨앗을 다시 끼웠어요');
    assert.deepEqual(candidateCalls(server), []);
    assert.deepEqual(server.cliCommands(), ['--version']);
    assert.equal(rows(server).length, 2);
    await assertBlocked(server, 'hf_login', HF_LOGIN);
  });

  sub('쓴 씨앗은 적는 모양이 달라져도(여러 줄 · BOM · base64 · 다른 access_token) 다시 쓰지 않는다', async (t2) => {
    const server = await startServer({ login: 'seed' });
    t2.after(() => server.close());
    const first = server.seed;
    const multiLine = JSON.stringify(first.credentials, null, 2);
    const variants = [
      { raw: `﻿${multiLine.replace(/\n/g, '\r\n')}\r\n\r\n` },
      { raw: `${Buffer.from(multiLine, 'utf8').toString('base64')}\n` },
      { credentials: { ...first.credentials, access_token: 'fake-access-rewritten', expires_at: first.credentials.expires_at + 3600 } },
    ];
    for (const [i, seed] of variants.entries()) {
      server.resetCalls();
      server.clearLines();
      await server.restart({ seed });
      assert.equal(server.app.phase(), 'ready', `${i}: ${server.logText()}`);
      assert.deepEqual(candidateCalls(server), [], `${i}: 같은 씨앗을 다시 가렸어요`);
      assert.deepEqual(server.files.readLogin(), first.credentials, `${i}: 로그인 파일이 바뀌었어요`);
      assert.deepEqual(rows(server), [{ id: first.id, result: 'applied' }], `${i}`);
      assert.deepEqual(seedLines(server), ['existing login kept'], `${i}`);
    }
  });

  sub('읽을 수 없는 씨앗: 경고만 남기고 지금 로그인을 그대로 쓴다', async (t2) => {
    const server = await startServer({ seed: { raw: '{"refresh_token": "fake-refresh-broken", "access_token": ' } });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-file');
    assert.deepEqual(candidateCalls(server, server.allCliCalls()), []);
    assert.equal(server.files.readSeedHistory(), null, '못 읽는 씨앗은 기록할 이름도 없어요');
    assert.ok(server.lines().some((line) => line.level === 'warn' && /seed/i.test(line.msg)), `씨앗을 못 읽었다는 경고가 없어요: ${server.logText()}`);
    assert.equal(server.logText().includes('fake-refresh-broken'), false, '못 읽은 씨앗의 내용을 로그에 남기면 안 돼요');
    await assertServing(server, '읽을 수 없는 씨앗');
  });

  sub('읽을 수 없는 씨앗 + 로그인 없음: hf_login, 프로그램 확인 말고는 띄우지 않는다', async (t2) => {
    const server = await startServer({ login: 'none', seed: { raw: JSON.stringify({ access_token: 'fake-access', expires_at: 1_900_000_000, auth_version: 2 }) } });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'hf_login', HF_LOGIN);
    assert.deepEqual(server.allCliCalls().map(commandOf), ['--version']);
    assert.equal(existsSync(server.paths.credentials), false);
  });

  sub('지난번에 가리다 만 것(hf/candidate)은 켤 때 버린다 — 쓰지 않는다', async (t2) => {
    const server = await startServer({ start: false });
    t2.after(() => server.close());
    mkdirSync(server.paths.candidateDir, { recursive: true });
    writeFileSync(server.paths.candidate, JSON.stringify(makeCredentials({ tag: 'leftover' })));
    const junk = path.join(server.paths.candidateDir, 'credentials.4242.tmp');
    writeFileSync(junk, 'half-written');
    await server.start();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.equal(existsSync(server.paths.candidate), false, '남아 있던 hf/candidate/credentials.json 을 지우지 않았어요');
    assert.equal(existsSync(junk), false);
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-file', '가리다 만 파일을 로그인으로 썼어요');
    assert.deepEqual(candidateCalls(server, server.allCliCalls()), []);
    assert.equal(server.files.readSeedHistory(), null);
  });

  await Promise.all(running);
});

// 가리던 중에 꺼졌다 켜질 때 (hf/candidate/seed-id 표식) — 프로그램이 가리는 동안 토큰을 갱신했으면 옆 자리의 파일이 그 로그인의
// 하나뿐인 살아 있는 사본이다. 버리고 씨앗 글을 다시 내밀면, 이미 쓴 갱신 토큰을 내미는 것이라 로그인 전체가 끊길 수 있다
const markerOf = (server) => path.join(server.paths.candidateDir, 'seed-id');
test('씨앗: 가리다 만 것을 다시 켜서 이어 가리기 (seed-id 표식)', { concurrency: true, timeout: 120_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));

  sub('작업공간을 못 골라 멈춘 사이 프로그램이 토큰을 갱신했다 → 작업공간을 정해 다시 켜면, 갱신된 그 파일을 끼운다', async (t2) => {
    const server = await startServer({
      login: 'none', seed: { tag: 'rotating', expiresInSec: 30 },
      scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, touchCredentials: true, out: TWO_WORKSPACES }, { out: TWO_WORKSPACES }] },
    });
    t2.after(() => server.close());
    assert.deepEqual((await server.request('GET', '/health')).json.problems, ['hf_workspace'], server.logText());
    assert.deepEqual(rows(server), []);
    assert.equal(readFileSync(markerOf(server), 'utf8').trim(), server.seed.id, '가리기 전에 표식(씨앗의 이름)을 남겨야 해요');
    // 진짜 프로그램은 갱신할 때 갱신 토큰도 바꾼다(가짜는 expires_at 만 바꾼다) — 진짜가 남겼을 파일을 그대로 흉내 낸다
    const touched = JSON.parse(readFileSync(server.paths.candidate, 'utf8'));
    assert.notEqual(touched.expires_at, server.seed.credentials.expires_at, '시험 준비: 가리는 동안 프로그램이 파일을 갱신했어야 해요');
    writeFileSync(server.paths.candidate, JSON.stringify({ ...touched, access_token: 'fake-access-ROTATED', refresh_token: 'fake-refresh-ROTATED' }));

    server.resetCalls();
    server.clearLines();
    await server.restart({ workspace: 'second team' });
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-ROTATED', '갱신된 파일을 버리고 씨앗 글(이미 쓴 갱신 토큰)을 다시 내밀었어요');
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    assert.ok(server.lines().some((line) => line.msg === 'seed resumed'), server.logText());
    assert.equal(server.logText().includes(server.seed.id), false, '씨앗의 이름은 로그에 남기지 않아요');
    notLeftBehind(server);
    assert.equal(existsSync(markerOf(server)), false, '끼운 뒤에는 표식도 치워요');
  });

  sub('표식은 있는데 파일이 없다 (프로그램이 갱신을 거절당해 지웠다): rejected_auth 로 적고, 다시 가리지 않는다', async (t2) => {
    const server = await startServer({ start: false, login: { tag: 'working' }, seed: { tag: 'refused-earlier' } });
    t2.after(() => server.close());
    mkdirSync(server.paths.candidateDir, { recursive: true });
    writeFileSync(markerOf(server), server.seed.id);
    await server.start();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_auth' }]);
    assert.deepEqual(candidateCalls(server, server.allCliCalls()), [], '프로그램이 지운 로그인을 씨앗 글로 다시 내밀었어요');
    assert.deepEqual(seedLines(server), ['seed rejected (login refused)']);
    assert.equal(existsSync(server.paths.candidateDir), false, '적은 뒤에는 옆 자리를 치워요');
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-working');
  });

  sub('표식 없이 남은 파일은 버리고, 씨앗 글로 처음부터 가린다', async (t2) => {
    const server = await startServer({ start: false, login: { tag: 'working' }, seed: { tag: 'new' } });
    t2.after(() => server.close());
    mkdirSync(server.paths.candidateDir, { recursive: true });
    writeFileSync(server.paths.candidate, JSON.stringify(makeCredentials({ tag: 'leftover' })));
    await server.start();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), server.seed.credentials, '표식 없는 파일을 끼웠어요');
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    assert.equal(server.lines().some((line) => line.msg === 'seed resumed'), false);
    notLeftBehind(server);
  });

  sub('다른 씨앗의 표식이 남은 것도 버리고, 지금 씨앗 글로 처음부터 가린다', async (t2) => {
    const server = await startServer({ start: false, login: { tag: 'working' }, seed: { tag: 'new' } });
    t2.after(() => server.close());
    mkdirSync(server.paths.candidateDir, { recursive: true });
    writeFileSync(server.paths.candidate, JSON.stringify(makeCredentials({ tag: 'previous-seed' })));
    writeFileSync(markerOf(server), sha256('fake-refresh-previous-seed'));
    await server.start();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), server.seed.credentials, '앞선 씨앗의 가리다 만 파일을 끼웠어요');
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    notLeftBehind(server);
    assert.equal(existsSync(markerOf(server)), false);
  });

  sub('거절을 적지 못하면 표식을 남긴다 → 다음에 켜도 가리지 않는다. 적을 수 있게 되면 그때 적고 치운다', async (t2) => {
    const server = await startServer({ start: false, login: { tag: 'working' }, seed: { tag: 'refused-earlier' } });
    t2.after(() => server.close());
    mkdirSync(server.paths.candidateDir, { recursive: true });
    writeFileSync(markerOf(server), server.seed.id);
    const blocker = `${server.paths.history}.tmp`;
    mkdirSync(blocker);   // 기록을 쓸 수 없게: 임시 파일 자리에 폴더를 둔다 (읽기는 된다 — 기록 파일은 아직 없다)
    await server.start();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.equal(server.files.readSeedHistory(), null, '시험 준비: 기록을 쓰지 못했어야 해요');
    assert.equal(existsSync(markerOf(server)), true, '적지 못했는데 표식을 지웠어요 (다음에 켜면 씨앗 글을 다시 내민다)');
    assert.deepEqual(candidateCalls(server, server.allCliCalls()), []);
    assert.ok(server.lines().some((line) => line.msg === 'seed rejection not recorded'), server.logText());

    server.resetCalls();
    await server.restart();
    assert.deepEqual(candidateCalls(server), [], '표식이 남아 있으면 다음에 켤 때도 가리지 않아요');
    assert.equal(existsSync(markerOf(server)), true);

    rmSync(blocker, { recursive: true, force: true });
    server.resetCalls();
    await server.restart();
    assert.deepEqual(candidateCalls(server), []);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_auth' }]);
    assert.equal(existsSync(server.paths.candidateDir), false);
  });

  await Promise.all(running);
});

test('씨앗: 거절 · 미정', { concurrency: true, timeout: 120_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));

  // 새 로그인이 거절되는 여러 모양 — 어느 것이든: 기록 rejected_auth, 옆 자리 치움, 잘 돌던 로그인은 그대로.
  // 프로그램이 파일을 지웠으면 첫 답에서 바로 적는다. 「로그인 안 됨」이라는 말뿐이면(파일은 그대로) 잇달아 세 번째에 적는다
  // (한 번은 잘못 본 것일 수 있다 — 그사이 다시 해 보는 간격은 시험에서 줄인다)
  const REFUSALS = {
    '「not authenticated」': { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, code: 1, err: 'Error: not authenticated\n' }] },
    '한국어 「세션이 만료」': { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, code: 1, err: 'Error: 세션이 만료되었습니다\n' }] },
    '갱신이 거절돼 프로그램이 파일을 지움': { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, deleteCredentials: true, code: 2, err: NO_RESPONSE }] },
    '답은 왔는데 파일이 사라짐': { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, deleteCredentials: true }] },
    '계정 확인 단계에서 거절': { 'account status': [{ whenEnv: ONLY_CANDIDATE, code: 1, err: 'Error: session expired\n' }] },
  };
  const FILE_GONE = ['갱신이 거절돼 프로그램이 파일을 지움', '답은 왔는데 파일이 사라짐'];
  const QUICK_RETRY = { seedRetryMs: [100] };
  const refusedLine = (server) => waitFor(() => seedLines(server).some((line) => line.startsWith('seed rejected')), { timeoutMs: 20_000, message: () => `거절로 적지 않았어요: ${server.logText()}` });
  for (const [name, scenario] of Object.entries(REFUSALS)) {
    sub(`거절된 씨앗 (${name}): rejected_auth — 잘 돌던 로그인은 건드리지 않고 계속 쓴다`, async (t2) => {
      const server = await startServer({ login: { tag: 'working' }, seed: { tag: 'refused' }, scenario, timing: QUICK_RETRY });
      t2.after(() => server.close());
      assert.equal(server.app.phase(), 'ready', server.logText());
      if (FILE_GONE.includes(name)) {
        assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_auth' }], '프로그램이 파일을 지웠으면 첫 답에서 바로 적어요');
      } else {
        await refusedLine(server);
        const steps = name === '계정 확인 단계에서 거절' ? 2 : 1;   // 가리기 한 번에 띄우는 수 (계정 확인까지 가면 둘)
        assert.equal(candidateCalls(server, server.allCliCalls()).length, 3 * steps, '말뿐인 거절은 잇달아 세 번째에 적어요');
      }
      assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_auth' }]);
      assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-working', '거절된 씨앗 때문에 잘 돌던 로그인이 바뀌었어요');
      assert.equal(existsSync(server.paths.previous), false);
      notLeftBehind(server);
      const lines = seedLines(server);
      assert.equal(lines.length, 1, lines.join(' | '));
      assert.match(lines[0], /^seed rejected \(.+\)$/);
      await assertServing(server, `거절 (${name})`);
    });
  }

  sub('거절된 씨앗은 다시 켜도 다시 가리지 않는다', async (t2) => {
    const server = await startServer({ login: { tag: 'working' }, seed: { tag: 'refused' }, scenario: REFUSALS['「not authenticated」'], timing: QUICK_RETRY });
    t2.after(() => server.close());
    await refusedLine(server);
    assert.equal(candidateCalls(server, server.allCliCalls()).length, 3, '잇달아 세 번 거절된 뒤에 적어요');
    server.setScenario({});   // 이제는 받아 줄 텐데도 — 한 번 거절된 씨앗은 다시 내밀지 않는다
    server.resetCalls();
    server.clearLines();
    await server.restart();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(candidateCalls(server), [], '거절된 씨앗을 다시 가렸어요');
    assert.deepEqual(server.cliCommands(), ['--version', 'workspace list', 'account status']);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_auth' }]);
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-working');
    assert.deepEqual(seedLines(server), ['existing login kept']);
    // 관리자가 로그에서 「이미 쓴 값」과 「전에 거절된 값」을 가를 수 있게 (README 5)
    assert.deepEqual(server.lines().filter((line) => line.msg === 'existing login kept').map((line) => line.seed), ['rejected_auth']);
  });

  sub('거절된 씨앗 + 로그인 없음: hf_login (끼우지 않는다)', async (t2) => {
    const server = await startServer({ login: 'seed', scenario: REFUSALS['「not authenticated」'], timing: QUICK_RETRY });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    // 거절로 적기 전(다시 가리는 사이)에도, 적은 뒤에도 로그인이 없으니 hf_login 이다
    assert.deepEqual((await server.request('GET', '/health')).json.problems, ['hf_login']);
    await refusedLine(server);
    assert.equal(existsSync(server.paths.credentials), false);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_auth' }]);
    notLeftBehind(server);
    await assertBlocked(server, 'hf_login', HF_LOGIN);
  });

  sub('다른 계정의 씨앗: rejected_account — 잘 돌던 로그인으로 계속 답하고, 다시 켜도 다시 가리지 않는다', async (t2) => {
    const scenario = { 'account status': [{ whenEnv: ONLY_CANDIDATE, out: { credits: 77, email: 'other-team@example.com', subscription_plan_type: 'team' } }] };
    const server = await startServer({ login: { tag: 'working' }, seed: { tag: 'other-account' }, scenario });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_account' }]);
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-working');
    assert.equal(existsSync(server.paths.previous), false);
    notLeftBehind(server);
    assert.match(seedLines(server)[0], /^seed rejected \(.+\)$/);
    assert.deepEqual(emailsIn(server.logText()), [], '다른 계정의 이메일이 로그에 그대로 남았어요');
    const account = await server.request('GET', '/account');
    assert.equal(account.status, 200, account.text);
    assert.equal(account.json.accountOk, true);
    assert.equal(account.json.account, 'ma***@example.com');
    assert.equal(account.json.credits, 4321.5, '다른 계정의 크레딧을 보여 주면 안 돼요');
    server.resetCalls();
    await server.restart();
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(candidateCalls(server), []);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_account' }]);
  });

  sub('다른 계정의 씨앗 + 로그인 없음: 끼우지 않는다 (503)', async (t2) => {
    const scenario = { 'account status': [{ whenEnv: ONLY_CANDIDATE, out: { credits: 77, email: 'other-team@example.com', subscription_plan_type: 'team' } }] };
    const server = await startServer({ login: 'seed', scenario });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    assert.equal(existsSync(server.paths.credentials), false, '정해진 계정이 아닌 로그인을 끼웠어요');
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_account' }]);
    await assertBlocked(server, 'hf_login', HF_LOGIN);
  });

  // 「로그인 안 됨」이라는 말뿐이고 새 로그인 파일은 그대로다: 한 번은 잘못 본 것일 수 있다 (씨앗을 버리면 새로 만들어야 한다)
  sub('「unauthorized」 한 번(파일은 그대로)으로는 씨앗을 버리지 않는다 — 다시 가려서 끼운다', async (t2) => {
    const server = await startServer({
      login: { tag: 'old' }, seed: { tag: 'new' }, timing: { seedRetryMs: [300] },
      scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, times: 1, code: 1, err: 'Error: unauthorized\n' }] },
    });
    t2.after(() => server.close());
    await waitFor(() => seedLines(server).length, { timeoutMs: 20_000, message: () => `다시 가리지 않았어요: ${server.logText()}` });
    assert.deepEqual(seedLines(server), ['seed applied'], server.logText());
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }], '한 번의 「unauthorized」로 씨앗을 거절로 적었어요');
    assert.deepEqual(server.files.readLogin(), server.seed.credentials);
    assert.equal(probeLists(server).length, 2, '한 번 실패 + 한 번 성공');
    notLeftBehind(server);
  });

  sub('같은 말이 잇달아 세 번이면 그때 rejected_auth — 가리기는 정확히 세 번', async (t2) => {
    const server = await startServer({
      login: { tag: 'working' }, seed: { tag: 'refused' }, timing: { seedRetryMs: [100] },
      scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, code: 1, err: 'Error: unauthorized\n' }] },
    });
    t2.after(() => server.close());
    await waitFor(() => seedLines(server).length, { timeoutMs: 20_000, message: () => `거절로 적지 않았어요: ${server.logText()}` });
    await sleep(500);   // 거절한 뒤에는 다시 가리지 않는다 — 다시 해 보는 간격(0.1초)의 다섯 배를 기다려 본다
    await server.idle();
    assert.deepEqual(seedLines(server), ['seed rejected (login refused)']);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'rejected_auth' }]);
    assert.equal(probeLists(server).length, 3);
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-working');
    notLeftBehind(server);
    await assertServing(server, '세 번 거절된 뒤');
  });

  // 연결 문제 · 알 수 없는 실패: 씨앗을 버리지 않는다 — 아무것도 적지 않고, 지금 로그인으로 답하면서, 다시 해 본다
  const TROUBLE = {
    '연결 문제 (응답 없음 + 로그인 힌트, 파일은 그대로)': { code: 2, err: NO_RESPONSE },
    '알 수 없는 실패': { code: 1, err: 'Error: something odd happened upstream\n' },
    'JSON 이 아닌 답': { code: 0, out: '<html>gateway error</html>' },
  };
  for (const [name, answer] of Object.entries(TROUBLE)) {
    sub(`가리지 못한 씨앗 (${name}): 미정으로 두고 다시 해 본 뒤 끼운다 — 그동안 지금 로그인이 답한다`, async (t2) => {
      const server = await startServer({
        login: { tag: 'old' }, seed: { tag: 'new' }, timing: { seedRetryMs: [700, 700, 700] },
        scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, times: 2, ...answer }] },
      });
      t2.after(() => server.close());
      // 켜진 직후: 아직 미정 — 아무것도 적지 않았고, 옛 로그인이 그대로다.
      // (세 번째 = 성공하는 가리기가 아직 뜨지 않았을 때만 본다. 컴퓨터가 아주 바빠 켜는 동안 벌써 다시 가렸다면 건너뛴다 — 끼운 뒤의 확인은 아래에서 한다)
      if (probeLists(server).length < 3) {
        assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-old');
        assert.deepEqual(rows(server), [], '미정인 씨앗은 기록하지 않아요 (적으면 다시 못 쓴다)');
        assert.equal(server.app.phase(), 'ready', `지금 로그인이 멀쩡하면 서버는 준비된 것이에요: ${server.logText()}`);
      }
      await assertServing(server, '미정인 동안');
      await waitFor(() => seedLines(server).includes('seed applied'), { timeoutMs: 20_000, message: () => `다시 해 보지 않았어요: ${server.logText()}` });
      await server.idle();
      await waitFor(() => server.app.phase() === 'ready', { timeoutMs: 10_000, message: () => server.logText() });
      assert.deepEqual(server.files.readLogin(), server.seed.credentials);
      assert.equal(refreshOf(server.paths.previous), 'fake-refresh-old');
      assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }], '실패한 시도는 적지 않고, 끼운 것만 한 줄');
      assert.equal(probeLists(server).length, 3, '두 번 실패 + 한 번 성공');
      notLeftBehind(server);
      await assertServing(server, '끼운 뒤');
    });
  }

  sub('다시 해 보는 간격은 늘어난다: 60초 → 2분 → 5분 → 그 뒤로 10분마다 (여기서는 0.15초 → 0.45초 → 0.9초 → 0.9초 …)', async (t2) => {
    const server = await startServer({
      login: { tag: 'old' }, seed: { tag: 'new' }, timing: { seedRetryMs: [150, 450, 900] },
      scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, times: 5, code: 2, err: NO_RESPONSE }] },
    });
    t2.after(() => server.close());
    await waitFor(() => seedLines(server).includes('seed applied'), { timeoutMs: 30_000, message: () => `다시 해 보지 않았어요: ${server.logText()}` });
    const probes = candidateCalls(server, server.allCliCalls()).filter((call) => commandOf(call) === 'workspace list');
    assert.equal(probes.length, 6, '다섯 번 실패 + 한 번 성공');
    const gaps = probes.slice(1).map((call, i) => call.at - probes[i].at);
    for (const [i, least] of [150, 450, 900, 900, 900].entries()) assert.ok(gaps[i] >= least - 20, `${i + 1}번째 다시 해 보기까지 ${gaps[i]}ms (적어도 ${least}ms)`);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    assert.equal(refreshOf(server.paths.credentials), 'fake-refresh-new');
  });

  sub('가리는 동안 프로그램이 토큰을 갱신했으면, 갱신된 그 파일이 제자리에 온다 (씨앗 글을 다시 쓰지 않는다)', async (t2) => {
    const server = await startServer({ login: 'seed', scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, touchCredentials: true }] } });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    const now = server.files.readLogin();
    assert.equal(now.refresh_token, server.seed.credentials.refresh_token);
    assert.notEqual(now.expires_at, server.seed.credentials.expires_at, '프로그램이 갱신한 파일이 아니라 씨앗의 옛 내용을 끼웠어요 (갱신된 토큰을 잃는다)');
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    notLeftBehind(server);
    await assertServing(server, '갱신된 새 로그인');
  });

  sub('작업공간을 정할 수 없는 새 로그인 + 잘 돌던 로그인: 끼우지도 기록하지도 않고, 잘 돌던 로그인은 그대로다', async (t2) => {
    const server = await startServer({
      login: { tag: 'working' }, seed: { tag: 'two-workspaces' },
      scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, out: TWO_WORKSPACES }] },
    });
    t2.after(() => server.close());
    assert.deepEqual(rows(server), [], '미정인 씨앗을 기록했어요');
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-working');
    assert.equal(existsSync(server.paths.previous), false);
    const probes = candidateCalls(server, server.allCliCalls());
    assert.deepEqual(probes.map(commandOf), ['workspace list'], '작업공간을 못 골랐으면 새 로그인의 계정 확인도 띄우지 않아요');
    // spec 6.5 의 5단계는 「problem hf_workspace」라고만 한다 — 잘 돌던 로그인으로 계속 답하든(지금 서버), 멈추든, 다른 계정 · 다른 작업공간으로 답하면 안 된다
    const account = await server.request('GET', '/account');
    const diag = await server.request('GET', '/diag');
    assert.equal(diag.status, 200, diag.text);
    if (account.status === 200) {
      assert.equal(account.json.accountOk, true);
      // 작업공간을 정해 두지 않은 서버의 /account 는 도우미처럼 이름을 비운다(tools/hf-helper.mjs:468-473, parity.test.mjs 가 견준다)
      // → 「잘 돌던 로그인의 작업공간 그대로」인지는 /diag 의 고른 작업공간으로 본다
      assert.equal(account.json.workspace, '');
      assert.equal(diag.json.login.workspace.name, 'Maker Team');
    } else {
      assert.equal(account.status, 503, account.text);
      assert.deepEqual(account.json, { error: HF_WORKSPACE, code: 'hf_workspace' });
    }
    assert.deepEqual(diag.json.workspaces, [
      { id: TWO_WORKSPACES[0].id, name: 'Maker Team', plan: 'team', selected: false },
      { id: TWO_WORKSPACES[1].id, name: 'Second Team', plan: 'free', selected: true },
    ], '관리자가 고를 수 있게 새 로그인의 작업공간 목록을 보여 줘야 해요');
    // 조용히 넘어가지 않는다 — 잘 돌던 로그인으로 계속 답하는 동안에도 관리자가 로그에서 알아볼 수 있게 (README 5)
    assert.deepEqual(waitingLines(server), [{ level: 'warn', msg: 'seed waiting (workspace)', problem: 'hf_workspace', workspaces: 2 }]);
  });

  sub('작업공간을 정할 수 없는 새 로그인 + 같은 계정의 잘 돌던 로그인도 작업공간이 둘: /health 는 hf_workspace (기록하지 않고, 잘 돌던 로그인 파일은 그대로)', async (t2) => {
    const server = await startServer({ login: { tag: 'working' }, seed: { tag: 'two-workspaces' }, scenario: { 'workspace list': { out: TWO_WORKSPACES } } });
    t2.after(() => server.close());
    const health = await server.request('GET', '/health');
    assert.equal(health.json.ready, false, health.text);
    assert.deepEqual(health.json.problems, ['hf_workspace']);
    assert.deepEqual(waitingLines(server).map((line) => line.workspaces), [2]);
    assert.deepEqual(rows(server), [], '미정인 씨앗을 기록했어요');
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-working');
    assert.deepEqual(candidateCalls(server, server.allCliCalls()).map(commandOf), ['workspace list']);
  });

  sub('가리지 못한 씨앗 + 로그인 없음: 준비 안 됨(503)으로 기다리다가, 다시 해 봐서 끼우면 준비된다', async (t2) => {
    const server = await startServer({
      login: 'seed', timing: { seedRetryMs: [1500, 700, 700] },
      scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, times: 1, code: 2, err: NO_RESPONSE }] },
    });
    t2.after(() => server.close());
    // 다시 가리기(두 번째)가 뜨기 전의 모습 — 컴퓨터가 아주 바빠 벌써 떴다면 건너뛴다 (끼운 뒤의 확인은 아래에서 한다)
    if (probeLists(server).length < 2) {
      assert.equal(server.app.phase(), 'degraded');
      assert.deepEqual(rows(server), []);
      assert.equal(existsSync(server.paths.credentials), false);
    }
    const waiting = await server.request('GET', '/account');
    if (probeLists(server).length < 2) {   // 답을 받은 뒤에도 아직 다시 가리지 않았다 → 그 답은 「기다리는 중」의 답이다
      assert.equal(waiting.status, 503, waiting.text);
      assert.ok(['hf_login', 'hf_unreachable'].includes(waiting.json.code), `spec 6.5 의 6단계는 hf_login, 가리는 중이라는 뜻으로는 hf_unreachable: ${waiting.json.code}`);
    }
    await waitFor(() => seedLines(server).includes('seed applied'), { timeoutMs: 20_000, message: () => `다시 해 보지 않았어요: ${server.logText()}` });
    await waitFor(() => server.app.phase() === 'ready', { timeoutMs: 10_000, message: () => server.logText() });
    assert.deepEqual(server.files.readLogin(), server.seed.credentials);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    await assertServing(server, '끼운 뒤');
  });

  sub('가리는 동안에는 다른 프로그램을 띄우지 않는다 (로그인 파일을 바꿔 끼우는 사이)', async () => {
    // 다시 가리기(두 번째 — 0.9초 걸리게 해 둔다)가 도는 사이에 읽기 요청을 보낸다.
    // 컴퓨터가 바빠 켜는 일이 길어지면 다시 가리기가 켜는 도중에 끝나 버려 그 「사이」를 맞출 수 없다 — 그러면 간격을 늘려 처음부터 다시 한다 (확인하는 내용은 같다)
    const DELAY = 900;
    const waits = [1000, 3000, 6000];
    for (const retryMs of waits) {
      const server = await startServer({
        login: { tag: 'old' }, seed: { tag: 'new' }, timing: { seedRetryMs: [retryMs, retryMs], listTtlMs: 0 },
        scenario: { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, times: 1, code: 2, err: NO_RESPONSE }, { whenEnv: ONLY_CANDIDATE, delayMs: DELAY }] },
      });
      try {
        await waitFor(() => probeLists(server).length >= 2, { timeoutMs: 20_000, message: () => `두 번째 가리기가 뜨지 않았어요: ${server.logText()}` });
        const during = !seedLines(server).includes('seed applied');   // 아직 끼우기 전이다 = 가리는 사이에 보낸다
        const list = await server.request('GET', '/list');
        assert.equal(list.status, 200, list.text);
        await server.idle();
        if (!during && retryMs !== waits[waits.length - 1]) continue;
        const calls = server.allCliCalls();
        const probeList = probeLists(server)[1];
        const probeStatus = calls.find((call) => commandOf(call) === 'account status' && call.env.HIGGSFIELD_CREDENTIALS_PATH === server.paths.candidate);
        const read = calls.find((call) => commandOf(call) === 'generate list');
        assert.ok(probeList && probeStatus && read, calls.map(commandOf).join(', '));
        assert.ok(read.at >= probeList.at + DELAY - 10, `가리는 프로그램이 도는 동안 목록 읽기가 떴어요 (${read.at - probeList.at}ms 뒤)`);
        assert.ok(read.at >= probeStatus.at, '가리기의 두 번째 호출보다 먼저 목록 읽기가 떴어요');
        assert.equal(read.env.HIGGSFIELD_CREDENTIALS_PATH, server.paths.credentials);
        assert.deepEqual(server.files.readLogin(), server.seed.credentials);
        return;
      } finally { await server.close(); }
    }
  });

  sub('작업공간을 정할 수 없는 새 로그인(여럿인데 정해 둔 것이 없다): hf_workspace, 기록하지 않음 → 정해 주고 다시 켜면 끼운다', async (t2) => {
    const server = await startServer({ login: 'seed', scenario: { 'workspace list': { out: TWO_WORKSPACES } } });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'hf_workspace', HF_WORKSPACE);
    assert.deepEqual(rows(server), [], '미정인 씨앗을 기록했어요');
    assert.equal(existsSync(server.paths.credentials), false, '작업공간을 모르는 로그인을 끼웠어요');
    assert.deepEqual(server.allCliCalls().map(commandOf), ['--version', 'workspace list'], '작업공간을 못 골랐으면 계정 확인도 띄우지 않아요 (추측하지 않는다)');
    const diag = await server.request('GET', '/diag');
    assert.equal(diag.status, 200, diag.text);
    assert.equal(diag.json.problems[0].code, 'hf_workspace');
    assert.match(diag.json.problems[0].fix, /S-6/);
    assert.deepEqual(diag.json.workspaces, [
      { id: TWO_WORKSPACES[0].id, name: 'Maker Team', plan: 'team', selected: false },
      { id: TWO_WORKSPACES[1].id, name: 'Second Team', plan: 'free', selected: true },
    ]);
    // 관리자가 작업공간을 정해 다시 배포했다 (이름, 대소문자 다르게)
    server.resetCalls();
    await server.restart({ workspace: 'second team' });
    assert.equal(server.app.phase(), 'ready', server.logText());
    assert.deepEqual(server.files.readLogin(), server.seed.credentials);
    assert.deepEqual(rows(server), [{ id: server.seed.id, result: 'applied' }]);
    const probeStatus = candidateCalls(server).find((call) => commandOf(call) === 'account status');
    assert.equal(probeStatus.env.HIGGSFIELD_WORKSPACE_ID, TWO_WORKSPACES[1].id, '이름이 아니라 그 작업공간의 id 를 넘겨야 해요');
    const after = await server.request('GET', '/diag');
    assert.equal('workspaces' in after.json, false, '작업공간 문제가 풀렸으면 목록은 보여 주지 않아요');
    assert.deepEqual(after.json.login.workspace, { name: 'Second Team', id: TWO_WORKSPACES[1].id });
  });

  sub('씨앗 기록(seed-history.json)을 읽지 못하면: 503 state — 씨앗을 가리지 않고, 깨진 기록도 그대로 둔다', async (t2) => {
    const garbage = '{ "v": 1, "seeds": [ {"id": "abc"';
    const server = await startServer({ seed: { tag: 'new' }, seedHistory: garbage });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    await assertBlocked(server, 'state', STATE);
    const names = server.allCliCalls().map(commandOf);
    assert.equal(names.includes('workspace list'), false, `썼는지 모르는 씨앗을 가렸어요: ${names.join(', ')}`);
    assert.equal(names.includes('account status'), false);
    assert.equal(readFileSync(server.paths.history, 'utf8'), garbage);
    assert.equal(server.files.readLogin().refresh_token, 'fake-refresh-file');
    notLeftBehind(server);
  });

  sub('씨앗 기록이 다른 모양(버전이 다름 · 배열이 아님)이어도 읽지 못한 것이다', async (t2) => {
    for (const text of [JSON.stringify({ v: 2, seeds: [] }), JSON.stringify({ v: 1, seeds: 'none' }), JSON.stringify([])]) {
      const server = await startServer({ seed: { tag: 'new' }, seedHistory: text });
      try {
        assert.equal(server.app.phase(), 'degraded', text);
        const r = await server.request('GET', '/account');
        assert.equal(r.status, 503, `${text}: ${r.text}`);
        assert.equal(r.json.code, 'state', text);
        assert.deepEqual(candidateCalls(server, server.allCliCalls()), [], text);
        assert.equal(readFileSync(server.paths.history, 'utf8'), text);
      } finally { await server.close(); }
    }
  });

  sub('씨앗이 없으면 기록 파일은 상관없다 (깨져 있어도 지금 로그인으로 켜진다)', async (t2) => {
    const server = await startServer({ seedHistory: 'not json' });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', server.logText());
    await assertServing(server, '씨앗 없음 + 깨진 기록');
    assert.equal(readFileSync(server.paths.history, 'utf8'), 'not json');
  });

  await Promise.all(running);
});
