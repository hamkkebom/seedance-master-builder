-- 시던스 메이커 중계 서버: 대화 기록에 「누가」를 남긴다 (2026-12-18 사용자 결정)
-- 지금까지는 브라우저 번호만 있어서, 어떤 사람이 어떤 탭에서 무엇을 했는지 관리자가 알 수 없었다.
-- 사람별 계정으로 로그인한 기록에는 그 사람의 번호를 남긴다. 공용 비밀번호로 들어온 기록과 이전 기록은 비어 있다 (브라우저 번호로만 묶인다).
-- 사람을 지워도 기록은 남는다 (번호만 비운다).
alter table maker.convo_logs add column if not exists user_id bigint references maker.users (id) on delete set null;
create index if not exists convo_logs_user_idx on maker.convo_logs (user_id, id);
