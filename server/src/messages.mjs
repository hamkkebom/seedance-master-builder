// 사용자에게 보이는 문장을 한곳에 모은다 — 코드(code) → 상태(status) · 문장(text) · 다시 누를 때까지 초(retryAfter)
// 문장 규칙: 쉬운 해요체로 「무슨 일이 났고 무엇을 하면 되는지」. 서버 안쪽 낱말(프로그램·변수·회사 이름)은 쓰지 않는다.
// 메이커는 error 문장을 그대로 보여 주고 code 로는 갈라 쓰지 않는다 — code 는 시험과 로그를 위한 이름이다.

export const MESSAGES = Object.freeze({
  origin: { status: 403, text: '메이커에서만 쓸 수 있어요.' },
  not_found: { status: 404, text: '없는 경로입니다.' },
  local_only_pair: { status: 501, text: '팀 서버는 연결하기가 필요 없어요. 메이커에 로그인만 하면 돼요.' },
  local_only_account: { status: 501, text: '팀 서버의 Higgsfield 계정은 관리자가 서버 설정에서 관리해요. 계정을 더하거나 다시 로그인하려면 관리자에게 말해 주세요.' },
  // 계정 고르기 (서버에 계정이 둘 이상일 때)
  account_unknown: { status: 404, text: '없는 계정이에요.' },
  account_busy: { status: 409, text: '지금 만들기 요청을 접수하고 있어요. 끝난 뒤 계정을 바꿔 주세요.' },
  account_check_first: { status: 409, text: '방금 요청이 접수됐는지 아직 확인하지 못했어요. 목록을 먼저 확인하고, 2분 뒤 계정을 바꿔 주세요.' },
  account_not_ready: { status: 409, text: '그 계정은 지금 쓸 수 없어요. 관리자에게 알려 주세요.' },
  account_save_failed: { status: 500, text: '고른 계정을 저장하지 못해 바꾸지 않았어요. 관리자에게 알려 주세요.' },
  account_changed: { status: 409, text: '접수하는 사이에 계정이 바뀌었어요. 접수되지 않았고 크레딧도 쓰이지 않았어요. 계정을 확인하고 다시 눌러 주세요.' },
  account_missing: { status: 409, text: '이것을 만든 Higgsfield 계정이 지금 서버에 없어요. 관리자에게 알려 주세요.' },
  draft_other_account: { status: 409, text: '이 초안은 다른 Higgsfield 계정({account})으로 만들었어요. 그 계정을 고른 뒤 확정해 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  // 사람별 계정: 마스터가 크레딧을 넣어 준 사람만 만든다
  account_none: { status: 403, text: '아직 쓸 수 있는 크레딧이 없어요. 마스터에게 크레딧을 넣어 달라고 해 주세요.' },
  account_gone: { status: 403, text: '마스터가 정해 준 Higgsfield 계정이 지금 서버에 없어요. 마스터에게 「쓸 계정」을 다시 정해 달라고 해 주세요.' },
  account_not_yours: { status: 403, text: '이 Higgsfield 계정은 쓸 수 없어요. 계정이 바뀌었을 수 있으니 다시 골라 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  account_choose: { status: 409, text: '어느 Higgsfield 계정으로 만들지 먼저 골라 주세요 (🎞 만든 영상 → 👤 내가 쓸 계정). 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  job_not_yours: { status: 403, text: '내가 쓸 수 없는 Higgsfield 계정으로 만든 것이라 가져올 수 없어요.' },
  admin_only: { status: 403, text: '마스터만 볼 수 있어요.' },
  user_limit_day: { status: 429, text: '오늘 내가 쓸 수 있는 크레딧({limit})을 넘어요 (지금까지 {used}). 내일 다시 만들거나 마스터에게 하루 한도를 늘려 달라고 해 주세요.' },
  user_limit_month: { status: 429, text: '이번 달 내가 쓸 수 있는 크레딧({limit})을 넘어요 (지금까지 {used}). 다음 달 1일에 새로 시작해요. 더 필요하면 마스터에게 추가 크레딧을 부탁해 주세요.' },
  usage_failed: { status: 500, text: '크레딧 사용 기록을 적지 못해 만들지 않았어요. 관리자에게 알려 주세요.' },
  // 401은 통행증 문제에만 쓴다 (다른 어떤 일에도 쓰지 않는다)
  pass_missing: { status: 401, text: '영상을 만들려면 메이커에 비밀번호로 로그인해 주세요.' },
  pass_expired: { status: 401, text: '로그인한 지 12시간이 지났어요. 다시 로그인해 주세요. 만들던 영상은 그대로 있어요.' },
  pass_invalid: { status: 401, text: '로그인 정보가 더는 맞지 않아요(비밀번호가 바뀌었을 수 있어요). 다시 로그인해 주세요.' },
  auth_unavailable: { status: 503, retryAfter: 60, text: '로그인 확인이 잠시 안 되고 있어요. 1분 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  busy: { status: 503, retryAfter: 30, text: '지금 다른 분의 요청을 처리하고 있어요. 30초쯤 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  not_ready: { status: 503, retryAfter: 15, text: '서버가 켜지는 중이에요. 잠시 뒤 다시 눌러 주세요.' },
  draining: { status: 503, retryAfter: 60, text: '서버를 새로 켜는 중이에요. 1분 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  paused: { status: 503, text: '지금은 관리자가 만들기를 잠시 멈춰 두었어요. 관리자에게 물어봐 주세요.' },
  no_volume: { status: 503, text: '서버 저장 공간이 연결되지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-1)' },
  state: { status: 503, text: '서버가 오늘 만든 수를 읽지 못해 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-2)' },
  config: { status: 503, text: '서버 설정이 덜 끝났어요. 관리자에게 알려 주세요. (안내 번호 S-3)' },
  hf_login: { status: 503, text: '서버의 Higgsfield 로그인이 풀렸어요. 관리자에게 알려 주세요. 다시 연결되면 바로 만들 수 있어요. (안내 번호 S-4)' },
  hf_account: { status: 503, text: '서버가 정해진 Higgsfield 계정이 아닌 계정에 연결돼 있어요. 관리자에게 알려 주세요. (안내 번호 S-5)' },
  hf_workspace: { status: 503, text: '서버가 쓸 Higgsfield 작업공간이 정해지지 않았어요. 관리자에게 알려 주세요. (안내 번호 S-6)' },
  program_missing: { status: 503, text: '서버에 Higgsfield 프로그램이 없어요. 관리자에게 알려 주세요. (안내 번호 S-7)' },
  auth_unsafe: { status: 503, text: '로그인 확인 서버가 올바르게 설정되지 않아 멈췄어요. 관리자에게 알려 주세요. (안내 번호 S-8)' },
  hf_unreachable: { status: 503, retryAfter: 60, text: 'Higgsfield와 연결이 잠시 안 되고 있어요. 1분 뒤 다시 눌러 주세요.' },
  hf_credits: { status: 402, text: 'Higgsfield 크레딧이 부족해요. 관리자가 충전한 뒤 다시 눌러 주세요.' },
  hf_error: { status: 502, text: 'Higgsfield가 요청을 받지 않았어요. 잠시 뒤 다시 눌러 주세요.' },
  unknown_state: { status: 504, text: '접수됐는지 확인하지 못했어요. 「만든 영상」에 새 영상이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.' },
  unknown_state_board: { status: 504, text: '접수됐는지 확인하지 못했어요. 콘티 목록에 새 그림이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.' },
  in_progress: { status: 409, text: '같은 요청을 이미 접수하고 있어요. 잠시 뒤 목록을 확인해 주세요.' },
  check_first: { status: 409, text: '방금 요청이 접수됐는지 확인하지 못했어요. 목록을 먼저 확인하고, 없으면 2분 뒤 다시 눌러 주세요.' },
  limit_video: { status: 429, text: '오늘 팀 전체가 만들 수 있는 영상 수({limit}개)를 다 썼어요. 내일 0시부터 다시 만들 수 있어요. 급하면 관리자에게 한도를 늘려 달라고 해 주세요.' },
  limit_seconds: { status: 429, text: '오늘 팀 전체 영상 길이 한도({limit}초 중 {used}초 사용)를 넘어요. 더 짧게 만들거나 내일 만들어 주세요.' },
  limit_board: { status: 429, text: '오늘 팀 전체가 만들 수 있는 콘티 수({limit}장)를 다 썼어요. 내일 0시부터 다시 만들 수 있어요. 급하면 관리자에게 한도를 늘려 달라고 해 주세요.' },
  limit_credits: { status: 429, text: '오늘 팀 전체 크레딧 한도({limit})를 넘어요. 내일 다시 만들거나 관리자에게 알려 주세요.' },
  job_too_costly: { status: 400, text: '이 설정은 한 번에 쓸 수 있는 크레딧({limit})을 넘어요. 길이나 해상도를 낮춰 주세요.' },
  save_failed: { status: 500, text: '오늘 만든 수를 기록하지 못해 만들지 않았어요. 관리자에게 알려 주세요.' },
  slow_upload: { status: 408, text: '사진을 올리는 데 너무 오래 걸렸어요. 인터넷 연결을 확인하고 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  board_not_ours: { status: 404, text: '메이커로 만든 콘티가 아니라서 가져올 수 없어요.' },
  // 앞 편 영상 이어 받기 (긴 노래 영상을 나눠 만들 때 — 서버에만 있다). 모두 띄우기 전에 난 일이라 접수되지 않았다
  prev_other_account: { status: 409, text: '앞 편 영상은 다른 Higgsfield 계정({account})으로 만들었어요. 그 계정을 고른 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  prev_fetch: { status: 502, text: '앞 편 영상을 받지 못했어요. 잠시 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  prev_cut: { status: 500, text: '앞 편 영상의 끝부분을 잘라 내지 못했어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  prev_unsupported: { status: 503, text: '이 서버는 아직 앞 편 영상을 이어 받을 수 없어요. 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  // 목소리 바꾸기 (만든 영상의 목소리를 새로 입힌다 — 서버에만 있다). 만들기 전에 난 일은 접수되지 않았다
  voice_other_account: { status: 409, text: '이 영상은 다른 Higgsfield 계정({account})으로 만들었어요. 그 계정을 고른 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  voice_unsupported: { status: 503, text: '이 서버는 아직 목소리를 바꿀 수 없어요. 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  voice_fetch: { status: 502, text: '원본 영상을 받지 못했어요. 잠시 뒤 다시 눌러 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  voice_cut: { status: 500, text: '원본 영상을 준비하지 못했어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요. 접수되지 않았고 크레딧도 쓰이지 않았어요.' },
  voice_not_ours: { status: 404, text: '메이커에서 목소리를 바꾼 영상이 아니라서 보여 줄 수 없어요.' },
  voice_show_fetch: { status: 502, text: '원본 영상이나 새 목소리를 받지 못했어요. 잠시 뒤 다시 눌러 주세요.' },
  // 완성본 굽기 (「✂ 편집」 탭) — 크레딧을 쓰지 않는다
  edit_unsupported: { status: 503, text: '이 서버는 아직 완성본을 구울 수 없어요. 관리자에게 알려 주세요.' },
  edit_busy: { status: 503, retryAfter: 60, text: '지금 굽고 있는 영상이 많아요. 앞의 것이 끝난 뒤 다시 눌러 주세요.' },
  edit_gone: { status: 404, text: '굽던 작업을 찾지 못했어요. 서버가 새로 켜졌거나 시간이 오래 지났어요. 「완성본 굽기」를 다시 눌러 주세요.' },
  edit_failed: { status: 500, text: '완성본을 굽지 못했어요. 재료 파일이 온전한지 확인하고 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요.' },
  edit_slow: { status: 500, text: '굽는 데 너무 오래 걸려 멈췄어요. 길이를 나눠 굽거나 잠시 뒤 다시 눌러 주세요.' },
  voice_merge: { status: 500, text: '새 목소리를 영상에 입히지 못했어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요.' },
  unknown_state_voice: { status: 504, text: '접수됐는지 확인하지 못했어요. 「만든 영상」에 새 목소리 변경본이 생겼는지 먼저 보고, 없을 때만 다시 눌러 주세요.' },
  internal: { status: 500, text: '서버에서 오류가 났어요. 잠시 뒤 다시 눌러 주세요. 계속되면 관리자에게 알려 주세요.' },
});

// 입력 검사 문장 — PC 도우미(tools/hf-helper.mjs)의 문장을 그대로 쓴다 (code 는 모두 bad_input)
export const INPUT = Object.freeze({
  bad_value: '값이 올바르지 않습니다.',
  too_big_video: '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진·영상은 하나씩 먼저 올려요.',
  too_big_board: '요청이 너무 큽니다. 페이지를 새로 고친 뒤 다시 해 주세요 — 큰 사진은 하나씩 먼저 올려요.',
  bad_json: '요청 본문이 JSON이 아니거나 너무 큽니다.',
  draft_id: '초안 번호가 올바르지 않습니다.',
  draft_missing: '확정할 초안을 찾지 못했어요.',
  draft_pending: '초안이 다 만들어진 뒤에 확정할 수 있어요.',
  prompt_empty: '프롬프트가 비어 있습니다.',
  prompt_long: '프롬프트가 너무 깁니다.',
  prompt_dash: '프롬프트는 -로 시작할 수 없습니다.',
  prompt_chars: '프롬프트에 쓸 수 없는 글자가 들어 있어요.',   // 서버에만 있는 검사 (글자 사이의 NUL)
  duration: '길이는 4~30초여야 합니다.',
  duration_wan: 'Happy Wan은 길이가 4~45초여야 합니다.',
  duration_kling: 'Kling 4.5는 길이가 4~45초여야 합니다.',
  resolution_kling: 'Kling 4.5는 480p와 1080p만 만들 수 있어요.',
  ratio: '허용되지 않은 화면 비율입니다.',
  resolution: '허용되지 않은 해상도입니다.',
  photo_type: '사진은 PNG·JPG·WEBP만 쓸 수 있어요.',
  photo_size: '사진 한 장은 30MB까지예요.',
  photo_broken: '사진 파일이 올바르지 않아요.',
  board_id: '콘티 번호가 올바르지 않습니다.',
  board_pending: '콘티가 다 그려진 뒤에 쓸 수 있어요.',
  board_fetch: '콘티 그림을 받지 못했어요.',
  board_big: '콘티 그림이 30MB를 넘어 참조로 쓸 수 없어요.',
  board_retry: '콘티 그림을 받지 못했어요. 잠시 뒤 다시 눌러 주세요.',   // 그림은 서버가 받는다 → 「인터넷 연결 확인」 대신
  board_prompt_empty: '콘티 프롬프트가 비어 있습니다.',
  board_prompt_long: '콘티 프롬프트가 너무 깁니다.',
  // 노래 조각 (서버에만 있는 칸 — 도우미는 노래를 받지 않는다)
  song_type: '노래 조각은 WAV 파일만 보낼 수 있어요.',
  song_size: '노래 조각은 15MB까지예요.',
  song_broken: '노래 조각 파일이 올바르지 않아요.',
  song_long: '노래 조각이 영상 길이보다 길어요.',
  song_frames: 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 노래를 함께 쓸 수 없어요.',
  // 앞 편 영상 (서버에만 있는 칸 — 도우미는 받지 않는다)
  prev_id: '앞 편 영상 번호가 올바르지 않습니다.',
  prev_seconds: '앞 편에서 가져올 길이는 2~30초여야 합니다.',
  prev_missing: '앞 편 영상을 찾지 못했어요. 「🎞 만든 영상」에 있는지 확인해 주세요.',
  prev_pending: '앞 편 영상이 아직 만들어지는 중이에요. 다 만들어진 뒤 다시 보내 주세요.',
  prev_extend_model: '앞 편 이어 만들기는 Muse Video 2에서만 돼요.',
  prev_extend_alone: '앞 편 이어 만들기에는 노래와 참고 영상을 함께 붙일 수 없어요.',
  prev_frames: 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 앞 편 영상을 함께 쓸 수 없어요.',
  // 완성본 굽기 (서버에만 있는 길)
  edit_shape: '편집 문서의 모양이 올바르지 않아요. 메이커를 새로고침한 뒤 다시 눌러 주세요.',
  edit_empty: '구울 것이 없어요. 영상이나 소리 조각을 먼저 놓아 주세요.',
  edit_long: '완성본은 15분까지 구울 수 있어요. 길이를 줄여 주세요.',
  edit_many: '조각이 너무 많아요. 조각 수를 줄여 주세요.',
  edit_size: '화면 크기는 한 변이 1920 이하여야 해요.',
  edit_doc_big: '편집 문서가 너무 커요. 조각 수를 줄여 주세요.',
  edit_id: '굽기 작업 번호가 올바르지 않습니다.',
  edit_order: '올릴 재료의 차례가 올바르지 않습니다.',
  edit_kind: '이 재료는 읽을 수 없는 형식이에요. 영상은 mp4 · webm, 소리는 mp3 · wav · flac · m4a · ogg, 그림은 png · jpg 를 써 주세요.',
  edit_big: '재료 하나는 600MB 까지 올릴 수 있어요.',
  edit_scale: '크기 배율은 4배까지 구울 수 있어요. 조각의 크기 배율을 줄여 주세요.',
  edit_image_big: '그림이 너무 커요. 한 변이 8192 이하인 그림을 써 주세요.',
  edit_total: '재료를 모두 합친 크기가 너무 커요. 쓰지 않는 조각을 빼거나 길이를 줄여 주세요.',
  edit_missing: '아직 올리지 않은 재료가 있어요. 다시 눌러 주세요.',
  edit_started: '이미 굽기 시작했어요.',
  edit_pending: '아직 굽는 중이에요. 다 구워진 뒤 받을 수 있어요.',
  // 참고 영상 (도우미 13판도 같은 문장)
  ref_video_type: '참고 영상은 MP4·MOV만 보낼 수 있어요.',
  ref_video_size: '참고 영상은 한 개 200MB까지예요.',
  ref_video_broken: '참고 영상 파일이 올바르지 않아요 (길이를 읽지 못했어요).',
  ref_video_length: '참고 영상은 한 개 2~45초여야 합니다.',
  ref_video_total: '참고 영상은 모두 합쳐 45초까지예요.',
  ref_video_frames: 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 참고 영상을 함께 쓸 수 없어요.',
  // 목소리 바꾸기 (서버에만 있는 길)
  ref_audio_type: '참고 소리는 WAV 파일만 보낼 수 있어요.',
  ref_audio_size: '참고 소리는 한 개 15MB까지예요.',
  ref_audio_length: '참고 소리는 한 개 2~45초여야 합니다.',
  ref_audio_total: '참고 소리는 노래까지 모두 합쳐 45초까지예요.',
  ref_audio_count: '참고 소리는 노래까지 10개까지예요.',
  ref_audio_frames: 'MAGI-2·Happy Wan은 첫 장면·끝 장면 사진과 참고 소리를 함께 쓸 수 없어요.',
  // Muse Video 2 공식 한도 (dev.meta.ai/docs/muse-video · Higgsfield 모델 표): 참고 영상 5개 · 한 개 4초 이상 · 앞 편 영상까지 모두 30초 · 참고 소리 5개
  ref_video_length_muse: '참고 영상은 한 개 4초 이상이어야 합니다 (Muse Video 2).',
  ref_video_total_muse: 'Muse Video 2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.',
  ref_audio_count_muse: '참고 소리는 노래까지 5개까지예요 (Muse Video 2).',
  // MAGI-2 공식 한도 (Higgsfield 모델 표, 2026-12-22): 참고 영상 · 참고 소리 5개씩 · 한 개 2~30초 · 모두 30초
  ref_video_length_magi: '참고 영상은 한 개 2~30초여야 합니다 (MAGI-2).',
  ref_video_total_magi: 'MAGI-2는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.',
  ref_audio_length_magi: '참고 소리는 한 개 2~30초여야 합니다 (MAGI-2).',
  ref_audio_total_magi: 'MAGI-2는 참고 소리를 노래까지 모두 합쳐 30초까지 받아요.',
  ref_audio_count_magi: '참고 소리는 노래까지 5개까지예요 (MAGI-2).',
  // Seedance 2.5 공식 한도 (docs.volcengine.com/docs/ark/seedance-2-5-and-2-6, 2026-12-22 확인): 참고 영상 · 참고 소리 한 개 2~30초 · 종류마다 모두 30초
  ref_video_length_seedance: '참고 영상은 한 개 2~30초여야 합니다 (Seedance 2.5).',
  ref_video_total_seedance: 'Seedance 2.5는 참고 영상을 앞 편 영상까지 모두 합쳐 30초까지 받아요.',
  ref_audio_length_seedance: '참고 소리는 한 개 2~30초여야 합니다 (Seedance 2.5).',
  ref_audio_total_seedance: 'Seedance 2.5는 참고 소리를 노래까지 모두 합쳐 30초까지 받아요.',
  // 모르는 모델은 Seedance 로 바꿔 만들지 않는다 (도우미 15판도 같은 문장)
  model_unknown: '모르는 영상 모델이에요. 메이커를 새로고침한 뒤 모델을 다시 골라 주세요.',
  prompt_long_magi: '프롬프트가 너무 깁니다 (MAGI-2는 15,000자까지).',
  prompt_long_muse: '프롬프트가 너무 깁니다 (Muse Video 2는 32,000자까지).',
  // Kling 4.5 Preview (Higgsfield 모델 표, 2026-12-22): 참고 영상 · 참고 소리 칸이 없다
  prompt_long_kling: '프롬프트가 너무 깁니다 (Kling 4.5는 32,000자까지).',
  kling_prev: 'Kling 4.5는 앞 편 영상을 받지 않아 이어 만들 수 없어요. 이어 만들려면 Happy Wan을 골라 주세요.',
  kling_video: 'Kling 4.5는 참고 영상을 받지 않아요. 참고 영상을 빼거나 Happy Wan을 골라 주세요.',
  kling_audio: 'Kling 4.5는 노래와 참고 소리를 받지 않아요. 소리를 빼거나 Happy Wan을 골라 주세요.',
  upload_gone: '먼저 올려 둔 파일이 사라졌어요. 다시 눌러 주세요 — 파일을 새로 올려요.',
  voice_samples: '목소리 견본을 쓸 수 없어요. 견본을 다시 만들어 주세요.',
  voice_sample_pending: '목소리 견본이 아직 만들어지는 중이에요.',
  voice_prompt_long: '목소리 프롬프트가 너무 길어요 (10,000자까지).',
  voice_id: '원본 영상 번호가 올바르지 않습니다.',
  voice_missing: '원본 영상을 찾지 못했어요. 「🎞 만든 영상」에 있는지 확인해 주세요.',
  voice_pending: '영상이 다 만들어진 뒤에 목소리를 바꿀 수 있어요.',
  voice_long: '6분이 넘는 영상은 목소리를 바꿀 수 없어요.',
  voice_audio_pending: '새 목소리가 아직 만들어지는 중이에요. 다 만들어진 뒤 다시 눌러 주세요.',
});
export const photoCountText = (max) => `참조 사진은 ${max}장까지예요.`;
export const refVideoCountText = (max) => `참고 영상은 ${max}개까지예요.`;

// 관리자용 한 줄 처방 — /diag 에만 나온다 (README의 같은 번호 절을 가리킨다)
export const FIXES = Object.freeze({
  no_volume: 'Railway 서비스에 볼륨을 붙이고 다시 배포하세요 (README S-1)',
  state: '볼륨의 state.json · state.json.bak 과 hf/seed-history.json 을 확인하세요 (README S-2)',
  config: '서버 변수(SEEDANCE_HF_ACCOUNT · MAKER_AUTH_URL · 한도 숫자)를 고치고 다시 배포하세요 (README S-3)',
  hf_login: 'PC에서 「서버용 로그인 만들기」를 실행해 새 값을 HIGGSFIELD_CREDENTIALS_JSON 에 넣고 다시 배포하세요 (README S-4)',
  // 변수 쪽이 틀렸을 수도 있다 → 멀쩡한 로그인을 다시 만들기 전에 이메일부터 보게 한다
  hf_account: 'SEEDANCE_HF_ACCOUNT 의 이메일이 맞는지 먼저 확인하세요. 맞다면 그 계정으로 서버용 로그인을 다시 만드세요 (README S-5)',
  hf_workspace: 'SEEDANCE_HF_WORKSPACE 에 아래 workspaces 의 이름이나 id 를 넣고 다시 배포하세요 (README S-6)',
  program_missing: '이미지를 다시 빌드해 Higgsfield 프로그램이 들어 있는지 확인하세요 (README S-7)',
  auth_unsafe: 'Supabase 함수의 비밀 값(MAKER_PASSWORD · DEEPSEEK_API_KEY)이 들어 있는지 확인하세요 (README S-8)',
  hf_unreachable: 'Higgsfield 쪽 연결 문제예요. 서버가 스스로 다시 확인합니다.',
  not_ready: '켜지는 중이에요. 1분 안에 끝나요.',
  draining: '새 배포로 바뀌는 중이에요.',
  paused: 'SEEDANCE_PAUSED 변수를 지우고 다시 배포하면 풀려요.',
});

// n번 계정의 처방: 변수 이름에 _n 을 붙이고 로그인 폴더는 hf-n 으로 (1번은 그대로)
export function fixFor(code, n = 1) {
  const text = FIXES[code] || '';
  if (!text || n === 1) return text;
  return text.replace(/\b(HIGGSFIELD_CREDENTIALS_JSON|SEEDANCE_HF_ACCOUNT|SEEDANCE_HF_WORKSPACE)\b/g, `$1_${n}`)
    .replace('「서버용 로그인 만들기」를 실행해', `「서버용 로그인 만들기」를 ${n}번 계정으로 실행해`)
    .replace('hf/seed-history.json', `hf-${n}/seed-history.json`);
}

// 사용자에게 그대로 보여도 되는 오류 — 파이프라인이 status · code · 문장으로 답한다
export class AppError extends Error {
  constructor(code, status, text, retryAfter = 0) {
    super(text);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export const textOf = (code) => (MESSAGES[code] ? MESSAGES[code].text : '');

// 목록의 코드로 오류를 만든다 (던지는 것은 부르는 쪽). vars = 문장의 {limit}·{used}, detail = Higgsfield가 한 말 한 줄
export function fail(code, vars = {}, detail = '') {
  const known = Object.hasOwn(MESSAGES, code) ? code : 'internal';
  const entry = MESSAGES[known];
  let text = entry.text.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));
  if (detail) text += ` (원문: ${detail})`;
  return new AppError(known, entry.status, text, entry.retryAfter || 0);
}

// 입력 검사 오류 — 상태 번호는 도우미와 같게(400 · 409 · 413 · 502) 부르는 쪽이 정한다
export const badInput = (status, text) => new AppError('bad_input', status, text);
