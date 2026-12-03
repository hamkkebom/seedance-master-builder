// 서버의 Higgsfield 로그인을 지킨다 — 켤 때: 볼륨 → 폴더 · 오늘 만든 수 → 프로그램 (공통, createBase)
//                                   → 계정마다 새 로그인(씨앗) 가리기 → 지금 로그인 확인 (createLogin, 계정 하나에 하나)
// 지키는 것
//   · 볼륨이 없으면 아무것도 쓰지 않고 아무것도 띄우지 않는다 (다시 켜질 때마다 로그인 · 한도가 사라지는 서버는 돈을 쓰면 안 된다)
//   · 한 번 쓴 씨앗은 다시 쓰지 않는다. 로그인 파일이 사라졌어도, 다른 계정 자리로 옮겨 넣어도 마찬가지다 —
//     갱신 토큰은 쓸 때마다 바뀌고, 옛 토큰을 다시 내밀면 Higgsfield 가 그 로그인 전체를 끊을 수 있다
//   · 새 씨앗은 옆 자리(hf/candidate)에서 먼저 확인하고, 그 자리에 정해진 계정이 맞을 때만 제자리에 끼운다
//   · 같은 씨앗이 두 자리 변수에 함께 있으면 어느 쪽도 쓰지 않는다 (한 로그인 두 곳 = 한쪽이 풀린다)
//   · 작업공간은 추측하지 않는다 (「크레딧이 가장 많은 것」 같은 고르기 없음)
//   · 모르면 멈춘다: 확인이 끝나기 전에는 만들기 · 읽기 모두 503
//   · 한 계정의 문제(로그인 풀림 · 다른 계정 · 변수 틀림)는 그 계정만 멈춘다. 볼륨 · 오늘 만든 수 · 프로그램 문제는 모두를 멈춘다
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { BusyError, parseJson, reasonLine } from './cli.mjs';
import { purgeTempFolders } from './images.mjs';
import { describeError } from './log.mjs';
import { fail } from './messages.mjs';
import { renameOver, writeFileAtomic } from './state.mjs';

// 도우미와 같은 가리기: ab***@domain
export const maskEmail = (e) => { const [u, d] = String(e || '').split('@'); return d ? `${u.slice(0, 2)}***@${d}` : ''; };

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const restrict = (file) => { if (process.platform !== 'win32') chmodSync(file, 0o600); };
const usable = (r) => r.code === 0 && !r.spawnError;
// 새 로그인 파일이 그대로인데 「로그인 안 됨」이라는 답이 잇달아 이만큼이면 그 씨앗을 거절로 적는다
// (더 해 봐야 가리기 몇 번이지만, 좋은 씨앗을 버리면 사람이 로그인을 새로 만들어야 한다)
const AUTH_STRIKES = 3;
// 막는 문제를 보여 주는 순서 (급한 것부터)
const ORDER = ['no_volume', 'state', 'config', 'program_missing'];

function validSeed(j) {
  return isObject(j) && typeof j.refresh_token === 'string' && j.refresh_token !== '' && typeof j.access_token === 'string'
    && Number.isFinite(j.expires_at) && typeof j.expires_at === 'number'
    && Number.isFinite(j.auth_version) && typeof j.auth_version === 'number';
}

// 씨앗 = credentials.json 내용 그대로, 또는 그것의 base64. → { id, credentials } | null
// id 는 갱신 토큰 「값」의 sha256 — 줄바꿈 · 공백이 달라도 같은 씨앗이면 같은 id
export function parseSeed(secret) {
  const text = String(secret ?? '').replace(/^﻿/, '').trim();
  if (!text) return null;
  const tries = [text];
  if (/^[A-Za-z0-9+/=_\-\s]+$/.test(text)) tries.push(Buffer.from(text, 'base64').toString('utf8').replace(/^﻿/, ''));
  for (const one of tries) {
    const j = parseJson(one);
    if (validSeed(j)) return { id: sha256(j.refresh_token), credentials: j };
  }
  return null;
}

// history: 기록 파일 내용 { v:1, seeds:[{ id, at, result }] } (seeds 배열만 줘도 된다). undefined = 아직 기록 없음.
// 그 밖의 값(null 등) = 기록을 읽지 못함 → 'blocked'
function historyRows(history) {
  if (history === undefined) return [];
  if (Array.isArray(history)) return history;
  return isObject(history) && Array.isArray(history.seeds) ? history.seeds : null;
}

// 씨앗을 어떻게 할지 — 파일도 시계도 보지 않는 순수 함수.
//   others    다른 계정 자리(설정에서 뺀 번호의 폴더 포함)들의 [{ id, history, probing(옆 자리에서 가리는 중인 씨앗 id | '') }]
//   duplicate 같은 씨앗이 다른 자리 변수에도 들어 있다
// → { action: 'none' | 'invalid' | 'keep' | 'skip' | 'blocked' | 'probe', id?, result?, credentials? }
//   skip 의 result: rejected_auth · rejected_account(이 자리에서 거절) · duplicate(두 변수에 같은 값) · elsewhere(다른 자리가 이미 쓴 씨앗)
//                   · elsewhere_unknown(다른 자리의 기록을 못 읽어 썼는지 모름). elsewhere · elsewhere_unknown 은 other 에 그 자리
export function decideSeed({ secret, history, others = [], duplicate = false }) {
  if (!String(secret ?? '').trim()) return { action: 'none' };
  const seed = parseSeed(secret);
  if (!seed) return { action: 'invalid' };
  const rows = historyRows(history);
  if (!rows) return { action: 'blocked', id: seed.id };
  const mine = rows.filter((row) => isObject(row) && row.id === seed.id);
  // 이미 쓴 씨앗은 죽은 씨앗이다 (로그인 파일이 지금 없더라도 다시 쓰지 않는다)
  if (mine.some((row) => row.result === 'applied')) return { action: 'keep', id: seed.id, result: 'applied' };
  const refused = mine.find((row) => row.result === 'rejected_auth' || row.result === 'rejected_account');
  if (refused) return { action: 'skip', id: seed.id, result: refused.result };
  if (duplicate) return { action: 'skip', id: seed.id, result: 'duplicate' };
  // 다른 자리가 이 씨앗을 한 번이라도 가렸으면(썼든 거절했든 · 가리는 중이든) 프로그램이 그 토큰을 갱신했을 수 있다 → 쓰지 않는다
  for (const other of others) {
    const list = historyRows(other && other.history);
    const where = String((other && other.id) || '');
    // 다른 자리의 기록을 못 읽으면 그 씨앗을 썼는지 모른다 → 이 씨앗만 쓰지 않는다 (문제는 그 자리의 것 — 이 자리를 멈추지 않는다)
    if (!list) return { action: 'skip', id: seed.id, result: 'elsewhere_unknown', other: where };
    if ((other && other.probing === seed.id) || list.some((row) => isObject(row) && row.id === seed.id)) return { action: 'skip', id: seed.id, result: 'elsewhere', other: where };
  }
  return { action: 'probe', id: seed.id, credentials: seed.credentials };
}

// 작업공간 고르기: 정해 둔 것이 있으면 id 나 이름이 같은 것, 없으면 하나뿐일 때만 그것. 못 고르면 null
export function pickWorkspace(rows, wanted) {
  const list = (Array.isArray(rows) ? rows : []).filter((w) => isObject(w) && w.id);
  const want = String(wanted || '').trim().toLowerCase();
  if (want) return list.find((w) => String(w.id).toLowerCase() === want || String(w.name || '').trim().toLowerCase() === want) || null;
  return list.length === 1 ? list[0] : null;
}

const workspaceRows = (r) => {
  const j = parseJson(r.out);
  const rows = Array.isArray(j) ? j : isObject(j) && Array.isArray(j.items) ? j.items : null;
  return rows ? rows.filter((w) => isObject(w) && w.id) : undefined;
};
const accountOf = (r) => { const j = parseJson(r.out); return isObject(j) && typeof j.email === 'string' ? j : undefined; };
const emailOf = (acct) => String(acct.email || '').trim().toLowerCase();

// 기록 파일 → 내용 | undefined(없음) | null(읽지 못함)
export function readHistory(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? undefined : null; }
  const j = parseJson(text);
  return isObject(j) && j.v === 1 && Array.isArray(j.seeds) ? j : null;
}

// 옆 자리에서 가리는 중인 씨앗의 이름(표식) — 없으면 ''
export function readMarker(candidateDir) {
  try { return readFileSync(path.join(candidateDir, 'seed-id'), 'utf8').trim(); } catch { return ''; }
}

const orderedCodes = (codes) => {
  const list = ORDER.filter((code) => codes.has(code));
  for (const code of codes) if (!list.includes(code)) list.push(code);
  return list;
};

/* ====================== 공통: 볼륨 · 오늘 만든 수 · 프로그램 ====================== */
export function createBase({ config, state, auth, log }) {
  const blocking = new Set();   // 모두를 막는 문제: no_volume · state · config · program_missing
  let booted = false, draining = false, volumeOk = false;
  let program = { checked: false, found: false, version: '' };

  // 볼륨 안인가. 「폴더에 쓸 수 있다」는 것만으로는 믿지 않는다 (컨테이너 디스크에도 쓸 수는 있다)
  function volumeReady() {
    if (config.allowEphemeral) return true;
    if (!config.volumeMountPath) return false;
    const rel = path.relative(path.resolve(config.volumeMountPath), path.resolve(config.dataDir));
    return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
  }

  async function checkProgram(cli) {
    if (!config.cli.command) { blocking.add('program_missing'); log.error('program path not set'); return; }
    const r = await cli.run(['--version'], { lane: 'admin' });
    if (r.spawnError && cli.failure(r) !== 'missing') {
      // 잠깐 자원이 모자라 못 띄웠다(EAGAIN · EMFILE …) — 프로그램이 없는 것이 아니다. 막지 않고 그대로 켠다
      // (확인은 못 했으니 checked 는 그대로 둔다 → /health 의 cli 는 파일이 있는지로 답한다)
      log.warn('program check failed', { reason: r.spawnError });
      return;
    }
    program.checked = true;
    if (r.spawnError) { blocking.add('program_missing'); log.error('program missing', { reason: r.spawnError }); return; }
    // Higgsfield 는 「higgsfield 1.1.20 (…) built …」 한 줄로 답한다. 아무 숫자 셋이나 집으면 같은 이름의 다른 프로그램
    // (이를테면 다른 hf)의 안내 문구 속 숫자를 판으로 적게 된다 → 그 줄이 없으면 판을 모르는 것으로 둔다 (막지는 않는다)
    const m = /^higgsfield (\d+\.\d+\.\d+)\b/m.exec(`${r.out}\n${r.err}`);
    program = { checked: true, found: true, version: m ? m[1] : '' };
    const expected = config.cli.expectedVersion;
    if (!m) log.warn('program is not higgsfield');
    else if (expected && program.version !== expected) log.warn('program version differs', { version: program.version, expected });
  }

  // slots: [{ n, cli, login }] (1번이 맨 앞). 1번 계정의 폴더를 못 만들면 볼륨 문제로 모두 멈춘다
  async function boot(slots) {
    volumeOk = volumeReady();
    if (!volumeOk) { blocking.add('no_volume'); log.error('no volume: nothing is written and nothing is started'); return; }
    for (const slot of slots) {
      if (!slot.login.prepareFolders() && slot.n === 1) return;   // 1번 계정이 이미 볼륨 문제로 적었다
    }
    const loaded = state.load();
    const purged = purgeTempFolders();
    if (purged.removed || purged.failed) log.info('old photo folders', purged);
    if (!loaded.ok) { blocking.add('state'); return; }   // 오늘 만든 수를 모르면 프로그램도 띄우지 않는다
    for (const code of config.problems) blocking.add(code);
    if (blocking.has('config')) log.error('config problem', { variables: config.configIssues || [] });
    await checkProgram(slots[0].cli);
  }

  // 모두에 걸린 문제만 (계정을 고르는 화면 · 계정 바꾸기는 이것으로만 막는다 — 고장 난 계정에서 빠져나올 수 있게)
  function problems(kind = 'read') {
    const list = orderedCodes(blocking);
    if (auth.status().selfTest === 'unsafe') list.push('auth_unsafe');
    if (!booted) list.push('not_ready');
    if (kind === 'create') {
      if (draining) list.push('draining');
      if (config.paused) list.push('paused');
    }
    return list;
  }

  // 프로그램을 띄워 보기 전(볼륨 · 상태 문제로 띄우지 않을 때)에는 파일이 있는지만 본다
  function cliFound() {
    if (program.checked) return program.found;
    const command = config.cli.command;
    return !!command && (!path.isAbsolute(command) || existsSync(command));
  }

  return {
    boot, problems, cliFound, blocking,
    block(code) { blocking.add(code); },
    volumeLost() { volumeOk = false; blocking.add('no_volume'); },   // 1번 계정의 폴더를 못 쓴다 = 볼륨을 믿을 수 없다
    markBooted() { booted = true; },
    booted: () => booted,
    volumeOk: () => volumeOk,
    program: () => program,
    drain() { draining = true; },
    draining: () => draining,
  };
}

/* ====================== 계정 하나: 씨앗 · 로그인 확인 · 계정 읽기 ======================
   slot = { n, id, account, workspace, seedSecret, issues } (1번 = 'main'). cli · reader 는 이 계정만의 것이다 */
export function createLogin({ config, slot, base, cli, auth, reader, now = Date.now, log }) {
  const t = config.timing;
  const local = new Set();      // 이 계정만 막는 문제: config(이 계정의 변수) · state(씨앗 기록) · no_volume(이 계정의 폴더)
  if (slot.issues && slot.issues.length) local.add('config');
  let booted = false, stopped = false;
  let ready = false;
  let trouble = '';             // 로그인 문제: '' | hf_login | hf_account | hf_workspace | hf_unreachable
  let chosen = null;            // 고른 작업공간 { id, name }
  let verified = { at: 0, email: '' };
  let listed = [];              // 마지막으로 본 작업공간들 (/diag — 작업공간 문제일 때만 보여 준다)
  let seed = { action: 'none', result: '', attempts: 0 };
  let pending = null;           // 아직 가리지 못한 새 로그인 { id, credentials | null, written, problem, strikes(잇단 「로그인 안 됨」 수) }
  let verifying = null;
  let verifyAttempts = 0;
  const timers = { verify: null, seed: null };
  const blocked = () => base.blocking.size > 0 || local.size > 0;
  // 이 계정의 폴더를 못 쓴다: 1번 계정이면 볼륨 문제로 모두 멈추고(예전과 같다), 2번부터는 그 계정만 멈춘다
  function folderBroken(e) {
    if (slot.n === 1) base.volumeLost(); else local.add('no_volume');
    log.error('data folder not usable', { reason: e.code || e.name });
  }

  /* ---------- 작은 도구 ---------- */
  function clear(name) { clearTimeout(timers[name]); timers[name] = null; }
  function later(name, ms, task) {
    clear(name);
    if (stopped) return;
    timers[name] = setTimeout(() => {
      timers[name] = null;
      task().catch((e) => log.error('login follow-up failed', describeError(e)));
    }, ms);
    timers[name].unref();
  }
  const stepOf = (steps, attempt) => steps[Math.min(attempt, steps.length - 1)];

  function setTrouble(code) {
    if (code) ready = false;
    if (trouble === code) return;
    trouble = code;
    if (code) log.warn('login trouble', { problem: code });
  }

  /* ---------- 켜기 ---------- */
  // hf/candidate 는 여기서 치우지 않는다 — 씨앗을 정하는 단계가 표식을 보고 이어서 가릴지 버릴지 정한다
  // (그 단계까지 못 가고 멈춘 켜기는 옆 자리를 건드리지 않는다)
  function prepareFolders() {
    try {
      mkdirSync(cli.paths.home, { recursive: true, mode: 0o700 });
      if (process.platform !== 'win32') { chmodSync(cli.paths.dir, 0o700); chmodSync(cli.paths.home, 0o700); }
      return true;
    } catch (e) {
      folderBroken(e);
      return false;
    }
  }

  function wipeCandidate() {
    rmSync(cli.paths.candidateDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
  // 가리기가 끝난 뒤 치우기 — 못 치워도 다음에 켤 때 치운다
  function dropCandidate() {
    try { wipeCandidate(); } catch (e) { log.error('candidate not removed', { reason: e.code || e.name }); }
  }
  // 켤 때 지난번 것을 치운다. 못 치우면 이 계정의 폴더를 믿을 수 없다 (폴더를 만들지 못한 것과 같게 다룬다)
  function clearLeftover() {
    try { wipeCandidate(); return true; } catch (e) {
      folderBroken(e);
      return false;
    }
  }

  // 표식 hf/candidate/seed-id = 옆 자리에서 가리는 중인 씨앗의 이름(갱신 토큰의 sha256 — 토큰이 아니다).
  // 프로그램은 가리는 동안 토큰을 갱신할 수 있다(그러면 옆 자리 파일이 그 로그인의 하나뿐인 살아 있는 사본이다).
  // → 'file' 이 씨앗의 파일이 그대로 있다(이어서 가린다) | 'gone' 이 씨앗인데 프로그램이 파일을 지웠다(갱신 거절) | '' 그 밖(버린다)
  const markerFile = path.join(cli.paths.candidateDir, 'seed-id');
  function leftoverOf(id) {
    let mark;
    try { mark = readFileSync(markerFile, 'utf8').trim(); } catch { return ''; }
    if (mark !== id) return '';
    if (!existsSync(cli.paths.candidate)) return 'gone';
    let text;
    try { text = readFileSync(cli.paths.candidate, 'utf8'); } catch { return ''; }
    return isObject(parseJson(text)) ? 'file' : '';
  }

  // 공통 켜기가 끝난 뒤 이 계정을 켠다. others = 다른 자리들의 씨앗 기록 · 표식, duplicate = 같은 씨앗이 다른 자리 변수에도 있다
  async function boot({ duplicate = false, others = [] } = {}) {
    if (local.has('config')) log.error('config problem', { variables: [...slot.issues] });
    if (blocked()) return;
    await seedStage({ duplicate, others });
    if (blocked()) return;
    await verify();
  }

  /* ---------- 새 로그인(씨앗) ---------- */
  function record(id, result) {
    const history = readHistory(cli.paths.history);
    if (history === null) { log.error('seed history unreadable'); return false; }
    const seeds = [...(history ? history.seeds : []), { id, at: now(), result }];   // 줄이지 않는다 — 쓴 씨앗을 잊으면 다시 쓰게 된다
    try { writeFileAtomic(cli.paths.history, JSON.stringify({ v: 1, seeds }, null, 2)); return true; } catch (e) {
      log.error('seed history save failed', { reason: e.code || e.name });
      return false;
    }
  }

  function unrecord(id) {
    const history = readHistory(cli.paths.history);
    if (!history) return;
    const seeds = history.seeds.filter((row) => !(isObject(row) && row.id === id && row.result === 'applied'));
    try { writeFileAtomic(cli.paths.history, JSON.stringify({ v: 1, seeds }, null, 2)); } catch (e) {
      log.error('seed history save failed', { reason: e.code || e.name });   // 「썼다」로 남는다 → 새 씨앗이 필요하다 (안전한 쪽)
    }
  }

  // 확인이 끝난 새 로그인을 제자리에 끼운다. 「썼다」는 기록이 먼저다 —
  // 끼운 뒤 기록하기 전에 꺼지면 다음에 켤 때 같은 씨앗을 또 쓰게 된다
  function promote() {
    if (!record(pending.id, 'applied')) { local.add('state'); return { result: 'undecided', problem: '', retry: false }; }
    try {
      if (existsSync(cli.paths.credentials)) { copyFileSync(cli.paths.credentials, cli.paths.previous); restrict(cli.paths.previous); }
      renameOver(cli.paths.candidate, cli.paths.credentials);   // 로그인 파일이 없는 순간이 없게 덮어 끼운다
      restrict(cli.paths.credentials);
      return { result: 'applied' };
    } catch (e) {
      log.error('seed promote failed', { reason: e.code || e.name });
      unrecord(pending.id);
      return { result: 'undecided', problem: '', retry: true };
    }
  }

  function probeFailed(r, file) {
    const kind = cli.failure(r, { credentialsPath: file });
    log.warn('seed check failed', { kind, code: r.code, detail: reasonLine(r) });
    if (kind === 'auth') {
      if (!existsSync(file)) return { result: 'rejected_auth' };   // 갱신이 거절돼 프로그램이 파일을 지웠다 — 확실하다
      // 말뿐이고 파일은 그대로다: 한 번 잘못 본 것일 수 있다 (버린 씨앗은 사람이 새로 만들어야 한다) → 미정으로 두고 다시 가린다.
      // 잇달아 AUTH_STRIKES 번이면 그때 거절로 적는다
      pending.strikes = (pending.strikes || 0) + 1;
      if (pending.strikes >= AUTH_STRIKES) return { result: 'rejected_auth' };
      return { result: 'undecided', problem: cli.credentialsExist() ? '' : 'hf_login', retry: true };
    }
    pending.strikes = 0;   // 「잇달아」만 센다
    if (kind === 'no_workspace') return { result: 'undecided', problem: 'hf_workspace', retry: false };
    return { result: 'undecided', problem: 'hf_unreachable', retry: true };   // 연결 문제로는 씨앗을 버리지 않는다
  }

  // cli.exclusive 안에서 돈다 — 그동안 이 계정의 다른 프로그램은 뜨지 않는다
  async function probeCandidate(run) {
    const file = cli.paths.candidate;
    if (!pending.written) {
      mkdirSync(cli.paths.candidateDir, { recursive: true, mode: 0o700 });
      writeFileAtomic(file, JSON.stringify(pending.credentials));
      // 표식은 파일 다음, 프로그램보다 먼저: 표식이 있으면 프로그램이 이 파일을 만졌을 수 있다 → 꺼졌다 켜져도 이어서 가린다.
      // 표식 전에 꺼지면 다음에 켤 때 버린다 (프로그램은 아직 이 사본을 쓰지 않았다)
      writeFileAtomic(markerFile, pending.id);
      // 다시 해 볼 때는 이 파일을 그대로 쓴다: 프로그램이 그사이 토큰을 갱신했을 수 있고, 씨앗으로 되돌리면 옛 토큰을 다시 내밀게 된다
      pending.written = true;
      pending.credentials = null;
    }
    const list = await run(['workspace', 'list'], { credentialsPath: file, workspaceId: '' });
    const rows = usable(list) ? workspaceRows(list) : undefined;
    if (!rows) return probeFailed(list, file);
    if (!existsSync(file)) return { result: 'rejected_auth' };
    const ws = pickWorkspace(rows, slot.workspace);
    if (!ws) {
      pending.workspaces = rows;
      // 다시 해 보지 않는 미정이다 — 잘 돌던 로그인으로 계속 답하면 다른 데서는 티가 나지 않는다. 관리자가 로그에서 알아보게 한 줄 남긴다
      log.warn('seed waiting (workspace)', { problem: 'hf_workspace', workspaces: rows.length });
      return { result: 'undecided', problem: 'hf_workspace', retry: false };
    }
    const status = await run(['account', 'status'], { credentialsPath: file, workspaceId: String(ws.id) });
    const acct = usable(status) ? accountOf(status) : undefined;
    if (!acct) return probeFailed(status, file);
    if (emailOf(acct) !== slot.account) return { result: 'rejected_account' };
    return promote();
  }

  // → 새 로그인으로 바뀌었으면 true
  async function probe() {
    let outcome;
    try { outcome = await cli.exclusive(probeCandidate); } catch (e) {
      if (e instanceof BusyError) return false;   // 꺼지는 중
      log.error('seed check crashed', describeError(e));
      outcome = { result: 'undecided', problem: '', retry: true };
    }
    if (outcome.result === 'applied') {
      dropCandidate();
      pending = null;
      seed.result = 'applied';
      reader.clear();
      log.info('seed applied');
      return true;
    }
    if (outcome.result !== 'undecided') {
      if (record(pending.id, outcome.result)) dropCandidate();
      // 적지 못했다: 이번에는 쓰지 않는다. 옆 자리(표식)는 남겨 둔다 → 다음에 켜면 같은 길로 정한다
      // (프로그램이 지운 로그인이면 다시 가리지 않고 거절로 적는다 — 씨앗 글의 옛 토큰을 다시 내밀지 않는다)
      else log.error('seed rejection not recorded');
      pending = null;
      seed.result = outcome.result;
      log.warn(`seed rejected (${outcome.result === 'rejected_auth' ? 'login refused' : 'other account'})`);
      return false;
    }
    pending.problem = outcome.problem;
    if (outcome.retry) {
      const wait = stepOf(t.seedRetryMs, seed.attempts);
      seed.attempts += 1;
      later('seed', wait, retrySeed);
    }
    return false;
  }

  async function retrySeed() {
    if (!pending || stopped) return;
    const applied = await probe();
    // 새 로그인으로 바뀌었으면 그것을 확인한다. 지금 로그인이 없으면 보여 줄 문제를 새로 정한다
    if (applied || !cli.credentialsExist()) await verify({ fresh: true });
  }

  // 지난번에 가리던 새 로그인을 프로그램이 지웠다(갱신이 거절됐다) — 씨앗 글을 다시 내밀지 않고 거절로 적는다
  function refusedEarlier(id) {
    seed.result = 'rejected_auth';
    if (record(id, 'rejected_auth')) dropCandidate();
    else log.error('seed rejection not recorded');   // 표식을 남겨 둔다 → 다음에 켤 때도 가리지 않고 이 길로 온다
    log.warn('seed rejected (login refused)');
  }

  async function seedStage({ duplicate = false, others = [] } = {}) {
    const secret = slot.seedSecret;
    const given = String(secret || '').trim() !== '';
    const history = given ? readHistory(cli.paths.history) : undefined;
    const decision = decideSeed({ secret, history, others: given ? others : [], duplicate });
    seed = { action: decision.action, result: decision.result || '', attempts: 0 };
    // 기록을 못 읽으면 가리다 만 것도 그대로 둔다 (그 씨앗을 썼는지 모른다)
    if (decision.action === 'blocked') { local.add('state'); log.error('seed history unreadable'); return; }
    // 다른 자리의 기록을 못 읽었다 → 이 씨앗은 쓰지 않는다. 이 자리를 멈추지는 않지만, 가리다 만 것(candidate)은 그대로 둔다
    // (지우면 그것이 유일하게 살아 있는 사본일 때 다음에 옛 씨앗을 다시 보내게 된다 — blocked 와 같은 까닭)
    if (decision.result === 'elsewhere_unknown') { log.error('seed not used: other seed history unreadable', { other: decision.other }); return; }
    const left = decision.action === 'probe' ? leftoverOf(decision.id) : '';
    if (left === 'gone') { refusedEarlier(decision.id); return; }
    if (left !== 'file' && !clearLeftover()) return;   // 지난번에 가리다 만 것(표식 없음 · 다른 씨앗의 것)은 버린다
    if (decision.action === 'none') return;
    if (decision.action === 'invalid') { log.warn('seed unreadable: existing login kept'); return; }
    if (decision.result === 'duplicate') { log.error('seed in two variables: not used', { problem: 'duplicate' }); return; }
    if (decision.result === 'elsewhere') { log.error('seed already used by another account: not used', { other: decision.other }); return; }
    if (decision.action === 'keep' || decision.action === 'skip') { log.info('existing login kept', { seed: decision.result }); return; }
    if (left === 'file') {
      // 이어서 가린다: 옆 자리 파일을 그대로 쓴다 (씨앗 글로 다시 쓰지 않는다 — 갱신된 토큰이 들어 있을 수 있다)
      pending = { id: decision.id, credentials: null, written: true, problem: '' };
      log.info('seed resumed');
    } else pending = { id: decision.id, credentials: decision.credentials, written: false, problem: '' };
    await probe();
  }

  /* ---------- 지금 로그인 확인 ---------- */
  const recheckLater = () => later('verify', t.lostRecheckMs, () => verify());

  function verifyFailed(r) {
    const kind = cli.failure(r);
    log.warn('login check failed', { kind, code: r.code, detail: reasonLine(r) });
    if (kind === 'missing') { base.block('program_missing'); ready = false; return; }
    if (kind === 'auth') {
      reader.clear();
      setTrouble('hf_login');
      if (cli.credentialsExist()) recheckLater();   // 파일이 남아 있으면 잘못 본 것일 수 있다 → 5분마다 다시 본다
      return;
    }
    if (kind === 'no_workspace') { setTrouble('hf_workspace'); recheckLater(); return; }
    // 연결 문제 · 알 수 없는 답: 이미 확인된 로그인은 그대로 쓰고, 간격을 늘려 가며 다시 확인한다
    if (!ready && !trouble) setTrouble('hf_unreachable');
    const wait = stepOf(t.verifyRetryMs, verifyAttempts);
    verifyAttempts += 1;
    later('verify', wait, () => verify());
  }

  async function verifyOnce() {
    clear('verify');
    if (stopped || blocked()) return;
    if (!cli.credentialsExist()) {
      setTrouble((pending && pending.problem) || 'hf_login');   // 파일이 없으면 새 로그인(새 배포)만이 답이다 — 다시 보지 않는다
      return;
    }
    const list = await cli.run(['workspace', 'list'], { lane: 'admin' });
    const rows = usable(list) ? workspaceRows(list) : undefined;
    if (!rows) { verifyFailed(list); return; }
    listed = rows;
    const ws = pickWorkspace(rows, slot.workspace);
    if (!ws) { setTrouble('hf_workspace'); recheckLater(); return; }
    cli.setWorkspace(String(ws.id));
    const status = await cli.run(['account', 'status'], { lane: 'admin' });
    const acct = usable(status) ? accountOf(status) : undefined;
    if (!acct) { verifyFailed(status); return; }
    verified.email = emailOf(acct);
    if (verified.email !== slot.account) { setTrouble('hf_account'); recheckLater(); return; }
    chosen = { id: String(ws.id), name: ws.name ? String(ws.name) : '' };
    verified.at = now();
    verifyAttempts = 0;
    setTrouble('');
    if (!ready) log.info('login ready', { account: maskEmail(verified.email), workspace: chosen.name });
    ready = true;
    reader.prime('workspaces', rows);
    reader.prime('account', acct);
    later('verify', t.reverifyMs, () => verify());
  }

  // 한 번에 하나만. fresh = 진행 중인 확인이 끝난 뒤 처음부터 다시 (로그인 파일이 바뀌었을 때)
  function verify({ fresh = false } = {}) {
    if (verifying && !fresh) return verifying;
    const mine = (verifying || Promise.resolve())
      .then(verifyOnce)
      .catch((e) => { if (!(e instanceof BusyError)) log.error('login check crashed', describeError(e)); })
      .finally(() => { if (verifying === mine) verifying = null; });
    verifying = mine;
    return mine;
  }

  /* ---------- 다른 모듈이 알려 주는 일 ---------- */
  // 프로그램이 「로그인 안 됨」이라고 했다 → 바로 막는다 (다음 요청들이 프로그램을 계속 띄우지 않게)
  function markLost(why) {
    if (blocked() || trouble === 'hf_login') return;
    reader.clear();
    setTrouble('hf_login');
    log.error('login lost', { reason: String(why || ''), file: cli.credentialsExist() });
    if (cli.credentialsExist()) recheckLater(); else clear('verify');
  }

  function workspaceTrouble() {
    if (blocked() || trouble === 'hf_workspace') return;
    setTrouble('hf_workspace');
    verify({ fresh: true });   // 작업공간을 다시 고른다 (결과는 다음 요청부터)
  }

  function noteFailure(kind) {
    if (kind === 'auth') markLost('read');
    else if (kind === 'no_workspace') workspaceTrouble();
    else if (kind === 'missing') { base.block('program_missing'); ready = false; }
  }

  /* ---------- 물어보는 것 ---------- */
  // 이 계정을 막는 문제의 코드들, 급한 순서로 (모두에 걸린 문제 + 이 계정의 문제). kind: 'read' | 'create'
  function problems(kind = 'read') {
    const list = orderedCodes(new Set([...base.blocking, ...local]));
    if (auth.status().selfTest === 'unsafe') list.push('auth_unsafe');
    if (trouble) list.push(trouble);
    else if (!booted || (!ready && !list.length)) list.push('not_ready');
    if (kind === 'create') {
      if (base.draining()) list.push('draining');
      if (config.paused) list.push('paused');
    }
    return list;
  }
  const gate = (kind) => problems(kind)[0] || null;

  // 계정 · 크레딧 (20초 기억, 작업공간 목록은 60초). 읽을 때마다 정해진 계정인지 다시 본다
  async function account() {
    const [acct, rows] = await Promise.all([
      reader.read('account', ['account', 'status'], { ttlMs: t.accountTtlMs, parse: accountOf }),
      reader.read('workspaces', ['workspace', 'list'], { ttlMs: t.workspaceTtlMs, parse: workspaceRows }),
    ]);
    const email = emailOf(acct);
    if (email !== slot.account) {
      verified.email = email;
      setTrouble('hf_account');
      recheckLater();
      throw fail('hf_account');
    }
    const ws = chosen ? rows.find((w) => String(w.id) === chosen.id) : null;
    if (!ws) { workspaceTrouble(); throw fail('hf_workspace'); }
    return {
      email, plan: acct.subscription_plan_type || '', credits: acct.credits ?? null,
      workspace: { id: chosen.id, name: ws.name ? String(ws.name) : '', credits: ws.credits ?? null },
    };
  }

  function diag() {
    const volumeOk = base.volumeOk();
    const end = volumeOk ? cli.tokenExpiry() : null;
    // 작업공간을 못 고른 동안에만 보여 준다 (지금 로그인의 것, 없으면 가리는 중인 새 로그인의 것)
    const undecided = pending && pending.problem === 'hf_workspace' ? pending.workspaces || [] : null;
    const shown = trouble === 'hf_workspace' && listed.length ? listed : undecided;
    return {
      cli: { found: base.cliFound(), version: base.program().version, expected: config.cli.expectedVersion || '' },
      volume: { ok: volumeOk, path: config.dataDir },
      login: {
        file: volumeOk && cli.credentialsExist(),
        expiresInMin: end === null ? null : Math.round((end - now()) / 60_000),
        lastOkAt: verified.at || null,
        account: maskEmail(verified.email),
        workspace: { name: chosen ? chosen.name : '', id: chosen ? chosen.id : '' },
      },
      ...(shown ? {
        workspaces: shown.map((w) => ({ id: String(w.id), name: w.name ? String(w.name) : '', plan: String(w.plan_type || ''), selected: w.is_selected === true })),
      } : {}),
      seed: { action: seed.action, result: seed.result, pending: !!pending, problem: pending ? pending.problem : '', attempts: seed.attempts },
    };
  }

  return {
    prepareFolders, boot, problems, gate, account, diag,
    finishBoot() { booted = true; },
    touch() { reader.invalidate('account'); reader.invalidate('workspaces'); },   // 만든 뒤: 크레딧이 바뀌었다
    markLost, workspaceTrouble, noteFailure,
    recheck: () => verify({ fresh: true }),
    draining: () => base.draining(),
    stop() { stopped = true; clear('verify'); clear('seed'); },
  };
}
