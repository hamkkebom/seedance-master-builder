import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE } from './helpers.js';

/* 🎨 콘티 탭: 영상 제작 순서의 앞 다섯 단계 — 기획 → 이야기(빈 구간 점검) → 재료 그림 → 콘티 → 프롬프트(뼈대 7단).
   실제 도우미·Higgsfield·DeepSeek는 부르지 않는다 (가짜 응답) */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';

async function openWebMaker(page) {
  await blockNetwork(page);
  await page.addInitScript(code => { sessionStorage.setItem('seedanceHfSetupLater', '1'); localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceTestPollMs = 150; }, CODE);
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; });   // 이 시험들은 설치 안내 화면을 따로 보지 않는다 (helper-gate.spec.js)
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}
async function fakeHelper(page, { version = 6, videoCost = 150 } = {}) {
  const sent = { boards: [], costs: [], images: [], lists: 0, videos: [], videoCosts: [] };
  const made = [], videos = [];
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const paired = req.headers()['x-helper-token'] === CODE;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"짝맞춤 코드가 맞지 않습니다."}' });
    if (url.pathname === '/account') return ok({ signedIn: true, credits: 120, accountOk: true });
    /* 영상: 처음엔 만드는 중, 다음 확인 때 완성 */
    if (url.pathname === '/list') return ok({ items: videos.map(item => (item.seen++ ? { ...item, status: 'completed', video_url: `https://cdn.example/${item.id}.webm` } : item)).reverse() });
    if (url.pathname === '/cost') {
      sent.videoCosts.push(Object.fromEntries(url.searchParams));
      return videoCost ? ok({ credits: videoCost }) : route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"값을 묻지 못했습니다."}' });
    }
    if (url.pathname === '/generate') {
      const body = JSON.parse(req.postData() || '{}');
      sent.videos.push(body);
      const id = `video-${videos.length + 1}`;
      videos.push({ id, status: 'queued', job_type: 'happy_wan', created_at: new Date().toISOString(), video_url: '', seen: 0 });
      return ok({ id, status: 'queued' });
    }
    if (url.pathname === '/storyboard/cost') { sent.costs.push(Object.fromEntries(url.searchParams)); return ok({ credits: 2 }); }
    if (url.pathname === '/storyboard/image') { sent.images.push(url.searchParams.get('id')); return ok({ data: `data:image/png;base64,${Buffer.from(url.searchParams.get('id')).toString('base64')}` }); }
    if (url.pathname === '/storyboard/list') {
      sent.lists++;
      // 처음엔 그리는 중, 다음 확인 때 완료 (새것이 위)
      const items = made.map(item => (item.seen++ ? { ...item, status: 'completed', image_url: `https://cdn.example/${item.id}.png` } : item)).reverse();
      return ok({ items, usedToday: made.length, dailyLimit: 40 });
    }
    if (url.pathname === '/storyboard') {
      const body = JSON.parse(req.postData() || '{}');
      sent.boards.push(body);
      const id = `board-${made.length + 1}`;
      made.push({ id, status: 'queued', created_at: new Date().toISOString(), aspect_ratio: body.aspect_ratio, image_url: '', seen: 0 });
      return ok({ id, status: 'queued' });
    }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
/* DeepSeek 가짜: 시스템 글로 어떤 요청인지(대화·점검·프롬프트) 가려 답한다 */
async function fakeAI(page, { chat = [], audits = [], writer = null } = {}) {
  const calls = { chat: [], audit: [], writer: [] };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (!Array.isArray(body.messages)) return route.abort();   // 키 확인 같은 다른 요청
    const system = body.messages[0].content;
    let answer;
    if (system.includes('빈 구간을 찾는 점검자')) { calls.audit.push(body); answer = audits[calls.audit.length - 1] || { gaps: [] }; }
    else if (system.includes('프롬프트의 재료를 영어로')) { calls.writer.push(body); answer = writer(JSON.parse(body.messages[1].content), calls.writer.length); }
    else { calls.chat.push(body); answer = chat[calls.chat.length - 1]; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(answer) } }] }) });
  });
  return calls;
}

const BRIEF = { what: '할머니가 손녀의 전화를 받고 웃는다', look: '극장용 3D 애니메이션', ratio: '16:9', total: 24, count: 2 };
const MATS = [
  { kind: 'person', name: '순자', look: '70대 초반 한국 할머니, 짧은 파마 머리, 연보라 카디건', voice: '낮고 따뜻한 목소리' },
  { kind: 'prop', name: '휴대폰', look: '낡은 흰색 스마트폰, 꽃무늬 케이스', voice: '' },
  { kind: 'place', name: '거실', look: '오래된 아파트 거실, 아침 햇빛이 드는 창', voice: '' }
];
const PART1 = { no: 1, title: '혼자 먹는 아침', story: '순자가 혼자 아침을 먹다가 휴대폰이 울린다.', feeling: '쓸쓸함에서 놀람으로', sec: 12, uses: ['순자', '휴대폰', '거실'], shots: [
  { from: 0, to: 4, what: '순자가 식탁에서 혼자 밥을 먹는다. 숟가락이 느리다.', says: [] },
  { from: 4, to: 8, what: '휴대폰이 식탁 위에서 울린다. 순자가 고개를 든다.', says: [] },
  { from: 8, to: 12, what: '순자가 휴대폰을 귀에 댄다.', says: [{ who: '순자', text: '여보세요…' }] }
] };
const PART2 = { no: 2, title: '손녀의 목소리', story: '손녀 목소리를 듣고 순자가 웃는다.', feeling: '놀람에서 기쁨으로', sec: 12, uses: ['순자', '휴대폰'], shots: [
  { from: 0, to: 5, what: '순자의 눈이 커지고 입꼬리가 올라간다.', says: [{ who: '순자', text: '아이고, 우리 강아지!' }] },
  { from: 5, to: 12, what: '순자가 창가로 걸어가 웃는다.', says: [] }   // 7초 — 한 샷 3~6초를 넘는다
] };
const PART2_FIXED = { ...PART2, shots: [PART2.shots[0], { from: 5, to: 9, what: '순자가 창가로 걸어간다.', says: [] }, { from: 9, to: 12, what: '순자가 창가에서 웃는다.', says: [{ who: '순자', text: '밥은 먹었고?' }] }] };
/* 프롬프트 재료 — 대사 번호표를 그대로 쓰고 마지막 샷은 hold */
const goodWriter = input => ({
  grade: `a ${input.part.sec}-second scene from a theatrical 3D animated feature film`, arc: 'Loneliness turns into warm surprise.',
  refs: input.materials.map(m => ({ name: m.name, en: m.name === '순자' ? 'Sunja, a Korean grandmother in her early seventies; low warm voice' : m.name === '휴대폰' ? 'the phone, an old white smartphone' : 'the living room of an old apartment' })),
  absent: input['다른 편에만 나오는 재료'], overall: 'Sunja answers a call from her granddaughter.',
  shots: input.part.shots.map((shot, i, all) => ({ from: shot.from, to: shot.to, cut: i ? 'hard cut' : '', text: `Sunja acts.${shot.says.map(line => ` Sunja says (softly): "${line.tag}"`).join('')}${i === all.length - 1 ? ' She is seen from the front, hold.' : ''}` })),
  sfx: 'A phone buzzing on a wooden table.', music: 'A soft piano enters at the end.'
});

test('콘티 탭: 기획 → 이야기(빈 구간 점검) → 재료 그림 → 콘티 → 프롬프트를 단계마다 확인하며 넘어간다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  const ai = await fakeAI(page, {
    chat: [
      { reply: '기획이 정해졌어요. 아래 확인 단추를 눌러 주세요.', suggestions: ['좋아요'], brief: BRIEF },
      { reply: '2편으로 이야기를 썼어요.', suggestions: [], parts: [PART1, PART2], mats: MATS },
      { reply: '2편의 긴 샷을 둘로 나눴어요.', suggestions: [], parts: [PART2_FIXED] },
      { reply: '순자의 카디건을 진한 보라로 바꿨어요. 다시 그려 주세요.', suggestions: [], mats: [{ ...MATS[0], look: '70대 초반 한국 할머니, 짧은 파마 머리, 진보라 카디건' }] }   // 바뀐 재료만 와도 나머지 재료와 그림은 그대로
    ],
    audits: [{ gaps: [{ part: 1, shot: 3, item: '대사 간격', problem: '전화를 받자마자 말한다', fix: '귀에 대고 1초 쉰다' }] }, { gaps: [] }],
    writer: goodWriter
  });
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');

  /* 단계 줄: 9단계가 보이고, 6~9단계는 닫혀 있다 */
  await expect(page.locator('#sbSteps li')).toHaveText(['1기획', '2이야기', '3재료 그림', '4콘티', '5프롬프트', '6시험', '7편별 생성', '8목소리 교체', '9소리·편집']);
  await expect(page.locator('#sbSteps li[data-state="later"]')).toHaveCount(1);   // 9 소리·편집
  await expect(page.locator('#sbSteps li button').nth(5)).toBeDisabled();
  await expect(page.locator('#sbGo')).toBeDisabled();
  await expect(page.locator('#sbChatLog')).toContainText('어떤 영상을 만들까요?');

  /* 1 기획 */
  await page.fill('#sbChatInput', '할머니가 손녀 전화를 받고 웃는 24초 애니메이션');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('기획이 정해졌어요');
  expect(ai.chat[0].messages[0].content).toContain('1 기획 → 2 이야기 → 3 재료 그림 → 4 콘티 → 5 프롬프트');
  expect(ai.chat[0].messages[0].content).not.toMatch(/브랜드 노출|심의/);   // 범용 순서 — 광고 전용 항목은 넣지 않는다
  expect(ai.chat[0].messages.at(-1).content).toContain('지금 단계: 1 기획');
  await expect(page.locator('#sbStage')).toContainText('극장용 3D 애니메이션');
  await expect(page.locator('#sbStage')).toContainText('24초 — 한 편은 45초까지 · 2편');
  await expect(page.locator('#sbGo')).toHaveText('✓ 기획 확인 — 이야기로');
  await page.click('#sbGo');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('2이야기');
  await expect(page.locator('#sbChatLog')).toContainText('이야기 단계예요');

  /* 2 이야기 — 샷 시간이 틀리면 점검도, 넘어가기도 막힌다 */
  await page.locator('#sbChatSuggest .ai-chip', { hasText: '이야기 써 줘' }).click();
  await expect(page.locator('#sbChatLog')).toContainText('2편으로 이야기를 썼어요');
  await expect(page.locator('#sbStage .sb-issues')).toContainText('2편 샷 2: 길이가 7초예요 (한 샷은 3~6초)');
  await expect(page.locator('#sbStage .sb-audit button', { hasText: '빈 구간 점검' })).toBeDisabled();
  await expect(page.locator('#sbGo')).toBeDisabled();
  expect(ai.chat[1].messages.at(-1).content).toContain('지금 단계: 2 이야기');
  await page.fill('#sbChatInput', '2편 긴 샷을 나눠 줘');
  await page.click('#sbChatSendBtn');
  await expect(page.locator('#sbChatLog')).toContainText('긴 샷을 둘로 나눴어요');
  expect(ai.chat[2].messages.at(-1).content).toContain('화면이 찾은 문제');
  await expect(page.locator('#sbStage .sb-issues')).toHaveCount(0);
  await expect(page.locator('#sbStage .sb-part')).toHaveCount(2);
  /* 빈 구간 점검: 한 곳이 나오면 못 넘어간다 → 「이대로 진행」하거나 고친 뒤 다시 점검 */
  await page.locator('#sbStage .sb-audit button', { hasText: '빈 구간 점검' }).click();
  await expect(page.locator('#sbStage .sb-audit')).toContainText('빈 구간 1곳');
  await expect(page.locator('#sbStage .sb-audit')).toContainText('1편 샷 3 · 대사 간격 — 전화를 받자마자 말한다 → 귀에 대고 1초 쉰다');
  expect(ai.audit[0].messages[0].content).toContain('결과를 미리 알려 긴장감을 깨는 장면');
  await expect(page.locator('#sbGo')).toBeDisabled();
  await page.locator('#sbStage .sb-audit button', { hasText: '다시 점검' }).click();
  await expect(page.locator('#sbStage .sb-audit')).toContainText('빈 구간 없음');
  await expect(page.locator('#sbGo')).toHaveText('✓ 이야기 확인 — 재료 그림으로');
  await page.click('#sbGo');

  /* 3 재료 그림 — 값을 보여 주고 확인받은 뒤 한 장씩 부탁한다 */
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('3재료 그림');
  await expect(page.locator('#sbStage .sb-mat')).toHaveCount(3);
  await expect(page.locator('#sbGo')).toBeDisabled();
  await page.locator('#sbStage button', { hasText: '안 그린 재료 모두 그리기 (3장)' }).click();
  await expect.poll(() => sent.boards.length).toBe(3);
  expect(asked.at(-1)).toContain('재료 그림 3장을 그릴까요?');
  expect(asked.at(-1)).toContain('순자(인물), 휴대폰(소품), 거실(장소)');
  expect(asked.at(-1)).toContain('약 6 크레딧');
  expect(sent.boards.map(b => b.aspect_ratio)).toEqual(['2:3', '1:1', '16:9']);
  expect(sent.boards[0].prompt).toContain('Exactly one character: 순자 — 70대 초반 한국 할머니');
  expect(sent.boards[0].prompt).toContain('Visual style: 극장용 3D 애니메이션.');
  expect(sent.boards[2].prompt).toContain('no people');
  expect(sent.boards.every(b => b.images.length === 0)).toBe(true);
  await expect(page.locator('#sbStage .sb-mat img.sb-img')).toHaveCount(3);
  await expect(page.locator('#sbList .sb-card')).toHaveCount(3);              // 왼쪽 「🎨 콘티」 칸에도 크게
  await expect(page.locator('#sbList')).toContainText('순자(인물)');
  /* 그림을 보고 대화로 고치면 그 재료만 「내용이 바뀜」 — 다시 그리거나 그대로 쓴다 */
  await page.fill('#sbChatInput', '순자 카디건을 더 진하게');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('진한 보라로 바꿨어요');
  await expect(page.locator('#sbStage .sb-mat[data-name="순자"]')).toContainText('내용이 바뀜');
  await expect(page.locator('#sbStage .sb-mat[data-name="휴대폰"]')).toContainText('완료');
  await expect(page.locator('#sbGo')).toBeDisabled();
  await page.locator('#sbStage .sb-mat[data-name="순자"] button', { hasText: '다시 그리기' }).click();
  await expect.poll(() => sent.boards.length).toBe(4);
  expect(sent.boards[3].prompt).toContain('진보라 카디건');
  await expect(page.locator('#sbStage .sb-mat[data-name="순자"]')).toContainText('완료');
  await expect(page.locator('#sbGo')).toHaveText('✓ 재료 그림 확인 — 콘티로');
  await page.click('#sbGo');

  /* 4 콘티 — 재료 그림을 붙여 편마다 한 장 */
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('4콘티');
  await page.locator('#sbStage button', { hasText: '안 그린 편 콘티 모두 그리기 (2장)' }).click();
  await expect.poll(() => sent.boards.length).toBe(6);
  expect(asked.at(-1)).toContain('콘티 2장을 그릴까요?');
  /* 3단계 대화 때 AI에 보여 주려고 그린 재료 그림(board-1~3)을 받아 왔다 → 콘티에는 다시 그린 순자(board-4)만 새로 받는다 (재료 그림은 한 번만 받아 온다) */
  expect(sent.images).toEqual(['board-1', 'board-2', 'board-3', 'board-4']);
  expect(sent.boards[4].images.length).toBe(3);                                // 1편: 순자·휴대폰·거실
  expect(sent.boards[5].images.length).toBe(2);                                // 2편: 순자·휴대폰 (그 편에 안 나오는 것은 붙이지 않는다)
  expect(sent.boards[4].prompt).toContain('exactly 3 panels');
  expect(sent.boards[4].prompt).toContain('Reference image 1 shows only the appearance of 순자 (인물)');
  expect(sent.boards[4].prompt).toContain('Panel 3 (8-12s): 순자가 휴대폰을 귀에 댄다. — 순자 is speaking.');
  expect(sent.boards[4].prompt).not.toContain('여보세요');                      // 콘티에는 대사 글자를 그리지 않는다
  await expect(page.locator('#sbStage .sb-card img.sb-img')).toHaveCount(2);
  await expect(page.locator('#sbGo')).toHaveText('✓ 콘티 확인 — 프롬프트로');
  await page.click('#sbGo');

  /* 5 프롬프트 — 뼈대 7단, 대사는 글자 그대로, 영상에는 재료 그림만 */
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('5프롬프트');
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (2편)' }).click();
  await expect(page.locator('#sbStage .sb-prompt em', { hasText: '점검 통과' })).toHaveCount(2);
  const p1 = await page.locator('#sbStage .sb-prompt[data-part="1"] textarea').inputValue();
  const p2 = await page.locator('#sbStage .sb-prompt[data-part="2"] textarea').inputValue();
  const order = ['a 12-second scene from a theatrical 3D animated feature film, 16:9. Loneliness turns into warm surprise.', 'Reference images:', 'never copy the pose, layout or plain background of a reference image', 'Must not appear:', 'Choose all camera angles, framing and blocking yourself like a film director', 'Overall: Sunja answers a call', 'Shot 1 [0-4s]:', 'Shot 3 [8-12s] (hard cut):', 'Sound: All dialogue is spoken in Korean exactly as written'];
  order.reduce((at, piece) => { const next = p1.indexOf(piece, at); expect(next, piece).toBeGreaterThan(-1); return next; }, 0);
  expect(p1).toContain('Image 1 is only the appearance of Sunja, a Korean grandmother in her early seventies; low warm voice.');
  expect(p1).toContain('Sunja says (softly): "여보세요…"');
  expect(p1).not.toContain('{L1}');
  expect(p1).not.toContain('previous scene');
  expect(p2).toContain('Image 1 is the last frame of the previous scene: start from exactly this frame');   // 편 이음
  expect(p2).toContain('Image 2 is only the appearance of Sunja');
  expect(p2).toContain('Must not appear: 거실.');                               // 2편에 안 나오는 재료
  expect(p2).toContain('"아이고, 우리 강아지!"');
  expect(p2).toContain('"밥은 먹었고?"');
  expect(JSON.parse(ai.writer[0].messages[1].content).part.shots[2].says[0]).toEqual({ who: '순자', tag: '{L1}', text: '여보세요…' });
  await expect(page.locator('#sbStage .sb-prompt[data-part="2"]')).toContainText('붙일 그림: Image 1 1편의 마지막 장면 · Image 2 순자 (인물) · Image 3 휴대폰 (소품)');
  await expect(page.locator('#sbGo')).toHaveText('✓ 프롬프트 확인 — 한 편 시험으로');
  await expect(page.locator('#sbGo')).toBeEnabled();
  await expect(page.locator('#sbSteps li[data-state="done"]')).toHaveCount(4);   // 1~4단계 (5단계는 지금 보는 단계)

  /* 새로고침해도 작업이 그대로 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await passGate(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('5프롬프트');
  await expect(page.locator('#sbStage .sb-prompt textarea')).toHaveCount(2);
  /* 앞 단계를 눌러 다시 볼 수 있고, 「지금 단계로」로 돌아온다 */
  await page.locator('#sbSteps li button').nth(2).click();
  await expect(page.locator('#sbStage .sb-mat')).toHaveCount(3);
  await expect(page.locator('#sbGo')).toHaveText('→ 지금 단계(5 프롬프트)로');
  await page.click('#sbGo');
  await expect(page.locator('#sbStage .sb-prompt')).toHaveCount(2);
});

test('콘티 탭: 프롬프트가 점검에 걸리면 무엇이 틀렸는지 보여 주고 끝난 것으로 치지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  const ai = await fakeAI(page, { writer: (input, n) => {
    const out = goodWriter(input);
    if (n === 1) { out.shots[2].text = 'Sunja lifts the phone and answers.'; out.shots[1].cut = 'fade'; }   // 대사 번호표가 빠지고, 마지막 샷 hold가 없고, 전환이 틀렸다
    return out;
  } });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => {
    const t = window.__sbTest;
    t.set({ step: 5, view: 5, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats });
  }, { brief: BRIEF, part: PART1, mats: MATS });
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (1편)' }).click();
  const card = page.locator('#sbStage .sb-prompt[data-part="1"]');
  await expect(card).toContainText('점검 3건');
  await expect(card.locator('.sb-issues')).toContainText('샷 2에 넘어가는 방법(hard cut·dissolve·seamlessly continue)이 없어요');
  await expect(card.locator('.sb-issues')).toContainText('대사 1번(「여보세요…」)이 빠졌어요');
  await expect(card.locator('.sb-issues')).toContainText('마지막 샷에 "정면에서 잡고 유지(hold)"가 없어요');
  await expect(page.locator('#sbGo')).toBeDisabled();
  /* 다시 누르면 걸린 편만 다시 쓴다 */
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (1편)' }).click();
  await expect(card).toContainText('점검 통과');
  expect(ai.writer.length).toBe(2);
});

test('콘티 탭: 뒤 단계에서 이야기를 고치면 이야기 단계로 돌아온다 · 「새로 시작」은 확인받고 비운다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  await fakeAI(page, { chat: [{ reply: '1편 첫 샷을 바꿨어요.', suggestions: [], parts: [{ ...PART1, shots: [{ ...PART1.shots[0], what: '순자가 창밖을 본다.' }, PART1.shots[1], PART1.shots[2]] }] }] });
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => {
    const t = window.__sbTest;
    t.set({ step: 2, view: 2, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats });
  }, { brief: BRIEF, part: PART1, mats: MATS });
  /* 점검을 통과시키고 3단계로 */
  await page.locator('#sbStage .sb-audit button', { hasText: '빈 구간 점검' }).click();
  await expect(page.locator('#sbStage .sb-audit')).toContainText('빈 구간 없음');
  await page.click('#sbGo');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('3재료 그림');
  await page.fill('#sbChatInput', '1편 첫 샷은 창밖을 보는 걸로');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('2단계(이야기) 내용이 바뀌어 그 단계로 돌아왔어요');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('2이야기');
  await expect(page.locator('#sbStage .sb-audit')).toContainText('아직 안 했어요');
  await expect(page.locator('#sbSteps li button').nth(2)).toBeDisabled();
  /* 새로 시작 */
  await page.click('#sbResetBtn');
  expect(asked.at(-1)).toContain('처음부터 새로 시작할까요?');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('1기획');
  await expect(page.locator('#sbChatLog')).toContainText('어떤 영상을 만들까요?');
  expect(await page.evaluate(() => localStorage.getItem('seedanceBoardWork'))).toBeNull();
});

test('콘티 탭: 프롬프트 단계에서 재료를 다시 그리면 재료 그림 단계로 돌아오고, 그 편의 콘티는 「내용이 바뀜」이 된다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  page.on('dialog', dialog => dialog.accept());
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => window.__sbTest.set({ step: 5, view: 5, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats }), { brief: BRIEF, part: PART1, mats: MATS });
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('5프롬프트');
  await page.locator('#sbSteps li button').nth(2).click();
  await page.locator('#sbStage .sb-mat[data-name="휴대폰"] button', { hasText: '다시 그리기' }).click();
  await expect.poll(() => sent.boards.length).toBe(1);
  /* 새 그림이 다 그려지기 전에도, 다 그려진 뒤에도 5단계는 끝난 것으로 보이지 않는다 */
  await expect(page.locator('#sbStage .sb-mat[data-name="휴대폰"]')).toContainText('완료');
  await expect(page.locator('#sbGo')).toHaveText('✓ 재료 그림 확인 — 콘티로');
  await expect(page.locator('#sbSteps li button').nth(4)).toBeDisabled();
  await page.click('#sbGo');
  await expect(page.locator('#sbStage .sb-card[data-part="1"]')).toContainText('내용이 바뀜');
  await expect(page.locator('#sbGo')).toBeDisabled();
  await page.locator('#sbStage button', { hasText: '이 콘티 그대로 쓰기' }).click();
  await expect(page.locator('#sbGo')).toBeEnabled();
});

test('콘티 탭: 편에 나오는 재료가 너무 많으면 이야기 단계에서 미리 잡는다 · AI가 샷 시간을 빼도 이야기의 시간을 쓴다', async ({ page }) => {
  await openWebMaker(page);
  const out = await page.evaluate(({ brief, part }) => {
    const t = window.__sbTest;
    const mats = Array.from({ length: 9 }, (_, i) => ({ kind: 'prop', name: `소품${i + 1}`, look: '작은 상자', voice: '' }));
    t.set({ step: 2, view: 2, brief: { ...brief, total: 12, count: 1 }, parts: [{ ...part, uses: [] }], mats });
    const many = t.storyIssues();
    t.set({ step: 2, view: 2, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats: [{ kind: 'person', name: '순자', look: '할머니', voice: '' }, { kind: 'prop', name: '휴대폰', look: '흰색', voice: '' }, { kind: 'place', name: '거실', look: '거실', voice: '' }] });
    const made = t.assemblePrompt(t.get().parts[0], { grade: 'a scene', overall: 'x', shots: [{ text: 'a' }, { cut: 'hard cut', text: 'b' }, { cut: 'hard cut', text: 'Sunja says: "{L1}" hold' }] });
    return { many, text: made.text, issues: made.issues };
  }, { brief: BRIEF, part: PART1 });
  expect(out.many).toContain('1편에 나오는 재료가 9개예요 — 한 편에 8개까지라, 그 편에 꼭 나오는 것만 남겨 주세요');
  expect(out.text).toContain('Shot 1 [0-4s]: a');
  expect(out.text).not.toContain('NaN');
  expect(out.issues).toContain('샷 1의 시간이 이야기와 달라요');
});

test('콘티 탭: 도우미가 옛 판이면 그림은 막고 설치 파일을 받게 한다 — 기획·이야기는 그대로 된다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page, { version: 4 });
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbState')).toContainText('새 판 도우미가 필요해요');
  await expect(page.locator('#sbState a')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');
  await page.evaluate(({ brief, part, mats }) => {
    const t = window.__sbTest;
    t.set({ step: 3, view: 3, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats, audit: null });
  }, { brief: BRIEF, part: PART1, mats: MATS });
  await expect(page.locator('#sbStage button', { hasText: '안 그린 재료 모두 그리기' })).toBeDisabled();
  await expect(page.locator('#sbChatInput')).toBeEnabled();
});

test('콘티 탭: 샷 시간 점검과 칸 배치', async ({ page }) => {
  await openWebMaker(page);
  const out = await page.evaluate(() => {
    const t = window.__sbTest;
    const part = (shots, sec) => ({ no: 1, sec, shots: shots.map(([from, to]) => ({ from, to, what: 'x', says: [] })), uses: [] });
    return {
      ok: t.shotIssues(part([[0, 5], [5, 9], [9, 12]], 12)),
      gap: t.shotIssues(part([[0, 5], [6, 10]], 10)),
      short: t.shotIssues(part([[0, 2], [2, 6]], 6)),
      end: t.shotIssues(part([[0, 5], [5, 10]], 12)),
      v7: SeedanceBoard.layout(7, '9:16'), h4: SeedanceBoard.layout(4, '16:9'), h12: SeedanceBoard.layout(12, '16:9'),
      steps: SeedanceBoard.steps.length
    };
  });
  expect(out.ok).toEqual([]);
  expect(out.gap).toEqual(['1편 샷 2: 5초에서 이어져야 하는데 6초에 시작해요']);
  expect(out.short).toEqual(['1편 샷 1: 길이가 2초예요 (한 샷은 3~6초)']);
  expect(out.end).toEqual(['1편: 샷이 10초에서 끝나는데 편 길이는 12초예요']);
  expect(out.h4).toMatchObject({ cols: 2, rows: 2 });
  expect(out.v7.cols * out.v7.rows).toBeGreaterThanOrEqual(7);
  expect(out.h12.cols * out.h12.rows).toBe(12);
  expect(out.steps).toBe(9);
});

/* ---------- 6 시험 · 7 편별 생성 ---------- */
/* 아주 짧은 영상(빨강 0.6초 → 파랑 0.4초, 64×36 webm) — 마지막 장면 뽑기를 실제 브라우저 기능으로 시험한다 */
const TINY_WEBM = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAANNEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggElTbuMU6uEHFO7a1OsggMl7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjIuMTIuMTAwV0GNTGF2ZjYyLjEyLjEwMESJiECSwAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYiVnHK35sygzpyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgkLCBQLqBJJqBAlWwhFW5gQESVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjIuMTIuMTAwc3PWY8CLY8WIlZxyt+bMoM5nyKFFo4dFTkNPREVSRIeUTGF2YzYyLjI4LjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjIwMDAwMDAwMAAfQ7Z1QXnngQCjwoEAAICQAwCdASpAACQAAEcIhYWIhYSIAgICdaoD+AP6Agc7eeLPMx5eAP79bvP/45k3MMT/jm3/8WE8DijI//FRAKOWgQBkANEBAAEQEAAYABhYL/QACIwAAKOWgQDIANEBAAEQEAAYABhYL/QACIwAAKOWgQEsANEBAAEQEAAYABhYL/QACIwAAKOWgQGQANEBAAEQEAAYABhYL/QACIwAAKOWgQH0ANEBAAEQEAAYABhYL/QACIwAAKOWgQJYANEBAAEQEAAYABhYL/QACIwAAKOVgQK8ALEBAAEQEBRgAGFgv9AAIjAAo8GBAyCAUAMAnQEqQAAkAABHCIWFiIWEiAICAnWqA/gCBwjVZ5mPN9IA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAKOWgQOEANEBAAEQEAAYABhYL/QACIwAAKOWgQPoANEBAAEQEAAYABhYL/QACIwAAKOWgQRMANEBAAEQEAAYABhYL/QACIwAABxTu2uju4+zgQC3iveBAfGCAabwgQO7kLOCAyC3iveBAfGCAabwge4=', 'base64');
const V1 = { no: 1, title: '혼자 먹는 아침', story: '순자가 혼자 아침을 먹다가 휴대폰이 울린다.', sec: 12, uses: ['순자', '휴대폰', '거실'], shots: PART1.shots };
const V2 = { no: 2, title: '손녀의 목소리', story: '손녀 목소리를 듣고 순자가 웃는다.', sec: 12, uses: ['순자', '휴대폰'], shots: [
  { from: 0, to: 6, what: '순자의 눈이 커지고 입꼬리가 올라간다.', says: [{ who: '순자', text: '아이고, 우리 강아지!' }] },
  { from: 6, to: 12, what: '순자가 창가로 걸어가 웃는다.', says: [] }
] };
async function openAtStep(page, step, { version = 8, videoCost = 150, video = true } = {}) {
  await openWebMaker(page);
  const sent = await fakeHelper(page, { version, videoCost });
  await page.route('https://cdn.example/*.webm', route => (video
    ? route.fulfill({ status: 200, contentType: 'video/webm', headers: { 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes' }, body: TINY_WEBM })
    : route.fulfill({ status: 404, body: '' })));
  await page.click('#aiTabBoard');
  await page.evaluate(({ step, brief, parts, mats }) => window.__sbTest.set({ step, view: step, brief, parts, mats }), { step, brief: BRIEF, parts: [V1, V2], mats: MATS });
  return sent;
}
const vcard = (page, no) => page.locator(`#sbStage .sb-vcard[data-part="${no}"]`);

test('콘티 탭: 한 편 시험 → 편별 생성 — 값을 확인받고 만들고, 앞 편이 합격돼야 그 마지막 장면에 이어 다음 편을 만든다', async ({ page }) => {
  const sent = await openAtStep(page, 6);
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  /* 6 시험: 1편만 보인다 */
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('6시험');
  await expect(page.locator('#sbStage .sb-vcard')).toHaveCount(1);
  await expect(page.locator('#sbGo')).toBeDisabled();
  await vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' }).click();
  await expect.poll(() => sent.videos.length).toBe(1);
  expect(asked[0]).toContain('1편 영상을 만들까요?');
  expect(asked[0]).toContain('Happy Wan · 12초 · 16:9 · 720p');
  expect(asked[0]).toContain('붙이는 그림 3장: Image 1 순자 (인물), Image 2 휴대폰 (소품), Image 3 거실 (장소)');
  expect(asked[0]).toContain('약 150 크레딧');
  expect(sent.videoCosts[0]).toEqual({ model: 'happy_wan', duration: '12', aspect_ratio: '16:9', resolution: '720p', generate_audio: 'true', images: '3' });
  expect(sent.videos[0]).toMatchObject({ model: 'happy_wan', prompt: 'PROMPT 1', duration: 12, aspect_ratio: '16:9', resolution: '720p', generate_audio: true, draft: false, frames: false });
  expect(sent.videos[0].images).toHaveLength(3);
  await expect(vcard(page, 1).locator('video.sb-video')).toHaveAttribute('src', 'https://cdn.example/video-1.webm');
  await expect(vcard(page, 1)).toContainText('완성 — 확인 전');
  await expect(vcard(page, 1).locator('button', { hasText: '합격' })).toHaveCount(0);   // 합격 표시는 편별 생성에서
  /* 7 편별 생성: 앞 편이 합격돼야 다음 편 */
  await page.click('#sbGo');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('7편별 생성');
  await expect(vcard(page, 2).locator('button', { hasText: '2편 만들기' })).toBeDisabled();
  await expect(vcard(page, 2)).toContainText('1편을 합격시키면 그 마지막 장면에 이어 만들 수 있어요');
  await vcard(page, 1).locator('button', { hasText: '✓ 합격' }).click();
  await expect(vcard(page, 1)).toContainText('합격 취소');
  await vcard(page, 2).locator('button', { hasText: '2편 만들기' }).click();
  await expect.poll(() => sent.videos.length).toBe(2);
  expect(asked[1]).toContain('붙이는 그림 3장: Image 1 1편의 마지막 장면, Image 2 순자 (인물), Image 3 휴대폰 (소품)');
  expect(sent.videos[1].prompt).toBe('PROMPT 2');
  expect(sent.videos[1].images).toHaveLength(3);
  expect(sent.videos[1].images[0]).toMatch(/^data:image\/jpeg;base64,/);
  /* 뽑은 장면은 영상의 끝(파랑)이다 — 처음(빨강)이 아니다 */
  const colour = await page.evaluate(src => new Promise(resolve => {
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); const d = g.getImageData(img.width >> 1, img.height >> 1, 1, 1).data; resolve({ r: d[0], b: d[2], w: img.width, h: img.height }); };
    img.src = src;
  }), sent.videos[1].images[0]);
  expect(colour.w).toBe(64);
  expect(colour.b).toBeGreaterThan(150);
  expect(colour.r).toBeLessThan(100);
  await expect(page.locator('#sbStage .sb-done')).toHaveCount(0);
  await vcard(page, 2).locator('button', { hasText: '✓ 합격' }).click();
  await expect(page.locator('#sbStage .sb-done')).toContainText('모든 편이 합격됐어요');
  await expect(page.locator('#sbGo')).toHaveText('✓ 모든 편 합격 — 목소리 교체로');
  /* 새로고침해도 합격 표시와 영상이 그대로 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbStage .sb-done')).toContainText('모든 편이 합격됐어요');
  /* 1편을 다시 만들면 2편은 「내용이 바뀜」 — 시험 단계로 돌아가지는 않는다 */
  await vcard(page, 1).locator('button', { hasText: '다시 만들기' }).click();
  await expect.poll(() => sent.videos.length).toBe(3);
  expect(asked[2]).toContain('1편 영상을 다시 만들까요?');
  await expect(vcard(page, 2)).toContainText('내용이 바뀜');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('7편별 생성');
  await expect(page.locator('#sbStage .sb-done')).toHaveCount(0);
  /* 「그대로 쓰기」는 합격을 되살리지 않는다 — 다시 눌러야 한다 */
  await vcard(page, 1).locator('button', { hasText: '✓ 합격' }).click();
  await vcard(page, 2).locator('button', { hasText: '이 영상 그대로 쓰기' }).click();
  await expect(vcard(page, 2).locator('button', { hasText: '✓ 합격' })).toBeVisible();
  await expect(page.locator('#sbStage .sb-done')).toHaveCount(0);
});

test('콘티 탭: 영상 목록을 받기 전에는 만드는 중인 영상을 실패로 보지 않는다 · 완성인데 주소가 없으면 다시 만들 수 있다', async ({ page }) => {
  await openAtStep(page, 6);
  let mode = 'fail';
  await page.route(`${HELPER}/list`, route => (mode === 'fail'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [{ id: 'gone-1', status: 'completed', video_url: '' }] }) })));
  await page.evaluate(() => {
    const t = window.__sbTest, w = t.get();
    w.videos[1] = { id: 'gone-1', at: Date.now() - 3600000, url: '', pass: false, sig: t.videoSig(w.parts[0]) };   // 한 시간 전에 부탁했다
    t.set(w);
  });
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabBoard');
  await expect(vcard(page, 1)).toContainText('확인 중');
  await expect(vcard(page, 1).locator('button', { hasText: '다시 만들기' })).toBeDisabled();
  mode = 'nourl';
  await page.click('#sbRefresh');
  await expect(vcard(page, 1)).toContainText('영상 주소 없음');
  await expect(vcard(page, 1).locator('button', { hasText: '다시 만들기' })).toBeEnabled();
});

test('콘티 탭: 영상 값을 모르면 묻지도 만들지도 않는다', async ({ page }) => {
  const sent = await openAtStep(page, 6, { videoCost: 0 });
  let dialogs = 0;
  page.on('dialog', dialog => { dialogs++; dialog.dismiss(); });
  await vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' }).click();
  await expect(page.locator('#aiStatus')).toContainText('영상 값을 확인하지 못해 만들지 않았어요');
  expect(dialogs).toBe(0);
  expect(sent.videos).toHaveLength(0);
});
test('콘티 탭: 확인 창에서 취소하면 영상을 만들지 않는다', async ({ page }) => {
  const sent = await openAtStep(page, 6);
  let message = '';
  page.on('dialog', dialog => { message = dialog.message(); dialog.dismiss(); });
  await vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' }).click();
  await expect(page.locator('#aiStatus')).toContainText('만들지 않았어요');
  expect(message).toContain('약 150 크레딧');
  expect(sent.videos).toHaveLength(0);
  await expect(vcard(page, 1)).toContainText('아직 안 만듦');
});

test('콘티 탭: 앞 편의 마지막 장면을 못 뽑으면 만들지 않고, 손으로 넣은 그림을 Image 1로 붙인다', async ({ page }) => {
  const sent = await openAtStep(page, 6, { video: false });
  page.on('dialog', dialog => dialog.accept());
  await page.evaluate(() => {
    const t = window.__sbTest, w = t.get();
    w.videos[1] = { id: 'old-1', at: Date.now(), url: 'https://cdn.example/old-1.webm', pass: true, sig: t.videoSig(w.parts[0]) };
    w.step = 7; w.view = 7;
    t.set(w);
  });
  await vcard(page, 2).locator('button', { hasText: '2편 만들기' }).click();
  await expect(page.locator('#aiStatus')).toContainText('앞 편의 마지막 장면을 자동으로 뽑지 못했어요');
  expect(sent.videos).toHaveLength(0);
  const chooser = page.waitForEvent('filechooser');
  await vcard(page, 2).locator('button', { hasText: '마지막 장면 직접 넣기' }).click();
  await (await chooser).setFiles({ name: 'last.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64') });
  await expect(vcard(page, 2).locator('button', { hasText: '넣은 마지막 장면 빼기' })).toBeVisible();
  await vcard(page, 2).locator('button', { hasText: '2편 만들기' }).click();
  await expect.poll(() => sent.videos.length).toBe(1);
  expect(sent.videos[0].images[0]).toMatch(/^data:image\/png;base64,iVBOR/);
  expect(sent.videos[0].images).toHaveLength(3);
});

test('콘티 탭: Happy Wan을 모르는 예전 도우미면 영상 단추가 잠기고 까닭을 알린다', async ({ page }) => {
  const sent = await openAtStep(page, 6, { version: 7 });
  await expect(page.locator('#sbStage')).toContainText('영상은 새 판 도우미가 필요해요');
  await expect(vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' })).toBeDisabled();
  expect(sent.videos).toHaveLength(0);
});

test('콘티 탭: 목소리 교체(8단계)는 팀 영상 서버에서만 — 이 컴퓨터의 도우미로 쓰면 까닭을 알리고 만들기를 막는다', async ({ page }) => {
  await openAtStep(page, 6);
  await page.evaluate(() => {
    const t = window.__sbTest, w = t.get();
    w.parts.forEach(part => { w.videos[part.no] = { id: `v-${part.no}`, at: Date.now(), url: `https://cdn.example/v-${part.no}.webm`, pass: true, sig: '' }; });
    w.parts.forEach(part => { w.videos[part.no].sig = t.videoSig(part); });
    w.step = 7; w.view = 7;
    t.set(w);
  });
  await page.locator('#sbGo').click();
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('8목소리 교체');
  await expect(page.locator('#sbStage')).toContainText('목소리 교체는 팀 영상 서버에 로그인했을 때만 할 수 있어요');
  await expect(page.locator('#sbStage .sb-voice')).toHaveCount(1);          // 목소리는 미리 골라 둘 수 있다
  await expect(page.locator('#sbStage button', { hasText: '목소리 만들기' })).toHaveCount(0);
  await expect(page.locator('#sbGo')).toBeDisabled();
});

/* 2026-12-14 마담K 작업 기록에서 나온 것: 「점검대로 고치기」를 여섯 번 눌렀다 — 고친 뒤 점검을 다시 돌리지 않아,
   AI는 점검 결과 없이 같은 고치기를 되풀이했다. 고치면 화면이 바로 다시 점검하고, 통과하면 전에 가 있던 단계로 올라간다 */
test('콘티 탭: 점검대로 고치면 바로 다시 점검하고, 통과하면 전에 가 있던 단계로 돌아간다 · 다시 점검할 때 지난 문제를 함께 보낸다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  const fixed = { ...PART1, shots: [PART1.shots[0], PART1.shots[1], { ...PART1.shots[2], what: '순자가 휴대폰을 귀에 대고 1초 숨을 고른다.' }] };
  const ai = await fakeAI(page, {
    chat: [{ reply: '1편 샷 3에 숨 고르는 1초를 넣었어요.', suggestions: [], parts: [fixed] }],
    audits: [{ gaps: [{ part: 1, shot: 3, item: '대사 간격', problem: '전화를 받자마자 말한다', fix: '귀에 대고 1초 쉰다' }] }, { gaps: [] }]
  });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => { window.__sbTest.set({ step: 2, view: 2, peak: 4, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats }); }, { brief: BRIEF, part: PART1, mats: MATS });
  await page.locator('#sbStage .sb-audit button', { hasText: '빈 구간 점검' }).click();
  await expect(page.locator('#sbStage .sb-audit')).toContainText('빈 구간 1곳');
  expect(ai.audit[0].messages[1].content).not.toContain('"prev"');
  await page.locator('#sbStage .sb-audit button', { hasText: '점검대로 고치기' }).click();
  /* 다시 누르지 않아도 화면이 점검을 돌린다 — 지난 문제를 같이 보내 새 트집이 나오지 않게 한다 */
  await expect.poll(() => ai.audit.length).toBe(2);
  expect(JSON.parse(ai.audit[1].messages[1].content).prev).toEqual([{ part: 1, shot: 3, item: '대사 간격', problem: '전화를 받자마자 말한다' }]);
  await expect(page.locator('#sbChatLog')).toContainText('빈 구간 점검을 통과했어요');
  /* 4단계까지 갔던 작업 — 재료 그림이 아직 없으니 3단계까지만 올라간다 */
  await expect(page.locator('#sbChatLog')).toContainText('빈 구간 점검을 다시 통과해 3단계(재료 그림)로 돌아왔어요');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('3재료 그림');
  /* 대화 AI 규칙: 안팎 위치를 적고, 점검 결과 없이 같은 고치기를 되풀이하지 않는다 */
  expect(ai.chat[0].messages[0].content).toContain('누가 안쪽·바깥쪽에 있는지');
  expect(ai.chat[0].messages[0].content).toContain('같은 고치기를 되풀이하지 말고');
  expect(ai.audit[0].messages[0].content).toContain('6. 안팎 위치');
});

test('콘티 탭: 점검대로 두 번 고쳐도 빈 구간이 남으면 「이대로 진행」으로 넘어가도 된다고 알려 준다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  const gap = { part: 1, shot: 3, item: '대사 간격', problem: '전화를 받자마자 말한다', fix: '귀에 대고 1초 쉰다' };
  const ai = await fakeAI(page, {
    chat: [
      { reply: '고쳤어요.', suggestions: [], parts: [{ ...PART1, title: '아침 1' }] },
      { reply: '또 고쳤어요.', suggestions: [], parts: [{ ...PART1, title: '아침 2' }] }
    ],
    audits: [{ gaps: [gap] }, { gaps: [gap] }, { gaps: [gap] }]
  });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => { window.__sbTest.set({ step: 2, view: 2, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats }); }, { brief: BRIEF, part: PART1, mats: MATS });
  await page.locator('#sbStage .sb-audit button', { hasText: '빈 구간 점검' }).click();
  await expect(page.locator('#sbStage .sb-audit')).toContainText('빈 구간 1곳');
  await page.locator('#sbStage .sb-audit button', { hasText: '점검대로 고치기' }).click();
  await expect.poll(() => ai.audit.length).toBe(2);
  await expect(page.locator('#sbChatLog .ai-msg').last()).not.toContainText('이대로 진행');
  await page.locator('#sbStage .sb-audit button', { hasText: '점검대로 고치기' }).click();
  await expect.poll(() => ai.audit.length).toBe(3);
  await expect(page.locator('#sbChatLog')).toContainText('벌써 2번 고쳤어요 — 보기에 괜찮으면 「이대로 진행」으로 넘어가도 돼요.');
});

test('콘티 탭: 대화 기록 번호는 작업과 함께 남아 새로 고쳐도 같은 기록에 이어 쓴다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  await fakeAI(page, { chat: [{ reply: '좋아요.', suggestions: [] }, { reply: '네.', suggestions: [] }] });
  const spy = () => { window.__starts = []; window.SeedanceConvoLog = { save(tab, d) { window.__starts.push(d.start); }, event() {}, claim() {}, active() { return true; } }; };
  await page.evaluate(spy);
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.fill('#sbChatInput', '할머니 영상');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('좋아요.');
  const first = await page.evaluate(() => window.__starts.filter(Boolean).at(-1));
  expect(first).toBeTruthy();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceBoardWork')).convo)).toBe(first);
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.evaluate(spy);
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.fill('#sbChatInput', '24초로');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('네.');
  expect(await page.evaluate(() => window.__starts.filter(Boolean).at(-1))).toBe(first);
});
