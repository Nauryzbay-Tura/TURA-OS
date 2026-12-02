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

export interface Me { id: string; name: string; roles: { code: string; name: string }[]; permissions: string[]; specialistId: string | null; partnerId: string | null;
  mfaEnabled: boolean; mfaSetupRequired: boolean; mustChangePassword: boolean; locale: string }

/** Authenticated file download (PDF/DOCX). */
export async function download(url: string, filename?: string) {
  const res = await fetch('/api/v1' + url, { credentials: 'same-origin' });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') ?? '';
  const name = filename ?? (cd.includes('filename="') ? cd.split('filename="')[1].split('"')[0] : 'tura-document');
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export const can = (me: Me, ...p: string[]) => p.some((x) => me.permissions.includes(x));
export const ym = (d = new Date()) => d.toISOString().slice(0, 7);
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const time = (s?: string | null) => (s ? new Date(s).toLocaleTimeString('ru-RU', { timeZone: 'Asia/Almaty', hour: '2-digit', minute: '2-digit' }) : '—');
