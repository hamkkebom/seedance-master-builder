// 통행증 확인 — 메이커 로그인이 진짜인지 「발급한 곳」(Supabase 함수의 /session)에 묻는다.
//   mk1.<만료 ms>.<서명>                  공용 비밀번호 통행증 — 「맞다」를 잠깐 기억한다
//   mk2.<사용자>.<세대>.<만료 ms>.<서명>  사람의 통행증 — 기억하지 않고 요청마다 묻는다 (중지 · 크레딧 · 한도를 바꾸면 다음 요청부터 듣게)
// 이 서버는 비밀번호도 서명 열쇠도 모른다. 그래서
//   · 「맞다」는 답은 정해진 모양(200 · ok:true · app · expiresAt 일치)일 때만 믿는다
//   · 「틀리다」는 답도 정해진 모양(401 · ok:false · reason:'invalid')일 때만 믿는다. 그 밖은 전부 「확인 못 함」(기억하지 않는다)
//   · 믿기 전에 발급한 곳을 시험한다: 가짜 통행증 둘을 거절하지 않으면(비밀 값이 빠진 설정) 아무 통행증도 받지 않는다
//   · 통행증 자체는 저장하지도 로그에 남기지도 않는다 (sha256 으로만 기억)
import { createHash, createHmac, randomBytes } from 'node:crypto';

const SHAPE = /^mk1\.(\d{10,16})\.([0-9a-f]{64})$/;
const SHAPE_USER = /^mk2\.(\d{1,15})\.\d{1,9}\.(\d{10,16})\.[0-9a-f]{64}$/;
const ACCOUNT_TAG = /^[0-9a-f]{16}$/;
const MAX_AHEAD_MS = 12 * 3_600_000 + 5 * 60_000;   // 12시간짜리 통행증 — 이보다 먼 만료 시각은 진짜일 수 없다
const CLIENT_BUDGET = 10;                           // 처음 보는 통행증 확인: 접속한 곳마다 1분에 10번 (「맞다」를 받은 것은 돌려준다)
const BUDGET_WINDOW_MS = 60_000;
const MAX_VALID = 500, MAX_INVALID = 2000, MAX_CLIENTS = 5000;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// 발급한 곳이 준 사용자 → 우리가 쓰는 모양. 하나라도 이상하면 null (권한을 짐작하지 않는다)
function readUser(v, id) {
  const limit = (x) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
  if (!v || typeof v !== 'object' || String(v.id) !== id || typeof v.login !== 'string' || !['master', 'staff', 'trainee'].includes(v.role)) return null;
  const tags = (list) => Array.isArray(list) && list.every((tag) => typeof tag === 'string' && ACCOUNT_TAG.test(tag));
  const only = v.onlyAccounts === undefined ? [] : v.onlyAccounts;   // 마스터가 정해 준 계정 (예전 중계 서버에는 없다)
  if (!tags(v.accounts) || !tags(only)) return null;
  if (!limit(v.dailyCredits) || !limit(v.monthlyCredits)) return null;
  const extra = v.extraCredits === undefined ? 0 : v.extraCredits;   // 이번 달에만 더 주는 크레딧 (예전 중계 서버에는 없다)
  if (extra === null || !limit(extra)) return null;
  return Object.freeze({
    id, login: v.login, admin: v.role === 'master', accounts: Object.freeze([...v.accounts]), allAccounts: v.allAccounts === true, onlyAccounts: Object.freeze([...only]),
    dailyCredits: v.dailyCredits, monthlyCredits: v.monthlyCredits, extraCredits: extra,
  });
}

function keep(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);   // 오래된 것부터
}

export function createAuth({ authUrl, fetchImpl = globalThis.fetch, now = Date.now, log, timing = {} }) {
  const t = { issuerTimeoutMs: 4500, authFreshMs: 600_000, authStaleMs: 3_600_000, authNegativeMs: 60_000, selfTestEveryMs: 21_600_000, ...timing };
  const sessionUrl = authUrl ? `${String(authUrl).replace(/\/+$/, '')}/session` : '';
  const salt = randomBytes(16);
  const valid = new Map();     // 열쇠 → { exp, okAt }
  const invalid = new Map();   // 열쇠 → 이 시각까지 「틀림」으로 본다
  const flights = new Map();   // 열쇠 → 진행 중인 확인 (같은 통행증은 동시에 한 번만 묻는다)
  const clients = new Map();   // 접속한 곳(해시) → { start, count }
  const self = { state: 'pending', okAt: 0, triedAt: 0, flight: null };   // pending | ok | unsafe
  let lastIssuerOkAt = 0;
  const met = new Map();       // 사람의 통행증 가운데 「맞다」를 받은 적이 있는 것 (예산을 쓰지 않게 — 믿는 데에는 쓰지 않는다)
  let teamLogin = true;        // 공용 비밀번호 로그인이 켜져 있다고 마지막으로 들었는가

  // 공용 비밀번호를 껐다 → 기억해 둔 공용 통행증을 바로 버린다 (다시 물으면 발급한 곳이 거절한다)
  function noteTeamLogin(body) {
    if (typeof body.teamLogin !== 'boolean') return;
    teamLogin = body.teamLogin;
    if (!teamLogin) valid.clear();
  }

  // 발급한 곳에 한 번 묻는다 → { status, body } 또는 { reason } (닿지 못함)
  async function ask(token) {
    if (!sessionUrl) return { reason: 'no_url' };
    const ctrl = new AbortController();
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => { ctrl.abort(); resolve(null); }, t.issuerTimeoutMs); timer.unref(); });
    try {
      const res = await Promise.race([
        fetchImpl(sessionUrl, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, redirect: 'error', signal: ctrl.signal }),
        late,
      ]);
      if (!res) return { reason: 'timeout' };
      const text = await Promise.race([res.text(), late]);
      if (text === null) return { reason: 'timeout' };
      let body = null;
      try { body = JSON.parse(text); } catch { body = null; }   // JSON 이 아닌 답 = 표식 없는 답
      return { status: res.status, body: body && typeof body === 'object' ? body : null };
    } catch {
      return { reason: ctrl.signal.aborted ? 'timeout' : 'network' };   // 연결 실패 · 다른 주소로 넘기기 등
    } finally {
      clearTimeout(timer);
    }
  }

  const refused = (a) => a.status === 401 && !!a.body && a.body.ok === false && a.body.reason === 'invalid';

  // 믿을 수 없는 답에 붙이는 이름 (로그용 — 관리자가 무엇을 고칠지 알 수 있게)
  function reasonOf(a) {
    if (a.status === 404) return 'route_missing';                                                     // 함수가 아직 새 버전이 아니다
    if (a.status === 503 && a.body && a.body.reason === 'not_configured') return 'issuer_not_configured';   // 발급처에 비밀 값이 없다
    if (a.status >= 500) return 'issuer_error';
    if (a.status === 200) return 'bad_answer';
    return a.status === 401 ? 'unmarked_401' : `status_${a.status}`;
  }

  // → 'valid' · 'invalid' · 'unavailable'. 사람의 통행증이면 userId 를 주고, 맞을 때는 사용자 정보를 돌려받는다
  async function verify(token, exp, userId = '') {
    const a = await ask(token);
    if (!a.reason) {
      if (a.status === 200 && a.body && a.body.ok === true && a.body.app === 'seedance-maker' && a.body.expiresAt === exp) {
        const user = userId ? readUser(a.body.user, userId) : null;
        if (!userId || user) {
          lastIssuerOkAt = now();
          noteTeamLogin(a.body);
          return userId ? user : 'valid';
        }
      }
      if (refused(a)) { lastIssuerOkAt = now(); return 'invalid'; }
    }
    log.warn('pass check unavailable', { reason: a.reason || reasonOf(a) });
    return 'unavailable';
  }

  /* ---------- 발급한 곳 시험 ---------- */
  const selfTestFresh = () => self.state === 'ok' && now() - self.okAt < t.selfTestEveryMs;

  async function runSelfTest() {
    const exp = now() + 3_600_000;
    const emptyKey = createHash('sha256').update('seedance-maker||').digest();   // 비밀 값이 둘 다 빈 발급처의 열쇠
    const forged = [
      `mk1.${exp}.${randomBytes(32).toString('hex')}`,
      `mk1.${exp}.${createHmac('sha256', emptyKey).update(String(exp)).digest('hex')}`,
    ];
    const answers = await Promise.all(forged.map(async (token) => {
      const a = await ask(token);
      if (a.reason) return 'unknown';
      if (a.status === 200) return 'accepted';
      return refused(a) ? 'refused' : 'unknown';
    }));
    self.triedAt = now();
    if (answers.includes('accepted')) {
      if (self.state !== 'unsafe') log.error('pass issuer accepts forged passes');
      self.state = 'unsafe';
    } else if (answers.every((x) => x === 'refused')) {
      if (self.state === 'unsafe') log.info('pass issuer refuses forged passes again');
      self.state = 'ok';
      self.okAt = now();
    } else if (self.state !== 'unsafe') {
      self.state = 'pending';   // 닿지 못함 → 아직 믿지 않는다
      log.warn('pass issuer self-test undecided');
    }
    return self.state;
  }

  function ensureSelfTest() {
    if (selfTestFresh()) return Promise.resolve('ok');
    if (!self.flight) {
      self.flight = runSelfTest()
        .catch((e) => { log.error('pass issuer self-test failed', { reason: e && e.name }); return self.state === 'ok' ? 'pending' : self.state; })
        .finally(() => { self.flight = null; });
    }
    return self.flight;
  }

  /* ---------- 통행증 하나 확인 ---------- */
  async function settle(key, token, exp) {
    const test = selfTestFresh() ? null : ensureSelfTest();   // 필요하면 같이 돌린다 (기다림은 한 번 분량)
    const verdict = await verify(token, exp);
    const trust = test ? await test : 'ok';
    if (trust === 'unsafe') return 'unsafe';   // 가짜를 받아 주는 발급처의 답은 「틀림」 · 「확인 못 함」이어도 믿지 않는다
    if (verdict === 'invalid') {
      valid.delete(key);
      keep(invalid, key, now() + t.authNegativeMs, MAX_INVALID);
      return 'invalid';
    }
    if (verdict !== 'valid') return 'unavailable';
    if (trust !== 'ok') return 'unavailable';
    keep(valid, key, { exp, okAt: now() }, MAX_VALID);
    return 'valid';
  }

  // 사람의 통행증: 늘 지금 묻는다 → { state, exp?, who?, user? }
  async function settleUser(key, token, exp, userId) {
    const test = selfTestFresh() ? null : ensureSelfTest();
    const verdict = await verify(token, exp, userId);
    const trust = test ? await test : 'ok';
    if (trust === 'unsafe') return { state: 'unsafe' };
    if (verdict === 'invalid') {   // 중지 · 비밀번호 바꿈 → 이 통행증은 다시 살아나지 않는다
      met.delete(key);
      keep(invalid, key, now() + t.authNegativeMs, MAX_INVALID);
      return { state: 'invalid' };
    }
    if (verdict === 'unavailable' || trust !== 'ok') return { state: 'unavailable' };
    if (exp <= now()) return { state: 'expired' };
    keep(met, key, true, MAX_VALID);
    return { state: 'ok', exp, who: `u${userId}`, user: verdict };
  }

  function remote(key, token, exp) {
    let flight = flights.get(key);
    if (!flight) {
      flight = settle(key, token, exp).finally(() => { flights.delete(key); });
      flights.set(key, flight);
    }
    return flight;
  }

  // 처음 보는 통행증으로 발급처를 두드리는 횟수를 접속한 곳마다 묶는다 (전체 상한은 두지 않는다 — 남을 잠그는 지렛대가 된다)
  //   → { id(가린 이름 16자리), release(넘었으면 null), refused(이 1분 동안 막힌 수) }
  //   release(): 「맞다」를 받은 확인이 쓴 한 번을 돌려준다 — 한 사무실 주소 뒤의 팀원들이 다시 켠 서버에 한꺼번에 들어와도
  //   막히지 않게. 예산은 틀린 · 확인 못 한 통행증으로 두드리는 것만 센다. 그사이 1분이 바뀌었으면(새 묶음) 돌려주지 않는다
  function spend(ip) {
    const id = createHash('sha256').update(salt).update(String(ip || 'unknown')).digest('hex').slice(0, 16);
    let bucket = clients.get(id);
    if (!bucket || now() - bucket.start >= BUDGET_WINDOW_MS) bucket = { start: now(), count: 0, refused: 0 };
    keep(clients, id, bucket, MAX_CLIENTS);
    if (bucket.count >= CLIENT_BUDGET) {
      bucket.refused += 1;
      return { id, release: null, refused: bucket.refused };
    }
    bucket.count += 1;
    const release = () => { if (clients.get(id) === bucket && bucket.count > 0) bucket.count -= 1; };
    return { id, release, refused: bucket.refused };
  }

  // 만들기를 띄우기 직전에 (check 를 지난 통행증을) 기억을 쓰지 않고 다시 묻는다. 사람의 통행증은 중지 · 크레딧 · 한도를,
  // 공용 통행증은 아직 켜져 있는지를 본다 — 공용 비밀번호를 끈 뒤에는 줄에 서 있던 것도 띄우지 않게.
  // 공용 통행증은 확인하지 못하면 예전처럼 기억한 답을 따른다 (Supabase 가 잠깐 안 된다고 만들기를 막지 않는다)
  async function recheck(token) {
    const person = SHAPE_USER.exec(token);
    if (person) return settleUser(sha256(token), token, Number(person[2]), person[1]);
    const exp = Number(SHAPE.exec(token)[1]);
    if (!teamLogin) return { state: 'invalid' };   // 꺼졌다고 이미 들었다
    const verdict = await remote(sha256(token), token, exp);
    if (exp <= now()) return { state: 'expired' };
    return { state: verdict === 'invalid' || verdict === 'unsafe' ? verdict : 'ok' };
  }

  const accepted = (key, exp) => ({ state: 'ok', exp, who: key.slice(0, 8) });

  async function check(token, ip) {
    const person = typeof token === 'string' ? SHAPE_USER.exec(token) : null;
    const m = !person && typeof token === 'string' ? SHAPE.exec(token) : null;
    if (!m && !person) return { state: 'missing' };   // 모양이 아니면 어디에도 보내지 않는다
    const exp = Number(person ? person[2] : m[1]);
    if (exp <= now()) return { state: 'expired' };
    if (exp > now() + MAX_AHEAD_MS) return { state: 'invalid' };
    const key = sha256(token);

    if (self.state === 'unsafe') {
      // 발급처가 가짜를 받아 주는 동안은 기억해 둔 통행증도 받지 않는다. 1분에 한 번만 다시 시험한다
      if (now() - self.triedAt < t.authNegativeMs) return { state: 'unsafe' };
      const again = await ensureSelfTest();
      if (again !== 'ok') return { state: again === 'unsafe' ? 'unsafe' : 'unavailable' };
    }

    const until = invalid.get(key);
    if (until !== undefined) {
      if (now() < until) return { state: 'invalid' };
      invalid.delete(key);
    }

    if (person) {
      if (met.has(key)) return settleUser(key, token, exp, person[1]);
      // 처음 보는 통행증: 같은 것은 한 번만 묻고, 접속한 곳마다 예산을 쓴다 (공용 통행증과 같은 규칙)
      let flight = flights.get(key);
      if (!flight) {
        const spent = spend(ip);
        if (!spent.release) {
          if (spent.refused === 1) log.warn('pass check unavailable', { reason: 'client_budget', client: spent.id });
          return { state: 'unavailable' };
        }
        flight = settleUser(key, token, exp, person[1])
          .then((pass) => { if (pass.state === 'ok') spent.release(); return pass; })
          .finally(() => { flights.delete(key); });
        flights.set(key, flight);
      }
      return flight;
    }

    const hit = teamLogin ? valid.get(key) : undefined;
    let release = null;   // 이 확인이 예산을 썼을 때만 — 같은 통행증의 확인에 함께 기다리거나 60분 다시 확인은 쓰지도 돌려주지도 않는다
    if (hit) {
      const age = now() - hit.okAt;
      if (age < t.authFreshMs) return accepted(key, exp);
      if (age < t.authStaleMs) {
        // 10분~60분: 바로 받고, 뒤에서 한 번 다시 묻는다 (틀림이면 지우고, 확인 못 하면 그대로 둔다)
        remote(key, token, exp).catch((e) => log.error('pass recheck failed', { reason: e && e.name }));
        return accepted(key, exp);
      }
    } else if (!flights.has(key)) {
      const spent = spend(ip);
      if (!spent.release) {
        // 1분에 한 줄만 (같은 곳이 계속 두드려도 로그를 채우지 않는다). 손님은 가린 이름으로만
        if (spent.refused === 1) log.warn('pass check unavailable', { reason: 'client_budget', client: spent.id });
        return { state: 'unavailable' };
      }
      release = spent.release;
    }

    const verdict = await remote(key, token, exp);   // 처음 보거나 60분이 지난 통행증은 답을 기다린다
    if (verdict === 'valid' && release) release();   // 아래에서 expired 로 답해도 「맞다」였으니 돌려준다
    if (verdict !== 'valid') return { state: verdict };
    if (exp <= now()) return { state: 'expired' };   // 기다리는 사이에 만료
    return accepted(key, exp);
  }

  const status = () => ({
    selfTest: self.state,
    lastSelfTestAt: self.triedAt || null,
    lastIssuerOkAt: lastIssuerOkAt || null,
  });

  return { check, recheck, status };
}
