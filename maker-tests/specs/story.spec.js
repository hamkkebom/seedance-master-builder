import { test, expect } from '@playwright/test';
import { openMaker, collectErrors, writeVariant, blockNetwork, passGate } from './helpers.js';

/*
 * ✨ 이야기 중심 글 (Happy Wan 기본, 2026-12-18): 카메라 · 컷 · 초는 영상 AI 에게 맡기고 이야기 · 상태 · 빛 · 소리를 쓴다
 * 지키는 것: 대사는 글자 그대로 · 참조가 빠지지 않는다 · 실패하면 샷마다 쓴 글 · 칸을 고치면 옛 글이 붙지 않는다 · 고르기로 언제든 견준다
 */
const PLAN = { reply: '이렇게 정리했어요.', suggestions: [], plan: {
  kind: '단편 드라마', turn: '', goal: '유튜브', ratio: '16:9', duration: '15s', subject: '가게 주인과 손님', event: '문 닫는 가게의 마지막 손님', scene: '작은 가게', dialog: '고마웠어요.', tone: '따뜻함', hook: '상자', cta: '없음', ending: '손님이 나간다',
  cast: [{ name: '주인', gender: '여', voice: '낮은 목소리' }], axes: { task: ['t2v'], lang: ['ko'], duration: ['15s'] },
  cuts: [{ scene: '주인이 손님에게 상자를 건넨다', dialog: '고마웠어요.', speaker: '주인' }, { scene: '손님이 문을 나선다', dialog: '' }]
} };
const CUTS = [
  { scene: 'The owner hands a box to the guest', dialog: '고마웠어요.', speaker: 'Owner', delivery: 'warm; slow; soft', cam: 'static medium shot', narration: false, light: 'warm lamp', sfx: '', hands: '', sec: 8 },
  { scene: 'The guest walks out through the door', dialog: '', speaker: '', delivery: '', cam: 'wide shot', narration: false, light: 'evening light', sfx: '', hands: '', sec: 7 }
];
const story = (over = {}) => {
  const p = { line: '고마웠어요.', head: 'Overview: A short drama: a shop says goodbye to its last guest, warm.', extra: '', ...over };
  return `${p.head}\nOverall Setup\nScene: a small shop in the evening.\nSubject: Owner: a Korean woman in her sixties, gray apron. Guest: a young Korean man, navy coat.\nAesthetics: live action, warm lamp light.\nGlobal controls: Choose the camera work, the cuts and the pacing to suit each moment.\nStory\nThe owner lifts a small box with both hands and gives it to the guest. Owner (Korean) [warm; slow; soft]: "${p.line}"\n\nThe guest opens the door and walks out. ${p.extra}`.trim();
};

async function runChat(page, answers, { url, plan = {}, seconds = 15, open = {}, say = '오늘 문을 닫는 가게 이야기. 나레이션은 없이.', reply = PLAN.reply } = {}) {
  if (url) { await blockNetwork(page); await page.goto(url); await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0); await passGate(page); }
  else await openMaker(page, { story: true, ...open });
  const seen = { writes: [], reviews: [], old: 0, composer: 0 };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(body.messages[0].content), user = body.messages[body.messages.length - 1].content;
    const send = (message, finish = 'stop') => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: finish, message }] }) });
    const next = (list, at) => { const value = list[Math.min(at, list.length) - 1]; return value === 'fail' || value === undefined ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : send({ role: 'assistant', content: typeof value === 'string' ? value : JSON.stringify(value) }); };
    if (body.tools) {
      seen.composer++;
      const fields = await page.evaluate(() => Object.fromEntries(AI_CONTENT_FIELDS.map(f => [f, ''])));
      const args = { axes: { task: ['t2v'], lang: ['ko'], duration: [`${seconds}s`], voice: ['calm'], speaker: ['mid_f'] }, cast: [{ name: 'Owner', gender: 'f', voice: 'shop owner, female, sixties, low warm voice' }], content: Object.assign(fields, { subject: 'the owner and a guest', event: 'a quiet goodbye', scene: 'a small shop' }), timeline: CUTS };
      return send({ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: body.tools[0].function.name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
    }
    if (/^You write the final prompt/.test(sys)) { seen.writes.push({ input: JSON.parse(user), json: !!body.response_format, sys }); return next(answers.writes, seen.writes.length); }
    if (/^You are the last reader/.test(sys)) { seen.reviews.push(JSON.parse(user)); return next(answers.reviews || [{ edits: [] }], seen.reviews.length); }
    if (/꼭 지켜야 할 것|맞춰 보는 검수자|스크립터/.test(sys)) { seen.old++; return send({ role: 'assistant', content: '{}' }); }
    if (/^너는 영상 대사 번역가다/.test(sys)) return send({ role: 'assistant', content: JSON.stringify({ items: JSON.parse(user).lines.map(() => 'Thank you.') }) });
    if (/^너는 번역기다/.test(sys) || /translator/i.test(sys.slice(0, 60))) return send({ role: 'assistant', content: JSON.stringify({ items: JSON.parse(user).map(() => 'Thank you.') }) });
    if (!/기획/.test(sys) || /작업 유형/.test(sys.slice(0, 200))) return send({ role: 'assistant', content: JSON.stringify({ task: 't2v' }) });
    seen.chatSys = sys;
    return send({ role: 'assistant', content: JSON.stringify({ ...PLAN, reply, plan: { ...PLAN.plan, ...plan } }) });
  });
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('chat'); });
  await page.fill('#aiChatInput', say);
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(200);
  await page.waitForFunction(() => !AITabs.isBusy());
  for (let i = 0; i < 2 && !seen.composer; i++) { await page.click('#aiChatFinalizeBtn'); await page.waitForTimeout(300); await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 30000 }); }
  return { seen, text: await page.evaluate(() => lastPromptCn), log: await page.evaluate(() => document.getElementById('aiChatLog').innerText) };
}

test('마무리하면 이야기 글이 프롬프트가 되고, 고르기로 샷마다 쓴 글과 오갈 수 있다', async ({ page }) => {
  const errors = collectErrors(page);
  const { seen, text, log } = await runChat(page, { writes: [story()], reviews: [{ edits: [{ find: 'The guest opens the door and walks out.', replace: 'The guest opens the door with his free hand and walks out.', why: '손이 모자라 빈손을 적었어요' }] }] });
  expect(seen.writes).toHaveLength(1);
  expect(seen.writes[0].json).toBe(false);
  /* 「글로 시작」은 카드 · 바탕 글 없이 대화로 쓴다 (2026-12-18) — 대사 글자 · 설정만 따로 받는다 */
  const input = seen.writes[0].input;
  expect(input.talk.filter(turn => turn.who === 'user').map(turn => turn.text).join()).toContain('오늘 문을 닫는 가게');
  expect(input.talk.some(turn => turn.who === 'assistant' && turn.text === '이렇게 정리했어요.')).toBe(true);   // AI 답은 날 JSON 이 아니라 말만
  expect(input.part.seconds).toBe(15);
  expect(input.settings).toMatchObject({ tool: 'Happy Wan', seconds: 15 });
  expect(input.keep.lines).toEqual(['고마웠어요.']);
  expect(input).not.toHaveProperty('draft');
  expect(input).not.toHaveProperty('plan');
  expect(JSON.stringify(input)).not.toContain('Shot 1 (');   // 카드로 짠 샷 · 초 · 카메라가 섞여 들어가지 않는다
  expect(seen.old).toBe(0);                       // 샷마다 쓴 글의 대조는 하지 않는다
  expect(text).toMatch(/^Overview: /);
  expect(text).toContain('\nStory\n');
  expect(text).not.toContain('Shot 1 (');
  expect(text).toContain('with his free hand');
  expect(text).toContain('"고마웠어요."');
  expect(log).toContain('이야기 중심으로 썼어요');
  expect(await page.evaluate(() => document.body.innerText)).not.toContain('어긋난 곳을 찾고 있어요');   // 끝난 뒤 진행 글이 남지 않는다
  expect(log).toContain('손이 모자라 빈손을 적었어요');
  await expect(page.locator('#storyMode')).toBeVisible();
  await page.click('#storyMode [data-mode="shots"]');
  expect(await page.evaluate(() => lastPromptCn)).toContain('Shot 1 (');
  await page.click('#storyMode [data-mode="story"]');
  expect(await page.evaluate(() => lastPromptCn)).toContain('with his free hand');
  expect(errors).toEqual([]);
});

test('새로고침해도 이야기 글이 남고, 칸을 고치면 옛 이야기 글을 쓰지 않는다', async ({ page }) => {
  const { text } = await runChat(page, { writes: [story()] });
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
  const { seen, text, log } = await runChat(page, { writes: [story({ line: '고마웠습니다.' }), story({ line: '고마웠습니다.' })] });
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].input.mustFix.join()).toContain('고마웠어요.');
  expect(seen.reviews).toHaveLength(0);
  expect(text).toContain('Shot 1 (');
  expect(text).toContain('고마웠어요.');
  expect(log).toContain('이야기 중심으로 쓰지 못해');
});

test('초 · 샷 번호가 섞이면 다시 쓰고, 두 번째 글이 맞으면 그것을 쓴다', async ({ page }) => {
  const { seen, text } = await runChat(page, { writes: [story({ extra: 'He waits 2–4 seconds.' }), story()] });
  expect(seen.writes).toHaveLength(2);
  expect(text).toContain('\nStory\n');
  expect(text).not.toContain('2–4 seconds');
});

/* 2026-12-21 사용자 결정 「말한 초도 빼기」: 사용자가 말한 시점(「19~20초 밟는 순간」 · 「마지막 4초」)도 초로 옮겨 쓰지 않는다.
   예전 쓰는 규칙은 「사용자가 말한 것은 남긴다」였고 점검은 초를 되돌려 보내서 둘이 서로 다른 말을 했다 */
test('사용자가 말한 시점도 초로 쓰지 않는다: 쓰는 규칙이 그렇게 말하고, 한 시점 꼴(at 19 seconds · in the last 4 seconds)도 다시 쓰게 한다', async ({ page }) => {
  const { seen, text } = await runChat(page, { writes: [story({ extra: 'At 19 seconds he steps on the brake. In the last 4 seconds the screen splits in two.' }), story()] });
  expect(seen.writes[0].sys).toContain('Times never stay, not even times the user gave');
  expect(seen.writes[0].sys).toContain('Only a camera wish the user asked for in their own words');   // 카메라 바람은 남긴다
  expect(seen.writes[0].sys).not.toContain('except what the user asked for in their own words');
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].input.mustFix.join()).toContain('also the times the user gave');
  expect(text).toContain('\nStory\n');
  expect(text).not.toContain('19 seconds');
  const marks = await page.evaluate(() => {
    const t = window.SeedanceStory.__test, head = 'Overview: A 30-second comedy ad in a 16:9 frame.\nOverall Setup\nStory\n';
    const timed = body => t.faults(head + body, '', {}, '').some(f => /times in seconds/.test(f));
    return ['He waits a few seconds, then smiles.', 'Around the 20-second mark she turns.', 'From 0:12 the lights dim.', 'For the final 4 seconds the screen splits.', 'In the 1990s the shop opened.'].map(timed);
  });
  expect(marks).toEqual([false, true, true, true, false]);   // 「30-second ad」 · 「16:9」 · 「1990s」 같은 말은 초로 보지 않는다
});

/* 2026-12-21 실사용 기록 검토(「최적화 해서 고쳐줘」): 대화에서 사용자 뜻으로 다듬은 대사를, 이야기 글을 쓰는 AI 가
   「사용자가 준 줄은 글자 그대로」를 따라 원래 줄로 되돌릴 수 있었고 점검도 그것을 받았다 */
const LONG_LINE = '그동안 정말 고마웠어요 다음에 또 와 주세요';
test('「글로 시작」: 대화에서 다듬은 대사는 다듬은 말로 쓴다 — 원래 줄로 되돌리면 다시 쓰게 한다', async ({ page }) => {
  const { seen, text } = await runChat(page, { writes: [story({ line: LONG_LINE }), story()] }, {
    say: `오늘 문을 닫는 가게 이야기. 나레이션은 없이. 주인 대사는 "${LONG_LINE}". 최적화해서 고쳐줘.`,
    reply: `컷 길이에 맞춰 대사를 다듬었어요.\n1컷: 「${LONG_LINE}」 → 「고마웠어요.」\n되돌리고 싶은 줄은 말씀해 주세요.`
  });
  expect(seen.writes[0].input.keep.revised).toEqual([{ was: LONG_LINE, now: '고마웠어요.' }]);
  expect(seen.writes[0].sys).toContain('A line in keep.revised is spoken in its new words (now), never in its old words (was)');
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].input.mustFix.join()).toContain(`"${LONG_LINE}" was changed in the talk to "고마웠어요."`);
  expect(text).toContain('"고마웠어요."');
  expect(text).not.toContain(LONG_LINE);
  expect(seen.chatSys).toContain('그 말이 허락이다');   // 대화 규칙: 「최적화해서 고쳐줘」면 다시 묻지 않고 다듬어 넣는다
  expect(seen.chatSys).toContain('「원래 문장」 → 「수정 문장」');
});

test('「글로 시작」: 다듬은 대사 짝 찾기 — 이어진 다듬기는 마지막 말 · 되돌렸거나 사용자 줄이 아니면 짝이 아니다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(long => {
    const { revisedLines } = window.SeedanceStory.__test;
    const said = `주인 대사는 "${long}"`;
    const talk = (...replies) => [{ who: 'user', text: said }, ...replies.map(text => ({ who: 'assistant', text }))];
    return {
      one: revisedLines(talk(`「${long}」 → 「고마웠어요.」`), said, ['고마웠어요.']),
      label: revisedLines(talk(`원래 「주인: ${long}」 → 수정 「주인: 고마웠어요.」`), said, ['고마웠어요.']),
      chain: revisedLines(talk(`「${long}」 → 「정말 고마웠어요.」`, '「정말 고마웠어요.」 → 「고마웠어요.」'), said, ['고마웠어요.']),
      undone: revisedLines(talk(`「${long}」 → 「고마웠어요.」`), said, [long]),            // 사용자가 되돌려 기획에 원래 줄이 있다
      notApplied: revisedLines(talk(`「${long}」 → 「고마웠어요.」`), said, ['또 오세요.']),  // 안만 보이고 기획에는 넣지 않았다
      aiLine: revisedLines(talk('「어서 오세요 손님」 → 「어서 오세요」'), said, ['어서 오세요'])     // AI 가 지은 줄을 다듬은 것
    };
  }, LONG_LINE);
  expect(out.one).toEqual([{ was: LONG_LINE, now: '고마웠어요.' }]);
  expect(out.label).toEqual([{ was: LONG_LINE, now: '고마웠어요.' }]);
  expect(out.chain).toEqual([{ was: LONG_LINE, now: '고마웠어요.' }]);
  expect(out.undone).toEqual([]);
  expect(out.notApplied).toEqual([]);
  expect(out.aiLine).toEqual([]);
});

test('대사나 참조를 건드리는 고침은 받지 않고, 확인이 실패해도 글은 쓴다', async ({ page }) => {
  const bad = await runChat(page, { writes: [story()], reviews: [{ edits: [{ find: '"고마웠어요."', replace: '"감사합니다."', why: '공손하게 바꿈' }] }] });
  expect(bad.text).toContain('"고마웠어요."');
  expect(bad.log).not.toContain('공손하게 바꿈');
});

test('AI 가 답하지 못하면 샷마다 쓴 글이 남고 다시 쓰기 단추가 보인다', async ({ page }) => {
  const { seen, text, log } = await runChat(page, { writes: ['fail'] });
  expect(text).toContain('Shot 1 (');
  expect(log).toContain('이야기 중심으로 쓰지 못해');
  expect(seen.old).toBeGreaterThan(0);            // 남은 글은 예전처럼 기획과 맞춰 본다
  await expect(page.locator('#storyWriteBtn')).toBeVisible();
});

test('고장 격리: 이 조각이 없어도 예전 글로 마무리된다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'no-story', html => html.replace("const MODE_KEY = 'seedance.storyMode'", "null.broken; const MODE_KEY = 'seedance.storyMode'"));
  const { seen, text } = await runChat(page, { writes: [story()] }, { url });
  expect(seen.writes).toHaveLength(0);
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

test('여러 편: 고르기를 바꾸면 안 보이는 편까지 만들 글이 함께 바뀌고, 다시 바꾸면 이야기 글로 돌아온다', async ({ page }) => {
  const { seen } = await runChat(page, { writes: [story(), story().replace(/ Owner \(Korean\)[^\n]*/, '')] }, { seconds: 30, plan: { duration: '30s', total: 60, axes: { task: ['t2v'], lang: ['ko'], duration: ['30s'] },
    cuts: [{ scene: '주인이 상자를 건넨다', dialog: '고마웠어요.', speaker: '주인' }, { scene: '손님이 나선다', dialog: '' }, { scene: '주인이 문을 닫는다', dialog: '고마웠어요.', speaker: '주인' }, { scene: '불이 꺼진다', dialog: '' }] } });
  const n = await page.evaluate(() => (window.SeedanceVideoPlan() || { parts: [] }).parts.length);
  expect(n).toBe(2);
  expect(seen.writes.length).toBe(n);
  const all = () => page.evaluate(() => window.SeedanceVideoPlan().parts.map(part => (/^Story$/m.test(part.prompt) ? 'story' : /^Shot 1 \(/m.test(part.prompt) ? 'shots' : '?')));
  expect(new Set(await all())).toEqual(new Set(['story']));
  await page.click('#storyMode [data-mode="shots"]');
  expect(new Set(await all())).toEqual(new Set(['shots']));
  await page.click('#storyMode [data-mode="story"]');
  expect(new Set(await all())).toEqual(new Set(['story']));
});

test('참조 묶음은 지금 붙인 것 그대로 — 글을 쓴 뒤 붙이거나 빼도 맞는다', async ({ page }) => {
  await runChat(page, { writes: [story()] });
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
  const { seen, text } = await runChat(page, { writes: [story({ extra: 'He looks like @Image1.' }), story()] });
  expect(seen.writes).toHaveLength(2);
  expect(text).not.toContain('@Image1');
});

test('로그아웃하면 적어 둔 이야기 글을 지운다', async ({ page }) => {
  await runChat(page, { writes: [story()] });
  expect(await page.evaluate(() => localStorage.getItem('seedance.storyTexts'))).toContain('Overview');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  expect(await page.evaluate(() => localStorage.getItem('seedance.storyTexts'))).toBeNull();
});

test('대사 뜻풀이가 나중에 와도 이야기 글에 붙는다 · 나이 표현은 초로 보지 않는다', async ({ page }) => {
  const { seen, text } = await runChat(page, { writes: [story({ extra: 'Two people in their 20-30s pass by.' })] });
  expect(seen.writes).toHaveLength(1);
  expect(text).toContain('20-30s');
  await expect.poll(() => page.evaluate(() => lastPromptCn), { timeout: 8000 }).toContain('"고마웠어요." (Thank you).');
});

test('고르기를 바꿔도 손으로 고친 칸이 남고, 다른 도구로 쓴 편이 있어도 같은 일을 되풀이하지 않는다', async ({ page }) => {
  await runChat(page, { writes: [story(), story().replace(/ Owner \(Korean\)[^\n]*/, '')] }, { seconds: 30, plan: { duration: '30s', total: 60, axes: { task: ['t2v'], lang: ['ko'], duration: ['30s'] },
    cuts: [{ scene: '주인이 상자를 건넨다', dialog: '고마웠어요.', speaker: '주인' }, { scene: '손님이 나선다', dialog: '' }, { scene: '주인이 문을 닫는다', dialog: '고마웠어요.', speaker: '주인' }, { scene: '불이 꺼진다', dialog: '' }] } });
  await page.evaluate(() => { document.getElementById('ci_scene').value = 'a tiny shop by the sea'; renderPrompt(); });
  await page.click('#storyMode [data-mode="shots"]');
  expect(await page.evaluate(() => { const p = window.SeedanceVideoPlan(); return { field: contentInput.scene, text: lastPromptCn.includes('a tiny shop by the sea'), shown: p.shown, other: /^Shot 1 \(/m.test(p.parts.find(x => x.n !== p.shown).prompt) }; })).toEqual({ field: 'a tiny shop by the sea', text: true, shown: 1, other: true });
});

test('다른 도구로 쓴 편이 섞여 있어도 같은 일을 되풀이하지 않는다', async ({ page }) => {
  await runChat(page, { writes: [story(), story().replace(/ Owner \(Korean\)[^\n]*/, '')] }, { seconds: 30, plan: { duration: '30s', total: 60, axes: { task: ['t2v'], lang: ['ko'], duration: ['30s'] },
    cuts: [{ scene: '주인이 상자를 건넨다', dialog: '고마웠어요.', speaker: '주인' }, { scene: '손님이 나선다', dialog: '' }, { scene: '주인이 문을 닫는다', dialog: '고마웠어요.', speaker: '주인' }, { scene: '불이 꺼진다', dialog: '' }] } });
  const key = await page.evaluate(() => { const k = Object.keys(localStorage).find(name => { try { return Array.isArray(JSON.parse(localStorage.getItem(name)).parts); } catch (e) { return false; } }); const d = JSON.parse(localStorage.getItem(k)); d.parts[1].tool = 'seedance_2_5'; window.__saved = JSON.stringify(d); return k; });
  await page.addInitScript(([k, v]) => { if (!sessionStorage.getItem('once')) { sessionStorage.setItem('once', '1'); localStorage.setItem(k, v); } }, [key, await page.evaluate(() => window.__saved)]);
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && window.SeedanceVideoPlan && window.SeedanceVideoPlan());
  await passGate(page);
  const saves = await page.evaluate(async k => {
    let n = 0; const real = Storage.prototype.setItem; Storage.prototype.setItem = function (name, v) { if (name === k) n++; return real.call(this, name, v); };
    document.querySelector('#storyMode [data-mode="shots"]').click();
    await new Promise(r => setTimeout(r, 300));
    const before = n;
    Array.from(document.querySelectorAll('button')).filter(b => b.textContent.trim() === '📄 2편 보기').slice(0, 1).forEach(b => b.click());
    await new Promise(r => setTimeout(r, 900));
    Storage.prototype.setItem = real;
    return { before, after: n - before, shown: window.SeedanceVideoPlan().shown };
  }, key);
  expect(saves.shown).toBe(2);
  expect(saves.after).toBeLessThan(6);
});

test('칸을 고친 뒤 다시 쓰면 새 글이 된다 · 따옴표로 묶인 말은 문제 삼지 않는다', async ({ page }) => {
  const { seen } = await runChat(page, { writes: [story()] });
  expect(seen.writes).toHaveLength(1);
  const again = await page.evaluate(() => { document.getElementById('ci_scene').value = 'a shop called "Small House"'; renderPrompt(); return lastPromptCn.includes('Small House'); });
  expect(again).toBe(true);
  await page.click('#storyWriteBtn');
  await expect.poll(() => seen.writes.length).toBe(2);
  await page.waitForFunction(() => !AITabs.isBusy());
  await expect.poll(() => page.evaluate(() => lastPromptCn)).toContain('\nStory\n');
  expect(await page.evaluate(() => [window.SeedanceStory.mode(), localStorage.getItem('seedance.storyMode')])).toEqual(['story', null]);   // 쓰기 단추는 고르기를 바꾸지 않는다
});

/* 2026-12-18 카드 없앰: 대사는 사용자 말이 이긴다. 사용자가 말하지 않은 기획의 대사는 빼도 되고, 아무도 말하지 않은 대사는 안 된다 */
test('「글로 시작」: 사용자가 말하지 않은 기획의 대사는 빼도 글을 받고, 새로 지어낸 대사는 다시 쓰게 한다', async ({ page }) => {
  const quiet = story().replace(/ Owner \(Korean\) \[warm; slow; soft\]: "고마웠어요\."/, '');
  expect(quiet).not.toContain('고마웠어요');
  const dropped = await runChat(page, { writes: [quiet] });
  expect(dropped.seen.writes).toHaveLength(1);
  expect(dropped.text).toContain('\nStory\n');
  expect(dropped.text).not.toContain('고마웠어요');
  expect(dropped.log).toContain('이야기 중심으로 썼어요');
});

test('「글로 시작」: 아무도 말하지 않은 대사를 넣으면 다시 쓰게 하고, 고칠 것에 쓸 수 있는 대사를 알려 준다', async ({ page }) => {
  const { seen } = await runChat(page, { writes: [story({ line: '또 오세요.' }), story()] });
  expect(seen.writes).toHaveLength(2);
  expect(seen.writes[1].input.mustFix.join()).toContain('"또 오세요."');
  expect(seen.writes[1].input.mustFix.join()).toContain('"고마웠어요."');
});

/* 리뷰 2026-12-18: 문장부호만 다른 두 줄(「네.」 · 「네?」)을 둘 다 바르게 쓰면 받는다 — 예전 셈은 늘 틀렸다 하고 샷 글로 돌아갔다 */
test('「글로 시작」: 문장부호만 다른 두 대사를 셈 · 짧은 낱말이 설명에 섞였다고 사용자 대사로 치지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const t = window.SeedanceStory.__test;
    const base = 'Shot 1 (0:00–0:03) A: Mom (Korean) [soft]: "네." Shot 2 B: Son (Korean) [rising]: "네?"';
    const head = 'Overview: x\nOverall Setup\nStory\n';
    const both = head + 'Mom (Korean) [soft]: "네." Son (Korean) [rising]: "네?"';
    const none = head + 'Mom nods.';
    return {
      both: t.faults(both, base, {}, '엄마랑 아들이 네 하고 대답하는 장면').filter(f => /spoken|stand|neither/.test(f)),
      none: t.faults(none, base, {}, '엄마랑 아들이 네 하고 대답하는 장면').filter(f => /spoken|stand|neither/.test(f)),
      quoted: t.faults(none, base, {}, '아들이 "네?" 하고 되묻는다').filter(f => /spoken|stand|neither/.test(f))
    };
  });
  expect(out.both).toEqual([]);
  expect(out.none).toEqual([]);              // 사용자가 대사를 주지 않았으니 기획 대사는 빼도 된다
  expect(out.quoted.join()).toContain('must stand exactly 2');   // 사용자가 따옴표로 준 대사는 꼭 (문장부호만 다른 줄은 한 무리)
});

/* 2026-12-18: 공식 가이드에 있는 쓰기 규칙 · 길이 권하는 기준 · 대사가 길이에 들어가는지 알리기 */
test('이야기 글 규칙에 공식 가이드의 대사 전달 순서 · 감정 단서 한두 개 · 군중 생김새 · 왼쪽 오른쪽 · 음악은 목소리보다 작게 · 스타일 먼저가 들어 있다', async ({ page }) => {
  const { seen } = await runChat(page, { writes: [story()] });
  const sys = seen.writes[0].sys;
  ['the emotion and how strong it is, the tone and what the speaker wants, the pace, the volume', 'pin a pause or a stress to the word of the line it falls on',
   'one or two visible reactions', 'differ in age, build, hair, clothes and accessories', "whether left and right are the character's or the screen's",
   'the music stays quieter than the voices unless the user asks otherwise', 'leave a moment without words', 'one to three plain terms', 'Never add anything inside the quotation marks of a line']
    .forEach(piece => expect(sys).toContain(piece));
  expect(sys).toContain('Write no seconds, shot numbers');   // 카메라는 그대로 모델에게 맡긴다 (사용자 결정 유지)
});

test('길이를 권할 때 토막마다 초와 까닭을 보이라는 기준이 대화 규칙에 있다', async ({ page }) => {
  const { seen } = await runChat(page, { writes: [story()] });
  expect(seen.chatSys).toContain('토막 — 초 — 까닭');
  expect(seen.chatSys).toContain('한글 글자 수 ÷ 4초');
  expect(seen.chatSys).toContain('정하는 것은 사용자다');
});

test('대사가 길이에 빠듯하면 메이커가 어림한 초를 한 줄 알리고, 막거나 줄이지는 않는다', async ({ page }) => {
  const long = '오늘이 정말 마지막이라니 믿기지가 않네요 그동안 고마웠어요 정말로요';
  const { log, seen } = await runChat(page, { writes: [story()] }, { plan: { duration: '10s', axes: { task: ['t2v'], lang: ['ko'], duration: ['10s'] },
    cuts: [{ scene: '주인이 말한다', dialog: long, speaker: '주인' }, { scene: '손님이 답한다', dialog: '저도 고마웠어요 사장님 건강하세요 꼭이요', speaker: '손님' }] }, seconds: 10 });
  expect(log).toContain('⏱ 대사만 어림해도 약');
  expect(log).toContain('대사를 줄이거나 길이를 늘리는 걸 생각해 보세요');
  expect(seen.writes.length).toBeGreaterThan(0);   // 알리기만 하고 마무리는 그대로 된다
  expect(log).toContain('다 들어가지 않거나');   // 대사 50자 · 2줄 → 약 14초 > 10초
});

test('길이를 아직 정하지 않은 기획에는 대사 시간 알림을 띄우지 않는다 (20초로 잘못 셈하지 않게)', async ({ page }) => {
  const { log } = await runChat(page, { writes: [story()] }, { plan: { duration: '', axes: { task: ['t2v'], lang: ['ko'] },
    cuts: [{ scene: '주인이 말한다', dialog: '가'.repeat(80), speaker: '주인' }] } });
  expect(log).not.toContain('⏱ 대사만 어림해도');
});
