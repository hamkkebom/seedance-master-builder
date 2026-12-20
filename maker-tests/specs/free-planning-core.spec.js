import { test, expect } from '@playwright/test';
import { openMaker, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 2026-12-15 자유 기획 결정 — 메이커 코어(축·구성 AI 계약·검증·최종 프롬프트 조립)가 사용자 기획과 상관없이 「항상」 박던 값을 없앤다.
   D1 언어는 기본값일 뿐 · D2 항상 붙는 문장 없음 · D4 안 고른 칸을 고정 문장으로 채우지 않음 · D5 컷 수·컷 길이는 기본안 · D11 지난 작업 흔적 */
const cutLines = out => out.split('\n').filter(line => line.startsWith('镜头'));
const LIGHT = '窗外的自然光照在桌面上';
const row = (scene, dialog = '', extra = {}) => Object.assign({ scene, dialog, speaker: '', cam: '', narration: false, light: LIGHT, sfx: '', hands: '' }, extra);

/* 축을 최소로(작업·길이만) 두고 프롬프트를 만든다 */
async function compose(page, { axes = {}, timeline, content = {}, cast = [] }) {
  return page.evaluate(([axesIn, rows, contentIn, castIn]) => {
    const c = {}; AI_CONTENT_FIELDS.forEach(f => { c[f] = ''; });
    Object.assign(c, { subject: '年轻男人' }, contentIn);
    applyAIComposition({ axes: Object.assign({ task: ['t2v'], duration: ['10s'] }, axesIn), content: c, cast: castIn, timeline: rows });
    return buildPrompt();
  }, [axes, timeline, content, cast]);
}
const THREE = [row('他推开门走进来'), row('他放下背包'), row('他坐下微笑')];

test('D2·D4: 축을 안 고르면 화질·제약·일관성·부정·끝 정적·운경·화면 크기 고정 문장이 붙지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, { timeline: THREE });
  for (const fixed of ['电影质感', '现实逻辑', '【保持一致】', '人物与道具数量固定', '【负向控制】', '不要生成水印', '无多余人物', '无变形的手', '现实品牌',
    '避免生成任何文字或字幕', '结尾最后1秒环境音渐弱', '手持缓慢跟随', '全景（首尾呼应）', '首尔口音', '禁止口型与台词错位']) {
    expect(out, fixed).not.toContain(fixed);
  }
  expect(cutLines(out)[0]).toMatch(/^镜头 1\(0-3秒\)：他推开门走进来/);   // 샷 머리가 비면 「：。」 없이 장면부터
});

test('D2: 제약 칸에 적힌 것만 약속으로 들어간다 (구성 AI 가 기획을 보고 채우는 칸)', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, { timeline: THREE, content: { constraint: '全片人物服装不变，不出现水印' } });
  expect(out).toContain('约束：全片人物服装不变，不出现水印。');
});

test('D2: 「글자 없음」을 직접 고르면 글자 금지, 안 고르면 아무 말도 하지 않는다 · CTA 위치·흰 굵은 글씨를 박지 않는다', async ({ page }) => {
  await openMaker(page);
  expect(await compose(page, { timeline: THREE, axes: { textgen: ['none'] } })).toContain('保持无字幕，避免生成任何文字或字幕');
  const cta = await compose(page, { timeline: THREE, axes: { textgen: ['slogan'] }, content: { cta: '오늘만 반값' } });
  expect(cta).toContain('广告语：「오늘만 반값」');
  expect(cta).not.toMatch(/白色粗体|最后一个镜头|画面中央/);
  expect(cta).toContain('除上述指定的文字外');
  expect(cta).not.toContain('韩文文字');
});

test('D2·D4: 음악을 고르고 장르를 안 정하면 「잔잔한 작은 음악」이나 끝나기 전 멈춤을 박지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, { timeline: THREE, axes: { audio: ['mus'] } });
  expect(out).toContain('音乐：与画面情绪相符的背景音乐');
  expect(out).not.toMatch(/轻柔背景音乐|音量很低|播放于1至/);
});

test('D4: 사용자가 고른 작은 연기는 감정·손 칸 때문에 코드가 지우지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, { timeline: [row('他推开门', '', { hands: '把钥匙放进口袋' }), row('他放下背包'), row('他坐下')], axes: { emotion: ['burst'], microact: ['relaxed', 'busyhands'] } });
  expect(out).toContain('语气放松，不用主持腔');
  expect(out).toContain('说话时手上的动作不停');
});

test('D4: 감정 흐름은 「불안 → 안도」를 기본으로 박지 않는다', async ({ page }) => {
  await openMaker(page);
  const mixed = await compose(page, { timeline: THREE, axes: { emotion: ['anx', 'relief'], emotionflow: ['flow'] } });
  expect(mixed).not.toMatch(/焦虑不安|释然/);
  const arc = await compose(page, { timeline: THREE, axes: { emotion: ['anx', 'relief'], emotionflow: ['arc'] } });
  expect(arc).not.toMatch(/紧张不安|释然/);
});

test('D4: 장르가 비슷해도 고르지 않은 내장 프리셋을 기준으로 쓰지 않는다 — 사용자가 고른 프리셋만', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const plan = normalizePlanCard({ duration: '20s', axes: { task: ['t2v'], duration: ['20s'], genre: ['kdrama'], stylepreset: ['docu'], camera: ['B'] } }, null);
    const auto = pickBaselinePreset(plan, 't2v');
    const chosen = pickBaselinePreset(Object.assign({}, plan, { preset: 'kdrama' }), 't2v');
    return { auto: auto ? auto.id : null, chosen: chosen ? chosen.id : null, kept: normalizePlanCard({ preset: 'kdrama', axes: {} }, null).preset || '' };
  });
  expect(r.auto).toBeNull();
  expect(r.chosen).toBe('kdrama');
  expect(r.kept).toBe('kdrama');
});

test('D4: 감정·소리·화질·카메라·언어 축을 비워도 구성본이 통과한다 (작업·길이만 필수)', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(light => {
    const res = validateComposition({ axes: { task: ['t2v'], duration: ['10s'] }, content: { subject: '男人' }, cast: [],
      timeline: [0, 1, 2].map(() => ({ scene: '男人走路', dialog: '', light })) }, 't2v');
    const noDur = validateComposition({ axes: { task: ['t2v'] }, content: {}, cast: [], timeline: [{ scene: '男人走路', dialog: '', light }] }, 't2v');
    return { ok: res.ok, errs: JSON.stringify(res.errors), noDur: noDur.errors.some(e => e.path === '$.axes.duration') };
  }, LIGHT);
  expect(r.ok, r.errs).toBe(true);
  expect(r.noDur).toBe(true);
});

test('D1: 다른 언어 대사를 고르면 한글 점검을 하지 않고, 대사·자막이 그 언어로 나간다 (기본은 한국어 그대로)', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(light => {
    const tl = [0, 1, 2].map(() => ({ scene: '男人微笑', dialog: 'See you tomorrow', light }));
    const en = validateComposition({ axes: { task: ['t2v'], duration: ['10s'], lang: ['en'], voice: ['calm'], speaker: ['male20'] }, content: { cta: 'Just start' }, cast: [], timeline: tl }, 't2v');
    const ko = validateComposition({ axes: { task: ['t2v'], duration: ['10s'] }, content: {}, cast: [], timeline: tl }, 't2v');
    const zhCta = validateComposition({ axes: { task: ['t2v'], duration: ['10s'], lang: ['ko'], textgen: ['slogan'] }, content: { cta: '今天半价' }, cast: [], timeline: tl.map(t => Object.assign({}, t, { dialog: '' })) }, 't2v');
    return { en: en.ok, enErrs: JSON.stringify(en.errors), ko: ko.ok, zhCta: zhCta.ok };
  }, LIGHT);
  expect(r.en, r.enErrs).toBe(true);
  expect(r.ko).toBe(false);          // 언어를 안 고르면 기본 한국어 — 영어 대사는 lang 을 고르라고 알린다
  expect(r.zhCta).toBe(false);       // 화면 글자를 중국어로 옮겨 적는 실수는 막는다
  const out = await compose(page, { timeline: [row('他挥手', 'See you tomorrow'), row('他转身'), row('他离开')], axes: { lang: ['en'], textgen: ['subtitle'] } });
  expect(out).toContain('英文字幕');
  expect(out).not.toContain('韩文');
  expect(cutLines(out)[0]).toContain('台词语言：英语，自然的美式口音');
  const koOut = await compose(page, { timeline: [row('他挥手', '내일 봐'), row('他转身'), row('他离开')], axes: { textgen: ['subtitle'] } });
  expect(koOut).toContain('韩文字幕');                        // 기본은 한국어 그대로
  expect(cutLines(koOut)[0]).toContain('韩语，自然的首尔口音');
});

test('D5: 구성본의 컷 수가 기본안과 달라도 통과하고, 컷별 길이가 있으면 불균등하게 그대로 쓴다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(light => {
    const cut = (sec) => Object.assign({ scene: '男人走路', dialog: '', light }, sec ? { sec } : {});
    const three = validateComposition({ axes: { task: ['t2v'], duration: ['20s'] }, content: {}, cast: [], timeline: [cut(2), cut(9), cut(9)] }, 't2v');
    const tooMany = validateComposition({ axes: { task: ['t2v'], duration: ['30s'] }, content: {}, cast: [], timeline: Array.from({ length: 31 }, () => cut()) }, 't2v');
    const badSecs = validateComposition({ axes: { task: ['t2v'], duration: ['20s'] }, content: {}, cast: [], timeline: [cut(2), cut(3), cut(4)] }, 't2v');
    const c = {}; AI_CONTENT_FIELDS.forEach(f => { c[f] = ''; });
    applyAIComposition({ axes: { task: ['t2v'], duration: ['20s'] }, content: c, cast: [], timeline: three.value.timeline });
    const plan = currentDurationPlan();
    const out = buildPrompt();
    applyAIComposition({ axes: { task: ['t2v'], duration: ['20s'] }, content: c, cast: [], timeline: badSecs.value.timeline });
    const even = currentDurationPlan().slots;
    return { ok: three.ok, errs: JSON.stringify(three.errors), secs: three.value.timeline.map(t => t.sec), tooMany: tooMany.ok, badOk: badSecs.ok,
      badSecs: badSecs.value.timeline.map(t => t.sec || 0), count: plan.count, slots: plan.slots, rows: document.querySelectorAll('#timelineWrap .tl-row').length,
      lines: out.split('\n').filter(l => l.startsWith('镜头')).map(l => l.split('：')[0]), even };
  }, LIGHT);
  expect(r.ok, r.errs).toBe(true);
  expect(r.secs).toEqual([2, 9, 9]);
  expect(r.tooMany).toBe(false);                 // 한 컷 1초 이상 — 30초 영상이면 30컷까지
  expect(r.badOk).toBe(true);                    // 합이 안 맞는 컷 길이는 막지 않고 버린다 → 균등 분할
  expect(r.badSecs).toEqual([0, 0, 0]);
  expect(r.count).toBe(3);
  expect(r.slots).toEqual(['0-2', '2-11', '11-20']);
  expect(r.rows).toBe(3);
  expect(r.lines).toEqual(['镜头 1(0-2秒)', '镜头 2(2-11秒)', '镜头 3(11-20秒)']);
  expect(r.even).toEqual(['0-6', '6-13', '13-20']);
});

/* 2026-12-15 2회차 채점 3: 채운 컷이 있으면 길이를 손으로 바꿔도 컷 수는 채운 컷 수 그대로 (기본안으로 늘려 빈 컷을 덧붙이지 않는다).
   빈 타임라인이면 예전처럼 기본안 */
test('D5: 사용자가 길이를 손으로 바꾸면 채운 컷은 그대로(빈 컷 덧붙이지 않음), 비었으면 기본안 · 정해 준 편 길이는 4초 편도 그대로', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(light => {
    const c = {}; AI_CONTENT_FIELDS.forEach(f => { c[f] = ''; });
    applyAIComposition({ axes: { task: ['t2v'], duration: ['20s'] }, content: c, cast: [], timeline: [0, 1].map(() => ({ scene: '男人走路', dialog: '', light })) });
    const before = currentDurationPlan().count;
    toggleOpt('duration', '15s');
    const after = currentDurationPlan().count;
    contentInput.timeline = [];
    toggleOpt('duration', '20s');
    const empty = currentDurationPlan().count === stageCountForSeconds(20);
    const parts = splitVideoParts(49, [45, 4], MV_PART_MAX).map(p => p.seconds);
    return { before, after, empty, parts };
  }, LIGHT);
  expect(r.before).toBe(2);
  expect(r.after).toBe(2);
  expect(r.empty).toBe(true);
  expect(r.parts).toEqual([45, 4]);
});

test('D2: 편 영상·노래 영상에 「다른 편과 같은 옷」·「절 절제/후렴 터뜨림」을 박지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(light => {
    const c = {}; AI_CONTENT_FIELDS.forEach(f => { c[f] = ''; });
    c.subject = '女生'; c.event = '她在雪夜等人';
    applyAIComposition({ axes: { task: ['t2v'], duration: ['10s'] }, content: c, cast: [], timeline: [0, 1, 2].map(() => ({ scene: '女生站着', dialog: '', light })) });
    setMakerPartInfo({ part: 2, parts: 3 });
    setMakerSongPart({ seconds: 10, from: 30, to: 40, lyrics: ['첫 줄', '', ''] });
    return buildPrompt();
  }, LIGHT);
  expect(out).toContain('本段是全片3段中的第2段');
  expect(out).not.toContain('人物和服装与其他各段相同');
  expect(out).not.toContain('主歌收着拍');
  expect(out).toContain('画面情绪、剪辑点和镜头运动跟着歌走');
});

test('D11: 역할 「무당」과 「상담사」가 따로 나간다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({
    mudang: SPEAKER_ROLE_OPTS.find(o => o.k === 'mudang').value,
    counselor: (SPEAKER_ROLE_OPTS.find(o => o.k === 'counselor') || {}).value
  }));
  expect(r.mudang).toBe('巫师');
  expect(r.counselor).toBe('咨询师');
});

test('구성 AI 계약: 필수 축 강제·정확한 컷 수·한국어 고정 문구가 없고, 기본안·사용자 언어 따르기가 적혀 있다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const contract = buildAIAllowedContract('t2v');
    return { req: contract.requirements.join('\n'), sys: AI_SYSTEM_CONTRACT.join('\n'), tool: JSON.stringify(buildCompositionTool('t2v')) };
  });
  expect(r.req).not.toContain('Return every applicable core axis');
  expect(r.req).not.toContain('must equal stageCountByDuration');
  expect(r.req).not.toContain('Only dialog values and content.cta are Korean');
  expect(r.req).toContain('content.constraint');
  expect(r.sys).not.toContain('결과물은 항상 한국 시청자 대상');
  expect(r.sys).toContain('사용자가 다른 언어');
  expect(r.tool).toContain('"sec"');
});
