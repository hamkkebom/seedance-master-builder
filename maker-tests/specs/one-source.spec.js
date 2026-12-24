import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMaker, MAKER_FILE } from './helpers.js';
import { MODEL_SPECS } from '../../server/src/models.mjs';
import { guardLog, redact } from '../../server/src/log.mjs';

/*
 * 같은 내용은 한 곳에만 (2026-12-24).
 * 로그인 통행증의 모양이 메이커 안 다섯 곳에 따로 있어서, 한 곳을 놓쳐 사람별 계정으로는 완성본을 구울 수 없었다.
 * 영상 모델의 한도도 여러 곳에 흩어져 MAGI-2 글자 수가 메이커(15,000)와 서버 · 도우미(25,000)에서 달랐다.
 *  · 메이커 안: 표 하나(window.SeedancePass · window.SeedanceModels)만 읽는다
 *  · 메이커 · 팀 영상 서버 · PC 도우미 · 중계 서버: 따로 도는 프로그램이라 표가 하나씩 있다 → 여기서 견준다
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const HTML = readFileSync(MAKER_FILE, 'utf8').replace(/\r\n/g, '\n');
const SIGN = 'a1'.repeat(32), EXP = '1798100000000';
const TEAM = `mk1.${EXP}.${SIGN}`, PERSON = `mk2.12.3.${EXP}.${SIGN}`;
const BROKEN = ['', 'sk-test', `mk3.${EXP}.${SIGN}`, `mk2.${EXP}.${SIGN}`, `mk1.12.3.${EXP}.${SIGN}`, `${TEAM}0`, ` ${TEAM}`, PERSON.slice(0, -1)];

/* 파일 글에서 「const 이름 = /…/;」 의 정규식을 꺼낸다 */
function shape(file, name) {
  const m = new RegExp(`const ${name} = /(.+?)/([a-z]*);`).exec(file);
  if (!m) throw new Error(`${name} 을 찾지 못했어요 — 이름을 바꿨으면 이 시험도 바꾸세요`);
  return new RegExp(m[1], m[2]);
}
/* 도우미는 불러오면 바로 켜지는 프로그램이라 표만 글에서 꺼낸다 */
function helperSpecs() {
  const file = read('tools', 'hf-helper.mjs'), at = file.indexOf('const MODEL_SPECS = {');
  if (at < 0) throw new Error('도우미의 MODEL_SPECS 를 찾지 못했어요');
  return new Function(`return ${file.slice(file.indexOf('{', at), file.indexOf('\n};', at) + 2)}`)();
}
const media = m => ({ count: m.max, min: m.range[0], max: m.range[1], total: m.total });

test('메이커에서 통행증의 모양을 아는 곳은 하나뿐이다', async () => {
  /* 설명 글의 mk1.… 은 두고, 코드에서 통행증을 알아보는 모든 꼴(정규식 mk1 · mk[12] · mk\d · mk(?:…), 따옴표 안의 mk1. )을 센다 */
  const lines = HTML.split('\n').filter(line => /mk(?:[12]\\\.|\\d|\[|\()|['"`]mk[12]\b/.test(line));
  expect(lines.length, `통행증 모양을 따로 적지 말고 window.SeedancePass 를 쓰세요:\n${lines.join('\n')}`).toBe(3);   // SHAPE · 사람 번호 꺼내기 · 기록에서 통행증 가리기
  expect(HTML.split("'seedanceMakerClient'").length - 1).toBe(1);   // 이 브라우저의 표시도 한 곳에서 만든다
  expect(HTML.match(/['"`]X-Maker-Client/g)).toHaveLength(1);       // 서버로 보내는 머리말도 한 곳에서 만든다
  expect(HTML.match(/['"`]X-Helper-Token['"`]: (?:token|serverPass|pass|String)\(/g)).toHaveLength(3);   // 공용 표 하나 + PC 도우미의 연결 번호 둘 (통행증이 아니다)
});

test('메이커 · 팀 영상 서버 · 중계 서버가 같은 통행증을 받는다', async ({ page }) => {
  await openMaker(page);
  const seen = await page.evaluate(list => list.map(v => window.SeedancePass.ok(v)), [TEAM, PERSON, ...BROKEN]);
  const auth = read('server', 'src', 'auth.mjs');
  const relay = [shape(read('supabase', 'functions', 'seedance-maker', 'users.ts'), 'PASS2_RE')];
  const relayTeam = /\/(\^mk1.+?)\/\.exec\(token/.exec(read('supabase', 'functions', 'seedance-maker', 'index.ts'));
  relay.push(new RegExp(relayTeam[1]));
  const server = [shape(auth, 'SHAPE'), shape(auth, 'SHAPE_USER')];
  const want = [true, true, ...BROKEN.map(() => false)];
  const by = list => [TEAM, PERSON, ...BROKEN].map(v => list.some(re => re.test(v)));
  expect(seen).toEqual(want);
  expect(by(server)).toEqual(want);
  expect(by(relay)).toEqual(want);
});

test('보내는 머리말: 두 가지 로그인 모두 통행증과 이 브라우저의 표시가 붙고, 고른 계정은 사람별 계정에만', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(([team, person]) => {
    const P = window.SeedancePass, box = document.getElementById('aiApiKey');
    const at = value => { box.value = value; P.pickAccount('slot-2'); return { token: P.token(), key: P.accountKey(), picked: P.pickedAccount(), headers: P.headers(P.pickedAccount()) }; };
    return { none: at('sk-test'), team: at(team), person: at(` ${person} `), client: P.client() };
  }, [TEAM, PERSON]);
  expect(r.client).toMatch(/^[0-9a-f]{32}$/);
  expect(r.none).toEqual({ token: '', key: '', picked: '', headers: { 'X-Helper-Token': '', 'X-Maker-Client': r.client } });
  expect(r.team).toEqual({ token: TEAM, key: '', picked: '', headers: { 'X-Helper-Token': TEAM, 'X-Maker-Client': r.client } });
  expect(r.person).toEqual({ token: PERSON, key: 'seedanceHfAccount.12', picked: 'slot-2', headers: { 'X-Helper-Token': PERSON, 'X-Maker-Client': r.client, 'X-Maker-Account': 'slot-2' } });
});

test('팀 영상 서버의 로그는 두 가지 통행증을 모두 가린다', async () => {
  const lines = [];
  const log = guardLog({ info: (msg, fields) => lines.push(JSON.stringify([msg, fields])), warn() {}, error() {} });
  for (const pass of [TEAM, PERSON]) { log.info('시험', { note: `앞 ${pass} 뒤` }); lines.push(redact(`앞 ${pass} 뒤`)); }
  expect(lines).toHaveLength(4);
  for (const line of lines) { expect(line).not.toContain(SIGN.slice(0, 16)); expect(line).toContain('앞 [가림] 뒤'); }
});

test('영상 모델의 한도가 메이커 · 팀 영상 서버 · PC 도우미에서 같다', async ({ page }) => {
  await openMaker(page);
  /* Infinity 는 브라우저에서 넘어올 때도 그대로다 (Playwright) */
  const maker = await page.evaluate(() => JSON.parse(JSON.stringify(window.SeedanceModels, (k, v) => (v === Infinity ? 'Infinity' : v))));
  const plain = v => JSON.parse(JSON.stringify(v, (k, x) => (x === Infinity ? 'Infinity' : x)));
  const helper = helperSpecs();
  expect(Object.keys(MODEL_SPECS).sort()).toEqual(Object.keys(maker).sort());
  expect(Object.keys(helper).sort()).toEqual(Object.keys(maker).sort());
  for (const [id, m] of Object.entries(maker)) {
    const s = MODEL_SPECS[id], h = helper[id];
    const row = (x, audios) => plain({ max: x.max, chars: x.chars, images: x.images, fixedRes: x.fixedRes, video: media(x.videos), audios });
    const want = { max: m.max, chars: m.chars, images: m.images, fixedRes: m.fixedRes, video: m.video, audios: m.audio.count };
    expect(row(s, s.audios.max), `${id}: 메이커 ↔ server/src/models.mjs`).toEqual(want);
    expect(row(h, h.audios), `${id}: 메이커 ↔ tools/hf-helper.mjs`).toEqual(want);
    expect(plain(media(s.audios)), `${id}: 참고 소리`).toEqual(m.audio);
    const says = x => [x.resolutions, x.resolution, x.durationText, x.charsText, x.videos.lengthText || '', x.videos.totalText || ''];
    expect(says(h), `${id}: 서버 ↔ 도우미의 해상도 · 안내 글`).toEqual(says(s));
    expect([s.durationText, s.charsText].every(text => typeof text === 'string' && text), `${id}: 안내 글이 빠졌어요`).toBe(true);
  }
});

test('메이커의 화면과 글쓰기가 그 표를 쓴다 — 모델 줄에 한도를 따로 적지 않는다', async ({ page }) => {
  await openMaker(page);
  const r = await page.evaluate(() => ({
    tools: VIDEO_TOOLS.map(t => [t.id, t.name, t.max]),
    table: Object.entries(window.SeedanceModels).map(([id, m]) => [id, m.name, m.max]),
    refs: Object.entries(window.SeedanceRefLimits).map(([id, row]) => [id, row.video.name, row.video.is, row.video.count, row.audio.count]),
    media: Object.entries(window.SeedanceModels).map(([id, m]) => [id, m.video.count, m.audio.count]),
  }));
  expect(r.tools).toEqual(r.table);
  expect(r.refs.map(x => [x[0], x[3], x[4]])).toEqual(r.media);
  expect(r.refs.map(x => x[2])).toEqual(['Happy Wan은', 'Seedance 2.5는', 'MAGI-2는', 'Muse Video 2는', 'Kling 4.5는']);
  const start = HTML.indexOf('const VIDEO_MODELS = ['), block = HTML.slice(start, HTML.indexOf('\n].map(', start));
  expect(Array.from(block.matchAll(/\{ id: '([a-z0-9_]+)'/g)).map(m => m[1])).toEqual(r.table.map(x => x[0]));   // 창의 차례도 같다
  expect(block).not.toMatch(/\b(?:name|max|chars|images|fixedRes): /);
  /* 글쓰기 방식: 모델마다 한 줄, 저마다 자기 모델의 한도를 읽는다 */
  const at = HTML.indexOf('const CHAT_WRITERS = ');
  expect(at).toBeGreaterThan(0);
  const writers = HTML.slice(at, HTML.indexOf('\n});', at));
  expect(writers).not.toMatch(/\b(?:chars|images): \d/);
  const rows = Array.from(writers.matchAll(/^  ([a-z0-9_]+): Object\.freeze\(\{(.*)$/gm));
  expect(rows.map(m => m[1]).sort()).toEqual(r.table.map(x => x[0]).sort());
  for (const [, id, line] of rows) {
    const used = Array.from(line.matchAll(/window\.SeedanceModels\.([a-z0-9_]+)\.(?:chars|images)/g)).map(m => m[1]);
    expect(used.length, `${id}: 글쓰기 줄이 공용 표를 읽지 않아요`).toBeGreaterThan(0);
    expect(new Set(used), `${id}: 다른 모델의 한도를 읽고 있어요`).toEqual(new Set([id]));
  }
});

test('나중에 더한 모델은 그 모델을 모르는 옛 서버 · 옛 도우미에서 고를 수 없다 — 옛 도우미는 모르는 모델을 Seedance 로 만들었다', async () => {
  const start = HTML.indexOf('const VIDEO_MODELS = ['), block = HTML.slice(start, HTML.indexOf('\n].map(', start));
  const rows = block.split(/(?=\{ id: ')/).slice(1).map(row => ({ id: /id: '([a-z0-9_]+)'/.exec(row)[1], feature: (/[ ,]feature: '([a-z0-9-]+)'/.exec(row) || [])[1], helper: (/helperVersion: (\d+)/.exec(row) || [])[1] }));
  const app = read('server', 'src', 'app.mjs'), features = app.slice(app.indexOf('const features = () => ['), app.indexOf('];', app.indexOf('const features = () => [')));
  expect(rows.map(r => r.id).sort()).toEqual(Object.keys(MODEL_SPECS).sort());
  for (const r of rows.filter(x => !['seedance_2_5', 'magi_2'].includes(x.id))) {   // 이 둘은 처음부터 있었다
    expect(r.feature, `${r.id}: VIDEO_MODELS 에 feature 가 없어요`).toBeTruthy();
    expect(Number(r.helper), `${r.id}: VIDEO_MODELS 에 helperVersion 이 없어요`).toBeGreaterThan(0);
    expect(features, `${r.id}: server/src/app.mjs 의 features 에 ${r.feature} 가 없어요`).toContain(`'${r.feature}'`);
  }
});
