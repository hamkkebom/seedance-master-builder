// 오늘 만든 수 · 작업 번호 기록(state.json) 시험 — spec 6.2, 9.2 의 T5(상태 쪽).
// 지키려는 것: 돈과 이어진 숫자는 「모르는 채로 0부터」 세지 않는다. 쓰다가 꺼져도 반쯤 쓴 파일이 남지 않는다.
// 대부분은 createState 를 직접 만들어 본다(빠르다). 맨 아래 몇 개만 서버를 띄워 「읽지 못하면 아무것도 띄우지 않는다」를 본다.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { createState } from '../src/state.mjs';
import { createClock, kstDay, makeState, startServer } from './helpers/harness.mjs';
import { collectLog, modeOf, removeDir, runStub, tempDir } from './helpers/login-util.mjs';

const DAY = 86_400_000;
const NOON_KST = Date.UTC(2026, 11, 3, 3, 0, 0);   // 2026-12-03 12:00 (한국)
const LIMITS = { videos: 3, seconds: 30, boards: 2, credits: null, jobCredits: null };
const ID = (n) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATE_TEXT = '서버가 오늘 만든 수를 읽지 못해 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-2)';   // spec 4.4

// 임시 자료 폴더 + 멈춘 시계 + 로그 모으기. open() 은 같은 폴더를 보는 새 state (= 서버를 다시 켠 것)
function setup(t, { limits = {}, startAt = NOON_KST } = {}) {
  const dir = tempDir('state');
  t.after(() => removeDir(dir));
  const clock = createClock({ startAt, frozen: true });
  const sink = collectLog();
  const file = path.join(dir, 'state.json');
  return {
    dir, clock, sink, file, bak: `${file}.bak`, tmp: `${file}.tmp`,
    open: (more = {}) => createState({ dataDir: dir, now: clock.now, log: sink.log, limits: { ...LIMITS, ...limits, ...more } }),
    read: () => JSON.parse(readFileSync(file, 'utf8')),
    text: (which = file) => readFileSync(which, 'utf8'),
  };
}
const loaded = (env, more) => { const state = env.open(more); assert.equal(state.load().ok, true, '읽기가 성공해야 해요'); return state; };
const counts = (state) => { const u = state.usage(); return { video: u.video, board: u.board }; };
const ZERO = { video: { count: 0, seconds: 0, credits: 0 }, board: { count: 0, credits: 0 } };

/* ---------- 처음 · 모양 ---------- */
test('파일이 없으면 빈 상태로 시작하고 「first use」를 남긴다', (t) => {
  const env = setup(t);
  const state = env.open();
  const result = state.load();
  assert.equal(result.ok, true);
  assert.equal(state.ok(), true);
  assert.deepEqual(state.usage(), { day: '2026-12-03', ...ZERO });
  assert.ok(env.sink.lines.some((line) => /first use/i.test(line.msg)), `「first use」 로그가 없어요: ${env.sink.text()}`);
  assert.equal(env.sink.lines.filter((line) => line.level === 'error').length, 0, '처음 켜는 것은 오류가 아니에요');
});

test('reserve 는 돌아오기 전에 이미 파일에 적혀 있다 (한 틱) — 파일 모양은 spec 6.2 그대로', (t) => {
  const env = setup(t);
  const state = loaded(env);
  const result = state.reserve('video', { seconds: 5, credits: 35 });
  assert.equal(typeof result.then, 'undefined', 'reserve 는 약속(Promise)이 아니라 바로 답해야 해요');
  assert.equal(result.ok, true);
  // await 한 번 없이 바로 읽는다 — 띄우기 직전에 올린 수가 디스크에 있어야 꺼져도 잃지 않는다
  assert.deepEqual(env.read(), { v: 1, day: '2026-12-03', video: { count: 1, seconds: 5, credits: 35 }, board: { count: 0, credits: 0 }, jobs: {} });
  assert.equal(state.reserve('board', { credits: 2 }).ok, true);
  assert.deepEqual(env.read(), { v: 1, day: '2026-12-03', video: { count: 1, seconds: 5, credits: 35 }, board: { count: 1, credits: 2 }, jobs: {} });
  assert.deepEqual(state.usage(), { day: '2026-12-03', video: { count: 1, seconds: 5, credits: 35 }, board: { count: 1, credits: 2 } });
});

test('usage() 가 돌려준 것을 바꿔도 안쪽 수는 바뀌지 않는다', (t) => {
  const env = setup(t);
  const state = loaded(env);
  state.reserve('video', { seconds: 5, credits: 1 });
  const seen = state.usage();
  seen.video.count = 0;
  seen.board.count = 99;
  assert.deepEqual(counts(state), { video: { count: 1, seconds: 5, credits: 1 }, board: { count: 0, credits: 0 } });
});

/* ---------- 한도 ---------- */
test('영상 수 한도: 꽉 차면 limit_video — 수도 파일도 그대로', (t) => {
  const env = setup(t, { limits: { videos: 2 } });
  const state = loaded(env);
  assert.equal(state.reserve('video', { seconds: 4 }).ok, true);
  assert.equal(state.reserve('video', { seconds: 4 }).ok, true);
  const before = env.text();
  const refused = state.reserve('video', { seconds: 4 });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'limit_video');
  assert.equal(env.text(), before, '거절한 요청은 파일을 바꾸지 않아요');
  assert.equal(state.usage().video.count, 2);
  assert.equal(state.reserve('board', {}).ok, true, '영상 한도는 콘티를 막지 않아요');
});

test('영상 길이 한도: 넘으면 limit_seconds, 딱 맞게는 된다', (t) => {
  const env = setup(t, { limits: { videos: 10, seconds: 10 } });
  const state = loaded(env);
  assert.equal(state.reserve('video', { seconds: 6 }).ok, true);
  const refused = state.reserve('video', { seconds: 5 });   // 6 + 5 > 10
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'limit_seconds');
  assert.deepEqual(state.usage().video, { count: 1, seconds: 6, credits: 0 });
  assert.equal(state.reserve('video', { seconds: 4 }).ok, true, '6 + 4 = 10 은 한도 안이에요');
  assert.equal(state.reserve('video', { seconds: 4 }).code, 'limit_seconds');
  assert.deepEqual(state.usage().video, { count: 2, seconds: 10, credits: 0 });
});

test('콘티 수 한도: 꽉 차면 limit_board — 영상은 계속 된다', (t) => {
  const env = setup(t, { limits: { boards: 1 } });
  const state = loaded(env);
  assert.equal(state.reserve('board', { credits: 2 }).ok, true);
  const refused = state.reserve('board', { credits: 2 });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'limit_board');
  assert.deepEqual(state.usage().board, { count: 1, credits: 2 });
  assert.equal(state.reserve('video', { seconds: 4 }).ok, true);
});

test('크레딧 한도(켰을 때): 영상 + 콘티의 합으로 센다, 딱 맞게는 된다', (t) => {
  const env = setup(t, { limits: { videos: 10, seconds: 1000, boards: 10, credits: 100 } });
  const state = loaded(env);
  assert.equal(state.reserve('video', { seconds: 5, credits: 60 }).ok, true);
  const refused = state.reserve('board', { credits: 50 });   // 60 + 50 > 100 — 종류가 달라도 합친다
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'limit_credits');
  assert.deepEqual(state.usage().board, { count: 0, credits: 0 });
  assert.equal(state.reserve('board', { credits: 40 }).ok, true, '60 + 40 = 100 은 한도 안이에요');
  assert.equal(state.reserve('video', { seconds: 5, credits: 1 }).code, 'limit_credits');
  assert.deepEqual(counts(state), { video: { count: 1, seconds: 5, credits: 60 }, board: { count: 1, credits: 40 } });
});

test('크레딧 한도를 켜지 않았으면(null) 크레딧으로는 막지 않는다', (t) => {
  const env = setup(t, { limits: { videos: 5, seconds: 1000, credits: null } });
  const state = loaded(env);
  for (let i = 0; i < 3; i += 1) assert.equal(state.reserve('video', { seconds: 5, credits: 1_000_000 }).ok, true);
  assert.equal(state.usage().video.credits, 3_000_000);
});

test('한도 0 은 「하나도 못 만든다」다 (0 을 「끔」으로 읽지 않는다)', (t) => {
  const env = setup(t, { limits: { videos: 0, boards: 0 } });
  const state = loaded(env);
  assert.equal(state.reserve('video', { seconds: 4 }).code, 'limit_video');
  assert.equal(state.reserve('board', {}).code, 'limit_board');
  assert.deepEqual(counts(state), ZERO);
});

/* ---------- 돌려주기 ---------- */
test('refund: 자리 · 길이 · 크레딧을 돌려주고 파일에 적는다. 0 아래로는 내려가지 않는다', (t) => {
  const env = setup(t);
  const state = loaded(env);
  state.reserve('video', { seconds: 5, credits: 35 });
  state.reserve('video', { seconds: 8, credits: 50 });
  state.reserve('board', { credits: 2 });
  state.refund('video', { seconds: 8, credits: 50 });
  assert.deepEqual(counts(state), { video: { count: 1, seconds: 5, credits: 35 }, board: { count: 1, credits: 2 } });
  assert.deepEqual(env.read().video, { count: 1, seconds: 5, credits: 35 }, '돌려준 것도 파일에 적혀야 해요');
  state.refund('board', { credits: 2 });
  assert.deepEqual(env.read().board, { count: 0, credits: 0 });
  // 더 돌려줘도(같은 실패를 두 번 처리하는 실수) 음수가 되지 않는다 — 음수가 되면 한도보다 더 만들 수 있게 된다
  state.refund('video', { seconds: 5, credits: 35 });
  state.refund('video', { seconds: 5, credits: 35 });
  state.refund('board', { credits: 2 });
  assert.deepEqual(counts(state), ZERO);
  assert.deepEqual({ video: env.read().video, board: env.read().board }, ZERO);
});

test('refund 뒤에는 그 자리를 다시 쓸 수 있다 (한도에 딱 걸린 때)', (t) => {
  const env = setup(t, { limits: { videos: 1, seconds: 10 } });
  const state = loaded(env);
  assert.equal(state.reserve('video', { seconds: 10 }).ok, true);
  assert.equal(state.reserve('video', { seconds: 4 }).code, 'limit_video');
  state.refund('video', { seconds: 10 });
  assert.equal(state.reserve('video', { seconds: 10 }).ok, true);
  assert.deepEqual(state.usage().video, { count: 1, seconds: 10, credits: 0 });
});

/* ---------- 날짜 (한국 시간) ---------- */
test('날짜는 한국 자정(15:00 UTC)에 바뀌고, 그때 오늘 수가 0 이 된다', (t) => {
  const env = setup(t, { limits: { videos: 1 }, startAt: Date.UTC(2026, 11, 3, 14, 59, 59, 999) });
  const state = loaded(env);
  assert.equal(state.usage().day, '2026-12-03');
  assert.equal(state.reserve('video', { seconds: 5, credits: 9 }).ok, true);
  assert.equal(state.reserve('video', { seconds: 5 }).code, 'limit_video');
  env.clock.advance(1);   // 15:00:00.000Z = 한국 12월 4일 0시
  assert.deepEqual(state.usage(), { day: '2026-12-04', ...ZERO });
  assert.equal(state.reserve('video', { seconds: 5 }).ok, true, '날이 바뀌면 다시 만들 수 있어요');
  assert.equal(env.read().day, '2026-12-04');
  assert.deepEqual(env.read().video, { count: 1, seconds: 5, credits: 0 });
});

test('어제 날짜의 파일로 켜면 오늘 수는 0, 작업 번호는 그대로', (t) => {
  const env = setup(t);
  writeFileSync(env.file, JSON.stringify(makeState({
    day: '2026-12-02', video: { count: 3, seconds: 30, credits: 100 }, board: { count: 2, credits: 4 },
    jobs: { [ID(1)]: { k: 'board', at: NOON_KST - DAY, c: 'aaaa1111' } },
  })));
  const state = loaded(env);
  assert.deepEqual(state.usage(), { day: '2026-12-03', ...ZERO });
  assert.equal(state.has(ID(1), 'board'), true, '어제 만든 콘티도 「이 서버로 만든 것」이에요');
  assert.equal(state.reserve('video', { seconds: 5 }).ok, true);
  assert.equal(env.read().day, '2026-12-03');
  assert.deepEqual(Object.keys(env.read().jobs), [ID(1)]);
});

test('자정을 넘겨 돌려주는 어제 자리는 오늘 수를 줄이지 않는다', (t) => {
  const env = setup(t, { limits: { videos: 1 }, startAt: Date.UTC(2026, 11, 3, 14, 59, 58) });
  const state = loaded(env);
  const yesterday = state.reserve('video', { seconds: 5, credits: 35 });
  assert.equal(yesterday.ok, true);
  env.clock.advance(5000);   // 자정이 지났다
  assert.equal(state.reserve('video', { seconds: 5, credits: 35 }).ok, true);
  // 어제 띄운 요청이 이제 실패로 끝났다 → reserve 가 준 것을 그대로 들고 돌려준다
  state.refund('video', { seconds: 5, credits: 35, ...yesterday });
  assert.deepEqual(state.usage().video, { count: 1, seconds: 5, credits: 35 }, '오늘 한 자리는 여전히 쓰는 중이에요');
  assert.equal(state.reserve('video', { seconds: 5 }).code, 'limit_video', '어제 자리를 돌려받아 오늘 하나 더 만들 수는 없어요');
});

test('서버 시간대(TZ)가 무엇이든 한국 날짜로 센다', { timeout: 60_000 }, async (t) => {
  const at = Date.UTC(2026, 11, 3, 15, 30, 0);   // 한국 12월 4일 00:30 · UTC 12월 3일 15:30
  const runs = [];
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {   // UTC+14 (이미 4일 05:30) · UTC-11 (아직 3일 04:30)
    const dir = tempDir('state-tz');
    t.after(() => removeDir(dir));
    const run = await runStub('kst-day', [dir, String(at)], { env: { TZ: zone } });
    assert.equal(run.code, 0, `자식 프로그램이 실패했어요 (${zone}): ${run.stderr}`);
    runs.push({ zone, ...JSON.parse(run.stdout.trim().split('\n').pop()) });
  }
  assert.notEqual(runs[0].offset, runs[1].offset, `시간대가 실제로 달라야 뜻이 있는 시험이에요: ${JSON.stringify(runs)}`);
  for (const run of runs) {
    assert.equal(run.reserved, true, JSON.stringify(run));
    assert.equal(run.day, '2026-12-04', `${run.zone}: usage().day`);
    assert.equal(run.fileDay, '2026-12-04', `${run.zone}: state.json 의 day`);
  }
  assert.equal(kstDay(at), '2026-12-04');
});

/* ---------- 쓰기 (임시 파일 → .bak → 이름 바꾸기) ---------- */
test('쓸 때마다: 임시 파일은 남지 않고, .bak 은 바로 앞의 내용이다', (t) => {
  const env = setup(t);
  const state = loaded(env);
  state.reserve('video', { seconds: 4, credits: 1 });
  const first = env.text();
  assert.equal(existsSync(env.tmp), false, 'state.json.tmp 가 남아 있어요');
  state.reserve('video', { seconds: 5, credits: 2 });
  const second = env.text();
  assert.notEqual(second, first);
  assert.equal(env.text(env.bak), first, '.bak 은 한 번 앞의 state.json 이어야 해요');
  state.remember(ID(1), 'video', 'abcd1234');
  assert.equal(env.text(env.bak), second);
  state.refund('video', { seconds: 5, credits: 2 });
  assert.equal(existsSync(env.tmp), false);
  JSON.parse(env.text());   // 언제 읽어도 온전한 JSON
  JSON.parse(env.text(env.bak));
});

test('권한: state.json · state.json.bak 은 0600 (Windows 는 건너뛴다)', (t) => {
  const env = setup(t);
  const state = loaded(env);
  state.reserve('video', { seconds: 4 });
  state.reserve('video', { seconds: 4 });
  assert.equal(existsSync(env.bak), true);
  if (process.platform === 'win32') return;   // spec 0: 권한 확인은 Windows 가 아닐 때만
  assert.equal(modeOf(env.file), 0o600, `state.json 권한: ${modeOf(env.file).toString(8)}`);
  assert.equal(modeOf(env.bak), 0o600, `state.json.bak 권한: ${modeOf(env.bak).toString(8)}`);
});

test('쓰다가 꺼져 남은 state.json.tmp(쓰레기)는 읽기도 쓰기도 막지 않는다', (t) => {
  const env = setup(t);
  writeFileSync(env.file, JSON.stringify(makeState({ day: '2026-12-03', video: { count: 1, seconds: 5, credits: 0 } })));
  writeFileSync(env.tmp, '{"v":1,"day":"2026-12-03","video":{"count":99');   // 반쯤 쓴 것
  const state = loaded(env);
  assert.equal(state.usage().video.count, 1, '임시 파일의 내용을 믿으면 안 돼요');
  assert.equal(state.reserve('video', { seconds: 5 }).ok, true);
  assert.equal(env.read().video.count, 2);
  assert.equal(existsSync(env.tmp), false);
});

test('적지 못하면 save_failed — 수는 올리지 않는다 (메모리와 파일이 늘 같게)', (t) => {
  const env = setup(t);
  const state = loaded(env);
  assert.equal(state.reserve('video', { seconds: 5, credits: 3 }).ok, true);
  rmSync(env.dir, { recursive: true, force: true });   // 볼륨이 사라졌다 → 더는 쓸 수 없다
  const refused = state.reserve('video', { seconds: 5, credits: 3 });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'save_failed');
  assert.deepEqual(state.usage().video, { count: 1, seconds: 5, credits: 3 }, '적지 못한 것은 세지도 않아요');
  assert.equal(state.reserve('board', { credits: 2 }).code, 'save_failed');
  assert.deepEqual(state.usage().board, { count: 0, credits: 0 });
  mkdirSync(env.dir, { recursive: true });               // 다시 쓸 수 있게 되면 이어서 센다
  assert.equal(state.reserve('video', { seconds: 5, credits: 3 }).ok, true);
  assert.deepEqual(env.read().video, { count: 2, seconds: 10, credits: 6 });
});

/* ---------- 읽기 (깨진 파일 · .bak) ---------- */
const GOOD_BAK = () => makeState({ day: '2026-12-03', video: { count: 2, seconds: 13, credits: 70 }, board: { count: 1, credits: 2 }, jobs: { [ID(7)]: { k: 'video', at: NOON_KST - 1000, c: '' } } });
const BROKEN = {
  '잘린 JSON': '{"v":1,"day":"2026-12-03","video":{"count":2',
  '빈 파일': '',
  'JSON 이지만 객체가 아님': '[1,2,3]',
  'null': 'null',
  '버전이 다름': JSON.stringify({ ...makeState({ day: '2026-12-03' }), v: 2 }),
  'day 가 없음': JSON.stringify({ v: 1, video: { count: 0, seconds: 0, credits: 0 }, board: { count: 0, credits: 0 }, jobs: {} }),
  'day 가 날짜가 아님': JSON.stringify({ ...makeState(), day: '12/03/2026' }),
  'video 가 없음': JSON.stringify({ v: 1, day: '2026-12-03', board: { count: 0, credits: 0 }, jobs: {} }),
  '수가 음수': JSON.stringify(makeState({ day: '2026-12-03', video: { count: -1, seconds: 0, credits: 0 } })),
  '수가 글자': JSON.stringify(makeState({ day: '2026-12-03', video: { count: '2', seconds: 0, credits: 0 } })),
  'board.count 가 없음': JSON.stringify({ v: 1, day: '2026-12-03', video: { count: 0, seconds: 0, credits: 0 }, board: { credits: 0 }, jobs: {} }),
  'jobs 가 배열': JSON.stringify({ ...makeState({ day: '2026-12-03' }), jobs: [] }),
};

test('state.json 이 깨졌어도 .bak 이 멀쩡하면 거기서 이어서 센다', async (t) => {
  for (const [name, text] of Object.entries(BROKEN)) {
    await t.test(name, (t2) => {
      const env = setup(t2);
      writeFileSync(env.file, text);
      writeFileSync(env.bak, JSON.stringify(GOOD_BAK()));
      const state = env.open();
      assert.equal(state.load().ok, true, '.bak 에서 살려야 해요');
      assert.deepEqual(state.usage(), { day: '2026-12-03', video: { count: 2, seconds: 13, credits: 70 }, board: { count: 1, credits: 2 } });
      assert.equal(state.has(ID(7), 'video'), true);
      assert.equal(state.reserve('video', { seconds: 5, credits: 1 }).ok, true);
      assert.equal(state.reserve('video', { seconds: 5 }).code, 'limit_video', '살린 수(2) + 1 = 한도 3');
      assert.deepEqual(env.read().video, { count: 3, seconds: 18, credits: 71 }, '살린 뒤 첫 쓰기로 state.json 이 다시 온전해져요');
    });
  }
});

test('state.json 이 멀쩡하면 .bak 은 보지 않는다 (.bak 이 쓰레기여도)', (t) => {
  const env = setup(t);
  writeFileSync(env.file, JSON.stringify(makeState({ day: '2026-12-03', video: { count: 1, seconds: 5, credits: 0 } })));
  writeFileSync(env.bak, 'not json at all');
  const state = env.open();
  assert.equal(state.load().ok, true);
  assert.equal(state.usage().video.count, 1);
  assert.equal(state.reserve('video', { seconds: 5 }).ok, true);
  assert.equal(JSON.parse(env.text(env.bak)).video.count, 1, '다음 쓰기에서 .bak 도 다시 온전해져요');
});

test('둘 다 읽지 못하면 닫힌 채로 멈춘다 — 아무것도 세지 않고, 깨진 파일을 0 으로 덮어쓰지도 않는다', async (t) => {
  for (const [name, text] of Object.entries(BROKEN)) {
    await t.test(name, (t2) => {
      const env = setup(t2);
      const bakText = text === '' ? '   ' : `${text} `;   // .bak 도 다른 모양으로 깨져 있다
      writeFileSync(env.file, text);
      writeFileSync(env.bak, bakText);
      const state = env.open();
      assert.equal(state.load().ok, false, '둘 다 깨졌으면 읽기는 실패여야 해요');
      assert.equal(state.ok(), false);
      for (const [kind, sizes] of [['video', { seconds: 4, credits: 0 }], ['board', { credits: 0 }]]) {
        const refused = state.reserve(kind, sizes);
        assert.equal(refused.ok, false, `${kind}: 수를 모르면 만들지 않아요`);
        assert.equal(refused.code, 'save_failed');
      }
      state.refund('video', { seconds: 4 });
      state.remember(ID(1), 'video', 'abcd1234');
      assert.equal(state.has(ID(1), 'video'), false);
      assert.equal(env.text(), text, 'state.json 을 건드렸어요');
      assert.equal(env.text(env.bak), bakText, 'state.json.bak 을 건드렸어요');
      assert.equal(existsSync(env.tmp), false);
      assert.ok(env.sink.lines.some((line) => line.level === 'error'), '읽지 못한 것은 오류 로그로 남아야 해요');
    });
  }
});

test('state.json 만 사라지고 .bak 이 남았으면: 0 부터 다시 세지 않는다 (살리거나 멈춘다)', (t) => {
  const env = setup(t);
  writeFileSync(env.bak, JSON.stringify(GOOD_BAK()));
  const state = env.open();
  const result = state.load();
  if (result.ok) {
    assert.deepEqual(state.usage().video, { count: 2, seconds: 13, credits: 70 }, '오늘 이미 만든 2개를 잊으면 한도의 두 배를 쓰게 돼요');
    assert.equal(state.usage().board.count, 1);
  } else {
    assert.equal(state.reserve('video', { seconds: 4 }).ok, false);
  }
});

/* ---------- 작업 번호 기록 ---------- */
test('remember · has · tag — 번호 · 종류 · 메이커 번호(8글자)만 적는다', (t) => {
  const env = setup(t);
  const state = loaded(env);
  state.remember(ID(1), 'video', 'abcd1234');
  env.clock.advance(1000);
  state.remember(ID(2), 'board', '');
  assert.equal(state.has(ID(1), 'video'), true);
  assert.equal(state.has(ID(1), 'board'), false, '종류가 다르면 내 것이 아니에요');
  assert.equal(state.has(ID(2), 'board'), true);
  assert.equal(state.has(ID(2), 'video'), false);
  assert.equal(state.has(ID(3), 'video'), false);
  assert.equal(state.has(ID(3), 'board'), false);
  assert.equal(state.tag(ID(1)), 'abcd1234');
  assert.equal(state.tag(ID(2)), '', '메이커 번호 없이 만든 것은 빈 글자');
  assert.ok(state.tag(ID(3)) == null, '기록에 없는 번호는 빈 글자와 달라야 해요 (「남이 만든 것」과 「번호 없이 만든 것」을 가른다)');
  assert.deepEqual(env.read().jobs, {
    [ID(1)]: { k: 'video', at: NOON_KST, c: 'abcd1234' },
    [ID(2)]: { k: 'board', at: NOON_KST + 1000, c: '' },
  });
  assert.deepEqual(counts(state), ZERO, '번호를 적는 것은 오늘 수와 상관없어요');
});

test('작업 번호는 다시 켜도 남는다', (t) => {
  const env = setup(t);
  const first = loaded(env);
  first.reserve('board', { credits: 2 });
  first.remember(ID(1), 'board', 'abcd1234');
  const second = loaded(env);   // 같은 폴더로 새로 켠 서버
  assert.equal(second.has(ID(1), 'board'), true);
  assert.equal(second.tag(ID(1)), 'abcd1234');
  assert.deepEqual(second.usage().board, { count: 1, credits: 2 });
});

test('400일이 지난 번호는 지운다 (그 안쪽은 둔다)', (t) => {
  const env = setup(t);
  const state = loaded(env);
  state.remember(ID(1), 'video', '');                // 0일
  env.clock.advance(2 * DAY);
  state.remember(ID(2), 'board', 'abcd1234');        // 2일
  env.clock.advance(398 * DAY - 1000);                // ID(1) 은 400일에서 1초 모자란다
  state.remember(ID(3), 'video', '');
  assert.equal(state.has(ID(1), 'video'), true, '아직 400일이 안 됐어요');
  env.clock.advance(2000);                           // ID(1) 은 400일 + 1초
  state.remember(ID(4), 'video', '');
  assert.equal(state.has(ID(1), 'video'), false, '400일이 지난 번호가 남아 있어요');
  assert.ok(state.tag(ID(1)) == null);
  assert.equal(state.has(ID(2), 'board'), true);
  assert.deepEqual(Object.keys(env.read().jobs).sort(), [ID(2), ID(3), ID(4)].sort(), '파일에서도 지워져야 해요');
});

test('번호는 20,000개까지만 — 넘으면 가장 오래된 것부터 버린다', (t) => {
  const env = setup(t);
  const jobs = {};
  for (let i = 1; i <= 20000; i += 1) jobs[ID(i)] = { k: i % 2 ? 'video' : 'board', at: NOON_KST - (20001 - i) * 1000, c: '' };   // ID(1) 이 가장 오래됐다
  writeFileSync(env.file, JSON.stringify(makeState({ day: '2026-12-03', jobs })));
  const state = loaded(env);
  assert.equal(state.has(ID(1), 'video'), true);
  state.remember(ID(20001), 'video', 'abcd1234');
  state.remember(ID(20002), 'board', '');
  state.remember(ID(20003), 'video', '');
  const kept = Object.keys(env.read().jobs);
  assert.equal(kept.length, 20000);
  for (const gone of [1, 2, 3]) assert.equal(kept.includes(ID(gone)), false, `가장 오래된 ${gone}번이 남아 있어요`);
  for (const still of [4, 5, 19999, 20000, 20001, 20002, 20003]) assert.equal(kept.includes(ID(still)), true, `${still}번이 사라졌어요`);
  assert.equal(state.has(ID(1), 'video'), false);
  assert.equal(state.has(ID(4), 'board'), true);
  assert.equal(state.tag(ID(20001)), 'abcd1234');
});

test('파일에 프롬프트 · 사진 자리는 없다 — remember 가 받는 것은 번호 · 종류 · 표식뿐', (t) => {
  const env = setup(t);
  const state = loaded(env);
  state.reserve('video', { seconds: 5, credits: 35 });
  state.remember(ID(1), 'video', 'abcd1234');
  const saved = env.read();
  assert.deepEqual(Object.keys(saved).sort(), ['board', 'day', 'jobs', 'v', 'video']);
  assert.deepEqual(Object.keys(saved.jobs[ID(1)]).sort(), ['at', 'c', 'k']);
});

/* ---------- 서버로: 읽지 못하면 아무것도 띄우지 않는다 (T5) ---------- */
const GATED = [
  ['GET', '/account'], ['GET', '/accounts'], ['GET', '/list'],
  ['GET', '/cost?duration=5&aspect_ratio=9:16&resolution=720p'],
  ['GET', '/storyboard/cost?aspect_ratio=16:9'], ['GET', '/storyboard/list'],
  ['GET', `/storyboard/image?id=${ID(9)}`],
  ['POST', '/generate', { prompt: '바닷가를 걷는 강아지', duration: 5, aspect_ratio: '9:16', resolution: '720p' }],
  ['POST', '/storyboard', { prompt: '콘티 4컷: 바닷가, 강아지, 파도, 노을', aspect_ratio: '16:9' }],
];

test('서버: state.json 도 .bak 도 읽지 못하면 503 state — 프로그램은 한 번도 뜨지 않는다 (T5)', { timeout: 60_000 }, async (t) => {
  const broken = '{"v":1,"day":"2026-12-03","video":{"cou';
  const server = await startServer({ state: broken, stateBak: 'garbage' });
  t.after(() => server.close());
  assert.equal(server.app.phase(), 'degraded');
  for (const [method, route, body] of GATED) {
    const r = await server.request(method, route, body ? { body } : {});
    assert.equal(r.status, 503, `${method} ${route}: ${r.text}`);
    assert.deepEqual(r.json, { error: STATE_TEXT, code: 'state' }, `${method} ${route}`);
  }
  const health = await server.request('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ready, false);
  assert.equal(health.json.problems[0], 'state');
  assert.equal(health.json.notice, STATE_TEXT);
  const diag = await server.request('GET', '/diag');
  assert.equal(diag.status, 200, '진단은 멈춘 서버에서도 볼 수 있어야 해요');
  assert.equal(diag.json.problems[0].code, 'state');
  assert.equal(diag.json.problems[0].message, STATE_TEXT);
  assert.match(diag.json.problems[0].fix, /S-2/);
  assert.deepEqual(server.allCliCalls(), [], '오늘 만든 수를 모르는 서버는 --version 조차 띄우지 않아요');
  assert.equal(readFileSync(server.paths.state, 'utf8'), broken, '깨진 state.json 을 덮어썼어요 (관리자가 살릴 수 없게 돼요)');
  assert.equal(readFileSync(server.paths.stateBak, 'utf8'), 'garbage');
  assert.ok(server.lines().some((line) => line.level === 'error'), '오류 로그가 있어야 해요');
});

test('서버: state.json 이 깨졌어도 .bak 이 멀쩡하면 켜지고, 살린 수로 한도를 지킨다', { timeout: 60_000 }, async (t) => {
  const server = await startServer({
    limits: { videos: 2 },
    state: '{ broken',
    stateBak: { video: { count: 2, seconds: 10, credits: 0 } },   // 오늘 이미 한도까지 만들었다
  });
  t.after(() => server.close());
  assert.equal(server.app.phase(), 'ready', server.logText());
  const account = await server.request('GET', '/account');
  assert.equal(account.status, 200, account.text);
  assert.equal(account.json.usedToday, 2);
  assert.equal(account.json.secondsToday, 10);
  server.resetCalls();
  const create = await server.request('POST', '/generate', { body: GATED[7][2] });
  assert.equal(create.status, 429, create.text);
  assert.equal(create.json.code, 'limit_video');
  assert.equal(server.cliCommands().includes('generate create'), false, '한도가 찼는데 만들기를 띄웠어요');
});

test('서버: 파일이 하나도 없으면 처음 켠 것 — 준비되고 0 부터 센다', { timeout: 60_000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  assert.equal(server.app.phase(), 'ready', server.logText());
  assert.ok(server.lines().some((line) => /first use/i.test(line.msg)));
  const account = await server.request('GET', '/account');
  assert.equal(account.json.usedToday, 0);
  const create = await server.request('POST', '/generate', { body: GATED[7][2] });
  assert.equal(create.status, 200, create.text);
  const saved = server.files.readState();
  assert.equal(saved.v, 1);
  assert.equal(saved.day, kstDay(server.clock.now()));
  assert.equal(saved.video.count, 1);
  assert.equal(saved.video.seconds, 5);
  assert.deepEqual(saved.board, { count: 0, credits: 0 });
  assert.deepEqual(Object.keys(saved.jobs), [create.json.id]);
  assert.equal(saved.jobs[create.json.id].k, 'video');
  if (process.platform !== 'win32') assert.equal(modeOf(server.paths.state), 0o600);
});
