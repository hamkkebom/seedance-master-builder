-- 함께봄 Ai영상 메이커: 내부 과정 기록 (2026-12-23 사용자 결정: 「모든 내부 과정을 넣으라」)
-- 대화 기록(convo_logs)만으로는 결과가 왜 이상했는지 알 수 없었다 → AI 에 보낸 글 · 생각 · 답, 점검, 만들기 요청과 실패, 최종 결과, 화면에 뜬 오류를 한 줄씩 남긴다.
-- 긴 글(지시문 · 대화)은 매번 똑같이 되풀이되므로 run_texts 에 한 번만 두고 번호(해시)로 가리킨다.
-- 지우지 않는다 (convo_logs 와 같다). 관리자만 본다: 함수의 /convo/steps (MAKER_ADMIN_PASSWORD) 또는 대시보드.
create table if not exists maker.run_texts (
  hash text primary key,               -- 글의 SHA-256
  body text not null,
  bytes int not null default 0,
  at timestamptz not null default now()
);
create table if not exists maker.run_steps (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),   -- 그 일이 시작된 때
  created_at timestamptz not null default now(),
  browser_id text not null,
  session_id text not null default '',     -- convo_logs.session_id. 대화 밖의 일이면 비어 있다
  user_id bigint references maker.users (id) on delete set null,
  tab text not null default '',
  kind text not null check (kind in ('ai', 'make', 'check', 'result', 'error')),
  step text not null default '',           -- 어느 단계인가 (chat.reply · chat.write …)
  version text not null default '',        -- 그때 열려 있던 메이커가 배포된 때 (UTC)
  ms int,
  ok boolean not null default true,
  dedupe text unique,                      -- 최종 결과가 여러 번 적히지 않게 (그 밖에는 비어 있다)
  bytes int not null default 0,
  data jsonb not null
);
alter table maker.run_texts enable row level security;
alter table maker.run_steps enable row level security;
revoke all on maker.run_texts, maker.run_steps from public, anon, authenticated;
create index if not exists run_steps_session_idx on maker.run_steps (session_id, id);
create index if not exists run_steps_created_idx on maker.run_steps (created_at);
create index if not exists run_steps_kind_idx on maker.run_steps (kind, step, id);
create index if not exists run_texts_at_idx on maker.run_texts (at);   -- 하루 상한을 셀 때
