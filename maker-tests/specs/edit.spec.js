import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectErrors, openMaker, blockNetwork, passGate, writeVariant, chooseSeedance } from './helpers.js';

/* ✂ 편집 탭 — 편집 문서 하나를 사람(끌기·글쇠)과 AI(말)가 같은 명령으로 고치고, 같은 기록으로 되돌린다.
   영상 파일 없이 문서만으로 본다 (재생은 파일이 있어야 해서 여기서 보지 않는다) */
const HULBERT = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hulbert-edit.json'), 'utf8'));
const FAKE_DS_KEY = 'sk-test-edit-1234567890';

async function openEdit(page) {
  await openMaker(page);
  await page.click('#aiTabEdit');
  await page.evaluate(doc => MakerEdit.load(doc), HULBERT);
  await expect(page.locator('#edMeta')).toContainText('자막 26개');
}
const doc = page => page.evaluate(() => MakerEdit.getDoc());
const track = (d, id) => d.tracks.find(item => item.id === id);
const clip = (d, id) => d.tracks.flatMap(item => item.clips).find(item => item.id === id);

test('헐버트 4차 편집이 열린다 — 영상 7개·자막 26개·233초', async ({ page }) => {
  const errors = collectErrors(page);
  await openEdit(page);
  const d = await doc(page);
  expect(track(d, 't-video').clips.map(item => [item.asset, item.start, item.in, item.dur])).toEqual([
    ['v-1편', 0, 0, 45.042], ['v-2편', 45.042, 0, 45.042], ['v-3편', 90.084, 0, 45.042], ['v-4편앞', 135.126, 0, 39],
    ['v-4편끝', 174.126, 0, 45.042], ['v-다리', 219.168, 0, 7], ['v-지도', 226.168, 1, 7]]);
  expect(d.tracks.filter(item => item.kind === 'caption' || item.kind === 'text').reduce((n, item) => n + item.clips.length, 0)).toBe(26);
  await expect(page.locator('#edMeta')).toContainText('3:53.2');
  await expect(page.locator('#edLanes .ed-clip')).toHaveCount(7 + 15 + 26);
  /* 재생선을 자막 위에 두면 그 문구가 화면에 겹쳐 보인다 */
  await page.evaluate(() => MakerEdit.seek(30));
  await expect(page.locator('#edTextLayer .ed-text')).toHaveText('지금, 이 나라엔 없습니다.');
  expect(errors).toEqual([]);
});

test('끌어서 옮기기·끝을 끌어 다듬기·글쇠로 자르기 — 모두 기록에 남고 하나씩 되돌려진다', async ({ page }) => {
  await openEdit(page);
  await page.evaluate(() => { const zoom = document.getElementById('edZoom'); zoom.value = '60'; zoom.dispatchEvent(new Event('input')); MakerEdit.seek(20); document.getElementById('edScroll').scrollLeft = 0; });
  const box = async id => page.locator(`#edLanes .ed-clip[data-clip="${id}"]`).boundingBox();
  /* 1) 자막 조각의 가운데를 왼쪽으로 끈다 */
  let b = await box('s1');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 - 50, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  let d = await doc(page);
  expect(clip(d, 's1').start).toBeLessThan(16.6);
  expect(clip(d, 's1').dur).toBe(3.3);
  const moved = clip(d, 's1').start;
  /* 2) 뒤 끝을 끌어 늘린다 */
  b = await box('s1');
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 20, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
  d = await doc(page);
  expect(clip(d, 's1').start).toBe(moved);
  expect(clip(d, 's1').dur).toBeGreaterThan(3.3);
  /* 3) 영상 조각을 고르고 S — 재생선(20초)에서 둘로 */
  b = await box('c-1편');
  await page.mouse.click(b.x + 30, b.y + b.height / 2);
  await page.keyboard.press('s');
  d = await doc(page);
  expect(track(d, 't-video').clips.slice(0, 2).map(item => [item.start, item.in, item.dur])).toEqual([[0, 0, 20], [20, 20, 25.042]]);
  expect(await page.evaluate(() => MakerEdit.history().map(item => item.by))).toEqual(['사람', '사람', '사람']);
  await expect(page.locator('#edHistory .ed-item')).toHaveCount(3);
  /* 되돌리기 세 번이면 처음 그대로 */
  await page.keyboard.press('Control+z');
  expect(track(await doc(page), 't-video').clips).toHaveLength(7);
  await page.click('#edUndoBtn');
  await page.click('#edUndoBtn');
  expect(await doc(page)).toEqual(await page.evaluate(d0 => { MakerEdit.load(d0); return MakerEdit.getDoc(); }, HULBERT));
});

test('자막 고치기 칸에서 문구를 바꾸면 문서와 화면에 반영된다', async ({ page }) => {
  await openEdit(page);
  await page.evaluate(() => { const zoom = document.getElementById('edZoom'); zoom.value = '60'; zoom.dispatchEvent(new Event('input')); MakerEdit.seek(17); });
  await page.locator('#edLanes .ed-clip[data-clip="s1"]').click();
  await expect(page.locator('#edCapText')).toHaveValue('나리는 이 나라 사람도 아니신데…');
  await page.fill('#edCapText', '나리는 조선 사람도 아니신데…');
  await page.locator('#edCapText').blur();
  expect(clip(await doc(page), 's1').text).toBe('나리는 조선 사람도 아니신데…');
  await expect(page.locator('#edTextLayer .ed-text')).toHaveText('나리는 조선 사람도 아니신데…');
  await page.click('#edUndoBtn');
  await expect(page.locator('#edTextLayer .ed-text')).toHaveText('나리는 이 나라 사람도 아니신데…');
});

test('말로 고치기 — AI가 준 명령이 같은 길로 적용되고, 되돌리기 한 번으로 통째로 돌아온다', async ({ page }) => {
  await openEdit(page);
  let sent = null;
  await page.route('https://api.deepseek.com/**', async route => {
    sent = JSON.parse(route.request().postData());
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      reply: '3번 자막 문구를 바꾸고 배경소리를 30%로 켰습니다.',
      commands: [{ cmd: 'editCaption', clip: 's3', text: '이 문을 지킬 힘이 없습니다.' }, { cmd: 'setVolume', track: 't-bg', volume: 0.3 }]
    }) } }] }) });
  });
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.fill('#edAiInput', "3번 자막을 '이 문을 지킬 힘이 없습니다.'로 바꾸고 배경소리 줄을 30%로 켜 줘");
  await page.click('#edAiBtn');
  await expect(page.locator('#edStatus')).toHaveAttribute('data-state', 'ok');
  /* AI에게는 문서 전체와 명령 설명서가 간다 */
  expect(sent.messages[0].content).toContain('editCaption');
  expect(JSON.parse(sent.messages[1].content).편집문서.tracks).toHaveLength(7);
  let d = await doc(page);
  expect(clip(d, 's3').text).toBe('이 문을 지킬 힘이 없습니다.');
  expect(track(d, 't-bg').volume).toBe(0.3);
  expect(await page.evaluate(() => MakerEdit.history().map(item => item.by))).toEqual(['AI']);
  await expect(page.locator('#edHistory .ed-who')).toHaveText('AI');
  await expect(page.locator('#edAiReply')).toContainText('배경소리를 30%로');
  await page.click('#edUndoBtn');
  d = await doc(page);
  expect(clip(d, 's3').text).toBe('이 문을 지킬 힘이…');
  expect(track(d, 't-bg').volume).toBe(0);
  expect(await page.evaluate(() => AITabs.isBusy())).toBe(false);
});

test('말로 고치기 — AI가 안 되는 명령을 주면 이유를 알려 다시 받고, 그래도 안 되면 문서는 그대로다', async ({ page }) => {
  await openEdit(page);
  const answers = [
    { reply: '옮겼습니다.', commands: [{ cmd: 'moveClip', clip: 's2', start: 17 }] },                 // 1번 자막과 겹친다
    { reply: '옮겼습니다.', commands: [{ cmd: 'moveClip', clip: 's2', start: 20.0 }] }                // 고쳐 온 것
  ];
  const bodies = [];
  await page.route('https://api.deepseek.com/**', async route => {
    bodies.push(JSON.parse(route.request().postData()));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(answers[bodies.length - 1] || { reply: '', commands: [{ cmd: 'eraseEverything' }] }) } }] }) });
  });
  await page.fill('#aiApiKey', FAKE_DS_KEY);
  await page.fill('#edAiInput', '2번 자막을 조금 앞으로');
  await page.click('#edAiBtn');
  await expect(page.locator('#edStatus')).toHaveAttribute('data-state', 'ok');
  expect(bodies).toHaveLength(2);
  expect(bodies[1].messages[3].content).toContain('겹칩니다');
  expect(clip(await doc(page), 's2').start).toBe(20);
  /* 두 번 다 안 되는 명령이면 아무것도 바뀌지 않는다 */
  const before = await doc(page);
  await page.fill('#edAiInput', '다 지워 줘');
  await page.click('#edAiBtn');
  await expect(page.locator('#edStatus')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#edStatus')).toContainText('모르는 명령');
  await expect(page.locator('#edStatus')).not.toContainText(FAKE_DS_KEY);
  expect(await doc(page)).toEqual(before);
  await expect(page.locator('#edAiBtn')).toBeEnabled();
});

test('명령 — 넣기·구간 잘라내기·소리 크기, 그리고 안 되는 일은 문서를 건드리지 않는다', async ({ page }) => {
  await openEdit(page);
  const result = await page.evaluate(() => {
    const out = {};
    const before = JSON.stringify(MakerEdit.getDoc());
    const tryRun = command => { try { MakerEdit.run(command); return 'ok'; } catch (error) { return error.message; } };
    out.overlap = tryRun({ cmd: 'addClip', track: 't-video', asset: 'v-지도', start: 10 });
    out.tooLong = tryRun({ cmd: 'trimClip', clip: 'c-4편앞', end: 135.126 + 60 });
    out.wrongLane = tryRun({ cmd: 'moveClip', clip: 's1', track: 't-video' });
    out.unknown = tryRun({ cmd: 'nope' });
    out.dupId = tryRun({ cmd: 'addCaption', id: 't-video', text: '겹침', start: 1, end: 2 });
    out.dupSplit = tryRun({ cmd: 'splitClip', clip: 'c-1편', at: 10, newId: 's1' });
    out.farAway = tryRun({ cmd: 'moveClip', clip: 's1', start: 1e12 });
    out.protoAsset = tryRun({ cmd: 'addClip', track: 't-video', asset: 'constructor', start: 400, dur: 1 });
    out.twice = (() => { MakerEdit.run({ cmd: 'cutRange', from: 10, to: 12, tracks: ['t-video', '영상'] }); const n = MakerEdit.getDoc().tracks.find(t => t.id === 't-video').clips.at(-1); MakerEdit.undo(); return n.start; })();
    out.half = tryRun([{ cmd: 'setVolume', track: 't-mix', volume: 0.5 }, { cmd: 'removeClip', clip: '없는조각' }]);
    out.untouched = JSON.stringify(MakerEdit.getDoc()) === before;
    /* 120~122초를 모든 줄에서 들어내고 뒤를 당긴다 */
    MakerEdit.run({ cmd: 'cutRange', from: 120, to: 122 }, { by: 'AI', label: '120~122초 잘라내기' });
    const d = MakerEdit.getDoc();
    out.video = d.tracks.find(t => t.id === 't-video').clips.map(c => [c.start, c.in, c.dur]);
    out.s14 = d.tracks.find(t => t.id === 't-cap').clips.find(c => c.id === 's14');
    out.s15 = d.tracks.find(t => t.id === 't-cap').clips.find(c => c.id === 's15').start;
    MakerEdit.run({ cmd: 'addClip', track: '영상', asset: 'v-지도', in: 2, dur: 3 });
    out.tail = MakerEdit.getDoc().tracks.find(t => t.id === 't-video').clips.at(-1);
    out.undo = [MakerEdit.undo(), MakerEdit.undo()];
    out.back = JSON.stringify(MakerEdit.getDoc()) === before;
    return out;
  });
  expect(result.overlap).toContain('겹칩니다');
  expect(result.tooLong).toContain('재료 길이');
  expect(result.wrongLane).toContain('옮길 수 없습니다');
  expect(result.unknown).toContain('모르는 명령');
  expect(result.dupId).toContain('id가 겹칩니다');
  expect(result.dupSplit).toContain('id가 겹칩니다');
  expect(result.farAway).toContain('하루');
  expect(result.protoAsset).toContain('재료가 없습니다');
  expect(result.twice).toBe(224.168);   // 같은 줄을 id와 이름으로 두 번 적어도 한 번만 잘라낸다
  expect(result.half).toContain('조각이 없습니다');
  expect(result.untouched).toBe(true);
  /* 3편(90.084~135.126)이 120에서 갈라져 뒤쪽이 2초 당겨진다 */
  expect(result.video.slice(2, 5)).toEqual([[90.084, 0, 29.916], [120, 31.916, 13.126], [133.126, 0, 39]]);
  expect(result.s14).toMatchObject({ start: 120, dur: 0.484 });   // 120.084~122.484초 자막은 122초 뒤 부분만 남는다
  expect(result.s15).toBe(121.584);
  expect(result.tail).toMatchObject({ asset: 'v-지도', start: 231.168, in: 2, dur: 3 });
  expect(result.undo[1]).toBe('120~122초 잘라내기');
  expect(result.back).toBe(true);
});

test('편집 폴더 열기 — 폴더 안의 편집문서.json이 그대로 열리고, 없는 재료는 「파일 없음」으로 보인다', async ({ page }, testInfo) => {
  await openMaker(page);
  await page.click('#aiTabEdit');
  const dir = testInfo.outputPath('편집소스');
  mkdirSync(join(dir, '03_소리'), { recursive: true });
  writeFileSync(join(dir, '편집문서.json'), JSON.stringify(HULBERT));
  writeFileSync(join(dir, '03_소리', '메모.txt'), 'x');
  await page.setInputFiles('#edFolderInput', dir);
  await expect(page.locator('#edStatus')).toContainText('편집을 열었습니다');
  await expect(page.locator('#edTitle')).toContainText('헐버트 × AI 주권');
  await expect(page.locator('#edBin .ed-item em').first()).toHaveText('파일 없음');
  await expect(page.locator('#edEmpty')).toContainText('영상·소리 파일을 찾지 못했습니다');
  /* 편집 문서가 아닌 파일이면 이유를 보이고 지금 편집은 그대로 둔다 */
  writeFileSync(join(dir, '편집문서.json'), JSON.stringify({ format: 'other' }));
  await page.setInputFiles('#edFolderInput', dir);
  await expect(page.locator('#edStatus')).toContainText('메이커 편집 문서가 아닙니다');
  await expect(page.locator('#edMeta')).toContainText('자막 26개');
});

test('편집 탭 스크립트가 고장 나도 메이커와 다른 탭은 그대로 동작한다', async ({ page }, testInfo) => {
  const url = writeVariant(testInfo, 'edit-throws', html => html.replace("const SAVE_KEY = 'makerEdit.doc.v1';", "throw new Error('고장 시험');"));
  await chooseSeedance(page);   // 【任务类型】 은 Seedance 글에만 있다 — 기본 도구가 Happy Wan(2026-12-15)이라 isolation.spec 처럼 골라 두고 연다
  await blockNetwork(page);
  await page.goto(url);
  await page.waitForFunction(() => document.querySelectorAll('#slots > *').length > 0);
  expect(await page.evaluate(() => lastPromptCn)).toContain('【任务类型】');   // 이야기를 쓰기 전이라 화면에는 내지 않는다
  expect(await page.evaluate(() => AITabs.list())).toEqual(['chat', 'board', 'music', 'upgrade', 'results']);
  await expect(page.locator('#aiStatus')).toContainText('「편집」 탭을 불러오지 못했습니다');
  await passGate(page);
  await page.click('#aiTabChat');
  await expect(page.locator('#aiPanelChat')).toBeVisible();
  /* 편집 문서 스크립트(화면 없는 쪽)가 고장 나도 마찬가지 */
  const url2 = writeVariant(testInfo, 'edit-core-throws', html => html.replace("const FORMAT = 'maker-edit';", "throw new Error('고장 시험');"));
  await page.goto(url2);
  await page.waitForFunction(() => document.querySelectorAll('#slots > *').length > 0);
  expect(await page.evaluate(() => AITabs.list())).toEqual(['chat', 'board', 'music', 'upgrade', 'results']);
});
