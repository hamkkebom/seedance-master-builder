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
  await page.route('http://127.0.0.1:8766/**', route => route.abort());
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; window.SeedanceTestLocalAccess = () => 'prompt'; });
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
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

test('🎙 목소리 변경: 원본 프롬프트에서 화자·대사·시간을 읽어 가이드 형식으로 쓰고, 점검표 통과 → 견적 → 만들기', async ({ page }) => {
  const st = await setup(page);
  await page.click('#hfList button:has-text("🎙 목소리 변경")');
  const box = page.locator('.vc-box');
  await expect(box).toBeVisible();
  await expect(box.locator('.vc-sp')).toHaveCount(2);
  await expect(box.locator('.vc-sp').nth(0)).toContainText('组长');
  await expect(box.locator('.vc-sp select').nth(0)).toHaveValue('m40');   // 40대 남성
  await expect(box.locator('.vc-sp select').nth(1)).toHaveValue('f20b');  // 20대 여성
  const prompt = await box.locator('.vc-prompt').inputValue();
  const lines = prompt.split('\n');
  expect(lines[0]).toContain('30 seconds');
  expect(lines[0]).toMatch(/^Korean dubbing for the reference video/);     // 광고 말(commercial)은 빼고 (2026-12-15 자유 기획 D9·D11)
  expect(lines[0]).not.toContain('commercial');
  expect(lines[0]).toContain('Speak only the dialogue');
  expect(lines[0]).toContain('Do not read character names, timecodes, or instructions aloud.');
  expect(lines[1]).toBe('[Speakers]');
  expect(prompt).toContain('组长: the on-screen 组长');
  expect(prompt).toContain('Middle-aged male voice');
  expect(prompt).toContain('natural standard Seoul Korean accent');
  expect(prompt).toMatch(/^00:00–00:30 \[Background\]/m);
  expect(prompt).toMatch(/^00:00–00:0\d 组长 \(offhand, slightly brisk\): "아직도 사주 같은 거 봐\? 미신이야, 미신\."$/m);
  expect(prompt).toContain('"팀장님, 삼월엔 계약 미루세요. 문서운이 약하세요."');   // 숫자는 한글로
  expect(prompt).toContain('"사월 둘째 주로 다시 잡아뒀어요."');
  expect(prompt).toContain('组长 (tense, hurried)');
  expect(prompt).not.toContain('calm, normal pace');                        // 감정 낱말이 없는 줄에 차분을 고정으로 박지 않는다 (D9)
  expect(prompt).toContain('女职员 (normal pace): "팀장님');                  // 모르면 감정은 비우고 빠르기만
  expect(prompt).toMatch(/\[Ending\]/);
  expect(prompt).not.toMatch(/\[Music\]|\[Sound Effect\]/);                // 쓰지 않는 소리 종류는 뺀다
  await expect(box.locator('.vc-check li.bad')).toHaveCount(0);
  await expect(box.locator('.vc-check li.good')).toHaveCount(6);            // 나이대·성별·억양과 [Ending] 은 필수 점검이 아니다 (D9)
  await expect(box.locator('.vc-check li.warn')).toHaveCount(0);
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

test('프롬프트를 고쳐 점검표를 어기면 ⚠ 가 뜨고 견적·만들기를 누를 수 없다. 견적 뒤에 고치면 견적을 다시 받아야 한다', async ({ page }) => {
  const st = await setup(page);
  await page.click('#hfList button:has-text("🎙 목소리 변경")');
  const box = page.locator('.vc-box');
  const area = box.locator('.vc-prompt');
  await box.locator('button:has-text("견적 보기")').click();
  await expect(box.locator('button:has-text("이대로 만들기")')).toBeEnabled();
  const good = await area.inputValue();
  await area.fill(good.replace(/\n[^\n]*\[Ending\][^\n]*$/, ''));
  await expect(box.locator('.vc-check li', { hasText: '[Ending]' })).toHaveCount(0);   // [Ending] 은 필수가 아니다 — 대신 끝까지 빈틈없이는 지킨다
  await expect(box.locator('.vc-check li.bad', { hasText: '[Timeline]' })).toHaveCount(1);
  await expect(box.locator('button:has-text("견적 보기")')).toBeDisabled();
  await expect(box.locator('button:has-text("이대로 만들기")')).toBeDisabled();
  await area.fill(good.replace('"사월 둘째 주로', '"4월 둘째 주로'));
  await expect(box.locator('.vc-check li.bad')).toHaveCount(0);              // 한국어 대사의 숫자는 막지 않고 알린다 (D1)
  await expect(box.locator('.vc-check li.warn')).toHaveText(/숫자/);
  await expect(box.locator('button:has-text("견적 보기")')).toBeEnabled();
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

/* 2026-12-15 자유 기획 D1·D9: 언어·억양은 대사·인물을 따르고, 성별을 모르면 중립 목소리, 로봇·동물 목소리도 점검을 지난다 */
test('목소리 바꾸기: 영어 대사는 영어로(숫자는 그대로) · 사투리 인물은 그 억양 · 성별 모르면 중립 · 성별 없는 목소리도 통과', async ({ page }) => {
  await setup(page);
  const out = await page.evaluate(() => {
    const t = window.SeedanceVoice._test;
    const en = '【人物设定】\n- Tom：美国男性，30 多岁\n- Robot：一个小机器人\n【镜头 1｜0–10 秒｜中景】\nTom：“We leave at 3, okay?”\nRobot：“Beep. I am ready.”';
    const plan = t.analyse(en, 10);
    const prompt = t.buildPrompt(plan);
    const ko = t.analyse('【人物设定】\n- 철수：釜山出身的男性，40 多岁，说庆尚道方言\n【镜头 1｜0–8 秒｜中景】\n철수：“밥 뭇나? 같이 가자.”', 8);
    const robot = 'English dubbing for the reference video, 10 seconds. Speak only the dialogue, in English. Do not read character names, timecodes, or instructions aloud.\n[Speakers]\nRobot: the on-screen robot. A small metallic robot voice, buzzing, flat, slightly brisk.\n[Timeline]\n00:00–00:10 Robot (flat, slightly brisk): "Beep. I am ready."';
    return {
      first: prompt.split('\n')[0], prompt,
      voices: plan.speakers.map(sp => [sp.name, sp.voice, sp.accent]),
      koAccent: ko.speakers[0].accent, koFirst: t.buildPrompt(ko).split('\n')[0],
      robot: t.check(robot, 10).filter(r => !r.ok).map(r => r.label),
      lang: [t.langOf('안녕하세요'), t.langOf('Hello there'), t.langOf('こんにちは'), t.langOf('你好')],
      neutral: [t.guessVoice('一个人', true), t.guessVoice('一个人'), t.guessVoice('小孩', true)],
    };
  });
  expect(out.first).toMatch(/^English dubbing for the reference video, 10 seconds\. Speak only the dialogue, in English with a natural English accent\./);
  expect(out.prompt).toContain('"We leave at 3, okay?"');                     // 영어 대사의 숫자는 한글로 바꾸지 않는다
  expect(out.prompt).not.toContain('Seoul');
  expect(out.voices).toEqual([['Tom', 'm30', 'natural English accent'], ['Robot', 'adult', 'natural English accent']]);
  expect(out.koAccent).toBe('natural Gyeongsang Korean dialect');
  expect(out.koFirst).toContain('in Korean with a natural Gyeongsang Korean dialect');
  expect(out.robot).toEqual([]);                                              // 나이대·성별·억양·[Ending] 없이도 통과
  expect(out.lang).toEqual(['Korean', 'English', 'Japanese', 'Chinese']);
  expect(out.neutral).toEqual(['adult', 'f20b', 'kid']);                      // 콘티 탭(두 번째 인자 없음)은 예전 그대로
});
