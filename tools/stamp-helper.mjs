#!/usr/bin/env node
// 도우미 설치 파일의 지문(SHA-256)을 서로 박아 넣는다 — 받은 파일이 우리가 올린 그대로인지 설치 때 확인하려고.
//   hf-helper.mjs 지문 → install-helper.ps1 의 $HelperSha
//   install-helper.ps1 지문 → seedance-helper-setup.cmd 의 SETUP_SHA
// 도우미·설치 스크립트를 고친 뒤:  node tools/stamp-helper.mjs        (검사만: --check)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const check = process.argv.includes('--check');
const sha = (buf) => createHash('sha256').update(buf).digest('hex').toUpperCase();
let stale = false;

function stamp(file, pattern, value) {
  const path = join(dir, file);
  const text = readFileSync(path, 'latin1');   // 바이트 그대로 (BOM·한글 보존)
  const m = pattern.exec(text);
  if (!m) throw new Error(`${file}: 지문 자리를 찾지 못했습니다`);
  if (m[1] === value) return;
  stale = true;
  if (!check) writeFileSync(path, text.replace(pattern, (all) => all.replace(m[1], value)), 'latin1');
}

stamp('install-helper.ps1', /\$HelperSha = '([0-9A-F]{64}|PENDING)'/, sha(readFileSync(join(dir, 'hf-helper.mjs'))));
stamp('seedance-helper-setup.cmd', /set "SETUP_SHA=([0-9A-F]{64}|PENDING)"/, sha(readFileSync(join(dir, 'install-helper.ps1'))));

if (check && stale) { console.error('✗ 도우미 설치 파일 지문이 낡았습니다 → node tools/stamp-helper.mjs'); process.exit(1); }
console.log(check ? '✓ 도우미 설치 파일 지문이 맞습니다' : stale ? '✓ 지문을 새로 박았습니다' : '✓ 지문이 이미 맞습니다');
