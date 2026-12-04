-- 시던스 메이커 중계 서버: 수노(음악) 만들기 기록 — 팀 전체 하루 한도를 세고, 팀이 만든 곡 목록을 보여 준다.
-- 프롬프트·가사는 남기지 않는다 (종류와 제목만). 공개 API(PostgREST)에 드러나지 않게 maker 스키마에 두고 권한을 뺀다.
create table if not exists maker.suno_jobs (
  id bigint generated always as identity primary key,
  task_id text unique,          -- 수노가 접수하면 채운다. 비어 있으면 접수 전(자리만 잡음) — 한도에는 센다
  kind text not null check (kind in ('bgm', 'song')),
  title text not null default '',
  at timestamptz not null default now()
);
alter table maker.suno_jobs enable row level security;
revoke all on maker.suno_jobs from public, anon, authenticated;
create index if not exists suno_jobs_at_idx on maker.suno_jobs (at);
