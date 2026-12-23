// 대화 기록(convo.ts) 시험 — Node 가 .ts 의 타입 표기를 지우고 바로 돈다 (Node 23.6+). 진짜 DB·Supabase 에는 닿지 않는다
//   node --test supabase/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanLog, redact, parseExportQuery, makeConvo, summarize, CONVO_DAILY_NEW, CONVO_DAILY_NEW_PER_BROWSER, CONVO_DAILY_BYTES, CONVO_MAX_BODY } from '../functions/seedance-maker/convo.ts';

const PASS = `mk1.${Date.now() + 3600_000}.${'a'.repeat(64)}`;
const ADMIN = 'admin-pass-0123456789';

const NAMES = { 7: '가람', 9: '나래' };   // 가짜 사람 (maker.users)
const PASS_OF = { 'mk2.user7': 7, 'mk2.user9': 9 };
/* 가짜 DB: 표 둘(convo_logs · login_attempts)을 메모리에 두고, 쿼리 글로 무엇을 하는지 알아본다 */
function fakeDb() {
  const logs = new Map();
  const attempts = [];
  let nextId = 1;
  const queries = [];
  const sql = async (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ text, values });
    if (text.startsWith('select not exists')) {
      const mine = [...logs.values()].filter((r) => r.browser_id === values[1]).length;
      const size = [...logs.values()].reduce((sum, r) => sum + r.bytes, 0);
      return [{ fresh: !logs.has(values[0]), today: sql.today ?? logs.size, mine: sql.mine ?? mine, size: String(sql.size ?? size) }];
    }
    if (text.startsWith('insert into maker.convo_logs')) {
      // 진짜 postgres.js 는 ::jsonb 자리에 넣은 글자를 JSON 으로 한 번 더 감싼다 → ::text::jsonb 로 받아야 객체로 저장된다
      if (!text.includes('?::text::jsonb')) throw new Error('data 를 ::text::jsonb 로 받지 않음 — 실제 DB 에서는 글자 한 덩어리로 저장된다');
      const withUser = text.includes('user_id');
      if (withUser && sql.noUserColumn) throw Object.assign(new Error('column "user_id" does not exist'), { code: '42703' });
      const [session, browser, tab, ctx, startedAt, turns, data, bytes, uid] = values;
      const user_id = withUser && uid != null ? uid : null;
      const old = logs.get(session);
      if (!old) logs.set(session, { id: nextId++, session_id: session, browser_id: browser, tab, ctx, started_at: startedAt, updated_at: new Date(), turns, data: JSON.parse(data), bytes, user_id });
      else if (old.browser_id === browser) Object.assign(old, { tab, ctx, turns, data: JSON.parse(data), bytes, updated_at: new Date(), user_id: user_id ?? old.user_id });
      return [];
    }
    if (text.startsWith('select pg_advisory_xact_lock')) return [];
    if (text.startsWith('select count(*) filter (where client = ? and at')) {
      const bad = attempts.filter((a) => a.client.startsWith('admin:') && !a.ok);
      return [{ fails: bad.filter((a) => a.client === values[0]).length, all: bad.length + (sql.adminElsewhere || 0) }];
    }
    if (text.startsWith('insert into maker.login_attempts')) { attempts.push({ client: values[0], ok: values[1] }); return []; }
    if (text.startsWith('select l.user_id, coalesce') || text.startsWith('select l.user_id as made_user')) {
      if (sql.noUserColumn) throw Object.assign(new Error('no column'), { code: '42703' });
      const eventsQuery = text.includes('made_user');
      const groups = new Map();
      for (const r of logs.values()) {
        const browser = r.user_id == null ? r.browser_id : '';
        for (const type of eventsQuery ? (r.data.events || []).map((e) => e.type) : ['']) {
          const key = [r.user_id, browser, r.tab, type].join('|');
          const g = groups.get(key) || { user_id: r.user_id, made_user: r.user_id, user_name: NAMES[r.user_id] || '', browser, tab: r.tab, type, n: 0, convos: 0, turns: 0, last: r.updated_at };
          g.n++; g.convos++; g.turns += r.turns; if (r.updated_at > g.last) g.last = r.updated_at;
          groups.set(key, g);
        }
      }
      return [...groups.values()];
    }
    if (text.startsWith('select l.id, l.session_id')) {
      if (sql.noUserColumn) throw Object.assign(new Error('no column'), { code: '42703' });
      const [tab1, tab2] = values;
      const user = values[values.length - 7];
      const browserOnly = values[values.length - 5];
      const before = values[values.length - 3];
      const limit = values[values.length - 1];
      return [...logs.values()]
        .filter((r) => (!tab1 || r.tab === tab2) && (!before || r.id < before) && (!user || r.user_id === user) && (!browserOnly || (r.user_id == null && r.browser_id === browserOnly)))
        .sort((a, b) => b.id - a.id)
        .slice(0, limit)
        .map((r) => ({ ...r, user_name: NAMES[r.user_id] || '' }));
    }
    throw new Error(`모르는 쿼리: ${text}`);
  };
  sql.begin = async (fn) => fn(sql);
  return { sql, logs, attempts, queries };
}

const enc = new TextEncoder();
async function sha256(text) { return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))); }
function sameBytes(a, b) { return a.length === b.length && a.every((x, i) => x === b[i]); }
function setup(envOver = {}) {
  const db = fakeDb();
  const envs = { MAKER_PASSWORD: 'team-password', MAKER_ADMIN_PASSWORD: ADMIN, ...envOver };
  const convo = makeConvo({
    db: () => db.sql,
    json: (req, status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...extra } }),
    tokenValid: async (t) => t === PASS || t in PASS_OF,
    userOf: async (t) => { if (envs.USER_LOOKUP_FAILS) throw new Error('잠깐 못 읽음'); return t in PASS_OF ? { id: PASS_OF[t] } : null; },
    env: (n) => envs[n] || '',
    sha256, sameBytes,
    clientId: async () => 'client-1',
  });
  const call = async (method, rest, { body, auth, query = '' } = {}) => {
    const url = new URL(`https://x.test/functions/v1/seedance-maker/convo/${rest}${query}`);
    const req = new Request(url, { method, headers: auth ? { Authorization: `Bearer ${auth}` } : {}, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const res = await convo.route(req, rest, url);
    return { status: res.status, body: await res.json() };
  };
  return { db, call };
}
const LOG = (over = {}) => ({
  session: 'sess-0000-aaaa', browser: 'brow-0000-bbbb', tab: 'music', ctx: '', startedAt: Date.now() - 60_000,
  messages: [
    { role: 'user', text: '잔잔한 피아노 BGM', at: Date.now() - 50_000 },
    { role: 'assistant', text: '좋아요, 이렇게 정했어요' },
    { role: 'user', text: '이게 아니라 더 밝게' },
  ],
  final: { style: 'bright piano', lyrics: '' },
  events: [{ type: 'music_make', at: Date.now(), detail: { model: 'V6', duration: 60 } }],
  choices: { model: 'V6' },
  ...over,
});

test('비밀처럼 보이는 글자는 지운다 — 통행증·키·비밀번호·사진 데이터', () => {
  const text = [
    `통행증 ${PASS}`,
    'DeepSeek 키 sk-abcdef1234567890abcdef',
    'Gemini AIzaSyA1234567890abcdefghijklmnop',
    'Authorization: Bearer abc.def.ghijklmnop',
    '비밀번호는 hunter22!',
    'password: s3cr3tValue',
    'api key = zzzzzzzz',
    '사진 data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
    'ghp_abcdefghijklmnopqrstuvwxyz0123',
    '키 0123456789abcdef0123456789abcdef',
    '토큰: Abc123Def456',
  ].join('\n');
  const out = redact(text);
  for (const leak of [PASS, 'sk-abcdef', 'AIzaSy', 'abc.def.ghijklmnop', 'hunter22', 's3cr3tValue', 'zzzzzzzz', 'iVBORw0K', 'ghp_abc', '0123456789abcdef0123', 'Abc123Def456']) assert.ok(!out.includes(leak), `${leak} 가 남았다:\n${out}`);
  // 보통 말은 그대로 — 「secret」·「암호」·「토큰」이 들어간 창작 문장도
  for (const plain of ['키가 큰 남자가 비 오는 골목을 걷는다', '雨夜的胡同，男人慢慢走', 'secret garden 분위기로', '암호 해독하는 장면', '토큰 모으는 게임 광고', 'password 입력창이 보이는 화면', 'cinematic, slow-motion, warm-light, film-grain, shallow-depth-of-field']) assert.equal(redact(plain), plain);
});

test('비밀 지우기는 아주 긴 이상한 글에서도 빠르다', () => {
  const N = 200_000, fill = (s) => s.repeat(Math.ceil(N / s.length));
  for (const text of ['-eyJaaaaaaaa', '-eyJaaaaaaaa.', 'data:a/', 'data:a', 'mk1.1', 'mk2.1.', 'Bearer ', 'sk-', 'AIza', 'ghp_', '비밀 ', 'token ', 'token:', 'api ', '0a', 'a-'].map(fill)
    .concat([`Bearer${' '.repeat(N)}`, `비밀${' '.repeat(N)}`, `token${' '.repeat(N / 2)}:${' '.repeat(N / 2)}`, `${'0a'.repeat(N / 2)}g`, `data:a/b;base64,${' '.repeat(N)}`])) {
    const t0 = performance.now();
    redact(text);
    assert.ok(performance.now() - t0 < 700, `${JSON.stringify(text.slice(0, 24))} ${Math.round(performance.now() - t0)}ms`);
  }
  assert.equal(redact('키 eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeK 끝'), '키 [토큰 뺌] 끝');
  const weird = 'ab-'.repeat(7000) + '!';
  const t0 = performance.now();
  redact(weird);
  cleanLog(LOG({ messages: [{ role: 'user', text: weird }] }));
  assert.ok(performance.now() - t0 < 300, `${Math.round(performance.now() - t0)}ms`);
});

test('기록 검사: 번호·탭·대화가 맞아야 하고, 파일은 이름·크기만 남는다', () => {
  assert.equal(cleanLog(null).ok, false);
  assert.equal(cleanLog(LOG({ session: 'x' })).ok, false);
  assert.equal(cleanLog(LOG({ tab: 'results' })).ok, false);
  assert.equal(cleanLog(LOG({ messages: [] })).ok, false);
  assert.equal(cleanLog(LOG({ messages: [{ role: 'assistant', text: '분석 결과', extra: { card: { style: 'x', apiKey: 'sk-zz' } } }] })).ok, true);   // 업그레이드: AI 분석만 있어도 받는다
  assert.equal(cleanLog(LOG({ messages: [{ role: 'assistant', text: 'a', extra: { card: { apiKey: 'sk-zz' } } }] })).row.data.messages[0].extra.card.apiKey, '[뺌]');
  const r = cleanLog(LOG({
    messages: [{ role: 'user', text: '이 사진처럼', files: [{ name: 'a.png', size: 1234, type: 'image/png', data: 'data:image/png;base64,AAAA' }] }, { role: 'system', text: '버린다' }],
    choices: { model: 'V6', apiKey: 'sk-zzz', nested: { token: 'x' } },
  }));
  assert.ok(r.ok);
  assert.deepEqual(r.row.data.messages, [{ role: 'user', text: '이 사진처럼', files: [{ name: 'a.png', size: 1234, type: 'image/png' }] }]);
  assert.equal(r.row.data.choices.apiKey, '[뺌]');
  assert.equal(r.row.data.choices.nested.token, '[뺌]');
  assert.equal(r.row.turns, 1);
});

test('기록 검사: 아주 긴 대화는 처음과 끝을 남기고, 긴 글은 줄인다', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `말 ${i}` }));
  const r = cleanLog(LOG({ messages: many }));
  assert.ok(r.ok);
  assert.equal(r.row.data.messages.length, 400);
  assert.equal(r.row.data.messages[0].text, '말 0');
  assert.equal(r.row.data.messages[399].text, '말 499');
  const long = cleanLog(LOG({ messages: [{ role: 'user', text: '가'.repeat(30000) }] }));
  assert.ok(long.row.data.messages[0].text.length < 20100);
  assert.match(long.row.data.messages[0].text, /자 줄임/);
});

test('/convo/log: 통행증이 있어야 남기고, 같은 기록 번호는 새 내용으로 바꾼다', async () => {
  const { db, call } = setup();
  assert.equal((await call('POST', 'log', { body: LOG() })).status, 401);
  assert.equal((await call('POST', 'log', { body: LOG(), auth: 'sk-own-key' })).status, 401);
  assert.equal((await call('POST', 'log', { body: LOG(), auth: PASS })).status, 200);
  assert.equal(db.logs.size, 1);
  const more = LOG();
  more.messages.push({ role: 'assistant', text: '밝게 바꿨어요' }, { role: 'user', text: '이대로 만들어 줘' });
  assert.equal((await call('POST', 'log', { body: more, auth: PASS })).status, 200);
  assert.equal(db.logs.size, 1);
  const row = db.logs.get('sess-0000-aaaa');
  assert.equal(row.turns, 3);
  assert.equal(row.data.messages.at(-1).text, '이대로 만들어 줘');
  assert.equal(row.data.events[0].type, 'music_make');
});

test('/convo/log: 다른 브라우저는 남의 기록 번호로 덮어쓰지 못한다', async () => {
  const { db, call } = setup();
  await call('POST', 'log', { body: LOG(), auth: PASS });
  await call('POST', 'log', { body: LOG({ browser: 'other-browser-1', messages: [{ role: 'user', text: '덮어쓰기' }] }), auth: PASS });
  assert.equal(db.logs.get('sess-0000-aaaa').data.messages[0].text, '잔잔한 피아노 BGM');
});

test('/convo/log: 틀린 본문·큰 본문·하루 상한', async () => {
  const { db, call } = setup();
  assert.equal((await call('POST', 'log', { body: '{not json', auth: PASS })).status, 400);
  assert.equal((await call('POST', 'log', { body: LOG({ tab: 'nope' }), auth: PASS })).status, 400);
  assert.equal((await call('POST', 'log', { body: 'x'.repeat(CONVO_MAX_BODY + 1), auth: PASS })).status, 413);
  db.sql.today = CONVO_DAILY_NEW;
  assert.equal((await call('POST', 'log', { body: LOG(), auth: PASS })).status, 429);
  assert.equal(db.logs.size, 0);
  db.sql.today = 0; db.sql.mine = CONVO_DAILY_NEW_PER_BROWSER;            // 한 브라우저가 하루에 너무 많이
  assert.equal((await call('POST', 'log', { body: LOG(), auth: PASS })).status, 429);
  db.sql.mine = 0;
  assert.equal((await call('POST', 'log', { body: LOG(), auth: PASS })).status, 200);
  db.sql.mine = CONVO_DAILY_NEW_PER_BROWSER;                              // 이미 있는 기록을 늘리는 건 된다
  assert.equal((await call('POST', 'log', { body: LOG({ messages: LOG().messages.concat({ role: 'user', text: '하나 더' }) }), auth: PASS })).status, 200);
  db.sql.size = CONVO_DAILY_BYTES;                                         // 하루 크기 합이 넘으면 늘리기도 멈춘다
  assert.equal((await call('POST', 'log', { body: LOG(), auth: PASS })).status, 429);
});

test('/convo/export: 관리자 비밀번호로만 열리고, 통행증·팀 비밀번호로는 안 된다', async () => {
  const { call } = setup();
  await call('POST', 'log', { body: LOG(), auth: PASS });
  await call('POST', 'log', { body: LOG({ session: 'sess-1111-cccc', tab: 'chat' }), auth: PASS });
  assert.equal((await call('GET', 'export')).status, 401);
  assert.equal((await call('GET', 'export', { auth: PASS })).status, 401);
  assert.equal((await call('GET', 'export', { auth: 'team-password' })).status, 401);
  const all = await call('GET', 'export', { auth: ADMIN });
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.items.map((i) => i.tab), ['chat', 'music']);
  assert.equal(all.body.items[1].data.messages[2].text, '이게 아니라 더 밝게');
  const music = await call('GET', 'export', { auth: ADMIN, query: '?tab=music' });
  assert.deepEqual(music.body.items.map((i) => i.session), ['sess-0000-aaaa']);
  const page = await call('GET', 'export', { auth: ADMIN, query: '?limit=1' });
  assert.equal(page.body.items.length, 1);
  assert.equal(page.body.next, page.body.items[0].id);
  const page2 = await call('GET', 'export', { auth: ADMIN, query: `?limit=1&before=${page.body.next}` });
  assert.deepEqual(page2.body.items.map((i) => i.tab), ['music']);
  assert.equal(page2.body.next, null);
});

test('/convo/export: 한 번에 너무 크면 거기서 끊고 다음으로 넘긴다', async () => {
  const { db, call } = setup();
  for (const s of ['sess-aaaa-0001', 'sess-aaaa-0002', 'sess-aaaa-0003']) await call('POST', 'log', { body: LOG({ session: s }), auth: PASS });
  for (const row of db.logs.values()) row.bytes = 15 * 1024 * 1024;
  const first = await call('GET', 'export', { auth: ADMIN });
  assert.equal(first.body.items.length, 1);
  assert.equal(first.body.next, first.body.items[0].id);
});

test('/convo/export: 다섯 번 틀리면 잠기고, 비밀번호가 없거나 팀 비밀번호와 같으면 열지 않는다', async () => {
  const { call } = setup();
  for (let i = 0; i < 5; i++) assert.equal((await call('GET', 'export', { auth: `wrong-${i}` })).status, 401);
  assert.equal((await call('GET', 'export', { auth: ADMIN })).status, 429);
  const spread = setup();                                                  // 여러 곳에서 나눠 틀려도 모두 합쳐 많으면 잠긴다
  spread.db.sql.adminElsewhere = 20;
  assert.equal((await spread.call('GET', 'export', { auth: ADMIN })).status, 429);
  assert.equal((await setup({ MAKER_ADMIN_PASSWORD: '' }).call('GET', 'export', { auth: '' })).status, 503);
  assert.equal((await setup({ MAKER_ADMIN_PASSWORD: 'team-password' }).call('GET', 'export', { auth: 'team-password' })).status, 503);
  assert.equal((await setup({ MAKER_ADMIN_PASSWORD: 'short' }).call('GET', 'export', { auth: 'short' })).status, 503);
});

test('내보내기 거르기 값 읽기', () => {
  const q = (s) => parseExportQuery(new URL(`https://x.test/e${s}`));
  assert.deepEqual(q(''), { tab: '', from: '', to: '', limit: 20, before: 0, user: 0, browser: '' });
  assert.deepEqual(q('?tab=board&from=2026-12-01&to=2026-12-09&limit=999&before=77'), { tab: 'board', from: '2026-12-01', to: '2026-12-09', limit: 50, before: 77, user: 0, browser: '' });
  assert.deepEqual(q('?tab=evil&from=12/01&limit=-3'), { tab: '', from: '', to: '', limit: 1, before: 0, user: 0, browser: '' });
  assert.deepEqual(q('?from=2026-02-31&to=2026-13-01&before=1e20'), { tab: '', from: '', to: '', limit: 20, before: 0, user: 0, browser: '' });   // 달력에 없는 날 · 너무 큰 번호
});

test('없는 기록 경로는 404', async () => {
  const { call } = setup();
  assert.equal((await call('GET', 'log')).status, 404);
  assert.equal((await call('POST', 'nothing')).status, 404);
});

/* 2026-12-18: 기록에 「누가」를 남긴다 — 어떤 사람이 어떤 탭에서 무엇을 했는지 관리자가 본다 */
test('/convo/log: 사람별 계정으로 로그인한 기록에는 그 사람이 남고, 공용 비밀번호 기록에는 없다 · 한 번 적힌 사람은 지워지지 않는다', async () => {
  const { db, call } = setup();
  assert.equal((await call('POST', 'log', { body: LOG(), auth: 'mk2.user7' })).status, 200);
  assert.equal(db.logs.get('sess-0000-aaaa').user_id, 7);
  await call('POST', 'log', { body: LOG(), auth: PASS });                       // 같은 대화를 공용 비밀번호로 이어 씀
  assert.equal(db.logs.get('sess-0000-aaaa').user_id, 7);
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-team' }), auth: PASS });
  assert.equal(db.logs.get('sess-0000-team').user_id, null);
});

test('/convo/log: 사람을 못 알아내도, 새 칸이 아직 없어도 기록은 남는다', async () => {
  const a = setup({ USER_LOOKUP_FAILS: '1' });
  assert.equal((await a.call('POST', 'log', { body: LOG(), auth: 'mk2.user7' })).status, 200);
  assert.equal(a.db.logs.get('sess-0000-aaaa').user_id, null);
  const b = setup();
  b.db.sql.noUserColumn = true;
  assert.equal((await b.call('POST', 'log', { body: LOG(), auth: 'mk2.user7' })).status, 200);
  assert.equal(b.db.logs.size, 1);
  assert.equal((await b.call('GET', 'export', { auth: ADMIN })).status, 503);
  assert.equal((await b.call('GET', 'summary', { auth: ADMIN })).status, 503);
});

test('/convo/export: 기록마다 사람 이름이 붙고, 사람이나 브라우저로 거른다', async () => {
  const { call } = setup();
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-0001' }), auth: 'mk2.user7' });
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-0002', tab: 'chat' }), auth: 'mk2.user9' });
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-0003', browser: 'brow-0000-team' }), auth: PASS });
  const all = await call('GET', 'export', { auth: ADMIN });
  assert.deepEqual(all.body.items.map((i) => [i.userId, i.userName]), [[null, ''], [9, '나래'], [7, '가람']]);
  const one = await call('GET', 'export', { auth: ADMIN, query: '?user=9' });
  assert.deepEqual(one.body.items.map((i) => i.session), ['sess-0000-0002']);
  const anon = await call('GET', 'export', { auth: ADMIN, query: '?browser=brow-0000-team' });
  assert.deepEqual(anon.body.items.map((i) => i.session), ['sess-0000-0003']);
  assert.deepEqual([parseExportQuery(new URL('https://x.test/?user=abc&browser=<b>')).user, parseExportQuery(new URL('https://x.test/?user=abc&browser=<b>')).browser], [0, '']);
});

test('/convo/summary: 관리자만 보고, 사람(없으면 브라우저) × 탭마다 대화 수 · 말 수 · 만든 것을 준다', async () => {
  const { call } = setup();
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-0001' }), auth: 'mk2.user7' });
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-0002' }), auth: 'mk2.user7' });
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-0003', tab: 'chat', events: [] }), auth: 'mk2.user7' });
  await call('POST', 'log', { body: LOG({ session: 'sess-0000-0004', browser: 'brow-0000-team' }), auth: PASS });
  assert.equal((await call('GET', 'summary', { auth: PASS })).status, 401);
  assert.equal((await call('GET', 'summary', { auth: 'mk2.user7' })).status, 401);
  const { status, body } = await call('GET', 'summary', { auth: ADMIN });
  assert.equal(status, 200);
  const me = body.people.find((p) => p.userId === 7);
  assert.deepEqual([me.name, me.convos, me.turns], ['가람', 3, 6]);
  const music = me.tabs.find((x) => x.tab === 'music');
  assert.deepEqual([music.convos, music.made], [2, { music_make: 2 }]);
  assert.deepEqual(me.tabs.find((x) => x.tab === 'chat').made, {});
  const anon = body.people.find((p) => p.userId === null);
  assert.deepEqual([anon.name, anon.browser, anon.convos], ['', 'brow-0000-team', 1]);
});

test('요약 묶기: 최근에 쓴 사람이 먼저, 모르는 줄은 버린다', () => {
  const people = summarize(
    [{ user_id: 1, user_name: 'A', browser: '', tab: 'chat', convos: 1, turns: 2, last: '2026-12-17T00:00:00Z' }, { user_id: 2, user_name: 'B', browser: '', tab: 'music', convos: 1, turns: 1, last: '2026-12-18T00:00:00Z' }],
    [{ made_user: 2, browser: '', tab: 'music', type: 'music_make', n: 3 }, { made_user: 5, browser: '', tab: 'music', type: 'music_make', n: 1 }]);
  assert.deepEqual(people.map((p) => p.name), ['B', 'A']);
  assert.deepEqual(people[0].tabs[0].made, { music_make: 3 });
});
