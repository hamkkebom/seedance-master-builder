// 도우미 ↔ 서버 견주기 (spec 9.3).
// parity-cases.mjs 의 요청을 하나씩, 손대지 않은 도우미(정답지 — oracle.mjs)와 서버(harness.mjs)에 글자 하나 다르지 않게 보내고
// 요청마다 적힌 것만 견준다: 상태 코드 · generate 명령의 인자 배열 · 본문(또는 오류 문장).
// 두 쪽은 같은 가짜 CLI · 같은 시나리오 · 같은 하루 한도(PARITY_LIMITS)로 돈다.
//
// 묶음: 상태(오늘 만든 수 · 등록된 콘티 · 서버의 읽기 캐시)가 섞이지 않게 요청을 여섯 묶음으로 나누고, 묶음마다 새 정답지와 새 서버를
// 띄운다. 묶음 안에서는 parityCases 에 적힌 순서 그대로 하나씩 돈다 (콘티 목록은 「만들기 전」이 맨 앞, 「만든 뒤」가 맨 뒤).
//
// 정답지를 띄울 수 없는 곳(oracleBlockedReason — 예: tools/hf-helper.config.json 이 있는 PC)에서는 도우미의 답을 적어 둔
// case.expect 와만 견준다. SEEDANCE_PARITY_NO_ORACLE=1 로 일부러 그렇게 돌릴 수도 있다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';

import { FAKE_WORKSPACE, commandOf, sleep, startServer } from './helpers/harness.mjs';
import { oracleBlockedReason, startOracle } from './helpers/oracle.mjs';
import { FAKE, PARITY_LIMITS, comparableJson, generateArgv, parityCases } from './helpers/parity-cases.mjs';

const blocked = process.env.SEEDANCE_PARITY_NO_ORACLE === '1' ? 'SEEDANCE_PARITY_NO_ORACLE=1 로 정답지 없이 돌립니다.' : oracleBlockedReason();
const CLIENT = 'parity-client-0001';   // 서버에만 보내는 X-Maker-Client — 목록의 mine 이 실제로 붙게 (도우미에는 없는 머리말이다)
const CLIENT_TAG = createHash('sha256').update(CLIENT).digest('hex').slice(0, 8);
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isList = (c) => Array.isArray(c.compare.json) && c.compare.json.includes('items');
const isIdShape = (c) => Array.isArray(c.compare.json) && c.compare.json.includes('id-shape');

/* ====================================================================================================================
 * 일부러 다른 점 — 이 한 곳에만 적는다 (spec 9.3 · 4.3 · 4.4 · 6.4). 아래의 견주기 코드는 DIFF 에 물어보기만 한다.
 *
 *  ① 상태 코드      네 요청만 다르다 (parity-cases 의 compare.status === false): 서버의 답은 case.server { status, code, error? }
 *  ② 오류 본문      서버 { error, code } ↔ 도우미 { error }. 서버만 붙이는 code:
 *                   입력 검사 = 'bad_input' · 없는 길 = 'not_found' · Higgsfield 가 거절 = 상태 코드에 맞는 문장 목록의 코드
 *  ③ 오류 문장      입력 검사 문장은 도우미와 글자까지 같다. 그 밖(Higgsfield 가 거절 · ①의 네 요청)은 서버의 문장 목록을 쓴다
 *                   → 도우미와 견주지 않고 목록의 문장인지만 본다
 *  ④ 목록의 mine    서버만 붙인다 (맞는 X-Maker-Client 를 보냈고 그 작업이 등록부에 있을 때만).
 *                   떼는 일은 parity-cases 의 comparableJson(…, ['items']) 이 한다 (SERVER_ONLY_ITEM_KEYS)
 *  ⑤ /account       서버만 가진 팀 정보 scope · limits 는 떼고 견준다 (값은 teamFields 가 본다)
 * ==================================================================================================================== */
const DIFF = Object.freeze({
  // ① 서버가 내야 하는 상태 코드 (helperStatus = 도우미의 답)
  status: (c, helperStatus) => (c.compare.status === false ? c.server.status : helperStatus),
  // ② 서버가 붙여야 하는 code
  code(c, status) {
    if (c.compare.status === false) return c.server.code;
    if (c.compare.errorText) return status === 404 ? 'not_found' : 'bad_input';
    return { 402: 'hf_credits', 502: 'hf_error' }[status];
  },
  // ③ 서버의 문장 목록 (spec 4.4) 가운데 이 견주기에서 만나는 것. hf_error 는 가린 원문 한 줄을 덧붙일 수 있다 (spec 6.4)
  catalogue: Object.freeze({
    hf_credits: /^Higgsfield 크레딧이 부족해요\. 관리자가 충전한 뒤 다시 눌러 주세요\.$/,
    hf_error: /^Higgsfield가 요청을 받지 않았어요\. 잠시 뒤 다시 눌러 주세요\.( \(원문: [^<>\n]{1,160}\))?$/,
    unknown_state: /^접수됐는지 확인하지 못했어요\. 「만든 영상」에 새 영상이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요\.$/,
  }),
  // 사용자에게 보이는 문장에 쓰면 안 되는 낱말 (spec 0)
  bannedWords: Object.freeze(['도우미', '이 컴퓨터', '터미널', 'npm', 'CLI', 'SEEDANCE_', 'HIGGSFIELD_', 'Railway', 'Supabase']),
  // ⑤ /account 에서 서버만 가진 키
  accountOnly: Object.freeze(['scope', 'limits']),

  // 서버의 오류 본문이 ②③ 대로인가. helperText = 도우미의 문장 (입력 검사일 때만 견준다. 정답지가 없으면 적어 둔 문장)
  checkError(c, r, helperText) {
    const where = `${c.name} → ${r.status} ${r.text.slice(0, 300)}`;
    assert.deepEqual(Object.keys(r.json).sort(), ['code', 'error'], `오류 본문은 { error, code } — ${where}`);
    assert.equal(typeof r.json.error, 'string', where);
    assert.equal(r.json.code, DIFF.code(c, r.status), `code — ${where}`);
    if (c.compare.status === false) {
      if (c.server.error !== undefined) assert.equal(r.json.error, c.server.error, where);
      else assert.match(r.json.error, DIFF.catalogue[c.server.code], where);
    } else if (c.compare.errorText) assert.equal(r.json.error, helperText, `입력 검사 문장은 도우미와 같아야 한다 — ${where}`);
    else assert.match(r.json.error, DIFF.catalogue[r.json.code], `서버 문장 목록의 문장이 아니다 — ${where}`);
    for (const word of DIFF.bannedWords) assert.ok(!r.json.error.includes(word), `사용자에게 보이는 문장에 「${word}」 — ${where}`);
  },
  // ④ 서버의 목록 항목: 등록부에 있는 작업에만 mine 이 붙고, 값은 「이 손님이 만든 것인가」
  checkMine(c, items, jobs) {
    for (const item of items) {
      const job = jobs[item.id];
      if (!job) assert.equal('mine' in item, false, `${c.name}: 등록부에 없는 작업 ${item.id} 에 mine 이 붙었다`);
      else assert.equal(item.mine, job.c === CLIENT_TAG, `${c.name}: ${item.id} 의 mine`);
    }
  },
  // ⑤ /account: 서버의 본문을 { 도우미와 견줄 부분, 서버만의 부분 } 으로 나눈다
  splitAccount(json) {
    const helperPart = { ...json };
    const serverPart = {};
    for (const key of DIFF.accountOnly) { serverPart[key] = helperPart[key]; delete helperPart[key]; }
    return { helperPart, serverPart };
  },
  // ⑤ 서버만의 부분이 spec 4.3 대로인가 (같은 답의 도우미 쪽 숫자와 맞아야 한다). boardsUsed = 오늘 만든 콘티 수
  checkTeamFields(serverPart, helperPart, limits, boardsUsed = 0) {
    assert.deepEqual(serverPart, {
      scope: 'team',
      limits: {
        video: { used: helperPart.usedToday, limit: limits.videos, seconds: helperPart.secondsToday, secondsLimit: limits.seconds },
        board: { used: boardsUsed, limit: limits.boards },
      },
    });
  },
});

/* ---------- 묶음 나누기 ---------- */
const GROUPS = [
  { id: 'reads', title: '목록(만든 것이 없을 때) · 콘티 값 · 길 읽기', cases: [] },
  { id: 'cost', title: '영상 값 (GET /cost)', cases: [] },
  { id: 'video-ok-1', title: '영상 만들기 — 받아들인 요청 ①', cases: [] },
  { id: 'video-ok-2', title: '영상 만들기 — 받아들인 요청 ②', cases: [] },
  { id: 'video-no', title: '영상 만들기 — 막힌 요청 · Higgsfield 가 거절 · 일부러 다른 경우', cases: [] },
  { id: 'board', title: '콘티 만들기 → 콘티 목록(등록된 것만)', cases: [] },
];
const acceptedVideos = parityCases.filter((c) => c.name.startsWith('generate/') && c.expect.status === 200);
function groupOf(c) {
  if (c.name === 'board-list/empty-registry' || /^(list|board-cost|route)\//.test(c.name)) return 'reads';
  if (c.name.startsWith('cost/')) return 'cost';
  if (c.name.startsWith('generate/')) {
    if (c.expect.status !== 200) return 'video-no';
    return acceptedVideos.indexOf(c) < Math.ceil(acceptedVideos.length / 2) ? 'video-ok-1' : 'video-ok-2';
  }
  if (c.name.startsWith('board/') || c.name === 'board-list/registered-rows') return 'board';
  return '';   // 새 종류의 요청이 생기면 아래 「묶음 나누기」 시험이 알려 준다
}
const unassigned = [];
for (const c of parityCases) {
  const group = GROUPS.find((g) => g.id === groupOf(c));
  if (group) group.cases.push(c); else unassigned.push(c.name);
}

/* ---------- 두 쪽 띄우기 ---------- */
// options: { scenario, workspace } — 두 쪽에 똑같이 준다
async function startPair({ scenario, workspace } = {}) {
  const [oracle, server] = await Promise.allSettled([
    blocked ? null : startOracle({ limits: PARITY_LIMITS, scenario, workspace }),
    startServer({ limits: PARITY_LIMITS, scenario, ...(workspace ? { workspace } : {}) }),
  ]);
  const close = async () => {
    const results = await Promise.allSettled([
      oracle.status === 'fulfilled' && oracle.value ? oracle.value.close() : null,
      server.status === 'fulfilled' ? server.value.close() : null,   // close() 는 금지 명령(auth login · auth logout · workspace set)도 본다
    ]);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  };
  if (oracle.status === 'rejected' || server.status === 'rejected') {
    await close().catch(() => {});
    throw oracle.status === 'rejected' ? oracle.reason : server.reason;
  }
  assert.equal(server.value.app.phase(), 'ready', server.value.logText());
  return { oracle: oracle.value, server: server.value, close };
}

// 요청 하나를 두 쪽에 똑같이. body: 객체 · 글 · undefined
async function sendBoth(pair, method, path, body) {
  const raw = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const [mine, theirs] = await Promise.all([
    pair.server.request(method, path, { rawBody: raw, headers: { 'X-Maker-Client': CLIENT } }),
    pair.oracle ? pair.oracle.request(method, path, { body: raw }) : null,
  ]);
  return { mine, theirs };
}

// 요청이 올린 사진 파일이 사라질 때까지 잠깐 기다리고, 끝내 남은 것을 돌려준다
// (도우미는 답을 보낸 「뒤에」 지운다. 서버는 프로그램이 끝나면 지운다 — spec 6.6)
async function leftoverPhotos(calls, timeoutMs = 5000) {
  const paths = calls.flatMap((call) => (call.files || []).map((file) => file.path));
  const until = Date.now() + timeoutMs;
  while (paths.some((file) => existsSync(file)) && Date.now() < until) await sleep(20);
  return paths.filter((file) => existsSync(file));
}

// 본문을 견줄 모양으로: 'full' 그대로 · ['id-shape'] 번호의 모양 · ['items'] 항목들 + 목록의 나머지 키(usedToday · dailyLimit)
function comparable(c, json) {
  const shaped = comparableJson(json, c.compare.json);
  if (isList(c)) { const { items, ...rest } = isObject(json) ? json : {}; shaped.rest = rest; }
  return shaped;
}

/* ---------- 요청 하나 견주기 ---------- */
async function runCase(c, pair) {
  const { oracle, server } = pair;
  const scenario = c.scenario || {};
  server.setScenario(scenario);
  server.resetCalls();
  if (oracle) { oracle.setScenario(scenario); oracle.resetCalls(); }

  const body = c.body;   // 14MB 요청은 읽을 때마다 새로 만든다 → 한 번만 읽는다
  const { mine, theirs } = await sendBoth(pair, c.method, c.path, body);
  const myCalls = server.cliCalls();
  const theirCalls = oracle ? oracle.cliCalls() : [];
  const myGen = generateArgv(myCalls);
  const say = (who, r) => `${who}: ${c.method} ${c.path.slice(0, 80)} → ${r.status} ${r.text.slice(0, 300)}`;
  assert.ok(isObject(mine.json), `JSON 객체로 답하지 않았다 — ${say('서버', mine)}`);

  // 1. 살아 있는 도우미와 견준다
  if (oracle) {
    // 시험 도구 확인: 정답지는 적어 둔 대로 답해야 한다 (oracle.test.mjs 가 지킨다 — 어긋나면 서버가 아니라 도구 문제)
    assert.equal(theirs.status, c.expect.status, `정답지가 적어 둔 것과 다르게 답했다 (시험 도구 문제) — ${say('도우미', theirs)}`);
    assert.equal(mine.status, DIFF.status(c, theirs.status), `상태 코드 — ${say('서버', mine)} / ${say('도우미', theirs)}`);
    if (c.compare.generateArgv) assert.deepEqual(myGen, generateArgv(theirCalls), `generate 명령의 인자 배열이 도우미와 다르다 — ${say('서버', mine)}`);
    if (c.compare.json) assert.deepEqual(comparable(c, mine.json), comparable(c, theirs.json), `본문이 도우미와 다르다 — ${say('서버', mine)}`);
  }

  // 2. 도우미의 답을 적어 둔 case.expect 와 견준다 (정답지가 없으면 이것이 기준이다)
  assert.equal(mine.status, DIFF.status(c, c.expect.status), say('서버', mine));
  assert.deepEqual(myGen.map((argv) => argv[1]), c.expect.calls, `부른 generate 명령 — ${say('서버', mine)}`);
  if (c.expect.argv) assert.deepEqual(myGen, c.expect.argv);
  if (c.compare.json === 'full' && c.expect.json !== undefined) assert.deepEqual(mine.json, c.expect.json);
  if (isIdShape(c)) assert.deepEqual(comparableJson(mine.json, ['id-shape']), { id: '<uuid>', status: 'queued', keys: ['id', 'status'] });
  if (c.expect.itemIds) assert.deepEqual(comparableJson(mine.json, ['items']).items.map((item) => item.id), c.expect.itemIds);

  // 3. 서버만의 것 (일부러 다른 점 — DIFF)
  if (mine.status >= 400) DIFF.checkError(c, mine, oracle ? theirs.json && theirs.json.error : c.expect.error);
  if (isList(c)) DIFF.checkMine(c, mine.json.items, (server.files.readState() || { jobs: {} }).jobs);

  // 4. 서버가 프로그램을 부른 모양: 끝에 --json --no-color, 올린 사진은 남기지 않는다
  for (const call of myCalls.filter((one) => commandOf(one).startsWith('generate '))) assert.deepEqual(call.argv.slice(-2), ['--json', '--no-color']);
  if (oracle) await leftoverPhotos(theirCalls);   // 정답지 쪽은 기다리기만 한다 (남으면 정답지의 close() 가 폴더를 못 지워 알린다)
  assert.deepEqual(await leftoverPhotos(myCalls), [], '서버가 받은 사진 파일이 남았다');
}

/* ---------- 시험 ---------- */
test('견주기 묶음 나누기: 모든 요청이 정확히 한 번, 적힌 순서대로', () => {
  assert.deepEqual(unassigned, [], '묶음을 정하지 못한 요청');
  assert.equal(GROUPS.reduce((sum, group) => sum + group.cases.length, 0), parityCases.length);
  assert.equal(new Set(parityCases.map((c) => c.name)).size, parityCases.length, '요청 이름이 겹친다');
  for (const group of GROUPS) {
    assert.ok(group.cases.length > 0, `${group.id} 묶음이 비었다`);
    const order = group.cases.map((c) => parityCases.indexOf(c));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `${group.id} 묶음의 순서`);
  }
  // 콘티 목록의 두 요청은 순서가 뜻이 있다: 「만든 것이 없을 때」는 콘티 만들기가 없는 묶음에, 「등록된 것」은 콘티 묶음의 맨 끝에
  const reads = GROUPS.find((group) => group.id === 'reads').cases;
  assert.ok(reads.some((c) => c.name === 'board-list/empty-registry') && !reads.some((c) => c.path === '/storyboard' && c.method === 'POST'));
  const board = GROUPS.find((group) => group.id === 'board').cases;
  assert.equal(board[board.length - 1].name, 'board-list/registered-rows');
  assert.equal(parityCases.filter((c) => c.compare.status === false).length, 4, '상태 코드까지 다른 요청은 네 개다 (DIFF ①)');
});

test('견주기: 요청 묶음마다 도우미와 서버가 같은 답 · 같은 generate 명령 (spec 9.3)', { concurrency: GROUPS.length, timeout: 300000 }, async (t) => {
  if (blocked) t.diagnostic(`정답지(도우미)를 띄우지 않고, 적어 둔 도우미의 답과만 견줍니다 — ${blocked}`);
  await Promise.all(GROUPS.map((group) => t.test(`${group.title} — ${group.cases.length}개`, { timeout: 120000 }, async (g) => {
    const pair = await startPair();
    try {
      for (const c of group.cases) await g.test(c.name, { timeout: 40000 }, () => runCase(c, pair));
    } finally {
      await pair.close();
    }
  })));
});

// /account 는 요청 묶음에 없다 (본문에 서버만의 키가 있어 따로 본다): 도우미 모양 그대로 + scope · limits (spec 4.3)
const ACCOUNT_SCENARIO = Object.freeze({   // 작업공간의 크레딧과 계정의 크레딧이 다르게 — 어느 쪽을 보여 주는지 드러나게
  'workspace list': { out: [{ id: FAKE.workspace.id, name: FAKE.workspace.name, plan_type: 'team', credits: 111, user_role: 'owner', is_selected: true }] },
});
const videoBody = (label) => ({ prompt: `견주기 /account — ${label}`, duration: 7, aspect_ratio: '9:16', resolution: '720p' });

test('견주기: GET /account — 작업공간을 정해 두지 않았을 때', { timeout: 120000 }, async (t) => {
  const pair = await startPair({ scenario: ACCOUNT_SCENARIO });
  t.after(() => pair.close());
  let first = null;

  await t.test('workspace 말고는 도우미와 같고, 서버만의 scope · limits 가 붙는다', async () => {
    first = await sendBoth(pair, 'GET', '/account');
    const { mine, theirs } = first;
    assert.equal(mine.status, 200, mine.text);
    const { helperPart, serverPart } = DIFF.splitAccount(mine.json);
    DIFF.checkTeamFields(serverPart, helperPart, PARITY_LIMITS);
    const expected = theirs ? theirs.json : {   // 정답지가 없을 때: oracle.test.mjs 가 도우미에 물어 확인한 모양
      signedIn: true, plan: FAKE.plan, credits: FAKE.credits, account: FAKE.maskedEmail, locked: true, lockedAccount: FAKE.maskedEmail, accountOk: true,
      activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '',
      usedToday: 0, dailyLimit: PARITY_LIMITS.videos, secondsToday: 0, dailySeconds: PARITY_LIMITS.seconds,
    };
    if (theirs) assert.equal(theirs.status, 200, theirs.text);
    assert.deepEqual(Object.keys(helperPart).sort(), Object.keys(expected).sort(), '도우미와 같은 키');
    assert.deepEqual({ ...helperPart, workspace: null }, { ...expected, workspace: null });
    assert.equal(helperPart.credits, FAKE.credits);   // 작업공간을 정해 두지 않았으면 계정의 크레딧 (작업공간의 111 이 아니다)
  });

  // spec 4.3 은 workspace 를 「이름 또는 ''」라고만 적었다. 도우미는 작업공간을 정해 두지 않았으면(SEEDANCE_HF_WORKSPACE 없음) '' 이고,
  // 같은 문단의 credits 도 「정해 두었을 때만 작업공간의 값(도우미와 같게)」이다 → 도우미와 같은 것이 가장 맞는 읽기다.
  await t.test('workspace: 작업공간을 정해 두지 않았으면 도우미처럼 빈 글자', () => {
    assert.ok(first, '앞의 시험이 답을 받지 못했다');
    assert.equal(first.mine.json.workspace, first.theirs ? first.theirs.json.workspace : '');
  });

  await t.test('만든 뒤의 수(usedToday · secondsToday)도 같다 — 받아들인 요청 하나, Higgsfield 가 거절한 요청 하나', async () => {
    let r = await sendBoth(pair, 'POST', '/generate', videoBody('받아들인 요청'));
    assert.equal(r.mine.status, 200, r.mine.text);
    // Higgsfield 가 거절(502): 도우미는 센 것을 돌려주지 않는다. 서버도 그대로 둔다 (spec 7.2-12)
    for (const side of [pair.server, pair.oracle]) if (side) side.setScenario({ ...ACCOUNT_SCENARIO, 'generate create': { code: 3, err: 'Error: duration: Input should be less than or equal to 30\n' } });
    r = await sendBoth(pair, 'POST', '/generate', videoBody('거절된 요청'));
    assert.equal(r.mine.status, 502, r.mine.text);
    if (r.theirs) assert.equal(r.theirs.status, 502, r.theirs.text);
    for (const side of [pair.server, pair.oracle]) if (side) side.setScenario(ACCOUNT_SCENARIO);

    const { mine, theirs } = await sendBoth(pair, 'GET', '/account');
    assert.equal(mine.status, 200, mine.text);
    const { helperPart, serverPart } = DIFF.splitAccount(mine.json);
    DIFF.checkTeamFields(serverPart, helperPart, PARITY_LIMITS);
    assert.deepEqual([helperPart.usedToday, helperPart.secondsToday], theirs ? [theirs.json.usedToday, theirs.json.secondsToday] : [2, 14]);
    assert.deepEqual([helperPart.dailyLimit, helperPart.dailySeconds], [PARITY_LIMITS.videos, PARITY_LIMITS.seconds]);
  });
});

test('견주기: GET /account — 작업공간을 정해 두었을 때 (이름 · 그 작업공간의 크레딧)', { timeout: 120000 }, async (t) => {
  const pair = await startPair({ scenario: ACCOUNT_SCENARIO, workspace: FAKE_WORKSPACE.name });
  t.after(() => pair.close());
  const { mine, theirs } = await sendBoth(pair, 'GET', '/account');
  assert.equal(mine.status, 200, mine.text);
  const { helperPart, serverPart } = DIFF.splitAccount(mine.json);
  DIFF.checkTeamFields(serverPart, helperPart, PARITY_LIMITS);
  if (theirs) {
    assert.equal(theirs.status, 200, theirs.text);
    assert.deepEqual(helperPart, theirs.json);
  }
  assert.deepEqual([helperPart.workspace, helperPart.credits], [FAKE_WORKSPACE.name, 111]);
});

test('견주기: GET /list — refs 는 사진만 센다 (영상 · 소리는 세지 않는다)', { timeout: 120000 }, async (t) => {
  const media = (n, role) => ({ data: { id: `b000000${n}-0000-4000-8000-00000000000${n}`, type: role === 'image' ? 'media_input' : `${role}_input` }, role });
  const row = { id: 'a00000f4-0000-4000-8000-0000000000f4', job_type: 'seedance_2_5', status: 'completed', created_at: '2026-12-04T10:00:00Z', result_url: 'https://cdn.example.invalid/videos/f4.mp4',
    params: { aspect_ratio: '9:16', duration: 15, generate_audio: false, medias: [media(1, 'image'), media(2, 'video'), media(3, 'audio')], prompt: '셋을 붙인 영상', resolution: '720p' } };
  const pair = await startPair({ scenario: { 'generate list': { out: [row] } } });
  t.after(() => pair.close());
  const { mine, theirs } = await sendBoth(pair, 'GET', '/list');
  assert.deepEqual([mine.json.items[0].refs, mine.json.items[0].song, mine.json.items[0].prev], [1, true, true]);
  if (theirs) assert.equal(theirs.json.items[0].refs, 1);
});
