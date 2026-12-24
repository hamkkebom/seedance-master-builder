import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { expect } from '@playwright/test';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* MAKER_FILE 환경 변수로 다른 HTML(예: 이전 버전)을 시험할 수 있다 */
export const MAKER_FILE = process.env.MAKER_FILE || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'seedance-master-builder.html');
export const MAKER_URL = pathToFileURL(MAKER_FILE).href;

/* 페이지 오류·콘솔 오류를 모은다 (외부 글꼴 등 네트워크 실패는 테스트 대상이 아니라 뺀다) */
export function collectErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/Failed to load resource|net::ERR_/i.test(text)) return;
    errors.push(`console: ${text}`);
  });
  return errors;
}

/* 외부 요청은 기본으로 모두 막는다 — 테스트가 실제 API를 부르거나 키를 보내는 일이 없게 */
export async function blockNetwork(page) {
  await page.route(/^https?:\/\//, route => route.abort());
}

/* 영상 도구로 Seedance 2.5 를 골라 둔 사람으로 연다 (기본 도구는 2026-12-15 부터 Happy Wan).
   Seedance 흐름을 시험하는 곳에서 openMaker 전에 부른다. 이미 고른 값이 있으면(새로고침 뒤 등) 건드리지 않는다 */
export async function chooseSeedance(page) {
  await page.addInitScript(() => { try { if (localStorage.getItem('seedance.videoTool.v2') === null) localStorage.setItem('seedance.videoTool.v2', 'seedance_2_5'); } catch (error) { /* 저장소 없음 */ } });
}

/* Happy Wan 글을 예전 중국어로 쓰게 하고 연다 — 2026-12-16 부터 Happy Wan 은 영어가 기본이다(hw-english.spec.js).
   중국어 길은 되돌리기 스위치와 예전에 저장한 작업이 쓰므로 그 시험들은 이 스위치로 계속 돌린다. openMaker 전에 부른다 */
export async function chooseChineseHappyWan(page) {
  await page.addInitScript(() => { window.SeedanceHwLang = 'zh'; });
}

/* 글을 「샷마다」 쓰게 하고 연다 — 2026-12-18 부터 이야기 중심이 기본이고, 화면의 고르는 단추는 2026-12-24 에 없앴다 (story.spec.js).
   샷마다 쓴 글은 콘티 · 노래 영상과 이야기 글의 바탕으로 남아 있으므로, 예전부터 있던 시험은 모두 이 길로 돌린다. 페이지를 열기 전에 부른다 */
export async function chooseShots(page) {
  await page.addInitScript(() => { window.SeedanceTestShots = true; });
}

/* 공식 Happy Wan 프롬프트 스킬 (「💬 글로 시작」 마무리가 같은 곳에서 읽는다). 메이커는 file:// 로 열려 fetch 가 막히므로 시험은 진짜 파일을 넘겨 준다 */
export const SKILL_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'happywan-pe', 'SKILL.en.md');
/* 메이커 페이지는 시험에서 file:// 로 열린다. file:// 의 fetch 는 page.route 로 바꿔 주는 것이 브라우저마다 다르다 — 크롬은 되고, CI 의 기본 크로미움은 막힌다
   (2026-12-22 PR #139: 내 컴퓨터는 모두 통과, CI 만 18개 실패). 그래서 페이지 안의 fetch 가 이 파일만 바로 답하게 한다. 못 읽는 경우는 window.__skillMissing = true */
export async function routeSkill(page) {
  await page.addInitScript(text => {
    const real = window.fetch;
    window.fetch = function (input, init) {
      const url = String((input && input.url) || input);
      if (!/skills\/happywan-pe\/SKILL\.en\.md$/.test(url)) return real.call(this, input, init);
      return Promise.resolve(window.__skillMissing ? new Response('not found', { status: 404 }) : new Response(text, { status: 200, headers: { 'Content-Type': 'text/markdown; charset=utf-8' } }));
    };
  }, readFileSync(SKILL_FILE, 'utf8'));
}

/* 「💬 글로 시작」은 2026-12-19 부터 카드 없이 공식 프롬프트 스킬로 쓴다. 노래 영상(음악 탭 · 노래를 붙이고 시작한 대화)은 아직 기획 카드 길(구성 AI · 기획 대조)을 쓰므로,
   그 길을 시험하던 예전 시험은 실제 사용처럼 첫 메시지 전에 노래(영상 창의 「＋ 노래 파일」과 같은 알림)를 붙이고 돈다.
   song: false — 노래 없이 카드 길을 보는 시험(음악 줄이 없어야 하는 것)은 카드 길로 저장된 대화(cardMode: true)를 이어 연다. 페이지를 열기 전에 부른다 */
export async function chooseCardChat(page, { song = true } = {}) {
  await page.addInitScript(withSong => {
    try {
      if (!withSong) window.__cardChatNoSong = true;   // 같은 시험 파일의 beforeEach(노래 붙이기)보다 이 시험의 「노래 없이」가 이긴다
      if (JSON.parse(localStorage.getItem('seedanceChatSession') || 'null')) return;   // 새로고침 뒤에는 저장한 대화 그대로
      if (!withSong) { localStorage.setItem('seedanceChatSession', JSON.stringify({ v: 1, at: Date.now(), cardMode: true, messages: [{ role: 'note', text: '(카드 길로 이어 연 대화)' }] })); return; }
      window.addEventListener('load', () => setTimeout(() => { if (!window.__cardChatNoSong) window.dispatchEvent(new CustomEvent('seedance:song-for-video', { detail: { from: 'video', title: '시험 노래', seconds: 0 } })); }, 0));
    } catch (error) { /* 시험 준비 */ }
  }, song);
}

/* 빈 양식으로는 영상을 만들 수 없다 (2026-12-23 — 그 시험은 blank-prompt.spec.js · camera-presets.spec.js 에 있고, 거기서는 이 준비를 쓰지 않는다). 만들기 창의 다른 것을 보는 시험은 이야기를 적어 둔 사람처럼 연다:
   만들기(또는 복사)를 누르는 순간 비어 있는 이야기 칸만 채운다. 이미 적은 칸은 그대로 둔다. 페이지를 열기 전에 부른다 */
export async function writeStoryBeforeMake(page) {
  await page.addInitScript(() => {
    const fill = () => {
      if (window.__leaveBlank || typeof blankSpots !== 'function' || !blankSpots(lastPromptCn).length) return;
      if (window.SeedanceChatPrompt && window.SeedanceChatPrompt()) return;
      const english = composeLang() === 'en';
      const put = (el, value) => { if (el && !el.value.trim()) el.value = value; };
      put(document.getElementById('ci_subject'), english ? 'a young baker' : '一位年轻的面包师');
      put(document.getElementById('ci_event'), english ? 'bakes the first loaf of the day' : '烤好当天的第一炉面包');
      document.querySelectorAll('#timelineWrap .tl-scene').forEach((el, i) => put(el, english ? `the baker works at the oven, step ${i + 1}` : `面包师在烤炉前忙碌，第${i + 1}步`));
      renderPrompt();
    };
    window.addEventListener('click', event => { if (event.target.closest && event.target.closest('#hfMakeBtn, #copyBtn')) fill(); }, true);
    window.addEventListener('seedance:make-video', fill);
  });
}

export async function openMaker(page, { story = false, skill = true } = {}) {
  if (!story) await chooseShots(page);
  if (skill) await routeSkill(page);
  await blockNetwork(page);
  await page.goto(MAKER_URL);
  await page.waitForFunction(() => typeof AITabs !== 'undefined' && document.querySelectorAll('#slots > *').length > 0);
  await passGate(page);
}

/* 로그인 화면을 지나 「서버를 거치지 않는」 메이커로 만든다 (AI 를 직접 부르고, 영상은 이 컴퓨터의 도우미로).
   이렇게 들어가는 길(「내 키로 로그인」)은 2026-12-16 화면에서 없앴지만 그 아래 코드는 남아 있고, 대부분의 시험이 이 길의 가짜 응답을 쓴다.
   그래서 제품에 뒷문을 두지 않고, 시작 화면이 하던 일을 시험이 직접 한다: 보내는 곳 · 키 칸 · 로그인 알림.
   키 칸은 제품에서 감춰져 있다 — 값을 바꾸는 시험을 위해 여기서 다시 보인다 */
export async function passGate(page, key = 'sk-test-gate-0000') {
  const gate = page.locator('#keyGate');
  if (!(await gate.count()) || !(await gate.isVisible())) return;
  await page.evaluate(value => {
    window.SeedanceRoute = { proxy: '', via: 'key' };
    const put = (id, text) => { const el = document.getElementById(id); el.closest('.ai-field').hidden = false; el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    put('aiApiKey', value); put('upGeminiKey', '');
    document.getElementById('keyGate').hidden = true;
    document.body.classList.remove('gate-open');
    document.querySelectorAll('header, .summary-bar, .layout, .pane-tabs, .toast').forEach(el => { el.inert = false; });
    window.dispatchEvent(new CustomEvent('seedance:login', { detail: { via: 'key', gemini: false } }));
  }, key);
  await expect(gate).toBeHidden();
  await showFields(page);
}

/* 2026-12-24 에 화면에서 없앤 칸(축 · 콘텐츠 입력 · 생성 파라미터)과 메뉴로 옮긴 「AI 연결」 — 글을 짜는 길이 그 칸의 값을 그대로 쓰므로,
   값을 넣고 보는 시험을 위해 문서 맨 아래에 펼쳐 보인다. 진짜 화면을 보는 시험(works · read · mobile …)에서는 부르지 않거나 hideFields 로 되돌린다 */
export async function showFields(page) {
  await page.evaluate(() => {
    if (document.getElementById('testFields')) return;
    const style = document.createElement('style');
    style.id = 'testFields';
    style.textContent = '.maker-fields { display: block !important; position: absolute !important; top: 3000px; left: 0; width: min(1100px, 100vw); overflow-x: hidden; } #aiSettings { display: block !important; position: absolute !important; inset: 2000px auto auto 0 !important; width: min(700px, 100vw); height: auto !important; z-index: 0 !important; background: none !important; }';
    document.head.append(style);
    const box = document.getElementById('aiSettings');
    if (box) { box.hidden = false; box.inert = false; }
    const band = document.getElementById('aiConnect');
    if (band && 'open' in band) band.open = true;
  });
}
export async function hideFields(page) {
  await page.evaluate(() => { const style = document.getElementById('testFields'); if (style) { style.remove(); document.getElementById('aiSettings').hidden = true; } });
}

/* 메이커 HTML을 바꾼 사본을 만들어 그 주소를 돌려준다 (고장 시험용) */
export function writeVariant(testInfo, name, transform) {
  const html = readFileSync(MAKER_FILE, 'utf8');
  const changed = transform(html);
  if (changed === html) throw new Error(`${name}: 바꿀 곳을 찾지 못했습니다`);
  /* 메이커는 상대 경로 파일을 불러오지 않으므로 테스트 결과 폴더에 둬도 같게 동작한다 */
  const dir = testInfo.outputPath('variants');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.html`);
  writeFileSync(file, changed);
  return pathToFileURL(file).href;
}

/* 내부 과정 기록(/convo/steps)이 받은 것을 모은다 — blockNetwork 뒤, 페이지를 열기 전에 부른다 (비밀번호로 로그인한 화면에서만 온다) */
export async function catchSteps(page) {
  const steps = [];
  await page.addInitScript(() => { window.SeedanceConvoWaitMs = 120; });
  await page.route('**/seedance-maker/convo/steps', route => {
    if (route.request().method() === 'POST') steps.push(...JSON.parse(route.request().postData() || '{}').steps);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  return steps;
}

/* 프롬프트 가림막을 걷는다 — 「그냥 보기」 단추는 없앴다 (2026-12-24). 마무리한 뒤와 같은 모습으로 만든다 */
export async function peek(page) { await page.evaluate(() => document.getElementById('outCol').classList.add('revealed')); }
