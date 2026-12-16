import { test, expect } from '@playwright/test';
import { openMaker, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 👥 인물표: 말하는 사람을 한 번만 정하면 목소리 설정과 컷 대사가 같은 이름·같은 목소리로 나간다.
   인물표가 있으면 성별·목소리를 짐작하지 않는다. 비어 있으면 예전 방식 그대로 */
const cutLines = out => out.split('\n').filter(line => line.startsWith('镜头'));
const voiceBlock = out => (out.split('【人物声音设定】')[1] || '').split('\n\n')[0];
const LIGHT = '窗外的自然光照在脸上';
const row = (scene, dialog, speaker, narration = false) => ({ scene, dialog, speaker, cam: '', narration, light: LIGHT, sfx: '', hands: '' });

async function compose(page, { cast, timeline, axes = {} }) {
  return page.evaluate(([castIn, rows, axesIn]) => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
    content.subject = '民俊和瑞妍';
    applyAIComposition({ axes: Object.assign({}, p.full, { duration: ['10s'] }, axesIn), content, cast: castIn, timeline: rows });
    return buildPrompt();
  }, [cast, timeline, axes]);
}

test('인물표가 있으면 목소리 설정이 표에서 나오고, 목소리 축의 역할(男朋友·女朋友)은 쓰지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, {
    cast: [{ name: '瑞妍', gender: 'f', voice: '二十多岁，声音明亮，语速偏快' }, { name: '民俊', gender: 'm', voice: '三十岁，声音低沉，语速偏慢' }],
    timeline: [row('她看着窗外', '오늘 만날 수 있을까', '瑞妍'), row('他走进来', '늦어서 미안해', '民俊'), row('两人并肩', '우리 이제 시작이야', '民俊和瑞妍齐声', true)],
  });
  const block = voiceBlock(out);
  expect(block).toContain('角色 1：瑞妍（女声，二十多岁，声音明亮，语速偏快）');
  expect(block).toContain('角色 2：民俊（男声，三十岁，声音低沉，语速偏慢）');
  expect(block).toContain('2 种声音');
  expect(block).not.toMatch(/男朋友|女朋友/);              // 프리셋의 역할 축은 인물표에 밀린다
  const cuts = cutLines(out);
  expect(cuts[0]).toContain('瑞妍说');
  expect(cuts[1]).toContain('民俊说');
  expect(cuts[2]).toContain('画外音旁白（民俊和瑞妍齐声');
});

test('인물표에 한 사람뿐이면 컷에 말하는 사람을 안 적어도 그 이름으로 부른다', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, {
    cast: [{ name: '女咨询师', gender: 'f', voice: '四十多岁，声音温暖' }],
    timeline: [row('她坐在桌前', '안녕하세요', ''), row('她微笑', '', ''), row('她点头', '', '')],
    axes: { speakerflow: ['none'] },
  });
  expect(cutLines(out)[0]).toContain('女咨询师说');
  expect(voiceBlock(out)).toContain('女咨询师（女声，四十多岁，声音温暖） — 全程保持该声线');
});

test('인물표에 없는 사람이 컷에서 말하면 목소리 설정에 이름이 추가된다', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, {
    cast: [{ name: '民俊', gender: 'm', voice: '三十岁，声音低沉' }],
    timeline: [row('母亲站在门口', '언제 결혼할 거니', '民俊的母亲'), row('他叹气', '알았어요', '民俊'), row('他看手机', '', '')],
  });
  const block = voiceBlock(out);
  expect(block).toContain('民俊（男声，三十岁，声音低沉）');
  expect(block).toContain('民俊的母亲（女声）');             // 이름에서 성별을 알 수 있으면 성별이라도 적는다
});

test('인물표 편집 칸: 인물을 추가해 이름·성별·목소리를 적으면 프롬프트에 바로 반영되고, 빼면 예전 방식으로 돌아간다', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    applySelection({ axes: Object.assign({}, p.full) });
    renderPrompt();
  });
  await page.evaluate(() => { document.getElementById('castWrap').scrollIntoView(); });
  expect(await page.evaluate(() => buildPrompt())).toMatch(/角色 1：男朋友/);
  await page.evaluate(() => addCastRow());
  /* 「콘텐츠 입력」 칸은 접혀 있을 수 있으므로 값을 넣고 입력 이벤트를 직접 보낸다 (타임라인 시험과 같은 방식) */
  await page.evaluate(() => {
    const set = (sel, value, type) => { const el = document.querySelector('#castWrap ' + sel); el.value = value; el.dispatchEvent(new Event(type)); };
    set('.cast-name', '民俊的母亲', 'input'); set('.cast-gender', 'f', 'change'); set('.cast-voice', '五十多岁，声音温暖', 'input');
  });
  const withCast = await page.evaluate(() => buildPrompt());
  expect(voiceBlock(withCast)).toContain('民俊的母亲（女声，五十多岁，声音温暖）');
  expect(voiceBlock(withCast)).not.toContain('男朋友');
  expect(await page.locator('#castNameList option').first().getAttribute('value')).toBe('民俊的母亲');   // 컷의 말하는 사람 목록
  await page.evaluate(() => removeCastRow(0));
  expect(await page.evaluate(() => buildPrompt())).toMatch(/角色 1：男朋友/);
});

test('구성 검증: 인물표는 없어도 되고, 있으면 정리된다(성별 표기·중복·표시 제거). 한국어 이름은 거절한다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(light => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const base = () => ({
      axes: Object.assign({}, p.full, { duration: ['10s'], fxpreset: [] }),
      content: { subject: '民俊和瑞妍', event: '他们见面', scene: '咖啡馆', amb: '咖啡馆里的轻声交谈' },
      timeline: [0, 1, 2].map(() => ({ scene: '两人对视', dialog: '', cam: '', narration: false, light, sfx: '', hands: '' })),
    });
    const task = (p.full.task || ['t2v'])[0];
    const none = validateComposition(base(), task);
    const some = validateComposition(Object.assign(base(), { cast: [{ name: '瑞妍（女）', gender: '여', voice: '声音明亮。' }, { name: '瑞妍', gender: 'f', voice: '' }, { name: '', gender: 'm', voice: 'x' }] }), task);
    const ko = validateComposition(Object.assign(base(), { cast: [{ name: '서연', gender: 'f', voice: '' }] }), task);
    return { none: [none.ok, none.value.cast], some: [some.ok, some.value.cast], ko: ko.ok, errs: JSON.stringify(none.errors).slice(0, 300) };
  }, LIGHT);
  expect(r.none, r.errs).toEqual([true, []]);
  expect(r.some).toEqual([true, [{ name: '瑞妍', gender: 'f', voice: '声音明亮' }]]);
  expect(r.ko).toBe(false);
});

test('기획 카드: 대화에서 받은 인물표(한국어)를 정리해 카드에 보여 준다', async ({ page }) => {
  await openMaker(page);
  const cast = await page.evaluate(() => normalizePlanCard({ cast: [{ name: '민준 엄마', gender: '여자', voice: '50대, 따뜻하고 느린 목소리' }, { name: '', gender: '남' }, { name: '민준', gender: 'm', voice: '' }] }, null).cast);
  expect(cast).toEqual([{ name: '민준 엄마', gender: '여', voice: '50대, 따뜻하고 느린 목소리' }, { name: '민준', gender: '남', voice: '' }]);
});

/* ===== 2026-12-02 기획·프롬프트 점검에서 나온 문제 ===== */
const PEOPLE = [{ name: '民俊', gender: 'm', voice: '三十岁，声音低沉' }, { name: '瑞妍', gender: 'f', voice: '二十多岁，声音明亮' }];

test('검증: 인물표가 있으면 옛 화자 축·말하는 주체 칸을 걷어 내고, 화자 특성 축이 없어도 통과한다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(([light, people]) => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const axes = Object.assign({}, p.full, { duration: ['10s'], fxpreset: [] });
    const make = (cast, drop) => {
      const a = Object.assign({}, axes); (drop || []).forEach(id => delete a[id]);
      return validateComposition({ axes: a, cast, content: { subject: '民俊和瑞妍', event: '他们见面', scene: '咖啡馆', amb: '咖啡馆里的轻声交谈', speaker: '民俊' },
        timeline: [['안녕', '民俊'], ['반가워', '瑞妍'], ['', '']].map(([dialog, speaker]) => ({ scene: '两人坐着', dialog, speaker, cam: '', narration: false, light, sfx: '', hands: '' })) }, 't2v');
    };
    const withCast = make(people);
    const bare = make(people, ['speaker', 'speakerflow', 'sp1_role', 'sp1_char', 'sp2_role', 'sp2_char', 'voice']);
    const noCast = make([], ['speaker', 'speakerflow', 'sp1_role', 'sp1_char', 'sp2_role', 'sp2_char']);
    return {
      ok: withCast.ok, errs: JSON.stringify(withCast.errors).slice(0, 300),
      left: Object.keys(withCast.value.axes).filter(id => /^(speaker|speakerflow|sp\d_)/.test(id)), noun: withCast.value.content.speaker || '',
      bare: bare.ok, bareErrs: JSON.stringify(bare.errors).slice(0, 300), noCast: noCast.ok
    };
  }, [LIGHT, PEOPLE]);
  expect(r.ok, r.errs).toBe(true);
  expect(r.left).toEqual([]);
  expect(r.noun).toBe('');
  expect(r.bare, r.bareErrs).toBe(true);      // 인물이 둘이면 말투 축도 필수가 아니다
  expect(r.noCast).toBe(false);               // 인물표가 없으면 예전 규칙 그대로 (화자 특성 필수)
});

/* 2026-12-15 자유 기획 결정(D2): 【保持一致】(장면·조명 유지, 인물·소품 수 고정) 고정 블록을 없앴다 — 유지할 것은 기획이 제약 칸에 적는다 */
test('장소가 바뀌든 안 바뀌든 「장면을 끝까지 유지」 고정 블록을 붙이지 않는다', async ({ page }) => {
  await openMaker(page);
  const moved = await compose(page, { cast: PEOPLE, timeline: [row('民俊坐在客厅的沙发上', '', ''), row('民俊走进咖啡馆', '', ''), row('瑞妍抬头微笑', '', '')] });
  expect(moved).not.toContain('场景、光线方向全程稳定');
  expect(moved).not.toContain('【保持一致】');
  const stay = await compose(page, { cast: PEOPLE, timeline: [row('民俊坐在客厅的沙发上', '', ''), row('民俊拿起手机', '', ''), row('民俊微笑', '', '')] });
  expect(stay).not.toContain('【保持一致】');
  expect(stay).not.toContain('人物与道具数量固定');
});

test('감정 흐름 문장: 밝은 감정만 골랐으면 「불안에서 시작」이라고 하지 않고, 어두운 감정만 골랐으면 「안도로 끝」이라고 하지 않는다', async ({ page }) => {
  await openMaker(page);
  const tl = [row('民俊看着窗外', '', ''), row('民俊微笑', '', ''), row('民俊点头', '', '')];
  const flowOf = out => (out.split('【情绪转折】')[1] || '').split('\n')[0];
  const bright = flowOf(await compose(page, { cast: [], timeline: tl, axes: { emotion: ['flutter', 'joy'], emotionflow: ['arc'] } }));
  expect(bright).toContain('逐步变得更加明亮温暖');
  expect(bright).not.toMatch(/紧张不安|焦虑不安/);
  const dark = flowOf(await compose(page, { cast: [], timeline: tl, axes: { emotion: ['anx', 'fear'], emotionflow: ['arc'] } }));
  expect(dark).toContain('逐步变得更加紧绷沉重');
  expect(dark).not.toContain('释然');
  const mixed = flowOf(await compose(page, { cast: [], timeline: tl, axes: { emotion: ['anx', 'relief'], emotionflow: ['arc'] } }));
  expect(mixed).not.toMatch(/紧张不安|释然/);   // 2026-12-15(D4): 어둡고 밝은 감정이 함께여도 「불안 → 안도」를 박지 않는다
  expect(mixed).toContain('随剧情按阶段自然过渡');
});

test('두 사람이 함께 나오는 마지막 컷에는 자동 클로즈업을 붙이지 않는다 (직접 적은 화면 크기는 그대로)', async ({ page }) => {
  await openMaker(page);
  const auto = await compose(page, { cast: PEOPLE, timeline: [row('民俊走进来', '', ''), row('瑞妍抬头', '', ''), row('民俊和瑞妍相视而笑', '', '')] });
  expect(cutLines(auto)[2]).not.toMatch(/特写/);
  const solo = await compose(page, { cast: PEOPLE, timeline: [row('民俊走进来', '', ''), row('瑞妍抬头', '', ''), row('瑞妍微笑', '', '')] });
  expect(cutLines(solo)[2]).toMatch(/特写/);                 // 한 사람 컷은 예전처럼 가깝게
  const manual = await compose(page, { cast: PEOPLE, timeline: [row('民俊走进来', '', ''), row('瑞妍抬头', '', ''), Object.assign(row('民俊和瑞妍相视而笑', '', ''), { cam: '双人特写' })] });
  expect(cutLines(manual)[2]).toContain('双人特写');
});

/* ===== 고정값 점검(2026-12-02): 퀄리티용은 그대로, 기획 내용과 부딪히는 것만 ===== */
test('음악 장르를 안 정해도 빈 자리표시(<描述>)가 프롬프트에 나가지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await compose(page, { cast: [], timeline: [row('民俊看着窗外', '', ''), row('民俊微笑', '', ''), row('民俊点头', '', '')], axes: { audio: ['amb', 'mus'], musicgenre: [], fxpreset: [] } });
  expect(out).toContain('音乐：与画面情绪相符的背景音乐');      // 2026-12-15(D4): 「잔잔하게·작게」를 박지 않는다
  expect(out).not.toContain('音量很低');
  expect(out).not.toContain('<描述>');
});

test('프리셋의 조명은 코드가 채워 넣지 않는다 — 컷마다 빛을 적으므로 그 빛을 따른다 (심도·구도 같은 나머지 화면 조합은 그대로 채움)', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(light => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const base = baselineAxesOf(p);
    const plan = normalizePlanCard({ duration: '10s', axes: { task: ['t2v'], duration: ['10s'], lang: ['none'] } }, null);
    const ai = {
      axes: { task: ['t2v'], duration: ['10s'], lang: ['none'], emotion: ['joy'] }, cast: [],
      content: { subject: '民俊', event: '他看手机', scene: '客厅', amb: '房间里安静的环境声' },
      timeline: [0, 1, 2].map(() => ({ scene: '民俊坐着', dialog: '', cam: '', narration: false, light, sfx: '', hands: '' }))
    };
    const res = enforcePlanOnComposition(ai, 't2v', plan, base);
    return { base: base.lighting, enforced: res.enforced, lighting: res.value.axes.lighting || [], optical: res.value.axes.optical || [], errs: JSON.stringify(res.errors).slice(0, 400) };
  }, LIGHT);
  expect(r.base).toEqual(['golden']);          // 프리셋에는 「황금빛」이 있지만
  expect(r.enforced, r.errs).toBe(true);
  expect(r.lighting).toEqual([]);              // 컷에 빛이 적혀 있으므로 채우지 않는다
  expect(r.optical).toEqual(['dof', 'bokeh']); // 나머지 화면 조합은 그대로
});

/* 2026-12-15 자유 기획 결정(D2): 「여분 인물 없음」 같은 결함 막기 문장은 늘 붙이지 않는다 — 군중이 필요한 기획도 있다. 필요하면 제약 칸으로 */
test('인물 수와 상관없이 「여분의 인물 없음」·「컷에 적힌 인물만」을 박지 않는다', async ({ page }) => {
  await openMaker(page);
  const tl = [row('民俊走进来', '', ''), row('瑞妍抬头', '', ''), row('瑞妍微笑', '', '')];
  const many = await compose(page, { cast: PEOPLE, timeline: tl });
  expect(many).not.toContain('除镜头描述中写明的人物外不出现其他人物');
  expect(many).not.toContain('无多余人物');
  const none = await compose(page, { cast: [], timeline: tl });
  expect(none).not.toContain('无多余人物');
});
