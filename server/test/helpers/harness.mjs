// 서버 시험 도구(harness) — 가짜 발급처 · 가짜 CLI · 손으로 돌리는 시계 · 임시 자료 폴더를 묶어 서버 하나를 띄운다.
// 진짜 Higgsfield 프로그램 · 진짜 로그인 · 진짜 발급처(Supabase)에는 닿지 않는다. 이 파일을 그냥 실행하면 아무 일도 하지 않는다
// (「node --test」가 test/ 아래 파일을 모두 돌려도 괜찮게 — 맨 위에서 하는 일이 없다). 쓰는 예: test/smoke.test.mjs
//
//   const server = await startServer({ limits: { videos: 2 }, timing: { listTtlMs: 50 } });
//   t.after(() => server.close());
//   const r = await server.request('POST', '/generate', { body: { prompt: '…', duration: 5, aspect_ratio: '9:16', resolution: '720p' } });
//   assert.equal(r.status, 200, r.text);   server.cliCalls();   server.lines();
//
// ───────────────────────────── 먼저 알아 둘 것 (걸려 넘어지기 쉬운 곳) ─────────────────────────────
//  1. 발급처에 묻는 횟수: 서버는 「처음 보는 통행증」을 손님(X-Real-IP, 없으면 소켓 주소)마다 1분에 10번까지만 발급처에 묻는다
//     (spec 5). 발급처가 「맞다」고 답한 확인은 쓴 한 번을 돌려받으므로, 맞는 새 통행증(server.mintPass())은 몇 장을 써도 막히지 않는다.
//     예산을 쓰는 것은 틀린 통행증(mintPass({ key: 'wrong' }))과 확인 못 한 확인(발급처 down · slow 등)이다 — 그런 것을 한 시험에서
//     여러 장 쓰면 11번째쯤부터 503 auth_unavailable 이 된다 → 요청에 ip: server.nextIp() 를 주거나
//     (server.ip = server.nextIp() 로 통째로 바꿔도 된다) 같은 통행증(server.pass)을 다시 쓴다.
//     예산을 일부러 바닥내는 시험은 틀린 통행증 10장을 쓴다 (맞는 통행증으로는 바닥나지 않는다).
//  2. 켜는 동안 이미 CLI 를 부른다 (--version · workspace list · account status). 세기 전에 server.resetCalls().
//  3. 서버는 읽은 것을 기억한다 (계정 20초 · 목록 5초 · 값 10분 · 통행증 10분, 틀린 통행증 60초). 두 번째 같은 요청은 CLI · 발급처를
//     부르지 않을 수 있다 → timing 을 줄이거나 clock.advance() 로 시간을 넘긴다.
//  4. 서버는 맞는 통행증을 처음 믿기 전에 가짜 통행증 두 장을 발급처에 보내 본다 (spec 5 의 자체 점검) → issuer.calls() 에 함께 찍힌다.
//     한 통행증의 것만 보려면 issuer.callsFor(token).
//  5. 시계: 서버의 진짜 타이머(setTimeout)는 clock 을 옮겨도 움직이지 않는다. clock 은 「시각을 견주는 곳」(캐시 나이 · 만료 · 날짜 ·
//     발급처 예산)에만 듣는다. 타이머를 기다려야 하는 시험은 timing 을 줄여서 진짜로 기다린다.
//     server.pass 는 1시간짜리다 — 시계를 그보다 멀리 옮겼으면 server.pass = server.mintPass() (12시간 5분보다 먼 만료는 서버가 거절한다).
//     미리 써 두는 로그인 파일은 30일짜리다 (DEFAULT_LOGIN_SECONDS). 만료 2분 전부터는 CLI 가 한 번에 하나씩만 돈다 (spec 6.3).
//  6. restart() 뒤에는 포트가 바뀐다 (server.port · server.baseUrl 은 새 값). server.request() 는 늘 지금 포트로 보낸다.
//  7. 가짜 CLI 한 번은 80~200ms(시험이 여럿 같이 돌면 1초 가까이) 걸린다 — 그보다 짧은 기한(timing)은 엉뚱하게 터진다.
//  8. 끝내지 않는 가짜 CLI(시나리오 hang)를 남긴 채 close() 해도 그 프로세스는 죽이지 않는다 (번호만으로 죽이면 그사이 그 번호를
//     받은 남의 프로세스를 죽일 수 있다). 시험 프로세스가 끝나면 1초 안에 스스로 끝난다. 되도록 delayMs 를 쓰거나 timing 의
//     cliKillMs · createKillMs 를 줄여 서버가 스스로 끝내게 한다.
//  9. 가짜 CLI 의 시나리오 문법 · 기본 답 · 기록 한 줄의 모양은 fake-cli.cjs 맨 위에, 사진 · 본문 만들기(photo · makePhotos · fileToken)와
//     가짜 자료의 값(FAKE)은 parity-cases.mjs 에 있다. SEEDANCE_TEST_VERBOSE=1 이면 서버 로그를 stderr 에도 찍는다.
//
// ───────────────────────────── 내보내는 것 (전부) ─────────────────────────────
//
// 값
//   ALLOWED_ORIGIN         'https://hamkkebom.github.io' — request() 가 기본으로 보내는 Origin (makeConfig 의 기본 허용 출처)
//   FAKE_CLI_FILE          가짜 CLI 파일 경로 (oracle.mjs 의 것 그대로)
//   FAKE_ACCOUNT           'maker-team@example.com' — 가짜 CLI 의 account status 가 답하는 계정 (makeConfig 의 기본 account 와 같다)
//   FAKE_WORKSPACE         { id, name } — 가짜 CLI 의 하나뿐인 작업공간
//   FORBIDDEN_COMMANDS     ['auth login', 'auth logout', 'workspace set'] — 서버가 절대 부르면 안 되는 명령
//   ISSUER_MODES           가짜 발급처가 답하는 방식의 이름들 (아래 startIssuer)
//   DEFAULT_LOGIN_SECONDS  2592000 — 미리 써 두는 로그인 파일 · 씨앗의 남은 시간(초)
//
// 작은 도구
//   sleep(ms)                                   node:timers/promises 의 setTimeout
//   waitFor(check, { timeoutMs = 5000, intervalMs = 20, message })
//                                               check() 가 참을 돌려줄 때까지 기다리고 그 값을 돌려준다. 끝내 거짓이면 AssertionError
//   kstDay(ms)                                  'YYYY-MM-DD' (한국 날짜 — spec 6.2 의 식)
//   passExp(token) → 숫자 | null                통행증에 적힌 만료 시각(ms)
//   whoOf(token) → 8글자                        sha256(통행증)의 앞 8글자 = 서버 감사 로그의 who (spec 5)
//   commandOf(record) → 'generate create' 등    CLI 기록 한 줄의 명령 이름 (--json --no-color 는 뗀다. '--version' 은 그대로)
//   forbiddenCalls(records) → 기록[]            FORBIDDEN_COMMANDS 에 드는 호출만
//   assertNoForbiddenCommands(records, where)   하나라도 있으면 AssertionError — close() 가 스스로 부른다 (T8 의 「전체 확인」)
//   await assertNoSpawns(server, where)         줄에 선 것까지 다 끝나기를 기다린 뒤(server.idle()), resetCalls() 뒤로 뜬 프로그램이
//                                               하나도 없어야 한다 (cliCommands() 가 빈 배열). 아니면 AssertionError
//   failedChild(code = 'EAGAIN', { command })   「뜨지 못한 프로세스」 흉내 — Node 의 spawn 이 실패할 때와 같은 차례다: pid 없음 →
//                                               다음 틱에 'error'(e.code = code) → 'close'(음수, null). EMFILE · ENFILE 이면 Node 처럼
//                                               출력 통로(stdout · stderr)도 없다(null)
//   flakySpawn({ code = 'EAGAIN', when = (command, argv) => true, times = 1 }) → spawn 대신 끼우는 함수 (아래 spawnImpl)
//                                               when 이 참인 처음 times 번은 failedChild(code), 나머지는 진짜 spawn.
//                                               argv 에는 앞에 붙는 가짜 CLI 파일도 들어 있다. 돌려준 함수의 .failed = 흉내 낸 실패 수
//
// 시계   createClock({ startAt, frozen = false }) → { now, advance(ms), set(ms), freeze(), resume(), frozen }
//   now()        서버에 now 로 넘기는 함수 (this 없이 불러도 된다). 기본은 진짜 시계에 「차이」를 더한 값 — 시간이 저절로 흐른다
//   advance(ms)  그만큼 앞으로(음수면 뒤로) 옮긴다. 옮긴 뒤의 now() 를 돌려준다
//   set(ms)      지금을 그 시각으로 맞춘다 (예: KST 자정 직전 = Date.UTC(2026, 11, 3, 14, 59, 50))
//   freeze()     지금 시각에 멈춘다 (advance · set 으로만 움직인다) / resume() 다시 흐르게 / frozen 멈춰 있는가
//                createClock({ startAt, frozen: true }) 는 정확히 startAt 에 멈춘 시계다
//
// 가짜 발급처   await startIssuer({ now = Date.now, slowMs = 1500 }) → issuer
//   spec 8 의 GET …/session 을 그대로 흉내 낸다. 서명 열쇠는 진짜 식(SHA-256('seedance-maker|비밀번호|키'))으로 만들고
//   비밀 값은 띄울 때마다 무작위다 → 맞는 통행증 · 서명이 틀린 통행증 · 「빈 비밀 값 열쇠」 통행증이 모두 진짜다.
//   통행증이 지났는지는 now 로 본다 (startServer 가 띄울 때는 서버와 같은 시계).
//   issuer.url                     'http://127.0.0.1:<port>/functions/v1/seedance-maker' — config.authUrl 에 넣는 값
//   issuer.port · issuer.keys      { real: Buffer, empty: Buffer }  (empty = SHA-256('seedance-maker||'))
//   issuer.rotateKey()             진짜 열쇠를 새로 만든다 = 비밀번호를 바꿨다: 이미 내준 통행증은 401 + 표식, 새로 만든 것만 맞다
//   issuer.mode()                  지금 방식
//   await issuer.setMode(name, { slowMs })   방식을 바꾼다 (ISSUER_MODES 중 하나). 'down' 을 오갈 때 포트를 닫고 다시 여므로 꼭 await
//       'ok'                  spec 8 그대로: 맞으면 200 { ok:true, app:'seedance-maker', expiresAt }, 아니면 401 { ok:false, reason:'invalid' }
//       'down'                포트를 닫는다 → 연결 거절
//       'error500'            500 { error:'internal' }
//       'slow'                slowMs 뒤에 'ok' 처럼 답한다 (서버의 timing.issuerTimeoutMs 를 그보다 짧게 두면 시간 초과)
//       'hang'                답하지 않는다 (요청한 쪽이 끊을 때까지)
//       'html'                200 text/html
//       'no-ok'               200 JSON 이지만 ok 가 없다 { app, expiresAt }
//       'wrong-expires'       맞는 통행증에 200 { ok:true, app, expiresAt: 만료+1000 } (틀린 통행증은 평소처럼 401)
//       'wrong-app'           맞는 통행증에 200 { ok:true, app:'another-app', expiresAt } (틀린 통행증은 평소처럼 401)
//       'redirect'            307 → …/session-moved (거기는 'ok' 처럼 답한다 — 따라가면 「맞다」가 된다. 서버는 따라가면 안 된다)
//       'accepts-everything'  mk1.<숫자>. 로 시작하면 무엇이든 200 { ok:true, … } (가짜 통행증도 받는 고장 난 발급처)
//       'accepts-empty-key'   비밀 값이 비어 있고 막는 코드도 없는 발급처: 「빈 열쇠」로 서명한 통행증을 받고 진짜 통행증은 401
//       'refuse-all'          무엇이든 401 { ok:false, reason:'invalid' } (맞던 통행증을 발급처가 이제 거절한다)
//       'not-configured'      503 { ok:false, reason:'not_configured' } (spec 8: 비밀 값이 없는 발급처)
//       'unmarked-401'        401 이지만 표식이 없다 { error:{ message } }
//       'not-found'           404 (session 경로가 아직 없는 옛 함수)
//   issuer.mintPass({ expInMs = 3600000, exp, key = 'real' }) → 'mk1.<만료 ms>.<hmac hex>'
//       key: 'real' | 'empty'(빈 비밀 값 열쇠) | 'wrong'(무작위 서명) | Buffer(직접 준 열쇠).
//       만료 = issuer 의 now() + expInMs (음수면 이미 지난 통행증). 같은 통행증이 두 번 나오지 않게 겹치면 1ms 씩 민다. exp 를 주면 정확히 그 값
//   issuer.calls() → [{ at, mode, method, path, pass, exp, signedBy, status }]   /session 으로 온 요청들
//       pass = sha256(통행증) 앞 16글자(통행증 자체는 적지 않는다) · signedBy = 'real' | 'empty' | 'other' | ''(통행증 모양이 아님)
//       status = 보낸 상태 코드 (아직 답하지 않았으면 0)
//   issuer.callsFor(token) → 그 통행증으로 온 요청만 · issuer.resetCalls() · await issuer.close()
//
// 자료 만들기
//   makeCredentials({ tag = 'main', expiresInSec = DEFAULT_LOGIN_SECONDS, now = Date.now }) → credentials.json 모양의 객체 (값은 전부 가짜:
//       { access_token: 'fake-access-<tag>', auth_version: 2, expires_at(초), refresh_token: 'fake-refresh-<tag>', scope, token_type })
//   encodeSeed(credentials, { base64 = false }) → HIGGSFIELD_CREDENTIALS_JSON 에 넣는 글 (JSON 또는 그것의 base64)
//   seedIdOf(credentials | 씨앗 글) → sha256(refresh_token 값) — seed-history.json 의 id (spec 6.5)
//   makeState({ day, video, board, jobs }, { now = Date.now }) → state.json 모양 { v:1, day(기본: 오늘), video:{count,seconds,credits}, board:{count,credits}, jobs }
//
// 서버   await startServer(options) → server        (options 는 「시험 도구 선택」과 「설정 덮어쓰기」를 한 객체에 같이 적는다)
//   설정 덮어쓰기 (makeConfig 에 그대로 간다 — cli · limits · timing 은 키별로 합쳐진다. 모르는 키는 TypeError):
//     limits, timing, paused, workspace, account, allowedOrigins, createConcurrency, readConcurrency, drainSeconds,
//     seedSecret(글 그대로), problems, configIssues, allowEphemeral, volumeMountPath, authUrl(기본 issuer.url), cli, port,
//     extraAccounts([{ account, workspace, seedSecret }] — 2번부터의 Higgsfield 계정. 로그인 폴더는 <dataDir>/hf-2 …), ignoredVariables
//     · timing 의 기본값은 운영 값 그대로다 (응답 기한 200초 …). 기다림을 시험하려면 줄여서 넘긴다.
//     · cli 의 기본은 { command: process.execPath, prefixArgs: [FAKE_CLI_FILE], expectedVersion: '1.1.20' }.
//       command 의 이름이 hf · higgsfield 이거나 command · prefixArgs 가 npm 꾸러미 @higgsfield/… 안의 파일이면 던진다
//       (진짜 프로그램은 절대 띄우지 않는다). command: '' 또는 없는 절대 경로는 괜찮다 — 서버는 띄우지 않고 program_missing 이 된다.
//     · http 서버는 운영(main.mjs)과 같은 값으로 듣는다: headersTimeout 15초 · requestTimeout 290초 · keepAliveTimeout 65초 · timeout 0.
//   시험 도구 선택:
//     login        'file'(기본) hf/credentials.json 을 미리 써 둔다 · 'seed' 파일 없이 씨앗만(= login:'none' + seed:true) · 'none' 둘 다 없음
//                  · 객체 { tag, expiresInSec, credentials } 그 내용으로 파일을 쓴다 (expires_at 은 시계 기준)
//     seed         true | { tag, expiresInSec, credentials, base64, raw } → config.seedSecret 을 만든다 (raw = 글 그대로: 깨진 씨앗 시험)
//     state        객체(makeState 로 채운다) | 글(그대로) → state.json     · stateBak 같은 방식으로 state.json.bak
//     seedHistory  줄 배열 [{ id, at, result }] | 글(그대로) → hf/seed-history.json
//     scenario     가짜 CLI 의 처음 시나리오 (켜는 동안의 --version · workspace list · account status 에도 듣는다)
//     volume       'mounted'(볼륨 = 자료 폴더) · 'parent'(볼륨 안의 폴더) · 'missing'(볼륨 없음 · 허용도 안 함) · 'elsewhere'(볼륨은 다른 곳)
//                  안 주면 allowEphemeral:true. 'missing' 일 때는 자료 폴더를 만들지 않고 login 기본값이 'none' 이다
//     dataDir      자료 폴더를 직접 정한다 (기본: <root>/data). 직접 준 폴더는 close() 가 지우지 않는다
//     start        false 면 서버를 띄우기만 하고 켜기(app.start)는 하지 않는다 → server.files 로 자료를 넣은 뒤 await server.start()
//     clock        createClock() 으로 만든 시계 (기본: 새 시계) · issuer  startIssuer() 로 만든 발급처 (기본: 새로 띄운다 — 이때만 close() 가 닫는다)
//     cliEnv       가짜 CLI 에 더 넘길 환경 변수 (예: { FAKE_CLI_NO_WORKSPACE_CHECK: '1' })
//     fetchImpl    발급처에 물을 때 쓰는 fetch 를 바꿔 끼운다: (url, init) => Response (기본: 진짜 fetch — 가짜 발급처까지 진짜로 간다)
//     httpsGet     콘티 그림(/storyboard/image)을 받는 전송을 바꿔 끼운다: async (url, { signal }) => { status, headers, body(Buffer | 글 | 스트림) }
//                  주소 · 종류 · 크기 · 앞머리 검사는 그대로 서버가 한다. 안 주면 진짜 https 로 나간다 (가짜 주소 *.invalid 는 어디에도 닿지 않는다)
//     spawnImpl    CLI 를 띄우는 spawn 을 바꿔 끼운다: (command, argv, options) => ChildProcess (예: flakySpawn({ code: 'EMFILE' }))
//                  안 주면 진짜 spawn (가짜 CLI 가 뜬다). 서버에는 시험에서만 쓰는 이 자리 말고 띄우는 길이 바뀌지 않는다
//     ffmpegRun    앞 편 영상을 자르는 프로그램 대신: async (command, args, { timeoutMs, signal }) => { code, signal, timedOut, spawnError? }
//                  켤 때의 확인(args = ['-version'])에도 불린다. 설정의 ffmpeg(프로그램 자리)를 함께 줘야 부른다 — 기본값 '' 은 「없음」
//                  (그래서 다른 시험의 /health features 에는 'prev-ref' 가 없다). 영상 받기는 위의 httpsGet 을 같이 쓴다
//
//   server 가 가진 것
//     root · dataDir · paths { root, dataDir, state, stateBak, hf, home, credentials, previous, config, candidateDir, candidate, history, cliLog, scenario }
//     clock · issuer · origin(기본 Origin) · pass(기본 통행증 — 1시간짜리. 바꿔 넣어도 된다: server.pass = server.mintPass(…))
//     ip('' — 모든 요청에 보낼 X-Real-IP. 바꿔 넣어도 된다) · nextIp() → 아직 쓰지 않은 가짜 주소 ('203.0.113.1' …)
//     app(createApp 이 돌려준 것: handler · start · stop · phase · internals) · config · httpServer · port · baseUrl · seed({ secret, credentials, id } | null)
//     await start()                 app.start() — 첫 확인이 끝날 때(ready 또는 degraded) 돌아온다
//     await stop({ drainMs = 2000 })    app.stop() 뒤 http 서버를 닫는다 (자료 폴더는 그대로). 「끄는 중」의 답을 보려면 server.app.stop({ drainMs }) 을
//                                   직접 부른다 — http 서버는 그대로 듣고 있어 요청이 계속 닿는다
//     await restart(changes)        같은 자료 폴더 · 같은 발급처 · 같은 시계 · 같은 로그로 새 앱을 띄운다 (먼저 stop()).
//                                   changes = 설정 덮어쓰기(이전 것에 합친다) + seed(true | {…} 새 씨앗 · false 씨앗 변수 없음. 안 주면 그대로) + start
//     await close({ drainMs = 2000, checkCommands = true })   전부 닫고 임시 폴더를 지운다. 금지 명령이 기록에 있으면 던진다. 여러 번 불러도 된다
//     await idle(timeoutMs = 10000) 모든 계정의 cli.idle() 을 기다린다 (떠 있거나 줄 선 CLI 가 없을 때까지). 못 끝나면 AssertionError
//     mintPass(opts)                issuer.mintPass 와 같다
//     request(method, path, { token, origin, ip, body, rawBody, headers, chunked, end, timeoutMs = 30000, signal, onRequest })
//         → { status, headers(소문자 이름), json(JSON 이 아니면 null), text, ms }      요청마다 새 연결을 쓴다
//         token    안 주면 server.pass, null · '' 이면 X-Helper-Token 을 보내지 않는다
//         origin   안 주면 server.origin, null · '' 이면 Origin 을 보내지 않는다
//         ip       X-Real-IP (안 주면 server.ip, 그것도 비었으면 보내지 않는다)
//         body     객체 → JSON · rawBody  글/Buffer 그대로 (빈 글도 본문이다: Content-Length: 0)
//         headers  더 보낼 머리말. 값이 null 이면 기본 머리말을 뺀다. content-length 를 직접 주면 그 값을 보낸다
//         chunked  true 면 Content-Length 없이 보낸다 (transfer-encoding: chunked)
//         end      false 면 본문을 끝내지 않고 열어 둔다 (답을 다 받으면 연결을 끊는다) — 「본문을 읽지 않고 거절」 · 느린 올리기 시험
//                  예: request('POST', '/generate', { token: null, headers: { 'content-length': '100000000' }, end: false })
//         signal   AbortSignal — 끊으면 요청이 끊기고 promise 는 AbortError 로 거절된다 (답을 받기 전에 떠난 사용자)
//         onRequest(req)   보낸 직후의 http.ClientRequest 를 받는다 (본문을 더 쓰기 · 끝내기 · 소켓 보기)
//     connections() → [{ bytesRead, bytesWritten, destroyed }]   서버가 받은 연결마다 (서버가 읽은 · 쓴 바이트 — 「본문을 받지 않았다」 확인)
//     cliCalls() → 기록[]           resetCalls() 뒤로 가짜 CLI 가 불린 기록 (fake-cli.cjs 의 한 줄 = 한 객체: argv, env, envKeys, stdin, files, rule, pid …)
//     resetCalls()                  여기까지 읽은 것으로 친다 (파일은 지우지 않는다 → 그 순간 붙던 줄도 잃지 않는다)
//     allCliCalls()                 띄운 뒤의 모든 기록 (다시 켜기를 넘어서) · cliCommands() → cliCalls() 의 명령 이름들 ['--version', 'workspace list', …]
//     setScenario(rules)            가짜 CLI 의 시나리오를 통째로 바꾼다 ({} = 기본 답)
//     lines() → [{ level, msg, …fields }]   서버가 남긴 로그 (다시 켜도 이어진다) · clearLines() · logText() → 한 줄에 하나씩 JSON
//     files.writeLogin({ tag = 'file', expiresInSec, credentials }) → 쓴 객체 · files.readLogin() → 객체 | null · files.removeLogin()
//     files.writeState(객체 | 글) · files.writeStateBak(객체 | 글) · files.readState() → 객체 | null
//     files.writeSeedHistory(줄 배열 | 글) · files.readSeedHistory() → 객체 | null
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { constants as osConstants, tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import { createApp } from '../../src/app.mjs';
import { makeConfig } from '../../src/config.mjs';
import { FAKE_CLI_FILE, readCliLog, writeScenario } from './oracle.mjs';

export { FAKE_CLI_FILE, sleep };
export const ALLOWED_ORIGIN = 'https://hamkkebom.github.io';
export const FAKE_ACCOUNT = 'maker-team@example.com';
export const FAKE_WORKSPACE = Object.freeze({ id: 'd0000001-0000-4000-8000-000000000001', name: 'Maker Team' });
export const FORBIDDEN_COMMANDS = Object.freeze(['auth login', 'auth logout', 'workspace set']);
export const DEFAULT_LOGIN_SECONDS = 30 * 86400;   // 넉넉히 — 시계를 하루 이틀 옮겨도 「곧 만료」(CLI 한 번에 하나)에 걸리지 않게
export const ISSUER_MODES = Object.freeze(['ok', 'down', 'error500', 'slow', 'hang', 'html', 'no-ok', 'wrong-expires', 'wrong-app',
  'redirect', 'accepts-everything', 'accepts-empty-key', 'refuse-all', 'not-configured', 'unmarked-401', 'not-found']);

const VERBOSE = process.env.SEEDANCE_TEST_VERBOSE === '1';
const USER_PASS = /^mk2\.(\d{1,15})\.(\d{1,9})\.(\d{10,16})\.([0-9a-f]{64})$/;
const PASS_SHAPE = /^mk1\.(\d{10,16})\.([0-9a-f]{64})$/;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/* ---------- 작은 도구 ---------- */
export async function waitFor(check, { timeoutMs = 5000, intervalMs = 20, message = '기다리던 일이 일어나지 않았어요' } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) assert.fail(typeof message === 'function' ? message() : message);
    await sleep(intervalMs);
  }
}

// 한국 날짜 — 서버가 하루 한도를 가르는 식 그대로 (spec 6.2). 서버 코드에서 가져오지 않는다: 시험은 spec 을 따른다
export const kstDay = (ms) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);

export function passExp(token) {
  const m = PASS_SHAPE.exec(String(token || ''));
  return m ? Number(m[1]) : null;
}
export const whoOf = (token) => sha256(String(token)).slice(0, 8);

export function commandOf(record) {
  const argv = Array.isArray(record) ? record.slice() : Array.isArray(record && record.argv) ? record.argv.slice() : [];
  while (argv.length && (argv[argv.length - 1] === '--json' || argv[argv.length - 1] === '--no-color')) argv.pop();
  return argv.slice(0, 2).join(' ');
}
export const forbiddenCalls = (records) => (records || []).filter((record) => FORBIDDEN_COMMANDS.includes(commandOf(record)));
export function assertNoForbiddenCommands(records, where = '') {
  const bad = forbiddenCalls(records);
  assert.equal(bad.length, 0, `서버가 불러서는 안 되는 명령을 불렀어요${where ? ` (${where})` : ''}: ${bad.map(commandOf).join(', ')}`);
}

// 「띄우지 않았다」는 줄에서 기다리던 것까지 다 끝난 뒤에야 말할 수 있다 — 먼저 idle 을 기다린다
export async function assertNoSpawns(server, where = '') {
  await server.idle();
  const commands = server.cliCommands();
  assert.deepEqual(commands, [], `프로그램을 띄웠어요${where ? ` (${where})` : ''}: ${commands.join(', ')}`);
}

// 뜨지 못한 프로세스. 진짜로 「자원이 모자란」 컴퓨터를 만들 수는 없어서, Node 가 그때 돌려주는 것과 같은 모양 · 같은 차례로 흉내 낸다
// (Node: 다음 틱에 'error' 다음 'close'. 파일 손잡이가 모자라면(EMFILE · ENFILE) 출력 통로를 만들기 전에 돌아온다)
export function failedChild(code = 'EAGAIN', { command = 'program' } = {}) {
  const child = new EventEmitter();
  const noPipes = code === 'EMFILE' || code === 'ENFILE';
  const errno = -(osConstants.errno[code] || 1);
  Object.assign(child, {
    pid: undefined, exitCode: null, signalCode: null, stdin: null,
    stdout: noPipes ? null : new PassThrough(), stderr: noPipes ? null : new PassThrough(),
    kill: () => false, ref() {}, unref() {},
  });
  process.nextTick(() => {
    child.exitCode = errno;
    child.emit('error', Object.assign(new Error(`spawn ${command} ${code}`), { code, errno, syscall: `spawn ${command}`, path: command }));
    if (child.stdout) child.stdout.end();
    if (child.stderr) child.stderr.end();
    child.emit('close', errno, null);
  });
  return child;
}

export function flakySpawn({ code = 'EAGAIN', when = () => true, times = 1 } = {}) {
  const fake = (command, argv, options) => {
    if (fake.failed < times && when(command, argv)) {
      fake.failed += 1;
      return failedChild(code, { command });
    }
    return spawn(command, argv, options);
  };
  fake.failed = 0;
  return fake;
}

/* ---------- 시계 ---------- */
export function createClock({ startAt, frozen = false } = {}) {
  let offset = startAt === undefined ? 0 : Number(startAt) - Date.now();
  let stopped = null;   // 멈춘 시각(ms) 또는 null(흐르는 중)
  const now = () => (stopped !== null ? stopped : Date.now() + offset);
  const clock = {
    now,
    advance(ms) { if (stopped !== null) stopped += Number(ms); else offset += Number(ms); return now(); },
    set(ms) { if (stopped !== null) stopped = Number(ms); else offset = Number(ms) - Date.now(); return now(); },
    freeze() { if (stopped === null) stopped = now(); return stopped; },
    resume() { if (stopped !== null) { offset = stopped - Date.now(); stopped = null; } return now(); },
    get frozen() { return stopped !== null; },
  };
  if (frozen) stopped = startAt === undefined ? now() : Number(startAt);   // startAt 을 줬으면 정확히 그 시각에 멈춘다 (1ms 도 밀리지 않게)
  return clock;
}

/* ---------- 가짜 발급처 (spec 8 의 GET …/session) ---------- */
// 진짜 함수와 같은 식: 열쇠 = SHA-256('seedance-maker|비밀번호|키'), 서명 = HMAC-SHA256(열쇠, 만료 숫자의 글자)
const keyFrom = (password, apiKey) => createHash('sha256').update(`seedance-maker|${password}|${apiKey}`).digest();
const signWith = (key, expText) => createHmac('sha256', key).update(String(expText)).digest('hex');
const NO_STORE = Object.freeze({ 'cache-control': 'no-store' });

export async function startIssuer({ now = Date.now, slowMs = 1500 } = {}) {
  // 비밀 값은 띄울 때마다 새로 만든다 — 파일에 비밀번호처럼 보이는 글자를 적어 두지 않는다
  const freshKey = () => keyFrom(randomBytes(12).toString('hex'), randomBytes(12).toString('hex'));
  const keys = { real: freshKey(), empty: keyFrom('', '') };   // real 은 rotateKey() 가 바꾼다
  let mode = 'ok';
  let slow = slowMs;
  let port = 0;
  let listening = false;
  const records = [];
  const minted = new Set();
  const users = new Map();     // 사람별 계정: 번호 → { login, name, role, active, ver, accounts, dailyCredits, monthlyCredits }
  let teamLogin;               // undefined = 이 칸을 모르는 예전 함수처럼 답한다
  let hook = null;             // 답하기 바로 전에 부른다 (첫 확인과 띄우기 직전 확인 사이에 배정을 바꾸는 시험)
  const held = new Set();      // 잡아 둔 응답 (slow · hang) — 꺼질 때 끊는다
  const sockets = new Set();

  // 진짜 함수의 tokenValid 와 같다: 모양 · 만료(now 보다 작으면 틀림) · 서명
  function tokenValid(token, key) {
    const m = PASS_SHAPE.exec(token || '');
    if (!m) return false;
    if (Number(m[1]) < now()) return false;
    return timingSafeEqual(Buffer.from(m[2], 'hex'), Buffer.from(signWith(key, m[1]), 'hex'));
  }
  function signerOf(token) {
    const m = PASS_SHAPE.exec(token || '');
    if (!m) return '';
    if (m[2] === signWith(keys.real, m[1])) return 'real';
    return m[2] === signWith(keys.empty, m[1]) ? 'empty' : 'other';
  }

  function hold(res, ms, then) {
    const item = { res, timer: null };
    held.add(item);
    res.on('close', () => { clearTimeout(item.timer); held.delete(item); });   // 요청한 쪽이 먼저 끊었다
    if (ms === null) return;
    item.timer = setTimeout(() => { held.delete(item); if (!res.destroyed) then(); }, ms);
    item.timer.unref();
  }
  function dropHeld() {
    for (const item of [...held]) { clearTimeout(item.timer); held.delete(item); item.res.destroy(); }
  }

  function handle(req, res) {
    const url = new URL(req.url, 'http://issuer.invalid');
    const route = url.pathname.replace(/^\/(functions\/v1\/)?seedance-maker\/?/, '');   // 진짜 함수와 같은 방법으로 길을 읽는다
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET' || (route !== 'session' && route !== 'session-moved')) { send(404, { error: '허용되지 않은 경로입니다.' }); return; }
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const m = /^mk1\.(\d{10,16})\./.exec(bearer);
    const record = { at: Date.now(), mode, method: req.method, path: url.pathname, pass: bearer ? sha256(bearer).slice(0, 16) : '',
      exp: m ? Number(m[1]) : null, signedBy: signerOf(bearer), status: 0 };
    records.push(record);
    const answer = (status, body, headers) => { record.status = status; send(status, body, headers); };
    const refuse = () => answer(401, { ok: false, reason: 'invalid' }, NO_STORE);
    const accept = (fields = {}) => answer(200, { ok: true, app: 'seedance-maker', expiresAt: Number(m[1]), ...fields }, NO_STORE);
    const good = (key = keys.real) => !!m && tokenValid(bearer, key);
    const likeSpec = (key) => {
      if (hook) hook(bearer);
      const team = teamLogin === undefined ? {} : { teamLogin };
      const p = USER_PASS.exec(bearer);
      if (p) {
        const user = users.get(p[1]);
        const fine = user && user.active && user.ver === Number(p[2]) && Number(p[3]) >= now() && p[4] === signWith(keys.real, `mk2|${p[1]}|${p[2]}|${p[3]}`);
        if (!fine) { refuse(); return; }
        const { active: _active, ver: _ver, ...shown } = user;
        answer(200, { ok: true, app: 'seedance-maker', expiresAt: Number(p[3]), teamLogin: teamLogin !== false, user: { id: p[1], ...shown } }, NO_STORE);
        return;
      }
      if (good(key) && teamLogin !== false) accept(team); else refuse();
    };

    if (route === 'session-moved') { likeSpec(); return; }
    switch (mode) {
      case 'slow': hold(res, slow, () => likeSpec()); return;
      case 'hang': hold(res, null); return;
      case 'error500': answer(500, { error: 'internal' }); return;
      case 'html':
        record.status = 200;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><title>ok</title><p>ok</p>');
        return;
      case 'no-ok': answer(200, { app: 'seedance-maker', expiresAt: m ? Number(m[1]) : 0 }); return;
      case 'wrong-expires': if (good()) accept({ expiresAt: Number(m[1]) + 1000 }); else refuse(); return;
      case 'wrong-app': if (good()) accept({ app: 'another-app' }); else refuse(); return;
      case 'redirect':
        record.status = 307;
        res.writeHead(307, { location: `http://127.0.0.1:${port}/functions/v1/seedance-maker/session-moved` });
        res.end();
        return;
      case 'accepts-everything': if (m) accept(); else refuse(); return;
      case 'accepts-empty-key': likeSpec(keys.empty); return;
      case 'refuse-all': refuse(); return;
      case 'not-configured': answer(503, { ok: false, reason: 'not_configured' }, NO_STORE); return;
      case 'unmarked-401': answer(401, { error: { message: '로그인이 만료되었습니다. 메이커에서 다시 로그인하세요.' } }); return;
      case 'not-found': answer(404, { error: '허용되지 않은 경로입니다.' }); return;
      default: likeSpec();   // 'ok'
    }
  }

  const server = http.createServer(handle);
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });

  function listen(wanted) {
    return new Promise((resolve, reject) => {
      const onError = (e) => reject(e);
      server.once('error', onError);
      server.listen(wanted, '127.0.0.1', () => { server.off('error', onError); listening = true; port = server.address().port; resolve(); });
    });
  }
  async function stopListening() {
    if (!listening) return;
    listening = false;
    dropHeld();
    const closed = new Promise((resolve) => { server.close(() => resolve()); });
    for (const socket of sockets) socket.destroy();
    await closed;
  }
  // 같은 포트를 다시 연다 (서버의 authUrl 은 바꿀 수 없다). 그사이 다른 프로그램이 포트를 가져갔으면 잠깐 다시 해 본다
  async function listenAgain() {
    for (let attempt = 0; ; attempt += 1) {
      try { await listen(port); return; } catch (e) {
        if (e.code !== 'EADDRINUSE' || attempt >= 40) throw new Error(`가짜 발급처가 포트 ${port} 를 다시 열지 못했어요 (${e.code || e.message})`);
        await sleep(50);
      }
    }
  }
  await listen(0);

  const issuer = {
    get url() { return `http://127.0.0.1:${port}/functions/v1/seedance-maker`; },
    get port() { return port; },
    get keys() { return { real: keys.real, empty: keys.empty }; },
    rotateKey() { keys.real = freshKey(); },   // 비밀번호를 바꾼 것과 같다: 이미 내준 통행증은 이제 401 + 표식
    mode: () => mode,
    async setMode(name, { slowMs: nextSlow } = {}) {
      if (!ISSUER_MODES.includes(name)) throw new TypeError(`모르는 발급처 방식: ${name} (쓸 수 있는 것: ${ISSUER_MODES.join(', ')})`);
      if (nextSlow !== undefined) slow = Number(nextSlow);
      mode = name;
      if (name === 'down') await stopListening(); else if (!listening) await listenAgain();
    },
    mintPass({ expInMs = 3_600_000, exp, key = 'real' } = {}) {
      const label = Buffer.isBuffer(key) ? `key:${key.toString('hex')}` : String(key);
      if (!Buffer.isBuffer(key) && !['real', 'empty', 'wrong'].includes(label)) throw new TypeError(`모르는 열쇠: ${label} ('real' | 'empty' | 'wrong' | Buffer)`);
      let at = exp === undefined ? Math.floor(now() + Number(expInMs)) : Number(exp);
      if (exp === undefined) { while (minted.has(`${label}:${at}`)) at += 1; }   // 연달아 만든 통행증이 같지 않게
      minted.add(`${label}:${at}`);
      const signature = label === 'wrong' ? randomBytes(32).toString('hex') : signWith(Buffer.isBuffer(key) ? key : keys[label], at);
      return `mk1.${at}.${signature}`;
    },
    // 사람 하나를 만들거나 고친다 (중지 · 배정 · 한도를 바꾸는 것도 이것으로)
    setUser(id, changes = {}) {
      const before = users.get(String(id)) || { login: `user${id}`, name: `사용자 ${id}`, role: 'trainee', active: true, ver: 1, accounts: [], dailyCredits: null, monthlyCredits: null };
      users.set(String(id), { ...before, ...changes });
    },
    mintUser(id, { expInMs = 3_600_000, ver, key = keys.real } = {}) {
      const at = Math.floor(now() + Number(expInMs)), v = ver ?? users.get(String(id)).ver;
      return `mk2.${id}.${v}.${at}.${signWith(key, `mk2|${id}|${v}|${at}`)}`;
    },
    setTeamLogin(on) { teamLogin = on; },
    onAsk(fn) { hook = fn; },
    calls: () => records.map((record) => ({ ...record })),
    callsFor: (token) => { const id = sha256(String(token)).slice(0, 16); return records.filter((record) => record.pass === id).map((record) => ({ ...record })); },
    resetCalls: () => { records.length = 0; },
    close: () => stopListening(),
  };
  return issuer;
}

/* ---------- 자료 만들기 ---------- */
// credentials.json 모양 (spec 2). 값은 한눈에 가짜인 글자다 — 진짜 토큰처럼 보이는 것을 저장소에 두지 않는다
export function makeCredentials({ tag = 'main', expiresInSec = DEFAULT_LOGIN_SECONDS, now = Date.now } = {}) {
  return {
    access_token: `fake-access-${tag}`, auth_version: 2, expires_at: Math.floor(now() / 1000) + Number(expiresInSec),
    refresh_token: `fake-refresh-${tag}`, scope: 'openid', token_type: 'Bearer',
  };
}
export function encodeSeed(credentials, { base64 = false } = {}) {
  const text = JSON.stringify(credentials);
  return base64 ? Buffer.from(text, 'utf8').toString('base64') : text;
}
export function seedIdOf(seed) {
  let credentials = seed;
  if (typeof seed === 'string') {
    try { credentials = JSON.parse(seed); } catch { credentials = JSON.parse(Buffer.from(seed, 'base64').toString('utf8')); }
  }
  return sha256(String(credentials.refresh_token));
}
export function makeState({ day, video = {}, board = {}, jobs = {} } = {}, { now = Date.now } = {}) {
  return { v: 1, day: day || kstDay(now()), video: { count: 0, seconds: 0, credits: 0, ...video }, board: { count: 0, credits: 0, ...board }, jobs: { ...jobs } };
}

/* ---------- 서버 ---------- */
const CONFIG_KEYS = ['limits', 'timing', 'paused', 'workspace', 'account', 'allowedOrigins', 'createConcurrency', 'readConcurrency', 'drainSeconds',
  'seedSecret', 'problems', 'configIssues', 'allowEphemeral', 'volumeMountPath', 'authUrl', 'cli', 'port', 'extraAccounts', 'ignoredVariables', 'ffmpeg'];
const TOOL_KEYS = ['login', 'seed', 'state', 'stateBak', 'seedHistory', 'scenario', 'volume', 'dataDir', 'start', 'clock', 'issuer', 'cliEnv', 'fetchImpl', 'httpsGet', 'spawnImpl', 'ffmpegRun'];
const RESTART_KEYS = ['seed', 'start'];
const MERGED = ['cli', 'limits', 'timing'];   // 키별로 합치는 것 (makeConfig 도 그렇게 한다)

function splitOptions(options, toolKeys) {
  const config = {}, tool = {};
  for (const [key, value] of Object.entries(options || {})) {
    if (CONFIG_KEYS.includes(key)) config[key] = value;
    else if (toolKeys.includes(key)) tool[key] = value;
    else throw new TypeError(`모르는 선택: ${key} (설정: ${CONFIG_KEYS.join(', ')} / 시험 도구: ${toolKeys.join(', ')})`);
  }
  return { config, tool };
}
function mergeConfig(base, more) {
  const out = { ...base, ...more };
  for (const key of MERGED) if (base[key] || more[key]) out[key] = { ...base[key], ...more[key] };
  return out;
}
// 진짜 Higgsfield 프로그램처럼 보이는 것은 어떤 시험에서도 띄우지 않는다.
// 이름으로 본다: hf · higgsfield (확장자가 붙어도), 그리고 npm 꾸러미 @higgsfield/… 안의 파일 (command 든 prefixArgs 든)
function assertFakeProgram(cli) {
  const name = String(cli.command || '').split(/[\\/]/).pop().toLowerCase();   // Linux 에서도 「C:\…\hf.exe」를 알아보게 두 구분자를 다 본다
  const real = /^(hf|higgsfield)(\.exe|\.cmd|\.bat|\.ps1|\.com)?$/.test(name)
    || [cli.command, ...(cli.prefixArgs || [])].some((part) => /@higgsfield[\\/]/i.test(String(part || '')));
  if (real) throw new Error(`시험에서는 진짜 Higgsfield 프로그램을 띄우지 않아요: cli.command = ${name}`);
}
const restrict = (file, mode) => { if (process.platform !== 'win32') chmodSync(file, mode); };

function sendRequest(port, method, pathname, { headers, payload, chunked, end, timeoutMs, signal, onRequest }) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let answered = false;
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers, agent: false }, (res) => {
      answered = true;
      const parts = [];
      res.on('data', (chunk) => parts.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const bytes = Buffer.concat(parts);   // 파일 답(mp4)을 그대로 보려는 시험이 쓴다
        const text = bytes.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* JSON 이 아닌 답 */ }
        if (!end) req.destroy();   // 열어 둔 본문은 여기서 끊는다
        resolve({ status: res.statusCode, headers: res.headers, json, text, body: bytes, ms: Math.round(performance.now() - started) });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`서버가 ${timeoutMs}ms 안에 답하지 않았어요: ${method} ${pathname}`)));
    req.on('error', (e) => { if (!answered) reject(e); });   // 답을 받은 뒤의 쓰기 오류(본문을 다 읽지 않고 닫음)는 넘어간다
    if (signal) {
      const cut = () => req.destroy(Object.assign(new Error('요청을 끊었어요'), { name: 'AbortError', code: 'ABORT_ERR' }));
      if (signal.aborted) cut(); else signal.addEventListener('abort', cut, { once: true });
    }
    if (payload && chunked) { req.write(payload); if (end) req.end(); }
    else if (payload && end) req.end(payload);
    else if (payload) req.write(payload);
    else if (end) req.end();
    else req.flushHeaders();
    if (onRequest) onRequest(req);   // 시험이 요청을 직접 다룬다 (더 쓰기 · 끝내기 · 소켓 보기)
  });
}

export async function startServer(options = {}) {
  const { config: givenConfig, tool } = splitOptions(options, TOOL_KEYS);
  const clock = tool.clock || createClock();
  const root = mkdtempSync(path.join(tmpdir(), 'seedance-harness-'));   // seedance-server- 로 시작하면 서버가 「남은 사진 폴더」로 보고 지운다
  const ownIssuer = !tool.issuer;
  let issuer = tool.issuer || null;
  try {
    if (!issuer) issuer = await startIssuer({ now: clock.now });
    return await launch({ givenConfig, tool, clock, root, issuer, ownIssuer });
  } catch (e) {
    if (ownIssuer && issuer) await issuer.close().catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    throw e;
  }
}

async function launch({ givenConfig, tool, clock, root, issuer, ownIssuer }) {
  const side = path.join(root, 'side');   // 가짜 CLI 의 기록 · 시나리오 — 자료 폴더에는 서버가 쓴 것만 있게 따로 둔다
  mkdirSync(side);
  const dataDir = tool.dataDir ? path.resolve(String(tool.dataDir)) : path.join(root, 'data');
  const hf = path.join(dataDir, 'hf');
  const paths = Object.freeze({
    root, dataDir, state: path.join(dataDir, 'state.json'), stateBak: path.join(dataDir, 'state.json.bak'),
    hf, home: path.join(hf, 'home'), credentials: path.join(hf, 'credentials.json'), previous: path.join(hf, 'credentials.prev.json'),
    config: path.join(hf, 'config.json'), candidateDir: path.join(hf, 'candidate'), candidate: path.join(hf, 'candidate', 'credentials.json'),
    history: path.join(hf, 'seed-history.json'), cliLog: path.join(side, 'cli.log'), scenario: path.join(side, 'scenario.json'),
  });
  writeFileSync(paths.cliLog, '');
  writeScenario(paths.scenario, tool.scenario || {});

  /* --- 자료 폴더에 미리 넣기 · 들여다보기 --- */
  const ensureDir = (dir) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); restrict(dir, 0o700); };
  const put = (file, text) => { ensureDir(path.dirname(file)); writeFileSync(file, text, { mode: 0o600 }); restrict(file, 0o600); };
  const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
  const stateText = (value) => (typeof value === 'string' ? value : JSON.stringify(makeState(value, { now: clock.now })));
  const files = {
    writeLogin({ tag = 'file', expiresInSec = DEFAULT_LOGIN_SECONDS, credentials } = {}) {
      const value = credentials || makeCredentials({ tag, expiresInSec, now: clock.now });
      put(paths.credentials, JSON.stringify(value));
      return value;
    },
    readLogin: () => readJson(paths.credentials),
    removeLogin: () => rmSync(paths.credentials, { force: true }),
    writeState: (value) => put(paths.state, stateText(value)),
    writeStateBak: (value) => put(paths.stateBak, stateText(value)),
    readState: () => readJson(paths.state),
    writeSeedHistory: (rows) => put(paths.history, typeof rows === 'string' ? rows : JSON.stringify({ v: 1, seeds: rows })),
    readSeedHistory: () => readJson(paths.history),
  };
  function buildSeed(option) {
    const o = option === true ? {} : option;
    if (o.raw !== undefined) return { secret: String(o.raw), credentials: null, id: null };   // 깨진 씨앗 등 — 글 그대로
    const credentials = o.credentials || makeCredentials({ tag: o.tag || 'seed', expiresInSec: o.expiresInSec ?? DEFAULT_LOGIN_SECONDS, now: clock.now });
    return { secret: encodeSeed(credentials, { base64: o.base64 === true }), credentials, id: seedIdOf(credentials) };
  }

  /* --- 설정 --- */
  let overrides = { ...givenConfig };
  const volume = tool.volume || 'ephemeral';
  const volumes = {
    ephemeral: {},
    mounted: { allowEphemeral: false, volumeMountPath: dataDir },
    parent: { allowEphemeral: false, volumeMountPath: path.dirname(dataDir) },
    missing: { allowEphemeral: false, volumeMountPath: '' },
    elsewhere: { allowEphemeral: false, volumeMountPath: path.join(root, 'other-volume') },
  };
  if (!volumes[volume]) throw new TypeError(`모르는 volume: ${volume} (${Object.keys(volumes).join(', ')})`);
  overrides = { ...volumes[volume], ...overrides };
  if (volume === 'elsewhere') mkdirSync(volumes.elsewhere.volumeMountPath, { recursive: true });
  if (volume !== 'missing') ensureDir(dataDir);

  let seed = null;
  const loginChoice = tool.login === undefined ? (volume === 'missing' ? 'none' : 'file') : tool.login;
  const seedChoice = tool.seed === undefined ? loginChoice === 'seed' : tool.seed;
  if (seedChoice) {
    if (overrides.seedSecret !== undefined) throw new TypeError('seed 와 seedSecret 를 함께 줄 수 없어요');
    seed = buildSeed(seedChoice);
    overrides.seedSecret = seed.secret;
  }
  if (loginChoice === 'file') files.writeLogin();
  else if (loginChoice && typeof loginChoice === 'object') files.writeLogin(loginChoice);
  else if (loginChoice !== 'none' && loginChoice !== 'seed') throw new TypeError(`모르는 login: ${String(loginChoice)}`);
  if (tool.state !== undefined) files.writeState(tool.state);
  if (tool.stateBak !== undefined) files.writeStateBak(tool.stateBak);
  if (tool.seedHistory !== undefined) files.writeSeedHistory(tool.seedHistory);

  function buildConfig() {
    const cli = { command: process.execPath, prefixArgs: [FAKE_CLI_FILE], expectedVersion: '1.1.20', ...overrides.cli };
    assertFakeProgram(cli);
    return makeConfig({ authUrl: issuer.url, ...overrides, cli, dataDir });
  }

  /* --- 로그 --- */
  const logged = [];
  const collect = (level) => (msg, fields) => {
    const line = { level, msg, ...(fields && typeof fields === 'object' ? fields : {}) };
    logged.push(line);
    if (VERBOSE) process.stderr.write(`      [server] ${JSON.stringify(line)}\n`);
  };
  const log = { info: collect('info'), warn: collect('warn'), error: collect('error') };

  /* --- 앱 + http 서버 --- */
  const cliEnv = { ...tool.cliEnv, FAKE_CLI_LOG: paths.cliLog, FAKE_CLI_SCENARIO: paths.scenario };
  let app = null, config = null, httpServer = null, port = 0, running = false;
  const sockets = [];   // 서버가 받은 연결들 (다시 켜도 이어서 모은다) — connections() 가 읽는다
  async function boot() {
    config = buildConfig();
    app = createApp({
      config, now: clock.now, log, extraCliEnv: cliEnv,
      ...(tool.fetchImpl ? { fetchImpl: tool.fetchImpl } : {}), ...(tool.httpsGet ? { httpsGet: tool.httpsGet } : {}),
      ...(tool.spawnImpl ? { spawnImpl: tool.spawnImpl } : {}), ...(tool.ffmpegRun ? { ffmpegRun: tool.ffmpegRun } : {}),
    });
    httpServer = http.createServer(app.handler);
    // 운영(main.mjs · spec 7.1)과 같은 값으로 듣는다
    httpServer.headersTimeout = 15_000;
    httpServer.requestTimeout = 290_000;
    httpServer.keepAliveTimeout = 65_000;
    httpServer.timeout = 0;
    httpServer.on('connection', (socket) => { sockets.push(socket); });
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(config.port || 0, '127.0.0.1', () => { httpServer.off('error', reject); resolve(); });
    });
    port = httpServer.address().port;
    running = true;
  }
  async function stop({ drainMs = 2000 } = {}) {
    if (!running) return;
    running = false;
    try { await app.stop({ drainMs }); } finally {
      httpServer.closeAllConnections();
      await new Promise((resolve) => { httpServer.close(() => resolve()); });
    }
  }

  /* --- 가짜 CLI 기록 --- */
  const readAll = () => readCliLog(paths.cliLog);
  let mark = 0;   // resetCalls() 때까지 읽은 줄 수 — 파일을 비우지 않으니 그 순간 붙던 줄도 잃지 않는다

  let closing = null;
  let ipCount = 0;
  const server = {
    root, dataDir, paths, clock, issuer, files,
    origin: (overrides.allowedOrigins && overrides.allowedOrigins[0]) || ALLOWED_ORIGIN,
    pass: issuer.mintPass(),
    ip: '',   // 모든 요청에 보낼 X-Real-IP ('' = 보내지 않는다 → 서버는 소켓 주소 127.0.0.1 을 손님으로 본다)
    nextIp() { ipCount += 1; return ipCount <= 254 ? `203.0.113.${ipCount}` : `2001:db8::${ipCount.toString(16)}`; },   // 문서용 주소 대역
    get app() { return app; },
    get config() { return config; },
    get httpServer() { return httpServer; },
    get port() { return port; },
    get baseUrl() { return `http://127.0.0.1:${port}`; },
    get seed() { return seed; },

    async start() { await app.start(); return server; },
    stop,
    async restart(changes = {}) {
      const { config: more, tool: how } = splitOptions(changes, RESTART_KEYS);
      await stop();
      if (how.seed !== undefined) {
        if (more.seedSecret !== undefined) throw new TypeError('seed 와 seedSecret 를 함께 줄 수 없어요');
        seed = how.seed ? buildSeed(how.seed) : null;
        more.seedSecret = seed ? seed.secret : '';
      }
      overrides = mergeConfig(overrides, more);
      await boot();
      if (how.start !== false) await app.start();
      return server;
    },
    close({ drainMs = 2000, checkCommands = true } = {}) {
      if (!closing) closing = (async () => {
        let failure = null;
        try { await stop({ drainMs }); } catch (e) { failure = e; }
        let records = [];
        try { records = readAll(); } catch (e) { failure = failure || e; }
        if (ownIssuer) await issuer.close().catch((e) => { failure = failure || e; });
        for (let attempt = 0; attempt < 40 && existsSync(root); attempt += 1) {   // Windows: 아직 끝나지 않은 가짜 CLI 가 파일을 잡고 있을 수 있다
          try { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch (e) { if (attempt === 39) failure = failure || e; }
          if (existsSync(root)) await sleep(100);
        }
        if (failure) throw failure;
        if (existsSync(root)) throw new Error(`시험 임시 폴더를 지우지 못했어요: ${root}`);
        if (checkCommands) assertNoForbiddenCommands(records, 'close');
      })();
      return closing;
    },
    async idle(timeoutMs = 10000) {
      const timer = new AbortController();
      try {
        const all = Promise.all(app.internals.accounts.slots.map((slot) => slot.cli.idle()));   // 계정마다 프로그램 줄이 따로 있다
        const done = await Promise.race([all.then(() => true), sleep(timeoutMs, false, { signal: timer.signal })]);
        assert.ok(done, `${timeoutMs}ms 가 지나도 끝나지 않은 CLI 가 있어요`);
      } finally { timer.abort(); }
    },

    mintPass: (opts) => issuer.mintPass(opts),
    request(method, pathname, { token, origin, ip, body, rawBody, headers, chunked = false, end = true, timeoutMs = 30000, signal, onRequest } = {}) {
      const all = {};
      const address = ip === undefined ? server.ip : ip;
      if (address) all['x-real-ip'] = String(address);
      const from = origin === undefined ? server.origin : origin;
      if (from) all.origin = String(from);
      const pass = token === undefined ? server.pass : token;
      if (pass) all['x-helper-token'] = String(pass);
      let payload = null;
      if (rawBody !== undefined && rawBody !== null) payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
      else if (body !== undefined) payload = Buffer.from(JSON.stringify(body), 'utf8');
      if (payload) {
        all['content-type'] = 'application/json';
        if (chunked) all['transfer-encoding'] = 'chunked'; else all['content-length'] = String(payload.length);
      }
      for (const [name, value] of Object.entries(headers || {})) {
        if (value === null || value === undefined) delete all[name.toLowerCase()]; else all[name.toLowerCase()] = String(value);
      }
      return sendRequest(port, String(method).toUpperCase(), pathname, { headers: all, payload, chunked, end, timeoutMs, signal, onRequest });
    },

    connections: () => sockets.map((socket) => ({ bytesRead: socket.bytesRead, bytesWritten: socket.bytesWritten, destroyed: socket.destroyed })),

    cliCalls: () => readAll().slice(mark),
    resetCalls: () => { mark = readAll().length; },
    allCliCalls: () => readAll(),
    cliCommands: () => readAll().slice(mark).map(commandOf),
    setScenario: (rules) => writeScenario(paths.scenario, rules || {}),

    lines: () => logged.map((line) => ({ ...line })),
    clearLines: () => { logged.length = 0; },
    logText: () => logged.map((line) => JSON.stringify(line)).join('\n'),
  };

  try {
    await boot();
    if (tool.start !== false) await app.start();
  } catch (e) {
    await stop({ drainMs: 0 }).catch(() => {});
    throw e;
  }
  return server;
}
