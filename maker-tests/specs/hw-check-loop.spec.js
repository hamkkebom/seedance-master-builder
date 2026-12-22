import { test, expect } from '@playwright/test';
import { openMaker, collectErrors, writeVariant, blockNetwork, passGate, chooseShots, chooseCardChat } from './helpers.js';
/* 노래 영상과 같은 기획 카드 길을 시험한다 (「글로 시작」은 2026-12-19 부터 카드 없이 스킬로 — chat-skill.spec.js) */
test.beforeEach(({ page }) => chooseCardChat(page));

test.beforeEach(({ page }) => chooseShots(page));   // 기획 대조는 샷마다 쓰는 글의 일이다

/*
 * 🔎 기획 대조 (Happy Wan 만): 요구 목록 → 쓰기 → 대조 → 걸린 칸만 고치기 → 다시 대조
 * 지키는 것: 대사·컷 길이는 바뀌지 않는다 · 나아졌을 때만 쓴다 · AI 가 답하지 못하면 처음 쓴 글 그대로 · 고친 것은 대화에 적는다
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
const NEED = { items: [{ need: '가게는 오늘 문을 닫는다', from: 'user', parts: [] }, { need: '나레이션은 없다', from: 'user', parts: [] }] };
const verdict = (...v) => ({ needs: v.map((x, i) => ({ n: i + 1, v: x, quote: '' })) });
/* 다시 볼 때: 고친 글에서 근거 구절을 든다 */
const proved = (quote, ...v) => ({ needs: v.map((x, i) => ({ n: i + 1, v: x, quote })) });
const fault = (quote, why, size = 2) => ({ walk: [], faults: [{ shot: 1, quote, why, size }] });

/* 대화 → 마무리까지 가짜 답으로 돈다. answers: { list, checks: [..], walks: [..], fixes: [..] } — 값이 'fail' 이면 서버 오류 */
async function runChat(page, answers, { tool = 'happy_wan', url, plan = {}, seconds = 15 } = {}) {
  if (url) { await blockNetwork(page); await page.goto(url); await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0); await passGate(page); }
  else await openMaker(page);
  const seen = { list: [], checks: [], walks: [], fixes: [], composer: 0 };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(body.messages[0].content), user = body.messages[body.messages.length - 1].content;
    const send = (message, finish = 'stop') => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: finish, message }] }) });
    const give = value => (value === 'fail' || value === undefined ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : send({ role: 'assistant', content: JSON.stringify(value) }));
    if (body.tools) {
      seen.composer++;
      const fields = await page.evaluate(() => Object.fromEntries(AI_CONTENT_FIELDS.map(f => [f, ''])));
      const args = { axes: { task: ['t2v'], lang: ['ko'], duration: [`${seconds}s`], voice: ['calm'], speaker: ['mid_f'] }, cast: [{ name: 'Owner', gender: 'f', voice: 'shop owner, female, sixties, low warm voice' }], content: Object.assign(fields, { subject: 'the owner and a guest', event: 'a quiet goodbye', scene: 'a small shop' }), timeline: CUTS.map(cut => Object.assign({}, cut, seconds === 30 ? { sec: 15 } : {})) };
      if (tool !== 'happy_wan') {   // 중국어로 쓰는 도구
        Object.assign(args.content, { subject: '店主和客人', event: '安静的告别', scene: '一家小店' });
        args.cast[0].voice = '店主，女性，六十多岁，声音低沉温暖';
        args.timeline = CUTS.map(cut => Object.assign({}, cut, { scene: cut.dialog ? '店主把盒子递给客人' : '客人走出店门', speaker: cut.dialog ? '店主' : '', delivery: cut.dialog ? '温暖缓慢' : '', cam: '固定机位中景', light: '暖色灯光' }));
      }
      return send({ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: body.tools[0].function.name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
    }
    if (/꼭 지켜야 할 것/.test(sys)) { seen.list.push(JSON.parse(user)); return give(answers.list); }
    if (/맞춰 보는 검수자/.test(sys)) { seen.checks.push(JSON.parse(user)); return give(answers.checks[Math.min(seen.checks.length, answers.checks.length) - 1]); }
    if (/스크립터/.test(sys)) { seen.walks.push(JSON.parse(user)); const walks = answers.walks || [{ walk: [], faults: [] }]; return give(walks[Math.min(seen.walks.length, walks.length) - 1]); }
    if (/걸린 곳만 고치는/.test(sys)) { seen.fixes.push(JSON.parse(user)); return give(answers.fixes[Math.min(seen.fixes.length, answers.fixes.length) - 1]); }
    if (/^너는 번역기다/.test(sys) || /translator/i.test(sys.slice(0, 60))) return send({ role: 'assistant', content: JSON.stringify({ items: JSON.parse(user).map(() => 'Thank you.') }) });
    if (!/기획/.test(sys) || /작업 유형/.test(sys.slice(0, 200))) return send({ role: 'assistant', content: JSON.stringify({ task: 't2v' }) });
    return send({ role: 'assistant', content: JSON.stringify({ ...PLAN, plan: { ...PLAN.plan, ...plan } }) });
  });
  await page.evaluate(t => { setMakerTool(t, { source: 'picker', persist: false }); AITabs.select('chat'); }, tool);
  await page.fill('#aiChatInput', '오늘 문을 닫는 가게 이야기. 나레이션은 없이.');
  await page.click('#aiChatSendBtn');
  await page.waitForTimeout(200);
  await page.waitForFunction(() => !AITabs.isBusy());
  for (let i = 0; i < 2 && !seen.composer; i++) { await page.click('#aiChatFinalizeBtn'); await page.waitForTimeout(300); await page.waitForFunction(() => !AITabs.isBusy(), null, { timeout: 30000 }); }
  expect(seen.composer).toBe(plan.total ? 2 : 1);
  return { seen, text: await page.evaluate(() => lastPromptCn), log: await page.evaluate(() => document.getElementById('aiChatLog').innerText) };
}

test('빠진 것을 찾아 그 칸만 고치고, 다시 맞춰 본 뒤, 무엇을 고쳤는지 대화에 적는다', async ({ page }) => {
  const errors = collectErrors(page);
  const { seen, text, log } = await runChat(page, {
    list: NEED, checks: [verdict('missing', 'missing'), { needs: [{ n: 1, v: 'ok', quote: 'closes for good today' }, { n: 2, v: 'ok', quote: 'no narration' }] }],
    fixes: [{ edits: [{ path: 'scene', text: 'a small shop that closes for good today' }, { path: 'constraint', text: 'no narration' }], cannot: [] }]
  });
  expect(seen.list).toHaveLength(1);
  expect(seen.list[0].says.join()).toContain('오늘 문을 닫는 가게');
  expect(seen.checks).toHaveLength(2);
  expect(seen.checks[0].prompt).not.toContain('closes for good');
  expect(seen.checks[1].prompt).toContain('closes for good today');
  expect(text).toContain('closes for good today');
  expect(text).toMatch(/no narration/i);
  expect(text).toContain('고마웠어요.');
  expect(log).toContain('지킬 것 2개');
  expect(log).toContain('2곳을 고쳤어요');
  expect(log).toContain('가게는 오늘 문을 닫는다');
  expect(errors).toEqual([]);
});

test('대사·길이·축을 바꾸려는 답은 받지 않고, 나아지지 않은 고침은 되돌린다', async ({ page }) => {
  const { seen, text, log } = await runChat(page, {
    list: NEED, checks: [verdict('missing', 'ok'), verdict('missing', 'missing')],
    fixes: [{ edits: [{ path: 'cut 1.dialog', text: '다른 대사' }, { path: 'cut 1.sec', text: '3' }, { path: 'axes', text: '{}' }, { path: 'scene', text: 'a worse shop' }], cannot: [] }]
  });
  expect(seen.checks[1].prompt).toContain('a worse shop');
  expect(seen.checks[1].prompt).toContain('고마웠어요.');
  expect(seen.checks[1].prompt).not.toContain('다른 대사');
  expect(text).not.toContain('a worse shop');
  expect(text).toContain('a small shop');
  expect(log).toContain('아직 안 맞아요: 가게는 오늘 문을 닫는다');
  expect(log).not.toContain('곳을 고쳤어요');
});

test('대조 AI 가 답하지 못하면 처음 쓴 글 그대로 완성되고, 못 했다고 알린다', async ({ page }) => {
  const { text, log, seen } = await runChat(page, { list: 'fail', checks: ['fail'], fixes: ['fail'] });
  expect(seen.checks).toHaveLength(0);
  expect(text).toContain('a small shop');
  expect(text).toContain('고마웠어요.');
  expect(log).toContain('맞춰 보지 못했어요');
});

test('고치기만 실패하면 처음 쓴 글을 쓰고, 찾은 문제를 남은 것으로 알린다', async ({ page }) => {
  const { text, log } = await runChat(page, { list: NEED, checks: [verdict('missing', 'ok')], fixes: ['fail'] });
  expect(text).toContain('a small shop');
  expect(log).toContain('아직 안 맞아요: 가게는 오늘 문을 닫는다');
});

test('원래 글에 있던 흠을 다시 볼 때 새로 찾아도, 잘 고친 글은 남긴다 (그 흠은 남은 것으로 알린다)', async ({ page }) => {
  const { text, log, seen } = await runChat(page, {
    list: NEED, checks: [verdict('missing', 'ok'), proved('closes for good today', 'ok', 'ok')],
    walks: [{ walk: [], faults: [] }, fault('The guest walks out through the door', '손님이 문을 연 적이 없다', 3)],
    fixes: [{ edits: [{ path: 'scene', text: 'a small shop that closes for good today' }], cannot: [] }, 'fail']
  });
  expect(seen.fixes.length).toBeGreaterThan(1);
  expect(text).toContain('closes for good today');
  expect(log).toContain('1곳을 고쳤어요');
  expect(log).toContain('어색할 수 있어요: 손님이 문을 연 적이 없다');
});

test('고친 탓에 더 큰 문제가 생기면 되돌린다', async ({ page }) => {
  const { text } = await runChat(page, {
    list: NEED, checks: [verdict('weak', 'ok'), proved('a burning shop', 'ok', 'ok')],
    walks: [{ walk: [], faults: [] }, fault('a burning shop', '가게가 불탄다', 3)],
    fixes: [{ edits: [{ path: 'scene', text: 'a burning shop' }], cannot: [] }]
  });
  expect(text).not.toContain('a burning shop');
});

test('모순 찾기만 실패해도 요구 대조로 고치고, 다 못 봤다고 알린다', async ({ page }) => {
  const { text, log } = await runChat(page, { list: NEED, checks: [verdict('missing', 'ok'), proved('closes for good today', 'ok', 'ok')], walks: ['fail'], fixes: [{ edits: [{ path: 'scene', text: 'a small shop that closes for good today' }], cannot: [] }] });
  expect(text).toContain('closes for good today');
  expect(log).toContain('다 보지 못했어요');
});

test('다시 볼 때 모순 찾기가 실패하면 앞에서 찾은 모순을 풀린 것으로 치지 않는다', async ({ page }) => {
  const { log } = await runChat(page, { list: NEED, checks: [verdict('missing', 'ok'), proved('closes for good today', 'ok', 'ok')], walks: [fault('The guest walks out through the door', '손님이 문을 연 적이 없다'), 'fail'], fixes: [{ edits: [{ path: 'scene', text: 'a small shop that closes for good today' }], cannot: [] }, 'fail'] });
  expect(log).toContain('1곳을 고쳤어요');
  expect(log).toContain('어색할 수 있어요: 손님이 문을 연 적이 없다');
});

test('글에 없는 구절을 든 지적은 버린다', async ({ page }) => {
  const { seen, log } = await runChat(page, { list: NEED, checks: [verdict('ok', 'ok')], walks: [fault('a dragon flies', '용이 나온다', 3)], fixes: ['fail'] });
  expect(seen.fixes).toHaveLength(0);
  expect(log).toContain('모두 들어 있어요');
});

test('Seedance 는 예전처럼 한 번만 쓴다', async ({ page }) => {
  const { seen, log, text } = await runChat(page, { list: NEED, checks: [verdict('missing', 'missing')], fixes: ['fail'] }, { tool: 'seedance_2_5' });
  expect(seen.list.length + seen.checks.length + seen.walks.length + seen.fixes.length).toBe(0);
  expect(text).toContain('店主把盒子递给客人');
  expect(log).not.toContain('기획 대조');
});

test('대조 조각이 고장 나도 프롬프트는 완성된다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'no-check-loop', html => html.replace("  const MAX_ROUNDS = 2;", "  throw new Error('고장');"));
  const { text, seen, log } = await runChat(page, { list: NEED, checks: [verdict('missing', 'ok')], fixes: ['fail'] }, { url });
  expect(seen.list).toHaveLength(0);
  expect(text).toContain('a small shop');
  expect(log).not.toContain('기획 대조');
});

test('콘티 글: 대사 번호표가 달라지거나 한국어가 섞인 고침은 받지 않는다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const part = { shots: [{ from: 0, to: 5, says: [{ who: '주인', text: '안녕' }] }] };
    const out = { grade: 'A live-action film', overall: 'a goodbye', absent: ['text'], refs: [{ name: 'a', look: 'old man' }], shots: [{ text: 'He speaks {L1}' }] };
    const a = SeedanceCheckLoop.board({ part, show: v => JSON.stringify(v) });
    return {
      fields: a.fields(out),
      lost: a.put(out, [{ path: 'shot 1', text: 'He speaks' }]),
      korean: a.put(out, [{ path: 'scene', text: '가게 안' }]),
      good: a.put(out, [{ path: 'shot 1', text: 'He bows and speaks {L1}' }, { path: 'absent', text: 'text, narration' }, { path: 'look 1', text: 'old shop owner' }]),
      same: out.shots[0].text
    };
  });
  expect(r.fields['shot 1']).toBe('He speaks {L1}');
  expect(r.lost).toBeNull();
  expect(r.korean).toBeNull();
  expect(r.good.shots[0].text).toBe('He bows and speaks {L1}');
  expect(r.good.absent).toEqual(['text', 'narration']);
  expect(r.good.refs[0].look).toBe('old shop owner');
  expect(r.same).toBe('He speaks {L1}');
});

test('여러 편: 1편에서 고친 장소 글이 2편으로 이어지고, 2편에서는 공통 칸과 목소리를 고치지 못한다 · 요구 목록은 한 번만', async ({ page }) => {
  const cut = (scene, dialog = '') => ({ scene, dialog, speaker: dialog ? '주인' : '' });
  const { seen, log, text } = await runChat(page, {
    list: { items: [{ need: '가게는 오늘 문을 닫는다', from: 'user', parts: [] }, { need: '손님이 떠난다', from: 'user', parts: [2] }] },
    checks: [verdict('missing'), proved('closes for good today', 'ok'), verdict('ok', 'missing'), verdict('ok', 'missing')],
    fixes: [{ edits: [{ path: 'scene', text: 'a small shop that closes for good today' }], cannot: [] }, { edits: [{ path: 'scene', text: 'another place' }, { path: 'voice 1', text: 'a new voice' }], cannot: [] }]
  }, { seconds: 30, plan: { duration: '30s', total: 60, axes: { task: ['t2v'], lang: ['ko'], duration: ['30s'] }, cuts: [cut('주인이 상자를 건넨다', '고마웠어요.'), cut('손님이 나선다'), cut('주인이 문을 닫는다', '고마웠어요.'), cut('불이 꺼진다')] } });
  expect(seen.list).toHaveLength(1);
  expect(seen.checks[0].part.n).toBe(1);
  expect(seen.checks[0].needs).toHaveLength(1);   // 2편 일은 1편에서 묻지 않는다
  expect(seen.checks[2].part.n).toBe(2);
  expect(seen.checks[2].prompt).toContain('closes for good today');
  expect(seen.checks[2].prompt).toMatch(/part 2 of 2/);
  expect(seen.fixes[0].guide.scene).toContain('모든 편에 그대로');
  expect(Object.keys(seen.fixes[1].fields)).not.toContain('scene');
  expect(Object.keys(seen.fixes[1].fields)).not.toContain('voice 1');
  expect(text).toMatch(/part 1 of 2/);   // 끝나면 1편부터 보여 준다
  expect(text).toContain('closes for good today');
  expect(text).not.toContain('another place');
  expect(log).toContain('1편 기획 대조');
  expect(log).toContain('2편 기획 대조');
});

test('기다리는 사이 로그아웃하면 오류 없이 멈춘다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  const left = await page.evaluate(async () => {
    let on = true;
    const loop = SeedanceCheckLoop;
    const value = { a: 1 };
    const r = await loop.run({ credentials: { apiKey: '', model: '' }, says: [], plan: {}, parts: [{ n: 1 }], part: { n: 1 }, value, adapter: { show: () => 'x' }, alive: () => on });
    return r.value === value && r.report.ok === false;
  });
  expect(left).toBe(true);
  expect(errors).toEqual([]);
});

/* 콘티 탭: 실제 「프롬프트 쓰기」 길을 끝까지 */
const SB_PART = no => ({ no, title: `${no}편`, story: '순자가 말한다.', feeling: '따뜻함', sec: 6, uses: ['순자'], shots: [{ from: 0, to: 6, what: '순자가 인사한다.', says: [{ who: '순자', text: '여보세요' }, { who: '순자', text: '잘 지냈니' }] }] });
async function runBoard(page, testInfo, { fixText, failPart2 = false }) {
  const url = writeVariant(testInfo, 'board', html => html.replace('let work = blankWork();', "let work = blankWork();\nwindow.__sbCheck = { set: v => Object.assign(work, v), write: () => writePrompts(work.parts), work: () => work };"));
  await blockNetwork(page); await page.goto(url); await page.waitForFunction(() => typeof AITabs !== 'undefined' && Boolean(window.__sbCheck)); await passGate(page);
  let writes = 0;
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}'), sys = body.messages[0].content, input = body.messages[1].content;
    const send = value => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(value) } }] }) });
    if (/꼭 지켜야 할 것/.test(sys)) return send({ items: [{ need: '가게는 오늘 문을 닫는다', from: 'user', parts: [] }] });
    if (/맞춰 보는 검수자/.test(sys)) { const bad = !JSON.parse(input).prompt.includes('closes today'); return send({ needs: [{ n: 1, v: bad ? 'missing' : 'ok', quote: bad ? '' : 'closes today' }] }); }
    if (/스크립터/.test(sys)) return send({ walk: [], faults: [] });
    if (/걸린 곳만 고치는/.test(sys)) return send({ edits: [{ path: 'scene', text: 'a shop that closes today' }, { path: 'subtitle', text: 'Korean subtitles appear' }, ...(fixText ? [{ path: 'shot 1', text: fixText }] : [])], cannot: [] });
    if (++writes > 1 && failPart2) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
    return send({ grade: 'A live-action film', arc: 'warm', scene: 'a shop', aesthetic: 'soft light', refs: [{ name: '순자', en: 'Sunja', look: 'a Korean grandmother' }], absent: [], camera: '', lang: 'Korean', overall: 'Sunja says hello', meanings: { L1: 'Hello', L2: 'Have you been well' }, sfx: '', music: '', mix: '', subtitle: '',
      shots: [{ from: 0, to: 6, cut: '', text: 'Sunja bows. Sunja (Korean) [soft; speaking]: "{L1}" Sunja (Korean) [warm; speaking]: "{L2}"' }] });
  });
  await page.evaluate(([parts, mats]) => {
    setMakerTool('happy_wan', { source: 'picker', persist: false }); AITabs.select('board');
    __sbCheck.set({ step: 4, view: 4, brief: { what: '가게 이야기', look: '실사', ratio: '16:9', total: 12, count: 2 }, parts, mats, talk: [{ role: 'user', text: '오늘 문 닫는 가게' }], prompts: {} });
  }, [[SB_PART(1), SB_PART(2)], [{ kind: 'person', name: '순자', look: '할머니', voice: '낮은 목소리' }]]);
  await page.evaluate(() => __sbCheck.write());
  await page.waitForFunction(() => !AITabs.isBusy());
  return page.evaluate(() => ({ prompts: Object.fromEntries(Object.entries(__sbCheck.work().prompts).map(([k, v]) => [k, v.text])), talk: __sbCheck.work().talk.map(m => m.text).join('\n') }));
}

test('콘티 탭: 빠진 것을 고쳐 편마다 저장하고, 무엇을 고쳤는지 편마다 적는다 · 자막 칸은 못 고친다', async ({ page }, testInfo) => {
  const { prompts, talk } = await runBoard(page, testInfo, {});
  for (const no of ['1', '2']) {
    expect(prompts[no]).toContain('closes today');
    expect(prompts[no]).toContain('여보세요');
    expect(prompts[no]).not.toContain('subtitles appear');
    expect(talk).toContain(`${no}편 기획 대조`);
  }
});

test('콘티 탭: 대사 차례나 말하는 사람을 바꾼 샷 글은 받지 않는다', async ({ page }, testInfo) => {
  const { prompts } = await runBoard(page, testInfo, { fixText: 'Minsu (Korean) [soft; speaking]: "{L1}" Sunja (Korean) [warm; speaking]: "{L2}"' });
  expect(prompts['1']).not.toContain('Minsu');
  expect(prompts['1']).toContain('closes today');
  const swapped = await page.evaluate(() => SeedanceCheckLoop.board({ part: { shots: [] }, show: v => v }).put({ shots: [{ text: 'A (Korean): "{L1}" A (Korean): "{L2}"' }] }, [{ path: 'shot 1', text: 'A (Korean): "{L2}" A (Korean): "{L1}"' }]));
  expect(swapped).toBeNull();
});

test('콘티 탭: 뒤 편 쓰기가 실패해도 앞 편에서 무엇을 고쳤는지 남는다', async ({ page }, testInfo) => {
  const { prompts, talk } = await runBoard(page, testInfo, { failPart2: true });
  expect(Object.keys(prompts)).toEqual(['1']);
  expect(talk).toContain('1편 기획 대조');
  expect(talk).toContain('1곳을 고쳤어요');
});

test('어기던 줄을 없앴는데 원래 있던 다른 줄이 아직 어긴다고 나오면, 그 고침은 버리지 않는다', async ({ page }) => {
  const at = (v, quote) => ({ needs: [{ n: 1, v: 'ok', quote: '' }, { n: 2, v, quote }] });
  const { text, seen } = await runChat(page, {
    list: NEED, checks: [at('changed', 'a small shop'), at('changed', 'The guest walks out')],
    fixes: [{ edits: [{ path: 'scene', text: 'a tiny store' }], cannot: [] }, 'fail']
  });
  expect(text).toContain('a tiny store');
  expect(seen.fixes[0].says.join()).toContain('오늘 문을 닫는 가게');
});
