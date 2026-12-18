// 링크 열기 — 대화에 붙인 웹 페이지(쇼핑몰 상품 등)를 서버가 대신 열어 글·사진을 돌려준다
// 까닭(2026-12-18 실사용): DeepSeek 에는 웹을 여는 기능이 없고, 브라우저는 다른 사이트를 직접 읽지 못한다(CORS)
//   POST /page  { url } (Authorization: Bearer <통행증>)
//   → { ok, url, title, description, price, text, images: [data:image/...] }  · 열지 못하면 { ok:false, reason }
// 지키는 것
//   · http(s) 만, 이 컴퓨터·사설망·클라우드 내부 주소는 열지 않는다 — 옮겨 가기(redirect)도 한 번씩 다시 확인
//   · 한도는 바깥 것만: Supabase 함수가 답을 시작해야 하는 150초 · 메모리 → 시간은 60초, 사진은 모두 합쳐 40MB(DeepSeek 본문 48MiB 안)
//   · 글자 수는 줄이지 않는다 (우리가 만든 제한 금지)

export const PAGE_DEADLINE_MS = 60_000;
export const HTML_MAX = 8 * 1024 * 1024;
export const IMAGE_MAX = 8 * 1024 * 1024;
export const IMAGES_TOTAL = 40 * 1024 * 1024;
const IMAGE_MIN = 8 * 1024;   // 이보다 작은 그림은 아이콘·단추다
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export type PageInfo = { title: string; description: string; price: string; text: string; imageUrls: string[] };

/* 열어도 되는 주소인가 — 이름이 아니라 글자로 판단한다 (사설 IP·localhost·내부 이름) */
export function safeUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(String(raw || '').trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.port && !['80', '443', '8080', '8443'].includes(u.port)) return null;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || !host.includes('.') && !host.includes(':')) return null;   // localhost · 내부 이름
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|svc|cluster)$/.test(host)) return null;
  if (host.includes(':')) return null;   // IPv6 글자 주소는 받지 않는다 (사설 범위가 많다)
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return null;
  } else if (/^[\d.]+$/.test(host) || /^0x/i.test(host)) return null;   // 10진·16진으로 숨긴 IP
  return u;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', ndash: '–', mdash: '—', times: '×', won: '₩' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[code.toLowerCase()] ?? all;
  });
}

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '').trim() : '';
}

function meta(html: string, keys: string[]): string {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = (attr(tag, 'property') || attr(tag, 'name') || attr(tag, 'itemprop')).toLowerCase();
    if (keys.includes(key)) { const v = attr(tag, 'content'); if (v) return v; }
  }
  return '';
}

/* JSON-LD 의 상품(Product) 정보 */
function ldProduct(html: string): { name: string; description: string; price: string; images: string[] } {
  const out = { name: '', description: '', price: '', images: [] as string[] };
  const found: Record<string, unknown>[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    const type = ([] as unknown[]).concat(o['@type'] ?? []).map(String);
    if (type.some((t) => /product/i.test(t))) found.push(o);
    if (o['@graph']) walk(o['@graph']);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1].trim())); } catch { /* 깨진 JSON-LD 는 건너뛴다 */ }
  }
  const p = found[0];
  if (!p) return out;
  const str = (v: unknown) => (typeof v === 'string' ? decodeEntities(v).trim() : '');
  out.name = str(p.name);
  out.description = str(p.description);
  const offers = ([] as unknown[]).concat(p.offers ?? [])[0] as Record<string, unknown> | undefined;
  if (offers) {
    const price = offers.price ?? offers.lowPrice;
    if (price != null && String(price).trim()) out.price = `${String(price).trim()}${offers.priceCurrency ? ` ${String(offers.priceCurrency)}` : ''}`;
  }
  for (const img of ([] as unknown[]).concat(p.image ?? [])) {
    const u = typeof img === 'string' ? img : img && typeof img === 'object' ? String((img as Record<string, unknown>).url || '') : '';
    if (u) out.images.push(u);
  }
  return out;
}

/* 화면에 보이는 글 — 스크립트·스타일을 빼고 블록마다 줄을 나눈다 */
export function visibleText(html: string): string {
  const body = (html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i) || [, html])[1] as string;
  return decodeEntities(body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|dd|dt|table|ul|ol|header|footer)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .split('\n').map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && !/^(\{[#$][\w.]+\}\s*)+$/.test(line))   // 화면 틀의 빈 자리 글자({#title} 등)
    .filter((line, i, all) => line !== all[i - 1])
    .join('\n');
}

const SKIP_IMG = /(logo|icon|sprite|btn|button|blank|spacer|pixel|loading|badge|banner_top|common\/|\/ico_|favicon|arrow|star_|sns|kakao|naver_pay|npay|facebook|instagram)/i;
export function parsePage(html: string, base: string): PageInfo {
  const ld = ldProduct(html);
  const titleTag = decodeEntities(((html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim());
  const title = meta(html, ['og:title', 'twitter:title']) || ld.name || titleTag;
  const description = meta(html, ['og:description', 'description', 'twitter:description']) || ld.description;
  const price = ld.price || [meta(html, ['product:price:amount', 'og:price:amount', 'price']), meta(html, ['product:price:currency', 'og:price:currency', 'pricecurrency'])].filter(Boolean).join(' ');
  const raw: string[] = [meta(html, ['og:image', 'og:image:url', 'twitter:image']), ...ld.images];
  const body = (html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i) || [, html])[1] as string;
  for (const tag of body.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').match(/<img\b[^>]*>/gi) || []) {
    const src = attr(tag, 'ec-data-src') || attr(tag, 'data-src') || attr(tag, 'data-original') || attr(tag, 'data-lazy') || attr(tag, 'src');
    const w = Number(attr(tag, 'width')), h = Number(attr(tag, 'height'));
    if ((w && w < 120) || (h && h < 120)) continue;
    raw.push(src);
  }
  const seen = new Set<string>();
  const imageUrls: string[] = [];
  for (const src of raw) {
    if (!src || /^data:/i.test(src)) continue;
    let abs: URL;
    try { abs = new URL(src, base); } catch { continue; }
    if (!/^https?:$/.test(abs.protocol) || /\.(svg|gif|ico)(\?|$)/i.test(abs.pathname) || SKIP_IMG.test(abs.href)) continue;
    if (seen.has(abs.href)) continue;
    seen.add(abs.href);
    imageUrls.push(abs.href);
  }
  return { title, description, price, text: visibleText(html), imageUrls };
}

function charsetOf(type: string, head: Uint8Array): string {
  const fromType = (type.match(/charset=([\w-]+)/i) || [])[1];
  if (fromType) return fromType;
  const ascii = new TextDecoder('latin1').decode(head.subarray(0, 4096));
  return (ascii.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
}

export function decodeHtml(bytes: Uint8Array, type: string): string {
  try { return new TextDecoder(charsetOf(type, bytes).toLowerCase()).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get('content-length') || 0) > max) return null;
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { try { await reader.cancel(); } catch { /* 끊는다 */ } return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/* 옮겨 가기를 직접 따라가며 주소마다 다시 확인한다 */
async function safeFetch(fetcher: Fetcher, start: URL, accept: string, signal: AbortSignal): Promise<{ res: Response; url: URL } | { reason: string }> {
  let url = start;
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetcher(url.href, { redirect: 'manual', signal, headers: { 'User-Agent': UA, 'Accept': accept, 'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.6' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      try { await res.body?.cancel(); } catch { /* 버린다 */ }
      const next = safeUrl(new URL(res.headers.get('location') as string, url).href);
      if (!next) return { reason: '열 수 없는 주소로 옮겨 갔어요.' };
      url = next;
      continue;
    }
    return { res, url };
  }
  return { reason: '주소가 너무 여러 번 옮겨 갔어요.' };
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export type PageResult = { ok: true; url: string; title: string; description: string; price: string; text: string; images: string[]; imagesFound: number } | { ok: false; reason: string };

export async function readPage(rawUrl: string, fetcher: Fetcher = fetch, deadlineMs = PAGE_DEADLINE_MS): Promise<PageResult> {
  const start = safeUrl(rawUrl);
  if (!start) return { ok: false, reason: '열 수 없는 주소예요 (http·https 웹 주소만 열어요).' };
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), deadlineMs);
  try {
    const got = await safeFetch(fetcher, start, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', stop.signal);
    if ('reason' in got) return { ok: false, reason: got.reason };
    const { res, url } = got;
    if (res.status === 401 || res.status === 403 || res.status === 429) return { ok: false, reason: `이 사이트가 자동으로 여는 것을 막았어요 (${res.status}).` };
    if (!res.ok) return { ok: false, reason: `페이지를 열지 못했어요 (${res.status}).` };
    const type = res.headers.get('content-type') || '';
    if (!/html|xml/i.test(type)) return { ok: false, reason: '웹 페이지가 아니에요.' };
    const bytes = await readCapped(res, HTML_MAX);
    if (!bytes) return { ok: false, reason: '페이지가 너무 커요.' };
    const page = parsePage(decodeHtml(bytes, type), url.href);
    const got2: (string | undefined)[] = [];   // 페이지 순서대로 (먼저 나온 대표 사진이 앞)
    let total = 0;
    const queue = page.imageUrls.map((u, i) => ({ u, i }));
    const worker = async () => {
      while (queue.length && !stop.signal.aborted && total < IMAGES_TOTAL) {
        const item = queue.shift() as { u: string; i: number };
        const next = safeUrl(item.u);
        if (!next) continue;
        try {
          const one = await safeFetch(fetcher, next, 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5', stop.signal);
          if ('reason' in one || !one.res.ok) continue;
          const kind = (one.res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          if (!/^image\/(jpeg|jpg|png|webp|avif)$/.test(kind)) { try { await one.res.body?.cancel(); } catch { /* 버린다 */ } continue; }
          const data = await readCapped(one.res, IMAGE_MAX);
          if (!data || data.length < IMAGE_MIN || total + data.length > IMAGES_TOTAL) continue;
          total += data.length;
          got2[item.i] = (`data:${kind === 'image/jpg' ? 'image/jpeg' : kind};base64,${toBase64(data)}`);
        } catch { /* 한 장 실패는 건너뛴다 */ }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    const images = got2.filter((x): x is string => !!x);
    return { ok: true, url: url.href, title: page.title, description: page.description, price: page.price, text: page.text, images, imagesFound: page.imageUrls.length };
  } catch {
    return { ok: false, reason: stop.signal.aborted ? '페이지가 60초 안에 열리지 않았어요.' : '페이지를 열지 못했어요.' };
  } finally {
    clearTimeout(timer);
  }
}
