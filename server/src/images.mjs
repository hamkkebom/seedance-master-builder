// 메이커가 보낸 사진(data URL) → 임시 폴더의 파일 → Higgsfield 프로그램이 올린다 → 프로그램이 끝나면 지운다.
// 얼굴 사진일 수 있다: 컨테이너 디스크(os.tmpdir)에만 두고 볼륨에는 두지 않는다. 켤 때 남은 폴더를 지운다.
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { badInput, INPUT, photoCountText, refVideoCountText } from './messages.mjs';

export const MAX_IMAGE_BYTES = 30 * 1024 * 1024;   // 한 장 30MB (Happy Wan 공식 한도)
export const TMP_PREFIX = 'seedance-server-';
const DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

// 파일 앞머리로 진짜 그림인지 본다 (이름 · 선언된 종류는 믿지 않는다)
export function looksLike(type, buf) {
  const sig = buf.subarray(0, 12).toString('hex');
  if (type === 'png') return sig.startsWith('89504e47');
  if (type === 'jpeg') return sig.startsWith('ffd8ff');
  if (type === 'webp') return sig.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP';
  return false;
}

export function removeFolder(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); return true; }
  catch { return false; }   // 부르는 쪽이 false 를 보고 로그에 남긴다. 남은 폴더는 다음에 켤 때 지운다
}

// 먼저 올려 둔 파일({ upload: id })을 가리키는 칸인가 (uploads.mjs)
const uploadId = (v) => (v && typeof v === 'object' && !Array.isArray(v) && typeof v.upload === 'string' ? v.upload : '');
// 여러 치우기를 하나로 — 여러 번 불러도 되고, 모두 치웠으면 true
const clean = (remove, held) => () => { const ok = remove(); held.forEach((e) => e.release()); return ok; };

// 도우미의 saveImages 와 같은 검사 · 같은 문장. 돌려주는 cleanup() 은 여러 번 불러도 되고, 지웠으면 true
// take(id, kind) = 먼저 올려 둔 파일을 꺼내는 길 (없으면 data URL 만 받는다)
export function saveImages(images, { max = 9, take } = {}) {
  if (!Array.isArray(images) || !images.length) return { paths: [], cleanup: () => true };
  if (images.length > max) throw badInput(400, photoCountText(max));
  // 이 요청만 쓰는 새 폴더. 이름에 프로세스 번호를 넣어, 켤 때 「지금 쓰는 폴더」와 「남은 폴더」를 가린다
  const dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
  let gone = false;
  const held = [];
  const cleanup = clean(() => { if (!gone) gone = removeFolder(dir); return gone; }, held);
  try {
    const paths = images.map((src, index) => {
      const id = take && uploadId(src);
      if (id) { const e = take(id, 'image'); held.push(e); return e.path; }
      let m = null;
      try { m = DATA_URL.exec(String(src || '')); } catch { /* 글로 바꿀 수 없는 값({"toString":1}) — 사진이 아니다 (500 이 아니라 400) */ }
      if (!m) throw badInput(400, INPUT.photo_type);
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length || buf.length > MAX_IMAGE_BYTES) throw badInput(413, INPUT.photo_size);
      if (!looksLike(m[1], buf)) throw badInput(400, INPUT.photo_broken);
      const file = join(dir, `ref${index + 1}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
      writeFileSync(file, buf, { flag: 'wx', mode: 0o600 });   // 이미 있는 파일 · 연결은 따라가지 않는다
      return file;
    });
    return { paths, cleanup };
  } catch (e) { cleanup(); throw e; }
}

/* ---------- 노래 조각 (뮤직비디오) ----------
   메이커가 노래에서 이번 영상 길이만큼 잘라 WAV(PCM)로 보낸다 — 서버에는 소리를 자르는 프로그램이 없다.
   앞머리(RIFF · WAVE · fmt · data)를 직접 읽어 진짜 WAV 인지, 길이가 몇 초인지 본다. 사진과 같은 임시 폴더 규칙을 따른다 */
export const MAX_SONG_BYTES = 15 * 1024 * 1024;   // 한 개 15MB (Happy Wan · Seed Audio 공식 한도)
const SONG_DATA_URL = /^data:audio\/(?:wav|wave|x-wav);base64,([A-Za-z0-9+/=]+)$/;

// WAV 앞머리 → { seconds } | null (PCM 또는 float, 1~2채널, 8k~96kHz 만)
export function wavInfo(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let fmt = null, dataBytes = -1;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), byteRate: buf.readUInt32LE(body + 8), blockAlign: buf.readUInt16LE(body + 12), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      dataBytes = Math.min(size, buf.length - body);
      break;
    }
    at = body + size + (size % 2);
  }
  if (!fmt || dataBytes <= 0) return null;
  if (![1, 3].includes(fmt.format) || fmt.channels < 1 || fmt.channels > 2 || fmt.rate < 8000 || fmt.rate > 96000) return null;
  // 길이는 byteRate 로 잰다 — 앞머리의 byteRate 만 크게 적어 긴 노래를 짧다고 속이지 못하게, 표본 크기에서 다시 계산해 맞춰 본다
  if (![8, 16, 24, 32].includes(fmt.bits) || (fmt.format === 3 && fmt.bits !== 32)) return null;
  if (fmt.blockAlign !== fmt.channels * fmt.bits / 8 || fmt.byteRate !== fmt.rate * fmt.blockAlign) return null;
  return { seconds: dataBytes / fmt.byteRate };
}

export const wavInfoFile = (file) => wavInfo(readFileSync(file));   // 소리는 15MB 까지라 통째로 읽는다

// 참고 소리 (Happy Wan @Audio N) → 파일들. 공식 한도: 한 개 2~45초 · 노래 조각까지 모두 합쳐 45초 · 10개까지 (노래 조각 포함)
// range: 한 개의 [최소, 최대] 초 — null 이면 길이를 보지 않는다 (Muse: 공식 문서에 길이 한도가 없다) · countText: 개수가 넘을 때의 글
export function saveRefAudios(list, { max = 10, usedSeconds = 0, take, range = REF_VIDEO_SECONDS, countText = INPUT.ref_audio_count } = {}) {
  if (list === undefined || list === null || list === '' || (Array.isArray(list) && !list.length)) return { paths: [], cleanup: () => true };
  if (!Array.isArray(list)) throw badInput(400, INPUT.ref_audio_type);
  if (list.length > max) throw badInput(400, countText);
  const [min, most] = range || [0, Infinity];
  let dir = '', gone = false, seconds = usedSeconds;
  const held = [];
  const cleanup = clean(() => { if (dir && !gone) gone = removeFolder(dir); return !dir || gone; }, held);
  try {
    const paths = list.map((src, i) => {
      const id = take && uploadId(src);
      let path, length;
      if (id) { const e = take(id, 'audio'); held.push(e); path = e.path; length = e.seconds; } else {
        const m = typeof src === 'string' ? SONG_DATA_URL.exec(src) : null;
        if (!m) throw badInput(400, INPUT.ref_audio_type);
        const buf = Buffer.from(m[1], 'base64');
        if (buf.length > MAX_SONG_BYTES) throw badInput(413, INPUT.ref_audio_size);
        const info = wavInfo(buf);
        if (!info) throw badInput(400, INPUT.ref_audio_type);
        length = info.seconds;
        if (!dir) dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
        path = join(dir, `audio${i + 1}.wav`);
        writeFileSync(path, buf, { flag: 'wx', mode: 0o600 });
      }
      if (length < min || length > most + 0.05) throw badInput(400, INPUT.ref_audio_length);
      seconds += length;
      if (range && seconds > REF_VIDEO_TOTAL_SECONDS + 0.05) throw badInput(400, INPUT.ref_audio_total);
      return path;
    });
    return { paths, cleanup };
  } catch (e) { cleanup(); throw e; }
}

// 노래 조각 하나 → 임시 파일. maxSeconds = 이번 영상 길이 (조금 넘는 것은 반올림 차이로 본다)
export function saveSong(audio, { maxSeconds }) {
  if (audio === undefined || audio === null || audio === '') return { path: '', seconds: 0, cleanup: () => true };
  let m = null;
  try { m = SONG_DATA_URL.exec(String(audio)); } catch { /* 글로 바꿀 수 없는 값 — 노래가 아니다 */ }
  if (!m) throw badInput(400, INPUT.song_type);
  const buf = Buffer.from(m[1], 'base64');
  if (!buf.length || buf.length > MAX_SONG_BYTES) throw badInput(413, INPUT.song_size);
  const info = wavInfo(buf);
  if (!info || info.seconds < 0.5) throw badInput(400, INPUT.song_broken);
  if (info.seconds > maxSeconds + 0.6) throw badInput(400, INPUT.song_long);
  const dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
  let gone = false;
  const cleanup = () => { if (!gone) gone = removeFolder(dir); return gone; };
  try {
    const file = join(dir, 'song.wav');
    writeFileSync(file, buf, { flag: 'wx', mode: 0o600 });
    return { path: file, seconds: info.seconds, cleanup };
  } catch (e) { cleanup(); throw e; }
}

/* ---------- 참고 영상 (Happy Wan @视频N) ----------
   메이커가 사용자가 붙인 영상(MP4 · MOV)을 base64 로 보낸다 → 임시 파일 → --video-references.
   공식 API 한계 (reference_video): 한 개 2~45초 · 앞 편 영상까지 모두 합쳐 45초 이하 · 10개까지.
   길이는 파일 앞머리(moov 안의 mvhd)로 잰다 — 영상을 풀지 않는다 (메이커 · PC 도우미와 같은 방법). 사진과 같은 임시 폴더 규칙을 따른다 */
export const MAX_REF_VIDEO_BYTES = 200 * 1024 * 1024;   // 한 개 200MB (Happy Wan 공식 한도). 큰 것은 먼저 올린다 (uploads.mjs)
export const REF_VIDEO_SECONDS = Object.freeze([2, 45]);
export const REF_VIDEO_TOTAL_SECONDS = 45;
const VIDEO_DATA_URL = /^data:video\/(mp4|quicktime);base64,([A-Za-z0-9+/=]+)$/;
const FIRST_BOXES = ['ftyp', 'moov', 'wide', 'free', 'skip', 'mdat'];

// MP4 · MOV 의 길이(초) — 맨 위 상자에서 moov → mvhd 의 timescale · duration. 못 읽으면 null
export function mp4Seconds(buf) {
  const len = buf.length;
  const type = (at) => buf.toString('latin1', at, at + 4);
  const sizeAt = (at) => {
    const small = buf.readUInt32BE(at);
    if (small === 1) return at + 16 <= len ? buf.readUInt32BE(at + 8) * 2 ** 32 + buf.readUInt32BE(at + 12) : -1;
    return small === 0 ? len - at : small;
  };
  const find = (from, to, name) => {
    for (let at = from; at + 8 <= to;) {
      const size = sizeAt(at);
      if (size < 8 || at + size > to) return null;
      if (type(at + 4) === name) return { at, size, body: at + (buf.readUInt32BE(at) === 1 ? 16 : 8) };
      at += size;
    }
    return null;
  };
  if (len < 16 || !FIRST_BOXES.includes(type(4))) return null;
  const moov = find(0, len, 'moov');
  if (!moov) return null;
  const mvhd = find(moov.body, moov.at + moov.size, 'mvhd');
  if (!mvhd || mvhd.body + 32 > len) return null;
  const v1 = buf[mvhd.body] === 1;
  const scale = buf.readUInt32BE(mvhd.body + (v1 ? 20 : 12));
  const dur = v1 ? buf.readUInt32BE(mvhd.body + 24) * 2 ** 32 + buf.readUInt32BE(mvhd.body + 28) : buf.readUInt32BE(mvhd.body + 16);
  return scale > 0 && dur > 0 ? dur / scale : null;
}

// 파일의 길이 — 영상 전체를 메모리에 올리지 않고 moov 상자만 읽는다
const MAX_MOOV = 64 * 1024 * 1024;
export function mp4SecondsFile(file) {
  const total = statSync(file).size;
  const fd = openSync(file, 'r');
  const read = (at, size) => { const buf = Buffer.alloc(size); return readSync(fd, buf, 0, size, at) === size ? buf : null; };
  try {
    for (let at = 0, first = true; at + 16 <= total; first = false) {
      const head = read(at, 16);
      if (!head) return null;
      const type = head.toString('latin1', 4, 8), small = head.readUInt32BE(0);
      const size = small === 1 ? Number(head.readBigUInt64BE(8)) : small === 0 ? total - at : small;
      if ((first && !FIRST_BOXES.includes(type)) || size < 8 || at + size > total) return null;
      if (type === 'moov') { const box = size <= MAX_MOOV ? read(at, size) : null; return box && mp4Seconds(box); }
      at += size;
    }
    return null;
  } finally { closeSync(fd); }
}

// 참고 영상 → 임시 파일들. max = 이번에 받을 수 있는 개수, usedSeconds = 먼저 붙는 앞 편 영상의 길이 (모두 합쳐 45초에 든다)
// 도우미의 saveRefVideos 와 같은 검사 · 같은 문장. 모두 검사한 뒤에 쓴다
// range · total · lengthText · totalText: 모델마다 다른 한도 (없으면 Happy Wan — 한 개 2~45초 · 모두 45초. Muse 는 한 개 4초 이상 · 모두 30초)
export function saveRefVideos(list, { max = 10, usedSeconds = 0, take, range = REF_VIDEO_SECONDS, total = REF_VIDEO_TOTAL_SECONDS, lengthText = INPUT.ref_video_length, totalText = INPUT.ref_video_total } = {}) {
  if (list === undefined || list === null || list === '' || (Array.isArray(list) && !list.length)) return { paths: [], seconds: 0, cleanup: () => true };
  if (!Array.isArray(list)) throw badInput(400, INPUT.ref_video_type);
  if (list.length > max) throw badInput(400, refVideoCountText(max));
  const [min, most] = range;
  let seconds = 0;
  const held = [];
  const free = () => held.forEach((e) => e.release());
  let files;
  try { files = list.map((src) => {
    const id = take && uploadId(src);
    if (id) {
      const e = take(id, 'video');
      held.push(e);
      if (e.seconds < min || e.seconds > most + 0.05) throw badInput(400, lengthText);
      seconds += e.seconds;
      if (seconds + usedSeconds > total + 0.05) throw badInput(400, totalText);
      return { path: e.path };
    }
    let m = null;
    try { m = typeof src === 'string' ? VIDEO_DATA_URL.exec(src) : null; } catch { /* 글이 아니다 */ }
    if (!m) throw badInput(400, INPUT.ref_video_type);
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > MAX_REF_VIDEO_BYTES) throw badInput(413, INPUT.ref_video_size);
    const s = mp4Seconds(buf);
    if (!s) throw badInput(400, INPUT.ref_video_broken);
    if (s < min || s > most + 0.05) throw badInput(400, lengthText);
    seconds += s;
    if (seconds + usedSeconds > total + 0.05) throw badInput(400, totalText);
    return { buf, ext: m[1] === 'quicktime' ? 'mov' : 'mp4' };
  }); } catch (e) { free(); throw e; }
  const dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
  let gone = false;
  const cleanup = clean(() => { if (!gone) gone = removeFolder(dir); return gone; }, held);
  try {
    const paths = files.map((f, i) => {
      if (f.path) return f.path;
      const file = join(dir, `video${i + 1}.${f.ext}`);
      writeFileSync(file, f.buf, { flag: 'wx', mode: 0o600 });
      return file;
    });
    return { paths, seconds, cleanup };
  } catch (e) { cleanup(); throw e; }
}

// 지금 쓰는 폴더인가: 살아 있는 다른 프로세스의 것이거나, 이 프로세스가 켜진 뒤에 만든 것
// (같은 컴퓨터에서 여러 서버 · 시험이 함께 돌 때 남의 요청 사진을 지우지 않으려고)
function inUse(name, dir, bootedAt) {
  const m = /^seedance-server-(\d+)-/.exec(name);
  if (!m) return false;
  const pid = Number(m[1]);
  if (pid === process.pid) {
    try { return statSync(dir).mtimeMs >= bootedAt; } catch { return false; }   // 그사이 사라짐 = 지울 것도 없다
  }
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }   // ESRCH = 죽은 프로세스의 것
}

// 켤 때 한 번: 갑자기 꺼져 남은 사진 폴더를 지운다
export function purgeTempFolders() {
  const bootedAt = Date.now() - process.uptime() * 1000 - 2000;   // 파일 시각과 견주므로 진짜 시계 (여유 2초)
  const result = { removed: 0, failed: 0 };
  let names;
  try { names = readdirSync(tmpdir()); } catch { result.failed = 1; return result; }
  for (const name of names) {
    if (!name.startsWith(TMP_PREFIX)) continue;
    const dir = join(tmpdir(), name);
    if (inUse(name, dir, bootedAt)) continue;
    if (removeFolder(dir)) result.removed += 1; else result.failed += 1;
  }
  return result;
}
