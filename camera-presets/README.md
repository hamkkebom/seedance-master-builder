# 🎥 카메라 프리셋 137개

「💬 글로 시작」에서 「🎬 마무리」를 누르면 프롬프트를 쓰기 전에 AI가 주요 장면마다 후보를 추천하고 사람이 고른다 (한 편의 참고 영상 한도를 넘으면 덜 중요한 장면부터 비우고 알린다). 고른 구도를 알고 프롬프트를 쓰고, 영상을 만들 때 그 장면이 있는 편에 **참고 영상**으로 붙이는 카메라 움직임 · 구도 클립이다.
클립은 줄무늬 캡슐(사람 대신 세운 것)과 단순한 배경만 나오는 3D 블록아웃이라, 프롬프트에는 「이 영상의 카메라 움직임 · 구도만 참고하고 그 안의 것은 따르지 말라」는 한 줄이 함께 간다. 줄의 꼴은 도구마다 그 공식 문서를 따른다 (메이커의 `lineFor`).

## 출처 · 라이선스

- 원본: <https://github.com/sirioberati/ai-filmmaking-camera-control-seedance-2-5> (`templates/<id>/`), 커밋 `602aa2348b0ae67589ce533fff571adced724811` (2026-11-07), 2026-12-22에 받음
- 라이선스: **MIT** — Copyright (c) 2026 Sirio Berati. 전문은 이 폴더의 [`LICENSE`](LICENSE). 사장님이 우리 저장소에 복사하는 것을 승인했다 (2026-12-22)
- 받은 것: 템플릿마다 `pill.mp4`(참고 영상) · `poster.jpg`(미리 보기 그림)만. 코드 · 프롬프트 · 결과 영상은 받지 않았다
- `index.json`: 템플릿 폴더의 `README.md`에 적힌 이름 · What it says · Use it for · Avoid를 그대로 옮기고, `seconds`는 받은 `pill.mp4`의 길이(ffprobe)를 쟀다. 한국어 이름 · 한 줄 설명(`ko` · `koDesc`)은 우리가 붙였다
- 원본의 이름 오류: `STORY03-TheGap`은 원본 README · 목록 모두 이름이 「Dive to the shutter」(STORY02의 이름)로 되어 있다. id대로 「The gap」으로 고쳤다
- 원본의 설명 오류: `STORY03-TheGap`의 What it says · Use it for · Avoid도 STORY02 것을 그대로 옮겨 둔 것이다. 그래서 **AI가 고르는 목록에서는 뺐다** (메이커의 `NOT_FOR_AI`). 「바꾸기」 창에서 손으로는 고를 수 있다

## 원본 NOTICE.md에서 (이 클립에 걸리는 것)

원본 `NOTICE.md`의 첫 줄: "The MIT licence in `LICENSE` covers the code, prompts, notes and the pill clips made for this repo." — 우리가 받은 `pill.mp4`는 이 MIT 범위에 든다. 아래는 그 클립이 만들어진 방식에 관한 원본의 안내다 (원문 그대로):

> **Remotion** 4.0.522 renders every clip. Remotion is free for individuals, for for-profit organisations with up to 3 employees, and for non-profits. A for-profit organisation above that size needs Remotion's company licence. Read https://www.remotion.dev/license before you use this engine at work. This repo does not grant you Remotion rights.

> `engine/cinematic/src/kit/filmpaths.json` holds 33 camera moves of 3 to 8 seconds, normalised and relative to the actor. They were distilled from the E.T. dataset (camera trajectories estimated from film clips). The dataset's code and data repositories are marked MIT, and its paper states no further data licence. The clips it was estimated from are copyrighted films. This repo ships only the distilled curves, with the source ids and captions kept for attribution, and no frames, meshes or raw trajectories. If you plan to ship a product, check the dataset's terms yourself.

> The famous-shot templates (the 360 booth, the walk away from the explosion, the leap of faith, the Peter Pan flight and others) are rebuilt from measurements of public reference clips. The repo ships no frames of those clips, only our own pill blockouts and notes.
>
> Film names appear only to say what a template imitates. They are trademarks of their owners.

우리는 Remotion 엔진을 쓰지 않는다 (다 렌더된 클립만 받았다). 렌더 엔진을 직접 돌릴 때만 Remotion 라이선스가 걸린다.

**아직 열린 확인 — E.T. dataset NOTICE**: 우리는 `filmpaths.json`(E.T. dataset에서 뽑은 카메라 곡선)도 렌더 엔진도 싣지 않고, 그 곡선으로 렌더된 일부 클립만 싣는다. 원본은 클립을 MIT 범위로 두지만, 그 곡선의 바탕인 데이터셋 조건(「제품을 낼 계획이면 데이터셋 조건을 직접 확인하라」)은 아직 우리가 확인하지 않았다 — 팀 밖에 내기 전에 확인할 것.

메이커의 「바꾸기」 창 아래에는 출처 한 줄을 늘 보인다: 「출처: Sirio Berati, ai-filmmaking-camera-control-seedance-2-5 (MIT)」.

## 모양

```
camera-presets/
  LICENSE          원본 MIT 라이선스 전문
  README.md        이 글
  index.json       { source, licence, families: { ACT: { en, ko } … }, presets: [{ id, family, name, ko, koDesc, says, use, avoid, seconds, span? }] }
  <id>/pill.mp4    참고 영상 (4~30초)
  <id>/poster.jpg  미리 보기 그림
```

메이커(`seedance-master-builder.html`)는 `index.json`과 같은 목록을 글 안에 들고 있다 (파일로 연 페이지에서도 목록이 보이게). 목록을 바꾸면 둘 다 바꾼다 — 시험(`maker-tests/specs/camera-presets.spec.js`)이 둘이 같은지 본다.

## span — 볼 구간

`span: [몇 초부터, 몇 초까지]`는 클립에서 카메라가 실제로 움직이는 곳이다 (클립 속의 초). 멈춘 구도는 어느 때나 같으므로 3초만 짚는다. 클립은 자르지 않고 통째로 붙이고, Happy Wan · Seedance 글에서 「1–7초의 카메라만」처럼 짚는 데만 쓴다.
없는 것은 전체를 본다 — 여러 컷(SC · STORY · SHOW), 처음부터 끝까지 움직이는 것, 뺄 곳이 1초가 안 되는 것.
`python tools/camera-spans.py`가 재서 견주고, `--write`를 붙이면 `index.json`과 메이커 안의 목록에 같이 적는다 (ffmpeg 필요).

## words.json

137개 구도의 카메라 설명(렌즈 · 크기 · 움직임)을 원본 저장소의 템플릿별 README 「Camera numbers」에서 옮긴 것 (2026-12-22, 라이선스 같음 — MIT). 참고 영상을 받지 않는 Kling 4.5 가 구도를 글로 적을 때만 쓴다.
