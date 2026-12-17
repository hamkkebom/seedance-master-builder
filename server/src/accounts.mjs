// Higgsfield 계정 여러 개 — 팀 전체가 함께 쓰는 「지금 고른 계정」 하나와, 계정마다 따로 도는 로그인 · 프로그램 줄.
// 지키는 것
//   · 요청이 쓸 계정은 요청이 들어온 순간(통행증 확인 직후)에 정해지고, 그 요청이 끝날 때까지 바뀌지 않는다
//   · 만들기가 접수 중이거나, 결과를 모르는 만들기(504)가 막혀 있는 동안에는 계정을 바꾸지 않는다
//     (A 에서 결과 모름 → B 로 바꿈 → 목록에 안 보여 다시 누름 → B 에서 또 결제, 를 막는다)
//   · 하루 한도는 팀 전체 하나다 — 계정마다 따로 두면 하루에 쓸 수 있는 양이 조용히 늘어난다
//   · 고른 계정은 state.json 에 적는다. 적지 못하면 바꾸지 않는다 (다시 켜도 같은 계정)
//   · 사람별 계정(통행증 mk2)은 「팀이 고른 계정」을 쓰지도 바꾸지도 않는다 — 서버의 계정 가운데 그 사람이 요청마다 고른다
//   · 계정을 더하고 빼는 일은 관리자가 서버 변수로만 한다 (메이커에서는 고르기만)
import { createHash } from 'node:crypto';
import path from 'node:path';
import { BusyError } from './cli.mjs';
import { EXTRA_SLOTS } from './config.mjs';
import { describeError } from './log.mjs';
import { maskEmail, parseSeed, readHistory, readMarker } from './login.mjs';
import { AppError, fail, fixFor, textOf } from './messages.mjs';

// 작업 기록에 남기는 계정 꼬리표 — 이메일 sha256 앞 16자 (이메일은 남기지 않는다)
export const accountTag = (email) => {
  const e = String(email || '').trim().toLowerCase();
  return e ? createHash('sha256').update(e).digest('hex').slice(0, 16) : '';
};

// 정해 둔 작업공간이 있는 계정은 그 작업공간의 크레딧을 보여 준다 (도우미와 같다)
export const creditsOf = (slot, a) => (slot.workspace && a.workspace.credits != null ? a.workspace.credits : a.credits);

// slots: [{ n, id, account, workspace, seedSecret, issues, hash, cli, reader, login }] — 1번(main)이 맨 앞
export function createAccounts({ base, slots, state, replay, log, now = Date.now, unknownBlockMs = 120_000 }) {
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  let activeId = slots[0].id;
  let creating = 0;          // 접수 중인 만들기 (요청이 들어온 때부터 프로그램이 끝날 때까지)
  let unknownUntil = 0;      // 결과를 모르게 끝난 만들기가 있으면, 그 프로그램이 끝난 때부터 2분 동안 계정을 바꾸지 않는다
  let booting = null, finished = false;

  const active = () => byId.get(activeId) || slots[0];
  const multi = () => slots.length > 1;

  // 같은 씨앗이 두 자리 변수에 들어 있으면 그 자리들의 id
  function duplicateSeeds() {
    const seen = new Map(), dup = new Set();
    for (const slot of slots) {
      const seed = parseSeed(slot.seedSecret);
      if (!seed) continue;
      if (seen.has(seed.id)) { dup.add(slot.id); dup.add(seen.get(seed.id)); } else seen.set(seed.id, slot.id);
    }
    return dup;
  }

  // 지금 설정에 없는 번호의 로그인 폴더(뺀 계정의 hf-n) — 그 자리가 쓴 씨앗을 다른 번호에 넣어도 다시 쓰지 않게 이것도 본다
  function looseFolders() {
    const dataDir = path.dirname(slots[0].cli.paths.dir);
    return EXTRA_SLOTS.filter((n) => !slots.some((slot) => slot.n === n)).map((n) => path.join(dataDir, `hf-${n}`));
  }

  async function boot() {
    try { await base.boot(slots); } finally { base.markBooted(); }
    if (base.blocking.size) return;
    const saved = state.active();
    if (byId.has(saved)) activeId = saved;
    else {
      // 그 계정을 뺐다 → 1번으로 돌아가고 파일에서도 지운다 (나중에 같은 번호에 다른 계정을 넣어도 저절로 골라지지 않게)
      log.warn('chosen account is not configured: using the first account', { account: saved });
      if (!state.setActive(slots[0].id)) log.error('chosen account not reset', { account: saved });
    }
    const dup = duplicateSeeds();
    const sheet = (id, dir) => ({ id, history: readHistory(path.join(dir, 'seed-history.json')), probing: readMarker(path.join(dir, 'candidate')) });
    const loose = looseFolders();
    // 고른 계정을 먼저 켠다 (나머지 계정의 확인이 느려도 팀이 바로 쓸 수 있게). 한 번에 하나씩인 것은 그대로다
    for (const slot of [active(), ...slots.filter((other) => other !== active())]) {
      // 다른 자리들이 이 씨앗을 이미 가렸는지 (차례로 켜므로 앞 자리가 방금 쓴 것도 보인다)
      const others = [
        ...slots.filter((other) => other !== slot).map((other) => sheet(other.id, other.cli.paths.dir)),
        ...loose.map((dir) => sheet(path.basename(dir), dir)),
      ];
      try { await slot.login.boot({ duplicate: dup.has(slot.id), others }); } catch (e) {
        if (!(e instanceof BusyError)) log.error('boot failed', describeError(e));
      } finally { slot.login.finishBoot(); }
    }
  }

  function phase() {
    if (base.draining()) return 'draining';
    if (!finished) return 'starting';
    return active().login.problems('read').length ? 'degraded' : 'ready';
  }

  function start() {
    if (!booting) {
      booting = boot()
        .catch((e) => { if (!(e instanceof BusyError)) log.error('boot failed', describeError(e)); })
        .finally(() => {
          for (const slot of slots) slot.login.finishBoot();
          finished = true;
          log.info('boot finished', { phase: phase(), problems: active().login.problems('create') });
        });
    }
    return booting;
  }

  /* ---------- 문 ---------- */
  // GET /accounts: 계정이 하나면 예전처럼 그 계정의 문제로 막고, 여럿이면 모두에 걸린 문제로만 막는다
  const listGate = () => (multi() ? base.problems('read')[0] || null : slots[0].login.gate('read'));
  // POST /accounts/select (계정이 여럿일 때만 있는 경로): 모두에 걸린 문제 + 꺼지는 중
  function selectGate() {
    const list = base.problems('read');
    if (base.draining()) list.push('draining');
    return list[0] || null;
  }

  /* ---------- 목록 · 고르기 ---------- */
  async function itemOf(slot, current, soft = multi(), show = maskEmail) {
    const tail = { main: slot.n === 1, active: slot.id === current };
    const off = (problem) => ({ id: slot.id, account: show(slot.account), credits: null, signedIn: false, ok: false, ...tail, problem });
    const blocked = slot.login.gate('read');
    if (blocked) return off(blocked);
    try {
      const a = await slot.login.account();
      return { id: slot.id, account: show(a.email), credits: creditsOf(slot, a), signedIn: true, ok: true, ...tail };
    } catch (e) {
      if (!soft || !(e instanceof AppError)) throw e;   // 공용 로그인에서 하나뿐이면 예전처럼 그 오류로 답한다
      return off(e.code);
    }
  }

  /* ---------- 사람별 계정 ---------- */
  // 중계 서버가 크레딧이 있는 사람에게 준다: allAccounts(모든 계정) 또는 accounts(마스터가 정해 준 계정의 꼬리표). 자리 번호가 아니라 꼬리표라, 같은 번호에 다른 계정을 넣어도 따라가지 않는다
  const canUse = (user, slot) => !!slot.hash && (user.allAccounts || user.accounts.includes(slot.hash));
  const allowed = (user) => slots.filter((slot) => canUse(user, slot));

  // 이 사람의 목록에 합쳐 보일 계정들의 ctx: 이 요청의 계정 + 지금 읽을 수 있는 나머지
  const readable = (user, ctx) => [ctx, ...allowed(user).filter((slot) => slot.ctx !== ctx && !slot.login.gate('read')).map((slot) => slot.ctx)];

  // 이 요청이 쓸 계정 → { slot } 또는 { code }. wanted = 메이커가 고른 자리. must = 만들기(여러 개면 꼭 골라야 한다)
  function pick(user, wanted, must) {
    const mine = allowed(user);
    if (!mine.length) return { code: user.accounts.length ? 'account_gone' : 'account_none' };
    if (wanted) {
      const slot = mine.find((one) => one.id === wanted);
      return slot ? { slot } : { code: 'account_not_yours' };   // 없는 자리와 쓸 수 없는 자리를 가르지 않는다
    }
    return must && mine.length > 1 ? { code: 'account_choose' } : { slot: mine[0] };
  }

  async function listFor(user, wanted) {
    const mine = allowed(user);
    const current = (mine.find((slot) => slot.id === wanted) || mine[0] || { id: '' }).id;
    const items = await Promise.all(mine.map((slot) => itemOf(slot, current, true)));
    return { items, active: current, max: mine.length, adding: false, addError: '', personal: true };
  }

  // 사람이 고른 계정이 쓸 만한지만 본다 (팀이 고른 계정은 그대로 둔다 — 고른 것은 그 사람의 브라우저가 기억한다)
  function selectFor(user, id) {
    const picked = pick(user, String(id || ''), true);
    if (picked.code) throw fail(picked.code);
    if (picked.slot.login.gate('read')) throw fail('account_not_ready');
    return { ok: true, active: picked.slot.id };
  }

  // 결과를 모르는 만들기가 있으면 그 사람은 2분 동안 다른 계정으로 만들지 못한다 (못 본 채 다른 계정에서 또 결제하지 않게)
  const unsure = new Map();   // 누구 → { slot, until }
  function noteUnknownFor(who, slot) {
    for (const [key, row] of unsure) if (row.until <= now()) unsure.delete(key);
    unsure.set(who, { slot, until: now() + unknownBlockMs });
  }
  const unsureElsewhere = (who, slot) => { const row = unsure.get(who); return !!row && row.until > now() && row.slot !== slot; };

  // 관리자 화면(마스터만): 모든 계정과 꼬리표. 어느 계정인지 알아보게 이메일을 가리지 않는다 (2026-12-17 사용자 결정) — 다른 답과 로그는 그대로 가린다
  async function listAll() {
    const items = await Promise.all(slots.map((slot) => itemOf(slot, activeId, true, (email) => String(email || ''))));
    return { items: items.map(({ active: _active, main: _main, ...item }, i) => ({ ...item, number: slots[i].n, tag: slots[i].hash })) };
  }

  // 도우미 v7 의 /accounts 와 같은 모양 (계정을 더하는 창은 없다: adding 은 늘 false)
  async function list() {
    const current = activeId;
    const items = await Promise.all(slots.map((slot) => itemOf(slot, current)));
    return { items, active: current, max: slots.length, adding: false, addError: '' };
  }

  function select(id, who) {
    const target = byId.get(String(id || ''));
    if (!target) throw fail('account_unknown');
    if (target.id === activeId) return { ok: true, active: activeId };
    if (creating > 0) throw fail('account_busy');
    if (replay.unsettled() || now() < unknownUntil) throw fail('account_check_first');
    const blocked = target.login.gate('read');
    if (blocked) {
      log.warn('account not selected', { to: target.id, problem: blocked, who });
      throw fail('account_not_ready');
    }
    if (!state.setActive(target.id)) throw fail('account_save_failed');
    const from = activeId;
    activeId = target.id;
    log.info('account selected', { from, to: target.id, who });
    return { ok: true, active: activeId };
  }

  // 만들기 하나가 접수되는 동안 잡아 두는 표 — 돌려받은 함수를 한 번 부르면 풀린다
  function hold() {
    creating += 1;
    let released = false;
    return () => { if (!released) { released = true; creating -= 1; } };
  }

  // 만들기가 결과를 모르게 끝났다 (프로그램이 끝난 때) — 504 를 먼저 보냈어도 여기서부터 다시 2분
  function noteUnknown() { unknownUntil = Math.max(unknownUntil, now() + unknownBlockMs); }

  // 작업을 만든 계정: undefined = 이 서버로 만든 것이 아님 · null = 만든 계정이 지금 서버에 없다 · 그 밖 = 그 계정
  function ownerOf(jobId) {
    const tag = state.accountOf(jobId);
    if (tag === null) return undefined;
    if (tag === '') return slots[0];   // 꼬리표가 없는 옛 기록 = 1번 계정
    return slots.find((slot) => slot.hash === tag) || null;
  }

  // 관리자 진단: 계정마다 문제 · 로그인 · 씨앗 · 오늘 만든 수 (한도는 팀 전체 하나 — usage)
  function diagAccounts() {
    return slots.map((slot) => {
      const info = slot.login.diag();
      return {
        id: slot.id, account: maskEmail(slot.account), active: slot.id === activeId,
        problems: slot.login.problems('create').map((code) => ({ code, message: textOf(code), fix: fixFor(code, slot.n) })),
        login: info.login, seed: info.seed, ...(info.workspaces ? { workspaces: info.workspaces } : {}),
        madeToday: state.madeToday(slot.hash, slot.n === 1),
        ...(slot.issues.length ? { configIssues: [...slot.issues] } : {}),
      };
    });
  }

  return {
    start, phase, active, multi, list, select, canUse, allowed, readable, pick, listFor, selectFor, listAll, noteUnknownFor, unsureElsewhere, hold, noteUnknown, ownerOf, listGate, selectGate, diagAccounts, slots,
    activeId: () => activeId,
    count: () => slots.length,
    creating: () => creating,
    stop() { for (const slot of slots) slot.login.stop(); },
  };
}
