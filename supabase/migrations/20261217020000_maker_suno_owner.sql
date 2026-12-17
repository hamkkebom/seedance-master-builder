-- 시던스 메이커: 음악 목록도 자기가 만든 것만 보이게 — 누가 만들었는지 적는다 (2026-12-17 사용자 요청)
-- null = 공용 비밀번호로 만들었거나 이 칸이 생기기 전의 곡. 마스터에게만 보인다.
alter table maker.suno_jobs add column if not exists user_id bigint;
