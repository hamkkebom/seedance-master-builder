// Kling 4.5 Preview (kling_4_5_preview) — 팀 영상 서버에만 있는 길: 노래 조각 · 참고 소리 · 앞 편 영상은 말없이 빼지 않고 까닭을 알리며 거절한다.
// 기대 값은 Higgsfield 모델 표와 값 묻기(2026-12-22 확인)에서 옮겨 적었다: 480p · 1080p · 소리 켜기 칸 없음 · 참고 영상 · 참고 소리 칸 없음.
// 도우미와 같은 길(길이 · 해상도 · 사진 10장 · 첫/끝 장면 · 참고 영상 거절)은 helpers/parity-cases.mjs 가 본다
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { startServer } from './helpers/harness.mjs';
import { PARITY_LIMITS } from './helpers/parity-cases.mjs';
import { G, auditLines, createsOf, expectInput, uniquePrompt, videoBody } from './helpers/money-util.mjs';

const ROOMY = Object.freeze({ limits: PARITY_LIMITS });
const KLING = Object.freeze({ model: 'kling_4_5_preview', resolution: '1080p' });
const post = (server, body) => server.request('POST', '/generate', { body });

describe('Kling 4.5 (팀 영상 서버)', { concurrency: 1 }, () => {
  it('/health 가 kling-video 를 알린다 · 해상도를 안 보내면 1080p · 소리 인자는 없다', { timeout: 30000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    assert.ok((await server.request('GET', '/health')).json.features.includes('kling-video'));
    server.resetCalls();
    const prompt = uniquePrompt('Kling'), body = { ...videoBody(prompt), ...KLING };
    delete body.resolution;
    const r = await post(server, body);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(createsOf(server)[0].argv, ['generate', 'create', 'kling_4_5_preview', `--prompt=${prompt}`, '--duration=5', '--aspect_ratio=9:16', '--resolution=1080p', ...G]);
    const line = auditLines(server).filter((l) => l.model === 'kling_4_5_preview').pop();
    assert.deepEqual([line.resolution, line.draft], ['1080p', false]);
  });

  it('노래 · 참고 소리 · 앞 편 영상은 까닭을 알리며 거절하고 아무것도 띄우지 않는다', { timeout: 30000 }, async (t) => {
    const server = await startServer(ROOMY);
    t.after(() => server.close());
    const sound = 'data:audio/wav;base64,UklGRg==';
    const audio = 'Kling 4.5는 노래와 참고 소리를 받지 않아요. 소리를 빼거나 Happy Wan을 골라 주세요.';
    const prev = 'Kling 4.5는 앞 편 영상을 받지 않아 이어 만들 수 없어요. 이어 만들려면 Happy Wan을 골라 주세요.';
    for (const [name, extra, text] of [['노래', { audio: sound }, audio], ['참고 소리', { refAudios: [sound] }, audio],
      ['앞 편', { prev: { job: 'a0000f04-0000-4000-8000-000000000f04', seconds: 15 } }, prev]]) {
      server.resetCalls();
      expectInput(await post(server, { ...videoBody(uniquePrompt(name)), ...KLING, ...extra }), 400, text, name);
      assert.equal(server.cliCalls().length, 0, name);
    }
  });
});
