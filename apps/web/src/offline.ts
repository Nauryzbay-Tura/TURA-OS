/**
 * TURA Pro offline mode (T-32, ADR-018).
 *
 * - Everything medical stored on the device is AES-GCM encrypted with a NON-EXTRACTABLE WebCrypto key
 *   (the key object lives in IndexedDB but its bytes can never be read by scripts).
 * - Store: `cache` (read-only copies of today/week data, TTL 24 h) and `outbox` (actions to send when online).
 * - Everything is bound to the signed-in user and wiped on logout or when another user signs in.
 * - Nothing medical goes to localStorage, Cache Storage or the service worker (it caches only the app shell).
 */
import { ApiError } from './api';

const DB = 'tura-offline', VER = 1, TTL_MS = 24 * 3600e3;
type Rec = { k: string; iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer; at: number };
export type OutboxItem = { id: string; method: 'PUT' | 'POST'; url: string; body: unknown; label: string; queuedAt: number; error?: string };

let dbp: Promise<IDBDatabase> | null = null;
let disabled = false; // after logout nothing may reopen the store until the next sign-in
function db(): Promise<IDBDatabase> {
  if (disabled) return Promise.reject(new Error('offline store is locked until sign-in'));
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { const d = r.result; for (const s of ['meta', 'cache', 'outbox']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'k' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return db().then((d) => new Promise<T>((res, rej) => { const t = d.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => res(r.result as T); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }));
}
const get = <T>(s: string, k: string) => tx<T | undefined>(s, 'readonly', (o) => o.get(k));
const put = (s: string, v: unknown) => tx(s, 'readwrite', (o) => o.put(v));
const del = (s: string, k: string) => tx(s, 'readwrite', (o) => o.delete(k));
const all = <T>(s: string) => tx<T[]>(s, 'readonly', (o) => o.getAll());

export const supported = () => !disabled && typeof indexedDB !== 'undefined' && !!globalThis.crypto?.subtle;

async function key(): Promise<CryptoKey> {
  const m = await get<{ k: string; key: CryptoKey }>('meta', 'key');
  if (m) return m.key;
  const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await put('meta', { k: 'key', key: k });
  return k;
}
async function seal(k: string, v: unknown): Promise<Rec> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(k) }, await key(), new TextEncoder().encode(JSON.stringify(v)));
  return { k, iv, ct, at: Date.now() };
}
async function open<T>(r: Rec): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv, additionalData: new TextEncoder().encode(r.k) }, await key(), r.ct);
  return JSON.parse(new TextDecoder().decode(pt));
}

/** Bind storage to a user; wipes everything if a different user signs in. */
export async function bindUser(userId: string) {
  disabled = false;
  if (!supported()) return;
  const m = await get<{ k: string; userId: string }>('meta', 'user');
  if (m && m.userId !== userId) await wipe();
  await put('meta', { k: 'user', userId });
}

/** Removes all offline data and the key (logout). */
export async function wipe() {
  if (typeof indexedDB === 'undefined') return;
  const open = dbp; disabled = true; dbp = null;
  if (open) (await open.catch(() => null))?.close();
  await new Promise<void>((res) => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = () => res(); });
  emit();
}

export async function cacheSet(k: string, v: unknown) { if (supported()) await put('cache', await seal(k, v)); }
export async function cacheGet<T>(k: string): Promise<{ value: T; at: number } | null> {
  if (!supported()) return null;
  const r = await get<Rec>('cache', k);
  if (!r) return null;
  if (Date.now() - r.at > TTL_MS) { await del('cache', k); return null; }
  try { return { value: await open<T>(r), at: r.at }; } catch { await del('cache', k); return null; }
}
export async function cacheDel(k: string) { if (supported()) await del('cache', k); }

/** True when the error means "no connection" rather than a server answer. */
export const isNetworkError = (e: unknown) => !(e instanceof ApiError) && (e instanceof TypeError || !navigator.onLine);

/** Time of the oldest offline copy currently shown (null = everything on screen is live). Read by the status bar. */
export let showingCopyFrom: number | null = null;

/** GET with an encrypted fallback copy: online → fresh data (and refresh the copy); offline → last copy (≤ 24 h). */
export async function cachedGet<T>(url: string, fetcher: () => Promise<T>): Promise<T> {
  try {
    const data = await fetcher();
    cacheSet(`get:${url}`, data).catch(() => {});
    if (showingCopyFrom !== null) { showingCopyFrom = null; emit(); }
    return data;
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const c = await cacheGet<T>(`get:${url}`);
    if (!c) throw new Error('Нет связи, и сохранённой копии на телефоне нет. Откройте этот экран, когда появится интернет.');
    showingCopyFrom = Math.min(showingCopyFrom ?? c.at, c.at); emit();
    return c.value;
  }
}

/** Saves fresh copies of these GET endpoints for offline use (ignores failures). */
export async function prefetch(urls: string[], fetch1: (u: string) => Promise<unknown>) {
  for (const u of urls) { try { await cacheSet(`get:${u}`, await fetch1(u)); } catch { /* offline or not allowed */ } }
}

/** Same thresholds as the server's safety alerts (services/api/src/modules/marketplace/report.ts), so the specialist is warned even offline. */
export function localSafetyAlerts(x: { bpBefore?: { sys?: number; dia?: number }; bpAfter?: { sys?: number; dia?: number }; hr?: number; spo2?: number; complaints?: string[] }) {
  const out: string[] = [];
  for (const bp of [x.bpBefore, x.bpAfter]) {
    if (bp?.sys && bp?.dia && (bp.sys >= 180 || bp.dia >= 110)) out.push(`АД ${bp.sys}/${bp.dia}`);
    if (bp?.sys && bp.sys < 90) out.push(`АД ${bp.sys}/${bp.dia ?? '—'} (низкое)`);
  }
  if (x.hr && (x.hr > 130 || x.hr < 45)) out.push(`ЧСС ${x.hr}`);
  if (x.spo2 && x.spo2 < 92) out.push(`SpO2 ${x.spo2}%`);
  if (x.complaints?.includes('chest_pain')) out.push('боль в груди');
  return [...new Set(out)];
}

// ── Outbox ──
export async function enqueue(item: Omit<OutboxItem, 'id' | 'queuedAt'>, dedupeKey?: string) {
  const id = dedupeKey ?? `${Date.now()}-${crypto.getRandomValues(new Uint32Array(1))[0]}`;
  await put('outbox', await seal(`out:${id}`, { ...item, id, queuedAt: Date.now() }));
  emit();
}
export async function outbox(): Promise<OutboxItem[]> {
  if (!supported()) return [];
  const rs = await all<Rec>('outbox');
  const out: OutboxItem[] = [];
  for (const r of rs) { try { out.push(await open<OutboxItem>(r)); } catch { await del('outbox', r.k); } }
  return out.sort((a, b) => a.queuedAt - b.queuedAt);
}
export async function discard(id: string) { await del('outbox', `out:${id}`); emit(); }

let flushing: Promise<{ sent: number; failed: number }> | null = null;
/** Sends queued actions in order. Network failure stops the run (retry later); a server refusal marks the item for the user. */
export function flush(): Promise<{ sent: number; failed: number }> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0, failed = 0;
    for (const it of await outbox()) {
      if (it.error) { failed++; continue; }
      try {
        const res = await fetch('/api/v1' + it.url, { method: it.method, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-tura-csrf': '1' }, body: JSON.stringify(it.body) });
        if (res.ok) { await del('outbox', `out:${it.id}`); sent++; continue; }
        if (res.status === 401) break; // signed out: keep everything, retry after login
        const b = await res.json().catch(() => null);
        await put('outbox', await seal(`out:${it.id}`, { ...it, error: b?.message ?? b?.error ?? `HTTP ${res.status}` })); failed++;
      } catch { break; } // still offline
    }
    emit();
    return { sent, failed };
  })().finally(() => { flushing = null; });
  return flushing;
}

// ── tiny event bus for the status banner ──
const subs = new Set<() => void>();
export function subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn); }; }
function emit() { for (const f of subs) f(); }
