// 콘티(스토리보드) — /storyboard · /storyboard/cost · /storyboard/list · /storyboard/image (spec 7.4, 9.2 의 「storyboard image」).
// 기대 값은 spec 과 PC 도우미(tools/hf-helper.mjs 576–647번째 줄)에서 옮겨 적었다 — 서버 코드에서 가져오지 않는다.
// 콘티 그림 받기는 가짜 전송(httpsGet)을 끼워 본다: 어떤 시험도 진짜 인터넷으로 나가지 않는다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import { createClock, startServer, waitFor, whoOf } from './helpers/harness.mjs';
import { FAKE, jpegBytes, PARITY_LIMITS, pngBytes, UUID_RE, webpBytes } from './helpers/parity-cases.mjs';
import {
  argvOf, assertJsonAnswer, auditLines, boardArgv, boardCostArgv, callsOf, clientTag, createsOf, deferred, expectFail, expectInput, foldersHolding, G, INPUT,
  MAX_BOARD_BODY, MAX_GEN_BODY, MB, PHOTO_MAX, PHOTO_PREFIX, placeholders, settledCreates, sha256, uniquePhoto, uniquePrompt, used, videoBody,
} from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const BOARD_RATIOS = Object.freeze(['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9', '9:8', '8:9', '4:5', '5:4']);   // 도우미의 BOARD_RATIOS (spec 7.4)
const AUDIT_KEYS = Object.freeze(['client', 'credits', 'draft', 'fromDraft', 'job', 'kind', 'model', 'msg', 'quality', 'refs', 'resolution', 'rid', 'seconds', 'who']);   // spec 7.2-12
const IMAGE_LIST_ARGV = Object.freeze(['generate', 'list', '--image', '--size', '60']);

const post = (server, body, more = {}) => server.request('POST', '/storyboard', { body, ...more });
const boardCost = (server, query = '') => server.request('GET', `/storyboard/cost${query ? `?${query}` : ''}`);
const boardList = (server, more) => server.request('GET', '/storyboard/list', more);
const image = (server, id) => server.request('GET', `/storyboard/image?id=${encodeURIComponent(id)}`);
const ok = (r, where = '') => { assert.equal(r.status, 200, `${where} ${r.status} ${r.text}`); assertJsonAnswer(r, where); return r; };
const costs = (server) => callsOf(server, 'generate cost');
const byText = (a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
// 통행증을 먼저 한 번 확인시켜 둔다 — 검사에서 떨어지는 요청이라 프로그램은 뜨지 않는다
async function warm(server) {
  expectInput(await boardCost(server), 400, INPUT.value, '준비');
  server.resetCalls();
}
// Higgsfield 가 주는 콘티 한 줄
const boardRow = (id, more = {}) => ({
  id, created_at: '2026-12-02T09:30:12.640000Z', display_name: 'GPT Image 2.6', job_type: 'gpt_image_2_6', status: 'completed',
  params: { aspect_ratio: '16:9', prompt: '콘티 4컷: 창가의 찻잔, 비, 손, 미소.', quality: 'high', resolution: '2k', medias: [] },
  result_url: `https://cdn.example.invalid/images/${id}.png`, min_result_url: `https://cdn.example.invalid/images/${id}_min.webp`, ...more,
});
const registered = (ids, at, kind = 'board', c = '') => Object.fromEntries(ids.map((id) => [id, { k: kind, at, c }]));
const answer = (type, body, headers = {}) => () => ({ status: 200, headers: { ...(type ? { 'content-type': type } : {}), ...headers }, body });
const hop = (location, status = 302) => () => ({ status, headers: location === null ? {} : { location }, body: '' });
// 받지 않은 그림: spec 은 「받지 않는다」만 정했다(앞머리가 다름 · 안쪽 주소 · 넘기기 초과) → 도우미의 두 「받지 못했어요」 문장 중 하나, 502
function expectNotFetched(r, where) {
  const note = `${where}: ${r.status} ${r.text}`;
  assert.equal(r.status, 502, note);
  assert.deepEqual(Object.keys(r.json || {}).sort(), ['code', 'error'], note);
  assert.equal(r.json.code, 'bad_input', note);
  assert.ok([INPUT.boardFetch, INPUT.boardRetry].includes(r.json.error), note);
  assertJsonAnswer(r, note);
}

// 콘티 그림 시험장: 경우마다 새 번호를 등록하고, 「프로그램이 답하는 줄」과 「그림 주소가 답하는 것」을 정해 서버 하나를 띄운다.
//   case = { name, url?(그림 주소), net?(그 주소의 답: (url, opts) => { status, headers, body }), more?({ 주소: 답 }),
//            row?((id, url) => 프로그램의 답), fields?(줄에 덮어쓸 칸), rule?(가짜 CLI 규칙을 통째로) }
async function gallery(t, cases, serverOptions = {}) {
  const clock = createClock({ frozen: true });   // 멈춘 시계 — generate get 은 번호마다 기억된다 (경우마다 번호가 다르다)
  const requests = [];                           // 서버가 그림을 받으러 간 주소들 (순서대로)
  const routes = new Map();
  const scenario = {};
  for (const c of cases) {
    c.id = randomUUID();
    if (c.url === undefined) c.url = `https://cdn.example.invalid/images/${c.id}.png`;
    if (c.net) routes.set(c.url, c.net);
    for (const [url, route] of Object.entries(c.more || {})) routes.set(url, route);
    scenario[`generate get ${c.id}`] = c.rule || { out: c.row ? c.row(c.id, c.url) : boardRow(c.id, { result_url: c.url, ...c.fields }) };
  }
  const httpsGet = async (url, opts) => {
    requests.push(url);
    const route = routes.get(url);
    if (!route) throw Object.assign(new Error('getaddrinfo ENOTFOUND (시험이 정하지 않은 주소)'), { code: 'ENOTFOUND' });
    return route(url, opts || {});
  };
  const server = await startServer({ ...ROOMY, clock, httpsGet, scenario, state: { jobs: registered(cases.map((c) => c.id), clock.now()) }, ...serverOptions });
  t.after(() => server.close());
  await warm(server);
  return { server, requests, clock };
}

describe('콘티 (storyboard)', { concurrency: 5 }, () => {
  /* ---------- GET /storyboard/cost ---------- */
  it('7.4 GET /storyboard/cost: 인자는 도우미 603–609번째 줄 그대로 — 비율 12가지, 참조 사진은 0~16장, 인자마다 10분 기억', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({ ...ROOMY, clock });
    t.after(() => server.close());
    await warm(server);
    const credits = { credits: FAKE.cost.board };
    for (const r of await Promise.all(BOARD_RATIOS.map((ratio) => boardCost(server, `aspect_ratio=${ratio}`)))) assert.deepEqual(ok(r).json, credits);
    await server.idle();
    assert.deepEqual(costs(server).map(argvOf).sort(byText), BOARD_RATIOS.map((ratio) => boardCostArgv({ aspect: ratio })).sort(byText), '비율마다 한 번, 정확히 그 인자로');

    // 사진 수: 반올림하고 0~16 으로 자른다. 같은 인자가 되는 물음은 다시 묻지 않는다
    server.resetCalls();
    const base = 'aspect_ratio=16:9';
    const seen = [];
    for (const [query, count] of [['images=2', 2], ['images=1.5', 2], ['images=4', 4], ['images=19', 16], ['images=99999', 16], ['images=3.4', 3]]) {
      assert.deepEqual(ok(await boardCost(server, `${base}&${query}`), query).json, credits, query);
      const argv = boardCostArgv({ extra: placeholders(count) });
      if (!seen.some((x) => JSON.stringify(x) === JSON.stringify(argv))) seen.push(argv);
      assert.deepEqual(costs(server).map(argvOf), seen, query);
    }
    for (const query of [base, `${base}&images=0`, `${base}&images=-1`, `${base}&images=abc`, `${base}&images=0.4`, `${base}&images=`, `images=0&${base}`, 'aspect_ratio=16%3A9', `${base}&duration=99&resolution=4k`]) {
      assert.deepEqual(ok(await boardCost(server, query), query).json, credits, query);
    }
    assert.deepEqual(costs(server).map(argvOf), seen, '사진이 없는 16:9 는 위에서 이미 물었다');

    clock.advance(599_000);
    ok(await boardCost(server, base), '9분 59초 뒤');
    assert.equal(costs(server).length, seen.length, '10분 안에는 묻지 않는다');
    clock.advance(2_000);
    ok(await boardCost(server, base), '10분 1초 뒤');
    assert.deepEqual(costs(server).map(argvOf), [...seen, boardCostArgv()], '10분이 지나면 다시 묻는다');

    // 틀린 비율은 400 이고 프로그램을 띄우지 않는다
    const before = server.cliCalls().length;
    for (const query of ['', 'aspect_ratio=2:1', 'aspect_ratio=16:9x', 'aspect_ratio=16%3A9%20--quality%3Dlow', 'ASPECT_RATIO=16:9', 'aspect_ratio=', 'images=2']) {
      expectInput(await boardCost(server, query), 400, INPUT.value, query);
    }
    assert.equal(server.cliCalls().length, before);
  });

  it('그림 품질: 보낸 단계 그대로 값을 묻고 만든다, 안 보내면 high, 모르는 단계는 400', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY });
    t.after(() => server.close());
    await warm(server);
    for (const quality of ['low', 'medium', 'xhigh', 'max']) {
      server.resetCalls();
      ok(await boardCost(server, `aspect_ratio=16:9&quality=${quality}`), quality);
      assert.deepEqual(costs(server).map(argvOf), [boardCostArgv({ quality })]);
      ok(await server.request('POST', '/storyboard', { body: { prompt: `품질 ${quality}`, aspect_ratio: '16:9', quality } }), quality);
      await server.idle();
      assert.deepEqual(server.cliCalls().map(argvOf).filter((a) => a[1] === 'create'), [boardArgv(`품질 ${quality}`, { quality })]);
    }
    server.resetCalls();
    ok(await boardCost(server, 'aspect_ratio=9:16&quality='));
    assert.deepEqual(costs(server).map(argvOf), [boardCostArgv({ aspect: '9:16' })]);
    server.resetCalls();
    for (const quality of ['ultra', 'HIGH', 'high --x']) expectInput(await boardCost(server, `aspect_ratio=1:1&quality=${encodeURIComponent(quality)}`), 400, INPUT.value, quality);
    for (const quality of ['ultra', 1, ['max']]) expectInput(await server.request('POST', '/storyboard', { body: { prompt: '품질', aspect_ratio: '16:9', quality } }), 400, INPUT.value, String(quality));
    assert.equal(server.cliCalls().length, 0);
  });

  it('7.4 GET /storyboard/cost: 한꺼번에 온 같은 물음은 한 번만 띄우고, 실패한 답은 기억하지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate cost': { delayMs: 700 } } });
    t.after(() => server.close());
    await warm(server);
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => boardCost(server, i % 2 ? 'aspect_ratio=9:16' : 'aspect_ratio=9:16&images=0')));
    for (const r of answers) assert.deepEqual(ok(r).json, { credits: FAKE.cost.board });
    await server.idle();
    assert.deepEqual(costs(server).map(argvOf), [boardCostArgv({ aspect: '9:16' })]);

    for (const [name, rule, code, ratio] of [
      ['그 밖의 실패', { code: 1, err: 'Error: upstream exploded' }, 'hf_error', '1:1'],
      ['숫자가 아닌 값', { out: { credits: null } }, 'hf_error', '3:2'],
      ['연결 실패', { code: 1, err: 'Error: dial tcp 198.51.100.7:443: i/o timeout' }, 'hf_unreachable', '2:3'],
    ]) {
      server.resetCalls();
      server.setScenario({ 'generate cost': rule });
      expectFail(await boardCost(server, `aspect_ratio=${ratio}`), code, { where: name });
      server.setScenario({});
      assert.deepEqual(ok(await boardCost(server, `aspect_ratio=${ratio}`), `${name} 뒤`).json, { credits: FAKE.cost.board });
      assert.equal(costs(server).length, 2, `${name}: 실패한 답은 기억하지 않는다`);
    }
  });

  /* ---------- POST /storyboard: 성공 ---------- */
  it('7.4 POST /storyboard: 인자 · 콘티 수 · 번호 등록 · 감사 로그 — 프롬프트는 통째로 --prompt= 한 인자, 다른 칸은 인자가 되지 못한다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const client = `maker-${randomUUID()}`;
    const canary = `CANARY${randomUUID().replace(/-/g, '')}`;
    const prompt = `${uniquePrompt('콘티')} ${canary}\n\n1컷: "안녕" '작은따옴표' $(whoami) \`id\`\n2컷: --quality=low --resolution=4k --image-references=C:\\secret.png 끝\\`;
    const r = await post(server, {
      prompt: `  \n${prompt}\t\n `, aspect_ratio: '3:2',
      // 콘티에는 없는 칸들 — 인자가 되면 안 된다
      duration: 30, resolution: '4k', model: 'magi_2', draft: true, frames: true, generate_audio: false, draft_job_id: FAKE.video.draftDone, images: 'nope',
      '--quality': 'low', extra: ['--batch_size=4'],
    }, { headers: { 'x-maker-client': client, 'x-railway-request-id': 'rw-board-0001' } });
    ok(r);
    assert.deepEqual(Object.keys(r.json).sort(), ['id', 'status']);
    assert.match(r.json.id, UUID_RE);
    assert.equal(r.json.status, 'queued');
    const creates = await settledCreates(server);
    assert.deepEqual(creates.map((call) => call.argv), [[...boardArgv(prompt, { aspect: '3:2' }), ...G]], '도우미 636번째 줄의 인자 그대로 (+ --json --no-color)');
    assert.deepEqual(server.cliCalls().filter((call) => call.argv[0] === 'generate').length, 1, '콘티 만들기는 generate get · cost 를 부르지 않는다');
    assert.equal(creates[0].hasStdin, false);
    assert.deepEqual(used(server), [0, 0, 1], '콘티 한 장 — 영상 수 · 초는 그대로');

    const saved = server.files.readState();
    assert.deepEqual(Object.keys(saved.jobs), [r.json.id]);
    assert.deepEqual([saved.jobs[r.json.id].k, saved.jobs[r.json.id].c, typeof saved.jobs[r.json.id].at], ['board', clientTag(client), 'number']);

    const lines = auditLines(server);
    assert.equal(lines.length, 1, '받아들인 만들기마다 create 한 줄');
    const { level, ...line } = lines[0];
    assert.equal(typeof level, 'string');
    assert.deepEqual(Object.keys(line).sort(), [...AUDIT_KEYS], 'spec 7.2-12 의 칸 그대로 (kind 만 board)');
    assert.deepEqual([line.msg, line.kind, line.model, line.refs, line.job, line.who, line.client, line.rid],
      ['create', 'board', 'gpt_image_2_6', 0, r.json.id, whoOf(server.pass), clientTag(client), 'rw-board-0001']);
    assert.ok(line.credits === null || line.credits === 0, '크레딧 한도를 켜지 않았으면 값을 묻지 않는다');
    // 프롬프트 · 메이커 번호는 로그에도 state.json 에도 남지 않는다
    for (const text of [server.logText(), JSON.stringify(saved)]) {
      assert.ok(!text.includes(canary), '프롬프트를 적으면 안 된다');
      assert.ok(!text.includes(client), '메이커 번호를 그대로 적으면 안 된다');
    }
  });

  it('7.4 POST /storyboard: 비율은 12가지, 안 보내면 16:9', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const jobs = [...BOARD_RATIOS.map((ratio) => ({ ratio, body: { aspect_ratio: ratio } })), { ratio: '16:9', body: {} }, { ratio: '16:9', body: { aspect_ratio: '' } }, { ratio: '16:9', body: { aspect_ratio: null } }]
      .map((job) => ({ ...job, prompt: uniquePrompt(`비율 ${job.ratio}`) }));
    // 한 번에 넷씩 (만들기는 둘이 돌고 넷까지 줄을 선다 — spec 6.3)
    for (let i = 0; i < jobs.length; i += 4) {
      for (const r of await Promise.all(jobs.slice(i, i + 4).map((job) => post(server, { prompt: job.prompt, ...job.body })))) ok(r);
    }
    const creates = await settledCreates(server);
    assert.deepEqual(creates.map(argvOf).sort(byText), jobs.map((job) => boardArgv(job.prompt, { aspect: job.ratio })).sort(byText));
    assert.deepEqual(used(server), [0, 0, jobs.length]);
    assert.equal(new Set(Object.keys(server.files.readState().jobs)).size, jobs.length, '만든 콘티마다 번호를 적어 둔다');
  });

  it('7.4 · 6.6 POST /storyboard 의 참조 사진: --image-references= 로 넘기고, 프로그램이 도는 동안 있고, 끝나면(성공 · 실패) 지운다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const outcomes = [
      ['성공', {}, 200, 4],
      ['그 밖의 거절', { 'generate create': { code: 1, err: 'Error: rejected' } }, 502, 2],
      ['번호 없는 성공', { 'generate create': { code: 0, out: 'ok\n' } }, 504, 1],
    ];
    let boards = 0;
    for (const [name, scenario, status, count] of outcomes) {
      server.setScenario(scenario);
      server.resetCalls();
      const photos = ['png', 'jpeg', 'webp', 'png'].slice(0, count).map((type) => uniquePhoto(type));
      const prompt = uniquePrompt(`사진 ${name}`);
      const r = await post(server, { prompt, aspect_ratio: '9:16', images: photos.map((p) => p.url) });
      assert.equal(r.status, status, `${name}: ${r.text}`);
      boards += 1;   // 세 경우 모두 자리를 쓴다 (성공 · 「그 밖」 · 「모름」— spec 7.2-12)
      const [call] = createsOf(server);
      assert.deepEqual(argvOf(call), boardArgv(prompt, { aspect: '9:16', extra: photos.map((p) => `--image-references=<file:${p.ext}:${p.bytes.length}:${p.hash}>`) }), name);
      // 가짜 CLI 는 뜨는 순간 사진 파일을 읽어 적어 둔다 → 그때 파일이 있었고 내용이 보낸 것과 같았다
      assert.deepEqual(call.files.map((f) => [f.flag, path.basename(f.path)]), photos.map((p, i) => ['--image-references', `ref${i + 1}.${p.ext}`]), `${name}: 파일 이름 (도우미 321번째 줄)`);
      const folders = [...new Set(call.files.map((f) => path.dirname(f.path)))];
      assert.equal(folders.length, 1, `${name}: 한 요청의 사진은 한 폴더에`);
      assert.equal(path.dirname(folders[0]), path.resolve(tmpdir()), `${name}: os.tmpdir() 바로 아래`);
      assert.ok(path.basename(folders[0]).startsWith(PHOTO_PREFIX), `${name}: 폴더 이름 ${path.basename(folders[0])}`);
      await waitFor(() => !existsSync(folders[0]), { timeoutMs: 3000, message: `${name}: 사진 폴더가 남아 있어요 (${folders[0]})` });
      for (const photo of photos) assert.deepEqual(foldersHolding(photo), [], name);
      assert.deepEqual(used(server), [0, 0, boards], name);
    }
    assert.equal(auditLines(server).length, 1);
    assert.equal(auditLines(server)[0].refs, 4, '감사 로그의 refs = 참조 사진 수');
  });

  /* ---------- POST /storyboard: 입력 검사 ---------- */
  it('7.4 POST /storyboard: 잘못된 입력은 도우미 624–632번째 줄의 순서 · 문장 그대로 — 띄우지 않고, 세지 않고, 사진도 남기지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    server.resetCalls();
    const gif = `data:image/gif;base64,${Buffer.from('GIF89a\u0001\u0000\u0001\u0000', 'latin1').toString('base64')}`;
    const good = uniquePhoto('png');
    const png = (n) => uniquePhoto(n % 2 ? 'jpeg' : 'png').url;
    const long = '콘'.repeat(32001);
    const cases = [
      ['프롬프트 없음', { aspect_ratio: '16:9' }, 400, INPUT.boardPromptEmpty],
      ['빈 프롬프트', { prompt: '', aspect_ratio: '16:9' }, 400, INPUT.boardPromptEmpty],
      ['공백뿐인 프롬프트', { prompt: ' \n\t ', aspect_ratio: '16:9' }, 400, INPUT.boardPromptEmpty],
      ['32001자', { prompt: long, aspect_ratio: '16:9' }, 413, INPUT.boardPromptLong],
      ['-로 시작', { prompt: '--quality=low 콘티', aspect_ratio: '16:9' }, 400, INPUT.promptDash],
      ['공백 뒤 -로 시작', { prompt: ' \n-콘티', aspect_ratio: '16:9' }, 400, INPUT.promptDash],
      ['NUL 글자', { prompt: '콘티 a\u0000b', aspect_ratio: '16:9' }, 400, INPUT.promptChars],
      ['없는 비율', { prompt: '콘티', aspect_ratio: '2:1' }, 400, INPUT.ratio],
      ['비율에 붙인 글', { prompt: '콘티', aspect_ratio: '16:9 --quality=low' }, 400, INPUT.ratio],
      ['사진 17장', { prompt: '콘티', aspect_ratio: '16:9', images: Array.from({ length: 17 }, (_, i) => png(i)) }, 400, INPUT.photos16],
      ['gif', { prompt: '콘티', aspect_ratio: '16:9', images: [gif] }, 400, INPUT.photoType],
      ['data URL 이 아닌 사진', { prompt: '콘티', aspect_ratio: '16:9', images: ['https://cdn.example.invalid/a.png'] }, 400, INPUT.photoType],
      ['좋은 사진 뒤의 나쁜 사진', { prompt: '콘티', aspect_ratio: '16:9', images: [good.url, gif] }, 400, INPUT.photoType],
      ['앞머리가 다른 사진', { prompt: '콘티', aspect_ratio: '16:9', images: [`data:image/png;base64,${jpegBytes(1).toString('base64')}`] }, 400, INPUT.photoBroken],
      ['빈 사진', { prompt: '콘티', aspect_ratio: '16:9', images: ['data:image/png;base64,===='] }, 413, INPUT.photoSize],
      // 순서: 프롬프트 → 비율 → 사진 수 → 사진 내용
      ['순서: 프롬프트가 비율보다 먼저', { prompt: '', aspect_ratio: '2:1', images: Array.from({ length: 17 }, () => gif) }, 400, INPUT.boardPromptEmpty],
      ['순서: 길이가 -보다 먼저', { prompt: `-${long}`, aspect_ratio: '2:1' }, 413, INPUT.boardPromptLong],
      ['순서: 비율이 사진 수보다 먼저', { prompt: '콘티', aspect_ratio: '2:1', images: Array.from({ length: 17 }, () => gif) }, 400, INPUT.ratio],
      ['순서: 사진 수가 사진 내용보다 먼저', { prompt: '콘티', aspect_ratio: '16:9', images: Array.from({ length: 17 }, () => gif) }, 400, INPUT.photos16],
    ];
    for (const [name, body, status, text] of cases) expectInput(await post(server, body), status, text, name);
    // 10MB 를 1바이트 넘는 사진
    const big = uniquePhoto('png', PHOTO_MAX + 1);
    expectInput(await post(server, { prompt: '콘티', aspect_ratio: '16:9', images: [good.url, big.url] }), 413, INPUT.photoSize, '10MB + 1');
    await server.idle();
    assert.deepEqual(server.cliCalls(), [], '검사에서 떨어진 요청은 프로그램을 띄우지 않는다');
    assert.deepEqual(used(server), [0, 0, 0], '세지 않는다');
    assert.equal(auditLines(server).length, 0);
    await waitFor(() => foldersHolding(good).length === 0 && foldersHolding(big).length === 0, { timeoutMs: 3000, message: '거절된 요청의 사진이 남아 있어요' });
    // 같은 틀린 요청을 다시 보내도 같은 답이다 (접수 중 409 가 아니다)
    expectInput(await post(server, { prompt: '', aspect_ratio: '16:9' }), 400, INPUT.boardPromptEmpty, '다시');
  });

  it('7.1 · 7.4 콘티 본문은 180MB 까지: 알린 길이가 넘으면 읽지 않고 413, 길이를 알리지 않아도 읽다가 넘으면 413', { timeout: 90000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { bodyIdleMs: 1500, bodyDeadlineMs: 30000 } });
    t.after(() => server.close());
    server.resetCalls();
    assert.equal(MAX_BOARD_BODY, MAX_GEN_BODY, '콘티와 영상의 본문 한도는 같다');

    // (1) 알린 길이가 한도를 넘는다 → 본문을 한 바이트도 받지 않고 곧바로 413
    const declared = await server.request('POST', '/storyboard', { headers: { 'content-type': 'application/json', 'content-length': String(MAX_BOARD_BODY + 1) }, end: false });
    expectInput(declared, 413, INPUT.bigBoard, '알린 길이 초과');
    assert.ok(declared.ms < 2000, `기다리지 않는다 (${declared.ms}ms)`);
    assert.equal(declared.headers.connection, 'close');

    // (2) 한도와 꼭 같은 길이는 크기로 거절하지 않는다 → 본문을 기다리다 408 (멈춘 시간 1.5초로 줄였다)
    const atCap = await server.request('POST', '/storyboard', { headers: { 'content-type': 'application/json', 'content-length': String(MAX_BOARD_BODY) }, end: false });
    expectFail(atCap, 'slow_upload', { where: '한도와 같은 길이' });

    // (3) 길이를 알리지 않고(chunked) 한도보다 많이 보낸다 → 읽다가 413
    const filler = Buffer.alloc(MB, 0x61);
    let sent = 0;
    const streamed = await server.request('POST', '/storyboard', {
      rawBody: '{"prompt":"', chunked: true, end: false, timeoutMs: 60000,
      onRequest: (req) => {
        req.on('error', () => {});   // 서버가 답한 뒤에는 더 쓰지 못한다 — 괜찮다
        const pump = () => {
          while (!req.destroyed && sent <= MAX_BOARD_BODY + 2 * MB) {
            sent += filler.length;
            if (!req.write(filler)) { req.once('drain', pump); return; }
          }
        };
        pump();
      },
    });
    expectInput(streamed, 413, INPUT.bigBoard, `길이 없이 ${Math.round(sent / MB)}MB`);

    // (4) 빈 본문 · JSON 이 아닌 본문 → 400 (도우미의 문장)
    expectInput(await server.request('POST', '/storyboard', { rawBody: '' }), 400, INPUT.json, '빈 본문');
    expectInput(await server.request('POST', '/storyboard', { rawBody: '{"prompt": "콘티", ' }), 400, INPUT.json, '끊긴 JSON');
    expectInput(await server.request('POST', '/storyboard', { rawBody: 'prompt=콘티' }), 400, INPUT.json, 'JSON 이 아님');
    // 객체가 아닌 JSON → 400 (500 이 아니다)
    for (const raw of ['null', '[]', '"콘티"', '7']) {
      const r = await server.request('POST', '/storyboard', { rawBody: raw });
      assert.equal(r.status, 400, `${raw}: ${r.text}`);
      assert.equal(r.json.code, 'bad_input', raw);
    }
    await server.idle();
    assert.deepEqual(server.cliCalls(), [], '여기까지 프로그램을 띄운 요청은 없다');
    assert.deepEqual(used(server), [0, 0, 0]);

    // (5) 길이를 알리지 않은 작은 본문은 받는다 (spec 7.1: 중간 서버가 길이를 떼고 보낼 수 있다)
    const prompt = uniquePrompt('길이 없는 콘티');
    ok(await server.request('POST', '/storyboard', { body: { prompt }, chunked: true }), '길이 없는 본문');
    assert.deepEqual((await settledCreates(server)).map(argvOf), [boardArgv(prompt)]);
  });

  it('7.4 · 7.2-2 오늘 콘티 한도가 찼으면 본문을 읽지 않고 429 limit_board — 크기 · 내용 검사보다 먼저, 영상은 그대로 만들 수 있다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ limits: { ...PARITY_LIMITS, boards: 2 }, state: { board: { count: 2 } } });
    t.after(() => server.close());
    server.resetCalls();
    const full = { vars: { limit: 2 } };
    expectFail(await post(server, { prompt: uniquePrompt('한도 뒤'), aspect_ratio: '16:9' }), 'limit_board', full);
    expectFail(await post(server, { prompt: '', aspect_ratio: '2:1' }), 'limit_board', { ...full, where: '틀린 입력보다 먼저' });
    expectFail(await server.request('POST', '/storyboard', { rawBody: 'not json' }), 'limit_board', { ...full, where: 'JSON 검사보다 먼저' });
    const huge = await server.request('POST', '/storyboard', { headers: { 'content-type': 'application/json', 'content-length': String(MAX_BOARD_BODY + 1) }, end: false });
    expectFail(huge, 'limit_board', { ...full, where: '크기 검사(413)보다 먼저' });
    const unread = await server.request('POST', '/storyboard', { headers: { 'content-type': 'application/json', 'content-length': String(5 * MB) }, end: false });
    expectFail(unread, 'limit_board', { ...full, where: '본문을 기다리지 않는다' });
    assert.ok(unread.ms < 2000, `본문을 읽지 않고 답한다 (${unread.ms}ms)`);
    assert.equal(unread.headers.connection, 'close');
    assert.ok(server.connections().every((c) => c.bytesRead < 64 * 1024), '본문을 받지 않았다');
    // 콘티 한도는 영상을 막지 않는다
    ok(await server.request('POST', '/generate', { body: videoBody(uniquePrompt('영상은 된다')) }), '영상');
    const creates = await settledCreates(server);
    assert.deepEqual(creates.map((call) => call.argv[2]), ['seedance_2_5'], '콘티 만들기는 한 번도 뜨지 않았다');
    assert.deepEqual(used(server), [1, 5, 2]);
  });

  /* ---------- POST /storyboard: 프로그램이 실패했을 때 ---------- */
  it('7.4 · 7.2-12 콘티 실패 가르기: 크레딧 · 연결 전 실패는 자리를 돌려주고, 그 밖은 두고, 번호 없는 성공 · 보낸 뒤 끊김은 504 unknown_state_board', { timeout: 60000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const table = [
      ['크레딧 부족', { code: 1, err: 'Error: Not enough credits' }, 'hf_credits', 0],
      ['연결 실패 (아무 답도 받기 전)', { code: 1, err: 'Error: dial tcp 198.51.100.7:443: connect: connection refused' }, 'hf_unreachable', 0],
      // 보낸 뒤 답만 못 받았을 수 있다 → 접수됐는지 모른다 (로그인 파일은 그대로 → 로그인 풀림도 아니다)
      ['응답 없음 + 로그인 힌트 (로그인 파일은 그대로)', { code: 2, err: 'Error: higgsfield: request failed (no response received)\nHint: Run: hf auth login' }, 'unknown_state_board', 1],
      ['그 밖의 거절', { code: 3, err: 'Error: prompt: Input should be a valid string' }, 'hf_error', 1],
      ['번호 없는 성공 (빈 배열)', { code: 0, out: '[]' }, 'unknown_state_board', 1],
      ['번호 없는 성공 (글)', { code: 0, out: 'accepted\n' }, 'unknown_state_board', 1],
    ];
    let kept = 0;
    for (const [name, rule, code, keeps] of table) {
      server.setScenario({ 'generate create': rule });
      server.resetCalls();
      const r = await post(server, { prompt: uniquePrompt(name), aspect_ratio: '16:9' });
      expectFail(r, code, { where: name });
      assert.equal((await settledCreates(server)).length, 1, `${name}: 한 번 띄웠다`);
      kept += keeps;
      assert.deepEqual(used(server), [0, 0, kept], `${name}: ${keeps ? '자리를 둔다' : '자리를 돌려준다'}`);
    }
    assert.equal(auditLines(server).length, 0, '실패한 콘티는 create 줄을 남기지 않는다');
    assert.deepEqual(Object.keys((server.files.readState() || { jobs: {} }).jobs), [], '번호도 등록하지 않는다');
    // 영상 쪽 문장(「만든 영상」)이 아니라 콘티 쪽 문장(「콘티 목록」)이다
    server.setScenario({ 'generate create': { code: 0, out: '{}' } });
    const unknown = await post(server, { prompt: uniquePrompt('문장 확인'), aspect_ratio: '16:9' });
    assert.equal(unknown.json.code, 'unknown_state_board');
    assert.ok(unknown.json.error.includes('콘티 목록') && !unknown.json.error.includes('만든 영상'), unknown.json.error);
    // 로그인을 잃지 않았다 → 고쳐지면 바로 만든다
    server.setScenario({});
    ok(await post(server, { prompt: uniquePrompt('실패들 뒤'), aspect_ratio: '16:9' }));
    assert.deepEqual(used(server), [0, 0, kept + 2]);
  });

  it('7.4 · 7.2-12 콘티: 로그인 풀림 → 503 hf_login · 자리를 돌려준다 · 그 뒤로는 띄우지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': { code: 1, err: 'Error: not authenticated' } } });
    t.after(() => server.close());
    server.resetCalls();
    expectFail(await post(server, { prompt: uniquePrompt('auth'), aspect_ratio: '16:9' }), 'hf_login');
    assert.equal((await settledCreates(server)).length, 1);
    assert.deepEqual(used(server), [0, 0, 0], '자리를 돌려준다');
    server.resetCalls();
    expectFail(await post(server, { prompt: uniquePrompt('auth 뒤'), aspect_ratio: '16:9' }), 'hf_login');
    expectFail(await boardCost(server, 'aspect_ratio=16:9'), 'hf_login', { where: '읽기도 막힌다' });
    assert.equal((await settledCreates(server)).length, 0, '로그인이 풀린 뒤에는 만들기를 띄우지 않는다');
    assert.deepEqual(used(server), [0, 0, 0]);
  });

  it('7.4 · 7.2-12 콘티: 작업공간 없음 → 503 hf_workspace · 자리를 돌려준다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': { code: 4, err: 'Error: No workspace selected.\nHint: Run: hf workspace set <workspace_id>' } } });
    t.after(() => server.close());
    expectFail(await post(server, { prompt: uniquePrompt('workspace'), aspect_ratio: '16:9' }), 'hf_workspace');
    await server.idle();
    assert.deepEqual(used(server), [0, 0, 0]);
  });

  it('7.4 · 7.2-12 끝나지 않는 콘티 만들기: 기한에 끝내고 504 unknown_state_board — 자리는 돌려주지 않는다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { createKillMs: 1500, killGraceMs: 1500 }, scenario: { 'generate create': { hang: true } } });
    t.after(() => server.close());
    server.resetCalls();
    const r = await post(server, { prompt: uniquePrompt('끝나지 않는 콘티'), aspect_ratio: '16:9' });
    expectFail(r, 'unknown_state_board');
    assert.ok(r.ms >= 1300 && r.ms < 8000, `기한(1.5초)에 끝낸다 (${r.ms}ms)`);
    await server.idle(15000);
    assert.deepEqual(used(server), [0, 0, 1], '접수됐을 수 있다 → 자리를 둔다');
    assert.equal(auditLines(server).length, 0);
  });

  it('7.4 · T15 콘티의 답할 기한: 느린 프로그램 → 504 unknown_state_board, 다시 보내면 409 check_first, 끝난 뒤에는 그 번호를 준다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, timing: { responseDeadlineMs: 1000 }, scenario: { 'generate create': [{ delayMs: 4000, times: 1 }] } });
    t.after(() => server.close());
    server.resetCalls();
    const raw = JSON.stringify({ prompt: uniquePrompt('느린 콘티'), aspect_ratio: '4:5' });
    const send = () => server.request('POST', '/storyboard', { rawBody: raw });
    const late = await send();
    expectFail(late, 'unknown_state_board');
    assert.ok(late.ms >= 900 && late.ms < 3500, `기한(1초)에 답한다 — 프로그램(4초)이 끝나기 전에 (${late.ms}ms)`);
    assert.deepEqual(used(server), [0, 0, 1], '자리는 그대로');
    expectFail(await send(), 'check_first', { where: '프로그램이 아직 도는 중' });
    await server.idle(15000);
    const [line] = await waitFor(() => { const lines = auditLines(server); return lines.length ? lines : null; }, { timeoutMs: 5000, message: '뒤에서 끝난 콘티의 기록이 없어요' });
    assert.equal(line.kind, 'board');
    assert.equal(server.files.readState().jobs[line.job].k, 'board', '뒤에서 끝난 결과도 등록한다');
    const again = ok(await send(), '프로그램이 끝난 뒤');
    assert.deepEqual(again.json, { id: line.job, status: 'queued' });
    assert.equal((await settledCreates(server)).length, 1, '한 번만 띄웠다');
    assert.deepEqual(used(server), [0, 0, 1]);
  });

  /* ---------- 접수됐는지 모르는 콘티를 나중에 알아보기 ---------- */
  // 콘티 목록은 「등록된 번호」만 보여 준다. 번호 없이 끝난 콘티는 등록할 번호가 없어 영영 안 보이고 그림도 못 받았다 →
  // 같은 프롬프트 · 그 무렵에 만들어진 gpt_image_2_6 줄 하나를 그 요청의 것으로 알아본다
  const sameAt = (prompt) => (id, at, more = {}) => boardRow(id, {
    created_at: new Date(at).toISOString(), params: { aspect_ratio: '16:9', prompt, quality: 'high', resolution: '2k', medias: [] }, ...more,
  });

  it('7.4 콘티: 접수됐는지 모르는 콘티는 같은 프롬프트 · 그 무렵의 콘티 줄 하나를 우리 것으로 알아본다 (목록 · 그림 받기)', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const png = pngBytes(31);
    const prompt = uniquePrompt('알아볼 콘티');
    const row = sameAt(prompt);
    const [hit, old, otherModel, late, twin] = Array.from({ length: 5 }, () => randomUUID());
    const now = clock.now();
    const rows = [
      row(late, now + 10 * 60_000),                                   // 한참 뒤에 만들어진 것 → 아니다
      row(hit, now),                                                   // 그 무렵 · 같은 프롬프트 · 콘티 모델 → 이것
      row(otherModel, now, { job_type: 'nano_banana_2' }),             // 다른 모델 → 아니다
      row(old, now - 60 * 60_000),                                     // 한 시간 전 → 아니다
    ];
    const server = await startServer({
      ...ROOMY, clock, scenario: { 'generate create': { code: 0, out: 'accepted\n' } },
      httpsGet: async () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: png }),
    });
    t.after(() => server.close());
    await warm(server);
    expectFail(await post(server, { prompt, aspect_ratio: '16:9' }), 'unknown_state_board');
    assert.deepEqual(Object.keys(server.files.readState().jobs), [], '번호를 모르니 아직 등록하지 못했다');
    server.setScenario({ 'generate list': { out: rows }, [`generate get ${hit}`]: { out: row(hit, now) } });
    server.resetCalls();
    const list = ok(await boardList(server));
    assert.deepEqual(list.json.items.map((item) => item.id), [hit], '그 무렵 · 같은 프롬프트의 콘티 줄 하나만');
    assert.equal(callsOf(server, 'generate list').length, 1, '등록된 콘티가 없어도 알아볼 것이 있으면 묻는다');
    assert.equal(server.files.readState().jobs[hit].k, 'board', '알아본 번호는 등록한다');
    assert.equal(ok(await image(server, hit)).json.data, `data:image/png;base64,${png.toString('base64')}`, '그림도 받을 수 있다');
    expectFail(await image(server, late), 'board_not_ours');
    // 요청 하나는 줄 하나만 데려간다: 같은 프롬프트 · 같은 무렵의 줄이 더 보여도 데려오지 않는다
    clock.advance(6000);
    server.setScenario({ 'generate list': { out: [row(twin, now), ...rows] } });
    assert.deepEqual(ok(await boardList(server)).json.items.map((item) => item.id), [hit]);
    assert.equal(server.files.readState().jobs[twin], undefined);
    assert.deepEqual(used(server), [0, 0, 1]);
  });

  it('7.4 · 7.3 콘티를 만들면 콘티 목록 기억을 버린다 — 5초 안에 다시 봐도 새 콘티가 보인다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const [old, made] = [randomUUID(), randomUUID()];
    const server = await startServer({
      ...ROOMY, clock, scenario: { 'generate list': { out: [boardRow(old)] } }, state: { board: { count: 1 }, jobs: registered([old], clock.now()) },
    });
    t.after(() => server.close());
    await warm(server);
    assert.deepEqual(ok(await boardList(server)).json.items.map((item) => item.id), [old]);
    server.setScenario({ 'generate create': { out: [made] }, 'generate list': { out: [boardRow(made), boardRow(old)] } });
    assert.equal(ok(await post(server, { prompt: uniquePrompt('목록에 바로'), aspect_ratio: '16:9' })).json.id, made);
    assert.deepEqual(ok(await boardList(server), '만든 바로 뒤').json.items.map((item) => item.id), [made, old]);
    assert.equal(callsOf(server, 'generate list').length, 2);
  });

  it('7.4 콘티: 기한에 504 로 답했어도 뒤에서 번호를 받으면 그 번호만 — 같은 프롬프트의 다른 줄을 데려오지 않는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const prompt = uniquePrompt('뒤에서 끝난 콘티');
    const row = sameAt(prompt);
    const [made, stranger] = [randomUUID(), randomUUID()];
    const server = await startServer({
      ...ROOMY, clock, timing: { responseDeadlineMs: 1000 }, scenario: { 'generate create': [{ delayMs: 2500, out: [made], times: 1 }] },
    });
    t.after(() => server.close());
    await warm(server);
    expectFail(await post(server, { prompt, aspect_ratio: '16:9' }), 'unknown_state_board');
    await server.idle(15000);
    await waitFor(() => server.files.readState()?.jobs[made], { timeoutMs: 5000, message: '뒤에서 끝난 콘티를 등록하지 않았어요' });
    server.setScenario({ 'generate list': { out: [row(stranger, clock.now()), row(made, clock.now())] } });
    assert.deepEqual(ok(await boardList(server)).json.items.map((item) => item.id), [made]);
    assert.equal(server.files.readState().jobs[stranger], undefined, '번호를 받은 요청은 더 데려가지 않는다');
  });

  it('7.4 콘티: 기한(504)에 남긴 알아볼 것이 한 줄을 데려간 뒤 프로그램이 번호 없이 끝나도, 그 요청은 줄을 더 데려가지 않는다', { timeout: 60000 }, async (t) => {
    // 알아볼 것은 두 번 남는다 — 기한에 한 번, 프로그램이 번호 없이 끝날 때 또 한 번. 그 사이에 이미 한 줄을 데려갔으면 다시 넣지 않는다
    const clock = createClock({ frozen: true });
    const prompt = uniquePrompt('두 번 남는 알아볼 것');
    const row = sameAt(prompt);
    const [hit, twin] = [randomUUID(), randomUUID()];
    const now = clock.now();
    const server = await startServer({
      ...ROOMY, clock, timing: { responseDeadlineMs: 1000, createKillMs: 4000, killGraceMs: 1000 }, scenario: { 'generate create': { hang: true } },
    });
    t.after(() => server.close());
    await warm(server);
    expectFail(await post(server, { prompt, aspect_ratio: '16:9' }), 'unknown_state_board');   // 기한(1초) — 프로그램은 아직 돈다
    server.setScenario({ 'generate list': { out: [row(hit, now)] } });
    assert.deepEqual(ok(await boardList(server)).json.items.map((item) => item.id), [hit], '기한에 남긴 알아볼 것이 한 줄을 데려간다');
    await server.idle(15000);   // 프로그램은 4초에 끝내진다 — 번호 없이
    await waitFor(() => server.lines().some((l) => l.msg === 'create outcome unknown'), { timeoutMs: 5000, message: '끝내진 콘티의 「결과 모름」 기록이 없어요' });
    clock.advance(6000);   // 목록 기억(5초)을 넘긴다
    server.setScenario({ 'generate list': { out: [row(twin, now), row(hit, now)] } });
    assert.deepEqual(ok(await boardList(server)).json.items.map((item) => item.id), [hit], '요청 하나에 줄 하나');
    assert.equal(server.files.readState().jobs[twin], undefined, '같은 프롬프트 · 그 무렵의 다른 줄은 남의 것일 수 있다');
    assert.equal(server.lines().filter((l) => l.msg === 'board adopted').length, 1);
    assert.deepEqual(used(server), [0, 0, 1]);
  });

  it('7.4 · 7.5 콘티도 같은 요청은 한 번만: 접수 중 409 in_progress, X-Request-Id 는 같은 답, 영상과는 따로 센다', { timeout: 60000 }, async (t) => {
    const server = await startServer({ ...ROOMY, scenario: { 'generate create': [{ delayMs: 1800, times: 1 }] } });
    t.after(() => server.close());
    server.resetCalls();
    const raw = JSON.stringify({ prompt: uniquePrompt('같은 콘티'), aspect_ratio: '16:9' });
    const first = server.request('POST', '/storyboard', { rawBody: raw });
    await waitFor(() => createsOf(server).length >= 1, { timeoutMs: 10000, message: '콘티 만들기가 뜨지 않았어요' });
    expectFail(await server.request('POST', '/storyboard', { rawBody: raw }), 'in_progress');
    const firstAnswer = ok(await first).json;
    // 답이 전해졌다 → 같은 본문으로 또 누르면 새 콘티
    const second = ok(await server.request('POST', '/storyboard', { rawBody: raw })).json;
    assert.notEqual(second.id, firstAnswer.id);
    // 요청 번호가 있으면 몇 번을 보내도 같은 답
    const headers = { 'x-request-id': `board-${randomUUID()}` };
    const third = ok(await server.request('POST', '/storyboard', { rawBody: raw, headers })).json;
    assert.deepEqual(ok(await server.request('POST', '/storyboard', { rawBody: raw, headers })).json, third);
    assert.equal((await settledCreates(server)).length, 3);
    assert.deepEqual(used(server), [0, 0, 3]);
  });

  /* ---------- GET /storyboard/list ---------- */
  it('7.4 GET /storyboard/list: 만든 콘티가 없으면 프로그램을 띄우지 않는다 (영상만 등록돼 있어도)', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const server = await startServer({
      limits: { ...PARITY_LIMITS, boards: 77 }, clock,
      state: { board: { count: 3 }, jobs: registered([FAKE.video.plain, FAKE.board.done, FAKE.board.unregistered], clock.now(), 'video') },   // 모두 「영상」으로 등록된 번호
    });
    t.after(() => server.close());
    await warm(server);
    for (const more of [undefined, { headers: { 'x-maker-client': 'maker-12345678' } }]) {
      assert.deepEqual(ok(await boardList(server, more)).json, { items: [], usedToday: 3, dailyLimit: 77 });
    }
    assert.deepEqual(server.cliCalls(), [], '프로그램을 한 번도 띄우지 않는다');
    // 콘티를 하나 만들면 그때부터 묻는다
    server.setScenario({ 'generate create': { out: [FAKE.board.pending] } });
    assert.equal(ok(await post(server, { prompt: uniquePrompt('첫 콘티') })).json.id, FAKE.board.pending);
    server.setScenario({});
    server.resetCalls();
    const r = ok(await boardList(server));
    assert.deepEqual(r.json.items.map((item) => item.id), [FAKE.board.pending], '영상으로 등록된 번호(done)는 콘티 목록에 나오지 않는다');
    assert.deepEqual([r.json.usedToday, r.json.dailyLimit], [4, 77]);
    assert.deepEqual(server.cliCalls().map(argvOf), [[...IMAGE_LIST_ARGV]]);
  });

  it('7.4 GET /storyboard/list: 등록된 번호이면서 gpt_image_2_6 인 줄만, 모양은 도우미 293–299번째 줄 — 5초 기억 · 한 번만 띄우기 · mine', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const [b1, b2, b3, b4, b5, b6, b7] = Array.from({ length: 7 }, () => randomUUID());
    const alice = `maker-${randomUUID()}`;
    const bob = `maker-${randomUUID()}`;
    const rows = [
      { id: b1, created_at: '2026-12-02T09:50:41.000300Z', status: 'in_progress', job_type: 'gpt_image_2_6', display_name: 'GPT Image 2.6', result_url: null, min_result_url: null, thumbnail_url: null,
        params: { aspect_ratio: '16:9', prompt: '콘티 6컷: 골목 → 고양이 → 노을.', quality: 'high', resolution: '2k', medias: [] } },
      { id: b2, created_at: '2026-12-02T09:30:12.640000Z', status: 'completed', job_type: 'gpt_image_2_6', result_url: 'https://cdn.example.invalid/i/2.png', min_result_url: 'https://cdn.example.invalid/i/2_min.webp',
        thumbnail_url: 'https://cdn.example.invalid/i/2_thumb.webp', secret_note: '목록에 나가면 안 되는 칸', params: { aspect_ratio: '9:16', prompt: '콘'.repeat(400), medias: [{ data: { id: FAKE.media[0] } }] } },
      { id: b3, created_at: '2026-12-02T08:15:00.120000Z', status: 'completed', job_type: 'nano_banana_2', result_url: 'https://cdn.example.invalid/i/3.png', params: { aspect_ratio: '1:1', prompt: '등록됐지만 다른 모델' } },
      { id: b4, created_at: '2026-12-01T21:07:19.330000Z', status: 'completed', job_type: 'gpt_image_2_6', result_url: 'http://insecure.example.invalid/i/4.png', min_result_url: 'ftp://insecure.example.invalid/i/4_min.webp',
        params: { aspect_ratio: '4:5', prompt: 'https 가 아닌 주소는 비운다' } },
      { id: b5, created_at: '2026-12-01T10:00:00.000000Z', status: 'completed', job_type: 'gpt_image_2_6', result_url: 'https://cdn.example.invalid/i/5.png', params: { aspect_ratio: '4:5', prompt: '다른 곳에서 만든 그림 (등록 안 됨)' } },
      { id: b6, created_at: '2026-12-01T09:00:00.000000Z', status: 'completed', job_type: 'gpt_image_2_6', result_url: 'https://cdn.example.invalid/i/6.png', params: { aspect_ratio: '1:1', prompt: '영상으로 등록된 번호' } },
      { id: b7, job_type: 'gpt_image_2_6' },   // 거의 빈 줄
    ];
    const expected = [
      { id: b1, created_at: '2026-12-02T09:50:41.000300Z', status: 'in_progress', aspect_ratio: '16:9', prompt: '콘티 6컷: 골목 → 고양이 → 노을.', image_url: '', thumb_url: '' },
      { id: b2, created_at: '2026-12-02T09:30:12.640000Z', status: 'completed', aspect_ratio: '9:16', prompt: '콘'.repeat(300), image_url: 'https://cdn.example.invalid/i/2.png', thumb_url: 'https://cdn.example.invalid/i/2_min.webp' },
      { id: b4, created_at: '2026-12-01T21:07:19.330000Z', status: 'completed', aspect_ratio: '4:5', prompt: 'https 가 아닌 주소는 비운다', image_url: '', thumb_url: '' },
      { id: b7, created_at: null, status: '', aspect_ratio: '', prompt: '', image_url: '', thumb_url: '' },
    ];
    const at = clock.now();
    const server = await startServer({
      ...ROOMY, clock, scenario: { 'generate list': { out: rows } },
      state: { board: { count: 2 }, jobs: {
        [b1]: { k: 'board', at, c: clientTag(alice) }, [b2]: { k: 'board', at, c: '' }, [b3]: { k: 'board', at, c: '' },
        [b4]: { k: 'board', at, c: clientTag(bob) }, [b6]: { k: 'video', at, c: clientTag(alice) }, [b7]: { k: 'board', at, c: '' },
      } },
    });
    t.after(() => server.close());
    await warm(server);
    const full = { items: expected, usedToday: 2, dailyLimit: PARITY_LIMITS.boards };

    // 10명이 한꺼번에 → 프로그램 한 번
    for (const r of await Promise.all(Array.from({ length: 10 }, () => boardList(server)))) assert.deepEqual(ok(r).json, full);
    await server.idle();
    assert.deepEqual(server.cliCalls().map(argvOf), [[...IMAGE_LIST_ARGV]], '10개의 요청에 프로그램 한 번, 도우미 597번째 줄의 인자');

    // mine: 번호를 보낸 요청에만, 등록된 줄(여기서는 모두)에 붙는다 — 기억한 목록을 함께 써도 값은 요청마다 다르다
    const mineOf = (r) => r.json.items.map((item) => item.mine);
    assert.deepEqual(mineOf(ok(await boardList(server, { headers: { 'x-maker-client': alice } }))), [true, false, false, false]);
    assert.deepEqual(mineOf(ok(await boardList(server, { headers: { 'x-maker-client': bob } }))), [false, false, true, false]);
    assert.deepEqual(mineOf(ok(await boardList(server, { headers: { 'x-maker-client': 'short' } }))), [undefined, undefined, undefined, undefined], '모양이 틀린 번호는 없는 것으로 친다');
    const withMine = ok(await boardList(server, { headers: { 'x-maker-client': alice } })).json.items.map(({ mine, ...item }) => item);
    assert.deepEqual(withMine, expected, 'mine 말고는 같은 줄이다');
    assert.equal(server.cliCalls().length, 1, '5초 안에는 다시 묻지 않는다');

    // 5초 기억 + 프로그램이 주는 세 모양 (배열 · { items } · { jobs })
    clock.advance(4900);
    server.setScenario({ 'generate list': { out: { items: [...rows].reverse() } } });
    assert.deepEqual(ok(await boardList(server), '4.9초 뒤').json, full);
    assert.equal(server.cliCalls().length, 1);
    clock.advance(200);
    assert.deepEqual(ok(await boardList(server), '5.1초 뒤').json, { ...full, items: [...expected].reverse() }, '프로그램이 준 순서 그대로');
    assert.equal(server.cliCalls().length, 2);
    clock.advance(6000);
    server.setScenario({ 'generate list': { out: { jobs: rows.slice(0, 2) } } });
    assert.deepEqual(ok(await boardList(server), 'jobs').json, { ...full, items: expected.slice(0, 2) });

    // 실패: 60초 안에 읽어 둔 답이 있으면 그것, 없으면 오류
    clock.advance(6000);
    server.setScenario({ 'generate list': { code: 1, err: 'Error: upstream exploded' } });
    assert.deepEqual(ok(await boardList(server), '실패 · 6초 전의 답').json, { ...full, items: expected.slice(0, 2) });
    clock.advance(55_000);
    expectFail(await boardList(server), 'hf_error', { where: '실패 · 61초 전의 답' });
  });

  /* ---------- GET /storyboard/image ---------- */
  it('7.4 GET /storyboard/image: 틀린 번호는 400, 이 서버로 만든 콘티가 아니면 404 board_not_ours — 프로그램도 인터넷도 쓰지 않는다', { timeout: 60000 }, async (t) => {
    const clock = createClock({ frozen: true });
    const requests = [];
    const mine = randomUUID();
    const video = randomUUID();
    const server = await startServer({
      ...ROOMY, clock,
      httpsGet: async (url) => { requests.push(url); return { status: 200, headers: { 'content-type': 'image/png' }, body: pngBytes(1) }; },
      state: { jobs: { ...registered([mine], clock.now()), ...registered([video, FAKE.video.plain], clock.now(), 'video') } },
      scenario: { [`generate get ${video}`]: { out: boardRow(video) } },
    });
    t.after(() => server.close());
    await warm(server);
    for (const id of ['', 'abc', `${mine}x`, ` ${mine}`, mine.replace(/-/g, ''), `${mine},${mine}`, '../../etc/passwd', `{${mine}}`, mine.slice(0, 35)]) {
      expectInput(await image(server, id), 400, INPUT.boardId, JSON.stringify(id));
    }
    expectInput(await server.request('GET', '/storyboard/image'), 400, INPUT.boardId, 'id 없음');
    const strangers = [
      ['아무도 만들지 않은 번호', randomUUID()],
      ['Higgsfield 에는 있지만 이 서버로 만들지 않은 콘티', FAKE.board.unregistered],
      ['Higgsfield 에 있는 다 된 콘티 (등록 안 됨)', FAKE.board.done],
      ['영상으로 등록된 번호', video],
      ['등록된 영상', FAKE.video.plain],
    ];
    for (const [name, id] of strangers) expectFail(await image(server, id), 'board_not_ours', { where: name });
    assert.deepEqual(server.cliCalls(), [], '프로그램을 띄우지 않는다 (generate get 조차)');
    assert.deepEqual(requests, [], '그림을 받으러 가지 않는다');
  });

  it('7.4 GET /storyboard/image: 다 그려지지 않았거나 https 주소가 없으면 409 — 받으러 가지 않는다', { timeout: 60000 }, async (t) => {
    const cases = [
      { name: '그리는 중', fields: { status: 'in_progress', result_url: null } },
      { name: '줄 서 있음', fields: { status: 'queued', result_url: null } },
      { name: '실패한 콘티', fields: { status: 'failed' } },
      { name: '다 됐지만 주소가 없다', fields: { result_url: null } },
      { name: '다 됐지만 주소가 빈 글', fields: { result_url: '' } },
      { name: 'http 주소', url: 'http://cdn.example.invalid/images/plain-http.png' },
      { name: 'file 주소', url: 'file:///etc/passwd' },
      { name: '주소가 아닌 글', url: 'javascript:alert(1)' },
      { name: '상태가 대문자', fields: { status: 'COMPLETED' } },
      { name: 'Higgsfield 가 그 번호를 모른다 (도우미 328–331번째 줄: 읽지 못하면 없는 것)', rule: { code: 3, err: 'Error: 작업을 찾을 수 없어요' } },
    ];
    const { server, requests } = await gallery(t, cases);
    for (const c of cases) expectInput(await image(server, c.id), 409, INPUT.boardPending, c.name);
    assert.deepEqual(requests, [], '받으러 가지 않는다');
    assert.equal(callsOf(server, 'generate get').length, cases.length, '번호마다 generate get 한 번');
    for (const call of callsOf(server, 'generate get')) assert.deepEqual(argvOf(call).slice(0, 2), ['generate', 'get']);
  });

  it('7.4 GET /storyboard/image: png · jpeg · webp 를 받아 data URL 로 준다', { timeout: 60000 }, async (t) => {
    const png = pngBytes(11), jpeg = jpegBytes(12), webp = webpBytes(13);
    const dataUrl = (type, bytes) => `data:image/${type};base64,${bytes.toString('base64')}`;
    const cases = [
      { name: 'png', net: answer('image/png', png), want: dataUrl('png', png) },
      { name: 'jpeg', net: answer('image/jpeg', jpeg), want: dataUrl('jpeg', jpeg) },
      { name: 'webp', net: answer('image/webp', webp), want: dataUrl('webp', webp) },
      { name: '종류 뒤에 붙은 것은 뗀다 (도우미 587번째 줄)', net: answer('image/png; charset=binary', png), want: dataUrl('png', png) },
      { name: '길이를 알려 준 답', net: answer('image/jpeg', jpeg, { 'content-length': String(jpeg.length) }), want: dataUrl('jpeg', jpeg) },
      { name: '조각조각 오는 본문', net: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: Readable.from([png.subarray(0, 5), png.subarray(5, 20), png.subarray(20)]) }), want: dataUrl('png', png) },
      { name: '물음표가 붙은 주소', url: 'https://cdn.example.invalid/images/signed.png?X-Amz-Signature=abc&x=1', net: answer('image/png', png), want: dataUrl('png', png) },
      { name: 'generate get 이 배열로 답해도 (도우미 331번째 줄)', row: (id, url) => [boardRow(id, { result_url: url })], net: answer('image/webp', webp), want: dataUrl('webp', webp) },
    ];
    const { server, requests } = await gallery(t, cases);
    for (const c of cases) {
      const r = ok(await image(server, c.id), c.name);
      assert.deepEqual(r.json, { data: c.want }, c.name);
    }
    assert.deepEqual(requests, cases.map((c) => c.url), 'Higgsfield 가 준 주소 그대로, 한 번씩');
    assert.deepEqual(used(server), [0, 0, 0], '그림 받기는 오늘 만든 수를 건드리지 않는다');
  });

  it('7.4 GET /storyboard/image: 그림이 아닌 답 · 앞머리가 다른 그림 · 끊긴 연결은 502 — data 를 주지 않는다', { timeout: 60000 }, async (t) => {
    const png = pngBytes(11), jpeg = jpegBytes(12);
    const broken = (e) => () => { throw e; };
    const notImage = [   // 도우미 588번째 줄: 2xx 가 아니거나 종류가 png · jpeg · webp 가 아니다 → 「콘티 그림을 받지 못했어요.」
      { name: '404', net: () => ({ status: 404, headers: { 'content-type': 'image/png' }, body: png }) },
      { name: '500', net: () => ({ status: 500, headers: { 'content-type': 'text/plain' }, body: 'oops' }) },
      { name: '403 (만료된 서명 주소)', net: () => ({ status: 403, headers: { 'content-type': 'application/xml' }, body: '<Error/>' }) },
      { name: 'html', net: answer('text/html; charset=utf-8', '<html>login</html>') },
      { name: 'gif', net: answer('image/gif', Buffer.from('GIF89a\u0001\u0000\u0001\u0000', 'latin1')) },
      { name: 'svg', net: answer('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"/>') },
      { name: 'octet-stream', net: answer('application/octet-stream', png) },
      { name: '종류가 없다', net: answer('', png) },
    ];
    const wrongMagic = [   // spec 7.4: 앞머리가 종류와 맞아야 한다
      { name: 'png 라더니 jpeg', net: answer('image/png', jpeg) },
      { name: 'jpeg 라더니 png', net: answer('image/jpeg', png) },
      { name: 'webp 라더니 RIFF WAVE', net: answer('image/webp', Buffer.from('RIFF\u0010\u0000\u0000\u0000WAVEfmt ', 'latin1')) },
      { name: 'png 라더니 html', net: answer('image/png', '<html><script>alert(1)</script></html>') },
      { name: '빈 그림', net: answer('image/png', Buffer.alloc(0)) },
    ];
    const dropped = [   // 연결 문제 → 「…잠시 뒤 다시 눌러 주세요.」 (spec 4.4 가 도우미의 문장을 바꿨다)
      { name: '연결 끊김', net: broken(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })) },
      { name: '이름을 찾지 못함', net: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND cdn.example.invalid'), { code: 'ENOTFOUND' }); } },
      { name: '받다가 끊김', net: () => ({ status: 200, headers: { 'content-type': 'image/png' },
        body: Readable.from((async function* cut() { yield png.subarray(0, 8); throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' }); })()) }) },
    ];
    const { server, requests } = await gallery(t, [...notImage, ...wrongMagic, ...dropped]);
    for (const c of notImage) expectInput(await image(server, c.id), 502, INPUT.boardFetch, c.name);
    for (const c of wrongMagic) expectNotFetched(await image(server, c.id), c.name);
    for (const c of dropped) expectInput(await image(server, c.id), 502, INPUT.boardRetry, c.name);
    assert.equal(requests.length, notImage.length + wrongMagic.length + dropped.length, '경우마다 한 번씩만 받으러 갔다 (다시 해 보지 않는다)');
  });

  it('7.4 GET /storyboard/image: 30MB 를 넘는 그림은 413 — 넘는 순간 그만 받는다, 꼭 30MB 는 받는다', { timeout: 90000 }, async (t) => {
    // 끝없이 1MB 씩 주는 본문: 서버가 몇 조각을 가져갔는지 센다
    const endless = (limit = 48) => {
      const info = { pulled: 0, closed: false };
      const piece = Buffer.alloc(MB, 0x41);
      info.stream = Readable.from((async function* feed() {
        try {
          yield pngBytes(1);   // 앞머리는 진짜 PNG
          for (let i = 0; i < limit; i += 1) { info.pulled += 1; yield piece; }
        } finally { info.closed = true; }
      })(), { highWaterMark: 1 });
      return info;
    };
    const exact = uniquePhoto('png', PHOTO_MAX);
    const over = uniquePhoto('png', PHOTO_MAX + 1);
    const byHeader = endless(), byStream = endless(), lying = endless();
    const cases = [
      { name: '머리말이 10MB + 1 이라고 한다', net: () => ({ status: 200, headers: { 'content-type': 'image/png', 'content-length': String(PHOTO_MAX + 1) }, body: byHeader.stream }), want: 413 },
      { name: '길이를 알리지 않고 계속 온다', net: () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: byStream.stream }), want: 413 },
      { name: '머리말은 작다고 하고 계속 온다', net: () => ({ status: 200, headers: { 'content-type': 'image/png', 'content-length': '1000' }, body: lying.stream }), want: 413 },
      { name: '10MB + 1 (한 덩어리)', net: answer('image/png', over.bytes), want: 413 },
      { name: '꼭 10MB', net: answer('image/png', exact.bytes, { 'content-length': String(PHOTO_MAX) }), want: 200 },
    ];
    const { server } = await gallery(t, cases);
    for (const c of cases.filter((x) => x.want === 413)) expectInput(await image(server, c.id), 413, INPUT.boardBig, c.name);
    assert.ok(byHeader.pulled <= 3, `머리말만 보고 그만둔다 (가져간 조각 ${byHeader.pulled})`);
    for (const [name, info] of [['길이 없이', byStream], ['거짓 머리말', lying]]) {
      assert.ok(info.pulled >= 30 && info.pulled <= 34, `${name}: 30MB 를 넘는 순간 그만 받는다 (가져간 조각 ${info.pulled} / 48)`);
    }
    await waitFor(() => byHeader.stream.destroyed && byStream.stream.destroyed && lying.stream.destroyed, { timeoutMs: 3000, message: '그만둔 연결을 닫지 않았어요' });
    const r = ok(await image(server, cases.at(-1).id), '꼭 10MB');
    assert.ok(r.json.data.startsWith('data:image/png;base64,'));
    const got = Buffer.from(r.json.data.slice('data:image/png;base64,'.length), 'base64');
    assert.deepEqual([got.length, sha256(got)], [PHOTO_MAX, exact.hash], '받은 그대로 돌려준다');
  });

  it('7.4 GET /storyboard/image: 서버 안쪽 주소(사설 · 루프백 · 링크로컬 · 미지정)로는 받으러 가지 않는다', { timeout: 60000 }, async (t) => {
    const inside = [
      'https://127.0.0.1/board.png', 'https://127.8.9.10:8443/board.png',
      'https://10.0.0.5/board.png', 'https://172.16.0.1/board.png', 'https://172.31.255.254/board.png', 'https://192.168.1.10/board.png',
      'https://169.254.169.254/latest/meta-data/iam/security-credentials/', 'https://0.0.0.0/board.png',
      'https://[::1]/board.png', 'https://[::]/board.png', 'https://[fe80::1]/board.png', 'https://[fc00::1]/board.png', 'https://[fd12:3456:789a::1]/board.png',
      'https://[::ffff:127.0.0.1]/board.png', 'https://[::ffff:10.1.2.3]/board.png', 'https://[::ffff:c0a8:101]/board.png',
      // 다르게 적은 127.0.0.1 (주소로 읽으면 같은 곳이다)
      'https://2130706433/board.png', 'https://0x7f000001/board.png', 'https://127.1/board.png', 'https://0177.0.0.1/board.png',
    ];
    const cases = inside.map((url) => ({ name: url, url }));
    const control = { name: '바깥 주소 (견줄 것)', url: 'https://203.0.114.10/board.png', net: answer('image/png', pngBytes(5)) };   // 문서용 대역 바로 옆의 공인 주소 — 가짜 전송이라 나가지 않는다
    const { server, requests } = await gallery(t, [...cases, control]);
    for (const c of cases) expectNotFetched(await image(server, c.id), c.name);
    assert.deepEqual(requests, [], '안쪽 주소로는 전송을 부르지도 않는다');
    ok(await image(server, control.id), control.name);
    assert.deepEqual(requests, [control.url]);
  });

  it('7.4 GET /storyboard/image: 다른 주소로 넘기기는 두 번까지, 넘어갈 때마다 같은 검사를 한다', { timeout: 60000 }, async (t) => {
    const png = pngBytes(11);
    const site = (name) => `https://${name}.example.invalid`;
    const cases = [
      { name: '두 번 넘어가면 받는다', url: `${site('a0')}/x.png`, net: hop(`${site('a1')}/y.png`, 301), more: { [`${site('a1')}/y.png`]: hop(`${site('a2')}/z.png`, 307), [`${site('a2')}/z.png`]: answer('image/png', png) },
        path: [`${site('a0')}/x.png`, `${site('a1')}/y.png`, `${site('a2')}/z.png`], want: 200 },
      { name: '상대 주소는 지금 주소에서 푼다', url: `${site('b0')}/dir/x.png`, net: hop('/moved/b.png'), more: { [`${site('b0')}/moved/b.png`]: answer('image/png', png) },
        path: [`${site('b0')}/dir/x.png`, `${site('b0')}/moved/b.png`], want: 200 },
      { name: '세 번은 따라가지 않는다', url: `${site('c0')}/x.png`, net: hop(`${site('c1')}/x.png`),
        more: { [`${site('c1')}/x.png`]: hop(`${site('c2')}/x.png`), [`${site('c2')}/x.png`]: hop(`${site('c3')}/x.png`), [`${site('c3')}/x.png`]: answer('image/png', png) }, never: [`${site('c3')}/x.png`] },
      { name: '루프백으로 넘기기', url: `${site('d0')}/x.png`, net: hop('https://127.0.0.1/admin'), never: ['https://127.0.0.1/admin'] },
      { name: '클라우드 메타데이터로 넘기기', url: `${site('e0')}/x.png`, net: hop('https://169.254.169.254/latest/meta-data/'), never: ['https://169.254.169.254/latest/meta-data/'] },
      { name: '두 번째에 사설 주소로', url: `${site('f0')}/x.png`, net: hop(`${site('f1')}/x.png`), more: { [`${site('f1')}/x.png`]: hop('https://[fd00::1]/x.png', 308) }, never: ['https://[fd00::1]/x.png'] },
      { name: 'http 로 넘기기', url: `${site('g0')}/x.png`, net: hop('http://g1.example.invalid/x.png'), never: ['http://g1.example.invalid/x.png'] },
      { name: 'Location 없는 302', url: `${site('h0')}/x.png`, net: hop(null) },
    ];
    const { server, requests } = await gallery(t, cases);
    for (const c of cases) {
      const before = requests.length;
      const r = await image(server, c.id);
      if (c.want === 200) {
        assert.deepEqual(ok(r, c.name).json, { data: `data:image/png;base64,${png.toString('base64')}` }, c.name);
        assert.deepEqual(requests.slice(before), c.path, c.name);
      } else {
        expectNotFetched(r, c.name);
        for (const url of c.never || []) assert.ok(!requests.includes(url), `${c.name}: ${url} 로 가면 안 된다`);
        assert.ok(requests.length - before <= 3, `${c.name}: 전송을 ${requests.length - before}번 불렀다`);
      }
    }
  });

  it('7.4 콘티 그림은 한 번에 둘까지만 받는다 — 셋째는 503 busy, 끝나면(성공이든 실패든) 자리가 난다', { timeout: 60000 }, async (t) => {
    const png = pngBytes(21);
    const gates = [deferred(), deferred()];
    const cases = [
      { name: '첫째 (잡아 둔 연결 → 성공)', net: async () => { await gates[0].promise; return { status: 200, headers: { 'content-type': 'image/png' }, body: png }; } },
      { name: '둘째 (잡아 둔 연결 → 끊김)', net: async () => { await gates[1].promise; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } },
      { name: '셋째', net: answer('image/png', png) },
      { name: '넷째', net: answer('image/png', png) },
      { name: '다섯째', net: answer('image/png', png) },
      { name: '그리는 중인 콘티', fields: { status: 'in_progress', result_url: null } },
    ];
    const { server, requests } = await gallery(t, cases);
    const data = { data: `data:image/png;base64,${png.toString('base64')}` };
    const first = image(server, cases[0].id);
    const second = image(server, cases[1].id);
    await waitFor(() => requests.length === 2, { message: '두 그림을 받기 시작하지 않았어요' });

    const third = await image(server, cases[2].id);
    expectFail(third, 'busy', { where: '셋째' });
    assert.ok(third.ms < 3000, `기다리게 하지 않는다 (${third.ms}ms)`);
    assert.ok(!requests.includes(cases[2].url), '셋째는 받으러 가지 않는다');
    // 받기 전의 검사는 자리가 없어도 제 답을 준다
    expectInput(await image(server, 'nope'), 400, INPUT.boardId, '틀린 번호');
    expectFail(await image(server, randomUUID()), 'board_not_ours', { where: '남의 번호' });
    expectInput(await image(server, cases[5].id), 409, INPUT.boardPending, '그리는 중');

    gates[0].resolve();
    assert.deepEqual(ok(await first, '첫째').json, data);
    assert.deepEqual(ok(await image(server, cases[3].id), '넷째 — 자리 하나가 났다').json, data);
    gates[1].resolve();
    expectInput(await second, 502, INPUT.boardRetry, '둘째');
    // 실패로 끝난 자리도 돌아온다 → 다시 둘을 한꺼번에 받을 수 있다
    for (const r of await Promise.all([image(server, cases[2].id), image(server, cases[4].id)])) assert.deepEqual(ok(r, '자리가 모두 난 뒤').json, data);
  });

  /* ---------- fetch-image.mjs 를 직접 (spec 7.4 의 주소 검사) ---------- */
  it('7.4 fetch-image.mjs: 안쪽 주소 가리기 — IPv4 · IPv6 · IPv4 를 품은 IPv6', { timeout: 30000 }, async () => {
    const { isBlockedAddress } = await import('../src/fetch-image.mjs');
    const blocked = [
      ['127.0.0.1', 4], ['127.255.255.254', 4], ['10.0.0.1', 4], ['10.255.255.255', 4], ['172.16.0.1', 4], ['172.31.255.255', 4], ['192.168.0.1', 4], ['192.168.255.255', 4],
      ['169.254.0.1', 4], ['169.254.169.254', 4], ['0.0.0.0', 4],
      ['::1', 6], ['::', 6], ['fe80::1', 6], ['febf::1', 6], ['fc00::1', 6], ['fdff:ffff::1', 6],
      ['::ffff:127.0.0.1', 6], ['::ffff:10.0.0.1', 6], ['::ffff:192.168.1.1', 6], ['::ffff:169.254.169.254', 6], ['::ffff:7f00:1', 6], ['::ffff:a00:1', 6],
    ];
    const open = [
      ['8.8.8.8', 4], ['1.1.1.1', 4], ['9.255.255.255', 4], ['11.0.0.0', 4], ['172.15.255.255', 4], ['172.32.0.1', 4], ['192.167.255.255', 4], ['192.169.0.1', 4],
      ['169.253.255.255', 4], ['169.255.0.1', 4], ['126.255.255.255', 4], ['128.0.0.1', 4],
      ['2606:4700:4700::1111', 6], ['2001:4860:4860::8888', 6], ['::ffff:8.8.8.8', 6],
    ];
    for (const [address, family] of blocked) {
      assert.equal(isBlockedAddress(address, family), true, `막아야 한다: ${address}`);
      assert.equal(isBlockedAddress(address), true, `막아야 한다 (종류를 주지 않아도): ${address}`);
    }
    for (const [address, family] of open) assert.equal(isBlockedAddress(address, family), false, `막으면 안 된다: ${address}`);
  });

  it('7.4 fetch-image.mjs: 이름을 풀어 나온 주소가 안쪽이면 연결하지 않는다 (localhost) — 전체 시간도 끊는다', { timeout: 30000 }, async (t) => {
    const { createImageFetcher, guardedLookup } = await import('../src/fetch-image.mjs');
    const lookup = (host, options) => new Promise((resolve) => { guardedLookup(host, options, (err, address, family) => resolve({ err, address, family })); });
    // localhost 는 어느 컴퓨터에서나 루프백으로 풀린다 (인터넷을 쓰지 않는다)
    for (const options of [{}, { all: true }, { family: 4 }]) {
      const got = await lookup('localhost', options);
      assert.ok(got.err, `localhost 는 막아야 한다 (${JSON.stringify(options)})`);
    }
    // 숫자로 적은 바깥 주소는 그대로 지나간다 (이름 풀이가 필요 없어 인터넷을 쓰지 않는다)
    const outside = await lookup('93.184.216.34', {});
    assert.deepEqual([outside.err, outside.address, outside.family], [null, '93.184.216.34', 4]);
    const all = await lookup('93.184.216.34', { all: true });
    assert.deepEqual([all.err, all.address], [null, [{ address: '93.184.216.34', family: 4 }]]);

    // 진짜 전송(끼워 넣지 않음)으로 이 컴퓨터의 포트를 받으려 하면: 연결조차 하지 않는다 (받는 쪽에서 센다)
    let connections = 0;
    const local = net.createServer((socket) => { connections += 1; socket.destroy(); });
    await new Promise((resolve, reject) => {
      local.once('error', () => { local.once('error', reject); local.listen(0, '127.0.0.1', resolve); });   // IPv6 가 없는 컴퓨터
      local.listen(0, '::', resolve);                                                                       // IPv4 · IPv6 둘 다 받는다
    });
    t.after(() => new Promise((resolve) => { local.close(() => resolve()); }));
    const { port } = local.address();
    // 견줄 것: 이 포트는 정말 연결을 받는다 — 아래의 「0번」이 빈말이 아니게
    await new Promise((resolve, reject) => { const probe = net.connect(port, '127.0.0.1', () => { probe.destroy(); resolve(); }); probe.once('error', reject); });
    await waitFor(() => connections === 1, { timeoutMs: 3000, message: '시험용 포트가 연결을 세지 못해요' });
    connections = 0;
    const real = createImageFetcher();
    for (const url of [`https://localhost:${port}/board.png`, `https://127.0.0.1:${port}/board.png`, `https://[::1]:${port}/board.png`, `https://[::ffff:127.0.0.1]:${port}/board.png`,
      `http://cdn.example.invalid/x.png`, 'ftp://cdn.example.invalid/x.png', 'not a url']) {
      await assert.rejects(real.fetchImage(url), undefined, url);
    }
    await new Promise((resolve) => { setTimeout(resolve, 200); });   // 늦게 닿는 연결이 있다면 셀 틈을 준다
    assert.equal(connections, 0, '안쪽 주소로는 연결하지 않는다');

    // 전체 시간: 답하지 않는 전송을 끝없이 기다리지 않는다 (운영 값은 60초 — 설정(config.timing)으로 줄일 수 없어 여기서만 본다)
    const stuck = createImageFetcher({ httpsGet: () => new Promise(() => {}), timeoutMs: 300 });
    const started = Date.now();
    await assert.rejects(stuck.fetchImage('https://cdn.example.invalid/x.png'));
    assert.ok(Date.now() - started < 5000, '기한(0.3초)에 끊는다');
  });
});
