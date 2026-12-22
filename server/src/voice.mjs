// 목소리 바꾸기 — 만든 영상의 목소리를 Seed Audio 1.5 로 새로 만들어 입힌다 (서버에만 있다. 도우미는 이 경로가 없다).
//   GET  /voice/source?id=   원본 영상의 전체 프롬프트 · 길이 (메이커가 Seed Audio 프롬프트를 쓰는 데 쓴다)
//   POST /voice/cost         { prompt } → 예상 크레딧 (만들지 않음)
//   POST /voice/generate     { source, prompt } → 원본 영상을 소리 없이 다시 인코딩해 참조 영상으로 붙이고
//                            seed_audio_1_5 --mode=generate 로 새 목소리(WAV)를 만든다. 만들기 흐름(runCreate)은 영상과 같다:
//                            한도 · 같은 요청 표 · 크레딧 확인 · 결과를 모를 때의 돈 규칙이 모두 그대로다 (한도는 영상 하나로 센다)
//   GET  /list               영상 목록 + 이 서버로 만든 목소리 변경본 (원본 영상 번호를 작업 기록에 적어 둔 것만)
//   GET  /voice/video?id=    목소리 변경본 = 원본 영상(화면 그대로 복사) + 새 목소리 → mp4 로 보낸다 (30분 기억)
// 프롬프트를 쓰는 규칙(공식 가이드 1.3 형식 2)은 메이커가 지킨다 — 서버는 글자 수 · 모양만 본다.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promptFlag } from './cli.mjs';
import { FetchError } from './fetch-image.mjs';
import { MAX_SONG_BYTES, removeFolder, TMP_PREFIX, wavInfo } from './images.mjs';
import { AppError, badInput, fail, INPUT } from './messages.mjs';
import { runProgram } from './prev-clip.mjs';
import { acrossAccounts, asText, isVideoJob, list as videoList, LIST_MAX, newer, ownerOrThis, pageOf, parseRows, readCost, readJob, runCreate, safeUrl, sameAccount, SAMPLE_LINK, scaleCredits, UUID, videoRoom, withHistory } from './routes-video.mjs';

export const VOICE_MODEL = 'seed_audio_1_5';
/* CLI 견적은 참조 영상 없이만 잴 수 있는데, 영상을 붙이면 실제로 더 든다
   (2026-12-09 실제 시험: 30초 영상 · 견적 8.09 → 실제 14.27 크레딧 = 1.76배). 모자라지 않게 1.8배로 보여 주고 한도도 그 값으로 센다 */
export const VOICE_COST_SCALE = 1.8;
/* 영상 길이를 그대로 따른다 (Happy Wan 한 편은 45초). 고정 30초 한도는 없앴다 — Seed Audio 1.5 는 한 번에 6분까지 만든다.
   위 한도는 모델의 공식 한도다 (docs.byteplus.com — 한 번에 6분까지) */
export const VOICE_MAX_SECONDS = 360;
// 참조 영상을 만드는 프로그램에 주는 시간: 길수록 더 준다 (1080p 15초를 2코어로 약 11초 — 초당 2.5초로 넉넉히, 기본값보다 짧게는 안 준다)
// 받기(75초) + 자르기가 답할 기한(200초) 안에 들도록 110초에서 멈춘다
export const voiceCutMs = (seconds, baseMs) => Math.min(110_000, Math.max(baseMs, seconds * 2500));
const VOICE_MIN_SECONDS = 2;
const MAX_VOICE_PROMPT = 10_000;   // 공식 한도 — 넘은 글은 모델이 말없이 잘라 버린다
/* 목소리 견본: 인물마다 깨끗한 목소리만 먼저 만들어 들어 보고, 편마다 --audio-references 로 붙인다 (@Audio 1 …) → 모든 편이 같은 목소리.
   공식 한도: 영상 1개 + 소리 6개까지, 소리 하나 2~30초 */
const MAX_SAMPLES = 6;
const SAMPLE_SECONDS = Object.freeze([2, 30]);
const MAX_VOICE_BODY = 64 * 1024;
const MERGE_KEEP_MS = 30 * 60_000;   // 입힌 영상은 30분 기억한다 (같은 카드를 다시 볼 때 또 받지 않게)
const MERGE_KEEP_MAX = 8;
const MIN_MERGED_BYTES = 1024;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// 새 목소리를 만드는 인자 / 값만 묻는 인자. 대화 다듬기(dialogue_enhancement)는 꺼 둔다 (기본값을 직접 적는다 — 빠지면 CLI 가 더빙 설정으로 거절한다)
export const voiceArgs = (prompt, clip, samples = []) => ['generate', 'create', VOICE_MODEL, '--mode=generate', promptFlag(prompt),
  ...(clip ? [`--video-references=${clip}`] : []), ...samples.map((file) => `--audio-references=${file}`), '--dialogue_enhancement=off', '--format=wav'];
// 값은 참조 영상 없이 묻는다 (가짜 번호를 넣으면 「에셋을 찾을 수 없어요」로 거절된다). 값은 대사 길이로 정해진다
export const voiceCostArgs = (prompt) => ['generate', 'cost', VOICE_MODEL, '--mode=generate', promptFlag(prompt), '--dialogue_enhancement=off', '--format=wav'];

// 원본 영상(화면) + 새 목소리 → mp4. 화면은 그대로 복사, 소리는 AAC. 목소리가 짧으면 끝을 조용하게 채우고, 길면 영상 끝에서 자른다
export const mergeArgs = (video, audio, output) => ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file',
  '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-af', 'apad', '-shortest',
  '-movflags', '+faststart', output];

function readPrompt(v) {
  const prompt = asText(v || '', INPUT.prompt_empty).trim();
  if (!prompt) throw badInput(400, INPUT.prompt_empty);
  if (prompt.length > MAX_VOICE_PROMPT) throw badInput(413, INPUT.voice_prompt_long);
  if (/^-/.test(prompt)) throw badInput(400, INPUT.prompt_dash);
  if (prompt.includes('\u0000')) throw badInput(400, INPUT.prompt_chars);
  return prompt;
}

function parseBody(raw) {
  let b;
  try { b = JSON.parse(raw.toString('utf8')); } catch { throw badInput(400, INPUT.bad_json); }
  return isObject(b) ? b : {};
}

// 원본 영상 작업 — 만든 계정이 지금 계정과 다르면 받지 않는다 (초안 확정 · 앞 편 영상과 같은 규칙)
async function sourceJob(ctx, id, canUse, job = null) {
  if (typeof id !== 'string' || !UUID.test(id)) throw badInput(400, INPUT.voice_id);
  sameAccount(ctx, id, canUse, 'voice_other_account');
  const src = await readJob(ctx, id);
  if (job && job.abandoned) throw fail('busy');
  if (!src || !isVideoJob(src)) throw badInput(400, INPUT.voice_missing);
  if (String(src.status) !== 'completed') throw badInput(409, INPUT.voice_pending);
  if (!safeUrl(src.result_url)) throw badInput(400, INPUT.voice_missing);
  const seconds = Math.round(Number((src.params || {}).duration) || 0);
  if (seconds > VOICE_MAX_SECONDS) throw badInput(400, INPUT.voice_long);
  return { src, seconds: Math.min(VOICE_MAX_SECONDS, Math.max(VOICE_MIN_SECONDS, seconds || VOICE_MAX_SECONDS)) };
}

/* ---------- 읽기 ---------- */
async function source(here, call) {
  const ctx = ownerOrThis(here, call, call.query.get('id'));
  const { src, seconds } = await sourceJob(ctx, String(call.query.get('id') || ''), call.canUse);
  const p = src.params || {};
  return {
    body: {
      id: String(src.id), job_type: String(src.job_type || ''), prompt: String(p.prompt || ''),
      duration: seconds, aspect_ratio: String(p.aspect_ratio || ''),
    },
  };
}

async function cost(ctx, call) {
  const b = parseBody(await call.readBody(MAX_VOICE_BODY, INPUT.bad_json));
  const prompt = readPrompt(b.prompt);
  const base = await readCost(ctx, voiceCostArgs(prompt));
  return { body: { credits: b.sample === true ? base : scaleCredits(base, VOICE_COST_SCALE), base } };   // 견본은 참조 영상이 없다 → 견적 그대로
}

// 목소리 변경본 한 줄 → 결과 카드 (영상 주소는 없다 — 메이커가 /voice/video 로 받는다)
export function toVoiceItem(job, sourceId) {
  const p = job.params || {};
  return {
    id: String(job.id || ''), created_at: job.created_at || null, status: String(job.status || ''), job_type: 'voice',
    prompt: String(p.prompt || '').slice(0, 600), params: {}, draft: false, from_draft: false, refs: 0, video_url: '',
    voice: { source: String(sourceId) },
  };
}

// 영상 목록에 목소리 변경본을 더한다. 목소리 변경본을 만든 적이 없으면 소리 목록은 묻지도 않는다.
// 소리 목록을 못 읽어도 영상 목록은 그대로 준다
async function listWithVoices(ctx, call) {
  const out = await acrossAccounts(ctx, call, ['video', 'voice'], (one) => videosAndVoices(one, call));
  return { ...out, body: pageOf(call, out.body) };
}

async function videosAndVoices(ctx, call) {
  const out = await videoList(ctx, call);
  if (!ctx.state.hasVoices()) return out;
  let rows;
  try {
    rows = await ctx.reader.read(call.user ? `list:voice:${LIST_MAX}` : 'list:voice', ['generate', 'list', '--audio', '--size', call.user ? String(LIST_MAX) : '40'], { ttlMs: ctx.config.timing.listTtlMs, parse: parseRows });
  } catch (e) {
    ctx.log.warn('voice list not read', { reason: e instanceof AppError ? e.code : (e && e.name) || 'error' });
    return out;
  }
  const voices = withHistory(ctx, call, 'voice', rows, rows
    .filter((job) => String(job.job_type || '') === VOICE_MODEL && ctx.state.sourceOf(String(job.id || '')) && ctx.state.sourceOf(String(job.id)) !== SAMPLE_LINK),
  (job) => toVoiceItem(job, ctx.state.sourceOf(String(job.id))));
  if (!voices.length) return out;
  return { ...out, body: { ...out.body, items: [...out.body.items, ...voices].sort(newer) } };
}

/* ---------- 만들기 ---------- */
// 원본 영상을 받아 소리를 뺀 참조 영상으로 (앞 편 영상 자르기를 그대로 쓴다 — 끝 N초 = 영상 전체). 그 쪽의 문장(「앞 편 영상」)은 바꿔 답한다
async function referenceClip(ctx, src, seconds, job) {
  try {
    return await ctx.prevClips.make(safeUrl(src.result_url), seconds, { abandoned: () => job.abandoned, timeoutMs: voiceCutMs(seconds, ctx.config.timing.ffmpegKillMs) });
  } catch (e) {
    if (e instanceof AppError && e.code === 'prev_fetch') throw fail('voice_fetch');
    if (e instanceof AppError && e.code === 'prev_cut') throw fail('voice_cut');
    if (e instanceof AppError && e.code === 'prev_unsupported') throw fail('voice_unsupported');
    throw e;
  }
}

// 견본 작업 — 이 서버가 견본으로 만든 것이고, 만든 계정이 지금 계정과 같아야 한다
async function sampleJob(ctx, id, canUse) {
  if (typeof id !== 'string' || !UUID.test(id) || ctx.state.sourceOf(id) !== SAMPLE_LINK) throw badInput(400, INPUT.voice_samples);
  sameAccount(ctx, id, canUse, 'voice_other_account');
  const made = await readJob(ctx, id);
  if (!made || String(made.job_type || '') !== VOICE_MODEL) throw badInput(400, INPUT.voice_samples);
  return made;
}

async function fetchSample(ctx, made, file) {
  if (String(made.status) !== 'completed' || !safeUrl(made.result_url)) throw badInput(409, INPUT.voice_sample_pending);
  try { await ctx.audioFetcher.fetchAudio(safeUrl(made.result_url), file); } catch (e) {
    if (e instanceof FetchError) { ctx.log.warn('voice sample not fetched', { reason: e.kind }); throw fail('voice_fetch'); }
    throw e;
  }
}

// 견본 번호들 → 임시 파일들 (붙이는 차례 = @Audio 번호)
async function sampleFiles(ctx, ids, job) {
  if (ids === undefined || ids === null || (Array.isArray(ids) && !ids.length)) return { paths: [], cleanup: () => true };
  if (!Array.isArray(ids) || ids.length > MAX_SAMPLES) throw badInput(400, INPUT.voice_samples);
  const made = await Promise.all(ids.map((id) => sampleJob(ctx, id, job.canUse)));
  const dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
  let gone = false;
  const cleanup = () => { if (!gone) gone = removeFolder(dir); return gone; };
  try {
    const paths = made.map((_, i) => join(dir, `voice${i + 1}.wav`));
    await Promise.all(made.map((one, i) => fetchSample(ctx, one, paths[i])));
    for (const file of paths) {
      const info = statSync(file).size <= MAX_SONG_BYTES ? wavInfo(readFileSync(file)) : null;
      if (!info || info.seconds < SAMPLE_SECONDS[0] || info.seconds > SAMPLE_SECONDS[1]) throw badInput(400, INPUT.voice_samples);
    }
    return { paths, cleanup };
  } catch (e) { cleanup(); throw e; }
}

async function prepareSample(ctx, body) {
  const prompt = readPrompt(body.prompt);
  videoRoom(ctx, 0);
  return {
    args: voiceArgs(prompt, ''), saved: { paths: [], cleanup: () => true }, seconds: 0, costArgs: voiceCostArgs(prompt),
    audit: { model: VOICE_MODEL, voice: true, sample: true }, link: SAMPLE_LINK,
  };
}

async function sampleStatus(ctx, call) {
  const made = await sampleJob(ctx, String(call.query.get('id') || ''), call.canUse);
  return { body: { id: String(made.id), status: String(made.status || '') } };
}

async function sampleAudio(ctx, call) {
  const id = String(call.query.get('id') || '');
  const made = await sampleJob(ctx, id, call.canUse);
  const dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
  try {
    const file = join(dir, 'sample.wav');
    await fetchSample(ctx, made, file);
    return { file: { path: file, bytes: statSync(file).size, type: 'audio/wav', name: `voice-sample-${id}.wav`, done: () => removeFolder(dir) } };
  } catch (e) { removeFolder(dir); throw e; }
}

async function prepareVoice(ctx, body, job) {
  const sourceId = asText(body.source || '', INPUT.voice_id);
  if (!UUID.test(sourceId)) throw badInput(400, INPUT.voice_id);
  const prompt = readPrompt(body.prompt);
  if (!ctx.prevClips.usable()) throw fail('voice_unsupported');
  videoRoom(ctx, 0);   // 한도는 영상 하나로 센다 (길이는 세지 않는다 — 새 영상을 만드는 것이 아니다)
  const { src, seconds } = await sourceJob(ctx, sourceId, job.canUse, job);
  /* 답할 기한 안에 끝나게 같이 준비한다. 하나라도 실패하면 다른 하나가 만든 것을 치운다 */
  const ready = await Promise.allSettled([sampleFiles(ctx, body.samples, job), referenceClip(ctx, src, seconds, job)]);
  const failed = ready.find((r) => r.status === 'rejected');
  if (failed) { for (const r of ready) if (r.status === 'fulfilled') r.value.cleanup(); throw failed.reason; }
  const [samples, clip] = ready.map((r) => r.value);
  return {
    args: voiceArgs(prompt, clip.path, samples.paths),
    saved: { paths: [], cleanup: () => { const a = clip.cleanup(); const b = samples.cleanup(); return a && b; } },
    seconds: 0,
    costArgs: voiceCostArgs(prompt), costScale: VOICE_COST_SCALE,
    audit: { model: VOICE_MODEL, voice: true, source: sourceId, seconds, ...(samples.paths.length ? { samples: samples.paths.length } : {}) },
    link: sourceId,
  };
}

const voicePlan = {
  kind: 'video', usageKind: 'voice', route: '/voice/generate', maxBody: MAX_VOICE_BODY, tooBigText: INPUT.bad_json,
  unknownCode: 'unknown_state_voice', room: videoRoom, prepare: prepareVoice, listKey: 'list:voice',
};

const samplePlan = { ...voicePlan, route: '/voice/sample', prepare: prepareSample };

/* ---------- 보기: 원본 화면 + 새 목소리 ---------- */
// fetchVideo · fetchAudio(url, file) = 받기, run = 프로그램 띄우기 (시험이 바꿔 끼운다), usable() = ffmpeg 가 실행되는가
export function createVoiceMerger({ command, fetchVideo, fetchAudio, run = runProgram, timeoutMs = 60_000, log, usable, now = Date.now, maxActive = 2 }) {
  const done = new Map();      // 목소리 작업 번호 → { path, dir, at }
  const making = new Map();    // 목소리 작업 번호 → Promise (같은 것을 둘이 동시에 부르면 한 번만 만든다)
  const running = new Set();
  let active = 0;
  let stopped = false;

  const drop = (id) => { const e = done.get(id); if (e) { removeFolder(e.dir); done.delete(id); } };
  function tidy() {
    const oldest = now() - MERGE_KEEP_MS;
    for (const [id, e] of done) if (e.at < oldest) drop(id);
    while (done.size > MERGE_KEEP_MAX) drop(done.keys().next().value);
  }

  async function build(id, videoUrl, audioUrl) {
    if (active >= maxActive) throw fail('busy');
    let dir;
    try { dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`)); } catch { throw fail('voice_merge'); }
    active += 1;
    const ctrl = new AbortController();
    try {
      const video = join(dir, 'voice-source.mp4'), audio = join(dir, 'voice-new.wav'), out = join(dir, 'voice-merged.mp4');
      try { await Promise.all([fetchVideo(videoUrl, video), fetchAudio(audioUrl, audio)]); } catch (e) {
        if (!(e instanceof FetchError)) throw e;
        log.warn('voice media not fetched', { reason: e.kind });
        throw fail('voice_show_fetch');
      }
      running.add(ctrl);
      let r;
      try { r = await run(command, mergeArgs(video, audio, out), { timeoutMs, signal: ctrl.signal }); } finally { running.delete(ctrl); }
      for (const file of [video, audio]) { try { rmSync(file, { force: true }); } catch { /* 폴더째 지울 때 */ } }
      let bytes = 0;
      try { bytes = statSync(out).size; } catch { bytes = 0; }
      if (!r || r.code !== 0 || r.timedOut || r.spawnError || bytes < MIN_MERGED_BYTES) {
        log.warn('voice not merged', { code: r ? r.code : null, timedOut: !!(r && r.timedOut), spawnError: (r && r.spawnError) || '', bytes });
        throw fail('voice_merge');
      }
      if (stopped) { removeFolder(dir); throw fail('voice_merge'); }   // 끄는 중에 끝났다 — 남기지 않는다
      done.set(id, { path: out, dir, at: now() });
      tidy();
      return { path: out, bytes };
    } catch (e) {
      removeFolder(dir);
      throw e;
    } finally {
      active -= 1;
    }
  }

  // → { path, bytes }
  function merged(id, videoUrl, audioUrl) {
    tidy();
    const kept = done.get(id);
    if (kept) {
      try { return Promise.resolve({ path: kept.path, bytes: statSync(kept.path).size }); } catch { drop(id); }
    }
    if (!usable()) return Promise.reject(fail('voice_unsupported'));
    if (making.has(id)) return making.get(id);
    const p = build(id, videoUrl, audioUrl).finally(() => making.delete(id));
    making.set(id, p);
    return p;
  }

  return {
    merged,
    stop() { stopped = true; for (const ctrl of running) ctrl.abort(); for (const id of [...done.keys()]) drop(id); },
  };
}

async function show(here, call) {
  const ctx = ownerOrThis(here, call, call.query.get('id'));
  const id = String(call.query.get('id') || '');
  if (!UUID.test(id)) throw badInput(400, INPUT.bad_value);
  const sourceId = ctx.state.sourceOf(id);
  if (!sourceId || sourceId === SAMPLE_LINK) throw fail('voice_not_ours');
  sameAccount(ctx, id, call.canUse, 'voice_other_account');
  const voice = await readJob(ctx, id);
  if (!voice || String(voice.job_type || '') !== VOICE_MODEL) throw fail('voice_not_ours');
  if (String(voice.status) !== 'completed' || !safeUrl(voice.result_url)) throw badInput(409, INPUT.voice_audio_pending);
  const src = await readJob(ctx, sourceId);
  if (!src || !safeUrl(src.result_url)) throw badInput(400, INPUT.voice_missing);
  const file = await ctx.voiceMerger.merged(id, safeUrl(src.result_url), safeUrl(voice.result_url));
  return { file: { path: file.path, bytes: file.bytes, type: 'video/mp4', name: `voice-${id}.mp4` } };
}

export const voiceRoutes = {
  'GET /list': { gate: 'read', run: listWithVoices },
  'GET /voice/source': { gate: 'read', run: source },
  'POST /voice/cost': { gate: 'read', run: cost },
  'POST /voice/generate': { gate: 'create', run: (ctx, call) => runCreate(ctx, call, voicePlan) },
  'POST /voice/sample': { gate: 'create', run: (ctx, call) => runCreate(ctx, call, samplePlan) },
  'GET /voice/sample': { gate: 'read', run: sampleStatus },
  'GET /voice/audio': { gate: 'read', run: sampleAudio },
  'GET /voice/video': { gate: 'read', run: show },
};
