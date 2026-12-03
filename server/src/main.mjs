// 서버를 켠다 — 설정을 읽고, 바로 듣기 시작하고(상태 확인이 곧 온다), 그 뒤에서 로그인 확인을 돌린다.
// 꺼지라는 신호(SIGTERM)가 오면 새 연결을 그만 받고, 돌고 있는 Higgsfield 프로그램이 끝나기를 기다렸다가 끈다.
import http from 'node:http';
import { createApp } from './app.mjs';
import { loadConfig } from './config.mjs';
import { createLogger, describeError } from './log.mjs';

process.umask(0o077);   // 이 프로세스와 자식이 만드는 파일은 주인만 읽는다 (로그인 파일 · 오늘 만든 수)

const log = createLogger();
const config = loadConfig(process.env);   // 로그인 씨앗은 여기서 환경에서 지워진다
const app = createApp({ config, log });

const server = http.createServer(app.handler);
server.headersTimeout = 15_000;
server.requestTimeout = 290_000;    // 본문은 285초 안에 (그 전에 우리가 408 로 답한다)
server.keepAliveTimeout = 65_000;   // 앞단 프록시의 60초보다 길게
server.timeout = 0;

server.on('error', (e) => {
  log.error('listen failed', { reason: e.code || e.name, port: config.port });
  process.exit(1);
});
server.listen(config.port, '0.0.0.0', () => { log.info('listening', { port: config.port }); });

app.start().then(() => { log.info('started', { phase: app.phase() }); });

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  const began = performance.now();
  log.info('shutting down', { signal, waitSeconds: config.drainSeconds });
  server.close();   // 새 연결은 받지 않는다. 처리 중인 요청은 끝까지 답한다
  try { await app.stop({ drainMs: config.drainSeconds * 1000 }); } catch (e) { log.error('stop failed', describeError(e)); }
  await new Promise((resolve) => { setTimeout(resolve, 300); });   // 방금 쓴 마지막 답들이 나갈 틈
  server.closeAllConnections();
  // 실제로 기다린 시간을 남긴다 — Railway 가 정말 그만큼 기다려 주었는지는 이 줄이 찍혔는지로만 알 수 있다
  log.info('stopped', { waitedMs: Math.round(performance.now() - began) });
  process.exit(0);
}
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });

process.on('unhandledRejection', (e) => { log.error('unhandled rejection', describeError(e)); });
process.on('uncaughtException', (e) => {
  log.error('uncaught exception', describeError(e));
  process.exit(1);   // 알 수 없는 상태로 돈을 쓰지 않는다 — 플랫폼이 다시 켠다
});
