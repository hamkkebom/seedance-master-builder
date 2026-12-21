import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMaker, chooseChineseHappyWan, chooseCardChat } from './helpers.js';
/* 노래 영상과 같은 기획 카드 길을 시험한다 (「글로 시작」은 2026-12-19 부터 카드 없이 스킬로 — chat-skill.spec.js) */
test.beforeEach(({ page }) => chooseCardChat(page));

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 2026-12-16 새 이야기 N1~N5 채점(안 따름): 그 채점의 기획·구성 답 그대로 대화 경로(기획 → 마무리 → 편마다 구성 → 프롬프트)를 끝까지 돌린다.
   DeepSeek 요청만 가짜 답으로 — 구성 답은 편 차례대로 (N1 은 1편·2편) */
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-gradingN');
const read = file => readFileSync(join(FIX, file), 'utf8');
const lineOf = (text, head) => String(text).split('\n').find(line => line.startsWith(head)) || '';

async function runStory(page, name, { composers, patch } = {}) {
  const answers = (composers || [`${name}_composer.json`]).map((file, i) => {
    if (!patch) return read(file);
    const value = JSON.parse(read(file)); patch(value, i); return JSON.stringify(value);
  });
  await openMaker(page);
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 50; });
  const seen = { composer: 0, planner: 0, requests: [] };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(((body.messages || []).find(m => m.role === 'system') || {}).content || '');
    const reply = (message, finish = 'stop') => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: finish, message }] }) });
    if (body.tools) {
      seen.requests.push(body);
      const answer = answers[Math.min(seen.composer, answers.length - 1)];
      seen.composer++;
      return reply({ role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: body.tools[0].function.name, arguments: answer } }] }, 'tool_calls');
    }
    if (/^너는 번역기다/.test(sys)) {
      const lines = JSON.parse(body.messages.find(m => m.role === 'user').content);
      return reply({ role: 'assistant', content: JSON.stringify({ items: lines.map((_, i) => `译文${i + 1}`) }) });
    }
    seen.planner++;
    return reply({ role: 'assistant', content: read(`${name}_planner.json`) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.evaluate(() => { try { AITabs.select('chat'); } catch (e) { /* 이미 대화 */ } });
  await page.fill('#aiChatInput', '기획해 줘');
  await page.click('#aiChatSendBtn');
  await expect.poll(() => seen.planner).toBe(1);
  await page.waitForFunction(() => !AITabs.isBusy());
  const chips = await page.evaluate(() => document.getElementById('aiChatLog').innerText);
  for (let i = 0; i < 3 && seen.composer < answers.length; i++) {
    await page.click('#aiChatFinalizeBtn');
    await page.waitForTimeout(200);
    await page.waitForFunction(() => !AITabs.isBusy());
  }
  expect(seen.composer).toBe(answers.length);
  await page.waitForFunction(() => !/⏳/.test(document.getElementById('formatMemo').innerText), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
  const ui = await page.evaluate(() => ({
    text: lastPromptCn,
    notes: document.getElementById('formatMemo').innerText,
    log: document.getElementById('aiChatLog').innerText,
    parts: (window.SeedanceVideoPlan() || { parts: [] }).parts.map(p => p.prompt)
  }));
  return { ...ui, seen, chips };
}

/* N1 — 영어+한국어 손자 / 경상도 할머니, 한국어 자막, 60초 두 편 */
test('새 이야기 N1: 영어·한국어가 섞인 대사를 lang 을 바꾸지 않고 받고, 줄마다 그 줄의 언어 · 한국어 자막은 번역 자막 · 1편엔 음악 없음 · 끝 장면 겹침 없음', async ({ page }) => {
  await chooseCardChat(page, { song: false });   // 음악 줄이 없어야 하는 시험 — 노래 없이 카드 길로 저장된 대화
  const r = await runStory(page, 'N1', { composers: ['N1_part1_composer.json', 'N1_part2_composer.json'] });
  const [p1, p2] = r.parts;
  /* B: 검증이 영어 줄 때문에 lang 을 영어로 바꾸게 하지 않는다 (첫 답 그대로 통과) // 원문 p5:1998 */
  expect(r.log).not.toContain('한국어 대사(lang이 한국어)는 한글을 포함해야');
  expect(p1).toContain('丹尼尔（英语）［紧张又期待');
  expect(p1).toContain('奶奶（韩语）［不敢相信');
  expect(p1).toContain('丹尼尔（韩语）［尴尬又认真');
  expect(p1).toContain('丹尼尔（英语夹杂韩语）［慌张又抱歉');
  expect(p2).toContain('丹尼尔（英语）［惊讶到忍不住笑出来');
  expect(p2).toContain('奶奶（韩语）［越说越开心');
  expect(lineOf(p1, '主体：')).not.toContain('台词语言：英语');
  /* C: 한국어 자막 — 한국어 줄은 그대로, 영어 줄은 한국어 번역 (逐字一致 아님) */
  const control1 = lineOf(p1, '全局控制：');
  expect(control1).toContain('画面底部显示韩文字幕，韩语台词逐字显示，其他语种的台词显示为韩文翻译');
  expect(control1).not.toContain('英文字幕');
  /* G: 음악은 2편(7컷)부터 — 1편에는 축 음악(轻快的原声吉他)을 채우지 않는다 */
  expect(control1).not.toContain('轻快的原声吉他');
  expect(control1).toContain('本段不加音乐');
  expect(lineOf(p2, '全局控制：')).toContain('音乐：轻柔的原声吉他，本段开头低低进入');
  /* A: 기획 미학이 있으면 축 문장(色彩自然…黄金时刻光线)을 덧붙이지 않는다 · 구성이 이미 「服装与发型全程一致」라 「人物外貌全片保持一致」 없음 */
  expect(lineOf(p1, '美学：')).not.toMatch(/色彩自然|黄金时刻光线|皮肤质感真实/);
  expect(control1).not.toContain('人物外貌全片保持一致');
  /* J: 「开头钩子：」 이름표 없음, 2편 끝 컷에 끝 장면(黄昏的廊台上…)을 다시 붙이지 않는다 */
  expect(p1).not.toContain('开头钩子');
  expect(lineOf(p2, '镜头 6（')).not.toContain('黄昏的廊台上，丹尼尔和奶奶一起笑着翻相册');
  /* K: 概要 에 이름만 떼어 쓴 조각(「丹尼尔和奶奶，」)이 없다 */
  expect(lineOf(p1, '概要：')).not.toMatch(/短视频，丹尼尔和奶奶，/);
  /* L: 인물표가 있어 他说/她说 알림이 없다 */
  expect(r.log).not.toContain('他说/她说');
});

/* N2 — 2D 셀 애니, 대사 없음 */
test('새 이야기 N2: 사실적이지 않은 스타일이 概要 앞에 · 미학은 기획 글만 · 「人物外貌全片保持一致」 겹침 없음', async ({ page }) => {
  const r = await runStory(page, 'N2');
  expect(lineOf(r.text, '概要：')).toMatch(/^概要：一段20秒日式二维赛璐璐动画短片，/);   // 원문 p5:1797 · p6:2443 · p1:73
  expect(lineOf(r.text, '美学：')).not.toMatch(/2D日系动画风格|霓虹灯光氛围|高对比度/);
  expect(lineOf(r.text, '全局控制：')).not.toContain('人物外貌全片保持一致');   // 구성이 「少女的服装和发型全程一致」를 이미 적었다
  expect(r.text).not.toContain('开头钩子');
});

/* N3 — 다큐, 실내 수산시장, 내레이션 */
test('새 이야기 N3: 실내 장면에 「夜晚，城市灯光」 없음 · （办公室） 없음 · 旁白 한 번 · 끝 장면 겹침 없음 · 외침 소리와 「아무도 말하지 않음」 제약은 알림', async ({ page }) => {
  const r = await runStory(page, 'N3');
  expect(lineOf(r.text, '场景：')).not.toContain('城市灯光');
  expect(lineOf(r.text, '美学：')).not.toMatch(/办公室|真人实拍彩色电影正片|色彩自然/);
  expect(r.text).toContain('旁白（画外音，韩语）［沉静克制');
  expect(r.text).not.toContain('韩语，旁白）');
  expect(lineOf(r.text, '镜头 7（')).not.toContain('冲洗过的地面那头，卡车从出入口驶离');
  expect(lineOf(r.text, '概要：')).toContain('纪实纪录片');
  expect(r.notes).toContain('외치거나 말하는 소리');
});

/* N5 — 원테이크 공포, 1인칭, 보이지 않는 아이 */
test('새 이야기 N5: 손만 보이는 1인칭이면 「人物外貌全片保持一致」 없음 · 복도에 「城市灯光」 없음 · 미학은 기획 글만 · 영상 종류 칸이 있으면 概要 에', async ({ page }) => {
  const r = await runStory(page, 'N5', { patch: value => { value.content.kind = '原创恐怖短片'; } });   // 새 구성 칸(kind)을 채운 답
  expect(lineOf(r.text, '全局控制：')).not.toContain('人物外貌全片保持一致');
  expect(lineOf(r.text, '场景：')).not.toContain('城市灯光');
  expect(lineOf(r.text, '美学：')).not.toMatch(/色彩自然|光影柔和/);
  expect(lineOf(r.text, '概要：')).toMatch(/^概要：一段15秒原创恐怖短片，/);
  expect(r.text).toContain('孩子（韩语）［阴冷诡异');
  expect(r.log).not.toContain('他说/她说');
});

/* N4 — 노래 30~60초, 가사 시간 받음, 립싱크 */
test('새 이야기 N4: 잘라 붙인 노래는 「第30秒到第60秒」 없이 영상 전체의 배경 음악 · 입 맞춰 노래하는 기획은 「歌词只用于…」 대신 노래 언어 · 가사 표는 카드 컷 수·길이대로', async ({ page }) => {
  await page.addInitScript(() => { window.SeedanceTestPollMs = 150; });   // 시험 전용 훅(__chatTest)
  await openMaker(page);
  const composer = JSON.parse(read('N4_composer.json'));
  const planner = JSON.parse(read('N4_planner.json'));
  const out = await page.evaluate(({ composer, plan }) => {
    applyAIComposition(composer);
    setMakerSongPart({ seconds: 30, from: 30, to: 60, lyrics: plan.cuts.map(c => c.lyric || ''), part: 1, parts: 1, timed: true });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    const slots = window.__chatTest.cutSlots(normalizePlanCard(plan) || plan);
    return { text: lastPromptCn, notes: document.getElementById('formatMemo').innerText, slots: slots ? slots.map(s => s.text) : null };
  }, { composer, plan: planner.plan });
  expect(out.text).toContain('@音频1：使用@音频1作为整段视频的背景音乐（共30秒），以原速原音驱动可见主唱口型');   // 원문 p2:563 · p2:601
  expect(out.text).not.toContain('第30秒到第60秒');
  expect(out.text).not.toContain('歌词只用于对齐画面情绪与节奏');
  expect(out.text).toMatch(/歌手（@音频1的原声，用韩语演唱）：「불빛 아래 너를 봐」/);   // 원문 p5:2340 演唱者+声线与唱法+语种+歌词 · p5:2343
  expect(lineOf(out.text, '场景：')).not.toContain('城市灯光');
  expect(out.notes).toContain('30~60초를 잘라 붙여요');
  /* F: 카드 8컷(4·4·4·4·3.5×4초) 그대로 — 길이 키(30s)로 6컷×5초를 만들지 않는다 */
  expect(out.slots).toEqual(['0-4', '4-8', '8-12', '12-16', '16-19.5', '19.5-23', '23-26.5', '26.5-30']);
});

/* ===== 2026-12-16 5회차 채점 (대체로 따름) — out5 답 그대로 ===== */
const FIX5 = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-grading5');

test('5회차 1: 「不对口型·不唱歌」 부정은 입 맞추기가 아니다 — S2 에 「以原速原音驱动可见主唱口型」 없음 · 숨소리는 그 사람의 「<…>」', async ({ page }) => {
  await openMaker(page);
  const composer = JSON.parse(readFileSync(join(FIX5, 'S2_composer.json'), 'utf8'));
  const text = await page.evaluate(composer => {
    applyAIComposition(composer);
    setMakerSongPart({ seconds: 40, from: 0, to: 40, lyrics: ['하얀 눈이 내려와', '네 이름을 불러 봐', '대답 없는 골목에', '발자국만 남았어'], part: 1, parts: 1 });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  }, composer);
  expect(lineOf(text, '全局控制：')).toContain('不对口型');
  expect(text).not.toContain('以原速原音驱动可见主唱口型');
  expect(text).toContain('@音频1：使用@音频1作为整段视频的背景音乐（共40秒），画面情绪');
  expect(text).toContain('年轻女人：「<长长的呼气声>」');   // 원문 p5:1861
  expect(text).not.toContain('{年轻女人长长的呼气声}');
});

test('5회차 2·3·4·5: N1 편마다 概要 은 그 편 사건만 · 영어 줄의 한국어 자막 글을 컷에 " " 로 · 2편 저장 글에 @视频1 · 음악 없는 편엔 음악 주차 없음', async ({ page }) => {
  await chooseCardChat(page, { song: false });   // 음악 줄이 없어야 하는 시험 — 노래 없이 카드 길로 저장된 대화
  const r = await runStory(page, 'N1', { composers: ['N1_part1_composer.json', 'N1_part2_composer.json'] });
  await page.waitForFunction(() => !(window.SeedanceVideoPlan() || { parts: [] }).parts.some(p => p.prompt.includes('<台词字幕译文>')), null, { timeout: 15000 });
  const [p1, p2] = await page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => p.prompt));
  /* 2: 구성이 편 사건을 적지 않은 답(out5) — 1편 概要 에 2편의 결말·전체 톤이 없다 // 원문 p1:72 */
  const o1 = lineOf(p1, '概要：');
  expect(o1).not.toContain('一起笑了起来');
  expect(o1).not.toContain('从尴尬到温暖');
  expect(o1).toContain('本段从丹尼尔站在木大门前到两人在廊台上面对面坐着');
  expect(o1).toContain('是全片2段中的第1段');
  expect(o1).not.toContain('画面主体是');
  /* 3: 번역 자막 글 (가짜 번역기 답 「译文N」) — 영어 줄 뒤에만, 한국어 줄 뒤엔 없음 // 원문 p5:1864 */
  expect(lineOf(p1, '镜头 1（')).toMatch(/「Okay… this is it\.」（意为：[^）]+）。画面底部字幕："译文\d"。/);
  expect(lineOf(p1, '镜头 2（')).not.toContain('画面底部字幕');
  expect(lineOf(p2, '镜头 3（')).toMatch(/「That's… me\? No way\.」（意为：[^）]+）。画面底部字幕："译文\d"。/);
  /* 4: 2편 저장 글 = 보내는 글 — @视频1 줄이 들어 있고, 보낼 때 다시 붙이지 않으며, 앞 편 영상 없이 보내면 뺀다 */
  expect(p2.split('\n')[1]).toBe('参考素材绑定');
  expect(p2.split('\n')[2]).toMatch(/^@视频1：第1段成片的最后15秒。本段接在@视频1之后/);
  expect(p1).not.toContain('@视频1');
  const sent = await page.evaluate(text => ({ chained: window.SeedancePartChain.withPrevLine(text, 1, 15), alone: window.SeedancePartChain.withoutPrevLine(text) }), p2);
  expect(sent.chained).toBe(p2);
  expect(sent.alone).not.toContain('@视频1');
  expect(sent.alone).not.toContain('参考素材绑定');
  /* 5: 1편은 음악이 없다 — 「音乐和蝉鸣低于人声」 대신 「蝉鸣低于人声」 */
  expect(lineOf(p1, '全局控制：')).toContain('本段不加音乐；台词清晰，蝉鸣低于人声');
  expect(lineOf(p2, '全局控制：')).toContain('音乐和蝉鸣低于人声');
});

test('5회차 2: 구성이 편 사건·톤(partEvent·partTone)을 적으면 그것으로 — 요청에 그 칸이 있다', async ({ page }) => {
  const extra = [
    { partEvent: '丹尼尔时隔十五年回到乡下老家见奶奶，两人语言不通，气氛越来越尴尬', partTone: '尴尬又小心翼翼' },
    { partEvent: '奶奶拿出丹尼尔小时候的照片，两人看着照片一起笑了起来', partTone: '从惊讶到温暖的笑声' }
  ];
  const r = await runStory(page, 'N1', { composers: ['N1_part1_composer.json', 'N1_part2_composer.json'], patch: (value, i) => Object.assign(value.content, extra[i]) });
  expect(lineOf(r.parts[0], '概要：')).toBe('概要：一段30秒短剧叙事风格短视频，丹尼尔时隔十五年回到乡下老家见奶奶，两人语言不通，气氛越来越尴尬，整体调性尴尬又小心翼翼，是全片2段中的第1段，只拍下面分镜里的内容。');
  expect(lineOf(r.parts[1], '概要：')).toContain('奶奶拿出丹尼尔小时候的照片，两人看着照片一起笑了起来，整体调性从惊讶到温暖的笑声，是全片2段中的第2段');
  const sys = String((r.seen.requests[1].messages.find(m => m.role === 'system') || {}).content || '');
  const user = String((r.seen.requests[1].messages.find(m => m.role === 'user') || {}).content || '');
  expect(sys).toContain('content.partEvent and content.partTone');
  expect(user).toContain('content.partEvent');
});

test('5회차 3: 번역 자막 글이 아직 없으면 자리표시자로 두고 막는다 (모델이 지어내지 않게)', async ({ page }) => {
  await openMaker(page);
  await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 500, body: 'down' }));   // 번역기가 답하지 못함
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 50; });
  const composer = JSON.parse(read('N1_part1_composer.json'));
  await page.evaluate(composer => {
    applyAIComposition(composer);
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
  }, composer);
  await expect(page.locator('#formatMemo')).toContainText('옮기지 못했어요', { timeout: 15000 });
  const out = await page.evaluate(() => ({ text: lastPromptCn, memo: document.getElementById('formatMemo').innerText, warn: document.getElementById('placeholderWarn').innerText, missing: window.SeedanceHappyWan.missingSub(lastPromptCn) }));
  expect(lineOf(out.text, '镜头 1（')).toContain('画面底部字幕："<台词字幕译文>"');
  expect(out.missing).toBe(true);
  expect(out.memo).toContain('한국어 자막 글을 옮기지 못했어요');
  expect(out.warn).toContain('번역 자막 글');
});

test('5회차 5: 「不要BGM」이 있으면 「不加音乐」을 겹쳐 쓰지 않는다 (N2) · 「画面主体是…」 조각 없음 (N5)', async ({ page }) => {
  await chooseCardChat(page, { song: false });   // 음악 줄이 없어야 하는 시험 — 노래 없이 카드 길로 저장된 대화
  const r = await runStory(page, 'N2');
  const control = lineOf(r.text, '全局控制：');
  expect(control).toContain('不要BGM，保留环境音和动作音');
  expect(control).not.toContain('不加音乐');
});

test('5회차 5: N5 概要 에 「画面主体是…」 조각 없음', async ({ page }) => {
  const r = await runStory(page, 'N5');
  expect(lineOf(r.text, '概要：')).not.toContain('画面主体是');
});
