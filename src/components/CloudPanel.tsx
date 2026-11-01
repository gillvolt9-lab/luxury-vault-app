'use client';
import { useEffect, useState } from 'react';
import { api, useApi, fmt } from '@/lib/api';
import { Card, Badge, Button, Field, Segmented, Toggle, Notice, useToast, ActionButton } from '@/components/ui';

/** Cloud operations: mode, coordinator + storage connectivity (real round-trip tests), kill switches, limits, workers, jobs, cost. */
export function CloudPanel({ onChange }: { onChange: () => void }) {
  const q = useApi<any>('/api/cloud', 10000);
  const st = useApi<any>('/api/settings');
  const backups = useApi<any[]>('/api/cloud/backups');
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const d = q.data, c = st.data?.cloud;
  const save = async (patch: any) => { try { await api('/api/settings', { method: 'PATCH', body: { cloud: patch } }); toast('Saved', 'success'); st.reload(); q.reload(); onChange(); } catch (e: any) { toast(e.message, 'error'); } };
  const run = async (key: string, path: string, ok: (r: any) => string) => { setBusy(key); try { const r = await api<any>(path, { body: {} }); toast(ok(r), r.ok === false ? 'error' : 'success'); } catch (e: any) { toast(e.message, 'error'); } setBusy(null); q.reload(); backups.reload(); onChange(); };
  if (!d || !c) return <Card title="Cloud operations"><div className="text-[12px] text-ink-3">{q.error || 'Loading…'}</div></Card>;
  return (
    <Card title="Cloud operations" subtitle={`This instance: ${d.role === 'all' ? 'desktop app (all roles)' : `${d.role} role`} · worker id ${d.thisWorker}`}>
      <div className="grid grid-cols-2 gap-5">
        <div className="space-y-3">
          <Field label="Operating mode" hint="Local: everything on this Mac. Hybrid: a cloud coordinator owns the queue and schedule; this Mac does AI text work with local Ollama. Cloud: set on the server itself."><Segmented value={c.mode} onChange={v => save({ mode: v })} options={[{ id: 'local', label: 'Local' }, { id: 'hybrid', label: 'Hybrid' }, { id: 'cloud', label: 'Cloud' }]} /></Field>
          <Field label="Cloud coordinator URL" hint="https:// address of your deployed Luxury Vault (after approval). Its admin token goes under API keys as CLOUD_ADMIN_TOKEN."><CommitInput value={c.coordinatorUrl} placeholder="https://vault.example.com" onCommit={v => save({ coordinatorUrl: v })} /></Field>
          <div className="flex items-center gap-2"><Button size="sm" disabled={!c.coordinatorUrl || busy === 'coord'} onClick={() => run('coord', '/api/cloud/test', r => r.ok ? 'Coordinator reachable and authenticated' : `Coordinator test failed (health ${r.health?.status}, auth ${r.authenticated?.status})`)}>Test coordinator</Button>
            {d.coordinatorTest && <span className="text-[11.5px]"><Badge tone={d.coordinatorTest.ok ? 'ok' : 'bad'}>{d.coordinatorTest.ok ? 'reachable' : 'failed'}</Badge> <span className="text-ink-3">{fmt.ago(d.coordinatorTest.at)} · health {d.coordinatorTest.health?.status} · ready {d.coordinatorTest.ready?.status} · auth {d.coordinatorTest.authenticated?.status}</span></span>}</div>
          <div className="pt-2 border-t border-line space-y-2">
            <div className="label">Kill switches</div>
            <div className="flex items-center justify-between text-[12.5px]"><span>Pause all workers <span className="block text-[11px] text-ink-3">Queued jobs wait; nothing is lost or retried</span></span><Toggle checked={d.workersPaused} onChange={v => api('/api/cloud/controls', { body: { workersPaused: v } }).then(() => { toast(v ? 'Workers paused' : 'Workers resumed', 'success'); q.reload(); onChange(); })} /></div>
            <div className="flex items-center justify-between text-[12.5px]"><span>Block paid AI providers <span className="block text-[11px] text-ink-3">Stops every OpenAI / Gemini / NVIDIA call immediately</span></span><Toggle checked={d.externalAiKill} onChange={v => api('/api/cloud/controls', { body: { externalAiKill: v } }).then(() => { toast(v ? 'Paid AI blocked' : 'Paid AI allowed', 'success'); q.reload(); onChange(); })} /></div>
            <Field label="Max renders per day (cost cap)" hint={`${d.rendersToday ?? 0} used today (resets 00:00 UTC) · 1–100`}>
              <div className="flex items-center gap-1.5">
                <NumberCommit value={d.maxRendersPerDay} min={1} max={100} onCommit={v => save({ maxRendersPerDay: v })} />
                {[20, 50, 100].map(x => <Button key={x} size="sm" variant={d.maxRendersPerDay === x ? 'primary' : 'ghost'} onClick={() => save({ maxRendersPerDay: x })}>{x}</Button>)}
              </div>
            </Field>
          </div>
        </div>
        <div className="space-y-3">
          <div className="label">Object storage (S3-compatible: Cloudflare R2, Backblaze B2, S3)</div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Endpoint"><CommitInput value={c.storage.endpoint} placeholder="https://<account>.r2.cloudflarestorage.com" onCommit={v => save({ storage: { endpoint: v } })} /></Field>
            <Field label="Bucket (private)"><CommitInput value={c.storage.bucket} placeholder="luxury-vault" onCommit={v => save({ storage: { bucket: v } })} /></Field>
          </div>
          <div className="text-[11px] text-ink-3">Access key and secret go under API keys (S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY) — they are kept in the Keychain, never in the database.</div>
          <div className="flex items-center gap-2 flex-wrap"><Button size="sm" disabled={!d.storage.configured || busy === 'store'} onClick={() => run('store', '/api/cloud/storage/test', r => r.ok ? `Storage OK (${r.latencyMs} ms) — ${r.note}` : `Storage test failed: ${r.error}`)}>Test storage</Button>
            <Button size="sm" disabled={!d.storage.configured || busy === 'bk'} onClick={() => run('bk', '/api/cloud/backup', r => `Backup uploaded (${fmt.bytes(r.bytes)})`)}>Back up now</Button>
            {d.storage.lastTest && <span className="text-[11.5px]"><Badge tone={d.storage.lastTest.ok ? 'ok' : 'bad'}>{d.storage.lastTest.status}</Badge> <span className="text-ink-3">{fmt.ago(d.storage.lastTest.at)}{d.storage.lastTest.note ? ` · ${d.storage.lastTest.note}` : ''}{d.storage.lastTest.error ? ` · ${d.storage.lastTest.error}` : ''}</span></span>}</div>
          <div className="flex items-center justify-between text-[12.5px]"><span>Automatic off-site database backups (every 6 h, keep {c.storage.backupKeep})</span><Toggle checked={!!c.storage.backups} disabled={!d.storage.configured} onChange={v => save({ storage: { backups: v } })} /></div>
          <div className="flex items-center justify-between text-[12.5px]"><span>Archive final deliverables (render, thumbnail, captions)</span><Toggle checked={!!c.storage.archiveDeliverables} disabled={!d.storage.configured} onChange={v => save({ storage: { archiveDeliverables: v } })} /></div>
          {(backups.data || []).length > 0 && <details className="text-[11.5px]"><summary className="cursor-pointer text-ink-3">{backups.data!.length} off-site backup(s)</summary>{backups.data!.slice(0, 10).map(b => <div key={b.key} className="flex items-center gap-2 py-0.5"><span className="flex-1 truncate">{b.key}</span><span className="text-ink-3">{fmt.bytes(b.size)}</span><ActionButton size="sm" variant="ghost" action={() => api('/api/cloud/backups/fetch', { body: { key: b.key } })} success="Downloaded — restore it from Diagnostics & backup">Fetch</ActionButton></div>)}</details>}
          <div className="pt-2 border-t border-line text-[12px] space-y-1">
            <div className="label">Cost this month (estimate)</div>
            <div>Server job time: <span className="tabular">{d.cost.remoteJobHours} h</span> → {d.cost.estimatedComputeUsd == null ? <span className="text-ink-3">set your plan’s hourly price to estimate</span> : <span className="tabular">${d.cost.estimatedComputeUsd}</span>}{d.cost.fixedMonthlyUsd ? <> + fixed <span className="tabular">${d.cost.fixedMonthlyUsd}</span>/mo</> : null} · budget ${d.cost.budgetUsd}</div>
            <div className="text-[11px] text-ink-3">{d.cost.actualBilling}</div>
            <div className="grid grid-cols-2 gap-2"><Field label="Plan $/hour"><CommitInput value={String(c.computeUsdPerHour)} onCommit={v => save({ computeUsdPerHour: +v || 0 })} /></Field><Field label="Fixed $/month"><CommitInput value={String(c.fixedMonthlyUsd || 0)} onCommit={v => save({ fixedMonthlyUsd: +v || 0 })} /></Field></div>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-5 mt-4 pt-3 border-t border-line">
        <div><div className="label mb-1">Workers</div>{d.workers.map((w: any) => <div key={w.id} className="flex items-center gap-2 text-[12px] py-0.5"><Badge tone={w.status === 'offline' ? 'bad' : w.status === 'busy' ? 'info' : 'ok'}>{w.status}</Badge><span className="flex-1 truncate">{w.name || w.id}</span><span className="text-ink-3">{w.location} · {fmt.ago(w.lastSeen)}</span></div>)}{!d.workers.length && <div className="text-[12px] text-ink-3">No workers have reported yet.</div>}</div>
        <div><div className="label mb-1">Queued & running jobs</div>{d.jobs.length ? d.jobs.slice(0, 10).map((j: any) => <div key={j.id} className="flex items-center gap-2 text-[12px] py-0.5"><Badge tone={j.status === 'running' ? 'info' : 'muted'}>{j.status}</Badge><span>{j.kind}</span><span className="text-ink-3 truncate">{j.worker ? `on ${j.worker}` : 'waiting for a worker'}{j.attempts > 1 ? ` · attempt ${j.attempts}` : ''}</span></div>) : <div className="text-[12px] text-ink-3">Queue is empty.</div>}</div>
      </div>
      <Handoff />
      <Acceptance role={d.role} />
      {c.mode === 'hybrid' && !d.coordinatorTest?.ok && <div className="mt-3"><Notice tone="warn">Hybrid mode is selected but the coordinator has not passed a connectivity test — this Mac is not doing any cloud work yet.</Notice></div>}
    </Card>
  );
}

/** Number field that saves on Enter or blur, refusing values outside min–max with a clear message. */
export function NumberCommit({ value, min, max, onCommit }: { value: number; min: number; max: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState(String(value)); const toast = useToast();
  useEffect(() => setV(String(value)), [value]); // a preset or another window changed it
  const commit = () => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) { toast(`Enter a whole number from ${min} to ${max}`, 'error'); setV(String(value)); return; } if (n !== value) onCommit(n); };
  return <input className="input w-20 tabular" type="number" min={min} max={max} value={v} onChange={e => setV(e.target.value)} onBlur={commit} onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} aria-label={`Value from ${min} to ${max}`} />;
}

function CommitInput({ value, placeholder, onCommit }: { value: string; placeholder?: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value || '');
  return <input className="input" value={v} placeholder={placeholder} onChange={e => setV(e.target.value)} onBlur={() => v !== (value || '') && onCommit(v.trim())} onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

/** Mac ⇄ cloud handoff: one side owns the vault at a time (scheduled GitHub Actions runs work it while the Mac is off). */
function Handoff() {
  const q = useApi<any>('/api/cloud/handoff', 30000);
  const d = q.data, cloud = d?.local?.owner === 'cloud';
  return (
    <div className="mt-4 pt-3 border-t border-line">
      <div className="flex items-center gap-3 mb-1"><div className="label">Run in the cloud while this Mac is off</div>
        <Badge tone={cloud ? 'info' : 'muted'}>{cloud ? 'Cloud owns the vault' : 'This Mac owns the vault'}</Badge>
        {d?.storage && (cloud
          ? <ActionButton size="sm" disabled={!!d.running} action={() => api('/api/cloud/handoff', { body: { to: 'mac' } })} success="Taken back — quit and reopen Luxury Vault to load the cloud's work" onDone={q.reload}>Take back to this Mac</ActionButton>
          : <ActionButton size="sm" action={() => api('/api/cloud/handoff', { body: { to: 'cloud' } })} success="Handed to the cloud — this Mac stops scheduling" onDone={q.reload}>Hand off to cloud</ActionButton>)}
        {d?.storage && !cloud && <ActionButton size="sm" variant="ghost" action={() => api('/api/cloud/handoff', { body: { to: 'cloud', acceptance: true } })} success="Acceptance run handed to the cloud — shut your Mac down; the next cloud run produces it" onDone={q.reload}>Hand off + start acceptance run</ActionButton>}</div>
      {d?.remoteError && <div className="text-[11.5px] text-warn mb-1">{d.remoteError}</div>}
      <div className="text-[11.5px] text-ink-3">{!d ? 'Checking…' : !d.storage ? 'Configure and test object storage first.' : d.running ? `A cloud run is working now (started ${fmt.ago(d.running.startedAt)}).` : cloud ? 'This Mac neither schedules nor claims jobs. Edits made here before taking back will be replaced by the cloud state.' : 'Hand off uploads a verified snapshot; the cloud runs every 3 hours.'}</div>
    </div>
  );
}

const CHECK_LABEL: Record<string, string> = { serverRole: 'Ran on a cloud server', allStagesDone: 'All 7 stages completed', qcPassed: 'QC passed', artifactsOnDisk: 'Video, thumbnail, captions on disk', stored: 'Stored in object storage', scheduled: 'A free slot exists (not assigned)', noMacWorkerActivity: 'No Mac worker or job involved (cannot detect whether the Mac was powered off)' };
function Acceptance({ role }: { role: string }) {
  const q = useApi<any[]>('/api/acceptance', 15000);
  const toast = useToast();
  const run = q.data?.[0];
  return (
    <div className="mt-4 pt-3 border-t border-line">
      <div className="flex items-center gap-3 mb-2"><div className="label">Mac-off acceptance test</div>
        <ActionButton size="sm" disabled={run?.verdict === 'RUNNING'} action={() => api('/api/acceptance', { body: {} })} success="Acceptance run started — turn your Mac off and check back from your phone" onDone={q.reload}>Start acceptance run</ActionButton>
        {role === 'all' && <span className="text-[11px] text-warn">On the desktop this can only report “completed on desktop”; run it on the deployed server to prove Mac-off operation.</span>}</div>
      {run ? <div className="text-[12px] space-y-1">
        <div className="flex items-center gap-2"><Badge tone={run.verdict === 'PASS_MAC_OFF' ? 'ok' : run.verdict === 'RUNNING' ? 'info' : run.verdict === 'FAILED' ? 'bad' : 'warn'}>{run.verdict === 'PASS_MAC_OFF' ? 'PASS — no Mac involvement' : run.verdict.replace(/_/g, ' ')}</Badge><span className="truncate">{run.title}</span><span className="text-ink-3">started {fmt.ago(run.startedAt)}</span></div>
        <div className="grid grid-cols-2 gap-x-6">{Object.entries(run.checks).map(([k, v]: any) => <div key={k} className={v ? 'text-ok' : 'text-ink-3'}>{v ? '✓' : '○'} {CHECK_LABEL[k] || k}</div>)}</div>
        <div className="text-[11px] text-ink-3">Stages: {run.stages.map((st: any) => `${st.stage} ${st.status}${st.worker ? ` (${st.worker})` : ''}`).join(' · ')}</div>
        {run.macWorkers.length > 0 && <div className="text-[11px] text-warn">Mac activity seen: {run.macWorkers.map((w: any) => w.id).join(', ')}</div>}
      </div> : <div className="text-[12px] text-ink-3">No acceptance run yet.</div>}
    </div>
  );
}
