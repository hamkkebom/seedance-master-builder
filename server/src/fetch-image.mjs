// 콘티 그림 받기 (/storyboard/image) · 앞 편 영상 받기 (/generate 의 prev) — 주소는 Higgsfield 가 준 것이지만 그대로 믿지 않는다.
//   · https 만. 서버 안쪽 주소(사설 · 루프백 · 링크로컬 · 미지정)로는 가지 않는다 — 이름을 풀어 나온 주소까지 확인한다
//   · 다른 주소로 넘기기(redirect)는 두 번까지, 넘어갈 때마다 같은 검사
//   · 그림: 전체 60초, 종류는 png · jpeg · webp, 10MB 를 넘는 순간 끊는다, 앞머리가 종류와 맞아야 한다
//   · 영상: 전체 75초(app 이 config 의 prevFetchMs 로 넘긴다), 종류는 video/* 또는 application/octet-stream, 400MB 를 넘는 순간 끊는다, 메모리가 아니라 파일로 받는다
import dns from 'node:dns';
import { open } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import { looksLike, MAX_IMAGE_BYTES } from './images.mjs';

export const MAX_VIDEO_BYTES = 400 * 1024 * 1024;   // 30초 영상은 넉넉히 들어간다

// kind: 'blocked'(가면 안 되는 주소) · 'bad'(그림 · 영상이 아님) · 'too_big' · 'failed'(연결 · 시간 초과)
export class FetchError extends Error {
  constructor(kind) { super(`fetch: ${kind}`); this.name = 'FetchError'; this.kind = kind; }
}
export const ImageFetchError = FetchError;   // 콘티 그림 쪽이 쓰는 이름 (같은 것)

const blocked = new net.BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
  // IPv4 주소를 품은 옛 모양들(::a.b.c.d · ::ffff:0:a.b.c.d · 6to4)과 옛 사설 대역 — 안쪽 주소를 돌려 적는 길이 된다
  ['::', 96], ['::ffff:0:0:0', 96], ['2002::', 16], ['fec0::', 10],
]) blocked.addSubnet(prefix, bits, 'ipv6');

// IPv4 를 품은 IPv6(::ffff:a.b.c.d)는 안쪽 IPv4 로 본다
export function isBlockedAddress(address, family) {
  const text = String(address || '');
  const kind = family === 6 || family === 'ipv6' || net.isIPv6(text) ? 'ipv6' : 'ipv4';
  if (!net.isIP(text)) return true;   // 주소가 아니면 가지 않는다
  if (kind === 'ipv4') return blocked.check(text, 'ipv4');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  return mapped ? blocked.check(mapped[1], 'ipv4') : blocked.check(text, 'ipv6');
}

// 이름을 풀어 나온 주소가 하나라도 안쪽 주소면 연결하지 않는다 (연결 직전에 확인 → 확인 뒤 주소가 바뀌는 틈이 없다)
export function guardedLookup(hostname, options, callback) {
  const cb = typeof options === 'function' ? options : callback;
  const opts = typeof options === 'object' && options ? options : {};
  dns.lookup(hostname, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    const rows = Array.isArray(list) ? list : [];
    if (!rows.length || rows.some((row) => isBlockedAddress(row.address, row.family))) {
      return cb(Object.assign(new Error('blocked address'), { code: 'EBLOCKED' }));
    }
    return opts.all ? cb(null, rows) : cb(null, rows[0].address, rows[0].family);
  });
}

// 기본 전송: https GET 한 번. → { status, headers, body(스트림) }
function guardedGet(url, { signal, accept = 'image/png,image/jpeg,image/webp' } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup: guardedLookup, signal, agent: false, headers: { accept } },
      (res) => resolve({ status: res.statusCode, headers: res.headers, body: res }));
    req.on('error', reject);
  });
}

function checkedUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new FetchError('blocked'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new FetchError('blocked');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedAddress(host)) throw new FetchError('blocked');   // 숫자 주소는 이름 풀이를 거치지 않는다
  return url;
}

function header(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) || '');
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  const value = key ? headers[key] : '';
  return String(Array.isArray(value) ? value[0] : value || '');
}

const typeOf = (res) => header(res.headers, 'content-type').split(';')[0].trim().toLowerCase();

async function readCapped(body, maxBytes) {
  if (typeof body === 'string') body = Buffer.from(body);
  if (body instanceof Uint8Array) {
    if (body.length > maxBytes) throw new FetchError('too_big');
    return Buffer.from(body);
  }
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') throw new FetchError('bad');
  const parts = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > maxBytes) throw new FetchError('too_big');   // 더 받지 않는다 (부른 쪽이 연결을 끊는다)
    parts.push(chunk);
  }
  return Buffer.concat(parts, size);
}

// 받는 대로 파일에 쓴다 (큰 영상을 메모리에 쌓지 않는다). 쓴 바이트 수를 돌려준다
async function saveCapped(body, file, maxBytes) {
  if (typeof body === 'string') body = Buffer.from(body);
  const chunks = body instanceof Uint8Array ? [body] : body && typeof body[Symbol.asyncIterator] === 'function' ? body : null;
  if (!chunks) throw new FetchError('bad');
  const out = await open(file, 'wx', 0o600);   // 이미 있는 파일 · 연결은 따라가지 않는다
  let size = 0;
  try {
    for await (const chunk of chunks) {
      size += chunk.length;
      if (size > maxBytes) throw new FetchError('too_big');
      await out.write(chunk);
    }
  } finally {
    await out.close();
  }
  return size;
}

function discard(body) {
  if (body && typeof body.destroy === 'function') body.destroy();
}

// 그림 · 영상이 함께 쓰는 길: 주소 검사 · 넘기기 · 전체 시간 · 서버가 꺼질 때 끊기.
// take(res) 가 마지막 답(2xx)을 결과로 바꾼다 — 종류 · 크기 검사는 take 의 몫이다
function createGuardedFetch({ httpsGet, timeoutMs, maxRedirects, accept }) {
  const active = new Set();   // 진행 중인 받기 (서버가 꺼질 때 끊는다)

  async function follow(startUrl, signal, take) {
    let target = startUrl;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const url = checkedUrl(target);
      const res = await httpsGet(url.href, { signal, accept });
      const status = Number(res && (res.status ?? res.statusCode));
      if ([301, 302, 303, 307, 308].includes(status) && header(res.headers, 'location')) {
        discard(res.body);
        try { target = new URL(header(res.headers, 'location'), url).href; } catch { throw new FetchError('bad'); }
        continue;
      }
      if (!(status >= 200 && status < 300)) { discard(res.body); throw new FetchError('bad'); }
      return take(res);
    }
    throw new FetchError('bad');   // 넘기기가 너무 많다
  }

  async function run(url, take) {
    const ctrl = new AbortController();
    // 전송 쪽이 끊기 신호를 무시해도 기한을 넘겨 기다리지 않는다
    const cut = new Promise((_, reject) => {
      ctrl.signal.addEventListener('abort', () => reject(new FetchError('failed')), { once: true });
    });
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    timer.unref();
    active.add(ctrl);
    try {
      return await Promise.race([follow(url, ctrl.signal, take), cut]);
    } catch (e) {
      if (e instanceof FetchError) throw e;
      throw new FetchError(e && e.code === 'EBLOCKED' ? 'blocked' : 'failed');
    } finally {
      clearTimeout(timer);
      active.delete(ctrl);
      ctrl.abort();   // 남은 연결을 닫는다 (크기 초과 · 오류로 중간에 나온 경우)
    }
  }

  return { run, stop() { for (const ctrl of active) ctrl.abort(); } };
}

// httpsGet(url, { signal, accept }) 을 바꿔 끼울 수 있다(시험). 주소 · 종류 · 크기 · 앞머리 검사는 언제나 여기서 한다
export function createImageFetcher({ httpsGet = guardedGet, timeoutMs = 60_000, maxBytes = MAX_IMAGE_BYTES, maxRedirects = 2 } = {}) {
  const guarded = createGuardedFetch({ httpsGet, timeoutMs, maxRedirects, accept: 'image/png,image/jpeg,image/webp' });
  const fetchImage = (url) => guarded.run(url, async (res) => {
    const type = typeOf(res);
    const kind = /^image\/(png|jpeg|webp)$/.exec(type);
    if (!kind) { discard(res.body); throw new FetchError('bad'); }
    if (Number(header(res.headers, 'content-length')) > maxBytes) { discard(res.body); throw new FetchError('too_big'); }
    let data;
    try { data = await readCapped(res.body, maxBytes); } catch (e) { discard(res.body); throw e; }
    if (!looksLike(kind[1], data)) throw new FetchError('bad');
    return { type, data };
  });
  return { fetchImage, stop: guarded.stop };
}

// 앞 편 영상을 file 로 받는다 → { bytes }. 실패하면 FetchError (반쯤 쓴 파일은 부른 쪽이 폴더째 지운다)
export function createVideoFetcher({ httpsGet = guardedGet, timeoutMs = 75_000, maxBytes = MAX_VIDEO_BYTES, maxRedirects = 2 } = {}) {
  const guarded = createGuardedFetch({ httpsGet, timeoutMs, maxRedirects, accept: 'video/mp4,video/*;q=0.9,application/octet-stream;q=0.8' });
  const fetchVideo = (url, file) => guarded.run(url, async (res) => {
    const type = typeOf(res);
    if (!/^video\/[a-z0-9.+-]+$/.test(type) && type !== 'application/octet-stream') { discard(res.body); throw new FetchError('bad'); }
    if (Number(header(res.headers, 'content-length')) > maxBytes) { discard(res.body); throw new FetchError('too_big'); }
    let bytes;
    try { bytes = await saveCapped(res.body, file, maxBytes); } catch (e) { discard(res.body); throw e; }
    if (!bytes) throw new FetchError('bad');   // 빈 답
    return { bytes };
  });
  return { fetchVideo, stop: guarded.stop };
}

// 소리 받기 (목소리 바꾸기의 새 목소리 WAV) — 영상 받기와 같은 규칙, 종류만 audio/* 또는 application/octet-stream
export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export function createAudioFetcher({ httpsGet = guardedGet, timeoutMs = 75_000, maxBytes = MAX_AUDIO_BYTES, maxRedirects = 2 } = {}) {
  const guarded = createGuardedFetch({ httpsGet, timeoutMs, maxRedirects, accept: 'audio/wav,audio/*;q=0.9,application/octet-stream;q=0.8' });
  const fetchAudio = (url, file) => guarded.run(url, async (res) => {
    const type = typeOf(res);
    if (!/^audio\/[a-z0-9.+-]+$/.test(type) && type !== 'application/octet-stream') { discard(res.body); throw new FetchError('bad'); }
    if (Number(header(res.headers, 'content-length')) > maxBytes) { discard(res.body); throw new FetchError('too_big'); }
    let bytes;
    try { bytes = await saveCapped(res.body, file, maxBytes); } catch (e) { discard(res.body); throw e; }
    if (!bytes) throw new FetchError('bad');   // 빈 답
    return { bytes };
  });
  return { fetchAudio, stop: guarded.stop };
}
