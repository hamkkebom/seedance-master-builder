// 정답지(oracle): 손대지 않은 도우미(tools/hf-helper.mjs)를 가짜 CLI와 함께 띄운다.
// 서버가 같은 요청에 같은 상태 코드·같은 CLI 인자를 내는지 견줄 때 쓴다 (test/parity.test.mjs).
//
// 도우미 파일은 읽지도 고치지도 않는다 — node 로 실행만 한다.
// 진짜 Higgsfield CLI·진짜 로그인에 닿지 않게: 집 폴더·임시 폴더·PATH 를 모두 시험용으로 바꾸고,
// SEEDANCE_HF_CLI = node 자신 + NODE_OPTIONS=--require fake-cli.cjs 로 CLI 호출을 가짜가 받는다.
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));   // server/test/helpers
export const HELPER_FILE = resolve(HERE, '..', '..', '..', 'tools', 'hf-helper.mjs');
export const FAKE_CLI_FILE = join(HERE, 'fake-cli.cjs');
export const ORACLE_ORIGIN = 'http://localhost:5500';
export const ORACLE_TOKEN = 'ORACLE22';   // 도우미의 짝맞춤 코드 모양(대문자·숫자 8자). 미리 적어 두면 도우미가 그대로 쓴다
const FAKE_EMAIL = 'maker-team@example.com';   // 가짜 CLI의 account status 가 답하는 계정

/* ---------- 가짜 CLI의 기록·시나리오 파일 (harness 도 같이 쓴다) ---------- */
// 가짜 CLI가 부를 때마다 붙인 JSON 줄들 → 객체 배열
export function readCliLog(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const lines = text.split('\n');
  const records = [];
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    try { records.push(JSON.parse(line)); }
    catch (e) {
      // 지금 막 붙이는 중인 마지막 줄(줄바꿈 전)은 다음에 읽힌다. 그 밖의 깨진 줄은 숨기지 않는다
      if (index !== lines.length - 1) throw new Error(`가짜 CLI 기록 ${index + 1}번째 줄을 읽을 수 없어요: ${e.message}`);
    }
  });
  return records;
}
// 시나리오를 바꾼다. 임시 파일에 쓰고 이름을 바꿔, 그 순간 뜬 CLI가 반쪽짜리를 읽지 않게 한다
export function writeScenario(file, rules) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(rules || {}, null, 2));
  for (let attempt = 0; ; attempt++) {
    try { renameSync(temp, file); break; }
    catch (e) {   // Windows: 방금 읽던 프로그램(백신 등)이 파일을 잡고 있을 수 있다 → 잠깐 쉬고 다시
      if (attempt >= 20) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  rmSync(`${file}.uses`, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });   // 「N번만」 횟수도 처음부터
}

/* ---------- 띄울 수 있는 상태인가 ---------- */
// 못 띄우는 까닭(문장) 또는 ''. 시험은 까닭이 있으면 건너뛴다
export function oracleBlockedReason() {
  if (!existsSync(HELPER_FILE)) return `도우미 파일이 없어요: ${HELPER_FILE}`;
  // 도우미는 자기 옆의 hf-helper.config.json(고정 계정·CLI 위치)을 환경 변수보다 먼저 읽는다.
  // 있으면 가짜 계정과 맞지 않아 모든 요청이 403 이 된다 — 내용은 읽지 않고 있는지만 본다
  if (existsSync(join(dirname(HELPER_FILE), 'hf-helper.config.json'))) {
    return 'tools/hf-helper.config.json 이 있으면 도우미가 그 계정으로 고정돼 정답지로 쓸 수 없어요. 시험하는 동안 그 파일을 다른 곳으로 옮겨 주세요.';
  }
  return '';
}

// 정답지에 보내면 안 되는 길: 이 컴퓨터 화면에 진짜 확인 창을 띄우거나(pair-confirm), 짝맞춤 코드를 바꾸거나(unpair),
// 가짜 CLI에 로그인·로그아웃을 시킨다(relogin · accounts/*). 서버 쪽 501 은 서버 시험이 따로 본다
const LOCAL_ONLY = new Set(['/pair-confirm', '/unpair', '/relogin', '/accounts/add', '/accounts/select', '/accounts/remove']);
function localOnly(method, path) {
  if (String(method).toUpperCase() !== 'POST') return false;
  try { return LOCAL_ONLY.has(new URL(path, 'http://127.0.0.1').pathname.replace(/\/+$/, '')); } catch { return false; }   // 도우미와 같은 방법으로 길을 읽는다
}

const quoteForNodeOptions = (value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;   // 공백·한글 경로
// 가짜 CLI를 미리 싣는 NODE_OPTIONS 값 (SEEDANCE_HF_CLI = process.execPath 와 함께 쓴다)
export const FAKE_CLI_NODE_OPTIONS = `--require ${quoteForNodeOptions(FAKE_CLI_FILE)}`;
// promise 가 ms 안에 끝났는가. 기다리던 타이머는 바로 지운다 — 남겨 두면 close() 뒤에도 시험 프로세스가 그만큼 늦게 끝난다
async function endsWithin(promise, ms) {
  const timer = new AbortController();
  try { return await Promise.race([promise.then(() => true), sleep(ms, false, { signal: timer.signal })]); }
  finally { timer.abort(); }
}
function freePort() {
  return new Promise((done, fail) => {
    const probe = net.createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

/**
 * 도우미를 띄운다.
 * options: {
 *   account    고정 계정 이메일 (기본: 가짜 CLI의 계정 → 도우미가 「고정 계정」 상태). null 이면 고정하지 않는다
 *   workspace  고정 작업공간 이름 또는 id (기본 없음)
 *   limits     { videos, seconds, boards } → SEEDANCE_HF_DAILY_LIMIT / _SECONDS / _BOARDS (기본: 도우미 기본값 30/600/40)
 *   scenario   처음 시나리오 (기본 {})
 *   token      짝맞춤 코드 (기본 ORACLE_TOKEN)
 *   env        도우미에 더 넘길 환경 변수
 *   port       도우미가 열 포트 (기본: 비어 있는 포트를 골라 쓴다)
 *   startTimeoutMs  /health 를 기다리는 시간 (기본 15000)
 * }
 * 돌려주는 것: { port, token, origin, baseUrl, pid, root, home, credentialsFile, health,
 *   request(method, path, { body, headers, timeoutMs }) → { status, json, text, headers },
 *   cliCalls() → 기록 배열, resetCalls(), setScenario(rules), output() → 도우미가 찍은 글, close() }
 */
export async function startOracle(options = {}) {
  const blocked = oracleBlockedReason();
  if (blocked) throw new Error(blocked);
  let failure;
  for (let attempt = 0; attempt < 3; attempt++) {   // 고른 포트를 그 사이 누가 가져갔으면 다시
    try { return await launch(options); }
    catch (e) { failure = e; if (!e.retry) break; }
  }
  throw failure;
}

async function launch(options) {
  const token = options.token || ORACLE_TOKEN;
  const account = options.account === undefined ? FAKE_EMAIL : options.account;
  const limits = options.limits || {};
  const startTimeoutMs = options.startTimeoutMs || 15000;

  // 이름이 seedance-helper- / seedance-server- 로 시작하면 도우미·서버가 「남은 사진 폴더」로 보고 지운다
  const root = mkdtempSync(join(tmpdir(), 'seedance-oracle-'));
  const home = join(root, 'home');
  const temp = join(root, 'tmp');     // 도우미가 받은 사진을 잠깐 두는 곳
  const cwd = join(root, 'cwd');      // 빈 폴더 — 가짜 CLI는 「node account …」의 account 가 실제 파일이 아닐 때만 답한다
  const logFile = join(root, 'cli.log');
  const scenarioFile = join(root, 'scenario.json');
  const credentialsFile = join(home, 'hf', 'credentials.json');
  for (const dir of [home, temp, cwd, dirname(credentialsFile)]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, '.seedance-hf-helper.json'), JSON.stringify({ token }), { mode: 0o600 });
  // 가짜 CLI는 변수로 받은 자리에 로그인 파일이 없으면 「로그인 없음」으로 답한다 → 시험용 파일을 둔다 (진짜 값이 아니다)
  writeFileSync(credentialsFile, JSON.stringify({ access_token: 'fake-oracle-access', auth_version: 2, expires_at: Math.floor(Date.now() / 1000) + 86400,
    refresh_token: 'fake-oracle-refresh', scope: 'openid', token_type: 'Bearer' }), { mode: 0o600 });
  writeFileSync(logFile, '');
  writeScenario(scenarioFile, options.scenario);

  const port = options.port || await freePort();
  const env = {
    PATH: dirname(process.execPath),   // 진짜 CLI가 있는 폴더는 일부러 넣지 않는다
    HOME: home, USERPROFILE: home,
    TEMP: temp, TMP: temp, TMPDIR: temp,
    TZ: 'Asia/Seoul',
    SEEDANCE_HF_PORT: String(port),
    SEEDANCE_HF_CLI: process.execPath,
    NODE_OPTIONS: FAKE_CLI_NODE_OPTIONS,
    FAKE_CLI_LOG: logFile,
    FAKE_CLI_SCENARIO: scenarioFile,
    FAKE_CLI_NO_WORKSPACE_CHECK: '1',   // 도우미는 작업공간 변수를 넘기지 않는다
    HIGGSFIELD_CREDENTIALS_PATH: credentialsFile,   // 혹시라도 진짜 자리를 가리키지 않게
    HIGGSFIELD_CONFIG_PATH: join(home, 'hf', 'config.json'),
  };
  if (process.platform === 'win32') {
    for (const name of ['SystemRoot', 'windir']) if (process.env[name]) env[name] = process.env[name];
  }
  if (account) env.SEEDANCE_HF_ACCOUNT = account;
  if (options.workspace) env.SEEDANCE_HF_WORKSPACE = String(options.workspace);
  if (limits.videos !== undefined) env.SEEDANCE_HF_DAILY_LIMIT = String(limits.videos);
  if (limits.seconds !== undefined) env.SEEDANCE_HF_DAILY_SECONDS = String(limits.seconds);
  if (limits.boards !== undefined) env.SEEDANCE_HF_DAILY_BOARDS = String(limits.boards);
  Object.assign(env, options.env || {});

  const child = spawn(process.execPath, [HELPER_FILE], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let printed = '';
  const collect = (chunk) => { printed = (printed + chunk.toString('utf8')).slice(-16000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  let spawnError = null;
  child.on('error', (e) => { spawnError = e; });
  const gone = new Promise((done) => child.once('exit', done));
  const isGone = () => spawnError !== null || child.exitCode !== null || child.signalCode !== null;
  // 시험이 close() 없이 끝나도 도우미가 남지 않게: 기다리게 하지 않고, 끝날 때 죽인다
  child.unref(); child.stdout.unref(); child.stderr.unref();
  const killNow = () => { try { child.kill(); } catch { /* 이미 끝남 */ } };
  process.once('exit', killNow);

  function request(method, path, { body, headers, timeoutMs = 60000 } = {}) {
    if (localOnly(method, path)) return Promise.reject(new Error(`정답지에 보내지 않는 요청이에요: ${method} ${path}`));
    return new Promise((done, fail) => {
      const payload = body === undefined || body === null ? null
        : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      const all = { origin: ORACLE_ORIGIN, host: `127.0.0.1:${port}`, 'x-helper-token': token };
      if (payload) { all['content-type'] = 'application/json'; all['content-length'] = String(payload.length); }
      for (const [name, value] of Object.entries(headers || {})) {
        if (value === null || value === undefined) delete all[name.toLowerCase()]; else all[name.toLowerCase()] = String(value);
      }
      let answered = false;
      const req = http.request({ host: '127.0.0.1', port, method, path, headers: all, agent: false }, (res) => {
        answered = true;
        const parts = [];
        res.on('data', (chunk) => parts.push(chunk));
        res.on('error', fail);
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* JSON 이 아닌 답 */ }
          done({ status: res.statusCode, json, text, headers: res.headers });
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`도우미가 ${timeoutMs}ms 안에 답하지 않았어요: ${method} ${path}`)));
      req.on('error', (e) => { if (!answered) fail(e); });   // 답을 받은 뒤의 쓰기 오류(본문을 다 읽지 않고 닫음)는 넘어간다
      req.end(payload || undefined);
    });
  }

  let closing = null;
  function close() {
    if (!closing) closing = (async () => {
      process.removeListener('exit', killNow);
      if (!isGone()) {
        child.kill();
        if (!(await endsWithin(gone, 5000))) { child.kill('SIGKILL'); await endsWithin(gone, 5000); }
      }
      // Windows: 아직 끝나지 않은 가짜 CLI(느린·멈춘 시나리오)가 폴더를 잡고 있을 수 있다 → 잠깐 다시 시도
      let failure = null;
      for (let attempt = 0; attempt < 60; attempt++) {
        try { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch (e) { failure = e; }
        if (!existsSync(root)) return;
        await sleep(100);
      }
      throw new Error(`정답지의 임시 폴더를 지우지 못했어요: ${root}${failure ? ` (${failure.code || failure.message})` : ''}`);
    })();
    return closing;
  }

  // /health 가 답할 때까지
  const deadline = Date.now() + startTimeoutMs;
  let health = null;
  let answeredAt = 0;
  while (!health) {
    if (isGone()) {
      await close().catch(() => {});
      throw Object.assign(new Error(`도우미가 켜지지 못했어요${spawnError ? ` (${spawnError.message})` : ''}:\n${printed.trim().slice(-800)}`), { retry: true });
    }
    try {
      const r = await request('GET', '/health', { timeoutMs: 2000 });
      // server: true 는 새 서버의 답이다 (고른 포트를 그 사이 다른 시험의 서버가 가져간 경우) — 정답지가 아니다
      if (r.status === 200 && r.json && r.json.app === 'seedance-hf-helper' && r.json.server !== true) {
        if (!answeredAt) answeredAt = Date.now();
        // 답한 것이 「내가 띄운」 도우미인가: 도우미는 포트를 연 뒤에야 주소를 찍는다. 같은 순간 다른 시험 파일의 도우미가
        // 그 포트를 가져갔다면 내 도우미는 곧 꺼지고, 위의 isGone 이 포트를 다시 고르게 한다 (남의 도우미와 섞이지 않게).
        // 찍는 글이 달라진 도우미를 위해: 답을 받고 5초가 지나도 살아 있으면 내 도우미로 본다
        if (printed.includes(`127.0.0.1:${port}`) || Date.now() - answeredAt > 5000) health = r.json;
      }
    } catch { /* 아직 안 켜짐 */ }
    if (!health) {
      if (Date.now() > deadline) { await close().catch(() => {}); throw new Error(`도우미가 ${startTimeoutMs}ms 안에 켜지지 않았어요:\n${printed.trim().slice(-800)}`); }
      await sleep(50);
    }
  }
  if (health.cli !== true || health.paired !== true) {
    await close().catch(() => {});
    throw new Error(`도우미가 가짜 CLI나 짝맞춤 코드를 받아들이지 않았어요: ${JSON.stringify(health)}`);
  }

  return {
    port, token, origin: ORACLE_ORIGIN, baseUrl: `http://127.0.0.1:${port}`, pid: child.pid, root, home, credentialsFile, health,
    request,
    cliCalls: () => readCliLog(logFile),
    resetCalls: () => writeFileSync(logFile, ''),
    setScenario: (rules) => writeScenario(scenarioFile, rules),
    output: () => printed,   // 도우미가 화면에 찍은 글 (문제 찾을 때)
    close,
  };
}
