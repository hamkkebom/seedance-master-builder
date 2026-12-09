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
    await page.click('#gateTabKey');
    expect(await gate()).toEqual({ fits: true, smallText: [], smallTap: [] });
  });

  test(`휴대폰 ${size.width}px: 모든 AI 탭과 아래 탭바의 세 화면이 넘치지 않고 입력창은 16px·누르는 것은 44px 이상이다`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.setViewportSize(size);
    await openMaker(page);
    const seen = {};
    await page.locator('.pane-tab[data-pane="make"]').click();
    const tabs = await page.locator('#aiTabs .ai-tab').evaluateAll(list => list.map(el => el.id));
    expect(tabs.length).toBeGreaterThanOrEqual(5);
    for (const id of tabs) {
      await page.click('#' + id);
      seen[id] = await page.evaluate(measure);
    }
    await page.click('#aiTabChat');
    await page.locator('.pane-tab[data-pane="axes"]').click();
    await page.click('#railTabPlan');
    seen.plan = await page.evaluate(measure);
    await page.click('#railTabAxes');
    await page.evaluate(() => { document.querySelectorAll('#leftRail details').forEach(el => { el.open = true; }); });
    seen.axes = await page.evaluate(measure);
    await page.locator('.pane-tab[data-pane="out"]').click();
    seen.out = await page.evaluate(measure);
    for (const key of Object.keys(seen)) expect(seen[key], key).toEqual(CLEAN);
    /* 축 보기(칩)도 손가락으로 고를 만한 높이 */
    await page.locator('.pane-tab[data-pane="axes"]').click();
    const chip = await page.locator('#slots .opt').first().boundingBox();
    expect(chip.height).toBeGreaterThanOrEqual(40);
    expect(errors).toEqual([]);
  });

  test(`휴대폰 ${size.width}px: 대화 입력창은 글 쓰는 칸이 한 줄을 통째로 쓰고, 사진·보내기 단추는 그 아래 줄에 있다`, async ({ page }) => {
    await page.setViewportSize(size);
    await openMaker(page);
    await page.locator('.pane-tab[data-pane="make"]').click();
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
  test(`휴대폰 ${size.width}px: 기획 대화는 화면을 꽉 채운다 — 입력창이 아래 탭바 바로 위에 붙고 그 사이에 빈칸이 없다`, async ({ page }) => {
    /* 2026-12-09 사용자 지적: "기획대화 보면 꽉 채우면 되는데 빈칸이 왜 필요해?" — 대화창이 남는 높이를 다 쓴다 */
    await page.setViewportSize(size);
    await openMaker(page);
    await page.locator('.pane-tab[data-pane="make"]').click();
    await page.click('#aiTabChat');
    const fill = () => page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      return {
        gap: Math.round(box('.pane-tabs').top - box('#aiChatComposer').bottom),          // 입력창 ~ 탭바
        logToInput: Math.round(box('#aiChatComposer').top - box('#aiChatLog').bottom),      // 대화창 ~ 입력창 (겹치지 않는다)
        log: Math.round(box('#aiChatLog').height),
        pageScrolls: document.documentElement.scrollHeight > window.innerHeight + 1
      };
    });
    const empty = await fill();
    expect(empty.gap).toBeGreaterThanOrEqual(0);
    expect(empty.gap).toBeLessThanOrEqual(56);          // 전에는 200px 가까이 비어 있었다
    expect(empty.logToInput).toBeGreaterThanOrEqual(0);
    expect(empty.log).toBeGreaterThan(size.height - 154 - 61 - 320);
    expect(empty.pageScrolls).toBe(false);
    /* 다른 탭은 그대로 (꽉 채우기는 기획 대화만) — 돌아와도 다시 꽉 찬다 */
    await page.click('#aiTabMusic');
    await page.click('#aiTabChat');
    expect(await fill()).toEqual(empty);
  });

  test(`휴대폰 ${size.width}px: 머리말은 두 줄(로고·단추 한 줄 + 탭)이고, 단추 넷이 옆으로 밀지 않고 다 보인다`, async ({ page }) => {
    /* 2026-12-09 사용자 요청 "머리말도 줄여줘" — 전에는 제목·단추·탭 세 줄로 154px */
    await page.setViewportSize(size);
    await openMaker(page);
    const r = await page.evaluate(() => {
      const box = el => el.getBoundingClientRect();
      const actions = document.querySelector('.header-actions');
      const buttons = Array.from(actions.querySelectorAll(':scope > .btn, :scope > .preset-wrap > .btn'));
      const top = box(buttons[0]).top;
      return {
        height: Math.round(box(document.querySelector('header')).height),
        count: buttons.length,
        oneRow: buttons.every(el => Math.abs(box(el).top - top) < 1) && Math.abs(box(document.querySelector('header .logo-mark')).top - top) < 30,
        allShown: buttons.every(el => box(el).left >= 0 && box(el).right <= window.innerWidth + 1 && box(el).height >= 43.5 && box(el).width >= 43.5),
        scrolls: actions.scrollWidth > actions.clientWidth + 1,
        tabsBelow: box(document.getElementById('aiTabs')).top >= box(buttons[0]).bottom,
        sideways: document.documentElement.scrollWidth > window.innerWidth + 1
      };
    });
    expect(r.height).toBeLessThanOrEqual(110);
    expect(r).toMatchObject({ count: 4, oneRow: true, allShown: true, scrolls: false, tabsBelow: true, sideways: false });
    /* 줄어든 단추도 그대로 동작한다: 프리셋 목록이 화면 안에 뜬다 */
    await page.click('#presetBtn');
    const pop = await page.locator('#presetPop').boundingBox();
    expect(pop.x).toBeGreaterThanOrEqual(0);
    expect(pop.x + pop.width).toBeLessThanOrEqual(size.width);
    expect(pop.y + pop.height).toBeLessThanOrEqual(size.height);
  });

  test(`휴대폰 ${size.width}px: 알림 말풍선은 화면 위쪽에 떠서 입력창·아래 단추를 가리지 않고, 긴 알림도 화면 밖으로 나가지 않는다`, async ({ page }) => {
    /* 2026-12-09 사용자 요청 — 전에는 아래 탭바 바로 위에 떠서 입력창·「이대로 만들기」를 몇 초씩 가렸다 */
    await page.setViewportSize(size);
    await openMaker(page);
    await page.locator('.pane-tab[data-pane="make"]').click();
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
          covers: ['#aiChatComposer', '#aiChatSendBtn', '.pane-tabs'].filter(hits),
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
    await page.locator('.pane-tab[data-pane="make"]').click();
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
      toastBottom: px('#toast', 'bottom'), toastTop: px('#toast', 'top') === 'auto' || parseFloat(px('#toast', 'top')) > 200
    };
  });
  expect(r).toEqual({ chatFont: '14px', keyFont: '12px', btnTall: false, chipTall: false, iconW: '38px', oneRow: true, title: true, toastBottom: '30px', toastTop: true, suggestMax: 'none' });
});
