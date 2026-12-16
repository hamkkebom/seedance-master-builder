import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectErrors, openMaker, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 2026-12-16 노래 영상: ⏱ 가사 시간 직접 넣기(수노가 아닌 노래) · 🎤 립싱크 고르기.
   Happy Wan 은 직접 넣은 시간으로 컷마다 가사를 넣고, 립싱크는 고른 것대로 쓴다 (기획 글을 짐작하지 않는다).
   Seedance·MAGI-2 글은 그대로. 진짜 서버·DeepSeek·수노는 부르지 않는다 (가짜 응답) */
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-gradingN');
const read = file => JSON.parse(readFileSync(join(FIX, file), 'utf8'));
const SONG_URL = 'https://cdn.suno.example/song-1.wav';

/* 30초 한 편, 노래 30~60초, 6컷 × 5초. 컷의 가사는 일부러 틀리게 — 메이커가 실제 시간으로 고쳐 넣는지 본다 */
const cut = i => ({ scene: `${i}번 장면`, dialog: '', narration: false, camera: '', light: '', sound: '', sec: 5, section: i < 3 ? '절' : '후렴', lyric: `AI가 짐작한 ${i}번 줄` });
const PLAN30 = {
  kind: '뮤직비디오', goal: '유튜브 쇼츠', ratio: '9:16', duration: '30s', songStart: 30,
  subject: '20대 여성', event: '노을 진 거리를 걷는다', scene: '도시 골목', dialog: '', tone: '아련함', hook: '', cta: '', ending: '뒤돌아 웃는다',
  cuts: Array.from({ length: 6 }, (_, i) => cut(i + 1)), cast: [], photos: [], open: [], overrides: [],
  axes: { task: ['t2v'], lang: ['none'], duration: ['30s'] }
};
const TIMES = ['30.5 노을 진 거리', '0:36 너의 이름', '[후렴]', '0:41.2 너와 함께', '47-50 별을 세던', '[00:53.00] 마지막 밤'].join('\n');

function fakeDeepSeek(chats, replies) {
  return route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const system = String(((body.messages || [])[0] || {}).content || '');
    const answer = system.startsWith('[비평 AI]') ? {} : replies[Math.min(chats.push(body), replies.length) - 1];
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(answer) } }] }) });
  };
}
/* 장면 채우기(메이커 구성)는 가짜로 — 카드의 컷대로 메이커에 넣는다 */
async function stubComposer(page) {
  await page.evaluate(() => {
    window.runAIComposer = async (apiKey, model, request, opts) => {
      const plan = opts.plan;
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'kdrama').full, plan.axes, { duration: [plan.duration], lang: ['none'] });
      const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
      content.subject = '名叫徐妍的二十多岁女生';
      content.scene = '冬夜的首尔窄巷';
      const value = { axes, content, timeline: plan.cuts.map((c, i) => ({ scene: `女生镜头${i + 1}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '', hands: '' })) };
      applyAIComposition(value);
      return { task: 't2v', value };
    };
  });
}
async function openSong(page, replies, more = {}) {
  await openMaker(page);
  const chats = [];
  await page.route('https://api.deepseek.com/**', fakeDeepSeek(chats, replies));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.click('#aiTabMusic');
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail })),
    Object.assign({ id: 'song-ext', title: '밖에서 만든 노래', url: SONG_URL, seconds: 95, lyrics: '노을 진 거리\n너의 이름\n너와 함께\n별을 세던\n마지막 밤', style: 'Korean ballad' }, more));
  return chats;
}
const mvView = page => page.evaluate(() => window.SeedanceMV.view());

test('가사 시간 읽기: 「30.5 가사」·「0:36 가사」·「[00:53.00] 가사」·「47-50 가사」·[후렴] 부분 이름 · 「1월의 바람」은 시간이 아니다', async ({ page }) => {
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; });   // 시험 전용 훅(__mvTest)
  await openMaker(page);
  const r = await page.evaluate(text => window.__mvTest.songParseTimedLyrics(text, 95), `${TIMES}\n1월의 바람`);
  expect(r.lines.map(line => [line.t, line.s, line.e, line.sec || ''])).toEqual([
    ['노을 진 거리', 30.5, 36, ''], ['너의 이름', 36, 41.2, ''], ['너와 함께', 41.2, 47, '후렴'], ['별을 세던', 47, 50, '후렴'], ['마지막 밤', 53, 59, '후렴']
  ]);
  expect(r.untimed).toBe(1);   // 「1월의 바람」 — 시간 없이 숫자로 시작하는 가사 줄은 시간으로 읽지 않는다
  /* 끝 초는 다음 줄까지(8초까지), 노래 길이를 넘지 않는다 */
  const tail = await page.evaluate(() => window.__mvTest.songParseTimedLyrics('10 첫 줄\n40 둘째 줄', 42).lines.map(line => [line.s, line.e]));
  expect(tail).toEqual([[10, 18], [40, 42]]);
});

test('음악 탭: 직접 넣은 가사 시간·립싱크가 곡마다 저장되고 기획 AI 에게 가며, Happy Wan 프롬프트는 컷마다 실제 시간의 가사 · 「以原速原音驱动可见主唱口型」', async ({ page }) => {
  const errors = collectErrors(page);
  const draft = { reply: '30초 한 편으로 짰어요.', suggestions: [], plan: PLAN30 };
  const chats = await openSong(page, [draft, draft, draft]);   // 첫 답부터 카드가 있다 — 다음 요청에 컷별 가사 표가 간다
  await expect(page.locator('#mvLog')).toContainText('30초 한 편으로 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await stubComposer(page);
  /* 칸이 보이고, 아직 아무것도 안 골랐다 */
  await expect(page.locator('#mvSongOpts')).toBeVisible();
  await expect(page.locator('#mvLipSing')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#mvLipNone')).toHaveAttribute('aria-pressed', 'false');

  await page.click('#mvLipSing');
  await expect(page.locator('#mvLog')).toContainText('🎤 립싱크: 가수가 화면에서 노래해요 (입 맞춤)');
  await expect(page.locator('#mvLipSing')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#mvTimesSum').click();
  await page.fill('#mvTimes', TIMES);
  await page.click('#mvTimesGo');
  await expect(page.locator('#mvLog')).toContainText('⏱ 가사 시간을 직접 넣었어요 (5줄, 0:30~0:59)');
  await expect(page.locator('#mvTimes')).toHaveValue('');
  await expect(page.locator('#mvTimesSum')).toHaveText('⏱ 가사 시간: 직접 넣음 5줄 — 다시 넣으려면 펼치기');
  await expect(page.locator('#mvTimesBox')).not.toHaveAttribute('open', '');   // 넣으면 접힌다
  await expect(page.locator('#mvTimesClear')).not.toHaveAttribute('hidden', '');

  await page.fill('#mvInput', '1번으로 짜 줘');
  await page.locator('#mvInput').press('Enter');
  await expect.poll(() => chats.length).toBe(2);
  await page.waitForFunction(() => !AITabs.isBusy());
  const ctx = chats[1].messages.at(-1).content;
  expect(ctx).toContain('컷별 가사(실제 시간 — 사용자가 직접 넣은 가사 시간으로 메이커가 계산)');
  expect(ctx).toContain('1컷 0-5초: 「노을 진 거리」');
  expect(ctx).toContain('3컷 10-15초: 「너의 이름」「너와 함께」');   // AI 표는 컷에 1초 넘게 걸린 줄을 모두 (프롬프트는 시작하는 컷에만)
  expect(ctx).toContain('립싱크: 사용자가 「가수가 화면에서 노래(입 맞춤)」를 골랐다');
  const body = page.locator('body');
  await expect(body).toContainText('⏱ 가사 시간: 직접 넣음 (5줄)');
  await expect(body).toContainText('🎤 립싱크: 가수가 화면에서 노래 (입 맞춤)');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:song-ext')));
  expect(saved.song).toMatchObject({ timesFrom: 'user', lipSync: 'sing' });
  expect(saved.song.times.map(line => line.t)).toEqual(['노을 진 거리', '너의 이름', '너와 함께', '별을 세던', '마지막 밤']);

  await page.click('#mvFinalize');
  await expect(page.locator('#mvMake')).toBeVisible();
  const prompt = await page.evaluate(() => window.SeedanceVideoPlan().parts[0].prompt);
  expect(prompt).toContain('@音频1：使用@音频1作为整段视频的背景音乐（共30秒），以原速原音驱动可见主唱口型，画面情绪');
  expect(prompt).not.toContain('歌词跟随上传音轨');   // 시간을 알면 컷마다 적는다
  /* 줄은 그 줄이 시작하는 컷에 한 번만 — AI 가 짐작한 줄이 아니다 */
  const shot = n => prompt.split('\n').find(line => line.startsWith(`镜头 ${n}（`)) || '';
  expect(shot(1)).toContain('主唱（@音频1的原声，用韩语演唱）：「노을 진 거리」');   // 원문: 演唱者 + 声线与唱法 + 语种 + 歌词「」
  expect(shot(2)).toContain('「너의 이름」');
  expect(shot(3)).toContain('「너와 함께」');
  expect(shot(4)).toContain('「별을 세던」');
  expect(shot(5)).toContain('「마지막 밤」');
  expect(shot(6)).not.toContain('演唱');
  expect(prompt).not.toContain('AI가 짐작한');
  expect(prompt).not.toContain('歌词只用于对齐画面情绪与节奏');

  /* 직접 넣은 시간 지우기 → 마무리한 편은 다시 마무리하라고 알린다 */
  await page.locator('#mvTimesSum').click();
  await page.click('#mvTimesClear');
  await expect(page.locator('#mvLog')).toContainText('⏱ 직접 넣은 가사 시간을 지웠어요');
  await expect(page.locator('#mvLog')).toContainText('🎬 마무리를 다시 눌러 주세요');
  expect((await mvView(page)).song.times).toBeUndefined();
  expect(errors).toEqual([]);
});

test('음악 탭: 「📝 가사」 칸에 시간이 붙은 가사를 붙이면 가사와 가사 시간을 함께 받는다 · 「입 맞춤 없음」은 다시 누르면 지운다', async ({ page }) => {
  await openSong(page, [{ reply: '콘셉트 세 가지예요', suggestions: [], plan: {} }], { lyrics: '' });
  await expect(page.locator('#mvLyricsBox')).toBeVisible();
  await page.fill('#mvLyrics', TIMES);
  await page.click('#mvLyricsGo');
  await expect(page.locator('#mvLog')).toContainText('📝 가사와 가사 시간(5줄)을 붙였어요');
  const v = await mvView(page);
  expect(v.song.lyrics).toBe('노을 진 거리\n너의 이름\n너와 함께\n별을 세던\n마지막 밤');
  expect(v.song.timesFrom).toBe('user');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvLipNone');
  await expect(page.locator('#mvLipNone')).toHaveAttribute('aria-pressed', 'true');
  expect((await mvView(page)).song.lipSync).toBe('none');
  await page.click('#mvLipNone');
  await expect(page.locator('#mvLipNone')).toHaveAttribute('aria-pressed', 'false');
  expect((await mvView(page)).song.lipSync).toBeUndefined();
  /* 배경음악(가사 없음)에는 칸이 없다 */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail: { id: 'bgm-1', title: '배경음악', url: 'https://cdn.suno.example/bgm.wav', seconds: 60, lyrics: '', instrumental: true } })));
  await expect(page.locator('#mvSongOpts')).toBeHidden();
});

test('Happy Wan: 고른 립싱크가 기획 글 짐작보다 먼저 — 「입 맞춤 없음」이면 장면에 演唱이 있어도 입 맞춤 말이 없고, 시간을 모르는 립싱크는 「歌词跟随上传音轨」', async ({ page }) => {
  await openMaker(page);
  const composer = read('N4_composer.json');
  const planner = read('N4_planner.json');
  const out = await page.evaluate(({ composer, plan }) => {
    const lyrics = plan.cuts.map(c => c.lyric || '');
    const run = song => { applyAIComposition(composer); setMakerSongPart(song); setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); return lastPromptCn; };
    return {
      guessed: run({ seconds: 30, from: 30, to: 60, lyrics, part: 1, parts: 1, timed: true }),
      none: run({ seconds: 30, from: 30, to: 60, lyrics, part: 1, parts: 1, timed: true, lipSync: false }),
      singUntimed: run({ seconds: 30, from: 30, to: 60, lyrics, part: 1, parts: 1, lipSync: true })
    };
  }, { composer, plan: planner.plan });
  /* 고르지 않았으면 예전대로 기획 글로 본다 (N4 는 입 맞춰 노래하는 기획) */
  expect(out.guessed).toContain('以原速原音驱动可见主唱口型');
  /* 「입 맞춤 없음」: 메이커가 붙이는 입 맞춤 말·노래 줄이 없고, 가사는 노래(@音频1)의 그 자리 가사로만
     (N4 구성 답의 全局控制 에 AI 가 쓴 「口型与歌词同步」은 구성 AI 글이라 그대로 — 기획 AI 에는 「입 맞춤 없음」이 컨텍스트로 간다) */
  expect(out.none).not.toContain('以原速原音驱动可见主唱口型');
  expect(out.none).not.toMatch(/演唱）：「/);
  expect(out.none).toContain('@音频1此处歌词：「불빛 아래 너를 봐」');
  expect(out.none).toContain('@音频1：使用@音频1作为整段视频的背景音乐（共30秒），画面情绪');
  /* 시간을 모르는 립싱크: 컷마다 가사를 적지 않고, 가사는 올린 소리를 따른다 */
  expect(out.singUntimed).toContain('以原速原音驱动可见主唱口型，歌词跟随上传音轨，');
  expect(out.singUntimed).not.toContain('「불빛 아래 너를 봐」');
});

test('Seedance·MAGI-2: 립싱크·컷별 가사를 넣어도 프롬프트가 한 글자도 같다', async ({ page }) => {
  await openMaker(page);
  const composer = read('N4_composer.json');
  const planner = read('N4_planner.json');
  const out = await page.evaluate(({ composer, plan }) => {
    const lyrics = plan.cuts.map(c => c.lyric || '');
    const base = { seconds: 30, from: 30, to: 60, lyrics, part: 1, parts: 1, timed: true };
    const result = {};
    for (const tool of ['seedance_2_5', 'magi_2']) {
      const run = song => { applyAIComposition(composer); setMakerSongPart(song); setMakerTool(tool, { source: 'picker' }); renderPrompt(); return lastPromptCn; };
      result[tool] = [run(base), run(Object.assign({}, base, { lipSync: false, cutLyrics: lyrics.map((_, i) => `다른 가사 ${i}`) })), run(Object.assign({}, base, { lipSync: true }))];
    }
    return result;
  }, { composer, plan: planner.plan });
  for (const [tool, [plain, none, sing]] of Object.entries(out)) {
    expect(plain.length, tool).toBeGreaterThan(100);
    expect(none, tool).toBe(plain);
    expect(sing, tool).toBe(plain);
  }
});

test('자유대화: 영상 창의 노래 파일에도 립싱크·가사 시간 칸이 뜨고, 기획 카드·AI 컨텍스트에 들어간다', async ({ page }) => {
  await openMaker(page);
  const chats = [];
  await page.route('https://api.deepseek.com/**', fakeDeepSeek(chats, [{ reply: '좋아요', suggestions: [], plan: { kind: '뮤직비디오', total: 0, duration: '30s', songStart: 30 } }]));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.evaluate(() => { try { AITabs.select('chat'); } catch (e) { /* 이미 대화 */ } });
  await expect(page.locator('#aiChatSongOpts')).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'video', title: '내 노래', seconds: 95 } })));
  await expect(page.locator('#aiChatSongOpts')).toBeVisible();
  await page.click('#aiChatLipNone');
  await expect(page.locator('#aiChatLog')).toContainText('🎬 립싱크 없음: 화면 속 인물은 노래하지 않아요');
  await page.locator('#aiChatTimesSum').click();
  await page.fill('#aiChatTimes', TIMES);
  await page.click('#aiChatTimesGo');
  await expect(page.locator('#aiChatLog')).toContainText('⏱ 가사 시간을 직접 넣었어요 (5줄');
  await expect(page.locator('#aiChatTimesSum')).toHaveText('⏱ 가사 시간: 직접 넣음 5줄 — 다시 넣으려면 펼치기');
  await page.fill('#aiChatInput', '이 노래 30초부터 뮤직비디오');
  await page.click('#aiChatSendBtn');
  await expect.poll(() => chats.length).toBe(1);
  const ctx = chats[0].messages.at(-1).content;
  expect(ctx).toContain('립싱크: 사용자가 「입 맞춤 없음」을 골랐다');
  expect(ctx).toContain('"lyrics":"노을 진 거리\\n너의 이름');   // 가사를 몰랐으면 시간 붙은 줄의 가사로
  /* 같은 노래 파일을 다시 붙여도 직접 넣은 시간·립싱크는 남는다 */
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'video', title: '내 노래', seconds: 95 } })));
  await expect(page.locator('#aiChatLipNone')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#aiChatTimesSum')).toContainText('직접 넣음 5줄');
});
