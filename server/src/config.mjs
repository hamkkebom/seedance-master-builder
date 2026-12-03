// 환경 변수 → 설정 객체.
//   · 값은 어디에도 찍지 않는다 (문제가 있으면 변수 「이름」만 configIssues 에 남긴다)
//   · 잘못된 값을 조용히 기본값으로 바꾸지 않는다 → 'config' 문제로 남겨 서버가 만들기를 멈춘다 (안 쓴 변수만 기본값)
//   · 로그인 씨앗(HIGGSFIELD_CREDENTIALS_JSON)은 한 번 읽고 환경에서 지운다 → 자식 프로세스 · 진단 화면에 새지 않는다
import { existsSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_AUTH_URL = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const DEFAULT_ORIGIN = 'https://hamkkebom.github.io';

// 모든 기다림 · 기억 시간(ms). 시험은 makeConfig({ timing }) 로 줄여 쓴다
export const TIMING = Object.freeze({
  issuerTimeoutMs: 4500, authFreshMs: 600000, authStaleMs: 3600000, authNegativeMs: 60000, selfTestEveryMs: 21600000,
  createWaitMs: 45000, readWaitMs: 20000, cliKillMs: 90000, createKillMs: 170000, killGraceMs: 30000,
  // 프로그램은 끝났는데(exit) 출력 통로가 닫히지 않을 때 더 기다리는 시간 — 그 뒤에는 통로를 닫고 끝난 것으로 본다
  closeGraceMs: 5000,
  responseDeadlineMs: 200000, readDeadlineMs: 45000, bodyDeadlineMs: 285000, bodyIdleMs: 60000, largeBodyWaitMs: 20000,
  accountTtlMs: 20000, workspaceTtlMs: 60000, listTtlMs: 5000, jobTtlMs: 5000, costTtlMs: 600000, staleServeMs: 60000,
  refreshWindowMs: 120000, reverifyMs: 21600000, lostRecheckMs: 300000, replayTtlMs: 900000, unknownBlockMs: 120000,
  // 거절한 요청의 남은 본문을 버리며 연결을 열어 두는 시간 / 콘티 그림 한 장을 받는 데 주는 시간
  rejectLingerMs: 15000, imageFetchMs: 60000,
  // 다시 해 보는 간격 (끝 값에서 머문다): 로그인 확인이 연결 문제로 막혔을 때 / 새 로그인 씨앗을 아직 못 가렸을 때
  verifyRetryMs: Object.freeze([30000, 60000, 120000, 300000]),
  seedRetryMs: Object.freeze([60000, 120000, 300000, 600000]),
});

const LIMITS = Object.freeze({ videos: 30, seconds: 600, boards: 40, credits: null, jobCredits: null });

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

const given = (env, name) => (env[name] === undefined || env[name] === null ? '' : String(env[name]).trim());

// 숫자 변수: 안 썼으면 기본값, 썼는데 숫자가 아니거나 범위를 벗어나면 문제로 남긴다
function readNumber(env, name, { min, max, fallback, integer = true }, issues) {
  const raw = given(env, name);
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n)) || n < min || n > max) { issues.push(name); return fallback; }
  return n;
}

function readOrigins(env, issues) {
  const raw = given(env, 'SEEDANCE_ALLOWED_ORIGINS');
  if (!raw) return [DEFAULT_ORIGIN];
  const list = [];
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item) continue;
    let ok = false;
    try { ok = new URL(item).origin === item; } catch { ok = false; }   // 주소가 아니면 받지 않는다
    if (ok) list.push(item); else issues.push('SEEDANCE_ALLOWED_ORIGINS');
  }
  // 쉼표뿐인 값: 허용 출처가 하나도 없으면 아무 메이커도 들어오지 못한다 → 조용히 넘기지 않고 문제로 남긴다
  if (!list.length && !issues.includes('SEEDANCE_ALLOWED_ORIGINS')) issues.push('SEEDANCE_ALLOWED_ORIGINS');
  return list;
}

// 통행증을 확인해 줄 곳 — 정해진 모양(https · *.supabase.co · …/functions/v1/seedance-maker)이 아니면 쓰지 않는다
function readAuthUrl(env, issues) {
  const raw = given(env, 'MAKER_AUTH_URL') || DEFAULT_AUTH_URL;
  try {
    const u = new URL(raw);
    const pathname = u.pathname.replace(/\/+$/, '');
    const ok = u.protocol === 'https:' && u.hostname.endsWith('.supabase.co') && pathname.endsWith('/functions/v1/seedance-maker')
      && !u.username && !u.password && !u.search && !u.hash;
    if (ok) return `${u.origin}${pathname}`;
  } catch { /* 주소가 아님 → 아래에서 문제로 남긴다 */ }
  issues.push('MAKER_AUTH_URL');
  return '';
}

// 프로그램 자리: 변수로 받은 곳, 없으면 PATH 에서 찾는다 (넘겨받은 env 의 PATH — 실행하지 않고 있는지만 본다)
//   · 이름 hf · hf.exe 는 찾지 않는다: Hugging Face 의 hf 처럼 다른 프로그램이 같은 이름을 쓴다 → 못 찾으면 program_missing(S-7)
//   · 컨테이너는 언제나 SEEDANCE_HF_CLI 를 넣으니 운영에는 영향이 없다
function findCli(env) {
  const fixed = given(env, 'SEEDANCE_HF_CLI');
  if (fixed) return fixed;
  const names = process.platform === 'win32' ? ['higgsfield.exe'] : ['higgsfield'];
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const name of names) {
      const file = path.join(dir, name);
      if (existsSync(file)) return file;
    }
  }
  return '';
}

function readDrainSeconds(env, issues) {
  const raw = given(env, 'RAILWAY_DEPLOYMENT_DRAINING_SECONDS');
  if (!raw) return 20;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) { issues.push('RAILWAY_DEPLOYMENT_DRAINING_SECONDS'); return 20; }
  return Math.max(5, Math.floor(n) - 10);   // 플랫폼이 강제로 끄기 10초 전에는 스스로 끝낸다
}

export function loadConfig(env) {
  const issues = [];
  const seedSecret = env.HIGGSFIELD_CREDENTIALS_JSON === undefined ? '' : String(env.HIGGSFIELD_CREDENTIALS_JSON);
  delete env.HIGGSFIELD_CREDENTIALS_JSON;

  const volumeMountPath = given(env, 'RAILWAY_VOLUME_MOUNT_PATH');
  const account = given(env, 'SEEDANCE_HF_ACCOUNT').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(account)) issues.push('SEEDANCE_HF_ACCOUNT');
  const pausedRaw = given(env, 'SEEDANCE_PAUSED');
  if (!['', '0', '1'].includes(pausedRaw)) issues.push('SEEDANCE_PAUSED');   // 멈추려고 쓴 값을 못 알아보면 멈춘 채로 알린다

  const config = {
    port: readNumber(env, 'PORT', { min: 1, max: 65535, fallback: 8080 }, issues),
    dataDir: path.resolve(given(env, 'SEEDANCE_DATA_DIR') || volumeMountPath || '/data'),
    allowEphemeral: given(env, 'SEEDANCE_ALLOW_EPHEMERAL') === '1',
    volumeMountPath,
    allowedOrigins: readOrigins(env, issues),
    authUrl: readAuthUrl(env, issues),
    cli: { command: findCli(env), prefixArgs: [], expectedVersion: given(env, 'SEEDANCE_HF_CLI_VERSION') },
    account,
    workspace: given(env, 'SEEDANCE_HF_WORKSPACE'),
    limits: {
      videos: readNumber(env, 'SEEDANCE_HF_DAILY_LIMIT', { min: 0, max: 10000, fallback: LIMITS.videos }, issues),
      seconds: readNumber(env, 'SEEDANCE_HF_DAILY_SECONDS', { min: 0, max: 1000000, fallback: LIMITS.seconds }, issues),
      boards: readNumber(env, 'SEEDANCE_HF_DAILY_BOARDS', { min: 0, max: 10000, fallback: LIMITS.boards }, issues),
      credits: readNumber(env, 'SEEDANCE_HF_DAILY_CREDITS', { min: 0.01, max: 1e9, fallback: null, integer: false }, issues),
      jobCredits: readNumber(env, 'SEEDANCE_HF_MAX_JOB_CREDITS', { min: 0.01, max: 1e9, fallback: null, integer: false }, issues),
    },
    createConcurrency: readNumber(env, 'SEEDANCE_CREATE_CONCURRENCY', { min: 1, max: 4, fallback: 2 }, issues),
    readConcurrency: 3,
    paused: pausedRaw !== '' && pausedRaw !== '0',
    drainSeconds: readDrainSeconds(env, issues),
    seedSecret,
    problems: issues.length ? ['config'] : [],
    configIssues: [...new Set(issues)],
    timing: { ...TIMING },
  };
  return deepFreeze(config);
}

// 시험용: 같은 모양, 안전한 기본값 (볼륨 없이 돌고, 통행증 확인 주소는 비어 있다 → 시험이 가짜 주소를 넣는다)
export function makeConfig(overrides = {}) {
  if (!overrides.dataDir) throw new TypeError('makeConfig: dataDir 가 필요합니다');
  const config = {
    port: 0,
    allowEphemeral: true,
    volumeMountPath: '',
    authUrl: '',
    account: 'maker-team@example.com',
    workspace: '',
    createConcurrency: 2,
    readConcurrency: 3,
    paused: false,
    drainSeconds: 20,
    seedSecret: '',
    configIssues: [],
    ...overrides,
    dataDir: path.resolve(String(overrides.dataDir)),
    allowedOrigins: [...(overrides.allowedOrigins || [DEFAULT_ORIGIN])],
    cli: { command: '', expectedVersion: '', ...overrides.cli, prefixArgs: [...((overrides.cli && overrides.cli.prefixArgs) || [])] },
    limits: { ...LIMITS, ...overrides.limits },
    problems: [...(overrides.problems || [])],
    timing: { ...TIMING, ...overrides.timing },
  };
  config.account = String(config.account || '').trim().toLowerCase();
  return deepFreeze(config);
}
