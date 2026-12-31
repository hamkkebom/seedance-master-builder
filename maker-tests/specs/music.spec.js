import { test, expect } from '@playwright/test';
import { blockNetwork, collectErrors, openMaker, MAKER_URL } from './helpers.js';

/* 🎵 음악 탭: 대화로 배경음악·노래를 정하고, 비밀번호 로그인의 중계 서버(/suno/*)로 수노에 만들기를 부탁한다.
   진짜 중계 서버·DeepSeek·수노는 부르지 않는다 (가짜 응답) */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);

/* 고정 축(종류·모델·길이·목소리·수노 변주…)은 보기 key만 고르고, 칸(장르·분위기·템포·악기…)은 AI가 영어 구절을 지어 쓴다.
   칸 순서는 일부러 섞었다 — 메이커가 정해진 순서로 잇는다 */
const BGM = {
  axes: { kind: ['bgm'], model: ['v61'], length: ['auto'], variety: ['exact'] },
  slots: { use: 'unobtrusive background, leaves space for voice-over', exclude: 'vocals, humming', tempo: 'relaxed, 85 BPM', genre: 'lo-fi hip hop', inst: 'electric piano, drums', mood: 'calm, peaceful, warm', prod: 'lo-fi texture, vinyl crackle' },
  title: '노을 산책', lyrics: '', detail: 'gentle swing feel', durationSec: 0
};
/* 메이커가 이어 붙여 수노에 그대로 보내는 스타일: 종류 → 장르 → 분위기 → 템포 → 악기 → 소리 질감 → 쓰임 → 덧붙임 */
const BGM_STYLE = 'instrumental, no vocals, lo-fi hip hop, calm, peaceful, warm, relaxed, 85 BPM, electric piano, drums, lo-fi texture, vinyl crackle, unobtrusive background, gentle swing feel';
const BGM_REPLY = { reply: '15초 영상에 맞춰 20초짜리 잔잔한 배경음악으로 정했어요. 이대로 만들까요? 한 번에 2곡이 나와요.', suggestions: ['조금 더 밝게'], brief: BGM, ready: true, make: false };
const LYRICS = '[Verse]\n아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요\n[Chorus]\n괜찮아요 오늘도\n천천히 걸어가요';
const SONG = {
  axes: { kind: ['song'], model: ['v61'], length: ['120'], vocal: ['female'], variety: ['exact'] },
  slots: { genre: 'Korean ballad', mood: 'warm, comforting', tempo: 'slow, 72 BPM', inst: 'piano, strings', timbre: 'soft warm vocals', lang: 'Korean lyrics', form: 'short verse-chorus song' },
  title: '천천히 걸어가요', lyrics: LYRICS, detail: '', durationSec: 0
};
const SONG_STYLE = 'Korean ballad, warm, comforting, slow, 72 BPM, piano, strings, soft warm female vocals, Korean lyrics, short verse-chorus song';
const withAxes = (brief, axes, more = {}) => Object.assign({}, brief, { axes: Object.assign({}, brief.axes, axes) }, more);
const withSlots = (brief, slots, more = {}) => Object.assign({}, brief, { slots: Object.assign({}, brief.slots, slots) }, more);

/* 가짜 중계 서버: 비밀번호 로그인 · DeepSeek(서버 경유) · 수노(/suno/*) — 받은 요청을 모두 적어 둔다 */
async function fakeRelay(page, opts = {}) {
  const st = {
    replies: opts.replies || [BGM_REPLY], chats: [], calls: [], generate: [], extend: [], relyric: [], uploads: [], extendCode: opts.extendCode || 200, uploadCode: 200, tasks: 0, lists: 0,
    status: opts.status || { configured: true, credits: 1234, usedToday: 3, dailyLimit: 20 },
    statusCode: opts.statusCode || 200, generateCode: opts.generateCode || 200, generateError: opts.generateError || '',
    stage: 'pending', taskFailed: !!opts.taskFailed, items: [],
    critics: opts.critics || [], criticCode: opts.criticCode || 200, reviews: []   // 음악감독 검수 호출은 따로 쌓는다 (chats 순서를 건드리지 않게)
  };
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: false }) }));
  await page.route(`${PROXY}/deepseek/**`, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (String(body.messages && body.messages[0] && body.messages[0].content).startsWith('[음악감독 검수]')) {
      st.reviews.push(body);
      if (st.criticCode !== 200) return route.fulfill({ status: st.criticCode, contentType: 'application/json', body: JSON.stringify({ error: { message: '검수 실패' } }) });
      const critic = st.critics.length ? st.critics[Math.min(st.reviews.length, st.critics.length) - 1] : {};
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof critic === 'string' ? critic : JSON.stringify(critic) } }] }) });
    }
    st.chats.push(body);
    const reply = st.replies[Math.min(st.chats.length, st.replies.length) - 1];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: reply && typeof reply.raw === 'string' ? reply.raw : JSON.stringify(reply) } }] }) });   // raw: 깨진 JSON 같은 날것 답
  });
  await page.route(`${PROXY}/suno/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/suno\//, '/suno/');
    st.calls.push({ path, method: req.method(), auth: req.headers()['authorization'] || '' });
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/suno/status') return st.statusCode === 200 ? json(st.status) : json({ error: { message: `status ${st.statusCode}` } }, st.statusCode);
    if (path === '/suno/generate') {
      st.generate.push(JSON.parse(req.postData() || '{}'));
      if (st.generateCode !== 200) return json({ error: { message: st.generateError || `generate ${st.generateCode}` } }, st.generateCode);
      return json({ taskId: `task-${st.generate.length}`, usedToday: 4, dailyLimit: 20 });
    }
    if (path === '/suno/extend') {   // 끝부분 다시 만들기
      st.extend.push(JSON.parse(req.postData() || '{}'));
      if (st.extendCode !== 200) return json({ error: { message: st.extendCode === 404 ? '없는 경로입니다.' : `extend ${st.extendCode}` } }, st.extendCode);
      return json({ taskId: `redo-${st.extend.length}`, usedToday: 5, dailyLimit: 20 });
    }
    if (path === '/suno/upload') {    // 밖에서 만든 노래 파일
      st.uploads.push({ name: url.searchParams.get('name'), type: req.headers()['content-type'], size: (req.postDataBuffer() || Buffer.alloc(0)).length });
      if (st.uploadCode !== 200) return json({ error: { message: `upload ${st.uploadCode}` } }, st.uploadCode);
      return json({ uploadUrl: `https://tempfile.suno.example/maker/up-${st.uploads.length}.wav`, uploadSig: 'a'.repeat(32) });
    }
    if (path === '/suno/relyric') {   // 가사만 바꾸기
      st.relyric.push(JSON.parse(req.postData() || '{}'));
      return json({ taskId: `lyric-${st.relyric.length}`, usedToday: 6, dailyLimit: 20 });
    }
    if (path === '/suno/task') {
      st.tasks++;
      const id = url.searchParams.get('id');
      if (st.taskFailed) return json({ status: 'GENERATE_AUDIO_FAILED', done: false, failed: true, error: '스타일 문장에 쓸 수 없는 말이 있어요', tracks: [] });
      const done = st.stage === 'done';
      return json({
        status: done ? 'SUCCESS' : 'FIRST_SUCCESS', done, failed: false, error: '',
        tracks: [1, 2].map(n => ({ id: `${id}-t${n}`, title: `노을 산책 ${n}`, audioUrl: done ? `https://cdn.suno.example/${id}-${n}.mp3` : '', streamUrl: `https://stream.suno.example/${id}-${n}`, imageUrl: '', duration: done ? 95.3 : 0, tags: 'lofi', lyrics: st.trackLyrics || '' }))
      });
    }
    if (path === '/suno/list') {
      st.lists++;
      return json({ items: st.generate.map((body, i) => ({ taskId: `task-${i + 1}`, kind: body.kind, title: body.title, at: '2026-12-04T03:00:00Z' })).reverse() });
    }
    return json({ error: { message: '없는 경로입니다.' } }, 404);
  });
  return st;
}

/* 비밀번호로 로그인한 메이커 (확인 간격은 짧게) */
async function openWithPassword(page) {
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; });
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
}
async function setup(page, opts) {
  await blockNetwork(page);
  const st = await fakeRelay(page, opts);
  await openWithPassword(page);
  return st;
}
/* 메이커에 15초 영상 기획이 있는 상태 */
async function seedMaker(page, duration = '15s') {
  await page.evaluate(duration => {
    const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'drama').basic, { duration: [duration] });
    const content = {}; AI_CONTENT_FIELDS.forEach(field => { content[field] = ''; });
    content.subject = '七十岁出头的韩国奶奶';
    applyAIComposition({ axes, content, timeline: [
      { scene: '她独自坐在餐桌前吃早饭', dialog: '', cam: '中景', narration: false, light: '', sfx: '' },
      { scene: '她在窗边微笑', dialog: '', cam: '全景', narration: false, light: '', sfx: '' },
      { scene: '她看着手机', dialog: '', cam: '近景', narration: false, light: '', sfx: '' },
      { scene: '她走向阳台', dialog: '', cam: '全景', narration: false, light: '', sfx: '' }
    ] });
  }, duration);
}
async function talkUntilCard(page, text = '할머니 영상에 쓸 잔잔한 배경음악') {
  await page.click('#aiTabMusic');
  await page.fill('#muChatInput', text);
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(1);
}
const sunoPaths = st => st.calls.map(call => call.path);

test('음악 탭: 대화로 배경음악을 정하고 → 확인 → 수노에 부탁 → 만드는 중에도 듣고 → 다 되면 2곡을 듣고 내려받는다', async ({ page }) => {
  const errors = collectErrors(page);
  const st = await setup(page);
  await seedMaker(page);
  await page.click('#aiTabMusic');
  await expect(page.locator('#railMusic')).toBeVisible();
  await expect(page.locator('#muChatLog')).toContainText('가사 있는 노래');
  await expect(page.locator('#muChatLog')).toContainText('메이커에 지금 기획이 있어요');
  await expect(page.locator('#muChatLog')).not.toContainText('비밀번호로 로그인했을 때만');
  await expect.poll(() => st.lists).toBe(1);                       // 탭을 열면 팀 목록을 받는다
  await expect(page.locator('#muEmpty')).toBeVisible();
  await expect(page.locator('.mu-foot')).toContainText('2주');
  await expect(page.locator('#muGo')).toBeDisabled();

  /* 빠른 답 → DeepSeek 한 번 → 정한 음악 카드 */
  await page.locator('#muChatSuggest .ai-chip', { hasText: '지금 기획에 맞는 배경음악' }).click();
  await expect(page.locator('#muChatLog')).toContainText('20초짜리 잔잔한 배경음악');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('배경음악 (가사 없음)');
  await expect(card).toContainText('노을 산책');
  await expect(card).toContainText('20초 (자동 — 영상 15초 + 여유 5초)');   // 자동 길이 = 메이커 영상 15초 + 5초
  await expect(card).toContainText('85 BPM');
  await expect(card.locator('dt', { hasText: '쓰임' })).toHaveCount(1);     // 칸마다 AI가 쓴 글 그대로
  await expect(card).toContainText('unobtrusive background');                // 목소리 말(voice-over)은 배경음악 칸에서 메이커가 뺀다
  await expect(card).not.toContainText('voice-over');
  await expect(card.locator('dt', { hasText: '목소리' })).toHaveCount(0);  // 배경음악에는 목소리 줄이 없다
  await expect(card).toContainText('V6.1');
  await expect(card).toContainText('프롬프트 그대로');
  await expect(card.locator('pre.mu-style')).toHaveText(BGM_STYLE);        // 수노에 보내는 스타일을 카드에 그대로
  await expect(card.locator('pre.mu-negative')).toHaveText('vocals, humming');
  await expect(card).not.toContainText('아직 정할 것');
  expect(st.chats).toHaveLength(1);
  expect(st.chats[0]).toMatchObject({ reasoning_effort: 'high', max_tokens: 393216 });
  const system = st.chats[0].messages[0].content;
  expect(system).toContain('instrumental');
  expect(system).toContain('[Chorus]');
  expect(system).toContain('가수·밴드');
  expect(system).toContain('말과 brief가 다르면');                  // 바꿨다고 말한 것은 brief 에도 넣는다
  /* 축 계약: 고정 축의 보기 key와, 칸의 이름·꼭 채울지·규칙·예시를 AI에게 그대로 보여 준다 */
  expect(system).toContain('[축 계약]');
  /* 2026-12-15 자유 기획 D10: 꼭 채울 칸은 없다 — 템포의 BPM은 길이를 정한 노래만 꼭. 장르 예시는 한국 쪽에 쏠리지 않게 섞는다(D11) */
  expect(system).toContain('"id":"genre","title":"장르","hint"');
  expect(system).not.toContain('"required":true');
  expect(system).toContain('"id":"tempo","title":"템포","hint":"\\"NN BPM\\" 숫자(40~220)가 있으면 길이를 셀 때 쓴다 — 길이를 정한 노래는 꼭"');
  expect(system).toContain('"examples":["acoustic folk ballad","lo-fi hip hop"');
  expect(system).toContain('"Korean trot"');
  expect(system).toContain('"key":"v61"');
  expect(system).not.toMatch(/v6wild|v6mini/i);
  expect(system).toContain('"slotMaxChars":60');
  expect(system).toContain('"id":"exclude","title":"빼는 소리","max":1000');   // 빼는 소리는 스타일 밖이라 수노 한도인 1000자까지
  expect(system).toContain('"defaults":{"kind":"bgm","model":"v61","length":"auto","variety":"exact"}');
  expect(system).toContain('"slotDefaults":{"lang":"Korean lyrics"}');
  expect(system).toContain('예시일 뿐');                            // 예시는 베끼지 말고 이 음악에 맞게 짓는다
  expect(system).not.toContain('V4');
  const last = st.chats[0].messages.at(-1).content;
  expect(last).toContain('메이커 영상 길이: 15초');
  expect(last).toContain('"duration":["15s"]');
  expect(last).toContain('七十岁出头的韩国奶奶');
  expect(last).toContain('음악 만들기: 할 수 있다');
  expect(sunoPaths(st)).toEqual(['/suno/list']);                   // 대화만으로는 수노에 부탁하지 않는다
  await expect(page.locator('#muGo')).toBeEnabled();
  await expect(page.locator('#muGoNote')).toContainText('한 번에 2곡 · 누르면 바로 만들어요');

  /* 「🎵 이대로 만들기」 → 상태 확인(오늘 팀 한도) → 확인 창 없이 바로 만들기 부탁 (2026-12-04 사용자 결정: 「누르면 바로 만들어야지」)
     창이 뜨면 「취소」로 닫아 만들지 못하게 해 둔다 — 창이 다시 생기면 이 시험이 깨진다 */
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(1);
  expect(asked).toEqual([]);
  await expect(page.locator('#aiStatus')).toContainText('오늘 팀 4/20');                       // 만든 뒤 남은 한도·크레딧은 상태 줄에 보인다
  await expect(page.locator('#aiStatus')).toContainText('만들기 전 수노 크레딧 1,234');
  /* 카드에 보인 그대로 보낸다 — 모델은 V6.1 하나, 변주 0(스타일을 고쳐 쓰지 않음). 배경음악에는 가사·목소리를 보내지 않는다 */
  expect(st.generate[0]).toEqual({ kind: 'bgm', model: 'V6_1', title: '노을 산책', style: BGM_STYLE, duration: 20, variety: 0, negativeTags: 'vocals, humming' });
  expect(sunoPaths(st).slice(0, 3)).toEqual(['/suno/list', '/suno/status', '/suno/generate']);
  expect(new Set(st.calls.map(call => call.auth))).toEqual(new Set([`Bearer ${TOKEN}`]));   // 늘 통행증으로

  /* 만드는 중: 먼저 들어 볼 수 있다 (스트림), 내려받기는 아직 없다 */
  const job = page.locator('#muChatLog .mu-job');
  await expect(job.locator('audio')).toHaveCount(2);
  await expect(job.locator('audio').first()).toHaveAttribute('src', 'https://stream.suno.example/task-1-1');
  await expect(job.locator('audio').first()).toHaveAttribute('preload', 'none');
  await expect(job.locator('a[download]')).toHaveCount(0);
  await expect(job).toContainText('먼저 들어 볼 수 있어요');
  await expect.poll(() => st.lists).toBeGreaterThanOrEqual(2);     // 부탁한 뒤 목록을 다시 받는다
  await expect(page.locator('#muList .mu-item')).toHaveCount(1);
  await expect(page.locator('#muList')).toContainText('노을 산책');
  await expect(page.locator('#muList .mu-badge')).toHaveText('배경음악');

  /* 다 되면: 2곡 · 파일 주소로 재생 · 내려받기 · 다음 할 일 */
  const listsBefore = st.lists;
  st.stage = 'done';
  await expect(job).toContainText('음악이 나왔어요');
  await expect(job.locator('audio')).toHaveCount(2);
  await expect(job.locator('audio').nth(0)).toHaveAttribute('src', 'https://cdn.suno.example/task-1-1.mp3');
  await expect(job.locator('audio').nth(1)).toHaveAttribute('src', 'https://cdn.suno.example/task-1-2.mp3');
  const links = job.locator('a[download]');
  await expect(links).toHaveCount(2);
  await expect(links.nth(1)).toHaveAttribute('href', 'https://cdn.suno.example/task-1-2.mp3');
  await expect(links.nth(1)).toHaveAttribute('target', '_blank');
  await expect(links.nth(1)).toHaveAttribute('rel', 'noopener');
  await expect(links.nth(0)).toHaveText('⬇ 내려받기 (새 탭)');
  await expect(job.locator('.mu-track-top').first()).toContainText('1분 35초');   // 곡마다 실제 길이
  await expect(job.locator('.ai-chip', { hasText: '다시 만들기' })).toBeVisible();
  await expect(job.locator('.ai-chip', { hasText: '더 잔잔하게' })).toBeVisible();
  await expect.poll(() => st.lists).toBeGreaterThan(listsBefore);  // 다 되면 목록을 다시 받는다
  /* 다 된 뒤에는 더 묻지 않는다 */
  const tasksDone = st.tasks;
  await page.waitForTimeout(600);
  expect(st.tasks).toBe(tasksDone);

  /* 왼쪽 목록의 곡을 누르면 그때 불러와 그 자리에서 들려준다 */
  await page.locator('#muList .mu-item-btn').first().click();
  await expect(page.locator('#muList audio')).toHaveCount(2);
  await expect(page.locator('#muList audio').first()).toHaveAttribute('src', 'https://cdn.suno.example/task-1-1.mp3');
  await expect(page.locator('#muList a[download]').first()).toHaveAttribute('href', 'https://cdn.suno.example/task-1-1.mp3');
  expect(errors).toEqual([]);
});

test('음악 탭: 노래는 가사·목소리까지 보내고, "만들어 줘"라고 하면 확인 뒤 바로 만든다', async ({ page }) => {
  const st = await setup(page, { replies: [
    { reply: '가사를 써 봤어요. 여성 목소리로 할까요?', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '네, 이대로 만들게요.', suggestions: [], brief: SONG, ready: true, make: true }
  ] });
  await talkUntilCard(page, '할머니께 드리는 따뜻한 노래 만들어 줘');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).toContainText('노래 (가사 있음)');
  await expect(card).toContainText('2분');
  await expect(card).toContainText('여성');
  await expect(card.locator('dt', { hasText: '짜임' })).toHaveCount(1);
  await expect(card).toContainText('short verse-chorus song');
  await expect(card.locator('pre.mu-style')).toHaveText(SONG_STYLE);
  await expect(card.locator('pre.mu-negative')).toHaveCount(0);       // 빼는 소리를 정하지 않았으면 보내지 않는다
  await expect(card.locator('summary')).toHaveText('가사 보기 (4줄 · 이대로 보내요)');
  await card.locator('summary').click();                            // 가사는 접혀 있다 — 펼쳐서 본다
  await expect(card.locator('.mu-lyrics div')).toContainText('[Chorus]');
  await expect(card.locator('.mu-lyrics div')).toHaveText(LYRICS);   // 끝맺음 칸이 비었으면 [End] 를 붙이지 않는다 (2026-12-15 자유 기획 D2)
  expect(st.generate).toHaveLength(0);

  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  await page.fill('#muChatInput', '좋아요, 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(asked).toEqual([]);                                           // 본 카드를 「만들어 줘」 하면 바로 만든다
  expect(st.generate[0]).toEqual({ kind: 'song', model: 'V6_1', title: '천천히 걸어가요', style: SONG_STYLE, duration: 120, variety: 0, lyrics: LYRICS, vocalGender: 'f' });
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(1);   // 정한 음악이 그대로면 카드를 또 내지 않는다
  await expect(page.locator('#muChatLog .mu-job audio')).toHaveCount(2);

  /* 「＋ 새 대화」: 대화와 정한 음악을 비운다 (만든 음악 목록은 그대로) */
  await page.click('#muResetBtn');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(0);
  await expect(page.locator('#muChatLog .mu-job')).toHaveCount(0);
  await expect(page.locator('#muGo')).toBeDisabled();
  await expect(page.locator('#muList .mu-item')).toHaveCount(1);
});

test('음악 탭: 첫 말이 "노래 만들어 줘"여도 카드부터 보이고 묻는다 · 가사의 연주·소리 설명 괄호 줄은 [꼬리표]로 바꾼다', async ({ page }) => {
  /* 2026-12-04 진짜 수노로 써 보고: 첫 말에 바로 확인 창이 떴고, 가사에 「(가벼운 기타 리프)」가 들어갔다 (수노는 괄호를 노래로 부른다) */
  const cued = Object.assign({}, SONG, { lyrics: `[Intro]\n(가벼운 기타 리프)\n${LYRICS}\n(파도 소리)\n(너의 목소리)\n(전주에서 만나요)\n[Outro]\n(Soft piano outro)\n（간주）\n라라라 (라라라)` });
  /* 연주·소리 설명 → [꼬리표] (수노가 부르지 않는다) · 「(너의 목소리)」「(전주에서 만나요)」「(라라라)」는 부르는 말이라 그대로 */
  const CLEAN = `[Intro]\n[가벼운 기타 리프]\n${LYRICS}\n[파도 소리]\n(너의 목소리)\n(전주에서 만나요)\n[Outro]\n[Soft piano outro]\n[간주]\n라라라 (라라라)`;
  const st = await setup(page, { replies: [
    { reply: '네, 이대로 만들게요.', suggestions: [], brief: cued, ready: true, make: true }   // 첫 답부터 make: true
  ] });
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  await talkUntilCard(page, '할머니께 드리는 노래 하나 만들어 줘');
  const card = page.locator('#muChatLog .mu-card');
  await card.locator('summary').click();
  await expect(card.locator('.mu-lyrics div')).toHaveText(CLEAN);
  await expect(card.locator('summary')).toHaveText('가사 보기 (7줄 · 이대로 보내요)');   // 꼬리표는 부르는 줄로 세지 않는다
  await expect(page.locator('#muChatLog .mu-note')).toContainText('처음 정한 음악이라 카드부터 보여 드려요');
  await expect(page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' })).toBeVisible();
  await expect(page.locator('#muGo')).toBeEnabled();
  await page.waitForTimeout(300);
  expect(sunoPaths(st)).not.toContain('/suno/status');                 // 수노 상태 확인도, 부탁도 없다
  expect(asked).toEqual([]);
  expect(st.generate).toHaveLength(0);
  expect(st.chats[0].messages[0].content).toContain('연주·소리 설명');
  expect(st.chats[0].messages[0].content).toContain('첫 카드 전');
  expect(st.chats[0].messages.at(-1).content).toContain('정한 음악 카드: 아직 안 보여 줬다');

  await page.click('#muGo');                                           // 카드를 보고 누르면 그때 바로 만든다
  await expect.poll(() => st.generate.length).toBe(1);
  expect(asked).toEqual([]);
  expect(st.generate[0].lyrics).toBe(CLEAN);
});

test('음악 탭: 카드를 본 뒤라도 이번 답에서 종류·가사가 바뀌면 바로 만들지 않고 새 카드부터 보인다', async ({ page }) => {
  const st = await setup(page, { replies: [
    BGM_REPLY,                                                                                   // 배경음악 카드 (make: false)
    { reply: '노래로 바꿔 만들게요.', suggestions: [], brief: SONG, ready: true, make: true },   // 종류·가사가 바뀌었는데 make: true
    { reply: '네, 이대로 만들게요.', suggestions: [], brief: {}, ready: true, make: true }        // 바뀐 것 없이 make: true → 만든다
  ] });
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  await talkUntilCard(page);
  await page.fill('#muChatInput', '아니 가사 있는 노래로 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  await expect(page.locator('#muChatLog .mu-note')).toContainText('정한 내용이 바뀌어서 새 카드부터 보여 드려요');
  await expect(page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(sunoPaths(st)).not.toContain('/suno/status');
  expect(asked).toEqual([]);
  expect(st.chats[1].messages.at(-1).content).toContain('정한 음악 카드: 사용자에게 보여 줬다');

  await page.fill('#muChatInput', '좋아요, 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(asked).toEqual([]);
  expect(st.generate[0]).toMatchObject({ kind: 'song', title: '천천히 걸어가요', lyrics: LYRICS, vocalGender: 'f' });   // 노래 brief 에 없는 칸(소리 질감·쓰임)은 지난 값이 남는다
});

test('음악 탭: 노래 자동 길이는 가사 줄 수·템포 칸의 BPM으로 계산하고, [End] 는 한 번만 — 끝맺음 칸에 fade가 있으면 붙이지 않는다', async ({ page }) => {
  /* AI가 [End] 까지 써서 돌려줘도 메이커가 끝맺음 칸을 보고 한 번만 붙인다 */
  const auto = withAxes(SONG, { length: ['auto'] }, { lyrics: `${LYRICS}\n[End]` });
  const st = await setup(page, { replies: [
    { reply: '가사 길이에 맞춰 길이를 정했어요.', suggestions: [], brief: auto, ready: true, make: false },
    { reply: '끝을 페이드 아웃으로 바꿔 만들게요.', suggestions: [], brief: withSlots(auto, { ending: 'slow fade-out ending' }), ready: true, make: true }
  ] });
  await talkUntilCard(page, '할머니께 드리는 짧은 노래');
  const card = page.locator('#muChatLog .mu-card');
  /* 가사 4줄 = 8마디, 72 BPM 한 마디 = 240/72초 → 26.7초 + 여유 5초 = 31.7초 → 5초 단위로 올려 35초 (마지막 줄이 잘리지 않게) */
  await expect(card).toContainText('35초 (자동 — 가사 4줄 · 72 BPM + 여유 5초)');
  await card.locator('summary').click();
  await expect(card.locator('.mu-lyrics div')).toHaveText(LYRICS);
  await expect(page.locator('#muGoNote')).toContainText('노래 · 35초 · 한 번에 2곡');

  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  await page.fill('#muChatInput', '끝은 페이드 아웃으로 하고 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  /* 끝맺음(스타일)이 바뀐 카드는 본 적이 없다 — 만들라고 해도 카드부터 보인다. 눌러야 만든다 */
  await expect(page.locator('#muChatLog .mu-note')).toContainText('정한 내용이 바뀌어서 새 카드부터 보여 드려요');
  expect(st.generate).toHaveLength(0);
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  /* 두 번째 물음의 [컨텍스트]: 지금 정한 음악(가사는 [End] 빼고) · 수노에 보낼 스타일 · 길이 · 아직 정할 것 */
  const context = st.chats[1].messages.at(-1).content;
  expect(context).toContain(`수노에 보낼 스타일: ${SONG_STYLE}`);
  expect(context).toContain('길이: 35초 (자동 — 가사 4줄 · 72 BPM + 여유 5초)');
  expect(context).toContain('아직 정할 것: 없음');
  expect(context).toContain('"length":["auto"]');
  expect(context).toContain('"slots":{"genre":"Korean ballad"');
  expect(context).not.toContain('[End]');
  expect(asked).toEqual([]);
  /* 끝맺음 칸 글은 짜임 다음 자리에 들어간다 */
  const FADE_STYLE = SONG_STYLE.replace('short verse-chorus song', 'short verse-chorus song, slow fade-out ending');
  expect(st.generate[0]).toEqual({ kind: 'song', model: 'V6_1', title: '천천히 걸어가요', style: FADE_STYLE, duration: 35, variety: 0, lyrics: LYRICS, vocalGender: 'f' });
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);   // 끝맺음이 바뀌어 카드를 새로 냈다
  await expect(page.locator('#muChatLog .mu-card').nth(1).locator('pre.mu-style')).toHaveText(FADE_STYLE);
});

test('음악 탭: 길이를 정한 노래는 가사 줄 수를 그 길이에 맞춘다 — 넘치면 「가사 줄이기」로 남겨 만들지 않고, 줄이면 만든다', async ({ page }) => {
  /* 2026-12-04 실제로: 1분으로 정하고 가사 18줄을 보냈더니 수노가 2분 18초·2분 17초를 만들었다 (가사를 다 부르느라) */
  const LONG = '[Intro]\n[Verse]\n아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요\n창밖에 새가 노래해\n오늘도 하루가 열려요\n'
    + '[Chorus]\n괜찮아요 오늘도\n천천히 걸어가요\n손을 잡고 함께\n천천히 걸어가요\n[Verse 2]\n저녁 노을 물들면\n전화 한 통 걸어요\n보고 싶은 그 목소리\n오늘도 고마워요';
  const SHORT = '[Verse]\n아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요\n창밖에 새가 노래해\n오늘도 하루가 열려요\n'
    + '[Chorus]\n괜찮아요 오늘도\n천천히 걸어가요\n손을 잡고 함께\n천천히 걸어가요';
  const minute = withAxes(SONG, { length: ['60'] });
  const st = await setup(page, { replies: [
    { reply: '1분짜리 노래로 가사를 써 봤어요. 이대로 만들까요?', suggestions: ['조금 더 밝게'], brief: Object.assign({}, minute, { lyrics: LONG }), ready: true, make: false },
    { reply: '1분에 맞게 가사를 8줄로 줄였어요. 이대로 만들까요?', suggestions: [], brief: Object.assign({}, minute, { lyrics: SHORT }), ready: true, make: false }
  ] });
  /* 셈: 부르는 한 줄 = 2마디(72 BPM이면 6.7초), [Intro] = 4마디, 끝에 여유 5초 — 정한 길이를 2초 넘게 넘지 않는 줄 수까지.
     1분이면 [Intro]가 있을 때 6줄(6.7×6 + 13.3 + 5 = 58.3초), 없으면 8줄(6.7×8 + 5 = 58.3초) */
  await talkUntilCard(page, '할머니께 드리는 1분짜리 노래');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).toContainText('1분 (가사 12줄이면 약 1분 40초)');
  await expect(card.locator('dd').last()).toHaveText('가사 줄이기 (1분이면 부르는 줄 6줄까지)');
  await expect(page.locator('#muGo')).toBeDisabled();                  // AI가 ready라고 해도 가사가 길면 만들지 않는다
  await expect(page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' })).toHaveCount(0);
  await expect(page.locator('#muChatSuggest .ai-chip').first()).toHaveText('가사를 6줄로 줄여 줘');

  await page.locator('#muChatSuggest .ai-chip').first().click();
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  /* 두 번째 물음의 [컨텍스트]: 가사 줄 한도와 아직 정할 것 */
  const context = st.chats[1].messages.at(-1).content;
  expect(context).toContain('가사 줄 한도: 부르는 줄 6줄까지 (1분 · 72 BPM · 연주 꼬리표 4마디를 빼면 8줄까지) — 지금 12줄');
  expect(context).toContain('아직 정할 것: 가사 줄이기 (1분이면 부르는 줄 6줄까지)');
  expect(st.chats[0].messages[0].content).toContain('가사 줄 한도');   // 규칙에도 셈법이 있다
  const card2 = page.locator('#muChatLog .mu-card').nth(1);
  await expect(card2).not.toContainText('아직 정할 것');
  await expect(card2.locator('summary')).toHaveText('가사 보기 (8줄 · 이대로 보내요)');
  await expect(page.locator('#muGo')).toBeEnabled();
  page.on('dialog', dialog => dialog.dismiss());   // 확인 창은 없다 — 뜨면 취소돼 만들지 못한다
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0]).toEqual({ kind: 'song', model: 'V6_1', title: '천천히 걸어가요', style: SONG_STYLE, duration: 60, variety: 0, lyrics: SHORT, vocalGender: 'f' });
});

test('음악 탭: AI가 brief를 일부만 돌려줘도 정한 음악을 지우지 않고, 부딪히는 빼는 소리는 버린다', async ({ page }) => {
  const SINGRAP_STYLE = 'Korean ballad, warm, comforting, slow, 72 BPM, piano, strings, soft warm female vocals, sung hooks with rap verses, Korean lyrics, short verse-chorus song';
  const st = await setup(page, { replies: [
    { reply: '가사를 써 봤어요.', suggestions: [], brief: Object.assign({}, SONG, { lyrics: `${LYRICS}\n[ End ]\n[End]` }), ready: true, make: false },
    /* 바뀐 것만: 제목 · 길이(숫자 하나로) · 부르는 방식 · 빼는 소리 — 종류·가사·장르는 빠졌다 */
    { reply: '제목을 바꾸고 랩을 조금 넣었어요.', suggestions: [], brief: { title: '새 제목', axes: { length: 60 }, slots: { delivery: 'sung hooks with rap verses', exclude: 'rap, autotune' } }, ready: true, make: false },
    { reply: '네, 이대로 만들게요.', suggestions: [], brief: {}, ready: true, make: true }   // 빈 brief = 바뀐 것 없음
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const card = page.locator('#muChatLog .mu-card');
  await card.locator('summary').click();
  await expect(card.locator('.mu-lyrics div')).toHaveText(LYRICS);   // AI가 쓴 [ End ]·[End] 는 떼고, 끝맺음 칸이 비었으니 붙이지 않는다

  await page.fill('#muChatInput', '제목 바꾸고 랩도 조금 넣어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  const card2 = page.locator('#muChatLog .mu-card').nth(1);
  await expect(card2).toContainText('노래 (가사 있음)');                   // 종류가 배경음악으로 바뀌지 않는다
  await expect(card2).toContainText('새 제목');
  await expect(card2).toContainText('1분');                               // 숫자 하나(60)로 와도 받는다
  await expect(card2.locator('pre.mu-style')).toHaveText(SINGRAP_STYLE);  // 장르·분위기·목소리는 지난 값 그대로
  await expect(card2.locator('pre.mu-negative')).toHaveText('autotune');  // 노래 + 랩으로 부르니 「랩」 빼기는 버린다
  await expect(card2.locator('summary')).toHaveText('가사 보기 (4줄 · 이대로 보내요)');
  await expect(page.locator('#muGo')).toBeEnabled();

  page.on('dialog', dialog => dialog.dismiss());   // 확인 창은 없다 — 뜨면 취소돼 만들지 못한다
  await page.fill('#muChatInput', '좋아요, 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.generate.length).toBe(1);
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);      // 바뀐 게 없으면 카드를 또 내지 않는다
  expect(st.generate[0]).toEqual({ kind: 'song', model: 'V6_1', title: '새 제목', style: SINGRAP_STYLE, duration: 60, variety: 0, lyrics: LYRICS, vocalGender: 'f', negativeTags: 'autotune' });
});

test('음악 탭: 카드를 낸 뒤 메이커 영상 길이를 바꾸면, 만들 때 자동 길이를 다시 계산해 새 카드로 보이고 그 값을 보낸다', async ({ page }) => {
  const st = await setup(page);
  await seedMaker(page);                                               // 영상 15초
  await talkUntilCard(page);
  await expect(page.locator('#muChatLog .mu-card')).toContainText('20초 (자동 — 영상 15초 + 여유 5초)');
  await seedMaker(page, '30s');                                        // 메이커에서 영상을 30초로 바꿨다
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  /* 처음 누르면 다시 계산한 새 카드만 보이고 멈춘다 (본 카드와 다른 값을 보내지 않게) — 다시 누르면 그 값으로 만든다 */
  await page.click('#muGo');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  await expect(page.locator('#muChatLog .mu-card').nth(1)).toContainText('35초 (자동 — 영상 30초 + 여유 5초)');
  await expect(page.locator('#muChatLog')).toContainText('새 카드를 보고');
  expect(st.generate).toHaveLength(0);
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(asked).toEqual([]);
  expect(st.generate[0]).toEqual({ kind: 'bgm', model: 'V6_1', title: '노을 산책', style: BGM_STYLE, duration: 35, variety: 0, negativeTags: 'vocals, humming' });
});

test('음악 탭: 계약에 없는 축·칸은 버리고 칸 글은 다듬는다 — 배경음악은 BPM·분위기가 비어도 만들 수 있다 (2026-12-15 자유 기획 D10)', async ({ page }) => {
  const messy = {
    axes: {
      kind: ['bgm'], model: ['v7'], length: ['45'],                        // 없는 모델 → 기본값(V6.1) · 보기에 없는 초(45) → 직접 정한 길이 (점검3)
      vocal: ['female'],                                                   // 배경음악에 안 맞는 축 → 뺀다
      genre: ['lo-fi hip hop'], foo: ['bar']                               // 칸 글을 axes 에 넣어 보내도 칸으로 받는다 · 없는 축은 버린다
    },
    slots: {
      mood: 'calm [dreamy] {soft}',                                        // 꼬리표 글자는 뺀다
      tempo: 'medium pace',                                                // BPM 숫자가 없어도 배경음악은 막지 않는다
      inst: 'soft piano, warm pads, gentle mallets, airy flute, light shaker, distant bells',   // 60자 넘으면 쉼표 앞에서 자른다
      timbre: 'airy vocals',                                               // 노래에만 쓰는 칸 → 뺀다
      exclude: 'piano, sirens',                                            // 악기 칸에 쓴 「piano」 빼기는 버린다
      foo: 'bar'                                                           // 없는 칸은 버린다
    },
    title: '시험 음악', lyrics: '배경음악에는 가사를 보내지 않는다', detail: '', durationSec: 0
  };
  const STYLE = 'instrumental, no vocals, lo-fi hip hop, calm dreamy soft, medium pace, soft piano, warm pads, gentle mallets, airy flute';
  const NO_MOOD_STYLE = 'instrumental, no vocals, lo-fi hip hop, medium pace, 100 BPM, soft piano, warm pads, gentle mallets, airy flute';
  const DONE_STYLE = 'instrumental, no vocals, lo-fi hip hop, calm, dreamy, medium pace, 100 BPM, soft piano, warm pads, gentle mallets, airy flute';
  const st = await setup(page, { replies: [
    { reply: '템포를 정해 주세요.', suggestions: [], brief: messy, ready: true, make: false },
    /* 바뀐 것만: 템포에 BPM을 넣고, 분위기 칸은 ""로 비운다 */
    { reply: '보통 빠르기로 할게요. 분위기는 다시 정해요.', suggestions: [], brief: { slots: { tempo: 'medium pace, 100 BPM', mood: '' } }, ready: true, make: false },
    { reply: '분위기를 채웠어요.', suggestions: [], brief: { slots: { mood: 'calm, dreamy' } }, ready: true, make: false }
  ] });
  await talkUntilCard(page, '잔잔한 배경음악');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).not.toContainText('아직 정할 것');                 // BPM 숫자가 없어도 (배경음악·길이 직접) 막지 않는다
  await expect(card).toContainText('V6.1');
  await expect(card).toContainText('45초 (직접 정한 길이)');
  await expect(card).not.toContainText('여성');
  await expect(card).not.toContainText('airy vocals');
  await expect(card).not.toContainText('bar');
  await expect(card).not.toContainText('piano, sirens');               // 빼는 소리는 보내는 값만 보인다
  await expect(card.locator('.mu-lyrics')).toHaveCount(0);
  await expect(card.locator('pre.mu-style')).toHaveText(STYLE);
  await expect(card.locator('pre.mu-negative')).toHaveText('sirens');
  await expect(page.locator('#muGo')).toBeEnabled();

  await page.fill('#muChatInput', '보통 빠르기로');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  expect(st.chats[1].messages.at(-1).content).toContain('아직 정할 것: 없음');
  const card2 = page.locator('#muChatLog .mu-card').nth(1);
  await expect(card2).not.toContainText('아직 정할 것');                // 분위기 칸을 비워도 만들 수 있다
  await expect(card2.locator('pre.mu-style')).toHaveText(NO_MOOD_STYLE);
  await expect(page.locator('#muGo')).toBeEnabled();

  await page.fill('#muChatInput', '차분하고 몽환적으로');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(3);
  const card3 = page.locator('#muChatLog .mu-card').nth(2);
  await expect(card3).not.toContainText('아직 정할 것');
  await expect(card3.locator('pre.mu-style')).toHaveText(DONE_STYLE);  // 일부만 와도 나머지 칸은 지난 값 그대로
  await expect(page.locator('#muGo')).toBeEnabled();
  page.on('dialog', dialog => dialog.dismiss());   // 확인 창은 없다 — 뜨면 취소돼 만들지 못한다
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0]).toEqual({ kind: 'bgm', model: 'V6_1', title: '시험 음악', style: DONE_STYLE, duration: 45, variety: 0, negativeTags: 'sirens' });
});

test('음악 탭: 칸 글 다듬기 — 긴 템포도 BPM은 지키고, 낱말 가운데서 자르지 않고, "no drums"·"no fade-out" 같은 아니라는 말은 빼는 소리 칸으로 옮긴다', async ({ page }) => {
  const tricky = withSlots(SONG, {
    genre: ['Korean ballad', '  ', 'acoustic'],                                          // 배열 · 빈 글은 버린다
    mood: 'a warm and gently swaying ocean breeze sunset atmosphere with soft lights',     // 쉼표가 없으면 낱말 사이에서 자른다
    tempo: 'relaxed, swaying like a slow beach walk, unhurried feel, 85 BPM',             // 63자 — 끝의 BPM이 잘려 나가지 않게
    inst: 'warm piano, soft strings',
    ending: 'clean ending, no fade-out',                                                  // 아니라고 했다 → [End] 를 붙이고, fade-out 은 빼는 소리로
    prod: 'sparse mix, no drums',                                                         // 「no drums」는 스타일에서 빠지고 빼는 소리로
    exclude: 'drums, vocal harmonies, string, nursery-rhyme feel, childish sing-song, screaming'   // drums 는 남고, string 은 악기 칸의 strings 와 부딪혀 버린다 · 81자 — 다른 칸(60자)과 달리 1000자까지라 뒤쪽도 남는다
  });
  const STYLE = 'Korean ballad, acoustic, a warm and gently swaying ocean breeze sunset atmosphere, relaxed, swaying like a slow beach walk, 85 BPM, warm piano, soft strings, soft warm female vocals, Korean lyrics, short verse-chorus song, clean ending, sparse mix';
  const STYLE2 = STYLE.replace('relaxed, swaying like a slow beach walk, 85 BPM', '96 BPM');
  const NEG = 'drums, vocal harmonies, nursery-rhyme feel, childish sing-song, screaming, fade-out';   // 칸 속 「no fade-out」은 여기로 옮겨 오고, 「no drums」는 이미 있는 drums 와 하나로
  const st = await setup(page, { replies: [
    { reply: '정했어요.', suggestions: [], brief: tricky, ready: true, make: false },
    /* 템포를 숫자 하나로 · 분위기에 글이 아닌 값 → 분위기는 지난 값 그대로 */
    { reply: '템포를 96으로 바꿨어요.', suggestions: [], brief: { slots: { tempo: 96, mood: true } }, ready: true, make: false }
  ] });
  await talkUntilCard(page, '바닷가 노을 노래');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card.locator('pre.mu-style')).toHaveText(STYLE);
  await expect(card.locator('pre.mu-negative')).toHaveText(NEG);
  await expect(card).not.toContainText('아직 정할 것');
  await card.locator('summary').click();
  await expect(card.locator('.mu-lyrics div')).toHaveText(`${LYRICS}\n[End]`);

  await page.fill('#muChatInput', '템포 96으로');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  const context = st.chats[1].messages.at(-1).content;
  expect(context).toContain(`수노에 보낼 빼는 소리: ${NEG}`);   // AI도 실제로 보내는 빼는 소리를 본다
  await expect(page.locator('#muChatLog .mu-card').nth(1).locator('pre.mu-style')).toHaveText(STYLE2);
  page.on('dialog', dialog => dialog.dismiss());   // 확인 창은 없다 — 뜨면 취소돼 만들지 못한다
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0]).toEqual({ kind: 'song', model: 'V6_1', title: '천천히 걸어가요', style: STYLE2, duration: 120, variety: 0, lyrics: `${LYRICS}\n[End]`, vocalGender: 'f', negativeTags: NEG });
});

test('음악 탭: 예전 모델(V6 Wild)을 골라도 V6.1 로 — 수노 변주·스타일 세기·실험성·직접 정한 길이를 고르면 카드에 보이고 그대로 보낸다', async ({ page }) => {
  const wild = withAxes(BGM, { model: ['v6wild'], variety: ['more'], weight: ['strong'], weird: ['bold'], length: ['custom'] }, { durationSec: 47 });
  const st = await setup(page, { replies: [
    { reply: '과감하게 47초로 정했어요.', suggestions: [], brief: wild, ready: true, make: false },
    { reply: '최대 길이로 바꿨어요.', suggestions: [], brief: Object.assign({}, wild, { durationSec: 999 }), ready: true, make: false }
  ] });
  await talkUntilCard(page, '개성 있는 배경음악');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).toContainText('V6.1');
  await expect(card).toContainText('47초 (직접 정한 길이)');
  await expect(card).toContainText('변주 2 · 스타일 세기 0.8 · 실험성 0.75');
  await page.fill('#muChatInput', '길게 해 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  await expect(page.locator('#muChatLog .mu-card').nth(1)).toContainText('6분 (직접 정한 길이 — 수노 최대 길이로 줄임)');   // 수노 한도(360초)로 줄이고 알린다
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(asked).toEqual([]);
  await expect(page.locator('#muChatLog .mu-card').nth(1)).toContainText('V6.1');
  await expect(page.locator('#muChatLog .mu-card').nth(1)).toContainText('변주 2 · 스타일 세기 0.8 · 실험성 0.75');
  expect(st.generate[0]).toEqual({ kind: 'bgm', model: 'V6_1', title: '노을 산책', style: BGM_STYLE, duration: 360, variety: 2, negativeTags: 'vocals, humming', styleWeight: 0.8, weirdnessConstraint: 0.75 });
});

test('음악 탭: 비밀번호로 로그인하지 않았으면 대화는 되지만 만들기는 안내만 하고 수노를 부르지 않는다', async ({ page }) => {
  const suno = [];
  const chats = [];
  page.on('request', request => { if (/\/suno\//.test(request.url())) suno.push(request.url()); });
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; });
  await openMaker(page);   // 내 키로 로그인
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (String(body.messages && body.messages[0] && body.messages[0].content).startsWith('[음악감독 검수]')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{}' } }] }) });
    chats.push(body);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(BGM_REPLY) } }] }) });
  });
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.dismiss(); });
  await page.click('#aiTabMusic');
  await expect(page.locator('#muChatLog')).toContainText('비밀번호로 로그인했을 때만');
  await expect(page.locator('#muListNote')).toContainText('로그인하면 내가 만든 음악이');
  await expect(page.locator('#muEmpty')).toBeHidden();
  await page.fill('#muChatInput', '잔잔한 배경음악');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(1);
  expect(chats[0].messages.at(-1).content).toContain('음악 만들기: 지금은 못 한다');
  await expect(page.locator('#muGoNote')).toContainText('비밀번호 로그인 때만');
  await page.click('#muGo');
  await expect(page.locator('#muChatLog')).toContainText('음악 만들기는 비밀번호로 로그인했을 때만 돼요');
  await expect(page.locator('#aiStatus')).toContainText('비밀번호로 로그인했을 때만');
  await page.waitForTimeout(300);
  expect(dialogs).toEqual([]);
  expect(suno).toEqual([]);
  /* 안내의 빠른 답으로 비밀번호 로그인 화면을 연다 */
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🔑 비밀번호로 로그인' }).click();
  await expect(page.locator('#keyGate')).toBeVisible();
  await expect(page.locator('#gatePw')).toBeVisible();
});

/* sends: 상태 확인을 지나 수노에 만들기를 부탁했는가 (확인 창은 없다) */
const ERRORS = [
  { name: '서버에 수노 키가 없으면(503)', opts: { statusCode: 503 }, text: '아직 서버에 수노 키가 없어요', sends: false },
  { name: '서버가 아직 준비되지 않았으면(configured=false)', opts: { status: { configured: false, credits: null, usedToday: 0, dailyLimit: 20 } }, text: '관리자가 서버에 수노 키를 넣어야', sends: false },
  { name: '수노 크레딧이 떨어지면(402)', opts: { generateCode: 402 }, text: '수노 크레딧이 다 떨어졌어요', sends: true },
  { name: '오늘 팀 한도를 넘으면(429)', opts: { generateCode: 429 }, text: '오늘 팀이 만들 수 있는 음악을 다 만들었거나', sends: true },
  { name: '서버가 한국어로 까닭을 말하면(429) 그 말을 보인다', opts: { generateCode: 429, generateError: '오늘 팀 음악 한도(20번)를 다 썼어요. 내일 다시 해 주세요.' }, text: '오늘 팀 음악 한도(20번)를 다 썼어요', sends: true },
  { name: '오늘 팀 한도가 이미 찼으면(상태로 미리 알면)', opts: { status: { configured: true, credits: 50, usedToday: 20, dailyLimit: 20 } }, text: '오늘 팀 음악 한도를 다 썼어요', sends: false },
  { name: '음악 만들기가 꺼져 있으면(dailyLimit=0) 부탁 전에 멈춘다', opts: { status: { configured: true, credits: 50, usedToday: 0, dailyLimit: 0 } }, text: '음악 만들기가 꺼져 있어요', sends: false },
  { name: '통행증이 끝났으면(401)', opts: { statusCode: 401 }, text: '다시 로그인해 주세요', sends: false, relogin: true },
  { name: '그 밖의 오류는 서버의 말 그대로', opts: { generateCode: 500, generateError: '수노 서버가 잠시 쉬고 있어요' }, text: '수노 서버가 잠시 쉬고 있어요', sends: true }
];
for (const item of ERRORS) {
  test(`음악 탭 오류 안내: ${item.name}`, async ({ page }) => {
    const st = await setup(page, item.opts);
    await talkUntilCard(page);
    const asked = [];
    page.on('dialog', dialog => { asked.push(dialog.message()); dialog.dismiss(); });
    await page.click('#muGo');
    await expect(page.locator('#muChatLog .mu-note')).toContainText(item.text);
    await expect(page.locator('#aiStatus')).toContainText(item.text);
    expect(asked).toEqual([]);
    expect(st.generate).toHaveLength(item.sends ? 1 : 0);
    expect(st.tasks).toBe(0);
    await expect(page.locator('#muChatLog .mu-card')).toHaveCount(1);   // 정한 음악은 그대로 — 고쳐서 다시 할 수 있다
    await expect(page.locator('#muGo')).toBeEnabled();
    if (item.relogin) await expect(page.locator('#muChatSuggest .ai-chip', { hasText: '🔑 다시 로그인' })).toBeVisible();
  });
}

test('음악 탭: 수노가 만들기에 실패하면 까닭을 알리고, 정한 음악을 남겨 다시 할 수 있다', async ({ page }) => {
  const st = await setup(page, { taskFailed: true });
  await talkUntilCard(page);
  page.on('dialog', dialog => dialog.dismiss());   // 확인 창은 없다 — 뜨면 취소돼 만들지 못한다
  await page.click('#muGo');
  const job = page.locator('#muChatLog .mu-job');
  await expect(job).toContainText('음악을 만들지 못했어요');
  await expect(job).toContainText('스타일 문장에 쓸 수 없는 말이 있어요');
  await expect(job.locator('.ai-chip', { hasText: '다시 만들기' })).toBeVisible();
  await expect(page.locator('#muGo')).toBeEnabled();
  const tasks = st.tasks;
  await page.waitForTimeout(500);
  expect(st.tasks).toBe(tasks);                                       // 실패한 작업은 더 묻지 않는다
  await job.locator('.ai-chip', { hasText: '다시 만들기' }).click();   // 같은 내용으로 바로 다시 만든다
  await expect.poll(() => st.generate.length).toBe(2);
  expect(st.generate[1]).toEqual(st.generate[0]);
});

test('음악 탭: 로그아웃하면 대화·정한 음악·목록을 비우고, 만드는 중 확인도 멈춘다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  page.on('dialog', dialog => dialog.dismiss());   // 확인 창은 없다 — 뜨면 취소돼 만들지 못한다
  await page.click('#muGo');
  await expect(page.locator('#muChatLog .mu-job audio')).toHaveCount(2);   // 만드는 중 (계속 확인하는 상태)
  await expect.poll(() => st.tasks).toBeGreaterThan(1);
  await expect(page.locator('#muList .mu-item')).toHaveCount(1);
  await page.evaluate(() => window.SeedanceGate.logout());
  await expect(page.locator('#keyGate')).toBeVisible();
  await page.waitForTimeout(300);                                     // 로그아웃 전에 보낸 확인이 끝나기를 기다린다
  const tasks = st.tasks;
  await page.waitForTimeout(1200);                                    // 확인 간격(150ms)이 여러 번 지나도
  expect(st.tasks).toBe(tasks);
  const log = await page.locator('#muChatLog').textContent();
  expect(log).not.toContain('노을 산책');
  expect(log).toContain('배경음악(가사 없음)이나 가사 있는 노래');
  expect(await page.locator('#muChatLog .mu-card').count()).toBe(0);
  expect(await page.locator('#muList .mu-item').count()).toBe(0);
  expect(await page.locator('#muGo').isDisabled()).toBe(true);
});

test('음악 탭: 휴대폰 폭(375px)에서도 결과 말풍선과 목록이 옆으로 넘치지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const st = await setup(page);
  st.stage = 'done';
  await talkUntilCard(page);
  page.on('dialog', dialog => dialog.dismiss());   // 확인 창은 없다 — 뜨면 취소돼 만들지 못한다
  await page.click('#mkBar [data-src="muGo"]');   // 휴대폰에서는 「이대로 만들기」가 아래 실행 띠의 큰 단추다
  await expect(page.locator('#muChatLog .mu-job a[download]')).toHaveCount(2);
  const overflow = await page.evaluate(() => {
    const wide = el => el.getBoundingClientRect().right > window.innerWidth + 1;
    return {
      page: document.documentElement.scrollWidth > window.innerWidth + 1,
      parts: Array.from(document.querySelectorAll('#aiPanelMusic .mu-job, #aiPanelMusic .mu-card, #aiPanelMusic .mu-track, #aiPanelMusic audio, #muGo, #muResetBtn, #muRefresh')).filter(wide).map(el => el.className || el.id || el.tagName)
    };
  });
  expect(overflow).toEqual({ page: false, parts: [] });
  /* 휴대폰 다듬기 (2026-12-09): 결과 말풍선의 누르는 것(내려받기·영상 기획·보내기·만들기)은 높이 44px 이상, 입력창 글자는 16px (작으면 아이폰이 확대) */
  const touch = await page.evaluate(() => ({
    small: Array.from(document.querySelectorAll('#aiPanelMusic .mu-job a[download], #aiPanelMusic .mu-job button, #muChatSuggest .ai-chip, #muChatSendBtn, #muGo, #muResetBtn, #muRefresh'))
      .filter(el => el.offsetParent !== null && el.getBoundingClientRect().height < 43.5).map(el => el.className || el.id),
    font: getComputedStyle(document.getElementById('muChatInput')).fontSize
  }));
  expect(touch).toEqual({ small: [], font: '16px' });
  /* 만든 음악 목록은 이 탭 가운데에 있다 (2026-12-24) → 목록의 곡을 펼쳐도 넘치지 않는다 */
  await expect(page.locator('#railMusic')).toBeVisible();
  await page.locator('#muList .mu-item-btn').first().click();
  await expect(page.locator('#muList audio')).toHaveCount(2);
  const railOverflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth > window.innerWidth + 1,
    parts: Array.from(document.querySelectorAll('#railMusic, #railMusic .mu-item, #railMusic .mu-track, #railMusic audio')).filter(el => el.getBoundingClientRect().right > window.innerWidth + 1).map(el => el.className || el.tagName)
  }));
  expect(railOverflow).toEqual({ page: false, parts: [] });
});

/* 노래 영상 (2026-12-04 사용자 결정: 노래를 먼저 완성하고 영상을 붙인다) — 다 된 곡마다 「🎞 이 노래로 영상 기획」.
   2026-12-07 사용자 결정: 자유대화로 보내지 않고 음악 탭 안에서 기획한다 (🎞 노래 영상 기획). 탭끼리는 이벤트로만 이야기한다 */
test('음악 탭: 다 된 노래에 「🎞 이 노래로 영상 기획」이 생기고, 누르면 탭을 옮기지 않고 음악 탭 안에서 그 노래(주소·길이·가사)로 기획을 연다', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '가사를 써 봤어요. 이대로 만들까요?', suggestions: [], brief: SONG, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 따뜻한 노래 만들어 줘');
  page.on('dialog', dialog => dialog.dismiss());
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(1);
  const job = page.locator('#muChatLog .mu-job');
  await expect(job.locator('audio')).toHaveCount(2);
  await expect(job.locator('.mu-to-video')).toHaveCount(0);           // 만드는 중(미리 듣기)에는 없다
  await page.evaluate(() => { window.__songs = []; window.addEventListener('seedance:mv-request', event => window.__songs.push(event.detail)); });
  st.stage = 'done';
  await expect(job.locator('.mu-to-video')).toHaveCount(2);
  await expect(job.locator('.mu-to-video').first()).toHaveText('🎞 이 노래로 영상 기획');
  st.replies.push({ reply: '콘셉트 세 가지를 골라 봤어요: 1) 할머니의 아침 2) 손녀의 편지 3) 동네 산책', suggestions: ['할머니의 아침', '손녀의 편지', '동네 산책'], plan: {} });
  await job.locator('.mu-to-video').nth(1).click();
  expect(await page.evaluate(() => window.__songs)).toEqual([{
    id: 'task-1:task-1-t2', title: '노을 산책 2', url: 'https://cdn.suno.example/task-1-2.mp3', seconds: 95.3, lyrics: LYRICS, style: SONG_STYLE, instrumental: false   // 수노용 [End]는 넘기지 않는다
  }]);
  /* 탭은 음악 그대로 — 음악 대화 자리에 영상 기획이 뜨고, AI 가 가사를 보고 콘셉트부터 제안한다 */
  expect(await page.evaluate(() => AITabs.active)).toBe('music');
  await expect(page.locator('#mvView')).toBeVisible();
  await expect(page.locator('#muChatLog')).toBeHidden();
  await expect(page.locator('#mvTitle')).toContainText('노을 산책 2');
  await expect(page.locator('#mvLog')).toContainText('「노을 산책 2」 (1:35)로 뮤직비디오를 기획해요');
  await expect(page.locator('#mvLog')).toContainText('콘셉트 세 가지를 골라 봤어요');
  await expect(page.locator('#mvSuggest .ai-chip')).toHaveText(['할머니의 아침', '손녀의 편지', '동네 산책']);
  const asked = st.chats.at(-1);
  expect(asked.messages[0].content).toContain('[노래 영상]');
  expect(asked.messages.at(-1).content).toContain('노래 영상 첫 답');
  expect(asked.messages.at(-1).content).toContain('"lyrics":"[Verse]');
  expect(asked.messages.at(-1).content).toContain('먼저 가사를 읽고 화자');   // 가사에서 이야기부터 (제목만으로 짐작하지 않게)
  /* 자유대화에는 아무것도 붙지 않는다 */
  expect(await page.evaluate(() => document.getElementById('aiChatLog').textContent)).not.toContain('노을 산책');
  /* 「← 노래 대화」로 돌아가면 음악 대화가 그대로 */
  await page.click('#mvBack');
  await expect(page.locator('#mvView')).toBeHidden();
  await expect(page.locator('#muChatLog')).toBeVisible();
  await expect(page.locator('#muList')).toBeVisible();
});


/* 2026-12-07 실제 시험: 목록에서 연 지난 곡은 제목·길이만 넘어가 AI 가 가사 없이(제목만 보고) 기획했다 */
test('음악 탭: 지난 곡을 목록에서 열어도 가사를 넘긴다 — 이 브라우저에 적어 둔 가사, 없으면 수노가 돌려준 가사 · 배경음악은 가사 없음으로', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '가사를 써 봤어요. 이대로 만들까요?', suggestions: [], brief: SONG, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 따뜻한 노래 만들어 줘');
  page.on('dialog', dialog => dialog.dismiss());
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(1);
  st.stage = 'done';
  await page.waitForFunction(() => !!localStorage.getItem('seedanceMusicLyrics'));
  /* 새로 고치면 이 탭의 곡 기억(muJobs)은 사라진다 — 목록에서 다시 연다 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  if (await page.locator('#keyGate').isVisible()) { await page.click('#gateTeam'); await page.fill('#gatePw', '0000'); await page.click('#gateGo'); await expect(page.locator('#keyGate')).toBeHidden(); }
  await page.click('#aiTabMusic');
  const openFromList = async () => {
    await page.evaluate(() => { window.__songs = []; window.addEventListener('seedance:mv-request', event => window.__songs.push(event.detail)); });
    await page.locator('#muList .mu-item-btn').first().click();
    await page.locator('#muList .mu-to-video').first().click();
    await expect.poll(() => page.evaluate(() => window.__songs.length)).toBe(1);
    return page.evaluate(() => window.__songs[0]);
  };
  let song = await openFromList();
  expect(song.lyrics).toContain('[Verse]');             // 이 브라우저에 적어 둔 가사
  expect(song.instrumental).toBe(false);
  await page.click('#mvBack');
  /* 다른 컴퓨터(적어 둔 가사 없음): 수노가 곡 정보로 돌려준 가사를 쓴다 */
  st.trackLyrics = '[Verse]\n수노에 남아 있던 가사';
  await page.evaluate(() => localStorage.removeItem('seedanceMusicLyrics'));
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  if (await page.locator('#keyGate').isVisible()) { await page.click('#gateTeam'); await page.fill('#gatePw', '0000'); await page.click('#gateGo'); await expect(page.locator('#keyGate')).toBeHidden(); }
  await page.click('#aiTabMusic');
  song = await openFromList();
  expect(song.lyrics).toBe('[Verse]\n수노에 남아 있던 가사');
  expect(song.style).toBe('lofi');
});

/* ================= 음악감독 (feat/music-director) ================= */
const callTest = (page, name, ...args) => page.evaluate(([n, a]) => window.__muTest[n](...a), [name, args]);

test('음악감독 M3: 작사 규칙에 감독 기준·발음·괄호 코러스 규칙이 있고, 받침 규칙은 없다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  const system = st.chats[0].messages[0].content;
  expect(system).toContain('[작사 — 감독 기준]');
  expect(system).toContain('부르는 소리대로 한글로');
  expect(system).toContain('후렴에만, 한 후렴에 한두 번까지');
  expect(system).not.toContain('받침');
});

test('음악감독 M3: 이모지·♡·ㅋㅋ는 메이커가 지우고(사랑해는 남김) 답에 한 줄로 알린다', async ({ page }) => {
  const dirty = Object.assign({}, SONG, { lyrics: LYRICS.replace('따뜻한 차 한 잔을 마셔요', '사랑해 ♡ ㅋㅋ') });
  const st = await setup(page, { replies: [{ reply: '가사를 써 봤어요.', suggestions: [], brief: dirty, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const card = page.locator('#muChatLog .mu-card');
  await card.locator('summary').click();
  const shown = await card.locator('.mu-lyrics div').textContent();
  expect(shown).toContain('사랑해');
  expect(shown).not.toContain('♡');
  expect(shown).not.toContain('ㅋㅋ');
  await expect(page.locator('#muChatLog')).toContainText('🛠 ♡·ㅋㅋ 같은 기호는');
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0].lyrics).toContain('사랑해');
  expect(st.generate[0].lyrics).not.toMatch(/♡|ㅋㅋ/);
});

test('음악감독 M3·M4: 순수 도우미 — 장식 기호 지우기·빈 후렴 채우기·꼬리표 이름만 보고 세기', async ({ page }) => {
  await setup(page);
  expect(await callTest(page, 'muStripDeco', '천천히 걸어가요 (걸어가요)\n[Chorus: full band]')).toBe('천천히 걸어가요 (걸어가요)\n[Chorus: full band]');
  expect(await callTest(page, 'muStripDeco', '사랑해 ♡ ㅋㅋ\n좋아요 🎵')).toBe('사랑해\n좋아요');
  /* 빈 [Pre-Chorus]는 채우지 않는다 */
  const pre = '[Pre-Chorus]\nA\n[Verse]\nB\n[Pre-Chorus]';
  expect(await callTest(page, 'muFillRepeats', pre)).toBe(pre);
  /* 빈 [Final Chorus: bigger]는 [Chorus]로 채우고 꼬리표 글은 그대로 */
  expect(await callTest(page, 'muFillRepeats', '[Verse]\nA\n[Chorus]\nC\nD\n[Final Chorus: bigger]')).toBe('[Verse]\nA\n[Chorus]\nC\nD\n[Final Chorus: bigger]\nC\nD');
  /* 구역 이름이 아닌 꼬리표([기타 리프]·[Both])가 바로 이어지는 [Final Chorus]는 빈 구역이 아니다 — 앞 후렴을 또 넣지 않는다 */
  const cue = '[Chorus]\nC\nD\n[Verse]\nA\n[Final Chorus]\n[기타 리프]\nE\nF';
  expect(await callTest(page, 'muFillRepeats', cue)).toBe(cue);
  const who = '[Chorus]\nC\nD\n[Verse]\nA\n[Final Chorus]\n[Both]\nE\nF';
  expect(await callTest(page, 'muFillRepeats', who)).toBe(who);
  expect(await callTest(page, 'muFillRepeats', '[Chorus]\nC\nD\n[Verse]\nA\n[Final Chorus]\n[Both]')).toBe('[Chorus]\nC\nD\n[Verse]\nA\n[Final Chorus]\n[Both]\nC\nD');   // 정말 비었으면 채운다
  /* [Verse 2: soft intro feel] + 2줄 = 부르는 2줄 (전주 4마디가 아니다) */
  expect(await callTest(page, 'muSongBars', '[Verse 2: soft intro feel]\nA\nB')).toEqual({ lines: 2, other: 0 });
  /* 한글 연주 꼬리표도 연주 마디(각 4마디)로 센다 */
  expect(await callTest(page, 'muSongBars', '[가벼운 기타 리프]\n[Bridge: stripped back]')).toEqual({ lines: 0, other: 8 });
});

test('음악감독 M4: 후렴 꼬리표만 적으면 앞 후렴 가사를 채워 카드·수노·길이 셈이 같은 줄을 본다', async ({ page }) => {
  const bare = Object.assign({}, withAxes(SONG, { length: ['auto'] }), { lyrics: '[Verse]\nA\nB\n[Chorus]\nC\nD\n[Verse 2]\nE\nF\n[Chorus]' });
  const st = await setup(page, { replies: [{ reply: '가사를 써 봤어요.', suggestions: [], brief: bare, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card.locator('summary')).toHaveText('가사 보기 (8줄 · 이대로 보내요)');
  await card.locator('summary').click();
  await expect(card.locator('.mu-lyrics div')).toHaveText('[Verse]\nA\nB\n[Chorus]\nC\nD\n[Verse 2]\nE\nF\n[Chorus]\nC\nD');
  await expect(card).toContainText('1분 (자동 — 가사 8줄 · 72 BPM + 여유 5초)');
  await expect(page.locator('#muChatLog')).toContainText('🛠 빈 후렴 꼬리표에 앞 후렴 가사를 채웠어요');
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0].lyrics.split('\nC\n').length - 1).toBe(2);
  expect(st.generate[0].duration).toBe(60);
});

test('음악감독 M4: 정한 길이(1분·72 BPM)에서 빈 후렴을 채우면 12줄이 되어 「가사 줄이기」로 막힌다', async ({ page }) => {
  const four = '[Verse]\n가나다 하나\n라마바 둘\n사아자 셋\n차카타 넷\n[Chorus]\n파하 하나\n파하 둘\n파하 셋\n파하 넷\n[Chorus]';
  const minute = Object.assign({}, withAxes(SONG, { length: ['60'] }), { lyrics: four });
  await setup(page, { replies: [{ reply: '가사를 써 봤어요.', suggestions: [], brief: minute, ready: true, make: false }] });
  await talkUntilCard(page, '1분 노래');
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).toContainText('가사 12줄이면');
  await expect(card.locator('dd').last()).toContainText('가사 줄이기');
  await expect(page.locator('#muGo')).toBeDisabled();
});

/* 다음 말을 보내고 n번째 답까지 기다린다 */
async function say(page, st, text, n) {
  await page.fill('#muChatInput', text);
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.chats.length).toBe(n);
  await page.waitForFunction(() => !AITabs.isBusy());
}
const CONCEPT = '손주가 할머니께 — 아침 안부 · 미안함 → 고마움 · 노래 영상';
const withPlan = (brief, more = {}) => Object.assign({}, brief, { concept: CONCEPT, hook: '천천히 걸어가요' }, more);

test('음악감독 M2: 기획 한 줄·기억될 구절이 카드 맨 위·대화 컨텍스트에 있고, 수노 요청에는 가지 않는다', async ({ page }) => {
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: [], brief: withPlan(SONG), ready: true, make: false },
    { reply: '제목만 바꿨어요.', suggestions: [], brief: { title: '다른 제목' }, ready: true, make: false },   // 기획·훅은 빠졌다 → 지난 값이 남는다
    { reply: '네.', suggestions: [], brief: {}, ready: true, make: false },
    { reply: '네, 만들게요.', suggestions: [], brief: {}, ready: true, make: true }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const card = page.locator('#muChatLog .mu-card').first();
  await expect(card.locator('.mu-concept')).toHaveText(`🎬 기획: ${CONCEPT}`);
  await expect(card.locator('dt', { hasText: '기억될 구절' })).toHaveCount(1);
  await expect(card).toContainText('「천천히 걸어가요」');
  await say(page, st, '제목 바꿔 줘', 2);
  expect(st.chats[1].messages.at(-1).content).toContain('"concept":"손주가');
  expect(st.chats[1].messages.at(-1).content).toContain('"hook":"천천히 걸어가요"');
  await say(page, st, '고마워요', 3);
  expect(st.chats[2].messages.at(-1).content).toContain('"concept":"손주가');   // 일부만 와도 기획은 남는다
  page.on('dialog', dialog => dialog.dismiss());
  await page.fill('#muChatInput', '좋아요, 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(Object.keys(st.generate[0]).sort()).toEqual(['duration', 'kind', 'lyrics', 'model', 'style', 'title', 'variety', 'vocalGender']);   // concept·hook 은 수노에 안 간다
});

test('음악감독 M2: 기획 한 줄만 바뀌어도 새 카드가 붙고, 배경음악은 기억될 구절 줄이 없다', async ({ page }) => {
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: [], brief: withPlan(SONG), ready: true, make: false },
    { reply: '기획을 바꿨어요.', suggestions: [], brief: { concept: '엄마가 딸에게 — 늦은 밤 전화 · 걱정 → 안심 · 쇼츠' }, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await say(page, st, '기획 바꿔 줘', 2);
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  await expect(page.locator('#muChatLog .mu-card').nth(1).locator('.mu-concept')).toContainText('엄마가 딸에게');
});

test('음악감독 M2: 배경음악에 hook 이 와도 카드에 기억될 구절 줄이 없다', async ({ page }) => {
  await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: Object.assign({}, BGM, { concept: '잔잔한 아침 장면을 받쳐 줘요', hook: '무시될 훅' }), ready: true, make: false }] });
  await talkUntilCard(page);
  const card = page.locator('#muChatLog .mu-card');
  await expect(card.locator('.mu-concept')).toContainText('잔잔한 아침');
  await expect(card.locator('dt', { hasText: '기억될 구절' })).toHaveCount(0);
});

test('음악감독 M5: 첫 후렴 시각 — 일찍이면 카드에 줄이 없고 컨텍스트에만, 늦으면 카드에 한 줄(막지 않음)', async ({ page }) => {
  const LATE = '[Intro]\n[Verse]\n가나다 하나\n라마바 둘\n사아자 셋\n차카타 넷\n[Pre-Chorus]\n파하 하나\n파하 둘\n[Chorus]\n타파 하나\n타파 둘';
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '늦은 후렴으로 바꿨어요.', suggestions: [], brief: withAxes(SONG, { length: ['auto'] }, { lyrics: LATE }), ready: true, make: false },
    { reply: '쇼츠용으로 바꿨어요.', suggestions: [], brief: withSlots(SONG, { use: 'shorts teaser' }, { lyrics: LATE }), ready: true, make: false },
    { reply: '후렴을 뺐어요.', suggestions: [], brief: { lyrics: '[Verse]\n가나다 하나\n라마바 둘' }, ready: true, make: false },
    { reply: '네.', suggestions: [], brief: {}, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await expect(page.locator('#muChatLog .mu-card').first().locator('dt', { hasText: '후렴 시작' })).toHaveCount(0);
  await say(page, st, '다음', 2);
  expect(st.chats[1].messages.at(-1).content).toContain('후렴 시작(어림');
  expect(st.chats[1].messages.at(-1).content).toContain('약 13초');
  const late = page.locator('#muChatLog .mu-card').last();
  await expect(late.locator('dt', { hasText: '후렴 시작' })).toHaveCount(1);
  await expect(late).toContainText('30초 안이면');
  await expect(page.locator('#muGo')).toBeEnabled();            // 알리기만 하고 막지 않는다
  await say(page, st, '쇼츠용으로', 3);
  expect(st.chats[2].messages.at(-1).content).toContain('약 53초');
  expect(st.chats[2].messages.at(-1).content).toContain('늦다');
  await say(page, st, '후렴 빼', 4);
  expect(st.chats[3].messages.at(-1).content).toContain('기준 20초');
  await say(page, st, '확인', 5);
  expect(st.chats[4].messages.at(-1).content).toContain('[Chorus] 꼬리표가 없다');
});

test('음악감독 M6: 스타일 점검 — 부딪히는 템포·BPM과 길이를 컨텍스트로 알리고 막지 않으며, 노래의 voice-over 말은 그대로 둔다 · 규칙 문장', async ({ page }) => {
  const clash = withSlots(SONG, { tempo: 'slow, 128 BPM', use: 'leaves space for voice-over' });
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: [], brief: clash, ready: true, make: false },
    { reply: '네.', suggestions: [], brief: {}, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await expect(page.locator('#muChatLog .mu-card pre.mu-style')).toContainText('leaves space for voice-over');   // 노래는 걸러 내지 않는다
  await expect(page.locator('#muGo')).toBeEnabled();
  const system = st.chats[0].messages[0].content;
  expect(system).not.toContain('sits under voice-over');
  expect(system).toContain('넣었다고 말하지 않는다');
  expect(system).toContain('귀로 들리는 차이');
  await say(page, st, '다음', 2);
  const ctx = st.chats[1].messages.at(-1).content;
  expect(ctx).toContain('스타일 길이:');
  expect(ctx).toContain('쉼표');
  expect(ctx).toContain('스타일 점검(이번 답에서 고친다):');
  expect(ctx).toContain('템포 말과 BPM이 부딪힌다');
  await expect(page.locator('#muGo')).toBeEnabled();
});

test('음악감독 M6: 배경음악 칸·덧붙임의 목소리 말은 메이커가 빼고, 빼는 소리 칸은 그대로 둔다', async ({ page }) => {
  const dirty = Object.assign({}, BGM, { slots: Object.assign({}, BGM.slots, { flow: 'steady, humming melody', prod: 'sparse mix, narration friendly' }), detail: 'singing choir pads, gentle swing feel' });
  const st = await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: dirty, ready: true, make: false }] });
  await talkUntilCard(page);
  const style = await page.locator('#muChatLog .mu-card pre.mu-style').textContent();
  expect(style).not.toMatch(/humming|narration|singing|voice-over/);
  expect(style).toContain('steady');
  expect(style).toContain('gentle swing feel');
  await expect(page.locator('#muChatLog .mu-card pre.mu-negative')).toHaveText('vocals, humming');
  void st;
});

const chipTexts = page => page.locator('#muChatSuggest .ai-chip').allTextContents();
const DIRECTOR = '🎧 감독 지적대로 고쳐 줘';
const BAD_LYRICS = LYRICS.replace('따뜻한 차 한 잔을 마셔요', '3시에 만나요').replace('창가에 앉아', 'happy day');

test('음악감독 M7: 컨텍스트에 음절 수·훅 횟수를 넣고, 고칠 것이 없으면 카드 ⚠도 🎧 칩도 없다', async ({ page }) => {
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: ['조금 더 밝게'], brief: withPlan(SONG), ready: true, make: false },
    { reply: '네.', suggestions: [], brief: {}, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await expect(page.locator('#muChatLog .mu-lint')).toHaveCount(0);
  expect(await chipTexts(page)).toEqual(['조금 더 밝게', '🎵 이대로 만들기']);
  await say(page, st, '다음', 2);
  const ctx = st.chats[1].messages.at(-1).content;
  expect(ctx).toContain('가사 음절 수(괄호 빼고): [Verse] 9·10 / [Chorus] 7·7');
  expect(ctx).toContain('훅 「천천히 걸어가요」: 가사에 1번 · 후렴에 1번');
  expect(ctx).not.toContain('고칠 것');
});

test('음악감독 M7: AI 가사의 숫자는 카드 ⚠ 한 줄과 🎧 칩으로 알리고 막지 않는다 — 영어는 제안(다듬을 것)이라 ⚠에 없다', async ({ page }) => {
  const bad = Object.assign({}, SONG, { lyrics: BAD_LYRICS });
  await setup(page, { replies: [{ reply: '초안이에요.', suggestions: ['A', 'B', 'C'], brief: bad, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const lint = page.locator('#muChatLog .mu-card .mu-lint');
  await expect(lint).toHaveCount(1);
  await expect(lint).toContainText('숫자는 부르는 소리대로 한글로');
  await expect(lint).not.toContainText('영어는 한글로');                // 2026-12-15 자유 기획 D10 — 영어 낱말은 제안만
  expect(await chipTexts(page)).toEqual([DIRECTOR, 'A', 'B', '🎵 이대로 만들기']);   // 최대 4개 · 만들기는 늘 맨 뒤
  await expect(page.locator('#muGo')).toBeEnabled();
});

test('음악감독 M7: 사용자가 직접 쓴 줄은 잔소리하지 않는다 (카드 ⚠·🎧 칩 없이 컨텍스트 메모만)', async ({ page }) => {
  const mine = Object.assign({}, SONG, { lyrics: LYRICS.replace('따뜻한 차 한 잔을 마셔요', '3시에 만나요') });
  const st = await setup(page, { replies: [
    { reply: '넣었어요.', suggestions: [], brief: mine, ready: true, make: false },
    { reply: '네.', suggestions: [], brief: {}, ready: true, make: false }
  ] });
  await talkUntilCard(page, '가사에 "3시에 만나요" 넣어 줘');
  await expect(page.locator('#muChatLog .mu-lint')).toHaveCount(0);
  expect(await chipTexts(page)).not.toContain(DIRECTOR);
  await say(page, st, '다음', 2);
  expect(st.chats[1].messages.at(-1).content).toContain('사용자가 쓴 줄 — 그대로 둠');
  expect(st.chats[1].messages.at(-1).content).not.toContain('고칠 것');
});

test('음악감독 M7: 괄호 줄 같은 취향 문제는 다듬을 것으로만 알린다', async ({ page }) => {
  const cued = Object.assign({}, SONG, { lyrics: `[Intro]\n(가벼운 기타 리프)\n${LYRICS}\n(파도 소리)\n(너의 목소리)\n(전주에서 만나요)\n[Outro]\n(Soft piano outro)\n（간주）\n라라라 (라라라)` });
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: [], brief: cued, ready: true, make: false },
    { reply: '네.', suggestions: [], brief: {}, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await expect(page.locator('#muChatLog .mu-lint')).toHaveCount(0);
  await say(page, st, '다음', 2);
  expect(st.chats[1].messages.at(-1).content).toContain('다듬을 것 괄호');
});

test('음악감독 M7: 추임새·꼬리표 지시·랩 긴 줄은 고칠 것이 아니다', async ({ page }) => {
  await setup(page);
  const brief = (lyrics, slots = {}) => ({ kind: 'song', lyrics, title: '제목', hook: '', hookAt: -1, hookLimit: 30, hookLate: false, slots: Object.assign({ lang: 'Korean lyrics' }, slots), axes: { vocal: ['female'] } });
  const clean = '[Verse 1: male]\noh yeah la\n아침 햇살 창가에 앉아\n[Chorus: full band, harmonies]\n괜찮아요 오늘도\n천천히 걸어가요\n[Final Chorus: bigger]\n괜찮아요 오늘도\n천천히 걸어가요';
  expect(await page.evaluate(([b]) => window.__muTest.muSongChecks(b).fixes, [brief(clean)])).toEqual([]);
  const long = '[Verse]\n아침 햇살이 창가에 앉아서 따뜻한 차를 한 잔 마시며 오늘도 하루를 시작해요\n[Chorus]\n괜찮아요 오늘도\n천천히 걸어가요';
  expect(await page.evaluate(([b]) => window.__muTest.muSongChecks(b).fixes, [brief(long, { delivery: 'sung hooks with rap verses' })])).toEqual([]);
  expect(await page.evaluate(([b]) => window.__muTest.muSongChecks(b).fixes, [brief(long)])).toEqual([]);   // 너무 긴 줄은 제안만 (D10)
  expect((await page.evaluate(([b]) => window.__muTest.muSongChecks(b).notes, [brief(long)])).join(' ')).toContain('너무 긴 줄');   // 랩이 아니면 알린다
});

test('음악감독 M7: 빠른 답 순서 — 가사 줄이기 → 감독 지적 → AI 답 → 만들기, 최대 4개', async ({ page }) => {
  const bad = Object.assign({}, SONG, { lyrics: BAD_LYRICS });
  const LONG = '[Intro]\n[Verse]\n3시에 만나요\n따뜻한 차 한 잔을 마셔요\n창밖에 새가 노래해\n오늘도 하루가 열려요\n[Chorus]\n괜찮아요 오늘도\n천천히 걸어가요\n손을 잡고 함께\n천천히 걸어가요\n[Verse 2]\n저녁 노을 물들면\n전화 한 통 걸어요\n보고 싶은 그 목소리\n오늘도 고마워요';
  await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: ['A', 'B', 'C'], brief: withAxes(bad, { length: ['60'] }, { lyrics: LONG }), ready: true, make: false }
  ] });
  await talkUntilCard(page, '1분 노래');
  expect(await chipTexts(page)).toEqual(['가사를 6줄로 줄여 줘', DIRECTOR, 'A']);
});

test('음악감독 M1: 감독처럼 이끄는 규칙 문장 · AI가 쓴 만들기 칩은 버리고 메이커가 붙인다 · 다른 방향 칩은 말로 전해진다', async ({ page }) => {
  const ALT = ['어쿠스틱 포크로 바꿔 줘', '🎵 이대로 만들기', '신나는 시티팝으로 바꿔 줘'];
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: ALT, brief: SONG, ready: false, make: false },
    { reply: '다시 짰어요.', suggestions: ALT, brief: SONG, ready: true, make: false },
    { reply: '포크로 바꿨어요.', suggestions: [], brief: withSlots(SONG, { genre: 'acoustic folk' }), ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const system = st.chats[0].messages[0].content;
  for (const text of ['[감독처럼 이끌기]', '질문은 한 번에 하나만', '(노래가 먼저)', 'reply는 세 줄 안쪽', '확실히 다른 방향 2개', '30초로 잡았어요', '음악감독이다']) expect(system).toContain(text);
  expect(system).not.toContain('V4');
  expect(await chipTexts(page)).toEqual(['어쿠스틱 포크로 바꿔 줘', '신나는 시티팝으로 바꿔 줘']);   // 준비가 안 됐으면 AI가 쓴 만들기 칩도 없다
  await say(page, st, '다시', 2);
  expect(await chipTexts(page)).toEqual(['어쿠스틱 포크로 바꿔 줘', '신나는 시티팝으로 바꿔 줘', '🎵 이대로 만들기']);   // 만들기 칩은 하나, 맨 뒤
  await page.locator('#muChatSuggest .ai-chip', { hasText: '어쿠스틱 포크로 바꿔 줘' }).click();
  await expect.poll(() => st.chats.length).toBe(3);
  expect(st.chats[2].messages.at(-1).content).toContain('어쿠스틱 포크로 바꿔 줘');
  expect(st.generate).toHaveLength(0);
});

/* ---- 음악감독 검수 (M8) ---- */
const FAIL = { scores: { concept: 4, hook: 2, sing: 4, sound: 5, arc: 4 }, fixes: ['[Chorus] 1·3째 줄을 훅으로 되풀이'] };   // 19점
const PASS = { scores: { concept: 5, hook: 4, sing: 4, sound: 5, arc: 4 }, fixes: [] };                                        // 22점
const REWRITTEN = '[Verse]\n아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요\n[Chorus]\n천천히 걸어가요\n괜찮아요 오늘도\n천천히 걸어가요';
const idle = page => page.waitForFunction(() => !AITabs.isBusy());

test('음악감독 M8: 첫 노래 카드는 따로 채점해 점수·고칠 점을 카드에 보일 뿐 자동으로 고쳐 쓰지 않는다 — 🎧 칩을 누를 때만 고치고, 만들기는 사용자가 누를 때만 (2026-12-15 자유 기획 D3)', async ({ page }) => {
  const st = await setup(page, { critics: [FAIL, PASS], replies: [
    { reply: '모두가 알아볼 첫 번째 초안이에요', suggestions: [], brief: SONG, ready: true, make: true },
    { reply: '후렴을 훅으로 되풀이했어요', suggestions: [], brief: Object.assign({}, SONG, { lyrics: REWRITTEN }), ready: true, make: false }
  ] });
  await talkUntilCard(page, '천천히 걸어가요 라는 제목으로 할머니께 드리는 노래');
  await idle(page);
  expect(st.reviews).toHaveLength(1);
  expect(st.chats).toHaveLength(1);                                                    // 자동 고쳐 쓰기 없음
  expect(st.reviews[0].reasoning_effort).toBe('high');   // 검수도 깊게 생각한다
  const asked = st.reviews[0].messages[1].content;
  expect(asked).toContain(SONG_STYLE);
  expect(asked).toContain('천천히 걸어가요 라는 제목으로');
  expect(asked).not.toContain('모두가 알아볼 첫 번째 초안');                              // 쓴 AI의 말은 검수에 안 보인다
  expect(st.reviews[0].messages[0].content).toContain('사용자가 원한 형식');               // 원한 형식은 깎지 않는다
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.mu-review')).toContainText('🎧 음악감독 의견 (25점 중 19점): 훅이 약해요');
  await expect(card.locator('.mu-review-fixes')).toHaveText('고칠 점: [Chorus] 1·3째 줄을 훅으로 되풀이');
  await card.locator('summary').click();
  await expect(card.locator('.mu-lyrics div')).toHaveText(LYRICS);                     // 가사는 그대로 — 고치지 않았다
  await expect(page.locator('#muChatLog')).toContainText('처음 정한 음악이라 카드부터');
  expect(st.generate).toHaveLength(0);                                                // make:true 였어도 만들지 않았다
  expect(await chipTexts(page)).toEqual([DIRECTOR, '🎵 이대로 만들기']);
  /* 🎧 칩을 누르면 그때 고친다 — 검수의 고칠 점이 컨텍스트로 간다 */
  await page.locator('#muChatSuggest .ai-chip', { hasText: DIRECTOR }).click();
  await expect.poll(() => st.chats.length).toBe(2);
  const ctx = st.chats[1].messages.at(-1).content;
  expect(ctx).toContain('남은 고칠 점: [Chorus] 1·3째 줄을 훅으로 되풀이');
  expect(ctx).toContain(DIRECTOR);
  await idle(page);
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  const card2 = page.locator('#muChatLog .mu-card').nth(1);
  await card2.locator('summary').click();
  await expect(card2.locator('.mu-lyrics div')).toHaveText(REWRITTEN);
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0]).toMatchObject({ duration: 120, vocalGender: 'f', title: '천천히 걸어가요', lyrics: REWRITTEN });
});
for (const item of [{ name: '검수 서버가 실패하면(500)', opts: { criticCode: 500 } }, { name: '검수 답이 JSON이 아니면', opts: { critics: ['아무 글'] } }]) {
  test(`음악감독 M8: ${item.name} 검수 없이 카드만 보이고 만들 수 있다`, async ({ page }) => {
    const st = await setup(page, Object.assign({ replies: [{ reply: '초안이에요.', suggestions: [], brief: SONG, ready: true, make: false }] }, item.opts));
    await talkUntilCard(page, '할머니께 드리는 노래');
    await idle(page);
    await expect(page.locator('#muChatLog .mu-review')).toHaveCount(0);
    await expect(page.locator('#muGo')).toBeEnabled();
    page.on('dialog', dialog => dialog.dismiss());
    await page.click('#muGo');
    await expect.poll(() => st.generate.length).toBe(1);
  });
}

test('음악감독 M8: 가사가 크게 안 바뀐 답과 만들라는 답, 배경음악에는 검수를 돌리지 않는다', async ({ page }) => {
  const st = await setup(page, { critics: [PASS], replies: [
    { reply: '초안이에요.', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '제목만 바꿨어요.', suggestions: [], brief: { title: '새 제목' }, ready: true, make: false },
    { reply: '만들게요.', suggestions: [], brief: {}, ready: true, make: true }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  expect(st.reviews).toHaveLength(1);
  await say(page, st, '제목 바꿔 줘', 2);
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  expect(st.reviews).toHaveLength(1);
  page.on('dialog', dialog => dialog.dismiss());
  await say(page, st, '좋아요, 만들어 줘', 3);
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.reviews).toHaveLength(1);                                                 // 만들라는 답에는 돌지 않는다
});

test('음악감독 M8: 배경음악은 검수하지 않는다', async ({ page }) => {
  const st = await setup(page, { critics: [FAIL] });
  await talkUntilCard(page);
  await idle(page);
  expect(st.reviews).toHaveLength(0);
});

test('음악감독 M8: 검수 의견은 고칠 점과 함께 남고 가사는 그대로 — 🎧 칩으로 이어서 고친다', async ({ page }) => {
  const st = await setup(page, { critics: [FAIL], replies: [
    { reply: '초안이에요.', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '네, 고칠게요.', suggestions: [], brief: {}, ready: true, make: false }
  ] });
  await talkUntilCard(page, '후렴에 "천천히 걸어가요" 꼭 넣어 줘');
  await idle(page);
  expect(st.reviews).toHaveLength(1);
  expect(st.chats).toHaveLength(1);
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(1);
  await expect(page.locator('#muChatLog .mu-review')).toContainText('훅이 약해요');
  const card = page.locator('#muChatLog .mu-card');
  await card.locator('summary').click();
  await expect(card.locator('.mu-lyrics div')).toContainText('천천히 걸어가요');          // 첫 가사 그대로
  expect(await chipTexts(page)).toContain(DIRECTOR);
  await page.locator('#muChatSuggest .ai-chip', { hasText: DIRECTOR }).click();
  await expect.poll(() => st.chats.length).toBe(2);
  const ctx = st.chats[1].messages.at(-1).content;
  expect(ctx).toContain('음악감독 검수:');
  expect(ctx).toContain('남은 고칠 점: [Chorus] 1·3째 줄을');
  expect(ctx).toContain('(25점 중 19점)');
});

test('음악감독 M8: 검수가 없어도(빈 답) 메이커 점검이 걸리면 카드 ⚠·🎧 칩으로 알리기만 하고, 칩을 누르면 그때 고친다', async ({ page }) => {
  const bad = Object.assign({}, SONG, { lyrics: LYRICS.replace('따뜻한 차 한 잔을 마셔요', '3시에 만나요') });
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: [], brief: bad, ready: true, make: false },
    { reply: '숫자를 한글로 고쳤어요.', suggestions: [], brief: Object.assign({}, SONG, { lyrics: LYRICS.replace('따뜻한 차 한 잔을 마셔요', '세 시에 만나요') }), ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  expect(st.chats).toHaveLength(1);                                                    // 자동 고쳐 쓰기 없음
  const card = page.locator('#muChatLog .mu-card');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.mu-lint')).toHaveCount(1);
  await expect(card.locator('.mu-review')).toHaveCount(0);
  await page.locator('#muChatSuggest .ai-chip', { hasText: DIRECTOR }).click();
  await expect.poll(() => st.chats.length).toBe(2);
  await idle(page);
  const card2 = page.locator('#muChatLog .mu-card').nth(1);
  await expect(card2.locator('.mu-lint')).toHaveCount(0);
  await card2.locator('summary').click();
  await expect(card2.locator('.mu-lyrics div')).toContainText('세 시에 만나요');
});
test('음악감독 M8: 이미 본 카드(앞 답이 ready:false)에는 검수만 돌고 고쳐 쓰지 않는다', async ({ page }) => {
  const st = await setup(page, { critics: [FAIL], replies: [
    { reply: '초안이에요.', suggestions: [], brief: SONG, ready: false, make: false },
    { reply: '다 정했어요.', suggestions: [], brief: SONG, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  expect(st.reviews).toHaveLength(0);
  await say(page, st, '다 됐나요', 2);
  expect(st.reviews).toHaveLength(1);
  expect(st.chats).toHaveLength(2);                                                    // 고쳐 쓰기 없음
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(1);
  await expect(page.locator('#muChatLog .mu-card .mu-review')).toContainText('훅이 약해요');
  expect(await chipTexts(page)).toEqual([DIRECTOR, '🎵 이대로 만들기']);
  expect(st.generate).toHaveLength(0);
});

test('음악감독 M8: 소리 칸만 바꾼 답(다른 방향 칩)은 검수를 다시 돌리지 않는다', async ({ page }) => {
  const st = await setup(page, { critics: [PASS], replies: [
    { reply: '초안이에요.', suggestions: ['재즈로 바꿔 줘'], brief: SONG, ready: true, make: false },
    { reply: '재즈로 바꿨어요.', suggestions: [], brief: withSlots(SONG, { genre: 'smooth jazz' }), ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  expect(st.reviews).toHaveLength(1);
  await page.locator('#muChatSuggest .ai-chip', { hasText: '재즈로 바꿔 줘' }).click();
  await expect.poll(() => st.chats.length).toBe(2);
  await idle(page);
  expect(st.reviews).toHaveLength(1);
});

/* ---- 카드 모바일 (S4) ---- */
test('음악감독 S4: 두 번째 카드에는 바뀐 곳 한 줄과 강조가 붙고, 첫 카드에는 없다', async ({ page }) => {
  const second = withAxes(SONG, { length: ['60'] }, { title: '다른 제목' });
  const st = await setup(page, { critics: [PASS], replies: [
    { reply: '초안이에요.', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '길이와 제목을 바꿨어요.', suggestions: [], brief: second, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  const cards = page.locator('#muChatLog .mu-card');
  await expect(cards.first().locator('.mu-changed')).toHaveCount(0);
  await say(page, st, '1분으로 하고 제목도 바꿔 줘', 2);
  await expect(cards).toHaveCount(2);
  const changed = cards.nth(1).locator('.mu-changed');
  await expect(changed).toHaveCount(1);
  await expect(changed).toContainText('바뀐 곳:');
  await expect(changed).toContainText('길이');
  await expect(changed).toContainText('제목');
  await expect(changed).not.toContainText('가사');
  await expect(cards.nth(1).locator('dt.mu-hot')).toHaveCount(2);
  await expect(cards.nth(1).locator('dd.mu-hot')).toHaveCount(2);
  await expect(cards.first().locator('.mu-hot')).toHaveCount(0);
});

test('음악감독 S4: 카드 안의 줄은 순서대로 — 기획·검수·바뀐 곳이 줄 목록보다 위에 있다', async ({ page }) => {
  const second = withAxes(SONG, {}, { title: '다른 제목', concept: '할머니 손을 잡고 걷는 아침' });
  const st = await setup(page, { critics: [PASS], replies: [
    { reply: '초안이에요.', suggestions: [], brief: Object.assign({}, SONG, { concept: '첫 기획' }), ready: true, make: false },
    { reply: '바꿨어요.', suggestions: [], brief: second, ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  await say(page, st, '제목 바꿔 줘', 2);
  const card = page.locator('#muChatLog .mu-card').nth(1);
  await expect(card.locator('.mu-changed')).toContainText('기획');
  const order = await card.evaluate(el => {
    const at = sel => { const n = el.querySelector(sel); return n ? [...el.querySelectorAll('*')].indexOf(n) : -1; };
    return { concept: at('.mu-concept'), changed: at('.mu-changed'), dl: at('dl') };
  });
  expect(order.concept).toBeGreaterThan(-1);
  expect(order.changed).toBeGreaterThan(order.concept);
  expect(order.dl).toBeGreaterThan(order.changed);
});

test('음악감독 S4: 375px 폰에서도 새 답은 첫 줄부터 보이고 화면 전체가 옆으로 밀리지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const st = await setup(page, { critics: [PASS], replies: [
    { reply: '초안이에요.', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '제목을 바꿨어요. 감독의 말이 먼저 보여야 해요.', suggestions: [], brief: withAxes(SONG, {}, { title: '다른 제목' }), ready: true, make: false }
  ] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  await say(page, st, '제목 바꿔 줘', 2);
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  const view = await page.evaluate(() => {
    const log = document.getElementById('muChatLog');
    const msgs = [...log.querySelectorAll('.ai-msg.assistant')];
    const reply = msgs.filter(n => n.textContent.includes('감독의 말이 먼저')).pop();
    const lr = log.getBoundingClientRect(), rr = reply.getBoundingClientRect();
    return { replyTop: rr.top - lr.top, replyInside: rr.top >= lr.top - 1 && rr.top < lr.bottom, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
  });
  expect(view.replyInside).toBe(true);
  expect(view.scrollW).toBeLessThanOrEqual(view.innerW);
});

/* ---- 곡이 나온 뒤 (M10) ---- */
const AGAIN = '🔁 같은 설정으로 다시 만들기';
async function madeJob(page, st) {
  st.stage = 'done';
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  const job = page.locator('#muChatLog .mu-job').first();
  await expect(job.locator('.mu-listen')).toBeVisible();
  return job;
}

test('음악감독 M10: 다 만든 곡에는 「들어 볼 것」 한 줄, 고칠 점 칩 3개, 같은 설정으로 다시 만들기가 보인다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  const job = await madeJob(page, st);
  await expect(job.locator('.mu-listen')).toContainText('들어 볼 것: 영상 분위기와 맞는지');
  const chips = job.locator('.mu-actions .ai-chip');
  await expect(chips).toHaveText(['더 잔잔하게', '더 밝고 경쾌하게', '나레이션 밑에 깔리게', AGAIN]);
  await expect(job.locator('.ai-chip.action')).toHaveText(AGAIN);
});

test('음악감독 M10: 고칠 점 칩은 말로 보내질 뿐 수노에는 가지 않는다 — AI가 make:true·같은 brief를 줘도 새로 만들지 않고, 실제 길이도 컨텍스트로 간다', async ({ page }) => {
  const st = await setup(page, { replies: [BGM_REPLY, { reply: '만들게요.', suggestions: [], brief: BGM, ready: true, make: true }] });
  await talkUntilCard(page);
  const job = await madeJob(page, st);
  const made = st.generate.length;
  await job.locator('.ai-chip', { hasText: '더 잔잔하게' }).click();
  await expect.poll(() => st.chats.length).toBe(2);
  await idle(page);
  const last = st.chats[1].messages.at(-1).content;
  expect(last).toContain('더 잔잔하게');
  expect(last).toContain('실제 1분 35초');
  expect(last).toContain('보낸 길이');
  expect(st.generate).toHaveLength(made);
});

test('음악감독 M10: 두 번째 곡이 나오면 첫 곡에는 다시 만들기 칩만 남는다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  const first = await madeJob(page, st);
  await first.locator('.ai-chip', { hasText: '다시 만들기' }).click();
  const jobs = page.locator('#muChatLog .mu-job');
  await expect(jobs).toHaveCount(2);
  await expect(jobs.nth(1).locator('.mu-listen')).toBeVisible();
  await expect(jobs.first().locator('.mu-actions .ai-chip')).toHaveText([AGAIN]);
  await expect(jobs.nth(1).locator('.mu-actions .ai-chip')).toHaveCount(4);
});

test('음악감독 M10: 노래에는 노래용 칩과 안내가 나온다', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: SONG, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const job = await madeJob(page, st);
  await expect(job.locator('.mu-listen')).toContainText('전주가 길지 않은지');
  await expect(job.locator('.mu-actions .ai-chip')).toHaveText(['후렴 더 힘 있게', '목소리 더 부드럽게', '전주 짧게', AGAIN]);
});

test('음악감독 M10: 규칙에 「들은 뒤 고치기」가 있고 AI가 들은 척하지 않게 한다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  const system = st.chats[0].messages[0].content;
  expect(system).toContain('[들은 뒤 고치기]');
  expect(system).toContain('들은 척하지');
  expect(system).not.toContain('이 느낌으로 조금 바꾸고');
});

/* ---- 시작 화면 (S5) ---- */
test('음악감독 S5: 기획이 없으면 쓸모 있는 시작 칩 3개 · 안내와 입력칸 예시는 짧다', async ({ page }) => {
  await setup(page);
  await page.click('#aiTabMusic');
  const chips = page.locator('#muChatSuggest .ai-chip');
  await expect(chips).toHaveText(['잔잔한 영상 배경음악', '신나는 광고 배경음악', '가사 있는 노래']);
  await expect(page.locator('#muChatLog')).toContainText('한 줄만 말해 주세요');
  await expect(page.locator('#muChatLog')).not.toContainText('수노 최신 모델');
  await expect(page.locator('#muChatInput')).toHaveAttribute('placeholder', '예: 여행 영상에 깔 경쾌한 노래');
});

test('음악감독 S5: 메이커에 기획이 있으면 시작 칩은 기획 칩 2개', async ({ page }) => {
  await setup(page);
  await seedMaker(page);
  await page.click('#aiTabMusic');
  await expect(page.locator('#muChatSuggest .ai-chip')).toHaveText(['지금 기획에 맞는 배경음악', '가사 있는 노래']);
});
test('음악감독 S5: 「가사 있는 노래」 칩은 기다림 없이 바로 묻고(DeepSeek 호출 없음), 다음 말부터 AI로 간다', async ({ page }) => {
  const st = await setup(page);
  await page.click('#aiTabMusic');
  await page.locator('#muChatSuggest .ai-chip', { hasText: '가사 있는 노래' }).click();
  await expect(page.locator('#muChatLog')).toContainText('누구에게, 어떤 자리에 쓸 노래예요?');
  /* 보기 답은 여러 분야에서 섞은 셋 — 늘 같은 세 개가 아니다 (2026-12-15 자유 기획 D11) */
  const chips = page.locator('#muChatSuggest .ai-chip');
  await expect(chips).toHaveCount(3);
  const picked = await chips.allTextContents();
  const pool = await page.evaluate(() => window.__muTest.MU_SONG_STARTERS);
  expect(pool.length).toBeGreaterThan(5);
  picked.forEach(text => expect(pool).toContain(text));
  expect(new Set(picked).size).toBe(3);
  expect(st.chats).toHaveLength(0);
  await chips.first().click();
  await expect.poll(() => st.chats.length).toBe(1);
  const sent = st.chats[0].messages.map(m => m.content).join('\n');
  expect(sent).toContain('가사 있는 노래');
  expect(sent).toContain('누구에게, 어떤 자리에 쓸 노래예요?');
  expect(st.chats[0].messages.at(-1).content).toContain(picked[0]);
});

/* ---- 쓰임별 짜임 · 메이커 영상 요약 (S6) ---- */
test('음악감독 S6: 쓰임별 짜임 규칙과, 대사·내레이션 컷 번호를 짚은 메이커 영상 요약 한 줄이 컨텍스트에 간다', async ({ page }) => {
  const st = await setup(page);
  await page.evaluate(() => {
    const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'drama').basic, { duration: ['15s'] });
    const content = {}; AI_CONTENT_FIELDS.forEach(field => { content[field] = ''; });
    content.subject = '七十岁出头的韩国奶奶';
    applyAIComposition({ axes, content, timeline: [
      { scene: '她独自坐在餐桌前吃早饭', dialog: '', cam: '中景', narration: false, light: '', sfx: '' },
      { scene: '她在窗边微笑', dialog: '今天天气真好', cam: '全景', narration: false, light: '', sfx: '' },
      { scene: '她看着手机', dialog: '她想起了孩子们', cam: '近景', narration: true, light: '', sfx: '' },
      { scene: '她走向阳台', dialog: '', cam: '全景', narration: false, light: '', sfx: '' }
    ] });
  });
  await talkUntilCard(page);
  const system = st.chats[0].messages[0].content;
  expect(system).toContain('쓰임별 짜임');
  expect(system).toContain('상표·브랜드 이름은 넣지 않는다');
  expect(system).toContain('"chorus-first short song"');
  const last = st.chats[0].messages.at(-1).content;
  expect(last).toContain('메이커 영상 요약: 컷 4개 · 컷당 약 4초 · 대사 컷 2 · 내레이션 컷 3');
});

test('음악감독 S6: 컷이 없으면 메이커 영상 요약 줄은 없다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  expect(st.chats[0].messages.at(-1).content).not.toContain('메이커 영상 요약');
});

/* ---- 기획 한 줄·훅을 노래 영상 기획으로 (S3) ---- */
const CONCEPT_SONG = Object.assign({}, SONG, { concept: '할머니께 드리는 고마움 노래', hook: '천천히 걸어가요' });
const CONCEPT_NOTE = '할머니께 드리는 고마움 노래 · 훅 「천천히 걸어가요」';

test('음악감독 S3: 기획 한 줄·훅이 🎞 요청 이벤트와 노래 영상 기획 AI의 첫 컨텍스트로 간다 — 이벤트로만', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: CONCEPT_SONG, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  page.on('dialog', dialog => dialog.dismiss());
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(1);
  expect(Object.keys(st.generate[0]).sort()).not.toContain('concept');               // 수노에는 보내지 않는다
  const job = page.locator('#muChatLog .mu-job');
  await expect(job.locator('audio')).toHaveCount(2);
  await page.evaluate(() => { window.__songs = []; window.addEventListener('seedance:mv-request', event => window.__songs.push(event.detail)); });
  st.stage = 'done';
  await expect(job.locator('.mu-to-video')).toHaveCount(2);
  st.replies.push({ reply: '콘셉트 세 가지예요.', suggestions: ['가', '나', '다'], plan: {} });
  await job.locator('.mu-to-video').first().click();
  const detail = (await page.evaluate(() => window.__songs))[0];
  expect(detail.concept).toBe(CONCEPT_NOTE);
  expect(detail.lyrics).toContain('천천히 걸어가요');
  expect(detail.lyrics).not.toContain('[End]');                                   // 수노용 끝맺음 꼬리표는 노래 영상에 넘기지 않는다
  await expect.poll(() => st.chats.length).toBeGreaterThan(1);
  const asked = st.chats.at(-1).messages.at(-1).content;
  expect(asked).toContain('붙일 노래:');
  expect(asked).toContain(`"concept":"${CONCEPT_NOTE}"`);
  expect(asked).toContain('concept(노래를 만든 쪽의 기획 한 줄·훅)');   // 첫 답 규칙은 컨텍스트에 붙는다
});

test('음악감독 S3: 새로 고친 뒤 목록에서 다시 열어도 적어 둔 기획 한 줄이 함께 간다', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: CONCEPT_SONG, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  page.on('dialog', dialog => dialog.dismiss());
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(1);
  st.stage = 'done';
  await page.waitForFunction(() => { try { return Object.values(JSON.parse(localStorage.getItem('seedanceMusicLyrics') || '{}')).some(v => v.concept); } catch (e) { return false; } });
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  if (await page.locator('#keyGate').isVisible()) { await page.click('#gateTeam'); await page.fill('#gatePw', '0000'); await page.click('#gateGo'); await expect(page.locator('#keyGate')).toBeHidden(); }
  await page.click('#aiTabMusic');
  await page.evaluate(() => { window.__songs = []; window.addEventListener('seedance:mv-request', event => window.__songs.push(event.detail)); });
  await page.locator('#muList .mu-item-btn').first().click();
  await page.locator('#muList .mu-to-video').first().click();
  await expect.poll(() => page.evaluate(() => window.__songs.length)).toBe(1);
  expect((await page.evaluate(() => window.__songs[0])).concept).toBe(CONCEPT_NOTE);
});

/* ---- 목소리는 한 구절로 (S1) ---- */
async function makeSong(page, brief) {
  const st = await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  return st.generate[0];
}

test('음악감독 S1: 음색 칸의 남녀 말은 걷어내고 목소리 축과 한 구절로 — 남성이면 soft male vocals', async ({ page }) => {
  const sent = await makeSong(page, withAxes(withSlots(SONG, { timbre: 'soft female vocals' }), { vocal: ['male'] }));
  expect(sent.style).toContain('soft male vocals');
  expect(sent.style).not.toContain('female');
  expect(sent.style.match(/vocals/g)).toHaveLength(1);
  expect(sent.vocalGender).toBe('m');
});

test('음악감독 S1: 듀엣이면 지난 단일 성별 빼기를 걷어내고, 한 성별로 정했을 때 사용자가 쓴 빼기는 둔다', async ({ page }) => {
  const duet = await makeSong(page, withAxes(withSlots(SONG, { exclude: 'male vocals, heavy drums' }), { vocal: ['duet'] }));
  expect(duet.style).toContain('soft warm male and female duet vocals');
  expect(duet.negativeTags).toBe('heavy drums');
});

test('음악감독 S1: 여성으로 정한 노래의 「male vocals」 빼기는 그대로 간다', async ({ page }) => {
  const sent = await makeSong(page, withSlots(SONG, { exclude: 'male vocals' }));
  expect(sent.negativeTags).toBe('male vocals');
});

test('음악감독 S1: 목소리 규칙과 음색·부르는 방식 칸 안내가 AI에게 간다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  const system = st.chats[0].messages[0].content;
  expect(system).toContain('목소리 결 형용사만 1~3개 — 남녀 말은 쓰지 않는다');
  expect(system).toContain('"gentle verses, belted chorus"');
  expect(system).toContain('[Verse 1: male] [Verse 2: female] [Chorus: both]');
});

/* ---- 아니라는 말은 빼는 소리로 (S2) ---- */
test('음악감독 S2: 배경음악 칸의 「no vocals」는 스타일에서 빠지고(앞의 instrumental, no vocals만 남음) 빼는 소리로 간다', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: withSlots(BGM, { prod: 'sparse mix, no vocals' }), ready: true, make: false }] });
  await talkUntilCard(page);
  const card = page.locator('#muChatLog .mu-card');
  const style = await card.locator('pre.mu-style').textContent();
  expect(style.match(/no vocals/g)).toHaveLength(1);                      // 종류 앞의 것 하나뿐
  expect(style).toContain('sparse mix');
  expect(await card.locator('pre.mu-negative').textContent()).toContain('vocals');
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0].negativeTags).toContain('vocals');
  const system = st.chats[0].messages[0].content;
  expect(system).toContain('"no drums"·"without vocals"처럼 아니라는 말은 스타일 칸에 쓰지 않고');
});

/* 규칙 글 길이를 재던 시험은 뺐다 (2026-12-18 사용자 결정) — 「그때 길이 + 300자」는 우리가 정한 숫자였고, 한도는 외부 서비스의 공식 한도만 기준으로 한다 */

/* ---- 검토 지적 고침 ---- */
test('검토: 배경음악 칸에서 narrative·singer-songwriter 같은 말은 지우지 않고, 진짜 목소리 말만 지우며 알린다', async ({ page }) => {
  const brief = withSlots(BGM, { mood: 'cinematic narrative score', genre: 'singer-songwriter acoustic', prod: 'sparse mix, voice-over friendly' });
  await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief, ready: true, make: false }] });
  await talkUntilCard(page);
  const style = await page.locator('#muChatLog .mu-card pre.mu-style').textContent();
  expect(style).toContain('cinematic narrative score');
  expect(style).toContain('singer-songwriter acoustic');
  expect(style).not.toContain('voice-over');
  await expect(page.locator('#muChatLog')).toContainText('🛠');
  await expect(page.locator('#muChatLog')).toContainText('voice-over friendly');
});

test('검토: 장르 칸의 「no wave」는 빼는 소리로 옮기지 않는다', async ({ page }) => {
  const brief = withSlots(SONG, { genre: 'no wave', prod: 'sparse mix, no drums' });
  await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const card = page.locator('#muChatLog .mu-card');
  expect(await card.locator('pre.mu-style').textContent()).toContain('no wave');
  expect(await card.locator('pre.mu-negative').textContent()).toBe('drums');
});

test('검토: 컷 가사는 줄 단위로 글자 그대로 같은 줄만 반복으로 센다 (긴 줄에 들어 있다고 세지 않는다)', async ({ page }) => {
  await setup(page);
  const flags = await page.evaluate(() => {
    const lyrics = '[Chorus]\n너와 손을 잡고 걸어가는 이 길이 좋아요\n[Verse]\n바람이 불어요';
    const cuts = list => ({ cuts: list.map((lyric, i) => ({ scene: i + '번 장면', lyric, act: '도입' })) });
    return mvPlanChecks(cuts(['너와 손을 잡고', 'a', 'b', '너와 손을 잡고']), { lyrics }).filter(m => m.startsWith('같은 가사를 두 번 씀')).length;
  });
  expect(flags).toBe(1);
});

/* ================= 음악 탭 점검 2 (fix/music-audit-2) ================= */
test('점검2: 구역 바로 밑의 지시 꼬리표는 그 구역의 머리 — 빈 구역으로 세지 않아 길이·첫 후렴·가사 구역이 그대로', async ({ page }) => {
  await setup(page);
  const plain = '[Verse 1]\n가\n나\n다\n라\n[Chorus]\n마\n바\n사\n아';
  const cued = '[Verse 1]\n[가벼운 기타 리프]\n가\n나\n다\n라\n[Chorus]\n[박수 소리]\n마\n바\n사\n아';
  expect(await callTest(page, 'muSongBars', cued)).toEqual({ lines: 8, other: 0 });
  expect(await callTest(page, 'muHookSpan', cued, 72)).toEqual(await callTest(page, 'muHookSpan', plain, 72));
  expect((await callTest(page, 'muLyricSections', cued)).map(sec => [sec.tag, sec.lines.length])).toEqual([['Verse 1', 4], ['Chorus', 4]]);
  /* 부른 줄 뒤에 홀로 있는 지시는 간주로 센다 */
  expect(await callTest(page, 'muSongBars', `${plain}\n[기타 리프]\n[Verse 2]\n자`)).toEqual({ lines: 9, other: 4 });
});

test('점검2: 연주 구간 뒤의 빈 [Final Chorus]·[마지막 후렴]도 앞 후렴 가사로 채운다', async ({ page }) => {
  await setup(page);
  expect(await callTest(page, 'muFillRepeats', '[Chorus]\n다\n라\n[Instrumental Break]\n[Final Chorus]')).toBe('[Chorus]\n다\n라\n[Instrumental Break]\n[Final Chorus]\n다\n라');
  expect(await callTest(page, 'muFillRepeats', '[후렴]\n다\n[간주]\n[마지막 후렴]')).toBe('[후렴]\n다\n[간주]\n[마지막 후렴]\n다');
});

test('자유 기획 D10: 장르·분위기·템포·악기·목소리·제목이 비어도 만들 수 있다 — BPM은 길이를 정한 노래만 꼭, 제목은 메이커가 짓는다', async ({ page }) => {
  await setup(page);
  const bare = { axes: { kind: ['song'], model: ['v61'], length: ['auto'], variety: ['exact'] }, slots: {}, title: '', lyrics: LYRICS, detail: '', durationSec: 0 };
  const auto = await callTest(page, 'muNormalizeBrief', bare, null);
  expect(auto.missing).toEqual([]);                                                    // 자동 길이 노래 — BPM 몰라도 100 BPM 어림으로
  expect(auto.durationNote).toContain('BPM 몰라 100 BPM');
  expect(auto.autoTitle).toBe('아침 햇살 창가에 앉아');                                 // 제목이 비면 첫 가사 줄로
  expect(auto.lyrics).toBe(LYRICS);                                                   // 끝맺음 칸이 비면 [End] 를 붙이지 않는다
  const fixed = await callTest(page, 'muNormalizeBrief', withAxes(bare, { length: ['60'] }), null);
  expect(fixed.missing).toEqual(['bpm']);                                             // 길이를 정한 노래는 가사 줄 한도를 세려고 BPM이 꼭
  const bgm = await callTest(page, 'muNormalizeBrief', { axes: { kind: ['bgm'], length: ['60'] }, slots: {}, title: '' }, null);
  expect(bgm.missing).toEqual([]);                                                    // 배경음악은 BPM 없어도
  expect(bgm.autoTitle).toBe('배경음악');
  const withHook = await callTest(page, 'muNormalizeBrief', Object.assign({}, bare, { hook: '천천히 걸어가요' }), null);
  expect(withHook.autoTitle).toBe('천천히 걸어가요');
  /* 끝맺음: 깔끔한 끝이면 [End], fade 면 안 붙인다 */
  expect((await callTest(page, 'muNormalizeBrief', withSlots(bare, { ending: 'clean ending' }), null)).lyrics).toBe(`${LYRICS}\n[End]`);
  expect((await callTest(page, 'muNormalizeBrief', withSlots(bare, { ending: 'fade-out ending' }), null)).lyrics).toBe(LYRICS);
});

test('자유 기획 D10·D1: 가사 점검의 형식·취향(꼬리표 없음·긴 줄·영어·훅 없음)은 「다듬을 것」 제안 — 한국어가 아닌 가사엔 영어·한글 말을 하지 않는다', async ({ page }) => {
  await setup(page);
  const brief = (lyrics, slots = {}, more = {}) => Object.assign({ kind: 'song', lyrics, title: '제목', hook: '', hookAt: -1, hookLimit: 30, hookLate: false, slots: Object.assign({ lang: 'Korean lyrics' }, slots), axes: { vocal: ['female'] } }, more);
  const check = b => page.evaluate(([x]) => window.__muTest.muSongChecks(x), [b]);
  const plain = '아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요\n창밖에 새가 노래해\n오늘도 하루가 열려요\n괜찮아요 오늘도\n천천히 걸어가요';
  let r = await check(brief(plain, {}, { hook: '없는 훅 구절' }));
  expect(r.fixes).toEqual([]);
  expect(r.notes.join(' / ')).toContain('꼬리표가 없음');
  expect(r.notes.join(' / ')).toContain('훅 「없는 훅 구절」이 가사에 그대로 없음');
  r = await check(brief('[Verse]\nhappy day 창가에 앉아\n[Chorus]\n괜찮아요 오늘도'));
  expect(r.fixes).toEqual([]);
  expect(r.notes.join(' / ')).toContain('영어는 한글로');
  r = await check(brief('[Verse]\nWalking down the road at 3\n[Chorus]\nWe are fine today', { lang: 'English lyrics' }));
  expect(r.notes.join(' / ')).not.toContain('영어는 한글로');
  expect(r.fixes.join(' / ')).toContain('숫자는 부르는 소리대로 글자로');               // 한국어가 아니면 「한글로」라고 하지 않는다
  r = await check(brief('[Verse]\nCaminando por la calle\n[Chorus]\nTodo va bien', { lang: 'Spanish lyrics' }));
  expect(r.fixes).toEqual([]);
  expect(r.notes.join(' / ')).not.toContain('영어');
});
test('점검2: 빼는 소리 「keys」는 조성 칸의 「minor key」와 겹친다고 빠지지 않는다 — 악기 칸과 겹치면 빠진다', async ({ page }) => {
  await setup(page);
  expect(await callTest(page, 'muExcludes', { exclude: 'keys, drums', key: 'minor key', inst: 'acoustic guitar' })).toEqual(['keys', 'drums']);
  expect(await callTest(page, 'muExcludes', { exclude: 'drums', inst: 'piano, drums' })).toEqual([]);
});

test('점검2: 글 칸은 글만 — 가사 배열은 줄로 잇고 {} 제목은 받지 않는다 · 직접 길이에 초가 없으면 묻는다 · ad-libs는 광고가 아니다 · 긴 가사는 온전한 줄까지', async ({ page }) => {
  await setup(page);
  const arr = await callTest(page, 'muNormalizeBrief', Object.assign({}, SONG, { lyrics: LYRICS.split('\n'), title: { a: 1 } }), null);
  expect(arr.lyrics.startsWith('[Verse]\n아침 햇살 창가에 앉아')).toBe(true);
  expect(arr.title).toBe('');
  expect(arr.missing).not.toContain('title');                                       // 제목이 비어도 막지 않는다 — 메이커가 지어 보낸다 (D10)
  expect(arr.autoTitle).toBe('아침 햇살 창가에 앉아');
  const custom = await callTest(page, 'muNormalizeBrief', withAxes(SONG, { length: ['custom'] }), null);
  expect(custom.missing).toContain('length');
  const custom90 = await callTest(page, 'muNormalizeBrief', withAxes(SONG, { length: ['custom'] }, { durationSec: 90 }), null);
  expect(custom90.missing).not.toContain('length');
  expect(custom90.duration).toBe(90);
  expect((await callTest(page, 'muNormalizeBrief', withSlots(SONG, { form: 'verse-chorus with ad-libs' }), null)).hookLimit).toBe(30);
  expect((await callTest(page, 'muNormalizeBrief', withSlots(SONG, { form: 'short jingle' }), null)).hookLimit).toBe(20);
  const long = await callTest(page, 'muNormalizeBrief', Object.assign({}, SONG, { lyrics: `[Verse]\n${'가나다라마바사아자차\n'.repeat(520)}[Chorus]\n끝` }), null);
  const rows = long.lyrics.replace(/\n\[End\]$/, '').split('\n');
  expect(rows[0]).toBe('[Verse]');
  expect(rows.slice(1).every(row => row === '가나다라마바사아자차')).toBe(true);
});

test('점검2: 길이를 다시 계산한 직후의 두 번 누르기는 만들지 않는다 — 새 카드를 본 뒤 다시 눌러야 만든다', async ({ page }) => {
  const st = await setup(page);
  await seedMaker(page);
  await talkUntilCard(page);
  await seedMaker(page, '30s');
  page.on('dialog', dialog => dialog.dismiss());
  await page.dblclick('#muGo');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();   // 새 카드 아래 칩을 곧바로 눌러도
  await expect(page.locator('#aiStatus')).toHaveText('새 카드를 확인한 뒤 다시 눌러 주세요.');
  await page.waitForTimeout(400);
  expect(st.generate).toHaveLength(0);
  await expect(page.locator('#muGo')).toBeEnabled();                         // 잠깐 뒤 다시 켜진다
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  expect(st.generate[0].duration).toBe(35);
});

test('점검2: AI가 제안 칩으로 「다시 만들기」·「이대로 만들기」를 내도 칩 줄에 싣지 않는다', async ({ page }) => {
  const st = await setup(page, { replies: [Object.assign({}, BGM_REPLY, { suggestions: [AGAIN, '조금 더 밝게', '🎵 이대로 만들기'] })] });
  await talkUntilCard(page);
  await idle(page);
  const chips = await chipTexts(page);
  expect(chips).not.toContain(AGAIN);
  expect(chips.filter(t => t === '🎵 이대로 만들기')).toHaveLength(1);           // 메이커가 붙인 것 하나만
  expect(st.generate).toHaveLength(0);
});

test('점검2: 지난 곡을 다시 만들면 그 곡의 내용이 지금 정한 음악이 된다 — 다음 만들기가 다른 카드로 가지 않는다', async ({ page }) => {
  const st = await setup(page, { replies: [BGM_REPLY, { reply: '제목을 바꿨어요.', suggestions: [], brief: Object.assign({}, BGM, { title: '새벽 바다' }), ready: true, make: false }] });
  await talkUntilCard(page);
  const first = await madeJob(page, st);
  await page.fill('#muChatInput', '제목 바꿔 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(2);
  await idle(page);
  await first.locator('.ai-chip', { hasText: '다시 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(2);
  expect(st.generate[1].title).toBe('노을 산책');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(3);
  await expect(page.locator('#muChatLog .mu-card').last()).toContainText('노을 산책');
  await idle(page);
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(3);
  expect(st.generate[2].title).toBe('노을 산책');
});

test('점검2: 칩으로 보낸 말이 실패하면 「다시 보내기」가 그 칩 말을 다시 보낸다 (입력칸의 다른 글을 보내지 않는다)', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  await idle(page);
  await page.route(`${PROXY}/deepseek/**`, route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: '잠깐 고장' } }) }), { times: 1 });
  await page.locator('#muChatSuggest .ai-chip', { hasText: '조금 더 밝게' }).click();
  const failed = page.locator('#muChatLog .chat-failed');
  await expect(failed).toContainText('「조금 더 밝게」를 보내지 못했습니다');
  await page.fill('#muChatInput', '쓰다 만 글');
  await failed.locator('.ai-chip', { hasText: '다시 보내기' }).click();
  await expect.poll(() => st.chats.length).toBe(2);
  expect(st.chats[1].messages.at(-1).content).toContain('조금 더 밝게');
  expect(st.chats[1].messages.at(-1).content).not.toContain('쓰다 만 글');
  await expect(page.locator('#muChatInput')).toHaveValue('쓰다 만 글');
});

test('점검2: 깨진 JSON 답은 날것으로 보이지 않고 한 번 더 묻는다', async ({ page }) => {
  const st = await setup(page, { replies: [{ raw: '{"reply":"초안이에요","brief":{"axes":{"kind":["bgm"' }, BGM_REPLY] });
  await talkUntilCard(page);
  expect(st.chats).toHaveLength(2);
  await expect(page.locator('#muChatLog')).not.toContainText('"brief"');
});

test('점검2: 로그아웃하면 최근 곡의 가사·기획 기록도 지운다', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: CONCEPT_SONG, ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  await idle(page);
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  await page.waitForFunction(() => !!localStorage.getItem('seedanceMusicLyrics'));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  expect(await page.evaluate(() => localStorage.getItem('seedanceMusicLyrics'))).toBeNull();
});

test('점검2: 배경음악도 기획 한 줄을 적어 둔다 (새로 고친 뒤 노래 영상 기획에 넘기게)', async ({ page }) => {
  const st = await setup(page, { replies: [Object.assign({}, BGM_REPLY, { brief: Object.assign({}, BGM, { concept: '노을 산책 장면을 잔잔히 받쳐 줌' }) })] });
  await talkUntilCard(page);
  await idle(page);
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.generate.length).toBe(1);
  /* 서버 답을 받은 뒤에 적으니 기다려 본다 */
  await expect.poll(() => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('seedanceMusicLyrics') || '{}')).map(v => v.concept))).toEqual(['노을 산책 장면을 잔잔히 받쳐 줌']);
});

test('점검2: 감독 의견 한 줄의 「눌러 보세요」는 칩이 없으면 빠진다', async ({ page }) => {
  await setup(page);
  const review = { scores: { concept: 4, hook: 2, sing: 4, sound: 5, arc: 4 }, fixes: ['[Chorus] 되풀이'], pass: false };
  expect(await callTest(page, 'muReviewLine', review)).toContain('눌러 보세요');
  expect(await callTest(page, 'muReviewLine', review, true)).not.toContain('눌러 보세요');
});

/* ================= 음악 탭 점검 3 (fix/music-audit-3) ================= */
const norm = (page, raw, prev = null) => callTest(page, 'muNormalizeBrief', raw, prev);
const lyr = b => b.lyrics.replace(/\n\[End\]$/, '');

test('점검3: 괄호 속 진짜 가사는 꼬리표로 바꾸지 않는다 — 끝 낱말이 악기·소리 이름일 때만 연주 설명', async ({ page }) => {
  await setup(page);
  const sung = ['(기타 치던 너)', '(소리쳐 불러)', '(피아노 위의 사진)', '(그 멜로디 다시)', '(오 내 사랑 베이스캠프)', '(너의 목소리)'];
  const b = await norm(page, Object.assign({}, SONG, { lyrics: `[Verse]\n아침 햇살 창가에 앉아\n${sung.join('\n')}\n[Chorus]\n(가벼운 기타 리프)\n괜찮아요 오늘도\n(파도 소리)\n(guitar solo)` }));
  sung.forEach(line => expect(lyr(b)).toContain(line));
  expect(lyr(b)).toContain('[가벼운 기타 리프]');
  expect(lyr(b)).toContain('[파도 소리]');
  expect(lyr(b)).toContain('[guitar solo]');
});

test('점검3: 어긋난 종류 값은 지난 종류를 지키고, 노래 → 배경음악 → 노래로 돌아와도 가사·목소리를 잃지 않는다', async ({ page }) => {
  await setup(page);
  const song = await norm(page, SONG);
  const odd = await norm(page, withAxes(SONG, { kind: ['Song'] }), song);
  expect(odd.kind).toBe('song');
  expect(lyr(odd)).toBe(LYRICS);
  const weird = await norm(page, { axes: { kind: ['music'] } }, song);
  expect(weird.kind).toBe('song');
  expect(lyr(weird)).toBe(LYRICS);
  const bgm = await norm(page, { axes: { kind: ['bgm'] } }, song);
  expect(bgm.kind).toBe('bgm');
  expect(bgm.lyrics).toBe('');
  const back = await norm(page, { axes: { kind: ['song'] }, lyrics: '' }, bgm);
  expect(lyr(back)).toBe(LYRICS);
  expect(back.axes.vocal).toEqual(['female']);
  expect(back.slots.timbre).toBe('soft warm vocals');
});

test('점검3: 길이는 보기에 없는 초·「1:30」·「1분 30초」도 직접 길이로 받고, 최대를 넘으면 줄였다고 알린다', async ({ page }) => {
  await setup(page);
  const sec45 = await norm(page, withAxes(SONG, { length: ['45'] }));
  expect(sec45.axes.length).toEqual(['custom']);
  expect(sec45.duration).toBe(45);
  expect((await norm(page, withAxes(SONG, { length: ['custom'] }, { durationSec: '1:30' }))).duration).toBe(90);
  expect((await norm(page, withAxes(SONG, { length: ['custom'] }, { durationSec: '1분 30초' }))).duration).toBe(90);
  const big = await norm(page, withAxes(SONG, { length: ['custom'] }, { durationSec: 400 }));
  expect(big.duration).toBe(360);
  expect(big.durationNote).toContain('최대');
});

test('점검3: 듀엣 꼬리표 — 구역 앞의 [Both]는 마디로 세지 않고, 듀엣 후렴은 [Female]까지 한 후렴으로 채우고 끝을 잰다', async ({ page }) => {
  await setup(page);
  expect(await callTest(page, 'muSongBars', '[Verse 1]\n가\n나\n[Both]\n[Chorus]\n다\n라')).toEqual({ lines: 4, other: 0 });
  expect(await callTest(page, 'muFillRepeats', '[Chorus]\n[Male]\n다\n[Female]\n라\n[Verse 2]\n마\n[Chorus]'))
    .toBe('[Chorus]\n[Male]\n다\n[Female]\n라\n[Verse 2]\n마\n[Chorus]\n[Male]\n다\n[Female]\n라');
  expect(await callTest(page, 'muHookSpan', '[Verse]\n가\n[Chorus]\n[Male]\n다\n[Female]\n라\n[Verse 2]\n마', 72))
    .toEqual(await callTest(page, 'muHookSpan', '[Verse]\n가\n[Chorus]\n다\n라\n[Verse 2]\n마', 72));
  expect((await callTest(page, 'muLyricSections', '[Chorus]\n[Male]\n다\n[Female]\n라')).map(sec => [sec.tag, sec.lines.length])).toEqual([['Chorus', 2]]);
  /* 한국어 간주는 연주 부분(8마디) */
  expect(await callTest(page, 'muSongBars', '[Verse]\n가\n[간주]\n[Chorus]\n다')).toEqual({ lines: 2, other: 8 });
});

test('점검3: 가사 점검 — lalala는 추임새, 긴 대괄호 줄은 꼬리표, [1절]·[2절]도 절로 본다', async ({ page }) => {
  await setup(page);
  const brief = (lyrics, slots = {}) => ({ kind: 'song', lyrics, title: '제목', hook: '', hookAt: -1, hookLimit: 30, hookLate: false, slots: Object.assign({ lang: 'Korean lyrics' }, slots), axes: { vocal: ['female'] } });
  const fixes = lyrics => page.evaluate(([b]) => window.__muTest.muSongChecks(b).fixes, [brief(lyrics)]);
  expect(await fixes('[Verse]\n아침 햇살 lalala\n차를 마셔요 nanana mmm\n[Chorus]\n괜찮아요 오늘도\n천천히 걸어가요')).toEqual([]);
  const longTag = '[Verse 1: soft intimate female vocal with gentle piano and light strings]';
  expect(await fixes(`${longTag}\n아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요\n[Chorus]\n괜찮아요 오늘도\n천천히 걸어가요`)).toEqual([]);
  expect(await callTest(page, 'muSongBars', `${longTag}\n가\n나\n[Chorus]\n다\n라`)).toEqual({ lines: 4, other: 0 });
  const notes = lyrics => page.evaluate(([b]) => window.__muTest.muSongChecks(b).notes, [brief(lyrics)]);
  expect(await notes('[1절]\n아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요\n[후렴]\n괜찮아요 오늘도\n[2절]\n아침 햇살 창가에 앉아\n따뜻한 차 한 잔을 마셔요')).toContain('2절이 1절과 거의 같음 — 새 이야기로');   // 제안 (D10)
});

test('점검3: 스타일 값 — no rush 옆 BPM·「BPM 90」·빼는 칸의 no·항목 가운데 without·듀엣 음색·배경음악 voice·시대·빠르기 부딪힘', async ({ page }) => {
  await setup(page);
  const rush = await norm(page, withSlots(SONG, { tempo: 'unhurried, no rush 72 BPM' }));
  expect(rush.missing).not.toContain('bpm');
  expect(rush.negativeTags).not.toContain('rush');
  expect((await norm(page, withSlots(SONG, { tempo: 'steady, BPM 90' }))).missing).not.toContain('bpm');
  const ex = await norm(page, withSlots(SONG, { exclude: 'no drums, without bass', inst: 'piano without strings' }));
  expect(ex.negativeTags.split(', ')).toEqual(expect.arrayContaining(['drums', 'bass', 'strings']));
  expect(ex.negativeTags).not.toMatch(/\bno |without/);
  expect(ex.style).toContain('piano');
  expect(ex.style).not.toContain('strings');
  const duet = await norm(page, withAxes(withSlots(SONG, { timbre: 'female lead, male harmony, bright' }), { vocal: ['duet'] }));
  expect(duet.style).toContain('bright male and female duet vocals');
  expect(duet.style).not.toContain('lead');
  const bgm = await norm(page, withSlots(BGM, { use: 'background, leaves space for the voice' }));
  expect(bgm.style).not.toMatch(/\bvoice\b/);
  const check = b => callTest(page, 'muStyleCheck', b);
  expect(await check(await norm(page, withSlots(SONG, { mood: 'energetic, driving', tempo: '72 BPM' })))).toContain('템포 말과 BPM이 부딪힌다');
  expect(await check(await norm(page, withSlots(SONG, { era: '80s retro', prod: 'modern 2020s polish' })))).toContain('시대 말이 부딪힌다');
});

test('점검3: 관문 서버 오류(502)는 「모른다」로 알리고, 목록을 다시 보고, 잠깐 동안 다시 만들지 않는다', async ({ page }) => {
  const st = await setup(page, { generateCode: 502 });
  await talkUntilCard(page);
  await idle(page);
  const lists = st.lists;
  await page.click('#muGo');
  await expect(page.locator('#muChatLog')).toContainText('접수됐는지 모르겠어요');
  await expect(page.locator('#muChatLog')).not.toContainText('요청을 받지 않았어요');
  await expect.poll(() => st.lists).toBeGreaterThan(lists);
  await expect(page.locator('#muGo')).toBeDisabled();
  await expect(page.locator('#muGoNote')).toContainText('확인하는 중');
  await page.evaluate(() => { const go = document.getElementById('muGo'); go.disabled = false; go.click(); });   // 단추를 억지로 켜고 눌러도 만들지 않는다
  await expect(page.locator('#aiStatus')).toContainText('접수됐는지 아직 몰라요');
  await page.waitForTimeout(300);
  expect(st.generate).toHaveLength(1);
});

test('점검3: AI가 make 라고 해도 사용자 말에 만들라는 뜻이 없으면 만들지 않는다', async ({ page }) => {
  const MAKE = Object.assign({}, BGM_REPLY, { make: true });
  const st = await setup(page, { replies: [BGM_REPLY, MAKE, MAKE] });
  await talkUntilCard(page);
  await idle(page);
  await page.fill('#muChatInput', '템포만 봐 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.chats.length).toBe(2);
  await idle(page);
  await page.waitForTimeout(300);
  expect(st.generate).toHaveLength(0);
  expect(await chipTexts(page)).toContain('🎵 이대로 만들기');
  await page.fill('#muChatInput', '좋아 이대로 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.generate.length).toBe(1);
});

test('점검3: 로그아웃하면 기다리던 대화 요청을 끊고 「곡을 짜고 있어요」를 남기지 않는다', async ({ page }) => {
  await setup(page);
  await page.route(`${PROXY}/deepseek/**`, async route => { await new Promise(r => setTimeout(r, 8000)); await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }).catch(() => {}); });
  await page.click('#aiTabMusic');
  await page.fill('#muChatInput', '잔잔한 배경음악');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog .typing')).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 2000 });
  await expect(page.locator('#muChatLog .typing')).toHaveCount(0);
  await expect(page.locator('#muChatLog .chat-failed')).toHaveCount(0);
});

test('점검3: 만드는 중 확인이 바뀐 것 없이 돌면 대화를 다시 그리지 않는다 · 목록에 펼친 곡도 다 되면 바뀌고 내려받기는 다 된 뒤에만', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  await idle(page);
  page.on('dialog', dialog => dialog.dismiss());
  await page.click('#muGo');
  await expect.poll(() => st.tasks).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => { document.querySelector('#muChatLog .mu-card').dataset.keep = '1'; });
  const t = st.tasks;
  await expect.poll(() => st.tasks).toBeGreaterThanOrEqual(t + 3);
  expect(await page.evaluate(() => document.querySelector('#muChatLog .mu-card').dataset.keep)).toBe('1');
  const job = page.locator('#muChatLog .mu-job').first();
  await expect(job.locator('audio')).toHaveCount(2);                 // 미리 듣기는 된다
  await expect(job.locator('a', { hasText: '내려받기' })).toHaveCount(0);   // 내려받기는 다 된 뒤에
  const item = page.locator('#muList .mu-item').first();
  await item.locator('.mu-item-btn').click();
  await expect(item.locator('audio')).toHaveCount(2);
  await expect(item.locator('a', { hasText: '내려받기' })).toHaveCount(0);
  st.stage = 'done';
  await expect(job.locator('a', { hasText: '내려받기' })).toHaveCount(2);
  await expect(item.locator('a', { hasText: '내려받기' })).toHaveCount(2);   // 다시 누르지 않아도
});

test('점검3: 목록 — 불러오는 동안 「없어요」를 먼저 보이지 않고, 30개가 넘으면 알리고, 새로고침은 알림을 띄운다', async ({ page }) => {
  const st = await setup(page);
  let release;
  const wait = new Promise(r => { release = r; });
  await page.route(`${PROXY}/suno/list`, async route => { await wait; await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: Array.from({ length: 35 }, (_, i) => ({ taskId: `t-${i}`, kind: 'bgm', title: `곡 ${i}`, at: '2026-12-04T03:00:00Z' })) }) }); });
  await page.click('#aiTabMusic');
  await expect(page.locator('#muListNote')).toHaveText('목록을 불러오는 중이에요…');
  await expect(page.locator('#muEmpty')).toBeHidden();
  release();
  await expect(page.locator('#muList .mu-item')).toHaveCount(30);
  await expect(page.locator('#muListNote')).toContainText('최근 30개만 보여요 (모두 35개)');
  await page.click('#muRefresh');
  await expect(page.locator('#toastMsg')).toContainText('목록을 새로 불러왔어요');
  expect(st.generate).toHaveLength(0);
});

test('점검3: 배경음악의 영상 기획 단추는 「이 음악으로」', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  const job = await madeJob(page, st);
  await expect(job.locator('.mu-to-video').first()).toHaveText('🎞 이 음악으로 영상 기획');
});

test('점검3: 가사 점검 한 줄은 키보드(Enter)로도 펼친다', async ({ page }) => {
  await setup(page, { replies: [{ reply: '초안이에요.', suggestions: [], brief: Object.assign({}, SONG, { lyrics: BAD_LYRICS }), ready: true, make: false }] });
  await talkUntilCard(page, '할머니께 드리는 노래');
  const lint = page.locator('#muChatLog .mu-card .mu-lint');
  await expect(lint).toHaveAttribute('aria-expanded', 'false');
  await lint.focus();
  await page.keyboard.press('Enter');
  await expect(lint).toHaveClass(/open/);
  await expect(lint).toHaveAttribute('aria-expanded', 'true');
});

test('점검3 검토: 중계 서버의 504(한국어 「접수했는지 확인하지 못했어요」)도 모름으로 잠그고 목록을 다시 본다', async ({ page }) => {
  const st = await setup(page, { generateCode: 504, generateError: '수노가 접수했는지 확인하지 못했어요. 잠시 뒤 왼쪽 목록을 보세요.' });
  await talkUntilCard(page);
  await idle(page);
  const lists = st.lists;
  await page.click('#muGo');
  await expect(page.locator('#muChatLog')).toContainText('수노가 접수했는지 확인하지 못했어요');
  await expect(page.locator('#muChatLog')).not.toContainText('왼쪽');
  await expect.poll(() => st.lists).toBeGreaterThan(lists);
  await expect(page.locator('#muGo')).toBeDisabled();
});

test('점검3 검토: 「네」·「좋아요」는 만들라는 뜻 · 「템포 다시 봐 줘」·「만들기 전에」는 아니다 · 길이 「60초」는 1분 보기 · [Male & Female]은 부르는 사람', async ({ page }) => {
  await setup(page);
  for (const yes of ['네', '좋아요!', '이대로 만들어 줘', '다시 만들어 줘']) expect(await callTest(page, 'muWantsMake', yes)).toBe(true);
  for (const no of ['템포만 봐 줘', '템포 다시 봐 줘', '만들기 전에 가사 좀 봐 줘', '아직 만들지 마']) expect(await callTest(page, 'muWantsMake', no)).toBe(false);
  expect((await norm(page, withAxes(SONG, { length: ['60초'] }))).axes.length).toEqual(['60']);
  expect((await norm(page, withAxes(SONG, { length: ['custom'] }, { durationSec: '90초 정도' }))).duration).toBe(90);
  expect((await norm(page, withAxes(SONG, { kind: ['instrumental (no vocals)'] }))).kind).toBe('bgm');
  expect(await callTest(page, 'muFillRepeats', '[Chorus]\n[Male & Female]\n다\n[Female]\n라\n[Verse 2]\n마\n[Chorus]')).toContain('[Verse 2]\n마\n[Chorus]\n[Male & Female]\n다\n[Female]\n라');
});

/* 2026-12-09 실제 대화: 가사를 붙이고 "아예 새로운 기획이야"라고 했는데, 메이커에 남은 광고 기획의 배경음악을 짜고 "나레이션으로 읽나요?"라고 물었다 */
const PASTED = '더 이상 ai에 고백하지마세요\n조사 분석은 ai비서를 활용하고\n고민상담 희망나눔은 사람과 함께\n사주 타로는 ai가 아닌 상담사에게\n신점 운명은 사주천궁과 함께\n\n아예 새로운 기획이야';
const ASK = { reply: '네.', suggestions: [], brief: {}, ready: false, make: false };

test('음악 탭: 가사를 붙이고 "새 기획"이라고 하면 — 가사로 보라고 알리고, 메이커에 남은 기획·컷·길이는 보내지 않는다 · "지금 기획에 맞는"이라고 하면 다시 보낸다', async ({ page }) => {
  const st = await setup(page, { replies: [ASK] });
  await seedMaker(page);
  await page.click('#aiTabMusic');
  await say(page, st, PASTED, 1);
  const first = st.chats[0].messages.at(-1).content;
  expect(first).toContain('가사로 보이는 글 5줄을 붙였다 — kind는 song이다');
  expect(first).toContain('메이커 기획: 이 대화에는 쓰지 않는다');
  expect(first).not.toContain('메이커 기획·컷');
  expect(first).not.toContain('메이커 영상 길이');
  expect(first).not.toContain('메이커 영상 요약');
  expect(first).not.toContain('奶奶');
  await say(page, st, '여자 목소리로', 2);   // 한 번 끄면 그 대화 내내 꺼져 있다 · 가사 알림은 붙인 그 말에만
  const second = st.chats[1].messages.at(-1).content;
  expect(second).toContain('메이커 기획: 이 대화에는 쓰지 않는다');
  expect(second).not.toContain('가사로 보이는 글');
  await say(page, st, '지금 기획에 맞는 배경음악으로 해 줘', 3);
  const third = st.chats[2].messages.at(-1).content;
  expect(third).toContain('메이커 기획·컷(참고');
  expect(third).toContain('메이커 영상 길이: 15초');
  expect(third).not.toContain('이 대화에는 쓰지 않는다');
});

test('음악 탭: 보통 말에는 가사 알림이 없고 메이커 기획은 참고로 간다 · 규칙에 사용자 말·사용자 가사·아니라고 할 때가 있다', async ({ page }) => {
  const st = await setup(page, { replies: [ASK] });
  await seedMaker(page);
  await page.click('#aiTabMusic');
  await say(page, st, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  const ctx = st.chats[0].messages.at(-1).content;
  expect(ctx).not.toContain('가사로 보이는 글');
  expect(ctx).toContain('메이커 기획·컷(참고 — 사용자 말이 이와 다른 이야기면 사용자 말을 따른다)');
  const system = st.chats[0].messages[0].content;
  expect(system).toContain('[사용자 말이 먼저]');
  expect(system).toContain('[사용자 가사]');
  expect(system).toContain('[아니라고 할 때]');
  expect(await page.evaluate(() => [
    window.__muTest.muPastedLyricLines('[Verse]\n아침 햇살\n[Chorus]\n괜찮아요'),
    window.__muTest.muPastedLyricLines('잔잔한 배경음악'),
    window.__muTest.muPastedLyricLines('첫째, 이 영상은 할머니가 아침에 일어나서 혼자 밥을 먹는 장면으로 시작하는 삼십 초짜리 광고입니다.\n둘째, 음악은 처음부터 끝까지 잔잔하게 깔리다가 마지막 장면에서만 살짝 밝아지면 좋겠습니다.\n셋째, 목소리는 넣지 말아 주세요. 나레이션이 따로 들어갈 예정이라 겹치면 안 됩니다.\n넷째, 길이는 영상보다 조금 길게 부탁드립니다. 편집할 때 잘라서 쓸 생각입니다.')
  ])).toEqual([4, 0, 0]);
});

/* ✂ 끝부분만 다시 만들기 (2026-12-11 팀 제보: 「마지막만 고치려는데 통째로 새 노래가 나온다」) */
test('음악 탭: 「끝부분만 다시 만들기」는 고른 초 뒤만 새로 부탁하고(/suno/extend), 통째로 새로 만들지 않는다', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const st = await setup(page, { replies: [
    { reply: '가사를 써 봤어요.', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '네, 이대로 만들게요.', suggestions: [], brief: SONG, ready: true, make: true }
  ] });
  await talkUntilCard(page, '할머니께 드리는 따뜻한 노래 만들어 줘');
  await page.fill('#muChatInput', '좋아요, 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.generate.length).toBe(1);
  const job = page.locator('#muChatLog .mu-job').first();
  await expect(job.locator('.mu-redo-open')).toHaveCount(0);          // 다 만들어지기 전에는 없다
  st.stage = 'done';
  await expect(job).toContainText('음악이 나왔어요');
  const track = job.locator('.mu-track').first();
  const open = track.locator('.mu-redo-open');
  await expect(open).toHaveText('✂ 끝부분만 다시 만들기');
  await expect(track.locator('.mu-redo')).toBeHidden();
  await open.click();
  await expect(track.locator('.mu-redo')).toBeVisible();
  await expect(track.locator('.mu-redo')).toContainText('이 곡은 1분 35초예요');
  await expect(track.locator('.mu-redo-at')).toHaveAttribute('max', '94');

  /* 초·가사가 없거나 곡 길이를 넘으면 보내지 않는다 */
  await track.locator('.mu-redo-go').click();
  await track.locator('.mu-redo-at').fill('200');
  await track.locator('.mu-redo-go').click();
  await track.locator('.mu-redo-at').fill('70');
  await track.locator('.mu-redo-go').click();                         // 노래인데 새 가사가 없다
  await page.waitForTimeout(200);
  expect(st.extend).toHaveLength(0);

  /* 「지금 듣는 곳」: 재생기가 멈춘 초가 들어간다 */
  await track.locator('audio').evaluate(node => Object.defineProperty(node, 'currentTime', { value: 61.7, configurable: true }));
  await track.locator('.mu-redo-here').click();
  await expect(track.locator('.mu-redo-at')).toHaveValue('61');

  await track.locator('.mu-redo-lyrics').fill('[Outro]\n천천히 함께 걸어요');
  await track.locator('.mu-redo-go').click();
  await expect.poll(() => st.extend.length).toBe(1);
  /* 원래 곡 번호·고른 초·새 끝부분 가사만 — 스타일·목소리·모델은 원래 곡의 것 */
  expect(st.extend[0]).toEqual({ taskId: 'task-1', audioId: 'task-1-t1', continueAt: 61, title: '노을 산책 1', style: SONG_STYLE, lyrics: '[Outro]\n천천히 함께 걸어요', vocalGender: 'f', model: 'V6_1' });
  expect(st.generate).toHaveLength(1);                                // 통째로 새로 만들지 않았다
  await expect(page.locator('#aiStatus')).toContainText('끝부분을 다시 만들기 시작했어요');
  await expect(page.locator('#aiStatus')).toContainText('오늘 팀 5/20');

  /* 새 곡은 대화에 따로 나온다 — 「같은 설정으로 다시」·고칠 점 칩은 없다 (누르면 통째로 새 곡이 되니까) */
  const redo = page.locator('#muChatLog .mu-job[data-task="redo-1"]');
  await expect(redo).toContainText('61초부터 다시');
  await expect(redo).toContainText('음악이 나왔어요');
  await expect(redo.locator('audio').first()).toHaveAttribute('src', 'https://cdn.suno.example/redo-1-1.mp3');
  await expect(redo.locator('.ai-chip')).toHaveCount(0);
  await expect(job.locator('.ai-chip', { hasText: '다시 만들기' })).toBeVisible();   // 원래 곡의 칩은 그대로
  await expect(job.locator('.mu-track').first().locator('.mu-redo')).toBeHidden();  // 보낸 칸은 닫히고 비워진다

  /* 이어 만든 곡을 또 이어 만들어도 모델을 잊지 않는다 (a+b)+c */
  const again = redo.locator('.mu-track').first();
  await again.locator('.mu-redo-open').click();
  await again.locator('.mu-redo-at').fill('80');
  await again.locator('.mu-redo-lyrics').fill('[Outro]\n또 만나요');
  await again.locator('.mu-redo-go').click();
  await expect.poll(() => st.extend.length).toBe(2);
  expect(st.extend[1]).toMatchObject({ taskId: 'redo-1', continueAt: 80, model: 'V6_1' });
  expect(errors).toEqual([]);
});

test('음악 탭: 끝부분 다시 만들기 — 배경음악은 가사 없이 보내고, 서버가 옛 판이면 까닭을 말한다', async ({ page }) => {
  const st = await setup(page, { extendCode: 404 });
  await talkUntilCard(page);
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(1);
  st.stage = 'done';
  const job = page.locator('#muChatLog .mu-job').first();
  await expect(job).toContainText('음악이 나왔어요');
  const track = job.locator('.mu-track').nth(1);
  await track.locator('.mu-redo-open').click();
  await expect(track.locator('.mu-redo-lyrics')).toHaveCount(0);      // 배경음악에는 가사 칸이 없다
  await track.locator('.mu-redo-at').fill('80');
  await track.locator('.mu-redo-go').click();
  await expect.poll(() => st.extend.length).toBe(1);
  expect(st.extend[0]).toEqual({ taskId: 'task-1', audioId: 'task-1-t2', continueAt: 80, title: '노을 산책 2', style: BGM_STYLE, negativeTags: 'vocals, humming', model: 'V6_1' });
  await expect(page.locator('#muChatLog')).toContainText('서버를 새 판으로 올리면 돼요');
  await expect(page.locator('#muChatLog .mu-job')).toHaveCount(1);    // 새 곡 말풍선은 생기지 않는다
  await expect(track.locator('.mu-redo-at')).toHaveValue('80');       // 쓰던 값은 남는다
});

/* ✏ 가사만 바꾸기 (2026-12-12 사용자: 「노래는 그대로 쓰고 가사를 바꾸고 싶다」) */
test('음악 탭: 「가사만 바꾸기」 — 한 구간은 고친 줄과 구간만, 곡 전체는 새 가사 전체를 보낸다 (/suno/relyric)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const st = await setup(page, { replies: [
    { reply: '가사를 써 봤어요.', suggestions: [], brief: SONG, ready: true, make: false },
    { reply: '네, 이대로 만들게요.', suggestions: [], brief: SONG, ready: true, make: true }
  ] });
  await talkUntilCard(page, '할머니께 드리는 따뜻한 노래 만들어 줘');
  await page.fill('#muChatInput', '좋아요, 만들어 줘');
  await page.locator('#muChatInput').press('Enter');
  await expect.poll(() => st.generate.length).toBe(1);
  st.stage = 'done';
  const job = page.locator('#muChatLog .mu-job').first();
  await expect(job).toContainText('음악이 나왔어요');
  const track = job.locator('.mu-track').first();
  await track.locator('.mu-lyric-open').click();
  const box = track.locator('.mu-lyric');
  await expect(box).toBeVisible();
  const text = box.locator('.mu-lyric-text');
  await expect(text).toHaveValue(LYRICS);                              // 원래 가사가 채워져 있다 ([End] 는 뺀다)
  await expect(box.locator('input[value="section"]')).toBeChecked();
  await expect(box.locator('.mu-lyric-note')).toContainText('10초 이상, 47초까지');   // 1분 35초 곡의 절반

  /* 그대로 · 구간 없음 · 10초 미만 · 절반 초과는 보내지 않는다 */
  await box.locator('.mu-lyric-go').click();
  const lines = LYRICS.split('\n');
  const edited = lines.slice(0, -1).concat('천천히 같이 걸어가요').join('\n');   // 마지막 줄만 고친다
  await text.fill(edited);
  await box.locator('.mu-lyric-go').click();
  await box.locator('.mu-lyric-start').fill('60');
  await box.locator('.mu-lyric-end').fill('65');
  await box.locator('.mu-lyric-go').click();
  await box.locator('.mu-lyric-start').fill('10');
  await box.locator('.mu-lyric-end').fill('90');
  await box.locator('.mu-lyric-go').click();
  await page.waitForTimeout(200);
  expect(st.relyric).toHaveLength(0);

  await box.locator('.mu-lyric-start').fill('70');
  await box.locator('.mu-lyric-end').fill('90');
  await box.locator('.mu-lyric-go').click();
  await expect.poll(() => st.relyric.length).toBe(1);
  expect(st.relyric[0]).toEqual({ mode: 'section', start: 70, end: 90, lyrics: '천천히 같이 걸어가요', fullLyrics: edited, taskId: 'task-1', audioId: 'task-1-t1', title: '노을 산책 1', style: SONG_STYLE });
  expect(st.generate).toHaveLength(1);
  expect(st.extend).toHaveLength(0);
  await expect(page.locator('#aiStatus')).toContainText('가사를 바꿔 다시 부르기 시작했어요');
  const made = page.locator('#muChatLog .mu-job[data-task="lyric-1"]');
  await expect(made).toContainText('70~90초 가사 바꿈');
  await expect(made.locator('.ai-chip')).toHaveCount(0);

  /* 곡 전체: 구간 칸이 사라지고, 새 가사 전체·모델·목소리를 보낸다 */
  const track2 = job.locator('.mu-track').nth(1);
  await track2.locator('.mu-lyric-open').click();
  const box2 = track2.locator('.mu-lyric');
  await box2.locator('input[value="whole"]').check();
  await expect(box2.locator('.mu-lyric-range')).toBeHidden();
  await expect(box2.locator('.mu-lyric-note')).toContainText('조금 달라질 수 있어요');
  await box2.locator('.mu-lyric-text').fill('[Verse]\n새 가사 첫 줄\n새 가사 둘째 줄');
  await box2.locator('.mu-lyric-go').click();
  await expect.poll(() => st.relyric.length).toBe(2);
  expect(st.relyric[1]).toEqual({ mode: 'whole', lyrics: '[Verse]\n새 가사 첫 줄\n새 가사 둘째 줄', taskId: 'task-1', audioId: 'task-1-t2', title: '노을 산책 2', style: SONG_STYLE, vocalGender: 'f' });
  await expect(page.locator('#muChatLog .mu-job[data-task="lyric-2"]')).toContainText('가사 바꿔 다시 부름');
  expect(errors).toEqual([]);
});

test('음악 탭: 「가사만 바꾸기」는 배경음악에는 없다', async ({ page }) => {
  const st = await setup(page);
  await talkUntilCard(page);
  await page.locator('#muChatSuggest .ai-chip', { hasText: '🎵 이대로 만들기' }).click();
  await expect.poll(() => st.generate.length).toBe(1);
  st.stage = 'done';
  const job = page.locator('#muChatLog .mu-job').first();
  await expect(job).toContainText('음악이 나왔어요');
  await expect(job.locator('.mu-redo-open')).toHaveCount(2);
  await expect(job.locator('.mu-lyric-open')).toHaveCount(0);
});

/* 📁 밖에서 만든 노래 올리기 (2026-12-12 사용자: 「밖에서 만든 노래 파일도 되게 해줘」) */
function silentWav(seconds) {   // 8kHz · 8비트 · 모노 무음
  const rate = 8000, n = rate * seconds, buf = Buffer.alloc(44 + n, 128);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34); buf.write('data', 36); buf.writeUInt32LE(n, 40);
  return buf;
}
test('음악 탭: 밖에서 만든 노래 파일을 올려 끝부분 다시 만들기·가사 바꾸기를 쓴다 (누를 때 한 번만 올린다)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const st = await setup(page);
  await page.click('#aiTabMusic');
  await expect(page.locator('#muUpPick')).toBeVisible();
  await page.setInputFiles('#muUpFile', { name: '우리 노래.wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  const card = page.locator('#muUpList .mu-up-item');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.mu-track-top')).toContainText('우리 노래');
  await expect(card.locator('.mu-track-top')).toContainText('1분');
  expect(st.uploads).toHaveLength(0);                                  // 고르기만 해서는 올리지 않는다

  /* 끝부분 다시 만들기: 파일을 올리고, 곡 번호 대신 올린 주소·서명·종류를 보낸다 */
  await card.locator('.mu-up-style').fill('Korean ballad, piano');
  await card.locator('.mu-redo-open').click();
  await card.locator('.mu-redo-at').fill('40');
  await card.locator('.mu-redo-lyrics').fill('[Outro]\n새 끝 가사');
  await card.locator('.mu-redo-go').click();
  await expect.poll(() => st.extend.length).toBe(1);
  expect(st.uploads).toEqual([{ name: '우리 노래.wav', type: 'audio/wav', size: 44 + 8000 * 60 }]);
  expect(st.extend[0]).toEqual({ continueAt: 40, title: '우리 노래', style: 'Korean ballad, piano', lyrics: '[Outro]\n새 끝 가사', kind: 'song', uploadUrl: 'https://tempfile.suno.example/maker/up-1.wav', uploadSig: 'a'.repeat(32) });
  await expect(page.locator('#muChatLog .mu-job[data-task="redo-1"]')).toContainText('40초부터 다시');

  /* 가사 바꾸기 — 구간: 원래 가사를 모르니 구간 가사와 전체 가사를 따로 받는다. 같은 파일은 다시 올리지 않는다 */
  await card.locator('.mu-lyric-open').click();
  const box = card.locator('.mu-lyric');
  await expect(box.locator('input[value="whole"]')).toBeChecked();
  await expect(box.locator('.mu-lyric-part')).toBeHidden();
  await box.locator('input[value="section"]').check();
  await expect(box.locator('.mu-lyric-part')).toBeVisible();
  await box.locator('.mu-lyric-start').fill('10');
  await box.locator('.mu-lyric-end').fill('30');
  await box.locator('.mu-lyric-part').fill('구간 새 가사');
  await box.locator('.mu-lyric-text').fill('[Verse]\n첫 줄\n구간 새 가사');
  await box.locator('.mu-lyric-go').click();
  await expect.poll(() => st.relyric.length).toBe(1);
  expect(st.relyric[0]).toEqual({ mode: 'section', start: 10, end: 30, lyrics: '구간 새 가사', fullLyrics: '[Verse]\n첫 줄\n구간 새 가사', title: '우리 노래', style: 'Korean ballad, piano', uploadUrl: 'https://tempfile.suno.example/maker/up-1.wav', uploadSig: 'a'.repeat(32) });
  expect(st.uploads).toHaveLength(1);

  /* 배경음악으로 바꾸면 가사 바꾸기는 사라지고, 빼면 카드가 없어진다 */
  await card.locator('input[value="bgm"]').check();
  await expect(card.locator('.mu-lyric-open')).toHaveCount(0);
  await expect(card.locator('.mu-redo-open')).toHaveCount(1);
  await card.locator('.mu-up-drop').click();
  await expect(page.locator('#muUpList .mu-up-item')).toHaveCount(0);

  /* 소리 파일이 아니면 받지 않는다 */
  await page.setInputFiles('#muUpFile', { name: '사진.png', mimeType: 'image/png', buffer: Buffer.from('x') });
  await expect(page.locator('#muUpList .mu-up-item')).toHaveCount(0);
  expect(errors).toEqual([]);
});

/* 2026-12-12 독립 검토에서 나온 결함: 올리기 실패를 「접수됐을지 몰라요」로 막던 것 · 받지 않은 올린 주소를 계속 다시 쓰던 것 · 낯선 형식 이름 */
test('음악 탭: 노래 파일 올리기가 실패하면 바로 다시 누를 수 있고, 서버가 받지 않은 올린 주소는 새로 올린다', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const st = await setup(page);
  await page.click('#aiTabMusic');
  await page.setInputFiles('#muUpFile', { name: '옛 노래.aac', mimeType: 'audio/x-aac', buffer: silentWav(60) });
  const card = page.locator('#muUpList .mu-up-item');
  await expect(card.locator('.mu-track-top')).toContainText('1분');
  await card.locator('input[value="bgm"]').check();
  await card.locator('.mu-redo-open').click();
  await card.locator('.mu-redo-at').fill('30');

  /* 올리기가 502 로 실패: 수노에는 아무것도 가지 않았다고 말하고, 음악 요청을 막지 않는다 */
  st.uploadCode = 502;
  await card.locator('.mu-redo-go').click();
  await expect(page.locator('#muChatLog')).toContainText('노래 파일을 올리지 못했어요');
  await expect(page.locator('#muChatLog')).toContainText('아무것도 보내지 않았어요');
  expect(st.extend).toHaveLength(0);
  expect(st.uploads[0].type).toBe('audio/aac');                        // 낯선 이름(audio/x-aac)은 확장자로 고쳐 보낸다

  /* 바로 다시: 이번에는 올라가지만 서버가 올린 주소를 받지 않는다(400) → 다음에는 새로 올린다 */
  st.uploadCode = 200; st.extendCode = 400;
  await card.locator('.mu-redo-go').click();
  await expect.poll(() => st.uploads.length).toBe(2);
  await expect(page.locator('#muChatLog')).toContainText('extend 400');
  st.extendCode = 200;
  await card.locator('.mu-redo-go').click();
  await expect.poll(() => st.uploads.length).toBe(3);
  await expect.poll(() => st.extend.length).toBe(2);                   // 가짜 서버는 거절한 요청도 적어 둔다
  expect(st.extend[0].uploadUrl).toBe('https://tempfile.suno.example/maker/up-2.wav');
  expect(st.extend[1].uploadUrl).toBe('https://tempfile.suno.example/maker/up-3.wav');
  expect(errors).toEqual([]);
});

test('음악 탭: 올린 노래의 칸에 글을 치는 중에 목록이 다시 그려져도 커서를 잃지 않는다', async ({ page }) => {
  await setup(page);
  await page.click('#aiTabMusic');
  await page.setInputFiles('#muUpFile', { name: '하나.wav', mimeType: 'audio/wav', buffer: silentWav(30) });
  const first = page.locator('#muUpList .mu-up-item').first();
  await expect(first.locator('.mu-track-top')).toContainText('30초');
  await first.locator('.mu-up-style').click();
  await page.keyboard.type('Korean ballad');
  await page.setInputFiles('#muUpFile', { name: '둘.wav', mimeType: 'audio/wav', buffer: silentWav(20) });   // 둘째 파일이 길이를 읽으며 목록을 다시 그린다
  await expect(page.locator('#muUpList .mu-up-item').nth(1).locator('.mu-track-top')).toContainText('20초');
  await page.keyboard.type(', piano');
  await expect(page.locator('#muUpList .mu-up-item').first().locator('.mu-up-style')).toHaveValue('Korean ballad, piano');
});

/* 2026-12-18 실제 대화: 자기 노래를 붙이고 "이 노래 듣고 기획해 줘"라고 했는데 비슷한 새 노래를 지었고, "그대로 쓸 수 없냐"에는 안 된다고 답했다.
   있는 곡(올린 파일 · 왼쪽 목록)은 새로 짓지 않고 그 곡의 영상 기획 화면을 연다 */
test('음악 탭: 올린 노래에도 「🎞 이 노래로 영상 기획」이 있고, 누르면 그 노래 그대로 영상 기획 화면이 열린다', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await setup(page);
  await page.click('#aiTabMusic');
  await page.setInputFiles('#muUpFile', { name: '우리 노래.wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  const plan = page.locator('#muUpList .mu-up-item .mu-to-video');
  await expect(plan).toHaveText('🎞 이 노래로 영상 기획');
  await plan.click();
  await expect(page.locator('#aiPanelMusic')).toHaveAttribute('data-view', 'video');
  await expect(page.locator('#mvTitle')).toContainText('우리 노래');
  expect(await page.evaluate(() => [window.SeedanceOwnSongs.size, /^blob:/.test(document.getElementById('mvAudio').src)])).toEqual([1, true]);
  expect(errors).toEqual([]);
});

test('음악 탭: 있는 곡을 그대로 쓰겠다고 하면 새 음악을 짓지 않고 그 곡의 영상 기획을 연다 · 목록에 없는 이름이면 열지 않고 알린다', async ({ page }) => {
  const st = await setup(page, { replies: [
    { reply: '올려 주신 「우리 노래」 그대로 영상 기획 화면을 열게요.', suggestions: [], useSong: '「우리 노래.wav」', brief: BGM },
    { reply: '그 곡으로 열게요.', suggestions: [], useSong: '없는 노래' }
  ] });
  await page.click('#aiTabMusic');
  await page.setInputFiles('#muUpFile', { name: '우리 노래.wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  await expect(page.locator('#muUpList .mu-to-video')).toHaveCount(1);
  await say(page, st, '올린 노래 그대로 영상 기획해 줘', 1);
  const sent = st.chats[0].messages.map(m => String(m.content)).join('\n');
  expect(sent).toContain('[있는 곡 그대로 쓰기]');
  expect(sent).toContain('그대로 쓸 수 있는 곡(「만든 음악」 목록 · 올린 파일): 「우리 노래 (올린 파일)」');
  await expect(page.locator('#aiPanelMusic')).toHaveAttribute('data-view', 'video');
  await expect(page.locator('#mvTitle')).toContainText('우리 노래');
  await expect(page.locator('#muChatLog .mu-card')).toHaveCount(0);   // 새 음악 카드를 만들지 않았다
  expect(st.generate).toHaveLength(0);

  await page.click('#mvBack');
  await say(page, st, '아까 그 노래로', 2);
  await expect(page.locator('#muChatLog')).toContainText('그 곡을 목록에서 찾지 못했어요');
  expect(await page.locator('#aiPanelMusic').getAttribute('data-view')).toBeNull();
});

test('음악 탭: 이름이 같은 곡은 (2)로 갈라 보이고, 어느 것인지 모르면 열지 않으며, 올린 곡을 빼면 그 곡만 빠진다', async ({ page }) => {
  const st = await setup(page, { replies: [{ reply: '그 곡으로 열게요.', suggestions: [], useSong: '우리 노래' }, { reply: '열게요.', suggestions: [], useSong: '우리 노래 (올린 파일)' }] });
  await page.click('#aiTabMusic');
  await page.setInputFiles('#muUpFile', { name: '우리 노래.wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  await expect(page.locator('#muUpList .mu-to-video')).toHaveCount(1);
  await page.setInputFiles('#muUpFile', { name: '우리 노래.wav', mimeType: 'audio/wav', buffer: silentWav(30) });
  await expect(page.locator('#muUpList .mu-to-video')).toHaveCount(2);
  const line = n => st.chats[n].messages.map(m => String(m.content)).join('\n').split('\n').find(row => row.startsWith('그대로 쓸 수 있는 곡'));
  await say(page, st, '우리 노래로 영상 기획', 1);
  expect(line(0)).toContain('「우리 노래 (올린 파일)」, 「우리 노래 (올린 파일) (2)」');
  await expect(page.locator('#muChatLog')).toContainText('그 곡을 목록에서 찾지 못했어요');   // 둘 중 어느 것인지 모른다
  expect(await page.locator('#aiPanelMusic').getAttribute('data-view')).toBeNull();
  await page.locator('#muUpList .mu-up-drop').first().click();
  await expect(page.locator('#muUpList .mu-to-video')).toHaveCount(1);
  expect(await page.evaluate(() => window.SeedanceOwnSongs.size)).toBe(1);
  await say(page, st, '남은 그 노래로', 2);
  expect(line(1)).toContain('): 「우리 노래 (올린 파일)」');
  expect(line(1)).not.toContain('(2)');
  await expect(page.locator('#aiPanelMusic')).toHaveAttribute('data-view', 'video');
});

/* 2026-12-18 점검: 올린 노래 다시 잇기 · 기획용 크기 · 만들기 말 */
test('음악 탭: 같은 노래를 다시 올리면(수정 시각이 달라도, 이름 뒤 (1)이 붙어도) 같은 곡 번호라 기획과 이어진다', async ({ page }) => {
  await setup(page);
  await page.click('#aiTabMusic');
  const key = () => page.evaluate(() => Array.from(window.SeedanceOwnSongs.keys()).join(','));
  await page.setInputFiles('#muUpFile', { name: '우리 노래.wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  await expect(page.locator('#muUpList .mu-up-item')).toHaveCount(1);
  const first = await key();
  await page.locator('#muUpList .mu-up-drop').first().click();
  await expect(page.locator('#muUpList .mu-up-item')).toHaveCount(0);
  await page.waitForTimeout(30);
  await page.setInputFiles('#muUpFile', { name: '우리 노래 (1).wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  await expect(page.locator('#muUpList .mu-up-item')).toHaveCount(1);
  expect(await key()).toBe(first);
});

test('음악 탭: 25MB가 넘는 노래도 영상 기획에는 쓴다 (수노로 보내는 단추만 없다) · 80MB가 넘으면 알린다', async ({ page }) => {
  await setup(page);
  await page.click('#aiTabMusic');
  /* 26MB · 약 68초 (96kHz 스테레오 16비트) — 큰 파일을 시험 도구로 보내지 않고 페이지 안에서 만든다 */
  await page.evaluate(() => {
    const n = 26 * 1024 * 1024, bytes = new Uint8Array(44 + n), v = new DataView(bytes.buffer);
    const put = (at, text) => { for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i); };
    put(0, 'RIFF'); v.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, 96000, true); v.setUint32(28, 384000, true);
    v.setUint16(32, 4, true); v.setUint16(34, 16, true); put(36, 'data'); v.setUint32(40, n, true);
    const box = new DataTransfer();
    box.items.add(new File([bytes], '큰 노래.wav', { type: 'audio/wav' }));
    const input = document.getElementById('muUpFile');
    input.files = box.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const card = page.locator('#muUpList .mu-up-item');
  await expect(card.locator('.mu-to-video')).toHaveCount(1);
  await expect(card).toContainText('25MB가 넘는 파일은 수노가 받지 않아요');
  await expect(card).toContainText('영상 기획에는 쓸 수 있어요');
  await card.locator('.mu-to-video').click();
  await expect(page.locator('#aiPanelMusic')).toHaveAttribute('data-view', 'video');
  await expect(page.locator('#mvTitle')).toContainText('큰 노래');
});

test('음악 탭: 영상을 만들자는 말·올린 곡을 쓰자는 말은 음악 만들기 말이 아니다 — AI 가 make 라고 해도 수노로 보내지 않는다', async ({ page }) => {
  const st = await setup(page, { replies: [
    { reply: '초안이에요.', suggestions: [], brief: BGM, ready: true, make: false },
    { reply: '만들게요.', suggestions: [], brief: BGM, ready: true, make: true }
  ] });
  await page.click('#aiTabMusic');
  const words = await page.evaluate(() => ['올린 노래 그대로 영상 만들어 줘', '이 곡으로 영상 기획 진행해 줘', '왼쪽 노래 그대로 가자', '뮤비 만들어 줘', '첨부한 파일 그대로 진행',
    '이 노래로 영상 진행해 줘', '이 노래로 영상으로 만들어 줘', '업로드한 노래 그대로 가자', '올린 wav 그대로 진행', '올린걸로 진행', 'MV 만들어 줘', '이 곡 그대로 쓸게요 진행해',
    '영상에 쓸 음악 이대로 만들어 줘', '이대로 만들어 줘', '그대로 진행해', '유튜브 영상 만들 때 깔 배경음악 이대로 만들어 줘', '영상 제작용 bgm 이대로 만들어 줘', '뮤비 느낌 노래로 이대로 만들어 줘', '올린 노래 느낌으로 새 곡 만들어 줘', '목록에 있는 노래랑 비슷하게 새로 만들어 줘', '왼쪽 곡이랑 다르게 다시 만들어 줘'].map(text => window.__muTest.muWantsMake(text)));
  expect(words).toEqual([false, false, false, false, false, false, false, false, false, false, false, false, true, true, true, true, true, true, true, true, true]);
  page.on('dialog', dialog => dialog.accept());
  await say(page, st, '할머니 영상에 쓸 잔잔한 배경음악', 1);
  await say(page, st, '올린 노래 그대로 영상 만들어 줘', 2);
  await expect(page.locator('#muChatLog')).toContainText('새 음악은 아직 만들지 않았어요');
  expect(st.generate).toHaveLength(0);
});

test('음악 탭: 이름과 크기가 같은 다른 노래를 올려도 먼저 올린 곡의 파일을 바꿔치지 않고 알린다', async ({ page }) => {
  await setup(page);
  await page.click('#aiTabMusic');
  await page.setInputFiles('#muUpFile', { name: '우리 노래.wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  await expect(page.locator('#muUpList .mu-up-item')).toHaveCount(1);
  const first = await page.evaluate(() => Array.from(window.SeedanceOwnSongs.values())[0].lastModified);
  await page.waitForTimeout(30);
  await page.setInputFiles('#muUpFile', { name: '우리 노래 (1).wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  await expect(page.locator('#toastMsg')).toContainText('이미 올린 노래 칸에 있어요');
  await expect(page.locator('#muUpList .mu-up-item')).toHaveCount(1);
  expect(await page.evaluate(() => Array.from(window.SeedanceOwnSongs.values())[0].lastModified)).toBe(first);
});

/* 2026-12-18 점검: 📎 로 붙인 노래는 파일 읽기(SeedanceMedia)가 없거나 실패해도 올린 노래 칸에 들어간다 (기능끼리 격리) */
test('음악 탭: 파일 읽기가 고장 나도 📎 로 붙인 노래는 「올린 노래」 칸에 들어가 영상 기획에 쓸 수 있다', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await setup(page);
  await page.click('#aiTabMusic');
  const items = page.locator('#muUpList .mu-up-item');
  /* ① 파일 읽기 조각이 아예 없을 때 */
  await page.evaluate(() => { window.__media = window.SeedanceMedia; window.SeedanceMedia = undefined; });
  await page.setInputFiles('#muFile', { name: '붙인 노래.wav', mimeType: 'audio/wav', buffer: silentWav(60) });
  await expect(items).toHaveCount(1);
  await expect(items.first().locator('.mu-to-video')).toHaveCount(1);
  await expect(page.locator('#aiStatus')).toContainText('올린 노래 칸');
  /* ② 있지만 읽다가 실패할 때 */
  await page.evaluate(() => { window.SeedanceMedia = Object.assign({}, window.__media, { attach: async () => { throw new Error('읽기 실패'); } }); });
  await page.setInputFiles('#muFile', { name: '둘째 노래.wav', mimeType: 'audio/wav', buffer: silentWav(30) });
  await expect(items).toHaveCount(2);
  await expect(page.locator('#aiStatus')).toContainText('읽지 못했어요');
  await page.evaluate(() => { window.SeedanceMedia = window.__media; });
  await items.nth(1).locator('.mu-to-video').click();
  await expect(page.locator('#aiPanelMusic')).toHaveAttribute('data-view', 'video');
  expect(errors).toEqual([]);
});
