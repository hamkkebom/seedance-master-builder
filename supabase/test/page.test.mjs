// 링크 열기(page.ts) 시험 — 진짜 인터넷에는 닿지 않는다 (가짜 fetch)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeUrl, parsePage, readPage, visibleText, decodeHtml } from '../functions/seedance-maker/page.ts';

test('열지 않는 주소: 이 컴퓨터 · 사설망 · 클라우드 내부 · http(s) 아닌 것', () => {
  for (const bad of ['http://localhost/x', 'http://127.0.0.1/', 'http://10.1.2.3/', 'http://192.168.0.1/', 'http://172.20.0.1/', 'http://169.254.169.254/latest/meta-data',
    'http://[::1]/', 'file:///etc/passwd', 'ftp://a.com/', 'http://2130706433/', 'http://0x7f000001/', 'http://intranet/', 'http://db.internal/', 'http://user:pw@shop.com/', 'http://shop.com:22/', '아무 글']) {
    assert.equal(safeUrl(bad), null, bad);
  }
  for (const good of ['https://wellbalance.co.kr/product/detail.html?product_no=12', 'http://shop.example.com:8080/a', 'https://8.8.8.8/']) assert.ok(safeUrl(good), good);
});

const SHOP = `<!doctype html><html><head><meta charset="utf-8"><title>써큐스텝 - 웰밸런스</title>
<meta property="og:title" content="써큐스텝 케어 플러스">
<meta property="og:description" content="발바닥 지압 스텝판 &amp; 종아리 운동">
<meta property="og:image" content="/web/product/big/main.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"써큐스텝","image":["https://cdn.shop.com/a.jpg","/web/product/big/main.jpg"],"offers":{"@type":"Offer","price":"36800","priceCurrency":"KRW"}}</script>
<style>.x{color:red}</style></head><body>
<div class="top"><img src="/img/logo.png" width="80"><img src="/img/icon_cart.png"></div>
<h1>써큐스텝 케어 플러스</h1><p>34% 할인<br>36,800원</p>
<script>var secret = 1;</script>
<img ec-data-src="/web/upload/detail_01.jpg" src="/img/loading.gif"><img src="//cdn.shop.com/detail_02.webp">
<img src="data:image/png;base64,AAAA"><img src="/arrow.svg"></body></html>`;

test('쇼핑몰 페이지: 제목 · 설명 · 가격 · 보이는 글 · 상품 사진 순서', () => {
  const p = parsePage(SHOP, 'https://shop.com/product/1');
  assert.equal(p.title, '써큐스텝 케어 플러스');
  assert.equal(p.description, '발바닥 지압 스텝판 & 종아리 운동');
  assert.equal(p.price, '36800 KRW');
  assert.match(p.text, /34% 할인\n36,800원/);
  assert.doesNotMatch(p.text, /secret|color:red/);
  assert.deepEqual(p.imageUrls, ['https://shop.com/web/product/big/main.jpg', 'https://cdn.shop.com/a.jpg', 'https://shop.com/web/upload/detail_01.jpg', 'https://cdn.shop.com/detail_02.webp']);
});

test('EUC-KR 페이지도 한글로 읽는다', () => {
  const bytes = new Uint8Array([0x3c, 0x70, 0x3e, 0xc7, 0xd1, 0xb1, 0xdb, 0x3c, 0x2f, 0x70, 0x3e]);   // <p>한글</p>
  assert.equal(visibleText(decodeHtml(bytes, 'text/html; charset=euc-kr')), '한글');
});

const big = (n) => new Uint8Array(20000).fill(n);
function fakeWeb(routes) {
  const seen = [];
  const fetcher = async (url) => {
    seen.push(url);
    const r = routes[url];
    if (!r) return new Response('', { status: 404 });
    if (r.redirect) return new Response(null, { status: 302, headers: { location: r.redirect } });
    return new Response(r.body, { status: r.status || 200, headers: { 'content-type': r.type } });
  };
  return { fetcher, seen };
}

test('페이지와 사진을 가져와 data 주소로 돌려준다 (페이지 순서대로, 작은 그림은 뺀다)', async () => {
  const { fetcher } = fakeWeb({
    'https://shop.com/p': { type: 'text/html; charset=utf-8', body: SHOP },
    'https://shop.com/web/product/big/main.jpg': { type: 'image/jpeg', body: big(1) },
    'https://cdn.shop.com/a.jpg': { type: 'image/jpeg', body: new Uint8Array(100) },
    'https://shop.com/web/upload/detail_01.jpg': { type: 'image/png', body: big(2) },
    'https://cdn.shop.com/detail_02.webp': { type: 'text/html', body: 'not image' },
  });
  const out = await readPage('https://shop.com/p', fetcher);
  assert.equal(out.ok, true);
  assert.equal(out.title, '써큐스텝 케어 플러스');
  assert.equal(out.images.length, 2);
  assert.match(out.images[0], /^data:image\/jpeg;base64,AQEB/);
  assert.match(out.images[1], /^data:image\/png;base64,AgIC/);
  assert.equal(out.imagesFound, 4);
});

test('사설망으로 옮겨 가는 주소는 따라가지 않는다', async () => {
  const { fetcher, seen } = fakeWeb({ 'https://shop.com/go': { redirect: 'http://169.254.169.254/latest' } });
  const out = await readPage('https://shop.com/go', fetcher);
  assert.equal(out.ok, false);
  assert.deepEqual(seen, ['https://shop.com/go']);
});

test('막힌 사이트 · 웹 페이지가 아닌 것 · 시간 넘김은 까닭을 알려 준다', async () => {
  const { fetcher } = fakeWeb({ 'https://a.com/x': { status: 403, type: 'text/html', body: 'no' }, 'https://a.com/f.pdf': { type: 'application/pdf', body: 'x' } });
  assert.match((await readPage('https://a.com/x', fetcher)).reason, /막았어요/);
  assert.match((await readPage('https://a.com/f.pdf', fetcher)).reason, /웹 페이지가 아니에요/);
  const slow = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  assert.match((await readPage('https://a.com/slow', slow, 50)).reason, /열리지 않았어요/);
});
