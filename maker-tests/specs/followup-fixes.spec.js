import { test, expect } from '@playwright/test';
import { openMaker, chooseChineseHappyWan } from './helpers.js';

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 점검에서 찾은 콘티·업그레이드 후속 문제 — 탭을 거치지 않고 공용 부분을 바로 본다 */

/* AI 구성이 기다리는 사이 화면이 바뀌었으면(로그아웃·비우기) 메이커를 건드리지 않는다 — runAIComposer 는 안에서 적용하므로 그 직전에 묻는다 */
test('AI 구성: shouldApply 가 false 면 메이커에 넣지 않고 null 을 돌려준다 · true 면 넣는다', async ({ page }) => {
  await openMaker(page);
  const value = await page.evaluate(() => {
    const axes = Object.assign({}, BUILTIN_PRESETS.find(item => item.id === 'drama').basic, { duration: ['15s'] });
    ['lang', 'emotion', 'quality'].forEach(id => { if (!axes[id] || !axes[id].length) axes[id] = [AXES.find(axis => axis.id === id).options[0].k]; });   // 필수 축
    const content = {}; AI_CONTENT_FIELDS.forEach(f => { content[f] = ''; });
    content.subject = '韩国奶奶'; content.amb = '安静的客厅';
    return { axes, content, timeline: [1, 2, 3, 4].map(n => ({ scene: `迟到的镜头${n}`, dialog: '', cam: '中景', narration: false, light: '清晨暖光', sfx: '' })) };
  });
  let calls = 0;   // 부를 때마다 ① 작업 유형 ② 구성 — 차례로 답한다
  await page.route('https://api.deepseek.com/**', route => {
    const content = calls++ % 2 === 0 ? { task: 't2v' } : value;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(content) } }] }) });
  });
  const before = await page.evaluate(() => JSON.stringify(contentInput.timeline));
  const late = await page.evaluate(async () => {
    window.SeedanceMakerRefs = { refs: [] };
    const result = await runAIComposer('sk-test-0000-fake-key', 'deepseek-chat', '할머니 15초', { shouldApply: () => false });
    return { result, refs: window.SeedanceMakerRefs };
  });
  expect(late.result).toBeNull();
  expect(late.refs).toEqual({ refs: [] });                         // 메이커를 안 바꿨으니 참조 정보도 그대로
  expect(await page.evaluate(() => JSON.stringify(contentInput.timeline))).toBe(before);
  const now = await page.evaluate(async () => {
    const result = await runAIComposer('sk-test-0000-fake-key', 'deepseek-chat', '할머니 15초', { shouldApply: () => true });
    return { ok: !!result, scene: contentInput.timeline[0] && contentInput.timeline[0].scene, refs: window.SeedanceMakerRefs };
  });
  expect(now.ok).toBe(true);
  expect(now.scene).toContain('迟到的镜头1');
  expect(now.refs).toBeNull();                                      // 새로 채우면 지운다 — 채운 탭이 다시 알린다
});
