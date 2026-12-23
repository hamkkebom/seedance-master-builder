import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, openMaker, passGate, MAKER_FILE, chooseSeedance, chooseChineseHappyWan, writeStoryBeforeMake } from './helpers.js';

test.beforeEach(({ page }) => writeStoryBeforeMake(page));   // 빈 양식으로는 만들 수 없다

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 🎵 노래 영상 (2026-12-04~05 사용자 결정): 노래를 먼저 완성하고, 기획에서 길이를 정하고, 30초씩 편으로 나눠 만든다.
   「🎬 마무리」 한 번에 모든 편의 프롬프트, 「🎞 만들기」 한 번에 모든 편 — 편마다 노래 구간(WAV)을 잘라 붙인다 (팀 영상 서버만).
   진짜 서버·DeepSeek·Higgsfield는 부르지 않는다 (가짜 응답) */
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const SONG_URL = 'https://cdn.suno.example/song-1.wav';

/* 1초마다 소리 크기가 0.01씩 커지는 노래 (n초 = n/100) — 자른 구간이 노래의 몇 초인지 소리 크기로 알 수 있다 */
function makeWav(seconds, rate = 8000) {
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.floor(i / rate) / 100 * 32767), 44 + i * 2);
  return buf;
}
/* 메이커가 보낸 WAV data URL 을 읽는다 */
function readWav(dataUrl) {
  expect(dataUrl).toMatch(/^data:audio\/wav;base64,/);
  const buf = Buffer.from(dataUrl.replace(/^data:audio\/wav;base64,/, ''), 'base64');
  const channels = buf.readUInt16LE(22), rate = buf.readUInt32LE(24), bytes = buf.readUInt32LE(40);
  return {
    head: `${buf.toString('ascii', 0, 4)}/${buf.toString('ascii', 8, 12)}/${buf.toString('ascii', 12, 16)}/${buf.toString('ascii', 36, 40)}`,
    channels, rate, bits: buf.readUInt16LE(34), seconds: bytes / (rate * channels * 2), size: buf.length,
    at: sec => buf.readInt16LE(44 + Math.floor(sec * rate) * channels * 2) / 32767
  };
}
const near = (value, target) => expect(Math.abs(value - target)).toBeLessThan(0.01);

/* ---------- 편 나누기 · 프롬프트 (메이커 안쪽 함수) ---------- */

test('30초가 넘는 길이는 30초씩 편으로 나누고, 끝 편이 10초보다 짧으면 앞 편을 줄여 10초로 한다', async ({ page }) => {
  await openMaker(page);
  const got = await page.evaluate(() => Object.fromEntries([45, 60, 65, 31, 30, 120].map(total => [total, splitVideoParts(total).map(part => [part.start, part.seconds, part.cuts])])));
  expect(got[45]).toEqual([[0, 30, 6], [30, 15, 4]]);
  expect(got[60]).toEqual([[0, 30, 6], [30, 30, 6]]);
  expect(got[65]).toEqual([[0, 30, 6], [30, 25, 6], [55, 10, 3]]);
  expect(got[31]).toEqual([[0, 21, 5], [21, 10, 3]]);
  expect(got[30]).toEqual([[0, 30, 6]]);
  expect(got[120].map(part => part[1])).toEqual([30, 30, 30, 30]);   // 2분 = 4편
  /* 구성 AI 는 길이 축 키만 고를 수 있다 — 같은 초가 없으면 단계 수가 같은 키 */
  const keys = await page.evaluate(() => [30, 25, 15, 12, 10].map(durationKeyForSeconds));
  expect(keys).toEqual(['30s', '30s', '15s', '10s', '10s']);
  /* 노래 영상(음악 탭)은 45초씩 (2026-12-08 사용자 결정). 30초 넘는 편은 5초에 1컷 (45초=9컷) */
  const mv = await page.evaluate(() => Object.fromEntries([45, 60, 90, 100, 50, 40].map(total => [total, splitVideoParts(total, null, MV_PART_MAX).map(part => [part.start, part.seconds, part.cuts])])));
  expect(mv[45]).toEqual([[0, 45, 9]]);
  expect(mv[60]).toEqual([[0, 45, 9], [45, 15, 4]]);
  expect(mv[90]).toEqual([[0, 45, 9], [45, 45, 9]]);
  expect(mv[100]).toEqual([[0, 45, 9], [45, 45, 9], [90, 10, 3]]);
  expect(mv[50]).toEqual([[0, 40, 8], [40, 10, 3]]);
  expect(mv[40]).toEqual([[0, 40, 8]]);
  expect(await page.evaluate(() => [31, 33, 35, 38, 40, 43, 45].map(stageCountForSeconds))).toEqual([6, 7, 7, 8, 8, 9, 9]);
  /* 긴 편의 길이 키 — 단계 수가 같은 키 (구성 AI 는 그 편에서만 받는다) */
  expect(await page.evaluate(() => [45, 43, 40, 38, 35, 33].map(durationKeyForSeconds))).toEqual(['45s', '45s', '40s', '40s', '35s', '35s']);
  expect(await page.evaluate(() => allowedOptionsForTask(AXES.find(a => a.id === 'duration'), 't2v').map(o => o.k))).not.toContain('45s');
  /* 대화가 노래 영상일 때만 45초 (다른 탭의 긴 기획은 30초씩) */
  expect(await page.evaluate(() => videoPartMax())).toBe(30);
});

test('기획 카드: 30초가 넘으면 total(전체 초)로 받고 길이 축은 비운다. 노래 시작 초·컷 가사는 있을 때만 칸이 생긴다', async ({ page }) => {
  await openMaker(page);
  const [long, short] = await page.evaluate(() => [
    normalizePlanCard({ duration: '60s', songStart: 12, axes: { duration: ['30s'], task: ['t2v'] }, cuts: [{ scene: '첫 컷', lyric: '노을 진 거리' }, { scene: '둘째 컷', lyric: '' }] }),
    normalizePlanCard({ duration: '15s', songStart: 0, axes: {}, cuts: [{ scene: '첫 컷' }] })
  ]);
  expect(long.total).toBe(60);
  expect(long.duration).toBe('');
  expect(long.axes.duration).toBeUndefined();
  expect(long.axes.task).toEqual(['t2v']);
  expect(long.songStart).toBe(12);
  expect(long.cuts[0].lyric).toBe('노을 진 거리');
  expect('lyric' in long.cuts[1]).toBe(false);
  /* 짧은 영상의 카드 모양은 예전 그대로 (칸이 늘지 않는다) */
  expect(short.duration).toBe('15s');
  expect('total' in short).toBe(false);
  expect('songStart' in short).toBe(false);
  expect('lyric' in short.cuts[0]).toBe(false);
});

test('노래 구간을 붙이면 프롬프트에 音频1·가사 시간이 들어가고(얼굴·입·노래 금지는 넣지 않는다), 떼면 예전 프롬프트와 한 글자도 같다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
    content.subject = '二十多岁的女生';
    applyAIComposition({ axes: Object.assign({}, p.full, { duration: ['30s'], lang: ['none'], negaudio: ['nobgm'] }), content,
      timeline: [1, 2, 3, 4, 5, 6].map(i => ({ scene: `女生镜头${i}`, dialog: '', cam: '中景', narration: false, light: '', sfx: i === 2 ? '<脚步声>' : '', hands: '' })) });
    content.event = '女生在冬夜的小巷里等人';
    applyAIComposition({ axes: Object.assign({}, p.full, { duration: ['30s'], lang: ['none'], negaudio: ['nobgm'] }), content,
      timeline: [1, 2, 3, 4, 5, 6].map(i => ({ scene: `女生镜头${i}`, dialog: '', cam: '中景', narration: false, light: '', sfx: i === 2 ? '<脚步声>' : '', hands: '' })) });
    const before = buildPrompt();
    setMakerSongPart({ seconds: 30, from: 12, to: 42, lyrics: ['노을 진 거리', '', '너를 기다려'], part: 1, parts: 2 });
    const withSong = buildPrompt();
    setMakerSongPart(null);
    /* 편 정보(노래가 없어도): 생성 목표가 전체 이야기 + 몇 번째 편 */
    setMakerPartInfo({ part: 2, parts: 3 });
    const withPart = buildPrompt();
    setMakerPartInfo(null);
    return { before, withSong, withPart, after: buildPrompt() };
  });
  expect(out.withSong).toContain('【参考素材】音频1是这首歌在本段的30秒（整首歌的第12秒到第42秒）。');
  expect(out.withSong).not.toContain('与前后段');                    // 영상 모델은 다른 편을 못 본다 — 몇 번째 편인지는 생성 목표에 (makerPartInfo)
  expect(out.before).toContain('音效：<脚步声>');
  expect(out.withSong).not.toContain('<脚步声>');                     // 노래 영상: 효과음 줄을 넣지 않는다
  expect(out.withSong).not.toContain('音效');
  expect(out.before).toContain('主要事件是女生在冬夜的小巷里等人。');
  /* 장소·시간이 바뀌는 이야기도 있다 (진짜 AI 시험 「할머니 장보기」: 아침 골목 → 시장 → 오후 부엌).
     2026-12-15 자유 기획 결정(D2): 「인물과 옷은 다른 편과 같다」도 박지 않는다 — 옷이 바뀌는 기획도 있다 */
  expect(out.withPart).toContain('全片故事是女生在冬夜的小巷里等人。本段是全片3段中的第2段，只拍下面镜头里的内容，场景、时间和天气以下面镜头的描述为准。');
  expect(out.withPart).not.toContain('人物和服装与其他各段相同');
  expect(out.withPart).not.toContain('主要事件是');
  expect(out.withSong).toContain('【歌曲】画面情绪、剪辑点和镜头运动跟着歌走');
  expect(out.withSong).toMatch(/\[0-\d+秒\] 노을 진 거리/);
  expect(out.withSong).toMatch(/\[\d+-\d+秒\] 너를 기다려/);
  expect(out.withSong).toContain('【声音】背景音乐就是音频1这首歌，不另加其他音乐。\n');
  /* 얼굴·입·노래·립싱크 금지는 넣지 않는다 (2026-12-08 사용자: "아예 넣지를 마 삭제해") */
  for (const ban of ['不唱歌', '不对口型', '不开口说话', '面部特写', '不张嘴', '【禁止】']) expect(out.withSong).not.toContain(ban);
  expect(out.withSong).not.toContain('环境音渐弱');                  // 노래가 끝까지 흐른다 (편 사이 페이드 아웃 없음)
  expect(out.before).not.toContain('音频1');
  expect(out.before).toContain('不要生成任何音乐、背景音乐');            // 내 기본값 「배경음악 빼기」
  expect(out.withSong).not.toContain('不要生成任何音乐');                // 노래 영상에서는 배경음악이 곧 音频1 — 서로 어긋나는 말을 넣지 않는다
  expect(out.after).toBe(out.before);
});

/* ---------- 대화: 노래를 받아 기획 → 「🎬 마무리」 한 번에 모든 편 ---------- */

const lyricCut = i => ({ scene: `${i}번 장면`, dialog: '', narration: false, camera: '', light: '', sound: '', lyric: `가사 ${i}번 줄` });
const SONG_PLAN = {
  kind: '뮤직비디오', goal: '유튜브 쇼츠', ratio: '9:16', total: 60, songStart: 12,
  subject: '20대 여성', event: '노을 진 거리를 걷는다', scene: '도시 골목', dialog: '', tone: '아련함', hook: '', cta: '', ending: '뒤돌아 웃는다',
  cuts: Array.from({ length: 13 }, (_, i) => lyricCut(i + 1)), cast: [], photos: [], open: [], overrides: [],   // 60초 = 1편 45초 9컷 + 2편 15초 4컷
  axes: { task: ['t2v'], lang: ['none'] }
};

/* 음악 탭의 곡 아래 「🎞 이 노래로 영상 기획」을 누른 것과 같다 (음악 탭이 넘기는 값 그대로) */
async function openSongPlan(page, more = {}) {
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail })),
    Object.assign({ id: 'song-1', title: '노을 산책', url: SONG_URL, seconds: 95.3, lyrics: '[Verse]\n노을 진 거리', style: 'Korean ballad' }, more));
}

test('음악 탭 영상 기획: 노래로 60초 기획 → 「🎬 마무리」 한 번에 1편(45초)·2편(15초) 프롬프트를 모두 쓰고, 편마다 노래 구간이 들어간다', async ({ page }) => {
  await openMaker(page);
  const chats = [];
  /* 카드의 시간대(밤)·조명(골든아워) — 편마다 어떻게 넘기는지 본다. 2편 컷에는 「정오」 빛이 적혀 있다 (카드의 때와 어긋남) */
  const cardPlan = Object.assign({}, SONG_PLAN, { axes: Object.assign({}, SONG_PLAN.axes, { timeweather: ['night'], lighting: ['golden'] }),
    cuts: SONG_PLAN.cuts.map((cut, i) => (i >= 9 ? Object.assign({}, cut, { light: '정오의 강한 햇빛' }) : cut)) });
  const replies = [{ reply: '노래 12초부터 60초를 2편으로 나눠 짰어요.', suggestions: [], plan: cardPlan }, { reply: '좋아요, 그대로 두면 돼요.', suggestions: [] }];
  await page.route('https://api.deepseek.com/**', route => {
    chats.push(JSON.parse(route.request().postData() || '{}'));
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(replies[Math.min(chats.length, replies.length) - 1]) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  /* 장면 채우기(메이커 구성)는 가짜로 — 편의 카드대로 메이커에 넣고, 불린 값을 적어 둔다 */
  await page.evaluate(() => {
    window.__composed = [];
    window.runAIComposer = async (apiKey, model, request, opts) => {
      const plan = opts.plan;
      const n = window.__composed.push({ request, cuts: plan.cuts.length, duration: plan.duration, axesDuration: plan.axes.duration, total: plan.total, time: plan.axes.timeweather, cut: plan.axes.cutprinciple, light: plan.axes.lighting });
      /* 진짜처럼 카드의 축이 이긴다 (카드 > AI 구성 — enforcePlanOnComposition) */
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'kdrama').full, plan.axes, { duration: [plan.duration], lang: ['none'] });
      const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
      /* 2편 AI 가 1편과 다른 이름 표기·장소·소품을 쓴다 (2026-12-05 첫 실사용 그대로) — 메이커가 1편 글로 덮어써야 한다 */
      content.subject = n === 1 ? '名叫徐妍的二十多岁女生' : '名叫书延的女生';
      content.look = n === 1 ? '黑色长大衣，灰色短靴' : '黑色长大衣，灰色短靴，斜挎包，灰色围巾';
      content.scene = n === 1 ? '冬夜的首尔窄巷，干燥的柏油路' : '雪夜的胡同，积雪的石墙';
      content.event = n === 1 ? '徐妍在冬夜的小巷里等人，最后回头微笑' : '书延在雪夜的胡同里告别';
      const value = { axes, content, timeline: plan.cuts.map((cut, i) => ({ scene: `女生镜头${n}-${i + 1}${n === 2 && i === 0 ? '，走进胡同' : ''}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '', hands: '' })) };
      applyAIComposition(value);
      return { task: 't2v', value };
    };
  });

  /* 음악 탭의 「🎞 이 노래로 영상 기획」 → 탭은 음악 그대로, 영상 기획이 뜨고 첫마디를 AI 에 바로 묻는다 */
  await page.click('#aiTabMusic');
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('🎵 「노을 산책」 (1:35)로 뮤직비디오를 기획해요');
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(chats[0].messages[0].content).toContain('[노래 영상]');
  expect(chats[0].messages.at(-1).content).toContain('붙일 노래: {"title":"노을 산책","seconds":95,"style":"Korean ballad","lyrics":"[Verse]\\n노을 진 거리"}');
  /* 기획 카드는 없앴다 (2026-12-18) — 왼쪽에는 하신 말과 노래에 맞춘 편 나눔만 */
  const card = page.locator('#mvPlanSlot');
  await expect(card).toContainText('📝 하신 말');
  await expect(card).toContainText('노래에 맞춘 편 나눔: 60초 — 1편 45초 + 2편 15초');
  await expect(card).not.toContainText('가사 10번 줄');

  await expect(page.locator('#mvFinalize')).toHaveText('🎬 마무리 (2편 한 번에)');
  await page.click('#mvFinalize');
  await expect(page.locator('#mvLog')).toContainText('2편의 프롬프트를 모두 만들었습니다: 1편 0~45초, 2편 45~60초.');
  await expect(page.locator('#mvLog')).toContainText('🎵 노래 「노을 산책」의 12초부터 편마다 그 구간을 붙여 만듭니다');
  await expect(page.locator('#mvParts .mv-part')).toHaveCount(2);
  await expect(page.locator('#mvMake')).toHaveText('🎞 영상 만들기 (2편)');
  const composed = await page.evaluate(() => window.__composed);
  expect(composed).toHaveLength(2);                                   // 편마다 한 번
  expect(composed.map(c => [c.cuts, c.duration, c.axesDuration[0], c.total])).toEqual([[9, '45s', '45s', undefined], [4, '15s', '15s', undefined]]);   // 45초 편은 9컷 (구성 AI 가 45s 길이 키를 받는다)
  /* 카드의 시간대·조명은 그 편 컷에 적힌 때와 어긋날 때만 뺀다 (2026-12-15 자유 기획 — 진짜 AI 시험에서 아침이 오후 편에 박혔다).
     2편 컷은 「정오」라 밤·골든아워를 빼고 그 편 AI 가 제 컷의 빛에 맞춘다. 장면 분리를 고르지 않았으니 편 영상에서는 「없음」 (1편 인물이 이어지는 기본) */
  expect(composed.map(c => [c.time, c.cut])).toEqual([[['night'], ['none']], [['none'], ['none']]]);
  expect(composed.map(c => c.light)).toEqual([['golden'], undefined]);
  /* 카드에는 사용자가 정한 축만 남는다 — 1편 구성 AI 가 고른 축(장르 등)은 카드에 잠그지 않는다 (D4) */
  const savedAxes = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:song-1')).plan.axes);
  expect([savedAxes.timeweather, savedAxes.lighting, savedAxes.cutprinciple, savedAxes.genre]).toEqual([['night'], ['golden'], undefined, undefined]);
  expect(composed[0].request).toContain('전체 60초 영상을 45초씩 나눈 2편 중 1편(0~45초, 45초)');
  expect(composed[1].request).toContain('2편 중 2편(45~60초, 15초)');
  expect(composed[1].request).toContain('컷의 lyric은 그 컷 동안 나오는 노래 가사다');
  /* 편마다 AI 가 전체 컷 요약을 보고, 1편은 전체 이야기·고정 글을 정하고, 2편은 고정된 글과 1편 프롬프트를 받는다 */
  expect(composed[0].request).toContain('[전체 컷 요약 — 모든 편]');
  expect(composed[1].request).toContain('[전체 컷 요약 — 모든 편]');
  expect(composed[0].request).toContain('전체 이야기를 한 줄로');
  expect(composed[0].request).not.toContain('[고정된 글');
  expect(composed[1].request).toContain('[고정된 글');
  expect(composed[1].request).toContain('名叫徐妍的二十多岁女生');
  expect(composed[1].request).toContain('[앞 편(1편) 프롬프트');
  expect(composed[1].request).toContain('女生镜头1-1');
  expect(composed[0].request).not.toContain('小巷 또는 窄巷');            // 胡同→小巷 강제 안내는 없앴다 (2026-12-15 D11)
  /* 끝맺음은 마지막 편에만 — 1편 카드에서는 비운다 */
  expect(composed[0].request).toContain('"ending":""');
  expect(composed[1].request).toContain('"ending":"뒤돌아 웃는다"');

  /* 영상 탭이 읽는 편 목록 — 메이커에는 1편이 떠 있다 */
  const plan = await page.evaluate(() => window.SeedanceVideoPlan());
  expect(plan.total).toBe(60);
  expect(plan.songStart).toBe(12);
  expect(plan.song).toEqual({ title: '노을 산책', seconds: 95 });
  expect(plan.parts.map(p => [p.n, p.start, p.seconds, p.songFrom, p.ratio])).toEqual([[1, 0, 45, 12, '9:16'], [2, 45, 15, 57, '9:16']]);
  expect(plan.parts[0].prompt).toContain('女生镜头1-1');
  /* tool-first(2026-12-15): 노래 영상은 Happy Wan 도구로 시작해(45초 편이 이 도구의 한계) 편 글도 Happy Wan 형식(@音频1·主体：·分镜设计)으로 쓴다.
     노래 구간·이야기·외모 문구 자체는 같다 */
  expect(plan.parts[0].prompt).toContain('@音频1：使用@音频1作为整段视频的背景音乐（共45秒）');
  expect(plan.parts[0].prompt).toContain('\n分镜设计\n');
  expect(plan.parts[0].prompt).toContain('是全片2段中的第1段');
  expect(plan.parts[0].prompt.split('\n')[0]).not.toContain('最后回头微笑');   // 5회차 채점 2: 1편 概要 에 전체 결말을 쓰지 않는다
  /* 3회차 채점 7 (원문 p2:602): 수노 가사 시간을 받지 않은 노래는 컷 가사가 어림이라 컷에 넣지 않고 노래만 묶는다 */
  expect(plan.parts[0].prompt).not.toContain('가사 1번 줄');
  expect(plan.parts[0].prompt).not.toContain('此处歌词');
  expect(plan.parts[1].prompt).toContain('女生镜头2-1');
  expect(plan.parts[1].prompt).toContain('作为整段视频的背景音乐（共15秒）');
  expect(plan.parts[1].prompt).toContain('是全片2段中的第2段');
  /* 2편 AI 가 다르게 쓴 이름·소품·장소는 1편 글로 덮인다. 컷 장면의 낱말은 고쳐 쓰지 않는다 (胡同→小巷 치환 없음) */
  expect(plan.parts[1].prompt).toContain('名叫徐妍的二十多岁女生');
  expect(plan.parts[1].prompt).toContain('主体：名叫徐妍的二十多岁女生，黑色长大衣，灰色短靴');   // 5회차: 주체 글은 概要 대신 主体 맨 앞에
  expect(plan.parts[1].prompt).toContain('人物外貌全片保持一致');
  for (const word of ['书延', '斜挎包', '围巾', '雪夜']) expect(plan.parts[1].prompt).not.toContain(word);
  expect(plan.parts[1].prompt).toContain('女生镜头2-1，走进胡同');
  /* 장소 글(content.scene)은 이 프리셋 프롬프트에 자리가 없어도 메이커 칸에는 1편 글이 들어 있다 (다른 프리셋의 <人物/场景/初始状态>) */
  await expect(page.locator('#ci_scene')).toHaveValue('冬夜的首尔窄巷，干燥的柏油路');
  expect(plan.parts[1].prompt).not.toContain('가사 10번 줄');
  expect(plan.parts[0].prompt).toContain('镜头 9');                         // 45초 편은 9컷
  expect(plan.parts[0].prompt).not.toContain('镜头 10');
  expect(plan.parts[1].prompt).toMatch(/^概要：/m);
  expect(await page.evaluate(() => [lastPromptCn === window.SeedanceVideoPlan().parts[0].prompt, currentDurationPlan().seconds])).toEqual([true, 45]);   // 45초 편도 메이커 길이가 30초로 잘리지 않는다

  /* 마무리한 뒤 빠른 답에는 「편 보기·바로 만들기·복사」가 없다 (편 칸·아래 단추와 겹치지 않게) */
  await expect(page.locator('#mvSuggest .ai-chip', { hasText: '편 보기' })).toHaveCount(0);
  /* 편 칸의 2편 「📄 프롬프트 보기」 → 메이커에 2편이 뜬다 (구성 AI 를 다시 부르지 않는다) */
  await page.locator('#mvParts .mv-part').nth(1).getByRole('button', { name: '📄 프롬프트 보기' }).click();
  const shown = await page.evaluate(() => ({ cn: lastPromptCn, seconds: currentDurationPlan().seconds, part: makerSongPart && makerSongPart.part, n: window.__composed.length, plan: window.SeedanceVideoPlan().parts[1].prompt }));
  expect(shown.cn).toContain('作为整段视频的背景音乐（共15秒）');
  expect(shown.cn).toContain('女生镜头2-1');
  expect(shown).toMatchObject({ seconds: 15, part: 2, n: 2 });
  expect(shown.plan).toBe(shown.cn);
  await expect(page.locator('#ci_scene')).toHaveValue('冬夜的首尔窄巷，干燥的柏油路');   // 2편 AI 의 「雪夜的胡同」 대신 1편 글
  await expect(page.locator('#ci_subject')).toHaveValue('名叫徐妍的二十多岁女生');
  /* 2편을 보는 중 대화를 더 해도(카드는 그대로) 바로 반영이 2편을 1편 미리보기로 덮지 않는다 */
  await page.fill('#mvInput', '좋아요');
  await page.click('#mvSendBtn');
  await expect(page.locator('#mvLog')).toContainText('그대로 두면 돼요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(await page.evaluate(() => [lastPromptCn.includes('女生镜头2-1'), currentDurationPlan().seconds, window.__composed.length, !!window.SeedanceVideoPlan()])).toEqual([true, 15, 2, true]);
  /* 「1편 보기」라고 써도 그 편이 뜬다 (AI 에 묻지 않는다) */
  const asked = chats.length;
  await page.fill('#mvInput', '1편 보기');
  await page.click('#mvSendBtn');
  expect(await page.evaluate(() => [currentDurationPlan().seconds, makerSongPart.part])).toEqual([45, 1]);
  expect(chats.length).toBe(asked);

  /* 오른쪽 프롬프트 칸은 탭마다 자기 것 — 자유대화 탭으로 가면 노래 영상 프롬프트가 사라지고, 돌아오면 그대로 */
  await page.click('#aiTabChat');
  expect(await page.evaluate(() => [window.SeedanceVideoPlan(), lastPromptCn.includes('音频1'), makerSongPart, document.getElementById('aiChatLog').textContent.includes('노을')])).toEqual([null, false, null, false]);
  await page.click('#aiTabMusic');
  expect(await page.evaluate(() => [lastPromptCn.includes('女生镜头1-1'), currentDurationPlan().seconds, window.SeedanceVideoPlan().parts.length])).toEqual([true, 45, 2]);

  /* 새로고침해도 편과 떠 있던 1편(노래 구간까지)이 그대로 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabMusic');                                          // 열어 둔 곡의 기획이 다시 뜬다 (이 창에서)
  await expect(page.locator('#mvView')).toBeVisible();
  await expect(page.locator('#mvParts .mv-part')).toHaveCount(2);
  const restored = await page.evaluate(() => ({ plan: window.SeedanceVideoPlan(), cn: lastPromptCn }));
  expect(restored.plan && restored.plan.parts.map(p => p.seconds)).toEqual([45, 15]);
  expect(restored.cn).toContain('作为整段视频的背景音乐（共45秒）');
  expect(restored.plan.parts[0].prompt).toBe(restored.cn);

  /* 메이커를 다른 기획(프리셋)으로 바꾸면 편이 아니다 — 보통 만들기로, 지난 노래도 프롬프트에서 빠진다 */
  const swapped = await page.evaluate(() => { applySelection({ axes: BUILTIN_PRESETS.find(i => i.id === 'drama').basic }); return { plan: window.SeedanceVideoPlan(), song: makerSongPart, cn: lastPromptCn }; });
  expect(swapped.plan).toBeNull();
  expect(swapped.song).toBeNull();
  expect(swapped.cn).not.toContain('音频1');
  await page.fill('#mvInput', '2편 보여 줘');                         // 다시 띄우면 다시 편 (칩은 마지막 답에만 있다)
  await page.click('#mvSendBtn');
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts[1].prompt === lastPromptCn)).toBe(true);

  /* 「↺ 처음부터」 → 이 곡의 편이 모두 지워지고 프롬프트에 노래가 남지 않는다 */
  page.on('dialog', dialog => dialog.accept());
  await page.click('#mvReset');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(await page.evaluate(() => [window.SeedanceVideoPlan(), makerSongPart])).toEqual([null, null]);
});

/* 2026-12-15 자유 기획 결정: 편이 여럿이어도 사용자가 고른 축은 지우지 않는다 · 옴니버스(장면 분리)면 1편 글을 뒤 편에 덮어쓰지 않는다 */
test('음악 탭 영상 기획: 장면 분리를 고른 옴니버스는 편마다 그대로 — 1편 글을 덮어쓰지 않고, 컷과 어긋나지 않는 시간대·조명도 2편에 남는다', async ({ page }) => {
  await openMaker(page);
  const cardPlan = Object.assign({}, SONG_PLAN, { kind: '옴니버스 뮤직비디오', axes: Object.assign({}, SONG_PLAN.axes, { timeweather: ['night'], cutprinciple: ['apply'], lighting: ['neon'] }) });
  await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '편마다 다른 사람으로 짰어요.', suggestions: [], plan: cardPlan }) } }] }) }));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.evaluate(() => {
    window.__composed = [];
    window.runAIComposer = async (apiKey, model, request, opts) => {
      const plan = opts.plan;
      const n = window.__composed.push({ request, time: plan.axes.timeweather, cut: plan.axes.cutprinciple, light: plan.axes.lighting, genre: plan.axes.genre });
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'kdrama').full, plan.axes, { duration: [plan.duration], lang: ['none'] });
      const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
      content.subject = n === 1 ? '名叫徐妍的二十多岁女生' : '名叫敏俊的三十多岁男人';
      content.scene = n === 1 ? '冬夜的首尔窄巷' : '海边的夜市';
      const value = { axes, content, timeline: plan.cuts.map((cut, i) => ({ scene: `镜头${n}-${i + 1}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '', hands: '' })) };
      applyAIComposition(value);
      return { task: 't2v', value };
    };
  });
  await page.click('#aiTabMusic');
  await openSongPlan(page);
  await expect(page.locator('#mvLog')).toContainText('편마다 다른 사람으로 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#mvLog')).toContainText('2편의 프롬프트를 모두 만들었습니다');
  const composed = await page.evaluate(() => window.__composed);
  /* 사용자가 고른 장면 분리·시간대·조명이 2편에도 그대로 (컷에 때가 적혀 있지 않아 어긋나지 않는다) */
  expect(composed.map(c => [c.time, c.cut, c.light])).toEqual([[['night'], ['apply'], ['neon']], [['night'], ['apply'], ['neon']]]);
  /* 카드에 없는 축은 1편이 고른 값을 뒤 편에 이어 준다 (같은 스타일 — 카드에는 적지 않는다) */
  expect(composed[1].genre).toEqual(await page.evaluate(() => BUILTIN_PRESETS.find(item => item.id === 'kdrama').full.genre));
  expect(composed[1].request).not.toContain('[고정된 글');
  expect(composed[1].request).toContain('편마다 인물·장소가 다른 기획이다');
  const plan = await page.evaluate(() => window.SeedanceVideoPlan());
  expect(plan.parts[1].prompt).toContain('名叫敏俊的三十多岁男人');          // 2편 글이 1편 글로 덮이지 않는다
  expect(plan.parts[1].prompt).not.toContain('名叫徐妍');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceMV:song-1')).plan.axes);
  expect(saved.genre).toBeUndefined();
});

test('음악 탭 영상 기획: 「🎬 마무리」가 2편에서 실패하면 편 목록도, 메이커의 노래 구간도 남기지 않는다 (보통 만들기로 노래 글이 나가지 않게)', async ({ page }) => {
  await openMaker(page);
  await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '2편으로 나눠 짰어요.', suggestions: [], plan: SONG_PLAN }) } }] }) }));
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.evaluate(() => {
    let calls = 0;
    window.runAIComposer = async (apiKey, model, request, opts) => {
      if (++calls === 2) throw new Error('구성 시험 실패');
      const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'kdrama').full, { duration: [opts.plan.duration], lang: ['none'] });
      const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
      const value = { axes, content, timeline: opts.plan.cuts.map((cut, i) => ({ scene: `女生镜头${i + 1}`, dialog: '', cam: '中景', narration: false, light: '', sfx: '', hands: '' })) };
      applyAIComposition(value);
      return { task: 't2v', value };
    };
  });
  await page.click('#aiTabMusic');
  await openSongPlan(page, { seconds: 95, style: '' });
  await expect(page.locator('#mvLog')).toContainText('2편으로 나눠 짰어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.click('#mvFinalize');
  await expect(page.locator('#aiStatus')).toContainText('구성 시험 실패');
  const after = await page.evaluate(() => ({ plan: window.SeedanceVideoPlan(), song: makerSongPart, cn: lastPromptCn }));
  expect(after.plan).toBeNull();
  expect(after.song).toBeNull();
  expect(after.cn).not.toContain('音频1');
});

/* ---------- 영상 창: 편 목록 · 노래 자르기 · 차례로 접수 (팀 영상 서버) ---------- */

async function fakeServer(page, features) {
  const st = { generate: [], costs: [], calls: [], list: [] };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const h = req.headers();
    st.calls.push(url.pathname);
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const good = h['x-helper-token'] === TOKEN;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features, cli: true, ready: true, notice: '', problems: [], paired: good, auth: good ? 'ok' : 'none', serverTime: Date.now() });
    if (!good) return ok({ error: '다시 로그인해 주세요.', code: 'pass_expired' }, 401);
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: 4645, account: 'me***@gmail.com', locked: true, lockedAccount: 'me***@gmail.com', accountOk: true, activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '', usedToday: 3, dailyLimit: 30, secondsToday: 40, dailySeconds: 600, scope: 'team' });
    if (url.pathname === '/accounts') return ok({ items: [{ id: 'main', account: 'me***@gmail.com', credits: 4645, signedIn: true, ok: true, main: true, active: true }], active: 'main', max: 4, adding: false, addError: '' });
    if (url.pathname === '/list') return ok({ items: st.list.map(item => Object.assign({}, item)), usedToday: 3, dailyLimit: 30 });
    if (url.pathname === '/cost') {
      const q = Object.fromEntries(url.searchParams);
      st.costs.push(q);
      return ok({ credits: Number(q.duration) * (q.model === 'magi_2' ? 2 : 3) });   // 길이마다 값이 다르게
    }
    if (url.pathname === '/storyboard/list') return ok({ items: [], usedToday: 0, dailyLimit: 40 });
    if (url.pathname === '/generate') {
      const body = JSON.parse(req.postData() || '{}');
      st.generate.push({ body, rid: h['x-request-id'] || '' });
      if (st.hold && st.generate.length === 1) await st.hold;            // 시험이 풀어 줄 때까지 첫 편 접수를 붙잡는다
      const refused = st.respond && st.respond(body);                    // 시험이 정한 거절 (접수 안 됨)
      if (refused) return ok(refused.body, refused.status);
      const id = `job-${st.generate.length}`;
      st.list.unshift({ id, status: 'queued', job_type: body.model, prompt: body.prompt, params: { duration: body.duration, aspect_ratio: body.aspect_ratio, resolution: body.resolution }, created_at: new Date().toISOString(), mine: true });
      return ok({ id, status: 'queued' });
    }
    return ok({ error: '없는 경로입니다.', code: 'not_found' }, 404);
  });
  return st;
}
async function openServerMaker(page, features = ['video', 'board', 'board-ref', 'song-ref']) {
  await blockNetwork(page);
  const st = await fakeServer(page, features);
  await page.route(SONG_URL, route => route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'audio/wav' }, body: makeWav(60) }));
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; window.SeedanceTestLocalAccess = () => 'prompt'; });
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  return st;
}
/* 대화 탭이 「🎬 마무리」로 써 둔 편 목록 (여기서는 바로 넣는다) */
async function seedParts(page, parts, extra = {}) {
  await page.evaluate(([list, more]) => {
    window.SeedanceVideoPlan = () => Object.assign({ total: list.reduce((sum, part) => sum + part.seconds, 0), song: { title: '노을 산책', seconds: 60 }, songStart: 12, parts: list }, more);
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
  }, [parts, extra]);
  await page.click('#aiTabChat');
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');   // 두 번째부터는 이미 열려 있다
}
const TWO_PARTS = [
  { n: 1, start: 0, seconds: 30, ratio: '9:16', songFrom: 12, prompt: '1편 프롬프트 【参考素材】音频1' },
  { n: 2, start: 30, seconds: 15, ratio: '9:16', songFrom: 42, prompt: '2편 프롬프트 【参考素材】音频1' }
];

test('영상 창: 45초 기획은 편 목록으로 보이고, 한 번 누르면 1편·2편을 차례로 접수한다 — 편마다 노래의 그 구간을 WAV로 잘라 붙인다', async ({ page }) => {
  const st = await openServerMaker(page);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60, lyrics: '', style: '' } })), SONG_URL);
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  const dlg = page.locator('#hfConfirm');
  await expect(dlg).toBeVisible();
  await expect(page.locator('#hfPartsBox')).toBeVisible();
  await expect(page.locator('#hfPartsNote')).toHaveText('전체 45초 = 30초 + 15초 · 편마다 크레딧이 들어요');
  await expect(page.locator('#hfPartsList .hf-part')).toHaveText(['1편 · 0~30초 (30초)', '2편 · 30~45초 (15초)']);
  await expect(page.locator('#hfPartsList input[type=checkbox]:checked')).toHaveCount(2);
  await expect(page.locator('#hfDur')).toBeHidden();                  // 길이는 편마다 정해져 있다
  await expect(page.locator('#hfGo')).toHaveText('🎞 2편 만들기');
  await expect(page.locator('#hfSongNote')).toHaveText('「노을 산책」 (1:00) — 편마다 그 구간을 잘라 붙여요');
  await expect(page.locator('#hfSongStart')).toHaveValue('12');
  await expect(page.locator('#hfSongRange')).toHaveText('→ 노래의 0:12~0:57');
  await expect(page.locator('#hfAudio')).not.toBeChecked();          // 노래가 곧 소리
  /* 값: 편마다 길이별로 묻고 더한다 (노래를 붙이면 songs=1) */
  await expect(page.locator('#hfCost')).toContainText('이번에 2편 135 크레딧 (1편 90 + 2편 45) → 만든 뒤 4,510 남음');
  await expect(page.locator('#hfCostMagi')).toHaveText('90 크레딧');
  const asked = st.costs.filter(q => q.songs === '1').map(q => `${q.model}:${q.duration}`);
  expect(new Set(asked)).toEqual(new Set(['seedance_2_5:30', 'seedance_2_5:15', 'magi_2:30', 'magi_2:15']));

  await page.click('#hfGo');
  await expect(dlg).toBeHidden({ timeout: 15000 });
  await expect(page.locator('#toastMsg')).toContainText('🎞 2편을 접수했어요');
  expect(st.generate).toHaveLength(2);
  const [one, two] = st.generate.map(g => g.body);
  expect(one).toMatchObject({ model: 'seedance_2_5', prompt: TWO_PARTS[0].prompt, duration: 30, aspect_ratio: '9:16', generate_audio: false, frames: false });
  expect(two).toMatchObject({ model: 'seedance_2_5', prompt: TWO_PARTS[1].prompt, duration: 15, aspect_ratio: '9:16', generate_audio: false, frames: false });
  expect(st.generate[0].rid).not.toBe(st.generate[1].rid);
  const a = readWav(one.audio), b = readWav(two.audio);
  expect([a.head, a.rate, a.bits, a.seconds]).toEqual(['RIFF/WAVE/fmt /data', 44100, 16, 30]);
  expect([b.head, b.rate, b.bits, b.seconds]).toEqual(['RIFF/WAVE/fmt /data', 44100, 16, 15]);
  expect(a.size).toBeLessThan(12 * 1024 * 1024);                     // 서버 한도
  near(a.at(0.5), 0.12); near(a.at(15.5), 0.27); near(a.at(29.5), 0.41);   // 노래의 12~42초
  near(b.at(0.5), 0.42); near(b.at(14.5), 0.56);                           // 노래의 42~57초

  /* 다시 열면 접수한 편은 그 작업 상태(만드는 중)로 보이고 골라져 있지 않다. 2편만 MAGI-2로 다시 만들 수 있다 */
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList')).toContainText('⏳ 만드는 중');
  await expect(page.locator('#hfPartsList input[type=checkbox]:checked')).toHaveCount(0);
  await expect(page.locator('#hfGo')).toBeDisabled();
  await expect(page.locator('#hfWarn')).toHaveText('만들 편을 하나 이상 골라 주세요.');
  await page.locator('#hfPartsList input[data-n="2"]').check();
  await page.locator('label.hf-model', { has: page.locator('input[value="magi_2"]') }).click();
  await expect(page.locator('#hfGo')).toHaveText('🎞 1편 만들기');
  await expect(page.locator('#hfCost')).toContainText('이번에 1편 30 크레딧');
  await page.click('#hfGo');
  await expect(dlg).toBeHidden({ timeout: 15000 });
  expect(st.generate).toHaveLength(3);
  expect(st.generate[2].body).toMatchObject({ model: 'magi_2', prompt: TWO_PARTS[1].prompt, duration: 15, draft: false });
  near(readWav(st.generate[2].body.audio).at(0.5), 0.42);
});

test('영상 창: 노래 영상의 45초 편 — 기본은 Happy Wan, Seedance · MAGI-2 는 30초까지라 회색으로 두고 까닭을 적는다', async ({ page }) => {
  const st = await openServerMaker(page, ['video', 'board', 'board-ref', 'song-ref', 'happy-wan']);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60, lyrics: '', style: '' } })), SONG_URL);
  const parts = [
    { n: 1, start: 0, seconds: 45, ratio: '9:16', songFrom: 0, prompt: '1편 프롬프트 【参考素材】图 1 音频1' },
    { n: 2, start: 45, seconds: 15, ratio: '9:16', songFrom: 45, prompt: '2편 프롬프트 【参考素材】音频1' }
  ];
  await seedParts(page, parts, { mv: true, songStart: 0 });   // 시험 노래는 1분 — 처음부터 쓴다
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .hf-part')).toHaveText(['1편 · 0~45초 (45초)', '2편 · 45~60초 (15초)']);
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  for (const id of ['seedance_2_5', 'magi_2']) {
    const label = page.locator('label.hf-model', { has: page.locator(`input[value="${id}"]`) });
    await expect(label.locator('input')).toBeDisabled();
    await expect(label).toHaveClass(/off/);
    await expect(label.locator('small')).toHaveText('한 번에 30초까지라 45초 편은 만들 수 없어요 — Happy Wan으로 만들어요');
  }
  /* 값은 만들 수 있는 모델에만 묻는다 (45초를 Seedance · MAGI-2 에 물으면 CLI 가 거절한다) */
  await expect(page.locator('#hfCost')).toContainText('이번에 2편 180 크레딧 (1편 135 + 2편 45)');
  expect(new Set(st.costs.map(q => q.model))).toEqual(new Set(['happy_wan']));
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  const [one, two] = st.generate.map(g => g.body);
  expect(one).toMatchObject({ model: 'happy_wan', duration: 45, draft: false });
  expect(two).toMatchObject({ model: 'happy_wan', duration: 15 });
  expect(one.prompt).toContain('图片1');                                  // Happy Wan 공식 표기로 바꿔 보낸다
  const a = readWav(one.audio);
  expect([a.rate, a.seconds]).toEqual([44100, 45]);
  expect(a.size).toBeLessThan(12 * 1024 * 1024);                           // 서버 한도 (Happy Wan 은 15MB)
  near(a.at(10.5), 0.10); near(a.at(44.5), 0.44);                          // 노래의 0~45초
});

test('영상 창: Happy Wan 을 모르는 (옛) 팀 영상 서버면 45초 편은 만들지 못하게 하고 새 판을 알린다', async ({ page }) => {
  const st = await openServerMaker(page);
  await seedParts(page, [{ n: 1, start: 0, seconds: 45, ratio: '9:16', songFrom: null, prompt: '1편' }, { n: 2, start: 45, seconds: 15, ratio: '9:16', songFrom: null, prompt: '2편' }], { mv: true, song: null });
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await expect(page.locator('#hfWarn')).toHaveText('45초 편은 Happy Wan만 만들 수 있어요 — 팀 영상 서버를 새 판으로 올려 주세요.');
  await expect(page.locator('#hfCost')).toBeEmpty();                       // 값을 묻지 않은 것이지 확인에 실패한 것이 아니다
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeDisabled();
  expect(st.generate).toHaveLength(0);
});

test('영상 창: 노래 영상의 편이 모두 30초 이하면 기본만 Happy Wan 이고 Seedance · MAGI-2 도 고를 수 있다', async ({ page }) => {
  await openServerMaker(page, ['video', 'board', 'board-ref', 'song-ref', 'happy-wan']);
  await seedParts(page, TWO_PARTS, { mv: true });
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeEnabled();
  await expect(page.locator('input[name="hfModel"][value="magi_2"]')).toBeEnabled();
});

test('영상 창: 「＋ 노래 파일」로 넣은 노래도 편 길이만큼 잘라 붙이고, 대화 탭에도 노래가 붙었다고 알린다', async ({ page }) => {
  const st = await openServerMaker(page);
  await seedParts(page, [{ n: 1, start: 0, seconds: 20, ratio: '16:9', songFrom: 0, prompt: '한 편 프롬프트' }], { songStart: 0, song: null });
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsNote')).toHaveText('20초 한 편');
  await expect(page.locator('#hfSongNote')).toHaveText('없음 — 노래 없이 화면만 만들어요');
  await page.setInputFiles('#hfSongFile', { name: '내 노래.wav', mimeType: 'audio/wav', buffer: makeWav(30) });
  await expect(page.locator('#hfSongNote')).toHaveText('「내 노래」 (0:30) — 편마다 그 구간을 잘라 붙여요');
  await expect(page.locator('#aiChatLog')).toContainText('🎵 노래 「내 노래」 (0:30)를 붙였습니다');
  await page.fill('#hfSongStart', '5');
  await expect(page.locator('#hfSongRange')).toHaveText('→ 노래의 0:05~0:25');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  expect(st.generate).toHaveLength(1);
  expect(st.generate[0].body).toMatchObject({ prompt: '한 편 프롬프트', duration: 20, aspect_ratio: '16:9', generate_audio: false });
  const clip = readWav(st.generate[0].body.audio);
  expect(clip.seconds).toBe(20);
  near(clip.at(0.5), 0.05); near(clip.at(19.5), 0.24);
});

test('영상 창: 노래 붙이기를 모르는 (옛) 팀 영상 서버면 노래 없이 편만 차례로 만든다', async ({ page }) => {
  const st = await openServerMaker(page, ['video', 'board', 'board-ref']);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60 } })), SONG_URL);
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfSongNote')).toContainText('팀 영상 서버가 아직 노래 붙이기를 몰라요');
  await expect(page.locator('#hfSongFile')).toBeDisabled();
  await expect(page.locator('#hfChainInfo')).toContainText('팀 영상 서버가 앞 편 이어 붙이기를 몰라 편을 한꺼번에 보내요');
  await expect(page.locator('#hfGo')).toHaveText('🎞 2편 만들기');
  await expect(page.locator('#hfCost')).toContainText('이번에 2편 135 크레딧');
  expect(st.costs.some(q => 'songs' in q || 'videos' in q)).toBe(false);
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  expect(st.generate.map(g => [g.body.duration, 'audio' in g.body, 'prev' in g.body])).toEqual([[30, false, false], [15, false, false]]);
});

/* ---------- 편 이어 만들기 (팀 영상 서버 'prev-ref'): 앞 편이 완성되면 그 끝 15초를 붙여 다음 편을 보낸다 ---------- */

const CHAIN_FEATURES = ['video', 'board', 'board-ref', 'song-ref', 'prev-ref'];
const PREV_LINE = '视频1是第1段成片的最后15秒。本段紧接视频1的最后一个画面继续，人物、服装、发型、场景、光线和天气与视频1一致，不重复视频1里的镜头。';
const listCalls = st => st.calls.filter(path => path === '/list').length;
/* 기획(편 서명)마다 따로 적힌 작업 번호 — 시험마다 기획은 하나 */
const chainJobs = page => page.evaluate(() => { const saved = JSON.parse(localStorage.getItem('seedance.partChain.v1') || 'null'); const all = Object.values((saved && saved.chains) || {}); return all.length === 1 ? all[0].jobs : all.map(one => one.jobs); });

test('영상 창: 편 이어 만들기 — 1편을 보내고 창을 닫은 뒤, 1편이 완성되면 그 끝 15초를 붙여 2편을 보낸다', async ({ page }) => {
  const st = await openServerMaker(page, CHAIN_FEATURES);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60 } })), SONG_URL);
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfChainInfo')).toContainText('🔗 편 이어 만들기: 앞 편이 완성되면 그 끝 15초를 다음 편에 붙여 차례로 보내요');
  await expect(page.locator('#hfChainInfo')).toContainText('2편이면 약 20~40분');
  await expect(page.locator('#hfDraftRow')).toBeHidden();             // 이어 만들기는 초안 없이
  await expect(page.locator('#hfGo')).toHaveText('🎞 2편 차례로 만들기');
  await expect(page.locator('#hfCost')).toContainText('이번에 2편 135 크레딧 (1편 90 + 2편 45)');
  /* 값: 앞 편 영상을 붙이는 2편만 videos=1 로 묻는다 */
  const asked = new Set(st.costs.filter(q => q.songs === '1').map(q => `${q.model}:${q.duration}:${q.videos || ''}`));
  expect(asked).toEqual(new Set(['seedance_2_5:30:', 'seedance_2_5:15:1', 'magi_2:30:', 'magi_2:15:1']));
  expect(st.costs.some(q => q.draft === 'true')).toBe(false);

  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  await expect(page.locator('#toastMsg')).toContainText('🎞 1편을 접수했어요 — 다 되면 다음 편을 이어서 보내요');
  await expect(page.locator('#aiPanelResults')).toBeVisible();
  await expect(page.locator('#hfChain')).toContainText('1편 만드는 중 — 다 되면 2편을 그 끝 15초에 이어 보내요');
  await expect(page.locator('#hfChain button')).toHaveText('멈추기');
  expect(st.generate).toHaveLength(1);
  const one = st.generate[0].body;
  expect(one).toMatchObject({ prompt: TWO_PARTS[0].prompt, duration: 30, draft: false });
  expect('prev' in one).toBe(false);
  near(readWav(one.audio).at(0.5), 0.12);
  expect(await chainJobs(page)).toEqual({ 1: 'job-1' });

  /* 1편이 만드는 중인 동안에는 2편을 보내지 않는다. 창을 다시 열면 「차례로 만드는 중」이라 누를 수 없다 */
  const seen = listCalls(st);
  await expect.poll(() => listCalls(st)).toBeGreaterThan(seen + 3);
  expect(st.generate).toHaveLength(1);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList')).toContainText('⏳ 만드는 중');
  await expect(page.locator('#hfWarn')).toHaveText('이 편들은 지금 차례로 만드는 중이에요 — 「🎞 만든 영상」 위에서 차례를 볼 수 있어요.');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfCancel');
  /* 그사이 다른 기획(다시 마무리한 편)으로 바뀌어도 새 이어 만들기는 시작하지 않는다 — 앞 것이 멈추기 단추 없이 뒤에서 돌지 않게 */
  await seedParts(page, TWO_PARTS.map(part => Object.assign({}, part, { prompt: part.prompt.replace('편 프롬프트', '편 새 프롬프트') })));
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toHaveText('다른 편들을 아직 차례로 만드는 중이에요 — 「🎞 만든 영상」 위에서 멈추거나 다 끝난 뒤 만들어 주세요.');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfCancel');
  await seedParts(page, TWO_PARTS);
  expect(st.generate).toHaveLength(1);

  /* 1편 완성 → 2편이 앞 편 영상(job-1의 끝 15초)과 노래의 42~57초를 붙여 나간다 */
  st.list.find(item => item.id === 'job-1').status = 'completed';
  await expect.poll(() => st.generate.length).toBe(2);
  const two = st.generate[1].body;
  expect(two).toMatchObject({ prompt: `2편 프롬프트 【参考素材】${PREV_LINE}音频1`, duration: 15, draft: false, prev: { job: 'job-1', seconds: 15 } });
  near(readWav(two.audio).at(0.5), 0.42);
  await expect(page.locator('#toastMsg')).toContainText('🎞 2편을 모두 보냈어요 — 마지막 편이 완성되면 알려 드릴게요');
  await expect(page.locator('#hfChain')).toBeHidden();
  expect(await chainJobs(page)).toEqual({ 1: 'job-1', 2: 'job-2' });

  /* 다시 열면 1편은 ✅ 완성, 2편은 ⏳ — 고른 편이 없다 */
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .hf-part').nth(0)).toContainText('✅ 완성');
  await expect(page.locator('#hfPartsList .hf-part').nth(1)).toContainText('⏳ 만드는 중');
  await expect(page.locator('#hfPartsList input[type=checkbox]:checked')).toHaveCount(0);
  await expect(page.locator('#hfWarn')).toHaveText('만들 편을 하나 이상 골라 주세요.');
});

test('영상 창: 편 이어 만들기 — 1편이 실패하면 2편을 보내지 않고 멈추고, 그 편부터 다시·멈추기·남은 편 이어 만들기가 된다', async ({ page }) => {
  const st = await openServerMaker(page, CHAIN_FEATURES);
  /* 노래 없이 마무리한 편 — 노래 줄(音频1)이 없으면 생성 목표 다음 줄에 앞 편 영상을 알린다 */
  const plain = TWO_PARTS.map(part => Object.assign({}, part, { songFrom: null, prompt: `【生成目标】${part.n}편 목표\n【主体设定】女生` }));
  await seedParts(page, plain, { song: null });
  await page.click('#hfMakeBtn');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  await expect(page.locator('#hfChain')).toContainText('1편 만드는 중');

  /* 1편 실패 → 멈추고 까닭을 남긴다 */
  st.list.find(item => item.id === 'job-1').status = 'failed';
  await expect(page.locator('#hfChain')).toContainText('1편은 접수했어요. 1편을 만들지 못했어요 (실패). 「🎞 만들기」에서 1편부터 다시 만들 수 있어요.');
  await expect(page.locator('#hfChain button')).toHaveText('✕');
  expect(st.generate).toHaveLength(1);

  /* 다시 열면 1편은 ⚠ 실패, 두 편 모두 골라져 있다. 1편을 빼면 2편은 이어 붙일 앞 편이 없어 보낼 수 없다 */
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .hf-part').nth(0)).toContainText('⚠ 실패 — 다시 만들 수 있어요');
  await expect(page.locator('#hfPartsList input[type=checkbox]:checked')).toHaveCount(2);
  await expect(page.locator('#hfGo')).toHaveText('🎞 2편 차례로 만들기');
  await page.locator('#hfPartsList input[data-n="1"]').uncheck();
  await expect(page.locator('#hfWarn')).toHaveText('2편은 1편 영상에 이어 만들어요 — 1편도 골라 주세요.');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.locator('#hfPartsList input[data-n="1"]').check();
  await expect(page.locator('#hfGo')).toBeEnabled();

  /* 1편부터 다시 → 기다리는 중에 「멈추기」 → 2편은 보내지 않는다 */
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  await expect.poll(() => st.generate.length).toBe(2);
  expect('prev' in st.generate[1].body).toBe(false);
  await expect(page.locator('#hfChain button')).toHaveText('멈추기');
  await page.click('#hfChain button');
  await expect(page.locator('#hfChain')).toContainText('1편은 접수했어요. 멈췄어요 — 「🎞 만들기」에서 남은 편을 이어 만들 수 있어요.');
  expect(await chainJobs(page)).toEqual({ 1: 'job-2' });
  await page.click('#hfChain button');                                 // ✕ 닫기
  await expect(page.locator('#hfChain')).toBeHidden();

  /* 새 1편 완성 → 다시 열면 2편만 골라져 있고, 바로 앞 편(job-2)에 이어 보낸다.
     서버가 그 작업을 몇 초 전 상태(만드는 중)로 기억해 409 로 한 번 거절해도 잠시 뒤 다시 보낸다 */
  st.list.find(item => item.id === 'job-2').status = 'completed';
  await expect(page.locator('#toastMsg')).toContainText('✅ 영상이 완성됐어요');
  let refusedOnce = false;
  st.respond = body => (body.prev && !refusedOnce ? (refusedOnce = true, { status: 409, body: { error: '앞 편 영상이 아직 만들어지는 중이에요. 다 만들어진 뒤 다시 보내 주세요.', code: 'bad_input' } }) : null);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .hf-part').nth(0)).toContainText('✅ 완성');
  await expect(page.locator('#hfPartsList input[type=checkbox]:checked')).toHaveCount(1);
  await expect(page.locator('#hfPartsList input[data-n="2"]')).toBeChecked();
  await expect(page.locator('#hfGo')).toHaveText('🎞 1편 차례로 만들기');
  await expect(page.locator('#hfWarn')).toHaveText('');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  expect(st.generate).toHaveLength(4);                                 // 거절된 한 번 + 다시 보낸 한 번
  expect(st.generate.slice(2).map(g => g.body.prev)).toEqual([{ job: 'job-2', seconds: 15 }, { job: 'job-2', seconds: 15 }]);
  expect(st.generate[3].body.prompt).toBe(`【生成目标】2편 목표\n【参考素材】${PREV_LINE}\n【主体设定】女生`);
  expect('audio' in st.generate[3].body).toBe(false);
  expect(st.generate[2].rid).not.toBe(st.generate[3].rid);
  await expect(page.locator('#toastMsg')).toContainText('🎞 1편을 접수했어요 — 완성되면 알려 드릴게요');
  expect(await chainJobs(page)).toEqual({ 1: 'job-2', 2: 'job-4' });
});

test('영상 창: 편 목록이 없으면(보통 기획) 예전 창 그대로 — 편·노래 칸이 없다', async ({ page }) => {
  await chooseSeedance(page);   // Seedance 로 쓴 글 (이 서버는 Happy Wan 을 모른다 — 기본 도구 Happy Wan 이면 「다시 쓸까요?」가 먼저 뜬다)
  const st = await openServerMaker(page);
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  await page.click('#aiTabChat');
  await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfPartsBox')).toBeHidden();
  await expect(page.locator('#hfSongBox')).toBeHidden();
  await expect(page.locator('#hfDur')).toBeVisible();
  await expect(page.locator('#hfGo')).toHaveText('🎞 만들기');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(st.generate).toHaveLength(1);
  expect('audio' in st.generate[0].body).toBe(false);
});

test('영상 창: 접수하는 동안 창을 닫았다 다시 열어도, 뒤 편은 누른 때의 설정(초안)으로 나간다', async ({ page }) => {
  const st = await openServerMaker(page);
  let release;
  st.hold = new Promise(resolve => { release = resolve; });
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  await page.check('#hfDraft');
  await page.click('#hfGo');
  await expect.poll(() => st.generate.length).toBe(1);
  await page.click('#hfCancel');
  await page.click('#hfMakeBtn');                                      // 다시 열면 창은 처음 값(초안 끔)으로 돌아간다
  await expect(page.locator('#hfRes')).toHaveValue('1080p');
  await expect(page.locator('#hfGo')).toBeDisabled();                  // 아직 접수 중이라 다시 누를 수 없다
  release();
  await expect.poll(() => st.generate.length).toBe(2);
  expect(st.generate.map(g => [g.body.duration, g.body.resolution, g.body.draft])).toEqual([[30, '1080p', true], [15, '1080p', true]]);
});

test('영상 창: 노래가 고른 편을 다 덮지 못하면 한 편도 보내지 않고 알린다', async ({ page }) => {
  const st = await openServerMaker(page);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60 } })), SONG_URL);
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  await page.fill('#hfSongStart', '40');
  await expect(page.locator('#hfSongRange')).toHaveText('→ 노래의 0:40~1:25');
  await page.click('#hfGo');
  await expect(page.locator('#hfWarn')).toContainText('노래가 1편(노래의 0:40~1:10), 2편(노래의 1:10~1:25)까지 닿지 않아요 — 노래 길이 1:00');
  expect(st.generate).toHaveLength(0);
  await expect(page.locator('#hfGo')).toBeEnabled();
  await expect(page.locator('#hfConfirm')).toBeVisible();
});

test('영상 창: 노래 없이 마무리한 편에는 노래를 붙이지 않고, 새 대화를 시작하면 붙여 둔 노래도 버린다', async ({ page }) => {
  const st = await openServerMaker(page);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60 } })), SONG_URL);
  const plain = TWO_PARTS.map(part => Object.assign({}, part, { songFrom: null, prompt: part.prompt.replace(' 【参考素材】音频1', '') }));
  await seedParts(page, plain, { song: null });
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfSongNote')).toContainText('이 편들은 노래 없이 마무리했어요');
  await expect(page.locator('#hfCost')).toContainText('이번에 2편 135 크레딧');
  expect(st.costs.some(q => 'songs' in q)).toBe(false);
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  expect(st.generate.map(g => 'audio' in g.body)).toEqual([false, false]);
  /* 새 대화 → 영상 창의 노래도 비운다: 노래로 마무리한 편이 와도 「노래 파일을 넣어 주세요」 */
  await page.click('#aiTabChat');
  await page.click('#aiChatResetBtn');
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfSongNote')).toHaveText('「노을 산책」 — 노래 파일을 넣어 주세요 (「음악으로 시작」에서 넘긴 곡이 아니면)');
});

/* 2026-12-15 자유 기획 D2: 편마다 1편의 옷·장면을 강제로 덮어쓰지 않고, 노래를 붙여도 사용자가 다시 켠 영상 소리는 그대로 둔다 */
test('영상 창: 노래가 붙으면 영상 소리를 한 번 꺼 두지만, 사용자가 다시 켜면 노래 시작점을 바꿔도 그대로 둔다', async ({ page }) => {
  await openServerMaker(page);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60 } })), SONG_URL);
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfAudio')).not.toBeChecked();          // 처음엔 노래가 곧 소리
  await page.locator('#hfAudio').check();
  await page.fill('#hfSongStart', '5');
  await expect(page.locator('#hfSongRange')).toHaveText('→ 노래의 0:05~0:50');
  await expect(page.locator('#hfAudio')).toBeChecked();              // 다시 그려도 사용자가 고른 값 그대로
  await page.click('#hfCancel');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfAudio')).not.toBeChecked();          // 창을 새로 열면 다시 한 번 꺼 둔다
});

test('영상 창: 편 이어 만들기 — 다음 편 기획에 옷·때가 바뀐다고 적혀 있으면 앞 편 영상은 인물만 같게 알린다', async ({ page }) => {
  const st = await openServerMaker(page, CHAIN_FEATURES);
  const changed = [TWO_PARTS[0], Object.assign({}, TWO_PARTS[1], { prompt: '第二天，她换上新的衣服 【参考素材】音频1' })];
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60 } })), SONG_URL);
  await seedParts(page, changed);
  await page.click('#hfMakeBtn');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  st.list.find(item => item.id === 'job-1').status = 'completed';
  await expect.poll(() => st.generate.length).toBe(2);
  const prompt = st.generate[1].body.prompt;
  expect(prompt).toContain('人物长相与视频1一致，服装、场景、光线和天气按本段描述');
  expect(prompt).not.toContain('人物、服装、发型、场景、光线和天气与视频1一致');
  expect(prompt.startsWith('第二天，她换上新的衣服 【参考素材】视频1是第1段成片的最后15秒。')).toBe(true);
});

/* ---------- Muse 의 공식 이어 만들기 (서버 'prev-extend') ---------- */
const MUSE_CHAIN = [...CHAIN_FEATURES, 'happy-wan', 'muse-video', 'ref-video', 'ref-audio', 'prev-extend'];
const MUSE_PARTS = [
  { n: 1, start: 0, seconds: 30, ratio: '16:9', songFrom: null, tool: 'muse_video_2_0', lang: 'en', skill: true, prompt: 'An old robot tends a tomato plant.' },
  { n: 2, start: 30, seconds: 10, ratio: '16:9', songFrom: null, tool: 'muse_video_2_0', lang: 'en', skill: true, prompt: 'The astronaut kneels beside the robot.' },
];
async function museTwo(page, features, second = {}) {
  const st = await openServerMaker(page, features);
  await seedParts(page, [MUSE_PARTS[0], { ...MUSE_PARTS[1], ...second }], { song: null });
  await page.click('#hfMakeBtn');
  await page.click('label.hf-model:has(input[value="muse_video_2_0"])');
  return st;
}
async function sendTwo(page, st) {
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  st.list.find(item => item.id === 'job-1').status = 'completed';
  await expect.poll(() => st.generate.length, { timeout: 15000 }).toBe(2);
  return st.generate[1].body;
}

test('Muse 편 잇기: 앞 편 전체로 이어 만든다 (prev.extend) — 「the previous video」로 열고 @Video1 줄은 없다', async ({ page }) => {
  const st = await museTwo(page, MUSE_CHAIN);
  await expect(page.locator('#hfChainInfo')).toContainText('그 영상 전체를 소리까지 다음 편에 붙여');
  await expect(page.locator('.hf-prev-line')).toContainText('1편 영상 전체를 소리까지 보내 이어 만들어요 — 글은 이렇게 시작해요: Continue seamlessly from the end of the previous video.');
  await expect.poll(() => st.costs.some(q => q.model === 'muse_video_2_0' && q.duration === '10' && q.extend === 'true' && q.videos === '1')).toBe(true);
  expect(st.costs.some(q => q.extend && (q.model !== 'muse_video_2_0' || q.duration !== '10'))).toBe(false);
  const two = await sendTwo(page, st);
  expect(two.prev).toEqual({ job: 'job-1', extend: true });
  expect(two.prompt).toBe('Continue seamlessly from the end of the previous video.\nThe astronaut kneels beside the robot.');
});

test('Muse 편 잇기: 저장 글의 @Video1 이음 줄은 빼고, 이미 이어 여는 글에는 더하지 않는다 · 때가 바뀌면 이어진다고 못 박지 않는다', async ({ page }) => {
  const st = await museTwo(page, MUSE_CHAIN, { prompt: '@Video1: the last 15 seconds of finished part 1. This part continues.\nHard cut to the next morning. The astronaut wakes up.' });
  const two = await sendTwo(page, st);
  expect(two.prompt).toBe('Hard cut to the next morning. The astronaut wakes up.');
  await seedParts(page, [MUSE_PARTS[0], { ...MUSE_PARTS[1], prompt: 'The next morning the astronaut wakes up.' }], { song: null });
  await page.click('#hfMakeBtn');
  await page.click('label.hf-model:has(input[value="muse_video_2_0"])');
  await expect(page.locator('.hf-prev-line')).toContainText('This part comes right after the previous video;');
});

test('Muse 편 잇기: 옛 서버 · 소리를 그대로 옮기는 글 · 다른 모델은 예전처럼 끝 15초를 붙인다', async ({ page }) => {
  const st = await museTwo(page, MUSE_CHAIN, { prompt: 'The astronaut sings.\nCopy the audio from @Audio1 exactly without any changes.' });
  await expect(page.locator('#hfChainInfo')).toContainText('그 끝 15초를 다음 편에 붙여');
  const two = await sendTwo(page, st);
  expect(two.prev).toEqual({ job: 'job-1', seconds: 15 });
  expect(two.prompt).toContain('@Video1: the last 15 seconds of finished part 1.');
  await seedParts(page, MUSE_PARTS, { song: null });
  await page.click('#hfMakeBtn');
  await page.click('label.hf-model:has(input[value="happy_wan"])');
  await expect(page.locator('#hfChainInfo')).toContainText('그 끝 15초를 다음 편에 붙여');
  await page.click('label.hf-model:has(input[value="muse_video_2_0"])');
  await expect(page.locator('#hfChainInfo')).toContainText('그 영상 전체를 소리까지');
});

test('Kling 4.5: 편 이음을 받지 않아 편마다 따로 보내고 그렇다고 알린다 · 노래를 붙이면 까닭을 알리고 막는다', async ({ page }) => {
  const st = await openServerMaker(page, [...MUSE_CHAIN, 'kling-video']);
  await seedParts(page, MUSE_PARTS.map(part => ({ ...part, tool: 'kling_4_5_preview' })), { song: null });
  await page.click('#hfMakeBtn');
  await page.click('label.hf-model:has(input[value="kling_4_5_preview"])');
  await expect(page.locator('#hfChainInfo')).toContainText('앞 편 영상을 받지 않아 편마다 따로 만들어요');
  await expect(page.locator('.hf-prev-line')).toHaveCount(0);
  await expect.poll(() => st.costs.some(q => q.model === 'kling_4_5_preview' && q.duration === '10')).toBe(true);
  expect(st.costs.some(q => q.model === 'kling_4_5_preview' && (q.videos || q.songs || q.extend))).toBe(false);
  expect(st.costs.some(q => q.model === 'happy_wan' && q.duration === '10' && q.videos === '1')).toBe(true);   // 다른 모델의 값은 그대로 이음까지
  await page.click('#hfGo');
  await expect.poll(() => st.generate.length, { timeout: 15000 }).toBe(2);   // 1편이 끝나기를 기다리지 않는다
  for (const g of st.generate) { expect(g.body.model).toBe('kling_4_5_preview'); expect('prev' in g.body).toBe(false); }
  expect(st.generate[1].body.prompt).toBe(MUSE_PARTS[1].prompt);
});

test('Kling 4.5: 노래가 붙어 있으면 말없이 빼지 않고 막는다', async ({ page }) => {
  await openServerMaker(page, [...MUSE_CHAIN, 'kling-video']);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'music', title: '노을 산책', url, seconds: 60 } })), SONG_URL);
  await seedParts(page, TWO_PARTS);
  await page.click('#hfMakeBtn');
  await page.click('label.hf-model:has(input[value="kling_4_5_preview"])');
  await expect(page.locator('#hfWarn')).toContainText('Kling 4.5는 노래를 받지 않아요');
  await expect(page.locator('#hfGo')).toBeDisabled();
});

test('Muse 편 잇기: prev-extend 를 모르는 서버에는 예전 방식으로 보낸다', async ({ page }) => {
  const st = await museTwo(page, MUSE_CHAIN.filter(name => name !== 'prev-extend'));
  const two = await sendTwo(page, st);
  expect(two.prev).toEqual({ job: 'job-1', seconds: 15 });
  expect(st.costs.some(q => q.extend)).toBe(false);
});

test('Muse 편 잇기: 앞 편을 기다리는 사이 다른 기획의 창을 열어도 글과 prev 가 어긋나지 않는다', async ({ page }) => {
  const st = await museTwo(page, MUSE_CHAIN);
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden({ timeout: 15000 });
  await page.evaluate(() => { window.SeedanceVideoPlan = () => null; });
  await page.evaluate(() => document.getElementById('hfMakeBtn').click());   // 한 편짜리 창 — 만들기 창의 기획이 비워진다
  await expect(page.locator('#hfConfirm')).toBeVisible();
  st.list.find(item => item.id === 'job-1').status = 'completed';
  await expect.poll(() => st.generate.length, { timeout: 15000 }).toBe(2);
  const two = st.generate[1].body;
  expect(two.prev).toEqual({ job: 'job-1', extend: true });
  expect(two.prompt).toBe('Continue seamlessly from the end of the previous video.\nThe astronaut kneels beside the robot.');
});

test('Muse 편 잇기: 중국어 글도 때가 바뀌면 이어진다고 못 박지 않는다', async ({ page }) => {
  await museTwo(page, MUSE_CHAIN, { lang: 'zh', prompt: '第二天，她换上新的衣服。' });
  await expect(page.locator('.hf-prev-line')).toContainText('This part comes right after the previous video;');
});
