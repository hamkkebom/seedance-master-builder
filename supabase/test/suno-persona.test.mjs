// 수노 목소리 등록 — 보낼 글을 만드는 규칙만 본다. 수노에는 닿지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { personaFields, personaRequest } from '../functions/seedance-maker/suno-persona.ts';

const ok = { taskId: 'task_0001', audioId: 'audio_0001', name: '목소리', description: 'warm voice' };

test('목소리 번호는 노래에만, 모양이 맞을 때만 붙인다', () => {
  assert.deepEqual(personaFields('song', undefined), {});
  assert.deepEqual(personaFields('bgm', undefined), {});
  assert.deepEqual(personaFields('song', 'persona_1'), { personaId: 'persona_1', personaModel: 'style_persona' });
  for (const id of ['', 'a b', '../x', 7, 'x'.repeat(81)]) assert.equal(personaFields('song', id), null);
  assert.equal(personaFields('bgm', 'persona_1'), null);
});

test('등록할 구간은 10~30초, 안 보내면 처음 30초', () => {
  assert.deepEqual(personaRequest(ok).body, { ...ok, vocalStart: 0, vocalEnd: 30 });
  assert.deepEqual(personaRequest({ ...ok, start: 37, end: 65.5, style: ' folk ' }).body, { ...ok, vocalStart: 37, vocalEnd: 65.5, style: 'folk' });
  assert.equal(personaRequest({ ...ok, start: 2.02, end: 32.02 }).error, '');
  for (const [start, end] of [[0, 9.9], [0, 30.5], [20, 5], [-1, 20], [NaN, 20], ['0', 20]]) assert.ok(personaRequest({ ...ok, start, end }).error);
});

test('빠진 칸이나 너무 긴 글은 받지 않는다', () => {
  for (const bad of [null, [], 'x', { ...ok, taskId: '../a' }, { ...ok, audioId: '' }, { ...ok, name: ' ' }, { ...ok, name: '가'.repeat(81) }, { ...ok, description: '' }, { ...ok, style: 'a'.repeat(1001) }]) {
    assert.ok(personaRequest(bad).error);
    assert.equal(personaRequest(bad).body, undefined);
  }
});
