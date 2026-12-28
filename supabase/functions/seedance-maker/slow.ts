// 오래 생각하는 AI 답을 끊기지 않게 넘겨준다 (2026-12-17 사용자 결정: 오래 생각하는 만큼 잘 쓰니 끊지 않는다)
//   · Supabase 는 요청 하나를 150초에 끊는다 (supabase.com/docs/guides/functions/limits 「Request idle timeout」)
//     → 늦는 답은 번호표(answers.ts)로 넘긴다. 메이커가 번호표를 모르거나(예전 화면) 만들지 못했을 때만,
//       먼저 200 으로 답을 시작하고 진짜 답이 올 때까지 빈칸을 흘려보낸다 (JSON.parse 가 무시한다) — 이 길은 실제로 150초에 끊겼다 (2026-12-28)
//   · 함수 하나가 살아 있는 시간은 유료 요금제에서 400초다. 이것은 코드로 늘릴 수 없다 → 그 직전에 까닭을 적어 끝낸다
//   · 이미 200 으로 시작한 뒤의 실패는 본문에 { error: { message, status } } 로 적는다 (메이커가 읽는다)
export const HOLD_MS = 100_000;
export const BEAT_MS = 10_000;
export const END_MS = 390_000;   // 6분 30초 (2026-12-28 사용자 결정) — 400초에 함수가 꺼지기 전에 까닭을 적을 10초를 남긴다

/* park: 제때 끝나지 않은 답을 맡기고 돌려줄 번호표 (못 만들면 null) · left: 요청한 쪽이 떠났다 */
type Park = (upstream: Promise<Response>, stop: AbortController, leftMs: number) => Promise<Response | null>;
type Options = { holdMs?: number; beatMs?: number; endMs?: number; park?: Park; left?: AbortSignal };

/* 끝까지 받은 답 — DeepSeek 은 생각하는 동안 200 과 빈 줄부터 보낸다. 시작한 것을 다 된 것으로 보면 그 요청이 150초에 끊긴다 */
async function whole(call: Promise<Response>): Promise<Response> {
  const res = await call, type = res.headers.get('content-type');
  return new Response(await res.arrayBuffer(), { status: res.status, headers: type ? { 'Content-Type': type } : {} });
}

export async function slowJson(call: (signal: AbortSignal) => Promise<Response>, headers: Headers, options: Options = {}): Promise<Response> {
  const { holdMs = HOLD_MS, beatMs = BEAT_MS, endMs = END_MS, park, left } = options;
  const stop = new AbortController();
  const started = Date.now();
  const upstream = park ? whole(call(stop.signal)) : call(stop.signal);
  const leave = () => stop.abort();
  if (park) left?.addEventListener('abort', leave);   // 번호표를 주기 전에 떠났으면 AI 요청도 끊는다
  let hold: ReturnType<typeof setTimeout> | undefined;
  const first = await Promise.race([upstream, new Promise<null>((resolve) => { hold = setTimeout(() => resolve(null), holdMs); })]).finally(() => { clearTimeout(hold); left?.removeEventListener('abort', leave); });
  if (first) {   // 보통은 여기서 끝난다 — 상태 번호까지 그대로 넘긴다
    const out = new Headers(headers);
    const type = first.headers.get('content-type');
    if (type) out.set('Content-Type', type);
    // 메이커가 기다리기를 그만두면 AI 요청도 끊는다 — 답을 옆에서 적는 복사본(steps.ts)이 있으면 본문만 닫아서는 끊기지 않는다
    const reader = first.body?.getReader();
    const passing = reader && new ReadableStream<Uint8Array>({
      async pull(ctl) { const { done, value } = await reader.read(); if (done) ctl.close(); else ctl.enqueue(value); },
      cancel() { stop.abort(); },
    });
    return new Response(passing ?? null, { status: first.status, headers: out });
  }
  const ticket = park ? await park(upstream, stop, endMs - (Date.now() - started)) : null;
  if (ticket) return ticket;
  const utf8 = new TextEncoder();
  const out = new Headers(headers);
  out.set('Content-Type', 'application/json; charset=utf-8');
  const failure = (status: number, message: string) => utf8.encode(JSON.stringify({ error: { message, status } }));
  let beat: ReturnType<typeof setInterval> | undefined, end: ReturnType<typeof setTimeout> | undefined;
  const quiet = () => { clearInterval(beat); clearTimeout(end); };
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(ctl) {
      const finish = (bytes: Uint8Array) => { if (closed) return; closed = true; quiet(); ctl.enqueue(bytes); ctl.close(); };
      ctl.enqueue(utf8.encode(' '));
      beat = setInterval(() => { if (!closed) ctl.enqueue(utf8.encode(' ')); }, beatMs);
      end = setTimeout(() => { finish(failure(504, '답이 6분 30초 넘게 걸려 서버가 더 기다릴 수 없어요. 다시 보내 주세요.')); stop.abort(); }, Math.max(0, endMs - (Date.now() - started)));
      // 답을 다 받은 뒤에 한 번에 보낸다 — 받다가 끊기면 반쪽 JSON 대신 까닭이 간다
      upstream.then(async (res) => {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (res.ok) return finish(bytes);
        let message = '';
        try { message = String(JSON.parse(new TextDecoder().decode(bytes))?.error?.message || ''); } catch { /* 글이 아니면 번호만 */ }
        finish(failure(res.status, message));
      }).catch(() => finish(failure(502, 'AI 서버와 연결이 끊겼어요. 다시 보내 주세요.')));
    },
    cancel() { closed = true; quiet(); stop.abort(); },   // 메이커가 기다리기를 그만두면 AI 요청도 끊는다
  });
  return new Response(body, { status: 200, headers: out });
}
