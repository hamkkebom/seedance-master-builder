import { test, expect } from '@playwright/test';
import { openMaker, collectErrors, writeVariant, blockNetwork, passGate } from './helpers.js';

/*
 * ✨ 이야기 중심 글 (Happy Wan 기본, 2026-12-18): 카메라 · 컷 · 초는 영상 AI 에게 맡기고 이야기 · 상태 · 빛 · 소리를 쓴다
 * 지키는 것: 대사는 글자 그대로 · 참조가 빠지지 않는다 · 실패하면 샷마다 쓴 글 · 칸을 고치면 옛 글이 붙지 않는다 · 고르기로 언제든 견준다
 * 2026-12-19: 「💬 글로 시작」은 이 조각을 쓰지 않는다 (마무리에서 공식 프롬프트 스킬 — chat-skill.spec.js).
 * 이 조각은 메이커 칸을 손으로 채운 글의 「✨ 이야기로 쓰기」만 — 그래서 시험도 메이커 칸을 채우고 그 단추를 누른다
 */
const CUTS = [
  { scene: 'The owner hands a box to the guest', dialog: '고마웠어요.', speaker: 'Owner', delivery: 'warm; slow; soft', cam: 'static medium shot', narration: false, light: 'warm lamp', sfx: '', hands: '', sec: 8 },
  { scene: 'The guest walks out through the door', dialog: '', speaker: '', delivery: '', cam: 'wide shot', narration: false, light: 'evening light', sfx: '', hands: '', sec: 7 }
];
const story = (over = {}) => {
  const p = { line: '고마웠어요.', head: 'Overview: A short drama: a shop says goodbye to its last guest, warm.', extra: '', ...over };
  return `${p.head}\nOverall Setup\nScene: a small shop in the evening.\nSubject: Owner: a Korean woman in her sixties, gray apron. Guest: a young Korean man, navy coat.\nAesthetics: live action, warm lamp light.\nGlobal controls: Choose the camera work, the cuts and the pacing to suit each moment.\nStory\nThe owner lifts a small box with both hands and gives it to the guest. Owner (Korean) [warm; slow; soft]: "${p.line}"\n\nThe guest opens the door and walks out. ${p.extra}`.trim();
};

async function runStory(page, answers, { url, seconds = 15 } = {}) {
  if (url) { await blockNetwork(page); await page.goto(url); await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0); await passGate(page); }
  else await openMaker(page, { story: true });
  const seen = { writes: [], reviews: [] };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(body.messages[0].content), user = body.messages[body.messages.length - 1].content;
    const send = (message, finish = 'stop') => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: finish, message }] }) });
    const next = (list, at) => { const value = list[Math.min(at, list.length) - 1]; return value === 'fail' || value === undefined ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : send({ role: 'assistant', content: typeof value === 'string' ? value : JSON.stringify(value) }); };
    if (/^You write the final prompt/.test(sys)) { seen.writes.push({ input: JSON.parse(user), json: !!body.response_format, sys }); return next(answers.writes, seen.writes.length); }
    if (/^You are the last reader/.test(sys)) { seen.reviews.push(JSON.parse(user)); return next(answers.reviews || [{ edits: [] }], seen.reviews.length); }
    if (/^너는 영상 대사 번역가다/.test(sys)) return send({ role: 'assistant', content: JSON.stringify({ items: JSON.parse(user).lines.map(() => 'Thank you.') }) });
    if (/^너는 번역기다/.test(sys) || /translator/i.test(sys.slice(0, 60))) return send({ role: 'assistant', content: JSON.stringify({ items: JSON.parse(user).map(() => 'Thank you.') }) });
    return send({ role: 'assistant', content: '{}' });
  });
  /* 메이커 칸을 손으로 채운 것과 같게 — 그다음 프롬프트 칸의 「✨ 이야기로 쓰기」 */
  await page.evaluate(([cuts, sec]) => {
    setMakerTool('happy_wan', { source: 'picker', persist: false });
    const content = Object.assign(Object.fromEntries(AI_CONTENT_FIELDS.map(f => [f, ''])), { subject: 'the owner and a guest', event: 'a quiet goodbye', scene: 'a small shop' });
    applyAIComposition({ axes: { task: ['t2v'], lang: ['ko'], duration: [`${sec}s`], voice: ['calm'], speaker: ['mid_f'] }, cast: [{ name: 'Owner', gender: 'f', voice: 'shop owner, female, sixties, low warm voice' }], content, timeline: cuts });
  }, [CUTS, seconds]);
  await page.evaluate(() => { const t = document.getElementById('toastMsg'); if (t) t.textContent = ''; });
  await page.locator('#storyWriteBtn').dispatchEvent('click');
  await page.waitForFunction(() => /이야기 중심으로/.test((document.getElementById('toastMsg') || {}).textContent || ''), null, { timeout: 30000 });
  return { seen, text: await page.evaluate(() => lastPromptCn), toast: await page.evaluate(() => document.getElementById('toastMsg').textContent) };
}

test('「✨ 이야기로 쓰기」를 누르면 이야기 글이 프롬프트가 되고, 고르기로 샷마다 쓴 글과 오갈 수 있다', async ({ page }) => {
  const errors = collectErrors(page);
  const { seen, text, toast } = await runStory(page, { writes: [story()], reviews: [{ edits: [{ find: 'The guest opens the door and walks out.', replace: 'The guest opens the door with his free hand and walks out.', why: '손이 모자라 빈손을 적었어요' }] }] });
  expect(seen.writes).toHaveLength(1);
  expect(seen.writes[0].json).toBe(false);
  /* 손으로 채운 칸: 샷마다 쓴 글(draft)을 바탕으로 — 대화(talk)는 넘기지 않는다 (2026-12-19 「글로 시작」은 스킬로 쓴다) */
  const input = seen.writes[0].input;
  expect(input.part.seconds).toBe(15);
  expect(input.draft).toContain('Shot 1 (');
  expect(input).not.toHaveProperty('talk');
  expect(input).not.toHaveProperty('keep');
  expect(text).toMatch(/^Overview: /);
  expect(text).toContain('\nStory\n');
  expect(text).not.toContain('Shot 1 (');
  expect(text).toContain('with his free hand');
  expect(text).toContain('"고마웠어요."');
  expect(toast).toContain('✨ 이야기 중심으로 썼어요');
  expect(await page.evaluate(() => document.body.innerText)).not.toContain('어긋난 곳을 찾고 있어요');   // 끝난 뒤 진행 글이 남지 않는다
  await expect(page.locator('#storyMode')).toBeVisible();
  await page.locator('#storyMode [data-mode="shots"]').dispatchEvent('click');
  expect(await page.evaluate(() => lastPromptCn)).toContain('Shot 1 (');
  await page.locator('#storyMode [data-mode="story"]').dispatchEvent('click');
  expect(await page.evaluate(() => lastPromptCn)).toContain('with his free hand');
  expect(errors).toEqual([]);
});

test('새로고침해도 이야기 글이 남고, 칸을 고치면 옛 이야기 글을 쓰지 않는다', async ({ page }) => {
  const { text } = await runStory(page, { writes: [story()] });
  const again = await page.evaluate(() => { renderPrompt(); return lastPromptCn; });
  expect(again).toBe(text);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedance.storyTexts')).length);
  expect(saved).toBe(1);
  await page.evaluate(() => { const el = document.getElementById('ci_scene'); el.value = 'a small shop by the sea'; renderPrompt(); });
  expect(await page.evaluate(() => lastPromptCn)).toContain('by the sea');
  expect(await page.evaluate(() => lastPromptCn)).toContain('Shot 1 (');
  await expect(page.locator('#storyWriteBtn')).toBeVisible();
});

test('대사를 바꾸면 다시 쓰게 하고, 그래도 못 지키면 샷마다 쓴 글을 둔다', async ({ page }) => {
  const { seen, text, toast } = await runStory(page, { writes: [story({ line: '고마웠습니다.' }), story({ line: '고마웠습니다.' })] });
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].input.mustFix.join()).toContain('고마웠어요.');
  expect(seen.reviews).toHaveLength(0);
  expect(text).toContain('Shot 1 (');
  expect(text).toContain('고마웠어요.');
  expect(toast).toContain('이야기 중심으로 쓰지 못했어요');
});

test('초 · 샷 번호가 섞이면 다시 쓰고, 두 번째 글이 맞으면 그것을 쓴다', async ({ page }) => {
  const { seen, text } = await runStory(page, { writes: [story({ extra: 'He waits 2–4 seconds.' }), story()] });
  expect(seen.writes).toHaveLength(2);
  expect(text).toContain('\nStory\n');
  expect(text).not.toContain('2–4 seconds');
});

/* 2026-12-21 사용자 결정 「말한 초도 빼기」: 사용자가 말한 시점(「19~20초 밟는 순간」 · 「마지막 4초」)도 초로 옮겨 쓰지 않는다.
   예전 쓰는 규칙은 「사용자가 말한 것은 남긴다」였고 점검은 초를 되돌려 보내서 둘이 서로 다른 말을 했다 */
test('사용자가 말한 시점도 초로 쓰지 않는다: 쓰는 규칙이 그렇게 말하고, 한 시점 꼴(at 19 seconds · in the last 4 seconds)도 다시 쓰게 한다', async ({ page }) => {
  const { seen, text } = await runStory(page, { writes: [story({ extra: 'At 19 seconds he steps on the brake. In the last 4 seconds the screen splits in two.' }), story()] });
  expect(seen.writes[0].sys).toContain('Times never stay, not even times the user gave');
  expect(seen.writes[0].sys).toContain('Only a camera wish the user asked for in their own words');   // 카메라 바람은 남긴다
  expect(seen.writes[0].sys).not.toContain('except what the user asked for in their own words');
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].input.mustFix.join()).toContain('also the times the user gave');
  expect(text).toContain('\nStory\n');
  expect(text).not.toContain('19 seconds');
  const marks = await page.evaluate(() => {
    const t = window.SeedanceStory.__test, head = 'Overview: A 30-second comedy ad in a 16:9 frame.\nOverall Setup\nStory\n';
    const timed = body => t.faults(head + body, '', {}).some(f => /times in seconds/.test(f));
    return ['He waits a few seconds, then smiles.', 'Around the 20-second mark she turns.', 'From 0:12 the lights dim.', 'For the final 4 seconds the screen splits.', 'In the 1990s the shop opened.'].map(timed);
  });
  expect(marks).toEqual([false, true, true, true, false]);   // 「30-second ad」 · 「16:9」 · 「1990s」 같은 말은 초로 보지 않는다
});

/* 「글로 시작」에서 다듬은 대사(「원래」 → 「수정」) 시험은 chat-skill.spec.js 로 옮겼다 — 2026-12-19 부터 「글로 시작」은 이 조각을 쓰지 않는다 */
test('대사나 참조를 건드리는 고침은 받지 않고, 확인이 실패해도 글은 쓴다', async ({ page }) => {
  const bad = await runStory(page, { writes: [story()], reviews: [{ edits: [{ find: '"고마웠어요."', replace: '"감사합니다."', why: '공손하게 바꿈' }] }] });
  expect(bad.text).toContain('"고마웠어요."');
  expect(bad.text).not.toContain('감사합니다');
});

test('AI 가 답하지 못하면 샷마다 쓴 글이 남고 다시 쓰기 단추가 보인다', async ({ page }) => {
  const { text, toast } = await runStory(page, { writes: ['fail'] });
  expect(text).toContain('Shot 1 (');
  expect(toast).toContain('이야기 중심으로 쓰지 못했어요');
  await expect(page.locator('#storyWriteBtn')).toBeVisible();
});

test('고장 격리: 이 조각이 없어도 샷마다 쓴 글은 그대로 나온다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'no-story', html => html.replace("const MODE_KEY = 'seedance.storyMode'", "null.broken; const MODE_KEY = 'seedance.storyMode'"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const text = await page.evaluate(cuts => {
    setMakerTool('happy_wan', { source: 'picker', persist: false });
    applyAIComposition({ axes: { task: ['t2v'], lang: ['ko'], duration: ['15s'] }, cast: [], content: Object.assign(Object.fromEntries(AI_CONTENT_FIELDS.map(f => [f, ''])), { subject: 'the owner', event: 'a goodbye' }), timeline: cuts });
    return lastPromptCn;
  }, CUTS);
  await expect(page.locator('#storyMode')).toHaveCount(0);
  expect(text).toContain('Shot 1 (');
});

test('Seedance · 노래 편에서는 고르기가 보이지 않고 글도 그대로다', async ({ page }) => {
  await openMaker(page, { story: true });
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker', persist: false }));
  await expect(page.locator('#storyMode')).toBeHidden();
  await page.evaluate(() => setMakerTool('happy_wan', { source: 'picker', persist: false }));
  expect(await page.evaluate(() => window.SeedanceStory.supported({ task: 't2v', song: { seconds: 30 } }))).toBe(false);
  expect(await page.evaluate(() => window.SeedanceStory.supported({ task: 'extend' }))).toBe(false);
});

test('참조 묶음은 지금 붙인 것 그대로 — 글을 쓴 뒤 붙이거나 빼도 맞는다', async ({ page }) => {
  await runStory(page, { writes: [story()] });
  const r = await page.evaluate(() => {
    const base = line => ['Overview: x.', ...(line ? ['Reference Mapping', line] : []), 'Overall Setup', 'Scene: y.', 'Shots', 'Shot 1 (0:00–0:15): z.'].join('\n');
    const pick = line => window.SeedanceStory.pick(lastPromptFacts, base(line)).text;
    return { one: pick('@Video1: the last 5 seconds of finished part 1. Keep it.'), two: pick('@Video1: follow its camera.'), none: pick('') };
  });
  expect(r.one).toContain('Reference Mapping\n@Video1: the last 5 seconds of finished part 1. Keep it.\nOverall Setup\n');
  expect(r.two).toContain('@Video1: follow its camera.');
  expect(r.none).not.toContain('@Video1');
  expect(r.none).not.toContain('Reference Mapping');
});

test('AI 가 본문에 @ 표시나 참조 묶음을 쓰면 다시 쓰게 한다', async ({ page }) => {
  const { seen, text } = await runStory(page, { writes: [story({ extra: 'He looks like @Image1.' }), story()] });
  expect(seen.writes).toHaveLength(2);
  expect(text).not.toContain('@Image1');
});

test('로그아웃하면 적어 둔 이야기 글을 지운다', async ({ page }) => {
  await runStory(page, { writes: [story()] });
  expect(await page.evaluate(() => localStorage.getItem('seedance.storyTexts'))).toContain('Overview');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  expect(await page.evaluate(() => localStorage.getItem('seedance.storyTexts'))).toBeNull();
});

test('대사 뜻풀이가 나중에 와도 이야기 글에 붙는다 · 나이 표현은 초로 보지 않는다', async ({ page }) => {
  const { seen, text } = await runStory(page, { writes: [story({ extra: 'Two people in their 20-30s pass by.' })] });
  expect(seen.writes).toHaveLength(1);
  expect(text).toContain('20-30s');
  await expect.poll(() => page.evaluate(() => lastPromptCn), { timeout: 8000 }).toContain('"고마웠어요." (Thank you).');
});

test('칸을 고친 뒤 다시 쓰면 새 글이 된다 · 따옴표로 묶인 말은 문제 삼지 않는다', async ({ page }) => {
  const { seen } = await runStory(page, { writes: [story()] });
  expect(seen.writes).toHaveLength(1);
  const again = await page.evaluate(() => { document.getElementById('ci_scene').value = 'a shop called "Small House"'; renderPrompt(); return lastPromptCn.includes('Small House'); });
  expect(again).toBe(true);
  await page.locator('#storyWriteBtn').dispatchEvent('click');
  await expect.poll(() => seen.writes.length).toBe(2);
  await expect.poll(() => page.evaluate(() => lastPromptCn)).toContain('\nStory\n');
  expect(await page.evaluate(() => [window.SeedanceStory.mode(), localStorage.getItem('seedance.storyMode')])).toEqual(['story', null]);   // 쓰기 단추는 고르기를 바꾸지 않는다
});

/* 2026-12-18: 공식 가이드에 있는 쓰기 규칙 (길이 권하는 기준은 「글로 시작」 대화 규칙 — chat-skill.spec.js) */
test('이야기 글 규칙에 공식 가이드의 대사 전달 순서 · 감정 단서 한두 개 · 군중 생김새 · 왼쪽 오른쪽 · 음악은 목소리보다 작게 · 스타일 먼저가 들어 있다', async ({ page }) => {
  const { seen } = await runStory(page, { writes: [story()] });
  const sys = seen.writes[0].sys;
  ['the emotion and how strong it is, the tone and what the speaker wants, the pace, the volume', 'pin a pause or a stress to the word of the line it falls on',
   'one or two visible reactions', 'differ in age, build, hair, clothes and accessories', "whether left and right are the character's or the screen's",
   'the music stays quieter than the voices unless the user asks otherwise', 'leave a moment without words', 'one to three plain terms', 'Never add anything inside the quotation marks of a line']
    .forEach(piece => expect(sys).toContain(piece));
  expect(sys).toContain('Write no seconds, shot numbers');   // 카메라는 그대로 모델에게 맡긴다 (사용자 결정 유지)
});
