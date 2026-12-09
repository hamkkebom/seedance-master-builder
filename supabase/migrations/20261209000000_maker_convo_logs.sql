-- 시던스 메이커 중계 서버: AI 대화 기록 — 팀원이 메이커 AI와 나눈 대화와 최종 결과를 남겨 규칙·프롬프트를 고치는 데 쓴다.
-- 사람 이름은 없다 (browser_id 는 브라우저마다 메이커가 만든 무작위 번호). 사진·노래 파일은 없다 (이름·크기만).
-- 지우지 않는다 (보관 기간 없음 — 2026-12-09 사용자 결정). 관리자만 본다: 함수의 /convo/export (MAKER_ADMIN_PASSWORD) 또는 대시보드.
-- 공개 API(PostgREST)에 드러나지 않게 maker 스키마에 두고 권한을 뺀다.
create table if not exists maker.convo_logs (
  id bigint generated always as identity primary key,
  session_id text not null unique,     -- 대화 하나 (메이커가 만든 무작위 번호) — 대화가 늘면 같은 줄을 새 내용으로 바꾼다
  browser_id text not null,            -- 같은 브라우저(같은 사람)의 대화끼리 묶는 번호
  tab text not null check (tab in ('chat', 'mv', 'board', 'upgrade', 'music')),
  ctx text not null default '',        -- 노래 영상이면 곡 번호 등
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  turns int not null default 0,        -- 사용자 말 수
  bytes int not null default 0,
  data jsonb not null                  -- { messages, final, events, choices }
);
alter table maker.convo_logs enable row level security;
revoke all on maker.convo_logs from public, anon, authenticated;
create index if not exists convo_logs_started_idx on maker.convo_logs (started_at);
create index if not exists convo_logs_created_idx on maker.convo_logs (created_at);
create index if not exists convo_logs_tab_idx on maker.convo_logs (tab, id);
