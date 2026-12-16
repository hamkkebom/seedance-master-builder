// 사람별 계정(users.ts) 시험 — 진짜 DB · Supabase 에는 닿지 않는다
//   node --test supabase/test/
// 평소에는 메모리 가짜 DB 로 돈다. 진짜 Postgres 문법까지 보려면 PGlite 를 다른 폴더에 설치하고
//   MAKER_TEST_PGLITE=<그 폴더의 @electric-sql/pglite/dist/index.js> 를 주면 마이그레이션부터 진짜로 돌린다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkPassword, hashPassword, HASH_ROUNDS, makeUsers, tempPassword } from '../functions/seedance-maker/users.ts';

const TAG_A = 'a'.repeat(16), TAG_B = 'b'.repeat(16);
const ROOT = 'root-password-for-test';
const FIRST = 'correct horse 1', NEXT = 'another horse 2';
const KEY = 'signing-key-for-test';

/* ---------- 가짜 DB: 쿼리 글로 무엇을 하는지 알아본다 ---------- */
function fakeDb() {
  const users = [], attempts = [], audit = [];
  const settings = { team_login: true };
  const copy = (row) => (row ? [{ ...row }] : []);
  const split = (text) => (text ? text.split(',') : []);
  const days = (n) => new Date(Date.now() + n * 86_400_000);
  const num = (v) => (v === null ? null : String(v));   // 진짜 postgres.js 는 numeric 을 글자로 준다
  const add = (fields) => {
    if (users.some((u) => u.login === fields.login)) return [];
    const row = {
      id: users.length + 1, role: 'user', active: true, ver: 1, must_change: true, accounts: [], daily_credits: null, monthly_credits: null,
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
    if (is('insert into maker.user_settings')) { settings.team_login = v[0]; return []; }
    if (is('select count(*) filter (where client = ?')) {
      const bad = attempts.filter((a) => !a.ok);
      const here = v[1].slice(0, -1), mark = v[2].slice('user:%'.length);
      return [{
        mine: bad.filter((a) => a.client === v[0]).length, here: bad.filter((a) => a.client.startsWith(here)).length,
        spread: bad.filter((a) => a.client.startsWith('user:') && a.client.endsWith(mark)).length,
      }];
    }
    if (is('insert into maker.login_attempts')) { attempts.push({ client: v[0], ok: false }); return [{ id: attempts.length }]; }
    if (is('update maker.login_attempts')) { attempts[v[0] - 1].ok = true; return []; }
    if (is('delete from maker.login_attempts')) return [];
    if (is('select exists')) return [{ ready: users.some((u) => u.role === 'admin' && u.active) }];
    if (is('select count(*)::int as n from maker.users')) return [{ n: users.filter((u) => u.role === 'admin' && u.active && String(u.id) !== String(v[0])).length }];
    if (text.includes('from maker.users where id = ?::bigint for update')) return copy(users.find((u) => String(u.id) === v[0]));
    if (text.includes('from maker.users where id = ?')) return copy(users.find((u) => String(u.id) === v[0])).map((u) => ({ ...u, ...settings }));
    if (text.includes('from maker.users where login = ?')) return copy(users.find((u) => u.login === v[0]));
    if (text.includes('from maker.users order by')) return users.map((u) => ({ ...u }));
    if (is('insert into maker.users (login, name, pass, role, must_change)')) return add({ login: v[0], name: v[1], pass: v[2], role: 'admin', must_change: false });
    if (is('insert into maker.users')) return add({ login: v[0], name: v[1], pass: v[2], role: v[3], accounts: split(v[4]), daily_credits: num(v[5]), monthly_credits: num(v[6]), temp_until: days(v[7]) });
    const row = users.find((u) => String(u.id) === String(text.includes('set pass = ?, ver = ver + 1, must_change = false') ? v[1] : v[v.length - 1]));
    if (is('update maker.users set pass = ?, ver = ver + 1, must_change = false')) {
      if (!row || row.ver !== v[2] || !row.active) return [];
      Object.assign(row, { pass: v[0], ver: row.ver + 1, must_change: false });
      return copy(row);
    }
    if (is('update maker.users set pass = ?, ver = ver + 1, must_change = true')) {
      if (!row) return [];
      Object.assign(row, { pass: v[0], ver: row.ver + 1, must_change: true, temp_until: days(v[1]) });
      return copy(row);
    }
    if (is('update maker.users set last_login_at')) { row.last_login_at = new Date(); return []; }
    if (is('update maker.users set name = ?')) {
      Object.assign(row, { name: v[0], role: v[1], active: v[2], accounts: split(v[3]), daily_credits: num(v[4]), monthly_credits: num(v[5]), ver: row.ver + v[6] });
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
  for (const name of ['20261129000000_maker_login_attempts', '20261216000000_maker_users']) {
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

async function setup(over = {}) {
  const db = process.env.MAKER_TEST_PGLITE ? await realDb() : fakeDb();
  const envs = { MAKER_PASSWORD: 'team-password', MAKER_ADMIN_PASSWORD: ROOT, DEEPSEEK_API_KEY: 'k', GEMINI_API_KEY: 'g', ...over };
  const slept = [];
  const where = { client: 'office' };
  const json = (_req, status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...extra } });
  const users = makeUsers({
    db: () => db.sql, json, env: (n) => envs[n] || '',
    clientId: async () => where.client,
    sign: async (text) => createHmac('sha256', KEY).update(text).digest('hex'),
    sameText: (a, b) => a === b,
    teamTokenExp: async (token) => (token === 'team-pass' ? Date.now() + 1000 : 0),
    rootCheck: async (req) => (req.headers.get('authorization') === `Bearer ${ROOT}` ? null : json(req, 401, { error: 'no' })),
    rounds: 1000, sleep: async (ms) => { slept.push(ms); },
  });
  const open = async (res) => ({ status: res.status, headers: res.headers, body: await res.json() });
  const call = async (method, rest, { auth, body } = {}) => open(await users.route(new Request(`https://x.test/users/${rest}`, {
    method, headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: body === undefined ? undefined : JSON.stringify(body),
  }), rest));
  const login = async (body) => open(await users.login(new Request('https://x.test/login', { method: 'POST' }), body));
  return { db, users, call, login, slept, where, options: async () => open(await users.options(new Request('https://x.test/login/options'))) };
}

// 관리자 한 명과 그 통행증
async function withAdmin(over) {
  const s = await setup(over);
  const made = await s.call('POST', 'bootstrap', { auth: ROOT, body: { id: 'Boss', name: '관리자', password: FIRST } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const boss = (await s.login({ id: 'boss', password: FIRST })).body.token;
  const admin = (method, rest, body) => s.call(method, rest, { auth: boss, body });
  // 사람을 더하고 첫 로그인까지
  const person = async (id, more = {}) => {
    const added = await admin('POST', 'add', { id, name: id, ...more });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const inside = await s.login({ id, password: added.body.tempPassword, newPassword: NEXT });
    assert.equal(inside.status, 200, JSON.stringify(inside.body));
    return { id: added.body.user.id, token: inside.body.token, temp: added.body.tempPassword };
  };
  return { ...s, boss, admin, person };
}

test('비밀번호: 원문은 어디에도 없고 소금이 매번 다르다. 깨진 해시는 늘 틀림', async () => {
  const one = await hashPassword(FIRST, 1000), two = await hashPassword(FIRST, 1000);
  assert.notEqual(one, two);
  assert.ok(!one.includes(FIRST));
  assert.deepEqual([await checkPassword(FIRST, one), await checkPassword(NEXT, one), await checkPassword('', ''), await checkPassword('', 'x$1$2$3')], [true, false, false, false]);
  assert.ok(HASH_ROUNDS >= 600_000, '반복 수를 낮추지 않는다');
  const temps = new Set(Array.from({ length: 50 }, tempPassword));
  assert.equal(temps.size, 50);
  for (const t of temps) assert.match(t, /^[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}$/);
});

test('첫 관리자: 관리자 비밀번호가 맞을 때 한 번만 만든다', async () => {
  const s = await setup();
  assert.deepEqual((await s.options()).body, { teamLogin: true, setup: true });
  const body = { id: 'boss', name: '관리자', password: FIRST };
  assert.equal((await s.call('POST', 'bootstrap', { body })).status, 401);
  assert.equal((await s.call('POST', 'bootstrap', { auth: 'wrong', body })).status, 401);
  for (const password of ['short', 'team-password', ROOT, 'aaaaaaaaaa', 'BOSS']) {
    assert.equal((await s.call('POST', 'bootstrap', { auth: ROOT, body: { ...body, password } })).status, 400, password);
  }
  assert.equal((await s.call('POST', 'bootstrap', { auth: ROOT, body })).status, 200);
  assert.equal((await s.options()).body.setup, false);
  assert.equal((await s.call('POST', 'bootstrap', { auth: ROOT, body: { ...body, id: 'boss2' } })).status, 409, '관리자가 있으면 다시 만들지 못한다');
});

test('로그인: 임시 비밀번호로는 통행증을 주지 않고, 새 비밀번호로 바꾼 뒤에만 준다', async () => {
  const s = await withAdmin();
  const added = await s.admin('POST', 'add', { id: ' Min.Su ', name: '민수', accounts: [TAG_A, TAG_A], dailyCredits: 100, monthlyCredits: 1000.5 });
  const temp = added.body.tempPassword;
  assert.deepEqual([added.body.user.login, added.body.user.accounts, added.body.user.dailyCredits, added.body.user.monthlyCredits, added.body.user.mustChange], ['min.su', [TAG_A], 100, 1000.5, true]);
  const first = await s.login({ id: 'MIN.SU', password: temp });
  assert.deepEqual([first.status, first.body], [200, { mustChange: true, name: '민수' }]);
  assert.equal((await s.login({ id: 'min.su', password: temp, newPassword: temp })).status, 400, '같은 비밀번호');
  assert.equal((await s.login({ id: 'min.su', password: temp, newPassword: '1234567' })).status, 400, '짧은 비밀번호');
  const done = await s.login({ id: 'min.su', password: temp, newPassword: NEXT });
  assert.equal(done.status, 200);
  assert.match(done.body.token, /^mk2\.\d+\.2\.\d{13}\.[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(done.body).sort(), ['expiresAt', 'gemini', 'token', 'user']);
  const pass = await s.users.passOf(done.body.token);
  assert.deepEqual(pass.user, { id: added.body.user.id, login: 'min.su', name: '민수', role: 'user', accounts: [TAG_A], dailyCredits: 100, monthlyCredits: 1000.5 });
  assert.equal((await s.login({ id: 'min.su', password: temp })).status, 401, '임시 비밀번호는 더 쓸 수 없다');
  for (const hash of await s.db.passes()) assert.match(hash, /^pbkdf2-sha256\$/);
  const audit = JSON.stringify(await s.db.audit());
  for (const secret of [temp, FIRST, NEXT]) assert.ok(!audit.includes(secret), '기록에 비밀번호가 남았다');
});

test('새 비밀번호 칸으로 관리자 · 공용 비밀번호를 맞혀 볼 수 없다 (같아도 다르다는 티를 내지 않는다)', async () => {
  const s = await withAdmin();
  await s.person('minsu');
  for (const guess of [ROOT, 'team-password']) {
    assert.equal((await s.login({ id: 'minsu', password: NEXT, newPassword: guess })).status, 200);
    assert.equal((await s.login({ id: 'minsu', password: guess, newPassword: NEXT })).status, 200);
  }
});

test('임시 비밀번호는 기한이 지나면 쓸 수 없고, 다시 재설정하면 된다', async () => {
  const s = await withAdmin();
  const added = await s.admin('POST', 'add', { id: 'minsu', name: '민수' });
  await s.db.expireTemp(added.body.user.id);
  for (const body of [{}, { newPassword: NEXT }]) {
    const late = await s.login({ id: 'minsu', password: added.body.tempPassword, ...body });
    assert.deepEqual([late.status, late.body.code, late.body.token], [403, 'temp_expired', undefined]);
  }
  const reset = await s.admin('POST', 'reset', { id: added.body.user.id });
  assert.equal((await s.login({ id: 'minsu', password: reset.body.tempPassword, newPassword: NEXT })).status, 200);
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

test('중지 · 비밀번호 재설정 · 배정 변경은 이미 로그인한 사람에게 바로 듣는다', async () => {
  const s = await withAdmin();
  const min = await s.person('minsu', { accounts: [TAG_A] });
  assert.equal((await s.admin('POST', 'update', { id: min.id, accounts: [TAG_B], dailyCredits: 5 })).status, 200);
  let pass = await s.users.passOf(min.token);
  assert.deepEqual([pass.user.accounts, pass.user.dailyCredits], [[TAG_B], 5]);
  await s.admin('POST', 'update', { id: min.id, accounts: [], dailyCredits: null });
  pass = await s.users.passOf(min.token);
  assert.deepEqual([pass.user.accounts, pass.user.dailyCredits], [[], null]);

  await s.admin('POST', 'update', { id: min.id, active: false });
  assert.equal(await s.users.passOf(min.token), null, '중지하면 바로 막힌다');
  const stopped = await s.login({ id: 'minsu', password: NEXT });
  assert.deepEqual([stopped.status, stopped.body.code, stopped.body.token], [403, 'stopped', undefined]);
  await s.admin('POST', 'update', { id: min.id, active: true });
  assert.equal(await s.users.passOf(min.token), null, '다시 켜도 옛 통행증은 살아나지 않는다');

  const again = (await s.login({ id: 'minsu', password: NEXT })).body.token;
  assert.ok(await s.users.passOf(again));
  const reset = await s.admin('POST', 'reset', { id: min.id });
  assert.equal(await s.users.passOf(again), null, '재설정하면 바로 막힌다');
  assert.equal((await s.login({ id: 'minsu', password: NEXT })).status, 401, '옛 비밀번호');
  assert.equal((await s.login({ id: 'minsu', password: reset.body.tempPassword })).body.mustChange, true);
});

test('관리 기능: 로그인하지 않은 사람 · 일반 사용자 · 공용 통행증은 모두 막힌다', async () => {
  const s = await withAdmin();
  const min = await s.person('minsu');
  const routes = [['GET', 'list'], ['POST', 'add', { id: 'x1', name: 'x' }], ['POST', 'update', { id: min.id, role: 'admin' }], ['POST', 'reset', { id: '1' }], ['POST', 'team-login', { enabled: false }]];
  for (const [method, rest, body] of routes) {
    for (const [auth, status] of [[undefined, 401], ['mk2.1.1.1.x', 401], [ROOT, 401], ['team-pass', 403], [min.token, 403]]) {
      assert.equal((await s.call(method, rest, { auth, body })).status, status, `${rest} ${auth}`);
    }
  }
  assert.equal((await s.users.passOf(min.token)).user.role, 'user');
  for (const rest of ['__proto__', 'constructor', 'nope']) assert.equal((await s.admin('GET', rest)).status, 404);
  // 관리자에서 빼면 그 사람의 다음 관리 요청부터 막힌다
  const second = await s.person('second', { role: 'admin' });
  assert.equal((await s.call('GET', 'list', { auth: second.token })).status, 200);
  await s.admin('POST', 'update', { id: second.id, role: 'user' });
  assert.equal((await s.call('GET', 'list', { auth: second.token })).status, 403);
});

test('마지막 관리자는 중지하거나 뺄 수 없다. 이상한 값은 받지 않는다', async () => {
  const s = await withAdmin();
  const { users: all } = (await s.admin('GET', 'list')).body;
  assert.ok(!JSON.stringify(all).includes('pbkdf2'), '목록에 해시가 나간다');
  const { id } = all[0];
  assert.equal((await s.admin('POST', 'update', { id, active: false })).status, 409);
  assert.equal((await s.admin('POST', 'update', { id, role: 'user' })).status, 409);
  const bad = [{ id }, { id, role: 'root' }, { id, active: 'no' }, { id, accounts: 'x' }, { id, accounts: ['main'] }, { id, dailyCredits: -1 }, { id, dailyCredits: '5' }, { id, name: '' }, { id: 'x', name: 'a' }];
  for (const body of bad) assert.equal((await s.admin('POST', 'update', body)).status, 400, JSON.stringify(body));
  assert.equal((await s.admin('POST', 'update', { id: '999', name: 'a' })).status, 404);
  for (const login of ['a', 'has space', 'a@b.com', '-x', 'x'.repeat(33), '%%%']) assert.equal((await s.admin('POST', 'add', { id: login, name: 'a' })).status, 400, login);
  assert.equal((await s.admin('POST', 'add', { id: 'BOSS', name: 'a' })).status, 409);
});

test('공용 비밀번호: 끄면 이미 내준 공용 통행증도 바로 막히고, 다시 켤 수 있다', async () => {
  const s = await withAdmin();
  assert.deepEqual([(await s.users.passOf('team-pass')).user, await s.users.teamLoginOn()], [null, true]);
  assert.equal((await s.admin('POST', 'team-login', { enabled: 'no' })).status, 400);
  assert.deepEqual((await s.admin('POST', 'team-login', { enabled: false })).body, { teamLogin: false });
  assert.equal(await s.users.passOf('team-pass'), null);
  assert.deepEqual((await s.options()).body, { teamLogin: false, setup: false });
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
  // 없는 아이디와 틀린 비밀번호의 답이 같다
  const [a, b] = [await s.login({ id: 'nobody', password: 'wrong-one' }), await s.login({ id: 'jiyoung', password: 'wrong-one' })];
  assert.deepEqual([a.status, a.body], [b.status, b.body]);
  for (let i = 0; i < 18; i += 1) await s.login({ id: `ghost${i}`, password: 'wrong-one' });
  assert.equal((await s.login({ id: 'jiyoung', password: NEXT })).status, 429, '한 곳에서 여러 아이디를 두드리면 그 곳이 잠긴다');
  // 여러 곳에서 한 아이디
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
  assert.deepEqual((await s.options()).body, { teamLogin: true, setup: false });
  assert.ok(await s.users.passOf('team-pass'));
  assert.equal(await s.users.passOf(s.boss), null);
  s.db.sql.broken = '08006';
  await assert.rejects(s.users.passOf('team-pass'));
  await assert.rejects(s.users.passOf(s.boss));
  await assert.rejects(s.users.teamLoginOn());
});
