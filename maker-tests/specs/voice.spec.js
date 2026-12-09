import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, MAKER_FILE } from './helpers.js';

/* 🎙 목소리 바꾸기 — 「🎞 생성 결과」의 완성된 영상에 붙는 버튼 (팀 영상 서버가 'voice' 를 알릴 때만).
   Seed Audio 1.5 공식 가이드 1.3 형식 2 로 프롬프트를 쓰고, 점검표를 다 통과해야 견적·만들기를 누를 수 있다.
   진짜 서버·Higgsfield 는 부르지 않는다 (가짜 응답) */
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);
const SRC = 'e7883195-1e64-4186-870c-0b3fd2d78297';
const VOICE = 'f0000001-0000-4000-8000-000000000001';

// 손으로 쓴 모양의 원본 프롬프트 (2026-12-09 사무실 광고와 같은 모양)
const OFFICE = `【视频规格】横屏 16:9，总时长 30 秒，韩国办公室广告短片。

【人物设定（全片保持一致）】
- 组长：韩国男性，40 多岁，黑色短发，黑色圆框眼镜，深灰色西装。
- 女职员：韩国女性，20 多岁，黑色齐肩短发，米白色衬衫。

【镜头 1｜0–10 秒｜中景】
组长（嘲笑地）：“아직도 사주 같은 거 봐? 미신이야, 미신.”
女职员：“팀장님, 3월엔 계약 미루세요. 문서운이 약하세요.”
组长：“됐고, 이번 달에 도장 찍는다.”

【镜头 2｜10–17 秒｜组长面部特写】
组长（震惊）：“네? 계약이 엎어졌다고요?”

【镜头 3｜17–24 秒｜中景】
女职员（从容地）：“4월 둘째 주로 다시 잡아뒀어요.”
组长（惊喜）：“네? 계약 확정이요?”

【镜头 4｜24–30 秒｜女职员面部大特写】
女职员（轻声、俏皮）：“운은 믿는 게 아니라 쓰는 거예요.”

【声音】只有人物对白和轻微的办公室环境音。不要旁白，不要背景歌曲。`;

const video = (id, extra = {}) => ({ id, status: 'completed', mine: true, created_at: '2026-12-09T04:00:40Z', job_type: 'seedance_2_5', prompt: 'prompt', params: { duration: 30, aspect_ratio: '16:9', resolution: '720p' }, video_url: `https://cdn.example/${id}.mp4`, ...extra });
const voiceItem = (status = 'completed') => ({ id: VOICE, status, mine: true, created_at: '2026-12-09T05:00:00Z', job_type: 'voice', prompt: '[Speakers] …', params: {}, video_url: '', voice: { source: SRC } });

// AI 가 돌려주는 기획 (가짜) — 실제 DeepSeek 가 2026-12-09 에 준 답과 같은 모양
const AI_PLAN = {
  scene: 'A bright modern open-plan office in daytime, soft keyboard clicks at very low volume in the distance, voices close and clear with slight room reverb.',
  speakers: [
    { name: '组长', age: 'middle-aged', gender: 'male', register: 'mid-to-low pitched', texture: 'rich', trait: 'crisp articulation', emotion: 'mocking and confident at first, then shocked, then delighted', pace: 'normal pace', why: '자신만만하다가 놀라고 기뻐하는 팀장이라 감정이 크게 뒤집혀야 해요.' },
    { name: '女职员', age: 'young adult', gender: 'female', register: 'mid-to-high pitched', texture: 'smooth', trait: 'relaxed articulation', emotion: 'calm and steady, then quietly playful', pace: 'unhurried', why: '끝까지 차분하게 팀장을 이기는 인물이에요.' },
  ],
  lines: [
    { i: 0, delivery: 'mocking, slightly brisk, stress on the repeated word, a light scoff before speaking', ko: '비웃듯 「미신」을 한 번 더 세게.' },
    { i: 1, delivery: 'earnest and calm, unhurried, a short pause after the first word, gentle downward intonation', ko: '담담하게 충고하듯.' },
    { i: 2, delivery: 'confident and dismissive, slightly brisk, stress on the last word', ko: '손을 젓듯 잘라 말해요.' },
    { i: 3, delivery: 'shaken and disbelieving, hurried, a soft gasp before speaking, pitch jumps up in shock', ko: '숨을 삼키고 놀라서.' },
    { i: 4, delivery: 'composed and steady, unhurried, emphasis on the date', ko: '날짜를 짚어 주며 차분하게.' },
    { i: 5, delivery: 'delighted surprise, slightly brisk, pitch jumps up on the question', ko: '믿기지 않는 기쁨으로.' },
    { i: 6, delivery: 'playful and secretive, slow, whispering voice, with a subtle smile', ko: '속삭이듯 장난스럽게.' },
  ],
};

async function fakeAI(page, opts = {}) {
  const ai = { calls: [], answer: opts.aiAnswer || AI_PLAN, fail: !!opts.aiFail };
  await page.route(`${PROXY}/deepseek/**`, async route => {
    ai.calls.push(JSON.parse(route.request().postData() || '{}'));
    if (ai.fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"down"}}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(ai.answer) } }] }) });
  });
  return ai;
}

async function fakeServer(page, opts = {}) {
  const st = { calls: [], costs: [], generates: [], videos: 0, features: opts.features || ['video', 'board', 'board-ref', 'prev-ref', 'voice'], items: opts.items || [video(SRC)] };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const h = req.headers();
    st.calls.push({ path: url.pathname, method: req.method(), rid: h['x-request-id'] || '' });
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const good = h['x-helper-token'] === TOKEN;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features: st.features, cli: true, ready: true, notice: '', problems: [], paired: good, auth: good ? 'ok' : 'none', serverTime: Date.now() });
    if (!good) return ok({ error: '다시 로그인해 주세요.', code: 'pass_expired' }, 401);
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: 4645, account: 'me***@gmail.com', locked: true, lockedAccount: 'me***@gmail.com', accountOk: true, activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '', usedToday: 3, dailyLimit: 30, secondsToday: 40, dailySeconds: 600, scope: 'team' });
    if (url.pathname === '/list') return ok({ items: st.items, usedToday: 3, dailyLimit: 30 });
    if (url.pathname === '/storyboard/list') return ok({ items: [], usedToday: 0, dailyLimit: 40 });
    if (url.pathname === '/voice/source') return ok({ id: SRC, job_type: 'seedance_2_5', prompt: opts.prompt || OFFICE, duration: 30, aspect_ratio: '16:9' });
    if (url.pathname === '/voice/cost') { st.costs.push(JSON.parse(req.postData() || '{}')); return ok({ credits: 14.57, base: 8.09 }); }
    if (url.pathname === '/voice/generate') { st.generates.push({ body: JSON.parse(req.postData() || '{}'), rid: h['x-request-id'] || '' }); return ok({ id: VOICE, status: 'queued' }); }
    if (url.pathname === '/voice/video') { st.videos++; return route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.from('fake-mp4-bytes') }); }
    return ok({ error: '없는 경로입니다.', code: 'not_found' }, 404);
  });
  return st;
}

async function setup(page, opts = {}) {
  await blockNetwork(page);
  const st = await fakeServer(page, opts);
  st.ai = await fakeAI(page, opts);
  await page.route('http://127.0.0.1:8766/**', route => route.abort());
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; window.SeedanceTestLocalAccess = () => 'prompt'; });
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabResults');
  return st;
}

test('서버가 voice 를 알리지 않으면 🎙 버튼이 없다', async ({ page }) => {
  await setup(page, { features: ['video', 'board', 'board-ref'] });
  await expect(page.locator('#hfList .hf-card')).toHaveCount(1);
  await expect(page.locator('#hfList button:has-text("목소리 변경")')).toHaveCount(0);
});

test('🎙 목소리 변경: AI 가 이 영상에 맞춰 목소리와 문장별 연기를 기획하고, 가이드 형식 프롬프트 → 점검표 통과 → 견적 → 만들기', async ({ page }) => {
  const st = await setup(page);
  await page.click('#hfList button:has-text("🎙 목소리 변경")');
  const box = page.locator('.vc-box');
  await expect(box.locator('.vc-sp')).toHaveCount(2);
  await expect(box.locator('.vc-note').first()).toContainText('목소리 2명 · 문장별 연기 7줄을 기획했어요');
  // AI 에게는 원본 프롬프트 전체와 대사 줄(번호 · 화자 · 컷 시간)이 간다
  expect(st.ai.calls).toHaveLength(1);
  const [sys, user] = st.ai.calls[0].messages;
  expect(sys.content).toContain('Seed Audio 1.5 Prompt Guide');
  expect(user.content).toContain('LINES: [{"i":0,"speaker":"组长","shot":"0-10s","text":"아직도 사주 같은 거 봐? 미신이야, 미신."}');
  expect(user.content).toContain('【人物设定（全片保持一致）】');
  // 화자: AI 기획이 골라져 있고 이유가 한국어로 보인다
  await expect(box.locator('.vc-sp select').nth(0)).toHaveValue('ai');
  await expect(box.locator('.vc-sp').nth(0).locator('.vc-why')).toContainText('감정이 크게 뒤집혀야');
  await expect(box.locator('.vc-lines .vc-line')).toHaveCount(7);
  await expect(box.locator('.vc-lines .vc-line').nth(3)).toContainText('숨을 삼키고 놀라서');
  const prompt = await box.locator('.vc-prompt').inputValue();
  const lines = prompt.split('\n');
  expect(lines[0]).toContain('30 seconds');
  expect(lines[0]).toContain('Speak only the dialogue');
  expect(lines[0]).toContain('Do not read character names, timecodes, or instructions aloud.');
  expect(lines[1]).toBe('[Speakers]');
  expect(prompt).toContain('Middle-aged male voice, mid-to-low pitched, rich, crisp articulation, mocking and confident at first, then shocked, then delighted, normal pace, natural standard Seoul Korean accent.');
  expect(prompt).toContain('Young adult female voice, mid-to-high pitched, smooth, relaxed articulation, calm and steady, then quietly playful, unhurried, natural standard Seoul Korean accent.');
  expect(prompt).toMatch(/^00:00–00:30 \[Background\] A bright modern open-plan office/m);
  expect(prompt).toMatch(/^00:00–00:0\d 组长 \(mocking, slightly brisk, stress on the repeated word, a light scoff before speaking\): "아직도 사주 같은 거 봐\? 미신이야, 미신\."$/m);
  expect(prompt).toContain('"팀장님, 삼월엔 계약 미루세요. 문서운이 약하세요."');   // 숫자는 한글로 — 대사는 AI 가 바꾸지 못한다
  expect(prompt).toContain('组长 (shaken and disbelieving, hurried, a soft gasp before speaking, pitch jumps up in shock): "네? 계약이 엎어졌다고요?"');
  expect(prompt).toMatch(/\[Ending\]/);
  expect(prompt).not.toMatch(/\[Music\]|\[Sound Effect\]/);                // 쓰지 않는 소리 종류는 뺀다
  await expect(box.locator('.vc-check li.bad')).toHaveCount(0);
  await expect(box.locator('.vc-check li.good')).toHaveCount(9);
  const go = box.locator('button:has-text("이대로 만들기")');
  await expect(go).toBeDisabled();                                          // 견적을 보기 전에는 못 누른다
  await box.locator('button:has-text("견적 보기")').click();
  await expect(box.locator('.vc-cost')).toContainText('약 14.57 크레딧');
  await expect(box.locator('.vc-cost')).toHaveAttribute('title', /8\.09 × 1\.8/);
  expect(st.costs).toEqual([{ prompt }]);
  await expect(go).toBeEnabled();
  await go.click();
  await expect(box).toHaveCount(0);
  expect(st.generates).toHaveLength(1);
  expect(st.generates[0].body).toEqual({ source: SRC, prompt });
  expect(st.generates[0].rid).toMatch(/^v[0-9a-f]{24}$/);
});

test('AI 기획을 받지 못하면 기본 프롬프트를 쓰되 점검표가 막는다 — 「AI 기획 다시」로 다시 받는다', async ({ page }) => {
  const st = await setup(page, { aiFail: true });
  await page.click('#hfList button:has-text("🎙 목소리 변경")');
  const box = page.locator('.vc-box');
  await expect(box.locator('.vc-note').first()).toContainText('AI 기획을 받지 못해 기본 프롬프트만 썼어요');
  await expect(box.locator('.vc-sp select').nth(0)).toHaveValue('m40');     // 나이 · 성별로 고른 기본 목소리
  await expect(box.locator('.vc-sp select').nth(1)).toHaveValue('f20b');
  await expect(box.locator('.vc-check li.bad')).toHaveText(/연기 지시가 셋 이상/);
  await expect(box.locator('button:has-text("견적 보기")')).toBeDisabled();
  st.ai.fail = false;
  await box.locator('button:has-text("AI 기획 다시")').click();
  await expect(page.locator('.vc-box .vc-check li.good')).toHaveCount(9);
  await expect(page.locator('.vc-box .vc-sp select').nth(0)).toHaveValue('ai');
  expect(st.generates).toHaveLength(0);
});

test('AI 가 가이드 목록에 없는 낱말·모호한 말·한국어 지시를 주면 그 부분은 받지 않는다', async ({ page }) => {
  const bad = JSON.parse(JSON.stringify(AI_PLAN));
  bad.speakers[0].register = 'super deep';                                  // 가이드 음역 목록에 없음
  bad.lines[0].delivery = 'pleasant, slow, with a smile';                    // 모호한 말
  bad.lines[1].delivery = '차분하게, 천천히, 또박또박';                          // 영어가 아님
  bad.lines[2].delivery = 'confident, brisk';
  bad.lines[4].delivery = '차분하게 날짜를 짚으며, unhurried, emphasis on the date';     // 구절이 한국어로 시작 → 받지 않는다
  bad.lines[5].delivery = 'delighted surprise, slightly brisk, stress on 확정';          // 강조할 대사 낱말은 한국어로 짚어도 된다                                // 둘뿐
  bad.scene = '밝은 사무실';
  bad.speakers[1].pace = 'unhurried, nice and easy';                         // 빠르기 뒤에 모호한 말 → 그 화자는 받지 않는다
  delete bad.lines[3].i;                                                     // 번호 없는 줄은 버린다 (0번에 쓰지 않는다)
  await setup(page, { aiAnswer: bad });
  await page.click('#hfList button:has-text("🎙 목소리 변경")');
  const box = page.locator('.vc-box');
  await expect(box.locator('.vc-note').first()).toContainText('일부만 들어왔어요 (목소리 0/2명 · 연기 2/7줄)');
  await expect(box.locator('.vc-sp select').nth(0)).toHaveValue('m40');
  await expect(box.locator('.vc-sp select').nth(1)).toHaveValue('f20b');
  const prompt = await box.locator('.vc-prompt').inputValue();
  expect(prompt).not.toMatch(/pleasant|super deep|차분하게|밝은 사무실|nice and easy|a soft gasp/);
  expect(prompt).toContain('[Background] The natural ambience of the scene');
  expect(prompt).toContain('(delighted surprise, slightly brisk, stress on 확정): "네? 계약 확정이요?"');
  expect(prompt.split('\n')[0]).toContain('Natural conversational acting between real people in the scene, not a read-aloud narration');
  await expect(box.locator('.vc-check li.bad')).toHaveText(/연기 지시가 셋 이상/);
});

test('프롬프트를 고쳐 점검표를 어기면 ⚠ 가 뜨고 견적·만들기를 누를 수 없다. 견적 뒤에 고치면 견적을 다시 받아야 한다', async ({ page }) => {
  const st = await setup(page);
  await page.click('#hfList button:has-text("🎙 목소리 변경")');
  const box = page.locator('.vc-box');
  const area = box.locator('.vc-prompt');
  await box.locator('button:has-text("견적 보기")').click();
  await expect(box.locator('button:has-text("이대로 만들기")')).toBeEnabled();
  const good = await area.inputValue();
  await area.fill(good.replace(/\n[^\n]*\[Ending\][^\n]*$/, ''));
  await expect(box.locator('.vc-check li.bad', { hasText: '[Ending]' })).toHaveCount(1);
  await expect(box.locator('button:has-text("견적 보기")')).toBeDisabled();
  await expect(box.locator('button:has-text("이대로 만들기")')).toBeDisabled();
  await area.fill(good.replace('"사월 둘째 주로', '"4월 둘째 주로'));
  await expect(box.locator('.vc-check li.bad')).toHaveText(/숫자/);
  await box.locator('button:has-text("처음 프롬프트로")').click();
  await expect(box.locator('.vc-check li.bad')).toHaveCount(0);
  await expect(box.locator('button:has-text("이대로 만들기")')).toBeDisabled();   // 고친 적이 있으면 견적을 다시 받는다
  await box.locator('button:has-text("견적 보기")').click();
  await expect(box.locator('button:has-text("이대로 만들기")')).toBeEnabled();
  expect(st.costs).toHaveLength(2);
  expect(st.generates).toHaveLength(0);
});

test('목소리를 바꾸면 [Speakers] 설명이 그 목소리로 바뀐다', async ({ page }) => {
  await setup(page);
  await page.click('#hfList button:has-text("🎙 목소리 변경")');
  const box = page.locator('.vc-box');
  await box.locator('.vc-sp select').nth(1).selectOption('f60');
  await expect(box.locator('.vc-prompt')).toHaveValue(/女职员: the on-screen 女职员 \([^)]*\)\. Elderly female voice/);
  await box.locator('.vc-sp select').nth(1).selectOption('ai');              // AI 기획으로 되돌린다
  await expect(box.locator('.vc-prompt')).toHaveValue(/女职员: the on-screen 女职员 \([^)]*\)\. Young adult female voice, mid-to-high pitched, smooth/);
});

test('목소리 변경본 카드: 표시가 붙고, 누르면 원본 화면 + 새 목소리 영상을 받아 재생한다. 「다른 목소리로」는 원본으로 연다', async ({ page }) => {
  const st = await setup(page, { items: [voiceItem(), video(SRC)] });
  const card = page.locator(`#hfList .hf-card[data-id="${VOICE}"]`);
  await expect(card.locator('.hf-model-badge')).toHaveText('🎙 목소리 변경본');
  await card.locator('button:has-text("목소리 입힌 영상 불러오기")').click();
  await expect(card.locator('video')).toHaveAttribute('src', /^blob:/);
  expect(st.videos).toBe(1);
  await card.locator('button:has-text("다른 목소리로")').click();
  await expect(page.locator('.vc-box .vc-sp')).toHaveCount(2);
  expect(st.calls.filter(c => c.path === '/voice/source')).toHaveLength(1);
});

test('숫자 읽기와 목소리 어림 (화면 없이)', async ({ page }) => {
  await setup(page);
  const out = await page.evaluate(() => {
    const t = window.SeedanceVoice._test;
    return {
      a: t.koreanNumbers('콕콕상담은 12분에 9,600원이야.'),
      b: t.koreanNumbers('3시에 2명이 1886년에'),
      c: t.koreanNumbers('3월엔 1번째'),
      d: t.koreanNumbers('1, 2, 3 시작! 13시에 10000000000000000원'),
      g: [t.guessVoice('二十多岁韩国女性'), t.guessVoice('韩国男性，40 多岁'), t.guessVoice('六十多岁的韩国男性'), t.guessVoice('小学生女孩')],
    };
  });
  expect(out.a).toBe('콕콕상담은 십이 분에 구천육백 원이야.');
  expect(out.b).toBe('세 시에 두 명이 천팔백팔십육 년에');
  expect(out.c).toBe('삼월엔 첫 번째');
  expect(out.d).toBe('일, 이, 삼 시작! 십삼 시에 10000000000000000원');
  expect(out.g).toEqual(['f20b', 'm40', 'm60', 'girl']);
});
