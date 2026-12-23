# 이 저장소에서 일하는 AI 가 지킬 것

규칙은 이 파일 하나에 둔다. 자세한 설명은 옮겨 적지 않고 있는 곳을 가리킨다.

## 무엇이 어디에 있나

| 프로그램 | 파일 | 어떻게 나가나 |
|---|---|---|
| 메이커 (화면) | `seedance-master-builder.html` — 파일 하나, 빌드 없음 | `main` 에 합치면 GitHub Pages 로 바로 |
| 팀 영상 서버 | `server/` | `main` 에 합치면 Railway 로 바로 (`server/**` 가 바뀐 때만) |
| 중계 서버 (로그인 · AI · 기록) | `supabase/functions/seedance-maker/`, 표는 `supabase/migrations/` | 따로 올린다 |
| PC 도우미 | `tools/hf-helper.mjs` — 파일 하나를 받아 쓴다 | 사용자가 새로 설치할 때 |

**합치는 것이 곧 배포다.** 합치기 · 서버 올리기 · 표 바꾸기는 사용자가 분명히 말했을 때만 한다. 크레딧이 드는 만들기도 마찬가지다.

## 같은 내용은 한 곳에만

- **로그인 통행증**: 메이커에서는 `window.SeedancePass` 만 쓴다. 모양 · 머리말(`X-Helper-Token` …)을 탭에 따로 적지 않는다.
- **영상 모델의 한도**(길이 · 글자 수 · 사진 · 참고 영상 · 참고 소리 · 고정 해상도): 메이커에서는 `window.SeedanceModels` 만 읽는다.
- 서버와 도우미는 따로 도는 프로그램이라 표가 하나씩 더 있다 — `server/src/models.mjs`, `tools/hf-helper.mjs` 의 `MODEL_SPECS`. 셋이 어긋나면 `maker-tests/specs/one-source.spec.js` 가 실패한다.
- 숫자는 만든 회사의 공식 자료에서만 가져오고 출처를 표 옆에 적는다. 찾지 못했으면 지어내지 않고 「찾지 못했다」고 적는다. 우리 서버 · 도우미가 받는 만큼이라 둔 값(Seedance 25,000자 · Kling 32,000자)은 표에 그렇게 적혀 있다 — 그대로 둔다.
- 화면의 안내 글(「45초까지」 같은 문장)은 표에서 저절로 바뀌지 않는다. 한도가 바뀌면 글도 찾아 고친다.

### 새 영상 모델

1. 표 세 곳에 한 줄씩: `window.SeedanceModels` · `server/src/models.mjs` · 도우미 `MODEL_SPECS` (안내 글은 `server/src/messages.mjs`).
2. 메이커: `VIDEO_TOOLS`(위쪽 도구 고르기) · `VIDEO_MODELS`(만들기 창 — `feature` 와 `helperVersion` 을 꼭 적는다. 빠지면 그 모델을 모르는 옛 도우미가 Seedance 로 만들어 버린다) · `CHAT_WRITERS`(글쓰기 방식과 공식 가이드).
3. 서버: `app.mjs` 의 `features` 에 그 `feature` 이름을 더한다 — 메이커가 「이 서버가 이 모델을 아는가」를 이것으로 안다. 인자가 다르면 `outputFlags` 도.
4. 도우미를 고쳤으면 `VERSION` 을 올리고 `node tools/stamp-helper.mjs`.
5. `one-source` 시험이 위 목록의 빠진 곳을 알려 준다 (안내 글과 `outputFlags` 는 못 본다). 모르는 모델은 서버 · 도우미가 거절한다 (다른 모델로 바꿔 만들지 않는다).

## 메이커를 고칠 때

- 탭은 저마다 독립된 `<script>` 다. 하나가 망가져도 나머지는 돌아야 한다 — README 「AI 컴포저 탭 구조」. 공용 표 둘은 여러 탭이 읽으므로 값과 짧은 함수만 두고, 불러올 때 화면을 만지지 않는다. 탭 안의 이름은 밖에서 보이지 않는다.
- 사용자의 뜻이 먼저다: 언제나 붙는 문장 · 말없이 고쳐 쓰기 · 저절로 고르는 프리셋을 넣지 않는다. 못 보내는 것은 말없이 빼지 않고 까닭을 알린다.
- 우리가 만든 글자 · 시간 제한을 두지 않는다. 바깥 서비스의 실제 한도만 기준이다.
- AI 에게 주는 규칙의 예시에 특정 작품 · 고객 이름을 쓰지 않는다.
- 줄바꿈: 지금 받아 둔 파일의 줄바꿈(CRLF · LF)을 그대로 지킨다. `tools/hf-helper.mjs` 는 언제나 LF 다.

## 시험과 합치기

- PC 에서는 고친 곳의 시험에 `smoke` · `isolation` · `one-source` 만 더해 돌린다. 전체는 PR 에서 한 번 돈다 — README 「메이커 테스트」.
- 서버: `server/` 안에서 `node --test "test/*.test.mjs"`. 중계 서버: `node --test "supabase/test/*.test.mjs"`.
- `main` 은 PR 로만, `check` 와 `server-check` 를 통과해야 합쳐진다. 훅과 검사를 건너뛰지 않는다.
- 시험이 실패하면 시험을 느슨하게 고치기 전에, 일부러 바꾼 약속인지부터 가린다.

## 공개 저장소다

- 비밀번호 · 키 · 통행증 · 진짜 이메일 · 팀원 이름 · 팀의 대화 내용을 코드 · 시험 · 문서 · PR 에 적지 않는다.
- 대화 기록(`maker` 스키마)은 관리자만 본다. 내용은 사용자가 그때그때 허락했을 때만 읽는다.
