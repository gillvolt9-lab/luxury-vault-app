'use client';
import { AutonomyCard } from '@/components/Autonomy';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Play, Pause, Square, RefreshCw, Download, AlertTriangle, Plus, X, CalendarClock } from 'lucide-react';
import { api, useApi, fmt, API_BASE, STAGE_LABEL } from '@/lib/api';
import { Page, Card, Button, ActionButton, Toggle, Field, Tabs, Badge, Dot, Progress, Async, Empty, Notice, Thumb, StatusBadge, Modal, useToast, Segmented, ChipEditor, FormatBadge } from '@/components/ui';
import { cn } from '@/lib/utils';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TIMEZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Toronto', 'Europe/London', 'Europe/Paris', 'Europe/Zurich', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney', 'UTC'];

export default function RunnerPage() {
  const q = useApi<any>('/api/runner', 4000);
  const settings = useApi<any>('/api/settings');
  const [tab, setTab] = useState<'schedule' | 'goals' | 'quality' | 'execution'>('schedule');
  const [draft, setDraft] = useState<any>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [planDays, setPlanDays] = useState<number | null>(null);
    const toast = useToast();
  const [saving, setSaving] = useState(false);
  const saveSeq = useRef(0);
  useEffect(() => { if (settings.data && !draft) setDraft(structuredClone(settings.data)); }, [settings.data, draft]);
  const dirty = useMemo(() => draft && settings.data && JSON.stringify({ r: draft.runner, g: draft.goals }) !== JSON.stringify({ r: settings.data.runner, g: settings.data.goals }), [draft, settings.data]);
  const set = (sec: string, k: string, v: any) => setDraft((d: any) => ({ ...d, [sec]: { ...d[sec], [k]: v } }));
  const state = q.data?.settings.state;

  const control = async (a: string) => {
    try { const r = await api(`/api/runner/${a}`, { body: {} }); toast(`Runner ${r.state || 'ticked'}${r.cancelled ? ` — ${r.cancelled} queued job(s) cancelled` : ''}`, 'success'); q.reload(); settings.reload(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const save = async () => {
    const c = Number(draft.runner?.concurrency ?? 5);
    if (!Number.isFinite(c) || c < 1 || c > 15) { toast('Maximum Concurrent Jobs must be between 1 and 15', 'error'); return; }
    const n = ++saveSeq.current;
    setSaving(true);
    try {
      const { state: _s, ...runner } = draft.runner;
      const s = await api('/api/settings', { method: 'PATCH', body: { runner, goals: draft.goals } });
      if (n !== saveSeq.current) return; // stale save from rapid changes
      settings.setData(s); setDraft(structuredClone(s)); toast('Runner configuration saved — enforced from the next tick', 'success'); q.reload();
    } catch (e: any) {
      if (n !== saveSeq.current) return;
      setDraft(structuredClone(settings.data)); // retain last confirmed value on error
      toast(e.message, 'error');
    } finally { if (n === saveSeq.current) setSaving(false); }
  };

  return (
    <Page title="Automated Channel Runner" subtitle="Configure and monitor autonomous channel operations. Every rule here is enforced by the scheduler."
      actions={q.data && <>
        <div className={cn('flex items-center gap-2 h-8.5 px-3 rounded-lg border mr-1', state === 'running' ? 'border-ok/30 bg-ok/10 text-ok' : state === 'paused' ? 'border-warn/30 bg-warn/10 text-warn' : 'border-bad/30 bg-bad/10 text-bad')}>
          <Toggle label="Runner active" checked={state === 'running'} onChange={v => control(v ? 'start' : 'pause')} /><span className="capitalize font-medium text-[12.5px]">{state === 'running' ? 'Active' : state}</span>
        </div>
        <Button icon={<Pause className="w-3.5 h-3.5" />} disabled={state !== 'running'} onClick={() => control('pause')}>Pause</Button>
        <Button icon={<Play className="w-3.5 h-3.5" />} disabled={state === 'running'} onClick={() => control('resume')}>{state === 'stopped' ? 'Start' : 'Resume'}</Button>
        <Button variant="danger" icon={<Square className="w-3.5 h-3.5" />} disabled={state === 'stopped'} onClick={() => setConfirmStop(true)}>Stop</Button>
        <ActionButton variant="primary" action={() => api('/api/runner/plan-week', { body: {} })} onDone={(r: any) => { toast(`Week planned: ${r.started} new, ${r.alreadyFilled} already filled${r.stillEmpty ? `, ${r.stillEmpty} empty (finding more ideas)` : ''} — ${r.slots} Shorts over 7 days`, r.stillEmpty ? 'error' : 'success'); q.reload(); }}>Plan next 7 days</ActionButton>
        {[14, 21, 30].map(d => <Button key={d} variant="ghost" onClick={() => setPlanDays(d)}>{d === 30 ? 'Plan month' : `Plan ${d / 7} weeks`}</Button>)}
        <Button variant="ghost" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={() => control('tick')} title="Run a scheduler tick now">Tick</Button>
      </>}>
      <div className="mb-4"><AutonomyCard onChange={() => q.reload()} /></div>
      {planDays && <PlanReview days={planDays} onClose={() => setPlanDays(null)} onDone={() => { setPlanDays(null); q.reload(); }} />}
      <Modal open={confirmStop} onClose={() => setConfirmStop(false)} title="Stop the runner?" footer={<><Button variant="ghost" onClick={() => setConfirmStop(false)}>Cancel</Button><Button variant="danger" onClick={() => { setConfirmStop(false); control('stop'); }}>Stop and cancel queue</Button></>}>
        <p className="text-ink-2">Stopping cancels every <b>queued</b> job, halts automatic stage advancement, slot filling and publishing. Jobs already running finish their current step. Pause keeps the queue intact.</p>
      </Modal>
      <Async q={q} rows={8}>{d => (
        <div className="space-y-4">
          <StatusStrip d={d} />
          <div className="grid grid-cols-12 gap-4">
            <Card className="col-span-8" pad={false}>
              <div className="px-4 pt-2">
                <Tabs value={tab} onChange={setTab} tabs={[{ id: 'schedule', label: 'Schedule' }, { id: 'goals', label: 'Content goals' }, { id: 'quality', label: 'Quality & approval' }, { id: 'execution', label: 'Execution & limits' }]} />
              </div>
              {!draft ? <div className="p-4"><div className="skeleton h-40" /></div> : (
                <div className="px-4 pb-4">
                  {tab === 'schedule' && <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                    <Field label="Production preparation time" hint="Production starts this long before each slot">
                      <div className="flex items-center gap-2"><input type="number" min={0.5} max={72} step={0.5} className="input w-24 tabular" value={draft.runner.prepHours} onChange={e => set('runner', 'prepHours', +e.target.value)} /><span className="text-ink-3">hours</span></div>
                    </Field>
                    <Field label="Timezone" hint={`Slots are wall-clock times in this zone (DST-safe)`}>
                      <select className="input" value={draft.runner.timezone} onChange={e => set('runner', 'timezone', e.target.value)}>{[...new Set([draft.runner.timezone, ...TIMEZONES])].map(t => <option key={t}>{t}</option>)}</select>
                    </Field>
                    <Field label="Shorts time slots" className="col-span-2">
                      <SlotEditor slots={draft.runner.slots} onChange={v => set('runner', 'slots', v)} />
                    </Field>
                    <Field label="Long-form time slots" hint="Up to 4 a day, at times that aren't Shorts slots. Empty: long-form videos wait for a time you pick in the Calendar. Long-form is never auto-approved." className="col-span-2">
                      <SlotEditor slots={draft.runner.longformSlots || []} max={4} onChange={v => set('runner', 'longformSlots', v)} />
                    </Field>
                    <Field label="Days" className="col-span-2">
                      <div className="flex gap-1.5">{DAYS.map((n, i) => {
                        const on = draft.runner.days.includes(i);
                        return <button key={n} aria-pressed={on} onClick={() => set('runner', 'days', on ? draft.runner.days.filter((x: number) => x !== i) : [...draft.runner.days, i].sort())} className={cn('w-12 h-8 rounded-lg border text-[12px]', on ? 'bg-gold/15 border-gold/40 text-gold-2' : 'bg-surface-2 border-line-2 text-ink-3 hover:text-ink-2')}>{n}</button>;
                      })}</div>
                    </Field>
                    <Field label="Videos per week (cap)"><input type="number" min={0} max={100} className="input w-24 tabular" value={draft.runner.videosPerWeek} onChange={e => set('runner', 'videosPerWeek', +e.target.value)} /></Field>
                    <Field label="Output format"><Segmented value={draft.runner.format} onChange={v => set('runner', 'format', v)} options={[{ id: 'shorts', label: 'Shorts 9:16' }, { id: 'landscape', label: 'Landscape 16:9' }]} /></Field>
                  </div>}
                  {tab === 'goals' && <div className="space-y-4">
                    <Field label="Topics to monitor" hint="Discovery searches news for each topic; ideas are scored for freshness, evergreen value, luxury relevance and category diversity.">
                      <ChipEditor values={draft.goals.topics} onChange={v => set('goals', 'topics', v)} placeholder="Add topic, e.g. vintage Ferrari" />
                    </Field>
                    <div className="grid grid-cols-3 gap-4">
                      <Field label="Max share per category" hint="Diversity control over the last 20 stories"><div className="flex items-center gap-2"><input type="range" min={0.1} max={1} step={0.05} value={draft.goals.maxCategoryShare} onChange={e => set('goals', 'maxCategoryShare', +e.target.value)} className="flex-1 accent-[#d4b062]" /><span className="tabular w-10 text-right">{Math.round(draft.goals.maxCategoryShare * 100)}%</span></div></Field>
                      <Field label="Priority"><select className="input" value={draft.runner.priority} onChange={e => set('runner', 'priority', e.target.value)}><option value="quality">Quality first (slower encode)</option><option value="speed">Speed first</option></select></Field>
                      <Field label="Auto-discover when inbox empty"><div className="h-8 flex items-center"><Toggle checked={draft.runner.autoDiscover} onChange={v => set('runner', 'autoDiscover', v)} /></div></Field>
                    </div>
                  </div>}
                  {tab === 'quality' && <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                    <Field label="Approval rule" className="col-span-2">
                      <div className="grid grid-cols-3 gap-2">
                        {[{ id: 'manual', t: 'Human approval required', d: 'Every video waits in Quality Control for your approval.' }, { id: 'auto_on_pass', t: 'Auto-approve clean passes', d: 'Only a QC verdict of PASS (no warnings) at or above the minimum score is approved automatically.' }, { id: 'auto_on_pass_warning', t: 'Auto-approve passes, warnings included', d: 'PASS or PASS WITH WARNINGS at or above the minimum score is approved and published on its slot. Failed or blocked QC never is.' }].map(o => (
                          <button key={o.id} onClick={() => set('runner', 'approval', o.id)} className={cn('text-left p-3 rounded-lg border', draft.runner.approval === o.id ? 'border-gold/50 bg-gold/[.07]' : 'border-line-2 bg-surface-2 hover:border-line-2')}>
                            <div className="flex items-center gap-2 text-[12.5px] font-medium"><span className={cn('w-3 h-3 rounded-full border', draft.runner.approval === o.id ? 'border-gold bg-gold' : 'border-ink-3')} />{o.t}</div>
                            <div className="text-[11.5px] text-ink-3 mt-1 pl-5">{o.d}</div>
                          </button>))}
                      </div>
                    </Field>
                    {draft.runner.approval !== 'manual' && <div className="col-span-2 flex items-center justify-between text-[12.5px] p-3 rounded-lg border border-line-2 bg-surface-2"><span>Include long-form videos<span className="block text-[11px] text-ink-3">Off: every long-form video waits for your approval, whatever the rule above.</span></span><Toggle checked={!!draft.runner.autoApproveLongform} onChange={(v: boolean) => set('runner', 'autoApproveLongform', v)} /></div>}
                    <Field label="Minimum QC score"><div className="flex items-center gap-2"><input type="range" min={50} max={100} value={draft.runner.qcMinScore} onChange={e => set('runner', 'qcMinScore', +e.target.value)} className="flex-1 accent-[#d4b062]" /><span className="tabular w-8 text-right">{draft.runner.qcMinScore}</span></div></Field>
                    <Field label="Retry attempts per stage" hint="Exponential backoff: 30s, 60s, 120s…"><input type="number" min={1} max={10} className="input w-24" value={draft.runner.maxAttempts} onChange={e => set('runner', 'maxAttempts', +e.target.value)} /></Field>
                    <div className="col-span-2"><Notice tone="info">Hard gates that cannot be overridden: any failed QC check blocks the video; unverified numbers in the script fail factual consistency; footage without cleared rights cannot be selected.</Notice></div>
                  </div>}
                  {tab === 'execution' && <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                    <Row label="Use local worker (this Mac)" hint="Voice, footage, render, QC and publishing run here"><Toggle checked={draft.runner.useLocal} onChange={v => set('runner', 'useLocal', v)} /></Row>
                    <Row label="Use cloud workers" hint="Remote workers are not deployed yet (Phase 2)"><Toggle checked={draft.runner.useCloud} onChange={v => set('runner', 'useCloud', v)} disabled /></Row>
                    <Field label="Max stories in production at once"><input type="number" min={1} max={20} className="input w-24" value={draft.runner.maxActive} onChange={e => set('runner', 'maxActive', +e.target.value)} /></Field>
                    <div />
                    <Field label="Monthly AI budget (USD)" hint="Paid providers are blocked once reached. Local Ollama costs $0."><input type="number" min={0} className="input w-32" value={draft.runner.monthlyBudgetUsd} onChange={e => set('runner', 'monthlyBudgetUsd', +e.target.value)} /></Field>
                    <Field label="Max AI spend per video (USD)"><input type="number" min={0} step={0.5} className="input w-32" value={draft.runner.perVideoBudgetUsd} onChange={e => set('runner', 'perVideoBudgetUsd', +e.target.value)} /></Field>
                    <Field label="Maximum Concurrent Jobs" hint="How many runner jobs execute at once. Changes apply on the next scheduler tick (no restart). Separate from the daily render cap."><div className="flex items-baseline gap-3"><input type="range" min={1} max={15} value={draft.runner.concurrency ?? 5} onChange={e => set('runner', 'concurrency', Math.max(1, Math.min(15, Number(e.target.value) || 1)))} className="flex-1 accent-[#d4b062]" /><input type="number" min={1} max={15} className="input w-20 tabular" value={draft.runner.concurrency ?? 5} onChange={e => set('runner', 'concurrency', Math.max(1, Math.min(15, Number(e.target.value) || 1)))} /><span className="text-ink-2 tabular">{draft.runner.concurrency ?? 5} jobs</span></div></Field>
                  </div>}
                  <div className="flex items-center justify-end gap-2 mt-5 pt-4 border-t border-line">
                    {dirty && <span className="text-[11.5px] text-warn mr-auto">Unsaved changes</span>}
                    <Button variant="ghost" disabled={!dirty} onClick={() => setDraft(structuredClone(settings.data))}>Discard</Button>
                    <Button variant="primary" disabled={!dirty || saving} loading={saving} onClick={save}>Save configuration</Button>
                  </div>
                </div>
              )}
            </Card>

            <Card className="col-span-4" title="Upcoming slots" subtitle="Next 7 days, after the weekly cap" actions={<Link href="/calendar" className="text-[11.5px] text-ink-3 hover:text-gold">Calendar →</Link>}>
              {d.slots.length ? <div className="space-y-1.5 max-h-[420px] overflow-auto -mr-2 pr-2">{d.slots.map((s: any) => (
                <div key={s.at} className={cn('flex items-center gap-3 p-2 rounded-lg border', s.story ? 'border-line-2 bg-surface-2' : 'border-dashed border-line-2')}>
                  <div className="w-[68px] text-center shrink-0 whitespace-nowrap"><div className="text-[10.5px] text-ink-3 uppercase">{new Date(s.at).toLocaleDateString(undefined, { weekday: 'short', timeZone: d.settings.timezone })}</div><div className="tabular text-[13px]">{fmt.time(s.at, d.settings.timezone)}</div>{s.format === 'longform' && <div className="text-[9.5px] text-gold uppercase">long-form</div>}</div>
                  {s.story ? <Link href={`/story?story=${s.story.id}`} className="flex-1 min-w-0"><div className="text-[12px] truncate">{s.story.title}</div><div className="flex items-center gap-1.5 mt-0.5"><StatusBadge status={s.story.status} phase={s.story.phase} />{s.story.status === 'in_production' && <span className="text-[11px] text-ink-3">{STAGE_LABEL[s.story.stage]}</span>}</div></Link>
                    : <div className="flex-1 text-[11.5px] text-ink-3">{Date.parse(s.productionStartsAt) < Date.now() ? 'Open — production window started' : `Production starts ${fmt.until(s.productionStartsAt)}`}</div>}
                </div>))}</div>
                : <Empty icon={<CalendarClock className="w-4 h-4" />} title="No slots">Choose days and time slots, and make sure the weekly cap is above zero.</Empty>}
            </Card>
          </div>

          <Card title="Current queue" subtitle="Every job, its stage, and its status" pad={false}>
            {(() => {
              const rows: any[] = [];
              for (const s of d.queue) {
                for (const st of s.stages) {
                  if (st.job) rows.push({ story: s, stage: st.stage, job: st.job });
                }
              }
              const running = rows.filter((r: any) => r.job.status === 'running');
              const queued = rows.filter((r: any) => r.job.status === 'queued');
              const done = rows.filter((r: any) => r.job.status === 'done');
              const failed = rows.filter((r: any) => r.job.status === 'failed');
              const concurrency = d.settings?.concurrency ?? 5;
              return (
                <>
                  <div className="px-4 py-2 border-b border-line bg-surface-2">
                    <div className="flex flex-wrap items-center gap-4 text-[12px]">
                      <span className="font-medium text-ink-2">Active {running.length}/{concurrency}</span>
                      <span className="text-ink-3">·</span>
                      <span className="font-medium text-ink-2">{queued.length} queued</span>
                      <span className="text-ink-3">·</span>
                      <span className="font-medium text-ink-2">{done.length} completed</span>
                      <span className="text-ink-3">·</span>
                      <span className="font-medium text-ink-2">{failed.length} failed</span>
                      <span className="ml-auto text-ink-3">Runner {d.settings.state}</span>
                    </div>
                  </div>
                  {rows.length ? (
                    <table className="w-full text-[12.5px]">
                      <thead>
                        <tr className="text-left text-ink-3 border-y border-line">
                          <th className="font-medium px-4 py-2">Story</th>
                          <th className="font-medium px-4 py-2 w-[180px]">Stage</th>
                          <th className="font-medium px-4 py-2 w-[140px]">Status</th>
                          <th className="font-medium px-4 py-2 w-[120px]">Progress</th>
                          <th className="font-medium px-4 py-2 w-[150px]">Started / elapsed</th>
                          <th className="font-medium px-4 py-2 text-right w-[320px]">Error</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r: any) => {
                          const { story, stage, job } = r;
                          const label = jobStatusLabel(job, story.status);
                          const tone = jobStatusTone(job, story.status);
                          const started = job.started_at ? fmt.dt(job.started_at, d.settings.timezone) : '—';
                          const elapsed = job.started_at && job.status === 'running' ? fmt.dur((Date.now() - Date.parse(job.started_at)) / 1000) : '';
                          return (
                            <tr key={job.id} className="border-b border-line last:border-0 align-middle">
                              <td className="px-4 py-2.5"><Link href={`/story?story=${story.id}`} className="flex items-center gap-2.5 hover:text-gold"><Thumb src={story.thumbnail} className="w-14" /><span className="line-clamp-1 max-w-[260px]">{story.title}</span><FormatBadge format={story.format} /></Link></td>
                              <td className="py-2.5 pr-4"><span className="text-[11.5px] font-medium text-ink-2">{STAGE_LABEL[stage] || stage}</span></td>
                              <td className="py-2.5"><Badge tone={tone}>{label}</Badge></td>
                              <td className="py-2.5">{job.status === 'running' || job.status === 'done' ? (<><Progress value={job.progress} className="w-24 h-4" /><span className="ml-1 text-[11px] text-ink-3 tabular">{job.progress}%</span></>) : <span className="text-ink-3">—</span>}</td>
                              <td className="py-2.5 text-[11.5px]">{started}{elapsed && job.status === 'running' ? <span className="block text-ink-3">+{elapsed}</span> : ''}</td>
                              <td className="py-2.5 pr-4 text-right">{job.error && job.status === 'failed' ? <span className="text-[11px] text-bad line-clamp-1 max-w-[280px]">{job.error}</span> : <span className="text-ink-3">—</span>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : <Empty title="Queue is empty">{d.settings.state === 'running' ? (d.ideasAvailable ? 'Stories enter production when a slot’s preparation window opens.' : 'No ideas in the inbox — discovery runs automatically.') : 'Resume the runner, or start a story manually from Discover.'}</Empty>}
                </>
              );
            })()}
          </Card>

          <div className="grid grid-cols-12 gap-4" id="audit">
            <Card className="col-span-5" title="Failure alerts" actions={<Badge tone={d.alerts.length ? 'bad' : 'ok'}>{d.alerts.length}</Badge>}>
              {d.alerts.length ? <div className="space-y-2 max-h-[300px] overflow-auto">{d.alerts.map((e: any) => (
                <div key={e.id} className="flex gap-2.5 p-2 rounded-lg bg-bad/5 border border-bad/15 text-[12px]"><AlertTriangle className="w-3.5 h-3.5 text-bad mt-0.5 shrink-0" /><div className="flex-1 min-w-0"><div className="text-ink-2">{e.message}</div><div className="text-[11px] text-ink-3 mt-0.5">{e.scope} · {fmt.ago(e.at)}{e.story_id && <> · <Link className="text-gold" href={`/story?story=${e.story_id}`}>open story</Link></>}</div></div></div>))}</div>
                : <Empty title="No failures">Errors from any stage appear here with a link to the story.</Empty>}
            </Card>
            <Card className="col-span-7" title="Audit history" actions={<><a href={`${API_BASE}/api/events/export?format=csv`} download><Button size="sm" variant="ghost" icon={<Download className="w-3 h-3" />}>CSV</Button></a><a href={`${API_BASE}/api/events/export?format=json`} download><Button size="sm" variant="ghost" icon={<Download className="w-3 h-3" />}>JSON</Button></a></>}>
              <div className="max-h-[300px] overflow-auto">
                <table className="w-full text-[12px]"><tbody>{d.audit.map((e: any) => (
                  <tr key={e.id} className="border-b border-line last:border-0"><td className="py-1.5 pr-3 text-ink-3 whitespace-nowrap tabular">{new Date(e.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td><td className="py-1.5 pr-3"><Badge tone={e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : e.level === 'success' ? 'ok' : 'muted'}>{e.scope}</Badge></td><td className="py-1.5 text-ink-2">{e.message}</td></tr>))}</tbody></table>
              </div>
            </Card>
          </div>
        </div>
      )}</Async>
    </Page>
  );
}

function StatusStrip({ d }: { d: any }) {
  const spentPct = d.budget.limitUsd ? (d.budget.monthUsd / d.budget.limitUsd) * 100 : 0;
  const items = [
    { k: 'State', v: <span className="flex items-center gap-1.5 capitalize"><Dot tone={d.settings.state === 'running' ? 'ok' : d.settings.state === 'paused' ? 'warn' : 'bad'} pulse={d.settings.state === 'running'} />{d.settings.state}</span> },
    { k: 'Next slot', v: d.slots[0] ? `${fmt.dt(d.slots[0].at, d.settings.timezone)}` : '—' },
    { k: 'Active stories', v: `${d.queue.filter((x: any) => x.status !== 'blocked').length} / ${d.settings.maxActive}` },
    { k: 'Blocked', v: <span className={d.queue.some((x: any) => x.status === 'blocked') ? 'text-bad' : ''}>{d.queue.filter((x: any) => x.status === 'blocked').length}</span> },
    { k: 'Idea inbox', v: d.ideasAvailable },
    { k: 'AI spend (month)', v: <span className="flex items-center gap-2">${d.budget.monthUsd.toFixed(2)}<Progress value={spentPct} tone={spentPct > 90 ? 'bad' : 'gold'} className="w-14" /></span> },
    { k: 'YouTube', v: d.youtube.connected ? <span className="text-ok">Connected</span> : <Link href="/workers" className="text-warn">Not connected</Link> },
  ];
  return (
    <div className="card grid grid-cols-7 divide-x divide-line">
      {items.map(i => <div key={i.k} className="px-4 py-2.5 min-w-0"><div className="text-[11px] text-ink-3">{i.k}</div><div className="text-[13px] mt-0.5 tabular truncate">{i.v}</div></div>)}
    </div>
  );
}

function Row({ label, hint, children }: any) {
  return <div className="flex items-center justify-between gap-4 p-3 rounded-lg bg-surface-2 border border-line"><div><div className="text-[12.5px]">{label}</div>{hint && <div className="text-[11.5px] text-ink-3 mt-0.5">{hint}</div>}</div>{children}</div>;
}

function SlotEditor({ slots, onChange, max }: { slots: string[]; onChange: (v: string[]) => void; max?: number }) {
  const [v, setV] = useState('09:00');
  return (
    <div className="flex flex-wrap items-center gap-2">
      {slots.map(s => <span key={s} className="flex items-center gap-1 h-8 pl-3 pr-1.5 rounded-lg bg-surface-2 border border-line-2 tabular">{s}<button aria-label={`Remove ${s}`} onClick={() => onChange(slots.filter(x => x !== s))} className="text-ink-3 hover:text-bad p-0.5"><X className="w-3 h-3" /></button></span>)}
      <input type="time" value={v} onChange={e => setV(e.target.value)} className="input w-28 h-8" aria-label="New slot time" />
      <Button size="sm" icon={<Plus className="w-3 h-3" />} disabled={max != null && slots.length >= max} onClick={() => v && !slots.includes(v) && onChange([...slots, v].sort())}>Add slot</Button>
    </div>
  );
}

function jobStatusLabel(job: any, storyStatus: string): string {
  if (storyStatus === 'awaiting_approval') return 'Awaiting Approval';
  if (job.status === 'queued') return 'Queued';
  if (job.status === 'running') {
    switch (job.kind) {
      case 'render': return 'Rendering';
      case 'publish': return 'Uploading';
      case 'voice': return 'Processing';
      case 'research': return 'Researching';
      case 'script': return 'Processing';
      case 'footage': return 'Processing';
      case 'qc': return 'Checking';
      case 'package': return 'Packaging';
      case 'discover': return 'Discovering';
      default: return 'Starting';
    }
  }
  if (job.status === 'done') return 'Completed';
  if (job.status === 'failed') return 'Failed';
  if (job.status === 'cancelled') return 'Cancelled';
  return job.status;
}

function jobStatusTone(job: any, storyStatus: string): 'ok' | 'bad' | 'warn' | 'muted' | 'gold' {
  if (storyStatus === 'awaiting_approval') return 'warn';
  if (job.status === 'queued') return 'muted';
  if (job.status === 'running') return 'gold';
  if (job.status === 'done') return 'ok';
  if (job.status === 'failed') return 'bad';
  if (job.status === 'cancelled') return 'muted';
  return 'muted';
}


/** Review a proposed content calendar before anything starts: list or calendar view, untick items, regenerate, approve. */
function PlanReview({ days, onClose, onDone }: { days: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [plan, setPlan] = useState<any>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [view, setView] = useState('list');
  const [busy, setBusy] = useState(false);
  const load = async (exclude: string[] = []) => { setBusy(true); try { setPlan(await api('/api/runner/plan', { body: { days, exclude } })); setOff(new Set()); } catch (e: any) { toast(e.message, 'error'); } setBusy(false); };
  useEffect(() => { load(); }, [days]); // eslint-disable-line react-hooks/exhaustive-deps
  const proposed = (plan?.items || []).filter((i: any) => i.status === 'proposed');
  const picks = proposed.filter((i: any) => !off.has(i.storyId));
  const approve = async () => { setBusy(true); try { const r = await api<any>('/api/runner/plan/apply', { body: { planId: plan.planId, items: picks.map((i: any) => ({ storyId: i.storyId, slot: i.slot })) } }); toast(`${r.started} production(s) started${r.skipped.length ? `, ${r.skipped.length} skipped` : ''} — nothing is published without approval`, 'success'); onDone(); } catch (e: any) { toast(e.message, 'error'); } setBusy(false); };
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const row = (i: any) => (
    <div key={i.slot + (i.storyId || '')} className={cn('flex items-start gap-2.5 py-2 border-b border-line text-[12px]', i.status !== 'proposed' && 'opacity-60')}>
      {i.status === 'proposed' ? <input type="checkbox" className="mt-0.5 accent-[#d4b062]" checked={!off.has(i.storyId)} aria-label={`Include ${i.title}`} onChange={() => setOff(o => { const n = new Set(o); n.has(i.storyId) ? n.delete(i.storyId) : n.add(i.storyId); return n; })} /> : <span className="w-[13px]" />}
      <div className="w-36 shrink-0 tabular text-ink-2">{when(i.slot)}{i.productionAt && <div className="text-[10.5px] text-ink-3">produce {when(i.productionAt)}</div>}</div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5"><span className="truncate">{i.title || '—'}</span><FormatBadge format={i.format} /></div>
        <div className="text-[11px] text-ink-3">{i.status === 'proposed' ? `${i.platform} · ${i.category} · ${i.priority} priority · ~${i.effortMin} min production · ${i.research}` : i.status}</div>
        {i.description && <div className="text-[11px] text-ink-3 line-clamp-1">{i.description}</div>}
        {i.related?.length > 0 && <div className="text-[10.5px] text-ink-3">Related: {i.related.join(' · ')}</div>}
      </div>
    </div>);
  const byDay = Object.entries((plan?.items || []).reduce((m: any, i: any) => { const d = i.slot.slice(0, 10); (m[d] ||= []).push(i); return m; }, {}));
  return (
    <Modal open onClose={onClose} width={860} title={`Plan the next ${days === 30 ? 'month' : `${days / 7} weeks`}`} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="ghost" disabled={busy || !plan} onClick={() => load([...off])} title="Unticked ideas are replaced with other ideas">Regenerate</Button>
      <Button variant="primary" disabled={busy || !picks.length} onClick={approve}>Approve {picks.length} & start production</Button></>}>
      {!plan ? <div className="space-y-2"><div className="text-[12.5px] text-ink-2">Finding topics for every empty Shorts and long-form slot — this can take a couple of minutes…</div><div className="skeleton h-40" /></div> : <div className="space-y-3">
        <div className="text-[12px] text-ink-2">{plan.summary.proposed} proposed ({plan.summary.longform} long-form) · {plan.summary.alreadyScheduled} already scheduled · {plan.summary.empty} slots without an idea · ~{plan.summary.productionHours} h production, ~{plan.summary.renderHours} h rendering ({plan.summary.effortFrom}) · upload limit {plan.summary.uploadsPerDayLimit}/day</div>
        <Segmented value={view} onChange={setView} options={[{ id: 'list', label: 'List' }, { id: 'calendar', label: 'Calendar' }]} />
        <div className="max-h-[52vh] overflow-auto pr-1">{view === 'list' ? plan.items.map(row) : byDay.map(([d, xs]: any) => <div key={d} className="mb-3"><div className="label mb-1">{new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</div>{xs.map(row)}</div>)}</div>
        <Notice tone="info">Approving starts research and production for the ticked items only. Publishing still follows your approval rule — nothing here uploads anything.</Notice>
      </div>}
    </Modal>
  );
}
