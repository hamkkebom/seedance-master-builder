import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE } from './helpers.js';

/* 🎨 콘티 탭: 지금 메이커의 컷 구성으로 「콘티 한 장」을 로컬 도우미(v5)에 부탁한다.
   실제 도우미·Higgsfield는 부르지 않는다 (가짜 응답) */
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
async function fakeHelper(page, { version = 5 } = {}) {
  const sent = { board: null, cost: null, lists: 0 };
  let made = [];
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const paired = req.headers()['x-helper-token'] === CODE;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"짝맞춤 코드가 맞지 않습니다."}' });
    if (url.pathname === '/account') return ok({ signedIn: true, credits: 120, accountOk: true });
    if (url.pathname === '/list') return ok({ items: [] });
    if (url.pathname === '/storyboard/cost') { sent.cost = Object.fromEntries(url.searchParams); return ok({ credits: 2 }); }
    if (url.pathname === '/storyboard/list') {
      sent.lists++;
      // 처음엔 그리는 중, 다음 확인 때 완료
      const items = made.map(item => (item.seen++ ? { ...item, status: 'completed', image_url: 'https://cdn.example/board.png' } : item));
      return ok({ items, usedToday: made.length, dailyLimit: 40 });
    }
    if (url.pathname === '/storyboard') {
      sent.board = JSON.parse(req.postData() || '{}');
      made = [{ id: 'board-1', status: 'queued', created_at: new Date().toISOString(), aspect_ratio: sent.board.aspect_ratio, image_url: '', seen: 0 }];
      return ok({ id: 'board-1', status: 'queued' });
    }
    return route.fulfill({ status: 404, body: '{}' });
  });
  return sent;
}
// 마무리까지 끝난 4컷짜리 15초 세로 영상 프롬프트가 메이커에 있는 상태
async function seedCuts(page) {
  await page.evaluate(() => {
    const pr = BUILTIN_PRESETS.find(i => i.id === 'drama');
    const axes = Object.assign({}, pr.basic, { duration: ['15s'] });
    const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
    content.subject = '七十岁出头的韩国奶奶';
    applyAIComposition({ axes, content, timeline: [
      { scene: '她独自坐在餐桌前吃早饭', dialog: '자식들 다 키워 보내고 나니,', cam: '中景，缓慢推近', narration: false, light: '清晨冷光', sfx: '' },
      { scene: '她坐在沙发上看手机', dialog: '', cam: '中近景，向右横移', narration: false, light: '', sfx: '' },
      { scene: '她把手机放到耳边', dialog: '여보세요…', cam: '固定镜头', narration: false, light: '', sfx: '' },
      { scene: '她在窗边微笑', dialog: '', cam: '全景，缓慢拉远', narration: false, light: '', sfx: '' },
    ] });
    setMakerRatio('9:16');
  });
}

test('콘티 탭: 컷이 없으면 만들 수 없고, 컷이 있으면 칸 배치·값을 보여 준 뒤 확인을 받고 도우미에 보낸다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbGo')).toBeDisabled();
  await seedCuts(page);
  await page.click('#sbRefresh');
  await expect(page.locator('#sbPlan')).toContainText('컷');
  await expect(page.locator('#sbCost')).toContainText('2 크레딧');
  await expect(page.locator('#sbGo')).toBeEnabled();
  const cuts = await page.evaluate(() => contentInput.timeline.length);
  expect(cuts).toBeGreaterThan(1);

  // [취소]를 누르면 만들지 않는다
  page.once('dialog', dialog => dialog.dismiss());
  await page.click('#sbGo');
  expect(sent.board).toBeNull();

  page.once('dialog', dialog => { expect(dialog.message()).toContain('2 크레딧'); dialog.accept(); });
  await page.click('#sbGo');
  await expect.poll(() => sent.board && sent.board.aspect_ratio).toBeTruthy();
  expect(sent.board.aspect_ratio).toBe(sent.cost.aspect_ratio);          // 값을 물은 종이 비율 그대로
  expect(sent.board.prompt).toContain(`exactly ${cuts} panels`);
  expect(sent.board.prompt).toContain('9:16 aspect ratio (vertical');     // 칸은 영상 비율
  expect(sent.board.prompt).toContain('hand-drawn film storyboard');      // 기본은 연필 콘티
  expect(sent.board.prompt).toContain('她独自坐在餐桌前吃早饭');           // 컷의 장면
  expect(sent.board.prompt).toContain('缓慢推近');                         // 컷의 카메라
  expect(sent.board.images || []).toEqual([]);

  // 그리는 중 → 다 되면 그림과 컷 표가 보인다
  await expect(page.locator('#sbList img.sb-img')).toHaveAttribute('src', 'https://cdn.example/board.png');
  await expect(page.locator('#sbList .sb-table')).toContainText('자식들 다 키워 보내고 나니,');
  await expect(page.locator('#sbList .sb-table tr')).toHaveCount(cuts + 1);
});

test('콘티 탭: 실사 스틸을 고르면 그림체가 바뀌고, 칸 배치는 영상 비율에 맞는 종이 비율을 고른다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page);
  await seedCuts(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbGo')).toBeEnabled();
  await page.check('input[name="sbStyle"][value="photo"]');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#sbGo');
  await expect.poll(() => sent.board && sent.board.prompt).toContain('photorealistic cinematic film stills');
  expect(sent.board.prompt).not.toContain('red pencil arrows');
  const layouts = await page.evaluate(() => ({
    v7: SeedanceBoard.layout(7, '9:16'), h4: SeedanceBoard.layout(4, '16:9'), h6: SeedanceBoard.layout(6, '16:9'),
  }));
  expect(layouts.v7).toMatchObject({ cols: 4, rows: 2, sheet: '9:8' });     // 세로 7컷 → 4×2칸
  expect(layouts.h4).toMatchObject({ cols: 2, rows: 2, sheet: '16:9' });    // 가로 4컷 → 2×2칸
  expect(layouts.h6.cols * layouts.h6.rows).toBeGreaterThanOrEqual(6);
});

test('콘티 탭: 예전 도우미(v4)면 새 판 설치를 안내하고 만들기를 막는다', async ({ page }) => {
  await openWebMaker(page);
  const sent = await fakeHelper(page, { version: 4 });
  await seedCuts(page);
  await page.click('#aiTabBoard');
  await expect(page.locator('#sbState')).toContainText('새 판 도우미');
  await expect(page.locator('#sbState a')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');
  await expect(page.locator('#sbGo')).toBeDisabled();
  expect(sent.board).toBeNull();
});
