// 오늘 만든 수(팀 전체)와 「이 서버로 만든 작업」 번호 — <dataDir>/state.json 한 파일.
//   { v:1, day:'YYYY-MM-DD', video:{count, seconds, credits}, board:{count, credits}, active?, jobs:{ '<id>': { k, at, c, a? } } }
//   active = 팀이 고른 Higgsfield 계정 자리('slot-2' …, 없으면 'main'). a = 그 작업을 만든 계정의 꼬리표(이메일 sha256 앞 16자)
//   s = 목소리 바꾸기 작업이면 그 원본 영상 작업 번호 (없으면 칸도 없다 — 예전 파일과 같은 모양)
//   · 옛 서버가 쓴 파일(active · a 없음)도 그대로 읽는다: 모두 1번 계정(main)의 것으로 본다
//   · 옛 서버로 되돌리면 그 서버가 다시 쓸 때 active · a 가 빠진다 → 다시 올리면 모두 1번으로 보인다 (한도 수는 그대로)
// 지키는 것
//   · 날짜는 한국 시간 기준 (서버 시간대 설정과 상관없이)
//   · 쓰기는 임시 파일(fsync) → 지금 파일을 .bak 으로 복사 → 이름 바꿔 끼우기. 전부 한 틱 안에서 끝난다
//   · 읽지 못하면(.bak 까지) 아무것도 세지 않고 아무것도 만들지 않는다 — 모르는 채로 돈을 쓰지 않는다
//   · 번호만 적는다. 프롬프트 · 사진은 적지 않는다
import { chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';

const KEEP_MS = 400 * 86_400_000;   // 작업 번호는 400일 (사용 기록 · 만든 목록과 같게 — 목록에 보이는 콘티와 목소리는 열 수 있어야 한다)
const KEEP_MAX = 20_000;

export const kstDay = (ms) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);

function restrict(file) {
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}

// Windows 는 백신 · 색인이 파일을 잠깐 잡고 있으면 이름 바꾸기가 실패한다 → 몇 번만 다시 해 본다
export function renameOver(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try { renameSync(from, to); return; } catch (e) {
      const retry = process.platform === 'win32' && attempt < 5 && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code);
      if (!retry) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

// 다 쓴 임시 파일을 이름만 바꿔 끼운다 — 쓰다가 꺼져도 반쯤 쓴 파일이 남지 않는다 (실패하면 던진다)
export function writeFileAtomic(file, text, { backup = false } = {}) {
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  restrict(tmp);
  if (backup && existsSync(file)) { copyFileSync(file, `${file}.bak`); restrict(`${file}.bak`); }
  renameOver(tmp, file);
}

const amount = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
const ACTIVE = /^(main|slot-[2-4])$/;
const TAG = /^[0-9a-f]{16}$/;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseState(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }   // JSON 이 아님 = 깨진 파일
  if (!j || typeof j !== 'object' || j.v !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(String(j.day || ''))) return null;
  const video = j.video && typeof j.video === 'object' ? [amount(j.video.count), amount(j.video.seconds), amount(j.video.credits)] : [null];
  const board = j.board && typeof j.board === 'object' ? [amount(j.board.count), amount(j.board.credits)] : [null];
  if (video.includes(null) || board.includes(null)) return null;
  if (!j.jobs || typeof j.jobs !== 'object' || Array.isArray(j.jobs)) return null;
  const jobs = new Map();
  for (const [id, e] of Object.entries(j.jobs)) {
    // 번호 한 줄이 이상하다고 한도 전체를 버리지는 않는다 — 그 줄만 건너뛴다
    if (e && (e.k === 'video' || e.k === 'board') && Number.isFinite(e.at)) {
      jobs.set(id, {
        k: e.k, at: e.at, c: typeof e.c === 'string' ? e.c : '', ...(typeof e.a === 'string' && TAG.test(e.a) ? { a: e.a } : {}),
        ...(typeof e.s === 'string' && JOB_ID.test(e.s) ? { s: e.s } : {}),
      });
    }
  }
  return {
    day: j.day,
    video: { count: video[0], seconds: video[1], credits: video[2] },
    board: { count: board[0], credits: board[1] },
    active: typeof j.active === 'string' && ACTIVE.test(j.active) ? j.active : 'main',   // 모르는 값이면 1번으로 (한도는 버리지 않는다)
    jobs,
  };
}

function readOne(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { return { kind: e.code === 'ENOENT' ? 'missing' : 'bad' }; }
  const value = parseState(text);
  return value ? { kind: 'ok', value } : { kind: 'bad' };
}

export function createState({ dataDir, now = Date.now, log, limits }) {
  const file = path.join(dataDir, 'state.json');
  let data = null;        // null = 아직 읽지 않았거나 읽지 못함
  let mainGood = false;   // state.json 이 멀쩡할 때만 .bak 으로 복사한다 (깨진 파일로 멀쩡한 .bak 을 덮지 않게)

  const today = () => kstDay(now());
  const fresh = () => ({ day: today(), video: { count: 0, seconds: 0, credits: 0 }, board: { count: 0, credits: 0 }, active: 'main', jobs: new Map() });

  function load() {
    const main = readOne(file);
    const bak = main.kind === 'ok' ? null : readOne(`${file}.bak`);
    if (main.kind === 'ok') { data = main.value; mainGood = true; return { ok: true }; }
    if (bak.kind === 'ok') {
      data = bak.value; mainGood = false;
      log.warn('state restored from backup', { main: main.kind });
      return { ok: true, restored: true };
    }
    if (main.kind === 'missing' && bak.kind === 'missing') {
      data = fresh(); mainGood = false;
      log.info('state first use');
      return { ok: true, fresh: true };
    }
    data = null;
    log.error('state unreadable', { main: main.kind, backup: bak.kind });
    return { ok: false };
  }

  // 날짜가 바뀌었으면 오늘 수를 0으로 (파일에는 다음에 쓸 때 반영된다)
  function roll() {
    if (data.day === today()) return;
    data.day = today();
    data.video = { count: 0, seconds: 0, credits: 0 };
    data.board = { count: 0, credits: 0 };
  }

  function persist() {
    // active 는 1번이 아닐 때만 적는다 — 계정이 하나인 서버의 파일은 예전과 글자 하나 다르지 않다
    const text = JSON.stringify({
      v: 1, day: data.day, video: data.video, board: data.board, ...(data.active !== 'main' ? { active: data.active } : {}),
      jobs: Object.fromEntries(data.jobs),
    });
    try {
      writeFileAtomic(file, text, { backup: mainGood });
      mainGood = true;
      return true;
    } catch (e) {
      log.error('state save failed', { reason: e.code || e.name });
      return false;
    }
  }

  // 수를 바꾸고 파일에 적는다. 적지 못하면 바꾸기 전으로 되돌린다 — 메모리와 파일이 늘 같게
  function change(apply) {
    const before = { day: data.day, video: { ...data.video }, board: { ...data.board } };
    apply();
    if (persist()) return true;
    Object.assign(data, before);
    return false;
  }

  const size = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

  // 한도 확인 + 올리기 + 파일에 적기를 한 틱 안에서. CLI 를 띄우기 바로 전에 부른다
  function reserve(kind, { seconds = 0, credits = 0 } = {}) {
    if (!data) return { ok: false, code: 'save_failed' };
    roll();
    const secs = size(seconds), cost = size(credits);
    const spent = data.video.credits + data.board.credits;
    if (kind === 'video') {
      if (data.video.count >= limits.videos) return { ok: false, code: 'limit_video', limit: limits.videos, used: data.video.count };
      if (data.video.seconds + secs > limits.seconds) return { ok: false, code: 'limit_seconds', limit: limits.seconds, used: data.video.seconds };
    } else if (kind === 'board') {
      if (data.board.count >= limits.boards) return { ok: false, code: 'limit_board', limit: limits.boards, used: data.board.count };
    } else {
      return { ok: false, code: 'save_failed' };
    }
    if (limits.credits != null && spent + cost > limits.credits) return { ok: false, code: 'limit_credits', limit: limits.credits, used: spent };
    const saved = change(() => {
      if (kind === 'video') { data.video.count += 1; data.video.seconds += secs; data.video.credits += cost; }
      else { data.board.count += 1; data.board.credits += cost; }
    });
    return saved ? { ok: true, day: data.day } : { ok: false, code: 'save_failed' };
  }

  // 만들어지지 않은 것이 확실할 때 자리를 돌려준다. 날짜가 넘어갔으면(day 가 다르면) 돌려줄 자리가 없다
  function refund(kind, { seconds = 0, credits = 0, day } = {}) {
    if (!data) return false;
    roll();
    if (day && day !== data.day) return true;
    const secs = size(seconds), cost = size(credits);
    return change(() => {
      const part = kind === 'video' ? data.video : data.board;
      part.count = Math.max(0, part.count - 1);
      part.credits = Math.max(0, part.credits - cost);
      if (kind === 'video') part.seconds = Math.max(0, part.seconds - secs);
    });
  }

  function usage() {
    if (!data) return { day: today(), video: { count: 0, seconds: 0, credits: 0 }, board: { count: 0, credits: 0 } };
    roll();
    return { day: data.day, video: { ...data.video }, board: { ...data.board } };
  }

  function prune() {
    const oldest = now() - KEEP_MS;
    for (const [id, e] of data.jobs) if (e.at < oldest) data.jobs.delete(id);
    if (data.jobs.size <= KEEP_MAX) return;
    const byAge = [...data.jobs].sort((a, b) => a[1].at - b[1].at);
    for (const [id] of byAge.slice(0, data.jobs.size - KEEP_MAX)) data.jobs.delete(id);
  }

  // 이 서버로 만든 작업 번호를 적어 둔다 (콘티 목록 · 「내가 만든 것」 표시 · 어느 계정으로 다시 읽을지에 쓴다)
  // account = 만든 계정의 꼬리표 (없으면 적지 않는다 = 1번 계정) · source = 목소리 바꾸기의 원본 영상 번호 (없으면 적지 않는다)
  function remember(id, kind, clientTag = '', account = '', source = '') {
    if (!data) return false;
    const a = TAG.test(String(account || '')) ? { a: String(account) } : {};
    const s = JOB_ID.test(String(source || '')) ? { s: String(source) } : {};
    data.jobs.set(String(id), { k: kind === 'board' ? 'board' : 'video', at: now(), c: String(clientTag || ''), ...a, ...s });
    prune();
    return persist();   // 적지 못해도 이 프로세스는 기억한다 (작업은 이미 만들어졌다)
  }

  const entry = (id) => (data ? data.jobs.get(String(id)) : undefined);
  const has = (id, kind) => { const e = entry(id); return !!e && e.k === kind; };
  const tag = (id) => { const e = entry(id); return e ? e.c : null; };   // null = 이 서버로 만든 것이 아님
  const accountOf = (id) => { const e = entry(id); return e ? e.a || '' : null; };   // '' = 1번 계정(옛 기록 포함) · null = 이 서버로 만든 것이 아님
  const sourceOf = (id) => { const e = entry(id); return e && e.s ? e.s : null; };   // null = 목소리 바꾸기로 만든 것이 아님
  const hasVoices = () => { if (data) for (const e of data.jobs.values()) if (e.s) return true; return false; };
  const count = (kind) => { let n = 0; if (data) for (const e of data.jobs.values()) if (e.k === kind) n += 1; return n; };

  // 팀이 고른 계정 자리. 바꾸면 파일에 먼저 적는다 — 적지 못하면 바꾸지 않는다 (다시 켜도 같은 계정이 골라져 있게)
  const active = () => (data ? data.active : 'main');
  function setActive(id) {
    if (!data || !ACTIVE.test(String(id))) return false;
    const before = data.active;
    data.active = String(id);
    if (persist()) return true;
    data.active = before;
    return false;
  }

  // 한 계정이 오늘(한국 날짜) 만든 작업 수 — 관리자 진단(/diag)에만 보인다. 한도는 팀 전체 하나다 (usage)
  // legacy = 꼬리표 없는 기록도 이 계정 것으로 센다 (1번 계정)
  function madeToday(account, legacy = false) {
    const out = { video: 0, board: 0 };
    if (!data) return out;
    const day = today();
    for (const e of data.jobs.values()) {
      if (kstDay(e.at) !== day) continue;
      if (e.a ? e.a === account : legacy) out[e.k] += 1;
    }
    return out;
  }

  return { load, ok: () => data !== null, reserve, refund, usage, remember, has, tag, accountOf, sourceOf, hasVoices, count, active, setActive, madeToday, file };
}
