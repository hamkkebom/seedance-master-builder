-- 시던스 메이커: 마스터가 사람마다 쓸 힉스필드 계정을 정할 수 있게 한다 (2026-12-17 사용자 결정)
-- maker.users.accounts 의 뜻이 바뀐다: 비어 있으면 모든 계정, 있으면 그 계정만.
-- 배정 방식을 쓰던 때의 값이 남아 있으면 갑자기 막히므로 한 번 비운다 (지금 쓰는 모습 그대로 = 모든 계정). 함수를 배포하기 전에 돌린다.
update maker.users set accounts = '{}' where cardinality(accounts) > 0;
comment on column maker.users.accounts is '쓸 힉스필드 계정의 꼬리표. 비어 있으면 모든 계정';
