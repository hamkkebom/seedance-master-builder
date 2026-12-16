import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMaker, blockNetwork, passGate, MAKER_URL, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 2026-12-15 독립 채점(1차)에서 나온 Happy Wan 결함을 그 채점의 실제 구성(S1·S3·S4·S5)으로 다시 만든다.
   고침마다 공식 가이드(중국어 원문) 자리를 적는다 — p1:125 처럼 원문 줄 번호 */
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-grading');
const comp = name => JSON.parse(readFileSync(join(FIX, `${name}_composer.json`), 'utf8'));
const count = (text, word) => text.split(word).length - 1;

async function apply(page, candidate, tool = 'happy_wan') {
  return page.evaluate(([c, t]) => {
    setMakerTool(t, { source: 'picker', render: false });
    applyAIComposition(c);
    const text = lastPromptCn, facts = JSON.parse(JSON.stringify(lastPromptFacts));
    const notes = Array.from(document.querySelectorAll('#formatMemo div')).map(d => d.textContent).join('\n');
    return { text, facts, notes, seedance: buildPrompt() };
  }, [candidate, tool]);
}
const lineOf = (text, word) => text.split('\n').find(line => line.includes(word)) || '';

/* 결함 1 — 원문 p1:125 「每段具体写清…主体、动作、镜头和声音」, p1:141 */
test('결함1: 길이를 직접 입력(25초)으로 바꿔도 컷 내용이 사라지지 않고, 빈 컷을 다른 글로 몰래 채우지 않는다 (경고로 알린다)', async ({ page }) => {
  await openMaker(page);
  await apply(page, comp('S4'));
  const r = await page.evaluate(() => {
    if (!state.duration.has('custom')) toggleOpt('duration', 'custom');
    const el = document.getElementById('durCustomInput'); el.value = '25'; onCustomDurationInput(el); onCustomDurationInput(el, true);
    return { text: lastPromptCn, seedance: buildPrompt(), rows: document.querySelectorAll('#timelineWrap .tl-row').length, warn: document.getElementById('placeholderWarn').innerText, scenes: lastPromptFacts.cuts.map(c => c.scene), scene: contentInput.scene, event: contentInput.event };
  });
  for (const t of [r.text, r.seedance]) {
    expect(t).toContain('김지원 님?');
    expect(t).toContain('네!');
    expect(t).toContain('门把手转动');
  }
  expect(r.rows).toBeGreaterThanOrEqual(5);
  expect(r.scenes.filter(s => s === r.scene || s === r.event)).toEqual([]);
  /* 2회차 채점 3: 채운 컷 수 그대로 — 빈 컷을 덧붙이지 않으므로 채울 자리도 없다 */
  for (const t of [r.text, r.seedance]) expect(t).not.toMatch(/<镜头\d+画面>/);
});

test('결함1: 컷 길이를 정한 기획은 영상 길이를 바꾸면 컷 길이를 그 비율대로 늘이고 줄인다 (박자 유지)', async ({ page }) => {
  await openMaker(page);
  const c = comp('S4');
  c.timeline.forEach((entry, i) => { entry.sec = [4, 8, 6, 6, 6][i]; });
  await apply(page, c);
  const slots = await page.evaluate(() => { setMakerDurationSeconds(15); return currentDurationPlan().slots; });
  expect(slots).toEqual(['0-2', '2-6', '6-9', '9-12', '12-15']);
});

/* 결함 2 — 대표 대사가 이미 컷에 있으면(부호만 달라도) 다시 넣지 않는다 (Seedance 도 같은 버그) */
test('결함2: 대표 대사가 컷 대사와 부호만 다르면 같은 말로 보고 2번 컷에 또 넣지 않는다 — Happy Wan·Seedance 모두', async ({ page }) => {
  await openMaker(page);
  const s1 = await apply(page, comp('S1'));
  for (const t of [s1.text, s1.seedance]) expect(count(t, '아직도 이 우산 쓰네')).toBe(1);
  expect(s1.text).not.toContain('说话人');
  const s3 = await apply(page, comp('S3'));
  for (const t of [s3.text, s3.seedance]) expect(count(t, '하루가 따뜻해져요')).toBe(1);
});

/* 결함 3 — 원문 p5:1853 「在台词前写明说话人与语气」, p5:1966–1967 台词公式（每句）, p5:1970 「方括号内为表演指令，只念引号内的台词」 */
test('결함3: 대사마다 그 줄의 말하는 방식(delivery)을 ［…；说］로 — 말투 축 한 문장을 모든 줄에 복사하지 않고, ［］ 안내는 概要 앞이 아니라 全局控制 에', async ({ page }) => {
  await openMaker(page);
  const c = comp('S1');
  c.timeline[2].delivery = '有点意外，强装平静；轻声试探；语速慢；音量低';
  c.timeline[5].delivery = '惊喜，忍不住笑；带点调侃；语速适中；音量轻';
  const r = await apply(page, c);
  expect(r.text).toContain('秀雅（韩语）［有点意外，强装平静；轻声试探；语速慢；音量低；说］：「오랜만이야.」');
  expect(r.text).toContain('秀雅（韩语）［惊喜，忍不住笑；带点调侃；语速适中；音量轻；说］：「아직도 이 우산 쓰네.」');
  expect(lineOf(r.text, '응… 잘 지냈어?')).not.toContain('［');
  expect(r.text.startsWith('概要：')).toBe(true);
  expect(lineOf(r.text, '全局控制：')).toContain('方括号内为表演指令，只念引号内的台词');
  /* 구성 검증은 delivery 를 받아들인다 */
  const ok = await page.evaluate(candidate => { const v = validateComposition(candidate, 't2v', { skipDialogLength: true }); return v.errors.filter(e => /delivery/.test(e.path)).length; }, c);
  expect(ok).toBe(0);
  /* Seedance 글은 delivery 를 쓰지 않는다 (예전과 같은 글) */
  const plain = await apply(page, comp('S1'), 'seedance_2_5');
  const directed = await apply(page, c, 'seedance_2_5');
  expect(directed.seedance).toBe(plain.seedance);
});

test('결함3: 말하는 사람이 하나여도 말투 축 문장은 대사마다 붙이지 않고 主体 에 한 번만', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const voiceKey = AXES.find(a => a.id === 'voice').options[0].k;
    applySelection({ axes: { task: ['t2v'], duration: ['10s'], lang: ['ko'], voice: [voiceKey] } });
    const rows = document.querySelectorAll('#timelineWrap .tl-row');
    rows[0].querySelector('.tl-scene').value = '女孩看着镜头'; rows[0].querySelector('.tl-dialog').value = '안녕';
    rows[1].querySelector('.tl-scene').value = '女孩挥手'; rows[1].querySelector('.tl-dialog').value = '또 보자';
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return { text: lastPromptCn, voice: AXES.find(a => a.id === 'voice').options[0].value };
  });
  expect(r.text).not.toContain('［');
  expect(count(r.text, r.voice.replace(/^[^：]*：/, '').split('，')[0])).toBe(1);
  expect(lineOf(r.text, '主体：')).toContain(r.voice.replace(/^[^：]*：/, '').split('，')[0]);
});

/* 결함 4 — 원문 p1:76 「参考素材绑定：…对象、参考内容和使用范围」, p1:113–123 */
test('결함4: 参考素材绑定 은 재료마다 실제 쓰임(refbind)으로 — 축 틀 문장·안 채운 자리표시자는 넣지 않고 알린다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    applySelection({ axes: { task: ['r2v'], duration: ['10s'], refmat: ['imgface', 'imgmulti'], subjectdef: ['multisub'] } });
    document.getElementById('ci_subject').value = '';
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    const bare = lastPromptCn;
    const bareNotes = Array.from(document.querySelectorAll('#formatMemo div')).map(d => d.textContent).join('\n');
    document.getElementById('ci_refbind').value = '@图片1：女孩的长相，只参考脸型和发型，服装按文字\n@图片2：店铺Logo，原样保留，不参考背景';
    renderPrompt();
    return { bare, bareNotes, bound: lastPromptCn, seedanceSame: buildPrompt() };
  });
  for (const leak of ['分别定义不同主体', '<图片N>', '<图片N+1>', '<主体>的长相']) expect(r.bare).not.toContain(leak);   // 概要 의 <主体> 는 「채울 곳」 경고용 자리표시자라 남는다
  expect(r.bareNotes).toContain('参考素材绑定');
  expect(r.bound).toContain('参考素材绑定\n');
  expect(r.bound).toContain('@图片1：女孩的长相，只参考脸型和发型，服装按文字');
  expect(r.bound).toContain('@图片2：店铺Logo，原样保留，不参考背景');
  expect(r.bound).not.toContain('分别定义不同主体');
});

/* 결함 5 — 원문 p1:81 主体=身份/外观/服装/道具/关系/音色, p4:1609 一两个, p4:1630 情绪紧贴触发 */
test('결함5: 감정 축 문장을 主体 에 넣지 않고(알림만), 概要 톤은 고른 감정으로 · Seedance 고정 문장 「一到三个」 은 Happy Wan 에 없다', async ({ page }) => {
  await openMaker(page);
  const s5 = await apply(page, comp('S5'));
  const subjectLine = lineOf(s5.text, '主体：');
  expect(subjectLine).not.toContain('情绪');
  expect(subjectLine).not.toContain('嘴角止不住地上扬');
  expect(lineOf(s5.text, '概要：')).toMatch(/整体调性[^，。]*欢快/);
  /* 2회차 채점 8: 고른 감정이 모두 概要 톤으로 들어가면 메모하지 않고, 직접 적은 감정 문장을 뺄 때만 알린다 */
  expect(s5.notes).not.toContain('감정');
  const own = comp('S5'); own.content.emo = '眼眶微红，嘴角带笑';
  const s5own = await apply(page, own);
  expect(s5own.notes).toContain('직접 적은 감정');
  const s1 = await apply(page, comp('S1'));
  expect(s1.text).not.toContain('一到三个');
  expect(s1.text).toContain('慢半拍');                  // 3회차 채점 5: 컷에 이미 「慢半拍」이 있어 작은 반응은 한 번만 (원문 p4:1610)
  expect(s1.text).not.toContain('笑意慢半拍才浮现');
  expect(s1.seedance).toContain('一到三个');   // Seedance 글은 그대로
});

/* 결함 6 — 원문 p5:1820 区分对白、内心独白和旁白, p5:2138 说话人（内心独白）+台词表现方式+说：「」, p5:2146 不对口型 */
test('결함6: 속마음(inner)은 旁白 이 아니라 「이름（内心独白…）：「」」 — Seedance 글은 내레이션과 같다', async ({ page }) => {
  await openMaker(page);
  const plain = await apply(page, comp('S4'));
  const c = comp('S4'); c.timeline[1].inner = true;
  const inner = await apply(page, c);
  const line = lineOf(inner.text, '떨지 마, 연습한 대로만 하자');
  expect(line).toContain('智媛（内心独白，韩语');
  expect(line).not.toContain('旁白');
  expect(inner.seedance).toBe(plain.seedance);
  /* 화면에서도 고를 수 있다 */
  const mode = await page.evaluate(() => document.querySelectorAll('#timelineWrap .tl-row')[1].querySelector('.tl-mode').value);
  expect(mode).toBe('inner');
});

/* 결함 8 — 원문 p1:72 概要=类型+核心事件+整体调性, p5:1861 非语言发声用「< >」 */
test('결함8: 말 아닌 소리(숨·웃음·한숨)는 { } 효과음이 아니라 그 사람의 「<…>」 · 概要 에 막연한 「情绪随剧情逐步转变」 없음', async ({ page }) => {
  await openMaker(page);
  const s4 = await apply(page, comp('S4'));
  expect(s4.text).toContain('智媛：「<长长的呼气声>」');
  expect(s4.text).not.toContain('{智媛长长的呼气声}');
  expect(s4.text).toContain('{面试室门关上的声音}');
  const s1 = await apply(page, comp('S1'));
  expect(s1.text).not.toContain('情绪随剧情逐步转变');
  expect(lineOf(s1.text, '概要：')).toContain('整体调性');
});

/* 결함 9 — 가사는 공식 차례 밖 【歌曲】 묶음이 아니라 컷마다 (원문 p5:2340–2344 歌词用「」, p5:1822) */
test('결함9: 노래 편 가사는 컷 안에 「」로, 【歌曲】 묶음·시간 표기 두 가지가 없다 · 첫 화면에 쓰기 조각 경고가 콘솔에 없다', async ({ page }) => {
  const warns = [];
  page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') warns.push(m.text()); });
  await blockNetwork(page);
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  expect(warns.filter(w => /쓰기 조각을 불러오지 못했어요|Happy Wan 쓰기/.test(w))).toEqual([]);
  const text = await page.evaluate(() => {
    applySelection({ axes: { task: ['t2v'], duration: ['30s'], lang: ['none'] } });
    setMakerSongPart({ seconds: 30, from: 12, to: 42, lyrics: ['노을 진 거리', '', '너를 기다려'], part: 1, parts: 2, timed: true });   // 수노 가사 시간을 받은 노래 (3회차 채점 7: 어림 가사는 컷에 넣지 않는다)
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  });
  expect(text).not.toContain('【歌曲】');
  expect(text).not.toMatch(/\[\d+-\d+秒\]/);
  expect(lineOf(text, '镜头 1（')).toContain('「노을 진 거리」');
  expect(lineOf(text, '镜头 3（')).toContain('「너를 기다려」');
  expect(lineOf(text, '全局控制：')).toContain('不生成字幕');
});

/* 기획 규칙 (Happy Wan 조각) */
test('기획 규칙: Happy Wan 은 4~45초 아무 초 · 컷 길이는 박자대로 · 작은 반응 한두 개 · delivery·inner 칸 · 「<…>」 · 대사 크기 우선순위 · 목소리 공식 · 노래 구성은 선택 · 가사 줄은 한 컷 안에 · 한글 1초 4자는 메이커 기준', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({ wan: window.SeedancePlanningRules('happy_wan'), sd: window.SeedancePlanningRules('seedance_2_5') }));
  for (const word of ['4~45초 사이 어느 초', '컷 길이는 고르게 하지 않고', '1~3개 대신 한두 개', 'cuts[].delivery', 'cuts[].inner', '「<', '음악은 대사보다 작게', '성별 + 나이 + 음색 + 언어 + 억양', '고르게 나누지 않아도', '가사 한 줄은 한 컷 안에', '메이커 기준']) {
    expect(r.wan, word).toContain(word);
    expect(r.sd, word).not.toContain(word);
  }
  expect(r.wan).not.toContain('메이커가 대사 앞 ［…］로 옮긴다. 화면 밖');   // 지키지 못하던 약속 문장
  /* 카드 정리: Happy Wan 이면 25초를 그대로 받고, 컷의 delivery·inner 를 지킨다 */
  const plan = await page.evaluate(() => {
    setMakerTool('happy_wan', { source: 'picker', render: false });
    const hw = normalizePlanCard({ duration: '25s', cuts: [{ scene: '女孩', dialog: '안녕', delivery: '轻声；语速慢', inner: true, narration: true }], axes: { task: ['t2v'] } }, null);
    setMakerTool('seedance_2_5', { source: 'picker', render: false });
    const sd = normalizePlanCard({ duration: '25s', cuts: [{ scene: '女孩' }], axes: { task: ['t2v'] } }, null);
    return { hw, sd };
  });
  expect(plan.hw.total).toBe(25);
  expect(plan.hw.cuts[0].delivery).toBe('轻声；语速慢');
  expect(plan.hw.cuts[0].inner).toBe(true);
  expect(plan.sd.total).toBeUndefined();
});
