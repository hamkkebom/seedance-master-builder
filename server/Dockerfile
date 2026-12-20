# 시던스 메이커 영상 서버 (Railway) 이미지. 빌드 기준 폴더는 server/ 하나다 — COPY 경로는 모두 server/ 기준.
#
# 고칠 때 지킬 것
#   · 비밀 값을 ARG · ENV 로 받지 않는다 (ARG 는 이미지 기록에 남는다). 로그인은 서버가 켜질 때 변수에서 읽는다.
#   · VOLUME 을 쓰지 않고 /data 도 만들지 않는다. 볼륨은 Railway 가 실행할 때 붙인다 —
#     이미지에 /data 가 있으면 볼륨을 안 붙여도 멀쩡해 보이고, 로그인과 오늘 만든 수가 배포 때마다 사라진다.
#   · USER 를 쓰지 않는다 (root 로 실행). Railway 볼륨은 root 소유라 다른 사용자는 로그인 파일을 못 쓴다. 알고 남긴 숙제.
#   · Railway 서비스의 Start Command 는 비워 둔다 (넣으면 아래 ENTRYPOINT · CMD 를 덮어쓴다).
#   · Higgsfield 프로그램을 올릴 때는 HF_CLI_VERSION 과 HF_CLI_SHA256 을 함께 바꾼다
#     (지문은 그 릴리스의 checksums.txt 에서 hf_<버전>_linux_amd64.tar.gz 줄). server/README.md 참고.

# 버전은 여기 한 곳에만 적는다 — 내려받는 주소 · 빌드 때 확인 · 서버가 기대하는 버전이 모두 이 값을 쓴다
ARG HF_CLI_VERSION=1.1.20

# ── 1단계: Higgsfield 프로그램 받기. curl 은 이 단계에만 있고 최종 이미지에는 들어가지 않는다
FROM node:24-bookworm-slim AS cli
ARG HF_CLI_VERSION
# 릴리스 파일은 올린 쪽이 나중에 바꿔 올릴 수 있다 → 우리가 확인한 파일의 지문(sha256)으로 고정한다
ARG HF_CLI_SHA256=316c0b5e64da575af478ebf518598eefc900d34dac5ce568c24de6fce04406d9

RUN set -eux; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /tmp/hf
# 순서: amd64 인지(지문이 amd64 파일의 것) → https 로만 받기 → 지문이 다르면 여기서 빌드 실패 →
#       묶음 안의 hf 하나만 풀기. 묶음에 「hf」로 들었든 「./hf」로 들었든 받고(tar 는 둘을 다른 이름으로 본다),
#       목록에서 정확히 그 이름인 것 하나만 골라 풀며, 보통 파일일 때만 쓴다 (링크 · 폴더면 빌드 실패)
RUN set -eux; \
    test "$(dpkg --print-architecture)" = amd64; \
    curl --fail --silent --show-error --location \
         --proto '=https' --proto-redir '=https' --tlsv1.2 \
         --retry 3 --retry-delay 2 --connect-timeout 20 --max-time 300 \
         --output hf.tar.gz \
         "https://github.com/higgsfield-ai/cli/releases/download/v${HF_CLI_VERSION}/hf_${HF_CLI_VERSION}_linux_amd64.tar.gz"; \
    echo "${HF_CLI_SHA256}  hf.tar.gz" | sha256sum --check --strict -; \
    m="$(tar -tzf hf.tar.gz | grep -xE '(\./)?hf' | head -n 1)"; \
    test -n "$m"; \
    tar -xzf hf.tar.gz --no-same-owner "$m"; \
    test -f "$m"; \
    test ! -L "$m"; \
    install -o root -g root -m 0755 "$m" /opt/higgsfield; \
    rm -f "$m" hf.tar.gz

# ── 2단계: 실제로 도는 이미지
FROM node:24-bookworm-slim
ARG HF_CLI_VERSION

# ca-certificates: Higgsfield 프로그램은 시스템 인증서로 https 상대를 확인한다 (slim 이미지에는 없다)
# tini: 1번 프로세스가 되어 종료 신호(SIGTERM)를 node 에 전하고, 끝난 자식 프로세스를 거둔다
# ffmpeg: 긴 노래 영상을 나눠 만들 때 앞 편 영상의 끝부분을 잘라 다음 편의 참조 영상으로 넘긴다 (prev · /health 의 prev-ref).
#         추천 꾸러미는 넣지 않는다. 없거나 실행되지 않아도 서버는 켜진다 — 그때는 prev 만 받지 않는다
#         「✂ 편집」 탭의 완성본 굽기(/edit/*)도 이 ffmpeg 로 굽는다
# fontconfig · fonts-nanum: 완성본의 자막 글꼴 (나눔명조 · 나눔고딕). Pretendard 는 아래에서 fonts/ 를 복사한다
RUN set -eux; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates tini ffmpeg fontconfig fonts-nanum; \
    rm -rf /var/lib/apt/lists/*; \
    test -x /usr/bin/tini; \
    test -x /usr/bin/ffmpeg; \
    test -s /etc/ssl/certs/ca-certificates.crt

COPY --from=cli /opt/higgsfield /usr/local/bin/higgsfield

# 자막 글꼴 (server/fonts — 출처 · 라이선스는 fonts/NOTICE.md). 시스템 글꼴 폴더에 두면 ffmpeg 의 자막 거르개가 이름으로 찾는다
COPY fonts/*.otf /usr/local/share/fonts/maker/
RUN set -eux; \
    fc-cache -f; \
    fc-list : family | grep -q 'Pretendard'; \
    fc-list : family | grep -q 'NanumMyeongjo'; \
    ffmpeg -hide_banner -filters 2>/dev/null | grep -qw ass

# 이미지가 잘못됐으면 배포가 아니라 빌드에서 멈추게 한다:
# 주인 · 권한(root, 0755) → 이 이미지 안에서 실제로 실행되고 버전이 맞는지 →
# ffmpeg 가 실행되고 앞 편 영상을 자를 인코더(libx264)가 있는지 → curl 이 딸려 오지 않았는지
RUN set -eux; \
    test -n "${HF_CLI_VERSION}"; \
    test "$(stat -c '%u:%g %a' /usr/local/bin/higgsfield)" = '0:0 755'; \
    HOME=/tmp/hf-probe HIGGSFIELD_NO_UPDATE_CHECK=1 HIGGSFIELD_DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 \
      higgsfield --version 2>&1 | tee /dev/stderr | grep -F "${HF_CLI_VERSION}"; \
    rm -rf /tmp/hf-probe; \
    ffmpeg -hide_banner -version >/dev/null; \
    ffmpeg -hide_banner -encoders 2>/dev/null | grep -qw libx264; \
    if command -v curl >/dev/null 2>&1; then echo 'curl must not be in the final image' >&2; exit 1; fi

ENV NODE_ENV=production \
    TZ=Asia/Seoul \
    SEEDANCE_HF_CLI=/usr/local/bin/higgsfield \
    SEEDANCE_HF_CLI_VERSION=${HF_CLI_VERSION} \
    SEEDANCE_FFMPEG=/usr/bin/ffmpeg

WORKDIR /app
COPY package.json ./
COPY src ./src
# 문법이 깨진 파일이 섞였으면 빌드에서 멈춘다 (확인만 하고 실행하지 않는다)
RUN set -eux; for f in src/*.mjs; do node --check "$f"; done
# 완성본 굽기를 이 이미지의 ffmpeg · 글꼴로 한 번 실제로 구워 본다 (1초짜리 — 자막 · 소리 섞기 · 인코더). 안 되면 빌드에서 멈춘다
RUN node src/edit-selftest.mjs

# Railway 는 PORT 변수로 포트를 알려 준다. 8080 은 변수가 없을 때 서버가 쓰는 기본값
EXPOSE 8080

# 셸 · npm 을 거치지 않고 tini → node 로 바로 띄운다 (거치면 종료 신호가 node 에 닿지 않는다).
# tini 에 -g 를 주지 않는다: 신호는 node 만 받고, 돌고 있는 Higgsfield 프로그램은 node 가 끝날 때까지 기다려 준다
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/main.mjs"]
