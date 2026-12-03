// 비밀 값이 새지 않는가 — spec 9.2 의 T11(표식 심기) · T12(프로그램에 넘기는 환경), 4.3 의 /diag, 6.1 의 씨앗 변수.
// 방법: 로그인 파일 · 씨앗 · 통행증 · 프롬프트 · 프로그램이 실패하며 찍는 글에 「표식」(이번 실행에만 있는 글자)을 심고,
//       서버가 내보내는 모든 것(응답의 머리말 · 본문, 로그 줄, 자료 폴더의 파일)을 뒤져 그 표식이 하나도 없는지 본다.
// 표식은 실행할 때 무작위로 만든다 — 이 파일에는 토큰처럼 보이는 글자가 없다.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { FAKE_ACCOUNT, FAKE_WORKSPACE, commandOf, makeCredentials, startServer, waitFor } from './helpers/harness.mjs';
import { emailsIn, freePort, removeDir, sha256, startMain, tempDir, unexpectedEnvNames } from './helpers/login-util.mjs';

const ONLY_CANDIDATE = { HIGGSFIELD_CREDENTIALS_PATH: 'candidate' };
const VIDEO_BODY = { duration: 5, aspect_ratio: '9:16', resolution: '720p' };
const costOf = (seconds) => `/cost?duration=${seconds}&aspect_ratio=9:16&resolution=720p`;

// 토큰처럼 생긴 표식: 글자와 숫자가 섞인 40자 남짓 (spec 6.4 의 redact 가 가려야 하는 모양)
const canary = (label) => `cn${label}${randomBytes(18).toString('hex')}9z`;
// JWT 모양. 우연히 실패를 가르는 낱말(spec 6.4 — 'TLS' 같은 짧은 것)이 들어가면 다시 만든다 (시험이 어쩌다 다른 길로 가지 않게)
function jwtLike() {
  for (;;) {
    const value = `eyJ${randomBytes(18).toString('base64url')}.${randomBytes(24).toString('base64url')}.${randomBytes(18).toString('base64url')}`;
    if (!/tls|econn|timeout|balance/i.test(value)) return value;
  }
}
const loginWith = (access, refresh) => ({ ...makeCredentials({ tag: 'canary' }), access_token: access, refresh_token: refresh });

// 글 안에 표식 · 통행증 · 가려지지 않은 이메일이 없는지. 잘려서 앞부분만 남은 것도 잡는다(앞 20자).
// 실패 글에는 표식의 이름과 그 둘레 몇 글자만 싣는다
function assertClean(where, text, needles) {
  for (const [name, value] of Object.entries(needles)) {
    const head = value.length > 24 ? value.slice(0, 20) : value;
    const at = text.indexOf(head);
    if (at !== -1) {
      const around = text.slice(Math.max(0, at - 70), at).replace(/\s+/g, ' ');
      assert.fail(`${where} 에 ${name} 이(가) ${text.includes(value) ? '그대로' : '앞부분이'} 들어 있어요 (바로 앞: …${around})`);
    }
  }
  assert.deepEqual(emailsIn(text), [], `${where} 에 가려지지 않은 이메일 주소가 있어요`);
}
// 자료 폴더의 파일들 — 로그인 파일 자신(토큰을 담는 자리)만 빼고 전부
function otherFiles(server) {
  const own = new Set([server.paths.credentials, server.paths.previous, server.paths.candidate].map((file) => path.resolve(file)));
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (!own.has(path.resolve(full))) out.push(full);
    }
  };
  if (existsSync(server.paths.dataDir)) walk(server.paths.dataDir);
  return out;
}
const filesText = (server) => otherFiles(server).map((file) => `${path.basename(file)}\n${readFileSync(file, 'utf8')}`).join('\n');
// 요청을 보내고 받은 것(상태 · 머리말 · 본문)을 모아 둔다
function recorder(server, headers = {}) {
  const seen = [];
  const send = async (method, route, options = {}) => {
    // 요청 번호는 요청마다 새로 (같은 번호를 다시 쓰면 「같은 요청」으로 보고 앞의 답을 돌려준다 — spec 7.5)
    const r = await server.request(method, route, { ...options, headers: { 'x-request-id': `rq-${randomBytes(8).toString('hex')}`, ...headers, ...options.headers } });
    seen.push(`${method} ${route} → ${r.status}\n${JSON.stringify(r.headers)}\n${r.text}`);
    return r;
  };
  return { send, text: () => seen.join('\n\n') };
}

/* ============================== T11 ============================== */
test('T11: 표식을 심고 뒤진다 — 응답 · 로그 · 파일 어디에도 토큰 · 통행증 · 이메일 전체 · 프롬프트가 없다', { concurrency: true, timeout: 120_000 }, async (t) => {
  const running = [];
  const sub = (name, fn) => running.push(t.test(name, fn));

  sub('돌아가는 서버: 로그인 파일 · 씨앗 · 통행증 · 프롬프트 · 프로그램이 실패하며 찍은 글', async (t2) => {
    const secret = {
      '로그인 파일의 access_token': canary('FileAccess'), '로그인 파일의 refresh_token': canary('FileRefresh'),
      '씨앗의 access_token': canary('SeedAccess'), '씨앗의 refresh_token': canary('SeedRefresh'),
      '프로그램이 찍은 토큰': canary('CliToken'), '프로그램이 찍은 JWT': jwtLike(),
      '메이커 번호(X-Maker-Client)': canary('Client').slice(0, 48),
      '프롬프트': `표식${randomBytes(6).toString('hex')} 바닷가를 걷는 사람`,
    };
    const fileLogin = loginWith(secret['로그인 파일의 access_token'], secret['로그인 파일의 refresh_token']);
    const seedLogin = loginWith(secret['씨앗의 access_token'], secret['씨앗의 refresh_token']);
    const server = await startServer({ login: { credentials: fileLogin }, seed: { credentials: seedLogin }, timing: { accountTtlMs: 0, workspaceTtlMs: 0 } });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'ready', '씨앗이 끼워져야 시험이 뜻이 있어요');
    assert.deepEqual(server.files.readLogin(), seedLogin);
    const pass = server.pass;
    secret['통행증'] = pass;
    secret['통행증의 서명'] = pass.split('.')[2];
    const { send, text } = recorder(server, { 'x-maker-client': secret['메이커 번호(X-Maker-Client)'] });
    // 프로그램이 실패하면서 비밀 값을 그대로 찍는다고 치자 (이메일 · 토큰 · JWT · 로그인 파일의 값 · 통행증).
    // 찍을 때마다 순서를 돌린다 — 서버가 남기는 것은 한 줄의 앞 160자뿐이라, 어느 값이든 맨 앞에 오는 경우가 있어야 한다
    const pieces = [
      'for owner-person@example.com and Second.Owner+tag@mail.example.com', `token ${secret['프로그램이 찍은 토큰']}`,
      `bearer ${secret['프로그램이 찍은 JWT']}`, `access ${secret['씨앗의 access_token']}`, `refresh ${secret['씨앗의 refresh_token']}`,
      `old ${secret['로그인 파일의 access_token']} ${secret['로그인 파일의 refresh_token']}`, `pass ${pass}`,
    ];
    let turn = 0;
    const leak = (lead) => {
      const at = turn % pieces.length;
      turn += 1;
      return `${lead} ${[...pieces.slice(at), ...pieces.slice(0, at)].join(' ')}\n`;
    };

    await send('GET', '/health');
    await send('GET', '/health', { token: '', origin: '' });
    await send('GET', '/diag');
    assert.equal((await send('GET', '/account')).status, 200);
    await send('GET', '/accounts');
    // 틀린 통행증 · 지난 통행증 · 통행증이 아닌 글 — 거절하되, 받은 글을 답이나 로그에 옮겨 적지 않는다
    secret['서명이 틀린 통행증'] = server.mintPass({ key: 'wrong' });
    secret['서명이 틀린 통행증의 서명'] = secret['서명이 틀린 통행증'].split('.')[2];
    secret['지난 통행증'] = server.mintPass({ expInMs: -60_000 });
    secret['통행증 자리에 온 글'] = canary('NotPass');
    for (const name of ['서명이 틀린 통행증', '지난 통행증', '통행증 자리에 온 글']) {
      const refused = await send('GET', '/account', { token: secret[name], ip: server.nextIp() });
      assert.equal(refused.status, 401, `${name}: ${refused.text}`);
    }
    server.setScenario({
      'generate list': { code: 1, err: leak('Error: upstream rejected the request') },
      'generate cost seedance_2_5 --prompt=cost --duration=6': { code: 1, err: leak('Error: quota check failed') },
      'generate cost seedance_2_5 --prompt=cost --duration=7': { code: 2, err: leak('Error: connection refused') },
      'generate cost seedance_2_5 --prompt=cost --duration=8': { code: 1, out: leak('partial answer'), err: `${leak('fatal: something broke')}Hint: ${leak('look')}` },
      'generate cost seedance_2_5 --prompt=cost --duration=9': { code: 0, out: leak('this is not json') },
      'generate create': [{ times: 1, code: 1, err: leak('Error: create refused') }, { times: 1, code: 1, err: leak('Error: insufficient credits') }],
      'account status': [{ times: 1, code: 1, err: leak('Error: status unavailable') }],
      'workspace list': [{ times: 1, code: 3, out: leak('{"oops":'), err: leak('Error: list unavailable') }],
      'generate get': { code: 1, err: leak('Error: lookup failed') },
    });
    const refusedList = await send('GET', '/list');
    assert.equal(refusedList.status, 502, refusedList.text);
    assert.match(refusedList.json.error, /\(원문: /, '원문이 붙는 경우여야 가리는 것을 볼 수 있어요');
    assert.equal((await send('GET', costOf(6))).status, 502);
    assert.equal((await send('GET', costOf(7))).status, 503);
    assert.equal((await send('GET', costOf(8))).status, 502);
    await send('GET', costOf(9));
    await send('GET', '/account');
    await send('GET', '/accounts');
    const body = { ...VIDEO_BODY, prompt: secret['프롬프트'] };
    assert.equal((await send('POST', '/generate', { body })).status, 502);
    assert.equal((await send('POST', '/generate', { body: { ...body, duration: 6 } })).status, 402);
    const made = await send('POST', '/generate', { body: { ...body, duration: 7 } });
    assert.equal(made.status, 200, made.text);
    await send('POST', '/generate', { body: { draft_job_id: 'a0000002-0000-4000-8000-000000000002' } });
    const board = await send('POST', '/storyboard', { body: { prompt: secret['프롬프트'], aspect_ratio: '16:9' } });
    assert.equal(board.status, 200, board.text);
    await send('GET', '/storyboard/list');
    await send('GET', `/storyboard/image?id=${board.json.id}`);
    await send('GET', '/diag');
    // 마지막으로 로그인이 풀린다 (그때도 같은 글을 찍는다)
    server.setScenario({ 'generate list': { code: 1, err: leak('Error: not authenticated') } });
    const lost = await send('GET', '/list');
    assert.equal(lost.status, 503, lost.text);
    assert.equal(lost.json.code, 'hf_login');
    await send('GET', '/account');
    await send('GET', '/health');
    await send('GET', '/diag');

    // 시험이 제대로 돌았는지: 만든 것이 감사 로그에 남았고(통행증 · 메이커 번호는 앞 8글자 해시로만), 실패도 로그에 남았다
    const lines = server.lines();
    const audit = lines.filter((line) => line.msg === 'create');
    assert.equal(audit.length, 2, '만든 영상 · 콘티가 한 줄씩 남아야 해요');
    for (const line of audit) {
      assert.equal(line.who, sha256(pass).slice(0, 8));
      assert.equal(line.client, sha256(secret['메이커 번호(X-Maker-Client)']).slice(0, 8));
      assert.equal('prompt' in line, false);
    }
    assert.ok(lines.filter((line) => line.level !== 'info').length >= 6, '실패한 호출들이 로그에 남아야 해요');

    assertClean('응답', text(), secret);
    assertClean('로그', server.logText(), secret);
    assertClean('자료 폴더의 파일(로그인 파일 제외)', filesText(server), secret);
    // 로그인 파일에는 그대로 있어야 한다 (가리는 것은 내보낼 때의 일이다)
    assert.equal(readFileSync(server.paths.credentials, 'utf8').includes(secret['씨앗의 refresh_token']), true);
    assert.equal(readFileSync(server.paths.previous, 'utf8').includes(secret['로그인 파일의 refresh_token']), true);
  });

  sub('켜는 중의 실패: 새 로그인 가리기 · 로그인 확인이 실패하며 찍은 글', async (t2) => {
    const secret = {
      '로그인 파일의 access_token': canary('FileAccess'), '로그인 파일의 refresh_token': canary('FileRefresh'),
      '씨앗의 access_token': canary('SeedAccess'), '씨앗의 refresh_token': canary('SeedRefresh'),
      '프로그램이 찍은 토큰': canary('CliToken'), '프로그램이 찍은 JWT': jwtLike(),
    };
    const leak = (lead) => `${lead} for owner-person@example.com: token ${secret['프로그램이 찍은 토큰']} bearer ${secret['프로그램이 찍은 JWT']} login ${Object.values(secret).slice(0, 4).join(' ')}\n`;
    const server = await startServer({
      login: { credentials: loginWith(secret['로그인 파일의 access_token'], secret['로그인 파일의 refresh_token']) },
      seed: { credentials: loginWith(secret['씨앗의 access_token'], secret['씨앗의 refresh_token']) },
      scenario: {
        'workspace list': [{ whenEnv: ONLY_CANDIDATE, code: 1, err: leak('Error: probe failed') }],
        'account status': { code: 1, err: leak('Error: status failed') },
      },
    });
    t2.after(() => server.close());
    assert.equal(server.app.phase(), 'degraded');
    secret['통행증'] = server.pass;
    const { send, text } = recorder(server);
    await send('GET', '/health');
    const diag = await send('GET', '/diag');
    assert.equal(diag.status, 200, diag.text);
    for (const route of ['/account', '/list', costOf(5)]) assert.equal((await send('GET', route)).status, 503);
    assert.equal((await send('POST', '/generate', { body: { ...VIDEO_BODY, prompt: '바닷가' } })).status, 503);
    assert.ok(server.lines().filter((line) => line.level !== 'info').length >= 2, server.logText());
    assertClean('응답', text(), secret);
    assertClean('로그', server.logText(), secret);
    assertClean('자료 폴더의 파일(로그인 파일 제외)', filesText(server), secret);
  });

  sub('거절된 씨앗: 기록에는 해시만 남는다 — 다른 계정의 이메일도 남지 않는다', async (t2) => {
    for (const refuse of ['auth', 'account']) {
      const secret = { '씨앗의 access_token': canary('SeedAccess'), '씨앗의 refresh_token': canary('SeedRefresh'), '프로그램이 찍은 토큰': canary('CliToken') };
      const scenario = refuse === 'auth'
        ? { 'workspace list': [{ whenEnv: ONLY_CANDIDATE, code: 1, err: `Error: not authenticated (intruder@example.com, ${secret['프로그램이 찍은 토큰']}, ${secret['씨앗의 refresh_token']})\n` }] }
        : { 'account status': [{ whenEnv: ONLY_CANDIDATE, out: { credits: 3, email: 'intruder@example.com', subscription_plan_type: 'team' } }] };
      // 말뿐인 「로그인 안 됨」은 잇달아 세 번째에 거절로 적는다 — 다시 해 보는 간격을 줄여 그때까지 기다린다
      const server = await startServer({ seed: { credentials: loginWith(secret['씨앗의 access_token'], secret['씨앗의 refresh_token']) }, scenario, timing: { seedRetryMs: [100] } });
      try {
        const saved = await waitFor(() => server.files.readSeedHistory(), { timeoutMs: 20_000, message: () => `거절로 적지 않았어요 (${refuse})` });
        assert.deepEqual(saved.seeds.map((row) => [row.id, row.result]), [[sha256(secret['씨앗의 refresh_token']), `rejected_${refuse}`]]);
        const { send, text } = recorder(server);
        await send('GET', '/health');
        await send('GET', '/diag');
        await send('GET', '/account');
        assertClean(`응답 (${refuse})`, text(), secret);
        assertClean(`로그 (${refuse})`, server.logText(), secret);
        assertClean(`자료 폴더의 파일 (${refuse})`, filesText(server), secret);
        assert.equal(existsSync(server.paths.candidate), false, '거절된 새 로그인 파일을 치우지 않았어요');
      } finally { await server.close(); }
    }
  });

  await Promise.all(running);
});

/* ============================== T12 ============================== */
test('T12: 프로그램에 넘기는 환경 — 서버의 비밀 변수는 없고, 로그인 · 설정 파일 자리는 자료 폴더 안이며, stdin 은 파이프가 아니다', { timeout: 60_000 }, async (t) => {
  // 서버 프로세스에 있을 법한 변수들을 심어 둔다 — 하나도 자식에게 넘어가면 안 된다
  const planted = {
    HIGGSFIELD_CREDENTIALS_JSON: JSON.stringify(makeCredentials({ tag: 'planted' })),
    MAKER_AUTH_URL: 'https://planted.example.com/functions/v1/seedance-maker', MAKER_PASSWORD: canary('MakerPassword'), MAKER_ANYTHING_ELSE: '1',
    RAILWAY_VOLUME_MOUNT_PATH: path.join(tmpdir(), 'planted-volume'), RAILWAY_ENVIRONMENT_NAME: 'production', RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '200',
    RAILWAY_TOKEN: canary('RailwayToken'), SEEDANCE_HF_ACCOUNT: 'planted@example.com', SEEDANCE_PAUSED: '1', SEEDANCE_DATA_DIR: path.join(tmpdir(), 'planted-data'),
    DEEPSEEK_API_KEY: canary('Deepseek'), SUPABASE_SERVICE_ROLE_KEY: canary('Supabase'), GITHUB_TOKEN: canary('Github'),
    NODE_OPTIONS: '--no-warnings', SOME_PARENT_ONLY_VARIABLE: canary('Parent'),
  };
  const before = Object.fromEntries(Object.keys(planted).map((name) => [name, process.env[name]]));
  Object.assign(process.env, planted);
  t.after(() => {
    for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  });

  const server = await startServer({ login: { tag: 'old' }, seed: { tag: 'new' }, timing: { accountTtlMs: 0, workspaceTtlMs: 0 } });
  t.after(() => server.close());
  assert.equal(server.app.phase(), 'ready', server.logText());
  for (const [method, route, body] of [
    ['GET', '/account'], ['GET', '/list'], ['GET', costOf(5)], ['GET', '/storyboard/cost?aspect_ratio=16:9'],
    ['POST', '/generate', { ...VIDEO_BODY, prompt: '바닷가를 걷는 사람' }], ['POST', '/generate', { draft_job_id: 'a0000002-0000-4000-8000-000000000002' }],
    ['POST', '/storyboard', { prompt: '바닷가 콘티', aspect_ratio: '16:9' }], ['GET', '/storyboard/list'],
  ]) {
    const r = await server.request(method, route, body ? { body } : {});
    assert.equal(r.status, 200, `${method} ${route}: ${r.text}`);
  }
  const calls = server.allCliCalls();
  const seen = new Set(calls.map(commandOf));
  for (const command of ['--version', 'workspace list', 'account status', 'generate list', 'generate cost', 'generate create', 'generate get']) {
    assert.ok(seen.has(command), `시험이 ${command} 를 한 번도 띄우지 못했어요`);
  }
  assert.ok(calls.some((call) => call.env.HIGGSFIELD_CREDENTIALS_PATH === server.paths.candidate), '새 로그인을 가리는 호출도 봐야 해요');

  const inside = (file) => { const rel = path.relative(server.paths.dataDir, file); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); };
  for (const call of calls) {
    const command = commandOf(call);
    const names = call.envKeys.map((name) => name.toUpperCase());
    assert.deepEqual(unexpectedEnvNames(call.envKeys), [], `${command}: 넘기면 안 되는 변수`);
    assert.equal(names.includes('HIGGSFIELD_CREDENTIALS_JSON'), false, `${command}: 씨앗 변수가 자식에게 넘어갔어요`);
    assert.deepEqual(names.filter((name) => /^(MAKER_|RAILWAY_|SEEDANCE_)/.test(name)), [], `${command}: 서버 설정 변수가 자식에게 넘어갔어요`);
    for (const name of Object.keys(planted)) assert.equal(names.includes(name), false, `${command}: ${name} 이(가) 자식에게 넘어갔어요`);
    assert.notEqual(call.stdin, 'pipe', `${command}: stdin 이 파이프예요 (프로그램이 입력을 기다리며 멈출 수 있다)`);
    assert.equal(call.hasStdin, false);
    // 로그인 · 설정 파일 자리는 자료 폴더 안
    assert.ok([server.paths.credentials, server.paths.candidate].includes(call.env.HIGGSFIELD_CREDENTIALS_PATH), `${command}: 로그인 파일 자리 ${call.env.HIGGSFIELD_CREDENTIALS_PATH}`);
    assert.ok(inside(call.env.HIGGSFIELD_CREDENTIALS_PATH));
    assert.equal(call.env.HIGGSFIELD_CONFIG_PATH, server.paths.config);
    assert.ok(inside(call.env.HIGGSFIELD_CONFIG_PATH));
    assert.equal(call.env.HOME, server.paths.home);
    for (const name of ['HIGGSFIELD_NO_UPDATE_CHECK', 'HIGGSFIELD_DISABLE_TELEMETRY', 'DO_NOT_TRACK']) assert.ok(names.includes(name), `${command}: ${name} 이 없어요`);
    assert.equal(names.includes('CI'), false, `${command}: CI 는 넘기지 않아요 (spec 2)`);
    // 작업공간 번호: workspace list · --version 만 빼고 언제나
    if (command === '--version' || command === 'workspace list') assert.equal(names.includes('HIGGSFIELD_WORKSPACE_ID'), false, command);
    else assert.equal(call.env.HIGGSFIELD_WORKSPACE_ID, FAKE_WORKSPACE.id, command);
  }
});

/* ============================== /diag ============================== */
test('/diag: 문서에 적힌 모양이고, 통행증이 있어야 보이며, 토큰 · 이메일 전체 · 프롬프트 · 씨앗은 들어 있지 않다', { timeout: 60_000 }, async (t) => {
  const secret = { access: canary('Access'), refresh: canary('Refresh'), prompt: `표식${randomBytes(6).toString('hex')} 숲길` };
  const server = await startServer({ login: { credentials: loginWith(secret.access, secret.refresh) } });
  t.after(() => server.close());
  const made = await server.request('POST', '/generate', { body: { ...VIDEO_BODY, prompt: secret.prompt } });
  assert.equal(made.status, 200, made.text);

  const closed = await server.request('GET', '/diag', { token: '' });
  assert.equal(closed.status, 401, '통행증 없이 진단이 보이면 안 돼요');
  assert.equal(closed.json.code, 'pass_missing');
  const foreign = await server.request('GET', '/diag', { origin: 'https://elsewhere.example.com' });
  assert.equal(foreign.status, 403);

  const r = await server.request('GET', '/diag');
  assert.equal(r.status, 200, r.text);
  const diag = r.json;
  for (const key of ['phase', 'problems', 'cli', 'volume', 'login', 'auth', 'limits', 'usage', 'queue', 'paused', 'uptimeSec', 'node']) {
    assert.ok(key in diag, `/diag 에 ${key} 가 없어요`);
  }
  assert.equal(diag.phase, 'ready');
  assert.deepEqual(diag.problems, []);
  assert.deepEqual(diag.cli, { found: true, version: '1.1.20', expected: '1.1.20' });
  assert.deepEqual(Object.keys(diag.volume).sort(), ['ok', 'path']);
  assert.equal(diag.volume.ok, true);
  assert.deepEqual(Object.keys(diag.login).sort(), ['account', 'expiresInMin', 'file', 'lastOkAt', 'workspace']);
  assert.equal(diag.login.file, true);
  assert.equal(diag.login.account, 'ma***@example.com');
  assert.deepEqual(diag.login.workspace, { name: FAKE_WORKSPACE.name, id: FAKE_WORKSPACE.id });
  assert.ok(Math.abs(diag.login.expiresInMin - 30 * 24 * 60) <= 2, `로그인 남은 시간(분): ${diag.login.expiresInMin}`);
  assert.ok(Math.abs(diag.login.lastOkAt - server.clock.now()) < 60_000, `마지막으로 확인된 때: ${diag.login.lastOkAt}`);
  assert.equal('workspaces' in diag, false);
  assert.deepEqual(Object.keys(diag.auth).sort(), ['lastIssuerOkAt', 'selfTest']);
  assert.deepEqual(diag.limits, { videos: 30, seconds: 600, boards: 40, credits: null, jobCredits: null });
  assert.equal(diag.usage.video.count, 1);
  assert.equal(diag.usage.video.seconds, 5);
  assert.equal(diag.usage.board.count, 0);
  assert.deepEqual(diag.queue, { running: 0, waiting: 0 });
  assert.equal(diag.paused, false);
  assert.equal(typeof diag.uptimeSec, 'number');
  assert.equal(diag.node, process.version);
  assertClean('/diag', r.text, { ...secret, 통행증: server.pass, '통행증의 서명': server.pass.split('.')[2], '계정 이메일': FAKE_ACCOUNT });
});

test('/diag · 설정: 잘못 적은 변수는 「이름」만 남는다 — 값은 어디에도 없고, 씨앗 변수는 읽자마자 환경에서 지운다', { timeout: 60_000 }, async (t) => {
  const base = tempDir('secrets-config');
  t.after(() => removeDir(base));
  const bad = {
    PORT: `port-${canary('Port')}`, SEEDANCE_ALLOWED_ORIGINS: `https://ok.example.com, not-an-origin-${canary('Origin')}`,
    MAKER_AUTH_URL: `http://issuer.example.com/${canary('AuthUrl')}`, SEEDANCE_HF_ACCOUNT: `no-at-sign-${canary('Account')}`,
    SEEDANCE_HF_DAILY_LIMIT: `many-${canary('Limit')}`, SEEDANCE_HF_DAILY_SECONDS: `x${canary('Seconds')}`, SEEDANCE_HF_DAILY_BOARDS: `x${canary('Boards')}`,
    SEEDANCE_HF_DAILY_CREDITS: `x${canary('Credits')}`, SEEDANCE_HF_MAX_JOB_CREDITS: `x${canary('JobCredits')}`,
    SEEDANCE_PAUSED: `yes-${canary('Paused')}`, SEEDANCE_CREATE_CONCURRENCY: `x${canary('Concurrency')}`,
    RAILWAY_DEPLOYMENT_DRAINING_SECONDS: `x${canary('Drain')}`,
  };
  const seed = loginWith(canary('SeedAccess'), canary('SeedRefresh'));
  const env = { ...bad, HIGGSFIELD_CREDENTIALS_JSON: JSON.stringify(seed), SEEDANCE_DATA_DIR: path.join(base, 'data'), SEEDANCE_ALLOW_EPHEMERAL: '1', SEEDANCE_HF_CLI: path.join(base, 'no-such-program') };
  const loaded = loadConfig(env);
  assert.equal('HIGGSFIELD_CREDENTIALS_JSON' in env, false, '씨앗 변수를 환경에서 지우지 않았어요');
  assert.equal(loaded.seedSecret, JSON.stringify(seed));
  assert.deepEqual([...loaded.problems], ['config']);
  assert.deepEqual([...loaded.configIssues].sort(), Object.keys(bad).sort(), '잘못 적은 변수의 이름이 모두 남아야 해요');

  // 그 설정 문제를 그대로 가진 서버 (통행증을 확인할 곳만 시험용으로 바꾼다)
  const server = await startServer({ problems: [...loaded.problems], configIssues: [...loaded.configIssues], seedSecret: loaded.seedSecret, login: 'none' });
  t.after(() => server.close());
  const { send, text } = recorder(server);
  const diag = await send('GET', '/diag');
  assert.equal(diag.status, 200, diag.text);
  assert.deepEqual([...diag.json.configIssues].sort(), Object.keys(bad).sort());
  assert.equal(diag.json.problems[0].code, 'config');
  await send('GET', '/health');
  await send('GET', '/account');
  const values = { ...Object.fromEntries(Object.entries(bad).map(([name, value]) => [`${name} 의 값`, value.slice(value.indexOf('cn'))])), '씨앗의 access_token': seed.access_token, '씨앗의 refresh_token': seed.refresh_token };
  assertClean('응답', text(), values);
  assertClean('로그', server.logText(), values);
  assertClean('자료 폴더의 파일', filesText(server), values);
  assert.equal(existsSync(server.paths.candidate), false, '설정 문제가 있는데 씨앗을 가렸어요');
});

/* ============================== 진짜 프로세스 ============================== */
test('node src/main.mjs: 씨앗 변수는 켜자마자 process.env 에서 사라지고, 찍는 로그는 JSON 한 줄씩이며 비밀 값이 없다', { timeout: 60_000 }, async (t) => {
  const base = tempDir('secrets-main');
  t.after(() => removeDir(base));
  const secret = { '씨앗의 access_token': canary('SeedAccess'), '씨앗의 refresh_token': canary('SeedRefresh') };
  // 프로그램은 「없는 파일」로 둔다 — 이 프로세스는 아무것도 띄우지 않는다. 통행증을 확인할 곳에도 닿지 않는다(fetch 를 막아 둔다)
  const main = startMain({
    port: await freePort(), tmp: base,
    env: {
      SEEDANCE_ALLOW_EPHEMERAL: '1', SEEDANCE_DATA_DIR: path.join(base, 'data'), SEEDANCE_HF_ACCOUNT: FAKE_ACCOUNT,
      SEEDANCE_HF_CLI: path.join(base, 'no-such-program'),
      HIGGSFIELD_CREDENTIALS_JSON: JSON.stringify(loginWith(secret['씨앗의 access_token'], secret['씨앗의 refresh_token'])),
    },
  });
  t.after(() => main.stop());
  const probe = await main.waitForLine((line) => line.probe === 'env');
  assert.equal(probe.names.includes('HIGGSFIELD_CREDENTIALS_JSON'), false, `씨앗 변수가 process.env 에 남아 있어요: ${probe.names.join(', ')}`);
  // 켜기가 끝날 때까지: 프로그램이 없다는 것을 알아챘으면 끝난 것이다 (상태 확인은 Origin 없이 묻는다 — 플랫폼과 같다)
  const health = await main.waitForHealth((json) => Array.isArray(json.problems) && json.problems.includes('program_missing'));
  assert.equal(health.json.app, 'seedance-hf-helper');
  assert.equal(health.json.ready, false);
  const lines = main.lines();
  assert.ok(lines.length > 1, '로그가 한 줄도 없어요');
  assert.deepEqual(lines.filter((line) => line.raw !== undefined), [], '로그는 한 줄에 JSON 하나여야 해요 (spec 3.1)');
  assert.ok(lines.every((line) => line && typeof line === 'object' && !Array.isArray(line)), '로그 줄은 JSON 객체여야 해요');
  const printed = `${main.text()}\n${main.errText()}\n${health.text}`;
  assertClean('main.mjs 가 찍은 것', printed, { ...secret, '계정 이메일': FAKE_ACCOUNT });
});
