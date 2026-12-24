#!/usr/bin/env node
// 시던스 메이커 ↔ Higgsfield CLI 로컬 도우미
// 내 컴퓨터에서 내 Higgsfield 계정(CLI 로그인)으로 영상을 만든다. 메이커는 이 도우미에게만 말을 건다.
//
//   준비: npm install -g @higgsfield/cli   →   higgsfield auth login
//   실행: node hf-helper.mjs   (또는 시던스-도우미.bat 더블클릭)
//
// 지키는 것
//   - 127.0.0.1 에서만 연다 (다른 컴퓨터는 접속할 수 없다)
//   - 메이커 웹 주소(https://hamkkebom.github.io, 로컬 5500·8080 포트)에서 온 요청만 받는다.
//     파일(file://)로 연 메이커·샌드박스 iframe(Origin: null)은 받지 않는다 — 아무 사이트나 흉내 낼 수 있어서
//   - 처음 한 번 넣는 「짝맞춤 코드」가 있어야 한다. 10번 틀리면 1분 잠금. 「연결 끊기」를 누르면 코드가 바뀐다
//   - CLI는 셸 없이 인자 배열로, 값은 --이름=값 한 덩어리로 넘긴다 (프롬프트가 옵션으로 읽히지 않게)
//   - 하루 상한: 생성 수(기본 30, SEEDANCE_HF_DAILY_LIMIT)와 총 길이(기본 600초, SEEDANCE_HF_DAILY_SECONDS)
//   - 고정 계정: 같은 폴더의 hf-helper.config.json 에 { "account": "쓸 Higgsfield 계정 이메일" } 을 두면
//     그 계정으로 로그인한 CLI만 쓴다 (다른 계정이면 목록·생성을 막는다). 이 파일은 저장소에 올리지 않고 팀원에게 따로 준다.
//     선택: "workspace": "작업공간 이름 또는 id" — 생성 전에 그 작업공간을 자동으로 고른다
//   - Node 18.20.2 / 20.12.2 이상
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 15;  // 15: 모르는 모델은 거절한다 (예전에는 말없이 Seedance 로 만들었다) · MAGI-2 프롬프트 15,000자 (공식 한도)
// 14: Kling 4.5 Preview 모델 (4~45초 · 480p/1080p · 소리 늘 켜짐 — 소리 인자를 보내지 않음 · 참조 사진 10장 · 참고 영상 없음 · 프롬프트 32,000자)
// 13: 참고 영상을 네 모델이 모두 받는다 (Seedance 2.5 · MAGI-2 도 — 한도는 MODEL_SPECS)
// 프롬프트 인자. CLI(1.1.20)는 @ 로 시작하는 값을 「@파일이름」으로 읽어 「Failed to read …」로 멈춘다 (2026-12-22 확인).
// 앞에 줄바꿈 하나를 두면 글 그대로 받는다 — 「@Image1 …」 · 「@Video1: …」로 시작하는 글이 흔하다
const promptFlag = (prompt) => `--prompt=${String(prompt).startsWith('@') ? '\n' : ''}${prompt}`;
// 12: Muse Video 2 모델 (4~30초 · 720p 고정 · 소리 늘 켜짐 — 해상도·소리 인자를 보내지 않음 · 참조 사진 20장 · 참고 영상 5개 · 프롬프트 32,000자)
// 11: 그림 품질 고르기(quality — low·medium·high·xhigh·max, 안 보내면 high)
// 10: 모델의 공식 한도 그대로 — 참조 사진 50·30·10장(한 장 30MB) · 콘티 16장 · 참고 영상 한 개 200MB
// 9: Happy Wan 참고 영상(@视频N — refVideos: MP4·MOV, 한 개 2~45초 · 모두 45초 · 10개 · 모두 40MB)
// 8: Happy Wan 모델 (한 번에 45초까지 · 해상도 선택 · 초안 없음)
// 7: Higgsfield 계정 여러 개 (추가·고르기)
// 6: 콘티 그림을 영상 참조 사진으로 가져오기(/storyboard/image)
const PORT = Number(process.env.SEEDANCE_HF_PORT) || 8766;   // 8765는 CLI 로그인이 쓴다
const DAILY_LIMIT = Math.max(1, Number(process.env.SEEDANCE_HF_DAILY_LIMIT) || 30);
const DAILY_SECONDS = Math.max(4, Number(process.env.SEEDANCE_HF_DAILY_SECONDS) || 600);
const MODEL = 'seedance_2_5';
// 고를 수 있는 모델: Seedance 2.5(초안·해상도 선택) / MAGI-2(1080p만, 초안 없음, 프롬프트는 그대로·자동 보강 끔)
// / Happy Wan(해상도 선택, 초안 없음, 한 번에 45초까지)
// / Muse Video 2(Meta — 720p 고정 · 소리 늘 켜짐: Higgsfield 모델 표에 해상도·소리 칸이 없어 그 인자를 보내지 않는다 · 첫·끝 장면 칸이 없어 두 장은 참조 사진으로)
// / Kling 4.5 Preview(480p·1080p · 소리 늘 켜짐 · 한 번에 45초까지 · 영상과 소리 재료를 받지 않는다)
const MUSE = 'muse_video_2_0', KLING = 'kling_4_5_preview';
const MAX_IMAGES = 50;                     // 참조 사진 (Happy Wan 공식 한도)
// 영상 모델 표 — 모델 하나 = 한 줄. 팀 영상 서버(server/src/models.mjs) · 메이커(window.SeedanceModels)와 같은 값이다.
// 도우미는 파일 하나로 받아 쓰는 프로그램이라 표를 따로 둔다 — 셋이 다르면 maker-tests/specs/one-source.spec.js 가 실패한다 (근거도 서버의 표에)
//   max = 한 번에 만드는 길이(초) · chars = 프롬프트 글자 수 · resolution = 안 적었을 때 · fixedRes = 언제나 이 해상도
//   images = 참조 사진 수 · videos.max = 참고 영상 수 · range = 한 개의 [최소, 최대] 초 · total = 모두 합친 초 · audios = 참고 소리 수 (도우미는 초안에 붙은 소리만 그대로 다시 넘긴다)
const MODEL_SPECS = {
  seedance_2_5: { max: 30, durationText: '길이는 4~30초여야 합니다.', chars: 25000, charsText: '프롬프트가 너무 깁니다.', resolutions: ['480p', '720p', '1080p'], resolution: '720p', fixedRes: '', images: 30, audios: 10, videos: { max: 10, range: [2, 30], total: 30, lengthText: '참고 영상은 한 개 2~30초여야 합니다 (Seedance 2.5).', totalText: 'Seedance 2.5는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.' } },
  magi_2: { max: 30, durationText: '길이는 4~30초여야 합니다.', chars: 15000, charsText: '프롬프트가 너무 깁니다 (MAGI-2는 15,000자까지).', resolutions: ['480p', '720p', '1080p'], resolution: '1080p', fixedRes: '1080p', images: 10, audios: 5, videos: { max: 5, range: [2, 30], total: 30, lengthText: '참고 영상은 한 개 2~30초여야 합니다 (MAGI-2).', totalText: 'MAGI-2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.' } },
  happy_wan: { max: 45, durationText: 'Happy Wan은 길이가 4~45초여야 합니다.', chars: 25000, charsText: '프롬프트가 너무 깁니다.', resolutions: ['480p', '720p', '1080p'], resolution: '720p', fixedRes: '', images: 50, audios: 10, videos: { max: 10, range: [2, 45], total: 45, lengthText: '참고 영상은 한 개 2~45초여야 합니다.', totalText: '참고 영상은 모두 합쳐 45초까지예요.' } },
  muse_video_2_0: { max: 30, durationText: '길이는 4~30초여야 합니다.', chars: 32000, charsText: '프롬프트가 너무 깁니다 (Muse Video 2는 32,000자까지).', resolutions: ['480p', '720p', '1080p'], resolution: '720p', fixedRes: '720p', images: 20, audios: 5, videos: { max: 5, range: [4, 30], total: 30, lengthText: '참고 영상은 한 개 4초 이상이어야 합니다 (Muse Video 2).', totalText: 'Muse Video 2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.' } },
  kling_4_5_preview: { max: 45, durationText: 'Kling 4.5는 길이가 4~45초여야 합니다.', chars: 32000, charsText: '프롬프트가 너무 깁니다 (Kling 4.5는 32,000자까지).', resolutions: ['480p', '1080p'], resolution: '1080p', fixedRes: '', images: 10, audios: 0, videos: { max: 0, range: [0, Infinity], total: Infinity, lengthText: '', totalText: '' } },   // 참고 영상은 받기 전에 까닭을 알리며 거절한다
};
// 보낸 모델 → 표의 모델. 안 보냈으면 Seedance (모델이 하나뿐이던 때의 요청) · 모르는 모델이면 빈 글 (부르는 쪽이 거절한다)
const pickModel = (v) => (v === undefined || v === null || v === '' ? MODEL : Object.hasOwn(MODEL_SPECS, String(v)) ? String(v) : '');
const MODEL_UNKNOWN = '모르는 영상 모델이에요. 메이커를 새로고침한 뒤 모델을 다시 골라 주세요.';
const isVideoType = (t) => String(t || '').startsWith('seedance') || Object.hasOwn(MODEL_SPECS, String(t || ''));
const outputFlags = (model, resolution, audio) => [...(model === MUSE ? [] : [`--resolution=${resolution}`]), ...(model === MUSE || model === KLING ? [] : [`--generate_audio=${audio}`])];   // Muse 는 둘 다, Kling 은 소리 칸이 없다
const RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];
// 콘티(스토리보드) 한 장 — 이미지 모델 하나로 고정. 영상보다 훨씬 싸서(약 2크레딧) 영상 만들기 전에 미리 본다
const BOARD_MODEL = 'gpt_image_2_6';
const BOARD_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9', '9:8', '8:9', '4:5', '5:4'];
const BOARD_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max'];
const BOARD_DAILY = Math.max(1, Number(process.env.SEEDANCE_HF_DAILY_BOARDS) || 40);
const BOARD_REFS = 16;                     // 콘티에 넣는 인물 참조 사진 (GPT Image 2.6 공식 한도)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;  // 한 장 30MB
const MAX_REF_VIDEO_BYTES = 200 * 1024 * 1024;   // 참고 영상 한 개 200MB
const MAX_GEN_BODY = 380 * 1024 * 1024;    // 요청 하나의 크기 — Node 가 글 하나로 다룰 수 있는 크기(약 512MB) 안
const TMP_PREFIX = 'seedance-helper-';
// 도우미가 갑자기 꺼져 남은 참조 사진(얼굴 사진일 수 있음)을 켤 때 지운다 (1시간 지난 것)
try {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(TMP_PREFIX)) continue;
    const p = join(tmpdir(), name);
    if (Date.now() - statSync(p).mtimeMs > 3_600_000) rmSync(p, { recursive: true, force: true });
  }
} catch { /* 다음에 */ }
const ALLOWED_ORIGINS = [
  /^https:\/\/hamkkebom\.github\.io$/,
  /^http:\/\/(localhost|127\.0\.0\.1):(5500|8080)$/,
];
const STATE_FILE = join(homedir(), '.seedance-hf-helper.json');
const CONFIG_FILE = join(dirname(fileURLToPath(import.meta.url)), 'hf-helper.config.json');
const CONFIG = (() => { try { return JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; } })();
const LOCK_ACCOUNT = String(CONFIG.account || process.env.SEEDANCE_HF_ACCOUNT || '').trim().toLowerCase();
const LOCK_WORKSPACE = String(CONFIG.workspace || process.env.SEEDANCE_HF_WORKSPACE || '').trim();
// 화면에는 이메일을 가려서 보인다 (ab***@gmail.com)
const maskEmail = (e) => { const [u, d] = String(e || '').split('@'); return d ? `${u.slice(0, 2)}***@${d}` : ''; };

/* ---------- 짝맞춤 코드 · 하루 생성 수 ---------- */
function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveState(next) {
  try { writeFileSync(STATE_FILE, JSON.stringify(next, null, 2), { mode: 0o600 }); return true; } catch (e) { console.error('상태 파일을 저장하지 못했습니다:', e.message); return false; }
}
const state = loadState();
function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 32자 → 치우침 없음
  state.token = [...randomBytes(8)].map((b) => abc[b % abc.length]).join('');
  return saveState(state);
}
if (!/^[A-Z0-9]{8}$/.test(state.token || '')) newCode();
const today = () => new Date().toLocaleDateString('sv-SE');   // 내 컴퓨터 날짜 기준
function usedToday() { return state.day === today() ? Number(state.count) || 0 : 0; }
function secondsToday() { return state.day === today() ? Number(state.secs) || 0 : 0; }
// 콘티: 하루 장수와, 이 도우미로 만든 콘티의 작업 번호(계정의 다른 그림과 섞이지 않게)
function boardsToday() { return state.boardDay === today() ? Number(state.boardCount) || 0 : 0; }
function countBoard() {
  if (state.boardDay !== today()) { state.boardDay = today(); state.boardCount = 0; }
  state.boardCount = (Number(state.boardCount) || 0) + 1;
  return saveState(state);
}
function rememberBoard(id) {
  state.boards = [String(id), ...(Array.isArray(state.boards) ? state.boards : []).filter((x) => x !== String(id))].slice(0, 40);
  saveState(state);
}
function countOne(seconds) {
  if (state.day !== today()) { state.day = today(); state.count = 0; state.secs = 0; }
  state.count = (Number(state.count) || 0) + 1;
  state.secs = (Number(state.secs) || 0) + seconds;
  return saveState(state);
}
// 짝맞춤 코드 확인 — 10번 틀리면 1분 동안 아무 코드도 받지 않는다 (맞히기 공격 차단)
let fails = 0, lockedUntil = 0;
function tokenOk(value) {
  if (!value || Date.now() < lockedUntil) return false;
  const a = Buffer.from(String(value).trim().toUpperCase());
  const b = Buffer.from(state.token);
  if (a.length === b.length && timingSafeEqual(a, b)) { fails = 0; return true; }
  if (++fails >= 10) { fails = 0; lockedUntil = Date.now() + 60_000; console.warn('짝맞춤 코드가 10번 틀려 1분 잠갔습니다.'); }
  return false;
}

/* ---------- CLI 찾기 · 실행 ---------- */
function findCli() {
  if (process.env.SEEDANCE_HF_CLI && existsSync(process.env.SEEDANCE_HF_CLI)) return process.env.SEEDANCE_HF_CLI;
  if (CONFIG.cli && isAbsolute(String(CONFIG.cli)) && existsSync(String(CONFIG.cli))) return String(CONFIG.cli);   // 설치 스크립트가 적어 둔 위치
  if (process.platform === 'win32') {
    // npm 설치본은 .cmd 껍데기라 셸 없이 못 부른다 → 안쪽 실행 파일을 바로 쓴다
    const roots = [process.env.APPDATA && join(process.env.APPDATA, 'npm'), process.env.npm_config_prefix].filter(Boolean);
    for (const root of roots) {
      const exe = join(root, 'node_modules', '@higgsfield', 'cli', 'vendor', 'hf.exe');
      if (existsSync(exe)) return exe;
    }
    for (const dir of String(process.env.PATH || '').split(';')) {
      for (const name of ['higgsfield.exe', 'hf.exe']) { const p = join(dir, name); if (dir && isAbsolute(dir) && existsSync(p)) return p; }
    }
    return null;
  }
  for (const dir of String(process.env.PATH || '').split(':')) {
    for (const name of ['higgsfield', 'higgs']) { const p = join(dir, name); if (dir && isAbsolute(dir) && existsSync(p)) return p; }
  }
  return null;
}
const CLI = findCli();

/* ---------- Higgsfield 계정 여러 개 ----------
   계정마다 로그인 파일을 따로 둔다 (CLI의 HIGGSFIELD_CREDENTIALS_PATH · HIGGSFIELD_CONFIG_PATH).
   · 'main'  = CLI의 기본 자리(~/.config/higgsfield). 설치할 때 로그인한 계정 — 예전 판과 그대로 호환.
   · 그 밖   = ~/.seedance-hf-accounts/<id>/ — 메이커의 「＋ 계정 추가」로 이 컴퓨터에서 직접 로그인해 더한 계정.
   더한 계정은 더할 때의 이메일로 기억하고, 그 자리의 로그인이 다른 계정으로 바뀌면 쓰지 않는다 (크레딧이 엉뚱한 계정에서 나가지 않게). */
const ACCOUNTS_DIR = join(homedir(), '.seedance-hf-accounts');
const ACCOUNT_ID = /^[a-z0-9]{6,16}$/;
const MAX_ACCOUNTS = 8;
function extraAccounts() { return (Array.isArray(state.accounts) ? state.accounts : []).filter((a) => a && ACCOUNT_ID.test(String(a.id)) && a.email); }
function activeId() { const id = String(state.active || 'main'); return id !== 'main' && extraAccounts().some((a) => a.id === id) ? id : 'main'; }
function accountEnv(id) {
  if (!id || id === 'main' || !ACCOUNT_ID.test(id)) return process.env;
  const dir = join(ACCOUNTS_DIR, id);
  return { ...process.env, HIGGSFIELD_CREDENTIALS_PATH: join(dir, 'credentials.json'), HIGGSFIELD_CONFIG_PATH: join(dir, 'config.json') };
}
function runCli(args, timeoutMs = 60000, accountId = activeId()) {
  return new Promise((resolve) => {
    if (!CLI) return resolve({ code: -1, out: '', err: 'Higgsfield CLI를 찾지 못했습니다.' });
    const child = spawn(CLI, [...args, '--json', '--no-color'], { shell: false, windowsHide: true, env: accountEnv(accountId) });
    const out = [], err = [];
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: '', err: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8') });
    });
  });
}
function parseJson(text) { try { return JSON.parse(text); } catch { return null; } }
function cliError(r) {
  const text = `${r.err}\n${r.out}`.replace(/\x1b\[[0-9;]*m/g, '');
  if (/not authenticated|session expired|auth login/i.test(text)) return { status: 401, message: 'Higgsfield 로그인이 필요합니다. 터미널에서 「higgsfield auth login」을 실행하세요.' };
  if (/insufficient|not enough credits|balance/i.test(text)) return { status: 402, message: 'Higgsfield 크레딧이 부족합니다. 충전한 뒤 다시 눌러 주세요.' };
  const line = text.split('\n').map((s) => s.trim()).filter(Boolean).pop() || `CLI 종료 코드 ${r.code}`;
  return { status: 502, message: `Higgsfield CLI 오류: ${line.replace(/[<>]/g, ' ').slice(0, 160)}` };
}
let accountCache = { at: 0, value: null, id: '' };
// 이 계정 자리에 있어야 할 이메일 ('' = 아무 계정이나)
function expectedEmail(id) {
  if (id === 'main') return LOCK_ACCOUNT;
  const hit = extraAccounts().find((a) => a.id === id);
  return hit ? String(hit.email).toLowerCase() : '';
}
async function checkAccount(force = false) {
  const id = activeId();
  if (!force && accountCache.value && accountCache.id === id && Date.now() - accountCache.at < 60_000) return accountCache.value;
  const r = await runCli(['account', 'status'], 30000, id);
  const j = parseJson(r.out);
  if (r.code !== 0 || !j) return { error: cliError(r) };
  const email = String(j.email || '').trim().toLowerCase();
  const want = expectedEmail(id);
  const value = {
    email, plan: j.subscription_plan_type || '', credits: j.credits ?? null,
    ok: !want || email === want, want,
  };
  if (value.ok && id === 'main' && LOCK_WORKSPACE) value.workspace = await ensureWorkspace();   // 고정 작업공간은 설치한 계정의 것
  accountCache = { at: Date.now(), value, id };
  return value;
}
// 작업공간을 고르지 않은 계정은 아무것도 못 한다 → 골라 둔 것이 없으면 크레딧이 가장 많은 것으로
async function pickWorkspace(id) {
  const r = await runCli(['workspace', 'list'], 30000, id);
  const list = parseJson(r.out);
  const rows = (Array.isArray(list) ? list : (list && list.items) || []).filter((w) => w && w.id);
  if (!rows.length) return false;
  if (rows.some((w) => w.is_selected)) return true;
  const best = rows.slice().sort((a, b) => Number(b.credits || 0) - Number(a.credits || 0))[0];
  return (await runCli(['workspace', 'set', String(best.id)], 30000, id)).code === 0;
}
// 계정 목록 (크레딧은 계정마다 CLI에 물어야 해서 잠깐 기억해 둔다)
let listCache = { at: 0, items: null };
async function listAccounts(force = false) {
  if (!force && listCache.items && Date.now() - listCache.at < 30_000) return listCache.items;
  const ids = ['main', ...extraAccounts().map((a) => a.id)];
  const items = await Promise.all(ids.map(async (id) => {
    const r = await runCli(['account', 'status'], 30000, id);
    const j = parseJson(r.out);
    const email = r.code === 0 && j ? String(j.email || '').trim().toLowerCase() : '';
    const want = expectedEmail(id);
    return {
      id, account: maskEmail(email || want), credits: email && j.credits != null ? j.credits : null,
      signedIn: !!email, ok: !!email && (!want || email === want), main: id === 'main',
    };
  }));
  listCache = { at: Date.now(), items };
  return items;
}
let adding = null;   // { id, startedAt, error } — 「＋ 계정 추가」로 로그인 창을 열어 둔 동안
function forgetAccountFiles(id) { if (ACCOUNT_ID.test(id)) { try { rmSync(join(ACCOUNTS_DIR, id), { recursive: true, force: true }); } catch { /* 다음에 */ } } }
async function addAccount() {
  const id = [...randomBytes(8)].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
  adding = { id, startedAt: Date.now(), error: '' };
  try {
    mkdirSync(join(ACCOUNTS_DIR, id), { recursive: true, mode: 0o700 });
    const login = await runCli(['auth', 'login'], 5 * 60000, id);   // 브라우저에 로그인 창이 열린다 — 이 컴퓨터의 사람이 직접 로그인
    let st = await runCli(['account', 'status'], 30000, id);
    let j = parseJson(st.out);
    if ((st.code !== 0 || !j || !j.email) && await pickWorkspace(id)) { st = await runCli(['account', 'status'], 30000, id); j = parseJson(st.out); }
    const email = st.code === 0 && j ? String(j.email || '').trim().toLowerCase() : '';
    if (!email) { forgetAccountFiles(id); adding.error = login.code === 0 ? '로그인은 됐지만 계정 정보를 읽지 못했어요. 다시 해 보세요.' : '로그인이 끝나지 않았어요. 다시 눌러 주세요.'; return; }
    await pickWorkspace(id);
    // 이미 있는 계정이면 새로 더하지 않고 그 계정을 고른다
    const main = await runCli(['account', 'status'], 30000, 'main');
    const mainEmail = String((parseJson(main.out) || {}).email || '').trim().toLowerCase();
    const same = email === mainEmail ? 'main' : (extraAccounts().find((a) => String(a.email).toLowerCase() === email) || {}).id;
    if (same) { forgetAccountFiles(id); state.active = same; }
    else { state.accounts = [...extraAccounts(), { id, email }]; state.active = id; }
    saveState(state);
    console.log(`[${new Date().toLocaleTimeString()}] Higgsfield 계정 ${same ? '선택' : '추가'}: ${maskEmail(email)}`);
  } catch (e) {
    forgetAccountFiles(id); adding.error = '계정을 더하지 못했어요.';
    console.error('[계정 추가 오류]', e && e.message);
  } finally {
    adding = adding && adding.error ? { ...adding, done: true } : null;
    accountCache = { at: 0, value: null, id: '' }; listCache = { at: 0, items: null };
  }
}
// 고정 작업공간이 있으면 골라 둔다 (팀 크레딧으로 만들게)
async function ensureWorkspace() {
  const r = await runCli(['workspace', 'list'], 30000);
  const list = parseJson(r.out);
  const rows = Array.isArray(list) ? list : (list && list.items) || [];
  const want = LOCK_WORKSPACE.toLowerCase();
  const hit = rows.find((w) => String(w.id).toLowerCase() === want || String(w.name || '').trim().toLowerCase() === want);
  if (!hit) return { ok: false, message: `고정 작업공간 「${LOCK_WORKSPACE}」을 이 계정에서 찾지 못했습니다.` };
  if (!hit.is_selected) {
    const set = await runCli(['workspace', 'set', String(hit.id)], 30000);
    if (set.code !== 0) return { ok: false, message: '고정 작업공간을 고르지 못했습니다.' };
  }
  return { ok: true, name: hit.name || '', credits: hit.credits ?? null };
}
// 목록·예상 크레딧·생성 전에 부른다. 문제가 있으면 { status, message }
async function accountGate() {
  const a = await checkAccount();
  if (a.error) return a.error;
  if (!a.ok) return { status: 403, message: `정해진 Higgsfield 계정(${maskEmail(a.want)})이 아닌 계정으로 로그인돼 있어요. 메이커의 「🔑 다시 로그인」을 눌러 그 계정으로 로그인하세요.` };
  if (a.workspace && !a.workspace.ok) return { status: 409, message: a.workspace.message };
  return null;
}
const safeUrl = (u) => (/^https:\/\//i.test(String(u || '')) ? String(u) : '');
function toItem(job) {
  const p = job.params || {};
  return {
    id: String(job.id || ''),
    created_at: job.created_at || null,
    status: String(job.status || ''),
    job_type: String(job.job_type || ''),
    prompt: String(p.prompt || '').slice(0, 600),
    params: { duration: p.duration, aspect_ratio: p.aspect_ratio, resolution: p.resolution, generate_audio: p.generate_audio },
    draft: p.draft === true || p.draft === 'true',
    from_draft: UUID.test(String(p.draft_job_id || '')),
    refs: mediaIds(p).length,
    video_url: safeUrl(job.result_url),
  };
}
function toBoard(job) {
  const p = job.params || {};
  return {
    id: String(job.id || ''), created_at: job.created_at || null, status: String(job.status || ''),
    aspect_ratio: String(p.aspect_ratio || ''), prompt: String(p.prompt || '').slice(0, 300),
    image_url: safeUrl(job.result_url), thumb_url: safeUrl(job.min_result_url),
  };
}
// 작업에 붙은 참조 사진의 Higgsfield 미디어 id (초안을 확정할 때 그대로 다시 넘긴다)
// 팀 영상 서버의 mediaIds · videoIds · songIds 와 같다: medias 에 사진 · 영상 · 소리가 함께 들어 있어 role · type 으로 가른다
const isSong = (m) => !!m && typeof m === 'object' && (m.role === 'audio' || (!!m.data && m.data.type === 'audio_input'));
const isVideo = (m) => !!m && typeof m === 'object' && (m.role === 'video' || (!!m.data && m.data.type === 'video_input'));
const idOf = (m) => String((m && ((m.data && m.data.id) || m.id)) || m || '');
function mediaIds(p) {
  const list = Array.isArray(p.medias) ? p.medias : Array.isArray(p.image_references) ? p.image_references : [];
  return list.filter((m) => !isSong(m) && !isVideo(m)).map(idOf).filter((id) => UUID.test(id));
}
function songIds(p) {
  const list = Array.isArray(p.medias) ? p.medias.filter(isSong) : Array.isArray(p.audio_references) ? p.audio_references : [];
  return list.map(idOf).filter((id) => UUID.test(id));
}
function videoIds(p) {
  const list = Array.isArray(p.medias) ? p.medias.filter(isVideo) : Array.isArray(p.video_references) ? p.video_references : [];
  return list.map(idOf).filter((id) => UUID.test(id));
}
// 메이커가 보낸 사진(data URL)을 임시 폴더에 파일로 둔다 → CLI가 올린다 → 끝나면 지운다
function saveImages(images, max = BOARD_REFS) {
  if (!Array.isArray(images) || !images.length) return { paths: [], cleanup() {} };
  if (images.length > max) throw Object.assign(new Error(`참조 사진은 ${max}장까지예요.`), { status: 400 });
  const dir = mkdtempSync(join(tmpdir(), TMP_PREFIX));   // 이 사용자만 쓰는 새 폴더 (한 번에 만들어짐)
  const cleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 다음에 지워짐 */ } };
  try {
    const paths = images.map((src, index) => {
      const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(src || ''));
      if (!m) throw Object.assign(new Error('사진은 PNG·JPG·WEBP만 쓸 수 있어요.'), { status: 400 });
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length || buf.length > MAX_IMAGE_BYTES) throw Object.assign(new Error('사진 한 장은 30MB까지예요.'), { status: 413 });
      const sig = buf.subarray(0, 12).toString('hex');
      const ok = m[1] === 'png' ? sig.startsWith('89504e47') : m[1] === 'jpeg' ? sig.startsWith('ffd8ff') : (sig.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP');
      if (!ok) throw Object.assign(new Error('사진 파일이 올바르지 않아요.'), { status: 400 });
      const file = join(dir, `ref${index + 1}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
      writeFileSync(file, buf, { flag: 'wx' });   // 이미 있는 파일·연결은 따라가지 않는다
      return file;
    });
    return { paths, cleanup };
  } catch (e) { cleanup(); throw e; }
}
// MP4 · MOV 길이(초) — 맨 위 상자에서 moov → mvhd 의 timescale · duration (영상을 풀지 않는다). 못 읽으면 null
function mp4Seconds(buf) {
  const len = buf.length;
  const type = (at) => buf.toString('latin1', at, at + 4);
  const sizeAt = (at) => { const s = buf.readUInt32BE(at); if (s === 1) return at + 16 <= len ? buf.readUInt32BE(at + 8) * 2 ** 32 + buf.readUInt32BE(at + 12) : -1; return s === 0 ? len - at : s; };
  const find = (from, to, name) => {
    for (let at = from; at + 8 <= to;) {
      const size = sizeAt(at);
      if (size < 8 || at + size > to) return null;
      if (type(at + 4) === name) return { at, size, body: at + (buf.readUInt32BE(at) === 1 ? 16 : 8) };
      at += size;
    }
    return null;
  };
  if (len < 16 || !['ftyp', 'moov', 'wide', 'free', 'skip', 'mdat'].includes(type(4))) return null;
  const moov = find(0, len, 'moov');
  const mvhd = moov && find(moov.body, moov.at + moov.size, 'mvhd');
  if (!mvhd || mvhd.body + 32 > len) return null;
  const v1 = buf[mvhd.body] === 1;
  const scale = buf.readUInt32BE(mvhd.body + (v1 ? 20 : 12));
  const dur = v1 ? buf.readUInt32BE(mvhd.body + 24) * 2 ** 32 + buf.readUInt32BE(mvhd.body + 28) : buf.readUInt32BE(mvhd.body + 16);
  return scale > 0 && dur > 0 ? dur / scale : null;
}
// 메이커가 보낸 참고 영상(data URL)을 임시 폴더에 둔다 → CLI 가 올린다(--video-references) → 끝나면 지운다.
// 팀 영상 서버의 saveRefVideos 와 같은 검사 · 같은 문장 (한도는 MODEL_SPECS)
function saveRefVideos(list, model) {
  const none = { paths: [], cleanup() {} };
  if (list === undefined || list === null || list === '' || (Array.isArray(list) && !list.length)) return none;
  const bad = (status, text) => Object.assign(new Error(text), { status });
  const { max: most, range: [shortest, longest], total, lengthText, totalText } = MODEL_SPECS[model].videos;
  if (!Array.isArray(list)) throw bad(400, '참고 영상은 MP4·MOV만 보낼 수 있어요.');
  if (list.length > most) throw bad(400, `참고 영상은 ${most}개까지예요.`);
  let seconds = 0;
  const files = list.map((src) => {
    const m = typeof src === 'string' ? /^data:video\/(mp4|quicktime);base64,([A-Za-z0-9+/=]+)$/.exec(src) : null;
    if (!m) throw bad(400, '참고 영상은 MP4·MOV만 보낼 수 있어요.');
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > MAX_REF_VIDEO_BYTES) throw bad(413, '참고 영상은 한 개 200MB까지예요.');
    const s = mp4Seconds(buf);
    if (!s) throw bad(400, '참고 영상 파일이 올바르지 않아요 (길이를 읽지 못했어요).');
    if (s < shortest || s > longest + 0.05) throw bad(400, lengthText);
    seconds += s;
    if (seconds > total + 0.05) throw bad(400, totalText);
    return { buf, ext: m[1] === 'quicktime' ? 'mov' : 'mp4' };
  });
  const dir = mkdtempSync(join(tmpdir(), TMP_PREFIX));
  const cleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 다음에 지워짐 */ } };
  try {
    return { paths: files.map((f, i) => { const file = join(dir, `video${i + 1}.${f.ext}`); writeFileSync(file, f.buf, { flag: 'wx' }); return file; }), cleanup };
  } catch (e) { cleanup(); throw e; }
}
async function getJob(id) {
  const r = await runCli(['generate', 'get', id], 30000);
  const j = parseJson(r.out);
  return r.code === 0 && j ? (Array.isArray(j) ? j[0] : j) : null;
}

/* ---------- HTTP ---------- */
function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin || !ALLOWED_ORIGINS.some((re) => re.test(origin))) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, x-helper-token',
    'Access-Control-Allow-Private-Network': 'true',   // https 페이지 → 내 컴퓨터 접속 허용 (크롬)
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin',
  };
}
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
function readBody(req, max = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const parts = []; let size = 0;
    req.on('data', (d) => { size += d.length; if (size > max) { reject(new Error('too big')); req.destroy(); } else parts.push(d); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

let creating = false;
let receiving = false;   // 큰 사진 요청은 한 번에 하나만 받는다 (메모리 보호)
let confirming = false;
let denyUntil = 0, asks = [];   // 확인 창을 계속 띄워 지치게 하지 못하게: [아니요] 뒤 2분 쉬고, 한 시간에 5번까지
// 사람이 이 컴퓨터 앞에서 [예]를 눌러야만 짝맞춤 코드를 준다 (웹페이지 혼자서는 코드를 못 받는다)
function askOnScreen(message) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(false);
    const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // 4 = 예/아니요, 32 = 물음표, 256 = 기본 버튼은 [아니요], 4096 = 맨 위에 — 60초 안에 안 누르면 -1
    const script = `$r = (New-Object -ComObject WScript.Shell).Popup($env:SEEDANCE_ASK, 60, '시던스 메이커', 4 + 32 + 256 + 4096); [Console]::Out.Write($r)`;
    const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', script], { shell: false, windowsHide: true, env: { ...process.env, SEEDANCE_ASK: message } });
    let out = '';
    const timer = setTimeout(() => child.kill(), 70_000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', () => { clearTimeout(timer); resolve(out.trim() === '6'); });
  });
}
let relogging = false;
const server = http.createServer(async (req, res) => {
  // 다른 이름으로 우회해 들어오는 것(DNS 리바인딩)을 막는다
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '')) return send(res, 403, { error: '허용되지 않은 주소입니다.' });
  const cors = corsHeaders(req);
  if (!cors) return send(res, 403, { error: '메이커에서만 쓸 수 있습니다.' });
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname.replace(/\/+$/, '');

  if (path === '/health' && req.method === 'GET') {
    const given = req.headers['x-helper-token'];
    return send(res, 200, { ok: true, app: 'seedance-hf-helper', version: VERSION, features: ['ref-all'], cli: !!CLI, paired: given ? tokenOk(given) : false }, cors);
  }
  if (path === '/pair-confirm' && req.method === 'POST') {   // 코드 없이 연결: 이 컴퓨터 화면에 확인 창
    if (confirming) return send(res, 409, { error: '이미 확인 창이 떠 있어요. 화면을 확인해 주세요.' }, cors);
    const now = Date.now();
    asks = asks.filter((t) => now - t < 3_600_000);
    if (now < denyUntil || asks.length >= 5) return send(res, 429, { error: '잠시 뒤에 다시 눌러 주세요.' }, cors);
    confirming = true;
    asks.push(now);
    try {
      const yes = await askOnScreen('시던스 메이커를 이 컴퓨터의 Higgsfield 도우미와 연결할까요?\n\n직접 「연결하기」를 누른 게 아니라면 [아니요]를 누르세요.');
      if (!yes) { denyUntil = Date.now() + 120_000; return send(res, 403, { error: '연결을 허락하지 않았어요.' }, cors); }
      console.log(`[${new Date().toLocaleTimeString()}] 화면 확인으로 메이커와 연결했습니다.`);
      return send(res, 200, { code: state.token }, cors);
    } finally { confirming = false; }
  }
  if (!tokenOk(req.headers['x-helper-token'])) return send(res, 401, { error: '짝맞춤 코드가 맞지 않습니다. 도우미 창에 보이는 코드를 넣어 주세요.' }, cors);
  if (path === '/unpair' && req.method === 'POST') {   // 연결 끊기 → 코드를 바꿔 예전 코드를 못 쓰게
    newCode();
    console.log(`  연결을 끊었습니다. 새 짝맞춤 코드  ${state.token}`);
    return send(res, 200, { ok: true }, cors);
  }
  /* ---------- 계정 여러 개: 목록 · 추가 · 고르기 · 빼기 ---------- */
  if (path === '/accounts' && req.method === 'GET') {
    if (!CLI) return send(res, 503, { error: 'Higgsfield 프로그램을 찾지 못했습니다.' }, cors);
    const items = await listAccounts(url.searchParams.get('fresh') === '1');
    const active = activeId();
    return send(res, 200, {
      items: items.map((item) => ({ ...item, active: item.id === active })), active, max: MAX_ACCOUNTS,
      adding: !!(adding && !adding.done), addError: adding && adding.done ? adding.error : '',
    }, cors);
  }
  if (path === '/accounts/add' && req.method === 'POST') {
    if (!CLI) return send(res, 503, { error: 'Higgsfield 프로그램을 찾지 못했습니다.' }, cors);
    if (adding && !adding.done) return send(res, 409, { error: '이미 로그인 창을 열었어요. 브라우저를 확인해 주세요.' }, cors);
    if (relogging || creating || receiving) return send(res, 409, { error: '다른 작업을 하는 중이에요. 잠시 뒤 다시 눌러 주세요.' }, cors);
    if (extraAccounts().length + 1 >= MAX_ACCOUNTS) return send(res, 400, { error: `계정은 ${MAX_ACCOUNTS}개까지 둘 수 있어요.` }, cors);
    adding = null;
    addAccount();
    return send(res, 202, { ok: true }, cors);
  }
  if ((path === '/accounts/select' || path === '/accounts/remove') && req.method === 'POST') {
    let b;
    try { b = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: '요청 본문이 JSON이 아닙니다.' }, cors); }
    const id = String((b && b.id) || '');
    const known = id === 'main' || extraAccounts().some((a) => a.id === id);
    if (!known) return send(res, 404, { error: '없는 계정이에요.' }, cors);
    if (creating || receiving) return send(res, 409, { error: '생성 요청을 접수하는 중이에요. 잠시 뒤 다시 눌러 주세요.' }, cors);
    if (path === '/accounts/remove') {
      if (id === 'main') return send(res, 400, { error: '설치할 때 로그인한 계정은 뺄 수 없어요.' }, cors);
      await runCli(['auth', 'logout'], 20000, id);
      forgetAccountFiles(id);
      state.accounts = extraAccounts().filter((a) => a.id !== id);
      if (state.active === id) state.active = 'main';
    } else state.active = id;
    if (!saveState(state)) return send(res, 500, { error: '도우미가 고른 계정을 저장하지 못했어요.' }, cors);
    accountCache = { at: 0, value: null, id: '' }; listCache = { at: 0, items: null };
    return send(res, 200, { ok: true, active: activeId() }, cors);
  }
  if (path === '/relogin' && req.method === 'POST') {
    if (!CLI) return send(res, 503, { error: 'Higgsfield 프로그램을 찾지 못했습니다.' }, cors);
    if (relogging) return send(res, 409, { error: '이미 로그인 창을 열었어요. 브라우저를 확인해 주세요.' }, cors);
    relogging = true;
    accountCache = { at: 0, value: null, id: '' };
    const reId = activeId();   // 지금 고른 계정 자리에서 다시 로그인
    (async () => {
      try { await runCli(['auth', 'logout'], 20000, reId); await runCli(['auth', 'login'], 5 * 60000, reId); }
      finally { relogging = false; accountCache = { at: 0, value: null, id: '' }; listCache = { at: 0, items: null }; }
    })();
    return send(res, 202, { ok: true }, cors);
  }
  if (!CLI) return send(res, 503, { error: 'Higgsfield CLI를 찾지 못했습니다. 「npm install -g @higgsfield/cli」로 설치하세요.' }, cors);

  try {
    if (path === '/account' && req.method === 'GET') {
      const a = await checkAccount(true);
      if (a.error) return send(res, a.error.status, { error: a.error.message }, cors);
      const ws = a.workspace && a.workspace.ok ? a.workspace : null;
      return send(res, 200, {
        signedIn: true, plan: a.plan, credits: ws && ws.credits != null ? ws.credits : a.credits,
        account: maskEmail(a.email), locked: !!a.want, lockedAccount: maskEmail(a.want), accountOk: a.ok,
        activeAccount: activeId(), accountCount: 1 + extraAccounts().length,
        workspace: ws ? ws.name : '', workspaceError: a.workspace && !a.workspace.ok ? a.workspace.message : '',
        usedToday: usedToday(), dailyLimit: DAILY_LIMIT, secondsToday: secondsToday(), dailySeconds: DAILY_SECONDS,
      }, cors);
    }
    if (['/list', '/cost', '/generate', '/storyboard', '/storyboard/cost', '/storyboard/list'].includes(path)) {
      const blocked = await accountGate();
      if (blocked) return send(res, blocked.status, { error: blocked.message }, cors);
    }

    if (path === '/list' && req.method === 'GET') {
      const r = await runCli(['generate', 'list', '--video', '--size', '40'], 45000);
      const j = parseJson(r.out);
      if (r.code !== 0 || !j) { const e = cliError(r); return send(res, e.status, { error: e.message }, cors); }
      const rows = Array.isArray(j) ? j : (j.items || j.jobs || []);
      return send(res, 200, { items: rows.filter((x) => isVideoType(x.job_type)).map(toItem), usedToday: usedToday(), dailyLimit: DAILY_LIMIT }, cors);
    }

    if (path === '/cost' && req.method === 'GET') {   // 만들기 전에 크레딧 값만 묻는다 (만들지 않음)
      const q = url.searchParams;
      const duration = Math.round(Number(q.get('duration')));
      const aspect = String(q.get('aspect_ratio') || ''), resolution = String(q.get('resolution') || '');
      const model = pickModel(q.get('model'));
      if (!model) return send(res, 400, { error: MODEL_UNKNOWN }, cors);
      if (!(duration >= 4 && duration <= MODEL_SPECS[model].max) || !RATIOS.includes(aspect) || !MODEL_SPECS[model].resolutions.includes(resolution)) return send(res, 400, { error: '값이 올바르지 않습니다.' }, cors);
      const seed = model === MODEL;   // 초안 · omni_reference 는 Seedance 만
      const extra = [];
      if (seed && q.get('draft') === 'true') extra.push('--draft=true');
      const fromDraft = String(q.get('draft_job_id') || '');
      if (fromDraft && seed) { if (!UUID.test(fromDraft)) return send(res, 400, { error: '값이 올바르지 않습니다.' }, cors); extra.push('--draft=false', `--draft_job_id=${fromDraft}`); }
      // 초안 확정은 초안에 붙은 사진 · 영상 · 소리를 그대로 다시 넘긴다 → 값도 그 수로 묻는다. 초안을 찾지 못하면 물어 온 수대로
      const from = fromDraft && seed ? await getJob(fromDraft) : null;
      const own = from && from.params;
      const refs = Math.min(MODEL_SPECS[model].images, own ? mediaIds(own).length : Math.max(0, Math.round(Number(q.get('images')) || 0)));
      const clips = Math.min(MODEL_SPECS[model].videos.max, own ? videoIds(own).length : Math.max(0, Math.round(Number(q.get('videos')) || 0)));   // 참고 영상 (팀 영상 서버와 같은 자리 번호)
      const tunes = own ? Math.min(MODEL_SPECS[model].audios, songIds(own).length) : 0;   // 소리는 초안에 붙은 것만 (도우미는 소리를 받지 않는다)
      if (refs || clips || tunes) { if (seed) extra.push('--mode=omni_reference'); for (let i = 0; i < refs; i++) extra.push(`--image-references=00000000-0000-4000-8000-${String(i).padStart(12, '0')}`); }
      for (let i = 0; i < clips; i++) extra.push(`--video-references=00000000-0000-4000-8000-${String(MAX_IMAGES + 10 + i).padStart(12, '0')}`);
      for (let i = 0; i < tunes; i++) extra.push(`--audio-references=00000000-0000-4000-8000-${String(MAX_IMAGES + i).padStart(12, '0')}`);
      const r = await runCli(['generate', 'cost', model, '--prompt=cost', `--duration=${duration}`, `--aspect_ratio=${aspect}`,
        ...outputFlags(model, MODEL_SPECS[model].fixedRes || resolution, q.get('generate_audio') !== 'false'), ...extra], 30000);
      const j = parseJson(r.out);
      if (r.code !== 0 || !j || typeof j.credits !== 'number') { const e = cliError(r); return send(res, e.status, { error: e.message }, cors); }
      return send(res, 200, { credits: j.credits }, cors);
    }

    if (path === '/generate' && req.method === 'POST') {
      if (creating || receiving) return send(res, 409, { error: '다른 생성 요청을 접수하는 중입니다. 잠시 뒤 다시 누르세요.' }, cors);
      if (usedToday() >= DAILY_LIMIT) return send(res, 429, { error: `오늘 생성 한도(${DAILY_LIMIT}개)에 닿았습니다. 도우미의 SEEDANCE_HF_DAILY_LIMIT로 늘릴 수 있습니다.` }, cors);
      const length = Number(req.headers['content-length']);
      if (!(length > 0 && length <= MAX_GEN_BODY)) return send(res, 413, { error: '요청이 너무 큽니다 (첨부를 모두 합쳐 약 280MB까지).' }, cors);
      let b;
      receiving = true;
      try { b = JSON.parse(await readBody(req, MAX_GEN_BODY)); } catch { return send(res, 400, { error: '요청 본문이 JSON이 아니거나 너무 큽니다.' }, cors); }
      finally { receiving = false; }
      // 초안 확정: 초안 작업의 프롬프트·길이·비율·참조 사진을 그대로 가져와 고화질로 다시 만든다
      const fromDraft = String(b.draft_job_id || '');
      let draftJob = null;
      if (fromDraft) {
        if (!UUID.test(fromDraft)) return send(res, 400, { error: '초안 번호가 올바르지 않습니다.' }, cors);
        draftJob = await getJob(fromDraft);
        const dp = (draftJob && draftJob.params) || {};
        if (!draftJob || !String(draftJob.job_type || '').startsWith('seedance') || !(dp.draft === true || dp.draft === 'true')) return send(res, 400, { error: '확정할 초안을 찾지 못했어요.' }, cors);
        if (String(draftJob.status) !== 'completed') return send(res, 409, { error: '초안이 다 만들어진 뒤에 확정할 수 있어요.' }, cors);
        b = { ...b, prompt: dp.prompt, duration: dp.duration, aspect_ratio: dp.aspect_ratio, generate_audio: dp.generate_audio !== false && dp.generate_audio !== 'False', images: [], refVideos: null };
      }
      const model = fromDraft ? MODEL : pickModel(b.model);   // 초안 확정은 Seedance만
      if (!model) return send(res, 400, { error: MODEL_UNKNOWN }, cors);
      const magi = model === 'magi_2', seed = model === MODEL;
      const prompt = String(b.prompt || '').trim();
      const duration = Math.round(Number(b.duration));
      const aspect = String(b.aspect_ratio || '9:16');
      const resolution = MODEL_SPECS[model].fixedRes || String(b.resolution || MODEL_SPECS[model].resolution);   // 해상도가 하나뿐인 모델은 보낸 값을 보지 않는다
      const audio = b.generate_audio !== false;
      const draft = seed && !fromDraft && b.draft === true;
      if (!prompt) return send(res, 400, { error: '프롬프트가 비어 있습니다.' }, cors);
      if (prompt.length > MODEL_SPECS[model].chars) return send(res, 413, { error: MODEL_SPECS[model].charsText }, cors);
      if (/^-/.test(prompt)) return send(res, 400, { error: '프롬프트는 -로 시작할 수 없습니다.' }, cors);
      if (!(duration >= 4 && duration <= MODEL_SPECS[model].max)) return send(res, 400, { error: MODEL_SPECS[model].durationText }, cors);
      if (!RATIOS.includes(aspect)) return send(res, 400, { error: '허용되지 않은 화면 비율입니다.' }, cors);
      if (!MODEL_SPECS[model].resolutions.includes(resolution)) return send(res, 400, { error: model === KLING ? 'Kling 4.5는 480p와 1080p만 만들 수 있어요.' : '허용되지 않은 해상도입니다.' }, cors);
      if (model === KLING && b.refVideos && !(Array.isArray(b.refVideos) && !b.refVideos.length)) return send(res, 400, { error: 'Kling 4.5는 참고 영상을 받지 않아요. 참고 영상을 빼거나 Happy Wan을 골라 주세요.' }, cors);
      if (creating) return send(res, 409, { error: '다른 생성 요청을 접수하는 중입니다. 잠시 뒤 다시 누르세요.' }, cors);
      if (usedToday() >= DAILY_LIMIT) return send(res, 429, { error: `오늘 생성 한도(${DAILY_LIMIT}개)에 닿았습니다. 도우미의 SEEDANCE_HF_DAILY_LIMIT로 늘릴 수 있습니다.` }, cors);
      if (secondsToday() + duration > DAILY_SECONDS) return send(res, 429, { error: `오늘 생성 길이 한도(${DAILY_SECONDS}초 · 지금까지 ${secondsToday()}초)를 넘습니다. 도우미의 SEEDANCE_HF_DAILY_SECONDS로 늘릴 수 있습니다.` }, cors);
      let saved;
      try { saved = saveImages(b.images, MODEL_SPECS[model].images); } catch (e) { return send(res, e.status || 400, { error: e.message }, cors); }
      const refIds = draftJob ? mediaIds(draftJob.params || {}) : [];
      const refs = [...saved.paths, ...refIds];
      const draftClips = draftJob ? videoIds(draftJob.params || {}) : [], draftTunes = draftJob ? songIds(draftJob.params || {}) : [];   // 초안에 붙었던 영상 · 소리
      const frames = b.frames === true && saved.paths.length === 2 && !refIds.length && model !== MUSE;   // 첫 장면·끝 장면 사진 (Muse 는 그 칸이 없다 — 참조 사진 두 장으로)
      // 참고 영상 — MAGI-2 · Happy Wan 은 첫·끝 장면 사진과 참조를 함께 받지 않는다 (공식: first_frame/last_frame 与 reference_* 互斥)
      let reels;
      try {
        const sentRefs = b.refVideos !== undefined && b.refVideos !== null && b.refVideos !== '' && !(Array.isArray(b.refVideos) && !b.refVideos.length);
        if (sentRefs && !seed && frames) throw Object.assign(new Error('MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 참고 영상을 함께 쓸 수 없어요.'), { status: 400 });
        reels = saveRefVideos(sentRefs ? b.refVideos : null, model);
      } catch (e) { saved.cleanup(); return send(res, e.status || 400, { error: e.message }, cors); }
      creating = true;
      try {
        // CLI가 접수했는지 모를 때도 한도에는 센다 (크레딧 쪽으로 안전하게). 기록을 못 남기면 만들지 않는다
        if (!countOne(duration)) return send(res, 500, { error: '도우미가 오늘 생성 수를 기록하지 못해 만들지 않았습니다.' }, cors);
        const args = ['generate', 'create', model, promptFlag(prompt), `--duration=${duration}`,
          `--aspect_ratio=${aspect}`, ...outputFlags(model, resolution, audio)];
        if (magi) args.push('--enhance_prompt=false');   // 비교해 보니 메이커 프롬프트 그대로가 가장 좋았다
        if (frames) {   // 첫 장면·끝 장면 사진
          if (seed) args.push('--mode=omni_reference');
          args.push(`--start-image=${saved.paths[0]}`, `--end-image=${saved.paths[1]}`);
        } else if (refs.length || reels.paths.length || draftClips.length || draftTunes.length) { if (seed) args.push('--mode=omni_reference'); refs.forEach((ref) => args.push(`--image-references=${ref}`)); }
        [...reels.paths, ...draftClips].forEach((ref) => args.push(`--video-references=${ref}`));   // 참고 영상 — 보낸 차례 = @视频1 · @视频2 …
        draftTunes.forEach((ref) => args.push(`--audio-references=${ref}`));
        if (draft) args.push('--draft=true');
        if (fromDraft) args.push('--draft=false', `--draft_job_id=${fromDraft}`);
        const r = await runCli(args, 180000);   // 사진을 올리는 시간까지
        const j = parseJson(r.out);
        const first = Array.isArray(j) ? j[0] : (j && (j.jobs ? j.jobs[0] : j));
        const id = (first && (first.id || first.job_id)) || ((r.out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0]);
        if (r.code !== 0 || !id) { const e = cliError(r); return send(res, e.status, { error: e.message }, cors); }
        console.log(`[${new Date().toLocaleTimeString()}] 생성 접수 ${id} (${magi ? 'MAGI-2' : seed ? 'Seedance 2.5' : model === MUSE ? 'Muse Video 2' : model === KLING ? 'Kling 4.5' : 'Happy Wan'} · ${duration}초 · ${aspect} · ${resolution}${draft ? ' · 초안' : ''}${fromDraft ? ' · 초안 확정' : ''}${refs.length ? ` · 사진 ${refs.length}장` : ''}${reels.paths.length ? ` · 참고 영상 ${reels.paths.length}개` : ''})`);
        return send(res, 200, { id: String(id), status: (first && first.status) || 'queued' }, cors);
      } finally { creating = false; saved.cleanup(); reels.cleanup(); }
    }
    /* ---------- 콘티(스토리보드) ---------- */
    // 내가 만든 콘티 그림을 받아 data URL로 돌려준다 → 메이커가 영상의 참조 사진(图N)으로 넣는다.
    // Higgsfield 그림 주소는 브라우저가 직접 읽을 수 없어(CORS) 도우미가 대신 받는다. 이 도우미로 만든 콘티만.
    if (path === '/storyboard/image' && req.method === 'GET') {
      const id = String(url.searchParams.get('id') || '');
      if (!UUID.test(id)) return send(res, 400, { error: '콘티 번호가 올바르지 않습니다.' }, cors);
      if (!(Array.isArray(state.boards) && state.boards.includes(id))) return send(res, 404, { error: '이 컴퓨터에서 만든 콘티가 아니에요.' }, cors);
      const job = await getJob(id);
      const src = job && String(job.status) === 'completed' ? safeUrl(job.result_url) : '';
      if (!src) return send(res, 409, { error: '콘티가 다 그려진 뒤에 쓸 수 있어요.' }, cors);
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        const r = await fetch(src, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
        const type = String(r.headers.get('content-type') || '').split(';')[0].trim();
        if (!r.ok || !/^image\/(png|jpeg|webp)$/.test(type)) return send(res, 502, { error: '콘티 그림을 받지 못했어요.' }, cors);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > MAX_IMAGE_BYTES) return send(res, 413, { error: '콘티 그림이 30MB를 넘어 참조로 쓸 수 없어요.' }, cors);
        return send(res, 200, { data: `data:${type};base64,${buf.toString('base64')}` }, cors);
      } catch { return send(res, 502, { error: '콘티 그림을 받지 못했어요. 인터넷 연결을 확인해 주세요.' }, cors); }
    }
    if (path === '/storyboard/list' && req.method === 'GET') {
      const mine = new Set(Array.isArray(state.boards) ? state.boards : []);
      if (!mine.size) return send(res, 200, { items: [], usedToday: boardsToday(), dailyLimit: BOARD_DAILY }, cors);
      const r = await runCli(['generate', 'list', '--image', '--size', '60'], 45000);
      const j = parseJson(r.out);
      if (r.code !== 0 || !j) { const e = cliError(r); return send(res, e.status, { error: e.message }, cors); }
      const rows = Array.isArray(j) ? j : (j.items || j.jobs || []);
      return send(res, 200, { items: rows.filter((x) => mine.has(String(x.id)) && String(x.job_type || '') === BOARD_MODEL).map(toBoard), usedToday: boardsToday(), dailyLimit: BOARD_DAILY }, cors);
    }
    if (path === '/storyboard/cost' && req.method === 'GET') {
      const aspect = String(url.searchParams.get('aspect_ratio') || '');
      if (!BOARD_RATIOS.includes(aspect)) return send(res, 400, { error: '값이 올바르지 않습니다.' }, cors);
      const quality = url.searchParams.get('quality') || 'high';
      if (!BOARD_QUALITIES.includes(quality)) return send(res, 400, { error: '값이 올바르지 않습니다.' }, cors);
      const refs = Math.min(BOARD_REFS, Math.max(0, Math.round(Number(url.searchParams.get('images')) || 0)));
      const extra = [];
      for (let i = 0; i < refs; i++) extra.push(`--image-references=00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
      const r = await runCli(['generate', 'cost', BOARD_MODEL, '--prompt=cost', `--aspect_ratio=${aspect}`, `--quality=${quality}`, '--resolution=2k', ...extra], 30000);
      const j = parseJson(r.out);
      if (r.code !== 0 || !j || typeof j.credits !== 'number') { const e = cliError(r); return send(res, e.status, { error: e.message }, cors); }
      return send(res, 200, { credits: j.credits }, cors);
    }
    if (path === '/storyboard' && req.method === 'POST') {
      if (creating || receiving) return send(res, 409, { error: '다른 생성 요청을 접수하는 중입니다. 잠시 뒤 다시 누르세요.' }, cors);
      if (boardsToday() >= BOARD_DAILY) return send(res, 429, { error: `오늘 콘티 한도(${BOARD_DAILY}장)에 닿았습니다. 도우미의 SEEDANCE_HF_DAILY_BOARDS로 늘릴 수 있습니다.` }, cors);
      const max = MAX_GEN_BODY;
      const length = Number(req.headers['content-length']);
      if (!(length > 0 && length <= max)) return send(res, 413, { error: '요청이 너무 큽니다 (첨부를 모두 합쳐 약 280MB까지).' }, cors);
      let b;
      receiving = true;
      try { b = JSON.parse(await readBody(req, max)); } catch { return send(res, 400, { error: '요청 본문이 JSON이 아니거나 너무 큽니다.' }, cors); }
      finally { receiving = false; }
      const prompt = String(b.prompt || '').trim();
      const aspect = String(b.aspect_ratio || '16:9');
      if (!prompt) return send(res, 400, { error: '콘티 프롬프트가 비어 있습니다.' }, cors);
      if (prompt.length > 30000) return send(res, 413, { error: '콘티 프롬프트가 너무 깁니다.' }, cors);   // 공식 한계는 32,000자, 윈도우 명령 한 줄이 32,767자라 조금 남긴다
      if (/^-/.test(prompt)) return send(res, 400, { error: '프롬프트는 -로 시작할 수 없습니다.' }, cors);
      if (!BOARD_RATIOS.includes(aspect)) return send(res, 400, { error: '허용되지 않은 화면 비율입니다.' }, cors);
      const quality = b.quality === undefined || b.quality === null || b.quality === '' ? 'high' : b.quality;
      if (!BOARD_QUALITIES.includes(quality)) return send(res, 400, { error: '값이 올바르지 않습니다.' }, cors);
      if (Array.isArray(b.images) && b.images.length > BOARD_REFS) return send(res, 400, { error: `참조 사진은 ${BOARD_REFS}장까지예요.` }, cors);
      let saved;
      try { saved = saveImages(b.images); } catch (e) { return send(res, e.status || 400, { error: e.message }, cors); }
      creating = true;
      try {
        if (!countBoard()) return send(res, 500, { error: '도우미가 오늘 콘티 수를 기록하지 못해 만들지 않았습니다.' }, cors);
        const args = ['generate', 'create', BOARD_MODEL, promptFlag(prompt), `--aspect_ratio=${aspect}`, `--quality=${quality}`, '--resolution=2k'];
        saved.paths.forEach((file) => args.push(`--image-references=${file}`));
        const r = await runCli(args, 180000);
        const j = parseJson(r.out);
        const first = Array.isArray(j) ? j[0] : (j && (j.jobs ? j.jobs[0] : j));
        const id = (first && (first.id || first.job_id)) || ((r.out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0]);
        if (r.code !== 0 || !id) { const e = cliError(r); return send(res, e.status, { error: e.message }, cors); }
        rememberBoard(id);
        console.log(`[${new Date().toLocaleTimeString()}] 콘티 접수 ${id} (${aspect}${saved.paths.length ? ` · 사진 ${saved.paths.length}장` : ''})`);
        return send(res, 200, { id: String(id), status: (first && first.status) || 'queued' }, cors);
      } finally { creating = false; saved.cleanup(); }
    }
    return send(res, 404, { error: '없는 경로입니다.' }, cors);
  } catch (e) {
    console.error('[도우미 오류]', e && e.message);
    return send(res, 500, { error: '도우미에서 오류가 났습니다.' }, cors);
  }
});

server.headersTimeout = 10_000;
server.requestTimeout = 15_000;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`포트 ${PORT}을(를) 이미 쓰고 있습니다. 도우미가 이미 켜져 있는지 확인하세요.`);
  else console.error(e.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  시던스 메이커 ↔ Higgsfield 도우미가 켜졌습니다');
  console.log(`  주소        http://127.0.0.1:${PORT}`);
  console.log(`  짝맞춤 코드  ${state.token}    ← 메이커 「🎞 만든 영상」 탭에 한 번 넣으세요`);
  console.log(`  Higgsfield CLI  ${CLI ? '찾음' : '없음 — npm install -g @higgsfield/cli 후 다시 실행'}`);
  console.log(`  고정 계정    ${LOCK_ACCOUNT ? maskEmail(LOCK_ACCOUNT) : '없음 (아무 계정이나 — hf-helper.config.json 으로 고정)'}${LOCK_WORKSPACE ? ` · 작업공간 ${LOCK_WORKSPACE}` : ''}`);
  console.log(`  오늘 생성 ${usedToday()} / ${DAILY_LIMIT}개 · ${secondsToday()} / ${DAILY_SECONDS}초 · 콘티 ${boardsToday()} / ${BOARD_DAILY}장`);
  try { console.log(`  도우미 파일 SHA-256  ${createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 16)}…`); } catch { /* 표시 생략 */ }
  console.log('  이 창을 닫으면 도우미가 꺼집니다.');
  console.log('');
});
