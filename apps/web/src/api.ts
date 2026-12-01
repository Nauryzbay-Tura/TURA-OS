export class ApiError extends Error {
  constructor(public status: number, public body: any) { super(body?.message ?? body?.error ?? `HTTP ${status}`); }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch('/api/v1' + url, {
    method, credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), 'x-tura-csrf': '1' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

export const api = {
  get: <T = any>(u: string) => call<T>('GET', u),
  post: <T = any>(u: string, b: unknown = {}) => call<T>('POST', u, b),
  put: <T = any>(u: string, b: unknown = {}) => call<T>('PUT', u, b),
  patch: <T = any>(u: string, b: unknown = {}) => call<T>('PATCH', u, b),
};

/** Money is integer tiyn on the wire. */
export const kzt = (minor: number | null | undefined) =>
  minor == null ? '—' : `${(minor / 100).toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₸`;
export const toMinor = (tenge: string | number) => Math.round(Number(String(tenge).replace(/\s/g, '').replace(',', '.')) * 100);
export const dt = (s?: string | null) => (s ? new Date(s).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export const d = (s?: string | null) => (s ? new Date(s).toLocaleDateString('ru-RU', { timeZone: 'Asia/Almaty' }) : '—');
export const errText = (e: unknown) => (e instanceof ApiError ? (e.body?.message ?? e.body?.error ?? e.message) + (e.body?.details?.duplicateLeadId ? ' (дубль)' : '') : String(e));

export interface Me { id: string; name: string; roles: { code: string; name: string }[]; permissions: string[]; specialistId: string | null; partnerId: string | null }
