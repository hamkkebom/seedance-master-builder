import { test, expect } from '@playwright/test';
import { openMaker, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/*
 * buildPrompt 스냅샷 — 프리셋을 적용했을 때 나오는 중국어 프롬프트 원문을 저장해 두고 비교한다.
 * 프롬프트 조립 코드를 고쳤는데 결과가 달라졌으면 실패한다.
 * 의도한 변경이면: cd maker-tests && npm run test:update 로 스냅샷을 새로 만들고 차이를 확인한 뒤 커밋한다.
 */
const FULL_PRESETS = ['travel', 'ad', 'saju_v3', 'kdrama', 'horror', 'livecomm', 'ad_ytshorts', 'ad_promo_sale', 'ad_brand_story', 'mv_trailer', 'mv_kfantasy', 'mv_docu'];
const BASIC_PRESETS = ['drama', 'ad_ugc'];

async function promptFor(page, presetId, mode) {
  await openMaker(page);
  return page.evaluate(([id, which]) => {
    const preset = BUILTIN_PRESETS.find(item => item.id === id);
    if (!preset) throw new Error(`프리셋 없음: ${id}`);
    applySelection(Object.assign({ axes: preset[which] }, preset.params ? { params: preset.params } : {}));
    renderPrompt();
    return buildPrompt();
  }, [presetId, mode]);
}

for (const id of FULL_PRESETS) {
  test(`프리셋 ${id} (세부 확장) 프롬프트`, async ({ page }) => {
    expect(await promptFor(page, id, 'full')).toMatchSnapshot(`${id}-full.txt`);
  });
}
for (const id of BASIC_PRESETS) {
  test(`프리셋 ${id} (기본) 프롬프트`, async ({ page }) => {
    expect(await promptFor(page, id, 'basic')).toMatchSnapshot(`${id}-basic.txt`);
  });
}

test('콘텐츠·타임라인·직접 입력 길이를 채운 프롬프트', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    const preset = BUILTIN_PRESETS.find(item => item.id === 'saju_v3');
    applySelection({ axes: preset.full });
    setMakerDurationSeconds(23);
    setMakerRatio('9:16');
    const fill = (id, value) => { const el = document.getElementById(id); if (el) el.value = value; };
    fill('ci_subject', '韩国年轻情侣与女方父母');
    fill('ci_event', '父亲反对后因사주천궁的궁합结果转为支持');
    fill('ci_scene', '白天的韩国家庭客厅');
    renderPrompt();
    const rows = document.querySelectorAll('#timelineWrap .tl-row');
    rows[0].querySelector('.tl-scene').value = '父亲站起来指着男友';
    rows[0].querySelector('.tl-dialog').value = '이 결혼 절대 허락 못한다!';
    rows[1].querySelector('.tl-scene').value = '手机屏幕显示사주천궁';
    rows[1].querySelector('.tl-dialog').value = '두 분 궁합은 천생연분입니다!';
    rows[1].querySelector('.tl-mode').value = 'vo';
    rows[1].querySelector('.tl-sfx').value = '<手机铃声>';
    renderPrompt();
    return buildPrompt();
  });
  expect(text).toContain('이 결혼 절대 허락 못한다!');
  expect(text).toMatchSnapshot('saju-content-23s.txt');
});

/* ---------- Happy Wan 형식 (tool-first 3단계) — 같은 프리셋을 Happy Wan 형식으로 쓴 글. 위 Seedance 스냅샷은 그대로여야 한다 ----------
   AI 키가 없어 대사 뜻풀이（意为）는 붙지 않는다 (붙는 경로는 tool-first.spec.js 가 가짜 응답으로 시험) */
async function happyWanFor(page, presetId, mode) {
  await openMaker(page);
  return page.evaluate(([id, which]) => {
    const preset = BUILTIN_PRESETS.find(item => item.id === id);
    applySelection(Object.assign({ axes: preset[which] }, preset.params ? { params: preset.params } : {}));
    setMakerTool('happy_wan', { source: 'picker', persist: false });
    renderPrompt();
    if (lastPromptTool !== 'happy_wan') throw new Error('Happy Wan 형식으로 쓰지 못함');
    return lastPromptCn;
  }, [presetId, mode]);
}
for (const id of FULL_PRESETS) {
  test(`Happy Wan 형식: 프리셋 ${id} (세부 확장)`, async ({ page }) => {
    expect(await happyWanFor(page, id, 'full')).toMatchSnapshot(`hw-${id}-full.txt`);
  });
}
for (const id of BASIC_PRESETS) {
  test(`Happy Wan 형식: 프리셋 ${id} (기본)`, async ({ page }) => {
    expect(await happyWanFor(page, id, 'basic')).toMatchSnapshot(`hw-${id}-basic.txt`);
  });
}
test('Happy Wan 형식: 콘텐츠·타임라인·23초 (두 사람 한국어 대화 + 내레이션)', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    const preset = BUILTIN_PRESETS.find(item => item.id === 'saju_v3');
    applySelection({ axes: preset.full });
    setMakerDurationSeconds(23);
    setMakerRatio('9:16');
    const fill = (id, value) => { const el = document.getElementById(id); if (el) el.value = value; };
    fill('ci_subject', '韩国年轻情侣与女方父母');
    fill('ci_event', '父亲反对后因사주천궁的궁합结果转为支持');
    fill('ci_scene', '白天的韩国家庭客厅');
    renderPrompt();
    const rows = document.querySelectorAll('#timelineWrap .tl-row');
    rows[0].querySelector('.tl-scene').value = '父亲站起来指着男友';
    rows[0].querySelector('.tl-dialog').value = '이 결혼 절대 허락 못한다!';
    rows[1].querySelector('.tl-scene').value = '手机屏幕显示사주천궁';
    rows[1].querySelector('.tl-dialog').value = '두 분 궁합은 천생연분입니다!';
    rows[1].querySelector('.tl-mode').value = 'vo';
    rows[1].querySelector('.tl-sfx').value = '<手机铃声>';
    setMakerTool('happy_wan', { source: 'picker', persist: false });
    renderPrompt();
    return lastPromptCn;
  });
  expect(text).toContain('「이 결혼 절대 허락 못한다!」');
  expect(text).toMatchSnapshot('hw-saju-content-23s.txt');
});
/* 공식 가이드 원문(高级公式·分镜设计·负向提示)대로 쓰는지 — 2026-12-15 「원문대로 고쳐」 */
test('Happy Wan 형식: 공식 머리말 차례 · 概要 한 문장 · 컷 안 주체·행동→카메라→소리 · Seedance 고정 문장 없음', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    const preset = BUILTIN_PRESETS.find(item => item.id === 'saju_v3');
    applySelection({ axes: preset.full });
    setMakerDurationSeconds(23);
    const fill = (id, value) => { const el = document.getElementById(id); if (el) el.value = value; };
    fill('ci_subject', '韩国年轻情侣与女方父母。');
    fill('ci_event', '父亲反对。后来转为支持');
    renderPrompt();
    const rows = document.querySelectorAll('#timelineWrap .tl-row');
    rows[0].querySelector('.tl-scene').value = '父亲站起来指着男友';
    rows[0].querySelector('.tl-dialog').value = '이 결혼 절대 허락 못한다!';
    rows[0].querySelector('.tl-sfx').value = '<拍桌声>';
    setMakerTool('happy_wan', { source: 'picker', persist: false });
    renderPrompt();
    return lastPromptCn;
  });
  const lines = text.split('\n');
  /* 공식 낱말·차례: 概要 → 整体设定(场景·主体·美学·全局控制) → 分镜设计. 【】 머리는 쓰지 않는다 */
  const at = head => lines.findIndex(l => l === head || l.startsWith(head));
  const order = ['概要：', '整体设定', '场景：', '主体：', '美学：', '全局控制：', '分镜设计', '镜头 1（'].map(at);
  expect(order.every(i => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  for (const old of ['【概述】', '【参考对应】', '【全局设定】', '【分镜】', '美感：']) expect(text).not.toContain(old);
  /* 概要은 한 문장: 끝 말고는 。이 없다 (사용자 글 속 。도 쉼표로) */
  const summary = lines[at('概要：')];
  expect(summary.endsWith('。')).toBe(true);
  expect(summary.slice(0, -1)).not.toMatch(/[。！？]/);
  expect(summary).not.toMatch(/整体情绪|面部表情|全程无生硬跳变/);
  /* 컷 안 차례: 주체·행동 → 카메라 → 대사 → 효과음 */
  const shot = lines[at('镜头 1（')];
  const [act, cam, say, sfx] = ['父亲站起来指着男友', '缓慢向前推近', '「이 결혼 절대 허락 못한다!」', '{拍桌声}'].map(w => shot.indexOf(w));
  expect([act, cam, say, sfx].every(i => i >= 0)).toBe(true);
  expect(act < cam && cam < say && say < sfx).toBe(true);
  /* 원문에 없는 Seedance 틀 고정 문장은 옮기지 않는다 */
  for (const boiler of ['绝不混合', '声音彼此清晰分离', '全程保持该声线', '全程无生硬跳变', '说话人物口型与台词对齐', '旁白为画外音，此时', '全片保持这一外貌不变', '角色 1：']) expect(text).not.toContain(boiler);
});
test('Happy Wan 형식: 노래 영상 편 (가사 시간·@音频1)', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    const preset = BUILTIN_PRESETS.find(item => item.id === 'mv_trailer');
    applySelection({ axes: preset.full });
    setMakerTool('happy_wan', { source: 'picker', persist: false });
    setMakerDurationSeconds(40, 45);
    setMakerSongPart({ seconds: 40, from: 12, to: 52, lyrics: ['노을 진 거리', '너를 기다려', '', '다시 만날 날'], part: 1, parts: 2, timed: true });
    setMakerPartInfo({ part: 1, parts: 2 });
    renderPrompt();
    return lastPromptCn;
  });
  expect(text).toContain('@音频1');
  expect(text).toMatchSnapshot('hw-song-part-40s.txt');
});
