// 완성본 굽기 — 메이커 「✂ 편집」 탭의 편집 문서를 영상 한 편으로 굽는다 (서버에만 있다. 도우미는 이 경로가 없다).
//   POST /edit/begin            { 편집 문서 } → { id, need: [{ n, asset, name, kind }], seconds, fonts: [{ from, to }] }
//   POST /edit/asset?id=&n=     본문 = 재료 파일 하나 (그대로). need 의 차례(n)대로 아무 순서로나 올린다 → { left: 남은 수 }
//   POST /edit/start?id=        다 올렸으면 굽기 시작 (한 번에 하나씩 굽고, 나머지는 줄을 선다) → { state }
//   GET  /edit/status?id=       { state: collecting | queued | rendering | done | failed, percent, bytes, error }
//   GET  /edit/file?id=         다 구운 mp4
//   POST /edit/cancel?id=       그만두기 (굽는 중이면 멈춘다)
// 지키는 것
//   · 크레딧 · Higgsfield 를 쓰지 않는다 — 한도도 세지 않는다. 그 대신 한 번에 하나만 굽고, 사람마다 · 서버 전체로 자리 수를 둔다
//   · 작업은 시작한 사람(통행증)만 본다. 다른 사람이 번호를 알아도 「없는 작업」이다
//   · 올린 파일 · 구운 영상은 임시 폴더(seedance-server-…)에 두고 1시간 뒤 지운다. 서버가 새로 켜지면 모두 사라진다 (그때는 다시 굽는다)
//   · 문서의 이름 · 글자는 로그에 적지 않는다 (길이 · 개수만)
import { randomBytes } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { buildAss, buildRender, EDIT_LIMITS, hasAudioArgs, imageSize, readDoc, readProgress, sniff } from './edit-render.mjs';
import { removeFolder, TMP_PREFIX } from './images.mjs';
import { badInput, fail, INPUT, textOf } from './messages.mjs';
import { runProgram } from './prev-clip.mjs';

const JOB_ID = /^[0-9a-f]{24}$/;
const COLLECT_KEEP_MS = 20 * 60_000;    // 올리다 만 작업
const DONE_KEEP_MS = 60 * 60_000;       // 다 구운 영상 · 실패한 작업
const MAX_JOBS = 6;                     // 서버 전체
const MAX_JOBS_EACH = 2;                // 한 사람이 동시에
const MIN_OUT_BYTES = 1024;
const PROBE_MS = 20_000;
// 굽는 프로그램에 주는 시간: 길이의 6배 (못해도 3분, 길어도 40분)
export const renderMs = (seconds) => Math.min(40 * 60_000, Math.max(180_000, seconds * 6000));

const TEXT = Object.freeze({
  id: INPUT.edit_id, order: INPUT.edit_order, kind: INPUT.edit_kind, big: INPUT.edit_big, total: INPUT.edit_total,
  missing: INPUT.edit_missing, started: INPUT.edit_started, pending: INPUT.edit_pending,
});

// command = ffmpeg 자리, usable() = 실행되는가, fontsDir = 글꼴 폴더('' = 시스템 글꼴), families = 쓸 수 있는 글꼴 이름
export function createEditJobs({ command, run = runProgram, usable, log, now = Date.now, fontsDir = '', families, threads = 0, paused = () => false }) {
  const jobs = new Map();   // id → job
  const queue = [];         // 구울 차례를 기다리는 id
  let rendering = null;     // 지금 굽는 job
  let stopped = false;

  function drop(job) {
    jobs.delete(job.id);
    const at = queue.indexOf(job.id);
    if (at !== -1) queue.splice(at, 1);
    if (job.ctrl) job.ctrl.abort();
    job.state = 'gone';
    removeFolder(job.dir);
  }
  function tidy() {
    const t = now();
    for (const job of [...jobs.values()]) {
      const keep = job.state === 'collecting' ? COLLECT_KEEP_MS : (job.state === 'done' || job.state === 'failed') ? DONE_KEEP_MS : Infinity;
      if (t - job.touched > keep) drop(job);
    }
  }
  const timer = setInterval(tidy, 60_000);
  timer.unref();

  function find(id, who) {
    tidy();
    if (!JOB_ID.test(String(id || ''))) throw badInput(400, TEXT.id);
    const job = jobs.get(id);
    if (!job || job.who !== who) throw fail('edit_gone');
    return job;
  }

  function begin(who, plan) {
    tidy();
    if (stopped) throw fail('draining');
    if (paused()) throw fail('paused');   // 관리자의 긴급 중지는 굽기도 멈춘다
    if (!usable()) throw fail('edit_unsupported');
    // 같은 사람이 새로 시작하면, 올리다 만 예전 작업은 치운다
    for (const job of [...jobs.values()]) if (job.who === who && job.state === 'collecting') drop(job);
    const mine = [...jobs.values()].filter((job) => job.who === who && (job.state === 'queued' || job.state === 'rendering'));
    if (mine.length >= MAX_JOBS_EACH) throw fail('edit_busy');
    if (jobs.size >= MAX_JOBS) {
      // 자리가 없으면 끝난 것을 치운다 — 내 것부터, 남의 것은 받을 시간(10분)이 지난 것만
      const ended = [...jobs.values()].filter((job) => job.state === 'done' || job.state === 'failed').sort((a, b) => a.touched - b.touched);
      const oldest = ended.find((job) => job.who === who) || ended.find((job) => now() - job.touched > 10 * 60_000);
      if (!oldest) throw fail('edit_busy');
      drop(oldest);
    }
    let dir;
    try { dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-edit-`)); } catch { throw fail('edit_failed'); }
    const ass = buildAss(plan, families ? { families } : {});
    const job = {
      id: randomBytes(12).toString('hex'), who, plan, dir, ass, state: 'collecting', touched: now(), bytes: 0,
      files: new Map(), saving: new Set(), reserved: 0, ctrl: null, why: '', outBytes: 0,   // why = 실패한 까닭의 코드 (문장은 목록에서)
    };
    jobs.set(job.id, job);
    return job;
  }

  // 재료 하나 받기. save(path, max) = 본문을 그 파일로 흘려 적는다 (app.mjs 의 saveBody, 굽기 전용 자리) → 적은 바이트 수
  async function addAsset(job, n, save) {
    if (job.state !== 'collecting') throw badInput(409, TEXT.started);
    const asset = Number.isInteger(n) ? job.plan.assets[n] : undefined;
    if (!asset) throw badInput(400, TEXT.order);
    if (job.saving.has(n)) throw badInput(409, TEXT.order);
    const old = job.files.get(asset.id);
    // 올리는 중인 다른 재료의 몫(reserved)까지 빼고 남은 만큼만 받는다 — 여럿을 한꺼번에 올려도 합이 한도를 넘지 않는다
    const max = Math.min(EDIT_LIMITS.assetBytes, EDIT_LIMITS.jobBytes - job.bytes - job.reserved + (old ? old.bytes : 0));
    if (max <= 0) throw badInput(413, TEXT.total);
    const part = join(job.dir, `in-${n}.part`);
    job.saving.add(n);
    job.reserved += max;
    job.touched = now();
    try {
      const bytes = await save(part, max);
      if (job.state !== 'collecting') throw fail('edit_gone');   // 올리는 사이 치워졌다
      let head = Buffer.alloc(65536);
      let fd;
      try { fd = openSync(part, 'r'); head = head.subarray(0, readSync(fd, head, 0, head.length, 0)); } finally { if (fd !== undefined) closeSync(fd); }
      const kind = sniff(head);
      if (!kind || !kind.kinds.includes(asset.kind)) throw badInput(400, TEXT.kind);
      if (kind.format === 'image2') {
        const size = imageSize(head);
        if (!size || !(size.width >= 1 && size.height >= 1)) throw badInput(400, TEXT.kind);
        if (size.width > EDIT_LIMITS.imageSide || size.height > EDIT_LIMITS.imageSide) throw badInput(400, INPUT.edit_image_big);
      }
      const name = `in-${n}.${kind.ext}`;
      if (old) { try { rmSync(join(job.dir, old.name), { force: true }); } catch { /* 폴더째 지울 때 */ } job.bytes -= old.bytes; }
      renameSync(part, join(job.dir, name));
      job.files.set(asset.id, { name, format: kind.format, hasAudio: asset.hasAudio, bytes });
      job.bytes += bytes;
      job.touched = now();
      return { left: job.plan.assets.length - job.files.size };
    } catch (e) {
      try { rmSync(part, { force: true }); } catch { /* 폴더째 지울 때 */ }
      throw e;
    } finally {
      job.reserved -= max;
      job.saving.delete(n);
    }
  }

  async function render(job) {
    const ctrl = new AbortController();
    job.ctrl = ctrl;
    job.state = 'rendering';
    job.touched = now();
    const started = now();
    try {
      // 「소리 있음」이라고 적힌 영상에 정말 소리가 있는지 — 없으면 그 조각은 소리 없이 굽는다 (없는 소리를 섞으라고 하면 통째로 실패한다)
      const audible = new Set([...job.plan.visuals, ...job.plan.sounds].filter((p) => p.volume > 0).map((p) => p.asset));
      for (const asset of job.plan.assets) {
        const file = job.files.get(asset.id);
        if (asset.kind !== 'video' || !file.hasAudio || !audible.has(asset.id)) continue;
        const r = await run(command, hasAudioArgs(file), { timeoutMs: PROBE_MS, signal: ctrl.signal, cwd: job.dir });
        if (ctrl.signal.aborted) return;
        if (!r || r.code !== 0) file.hasAudio = false;
      }
      if (job.plan.texts.length) writeFileSync(join(job.dir, 'subs.ass'), job.ass.text);
      let fonts = '';
      if (fontsDir) { const rel = relative(job.dir, fontsDir); if (rel && !/^[A-Za-z]:/.test(rel) && !/[:'[\],;]/.test(rel)) fonts = rel; }
      const { args, inputs } = buildRender(job.plan, job.files, { fontsDir: fonts, threads });
      const r = await run(command, args, { timeoutMs: renderMs(job.plan.total), signal: ctrl.signal, cwd: job.dir });
      if (ctrl.signal.aborted || job.state !== 'rendering') return;
      let bytes = 0;
      try { bytes = statSync(join(job.dir, 'out.mp4')).size; } catch { bytes = 0; }
      const ok = r && r.code === 0 && !r.timedOut && !r.spawnError && bytes >= MIN_OUT_BYTES;
      log[ok ? 'info' : 'warn']('edit render', {
        ok, who: job.who, seconds: job.plan.total, inputs, texts: job.plan.texts.length, inBytes: job.bytes, bytes,
        tookMs: now() - started, code: r ? r.code : null, timedOut: !!(r && r.timedOut), spawnError: (r && r.spawnError) || '',
      });
      // 재료는 이제 필요 없다 — 구운 영상만 남긴다
      for (const file of job.files.values()) { try { rmSync(join(job.dir, file.name), { force: true }); } catch { /* 폴더째 지울 때 */ } }
      job.bytes = 0;
      if (ok) { job.state = 'done'; job.outBytes = bytes; } else { job.state = 'failed'; job.why = r && r.timedOut ? 'edit_slow' : 'edit_failed'; }
    } catch (e) {
      if (job.state === 'rendering') { job.state = 'failed'; job.why = 'edit_failed'; }
      log.error('edit render crashed', { name: (e && e.name) || 'error' });
    } finally {
      job.ctrl = null;
      job.touched = now();
    }
  }

  function pump() {
    if (rendering || stopped) return;
    while (queue.length) {
      const job = jobs.get(queue.shift());
      if (!job || job.state !== 'queued') continue;
      rendering = job;
      render(job).finally(() => { rendering = null; pump(); });
      return;
    }
  }

  function start(job) {
    if (job.state !== 'collecting') return { state: job.state };
    if (stopped) throw fail('draining');
    if (paused()) throw fail('paused');
    if (job.saving.size || job.files.size !== job.plan.assets.length) throw badInput(409, TEXT.missing);
    job.state = 'queued';
    job.touched = now();
    queue.push(job.id);
    pump();
    return { state: job.state };
  }

  function status(job) {
    let percent = job.state === 'done' ? 100 : 0;
    if (job.state === 'rendering') {
      try { percent = Math.min(99, readProgress(readFileSync(join(job.dir, 'progress.txt'), 'utf8'), job.plan.total)); } catch { percent = 0; }
    }
    const ahead = job.state === 'queued' ? queue.indexOf(job.id) + (rendering ? 1 : 0) : 0;
    return { state: job.state, percent, ahead, bytes: job.outBytes, error: textOf(job.why), seconds: job.plan.total };
  }

  function file(job) {
    if (job.state === 'failed') throw fail(job.why === 'edit_slow' ? 'edit_slow' : 'edit_failed');
    if (job.state !== 'done') throw badInput(409, TEXT.pending);
    job.touched = now();
    return { path: join(job.dir, 'out.mp4'), bytes: job.outBytes, type: 'video/mp4', name: `edit-${job.id}.mp4` };
  }

  return {
    begin, find, addAsset, start, status, file,
    cancel(job) { drop(job); pump(); return { state: 'gone' }; },
    stop() { stopped = true; clearInterval(timer); for (const job of [...jobs.values()]) drop(job); },
    size: () => jobs.size,
  };
}

/* ---------- 경로 ---------- */
const jobOf = (ctx, call) => ctx.editJobs.find(call.query.get('id'), call.who);

async function begin(ctx, call) {
  const plan = readDoc(await call.readBody(EDIT_LIMITS.docBytes, INPUT.edit_doc_big));
  const job = ctx.editJobs.begin(call.who, plan);
  return {
    body: {
      id: job.id, seconds: plan.total, width: plan.width, height: plan.height,
      need: plan.assets.map((a, n) => ({ n, asset: a.id, name: a.name, kind: a.kind })),
      fonts: job.ass.swaps, maxBytes: EDIT_LIMITS.assetBytes,
    },
  };
}

async function asset(ctx, call) {
  const job = jobOf(ctx, call);
  const raw = String(call.query.get('n') || '');
  const n = /^\d{1,3}$/.test(raw) ? Number(raw) : -1;
  return { body: await ctx.editJobs.addAsset(job, n, (path, max) => call.saveEditBody(path, max, TEXT.big)) };
}

export const editRoutes = {
  'POST /edit/begin': { gate: null, run: begin },
  'POST /edit/asset': { gate: null, run: asset },
  'POST /edit/start': { gate: null, run: async (ctx, call) => ({ body: ctx.editJobs.start(jobOf(ctx, call)) }) },
  'GET /edit/status': { gate: null, run: async (ctx, call) => ({ body: ctx.editJobs.status(jobOf(ctx, call)) }) },
  'GET /edit/file': { gate: null, run: async (ctx, call) => ({ file: ctx.editJobs.file(jobOf(ctx, call)) }) },
  'POST /edit/cancel': { gate: null, run: async (ctx, call) => ({ body: ctx.editJobs.cancel(jobOf(ctx, call)) }) },
};
