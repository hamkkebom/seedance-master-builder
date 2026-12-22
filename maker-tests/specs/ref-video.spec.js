import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMaker, blockNetwork, passGate, collectErrors, writeVariant, MAKER_FILE, chooseChineseHappyWan, writeStoryBeforeMake } from './helpers.js';

test.beforeEach(({ page }) => writeStoryBeforeMake(page));   // 빈 양식으로는 만들 수 없다

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/*
 * 🎬 참고 영상 (Happy Wan @视频N) — 2026-12-16
 * 사용자가 붙인 영상을 Happy Wan 참고 재료로: 쓰임(카메라만 · 동작만 · 색·빛만 · 직접)을 고르면 参考素材绑定 에 @视频N 줄이 들어가고,
 * 「영상 만들기」가 그 파일을 함께 보낸다 (PC 도우미 9판 · 팀 영상 서버 'ref-video'). Seedance · MAGI-2 글은 그대로.
 * 공식 가이드 引用参考素材 원문 표: 只参考运镜 「镜头 2 参考 @视频1 中第 2 至 5 秒的运镜，拍摄主体换成一杯咖啡」 · 只参考动作 「女主的递伞动作参考 @视频1，不参考视频中的人物、场景和原声」
 * 공식 API 한계: 한 개 2~45초 · 모두 45초 이하 · 10개까지.
 * 진짜 도우미 · 서버 · Higgsfield 는 부르지 않는다 (가짜 응답) — 크레딧을 쓰지 않는다
 */
const HELPER = 'http://127.0.0.1:8766';
const SRV = 'https://video-server-production-48af057e.up.railway.app';
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const WEB = 'http://localhost:5500/seedance-master-builder.html';
const CODE = 'K7M2Q9XA';
const TOKEN = 'mk1.9999999999999.' + 'c'.repeat(64);

/* 진짜 영상은 아니지만 MP4 앞머리(ftyp · moov/mvhd)는 진짜와 같은 파일 — 길이(초)를 mvhd 에 적는다 */
function fakeMp4(seconds, pad = 64) {
  const ftyp = Buffer.from('00000014667479706d703432000000006d703432', 'hex');
  const mvhd = Buffer.alloc(108);
  mvhd.writeUInt32BE(108, 0); mvhd.write('mvhd', 4, 'latin1');
  mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(Math.round(seconds * 1000), 24);
  const moov = Buffer.concat([Buffer.alloc(8), mvhd]);
  moov.writeUInt32BE(moov.length, 0); moov.write('moov', 4, 'latin1');
  return Buffer.concat([ftyp, moov, Buffer.alloc(pad)]);
}
const mp4File = (name, seconds) => ({ name, mimeType: 'video/mp4', buffer: fakeMp4(seconds) });

/* 페이지 안에서 파일을 만들어 붙인다 (상자 input 을 거치지 않고 한계 검사만 볼 때) */
const addInPage = (page, list) => page.evaluate(async items => {
  const make = (seconds, name, type) => {
    const buf = new Uint8Array(24 + 116 + 64);
    const v = new DataView(buf.buffer);
    const put = (at, s) => { for (let i = 0; i < s.length; i++) buf[at + i] = s.charCodeAt(i); };
    v.setUint32(0, 24); put(4, 'ftypmp42'); put(16, 'mp42');
    v.setUint32(24, 116); put(28, 'moov'); v.setUint32(32, 108); put(36, 'mvhd');
    v.setUint32(52, 1000); v.setUint32(56, Math.round(seconds * 1000));
    return new File([buf], name, { type: type || 'video/mp4' });
  };
  return window.SeedanceRefVideos.add(items.map(i => make(i.seconds, i.name, i.type)));
}, list);

async function useDrama(page) {
  await page.evaluate(() => { const pr = BUILTIN_PRESETS.find(i => i.id === 'drama'); applySelection({ axes: pr.basic }); });
  if (await page.locator('#outGatePeek').isVisible()) await page.click('#outGatePeek');
}
const hwText = page => page.evaluate(() => { renderPrompt(); return lastPromptCn; });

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
async function fakeHelper(page, helper = {}) {   // helper.version 은 시험 도중 바꿀 수 있다
  const sent = { generate: [], costs: [] };
  await page.route(`${HELPER}/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const paired = req.headers()['x-helper-token'] === CODE;
    const ok = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return ok({ ok: true, app: 'seedance-hf-helper', version: helper.version || 9, cli: true, paired });
    if (path === '/pair-confirm') return ok({ code: CODE });
    if (!paired) return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"x"}' });
    if (path === '/account') return ok({ signedIn: true, plan: 'team', credits: 500, usedToday: 1, dailyLimit: 30, account: 'te***@team.com', locked: true, lockedAccount: 'te***@team.com', accountOk: true });
    if (path === '/list') return ok({ items: [] });
    if (path === '/cost') { sent.costs.push(Object.fromEntries(new URL(req.url()).searchParams)); return ok({ credits: 10 }); }
    if (path === '/generate') { sent.generate.push(JSON.parse(req.postData() || '{}')); return ok({ id: 'job-1', status: 'queued' }); }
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

/* ---------- 프롬프트 줄 ---------- */

test('카메라만: 붙이고 쓰임을 고르면 参考素材绑定 에 공식 표 그대로의 @视频1 줄 — 컷 · 구간 · 바꿀 주체 · 따르지 않을 것', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  await useDrama(page);
  const before = await hwText(page);
  expect(before).not.toContain('@视频');
  await page.click('#aiTabChat');
  await expect(page.locator('#rvChatBox')).toBeHidden();                 // 붙이기 전에는 대화 칸에 없다
  await page.setInputFiles('#rvFormBox .rv-file', mp4File('take.mp4', 12));
  const box = page.locator('#rvChatBox');
  await expect(box).toBeVisible();
  await expect(box.locator('.rv-tag')).toHaveText('@视频1');
  await expect(box).toContainText('take.mp4 · 12초');
  await box.locator('.rv-shots').fill('2');
  await box.locator('.rv-from').fill('2');
  await box.locator('.rv-to').fill('5');
  await box.locator('.rv-target').fill('一杯咖啡');
  const line = '@视频1：镜头 2 参考@视频1中第2至5秒的运镜，拍摄主体换成一杯咖啡，不参考视频中的人物、场景和原声。';
  await expect(box.locator('.rv-line')).toHaveText(line);
  await expect.poll(() => hwText(page)).toContain(`\n参考素材绑定\n${line}\n`);
  const text = await hwText(page);
  expect(text.indexOf('参考素材绑定')).toBeLessThan(text.indexOf('整体设定'));   // 공식 차례: 概要 → 参考素材绑定 → 整体设定
  expect(text.indexOf('概要：')).toBeLessThan(text.indexOf('参考素材绑定'));
  /* 다른 칸(세부 조정)에도 같은 값 */
  await expect(page.locator('#rvFormBox .rv-shots')).toHaveValue('2');
  expect(errors).toEqual([]);
});

test('동작만 · 색·빛만 · 직접 적기: 쓰임마다 공식 낱말, 따르지 않을 것은 고른 것만, 영상을 빼면 줄도 빠진다', async ({ page }) => {
  await openMaker(page);
  await useDrama(page);
  await page.click('#aiTabChat');
  await page.setInputFiles('#rvFormBox .rv-file', mp4File('walk.mp4', 6));
  const box = page.locator('#rvChatBox');
  await box.locator('.rv-use').selectOption('motion');
  await box.locator('.rv-target').fill('女主');
  await expect(box.locator('.rv-line')).toHaveText('@视频1：女主的动作参考@视频1，不参考视频中的人物、场景和原声。');   // 원문 只参考动作
  await box.locator('input[data-ex="sound"]').uncheck();
  await expect(box.locator('.rv-line')).toHaveText('@视频1：女主的动作参考@视频1，不参考视频中的人物和场景。');
  await box.locator('.rv-use').selectOption('style');
  await expect(box.locator('.rv-line')).toHaveText('@视频1：只参考@视频1的色调与光影，不参考视频中的人物和场景。');   // 원문 只参考风格
  await box.locator('.rv-use').selectOption('free');
  await box.locator('.rv-text').fill('镜头 3 中女主的表情参考视频1');
  await expect(box.locator('.rv-line')).toHaveText('@视频1：镜头 3 中女主的表情参考@视频1，不参考视频中的人物和场景。');
  await expect.poll(() => hwText(page)).toContain('@视频1：镜头 3 中女主的表情参考@视频1，不参考视频中的人物和场景。');
  await box.locator('.rv-x').click();
  await expect(box).toBeHidden();
  await expect.poll(() => hwText(page)).not.toContain('@视频');
});

test('여러 개는 붙인 차례대로 @视频1 · @视频2, Seedance · MAGI-2 글에는 【参考素材】 视频N 줄 — 나머지는 한 글자도 같다', async ({ page }) => {
  await openMaker(page);
  await useDrama(page);
  const seed = await page.evaluate(() => { setMakerTool('seedance_2_5', { source: 'picker' }); renderPrompt(); return lastPromptCn; });
  const magi = await page.evaluate(() => { setMakerTool('magi_2', { source: 'picker' }); renderPrompt(); return lastPromptCn; });
  expect(await addInPage(page, [{ name: 'a.mp4', seconds: 5 }, { name: 'b.mov', seconds: 7, type: 'video/quicktime' }])).toEqual([]);
  const added = ['【参考素材】视频1：参考视频1的运镜，不参考视频中的人物、场景和原声。', '【参考素材】视频2：参考视频2的运镜，不参考视频中的人物、场景和原声。'];
  for (const [id, before] of [['seedance_2_5', seed], ['magi_2', magi]]) {
    const rows = (await page.evaluate(tool => { setMakerTool(tool, { source: 'picker' }); renderPrompt(); return lastPromptCn; }, id)).split('\n');
    const at = rows.indexOf(added[0]);
    expect(rows[at - 1]).toMatch(/^【生成目标】/);                       // 생성 목표 바로 다음
    expect(rows[at + 1]).toBe(added[1]);
    expect(rows.filter(row => !added.includes(row)).join('\n')).toBe(before);
  }
  const hw = await page.evaluate(() => { setMakerTool('happy_wan', { source: 'picker' }); renderPrompt(); return lastPromptCn; });
  expect(hw).toContain('\n@视频1：参考@视频1的运镜，不参考视频中的人物、场景和原声。\n@视频2：参考@视频2的运镜，不参考视频中的人物、场景和原声。\n');
});

test('한계: MP4·MOV만 · 한 개 2~45초 · 모두 45초 · 10개 — 넘으면 붙이지 않고 까닭을 알린다', async ({ page }) => {
  await openMaker(page);
  await page.click('#aiTabChat');
  let errs = await addInPage(page, [{ name: 'short.mp4', seconds: 1.5 }]);
  expect(errs[0]).toContain('2~45초');
  errs = await addInPage(page, [{ name: 'long.mp4', seconds: 46 }]);
  expect(errs[0]).toContain('2~45초');
  errs = await addInPage(page, [{ name: 'clip.webm', seconds: 5, type: 'video/webm' }]);
  expect(errs[0]).toContain('MP4 · MOV');
  errs = await addInPage(page, [{ name: 'a.mp4', seconds: 30 }, { name: 'b.mp4', seconds: 16 }]);
  expect(errs).toHaveLength(1);
  expect(errs[0]).toContain('합쳐 45초');
  expect(await page.evaluate(() => window.SeedanceRefVideos.count())).toBe(1);
  await expect(page.locator('#rvChatBox .rv-note')).toContainText('합쳐 45초');
  await page.evaluate(() => window.SeedanceRefVideos.clear());
  errs = await addInPage(page, Array.from({ length: 11 }, (_, i) => ({ name: `c${i}.mp4`, seconds: 2 })));
  expect(errs).toHaveLength(1);                                          // 11번째만 개수로 (2초씩 10개 = 20초)
  expect(errs[0]).toContain('10개까지');
  expect(await page.evaluate(() => window.SeedanceRefVideos.count())).toBe(10);
});

test('보낼 때: 앞 편 영상이 붙으면 참고 영상은 @视频2 부터 · 앞 편 15초까지 합쳐 45초 · 붙인 것보다 많은 번호는 막는다', async ({ page }) => {
  await openMaker(page);
  expect(await addInPage(page, [{ name: 'a.mp4', seconds: 31 }])).toEqual([]);
  const r = await page.evaluate(async () => {
    const rv = window.SeedanceRefVideos;
    const base = '概要：一段短片。\n参考素材绑定\n@视频1：参考@视频1的运镜，不参考视频中的人物、场景和原声。\n整体设定\n场景：夜\n分镜设计\n镜头 1（0:00–0:05）走。';
    const chained = window.SeedancePartChain.withPrevLine(base, 1, 15);
    const out = { renumbered: rv.renumber(chained, true), noPrev: rv.renumber(rv.renumber(chained, true).replace(/^@视频1：第1段[^\n]*\n/m, ''), false) };
    out.overPrev = rv.check(chained, 15);
    out.ok = rv.check(base, 0);
    out.tooMany = rv.check(base + '\n@视频2：参考@视频2的运镜。', 0);
    const sent = await rv.payload(base, { prevSeconds: 0 });
    out.videos = sent.videos.map(v => v.slice(0, 22));
    out.none = (await rv.payload('概要：一段短片。', {})).videos.length;
    return out;
  });
  expect(r.renumbered).toMatch(/\n@视频1：第1段成片的最后15秒。[^\n]*\n@视频2：参考@视频2的运镜/);
  expect(r.noPrev).toContain('\n@视频1：参考@视频1的运镜');
  expect(r.overPrev).toContain('앞 편 이음 15초 포함');
  expect(r.ok).toBe('');
  expect(r.tooMany).toContain('붙인 영상은 1개');
  expect(r.videos).toEqual(['data:video/mp4;base64,']);
  expect(r.none).toBe(0);                                                // 글에 참고 영상이 없으면 붙인 영상도 보내지 않는다
});

/* ---------- 만들기 ---------- */

test('PC 도우미 9판: 만들기 창에 참고 영상이 보이고, Happy Wan 요청에 영상 파일(refVideos)과 @视频1 줄이 함께 간다 · 값도 영상 수로 묻는다', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page, { version: 9 }); });
  await pair(page);
  await useDrama(page);
  await page.setInputFiles('#rvFormBox .rv-file', mp4File('take.mp4', 8));
  await expect.poll(() => hwText(page)).toContain('@视频1：');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await expect(page.locator('#rvDialogBox')).toBeVisible();
  await expect(page.locator('#rvDialogBox .rv-tag')).toHaveText('@视频1');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await expect.poll(() => sent.costs.some(q => q.model === 'happy_wan' && q.videos === '1')).toBe(true);
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  const body = sent.generate[0];
  expect(body.model).toBe('happy_wan');
  expect(body.prompt).toContain('\n参考素材绑定\n@视频1：参考@视频1的运镜，不参考视频中的人物、场景和原声。\n');
  expect(body.refVideos).toHaveLength(1);
  expect(body.refVideos[0].startsWith('data:video/mp4;base64,')).toBe(true);
  expect(Buffer.from(body.refVideos[0].split(',')[1], 'base64').equals(fakeMp4(8))).toBe(true);   // 파일 그대로
});

test('다섯 도구의 한도 표 — 넘는 영상은 그 도구 이름으로 알리고, 글에 부른 번호대로 센다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const rv = window.SeedanceRefVideos, list = rv.list, L = window.SeedanceRefLimits;
    const flat = Object.fromEntries(Object.entries(L).map(([id, row]) => [id, ['video', 'audio'].map(k => [row[k].count, row[k].min, String(row[k].max), String(row[k].total)])]));
    return { flat, skillTop: rv.need('Walk like @Video2.', true), skillPrev: rv.renumber('Walk like @Video2.', true, true), formLow: rv.need('Walk like @Video2.'),
      zh: rv.need('参考视频2的动作。', true), zhPrev: rv.renumber('【参考素材】视频1是第1段成片的最后15秒。\n参考视频2的动作。', true, true), zhPlain: rv.need('参考视频1的动作。') };
  });
  expect(out.flat).toEqual({
    happy_wan: [[10, 2, '45', '45'], [10, 2, '45', '45']], seedance_2_5: [[10, 2, '30', '30'], [10, 2, '30', '30']],
    magi_2: [[5, 2, '30', '30'], [5, 2, '30', '30']], muse_video_2_0: [[5, 4, '30', '30'], [5, 0, 'Infinity', 'Infinity']],
    kling_4_5_preview: [[0, 0, 'Infinity', 'Infinity'], [0, 0, 'Infinity', 'Infinity']]   // 받지 않는다
  });
  expect(out).toMatchObject({ skillTop: 1, skillPrev: 'Walk like @Video2.', formLow: 1, zh: 1, zhPrev: '【参考素材】视频1是第1段成片的最后15秒。\n参考视频2的动作。', zhPlain: 0 });
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker' }));
  expect((await addInPage(page, [{ name: 'a.mp4', seconds: 20 }, { name: 'b.mp4', seconds: 12 }]))[0]).toContain('30초까지예요 (Seedance 2.5)');
  await page.evaluate(() => { window.SeedanceRefVideos.clear(); setMakerTool('magi_2', { source: 'picker' }); });
  const errs = await addInPage(page, [{ name: 'a.mp4', seconds: 20 }, { name: 'b.mp4', seconds: 12 }]);
  expect(errs[0]).toContain('30초까지예요 (MAGI-2)');
});

test('만들기 창: 도우미 옛 판(8)은 참고 영상을 못 받는다고 막고, Seedance 2.5 를 골라도 새 판을 알린다 · 창에서 붙여도 글에 들어간다', async ({ page }) => {
  let sent;
  await openWebMaker(page, async () => { sent = await fakeHelper(page, { version: 8 }); });
  await pair(page);
  await useDrama(page);
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.setInputFiles('#rvDialogBox .rv-file', mp4File('take.mp4', 8));   // 창 안에서 붙인다
  await expect(page.locator('#hfWarn')).toContainText('새 판 도우미');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.check('input[name="hfModel"][value="seedance_2_5"]', { force: true });
  await page.click('#hfRetool button:has-text("그대로 보내기")');   // 형식이 다르다는 물음이 먼저 — 그대로 보내도
  await expect(page.locator('#hfWarn')).toContainText('Seedance 2.5에 참고 영상을 보내려면 새 판 도우미가 필요해요');
  expect(sent.generate).toHaveLength(0);
});

test('만들기 창: Seedance 글도 붙인 영상을 视频1 로 부르고 보낸다 — 진짜 얼굴 안내는 보이되 막지 않는다 · 값도 영상 수로 · 예전 도우미(12)는 새 판 안내', async ({ page }) => {
  let sent;
  const helper = { version: 12 };
  await openWebMaker(page, async () => { sent = await fakeHelper(page, helper); });
  await pair(page);
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker' }));
  await useDrama(page);
  await addInPage(page, [{ name: 'a.mp4', seconds: 5 }]);
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="seedance_2_5"]')).toBeChecked();
  await expect(page.locator('#hfWarn')).toContainText('Seedance 2.5에 참고 영상을 보내려면 새 판 도우미가 필요해요');
  await expect(page.locator('#hfGo')).toBeDisabled();
  await page.click('#hfCancel');
  helper.version = 13;
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await page.evaluate(() => setMakerTool('seedance_2_5', { source: 'picker' }));
  await useDrama(page);
  await expect.poll(() => hwText(page)).toContain('【参考素材】视频1：');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#rvDialogBox .rv-face')).toContainText('진짜 사람 얼굴');
  await expect.poll(() => sent.costs.some(q => q.model === 'seedance_2_5' && q.videos === '1')).toBe(true);
  await expect(page.locator('#hfGo')).toBeEnabled();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(sent.generate[0].model).toBe('seedance_2_5');
  expect(sent.generate[0].refVideos).toHaveLength(1);
  expect(sent.generate[0].prompt).toContain('【参考素材】视频1：参考视频1的运镜');
});

/* 팀 영상 서버 — server-mode.spec 의 가짜 서버를 줄인 것 */
async function fakeServer(page, features) {
  const st = { generate: [], costs: [] };
  await page.route(`${SRV}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const ok = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const good = req.headers()['x-helper-token'] === TOKEN;
    if (url.pathname === '/health') return ok({ ok: true, app: 'seedance-hf-helper', server: true, version: 6, features, cli: true, ready: true, notice: '', problems: [], paired: good, auth: good ? 'ok' : 'none', serverTime: Date.now() });
    if (!good) return ok({ error: 'x', code: 'pass_expired' }, 401);
    if (url.pathname === '/account') return ok({ signedIn: true, plan: 'team', credits: 4645, account: 'me***@gmail.com', locked: true, lockedAccount: 'me***@gmail.com', accountOk: true, activeAccount: 'main', accountCount: 1, workspace: '', workspaceError: '', usedToday: 3, dailyLimit: 30, secondsToday: 40, dailySeconds: 600, scope: 'team' });
    if (url.pathname === '/list') return ok({ items: [], usedToday: 3, dailyLimit: 30 });
    if (url.pathname === '/cost') { st.costs.push(Object.fromEntries(url.searchParams)); return ok({ credits: 45 }); }
    if (url.pathname === '/generate') { st.generate.push(JSON.parse(req.postData() || '{}')); return ok({ id: 'job-new', status: 'queued' }); }
    return ok({ error: '없는 경로입니다.', code: 'not_found' }, 404);
  });
  return st;
}
async function openWithPassword(page, features) {
  await blockNetwork(page);
  const st = await fakeServer(page, features);
  await page.route(`${HELPER}/**`, route => route.abort());
  const html = readFileSync(MAKER_FILE, 'utf8');
  await page.route(WEB, route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }); window.SeedanceHelperGateTest = true; window.SeedanceTestPollMs = 300; window.SeedanceTestLocalAccess = () => 'prompt'; });
  await page.route(`${PROXY}/login`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expiresAt: Date.now() + 3600000, gemini: true }) }));
  await page.goto(WEB);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await page.click('#gateTeam'); await page.fill('#gatePw', '0000');
  await page.click('#gateGo');
  await expect(page.locator('#keyGate')).toBeHidden();
  await page.waitForFunction(() => window.SeedanceHF && window.SeedanceHF.connected);
  await page.click('#aiTabChat');
  return st;
}

test('팀 영상 서버(ref-video): 같은 요청 모양으로 영상을 보낸다 · ref-video 를 모르는 서버면 막는다', async ({ page }) => {
  const st = await openWithPassword(page, ['video', 'board', 'board-ref', 'happy-wan', 'prev-ref', 'ref-video']);
  await useDrama(page);
  await page.setInputFiles('#rvFormBox .rv-file', mp4File('take.mp4', 10));
  await expect.poll(() => hwText(page)).toContain('@视频1：');
  await page.click('#hfMakeBtn');
  await expect(page.locator('input[name="hfModel"][value="happy_wan"]')).toBeChecked();
  await page.click('#hfGo');
  await expect(page.locator('#hfConfirm')).toBeHidden();
  expect(st.generate[0].refVideos).toHaveLength(1);
  expect(st.generate[0].prompt).toContain('@视频1：参考@视频1的运镜');
});

test('팀 영상 서버(ref-video 없음): 참고 영상이 든 글은 만들지 않고 관리자에게 알리라고 한다', async ({ page }) => {
  const st = await openWithPassword(page, ['video', 'board', 'board-ref', 'happy-wan', 'prev-ref']);
  await useDrama(page);
  await page.setInputFiles('#rvFormBox .rv-file', mp4File('take.mp4', 10));
  await expect.poll(() => hwText(page)).toContain('@视频1：');
  await page.click('#hfMakeBtn');
  await expect(page.locator('#hfWarn')).toContainText('팀 영상 서버가 Happy Wan의 참고 영상을 아직 받지 못해요');
  await expect(page.locator('#hfGo')).toBeDisabled();
  expect(st.generate).toHaveLength(0);
});

/* ---------- 대화 📎 · 지우기 · 격리 ---------- */

test('대화 📎 로 영상을 붙이면 참고 영상으로도 쓸지 묻고, 「참고 영상으로 쓰기」면 @视频1 로 붙는다 · 새 대화에서 지운다', async ({ page }) => {
  await openMaker(page);
  await page.click('#aiTabChat');
  await page.setInputFiles('#aiChatFile', mp4File('scene.mp4', 9));
  const box = page.locator('#rvChatBox');
  await expect(box.locator('.rv-offer')).toContainText('「scene.mp4」을 Happy Wan 참고 영상(@视频)으로도 쓸까요?');
  await box.locator('.rv-offer button:has-text("참고 영상으로 쓰기")').click();
  await expect(box.locator('.rv-tag')).toHaveText('@视频1');
  await expect(box.locator('.rv-offer')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:chat-reset')));
  await expect(box).toBeHidden();
  expect(await page.evaluate(() => window.SeedanceRefVideos.count())).toBe(0);
});

test('대화 📎: Seedance 로 쓰는 중에도 묻고 视频1 로 붙인다', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('seedance.videoTool.v2', 'seedance_2_5'));
  await openMaker(page);
  await page.click('#aiTabChat');
  await page.setInputFiles('#aiChatFile', mp4File('scene.mp4', 9));
  const box = page.locator('#rvChatBox');
  await expect(box.locator('.rv-offer')).toContainText('「scene.mp4」을 Seedance 2.5 참고 영상(视频)으로도 쓸까요?');
  await box.locator('.rv-offer button:has-text("참고 영상으로 쓰기")').click();
  await expect(box.locator('.rv-tag')).toHaveText('视频1');
  await expect(box.locator('.rv-face')).toContainText('Seedance 2.5는 진짜 사람 얼굴이 나오는 참고 영상을 받지 않아요');
});

test('새로 고침해도 붙인 영상과 쓰임이 남고, 로그아웃하면 지운다', async ({ page }) => {
  await openWebMaker(page);
  await useDrama(page);
  await page.click('#aiTabChat');
  await page.setInputFiles('#rvFormBox .rv-file', mp4File('keep.mp4', 7));
  await page.locator('#rvChatBox .rv-use').selectOption('style');
  await page.waitForTimeout(400);                                        // 저장(0.2초 뒤)
  await page.reload();
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await expect.poll(() => page.evaluate(() => window.SeedanceRefVideos.list())).toEqual([expect.objectContaining({ name: 'keep.mp4', use: 'style', seconds: 7 })]);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('seedance:logout')));
  expect(await page.evaluate(() => window.SeedanceRefVideos.count())).toBe(0);
});

test('격리: 참고 영상 스크립트가 고장 나도 메이커 · 대화 · Happy Wan 글은 그대로 (칸은 숨은 채)', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'ref-video-throws', html =>
    html.replace('const TABLE = window.SeedanceRefLimits || {};', "throw new Error('고장 시험');"));
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  await useDrama(page);
  expect(await page.evaluate(() => typeof window.SeedanceRefVideos)).toBe('undefined');
  const text = await hwText(page);
  expect(text).toContain('\n分镜设计\n');
  expect(text).not.toContain('@视频');
  await page.click('#aiTabChat');
  await expect(page.locator('#aiPanelChat')).toBeVisible();
  for (const id of ['#rvChatBox', '#rvFormBox', '#rvDialogBox']) await expect(page.locator(id)).toBeHidden();
});

test('번호가 아닌 숫자(비율 · 길이)는 참고 영상으로 세지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await page.evaluate(() => {
    const rv = window.SeedanceRefVideos, tags = text => rv.tags(text, true);
    return { off: ['短视频 9:16', '短视频9：16', '视频15秒', '视频 15 秒', '视频24帧', '视频2分钟', '视频1080p', '短视频 16:9。', '竖屏视频9:16，', '视频2分30秒'].map(tags),
      on: ['参考视频2的动作', '视频1：3名女孩', '视频1：参考视频1的运镜', '视频3分别参考', '视频12', '视频1：2至5秒的手部动作。', '视频1：3D动画的运镜', '视频1分镜的节奏', '视频2：25岁女性的动作参考视频1', '视频1：1至3秒的动作'].map(tags),
      chat: ['短视频 9:16', '视频15秒', '参考视频2', '图3：女孩'].map(text => Array.from(text.matchAll(window.SeedanceChatSkill.__test.refs('seedance_2_5')), m => Number(m[2]))) };
  });
  expect(out).toEqual({ off: [[], [], [], [], [], [], [], [], [], []], on: [[2], [1], [1], [3], [12], [1], [1], [1], [1, 2], [1]], chat: [[], [], [2], [3]] });
});

test('부른 영상만 보내고 번호를 빈틈없이 다시 맞춘다 — 스킬 글 · 손으로 고친 글 · 2번부터 적힌 2편의 글', async ({ page }) => {
  await openMaker(page);
  expect(await addInPage(page, [{ name: 'a.mp4', seconds: 3 }, { name: 'b.mp4', seconds: 4 }, { name: 'c.mp4', seconds: 5 }])).toEqual([]);
  const out = await page.evaluate(async () => {
    const rv = window.SeedanceRefVideos;
    const send = async (text, opts) => { const r = await rv.payload(text, opts || {}); return { text: r.text, sec: r.videos.map(v => { const b = atob(v.split(',')[1]); return ((b.charCodeAt(56) << 24) | (b.charCodeAt(57) << 16) | (b.charCodeAt(58) << 8) | b.charCodeAt(59)) / 1000; }) }; };
    return { skill: await send('Like @Video3, then @Video1.', { skill: true }), prev: await send('Like @Video3.', { skill: true, prevSeconds: 5 }), hand: await send('走像@视频3。'), two: await send('走像@视频1和@视频3。'),
      form: await send(rv.bindLines(1).join('\n'), { prevSeconds: 15 }), over: rv.check('走像@视频5。', 0), overSkill: rv.check('Like @Video4.', 0, undefined, undefined, true) };
  });
  expect(out.skill).toEqual({ text: 'Like @Video2, then @Video1.', sec: [3, 5] });
  expect(out.prev).toEqual({ text: 'Like @Video2.', sec: [5] });
  expect(out.hand).toEqual({ text: '走像@视频1。', sec: [5] });
  expect(out.two).toEqual({ text: '走像@视频1和@视频2。', sec: [3, 5] });
  expect(out.form.sec).toEqual([3, 4, 5]);
  expect(out.form.text).toContain('@视频4：');
  expect(out.over).toContain('5번까지 있는데 붙인 영상은 3개');
  expect(out.overSkill).toContain('4번까지 있는데 붙인 영상은 3개');
});
