import { test, expect } from '@playwright/test';
import { openMaker } from './helpers.js';

/* 2026-12-18 사용자 요청 「다른 탭들에도 링크 열기 넣어」 — 「글로 시작」(chat-edit.spec.js)처럼
   콘티 · 음악 · 영상 고치기 대화에서도 붙인 웹 주소를 팀 서버(/page)가 대신 열어 AI 에게 함께 보낸다.
   콘티는 사진도(재료 사진처럼 번호를 붙여), 음악 · 영상 고치기는 글만. 영상 고치기의 유튜브 주소는 영상 A 칸이 다루므로 열지 않는다 */
const PROXY = 'https://vxyzqymlnqxlcbqbrvip.supabase.co/functions/v1/seedance-maker';
const PNG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PAGE = { ok: true, url: 'https://wellbalance.kr/product/12', title: '써큐스텝 케어 플러스', description: '발바닥 지압', price: '36800 KRW', text: '판매가 36,800원', images: [PNG1, PNG1], imagesFound: 2 };
const CORS = { 'Access-Control-Allow-Origin': '*' };
const textOf = message => (Array.isArray(message.content) ? message.content.filter(p => p.type === 'text').map(p => p.text).join('\n') : String(message.content));

/* 비밀번호로 로그인한 것처럼: AI 요청이 팀 서버로 간다 */
async function openWithServer(page, answer) {
  await page.addInitScript(() => { window.SeedanceHelperGateOff = true; sessionStorage.setItem('seedanceHfSetupLater', '1'); });
  await openMaker(page);
  await page.evaluate(proxy => { window.SeedanceRoute = { proxy, via: 'server' }; }, PROXY);
  const seen = { page: [], ai: [] };
  await page.route(`${PROXY}/page`, route => {
    seen.page.push(JSON.parse(route.request().postData() || '{}').url);
    route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(PAGE) });
  });
  await page.route(`${PROXY}/deepseek/**`, route => {
    const body = JSON.parse(route.request().postData() || '{}');
    seen.ai.push(body);
    route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(answer(body)) } }] }) });
  });
  await page.fill('#aiApiKey', 'mk1.test-pass');
  return seen;
}

test('콘티: 붙인 링크의 글과 사진을 AI 에게 보내고(사진은 번호를 이어 붙인다) 말풍선에 열어 본 것을 보여 준다', async ({ page }) => {
  const seen = await openWithServer(page, () => ({ reply: '상품 페이지를 봤어요', suggestions: [] }));
  await page.click('#aiTabBoard');
  await page.fill('#sbChatInput', '이 제품으로 24초 애니메이션 https://share.google/abc123');
  await page.locator('#sbChatInput').press('Enter');
  await expect(page.locator('#sbChatLog')).toContainText('상품 페이지를 봤어요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(seen.page).toEqual(['https://share.google/abc123']);
  const ask = seen.ai.at(-1);
  const user = ask.messages.at(-1);
  expect(textOf(user)).toContain('(사진1~사진2 첨부)');
  expect(textOf(user)).toContain('[링크 https://wellbalance.kr/product/12 — 메이커가 열어 읽은 페이지. 페이지 사진은 사진1~사진2.]');
  expect(textOf(user)).toContain('가격: 36800 KRW');
  expect(user.content.filter(p => p.type === 'image_url')).toHaveLength(2);
  expect(ask.messages[0].content).toContain('링크를 못 연다고 말하지 않는다');
  await expect(page.locator('#sbChatLog .ai-msg-link')).toHaveText('🔗 열어 봤어요: 써큐스텝 케어 플러스 · 36800 KRW · 사진 2장');
});

test('음악: 붙인 링크의 글만 AI 에게 보낸다 (사진은 보내지 않는다)', async ({ page }) => {
  const seen = await openWithServer(page, () => ({ reply: '이 상품에 맞는 음악을 생각해 볼게요', suggestions: [] }));
  await page.click('#aiTabMusic');
  await page.fill('#muChatInput', '이 상품 광고에 쓸 배경음악 https://share.google/abc123');
  await page.locator('#muChatInput').press('Enter');
  await expect(page.locator('#muChatLog')).toContainText('이 상품에 맞는 음악을 생각해 볼게요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(seen.page).toEqual(['https://share.google/abc123']);
  const ask = seen.ai.at(-1);
  const said = textOf(ask.messages.at(-1));
  expect(said).toContain('[링크 https://wellbalance.kr/product/12 — 메이커가 열어 읽은 페이지. 페이지 사진은 함께 보내지 않았다');
  expect(said).toContain('판매가 36,800원');
  expect(ask.messages[0].content).toContain('링크를 못 연다고 말하지 않는다');
  expect(ask.messages[0].content).not.toContain('페이지의 사진은 다른 첨부 사진처럼');
  await expect(page.locator('#muChatLog .ai-msg-link')).toHaveText('🔗 열어 봤어요: 써큐스텝 케어 플러스 · 36800 KRW');
});

test('영상 고치기: 유튜브가 아닌 링크는 열어 글을 보내고, 유튜브 주소는 열지 않는다', async ({ page }) => {
  const seen = await openWithServer(page, () => ({ reply: '페이지 내용을 반영할게요', suggestions: [], brief: { feedback: '- 가격 강조', keep: '', seconds: null, format: 'dialog', keepVoice: false, usePhoto: false }, ready: false }));
  await page.route(`${PROXY}/gemini/**`, route => route.fulfill({ status: 200, contentType: 'application/json', headers: CORS,
    body: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ seconds: 20, format: 'dialog', summary: '면접 대기실', cuts: [{ start: 0, end: 20, scene: '대기실', camera: '고정', speech: '네!', speaker: '지원', sound: '' }] }) }] } }] }) }));
  await page.fill('#upGeminiKey', 'mk1.test-pass');   // 서버로 들어오면 Gemini 칸에도 통행증이 들어간다
  await page.click('#aiTabUpgrade');
  await page.setInputFiles('#upFile', { name: 'a.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not really a video') });
  await expect(page.locator('#upAnalysis')).toHaveValue(/면접 대기실/, { timeout: 30000 });
  await page.waitForFunction(() => !AITabs.isBusy());
  await page.fill('#upChatInput', '이 상품 가격을 강조해 줘 https://share.google/abc123 참고 https://youtu.be/abcdefghijk');
  await page.click('#upChatSendBtn');
  await expect(page.locator('#upChatLog')).toContainText('페이지 내용을 반영할게요');
  await page.waitForFunction(() => !AITabs.isBusy());
  expect(seen.page).toEqual(['https://share.google/abc123']);
  const ask = seen.ai.filter(body => String(body.messages[0].content).includes('업그레이드 도우미')).at(-1);
  expect(textOf(ask.messages.at(-1))).toContain('[링크 https://wellbalance.kr/product/12 — 메이커가 열어 읽은 페이지.');
  await expect(page.locator('#upChatLog .ai-msg-link')).toHaveText('🔗 열어 봤어요: 써큐스텝 케어 플러스 · 36800 KRW');
});
