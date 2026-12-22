// 앞 편 영상의 끝 N초 → 다음 편의 참조 영상(--video-references). 긴 노래 영상을 30초씩 나눠 만들 때 편끼리 이어지게 한다.
//   · 받기: fetch-image.mjs 의 영상 받기 (https · 안쪽 주소 금지 · 넘기기 두 번 · 전체 75초 · 400MB)
//   · 자르기: ffmpeg 로 끝 N초를 다시 인코딩한다. 그대로 복사(-c copy)하면 키프레임에 맞춰 잘려 30초를 넘을 수 있다 (참조 영상은 2~30초)
//   · 파일은 사진과 같은 임시 폴더 규칙(seedance-server-…)을 따른다 → 갑자기 꺼져 남은 것은 다음에 켤 때 지운다.
//     받은 원본은 자른 즉시 지우고, 자른 영상은 사진 · 노래와 함께(saved.cleanup) 지운다
//   · 프로그램은 셸 없이 인자 배열로 띄우고, 기한이 지나면 죽인다. 넘기는 환경 변수는 Higgsfield 프로그램과 같은 몇 가지뿐이다
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PASS_ENV, PASS_ENV_WINDOWS } from './cli.mjs';
import { FetchError } from './fetch-image.mjs';
import { mp4SecondsFile, removeFolder, TMP_PREFIX } from './images.mjs';
import { fail } from './messages.mjs';

export const PREV_SECONDS = 15;          // 앞 편에서 가져오는 길이(초)의 기본값 — 시험해 보니 15초면 같은 거리 · 옷이 이어졌다
export const PREV_SECONDS_RANGE = Object.freeze([2, 30]);   // 참조 영상이 받는 길이
const MIN_CLIP_BYTES = 1024;             // 이보다 작으면 잘라 낸 영상이 아니다
const MAX_ACTIVE = 2;                    // 한 번에 받고 자르는 수 (자르기는 CPU 를 많이 쓴다)
const PROBE_MS = 10_000;

// 끝 N초만, 소리는 빼고(노래는 따로 붙인다), 어디서나 열리는 H.264 로. ultrafast: 1080×1920 15초를 2코어로 약 11초 (veryfast 는 36초 —
// 둘을 함께 자르면 기한 60초에 걸릴 수 있다). 화질은 crf 23 에서 눈으로 차이가 없었다 (2026-12-05, MAGI-2 결과로 비교)
// 받은 파일만 읽는다(-protocol_whitelist file) — 받은 것이 재생 목록이어도 그 안의 다른 주소를 따라가지 않게
export const tailArgs = (input, output, seconds) => [
  '-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file', '-sseof', `-${seconds}`, '-i', input, '-t', String(seconds),
  '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output,
];

// 이어 만들기(Muse --mode=video_extend)의 앞 편: 전체를 소리까지 그대로 보낸다. 공식 한도보다 길 때만 줄이고, 그때는 끝을 남긴다
// (Meta 가이드 8장 「Send all of the previous video … Shorten it only when it is longer than the API allows; then keep its end」)
export const EXTEND_RANGE = Object.freeze([4, 30]);   // 이어 만들 영상의 길이(초) — Higgsfield 모델 표 (muse_video_2_0, 2026-12-22 확인)
export const extendArgs = (input, output) => tailArgs(input, output, EXTEND_RANGE[1]).flatMap((arg) => (arg === '-an' ? ['-c:a', 'aac', '-b:a', '192k'] : [arg]));

// 프로그램 하나를 띄우고 끝날 때까지. 언제나 resolve 한다: { code, signal, timedOut, spawnError? }
// signal(AbortSignal)이 오면 죽인다 (서버가 꺼질 때). cwd = 띄울 폴더 (완성본 굽기가 쓴다 — 파일 이름을 그 폴더 기준으로 넘긴다)
export function runProgram(command, args, { timeoutMs, signal, cwd } = {}) {
  return new Promise((resolve) => {
    const env = {};
    for (const name of process.platform === 'win32' ? [...PASS_ENV, ...PASS_ENV_WINDOWS] : PASS_ENV) {
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
    let child;
    try {
      child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], env, ...(cwd ? { cwd } : {}) });
    } catch (e) {
      resolve({ code: -1, signal: null, timedOut: false, spawnError: String(e.code || e.name || 'spawn') });
      return;
    }
    let done = false, timedOut = false;
    const kill = () => { try { child.kill('SIGKILL'); } catch { /* 이미 끝났다 */ } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    timer.unref();
    const finish = (fields) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', kill);
      resolve({ code: -1, signal: null, timedOut, ...fields });
    };
    if (signal) { if (signal.aborted) kill(); else signal.addEventListener('abort', kill, { once: true }); }
    child.on('error', (e) => { if (!child.pid) finish({ spawnError: String(e.code || e.name || 'spawn') }); });   // 뜨지도 못했다
    child.on('close', (code, sig) => finish({ code: code === null ? -1 : code, signal: sig || null }));
  });
}

// command = ffmpeg 자리('' 면 쓰지 않는다). fetchVideo(url, file) = 영상 받기. run = 프로그램 띄우기 (시험이 바꿔 끼운다)
export function createPrevClipper({ command, fetchVideo, run = runProgram, timeoutMs = 60_000, log, maxActive = MAX_ACTIVE }) {
  let usable = false;
  let probing = null;
  let active = 0;
  const running = new Set();   // 자르는 중인 것 (서버가 꺼질 때 죽인다)

  // 켤 때 한 번: 실제로 실행되는가 (-version). 안 되면 앞 편 영상은 받지 않는다 — 서버는 그대로 켠다
  function probe() {
    if (!probing) {
      probing = (command ? Promise.resolve().then(() => run(command, ['-version'], { timeoutMs: PROBE_MS })) : Promise.resolve(null))
        .then((r) => !!r && r.code === 0 && !r.timedOut && !r.spawnError, () => false)
        .then((ok) => {
          usable = ok;
          if (command && !ok) log.warn('ffmpeg not usable', { reason: 'probe failed' });
          return ok;
        });
    }
    return probing;
  }

  // 앞 편 영상(url)의 끝 seconds 초 → { path, cleanup }. 실패하면 목록의 오류를 던지고 만든 파일은 모두 지운다.
  // abandoned() 가 참이면(답할 기한이 지났다) 받은 뒤 자르지 않고 그만둔다
  // whole: 이어 만들기 — 끝만 자르지 않고 전체를 소리까지. 한도 안이면 받은 파일 그대로 (다시 인코딩하지 않는다)
  // timeoutMs: 이 한 번만 자르는 시간을 달리 줄 때 (목소리 바꾸기 — 영상 전체를 다시 인코딩한다)
  async function make(url, seconds, { abandoned = () => false, timeoutMs: cutMs = timeoutMs, whole = false } = {}) {
    if (!usable) throw fail('prev_unsupported');
    if (active >= maxActive) throw fail('busy');
    let dir;
    try { dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`)); } catch (e) {
      // 임시 폴더를 못 만들었다 (디스크 · 열린 파일 수) — 자리를 잡기 전이라 셀 것이 없다. 접수 전이니 「잘라 내지 못했어요」로 답한다
      log.warn('prev clip not cut', { reason: 'tmpdir', code: String((e && e.code) || '') });
      throw fail('prev_cut');
    }
    active += 1;
    let gone = false;
    const cleanup = () => { if (!gone) gone = removeFolder(dir); return gone; };
    const source = join(dir, 'prev-source.mp4');
    const clip = join(dir, 'prev-tail.mp4');
    const ctrl = new AbortController();
    try {
      try { await fetchVideo(url, source); } catch (e) {
        if (!(e instanceof FetchError)) throw e;
        log.warn('prev video not fetched', { reason: e.kind });
        throw fail('prev_fetch');
      }
      if (abandoned()) throw fail('busy');
      if (whole) {
        const length = mp4SecondsFile(source);   // 못 읽으면 null → 아래에서 다시 인코딩한다
        if (length !== null && length >= EXTEND_RANGE[0] && length <= EXTEND_RANGE[1] + 0.05) return { path: source, cleanup };
      }
      running.add(ctrl);
      // 자르는 중에 답할 기한이 지나면(요청을 버렸다) 바로 죽인다 — 남은 자리 둘 중 하나를 쓸데없이 붙잡지 않게
      const watch = setInterval(() => { if (abandoned()) ctrl.abort(); }, 1000);
      watch.unref();
      let r;
      try { r = await run(command, whole ? extendArgs(source, clip) : tailArgs(source, clip, seconds), { timeoutMs: cutMs, signal: ctrl.signal }); } finally { clearInterval(watch); running.delete(ctrl); }
      if (abandoned()) throw fail('busy');
      try { rmSync(source, { force: true }); } catch { /* 폴더째 지울 때 다시 지운다 */ }   // 큰 원본은 자른 즉시 지운다
      let bytes = 0;
      try { bytes = statSync(clip).size; } catch { bytes = 0; }
      if (!r || r.code !== 0 || r.timedOut || r.spawnError || bytes < MIN_CLIP_BYTES) {
        log.warn('prev clip not cut', { code: r ? r.code : null, signal: r ? r.signal : null, timedOut: !!(r && r.timedOut), spawnError: (r && r.spawnError) || '', bytes });
        throw fail('prev_cut');
      }
      return { path: clip, cleanup };
    } catch (e) {
      cleanup();
      throw e;
    } finally {
      active -= 1;
    }
  }

  return {
    probe, make,
    usable: () => usable,
    stop() { for (const ctrl of running) ctrl.abort(); },
  };
}
