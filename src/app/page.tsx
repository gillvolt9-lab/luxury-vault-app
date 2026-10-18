'use client';
import Link from 'next/link';
import { Bot, Clock, Layers, PlaySquare, ChevronRight, Plus, Compass, AlertTriangle, CheckCircle2, Info, XCircle, TrendingUp } from 'lucide-react';
import { api, useApi, fmt, STAGE_LABEL } from '@/lib/api';
import { Card, Thumb, Dot, Badge, StatusBadge, ActionButton, Async, Progress, Empty } from '@/components/ui';
import { cn } from '@/lib/utils';

const greet = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
const LEVEL_ICON: Record<string, any> = { success: <CheckCircle2 className="w-3.5 h-3.5 text-ok" />, error: <XCircle className="w-3.5 h-3.5 text-bad" />, warn: <AlertTriangle className="w-3.5 h-3.5 text-warn" />, info: <Info className="w-3.5 h-3.5 text-info" /> };

export default function Dashboard() {
  const q = useApi<any>('/api/overview', 6000);
  return (
    <div className="px-7 pt-6 pb-10 max-w-[1500px] animate-fade">
      <Async q={q} rows={6}>{d => (
        <div className="space-y-4">
          {/* Hero */}
          <section className="card overflow-hidden relative">
            <div className="absolute inset-0 brand-gradient opacity-90" />
            <div className="absolute inset-0 bg-[radial-gradient(60%_80%_at_75%_10%,rgba(236,201,118,.18),transparent_60%)]" />
            <div className="relative px-6 pt-6 pb-5">
              <h1 className="font-display text-[34px] leading-none">{greet()}, <span className="gold-text">Luxury Vault</span></h1>
              <p className="text-ink-2 mt-2">Here’s what’s happening with your content today.</p>
              <div className="flex flex-wrap gap-2 mt-3 text-[11.5px]">
                <Badge tone={d.system.publishMode === 'live' ? 'ok' : 'rose'}>{d.system.publishMode === 'live' ? 'Live uploads' : 'Dry run — nothing is uploaded'}</Badge>
                <Badge tone="silver">Visibility {d.system.privacy}</Badge><Badge tone="silver">Max {d.system.maxUploadsPerDay} uploads/day</Badge>
                {d.readiness.blockers > 0 && <Link href="/workers#readiness"><Badge tone="bad">{d.readiness.blockers} setup blocker(s)</Badge></Link>}
                {d.notifications.unread > 0 && <Badge tone="info">{d.notifications.unread} unread alert(s)</Badge>}
                <Link href="/runner"><Badge tone={d.autonomy.enabled ? 'ok' : 'silver'}>Autonomous {d.autonomy.enabled ? `ON (${d.autonomy.where})` : 'off'}</Badge></Link>
                <Link href="/workers#readiness"><Badge tone={d.cloud.mode === 'local' ? 'silver' : 'gold'}>Mode: {d.cloud.mode}</Badge></Link>
                {d.cloud.workersPaused && <Badge tone="warn">Workers paused (kill switch)</Badge>}
                {d.cloud.externalAiKill && <Badge tone="warn">Paid AI blocked</Badge>}
              </div>
              <div className="grid grid-cols-5 gap-3 mt-4">
                <HeroStat icon={<Layers className="w-4 h-4" />} label="Today’s production" value={d.rendersToday} sub={`${d.counts.in_production} in production`} href="/render" />
                <HeroStat icon={<Bot className="w-4 h-4" />} label="Channel Runner" value={<span className="flex items-center gap-2 text-[20px] capitalize"><Dot tone={d.runner.state === 'running' ? 'ok' : d.runner.state === 'paused' ? 'warn' : 'bad'} pulse={d.runner.state === 'running'} />{d.runner.state}</span>} sub={d.runner.nextSlot ? `Next slot ${fmt.until(d.runner.nextSlot)}` : 'No upcoming slots'} href="/runner" />
                <HeroStat icon={<Clock className="w-4 h-4" />} label="Job queue" value={d.queue.queued + d.queue.running} sub={<span className={d.queue.failed24h ? 'text-bad' : ''}>{d.queue.running} running · {d.queue.failed24h} failed (24h)</span>} href="/render" />
                <HeroStat icon={<PlaySquare className="w-4 h-4" />} label="Published (confirmed)" value={d.lifecycle.published || 0} sub={`${d.lifecycle.awaiting_review || 0} awaiting review · ${d.lifecycle.idea || 0} ideas`} href="/published" />
                <HeroStat icon={<TrendingUp className="w-4 h-4" />} label="Channel views · 7 days" value={d.analytics.lastSync ? fmt.num(d.analytics.views7.value) : '—'} sub={d.analytics.lastSync ? <>{d.analytics.views7.previous ? <span className={d.analytics.views7.value >= d.analytics.views7.previous ? 'text-ok' : 'text-bad'}>{d.analytics.views7.value >= d.analytics.views7.previous ? '▲' : '▼'} {Math.abs(((d.analytics.views7.value - d.analytics.views7.previous) / d.analytics.views7.previous) * 100).toFixed(0)}% vs prior week</span> : 'no prior week'} · synced {fmt.ago(d.analytics.lastSync)}</> : 'Not synced yet'} href="/analytics" />
              </div>
            </div>
          </section>

          <div className="grid grid-cols-12 gap-4">
            <Card className="col-span-5" title="Upcoming publications" actions={<Link href="/calendar" className="text-[11.5px] text-ink-3 hover:text-gold">Calendar →</Link>}>
              {d.upcoming.length ? <div className="space-y-1">{d.upcoming.map((s: any) => (
                <Link key={s.id} href={`/story?story=${s.id}`} className="flex items-center gap-3 p-1.5 -mx-1.5 rounded-lg hover:bg-surface-3">
                  <Thumb src={s.thumbnail} className="w-[84px]" />
                  <div className="flex-1 min-w-0"><div className="text-[12.5px] truncate">{s.title}</div><div className="text-[11.5px] text-ink-3 mt-0.5">YouTube · {fmt.dt(s.slot)}</div></div>
                  <StatusBadge status={s.status} phase={s.phase} /><ChevronRight className="w-4 h-4 text-ink-3" />
                </Link>))}</div>
                : <Empty title="Nothing scheduled">Resume the runner to fill upcoming slots from the idea inbox.</Empty>}
            </Card>

            <Card className="col-span-4" title="Production pipeline" subtitle="Stories in production by next stage">
              <div className="space-y-2.5 pt-1">
                {d.pipeline.filter((p: any) => p.stage !== 'publish').map((p: any) => {
                  const max = Math.max(1, ...d.pipeline.map((x: any) => x.count));
                  return (
                    <div key={p.stage} className="grid grid-cols-[80px_1fr_24px] items-center gap-3 text-[12px]">
                      <span className="text-ink-2">{STAGE_LABEL[p.stage]}</span>
                      <Progress value={(p.count / max) * 100} tone={p.count ? 'gold' : 'info'} />
                      <span className="text-right tabular text-ink-2">{p.count}</span>
                    </div>
                  );
                })}
                <div className="grid grid-cols-[80px_1fr_24px] items-center gap-3 text-[12px] pt-1 border-t border-line">
                  <span className="text-ink-2">Approval</span><Progress value={d.counts.awaiting_approval ? 100 : 0} tone="rose" /><span className="text-right tabular">{d.counts.awaiting_approval}</span>
                </div>
              </div>
            </Card>

            <Card className="col-span-3" title="System status" actions={<Link href="/workers" className="text-[11.5px] text-ink-3 hover:text-gold">Details →</Link>}>
              <div className="space-y-2 text-[12.5px]">
                {d.providers.filter((p: any) => p.id === 'ollama' || p.configured).map((p: any) => <Sys key={p.id} ok={p.status === 'connected'} warn={p.status === 'untested'} muted={p.id !== 'ollama' && !p.enabled} label={`AI · ${p.name}`} detail={p.status === 'connected' ? `tested ${fmt.ago(p.at)}` : p.status === 'untested' ? 'configured, untested' : p.status === 'failed' ? 'test failed' : p.enabled ? p.status : 'disabled'} />)}
                {d.workers.map((w: any) => <Sys key={w.id} ok={!w.stale && w.status !== 'disabled'} warn={w.status === 'busy'} label={w.name} detail={w.stale ? 'Offline' : w.status} />)}
                <Sys ok={d.system.youtube.connected && !d.system.youtube.needsReauth} label="YouTube" detail={d.system.youtube.needsReauth ? 'Re-authorize' : d.system.youtube.connected ? d.system.youtube.channel?.title || 'Connected' : 'Not connected'} muted={!d.system.youtube.connected} />
                <Sys ok={!!d.analytics.lastSync} muted={!d.analytics.lastSync} label="Analytics" detail={d.analytics.lastSync ? `synced ${fmt.ago(d.analytics.lastSync)}` : 'not synced'} />
                <Sys ok={!!d.system.tools.ffmpeg && d.system.tools.textRenderer} label="Render tools" detail={!d.system.tools.ffmpeg ? 'FFmpeg missing' : d.system.tools.textRenderer ? 'Ready' : 'Soft subs only'} />
                <Sys ok={d.system.pexels} muted={!d.system.pexels} label="Pexels stock" detail={d.system.pexels ? 'Key saved' : 'No API key'} />
                <Sys ok warn={d.storage.removable > 0} label="Storage" detail={`${fmt.bytes(d.storage.total)}${d.storage.removable ? ` · ${d.storage.removable} old renders` : ''}`} />
                <div className="pt-2 border-t border-line flex justify-between text-[11.5px] text-ink-3"><span>AI spend this month</span><span className="tabular">${d.system.spendMonthUsd.toFixed(2)} / ${d.system.budgetUsd}</span></div>
              </div>
            </Card>

            <Card className="col-span-5" title="Needs your attention">
              {d.attention.length ? <div className="space-y-1">{d.attention.map((s: any) => (
                <Link key={s.id} href={s.status === 'blocked' ? `/story?story=${s.id}` : `/qc?story=${s.id}`} className="flex items-start gap-3 p-2 -mx-1.5 rounded-lg hover:bg-surface-3">
                  {s.status === 'blocked' ? <AlertTriangle className="w-4 h-4 text-bad mt-0.5 shrink-0" /> : <CheckCircle2 className="w-4 h-4 text-warn mt-0.5 shrink-0" />}
                  <div className="flex-1 min-w-0"><div className="text-[12.5px] truncate">{s.title}</div><div className="text-[11.5px] text-ink-3 line-clamp-2">{s.status === 'blocked' ? s.blockedReason : `Ready for approval · QC ${s.qc?.verdict} ${s.qc?.score}/100`}</div></div>
                </Link>))}</div>
                : <Empty title="All clear">No blocked stories and nothing waiting for approval.</Empty>}
            </Card>

            <Card className="col-span-7" title="Recent activity" actions={<Link href="/runner#audit" className="text-[11.5px] text-ink-3 hover:text-gold">Audit log →</Link>}>
              <div className="space-y-2">{d.activity.map((e: any) => (
                <div key={e.id} className="flex items-start gap-2.5 text-[12px]">
                  <span className="mt-0.5">{LEVEL_ICON[e.level]}</span>
                  <span className="flex-1 text-ink-2 line-clamp-2">{e.message}</span>
                  <span className="text-ink-3 text-[11px] whitespace-nowrap">{fmt.ago(e.at)}</span>
                </div>))}
              </div>
            </Card>

            <Card className="col-span-4" title="Where every video is" subtitle="Same lifecycle as the Calendar" actions={<Link href="/calendar" className="text-[11.5px] text-ink-3 hover:text-gold">Calendar →</Link>}>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">{Object.entries(d.lifecycleLabels).filter(([k]) => d.lifecycle[k]).map(([k, v]: any) => <div key={k} className="flex justify-between text-[12px]"><span className="text-ink-2">{v.label}</span><span className="tabular">{d.lifecycle[k]}</span></div>)}</div>
            </Card>

            <Card className="col-span-5" title="Failed jobs" subtitle="Latest failures with the real error" actions={<Link href="/render" className="text-[11.5px] text-ink-3 hover:text-gold">Jobs →</Link>}>
              {d.failedJobs.length ? <div className="space-y-1.5">{d.failedJobs.map((j: any) => (
                <Link key={j.id} href={j.storyId === '_system' ? '/runner' : `/story?story=${j.storyId}`} className="block p-1.5 -mx-1.5 rounded-lg hover:bg-surface-3">
                  <div className="flex items-center gap-2 text-[12px]"><XCircle className="w-3.5 h-3.5 text-bad shrink-0" /><span className="truncate flex-1">{j.title}</span><Badge tone="muted">{j.kind}</Badge>{j.errorClass && <Badge tone={j.errorClass === 'transient' ? 'warn' : 'bad'}>{j.errorClass}</Badge>}<span className="text-[11px] text-ink-3">{fmt.ago(j.at)}</span></div>
                  <div className="text-[11px] text-ink-3 line-clamp-1 pl-5">{j.error}</div></Link>))}
                  {d.failedJobs.length > 0 && <div className="flex gap-2 pt-1">{d.failedJobs.slice(0, 1).map((j: any) => <ActionButton key={j.id} size="sm" action={() => api(`/api/jobs/${j.id}/retry`, { method: 'POST', body: {} })} success={`${j.kind} re-queued — it resumes from the last completed stage`} onDone={q.reload}>Retry latest ({j.kind})</ActionButton>)}</div>}
                  {d.retrying.length > 0 && <div className="pt-2 border-t border-line text-[11.5px] text-warn">{d.retrying.map((r: any) => <div key={r.id}>Retrying {r.kind} (attempt {r.attempts + 1}/{r.max}) — {String(r.error).slice(0, 80)}</div>)}</div>}</div>
                : <Empty title="No failed jobs">Every recent job completed or is still running.</Empty>}
            </Card>

            <Card className="col-span-3" title="Quick actions">
              <div className="space-y-2">
                <QuickLink href="/discover" icon={<Plus className="w-4 h-4" />}>Add an idea</QuickLink>
                <ActionButton className="w-full justify-start h-10" icon={<Compass className="w-4 h-4 text-gold" />} action={() => api('/api/discover', { body: {} })} success="Discovery queued — new ideas will appear in Discover">Find new stories</ActionButton>
                <QuickLink href="/runner" icon={<Bot className="w-4 h-4" />}>Open Channel Runner</QuickLink>
                <QuickLink href="/qc" icon={<CheckCircle2 className="w-4 h-4" />}>Review & approve</QuickLink>
                <QuickLink href="/workers#readiness" icon={<AlertTriangle className="w-4 h-4" />}>Setup & cloud readiness</QuickLink>
              </div>
            </Card>

            <Card className="col-span-6" title="Publishing results & missed slots" actions={<Link href="/published" className="text-[11.5px] text-ink-3 hover:text-gold">Published →</Link>}>
              {d.publishing.length || d.missedSlots.length ? <div className="space-y-1.5 text-[12px]">
                {d.publishing.map((p: any) => <Link key={p.id} href={`/story?story=${p.id}`} className="flex items-center gap-2 hover:text-gold"><Badge tone={p.status === 'published_public' ? 'ok' : p.status === 'dry_run' ? 'silver' : 'gold'}>{p.status.replace(/_/g, ' ')}</Badge><span className="flex-1 truncate">{p.title}</span><span className="text-ink-3">{fmt.ago(p.at)}</span></Link>)}
                {d.missedSlots.map((m: any) => <Link key={m.id + m.at} href={`/calendar`} className="flex items-center gap-2 text-warn"><AlertTriangle className="w-3.5 h-3.5" /><span className="flex-1 truncate">Missed slot {fmt.dt(m.at)} — {m.title}</span><span className="text-ink-3">{m.slot ? `moved to ${fmt.dt(m.slot)}` : 'needs a new time'}</span></Link>)}
              </div> : <Empty title="No publishing activity yet">Dry runs, uploads and missed slots appear here.</Empty>}
            </Card>

            <Card className="col-span-6" title="Alerts & delivery" subtitle="What was actually delivered on each channel">
              {d.alerts.length ? <div className="space-y-1.5 text-[12px]">{d.alerts.map((a: any) => <div key={a.id} className="flex items-center gap-2"><span className="flex-1 truncate">{a.title} — <span className="text-ink-3">{a.message}</span></span><Badge tone={a.mac === 'sent' ? 'ok' : a.mac === 'failed' ? 'bad' : 'muted'}>Mac {a.mac}</Badge><Badge tone={a.email === 'sent' ? 'ok' : a.email === 'failed' ? 'bad' : 'muted'}>email {a.email}</Badge></div>)}</div> : <Empty title="No alerts yet">Failures, approvals, uploads and pauses raise alerts here.</Empty>}
            </Card>


          </div>
        </div>
      )}</Async>
    </div>
  );
}

function HeroStat({ icon, label, value, sub, href }: any) {
  return (
    <Link href={href} className="rounded-xl bg-black/40 border border-white/[.06] backdrop-blur px-4 py-3 hover:border-gold/30 transition-colors">
      <div className="flex items-center justify-between text-ink-3 text-[11.5px]">{label}<span className="text-gold/70">{icon}</span></div>
      <div className="mt-1.5 text-[26px] font-semibold tabular leading-none">{value}</div>
      <div className="mt-1.5 text-[11.5px] text-ink-3 truncate">{sub}</div>
    </Link>
  );
}
function Sys({ ok, warn, label, detail, muted }: { ok: boolean; warn?: boolean; label: string; detail: string; muted?: boolean }) {
  return <div className="flex items-center gap-2"><Dot tone={muted ? 'muted' : !ok ? 'bad' : warn ? 'info' : 'ok'} /><span className="flex-1 truncate">{label}</span><span className={cn('text-[11.5px] truncate max-w-[110px]', ok && !muted ? 'text-ok' : 'text-ink-3')}>{detail}</span></div>;
}
function QuickLink({ href, icon, children }: any) {
  return <Link href={href} className="flex items-center gap-2.5 h-10 px-3 rounded-lg bg-surface-3 border border-line-2 hover:border-gold/30 text-[12.5px]"><span className="text-gold">{icon}</span>{children}</Link>;
}
