import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMaker } from './helpers.js';

/* 2026-12-15 2회차 채점: 단위 시험(applyAIComposition 직접)은 통과했는데 실제 대화 경로(기획 → 마무리 → 구성 → 카드 강제 → 프롬프트)에서는
   말하는 방식·속마음·컷 길이가 사라졌다. 그 채점의 기획·구성 답 그대로 대화 경로를 끝까지 돌린다 (DeepSeek 요청만 가짜 답으로) */
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-grading2');
const read = (name, kind) => readFileSync(join(FIX, `${name}_${kind}.json`), 'utf8');
const SONG_S2 = { title: '겨울 골목', seconds: 40, style: '잔잔한 발라드, 피아노', lyrics: '하얀 눈이 내려와\n네 이름을 불러 봐\n대답 없는 골목에\n발자국만 남았어' };

async function runChat(page, name, { song } = {}) {
  await openMaker(page);
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 50; });
  const seen = { gloss: [], composer: 0, planner: 0 };
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String(((body.messages || []).find(m => m.role === 'system') || {}).content || '');
    const reply = (message, finish = 'stop') => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: finish, message }] }) });
    if (body.tools) {
      seen.composer++;
      return reply({ role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: body.tools[0].function.name, arguments: read(name, 'composer') } }] }, 'tool_calls');
    }
    if (/^너는 번역기다/.test(sys)) {
      const lines = JSON.parse(body.messages.find(m => m.role === 'user').content);
      seen.gloss.push(lines);
      return reply({ role: 'assistant', content: JSON.stringify({ items: lines.map((_, i) => `译文${i + 1}`) }) });
    }
    seen.planner++;
    return reply({ role: 'assistant', content: read(name, 'planner') });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await page.evaluate(() => { try { AITabs.select('chat'); } catch (e) { /* 이미 대화 */ } });
  if (song) await page.evaluate(s => window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: Object.assign({ from: 'video' }, s) })), song);
  await page.fill('#aiChatInput', '기획해 줘');
  await page.click('#aiChatSendBtn');
  await expect.poll(() => seen.planner).toBe(1);
  await page.waitForFunction(() => !AITabs.isBusy());
  const unresolved = await page.evaluate(() => (document.body.textContent.match(/[✅⬜] 컷 구성 \d+\/\d+/g) || []).join(' '));
  await page.click('#aiChatFinalizeBtn');
  await page.waitForTimeout(200);
  await page.waitForFunction(() => !AITabs.isBusy());
  if (!seen.composer) { await page.click('#aiChatFinalizeBtn'); await page.waitForTimeout(200); await page.waitForFunction(() => !AITabs.isBusy()); }
  expect(seen.composer).toBe(1);
  /* 뜻풀이가 붙을 때까지 */
  await page.waitForFunction(() => !/⏳/.test(document.getElementById('formatMemo').innerText) && !/「[^」]+」(?!（意为)\n/.test(lastPromptCn.replace(/：「([^」]+)」(?=（意为)/g, '')), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
  const ui = await page.evaluate(() => ({
    text: lastPromptCn,
    notes: document.getElementById('formatMemo').innerText,
    rows: (contentInput.timeline || []).map(r => ({ mode: r.mode, inner: r.inner === true, delivery: r.delivery || '' })),
    seconds: currentDurationPlan().seconds
  }));
  return { ...ui, seen, unresolved };
}

/* 2회차 1·2·5·6·7·8·11 — 원문 p5:1853 台词前写明说话人与语气 · p5:2138 内心独白 · p1:141 镜头时长 · p5:1930 声音公式 */
test('대화 경로 S4(25초 카드): 말하는 방식·속마음·컷 길이가 기획 → 구성 → 카드 강제 → 프롬프트까지 간다', async ({ page }) => {
  const r = await runChat(page, 'S4');
  /* 1: 카드 강제 뒤에도 delivery·inner 가 메이커 타임라인과 글에 남는다 */
  expect(r.rows.some(row => row.inner)).toBe(true);
  expect(r.rows.filter(row => row.delivery).length).toBe(3);
  expect(r.text).toMatch(/智媛（内心独白，韩语）［强压紧张，给自己打气；在心里低声默念；语速慢；音量很低；说］：「떨지 마/);
  expect(r.text).not.toContain('旁白（画外音');
  expect(r.text.split('［').length - 1).toBe(3);
  /* 2: 카드 길이 25초와 컷 길이 4·6·4·5·6 이 그대로, 미정 목록에 「컷 구성 5/6」이 없다 */
  expect(r.seconds).toBe(25);
  for (const slot of ['（0:00–0:04）', '（0:04–0:10）', '（0:10–0:14）', '（0:14–0:19）', '（0:19–0:25）']) expect(r.text).toContain(slot);
  expect(r.unresolved).toContain('✅ 컷 구성 5/5');
  expect(r.text).not.toContain('镜头6');
  /* 6: 성별 두 번 · 사람 억양과 다른 전체 억양 없음 */
  expect(r.text).not.toMatch(/（(?:男声|女声)，[^）]*(?:男性|女性)/);
  expect(r.text).toContain('台词语言：韩语。');
  /* 7: 공식 표에 「不要BGM / 无BGM」이 그대로 있다 (p1:154) — 그대로 둔다 */
  expect(r.text).toContain('不要BGM');
  /* 8: 감정이 옮겨지지 않았으면 감정 메모가 없다 */
  expect(r.notes).not.toContain('概要 의 톤');
  /* 11: 같은 대사를 두 번 묻지 않는다 */
  const asked = r.seen.gloss.flat();
  expect(asked.length).toBe(new Set(asked).size);
  expect(r.text).toContain('（意为：');
});

/* 2회차 3 — 원문 p1:141 每段时长要容纳相应的动作和台词 */
test('대화 경로 S4c(30초 카드 → 직접 입력 25초): 채운 5컷 그대로, 빈 6번째 컷을 덧붙이지 않고 5초씩', async ({ page }) => {
  const r = await runChat(page, 'S4c');
  expect(r.seconds).toBe(30);
  const after = await page.evaluate(() => {
    if (!state.duration.has('custom')) toggleOpt('duration', 'custom');
    const el = document.getElementById('durCustomInput'); el.value = '25'; onCustomDurationInput(el); onCustomDurationInput(el, true);
    return { text: lastPromptCn, count: currentDurationPlan().count, seconds: currentDurationPlan().seconds };
  });
  expect(after.seconds).toBe(25);
  expect(after.count).toBe(5);
  expect(after.text).not.toContain('镜头6');
  expect(after.text).not.toContain('<镜头');
  expect(after.text).toContain('（0:20–0:25）');
  expect(after.text).toContain('门把手转动');
});

/* 2회차 4 — 원문 p5:1857 音效用{} · p5:1882 音乐音量低于人声 */
test('대화 경로 S2(노래 영상): 구성 답의 컷 효과음이 Happy Wan 글에 남는다 (Seedance 노래 영상은 예전대로 효과음 줄 없음)', async ({ page }) => {
  const r = await runChat(page, 'S2', { song: SONG_S2 });
  expect(r.text).toContain('{风吹过雪花的细微声}');
  expect(r.text).toContain('{渐渐远去的脚步声}');
  const seedance = await page.evaluate(() => buildPrompt());
  expect(seedance).not.toContain('风吹过雪花的细微声');
});

/* 2회차 6·10 — 원문 p5:1861 「< >」非语言发声 · p5:1930 */
test('대화 경로 S5: 손주의 입김 소리는 손주의 「< >」, 할머니 억양과 다른 전체 억양 줄이 없다', async ({ page }) => {
  const r = await runChat(page, 'S5');
  expect(r.text).toContain('孙子：「<呼呼的吹气声>」');
  expect(r.text).not.toContain('{孙子呼呼的吹气声}');
  expect(r.text).toContain('亲切的乡下口音');
  expect(r.text).not.toContain('自然的首尔口音');
  const asked = r.seen.gloss.flat();
  expect(asked.length).toBe(new Set(asked).size);
});
