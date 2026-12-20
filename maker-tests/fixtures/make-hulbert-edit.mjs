/* 헐버트 × AI 주권 「이어보기 4차」와 같은 편집을 메이커 편집 문서로 만든다.
   조각 순서·자르는 자리·자막 시간은 편집소스/make_capcut.py 와 같다 (재료 길이는 ffprobe로 잰 값).
   실행: node maker-tests/fixtures/make-hulbert-edit.mjs  → fixtures/hulbert-edit.json
   재료 폴더(편집소스)에 「편집문서.json」으로 복사해 두면 편집 탭에서 폴더만 열어도 이 편집이 열린다. */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const r3 = n => Math.round(n * 1000) / 1000;
const V = 45.041667, A = 45.056;
// [이름, 영상 파일, 영상 길이, 쓸 길이(null=끝까지), 앞 건너뜀, 영상 소리 크기, 소리 이름]
const EPS = [
  ['1편', '02_합격영상_생성원본소리/01_1편_원본소리_1편_HappyWan_2차.mp4', V, null, 0, 0, '1편'],
  ['2편', '02_합격영상_생성원본소리/02_2편_원본소리_2편_HappyWan_3차.mp4', V, null, 0, 0, '2편'],
  ['3편', '02_합격영상_생성원본소리/03_3편_원본소리_3편_HappyWan_2차.mp4', V, null, 0, 0, '3편'],
  ['4편앞', '02_합격영상_생성원본소리/04_4편앞_원본소리_4편_앞45초_HappyWan_2차.mp4', V, 39, 0, 0, '4편앞'],
  ['4편끝', '02_합격영상_생성원본소리/05_4편끝_원본소리_4편_끝45초_HappyWan_1차.mp4', V, null, 0, 0, '4편끝'],
  ['다리', '01_합격영상_목소리통일/06_다리_서울에서지도.mp4', 10.041667, 7, 0, 1, null],
  ['지도', '01_합격영상_목소리통일/07_한반도_실제지도.mp4', 8, null, 1, 0, null]
];
const SUBS = {
  '1편': [[16.6, 19.9, '나리는 이 나라 사람도 아니신데…'], [20.6, 23.0, '왜 고종의 침소를 지키십니까?'], [27.3, 29.5, '이 문을 지킬 힘이…'], [29.55, 32.0, '지금, 이 나라엔 없습니다.']],
  '2편': [[7.95, 11.5, '내일 보고서, 요약해 줘.'], [18.15, 22.0, '해외 인공지능 서비스의 국내 접속이,\n오늘 밤 전면 중단됐습니다.'], [24.35, 26.4, '결제가 다 멈췄어요!'], [29.7, 32.6, '아, 배달이 왜 안 잡혀!'], [37.1, 40.5, '어떡해요? 지금 AI가 안 돼요!']],
  '3편': [[4.6, 7.1, '무엇이, 멈췄습니까?'], [8.6, 10.6, '전부요.'], [11.3, 14.5, '다른 나라 AI만 써 왔는데…'], [14.6, 17.3, '하루아침에, 다 멈췄어요.'], [30.0, 32.4, '나도, 그런 밤을 압니다.'], [33.5, 36.4, '지키려면, 스스로 만들어야 합니다.'], [40.0, 42.8, '한국은, 이미 만들었습니다.']],
  '4편앞': [[2.4, 5.1, '…아저씨는, 누구세요.'], [7.2, 11.0, '이 나라를, 세상에 알리고 싶었던 사람입니다.'], [25.4, 27.6, '그건… 돼요?'], [27.85, 29.9, "이건 '모두의 AI'래요."], [29.95, 31.0, '우리 거요.'], [34.4, 36.1, '접수 좀 해 주소.']],
  '4편끝': [[26.05, 28.9, '여러분의 말로 물으십시오.'], [29.8, 34.0, '모두의 AI가, 답할 겁니다.']]
};

const assets = {};
const video = { id: 't-video', kind: 'video', name: '영상', volume: 1, clips: [] };
const mix = { id: 't-mix', kind: 'audio', name: '섞은소리', volume: 1, clips: [] };
const voice = { id: 't-voice', kind: 'audio', name: '목소리만', volume: 0, clips: [] };   // 꺼 둠 — 다시 섞고 싶으면 섞은소리를 끄고 이 둘을 켠다
const bg = { id: 't-bg', kind: 'audio', name: '배경소리만', volume: 0, clips: [] };
const caps = { id: 't-cap', kind: 'caption', name: '자막', volume: 1, clips: [] };
const nameKo = { id: 't-name', kind: 'text', name: '이름자막', volume: 1, style: { font: 'KoPub Batang', weight: 700, size: 6.5 }, clips: [] };
const nameEn = { id: 't-name-en', kind: 'text', name: '이름자막_영문', volume: 1, style: { weight: 400, size: 3.3, color: '#d9b873' }, clips: [] };

let pos = 0, n = 0;
const epStart = {};
for (const [name, src, full, use, skip, volume, sound] of EPS) {
  const dur = r3(use === null ? full - skip : use);
  assets[`v-${name}`] = { kind: 'video', name, src, duration: full, hasAudio: name !== '지도' };
  video.clips.push({ id: `c-${name}`, asset: `v-${name}`, start: r3(pos), in: skip, dur, volume, x: 0.5, y: 0.5, scale: 1 });
  if (sound) {
    const add = (track, key, label, file) => {
      assets[`${key}-${sound}`] = { kind: 'audio', name: `${sound} ${label}`, src: file, duration: A, hasAudio: true };
      track.clips.push({ id: `${key}-c-${sound}`, asset: `${key}-${sound}`, start: r3(pos), in: 0, dur, volume: 1, x: 0.5, y: 0.5, scale: 1 });
    };
    add(mix, 'mix', '섞은소리', `03_소리/섞은소리/${sound}_섞은소리.mp3`);
    add(voice, 'voice', '목소리만', `03_소리/${sound}_목소리만.flac`);
    add(bg, 'bg', '배경소리만', `03_소리/${sound}_배경소리만.flac`);
  }
  epStart[name] = pos;
  pos = r3(pos + dur);
}
for (const [ep, cues] of Object.entries(SUBS)) {
  for (const [a, b, text] of cues) {
    n += 1;
    caps.clips.push({ id: `s${n}`, start: r3(epStart[ep] + a), dur: r3(b - a), text, x: 0.5, y: text.includes('\n') ? 0.85 : 0.88 });
  }
}
// 헐버트 이름 자막 — 1편에서 처음 혼자 서 있는 장면 (왼쪽이 비어 있음)
nameKo.clips.push({ id: 'name-ko', start: 8.3, dur: 2.7, text: '호머 B. 헐버트', x: 0.225, y: 0.71 });
nameEn.clips.push({ id: 'name-en', start: 8.5, dur: 2.5, text: 'Homer B. Hulbert · 1863–1949', x: 0.225, y: 0.78 });

const doc = { format: 'maker-edit', version: 1, title: '헐버트 × AI 주권 (이어보기 4차)', width: 1280, height: 720, fps: 24, seq: n, assets, tracks: [nameKo, nameEn, caps, video, mix, voice, bg] };
const out = join(dirname(fileURLToPath(import.meta.url)), 'hulbert-edit.json');
writeFileSync(out, JSON.stringify(doc, null, 1) + '\n');
console.log('조각', video.clips.length, '· 자막', caps.clips.length + 2, '· 전체', pos, '초 →', out);
