// 영상 경로 — /account /accounts /list /cost /generate, 그리고 「만들기」의 공통 흐름(runCreate, 콘티도 같이 쓴다).
// 입력 검사 순서 · 문장 · 프로그램 인자는 PC 도우미(tools/hf-helper.mjs)와 글자 하나 다르지 않게 옮겼다 (parity 시험이 견준다).
// 도우미와 다른 것은 돈을 지키는 쪽뿐이다: 한도는 팀 전체로 세고, 프로그램을 띄우는 바로 그 순간에 올린다.
// ctx 는 이 요청이 쓰는 계정의 것이다 (ctx.slot · ctx.cli · ctx.reader · ctx.login) — 한도 · 같은 요청 표는 모든 계정이 함께 쓴다.
import { creditsOf } from './accounts.mjs';
import { BusyError, errorLine, parseJson, promptFlag, reasonLine } from './cli.mjs';
import { saveImages, saveRefAudios, saveRefVideos, saveSong } from './images.mjs';
import { describeError } from './log.mjs';
import { maskEmail } from './login.mjs';
import { AppError, badInput, fail, INPUT } from './messages.mjs';
import { EXTEND_RANGE, PREV_SECONDS, PREV_SECONDS_RANGE } from './prev-clip.mjs';
import { nextMonthAt } from './usage.mjs';

// 메이커가 보낸 값 → 글. JSON 으로도 String() 이 던지는 값을 보낼 수 있다({"toString":1,"valueOf":1}) →
// 코드 오류(500)로 떨어지지 않게 그 칸의 400 으로 답한다
export function asText(v, text) {
  try { return String(v); } catch { throw badInput(400, text); }
}

const MODEL = 'seedance_2_5';
// 고를 수 있는 모델 — 하나가 한 줄 (도우미의 MODEL_SPECS · 메이커의 VIDEO_MODELS 와 같이 바꾼다. 새 모델은 /health 표시도 하나 더).
//   max: 한 번에 만들 수 있는 길이(초, Higgsfield CLI 가 그 넘게는 거절한다) · durationText: 길이가 틀렸을 때의 글
// Seedance 만 초안 · omni_reference 가 있다. 나머지는 첫·끝 장면 사진을 참조(사진 · 노래 · 영상)와 함께 받지 않는다
// magi_2 = MAGI-2 (언제나 1080p · 자동 보강 끔) · happy_wan = Happy Wan (해상도 선택 · 초안 없음)
// muse_video_2_0 = Muse Video 2 (Meta). Higgsfield 모델 표(2026-12-20 확인)의 인자는 mode · duration(4~30초) · 화면 비율이다 —
//   해상도(언제나 720p) · 소리 켜기(언제나 켜짐) 칸이 없어 --resolution · --generate_audio 를 보내지 않는다. 첫·끝 장면 칸도 없어
//   두 장은 참조 사진으로 보낸다 (메이커 글이 「@Image1 로 열고 @Image2 로 끝난다」고 적는다 — Meta 공식 가이드의 keyframe 쓰는 법)
//   mode 는 기본 generate. 앞 편을 이어 만들 때만 video_extend (앞 편 전체를 소리까지 보내고 새 부분만 받는다)
const MUSE = 'muse_video_2_0';
// kling_4_5_preview = Kling 4.5 Preview. Higgsfield 모델 표와 값 묻기(2026-12-22 확인): 3~45초 · 480p/1080p 만(720p 는 거절) · 소리는 언제나 켜짐
//   (--generate_audio 를 보내면 거절한다) · 참조 사진 10장 · 첫·끝 장면은 참조 사진과 따로 · 참고 영상 · 참고 소리 칸이 없다 → 노래 · 앞 편 이음 · 카메라 클립도 못 붙인다.
//   초안 칸도 있지만 480p 와 같은 값이라 쓰지 않는다
const KLING = 'kling_4_5_preview';
const MODEL_SPECS = Object.freeze({
  seedance_2_5: { max: 30, durationText: INPUT.duration },
  magi_2: { max: 30, durationText: INPUT.duration },
  happy_wan: { max: 45, durationText: INPUT.duration_wan },
  [MUSE]: { max: 30, durationText: INPUT.duration },
  [KLING]: { max: 45, durationText: INPUT.duration_kling },
});
const pickModel = (v) => { const name = asText(v, INPUT.bad_value); return Object.hasOwn(MODEL_SPECS, name) ? name : MODEL; };
export const maxSeconds = (model) => MODEL_SPECS[model].max;
const durationText = (model) => MODEL_SPECS[model].durationText;
const isSeedance = (model) => model === MODEL;
const isMuse = (model) => model === MUSE;
const isKling = (model) => model === KLING;
// 해상도 · 소리 켜기 인자 — 그 칸이 있는 모델에만 (Muse 는 둘 다 없다 · Kling 은 해상도만)
const outputFlags = (model, resolution, audio) => [...(isMuse(model) ? [] : [`--resolution=${resolution}`]), ...(isMuse(model) || isKling(model) ? [] : [`--generate_audio=${audio}`])];
// 프롬프트 글자 수 — Happy Wan 공식 25,000자 · Muse 32,000자 (Higgsfield 블로그 「Muse 2.0 on Higgsfield」 설정 표, 2026-12-16)
// Kling 의 공식 한도는 글자가 아니라 16,000토큰이다 (영어 약 64,000자). PC 도우미의 명령줄(윈도 32,767자)에 들어가는 32,000자로 둘을 맞춘다
export const promptMax = (model) => (isMuse(model) || isKling(model) ? 32000 : 25000);
const RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];
const RESOLUTIONS = ['480p', '720p', '1080p'];
const resolutionsOf = (model) => (isKling(model) ? ['480p', '1080p'] : RESOLUTIONS);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_IMAGES = 50;
// 모델마다 받는 참조의 공식 한도 — 한 줄이 한 모델 (Higgsfield 모델 표, 2026-12-22 확인. 도우미의 REF_LIMITS · 메이커의 REF_LIMITS 와 같이 바꾼다)
//   images = 참조 사진 수 · max = 개수 (영상은 앞 편 영상까지, 소리는 노래 조각까지) · range = 한 개의 [최소, 최대] 초 · total = 모두 합친 초
//   Infinity = 공식 표에 그 한도가 없다 — 지어내지 않는다
//   Seedance 2.5 의 길이 한도는 Higgsfield 표에 없고 만든 곳의 사용 설명에 있다 (docs.volcengine.com/docs/ark/seedance-2-5-and-2-6, 2026-12-22 확인): 한 개 2~30초 · 종류마다 모두 30초
//   Muse 참고 소리는 개수 한도만 있다 (dev.meta.ai/docs/muse-video)
//   Happy Wan 의 소리 「모두 합쳐 45초」도 공식 한도다 — 제작사 안내 skills/happywan-pe/SKILL.en.md 「Audio | Up to 10 clips, 2–45 seconds each and 45 seconds total」
const NO_LIMIT = Object.freeze({ range: Object.freeze([0, Infinity]), total: Infinity });
export const REF_LIMITS = Object.freeze({
  seedance_2_5: {
    images: 30,
    videos: { max: 10, range: [2, 30], total: 30, lengthText: INPUT.ref_video_length_seedance, totalText: INPUT.ref_video_total_seedance },
    audios: { max: 10, range: [2, 30], total: 30, lengthText: INPUT.ref_audio_length_seedance, totalText: INPUT.ref_audio_total_seedance },
  },
  magi_2: {
    images: 10,
    videos: { max: 5, range: [2, 30], total: 30, lengthText: INPUT.ref_video_length_magi, totalText: INPUT.ref_video_total_magi },
    audios: { max: 5, range: [2, 30], total: 30, lengthText: INPUT.ref_audio_length_magi, totalText: INPUT.ref_audio_total_magi, countText: INPUT.ref_audio_count_magi },
  },
  happy_wan: { images: MAX_IMAGES, videos: { max: 10, range: [2, 45], total: 45 }, audios: { max: 10, range: [2, 45], total: 45 } },
  [MUSE]: {
    images: 20,
    videos: { max: 5, range: [4, 30], total: 30, lengthText: INPUT.ref_video_length_muse, totalText: INPUT.ref_video_total_muse },
    audios: { max: 5, ...NO_LIMIT, countText: INPUT.ref_audio_count_muse },
  },
  [KLING]: { images: 10, videos: { max: 0, ...NO_LIMIT }, audios: { max: 0, ...NO_LIMIT } },   // 영상 · 소리는 checkKling 이 까닭을 알리며 거절한다
});
export const maxImages = (model) => REF_LIMITS[model].images;
export const MAX_SONGS = 1;   // 영상 하나에 노래 조각 하나
// 사진 9장(base64) + 참고 영상 모두 40MB(base64) + 여유
export const SAMPLE_LINK = '00000000-0000-4000-8000-0000000005a3';   // 작업 기록의 원본 칸에 적는 견본 표시 (진짜 영상 번호가 아니다)
export const MAX_GEN_BODY = 180 * 1024 * 1024;   // 요청 글 하나의 크기. 이보다 큰 첨부는 메이커가 /upload 로 하나씩 먼저 올린다

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/* ---------- 도우미에서 그대로 옮긴 것 ---------- */
export const safeUrl = (u) => (/^https:\/\//i.test(String(u || '')) ? String(u) : '');

// 작업에 붙은 소리(노래 조각이나 사용자의 참고 소리)인가 — Higgsfield 는 medias 에 사진과 같이 넣고 role 'audio' · type 'audio_input' 으로 가른다
const isSong = (m) => !!m && typeof m === 'object' && (m.role === 'audio' || (!!m.data && m.data.type === 'audio_input'));
// 작업에 붙은 영상(앞 편 영상의 끝부분이나 사용자의 참고 영상)인가 — role 'video' · type 'video_input'
const isVideo = (m) => !!m && typeof m === 'object' && (m.role === 'video' || (!!m.data && m.data.type === 'video_input'));
const idOf = (m) => String((m && ((m.data && m.data.id) || m.id)) || m || '');

// 작업에 붙은 참조 사진의 Higgsfield 미디어 id (초안을 확정할 때 그대로 다시 넘긴다).
// 도우미에서 옮겼고, 노래 · 참조 영상만 뺐다 — 노래를 붙인 초안을 확정하면 노래가 사진(--image-references)으로 넘어갔다
export function mediaIds(p) {
  const list = Array.isArray(p.medias) ? p.medias : Array.isArray(p.image_references) ? p.image_references : [];
  return list.filter((m) => !isSong(m) && !isVideo(m)).map(idOf).filter((id) => UUID.test(id));
}
// 작업에 붙은 노래의 미디어 id (서버에만 있다 — 초안을 확정할 때 --audio-references 로 다시 넘긴다)
export function songIds(p) {
  const list = Array.isArray(p.medias) ? p.medias.filter(isSong) : Array.isArray(p.audio_references) ? p.audio_references : [];
  return list.map(idOf).filter((id) => UUID.test(id));
}
// 작업에 붙은 참조 영상의 미디어 id (서버에만 있다 — 초안을 확정할 때 --video-references 로 다시 넘긴다)
export function videoIds(p) {
  const list = Array.isArray(p.medias) ? p.medias.filter(isVideo) : Array.isArray(p.video_references) ? p.video_references : [];
  return list.map(idOf).filter((id) => UUID.test(id));
}

export function toItem(job) {
  const p = job.params || {};
  const item = {
    id: String(job.id || ''),
    created_at: job.created_at || null,
    status: String(job.status || ''),
    job_type: String(job.job_type || ''),
    prompt: String(p.prompt || '').slice(0, 600),
    params: { duration: p.duration, aspect_ratio: p.aspect_ratio, resolution: p.resolution, generate_audio: p.generate_audio },
    draft: p.draft === true || p.draft === 'true',
    from_draft: UUID.test(String(p.draft_job_id || '')),
    refs: mediaIds(p).length,
    video_url: safeUrl(job.result_url),
  };
  // Higgsfield 답만으로는 노래와 참고 소리, 앞 편 영상과 참고 영상을 가를 수 없다 — 「소리가 붙었다 · 영상이 붙었다」는 뜻으로만 쓴다 (칸 이름은 예전 메이커와 맞추려고 그대로)
  if (songIds(p).length) item.song = true;   // 소리를 붙여 만든 영상 (서버에만 있는 칸 — 없으면 칸도 없다)
  if (videoIds(p).length) item.prev = true;   // 영상을 붙여 만든 영상 (서버에만 있는 칸 — 없으면 칸도 없다)
  return item;
}

// 만들기 답에서 작업 번호 꺼내기: 배열 · 객체 · { jobs:[…] } · 글 속의 번호(마지막 수단) → { id, status } | null
export function createdJob(r) {
  const j = parseJson(r.out);
  const first = Array.isArray(j) ? j[0] : (j && (j.jobs ? j.jobs[0] : j));
  const id = (first && (first.id || first.job_id)) || ((r.out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0]);
  return id ? { id: String(id), status: (first && first.status) || 'queued' } : null;
}

/* ---------- 읽기 ---------- */
// 목록 줄들. JSON 이 아니면 undefined(=실패)
export const parseRows = (r) => {
  const j = parseJson(r.out);
  if (!j) return undefined;
  const rows = Array.isArray(j) ? j : (j.items || j.jobs || []);
  return Array.isArray(rows) ? rows.filter(isObject) : [];
};

const parseJob = (r) => { const j = parseJson(r.out); const one = Array.isArray(j) ? j[0] : j; return isObject(one) ? one : undefined; };

// 작업 하나 (5초 기억). 찾지 못하면 null — 도우미의 getJob 과 같다. 로그인 · 연결 문제는 오류로 던진다
export function readJob(ctx, id) {
  return ctx.reader.read(`job:${id}`, ['generate', 'get', id], { ttlMs: ctx.config.timing.jobTtlMs, parse: parseJob, otherValue: null });
}

const parseCredits = (r) => { const j = parseJson(r.out); return j && typeof j.credits === 'number' ? j.credits : undefined; };

// 예상 크레딧 (인자 배열마다 10분 기억, 실패는 기억하지 않는다)
// 견적에 배수를 곱해 둘째 자리에서 올린다 (모자라게 잡지 않는다)
export const scaleCredits = (credits, scale = 1) => (scale === 1 ? credits : Math.ceil(credits * scale * 100 - 1e-9) / 100);
export function readCost(ctx, args) {
  return ctx.reader.read(`cost:${JSON.stringify(args)}`, args, { ttlMs: ctx.config.timing.costTtlMs, parse: parseCredits });
}

// 사람의 통행증: 그 사람이 만든 것인가. 공용 로그인으로 만들었거나 기록이 없으면 같은 브라우저에서 만든 것만 내 것으로 본다
// 어디에도 기록이 없는 영상은, 이 사람의 「결과 모름」과 때가 맞으면 내 것으로 본다. 사용 기록을 읽지 못하면 남의 것을 보여 주지 않게 비운다
function madeBy(ctx, call, job) {
  if (!ctx.usage.usable()) return false;
  const id = String(job.id), maker = ctx.usage.makerOf(id), tag = ctx.state.tag(id);
  if (maker) return maker === call.user.id;
  if (tag !== null) return !!call.clientTag && tag === call.clientTag;
  return ctx.usage.mayHaveMade(call.user.id, ctx.slot.hash, Date.parse(job.created_at));
}

// 목록에서 남길 것: 자기 이름으로 들어온 사람에게는 자기가 만든 것만 (2026-12-17 사용자 요청). 공용 로그인은 누구인지 몰라 예전처럼 모두
// 마스터만 ?all=1 로 모두가 만든 것을 본다
export const showsAll = (call) => !call.user || (call.user.admin && call.query.get('all') === '1');
export const onlyMine = (ctx, call, rows) => (showsAll(call) ? rows : rows.filter((job) => madeBy(ctx, call, job)));

// 「내가 만든 것」 표시: 요청에 메이커 번호가 있고, 이 서버로 만든 작업일 때만 붙인다
export function withMine(ctx, call, item) {
  if (call.user) return { ...item, mine: madeBy(ctx, call, item) };
  if (!call.clientTag) return item;
  const tag = ctx.state.tag(item.id);
  return tag === null ? item : { ...item, mine: tag === call.clientTag };
}

// 목록 한 종류 = Higgsfield 가 준 줄(최근 100개) + 그보다 오래된 것은 우리가 적어 둔 목록(made.jsonl) 에서
// rows = 받은 줄 모두 · jobs = 그 가운데 이 종류 · view = 보일 모양으로. 공용 로그인은 예전처럼 받은 줄만
export function withHistory(ctx, call, kind, rows, jobs, view) {
  const account = ctx.slot.hash;
  const line = (job, user) => ({ i: String(job.id), at: Date.parse(job.created_at), u: user, c: ctx.state.tag(String(job.id)) || '', a: account, k: kind, v: view(job) });
  const finished = (job) => String(job.status) === 'completed';
  if (ctx.usage.usable()) ctx.made.put(jobs.filter((job) => finished(job) && !ctx.made.shown(job.id)).map((job) => {   // 누가 보든, 주인을 아는 것은 모두 적는다 (사용 기록을 못 읽으면 주인을 잘못 적으니 적지 않는다)
    const lost = !ctx.usage.makerOf(String(job.id)) && ctx.state.tag(String(job.id)) === null && call.user && madeBy(ctx, call, job);
    return line(job, lost ? call.user.id : ctx.usage.makerOf(String(job.id)) || '');
  }).filter((row) => row.u || row.c));
  const live = onlyMine(ctx, call, jobs).map((job) => withMine(ctx, call, view(job)));
  if (!call.user || rows.length < LIST_MAX) return live;   // 100개가 안 되면 받은 것이 전부다
  // 받은 줄의 때 안에 있는데 줄에 없는 것은 Higgsfield 에서 지운 것이다 → 그보다 오래된 것만 잇는다
  const times = rows.map((job) => Date.parse(job.created_at)).filter(Number.isFinite).sort((a, b) => a - b);
  if (!times.length) return live;
  const oldest = times[0], surely = times[Math.min(10, times.length - 1)];   // 끝의 열 개쯤은 순서가 조금 다를 수 있어 지웠다고 단정하지 않는다
  const here = new Set(rows.map((job) => String(job.id)));
  ctx.made.drop(ctx.made.list(account, kind, (row) => row.at > surely && !here.has(row.i)));   // 100개 밖으로 밀려난 뒤에 되살아나지 않게 적어 둔다
  fillGaps(ctx, call, kind, oldest, (job) => ctx.made.put([line(job, call.user.id)].filter(() => finished(job))));
  const seen = new Set(live.map((item) => item.id));
  return [...live, ...keptItems(ctx, call, kind, (row) => row.at <= oldest && !seen.has(row.i))].sort(newer);
}
// 적어 둔 목록에서 이 사람의 것
function keptItems(ctx, call, kind, test = () => true) {
  const mine = (row) => (row.u ? row.u === call.user.id : !!call.clientTag && row.c === call.clientTag);
  return ctx.made.list(ctx.slot.hash, kind, (row) => test(row) && (showsAll(call) || mine(row))).map((row) => ({ ...row.v, mine: mine(row) }));
}
export const newer = (a, b) => { const x = String(a.created_at || ''), y = String(b.created_at || ''); return x < y ? 1 : x > y ? -1 : 0; };

// 아무도 목록을 보지 않는 사이 100개 밖으로 밀려나 적지 못한 내 것: 사용 기록의 번호로 하나씩 되찾는다. 답은 기다리게 하지 않는다 (다음에 볼 때 나온다)
const FILL_AT_ONCE = 5;
const lostJobs = new Set();   // 물어봤는데 없거나 완성되지 않은 것 — 다시 묻지 않는다 (서버를 다시 켜면 한 번 더)
let filling = false;
function fillGaps(ctx, call, kind, oldest, keep) {
  if (filling) return;
  const ids = ctx.usage.jobsOf(call.user.id, ctx.slot.hash, kind).filter((row) => row.at <= oldest && !ctx.made.has(row.j) && !lostJobs.has(row.j) && (kind !== 'voice' || ![null, undefined, '', SAMPLE_LINK].includes(ctx.state.sourceOf(row.j)))).slice(0, FILL_AT_ONCE);
  if (!ids.length) return;
  filling = true;
  (async () => {
    for (const { j: id } of ids) {
      const job = await readJob(ctx, id);   // 연결 문제면 던진다 → 다음에 다시 묻는다
      if (job && String(job.id) === id) keep(job);
      if (!ctx.made.has(id)) lostJobs.add(id);
    }
  })().catch((e) => ctx.log.warn('old jobs not read', { reason: e instanceof AppError ? e.code : (e && e.name) || 'error' })).finally(() => { filling = false; });
}

// 사람에게는 쓸 수 있는 모든 계정의 것을 합쳐 준다 (막힌 계정에서 다른 계정으로 넘어가며 만들면 결과가 나뉜다 — 2026-12-17 사용자 요청).
// 이 요청의 계정은 예전처럼 오류를 그대로 알리고, 나머지 계정은 막혔거나 못 읽거나 느리면 적어 둔 목록(완성된 것)으로 대신한다
const OTHER_WAIT_MS = 8000;
export async function acrossAccounts(ctx, call, kinds, read) {
  if (!call.user) return read(ctx);
  const [first, ...rest] = await Promise.all(ctx.accounts.readable(call.user, ctx).map(async (one) => {
    if (one === ctx) return read(one);
    const kept = () => ({ body: { items: kinds.flatMap((kind) => keptItems(one, call, kind)) } });
    if (one.login.gate('read')) return kept();
    let timer;
    try {
      return await Promise.race([read(one), new Promise((resolve) => { timer = setTimeout(() => resolve(kept()), OTHER_WAIT_MS); timer.unref(); })]);
    } catch (e) {
      ctx.log.warn('other account not listed', { account: one.slot.id, reason: e instanceof AppError ? e.code : (e && e.name) || 'error' });
      return kept();
    } finally { clearTimeout(timer); }
  }));
  const seen = new Set();   // 두 자리가 같은 작업공간을 보면 같은 것이 겹친다
  const items = [first, ...rest].flatMap((out) => out.body.items).filter((item) => !seen.has(item.id) && seen.add(item.id));
  return rest.length ? { ...first, body: { ...first.body, items: items.sort(newer) } } : first;
}

// 사람이 전에 만든 것을 다시 볼 때: 지금 고른 계정이 아니라 그것을 만든 계정으로 읽는다
export function ownerOrThis(ctx, call, id) {
  const owner = call.user && UUID.test(String(id || '')) ? ctx.ownerCtx(String(id)) : null;
  return owner && owner !== ctx && call.canUse(owner.slot) && !owner.login.gate('read') ? owner : ctx;
}

// 사람에게는 한 번에 100개씩. 화면을 끝까지 내리면 메이커가 size 를 100 씩 키워 다시 묻는다
export function pageOf(call, body) {
  if (!call.user) return body;
  const asked = call.query.get('size') || '';
  const size = Math.max(LIST_MAX, /^\d{1,5}$/.test(asked) ? Number(asked) : 0);
  return { ...body, items: body.items.slice(0, size), ...(body.items.length > size ? { more: true } : {}) };
}

function counters(ctx) {
  const used = ctx.state.usage();
  const limits = ctx.config.limits;
  return {
    usedToday: used.video.count, dailyLimit: limits.videos, secondsToday: used.video.seconds, dailySeconds: limits.seconds,
    scope: 'team',   // 한도는 팀 전체가 함께 쓴다
    limits: {
      video: { used: used.video.count, limit: limits.videos, seconds: used.video.seconds, secondsLimit: limits.seconds },
      board: { used: used.board.count, limit: limits.boards },
    },
  };
}

// 작업을 만든 계정이 이 요청의 계정과 같은지 (초안 확정 · 앞 편 영상 · 목소리 바꾸기). 이 서버로 만든 것이 아니면 지금 계정으로 본다.
// 쓸 수 없는 계정이 만든 것이면 어느 계정인지도 알려 주지 않는다
export function sameAccount(ctx, id, canUse, code) {
  const owner = ctx.accounts.ownerOf(id);
  if (owner === null) throw fail('account_missing');
  if (!owner || owner === ctx.slot) return;
  if (!canUse(owner)) throw fail('job_not_yours');
  throw fail(code, { account: maskEmail(owner.account) });
}

// 이 사람의 한도와 쓴 양 (공용 로그인이면 칸도 없다)
function personal(ctx, call) {
  const { user } = call;
  if (!user) return {};
  const spent = ctx.usage.spent(user.id);
  return { me: {
    login: user.login, today: spent.day, month: spent.month, dailyCredits: user.dailyCredits,
    monthlyCredits: user.monthlyCredits, extraCredits: user.extraCredits, resetAt: nextMonthAt(ctx.now()),
  } };
}

// 지금 고른 계정 (계정이 하나뿐이면 언제나 main)
async function account(ctx, call) {
  const slot = ctx.slot;
  const a = await ctx.login.account();
  return {
    body: {
      signedIn: true, plan: a.plan, credits: creditsOf(slot, a),
      account: maskEmail(a.email), locked: true, lockedAccount: maskEmail(slot.account), accountOk: true,
      activeAccount: slot.id, accountCount: call.user ? ctx.accounts.allowed(call.user).length : ctx.accounts.count(),
      // 작업공간 이름은 정해 둔 계정만 보여 준다 (도우미와 같다 — 그때만 위의 크레딧이 그 작업공간의 것이다)
      workspace: slot.workspace ? a.workspace.name : '', workspaceError: '',
      ...counters(ctx), ...personal(ctx, call),
    },
  };
}

// 도우미 v7 과 같은 모양의 계정 목록 — 메이커의 계정 고르기 화면이 그대로 쓴다 (더하기 창은 없다)
async function accounts(ctx, call) {
  return { body: call.user ? await ctx.accounts.listFor(call.user, call.wantedAccount) : await ctx.accounts.list() };
}

export const isVideoJob = (x) => String(x.job_type || '').startsWith('seedance') || Object.hasOwn(MODEL_SPECS, String(x.job_type || ''));

// 목록 크기: 평소 40개. 메이커가 화면을 끝까지 내리면 ?size=100 으로 한 번 더 묻는다 (Higgsfield 가 한 번에 주는 최대가 100개 — 다음 쪽은 없다)
export const LIST_SIZE = 40;
export const LIST_MAX = 100;
export const listSize = (query) => (query && /^\d{1,3}$/.test(query.get('size') || '') && Number(query.get('size')) > LIST_SIZE ? LIST_MAX : LIST_SIZE);

// 목록 기억 버리기 — 큰 목록(100개)의 기억도 같이 버린다
export function dropList(ctx, key) {
  ctx.reader.invalidate(key);
  ctx.reader.invalidate(`${key}:${LIST_MAX}`);
}

export async function list(ctx, call) {
  const size = call.user ? LIST_MAX : listSize(call.query);   // 사람마다 걸러서 주니 처음부터 가장 크게 받는다
  const rows = await ctx.reader.read(size === LIST_SIZE ? 'list:video' : `list:video:${size}`, ['generate', 'list', '--video', '--size', String(size)], { ttlMs: ctx.config.timing.listTtlMs, parse: parseRows });
  const used = ctx.state.usage();
  return {
    // more = 더 큰 목록을 물으면 더 나올 수 있다 (받은 줄 수가 물은 만큼 찼고, 아직 최대가 아닐 때만 — 아니면 칸도 없다)
    // full = 최대(100개)까지 꽉 찼다 — 그보다 오래된 것은 볼 수 없다고 메이커가 알린다
    body: { items: withHistory(ctx, call, 'video', rows, rows.filter(isVideoJob), toItem), usedToday: used.video.count, dailyLimit: ctx.config.limits.videos, ...(size < LIST_MAX && rows.length >= size ? { more: true } : {}), ...(!call.user && size === LIST_MAX && rows.length >= LIST_MAX ? { full: true } : {}) },
  };
}

const placeholder = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;   // 값만 물을 때 쓰는 가짜 사진 번호

// 예상 크레딧을 묻는 인자 — /cost 와 「만들기 전 크레딧 확인」이 함께 쓴다 (순서: 초안 → 초안 확정 → 사진 → 영상 → 노래)
export function videoCostArgs({ model, duration, aspect, resolution, audio, draft, fromDraft, images, songs, videos, audios = 0, extend = false }) {
  const magi = model === 'magi_2', seed = isSeedance(model);
  const extra = [];
  if (seed && draft) extra.push('--draft=true');
  if (fromDraft && seed) extra.push('--draft=false', `--draft_job_id=${fromDraft}`);
  const refs = Math.min(maxImages(model), Math.max(0, Math.round(Number(images) || 0)));
  const extraTunes = Math.max(0, Math.round(Number(audios) || 0));   // 참고 소리
  const tunes = Math.min(REF_LIMITS[model].audios.max, Math.min(MAX_SONGS, Math.max(0, Math.round(Number(songs) || 0))) + extraTunes);
  const clips = Math.min(REF_LIMITS[model].videos.max, Math.max(0, Math.round(Number(videos) || 0)));   // 앞 편 영상 + 참고 영상
  if ((refs || tunes || clips) && seed) extra.push('--mode=omni_reference');
  if (extend && isMuse(model) && clips) extra.push('--mode=video_extend');   // 이을 영상이 없으면 CLI 가 거절한다
  for (let i = 0; i < refs; i += 1) extra.push(`--image-references=${placeholder(i)}`);
  for (let i = 0; i < clips; i += 1) extra.push(`--video-references=${placeholder(MAX_IMAGES + 10 + i)}`);
  for (let i = 0; i < tunes; i += 1) extra.push(`--audio-references=${placeholder(MAX_IMAGES + i)}`);
  const output = outputFlags(model, magi ? '1080p' : resolution, audio);
  return ['generate', 'cost', model, '--prompt=cost', `--duration=${duration}`, `--aspect_ratio=${aspect}`, ...output, ...extra];
}
export const costPlaceholders = (count) => Array.from({ length: count }, (_, i) => `--image-references=${placeholder(i)}`);

// 만들기 전에 크레딧 값만 묻는다 (만들지 않음)
async function cost(ctx, call) {
  const q = call.query;
  const duration = Math.round(Number(q.get('duration')));
  const aspect = String(q.get('aspect_ratio') || ''), resolution = String(q.get('resolution') || '');
  const model = pickModel(q.get('model'));
  if (!(duration >= 4 && duration <= maxSeconds(model)) || !RATIOS.includes(aspect) || !resolutionsOf(model).includes(resolution)) throw badInput(400, INPUT.bad_value);
  const fromDraft = String(q.get('draft_job_id') || '');
  if (fromDraft && isSeedance(model) && !UUID.test(fromDraft)) throw badInput(400, INPUT.bad_value);
  const owner = ownerOrThis(ctx, call, fromDraft);
  // 초안 확정은 초안에 붙은 사진 · 영상 · 소리를 그대로 다시 넘긴다 → 값도 그 수로 묻는다 (만들기의 costArgs 와 같은 인자). 초안을 찾지 못하면 물어 온 수대로
  const from = fromDraft && isSeedance(model) ? await readJob(owner, fromDraft) : null;
  const own = from && from.params;
  const args = videoCostArgs({
    model, duration, aspect, resolution, audio: q.get('generate_audio') !== 'false', draft: q.get('draft') === 'true', fromDraft, extend: q.get('extend') === 'true',
    ...(own ? { images: mediaIds(own).length, songs: 0, videos: videoIds(own).length, audios: songIds(own).length }
      : { images: q.get('images'), songs: q.get('songs'), videos: q.get('videos'), audios: q.get('audios') }),
  });
  return { body: { credits: await readCost(owner, args) } };
}

/* ---------- 만들기: 영상 ---------- */
export function videoRoom(ctx, seconds) {
  const used = ctx.state.usage().video;
  const limits = ctx.config.limits;
  if (used.count >= limits.videos) throw fail('limit_video', { limit: limits.videos, used: used.count });
  if (seconds && used.seconds + seconds > limits.seconds) throw fail('limit_seconds', { limit: limits.seconds, used: used.seconds });
}

// 초안 확정: 초안 작업의 프롬프트 · 길이 · 비율 · 참조 사진을 그대로 가져와 고화질로 다시 만든다.
// 초안을 만든 계정과 지금 고른 계정이 다르면 접수하지 않는다 (다른 계정으로는 그 초안을 이어 만들 수 없다)
async function confirmDraft(ctx, id, job) {
  sameAccount(ctx, id, job.canUse, 'draft_other_account');
  const draftJob = await readJob(ctx, id);   // 다른 읽기와 같이 5초 기억한다
  if (job.abandoned) throw fail('busy');
  const dp = (draftJob && draftJob.params) || {};
  if (!draftJob || !String(draftJob.job_type || '').startsWith('seedance') || !(dp.draft === true || dp.draft === 'true')) throw badInput(400, INPUT.draft_missing);
  if (String(draftJob.status) !== 'completed') throw badInput(409, INPUT.draft_pending);
  return draftJob;
}

// 앞 편 영상 칸 { job, seconds? } → { id, seconds, extend } | null (없음). { job, extend: true } = 공식 이어 만들기 (Muse 만 — 앞 편 전체, seconds 는 보지 않는다). 서버에만 있는 칸이다 — 도우미는 받지 않는다
function readPrev(v) {
  if (v === undefined || v === null || v === '') return null;
  if (!isObject(v) || typeof v.job !== 'string' || !UUID.test(v.job)) throw badInput(400, INPUT.prev_id);
  if (v.extend === true) return { id: v.job, seconds: EXTEND_RANGE[1], extend: true };
  const [min, max] = PREV_SECONDS_RANGE;
  if (v.seconds === undefined || v.seconds === null) return { id: v.job, seconds: PREV_SECONDS };
  if (!Number.isInteger(v.seconds) || v.seconds < min || v.seconds > max) throw badInput(400, INPUT.prev_seconds);
  return { id: v.job, seconds: v.seconds };
}

// 앞 편 영상의 끝 N초를 받아 잘라 둔다 → { path, cleanup }. 초안 확정과 같은 규칙으로 계정을 본다:
// 앞 편을 만든 계정과 지금 고른 계정이 다르면 받지 않는다. 모두 프로그램(만들기)을 띄우기 전이다
async function prevClip(ctx, prev, job) {
  if (!ctx.prevClips.usable()) throw fail('prev_unsupported');   // 서버에 자르는 프로그램이 없다
  sameAccount(ctx, prev.id, job.canUse, 'prev_other_account');
  const prevJob = await readJob(ctx, prev.id);   // 다른 읽기와 같이 5초 기억한다
  if (job.abandoned) throw fail('busy');
  if (!prevJob || !isVideoJob(prevJob)) throw badInput(400, INPUT.prev_missing);
  if (String(prevJob.status) !== 'completed') throw badInput(409, INPUT.prev_pending);
  const src = safeUrl(prevJob.result_url);
  if (!src) throw badInput(400, INPUT.prev_missing);
  return ctx.prevClips.make(src, prev.seconds, { abandoned: () => job.abandoned, whole: prev.extend === true });
}

// 공식 이어 만들기는 Muse 에만 있다. 노래는 함께 받지 않는다 (Meta 가이드 4장 「Audio copying applies to new clips and edits, not extensions」).
// 참고 영상도 함께 받지 않는다 — 앞 편이 30초면 합계 한도(30초)가 차고, 이을 영상과 참고 영상의 번호(@Video1)가 Higgsfield 에서 어떻게 매겨지는지 확인하지 못했다.
// 메이커는 그런 편을 예전 방식(끝부분을 참고 영상으로)으로 보낸다
function checkExtend(b, model) {
  const sent = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
  if (!isMuse(model)) throw badInput(400, INPUT.prev_extend_model);
  if (sent(b.audio) || sent(b.refVideos)) throw badInput(400, INPUT.prev_extend_alone);
}

// Kling 4.5 는 영상 · 소리 재료를 받지 않는다 — 말없이 빼지 않고 까닭을 알리며 거절한다
function checkKling(b) {
  const sent = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
  if (sent(b.prev)) throw badInput(400, INPUT.kling_prev);
  if (sent(b.refVideos)) throw badInput(400, INPUT.kling_video);
  if (sent(b.audio) || sent(b.refAudios)) throw badInput(400, INPUT.kling_audio);
}

// 요청 본문 → 띄울 인자. 검사 순서와 문장은 도우미와 같다 (값은 자기 검사 바로 앞에서 글로 바꾼다 — 순서를 지키려고)
async function prepareVideo(ctx, body, job) {
  let b = body;
  const fromDraft = asText(b.draft_job_id || '', INPUT.draft_id);
  let draftJob = null;
  if (fromDraft) {
    if (!UUID.test(fromDraft)) throw badInput(400, INPUT.draft_id);
    b = { ...b, images: [], audio: '', prev: null, refVideos: null, refAudios: null };   // 초안 확정은 보낸 사진 · 노래 · 앞 편 영상 · 참고 영상을 쓰지 않는다 → 기다리기 전에 놓는다
    draftJob = await confirmDraft(ctx, fromDraft, job);
    const dp = draftJob.params || {};
    b = { ...b, prompt: dp.prompt, duration: dp.duration, aspect_ratio: dp.aspect_ratio, generate_audio: dp.generate_audio !== false && dp.generate_audio !== 'False', images: [], audio: '' };
  }
  const model = fromDraft ? MODEL : pickModel(b.model);   // 초안 확정은 Seedance만
  const magi = model === 'magi_2', seed = isSeedance(model);
  const audio = b.generate_audio !== false;
  const draft = seed && !fromDraft && b.draft === true;
  const prompt = asText(b.prompt || '', INPUT.prompt_empty).trim();
  if (!prompt) throw badInput(400, INPUT.prompt_empty);
  if (prompt.length > promptMax(model)) throw badInput(413, isMuse(model) ? INPUT.prompt_long_muse : isKling(model) ? INPUT.prompt_long_kling : INPUT.prompt_long);   // Happy Wan 공식 한계 25,000자 · Muse 32,000자
  if (/^-/.test(prompt)) throw badInput(400, INPUT.prompt_dash);
  if (prompt.includes('\u0000')) throw badInput(400, INPUT.prompt_chars);   // 서버에만 있는 검사: 프로그램 인자에 넣을 수 없는 글자
  const duration = Math.round(Number(asText(b.duration, durationText(model))));   // JSON 값에서는 Number(String(v)) 가 Number(v) 와 같은 검사 결과다
  if (!(duration >= 4 && duration <= maxSeconds(model))) throw badInput(400, durationText(model));
  const aspect = asText(b.aspect_ratio || '9:16', INPUT.ratio);
  if (!RATIOS.includes(aspect)) throw badInput(400, INPUT.ratio);
  const resolution = magi ? '1080p' : isMuse(model) ? '720p' : asText(b.resolution || (isKling(model) ? '1080p' : '720p'), INPUT.resolution);   // Muse 는 언제나 720p (보내지 않는다)
  if (!resolutionsOf(model).includes(resolution)) throw badInput(400, isKling(model) ? INPUT.resolution_kling : INPUT.resolution);
  if (isKling(model)) checkKling(b);
  const prev = fromDraft ? null : readPrev(b.prev);   // 앞 편 영상 칸의 모양만 먼저 본다 (받기 · 자르기는 맨 뒤)
  if (prev && prev.extend) checkExtend(b, model);
  videoRoom(ctx, duration);   // 사진을 풀기 전에 한 번 더 (진짜 확인은 띄우는 순간의 reserve)
  const take = (id, kind) => ctx.uploads.use(id, kind, job.who);   // 먼저 올려 둔 파일
  const photos = saveImages(b.images, { max: maxImages(model), take });
  const refIds = draftJob ? mediaIds(draftJob.params || {}) : [];
  const refs = [...photos.paths, ...refIds];
  const frames = b.frames === true && photos.paths.length === 2 && !refIds.length && !isMuse(model);   // 첫 장면 · 끝 장면 사진 (Muse 는 그 칸이 없다 — 참조 사진 두 장으로)
  // 노래 조각 (서버에만 있는 칸 — 도우미는 받지 않는다). 초안 확정은 보낸 노래 대신 초안에 붙었던 노래를 그대로 쓴다
  let song;
  try {
    const sent = !fromDraft && b.audio !== undefined && b.audio !== null && b.audio !== '';
    if (sent && !seed && frames) throw badInput(400, INPUT.song_frames);   // MAGI-2 · Happy Wan 은 첫·끝 장면 사진과 참조를 함께 받지 않는다
    song = saveSong(fromDraft ? '' : b.audio, { maxSeconds: duration });
  } catch (e) { photos.cleanup(); throw e; }
  // 참고 영상 (도우미와 같은 칸 · 같은 문장). 앞 편 영상이 붙으면 그것이 첫째 영상, 참고 영상은 그 뒤에.
  // 개수 · 길이(REF_LIMITS)는 앞 편 영상까지 센다. 앞 편 영상을 받기(오래 걸림) 전에 본다
  let reels;
  try {
    const sentRefs = !fromDraft && b.refVideos !== undefined && b.refVideos !== null && b.refVideos !== '' && !(Array.isArray(b.refVideos) && !b.refVideos.length);
    if (sentRefs && !seed && frames) throw badInput(400, INPUT.ref_video_frames);   // MAGI-2 · Happy Wan 은 첫·끝 장면 사진과 참조를 함께 받지 않는다
    const limit = REF_LIMITS[model].videos;
    reels = saveRefVideos(sentRefs ? b.refVideos : null, { ...limit, max: limit.max - (prev ? 1 : 0), usedSeconds: prev ? prev.seconds : 0, take });
  } catch (e) { photos.cleanup(); song.cleanup(); throw e; }
  // 참고 소리. 노래 조각이 붙으면 그것이 @Audio1, 참고 소리는 그 뒤에
  let sounds;
  try {
    const sentSounds = !fromDraft && Array.isArray(b.refAudios) ? b.refAudios.length > 0 : !fromDraft && !!b.refAudios;
    if (sentSounds && !seed && frames) throw badInput(400, INPUT.ref_audio_frames);
    const limit = REF_LIMITS[model].audios;
    sounds = saveRefAudios(sentSounds ? b.refAudios : null, { ...limit, max: limit.max - (song.path ? 1 : 0), usedSeconds: song.path ? song.seconds : 0, take });
  } catch (e) { photos.cleanup(); song.cleanup(); reels.cleanup(); throw e; }
  // 앞 편 영상의 끝 N초 (서버에만 있는 칸). 초안 확정은 보낸 칸 대신 초안에 붙었던 영상을 그대로 쓴다.
  // 이어 만들기(prev.extend)면 끝부분이 아니라 전체를 소리까지.
  // Muse 로 잇는 앞 편 끝(15초 · 원본 크기 · 원본 빠르기 그대로 다시 묶음)은 Meta 의 입력 영상 규칙(4초 이상 · 모두 30초 · 720p 크기 · 24fps)에
  // 맞으려면 앞 편도 Muse 여야 한다 — 다른 모델의 영상을 Higgsfield 가 바꿔 주는지는 확인하지 못했다
  // 다른 검사가 다 끝난 뒤에 받고 자른다 — 실패하면 먼저 풀어 둔 사진 · 노래 · 참고 영상도 지운다
  let clip = { path: '', cleanup: () => true };
  if (prev) {
    try {
      if (!seed && frames) throw badInput(400, INPUT.prev_frames);   // MAGI-2 · Happy Wan 은 첫·끝 장면 사진과 참조를 함께 받지 않는다
      clip = await prevClip(ctx, prev, job);
    } catch (e) { photos.cleanup(); song.cleanup(); reels.cleanup(); sounds.cleanup(); throw e; }
  }
  const tunes = song.path || sounds.paths.length ? [song.path, ...sounds.paths].filter(Boolean) : draftJob ? songIds(draftJob.params || {}) : [];
  const clips = clip.path || reels.paths.length ? [clip.path, ...reels.paths].filter(Boolean) : draftJob ? videoIds(draftJob.params || {}) : [];
  const saved = {
    paths: photos.paths,
    cleanup: () => { const a = photos.cleanup(); const c = song.cleanup(); const v = clip.cleanup(); const r = reels.cleanup(); const s = sounds.cleanup(); return a && c && v && r && s; },
  };
  const args = ['generate', 'create', model, promptFlag(prompt), `--duration=${duration}`, `--aspect_ratio=${aspect}`,
    ...outputFlags(model, resolution, audio)];
  if (magi) args.push('--enhance_prompt=false');   // 비교해 보니 메이커 프롬프트 그대로가 가장 좋았다
  if (seed && (frames || refs.length || tunes.length || clips.length)) args.push('--mode=omni_reference');   // Seedance 는 참조가 하나라도 있으면 (Happy Wan 은 기본 generate 그대로)
  if (prev && prev.extend) args.push('--mode=video_extend');
  if (frames) {
    args.push(`--start-image=${photos.paths[0]}`, `--end-image=${photos.paths[1]}`);
  } else if (refs.length) {
    refs.forEach((ref) => args.push(`--image-references=${ref}`));
  }
  clips.forEach((ref) => args.push(`--video-references=${ref}`));
  tunes.forEach((ref) => args.push(`--audio-references=${ref}`));
  if (draft) args.push('--draft=true');
  if (fromDraft) args.push('--draft=false', `--draft_job_id=${fromDraft}`);
  const audit = { model, seconds: duration, resolution, draft, fromDraft: !!fromDraft, refs: refs.length };
  if (song.path || (draftJob && tunes.length)) audit.song = true;   // 없으면 칸도 없다 (로그 모양이 예전과 같게). 초안 확정이면 초안에 붙은 소리 — 노래인지 참고 소리인지는 모른다
  if (clip.path || (draftJob && clips.length)) audit.prev = true;   // 앞 편 영상. 초안 확정이면 초안에 붙은 영상 — 앞 편인지 참고 영상인지는 모른다
  if (prev && prev.extend) audit.extend = true;   // 공식 이어 만들기 (없으면 칸도 없다)
  if (reels.paths.length) audit.refVideos = reels.paths.length;   // 참고 영상 수 (없으면 칸도 없다)
  if (sounds.paths.length) audit.refAudios = sounds.paths.length;
  return {
    args, saved, seconds: duration,
    costArgs: videoCostArgs({ model, duration, aspect, resolution, audio, draft, fromDraft, images: refs.length, songs: tunes.length ? 1 : 0, audios: Math.max(0, tunes.length - 1), videos: clips.length, extend: !!(prev && prev.extend) }),
    audit,
  };
}

const videoPlan = {
  kind: 'video', route: '/generate', maxBody: MAX_GEN_BODY, tooBigText: INPUT.too_big_video,
  unknownCode: 'unknown_state', room: videoRoom, prepare: prepareVideo, listKey: 'list:video',
};

/* ---------- 만들기: 공통 흐름 ----------
   plan = { kind, route, maxBody, tooBigText, unknownCode, room(ctx, seconds), prepare(ctx, body, job) → { args, saved, seconds, costArgs, costScale?, audit, claim?, link? },
            costScale = CLI 견적에 곱할 값 (목소리 바꾸기: 견적은 참조 영상 없이만 잴 수 있어 실제보다 적다)
            link = 작업 기록에 함께 적을 원본 영상 번호 (목소리 바꾸기)
            onUnknown?(ctx, job) 번호를 모른 채 끝났을 때, onKnown?(ctx, job) 결과를 알았을 때,
            listKey 만들었거나 만들었을 수 있을 때 버릴 목록 기억 }
   순서: 한도(본문 읽기 전) → 본문 → 같은 요청인가 → 검사 · 사진 저장 → (크레딧 확인) → 줄 서기 → [한도 올리기 + 띄우기] → 결과 */
function parseBody(raw) {
  let b;
  try { b = JSON.parse(raw.toString('utf8')); } catch { throw badInput(400, INPUT.bad_json); }   // JSON 이 아님
  return isObject(b) ? b : {};
}

const ESTIMATE_WAIT_MS = 15_000;
const hasLimit = (user) => user.dailyCredits !== null || user.monthlyCredits !== null;

// 사람별 하루 · 한 달 한도. 띄우는 바로 그 순간에 센다 (동시에 여러 개를 눌러도 넘지 않게)
function personalRoom(ctx, user, credits) {
  if (!hasLimit(user)) return;
  const spent = ctx.usage.spent(user.id);
  if (user.dailyCredits !== null && spent.day + credits > user.dailyCredits) throw fail('user_limit_day', { limit: user.dailyCredits, used: spent.day });
  const month = user.monthlyCredits === null ? null : user.monthlyCredits + user.extraCredits;
  if (month !== null && spent.month + credits > month) throw fail('user_limit_month', { limit: month, used: spent.month });
}

// 크레딧 한도를 켠 서버(또는 한도가 있는 사람)만: 값을 먼저 묻는다. 값을 모르면 만들지 않는다.
// 값을 알아들을 수 없을 때(그 밖의 실패 · 숫자가 아닌 답)만 「연결 문제」로 바꾼다. 크레딧 부족 · 줄이 밀림 · 다른 계정 같은
// 뜻이 분명한 답은 그대로 둔다 — 뭉뚱그리면 충전할지 · 잠깐 기다릴지 · 관리자를 부를지 알 수 없다
// 사람의 통행증이면 한도가 없어도 사용 기록에 적으려고 묻는다 — 그때는 못 물어도(또는 늦어도) 모름(null)으로 적고 만든다
async function estimate(ctx, call, costArgs, costScale = 1) {
  const limits = ctx.config.limits;
  const { user } = call;
  if (limits.credits == null && limits.jobCredits == null && !(user && hasLimit(user))) {
    if (!user) return null;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ESTIMATE_WAIT_MS); timer.unref(); });
    try { return await Promise.race([readCost(ctx, costArgs).then((value) => scaleCredits(value, costScale)), late]); } catch { return null; } finally { clearTimeout(timer); }
  }
  let credits;
  try { credits = scaleCredits(await readCost(ctx, costArgs), costScale); } catch (e) {
    if (e instanceof AppError && e.code === 'hf_error') throw fail('hf_unreachable');
    throw e;
  }
  if (limits.jobCredits != null && credits > limits.jobCredits) throw fail('job_too_costly', { limit: limits.jobCredits });
  return credits;
}

// 요청이 Higgsfield 에 닿은 뒤에 난 문제 — 작업은 만들어졌을 수 있다 (진짜 프로그램이 이럴 때 하는 말들).
// 크레딧 · 로그인 낱말보다 먼저 본다: 되돌아온 프롬프트(예: "work-life balance")가 「크레딧 부족」으로 읽혀 자리를 풀어 주면 안 된다
const MAYBE_CREATED = /server error|\(status (408|5\d\d)\)|HTTP 5\d\d|Failed to (read|decode) (Higgsfield API )?response|did not return a job id|deadline exceeded|connection reset|broken pipe|\bEOF\b/i;
// 연결조차 못 했다 — 요청이 가지 않았으니 만들어지지 않은 것이 확실하다. 이것 말고의 연결 문제는 「보낸 뒤 끊겼을 수 있다」로 본다
const NOT_CONNECTED = /dial tcp|connection refused|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|no such host|network is unreachable|TLS handshake|x509:/i;

// 결과를 모르는 만들기가 생겼다 — 공용 로그인은 팀의 계정 바꾸기를, 사람은 그 사람이 다른 계정으로 만드는 것을 잠시 막는다
function noteUnknown(ctx, call) {
  if (call.user) ctx.accounts.noteUnknownFor(call.who, ctx.slot.id); else ctx.accounts.noteUnknown();
}

// 프로그램이 끝난 뒤: 결과에 따라 자리를 돌려주거나 그대로 두고, 답을 정한다.
// 돈 규칙: 만들어지지 않은 것이 확실할 때만 자리를 돌려주고 같은 요청을 다시 받는다. 모르면 자리를 두고 「먼저 확인」으로 답한다
function settle(ctx, call, plan, entry, job, order, credits, r) {
  const { state, login, cli, log, jobTag } = ctx;
  const giveBack = (why) => { if (!state.refund(plan.kind, job.reserved)) log.error('refund not saved', { kind: plan.kind, why }); };
  const seen = { kind: plan.kind, who: call.who, rid: call.rid, code: r.code, ms: r.ms };
  const known = () => { if (plan.onKnown) plan.onKnown(ctx, job); };   // 결과를 알았다 → 나중에 알아볼 것이 없다
  const record = (result, id) => ctx.usage.finish(job.usage, result, id);   // 사용 기록의 끝 줄
  if (r.spawnError) {   // 뜨지도 못했다 → 접수되지 않은 것이 확실하다: 자리를 돌려주고 다시 눌러도 된다
    known();
    record('none');
    giveBack('not started');
    entry.remove();
    if (cli.failure(r) !== 'missing') throw fail('busy');   // 잠깐 자원이 모자랐다(EAGAIN · EMFILE …) — 서버는 막지 않는다
    login.noteFailure('missing');
    throw fail('program_missing');
  }
  const made = r.code === 0 && !r.timedOut ? createdJob(r) : null;
  if (made) {
    if (!state.remember(made.id, plan.kind, call.clientTag, jobTag, order.link)) log.error('job id not saved', { job: made.id });
    known();
    record('made', made.id);
    dropList(ctx, plan.listKey);   // 방금 만든 것이 다음 목록에 바로 보이게 (5초 기억을 기다리면 또 누른다)
    login.touch();
    log.info('create', { kind: plan.kind, ...order.audit, job: made.id, who: call.who, client: call.clientTag, rid: call.rid, credits });
    const result = { id: made.id, status: made.status };
    entry.done(result);   // 답이 전해지지 못하면 같은 요청에 이 번호를 다시 준다
    return { body: result, onFinish: () => entry.delivered() };
  }
  // 접수됐는지 모른다 → 자리는 그대로 두고 같은 요청은 잠시 막는다 (크레딧 쪽으로 안전하게).
  // 프로그램이 한 말은 로그에 옮기지 않는다 — 보낸 프롬프트가 되돌아와 섞여 있을 수 있다
  const unknown = (more = {}) => {
    if (!cli.credentialsExist()) login.markLost('create');
    entry.unknown();
    record('unknown', more.job);
    noteUnknown(ctx, call);   // 계정 바꾸기는 지금(프로그램이 끝난 때)부터 2분 막는다 — 504 를 먼저 보냈으면 그 2분은 이미 지났을 수 있다
    dropList(ctx, plan.listKey);   // 「목록을 먼저 보라」고 답한다 → 기억한 옛 목록을 주지 않는다
    log.warn('create outcome unknown', { ...seen, timedOut: r.timedOut, signal: r.signal, ...more });
    return fail(plan.unknownCode);
  };
  const unknownNoId = (more) => { if (plan.onUnknown) plan.onUnknown(ctx, job); return unknown(more); };   // 번호를 모른다 → 나중에 목록에서 알아본다 (콘티)
  if (r.timedOut || r.signal || r.code === 0) throw unknownNoId();
  const shown = createdJob(r);   // 0이 아닌 값으로 끝났는데 번호가 보인다 → 만들어졌을 수 있다. 번호는 적어 둔다(목록 · 다운로드가 알아보게)
  if (shown) {
    if (!state.remember(shown.id, plan.kind, call.clientTag, jobTag, order.link)) log.error('job id not saved', { job: shown.id });
    known();
    throw unknown({ why: 'job id shown', job: shown.id });
  }
  if (MAYBE_CREATED.test(`${r.err}\n${r.out}`)) throw unknownNoId({ why: 'after sending' });
  const kind = cli.failure(r);
  const neverSent = NOT_CONNECTED.test(r.err) && !r.out.trim();   // 아무 답도 받기 전에, 연결부터 안 됐다
  if (kind === 'network' && !neverSent) throw unknownNoId({ why: kind });
  log.warn('create refused', { ...seen, failure: kind, detail: reasonLine(r) });
  known();
  record('none');
  entry.remove();   // 만들어지지 않은 것이 확실하다 → 다시 눌러도 된다
  if (kind === 'auth') { giveBack(kind); login.markLost('create'); throw fail('hf_login'); }
  if (kind === 'no_workspace') { giveBack(kind); login.workspaceTrouble(); throw fail('hf_workspace'); }
  if (kind === 'credits') { giveBack(kind); throw fail('hf_credits'); }
  if (kind === 'network') { giveBack(kind); throw fail('hf_unreachable'); }
  throw fail('hf_error', {}, errorLine(r));   // Higgsfield 가 거절 — 자리는 돌려주지 않는다 (도우미와 같다)
}

const PASS_LOST = Object.freeze({ expired: 'pass_expired', invalid: 'pass_invalid', unsafe: 'auth_unsafe' });

async function createJob(ctx, call, plan, entry, job, takeBody) {
  const { cli, state, login, log } = ctx;
  let order;
  try { order = await plan.prepare(ctx, takeBody(), job); } catch (e) {
    entry.remove();
    throw e;
  } finally {
    call.releaseBody();   // 큰 본문 자리를 돌려준다 (사진은 파일로 옮겼고 본문은 놓았다)
  }
  job.cleanup = order.saved.cleanup;   // 답할 기한에 포기할 때 사진을 바로 지울 수 있게
  let credits = null;
  let r;
  try {
    if (job.abandoned) throw fail('busy');
    credits = await estimate(ctx, call, order.costArgs, order.costScale);
    let { user } = call;
    // 사람의 통행증: 줄에서 차례가 온 뒤 · 띄우기 직전에 중지 · 크레딧 · 한도를 다시 묻는다. 확인하지 못하면 만들지 않는다
    // 공용 통행증: 그사이 공용 비밀번호가 꺼졌는지만 다시 묻는다
    const confirm = async () => {
      if (job.abandoned) throw fail('busy');
      const pass = await call.recheck();
      if (pass.state !== 'ok') throw fail(PASS_LOST[pass.state] || 'auth_unavailable');
      if (!user) return;
      if (!ctx.accounts.canUse(pass.user, ctx.slot)) throw fail('account_not_yours');
      if (hasLimit(pass.user) && credits === null) throw fail('hf_unreachable');   // 그사이 한도가 생겼는데 값을 모른다
      user = pass.user;
    };
    const beforeSpawn = () => {   // 줄에서 차례가 온 바로 그 순간, 띄우기 직전에 (같은 틱)
      if (job.abandoned) throw fail('busy');
      if (!user && ctx.accounts.activeId() !== ctx.slot.id) throw fail('account_changed');   // 접수 중에는 바꾸지 못하게 막지만, 한 번 더
      const blocked = login.gate('create');   // 기다리는 사이 로그인이 풀렸거나 서버가 꺼지는 중일 수 있다
      if (blocked) throw fail(blocked);
      if (user) {
        if (ctx.accounts.unsureElsewhere(call.who, ctx.slot.id)) throw fail('account_check_first');
        if (!ctx.usage.usable()) throw fail('usage_failed');   // 얼마나 썼는지 모르면 만들지 않는다
        personalRoom(ctx, user, credits || 0);
      }
      const got = state.reserve(plan.kind, { seconds: order.seconds, credits: credits || 0 });
      if (!got.ok) throw fail(got.code, { limit: got.limit, used: got.used });
      job.reserved = { seconds: order.seconds, credits: credits || 0, day: got.day };
      job.usage = ctx.usage.start({
        user: user ? user.id : '', login: user ? user.login : '', account: ctx.slot.hash,
        kind: plan.usageKind || plan.kind, model: order.audit.model, seconds: order.seconds, credits,
      });
      if (user && !job.usage) {
        if (!state.refund(plan.kind, job.reserved)) log.error('refund not saved', { kind: plan.kind, why: 'usage' });
        throw fail('usage_failed');
      }
      if (order.claim) job.claim = { ...order.claim, tag: call.clientTag, usage: job.usage, since: ctx.now() };   // 결과를 모르게 되면 나중에 알아볼 표 (콘티)
      job.spawned = true;
    };
    r = await cli.run(order.args, { lane: 'create', confirm, beforeSpawn });
  } catch (e) {
    entry.remove();   // 띄우지 않았다 → 다시 눌러도 된다
    throw e instanceof BusyError ? fail(login.draining() ? 'draining' : 'busy') : e;
  } finally {
    // 여기는 프로그램이 끝난 뒤(또는 띄우지 않은 때)다 — 답을 먼저 보냈더라도 사진은 이때 지운다
    if (!order.saved.cleanup()) log.warn('photo folder not removed', { kind: plan.kind });
  }
  return settle(ctx, call, plan, entry, job, order, credits, r);
}

// 답할 기한(본문을 다 읽고 200초). 기한이 되면: 아직 안 띄웠으면 그만두고 503, 띄웠으면 504 로 먼저 답하고 프로그램은 계속 둔다
function answerInTime(ctx, call, plan, entry, job, work) {
  return new Promise((resolve, reject) => {
    let answered = false;
    let unregister = () => {};
    const finish = (settleWith, value) => { answered = true; clearTimeout(timer); unregister(); settleWith(value); };
    const giveUp = () => {
      if (answered) return;
      ctx.log.warn('create answered at the deadline', { kind: plan.kind, spawned: job.spawned });
      if (job.spawned) {   // 프로그램은 계속 돈다 — 번호를 받으면 그때 등록하고, 못 받으면 나중에 목록에서 알아본다 (콘티)
        entry.unknown();
        if (call.user) noteUnknown(ctx, call);
        if (plan.onUnknown) plan.onUnknown(ctx, job);
        dropList(ctx, plan.listKey);   // 「목록을 먼저 보라」고 답한다 → 기억한 옛 목록을 주지 않는다
        finish(reject, fail(plan.unknownCode));
        return;
      }
      job.abandoned = true;   // beforeSpawn 이 거절한다 → 이 사진을 읽을 프로그램은 뜨지 않는다. 그러니 사진은 지금 지운다
      entry.remove();         // 「접수되지 않았어요」라고 답하니 같은 요청을 바로 다시 받는다 (줄에서 빠질 때까지 409 로 막지 않는다)
      if (job.cleanup && !job.cleanup()) ctx.log.warn('photo folder not removed', { kind: plan.kind });
      finish(reject, fail(ctx.login.draining() ? 'draining' : 'busy'));
    };
    const timer = setTimeout(giveUp, ctx.config.timing.responseDeadlineMs);
    timer.unref();
    unregister = ctx.onStop(giveUp);   // 서버가 꺼질 때는 기한을 기다리지 않는다
    work.then(
      (response) => { if (!answered) finish(resolve, response); },
      (e) => {
        if (!answered) finish(reject, e);
        else if (!(e instanceof AppError)) ctx.log.error('create failed after the answer', describeError(e));
      },
    );
  });
}

export async function runCreate(ctx, call, plan) {
  // 이 만들기가 끝날 때까지(프로그램이 끝날 때까지) 팀의 계정을 바꾸지 못하게 잡아 둔다
  // (사람의 통행증은 팀이 고른 계정을 쓰지 않으니 잡지 않는다)
  const release = call.user ? () => {} : ctx.accounts.hold();
  let work = null;
  try {
    return await startCreate(ctx, call, plan, (w) => { work = w; return w; });
  } finally {
    if (work) work.then(release, release); else release();
  }
}

async function startCreate(ctx, call, plan, track) {
  // 오늘 한도가 이미 찼으면 본문을 읽지 않고 거절. 단, 이미 접수한 요청 번호는 표가 답한다(그 요청의 결과 · 접수 중 · 먼저 확인) —
  // 마지막 자리를 쓴 요청을 다시 보냈는데 「한도를 다 썼어요」라고 하면 접수된 것을 모른다. 본문 열쇠는 본문을 읽어야 알 수 있어 그대로 둔다
  // 사람의 통행증: 같은 요청 번호는 어느 계정으로 와도 한 번만 — 답이 끊긴 뒤 계정이 막혀 다른 계정으로 넘어가도 두 번 만들지 않게.
  // 번호 없이 본문만 같은 것은 계정마다 따로 본다 (계정을 바꿔 다시 누른 것은 다른 만들기다)
  const who = call.user ? `${call.who}@${ctx.slot.hash || ctx.slot.id}` : call.who;
  const named = call.requestId ? ctx.replay.keyFor({ who: call.who, route: plan.route, requestId: call.requestId }) : null;
  if (!(named && ctx.replay.has(named, ctx.slot.id))) {
    plan.room(ctx, 0);
    if (call.user) personalRoom(ctx, call.user, 0);   // 내 한도를 이미 넘었으면 사진을 다 받고 줄을 서기 전에 알려 준다
  }
  let raw = await call.readBody(plan.maxBody, plan.tooBigText);
  let body = parseBody(raw);
  const key = named || ctx.replay.keyFor({ who, route: plan.route, rawBody: raw });
  raw = null;   // 큰 본문은 여기서 놓는다
  const seen = ctx.replay.begin(key, ctx.slot.id);
  if (!seen.go) {
    call.releaseBody();
    if (seen.code) throw fail(seen.code);   // 접수 중(409) · 결과를 모르는 중(409)
    return { body: seen.result, onFinish: () => seen.entry.delivered() };   // 전해지지 못한 답을 다시 준다
  }
  const takeBody = () => { const b = body; body = null; return b; };
  const job = { spawned: false, abandoned: false, reserved: null, cleanup: null, usage: '', canUse: call.canUse, who: call.who };
  return answerInTime(ctx, call, plan, seen.entry, job, track(createJob(ctx, call, plan, seen.entry, job, takeBody)));
}

export const videoRoutes = {
  'GET /account': { gate: 'read', run: account },
  'GET /accounts': { gate: 'accounts', run: accounts },
  'GET /list': { gate: 'read', run: list },
  'GET /cost': { gate: 'read', run: cost },
  'POST /generate': { gate: 'create', run: (ctx, call) => runCreate(ctx, call, videoPlan) },
};
