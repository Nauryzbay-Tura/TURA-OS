import { useEffect, useState, useCallback } from 'react';
import { errText } from './api';

export function useRoute(): [string, (r: string) => void] {
  const [r, setR] = useState(location.hash.slice(1) || '/');
  useEffect(() => { const h = () => setR(location.hash.slice(1) || '/'); addEventListener('hashchange', h); return () => removeEventListener('hashchange', h); }, []);
  return [r, (to: string) => { location.hash = to; }];
}

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => { let live = true; setLoading(true); fn().then((d) => { if (live) { setData(d); setError(null); } }).catch((e) => live && setError(errText(e))).finally(() => live && setLoading(false)); return () => { live = false; }; }, [...deps, n]);
  return { data, error, loading, reload: useCallback(() => setN((x) => x + 1), []) };
}

