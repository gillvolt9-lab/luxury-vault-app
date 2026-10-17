'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

// Same-origin in the packaged app; the dev server (next dev on :3000) talks to the local service.
export const API_BASE = process.env.NEXT_PUBLIC_API || (typeof window !== 'undefined' && window.location.port === '3000' ? 'http://127.0.0.1:3199' : '');
export const media = (p?: string | null) => (!p ? '' : p.startsWith('http') ? p : API_BASE + p);

export async function api<T = any>(path: string, init: { method?: string; body?: any; headers?: Record<string, string>; raw?: BodyInit } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method: init.method || (init.body || init.raw ? 'POST' : 'GET'),
      headers: init.raw ? init.headers : { 'Content-Type': 'application/json', ...(init.headers || {}) },
      body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    });
  } catch {
    throw new Error('Local service unreachable. It may be starting or has stopped.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

/** Fetch + optional polling. Pauses while the window is hidden. */
export function useApi<T = any>(path: string | null, interval = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try { const d = await api<T>(path); if (n === seq.current) { setData(d); setError(null); } }
    catch (e: any) { if (n === seq.current) setError(e.message); }
    finally { if (n === seq.current) setLoading(false); }
  }, [path]);
  useEffect(() => {
    setLoading(!!path); setData(null);
    load();
    if (!interval || !path) return;
    const t = setInterval(() => { if (!document.hidden) load(); }, interval);
    return () => clearInterval(t);
  }, [path, interval, load]);
  return { data, error, loading, reload: load, setData };
}

export const fmt = {
  ago(iso?: string | null): string {
    if (!iso) return '—';
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 0) return fmt.until(iso);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  },
  until(iso?: string | null): string {
    if (!iso) return '—';
    const s = (Date.parse(iso) - Date.now()) / 1000;
    if (s < 0) return fmt.ago(iso);
    if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))}m`;
    if (s < 86400) return `in ${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
    return `in ${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  },
  dt(iso?: string | null, tz?: string) { return iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz }) : '—'; },
  time(iso?: string | null, tz?: string) { return iso ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz }) : '—'; },
  dur(sec?: number | null) { if (sec == null) return '—'; const m = Math.floor(sec / 60), s = Math.round(sec % 60); return m ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`; },
  bytes(n?: number) { if (!n) return '—'; return n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`; },
  num(n?: number | null) { if (n == null) return '—'; return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : n.toLocaleString(); },
};

export const STAGE_LABEL: Record<string, string> = { discover: 'Discovery', research: 'Research', script: 'Script', voice: 'Voice', footage: 'Footage', render: 'Render', qc: 'QC', package: 'Package', publish: 'Publish' };
export const STATUS_LABEL: Record<string, string> = { idea: 'Idea', in_production: 'In production', awaiting_approval: 'Awaiting approval', approved: 'Approved', blocked: 'Blocked', published: 'Publicly published', uploaded: 'On YouTube (not public)', dry_run: 'Dry run', archived: 'Archived' };

/** Selected story id, kept in the URL (?story=) and remembered per workspace. */
export function useStoryParam(scope: string): [string | null, (id: string | null) => void] {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('story');
    let stored: string | null = null;
    try { stored = localStorage.getItem(`lv.story.${scope}`); } catch { /* storage unavailable */ }
    setId(q || stored);
  }, [scope]);
  const set = useCallback((v: string | null) => {
    setId(v);
    const url = new URL(window.location.href);
    if (v) url.searchParams.set('story', v); else url.searchParams.delete('story');
    window.history.replaceState(null, '', url);
    try { v ? localStorage.setItem(`lv.story.${scope}`, v) : localStorage.removeItem(`lv.story.${scope}`); } catch { /* ignore */ }
  }, [scope]);
  return [id, set];
}
