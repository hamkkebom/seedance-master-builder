// 큰 파일 먼저 올리기 — POST /upload?kind=image|video|audio (본문 = 파일 그대로) → { id }.
// 만들기 요청(JSON)에 base64 로 담으면 영상 200MB · 사진 50장은 요청 하나에 들어가지 못한다. 파일을 하나씩 디스크에 받아 두고,
// 만들기 요청은 { upload: id } 로 가리킨다.
//   · 한도는 모델의 공식 한도 그대로다 (Happy Wan API: 사진 30MB · 영상 200MB · 소리 15MB, 영상 · 소리는 한 개 2~45초)
//   · 올린 사람만 쓸 수 있고, 30분 안 쓰면 지운다. 사진과 같은 임시 폴더 규칙(seedance-server-…)이라 갑자기 꺼져 남은 것은 켤 때 지운다
//   · 메모리에 쌓지 않고 바로 디스크에 쓴다
import { randomUUID } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readSync, renameSync, statfsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { looksLike, MAX_IMAGE_BYTES, MAX_REF_VIDEO_BYTES, MAX_SONG_BYTES, mp4SecondsFile, REF_VIDEO_SECONDS, removeFolder, TMP_PREFIX, wavInfoFile } from './images.mjs';
import { badInput, fail, INPUT } from './messages.mjs';

const KEEP_MS = 30 * 60_000;
const PERSON_MAX = 5 * 1024 * 1024 * 1024;   // 한 사람이 올려 둔 것 — 넘으면 그 사람의 오래된 것부터 지운다 (한 번에 붙일 수 있는 가장 많은 것 = 영상 10 × 200MB + 사진 50 × 30MB + 소리 10 × 15MB 보다 크게)
const DISK_SPARE = 512 * 1024 * 1024;   // 디스크에 늘 남겨 둘 자리 (영상 자르기 · 입히기가 쓴다)
export const UPLOAD_MAX = Object.freeze({ image: MAX_IMAGE_BYTES, video: MAX_REF_VIDEO_BYTES, audio: MAX_SONG_BYTES });
const TOO_BIG = { image: INPUT.photo_size, video: INPUT.ref_video_size, audio: INPUT.ref_audio_size };

function headOf(file, size = 16) {
  const fd = openSync(file, 'r');
  try { const buf = Buffer.alloc(size); const n = readSync(fd, buf, 0, size, 0); return buf.subarray(0, n); } finally { closeSync(fd); }
}

// 받은 파일이 무엇인지 앞머리로 본다 (이름 · 선언된 종류는 믿지 않는다) → { ext, seconds }
function inspect(kind, file) {
  const [min, max] = REF_VIDEO_SECONDS;
  if (kind === 'image') {
    const head = headOf(file);
    const type = ['png', 'jpeg', 'webp'].find((t) => looksLike(t, head));
    if (!type) throw badInput(400, INPUT.photo_type);
    return { ext: type === 'jpeg' ? 'jpg' : type, seconds: 0 };
  }
  if (kind === 'video') {
    const seconds = mp4SecondsFile(file);
    if (!seconds) throw badInput(400, INPUT.ref_video_broken);
    if (seconds < min || seconds > max + 0.05) throw badInput(400, INPUT.ref_video_length);
    return { ext: headOf(file, 12).toString('latin1', 8, 12) === 'qt  ' ? 'mov' : 'mp4', seconds };
  }
  const info = wavInfoFile(file);
  if (!info) throw badInput(400, INPUT.ref_audio_type);
  if (info.seconds < min || info.seconds > max + 0.05) throw badInput(400, INPUT.ref_audio_length);
  return { ext: 'wav', seconds: info.seconds };
}

export function createUploads({ now = Date.now, log, diskFree = () => { const s = statfsSync(tmpdir()); return s.bavail * s.bsize; } }) {
  let coming = 0;           // 지금 받고 있는 파일들이 쓸 자리 — 여럿이 같이 올려도 디스크가 넘치지 않게
  const kept = new Map();   // id → { dir, path, kind, bytes, seconds, who, at }
  const drop = (id) => {
    const e = kept.get(id);
    if (!e) return;
    kept.delete(id);
    if (!removeFolder(e.dir)) log.warn('upload not removed', { kind: e.kind });
  };
  const tidy = () => { const oldest = now() - KEEP_MS; for (const [id, e] of kept) if (e.at < oldest && !e.busy) drop(id); };
  const timer = setInterval(tidy, 5 * 60_000);
  timer.unref();

  async function receive(call) {
    const kind = String(call.query.get('kind') || '');
    const max = UPLOAD_MAX[kind];
    if (!max) throw badInput(400, INPUT.bad_value);
    tidy();
    let free = Infinity;
    try { free = diskFree(); } catch { /* 모르면 그대로 받는다 — 다 차면 쓰기가 실패한다 */ }
    const room = Math.min(max, call.bodyBytes || max);
    if (free - coming < room + DISK_SPARE) { log.error('upload disk full', { free }); throw fail('busy'); }
    coming += room;
    let dir = '';
    try {
      dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
      const raw = join(dir, 'upload.bin');
      await call.saveBody(raw, max, TOO_BIG[kind]);
      const seen = inspect(kind, raw);
      const path = join(dir, `ref.${seen.ext}`);   // 프로그램은 이름 끝을 보고 종류를 안다
      renameSync(raw, path);
      const id = randomUUID();
      kept.set(id, { dir, path, kind, ext: seen.ext, seconds: seen.seconds, bytes: statSync(path).size, who: call.who, at: now(), busy: 0 });
      let total = 0;
      for (const [old, e] of [...kept].reverse()) { if (e.who !== call.who) continue; total += e.bytes; if (total > PERSON_MAX && !e.busy) drop(old); }
      return { body: { id, seconds: seen.seconds } };
    } catch (e) { if (dir) removeFolder(dir); throw e; } finally { coming -= room; }
  }

  // 만들기가 쓴다. release() 를 부를 때까지 지우지 않는다 (거절되면 다시 올리지 않고 또 쓸 수 있게 남겨 둔다)
  function use(id, kind, who) {
    const e = kept.get(String(id));
    if (!e || e.kind !== kind || e.who !== who) throw badInput(410, INPUT.upload_gone);
    e.busy += 1;
    e.at = now();
    let open = true;
    return { path: e.path, ext: e.ext, bytes: e.bytes, seconds: e.seconds, release() { if (open) { open = false; e.busy -= 1; e.at = now(); } } };
  }
  return { receive, use, size: () => kept.size, stop() { clearInterval(timer); for (const id of [...kept.keys()]) drop(id); } };
}

export const uploadRoutes = { 'POST /upload': { gate: 'create', run: (ctx, call) => ctx.uploads.receive(call) } };
