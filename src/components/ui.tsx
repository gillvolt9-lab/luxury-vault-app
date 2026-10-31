'use client';
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, RefreshCw, X, XCircle, ImageOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { media, STATUS_LABEL } from '@/lib/api';

// ------------------------------------------------------------ layout
export function Page({ title, subtitle, actions, children, wide }: { title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={cn('px-7 pt-6 pb-10 animate-fade', wide ? 'max-w-none' : 'max-w-[1500px]')}>
      <header className="flex items-end justify-between gap-6 mb-5">
        <div className="min-w-0">
          <h1 className="font-display text-[28px] leading-tight text-ink">{title}</h1>
          {subtitle && <p className="text-ink-3 mt-1 text-[13px]">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Card({ title, actions, children, className, pad = true, subtitle }: { title?: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={cn('card flex flex-col min-w-0', className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2.5">
          <div className="min-w-0"><h2 className="text-[13px] font-semibold text-ink tracking-wide">{title}</h2>{subtitle && <p className="text-[11.5px] text-ink-3 mt-0.5">{subtitle}</p>}</div>
          {actions && <div className="flex items-center gap-1.5 shrink-0">{actions}</div>}
        </div>
      )}
      <div className={cn('flex-1 min-h-0', pad && 'px-4 pb-4', !title && !actions && pad && 'pt-4')}>{children}</div>
    </section>
  );
}

// ------------------------------------------------------------ controls
type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'rose'; size?: 'sm' | 'md'; loading?: boolean; icon?: React.ReactNode };
export function Button({ variant = 'secondary', size = 'md', loading, icon, className, children, disabled, ...rest }: BtnProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap',
        size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8.5 px-3.5 text-[12.5px]',
        variant === 'primary' && 'bg-gradient-to-b from-gold-2 to-gold text-gold-ink hover:brightness-110 shadow-[0_0_0_1px_rgba(236,201,118,.35),0_6px_20px_-8px_rgba(212,176,98,.5)]',
        variant === 'secondary' && 'bg-surface-3 border border-line-2 text-ink hover:bg-[#222225]',
        variant === 'ghost' && 'text-ink-2 hover:text-ink hover:bg-surface-3',
        variant === 'danger' && 'bg-bad/10 border border-bad/30 text-bad hover:bg-bad/20',
        variant === 'rose' && 'bg-rose/10 border border-rose/30 text-rose hover:bg-rose/20',
        className,
      )}
    >
      {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : icon}
      {children}
    </button>
  );
}

/** Button that runs an async action, shows progress, and reports the result via toast. */
export function ActionButton({ action, success, onDone, ...props }: Omit<BtnProps, 'onClick'> & { action: () => Promise<any>; success?: string; onDone?: (r: any) => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return <Button {...props} loading={busy} onClick={async () => {
    setBusy(true);
    try { const r = await action(); if (success) toast(success, 'success'); onDone?.(r); }
    catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }} />;
}

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cn('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-40', checked ? 'bg-gold' : 'bg-surface-3 border border-line-2')}>
      <span className={cn('inline-block h-3.5 w-3.5 rounded-full transition-transform', checked ? 'translate-x-[18px] bg-gold-ink' : 'translate-x-[3px] bg-ink-3')} />
    </button>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return <label className={cn('block space-y-1.5', className)}><span className="label">{label}</span>{children}{hint && <span className="block text-[11px] text-ink-3">{hint}</span>}</label>;
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: React.ReactNode; count?: number }[] }) {
  return (
    <div className="flex gap-1 border-b border-line mb-4" role="tablist">
      {tabs.map(t => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={cn('px-3 py-2 text-[12.5px] -mb-px border-b-2 transition-colors', value === t.id ? 'border-gold text-ink' : 'border-transparent text-ink-3 hover:text-ink-2')}>
          {t.label}{t.count != null && <span className="ml-1.5 text-[11px] text-ink-3 tabular">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { id: T; label: React.ReactNode }[] }) {
  return (
    <div className="inline-flex p-0.5 rounded-lg bg-surface-2 border border-line">
      {options.map(o => <button key={o.id} onClick={() => onChange(o.id)} className={cn('px-2.5 h-6.5 rounded-md text-[12px] transition-colors', value === o.id ? 'bg-surface-3 text-ink shadow-[0_0_0_1px_var(--color-line-2)]' : 'text-ink-3 hover:text-ink-2')}>{o.label}</button>)}
    </div>
  );
}

// ------------------------------------------------------------ status
const TONES = {
  gold: 'bg-gold/10 text-gold border-gold/25', rose: 'bg-rose/10 text-rose border-rose/25', silver: 'bg-silver/8 text-silver border-silver/15',
  ok: 'bg-ok/10 text-ok border-ok/25', warn: 'bg-warn/10 text-warn border-warn/25', bad: 'bg-bad/10 text-bad border-bad/25', info: 'bg-info/10 text-info border-info/25', muted: 'bg-surface-3 text-ink-3 border-line-2',
};
export type Tone = keyof typeof TONES;
export function Badge({ tone = 'muted', children, className, dot }: { tone?: Tone; children: React.ReactNode; className?: string; dot?: boolean }) {
  return <span className={cn('inline-flex items-center gap-1 px-1.5 h-5 rounded-md border text-[10.5px] font-medium whitespace-nowrap', TONES[tone], className)}>{dot && <span className="w-1.5 h-1.5 rounded-full bg-current" />}{children}</span>;
}
export const statusTone = (s?: string): Tone => ({ idea: 'silver', in_production: 'info', awaiting_approval: 'warn', approved: 'gold', blocked: 'bad', published: 'ok', uploaded: 'info', dry_run: 'rose', skipped: 'muted', archived: 'muted', queued: 'muted', running: 'info', done: 'ok', failed: 'bad', cancelled: 'muted', PASS: 'ok', PASS_WARNING: 'warn', NEEDS_REVISION: 'warn', BLOCKED: 'bad', pass: 'ok', warn: 'warn', fail: 'bad' } as Record<string, Tone>)[s || ''] || 'muted';
/** Shorts are the default and carry no badge; long-form is marked wherever a story appears. */
export const FormatBadge = ({ format }: { format?: string }) => format === 'longform' ? <Badge tone="gold">Long-form</Badge> : null;
export const StatusBadge = ({ status, phase }: { status: string; phase?: string }) => <Badge tone={statusTone(status)} dot>{phase && !['Draft', 'Blocked'].includes(phase) ? phase : STATUS_LABEL[status] || status.replace(/_/g, ' ')}</Badge>;

export function Dot({ tone = 'ok', pulse }: { tone?: 'ok' | 'warn' | 'bad' | 'muted' | 'info' | 'gold'; pulse?: boolean }) {
  const c = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', muted: 'bg-ink-3', info: 'bg-info', gold: 'bg-gold' }[tone];
  return <span className={cn('inline-block w-2 h-2 rounded-full shrink-0', c, pulse && 'pulse-dot')} />;
}

export function Progress({ value, tone = 'gold', className }: { value: number; tone?: 'gold' | 'ok' | 'bad' | 'info' | 'rose'; className?: string }) {
  const c = { gold: 'from-gold to-gold-2', ok: 'from-ok to-ok', bad: 'from-bad to-bad', info: 'from-info to-info', rose: 'from-rose to-rose' }[tone];
  return <div className={cn('h-1.5 rounded-full bg-surface-3 overflow-hidden', className)} role="progressbar" aria-valuenow={Math.round(value)}><div className={cn('h-full rounded-full bg-gradient-to-r transition-[width] duration-500', c)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></div>;
}

export function Stat({ label, value, sub, icon, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon?: React.ReactNode; tone?: 'gold' | 'rose' | 'ok' | 'bad' | 'warn' }) {
  return (
    <div className="card px-4 py-3.5 min-w-0">
      <div className="flex items-center justify-between"><span className="text-[11.5px] text-ink-3">{label}</span>{icon && <span className="text-ink-3">{icon}</span>}</div>
      <div className={cn('mt-1.5 text-[22px] font-semibold tabular leading-none', tone === 'gold' ? 'text-gold-2' : tone === 'rose' ? 'text-rose' : tone === 'ok' ? 'text-ok' : tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : 'text-ink')}>{value}</div>
      {sub && <div className="mt-1.5 text-[11.5px] text-ink-3 truncate">{sub}</div>}
    </div>
  );
}

// ------------------------------------------------------------ states
export function Empty({ icon, title, children, action }: { icon?: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-10 px-6">
      {icon && <div className="w-10 h-10 rounded-full bg-surface-3 border border-line-2 grid place-items-center text-gold mb-3">{icon}</div>}
      <div className="text-ink font-medium">{title}</div>
      {children && <div className="text-ink-3 text-[12.5px] mt-1 max-w-sm">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function Loading({ rows = 3, className }: { rows?: number; className?: string }) {
  return <div className={cn('space-y-2.5', className)} aria-busy="true">{Array.from({ length: rows }).map((_, i) => <div key={i} className="skeleton h-10" style={{ opacity: 1 - i * 0.18 }} />)}</div>;
}
export function ErrorBox({ error, retry }: { error: string; retry?: () => void }) {
  const offline = /unreachable/i.test(error);
  return (
    <div className="flex items-start gap-3 p-3 rounded-lg border border-bad/30 bg-bad/5 text-[12.5px]">
      <XCircle className="w-4 h-4 text-bad mt-0.5 shrink-0" />
      <div className="flex-1"><div className="text-ink">{offline ? 'Local service offline' : 'Something went wrong'}</div><div className="text-ink-3 mt-0.5">{error}</div></div>
      {retry && <Button size="sm" variant="ghost" icon={<RefreshCw className="w-3 h-3" />} onClick={retry}>Retry</Button>}
    </div>
  );
}
export function Notice({ tone = 'info', children, action }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; children: React.ReactNode; action?: React.ReactNode }) {
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle;
  return (
    <div className={cn('flex items-center gap-2.5 px-3 py-2 rounded-lg border text-[12.5px]', tone === 'info' && 'border-info/25 bg-info/5', tone === 'warn' && 'border-warn/25 bg-warn/5', tone === 'bad' && 'border-bad/30 bg-bad/5', tone === 'ok' && 'border-ok/25 bg-ok/5')}>
      <Icon className={cn('w-4 h-4 shrink-0', `text-${tone}`)} /><div className="flex-1 text-ink-2">{children}</div>{action}
    </div>
  );
}
/** Render data with loading / error / empty handling. */
export function Async<T>({ q, children, empty, rows }: { q: { data: T | null; error: string | null; loading: boolean; reload: () => void }; children: (d: T) => React.ReactNode; empty?: (d: T) => React.ReactNode | false; rows?: number }) {
  if (q.error && !q.data) return <ErrorBox error={q.error} retry={q.reload} />;
  if (!q.data) return <Loading rows={rows} />;
  const e = empty?.(q.data);
  return <>{e || children(q.data)}</>;
}

// ------------------------------------------------------------ media
export function Thumb({ src, alt = '', className, ratio = '16/9', children }: { src?: string | null; alt?: string; className?: string; ratio?: string; children?: React.ReactNode }) {
  const [err, setErr] = useState(false);
  return (
    <div className={cn('relative overflow-hidden rounded-lg bg-surface-3 shrink-0', className)} style={{ aspectRatio: ratio }}>
      {src && !err ? <img src={media(src)} alt={alt} loading="lazy" onError={() => setErr(true)} className="absolute inset-0 w-full h-full object-cover" />
        : <div className="absolute inset-0 brand-gradient grid place-items-center text-gold/40">{err ? <ImageOff className="w-4 h-4" /> : <span className="font-display text-lg">LV</span>}</div>}
      {children}
    </div>
  );
}

export function Modal({ open, onClose, title, children, footer, width = 520 }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; footer?: React.ReactNode; width?: number }) {
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-sm grid place-items-center p-6 animate-fade" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="card w-full shadow-2xl" style={{ maxWidth: width }} onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-line"><h3 className="font-semibold">{title}</h3><button onClick={onClose} aria-label="Close" className="text-ink-3 hover:text-ink"><X className="w-4 h-4" /></button></div>
        <div className="p-5 max-h-[70vh] overflow-auto">{children}</div>
        {footer && <div className="px-5 py-3 border-t border-line flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ toasts
type ToastT = { id: number; text: string; tone: 'success' | 'error' | 'info' };
const ToastCtx = createContext<(text: string, tone?: ToastT['tone']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastT[]>([]);
  const push = useCallback((text: string, tone: ToastT['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setItems(x => [...x.slice(-3), { id, text, tone }]);
    setTimeout(() => setItems(x => x.filter(t => t.id !== id)), tone === 'error' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed bottom-5 right-5 z-[200] space-y-2 w-[360px]" aria-live="polite">
        {items.map(t => (
          <div key={t.id} className={cn('card px-3.5 py-2.5 flex items-start gap-2.5 shadow-2xl animate-fade text-[12.5px]', t.tone === 'error' && 'border-bad/40', t.tone === 'success' && 'border-ok/30')}>
            {t.tone === 'error' ? <XCircle className="w-4 h-4 text-bad shrink-0 mt-px" /> : t.tone === 'success' ? <CheckCircle2 className="w-4 h-4 text-ok shrink-0 mt-px" /> : <Info className="w-4 h-4 text-info shrink-0 mt-px" />}
            <span className="flex-1 text-ink-2">{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function KV({ k, v, mono }: { k: React.ReactNode; v: React.ReactNode; mono?: boolean }) {
  return <div className="flex items-center justify-between gap-3 py-1.5 text-[12.5px]"><span className="text-ink-3">{k}</span><span className={cn('text-ink-2 text-right truncate', mono && 'font-mono text-[11.5px]')}>{v}</span></div>;
}

export function ChipEditor({ values, onChange, placeholder }: { values: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [v, setV] = useState('');
  const add = () => { const t = v.trim(); if (t && !values.includes(t)) onChange([...values, t]); setV(''); };
  return (
    <div className="flex flex-wrap gap-1.5 p-2 rounded-lg bg-[#0a0a0b] border border-line-2">
      {values.map(t => <span key={t} className="flex items-center gap-1 h-6.5 pl-2.5 pr-1 rounded-md bg-surface-3 border border-line-2 text-[12px]">{t}<button aria-label={`Remove ${t}`} onClick={() => onChange(values.filter(x => x !== t))} className="text-ink-3 hover:text-bad"><X className="w-3 h-3" /></button></span>)}
      <input value={v} onChange={e => setV(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} onBlur={add} placeholder={placeholder} className="flex-1 min-w-[180px] bg-transparent outline-none text-[12.5px] px-1" />
    </div>
  );
}
