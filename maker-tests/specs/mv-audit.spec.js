import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

/* 🎞 노래 영상 기획 점검 (2026-12-09) — 막대 한 번 잘못 눌러 편이 지워짐 · 다시 마무리 실패로 편이 사라짐 · 곡이 바뀌어도 남는 가사 ·
   만든 영상이 있는데 자동으로 다시 마무리 · 다른 곡의 차례 줄 · 노래 끝을 넘는 기획 · 곡을 열기만 해도 저장되어 다른 곡을 밀어냄.
   진짜 DeepSeek·서버는 부르지 않는다 (가짜 응답) */
const SONG_URL = 'https://cdn.suno.example/song-1.wav';
const lyricCut = i => ({ scene: `${i}번 장면`, dialog: '', narration: false, camera: '', light: '', sound: '', lyric: `가사 ${i}번 줄` });
const PLAN60 = {
  kind: '뮤직비디오', goal: '유튜브 쇼츠', ratio: '9:16', total: 60, songStart: 12,
  subject: '20대 여성', event: '노을 진 거리를 걷는다', scene: '도시 골목', dialog: '', tone: '아련함', hook: '', cta: '', ending: '뒤돌아 웃는다',
  cuts: Array.from({ length: 13 }, (_, i) => lyricCut(i + 1)), cast: [], photos: [], open: [], overrides: [],
  axes: { task: ['t2v'], lang: ['none'] }
};
const PLANNED = { reply: '노래 12초부터 60초를 2편으로 나눠 짰어요.', suggestions: [], plan: PLAN60 };

async function openSongPlan(page, more = {}) {
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail })),
    Object.assign({ id: 'song-1', title: '노을 산책', url: SONG_URL, seconds: 95.3, lyrics: '[Verse]\n노을 진 거리', style: 'Korean ballad' }, more));
}
/* DeepSeek 가짜 — 기획 답은 replies 를 차례로 (마지막 것을 되풀이), 비평 AI 는 빈 답(채점 건너뜀) */
function fakeAnswers(chats, replies) {
  return route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const system = String(((body.messages || [])[0] || {}).content || '');
    const answer = system.startsWith('[비평 AI]') ? {} : replies[Math.min(chats.push(body), replies.length) - 1];
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(answer) } }] }) });
  };
}
/* 장면 채우기는 가짜 — 부른 수를 세고, window.__failAt 번째 부름은 실패시킨다. window.__tag 를 장면에 넣어 마무리마다 다른 프롬프트로 */
async function stubComposer(page) {
  await page.evaluate(() => {
    window.__composed = 0;
    window.runAIComposer = async (apiKey, model, request, opts) => {
      window.__composed += 1;
      if (window.__failAt === window.__composed) throw new Error('구성 시험 실패');
      const plan = opts.plan;
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'kdrama').full, plan.axes, { duration: [plan.duration], lang: ['none'] });
      const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
      const value = { axes, content, timeline: plan.cuts.map((cut, i) => ({ scene: `女生镜头${window.__tag || ''}${i + 1}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '', hands: '' })) };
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
/* 확인 창: answer 대로 누르고 문구를 모은다 */
function dialogs(page) {
  const box = { asked: [], answer: false };
  page.on('dialog', dialog => { box.asked.push(dialog.message()); return box.answer ? dialog.accept() : dialog.dismiss(); });
  return box;
}
async function finalizeTwoParts(page, replies = [PLANNED]) {
  const chats = await openKeyMaker(page, replies);
  await stubComposer(page);
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#mvParts .mv-part')).toHaveCount(2);
  await page.waitForFunction(() => !AITabs.isBusy());
  return chats;
}
/* 영상 창이 적는 편 작업 기록(편 번호·길이·프롬프트 서명)을 1편에 하나 넣는다 — 1편을 만든(접수한) 것과 같다 */
async function markPartMade(page) {
  await page.evaluate(() => {
    const part = window.SeedanceVideoPlan().parts[0];
    let h = 5381; const s = `${part.seconds}|${part.prompt}`;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    localStorage.setItem('seedance.partJobs.v1', JSON.stringify({ [`${part.n}:${h}`]: { id: 'job-1', at: Date.now() } }));
    window.dispatchEvent(new CustomEvent('seedance:video-list'));   // 음악 탭이 다시 그린다
  });
}
const prompts = page => page.evaluate(() => (window.SeedanceVideoPlan() || { parts: [] }).parts.map(part => part.prompt));

test('점검 H1: 막대 빈 곳을 누르면 구간이 그대로이고, 마무리한 뒤 손잡이로 바꾸면 먼저 묻는다 (취소하면 그대로 · 화살표도 같은 확인)', async ({ page }) => {
  const box = dialogs(page);
  await finalizeTwoParts(page);
  const rangeText = '0:12 ~ 1:12 · 60초 — 1편 45초 + 2편 15초';
  await expect(page.locator('#mvRangeText')).toHaveText(rangeText);

  /* 빈 곳 (노래 85초쯤) 한 번 누르기 — 아무것도 안 바뀌고 묻지도 않는다 */
  const track = await page.locator('#mvTrack').boundingBox();
  await page.mouse.click(track.x + track.width * 0.9, track.y + track.height / 2);
  await page.waitForTimeout(200);
  expect(box.asked).toEqual([]);
  await expect(page.locator('#mvRangeText')).toHaveText(rangeText);
  await expect(page.locator('#mvParts .mv-part')).toHaveCount(2);

  /* 끝 손잡이를 끌면 확인 창 — 취소하면 구간도 편도 그대로 */
  const handle = await page.locator('#mvHandleB').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 - track.width * 0.1, handle.y + handle.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => box.asked.length).toBe(1);
  expect(box.asked[0]).toContain('마무리한 편 프롬프트가 지워지고');
  expect(box.asked[0]).toContain('🎬 마무리를 다시 해야 해요');
  await expect(page.locator('#mvRangeText')).toHaveText(rangeText);
  await expect(page.locator('#mvParts .mv-part')).toHaveCount(2);
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts.length)).toBe(2);

  /* 화살표로 줄이고 멈추면 같은 확인 — 이번엔 바꾼다 */
  box.answer = true;
  await page.locator('#mvHandleB').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => box.asked.length).toBe(2);
  await expect(page.locator('#mvLog')).toContainText('이미 마무리한 편은 옛 구간이라 지웠어요');
  await expect(page.locator('#mvParts')).toBeHidden();
  expect((await page.evaluate(() => window.SeedanceMV.view())).plan).toMatchObject({ total: 55, songStart: 12 });
});

test('점검 H2: 다시 마무리가 2편에서 실패하면 앞서 마무리한 편이 그대로 남고 메이커에도 다시 뜬다', async ({ page }) => {
  await finalizeTwoParts(page);
  const before = await prompts(page);
  expect(before).toHaveLength(2);
  await page.evaluate(() => { window.__tag = 'B'; window.__failAt = window.__composed + 2; });   // 다시 마무리: 1편은 되고 2편에서 실패
  await page.click('#mvFinalize');
  await expect(page.locator('#aiStatus')).toContainText('구성 시험 실패');
  await expect(page.locator('#mvLog')).toContainText('⚠ 2편을 쓰다 실패해 다시 마무리하지 못했어요. 앞서 마무리한 2편은 그대로예요');
  expect(await prompts(page)).toEqual(before);                                   // 메이커에 옛 1편이 떠 있고 편 목록도 옛 것
  await expect(page.locator('#mvParts .mv-part')).toHaveCount(2);
  await expect(page.locator('#mvMake')).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:song-1')).parts.map(part => part.prompt));
  expect(saved).toEqual(before);
});

test('점검 M1·M2: 다른 곡을 열면 쓰던 가사·메시지를 비우고(같은 곡은 그대로), 엔진이 못 받은 메시지는 지우지 않는다', async ({ page }) => {
  const chats = await openKeyMaker(page, [{ reply: '좋아요.', suggestions: [], plan: {} }]);
  await openSongPlan(page, { id: 'song-a', title: 'A 노래', lyrics: '' });
  await expect(page.locator('#mvLyricsBox')).toBeVisible();
  await page.fill('#mvLyrics', 'A곡 가사');
  await page.fill('#mvInput', 'A곡에 할 말');
  await page.click('#mvBack');
  await openSongPlan(page, { id: 'song-a', title: 'A 노래', lyrics: '' });
  await expect(page.locator('#mvLyrics')).toHaveValue('A곡 가사');               // 같은 곡: 그대로
  await expect(page.locator('#mvInput')).toHaveValue('A곡에 할 말');
  await page.click('#mvBack');
  await openSongPlan(page, { id: 'song-b', title: 'B 노래', lyrics: '' });
  await expect(page.locator('#mvTitle')).toContainText('B 노래');
  await expect(page.locator('#mvLyrics')).toHaveValue('');                       // 다른 곡: 비운다
  await expect(page.locator('#mvInput')).toHaveValue('');

  /* 키가 없으면 엔진이 받지 못한다 — 쓴 글이 남는다. 키를 넣고 다시 보내면 보내지고 비워진다 */
  await page.evaluate(() => { document.getElementById('aiApiKey').value = ''; });
  await page.fill('#mvInput', '가사 없이 해 줘');
  await page.click('#mvSendBtn');
  await expect(page.locator('#aiStatus')).toContainText('DeepSeek API 키를 입력하세요');
  await expect(page.locator('#mvInput')).toHaveValue('가사 없이 해 줘');
  expect(chats).toHaveLength(0);
  await page.evaluate(() => { document.getElementById('aiApiKey').value = 'sk-test-live-0000'; });
  await page.click('#mvSendBtn');
  await expect(page.locator('#mvLog')).toContainText('좋아요.');
  await expect(page.locator('#mvInput')).toHaveValue('');
  /* 자유대화 임시 글은 건드리지 않는다 */
  expect(await page.evaluate(() => localStorage.getItem('seedanceChatDraft'))).toBeNull();
});

test('점검 M3: 만든 영상이 있으면 「🎬 다시 마무리」 전에 묻고, 대화로 고쳐도 자동으로 다시 마무리하지 않는다', async ({ page }) => {
  const box = dialogs(page);
  const tweaked = { reply: '분위기를 밝게 바꿨어요.', suggestions: ['좋아요'], plan: Object.assign({}, PLAN60, { tone: '밝음' }) };
  await finalizeTwoParts(page, [PLANNED, tweaked]);
  await markPartMade(page);
  const before = await prompts(page);
  const composed = await page.evaluate(() => window.__composed);
  await expect(page.locator('#mvParts .mv-part').nth(0).locator('em')).toHaveText('⏳ 접수함');

  /* 대화로 고친다 — 카드는 바뀌지만 편 프롬프트는 그대로, 다시 마무리를 누르라고 알린다 */
  await page.fill('#mvInput', '분위기를 밝게 해 줘');
  await page.click('#mvSendBtn');
  await expect(page.locator('#mvLog')).toContainText('자동으로 다시 쓰지 않았어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(await page.evaluate(() => window.__composed)).toBe(composed);
  expect(await prompts(page)).toEqual(before);
  await expect(page.locator('#mvParts .mv-part').nth(0).locator('em')).toHaveText('⏳ 접수함');   // 만든 영상 연결이 그대로
  expect((await page.evaluate(() => window.SeedanceMV.view())).suggestions).toContain('좋아요');   // 빠른 답 칩이 남는다 (알림을 같은 말풍선에)

  /* 「🎬 다시 마무리」 — 묻고, 취소하면 아무것도 안 한다 */
  await page.click('#mvFinalize');
  await expect.poll(() => box.asked.length).toBe(1);
  expect(box.asked[0]).toContain('이미 만든 영상이 있어요');
  expect(box.asked[0]).toContain('크레딧이 다시 들어요');
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__composed)).toBe(composed);
  expect(await prompts(page)).toEqual(before);
  /* 확인하면 다시 마무리한다 */
  box.answer = true;
  await page.evaluate(() => { window.__tag = 'N'; });
  await page.click('#mvFinalize');
  await expect.poll(() => page.evaluate(() => window.__composed)).toBe(composed + 2);
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(await prompts(page)).not.toEqual(before);
});

test('점검 M6·L1·L2: 다른 곡의 차례 줄은 이 곡에 띄우지 않고, 멈춘 뒤에는 「만드는 중」이라 하지 않는다', async ({ page }) => {
  await finalizeTwoParts(page);
  await expect(page.locator('#mvProgressText')).toHaveText('2편 프롬프트 완성 — 「🎞 영상 만들기」 한 번으로 고른 편을 차례로 보내요');
  await expect(page.locator('#mvLog')).not.toContainText('한 번에 보냅니다');
  const progress = (text, ctx) => page.evaluate(([t, c]) => window.dispatchEvent(new CustomEvent('seedance:parts-progress', { detail: { text: t, running: true, ctx: c } })), [text, ctx]);
  await progress('다른 곡 1편 만드는 중', 'mv:other-song');
  await expect(page.locator('#mvProgressText')).not.toContainText('다른 곡');
  await progress('1편 만드는 중 — 다 되면 2편', 'mv:song-1');
  await expect(page.locator('#mvProgressText')).toHaveText('🎬 1편 만드는 중 — 다 되면 2편');
  await progress('', 'mv:song-1');

  /* 접수한 편이 실패로 끝나면 단계·안내 줄이 「만드는 중」이 아니다 */
  await markPartMade(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:video-list')));
  await expect(page.locator('#mvSteps li[data-step="3"]')).toHaveText('3만드는 중');     // 접수함(목록에 아직 없음) = 만드는 중
  await expect(page.locator('#mvReady')).toContainText('이 페이지를 열어 두세요');
  await page.evaluate(() => { window.SeedancePartVideos = () => [{ n: 1, start: 0, seconds: 45, job: 'job-1', status: 'failed', url: '' }, { n: 2, start: 45, seconds: 15, job: '', status: '', url: '' }]; });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:video-list')));
  await expect(page.locator('#mvSteps li[data-step="3"]')).toHaveText('3영상 만들기');
  await expect(page.locator('#mvReady')).toContainText('멈췄거나 못 만든 편이 있어요');
  await expect(page.locator('#mvProgressText')).toHaveText('🎬 2편 중 0편 완성');
});

test('점검 M5·M4: 노래 끝을 넘는 기획은 노래 끝까지로 줄이고, 엔진이 다른 곡을 연 동안에는 앞 곡의 대화·단추를 보이지 않는다', async ({ page }) => {
  await openKeyMaker(page, [PLANNED]);
  await openSongPlan(page, { id: 'short-song', seconds: 50 });                    // 12초부터 60초 → 노래는 50초에 끝난다
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect((await page.evaluate(() => window.SeedanceMV.view())).plan).toMatchObject({ total: 38, songStart: 12 });

  /* 화면은 다음 곡인데 엔진은 아직 앞 곡(short-song)에 있다 (AI 작업 중이면 끝난 뒤에 바꿔 끼운다) — 기다린다는 말만.
     엔진은 한가하면 바로 바꿔 끼우므로, 시험에서는 앞 곡 번호를 돌려주게 해 본다 */
  await page.click('#mvBack');
  await openSongPlan(page, { id: 'next-song', title: '다음 노래', url: '', seconds: 0, lyrics: '' });
  await expect(page.locator('#mvTitle')).toContainText('다음 노래');
  await page.evaluate(() => {
    const real = window.SeedanceMV.view;
    window.SeedanceMV.view = () => Object.assign(real(), { id: 'short-song', wanted: 'next-song' });
    window.dispatchEvent(new CustomEvent('seedance:mv-changed'));
  });
  await expect(page.locator('#mvNote')).toHaveText('다른 AI 작업이 끝나면 이 곡의 기획을 열어요…');
  await expect(page.locator('#mvLog')).toBeHidden();
  await expect(page.locator('#mvBoard')).toBeHidden();
  await expect(page.locator('#mvRange')).toBeHidden();
  await expect(page.locator('.mv-actions')).toBeHidden();
  await expect(page.locator('#mvInput')).toBeDisabled();
});

test('점검 L6: 곡을 열기만 해서는 저장하지 않고, 12곡이 넘으면 마무리한 편이 없는 오래된 곡부터 지운다', async ({ page }) => {
  await openMaker(page);
  await page.click('#aiTabMusic');
  /* 키 없이 가사 없는 곡을 연다 — 대화가 시작되지 않으니 저장도, 목록 자리도 없다 */
  await openSongPlan(page, { id: 'peek-song', lyrics: '' });
  await expect(page.locator('#mvLog')).toContainText('가사를 아직 몰라요');
  expect(await page.evaluate(() => [localStorage.getItem('seedanceMV:peek-song'), localStorage.getItem('seedanceMVIndex')])).toEqual([null, null]);
  await page.click('#mvBack');

  /* 12곡 저장본: 가장 오래된 old-0 은 마무리한 편이 있고, old-1 부터는 대화만 */
  await page.evaluate(() => {
    const now = Date.now();
    const index = [];
    for (let i = 0; i < 12; i++) {
      const id = `old-${i}`;
      localStorage.setItem(`seedanceMV:${id}`, JSON.stringify({ v: 1, at: now, messages: [{ role: 'user', text: `${id} 이야기` }], parts: i === 0 ? [{ n: 1, start: 0, seconds: 30, prompt: '옛 편' }] : null }));
      index.unshift({ id, at: now - i });
    }
    localStorage.setItem('seedanceMVIndex', JSON.stringify(index));   // 앞이 최근: old-11 … old-0
  });
  const chats = [];
  await page.route('https://api.deepseek.com/**', fakeAnswers(chats, [{ reply: '새 곡 답', suggestions: [], plan: {} }]));
  await page.evaluate(() => { document.getElementById('aiApiKey').value = 'sk-test-live-0000'; });
  await openSongPlan(page, { id: 'new-song' });                                   // 첫마디를 보내 저장된다
  await expect(page.locator('#mvLog')).toContainText('새 곡 답');
  const after = await page.evaluate(() => ({
    index: JSON.parse(localStorage.getItem('seedanceMVIndex')).map(entry => entry.id),
    old0: !!localStorage.getItem('seedanceMV:old-0'), old1: !!localStorage.getItem('seedanceMV:old-1'), old2: !!localStorage.getItem('seedanceMV:old-2')
  }));
  expect(after.index).toHaveLength(12);
  expect(after.index[0]).toBe('new-song');
  expect(after.index).toContain('old-0');                                         // 마무리한 편이 있는 곡은 남는다
  expect(after.index).not.toContain('old-1');                                     // 그 밖에서 가장 오래된 곡을 지운다
  expect(after).toMatchObject({ old0: true, old1: false, old2: true });
});
