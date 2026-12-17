// 사람별 계정 — 로그인 · 통행증(mk2) · 마스터의 사용자 관리 (2026-12-16 · 17 사용자 결정)
//
//   POST /login            { id(이름), password?, newPassword? } → { token, expiresAt, gemini, user } | { mustChange: true, name, signup? } (비밀번호를 정할 차례 → newPassword 를 붙여 다시. signup = 처음 보는 이름이라 정하면 가입된다)
//   GET  /login/options    → { teamLogin, signup }
//   GET  /users/list       (마스터의 통행증. 아래도 모두) → { users, teamLogin, signup, resetAt }
//   POST /users/add        { name, role?, dailyCredits?, monthlyCredits?(없으면 0), extraCredits?, onlyAccounts? }   onlyAccounts = 쓸 힉스필드 계정의 꼬리표 (비면 모든 계정) → { user }   role = staff(관리팀) | trainee(교육생)
//   POST /users/update     { id(번호), name?, role?, active?, dailyCredits?, monthlyCredits?, extraCredits?, onlyAccounts? } → { user }
//   POST /users/reset      { id(번호) } → { user }
//   POST /users/team-login { enabled } → { teamLogin }
//   POST /users/signup     { enabled } → { signup }
//
// 사람은 셋으로 나눈다 (2026-12-17 사용자 결정)
//   · master 마스터: 사람을 관리하는 한 사람. 웹으로는 아무도 만들거나 올리거나 내리거나 중지할 수 없다 — 데이터베이스에서만 만든다 (README 5-2)
//   · staff 관리팀 · trainee 교육생: 둘 다 일반 사용자. 할 수 있는 일은 같고, 어느 팀인지만 다르다
//
// 비밀번호 정하기 (2026-12-17 사용자 결정)
//   · 로그인 아이디 = 마스터가 정해 준 이름(한글). 새로 더했거나 초기화한 사람은 비밀번호가 비어 있고(pass = ''),
//     처음 이름으로 들어온 사람이 그 자리에서 비밀번호를 정한다. 7일 안에 정하지 않으면 닫히고, 마스터가 다시 초기화해야 열린다
//   · 이름만 알면 먼저 정할 수 있다는 뜻이라, 마스터는 이름만으로 열리지 않는다 — 처음(초기화한 뒤)에는 MAKER_ADMIN_PASSWORD 를 함께 넣어야 정할 수 있다
//
// 이름으로 바로 가입 (2026-12-17 사용자 결정)
//   · 처음 보는 이름이면 그 자리에서 비밀번호를 정하고 교육생으로 가입한다. 마스터가 미리 더해 두지 않아도 된다
//   · 주소를 아는 사람은 누구나 가입할 수 있으므로 크레딧 0 에서 시작한다. 마스터가 크레딧을 넣어 준 뒤에만 크레딧이 드는 것을 쓴다 (maySpend)
//   · 한 곳 · 전체의 하루 가입 수를 막아 두고, 마스터가 설정에서 끌 수 있다
//
// 크레딧 (2026-12-17 사용자 결정 — 쓸 힉스필드 계정은 정하지 않으면 모든 계정이고, 마스터가 정해 준 사람만 그 계정으로 막는다)
//   · 한 달에 쓸 수 있는 양 = 한 달 크레딧 + 이번 달 추가. 추가는 준 달에만 듣고, 둘 다 한국 시각 매달 1일 0시에 새로 시작한다
//   · 한 달 크레딧이 null 이면 제한 없음. 얼마나 썼는지는 영상 서버가 센다
//
// 지키는 것
//   · 통행증 = mk2.<사용자 번호>.<세대>.<만료 ms>.<서명>. 서명이 맞아도 매번 DB 의 지금 상태(중지 · 세대)를 본다 → 바뀐 것이 바로 듣는다
//   · 비밀번호는 소금 + PBKDF2 해시만 남긴다. 로그 · 기록에는 적지 않는다
//   · 가입을 꺼 두면 없는 이름과 틀린 비밀번호는 같은 답 · 같은 계산량이다 (켜져 있으면 처음 보는 이름인지는 알 수밖에 없다)
//
// 이 파일은 Deno(Supabase)와 Node(시험) 둘 다에서 돈다 — 바깥 모듈을 불러오지 않고, 지울 수 있는 타입 표기만 쓴다

export const HASH_ROUNDS = 600_000;
const SESSION_MS = 12 * 3600_000;
const LOCK_MIN = 15;
const TEMP_DAYS = 7;   // 첫 비밀번호를 정할 수 있는 기한
const MAX_FAIL_PAIR = 5;        // 한 곳에서 한 이름
const MAX_FAIL_CLIENT = 20;     // 한 곳에서 모든 이름 (사무실 하나가 주소 하나를 함께 쓴다)
const MAX_FAIL_LOGIN = 20;      // 여러 곳에서 한 이름 → 잠그지 않고 늦춘다 (잠그면 남이 그 사람을 못 들어오게 만들 수 있다)
const SLOWDOWN_MS = 3000;
const MAX_SIGNUP_CLIENT = 40;   // 하루에 한 곳에서 가입할 수 있는 수 (교육장 하나가 주소 하나를 함께 쓴다)
const MAX_SIGNUP_ALL = 200;     // 하루에 모두 합쳐
const RESERVED = /마스터|관리자|운영자|^(?:master|admin)/;   // 숫자 · 기호를 뺀 이름으로 본다 (「마스터1」 · 「admin_」). 다른 사람이 마스터인 척하지 못하게
const MAX_BODY = 8 * 1024;
const LOGIN_RE = /^[a-z0-9가-힣][a-z0-9가-힣._-]{1,31}$/;
const PASS2_RE = /^mk2\.(\d{1,15})\.(\d{1,9})\.(\d{10,16})\.([0-9a-f]{64})$/;

const NO_STORE = { 'Cache-Control': 'no-store' };

const utf8 = new TextEncoder();
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from((text.match(/../g) || []).map((h) => parseInt(h, 16)));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const bearerOf = (req: Request) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');

export const cleanLogin = (v: unknown) => (typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, '').toLowerCase() : '');

async function derive(password: string, salt: Uint8Array, rounds: number) {
  const key = await crypto.subtle.importKey('raw', utf8.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as any, iterations: rounds }, key, 256));
}
export async function hashPassword(password: string, rounds = HASH_ROUNDS) {
  const salt = random(16);
  return `pbkdf2-sha256$${rounds}$${hex(salt)}$${hex(await derive(password, salt, rounds))}`;
}
export async function checkPassword(password: string, stored: string) {
  const m = /^pbkdf2-sha256\$(\d{1,8})\$([0-9a-f]{32})\$([0-9a-f]{64})$/.exec(stored || '');
  if (!m) return false;
  const got = await derive(password, unhex(m[2]), Number(m[1])), want = unhex(m[3]);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

type Deps = {
  db: () => any;
  json: (req: Request, status: number, body: unknown, extra?: Record<string, string>) => Response;
  env: (name: string) => string;
  clientId: (req: Request) => Promise<string>;
  sign: (text: string) => Promise<string>;            // 통행증 서명 (hex 64자)
  sameText: (a: string, b: string) => boolean;
  teamTokenExp: (token: string) => Promise<number>;   // 공용 비밀번호 통행증(mk1)이면 만료 시각, 아니면 0 (서명 · 만료만 본다)
  rootCheck: (req: Request) => Promise<Response | null>;   // MAKER_ADMIN_PASSWORD 확인 — 맞으면 null. convo.ts 의 확인과 잠금(여러 곳에서 나눠 틀려도 모두 합쳐 잠근다)을 같이 쓴다
  rounds?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type MakerUser = {
  id: string; login: string; name: string; role: string;
  accounts: string[]; allAccounts: boolean;   // 크레딧이 있을 때만: 정해 준 계정이 있으면 accounts, 없으면 allAccounts
  onlyAccounts: string[];                     // 마스터가 정해 준 계정 — 크레딧이 0 이어도 준다 (전에 만든 것을 볼 때도 그 계정만 보게)
  dailyCredits: number | null; monthlyCredits: number | null; extraCredits: number;   // extraCredits = 이번 달에 듣는 것만
};
// teamLogin = 공용 비밀번호 로그인이 지금 켜져 있는가
export type Pass = { exp: number; user: MakerUser | null; teamLogin: boolean };

// 크레딧이 드는 것을 써도 되나 — 이번 달 크레딧이 조금이라도 있는 사람 (다 썼는지는 영상 서버가 본다). 공용 로그인(user 없음)은 예전처럼
export const maySpend = (user: Pick<MakerUser, 'monthlyCredits' | 'extraCredits'> | null) => !user || user.monthlyCredits === null || user.monthlyCredits + user.extraCredits > 0;

// 한국 시각의 달 「2026-12」 와 다음 달 1일 0시
const kstMonth = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);
const nextReset = () => { const [y, m] = kstMonth().split('-').map(Number); return Date.UTC(y, m, 1) - 9 * 3600_000; };

class Refusal extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const limitOf = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const onlyOf = (r: any): string[] => (Array.isArray(r.accounts) ? r.accounts.map(String) : []);
const publicUser = (r: any): MakerUser => {
  const credits = { dailyCredits: limitOf(r.daily_credits), monthlyCredits: limitOf(r.monthly_credits), extraCredits: r.extra_month === kstMonth() ? Number(r.extra_credits) || 0 : 0 };
  const only = onlyOf(r);
  return { id: String(r.id), login: r.login, name: r.name, role: r.role, accounts: maySpend(credits) ? only : [], allAccounts: maySpend(credits) && !only.length, onlyAccounts: only, ...credits };
};
// 비밀번호: set(정함) · waiting(첫 로그인을 기다림) · expired(기한 지남 — 초기화해야 한다)
const overdue = (r: any) => !!r.temp_until && new Date(r.temp_until).getTime() <= Date.now();
const passState = (r: any) => (!r.must_change ? 'set' : overdue(r) ? 'expired' : 'waiting');
const adminView = (r: any) => ({
  ...publicUser(r), active: !!r.active, password: passState(r), selfSignup: r.self_signup === true,
  createdAt: r.created_at ? new Date(r.created_at).getTime() : null, lastLoginAt: r.last_login_at ? new Date(r.last_login_at).getTime() : null,
});

// 표가 아직 없다(마이그레이션 전) → 사람별 계정이 없는 예전 서버처럼 움직인다. 다른 DB 오류는 그대로 던진다
const noColumn = (e: unknown) => !!e && typeof e === 'object' && (e as any).code === '42703';
const noTable = (e: unknown) => !!e && typeof e === 'object' && ((e as any).code === '42P01' || (e as any).code === '3F000');

/* ---------- 마스터가 보낸 값 검사 ---------- */
// 이름이 곧 로그인 아이디다 → { name: 보이는 이름, login: 견줄 때 쓰는 꼴(빈칸 없이 소문자로) }
function readName(v: unknown) {
  const login = cleanLogin(v);
  if (!LOGIN_RE.test(login)) throw new Refusal(400, '이름은 2~32자의 한글·영문·숫자로 써 주세요.');
  return { name: (v as string).normalize('NFC').replace(/\s+/g, ''), login };
}
const TAKEN = '이미 있는 이름이에요. 이름이 같은 사람은 「김민수2」처럼 다르게 써 주세요.';
function readRole(v: unknown) {
  if (v !== 'staff' && v !== 'trainee') throw new Refusal(400, '팀은 관리팀이나 교육생으로 골라 주세요.');
  return v;
}
function readLimit(v: unknown) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 10_000_000) throw new Refusal(400, '크레딧은 0 이상의 숫자로 써 주세요 (비우면 제한 없음).');
  return Math.round(v * 100) / 100;
}
function readUserId(v: unknown) {
  if (!/^\d{1,15}$/.test(String(v ?? ''))) throw new Refusal(400, '사용자 번호가 올바르지 않아요.');
  return String(v);
}

export function makeUsers(deps: Deps) {
  const { db, json } = deps;
  const rounds = deps.rounds || HASH_ROUNDS;
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const dummy = `pbkdf2-sha256$${rounds}$${hex(random(16))}$${hex(random(32))}`;   // 없는 이름일 때 견줄 것 — 맞을 수 없다

  const no = (req: Request, status: number, error: string, more: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    json(req, status, { error, ...more }, { ...NO_STORE, ...headers });
  const configured = () => !!(deps.env('MAKER_PASSWORD') && deps.env('DEEPSEEK_API_KEY'));   // 서명 열쇠의 재료 — 비면 누구나 열쇠를 계산한다

  async function readBody(req: Request): Promise<Record<string, unknown>> {
    const raw = await req.text();
    if (raw.length > MAX_BODY) throw new Refusal(413, '요청이 너무 커요.');
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw new Refusal(400, '요청 본문이 JSON이 아니에요.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Refusal(400, '요청 모양이 맞지 않아요.');
    return body as Record<string, unknown>;
  }

  // 새 비밀번호가 쓸 만한가 → 안 되면 까닭
  function weak(password: string, login: string) {
    if (password.length < 8) return '새 비밀번호는 8자 이상으로 정해 주세요.';
    if (password.length > 128) return '새 비밀번호가 너무 길어요 (128자까지).';
    if (cleanLogin(password) === login) return '이름과 다른 비밀번호로 정해 주세요.';
    if (/^(.)\1+$/.test(password)) return '같은 글자만 되풀이한 비밀번호는 쓸 수 없어요.';
    // 공용 · 관리자 비밀번호와 같은지는 견주지 않는다 — 「같아서 안 돼요」가 그 값을 맞혀 보는 길이 된다 (잠금도 걸리지 않는다)
    return '';
  }

  let teamLoginSeen: { on: boolean; at: number } | null = null;   // 마지막으로 읽은 값 — DB 가 잠깐 안 될 때 5분까지만 쓴다 (공용 로그인의 AI 호출까지 같이 멈추지 않게)
  async function teamLoginOn(): Promise<boolean> {
    try {
      const [row] = await db()`select team_login from maker.user_settings where id = 1`;
      teamLoginSeen = { on: !row || row.team_login !== false, at: Date.now() };
      return teamLoginSeen.on;
    } catch (e) {
      if (noTable(e)) return true;
      if (teamLoginSeen && Date.now() - teamLoginSeen.at < 300_000) return teamLoginSeen.on;
      throw e;
    }
  }

  // 이름으로 바로 가입이 켜져 있나. 표나 칸이 아직 없으면 꺼진 것
  async function signupOn(): Promise<boolean> {
    try {
      const [row] = await db()`select signup from maker.user_settings where id = 1`;
      return !!row && row.signup === true;
    } catch (e) {
      if (noTable(e) || noColumn(e)) return false;
      throw e;
    }
  }

  /* ---------- 통행증 ---------- */
  async function issue(user: any) {
    const exp = Date.now() + SESSION_MS;
    return { token: `mk2.${user.id}.${user.ver}.${exp}.${await deps.sign(`mk2|${user.id}|${user.ver}|${exp}`)}`, expiresAt: exp };
  }

  // 통행증 → 누구인가. 못 쓰는 것이면 null. 사람의 통행증은 매번 DB 의 지금 상태를 본다
  async function passOf(token: string | null): Promise<Pass | null> {
    if (!configured()) return null;
    const text = token || '';
    const m = PASS2_RE.exec(text);
    if (!m) {
      const exp = await deps.teamTokenExp(text);
      return exp && (await teamLoginOn()) ? { exp, user: null, teamLogin: true } : null;
    }
    const exp = Number(m[3]);
    if (exp < Date.now()) return null;
    if (!deps.sameText(m[4], await deps.sign(`mk2|${m[1]}|${m[2]}|${m[3]}`))) return null;
    let row;
    try {
      [row] = await db()`
        select *, (select team_login from maker.user_settings where id = 1) as team_login
        from maker.users where id = ${m[1]}::bigint`;
    } catch (e) {
      if (noTable(e)) return null;
      throw e;
    }
    if (!row || !row.active || row.must_change || Number(row.ver) !== Number(m[2])) return null;
    return { exp, user: publicUser(row), teamLogin: row.team_login !== false };
  }

  // 마스터가 처음 들어올 때만 쓴다
  async function rootState(req: Request, password: string): Promise<'ok' | 'no' | 'locked'> {
    if (!/^[\x21-\x7E]+$/.test(password)) return 'no';   // 머리말에 실을 수 없는 글자 — 맞을 수 없다
    const denied = await deps.rootCheck(new Request(req.url, { headers: { ...Object.fromEntries(req.headers), authorization: `Bearer ${password}` } }));
    return !denied ? 'ok' : denied.status === 429 ? 'locked' : 'no';
  }

  /* ---------- 가입 ---------- */
  // 처음 보는 이름: 비밀번호가 아직 없으면 정하게 하고, 있으면 만들고 바로 들인다
  async function signUp(req: Request, body: Record<string, unknown>, wanted: string, who: string, attempt: unknown) {
    const { name, login: loginId } = readName(body.id);
    if (RESERVED.test(loginId.replace(/[0-9._-]/g, ''))) throw new Refusal(400, '이 이름으로는 가입할 수 없어요. 본인 이름을 써 주세요.');
    const tooMany = async (t: any) => {
      const [{ here, all }] = await t`
        select count(*) filter (where client = ${`signup:${who}`})::int as here, count(*)::int as all
        from maker.login_attempts where client like 'signup:%' and at > now() - interval '1 day'`;
      if (here >= MAX_SIGNUP_CLIENT || all >= MAX_SIGNUP_ALL) throw new Refusal(429, '오늘은 가입한 사람이 너무 많아 더 받을 수 없어요. 마스터에게 이름을 더해 달라고 해 주세요.');
    };
    if (wanted) {
      const why = weak(wanted, loginId);
      if (why) throw new Refusal(400, why);
    }
    await tooMany(db());   // 비밀번호 계산을 하기 전에 거른다
    if (!wanted) {
      await db()`update maker.login_attempts set ok = true where id = ${attempt}`;
      return json(req, 200, { mustChange: true, signup: true, name }, NO_STORE);
    }
    const pass = await hashPassword(wanted, rounds);
    const row = await db().begin(async (t: any) => {
      await t`select pg_advisory_xact_lock(727276)`;   // 이름 바꾸기 · 더하기와 겹치지 않게, 그리고 동시에 보내 가입 수를 넘지 못하게
      await tooMany(t);
      const [made] = await t`
        insert into maker.users (login, name, pass, role, must_change, self_signup, monthly_credits)
        values (${loginId}, ${name}, ${pass}, 'trainee', false, true, 0)
        on conflict (login) do nothing returning *`;
      if (!made) throw new Refusal(409, '방금 다른 사람이 같은 이름으로 가입했어요. 「김민수2」처럼 다르게 써 주세요.');
      await t`insert into maker.login_attempts (client, ok) values (${`signup:${who}`}, true)`;
      await audit(t, null, 'signup', made.id, { login: loginId });
      return made;
    });
    await db()`update maker.login_attempts set ok = true where id = ${attempt}`;
    return await welcome(req, row);
  }
  async function welcome(req: Request, row: any) {
    await db()`update maker.users set last_login_at = now() where id = ${row.id}`;
    return json(req, 200, { ...(await issue(row)), gemini: !!deps.env('GEMINI_API_KEY'), user: publicUser(row) }, NO_STORE);
  }

  /* ---------- 로그인 ---------- */
  async function login(req: Request, body: Record<string, unknown>) {
    if (!configured()) return no(req, 503, '서버 설정이 아직 끝나지 않았습니다 (MAKER_PASSWORD·DEEPSEEK_API_KEY 비밀 값 필요).');
    const loginId = cleanLogin(body.id);
    const password = typeof body.password === 'string' ? body.password.slice(0, 256) : '';
    const wanted = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!loginId) return no(req, 400, '이름을 넣어 주세요.');
    const who = `user:${await deps.clientId(req)}`;
    const mark = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(`maker-login|${loginId}`)))).slice(0, 16);
    const pair = `${who}:${mark}`;
    // 먼저 「틀림」으로 적고 나서 확인한다 — 동시에 여러 번 보내도 잠금을 건너뛰지 못한다. 맞으면 그 줄을 「맞음」으로 바꾼다
    const gate = await db().begin(async (t: any) => {
      await t`select pg_advisory_xact_lock(727274)`;
      const [{ mine, here, spread }] = await t`
        select count(*) filter (where client = ${pair})::int as mine,
               count(*) filter (where client like ${`${who}:%`})::int as here,
               count(*) filter (where client like ${`user:%:${mark}`})::int as spread
        from maker.login_attempts
        where ok = false and at > now() - make_interval(mins => ${LOCK_MIN})`;
      if (mine >= MAX_FAIL_PAIR || here >= MAX_FAIL_CLIENT) return { locked: true, mine, spread, attempt: null };
      const [row] = await t`insert into maker.login_attempts (client, ok) values (${pair}, false) returning id`;
      await t`delete from maker.login_attempts where at < now() - interval '1 day'`;
      return { locked: false, mine, spread, attempt: row.id };
    });
    if (gate.locked) return no(req, 429, `비밀번호를 여러 번 틀려 ${LOCK_MIN}분 동안 잠겼습니다. 잠시 뒤 다시 시도하세요.`, {}, { 'Retry-After': String(LOCK_MIN * 60) });
    if (gate.spread >= MAX_FAIL_LOGIN) await sleep(SLOWDOWN_MS);

    const [user] = await db()`
      select * from maker.users where login = ${loginId}`;
    if (!user && await signupOn()) {
      try { return await signUp(req, body, wanted, who, gate.attempt); }
      catch (e) {
        if (!(e instanceof Refusal)) throw e;
        await db()`update maker.login_attempts set ok = true where id = ${gate.attempt}`;   // 이름 모양 · 약한 비밀번호 · 겹친 이름은 「틀림」이 아니다
        return no(req, e.status, e.message);
      }
    }
    // 새로 더했거나 초기화한 사람: 비밀번호가 아직 없다 → 무엇을 넣었든 새 비밀번호를 정하게 한다
    const unset = !!user && user.active && user.pass === '' && user.must_change;
    const first = unset && user.role !== 'master';
    const root = unset && !first ? await rootState(req, password) : 'no';
    if (root === 'locked') return no(req, 429, '비밀번호를 여러 번 틀려 잠겼습니다. 15분~1시간 뒤에 다시 시도하세요.', {}, { 'Retry-After': '900' });
    const ok = first || root === 'ok' || await checkPassword(password, user && user.pass ? user.pass : dummy);   // 없는 이름도 같은 만큼 계산한다
    if (!user || !ok) {
      if (!password) return no(req, 401, '비밀번호를 넣어 주세요. 이름만으로는 처음이거나 초기화한 사람만 들어올 수 있어요.', { code: 'need_password' });
      const left = Math.max(0, MAX_FAIL_PAIR - gate.mine - 1);
      return no(req, 401, left ? `이름이나 비밀번호가 맞지 않습니다 (${left}번 더 틀리면 잠시 잠깁니다).` : '이름이나 비밀번호가 맞지 않습니다. 잠시 잠깁니다.');
    }
    await db()`update maker.login_attempts set ok = true where id = ${gate.attempt}`;
    if (!user.active) return no(req, 403, '중지된 계정이에요. 마스터에게 물어봐 주세요.', { code: 'stopped' });
    if (user.must_change && overdue(user)) {
      return no(req, 403, `비밀번호를 정할 수 있는 기한(${TEMP_DAYS}일)이 지났어요. 마스터에게 비밀번호 초기화를 부탁해 주세요.`, { code: 'temp_expired' });
    }

    let row = user;
    if (wanted) {
      const why = weak(wanted, loginId) || (!first && wanted.normalize('NFC') === password.normalize('NFC') ? '지금 비밀번호와 다른 비밀번호로 정해 주세요.' : '');
      if (why) return no(req, 400, why, { code: 'weak_password' });
      const pass = await hashPassword(wanted, rounds);
      // 그사이 마스터가 바꿨거나 다른 사람이 먼저 정했으면(세대가 다르면) 덮지 않는다
      [row] = await db()`
        update maker.users set pass = ${pass}, ver = ver + 1, must_change = false, updated_at = now()
        where id = ${user.id} and ver = ${user.ver} and active returning *`;
      if (!row) return no(req, 409, '그사이 계정이 바뀌었어요. 다시 로그인해 주세요.');
      if (unset) await audit(db(), String(user.id), 'first_password', user.id, {});   // 본인이 아닌 사람이 먼저 정했는지 나중에 볼 수 있게
    } else if (user.must_change) {
      return json(req, 200, { mustChange: true, name: user.name }, NO_STORE);
    }
    return await welcome(req, row);
  }

  async function options(req: Request) {
    return json(req, 200, { teamLogin: await teamLoginOn(), signup: await signupOn() }, NO_STORE);
  }

  /* ---------- 마스터 ---------- */
  const audit = (t: any, actor: string | null, action: string, target: unknown, detail: Record<string, unknown>) => t`
    insert into maker.admin_audit (actor, action, target, detail)
    values (${actor}::bigint, ${action}, ${target === null ? null : String(target)}::bigint, ${JSON.stringify(detail)}::text::jsonb)`;

  async function list(req: Request) {
    const rows = await db()`
      select * from maker.users order by active desc, login`;
    return json(req, 200, { users: rows.map(adminView), teamLogin: await teamLoginOn(), signup: await signupOn(), resetAt: nextReset() }, NO_STORE);
  }

  function readOnly(v: unknown) {
    if (!Array.isArray(v) || v.length > 20 || v.some((x) => typeof x !== 'string' || !/^[0-9a-f]{16}$/.test(x))) throw new Refusal(400, '쓸 힉스필드 계정이 올바르지 않아요.');
    return [...new Set(v as string[])];
  }
  // 예전 사용자 관리 화면은 계정 배정을 accounts 로 보내고, 빈 한도를 「못 만듦」으로 안다 → 그대로 받으면 제한 없음이 된다
  const refuseOldPage = (body: any) => { if (body.accounts !== undefined) throw new Refusal(409, '사용자 관리 화면이 예전 것이에요. 메이커를 새로고침한 뒤 다시 저장해 주세요.'); };

  async function add(req: Request, actor: MakerUser) {
    const body = await readBody(req);
    refuseOldPage(body);
    const { login: loginId, name } = readName(body.name);
    const role = body.role === undefined ? 'trainee' : readRole(body.role);
    const daily = readLimit(body.dailyCredits), monthly = body.monthlyCredits === undefined ? 0 : readLimit(body.monthlyCredits), extra = readLimit(body.extraCredits) || 0;
    const only = body.onlyAccounts === undefined ? [] : readOnly(body.onlyAccounts);
    return await db().begin(async (t: any) => {
      await t`select pg_advisory_xact_lock(727276)`;   // 같은 때 다른 사람의 이름을 이 이름으로 바꾸는 것과 겹치지 않게
      const [row] = await t`
        insert into maker.users (login, name, pass, role, daily_credits, monthly_credits, extra_credits, extra_month, accounts, temp_until)
        values (${loginId}, ${name}, '', ${role}, ${daily}::numeric, ${monthly}::numeric, ${extra}::numeric, ${kstMonth()}, string_to_array(${only.join(',')}::text, ','), now() + make_interval(days => ${TEMP_DAYS}))
        on conflict (login) do nothing returning *`;
      if (!row) throw new Refusal(409, TAKEN);
      await audit(t, actor.id, 'add', row.id, { login: loginId, role, dailyCredits: daily, monthlyCredits: monthly, extraCredits: extra, onlyAccounts: only });
      return json(req, 200, { user: adminView(row) }, NO_STORE);
    });
  }

  async function update(req: Request, actor: MakerUser) {
    const body = await readBody(req);
    refuseOldPage(body);
    const id = readUserId(body.id);
    const has = (key: string) => Object.hasOwn(body, key);
    const change: Record<string, unknown> = {};
    if (has('name')) change.name = readName(body.name).name;
    if (has('role')) change.role = readRole(body.role);
    if (has('active')) {
      if (typeof body.active !== 'boolean') throw new Refusal(400, '중지 값이 올바르지 않아요.');
      change.active = body.active;
    }
    if (has('dailyCredits')) change.dailyCredits = readLimit(body.dailyCredits);
    if (has('monthlyCredits')) change.monthlyCredits = readLimit(body.monthlyCredits);
    if (has('extraCredits')) change.extraCredits = readLimit(body.extraCredits) || 0;   // 이번 달 추가의 합 (더하는 값이 아니다 — 두 번 눌러도 두 배가 되지 않게)
    if (has('onlyAccounts')) change.onlyAccounts = readOnly(body.onlyAccounts);
    if (!Object.keys(change).length) throw new Refusal(400, '바꿀 것이 없어요.');
    return await db().begin(async (t: any) => {
      await t`select pg_advisory_xact_lock(727276)`;
      const [old] = await t`select * from maker.users where id = ${id}::bigint for update`;
      if (!old) throw new Refusal(404, '없는 사용자예요.');
      const next = {
        name: (change.name ?? old.name) as string, login: change.name ? cleanLogin(change.name) : old.login, role: change.role ?? old.role, active: change.active ?? old.active,
        daily: has('dailyCredits') ? change.dailyCredits : old.daily_credits,
        monthly: has('monthlyCredits') ? change.monthlyCredits : old.monthly_credits,
        extra: has('extraCredits') ? change.extraCredits : old.extra_credits, extraMonth: has('extraCredits') ? kstMonth() : old.extra_month,
        only: (change.onlyAccounts ?? onlyOf(old)) as string[],
      };
      if (old.role === 'master' && (next.role !== 'master' || !next.active)) throw new Refusal(409, '마스터는 중지하거나 다른 팀으로 바꿀 수 없어요.');
      if (next.login !== old.login) {
        const [other] = await t`select id from maker.users where login = ${next.login} and id <> ${id}::bigint`;
        if (other) throw new Refusal(409, TAKEN);
      }
      const bump = old.active && !next.active ? 1 : 0;   // 중지하면 이미 내준 통행증도 무효 — 다시 켜도 옛 통행증은 살아나지 않는다
      const [row] = await t`
        update maker.users set login = ${next.login}, name = ${next.name}, role = ${next.role}, active = ${next.active},
          daily_credits = ${next.daily}::numeric, monthly_credits = ${next.monthly}::numeric, extra_credits = ${next.extra}::numeric, extra_month = ${next.extraMonth},
          accounts = string_to_array(${next.only.join(',')}::text, ','),
          ver = ver + ${bump}::int, updated_at = now()
        where id = ${id}::bigint returning *`;
      await audit(t, actor.id, 'update', id, next.login !== old.login ? { ...change, oldLogin: old.login } : change);
      return json(req, 200, { user: adminView(row) }, NO_STORE);
    });
  }

  async function reset(req: Request, actor: MakerUser) {
    const body = await readBody(req);
    const id = readUserId(body.id);
    return await db().begin(async (t: any) => {
      // 비밀번호를 비운다 → 다음 로그인 때 본인이 정한다. 옛 통행증은 무효가 된다. 마스터는 이름만으로 열리지 않으니 기한이 없다
      const [row] = await t`
        update maker.users set pass = '', ver = ver + 1, must_change = true, updated_at = now(),
          temp_until = case when role = 'master' then null else now() + make_interval(days => ${TEMP_DAYS}) end
        where id = ${id}::bigint returning *`;
      if (!row) throw new Refusal(404, '없는 사용자예요.');
      await audit(t, actor.id, 'reset', id, {});
      return json(req, 200, { user: adminView(row) }, NO_STORE);
    });
  }

  async function teamLogin(req: Request, actor: MakerUser) {
    const body = await readBody(req);
    if (typeof body.enabled !== 'boolean') throw new Refusal(400, '켤지 끌지 정해 주세요.');
    const on = body.enabled;
    teamLoginSeen = null;   // 바꾸는 중 — 옛 값으로 들이지 않는다
    return await db().begin(async (t: any) => {
      await t`insert into maker.user_settings (id, team_login) values (1, ${on}) on conflict (id) do update set team_login = excluded.team_login`;
      await audit(t, actor.id, 'team_login', null, { enabled: on });
      return json(req, 200, { teamLogin: on }, NO_STORE);
    });
  }

  async function signup(req: Request, actor: MakerUser) {
    const body = await readBody(req);
    if (typeof body.enabled !== 'boolean') throw new Refusal(400, '켤지 끌지 정해 주세요.');
    const on = body.enabled;
    return await db().begin(async (t: any) => {
      await t`insert into maker.user_settings (id, signup) values (1, ${on}) on conflict (id) do update set signup = excluded.signup`;
      await audit(t, actor.id, 'signup_switch', null, { enabled: on });
      return json(req, 200, { signup: on }, NO_STORE);
    });
  }

  const ADMIN_ROUTES: Record<string, (req: Request, actor: MakerUser) => Promise<Response>> = {
    'GET list': list, 'POST add': add, 'POST update': update, 'POST reset': reset, 'POST team-login': teamLogin, 'POST signup': signup,
  };

  async function route(req: Request, rest: string): Promise<Response> {
    const name = `${req.method} ${rest}`;
    try {
      if (!Object.hasOwn(ADMIN_ROUTES, name)) return no(req, 404, '없는 경로입니다.');
      const pass = await passOf(bearerOf(req));
      if (!pass) return no(req, 401, '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.');
      if (!pass.user || pass.user.role !== 'master') return no(req, 403, '마스터만 할 수 있어요.', { code: 'admin_only' });
      return await ADMIN_ROUTES[name](req, pass.user);
    } catch (e) {
      if (e instanceof Refusal) return no(req, e.status, e.message);
      if (noColumn(e)) return no(req, 503, '데이터베이스에 새 칸이 아직 없어요. 마이그레이션을 먼저 적용해 주세요.');
      if (noTable(e)) return no(req, 503, '사람별 계정을 쓸 준비가 아직 안 됐어요 (데이터베이스 표가 없어요).');
      throw e;
    }
  }

  return { login, options, passOf, teamLoginOn, route };
}
