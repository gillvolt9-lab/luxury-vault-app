'use client';
import { useState } from 'react';
import { api, useApi, fmt } from '@/lib/api';
import { Page, Card, Badge, Progress, Field, ActionButton, Async, Empty, useToast } from '@/components/ui';

const dur = (s: number | null | undefined) => s == null ? '—' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
const CLASS_LABEL: Record<string, string> = { render: 'Rendering', narration: 'Narration', qc: 'Quality control', light: 'Research, scripts, footage, packaging' };

/** Production Resource Manager: live readings, the limits the worker actually obeys, and estimates from real history. */
export default function ResourcesPage() {
  const q = useApi<any>('/api/resources', 10000);
  return (
    <Page title="Resource Manager" subtitle="What this Mac is doing, what it is allowed to do, and when the queue should finish. Limits here control which jobs the worker starts.">
      <Async q={q}>{(d: any) => (
        <div className="grid grid-cols-12 gap-4">
          <Readings d={d} />
          <Limits d={d} onSaved={q.reload} />
          <Queue d={d} onChange={q.reload} />
          <Estimates d={d} />
        </div>
      )}</Async>
    </Page>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: any }) {
  return <div><div className="label">{label}</div><div className={`text-[20px] font-medium ${tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : ''}`}>{value}</div>{sub && <div className="text-[11px] text-ink-3">{sub}</div>}</div>;
}

function Readings({ d }: { d: any }) {
  const m = d.memory, k = d.disk, used = m.totalGb - m.availableGb;
  return (
    <Card className="col-span-12" title="Live readings" subtitle={`Measured ${fmt.ago(d.at)} · refreshes every 10 s`}>
      <div className="grid grid-cols-6 gap-4">
        <Stat label="CPU" value={d.cpu.percent == null ? '—' : `${d.cpu.percent}%`} sub={`${d.cpu.cores} cores · load ${d.cpu.load1}`} />
        <div><Stat label="Memory available" value={`${m.availableGb} GB`} sub={`of ${m.totalGb} GB · pressure ${m.pressure}`} tone={m.pressure === 'critical' ? 'bad' : m.pressure === 'warning' ? 'warn' : undefined} /><Progress value={(used / m.totalGb) * 100} tone={m.pressure === 'normal' ? 'gold' : 'bad'} className="mt-1" /></div>
        <Stat label="Luxury Vault memory" value={`${d.process.treeGb} GB`} sub={`service ${d.process.serviceGb} GB + ${d.process.mediaProcesses.length} media process(es)`} />
        <Stat label="Disk free" value={`${k.freeGb} GB`} sub={`of ${k.totalGb} GB · media ${k.mediaGb ?? '…'} GB`} tone={k.freeGb < d.policy.minFreeDiskGb ? 'bad' : k.freeGb < 20 ? 'warn' : undefined} />
        <Stat label="Jobs" value={`${d.jobs.running.length} running`} sub={`${d.jobs.queuedCount} queued · ${d.jobs.paused} paused · ${d.jobs.failed24h} failed (24 h)`} />
        <Stat label="Committed memory (est.)" value={`${d.gate.committedGb} GB`} sub={`budget ${d.policy.ramBudgetGb} GB`} />
      </div>
      {Object.keys(d.gate.held).length > 0 && <div className="mt-3 text-[12px] space-y-0.5">{Object.entries(d.gate.held).map(([c, why]: any) => <div key={c}><Badge tone="warn">{CLASS_LABEL[c]}</Badge> <span className="text-ink-2">waiting: {why}</span></div>)}</div>}
      <div className="mt-2 text-[11px] text-ink-3">Memory figures come from macOS ({m.source}). The budget is a scheduling rule: it decides what may start, it cannot cap a process that is already running. {d.gpu.note}</div>
    </Card>
  );
}

function Limits({ d, onSaved }: { d: any; onSaved: () => void }) {
  const [v, setV] = useState<any>(d.policy);
  const toast = useToast();
  const num = (k: string, lo: number, hi: number, step = 1) => <input className="input w-20" type="number" min={lo} max={hi} step={step} value={v[k]} onChange={e => setV({ ...v, [k]: Number(e.target.value) })} />;
  const save = async () => { const { maxJobs, ...resources } = v; await api('/api/settings', { method: 'PATCH', body: { runner: { concurrency: maxJobs }, resources: { maxRenders: resources.maxRenders, maxNarration: resources.maxNarration, maxQc: resources.maxQc, maxLight: resources.maxLight, ramBudgetGb: resources.ramBudgetGb, ramReserveGb: resources.ramReserveGb, minFreeDiskGb: resources.minFreeDiskGb } } }); toast('Limits saved — running jobs are not affected', 'success'); onSaved(); };
  return (
    <Card className="col-span-5" title="Limits" subtitle="Applied to the next job the worker starts">
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px]">
        <Field label="All jobs at once">{num('maxJobs', 1, 15)}</Field>
        <Field label="Renders at once">{num('maxRenders', 1, 4)}</Field>
        <Field label="Narration at once">{num('maxNarration', 1, 4)}</Field>
        <Field label="QC at once">{num('maxQc', 1, 4)}</Field>
        <Field label="Light jobs at once" hint="Research, scripts, footage, packaging">{num('maxLight', 1, 12)}</Field>
        <Field label="Memory budget (GB)" hint="Estimated memory of running jobs">{num('ramBudgetGb', 1, 64, 0.5)}</Field>
        <Field label="Keep free for macOS (GB)">{num('ramReserveGb', 0.5, 16, 0.5)}</Field>
        <Field label="Minimum free disk (GB)" hint="Below this, no renders or narration start">{num('minFreeDiskGb', 1, 200)}</Field>
      </div>
      <ActionButton className="mt-3" action={save}>Save limits</ActionButton>
    </Card>
  );
}

const StoryLink = ({ j }: { j: any }) => j.storyId === '_system' ? <span className="flex-1 truncate text-ink-3">{j.title}</span> : <a href={`/story?story=${j.storyId}`} className="flex-1 min-w-0 truncate hover:text-gold" title={j.title}>{j.title}</a>;

function Queue({ d, onChange }: { d: any; onChange: () => void }) {
  const act = (id: string, action: string, body: any = {}) => api(`/api/jobs/${id}/${action}`, { body });
  const etaFor = (id: string) => d.eta.running.find((r: any) => r.id === id);
  return (
    <Card className="col-span-7" title="Jobs" subtitle="Running jobs and the next 50 in the queue (highest priority first)" pad={false}>
      {!d.jobs.running.length && !d.jobs.queued.length ? <Empty title="Queue is empty">Nothing is running or waiting.</Empty> : (
        <div className="divide-y divide-line text-[12px]">
          {d.jobs.running.map((j: any) => { const e = etaFor(j.id); return (
            <div key={j.id} className="flex items-center gap-2 px-4 py-2"><Badge tone="info">running</Badge><span className="w-20">{j.kind}</span><StoryLink j={j} />
              <span className="w-56 text-ink-2">{dur(e?.elapsedSec)} elapsed · {e?.remainingSec == null ? 'no history yet' : `~${dur(e.remainingSec)} left (${e.confidence} confidence)`}</span>
              <ActionButton size="sm" variant="ghost" action={() => act(j.id, 'cancel')} onDone={onChange}>Cancel</ActionButton></div>); })}
          {d.jobs.queued.map((j: any) => (
            <div key={j.id} className="flex items-center gap-2 px-4 py-2"><Badge tone="muted">queued</Badge><span className="w-20">{j.kind}</span><StoryLink j={j} /><span className="w-56 text-ink-3">priority {j.priority}{d.gate.held[j.class] ? ` · waiting: ${d.gate.held[j.class]}` : ''}</span>
              <ActionButton size="sm" variant="ghost" action={() => act(j.id, 'priority', { priority: j.priority + 1 })} onDone={onChange}>↑</ActionButton>
              <ActionButton size="sm" variant="ghost" action={() => act(j.id, 'priority', { priority: j.priority - 1 })} onDone={onChange}>↓</ActionButton>
              <ActionButton size="sm" variant="ghost" action={() => act(j.id, 'pause')} onDone={onChange}>Pause</ActionButton></div>))}
        </div>)}
    </Card>
  );
}

function Estimates({ d }: { d: any }) {
  const rows = Object.entries(d.history).sort((a: any, b: any) => b[1].n - a[1].n);
  return (
    <Card className="col-span-12" title="Estimates from real history" subtitle={`Queue estimated to finish in ${dur(d.eta.batchRemainingSec)} (${new Date(d.eta.batchDoneAt).toLocaleTimeString()}) at the current limits${d.eta.note ? ` — ${d.eta.note}` : ''}`}>
      <div className="grid grid-cols-6 gap-3 text-[12px]">{rows.map(([k, h]: any) => (
        <div key={k}><div className="label">{k}</div><div>{dur(h.medianSec)} <span className="text-ink-3">median</span></div><div className="text-ink-3">{dur(h.p90Sec)} slow case · {h.n} job(s) · {h.confidence}</div></div>))}</div>
    </Card>
  );
}
