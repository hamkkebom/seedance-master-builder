-- 함께봄 Ai영상 메이커: 내 작업 기록 (2026-12-24 사용자 결정: 왼쪽 열을 사람마다의 작업 기록으로 바꾼다)
-- 글 · 그림 · 음악 · 영상 탭의 작업을 사람마다 저장해, 목록에서 눌러 이어 하고 다른 컴퓨터 · 휴대폰에서도 연다.
-- 본인 것만 읽고 쓴다: 함수의 /works/... 가 사람의 통행증(mk2)에서 읽은 번호로만 찾는다 (works.ts).
-- 지우기는 목록에서 숨기는 것이다 (removed_at) — 줄은 남는다.
create table if not exists maker.works (
  id bigint generated always as identity primary key,
  user_id bigint not null references maker.users (id) on delete cascade,
  key text not null,                       -- 메이커가 만든 작업 번호 (사람마다 따로)
  tab text not null,
  title text not null default '',
  rev int not null default 1,              -- 저장할 때마다 1씩 — 두 기기에서 고친 것이 서로를 덮지 않게
  body text not null,                      -- 작업 내용(JSON 글). 사진은 work_photos 에 따로
  bytes int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  removed_at timestamptz,
  unique (user_id, key)
);
-- 작업에 붙인 사진 — 저장할 때마다 되풀이해 올리지 않게 사람마다 같은 사진은 한 번만
create table if not exists maker.work_photos (
  user_id bigint not null references maker.users (id) on delete cascade,
  hash text not null,                      -- 사진 글(data: 주소)의 SHA-256
  body text not null,
  bytes int not null default 0,
  at timestamptz not null default now(),
  primary key (user_id, hash)
);
alter table maker.works enable row level security;
alter table maker.work_photos enable row level security;
revoke all on maker.works, maker.work_photos from public, anon, authenticated;
create index if not exists works_list_idx on maker.works (user_id, updated_at desc, id desc) where removed_at is null;
create index if not exists work_photos_at_idx on maker.work_photos (at);
