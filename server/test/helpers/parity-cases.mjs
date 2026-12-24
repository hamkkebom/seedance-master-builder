// 도우미 ↔ 서버 견주기(spec 9.3)에 쓰는 요청 묶음과 순수 도구. 여기에는 I/O 가 없다.
//
// 쓰는 법 (parity.test.mjs): 새로 띄운 정답지 하나와 새로 띄운 서버 하나에, parityCases 를 「적힌 순서대로 하나씩」
//   ① 두 쪽 시나리오를 case.scenario(없으면 {})로 바꾸고 ② 두 쪽 CLI 기록을 비운 뒤 ③ 같은 요청을 보내고
//   ④ case.compare 대로 견준다:
//      status       상태 코드가 같다 (false = 일부러 다른 경우 — case.server { status, code, error? } 가 서버 쪽 답,
//                   case.note 가 까닭)
//      generateArgv generateArgv(기록)이 같다 (generate create|cost|get|list 만, 사진은 <file:ext:bytes:sha256>)
//      json         'full' 본문 전체 / ['id-shape'] 만들기 답의 모양 / ['items'] 목록의 items → comparableJson()
//      errorText    본문의 error 문장이 같다 (입력 검사 실패)
// 순서가 뜻이 있다: 콘티 목록은 「만든 콘티가 없을 때」가 맨 앞, 「등록된 콘티」가 맨 뒤다.
// 서버의 읽기 캐시와 부딪치지 않게, 같은 generate cost 인자·같은 generate get 번호·같은 generate list 는
// 묶음 전체에서 한 번씩만 나온다 (oracle.test.mjs 가 지킨다).
// case.expect = 손대지 않은 도우미가 실제로 하는 답 (oracle.test.mjs 가 도우미에 물어 확인한다)
//   { status, calls: generate 하위 명령 순서, argv?, prompt?, error?, json?, itemIds? }
// 두 쪽 한도는 PARITY_LIMITS 로 똑같이 넉넉하게 둔다 (만들기 요청이 많아 기본 30개로는 모자란다).
import { createHash } from 'node:crypto';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PARITY_LIMITS = Object.freeze({ videos: 500, seconds: 20000, boards: 500 });
export const SERVER_ONLY_ITEM_KEYS = Object.freeze(['mine', 'song', 'prev']);   // song: 소리가 붙은 영상 · prev: 영상이 붙은 영상 (도우미의 목록에는 없는 칸)

/* ---------- 가짜 CLI(fake-cli.cjs)의 기본 자료와 같은 값 — 그쪽을 바꾸면 여기도 ---------- */
const DRAFT_PROMPT = '图1의 인물이 图2의 골목을 걷는다.\n\n[0-4초] 뒤에서 따라가는 카메라\n[4-8초] 돌아보며 웃는다 "안녕" --resolution=1080p';
const MEDIA = ['b0000001-0000-4000-8000-000000000001', 'b0000002-0000-4000-8000-000000000002',
  'b0000003-0000-4000-8000-000000000003', 'b0000004-0000-4000-8000-000000000004'];
export const FAKE = Object.freeze({
  version: '1.1.20',
  email: 'maker-team@example.com',
  maskedEmail: 'ma***@example.com',
  plan: 'team',
  credits: 4321.5,
  workspace: Object.freeze({ id: 'd0000001-0000-4000-8000-000000000001', name: 'Maker Team', credits: 4321.5 }),
  cost: Object.freeze({ video: 35, board: 2 }),
  media: Object.freeze(MEDIA),
  video: Object.freeze({
    queued: 'a000000a-0000-4000-8000-00000000000a',        // seedance_2_5 · queued
    plain: 'a0000001-0000-4000-8000-000000000001',         // seedance_2_5 · completed · 초안 아님
    draftDone: 'a0000002-0000-4000-8000-000000000002',     // 다 된 초안 · 8초 · 16:9 · 참조 사진 2장
    draftPending: 'a0000003-0000-4000-8000-000000000003',  // 아직 만드는 초안
    fromDraft: 'a0000004-0000-4000-8000-000000000004',     // draftDone 을 확정한 영상
    magi: 'a0000005-0000-4000-8000-000000000005',          // magi_2 · 참조 사진 1장
    other: 'a0000006-0000-4000-8000-000000000006',         // kling_3_0 — 목록에서 빠져야 한다
    failed: 'a0000007-0000-4000-8000-000000000007',
    old: 'a0000008-0000-4000-8000-000000000008',           // seedance_2_0 · 긴 프롬프트 · http 주소
    draftLegacy: 'a0000009-0000-4000-8000-000000000009',   // 다 된 초안 · draft:'true' · generate_audio:'False' · image_references
  }),
  board: Object.freeze({
    pending: 'c0000002-0000-4000-8000-000000000002',       // gpt_image_2_6 · in_progress
    done: 'c0000001-0000-4000-8000-000000000001',          // gpt_image_2_6 · completed
    otherType: 'c0000003-0000-4000-8000-000000000003',     // nano_banana_2 — 등록돼도 목록에서 빠져야 한다
    http: 'c0000004-0000-4000-8000-000000000004',          // completed · 작은 그림 주소가 http
    unregistered: 'c0000005-0000-4000-8000-000000000005',  // 아무 시험도 등록하지 않는다
  }),
  missing: 'ffffffff-ffff-4fff-8fff-ffffffffffff',          // generate get → 3번 「작업을 찾을 수 없어요」
  draftDone: Object.freeze({ prompt: DRAFT_PROMPT, duration: 8, aspect_ratio: '16:9', generate_audio: true, mediaIds: Object.freeze([MEDIA[0], MEDIA[1]]) }),
  draftLegacy: Object.freeze({ prompt: '초안(옛 모양): 눈 내리는 지붕 위의 참새.', duration: 5, aspect_ratio: '9:16', generate_audio: false, mediaIds: Object.freeze([MEDIA[3]]) }),
  // 기본 답으로 GET /list · GET /storyboard/list 에 나와야 하는 번호 (순서대로)
  listIds: Object.freeze(['a000000a-0000-4000-8000-00000000000a', 'a0000001-0000-4000-8000-000000000001', 'a0000002-0000-4000-8000-000000000002',
    'a0000003-0000-4000-8000-000000000003', 'a0000004-0000-4000-8000-000000000004', 'a0000005-0000-4000-8000-000000000005',
    'a0000007-0000-4000-8000-000000000007', 'a0000008-0000-4000-8000-000000000008', 'a0000009-0000-4000-8000-000000000009']),
});

/* ---------- 아주 작은 진짜 사진 (코드로 만든다 — 저장소에 그림 파일을 두지 않는다) ---------- */
function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) { crc ^= byte; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1)); }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function adler32(bytes) {
  let a = 1, b = 0;
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}
const be32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
// 사진마다 색이 달라야 한다 — 순서가 바뀌면(첫 장면 ↔ 끝 장면) sha256 으로 드러나게
const color = (seed) => [(seed * 37 + 16) & 255, (seed * 91 + 64) & 255, (seed * 53 + 128) & 255];

// 1×1 PNG: 압축하지 않은(stored) deflate 블록 하나 — zlib 판이 달라도 바이트가 같다
export function pngBytes(seed = 0) {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); return Buffer.concat([be32(data.length), body, be32(crc32(body))]); };
  const line = Buffer.from([0, ...color(seed), 255]);   // 필터 0 + RGBA 한 점
  const zlib = Buffer.concat([Buffer.from([0x78, 0x01, 0x01, line.length, 0x00, 0xFF - line.length, 0xFF]), line, be32(adler32(line))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
    chunk('IDAT', zlib),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
// 1×1 흑백 JPEG: 허프만 표를 부호 하나짜리로 줄였다. 사진마다 다른 것은 주석(COM) 한 줄
export function jpegBytes(seed = 0) {
  const segment = (marker, data) => Buffer.concat([Buffer.from([0xFF, marker, (data.length + 2) >> 8, (data.length + 2) & 255]), data]);
  const oneCode = (table) => Buffer.concat([Buffer.from([table, 1]), Buffer.alloc(15), Buffer.from([0])]);
  return Buffer.concat([
    Buffer.from([0xFF, 0xD8]),
    segment(0xE0, Buffer.from([0x4A, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0])),   // JFIF
    segment(0xFE, Buffer.from(`seedance test photo ${seed}`, 'latin1')),
    segment(0xDB, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])),                 // 양자화 표
    segment(0xC0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),                           // 8비트 · 1×1 · 성분 하나
    segment(0xC4, oneCode(0x00)),                                                          // DC 표
    segment(0xC4, oneCode(0x10)),                                                          // AC 표
    segment(0xDA, Buffer.from([1, 1, 0x00, 0, 63, 0])),
    Buffer.from([0x3F]),                                                                   // DC 0 + 블록 끝, 남는 비트는 1
    Buffer.from([0xFF, 0xD9]),
  ]);
}
// 1×1 무손실 WebP(VP8L): 채널마다 기호 하나짜리 부호 → 점 자료는 0비트
export function webpBytes(seed = 0) {
  const bits = [];
  const put = (value, count) => { for (let i = 0; i < count; i++) bits.push((value >> i) & 1); };
  const [red, green, blue] = color(seed);
  put(0, 14); put(0, 14); put(0, 1); put(0, 3);   // 너비-1, 높이-1, 알파 안 씀, 판 0
  put(0, 1); put(0, 1); put(0, 1);                // 변환 없음, 색 캐시 없음, 메타 부호 없음
  for (const symbol of [green, red, blue, 255]) { put(1, 1); put(0, 1); put(1, 1); put(symbol, 8); }
  put(1, 1); put(0, 1); put(0, 1); put(0, 1);     // 거리 부호: 기호 0 하나
  const packed = Buffer.alloc(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => { packed[i >> 3] |= bit << (i & 7); });
  const payload = Buffer.concat([Buffer.from([0x2F]), packed]);
  const padded = payload.length % 2 ? Buffer.concat([payload, Buffer.alloc(1)]) : payload;
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), le32(4 + 8 + padded.length), Buffer.from('WEBPVP8L', 'latin1'), le32(payload.length), padded]);
}
const MAKERS = { png: pngBytes, jpeg: jpegBytes, webp: webpBytes };
// type: 'png' | 'jpeg' | 'webp' → data URL
export function photo(type = 'png', seed = 0) {
  if (!MAKERS[type]) throw new Error(`unknown photo type: ${type}`);
  return `data:image/${type};base64,${MAKERS[type](seed).toString('base64')}`;
}
export const PNG_DATA_URL = photo('png');
export const JPEG_DATA_URL = photo('jpeg');
export const WEBP_DATA_URL = photo('webp');
// 서로 다른 사진 n장. type: 'png' | 'jpeg' | 'webp' | 'mixed'(png → jpeg → webp 차례로)
export function makePhotos(count, type = 'png') {
  const kinds = type === 'mixed' ? ['png', 'jpeg', 'webp'] : [type];
  return Array.from({ length: count }, (_, i) => photo(kinds[i % kinds.length], i + 1));
}
// 가짜 CLI가 그 사진 파일을 기록에 적는 모양: <file:확장자:바이트:sha256>
export function fileToken(dataUrl) {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(dataUrl);
  if (!m) throw new Error('not a photo data URL');
  const bytes = Buffer.from(m[2], 'base64');
  return `<file:${m[1] === 'jpeg' ? 'jpg' : m[1]}:${bytes.length}:${createHash('sha256').update(bytes).digest('hex')}>`;
}

/* ---------- 견주기 도구 ---------- */
// CLI 기록 → generate create|cost|get|list 호출의 인자 배열들 (끝의 --json --no-color 는 뗀다)
export function generateArgv(cliCalls) {
  const out = [];
  for (const call of cliCalls || []) {
    const argv = Array.isArray(call) ? call.slice() : Array.isArray(call && call.argv) ? call.argv.slice() : [];
    while (argv.length && (argv[argv.length - 1] === '--json' || argv[argv.length - 1] === '--no-color')) argv.pop();
    if (argv[0] === 'generate' && ['create', 'cost', 'get', 'list'].includes(argv[1])) out.push(argv);
  }
  return out;
}
// 인자 배열에서 --prompt= 로 시작하는 낱개들 (만들기 한 번에 정확히 하나여야 한다)
export const promptArgs = (argv) => (argv || []).filter((arg) => typeof arg === 'string' && arg.startsWith('--prompt='));
// 본문을 견줄 수 있는 모양으로. 두 쪽 결과를 deepStrictEqual 로 견준다
export function comparableJson(json, mode) {
  if (mode === undefined || mode === null) return undefined;
  if (mode === 'full') return json;
  const body = json && typeof json === 'object' ? json : {};
  const out = {};
  for (const rule of mode) {
    if (rule === 'id-shape') {   // 번호는 매번 다르다 → 모양(UUID인가)·상태·키만
      out.id = typeof body.id === 'string' && UUID_RE.test(body.id) ? '<uuid>' : body.id;
      out.status = body.status;
      out.keys = Object.keys(body).sort();
    } else if (rule === 'items') {   // 서버만 붙이는 키(mine)는 빼고
      out.items = (Array.isArray(body.items) ? body.items : []).map((item) => {
        const copy = { ...item };
        for (const key of SERVER_ONLY_ITEM_KEYS) delete copy[key];
        return copy;
      });
    } else throw new Error(`unknown json compare rule: ${rule}`);
  }
  return out;
}

/* ---------- 요청 묶음 ---------- */
const T = Object.freeze({   // 도우미의 입력 검사 문장 (서버도 글자 하나 다르지 않게)
  value: '값이 올바르지 않습니다.',
  json: '요청 본문이 JSON이 아니거나 너무 큽니다.',
  draftId: '초안 번호가 올바르지 않습니다.',
  draftMissing: '확정할 초안을 찾지 못했어요.',
  draftNotDone: '초안이 다 만들어진 뒤에 확정할 수 있어요.',
  promptEmpty: '프롬프트가 비어 있습니다.',
  promptLong: '프롬프트가 너무 깁니다.',
  promptLongMagi: '프롬프트가 너무 깁니다 (MAGI-2는 15,000자까지).',
  modelUnknown: '모르는 영상 모델이에요. 메이커를 새로고침한 뒤 모델을 다시 골라 주세요.',
  promptLongMuse: '프롬프트가 너무 깁니다 (Muse Video 2는 32,000자까지).',
  promptDash: '프롬프트는 -로 시작할 수 없습니다.',
  duration: '길이는 4~30초여야 합니다.',
  ratio: '허용되지 않은 화면 비율입니다.',
  resolution: '허용되지 않은 해상도입니다.',
  photos30: '참조 사진은 30장까지예요.',
  photos16: '참조 사진은 16장까지예요.',
  photoType: '사진은 PNG·JPG·WEBP만 쓸 수 있어요.',
  photoSize: '사진 한 장은 30MB까지예요.',
  photoBroken: '사진 파일이 올바르지 않아요.',
  boardPromptEmpty: '콘티 프롬프트가 비어 있습니다.',
  boardPromptLong: '콘티 프롬프트가 너무 깁니다.',
  bodyBig9: '요청이 너무 큽니다 (첨부를 모두 합쳐 약 280MB까지).',
  bodyBig4: '요청이 너무 큽니다 (첨부를 모두 합쳐 약 280MB까지).',
  notFound: '없는 경로입니다.',
});
export const HELPER_TEXTS = T;

const placeholders = (n) => Array.from({ length: n }, (_, i) => `--image-references=00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const refArgs = (photos) => photos.map((p) => `--image-references=${fileToken(p)}`);
const idArgs = (ids) => ids.map((id) => `--image-references=${id}`);
const createArgv = (model, prompt, duration, aspect, resolution, audio, extra = []) => ['generate', 'create', model, `--prompt=${prompt}`,
  `--duration=${duration}`, `--aspect_ratio=${aspect}`, `--resolution=${resolution}`, `--generate_audio=${audio}`, ...extra];
const costArgv = (model, duration, aspect, resolution, audio, extra = []) => ['generate', 'cost', model, '--prompt=cost',
  `--duration=${duration}`, `--aspect_ratio=${aspect}`, `--resolution=${resolution}`, `--generate_audio=${audio}`, ...extra];
// Muse Video 2 는 해상도 · 소리 켜기 칸이 없다 → 그 두 인자 없이 간다
const museCreateArgv = (prompt, duration, aspect, extra = []) => ['generate', 'create', 'muse_video_2_0', `--prompt=${prompt}`, `--duration=${duration}`, `--aspect_ratio=${aspect}`, ...extra];
const museCostArgv = (duration, aspect, extra = []) => ['generate', 'cost', 'muse_video_2_0', '--prompt=cost', `--duration=${duration}`, `--aspect_ratio=${aspect}`, ...extra];
// Kling 4.5 는 해상도만 있고 소리 켜기 칸이 없다
const klingArgv = (kind, prompt, duration, aspect, resolution, extra = []) => ['generate', kind, 'kling_4_5_preview', `--prompt=${prompt}`, `--duration=${duration}`, `--aspect_ratio=${aspect}`, `--resolution=${resolution}`, ...extra];
const boardArgv = (prompt, aspect, extra = []) => ['generate', 'create', 'gpt_image_2_6', `--prompt=${prompt}`, `--aspect_ratio=${aspect}`, '--quality=high', '--resolution=2k', ...extra];
const boardCostArgv = (aspect, extra = []) => ['generate', 'cost', 'gpt_image_2_6', '--prompt=cost', `--aspect_ratio=${aspect}`, '--quality=high', '--resolution=2k', ...extra];

// GET 예상 크레딧 — 성공: 인자 하나, 답 { credits }
const costOk = (name, query, argv) => ({ name, method: 'GET', path: `/cost?${query}`,
  compare: { status: true, generateArgv: true, json: 'full' }, expect: { status: 200, calls: ['cost'], argv: [argv], prompt: 'cost', json: { credits: FAKE.cost.video } } });
const boardCostOk = (name, query, argv) => ({ name, method: 'GET', path: `/storyboard/cost?${query}`,
  compare: { status: true, generateArgv: true, json: 'full' }, expect: { status: 200, calls: ['cost'], argv: [argv], prompt: 'cost', json: { credits: FAKE.cost.board } } });
// 입력 검사 실패 — CLI 를 한 번도 부르지 않는다 (초안 확정만 generate get 한 번)
const refused = (name, method, path, body, status, error, calls = [], scenario) => ({ name, method, path, ...(body === undefined ? {} : { body }), ...(scenario ? { scenario } : {}),
  compare: { status: true, generateArgv: true, errorText: true }, expect: { status, calls, error } });
// 초안 확정 실패 — 초안을 읽는 generate get 한 번만 있고, 만들기는 없다
function draftRefused(name, id, status, error, scenario) {
  const base = refused(name, 'POST', '/generate', { draft_job_id: id }, status, error, ['get'], scenario);
  return { ...base, expect: { ...base.expect, argv: [['generate', 'get', id]] } };
}
const videoBody = (name, fields = {}) => ({ prompt: `${name} — 골목길을 걷는 고양이, 저녁 노을`, duration: 5, aspect_ratio: '9:16', resolution: '720p', ...fields });
// POST /generate 성공. want = 도우미가 CLI 에 넘겨야 하는 값 (적지 않은 것은 기본 요청의 값)
function videoOk(name, fields, want = {}, options = {}) {
  const body = options.body || videoBody(name, fields);
  const prompt = want.prompt !== undefined ? want.prompt : String(body.prompt).trim();
  const argv = want.model === 'muse_video_2_0' ? museCreateArgv(prompt, want.duration || 5, want.aspect || '9:16', want.extra || [])
    : want.model === 'kling_4_5_preview' ? klingArgv('create', prompt, want.duration || 5, want.aspect || '9:16', want.resolution || '720p', want.extra || [])
    : createArgv(want.model || 'seedance_2_5', prompt, want.duration || 5, want.aspect || '9:16', want.resolution || '720p', want.audio !== false, want.extra || []);
  return { name, method: 'POST', path: '/generate', body, ...(options.scenario ? { scenario: options.scenario } : {}),
    compare: { status: true, generateArgv: true, json: options.json ? 'full' : ['id-shape'] },
    expect: { status: 200, calls: [...(options.before || []).map((a) => a[1]), 'create'], argv: [...(options.before || []), argv], prompt, ...(options.json ? { json: options.json } : {}) } };
}
function boardOk(name, fields, want = {}, options = {}) {
  const body = { prompt: `${name} — 콘티 4컷: 창가, 비, 손, 미소`, ...fields };
  const prompt = String(body.prompt).trim();
  const argv = boardArgv(prompt, want.aspect || '16:9', want.extra || []);
  return { name, method: 'POST', path: '/storyboard', body, ...(options.scenario ? { scenario: options.scenario } : {}),
    compare: { status: true, generateArgv: true, json: options.json ? 'full' : ['id-shape'] },
    expect: { status: 200, calls: ['create'], argv: [argv], prompt, ...(options.json ? { json: options.json } : {}) } };
}
const createOut = (out) => ({ 'generate create': { out } });   // 가짜 CLI가 만들기에 이렇게 답하게
// Higgsfield 가 만들기를 거절: 인자는 그대로 가고, 상태 코드만 견준다 (문장은 서버가 일부러 다르다)
const rejected = (base, status, err) => ({ ...base, scenario: { 'generate create': { code: 3, err } },
  compare: { status: true, generateArgv: true }, expect: { status, calls: base.expect.calls, argv: base.expect.argv } });
// 일부러 다른 경우: CLI 에 간 인자는 같고 상태 코드만 다르다. status = 도우미의 답, server = 서버의 답
const differs = (base, status, server, note) => ({ ...base, compare: { status: false, generateArgv: true },
  expect: { status, calls: base.expect.calls, argv: base.expect.argv }, server, note });

const two = makePhotos(2, 'mixed');     // png, jpeg
const three = makePhotos(3, 'mixed');   // png, jpeg, webp
const four = makePhotos(4, 'mixed');
const nine = makePhotos(9, 'mixed');
const gif = `data:image/gif;base64,${Buffer.from('GIF89a\u0001\u0000\u0001\u0000', 'latin1').toString('base64')}`;
const X = (n) => `e100000${n}-0000-4000-8000-00000000000${n}`;   // 시나리오가 정해 주는 작업 번호
const scenarioDraft = (id, params) => ({ created_at: '2026-12-02T07:00:00.000000Z', display_name: 'Seedance 2.5', id, job_type: 'seedance_2_5', min_result_url: null,
  params: { aspect_ratio: '4:3', draft: true, duration: 6, generate_audio: true, medias: [], prompt: '시나리오 초안: 강가의 자전거.', resolution: '480p', ...params },
  result_url: `https://cdn.example.invalid/videos/${id}.mp4`, status: 'completed', thumbnail_url: null });
// 참고 영상: ftyp + moov(mvhd: timescale 1000) — 도우미와 서버가 길이를 읽는 만큼만 있는 MP4
function clip(seconds) {
  const box = (type, body) => { const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length, 0); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };
  const mvhd = Buffer.alloc(96);
  mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  const bytes = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')), box('moov', box('mvhd', mvhd))]);
  return { url: `data:video/mp4;base64,${bytes.toString('base64')}`, arg: `--video-references=<file:mp4:${bytes.length}:${createHash('sha256').update(bytes).digest('hex')}>` };
}
const clip5 = clip(5), clip40 = clip(40), clip16 = clip(16), clip1 = clip(1);
const clipPlaces = (n) => Array.from({ length: n }, (_, i) => `--video-references=00000000-0000-4000-8000-${String(60 + i).padStart(12, '0')}`);
// 초안에 붙은 사진 · 영상 · 소리 (Higgsfield 는 medias 하나에 함께 넣고 role 로 가른다)
const attached = (id, kind, role) => ({ data: { id, type: kind, url: `https://cdn.example.invalid/inputs/${id}` }, role });
const IMAGE = attached(MEDIA[0], 'media_input', 'image'), TUNE = attached('e0000001-0000-4000-8000-000000000001', 'audio_input', 'audio');
const CLIP = (n) => attached(`f000000${n}-0000-4000-8000-00000000000${n}`, 'video_input', 'video');
const NONE = (n) => `e20000c${n}-0000-4000-8000-0000000000c${n}`;   // 값만 물을 때의 초안 번호 (시나리오를 주지 않으면 없는 작업)
const draftCostOk = (name, id, query, argv, params) => {
  const base = costOk(name, `${query}&draft_job_id=${id}`, argv);
  return { ...base, ...(params ? { scenario: { [`generate get ${id}`]: { out: scenarioDraft(id, params) } } } : {}), expect: { ...base.expect, calls: ['get', 'cost'], argv: [['generate', 'get', id], argv] } };
};
const cost = 'aspect_ratio=9:16&resolution=720p';   // 예상 크레딧 요청의 공통 부분

export const parityCases = [
  /* ----- 목록: 만든 콘티가 없을 때 (반드시 어떤 콘티 만들기보다 먼저) ----- */
  { name: 'board-list/empty-registry', method: 'GET', path: '/storyboard/list',
    compare: { status: true, generateArgv: true, json: ['items'] }, expect: { status: 200, calls: [], itemIds: [] } },
  { name: 'list/default-rows', method: 'GET', path: '/list',
    compare: { status: true, generateArgv: true, json: ['items'] },
    expect: { status: 200, calls: ['list'], argv: [['generate', 'list', '--video', '--size', '40']], itemIds: FAKE.listIds } },

  /* ----- GET /cost ----- */
  costOk('cost/seedance', `duration=5&${cost}`, costArgv('seedance_2_5', 5, '9:16', '720p', true)),
  costOk('cost/magi-forces-1080p', 'model=magi_2&duration=6&aspect_ratio=16:9&resolution=480p', costArgv('magi_2', 6, '16:9', '1080p', true)),
  costOk('cost/draft', 'duration=7&aspect_ratio=9:16&resolution=480p&draft=true', costArgv('seedance_2_5', 7, '9:16', '480p', true, ['--draft=true'])),
  costOk('cost/magi-ignores-draft', 'model=magi_2&duration=8&aspect_ratio=1:1&resolution=720p&draft=true', costArgv('magi_2', 8, '1:1', '1080p', true)),
  // 초안 확정 값: 초안을 먼저 읽어 거기 붙은 사진 · 영상 · 소리 수로 묻는다 (물어 온 수는 쓰지 않는다). 초안을 찾지 못하면 물어 온 수대로
  draftCostOk('cost/draft-job-id', NONE(1), `duration=9&aspect_ratio=4:3&resolution=1080p`,
    costArgv('seedance_2_5', 9, '4:3', '1080p', true, ['--draft=false', `--draft_job_id=${NONE(1)}`])),
  draftCostOk('cost/draft-and-draft-job-id', NONE(2), `duration=10&${cost}&draft=true`,
    costArgv('seedance_2_5', 10, '9:16', '720p', true, ['--draft=true', '--draft=false', `--draft_job_id=${NONE(2)}`])),
  draftCostOk('cost/draft-own-refs', NONE(3), `duration=6&${cost}&images=9`,
    costArgv('seedance_2_5', 6, '9:16', '720p', true, ['--draft=false', `--draft_job_id=${NONE(3)}`, '--mode=omni_reference', ...placeholders(1), ...clipPlaces(2),
      '--audio-references=00000000-0000-4000-8000-000000000050']), { medias: [IMAGE, CLIP(1), TUNE, CLIP(2)] }),
  costOk('cost/magi-ignores-draft-job-id', 'model=magi_2&duration=11&aspect_ratio=3:4&resolution=720p&draft_job_id=not-a-uuid', costArgv('magi_2', 11, '3:4', '1080p', true)),
  costOk('cost/seedance-videos', `duration=21&${cost}&images=1&videos=12`, costArgv('seedance_2_5', 21, '9:16', '720p', true, ['--mode=omni_reference', ...placeholders(1), ...clipPlaces(10)])),
  costOk('cost/magi-videos-capped-5', `model=magi_2&duration=22&${cost}&videos=9`, costArgv('magi_2', 22, '9:16', '1080p', true, clipPlaces(5))),
  costOk('cost/images-0', `duration=12&${cost}&images=0`, costArgv('seedance_2_5', 12, '9:16', '720p', true)),
  costOk('cost/images-3', `duration=13&${cost}&images=3`, costArgv('seedance_2_5', 13, '9:16', '720p', true, ['--mode=omni_reference', ...placeholders(3)])),
  costOk('cost/images-40-capped-at-30', `duration=14&${cost}&images=40`, costArgv('seedance_2_5', 14, '9:16', '720p', true, ['--mode=omni_reference', ...placeholders(30)])),
  costOk('cost/magi-images-3-no-mode', `model=magi_2&duration=15&${cost}&images=3`, costArgv('magi_2', 15, '9:16', '1080p', true, placeholders(3))),
  costOk('cost/images-rounded', `duration=16&${cost}&images=2.6`, costArgv('seedance_2_5', 16, '9:16', '720p', true, ['--mode=omni_reference', ...placeholders(3)])),
  costOk('cost/images-not-a-number', `duration=17&${cost}&images=abc`, costArgv('seedance_2_5', 17, '9:16', '720p', true)),
  costOk('cost/images-negative', `duration=18&${cost}&images=-2`, costArgv('seedance_2_5', 18, '9:16', '720p', true)),
  costOk('cost/audio-off', `duration=19&${cost}&generate_audio=false`, costArgv('seedance_2_5', 19, '9:16', '720p', false)),
  costOk('cost/audio-other-value-is-on', `duration=20&${cost}&generate_audio=0`, costArgv('seedance_2_5', 20, '9:16', '720p', true)),
  costOk('cost/duration-rounded-down', `duration=4.4&${cost}`, costArgv('seedance_2_5', 4, '9:16', '720p', true)),
  costOk('cost/duration-rounded-up', `duration=29.5&${cost}`, costArgv('seedance_2_5', 30, '9:16', '720p', true)),
  costOk('cost/no-model-is-seedance', `model=&duration=21&${cost}`, costArgv('seedance_2_5', 21, '9:16', '720p', true)),
  // 모르는 모델은 Seedance 로 바꿔 만들지 않는다 (2026-12-24)
  refused('cost/unknown-model', 'GET', `/cost?model=sora&duration=21&${cost}`, undefined, 400, T.modelUnknown),
  // Muse Video 2: 해상도 · 소리 켜기 인자 없이 · 참조 사진은 20장까지 · 초안 없음 · 참고 영상은 5개까지
  costOk('cost/muse-no-output-flags', 'model=muse_video_2_0&duration=10&aspect_ratio=16:9&resolution=720p&generate_audio=false', museCostArgv(10, '16:9')),
  costOk('cost/muse-ignores-draft', `model=muse_video_2_0&duration=30&${cost}&draft=true`, museCostArgv(30, '9:16')),
  costOk('cost/muse-images-capped-20', `model=muse_video_2_0&duration=8&${cost}&images=25`, museCostArgv(8, '9:16', placeholders(20))),
  costOk('cost/muse-videos-capped-5', `model=muse_video_2_0&duration=12&${cost}&images=1&videos=9`, museCostArgv(12, '9:16', [...placeholders(1),
    ...Array.from({ length: 5 }, (_, i) => `--video-references=00000000-0000-4000-8000-${String(60 + i).padStart(12, '0')}`)])),
  costOk('cost/kling-no-audio-flag', 'model=kling_4_5_preview&duration=45&aspect_ratio=16:9&resolution=1080p&generate_audio=false', klingArgv('cost', 'cost', 45, '16:9', '1080p')),
  costOk('cost/kling-images-capped-10-no-videos', 'model=kling_4_5_preview&duration=8&aspect_ratio=9:16&resolution=480p&images=25&videos=2&draft=true', klingArgv('cost', 'cost', 8, '9:16', '480p', placeholders(10))),
  costOk('cost/wide-1080p', 'duration=22&aspect_ratio=21:9&resolution=1080p', costArgv('seedance_2_5', 22, '21:9', '1080p', true)),
  // /cost 는 초안 옵션이 사진보다 앞, /generate 는 사진이 초안 옵션보다 앞이다 (도우미가 그렇다)
  costOk('cost/draft-before-refs', `duration=23&${cost}&draft=true&images=2`, costArgv('seedance_2_5', 23, '9:16', '720p', true, ['--draft=true', '--mode=omni_reference', ...placeholders(2)])),
  draftCostOk('cost/draft-job-id-before-refs', NONE(4), `duration=24&${cost}&images=1`,
    costArgv('seedance_2_5', 24, '9:16', '720p', true, ['--draft=false', `--draft_job_id=${NONE(4)}`, '--mode=omni_reference', ...placeholders(1)])),
  refused('cost/bad-draft-job-id', 'GET', `/cost?duration=5&${cost}&draft_job_id=not-a-uuid`, undefined, 400, T.value),
  refused('cost/duration-3', 'GET', `/cost?duration=3&${cost}`, undefined, 400, T.value),
  refused('cost/duration-31', 'GET', `/cost?duration=31&${cost}`, undefined, 400, T.value),
  refused('cost/duration-not-a-number', 'GET', `/cost?duration=abc&${cost}`, undefined, 400, T.value),
  refused('cost/duration-missing', 'GET', `/cost?${cost}`, undefined, 400, T.value),
  refused('cost/bad-ratio', 'GET', '/cost?duration=5&aspect_ratio=2:1&resolution=720p', undefined, 400, T.value),
  refused('cost/board-only-ratio', 'GET', '/cost?duration=5&aspect_ratio=3:2&resolution=720p', undefined, 400, T.value),
  refused('cost/ratio-missing', 'GET', '/cost?duration=5&resolution=720p', undefined, 400, T.value),
  refused('cost/bad-resolution', 'GET', '/cost?duration=5&aspect_ratio=9:16&resolution=4k', undefined, 400, T.value),
  refused('cost/resolution-missing', 'GET', '/cost?duration=5&aspect_ratio=9:16', undefined, 400, T.value),
  refused('cost/magi-resolution-missing', 'GET', '/cost?model=magi_2&duration=5&aspect_ratio=9:16', undefined, 400, T.value),   // MAGI 도 해상도 검사는 먼저 받는다

  /* ----- GET /storyboard/cost ----- */
  boardCostOk('board-cost/16:9', 'aspect_ratio=16:9', boardCostArgv('16:9')),
  boardCostOk('board-cost/9:16-images-0', 'aspect_ratio=9:16&images=0', boardCostArgv('9:16')),
  boardCostOk('board-cost/1:1-images-2', 'aspect_ratio=1:1&images=2', boardCostArgv('1:1', placeholders(2))),
  boardCostOk('board-cost/3:2-images-20-capped-at-16', 'aspect_ratio=3:2&images=20', boardCostArgv('3:2', placeholders(16))),
  boardCostOk('board-cost/4:5-images-rounded', 'aspect_ratio=4:5&images=1.5', boardCostArgv('4:5', placeholders(2))),
  boardCostOk('board-cost/21:9-images-negative', 'aspect_ratio=21:9&images=-1', boardCostArgv('21:9')),
  refused('board-cost/bad-ratio', 'GET', '/storyboard/cost?aspect_ratio=2:1', undefined, 400, T.value),
  refused('board-cost/ratio-missing', 'GET', '/storyboard/cost', undefined, 400, T.value),

  /* ----- 길 읽기 (spec 4.1): 끝의 / 는 떼고, 없는 길·다른 방식·겹친 /·대문자는 404 ----- */
  { ...costOk('route/trailing-slash', `duration=25&${cost}`, costArgv('seedance_2_5', 25, '9:16', '720p', true)), path: `/cost/?duration=25&${cost}` },
  refused('route/unknown', 'GET', '/no-such-route', undefined, 404, T.notFound),
  refused('route/get-generate', 'GET', '/generate', undefined, 404, T.notFound),
  refused('route/post-cost', 'POST', `/cost?duration=26&${cost}`, {}, 404, T.notFound),
  refused('route/double-slash', 'GET', `//cost?duration=27&${cost}`, undefined, 404, T.notFound),
  refused('route/upper-case', 'GET', `/COST?duration=28&${cost}`, undefined, 404, T.notFound),

  /* ----- POST /generate: 성공 ----- */
  videoOk('generate/plain', {}),
  videoOk('generate/defaults', {}, { duration: 6 }, { body: { prompt: 'generate/defaults — 값을 거의 안 보낸 요청', duration: 6 } }),
  videoOk('generate/audio-off', { generate_audio: false }, { audio: false }),
  videoOk('generate/audio-string-false-is-on', { generate_audio: 'false' }, { audio: true }),
  videoOk('generate/empty-model-is-seedance', { model: '' }),
  refused('generate/unknown-model', 'POST', '/generate', videoBody('x', { model: 'sora' }), 400, T.modelUnknown),
  refused('generate/model-is-a-built-in-name', 'POST', '/generate', videoBody('x', { model: 'constructor' }), 400, T.modelUnknown),
  videoOk('generate/magi-prompt-15000-chars', { model: 'magi_2', prompt: '가'.repeat(15000) }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false'] }),
  refused('generate/magi-prompt-15001-chars', 'POST', '/generate', videoBody('x', { model: 'magi_2', prompt: '가'.repeat(15001) }), 413, T.promptLongMagi),
  videoOk('generate/each-field', { duration: 12, aspect_ratio: '21:9', resolution: '1080p' }, { duration: 12, aspect: '21:9', resolution: '1080p' }),
  videoOk('generate/magi', { model: 'magi_2', resolution: '480p' }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false'] }),
  videoOk('generate/magi-bad-resolution-is-fine', { model: 'magi_2', resolution: '4k' }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false'] }),
  videoOk('generate/magi-draft-flag-ignored', { model: 'magi_2', draft: true }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false'] }),
  videoOk('generate/muse', { model: 'muse_video_2_0', resolution: '1080p', generate_audio: false, draft: true }, { model: 'muse_video_2_0' }),
  videoOk('generate/muse-frames-become-refs', { model: 'muse_video_2_0', frames: true, images: two }, { model: 'muse_video_2_0', extra: refArgs(two) }),
  videoOk('generate/muse-30s', { model: 'muse_video_2_0', duration: 30, aspect_ratio: '21:9' }, { model: 'muse_video_2_0', duration: 30, aspect: '21:9' }),
  videoOk('generate/muse-prompt-32000-chars', { model: 'muse_video_2_0', prompt: '가'.repeat(32000) }, { model: 'muse_video_2_0' }),
  videoOk('generate/kling', { model: 'kling_4_5_preview', resolution: '1080p', generate_audio: false, draft: true, duration: 45 }, { model: 'kling_4_5_preview', resolution: '1080p', duration: 45 }),
  videoOk('generate/kling-480p-refs', { model: 'kling_4_5_preview', resolution: '480p', images: two }, { model: 'kling_4_5_preview', resolution: '480p', extra: refArgs(two) }),
  videoOk('generate/kling-frames', { model: 'kling_4_5_preview', resolution: '1080p', frames: true, images: two }, { model: 'kling_4_5_preview', resolution: '1080p', extra: [`--start-image=${fileToken(two[0])}`, `--end-image=${fileToken(two[1])}`] }),
  videoOk('generate/draft', { draft: true, resolution: '480p' }, { resolution: '480p', extra: ['--draft=true'] }),
  videoOk('generate/draft-string-true-is-not-draft', { draft: 'true' }),
  videoOk('generate/duration-string', { duration: '7' }, { duration: 7 }),
  videoOk('generate/duration-rounded-up', { duration: 3.5 }, { duration: 4 }),
  videoOk('generate/duration-rounded-down', { duration: 30.4 }, { duration: 30 }),
  videoOk('generate/frames-2', { frames: true, images: two }, { extra: ['--mode=omni_reference', `--start-image=${fileToken(two[0])}`, `--end-image=${fileToken(two[1])}`] }),
  videoOk('generate/magi-frames-2', { model: 'magi_2', frames: true, images: two },
    { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false', `--start-image=${fileToken(two[0])}`, `--end-image=${fileToken(two[1])}`] }),
  // 참고 영상 — 네 모델이 모두 받는다
  videoOk('generate/seedance-ref-videos', { refVideos: [clip5.url, clip16.url] }, { extra: ['--mode=omni_reference', clip5.arg, clip16.arg] }),
  videoOk('generate/seedance-frames-and-ref-video', { frames: true, images: two, refVideos: [clip5.url] }, { extra: ['--mode=omni_reference', `--start-image=${fileToken(two[0])}`, `--end-image=${fileToken(two[1])}`, clip5.arg] }),
  videoOk('generate/magi-ref-video', { model: 'magi_2', images: two, refVideos: [clip5.url] }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false', ...refArgs(two), clip5.arg] }),
  videoOk('generate/happy-wan-ref-video', { model: 'happy_wan', refVideos: [clip40.url] }, { model: 'happy_wan', extra: [clip40.arg] }),
  videoOk('generate/muse-ref-video', { model: 'muse_video_2_0', refVideos: [clip5.url] }, { model: 'muse_video_2_0', extra: [clip5.arg] }),
  videoOk('generate/refs-3', { images: three }, { extra: ['--mode=omni_reference', ...refArgs(three)] }),
  videoOk('generate/magi-refs-2', { model: 'magi_2', images: two }, { model: 'magi_2', resolution: '1080p', extra: ['--enhance_prompt=false', ...refArgs(two)] }),
  videoOk('generate/frames-flag-with-3-photos', { frames: true, images: three }, { extra: ['--mode=omni_reference', ...refArgs(three)] }),
  videoOk('generate/frames-flag-with-1-photo', { frames: true, images: [three[2]] }, { extra: ['--mode=omni_reference', ...refArgs([three[2]])] }),
  videoOk('generate/2-photos-without-frames-flag', { images: two }, { extra: ['--mode=omni_reference', ...refArgs(two)] }),
  videoOk('generate/refs-9', { images: nine }, { extra: ['--mode=omni_reference', ...refArgs(nine)] }),
  videoOk('generate/draft-with-refs', { draft: true, images: two }, { extra: ['--mode=omni_reference', ...refArgs(two), '--draft=true'] }),
  videoOk('generate/images-not-an-array', { images: 'nope' }),
  // 프롬프트는 어떤 글자가 들어 있어도 --prompt= 한 덩어리로 간다
  videoOk('generate/prompt-multiline', { prompt: 'generate/prompt-multiline\n\n[0-3초] 첫 줄\n   들여쓴 줄\n\n\n마지막 줄' }),
  videoOk('generate/prompt-quotes-and-shell', { prompt: 'generate/prompt-quotes-and-shell "큰따옴표" \'작은따옴표\' `백틱` $(whoami) ${HOME} ; rm -rf / && echo hi | cat > out < in' }),
  videoOk('generate/prompt-embedded-flags', { prompt: 'generate/prompt-embedded-flags 고양이 --resolution=1080p --draft=true -x --prompt=other --json' }),
  videoOk('generate/prompt-windows-specials', { prompt: 'generate/prompt-windows-specials C:\\dir\\ "q" \\\\ \\" %PATH% ^caret^ & | < > ! 끝이 역슬래시\\' }),
  videoOk('generate/prompt-unicode', { prompt: 'generate/prompt-unicode 图1의 인물이 걷는다 🐈\u200d⬛ — «따옴표» 日本語 ０１２ é' }),
  videoOk('generate/prompt-trimmed', { prompt: '  \n\t generate/prompt-trimmed 앞뒤 공백은 뗀다 \t\n ' }),
  videoOk('generate/prompt-crlf-and-tab', { prompt: 'generate/prompt-crlf-and-tab 첫 줄\r\n둘째 줄\t탭\r\n\r\n넷째 줄' }),
  videoOk('generate/prompt-equals-and-dashes-inside', { prompt: 'generate/prompt-equals-and-dashes-inside x=y --a=b - - -- =끝' }),
  videoOk('generate/prompt-number', { prompt: 1234567 }),
  videoOk('generate/prompt-25000-chars', { prompt: '가'.repeat(25000) }),
  // 초안 확정: 요청이 보낸 프롬프트·길이·비율·소리·모델·사진은 버리고 초안의 것을 쓴다. 해상도만 요청의 것
  videoOk('generate/draft-confirm', { draft_job_id: FAKE.video.draftDone, resolution: '1080p', prompt: '이 프롬프트는 쓰이지 않는다', duration: 99,
    aspect_ratio: '2:1', generate_audio: false, model: 'magi_2', draft: true, frames: true, images: two },
  { prompt: FAKE.draftDone.prompt, duration: 8, aspect: '16:9', resolution: '1080p', audio: true,
    extra: ['--mode=omni_reference', ...idArgs(FAKE.draftDone.mediaIds), '--draft=false', `--draft_job_id=${FAKE.video.draftDone}`] },
  { before: [['generate', 'get', FAKE.video.draftDone]] }),
  videoOk('generate/draft-confirm-legacy-shape', {}, { prompt: FAKE.draftLegacy.prompt, audio: false,
    extra: ['--mode=omni_reference', ...idArgs(FAKE.draftLegacy.mediaIds), '--draft=false', `--draft_job_id=${FAKE.video.draftLegacy}`] },
  { body: { draft_job_id: FAKE.video.draftLegacy }, before: [['generate', 'get', FAKE.video.draftLegacy]] }),
  videoOk('generate/draft-confirm-get-returns-array', {}, { prompt: '시나리오 초안: 강가의 자전거.', duration: 6, aspect: '4:3', resolution: '480p',
    extra: ['--draft=false', `--draft_job_id=${X(1)}`] },
  { body: { draft_job_id: X(1), resolution: '480p' }, before: [['generate', 'get', X(1)]], scenario: { [`generate get ${X(1)}`]: { out: [scenarioDraft(X(1), {})] } } }),
  // 초안에 붙은 영상 · 소리는 사진으로 넘기지 않는다
  videoOk('generate/draft-confirm-video-and-song', {}, { prompt: '시나리오 초안: 강가의 자전거.', duration: 6, aspect: '4:3', resolution: '720p',
    extra: ['--mode=omni_reference', ...idArgs([MEDIA[0]]), ...[1, 2].map((n) => `--video-references=${CLIP(n).data.id}`), `--audio-references=${TUNE.data.id}`, '--draft=false', `--draft_job_id=${NONE(5)}`] },
  { body: { draft_job_id: NONE(5), resolution: '720p' }, before: [['generate', 'get', NONE(5)]],
    scenario: { [`generate get ${NONE(5)}`]: { out: [scenarioDraft(NONE(5), { medias: [IMAGE, CLIP(1), TUNE, CLIP(2)] })] } } }),
  // 만들기 답에서 작업 번호 꺼내기 (모양이 여러 가지)
  videoOk('generate/create-returns-objects', {}, {}, { scenario: createOut([{ id: X(2), status: 'pending' }]), json: { id: X(2), status: 'pending' } }),
  videoOk('generate/create-returns-one-object', {}, {}, { scenario: createOut({ id: X(3), status: 'in_progress' }), json: { id: X(3), status: 'in_progress' } }),
  videoOk('generate/create-returns-jobs-list', {}, {}, { scenario: createOut({ jobs: [{ id: X(4) }] }), json: { id: X(4), status: 'queued' } }),
  videoOk('generate/create-returns-job_id', {}, {}, { scenario: createOut([{ job_id: X(5), status: 'queued' }]), json: { id: X(5), status: 'queued' } }),
  videoOk('generate/create-returns-plain-text', {}, {}, { scenario: createOut(`Created job ${X(6)} (queued)\n`), json: { id: X(6), status: 'queued' } }),

  /* ----- POST /generate: 입력 검사 실패 (CLI 를 부르지 않는다) ----- */
  refused('generate/prompt-empty', 'POST', '/generate', videoBody('x', { prompt: '' }), 400, T.promptEmpty),
  refused('generate/prompt-missing', 'POST', '/generate', { duration: 5, aspect_ratio: '9:16', resolution: '720p' }, 400, T.promptEmpty),
  refused('generate/prompt-only-whitespace', 'POST', '/generate', videoBody('x', { prompt: '  \n\t ' }), 400, T.promptEmpty),
  refused('generate/prompt-25001-chars', 'POST', '/generate', videoBody('x', { prompt: '가'.repeat(25001) }), 413, T.promptLong),
  refused('generate/muse-prompt-32001-chars', 'POST', '/generate', videoBody('x', { model: 'muse_video_2_0', prompt: '가'.repeat(32001) }), 413, T.promptLongMuse),
  refused('generate/muse-duration-31', 'POST', '/generate', videoBody('generate/muse-duration-31', { model: 'muse_video_2_0', duration: 31 }), 400, T.duration),
  refused('generate/kling-720p', 'POST', '/generate', videoBody('x', { model: 'kling_4_5_preview', resolution: '720p' }), 400, 'Kling 4.5는 480p와 1080p만 만들 수 있어요.'),
  refused('generate/kling-duration-46', 'POST', '/generate', videoBody('x', { model: 'kling_4_5_preview', resolution: '1080p', duration: 46 }), 400, 'Kling 4.5는 길이가 4~45초여야 합니다.'),
  refused('generate/kling-prompt-32001-chars', 'POST', '/generate', videoBody('x', { model: 'kling_4_5_preview', resolution: '1080p', prompt: '가'.repeat(32001) }), 413, '프롬프트가 너무 깁니다 (Kling 4.5는 32,000자까지).'),
  refused('generate/kling-ref-video', 'POST', '/generate', videoBody('x', { model: 'kling_4_5_preview', resolution: '1080p', refVideos: [clip5.url] }), 400, 'Kling 4.5는 참고 영상을 받지 않아요. 참고 영상을 빼거나 Happy Wan을 골라 주세요.'),
  refused('generate/kling-photos-11', 'POST', '/generate', videoBody('x', { model: 'kling_4_5_preview', resolution: '1080p', images: makePhotos(11, 'mixed') }), 400, '참조 사진은 10장까지예요.'),
  refused('generate/magi-ref-video-frames', 'POST', '/generate', videoBody('x', { model: 'magi_2', frames: true, images: two, refVideos: [clip5.url] }), 400, 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 참고 영상을 함께 쓸 수 없어요.'),
  refused('generate/magi-ref-video-short', 'POST', '/generate', videoBody('x', { model: 'magi_2', refVideos: [clip1.url] }), 400, '참고 영상은 한 개 2~30초여야 합니다 (MAGI-2).'),
  refused('generate/magi-ref-video-total', 'POST', '/generate', videoBody('x', { model: 'magi_2', refVideos: [clip16.url, clip16.url] }), 400, 'MAGI-2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.'),
  refused('generate/magi-ref-video-count', 'POST', '/generate', videoBody('x', { model: 'magi_2', refVideos: Array.from({ length: 6 }, () => clip5.url) }), 400, '참고 영상은 5개까지예요.'),
  refused('generate/seedance-ref-video-short', 'POST', '/generate', videoBody('x', { refVideos: [clip1.url] }), 400, '참고 영상은 한 개 2~30초여야 합니다 (Seedance 2.5).'),
  refused('generate/seedance-ref-video-long', 'POST', '/generate', videoBody('x', { refVideos: [clip40.url] }), 400, '참고 영상은 한 개 2~30초여야 합니다 (Seedance 2.5).'),
  refused('generate/seedance-ref-video-total', 'POST', '/generate', videoBody('x', { refVideos: [clip16.url, clip16.url] }), 400, 'Seedance 2.5는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.'),
  refused('generate/seedance-ref-video-count', 'POST', '/generate', videoBody('x', { refVideos: Array.from({ length: 11 }, () => clip5.url) }), 400, '참고 영상은 10개까지예요.'),
  refused('generate/happy-wan-ref-video-total', 'POST', '/generate', videoBody('x', { model: 'happy_wan', refVideos: [clip40.url, clip16.url] }), 400, '참고 영상은 모두 합쳐 45초까지예요.'),
  refused('generate/muse-ref-video-total', 'POST', '/generate', videoBody('x', { model: 'muse_video_2_0', refVideos: [clip16.url, clip16.url] }), 400, 'Muse Video 2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.'),
  refused('generate/prompt-starts-with-dash', 'POST', '/generate', videoBody('x', { prompt: '--evil --resolution=1080p' }), 400, T.promptDash),
  refused('generate/prompt-dash-after-trim', 'POST', '/generate', videoBody('x', { prompt: '  \n-x' }), 400, T.promptDash),
  refused('generate/duration-3', 'POST', '/generate', videoBody('generate/duration-3', { duration: 3 }), 400, T.duration),
  refused('generate/duration-31', 'POST', '/generate', videoBody('generate/duration-31', { duration: 31 }), 400, T.duration),
  refused('generate/duration-30.5', 'POST', '/generate', videoBody('generate/duration-30.5', { duration: 30.5 }), 400, T.duration),
  refused('generate/duration-missing', 'POST', '/generate', { prompt: 'generate/duration-missing', aspect_ratio: '9:16', resolution: '720p' }, 400, T.duration),
  refused('generate/duration-not-a-number', 'POST', '/generate', videoBody('generate/duration-not-a-number', { duration: 'abc' }), 400, T.duration),
  refused('generate/bad-ratio', 'POST', '/generate', videoBody('generate/bad-ratio', { aspect_ratio: '2:1' }), 400, T.ratio),
  refused('generate/board-only-ratio', 'POST', '/generate', videoBody('generate/board-only-ratio', { aspect_ratio: '3:2' }), 400, T.ratio),
  refused('generate/bad-resolution', 'POST', '/generate', videoBody('generate/bad-resolution', { resolution: '4k' }), 400, T.resolution),
  // 검사 순서: 프롬프트 → 길이 → 비율 → 해상도 → 사진
  refused('generate/order-prompt-before-duration', 'POST', '/generate', videoBody('x', { prompt: '', duration: 99 }), 400, T.promptEmpty),
  refused('generate/order-duration-before-ratio', 'POST', '/generate', videoBody('generate/order-duration-before-ratio', { duration: 99, aspect_ratio: '2:1' }), 400, T.duration),
  refused('generate/order-ratio-before-resolution', 'POST', '/generate', videoBody('generate/order-ratio-before-resolution', { aspect_ratio: '2:1', resolution: '4k' }), 400, T.ratio),
  refused('generate/order-fields-before-photos', 'POST', '/generate', videoBody('generate/order-fields-before-photos', { resolution: '4k', images: [gif] }), 400, T.resolution),
  refused('generate/photo-gif', 'POST', '/generate', videoBody('generate/photo-gif', { images: [gif] }), 400, T.photoType),
  refused('generate/photo-not-a-data-url', 'POST', '/generate', videoBody('generate/photo-not-a-data-url', { images: ['https://cdn.example.invalid/a.png'] }), 400, T.photoType),
  refused('generate/photo-null-entry', 'POST', '/generate', videoBody('generate/photo-null-entry', { images: [PNG_DATA_URL, null] }), 400, T.photoType),
  refused('generate/photo-wrong-magic', 'POST', '/generate', videoBody('generate/photo-wrong-magic', { images: [`data:image/png;base64,${jpegBytes(1).toString('base64')}`] }), 400, T.photoBroken),
  refused('generate/photo-webp-wrong-magic', 'POST', '/generate',
    videoBody('generate/photo-webp-wrong-magic', { images: [`data:image/webp;base64,${Buffer.from('RIFF\u0010\u0000\u0000\u0000WAVEfmt ', 'latin1').toString('base64')}`] }), 400, T.photoBroken),
  refused('generate/photo-empty-after-decode', 'POST', '/generate', videoBody('generate/photo-empty-after-decode', { images: ['data:image/png;base64,===='] }), 413, T.photoSize),
  refused('generate/photos-31', 'POST', '/generate', videoBody('generate/photos-31', { images: makePhotos(31, 'mixed') }), 400, T.photos30),
  { name: 'generate/photo-over-30mb', method: 'POST', path: '/generate', large: true,   // 본문 약 40MB — 읽을 때마다 새로 만든다
    get body() {
      const big = Buffer.alloc(30 * 1024 * 1024 + 1);
      pngBytes(1).copy(big);
      return videoBody('generate/photo-over-30mb', { images: [`data:image/png;base64,${big.toString('base64')}`] });
    },
    compare: { status: true, generateArgv: true, errorText: true }, expect: { status: 413, calls: [], error: T.photoSize } },
  refused('generate/body-not-json', 'POST', '/generate', '{"prompt": "generate/body-not-json", ', 400, T.json),
  // 초안 확정 실패
  refused('generate/draft-confirm-bad-uuid', 'POST', '/generate', { draft_job_id: 'not-a-uuid' }, 400, T.draftId),
  draftRefused('generate/draft-confirm-not-completed', FAKE.video.draftPending, 409, T.draftNotDone),
  draftRefused('generate/draft-confirm-not-a-draft', FAKE.video.plain, 400, T.draftMissing),
  draftRefused('generate/draft-confirm-magi-job', FAKE.video.magi, 400, T.draftMissing),
  draftRefused('generate/draft-confirm-unknown-job', FAKE.missing, 400, T.draftMissing),
  draftRefused('generate/draft-confirm-draft-prompt-starts-with-dash', X(7), 400, T.promptDash,
    { [`generate get ${X(7)}`]: { out: scenarioDraft(X(7), { prompt: '-초안의 프롬프트도 검사를 받는다' }) } }),

  /* ----- POST /generate: Higgsfield 가 거절 (상태 코드만 같다 — 문장은 서버가 일부러 다르다) ----- */
  rejected(videoOk('generate/create-rejected-credits', {}), 402, 'Error: Not enough credits\n'),
  rejected(videoOk('generate/create-rejected-other', {}), 502, 'Error: duration: Input should be less than or equal to 30\n'),

  /* ----- 일부러 다른 경우 (상태 코드는 견주지 않는다. CLI 에 간 인자는 같다) — board/body-empty 도 같은 종류 ----- */
  differs(videoOk('generate/create-exit-0-without-id', {}, {}, { scenario: createOut([]) }), 502, { status: 504, code: 'unknown_state' },
    '만들기가 0번으로 끝났는데 작업 번호가 없을 때: 도우미는 502, 서버는 「접수됐는지 모름」 504 (spec 7.2-12).'),
  { name: 'generate/prompt-nul', method: 'POST', path: '/generate', body: videoBody('generate/prompt-nul', { prompt: 'generate/prompt-nul a\u0000b' }),
    compare: { status: false, generateArgv: true }, expect: { status: 500, calls: [], error: '도우미에서 오류가 났습니다.' },
    server: { status: 400, code: 'bad_input', error: '프롬프트에 쓸 수 없는 글자가 들어 있어요.' },
    note: '도우미는 검사를 통과시킨 뒤 spawn 이 NUL 을 거절해 500 이 된다 (그날 한도 1개도 이미 센다). 서버는 400 으로 먼저 막는다.' },
  { name: 'generate/body-empty', method: 'POST', path: '/generate', body: '',
    compare: { status: false, generateArgv: true }, expect: { status: 413, calls: [], error: T.bodyBig9 },
    server: { status: 400, code: 'bad_input', error: T.json },
    note: '도우미는 Content-Length 가 0 이거나 없으면 413 이다. 서버는 길이 없는 요청을 받고, 빈 본문은 400 이다 (spec 7.1).' },

  /* ----- POST /storyboard ----- */
  boardOk('board/plain', { aspect_ratio: '16:9' }, {}, { scenario: createOut([FAKE.board.done]), json: { id: FAKE.board.done, status: 'queued' } }),
  boardOk('board/default-ratio', {}),
  boardOk('board/refs-2', { aspect_ratio: '9:16', images: two }, { aspect: '9:16', extra: refArgs(two) },
    { scenario: createOut([{ id: FAKE.board.http, status: 'queued' }]), json: { id: FAKE.board.http, status: 'queued' } }),
  boardOk('board/refs-4', { aspect_ratio: '1:1', images: four }, { aspect: '1:1', extra: refArgs(four) },
    { scenario: createOut([FAKE.board.otherType]), json: { id: FAKE.board.otherType, status: 'queued' } }),
  boardOk('board/board-only-ratio', { aspect_ratio: '3:2' }, { aspect: '3:2' },
    { scenario: createOut({ id: FAKE.board.pending, status: 'in_progress' }), json: { id: FAKE.board.pending, status: 'in_progress' } }),
  boardOk('board/prompt-multiline-and-shell', { prompt: 'board/prompt-multiline-and-shell\n\n1컷: "안녕" $(whoami)\n2컷: --quality=low 끝\\', aspect_ratio: '21:9' }, { aspect: '21:9' }),
  refused('board/refs-17', 'POST', '/storyboard', { prompt: 'board/refs-17', aspect_ratio: '16:9', images: makePhotos(17, 'mixed') }, 400, T.photos16),
  refused('board/bad-ratio', 'POST', '/storyboard', { prompt: 'board/bad-ratio', aspect_ratio: '2:1' }, 400, T.ratio),
  refused('board/prompt-empty', 'POST', '/storyboard', { prompt: '', aspect_ratio: '16:9' }, 400, T.boardPromptEmpty),
  refused('board/prompt-32001-chars', 'POST', '/storyboard', { prompt: '콘'.repeat(32001), aspect_ratio: '16:9' }, 413, T.boardPromptLong),
  refused('board/prompt-starts-with-dash', 'POST', '/storyboard', { prompt: '-콘티', aspect_ratio: '16:9' }, 400, T.promptDash),
  refused('board/photo-gif', 'POST', '/storyboard', { prompt: 'board/photo-gif', aspect_ratio: '16:9', images: [gif] }, 400, T.photoType),
  refused('board/body-not-json', 'POST', '/storyboard', 'board/body-not-json', 400, T.json),
  { name: 'board/body-empty', method: 'POST', path: '/storyboard', body: '',   // 일부러 다르다 — generate/body-empty 와 같은 까닭
    compare: { status: false, generateArgv: true }, expect: { status: 413, calls: [], error: T.bodyBig4 },
    server: { status: 400, code: 'bad_input', error: T.json },
    note: '도우미는 Content-Length 가 0 이거나 없으면 413 이다. 서버는 길이 없는 요청을 받고, 빈 본문은 400 이다 (spec 7.1).' },
  rejected(boardOk('board/create-rejected-other', {}), 502, 'Error: prompt: Input should be a valid string\n'),

  /* ----- 목록: 위에서 등록된 콘티 (반드시 맨 뒤) — 다른 모델로 드러난 것·등록 안 된 것은 빠진다 ----- */
  { name: 'board-list/registered-rows', method: 'GET', path: '/storyboard/list',
    compare: { status: true, generateArgv: true, json: ['items'] },
    expect: { status: 200, calls: ['list'], argv: [['generate', 'list', '--image', '--size', '60']], itemIds: [FAKE.board.pending, FAKE.board.done, FAKE.board.http] } },
];
