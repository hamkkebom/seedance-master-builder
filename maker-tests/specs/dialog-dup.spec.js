import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMaker } from './helpers.js';

/* 2026-12-16 실제 DeepSeek 12건 시험: 전체 대사 칸이 「엄마: "…" / 아들: "…"」처럼 컷 대사의 요약이면
   컷 대사와 다른 말로 보고 2번 컷에 이름표째 또 넣었다 (결말 대사가 먼저 새어 나옴) */
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-grading');
const base = () => JSON.parse(readFileSync(join(FIX, 'S1_composer.json'), 'utf8'));
const count = (text, word) => text.split(word).length - 1;

/* 전체 대사 칸 + 컷 번호(0부터) → 대사. 나머지 컷은 조용하다 */
function comp(dialog, lines) {
  const c = base();
  c.content.dialog = dialog;
  c.timeline.forEach((entry, i) => { entry.dialog = lines[i] || ''; });
  return c;
}
async function apply(page, candidate, tool) {
  return page.evaluate(([c, t]) => {
    setMakerTool(t, { source: 'picker', render: false });
    applyAIComposition(c);
    return { text: lastPromptCn, memo: document.getElementById('formatMemo').innerText, cut2: lastPromptFacts.cuts[1].dialog };
  }, [candidate, tool]);
}

const CASES = [
  ['이름표 + 빗금', '아버지: 부표는 다시 사면 된다. 너희는 못 사. / 딸: 꽉 잡아!', { 3: '꽉 잡아!', 5: '부표는 다시 사면 된다. 너희는 못 사.' }],
  ['이름표 + 따옴표', '엄마: "너 언제 놨어?" / 아들: "아까부터."', { 4: '너 언제 놨어?', 5: '아까부터.' }],
  ['이름표 하나', '할아버지: "국물은 남기지 마. 이제 없어."', { 3: '국물은 남기지 마. 이제 없어.' }],
  ['한 말을 두 컷에 나눔', '국물은 남기지 마. 이제 없어.', { 3: '국물은 남기지 마.', 5: '이제 없어.' }]
];
for (const tool of ['happy_wan', 'seedance_2_5']) {
  for (const [name, dialog, lines] of CASES) {
    test(`${tool}: 컷에 대사가 있으면 전체 대사 칸을 2번 컷에 또 넣지 않는다 — ${name}`, async ({ page }) => {
      await openMaker(page);
      const r = await apply(page, comp(dialog, lines), tool);
      expect(r.cut2).toBeNull();
      for (const line of Object.values(lines)) expect(count(r.text, line)).toBe(1);
      expect(r.memo).not.toContain('전체 대사 칸');
    });
  }

  test(`${tool}: 전체 대사 칸에만 있는 말은 넣지 않되, 빠진 말을 화면에 알린다`, async ({ page }) => {
    await openMaker(page);
    const r = await apply(page, comp('엄마: "너 언제 놨어?" / 아들: "아까부터."', { 4: '너 언제 놨어?' }), tool);
    expect(r.cut2).toBeNull();
    expect(count(r.text, '너 언제 놨어?')).toBe(1);
    expect(r.memo).toContain('전체 대사 칸');
    expect(r.memo).toContain('아까부터');
    expect(r.memo).not.toContain('너 언제 놨어');
  });

  test(`${tool}: 따옴표를 일부만 쓴 요약·2번 컷에 소리만 있는 경우에도 빠진 말을 알린다`, async ({ page }) => {
    await openMaker(page);
    const mixed = await apply(page, comp('엄마: "너 언제 놨어?" / 아들: 아까부터.', { 4: '너 언제 놨어?' }), tool);
    expect(mixed.memo).toContain('아까부터');
    for (const dialog of ['엄마: "너 언제 놨어?", 아들: 아까부터.', '엄마: "너 언제 놨어?" 아들: 아까부터.', '엄마:"너 언제 놨어?"/아들:아까부터.', '엄마: 너 언제 놨어? 아들: 아까부터.']) {
      const { memo } = await apply(page, comp(dialog, { 4: '너 언제 놨어?' }), tool);
      expect(memo).toContain('「아까부터.」');
      expect(memo).not.toContain('너 언제 놨어');
    }
    const told = await apply(page, comp('엄마가 "너 언제 놨어?"라고 말한다', { 4: '너 언제 놨어?' }), tool);
    expect(told.memo).not.toContain('전체 대사 칸');
    const sound = await apply(page, comp('오늘은 괜찮겠다', { 1: '<한숨>' }), tool);
    expect(sound.text).not.toContain('오늘은 괜찮겠다');
    expect(sound.memo).toContain('오늘은 괜찮겠다');
  });

  test(`${tool}: 컷 대사가 하나도 없으면 예전처럼 전체 대사를 2번 컷에 넣는다`, async ({ page }) => {
    await openMaker(page);
    const r = await apply(page, comp('오늘은 괜찮겠다', {}), tool);
    expect(r.cut2.text).toBe('오늘은 괜찮겠다');
    expect(count(r.text, '오늘은 괜찮겠다')).toBe(1);
    expect(r.memo).not.toContain('전체 대사 칸');
  });
}
