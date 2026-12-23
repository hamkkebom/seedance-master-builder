// 「돈이 드는 길」 시험들(generate · storyboard · limits · replay · reads)이 함께 쓰는 작은 도구.
// 이 파일을 그냥 실행하면 아무 일도 하지 않는다 (「node --test」가 test/ 아래 파일을 모두 돌려도 괜찮게).
// 기대 값은 서버 코드에서 가져오지 않는다 — 문장 · 상태 코드는 spec 4.4 를 그대로 옮겨 적었다.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { commandOf } from './harness.mjs';
import { jpegBytes, pngBytes, webpBytes } from './parity-cases.mjs';

export const G = Object.freeze(['--json', '--no-color']);   // CLI 를 부를 때 늘 뒤에 붙는 두 인자 (spec 6.3)
export const MB = 1024 * 1024;
export const PHOTO_MAX = 30 * MB;                            // 사진 한 장 (spec 6.6)
// 요청 글 하나의 크기 한도. 이보다 큰 첨부는 /upload 로 먼저 올린다
export const MAX_GEN_BODY = 180 * MB;
export const MAX_BOARD_BODY = 180 * MB;

/* ---------- spec 4.4: 코드 → 상태 · 문장 · Retry-After ---------- */
export const CATALOGUE = Object.freeze({
  busy: { status: 503, retryAfter: 30, text: '지금 다른 분의 요청을 처리하고 있어요. 30초쯤 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  paused: { status: 503, text: '지금은 관리자가 만들기를 잠시 멈춰 두었어요. 관리자에게 물어봐 주세요.' },
  state: { status: 503, text: '서버가 오늘 만든 수를 읽지 못해 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-2)' },
  hf_login: { status: 503, text: '서버의 Higgsfield 로그인이 풀렸어요. 관리자에게 알려 주세요. 다시 연결되면 바로 만들 수 있어요. (안내 번호 S-4)' },
  hf_workspace: { status: 503, text: '서버가 쓸 Higgsfield 작업공간이 정해지지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-6)' },
  hf_unreachable: { status: 503, retryAfter: 60, text: 'Higgsfield와 연결이 잠시 안 되고 있어요. 1분 뒤 다시 눌러 주세요.' },
  hf_credits: { status: 402, text: 'Higgsfield 크레딧이 부족해요. 관리자가 충전한 뒤 다시 눌러 주세요.' },
  hf_error: { status: 502, text: 'Higgsfield가 요청을 받지 않았어요. 잠시 뒤 다시 눌러 주세요.' },
  unknown_state: { status: 504, text: '접수됐는지 확인하지 못했어요. 「만든 영상」에 새 영상이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.' },
  unknown_state_board: { status: 504, text: '접수됐는지 확인하지 못했어요. 콘티 목록에 새 그림이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.' },
  in_progress: { status: 409, text: '같은 요청을 이미 접수하고 있어요. 잠시 뒤 목록을 확인해 주세요.' },
  check_first: { status: 409, text: '방금 요청이 접수됐는지 확인하지 못했어요. 목록을 먼저 확인하고, 없으면 2분 뒤 다시 눌러 주세요.' },
  limit_video: { status: 429, text: '오늘 팀 전체가 만들 수 있는 영상 수({limit}개)를 다 썼어요. 내일 0시부터 다시 만들 수 있어요. 급하면 관리자에게 한도를 늘려 달라고 해 주세요.' },
  limit_seconds: { status: 429, text: '오늘 팀 전체 영상 길이 한도({limit}초 중 {used}초 사용)를 넘어요. 더 짧게 만들거나 내일 만들어 주세요.' },
  limit_board: { status: 429, text: '오늘 팀 전체가 만들 수 있는 콘티 수({limit}장)를 다 썼어요. 내일 0시부터 다시 만들 수 있어요. 급하면 관리자에게 한도를 늘려 달라고 해 주세요.' },
  limit_credits: { status: 429, text: '오늘 팀 전체 크레딧 한도({limit})를 넘어요. 내일 다시 만들거나 관리자에게 알려 주세요.' },
  job_too_costly: { status: 400, text: '이 설정은 한 번에 쓸 수 있는 크레딧({limit})을 넘어요. 길이나 해상도를 낮춰 주세요.' },
  save_failed: { status: 500, text: '오늘 만든 수를 기록하지 못해 만들지 않았어요. 관리자에게 알려 주세요.' },
  slow_upload: { status: 408, text: '사진을 올리는 데 너무 오래 걸렸어요. 인터넷 연결을 확인하고 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  board_not_ours: { status: 404, text: '메이커로 만든 콘티가 아니라서 가져올 수 없어요.' },
});

// 입력 검사 문장 — spec 4.4 (PC 도우미의 문장 그대로, code 는 bad_input)
export const INPUT = Object.freeze({
  value: '값이 올바르지 않습니다.',
  bigVideo: '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진·영상은 하나씩 먼저 올려요.',
  bigBoard: '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진은 하나씩 먼저 올려요.',
  json: '요청 본문이 JSON이 아니거나 너무 큽니다.',
  draftId: '초안 번호가 올바르지 않습니다.',
  draftMissing: '확정할 초안을 찾지 못했어요.',
  draftPending: '초안이 다 만들어진 뒤에 확정할 수 있어요.',
  promptEmpty: '프롬프트가 비어 있습니다.',
  promptLong: '프롬프트가 너무 깁니다.',
  modelUnknown: '모르는 영상 모델이에요. 메이커를 새로고침한 뒤 모델을 다시 골라 주세요.',
  promptDash: '프롬프트는 -로 시작할 수 없습니다.',
  promptChars: '프롬프트에 쓸 수 없는 글자가 들어 있어요.',
  duration: '길이는 4~30초여야 합니다.',
  durationWan: 'Happy Wan은 길이가 4~45초여야 합니다.',
  ratio: '허용되지 않은 화면 비율입니다.',
  resolution: '허용되지 않은 해상도입니다.',
  photos30: '참조 사진은 30장까지예요.',
  photos16: '참조 사진은 16장까지예요.',
  photoType: '사진은 PNG·JPG·WEBP만 쓸 수 있어요.',
  photoSize: '사진 한 장은 30MB까지예요.',
  photoBroken: '사진 파일이 올바르지 않아요.',
  boardId: '콘티 번호가 올바르지 않습니다.',
  boardPending: '콘티가 다 그려진 뒤에 쓸 수 있어요.',
  boardFetch: '콘티 그림을 받지 못했어요.',
  boardBig: '콘티 그림이 30MB를 넘어 참조로 쓸 수 없어요.',
  boardRetry: '콘티 그림을 받지 못했어요. 잠시 뒤 다시 눌러 주세요.',
  boardPromptEmpty: '콘티 프롬프트가 비어 있습니다.',
  boardPromptLong: '콘티 프롬프트가 너무 깁니다.',
});

// 서버 문장에 나오면 안 되는 낱말 (spec 0)
export const BANNED_WORDS = Object.freeze(['도우미', '이 컴퓨터', '터미널', 'npm', 'CLI', 'SEEDANCE_', 'HIGGSFIELD_', 'Railway', 'Supabase']);

const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));

export function assertJsonAnswer(r, where = '') {
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8', where);
  assert.equal(r.headers['cache-control'], 'no-store', where);
}

// 목록에 있는 오류: 상태 · { error, code } · Retry-After 가 spec 4.4 그대로인가
// hf_error 는 뒤에 「 (원문: …)」이 붙을 수 있다 (spec 6.4) → detail 로 기대하는 원문을 준다 (null = 붙으면 안 된다, undefined = 안 본다)
export function expectFail(r, code, { vars = {}, detail, where = '' } = {}) {
  const entry = CATALOGUE[code];
  assert.ok(entry, `시험이 모르는 코드: ${code}`);
  const note = `${where ? `${where}: ` : ''}${r.status} ${r.text}`;
  assert.equal(r.status, entry.status, note);
  assert.ok(r.json && typeof r.json === 'object', note);
  assert.deepEqual(Object.keys(r.json).sort(), ['code', 'error'], note);
  assert.equal(r.json.code, code, note);
  const text = fill(entry.text, vars);
  if (code === 'hf_error' && detail !== null) {
    if (detail === undefined) assert.ok(r.json.error === text || r.json.error.startsWith(`${text} (원문: `), note);
    else assert.equal(r.json.error, `${text} (원문: ${detail})`, note);
  } else assert.equal(r.json.error, text, note);
  assert.equal(r.headers['retry-after'], entry.retryAfter ? String(entry.retryAfter) : undefined, `Retry-After — ${note}`);
  assertJsonAnswer(r, note);
  for (const word of BANNED_WORDS) assert.ok(!r.json.error.includes(word), `문장에 쓰면 안 되는 낱말 「${word}」: ${r.json.error}`);
}

// 입력 검사 오류: 도우미의 상태 · 문장 + code bad_input
export function expectInput(r, status, text, where = '') {
  const note = `${where ? `${where}: ` : ''}${r.status} ${r.text}`;
  assert.equal(r.status, status, note);
  assert.deepEqual(r.json, { error: text, code: 'bad_input' }, note);
  assert.equal(r.headers['retry-after'], undefined, note);
  assertJsonAnswer(r, note);
}

/* ---------- 요청 본문 ---------- */
export const videoBody = (prompt, more = {}) => ({ prompt, duration: 5, aspect_ratio: '9:16', resolution: '720p', ...more });
export const boardBody = (prompt, more = {}) => ({ prompt, aspect_ratio: '16:9', ...more });
// 만들기 인자 (spec 7.2-11 · 7.4) — 뒤에 붙는 것은 extra 로
export const videoArgv = (prompt, { model = 'seedance_2_5', duration = 5, aspect = '9:16', resolution = '720p', audio = true, extra = [] } = {}) => [
  'generate', 'create', model, `--prompt=${prompt}`, `--duration=${duration}`, `--aspect_ratio=${aspect}`, `--resolution=${resolution}`, `--generate_audio=${audio}`, ...extra];
export const boardArgv = (prompt, { aspect = '16:9', quality = 'high', extra = [] } = {}) => [
  'generate', 'create', 'gpt_image_2_6', `--prompt=${prompt}`, `--aspect_ratio=${aspect}`, `--quality=${quality}`, '--resolution=2k', ...extra];
export const videoCostArgv = ({ model = 'seedance_2_5', duration = 5, aspect = '9:16', resolution = '720p', audio = true, extra = [] } = {}) => [
  'generate', 'cost', model, '--prompt=cost', `--duration=${duration}`, `--aspect_ratio=${aspect}`, `--resolution=${resolution}`, `--generate_audio=${audio}`, ...extra];
export const boardCostArgv = ({ aspect = '16:9', quality = 'high', extra = [] } = {}) => ['generate', 'cost', 'gpt_image_2_6', '--prompt=cost', `--aspect_ratio=${aspect}`, `--quality=${quality}`, '--resolution=2k', ...extra];
// 값만 물을 때 쓰는 가짜 사진 번호 (도우미 502 · 608번째 줄)
export const placeholders = (n) => Array.from({ length: n }, (_, i) => `--image-references=00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

/* ---------- 가짜 CLI 기록 ---------- */
export const callsOf = (server, command) => server.cliCalls().filter((call) => commandOf(call) === command);
export const createsOf = (server) => callsOf(server, 'generate create');
// 기록 한 줄의 인자에서 끝의 --json --no-color 를 떼어 돌려준다 (붙어 있지 않으면 시험이 깨진다)
export function argvOf(call) {
  assert.deepEqual(call.argv.slice(-2), [...G], `--json --no-color 로 끝나야 한다: ${JSON.stringify(call.argv.slice(-3))}`);
  return call.argv.slice(0, -2);
}

/* ---------- 오늘 만든 수 ---------- */
// state.json 에 적힌 수 (spec 6.2). 아직 한 번도 쓰지 않았으면(파일 없음) 모두 0
export function counts(server) {
  const s = server.files.readState();
  if (!s) return { videos: 0, seconds: 0, boards: 0, videoCredits: 0, boardCredits: 0, jobs: [] };
  return { videos: s.video.count, seconds: s.video.seconds, boards: s.board.count, videoCredits: s.video.credits, boardCredits: s.board.credits, jobs: Object.keys(s.jobs) };
}
export const used = (server) => { const c = counts(server); return [c.videos, c.seconds, c.boards]; };

// 다 끝난 뒤의 만들기 호출들 — 막 뜬 프로세스가 아직 기록을 쓰지 못했을 수 있어, 도는 것이 없을 때까지 기다린 뒤 센다
export async function settledCreates(server, timeoutMs = 15000) {
  await server.idle(timeoutMs);
  return createsOf(server);
}
// 감사 로그 (spec 7.2-12: msg 'create' 한 줄)
export const auditLines = (server) => server.lines().filter((line) => line.msg === 'create');

/* ---------- 사진 ---------- */
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const PHOTO_PREFIX = 'seedance-server-';   // spec 6.6: os.tmpdir() 아래 이 이름으로 시작하는 폴더
const PHOTO_BYTES = { png: pngBytes, jpeg: jpegBytes, webp: webpBytes };
// 이 시험만 아는 사진: 진짜 사진 뒤에 무작위 바이트를 붙인다 (앞머리가 맞으면 사진으로 받는다).
// 다른 시험 프로세스도 같은 임시 폴더에 사진을 두므로, 「내 사진이 남았는가」는 내용(sha256)으로만 가릴 수 있다
export function uniquePhoto(type = 'png', size = 0) {
  const head = PHOTO_BYTES[type](1);
  const tail = randomBytes(24);
  const bytes = Buffer.concat([head, tail, Buffer.alloc(Math.max(0, size - head.length - tail.length))]);
  return { url: `data:image/${type};base64,${bytes.toString('base64')}`, bytes, hash: sha256(bytes), ext: type === 'jpeg' ? 'jpg' : type };
}
export const photoFolders = () => readdirSync(tmpdir()).filter((name) => name.startsWith(PHOTO_PREFIX)).sort();
// 그 사진(sha256)을 담고 있는 임시 사진 폴더들. 훑는 사이 남의 폴더가 사라지는 것은 흔한 일이라 넘어간다
export function foldersHolding(photo) {
  const found = [];
  for (const name of photoFolders()) {
    const dir = path.join(tmpdir(), name);
    try {
      for (const file of readdirSync(dir)) {
        const full = path.join(dir, file);
        if (statSync(full).size === photo.bytes.length && sha256(readFileSync(full)) === photo.hash) { found.push(dir); break; }
      }
    } catch { /* 그사이 지워진 폴더 */ }
  }
  return found;
}

/* ---------- 그 밖 ---------- */
export const clientTag = (client) => createHash('sha256').update(client).digest('hex').slice(0, 8);   // spec 4.3: sha256 의 앞 8글자만 저장한다
export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
let serial = 0;
// 시험마다 다른 프롬프트 — 같은 본문은 「같은 요청」으로 묶이기 때문 (spec 7.5)
export const uniquePrompt = (label) => { serial += 1; return `${label} #${serial} — 골목길을 걷는 고양이`; };
