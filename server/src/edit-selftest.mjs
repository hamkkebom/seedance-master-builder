// 완성본 굽기 자체 점검 — 이 컴퓨터의 ffmpeg · 글꼴로 1초짜리 편집을 실제로 구워 본다.
// 서버 이미지를 지을 때 한 번 돈다 (Dockerfile): 자막 거르개(ass) · 소리 섞기 · 인코더 가운데 하나라도 없으면 배포가 아니라 빌드에서 멈춘다.
// 손으로: node src/edit-selftest.mjs   (ffmpeg 자리는 SEEDANCE_FFMPEG, 없으면 PATH 의 ffmpeg)
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAss, buildRender, hasAudioArgs, readDoc } from './edit-render.mjs';

const ffmpeg = process.env.SEEDANCE_FFMPEG || 'ffmpeg';
const dir = mkdtempSync(join(tmpdir(), 'edit-selftest-'));
const run = (args) => spawnSync(ffmpeg, args, { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
const must = (ok, what) => { if (!ok) { console.error(`edit selftest failed: ${what}`); process.exitCode = 1; throw new Error(what); } };
try {
  must(run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'in-0.mp4']).status === 0, 'make sample video');
  must(run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', 'in-1.wav']).status === 0, 'make sample sound');
  // 글자 조각의 글은 한글이다 (한글이 그려지는지 보려고) — 소스 훑기 시험에 걸리지 않게 \u 로 적는다
  const doc = {
    format: 'maker-edit', width: 320, height: 180, fps: 24,
    assets: { v: { kind: 'video', hasAudio: true }, s: { kind: 'audio' } },
    tracks: [
      { kind: 'caption', clips: [{ start: 0, dur: 1, text: '\uc790\ub9c9 \uc2dc\ud5d8 Aa', x: 0.5, y: 0.85 }] },
      { kind: 'text', style: { font: 'NanumMyeongjo', weight: 700, size: 9 }, clips: [{ start: 0, dur: 1, text: '\uc774\ub984', x: 0.3, y: 0.3 }] },
      { kind: 'video', clips: [{ asset: 'v', start: 0, in: 0, dur: 0.5 }, { asset: 'v', start: 0.5, in: 0.25, dur: 0.5, scale: 0.5, x: 0.25, y: 0.25, volume: 0 }] },
      { kind: 'audio', volume: 0.6, clips: [{ asset: 's', start: 0.2, in: 0, dur: 0.8 }] },
    ],
  };
  const plan = readDoc(Buffer.from(JSON.stringify(doc)));
  const files = new Map([['v', { name: 'in-0.mp4', format: 'mov', hasAudio: true }], ['s', { name: 'in-1.wav', format: 'wav', hasAudio: true }]]);
  must(run(hasAudioArgs(files.get('v'))).status === 0, 'probe sound');
  writeFileSync(join(dir, 'subs.ass'), buildAss(plan).text);
  must(run(buildRender(plan, files).args).status === 0, 'render');
  must(statSync(join(dir, 'out.mp4')).size > 1024, 'output size');
  must(run(['-hide_banner', '-loglevel', 'error', '-i', 'out.mp4', '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-']).status === 0, 'output has picture and sound');
  console.log('edit selftest ok');
} catch (e) {
  process.exitCode = 1;
  if (!String(e && e.message).length) console.error(e);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
