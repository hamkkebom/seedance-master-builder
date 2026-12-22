// 요청 하나가 지나는 길 (순서는 바꾸지 않는다):
//   경로 → 출처(Origin) → 경로표(PC 전용 경로는 501) → /health → 통행증 → 계정 정하기 · 준비 상태 → 처리
// 지키는 것
//   · 통행증을 확인하기 전에는 본문을 한 바이트도 읽지 않는다
//   · 401 은 통행증 문제에만 쓴다. /health 는 언제나 200 이다
//   · 본문을 읽지 않고 거절할 때는 답을 먼저 보내고, 들어오는 본문은 저장하지 않고 버린 뒤 연결을 닫는다
//   · 요청이 쓸 Higgsfield 계정은 통행증 확인 직후에 정하고, 그 요청은 끝까지 그 계정으로 간다
//     (공용 통행증 = 팀이 고른 계정 · 사람의 통행증 = 서버의 계정 가운데 X-Maker-Account 로 고른 것)
//   · 모듈 바깥에 상태를 두지 않는다 — createApp() 을 두 번 불러도 서로 영향이 없다
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { accountTag, createAccounts } from './accounts.mjs';
import { createAuth } from './auth.mjs';
import { createCli, createReader } from './cli.mjs';
import { createAudioFetcher, createImageFetcher, createVideoFetcher } from './fetch-image.mjs';
import { createLogger, describeError, guardLog } from './log.mjs';
import { createBase, createLogin } from './login.mjs';
import { AppError, badInput, fail, fixFor, INPUT, textOf } from './messages.mjs';
import { createPrevClipper } from './prev-clip.mjs';
import { createReplay } from './replay.mjs';
import { boardRoutes } from './routes-board.mjs';
import { createEditJobs, editRoutes } from './routes-edit.mjs';
import { videoRoutes } from './routes-video.mjs';
import { createState } from './state.mjs';
import { createUploads, uploadRoutes } from './uploads.mjs';
import { createUsage, kstMonth } from './usage.mjs';
import { createMade } from './made.mjs';
import { createVoiceMerger, voiceRoutes } from './voice.mjs';

// PC 도우미에만 뜻이 있는 경로(짝맞춤 · 계정 더하기 · 빼기 · 다시 로그인) — 통행증을 보기 전에 501 로 답하고 아무것도 띄우지 않는다.
// 계정 고르기(POST /accounts/select)는 서버에 계정이 둘 이상일 때만 있는 경로다 — 하나뿐이면 이것도 501
const LOCAL_ONLY = Object.freeze({
  'POST /pair-confirm': 'local_only_pair',
  'POST /unpair': 'local_only_pair',
  'POST /accounts/add': 'local_only_account',
  'POST /accounts/remove': 'local_only_account',
  'POST /relogin': 'local_only_account',
});
const PASS_PROBLEM = Object.freeze({ missing: 'pass_missing', expired: 'pass_expired', invalid: 'pass_invalid', unsafe: 'auth_unsafe' });
const HEALTH_AUTH = Object.freeze({ ok: 'ok', expired: 'expired', invalid: 'invalid', missing: 'none' });
const LARGE_BODY = 1024 * 1024;   // 이보다 큰 본문은 「큰 본문 자리」가 있어야 받는다
const LARGE_SLOTS = 2;
const ID_HEADER = /^[A-Za-z0-9_-]{8,64}$/;

// 요청한 쪽이 연결을 끊었다 — 답을 보낼 곳이 없다
class ClientGone extends Error {
  constructor() { super('client gone'); this.name = 'ClientGone'; }
}

const headerText = (req, name) => (typeof req.headers[name] === 'string' ? req.headers[name] : '');

const corsHeaders = (origin) => ({
  'Access-Control-Allow-Origin': origin,
  Vary: 'Origin',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-helper-token, x-request-id, x-maker-client, x-maker-account',
  'Access-Control-Expose-Headers': 'retry-after',
  'Access-Control-Max-Age': '600',
});

// 요청 줄의 주소를 직접 가른다 (new URL 에 맡기면 '//relogin' 의 relogin 이 호스트 이름이 된다)
// → { path, query } | null(받지 않는 경로)
function parseTarget(rawUrl) {
  const raw = String(rawUrl || '');
  const cut = raw.indexOf('?');
  const rawPath = cut === -1 ? raw : raw.slice(0, cut);
  if (rawPath.includes('//') || !/^\/[a-z/-]*$/.test(rawPath)) return null;
  return { path: rawPath.replace(/\/+$/, '') || '/', query: new URLSearchParams(cut === -1 ? '' : raw.slice(cut + 1)) };
}

// 아직 다 들어오지 않은 본문이 있는가
function hasUnreadBody(req) {
  if (req.complete) return false;
  return Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'] !== undefined;
}

// 2번부터의 계정이 남기는 로그 줄에는 어느 계정인지(slot)를 붙인다 (1번 계정의 줄은 예전과 같다)
function taggedLog(logger, id) {
  const wrap = (level) => (msg, fields) => logger[level](msg, { slot: id, ...(fields && typeof fields === 'object' ? fields : {}) });
  return { info: wrap('info'), warn: wrap('warn'), error: wrap('error') };
}

// spawnImpl: 시험에서만 넘긴다 (「프로그램을 못 띄웠다」를 흉내 내려고). 운영(main.mjs)은 넘기지 않는다 → 진짜 spawn
// ffmpegRun: 시험에서만 넘긴다 (앞 편 영상을 자르는 프로그램 대신). 안 넘기면 config.ffmpeg 를 진짜로 띄운다
export function createApp({ config, now = Date.now, log, fetchImpl = globalThis.fetch, httpsGet, extraCliEnv = {}, spawnImpl, ffmpegRun }) {
  const logger = guardLog(log || createLogger());
  const t = config.timing;
  const bornAt = performance.now();
  const auth = createAuth({ authUrl: config.authUrl, fetchImpl, now, log: logger, timing: t });
  const state = createState({ dataDir: config.dataDir, now, log: logger, limits: config.limits });
  const usage = createUsage({ dataDir: config.dataDir, now, log: logger });   // 누가 어느 계정으로 무엇을 만들었나
  const made = createMade({ dataDir: config.dataDir, now, log: logger });     // 완성된 것의 목록 (Higgsfield 가 주는 100개보다 오래된 것)
  const base = createBase({ config, state, auth, log: logger });
  const replay = createReplay({ now, ttlMs: t.replayTtlMs, unknownBlockMs: t.unknownBlockMs });
  const fetcher = createImageFetcher({ ...(httpsGet ? { httpsGet } : {}), timeoutMs: t.imageFetchMs });
  // 앞 편 영상 받기 · 끝부분 자르기 (긴 노래 영상을 나눠 만들 때). 전송은 콘티 그림과 같은 것을 바꿔 끼운다
  const videoFetcher = createVideoFetcher({ ...(httpsGet ? { httpsGet } : {}), timeoutMs: t.prevFetchMs });
  const prevClips = createPrevClipper({
    command: config.ffmpeg, fetchVideo: videoFetcher.fetchVideo, timeoutMs: t.ffmpegKillMs, log: logger,
    ...(ffmpegRun ? { run: ffmpegRun } : {}),
  });
  // 목소리 바꾸기: 원본 화면 + 새 목소리를 입혀 보여 준다 (같은 ffmpeg · 같은 받기 규칙, 소리는 audio/* 만)
  const audioFetcher = createAudioFetcher({ ...(httpsGet ? { httpsGet } : {}), timeoutMs: t.prevFetchMs });
  const voiceMerger = createVoiceMerger({
    command: config.ffmpeg, fetchVideo: videoFetcher.fetchVideo, fetchAudio: audioFetcher.fetchAudio, timeoutMs: t.ffmpegKillMs, log: logger,
    usable: () => prevClips.usable(), now, ...(ffmpegRun ? { run: ffmpegRun } : {}),
  });

  // 완성본 굽기: 편집 문서 + 올린 재료 → 영상 한 편 (같은 ffmpeg. Higgsfield 를 쓰지 않는다)
  const editJobs = createEditJobs({
    command: config.ffmpeg, usable: () => prevClips.usable(), log: logger, now, fontsDir: config.editFontsDir || '', paused: () => config.paused,
    ...(ffmpegRun ? { run: ffmpegRun } : {}),
  });

  // 계정마다: 로그인 폴더(hf · hf-2 …) · 프로그램 줄 · 읽기 기억 · 로그인 지킴이
  const specs = [
    { n: 1, id: 'main', account: config.account, workspace: config.workspace, seedSecret: config.seedSecret, issues: [] },
    ...(config.extraAccounts || []),
  ];
  // 번호를 모르는 계정 변수(_1 · _5 · _02 …)는 쓰지 않는다 — 이름만 알린다 (값은 적지 않는다)
  if (config.ignoredVariables && config.ignoredVariables.length) logger.warn('account variables ignored', { variables: [...config.ignoredVariables] });
  const slots = specs.map((spec) => {
    const slotLog = spec.n === 1 ? logger : taggedLog(logger, spec.id);
    const cli = createCli({
      command: config.cli.command, prefixArgs: config.cli.prefixArgs, dataDir: config.dataDir, dirName: spec.n === 1 ? 'hf' : `hf-${spec.n}`,
      now, log: slotLog, concurrency: { create: config.createConcurrency, read: config.readConcurrency }, extraEnv: extraCliEnv, timing: t,
      ...(spawnImpl ? { spawnImpl } : {}),
    });
    let login = null;
    const reader = createReader({
      cli, now, timing: t, log: slotLog,
      onFailure: (kind) => login.noteFailure(kind),
      gate: () => login.gate('read'),   // 줄에서 기다리던 읽기도 띄우기 직전에 다시 확인한다
    });
    login = createLogin({ config, slot: spec, base, cli, auth, reader, now, log: slotLog });
    return { ...spec, hash: accountTag(spec.account), cli, reader, login, ctx: null };
  });
  const accounts = createAccounts({ base, slots, state, replay, log: logger, now, unknownBlockMs: t.unknownBlockMs });

  const uploads = createUploads({ now, log: logger });   // 만들기 전에 먼저 올려 둔 큰 파일

  const stoppers = new Set();   // 끌 때 「지금 끝내라」고 알릴 것들 (읽는 중인 본문 · 응답 기한 · 자리 대기 · 닫기 대기)
  let stopped = false;
  let stopping = null;
  function onStop(fn) {
    if (stopped) { queueMicrotask(fn); return () => {}; }
    stoppers.add(fn);
    return () => stoppers.delete(fn);
  }

  // 경로가 받는 ctx — 계정마다 하나(같은 계정이면 늘 같은 객체). 계정과 상관없는 것(한도 · 같은 요청 표 · 그림 받기)은 함께 쓴다
  const shared = { config, now, log: logger, state, usage, made, replay, fetcher, audioFetcher, prevClips, voiceMerger, uploads, editJobs, onStop, downloads: { active: 0 }, accounts };
  for (const slot of slots) {
    slot.ctx = {
      ...shared, slot, cli: slot.cli, reader: slot.reader, login: slot.login,
      // 작업 기록에 붙이는 계정 꼬리표 — 계정이 하나뿐인 서버는 붙이지 않는다 (state.json 이 예전 모양 그대로)
      jobTag: slots.length > 1 ? slot.hash : '',
      // 작업을 만든 계정의 ctx: undefined = 이 서버로 만든 것이 아님 · null = 만든 계정이 지금 서버에 없다
      ownerCtx: (jobId) => { const owner = accounts.ownerOf(jobId); return owner ? owner.ctx : owner; },
    };
  }
  const allQuiet = () => slots.every((slot) => slot.cli.quiet());
  const queueStats = () => slots.reduce((sum, slot) => {
    const s = slot.cli.stats();
    return { running: sum.running + s.running, waiting: sum.waiting + s.waiting };
  }, { running: 0, waiting: 0 });

  /* ---------- 답 보내기 ---------- */
  // 본문을 읽지 않고 거절: 답은 지금 다 보내고, 연결은 본문이 다 들어오거나 15초가 지난 뒤에 닫는다
  // (바로 닫으면 올리던 쪽은 답을 받기 전에 연결이 끊긴 것으로 본다)
  function sendAndClose(req, res, status, headers, text) {
    res.writeHead(status, { ...headers, Connection: 'close' });
    res.write(text);
    req.resume();   // 저장하지 않고 흘려보낸다
    let closed = false;
    let unregister = () => {};
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      unregister();
      res.end();
      if (!req.complete && req.socket && !req.socket.destroyed) req.socket.destroy();   // 15초가 지나도 올리는 중
    };
    const timer = setTimeout(close, t.rejectLingerMs);
    timer.unref();
    unregister = onStop(close);
    req.once('end', close);
    req.once('close', close);
    req.once('error', close);
  }

  // 파일 하나를 보낸다 (목소리 변경본 mp4). 보내는 중 끊기면 그만둔다
  /* 파일을 먼저 연 뒤에 머리말을 보낸다 — 그 사이 저장소가 지웠으면 잘린 영상 대신 오류로 답한다 (열린 파일은 지워져도 끝까지 읽힌다) */
  function sendFile(req, res, cors, file) {
    if (res.headersSent || res.destroyed) { if (file.done) file.done(); return; }
    const stream = createReadStream(file.path);
    stream.once('error', () => {
      if (!res.headersSent) { const e = fail('voice_merge'); send(req, res, cors, e.status, { error: e.message, code: e.code }); }
      else if (!res.destroyed) res.destroy();
    });
    stream.once('open', () => {
      if (res.headersSent || res.destroyed) { stream.destroy(); return; }
      res.writeHead(200, {
        'Content-Type': file.type, 'Content-Length': String(file.bytes), 'Cache-Control': 'no-store', ...cors,
        'Content-Disposition': `inline; filename="${String(file.name).replace(/[^\w.-]/g, '_')}"`,
      });
      stream.pipe(res);
    });
    res.on('close', () => { stream.destroy(); if (file.done) file.done(); });
  }

  function send(req, res, cors, status, body, { retryAfter = 0, onFinish } = {}) {
    if (res.headersSent || res.destroyed) return;   // 받는 쪽이 이미 끊었다 (onFinish 는 부르지 않는다 = 전해지지 않음)
    const text = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors,
      ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
      'Content-Length': Buffer.byteLength(text),
    };
    if (hasUnreadBody(req)) { sendAndClose(req, res, status, headers, text); return; }
    if (onFinish) res.once('finish', onFinish);
    res.writeHead(status, headers);
    res.end(text);
  }

  /* ---------- 본문 읽기 ---------- */
  const bodySlots = { free: LARGE_SLOTS, waiters: [] };   // 큰 본문 자리 (계정 자리 slots 와 다르다)

  // 완성본 굽기의 재료 올리기는 자리를 따로 쓴다 — 수백 MB 를 몇 분씩 올려도 사진 붙인 만들기 요청이 밀리지 않게
  const editSlots = { free: 1, waiters: [] };

  function acquireSlot(pool = bodySlots) {
    return new Promise((resolve, reject) => {
      if (pool.free > 0) { pool.free -= 1; resolve(); return; }
      const waiter = { resolve, reject, timer: null, unregister: () => {} };
      const leave = (error) => {
        const at = pool.waiters.indexOf(waiter);
        if (at === -1) return;
        pool.waiters.splice(at, 1);
        clearTimeout(waiter.timer);
        waiter.unregister();
        reject(error);
      };
      waiter.timer = setTimeout(() => leave(fail('busy')), t.largeBodyWaitMs);
      waiter.timer.unref();
      waiter.unregister = onStop(() => leave(fail('draining')));
      pool.waiters.push(waiter);
    });
  }

  function releaseSlot(pool = bodySlots) {
    const next = pool.waiters.shift();
    if (!next) { pool.free += 1; return; }
    clearTimeout(next.timer);
    next.unregister();
    next.resolve();
  }

  // 본문 전체를 Buffer 로. 길이를 알면 그 크기 하나만 잡는다. 큰 본문은 자리를 얻은 뒤에야 받는다
  function readBody(req, call, max, tooBigText) {
    const header = req.headers['content-length'];
    const declared = header === undefined ? null : Number(header);
    if (declared !== null && declared > max) return Promise.reject(badInput(413, tooBigText));   // 읽지 않고 거절
    // 통행증 확인을 기다리는 사이에 이미 떠난 손님: 'close' 는 벌써 지나가 다시 오지 않는다 → 큰 본문 자리를 잡으면
    // 본문이 멈춘 기한까지 자리를 붙든다. 아무것도 잡지 않고 바로 끝낸다
    if (req.destroyed) return Promise.reject(new ClientGone());
    const known = declared !== null && Number.isInteger(declared) && declared >= 0;
    return new Promise((resolve, reject) => {
      let buffer = null;
      const parts = [];
      let size = 0, done = false, waitingSlot = false;
      let idleTimer = null;
      let unregister = () => {};

      const finish = (error, value) => {
        if (done) return;
        done = true;
        clearTimeout(idleTimer);
        clearTimeout(totalTimer);
        unregister();
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('close', onGone);
        req.off('error', onGone);
        if (error) { buffer = null; parts.length = 0; reject(error); } else resolve(value);
      };
      const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => finish(fail('slow_upload')), t.bodyIdleMs);
        idleTimer.unref();
      };
      const takeSlot = (then) => {
        waitingSlot = true;
        clearTimeout(idleTimer);   // 자리를 기다리는 동안은 우리가 읽지 않는 것이다
        acquireSlot().then(() => {
          waitingSlot = false;
          if (done) { releaseSlot(); return; }   // 기다리는 사이 끝났다 (끊김 · 기한)
          call.slot = true;
          then();
        }, (e) => finish(e));
      };
      function onData(chunk) {
        if (size + chunk.length > max) { finish(badInput(413, tooBigText)); return; }
        if (buffer) {
          if (size + chunk.length > buffer.length) { finish(badInput(413, tooBigText)); return; }
          chunk.copy(buffer, size);
        } else parts.push(chunk);
        size += chunk.length;
        armIdle();
        if (!known && !call.slot && !waitingSlot && size > LARGE_BODY) {   // 길이를 몰랐는데 커졌다 → 자리를 얻을 때까지 멈춘다
          req.pause();
          takeSlot(() => { armIdle(); req.resume(); });
        }
      }
      function onEnd() {
        if (!size) { finish(badInput(400, INPUT.bad_json)); return; }   // 빈 본문
        finish(null, buffer ? buffer.subarray(0, size) : Buffer.concat(parts, size));
      }
      function onGone() { finish(new ClientGone()); }
      const begin = () => {
        if (known) buffer = Buffer.allocUnsafe(declared);
        armIdle();
        req.on('data', onData);
        req.on('end', onEnd);
      };

      // 본문 전체는 요청이 시작된 때부터 285초 안에 (프록시가 5분에 끊기 전에 우리가 먼저 답한다)
      const left = Math.max(0, t.bodyDeadlineMs - (performance.now() - call.startedAt));
      const totalTimer = setTimeout(() => finish(fail('slow_upload')), left);
      totalTimer.unref();
      unregister = onStop(() => finish(fail('draining')));
      req.on('close', onGone);
      req.on('error', onGone);
      if (known && declared > LARGE_BODY) takeSlot(begin); else begin();
    });
  }

  // 본문을 메모리에 쌓지 않고 파일로 받는다 (먼저 올리기 · 완성본 굽기의 재료). 기한 · 끊김 · 크기 규칙은 readBody 와 같다
  // pool: 이 자리를 얻은 뒤에야 받는다 — 굽기 재료는 editSlots (수백 MB 를 몇 분씩 올려도 사진 붙인 만들기 요청이 밀리지 않게).
  //   자리를 기다리는 동안은 멈춘 기한을 재지 않는다 (우리가 읽지 않는 것이다). 전체 기한 · 끄기 · 끊김은 그대로
  // failCode: 파일에 적지 못했을 때의 답 (먼저 올리기 busy · 굽기 edit_failed). 실패하면 적던 파일은 부르는 쪽이 지운다
  function saveBody(req, call, file, max, tooBigText, { pool = null, failCode = 'busy' } = {}) {
    if (call.bodyBytes > max) return Promise.reject(badInput(413, tooBigText));   // 읽지 않고 거절
    if (req.destroyed) return Promise.reject(new ClientGone());
    return new Promise((resolve, reject) => {
      let out = null, size = 0, done = false, idle = null;
      let unregister = () => {};
      const finish = (error) => {
        if (done) return;
        done = true;
        clearTimeout(idle);
        clearTimeout(total);
        unregister();
        req.off('data', onData); req.off('end', onEnd); req.off('close', onGone); req.off('error', onGone);
        if (!error) { resolve(size); return; }
        if (!out) { reject(error); return; }   // 자리를 기다리다 끝났다 — 연 파일이 없다
        out.once('close', () => reject(error));   // 파일을 놓은 뒤에 — 부른 쪽이 폴더를 지운다
        out.destroy();
      };
      const arm = () => { clearTimeout(idle); idle = setTimeout(() => finish(fail('slow_upload')), t.bodyIdleMs); idle.unref(); };
      function onData(chunk) {
        size += chunk.length;
        if (size > max) { finish(badInput(413, tooBigText)); return; }
        arm();
        if (!out.write(chunk)) { req.pause(); out.once('drain', () => { if (!done) req.resume(); }); }
      }
      function onEnd() { if (!size) finish(badInput(400, INPUT.bad_value)); else out.end(() => finish(null)); }
      function onGone() { if (!req.complete) finish(new ClientGone()); }
      const total = setTimeout(() => finish(fail('slow_upload')), Math.max(0, t.bodyDeadlineMs - (performance.now() - call.startedAt)));
      total.unref();
      unregister = onStop(() => finish(fail('draining')));
      req.on('close', onGone); req.on('error', onGone);
      const begin = () => {
        out = createWriteStream(file, { flags: 'wx', mode: 0o600 });
        out.on('error', (e) => { logger.error('upload not saved', describeError(e)); finish(fail(failCode)); });
        req.on('data', onData); req.on('end', onEnd);
        arm();
      };
      if (!pool) { begin(); return; }
      acquireSlot(pool).then(() => {
        if (done) { releaseSlot(pool); return; }   // 자리를 기다리는 사이 끝났다 (끊김 · 기한 · 끄기)
        call.savePool = pool;                      // 답을 보낸 뒤 releaseBody 가 놓는다
        begin();
      }, (e) => finish(e));
    });
  }

  /* ---------- /health · /diag ---------- */
  // version 은 6 으로 둔다 — 7 이면 메이커가 PC 도우미의 계정 더하기 화면을 켠다. 계정이 둘 이상이면 features 에 'accounts'
  const HEALTH_BASE = Object.freeze({ ok: true, app: 'seedance-hf-helper', server: true, version: 6 });
  const FEATURES = Object.freeze(['video', 'board', 'board-ref', 'song-ref']);   // song-ref = 영상에 노래 조각(WAV)을 붙일 수 있다 (서버에만)
  // happy-wan = Happy Wan 모델을 받는다 (예전 서버는 모르는 모델을 Seedance 로 만들었다 — 메이커는 이 표시가 있을 때만 고르게 한다)
  // prev-ref = 앞 편 영상의 끝부분을 참조 영상으로 이어 받을 수 있다 (서버에만 — 켤 때 자르는 프로그램이 실행될 때만)
  // prev-extend = Muse 의 공식 이어 만들기(--mode=video_extend)를 안다 — prev: { job, extend: true }. 메이커는 이 표시가 있을 때만 보낸다
  // voice = 만든 영상의 목소리를 바꿀 수 있다 (서버에만 — 같은 프로그램이 실행될 때만)
  // edit-render = 「✂ 편집」 탭의 편집 문서를 완성본으로 구울 수 있다 (서버에만 — 같은 프로그램이 실행될 때만)
  // user-accounts = 사람별 통행증(mk2)을 알고, credits = 배정 없이 크레딧으로만 허용한다 (중계 함수의 allAccounts · extraCredits 를 안다)
  // muse-video = Muse Video 2 모델을 받는다 (해상도 · 소리 켜기 인자 없이 · 참조 사진 20장 · 참고 영상 5개 · 참고 소리 5개 · 프롬프트 32,000자)
  // kling-video = Kling 4.5 Preview 모델을 받는다 (480p · 1080p · 소리 켜기 인자 없이 · 참조 사진 10장 · 영상과 소리 재료 없음 · 프롬프트 32,000자)
  // ref-all = 참고 영상 · 참고 소리를 네 모델이 모두 받는다 (예전 서버는 Happy Wan · Muse 만 — 메이커는 이 표시가 없으면 Seedance · MAGI-2 로는 보내지 않는다)
  const features = () => [...FEATURES, 'user-accounts', 'credits', 'happy-wan', 'ref-video', 'upload', 'ref-audio', 'board-quality', 'muse-video', 'ref-all', 'kling-video', ...(prevClips.usable() ? ['prev-ref', 'prev-extend', 'voice', 'voice-samples', 'edit-render'] : []), ...(accounts.multi() ? ['accounts'] : [])];

  // 언제나 200 으로 답할 내용. 통행증 확인은 한 번(최대 4.5초)까지만 기다린다. 준비 상태는 지금 고른 계정의 것이다
  // (사람의 통행증이면 그 사람이 고른 계정의 것)
  async function health(token, ip, wanted) {
    let seen = 'none', exp = 0, picked = null;
    if (token) {
      const pass = await auth.check(token, ip);
      seen = HEALTH_AUTH[pass.state] || 'unavailable';
      exp = pass.exp || 0;
      if (pass.user) picked = accounts.pick(pass.user, wanted, false);
    }
    const problems = picked && picked.code ? [picked.code] : (picked ? picked.slot : accounts.active()).login.problems('create');
    return {
      ...HEALTH_BASE, features: features(),
      cli: base.cliFound(), ready: problems.length === 0, notice: problems.length ? textOf(problems[0]) : '', problems,
      paired: seen === 'ok', auth: seen, ...(seen === 'ok' ? { expiresAt: exp } : {}), serverTime: now(),
    };
  }
  const brokenHealth = () => ({
    ...HEALTH_BASE, features: [...FEATURES], cli: false, ready: false, notice: textOf('internal'), problems: ['internal'],
    paired: false, auth: 'unavailable', serverTime: now(),
  });

  // 관리자용 진단 — 비밀 값 · 이메일 전체 · 프롬프트 · 환경 변수 값은 넣지 않는다. 위쪽은 지금 고른 계정의 것이다
  function diag() {
    const slot = accounts.active();
    const info = slot.login.diag();
    const issuer = auth.status();
    const ignored = config.ignoredVariables || [];
    return {
      phase: accounts.phase(),
      problems: slot.login.problems('create').map((code) => ({ code, message: textOf(code), fix: fixFor(code, slot.n) })),
      cli: info.cli, volume: info.volume, login: info.login,
      ...(info.workspaces ? { workspaces: info.workspaces } : {}),
      auth: { selfTest: issuer.selfTest, lastIssuerOkAt: issuer.lastIssuerOkAt },
      limits: { ...config.limits }, usage: state.usage(), queue: queueStats(), paused: config.paused,
      uptimeSec: Math.round((performance.now() - bornAt) / 1000), node: process.version,
      seed: info.seed, configIssues: [...(config.configIssues || [])],   // 변수 「이름」만
      ...(accounts.multi() ? { active: slot.id, accounts: accounts.diagAccounts() } : {}),
      ...(ignored.length ? { ignoredVariables: [...ignored] } : {}),   // 번호를 모르는 계정 변수 (쓰지 않는다)
    };
  }

  // 계정 고르기: { id } 하나만 받는다
  async function selectAccount(ctx, call) {
    const raw = await call.readBody(4096, INPUT.bad_json);
    let b;
    try { b = JSON.parse(raw.toString('utf8')); } catch { throw badInput(400, INPUT.bad_json); }
    const id = b && typeof b === 'object' && !Array.isArray(b) && typeof b.id === 'string' ? b.id : '';
    return { body: call.user ? ctx.accounts.selectFor(call.user, id) : ctx.accounts.select(id, call.who) };
  }

  async function usageReport(ctx, call) {
    const asked = String(call.query.get('month') || '');
    const report = usage.report(/^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : kstMonth(now()));
    if (!report) throw fail('usage_failed');
    return { body: report };
  }

  const routes = {
    ...videoRoutes, ...boardRoutes, ...editRoutes, ...voiceRoutes, ...uploadRoutes,   // 목소리 바꾸기는 GET /list 도 맡는다 (영상 목록 + 목소리 변경본)
    'POST /accounts/select': { gate: 'select', run: selectAccount },
    'GET /diag': { gate: null, admin: 'person', run: async () => ({ body: diag() }) },
    // 관리자 화면 (사람의 통행증이고 관리자일 때만)
    'GET /admin/accounts': { gate: 'accounts', admin: 'only', run: async () => ({ body: await accounts.listAll() }) },
    'GET /admin/usage': { gate: 'accounts', admin: 'only', run: usageReport },
  };
  // 경로의 문: read · create = 그 요청의 계정 / accounts · select = 계정을 고르는 화면 (모두에 걸린 문제로만 막는다)
  function gateOf(kind, slot) {
    if (!kind) return null;
    if (kind === 'accounts') return accounts.listGate();
    if (kind === 'select') return accounts.selectGate();
    // 콘티 그림: 그 콘티를 만든 계정의 문으로 본다(경로 안에서). 여기서는 모두에 걸린 문제만 — 계정이 하나면 예전처럼 그 계정의 문
    if (kind === 'owner-read') return accounts.multi() ? accounts.listGate() : slot.login.gate('read');
    return slot.login.gate(kind);
  }

  /* ---------- 요청 하나 ---------- */
  function makeCall(req, target, pass, token, startedAt) {
    const client = headerText(req, 'x-maker-client');
    const requestId = headerText(req, 'x-request-id');
    const rid = headerText(req, 'x-railway-request-id');
    const call = {
      query: target.query,
      who: pass.who,
      user: pass.user || null,        // 사람의 통행증일 때만 { id, login, admin, accounts, dailyCredits, monthlyCredits }
      recheck: () => auth.recheck(token),  // 만들기를 띄우기 직전에 크레딧 · 중지를 한 번 더 묻는다
      wantedAccount: headerText(req, 'x-maker-account'),
      canUse: (slot) => !pass.user || accounts.canUse(pass.user, slot),
      clientTag: ID_HEADER.test(client) ? createHash('sha256').update(client).digest('hex').slice(0, 8) : '',   // 값 그대로는 두지 않는다
      requestId: ID_HEADER.test(requestId) ? requestId : '',
      rid: /^[A-Za-z0-9_-]{1,80}$/.test(rid) ? rid : '',
      startedAt,
      slot: false,
      savePool: null,
      bodyBytes: Number(req.headers['content-length']) || 0,
      readBody: (max, tooBigText) => readBody(req, call, max, tooBigText),
      saveBody: (file, max, tooBigText) => saveBody(req, call, file, max, tooBigText),
      saveEditBody: (file, max, tooBigText) => saveBody(req, call, file, max, tooBigText, { pool: editSlots, failCode: 'edit_failed' }),   // 완성본 굽기의 재료
      releaseBody() {
        if (call.slot) { call.slot = false; releaseSlot(); }
        if (call.savePool) { const pool = call.savePool; call.savePool = null; releaseSlot(pool); }
      },
    };
    return call;
  }

  async function handle(req, res) {
    const startedAt = performance.now();
    const origin = headerText(req, 'origin');
    const allowed = origin !== '' && config.allowedOrigins.includes(origin);   // 글자 그대로 같을 때만
    const cors = allowed ? corsHeaders(origin) : {};
    const refuse = (error) => send(req, res, cors, error.status, { error: error.message, code: error.code }, { retryAfter: error.retryAfter });

    // 1. 경로
    const target = parseTarget(req.url);
    if (!target) { refuse(fail('not_found')); return; }
    const name = `${req.method} ${target.path}`;
    const isHealth = name === 'GET /health';
    // 2. 출처 — 플랫폼의 상태 확인(Origin 없는 GET /health)만 예외
    if (!allowed && !(isHealth && origin === '')) { refuse(fail('origin')); return; }
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Cache-Control': 'no-store' }); res.end(); return; }
    // 3. 경로표
    const localOnly = LOCAL_ONLY[name] || (name === 'POST /accounts/select' && !accounts.multi() ? 'local_only_account' : '');
    if (localOnly) { refuse(fail(localOnly)); return; }
    const route = routes[name];
    if (!isHealth && !route) { refuse(fail('not_found')); return; }

    const token = headerText(req, 'x-helper-token');
    const ip = headerText(req, 'x-real-ip') || (req.socket && req.socket.remoteAddress) || '';
    // 4. /health — 무슨 일이 있어도 200
    if (isHealth) {
      let body;
      try { body = await health(token, ip, headerText(req, 'x-maker-account')); } catch (e) {
        logger.error('health failed', describeError(e));
        body = brokenHealth();
      }
      send(req, res, cors, 200, body);
      return;
    }

    let call = null;
    try {
      // 5. 통행증 (머리말만 본다)
      let pass = await auth.check(token, ip);
      if (pass.state !== 'ok') {
        const code = PASS_PROBLEM[pass.state] || (config.authUrl ? 'auth_unavailable' : 'config');   // 확인할 주소가 없으면 설정 문제다
        refuse(fail(code));
        return;
      }
      // 크레딧이 없으면 만들지 못하지만, 전에 만든 사람은 만든 것을 계속 본다 (추가 크레딧은 매달 1일에 사라진다). 만든 적 없는 사람에게는 열지 않는다
      // 정해 준 계정이 있는 사람은 볼 때도 그 계정만
      if (pass.user && !pass.user.allAccounts && !pass.user.accounts.length && route.gate !== 'create' && usage.has(pass.user.id)) {
        const only = pass.user.onlyAccounts;
        pass = { ...pass, user: Object.freeze({ ...pass.user, ...(only.length ? { accounts: only } : { allAccounts: true }) }) };
      }
      // 6. 이 요청이 쓸 계정 — 지금 이 순간 팀이 고른 계정. 이 요청은 끝까지 이 계정으로 간다
      // 사람의 통행증이면 그 사람이 고른 것 — 크레딧이 없거나 없는 계정이면 여기서 끝난다 (본문도 읽지 않는다)
      let slot = accounts.active();
      if (route.admin && !(pass.user ? pass.user.admin : route.admin === 'person')) { refuse(fail('admin_only')); return; }
      if (pass.user && !route.admin && route.gate !== 'accounts' && route.gate !== 'select') {
        const picked = accounts.pick(pass.user, headerText(req, 'x-maker-account'), route.gate === 'create');
        if (picked.code) { refuse(fail(picked.code)); return; }
        slot = picked.slot;
      }
      // 7. 준비 상태
      const blocked = gateOf(route.gate, slot);
      if (blocked) { refuse(fail(blocked)); return; }
      // 8. 처리
      call = makeCall(req, target, pass, token, startedAt);
      const out = await route.run(slot.ctx, call);
      if (out.file) { sendFile(req, res, cors, out.file); return; }
      send(req, res, cors, out.status || 200, out.body, { onFinish: out.onFinish });
    } catch (e) {
      if (e instanceof ClientGone) return;
      if (e instanceof AppError) { refuse(e); return; }
      logger.error('request failed', { route: name, ...describeError(e) });
      refuse(fail('internal'));
    } finally {
      if (call) call.releaseBody();
    }
  }

  function handler(req, res) {
    handle(req, res).catch((e) => {
      logger.error('response failed', describeError(e));
      if (!res.destroyed) res.destroy();
    });
  }

  /* ---------- 끄기 ---------- */
  async function shutdown(drainMs) {
    base.drain();   // 이제부터 만들기는 받지 않는다 (모든 계정)
    let timer = null;
    let timedOut = false;
    const timeUp = new Promise((resolve) => {
      timer = setTimeout(() => { timedOut = true; resolve(); }, Math.max(0, drainMs));
      timer.unref();
    });
    for (;;) {
      await Promise.race([Promise.all(slots.map((slot) => slot.cli.idle())), timeUp]);   // 모든 계정의 돌고 있는 프로그램이 끝나기를 기다린다
      // 한 박자 쉰다: 방금 끝난 프로그램의 답이 먼저 나가게 (바로 끊으면 다 만들어진 영상에 「확인 못 함(504)」으로 답하게 된다),
      // 그리고 그 답을 받은 쪽이 이어서 띄우는 프로그램(켜기 · 로그인 확인의 다음 단계)이 있는지 보게
      await new Promise((resolve) => { setImmediate(resolve); });
      if (timedOut || allQuiet()) break;   // 이어서 뜬 것이 있으면 그것도 기다린다 — 토큰을 받아 저장하는 중일 수 있다
    }
    clearTimeout(timer);
    stopped = true;
    for (const fn of [...stoppers]) {
      try { fn(); } catch (e) { logger.error('stop hook failed', describeError(e)); }
    }
    stoppers.clear();
    for (const slot of slots) slot.reader.stop();
    fetcher.stop();
    videoFetcher.stop();
    audioFetcher.stop();
    prevClips.stop();
    voiceMerger.stop();
    editJobs.stop();
    uploads.stop();
    accounts.stop();
    for (const slot of slots) slot.cli.stop();
  }

  function stop({ drainMs } = {}) {
    if (!stopping) stopping = shutdown(drainMs === undefined ? config.drainSeconds * 1000 : drainMs);
    return stopping;
  }

  // internals 의 cli · login · reader 는 1번 계정의 것이다 (계정이 하나인 서버의 시험이 예전처럼 쓴다)
  return {
    handler,
    // 켜기: 로그인 확인과 함께 자르는 프로그램이 실행되는지 한 번 본다 (안 돼도 서버는 그대로 켠다)
    start: async () => { const [booted] = await Promise.all([accounts.start(), prevClips.probe()]); return booted; },
    stop,
    phase: () => accounts.phase(),
    internals: { auth, state, cli: slots[0].cli, login: slots[0].login, replay, reader: slots[0].reader, accounts, base },
  };
}
