// 사진이 많은 요청 다루기(bigbody.ts) 시험 — node --test supabase/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rewrite, MAX_BODY } from '../functions/seedance-maker/bigbody.ts';

const enc = (body) => new TextEncoder().encode(JSON.stringify(body));
const dec = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const photo = (n, size) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${String.fromCharCode(65 + (n % 26)).repeat(size)}` } });

test('DeepSeek 공식 한도(48MiB)까지 받는다', () => assert.equal(MAX_BODY, 50331648));

test('사진은 그대로, 나머지만 고친다 (한글 · 따옴표 · 짧은 base64 도 그대로)', () => {
  const body = { model: 'm', max_tokens: 9, messages: [{ role: 'user', content: [{ type: 'text', text: '사진;base64,"첫째"\\ 😀; 끝' }, photo(0, 5000), photo(1, 10), photo(2, 3000)] }] };
  const out = dec(rewrite(enc(body), (b) => { b.max_tokens = 5; }));
  assert.deepEqual(out, { ...body, max_tokens: 5 });
});

test('고치는 쪽은 사진 글자를 받지 않는다', () => {
  let seen = '';
  rewrite(enc({ messages: [photo(0, 200000)] }), (b) => { seen = JSON.stringify(b); });
  assert.ok(seen.length < 500);
});

test('사진 600장 · 46MB 도 다룬다', () => {
  const body = { messages: [{ role: 'user', content: Array.from({ length: 600 }, (_, i) => photo(i, 76000)) }] };
  const out = rewrite(enc(body), () => {});
  assert.deepEqual(dec(out), body);
});

test('JSON 이 아니면 null, 막는 까닭이 있으면 그 글', () => {
  assert.equal(rewrite(new TextEncoder().encode('아니다'), () => {}), null);
  assert.equal(rewrite(new TextEncoder().encode('[1]'), () => {}), null);
  assert.equal(rewrite(enc({ model: 'x' }), () => '안 된다'), '안 된다');
});
