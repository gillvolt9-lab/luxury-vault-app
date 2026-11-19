'use client';
import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard, Bot, Compass, ShieldCheck, PenLine, ScanSearch, Library, Clapperboard, AudioLines,
  Layers, BadgeCheck, ImageIcon, CalendarDays, PlaySquare, LineChart, Server, Gauge, Stethoscope, Scissors, MessageSquare, Target, Settings, Search, HelpCircle, Command,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { api, useApi, fmt } from '@/lib/api';
import { ToastProvider, Dot } from './ui';

export const NAV = [
  { name: 'Dashboard', href: '/', icon: LayoutDashboard, key: '1' },
  { name: 'Automated Channel Runner', href: '/runner', icon: Bot, key: '2' },
  { name: 'Discover', href: '/discover', icon: Compass, key: '3' },
  { name: 'Research & Fact-Check', href: '/research', icon: ShieldCheck, key: '4' },
  { name: 'Script Studio', href: '/script', icon: PenLine, key: '5' },
  { name: 'Footage Intelligence', href: '/footage', icon: ScanSearch, key: '6' },
  { name: 'Asset Library', href: '/assets', icon: Library, key: '7' },
  { name: 'Video Editor', href: '/editor', icon: Clapperboard, key: '8' },
  { name: 'Voice & Captions', href: '/voice', icon: AudioLines, key: '9' },
  { name: 'Render Queue', href: '/render', icon: Layers },
  { name: 'Quality Control', href: '/qc', icon: BadgeCheck },
  { name: 'Thumbnails & Metadata', href: '/publishing', icon: ImageIcon },
  { name: 'Publishing Calendar', href: '/calendar', icon: CalendarDays },
  { name: 'Published Videos', href: '/published', icon: PlaySquare },
  { name: 'Analytics & Growth', href: '/analytics', icon: LineChart },
  { name: 'Resource Manager', href: '/resources', icon: Gauge },
  { name: 'Diagnostics', href: '/diagnostics', icon: Stethoscope },
  { name: 'Monetization', href: '/monetization', icon: Target },
  { name: 'Clipping Studio', href: '/clips', icon: Scissors },
  { name: 'AI Command Center', href: '/assistant', icon: MessageSquare },
  { name: 'Cloud & Local Workers', href: '/workers', icon: Server },
];

function Logo() {
  return (
    <div className="flex items-center gap-2.5 px-4 h-[58px] border-b border-line" data-tauri-drag-region>
      <svg viewBox="0 0 32 32" className="w-7 h-7 shrink-0" aria-hidden>
        <defs><linearGradient id="lvg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#f1d590" /><stop offset="1" stopColor="#b8913f" /></linearGradient></defs>
        <path d="M16 2 28 8v9c0 6.5-5 11.5-12 13C9 28.5 4 23.5 4 17V8z" fill="none" stroke="url(#lvg)" strokeWidth="1.4" />
        <path d="M10 10l6 13 6-13M13 10h6" fill="none" stroke="url(#lvg)" strokeWidth="1.4" />
      </svg>
      <div className="leading-none" data-tauri-drag-region>
        <div className="font-display text-[15px] tracking-[0.18em] gold-text">LUXURY VAULT</div>
        <div className="text-[8.5px] tracking-[0.32em] text-ink-3 mt-1">AUTOMATE · CREATE · GROW</div>
      </div>
    </div>
  );
}

function Sidebar({ counts }: { counts: Record<string, number> }) {
  const path = usePathname();
  const badge: Record<string, number | undefined> = { '/qc': counts.awaiting_approval || undefined, '/runner': counts.blocked || undefined, '/diagnostics': counts.problems || undefined };
  const item = (n: { name: string; href: string; icon: any }) => {
    const active = n.href === '/' ? path === '/' : path.startsWith(n.href);
    const Icon = n.icon;
    return (
      <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined}
        className={cn('group flex items-center gap-2.5 h-[30px] px-2.5 rounded-md text-[12.5px] transition-colors relative',
          active ? 'bg-gradient-to-r from-gold/[.16] to-gold/[.03] text-gold-2' : 'text-ink-2 hover:text-ink hover:bg-surface-3')}>
        {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-gold" />}
        <Icon className={cn('w-[15px] h-[15px] shrink-0', active ? 'text-gold' : 'text-ink-3 group-hover:text-ink-2')} />
        <span className="truncate flex-1">{n.name}</span>
        {badge[n.href] ? <span className={cn('text-[10px] px-1.5 rounded-full tabular', n.href === '/runner' || n.href === '/diagnostics' ? 'bg-bad/15 text-bad' : 'bg-warn/15 text-warn')}>{badge[n.href]}</span> : null}
      </Link>
    );
  };
  return (
    <aside className="w-[232px] shrink-0 h-screen flex flex-col bg-[#09090a] border-r border-line">
      <Logo />
      <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-0.5" aria-label="Primary">{NAV.map(item)}</nav>
      <div className="px-2 py-2 border-t border-line space-y-0.5">
        {item({ name: 'Settings', href: '/settings', icon: Settings })}
        <a href="https://github.com" onClick={e => { e.preventDefault(); window.dispatchEvent(new CustomEvent('lv:help')); }} className="flex items-center gap-2.5 h-[30px] px-2.5 rounded-md text-[12.5px] text-ink-2 hover:text-ink hover:bg-surface-3"><HelpCircle className="w-[15px] h-[15px] text-ink-3" />Help & shortcuts</a>
      </div>
    </aside>
  );
}

function TopBar({ ov, onSearch }: { ov: any; onSearch: () => void }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => { setNow(new Date()); const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t); }, []);
  const state = ov?.runner?.state;
  return (
    <div className="h-[58px] shrink-0 flex items-center gap-3 px-7 border-b border-line bg-bg/80 backdrop-blur" data-tauri-drag-region>
      <button onClick={onSearch} className="flex items-center gap-2 h-8 px-3 w-[340px] rounded-lg bg-surface-2 border border-line text-ink-3 hover:border-line-2 text-[12.5px]">
        <Search className="w-3.5 h-3.5" /><span className="flex-1 text-left">Search stories, pages, actions…</span><kbd className="flex items-center gap-0.5 text-[10.5px] text-ink-3"><Command className="w-3 h-3" />K</kbd>
      </button>
      <div className="flex-1" data-tauri-drag-region />
      {ov ? (
        <>
          <Link href="/runner" className="flex items-center gap-2 h-7 px-2.5 rounded-full border border-line-2 bg-surface-2 text-[11.5px]">
            <Dot tone={state === 'running' ? 'ok' : state === 'paused' ? 'warn' : 'bad'} pulse={state === 'running'} />
            Runner {state}
            {ov.runner.nextSlot && <span className="text-ink-3">· next {fmt.until(ov.runner.nextSlot)}</span>}
          </Link>
          <Link href="/workers" className="flex items-center gap-2 h-7 px-2.5 rounded-full border border-line-2 bg-surface-2 text-[11.5px]" title={ov.system.llm.error || ''}>
            <Dot tone={ov.system.llm.ok ? 'ok' : 'bad'} /> {ov.system.llm.provider === 'ollama' ? 'Ollama' : 'OpenAI'}
            <Dot tone={ov.system.youtube.connected ? 'ok' : 'muted'} /> YouTube
          </Link>
        </>
      ) : <span className="text-[11.5px] text-bad flex items-center gap-1.5"><Dot tone="bad" />Service offline</span>}
      <div className="text-right leading-tight pl-2" data-tauri-drag-region>
        <div className="text-[11.5px] text-ink-2 tabular">{now?.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</div>
        <div className="text-[11px] text-ink-3 tabular">{now?.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</div>
      </div>
      <div className="w-8 h-8 rounded-full brand-gradient border border-gold/40 grid place-items-center font-display text-[11px] text-gold-2" title="Luxury Vault">LV</div>
    </div>
  );
}

function Palette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const router = useRouter();
  const stories = useApi<any[]>(open ? '/api/stories' : null);
  const items = useMemo(() => {
    const ql = q.toLowerCase();
    const pages = [...NAV, { name: 'Settings', href: '/settings' }].filter(n => n.name.toLowerCase().includes(ql)).map(n => ({ label: n.name, hint: 'Page', go: n.href }));
    const actions = [
      { label: 'Run discovery now', hint: 'Action', run: () => api('/api/discover', { body: {} }) },
      { label: 'Resume runner', hint: 'Action', run: () => api('/api/runner/resume', { body: {} }) },
      { label: 'Pause runner', hint: 'Action', run: () => api('/api/runner/pause', { body: {} }) },
    ].filter(a => a.label.toLowerCase().includes(ql));
    const st = (stories.data || []).filter(s => q && s.title.toLowerCase().includes(ql)).slice(0, 8).map(s => ({ label: s.title, hint: s.status.replace('_', ' '), go: `/story?story=${s.id}` }));
    return [...pages, ...st, ...actions].slice(0, 14) as { label: string; hint: string; go?: string; run?: () => Promise<any> }[];
  }, [q, stories.data]);
  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => { if (open) setQ(''); }, [open]);
  if (!open) return null;
  const choose = async (i: number) => { const it = items[i]; if (!it) return; onClose(); if (it.go) router.push(it.go); else await it.run?.().catch(() => {}); };
  return (
    <div className="fixed inset-0 z-[150] bg-black/60 backdrop-blur-sm flex justify-center pt-[12vh]" onMouseDown={onClose}>
      <div className="card w-[560px] h-fit shadow-2xl overflow-hidden" onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 border-b border-line"><Search className="w-4 h-4 text-ink-3" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Jump to a page, story or action"
            onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(items.length - 1, s + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(0, s - 1)); } if (e.key === 'Enter') choose(sel); if (e.key === 'Escape') onClose(); }}
            className="flex-1 h-12 bg-transparent outline-none text-[14px]" />
        </div>
        <div className="max-h-[50vh] overflow-auto p-1.5">
          {items.map((it, i) => (
            <button key={i} onMouseEnter={() => setSel(i)} onClick={() => choose(i)} className={cn('w-full flex items-center justify-between px-3 h-9 rounded-md text-left text-[13px]', i === sel ? 'bg-gold/10 text-ink' : 'text-ink-2')}>
              <span className="truncate">{it.label}</span><span className="text-[11px] text-ink-3 capitalize">{it.hint}</span>
            </button>
          ))}
          {!items.length && <div className="px-3 py-6 text-center text-ink-3">No matches</div>}
        </div>
      </div>
    </div>
  );
}

function Help({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  const rows = [['⌘K', 'Command palette'], ['⌘1 – ⌘9', 'Jump to the first nine workspaces'], ['⌘,', 'Settings'], ['⌘R', 'Reload view'], ['Esc', 'Close dialogs']];
  return (
    <div className="fixed inset-0 z-[150] bg-black/60 grid place-items-center" onMouseDown={onClose}>
      <div className="card w-[440px] p-5" onMouseDown={e => e.stopPropagation()}>
        <h3 className="font-display text-xl mb-3">Help & shortcuts</h3>
        {rows.map(([k, v]) => <div key={k} className="flex justify-between py-1.5 border-b border-line text-[12.5px]"><span className="text-ink-2">{v}</span><kbd className="font-mono text-gold">{k}</kbd></div>)}
        <p className="text-ink-3 text-[12px] mt-4">The runner only publishes videos that passed QC and were approved (or auto-approved, if you enabled that rule). Every action is recorded in the audit log on the Runner page.</p>
      </div>
    </div>
  );
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const ov = useApi<any>('/api/overview', 10_000);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const router = useRouter();
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!e.metaKey) return;
      if (e.key === 'k') { e.preventDefault(); setPalette(p => !p); }
      if (e.key === ',') { e.preventDefault(); router.push('/settings'); }
      const n = NAV.find(x => x.key === e.key);
      if (n) { e.preventDefault(); router.push(n.href); }
    };
    const h = () => setHelp(true);
    // External links open in the default browser (the native webview has no tabs).
    const ext = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.hasAttribute('download') || !/^https?:/.test(a.href) || a.origin === window.location.origin || /127\.0\.0\.1|localhost/.test(a.hostname)) return;
      e.preventDefault();
      api('/api/open', { body: { url: a.href } }).catch(() => window.open(a.href, '_blank'));
    };
    document.addEventListener('click', ext);
    window.addEventListener('keydown', k); window.addEventListener('lv:help', h);
    return () => { window.removeEventListener('keydown', k); window.removeEventListener('lv:help', h); document.removeEventListener('click', ext); };
  }, [router]);
  return (
    <ToastProvider>
      <div className="flex h-screen">
        <Sidebar counts={ov.data?.counts || {}} />
        <div className="flex-1 min-w-0 flex flex-col">
          <TopBar ov={ov.error ? null : ov.data} onSearch={() => setPalette(true)} />
          <main className="flex-1 overflow-y-auto">{children}</main>
        </div>
      </div>
      <Palette open={palette} onClose={() => setPalette(false)} />
      <Help open={help} onClose={() => setHelp(false)} />
    </ToastProvider>
  );
}
