# -*- coding: utf-8 -*-
"""카메라 구도 클립마다 「볼 구간」(span: [몇 초부터, 몇 초까지])을 재서 index.json 과 메이커 안의 목록에 적는다.

프롬프트에 「이 영상의 1–7초의 카메라만」처럼 쓸 곳을 짚어 주는 데 쓴다 (클립은 자르지 않고 통째로 붙인다).
  · 움직이는 구도: 화면이 실제로 바뀌는 구간 (앞뒤로 멈춰 있는 곳을 뺀다). 뺄 곳이 1초가 안 되면 적지 않는다 (전체를 본다)
  · 멈춘 구도 (words.json 의 설명이 고정 화면인 것): 어느 때나 같은 구도라 3초
  · 여러 컷 · 처음부터 끝까지 흔들리거나 도는 것: 적지 않는다
쓰는 법: python tools/camera-spans.py          (재서 견주기만)
         python tools/camera-spans.py --write  (두 곳에 적기)   · ffmpeg 이 있어야 한다
"""
import io, json, math, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX = os.path.join(ROOT, 'camera-presets', 'index.json')
MAKER = os.path.join(ROOT, 'seedance-master-builder.html')
FPS = 10
STILL_SECONDS = 3
MOVING_ANG = {'ANG23-FisheyeLow', 'ANG32-GroundLevelWalk'}                                    # 앵글 묶음이지만 카메라가 따라 걷는다
STILL = {'CAM01-LockedOff', 'CAM26-DutchAngle', 'CAM29-LowAngleHero', 'CAM30-HighAngle'}      # 무빙 묶음이지만 고정 화면
ENTERS = {'ANG11-BirdsEye', 'ANG24-Peephole', 'ANG25-SecurityCam', 'CAM01-LockedOff'}         # 사람이 화면에 들어온다 — 가운데 3초
WHOLE = {'CAM12-OTSPair', 'CAM14-Handheld', 'OBJ06-TopDown', 'ACT07-FightCoverage'}           # 두 컷 · 내내 흔들림 · 내내 천천히 돎 · 여러 컷


def changes(pid):
    """0.1초마다 화면이 얼마나 바뀌는지"""
    out = subprocess.run(['ffmpeg', '-v', 'error', '-threads', '1', '-i', os.path.join('camera-presets', pid, 'pill.mp4'), '-vf',
                          f'fps={FPS},scale=240:-2,format=gray,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-',
                          '-f', 'null', '-'], capture_output=True, text=True, check=True, cwd=ROOT).stdout
    return [float(x) for x in re.findall(r'YAVG=([\d.]+)', out)]


def moving(values, seconds):
    soft = [sum(values[max(0, i - 1):i + 2]) / len(values[max(0, i - 1):i + 2]) for i in range(len(values))]
    peak = sorted(soft)[int(len(soft) * .97)]
    calm = min(min(sum(values[i:i + FPS]) / FPS for i in range(0, len(values) - FPS + 1)), peak * .1)
    on = [i for i, x in enumerate(soft) if x > calm + (peak - calm) * .06]
    a, b = math.floor(on[0] / FPS + .15), math.ceil((on[-1] + 1) / FPS - .15)
    b = min(b, math.floor(seconds))
    if b - a < 2:
        b = min(a + 2, math.floor(seconds)); a = b - 2
    return None if seconds - (b - a) < 1 else [a, b]


def span(p):
    pid, seconds = p['id'], p['seconds']
    if p['family'] in ('SC', 'STORY', 'SHOW') or pid in WHOLE:
        return None
    if (p['family'] == 'ANG' and pid not in MOVING_ANG) or pid in STILL:
        a = 2 if pid in ENTERS else 0
        return [a, a + STILL_SECONDS]
    return moving(changes(pid), seconds)


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    raw = io.open(INDEX, encoding='utf-8', newline='').read()
    data = json.loads(raw)
    with ThreadPoolExecutor(6) as pool:
        spans = list(pool.map(span, data['presets']))
    wrong = 0
    for p, s in zip(data['presets'], spans):
        was = p.pop('span', None)
        wrong += was != s
        if s:
            p['span'] = s
        print(f"{p['id']:32}{p['seconds']:6}초  {f'{s[0]}–{s[1]}초' if s else '전체'}{'' if was == s else f'   (적힌 값: {was})'}")
    if '--write' not in sys.argv:
        print(f'\n적힌 값과 다른 것 {wrong}개')
        return 1 if wrong else 0
    page = io.open(MAKER, encoding='utf-8', newline='').read()
    block = re.compile(r'(<script type="application/json" id="camPresetData">)([\s\S]*?)(</script>)')
    inner = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
    page, n = block.subn(lambda m: m.group(1) + inner + m.group(3), page)
    assert n == 1
    io.open(MAKER, 'w', encoding='utf-8', newline='').write(page)
    text = json.dumps(data, ensure_ascii=False, indent=1)
    text = re.sub(r'"span": \[\s+(\d+),\s+(\d+)\s+\]', r'"span": [\1, \2]', text)
    io.open(INDEX, 'w', encoding='utf-8', newline='').write(text.replace('\n', '\r\n' if '\r\n' in raw else '\n') + ('\n' if raw.endswith('\n') else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
