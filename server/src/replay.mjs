// 같은 「만들기」 요청이 두 번 접수되지 않게 하는 표 — 메모리에만, 15분, 500개까지.
// 열쇠 = 경로 + X-Request-Id (있으면) 또는 sha256(누구 + 경로 + 본문). 언제나 통행증 주인(who)별로 나눈다.
// 요청 번호에도 경로를 넣는다: 같은 번호를 영상 · 콘티에 함께 쓰면 영상의 답이 콘티로 가고 콘티는 만들어지지 않았다.
//   running  접수하는 중            → 같은 요청은 409 in_progress
//   done     작업 번호를 받음        → 첫 응답이 전해지지 못했으면 같은 요청에 그 번호를 다시 준다
//                                     전해졌으면: 본문 열쇠는 잊는다(일부러 다시 누르면 새 영상), 요청 번호 열쇠는 계속 같은 답
//   unknown  504로 답함(결과 모름)   → 2분 동안 409 check_first, 그 뒤에는 다시 해도 된다. 다른 계정(place)으로 왔으면 15분 동안 계속 막는다
//                                     (막힌 계정의 것은 목록에 다 보이지 않아, 먼저 확인하고 다시 누를 수가 없다)
//   (만들어지지 않은 것이 확실하면 줄을 지운다)
import { createHash } from 'node:crypto';

export function createReplay({ now = Date.now, ttlMs = 900_000, unknownBlockMs = 120_000, max = 500 } = {}) {
  const table = new Map();   // 열쇠 → { state, explicit, result, delivered, at }

  function keyFor({ who, route, requestId, rawBody }) {
    if (requestId) return { key: `${who}|r|${route}|${requestId}`, explicit: true };
    const digest = createHash('sha256').update(`${who}\n${route}\n`).update(rawBody || '').digest('hex');
    return { key: `${who}|d|${digest}`, explicit: false };
  }

  function prune() {
    const t = now();
    for (const [key, row] of table) if (row.state !== 'running' && t - row.at >= ttlMs) table.delete(key);
    if (table.size < max) return;
    // 꽉 찼으면 오래된 것부터 — 접수 중인 줄은 되도록 남긴다 (지우면 같은 요청이 두 번 들어갈 수 있다)
    const settled = [...table].filter(([, row]) => row.state !== 'running');
    const victims = settled.length ? settled : [...table];
    for (const [key] of victims.slice(0, table.size - max + 1)) table.delete(key);
  }

  function handle(key, row) {
    const current = () => table.get(key) === row;   // 그사이 새 요청이 이 열쇠를 차지했으면 손대지 않는다
    return {
      get state() { return row.state; },
      done(result) {
        if (!current()) return;
        Object.assign(row, { state: 'done', result, delivered: false, at: now() });
      },
      delivered() {
        if (!current() || row.state !== 'done') return;
        row.delivered = true;
        if (!row.explicit) table.delete(key);
      },
      unknown() {
        if (!current() || row.state === 'unknown') return;   // 처음 504 를 보낸 때부터 센다
        Object.assign(row, { state: 'unknown', at: now() });
      },
      remove() { if (current()) table.delete(key); },
    };
  }

  // begin 이 표에서 답할 열쇠인가 (접수 중 · 기억한 답 · 2분 막기) — 보기만 하고 아무것도 바꾸지 않는다.
  // 한도가 막 찼을 때도 이미 접수한 요청 번호에는 「한도를 다 썼어요」가 아니라 그 요청의 답을 주려고 먼저 묻는다
  const blocking = (row, place) => now() - row.at < (place === row.place ? unknownBlockMs : ttlMs);
  function has({ key }, place = '') {
    const row = table.get(key);
    if (!row) return false;
    const age = now() - row.at;
    if (row.state === 'running') return true;
    if (row.state === 'done') return age < ttlMs;
    return blocking(row, place);
  }

  // 새 요청이면 { go:true, entry }. 아니면 { go:false, code } 또는 { go:false, result, entry } (기억해 둔 답)
  function begin({ key, explicit }, place = '') {
    prune();
    const row = table.get(key);
    if (row) {
      if (row.state === 'running') return { go: false, code: 'in_progress' };
      if (row.state === 'done') return { go: false, result: row.result, entry: handle(key, row) };
      if (blocking(row, place)) return { go: false, code: 'check_first' };
    }
    const next = { state: 'running', explicit: !!explicit, result: null, delivered: false, at: now(), place };
    table.delete(key);
    table.set(key, next);
    return { go: true, entry: handle(key, next) };
  }

  // 「결과 모름」으로 막아 둔 요청이 하나라도 남아 있는가 (누구의 것이든) — 그동안은 계정을 바꾸지 않는다:
  // 바꾸면 목록에 그 작업이 안 보여 다시 누르게 되고, 새 계정에서 또 만들어진다
  function unsettled() {
    const t = now();
    for (const row of table.values()) if (row.state === 'unknown' && t - row.at < unknownBlockMs) return true;
    return false;
  }

  return { keyFor, has, begin, unsettled, size: () => table.size };
}
