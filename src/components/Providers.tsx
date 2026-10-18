'use client';
import { useState } from 'react';
import { Cpu, Loader2, PlugZap, ShieldAlert, KeyRound, Trash2, Timer } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Card, Badge, Button, Field, Toggle, Segmented, useToast, Modal } from '@/components/ui';
import { cn } from '@/lib/utils';

const TASK_LABEL: Record<string, string> = { research: 'Research & claims', script: 'Script writing', package: 'Titles, description, tags', analysis: 'Analytics insights' };
const step = (v: string | undefined, okWord: string) => v === okWord ? 'ok' : v === 'failed' || v === 'invalid' ? 'bad' : v === 'missing' ? 'muted' : 'warn';

/** AI control center: provider registry state from the server, secure key entry, 3-level verification, routing and decisions. */
export function Providers({ st, save, onKeys }: { st: any; save: (section: string, v: any) => Promise<void>; onKeys: () => void }) {
  const q = useApi<any>('/api/providers', 15000);
  const dec = useApi<any[]>('/api/providers/decisions', 15000);
  const [open, setOpen] = useState<string | null>(null);
  const d = q.data;
  const setLlm = async (patch: any) => { await save('llm', patch); q.reload(); };
  if (!d) return <Card title="AI providers"><div className="text-ink-3 text-[12px]">{q.error || 'Loading…'}</div></Card>;
  const usable = d.providers.filter((p: any) => p.id === 'ollama' || (p.configured && p.enabled));
  return (
    <Card title={<span className="flex items-center gap-2"><Cpu className="w-4 h-4 text-gold" />AI providers & routing</span>}
      subtitle="Local Ollama is the default. A cloud provider only runs when its key is saved, it is switched on, and the task’s privacy and budget rules allow it.">
      <div className="flex flex-wrap items-center gap-3 mb-3 text-[12px]">
        {d.externalKill && <Badge tone="warn">Paid AI kill switch ON — only local AI runs</Badge>}
        <span>Paid AI this month: <b className="tabular">${d.budget.monthUsd.toFixed(2)}</b> of ${d.budget.limitUsd} (per video ${d.budget.perVideoUsd})</span>
        <label className="flex items-center gap-2 ml-auto">Free providers only<Toggle checked={d.freeOnly} onChange={v => setLlm({ freeOnly: v })} /></label>
        <label className="flex items-center gap-2">Allow paid fallback when a free provider fails<Toggle checked={d.allowPaidFallback} onChange={v => setLlm({ allowPaidFallback: v })} /></label>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        {d.providers.map((p: any) => <ProviderCard key={p.id} p={p} expanded={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} setLlm={setLlm} reload={() => { q.reload(); onKeys(); }} />)}
      </div>
      <div className="mt-5">
        <div className="label mb-2">Task routing — who runs each job right now</div>
        <div className="space-y-2">{Object.entries(d.routes).map(([t, r]: any) => <RouteRow key={t} task={t} r={r} usable={usable} all={d.providers} defaultProvider={d.defaultProvider} setLlm={setLlm} />)}</div>
        <div className="grid grid-cols-3 gap-3 mt-3">
          <Field label="Default provider (when a task has no primary)"><select className="input" value={d.defaultProvider} onChange={e => setLlm({ provider: e.target.value })}>{usable.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Timeout (s)"><input type="number" min={10} max={900} className="input tabular" defaultValue={d.timeoutSec} onBlur={e => +e.target.value !== d.timeoutSec && setLlm({ timeoutSec: +e.target.value })} /></Field>
          <Field label="Retries on temporary errors"><input type="number" min={0} max={5} className="input tabular" defaultValue={d.maxRetries} onBlur={e => +e.target.value !== d.maxRetries && setLlm({ maxRetries: +e.target.value })} /></Field>
        </div>
      </div>
      <details className="mt-4"><summary className="cursor-pointer text-[12px] text-ink-3">Recent AI decisions — which provider and model handled each task</summary>
        <div className="mt-2 max-h-64 overflow-auto">{(dec.data || []).map((x: any, i: number) => (
          <div key={i} className="grid grid-cols-[110px_120px_1fr_90px] gap-2 text-[11.5px] py-1 border-b border-line last:border-0">
            <span className="text-ink-3">{fmt.ago(x.at)}</span><span>{TASK_LABEL[x.task] || x.task}</span>
            <span className={cn('truncate', !x.ok && 'text-bad')} title={x.route ? x.route.map((r: any) => `${r.provider}: ${r.reason}`).join('\n') : ''}>{x.provider}{x.model ? ` · ${x.model}` : ''}{x.fallback ? ' (fallback)' : ''}{x.error ? ` — ${x.error}` : ''}</span>
            <span className="tabular text-right">{x.usd == null ? 'cost unknown' : `$${x.usd.toFixed(4)}`}</span></div>))}
          {!dec.data?.length && <div className="text-[12px] text-ink-3 py-2">No AI tasks have run yet.</div>}</div>
      </details>
      <div className="flex gap-2 mt-3 text-[11px] text-ink-3"><ShieldAlert className="w-3.5 h-3.5 shrink-0 text-warn" />Keys are stored in the macOS Keychain (or the server’s secret file), never shown again, never logged. Vision QC always runs locally.</div>
    </Card>
  );
}

function ProviderCard({ p, expanded, onToggle, setLlm, reload }: any) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const models = useApi<any>(expanded && p.configured ? `/api/providers/${p.id}/models` : null);
  const h = p.health;
  const test = async () => { setBusy(true); try { const r = await api<any>(`/api/providers/${p.id}/test`, { body: {} }); toast(r.ok ? `${p.name}: inference OK in ${r.latencyMs} ms` : `${p.name}: ${r.error || r.status}`, r.ok ? 'success' : 'error'); } catch (e: any) { toast(e.message, 'error'); } setBusy(false); reload(); };
  const saveKey = async () => { try { await api(`/api/secrets/${p.keyName}`, { method: 'PUT', body: { value: key } }); setKey(''); toast('Key saved to the Keychain — now run Test', 'success'); reload(); } catch (e: any) { toast(e.message, 'error'); } };
  const removeKey = async () => { try { await api(`/api/secrets/${p.keyName}`, { method: 'PUT', body: { value: '' } }); await setLlm({ enabled: { [p.id]: false } }); setConfirmRemove(false); toast('Key removed and provider switched off', 'success'); reload(); } catch (e: any) { toast(e.message, 'error'); } };
  const prov = (patch: any) => setLlm({ providers: { [p.id]: patch } });
  return (
    <div className={cn('rounded-lg border p-3', p.enabled && p.configured ? 'border-gold/30' : 'border-line')}>
      <div className="flex items-center gap-2">
        <button onClick={onToggle} className="text-left flex-1 min-w-0"><div className="text-[13px] font-medium">{p.name}</div><div className="text-[11px] text-ink-3 truncate">{p.model || 'no model selected'} · {p.billing === 'free' ? 'free' : p.billing === 'paid' ? 'paid' : 'billing unknown'}</div></button>
        {p.external && <Toggle checked={p.enabled} disabled={!p.configured} onChange={v => setLlm({ enabled: { [p.id]: v } })} />}
      </div>
      <div className="flex flex-wrap gap-1 mt-2 text-[10.5px]">
        <Badge tone={p.configured ? 'ok' : 'muted'}>{p.keyName ? (p.configured ? 'key saved' : 'no key') : 'local'}</Badge>
        <Badge tone={step(h?.credentials, 'valid')}>credentials {h?.credentials || 'untested'}</Badge>
        <Badge tone={step(h?.inference, 'ok')}>inference {h?.inference || 'untested'}</Badge>
        <Badge tone={p.production ? 'ok' : 'muted'}>{p.production ? `production ✓ ${p.production.task}` : 'no production task yet'}</Badge>
        {p.cooldown && <Badge tone="warn"><Timer className="w-3 h-3" />{p.cooldown.reason}</Badge>}
      </div>
      {expanded && <div className="mt-3 space-y-2.5 text-[12px]">
        {p.free && <div className="text-[11px] text-ok">{p.free}</div>}
        <div className="text-[11px] text-ink-3">{p.pricing}{p.keyUrl && <> · key: <span className="text-gold">{p.keyUrl}</span></>}</div>
        {p.keyName && <div className="flex gap-2"><input type="password" autoComplete="off" className="input flex-1" placeholder={p.configured ? 'Replace key (saved key is never shown)' : 'Paste API key'} value={key} onChange={e => setKey(e.target.value)} aria-label={`${p.name} API key`} /><Button size="sm" icon={<KeyRound className="w-3 h-3" />} disabled={key.trim().length < 8} onClick={saveKey}>Save key</Button>{p.configured && <Button size="sm" variant="ghost" icon={<Trash2 className="w-3 h-3" />} onClick={() => setConfirmRemove(true)} aria-label="Remove key" />}</div>}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Model">{models.data?.models?.length ? <select className="input" value={p.model} onChange={e => prov({ model: e.target.value })}>{[...new Set([p.model, ...models.data.models])].filter(Boolean).map((m: string) => <option key={m}>{m}</option>)}</select>
            : <input className="input font-mono text-[11px]" defaultValue={p.model} placeholder={p.defaultModel || 'model id'} onBlur={e => e.target.value !== p.model && prov({ model: e.target.value.trim() })} />}</Field>
          {p.external ? <Field label="Billing on your account"><Segmented value={p.billing} onChange={v => prov({ billing: v })} options={[{ id: 'free', label: 'Free' }, { id: 'paid', label: 'Paid' }, { id: 'unknown', label: '?' }]} /></Field> : <div />}
        </div>
        {p.external && <div className="grid grid-cols-2 gap-2 items-end">
          <Field label="Monthly budget ($, blank = overall only)"><input type="number" min={0} className="input tabular" defaultValue={p.budgetUsd ?? ''} onBlur={e => prov({ budgetUsd: e.target.value === '' ? undefined : +e.target.value })} /></Field>
          <label className="flex items-center justify-between gap-2 pb-2">May process unpublished scripts<Toggle checked={p.allowPrivate} onChange={v => prov({ allowPrivate: v })} /></label>
        </div>}
        <div className="text-[11px] text-ink-3">This month: {p.usage.calls} call(s){p.usage.failures ? `, ${p.usage.failures} failed` : ''}, {p.usage.tokens.toLocaleString()} tokens, {p.usage.usd == null ? 'cost unknown' : `$${p.usage.usd.toFixed(4)}`}{p.usage.avgLatencyMs ? `, avg ${(p.usage.avgLatencyMs / 1000).toFixed(1)} s` : ''}</div>
        {h?.error && <div className="text-[11px] text-bad break-words">{h.error}</div>}
        <div className="flex gap-2"><Button size="sm" icon={busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <PlugZap className="w-3 h-3" />} disabled={busy || !p.configured} onClick={test}>Test credentials + inference</Button>
          {p.cooldown && <Button size="sm" variant="ghost" onClick={() => api(`/api/providers/${p.id}/cooldown/clear`, { body: {} }).then(reload)}>Clear cooldown</Button>}</div>
      </div>}
      <Modal open={confirmRemove} onClose={() => setConfirmRemove(false)} title={`Remove the ${p.name} key?`} footer={<><Button variant="ghost" onClick={() => setConfirmRemove(false)}>Cancel</Button><Button variant="danger" onClick={removeKey}>Remove key</Button></>}>
        <p className="text-[12.5px]">The key is deleted from the Keychain and the provider is switched off. Tasks routed to it fall back (if allowed) or wait with a clear reason.</p>
      </Modal>
    </div>
  );
}

function RouteRow({ task, r, usable, all, defaultProvider, setLlm }: any) {
  const name = (id: string) => all.find((p: any) => p.id === id)?.name || id;
  const set = (patch: any) => setLlm({ routing: { [task]: patch } });
  const fallbacks: string[] = r.routing.fallbacks || [];
  const excluded = r.decisions.filter((x: any) => !x.eligible);
  return (
    <div className="grid grid-cols-[170px_170px_1fr_130px] gap-3 items-start text-[12px] py-2 border-b border-line last:border-0">
      <div>{TASK_LABEL[task]}{r.private && <div className="text-[10.5px] text-ink-3">private content</div>}</div>
      <select className="input h-7.5" value={r.routing.primary || 'auto'} onChange={e => set({ primary: e.target.value })} aria-label={`${task} primary`}><option value="auto">Default ({name(defaultProvider)})</option>{usable.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <div className="min-w-0">
        <div className="flex flex-wrap gap-1">{usable.filter((p: any) => p.id !== (r.routing.primary || defaultProvider)).map((p: any) => (
          <button key={p.id} onClick={() => set({ fallbacks: fallbacks.includes(p.id) ? fallbacks.filter(x => x !== p.id) : [...fallbacks, p.id] })} className={cn('px-1.5 py-0.5 rounded border text-[10.5px]', fallbacks.includes(p.id) ? 'border-gold/60 text-gold-2' : 'border-line-2 text-ink-3')}>{fallbacks.includes(p.id) ? `${fallbacks.indexOf(p.id) + 1}. ` : '+ '}{p.name}</button>))}</div>
        <div className={cn('text-[11px] mt-1', r.chain.length ? 'text-ok' : 'text-bad')}>{r.chain.length ? `Runs on: ${r.chain.map(name).join(' → ')}` : 'No eligible provider — jobs for this task will wait with this reason'}</div>
        {excluded.length > 0 && <div className="text-[10.5px] text-ink-3 truncate" title={excluded.map((x: any) => `${name(x.provider)}: ${x.reason}`).join('\n')}>Skipped: {excluded.map((x: any) => `${name(x.provider)} (${x.reason})`).join(', ')}</div>}
      </div>
      <select className="input h-7.5" value={r.routing.strategy || 'preferred'} onChange={e => set({ strategy: e.target.value })} aria-label={`${task} strategy`}><option value="preferred">My order</option><option value="cheapest">Cheapest first</option></select>
    </div>
  );
}
