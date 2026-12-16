-- 시던스 메이커 중계 서버: 사람별 계정 · 힉스필드 계정 배정 · 크레딧 한도 (2026-12-16 사용자 결정)
-- 비밀번호는 원문이 아니라 소금 + PBKDF2 해시만 남긴다. 힉스필드 로그인 정보는 여기에 없다 (영상 서버의 볼륨에만 있다).
-- 공개 API(PostgREST)에 드러나지 않게 maker 스키마에 두고 권한을 뺀다.
create table if not exists maker.users (
  id bigint generated always as identity primary key,
  login text not null unique,                       -- 로그인할 때 쓰는 이름 (빈칸 없이, 영문은 소문자로)
  name text not null default '',
  pass text not null,                               -- pbkdf2-sha256$<횟수>$<소금 hex>$<해시 hex> · '' = 아직 없음 (첫 로그인 때 본인이 정한다)
  role text not null default 'trainee' check (role in ('master', 'staff', 'trainee')),   -- 마스터(사람을 관리하는 한 사람) · 관리팀 · 교육생
  active boolean not null default true,             -- false = 중지
  ver int not null default 1,                       -- 통행증 세대. 올리면 이미 내준 통행증이 모두 무효 (중지 · 비밀번호 바꿈)
  must_change boolean not null default true,        -- 다음 로그인 때 비밀번호를 정해야 한다
  temp_until timestamptz,                           -- 비밀번호를 정할 수 있는 기한 (지나면 마스터가 다시 초기화해야 한다)
  accounts text[] not null default '{}',            -- 쓸 수 있는 힉스필드 계정의 꼬리표 (이메일 sha256 앞 16자). 비었으면 아무것도 못 만든다
  daily_credits numeric check (daily_credits >= 0),       -- 하루 크레딧 한도 (null = 없음)
  monthly_credits numeric check (monthly_credits >= 0),   -- 한 달 크레딧 한도 (null = 없음)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);
-- 마스터는 한 사람뿐이다. 웹으로는 만들 수 없고 여기(데이터베이스)에서만 만든다 — server/README.md 5-2
create unique index if not exists users_one_master on maker.users (role) where role = 'master';
alter table maker.users enable row level security;
revoke all on maker.users from public, anon, authenticated;

-- 설정 한 줄: 공용 비밀번호 로그인을 켤지
create table if not exists maker.user_settings (
  id int primary key default 1 check (id = 1),
  team_login boolean not null default true
);
insert into maker.user_settings (id) values (1) on conflict (id) do nothing;
alter table maker.user_settings enable row level security;
revoke all on maker.user_settings from public, anon, authenticated;

-- 마스터가 무엇을 바꿨는지 (비밀번호는 적지 않는다)
create table if not exists maker.admin_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor bigint,                                     -- 바꾼 사람
  action text not null,
  target bigint,
  detail jsonb not null default '{}'
);
alter table maker.admin_audit enable row level security;
revoke all on maker.admin_audit from public, anon, authenticated;
