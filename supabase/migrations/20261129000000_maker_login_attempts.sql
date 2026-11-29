-- 시던스 메이커 중계 서버: 로그인 시도 기록 (비밀번호 대입 막기용). IP는 해시로만 남긴다.
-- 공개 API(PostgREST)에 드러나지 않게 별도 스키마에 두고, anon·authenticated 권한을 뺀다.
create schema if not exists maker;
revoke all on schema maker from public, anon, authenticated;
create table if not exists maker.login_attempts (
  id bigint generated always as identity primary key,
  client text not null,
  ok boolean not null,
  at timestamptz not null default now()
);
alter table maker.login_attempts enable row level security;
revoke all on maker.login_attempts from public, anon, authenticated;
create index if not exists login_attempts_at_idx on maker.login_attempts (at);
