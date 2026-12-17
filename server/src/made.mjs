// 완성된 것의 목록 — <dataDir>/made.jsonl 에 한 줄씩. Higgsfield 는 계정마다 최근 100개까지만 알려 주므로, 그보다 오래된 내 것을 여기서 이어 보여 준다
// (2026-12-17 사용자 결정: 영상 파일은 저장하지 않고 목록만 남긴다. 파일은 Higgsfield 에 있고, 거기서 지워지면 볼 수 없다)
//   줄 { i, at, u, c, a, k, v }   i = 작업 번호 · at = 만든 때 · u = 만든 사람 번호('' = 공용 로그인) · c = 만든 브라우저 표시 · a = 계정 꼬리표
//   지운 것 { …, gone: 1 }      Higgsfield 에서 지워진 것 — 다시 보여 주지 않으려고 남겨 둔다 (v 는 번호만)
//                                 k = video | board | voice · v = 목록에 보일 모양 (프롬프트 앞부분과 주소가 들어 있다 — 로그에는 적지 않는다)
// 이 파일이 없거나 상해도 목록은 최근 100개까지 그대로 나온다
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './state.mjs';

const KEEP_MS = 400 * 86_400_000;
const KEEP_MAX = 20_000;

export function createMade({ dataDir, now = Date.now, log }) {
  const file = path.join(dataDir, 'made.jsonl');
  let rows = null;        // 작업 번호 → 줄 (null = 아직 읽지 않았거나 읽지 못함 — 그때는 적지도 않는다)
  let retryAt = 0;        // 읽지 못했으면 1분 뒤에 다시
  let cutTail = false;    // 마지막 줄이 줄바꿈 없이 끝났다

  function load() {
    let raw = '';
    try { raw = readFileSync(file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') { log.error('made list unreadable', { reason: e.code || e.name }); retryAt = now() + 60_000; return false; }
    }
    const found = new Map();
    let lines = 0;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      lines += 1;
      let j = null;
      try { j = JSON.parse(line); } catch { j = null; }
      if (j && typeof j.i === 'string' && Number.isFinite(j.at) && typeof j.u === 'string' && typeof j.c === 'string' && j.v && typeof j.v === 'object' && j.v.id === j.i) found.set(j.i, j);
    }
    const oldest = now() - KEEP_MS;
    const kept = [...found.values()].filter((row) => row.at >= oldest).sort((a, b) => a.at - b.at).slice(-KEEP_MAX);
    rows = new Map(kept.map((row) => [row.i, row]));
    cutTail = raw !== '' && !raw.endsWith('\n');
    if (kept.length < lines) {
      try { writeFileAtomic(file, kept.map((row) => `${JSON.stringify(row)}\n`).join('')); cutTail = false; } catch (e) {
        log.warn('made list not compacted', { reason: e.code || e.name });
      }
    }
    return true;
  }
  const usable = () => rows !== null || (now() >= retryAt && load());

  // 새로 본 것만 적는다 (이미 있으면 그대로 — 처음 적은 주인이 바뀌지 않는다). 지웠다고 적은 것이 다시 보이면 되살린다
  function put(list) {
    if (usable()) write(list.filter((row) => Number.isFinite(row.at) && !shown(row.i)));
  }
  // Higgsfield 에서 지워진 것
  function drop(list) {
    if (usable()) write(list.map((row) => ({ ...row, v: { id: row.i }, gone: 1 })));
  }
  function write(fresh) {
    if (!fresh.length) return;
    let fd = null;
    try {
      fd = openSync(file, 'a', 0o600);
      const out = Buffer.from(`${cutTail ? '\n' : ''}${fresh.map((row) => `${JSON.stringify(row)}\n`).join('')}`);
      cutTail = true;
      let done = 0;
      while (done < out.length) done += writeSync(fd, out, done);
      cutTail = false;
      for (const row of fresh) rows.set(row.i, row);
    } catch (e) {
      log.warn('made list save failed', { reason: e.code || e.name });   // 다음에 목록을 볼 때 다시 적는다
    } finally {
      if (fd !== null) { try { closeSync(fd); } catch { /* 이미 적었다 */ } }
    }
  }

  const has = (id) => usable() && rows.has(String(id));   // 지운 것도 센다
  const shown = (id) => has(id) && !rows.get(String(id)).gone;
  // 한 계정 · 한 종류에서 test 를 지나는 줄
  const list = (account, kind, test) => (usable() ? [...rows.values()].filter((row) => !row.gone && row.a === account && row.k === kind && test(row)) : []);

  return { put, drop, has, shown, list, file };
}
