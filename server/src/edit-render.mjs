// 편집 문서(maker-edit) → ffmpeg 한 번 실행. 메이커 「✂ 편집」 탭의 미리보기와 같은 규칙으로 완성본을 굽는다.
//   · 여기는 계산만 한다 (파일 · 프로그램을 건드리지 않는다) — 문서 검사(readDoc) · 올린 파일 알아보기(sniff) · 실행 인자와 자막 파일 만들기(buildRender)
//   · 문서는 메이커가 보낸 것이라도 믿지 않는다: 숫자 · 개수 · 길이를 모두 다시 검사한다
//   · 파일 이름은 서버가 붙인 것만 쓴다 (문서의 이름 · 경로는 실행 인자에 들어가지 않는다). 프로그램은 작업 폴더에서 띄우고 이름은 모두 그 폴더 기준이다
//   · 그리는 규칙 (메이커 미리보기와 같게):
//       영상 · 그림 = 화면에 맞춰 넣고(contain) 크기 배율을 곱한 뒤 가운데를 (x, y)에 둔다. 앞 줄이 위에 그려진다
//       글자 = 가운데가 (x, y). 크기는 화면 높이의 %, 테두리는 글자 크기의 배수(절반이 글자 밖으로 나온다)
//       소리 = 조각 크기 × 줄 크기 (0 ~ 2). 영상 줄의 조각은 그 영상의 소리를 낸다. 모두 더한 뒤 넘치는 것만 누른다
import { badInput, INPUT } from './messages.mjs';

export const EDIT_LIMITS = Object.freeze({
  seconds: 900,          // 완성본 길이 (15분)
  side: 1920,            // 화면 한 변
  fps: 60,
  tracks: 24,
  media: 60,             // 영상 · 소리 · 그림 조각 (조각 하나가 입력 하나다 — 입력마다 메모리를 쓴다)
  scale: 4,              // 크기 배율 (메이커는 10까지 받지만, 굽는 프로그램은 화면의 배율² 만큼 메모리를 쓴다)
  imageSide: 8192,       // 그림 한 변 (작은 파일이 아주 큰 그림으로 풀리는 것을 막는다)
  outBytes: 4 * 1024 * 1024 * 1024,   // 구운 영상
  texts: 1000,           // 자막 · 글자 조각
  textChars: 2000,       // 글자 조각 하나
  assetBytes: 600 * 1024 * 1024,
  jobBytes: 2 * 1024 * 1024 * 1024,
  docBytes: 512 * 1024,
});
export const DEFAULT_STYLE = Object.freeze({ font: 'Pretendard', weight: 500, size: 4.6, color: '#ffffff', outline: 0.12, outlineColor: '#000000', shadow: true });
// 서버 이미지에 들어 있는 글꼴 (Dockerfile). 문서가 다른 글꼴을 쓰면 가까운 것으로 바꾸고 무엇을 바꿨는지 답에 적는다
export const SERVER_FONTS = Object.freeze(['Pretendard', 'NanumMyeongjo', 'NanumGothic']);
// 글꼴마다 「줄 높이 ÷ 글자 크기」 — 자막 형식(ASS)의 크기는 줄 높이라서, 화면의 글자 크기와 맞추려면 곱해 준다
const LINE_RATIO = Object.freeze({ pretendard: 1.193, nanummyeongjo: 1.15, nanumgothic: 1.15 });
const MIN_DUR = 0.05;
const AUDIO_RATE = 48000;

const TEXT = Object.freeze({ shape: INPUT.edit_shape, empty: INPUT.edit_empty, long: INPUT.edit_long, many: INPUT.edit_many, size: INPUT.edit_size });
const bad = (text) => badInput(400, text);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const r3 = (v) => Math.round(v * 1000) / 1000;

function num(v, min, max, fallback) {
  if (v === undefined || v === null) { if (fallback === undefined) throw bad(TEXT.shape); return fallback; }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(TEXT.shape);
  return v;
}
const color = (v, fallback) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback);
const fontKey = (name) => String(name).toLowerCase().replace(/[\s_-]+/g, '');

// 글꼴 이름 → 서버에 있는 글꼴. families = 쓸 수 있는 글꼴 이름들
export function pickFont(name, families = SERVER_FONTS) {
  const raw = typeof name === 'string' ? name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 60) : '';
  const want = fontKey(raw);
  const hit = families.find((f) => fontKey(f) === want);
  if (hit) return hit;
  const serif = /batang|myeongjo|myungjo|serif|바탕|명조/i.test(raw) && !/sans/i.test(raw);
  const pick = (re) => families.find((f) => re.test(f));
  return (serif && pick(/myeongjo|batang|serif/i)) || pick(/pretendard/i) || families[0];
}

function readStyle(base, raw) {
  const s = { ...base };
  if (raw === undefined || raw === null) return s;
  if (!isObject(raw)) throw bad(TEXT.shape);
  if (raw.font !== undefined) s.font = String(raw.font).slice(0, 80);
  if (raw.weight !== undefined) s.weight = num(Number(raw.weight), 100, 900);
  if (raw.size !== undefined) s.size = num(raw.size, 0.5, 60);
  if (raw.color !== undefined) s.color = color(raw.color, s.color);
  if (raw.outline !== undefined) s.outline = num(raw.outline, 0, 1);
  if (raw.outlineColor !== undefined) s.outlineColor = color(raw.outlineColor, s.outlineColor);
  if (raw.shadow !== undefined) s.shadow = !!raw.shadow;
  return s;
}

// 본문(Buffer) → 굽기 계획. 잘못된 문서는 400.
// → { width, height, fps, total, assets: [{ id, kind, name, hasAudio }], visuals: [...], sounds: [...], texts: [...] }
//   visuals 는 아래에 깔리는 것부터(뒤 줄 → 앞 줄), sounds 는 소리가 나는 조각만, assets 는 실제로 쓰이는 재료만 (올릴 차례대로)
export function readDoc(raw) {
  let doc;
  try { doc = JSON.parse(raw.toString('utf8')); } catch { throw bad(TEXT.shape); }
  if (!isObject(doc) || doc.format !== 'maker-edit' || !isObject(doc.assets) || !Array.isArray(doc.tracks)) throw bad(TEXT.shape);
  if (typeof doc.width !== 'number' || typeof doc.height !== 'number') throw bad(TEXT.shape);
  if (!(doc.width >= 16 && doc.height >= 16) || doc.width > EDIT_LIMITS.side || doc.height > EDIT_LIMITS.side) throw bad(TEXT.size);
  const width = Math.round(doc.width / 2) * 2, height = Math.round(doc.height / 2) * 2;   // 인코더는 짝수 크기만 받는다
  const fps = Math.round(num(doc.fps, 1, EDIT_LIMITS.fps, 24) * 1000) / 1000;
  if (doc.tracks.length > EDIT_LIMITS.tracks) throw bad(TEXT.many);

  const used = new Map();   // 재료 id → { id, kind, name, hasAudio, video, audio }
  const assetOf = (id) => {
    if (typeof id !== 'string' || !Object.hasOwn(doc.assets, id)) throw bad(TEXT.shape);
    if (used.has(id)) return used.get(id);
    const a = doc.assets[id];
    if (!isObject(a) || !['video', 'audio', 'image'].includes(a.kind)) throw bad(TEXT.shape);
    const entry = { id, kind: a.kind, name: String(a.name || '').slice(0, 120), hasAudio: a.kind === 'audio' || (a.kind === 'video' && !!a.hasAudio) };
    used.set(id, entry);
    return entry;
  };
  const visuals = [], sounds = [], texts = [];
  let total = 0, mediaCount = 0;
  const span = (clip) => {
    if (!isObject(clip)) throw bad(TEXT.shape);
    const start = r3(num(clip.start, 0, 86400)), dur = r3(num(clip.dur, MIN_DUR, 86400));
    total = Math.max(total, start + dur);
    return { start, dur };
  };
  // 뒤 줄(아래에 깔리는 것)부터 본다
  for (let t = doc.tracks.length - 1; t >= 0; t -= 1) {
    const track = doc.tracks[t];
    if (!isObject(track) || !Array.isArray(track.clips) || !['video', 'audio', 'caption', 'text'].includes(track.kind)) throw bad(TEXT.shape);
    const trackVolume = num(track.volume, 0, 2, 1);
    if (track.kind === 'caption' || track.kind === 'text') {
      const base = readStyle(DEFAULT_STYLE, track.style);
      for (const clip of track.clips) {
        const at = span(clip);
        if (typeof clip.text !== 'string' || clip.text.length > EDIT_LIMITS.textChars) throw bad(TEXT.shape);
        if (!clip.text.trim()) continue;
        texts.push({ ...at, text: clip.text, x: num(clip.x, -2, 3, 0.5), y: num(clip.y, -2, 3, 0.5), style: readStyle(base, clip.style), layer: doc.tracks.length - t });
      }
      continue;
    }
    for (const clip of track.clips) {
      const at = span(clip);
      const asset = assetOf(clip.asset);
      const inAt = r3(num(clip.in, 0, 86400, 0));
      const volume = num(clip.volume, 0, 2, 1) * trackVolume;
      const visual = track.kind === 'video';
      if (visual && asset.kind === 'audio') throw bad(TEXT.shape);
      if (!visual && asset.kind === 'image') throw bad(TEXT.shape);
      const piece = { asset: asset.id, ...at, in: asset.kind === 'image' ? 0 : inAt, visual, volume: asset.hasAudio ? r3(volume) : 0 };
      if (visual) Object.assign(piece, { x: num(clip.x, -2, 3, 0.5), y: num(clip.y, -2, 3, 0.5), scale: num(clip.scale, 0.05, 10, 1) });
      if (visual && piece.scale > EDIT_LIMITS.scale) throw bad(INPUT.edit_scale);
      if (!visual && piece.volume === 0) continue;   // 들리지 않는 소리 조각은 올리지도 않는다
      mediaCount += 1;
      (visual ? visuals : sounds).push(piece);
    }
  }
  if (mediaCount > EDIT_LIMITS.media || texts.length > EDIT_LIMITS.texts) throw bad(TEXT.many);
  total = r3(total);
  if (!mediaCount) throw bad(TEXT.empty);
  if (total > EDIT_LIMITS.seconds) throw bad(TEXT.long);
  const needed = new Set([...visuals, ...sounds].map((p) => p.asset));
  return { width, height, fps, total, assets: [...used.values()].filter((a) => needed.has(a.id)), visuals, sounds, texts };
}

/* ---------- 올린 파일 알아보기 ---------- */
// 앞머리 글자로 형식을 정하고, 그 형식으로만 읽게 한다(-f) — 재생 목록 · 대본 파일을 올려 서버의 다른 파일을 읽게 하는 것을 막는다
// → { format(ffmpeg 의 -f), ext, kinds: 이 형식이 될 수 있는 재료 종류 } | null
export function sniff(head) {
  const b = Buffer.isBuffer(head) ? head : Buffer.alloc(0);
  if (b.length < 12) return null;
  const at = (offset, text) => b.subarray(offset, offset + text.length).toString('latin1') === text;
  if (at(4, 'ftyp')) return { format: 'mov', ext: 'mp4', kinds: ['video', 'audio'] };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { format: 'matroska', ext: 'mkv', kinds: ['video', 'audio'] };
  if (at(0, 'RIFF') && at(8, 'WAVE')) return { format: 'wav', ext: 'wav', kinds: ['audio'] };
  if (at(0, 'fLaC')) return { format: 'flac', ext: 'flac', kinds: ['audio'] };
  if (at(0, 'OggS')) return { format: 'ogg', ext: 'ogg', kinds: ['audio'] };
  if (at(0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return { format: 'mp3', ext: 'mp3', kinds: ['audio'] };
  if (b[0] === 0x89 && at(1, 'PNG')) return { format: 'image2', ext: 'png', kinds: ['image'] };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { format: 'image2', ext: 'jpg', kinds: ['image'] };
  return null;
}

// 그림의 크기(px) — PNG 는 머리말, JPEG 는 SOF 마디에서 읽는다. 못 읽으면 null (부르는 쪽이 받지 않는다)
export function imageSize(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf.toString('latin1', 12, 16) === 'IHDR') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < buf.length) {
    if (buf[at] !== 0xff) return null;
    const mark = buf[at + 1];
    if (mark === 0xff) { at += 1; continue; }
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return { width: buf.readUInt16BE(at + 7), height: buf.readUInt16BE(at + 5) };
    at += 2 + buf.readUInt16BE(at + 2);
  }
  return null;
}

// 영상에 소리가 있는지 물어보는 인자 (소리 줄을 아무것도 아닌 곳으로 0.05초 내보낸다 — 없으면 실패한다)
export const hasAudioArgs = (file) => ['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file', '-codec_whitelist', CODECS, '-threads', '1', '-f', file.format, '-i', file.name,
  '-map', '0:a:0', '-t', '0.05', '-f', 'null', '-'];

/* ---------- 자막 파일 (ASS) ---------- */
const assTime = (seconds) => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
};
// #rrggbb → &HAABBGGRR (AA: 00 = 불투명)
const assColor = (hex, alpha = '00') => `&H${alpha}${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`.toUpperCase();
// 글자 그대로 그려지게: 꾸밈 묶음({ })과 줄 넘김 표시(\N)로 읽히지 않게 한다
const assText = (text) => text.replace(/\r\n?/g, '\n').replace(/\\/g, '\\\u2060').replace(/\{/g, '\\{').replace(/\}/g, '\\}').split('\n').join('\\N');

// → { text: 자막 파일 내용, swaps: [{ from, to }] 바꿔 쓴 글꼴 }
export function buildAss(plan, { families = SERVER_FONTS } = {}) {
  const { width: W, height: H } = plan;
  const swaps = new Map();
  const px = (n) => Math.round(n * 100) / 100;
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', 'YCbCr Matrix: None', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${families[0]},40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H33000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`, '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  for (const t of plan.texts) {
    const s = t.style;
    const font = pickFont(s.font, families);
    if (fontKey(font) !== fontKey(s.font)) swaps.set(String(s.font), font);
    const size = (s.size / 100) * H;                                       // 화면의 글자 크기(px)
    const outline = (s.outline * size) / 2;                                // 테두리 선의 절반이 글자 밖으로 나온다
    const shadow = s.shadow ? Math.max(1, 0.004 * H) : 0;
    const tags = [
      '\\an5', `\\pos(${px(t.x * W)},${px(t.y * H)})`, `\\fn${font}`, `\\fs${px(size * (LINE_RATIO[fontKey(font)] || 1.2))}`, `\\b${Math.round(s.weight / 100) * 100}`,
      `\\1c${assColor(s.color).replace('&H00', '&H')}&`, `\\3c${assColor(s.outlineColor).replace('&H00', '&H')}&`, '\\4c&H000000&', '\\4a&H40&',
      `\\bord${px(outline)}`, `\\shad${px(shadow)}`, ...(s.shadow ? [`\\blur${px(Math.max(0.6, 0.0012 * H))}`] : []),
    ];
    lines.push(`Dialogue: ${t.layer},${assTime(t.start)},${assTime(t.start + t.dur)},Default,,0,0,0,,{${tags.join('')}}${assText(t.text)}`);
  }
  return { text: `${lines.join('\n')}\n`, swaps: [...swaps].map(([from, to]) => ({ from, to })) };
}

/* ---------- 실행 인자 ---------- */
const f3 = (v) => String(r3(v));
const CODECS = 'h264,hevc,vp8,vp9,av1,mpeg4,aac,mp3,mp3float,opus,vorbis,flac,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,pcm_u8,png,mjpeg';

// plan = readDoc 의 결과, files = Map(재료 id → { name, format, hasAudio }) — name 은 작업 폴더 안의 이름.
// fontsDir = 글꼴 폴더 (작업 폴더 기준 · 비우면 시스템 글꼴). → { args, graph }
//   args 는 작업 폴더에서 띄우는 ffmpeg 의 인자. 결과는 out.mp4, 진행은 progress.txt, 자막은 subs.ass (plan.texts 가 있을 때)
export function buildRender(plan, files, { fontsDir = '', preset = 'veryfast', crf = 18, threads = 0 } = {}) {
  const { width: W, height: H, fps, total } = plan;
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  const graph = [`color=c=black:s=${W}x${H}:r=${fps}:d=${f3(total)},format=yuv420p[b0]`];
  let inputs = 0, base = 'b0', mixed = 0;
  const voices = [];
  const fileOf = (id) => { const f = files.get(id); if (!f) throw new Error(`edit render: file missing for ${id}`); return f; };
  const addInput = (piece, file, image) => {
    // 입력마다: 파일만 읽고, 형식을 못 박고, 흔한 코덱만 풀고(올린 파일이 희귀한 풀이기를 건드리지 못하게), 풀이는 한 가닥으로(입력 수만큼 메모리가 늘지 않게)
    args.push('-protocol_whitelist', 'file', '-codec_whitelist', CODECS, '-threads', '1', '-f', file.format);
    if (image) args.push('-loop', '1', '-framerate', String(fps)); else args.push('-ss', f3(piece.in));
    args.push('-t', f3(piece.dur), '-i', file.name);
    inputs += 1;
    return inputs - 1;
  };
  const addVoice = (index, piece) => {
    const label = `a${voices.length}`;
    graph.push(`[${index}:a:0]aresample=${AUDIO_RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${f3(piece.volume)},adelay=${Math.round(piece.start * 1000)}:all=1[${label}]`);
    voices.push(label);
  };
  for (const piece of plan.visuals) {
    const file = fileOf(piece.asset);
    const index = addInput(piece, file, file.format === 'image2');
    const w = Math.max(2, Math.round((W * piece.scale) / 2) * 2), h = Math.max(2, Math.round((H * piece.scale) / 2) * 2);
    const next = `b${index + 1}`;
    graph.push(`[${index}:v:0]fps=${fps},trim=duration=${f3(piece.dur)},scale=w=${w}:h=${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,setpts=PTS-STARTPTS+${f3(piece.start)}/TB[v${index}]`);
    graph.push(`[${base}][v${index}]overlay=x=${f3(piece.x * W)}-w/2:y=${f3(piece.y * H)}-h/2:eof_action=pass[${next}]`);
    base = next;
    if (piece.volume > 0 && file.hasAudio) addVoice(index, piece);
  }
  for (const piece of plan.sounds) {
    const file = fileOf(piece.asset);
    if (!file.hasAudio) continue;
    addVoice(addInput(piece, file, false), piece);
  }
  if (plan.texts.length) {
    const fonts = fontsDir ? `:fontsdir=${fontsDir.replace(/\\/g, '/')}` : '';
    graph.push(`[${base}]ass=f=subs.ass${fonts}[vout]`);
    base = 'vout';
  }
  // 소리: 모두 더하고(크기는 그대로), 넘치는 것만 누른 뒤, 완성본 길이에 맞춘다
  const tail = `alimiter=limit=0.98:level=0,apad=whole_dur=${f3(total)},atrim=0:${f3(total)}[aout]`;
  if (!voices.length) graph.push(`anullsrc=r=${AUDIO_RATE}:cl=stereo,atrim=0:${f3(total)}[aout]`);
  else if (voices.length === 1) graph.push(`[${voices[0]}]${tail}`);
  else { mixed = voices.length; graph.push(`${voices.map((v) => `[${v}]`).join('')}amix=inputs=${mixed}:normalize=0:dropout_transition=0[mix]`, `[mix]${tail}`); }
  args.push('-filter_complex', graph.join(';'), '-map', `[${base}]`, '-map', '[aout]',
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-r', String(fps),
    ...(threads ? ['-threads', String(threads)] : []),
    '-c:a', 'aac', '-b:a', '192k', '-ar', String(AUDIO_RATE), '-t', f3(total), '-fs', String(EDIT_LIMITS.outBytes), '-movflags', '+faststart', '-progress', 'progress.txt', 'out.mp4');
  return { args, graph, inputs };
}

// progress.txt 의 내용 → 0 ~ 100
export function readProgress(text, total) {
  const all = [...String(text || '').matchAll(/^out_time_(?:us|ms)=(\d+)$/gm)];
  if (!all.length || !(total > 0)) return 0;
  return Math.max(0, Math.min(100, Math.floor((Number(all[all.length - 1][1]) / 1e6 / total) * 100)));
}
