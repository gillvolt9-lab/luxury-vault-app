'use client';
import { useState } from 'react';
import { Cpu, Loader2, PlugZap, ShieldAlert } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Card, Badge, Button, Field, Toggle, useToast } from '@/components/ui';

const STATUS: Record<string, { tone: any; label: string }> = {
  connected: { tone: 'ok', label: 'Connected (tested)' }, degraded: { tone: 'warn', label: 'Answered unexpectedly' },
  failed: { tone: 'bad', label: 'Test failed' }, not_configured: { tone: 'muted', label: 'No key' },
};
const TASK_LABEL: Record<string, string> = { research: 'Research & claim extraction', script: 'Script writing', package: 'Titles, description, tags', analysis: 'Analytics insights' };

/** AI control center: per-provider key/enable/model/test state from the server, task routing, fallback and spend. */
export function Providers({ st, save, onKeys }: { st: any; save: (section: string, v: any) => Promise<void>; onKeys: () => void }) {
  const q = useApi<any>('/api/providers');
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const d = q.data;
  const test = async (id: string) => {
    setBusy(id);
    try { const r = await api<any>(`/api/providers/${id}/test`, { body: {} }); toast(r.ok ? `${id}: connected in ${r.latencyMs} ms` : `${id}: ${r.error || r.status}`, r.ok ? 'success' : 'error'); }
    catch (e: any) { toast(e.message, 'error'); }
    setBusy(null); q.reload(); onKeys();
  };
  const setLlm = async (patch: any) => { await save('llm', patch); q.reload(); };
  if (!d) return <Card title="AI providers"><div className="text-ink-3 text-[12px]">{q.error || 'Loading…'}</div></Card>;
  const usable = (p: any) => p.id === 'ollama' || (p.configured && p.enabled);
  return (
    <Card title={<span className="flex items-center gap-2"><Cpu className="w-4 h-4 text-gold" />AI providers</span>} subtitle="Local Ollama is the default. External providers only run when you have saved a key and enabled them — the text of your research and scripts is then sent to that company.">
      <div className="space-y-2">
        {d.providers.map((p: any) => {
          const hs = p.health ? STATUS[p.health.status] || { tone: 'muted', label: p.health.status } : p.configured ? { tone: 'warn', label: 'Key saved, not tested' } : { tone: 'muted', label: 'No key' };
          return (
            <div key={p.id} className="grid grid-cols-[180px_1fr_auto] gap-3 items-start py-2.5 border-b border-line last:border-0">
              <div><div className="text-[13px]">{p.name}</div><div className="text-[11px] text-ink-3">{p.pricing}</div></div>
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap"><Badge tone={hs.tone}>{hs.label}</Badge>{p.health?.at && <span className="text-[11px] text-ink-3">{fmt.ago(p.health.at)}{p.health.latencyMs ? ` · ${p.health.latencyMs} ms` : ''}{p.health.models ? ` · ${p.health.models.length} models` : ''}</span>}{p.health?.modelAvailable === false && <Badge tone="warn">model {p.model} not listed</Badge>}</div>
                {p.health?.error && <div className="text-[11px] text-bad break-words">{p.health.error}</div>}
                <div className="flex items-center gap-2 text-[11.5px]"><span className="text-ink-3">Model</span>
                  <ModelPicker id={p.id} value={p.model} models={p.health?.models || []} onChange={(m: string) => setLlm(p.id === 'ollama' ? { model: m } : { [`${p.id}Model`]: m })} />
                </div>
                <div className="text-[11px] text-ink-3">This month: {p.usage.calls} call(s){p.usage.failures ? `, ${p.usage.failures} failed` : ''}, {p.usage.tokens.toLocaleString()} tokens, cost {p.usage.usd == null ? 'unknown (no published price for this model)' : `$${p.usage.usd.toFixed(4)}`}{p.usage.avgLatencyMs ? `, avg ${(p.usage.avgLatencyMs / 1000).toFixed(1)} s` : ''}</div>
                {!p.configured && p.keyUrl && <div className="text-[11px] text-ink-3">Get a key at <span className="text-gold">{p.keyUrl}</span>, then paste it under API keys.</div>}
              </div>
              <div className="flex flex-col items-end gap-2">
                <Button size="sm" icon={busy === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <PlugZap className="w-3 h-3" />} disabled={!!busy || (!p.configured && p.id !== 'ollama')} onClick={() => test(p.id)}>Test</Button>
                {p.external && <label className="flex items-center gap-1.5 text-[11px] text-ink-3">Use<Toggle checked={p.enabled} disabled={!p.configured} onChange={v => setLlm({ enabled: { [p.id]: v } })} /></label>}
              </div>
            </div>);
        })}
      </div>
      <div className="grid grid-cols-2 gap-4 mt-4">
        <div className="space-y-2">
          <div className="label">Task routing</div>
          <Field label="Default provider"><select className="input" value={d.defaultProvider} onChange={e => setLlm({ provider: e.target.value })}>{d.providers.filter(usable).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          {Object.entries(d.routes).map(([t, r]: any) => (
            <div key={t} className="grid grid-cols-[1fr_150px] gap-2 items-center text-[12px]"><span>{TASK_LABEL[t]}<span className="block text-[10.5px] text-ink-3">runs on: {r.chain.join(' → ')}</span></span>
              <select className="input h-7.5" value={r.setting} onChange={e => setLlm({ routes: { [t]: e.target.value } })}><option value="default">Default</option>{d.providers.filter(usable).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>))}
        </div>
        <div className="space-y-3">
          <div className="label">Reliability & spend</div>
          <div className="flex items-center justify-between text-[12.5px]"><div>Fallback to another enabled provider<div className="text-[11px] text-ink-3">Only when the first fails; never on budget or key errors you must fix</div></div><Toggle checked={d.fallback} onChange={v => setLlm({ fallback: v })} /></div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Timeout (s)"><input type="number" min={10} max={900} className="input tabular" defaultValue={d.timeoutSec} onBlur={e => +e.target.value !== d.timeoutSec && setLlm({ timeoutSec: +e.target.value })} /></Field>
            <Field label="Retries (temporary errors)"><input type="number" min={0} max={5} className="input tabular" defaultValue={d.maxRetries} onBlur={e => +e.target.value !== d.maxRetries && setLlm({ maxRetries: +e.target.value })} /></Field>
          </div>
          <div className="text-[12px]">Paid AI this month: <span className="tabular">${d.budget.monthUsd.toFixed(2)}</span> of <span className="tabular">${d.budget.limitUsd}</span> (per video ${d.budget.perVideoUsd}). Calls stop when a budget is reached. <span className="text-ink-3">Budgets are set in the Runner settings.</span></div>
          <div className="flex gap-2 text-[11px] text-ink-3"><ShieldAlert className="w-3.5 h-3.5 shrink-0 text-warn" />Vision QC always runs locally. Keys stay in the macOS Keychain and are never shown or logged.</div>
        </div>
      </div>
    </Card>
  );
}

function ModelPicker({ id, value, models, onChange }: { id: string; value: string; models: string[]; onChange: (m: string) => void }) {
  const [v, setV] = useState(value);
  if (models.length) return <select className="input h-7 max-w-72" value={value} onChange={e => onChange(e.target.value)} aria-label={`${id} model`}>{[...new Set([value, ...models])].map(m => <option key={m}>{m}</option>)}</select>;
  return <span className="flex gap-1"><input className="input h-7 w-64 font-mono text-[11px]" value={v} onChange={e => setV(e.target.value)} aria-label={`${id} model`} />{v !== value && <Button size="sm" onClick={() => onChange(v)}>Save</Button>}</span>;
}
