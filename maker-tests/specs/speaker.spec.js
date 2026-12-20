import { test, expect } from '@playwright/test';
import { openMaker, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/*
 * 실제 사용자 대화(2026-11-30)에서 나온 프롬프트 문제를 고정해 둔다.
 *  · 어머니 잔소리에 「他说」, 모든 대사가 한 가지 말투(语气明亮轻快)
 *  · 대사 없는 휴대폰 컷에 AI가 대사를 지어 넣음
 *  · 장면을 직접 쓴 컷에 감정 축 문장이 끼어듦
 *  · 「特写」인 컷에 다른 화면 크기가 덧붙음
 *  · 끝 상태가 마지막 장면을 거의 그대로 되풀이
 *  · 끝 내레이션을 남녀 주인공이 함께
 */
async function build(page, axes, timeline, content) {
  return page.evaluate(([axesIn, rows, contentIn]) => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    applySelection({ axes: Object.assign({}, p.full, axesIn) });
    if (contentIn) Object.entries(contentIn).forEach(([id, v]) => { const el = document.getElementById(id); if (el) { el.value = v; el.dispatchEvent(new Event('input')); } });
    renderPrompt();
    (rows || []).forEach((row, i) => {
      Object.entries(row).forEach(([cls, value]) => {
        const input = document.querySelectorAll('.tl-row')[i].querySelector('.tl-' + cls);
        input.value = value;
        input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'));
      });
    });
    renderPrompt();
    return buildPrompt();
  }, [axes, timeline, content]);
}
const cutLines = out => out.split('\n').filter(line => line.startsWith('镜头'));

test('컷마다 적은 말하는 사람으로 부르고, 화자가 여럿이면 한 가지 말투를 모든 대사에 붙이지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, {}, [
    { scene: '母亲站在厨房门口', dialog: '언제 결혼할 거니', speaker: '民俊的母亲' },
    { scene: '女咨询师坐在桌前', dialog: '올해 좋은 인연이 와요', speaker: '女咨询师' },
    { scene: '民俊低头看手机', dialog: '진짜요?', speaker: '民俊' },
    { scene: '民俊和瑞妍并肩站着', dialog: '우리 이제 시작이야', speaker: '民俊和瑞妍齐声', mode: 'vo' },
  ]);
  const cuts = cutLines(out);
  expect(cuts[0]).toContain('民俊的母亲说');
  expect(cuts[0]).not.toContain('他说');
  expect(cuts[1]).toContain('女咨询师说');
  expect(cuts[2]).toContain('民俊说');
  expect(cuts[3]).toContain('画外音旁白（民俊和瑞妍齐声');
  const voiceText = await page.evaluate(() => { const k = (state.voice || [])[0]; const o = k && AXES.find(a => a.id === 'voice').options.find(x => x.k === k); return o ? o.value : ''; });
  if (voiceText) cuts.forEach(c => expect(c).not.toContain(voiceText));
});

test('말하는 사람을 비우면 예전처럼 他说/她说로 나간다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, {}, [{ scene: '他坐在窗边', dialog: '안녕하세요' }]);
  expect(cutLines(out)[0]).toMatch(/[他她]说：/);
});

test('장면을 직접 쓴 컷에는 감정 축 문장을 끼워 넣지 않는다', async ({ page }) => {
  await openMaker(page);
  const emo = await page.evaluate(() => AXES.find(a => a.id === 'emotion').options[0].k);
  const out = await build(page, { emotion: [emo] }, [{ scene: '母亲皱着眉头唠叨' }, { scene: '他叹气' }, { scene: '他看手机' }]);
  const emoText = await page.evaluate(k => AXES.find(a => a.id === 'emotion').options.find(o => o.k === k).value, emo);
  cutLines(out).forEach(c => expect(c).not.toContain(emoText));
});

test('컷 카메라에 화면 크기를 적었으면 화면 크기 흐름을 덧붙이지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, {}, [{ scene: '四个人站在门口', cam: '特写，镜头固定' }, { scene: '他坐下' }]);
  const first = cutLines(out)[0];
  expect(first).toContain('特写');
  expect(first).not.toMatch(/全景|中景|近景|远景/);
});

test('끝 상태가 마지막 장면과 거의 같으면 되풀이하지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, { duration: ['10s'] }, [{ scene: '他走进咖啡馆' }, { scene: '他坐下' }, { scene: '两人相视而笑，手牵着手走向远方' }], { ci_ending: '两人相视而笑，手牵手走向远方' });
  const last = cutLines(out).pop();
  expect(last.split('相视而笑').length - 1).toBe(1);
});

test('기획 카드에 대사가 있으면, 카드에서 대사를 비운 컷에 AI가 지은 대사를 넣지 않는다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const ai = {
      axes: Object.assign({}, p.full, { duration: ['10s'] }),
      content: { subject: '30岁男人', event: '他看手机', scene: '客厅', amb: '客厅里电视的声音' },
      timeline: [
        { scene: '母亲唠叨', dialog: '언제 결혼할 거니', speaker: '民俊的母亲', cam: '', narration: false, light: '窗外的自然光照在脸上', sfx: '', hands: '' },
        { scene: '他看手机屏幕', dialog: '사주천궁에서 상담받아 보세요', speaker: '女咨询师', cam: '', narration: false, light: '窗外的自然光照在脸上', sfx: '', hands: '' },
        { scene: '咨询师微笑', dialog: '좋은 인연이 와요', speaker: '女咨询师', cam: '', narration: false, light: '窗外的自然光照在脸上', sfx: '', hands: '' },
      ]
    };
    const cut = (scene, dialog) => ({ scene, dialog, narration: false, camera: '', light: '', sound: '' });
    const plan = { axes: {}, cuts: [cut('엄마 잔소리', '언제 결혼할 거니'), cut('휴대폰 화면', ''), cut('상담사', '좋은 인연이 와요')] };
    const res = enforcePlanOnComposition(ai, (p.full.task || ['t2v'])[0], plan, p.full);
    return { rows: res.value.timeline.map(t => ({ dialog: t.dialog, speaker: t.speaker || '' })), errs: JSON.stringify(res.errors).slice(0, 600) };
  });
  expect(r.rows[1].dialog, r.errs).toBe('');
  expect(r.rows[1].speaker).toBe('');
  expect(r.rows[0].speaker).toBe('民俊的母亲');
});

/* 목소리 설정(【人物声音设定】)이 컷의 말하는 사람과 같은 이름을 쓴다 — 대사는 「民俊的母亲说」인데
   목소리는 「角色 1：男朋友」면 모델이 어느 목소리가 누구인지 알 수 없다 */
const voiceBlock = out => (out.split('【人物声音设定】')[1] || '').split('\n\n')[0];

test('화자 여럿(역할 축)일 때 목소리 설정이 컷의 말하는 사람 이름을 쓰고, 성별이 맞는 역할에 짝짓는다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, { speakerflow: ['2'], sp1_role: ['bf'], sp1_char: ['male20', 'calmV'], sp2_role: ['gf'], sp2_char: ['fem40', 'warmV'] }, [
    { scene: '母亲站在厨房门口', dialog: '언제 결혼할 거니', speaker: '民俊的母亲' },
    { scene: '民俊叹气', dialog: '알았어요', speaker: '民俊' },
    { scene: '两人对视', dialog: '같이 가자', speaker: '民俊和母亲齐声', mode: 'vo' },
  ]);
  const block = voiceBlock(out);
  expect(block).toMatch(/角色 \d：民俊（二十多岁男性/);
  expect(block).toMatch(/角色 \d：民俊的母亲（四十多岁女性/);
  expect(block).not.toContain('齐声');                       // 함께 말하기는 목소리 하나가 아니다
  expect(block).toContain('2 种声音');
});

test('화자 칸이 하나인데 컷에 말하는 사람이 여럿이면 「한 목소리로 끝까지」라고 하지 않고 사람마다 나눈다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, { speakerflow: ['none'], speaker: ['fem40', 'warmV'] }, [
    { scene: '母亲唠叨', dialog: '언제 결혼할 거니', speaker: '民俊的母亲' },
    { scene: '咨询师微笑', dialog: '좋은 인연이 와요', speaker: '男咨询师' },
  ]);
  const block = voiceBlock(out);
  expect(block).not.toContain('全程保持该声线');
  expect(block).toMatch(/民俊的母亲（四十多岁女性/);
  expect(block).toContain('男咨询师');
});

test('컷에 말하는 사람을 안 적었으면 목소리 설정은 예전 그대로다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, { speakerflow: ['2'], sp1_role: ['bf'], sp1_char: ['male20'], sp2_role: ['gf'], sp2_char: ['fem20'] }, [{ scene: '他笑', dialog: '안녕' }]);
  expect(voiceBlock(out)).toMatch(/角色 1：男朋友/);
});

/* 이름만으로 남녀를 모르면(民俊·瑞妍) 나온 순서대로 짝지어, 여자가 먼저 말하면 남자 목소리에 붙었다.
   말하는 사람 칸의 （女）/（男） 표시, 또는 주체 글의 설명으로 성별을 알아낸다. 표시는 프롬프트에 나가지 않는다 */
const ROLES = { speakerflow: ['2'], sp1_role: ['bf'], sp1_char: ['male20', 'calmV'], sp2_role: ['gf'], sp2_char: ['fem20', 'warmV'] };
test('말하는 사람 칸의 （女）·（男） 표시로 성별이 맞는 목소리에 짝짓고, 프롬프트에는 이름만 나간다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, ROLES, [
    { scene: '她看着窗外', dialog: '오늘 만날 수 있을까', speaker: '瑞妍（女）' },
    { scene: '他走进来', dialog: '늦어서 미안해', speaker: '民俊（男）' },
  ]);
  const block = voiceBlock(out);
  expect(block).toMatch(/瑞妍（二十多岁女性/);
  expect(block).toMatch(/民俊（二十多岁男性/);
  expect(cutLines(out)[0]).toContain('瑞妍说');
  expect(out).not.toMatch(/瑞妍（女）|民俊（男）/);
});

test('표시가 없어도 주체 글에 적힌 설명으로 성별을 알아낸다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, ROLES, [
    { scene: '她看着窗外', dialog: '오늘 만날 수 있을까', speaker: '瑞妍' },
    { scene: '他走进来', dialog: '늦어서 미안해', speaker: '民俊' },
  ], { ci_subject: '瑞妍（二十多岁的韩国女人）和民俊（三十岁的韩国男人）' });
  const block = voiceBlock(out);
  expect(block).toMatch(/瑞妍（二十多岁女性/);
  expect(block).toMatch(/民俊（二十多岁男性/);
});
