# 시던스 메이커 영상 서버 (Railway)

팀이 메이커에서 영상과 콘티를 만들 때 쓰는 서버예요.
이 문서는 서버를 맡아 돌리는 사람(주인)과, 나중에 코드를 고칠 사람(개발 담당자)을 위한 안내서예요.

> **지금 상태 (2026-12-03 기준) — 아직 배포 전이에요**
>
> - Railway 에는 아직 아무것도 만들지 않았어요.
> - 서버 이미지(`Dockerfile`)는 한 번도 빌드해 보지 않았어요. GitHub 의 `server-check` 가 처음으로 빌드해요.
> - Supabase 함수의 바뀐 부분은 아직 배포하지 않았어요.
> - 메이커 화면은 아직 이 서버를 몰라요. 메이커를 이 서버에 잇는 것은 다음 단계의 일이에요.
> - 서버의 Higgsfield 로그인이 며칠씩 버티는지는 실제로 켜서 지켜봐야 알 수 있어요.
>
> 확인하지 못한 것은 [10. 알려진 한계](#10-알려진-한계)에 모아 두었어요.

이 저장소는 누구나 볼 수 있어요. 그래서 이 문서에는 실제 이메일, 프로젝트 주소, 비밀 값을 적지 않아요.
예시는 `team@example.com`, `<서버 주소>`, `<프로젝트 ref>` 처럼 적어요. 고칠 때도 그렇게 해 주세요.

## 급할 때 바로 가기

| 이런 일이 생겼어요 | 볼 곳 |
|---|---|
| 메이커에 「안내 번호 S-숫자」가 떴어요 | [6. 문제 번호표](#6-문제-번호표-s-1s-8) |
| 서버의 Higgsfield 로그인이 풀렸어요 (S-4) | [5. 서버용 로그인 만들기](#5-서버용-로그인-만들기-s-4) |
| Higgsfield 계정을 하나 더 쓰고 싶어요 | [5-1. Higgsfield 계정 더하기](#5-1-higgsfield-계정-더하기) |
| 하루 한도를 늘리거나 줄이고 싶어요 | [7. 한도 바꾸기](#7-한도-바꾸기) |
| 지금 당장 멈춰야 해요 | [8. 긴급 중지](#8-긴급-중지) |
| 서버가 살아 있는지 보고 싶어요 | 브라우저 주소창에 `https://<서버 주소>/health` → `"ready":true` 면 만들 수 있어요 |

이 문서에서 쓰는 말:

- **통행증** — 메이커에 비밀번호로 로그인하면 받는 12시간짜리 표예요. `mk1.` 으로 시작하는 긴 글자예요. 12시간 동안은 비밀번호와 같으니 남에게 보여 주지 않아요.
- **볼륨** — Railway 가 서버에 붙여 주는 저장 공간이에요. 서버를 다시 켜도 지워지지 않아요.
- **서버용 로그인** — 서버만 쓰는 Higgsfield 로그인이에요. PC 가 쓰는 로그인과 따로 만들어요.
- **봉인(Seal)** — Railway 변수의 값을 다시는 볼 수 없게 잠그는 것이에요.
- **Deploy** — Railway 에서 바꾼 것을 실제 서버에 적용하는 단추예요. 누르면 서버가 잠깐 멈췄다 다시 켜져요.

---

## 1. 무엇인가

지금까지는 영상을 만들려면 각자 PC 에 「도우미」(`tools/hf-helper.mjs`)를 설치해야 했어요. 도우미가 그 PC 에서 Higgsfield 프로그램을 대신 실행해 줬어요.

이 서버는 그 일을 Railway 의 서버 한 대가 대신해요. 그래서 어느 컴퓨터에서든 메이커에 **비밀번호로 로그인만 하면** 영상과 콘티를 만들 수 있게 돼요. 설치할 것이 없어요.

- 서버는 팀의 Higgsfield 계정으로 만들어요. 계정은 4개까지 둘 수 있고, 팀 전체가 그 가운데 **하나를 골라** 함께 써요 ([5-1](#5-1-higgsfield-계정-더하기)). 하루 한도도 팀 전체가 함께 써요.
- PC 도우미는 없어지지 않아요. 「내 키로 로그인」하는 사람, 다른 Higgsfield 계정을 쓰는 사람, 서버가 멈췄을 때를 위해 그대로 둬요. 서버는 도우미 파일을 건드리지 않아요.
- 메이커가 보기에 서버는 도우미와 같은 말을 써요 (같은 주소 이름, 같은 답 모양). 그래서 나중에 메이커를 고칠 것이 적어요.

이번 단계에 **들어 있지 않은 것**:

- Railway 에 실제로 서버 만들기
- 메이커 화면 바꾸기 (메이커는 아직 이 서버를 몰라요)
- Supabase 함수 배포하기
- 「대사 교체」 기능

## 2. 구조 한 장 요약

```
 메이커 (브라우저)
   │  ① 비밀번호로 로그인 ───────────────▶  Supabase 함수 (seedance-maker)
   │  ◀── 통행증 (12시간짜리) ────────────
   │
   │  ② 영상 · 콘티 요청 + 통행증
   ▼
 영상 서버 (Railway · 이 폴더)  ── ③ "이 통행증 진짜인가요?" ──▶  Supabase 함수의 /session
   │
   │  ④ Higgsfield 프로그램(1.1.20)을 실행
   ▼
 Higgsfield (팀 결제 계정 하나)
```

지키는 원칙:

- **비밀번호는 Railway 에 없어요.** 서버는 통행증이 진짜인지 Supabase 함수에 물어볼 뿐이에요. 그래서 Railway 변수에 비밀번호나 AI 키를 넣지 않아요.
- **Higgsfield 로그인은 볼륨 안의 파일 하나예요.** 처음에 「서버용 로그인」 값을 한 번 넣어 주면 서버가 볼륨에 옮겨 적어요. 그 뒤로는 Higgsfield 프로그램이 그 파일을 스스로 새로 고쳐요.
- **하루 한도는 팀 전체가 함께 써요.** 한국 시간 0시에 다시 0부터 세요.
- **모르면 멈춰요.** 볼륨이 없거나, 오늘 몇 개 만들었는지 읽지 못하거나, 로그인이 확실하지 않으면 아무것도 만들지 않고 안내 문장만 돌려줘요.
- **사진과 프롬프트를 남기지 않아요.** 참조 사진은 서버를 잠깐 거쳐 Higgsfield 로 올라가고, 요청이 끝나면 지워요. 프롬프트는 로그에 적지 않아요.

볼륨(`/data`)에 있는 것:

| 파일 | 내용 |
|---|---|
| `hf/credentials.json` | 서버의 Higgsfield 로그인이에요. **열어 보지도, 복사하지도, 화면에 띄우지도 않아요.** |
| `hf/credentials.prev.json` | 새 로그인으로 바꾸기 바로 전의 로그인이에요 (흔적일 뿐, 되돌리는 데 쓰지 않아요) |
| `hf/seed-history.json` | 이미 쓴 「서버용 로그인」 값의 지문 목록이에요. 같은 값을 두 번 쓰지 않으려고 둬요 |
| `hf/candidate/` | 새로 넣은 「서버용 로그인」 값을 제자리에 끼우기 전에 먼저 확인하는 옆 자리예요. 확인이 끝나면 비워요. **`credentials.json` 은 열지 않아요** |
| `hf/candidate/seed-id` | 지금 확인하는 값의 지문이에요. 확인하다 서버가 다시 켜지면 이것을 보고 그 확인을 이어서 해요 (값을 다시 넣지 않아도 돼요) |
| `hf/credentials.json.lock` 등 | Higgsfield 프로그램이 스스로 만드는 파일이에요. 지우지 않아요 |
| `state.json`, `state.json.bak` | 오늘 만든 수와, 이 서버로 만든 작업 번호예요 |

이 폴더와 관련 파일:

| 자리 | 내용 |
|---|---|
| `Dockerfile`, `.dockerignore` | 서버 이미지를 만드는 법이에요. Higgsfield 프로그램 1.1.20 을 지문(sha256)까지 확인해서 넣어요 |
| `src/` | 서버 코드예요. Node 기본 기능만 쓰고, 설치하는 패키지가 없어요 |
| `test/` | 시험이에요. 가짜 Higgsfield 프로그램으로 돌려서 진짜 계정을 건드리지 않아요 |
| `scripts/` | 「서버용 로그인 만들기」 도구예요 (Windows) |
| 저장소의 `supabase/` | 통행증을 확인해 주는 Supabase 함수와 그 설정이에요 |
| 저장소의 `.github/workflows/server-check.yml` | 푸시할 때마다 시험하고, 이미지를 빌드해서 켜 봐요 |

## 3. Railway 설정 체크리스트

화면 이름은 2026년 12월의 Railway 문서를 따랐어요. 그 뒤로 바뀌었을 수 있어요.
**이 체크리스트대로 실제로 만들어 본 적은 아직 없어요.** 처음 만들 때 다른 점이 보이면 이 문서를 고쳐 주세요.

### 3-1. 시작하기 전에

- [ ] Railway 요금제가 **Hobby 이상**이에요. (무료 요금제는 서버가 스스로 잠들고, 메모리가 0.5GB 이고, 지역을 고를 수 없어요. 이 서버에는 맞지 않아요.)
- [ ] 저장소의 `main` 에 `server/` 폴더가 들어 있고, GitHub 의 `server-check` 가 초록이에요.
- [ ] Supabase 함수를 먼저 배포했고, [4-1](#4-1-supabase-함수)의 확인(`/session` 에서 `{"ok":false,"reason":"invalid"}`)까지 봤어요. **Railway 서버를 처음 켜기 전에** 함수가 새 판이어야 해요 ([4. 배포 순서](#4-배포-순서)).
- [ ] 정해 둔 것: 팀 Higgsfield 결제 계정의 이메일 / (작업공간이 여러 개면) 쓸 작업공간 / 하루 한도.

### 3-2. 만드는 순서

1. **새 프로젝트**를 만들어요. 기존 `saju-ads` 프로젝트는 열지도 고치지도 않아요.
2. 그 안에 **Empty Service**(빈 서비스)를 하나 만들어요. 저장소는 아직 연결하지 않아요.
   (저장소를 먼저 연결하면 아래 Root Directory 를 넣기 전에 Railway 가 저장소 맨 위를 빌드해 버려요. 그렇게 됐다면 그 배포는 지우고 계속하면 돼요. 비밀 값이 없으니 위험하지는 않아요.)
3. 서비스의 **Settings** 에서 아래를 맞춰요.

   | 항목 | 값 | 왜 |
   |---|---|---|
   | Root Directory | `/server` | 이 폴더만 가져가서 `Dockerfile` 로 빌드해요 |
   | Watch Paths | `/server/**` | 메이커만 고친 푸시로는 서버가 다시 켜지지 않아요 (저장소 맨 위에서부터 적어요) |
   | Healthcheck Path | `/health` | 새 배포가 여기에 답해야 Railway 가 「켜졌다」고 봐요. 볼륨은 한 번에 한 서버에만 붙어서, 그때 옛 서버는 이미 꺼져 있어요 (새것과 옛것이 함께 돌지 않아요) |
   | Region | Southeast Asia (Singapore) | 한국에서 가장 가까워요. 나중에 바꾸면 볼륨이 옮겨지면서 멈춰요 |
   | Start Command | **비워 둬요** | 넣으면 이미지에 정해 둔 시작 방식이 무시돼요 |
   | Serverless (잠자기) | 꺼 둬요 | 잠들면 첫 요청이 실패해요 |
   | Replicas (복제본) | 1 | 볼륨이 있는 서비스는 하나만 돌 수 있어요. 한도도 한 곳에서 세야 해요 |
   | Restart Policy | 그대로 (On Failure) | 서버가 오류로 꺼지면(0 이 아닌 종료 코드) Railway 가 다시 켜요. 기본은 **10번까지**이고, 그 뒤로는 꺼진 채로 있어요. 횟수는 이 칸에서 늘릴 수 있어요 |
   | Builder | 그대로 | `Dockerfile` 을 스스로 찾아요 (빌드 로그에 `Using detected Dockerfile!`) |

4. **볼륨**을 만들어 이 서비스에 붙여요. Mount path 는 `/data` 예요. (프로젝트 화면의 빈 곳을 오른쪽 클릭하거나 명령 팔레트에서 만들어요.)
5. **Variables** 에 변수를 넣어요 ([3-3](#3-3-변수-표)). `HIGGSFIELD_CREDENTIALS_JSON` 은 아직 넣지 않아요. [9. 첫 배포 점검 순서](#9-첫-배포-점검-순서)의 4단계에서 넣어요.
6. Project Settings → Environments 에서 **PR Environments 가 꺼져 있는지** 봐요. (공개 저장소라서, PR 마다 서버가 하나씩 생기면 안 돼요.)
7. Workspace → Usage → Set Usage Limits 에서 **이메일 알림(Custom email alert)** 만 걸어요.
   **Hard limit 은 걸지 않아요.** 닿는 순간 같은 작업공간의 모든 프로젝트(`saju-ads` 포함)가 꺼져요.
8. 서비스 Settings → Source 에서 **GitHub 저장소를 연결**하고 브랜치를 `main` 으로 해요.
   Railway 의 GitHub 앱이 이 저장소를 볼 수 있어야 해요. 조직 저장소라서 조직 관리자의 승인이 필요할 수 있어요.
   그리고 프로젝트 멤버 가운데 적어도 한 사람의 Railway 계정에 GitHub 계정이 연결돼 있고, 그 GitHub 계정이 이 저장소에 쓰기 권한(contributor 이상)이 있어야 `main` 에 들어간 커밋이 스스로 배포돼요.
9. 화면 위쪽에 뜨는 바뀐 것 띠에서 **Deploy** 를 눌러요.
10. 배포가 성공하면 Settings → Networking → **Generate Domain** 으로 공개 주소를 만들어요. 이 주소가 이 문서의 `<서버 주소>` 예요.

하지 않는 것:

- `railway up` 으로 PC 폴더를 직접 올리지 않아요. 이 폴더에는 저장소에 없는 영상과 작업 파일이 있어요. 언제나 GitHub 를 거쳐요.
- `railway.json` · `railway.toml` 을 만들지 않아요. 새 서비스는 이 방식을 쓸 수 없고, 2027년 1월부터는 아예 읽지 않는다고 Railway 문서에 적혀 있어요.
- 볼륨 백업 일정은 걸지 않아도 돼요. 백업에서 되돌린 로그인 파일은 이미 지난 값이라 쓸 수 없어요 ([10](#10-알려진-한계) 참고).
- **TCP Proxy 를 만들지 않아요.** 이 서비스는 공개 주소(Generate Domain) 하나로만 받아요. 그리고 이 환경(Environment)에는 이 서비스 하나만 둬요. 서버는 Railway 가 붙여 주는 `X-Real-IP`(접속한 곳의 주소)로 통행증 확인 횟수를 묶는데, 다른 길로 들어오면 이 값을 손님이 마음대로 넣을 수 있어요.

「Wait for CI」는 고르기 나름이에요. 켜면 그 커밋의 GitHub 검사가 **전부** 끝나고 통과해야 배포돼요. 메이커 검사(`maker-check`)가 실패해도 서버 배포가 건너뛰어져요. 꺼 두면 검사와 상관없이 배포돼요. 어느 쪽이든 `main` 에는 `server-check` 가 초록인 PR 만 합쳐 주세요.

### 3-3. 변수 표

**꼭 넣는 것**

| 이름 | 값 | 봉인 | 설명 |
|---|---|---|---|
| `SEEDANCE_HF_ACCOUNT` | 팀 Higgsfield 결제 계정의 이메일 (예: `team@example.com`) | 아니요 | 서버는 이 계정의 로그인만 받아요. 없으면 S-3, 로그인한 계정과 다르면 S-5 예요. **로그인 값보다 먼저, 정확히** 넣어요 |
| `HIGGSFIELD_CREDENTIALS_JSON` | 「서버용 로그인 만들기」가 클립보드에 담아 준 값 | **예 (Seal)** | 한 번만 쓰이는 값이에요. [5](#5-서버용-로그인-만들기-s-4)를 따라 넣어요. Raw Editor 로 넣지 않아요 |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `200` | 아니요 | 다시 배포할 때, 접수하고 있던 요청이 끝나기를 기다리는 시간(초)이에요. 안 넣으면 Railway 가 기다리지 않고 바로 꺼요. Settings 의 칸이 아니라 **변수로** 넣어요 (서버도 이 값을 읽어요). Settings 에 같은 뜻의 칸(Draining Seconds)이 보여도 **비워 두고** 이 변수만 써요. 서버는 칸의 값을 읽지 못해서, 둘이 다르면 서버가 잘못 셈해요 |

**필요할 때만 넣는 것**

| 이름 | 기본값 | 설명 |
|---|---|---|
| `SEEDANCE_HF_WORKSPACE` | 없음 | 쓸 작업공간의 이름이나 id 예요. 그 계정에 작업공간이 여러 개면 꼭 넣어야 해요 (S-6) |
| `SEEDANCE_HF_DAILY_LIMIT` | `30` | 하루에 만들 수 있는 영상 수 (팀 전체) |
| `SEEDANCE_HF_DAILY_SECONDS` | `600` | 하루에 만들 수 있는 영상 길이의 합 (초) |
| `SEEDANCE_HF_DAILY_BOARDS` | `40` | 하루에 만들 수 있는 콘티 수 |
| `SEEDANCE_HF_DAILY_CREDITS` | 꺼짐 | 하루 크레딧 예산이에요 ([7](#7-한도-바꾸기)) |
| `SEEDANCE_HF_MAX_JOB_CREDITS` | 꺼짐 | 한 번에 쓸 수 있는 크레딧이에요 ([7](#7-한도-바꾸기)) |
| `SEEDANCE_PAUSED` | 없음 | `1` 이면 만들기를 멈춰요 ([8](#8-긴급-중지)). `1` 과 `0` 만 받아요 |
| `SEEDANCE_ALLOWED_ORIGINS` | `https://hamkkebom.github.io` | 메이커가 열리는 주소예요. 메이커 주소가 바뀌었을 때만 넣어요. 여러 개는 쉼표로 이어요. 끝에 `/` 나 경로를 붙이면 S-3 이에요 |
| `SEEDANCE_CREATE_CONCURRENCY` | `2` | 동시에 접수하는 만들기 수예요 (1~4) |
| `SEEDANCE_HF_ACCOUNT_2` · `HIGGSFIELD_CREDENTIALS_JSON_2` · `SEEDANCE_HF_WORKSPACE_2` (`_3` · `_4` 도) | 없음 | 2~4번 Higgsfield 계정이에요. 넣는 법과 규칙은 [5-1](#5-1-higgsfield-계정-더하기)에 있어요. `HIGGSFIELD_CREDENTIALS_JSON_n` 은 1번처럼 **봉인(Seal)** 해요 |

**넣지 않는 것**

| 이름 | 왜 |
|---|---|
| `PORT` | Railway 가 넣어 줘요 |
| `RAILWAY_VOLUME_MOUNT_PATH` | 볼륨을 붙이면 Railway 가 넣어 줘요. 직접 넣으면 볼륨이 없어도 있는 것처럼 보여서 위험해요 |
| `SEEDANCE_ALLOW_EPHEMERAL` | 시험 전용이에요. 넣으면 볼륨 없이도 돌아서, 다시 켤 때마다 로그인과 한도가 사라져요 |
| `SEEDANCE_DATA_DIR` | 기본값(볼륨 자리)이면 돼요. 볼륨 밖을 가리키면 S-1 이에요 |
| `SEEDANCE_HF_CLI`, `SEEDANCE_HF_CLI_VERSION` | 이미지에 이미 들어 있어요. `SEEDANCE_HF_CLI` 가 없는 자리를 가리키면 S-7 이에요. 있는 파일이라도 Higgsfield 가 아닌 다른 프로그램이면 S-7 이 뜨지 않을 수 있어요. 그때는 로그에 `program is not higgsfield` 경고가 남고 `/diag` 의 `cli.version` 이 비어 있어요. `SEEDANCE_HF_CLI_VERSION` 을 잘못 넣으면 로그에 `program version differs` 경고가 남아요. (변수가 없으면 서버는 PATH 에서 `higgsfield` 라는 이름만 찾아요. `hf` 는 다른 프로그램도 쓰는 이름이라 찾지 않아요) |
| `SEEDANCE_FFMPEG` | 이미지에 이미 들어 있어요 (`/usr/bin/ffmpeg`). 앞 편 영상 이어 받기(`prev`)에만 써요. 틀린 자리를 가리키면 로그에 `ffmpeg not usable` 경고가 남고, 서버는 그대로 켜지지만 `prev` 를 준 요청만 받지 않아요 |
| `MAKER_AUTH_URL` | 코드에 기본값이 있어요. Supabase 프로젝트를 옮겼을 때만 넣어요 |
| `MAKER_PASSWORD`, `DEEPSEEK_API_KEY`, 그 밖의 비밀번호와 키 | Railway 에는 넣지 않아요. Supabase 에만 있어요 |

값이 틀리면 서버는 조용히 기본값으로 바꾸지 않아요. 틀린 변수가 하나라도 있으면 S-3 으로 전부 멈춰요.

### 3-4. 바꿀 때 알아 둘 것

- 변수를 고쳐도 바로 적용되지 않아요. 화면 위쪽의 **Deploy** 를 눌러야 적용돼요.
- Deploy 를 누르면 서버가 **잠깐 멈춰요**. 하던 일이 없으면 1~2분쯤으로 예상해요. 접수하고 있던 요청이 있으면 그것이 끝나기를 최대 190초 더 기다리고 나서 새 서버가 켜져요 (아래). 볼륨이 있는 서버는 새것과 옛것이 함께 돌 수 없어서 그래요. **아무도 영상을 만들고 있지 않을 때** 눌러 주세요.
- 꺼질 때 서버는 접수하고 있던 요청이 끝나기를 최대 190초 기다려요 (`RAILWAY_DEPLOYMENT_DRAINING_SECONDS` 200 에서 10초를 뺀 값). 기다리는 동안 서버는 **새 연결을 받지 않아요.** 그동안 새로 누른 사람은 연결 오류를 봐요. 그 요청은 접수되지 않아서 크레딧도 쓰이지 않아요. 새 서버가 켜진 뒤(`/health` 에 `"ready":true`) 다시 누르면 돼요. (신호를 받기 전에 이미 들어와 줄을 서 있던 요청은 "서버를 새로 켜는 중이에요" 안내를 받아요. 그것도 접수되지 않은 것이에요.)
- Railway 는 배포할 때만 `/health` 를 봐요. 그 뒤로는 로그인이 풀려도 Railway 화면은 초록(Active)이에요. 바깥 감시 도구를 쓴다면 `/health` 답 안에 `"ready":true` 글자가 있는지를 보게 해 주세요. 응답 코드는 언제나 200 이라서 그것만 보면 소용없어요.

## 4. 배포 순서

**Supabase 함수가 먼저, Railway 가 나중이에요.**

서버는 통행증이 진짜인지 Supabase 함수의 `/session` 에 물어봐요. 함수가 옛 판이면 그 주소가 없어서, 서버는 모든 요청에 "로그인 확인이 잠시 안 되고 있어요"라고만 답해요. (이때 크레딧은 쓰이지 않아요.)

### 4-1. Supabase 함수

바뀐 것 (`supabase/functions/seedance-maker/index.ts`):

1. `GET /session` 이 생겼어요. 통행증이 진짜인지 답해 줘요.
2. 비밀 값(`MAKER_PASSWORD` · `DEEPSEEK_API_KEY`)이 비어 있으면 어떤 통행증도 받지 않아요.

메이커 로그인과 AI 중계는 그대로예요.

배포하는 법:

- Supabase CLI 로: 저장소 맨 위에서 `supabase functions deploy seedance-maker --project-ref <프로젝트 ref> --no-verify-jwt`.
  `--no-verify-jwt` 가 JWT 확인을 꺼요. `supabase/config.toml` 의 `verify_jwt = false` 와 같은 뜻이에요. 둘 다 두면 하나를 빠뜨려도 꺼진 채로 있어요.
- 대시보드나 다른 도구로 배포하면 `config.toml` 을 읽지 않아요. 그 도구에서 **JWT 확인(Verify JWT)을 끄고** 배포해야 해요.
  AI 도구(Supabase MCP 의 함수 배포)로 배포할 때도 같아요. `verify_jwt` 를 **`false` 로 직접** 넘겨야 해요.
- Supabase 의 GitHub 연동에서 「Deploy to production」을 켜 두었다면, `main` 에 합치는 순간 `config.toml` 에 적힌 함수가 스스로 다시 배포돼요. 그때도 아래 확인을 해요.

> **Verify JWT 가 켜지면** 함수 코드가 돌기도 전에 Supabase 가 요청을 막아요.
> 팀 전체가 메이커 로그인도, AI 호출도, 영상 만들기도 못 하게 돼요. 배포한 뒤 아래 확인을 꼭 해 주세요.

배포한 뒤 확인 (브라우저 주소창에 넣어 봐요. 비밀 값이 필요 없어요):

| 주소 | 정상일 때 보이는 것 |
|---|---|
| `https://<프로젝트 ref>.supabase.co/functions/v1/seedance-maker/health` | `{"ok":true,"configured":true,…}` |
| `https://<프로젝트 ref>.supabase.co/functions/v1/seedance-maker/session` | `{"ok":false,"reason":"invalid"}` |

다르게 보이면:

| 보이는 것 | 뜻 | 할 일 |
|---|---|---|
| `/session` 에서 `{"error":"없는 경로입니다."}` | 아직 옛 판이에요 | 배포가 안 됐어요. 다시 배포해요 |
| `{"ok":false,"reason":"not_configured"}` 또는 `"configured":false` | Supabase 의 비밀 값이 비어 있어요 | 대시보드 → Edge Functions → Secrets 에 `MAKER_PASSWORD` · `DEEPSEEK_API_KEY` 를 넣어요 |
| 다른 모양의 401 (예: `Missing authorization header`, `Invalid JWT`) | **Verify JWT 가 켜졌어요** | 바로 끄고 다시 배포해요 |

마지막으로 메이커를 시크릿 창으로 열어 **비밀번호로 로그인**해 봐요. 로그인이 되면 끝이에요.

### 4-2. Railway

[3. Railway 설정 체크리스트](#3-railway-설정-체크리스트)대로 만들고, [9. 첫 배포 점검 순서](#9-첫-배포-점검-순서)를 따라가요.

### 4-3. 그 뒤로 코드를 고쳤을 때

- `main` 에 `server/` 가 바뀐 커밋이 들어가면 Railway 가 스스로 다시 빌드해서 배포해요. 빌드가 실패하면 새 배포로 바뀌지 않아요.
- 빌드는 되는데 켜지지 않는 배포(`/health` 에 답하지 못함)는 조심해요. 볼륨을 넘겨주느라 옛 서버를 이미 꺼 둔 뒤라서, 서비스가 멈춘 채로 남을 수 있어요. 그러면 바로 아래처럼 되돌리거나, 고친 커밋을 넣어요.
- 되돌리기는 **GitHub 에서 되돌리는 커밋(Revert)을 `main` 에 넣는 것**을 먼저 써요. 지금 변수는 그대로 두고 코드만 예전으로 돌아가요.
- 급하면 Railway → Deployments → 예전 배포의 메뉴(⋮) → **Rollback** 도 돼요. 다만 Rollback 은 그 배포 때의 이미지**와 변수**를 함께 되돌려요. 그 뒤에 바꾼 변수(예: `SEEDANCE_PAUSED=1`, 바꾼 한도)가 그때 값으로 돌아가요.
  Rollback 한 뒤에는 Variables 를 다시 보고, 다르면 고쳐서 Deploy 하고, `/health` 를 봐요.
- 볼륨(로그인 · 오늘 만든 수)은 어느 쪽으로도 되돌아가지 않아요.
- Supabase 함수를 고쳤으면 4-1 의 확인을 다시 해요.

## 5. 서버용 로그인 만들기 (S-4)

**언제 하나요**

- 서버를 처음 켤 때
- 메이커에 "서버의 Higgsfield 로그인이 풀렸어요 … (안내 번호 S-4)" 가 뜰 때

**무엇을 하는 도구인가요**

서버만 쓰는 Higgsfield 로그인을 새로 하나 만들어서 클립보드에 담아 줘요. PC 가 평소 쓰는 로그인은 읽지도 바꾸지도 않아요.
따로 만드는 까닭: 로그인 하나를 PC 와 서버가 같이 쓰면, 한쪽이 로그인을 새로 고치는 순간 다른 쪽이 풀려요.

**준비**

- Windows PC. 메이커 도우미를 설치한 PC 면 돼요 (Higgsfield 프로그램 1.1.20 이 들어 있어요).
- `server/scripts/` 의 두 파일 `make-server-login.cmd`, `make-server-login.ps1` 을 **같은 폴더**에 둬요.
- Railway 화면을 미리 열어 둬요 (영상 서버 서비스 → Variables).
- 아무도 영상을 만들고 있지 않은 때를 골라요. Deploy 할 때 서버가 잠깐 멈춰요.
- Railway 의 `SEEDANCE_HF_ACCOUNT` 에 로그인할 계정의 이메일이 정확히 들어 있는지 먼저 봐요.

**순서**

1. `make-server-login.cmd` 를 더블클릭해요. (Windows 가 "PC 보호" 창을 띄우면 「추가 정보」 → 「실행」.)
2. 브라우저가 열리면 **팀 결제 계정**으로 로그인하고 검은 창으로 돌아와요.
3. 창에 "클립보드에 담았어요" 가 나오면 Railway → Variables → `HIGGSFIELD_CREDENTIALS_JSON` 의 값 칸에 **Ctrl+V** 로 붙여 넣고 저장해요.
   - 변수가 없으면 New Variable 로 만들어요. **Raw Editor 는 쓰지 않아요.**
   - 이미 봉인된 변수는 값이 보이지 않아요. 그 변수의 메뉴(⋮) → Edit 로 새 값을 붙여 넣어요.
4. 처음이라면 그 변수의 메뉴(⋮)에서 **Seal** 을 눌러요. 봉인하면 다시는 값을 볼 수 없어요. 그게 목적이에요.
5. 화면 위쪽의 **Deploy** 를 눌러요.
6. 검은 창으로 돌아와 **Enter** 를 눌러요. 도구가 클립보드를 비우고 임시 파일을 지워요.
7. 1~2분 뒤 주소창에 `https://<서버 주소>/health` 를 열어 `"ready":true` 가 보이는지 확인해요.
8. 이 PC 의 메이커(도우미)가 전처럼 되는지 한 번 확인해요.

**꼭 지킬 것**

- **PC 의 평소 로그인 파일을 복사해 넣지 않아요.** 반드시 이 도구로 새로 만들어요.
- **한 번 쓴 값은 다시 쓸 수 없어요.** 서버는 이미 쓴 값을 기억하고 다시 쓰지 않아요. 로그인 파일이 사라졌어도 마찬가지예요. S-4 가 뜨면 매번 새로 만들어요.
- **다른 계정으로 로그인한 값은 거절돼요.** 거절된 값은 나중에 `SEEDANCE_HF_ACCOUNT` 를 고쳐도 다시 쓰이지 않아요. 새로 만들어야 해요.
- 값은 **Railway 한 곳에만** 붙여 넣어요. 채팅 · 메모장 · 메일 · AI 도구 창에 붙이지 않아요. 이 값이 있으면 누구나 팀 Higgsfield 계정으로 크레딧을 쓸 수 있어요.
- Higgsfield 프로그램에서 **로그아웃(`auth logout`)을 하지 않아요.** 그 자리의 로그인 파일이 지워져요.
- 창을 중간에 닫지 않아요. 닫았다면 아무 글자나 복사(Ctrl+C)해서 클립보드를 덮어쓰고, 도구를 다시 실행해요 (남은 임시 파일을 치워요).
- 클립보드 기록(윈도우 키 + V)을 쓰고 있다면, 끝난 뒤 긴 영문 값이 남아 있지 않은지 한 번 봐요.
- 붙은 것을 확인하고 하루쯤 지나면 이 값은 쓸모가 없어져요 (서버가 로그인을 한 번 새로 고친 뒤예요). 다음에 Deploy 할 일이 있을 때 `HIGGSFIELD_CREDENTIALS_JSON` 변수를 지워 두면 더 좋아요. 그대로 둬도 다시 쓰이지는 않아요.

**도구가 멈출 때**

| 창에 나온 말 | 할 일 |
|---|---|
| "Higgsfield 프로그램을 찾지 못했어요" | 메이커 도우미를 설치한 PC 에서 실행해요 |
| "찾은 프로그램은 Higgsfield 프로그램이 아니에요" | 이름만 같은 다른 프로그램을 찾은 거예요 (도구는 판 번호를 물었을 때 `higgsfield 1.1.20 …` 처럼 답하는 프로그램만 받아요). 메이커 도우미를 설치한 PC 에서 실행해요 |
| "… 1.1.20 판이 아니에요" | 서버와 같은 판이어야 해요. 개발 담당자가 그 PC 에서 `npm install -g @higgsfield/cli@1.1.20 --allow-scripts=@higgsfield/cli` 로 맞춰요 |
| "로그인이 끝나지 않았어요" | 브라우저에서 로그인을 끝까지 한 뒤 다시 실행해요 |
| "… 서버가 읽을 수 있는 모양이 아니에요" | 창을 캡처해서 개발 담당자에게 보내요 (로그인 값은 창에 나오지 않아요) |
| "같은 폴더의 make-server-login.cmd 를 더블클릭해서 …" | `.ps1` 을 직접 실행하지 말고 `.cmd` 로 실행해요 |

**넣었는데도 S-4 라면** — Railway 로그에서 아래 말을 찾아요 (로그 검색창에 큰따옴표로 감싸서 넣어요. 예: `"seed applied"`).

| 로그에 나온 말 | 뜻 | 할 일 |
|---|---|---|
| `seed applied` → `login ready` | 새 로그인이 들어갔어요 | 없어요 |
| `existing login kept` | 이 값은 전에 이미 본 값이라 다시 쓰지 않았어요. 줄에 함께 적힌 `seed` 를 봐요: `applied` 면 이미 쓴 값이라 다시 배포할 때마다 보이는 정상 줄이고, `rejected_auth` · `rejected_account` 면 전에 거절된 값이에요 | `applied` 인데 로그인이 풀린 상태이거나, `rejected_…` 이면 새로 만들어요 |
| `seed waiting (workspace)` | 새 로그인의 계정에 작업공간이 여러 개라 아직 끼우지 못했어요 (지금 로그인은 그대로 써요) | `/diag` 의 `workspaces` 를 보고 `SEEDANCE_HF_WORKSPACE` 를 넣고 Deploy 해요. 목록이 낯설면 다른 계정으로 만든 값이에요 — 맞는 계정으로 새로 만들어요 |
| `seed rejected (login refused)` | Higgsfield 가 이 값을 받지 않았어요 | 새로 만들어요 |
| `seed rejected (other account)` | `SEEDANCE_HF_ACCOUNT` 와 다른 계정으로 로그인한 값이에요 | 이메일을 확인하고, 맞는 계정으로 새로 만들어요 |
| `seed unreadable: existing login kept` | 붙여 넣은 값이 깨졌어요 (일부만 붙었거나 다른 것이 붙었어요) | 새로 만들어 다시 붙여요 |
| `seed check failed` | 연결 문제 등으로 아직 가리지 못했어요. 서버가 1분 · 2분 · 5분 · 10분 간격으로 다시 봐요 (Higgsfield 가 "로그인 안 됨"이라고만 하면 잇달아 세 번째에 `seed rejected (login refused)` 가 돼요) | 기다려요 |
| 위의 줄이 하나도 없음 | 서버가 새 값을 받지 못했어요. Deploy 를 누르지 않았거나 변수 이름이 달라요 (서버가 다른 S-번호 문제로 멈춰 있지 않다면, 값을 받았을 때 위의 줄 가운데 하나가 꼭 남아요) | 변수 이름과 Deploy 를 확인해요. `/health` 에 다른 문제가 있으면 그것부터 고쳐요 |

2~4번 계정의 줄에는 `slot` 칸에 `slot-2` 처럼 계정 번호가 붙어요 (1번 계정의 줄에는 없어요). 계정이 둘 이상일 때 나오는 줄 (1번 계정에도 나와요):

| 로그에 나온 말 | 뜻 | 할 일 |
|---|---|---|
| `seed in two variables: not used` | 같은 값을 두 번호의 변수에 넣었어요. 어느 쪽에도 쓰지 않았어요 (로그인 하나를 두 자리가 함께 쓰면 서로 풀려요) | 잘못 넣은 쪽 변수를 지우고, 그 번호는 새로 만들어 넣어요 |
| `seed already used by another account: not used` | 다른 번호가 이미 쓴 값이에요. `other` 가 그 번호예요 (`hf-3` 처럼 폴더 이름이면 설정에서 뺀 번호예요) | 그 번호로 새로 만들어 넣어요 |
| `seed not used: other seed history unreadable` | `other` 번호의 씨앗 기록을 읽지 못해서, 이 값을 그 번호가 썼는지 몰라 쓰지 않았어요. 이 번호는 쓰던 로그인 그대로 돌아요 | 개발 담당자에게 (그 번호 폴더의 `seed-history.json`, S-2 와 같은 방법으로 봐요) |

### 5-1. Higgsfield 계정 더하기

**무엇이 되나요**

- 서버에 Higgsfield 계정을 **4개까지** 둘 수 있어요. 1번은 처음부터 쓰던 계정(`SEEDANCE_HF_ACCOUNT`)이고, 2~4번은 변수 이름 끝에 `_2` · `_3` · `_4` 를 붙여 더해요.
- 메이커에서 그 가운데 하나를 골라요. 고른 계정은 **팀 전체에 하나**예요. 누가 바꾸면 모두의 다음 만들기가 그 계정으로 가요. 다시 배포해도 그대로예요 (볼륨의 `state.json` 에 적혀요).
- **하루 한도는 계정마다가 아니라 팀 전체 하나예요.** 계정을 더해도 하루에 만들 수 있는 양은 늘지 않아요. 늘리려면 [7](#7-한도-바꾸기)에서 한도를 올려요.
- 메이커에서 계정을 더하거나 빼거나 다시 로그인하지는 못해요. 그건 관리자가 Railway 변수로만 해요.
- 「생성 결과」 · 콘티 목록은 지금 고른 계정의 것만 보여요. 콘티 그림 받기는 그 콘티를 만든 계정으로 읽어서, 계정을 바꾼 뒤에도 돼요.
- 서버에 계정이 하나뿐이면 예전과 똑같아요. `/health` 의 `features` 에 `accounts` 가 붙는 것은 계정이 둘 이상일 때뿐이고, 메이커는 그것을 보고 고르는 칸을 보여 줘요.

> 메이커 화면이 이 서버에 이어지는 것은 다음 단계예요. 그 전까지는 [9](#9-첫-배포-점검-순서)의 스니펫으로 `await ask('/accounts')` 를 불러 목록을 볼 수 있어요.

**넣는 변수** (`n` 은 2, 3, 4)

| 이름 | 값 | 봉인 | 설명 |
|---|---|---|---|
| `SEEDANCE_HF_ACCOUNT_n` | 그 계정의 이메일 | 아니요 | 꼭 넣어요. **로그인 값보다 먼저, 정확히.** 1번이나 앞 번호와 같은 계정이면 **뒤 번호**가 멈춰요 (한 계정에 서버 로그인이 둘이면 서로 풀려요). 이미 쓰던 번호의 이메일을 앞 번호에 잘못 넣으면 쓰던 번호가 멈추니 조심해요 |
| `HIGGSFIELD_CREDENTIALS_JSON_n` | 「서버용 로그인 만들기」를 n번으로 실행해 받은 값 | **예 (Seal)** | 1번과 같은 규칙이에요 ([5](#5-서버용-로그인-만들기-s-4)). 한 번 쓴 값은 다시 쓰지 않고, 다른 번호가 쓴 값도 쓰지 않아요 |
| `SEEDANCE_HF_WORKSPACE_n` | 그 계정의 작업공간 이름이나 id | 아니요 | 그 계정에 작업공간이 여럿일 때만 넣어요 (S-6) |

- 번호는 2, 3, 4 만 받아요. `_1` · `_5` · `_02` 처럼 다른 번호의 변수는 쓰지 않고, 로그의 `account variables ignored` 와 `/diag` 의 `ignoredVariables` 에 **이름만** 나와요 (로그인 값은 그래도 읽자마자 지워요).
- 번호를 건너뛰어도 돼요 (예: 2번 없이 3번).
- **번호가 붙은 변수가 틀리면 그 계정만 멈춰요.** 1번 계정과 다른 번호는 그대로 써요. 그 계정의 문제는 `/diag` 의 `accounts` 에 나와요. 1번 변수(`SEEDANCE_HF_ACCOUNT` 들)가 틀리면 예전처럼 서버 전체가 S-3 이에요.
- 지금 고른 계정에 문제가 생기면 `/health` 가 그 문제(S-번호)를 보여 줘요. 메이커에서 다른 계정을 고르면 바로 다시 만들 수 있어요. 콘티 그림 받기는 그 콘티를 만든 계정만 멀쩡하면 돼요.
- 서버가 켜질 때는 지금 고른 계정을 먼저 확인해요. 나머지 계정은 그 뒤에 하나씩 확인해요.
- 접수됐는지 모르게 끝난 콘티는 **그 계정이 골라져 있을 때** 콘티 목록을 열어야 찾아서 등록돼요. 그 전에 계정을 바꿨다면 그 계정을 다시 골라 콘티 목록을 열어 봐요.

**순서** (2번 계정을 예로)

1. Railway → Variables 에 `SEEDANCE_HF_ACCOUNT_2` = 그 계정의 이메일을 넣어요. 작업공간이 여럿이면 `SEEDANCE_HF_WORKSPACE_2` 도 넣어요.
2. PC 에서 `make-server-login.cmd` 를 더블클릭해요. 번호를 물으면 `2` 를 넣고 Enter 를 눌러요. (명령 창에서 `make-server-login.cmd 2` 로 실행하면 묻지 않아요.)
3. 브라우저에서 **2번 계정**으로 로그인해요. 브라우저가 이미 다른 Higgsfield 계정으로 로그인돼 있으면 그 계정으로 넘어갈 수 있어요. 승인하기 전에 화면의 계정을 꼭 봐요.
4. 창이 알려 주는 변수(`HIGGSFIELD_CREDENTIALS_JSON_2`)의 값 칸에 Ctrl+V → 저장 → Seal → Deploy. 나머지는 [5](#5-서버용-로그인-만들기-s-4)의 순서와 같아요.
5. `/diag` 의 `accounts` 에서 `slot-2` 의 `problems` 가 비어 있고 `seed.result` 가 `applied` 인지 봐요. 로그에는 `slot` 이 `slot-2` 인 `seed applied` → `login ready` 줄이 남아요.

**계정을 바꾸지 못할 때** (메이커에 뜨는 말)

| 메이커에 뜨는 말 | 뜻 | 할 일 |
|---|---|---|
| "지금 만들기 요청을 접수하고 있어요 …" | 누가 만들기를 접수하는 중이에요 | 잠깐 뒤 다시 바꿔요 |
| "방금 요청이 접수됐는지 아직 확인하지 못했어요 …" | 결과를 모르는 만들기가 있어요. "접수됐는지 확인하지 못했어요" 를 받은 때부터, 그리고 Higgsfield 프로그램이 결과를 모르게 끝난 때부터 2분 동안은 바꾸지 않아요. 바꾼 계정에서 같은 것을 또 결제하지 않게 하려는 거예요 | 「생성 결과」 · 콘티 목록을 먼저 보고, 2분 뒤 바꿔요 |
| "그 계정은 지금 쓸 수 없어요 …" | 그 계정의 로그인이나 설정에 문제가 있어요 | `/diag` 의 `accounts` 에서 그 계정의 `problems` 와 `fix` 를 봐요 |
| "고른 계정을 저장하지 못해 바꾸지 않았어요 …" | 볼륨에 적지 못했어요 | 개발 담당자에게 (로그 `state save failed`) |
| "접수하는 사이에 계정이 바뀌었어요 …" | 누르는 사이 다른 사람이 계정을 바꿨어요. 접수되지 않았어요 | 계정을 확인하고 다시 눌러요 |
| "이 초안은 다른 Higgsfield 계정(…)으로 만들었어요 …" | 초안 확정은 초안을 만든 계정에서만 돼요 | 그 계정을 고른 뒤 확정해요 |
| "이것을 만든 Higgsfield 계정이 지금 서버에 없어요 …" | 그 계정의 변수를 뺐어요 | 같은 이메일로 다시 넣으면 다시 돼요 |

계정을 바꾸면 로그에 `account selected` 줄이 남아요 (`from` · `to` 와, 누가 바꿨는지 통행증 지문 8자).

**계정 빼기**

- 그 번호의 변수를 모두 지우고 Deploy 해요. 그 계정이 골라져 있었다면 1번 계정으로 돌아가요 (로그 `chosen account is not configured: using the first account`). 고른 기록도 지워서, 나중에 그 번호를 다시 넣어도 저절로 골라지지 않아요.
- 그 계정으로 만든 초안의 확정과 콘티 그림 받기는 "이것을 만든 Higgsfield 계정이 지금 서버에 없어요" 로 막혀요.
- 볼륨의 그 계정 폴더(`hf-2` 처럼)는 남아요. 같은 이메일로 다시 넣으면 그 로그인을 그대로 써요. 같은 번호에 **다른 계정**을 넣을 때는 새 로그인 값도 함께 넣어요. 남은 폴더의 씨앗 기록도 계속 봐서, 뺀 번호가 쓴 값을 다른 번호에 넣어도 다시 쓰지 않아요.
- 계정이 하나만 남으면 `features` 에서 `accounts` 가 빠지고 고르는 칸도 사라져요.

**예전 이미지로 되돌릴 때** ([4-3](#4-3-그-뒤로-코드를-고쳤을-때))

- 예전 이미지는 번호가 붙은 변수를 몰라서 1번 계정만 써요. 2~4번 변수는 읽지 않아요 (Higgsfield 프로그램에 넘기지도 않아요).
- 예전 이미지가 `state.json` 을 한 번 고쳐 쓰면, 고른 계정과 작업마다 붙은 계정 꼬리표가 지워져요. 다시 새 이미지로 오면 1번 계정이 골라져 있고, 그사이 꼬리표를 잃은 2~4번 계정의 작업은 1번 계정 것으로 보여요 (그 초안 확정 · 콘티 그림 받기가 안 될 수 있어요. 크레딧은 쓰이지 않아요).

## 6. 문제 번호표 S-1…S-8

서버가 만들지 못할 때 메이커에는 "… 관리자에게 알려 주세요. (안내 번호 S-숫자)" 가 떠요. 그 번호를 여기서 찾아요.

**어디서 보나요**

1. **`https://<서버 주소>/health`** — 주소창에서 누구나 볼 수 있고, 비밀이 없어요.
   `"ready":true` 면 정상이에요. 아니면 `notice` 에 이유 문장이, `problems` 에 이름이 나와요.
   (주소창으로 열면 `paired` 는 언제나 `false` 예요. 통행증 없이 열었기 때문이라 정상이에요.)
2. **`/diag`** — 통행증이 있어야 해요. [9](#9-첫-배포-점검-순서)의 스니펫으로 봐요. 문제마다 고치는 법이 한 줄씩 나와요.
   비밀 값 · 이메일 전체 · 변수 값은 나오지 않아요. 볼 만한 칸:
   - `problems` — 문제 이름(`code`) · 메이커에 뜨는 문장(`message`) · 고치는 법(`fix`).
   - `cli.version` · `volume.ok` · `login` (`account` 는 가려진 모양, `expiresInMin` 은 로그인이 끝나기까지 남은 분).
   - `configIssues` — S-3 일 때 틀린 변수의 **이름**만 나와요.
   - `workspaces` — 작업공간을 못 고른 동안(S-6, `seed waiting (workspace)`)에만 나와요.
   - `seed` — 이번에 켤 때 `HIGGSFIELD_CREDENTIALS_JSON` 값을 어떻게 했는지예요.
     `action`: `none`(값 없음) · `invalid`(값 모양이 틀림) · `keep`(이미 쓴 값이라 지금 로그인을 그대로 씀) · `skip`(전에 거절된 값) · `blocked`(기록을 못 읽음, S-2) · `probe`(새 값을 시험함).
     `result`: `applied`(받아들임) · `rejected_auth`(Higgsfield 가 거절) · `rejected_account`(다른 계정) · 빈 값(아직 정하지 못함).
     `pending` 이 `true` 면 아직 정하지 못해 다시 해 보는 중이고, `problem` 이 그 까닭, `attempts` 가 다시 해 본 수예요.

   통행증 확인이 안 되는 동안(S-8, Supabase 함수가 멈췄을 때)은 `/diag` 도 열리지 않아요. 그때는 `/health` 와 Railway 로그로 봐요.
3. **Railway 로그** — 한 줄에 하나씩 적혀요. `level` 이 `error` · `warn` 인 줄을 봐요 (검색창에 `@level:error`).
   아래 표의 말은 검색창에 큰따옴표로 감싸서 넣어요 (예: `"login lost"`). 나오지 않으면 칸 이름을 붙여요 (예: `@msg:~"login lost"`, [9](#9-첫-배포-점검-순서)의 9단계 참고). 줄에 함께 적힌 값으로도 찾을 수 있어요 (예: `@reason:route_missing`).

### S-1 · 서버 저장 공간이 연결되지 않았어요 (`no_volume`)

- **왜**: 볼륨이 이 서비스에 붙어 있지 않아요 (또는 `SEEDANCE_DATA_DIR` 변수가 볼륨 밖을 가리켜요). 볼륨이 없으면 다시 켤 때마다 로그인과 한도가 사라지기 때문에, 서버는 아무것도 적지 않고 아무것도 만들지 않아요.
- **할 일**: Railway 에서 볼륨을 이 서비스에 붙이고(Mount path `/data`) Deploy 를 눌러요. `SEEDANCE_DATA_DIR` 을 넣었다면 지워요.
- **로그**: `no volume: nothing is written and nothing is started` (볼륨이 없어요) / `data folder not usable` (볼륨에 쓸 수 없어요 → 개발 담당자에게)
- 이 상태에서는 넣어 둔 서버용 로그인 값도 쓰이지 않고 그대로 남아요. 볼륨을 붙여 다시 배포하면 그때 쓰여요.

### S-2 · 서버가 오늘 만든 수를 읽지 못해 멈췄어요 (`state`)

- **왜**: 볼륨의 기록 파일(`state.json` 과 사본 `state.json.bak`)이 둘 다 깨졌거나, 서버용 로그인 기록(`hf/seed-history.json`)을 읽지 못해요. 오늘 몇 개 만들었는지 모르는 채로는 크레딧을 쓰지 않으려고 멈춰요.
- **할 일**: 개발 담당자에게 알려요. 주인이 혼자 고칠 수 있는 문제가 아니에요.
- **로그**: `state unreadable` / `seed history unreadable` / `seed history save failed`
- **개발 담당자가 할 일**
  1. `railway ssh` 로 들어가 `ls -la /data /data/hf` 로 파일이 있는지, 크기가 0 은 아닌지 봐요. **`credentials` 로 시작하는 파일은 열지 않아요** (`cat` 금지).
  2. `state unreadable` 이면: `state.json` 과 `state.json.bak` 의 이름을 바꿔 치워 두고(`mv /data/state.json /data/state.json.broken` 처럼) 서비스를 Restart 해요. 서버가 0부터 다시 세요.
     이때 오늘 이미 만든 수가 지워지니, 그날은 한도를 낮춰 두는 것이 안전해요. 이 서버로 만든 콘티 목록도 비어 보여요 (작업 번호 기록이 함께 사라져요).
  3. `seed history unreadable` 이면: **먼저 Railway 의 `HIGGSFIELD_CREDENTIALS_JSON` 변수를 지워요** (이미 쓴 값이 다시 쓰이지 않게). 그다음 `hf/seed-history.json` 의 이름을 바꿔 치우고 Deploy 해요.
  4. 볼륨이 가득 찼는지도 봐요 (`df -h /data`).

### S-3 · 서버 설정이 덜 끝났어요 (`config`)

- **왜**: Railway 변수 가운데 빠졌거나 틀린 것이 있어요. 흔한 것:
  - `SEEDANCE_HF_ACCOUNT` 를 넣지 않았거나 이메일 모양이 아니에요
  - 한도 변수에 숫자가 아닌 글자나 범위 밖의 수를 넣었어요. 영상 수 · 길이 · 콘티 수에 소수를 넣었거나, 크레딧 한도에 `0` 을 넣었어요 ([7](#7-한도-바꾸기)의 「넣을 수 있는 값」)
  - `SEEDANCE_PAUSED` 에 `1` · `0` 이 아닌 값을 넣었어요
  - `SEEDANCE_ALLOWED_ORIGINS` 끝에 `/` 나 경로가 붙었어요
  - `MAKER_AUTH_URL` 을 잘못 넣었어요 (넣지 않는 것이 기본이에요)
- **어느 변수인지**: Railway 로그의 `config problem` 줄에 있는 `variables` 에 이름이 나와요 (값은 나오지 않아요). `/diag` 의 `configIssues` 에도 나와요.
- **할 일**: 그 변수를 고치거나 지우고 Deploy 를 눌러요.

### S-4 · 서버의 Higgsfield 로그인이 풀렸어요 (`hf_login`)

- **왜**: 서버에 로그인 파일이 아직 없거나(처음 켰을 때), Higgsfield 가 그 로그인을 더는 받지 않아요.
- **할 일**: [5. 서버용 로그인 만들기](#5-서버용-로그인-만들기-s-4)를 처음부터 해요.
- **로그**: `login lost` / `login trouble` / `login check failed`
- 로그인 파일이 남아 있는 동안은 서버가 5분마다 스스로 다시 확인해요. 잘못 본 것이었다면 저절로 풀려요. 10분쯤 기다려도 그대로면 새로 만들어요.
- 넣었는데도 그대로라면 5번 맨 아래 표를 봐요.

### S-5 · 서버가 정해진 Higgsfield 계정이 아닌 계정에 연결돼 있어요 (`hf_account`)

- **왜**: 서버의 로그인이 `SEEDANCE_HF_ACCOUNT` 에 적은 이메일과 다른 계정이에요. 대개 변수의 이메일을 바꿨거나 오타가 났을 때예요.
- **할 일**: 이메일이 틀렸으면 변수를 고치고 Deploy 를 눌러요. 로그인을 다른 계정으로 했다면 5번을 맞는 계정으로 다시 해요.
- `/diag` 의 `login.account` 에 지금 로그인된 계정이 앞 두 글자만 보여요 (예: `te***@example.com`).

### S-6 · 서버가 쓸 Higgsfield 작업공간이 정해지지 않았어요 (`hf_workspace`)

- **왜**: 그 계정에 작업공간이 여러 개인데 어느 것을 쓸지 정하지 않았거나, `SEEDANCE_HF_WORKSPACE` 에 적은 이름 · id 가 없어요. 서버는 "크레딧이 많은 쪽" 같은 짐작을 하지 않아요. 다른 작업공간의 크레딧을 쓰면 안 되니까요.
- **할 일**: `/diag` 의 `workspaces` 목록에서 쓸 것의 `name` 이나 `id` 를 `SEEDANCE_HF_WORKSPACE` 에 넣고 Deploy 를 눌러요. 이름이 비어 있으면 `id` 를 넣어요.

### S-7 · 서버에 Higgsfield 프로그램이 없어요 (`program_missing`)

- **왜**: 서버 이미지 안의 프로그램을 찾지 못했거나 실행하지 못했어요. 정상으로 빌드된 이미지에서는 생기지 않아요 (빌드할 때 프로그램이 도는지 확인하고, 안 돌면 빌드가 실패해요).
- **할 일**
  1. 먼저 Railway 에서 서비스를 한 번 **Restart** 해요. 그래도 그대로면 아래로.
  2. 개발 담당자에게 알려요. 볼 것:
     - Railway 변수에 `SEEDANCE_HF_CLI` 를 넣지 않았는지 (넣었다면 지워요)
     - Settings 의 Start Command 가 비어 있는지
     - 빌드 로그에 `higgsfield 1.1.20` 줄이 있는지
- **로그**: `program missing` / `program path not set` / `cli spawn failed` (`reason` 이 `ENOENT` · `EACCES` 처럼 나와요)
- 서버가 잠깐 바빠서 프로그램을 띄우지 못한 것(`reason` 이 `EAGAIN` · `EMFILE` · `ENOMEM` 같은 것)은 이 번호가 아니에요. 그 요청만 "30초쯤 뒤 다시 눌러 주세요" 로 끝나고 서버는 그대로 돌아요.

### S-8 · 로그인 확인 서버가 올바르게 설정되지 않아 멈췄어요 (`auth_unsafe`)

- **왜**: 서버는 Supabase 함수를 믿기 전에 **일부러 가짜 통행증**을 보내 봐요. 그런데 함수가 그것을 "진짜"라고 답했어요. 이대로면 아무나 들어올 수 있어서, 서버가 모든 통행증을 거절해요.
- **할 일**
  1. Supabase 대시보드 → Edge Functions → Secrets 에 `MAKER_PASSWORD` · `DEEPSEEK_API_KEY` 가 들어 있는지 봐요.
  2. 배포된 함수가 이 저장소의 `index.ts` 와 같은지 봐요. 다르면 다시 배포해요 ([4-1](#4-1-supabase-함수)).
  3. Railway 에 `MAKER_AUTH_URL` 변수를 넣었다면 지워요.
- 고치면 서버가 스스로 다시 시험해요 (통행증을 든 요청이 올 때, 1분에 한 번까지). 다시 배포할 필요는 없어요.
- 이 번호가 떴다면 Supabase 함수의 AI 중계도 같은 위험에 있었을 수 있어요. 고친 뒤 사용 기록을 한 번 살펴봐 주세요.
- **로그**: `pass issuer accepts forged passes` (문제 시작) / `pass issuer refuses forged passes again` (풀림)

### 번호가 없는 안내

| 메이커에 뜨는 말 | 뜻 | 할 일 |
|---|---|---|
| "로그인 확인이 잠시 안 되고 있어요 …" | 서버가 Supabase 함수에 통행증을 확인하지 못했어요 | 1분 뒤 다시 눌러요. 계속되면 아래 표를 봐요 |
| "Higgsfield와 연결이 잠시 안 되고 있어요 …" | Higgsfield 쪽이 느리거나 끊겼어요 | 기다려요. 서버가 스스로 다시 확인해요 |
| "서버가 켜지는 중이에요 …" | 방금 켜졌어요 | 1분 안에 끝나요 |
| "서버를 새로 켜는 중이에요 …" | 다시 배포하는 중이에요 | 1~2분 뒤 다시 눌러요 |
| "지금은 관리자가 만들기를 잠시 멈춰 두었어요 …" | `SEEDANCE_PAUSED=1` 이에요 | 변수를 지우고 Deploy 를 눌러요 |
| "Higgsfield 크레딧이 부족해요 …" | 팀 계정의 크레딧이 모자라요 | Higgsfield 에서 충전해요 |
| "오늘 팀 전체가 만들 수 있는 … 다 썼어요" | 하루 한도예요 | [7. 한도 바꾸기](#7-한도-바꾸기) |
| "지금 다른 분의 요청을 처리하고 있어요 …" | 한꺼번에 몰렸어요 | 30초 뒤 다시 눌러요 |
| "접수됐는지 확인하지 못했어요 …" | 요청을 보낸 뒤에 시간이 다 됐거나, 연결이 끊겼거나, Higgsfield 쪽이 오류를 냈어요. 접수됐을 수도 있어요 | 「생성 결과」(콘티는 콘티 목록)에 새 것이 생겼는지 **먼저** 봐요. 2분 동안은 같은 요청을 다시 눌러도 만들지 않고 "방금 요청이 접수됐는지 …" 안내가 떠요. 없을 때만 그 뒤에 다시 눌러요 |
| "오늘 만든 수를 기록하지 못해 만들지 않았어요 …" | 볼륨에 적지 못했어요 | 개발 담당자에게 (로그 `state save failed`) |
| "로그인한 지 12시간이 지났어요 …" 등 로그인 안내 | 통행증이 없거나, 끝났거나, 비밀번호가 바뀌었어요 | 메이커에서 다시 로그인해요 |

"로그인 확인이 잠시 안 되고 있어요" 가 계속될 때 — Railway 로그의 `pass check unavailable` 줄에 있는 `reason` 을 봐요.

| `reason` | 뜻 | 할 일 |
|---|---|---|
| `route_missing` | Supabase 함수가 아직 옛 판이에요 (`/session` 이 없어요) | [4-1](#4-1-supabase-함수)대로 배포해요 |
| `issuer_not_configured` | Supabase 함수의 비밀 값이 비어 있어요 | Secrets 에 `MAKER_PASSWORD` · `DEEPSEEK_API_KEY` 를 넣어요 |
| `unmarked_401` | 함수에 닿기 전에 막혔어요. 대개 Supabase 의 Verify JWT 가 켜진 거예요 (이때는 메이커 로그인도 안 돼요) | Verify JWT 를 끄고 다시 배포해요 |
| `timeout` · `network` · `issuer_error` | Supabase 쪽이 잠시 느리거나 멈췄어요 | 기다려요. 오래가면 Supabase 상태를 봐요 |
| `client_budget` | 한 곳에서 틀린 · 확인 안 된 통행증을 1분에 10번 넘게 보냈어요. 맞는 통행증은 세지 않아요. 한 곳마다 1분에 한 줄만 남아요 (`client` 는 그 곳을 가린 이름이에요) | 대개 누가 두드려 보는 거예요. 계속되면 [8. 긴급 중지](#8-긴급-중지)를 생각해요. Supabase 가 멈춘 동안 한 사람이 계속 다시 눌러도 이 줄이 나와요. 그때는 바로 앞에 `timeout` · `network` · `issuer_error` 줄이 있고, 따로 할 일은 없어요 |
| `bad_answer` · `status_숫자` | 함수가 약속과 다른 답을 했어요 | 배포된 함수가 저장소의 것과 같은지 봐요 |
| `no_url` | `MAKER_AUTH_URL` 이 틀렸어요 (S-3 과 함께 나와요) | 변수를 지워요 |

### 로그에서 자주 보는 말

| 로그의 말 | 뜻 |
|---|---|
| `listening` → `boot finished` | 서버가 켜졌어요. `boot finished` 의 `problems` 가 비어 있으면 정상이에요 |
| `login ready` | Higgsfield 로그인을 확인했어요 (`account` 는 가려진 이메일이에요) |
| `create` | 영상이나 콘티 하나를 접수했어요. 누가(통행증 지문 8자) · 무엇을 · 작업 번호가 남아요. 프롬프트는 남지 않아요 |
| `create outcome unknown` | 접수됐는지 모르는 채로 끝났어요. 한도는 한 번 쓴 것으로 세요. `why` 는 까닭이에요 (`after sending` 보낸 뒤의 오류 · `network` 보낸 뒤 끊김 · `job id shown` 번호는 보였는데 실패로 끝남 — 이때는 `job` 에 그 번호가 있어요). 프로그램이 한 말은 프롬프트가 섞여 있을 수 있어 남기지 않아요 |
| `create refused` | Higgsfield 가 요청을 받지 않았어요 |
| `board adopted` | 접수됐는지 모르는 채로 끝났던 콘티를 콘티 목록에서 찾아 등록했어요 (같은 프롬프트 · 그 무렵에 만들어진 것 하나). 이제 목록에 보이고 그림도 받을 수 있어요. 서버를 다시 켜면 찾을 것을 잊어요 |
| `program version differs` | 이미지의 Higgsfield 프로그램 판이 기대한 판과 달라요 |
| `program is not higgsfield` | 프로그램 자리의 파일이 판 번호를 물었을 때 Higgsfield 처럼 답하지 않았어요 (`/diag` 의 `cli.version` 이 비어 있어요). 이름만 같은 다른 프로그램일 수 있어요. `SEEDANCE_HF_CLI` 를 넣었다면 지우고 Deploy 해요 |
| `cli spawn failed` | Higgsfield 프로그램을 띄우지 못했어요. `reason` 이 `EAGAIN` · `EMFILE` · `ENOMEM` 이면 서버가 잠깐 바빴던 것이라 그 요청만 "잠시 뒤 다시"가 돼요. 자주 보이면 알려 주세요. 그 밖의 `reason` 은 S-7 이에요 |
| `program check failed` | 켤 때 프로그램 확인(`--version`)을 잠깐 못 했어요. 서버는 그대로 켜요. 계속 보이면 서비스를 Restart 해요 |
| `ffmpeg not usable` | 켤 때 ffmpeg 가 실행되지 않았어요. 서버는 그대로 켜지만 `/health` 의 `features` 에 `prev-ref` 가 없고, 앞 편 영상을 준 요청은 503(`prev_unsupported`)으로 거절해요. `SEEDANCE_FFMPEG` 를 넣었다면 지우고 Deploy 해요 |
| `prev video not fetched` | 앞 편 영상을 받지 못했어요 (`reason`: `blocked` 서버 안쪽 주소 · `bad` 답이 이상함 · `too_big` 400MB 넘음 · `timeout` 75초 넘음 등). 그 요청만 502(`prev_fetch`)로 끝나고 접수되지 않아요 |
| `prev clip not cut` | 받은 영상의 끝부분을 ffmpeg 로 잘라 내지 못했어요 (`code` · `timedOut` · `bytes`). 그 요청만 500(`prev_cut`)으로 끝나고 접수되지 않아요. 자주 보이면 개발 담당자에게 알려 주세요 |
| `cli pipes held open` | Higgsfield 프로그램은 끝났는데 5초가 지나도 출력이 닫히지 않아, 서버가 그때까지 받은 답으로 끝냈어요. 가끔이면 괜찮아요. 자주 보이면 개발 담당자에게 알려 주세요 |
| `state restored from backup` | 기록 파일이 깨져서 사본으로 되살렸어요. 한 번은 괜찮지만 자주 보이면 알려 주세요 |
| `shutting down` | 꺼지라는 신호를 받았어요 (다시 배포할 때 정상이에요) |
| `stopped` | 서버가 스스로 꺼지기 바로 전의 마지막 줄이에요. `waitedMs` 는 신호를 받은 뒤 기다린 시간(ms)이에요. `shutting down` 뒤에 이 줄이 없으면 Railway 가 기다림을 다 주지 않고 꺼 버린 거예요 |
| `uncaught exception` · `unhandled rejection` | 코드 오류예요. 개발 담당자에게 알려 주세요 |

## 7. 한도 바꾸기

한도는 **팀 전체가 함께** 써요. 한국 시간 0시에 다시 0부터 세요. 센 수는 볼륨에 적혀 있어서 서버를 다시 켜도 남아요.

| 변수 | 기본값 | 넣을 수 있는 값 | 뜻 |
|---|---|---|---|
| `SEEDANCE_HF_DAILY_LIMIT` | 30 | 0 ~ 10000 (정수. `0` 도 돼요) | 하루 영상 수 |
| `SEEDANCE_HF_DAILY_SECONDS` | 600 | 0 ~ 1000000 (정수. `0` 도 돼요) | 하루 영상 길이의 합 (초) |
| `SEEDANCE_HF_DAILY_BOARDS` | 40 | 0 ~ 10000 (정수. `0` 도 돼요) | 하루 콘티 수 |
| `SEEDANCE_HF_DAILY_CREDITS` | 꺼짐 | 0.01 이상 (소수도 돼요. `0` 은 안 돼요) | 하루 크레딧 예산 (접수한 것들의 예상 크레딧을 더해서 세요) |
| `SEEDANCE_HF_MAX_JOB_CREDITS` | 꺼짐 | 0.01 이상 (소수도 돼요. `0` 은 안 돼요) | 한 번에 쓸 수 있는 크레딧. 넘으면 "길이나 해상도를 낮춰 주세요" 안내가 떠요 |

바꾸는 법:

1. Railway → Variables 에서 값을 넣거나 고쳐요.
2. 아무도 만들고 있지 않을 때 **Deploy** 를 눌러요 (잠깐 멈춰요).
3. `https://<서버 주소>/health` 에서 `"ready":true` 를 확인해요.

알아 둘 것:

- **틀린 값은 기본값으로 바뀌지 않아요.** 글자나 범위 밖의 수를 넣으면 S-3 으로 서버 전체가 멈춰요. 영상 수 · 길이 · 콘티 수는 정수만 받아요 (소수면 S-3). 크레딧 두 가지는 소수도 받아요 (`12.5` 처럼). 고친 뒤 꼭 `/health` 를 봐 주세요.
- 영상 수 · 길이 · 콘티 수에 `0` 을 넣으면 그 종류는 아예 만들 수 없어요.
- 크레딧 한도에는 `0` 을 넣을 수 없어요 (S-3 으로 서버 전체가 멈춰요). 크레딧을 전혀 쓰지 않게 막으려면 `SEEDANCE_PAUSED=1` 을 써요 ([8](#8-긴급-중지)).
- 기본값 30개 · 600초 · 40장은 PC 한 대의 도우미와 같은 수예요. 팀 전체로는 일부러 작게 잡았어요. 늘리기 전에 "한도를 다 썼을 때 하루에 크레딧이 얼마나 나가는지"를 먼저 계산해 보세요.
- 접수됐는지 모르는 채로 끝난 요청과 Higgsfield 가 거절한 요청도 한 번으로 세요 (크레딧 쪽으로 안전하게). 크레딧 부족 · 로그인 풀림 · 처음부터 연결이 안 돼서 접수되지 못한 것은 세지 않아요.
- 요청을 보낸 뒤에 연결이 끊기거나 Higgsfield 쪽이 오류를 내면 접수됐을 수도 있어서 한 번으로 세요. 이때 메이커에는 "접수됐는지 확인하지 못했어요" 가 뜨고, 2분 동안은 같은 요청을 다시 눌러도 만들지 않아요. 다시 누르기 전에 Higgsfield 기록(「생성 결과」 · 콘티 목록)을 먼저 봐 주세요.
- 크레딧 한도 두 가지를 켜면, 만들 때마다 먼저 값을 물어봐요. 값을 알 수 없으면 만들지 않아요. 값을 묻다가 크레딧 부족 · 한꺼번에 몰림 · 다른 계정 같은 답을 받으면 그 안내가 그대로 떠요 (나머지는 "Higgsfield와 연결이 잠시 안 되고 있어요").

## 8. 긴급 중지

멈추는 방법은 세 가지예요. 빠른 것부터 적었어요.

| 방법 | 어떻게 | 걸리는 시간 | 멈추는 것 | 다시 여는 법 |
|---|---|---|---|---|
| **공개 주소 떼기** | Railway → 서비스 → Settings → Networking 에서 공개 주소를 지워요 | 바로 (Deploy 없이) | 서버로 오는 모든 요청 | Generate Domain 으로 다시 만들어요. 주소가 바뀔 수 있어요. 바뀌면 메이커 쪽 설정도 바꿔야 해요 |
| **만들기만 멈추기** | Variables 에 `SEEDANCE_PAUSED` = `1` → Deploy | 1~2분 | 새 영상 · 콘티 만들기. 목록 보기는 돼요 | 변수를 지우고 Deploy |
| **비밀번호 바꾸기** | Supabase → Edge Functions → Secrets 의 `MAKER_PASSWORD` 를 새 값으로 → Railway 에서 서비스를 **Restart** | Restart 하면 바로 (안 하면 최대 1시간) | 지금까지 나간 모든 통행증 (메이커 로그인 · AI 호출 · 영상 서버 전부) | 팀에 새 비밀번호를 알려 줘요 |

이럴 때 이렇게 해요:

- **누가 몰래 쓰고 있는 것 같아요 / 크레딧이 이상하게 줄어요**
  1. 공개 주소를 떼요. 가장 빨라요.
  2. Railway 로그에서 `create` 줄을 보고 언제, 몇 개나 만들어졌는지 확인해요.
  3. 비밀번호가 샌 것 같으면 `MAKER_PASSWORD` 를 바꿔요. 그리고 Railway 에서 서비스를 **Restart** 해요.
     (서버는 한 번 확인한 통행증을 기억해 둬요. Restart 하지 않으면 옛 통행증이 최대 1시간까지 통과할 수 있어요. Restart 하면 기억이 바로 지워져요.)
  4. 원인을 알고 난 뒤 다시 열어요.
- **잠깐 만들기만 막고 싶어요** (점검, 크레딧 충전 전) → `SEEDANCE_PAUSED=1`.
- **서버의 Higgsfield 로그인 값이 샌 것 같아요** (Railway 변수, 볼륨의 파일, 붙여 넣은 값이 남의 눈에 닿았을 때)
  1. Higgsfield 웹사이트에서 그 계정의 비밀번호를 바꿔요. 다른 기기 로그아웃(세션 끝내기) 메뉴가 있으면 그것도 눌러요.
  2. Higgsfield 약관은 이런 일을 24시간 안에 Higgsfield 에 알리라고 해요.
  3. [5](#5-서버용-로그인-만들기-s-4)를 따라 서버용 로그인을 새로 만들어요. PC 도우미들도 다시 로그인해야 할 수 있어요.

  Higgsfield 프로그램의 로그아웃(`auth logout`)은 Higgsfield 쪽의 로그인을 끊어 주지 않는 것으로 알고 있어요. 그래서 이 방법으로는 막을 수 없어요.

## 9. 첫 배포 점검 순서

사용자를 받기 전에 한 번, 위에서 아래로 해요. **7단계만 크레딧이 들어요.** 나머지는 돈이 들지 않아요.

### 통행증을 다루는 규칙

통행증(`mk1.` 으로 시작하는 긴 글자)은 12시간 동안 비밀번호와 같아요.

- 채팅, 터미널, 메일, AI 도구 창에 붙여 넣지 않아요.
- 통행증이 필요한 확인은 **메이커 화면의 콘솔**에서 아래 스니펫으로만 해요. 스니펫은 통행증을 화면에 찍지 않아요.
- 콘솔에는 이 문서에 적힌 것만 붙여 넣어요. 남이 보내 준 코드는 붙여 넣지 않아요.

### 확인용 스니펫

메이커를 열고 **비밀번호로 로그인**한 다음, F12 → Console 에 붙여 넣어요.
(Chrome 이 붙여 넣기를 막으면 `allow pasting` 이라고 먼저 입력해요. 「내 키로 로그인」한 상태에서는 통행증이 없어서 쓸 수 없어요.)

```js
var server = 'https://<서버 주소>';   // 끝에 / 를 붙이지 않아요
var ask = async (path, init = {}) => {
  var saved = JSON.parse(localStorage.getItem('seedanceLogin') || '{}');   // 통행증은 화면에 찍지 않아요
  if (!saved.token) { console.log('메이커에 비밀번호로 먼저 로그인해 주세요.'); return; }
  var headers = { 'X-Helper-Token': saved.token };
  if (init.body) headers['Content-Type'] = 'application/json';
  var res = await fetch(server + path, { method: init.method || 'GET', headers, body: init.body });
  console.log(path, res.status, await res.json().catch(() => null));
};
```

그다음 한 줄씩 넣어서 써요. 예: `await ask('/diag')`

### 1단계. 만들기 전에

- [ ] [3. 체크리스트](#3-railway-설정-체크리스트)를 다 했어요: 새 프로젝트(`saju-ads` 가 아니에요) · GitHub 로 연결(`railway up` 이 아니에요) · 복제본 1 · Singapore · 볼륨 `/data` · Healthcheck `/health` · Watch Paths · PR Environments 꺼짐.
- [ ] 한도를 **가장 작게** 넣었어요: `SEEDANCE_HF_DAILY_LIMIT=1`, `SEEDANCE_HF_DAILY_SECONDS=4`, `SEEDANCE_HF_DAILY_BOARDS=1`.
- [ ] `SEEDANCE_HF_ACCOUNT` 와 `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=200` 을 넣었어요.
- [ ] `HIGGSFIELD_CREDENTIALS_JSON` 은 **아직 넣지 않았어요.**

### 2단계. 첫 배포와 빌드 로그

- [ ] `Using detected Dockerfile!` 이 보여요.
- [ ] `hf.tar.gz: OK` 가 보여요 (내려받은 Higgsfield 프로그램의 지문이 맞아요).
- [ ] `higgsfield 1.1.20 (…)` 이 보여요.
- [ ] 로그에 비밀 값이 없어요. (이 `Dockerfile` 은 비밀 값을 받지 않아요.)

지문이 다르거나 프로그램이 돌지 않으면 빌드가 실패해요. 빌드가 성공했다면 두 확인은 통과한 거예요.

### 3단계. 로그인 값 없이 — 문이 잠겨 있는지

- [ ] 주소창에 `https://<서버 주소>/health` → `"app":"seedance-hf-helper"`, `"server":true`, `"cli":true`, `"ready":false`, `"problems":["hf_login"]` 이고 `notice` 에 S-4 문장이 보여요.
- [ ] (개발 담당자) 터미널에서 — **통행증 없이 하는 확인만** 해요.

  ```bash
  S=https://<서버 주소>
  M=https://hamkkebom.github.io
  code() { curl -s -o /dev/null -w "%{http_code}\n" "$@"; }
  code -H "Origin: $M" "$S/account"                                  # 401 (통행증 없음)
  code -H "Origin: $M" -H "X-Helper-Token: not-a-pass" "$S/account"  # 401 (엉터리 값 — 진짜 통행증은 넣지 않아요)
  code -H "Origin: https://example.com" "$S/account"                 # 403 (다른 사이트)
  code "$S/account"                                                  # 403 (출처 없음)
  code -X OPTIONS -H "Origin: $M" "$S/generate"                      # 204
  code -X POST -H "Origin: $M" "$S/relogin"                          # 501 (서버에서는 쓰지 않는 기능)
  ```

- [ ] (개발 담당자) Railway 가 손님의 `X-Real-IP` 를 진짜 주소로 덮어쓰는지 봐요. 서버는 이 값으로 「접속한 곳마다 1분에 10번」 통행증 확인을 묶어요.
  지어낸 통행증 11개를 보내면서 `X-Real-IP` 를 매번 다르게 적어요. **진짜 통행증은 넣지 않아요.**

  ```bash
  S=https://<서버 주소>
  EXP=$(( ($(date +%s) + 3600) * 1000 ))   # 1시간 뒤 (통행증 모양만 맞춰요)
  for i in $(seq 1 11); do
    FAKE="mk1.$EXP.$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"   # 지어낸 통행증
    curl -s -H "X-Helper-Token: $FAKE" -H "X-Real-IP: 198.51.100.$i" "$S/health" | grep -o '"auth":"[a-z]*"'
  done
  ```

  - 정상: 앞의 10줄은 `"auth":"invalid"`, **11번째는 `"auth":"unavailable"`** 이에요. 내가 적어 넣은 값을 Railway 가 지우고 진짜 주소로 덮어써서, 11번 모두 한 곳에서 온 것으로 셌다는 뜻이에요.
  - 11줄이 모두 `"auth":"invalid"` 면 Railway 가 손님이 적은 값을 그대로 넘기는 거예요. 묶음이 소용없으니 **여기서 멈추고** 개발 담당자에게 알려요.
  - 이 확인 뒤 1분쯤은 이 PC(같은 인터넷 주소)에서 새 통행증 확인이 되지 않아요. 메이커 로그인은 1분 기다렸다가 해요. 로그에 `pass check unavailable` (`client_budget`) 줄이 하나 남는 것은 정상이에요.

- [ ] 메이커 콘솔에서 `await ask('/health')` → 200, `paired: true`.
- [ ] `await ask('/diag')` → 200. `problems` 에 `hf_login` 하나만 있고 `volume.ok` 가 `true` 예요.
- [ ] `await ask('/account')` → 503 과 S-4 문장.

### 4단계. 서버용 로그인 넣기

- [ ] [5](#5-서버용-로그인-만들기-s-4)를 따라 `HIGGSFIELD_CREDENTIALS_JSON` 을 넣고 Seal → Deploy 했어요.
- [ ] Railway 로그에 `seed applied` 다음에 `login ready` 가 보여요.
- [ ] `/health` 에 `"ready":true` 가 보여요.
- [ ] `await ask('/account')` → 200. `account` 가 맞는 계정이에요(가려진 모양). `SEEDANCE_HF_WORKSPACE` 를 넣지 않았으면 `workspace` 는 빈 값(`""`)이 정상이고 `credits` 는 계정 전체의 크레딧이에요(PC 도우미와 같아요). 넣었으면 `workspace` 는 그 작업공간 이름이고 `credits` 는 그 작업공간의 크레딧이에요. 서버가 실제로 쓰는 작업공간은 `await ask('/diag')` 의 `login.workspace.name` 에서 봐요.
- [ ] `await ask('/cost?duration=4&aspect_ratio=9:16&resolution=720p')` → 200 과 숫자 (값만 물어요).
- [ ] `await ask('/list')` → 200.
- [ ] S-6 이 뜨면 `await ask('/diag')` 의 `workspaces` 를 보고 `SEEDANCE_HF_WORKSPACE` 를 넣어요.

### 5단계. 다시 배포해도 로그인이 남는지

- [ ] Deployments → 지금 배포의 메뉴(⋮) → Redeploy.
- [ ] **옛 배포**의 로그 끝에 `shutting down` 다음 `stopped` 줄이 있어요. `waitedMs` 가 서버가 꺼지기 전에 기다린 시간(ms)이에요. 이 줄이 없으면 서버가 다 기다리기 전에 Railway 가 먼저 꺼 버린 거예요 ([10](#10-알려진-한계)의 7번).
- [ ] 로그에 `existing login kept` 다음에 `login ready` 가 보여요.
- [ ] `/health` 가 다시 `"ready":true` 예요.

### 6단계. 큰 사진 올리기 (돈이 들지 않아요)

사진 9장만큼 큰 요청이 Railway 를 지나 서버까지 오는지 봐요. 길이를 일부러 3초로 넣어서, 서버가 본문을 다 읽은 뒤 "길이는 4~30초여야 합니다" 로 거절하게 해요. Higgsfield 에는 아무것도 가지 않아요.
오늘 영상 한도가 남아 있을 때 해야 해요 (한도가 찼으면 본문을 읽지 않고 429 로 답해요).

```js
var photo = 'data:image/png;base64,' + 'A'.repeat(13000000);   // 사진 한 장(10MB) 크기의 가짜 글자
await ask('/generate', { method: 'POST', body: JSON.stringify({ prompt: 'upload test', duration: 3, aspect_ratio: '16:9', resolution: '720p', images: Array(9).fill(photo) }) });
```

- [ ] 1~3분 안에 `400` 과 "길이는 4~30초여야 합니다." 가 나와요.
- [ ] 그동안 Railway 의 Metrics 에서 메모리가 얼마나 올라가는지 봐 둬요.
- [ ] `408`(너무 느린 업로드)이나 다른 오류가 나오면 그 내용을 개발 담당자에게 알려요.
- [ ] (개발 담당자) 반대로, **엉터리 통행증**으로 큰 본문을 보내면 본문을 다 받기 전에 바로 거절하는지 봐요. 진짜 통행증은 넣지 않아요.

  ```bash
  S=https://<서버 주소>
  M=https://hamkkebom.github.io
  head -c 60000000 /dev/zero | curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" \
    -X POST -H "Origin: $M" -H "Content-Type: application/json" -H "X-Helper-Token: not-a-pass" \
    --data-binary @- "$S/generate"
  ```

  15초 안에 (보통 몇 초) `401` 이 나와야 해요. 60MB 를 끝까지 올릴 만큼 오래 걸리거나 다른 숫자가 나오면 개발 담당자에게 알려요.

### 7단계. 돈이 드는 첫 확인 — 콘티 한 장

**계정 주인이 "해도 된다"고 분명히 말한 뒤에만** 해요. 크레딧이 조금 들어요.

```js
await ask('/storyboard/cost?aspect_ratio=16:9');   // 값만 물어요
await ask('/storyboard', { method: 'POST', body: JSON.stringify({ prompt: '흰 배경 위의 빨간 사과 한 개', aspect_ratio: '16:9' }) });   // 크레딧을 써요
await ask('/storyboard', { method: 'POST', body: JSON.stringify({ prompt: '흰 배경 위의 파란 컵 한 개', aspect_ratio: '16:9' }) });    // 두 번째는 429 여야 해요
await ask('/storyboard/list');
```

- [ ] 첫 번째는 `200` 과 작업 번호가 나와요.
- [ ] 두 번째는 `429` 와 "오늘 팀 전체가 만들 수 있는 콘티 수(1장)를 다 썼어요 …" 가 나와요.
- [ ] Higgsfield 사이트의 기록에 콘티가 **한 장만** 생겼어요.
- [ ] Railway 로그에 `create` 줄이 하나 있고, 거기에 프롬프트는 없어요.

### 8단계. 이틀 넘게 지켜보기

Higgsfield 로그인은 하루쯤마다 스스로 새로 고쳐져요. 서버에서 이것이 잘 되는지는 지켜봐야만 알 수 있어요.

- [ ] 48시간 넘게 그대로 두고, 하루에 두세 번 `/health` 가 `"ready":true` 인지 봐요.
- [ ] `await ask('/diag')` 의 `login.expiresInMin` 이 줄어들다가 다시 큰 수(하루쯤)로 돌아오면 새로 고쳐진 거예요. 이것을 **두 번** 볼 때까지 기다려요.
- [ ] 첫 번째로 새로 고쳐진 뒤에 한 번 Redeploy 해서, `existing login kept` → `login ready` 가 나오는지 봐요.
- [ ] 그동안 PC 도우미들의 로그인이 풀리지 않았는지 물어봐요.

중간에 S-4 가 뜨면 그 시각과 Railway 로그를 개발 담당자에게 알려 주세요. 이 설계가 버티는지를 가르는 가장 중요한 확인이에요.

### 9단계. 로그에 비밀이 없는지

서버 로그는 한 줄이 JSON 이라서, Railway 는 `msg` · `account` 같은 칸을 따로 나눠 보여 줘요. 그냥 글자로 찾으면 그 칸 안까지는 찾지 않을 수 있어요. 그래서 **먼저 「찾기가 칸 안까지 닿는지」** 부터 봐요.

Railway 의 로그 화면(Observability) 검색창에 아래를 **그대로** 하나씩 넣어요. `@*` 는 「모든 칸에서」, `~` 는 「이 글자가 들어 있는」이라는 뜻이에요 (대문자 · 소문자를 가려요). `@*` 를 넣으면 경고가 뜰 수 있는데 괜찮아요.

- [ ] 먼저 확인: `@*:~"@"` → `login ready` 줄이 나오고, 거기에 가려진 이메일(`te***@…` 모양)이 보여요.
      **이 줄이 나오지 않으면 검색이 칸 안까지 닿지 않는 거예요.** 아래 결과를 믿지 말고, 맨 아래의 터미널 방법으로 해요.
- [ ] `@*:~"mk1."` → 아무것도 나오지 않아요.
- [ ] `@*:~"eyJ"` → 아무것도 나오지 않아요.
- [ ] `@*:~"refresh"` → 긴 값이 붙어 있는 줄이 없어요 (낱말만 있는 줄은 괜찮아요).
- [ ] `@*:~"@"` → 가려진 이메일만 나와요. 온전한 이메일이 보이면 문제예요.

검색창이 이 글을 받지 않거나 먼저 확인이 안 되면, (개발 담당자) 터미널에서 Railway CLI 로 **수만** 세요. 로그 줄은 화면에 찍지 않아요.

```bash
L() { railway logs --since 3d --json; }   # 지금 배포의 지난 3일 로그 (앞선 배포는: railway logs <배포 id> --lines 5000 --json)
L | grep 'login ready' | grep -c '\*\*\*@'                              # 먼저 확인: 1 이상 (0 이면 로그를 못 가져온 거예요)
L | grep -c 'mk1\.'                                                    # 0
L | grep -c 'eyJ'                                                      # 0
L | grep -cE 'refresh[^,}]{40,}'                                       # 0 (긴 값이 붙은 refresh)
L | grep -cE '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]'              # 0 (가리지 않은 이메일. 가린 것은 세지 않아요)
```

### 10단계. 한도 올리기와 긴급 중지 연습

- [ ] 한도를 쓸 값으로 올렸어요 ([7](#7-한도-바꾸기)).
- [ ] `SEEDANCE_PAUSED=1` → Deploy → `/health` 에 `"problems":["paused"]` → 변수를 지우고 Deploy → `"ready":true`. 한 번 해 봤어요.
- [ ] 되돌리기 연습 ([4-3](#4-3-그-뒤로-코드를-고쳤을-때)): Deployments 에서 바로 앞 배포(`SEEDANCE_PAUSED=1` 이던 것)를 **Rollback** → `/health` 에 다시 `"problems":["paused"]` 가 보여요 (Rollback 은 변수도 그때 값으로 되돌려요) → Variables 에서 `SEEDANCE_PAUSED` 를 지우고 Deploy → `"ready":true`.
- [ ] 메이커 비밀번호가 짧은 숫자라면 길게 바꿨어요. 이 서버가 생기면 비밀번호 하나가 Higgsfield 크레딧(하루 한도까지)을 여는 열쇠가 돼요.
- [ ] 사용량 알림(이메일)이 걸려 있어요.

여기까지 끝난 뒤에야 메이커를 이 서버에 잇는 작업(다음 단계)을 시작해요.

## 10. 알려진 한계

### 알고 넘어가는 것

- **root 로 돌아요.** Railway 볼륨은 root 의 것이라서, 다른 사용자로 돌면 로그인 파일을 쓸 수 없어요. 이 컨테이너는 이 서버 하나만 돌려요. 나중에 줄일 빚으로 적어 둬요.
- **공용 비밀번호 하나예요.** 비밀번호를 아는 사람은 누구나 하루 한도까지 만들 수 있어요. 누가 만들었는지는 "어느 로그인(12시간짜리)이었는지"까지만 로그에 남아요 (통행증 지문 8자). 사람을 가려 주지는 않아요.
- **메이커의 비밀번호 칸은 휴대폰에서 숫자 자판으로 떠요.** 비밀번호가 짧은 숫자라면 여러 곳에서 나눠 맞혀 볼 수 있어요. 긴 비밀번호를 권해요. 휴대폰에서 글자를 넣게 하려면 메이커 화면도 고쳐야 해요 (이번 단계의 일이 아니에요).
- **사진이 서버를 거쳐 가요.** 참조 사진은 서버의 임시 자리에 잠깐 놓였다가 Higgsfield 로 올라가고, 요청이 끝나면 지워요. 볼륨에는 닿지 않아요. 저장하지 않아요.
- **콘티 목록은 최근 60장 안에서만 찾아요.** 팀 계정의 그림 기록 가운데 최근 60개 안에 있는, 이 서버로 만든 콘티만 보여요. 그보다 오래된 것은 Higgsfield 사이트에서 봐요.
- **Higgsfield 약관 2.4조 (계정 공유).** 약관은 계정과 로그인 정보를 남과 나누지 말라고 해요. 이 서버에서는 팀원이 로그인 값을 보지 못하지만, 여러 사람이 계정 하나의 크레딧을 쓰는 것은 같아요. 계정을 회사 이름으로 두고, Team 요금제(사람마다 자리)로 옮기거나 Higgsfield 에 이렇게 써도 되는지 글로 물어 답을 받아 두는 것을 권해요. 회사 밖 사람에게는 열지 않아요. (법률 조언이 아니에요.)
- **Supabase 가 멈추면 새로 로그인한 사람은 영상도 못 만들어요.** 이미 확인된 통행증은 최대 1시간까지 그대로 받아요.
- **Railway 는 초록인데 서버는 못 만들 때가 있어요.** `/health` 는 언제나 200 으로 답하고, Railway 는 배포할 때만 봐요. `"ready":true` 를 봐야 해요 ([3-4](#3-4-바꿀-때-알아-둘-것)).
- **배포하거나 변수를 바꿀 때마다 잠깐 멈춰요.** 볼륨 때문에 피할 수 없어요.
- **Higgsfield 프로그램은 1.1.20 에 묶여 있어요.** 더 새 판이 나와 있고, Higgsfield 가 언젠가 옛 판을 막을 수도 있어요. 올리는 법은 [부록](#부록-개발-담당자-메모)에 있어요.
- **볼륨 백업은 로그인을 되살리지 못해요.** 백업에서 되돌린 로그인 파일은 이미 지난 값이에요. 그때는 S-4 절차로 새로 만들어요. 백업으로 되살아나는 것은 오늘 만든 수와 작업 번호뿐이에요.
- **도우미에만 있는 기능은 서버에 없어요.** 다시 로그인, 계정 더하기 · 빼기, 연결하기 같은 요청에는 "팀 서버는 …" 으로 시작하는 안내(응답 코드 501)로 답해요. 계정 고르기는 서버에 계정이 둘 이상일 때만 돼요 (하나뿐이면 501). 「대사 교체」도 아직 없어요.
  이미지의 ffmpeg 는 아래 「앞 편 영상 이어 받기」에만 써요. 「대사 교체」에는 아직 쓰지 않아요.
- **앞 편 영상 이어 받기(`prev`).** 긴 노래 영상을 편으로 나눠 만들 때, `/generate` 에 `prev: { "job": "<앞 편 작업 번호>", "seconds": 15 }` 를 주면 서버가 그 앞 편 영상을 받아 끝 `seconds` 초(기본 15, 2~30 정수)를 ffmpeg 로 잘라 참조 영상(`--video-references`)으로 함께 넘겨요. 앞 편은 같은 Higgsfield 계정으로 이 서버에서 만든, 다 만들어진 영상이어야 해요.
  - 받기는 콘티 그림과 같은 검사(https 만 · 서버 안쪽 주소 금지 · 넘기기 두 번까지)를 거치고 75초 · 400MB 까지, 자르기는 60초까지예요 (작업 확인까지 더해도 답할 기한 200초 안). 기한이 지나면 자르던 ffmpeg 도 바로 멈춰요. 그 시간만큼 접수가 늦어지고 CPU 를 써서, 한 번에 둘까지만 해요 (셋째는 `busy`).
  - 받은 원본은 자른 즉시 지우고, 자른 영상은 요청이 끝나면 사진 · 노래와 함께 지워요. 볼륨에는 닿지 않아요.
  - 실패는 모두 Higgsfield 에 보내기 전에 나요 → 접수되지 않고 크레딧도 쓰이지 않아요. 값을 물을 때는 `/cost?videos=1` 이에요.
  - ffmpeg 가 켤 때 실행되지 않으면 `/health` 의 `features` 에 `prev-ref` 가 없어요. 메이커는 그것을 보고 `prev` 를 보낼지 정해요.
- **바탕 이미지(`node:24-bookworm-slim`)와 GitHub 검사의 `@v4` 도구는 지문(digest)으로 묶지 않았어요.** 일부러 그렇게 뒀어요. 보안 고침을 저절로 받는 대신, 어느 날 바뀐 판 때문에 빌드나 검사가 깨질 수 있어요. 그러면 그 로그를 보고 고쳐요. Higgsfield 프로그램만은 지문(sha256)으로 확인해요.

### 아직 확인하지 못한 것

숨기지 않고 적어요. 첫 배포 때 하나씩 확인하고 이 목록에서 지워 주세요.

1. **이미지를 한 번도 빌드하지 못했어요.** 이 일을 한 PC 에 Docker 가 없었어요. `Dockerfile` 의 모든 줄(프로그램 내려받기, 지문 확인, 압축 풀기, `higgsfield --version`, tini, ffmpeg 와 그 `libx264` 인코더)은 GitHub 의 첫 `server-check` 가 처음으로 증명해요. 실패하면 그 로그를 보고 고쳐야 해요.
2. **`server-check` 의 「이미지 켜 보기」도 진짜 Docker 로는 돌려 보지 못했어요.** 가짜 docker 로 흐름만 확인했어요.
3. **Supabase 함수의 바뀐 코드는 배포하지도, Supabase 에서 실행해 보지도 않았어요.** 같은 논리를 Node 로 옮겨 확인한 것이 전부예요. `config.toml` 이 실제 배포에서 Verify JWT 를 꺼 두는지는 [4-1](#4-1-supabase-함수)의 확인으로 봐야 해요.
4. **「서버용 로그인 만들기」 도구는 끝까지 돌려 본 적이 없어요.** 돌리면 진짜 로그인이 시작되기 때문에 문법과 부분 시험만 했어요. 클립보드에 담고 비우는 것, 클립보드 기록에 남지 않는 것, Higgsfield 프로그램이 임시 폴더에 로그인 파일을 만드는 것은 첫 실행에서 확인돼요.
5. **서버에서 로그인이 버티는지 몰라요.** 새로 만든 로그인이 Railway 의 서버(다른 나라의 데이터센터 주소)에서 하루마다 새로 고쳐지며 살아남는지는 확인된 적이 없어요. [9](#9-첫-배포-점검-순서)의 8단계로만 확정돼요. "로그인을 새로 고칠 때마다 옛 값이 죽는다"는 것도 짐작이에요.
   Hobby 요금제에서는 서버가 밖으로 나가는 주소가 고정되지 않아요 (고정 주소(Static Outbound IPs)는 Pro 요금제에만 있어요). 다시 켤 때 주소가 바뀌어도 Higgsfield 가 로그인을 의심하지 않는지도 몰라요.
6. **서버 코드는 가짜 Higgsfield 프로그램으로만 시험했어요.** 진짜 프로그램과 진짜 계정으로는 한 번도 돌리지 않았어요.
7. **Railway 에서 재 보지 못한 것**: 화면 이름과 순서, 로그 검색이 이 문서에 적은 대로 되는지, 다시 배포할 때 멈추는 시간, 120MB 가까운 요청이 Railway 를 지나는지(6단계), 큰 요청 때의 메모리.
   Railway 가 `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=200` 을 정말 지켜 200초까지 기다려 주는지도 아무도 본 적이 없어요. 첫 다시 배포 때 옛 배포 로그의 `stopped` 줄과 그 `waitedMs` 를 봐요 ([9](#9-첫-배포-점검-순서)의 5단계). 도는 일이 없으면 몇 초 만에 끝나는 게 정상이에요. 200초를 끝까지 본 것은 아니에요.
   그 밖에 Railway 문서만 보고 짐작한 것:
   - Railway 가 손님이 적어 보낸 `X-Real-IP` 를 지우고 진짜 주소로 덮어쓰는지 ([9](#9-첫-배포-점검-순서)의 3단계에서 11번 보내 봐요).
   - 서버는 `0.0.0.0`(IPv4)의 `PORT` 에서 받아요. Railway 의 상태 확인과 공개 주소가 이 자리로 잘 닿는지.
   - Railway 가 오래 걸리는 요청을 중간에 끊지 않는지. 만들기 접수는 Higgsfield 를 기다리느라 최대 200초쯤 걸릴 수 있어요 (큰 사진을 천천히 올리는 요청은 더 길어요).
   - 로그 검색이 JSON 줄의 칸(`msg`, `account` …) 안까지 찾는지 ([9](#9-첫-배포-점검-순서)의 9단계 「먼저 확인」).
   - 새 배포가 켜지지 않을 때(상태 확인 실패) 볼륨이 있는 서비스가 어떻게 되는지. 옛 서버가 다시 켜지는지, 멈춘 채로 남는지 ([4-3](#4-3-그-뒤로-코드를-고쳤을-때)).
   - Rollback 이 정말 변수까지 되돌리는지 ([9](#9-첫-배포-점검-순서)의 10단계 연습), Restart Policy 가 서버가 오류로 꺼질 때 다시 켜 주는지.
8. **비용.** 작은 서버 하나는 한 달에 1~2달러쯤으로 계산했어요 (Hobby 요금제에 들어 있는 5달러 안). 어림셈이에요.

---

## 부록. 개발 담당자 메모

### 지키는 규칙

- 설치하는 패키지가 없어요. Node 기본 기능만 써요 (Node 22 이상, 이미지는 24).
- `tools/hf-helper.mjs` 는 고치지 않아요. Windows 설치 프로그램이 그 파일의 지문을 확인해요 (`node tools/stamp-helper.mjs --check`).
- 서버는 Higgsfield 프로그램으로 로그인 · 로그아웃 · 작업공간 바꾸기를 하지 않아요. 작업공간은 실행할 때마다 환경 변수로 넘겨요.
- 로그와 답에 통행증, 토큰, 이메일 전체, 프롬프트를 넣지 않아요. 사용 기록은 `create` 줄 하나뿐이에요.
- `401` 은 통행증 문제에만 써요. Higgsfield 로그인 문제는 `503` 이에요 (메이커가 401 을 보면 다시 로그인하라고 하기 때문이에요).
- 이미지에 `/data` 를 만들지 않고, `VOLUME` 을 쓰지 않고, 비밀 값을 `ARG` 로 받지 않아요.

### 시험

```bash
node tools/stamp-helper.mjs --check    # 저장소 맨 위에서: 도우미 파일이 그대로인지
cd server && node --test "test/*.test.mjs"   # 서버 시험 (가짜 Higgsfield 프로그램으로). npm test 와 같아요
```

`test/helpers/` 의 파일은 시험이 아니라 시험이 쓰는 도구예요. 그래서 따옴표로 감싼 `"test/*.test.mjs"` 만 돌려요 (따옴표 안의 `*` 는 셸이 아니라 Node 가 펼쳐서 Windows 와 Linux 에서 똑같이 돼요). 인자 없이 `node --test` 만 쳐도 돌기는 하지만, 도구 파일까지 시험으로 세어서 수가 달라져요.

견주기 시험은 고치지 않은 도우미(`test/helpers/oracle.mjs` 가 가짜 프로그램과 함께 띄워요)와 서버에 같은 요청 묶음(`test/helpers/parity-cases.mjs`)을 보내, 상태 코드와 Higgsfield 프로그램에 넘기는 인자가 글자 하나 다르지 않은지 견줘요.

### GitHub 검사 (`.github/workflows/server-check.yml`)

`server/**`, `tools/hf-helper.mjs`, `supabase/**`, 이 워크플로 파일이 바뀐 푸시와 PR 에서 돌아요. 비밀 값을 쓰지 않아요.

- **시험** — 도우미 지문 확인, `node --test "test/*.test.mjs"` (맞는 파일이 하나도 없으면 실패), 운영 파일 규칙(프로그램 판 번호가 세 곳에서 같은지, `Dockerfile` 에 비밀 `ARG` 나 `VOLUME` 이 없는지, 로그인 도구가 UTF-8 BOM 인지, 줄바꿈(로그인 도구는 CRLF, `Dockerfile` 은 LF), 로그인 도구가 PATH 에서 `higgsfield.exe` 만 찾고 「higgsfield 」로 시작하는 줄로 프로그램을 확인하는지, `config.toml` 의 `verify_jwt = false`).
- **이미지 빌드와 켜 보기** — 이미지를 빌드하고 세 가지로 켜 봐요.
  1. 볼륨 없이 시험용 허용으로: `/health`, 통행증 없는 요청 401, 다른 출처 403, 프로그램 판, 멈추라는 신호에 15초 안에 깨끗이 꺼지는지
  2. 볼륨도 허용도 없이: S-1 이 나오고 아무것도 적지 않는지
  3. 볼륨을 붙여서: S-4 가 나오고 폴더 권한이 맞는지

  실패하면 컨테이너 로그와 받은 답을 보여 줘요.

Docker 가 있는 PC 에서는 같은 것을 손으로 해 볼 수 있어요. 로그인도 통행증도 필요 없어요.

```bash
docker build -t seedance-server ./server
docker run --rm -p 8080:8080 -e PORT=8080 -e SEEDANCE_ALLOW_EPHEMERAL=1 seedance-server
# 다른 창에서: curl -s http://127.0.0.1:8080/health   → "problems":["config"] (계정 변수가 없어서)
```

### 요청이 지나는 길

경로 확인 → 출처(Origin) 확인 `403` → 미리 묻기(OPTIONS) `204` → 서버에서 쓰지 않는 기능 `501` → 없는 경로 `404` → `/health` 는 여기서 언제나 `200` → 통행증 `401` / `503` → 준비 상태 `503` (S-번호) → 처리.

- 통행증은 머리말(`X-Helper-Token`)만 보고, 본문을 한 글자도 읽기 전에 확인해요.
- `/diag` 는 통행증만 맞으면 로그인이 풀려 있어도 답해요.
- 만들기는 「한도 확인 → 본문 읽기 → 같은 요청인지 → 검사 → 사진 저장 → (크레딧 확인) → 줄 서기 → 한도 올리기 + 실행」 순서예요. 한도는 프로그램을 띄우는 바로 그 순간에 올려요.
  이미 접수한 요청 번호(`X-Request-Id`, 경로마다 따로)를 다시 보내면 첫 한도 확인을 건너뛰고 그 요청의 답을 줘요. 한도가 막 찼어도 "다 썼어요" 가 아니라 접수된 작업 번호를 받아요.
- 만들기가 끝나면(성공이거나 결과를 모를 때) 그 목록의 기억(5초)을 버려요. 방금 만든 것이 「생성 결과」 · 콘티 목록에 바로 보여요.

### 볼륨 들여다보기

- Railway CLI 의 `railway ssh` 로 들어가요. `railway up` 은 쓰지 않아요.
- `credentials` 로 시작하는 파일은 열지도 복사하지도 않아요. `ls -la` 와 `df -h` 로 충분해요.
- `hf/credentials.json.lock` 은 지우지 않아요. Higgsfield 프로그램이 로그인을 새로 고칠 때 쓰는 잠금이에요.
- 2~4번 계정은 `hf-2` · `hf-3` · `hf-4` 폴더를 따로 써요 (`hf` 와 같은 모양). 오늘 만든 수와 작업 번호는 계정과 상관없이 `state.json` 하나에 있어요. 계정이 둘 이상이면 작업마다 `a` 칸(이메일의 sha256 앞 16자)으로 만든 계정을 적고, 고른 계정은 `active` 칸에 적어요 (1번 계정이면 적지 않아요).
- Higgsfield 프로그램을 손으로 실행하지 않아요. 특히 `auth login` · `auth logout` · `workspace set` 은 안 돼요.

### Higgsfield 프로그램 판 올리기

1. 새 판 릴리스의 `checksums.txt` 에서 `hf_<판>_linux_amd64.tar.gz` 의 sha256 을 가져와요.
2. 세 곳을 함께 고쳐요. 검사가 세 값이 같은지 봐요.
   - `server/Dockerfile` 의 `HF_CLI_VERSION` 과 `HF_CLI_SHA256`
   - `server/scripts/make-server-login.ps1` 의 `$CliVersion`
   - `.github/workflows/server-check.yml` 의 `HF_CLI_VERSION`
3. PC 도우미 설치 프로그램(`tools/install-helper.ps1`)도 1.1.20 을 고정하고 있어요. 서버만 올리면 「서버용 로그인 만들기」를 돌릴 PC 의 판이 달라서 도구가 멈춰요. 그 PC 의 프로그램을 같은 판으로 맞춰요.
4. `npm test` (= `node --test "test/*.test.mjs"`) → `server-check` 의 이미지 켜 보기 → 배포 → `/diag` 의 `cli.version` 확인.
5. 로그인 파일은 프로그램 판에 묶여 있을 수 있어요. 판을 올린 뒤에는 서버용 로그인을 새로 만들고, 하루를 넘겨 새로 고쳐지는지 봐요 ([9](#9-첫-배포-점검-순서)의 8단계).

### 파일 형식

- `scripts/make-server-login.ps1` 은 **UTF-8 (BOM 있음)** 이어야 해요. Windows PowerShell 5.1 은 BOM 없는 한글 파일을 잘못 읽어요. 검사가 BOM 을 확인해요.
- `scripts/make-server-login.cmd` 는 영문(ASCII)만 써요.
- 줄바꿈: 로그인 도구 두 파일은 CRLF, `Dockerfile` 은 LF 예요. 저장소의 `.gitattributes` 가 로그인 도구는 글자 그대로(`-text`), `Dockerfile` 은 LF(`eol=lf`)로 지켜요. 검사도 둘을 확인해요.
- 로그인 도구를 고친 뒤에는 **실행하지 말고** 문법만 확인해요 (실행하면 진짜 로그인이 시작돼요).

  ```powershell
  $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile("$PWD\server\scripts\make-server-login.ps1", [ref]$null, [ref]$errors)
  $errors.Count   # 0 이어야 해요
  ```

---

## 11. 완성본 굽기 (「✂ 편집」 탭)

메이커의 「✂ 편집」 탭에서 **🎬 완성본 굽기**를 누르면, 이 서버가 편집 문서대로 영상 한 편(mp4)을 구워 줘요.
Higgsfield 를 쓰지 않아서 **크레딧이 들지 않고 하루 한도에도 세지 않아요.** 서버의 ffmpeg 만 써요.

> **아직 실제 서버에서는 돌려 보지 않았어요.** 개발 PC(Windows · ffmpeg 8.1)에서 헐버트 이어보기 4차(3분 53초 · 1280×720)를
> CPU 2개로 65초에 구웠어요. 서버 이미지(Debian 의 ffmpeg · 나눔 글꼴)에서는 GitHub 의 `server-check` 가 이미지를 지을 때
> 1초짜리를 실제로 구워 보는 것(`src/edit-selftest.mjs`)이 첫 확인이에요.

흐름 (메이커가 알아서 해요):

1. `POST /edit/begin` — 편집 문서를 보내면 서버가 검사하고, 올려야 할 재료 목록을 답해요. 들리지 않는(소리 0) 재료는 목록에 없어요.
2. `POST /edit/asset?id=&n=` — 재료 파일을 하나씩 올려요. 서버는 파일 앞머리로 형식을 알아보고, 영상 · 소리 · 그림이 아니면 받지 않아요.
3. `POST /edit/start?id=` — 굽기 시작. 한 번에 하나만 굽고 나머지는 줄을 서요.
4. `GET /edit/status?id=` — 몇 % 구웠는지. `GET /edit/file?id=` — 다 구운 영상.

알아 둘 것:

- **한도** — 완성본 15분 · 4GB, 화면 한 변 1920, 조각 60개, 크기 배율 4배, 그림 한 변 8192, 재료 하나 600MB · 모두 합쳐 2GB. 한 사람이 동시에 2개, 서버 전체 6개까지 기억해요.
- **보관** — 올린 재료는 다 구우면 바로 지우고, 구운 영상은 1시간 뒤 지워요. 서버가 새로 켜지면(배포 포함) 굽던 것과 구운 것이 모두 사라져요. 그때는 메이커에서 다시 누르면 돼요.
- **저장 공간** — 볼륨(`/data`)이 아니라 임시 폴더를 써요. 서버의 임시 공간이 작으면 큰 편집은 실패할 수 있어요 (메이커에 「완성본을 굽지 못했어요」).
- **올리는 시간** — 재료 하나를 4분 45초 안에 다 올려야 해요. 인터넷이 느린 곳에서 수백 MB 짜리 재료는 실패할 수 있어요.
- **글꼴** — 서버에 있는 글꼴은 Pretendard(`fonts/`) · 나눔명조 · 나눔고딕이에요. 문서가 다른 글꼴(예: KoPub 바탕)을 쓰면 가까운 것으로 바꿔 굽고, 메이커가 무엇이 바뀌었는지 알려 줘요. 글꼴을 더하려면 `fonts/` 에 파일을 넣고 `src/edit-render.mjs` 의 `SERVER_FONTS` 에 이름을 더해요 (라이선스는 `fonts/NOTICE.md` 에 적어요).
- **로그** — `edit render` 한 줄에 길이 · 조각 수 · 크기 · 걸린 시간만 남겨요. 문서의 제목 · 자막 글은 적지 않아요.
- **개발 PC 에서** — `node src/edit-selftest.mjs` 로 이 PC 의 ffmpeg 가 구울 수 있는지 봐요. 글꼴 폴더를 따로 쓰려면 `SEEDANCE_EDIT_FONTS_DIR`.
