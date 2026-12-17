// 사진이 많은 DeepSeek 요청을 적은 메모리로 다룬다 (2026-12-17: 사진 600장 — 모델의 공식 한도까지)
//   · DeepSeek 공식 한도: 요청 하나에 사진 600장 · 본문 48MiB. 이 함수의 메모리는 256MB 다
//   · 본문을 통째로 글로 바꿔 JSON 으로 읽고 다시 쓰면 같은 사진이 메모리에 네다섯 벌 생긴다
//     → 사진 자리(base64)만 표식으로 바꾼 짧은 글을 읽고 고친 뒤, 사진은 받은 바이트 그대로 제자리에 끼운다
export const MAX_BODY = 48 * 1024 * 1024;
const HEAD = ';base64,';
const SEMI = 59, QUOTE = 34, BACKSLASH = 92;
const KEEP = 1024;   // 이보다 짧은 것은 그냥 글로 둔다

type Json = Record<string, unknown>;

function cut(bytes: Uint8Array, mark: string) {
  const text = new TextDecoder();
  const head = new TextEncoder().encode(HEAD);
  const photos: Uint8Array[] = [];
  let skeleton = '', from = 0, at = 0;
  while ((at = bytes.indexOf(SEMI, at)) !== -1) {
    const start = at + head.length;
    if (!head.every((b, i) => bytes[at + i] === b)) { at += 1; continue; }
    const end = bytes.indexOf(QUOTE, start);
    if (end === -1) break;
    const photo = bytes.subarray(start, end);
    if (photo.length > KEEP && photo.indexOf(BACKSLASH) === -1) {
      skeleton += text.decode(bytes.subarray(from, start)) + `${mark}${photos.length}~`;
      photos.push(photo);
      from = end;
    }
    at = end;
  }
  return { skeleton: skeleton + text.decode(bytes.subarray(from)), photos };
}

// 본문을 읽어 edit 로 살펴보고 고친 뒤 보낼 바이트를 만든다. JSON 이 아니면 null. edit 가 글을 돌려주면 그 까닭으로 멈춘다
export function rewrite(bytes: Uint8Array, edit: (body: Json) => string | void): Uint8Array | string | null {
  const mark = `~photo-${crypto.randomUUID()}-`;
  const { skeleton, photos } = cut(bytes, mark);
  let body: Json;
  try { body = JSON.parse(skeleton); } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const stop = edit(body);
  if (typeof stop === 'string') return stop;
  const utf8 = new TextEncoder();
  const parts: Uint8Array[] = [];
  JSON.stringify(body).split(mark).forEach((piece, i) => {
    if (i === 0) { parts.push(utf8.encode(piece)); return; }
    const tail = piece.indexOf('~');
    parts.push(photos[Number(piece.slice(0, tail))], utf8.encode(piece.slice(tail + 1)));
  });
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
