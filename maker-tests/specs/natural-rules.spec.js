import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

/*
 * 자연스러운 움직임 규칙(2026-11-28)과 카메라 몸체·조명 고정·작은 연기가 서로 모순된 지시를 내보내지 않는지 확인한다.
 * 독립 검토에서 나온 모순 조합을 그대로 고정해 둔다.
 */
async function build(page, axes, timeline) {
  return page.evaluate(([axesIn, rows]) => {
    const p = BUILTIN_PRESETS.find(item => item.id === 'kdrama');
    applySelection({ axes: Object.assign({}, p.full, axesIn) });
    renderPrompt();
    (rows || []).forEach((row, i) => {
      Object.entries(row).forEach(([cls, value]) => {
        /* 입력할 때마다 타임라인이 다시 그려질 수 있으므로 칸을 매번 새로 찾는다 */
        const input = document.querySelectorAll('.tl-row')[i].querySelector('.tl-' + cls);
        input.value = value;
        input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'));
      });
    });
    renderPrompt();
    return buildPrompt();
  }, [axes, timeline]);
}
const cutLines = out => out.split('\n').filter(line => line.startsWith('镜头'));

test('내레이션 컷에 손 칸을 채워도 「하면서 말하기」가 붙지 않는다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, {}, [{ scene: '她坐在窗边', dialog: '오늘 진짜 좋았어요', mode: 'vo', hands: '把茶杯轻轻推到桌前' }]);
  const cut = cutLines(out)[0];
  expect(cut).toContain('把茶杯轻轻推到桌前');
  expect(cut).not.toContain('一边开口');
});

test('화면 속 인물이 말하는 컷은 손 칸이 「하면서 말하기」가 된다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, {}, [{ scene: '她坐在窗边', dialog: '안녕하세요', hands: '把茶杯轻轻推到桌前' }]);
  expect(cutLines(out)[0]).toContain('一边把茶杯轻轻推到桌前一边开口');
});

test('삼각대 몸체를 고르면 운경 프리셋의 핸드헬드·회전이 나오지 않는다', async ({ page }) => {
  await openMaker(page);
  for (const camera of ['A', 'B', 'H']) {
    const cuts = cutLines(await build(page, { cambody: ['tripod'], camera: [camera] }));
    for (const line of cuts) {
      expect(line).not.toMatch(/手持|环绕|子弹时间/);
      expect(line).toContain('固定机位');
    }
  }
});

test('셀카 몸체는 항공·풀샷을 내보내지 않는다', async ({ page }) => {
  await openMaker(page);
  const cuts = cutLines(await build(page, { cambody: ['selfie'], camera: ['G'] }));
  for (const line of cuts) {
    expect(line).not.toContain('航拍');
    expect(line).not.toMatch(/：全景/);
  }
});

test('불릿타임 프리셋은 정지·회전을 첫 컷에만 쓴다', async ({ page }) => {
  await openMaker(page);
  const cuts = cutLines(await build(page, { camera: ['H'] }));
  expect(cuts.filter(line => line.includes('子弹时间')).length).toBe(1);
});

/* 2026-12-15 자유 기획 결정(D4): 사용자가 고른 작은 연기는 감정과 부딪혀 보여도 코드가 몰래 지우지 않는다 */
test('작은 연기는 최대 3개이고, 강한 감정과 함께 골라도 「힘 뺀 말투」를 지우지 않는다', async ({ page }) => {
  await openMaker(page);
  const size = await page.evaluate(() => {
    ['latesmile', 'blink', 'breath', 'pause'].forEach(k => toggleOpt('microact', k));
    return state.microact.size;
  });
  expect(size).toBe(3);
  const out = await build(page, { microact: ['relaxed', 'blink'], emotion: ['burst'] });
  const line = out.split('\n').find(l => l.startsWith('【表演】'));
  expect(line).toContain('偶尔自然眨眼');
  expect(line).toContain('语气放松');
});

test('한국어 보기에서 새 블록 제목이 온전히 번역된다', async ({ page }) => {
  await openMaker(page);
  const out = await build(page, { cambody: ['tripod'], microact: ['blink'], lightlock: ['lock'] });
  const ko = await page.evaluate(text => translateToKorean(text), out);
  expect(ko).toContain('【카메라 몸체】');
  expect(ko).toContain('【작은 연기】');
  expect(ko).toContain('【조명 고정】');
});

test('자연스러움 점검: 흔한 한 장면은 경고하지 않고, 진짜 위험만 잡는다', async ({ page }) => {
  await openMaker(page);
  const result = await page.evaluate(() => {
    const slots = ['0-3', '3-6', '6-9', '9-12'];
    const calm = naturalnessWarnings([
      { scene: '坐在咖啡馆窗边，手握咖啡杯，微笑看向镜头' },
      { scene: '拿起一罐能量饮料' },
      { scene: '一群鸽子从广场飞过' },
      { scene: '她系上围裙' }
    ], slots);
    const risky = naturalnessWarnings([
      { scene: '一群人冲进房间' },
      { scene: '她抓住他的手臂' },
      { scene: '魔法爆炸照亮整个房间' },
      { scene: '她走进门然后坐下接着倒茶再把杯子推过去' }
    ], slots);
    return { calm, risky };
  });
  expect(result.calm).toEqual([]);
  expect(result.risky.length).toBe(4);
});

test('AI 구성 스키마와 검증이 손 칸(hands)을 받는다', async ({ page }) => {
  await openMaker(page);
  const fields = await page.evaluate(() => {
    const tool = JSON.stringify(buildCompositionTool('t2v'));
    return { schemaHasHands: tool.includes('"hands"'), microactCapped: tool.includes('"maxItems":3') };
  });
  expect(fields.schemaHasHands).toBe(true);
  expect(fields.microactCapped).toBe(true);
});

test('말하는 주체를 비워도 여성 주체면 她说, 남성이면 他说로 나간다', async ({ page }) => {
  await openMaker(page);
  const result = await page.evaluate(() => {
    const run = (subject) => {
      applySelection({ axes: { task: ['t2v'], duration: ['15s'], lang: ['ko'], voice: ['calm'], emotion: ['joy'], camera: ['B'], audio: ['amb'], quality: ['hd'] } });
      const s = document.getElementById('ci_subject'); s.value = subject; s.dispatchEvent(new Event('input'));
      const d = document.getElementById('ci_dialog'); d.value = '안녕하세요'; d.dispatchEvent(new Event('input'));
      renderPrompt();
      return buildPrompt();
    };
    return { female: run('一位韩国女性塔罗大师'), male: run('一位中年男性咨询师'), other: run('一只橘猫和其他小动物') };
  });
  expect(result.female).toContain('她说');
  expect(result.female).not.toContain('他说');
  expect(result.male).toContain('他说');
  expect(result.other).not.toContain('她说');
});

/* 2026-12-15 자유 기획 결정(D2): 「现实人脸·现实品牌·水印」 같은 결함 막기 부정문은 늘 붙이지 않는다 — 기획이 원할 때 제약 칸으로.
   그래서 사진 참조가 있든 없든 「现实人脸」은 나오지 않는다 (사진 참조와 부딪히던 문제도 함께 사라짐) */
test('사람 사진 참조가 있든 없든 「现实人脸」 고정 부정문을 붙이지 않는다', async ({ page }) => {
  await openMaker(page);
  const result = await page.evaluate(() => {
    const run = (refmat) => {
      applySelection({ axes: Object.assign({ task: ['r2v'], duration: ['15s'], lang: ['ko'], emotion: ['joy'], camera: ['B'], audio: ['amb'], quality: ['hd'] }, refmat ? { refmat } : {}) });
      renderPrompt();
      return buildPrompt();
    };
    return { photo: run(['imgchar', 'audiovoice']), voiceOnly: run(['audiovoice']) };
  });
  expect(result.photo).not.toContain('现实人脸');
  expect(result.voiceOnly).not.toContain('现实人脸');
  expect(result.voiceOnly).not.toContain('不要生成水印');
});

test('상담사 프리셋 2개: 모든 키가 유효하고 사진(얼굴만)+음성 참조·카메라 몸체가 나간다', async ({ page }) => {
  await openMaker(page);
  const result = await page.evaluate(() => ['counsel_interview', 'counsel_selfie'].map(id => {
    const preset = BUILTIN_PRESETS.find(item => item.id === id);
    const bad = [];
    ['basic', 'full'].forEach(mode => Object.entries(preset[mode]).forEach(([axisId, keys]) => {
      const axis = AXES.find(a => a.id === axisId);
      if (!axis) bad.push(`${mode}.${axisId}`);
      else keys.forEach(k => { if (!axis.options.some(o => o.k === k)) bad.push(`${mode}.${axisId}.${k}`); });
    }));
    applySelection({ axes: preset.full }); renderPrompt();
    return { id, bad, out: buildPrompt() };
  }));
  for (const r of result) {
    expect(r.bad).toEqual([]);
    expect(r.out).toContain('只采用图 1的五官');
    expect(r.out).toContain('图 1 中的人物使用音频 1 的音色说话');
    expect(r.out).not.toContain('现实人脸');
    expect(r.out).toContain('【机位设定】');
    expect(r.out).toContain('【光线统一】');
  }
  expect(result[0].out).toContain('三脚架');
  expect(result[1].out).toContain('自拍');
});
