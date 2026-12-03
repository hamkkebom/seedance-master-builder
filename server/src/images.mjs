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

function removeFolder(dir) {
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
