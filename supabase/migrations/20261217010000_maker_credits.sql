-- 시던스 메이커: 계정 배정을 없애고 크레딧으로만 허용한다 (2026-12-17 사용자 결정)
--   한 달에 쓸 수 있는 양 = monthly_credits(매달) + extra_credits(extra_month 에 적힌 달에만). monthly_credits 가 null 이면 제한 없음
-- accounts 칸은 더 쓰지 않지만 되돌릴 때를 위해 남겨 둔다.
alter table maker.users add column if not exists extra_credits numeric not null default 0 check (extra_credits >= 0);
alter table maker.users add column if not exists extra_month text not null default '';   -- 「2026-12」 (한국 시각)
-- 크레딧을 정해 주지 않은 사람은 0 에서 시작한다
alter table maker.users alter column monthly_credits set default 0;
-- 예전에는 비워 두는 것이 기본이었다 → 아무도 모르게 「제한 없음」이 되지 않게 마스터만 빼고 0 으로. 제한 없이 쓸 사람은 마스터가 다시 비운다
-- (함수를 배포한 바로 뒤에 이 한 줄을 한 번 더 돌린다 — 그사이 예전 함수가 남긴 빈칸까지)
update maker.users set monthly_credits = 0 where role <> 'master' and monthly_credits is null;
