import { defineConfig, devices } from '@playwright/test';

/* 메이커는 빌드 없는 HTML 한 장이라 서버 없이 file:// 로 연다. 외부 API(DeepSeek·Gemini)는 테스트에서 가짜 응답으로 막는다 */
export default defineConfig({
  testDir: './specs',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  /* 스냅샷 파일 이름에 OS를 붙이지 않는다 — 윈도우에서 만든 스냅샷을 리눅스 CI가 그대로 비교 */
  snapshotPathTemplate: '{testDir}/__snapshots__/{testFileName}/{arg}{ext}',
  /* PW_CHANNEL=chrome 이면 PC에 설치된 Chrome으로 돌린다 (playwright 브라우저를 따로 받지 않을 때)
     --allow-file-access-from-files: file:// 로 연 페이지를 새로고침하면 Chromium 이 가끔 새 문서에 빈 localStorage 를 보여 준다
     (새 탭에서는 그대로 보인다). 메이커는 빈 저장소를 보고 저장본을 지우므로 「새로고침해도 남는다」 시험들이 가끔 실패했다 — CI 는 재시도로 가려짐.
     이 옵션은 file:// 페이지를 정해진 출처로 다룬다 (실제로 쓰는 https 주소와 같은 조건). http 로 연 페이지에서는 생기지 않았다.
     2026-12-20 재현: 새로고침 시험 6개 × 15번 — 옵션 없이 14번 실패, 옵션 켜고 0번 */
  use: { ...devices['Desktop Chrome'], locale: 'ko-KR', channel: process.env.PW_CHANNEL || undefined, launchOptions: { args: ['--allow-file-access-from-files'] } },
  projects: [{ name: 'chromium' }]
});
