// 수노 모델 고르기(suno-model.ts) 시험 — node --test supabase/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { songModel, sourceModel, SUNO_MODEL } from '../functions/seedance-maker/suno-model.ts';

const OLD = new Date('2026-12-20T00:00:00Z'), NEW = new Date('2027-01-05T00:00:00Z');
const UNREADABLE = [null, undefined, {}, { param: '{깨짐' }, { param: '{}' }, { param: '"글"' }, { param: '{"model":"아무거나"}' }];

test('새 곡은 V6.1 하나로 만든다', () => assert.equal(SUNO_MODEL, 'V6_1'));

test('이어 만들기는 원래 곡의 모델을 쓴다 — 메이커가 다르게 알고 있어도', () => {
  assert.equal(sourceModel({ param: '{"title":"가","model":"V6"}' }, 'V6_1', NEW), 'V6');
  assert.equal(sourceModel({ param: '{"model":"V6_1"}' }, 'V6', OLD), 'V6_1');
  assert.equal(sourceModel({ param: { model: 'V6_WILD' } }, undefined, OLD), 'V6_WILD');
});

test('곡 정보에 모델이 없으면 메이커가 보낸 값, 그것도 없으면 만든 날로 정한다', () => {
  for (const info of UNREADABLE) {
    assert.equal(songModel(info), '');
    assert.equal(sourceModel(info, 'V6_MINI', NEW), 'V6_MINI');
    assert.equal(sourceModel(info, undefined, OLD), 'V6');
    assert.equal(sourceModel(info, undefined, OLD.toISOString()), 'V6');
    assert.equal(sourceModel(info, '이상한 값', NEW), 'V6_1');
    assert.equal(sourceModel(info, undefined, undefined), 'V6_1');
  }
});
