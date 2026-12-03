// 로그인 · CLI · 상태 · 비밀 값 · 끄기 시험(seed · login · cli · state · secrets · shutdown.test.mjs)이 함께 쓰는 작은 도구.
// 그냥 실행하면 아무 일도 하지 않는다 — npm test 는 test/*.test.mjs 만 돌리지만, 인자 없는 「node --test」가 test/ 아래 파일을
// 모두 돌려도 괜찮게 맨 위에서 하는 일이 없다.
// 「node login-util.mjs --stub <이름>」으로 실행했을 때만 시험용 자식 프로그램이 된다 (맨 아래 「자식 프로그램」).
// harness.mjs 는 여기서 가져오지 않는다 (자식 프로그램이 가볍게 뜨도록) — 필요한 자식만 그 안에서 불러 쓴다.
//
// 내보내는 것
//   SERVER_DIR · MAIN_FILE · UTIL_FILE      server/ · server/src/main.mjs · 이 파일의 절대 경로
//   sha256(text) → hex                      modeOf(file) → 0o600 같은 권한 숫자 (Windows 에서는 뜻이 없다)
//   tempDir(name) → 새 임시 폴더            이름은 seedance-test-<name>-XXXXXX (서버가 지우는 seedance-server-* 와 겹치지 않게)
//   removeDir(dir)                          여러 번 다시 해 보며 지운다 (Windows: 방금 끝난 프로세스가 잠깐 잡고 있을 수 있다)
//   treeOf(dir) → ['hf/', 'hf/credentials.json:123', …]   폴더 안의 모든 것 (정렬) — 「아무것도 쓰지 않았다」 확인용. 폴더가 없으면 null
//   collectLog() → { log, lines, text() }   createCli · createState 를 직접 만들 때 넘길 기록기 (받은 줄을 모은다)
//   emailsIn(text) → 글 안의 「가려지지 않은」 이메일 주소들 (ab***@domain · ***@*** 은 세지 않는다)
//   unexpectedEnvNames(envKeys, { extra }) → 가짜 CLI 기록의 환경 변수 이름 가운데 spec 6.3 허용 목록에 없는 것들
//   FIXED_CHILD_ENV                         서버가 언제나 넣어 주는 변수 이름 (HOME · HIGGSFIELD_*_PATH · 알림 끄기 셋)
//   decisionOf(result) → decideSeed 가 돌려준 것에서 행동 이름만 ('none' | 'invalid' | 'keep' | 'skip' | 'blocked' | 'probe')
//   sandboxEnv(extra, { tmp }) → 자식 node 프로세스에 줄 깨끗한 환경 (PATH 는 node 폴더뿐 — 진짜 hf 가 PATH 에 있어도 닿지 않는다)
//   freePort() → 비어 있는 포트 번호
//   MAIN_PRELOAD                            main.mjs 를 자식으로 띄울 때 --import 로 먼저 싣는 조각 (data: 주소):
//                                           0.0.0.0 대신 127.0.0.1 로 듣고(방화벽 창이 뜨지 않게), fetch 를 막고(진짜 발급처에 절대 닿지 않게),
//                                           0.8초 뒤 환경에 남은 HIGGSFIELD_* · MAKER_* 변수 「이름」을 한 줄 찍는다 ({ probe:'env', names }),
//                                           부모가 { emit: 'SIGTERM' } 을 보내면 그 신호를 프로세스 안에서 일으킨다 (Windows 용 — 아래 signal)
//   startMain({ port, env, cwd, tmp }) → { child, port, lines(), text(), errText(), waitForLine(pred, ms), waitForHealth(pred, ms),
//                                          request(method, path, headers), signal(name), exited, stop() }
//                                           src/main.mjs 를 자식 프로세스로 띄운다 (환경은 sandboxEnv 로 처음부터 새로 만든다)
//       exited            끝나면 { code, signal, at(끝난 때 ms) }
//       waitForHealth     GET /health(Origin 없이 — 플랫폼의 상태 확인과 같다)가 pred(json) 을 채울 때까지 되풀이해 묻는다
//       signal(name)      꺼지라는 신호를 보낸다. POSIX 는 진짜 신호(child.kill). Windows 는 신호를 전할 수 없어서(child.kill 은 처리기를
//                         돌리지 않고 바로 끝낸다) 미리 실은 조각이 프로세스 안에서 process.emit(name) 을 한다 — main.mjs 가 건 처리기는 그대로 돈다
//   fakeProgram(dir) → { cwd, command, calls(), setScenario(rules) }
//                                           main.mjs 를 가짜 CLI 와 함께 띄울 준비. main.mjs 는 프로그램 경로 하나(SEEDANCE_HF_CLI)만 받으므로
//                                           프로그램은 node 자신(command)으로 두고, 서버가 「node workspace list …」로 부르면 cwd 의 workspace.js 가
//                                           가짜 CLI(fake-cli.cjs)로 넘긴다. startMain({ cwd, env: { SEEDANCE_HF_CLI: command } }) 로 쓴다.
//                                           (--version 은 node 가 제 판 번호를 답한다 — 기록에는 남지 않는다)
//                                           서버가 프로그램을 띄울 때 작업 폴더(cwd)를 바꾸지 않는다는 데 기댄다 — spec 6.3 의 spawn 옵션에 cwd 는 없다
//   runStub(name, args, { env, cwd, tmp, timeoutMs }) → { code, signal, stdout, stderr, timedOut }   이 파일을 자식 프로그램으로 돌린다
//   stubCli(name) → { command, prefixArgs } 서버 · createCli 가 「프로그램」으로 띄울 수 있게
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const UTIL_FILE = fileURLToPath(import.meta.url);
export const SERVER_DIR = path.resolve(path.dirname(UTIL_FILE), '..', '..');
export const MAIN_FILE = path.join(SERVER_DIR, 'src', 'main.mjs');

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const modeOf = (file) => statSync(file).mode & 0o777;

export const tempDir = (name) => mkdtempSync(path.join(tmpdir(), `seedance-test-${name}-`));

export async function removeDir(dir) {
  for (let attempt = 0; attempt < 40 && existsSync(dir); attempt += 1) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* 다시 해 본다 */ }
    if (existsSync(dir)) await sleep(100);
  }
}

export function treeOf(dir) {
  if (!existsSync(dir)) return null;
  const out = [];
  const walk = (folder, prefix) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) { out.push(`${prefix}${entry.name}/`); walk(full, `${prefix}${entry.name}/`); }
      else out.push(`${prefix}${entry.name}:${statSync(full).size}`);
    }
  };
  walk(dir, '');
  return out.sort();
}

export function collectLog() {
  const lines = [];
  const take = (level) => (msg, fields) => { lines.push({ level, msg, ...(fields && typeof fields === 'object' ? fields : {}) }); };
  return { log: { info: take('info'), warn: take('warn'), error: take('error') }, lines, text: () => lines.map((line) => JSON.stringify(line)).join('\n') };
}

// 가려지지 않은 이메일만 (가린 것에는 * 가 들어 있다)
export function emailsIn(text) {
  return (String(text).match(/[A-Za-z0-9._%+*-]+@[A-Za-z0-9*-]+(?:\.[A-Za-z0-9-]+)+/g) || []).filter((hit) => !hit.includes('*'));
}

// 서버가 자식 프로그램에 넘겨도 되는 환경 변수 (spec 6.3 의 허용 목록) — 기록의 envKeys 에서 「그 밖의 이름」만 돌려준다.
// Windows 는 이름의 대소문자를 가리지 않고, 몇 개(SYSTEMDRIVE · USERNAME …)는 서버가 넘기지 않아도 운영체제(libuv)가 스스로 채운다
const PASS_ENV = ['PATH', 'TZ', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const PASS_ENV_WINDOWS = ['SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'PATHEXT', 'ComSpec'];
export const FIXED_CHILD_ENV = Object.freeze(['HOME', 'HIGGSFIELD_CREDENTIALS_PATH', 'HIGGSFIELD_CONFIG_PATH', 'HIGGSFIELD_NO_UPDATE_CHECK', 'HIGGSFIELD_DISABLE_TELEMETRY', 'DO_NOT_TRACK']);
const TEST_HOOK_ENV = ['FAKE_CLI_LOG', 'FAKE_CLI_SCENARIO'];
const ADDED_BY_OS = { win32: ['SYSTEMDRIVE', 'SYSTEMROOT', 'WINDIR', 'LOGONSERVER', 'USERDOMAIN', 'USERNAME'], darwin: ['__CF_USER_TEXT_ENCODING'] };
export function unexpectedEnvNames(envKeys, { extra = [] } = {}) {
  const windows = process.platform === 'win32';
  const fold = (name) => (windows ? String(name).toUpperCase() : String(name));
  const allowed = new Set([...PASS_ENV, ...(windows ? PASS_ENV_WINDOWS : []), ...FIXED_CHILD_ENV, 'HIGGSFIELD_WORKSPACE_ID',
    ...TEST_HOOK_ENV, ...(ADDED_BY_OS[process.platform] || []), ...extra].map(fold));
  return (envKeys || []).filter((name) => !allowed.has(fold(name)));
}

// decideSeed 가 글자를 돌려주든 { action } 을 돌려주든 행동 이름만 본다 (spec 6.5 는 이름만 정한다)
export const decisionOf = (result) => (typeof result === 'string' ? result : result && typeof result === 'object' ? result.action : undefined);

export function sandboxEnv(extra = {}, { tmp } = {}) {
  const env = { PATH: path.dirname(process.execPath) };
  const names = process.platform === 'win32' ? ['SystemRoot', 'windir', 'PATHEXT', 'ComSpec'] : ['LANG'];
  for (const name of names) if (process.env[name] !== undefined) env[name] = process.env[name];
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) {
    if (tmp) env[name] = tmp; else if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return { ...env, ...extra };
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

const PRELOAD_SOURCE = [
  "import net from 'node:net';",
  'const listen = net.Server.prototype.listen;',
  "net.Server.prototype.listen = function (...args) { if (args[1] === '0.0.0.0') args[1] = '127.0.0.1'; return listen.apply(this, args); };",
  "globalThis.fetch = () => Promise.reject(new Error('no network in tests'));",
  "setTimeout(() => { console.log(JSON.stringify({ probe: 'env', names: Object.keys(process.env).filter((name) => /^(HIGGSFIELD_|MAKER_)/.test(name)).sort() })); }, 800).unref();",
  "if (process.channel) { process.on('message', (m) => { if (m && typeof m.emit === 'string') process.emit(m.emit, m.emit); }); process.channel.unref(); }",
].join(' ');
export const MAIN_PRELOAD = `data:text/javascript,${encodeURIComponent(PRELOAD_SOURCE)}`;

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { out.push({ raw: line }); }
  }
  return out;
}

export function startMain({ port, env = {}, cwd, tmp } = {}) {
  const child = spawn(process.execPath, ['--import', MAIN_PRELOAD, MAIN_FILE], {
    cwd, env: sandboxEnv({ PORT: String(port), ...env }, { tmp }), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  let out = '', err = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { err += chunk; });
  child.on('error', () => { /* 끝난 자식에게 보낸 것 — exited 가 알린다 */ });
  let gone = null;
  const exited = new Promise((resolve) => { child.once('exit', (code, signal) => { gone = { code, signal, at: Date.now() }; resolve(gone); }); });
  const main = {
    child, port, exited,
    signal(name = 'SIGTERM') {
      if (gone) return;
      if (process.platform === 'win32') child.send({ emit: name }, () => {}); else child.kill(name);
    },
    async waitForHealth(pred = () => true, timeoutMs = 15000) {
      const until = Date.now() + timeoutMs;
      let last = '';
      for (;;) {
        if (gone) throw new Error(`main.mjs 가 먼저 끝났어요 (code ${gone.code}, signal ${gone.signal})\n${out}\n${err}`);
        try {
          const r = await main.request('GET', '/health');
          last = `${r.status} ${r.text}`;
          if (r.status === 200 && r.json && pred(r.json)) return r;
        } catch (e) { last = String(e && e.message); }
        if (Date.now() > until) throw new Error(`/health 가 ${timeoutMs}ms 안에 기다리던 답을 주지 않았어요 (마지막: ${last})\n${out}\n${err}`);
        await sleep(50);
      }
    },
    lines: () => parseLines(out),
    text: () => out,
    errText: () => err,
    async waitForLine(pred, timeoutMs = 15000) {
      const until = Date.now() + timeoutMs;
      for (;;) {
        const hit = parseLines(out).find(pred);
        if (hit) return hit;
        if (gone) throw new Error(`main.mjs 가 먼저 끝났어요 (code ${gone.code}, signal ${gone.signal})\n${out}\n${err}`);
        if (Date.now() > until) throw new Error(`기다리던 로그 줄이 ${timeoutMs}ms 안에 나오지 않았어요\n${out}\n${err}`);
        await sleep(25);
      }
    },
    request(method, pathname, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers, agent: false }, (res) => {
          const parts = [];
          res.on('data', (chunk) => parts.push(chunk));
          res.on('error', reject);
          res.on('end', () => {
            const text = Buffer.concat(parts).toString('utf8');
            let json = null;
            try { json = JSON.parse(text); } catch { /* JSON 이 아닌 답 */ }
            resolve({ status: res.statusCode, headers: res.headers, json, text });
          });
        });
        req.setTimeout(10000, () => req.destroy(new Error(`main.mjs 가 10초 안에 답하지 않았어요: ${method} ${pathname}`)));
        req.on('error', reject);
        req.end();
      });
    },
    async stop() {
      if (!gone) child.kill();
      await Promise.race([exited, sleep(5000)]);
      if (!gone) { child.kill('SIGKILL'); await Promise.race([exited, sleep(5000)]); }
    },
  };
  return main;
}

export function runStub(name, args = [], { env = {}, cwd, tmp, timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [UTIL_FILE, '--stub', name, ...args], {
      cwd: cwd || SERVER_DIR, env: sandboxEnv(env, { tmp }), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr, timedOut }); });
  });
}

export const stubCli = (name) => ({ command: process.execPath, prefixArgs: [UTIL_FILE, '--stub', name] });

const FAKE_CLI_FILE = path.join(SERVER_DIR, 'test', 'helpers', 'fake-cli.cjs');
export function fakeProgram(dir) {
  const cwd = path.join(dir, 'program');
  const log = path.join(dir, 'cli-calls.jsonl');
  const scenario = path.join(dir, 'cli-scenario.json');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(path.join(cwd, 'package.json'), '{ "type": "commonjs" }\n');   // 위쪽 폴더에 무엇이 있든 아래 조각은 CommonJS 로 읽힌다
  for (const verb of ['account', 'workspace', 'generate', 'auth']) {
    // 「node <verb> …」 → 가짜 CLI 가 「node fake-cli.cjs <verb> …」로 불린 것처럼 보이게 인자를 고쳐 넘긴다.
    // 기록할 곳 · 시나리오는 여기서 정해 준다 (서버는 FAKE_CLI_* 변수를 넘기지 않는다 — extraCliEnv 는 시험용 createApp 에만 있다)
    writeFileSync(path.join(cwd, `${verb}.js`), [
      "'use strict';",
      `process.env.FAKE_CLI_LOG = ${JSON.stringify(log)};`,
      `process.env.FAKE_CLI_SCENARIO = ${JSON.stringify(scenario)};`,
      `process.argv.splice(1, 1, ${JSON.stringify(FAKE_CLI_FILE)}, ${JSON.stringify(verb)});`,
      `require(${JSON.stringify(FAKE_CLI_FILE)});`,
      '',
    ].join('\n'));
  }
  return {
    cwd, command: process.execPath,
    setScenario(rules) { writeFileSync(scenario, JSON.stringify(rules || {})); },
    calls() {
      let text = '';
      try { text = readFileSync(log, 'utf8'); } catch { return []; }   // 아직 한 번도 안 불렸다
      const out = [];
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try { out.push(JSON.parse(line)); } catch { /* 쓰는 중인 마지막 줄 */ }
      }
      return out;
    },
  };
}

/* ---------- 자식 프로그램 (「--stub <이름>」으로 실행했을 때만) ---------- */
const STUBS = {
  // 첫 종료 신호(SIGTERM)를 못 들은 척하는 프로그램 — 서버가 마지막 수단(SIGKILL)까지 가는지 볼 때 쓴다 (Windows 에서는 뜻이 없다)
  'ignore-term': async () => {
    const parent = process.ppid;
    process.on('SIGTERM', () => {});
    console.log(process.pid);   // 부른 시험이 「정말 사라졌는지」 볼 수 있게 제 번호를 찍는다
    setInterval(() => { if (process.ppid !== parent) process.exit(99); }, 500);   // 부른 쪽이 죽으면 따라 끝낸다
    await new Promise(() => {});
  },

  // 서버 시간대(TZ)가 무엇이든 「오늘」은 한국 날짜여야 한다 — 부른 쪽이 TZ 를 바꿔 가며 띄운다.
  // 인자: <자료 폴더> <지금(ms)>. 찍는 것: { day(usage), fileDay(state.json), offset(이 프로세스의 시간대 차이, 분) }
  'kst-day': async ([dataDir, at]) => {
    const { createState } = await import('../../src/state.mjs');
    const { readFileSync } = await import('node:fs');
    const quiet = { info() {}, warn() {}, error() {} };
    const state = createState({ dataDir, now: () => Number(at), log: quiet, limits: { videos: 5, seconds: 100, boards: 5, credits: null, jobCredits: null } });
    const loaded = state.load();
    const reserved = state.reserve('video', { seconds: 5, credits: 0 });
    const fileDay = JSON.parse(readFileSync(path.join(dataDir, 'state.json'), 'utf8')).day;
    console.log(JSON.stringify({ stub: 'kst-day', loaded: loaded.ok, reserved: reserved.ok, day: state.usage().day, fileDay, offset: new Date(Number(at)).getTimezoneOffset() }));
  },

  // 서버를 띄우고 → (끝나지 않는 가짜 CLI 를 하나 돌려 둔 채) → 끄고(stop) → process.exit 없이 스스로 끝나는지 본다.
  // 타이머 · 자식 프로세스 · 소켓 가운데 하나라도 붙잡고 있으면 이 프로세스는 끝나지 않고, 부른 시험이 시간 초과로 알아챈다.
  // 인자(JSON): { timing(서버 시간 설정), hang(끝나지 않는 「generate list」를 하나 돌려 둔다), drainMs(기다릴 시간, 기본 300) }
  // 찍는 것: { stub, phase(끄기 전), stopMs(stop 이 걸린 시간), answered(기다리던 읽기가 받은 상태 번호 · 'cut' · null), root }
  'exit-after-stop': async ([json]) => {
    const options = JSON.parse(json || '{}');
    const { startServer, waitFor, commandOf } = await import('./harness.mjs');
    const server = await startServer({
      timing: options.timing || {},
      scenario: options.hang ? { 'generate list': { hang: true } } : {},
    });
    const phase = server.app.phase();
    let pending = null;
    if (options.hang) {
      pending = server.request('GET', '/list', { timeoutMs: 8000 }).then((r) => r.status, () => 'cut');
      await waitFor(() => server.cliCalls().some((call) => commandOf(call) === 'generate list'), { timeoutMs: 15000, message: '끝나지 않는 CLI 가 뜨지 않았어요' });
    }
    const before = performance.now();
    await server.app.stop({ drainMs: options.drainMs ?? 300 });
    const stopMs = Math.round(performance.now() - before);
    const answered = pending ? await pending : null;   // 답이 나갈 틈을 준 뒤에 연결을 닫는다 (운영의 main.mjs 도 0.3초 기다린다)
    await server.close({ drainMs: 0 });
    console.log(JSON.stringify({ stub: 'exit-after-stop', phase, stopMs, answered, root: server.root }));
    // 여기서 끝 — process.exit 를 부르지 않는다
  },
};

if (process.argv[2] === '--stub' && path.resolve(process.argv[1] || '') === UTIL_FILE) {
  const run = STUBS[process.argv[3]];
  if (!run) { process.stderr.write(`login-util: 모르는 자식 프로그램: ${process.argv[3]}\n`); process.exit(96); }
  await run(process.argv.slice(4));
}
