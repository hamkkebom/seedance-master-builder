import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { MAKER_URL, MAKER_FILE, blockNetwork, passGate, writeVariant } from './helpers.js';

/* 「내 키로 로그인」한 컴퓨터에 도우미가 없으면 메이커를 쓰기 전에(대화도 하기 전에) 설치부터 안내하고,
   도우미가 뜨면 저절로 걷힌다. 파일로 연 메이커는 원래 덮지 않으므로 시험 표시로 켠다.
   팀 영상 서버(MAKER_HF_SERVER_URL)가 있으므로 안내는 로그인한 뒤에 시작한다 — 비밀번호 로그인은 도우미가 필요 없다 (server-mode.spec.js) */
async function open(page, { health, token, login = true, launchMs = 800 } = {}) {
  await blockNetwork(page);
  const state = { health: health || null, started: 0, hits: 0 };
  await page.route('http://127.0.0.1:8766/**', route => (state.hits++, state.health)
    ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(state.health) })
    : route.abort());
  await page.addInitScript(([t, ms]) => {
    window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 150; window.SeedanceTestLaunchMs = ms;
    if (!window.SeedanceTestLocalAccess) window.SeedanceTestLocalAccess = () => '';   // 시험 브라우저의 실제 허용 상태에 흔들리지 않게 (허용 시험은 따로 정한다)
    if (t) localStorage.setItem('seedanceHfHelperToken', t);
  }, [token || '', launchMs]);
  page.on('request', r => { if (r.url().startsWith('seedance-helper:')) state.started++; });
  await page.goto(MAKER_URL);
  if (login) await passGate(page);   // 내 키로 로그인 → 그때부터 도우미를 찾는다
  return state;
}
const OK = { ok: true, app: 'seedance-hf-helper', version: 6, cli: true, paired: false };

test('도우미가 없으면 설치 안내가 화면을 덮어 대화를 못 하고, 도우미가 뜨면 저절로 걷힌다', async ({ page }) => {
  const state = await open(page);
  const gate = page.locator('#helperGate');
  await expect(gate).toBeVisible();
  await expect(gate).toContainText('먼저 「도우미」를 설치해 주세요');
  await expect(page.locator('#hgDownload')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');
  await expect(page.locator('#aiChatInput')).not.toBeEditable({ timeout: 1000 }).catch(() => {});
  expect(await page.evaluate(() => document.querySelector('.layout').inert)).toBe(true);   // 뒤쪽 메이커는 누를 수 없음
  state.health = OK;                                                                      // 설치가 끝나 도우미가 뜸
  await expect(gate).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector('.layout').inert)).toBe(false);
});

test('설치 안내가 떠 있을 때 로그아웃하면 안내가 걷히고, 이 컴퓨터의 도우미를 더 찾지 않는다', async ({ page }) => {
  const state = await open(page);
  await expect(page.locator('#helperGate')).toBeVisible();
  await page.evaluate(() => SeedanceGate.logout());
  await expect(page.locator('#helperGate')).toHaveCount(0);
  await expect(page.locator('#keyGate')).toBeVisible();
  await page.waitForTimeout(300);                  // 로그아웃 순간에 이미 보낸 확인은 끝나게 두고
  const hits = state.hits;
  await page.waitForTimeout(900);                  // 찾기 간격(150ms)이 여러 번 지나도
  expect(state.hits).toBe(hits);                   // 더 찾지 않는다
  await expect(page.locator('#helperGate')).toHaveCount(0);
});

test('서버 주소를 비우면(되돌리기) 예전처럼 로그인하기 전부터 설치 안내가 덮는다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'no-server', html => html.replace("const MAKER_HF_SERVER_URL = 'https://video-server-production-48af057e.up.railway.app';", "const MAKER_HF_SERVER_URL = '';"));
  await blockNetwork(page);
  await page.route('http://127.0.0.1:8766/**', route => route.abort());
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 150; window.SeedanceTestLocalAccess = () => ''; });
  await page.goto(url);
  await expect(page.locator('#helperGate')).toContainText('먼저 「도우미」를 설치해 주세요');   // 시작 화면 위를 덮는다 (예전 그대로)
  await expect(page.locator('#keyGate')).toBeVisible();
});

test('도우미가 이미 켜져 있으면 안내가 뜨지 않는다', async ({ page }) => {
  await open(page, { health: OK });
  await page.waitForFunction(() => !!window.SeedanceHelperGate);
  await page.waitForTimeout(400);
  await expect(page.locator('#helperGate')).toHaveCount(0);
});

test('예전 판 도우미면 새 판 설치를 안내한다', async ({ page }) => {
  const state = await open(page, { health: { ...OK, version: 5 } });
  await expect(page.locator('#helperGate')).toContainText('새 판으로 바꿔 주세요');
  state.health = OK;
  await expect(page.locator('#helperGate')).toHaveCount(0);
});

test('연결한 적이 있는 컴퓨터는 설치 대신 도우미를 저절로 켜고, 안 켜지면 설치 안내로 바꾼다', async ({ page }) => {
  /* 안내는 로그인 화면이 물러나는 순간 시작하고, passGate는 그 뒤에도 조금 더 돈다 → 「켜는 중」을 놓치지 않게 넉넉히 둔다 */
  await open(page, { token: 'ABCD1234', launchMs: 5000 });
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('도우미를 켜는 중이에요');
  await expect(gate).toContainText('먼저 「도우미」를 설치해 주세요', { timeout: 12000 });
});

/* 실제 Chrome 158에서 본 문제: 「로컬 네트워크 접근」 허용 전에는 도우미가 켜져 있어도 접속이 막혀 「설치해 주세요」로 잘못 안내했다.
   허용 상태를 먼저 보고, 아직 안 물었으면 허용 안내, 차단이면 푸는 방법을 보여 준다 */
async function openWithAccess(page, access) {
  await page.addInitScript(a => { window.__access = a; window.SeedanceTestLocalAccess = () => window.__access; }, access);
  return open(page);
}
test('브라우저 허용 전이면 설치와 허용 두 길을 함께 보여 주고, 허용 뒤 도우미가 보이면 걷힌다', async ({ page }) => {
  const state = await openWithAccess(page, 'prompt');
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('도우미와 아직 연결되지 않았어요');
  await expect(page.locator('#hgDownload')).toHaveAttribute('href', 'tools/seedance-helper-setup.cmd');   // 아직 설치 안 한 사람은 설치부터
  await expect(page.locator('#hgAllow')).toBeVisible();                                                   // 설치한 사람은 허용
  await expect(page.locator('#hgSkip')).toBeVisible();
  state.health = OK;                                        // 사용자가 허용함 → 접속이 되기 시작하고
  await page.evaluate(() => { window.__access = 'granted'; });   // 브라우저의 허용 상태도 바뀐다
  await expect(gate).toHaveCount(0);
});

/* 사용자 제보(2026-12-03): 설치하는 동안 브라우저의 「허용하시겠어요?」 창이 끝없이 떴고, 「허용을 기다리고 있어요」에서 안 넘어갔다.
   허용 전에는 접속을 시도할 때마다 브라우저가 창을 띄우는데, 3초마다 찾고 2.5초에 끊어서 창이 계속 다시 떴다.
   → 허용 전에는 「3초마다 찾기」에서 접속하지 않는다. 페이지를 열 때 한 번, 「허용하기」를 누를 때 한 번만 하고 답을 기다린다 */
test('브라우저 허용 전에는 3초마다 접속하지 않는다 — 열 때 한 번, 버튼을 누를 때 한 번만 하고 답할 때까지 끊지 않는다', async ({ page }) => {
  let tries = 0, release = null;
  await page.addInitScript(() => { window.__access = 'prompt'; window.SeedanceTestLocalAccess = () => window.__access; window.SeedanceTestTryMs = 300; });
  await blockNetwork(page);
  await page.route('http://127.0.0.1:8766/**', route => { tries++; release = () => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(OK) }); });
  await page.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 150; });
  await page.goto(MAKER_URL);
  await passGate(page);
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('도우미와 아직 연결되지 않았어요');
  await page.waitForTimeout(2000);                          // 찾기 간격(150ms)이 열 번 넘게 지나도
  expect(tries).toBe(1);                                    // 페이지를 열 때의 한 번뿐이다
  await page.evaluate(() => document.getElementById('hgAllow').click());
  await expect(gate).toContainText('브라우저 위쪽에 창이 뜨면 「허용」을 눌러 주세요');
  await page.waitForTimeout(3200);                          // 예전에는 2.5초에 끊고 다시 시도했다
  expect(tries).toBe(2);                                    // 답을 기다리는 동안 다시 시도하지 않는다
  await expect(gate).toHaveCount(1);
  release();                                                // 사용자가 허용 → 그 접속이 그대로 이어진다
  await expect(gate).toHaveCount(0);
});

test('설치 파일이 브라우저 정책으로 허용해 뒀으면, 허용 상태가 「아직 안 물음」으로 보여도 안내 없이 바로 연결된다', async ({ page }) => {
  await page.addInitScript(() => { window.__access = 'prompt'; window.SeedanceTestLocalAccess = () => window.__access; });
  await page.addInitScript(() => { window.__gateSeen = false; new MutationObserver(() => { if (document.getElementById('helperGate')) window.__gateSeen = true; }).observe(document, { childList: true, subtree: true }); });
  await open(page, { health: OK });
  await page.waitForFunction(() => !!window.SeedanceHelperGate);
  await page.waitForTimeout(1200);
  await expect(page.locator('#helperGate')).toHaveCount(0);
  expect(await page.evaluate(() => window.__gateSeen)).toBe(false);   // 잠깐 깜빡이지도 않는다
});

test('브라우저가 차단한 상태면 푸는 방법을 안내하고, 허용으로 바뀌면 설치 안내로 넘어간다', async ({ page }) => {
  await openWithAccess(page, 'denied');
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('브라우저가 도우미 연결을 막고 있어요');
  await expect(gate).toContainText('사이트 설정');
  await page.evaluate(() => { window.__access = 'granted'; });
  await expect(gate).toContainText('먼저 「도우미」를 설치해 주세요');   // 허용됐는데 도우미가 없으면 그때 설치 안내
});

/* 2026-12-03 사용자 제보: 「막 두 번 뜬다」.
   도우미 접속·켜기·설치 안내를 「생성 결과」 탭과 설치 안내가 따로따로 해서, 허용 창·「열까요?」 창·설치 안내가 두 번씩 떴다.
   → 설치 안내 한 곳만 맡는다 */
test('허용 전에는 「생성 결과」 탭이 따로 접속하지 않고, 로그인해도 설치 안내 창을 한 번 더 띄우지 않는다', async ({ page }) => {
  const WEB = 'http://localhost:5500/seedance-master-builder.html';
  let tries = 0;
  await blockNetwork(page);
  await page.route('http://127.0.0.1:8766/**', () => { tries++; });   // 답하지 않는다 (허용 창이 떠 있는 것처럼)
  await page.addInitScript(() => {
    window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 150; window.SeedanceTestTryMs = 300;
    window.SeedanceTestLocalAccess = () => 'prompt';
  });
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(WEB);
  await page.waitForTimeout(800);
  expect(tries).toBe(0);                                    // 로그인 전에는 아무도 접속하지 않는다
  await passGate(page);                                     // 내 키로 로그인
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('도우미와 아직 연결되지 않았어요');
  await page.waitForTimeout(1200);
  expect(tries).toBe(1);                                    // 설치 안내의 한 번뿐 — 「생성 결과」 탭은 접속하지 않았다
  await page.click('#hgSkip');                              // 「나중에 — 프롬프트만 쓸게요」
  await page.waitForTimeout(1000);
  expect(tries).toBe(1);                                    // 다시 접속하지 않는다 (허용 창이 또 뜨지 않는다)
  await expect(page.locator('#hfSetup')).toHaveCount(0);    // 설치 안내를 한 번 더 띄우지 않는다
});

/* 설치가 끝나면 설치 파일이 메이커를 새 창으로 연다(#hfpair=코드). 설치를 시작한 원래 창이 그대로 남아 메이커가 둘이 됐다 */
test('설치가 새 창을 열면, 원래 창은 「새 창에서 열렸어요」로 물러나고 「이 창에서 계속 쓰기」로 그대로 쓸 수도 있다', async ({ context }) => {
  const WEB = 'http://localhost:5500/seedance-master-builder.html';
  const CODE = 'K7M2Q9XA';
  const html = readFileSync(MAKER_FILE, 'utf8');
  let running = false;
  await context.route(/^https?:\/\//, route => route.abort());
  await context.route('http://127.0.0.1:8766/**', route => running
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...OK, version: 7, paired: route.request().headers()['x-helper-token'] === CODE }) })
    : route.abort());
  await context.route(url => url.href.startsWith(WEB), route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await context.addInitScript(() => { window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 150; window.SeedanceTestLocalAccess = () => ''; });
  const first = await context.newPage();
  await first.goto(WEB);
  await passGate(first);
  await expect(first.locator('#helperGate')).toContainText('먼저 「도우미」를 설치해 주세요');
  running = true;                                            // 설치가 끝나 도우미가 떴고
  const second = await context.newPage();                    // 설치 파일이 새 창을 연다
  await second.goto(`${WEB}#hfpair=${CODE}`);
  await expect(first.locator('#helperGate')).toContainText('메이커가 새 창에서 열렸어요');
  expect(await first.evaluate(() => document.querySelector('.layout').inert)).toBe(true);
  await second.waitForTimeout(500);
  await expect(second.locator('#helperGate')).toHaveCount(0); // 새 창은 그대로 쓴다
  await first.click('#hgStay');
  await expect(first.locator('#helperGate')).toHaveCount(0);
  expect(await first.evaluate(() => document.querySelector('.layout').inert)).toBe(false);
});

test('도우미를 저절로 켜는 것은 1분에 한 번뿐 — 새로고침해도 「열까요?」 창을 또 띄우지 않고, 직접 누르면 켠다', async ({ page }) => {
  await page.addInitScript(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!String(this.href).startsWith('seedance-helper:')) return click.call(this);
      localStorage.setItem('__launches', String(Number(localStorage.getItem('__launches') || 0) + 1));
    };
  });
  const launches = () => page.evaluate(() => Number(localStorage.getItem('__launches') || 0));
  await open(page, { token: 'ABCD1234', launchMs: 5000 });   // 「켜는 중」을 놓치지 않게 (안내는 로그인 화면이 물러나는 순간 시작한다)
  const gate = page.locator('#helperGate');
  await expect(gate).toContainText('도우미를 켜는 중이에요');
  expect(await launches()).toBe(1);
  await page.reload();
  await passGate(page);                                     // 내 키 로그인은 기억하지 않는다 → 다시 로그인
  await expect(gate).toBeVisible();
  await page.waitForTimeout(600);
  expect(await launches()).toBe(1);                         // 방금 켰으므로 또 켜지 않는다
  await page.evaluate(() => window.SeedanceHelperGate.launch(true));
  expect(await launches()).toBe(2);                         // 사용자가 직접 누른 때는 켠다
});
