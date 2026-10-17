'use client';
import Link from 'next/link';
import { Bot, Clock, Layers, PlaySquare, ChevronRight, Plus, Compass, AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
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
              <div className="grid grid-cols-4 gap-3 mt-5">
                <HeroStat icon={<Layers className="w-4 h-4" />} label="Today’s production" value={d.rendersToday} sub={`${d.counts.in_production} in production`} href="/render" />
                <HeroStat icon={<Bot className="w-4 h-4" />} label="Channel Runner" value={<span className="flex items-center gap-2 text-[20px] capitalize"><Dot tone={d.runner.state === 'running' ? 'ok' : d.runner.state === 'paused' ? 'warn' : 'bad'} pulse={d.runner.state === 'running'} />{d.runner.state}</span>} sub={d.runner.nextSlot ? `Next slot ${fmt.until(d.runner.nextSlot)}` : 'No upcoming slots'} href="/runner" />
                <HeroStat icon={<Clock className="w-4 h-4" />} label="Job queue" value={d.queue.queued + d.queue.running} sub={<span className={d.queue.failed24h ? 'text-bad' : ''}>{d.queue.running} running · {d.queue.failed24h} failed (24h)</span>} href="/render" />
                <HeroStat icon={<PlaySquare className="w-4 h-4" />} label="Published" value={d.counts.published} sub={`${d.counts.awaiting_approval} awaiting approval · ${d.counts.idea} ideas`} href="/published" />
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
                <Sys ok={d.system.llm.ok} label={`AI · ${d.system.llm.provider}`} detail={d.system.llm.ok ? d.system.llm.model : d.system.llm.error || 'Not ready'} />
                {d.workers.map((w: any) => <Sys key={w.id} ok={!w.stale && w.status !== 'disabled'} warn={w.status === 'busy'} label={w.name} detail={w.stale ? 'Offline' : w.status} />)}
                <Sys ok={d.system.youtube.connected} label="YouTube" detail={d.system.youtube.connected ? d.system.youtube.channel?.title || 'Connected' : 'Not connected'} muted={!d.system.youtube.connected} />
                <Sys ok={!!d.system.tools.ffmpeg} label="FFmpeg" detail={d.system.tools.ffmpeg ? 'Ready' : 'Missing'} />
                <Sys ok={d.system.tools.textRenderer} label="Caption renderer" detail={d.system.tools.textRenderer ? 'Ready' : 'Soft subs only'} />
                <Sys ok={d.system.pexels} muted={!d.system.pexels} label="Pexels stock" detail={d.system.pexels ? 'Ready' : 'No API key'} />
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

            <Card className="col-span-4" title="Recent activity" actions={<Link href="/runner#audit" className="text-[11.5px] text-ink-3 hover:text-gold">Audit log →</Link>}>
              <div className="space-y-2">{d.activity.map((e: any) => (
                <div key={e.id} className="flex items-start gap-2.5 text-[12px]">
                  <span className="mt-0.5">{LEVEL_ICON[e.level]}</span>
                  <span className="flex-1 text-ink-2 line-clamp-2">{e.message}</span>
                  <span className="text-ink-3 text-[11px] whitespace-nowrap">{fmt.ago(e.at)}</span>
                </div>))}
              </div>
            </Card>

            <Card className="col-span-3" title="Quick actions">
              <div className="space-y-2">
                <QuickLink href="/discover" icon={<Plus className="w-4 h-4" />}>Add an idea</QuickLink>
                <ActionButton className="w-full justify-start h-10" icon={<Compass className="w-4 h-4 text-gold" />} action={() => api('/api/discover', { body: {} })} success="Discovery queued — new ideas will appear in Discover">Find new stories</ActionButton>
                <QuickLink href="/runner" icon={<Bot className="w-4 h-4" />}>Open Channel Runner</QuickLink>
                <QuickLink href="/qc" icon={<CheckCircle2 className="w-4 h-4" />}>Review & approve</QuickLink>
              </div>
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
