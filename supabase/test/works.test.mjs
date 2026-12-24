// 내 작업 기록(works.ts) 시험 — 진짜 DB 에는 닿지 않는다 (가짜 표). 물음마다 사람 번호가 붙는지도 여기서 본다
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeWorks, PERSON_BYTES, PERSON_DAILY_BYTES, PERSON_DAILY_NEW, PHOTO_MAX } from '../functions/seedance-maker/works.ts';

const sha = (t) => createHash('sha256').update(t).digest('hex');
const PIC = 'data:image/png;base64,QUJDRA==', KEY = 'work-aaaaaaaa';
function setup() {
  const works = new Map(), photos = new Map();
  const at = (me, key) => `${me}|${key}`;
  const sql = async (strings, ...v) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    if (sql.fail) throw Object.assign(new Error('x'), { code: sql.fail });
    assert.match(q, /user_id/, `사람을 가리지 않는 물음: ${q}`);
    if (q.startsWith('select id, key, tab')) return [...works.values()].filter((r) => r.me === v[0] && !r.removed).sort((a, b) => b.id - a.id).slice(0, v.at(-1)).map((r) => ({ ...r, updated_at: new Date(1e12 + r.id), mark: '2026-12-24 01:02:03.123456+00' }));
    if (q.startsWith('select key, tab, title')) { const r = works.get(at(v[0], v[1])); return r && !r.removed ? [{ ...r, updated_at: new Date(1e12) }] : []; }
    if (q.startsWith('select coalesce(sum(bytes) filter (where key')) return [{ total: String(sql.total || 0), fresh: sql.fresh || 0 }];
    if (q.startsWith('insert into maker.works')) {
      const [me, key, tab, title, body, bytes, base] = v, old = works.get(at(me, key));
      if (!old) { works.set(at(me, key), { id: works.size + 1, me, key, tab, title, body, bytes, rev: 1 }); return [{ rev: 1 }]; }
      if (old.rev !== base || old.removed || old.tab !== tab) return [];
      Object.assign(old, { title, body, bytes, rev: old.rev + 1 });
      return [{ rev: old.rev }];
    }
    if (q.startsWith('select rev, removed_at')) { const r = works.get(at(v[1], v[2])); return r ? [{ rev: r.rev, removed_at: r.removed ? new Date() : null, same: r.body === v[0] }] : []; }
    if (q.startsWith('select hash from maker.work_photos')) return JSON.parse(v[1]).filter((h) => photos.has(at(v[0], h))).map((hash) => ({ hash }));
    if (q.startsWith('select coalesce(sum(bytes), 0)')) return [{ total: String(sql.total || 0), today: String(sql.today || 0) }];
    if (q.startsWith('insert into maker.work_photos')) { photos.set(at(v[0], v[1]), v[2]); return []; }
    if (q.startsWith('select body from maker.work_photos')) { const b = photos.get(at(v[0], v[1])); return b ? [{ body: b }] : []; }
    if (q.startsWith('update maker.works set removed_at')) { const r = works.get(at(v[0], v[1])), undo = q.includes('= null'); if (!r || !!r.removed !== undo) return []; r.removed = !undo; r.rev++; return [{ rev: r.rev }]; }
    throw new Error(`모르는 쿼리: ${q}`);
  };
  const api = makeWorks({
    db: () => sql,
    json: (req, status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: extra }),
    text: (req, body) => new Response(body),
    passOf: async (t) => (t === 'A' ? { user: { id: 1 } } : t === 'B' ? { user: { id: 2 } } : t === 'team' ? { user: null } : null),
    sha256: async (t) => new Uint8Array(createHash('sha256').update(t).digest()),
  });
  const call = async (who, method, path, body) => {
    const url = new URL(`https://x.test/works/${path}`);
    const res = await api.route(new Request(url, { method, headers: { authorization: `Bearer ${who}` }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }), url.pathname.slice('/works/'.length), url);
    const text = await res.text();
    let j = null; try { j = JSON.parse(text); } catch { /* 글 */ }
    return { status: res.status, text, ...j };
  };
  const save = (who, more = {}) => call(who, 'POST', 'save', { key: KEY, tab: 'chat', title: '비 오는 골목', base: 0, body: '{"a":1}', photos: [], ...more });
  return { sql, works, photos, call, save };
}

test('들어온 사람만 · 공용 비밀번호로는 저장하지 않는다', async () => {
  const s = setup();
  assert.equal((await s.save('nobody')).status, 401);
  const team = await s.save('team');
  assert.deepEqual([team.status, team.code], [403, 'own_login']);
  assert.equal(s.works.size, 0);
});

test('저장하고 목록에서 다시 연다 — 다른 사람에게는 보이지도 열리지도 않는다', async () => {
  const s = setup();
  assert.deepEqual([(await s.save('A')).rev, (await s.save('A', { base: 1, body: '{"a":2}' })).rev], [1, 2]);
  const list = await s.call('A', 'GET', 'list');
  assert.deepEqual(list.items.map((i) => [i.key, i.tab, i.title, i.rev]), [[KEY, 'chat', '비 오는 골목', 2]]);
  assert.equal(list.next, null);
  assert.equal((await s.call('A', 'GET', `item?key=${KEY}`)).body, '{"a":2}');
  assert.deepEqual((await s.call('B', 'GET', 'list')).items, []);
  assert.equal((await s.call('B', 'GET', `item?key=${KEY}`)).status, 404);
  await s.call('B', 'POST', 'remove', { key: KEY });
  await s.save('B', { body: '{"b":1}' });   // 같은 번호라도 서로 다른 줄
  assert.equal((await s.call('A', 'GET', `item?key=${KEY}`)).body, '{"a":2}');
});

test('다른 기기에서 먼저 고쳤으면 덮어쓰지 않는다. 답을 못 받아 다시 보낸 같은 내용은 받아 준다', async () => {
  const s = setup();
  await s.save('A'); await s.save('A', { base: 1, body: '{"phone":1}' });
  const late = await s.save('A', { base: 1, body: '{"pc":1}' });
  assert.deepEqual([late.status, late.code, late.rev], [409, 'changed', 2]);
  assert.equal((await s.call('A', 'GET', `item?key=${KEY}`)).body, '{"phone":1}');
  const again = await s.save('A', { base: 1, body: '{"phone":1}' });
  assert.deepEqual([again.status, again.rev], [200, 2]);
});

test('지우면 목록에서 사라지고 되돌릴 수 있다. 열려 있던 다른 기기가 몰래 되살리지 못한다', async () => {
  const s = setup();
  await s.save('A');
  await s.call('A', 'POST', 'remove', { key: KEY });
  assert.deepEqual((await s.call('A', 'GET', 'list')).items, []);
  const old = await s.save('A', { base: 1, body: '{"x":1}' });
  assert.deepEqual([old.status, old.removed], [409, true]);
  await s.call('A', 'POST', 'remove', { key: KEY, undo: true });
  assert.equal((await s.call('A', 'GET', 'list')).items[0].rev, 3);
});

test('사진: 없는 것만 올리게 하고, 번호가 내용과 같아야 하며, 본인 것만 연다', async () => {
  const s = setup(), hash = sha(PIC);
  assert.deepEqual((await s.save('A', { photos: [hash, 'nope'] })).missing, [hash]);
  assert.equal((await s.call('A', 'POST', `photo?hash=${'0'.repeat(64)}`, PIC)).status, 400);
  assert.equal((await s.call('A', 'POST', `photo?hash=${sha('<script>')}`, '<script>')).status, 400);
  assert.equal((await s.call('A', 'POST', `photo?hash=${hash}`, PIC)).status, 200);
  assert.deepEqual((await s.save('A', { photos: [hash] })).missing, []);
  assert.equal((await s.call('A', 'GET', `photo?hash=${hash}`)).text, PIC);
  assert.equal((await s.call('B', 'GET', `photo?hash=${hash}`)).status, 404);
});

test('이상한 요청 · 꽉 찬 자리 · 표가 없을 때를 까닭과 함께 알린다', async () => {
  const s = setup();
  for (const bad of [{ key: 'a b' }, { tab: 'edit' }, { body: 'not json' }, { body: 3 }]) assert.equal((await s.save('A', bad)).status, 400);
  assert.equal((await s.call('A', 'POST', 'save', '[]')).status, 400);
  assert.equal((await s.call('A', 'POST', `photo?hash=${sha('x')}`, 'x'.repeat(PHOTO_MAX + 1))).status, 413);
  s.sql.total = PERSON_BYTES; assert.equal((await s.save('A')).code, 'full'); s.sql.total = 0;
  s.sql.fresh = PERSON_DAILY_NEW; assert.equal((await s.save('A')).code, 'full'); s.sql.fresh = 0;
  s.sql.today = PERSON_DAILY_BYTES; assert.equal((await s.call('A', 'POST', `photo?hash=${sha(PIC)}`, PIC)).code, 'full');
  s.sql.fail = '42P01'; assert.deepEqual([(await s.call('A', 'GET', 'list')).status, (await s.call('A', 'GET', 'list')).code], [503, 'not_ready']);
  s.sql.fail = '08006'; await assert.rejects(s.call('A', 'GET', 'list'));   // 다른 오류는 숨기지 않는다 (index.ts 가 502 로)
});

test('제목은 한 줄로, 깨진 글자 없이', async () => {
  const s = setup();
  await s.save('A', { title: `  비\n오는\u0000 골목 \uD800 ${'가'.repeat(300)}` });
  const { title } = [...s.works.values()][0];
  assert.ok(title.startsWith('비 오는 골목') && title.length <= 120 && title.isWellFormed());
});

test('목록의 때는 글로 보낸 뒤 바꾼다 — 바로 ::timestamptz 로 보내면 드라이버가 infinity 에서 멈춘다', () => {
  const source = readFileSync(new URL('../functions/seedance-maker/works.ts', import.meta.url), 'utf8');
  assert.match(source, /\$\{at\}::text::timestamptz/);
  assert.doesNotMatch(source, /\$\{[^}]+\}::timestamptz/);
});
