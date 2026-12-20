import { test, expect } from '@playwright/test';
import { blockNetwork, collectErrors, openMaker, MAKER_URL } from './helpers.js';

/* 📱 휴대폰 다듬기 (2026-12-09 사용자 요청 "휴대폰 uiux 최적화") — 휴대폰 폭에서 모든 탭을 돌며 잰다:
   옆으로 넘치지 않는다 · 입력창 글자 16px 이상(작으면 아이폰이 누를 때 확대) · 누르는 것은 높이 44px 이상.
   데스크톱 폭에서는 아무것도 바뀌지 않는다. 외부 API는 부르지 않는다 */
const PHONES = [{ width: 375, height: 812 }, { width: 360, height: 740 }];

/* 지금 화면에 보이는 것만 잰다 */
const measure = () => {
  const shown = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && (el.offsetParent !== null || cs.position === 'fixed'); };
  const name = el => (el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(el.className).trim().split(/\s+/).join('.')) + ' ' + Math.round(el.getBoundingClientRect().width) + 'x' + Math.round(el.getBoundingClientRect().height);
  const typed = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]), select, textarea';
  const tappable = 'button, a[href], summary, [role=tab], [role=button], label.btn, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]), select';
  return {
    sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
    smallText: Array.from(document.querySelectorAll(typed)).filter(shown).filter(el => parseFloat(getComputedStyle(el).fontSize) < 16).map(name),
    /* 노래 구간 손잡이(.mv-handle)는 보이는 크기는 작고 누르는 자리만 넓다 — music-tab-plan.spec.js 에서 따로 잰다 */
    smallTap: Array.from(document.querySelectorAll(tappable)).filter(shown).filter(el => !el.matches('.mv-handle') && el.getBoundingClientRect().height < 43.5).map(name)
  };
};
const CLEAN = { sideways: false, smallText: [], smallTap: [] };
const setKey = page => page.evaluate(() => { const el = document.getElementById('aiApiKey'); el.value = 'sk-test-live-0000'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });

for (const size of PHONES) {
  test(`휴대폰 ${size.width}px: 시작 화면(로그인)이 넘치지 않고 입력창은 16px·단추는 44px 이상이다`, async ({ page }) => {
    await page.setViewportSize(size);
    await blockNetwork(page);
    await page.goto(MAKER_URL);
    await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
    await expect(page.locator('#keyGate')).toBeVisible();
    const gate = () => page.evaluate(() => {
      const card = document.querySelector('#keyGate .gate-card').getBoundingClientRect();
      const parts = Array.from(document.querySelectorAll('#keyGate input, #keyGate button')).filter(el => el.offsetParent !== null);
      return {
        fits: card.left >= 0 && card.right <= window.innerWidth + 1 && card.bottom <= window.innerHeight + 1,
        smallText: parts.filter(el => el.matches('input') && parseFloat(getComputedStyle(el).fontSize) < 16).map(el => el.id),
        smallTap: parts.filter(el => el.getBoundingClientRect().height < 43.5).map(el => el.id)
      };
    });
    expect(await gate()).toEqual({ fits: true, smallText: [], smallTap: [] });
    await page.click('#gateTeam');
    expect(await gate()).toEqual({ fits: true, smallText: [], smallTap: [] });
  });

  test(`휴대폰 ${size.width}px: 모든 AI 탭과 ☰ 메뉴·기획 카드·세부 조정·프롬프트 화면이 넘치지 않고 입력창은 16px·누르는 것은 44px 이상이다`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize(size);
    await openMaker(page);
    const seen = {};
    const tabs = await page.locator('#aiTabs .ai-tab').evaluateAll(list => list.filter(el => getComputedStyle(el).display !== 'none').map(el => el.id));   // ✂ 편집은 휴대폰에서 내지 않는다
    expect(tabs.length).toBeGreaterThanOrEqual(5);
    for (const id of tabs) {
      await page.click('#' + id);
      seen[id] = await page.evaluate(measure);
    }
    await page.click('#aiTabChat');
    await page.click('#mkMenuBtn');
    seen.menu = await page.evaluate(measure);
    await page.click('.mk-item[data-mk="left"]');
    await expect(page.locator('#railTabPlan')).toBeVisible();
    seen.plan = await page.evaluate(measure);
    await page.click('#railTabAxes');
    await page.evaluate(() => { document.querySelectorAll('#leftRail details').forEach(el => { el.open = true; }); });
    seen.axes = await page.evaluate(measure);
    await page.click('#mkBar [data-mk="out"]');
    seen.out = await page.evaluate(measure);
    for (const key of Object.keys(seen)) expect(seen[key], key).toEqual(CLEAN);
    /* 축 보기(칩)도 손가락으로 고를 만한 높이 */
    await page.click('#mkMenuBtn');
    await page.click('.mk-item[data-mk="axes"]');
    const chip = await page.locator('#slots .opt').first().boundingBox();
    expect(chip.height).toBeGreaterThanOrEqual(40);
    expect(errors).toEqual([]);
  });

  test(`휴대폰 ${size.width}px: 대화 입력창은 글 쓰는 칸이 한 줄을 통째로 쓰고, 사진·보내기 단추는 그 아래 줄에 있다`, async ({ page }) => {
    await page.setViewportSize(size);
    await openMaker(page);
    for (const [tab, input, send] of [['#aiTabChat', '#aiChatInput', '#aiChatSendBtn'], ['#aiTabUpgrade', '#upChatInput', '#upChatSendBtn'], ['#aiTabBoard', '#sbChatInput', '#sbChatSendBtn'], ['#aiTabMusic', '#muChatInput', '#muChatSendBtn']]) {
      await page.click(tab);
      const box = await page.locator(input).boundingBox();
      const btn = await page.locator(send).boundingBox();
      expect(box.width, input).toBeGreaterThan(size.width - 90);      // 전에는 138px (사진·음성·보내기와 한 줄)
      expect(btn.y, send).toBeGreaterThanOrEqual(box.y + box.height - 1);
      expect(btn.x + btn.width, send).toBeLessThanOrEqual(size.width);
    }
    /* 긴 글을 써도 화면이 옆으로 밀리지 않고, 보낼 수 있다 */
    await page.click('#aiTabChat');
    await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '네, 알겠어요.', suggestions: ['더 밝게', '컷을 5개로'], plan: {} }) } }] }) }));
    await setKey(page);
    await page.fill('#aiChatInput', '할머니가 손녀에게 보내는 따뜻한 영상을 만들고 싶어요. 길이는 15초쯤, 마지막에 웃는 얼굴로 끝나면 좋겠어요.');
    await page.click('#aiChatSendBtn');
    await expect(page.locator('#aiChatLog')).toContainText('네, 알겠어요.');
    await expect(page.locator('#aiChatSuggest .ai-chip').first()).toBeVisible();
    expect(await page.evaluate(measure)).toEqual(CLEAN);
  });
  test(`휴대폰 ${size.width}px: 기획 대화는 화면을 꽉 채운다 — 입력창이 화면 맨 아래에 붙고 그 아래에 빈칸이 없다`, async ({ page }) => {
    /* 2026-12-09 사용자 지적: "기획대화 보면 꽉 채우면 되는데 빈칸이 왜 필요해?" — 대화창이 남는 높이를 다 쓴다 */
    await page.setViewportSize(size);
    await openMaker(page);
    await page.click('#aiTabChat');
    const fill = () => page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      return {
        gap: Math.round(window.innerHeight - box('#aiChatComposer').bottom),          // 입력창 ~ 화면 아래 끝 (아래 탭바는 없앴다)
        logToInput: Math.round(box('#aiChatComposer').top - box('#aiChatLog').bottom),      // 대화창 ~ 입력창 (겹치지 않는다)
        log: Math.round(box('#aiChatLog').height),
        pageScrolls: document.documentElement.scrollHeight > window.innerHeight + 1
      };
    });
    const empty = await fill();
    expect(empty.gap).toBeGreaterThanOrEqual(0);
    expect(empty.gap).toBeLessThanOrEqual(56);          // 전에는 200px 가까이 비어 있었다
    expect(empty.logToInput).toBeGreaterThanOrEqual(0);
    expect(empty.log).toBeGreaterThan(size.height - 260);   // 머리말 한 줄(54) + 입력창 — 아래 탭바·제목 줄을 없애 대화창이 100px 넘게 커졌다
    expect(empty.pageScrolls).toBe(false);
    /* 다른 탭은 그대로 (꽉 채우기는 기획 대화만) — 돌아와도 다시 꽉 찬다 */
    await page.click('#aiTabMusic');
    await page.click('#aiTabChat');
    expect(await fill()).toEqual(empty);
  });

  test(`휴대폰 ${size.width}px: 머리말은 한 줄 — 탭 다섯이 옆으로 밀지 않고 다 보이고, 나머지는 ☰ 메뉴 안에 있다`, async ({ page }) => {
    /* 2026-12-09 사용자 지적 "상단에 불필요하거나 토글로 가릴 수 있는 것도 너무 많아" → 게임식 배치. 전에는 로고·단추 넷 + 탭 두 줄로 102px */
    await page.setViewportSize(size);
    await openMaker(page);
    const r = await page.evaluate(() => {
      const box = el => el.getBoundingClientRect();
      const shown = el => !!el && el.getBoundingClientRect().height > 0 && getComputedStyle(el).display !== 'none';
      const tabs = Array.from(document.querySelectorAll('#aiTabs .ai-tab')).filter(el => getComputedStyle(el).display !== 'none');   // ✂ 편집은 휴대폰에서 내지 않는다
      const menu = document.getElementById('mkMenuBtn');
      return {
        height: Math.round(box(document.querySelector('header')).height),
        tabs: tabs.length,
        oneRow: tabs.concat(menu).every(el => Math.abs(box(el).top - box(tabs[0]).top) < 1),
        allShown: tabs.concat(menu).every(el => box(el).left >= 0 && box(el).right <= window.innerWidth + 1 && box(el).height >= 43.5 && box(el).width >= 43.5),
        scrolls: document.querySelector('.top-tabs').scrollWidth > document.querySelector('.top-tabs').clientWidth + 1,
        labels: tabs.map(el => getComputedStyle(el, '::after').content.replace(/"/g, '')),
        named: tabs.every(el => (el.getAttribute('aria-label') || el.textContent).trim().length > 1),
        gone: ['header h1', '#hdUser', '#hdTool', '#hdMenu', '#summaryToggleBtn', '#presetBtn', '#resetBtn', '.header-actions > a.btn', '.pane-tabs', '#aiPanelChat > .chat-top'].filter(sel => shown(document.querySelector(sel))),
        sideways: document.documentElement.scrollWidth > window.innerWidth + 1
      };
    });
    expect(r.height).toBeLessThanOrEqual(60);
    expect(r).toMatchObject({ tabs: 5, oneRow: true, allShown: true, scrolls: false, labels: ['글로', '그림으로', '음악으로', '영상으로', '만든 영상'], named: true, gone: [], sideways: false });
    /* ☰ 메뉴 — 감춘 것이 모두 들어 있고, 화면 안에 뜬다. Esc·바깥 누르기로 닫힌다 */
    await page.click('#mkMenuBtn');
    await expect(page.locator('#mkSheet')).toBeVisible();
    await expect(page.locator('#mkMenuBtn')).toHaveAttribute('aria-expanded', 'true');
    expect(await page.locator('#mkSheet .mk-item:visible').evaluateAll(list => list.map(el => el.dataset.mk))).toEqual(['left', 'out', 'axes', 'new', 'summary', 'preset', 'guide', 'connect', 'me', 'reset']);
    const sheet = await page.locator('#mkSheet').boundingBox();
    expect(sheet.x).toBeGreaterThanOrEqual(0);
    expect(sheet.x + sheet.width).toBeLessThanOrEqual(size.width);
    expect(sheet.y).toBeGreaterThanOrEqual(0);
    expect(Math.round(sheet.y + sheet.height)).toBeLessThanOrEqual(size.height);
    await expect(page.locator('#mkSheet .mk-item[data-mk="guide"]')).toHaveAttribute('href', 'README.html');
    await page.keyboard.press('Escape');
    await expect(page.locator('#mkSheet')).toBeHidden();
    await page.click('#mkMenuBtn');
    await page.locator('.mk-sheet-bg').click({ position: { x: 20, y: 80 } });
    await expect(page.locator('#mkSheet')).toBeHidden();
    /* 메뉴의 단추는 원래 단추를 대신 눌러 준다: 프리셋 목록이 화면 안에 뜨고, 현재 선택이 켜진다 */
    await page.click('#mkMenuBtn');
    await page.click('.mk-item[data-mk="preset"]');
    await expect(page.locator('#presetPop')).toBeVisible();
    const pop = await page.locator('#presetPop').boundingBox();
    expect(pop.x).toBeGreaterThanOrEqual(0);
    expect(pop.x + pop.width).toBeLessThanOrEqual(size.width);
    expect(pop.y + pop.height).toBeLessThanOrEqual(size.height);
    await page.click('#mkMenuBtn');
    await page.click('.mk-item[data-mk="summary"]');
    await expect(page.locator('#summaryToggleBtn')).toHaveAttribute('aria-pressed', 'true');
    /* 「새 대화」·「새로고침」은 탭마다 그 탭의 것 — 없는 탭에서는 감춘다 */
    const items = async tab => {
      await page.click('#' + tab);
      await page.click('#mkMenuBtn');
      const seen = await page.locator('#mkSheet .mk-item:visible').evaluateAll(list => list.filter(el => ['new', 'refresh'].includes(el.dataset.mk)).map(el => el.innerText.replace(/\s+/g, ' ').trim() + '→' + el.dataset.target));
      await page.keyboard.press('Escape');
      return seen;
    };
    expect(await items('aiTabUpgrade')).toEqual(['＋ 새로 시작→upResetBtn']);
    expect(await items('aiTabBoard')).toEqual(['＋ 새로 시작→sbResetBtn', '↻ 새로고침→sbRefresh']);
    expect(await items('aiTabMusic')).toEqual(['＋ 새 대화→muResetBtn', '↻ 새로고침→muRefresh']);
    expect(await items('aiTabResults')).toEqual(['↻ 새로고침→hfRefresh']);
    expect(await items('aiTabChat')).toEqual(['＋ 새 대화→aiChatResetBtn']);
  });

  test(`휴대폰 ${size.width}px: 아래 탭바 대신 실행 띠 — 대화 전에는 없고, 기획이 생기면 입력창 위에 「마무리」, 마무리하면 「복사」가 큰 단추로 뜬다`, async ({ page }) => {
    /* 2026-12-09 사용자 지적 "하단의 기획카드·대화·프롬프트·복사도 복사나 생성 같은 큰 카드 말고는 사용도가 적어" */
    const errors = collectErrors(page);
    await page.setViewportSize(size);
    await openMaker(page);
    await page.click('#aiTabChat');
    await expect(page.locator('#mkBar')).toBeHidden();          // 대화 전: 볼 것이 없으니 띠도 없다
    await expect(page.locator('.pane-tabs')).toBeHidden();
    const PLAN = { kind: '단편 드라마', goal: '유튜브 쇼츠', ratio: '9:16', duration: '15s', subject: '30대 여성', event: '연애운을 보고 안심한다', scene: '저녁 카페', dialog: '역시 좋네', tone: '따뜻함', hook: '', cta: '', ending: '웃는 얼굴',
      cuts: [1, 2, 3, 4].map(i => ({ scene: '컷 ' + i, dialog: '', narration: false, camera: '고정', light: '', sound: '' })), photos: [], open: [], overrides: [], axes: { task: ['t2v'], duration: ['15s'], genre: ['drama'], lang: ['ko'] } };
    await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '15초에 4컷으로 짜 봤어요.', suggestions: ['더 밝게'], plan: PLAN }) } }] }) }));
    await setKey(page);
    await page.fill('#aiChatInput', '15초 카페 광고');
    await page.click('#aiChatSendBtn');
    const bar = page.locator('#mkBar');
    await expect(bar.locator('[data-mk="finalize"]')).toBeVisible();
    const look = () => page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      const b = box('#mkBar'), c = box('#aiChatComposer');
      return {
        shown: Array.from(document.querySelectorAll('#mkBar [data-mk]')).filter(el => !el.hidden).map(el => el.dataset.mk),
        aboveInput: b.bottom <= c.top + 1 && c.top - b.bottom < 16 && b.top >= box('#aiChatLog').bottom,
        inside: b.left >= 0 && b.right <= window.innerWidth + 1,
        big: Math.round(box('#mkBar .mk-big:not([hidden])').width),
        small: Array.from(document.querySelectorAll('#mkBar [data-mk]')).filter(el => !el.hidden && (el.getBoundingClientRect().height < 43.5 || el.getBoundingClientRect().width < 43.5)).length,
        pageScrolls: document.documentElement.scrollHeight > window.innerHeight + 1,
        sideways: document.documentElement.scrollWidth > window.innerWidth + 1
      };
    });
    const talking = await look();
    expect(talking).toMatchObject({ shown: ['left', 'out', 'finalize'], aboveInput: true, inside: true, small: 0, pageScrolls: false, sideways: false });
    expect(talking.big).toBeGreaterThan(150);                    // 큰 단추가 띠의 절반 넘게
    await expect(bar.locator('[data-mk="left"] .mk-n')).toHaveText('');   // 「글로 시작」은 채울 카드 칸이 없다 (2026-12-18) — 숫자를 달지 않는다
    /* 「마무리」는 원래 마무리 단추를 대신 누른다 (여기서는 눌린 것만 센다 — 실제 마무리는 chat 시험이 본다) */
    await page.evaluate(() => { window.__fin = 0; document.getElementById('aiChatFinalizeBtn').addEventListener('click', e => { e.stopImmediatePropagation(); window.__fin += 1; }, true); });
    await bar.locator('[data-mk="finalize"]').click();
    expect(await page.evaluate(() => window.__fin)).toBe(1);
    /* 📋 → 기획 카드 화면: 띠는 화면 아래에 붙고 「← 돌아가기」가 생긴다. 내용이 띠에 가리지 않게 아래를 비운다 */
    await bar.locator('[data-mk="left"]').click();
    await expect(page.locator('#railTabPlan')).toBeVisible();
    await expect(page.locator('#aiChatComposer')).toBeHidden();
    const sub = await page.evaluate(() => {
      const b = document.getElementById('mkBar').getBoundingClientRect();
      return { shown: Array.from(document.querySelectorAll('#mkBar [data-mk]')).filter(el => !el.hidden).map(el => el.dataset.mk), atBottom: Math.abs(b.bottom - window.innerHeight) < 1, room: parseFloat(getComputedStyle(document.body).paddingBottom) >= b.height - 1 };
    });
    expect(sub).toEqual({ shown: ['back', 'out'], atBottom: true, room: true });
    /* 📄 → 프롬프트 화면: 「← 돌아가기」 + 큰 「복사」 (원래 복사 단추를 대신 누른다) */
    await bar.locator('[data-mk="out"]').click();
    await expect(page.locator('#promptOut')).toBeVisible();
    expect(await bar.locator('[data-mk]:visible').evaluateAll(list => list.map(el => el.dataset.mk))).toEqual(['back', 'copy']);
    await page.evaluate(() => { window.__copy = 0; document.getElementById('copyBtn').addEventListener('click', e => { e.stopImmediatePropagation(); window.__copy += 1; }, true); });
    await bar.locator('[data-mk="copy"]').click();
    expect(await page.evaluate(() => window.__copy)).toBe(1);
    await bar.locator('[data-mk="back"]').click();
    await expect(page.locator('#aiChatComposer')).toBeVisible();
    expect((await look()).aboveInput).toBe(true);
    /* 다른 화면에서 탭을 누르면 그 탭의 본 화면으로 돌아온다 */
    await bar.locator('[data-mk="out"]').click();
    await page.click('#aiTabChat');
    await expect(page.locator('#aiChatComposer')).toBeVisible();
    /* 마무리하면: 「마무리」 대신 큰 「복사」 — 추천 줄의 같은 단추(📋 프롬프트 복사)는 감춘다 */
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('seedance:finalized'));
      document.getElementById('aiChatSuggest').innerHTML = '<button type="button" class="ai-chip action">📋 프롬프트 복사</button><button type="button" class="ai-chip">바꾸고 싶은 게 있어</button>';
    });
    await expect(bar.locator('[data-mk="copy"]')).toBeVisible();
    const done = await look();
    expect(done).toMatchObject({ shown: ['left', 'out', 'copy'], aboveInput: true, inside: true, small: 0, sideways: false });
    await expect(page.locator('#aiChatSuggest .ai-chip').first()).toBeHidden();
    await expect(page.locator('#aiChatSuggest .ai-chip').nth(1)).toBeVisible();
    await bar.locator('[data-mk="copy"]').click();
    expect(await page.evaluate(() => window.__copy)).toBe(2);
    /* 다른 탭(음악): 띠가 화면 아래에 붙고 왼쪽 화면 이름이 그 탭 것으로 바뀐다 */
    await page.click('#aiTabMusic');
    await expect(bar).toHaveClass(/fixed/);
    expect(await bar.locator('[data-mk]:visible').evaluateAll(list => list.map(el => el.dataset.src || el.dataset.mk))).toEqual(['left', 'out', 'muGo']);
    expect(await bar.locator('[data-mk="left"]').innerText()).toMatch(/음악/);
    expect(await bar.locator('[data-mk="left"]').innerText()).not.toMatch(/기획 카드/);
    /* 새 대화 → 다시 대화 전: 띠가 사라진다 */
    await page.click('#aiTabChat');
    page.once('dialog', d => d.accept());
    await page.click('#mkMenuBtn');
    await page.click('.mk-item[data-mk="new"]');
    await expect(bar).toBeHidden();
    await expect(page.locator('#aiChatLog .ai-msg.user')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(`휴대폰 ${size.width}px: 다른 탭도 같은 틀 — 제목 줄이 없고, 탭의 실행 단추가 아래 띠의 큰 단추로 뜬다 (글자·잠금 그대로, 누르면 원래 단추)`, async ({ page }) => {
    /* 2026-12-09 사용자 요청 "다른 탭들도 게임식으로 더 줄여줘" */
    const errors = collectErrors(page);
    await page.setViewportSize(size);
    await openMaker(page);
    const bar = page.locator('#mkBar');
    const look = panel => page.evaluate(panel => {
      const shown = el => !!el && el.getBoundingClientRect().height > 0;
      const b = document.getElementById('mkBar').getBoundingClientRect();
      return {
        top: shown(document.querySelector('#' + panel + ' > .chat-top')),
        bar: Array.from(document.querySelectorAll('#mkBar [data-mk]')).filter(shown).map(el => el.dataset.src ? el.dataset.src + ':' + el.textContent + ':' + el.disabled : el.dataset.mk),
        sources: Array.from(document.querySelectorAll('#' + panel + ' [data-mk-src]')).filter(shown).map(el => el.id),
        small: Array.from(document.querySelectorAll('#mkBar [data-mk]')).filter(shown).filter(el => el.getBoundingClientRect().height < 43.5 || el.getBoundingClientRect().width < 43.5).length,
        atBottom: Math.abs(b.bottom - window.innerHeight) < 1 && b.left >= 0 && b.right <= window.innerWidth + 1,
        room: parseFloat(getComputedStyle(document.body).paddingBottom) >= b.height - 1,
        sideways: document.documentElement.scrollWidth > window.innerWidth + 1
      };
    }, panel);
    const OK = { top: false, sources: [], small: 0, atBottom: true, room: true, sideways: false };
    /* 원래 단추가 눌린 횟수만 센다 (실제 만들기는 각 탭 시험이 본다 — 여기서는 아무것도 만들지 않는다) */
    await page.evaluate(() => { window.__hit = {}; ['upBuildBtn', 'sbGo', 'muGo', 'upResetBtn', 'hfRefresh'].forEach(id => document.getElementById(id).addEventListener('click', e => { e.stopImmediatePropagation(); e.preventDefault(); window.__hit[id] = (window.__hit[id] || 0) + 1; }, true)); });
    for (const [tab, panel, id, label] of [['aiTabUpgrade', 'aiPanelUpgrade', 'upBuildBtn', '🎬 B 만들기'], ['aiTabBoard', 'aiPanelBoard', 'sbGo', '✓ 기획 확인 — 이야기로'], ['aiTabMusic', 'aiPanelMusic', 'muGo', '🎵 이대로 만들기']]) {
      await page.click('#' + tab);
      await expect(bar.locator(`[data-src="${id}"]`)).toBeVisible();
      expect(await look(panel), tab).toEqual({ ...OK, bar: ['left', 'out', `${id}:${label}:true`] });       // 아직 만들 것이 없어 잠겨 있다
      /* 원래 단추가 풀리고 글자가 바뀌면 큰 단추도 따라간다 */
      await page.evaluate(id => { const el = document.getElementById(id); el.disabled = false; el.textContent = el.textContent + ' ✓'; }, id);
      await expect(bar.locator(`[data-src="${id}"]`)).toBeEnabled();
      await expect(bar.locator(`[data-src="${id}"]`)).toHaveText(label + ' ✓');
      await bar.locator(`[data-src="${id}"]`).click();
      expect(await page.evaluate(id => window.__hit[id], id), id).toBe(1);
    }
    /* ☰ 메뉴의 「새로 시작」은 그 탭의 단추를 누른다 */
    await page.click('#aiTabUpgrade');
    await page.click('#mkMenuBtn');
    await page.click('.mk-item[data-mk="new"]');
    expect(await page.evaluate(() => window.__hit.upResetBtn)).toBe(1);
    /* 만든 영상: 누를 큰 단추가 없으니 띠도 없다 — 새로고침은 ☰ 메뉴에 */
    await page.click('#aiTabResults');
    await expect(bar).toBeHidden();
    expect(await page.evaluate(() => ({ top: document.querySelector('#aiPanelResults > .chat-top').getBoundingClientRect().height > 0, pad: getComputedStyle(document.body).paddingBottom }))).toEqual({ top: false, pad: '0px' });
    await page.click('#mkMenuBtn');
    await page.click('.mk-item[data-mk="refresh"]');
    expect(await page.evaluate(() => window.__hit.hfRefresh)).toBe(1);
    expect(errors).toEqual([]);
  });

  test(`휴대폰 ${size.width}px: 게임식 배치 스크립트가 꺼져도(body.mk-on 없음) 예전 머리말 단추와 아래 탭바로 그대로 쓸 수 있다`, async ({ page }) => {
    /* 메이커 기능 격리 원칙 — 새 배치는 그 스크립트가 끝까지 돈 뒤에만 켜진다 */
    await page.setViewportSize(size);
    await openMaker(page);
    await page.evaluate(() => document.body.classList.remove('mk-on'));
    await expect(page.locator('.pane-tabs')).toBeVisible();
    await expect(page.locator('#presetBtn')).toBeVisible();
    await expect(page.locator('#mkMenuBtn')).toBeHidden();
    await expect(page.locator('#mkBar')).toBeHidden();
    await page.click('#aiTabMusic');
    await expect(page.locator('#muGo')).toBeVisible();              // 탭의 실행 단추·제목 줄도 제자리에
    await expect(page.locator('#muResetBtn')).toBeVisible();
    await page.locator('.pane-tab[data-pane="out"]').click();
    await expect(page.locator('#promptOut')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
  });

  test(`휴대폰 ${size.width}px: 알림 말풍선은 화면 위쪽에 떠서 입력창·아래 단추를 가리지 않고, 긴 알림도 화면 밖으로 나가지 않는다`, async ({ page }) => {
    /* 2026-12-09 사용자 요청 — 전에는 아래 탭바 바로 위에 떠서 입력창·「이대로 만들기」를 몇 초씩 가렸다 */
    await page.setViewportSize(size);
    await openMaker(page);
    await page.click('#aiTabChat');
    const shown = async msg => {
      await page.evaluate(m => showToast(m), msg);
      await expect(page.locator('#toast')).toHaveClass(/show/);
      await page.waitForTimeout(400);   // 미끄러져 들어오는 동안은 재지 않는다
      return page.evaluate(() => {
        const box = sel => document.querySelector(sel).getBoundingClientRect();
        const t = box('#toast');
        const hits = sel => { const b = box(sel); return !(t.right <= b.left || t.left >= b.right || t.bottom <= b.top || t.top >= b.bottom); };
        return {
          inside: t.left >= 0 && t.right <= window.innerWidth + 1 && t.top >= 0,
          top: t.bottom < window.innerHeight / 2,
          covers: ['#aiChatComposer', '#aiChatSendBtn'].filter(hits),
          passesTaps: getComputedStyle(document.getElementById('toast')).pointerEvents === 'none'
        };
      });
    };
    expect(await shown('복사됨!')).toEqual({ inside: true, top: true, covers: [], passesTaps: true });
    expect(await shown('2편의 프롬프트를 모두 만들었습니다 — 「🎞 영상 만들기」 한 번으로 고른 편을 차례로 보내요. 완성되면 알려 드릴게요.')).toEqual({ inside: true, top: true, covers: [], passesTaps: true });
  });

  test(`휴대폰 ${size.width}px: 빠른 답(추천 단추)은 한 줄만 보이고, 넘치는 것은 감추되 실행 단추는 맨 앞에 남는다`, async ({ page }) => {
    /* 2026-12-09 사용자 요청 "모바일은 추천클릭을 한줄만 나오게 개수제한걸어" */
    await page.setViewportSize(size);
    await openMaker(page);
    await page.click('#aiTabChat');
    await page.route('https://api.deepseek.com/**', route => route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ reply: '네, 알겠어요.', suggestions: ['더 밝게', '컷을 5개로 늘려 줘', '마지막 대사를 바꿔 줘', '아주 길어서 한 줄에 다 들어가지 않는 추천 문장을 하나 더 넣어 봅니다'], plan: {} }) } }] }) }));
    await setKey(page);
    await page.fill('#aiChatInput', '15초 카페 광고');
    await page.click('#aiChatSendBtn');
    await expect(page.locator('#aiChatSuggest .ai-chip')).toHaveCount(4);
    const row = sel => page.evaluate(sel => {
      const wrap = document.querySelector(sel).getBoundingClientRect();
      const chips = Array.from(document.querySelectorAll(sel + ' .ai-chip')).filter(el => el.offsetParent !== null);
      const seen = chips.filter(el => { const b = el.getBoundingClientRect(); return b.top >= wrap.top - 1 && b.bottom <= wrap.bottom + 1; });
      return {
        height: Math.round(wrap.height), total: chips.length, seen: seen.map(el => el.textContent.trim()),
        cut: seen.filter(el => el.getBoundingClientRect().right > wrap.right + 1 || el.getBoundingClientRect().height < 43.5).length,   // 반쯤 잘린 단추가 없다
        sideways: document.documentElement.scrollWidth > window.innerWidth + 1
      };
    }, sel);
    const chat = await row('#aiChatSuggest');
    expect(chat).toMatchObject({ height: 44, total: 4, cut: 0, sideways: false });
    expect(chat.seen.length).toBeGreaterThanOrEqual(2);
    expect(chat.seen.length).toBeLessThan(4);
    expect(chat.seen[0]).toBe('더 밝게');
    await page.locator('#aiChatSuggest .ai-chip').first().click();          // 보이는 단추는 그대로 눌린다
    await expect(page.locator('#aiChatLog .ai-msg.user').last()).toContainText('더 밝게');
    /* 실행 단추(.action)는 뒤에 붙어 있어도 맨 앞에 보인다 — 긴 것 하나뿐이어도 한 줄 안에서 줄여 보인다 */
    const forced = await page.evaluate(() => {
      const wrap = document.getElementById('aiChatSuggest');
      wrap.innerHTML = '<button type="button" class="ai-chip">하나</button><button type="button" class="ai-chip">둘</button><button type="button" class="ai-chip">아주 긴 추천 문장이 여기에 들어갑니다 정말 길어요</button><button type="button" class="ai-chip action make">🎵 이대로 만들기</button>';
      const w = wrap.getBoundingClientRect();
      const act = wrap.querySelector('.action').getBoundingClientRect();
      wrap.innerHTML = '<button type="button" class="ai-chip">한 줄에 도저히 들어가지 않을 만큼 아주 아주 아주 긴 추천 문장 하나만 있을 때도 화면 밖으로 나가지 않아요</button>';
      const one = wrap.firstChild.getBoundingClientRect();
      return { actionFirst: Math.abs(act.left - w.left) < 2 && act.top >= w.top - 1 && act.bottom <= w.bottom + 1, longFits: one.right <= w.right + 1 && Math.round(one.height) === 44, height: Math.round(wrap.getBoundingClientRect().height) };
    });
    expect(forced).toEqual({ actionFirst: true, longFits: true, height: 44 });
  });
  test(`휴대폰 ${size.width}px: 「콘텐츠 입력」 칸은 어느 탭에서도 보이지 않고, 세부 파라미터 칸은 그대로 남는다`, async ({ page }) => {
    /* 2026-12-10 사용자 결정 "콘텐츠 입력은 그냥 없애버려" */
    await page.setViewportSize(size);
    await openMaker(page);
    for (const tab of ['#aiTabChat', '#aiTabUpgrade', '#aiTabBoard', '#aiTabMusic', '#aiTabResults']) {
      await page.click(tab);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('.params-axis[data-axis="content"]')).display), tab).toBe('none');
    }
    await page.click('#aiTabUpgrade');
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.params-axis[data-axis="params"]')).display)).not.toBe('none');
  });
}

test('데스크톱 폭에서는 휴대폰 다듬기가 걸리지 않는다 — 입력창 글자·단추 높이·입력창 한 줄 배치가 그대로', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMaker(page);
  const r = await page.evaluate(() => {
    const px = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
    const input = document.getElementById('aiChatInput').getBoundingClientRect();
    const send = document.getElementById('aiChatSendBtn').getBoundingClientRect();
    return {
      chatFont: px('#aiChatInput', 'fontSize'), keyFont: px('#aiApiKey', 'fontSize'),
      btnTall: px('#presetBtn', 'minHeight') === '44px', chipTall: px('#slots .opt', 'minHeight') === '40px', iconW: px('#aiChatAttachBtn', 'width'),
      oneRow: send.top < input.bottom && send.left >= input.right - 1,
      title: parseFloat(px('header h1', 'fontSize')) > 12 && px('.header-actions > a.btn', 'fontSize') !== '0px',
      suggestMax: px('#aiChatSuggest', 'maxHeight'),
      hud: ['#mkMenuBtn', '#mkBar', '#mkSheet', '.mk-sheet-bg'].filter(sel => px(sel, 'display') !== 'none'), srcShown: ['#upBuildBtn', '#sbGo', '#muGo'].every(sel => px(sel, 'display') !== 'none') && px('#aiPanelMusic > .chat-top', 'display') !== 'none', tabText: (({ content, fontSize }) => [content.replace(/"/g, ''), fontSize].join(' '))(getComputedStyle(document.getElementById('aiTabChat'), '::after')), chatTop: px('#aiPanelChat > .chat-top', 'display') !== 'none',
      toastBottom: px('#toast', 'bottom'), toastTop: px('#toast', 'top') === 'auto' || parseFloat(px('#toast', 'top')) > 200
    };
  });
  expect(r).toEqual({ chatFont: '14px', keyFont: '12px', btnTall: false, chipTall: false, iconW: '38px', oneRow: true, title: true, toastBottom: '30px', toastTop: true, suggestMax: 'none', hud: [], srcShown: true, tabText: '💬 글로 시작 13px', chatTop: true });
  /* 「콘텐츠 입력」 칸은 넓은 화면의 업그레이드 탭에서 그대로 보인다 */
  await page.click('#aiTabUpgrade');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.params-axis[data-axis="content"]')).display)).not.toBe('none');
});
