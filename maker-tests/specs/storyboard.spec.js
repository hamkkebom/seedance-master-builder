import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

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
/* 프롬프트 → 콘티 칸: 샷마다 하나 */
const goodSheet = input => ({ scene: 'A quiet living room in morning light.', names: input.materials.map(m => ({ name: m.name, called: ({ 순자: 'Sunja', 휴대폰: 'the phone', 거실: 'the living room' })[m.name] || m.name })),
  panels: Array.from({ length: input.shots || 1 }, (_, i) => ({ moment: `Sunja holds moment ${i + 1}.`, framing: i ? '' : 'medium shot' })) });
async function fakeAI(page, { chat = [], audits = [], writer = null, sheet = goodSheet, checks = [] } = {}) {
  const calls = { chat: [], audit: [], writer: [], sheet: [], check: [] };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (!Array.isArray(body.messages)) return route.abort();   // 키 확인 같은 다른 요청
    const system = body.messages[0].content;
    let answer;
    if (system.includes('빈 구간을 찾는 점검자')) { calls.audit.push(body); answer = audits[calls.audit.length - 1] || { gaps: [] }; }
    else if (system.includes('콘티 그림의 칸 설명으로 옮기는')) { calls.sheet.push(body); answer = sheet(JSON.parse(body.messages[1].content), calls.sheet.length); }
    else if (system.includes('칸마다 대조하는 점검자')) { calls.check.push(body); answer = checks[calls.check.length - 1] || { gaps: [] }; }
    else if (system.includes('프롬프트의 재료를 중국어로')) { calls.writer.push(body); answer = writer(JSON.parse(body.messages[1].content), calls.writer.length); }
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
  { from: 5, to: 10, what: '순자가 창가로 걸어가 웃는다.', says: [] }   // 10초에서 끝나는데 편 길이는 12초 — 샷 시간이 이어지지 않으면 막는다
] };
const PART2_FIXED = { ...PART2, shots: [PART2.shots[0], { from: 5, to: 9, what: '순자가 창가로 걸어간다.', says: [] }, { from: 9, to: 12, what: '순자가 창가에서 웃는다.', says: [{ who: '순자', text: '밥은 먹었고?' }] }] };
/* 프롬프트 재료 — 대사 번호표를 그대로 쓴다 (마지막 샷 hold 는 2026-12-15 자유 기획 결정으로 요구하지 않는다) */
const goodWriter = input => ({
  grade: `一段${input.part.sec}秒的三维动画电影场景`, arc: '孤独转为温暖的惊喜。',
  refs: input.materials.map(m => (m.name === '순자' ? { name: m.name, zh: '顺子', look: '七十出头的韩国奶奶，声音低沉温暖' } : m.name === '휴대폰' ? { name: m.name, zh: '手机', look: '旧的白色智能手机' } : { name: m.name, zh: '客厅', look: '老公寓的客厅' })),
  absent: input['다른 편에만 나오는 재료'], overall: '顺子接到孙女的电话。',
  shots: input.part.shots.map((shot, i, all) => ({ from: shot.from, to: shot.to, cut: i ? '硬切' : '', text: `顺子的动作。${shot.says.map(line => `顺子（韩语）［轻柔；说］：「${line.tag}」`).join('')}` })),
  sfx: '手机在木桌上震动', music: '结尾轻柔钢琴淡入'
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
  await expect(page.locator('#sbSteps li')).toHaveText(['1기획', '2이야기', '3재료 그림', '4프롬프트', '5콘티', '6시험', '7편별 생성', '8목소리 교체', '9소리·편집']);
  await expect(page.locator('#sbSteps li[data-state="later"]')).toHaveCount(1);   // 9 소리·편집
  await expect(page.locator('#sbSteps li button').nth(5)).toBeDisabled();
  await expect(page.locator('#sbGo')).toBeDisabled();
  await expect(page.locator('#sbChatLog')).toContainText('어떤 영상을 만들까요?');

  /* 1 기획 */
  await page.fill('#sbChatInput', '할머니가 손녀 전화를 받고 웃는 24초 애니메이션');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('기획이 정해졌어요');
  expect(ai.chat[0].messages[0].content).toContain('1 기획 → 2 이야기 → 3 재료 그림 → 4 프롬프트 → 5 콘티');
  expect(ai.chat[0].messages[0].content).not.toMatch(/브랜드 노출|심의/);   // 범용 순서 — 광고 전용 항목은 넣지 않는다
  expect(ai.chat[0].messages.at(-1).content).toContain('지금 단계: 1 기획');
  await expect(page.locator('#sbStage')).toContainText('극장용 3D 애니메이션');
  await expect(page.locator('#sbStage')).toContainText('24초 — 한 편은 45초까지 · 2편');
  await expect(page.locator('#sbGo')).toHaveText('✓ 기획 확인 — 이야기로');
  await page.click('#sbGo');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('2이야기');
  await expect(page.locator('#sbChatLog')).toContainText('이야기 단계예요');

  /* 2 이야기 — 샷 시간이 이어지지 않으면 점검도, 넘어가기도 막힌다 */
  await page.locator('#sbChatSuggest .ai-chip', { hasText: '이야기 써 줘' }).click();
  await expect(page.locator('#sbChatLog')).toContainText('2편으로 이야기를 썼어요');
  await expect(page.locator('#sbStage .sb-issues')).toContainText('2편: 샷이 10초에서 끝나는데 편 길이는 12초예요');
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
  await expect(page.locator('#sbGo')).toHaveText('✓ 재료 그림 확인 — 프롬프트로');
  await page.click('#sbGo');

  /* 4 프롬프트 — 공식 고급 공식 차례(概要→参考素材绑定→整体设定→分镜设计), 대사는 글자 그대로, 영상에는 재료 그림만 */
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('4프롬프트');
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (2편)' }).click();
  await expect(page.locator('#sbStage .sb-prompt em', { hasText: '점검 통과' })).toHaveCount(2);
  const p1 = await page.locator('#sbStage .sb-prompt[data-part="1"] textarea').inputValue();
  const p2 = await page.locator('#sbStage .sb-prompt[data-part="2"] textarea').inputValue();
  const order = ['概要：一段12秒的三维动画电影场景，顺子接到孙女的电话，孤独转为温暖的惊喜。\n', '\n参考素材绑定\n', '顺子：@图片1，参考其面部、发型、服装和体型，不参考设定图的姿势和纯色背景。', '\n整体设定\n', '主体：顺子：七十出头的韩国奶奶，声音低沉温暖；', '全局控制：台词全部用韩语按原文逐字说出；音效：手机在木桌上震动；配乐：结尾轻柔钢琴淡入；方括号内为表演指令，只念引号内的台词。', '\n分镜设计\n', '镜头 1（0:00–0:04）顺子的动作。', '镜头 3（0:08–0:12）顺子的动作。'];
  order.reduce((at, piece) => { const next = p1.indexOf(piece, at); expect(next, piece).toBeGreaterThan(-1); return next; }, 0);
  expect(p1.split('\n')[0].slice(0, -1)).not.toMatch(/[。！？]/);               // 概要은 한 문장
  for (const old of ['Reference images:', 'Overall:', 'Shot 1 [', 'Sound:', 'Choose all camera angles']) expect(p1).not.toContain(old);
  expect(p1).toContain('顺子（韩语）［轻柔；说］：「여보세요…」');
  expect(p1).not.toContain('{L1}');
  expect(p1).not.toContain('上一段成片');
  /* 2회차 채점 9: 화면 비율은 만들기 요청의 aspect_ratio 로 넘기므로 글에 쓰지 않고, 기본인 하드컷은 컷마다 적지 않는다 (API 문서 ratio · 원문 p1:89) */
  expect(p1).not.toContain('画面比例');
  expect(p1).not.toContain('以硬切转入');
  expect(p1).not.toContain('不要出现');                                         // 없어야 할 것이 없으면 그 말도 없다
  /* 기획과 상관없이 늘 붙던 문장은 기본 출력에 없다 (2026-12-15 자유 기획 결정 D2) */
  for (const forced of ['seen from the front', 'completely blank', 'no on-screen text', 'natural room sounds', 'lips move only']) { expect(p1).not.toContain(forced); expect(p2).not.toContain(forced); }
  expect(p2).toContain('@图片1：上一段成片的最后一帧。本段从这一帧开始');   // 편 이음
  expect(p2).toContain('顺子：@图片2，');
  expect(p2).toContain('不要出现：거실；');                                     // 2편에 안 나오는 재료
  expect(p2).toContain('方括号内为表演指令，只念引号内的台词。');               // ［…］를 쓰면 안내 줄 (3회차 채점 9, 원문 p5:1966)
  expect(p2).toContain('「아이고, 우리 강아지!」');
  expect(p2).toContain('「밥은 먹었고?」');
  expect(JSON.parse(ai.writer[0].messages[1].content).part.shots[2].says[0]).toEqual({ who: '순자', tag: '{L1}', text: '여보세요…' });
  await expect(page.locator('#sbStage .sb-prompt[data-part="2"]')).toContainText('붙일 그림: @图片1 1편의 마지막 장면 · @图片2 순자 (인물) · @图片3 휴대폰 (소품)');
  await expect(page.locator('#sbGo')).toHaveText('✓ 프롬프트 확인 — 콘티로');
  await page.click('#sbGo');

  /* 5 콘티 — 완성된 프롬프트의 샷마다 한 칸, 재료 그림을 붙여 편마다 한 장 */
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('5콘티');
  await page.locator('#sbStage button', { hasText: '안 그린 편 콘티 모두 그리기 (2장)' }).click();
  await expect.poll(() => sent.boards.length).toBe(6);
  expect(asked.at(-1)).toContain('콘티 2장을 그릴까요?');
  /* 3단계 대화 때 AI에 보여 주려고 그린 재료 그림(board-1~3)을 받아 왔다 → 콘티에는 다시 그린 순자(board-4)만 새로 받는다 (재료 그림은 한 번만 받아 온다) */
  expect(sent.images).toEqual(['board-1', 'board-2', 'board-3', 'board-4']);
  expect(sent.boards[4].images.length).toBe(3);                                // 1편: 순자·휴대폰·거실
  expect(sent.boards[5].images.length).toBe(2);                                // 2편: 순자·휴대폰 (그 편에 안 나오는 것은 붙이지 않는다)
  expect(sent.boards[4].prompt).toContain('exactly 3 panels');
  /* 칸 설명은 이야기가 아니라 완성된 프롬프트에서 나온다 */
  const asked1 = JSON.parse(ai.sheet[0].messages[1].content);
  expect(asked1.prompt).toBe(p1.replace(/参考素材绑定\n[\s\S]*?(?=整体设定\n)/, ''));   // 붙일 그림 줄은 뺀다 (그 번호는 영상에 붙이는 차례다)
  expect(asked1.shots).toBe(3);
  expect(sent.boards[4].prompt).toContain('Reference image 1 shows only the appearance of Sunja (person)');
  expect(sent.boards[4].prompt).toContain('Panel 1: Sunja holds moment 1. Framing: medium shot');
  expect(sent.boards[4].prompt).not.toContain('순자가 휴대폰을 귀에 댄다');
  /* 공식 가이드 차례: 쓰임 → 장면 → 대상 → 그림체·배치 → 칸 → 지킬 것 */
  ['Use:', 'Scene:', 'Subjects:', 'Style:', 'Layout:', 'Panels:', 'Constraints:'].reduce((at, piece) => { const next = sent.boards[4].prompt.indexOf(piece, at); expect(next, piece).toBeGreaterThan(-1); return next; }, 0);
  expect(sent.boards[4].prompt).not.toContain('여보세요');                      // 콘티에는 대사 글자를 그리지 않는다
  await expect(page.locator('#sbStage .sb-card img.sb-img')).toHaveCount(2);
  await expect(page.locator('#sbGo')).toHaveText('✓ 콘티 확인 — 한 편 시험으로');
  await expect(page.locator('#sbGo')).toBeEnabled();
  await expect(page.locator('#sbSteps li[data-state="done"]')).toHaveCount(4);   // 1~4단계 (5단계는 지금 보는 단계)

  /* 새로고침해도 작업이 그대로 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined');
  await passGate(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('5콘티');
  await expect(page.locator('#sbStage .sb-card[data-part]')).toHaveCount(2);
  /* 앞 단계를 눌러 다시 볼 수 있고, 「지금 단계로」로 돌아온다 */
  await page.locator('#sbSteps li button').nth(2).click();
  await expect(page.locator('#sbStage .sb-mat')).toHaveCount(3);
  await expect(page.locator('#sbGo')).toHaveText('→ 지금 단계(5 콘티)로');
  await page.click('#sbGo');
  await expect(page.locator('#sbStage .sb-card[data-part]')).toHaveCount(2);
});

test('콘티 탭: 프롬프트가 점검에 걸리면 무엇이 틀렸는지 보여 주고 끝난 것으로 치지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  const ai = await fakeAI(page, { writer: (input, n) => {
    const out = goodWriter(input);
    if (n === 1) { out.shots[2].text = '顺子拿起手机接听。'; out.shots[1].cut = '黑场过渡'; delete out.shots[2].cut; }   // 대사 번호표가 빠졌다 (전환은 무엇이든·비어도 된다)
    return out;
  } });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => {
    const t = window.__sbTest;
    t.set({ step: 4, view: 4, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats });
  }, { brief: BRIEF, part: PART1, mats: MATS });
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (1편)' }).click();
  const card = page.locator('#sbStage .sb-prompt[data-part="1"]');
  await expect(card).toContainText('점검 1건');
  await expect(card.locator('.sb-issues li')).toHaveText(['대사 1번(「여보세요…」)이 빠졌어요']);   // 마지막 샷 hold·전환 셋 중 하나는 더 요구하지 않는다
  expect(await card.locator('textarea').inputValue()).toContain('镜头 2（0:04–0:08）以黑场过渡转入。');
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

test('콘티 탭: 시험 단계에서 재료를 다시 그리면 재료 그림 단계로 돌아오고, 그 편의 콘티는 「내용이 바뀜」이 된다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  page.on('dialog', dialog => dialog.accept());
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => window.__sbTest.set({ step: 6, view: 6, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats }), { brief: BRIEF, part: PART1, mats: MATS });
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('6시험');
  await page.locator('#sbSteps li button').nth(2).click();
  await page.locator('#sbStage .sb-mat[data-name="휴대폰"] button', { hasText: '다시 그리기' }).click();
  await expect.poll(() => sent.boards.length).toBe(1);
  /* 새 그림이 다 그려지기 전에도, 다 그려진 뒤에도 뒤 단계는 끝난 것으로 보이지 않는다 */
  await expect(page.locator('#sbStage .sb-mat[data-name="휴대폰"]')).toContainText('완료');
  await expect(page.locator('#sbGo')).toHaveText('✓ 재료 그림 확인 — 프롬프트로');
  await expect(page.locator('#sbSteps li button').nth(4)).toBeDisabled();
  await page.click('#sbGo');
  await expect(page.locator('#sbGo')).toHaveText('✓ 프롬프트 확인 — 콘티로');   // 재료의 글은 그대로라 프롬프트는 다시 쓰지 않는다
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
    const mats = Array.from({ length: 51 }, (_, i) => ({ kind: 'prop', name: `소품${i + 1}`, look: '작은 상자', voice: '' }));
    t.set({ step: 2, view: 2, brief: { ...brief, total: 12, count: 1 }, parts: [{ ...part, uses: [] }], mats });
    const many = t.storyIssues();
    t.set({ step: 2, view: 2, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats: [{ kind: 'person', name: '순자', look: '할머니', voice: '' }, { kind: 'prop', name: '휴대폰', look: '흰색', voice: '' }, { kind: 'place', name: '거실', look: '거실', voice: '' }] });
    const made = t.assemblePrompt(t.get().parts[0], { grade: 'a scene', overall: 'x', shots: [{ text: 'a' }, { cut: 'hard cut', text: 'b' }, { cut: 'hard cut', text: 'Sunja says: "{L1}" hold' }] });
    return { many, text: made.text, issues: made.issues };
  }, { brief: BRIEF, part: PART1 });
  expect(out.many).toContain('1편에 나오는 재료가 51개예요 — 한 편에 50개까지라, 그 편에 꼭 나오는 것만 남겨 주세요');
  expect(out.text).toContain('镜头 1（0:00–0:04）a');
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
      short: t.shotIssues(part([[0, 2], [2, 6]], 6)), shortNote: t.shotNotes(part([[0, 2], [2, 6]], 6)),
      end: t.shotIssues(part([[0, 5], [5, 10]], 12)),
      v7: SeedanceBoard.layout(7, '9:16'), h4: SeedanceBoard.layout(4, '16:9'), h12: SeedanceBoard.layout(12, '16:9'),
      steps: SeedanceBoard.steps.length
    };
  });
  expect(out.ok).toEqual([]);
  expect(out.gap).toEqual(['1편 샷 2: 5초에서 이어져야 하는데 6초에 시작해요']);
  expect(out.short).toEqual([]);                                                // 2초 훅도 막지 않는다 (2026-12-15 자유 기획 결정 D5)
  expect(out.shortNote).toEqual(['1편 샷 1: 길이가 2초예요 (기본안은 한 샷 3~6초 — 원하신 길이면 그대로 둬도 돼요)']);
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
  /* 서버에 부탁한 것은 내부 과정 기록에도 알린다 (이 화면은 로그인하지 않아 기록 쪽에 넘기는지만 본다) */
  await page.evaluate(() => { const log = window.SeedanceConvoLog; window.told = []; window.SeedanceConvoLog = { ...log, net: (...args) => { window.told.push([args[0], args[1]]); return log.net(...args); } }; });
  /* 6 시험: 1편만 보인다 */
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('6시험');
  await expect(page.locator('#sbStage .sb-vcard')).toHaveCount(1);
  await expect(page.locator('#sbGo')).toBeDisabled();
  await vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' }).click();
  await expect.poll(() => sent.videos.length).toBe(1);
  expect(await page.evaluate(() => window.told)).toContainEqual(['board', '/generate']);
  expect(asked[0]).toContain('1편 영상을 만들까요?');
  expect(asked[0]).toContain('Happy Wan · 12초 · 16:9 · 1080p');
  expect(asked[0]).toContain('붙이는 그림 3장: @图片1 순자 (인물), @图片2 휴대폰 (소품), @图片3 거실 (장소)');
  expect(asked[0]).toContain('약 150 크레딧');
  expect(sent.videoCosts[0]).toEqual({ model: 'happy_wan', duration: '12', aspect_ratio: '16:9', resolution: '1080p', generate_audio: 'true', images: '3' });
  expect(sent.videos[0]).toMatchObject({ model: 'happy_wan', prompt: 'PROMPT 1', duration: 12, aspect_ratio: '16:9', resolution: '1080p', generate_audio: true, draft: false, frames: false });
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
  expect(asked[1]).toContain('붙이는 그림 3장: @图片1 1편의 마지막 장면, @图片2 순자 (인물), @图片3 휴대폰 (소품)');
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

/* ---------- 2026-12-15 자유 기획 결정: 늘 붙는 문장 없애기 · 막지 않고 알리기 · 프롬프트 손으로 고치기 ---------- */
test('자유 기획: 최종 프롬프트·재료 그림·콘티에 기획과 상관없는 강제 문장이 다시 들어오지 않는다 — 카메라·언어·편 이음은 기획을 따른다', async ({ page }) => {
  await openWebMaker(page);
  const out = await page.evaluate(({ brief, mats }) => {
    const t = window.__sbTest;
    const p1 = { no: 1, title: '아침', story: '손님이 문을 연다.', sec: 8, uses: ['순자'], shots: [{ from: 0, to: 4, what: 'a', says: [] }, { from: 4, to: 8, what: 'b', says: [{ who: '순자', text: '어서 와요' }] }] };
    const p2 = { no: 2, title: '다음 날', story: '다음 날 순자가 시장에 간다.', sec: 8, uses: ['순자'], shots: [{ from: 0, to: 4, what: 'c', says: [] }, { from: 4, to: 8, what: 'd', says: [{ who: '순자', text: 'Good morning' }] }] };
    t.set({ step: 4, view: 4, brief: { ...brief, total: 16, count: 2 }, parts: [p1, p2], mats });
    const w = t.get(), [a, b] = w.parts;
    const base = { grade: 'a 8-second scene', overall: 'x', shots: [{ from: 0, to: 4, text: 'one' }, { from: 4, to: 8, cut: 'match cut', text: 'two "{L1}"' }] };
    const plain = t.assemblePrompt(a, base);
    const cam = t.assemblePrompt(a, { ...base, camera: 'one continuous handheld take that follows the guest' });
    const jump = t.assemblePrompt(b, base);                                     // continues 가 없으면 줄거리(「다음 날」)로 본다
    const glued = t.assemblePrompt(b, { ...base, continues: true, lang: 'English with a soft Scottish accent', speech: 'she says it under her breath', sfx: '', music: '' });
    const plan = { scene: '', names: {}, panels: [{ moment: 'a', framing: '' }, { moment: 'b', framing: '' }] };
    const place2 = { kind: 'place', name: '시장', look: '아침 시장 골목', voice: '' };
    const sheet = t.sheetPrompt({ ...a, uses: [] }, plan, { cols: 2, rows: 1 }, [], false);
    w.mats.push(place2); t.set(w);
    const sheet2 = t.sheetPrompt({ ...t.get().parts[0], uses: [] }, plan, { cols: 2, rows: 1 }, [], false);   // 장소 재료가 둘 → 「같은 장소」로 묶지 않는다
    const sign = t.matPrompt({ kind: 'prop', name: '간판', look: '나무 간판에 「OPEN」이라고 적혀 있다' });
    return { plain, cam, jump, glued, sheet, sheet2, person: t.matPrompt(w.mats[0]), place: t.matPrompt(w.mats[2]), prop: t.matPrompt(w.mats[1]), sign };
  }, { brief: BRIEF, mats: MATS });
  for (const forced of ['seen from the front', 'hold', 'completely blank', 'no on-screen text', 'natural room sounds', 'lips move only', 'Must not appear', 'short natural pause', '不要出现', '自行选择']) expect(out.plain.text).not.toContain(forced);
  expect(out.plain.issues).toEqual([]);                                         // 첫 샷 뒤 전환이 비어도·match cut 이어도 점검 실패가 아니다
  expect(out.plain.text).toContain('镜头 2（0:04–0:08）以match cut转入。two "어서 와요"');
  expect(out.plain.text).toContain('台词全部用韩语按原文逐字说出');
  /* 카메라를 정하지 않았으면 아무 말도 붙이지 않는다 — 공식: 内容过少会给模型留出更多发挥空间 */
  expect(out.plain.text).not.toContain('镜头要求');
  /* 사용자가 카메라를 정했으면 그대로 */
  expect(out.cam.text).toContain('镜头要求：one continuous handheld take that follows the guest，分镜里写明的镜头照做');
  /* 둘째 편: 장소·시간을 넘기면 앞 편 마지막 장면은 참고로만, 이어지면 그 장면에서 시작 */
  expect(out.jump.text).toContain('@图片1：上一段成片的最后一帧，只作参考');
  expect(out.jump.text).not.toContain('本段从这一帧开始');
  expect(out.jump.text).toContain('台词全部用台词原文的语言按原文逐字说出');   // 영어 대사는 한국어로 고정하지 않는다
  expect(out.glued.text).toContain('本段从这一帧开始');
  expect(out.glued.text).toContain('台词全部用English with a soft Scottish accent按原文逐字说出，she says it under her breath');
  expect(out.glued.text).not.toMatch(/音效：|配乐：/);                          // 비었으면 기본 소리를 박지 않는다
  /* 콘티·재료 그림: 「빈 화면」「같은 옷·같은 장소」를 늘 붙이지 않는다 */
  expect(out.sheet).not.toMatch(/blank|Phone screens/);
  expect(out.sheet).toContain('the location');
  expect(out.sheet2).not.toContain('the location');
  for (const p of [out.person, out.place, out.prop]) expect(p).not.toMatch(/No text|no readable text|is blank|no watermark/);
  expect(out.place).toContain('no people');
  expect(out.sign).toContain('Any writing on it is exactly as described above.');
});

test('자유 기획: 사진을 이은 인물도 옷은 재료 글을 따른다 — 글에 옷이 없을 때만 사진의 옷', async ({ page }) => {
  await openWebMaker(page);
  const out = await page.evaluate(() => {
    const t = window.__sbTest;
    t.photos().push({ id: 'pface', name: 'face.jpg', size: 10, type: 'image/jpeg', data: 'data:image/jpeg;base64,AAAA' });
    return {
      dressed: t.matPrompt({ kind: 'person', name: '지우', look: '30대 여성, 단발, 남색 정장을 입었다', photo: 'pface' }),
      bare: t.matPrompt({ kind: 'person', name: '지우', look: '30대 여성, 단발', photo: 'pface' })
    };
  });
  expect(out.dressed).toContain('keep the exact face');
  expect(out.dressed).toContain('the clothes and accessories come from the description, not from the photo');
  expect(out.dressed).not.toContain('Match the clothes and accessories in the photo');
  expect(out.dressed).not.toContain('From the knees up');
  expect(out.bare).toContain('Match the clothes and accessories in the photo');
});

test('자유 기획: 샷 길이·대사 분량·재료 없음은 알리기만 하고 막지 않는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  await fakeAI(page, { audits: [{ gaps: [] }] });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  const hook = { ...PART1, shots: [{ from: 0, to: 2, what: '휴대폰이 번쩍 울린다.', says: [] }, { from: 2, to: 12, what: '순자가 한참 망설이다 받는다.', says: [{ who: '순자', text: '여보세요, 누구세요? 아, 너구나, 그래 잘 지냈어? 밥은 먹고 다니니? 감기는 다 나았고?' }] }] };
  await page.evaluate(({ brief, part }) => window.__sbTest.set({ step: 2, view: 2, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats: [] }), { brief: BRIEF, part: { ...hook, uses: [] } });
  await expect(page.locator('#sbStage .sb-issues')).toHaveCount(0);
  const notes = page.locator('#sbStage .sb-notes');
  await expect(notes).toContainText('1편 샷 1: 길이가 2초예요 (기본안은 한 샷 3~6초');
  await expect(notes).toContainText('1편 샷 2: 길이가 10초예요');
  await expect(notes).toContainText('재료(인물·소품·장소) 목록이 아직 없어요');
  await page.locator('#sbStage .sb-audit button', { hasText: '빈 구간 점검' }).click();
  await expect(page.locator('#sbStage .sb-audit')).toContainText('빈 구간 없음');
  await expect(page.locator('#sbGo')).toBeEnabled();
  /* 재료가 없으면 재료 그림 단계도 그대로 넘어간다 */
  await page.click('#sbGo');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('3재료 그림');
  await expect(page.locator('#sbGo')).toBeEnabled();
});

test('자유 기획: 「재료 그림 없이 진행」·「콘티 없이 진행」을 고르면 넘어가고, 영상에는 그린 그림만 붙는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  await fakeAI(page, { writer: goodWriter });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => window.__sbTest.set({ step: 3, view: 3, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats }), { brief: BRIEF, part: PART1, mats: MATS });
  await expect(page.locator('#sbGo')).toBeDisabled();
  await expect(page.locator('#sbCost')).toContainText('재료 그림 없이 진행');
  await page.locator('#sbStage button', { hasText: '재료 그림 없이 진행' }).click();
  await expect(page.locator('#sbStage')).toContainText('재료 그림 없이 진행하기로 했어요');
  await expect(page.locator('#sbGo')).toBeEnabled();
  await page.click('#sbGo');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('4프롬프트');
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (1편)' }).click();
  await expect(page.locator('#sbStage .sb-prompt em', { hasText: '점검 통과' })).toHaveCount(1);
  const pr = await page.evaluate(() => window.__sbTest.get().prompts[1]);
  expect(pr.attach).toEqual([]);                                                // 그린 재료 그림이 없으니 붙일 그림도 없다
  expect(pr.text).not.toContain('参考素材绑定');
  await page.click('#sbGo');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('5콘티');
  await expect(page.locator('#sbGo')).toBeDisabled();
  await page.locator('#sbStage button', { hasText: '콘티 없이 진행' }).click();
  await expect(page.locator('#sbGo')).toBeEnabled();
  await page.click('#sbGo');
  /* 새로고침해도 고른 것이 남는다 */
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbSteps li[data-state="now"]')).toHaveText('6시험');
  expect(await page.evaluate(() => window.__sbTest.get().skip)).toEqual({ mats: true, boards: true });
});

test('자유 기획: 최종 프롬프트를 손으로 고칠 수 있다 — 고친 글이 저장되고 점검이 막지 않으며, 다시 쓰기 전에 확인받는다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  const ai = await fakeAI(page, { writer: (input, n) => { const out = goodWriter(input); if (n === 1) out.shots[2].text = 'Sunja answers.'; return out; } });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, part, mats }) => window.__sbTest.set({ step: 4, view: 4, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats }), { brief: BRIEF, part: PART1, mats: MATS });
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (1편)' }).click();
  const card = page.locator('#sbStage .sb-prompt[data-part="1"]');
  await expect(card).toContainText('점검 1건');
  await expect(page.locator('#sbGo')).toBeDisabled();
  const box = card.locator('textarea');
  await expect(box).toBeEditable();
  const before = await box.inputValue();
  await box.fill(before.replace('Sunja answers.', 'Sunja answers: "여보세요…" and smiles.'));
  await box.blur();
  await expect(card).toContainText('손으로 고침');
  await expect(card.locator('.sb-issues')).toHaveCount(0);
  await expect(page.locator('#sbGo')).toBeEnabled();                            // 고친 글은 자동 점검이 막지 않는다
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceBoardWork')).prompts[1]);
  expect(saved.edited).toBe(true);
  expect(saved.text).toContain('Sunja answers: "여보세요…" and smiles.');
  expect(saved.auto).toBe(before);
  /* 다시 쓰기는 확인받는다 — 취소하면 고친 글 그대로 */
  let asked = '';
  page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.locator('#sbStage button', { hasText: '프롬프트 다시 쓰기' }).click();
  await expect.poll(() => asked).toContain('손으로 고친 1편 프롬프트가 새로 쓴 글로 바뀌어요');
  expect(ai.writer.length).toBe(1);
  expect(await box.inputValue()).toContain('and smiles.');
  /* 되돌리기 */
  await card.locator('button', { hasText: '자동으로 쓴 글로 되돌리기' }).click();
  await expect(card).toContainText('점검 1건');
  expect(await card.locator('textarea').inputValue()).toBe(before);
});

/* 2026-12-15 독립 채점 결함7: 콘티 탭 Happy Wan 글의 整体设定 에 场景·美学 이 빠졌고(장면이 主体 에 들어감), 효과음 <…> 를 { } 로 바꾸지 않았다.
   원문 p1:66–90 整体设定=场景+主体+美学+全局控制, p5:1857 音效用 { }, p5:1861 「< >」는 「」 안의 말 아닌 소리만 */
test('콘티 탭 Happy Wan 글: 整体设定 에 场景·美学 칸 · 효과음 <…> 는 { } 로 (대사 「」 안의 <…> 는 그대로)', async ({ page }) => {
  await openWebMaker(page);
  const out = await page.evaluate(({ brief, mats }) => {
    const t = window.__sbTest;
    const p1 = { no: 1, title: '아침', story: '손님이 문을 연다.', sec: 8, uses: ['순자'], shots: [{ from: 0, to: 4, what: 'a', says: [] }, { from: 4, to: 8, what: 'b', says: [{ who: '순자', text: '어서 와요' }] }] };
    t.set({ step: 4, view: 4, brief: { ...brief, total: 8, count: 1 }, parts: [p1], mats });
    const part = t.get().parts[0];
    return t.assemblePrompt(part, { grade: '一段8秒的三维动画', overall: '顺子开门', scene: '清晨，老公寓的门口，走廊灯光昏黄', aesthetic: '温暖的三维动画质感，柔和暖光', sfx: '<门铃声>响一次', shots: [{ from: 0, to: 4, text: '顺子走向门口。<脚步声>' }, { from: 4, to: 8, cut: '硬切', text: '顺子（韩语）：「<轻笑>{L1}」' }] }).text;
  }, { brief: BRIEF, mats: MATS });
  const head = out.slice(out.indexOf('整体设定\n'), out.indexOf('分镜设计'));
  expect(head).toContain('场景：清晨，老公寓的门口，走廊灯光昏黄。');
  expect(head).toContain('美学：温暖的三维动画质感，柔和暖光。');
  expect(head.indexOf('场景：')).toBeLessThan(head.indexOf('主体：'));
  expect(head.indexOf('主体：')).toBeLessThan(head.indexOf('美学：'));
  expect(head.indexOf('美学：')).toBeLessThan(head.indexOf('全局控制：'));
  expect(out).toContain('音效：{门铃声}响一次');
  expect(out).toContain('顺子走向门口。{脚步声}');
  expect(out).toContain('「<轻笑>어서 와요」');
  const rules = await page.evaluate(() => window.__sbTest.WRITER_RULES || '');
  if (rules) { expect(rules).toContain('"scene"'); expect(rules).toContain('"aesthetic"'); }
});

/* 2026-12-15 3회차 채점 9: 장소 재료는 主体 가 아니라 场景 · ［…］ 끝은 발성 종류(说)로, ［］를 쓰면 「方括号内为表演指令…」 · 자막은 사용자가 정했을 때만.
   원문 p1:80 场景 · p1:81 主体 · p5:1966 发声类型 · p5:1970 方括号内为表演指令 */
test('콘티 탭 Happy Wan 글: 장소 재료는 场景 으로 · ［…］ 끝은 说 · 방괄호 안내 줄 · 자막은 정했을 때만', async ({ page }) => {
  await openWebMaker(page);
  const run = extra => page.evaluate(({ brief, mats, extra }) => {
    const t = window.__sbTest;
    const p1 = { no: 1, title: '아침', story: '손님이 문을 연다.', sec: 8, uses: ['순자', '거실'], shots: [{ from: 0, to: 4, what: 'a', says: [] }, { from: 4, to: 8, what: 'b', says: [{ who: '순자', text: '어서 와요' }] }] };
    t.set({ step: 4, view: 4, brief: { ...brief, total: 8, count: 1 }, parts: [p1], mats });
    const part = t.get().parts[0];
    return t.assemblePrompt(part, Object.assign({ grade: '一段8秒的三维动画', overall: '顺子开门', scene: '清晨', refs: [{ name: '거실', zh: '客厅', look: '老公寓的客厅，晨光照进窗户' }],
      shots: [{ from: 0, to: 4, text: '顺子走向门口。' }, { from: 4, to: 8, text: '顺子（韩语）［温和；招呼］：「{L1}」' }] }, extra)).text;
  }, { brief: BRIEF, mats: MATS, extra });
  const out = await run({});
  const line = word => out.split('\n').find(l => l.startsWith(word)) || '';
  expect(line('主体：')).not.toContain('客厅');
  expect(line('场景：')).toContain('老公寓的客厅');
  expect(out).toContain('［温和；招呼；说］：「어서 와요」');
  expect(line('全局控制：')).toContain('方括号内为表演指令，只念引号内的台词');
  expect(out).not.toContain('字幕');
  expect(await run({ subtitle: '无字幕' })).toContain('无字幕');
});

/* ---------- 참고 영상 (@视频N) — 대화 탭과 같은 코드(window.SeedanceRefVideos)의 콘티 탭 목록 ---------- */
/* MP4 앞머리만 있는 가짜 영상 (moov → mvhd 의 timescale 1000 · duration) */
function boardMp4(seconds) {
  const ftyp = Buffer.from('00000014667479706d703432000000006d703432', 'hex');
  const mvhd = Buffer.alloc(108);
  mvhd.writeUInt32BE(108, 0); mvhd.write('mvhd', 4, 'latin1');
  mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(Math.round(seconds * 1000), 24);
  const moov = Buffer.concat([Buffer.alloc(8), mvhd]);
  moov.writeUInt32BE(moov.length, 0); moov.write('moov', 4, 'latin1');
  return Buffer.concat([ftyp, moov, Buffer.alloc(64)]);
}
const rvBox = page => page.locator('#sbStage #sbRvBox');
const promptOf = (page, no) => page.evaluate(n => window.__sbTest.get().prompts[n].text, no);

test('콘티 탭 참고 영상: 붙이고 쓰임을 고르면 써 둔 프롬프트의 参考素材绑定 에 @视频 줄이 들어가고, 만들 때 영상 파일 · 값 묻기에 같이 간다', async ({ page }) => {
  const sent = await openAtStep(page, 6, { version: 9 });
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  await expect(rvBox(page)).toBeVisible();
  await expect(rvBox(page)).toContainText('🎬 참고 영상');
  await rvBox(page).locator('.rv-file').setInputFiles({ name: 'pan.mp4', mimeType: 'video/mp4', buffer: boardMp4(6) });
  await expect(rvBox(page).locator('.rv-item')).toHaveCount(1);
  await rvBox(page).locator('.rv-target').fill('一杯咖啡');
  await rvBox(page).locator('.rv-shots').fill('2');
  await rvBox(page).locator('.rv-target').blur();
  const want = '@视频1：镜头 2 参考@视频1的运镜，拍摄主体换成一杯咖啡，不参考视频中的人物、场景和原声。';
  await expect.poll(() => promptOf(page, 1)).toBe(`PROMPT 1\n参考素材绑定\n${want}`);
  expect(await promptOf(page, 2)).toBe(`PROMPT 2\n参考素材绑定\n${want}`);   // 쓰는 편을 비우면 모든 편
  expect(await page.evaluate(() => window.SeedanceRefVideos.count())).toBe(0);   // 대화 탭 목록과 섞이지 않는다
  await vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' }).click();
  await expect.poll(() => sent.videos.length).toBe(1);
  expect(asked[0]).toContain('참고 영상 1개 (@视频1)');
  expect(sent.videoCosts[0]).toMatchObject({ images: '3', videos: '1' });
  expect(sent.videos[0].prompt).toContain(want);
  expect(sent.videos[0].refVideos).toHaveLength(1);
  expect(Buffer.from(sent.videos[0].refVideos[0].split(',')[1], 'base64').equals(boardMp4(6))).toBe(true);
  /* 영상을 빼면 줄도 머리도 빠진다 (늘 붙는 줄 없음) — 그 글로 만든 영상은 「내용이 바뀜」 */
  await rvBox(page).locator('.rv-x').click();
  await expect.poll(() => promptOf(page, 1)).toBe('PROMPT 1');
});

test('콘티 탭 참고 영상: 「쓰는 편」을 고르면 그 편 글에만 들어가고 번호는 편마다 @视频1부터 · 동작만 · 색·빛만', async ({ page }) => {
  await openAtStep(page, 6, { version: 9 });
  await rvBox(page).locator('.rv-file').setInputFiles([{ name: 'walk.mp4', mimeType: 'video/mp4', buffer: boardMp4(5) }, { name: 'grade.mp4', mimeType: 'video/mp4', buffer: boardMp4(4) }]);
  await expect(rvBox(page).locator('.rv-item')).toHaveCount(2);
  const first = rvBox(page).locator('.rv-item').nth(0);
  await first.locator('.rv-use').selectOption('motion');
  await first.locator('.rv-target').fill('顺子');
  await first.locator('.rv-parts').fill('1');
  await first.locator('.rv-parts').blur();
  const second = rvBox(page).locator('.rv-item').nth(1);
  await second.locator('.rv-use').selectOption('style');
  await second.locator('.rv-parts').fill('2');
  await second.locator('.rv-parts').blur();
  await expect.poll(() => promptOf(page, 2)).toBe('PROMPT 2\n参考素材绑定\n@视频1：只参考@视频1的色调与光影，不参考视频中的人物、场景和原声。');
  await expect.poll(() => promptOf(page, 1)).toBe('PROMPT 1\n参考素材绑定\n@视频1：顺子的动作参考@视频1，不参考视频中的人物、场景和原声。');
  /* 새로 시작하면 콘티 탭 목록도 비운다 */
  page.on('dialog', dialog => dialog.accept());
  await page.click('#sbResetBtn');
  await expect.poll(() => page.evaluate(() => window.SeedanceRefVideos.board.count())).toBe(0);
});

test('콘티 탭 참고 영상: 프롬프트를 새로 쓰면 그림 줄 다음 · 整体设定 앞에 들어가고, 옛 도우미(8판)는 만들기를 막는다', async ({ page }) => {
  await openAtStep(page, 6, { version: 8 });
  await rvBox(page).locator('.rv-file').setInputFiles({ name: 'pan.mp4', mimeType: 'video/mp4', buffer: boardMp4(3) });
  await expect(rvBox(page).locator('.rv-item')).toHaveCount(1);
  await expect(vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' })).toBeDisabled();
  await expect(vcard(page, 1)).toContainText('참고 영상은 새 판 도우미(9판)가 필요해요');
  const text = await page.evaluate(() => {
    const t = window.__sbTest, part = t.get().parts[0];
    return t.assemblePrompt(part, { grade: '一段动画', overall: '顺子接电话', shots: part.shots.map(() => ({ text: '画面' })) }).text;
  });
  const rows = text.split('\n');
  const bind = rows.indexOf('参考素材绑定'), whole = rows.indexOf('整体设定');
  expect(bind).toBeGreaterThan(0);
  expect(whole - bind).toBe(5);   // 그림 3줄 + 참고 영상 1줄
  expect(rows[whole - 1]).toBe('@视频1：参考@视频1的运镜，不参考视频中的人物、场景和原声。');
  expect(rows.slice(bind + 1, whole - 1).every(r => /^.+@图片\d/.test(r))).toBe(true);
});

test('콘티 탭 참고 영상: 참고 영상 스크립트가 고장 나도 콘티 탭은 그대로 만들고 (칸은 숨은 채), 영상 파일은 보내지 않는다', async ({ page }) => {
  await blockNetwork(page);
  await page.addInitScript(code => { sessionStorage.setItem('seedanceHfSetupLater', '1'); localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceTestPollMs = 150; window.SeedanceHelperGateOff = true; }, CODE);
  const html = readFileSync(MAKER_FILE, 'utf8').replace('const TABLE = window.SeedanceRefLimits || {};', "throw new Error('고장 시험');");
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const sent = await fakeHelper(page, { version: 9 });
  await page.route('https://cdn.example/*.webm', route => route.fulfill({ status: 200, contentType: 'video/webm', headers: { 'Access-Control-Allow-Origin': '*' }, body: TINY_WEBM }));
  await page.click('#aiTabBoard');
  await page.evaluate(({ brief, parts, mats }) => window.__sbTest.set({ step: 6, view: 6, brief, parts, mats }), { brief: BRIEF, parts: [V1, V2], mats: MATS });
  expect(await page.evaluate(() => typeof window.SeedanceRefVideos)).toBe('undefined');
  await expect(rvBox(page)).toBeHidden();
  page.on('dialog', dialog => dialog.accept());
  await vcard(page, 1).locator('button', { hasText: '1편 시험 만들기' }).click();
  await expect.poll(() => sent.videos.length).toBe(1);
  expect(sent.videos[0].prompt).toBe('PROMPT 1');
  expect(sent.videos[0].refVideos).toBeUndefined();
});

/* ---------- 그림 품질 (2026-12-17 사용자 결정: 쓰임에 따라 나눈다) ---------- */
test('콘티 탭 그림 품질: 인물은 xhigh · 소품과 장소는 high · 콘티는 medium, 인물만 「최고 화질로 다시 그리기」', async ({ page }) => {
  const sent = await openAtStep(page, 3, { version: 11 });
  await fakeAI(page);
  await page.evaluate(() => { document.getElementById('aiApiKey').value = 'sk-test-0000-fake-key'; });
  page.on('dialog', dialog => dialog.accept());
  const best = name => page.locator(`#sbStage .sb-mat[data-name="${name}"] button`, { hasText: '최고 화질로 다시 그리기' });
  await expect(best('순자')).toHaveCount(0);                                    // 아직 안 그렸다
  await page.locator('#sbStage button', { hasText: '안 그린 재료 모두 그리기 (3장)' }).click();
  await expect.poll(() => sent.boards.length).toBe(3);
  expect(sent.boards.map(b => b.quality)).toEqual(['xhigh', 'high', 'high']);
  expect(sent.costs.map(c => c.quality)).toEqual(['xhigh', 'high', 'high']);    // 묻는 값과 그리는 값이 같다
  await expect(best('순자')).toHaveCount(1);
  await expect(page.locator('#sbStage .sb-mat[data-name="휴대폰"]')).toContainText('완료');
  await expect(best('휴대폰')).toHaveCount(0);
  await best('순자').click();
  await expect.poll(() => sent.boards.length).toBe(4);
  expect([sent.costs[3].quality, sent.boards[3].quality]).toEqual(['max', 'max']);
  await expect(page.locator('#sbStage .sb-mat[data-name="순자"]')).toContainText('다른 그림 1장');   // 앞 그림은 남는다
  await expect(page.locator('#sbGo')).toBeEnabled();
  /* 프롬프트는 쓴 것으로 두고 콘티 단계로 */
  await page.evaluate(() => { const t = window.__sbTest, w = JSON.parse(JSON.stringify(t.get())); w.step = 5; w.view = 5; t.set(w); });
  await page.locator('#sbStage button', { hasText: '안 그린 편 콘티 모두 그리기 (2장)' }).click();
  await expect.poll(() => sent.boards.length).toBe(6);
  expect(sent.boards.slice(4).map(b => b.quality)).toEqual(['medium', 'medium']);
  expect(sent.costs.slice(4).map(c => c.quality)).toEqual(['medium', 'medium']);
});
test('콘티 탭 그림 품질: 품질을 모르는 예전 판 도우미에는 보내지 않고, 최고 화질 단추도 없다', async ({ page }) => {
  const sent = await openAtStep(page, 3, { version: 10 });
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#sbStage button', { hasText: '안 그린 재료 모두 그리기 (3장)' }).click();
  await expect.poll(() => sent.boards.length).toBe(3);
  expect(sent.boards.some(b => 'quality' in b) || sent.costs.some(c => 'quality' in c)).toBe(false);
  await expect(page.locator('#sbStage .sb-mat[data-name="순자"]')).toContainText('완료');
  await expect(page.locator('#sbStage button', { hasText: '최고 화질' })).toHaveCount(0);
});

/* ---------- 콘티를 프롬프트로 그리기 · 콘티 점검 (2026-12-17 사용자 결정) ---------- */
const EN_PROMPT = 'Overview: A scene.\nReference Mapping\n@Image1: the appearance of Sunja.\nOverall Setup\nScene: a living room.\nShots\nShot 1 (0:00–0:04): Sunja eats.\nShot 2 (0:04–0:08): The phone rings.\nShot 3 (0:08–0:12): Sunja answers.';
const oneBoard = (page, more = {}) => page.evaluate(({ brief, part, mats, text, more }) => {
  const t = window.__sbTest, b = { ...brief, total: 12, count: 1 };
  t.set({ step: 5, view: 5, brief: b, parts: [part], mats });
  const w = t.get(); w.prompts[1].text = text; w.prompts[1].auto = text; t.set(Object.assign(JSON.parse(JSON.stringify(w)), more));
}, { brief: BRIEF, part: PART1, mats: MATS, text: EN_PROMPT, more });
async function boardSetup(page, ai = {}) {
  await openWebMaker(page);
  const sent = await fakeHelper(page, { version: 11 });
  const calls = await fakeAI(page, ai);
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); dialog.accept(); });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  await oneBoard(page);
  return { sent, calls, asked };
}
const drawOne = page => page.locator('#sbStage .sb-card[data-part="1"] button', { hasText: /^(그리기|다시 그리기)$/ }).click();

test('콘티: 프롬프트를 손으로 고치면 콘티가 「내용이 바뀜」이 되고, 다시 그리면 고친 글로 그린다 · 붙일 그림 줄만 바뀌면 그대로다', async ({ page }) => {
  const { sent, calls } = await boardSetup(page);
  const card = page.locator('#sbStage .sb-card[data-part="1"]');
  await drawOne(page);
  await expect(card).toContainText('완료');
  await expect(page.locator('#sbGo')).toBeEnabled();
  const edit = async text => { await page.locator('#sbSteps li button').nth(3).click(); await page.locator('#sbStage .sb-prompt textarea').fill(text); await page.locator('#sbStage .sb-prompt textarea').blur(); await page.locator('#sbSteps li button').nth(4).click(); };
  await edit(EN_PROMPT.replace('@Image1: the appearance of Sunja.', '@Image1: the appearance of Sunja.\n@Video1: the movement only.'));
  await expect(card).toContainText('완료');
  await edit(EN_PROMPT.replace('The phone rings', 'The red phone rings on the window sill'));
  await expect(card).toContainText('내용이 바뀜');
  await expect(page.locator('#sbGo')).toBeDisabled();
  await drawOne(page);
  await expect.poll(() => sent.boards.length).toBe(2);
  expect(JSON.parse(calls.sheet[1].messages[1].content).prompt).toContain('The red phone rings on the window sill');
  expect(sent.boards.map(b => b.quality)).toEqual(['medium', 'medium']);
});
test('콘티: 칸 수가 샷 수와 다르면 한 번 더 묻고, 그래도 다르면 값도 묻지 않고 그리지 않는다', async ({ page }) => {
  const { sent, calls, asked } = await boardSetup(page, { sheet: () => ({ scene: '', names: [], panels: [{ moment: 'only one', framing: '' }] }) });
  await drawOne(page);
  await expect(page.locator('#aiStatus')).toContainText('콘티 칸으로 나누지 못했어요');
  expect(calls.sheet).toHaveLength(2);
  expect([sent.boards.length, sent.costs.length, asked.length]).toEqual([0, 0, 0]);
});
test('콘티 점검: 그림과 프롬프트를 함께 보내 칸마다 대조하고, 알리기만 하며, 그림이 틀린 곳은 다시 그릴 때 짚어 준다', async ({ page }) => {
  const gaps = [{ panel: 2, item: '핵심 행동', where: 'picture', problem: '휴대폰이 없다', fix: '식탁 위에 휴대폰을 그린다' }, { panel: 3, item: '앞뒤 이어짐', where: 'prompt', problem: '어느 손인지 없다', fix: '오른손이라고 적는다' }];
  const { sent, calls } = await boardSetup(page, { checks: [{ gaps }, { gaps: [] }] });
  const card = page.locator('#sbStage .sb-card[data-part="1"]'), check = page.locator('#sbStage button', { hasText: '콘티 점검 (1장)' });
  await expect(check).toHaveCount(0);
  await drawOne(page);
  await check.click();
  await expect(card.locator('.sb-check')).toContainText('칸 2 · 핵심 행동 — 휴대폰이 없다 → 식탁 위에 휴대폰을 그린다');
  await expect(card.locator('.sb-check')).toContainText('프롬프트에서 고칠 곳 1곳');
  await expect(page.locator('#sbGo')).toBeEnabled();                            // 막지 않는다
  const asked = calls.check[0].messages[1].content;
  expect(JSON.parse(asked[0].text).prompt).toBe(EN_PROMPT.replace('Reference Mapping\n@Image1: the appearance of Sunja.\n', ''));
  expect(asked.filter(x => x.type === 'image_url')).toHaveLength(4);            // 콘티 + 기준 그림 3장
  await card.locator('button', { hasText: '틀린 곳을 짚어 다시 그리기' }).click();
  await expect.poll(() => sent.boards.length).toBe(2);
  expect(JSON.parse(calls.sheet[1].messages[1].content).wrong).toEqual([{ panel: 2, problem: '휴대폰이 없다', fix: '식탁 위에 휴대폰을 그린다' }]);
  await expect(card.locator('.sb-check')).toHaveCount(0);                       // 새 그림에는 옛 점검을 보이지 않는다
  await check.click();
  await expect(card.locator('.sb-check')).toContainText('프롬프트의 샷과 맞아요');
});
test('콘티 저장본: 예전 차례(콘티 → 프롬프트)로 저장한 작업은 쓴 글·그린 그림 그대로 새 차례로 옮긴다', async ({ page }) => {
  await boardSetup(page);
  const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
  /* 예전 저장본을 만들어 넣고 다시 읽는다 — order 가 없고 콘티 서명이 이야기로 되어 있다 */
  const reopen = (step, view, withPrompt) => page.evaluate(({ step, view, withPrompt, gif }) => {
    const t = window.__sbTest, w = JSON.parse(JSON.stringify(t.get()));
    const stable = v => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v);
    const p = w.parts[0], order = ['person', 'prop', 'place'];
    const ids = w.mats.filter(m => p.uses.includes(m.name)).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map(m => [m.name, m.job.id]);
    w.boards = { 1: { id: 'old-board', at: 1, url: gif, sig: JSON.stringify(stable([w.brief.look, w.brief.ratio, p.sec, p.story, p.shots, ids])) } };
    if (!withPrompt) w.prompts = {};
    delete w.order; w.step = step; w.view = view; w.peak = step;
    localStorage.setItem('seedanceBoardWork', JSON.stringify(w));
    t.loadWork();
    const n = t.get();
    return { order: n.order, step: n.step, view: n.view, board: n.boards[1].id, ok4: t.stepOk(4), ok5: t.stepOk(5), text: (n.prompts[1] || {}).text || '' };
  }, { step, view, withPrompt, gif: GIF });
  expect(await reopen(7, 4, true)).toEqual({ order: 2, step: 7, view: 5, board: 'old-board', ok4: true, ok5: true, text: EN_PROMPT });
  expect(await reopen(5, 5, true)).toEqual({ order: 2, step: 4, view: 4, board: 'old-board', ok4: true, ok5: true, text: EN_PROMPT });   // 콘티도 프롬프트도 된 작업 — 다시 그리라고 하지 않는다
  expect(await reopen(5, 5, false)).toEqual({ order: 2, step: 4, view: 4, board: 'old-board', ok4: false, ok5: false, text: '' });
  expect(await reopen(4, 4, false)).toMatchObject({ step: 4, view: 4 });
});
test('콘티: 예전 글로 그린 콘티는 한 번에 그대로 쓸 수 있고, 그린 적 있어도 글이 바뀐 편은 「콘티 다시 그려 줘」로 다시 그린다', async ({ page }) => {
  const { sent } = await boardSetup(page, { chat: [{ reply: '콘티를 다시 그릴게요.', suggestions: [], do: 'boards', targets: [] }] });
  const stale = () => page.evaluate(({ brief, parts, mats }) => { const t = window.__sbTest; t.set({ step: 6, view: 6, brief, parts, mats }); const w = JSON.parse(JSON.stringify(t.get())); w.step = 5; w.view = 5; Object.values(w.boards).forEach(b => { b.sig = 'old'; }); t.set(w); }, { brief: BRIEF, parts: [V1, V2], mats: MATS });
  await stale();
  await expect(page.locator('#sbGo')).toBeDisabled();
  await page.locator('#sbStage button', { hasText: '그린 콘티 모두 그대로 쓰기 (2장)' }).click();
  await expect(page.locator('#sbGo')).toBeEnabled();
  expect(sent.boards).toHaveLength(0);                                          // 크레딧 없이
  await stale();
  await page.fill('#sbChatInput', '콘티 다시 그려 줘');
  await page.locator('#sbChatInput').press('Enter');
  await expect.poll(() => sent.boards.length).toBe(2);
});
test('콘티: 시험·편별 생성까지 간 뒤 프롬프트를 다듬어도 콘티 단계로 끌려 내려오지 않는다', async ({ page }) => {
  await boardSetup(page);
  await page.evaluate(() => { const t = window.__sbTest, w = JSON.parse(JSON.stringify(t.get())); w.step = 6; w.view = 6; t.set(w); });
  await page.locator('#sbSteps li button').nth(3).click();
  await page.locator('#sbStage .sb-prompt textarea').fill(EN_PROMPT.replace('eats', 'eats slowly'));
  await page.locator('#sbStage .sb-prompt textarea').blur();
  await page.locator('#sbSteps li button').nth(4).click();
  await expect(page.locator('#sbStage .sb-card[data-part="1"]')).toContainText('내용이 바뀜');
  expect(await page.evaluate(() => window.__sbTest.get().step)).toBe(6);
});

/* 2026-12-18 사용자 결정: 참조 그림은 공식 가이드대로 — 재료마다 가져올 것 · 뺄 것. 장소 그림은 배치까지 가져온다 */
test('그림 탭 편 프롬프트: 재료 그림마다 가져올 것과 뺄 것을 적고, 장소 그림은 배치를 가져온다', async ({ page }) => {
  await openWebMaker(page);
  await fakeHelper(page);
  await fakeAI(page, { writer: goodWriter });
  await page.fill('#aiApiKey', 'sk-test-0000-fake-key');
  await page.click('#aiTabBoard');
  const drawn = MATS.map((m, i) => ({ ...m, job: { id: `j${i}`, url: `https://example.invalid/${i}.png` } }));
  await page.evaluate(({ brief, part, mats }) => window.__sbTest.set({ step: 3, view: 3, brief: { ...brief, total: 12, count: 1 }, parts: [part], mats }), { brief: BRIEF, part: PART1, mats: drawn });
  for (let i = 0; i < 3; i++) await page.locator('#sbStage button', { hasText: '이 그림 그대로 쓰기' }).first().click();
  await page.click('#sbGo');
  await page.locator('#sbStage button', { hasText: '프롬프트 쓰기 (1편)' }).click();
  await expect(page.locator('#sbStage .sb-prompt[data-part="1"]')).toBeVisible();
  const text = await page.evaluate(() => window.__sbTest.get().prompts[1].text);   // 이 시험의 글은 중국어로 쓴다
  expect(text).toContain('顺子：@图片1，参考其面部、发型、服装和体型，不参考设定图的姿势和纯色背景。');
  expect(text).toContain('：@图片2，参考其形状、大小、颜色、材质和标记，不参考设定图的姿势和纯色背景。');
  expect(text).toContain('：@图片3，参考其空间布局、结构、陈设和材质，不参考画面里的人物和文字。');
  expect(text).not.toContain('只参考外貌');
});
