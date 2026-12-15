import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMaker, blockNetwork, passGate, collectErrors, writeVariant, MAKER_FILE } from './helpers.js';

/*
 * 영상 도구 먼저 고르기 (tool-first) — .omc/plans/tool-first-prompt.md
 * 시작할 때 도구(Seedance 2.5 · MAGI-2 · Happy Wan)를 고르고, 그 도구 형식으로 프롬프트를 쓴다.
 * 실제 도우미·Higgsfield·DeepSeek 는 부르지 않는다 (가짜 응답) — 생성 크레딧을 쓰지 않는다
 */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';

async function openWebMaker(page, beforeLoad = null) {
  await blockNetwork(page);
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }); });
  await page.addInitScript(() => { sessionStorage.setItem('seedanceHfSetupLater', '1'); window.SeedanceHelperGateOff = true; });
  if (beforeLoad) await beforeLoad();
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}
async function fakeHelper(page, { version = 8 } = {}) {
  const sent = { generate: null, costs: [] };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const paired = req.headers()['x-helper-token'] === CODE;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (path === '/pair-confirm') return ok({ code: CODE });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"x"}' });
    if (path === '/account') return ok({ signedIn: true, plan: 'team', credits: 500, usedToday: 1, dailyLimit: 30, account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true });
    if (path === '/list') return ok({ items: [] });
    if (path === '/cost') { const q = Object.fromEntries(new URL(req.url()).searchParams); sent.costs.push(q); return ok({ credits: 10 }); }
    if (path === '/generate') { sent.generate = { body: JSON.parse(req.postData() || '{}') }; return ok({ id: 'job-1', status: 'queued' }); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
async function pair(page) {
  await page.click('#aiTabResults');
  await page.click('summary:has-text("코드로 연결하기")');
  await page.fill('#hfPairInput', CODE.toLowerCase());
  await page.click('#hfPairBtn');
  await expect(page.locator('#hfHelper')).toContainText('연결됨');
  await page.click('#aiTabChat');
}
const pickTool = (page, id) => page.click(`#toolPicker .tp-btn[data-tool="${id}"]`);
async function useDrama(page, seconds) {
  await page.evaluate(sec => {
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama');
    applySelection({ axes: pr.basic });
    if (sec) setMakerDurationSeconds(sec, toolMax());
  }, seconds || 0);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
}

/* ---------- 1단계: 도구 상태 · 고르기 · 길이 · 만들기 창 기본값 ---------- */

test('처음 열면 헤더에 도구 세 개가 있고 Seedance 2.5가 골라져 있다 · 고른 값은 새로고침 뒤에도 남는다', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  await expect(page.locator('#toolPicker .tp-btn')).toHaveCount(3);
  await expect(page.locator('#toolPicker .tp-btn b')).toHaveText(['Seedance 2.5', 'MAGI-2', 'Happy Wan']);
  await expect(page.locator('#toolPicker .tp-btn[data-tool="seedance_2_5"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
  await pickTool(page, 'happy_wan');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('seedance.videoTool.v1'))).toBe('happy_wan');
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

test('VIDEO_TOOLS 와 결과 탭의 VIDEO_MODELS 는 id · 한 번에 만드는 길이가 같다', async ({ page }) => {
  await openMaker(page);
  const tools = await page.evaluate(() => VIDEO_TOOLS.map(t => `${t.id}:${t.max}`));
  /* VIDEO_MODELS 는 결과 탭 스크립트 안에 있어 밖에서 안 보인다 — 파일 글에서 읽는다 */
  const html = readFileSync(MAKER_FILE, 'utf8');
  const block = html.slice(html.indexOf('const VIDEO_MODELS = ['), html.indexOf('];', html.indexOf('const VIDEO_MODELS = [')));
  const models = Array.from(block.matchAll(/\{ id: '([a-z0-9_]+)'[^\n]*?max: (\d+)/g)).map(m => `${m[1]}:${m[2]}`);
  expect(models.length).toBe(3);
  expect(tools).toEqual(models);
});

test('길이 상한은 고른 도구를 따른다: Seedance 직접 입력 30초까지 · Happy Wan 45초까지, 편 나누기도 도구 한계로', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const box = document.createElement('input');
    const typed = value => { box.value = String(value); onCustomDurationInput(box, true); return customDurationSeconds; };
    const seedance = { custom: typed(42), p40: planVideoParts({ total: 40 }).map(p => p.seconds), p30: planVideoParts({ total: 30 }).map(p => p.seconds) };
    setMakerTool('happy_wan', { source: 'picker' });
    const wan = { custom: typed(42), over: typed(50), p40: planVideoParts({ total: 40 }).map(p => p.seconds), p60: planVideoParts({ total: 60 }).map(p => p.seconds) };
    return { seedance, wan };
  });
  expect(r.seedance).toEqual({ custom: 30, p40: [30, 10], p30: [30] });
  expect(r.wan).toEqual({ custom: 42, over: 45, p40: [40], p60: [30, 30] });
});

test('Happy Wan 40초에서 Seedance를 고르면 먼저 묻고, 답하기 전에는 도구·길이가 그대로 · 「30초로 줄이기」면 30초', async ({ page }) => {
  await openMaker(page);
  await pickTool(page, 'happy_wan');
  await page.evaluate(() => setMakerDurationSeconds(40, toolMax()));
  expect(await page.evaluate(() => currentDurationPlan().seconds)).toBe(40);
  await pickTool(page, 'seedance_2_5');
  const ask = page.locator('#toolAsk');
  await expect(ask).toContainText('Seedance 2.5는 한 번에 30초까지예요 (지금 40초)');
  expect(await page.evaluate(() => [getMakerTool(), currentDurationPlan().seconds])).toEqual(['happy_wan', 40]);
  /* 「도구 그대로 두기」면 아무것도 바뀌지 않는다 */
  await ask.locator('button', { hasText: '도구 그대로 두기' }).click();
  expect(await page.evaluate(() => [getMakerTool(), currentDurationPlan().seconds])).toEqual(['happy_wan', 40]);
  await pickTool(page, 'seedance_2_5');
  await page.locator('#toolAsk button', { hasText: '30초로 줄이기' }).click();
  expect(await page.evaluate(() => [getMakerTool(), currentDurationPlan().seconds])).toEqual(['seedance_2_5', 30]);
});

test('만들기 창은 고른 도구를 기본 모델로 연다 (세 도구 각각) · Happy Wan 40초는 40초 그대로', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  for (const id of ['seedance_2_5', 'magi_2', 'happy_wan']) {
    await page.evaluate(tool => setMakerTool(tool, { source: 'picker' }), id);
    await page.click('#hfMakeBtn');
    await expect(page.locator(`input[name="hfModel"][value="${id}"]`)).toBeChecked();
    await page.click('#hfCancel');
  }
  /* Happy Wan + 40초 → 창도 40초 · Happy Wan, 31~45초 보기가 보인다 */
  await page.evaluate(() => setMakerDurationSeconds(40, toolMax()));
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfDur')).toHaveValue('40');
  await expect(page.locator('#hfDur option[value="45"]')).not.toHaveAttribute('disabled', '');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body).toMatchObject({ model: 'happy_wan', duration: 40 });
});

test('도우미 옛 판(Happy Wan 모름)에서 Happy Wan을 고르면 칸에 안내가 뜨고, 만들기 창은 쓸 수 있는 모델로 연다', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page, { version: 7 }); });
  await pair(page);
  await useDrama(page);
  await pickTool(page, 'happy_wan');
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"] small')).toHaveText('PC 도우미 새 판이 있어야 만들 수 있어요');
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');   // 고르는 것은 막지 않는다 (복사해서 다른 곳에 쓸 수 있다)
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeDisabled();
});

test('노래 영상 기획을 시작하면 도구가 Happy Wan이 되고 알림이 뜬다 · 그 곡에서 Seedance로 바꾸면 다시 열어도 Seedance · 자유대화는 전역 값', async ({ page }) => {
  await openMaker(page);
  await page.click('#aiTabMusic');
  const open = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:mv-request', { detail: { id: 'song-t1', title: '노을 산책', url: '', seconds: 60, lyrics: '[Verse]\n노을 진 거리', style: 'ballad' } })));
  await open();
  await page.waitForFunction(() => getMakerTool() === 'happy_wan');
  await expect(page.locator('#toastMsg')).toContainText('노래 영상은 Happy Wan으로 시작해요');
  expect(await page.evaluate(() => localStorage.getItem('seedance.videoTool.v1'))).toBeNull();   // 전역 값은 건드리지 않는다
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker' }));
  await page.click('#mvBack');
  await page.click('#aiTabChat');
  await page.waitForFunction(() => getMakerTool() === 'seedance_2_5');
  await page.click('#aiTabMusic');
  await open();
  await page.waitForFunction(() => window.SeedanceChatIsMV && window.SeedanceChatIsMV());
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
});

test('격리: 도구 고르기 스크립트가 고장 나도 프롬프트가 그려지고 메이커는 저장된 도구로 동작한다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'picker-broken', html => html.replace("if (typeof VIDEO_TOOLS === 'undefined' || typeof setMakerTool !== 'function') return;", "throw new Error('고르기 고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await expect(page.locator('#toolPicker .tp-btn')).toHaveCount(0);
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  expect(await page.evaluate(() => lastPromptCn)).toContain('【任务类型】');
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
});

/* ---------- 2단계: 📘 공식 가이드 창 ---------- */

test('공식 가이드: Happy Wan 공식 주소 둘이 정확하고 새 창(noopener)으로 · 확인한 날과 「번역본이 아닙니다」 · 창 글자 수 3,000자 이하', async ({ page }) => {
  await openMaker(page);
  await page.click('#toolGuideBtn');
  const dlg = page.locator('#toolGuide');
  await expect(dlg).toBeVisible();
  await dlg.locator('.tg-tab[data-tool="happy_wan"]').click();
  const links = dlg.locator('.tg-body a');
  const hrefs = await links.evaluateAll(as => as.map(a => [a.getAttribute('href'), a.target, a.rel]));
  expect(hrefs.slice(0, 2).map(h => h[0])).toEqual([
    'https://help.aliyun.com/zh/model-studio/happywan-video-generation-prompt-guide',
    'https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-prompt-guide'
  ]);
  for (const [, target, rel] of hrefs) { expect(target).toBe('_blank'); expect(rel).toContain('noopener'); }
  await expect(dlg).toContainText('2026-12-12');
  await expect(dlg).toContainText('번역본이 아닙니다');
  /* 세 칸 모두 합쳐도 상한 이하 (공식 예시·표를 옮기지 않는다) */
  let total = 0;
  for (const id of ['seedance_2_5', 'magi_2', 'happy_wan']) { await dlg.locator(`.tg-tab[data-tool="${id}"]`).click(); total += (await dlg.innerText()).length; }
  expect(total).toBeLessThanOrEqual(3000);
  /* Seedance 칸은 링크 없이 요약만 (사용자 결정) */
  await dlg.locator('.tg-tab[data-tool="seedance_2_5"]').click();
  await expect(dlg.locator('.tg-body a')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  /* 바깥을 눌러도 닫힌다 */
  await page.click('#toolGuideBtn');
  await page.mouse.click(5, 5);
  await expect(page.locator('#toolGuide')).toHaveCount(0);
});

test('공식 가이드: Happy Wan을 고른 채 열면 Happy Wan 칸이 먼저 · 도구 칸을 다시 그려도 단추가 남는다', async ({ page }) => {
  await openMaker(page);
  await pickTool(page, 'happy_wan');
  await expect(page.locator('#toolGuideBtn')).toHaveCount(1);
  await page.click('#toolGuideBtn');
  await expect(page.locator('#toolGuide .tg-tab').first()).toHaveAttribute('data-tool', 'happy_wan');
  await expect(page.locator('#toolGuide .tg-tab[data-tool="happy_wan"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#toolGuide')).toContainText('（韩语）');
});

test('격리: 공식 가이드 스크립트가 고장 나도 도구 고르기와 메이커는 동작한다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'guide-broken', html => html.replace('const GUIDE_INFO = Object.freeze({', "throw new Error('가이드 고장 시험'); const GUIDE_INFO = Object.freeze({"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await expect(page.locator('#toolGuideBtn')).toHaveCount(0);
  await pickTool(page, 'happy_wan');
  expect(await page.evaluate(() => getMakerTool())).toBe('happy_wan');
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  expect(await page.evaluate(() => lastPromptCn.length)).toBeGreaterThan(100);
});

/* ---------- 3단계: 재료 목록 + Happy Wan 쓰기 조각 ---------- */

/* 스냅샷의 「콘텐츠·타임라인·23초」 사례 (prompt-snapshot.spec.js 와 같은 값) — 두 사람이 한국어로 말한다 */
async function fillSaju(page) {
  await page.evaluate(() => {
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
  });
}
const writeAs = (page, tool) => page.evaluate(id => { setMakerTool(id, { source: 'picker' }); renderPrompt(); return { text: lastPromptCn, tool: lastPromptTool, seedance: buildPrompt() }; }, tool);

test('MAGI-2 글은 모든 프리셋에서 Seedance 글과 한 글자도 같다', async ({ page }) => {
  await openMaker(page);
  const diffs = await page.evaluate(() => BUILTIN_PRESETS.flatMap(p => ['basic', 'full'].filter(m => p[m]).map(m => {
    applySelection(Object.assign({ axes: p[m] }, p.params ? { params: p.params } : {}));
    setMakerTool('seedance_2_5', { source: 'picker' }); renderPrompt(); const a = lastPromptCn;
    setMakerTool('magi_2', { source: 'picker' }); renderPrompt(); const b = lastPromptCn;
    return a === b && a === buildPrompt() ? null : `${p.id}-${m}`;
  })).filter(Boolean));
  expect(diffs).toEqual([]);
});

test('Happy Wan 글: 공식 고급 공식 차례 · 시간 붙은 컷 머리 · 컷 수가 Seedance와 같다 · Seedance 칸 이름은 없다', async ({ page }) => {
  await openMaker(page);
  await fillSaju(page);
  const r = await writeAs(page, 'happy_wan');
  expect(r.tool).toBe('happy_wan');
  for (const head of ['【概述】', '【全局设定】', '【分镜】']) expect(r.text).toContain(head);
  for (const head of ['【任务类型】', '【负向控制】', '【生成目标】', '【声音】']) expect(r.text).not.toContain(head);
  expect(r.text).toMatch(/镜头 1（0:00–0:0\d）：/);
  expect((r.text.match(/^镜头 \d+/gm) || []).length).toBe((r.seedance.match(/^镜头 \d+/gm) || []).length);
  await expect(page.locator('#formatChip')).toHaveText('✍️ Happy Wan 형식');
});

test('Happy Wan 대사: 한국어는 글자 그대로 「」 안 · 줄마다 （韩语） · 한글 든 { } 없음 · 효과음 {手机铃声} · 내레이션은 旁白（画外音', async ({ page }) => {
  await openMaker(page);
  await fillSaju(page);
  const { text } = await writeAs(page, 'happy_wan');
  const line = text.split('\n').find(l => l.includes('이 결혼 절대 허락 못한다!'));
  expect(line).toContain('「이 결혼 절대 허락 못한다!」');
  expect(line).toContain('（韩语）');
  expect(text).not.toMatch(/\{[^}]*[가-힣][^}]*\}/);
  expect(text).toContain('{手机铃声}');
  expect(text).not.toContain('<手机铃声>');
  const vo = text.split('\n').find(l => l.includes('두 분 궁합은 천생연분입니다!'));
  expect(vo).toContain('旁白（画外音，韩语');
  expect(vo).not.toContain('口型');
});

test('Happy Wan 대사 언어: 영어는 （英语）, 중국어는 언어 표시 없음 · 말투·빠르기를 안 고르면 ［］·첫머리 선언이 없고 고르면 둘 다 있다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const setup = (lang, extra) => {
      applySelection({ axes: Object.assign({ task: ['t2v'], duration: ['10s'], lang: [lang] }, extra || {}) });
      const rows = document.querySelectorAll('#timelineWrap .tl-row');
      rows[0].querySelector('.tl-scene').value = '女孩看着镜头';
      rows[0].querySelector('.tl-dialog').value = lang === 'zh' ? '你好啊' : 'Hello there';
      setMakerTool('happy_wan', { source: 'picker' });
      renderPrompt();
      return lastPromptCn;
    };
    const voiceKey = AXES.find(a => a.id === 'voice').options[0].k;
    const speedKey = AXES.find(a => a.id === 'speaker').options.find(o => /语速/.test(o.value)).k;
    return { en: setup('en'), zh: setup('zh'), plain: setup('ko'), directed: setup('ko', { voice: [voiceKey], speaker: [speedKey] }) };
  });
  expect(r.en).toContain('（英语）');
  expect(r.zh).toContain('「你好啊」');
  expect(r.zh).not.toMatch(/（[^）]*语）：/);
  expect(r.plain).not.toContain('［');
  expect(r.plain).not.toContain('表演提示');
  expect(r.directed).toMatch(/［[^］]*；说］：「/);
  expect(r.directed.startsWith('［］内为表演提示，只朗读「」内的台词。')).toBe(true);
});

test('Happy Wan: 축을 최소로(작업·길이만) 고르면 늘 붙는 문장(不要·口型·字幕)이 하나도 없다', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    applySelection({ axes: { task: ['t2v'], duration: ['10s'] } });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  });
  for (const word of ['不要', '口型', '字幕']) expect(text).not.toContain(word);
});

test('Happy Wan 노래 편: @音频1 · 가사 시간 목록 · 얼굴·입·립싱크 금지 문구 없음', async ({ page }) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    applySelection({ axes: { task: ['t2v'], duration: ['30s'], lang: ['none'] } });
    setMakerSongPart({ seconds: 30, from: 12, to: 42, lyrics: ['노을 진 거리', '', '너를 기다려'], part: 1, parts: 2 });
    setMakerPartInfo({ part: 1, parts: 2 });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  });
  expect(text).toContain('@音频1：这首歌在本段的30秒（整首歌的第12秒到第42秒）');
  expect(text).toContain('背景音乐就是@音频1这首歌');
  expect(text).toMatch(/\[0-\d+秒\] 노을 진 거리/);
  expect(text).toContain('本段是全片2段中的第1段');
  for (const ban of ['不唱歌', '不对口型', '不开口说话', '面部特写', '不张嘴', '【禁止】']) expect(text).not.toContain(ban);
});

test('Happy Wan: 사진 참조는 처음부터 @图片1 로 쓰고, 보낼 때 바꾸는 adaptPrompt 는 그 글을 건드리지 않는다', async ({ page }, testInfo) => {
  await openMaker(page);
  const text = await page.evaluate(() => {
    applySelection({ axes: { task: ['r2v'], duration: ['10s'], refmat: [AXES.find(a => a.id === 'refmat').options.find(o => /^图N/.test(o.value)).k] } });
    const box = document.getElementById('ci_refcount'); if (box) box.value = '2';
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  });
  expect(text).toContain('@图片1');
  expect(text).not.toMatch(/图(?!片)\s*\d/);
  /* adaptPrompt 는 결과 탭 안에 있어 밖에서 안 보인다 — 같은 정규식을 파일에서 꺼내 시험한다 */
  const html = readFileSync(MAKER_FILE, 'utf8');
  const body = /if \(m\.typedRefs\) out = out(\.replace\([^\n]+\));/.exec(html)[1];
  const adapt = new Function('out', `return out${body};`);
  expect(adapt(text)).toBe(text);
});

test('Happy Wan: 글이 25,000자를 넘으면 붉은 경고가 뜨고 만들기 창에서 Happy Wan으로 만들 수 없다', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.evaluate(() => {
    setMakerTool('happy_wan', { source: 'picker' });
    document.getElementById('ci_subject').value = '很长的主体描述'.repeat(4000);
    renderPrompt();
  });
  expect(await page.evaluate(() => lastPromptCn.length)).toBeGreaterThan(25000);
  await expect(page.locator('#formatMemo .fm-red')).toContainText('25,000자까지');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfGo')).toBeDisabled();
  await expect(page.locator('#hfWarn')).toContainText('25,000자');
  expect(sent.generate).toBeNull();
});

test('Happy Wan: 영상 편집·연장 작업은 안내 문구와 함께 Seedance 글을 보인다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    applySelection({ axes: { task: ['edit'] } });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return { text: lastPromptCn, tool: lastPromptTool, seedance: buildPrompt() };
  });
  expect(r.text).toBe(r.seedance);
  expect(r.tool).toBe('seedance_2_5');
  await expect(page.locator('#formatWarn')).toBeVisible();
  await expect(page.locator('#formatWarn')).toContainText('아직 Happy Wan 형식으로 못 써요');
});

test('격리: Happy Wan 쓰기 조각이 고장 나면 Seedance 글 + 경고 띠, lastPromptTool 은 seedance_2_5 · 나머지 메이커는 동작', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'writer-broken', html => html.replace("if (!f) throw new Error('빌더 재료가 없습니다');", "throw new Error('쓰기 고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const r = await page.evaluate(() => {
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return { text: lastPromptCn, tool: lastPromptTool, seedance: buildPrompt() };
  });
  expect(r.text).toBe(r.seedance);
  expect(r.tool).toBe('seedance_2_5');
  await expect(page.locator('#formatWarn')).toContainText('Happy Wan 형식 쓰기에 문제가 생겨 Seedance 형식으로 보여요');
  await expect(page.locator('#formatChip')).toContainText('Seedance 형식');
});

test('Happy Wan: 한국어 보기에서 【개요】【전체 설정】【샷】이 보이고, 채우지 않은 자리 경고도 그 글에서 뜬다', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => { applySelection({ axes: { task: ['t2v'], duration: ['10s'] } }); setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); });
  expect(await page.evaluate(() => lastPromptCn)).toContain('<主体>');
  await expect(page.locator('#placeholderWarn')).toContainText('주체');
  const ko = await page.evaluate(() => { document.getElementById('ci_scene').value = '白天的客厅'; renderPrompt(); return translateToKorean(lastPromptCn); });
  expect(ko).toContain('장소: 白天的客厅');
  for (const head of ['【개요】', '【전체 설정】', '【샷】']) expect(ko).toContain(head);
});

test('Happy Wan 뜻풀이: AI 로 대사를 한 번에 옮겨 （意为：…）를 붙이고, AI 가 실패하면 뜻풀이 없이 쓰고 빠졌다고 알린다', async ({ page }) => {
  await openMaker(page);
  let calls = 0, fail = false;
  await page.route('https://api.deepseek.com/**', route => {
    calls++;
    const body = JSON.parse(route.request().postData() || '{}');
    const lines = JSON.parse(body.messages.at(-1).content);
    if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"boom"}}' });
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: lines.map((l, i) => `意思${i + 1}`) }) } }] }) });
  });
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 10; document.getElementById('aiApiKey').value = 'sk-test-live-0000'; });
  await fillSaju(page);
  await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); });
  await page.waitForFunction(() => lastPromptCn.includes('（意为：'));
  expect(calls).toBe(1);   // 두 줄을 한 번에
  const text = await page.evaluate(() => lastPromptCn);
  expect(text).toContain('「이 결혼 절대 허락 못한다!」（意为：意思1）');
  expect(text).toContain('「두 분 궁합은 천생연분입니다!」（意为：意思2）');
  /* 실패: 새 대사는 뜻풀이 없이 쓰고, 프롬프트 칸에 빠졌다고 보인다 */
  fail = true;
  await page.evaluate(() => { document.querySelector('#timelineWrap .tl-row .tl-dialog').value = '새 대사예요'; renderPrompt(); });
  await expect(page.locator('#formatMemo')).toContainText('뜻풀이（意为）가 빠졌어요');
  const after = await page.evaluate(() => lastPromptCn);
  expect(after).toContain('「새 대사예요」');
  expect(after).not.toContain('「새 대사예요」（意为');
});

test('Happy Wan 대사 양: 영어 대사가 컷 길이(1초 5단어)보다 많으면 알림만 하고 글은 그대로', async ({ page }) => {
  await openMaker(page);
  const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty';
  const text = await page.evaluate(line => {
    applySelection({ axes: { task: ['t2v'], duration: ['10s'], lang: ['en'] } });
    document.querySelector('#timelineWrap .tl-row .tl-dialog').value = line;
    setMakerTool('happy_wan', { source: 'picker' }); renderPrompt();
    return lastPromptCn;
  }, long);
  expect(text).toContain(`「${long}」`);
  await expect(page.locator('#formatMemo')).toContainText('대사가 컷 길이에 비해 많아요 (1번 컷)');
});

/* ---------- 4단계: 만들기 창 「다시 쓸까요?」 · 편 다시 쓰기 · 예전 저장본 · 기록 ---------- */
const pickModel = (page, id) => page.click(`.hf-model:has(input[value="${id}"])`);
/* 대화에서 마무리한 편 두 개(10초씩)가 저장된 상태로 연다 — 구성 AI 없이, 편마다 메이커에 다시 띄울 구성(value)을 저장본에 직접 넣는다.
   tool 이 없으면 도구 표시 없는 예전 편. 「📄 1편 보기」로 메이커에 1편을 띄운다 */
function savedChatParts(tool) {
  const value = n => ({ axes: { task: ['t2v'], duration: ['10s'], lang: ['ko'], audio: ['amb'] }, content: { subject: '撑伞的女孩', event: '女孩在雨中等人' },
    timeline: [{ scene: `女孩镜头${n}-1`, dialog: `${n}편 첫 대사예요` }, { scene: `女孩镜头${n}-2`, dialog: '' }, { scene: `女孩镜头${n}-3`, dialog: '' }] });
  return { v: 1, at: Date.now(), finalized: true, messages: [{ role: 'assistant', text: '2편의 프롬프트를 모두 만들었습니다.', applied: '', suggestions: ['📄 1편 보기', '📄 2편 보기'], images: [] }],
    plan: null, overrides: [], song: null, shownPart: 0, review: null,
    parts: [1, 2].map(n => Object.assign({ n, start: (n - 1) * 10, seconds: 10, prompt: `【任务类型】文生视频\n${n}편 Seedance 글`, value: value(n), song: null, ratio: '9:16', batch: 'b-test' }, tool ? { tool } : {})) };
}
async function seedChatParts(page) {
  await page.click('#aiTabChat');
  await page.locator('#aiChatSuggest .ai-chip', { hasText: '📄 1편 보기' }).click();
  await page.waitForFunction(() => !!window.SeedanceVideoPlan());
}
const partsInit = page => page.addInitScript(data => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('seedanceChatSession', JSON.stringify(data)); sessionStorage.setItem('seeded', '1'); } }, savedChatParts('seedance_2_5'));
const partsNow = page => page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => [p.tool, p.prompt]));

test('만들기 창: Seedance로 쓴 글에 Happy Wan을 고르면 「다시 쓸까요?」가 뜨고 답 전엔 만들기가 막힌다 · 「그대로 보내기」는 원래 글 그대로', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  const seedance = await page.evaluate(() => lastPromptCn);
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toBeHidden();
  await pickModel(page, 'happy_wan');
  await expect(page.locator('#hfRetool')).toContainText('이 프롬프트는 Seedance 2.5 형식으로 쓰였어요. Happy Wan 형식으로 다시 쓸까요?');
  await expect(page.locator('#hfGo')).toBeDisabled();
  /* 원래 도구로 되돌리면 상자가 사라지고 다시 만들 수 있다 */
  await pickModel(page, 'seedance_2_5');
  await expect(page.locator('#hfRetool')).toBeHidden();
  await expect(page.locator('#hfGo')).toBeEnabled();
  await pickModel(page, 'happy_wan');
  await page.click('#hfRetool button:has-text("그대로 보내기")');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.model).toBe('happy_wan');
  expect(sent.generate.body.prompt).toBe(seedance.replace(/图(?!片)\s*(\d+)/g, '图片$1'));   // 图N→图片N 만 다르다 (예전부터 정해진 동작)
  expect(await page.evaluate(() => getMakerTool())).toBe('seedance_2_5');
});

test('만들기 창: 「✍️ 다시 쓰기」면 Happy Wan 형식(【分镜】)으로 보내고 헤더 도구도 Happy Wan이 된다', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.click('#hfMakeBtn');
  await pickModel(page, 'happy_wan');
  await page.click('#hfRetool button:has-text("다시 쓰기")');
  await expect(page.locator('#hfRetool')).toContainText('Happy Wan 형식으로 다시 썼어요');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate.body.prompt).toContain('【分镜】');
  expect(sent.generate.body.prompt).not.toContain('【任务类型】');
  expect(await page.evaluate(() => [getMakerTool(), lastPromptTool])).toEqual(['happy_wan', 'happy_wan']);
  await expect(page.locator('#toolPicker .tp-btn[data-tool="happy_wan"]')).toHaveAttribute('aria-checked', 'true');
});

test('만들기 창: Seedance ↔ MAGI-2는 같은 형식이라 묻지 않는다 (한 줄 안내만)', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.click('#hfMakeBtn');
  await pickModel(page, 'magi_2');
  await expect(page.locator('#hfRetool')).toContainText('같은 형식이에요');
  await expect(page.locator('#hfRetool button')).toHaveCount(0);
  await expect(page.locator('#hfGo')).toBeEnabled();
});

test('편 여러 개: 만들기 창에서 Happy Wan으로 다시 쓰면 모든 편 글이 Happy Wan 형식, 편마다 tool 기록, 편 목록을 새로 그린다', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); await partsInit(page); });
  await pair(page);
  await seedChatParts(page);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  expect((await partsNow(page)).map(([tool, prompt]) => [tool, prompt.includes('【任务类型】')])).toEqual([['seedance_2_5', true], ['seedance_2_5', true]]);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfPartsList .hf-part')).toHaveCount(2);
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await pickModel(page, 'happy_wan');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfRetool button:has-text("다시 쓰기")');
  const parts = (await partsNow(page)).map(([tool, prompt], i) => [tool, prompt.includes('【分镜】'), prompt.includes(`${i + 1}편 첫 대사예요`)]);
  expect(parts).toEqual([['happy_wan', true, true], ['happy_wan', true, true]]);
  /* 저장본에도 남는다 (새로 고쳐도 Happy Wan 편) */
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')).parts.map(p => p.tool))).toEqual(['happy_wan', 'happy_wan']);
  await expect(page.locator('#hfPartsList .hf-part')).toHaveCount(2);
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toContainText('다시 썼어요');
  await expect(page.locator('#hfGo')).toBeEnabled();
});

test('도구 표시 없는 예전 노래 영상 편: 모델은 Happy Wan으로 열리고 상자는 제안만 — 글은 안 바뀌고 만들기도 막지 않는다', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  const old = [{ n: 1, start: 0, seconds: 30, ratio: '9:16', songFrom: 12, prompt: '【生成目标】1편\n镜头 1(0-5秒)：女孩。' }, { n: 2, start: 30, seconds: 15, ratio: '9:16', songFrom: 42, prompt: '【生成目标】2편\n镜头 1(0-5秒)：女孩。' }];
  await page.evaluate(list => {
    window.SeedanceVideoPlan = () => ({ mv: true, total: 45, song: { title: '노을 산책', seconds: 60 }, songStart: 12, parts: list });
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic });
  }, old);
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#hfRetool')).toContainText('도구 표시가 없는 예전 글이에요');
  await expect(page.locator('#hfGo')).toBeEnabled();
  expect(await page.evaluate(() => window.SeedanceVideoPlan().parts.map(p => p.prompt))).toEqual(old.map(p => p.prompt));
});

test('헤더에서 도구를 바꾸면 마무리한 편이 있을 때 「편도 다시 쓸까요?」 · 「나중에」면 편 글 그대로 · 「다시 쓰기」면 모두 바뀐다', async ({ page }) => {
  await partsInit(page);
  await openMaker(page);
  await seedChatParts(page);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('seedanceChatSession')).parts.map(p => [p.tool, p.prompt]));
  const before = await saved();
  await pickTool(page, 'happy_wan');
  const ask = page.locator('#toolAsk');
  await expect(ask).toContainText('마무리한 편 2개도 Happy Wan 형식으로 다시 쓸까요?');
  await ask.locator('button', { hasText: '나중에' }).click();
  expect(await saved()).toEqual(before);
  /* Seedance ↔ MAGI-2 는 같은 형식이라 묻지 않는다 */
  await pickTool(page, 'magi_2');
  await expect(page.locator('#toolAsk')).toHaveCount(0);
  await pickTool(page, 'happy_wan');
  await page.locator('#toolAsk button', { hasText: '다시 쓰기' }).click();
  expect((await saved()).map(([tool, prompt]) => [tool, prompt.includes('【分镜】')])).toEqual([['happy_wan', true], ['happy_wan', true]]);
});

test('대화 기록: 만들기 이벤트에 prompt_tool 과 model 이 함께 남는다 (형식과 모델이 다른 「그대로 보내기」도 보인다)', async ({ page }) => {
  await openWebMaker(page, async () => { await fakeHelper(page); });
  await pair(page);
  await useDrama(page);
  await page.evaluate(() => { window.__events = []; window.SeedanceConvoLog = { event: (type, data) => window.__events.push([type, data]) }; });
  await page.click('#hfMakeBtn');
  await pickModel(page, 'happy_wan');
  await page.click('#hfRetool button:has-text("그대로 보내기")');
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  const made = await page.evaluate(() => window.__events.find(e => e[0] === 'video_make'));
  expect(made[1]).toMatchObject({ model: 'happy_wan', prompt_tool: 'seedance_2_5' });
});

/* ---------- 5단계: AI 기획 규칙을 도구별로 ---------- */

test('기획 규칙: Happy Wan 조각엔 45초 · Seedance 조각엔 30초와 「Happy Wan으로 바꾸면」 · 공통부에 「Seedance 2.5 프롬프트 메이커 전용」 없음', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({ wan: window.SeedancePlanningRules('happy_wan'), sd: window.SeedancePlanningRules('seedance_2_5'), magi: window.SeedancePlanningRules('magi_2') }));
  expect(r.wan).toContain('[영상 도구: Happy Wan] 한 편은 4~45초로 한 번에 만든다');
  expect(r.wan).toContain('중국어 1초 10자·영어 1초 5단어');
  expect(r.wan).not.toContain('[영상 도구: Seedance 2.5]');
  expect(r.sd).toContain('[영상 도구: Seedance 2.5] 한 편은 4~30초로 한 번에 만든다');
  expect(r.sd).toContain('영상 도구를 Happy Wan으로 바꾸면 한 번에 만들 수 있다');
  expect(r.magi).toContain('[영상 도구: MAGI-2]');
  for (const text of [r.wan, r.sd, r.magi]) {
    expect(text).not.toContain('Seedance 2.5 프롬프트 메이커 전용');
    expect(text).not.toContain('{{영상 도구}}');
  }
});

test('기획 규칙: 도구를 바꾸면 다음 요청의 시스템 프롬프트가 바뀌고, 컨텍스트에 「영상 도구:」 줄이 있다', async ({ page }) => {
  await openMaker(page);
  const sent = [];
  await page.route('https://api.deepseek.com/**', route => {
    sent.push(JSON.parse(route.request().postData() || '{}'));
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '네, 어떤 영상인가요?', suggestions: [] }) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.click('#aiTabChat');
  const say = async text => {
    const before = sent.length;
    await page.fill('#aiChatInput', text); await page.click('#aiChatSendBtn');
    await expect.poll(() => sent.length).toBeGreaterThan(before);
    await page.waitForFunction(() => !AITabs.isBusy());
  };
  await say('비 오는 날 우산 광고를 만들고 싶어');
  await pickTool(page, 'happy_wan');
  await say('40초로 해 줘');
  const sys = sent.map(body => body.messages[0].content);
  expect(sys[0]).toContain('[영상 도구: Seedance 2.5]');
  expect(sys[1]).toContain('[영상 도구: Happy Wan]');
  expect(sent[0].messages.at(-1).content).toContain('영상 도구: Seedance 2.5 (한 번에 30초까지)');
  expect(sent[1].messages.at(-1).content).toContain('영상 도구: Happy Wan (한 번에 45초까지)');
});

test('기획 규칙: 다른 탭이 쓰는 SeedancePlanningRules 는 도구를 넘기면 그 도구 조각을 준다 (안 넘기면 지금 도구)', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({ wan: window.SeedancePlanningRules('happy_wan'), now: window.SeedancePlanningRules() }));
  expect(r.wan).toContain('[영상 도구: Happy Wan]');
  expect(r.now).toContain('[영상 도구: Seedance 2.5]');
});
