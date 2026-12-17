-- 시던스 메이커: 처음 온 사람이 이름만 넣으면 바로 가입 (2026-12-17 사용자 결정)
-- 마스터가 「사용자 관리 → 설정」에서 끌 수 있다. 이 칸이 아직 없으면 서버는 꺼진 것으로 본다.
alter table maker.user_settings add column if not exists signup boolean not null default true;
-- 마스터가 더한 사람이 아니라 스스로 가입한 사람. 마스터가 계정을 배정하기 전에 본인인지 확인하라고 표에 보여 준다
alter table maker.users add column if not exists self_signup boolean not null default false;
