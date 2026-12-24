// 영상 모델 표 — 모델 하나 = 한 줄. 길이 · 글자 수 · 해상도 · 참조의 공식 한도를 이 파일 한 곳에만 적는다.
// 메이커(seedance-master-builder.html 의 window.SeedanceModels)와 PC 도우미(tools/hf-helper.mjs 의 MODEL_SPECS)는 따로 도는 프로그램이라
// 표가 하나씩 더 있다. 셋이 다르면 maker-tests/specs/one-source.spec.js 가 어느 모델의 어느 칸인지 알려 주며 실패한다.
// 새 모델을 넣는 차례는 CLAUDE.md 「새 영상 모델」.
import { INPUT } from './messages.mjs';

export const MODEL = 'seedance_2_5';   // model 칸을 안 보냈을 때 (모델이 하나뿐이던 때의 요청) · 초안 확정
// muse_video_2_0 = Muse Video 2 (Meta). Higgsfield 모델 표(2026-12-20 확인)의 인자는 mode · duration(4~30초) · 화면 비율이다 —
//   해상도(언제나 720p) · 소리 켜기(언제나 켜짐) 칸이 없어 --resolution · --generate_audio 를 보내지 않는다. 첫·끝 장면 칸도 없어
//   두 장은 참조 사진으로 보낸다 (메이커 글이 「@Image1 로 열고 @Image2 로 끝난다」고 적는다 — Meta 공식 가이드의 keyframe 쓰는 법)
//   mode 는 기본 generate. 앞 편을 이어 만들 때만 video_extend (앞 편 전체를 소리까지 보내고 새 부분만 받는다)
export const MUSE = 'muse_video_2_0';
// kling_4_5_preview = Kling 4.5 Preview. Higgsfield 모델 표와 값 묻기(2026-12-22 확인): 3~45초 · 480p/1080p 만(720p 는 거절) · 소리는 언제나 켜짐
//   (--generate_audio 를 보내면 거절한다) · 참조 사진 10장 · 첫·끝 장면은 참조 사진과 따로 · 참고 영상 · 참고 소리 칸이 없다 → 노래 · 앞 편 이음 · 카메라 클립도 못 붙인다.
//   초안 칸도 있지만 480p 와 같은 값이라 쓰지 않는다
export const KLING = 'kling_4_5_preview';
export const MAX_IMAGES = 50;

const RESOLUTIONS = Object.freeze(['480p', '720p', '1080p']);
const NO_LIMIT = Object.freeze({ range: Object.freeze([0, Infinity]), total: Infinity });
// Seedance 만 초안 · omni_reference 가 있다. 나머지는 첫·끝 장면 사진을 참조(사진 · 노래 · 영상)와 함께 받지 않는다
//   max = 한 번에 만드는 길이(초, Higgsfield CLI 가 그 넘게는 거절한다) · durationText = 길이가 틀렸을 때의 글
//   chars = 프롬프트 글자 수 · charsText = 넘었을 때의 글
//   resolutions = 받는 해상도 · resolution = 안 적었을 때 · fixedRes = 언제나 이 해상도 (보낸 값을 보지 않는다)
//   images = 참조 사진 수 · videos · audios: max = 개수 (영상은 앞 편 영상까지, 소리는 노래 조각까지) · range = 한 개의 [최소, 최대] 초 · total = 모두 합친 초
//   Infinity = 공식 표에 그 한도가 없다 — 지어내지 않는다
// 근거 — 참조 한도: Higgsfield 모델 표 (2026-12-22 확인). 그 밖에
//   Seedance 2.5 의 길이 한도는 Higgsfield 표에 없고 만든 곳의 사용 설명에 있다 (docs.volcengine.com/docs/ark/seedance-2-5-and-2-6, 2026-12-22 확인): 한 개 2~30초 · 종류마다 모두 30초.
//     글자 수의 공식 한도는 찾지 못했다 — 25,000자는 처음부터 이 서버가 받던 만큼이다
//   MAGI-2 15,000자: open.higgsfield.ai/models/sand/magi-2 · platform.sand.ai/docs/create-generation (2026-12-22 확인). 언제나 1080p · 자동 보강 끔
//   Happy Wan 25,000자 · 소리 「모두 합쳐 45초」: 제작사 안내 skills/happywan-pe/SKILL.en.md 「Audio | Up to 10 clips, 2–45 seconds each and 45 seconds total」
//   Muse 32,000자: Higgsfield 블로그 「Muse 2.0 on Higgsfield」 설정 표 (2026-12-16). 참고 소리는 개수 한도만 있다 (dev.meta.ai/docs/muse-video)
//   Kling 의 공식 한도는 글자가 아니라 16,000토큰이다 (영어 약 64,000자). PC 도우미의 명령줄(윈도 32,767자)에 들어가는 32,000자로 둘을 맞춘다
export const MODEL_SPECS = Object.freeze({
  [MODEL]: {
    max: 30, durationText: INPUT.duration, chars: 25000, charsText: INPUT.prompt_long, resolutions: RESOLUTIONS, resolution: '720p', fixedRes: '', images: 30,
    videos: { max: 10, range: [2, 30], total: 30, lengthText: INPUT.ref_video_length_seedance, totalText: INPUT.ref_video_total_seedance },
    audios: { max: 10, range: [2, 30], total: 30, lengthText: INPUT.ref_audio_length_seedance, totalText: INPUT.ref_audio_total_seedance },
  },
  magi_2: {
    max: 30, durationText: INPUT.duration, chars: 15000, charsText: INPUT.prompt_long_magi, resolutions: RESOLUTIONS, resolution: '1080p', fixedRes: '1080p', images: 10,
    videos: { max: 5, range: [2, 30], total: 30, lengthText: INPUT.ref_video_length_magi, totalText: INPUT.ref_video_total_magi },
    audios: { max: 5, range: [2, 30], total: 30, lengthText: INPUT.ref_audio_length_magi, totalText: INPUT.ref_audio_total_magi, countText: INPUT.ref_audio_count_magi },
  },
  happy_wan: {
    max: 45, durationText: INPUT.duration_wan, chars: 25000, charsText: INPUT.prompt_long, resolutions: RESOLUTIONS, resolution: '720p', fixedRes: '', images: MAX_IMAGES,
    videos: { max: 10, range: [2, 45], total: 45, lengthText: INPUT.ref_video_length, totalText: INPUT.ref_video_total },
    audios: { max: 10, range: [2, 45], total: 45, lengthText: INPUT.ref_audio_length, totalText: INPUT.ref_audio_total },
  },
  [MUSE]: {
    max: 30, durationText: INPUT.duration, chars: 32000, charsText: INPUT.prompt_long_muse, resolutions: RESOLUTIONS, resolution: '720p', fixedRes: '720p', images: 20,
    videos: { max: 5, range: [4, 30], total: 30, lengthText: INPUT.ref_video_length_muse, totalText: INPUT.ref_video_total_muse },
    audios: { max: 5, ...NO_LIMIT, countText: INPUT.ref_audio_count_muse },
  },
  [KLING]: {
    max: 45, durationText: INPUT.duration_kling, chars: 32000, charsText: INPUT.prompt_long_kling, resolutions: Object.freeze(['480p', '1080p']), resolution: '1080p', fixedRes: '', images: 10,
    videos: { max: 0, ...NO_LIMIT }, audios: { max: 0, ...NO_LIMIT },   // 영상 · 소리는 checkKling 이 까닭을 알리며 거절한다
  },
});
