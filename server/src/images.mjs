// 메이커가 보낸 사진(data URL) → 임시 폴더의 파일 → Higgsfield 프로그램이 올린다 → 프로그램이 끝나면 지운다.
// 얼굴 사진일 수 있다: 컨테이너 디스크(os.tmpdir)에만 두고 볼륨에는 두지 않는다. 켤 때 남은 폴더를 지운다.
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { badInput, INPUT, photoCountText } from './messages.mjs';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;   // 한 장 10MB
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

// 도우미의 saveImages 와 같은 검사 · 같은 문장. 돌려주는 cleanup() 은 여러 번 불러도 되고, 지웠으면 true
export function saveImages(images, { max = 9 } = {}) {
  if (!Array.isArray(images) || !images.length) return { paths: [], cleanup: () => true };
  if (images.length > max) throw badInput(400, photoCountText(max));
  // 이 요청만 쓰는 새 폴더. 이름에 프로세스 번호를 넣어, 켤 때 「지금 쓰는 폴더」와 「남은 폴더」를 가린다
  const dir = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
  let gone = false;
  const cleanup = () => { if (!gone) gone = removeFolder(dir); return gone; };
  try {
    const paths = images.map((src, index) => {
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
export const MAX_SONG_BYTES = 12 * 1024 * 1024;   // 30초 · 96kHz · 스테레오 · 16비트도 들어간다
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
