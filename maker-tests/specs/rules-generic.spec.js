import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { MAKER_FILE } from './helpers.js';

/* 메이커는 범용 프로그램이다 — 탭마다 AI에게 주는 규칙의 예시에 한 사용자 작업의 이름·물건이 들어가면
   AI가 다른 기획에도 그 말을 끌어온다 (2026-12-15: 마담K·타로·할머니·연필선 예시가 규칙에 남아 있었다).
   새 규칙을 쓸 때 예시는 여러 분야로 섞어 쓴다 — 이 시험은 지난 작업에서 나온 이름이 다시 들어오는 것만 막는다 */
const BLOCKS = ['const AI_SYSTEM_CONTRACT', 'const READ_SYSTEM', 'const CHAT_SYSTEM_RULES', 'function chatSystemPrompt',
  'const MV_CRITIC_SYSTEM', 'function upChatSystem', 'const DUB_RULES', 'const WRITER_RULES', 'const AUDIT_RULES', 'const RULES = [',
  'const MU_CRITIC_SYSTEM', 'const MU_RULES', 'const MU_SLOTS',
  /* 구성 AI 계약 — 축 선택 에이전트에게 주는 규칙 묶음 (2026-12-15: 纸牌·女咨询师·茶杯·猫咪呼噜 예시가 남아 있었다) */
  'function buildAIAllowedContract', 'const NATURAL_RULE', 'const CAM_WRITING_RULE',
  /* 2026-12-15 자유 기획: 음악 탭 보기 답(코드가 넣는 것 포함)과 🎙 목소리 바꾸기 첫 줄도 본다 */
  'const MU_SONG_STARTERS', 'async function muSend', 'function buildPrompt(plan)',
  /* tool-first(2026-12-15): 도구별 기획 규칙 조각 · 공식 가이드 창 요약 · Happy Wan 뜻풀이 지시 */
  'const TOOL_RULES', 'const GUIDE_INFO', 'const GLOSS_SYSTEM',
  /* 2026-12-25: 「글로 시작」이 실제로 쓰는 규칙 — 대화 · 역할 · 다듬기 · 시간 · 마지막 확인 */
  'function chatTalkRules', 'function chatSkillAdditions', 'const CHAT_MAGI_FRAME', 'const CHAT_SKILL_CREW', 'const CHAT_SKILL_REFINE', 'const chatTimeRule', 'const CHAT_MAGI_CHECK', 'const CHAT_FINAL_CHECK', 'const CHAT_KLING_CHECK'];
const JOB_WORDS = /마담K|Madame K|내담자|타로|별 카드|가온|할머니께|할머니와|보리차|연필선|습식|쫀득|팀장님|도장」|纸牌|女咨询师|茶杯|猫咪呼噜|엄마 생신|commercial dubbing/;

test('AI 규칙 예시에 특정 작업의 이름·물건이 없다', () => {
  const html = readFileSync(MAKER_FILE, 'utf8');
  for (const head of BLOCKS) {
    const from = html.indexOf(head);
    expect(from, `${head} 를 찾지 못했다`).toBeGreaterThan(-1);
    const rest = html.slice(from + head.length);
    const end = rest.search(/\n(?:const |let |function |async function )/);
    const block = rest.slice(0, end < 0 ? undefined : end);
    const hit = block.match(JOB_WORDS);
    expect(hit ? `${head}: 「${hit[0]}」` : '').toBe('');
  }
});
