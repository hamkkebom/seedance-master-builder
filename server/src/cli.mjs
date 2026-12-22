// Higgsfield 프로그램을 띄우는 단 하나의 자리 — 실행 · 줄 세우기 · 실패 가르기 · 읽기 기억.
// 지키는 것
//   · 셸을 거치지 않고(shell:false) 인자 배열 그대로 넘긴다. stdin 은 닫아 둔다(프롬프트를 기다리며 멈추지 않게)
//   · 자식에게는 정해 둔 환경 변수만 넘긴다 — 서버의 비밀 값은 자식이 보지 못한다
//   · 한 번에 띄우는 수를 줄(lane)마다 묶는다. 로그인 토큰을 갱신할 때가 되면 한 번에 하나만 띄운다
//     (둘이 동시에 갱신하면 한쪽이 거절당하고, 거절당한 프로그램은 로그인 파일을 지운다)
//   · 프로그램을 함부로 죽이지 않는다 — 토큰을 받아 저장하는 사이에 죽으면 로그인을 잃는다
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { redact } from './log.mjs';
import { fail } from './messages.mjs';

const MAX_STDOUT = 4 * 1024 * 1024;
const MAX_STDERR = 64 * 1024;
const VERSION_KILL_MS = 15_000;
const LANES = ['admin', 'create', 'read'];   // 이 순서로 먼저 띄운다
// 다시 해도 같은 「못 띄움」 — 이미지 · 설정을 고쳐야 한다. EINVAL: Windows 에서 .cmd 를 셸 없이 띄우면 Node 가 바로 던진다
const MISSING = new Set(['ENOENT', 'EACCES', 'ENOEXEC', 'ENOTDIR', 'EISDIR', 'EPERM', 'EINVAL']);

// 줄이 꽉 찼거나 기다리다 끝난 요청 — 프로그램은 뜨지 않았다
export class BusyError extends Error {
  constructor(reason) {
    super(`cli busy: ${reason}`);
    this.name = 'BusyError';
    this.reason = reason;
    this.spawned = false;
  }
}

/* ---------- 실패 가르기 (영어 · 한국어) ---------- */
const ANSI = /\x1b\[[0-9;]*m/g;
const AUTH = /not authenticated|session expired|unauthorized|로그인이 필요|세션이 만료/i;
const NO_WORKSPACE = /no workspace selected|workspace was not found|not available to your account/i;
const CREDITS = /insufficient|not enough credits|balance|크레딧이 부족/i;
const NETWORK = /no response received|timeout|timed out|connection refused|ECONN|EAI_AGAIN|dial tcp|TLS/i;

// → 'auth' | 'no_workspace' | 'credits' | 'network' | 'other'
// 「응답 없음 + 로그인하라는 힌트」는 로그인 파일이 그대로 있으면 연결 문제다 (로그인이 풀린 것이 아니다)
export function classify(r, { credentialsPath } = {}) {
  const text = `${(r && r.err) || ''}\n${(r && r.out) || ''}`.replace(ANSI, '');
  if (AUTH.test(text)) return 'auth';
  if (credentialsPath && !existsSync(credentialsPath)) return 'auth';   // 갱신이 거절되면 프로그램이 파일을 지운다
  if (NO_WORKSPACE.test(text)) return 'no_workspace';
  if (CREDITS.test(text)) return 'credits';
  if (NETWORK.test(text)) return 'network';
  return 'other';
}

const COMMAND = /\b(hf|higgsfield)\s+\w+/i;
const BANNED = ['도우미', '이 컴퓨터', '터미널', 'npm', 'CLI', 'SEEDANCE_', 'HIGGSFIELD_', 'Railway', 'Supabase'];
const linesOf = (text) => String(text || '').replace(ANSI, '').split('\n').map((s) => s.trim()).filter(Boolean);
const notHint = (line) => !/^Hint:/i.test(line);
const looksLikeData = (line) => /^[[\]{}"]/.test(line);   // 목록 · 작업 JSON 조각(남의 프롬프트가 들어 있을 수 있다)

// Higgsfield 가 한 말 한 줄 (가린 것). 로그에는 이것만 남긴다 — 프로그램이 찍은 글 전체는 어디에도 두지 않는다
export function reasonLine(r) {
  const err = linesOf(r && r.err);
  const out = r && r.code !== 0 ? linesOf(r.out).filter((line) => !looksLikeData(line)) : [];
  const marked = [...err, ...out].find((line) => /^Error:/i.test(line));
  const line = marked ? marked.replace(/^Error:\s*/i, '') : (err.filter(notHint).pop() || out.filter(notHint).pop() || '');
  return redact(line).replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

// 사용자에게 「(원문: …)」으로 보여 줄 한 줄. 명령을 시키는 말이나 서버 안쪽 낱말이 있으면 통째로 뺀다
export function errorLine(r) {
  const line = reasonLine(r);
  if (!line || COMMAND.test(line)) return '';
  if (BANNED.some((word) => line.includes(word)) || /\b(cli|railway|supabase)\b/i.test(line)) return '';
  return line;
}

// 실패 종류 → 사용자에게 줄 오류
export function failureError(kind, r) {
  if (kind === 'missing') return fail('program_missing');
  if (kind === 'busy') return fail('busy');   // 잠깐 못 띄웠다 — 접수되지 않았다
  if (kind === 'auth') return fail('hf_login');
  if (kind === 'no_workspace') return fail('hf_workspace');
  if (kind === 'credits') return fail('hf_credits');
  if (kind === 'network') return fail('hf_unreachable');
  return fail('hf_error', {}, errorLine(r));
}

// 프롬프트 인자. CLI(1.1.20)는 @ 로 시작하는 값을 「@파일이름」으로 읽어 「Failed to read …」로 멈춘다 (2026-12-22 확인).
// 앞에 줄바꿈 하나를 두면 글 그대로 받는다 — 「@Image1 …」 · 「@Video1: …」로 시작하는 글이 흔하다
export const promptFlag = (prompt) => `--prompt=${String(prompt).startsWith('@') ? '\n' : ''}${prompt}`;

export const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };   // JSON 이 아니면 null (도우미와 같다)

// 인자 규칙의 마지막 관문: 문자열이 아니거나 NUL 이 든 인자는 띄우지 않는다
function checkArgv(args) {
  if (!Array.isArray(args) || !args.length) throw new TypeError('cli argv: 빈 인자');
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.includes('\u0000')) throw new TypeError('cli argv: 쓸 수 없는 인자');
  }
}

const label = (args) => args.slice(0, 2).join(' ');   // 로그용 이름 — 앞의 두 낱말만 (프롬프트는 뒤쪽 인자에만 있다)
const isVersion = (args) => args.length === 1 && args[0] === '--version';
const isCreate = (args) => args[0] === 'generate' && args[1] === 'create';
const needsNoWorkspace = (args) => isVersion(args) || (args[0] === 'workspace' && args[1] === 'list');

export const PASS_ENV = ['PATH', 'TZ', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
export const PASS_ENV_WINDOWS = ['SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'PATHEXT', 'ComSpec'];

function collect(stream, cap, onFull) {
  const parts = [];
  let size = 0;
  stream.on('data', (chunk) => {
    if (size >= cap) {                             // 넘친 뒤에는 버리기만 한다 (자식이 막히지 않게 읽기는 계속)
      if (chunk.length) onFull();                  // 딱 맞게 찬 뒤에 더 온 것도 「잘렸다」로 알린다
      return;
    }
    const room = cap - size;
    if (chunk.length > room) { parts.push(chunk.subarray(0, room)); size = cap; onFull(); return; }
    parts.push(chunk);
    size += chunk.length;
  });
  return () => Buffer.concat(parts, size).toString('utf8');
}

// spawnImpl: 시험에서만 바꿔 끼운다 (「뜨지 못함」 흉내). 운영은 늘 node:child_process 의 spawn
// dirName: 이 계정의 로그인 · 프로그램 설정을 두는 폴더 이름 (1번 계정 'hf', n번 계정 'hf-n'). 계정마다 줄 · 갱신 규칙도 따로다
export function createCli({ command, prefixArgs = [], dataDir, dirName = 'hf', now = Date.now, log, concurrency = {}, extraEnv = {}, timing = {}, baseEnv = process.env, spawnImpl = spawn }) {
  const t = { createWaitMs: 45_000, readWaitMs: 20_000, cliKillMs: 90_000, createKillMs: 170_000, killGraceMs: 30_000, closeGraceMs: 5_000, refreshWindowMs: 120_000, ...timing };
  const dir = path.join(dataDir, dirName);
  const paths = Object.freeze({
    dir,
    home: path.join(dir, 'home'),
    credentials: path.join(dir, 'credentials.json'),
    config: path.join(dir, 'config.json'),
    previous: path.join(dir, 'credentials.prev.json'),
    candidateDir: path.join(dir, 'candidate'),
    candidate: path.join(dir, 'candidate', 'credentials.json'),
    history: path.join(dir, 'seed-history.json'),
  });
  const slots = (n, fallback) => (Number.isInteger(n) && n > 0 ? n : fallback);
  const lanes = {
    admin: { limit: 1, maxWaiting: Infinity, waitMs: 0, active: 0, queue: [] },   // 켤 때 · 로그인 확인: 끝없이 기다린다
    create: { limit: slots(concurrency.create, 2), maxWaiting: 4, waitMs: t.createWaitMs, active: 0, queue: [] },
    read: { limit: slots(concurrency.read, 3), maxWaiting: 30, waitMs: t.readWaitMs, active: 0, queue: [] },
  };
  const procs = new Set();          // 떠 있는 프로세스 (끌 때 타이머를 지우려고)
  const exclusiveWaiting = [];
  const idleWaiters = [];
  let exclusiveActive = false;
  let direct = 0;                   // exclusive 안에서 띄운 수
  let workspace = '';
  let stopped = false;
  let expiryCache = null;           // { mtimeMs, size, value }

  const running = () => lanes.admin.active + lanes.create.active + lanes.read.active + direct;
  const waiting = () => lanes.admin.queue.length + lanes.create.queue.length + lanes.read.queue.length;

  /* ---------- 로그인 파일 ---------- */
  const credentialsExist = () => existsSync(paths.credentials);

  // 토큰이 끝나는 때(ms) 또는 null(파일이 없거나 읽지 못함). 토큰 값은 꺼내지도 남기지도 않는다
  function tokenExpiry() {
    let st;
    try { st = statSync(paths.credentials); } catch { expiryCache = null; return null; }   // 파일 없음 = 모름
    if (expiryCache && expiryCache.mtimeMs === st.mtimeMs && expiryCache.size === st.size) return expiryCache.value;
    let value = null;
    try {
      const seconds = Number(JSON.parse(readFileSync(paths.credentials, 'utf8')).expires_at);
      if (Number.isFinite(seconds) && seconds > 0) value = seconds * 1000;
    } catch { value = null; }   // 깨졌거나 바뀌는 중 = 모름 → 한 번에 하나만 띄운다
    expiryCache = { mtimeMs: st.mtimeMs, size: st.size, value };
    return value;
  }
  const inRefreshWindow = () => { const end = tokenExpiry(); return end === null || end - now() < t.refreshWindowMs; };

  /* ---------- 프로세스 하나 ---------- */
  function childEnv(args, { credentialsPath, workspaceId }) {
    const env = {};
    const names = process.platform === 'win32' ? [...PASS_ENV, ...PASS_ENV_WINDOWS] : PASS_ENV;
    for (const name of names) if (baseEnv[name] !== undefined) env[name] = baseEnv[name];
    Object.assign(env, extraEnv, {
      HOME: paths.home,
      HIGGSFIELD_CREDENTIALS_PATH: credentialsPath || paths.credentials,
      HIGGSFIELD_CONFIG_PATH: paths.config,
      HIGGSFIELD_NO_UPDATE_CHECK: '1',
      HIGGSFIELD_DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
    });
    delete env.HIGGSFIELD_WORKSPACE_ID;
    const id = workspaceId === undefined ? workspace : workspaceId;
    if (id && !needsNoWorkspace(args)) env.HIGGSFIELD_WORKSPACE_ID = String(id);   // workspace set 은 하지 않는다 — 매번 변수로
    return env;
  }

  // 띄우고 끝날 때까지. 언제나 resolve 한다: { code, signal, out, err, timedOut, truncated, ms, spawnError? }
  function startProcess(args, opts = {}) {
    const argv = [...prefixArgs, ...args, ...(isVersion(args) ? [] : ['--json', '--no-color'])];
    const killMs = opts.killMs || (isVersion(args) ? Math.min(VERSION_KILL_MS, t.cliKillMs) : isCreate(args) ? t.createKillMs : t.cliKillMs);
    const began = performance.now();
    return new Promise((resolve) => {
      const result = (fields) => ({ code: -1, signal: null, out: '', err: '', timedOut: false, truncated: false, ms: Math.round(performance.now() - began), ...fields });
      let child;
      try {
        child = spawnImpl(command, argv, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(args, opts) });
      } catch (e) {
        log.error('cli spawn failed', { command: label(args), reason: e.code || e.name });
        resolve(result({ spawnError: String(e.code || e.name || 'spawn') }));
        return;
      }
      const proc = { child, killTimer: null, graceTimer: null, closeTimer: null };
      let settled = false, timedOut = false, truncated = false;
      let readOut = () => '', readErr = () => '';
      const settle = (fields) => {
        if (settled) return;
        settled = true;
        clearTimeout(proc.killTimer);
        clearTimeout(proc.graceTimer);
        clearTimeout(proc.closeTimer);
        procs.delete(proc);
        resolve(result({ out: readOut(), err: readErr(), timedOut, truncated, ...fields }));
      };
      // 「뜨지 못함」을 듣는 것이 먼저다: 파일 손잡이가 모자라면(EMFILE · ENFILE) Node 는 출력 통로 없이 돌려주고 다음 틱에 'error' 를 낸다.
      // 통로부터 만지면 여기서 던지고, 아무도 듣지 않는 'error' 가 서버를 끝낸다
      child.on('error', (e) => {
        if (!child.pid) {   // 뜨지도 못했다 (파일 없음 · 권한 없음 · 자원 모자람)
          log.error('cli spawn failed', { command: label(args), reason: e.code || e.name });
          settle({ spawnError: String(e.code || e.name || 'spawn') });
        } else log.error('cli process error', { command: label(args), reason: e.code || e.name });   // 끝나는 것은 close 가 알린다
      });
      child.on('close', (code, signal) => settle({ code: code === null ? -1 : code, signal: signal || null }));
      // 끝난 것은 보통 close(출력 통로까지 닫힘)가 알린다. 그런데 프로그램이 띄운 다른 프로세스가 통로를 물고 있으면 close 가 오지 않는다
      // → 줄 자리가 영영 돌아오지 않는다. 그래서 exit 뒤 closeGraceMs 를 더 기다렸다가, 그때도 안 닫혔으면 통로를 닫고 끝난 것으로 본다
      child.on('exit', (code, signal) => {
        clearTimeout(proc.killTimer);    // 이미 끝났다 — 죽이러 가지 않는다 (그 번호를 그사이 남이 받았을 수 있다)
        clearTimeout(proc.graceTimer);
        proc.closeTimer = setTimeout(() => {
          setImmediate(() => {           // 막 도착한 출력 · close 를 먼저 처리할 한 박자
            if (settled) return;
            if (child.stdout) child.stdout.destroy();
            if (child.stderr) child.stderr.destroy();
            log.warn('cli pipes held open', { command: label(args), ms: t.closeGraceMs });
            truncated = true;            // 다 받았는지 모른다
            settle({ code: code === null ? -1 : code, signal: signal || null });
          });
        }, t.closeGraceMs);
        proc.closeTimer.unref();
      });
      if (child.stdout) readOut = collect(child.stdout, MAX_STDOUT, () => { truncated = true; });
      if (child.stderr) readErr = collect(child.stderr, MAX_STDERR, () => { truncated = true; });
      proc.killTimer = setTimeout(() => {
        timedOut = true;
        log.warn('cli timed out', { command: label(args), ms: killMs });
        child.kill('SIGTERM');
        // 그래도 안 끝나면 마지막 수단. (토큰을 저장하는 중일 수 있어 30초를 더 준다)
        proc.graceTimer = setTimeout(() => { log.error('cli force-killed', { command: label(args) }); child.kill('SIGKILL'); }, t.killGraceMs);
        proc.graceTimer.unref();
      }, killMs);
      proc.killTimer.unref();
      procs.add(proc);
    });
  }

  /* ---------- 줄 세우기 ---------- */
  function canStart(lane) {
    if (stopped || exclusiveActive || exclusiveWaiting.length) return false;
    if (lane.active >= lane.limit) return false;
    if (running() > 0 && inRefreshWindow()) return false;   // 토큰 갱신 때: 아무것도 안 돌 때만 하나
    return true;
  }

  // confirm(비동기)이 있으면 자리를 잡은 채 먼저 기다린다 — 띄우기 직전에 바깥에 묻는 확인(로그인 · 크레딧). 던지면 띄우지 않는다
  function launch(lane, waiter) {
    lane.active += 1;   // 자리를 먼저 잡고, 같은 틱 안에서 띄운다
    if (!waiter.opts.confirm) { go(lane, waiter); return; }
    const drop = (e) => { lane.active -= 1; waiter.reject(e); setImmediate(pump); };
    Promise.resolve().then(waiter.opts.confirm).then(() => {
      if (stopped) { drop(new BusyError('stopped')); return; }
      if (running() > 1 && inRefreshWindow()) {   // 묻는 사이 토큰을 갱신할 때가 됐다 → 혼자 돌 수 있을 때까지 맨 앞에서 다시 기다린다
        lane.active -= 1;
        lane.queue.unshift(waiter);
        setImmediate(pump);
        return;
      }
      go(lane, waiter);
    }, drop);
  }

  function go(lane, waiter) {
    try {
      if (waiter.opts.beforeSpawn) waiter.opts.beforeSpawn();   // 한도 올리기 등 — 「띄우기로 한 바로 그 순간」에 한다
    } catch (e) {
      lane.active -= 1;
      waiter.reject(e);
      if (waiter.opts.confirm) setImmediate(pump);   // 기다린 뒤라 부른 쪽(pump)은 이미 지나갔다
      return;
    }
    startProcess(waiter.args, waiter.opts).then((r) => {
      lane.active -= 1;
      waiter.resolve(r);
      // 다음 차례는 한 박자 뒤에: 부른 쪽이 이 결과를 먼저 보고(로그인이 풀렸다고 적고) 나서 띄울지 정하게.
      // queueMicrotask 로는 모자란다 — 결과는 await 를 여러 겹 지나 닿는데, 그 중간에 끼어 다음 것을 띄운다.
      // setImmediate 는 지금 쌓인 마이크로태스크(그 await 들)가 다 끝난 뒤에 돈다
      setImmediate(pump);
    });
  }

  // 도는 것도 기다리는 것도 없는가
  const quiet = () => !(running() || waiting() || exclusiveActive || exclusiveWaiting.length);

  function notifyIdle() {
    if (!quiet()) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  function pump() {
    if (stopped) { notifyIdle(); return; }   // 끈 뒤에도 마지막 프로그램이 끝난 것은 알린다 (새로 띄우지는 않는다)
    if (exclusiveWaiting.length && !exclusiveActive && running() === 0) startExclusive();
    for (const name of LANES) {
      const lane = lanes[name];
      while (lane.queue.length && canStart(lane)) {
        const waiter = lane.queue.shift();
        clearTimeout(waiter.timer);
        launch(lane, waiter);
      }
    }
    notifyIdle();
  }

  // args 를 줄에 세운다. 뜬 뒤에는 실패해도 resolve 한다(결과에 담긴다). reject 는 뜨지 않았을 때뿐:
  //   BusyError(줄이 꽉 참 · 기다리다 끝남 · 꺼지는 중) 또는 confirm · beforeSpawn 이 던진 오류
  function run(args, opts = {}) {
    return new Promise((resolve, reject) => {
      const lane = lanes[opts.lane || 'read'];
      if (!lane) throw new TypeError('cli lane: 모르는 줄');
      checkArgv(args);
      if (stopped) throw new BusyError('stopped');
      if (lane.queue.length >= lane.maxWaiting) throw new BusyError('queue_full');
      const waiter = { args: [...args], opts, resolve, reject, timer: null };
      if (lane.waitMs > 0) {
        waiter.timer = setTimeout(() => {
          const at = lane.queue.indexOf(waiter);
          if (at === -1) return;
          lane.queue.splice(at, 1);
          reject(new BusyError('wait'));
          notifyIdle();
        }, lane.waitMs);
        waiter.timer.unref();
      }
      lane.queue.push(waiter);
      pump();
    });
  }

  // 아무것도 돌지 않을 때 fn 을 돌리고, 그동안 새로 띄우지 않는다 (로그인 파일을 바꿔 끼울 때).
  // fn 은 줄을 거치지 않는 run(args, opts) 를 받는다
  function exclusive(fn) {
    return new Promise((resolve, reject) => {
      if (stopped) throw new BusyError('stopped');
      exclusiveWaiting.push({ fn, resolve, reject });
      pump();
    });
  }

  function directRun(args, opts = {}) {
    checkArgv(args);
    direct += 1;
    return startProcess([...args], opts).then((r) => { direct -= 1; return r; });
  }

  function startExclusive() {
    const next = exclusiveWaiting.shift();
    exclusiveActive = true;
    Promise.resolve()
      .then(() => next.fn(directRun))
      .then(next.resolve, next.reject)
      .finally(() => { exclusiveActive = false; pump(); });
  }

  // 돌거나 기다리는 것이 하나도 없을 때 resolve
  function idle() {
    return new Promise((resolve) => { idleWaiters.push(resolve); notifyIdle(); });
  }

  // → 'missing' | 'busy' | classify() 의 것. 못 띄운 것(spawnError)은 둘로 가른다:
  //   missing = 고쳐야 낫는다(파일이 없다 · 띄울 수 없는 파일이다 · 경로 값이 틀렸다) → 서버를 program_missing 으로 막는다
  //   busy    = 잠깐 자원이 모자랐다(EAGAIN · EMFILE · ENOMEM …) → 이 요청만 「잠시 뒤 다시」. 서버는 막지 않는다
  function failure(r, { credentialsPath = paths.credentials } = {}) {
    if (r.spawnError) return MISSING.has(r.spawnError) || r.spawnError.startsWith('ERR_INVALID_ARG') ? 'missing' : 'busy';
    const kind = classify(r, { credentialsPath });
    if (kind === 'auth' || kind === 'no_workspace' || kind === 'credits') return kind;
    return r.timedOut ? 'network' : kind;   // 답 없이 멈춘 것은 연결 문제로 본다
  }

  // 끌 때: 기다리던 것은 돌려보내고 타이머를 지운다. 돌고 있는 프로그램은 죽이지 않는다(로그인 파일을 쓰는 중일 수 있다)
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const name of LANES) {
      for (const waiter of lanes[name].queue.splice(0)) { clearTimeout(waiter.timer); waiter.reject(new BusyError('stopped')); }
    }
    for (const next of exclusiveWaiting.splice(0)) next.reject(new BusyError('stopped'));
    for (const proc of procs) {
      clearTimeout(proc.killTimer);
      clearTimeout(proc.graceTimer);
      proc.child.unref();   // 이 프로세스가 끝나는 것을 기다리느라 서버가 못 꺼지지 않게
      if (proc.child.stdout) proc.child.stdout.unref();
      if (proc.child.stderr) proc.child.stderr.unref();
    }
    if (procs.size) log.warn('cli still running at stop', { count: procs.size });
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  return {
    run, exclusive, idle, quiet, stop, failure, classify,
    stats: () => ({ running: running(), waiting: waiting() }),
    setWorkspace(id) { workspace = String(id || ''); },
    workspace: () => workspace,
    paths, credentialsExist, tokenExpiry,
  };
}

/* ---------- 읽기 기억 (모든 사용자가 함께 쓴다) ----------
   같은 것을 여럿이 한꺼번에 물으면 프로그램은 한 번만 띄우고(single-flight), 답은 잠깐 기억한다(TTL). */
const MAX_CACHED = 300;

// gate(): 지금 읽기를 막는 문제의 코드 또는 null — 띄우는 바로 그 순간에 한 번 더 묻는다
export function createReader({ cli, now = Date.now, timing = {}, log, onFailure = () => {}, gate = () => null }) {
  const t = { readDeadlineMs: 45_000, staleServeMs: 60_000, ...timing };
  const cache = new Map();     // 열쇠 → { value, at }
  const flights = new Map();   // 열쇠 → 진행 중인 읽기 { stamp(시작할 때의 무효 횟수), promise }
  const stamps = new Map();    // 열쇠 → 무효로 한 횟수 (읽는 사이에 무효가 되면 그 답은 기억하지 않는다)
  const pending = new Set();   // 기다리는 요청들의 「그만 기다리기」
  let epoch = 0;
  let stopped = false;

  const stampOf = (key) => `${epoch}:${stamps.get(key) || 0}`;
  const stale = (key) => {
    const hit = cache.get(key);
    return hit && now() - hit.at < t.staleServeMs ? hit : null;
  };

  function remember(key, value) {
    cache.delete(key);
    cache.set(key, { value, at: now() });
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  }

  // 한 번 띄워 읽는다 → { value } | { kind, r } (실패)
  async function fetchOnce(key, args, parse, stamp) {
    let r;
    const beforeSpawn = () => {   // 줄에서 기다리는 사이 로그인이 풀렸으면 띄우지 않는다 (풀린 로그인을 계속 두드리지 않게)
      const blocked = gate();
      if (blocked) throw fail(blocked);
    };
    try { r = await cli.run(args, { lane: 'read', beforeSpawn }); } catch (e) {
      if (e instanceof BusyError) return { kind: 'busy' };
      throw e;
    }
    const value = r.code === 0 && !r.spawnError ? parse(r) : undefined;
    if (value !== undefined) {
      if (stampOf(key) === stamp) remember(key, value);
      return { value };
    }
    const kind = cli.failure(r);
    log.warn('cli read failed', { command: args.slice(0, 2).join(' '), kind, code: r.code, detail: reasonLine(r) });
    try { onFailure(kind, r); } catch (e) { log.error('read failure hook failed', { reason: e && e.name }); }
    return { kind, r };
  }

  // 기다림의 끝을 정한다: 답이 오거나, 45초가 지나거나, 서버가 꺼지거나
  function bounded(flight) {
    return new Promise((resolve) => {
      const done = (outcome) => { clearTimeout(timer); pending.delete(giveUp); resolve(outcome); };
      const giveUp = () => done({ kind: 'deadline' });
      const timer = setTimeout(giveUp, t.readDeadlineMs);
      timer.unref();
      pending.add(giveUp);
      flight.then(done, (e) => done({ error: e }));
    });
  }

  // parse(r) 는 값을, 쓸 수 없는 답이면 undefined 를 돌려준다. otherValue: 「그 밖의 실패」일 때 대신 줄 값
  async function read(key, args, { ttlMs = 0, parse, otherValue } = {}) {
    if (stopped) throw fail('draining');
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    // 도는 읽기에 탄다 — 단, 그 읽기가 시작된 뒤에 무효가 됐으면(예: 방금 만들기가 끝남) 그 답은 옛것이라 새로 읽는다
    const stamp = stampOf(key);
    let flight = flights.get(key);
    if (!flight || flight.stamp !== stamp) {
      const entry = { stamp, promise: null };
      entry.promise = fetchOnce(key, args, parse, stamp).finally(() => { if (flights.get(key) === entry) flights.delete(key); });
      flights.set(key, entry);
      flight = entry;
    }
    const outcome = await bounded(flight.promise);
    if (outcome.error) throw outcome.error;
    if ('value' in outcome) return outcome.value;
    if (stopped) throw fail('draining');
    const soft = ['busy', 'deadline', 'network', 'other'].includes(outcome.kind);   // 로그인 · 작업공간 문제에는 옛 답을 주지 않는다
    const old = soft ? stale(key) : null;
    if (old) return old.value;
    if (outcome.kind === 'busy') throw fail('busy');
    if (outcome.kind === 'deadline') throw fail('hf_unreachable');
    if (outcome.kind === 'other' && otherValue !== undefined) return otherValue;
    throw failureError(outcome.kind, outcome.r);
  }

  return {
    read,
    prime: remember,
    invalidate(key) { cache.delete(key); stamps.set(key, (stamps.get(key) || 0) + 1); },
    clear() { cache.clear(); epoch += 1; },
    stop() { stopped = true; for (const giveUp of [...pending]) giveUp(); },
  };
}
