// 누가 · 언제 · 어느 Higgsfield 계정으로 · 무엇을 · 예상 크레딧 얼마에 만들었는지 — <dataDir>/usage.jsonl 에 한 줄씩 덧붙인다.
//   시작 줄 { t:'s', i, at, u, l, a, k, m, sec, c }   띄우기 바로 전에 적고 디스크까지 내린다 (적지 못하면 사람별 계정은 만들지 않는다)
//   끝 줄   { t:'e', i, at, r, j? }                    r = made(만들었다) · none(만들어지지 않은 것이 확실하다) · unknown(모른다)
//   u = 사용자 번호('' = 공용 비밀번호 로그인) · l = 아이디 · a = 계정 꼬리표 · k = video | board | voice · m = 모델 · c = 예상 크레딧(null = 모름)
// 지키는 것
//   · 끝 줄이 없거나 unknown 이면 「썼다」로 센다 — 모르는 채로 한도를 풀어 주지 않는다
//   · 프롬프트 · 사진 · 이메일은 적지 않는다
//   · 파일을 읽지 못하면 usable() 이 false 다 — 얼마나 썼는지 모르는 채로 사람별 한도를 세지 않는다
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { kstDay, writeFileAtomic } from './state.mjs';

const KEEP_MS = 400 * 86_400_000;
const KINDS = ['video', 'board', 'voice'];
const ENDS = ['made', 'none', 'unknown'];
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

export const kstMonth = (ms) => kstDay(ms).slice(0, 7);
// 한 달 크레딧이 새로 시작하는 때 = 한국 시각 다음 달 1일 0시
export const nextMonthAt = (ms) => { const [y, m] = kstMonth(ms).split('-').map(Number); return Date.UTC(y, m, 1) - 9 * 3_600_000; };

const startOf = (row) => ({ t: 's', i: row.i, at: row.at, u: row.u, l: row.l, a: row.a, k: row.k, m: row.m, sec: row.sec, c: row.c });
const endOf = (row) => ({ t: 'e', i: row.i, at: row.end, r: row.r, ...(row.j ? { j: row.j } : {}) });

export function createUsage({ dataDir, now = Date.now, log }) {
  const file = path.join(dataDir, 'usage.jsonl');
  let rows = null;        // 번호 → 한 건 (null = 아직 읽지 않았거나 읽지 못함)
  const makers = new Map();   // 작업 번호 → 만든 사람의 번호 ('' = 공용 로그인)
  let cutTail = false;    // 마지막 줄이 줄바꿈 없이 끝났다 → 다음에 적을 때 줄부터 바꾼다

  function load() {
    let raw = '';
    try { raw = readFileSync(file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') { log.error('usage unreadable', { reason: e.code || e.name }); return false; }
    }
    const found = new Map();
    let broken = 0;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let j = null;
      try { j = JSON.parse(line); } catch { j = null; }
      if (j && j.t === 's' && typeof j.i === 'string' && Number.isFinite(j.at)) {
        found.set(j.i, {
          i: j.i, at: j.at, u: text(j.u, 20), l: text(j.l, 40), a: text(j.a, 16), k: KINDS.includes(j.k) ? j.k : 'video', m: text(j.m, 40),
          sec: Number.isFinite(j.sec) ? j.sec : 0, c: Number.isFinite(j.c) && j.c >= 0 ? j.c : null, r: 'open', end: 0, j: '',
        });
      } else if (j && j.t === 'e' && found.has(j.i) && ENDS.includes(j.r)) {
        Object.assign(found.get(j.i), { r: j.r, end: Number(j.at) || 0, j: text(j.j, 64) });
        if (j.j) makers.set(text(j.j, 64), found.get(j.i).u);
      } else broken += 1;
    }
    if (broken) log.warn('usage lines skipped', { lines: broken });
    const oldest = now() - KEEP_MS;
    let pruned = false;
    for (const [id, row] of found) if (row.at < oldest) { found.delete(id); pruned = true; }
    rows = found;
    cutTail = raw !== '' && !raw.endsWith('\n');
    if (pruned) {
      const lines = [...rows.values()].flatMap((row) => [startOf(row), ...(row.r === 'open' ? [] : [endOf(row)])]);
      try { writeFileAtomic(file, lines.map((line) => `${JSON.stringify(line)}\n`).join('')); cutTail = false; } catch (e) {
        log.warn('usage not compacted', { reason: e.code || e.name });   // 옛 파일이 그대로 있다 — 다음에 켤 때 다시 한다
      }
    }
    // 끝을 적지 못하고 서버가 꺼졌던 것: 이제 끝날 일이 없다 → 「만드는 중」이 아니라 「모름」 (쓴 것으로 세는 것은 같다)
    for (const row of rows.values()) if (row.r === 'open') row.r = 'unknown';
    return true;
  }
  const usable = () => rows !== null || load();

  function append(line) {
    let fd = null;
    try {
      fd = openSync(file, 'a', 0o600);
      const out = Buffer.from(`${cutTail ? '\n' : ''}${JSON.stringify(line)}\n`);
      cutTail = true;   // 쓰다가 멈추면 반 줄이 남는다
      let done = 0;
      while (done < out.length) done += writeSync(fd, out, done);
      cutTail = false;
      fsyncSync(fd);
      return true;
    } catch (e) {
      log.error('usage save failed', { reason: e.code || e.name });
      return false;
    } finally {
      if (fd !== null) { try { closeSync(fd); } catch { /* 이미 적었다 */ } }
    }
  }

  // 만들기를 띄우기 바로 전에. 적은 번호를 준다 (적지 못하면 '')
  function start({ user, login, account, kind, model, seconds, credits }) {
    if (!usable()) return '';
    const row = {
      i: randomBytes(8).toString('hex'), at: now(), u: user || '', l: login || '', a: account || '', k: kind, m: String(model || ''),
      sec: Number.isFinite(seconds) ? seconds : 0, c: Number.isFinite(credits) ? credits : null, r: 'open', end: 0, j: '',
    };
    if (!append(startOf(row))) return '';
    rows.set(row.i, row);
    return row.i;
  }

  // 결과를 알았을 때. 적지 못해도 시작 줄이 남아 「썼다」로 센다
  function finish(id, result, job = '') {
    const row = rows && id ? rows.get(id) : null;
    if (!row) return;
    Object.assign(row, { r: ENDS.includes(result) ? result : 'unknown', end: now(), j: String(job || row.j || '') });   // 한 번 안 번호는 지우지 않는다
    if (row.j) makers.set(row.j, row.u);
    append(endOf(row));
  }

  const counted = (row) => row.r !== 'none';

  // 이 작업을 만든 사람: 번호 · '' = 공용 로그인 · undefined = 기록이 없다
  const makerOf = (job) => (usable() ? makers.get(String(job)) : undefined);

  // 이 사람이 그 계정에서 만든 작업 번호 (새것부터)
  const jobsOf = (user, account, kind) => (usable() ? [...rows.values()].filter((row) => row.u === user && row.a === account && row.k === kind && row.j && counted(row)).sort((a, b) => b.at - a.at) : []);

  // 번호를 받지 못하고 「결과 모름」으로 끝난 영상을 이 사람이 그 계정에서 그때 만들고 있었나. 주인 기록이 없는 영상을 만든 사람에게 보여 주려고 —
  // 「목록을 먼저 보라」고 답했는데 목록에 없으면 다시 눌러 크레딧을 두 번 쓴다
  const SKEW_MS = 2 * 60_000, LONGEST_MS = 15 * 60_000;
  const mayHaveMade = (user, account, at) => usable() && [...rows.values()].some((row) => row.u === user && row.a === account && row.k === 'video' && !row.j
    && (row.r === 'unknown' || row.r === 'open') && at >= row.at - SKEW_MS && at <= (row.end || row.at + LONGEST_MS) + SKEW_MS);

  // 한 번이라도 만든 적이 있는 사람인가 (크레딧이 0 이 되어도 전에 만든 것은 보게)
  const has = (user) => usable() && [...rows.values()].some((row) => row.u === user && counted(row));

  // 한 사람이 오늘 · 이번 달(한국 시간)에 쓴 예상 크레딧
  function spent(user) {
    const at = now(), day = kstDay(at), month = kstMonth(at);
    const out = { day: 0, month: 0 };
    if (!usable()) return out;
    for (const row of rows.values()) {
      if (row.u !== user || !counted(row) || kstMonth(row.at) !== month) continue;
      out.month += row.c || 0;
      if (kstDay(row.at) === day) out.day += row.c || 0;
    }
    return { day: Math.round(out.day * 100) / 100, month: Math.round(out.month * 100) / 100 };
  }

  // 관리자 화면: 한 달의 기록 (새것부터) 과 사람별 · 계정별 합계
  function report(month, { max = 500 } = {}) {
    if (!usable()) return null;
    const mine = [...rows.values()].filter((row) => kstMonth(row.at) === month).sort((a, b) => b.at - a.at);
    const totals = new Map();
    for (const row of mine) {
      if (!counted(row)) continue;
      const key = `${row.u}|${row.a}`;
      const sum = totals.get(key) || { user: row.u, login: row.l, account: row.a, count: 0, credits: 0, unpriced: 0 };
      sum.count += 1;
      if (row.c === null) sum.unpriced += 1; else sum.credits = Math.round((sum.credits + row.c) * 100) / 100;
      totals.set(key, sum);
    }
    return {
      month, total: mine.length, totals: [...totals.values()].sort((a, b) => b.credits - a.credits || b.count - a.count),
      rows: mine.slice(0, max).map((row) => ({
        at: row.at, user: row.u, login: row.l, account: row.a, kind: row.k, model: row.m, seconds: row.sec, credits: row.c, result: row.r, job: row.j,
      })),
    };
  }

  return { usable, start, finish, makerOf, jobsOf, mayHaveMade, has, spent, report, file };
}
