/* 편집 탭 시험용 작은 파일 서버 — 영상 건너뛰기(Range)를 지원한다.
   쓰는 법: node maker-tests/edit-dev-server.mjs [재료 폴더] [포트]
     /            → 메이커(seedance-master-builder.html)
     /media/...   → 재료 폴더 안의 파일 (영상·소리·편집문서.json)
   예) http://localhost:5500/?edit=/media/편집문서.json  → 그 편집을 바로 연다 */
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MEDIA = process.argv[2] ? resolve(process.argv[2]) : '';
const PORT = Number(process.argv[3] || process.env.PORT || 5500);
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.js': 'text/javascript', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.srt': 'text/plain; charset=utf-8' };

function inside(base, rel) {
  const file = normalize(join(base, rel));
  return file === base || file.startsWith(base + sep) ? file : '';
}

createServer((req, res) => {
  let path;
  try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  let file = '';
  if (path === '/') file = join(ROOT, 'seedance-master-builder.html');
  else if (path.startsWith('/media/') && MEDIA) file = inside(MEDIA, path.slice(7));
  /* 그 밖의 저장소 파일은 내주지 않는다 */
  let stat;
  try { stat = file && statSync(file); } catch { stat = null; }
  if (!stat || !stat.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('없음'); return; }
  const head = { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end(); return; }
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...head, 'Content-Length': stat.size });
  createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`편집 시험 서버 http://localhost:${PORT}/  (재료: ${MEDIA || '없음'})`));
