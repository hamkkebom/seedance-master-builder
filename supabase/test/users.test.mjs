// 사람별 계정(users.ts) 시험 — 진짜 DB · Supabase 에는 닿지 않는다
//   node --test supabase/test/
// 평소에는 메모리 가짜 DB 로 돈다. 진짜 Postgres 문법까지 보려면 PGlite 를 다른 폴더에 설치하고
//   MAKER_TEST_PGLITE=<그 폴더의 @electric-sql/pglite/dist/index.js> 를 주면 마이그레이션부터 진짜로 돌린다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkPassword, hashPassword, HASH_ROUNDS, makeUsers, maySpend } from '../functions/seedance-maker/users.ts';
import { makeConvo } from '../functions/seedance-maker/convo.ts';

const ROOT = 'root-password-for-test';
const FIRST = 'correct horse 1', NEXT = 'another horse 2';
const KEY = 'signing-key-for-test';

/* ---------- 가짜 DB: 쿼리 글로 무엇을 하는지 알아본다 ---------- */
function fakeDb() {
  const users = [], attempts = [], audit = [];
  const settings = { team_login: true, signup: true };
  const copy = (row) => (row ? [{ ...row }] : []);
  const days = (n) => new Date(Date.now() + n * 86_400_000);
  const num = (v) => (v === null ? null : String(v));   // 진짜 postgres.js 는 numeric 을 글자로 준다
  const split = (text) => (text ? text.split(',') : []);
  const add = (fields) => {
    if (users.some((u) => u.login === fields.login)) return [];
    const row = {
      id: users.length + 1, role: 'trainee', active: true, ver: 1, must_change: true, accounts: [], daily_credits: null, monthly_credits: '0', extra_credits: '0', extra_month: '',
      created_at: new Date(), last_login_at: null, ...fields,
    };
    users.push(row);
    return copy(row);
  };
  const sql = async (strings, ...v) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (sql.broken) throw Object.assign(new Error('db'), { code: sql.broken });
    const is = (head) => text.startsWith(head);
    if (is('select pg_advisory_xact_lock')) return [];
    if (is('select team_login from maker.user_settings')) return [{ ...settings }];
    if (is('select signup from maker.user_settings')) { if (sql.noSignup) throw Object.assign(new Error('column'), { code: '42703' }); return [{ signup: settings.signup }]; }
    if (is('insert into maker.user_settings (id, signup)')) { if (sql.noSignup) throw Object.assign(new Error('column'), { code: '42703' }); settings.signup = v[0]; return []; }
    if (is('select count(*) filter (where client = ?)::int as here, count(*)::int as all')) {
      const made = attempts.filter((a) => a.client.startsWith('signup:'));
      return [{ here: made.filter((a) => a.client === v[0]).length, all: made.length }];
    }
    if (is('insert into maker.users (login, name, pass, role, must_change, self_signup, monthly_credits)')) return add({ login: v[0], name: v[1], pass: v[2], must_change: false, self_signup: true });
    if (is('insert into maker.user_settings')) { settings.team_login = v[0]; return []; }
    if (is('select count(*) filter (where client = ?')) {
      const bad = attempts.filter((a) => !a.ok);
      const here = v[1].slice(0, -1), mark = v[2].slice('user:%'.length);
      return [{
        mine: bad.filter((a) => a.client === v[0]).length, here: bad.filter((a) => a.client.startsWith(here)).length,
        spread: bad.filter((a) => a.client.startsWith('user:') && a.client.endsWith(mark)).length,
      }];
    }
    if (is('insert into maker.login_attempts')) { attempts.push({ client: v[0], ok: text.includes('true') }); return [{ id: attempts.length }]; }
    if (is('update maker.login_attempts')) { attempts[v[0] - 1].ok = true; return []; }
    if (is('delete from maker.login_attempts')) return [];
    if (text.includes('from maker.users where id = ?::bigint for update')) return copy(users.find((u) => String(u.id) === v[0]));
    if (text.includes('from maker.users where id = ?')) return copy(users.find((u) => String(u.id) === v[0])).map((u) => ({ ...u, ...settings }));
    if (text.includes('from maker.users where login = ?') && !text.includes('id <> ?')) return copy(users.find((u) => u.login === v[0]));
    if (text.includes('from maker.users order by')) return users.map((u) => ({ ...u }));
    if (is('insert into maker.users (login, name, pass, role, monthly_credits) values')) { if (users.some((u) => u.role === 'master')) throw Object.assign(new Error('unique'), { code: '23505' }); return add({ login: v[0], name: v[1], pass: '', role: 'master', monthly_credits: null }); }
    if (is('insert into maker.users')) return add({ login: v[0], name: v[1], pass: '', role: v[2], daily_credits: num(v[3]), monthly_credits: num(v[4]), extra_credits: num(v[5]), extra_month: v[6], accounts: split(v[7]), temp_until: days(v[8]) });
    if (text.includes('from maker.users where login = ? and id <> ?')) return copy(users.find((u) => u.login === v[0] && String(u.id) !== v[1]));
    const row = users.find((u) => String(u.id) === String(text.includes('set pass = ?, ver = ver + 1, must_change = false') ? v[1] : v[v.length - 1]));
    if (is('update maker.users set pass = ?, ver = ver + 1, must_change = false')) {
      if (!row || row.ver !== v[2] || !row.active) return [];
      Object.assign(row, { pass: v[0], ver: row.ver + 1, must_change: false });
      return copy(row);
    }
    if (is("update maker.users set pass = '', ver = ver + 1, must_change = true")) {
      if (!row) return [];
      Object.assign(row, { pass: '', ver: row.ver + 1, must_change: true, temp_until: row.role === 'master' ? null : days(v[0]) });
      return copy(row);
    }
    if (is('update maker.users set last_login_at')) { row.last_login_at = new Date(); return []; }
    if (is('update maker.users set extra_month = ?')) { row.extra_month = v[0]; return []; }
    if (is('update maker.users set login = ?')) {
      Object.assign(row, { login: v[0], name: v[1], role: v[2], active: v[3], daily_credits: num(v[4]), monthly_credits: num(v[5]), extra_credits: num(v[6]), extra_month: v[7], accounts: split(v[8]), ver: row.ver + v[9] });
      return copy(row);
    }
    if (is('insert into maker.admin_audit')) {
      if (!text.includes('?::text::jsonb')) throw new Error('detail 을 ::text::jsonb 로 받지 않음');
      audit.push({ actor: v[0], action: v[1], target: v[2], detail: JSON.parse(v[3]) });
      return [];
    }
    throw new Error(`모르는 쿼리: ${text}`);
  };
  sql.begin = async (fn) => fn(sql);
  return { sql, audit: async () => audit, passes: async () => users.map((u) => u.pass), expireTemp: async (id) => { users.find((u) => String(u.id) === String(id)).temp_until = new Date(Date.now() - 1000); } };
}

/* ---------- 진짜 Postgres (PGlite) ---------- */
async function realDb() {
  const { PGlite } = await import(pathToFileURL(process.env.MAKER_TEST_PGLITE).href);
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create schema maker;');
  for (const name of ['20261129000000_maker_login_attempts', '20261216000000_maker_users', '20261217000000_maker_signup', '20261217010000_maker_credits', '20261204000000_maker_suno_jobs', '20261217020000_maker_suno_owner', '20261217030000_maker_pinned_accounts']) {
    const dir = new URL('../migrations/', import.meta.url);
    const { readdirSync } = await import('node:fs');
    const file = readdirSync(dir).find((f) => f.includes(name.replace(/^\d+_maker_/, '')));
    await pg.exec(readFileSync(new URL(file, dir), 'utf8'));
  }
  const tag = (target) => {
    const sql = async (strings, ...values) => {
      if (sql.broken) throw Object.assign(new Error('db'), { code: sql.broken });
      return (await target.query(strings.reduce((out, part, i) => `${out}$${i}${part}`), values)).rows;
    };
    return sql;
  };
  const sql = tag(pg);
  sql.begin = (fn) => pg.transaction((tx) => fn(tag(tx)));
  return {
    sql,
    audit: async () => (await pg.query('select actor, action, target, detail from maker.admin_audit order by id')).rows,
    passes: async () => (await pg.query('select pass from maker.users')).rows.map((r) => r.pass),
    expireTemp: async (id) => { await pg.query(`update maker.users set temp_until = now() - interval '1 second' where id = $1`, [id]); },
  };
}

// 가입은 켜는 시험에서만 켠다 — 나머지는 「마스터가 더한 사람만」일 때의 약속을 본다
async function setup(over = {}, signup = false) {
  const db = process.env.MAKER_TEST_PGLITE ? await realDb() : fakeDb();
  const envs = { MAKER_PASSWORD: 'team-password', MAKER_ADMIN_PASSWORD: ROOT, DEEPSEEK_API_KEY: 'k', GEMINI_API_KEY: 'g', ...over };
  if (!signup) await db.sql`insert into maker.user_settings (id, signup) values (1, ${false}) on conflict (id) do update set signup = excluded.signup`;
  const slept = [], roots = [];
  const where = { client: 'office' };
  const json = (_req, status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...extra } });
  const users = makeUsers({
    db: () => db.sql, json, env: (n) => envs[n] || '',
    clientId: async () => where.client,
    sign: async (text) => createHmac('sha256', KEY).update(text).digest('hex'),
    sameText: (a, b) => a === b,
    teamTokenExp: async (token) => (token === 'team-pass' ? Date.now() + 1000 : 0),
    // 잠금과 조건은 convo.ts 의 것 (convo.test.mjs 가 본다) — 여기서는 그 답을 따르는지만
    rootCheck: async (req) => { if (where.convo) return where.convo.admin(req); roots.push(req.headers.get('authorization')); return where.rootLocked ? json(req, 429, {}) : req.headers.get('authorization') === `Bearer ${envs.MAKER_ADMIN_PASSWORD}` ? null : json(req, 401, {}); },
    rounds: 1000, sleep: async (ms) => { slept.push(ms); },
  });
  const open = async (res) => ({ status: res.status, headers: res.headers, body: await res.json() });
  const call = async (method, rest, { auth, body } = {}) => open(await users.route(new Request(`https://x.test/users/${rest}`, {
    method, headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: body === undefined ? undefined : JSON.stringify(body),
  }), rest));
  const login = async (body) => open(await users.login(new Request('https://x.test/login', { method: 'POST' }), body));
  return { db, users, call, login, slept, roots, where, options: async () => open(await users.options(new Request('https://x.test/login/options'))) };
}

// 마스터 한 명(README 5-2 처럼 데이터베이스에서 만든다)과 그 통행증
const seedMaster = (s, name = 'Boss') => s.db.sql`insert into maker.users (login, name, pass, role, monthly_credits) values (${name.toLowerCase()}, ${name}, '', 'master', null) returning id`;
async function withAdmin(over, signup) {
  const s = await setup(over, signup);
  await seedMaster(s);
  const boss = (await s.login({ id: 'boss', password: ROOT, newPassword: FIRST })).body.token;
  assert.ok(boss);
  const admin = (method, rest, body) => s.call(method, rest, { auth: boss, body });
  // 사람을 더하고 첫 로그인까지
  const person = async (id, more = {}) => {
    const added = await admin('POST', 'add', { name: id, ...more });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const inside = await s.login({ id, password: '', newPassword: NEXT });
    assert.equal(inside.status, 200, JSON.stringify(inside.body));
    return { id: added.body.user.id, token: inside.body.token };
  };
  return { ...s, boss, admin, person };
}

test('비밀번호: 원문은 어디에도 없고 소금이 매번 다르다. 깨진 해시는 늘 틀림', async () => {
  const one = await hashPassword(FIRST, 1000), two = await hashPassword(FIRST, 1000);
  assert.notEqual(one, two);
  assert.ok(!one.includes(FIRST));
  assert.deepEqual([await checkPassword(FIRST, one), await checkPassword(NEXT, one), await checkPassword('', ''), await checkPassword('', 'x$1$2$3')], [true, false, false, false]);
  assert.ok(HASH_ROUNDS >= 600_000, '반복 수를 낮추지 않는다');
});

test('마스터: 웹으로는 만들 수 없고, 처음에는 이름과 서버의 관리자 비밀번호로만 들어온다', async () => {
  const s = await setup();
  for (const auth of [undefined, ROOT, 'team-pass']) assert.notEqual((await s.call('POST', 'bootstrap', { auth, body: { name: 'boss', password: FIRST } })).status, 200);
  await seedMaster(s);
  // 이름만 · 공용 비밀번호 · 틀린 값으로는 정하기 화면도 나오지 않는다. 없는 이름과 답이 같다
  const empty = await s.login({ id: 'boss', newPassword: NEXT });
  assert.deepEqual([empty.status, empty.body], [401, (await s.login({ id: 'nobody', newPassword: NEXT })).body]);
  const wrong = await s.login({ id: 'boss', password: 'team-password', newPassword: NEXT });
  assert.equal(wrong.status, 401);
  assert.deepEqual((await s.login({ id: 'boss', password: ROOT })).body, { mustChange: true, name: 'Boss' });
  assert.equal((await s.login({ id: 'boss', password: ROOT, newPassword: ROOT })).status, 400, '관리자 비밀번호를 그대로 쓸 수 없다');
  const done = await s.login({ id: 'boss', password: ROOT, newPassword: FIRST });
  assert.equal(done.body.user.role, 'master');
  // 정한 뒤에는 관리자 비밀번호로 들어올 수 없다
  assert.equal((await s.login({ id: 'boss', password: ROOT })).body.token, undefined);
  assert.equal((await s.login({ id: 'boss', password: FIRST })).status, 200);
});

test('마스터의 첫 로그인은 대화 기록과 같은 잠금을 쓴다: 잠기면 맞는 값도 막히고, 비밀번호를 정한 뒤와 다른 사람에게는 쓰지 않는다', async () => {
  const s = await setup();
  await seedMaster(s);
  s.where.rootLocked = true;
  const locked = await s.login({ id: 'boss', password: ROOT, newPassword: FIRST });
  assert.deepEqual([locked.status, locked.body.token], [429, undefined]);
  s.where.rootLocked = false;
  for (const password of ['', '한글비밀번호입니다요', 'a b']) assert.equal((await s.login({ id: 'boss', password, newPassword: NEXT })).status, 401, password);
  assert.equal(s.roots.length, 1, '맞을 수 없는 글자는 묻지도 않는다');
  s.where.client = 'home';
  assert.equal((await s.login({ id: 'boss', password: ROOT, newPassword: FIRST })).status, 200);
  const asked = s.roots.length;
  await s.login({ id: 'boss', password: ROOT });
  await s.login({ id: 'nobody', password: ROOT });
  assert.equal(s.roots.length, asked);
});

test('마스터의 첫 로그인: 여러 곳에서 나눠 맞혀 봐도 모두 합쳐 잠긴다 (진짜 DB · 진짜 convo.ts)', { skip: !process.env.MAKER_TEST_PGLITE }, async () => {
  const s = await setup();
  await seedMaster(s);
  const sha256 = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  s.where.convo = makeConvo({
    db: () => s.db.sql, env: (name) => ({ MAKER_PASSWORD: 'team-password', MAKER_ADMIN_PASSWORD: ROOT })[name] || '',
    json: (req, status, body) => new Response(JSON.stringify(body), { status }), clientId: async () => s.where.client, sha256,
    sameBytes: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]), noTable: () => false, badPass: async () => null,
  });
  const seen = [];
  for (let i = 0; i < 21; i++) { s.where.client = `ip-${i}`; seen.push((await s.login({ id: 'boss', password: `wrong-guess-${i}`, newPassword: NEXT })).status); }
  assert.deepEqual([...new Set(seen.slice(0, 20)), seen[20]], [401, 429]);
  s.where.client = 'other';
  assert.equal((await s.login({ id: 'boss', password: ROOT, newPassword: NEXT })).status, 429, '잠긴 동안에는 맞아도 알려 주지 않는다');
  await s.db.sql`delete from maker.login_attempts`;
  assert.equal((await s.login({ id: 'boss', password: ROOT, newPassword: NEXT })).status, 200);
});

test('마스터: 다른 사람은 마스터가 될 수 없고, 마스터는 중지하거나 팀을 바꿀 수 없다. 초기화하면 다시 관리자 비밀번호가 있어야 한다', async () => {
  const s = await withAdmin();
  const { id } = (await s.admin('GET', 'list')).body.users[0];
  const min = await s.person('김민수', { role: 'staff' });
  for (const role of ['master', 'admin', 'user', '']) {
    assert.equal((await s.admin('POST', 'add', { name: '박관리', role })).status, 400, role);
    assert.equal((await s.admin('POST', 'update', { id: min.id, role })).status, 400, role);
  }
  assert.equal((await s.admin('POST', 'update', { id, active: false })).status, 409);
  assert.equal((await s.admin('POST', 'update', { id, role: 'staff' })).status, 409);
  assert.equal((await s.admin('POST', 'update', { id, dailyCredits: 50 })).status, 200, '자기 한도는 바꿀 수 있다');
  assert.equal((await s.admin('POST', 'reset', { id })).body.user.password, 'waiting');
  assert.equal(await s.users.passOf(s.boss), null);
  assert.equal((await s.login({ id: 'boss', newPassword: NEXT })).status, 401, '이름만으로는 안 된다');
  assert.equal((await s.login({ id: 'boss', password: ROOT, newPassword: NEXT })).status, 200);
  await assert.rejects(seedMaster(s, 'Boss2'), { code: '23505' }, '데이터베이스에서도 마스터는 한 사람뿐이다');
});

test('첫 로그인: 이름만으로 들어와 비밀번호를 정한다. 정한 뒤에는 이름만으로 못 들어온다', async () => {
  const s = await withAdmin();
  const added = await s.admin('POST', 'add', { name: ' 김 민수 ', dailyCredits: 100, monthlyCredits: 1000.5 });
  const { user } = added.body;
  assert.deepEqual([user.login, user.name, user.extraCredits, user.dailyCredits, user.monthlyCredits, user.password], ['김민수', '김민수', 0, 100, 1000.5, 'waiting']);
  for (const password of [undefined, '', 'whatever-typed']) {
    const first = await s.login({ id: '김민수'.normalize('NFD'), password });
    assert.deepEqual([first.status, first.body], [200, { mustChange: true, name: '김민수' }]);
  }
  for (const newPassword of ['1234567', '김민수']) assert.equal((await s.login({ id: '김민수', newPassword })).status, 400);
  const done = await s.login({ id: '김민수', newPassword: NEXT });
  assert.equal(done.status, 200);
  assert.match(done.body.token, /^mk2\.\d+\.2\.\d{13}\.[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(done.body).sort(), ['expiresAt', 'gemini', 'token', 'user']);
  assert.deepEqual((await s.users.passOf(done.body.token)).user, { id: user.id, login: '김민수', name: '김민수', role: 'trainee', accounts: [], allAccounts: true, onlyAccounts: [], dailyCredits: 100, monthlyCredits: 1000.5, extraCredits: 0 });
  // 이미 정했다 → 이름만으로는, 새 비밀번호를 붙여도 들어오지 못한다
  for (const body of [{}, { newPassword: 'other-pass-9' }, { password: '' }]) {
    const no = await s.login({ id: '김민수', ...body });
    assert.deepEqual([no.status, no.body.code, no.body.token], [401, 'need_password', undefined]);
  }
  assert.deepEqual((await s.login({ id: '없는사람' })).body, (await s.login({ id: '김민수' })).body, '없는 이름과 답이 같다');
  const all = (await s.admin('GET', 'list')).body.users;
  assert.equal(all.find((u) => u.login === '김민수').password, 'set');
  for (const hash of await s.db.passes()) assert.match(hash, /^pbkdf2-sha256\$/);
  const audit = JSON.stringify(await s.db.audit());
  assert.ok(audit.includes('first_password'));
  for (const secret of [FIRST, NEXT]) assert.ok(!audit.includes(secret), '기록에 비밀번호가 남았다');
});

test('둘이 동시에 첫 비밀번호를 정하면 한 사람만 된다', async () => {
  const s = await withAdmin();
  await s.admin('POST', 'add', { name: '김민수' });
  const got = await Promise.all(['first-pass-1', 'second-pass-2'].map((newPassword) => s.login({ id: '김민수', newPassword })));
  assert.equal(got.filter((r) => r.status === 200).length, 1, JSON.stringify(got.map((r) => r.status)));
});

test('관리팀과 교육생은 팀만 다르고 할 수 있는 일은 같다', async () => {
  const s = await withAdmin();
  const staff = await s.person('박관리', { role: 'staff' }), trainee = await s.person('김민수');
  for (const [who, role] of [[staff, 'staff'], [trainee, 'trainee']]) {
    assert.equal((await s.users.passOf(who.token)).user.role, role);
    assert.equal((await s.call('GET', 'list', { auth: who.token })).status, 403);
  }
  assert.equal((await s.admin('POST', 'update', { id: trainee.id, role: 'staff' })).body.user.role, 'staff');
  assert.equal((await s.users.passOf(trainee.token)).user.role, 'staff', '로그인은 그대로이고 팀만 바뀐다');
});

test('이름을 바꾸면 로그인하는 이름도 바뀐다. 겹치는 이름은 안 된다', async () => {
  const s = await withAdmin();
  const min = await s.person('김민수');
  await s.person('이하나');
  assert.equal((await s.admin('POST', 'update', { id: min.id, name: '이하나' })).status, 409);
  assert.equal((await s.admin('POST', 'add', { name: '이 하나' })).status, 409);
  assert.equal((await s.admin('POST', 'update', { id: min.id, name: '김민수2' })).status, 200);
  assert.equal((await s.login({ id: '김민수', password: NEXT })).status, 401);
  assert.equal((await s.login({ id: '김민수2', password: NEXT })).status, 200);
  assert.ok(await s.users.passOf(min.token), '이미 로그인한 것은 그대로');
});

test('새 비밀번호 칸으로 관리자 · 공용 비밀번호를 맞혀 볼 수 없다 (같아도 다르다는 티를 내지 않는다)', async () => {
  const s = await withAdmin();
  await s.person('minsu');
  for (const guess of [ROOT, 'team-password']) {
    assert.equal((await s.login({ id: 'minsu', password: NEXT, newPassword: guess })).status, 200);
    assert.equal((await s.login({ id: 'minsu', password: guess, newPassword: NEXT })).status, 200);
  }
});

test('첫 비밀번호는 기한이 지나면 정할 수 없고, 다시 초기화하면 된다', async () => {
  const s = await withAdmin();
  const added = await s.admin('POST', 'add', { name: 'minsu' });
  await s.db.expireTemp(added.body.user.id);
  for (const body of [{}, { newPassword: NEXT }]) {
    const late = await s.login({ id: 'minsu', ...body });
    assert.deepEqual([late.status, late.body.code, late.body.token], [403, 'temp_expired', undefined]);
  }
  assert.equal((await s.admin('GET', 'list')).body.users.find((u) => u.login === 'minsu').password, 'expired');
  assert.equal((await s.admin('POST', 'reset', { id: added.body.user.id })).body.user.password, 'waiting');
  assert.equal((await s.login({ id: 'minsu', newPassword: NEXT })).status, 200);
});

test('통행증: 고친 것 · 만료된 것 · 남의 번호로 바꾼 것은 받지 않는다', async () => {
  const s = await withAdmin();
  const min = await s.person('minsu');
  const [, uid, ver, exp, sig] = min.token.split('.');
  const sign = (text) => createHmac('sha256', KEY).update(text).digest('hex');
  const past = Date.now() - 1;
  for (const bad of [null, '', 'mk2', `mk2.1.${ver}.${exp}.${sig}`, `mk2.${uid}.${Number(ver) + 1}.${exp}.${sig}`, `mk2.${uid}.${ver}.${Number(exp) + 1}.${sig}`,
    `mk2.${uid}.${ver}.${past}.${sign(`mk2|${uid}|${ver}|${past}`)}`, `mk2.999.1.${exp}.${sign(`mk2|999|1|${exp}`)}`]) {
    assert.equal(await s.users.passOf(bad), null, String(bad));
  }
  const empty = await setup({ MAKER_PASSWORD: '' });
  assert.equal(await empty.users.passOf('team-pass'), null, '서명 열쇠의 재료가 비면 아무 통행증도 받지 않는다');
});

test('중지 · 비밀번호 재설정 · 크레딧 변경은 이미 로그인한 사람에게 바로 듣는다', async () => {
  const s = await withAdmin();
  const min = await s.person('minsu', { monthlyCredits: 10 });
  assert.equal((await s.admin('POST', 'update', { id: min.id, monthlyCredits: 20, dailyCredits: 5 })).status, 200);
  let pass = await s.users.passOf(min.token);
  assert.deepEqual([pass.user.allAccounts, pass.user.monthlyCredits, pass.user.dailyCredits], [true, 20, 5]);
  await s.admin('POST', 'update', { id: min.id, monthlyCredits: 0, dailyCredits: null });
  pass = await s.users.passOf(min.token);
  assert.deepEqual([pass.user.allAccounts, pass.user.dailyCredits], [false, null]);

  await s.admin('POST', 'update', { id: min.id, active: false });
  assert.equal(await s.users.passOf(min.token), null, '중지하면 바로 막힌다');
  const stopped = await s.login({ id: 'minsu', password: NEXT });
  assert.deepEqual([stopped.status, stopped.body.code, stopped.body.token], [403, 'stopped', undefined]);
  await s.admin('POST', 'update', { id: min.id, active: true });
  assert.equal(await s.users.passOf(min.token), null, '다시 켜도 옛 통행증은 살아나지 않는다');

  const again = (await s.login({ id: 'minsu', password: NEXT })).body.token;
  assert.ok(await s.users.passOf(again));
  const reset = await s.admin('POST', 'reset', { id: min.id });
  assert.equal(await s.users.passOf(again), null, '초기화하면 바로 막힌다');
  assert.equal((await s.login({ id: 'minsu', password: NEXT })).body.token, undefined, '옛 비밀번호로는 들어가지 못한다');
  assert.equal(reset.body.user.password, 'waiting');
  assert.equal((await s.login({ id: 'minsu' })).body.mustChange, true);
});

test('관리 기능: 로그인하지 않은 사람 · 일반 사용자 · 공용 통행증은 모두 막힌다', async () => {
  const s = await withAdmin();
  const min = await s.person('minsu');
  const routes = [['GET', 'list'], ['POST', 'add', { name: 'x1' }], ['POST', 'update', { id: min.id, role: 'staff' }], ['POST', 'reset', { id: '1' }], ['POST', 'team-login', { enabled: false }], ['POST', 'signup', { enabled: true }]];
  for (const [method, rest, body] of routes) {
    for (const [auth, status] of [[undefined, 401], ['mk2.1.1.1.x', 401], [ROOT, 401], ['team-pass', 403], [min.token, 403]]) {
      assert.equal((await s.call(method, rest, { auth, body })).status, status, `${rest} ${auth}`);
    }
  }
  assert.equal((await s.users.passOf(min.token)).user.role, 'trainee');
  for (const rest of ['__proto__', 'constructor', 'nope', 'bootstrap']) assert.equal((await s.admin('GET', rest)).status, 404);
});

test('이상한 값은 받지 않는다', async () => {
  const s = await withAdmin();
  const { users: all } = (await s.admin('GET', 'list')).body;
  assert.ok(!JSON.stringify(all).includes('pbkdf2'), '목록에 해시가 나간다');
  const { id } = all[0];
  const bad = [{ id }, { id, role: 'root' }, { id, active: 'no' }, { id, extraCredits: -1 }, { id, extraCredits: '5' }, { id, dailyCredits: -1 }, { id, dailyCredits: '5' }, { id, name: '' }, { id: 'x', name: 'aa' }];
  for (const body of bad) assert.equal((await s.admin('POST', 'update', body)).status, 400, JSON.stringify(body));
  assert.equal((await s.admin('POST', 'update', { id: '999', name: 'aa' })).status, 404);
  for (const login of ['a', '', 'a@b.com', '-x', 'x'.repeat(33), '%%%']) assert.equal((await s.admin('POST', 'add', { name: login })).status, 400, login);
  assert.equal((await s.admin('POST', 'add', { name: 'BOSS' })).status, 409);
});

test('공용 비밀번호: 끄면 이미 내준 공용 통행증도 바로 막히고, 다시 켤 수 있다', async () => {
  const s = await withAdmin();
  assert.deepEqual([(await s.users.passOf('team-pass')).user, await s.users.teamLoginOn()], [null, true]);
  assert.equal((await s.admin('POST', 'team-login', { enabled: 'no' })).status, 400);
  assert.deepEqual((await s.admin('POST', 'team-login', { enabled: false })).body, { teamLogin: false });
  assert.equal(await s.users.passOf('team-pass'), null);
  assert.deepEqual((await s.options()).body, { teamLogin: false, signup: false });
  assert.equal((await s.users.passOf(s.boss)).teamLogin, false);
  await s.admin('POST', 'team-login', { enabled: true });
  assert.ok(await s.users.passOf('team-pass'));
});

test('잠금: 한 사람이 5번 틀리면 그 사람만, 한 곳에서 20번이면 그 곳이 잠긴다. 다른 곳에서는 늦추기만 한다', async () => {
  const s = await withAdmin();
  await s.person('minsu');
  await s.person('jiyoung');
  const same = new Set();
  for (let i = 0; i < 5; i += 1) same.add((await s.login({ id: 'minsu', password: 'wrong-one' })).status);
  assert.deepEqual([...same], [401]);
  const locked = await s.login({ id: 'minsu', password: NEXT });
  assert.deepEqual([locked.status, locked.headers.get('retry-after')], [429, '900'], '맞는 비밀번호도 잠긴 동안은 막힌다');
  assert.equal((await s.login({ id: 'jiyoung', password: NEXT })).status, 200, '같은 사무실의 다른 사람은 그대로');
  s.where.client = 'home';
  assert.equal((await s.login({ id: 'minsu', password: NEXT })).status, 200, '다른 곳에서는 본인이 들어올 수 있다');
  // 없는 이름과 틀린 비밀번호의 답이 같다
  const [a, b] = [await s.login({ id: 'nobody', password: 'wrong-one' }), await s.login({ id: 'jiyoung', password: 'wrong-one' })];
  assert.deepEqual([a.status, a.body], [b.status, b.body]);
  for (let i = 0; i < 18; i += 1) await s.login({ id: `ghost${i}`, password: 'wrong-one' });
  assert.equal((await s.login({ id: 'jiyoung', password: NEXT })).status, 429, '한 곳에서 여러 이름을 두드리면 그 곳이 잠긴다');
  // 여러 곳에서 한 이름
  for (let i = 0; i < 20; i += 1) { s.where.client = `bot${i}`; await s.login({ id: 'boss', password: 'wrong-one' }); }
  s.where.client = 'clean';
  const before = s.slept.length;
  assert.equal((await s.login({ id: 'boss', password: FIRST })).status, 200);
  assert.ok(s.slept.length > before, '늦춘다');
});

test('동시에 여러 번 보내도 잠금을 건너뛰지 못한다', async () => {
  const s = await withAdmin();
  const answers = await Promise.all(Array.from({ length: 12 }, () => s.login({ id: 'boss', password: 'wrong-one' })));
  assert.equal(answers.filter((r) => r.status === 401).length, 5);
  assert.equal(answers.filter((r) => r.status === 429).length, 7);
});

test('표가 아직 없으면 예전 서버처럼, 다른 DB 오류면 아무도 들이지 않는다', async () => {
  const s = await withAdmin();
  s.db.sql.broken = '42P01';
  assert.deepEqual((await s.options()).body, { teamLogin: true, signup: false });
  assert.ok(await s.users.passOf('team-pass'));
  assert.equal(await s.users.passOf(s.boss), null);
  s.db.sql.broken = '08006';
  await assert.rejects(s.users.passOf('team-pass'));
  await assert.rejects(s.users.passOf(s.boss));
  await assert.rejects(s.users.teamLoginOn());
});

test('바로 가입: 처음 보는 이름이면 비밀번호를 정하고 교육생으로 들어온다. 크레딧은 0 이다', async () => {
  const s = await withAdmin({}, true);
  assert.equal((await s.options()).body.signup, true);
  for (const password of [undefined, '', 'typed-anyway']) {
    assert.deepEqual((await s.login({ id: ' 김 민수 ', password })).body, { mustChange: true, signup: true, name: '김민수' });
  }
  assert.equal((await s.admin('GET', 'list')).body.users.length, 1, '비밀번호를 정하기 전에는 만들지 않는다');
  assert.equal((await s.login({ id: '김민수', newPassword: '1234567' })).status, 400);
  const done = await s.login({ id: '김 민수', password: '', newPassword: NEXT });
  assert.equal(done.status, 200);
  assert.deepEqual([done.body.user.name, done.body.user.role, done.body.user.monthlyCredits], ['김민수', 'trainee', 0]);
  await s.admin('POST', 'add', { name: '이하나' });
  assert.deepEqual((await s.admin('GET', 'list')).body.users.filter((u) => u.selfSignup).map((u) => u.name), ['김민수'], '스스로 가입한 사람만 표시한다');
  const pass = await s.users.passOf(done.body.token);
  assert.equal(maySpend(pass.user), false);
  assert.equal((await s.call('GET', 'list', { auth: done.body.token })).status, 403);
  // 가입한 이름은 비밀번호가 있어야 들어온다
  assert.equal((await s.login({ id: '김민수' })).body.code, 'need_password');
  assert.equal((await s.login({ id: '김민수', newPassword: 'steal-it-99' })).status, 401);
  assert.equal((await s.login({ id: '김민수', password: NEXT })).status, 200);
  await s.admin('POST', 'update', { id: done.body.user.id, extraCredits: 30 });
  assert.equal(maySpend((await s.users.passOf(done.body.token)).user), true, '크레딧을 넣으면 바로 열린다');
  const audit = await s.db.audit();
  assert.ok(audit.some((a) => a.action === 'signup' && a.actor === null));
  assert.ok(!JSON.stringify(audit).includes(NEXT));
});

test('쓸 계정: 정하지 않으면 모든 계정, 정하면 그 계정만. 크레딧이 0 이면 어느 쪽도 쓸 수 없다', async () => {
  const s = await withAdmin(), A = 'a'.repeat(16), B = 'b'.repeat(16);
  const min = await s.person('김민수', { monthlyCredits: 10 });
  const seen = async () => { const { user } = await s.users.passOf(min.token); return [user.allAccounts, user.accounts]; };
  assert.deepEqual(await seen(), [true, []]);
  assert.deepEqual((await s.admin('POST', 'update', { id: min.id, onlyAccounts: [A, A, B] })).body.user.onlyAccounts, [A, B]);
  assert.deepEqual(await seen(), [false, [A, B]]);
  await s.admin('POST', 'update', { id: min.id, monthlyCredits: 0 });
  assert.deepEqual(await seen(), [false, []]);
  assert.deepEqual((await s.admin('GET', 'list')).body.users.find((u) => u.id === min.id).onlyAccounts, [A, B], '크레딧이 0 이어도 정한 것은 남는다');
  await s.admin('POST', 'update', { id: min.id, extraCredits: 5 });
  assert.deepEqual(await seen(), [false, [A, B]]);
  await s.admin('POST', 'update', { id: min.id, onlyAccounts: [] });
  assert.deepEqual(await seen(), [true, []]);
  for (const bad of ['x', ['main'], [1], null]) assert.equal((await s.admin('POST', 'update', { id: min.id, onlyAccounts: bad })).status, 400, JSON.stringify(bad));
  assert.deepEqual((await s.admin('POST', 'add', { name: '이하나', onlyAccounts: [B] })).body.user.onlyAccounts, [B]);
});

test('크레딧: 한 달 + 이번 달 추가. 둘 다 0 이면 막히고, 정하지 않으면 0, 비우면 제한 없음', async () => {
  assert.deepEqual([null, [null, 0], [0, 0], [0, 5], [5, 0]].map((v) => maySpend(v && { monthlyCredits: v[0], extraCredits: v[1] })), [true, true, false, true, true]);
  const s = await withAdmin();
  const min = await s.person('김민수');
  const seen = async () => { const { user } = await s.users.passOf(min.token); return [user.monthlyCredits, user.extraCredits, user.allAccounts]; };
  assert.deepEqual(await seen(), [0, 0, false]);
  await s.admin('POST', 'update', { id: min.id, monthlyCredits: 1000 });
  for (let i = 0; i < 2; i += 1) assert.equal((await s.admin('POST', 'update', { id: min.id, extraCredits: 500 })).body.user.extraCredits, 500, '두 번 저장해도 두 배가 되지 않는다');
  await s.admin('POST', 'update', { id: min.id, dailyCredits: 70 });
  assert.deepEqual(await seen(), [1000, 500, true], '다른 것을 고쳐도 추가는 그대로');
  assert.equal((await s.admin('POST', 'add', { name: '이하나', monthlyCredits: null, extraCredits: 7 })).body.user.extraCredits, 7);
  // 예전 화면이 보낸 배정은 받지 않는다 (빈 한도가 제한 없음이 되지 않게)
  assert.equal((await s.admin('POST', 'add', { name: '예전화면', accounts: [], monthlyCredits: null })).status, 409);
  assert.equal((await s.admin('POST', 'update', { id: min.id, accounts: [] })).status, 409);
  // 다음 달(한국 시각 1일 0시)이 되면 추가는 사라지고 한 달 크레딧만 남는다
  const { resetAt } = (await s.admin('GET', 'list')).body;
  assert.match(new Date(resetAt + 9 * 3600_000).toISOString(), /-01T00:00:00\.000Z$/);
  await s.db.sql`update maker.users set extra_month = ${'2020-01'} where id = ${min.id}`;
  assert.deepEqual(await seen(), [1000, 0, true]);
  await s.admin('POST', 'update', { id: min.id, dailyCredits: 60 });
  assert.equal((await seen())[1], 0, '지난달 추가가 되살아나지 않는다');
});

test('바로 가입: 마스터 이름 · 이상한 이름은 안 되고, 마스터의 첫 로그인은 여전히 관리자 비밀번호가 있어야 한다', async () => {
  const s = await setup({}, true);
  await seedMaster(s, '홍길동');
  for (const id of ['마스터', '관 리 자', 'Admin', '마스터1', '관리자님', 'admin_', '운영자.', 'a', 'a@b.com']) assert.equal((await s.login({ id, newPassword: NEXT })).status, 400, id);
  assert.equal((await s.login({ id: '홍길동', newPassword: NEXT })).status, 401);
});

test('바로 가입: 둘이 동시에 같은 이름이면 한 사람만 된다', async () => {
  const s = await setup({}, true);
  const got = await Promise.all(['first-pass-1', 'second-pass-2'].map((newPassword) => s.login({ id: '김민수', newPassword })));
  assert.equal(got.filter((r) => r.status === 200).length, 1, JSON.stringify(got));
});

test('바로 가입: 교육장 한 곳에서 40명까지, 하루 모두 200명까지. 이름을 살펴본 것은 틀린 횟수로 세지 않는다', async () => {
  const s = await setup({}, true);
  for (let i = 0; i < 40; i += 1) {
    assert.equal((await s.login({ id: `p${i}` })).status, 200);
    assert.equal((await s.login({ id: `p${i}`, newPassword: NEXT })).status, 200, String(i));
  }
  assert.equal((await s.login({ id: 'late', newPassword: NEXT })).status, 429);
  assert.equal((await s.login({ id: 'p1', password: NEXT })).status, 200, '가입한 사람은 그대로 들어온다');
  for (let i = 40; i < 200; i += 1) { s.where.client = `ip${i % 8}`; assert.equal((await s.login({ id: `p${i}`, newPassword: NEXT })).status, 200, String(i)); }
  s.where.client = 'fresh';
  assert.equal((await s.login({ id: 'late', newPassword: NEXT })).status, 429);
});

test('바로 가입: 마스터가 끄면 새 이름은 막히고 가입한 사람은 그대로다. 칸이 아직 없는 DB 에서는 꺼진 것', async () => {
  const s = await withAdmin({}, true);
  const min = (await s.login({ id: '김민수', newPassword: NEXT })).body.token;
  assert.equal((await s.admin('POST', 'signup', { enabled: 'no' })).status, 400);
  assert.deepEqual((await s.admin('POST', 'signup', { enabled: false })).body, { signup: false });
  assert.deepEqual([(await s.options()).body.signup, (await s.admin('GET', 'list')).body.signup], [false, false]);
  assert.equal((await s.login({ id: '이하나', newPassword: NEXT })).status, 401);
  assert.ok(await s.users.passOf(min));
  await s.admin('POST', 'signup', { enabled: true });
  assert.equal((await s.login({ id: '이하나' })).body.signup, true);
  if (process.env.MAKER_TEST_PGLITE) await s.db.sql`alter table maker.user_settings drop column signup`; else s.db.sql.noSignup = true;
  assert.equal((await s.options()).body.signup, false);
  assert.equal((await s.login({ id: '이하나', newPassword: NEXT })).status, 401);
  assert.equal((await s.admin('POST', 'signup', { enabled: true })).status, 503);
});
