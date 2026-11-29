-- 시던스 메이커 → Higgsfield 생성 기록 (Higgsfield API에 목록 조회가 없어 우리가 남긴다). 공개 API에 드러나지 않게 maker 스키마.
create schema if not exists maker;
create table if not exists maker.generations (
  id bigint generated always as identity primary key,
  request_id text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'queued',
  prompt text not null,
  params jsonb not null default '{}'::jsonb,
  video_url text,
  expires_at timestamptz,
  error text
);
alter table maker.generations enable row level security;
revoke all on maker.generations from public, anon, authenticated;
create index if not exists generations_created_idx on maker.generations (created_at desc);
