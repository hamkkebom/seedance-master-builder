import { test, expect } from '@playwright/test';
import { openMaker, collectErrors, writeVariant, blockNetwork, passGate } from './helpers.js';

/*
 * Happy Wan 프롬프트는 영어로 (2026-12-16 사용자 결정 「모든 걸 다 영어로」 → 「Happy Wan 먼저」)
 *  · 바뀌는 것: 완성 프롬프트 · 축 선택지 글 · AI 에게 「영어로 써라」 · 대사 뒤 뜻풀이
 *  · 그대로: 대사와 화면 글자(한국어 원문) · Seedance 2.5 · MAGI-2 의 중국어 글 · 예전에 쓴 중국어 Happy Wan 글
 * 공식 가이드 영어판: https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-prompt-guide
 * 중국어로 쓰던 예전 길의 시험은 window.SeedanceHwLang = 'zh' 로 남아 있다 (helpers.js 의 chooseChineseHappyWan)
 */
const HAN = /[㐀-鿿]/;

/* 따옴표 안(대사 · 화면 글자)을 뺀 글 */
const outsideQuotes = text => text.replace(/"[^"\n]*"/g, '""');

const CONTENT = {
  axes: { task: ['t2v'], lang: ['ko'] },
  timeline: [
    { scene: 'Minsu sits at the kitchen table and looks up at the door', dialog: '너 언제 놨어?', speaker: 'Minsu', delivery: 'low and flat; suspicious; slow; quiet', cam: 'slow push in on Minsu, from a medium shot to a close-up', narration: false, light: 'warm lamp from the left', sfx: '<door creak>', hands: '' },
    { scene: 'Jiyoung stands in the doorway holding a wet umbrella', dialog: '아까부터.', speaker: 'Jiyoung', delivery: 'calm; a little tired; normal pace; soft', cam: 'static medium shot of Jiyoung', narration: false, light: 'cold hallway light', sfx: '', hands: '' },
    { scene: 'Rain runs down the kitchen window', dialog: '그날 밤이 마지막이었다.', speaker: '', delivery: 'restrained; looking back; slow; low', cam: 'locked-off wide shot of the window', narration: true, light: 'blue night light', sfx: '', hands: '' }
  ]
};

async function compose(page, { tool = 'happy_wan', part = null, song = null, seconds = 15, axes = {}, content = {}, timeline = CONTENT.timeline } = {}) {
  return page.evaluate(([toolId, partInfo, songPart, sec, moreAxes, moreContent, rows]) => {
    setMakerTool(toolId, { source: 'picker', persist: false });
    const preset = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    const fields = {}; AI_CONTENT_FIELDS.forEach(f => { fields[f] = ''; });
    Object.assign(fields, { subject: 'a young Korean couple', event: 'a quiet argument in the kitchen at night', scene: 'a small apartment kitchen on a rainy night' }, moreContent);
    const args = { axes: Object.assign({}, preset.full, { duration: ['15s'] }, moreAxes), content: fields, timeline: rows };
    applyAIComposition(args); applyAIComposition(args);
    if (sec !== 15) setMakerDurationSeconds(sec);
    if (partInfo) setMakerPartInfo(partInfo);
    if (songPart) setMakerSongPart(songPart);
    renderPrompt();
    return { text: lastPromptCn, tool: lastPromptTool, seedance: buildPrompt() };
  }, [tool, part, song, seconds, axes, content, timeline]);
}

test('축 선택지마다 영어 글이 있고, 그 글에 한자가 없다 (축이나 옵션을 더하면 영어도 더해야 한다)', async ({ page }) => {
  const errors = collectErrors(page);
  await openMaker(page);
  const bad = await page.evaluate(() => {
    const out = [];
    AXES.forEach(axis => axis.options.forEach(option => {
      if (!option.value) return;
      const en = window.SeedanceHwEn.axis(axis.id, option.k);
      if (!en) out.push(`${axis.id}.${option.k}: 영어 없음`);
      else if (/[㐀-鿿（）；：「」［］]/.test(en)) out.push(`${axis.id}.${option.k}: ${en}`);
    }));
    return out;
  });
  expect(bad).toEqual([]);
  expect(errors).toEqual([]);
});

test('Happy Wan 글: 공식 영어 차례 · 따옴표 밖에 한자·한글 없음 · 대사는 한국어 원문 그대로 · 화자와 말하는 방식', async ({ page }) => {
  await openMaker(page);
  const { text, tool } = await compose(page);
  expect(tool).toBe('happy_wan');
  const lines = text.split('\n');
  const order = ['Overview: ', 'Overall Setup', 'Scene: ', 'Subject: ', 'Aesthetics: ', 'Global controls: ', 'Shots', 'Shot 1 (0:00–'].map(head => lines.findIndex(line => line.startsWith(head)));
  expect(order.every(i => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(outsideQuotes(text)).not.toMatch(/[㐀-鿿가-힣（）；：，。「」［］]/);
  expect(text).toContain('Minsu (Korean) [low and flat; suspicious; slow; quiet; speaking]: "너 언제 놨어?"');
  expect(text).toContain('Jiyoung (Korean) [calm; a little tired; normal pace; soft; speaking]: "아까부터."');
  expect(text).toMatch(/Voiceover \(VO, Korean[^)]*\) \[[^\]]+\]: "그날 밤이 마지막이었다\."/);
  expect(text).toContain('{door creak}');
});

test('프리셋마다 영어 글에 한자가 없고 글 모양이 그대로다 (스냅샷)', async ({ page }) => {
  test.setTimeout(90_000);
  await openMaker(page);
  for (const [id, mode] of [['travel', 'full'], ['ad', 'full'], ['saju_v3', 'full'], ['kdrama', 'full'], ['horror', 'full'], ['livecomm', 'full'], ['ad_ytshorts', 'full'], ['ad_promo_sale', 'full'], ['ad_brand_story', 'full'], ['mv_trailer', 'full'], ['mv_kfantasy', 'full'], ['mv_docu', 'full'], ['drama', 'basic'], ['ad_ugc', 'basic']]) {
    const text = await page.evaluate(([presetId, which]) => {
      const preset = BUILTIN_PRESETS.find(item => item.id === presetId);
      applySelection(Object.assign({ axes: preset[which] }, preset.params ? { params: preset.params } : {}));
      setMakerTool('happy_wan', { source: 'picker', persist: false });
      renderPrompt();
      return lastPromptCn;
    }, [id, mode]);
    expect(outsideQuotes(text), id).not.toMatch(HAN);
    expect(text).toMatchSnapshot(`hw-en-${id}.txt`);
  }
});

test('AI 에게 보내는 구성 지시: Happy Wan 은 영어로 쓰라고 하고 중국어 예시가 없다 · Seedance 는 예전 중국어 지시 그대로', async ({ page }) => {
  await openMaker(page);
  const seen = [];
  await page.route('https://api.deepseek.com/**', async route => { seen.push(JSON.parse(route.request().postData() || '{}')); await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }); });
  const r = await page.evaluate(() => {
    const read = tool => { setMakerTool(tool, { source: 'picker', persist: false }); return { lang: composeLang(), name: composeLangName(), guide: window.SeedanceToolGuideRules(tool) }; };
    return { wan: read('happy_wan'), sd: read('seedance_2_5'), magi: read('magi_2') };
  });
  expect([r.wan.lang, r.sd.lang, r.magi.lang]).toEqual(['en', 'zh', 'zh']);
  expect(r.wan.name).toBe('영어');
  expect(r.wan.guide).toContain('Overview');
  expect(r.wan.guide).not.toMatch(HAN);
});

test('편 나누기: 2편 글은 앞 편 영상을 @Video1 로 잇고 전체 이야기 속 몇 번째 편인지 영어로 말한다', async ({ page }) => {
  await openMaker(page);
  const { text } = await compose(page, { part: { part: 2, parts: 3, chain: { seconds: 15 } } });
  expect(outsideQuotes(text)).not.toMatch(HAN);
  expect(text).toMatch(/^Overview: /);
  expect(text).toMatch(/Reference Mapping\n@Video1: the last 15 seconds of finished part 1\. This part/);
});

test('노래 영상: 노래는 @Audio1, 가사는 원문 그대로 시간과 함께, 얼굴·입·립싱크 금지 문구는 넣지 않는다', async ({ page }) => {
  await openMaker(page);
  const { text } = await compose(page, {
    song: { seconds: 15, from: 12, to: 27, lyrics: ['노을 진 거리', '', '너를 기다려'], timed: true, part: 1, parts: 2 },
    timeline: CONTENT.timeline.map(row => Object.assign({}, row, { dialog: '', narration: false, delivery: '' })), axes: { lang: ['none'] }
  });
  expect(outsideQuotes(text)).not.toMatch(/[㐀-鿿가-힣]/);
  expect(text).toContain('@Audio1');
  expect(text).toContain('노을 진 거리');
  expect(text).toContain('너를 기다려');
  expect(text).not.toMatch(/lip[- ]?sync|do not sing|mouths? (stay|closed)|no close-ups? of (the )?face/i);
});

test('뜻풀이: 앞뒤 장면을 함께 보내고, 대사 뒤에 영어 뜻을 붙인다 — 대사 글자는 그대로', async ({ page }) => {
  await openMaker(page);
  await page.evaluate(() => { window.SeedanceGlossDelayMs = 50; });
  const asked = [];
  await page.route('https://api.deepseek.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const sys = String((body.messages && body.messages[0] && body.messages[0].content) || '');
    if (!sys.startsWith('너는 영상 대사 번역가')) return route.abort();
    const q = JSON.parse(body.messages[1].content); asked.push(q);
    const answer = { items: q.lines.map(line => (line === '너 언제 놨어?' ? 'When did you let go?' : `meaning of line ${q.lines.indexOf(line) + 1}.`)) };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] }) });
  });
  await page.fill('#aiApiKey', 'sk-test-live-0000');
  await compose(page);
  await expect.poll(() => page.evaluate(() => lastPromptCn)).toContain('"너 언제 놨어?" (When did you let go?)');
  expect(JSON.stringify(asked[0].context)).toContain('Minsu sits at the kitchen table');
  const text = await page.evaluate(() => lastPromptCn);
  expect(text.match(/너 언제 놨어\?/g)).toHaveLength(1);
});

test('도구를 바꾸면 Seedance · MAGI-2 글은 영어 재료가 없을 때와 한 글자도 같다', async ({ page }, testInfo) => {
  const zhRows = CONTENT.timeline.map((row, i) => Object.assign({}, row, { scene: ['男人坐在餐桌旁抬头看门', '女人拿着湿伞站在门口', '雨水顺着窗户流下'][i], speaker: ['民秀', '智英', ''][i], delivery: '', cam: '中景', light: '暖色台灯', sfx: '' }));
  const zh = { timeline: zhRows, content: { subject: '韩国年轻夫妻', event: '深夜厨房里的争执', scene: '雨夜的小厨房' } };
  await openMaker(page);
  const a = [(await compose(page, { ...zh, tool: 'seedance_2_5' })).text, (await compose(page, { ...zh, tool: 'magi_2' })).text];
  /* 영어 재료 조각이 고장 나면 Happy Wan 은 예전 중국어 글로 — 메이커는 멈추지 않는다 */
  const url = writeVariant(testInfo, 'no-en', html => html.replace('window.SeedanceHwEn = Object.freeze({', 'throw new Error("고장"); window.SeedanceHwEn = Object.freeze({'));
  await blockNetwork(page); await page.goto(url);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
  const b = [(await compose(page, { ...zh, tool: 'seedance_2_5' })).text, (await compose(page, { ...zh, tool: 'magi_2' })).text];
  expect(b).toEqual(a);
  const wan = await compose(page, zh);
  expect(wan.tool).toBe('happy_wan');
  expect(wan.text).toMatch(/^概要：/);
});

test('따옴표 안 글자는 한 글자도 바꾸지 않는다 — 대사 · 간판 글 · 화면 문구 (낱말 바꾸기 · 문장부호 · @Image 바꾸기는 밖에만)', async ({ page }) => {
  await openMaker(page);
  const rows = CONTENT.timeline.map(row => Object.assign({}, row));
  rows[0].scene = 'A banner reads "老师节快乐，再见" above the door as in Image 2, and Minsu\'s hand rests on the table';
  rows[0].dialog = '图3号  "Video 2" 봤어?';
  rows[1].scene = 'Jiyoung holds a card that says 「영업 종료，내일 봐요」 in front of the door';
  const { text } = await compose(page, { timeline: rows });
  expect(text).toContain('"老师节快乐，再见" above the door as in @Image2, and Minsu\'s hand');
  expect(text).toContain('"图3号  “Video 2” 봤어?"');
  expect(text).toContain('"영업 종료，내일 봐요" in front of the door');
  /* 짝이 안 맞는 따옴표가 있어도 뒤의 대사는 그대로 */
  rows[0].scene = 'A sign reads "OPEN above the door';
  expect((await compose(page, { timeline: rows })).text).toContain('"图3号  “Video 2” 봤어?"');
});

test('검사: 영어로 쓸 때 소유격 \' 는 따옴표가 아니고, 인물 이름도 영어여야 한다 · Seedance 의 알림과 인물표 길이는 예전 그대로', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const check = value => { const errors = []; validateVisualText(value, '$.x', errors); return errors.length; };
    const voice = 'a warm low voice '.repeat(12);
    setMakerTool('happy_wan', { source: 'picker', persist: false });
    const en = { bad: check("Minsu's 엄마 doesn't move"), sign: check('a sign that says "영업 종료"'), voice: normalizeCast([{ name: 'A', voice }])[0].voice.length, split: naturalChecks().split.test('One. Two') };
    setMakerTool('seedance_2_5', { source: 'picker', persist: false });
    return { en, zh: { voice: normalizeCast([{ name: 'A', voice }])[0].voice.length, split: naturalChecks().split.test('One. Two') } };
  });
  expect(r.en.bad).toBeGreaterThan(0);
  expect(r.en.sign).toBe(0);
  expect(r.en.voice).toBeGreaterThan(80);
  expect(r.en.split).toBe(true);
  expect(r.zh).toEqual({ voice: 80, split: false });
});

test('중국어로 채운 예전 작업을 Happy Wan 으로 열면 중국어 글 그대로 쓰고 알려 준다 (섞어 쓰지 않는다)', async ({ page }) => {
  await openMaker(page);
  const { text } = await compose(page, {
    content: { subject: '韩国年轻夫妻', event: '深夜厨房里的争执', scene: '雨夜的小厨房' },
    timeline: CONTENT.timeline.map((row, i) => Object.assign({}, row, { scene: ['男人坐在餐桌旁抬头看门', '女人拿着湿伞站在门口', '雨水顺着窗户流下'][i], speaker: ['民秀', '智英', ''][i], delivery: '压着委屈；语速慢', cam: '缓慢推近', light: '暖色台灯', sfx: '<开门声>' }))
  });
  expect(text).toMatch(/^概要：/);
  expect(text).not.toMatch(/^Overview:/m);
  expect(text).toContain('「너 언제 놨어?」');
  await expect(page.locator('#formatMemo')).toContainText('중국어');
});

/* ---------- 콘티 탭 ---------- */
const MATS = [
  { kind: 'person', name: '순자', look: '70대 초반 한국 할머니, 짧은 파마 머리', voice: '낮고 따뜻한 목소리' },
  { kind: 'prop', name: '휴대폰', look: '낡은 흰색 스마트폰', voice: '' },
  { kind: 'place', name: '거실', look: '오래된 아파트 거실', voice: '' }
];
async function openBoard(page) {
  await page.addInitScript(() => { window.SeedanceTestPollMs = 300; });
  await openMaker(page);
  await page.waitForFunction(() => !!window.__sbTest);
}

test('콘티 탭: 영어 글 — 첨부 줄 · 장면에 맞는 뜻풀이 · 이음 · 한국어 이름 바꾸기 · 겹친 금지 말 빼기', async ({ page }) => {
  await openBoard(page);
  const out = await page.evaluate(mats => {
    const t = window.__sbTest;
    const p1 = { no: 1, title: '아침', story: '순자가 전화를 받는다.', sec: 8, uses: ['순자', '휴대폰', '거실'], shots: [{ from: 0, to: 4, what: 'a', says: [] }, { from: 4, to: 8, what: 'b', says: [{ who: '순자', text: '여보세요…' }] }] };
    const p2 = { no: 2, title: '다음 날', story: '다음 날 순자가 시장에 간다.', sec: 8, uses: ['순자'], shots: [{ from: 0, to: 4, what: 'c', says: [{ who: '여자', text: '어서 와요 [어서]' }] }, { from: 4, to: 8, what: 'd', says: [] }] };
    t.set({ step: 5, view: 5, brief: { what: 'x', look: '3D 애니메이션', ratio: '16:9', total: 16, count: 2 }, parts: [p1, p2], mats });
    mats = t.get().mats; mats.forEach((m, i) => { m.job = m.job || { id: `mat-${i}` }; });
    const [a, b] = t.get().parts;
    const refs = [{ name: '순자', en: 'Sunja', look: 'a Korean grandmother in her early seventies with short permed hair; low warm voice' }, { name: '휴대폰', en: 'the phone', look: 'an old white smartphone' }, { name: '거실', en: 'the living room', look: 'an old apartment living room, with a sunny window' }];
    const base = { grade: 'An 8-second 3D animated film scene', overall: 'Sunja answers a call from her granddaughter.', arc: 'loneliness turning into warm surprise', scene: 'an old apartment living room in the morning', refs,
      shots: [{ from: 0, to: 4, cut: '', text: '순자 sits at the table. <spoon clinking>' }, { from: 4, to: 8, cut: 'cross dissolve', text: 'She lifts 휴대폰 to her ear. Sunja (Korean) [soft; hesitant; slow; quiet]: "{L1}"' }],
      meanings: { L1: 'Hello?' }, absent: ['subtitles', 'watermark or logo'], subtitle: 'no subtitles', sfx: 'phone buzzing on the wooden table', music: '' };
    const second = { ...base, refs, meanings: {}, shots: [{ from: 0, to: 4, cut: 'hard cut', text: 'The woman greets her. the woman (Korean) [bright]: "{L1}"' }, { from: 4, to: 8, cut: 'hard cut', text: 'Sunja nods.' }] };
    return { one: t.assemblePrompt(a, base), jump: t.assemblePrompt(b, second), glued: t.assemblePrompt(b, { ...second, continues: true }), lost: t.assemblePrompt(a, { ...base, shots: [base.shots[0], { from: 4, to: 8, text: 'no line' }] }) };
  }, MATS);
  const one = out.one.text;
  expect(out.one.issues).toEqual([]);
  expect(outsideQuotes(one)).not.toMatch(/[㐀-鿿가-힣]/);
  const heads = ['Overview: An 8-second 3D animated film scene, ', '\nOverall Setup\n', '\nScene: ', '\nSubject: Sunja: ', '\nGlobal controls: All dialogue is spoken in Korean, word for word as written; Sound effects: phone buzzing', '\nShots\nShot 1 (0:00–0:04): '];
  heads.reduce((at, piece) => { const next = one.indexOf(piece, at); expect(next, piece).toBeGreaterThan(-1); return next; }, 0);
  expect(one).toContain('Sunja sits at the table. {spoon clinking}');
  expect(one).toContain('Shot 2 (0:04–0:08): Cross dissolve from the previous shot. She lifts the phone to her ear. Sunja (Korean) [soft; hesitant; slow; quiet; speaking]: "여보세요…" (Hello?).');
  expect(one).toContain('No subtitles; Do not show: watermark or logo;');      // 자막은 한 번만 말한다
  /* 대사 글자는 괄호가 있어도 그대로 · 화자는 문장 첫머리 대문자 · 하드컷은 적지 않는다 · 뜻풀이가 없으면 괄호도 없다 */
  expect(out.jump.text).toContain('The woman (Korean) [bright; speaking]: "어서 와요 [어서]"');
  expect(out.jump.text).not.toMatch(/hard cut/i);
  expect(out.jump.text).toContain('@Image1: the final frame of the previous part, for reference only.');
  expect(out.glued.text).toContain('This part starts from this frame');
  expect(out.lost.issues.join()).toContain('빠졌어요');
});

test('콘티 탭: 대화에서만 말한 음악 부탁도 프롬프트를 쓰는 AI 에게 간다 (영어 글만 — 중국어 글의 입력은 예전 그대로)', async ({ page }) => {
  await openMaker(page);
  const src = await page.evaluate(() => [...document.scripts].map(s => s.textContent).find(t => t.includes('function writerInput(part')) || '');
  const body = src.slice(src.indexOf('function writerInput(part'), src.indexOf('/* 앞 편에서 그대로 이어지는가'));
  const run = lang => page.evaluate(([code, l]) => {
    const work = { brief: { look: '2D', what: 'x' }, mats: [], parts: [{ no: 1, sec: 5, title: 't', story: 's', feeling: '', shots: [] }], talk: [{ role: 'user', text: '음악은 작은 북과 실로폰' }, { role: 'assistant', text: '네' }] };
    return new Function('work', 'usedMats', 'boardLang', `${code}; return writerInput(work.parts[0], '${l}')`)(work, () => [], () => l);
  }, [body, lang]);
  expect(JSON.parse(await run('en'))['사용자가 대화에서 한 말']).toEqual(['음악은 작은 북과 실로폰']);
  expect(await run('zh')).not.toContain('실로폰');
});

test('콘티 탭: 예전에 쓴 중국어 글에 참고 영상을 붙이면 중국어 줄, 영어 글이면 영어 줄이 들어간다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const rv = window.SeedanceRefVideos;
    const zh = '概要：一段短片。\n整体设定\n场景：客厅。\n分镜设计\n镜头 1（0:00–0:04）…';
    const en = 'Overview: A short film.\nOverall Setup\nScene: a living room.\nShots\nShot 1 (0:00–0:04): …';
    const chained = en.replace('\nOverall Setup', '\nReference Mapping\n@Video1: the last 15 seconds of finished part 1. This part continues directly.\n@Video2: follow the camera movement of @Video2.\nOverall Setup');
    return { zh: rv.withLines(zh, ['@视频1：参考@视频1的运镜。']), en: rv.withLines(en, ['@Video1: follow the camera movement of @Video1.']), needEn: rv.need(chained), needZh: rv.need('参考素材绑定\n@视频1：参考@视频1的运镜。'), again: rv.withLines(chained, ['@Video2: take only the colour tone and light of @Video2.']) };
  });
  expect(r.zh).toBe('概要：一段短片。\n参考素材绑定\n@视频1：参考@视频1的运镜。\n整体设定\n场景：客厅。\n分镜设计\n镜头 1（0:00–0:04）…');
  expect(r.en).toBe('Overview: A short film.\nReference Mapping\n@Video1: follow the camera movement of @Video1.\nOverall Setup\nScene: a living room.\nShots\nShot 1 (0:00–0:04): …');
  expect([r.needEn, r.needZh]).toEqual([1, 1]);                                  // 앞 편 이음 줄은 참고 영상으로 세지 않는다
  expect(r.again).toContain('@Video1: the last 15 seconds of finished part 1.');
  expect(r.again.match(/^@Video2: /gm)).toHaveLength(1);
});

test('화면 안내: Happy Wan 은 영어 예시, Seedance 는 원래 중국어 예시 · 아직 안 채운 자리를 두 언어 모두 센다', async ({ page }) => {
  await openMaker(page);
  const read = tool => page.evaluate(id => {
    setMakerTool(id, { source: 'picker', persist: false });
    return { kind: document.getElementById('ci_kind').placeholder, cam: document.querySelector('.tl-cam').placeholder, first: document.querySelector('#camTermList option').value };
  }, tool);
  const wan = await read('happy_wan'), sd = await read('seedance_2_5');
  expect([wan.kind, wan.cam].every(x => x.startsWith('영어'))).toBe(true);
  expect(wan.first).toBe('slow push in on');
  expect([sd.kind, sd.cam].every(x => x.startsWith('중국어'))).toBe(true);
  expect(sd.first).toBe('缓慢推近，从');
  const spots = await page.evaluate(() => [unfilledSpots('Overview: <fill in: subject>, "<sigh>", <fill in: shot 1>.'), unfilledSpots('概要：<主体描述>'), subtitlePending('"<subtitle text pending>"'), subtitlePending('a "<sigh>"')]);
  expect(spots).toEqual([2, 1, true, false]);
});

test('목소리 바꾸기: 영어 글에서 인물 · 컷 시간 · 대사 · 말투를 읽는다 (숨소리와 뜻풀이는 대사가 아니다)', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => {
    const t = window.SeedanceVoice._test;
    const text = 'Overview: A 10-second short.\nOverall Setup\nSubject: Mom: a Korean woman in her late fifties, warm voice; Son: a Korean man in his mid twenties.\nGlobal controls: No subtitles.\nShots\nShot 1 (0:00–0:04.5): Mom grips the handlebar. Mom: "<deep exhale>". {wind}. Mom (Korean) [surprised; breathless; fast; loud; speaking]: "너 언제 놨어?" (When did you let go?). {brake pads}.\nShot 2 (0:04.5–0:10): Son walks up. Son (Korean) [playful; relaxed; even pace; clear; speaking]: "아까부터." (A while ago.). Voiceover (VO, Korean): "그날이었다."';
    const plan = t.analyse(text, 10), maker = t.analyse(text.replace(/Subject: .*/, 'Subject: Mom: a Korean woman in a beige coat. Son: a Korean man in a hoodie; Voices: Mom (mother, female, late fifties, warm timbre, Korean); Son (her son, male, mid twenties, Korean).').replace('No subtitles.', 'Music: solo guitar; No subtitles.'), 10);
    const brief = p => ({ who: p.speakers.map(x => [x.name, x.voice]), music: p.music, shots: p.shots.map(x => ({ s: x.s, e: x.e, lines: x.lines.map(l => [l.who, l.say]), sfx: x.sfx })) });
    return { a: brief(plan), b: brief(maker) };
  });
  for (const one of [r.a, r.b]) {
    expect(one.who).toEqual([['Mom', 'f40'], ['Son', 'm20'], ['Voiceover', 'adult']]);
    expect(one.shots[0].lines).toEqual([['Mom', '너 언제 놨어?']]);
    expect(one.shots[1].lines).toEqual([['Son', '아까부터.'], ['Voiceover', '그날이었다.']]);
    expect(one.shots[0].sfx).toEqual(['wind', 'brake pads']);
  }
  expect([r.a.music, r.b.music]).toEqual(['', 'solo guitar']);
  const who = await page.evaluate(() => window.SeedanceVoice._test.analyse('Overview: A 5-second short.\nShots\nShot 1 (0:00–0:05): He nods. Mr. Zhang (Korean) [calm; speaking]: "네"', 5).shots[0].lines.map(l => l.who));
  expect(who).toEqual(['Mr. Zhang']);
  const first = await page.evaluate(() => window.SeedanceVoice._test.analyse('Overview: A 5-second short.\nShots\nShot 1 (0:00–0:05): Mr. Zhang (Korean): "네" (Yes).', 5).shots[0].lines.map(l => l.who));
  expect(first).toEqual(['Mr. Zhang']);
});
