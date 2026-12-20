import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, collectErrors, openMaker, passGate, writeVariant, MAKER_FILE, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 🎞 노래 영상 기획 (음악 탭 안) — 2026-12-07 사용자 결정 (인터뷰):
   자유대화와 완전히 따로 · 곡마다 따로 저장 · 노래 구간 막대 · 가사 붙여넣기 · 음악 탭에 남아 만들기 · 이 편만 다시 · 다 되면 내려받기/이어보기.
   진짜 서버·DeepSeek·수노·Higgsfield는 부르지 않는다 (가짜 응답) */
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const SONG_URL = 'https://cdn.suno.example/song-1.wav';

function makeWav(seconds, rate = 8000) {
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  return buf;
}

const lyricCut = i => ({ scene: `${i}번 장면`, dialog: '', narration: false, camera: '', light: '', sound: '', lyric: `가사 ${i}번 줄` });
const PLAN60 = {
  kind: '뮤직비디오', goal: '유튜브 쇼츠', ratio: '9:16', total: 60, songStart: 12,   // 노래 영상은 45초씩 — 1편 45초 9컷 + 2편 15초 4컷
  subject: '20대 여성', event: '노을 진 거리를 걷는다', scene: '도시 골목', dialog: '', tone: '아련함', hook: '', cta: '', ending: '뒤돌아 웃는다',
  cuts: Array.from({ length: 13 }, (_, i) => lyricCut(i + 1)), cast: [], photos: [], open: [], overrides: [],
  axes: { task: ['t2v'], lang: ['none'] }
};
const CONCEPTS = { reply: '가사를 보고 콘셉트 세 가지를 골라 봤어요: 1) 노을 산책 2) 옛 친구 3) 혼자 여행', suggestions: ['노을 산책', '옛 친구', '혼자 여행'], plan: {} };

/* 음악 탭의 곡 아래 「🎞 이 노래로 영상 기획」을 누른 것과 같다 */
async function openSongPlan(page, more = {}) {
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail })),
    Object.assign({ id: 'song-1', title: '노을 산책', url: SONG_URL, seconds: 95.3, lyrics: '[Verse]\n노을 진 거리', style: 'Korean ballad' }, more));
}
/* DeepSeek 가짜 — 받은 요청을 적고 replies 를 차례로 돌려준다 (마지막 것을 되풀이) */
/* 비평 AI 요청(시스템 글이 [비평 AI]로 시작)은 chats.critic 에 따로 적고 replies.critics 를 돌려준다 (없으면 빈 답 → 채점 건너뜀) */
function fakeAnswers(chats, replies) {
  return route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const system = String(((body.messages || [])[0] || {}).content || '');
    if (system.startsWith('[비평 AI]')) {
      chats.critic = chats.critic || [];
      chats.critic.push(body);
      const list = replies.critics || [{}];
      const answer = list[Math.min(chats.critic.length, list.length) - 1];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(answer) } }] }) });
    }
    chats.push(body);
    const reply = replies[Math.min(chats.length, replies.length) - 1];
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }] }) });
  };
}
/* 장면 채우기(메이커 구성)는 가짜로 — 편의 카드대로 메이커에 넣는다 */
async function stubComposer(page) {
  await page.evaluate(() => {
    window.runAIComposer = async (apiKey, model, request, opts) => {
      const plan = opts.plan;
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'kdrama').full, plan.axes, { duration: [plan.duration], lang: ['none'] });
      const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
      content.subject = '名叫徐妍的二十多岁女生';
      content.scene = '冬夜的首尔窄巷';
      const value = { axes, content, timeline: plan.cuts.map((cut, i) => ({ scene: `女生镜头${i + 1}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '', hands: '' })) };
      applyAIComposition(value);
      return { task: 't2v', value };
    };
  });
}
async function openKeyMaker(page, replies) {
  await openMaker(page);
  const chats = [];
  await page.route('https://api.deepseek.com/**', fakeAnswers(chats, replies));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.click('#aiTabMusic');
  return chats;
}
const mvView = page => page.evaluate(() => window.SeedanceMV.view());

/* ---------- 노래 구간 막대 ---------- */

test('노래 영상 기획: 구간 막대 — 30초가 넘으면 45초씩 편으로 나누고(total), 30초 이하는 10·15·20·30초 길이로 맞추고, 화살표로도 끈다', async ({ page }) => {
  const errors = collectErrors(page);
  await openKeyMaker(page, [CONCEPTS]);
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('콘셉트 세 가지');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#mvRange')).toBeVisible();
  await expect(page.locator('#mvRangeText')).toHaveText('0:00 ~ 0:20 · 20초');   // 빈 기획 카드의 기본 길이

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-range', { detail: { start: 12, end: 72 } })));
  await expect(page.locator('#mvLog')).toContainText('🎚 노래 구간을 0:12~1:12(60초)로 정했어요 — 1편 45초 + 2편 15초.');
  await expect(page.locator('#mvRangeText')).toHaveText('0:12 ~ 1:12 · 60초 — 1편 45초 + 2편 15초');
  await expect(page.locator('#mvTicks i')).toHaveCount(1);                       // 편 경계 한 곳
  await expect(page.locator('#mvListen .ai-chip')).toHaveText(['▶ 구간 듣기', '▶ 1편', '▶ 2편', '■ 멈춤']);
  expect((await mvView(page)).plan).toMatchObject({ total: 60, duration: '', seconds: 60, songStart: 12 });
  await expect(page.locator('#mvFinalize')).toHaveText('🎬 마무리 (2편 한 번에)');

  /* 22초 → 가장 가까운 20초 길이 축 (편 나눔 없음) */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-range', { detail: { start: 0, end: 22 } })));
  await expect(page.locator('#mvRangeText')).toHaveText('0:00 ~ 0:20 · 20초');
  expect((await mvView(page)).plan).toMatchObject({ total: 0, duration: '20s', seconds: 20, songStart: 0 });
  await expect(page.locator('#mvTicks i')).toHaveCount(0);

  /* 끝 손잡이를 → 로 10번 → 손을 멈추면 30초로 정한다 */
  await page.locator('#mvHandleB').focus();
  await page.keyboard.press('ArrowRight', { delay: 10 });
  for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await mvView(page)).plan.duration).toBe('30s');
  await expect(page.locator('#mvRangeText')).toHaveText('0:00 ~ 0:30 · 30초');
  /* 10초보다 짧은 구간은 받지 않는다 */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-range', { detail: { start: 5, end: 9 } })));
  expect((await mvView(page)).plan).toMatchObject({ duration: '30s', songStart: 0 });
  expect(errors).toEqual([]);
});

test('노래 영상 기획: 휴대폰 폭(375px)에서 구간 손잡이는 보이는 크기보다 넓게 눌리고, 기획 화면이 옆으로 넘치지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openMaker(page);
  const chats = [];
  await page.route('https://api.deepseek.com/**', fakeAnswers(chats, [CONCEPTS]));
  await page.evaluate(() => { const el = document.getElementById('aiApiKey'); el.value = 'sk-test-live-0000'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.click('#aiTabMusic');
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('콘셉트 세 가지');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.locator('#mvHandleB').scrollIntoViewIfNeeded();
  const r = await page.evaluate(() => {
    const hit = (id, dx, dy) => { const b = document.getElementById(id).getBoundingClientRect(); const el = document.elementFromPoint(b.left + b.width / 2 + dx, b.top + b.height / 2 + dy); return el ? el.id : ''; };
    const shown = el => el.offsetParent !== null;
    return {
      right: hit('mvHandleB', 16, 0), below: hit('mvHandleB', 0, 20), leftOfA: hit('mvHandleA', -16, 0),   // 손잡이(12×30) 바깥 16px·20px 도 손잡이가 받는다
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
      small: Array.from(document.querySelectorAll('#mvView button:not(.mv-handle), #mvView summary')).filter(shown).filter(el => el.getBoundingClientRect().height < 43.5).map(el => el.id || el.className),
      font: getComputedStyle(document.getElementById('mvInput')).fontSize,
      inputWide: document.getElementById('mvInput').getBoundingClientRect().width > 280
    };
  });
  expect(r).toEqual({ right: 'mvHandleB', below: 'mvHandleB', leftOfA: 'mvHandleA', sideways: false, small: [], font: '16px', inputWide: true });
});

test('노래 영상 기획: 마무리한 뒤 구간을 바꾸면 옛 편 프롬프트를 지우고 알린다 (만들기로 지난 구간이 나가지 않게)', async ({ page }) => {
  await openKeyMaker(page, [{ reply: '노래 12초부터 60초를 2편으로 나눠 짰어요.', suggestions: [], plan: PLAN60 }]);
  await stubComposer(page);
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#mvParts .mv-part')).toHaveCount(2);
  await expect(page.locator('#mvMake')).toBeVisible();
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts.length)).toBe(2);
  /* 기획이 길어도 아래 단추 줄(마무리·영상 만들기)은 화면 바닥에 붙어 늘 보인다 — 넓은 화면 / 좁은 화면(아래 탭바 84px 위) */
  const bar = () => page.evaluate(() => {
    const r = document.querySelector('.mv-actions').getBoundingClientRect();
    const view = document.getElementById('mvView').getBoundingClientRect();
    return { bottom: Math.round(r.bottom), top: Math.round(r.top), viewBottom: Math.round(view.bottom), vh: innerHeight };
  });
  for (const [width, height, gap] of [[1500, 700, 0], [420, 800, 84]]) {
    await page.setViewportSize({ width, height });
    await page.locator('#mvSteps').scrollIntoViewIfNeeded();
    const b = await bar();
    expect(b.viewBottom).toBeGreaterThan(b.vh);                  // 기획 칸이 화면보다 길고
    expect(b.bottom).toBeLessThanOrEqual(b.vh - gap + 1);         // 단추 줄은 화면 안 바닥에
    expect(b.top).toBeGreaterThan(b.vh - gap - 160);
    await expect(page.locator(width > 640 ? '#mvMake' : '#mkBar [data-src="mvMake"]')).toBeInViewport();   // 휴대폰에서는 아래 실행 띠의 큰 단추
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-range', { detail: { start: 0, end: 60 } })));
  await expect(page.locator('#mvLog')).toContainText('이미 마무리한 편은 옛 구간이라 지웠어요 — 🎬 마무리를 다시 해 주세요.');
  await expect(page.locator('#mvParts')).toBeHidden();
  await expect(page.locator('#mvMake')).toBeHidden();
  await expect(page.locator('#mvFinalize')).toHaveText('🎬 마무리 (2편 한 번에)');
  expect(await page.evaluate(() => window.SeedanceVideoPlan())).toBeNull();
  /* 같은 구간을 다시 보내면 아무 일도 없다 (알림이 쌓이지 않게) */
  const notes = await page.locator('#mvLog .ai-msg.note').count();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-range', { detail: { start: 0, end: 60 } })));
  await expect(page.locator('#mvLog .ai-msg.note')).toHaveCount(notes);
});

/* ---------- 곡마다 따로 · 자유대화와 따로 ---------- */

test('노래 영상 기획: 곡 A·곡 B·자유대화의 대화가 섞이지 않고, 곡 A를 다시 열면 A의 기획이 그대로 있다', async ({ page }) => {
  const chats = await openKeyMaker(page, [
    { reply: 'A곡 콘셉트: 바닷가 산책', suggestions: ['바닷가'], plan: {} },
    { reply: 'B곡 콘셉트: 겨울 기차', suggestions: ['기차'], plan: {} },
    { reply: '자유대화 답: 커피 광고', suggestions: [] }
  ]);
  await openSongPlan(page, { id: 'song-a', title: '바다 노래', lyrics: 'A 가사' });
  await expect(page.locator('#mvLog')).toContainText('A곡 콘셉트');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#mvTitle')).toContainText('「바다 노래」');
  await expect(page.locator('#mvRailSong')).toHaveText('바다 노래');

  /* ← 노래 대화 → 곡 B */
  await page.click('#mvBack');
  await expect(page.locator('#mvView')).toBeHidden();
  await openSongPlan(page, { id: 'song-b', title: '겨울 노래', lyrics: 'B 가사' });
  await expect(page.locator('#mvLog')).toContainText('B곡 콘셉트');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#mvLog')).not.toContainText('A곡');
  expect(chats[1].messages.at(-1).content).toContain('겨울 노래');
  expect(JSON.stringify(chats[1].messages)).not.toContain('A곡 콘셉트');   // B곡 AI 는 A곡 대화를 모른다

  /* 자유대화 탭 — 두 곡의 대화가 보이지 않는다 */
  await page.click('#aiTabChat');
  await expect(page.locator('#aiChatLog')).not.toContainText('A곡');
  await expect(page.locator('#aiChatLog')).not.toContainText('B곡');
  await page.fill('#aiChatInput', '커피 광고 만들어 줘');
  await page.click('#aiChatSendBtn');
  await expect(page.locator('#aiChatLog')).toContainText('자유대화 답: 커피 광고');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(JSON.stringify(chats[2].messages)).not.toContain('B곡 콘셉트');

  /* 음악 탭으로 돌아오면 곡 B, 곡 A를 다시 열면 A의 대화 (새로 묻지 않는다) */
  await page.click('#aiTabMusic');
  await expect(page.locator('#mvLog')).toContainText('B곡 콘셉트');
  await expect(page.locator('#mvLog')).not.toContainText('자유대화 답');
  await page.click('#mvBack');
  await openSongPlan(page, { id: 'song-a', title: '바다 노래', lyrics: 'A 가사' });
  await expect(page.locator('#mvLog')).toContainText('A곡 콘셉트');
  await expect(page.locator('#mvLog')).not.toContainText('B곡');
  expect(chats).toHaveLength(3);
  const saved = await page.evaluate(() => ({
    a: JSON.parse(localStorage.getItem('seedanceMV:song-a')).messages.map(m => m.text).join('|'),
    b: JSON.parse(localStorage.getItem('seedanceMV:song-b')).messages.map(m => m.text).join('|'),
    index: JSON.parse(localStorage.getItem('seedanceMVIndex')).map(entry => entry.id).sort()
  }));
  expect(saved.a).toContain('A곡 콘셉트'); expect(saved.a).not.toContain('B곡');
  expect(saved.b).toContain('B곡 콘셉트'); expect(saved.b).not.toContain('A곡');
  expect(saved.index).toEqual(['song-a', 'song-b']);

  /* ↺ 처음부터 — 이 곡(A)만 지우고 새로 시작한다 (B는 그대로) */
  page.on('dialog', dialog => dialog.accept());
  await page.click('#mvReset');
  await expect(page.locator('#mvLog')).not.toContainText('A곡 콘셉트');
  await expect.poll(() => chats.length).toBe(4);
  expect(await page.evaluate(() => !!localStorage.getItem('seedanceMV:song-b'))).toBe(true);
});

/* 2026-12-07 실제 시험: 가사를 모른 채 제목만 보고 기획해 가사와 따로 노는 영상이 나왔다 — 가사부터 받는다 */
test('노래 영상 기획: 가사를 모르는 노래는 AI 에게 먼저 묻지 않고 가사부터 받는다 — 붙이면 가사를 읽고 이야기부터 제안한다', async ({ page }) => {
  const chats = await openKeyMaker(page, [CONCEPTS, { reply: '가사에 맞춰 다시 골랐어요.', suggestions: [], plan: {} }]);
  await openSongPlan(page, { id: 'old-song', title: '옛 노래', lyrics: '' });
  await expect(page.locator('#mvLog')).toContainText('「옛 노래」 (1:35)의 가사를 아직 몰라요');
  await expect(page.locator('#mvLyricsBox')).toBeVisible();
  await expect(page.locator('#mvLyricsBox')).toHaveAttribute('open', '');
  await expect(page.locator('#mvLyricsSum')).toHaveText('📝 가사를 먼저 붙여 주세요 — 가사를 읽고 이야기부터 짜요');
  await expect(page.locator('#mvNoLyrics')).toBeVisible();
  await page.waitForTimeout(300);
  expect(chats).toHaveLength(0);                              // 가사 없이 먼저 콘셉트를 지어내지 않는다
  await page.fill('#mvLyrics', '[Verse]\n첫 줄 가사\n둘째 줄 가사');
  await page.click('#mvLyricsGo');
  await expect(page.locator('#mvLog')).toContainText('📝 가사를 붙였어요 (3줄). 가사를 읽고 이야기부터 제안할게요.');
  await expect(page.locator('#mvLyricsBox')).toBeHidden();
  await expect.poll(() => chats.length).toBe(1);              // 붙이면 바로 첫 답을 받는다
  const first = chats[0].messages.at(-1).content;
  expect(first).toContain('첫 줄 가사');
  expect(first).toContain('먼저 가사를 읽고 화자');
  await expect(page.locator('#mvLog')).toContainText('콘셉트');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.fill('#mvInput', '가사대로 해 줘');
  await page.locator('#mvInput').press('Enter');
  await expect(page.locator('#mvLog')).toContainText('가사에 맞춰 다시 골랐어요.');
  expect(JSON.stringify(chats[1].messages)).toContain('첫 줄 가사');
});

/* 2026-12-08 두 심사(Codex 17·21점, Claude 17·25점): 가사 반복으로 컷 채우기, 훅·후렴 전환 없음, 흔한 설정, 쓸쓸한 끝 — 규칙으로 막는다 */
test('노래 영상 기획: 이야기 규칙(한 줄 사건·엔진·훅·후렴 전환·가사 한 번씩·자기 점검)이 AI 에게 가고, 컷의 부분(section)은 다섯 가지만 카드에 남는다', async ({ page }) => {
  const draft = {
    reply: '초안이에요.', suggestions: [],
    plan: Object.assign({}, PLAN60, {
      cuts: PLAN60.cuts.map((cut, i) => Object.assign({}, cut, { section: i === 0 ? '전주' : i < 5 ? '절' : i === 5 ? '후렴' : i === 9 ? '2절' : '후렴' }))
    })
  };
  const chats = await openKeyMaker(page, [CONCEPTS, draft]);
  await openSongPlan(page, { id: 'rule-song', title: '노을 산책', lyrics: '[Verse]\n노을 진 거리\n[Chorus]\n너와 함께' });
  await expect.poll(() => chats.length).toBe(1);
  const system = chats[0].messages[0].content;
  const first = chats[0].messages.at(-1).content;
  expect(system).toContain('가사에 없는 반복(2절·후렴 반복)을 지어 붙이지 않고');
  expect(system).toContain('후렴 첫 컷은 이야기가 한 번 바뀌는 자리다');
  expect(system).toContain('첫 2초 안에 "누구? 왜?"');
  expect(system).toContain('같은 가사 줄을 두 번 썼는가');
  expect(system).toContain('"section":"노래 영상일 때만');
  expect(first).toContain('먼저 가사를 읽고 화자');
  expect(first).toContain('엔진: ○○');
  expect(first).toContain('가사에 없는 슬픔·부재·이별을 덧씌우지 않는다');
  /* 흔한 장면 배척은 없앴다 — 사용자가 원하면 그대로 쓴다 (2026-12-15 자유 기획) */
  expect(first).not.toContain('엔진이 될 수 없다');
  expect(first).not.toContain('골목 산책');
  expect(first).toContain('사용자가 그런 장면을 원하면 그대로 쓰고');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.fill('#mvInput', '1번으로 짜 줘');
  await page.locator('#mvInput').press('Enter');
  await expect.poll(() => chats.length).toBe(2);
  await page.waitForFunction(() => !AITabs.isBusy());
  const sections = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:rule-song')).plan.cuts.map(cut => cut.section || ''));
  expect(sections).toEqual(['전주', '절', '절', '절', '절', '후렴', '후렴', '후렴', '후렴', '', '후렴', '후렴', '후렴']);   // '2절' 같은 값은 버린다
  await expect(page.locator('#mvPlanSlot')).toContainText('📝 하신 말');   // 기획 카드는 없앴다 (2026-12-18) — 컷의 부분은 저장된 기획으로 본다 (위)
});

/* 2026-12-08 2차 (재채점 Codex 19·Claude 26점): 엔진을 말로만 하고 화면에서 안 함, 후주를 10초로 늘려 무음 여운 — 규칙만으로는 비켜 가니 메이커가 카드를 점검한다 */
test('노래 영상 기획: 메이커 점검 — 같은 가사 두 번·가사 없는 컷 과다·후주 여러 컷·전환 컷 없음이면 카드에 경고와 「🔧 고쳐 줘」 칩, 누르면 점검 내용이 AI 에게 간다', async ({ page }) => {
  const plain = (i, more) => Object.assign(lyricCut(i), { section: '절' }, more);
  const bad = {
    reply: '초안이에요.', suggestions: ['좋아요'],
    plan: Object.assign({}, PLAN60, { cuts: [
      plain(1, { section: '전주', lyric: '' }), plain(2), plain(3), plain(4), plain(5, { section: '후렴' }),
      plain(6, { section: '후렴', lyric: '가사 2번 줄' }), plain(7, { section: '후렴' }), plain(8, { section: '후렴' }), plain(9, { section: '후렴' }), plain(10, { section: '후렴' }),
      plain(11, { section: '후주', lyric: '' }), plain(12, { section: '후주', lyric: '' }), plain(13, { section: '후주', lyric: '' })
    ] })
  };
  const good = {
    reply: '고쳤어요.', suggestions: ['좋아요'],
    plan: Object.assign({}, PLAN60, { turn: '6컷 — 그림 속 연필선과 실제 사람이 한 화면에서 겹친다', cuts: [
      plain(1, { section: '전주', lyric: '' }), plain(2), plain(3), plain(4), plain(5), plain(6, { section: '후렴' }),
      plain(7, { section: '후렴' }), plain(8, { section: '후렴' }), plain(9, { section: '후렴' }), plain(10, { section: '후렴' }), plain(11, { section: '후렴' }),
      plain(12, { section: '후렴' }), plain(13, { section: '후주', lyric: '' })
    ].map((cut, i) => Object.assign(cut, { act: ['도입', '도입', '전개', '전개', '갈등', '갈등', '절정', '절정', '절정', '해소', '해소', '해소', '해소'][i], start: `${i + 1}컷 처음`, end: `${i + 1}컷 끝` })) })   // 3차: 5막·시작/끝 화면까지 갖춘 기획
  };
  const chats = await openKeyMaker(page, [CONCEPTS, bad, good]);
  await openSongPlan(page, { id: 'check-song', title: '노을 산책', lyrics: '[Verse]\n노을 진 거리\n[Chorus]\n너와 함께' });
  await expect.poll(() => chats.length).toBe(1);
  const system = chats[0].messages[0].content;
  expect(system).toContain('전환 컷은 후렴 첫 컷이거나 그 바로 다음 컷이고, plan.turn에');
  expect(system).toContain('후주 컷은 한 컷까지');
  expect(system).toContain('26초 편도 26초로 만든다');
  expect(system).toContain('"turn":"노래 영상일 때만');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.fill('#mvInput', '1번으로 짜 줘');
  await page.locator('#mvInput').press('Enter');
  await expect.poll(() => chats.length).toBe(2);
  await page.waitForFunction(() => !AITabs.isBusy());
  const body = page.locator('body');
  await expect(body).toContainText('⚠ 점검: 같은 가사를 두 번 씀: 2·6컷 「가사 2번 줄」');
  await expect(body).toContainText('⚠ 점검: 가사 없는 컷이 4개');
  await expect(body).toContainText('⚠ 점검: 후주 컷이 3개 (한 컷까지)');
  expect((await mvView(page)).suggestions).toEqual(['🔧 점검에 걸린 곳 고쳐 줘', '좋아요']);
  await page.locator('#mvSuggest button', { hasText: '🔧 점검에 걸린 곳 고쳐 줘' }).click();
  await expect.poll(() => chats.length).toBe(3);
  const asked = chats[2].messages.at(-1).content;
  expect(asked).toContain('메이커 점검 (참고 — 사용자가 원한 구성이면 그대로): 같은 가사를 두 번 씀');
  expect(asked).toContain('전환 컷(엔진이 화면에서 일어나는 컷)이 정해지지 않음');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(body).not.toContainText('⚠ 점검');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:check-song')).plan.turn)).toBe('6컷 — 그림 속 연필선과 실제 사람이 한 화면에서 겹친다');   // 카드 없앰 (2026-12-18) — 저장된 기획으로 본다
  expect((await mvView(page)).suggestions).toEqual(['좋아요']);
});

/* 2026-12-08 공개 프로젝트 비교 → 사용자 승인: 5막 뼈대 · 컷의 시작/끝 화면 · 비평 AI 따로 채점 → 미달이면 고쳐 쓰기(두 번까지) */
const ACTS13 = ['도입', '도입', '전개', '전개', '갈등', '갈등', '절정', '절정', '절정', '해소', '해소', '해소', '해소'];   // 60초 = 45초 9컷 + 15초 4컷
const fullCut = (i, more) => Object.assign(lyricCut(i), { section: i <= 6 ? '절' : '후렴', act: ACTS13[i - 1], start: `${i}컷 처음`, end: `${i}컷 끝` }, more);
const PLAN60_FULL = cuts => Object.assign({}, PLAN60, { turn: '7컷 — 연필선이 문가의 남자와 겹친다', cuts });
const critic = (scores, fixes = []) => ({ scores, fixes });

test('노래 영상 기획: 5막·시작/끝 화면 규칙이 AI 에게 가고, 컷을 다 짜면 비평 AI 가 따로 채점한다 — 미달이어도 자동으로 고쳐 쓰지 않고, 「🛠 비평대로 고치기」를 눌러야 고친다', async ({ page }) => {
  const cuts = Array.from({ length: 13 }, (_, i) => fullCut(i + 1));
  cuts[6] = fullCut(7, { start: '연필선이 멈춰 있다', end: '연필선이 문가의 남자와 겹친다' });
  const noConflict = cuts.map((cut, i) => Object.assign({}, cut, { act: cut.act === '갈등' ? '전개' : cut.act }));
  const draft = { reply: '초안이에요.', suggestions: ['좋아요'], plan: PLAN60_FULL(noConflict) };
  const fixed = { reply: '첫 컷을 시계 클로즈업으로 바꿨어요.', suggestions: ['좋아요'], plan: PLAN60_FULL(cuts) };
  const chats = await openKeyMaker(page, Object.assign([CONCEPTS, draft, fixed], { critics: [critic({ hook: 2, turn: 4, ending: 4, repeat: 4, tail: 5 }, ['1컷: 넓은 골목 대신 멈춘 시계 클로즈업']), critic({ hook: 5, turn: 5, ending: 4, repeat: 4, tail: 5 })] }));
  await openSongPlan(page, { id: 'act-song', title: '노을 산책', lyrics: '[Verse]\n노을 진 거리\n[Chorus]\n너와 함께' });
  await expect.poll(() => chats.length).toBe(1);
  const system = chats[0].messages[0].content;
  expect(system).toContain('이야기 뼈대의 기본안은 5막이다: 도입 → 전개 → 갈등 → 절정 → 해소');
  expect(system).toContain('컷마다 cuts[].start(그 컷의 시작 화면)와 cuts[].end(끝 화면)');
  expect(system).toContain('"act":"노래 영상일 때만');
  expect(system).toContain('"start":"노래 영상일 때만');
  expect(system).toContain('「🛠 비평대로 고치기」를 누를 때만');   // 화면 단추 이름과 AI 규칙이 같다
  expect(system).not.toContain('얼굴 클로즈업은 쓰지 않는다');   // 얼굴·입 금지는 없앴다 (2026-12-08)
  expect(system).not.toContain('얼굴·손·소품처럼');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.fill('#mvInput', '1번으로 짜 줘');
  await page.locator('#mvInput').press('Enter');
  await expect.poll(() => (chats.critic || []).length).toBe(1);
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(chats.length).toBe(2);                                        // 자동 고쳐 쓰기 없음 (2026-12-15 D3)
  expect(chats.critic[0].messages[0].content).not.toContain('립싱크');   // 얼굴·입 금지 기준은 없다
  expect(chats.critic[0].messages[0].content).toContain('감점하지 않고');   // 사용자가 원한 구성은 깎지 않는다
  expect(chats.critic[0].messages[1].content).toContain('사용자 요청(최근): ["1번으로 짜 줘"]');
  expect(system).not.toContain('입을 맞추지 않는다');
  expect(system).not.toContain('얼굴 클로즈업과 입 움직임은 쓰지 않는다');
  expect(chats.critic[0].messages[1].content).toContain('"act":"도입"');
  const body = page.locator('body');
  await expect(body).toContainText('🧐 비평 AI: 훅 2 · 전환 4 · 결말 4 · 반복 4 · 끝 여운 5 (25점 중 19점, 미달)');
  await expect(body).toContainText('· 1컷: 넓은 골목 대신 멈춘 시계 클로즈업');
  let v = await mvView(page);
  expect(v.messages.at(-1).text).toContain('초안이에요.');
  expect(v.messages.at(-1).text).toContain('🧐 비평 AI 채점(참고): 훅 2');
  expect(v.messages.at(-1).text).toContain('「🛠 비평대로 고치기」을 누르면');
  expect(v.suggestions).toEqual(['🛠 비평대로 고치기', '🔧 점검에 걸린 곳 고쳐 줘', '좋아요']);   // 빠진 막(갈등)은 메이커 점검 칩
  /* 단추를 누르면 그때 비평·점검 내용을 컨텍스트로 받아 고친다 */
  await page.locator('#mvSuggest button', { hasText: '🛠 비평대로 고치기' }).click();
  await expect.poll(() => chats.length).toBe(3);
  const ask = chats[2].messages.at(-1).content;
  expect(ask).toContain('비평 AI 채점 (참고 — 사용자가 원한 구성이면 그대로): 훅 2');
  expect(ask).toContain('1컷: 넓은 골목 대신 멈춘 시계 클로즈업');
  expect(ask).toContain('5막 중 빠진 막: 갈등');
  expect(ask).toContain('🛠 비평대로 고치기');
  await expect.poll(() => chats.critic.length).toBe(2);
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(body).toContainText('🧐 비평 AI: 훅 5 · 전환 5 · 결말 4 · 반복 4 · 끝 여운 5 (25점 중 23점, 통과)');
  /* 컷 7 의 막 · 시작/끝 화면은 기획 카드 대신 저장된 기획으로 본다 (아래, 2026-12-18 카드 없앰) */
  await expect(body).not.toContainText('⚠ 점검');
  v = await mvView(page);
  expect(v.suggestions).toEqual(['좋아요']);
  expect(chats.length).toBe(3);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:act-song')));
  expect(saved.review.pass).toBe(true);
  expect(saved.plan.cuts[6]).toMatchObject({ act: '절정', start: '연필선이 멈춰 있다', end: '연필선이 문가의 남자와 겹친다' });
});

test('노래 영상 기획: 수노 가사 시간을 받으면 편 경계를 가사 줄 사이(후렴 시작)에 두고, 컷별 가사 표를 AI 에게 주고, 어긋난 컷을 점검한다', async ({ page }) => {
  const word = (w, s, e) => ({ w, s, e });
  const words = [word('[Verse]\n노을 ', 2, 3), word('진 거리', 3.1, 5), word('\n너의 이름', 6, 9), word('\n부르던 밤', 12, 15), word('\n[Chorus]\n너와 ', 27.4, 29), word('함께', 29.1, 31), word('\n별을 세던', 33, 36)];
  const asked = [];
  const cuts = Array.from({ length: 13 }, (_, i) => fullCut(i + 1, { lyric: i === 0 ? '노을 진 거리' : '', act: ACTS13[i] }));   // 1편 27초 6컷 + 2편 33초 7컷
  const draft = { reply: '초안이에요.', suggestions: [], plan: Object.assign({}, PLAN60_FULL(cuts), { songStart: 0 }) };
  const pass = critic({ hook: 5, turn: 5, ending: 5, repeat: 5, tail: 5 });
  await openKeyMaker(page, []);
  const chats = [];
  const replies = Object.assign([CONCEPTS, draft, draft, draft], { critics: [pass] });
  await page.evaluate(proxy => { window.SeedanceRoute = { proxy, via: 'server' }; }, PROXY);
  await page.route(`${PROXY}/deepseek/**`, fakeAnswers(chats, replies));
  await page.route(`${PROXY}/suno/lyrics-time**`, route => {
    asked.push({ url: route.request().url(), auth: route.request().headers().authorization });
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ words, cer: 0.3 }) });
  });
  await openSongPlan(page, { id: 'task123456:audio-abcdef', title: '노을 산책', lyrics: '[Verse]\n노을 진 거리\n너의 이름\n부르던 밤\n[Chorus]\n너와 함께\n별을 세던' });
  await expect(page.locator('body')).toContainText('⏱ 수노에서 가사 시간(5줄)을 받았어요');
  expect(asked[0].url).toContain('/suno/lyrics-time?id=task123456&audio=audio-abcdef');
  expect(asked[0].auth).toBe('Bearer sk-test-live-0000');
  await expect.poll(() => chats.length).toBe(1);
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.fill('#mvInput', '1번으로 짜 줘');
  await page.locator('#mvInput').press('Enter');
  await expect.poll(() => (chats.critic || []).length).toBe(1);
  await page.waitForFunction(() => !AITabs.isBusy());
  const body = page.locator('body');
  await expect(body).toContainText('60초 — 1편 27초 + 2편 33초');   // 45초가 아니라 후렴이 시작하는 27초에서 나눈다
  await expect(body).toContainText('⏱ 가사 시간: 수노에서 받음 (5줄)');
  await expect(body).toContainText('⚠ 점검: 실제 노래 시간과 가사가 어긋난 컷: 2·3·4·7·8컷');
  await expect(body).not.toContainText('가사 없는 컷이');   // 가사 없는 컷 개수는 실제 노래가 정한다
  expect(chats.length).toBe(2);                                        // 점검에 걸려도 자동으로 고쳐 쓰지 않는다 (2026-12-15 D3)
  expect((await mvView(page)).suggestions[0]).toBe('🔧 점검에 걸린 곳 고쳐 줘');
  await page.locator('#mvSuggest button', { hasText: '🔧 점검에 걸린 곳 고쳐 줘' }).click();
  await expect.poll(() => chats.length).toBe(3);
  await page.waitForFunction(() => !AITabs.isBusy());
  const rewrite = chats[2].messages.at(-1).content;
  expect(rewrite).toContain('컷별 가사(실제 시간');
  expect(rewrite).toContain('1컷 1편 0-4초: 「노을 진 거리」 [절]');
  expect(rewrite).toContain('7컷 2편 27-31초: 「너와 함께」 [후렴]');
  expect(rewrite).toContain('메이커 점검 (참고 — 사용자가 원한 구성이면 그대로): 실제 노래 시간과 가사가 어긋난 컷');
  expect(rewrite).toContain('편 나누기: 1편 0~27초 6컷, 2편 27~60초 7컷');
  expect(chats.critic).toHaveLength(1);                                // 같은 카드를 다시 받으면 다시 채점하지 않는다
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:task123456:audio-abcdef')));
  expect(saved.song.times.map(line => line.t)).toEqual(['노을 진 거리', '너의 이름', '부르던 밤', '너와 함께', '별을 세던']);
  expect(saved.plan.breaks).toEqual([27, 33]);
});

test('노래 영상 기획: 「가사 없이 기획」은 가사를 지어내지 말라고 알리고 시작한다 · 배경음악은 가사 칸 없이 바로 시작한다', async ({ page }) => {
  const chats = await openKeyMaker(page, [CONCEPTS]);
  await openSongPlan(page, { id: 'old-song', title: '옛 노래', lyrics: '' });
  await expect(page.locator('#mvNoLyrics')).toBeVisible();
  await page.click('#mvNoLyrics');
  await expect.poll(() => chats.length).toBe(1);
  const asked = chats[0].messages.at(-1).content;
  expect(asked).toContain('가사 없이 이 노래로 뮤직비디오를 만들고 싶어');
  expect(asked).toContain('제목만으로 가사 내용·화자·사연을 지어내거나 짐작하지 않는다');
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect(page.locator('#mvNoLyrics')).toBeHidden();
  await expect(page.locator('#mvLyricsSum')).toHaveText('📝 가사 붙여넣기 (선택) — 컷마다 가사에 맞춰 짜요');
  /* 배경음악 */
  await page.click('#mvBack');
  await openSongPlan(page, { id: 'bgm-1', title: '잔잔한 피아노', lyrics: '', instrumental: true });
  await expect.poll(() => chats.length).toBe(2);
  await expect(page.locator('#mvLyricsBox')).toBeHidden();
  expect(chats[1].messages.at(-1).content).toContain('(가사 없는 배경음악)');
});

/* ---------- 기능 격리 ---------- */

async function openVariant(page, url) {
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}

test('격리: 영상 기획 엔진(자유대화)이 없으면 음악 탭 기획 칸이 알리기만 하고, 음악 탭은 그대로 쓴다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'no-mv-engine', html => html.replace('window.SeedanceMV = {', 'window.__brokenSeedanceMV = {'));
  await openVariant(page, url);
  await page.click('#aiTabMusic');
  await openSongPlan(page);
  await expect(page.locator('#mvView')).toBeVisible();
  await expect(page.locator('#mvNote')).toContainText('영상 기획 엔진(「글로 시작」 기능)을 불러오지 못했어요');
  await expect(page.locator('#mvSendBtn')).toBeDisabled();
  await expect(page.locator('#mvFinalize')).toBeDisabled();
  await page.click('#mvBack');
  await expect(page.locator('#mvView')).toBeHidden();
  await expect(page.locator('#muChatInput')).toBeVisible();
  await expect(page.locator('#muChatInput')).toBeEnabled();
});

test('격리: 노래 영상 기획 스크립트가 고장 나도 음악 탭·자유대화·메이커는 동작하고, 기획 칸은 뜨지 않는다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'broken-mv-script', html => html.replace("const OPEN_KEY = 'seedanceMVOpen';", "throw new Error('test: 노래 영상 기획 고장'); const OPEN_KEY = 'seedanceMVOpen';"));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openVariant(page, url);
  expect(errors.some(text => text.includes('노래 영상 기획 고장'))).toBe(true);
  expect(await page.evaluate(() => ({ ready: !!window.SeedanceMVReady, engine: !!window.SeedanceMV }))).toEqual({ ready: false, engine: true });
  await page.click('#aiTabMusic');
  await openSongPlan(page);
  await expect(page.locator('#mvView')).toBeHidden();
  await expect(page.locator('#muChatInput')).toBeVisible();
  await page.click('#aiTabChat');
  await expect(page.locator('#aiChatInput')).toBeEnabled();
  expect(await page.evaluate(() => document.querySelectorAll('#slots > *').length)).toBeGreaterThan(0);
});

/* ---------- 영상 만들기: 음악 탭에 남는다 · 차례 한 줄 · 이 편만 다시 · 다 되면 내려받기/이어보기 ---------- */

async function openServerMaker(page) {
  await blockNetwork(page);
  const st = { generate: [], list: [] };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const good = req.headers()['x-helper-token'] === TOKEN;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: ['video', 'board', 'board-ref', 'song-ref', 'happy-wan'], cli: true, ready: true, notice: '', problems: [], paired: good, auth: good ? 'ok' : 'none', serverTime: Date.now() });
    if (!good) return ok({ error: '다시 로그인해 주세요.', code: 'pass_expired' }, 401);
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: 4645, account: 'me***@gmail.com', locked: true, lockedAccount: 'me***@gmail.com', accountOk: true, activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '', usedToday: 3, dailyLimit: 30, secondsToday: 40, dailySeconds: 600, scope: 'team' });
    if (url.pathname === '/accounts') return ok({ items: [{ id: 'main', account: 'me***@gmail.com', credits: 4645, signedIn: true, ok: true, main: true, active: true }], active: 'main', max: 4, adding: false, addError: '' });
    if (url.pathname === '/list') return ok({ items: st.list.map(item => Object.assign({}, item)), usedToday: 3, dailyLimit: 30 });
    if (url.pathname === '/cost') return ok({ credits: Number(url.searchParams.get('duration')) * 3 });
    if (url.pathname === '/storyboard/list') return ok({ items: [], usedToday: 0, dailyLimit: 40 });
    if (url.pathname === '/generate') {
      const body = JSON.parse(req.postData() || '{}');
      st.generate.push(body);
      const id = `job-${st.generate.length}`;
      st.list.unshift({ id, status: 'queued', job_type: body.model, prompt: body.prompt, params: { duration: body.duration, aspect_ratio: body.aspect_ratio }, created_at: new Date().toISOString(), mine: true });
      return ok({ id, status: 'queued' });
    }
    return ok({ error: '없는 경로입니다.', code: 'not_found' }, 404);
  });
  await page.route(SONG_URL, route => route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'audio/wav' }, body: makeWav(80) }));   // 노래 12초부터 60초 (1편 45초 + 2편 15초)
  st.chats = [];
  await page.route(`${PROXY}/deepseek/**`, fakeAnswers(st.chats, [{ reply: '노래 12초부터 60초를 2편으로 나눠 짰어요.', suggestions: [], plan: PLAN60 }]));
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; window.SeedanceTestLocalAccess = () => 'prompt'; });
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  return st;
}

test('노래 영상 만들기: 음악 탭에서 2편을 만들면 탭을 옮기지 않고 완성 수 한 줄을 보이고, 「이 편만 다시」는 그 편만 고르고, 다 되면 내려받기·이어보기가 뜬다', async ({ page }) => {
  const st = await openServerMaker(page);
  await stubComposer(page);
  await page.click('#aiTabMusic');
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#mvMake')).toHaveText('🎞 영상 만들기 (2편)');
  await expect(page.locator('#mvDone')).toBeHidden();
  /* 단계: 기획 대화·마무리 ✓, 지금은 영상 만들기 */
  expect(await page.locator('#mvSteps li').evaluateAll(list => list.map(li => li.dataset.state))).toEqual(['done', 'done', 'now', '']);
  await expect(page.locator('#mvProgressText')).toHaveText('2편 프롬프트 완성 — 「🎞 영상 만들기」 한 번으로 고른 편을 차례로 보내요');
  await expect(page.locator('#mvResults')).toBeHidden();
  await expect(page.locator('#mvBoardMake')).toHaveText('🎞 영상 만들기 (2편)');   // 편 칸 위에도 (아래 단추 줄이 화면 밖일 때)
  await expect(page.locator('#mvParts .mv-part em')).toHaveText(['만들기 전', '만들기 전']);

  /* 확인 창 하나 (모델·값) → 접수 — 음악 탭 그대로 */
  await page.click('#mvMake');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfPartsList input[type=checkbox]:checked')).toHaveCount(2);
  await expect(page.locator('#hfSongNote')).toContainText('「노을 산책」');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  expect(st.generate).toHaveLength(2);
  expect(st.generate.map(body => [body.model, body.duration])).toEqual([['happy_wan', 45], ['happy_wan', 15]]);   // 노래 영상의 기본 모델
  expect(st.generate.every(body => /^data:audio\/wav;base64,/.test(body.audio))).toBe(true);   // 편마다 노래 구간
  expect(await page.evaluate(() => AITabs.active)).toBe('music');
  await expect(page.locator('#mvView')).toBeVisible();
  await expect(page.locator('#mvParts .mv-part').nth(0)).toContainText('⏳');
  await expect(page.locator('#mvParts .mv-part').nth(1)).toContainText('⏳');
  await expect(page.locator('#mvParts .mv-part').nth(0)).toContainText('노래 0:12~0:57 · 45초');
  expect((await page.evaluate(() => window.SeedancePartVideos())).map(item => [item.n, item.job])).toEqual([[1, 'job-1'], [2, 'job-2']]);

  await expect(page.locator('#mvProgressText')).toHaveText('🎬 2편 중 0편 완성 — 만드는 중이에요 (편마다 몇 분~수십 분)');
  await expect(page.locator('#mvResults')).toBeVisible();
  await expect(page.locator('#mvMake')).toHaveText('🎞 편 골라 다시 만들기');
  await expect(page.locator('#mvBoardMake')).toBeHidden();
  await expect(page.locator('#mvSteps li[data-step="3"]')).toHaveText('3만드는 중');

  /* 2편만 다시 — 확인 창에서 2편만 골라져 있다 */
  await page.locator('#mvParts .mv-part').nth(1).getByRole('button', { name: '↻ 이 편만 다시 만들기' }).click();
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfPartsList input[type=checkbox]:checked')).toHaveCount(1);
  await expect(page.locator('#hfPartsList input[data-n="2"]')).toBeChecked();
  await page.click('#hfCancel');
  expect(st.generate).toHaveLength(2);

  /* 두 편이 다 되면 「⬇ 편 한 번에 내려받기」「▶ 노래 입혀 이어보기」 */
  st.list.forEach(item => { item.status = 'completed'; item.video_url = `https://cdn.video.example/${item.id}.mp4`; });
  await expect(page.locator('#mvDone')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#mvParts .mv-part').nth(0)).toContainText('✅ 완성');
  await expect(page.locator('#mvProgressText')).toHaveText('🎬 2편 중 2편 완성');
  expect(await page.locator('#mvSteps li').evaluateAll(list => list.map(li => li.dataset.state))).toEqual(['done', 'done', 'done', 'done']);
  await expect(page.locator('#mvDownload')).toHaveText(/편 한 번에 내려받기/);
  await expect(page.locator('#mvPlay')).toHaveText(/노래 입혀 이어보기/);

  /* 내려받기 — 곡제목_01편.mp4 순서 이름 */
  await page.route('https://cdn.video.example/**', route => route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'video/mp4' }, body: Buffer.from('fake-mp4') }));
  const names = [];
  page.on('download', download => names.push(download.suggestedFilename()));
  await page.click('#mvDownload');
  await expect.poll(() => names.slice().sort()).toEqual(['노을 산책_01편.mp4', '노을 산책_02편.mp4']);

  /* 이어보기 — 1편부터, 노래 12초부터 */
  await page.click('#mvPlay');
  await expect(page.locator('#mvPreview')).toBeVisible();
  await expect(page.locator('#mvPreview')).toContainText('▶ 1편 / 2편 — 노래 0:12부터');
  await expect(page.locator('#mvPreview video')).toHaveAttribute('src', 'https://cdn.video.example/job-1.mp4');
  await page.getByRole('button', { name: '✕ 이어보기 닫기' }).click();
  await expect(page.locator('#mvPreview')).toBeHidden();
  /* 「만든 영상 보기」는 결과 탭으로 */
  await page.click('#mvResults');
  expect(await page.evaluate(() => AITabs.active)).toBe('results');
});

/* 2026-12-07 실제 노래 한 곡으로 시험: Higgsfield 가 줄 선 편을 'waiting' 으로 돌려주는데,
   그 상태를 모르면 「waiting」이 그대로 보이고 목록 새로 보기가 멈춰 그 편이 다 돼도 완성을 못 알아챘다 */
test('노래 영상 만들기: 줄 선 편(waiting)은 「기다리는 중」으로 보이고, 목록을 계속 새로 봐서 다 되면 완성으로 바뀐다 · 마무리 안내는 음악 탭 단추를 가리킨다', async ({ page }) => {
  const st = await openServerMaker(page);
  await stubComposer(page);
  await page.click('#aiTabMusic');
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#mvMake')).toHaveText('🎞 영상 만들기 (2편)');
  /* 마무리 안내: 음악 탭에는 「📄 N편 보기」 칩이 없다 — 편 카드의 「📄 프롬프트 보기」와 「🎞 영상 만들기」를 가리킨다 */
  const finalNote = page.locator('#mvLog').getByText('2편의 프롬프트를 모두 만들었습니다', { exact: false });
  await expect(finalNote).toContainText('「📄 프롬프트 보기」');
  await expect(finalNote).toContainText('「🎞 영상 만들기」');
  await expect(finalNote).not.toContainText('N편 보기');

  await page.click('#mvMake');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  expect(st.generate).toHaveLength(2);

  /* 1편 완성 · 2편은 줄 서기 */
  st.list.forEach(item => {
    if (item.id === 'job-1') { item.status = 'completed'; item.video_url = 'https://cdn.video.example/job-1.mp4'; }
    else item.status = 'waiting';
  });
  await expect(page.locator('#mvParts .mv-part').nth(0)).toContainText('✅ 완성', { timeout: 10000 });
  await expect(page.locator('#mvParts .mv-part').nth(1).locator('em')).toHaveText('⏳ 기다리는 중');
  await expect(page.locator('#aiTabResults')).toContainText('⏳1');   // 아직 만드는 중으로 센다
  /* 그대로 두면 다 된 것을 알아챈다 (새로 고침 없이) */
  st.list.forEach(item => { if (item.id === 'job-2') { item.status = 'completed'; item.video_url = 'https://cdn.video.example/job-2.mp4'; } });
  await expect(page.locator('#mvDone')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#mvProgressText')).toHaveText('🎬 2편 중 2편 완성');
});

/* ---- 노래 → 영상 넘김 (M9) ---- */
test('음악감독 M9: [Pre-Chorus]는 후렴이 아니라 절이고, 꼬리표 뒤 지시(intro feel·big ending)는 구역을 바꾸지 않는다', async ({ page }) => {
  await page.addInitScript(() => { window.SeedanceTestPollMs = 300; });
  await openMaker(page);
  const secs = await page.evaluate(() => {
    const { mvLinesFromWords } = window.__mvTest;
    const w = (t, s) => ({ w: t, s, e: s + 2 });
    return mvLinesFromWords([
      w('[Intro]\n', 0), w('전주 소리\n', 0.5),
      w('[Verse 2: soft intro feel]\n', 2), w('노을 진 거리\n', 3),
      w('[Pre-Chorus]\n', 5), w('조금 더 가까이\n', 6),
      w('[Pre Chorus - build]\n', 8), w('한 걸음 더\n', 9),
      w('[Chorus - big ending]\n', 11), w('너와 함께 걸어요\n', 12),
      w('[Outro]\n', 14), w('안녕\n', 15)
    ]).map(l => [l.t, l.sec]);
  });
  expect(secs).toEqual([['전주 소리', '전주'], ['노을 진 거리', '절'], ['조금 더 가까이', '절'], ['한 걸음 더', '절'], ['너와 함께 걸어요', '후렴'], ['안녕', '후주']]);
});

test('음악감독 M9: 가사에 두 번 적힌 후렴 줄은 두 번까지 써도 되고, 세 번째와 가사에 없는 반복은 잡는다', async ({ page }) => {
  await openMaker(page);
  const flags = await page.evaluate(() => {
    const lyrics = '[Verse]\n노을 진 거리에서\n우리 함께 걸어요\n[Chorus]\n너와 손을 잡고 걸어요\n함께\n[Verse]\n바람이 불어요\n[Chorus]\n너와 손을 잡고 걸어요';
    const mk = list => ({ cuts: list.map((lyric, i) => ({ scene: `${i}번 장면`, lyric, act: '도입' })) });
    const dups = plan => mvPlanChecks(plan, { lyrics }).filter(msg => msg.startsWith('같은 가사를 두 번 씀'));
    return {
      twice: dups(mk(['너와 손을 잡고 걸어요', '가', '나', '너와 손을 잡고 걸어요'])),
      thrice: dups(mk(['너와 손을 잡고 걸어요', '가', '나', '너와 손을 잡고 걸어요', '다', '라', '너와 손을 잡고 걸어요'])),
      notWritten: dups(mk(['지어낸 줄 하나', '가', '나', '지어낸 줄 하나'])),
      shortKey: dups(mk(['함께', '가', '나', '함께']))
    };
  });
  expect(flags.twice).toEqual([]);
  expect(flags.thrice).toHaveLength(1);
  expect(flags.notWritten).toHaveLength(1);
  expect(flags.shortKey).toHaveLength(1);              // 짧은 말은 줄 전체가 같을 때만 센다 — 한 번 적힌 「함께」를 두 번 쓰면 잡는다
});

test('올린 노래로 만든 기획: 영상 창에 그 파일이 붙고, 파일을 잃었으면(새로 고침) 노래 없는 영상을 만들지 않고 다시 올리라고 알린다', async ({ page }) => {
  await openServerMaker(page);
  await stubComposer(page);
  await page.click('#aiTabMusic');
  const wav = makeWav(80).toString('base64');
  await page.evaluate(b64 => { const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); window.__own = new File([bytes], '내 노래.wav', { type: 'audio/wav' }); }, wav);
  await openSongPlan(page, { id: 'up-test-1', title: '내 노래', url: '', seconds: 80 });
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#mvMake')).toHaveText('🎞 영상 만들기 (2편)');
  /* 파일이 없다 */
  await page.click('#mvMake');
  await expect(page.locator('#toastMsg')).toContainText('올린 노래 파일이 이 화면에 없어요');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  /* 다시 올렸다 */
  await page.evaluate(() => window.SeedanceOwnSongs.set('up-test-1', window.__own));
  await page.click('#mvMake');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfSongNote')).toContainText('「내 노래」');
});

test('올린 노래 다시 잇기: 새로 고쳐 파일을 잃은 곡은 「📁 이 곡 파일 다시 고르기」로 그 자리에서 잇고, 미리 듣기와 영상 만들기가 다시 된다', async ({ page }) => {
  await openServerMaker(page);
  await stubComposer(page);
  await page.click('#aiTabMusic');
  const wav = makeWav(80);
  const id = `up-test-${wav.length.toString(36)}`;
  await openSongPlan(page, { id, title: '내 노래', url: '', seconds: 80 });
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#mvRelink')).toBeVisible();
  await page.setInputFiles('#mvRelinkFile', { name: '내 노래 (2).wav', mimeType: 'audio/wav', buffer: wav });
  await expect(page.locator('#toastMsg')).toContainText('노래 파일을 다시 이었어요');
  await expect(page.locator('#mvRelink')).toBeHidden();
  expect(await page.evaluate(() => /^blob:/.test(document.getElementById('mvAudio').src))).toBe(true);
  await page.click('#mvMake');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfSongNote')).toContainText('「내 노래」');
});
