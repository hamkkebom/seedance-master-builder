-- 함께봄 Ai영상 메이커: 오래 걸리는 AI 답을 잠깐 맡아 두는 곳 (2026-12-28)
-- 요청 하나는 150초에 끊긴다 → 그 전에 번호표를 주고, 답이 다 되면 여기 두었다가 메이커가 번호표로 찾아간다 (functions/seedance-maker/answers.ts).
-- 찾아간 답은 한 시간 뒤에 지운다. 맡긴 사람만 찾아갈 수 있고, 공개 API(PostgREST)에는 드러나지 않는다.
create table if not exists maker.ai_answers (
  id text primary key,                          -- 번호표 (무작위 128비트)
  owner text not null,                          -- 맡긴 사람 (u:<사용자 번호>) 또는 공용 통행증의 해시
  at timestamptz not null default now(),
  beat_at timestamptz not null default now(),   -- 아직 기다리고 있다는 표시 — 멈추면 서버가 꺼진 것이다
  status int,                                   -- AI 답의 상태 번호. 비어 있으면 아직 쓰는 중
  body text
);
alter table maker.ai_answers enable row level security;
revoke all on maker.ai_answers from public, anon, authenticated;
create index if not exists ai_answers_at_idx on maker.ai_answers (at);
