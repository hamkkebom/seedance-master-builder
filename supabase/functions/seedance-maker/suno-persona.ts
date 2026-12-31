// 수노 목소리 등록(persona) — 마음에 든 노래의 한 구간을 등록해 두고, 새 노래를 그 느낌으로 부르게 한다 (2026-12-31).
//   근거: docs.sunoapi.org 「Generate Persona」 — taskId·audioId·name·description 필수, 구간(vocalStart~vocalEnd)은 10~30초,
//   한 곡은 한 번만 등록된다. 「Generate Music」·「Extend Music」 — personaId 와 personaModel: style_persona
const ID = /^[A-Za-z0-9_-]{6,80}$/;
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

// 만들기·이어 만들기에 붙일 칸. 목소리를 쓰지 않으면 빈 칸들, 번호가 이상하거나 노래가 아니면 null
export function personaFields(kind: string, personaId: unknown): { personaId?: string; personaModel?: string } | null {
  if (personaId === undefined || personaId === null) return {};
  if (kind !== 'song' || typeof personaId !== 'string' || !ID.test(personaId)) return null;
  return { personaId, personaModel: 'style_persona' };
}

export type PersonaBody = { taskId: string; audioId: string; name: string; description: string; vocalStart: number; vocalEnd: number; style?: string };

// 등록 부탁을 살펴 수노에 보낼 글로 바꾼다. 구간을 안 보내면 수노의 기본값(0~30초)
export function personaRequest(value: unknown): { error: string; body?: undefined } | { error: ''; body: PersonaBody } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: '요청 모양이 맞지 않아요.' };
  const b = value as Record<string, unknown>;
  const taskId = text(b.taskId), audioId = text(b.audioId), name = text(b.name), description = text(b.description), style = text(b.style);
  if (!ID.test(taskId) || !ID.test(audioId)) return { error: '작업 번호나 곡 번호가 맞지 않아요.' };
  if (!name || name.length > 80) return { error: '목소리 이름은 1~80자로 써 주세요.' };
  if (!description || description.length > 1000) return { error: '목소리 설명은 1~1000자로 써 주세요.' };
  if (style.length > 1000) return { error: '스타일은 1000자까지예요.' };
  const seconds = (v: unknown, basic: number) => (v === undefined ? basic : typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN);
  const vocalStart = seconds(b.start, 0), vocalEnd = seconds(b.end, 30);
  if (Number.isNaN(vocalStart) || Number.isNaN(vocalEnd) || vocalStart < 0) {
    return { error: '목소리 구간은 0 이상의 초로 정해 주세요.' };
  }
  const length = Math.round((vocalEnd - vocalStart) * 100) / 100;
  if (length < 10 || length > 30) return { error: '목소리 구간은 10~30초여야 해요.' };
  return { error: '', body: { taskId, audioId, name, description, vocalStart, vocalEnd, ...(style ? { style } : {}) } };
}
