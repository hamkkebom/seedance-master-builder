import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMaker, chooseChineseHappyWan, chooseCardChat } from './helpers.js';
/* 노래 영상과 같은 기획 카드 길을 시험한다 (「글로 시작」은 2026-12-19 부터 카드 없이 스킬로 — chat-skill.spec.js) */
test.beforeEach(({ page }) => chooseCardChat(page));

/* 예전 중국어 길의 시험 — 영어 글은 hw-english.spec.js */
test.beforeEach(({ page }) => chooseChineseHappyWan(page));

/* 2026-12-15 2회차 채점: 단위 시험(applyAIComposition 직접)은 통과했는데 실제 대화 경로(기획 → 마무리 → 구성 → 카드 강제 → 프롬프트)에서는
   말하는 방식·속마음·컷 길이가 사라졌다. 그 채점의 기획·구성 답 그대로 대화 경로를 끝까지 돌린다 (DeepSeek 요청만 가짜 답으로) */
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-grading2');
const FIX3 = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'hw-grading3');
const readIn = (dir, name, kind) => readFileSync(join(dir, `${name}_${kind}.json`), 'utf8');
const SONG_S2 = { title: '겨울 골목', seconds: 40, style: '잔잔한 발라드, 피아노', lyrics: '하얀 눈이 내려와\n네 이름을 불러 봐\n대답 없는 골목에\n발자국만 남았어' };

async function runChat(page, name, { song, dir = FIX, patch } = {}) {
  const read = (n, kind) => {
    const text = readIn(dir, n, kind);
    if (kind !== 'composer' || !patch) return text;
    const value = JSON.parse(text); patch(value); return JSON.stringify(value);
  };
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
  const unresolved = '';   // 「글로 시작」은 카드를 보이지 않는다 (2026-12-18) — 컷 수는 메이커 타임라인(rows)으로 본다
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
    card: '',
    rows: (contentInput.timeline || []).map(r => ({ mode: r.mode, inner: r.inner === true, delivery: r.delivery || '' })),
    seconds: currentDurationPlan().seconds
  }));
  return { ...ui, seen, unresolved };
}

/* 2회차 1·2·5·6·7·8·11 — 원문 p5:1853 台词前写明说话人与语气 · p5:2138 内心独白 · p1:141 镜头时长 · p5:1930 声音公式 */
test('대화 경로 S4(25초 카드): 말하는 방식·속마음·컷 길이가 기획 → 구성 → 카드 강제 → 프롬프트까지 간다', async ({ page }) => {
  await chooseCardChat(page, { song: false });   // 음악 줄이 없어야 하는 시험 — 노래 없이 카드 길로 저장된 대화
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
  expect(r.rows.length).toBe(5);   // 기획의 5컷 그대로 (기본안 6컷으로 늘리지 않는다)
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

/* ---- 2026-12-15 3회차 채점 (그 채점의 기획·구성 답 그대로 — 새 구성 계약의 tone·music·mix·perf·aesthetic 칸만 더함) ---- */
const lineOf = (text, word) => text.split('\n').find(line => line.startsWith(word)) || '';
const S1_PLAN_FIELDS = c => Object.assign(c.content, {
  tone: '从尴尬到温柔的怀念', music: '轻柔的钢琴抒情曲，第4秒低低进入，结尾渐弱', mix: '台词清晰，音乐和雨声音量低于人声',
  perf: '生活化、克制', aesthetic: '雨夜冷蓝色调，路灯橙光映在湿漉漉的柏油路上，哑光皮肤'
});

/* 3회차 1·2·5·6·8 — 원문 p1:72 整体调性 · p1:83 全局控制 · p1:147 配乐…进入或退出的时间 · p5:1867 · p1:82 美学 · p6:2461 · p4:1634 · p1:80 */
test('3회차 S1: 기획의 톤·음악·소리 주차·전체 연기·미학이 글에 가고, 두루뭉술한 화질 말·表演 항목·겹친 날씨·「一边…一边开口」 겹침이 없다', async ({ page }) => {
  await chooseCardChat(page, { song: false });   // 음악 줄이 없어야 하는 시험 — 노래 없이 카드 길로 저장된 대화
  const r = await runChat(page, 'S1', { dir: FIX3, patch: S1_PLAN_FIELDS });
  expect(lineOf(r.text, '概要：')).toContain('整体调性从尴尬到温柔的怀念');
  expect(lineOf(r.text, '概要：')).not.toContain('心动');
  const control = lineOf(r.text, '全局控制：');
  expect(control).toContain('音乐：轻柔的钢琴抒情曲，第4秒低低进入，结尾渐弱');
  expect(control).toContain('台词清晰，音乐和雨声音量低于人声');
  expect(control).not.toContain('抒情民谣');
  expect(control).not.toContain('表演：');
  const beauty = lineOf(r.text, '美学：');
  expect(beauty.startsWith('美学：雨夜冷蓝色调')).toBe(true);
  expect(beauty).not.toMatch(/高清|细节丰富|电影质感|照片级/);
  expect(beauty).not.toContain('真人实拍彩色电影正片');   // 새 이야기 채점 A: 기획 미학이 있으면 축 문장은 채우지 않는다
  /* 전체 연기는 분镜 끝 — 컷에 이미 있는 「慢半拍」은 다시 쓰지 않는다 */
  const last = r.text.trim().split('\n').pop();
  expect(last).toBe('整体表演：生活化、克制；开口前短短吸一口气。');
  expect(lineOf(r.text, '场景：')).not.toContain('雨天');
  expect(r.text).not.toContain('一边手指捻着大衣袖口一边开口');
  expect(r.text).toContain('先开口说话，手指捻着大衣袖口。');
  expect(r.text).not.toContain('动作不中断');
});

/* 3회차 1(대체) · 3 — 기획 톤이 없으면 감정 축 낱말, 줄마다 ［…］가 있으면 说话方式 없음 (p5:1853) */
test('3회차 S3: 줄마다 말하는 방식이 있으면 主体 에 말투 축 한 문장(说话方式)을 쓰지 않는다 · 기획 톤이 없으면 감정 축 낱말로', async ({ page }) => {
  const r = await runChat(page, 'S3', { dir: FIX3 });
  expect(r.text).not.toContain('说话方式');
  expect(r.text).toContain('［满足而温暖');
  expect(lineOf(r.text, '概要：')).toContain('整体调性欢快');
});

/* 3회차 4 · 7 — 원문 p5:1861 「< >」 · p2:602 歌词跟随上传音轨 */
test('3회차 S2: 주체의 숨소리는 그 사람의 「< >」, 가사 시간을 모르면 컷마다 가사를 적지 않고 노래만 붙인다', async ({ page }) => {
  const r = await runChat(page, 'S2', { dir: FIX3, song: SONG_S2 });
  expect(r.text).toContain('年轻女人：「<长长的呼气声>」');
  expect(r.text).not.toContain('{年轻女人长长的呼气声}');
  expect(r.text).not.toContain('此处歌词');
  expect(r.text).not.toContain('歌词只用于');
  expect(r.text).toContain('@音频1');
  expect(r.notes).toContain('가사 시간');
});

/* 3회차 1 — S5 「따뜻함」이 감정 축 낱말 「欢快」로 바뀌지 않는다 */
test('3회차 S5: 기획 톤(따뜻하고 정겨움)이 概要 에 가고, 날씨 축의 傍晚·夕阳 은 장면과 겹치지 않는다', async ({ page }) => {
  const r = await runChat(page, 'S5', { dir: FIX3, patch: c => Object.assign(c.content, { tone: '温暖亲切', music: '低低的原声吉他，从第2个镜头进入，结尾渐弱', mix: '台词清晰，音乐和集市声音量低于人声', perf: '朴素自然' }) });
  expect(lineOf(r.text, '概要：')).toContain('整体调性温暖亲切');
  expect(lineOf(r.text, '概要：')).not.toContain('欢快');
  const scene = lineOf(r.text, '场景：');
  expect(scene).not.toContain('傍晚');
  expect(scene).not.toContain('金色夕阳');
  expect(r.text.trim().split('\n').pop()).toBe('整体表演：朴素自然。');
});

/* 3회차 10 — 30초 카드 5컷: 컷 구성 목표는 카드의 컷 수 */
test('3회차 S4c: 30초 카드 5컷이면 「컷 구성 5/5」 (기본안 6컷으로 세지 않는다)', async ({ page }) => {
  const r = await runChat(page, 'S4c', { dir: FIX3 });
  expect(r.rows.length).toBe(5);   // 「글로 시작」은 카드를 보이지 않는다 (2026-12-18) — 메이커에 5컷, 기본안 6컷으로 세지 않는다
});

/* 3회차 기획 규칙 — 컷 길이는 0.1초 단위까지 (원문 p1:140 时间可以精确到 0.1 秒). 구성 답의 2.5초 컷이 Happy Wan 글의 시간에 그대로 */
test('3회차: 컷 길이 0.1초 단위(2.5·3.5·4초)를 받아 Happy Wan 글에 0:02.5 처럼 쓴다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const c = {}; AI_CONTENT_FIELDS.forEach(f => { c[f] = ''; });
    const timeline = ['男人走进房间', '男人坐下', '男人看向窗外'].map((scene, i) => ({ scene, dialog: '', light: '窗外的日光', sec: [2.5, 3.5, 4][i] }));
    const check = validateComposition({ axes: { task: ['t2v'], duration: ['10s'] }, content: c, cast: [], timeline }, 't2v');
    setMakerTool('happy_wan', { source: 'picker', render: false });
    applyAIComposition(check.value);
    return { ok: check.ok, secs: check.value.timeline.map(t => t.sec), slots: timeSlotsForSeconds(10, 3, [2.5, 3.5, 4]), text: lastPromptCn, bad: validCutSeconds([2.55, 3.45, 4], 10, 3) };
  });
  expect(r.ok).toBe(true);
  expect(r.secs).toEqual([2.5, 3.5, 4]);
  expect(r.slots).toEqual(['0-2.5', '2.5-6', '6-10']);
  expect(r.text).toContain('镜头 1（0:00–0:02.5）');
  expect(r.text).toContain('镜头 2（0:02.5–0:06）');
  expect(r.bad).toBe(false);
});
