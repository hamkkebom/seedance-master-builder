# 이 폴더의 글꼴

완성본 굽기(`/edit/*`)가 자막을 그릴 때 쓰는 글꼴이에요. 서버 이미지를 지을 때 시스템 글꼴 폴더로 복사해요 (`Dockerfile`).

| 파일 | 글꼴 | 판 | 저작권 | 라이선스 |
|---|---|---|---|---|
| `Pretendard-Regular.otf` · `-Medium` · `-SemiBold` · `-Bold` | Pretendard | 1.309 | Copyright © 2023 Kil Hyung-jin | SIL Open Font License 1.1 — https://scripts.sil.org/OFL |

- 글꼴 파일은 고치지 않고 그대로 두어요 (저작권 · 라이선스 글은 글꼴 파일 안에도 들어 있어요).
- 원본: https://github.com/orioncactus/pretendard
- 바탕체 계열(명조)은 저장소에 넣지 않고, 이미지를 지을 때 Debian 꾸러미 `fonts-nanum`(나눔명조 · 나눔고딕)을 깔아요.
- 문서가 이 밖의 글꼴(예: KoPub 바탕)을 쓰면 서버는 가까운 것으로 바꿔 굽고, 무엇을 바꿨는지 메이커에 알려 줘요.
