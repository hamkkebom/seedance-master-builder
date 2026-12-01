import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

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
