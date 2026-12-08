import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { blockNetwork, passGate, MAKER_FILE } from './helpers.js';

/* 콘티 → 영상 참조: 만들기 창의 「🎨 콘티 가져오기」로 사람이 고를 때만 콘티 그림을 참조 사진(图N)으로 넣는다.
   콘티 탭의 「이 콘티로 영상 만들기」는 그림을 자동으로 붙이지 않는다 (그림이 영상 표현을 깎았다 — 2026-12-04 비교).
   그림은 도우미(v6)의 /storyboard/image가 대신 받아 data URL로 준다. 실제 도우미·Higgsfield는 부르지 않는다 */
const HELPER = 'http://127.0.0.1:8766';
const CODE = 'K7M2Q9XA';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

async function openWebMaker(page, { version = 6 } = {}) {
  await blockNetwork(page);
  const sent = { generate: null, image: [] };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const paired = req.headers()['x-helper-token'] === CODE;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version, cli: true, paired });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"no"}' });
    if (url.pathname === '/account') return ok({ signedIn: true, credits: 500, accountOk: true });
    if (url.pathname === '/list') return ok({ items: [] });
    if (url.pathname === '/cost' || url.pathname === '/storyboard/cost') return ok({ credits: 10 });
    if (url.pathname === '/storyboard/list') return ok({ items: [
      { id: 'b-done', status: 'completed', created_at: new Date().toISOString(), aspect_ratio: '9:16', image_url: 'https://cdn.example/b.png', thumb_url: 'https://cdn.example/b-s.png' },
      { id: 'b-wait', status: 'queued', created_at: new Date().toISOString(), aspect_ratio: '9:16', image_url: '' },
    ], usedToday: 2, dailyLimit: 40 });
    if (url.pathname === '/storyboard/image') { sent.image.push(url.searchParams.get('id')); return ok({ data: PNG }); }
    if (url.pathname === '/generate') { sent.generate = JSON.parse(req.postData() || '{}'); return ok({ id: '00000000-0000-4000-8000-000000000001', status: 'queued' }); }
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.addInitScript(code => { sessionStorage.setItem('seedanceHfSetupLater', '1'); localStorage.setItem('seedanceHfHelperToken', code); window.SeedanceTestPollMs = 150; window.SeedanceHelperGateOff = true; }, CODE);
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  return sent;
}

test('만들기 창의 「콘티 가져오기」로 다 그린 콘티를 골라 참조 사진으로 넣고, 그대로 생성 요청에 실린다', async ({ page }) => {
  const sent = await openWebMaker(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:make-video')));
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await page.click('#hfRefsBoard');
  const thumbs = page.locator('#hfBoardPick .hf-board-row button');
  await expect(thumbs).toHaveCount(1);                       // 아직 그리는 중인 콘티는 고를 수 없다
  await thumbs.first().click();
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(1);
  await expect(page.locator('#hfBoardPick')).toBeHidden();
  expect(sent.image).toEqual(['b-done']);
  await page.click('#hfGo');
  await expect.poll(() => sent.generate && sent.generate.images.length).toBe(1);
  expect(sent.generate.images[0]).toBe(PNG);
});

test('콘티 탭의 「이 콘티로 영상 만들기」를 누르면 만들기 창만 열리고, 콘티 그림은 붙이지 않는다', async ({ page }) => {
  const sent = await openWebMaker(page);
  await page.evaluate(() => AITabs.select('board'));
  await expect(page.locator('#railBoard')).toBeVisible();     // 콘티는 왼쪽 열(기획 카드 자리)에 크게
  const make = page.locator('.sb-card .sb-make');
  await expect(make).toHaveCount(1);                         // 다 그린 콘티에만
  /* 이 콘티는 어떤 메이커 내용으로 그렸는지 기록이 없다 → 그래도 만들지 먼저 묻는다 */
  let asked = '';
  page.once('dialog', dialog => { asked = dialog.message(); dialog.accept(); });
  await make.click();
  await expect(page.locator('#hfConfirm')).toBeVisible();
  expect(asked).toContain('확인할 수 없어요');
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(0);
  await expect(page.locator('#hfWarn')).not.toContainText('콘티');
  expect(sent.image).toEqual([]);                            // 콘티 그림을 받아 오지도 않는다
  await page.click('#hfGo');
  await expect.poll(() => sent.generate && sent.generate.images.length).toBe(0);
});

test('만들기 창은 refs 를 주면 그것만 붙이고, 콘티 탭의 「이 콘티로 영상 만들기」는 메이커에 떠 있는 편만 고른다', async ({ page }) => {
  await openWebMaker(page);
  await page.evaluate(() => {
    window.SeedanceChatPhotos = () => ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='];
  });
  /* refs 없이 열면 대화 탭 사진이 붙는다 (예전대로) */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:make-video')));
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  /* refs: [] 로 열면 붙이지 않는다 */
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:make-video', { detail: { refs: [] } })));
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  /* 메이커에 2편이 떠 있으면 「이 콘티로 영상 만들기」는 그 편만 골라 연다.
     기획 없이 메이커 컷으로 그린 콘티라 참조는 콘티를 그릴 때 쓰는 사진과 같다 (refs 로 직접 준다) */
  const detail = await page.evaluate(() => {
    window.SeedanceVideoPlan = () => ({ total: 60, shown: 2, parts: [{ n: 1, seconds: 30 }, { n: 2, seconds: 30 }] });
    let got = null;
    window.addEventListener('seedance:make-video', event => { got = event.detail; }, { once: true });
    window.__got = () => got;
    return null;
  });
  page.once('dialog', dialog => dialog.accept());
  await page.evaluate(() => AITabs.select('board'));
  await page.locator('.sb-card .sb-make').click();
  await expect.poll(() => page.evaluate(() => window.__got())).toEqual({ refs: await page.evaluate(() => window.SeedanceChatPhotos()), parts: [2] });
});

test('메이커를 채운 탭이 막아 둔 내용(r2v B)은 어느 입구로도 만들기 창을 열지 않고, 정해 둔 참조가 있으면 그것을 쓴다', async ({ page }) => {
  await openWebMaker(page);
  await page.evaluate(photo => {
    window.SeedanceChatPhotos = () => [photo];
    window.SeedanceMakerRefs = { block: '이 B는 참조(r2v) — 프롬프트를 복사해 Seedance에 직접 올려 주세요.' };
  }, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:make-video')));
  await expect(page.locator('#toastMsg')).toContainText('Seedance에 직접 올려 주세요');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  await page.evaluate(() => document.getElementById('hfMakeBtn').click());   // 「영상 만들기」 단추도
  await page.waitForTimeout(300);
  await expect(page.locator('#hfConfirm')).toBeHidden();
  /* 메이커를 기획으로 채운 탭이 「사진 없음」으로 정해 두면 대화 탭 사진을 붙이지 않는다 */
  await page.evaluate(() => { window.SeedanceMakerRefs = { refs: [] }; window.dispatchEvent(new CustomEvent('seedance:make-video')); });
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(0);
});

test('예전 판 도우미(v5)면 콘티를 가져오지 않고 새 판 설치를 안내한다', async ({ page }) => {
  const sent = await openWebMaker(page, { version: 5 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:make-video')));
  await expect(page.locator('#hfConfirm')).toBeVisible();
  await page.click('#hfRefsBoard');
  await page.locator('#hfBoardPick .hf-board-row button').first().click();
  await expect(page.locator('#hfWarn')).toContainText('새 판 도우미');
  await expect(page.locator('#hfRefsList .hf-ref')).toHaveCount(0);
  expect(sent.image).toEqual([]);
});
