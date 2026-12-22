// 콘티(스토리보드) 경로 — /storyboard /storyboard/cost /storyboard/list /storyboard/image.
// 검사 · 문장 · 프로그램 인자는 PC 도우미와 같다. 「이 서버로 만든 콘티」만 목록에 보이고 그림으로 받을 수 있다.
// 목록은 지금 고른 계정의 것이다. 그림 받기는 그 콘티를 만든 계정으로 읽는다 (계정을 바꾼 뒤에도 받을 수 있게).
import { createHash } from 'node:crypto';

import { promptFlag } from './cli.mjs';
import { ImageFetchError } from './fetch-image.mjs';
import { saveImages } from './images.mjs';
import { badInput, fail, INPUT, photoCountText } from './messages.mjs';
import { acrossAccounts, asText, costPlaceholders, LIST_MAX, MAX_GEN_BODY, parseRows, readCost, readJob, runCreate, safeUrl, UUID, withHistory } from './routes-video.mjs';

const BOARDS_SHOWN = 300;   // 콘티 목록은 한 번에 다 그린다 → 최근 300개까지만
const BOARD_MODEL = 'gpt_image_2_6';   // GPT Image 2 — 콘티 그림
const BOARD_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9', '9:8', '8:9', '4:5', '5:4'];
const BOARD_REFS = 16;                 // 콘티에 붙이는 참조 사진 (GPT Image 2.6 공식 한도 16장)
const MAX_BOARD_BODY = MAX_GEN_BODY;   // 이보다 큰 첨부는 먼저 올린다 (/upload)
const MAX_DOWNLOADS = 2;               // 콘티 그림을 한 번에 받는 수

export function toBoard(job) {
  const p = job.params || {};
  return {
    id: String(job.id || ''), created_at: job.created_at || null, status: String(job.status || ''),
    aspect_ratio: String(p.aspect_ratio || ''), prompt: String(p.prompt || '').slice(0, 300),
    image_url: safeUrl(job.result_url), thumb_url: safeUrl(job.min_result_url),
  };
}

const BOARD_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max'];   // GPT Image 2.6 의 단계 그대로. 안 보내면 high
const qualityOf = (value) => {
  const quality = value === undefined || value === null || value === '' ? 'high' : value;
  if (!BOARD_QUALITIES.includes(quality)) throw badInput(400, INPUT.bad_value);
  return quality;
};
const boardCostArgs = (aspect, refs, quality) => ['generate', 'cost', BOARD_MODEL, '--prompt=cost', `--aspect_ratio=${aspect}`, `--quality=${quality}`, '--resolution=2k', ...costPlaceholders(refs)];
const refCount = (value) => Math.min(BOARD_REFS, Math.max(0, Math.round(Number(value) || 0)));

async function boardCost(ctx, call) {
  const aspect = String(call.query.get('aspect_ratio') || '');
  if (!BOARD_RATIOS.includes(aspect)) throw badInput(400, INPUT.bad_value);
  return { body: { credits: await readCost(ctx, boardCostArgs(aspect, refCount(call.query.get('images')), qualityOf(call.query.get('quality')))) } };
}

function boardCounters(ctx) {
  return { usedToday: ctx.state.usage().board.count, dailyLimit: ctx.config.limits.boards };
}

/* ---------- 접수됐는지 모르는 콘티 알아보기 ----------
   콘티 목록 · 그림 받기는 「등록된 번호」만 우리 것으로 본다. 번호 없이 끝난 콘티(504 unknown_state_board)는 등록할 번호가 없어
   크레딧을 썼어도 영영 안 보였다. 그래서 그런 요청마다 「알아볼 것」을 하나 남기고, 목록을 읽을 때
   같은 프롬프트 · 그 무렵에 만들어진 등록 안 된 콘티 줄 하나를 그 요청의 것으로 등록한다 (요청 하나에 줄 하나).
   메모리에만 둔다 — 다시 켜면 잊는다(그때는 Higgsfield 기록을 직접 본다). 프롬프트는 들고 있지 않는다(지문만). */
const CLAIM_SKEW_MS = 2 * 60_000;       // 서버와 Higgsfield 의 시계 차이 · 접수까지 걸린 시간의 여유
const CLAIM_KEEP_MS = 24 * 3600_000;    // 하루가 지난 것은 잊는다
const MAX_CLAIMS = 50;                  // 많아지면 오래된 것부터 잊는다
const claimsOf = new WeakMap();         // ctx(서버 하나의 계정 하나) → [{ hash, tag, since, until }]
const promptHash = (text) => createHash('sha256').update(String(text || '').trim()).digest('hex');

function claimList(ctx) {
  let list = claimsOf.get(ctx);
  if (!list) { list = []; claimsOf.set(ctx, list); }
  const old = ctx.now() - CLAIM_KEEP_MS;
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].since < old) list.splice(i, 1);
  return list;
}

// 접수됐는지 모르는 채로 끝났다 → 띄운 때부터 지금(+여유)까지 만들어진 같은 프롬프트의 줄을 기다린다. 다시 불리면 기다림을 늘린다.
// 한 요청에 두 번 불릴 수 있다(답할 기한에 한 번, 프로그램이 번호 없이 끝날 때 또 한 번)
function claimUnknown(ctx, job) {
  if (!job.claim || job.claim.adopted) return;   // 이미 한 줄을 데려갔다 — 다시 넣으면 남의 줄을 하나 더 데려간다
  const list = claimList(ctx);
  job.claim.until = ctx.now() + CLAIM_SKEW_MS;
  if (!list.includes(job.claim)) list.push(job.claim);
  while (list.length > MAX_CLAIMS) list.shift();
}

// 결과를 알게 됐다(번호를 받았거나 확실히 실패) → 기다릴 것이 없다. 남겨 두면 남의 줄을 데려올 수 있다
function claimKnown(ctx, job) {
  const list = claimsOf.get(ctx);
  const i = list && job.claim ? list.indexOf(job.claim) : -1;
  if (i >= 0) list.splice(i, 1);
}

// 목록의 줄(새것부터) 가운데 알아볼 것과 맞는 줄을 등록한다
function adopt(ctx, rows) {
  const list = claimList(ctx);
  for (const row of rows) {
    if (!list.length) return;
    const id = String(row.id || '');
    if (!UUID.test(id) || String(row.job_type || '') !== BOARD_MODEL || ctx.state.tag(id) !== null) continue;
    const at = Date.parse(row.created_at);
    if (!Number.isFinite(at)) continue;
    const hash = promptHash((row.params && row.params.prompt) || '');
    const i = list.findIndex((c) => c.hash === hash && at >= c.since - CLAIM_SKEW_MS && at <= c.until);
    if (i < 0) continue;
    const [claim] = list.splice(i, 1);
    claim.adopted = true;   // 요청 하나에 줄 하나 — 뒤에 「결과 모름」이 또 와도 다시 기다리지 않는다
    if (!ctx.state.remember(id, 'board', claim.tag, ctx.jobTag)) ctx.log.error('job id not saved', { job: id });
    ctx.usage.finish(claim.usage, 'made', id);   // 누가 만들었는지도 잇는다 — 그 사람의 목록에 나오게
    ctx.log.info('board adopted', { job: id });
  }
}

async function boardList(ctx, call) {
  const out = await acrossAccounts(ctx, call, ['board'], (one) => boardsOf(one, call));
  return { ...out, body: { ...out.body, items: out.body.items.slice(0, BOARDS_SHOWN) } };
}

async function boardsOf(ctx, call) {
  // 만든 콘티도 알아볼 것도 없으면 묻지도 않는다 (번호 없이 끝난 콘티뿐이면 등록된 수가 0 이어도 물어야 한다)
  if (!ctx.state.count('board') && !claimList(ctx).length) return { body: { items: [], ...boardCounters(ctx) } };
  const rows = await ctx.reader.read(call.user ? `list:board:${LIST_MAX}` : 'list:board', ['generate', 'list', '--image', '--size', call.user ? String(LIST_MAX) : '60'], { ttlMs: ctx.config.timing.listTtlMs, parse: parseRows });
  adopt(ctx, rows);
  const mine = rows.filter((x) => ctx.state.has(String(x.id), 'board') && String(x.job_type || '') === BOARD_MODEL);
  return { body: { items: withHistory(ctx, call, 'board', rows, mine, toBoard), ...boardCounters(ctx) } };
}

function boardRoom(ctx) {
  const used = ctx.state.usage().board.count;
  const limit = ctx.config.limits.boards;
  if (used >= limit) throw fail('limit_board', { limit, used });
}

async function prepareBoard(ctx, b, job) {
  const prompt = asText(b.prompt || '', INPUT.board_prompt_empty).trim();   // 글로 바꿀 수 없는 값은 그 칸의 400 (500 이 아니다)
  if (!prompt) throw badInput(400, INPUT.board_prompt_empty);
  if (prompt.length > 32000) throw badInput(413, INPUT.board_prompt_long);   // GPT Image 공식 한계 (프롬프트 32,000자)
  if (/^-/.test(prompt)) throw badInput(400, INPUT.prompt_dash);
  if (prompt.includes('\u0000')) throw badInput(400, INPUT.prompt_chars);
  const aspect = asText(b.aspect_ratio || '16:9', INPUT.ratio);
  if (!BOARD_RATIOS.includes(aspect)) throw badInput(400, INPUT.ratio);
  const quality = qualityOf(b.quality);
  if (Array.isArray(b.images) && b.images.length > BOARD_REFS) throw badInput(400, photoCountText(BOARD_REFS));
  const saved = saveImages(b.images, { max: BOARD_REFS, take: (id, kind) => ctx.uploads.use(id, kind, job.who) });
  const args = ['generate', 'create', BOARD_MODEL, promptFlag(prompt), `--aspect_ratio=${aspect}`, `--quality=${quality}`, '--resolution=2k'];
  saved.paths.forEach((file) => args.push(`--image-references=${file}`));
  return {
    args, saved, seconds: 0,
    costArgs: boardCostArgs(aspect, saved.paths.length, quality),
    audit: { model: BOARD_MODEL, seconds: 0, resolution: '2k', quality, draft: false, fromDraft: false, refs: saved.paths.length },
    claim: { hash: promptHash(prompt) },   // 결과를 모르게 되면 이것으로 나중에 알아본다
  };
}

const boardPlan = {
  kind: 'board', route: '/storyboard', maxBody: MAX_BOARD_BODY, tooBigText: INPUT.too_big_board,
  unknownCode: 'unknown_state_board', room: boardRoom, prepare: prepareBoard, listKey: 'list:board',
  onUnknown: claimUnknown, onKnown: claimKnown,
};

// 내가 만든 콘티 그림을 받아 data URL 로 돌려준다 → 메이커가 영상의 참조 사진(图N)으로 넣는다.
// Higgsfield 그림 주소는 브라우저가 직접 읽을 수 없어(CORS) 서버가 대신 받는다
async function boardImage(ctx, call) {
  const id = String(call.query.get('id') || '');
  if (!UUID.test(id)) throw badInput(400, INPUT.board_id);
  if (!ctx.state.has(id, 'board')) throw fail('board_not_ours');
  const owner = ctx.ownerCtx(id);   // 그 콘티를 만든 계정 (null = 그 계정이 지금 서버에 없다)
  if (!owner) throw fail('account_missing');
  if (!call.canUse(owner.slot)) throw fail('job_not_yours');
  // 계정이 하나면 그 계정의 문은 이미 지났다. 여럿이면 경로의 문은 모두에 걸린 문제만 봤다 → 만든 계정의 문을 여기서 본다
  // (고른 계정의 로그인이 풀려도 다른 계정이 만든 콘티 그림은 받는다)
  const blocked = owner === ctx && !ctx.accounts.multi() ? null : owner.login.gate('read');
  if (blocked) throw fail(blocked);
  const job = await readJob(owner, id);
  const src = job && String(job.status) === 'completed' ? safeUrl(job.result_url) : '';
  if (!src) throw badInput(409, INPUT.board_pending);
  if (ctx.downloads.active >= MAX_DOWNLOADS) throw fail('busy');
  ctx.downloads.active += 1;
  try {
    const { type, data } = await ctx.fetcher.fetchImage(src);
    return { body: { data: `data:${type};base64,${data.toString('base64')}` } };
  } catch (e) {
    if (!(e instanceof ImageFetchError)) throw e;
    ctx.log.warn('board image not fetched', { reason: e.kind });
    if (e.kind === 'bad') throw badInput(502, INPUT.board_fetch);
    if (e.kind === 'too_big') throw badInput(413, INPUT.board_big);
    throw badInput(502, INPUT.board_retry);   // 가면 안 되는 주소 · 연결 실패 · 시간 초과
  } finally {
    ctx.downloads.active -= 1;
  }
}

export const boardRoutes = {
  'GET /storyboard/cost': { gate: 'read', run: boardCost },
  'GET /storyboard/list': { gate: 'read', run: boardList },
  'GET /storyboard/image': { gate: 'owner-read', run: boardImage },
  'POST /storyboard': { gate: 'create', run: (ctx, call) => runCreate(ctx, call, boardPlan) },
};
