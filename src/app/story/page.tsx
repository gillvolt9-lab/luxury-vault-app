'use client';
import Link from 'next/link';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { api, useStoryParam, fmt, media, STAGE_LABEL } from '@/lib/api';
import { Page, Card, ActionButton, Badge, Async, Empty, Notice, StatusBadge, statusTone, KV, FormatBadge } from '@/components/ui';
import { useStory, StageBar, stagesOf } from '@/components/story';
import { cn } from '@/lib/utils';

const WORKSPACE: Record<string, string> = { research: '/research', script: '/script', voice: '/voice', footage: '/footage', render: '/editor', qc: '/qc', package: '/publishing', publish: '/calendar' };

export default function StoryPage() {
  const [id] = useStoryParam('story');
  const q = useStory(id);
  if (!id) return <Page title="Story"><Card><Empty title="No story selected" /></Card></Page>;
  return (
    <Async q={q} rows={8}>{s => {
      const act = (action: string, extra = {}) => () => api(`/api/stories/${s.id}/action`, { body: { action, ...extra } });
      return (
        <Page title={s.package?.title || s.title} subtitle={<span className="flex items-center gap-2"><Link href="/runner" className="text-ink-3 hover:text-gold flex items-center gap-1"><ArrowLeft className="w-3 h-3" />Runner</Link>· {s.category} · created {fmt.ago(s.createdAt)} <FormatBadge format={s.format} /></span>}
          actions={<>
            <StatusBadge status={s.status} phase={s.phase} />
            {s.status === 'idea' && <ActionButton variant="primary" action={act('start')} success="Production started" onDone={q.reload}>Start production</ActionButton>}
            {s.status === 'blocked' && <ActionButton variant="primary" action={act('unblock')} success="Retrying" onDone={q.reload}>Retry</ActionButton>}
            {s.narrations?.[0]?.provider === 'orpheus' && !s.narrations[0].alignment?.method?.startsWith('forced') && !s.publication?.videoId && <ActionButton variant="ghost" action={act('retime_captions')} success="Captions re-timed — re-render queued" onDone={q.reload}>Re-time captions</ActionButton>}
            {s.status === 'approved' && <ActionButton variant="primary" action={act('publish_now')} success="Publish queued" onDone={q.reload}>Publish now</ActionButton>}
            {!['published', 'archived'].includes(s.status) && <ActionButton variant="ghost" action={act('archive')} success="Archived" onDone={q.reload}>Archive</ActionButton>}
          </>}>
          <div className="space-y-4">
            {s.status === 'blocked' && <Notice tone="bad">{s.blockedReason}</Notice>}
            <Card><StageBar story={s} /><div className="text-[12px] text-ink-3 mt-3 text-center">{s.reason}</div></Card>
            <div className="grid grid-cols-[1fr_360px] gap-4 items-start">
              <Card title="Stages" pad={false}>
                {stagesOf(s).map(({ stage, done, job }) => (
                  <Link key={stage} href={`${WORKSPACE[stage]}?story=${s.id}`} className="flex items-center gap-3 px-4 py-2.5 border-t border-line hover:bg-surface-2/60">
                    <span className="w-24 text-[12.5px]">{STAGE_LABEL[stage]}</span>
                    <Badge tone={done ? 'ok' : job ? statusTone(job.status) : 'muted'}>{done ? 'done' : job?.status || 'pending'}</Badge>
                    <span className={cn('flex-1 text-[11.5px] truncate', job?.status === 'failed' ? 'text-bad' : 'text-ink-3')}>{job?.error || job?.detail || ''}</span>
                    {job && <span className="text-[11px] text-ink-3">{job.attempts} attempt(s) · {fmt.ago(job.finished_at || job.started_at || job.created_at)}</span>}
                  </Link>))}
              </Card>
              <div className="space-y-4">
                {s.renders?.[0] && <Card pad={false}><video src={media(s.renders[0].file)} controls poster={media(s.package?.thumbnail)} className="w-full rounded-t-xl bg-black max-h-[420px]" /><div className="p-3 text-[11.5px] text-ink-3">Render v{s.renders[0].version} · {fmt.dur(s.renders[0].duration)}</div></Card>}
                <Card title="Details">
                  <KV k="Slot" v={s.slot ? fmt.dt(s.slot) : 'Unscheduled'} />
                  <KV k="Idea score" v={s.score ?? '—'} />
                  <KV k="QC" v={s.qc?.[0] ? `${s.qc[0].verdict} · ${s.qc[0].score}` : '—'} />
                  <KV k="Approval" v={s.approval ? `${s.approval.by} · ${fmt.ago(s.approval.at)}` : '—'} />
                  {s.publication && <KV k="YouTube" v={<a href={s.publication.url} target="_blank" rel="noreferrer" className="text-gold flex items-center gap-1 justify-end">{s.publication.videoId}<ExternalLink className="w-3 h-3" /></a>} />}
                  {s.source?.url && <KV k="Source" v={<a href={s.source.url} target="_blank" rel="noreferrer" className="hover:text-gold">{s.source.source}</a>} />}
                  {s.missedSlots?.length > 0 && <KV k="Missed slots" v={s.missedSlots.length} />}
                </Card>
              </div>
            </div>
            <Card title="Story history">
              <div className="space-y-1.5 max-h-96 overflow-auto">{s.events.map((e: any) => <div key={e.id} className="flex gap-3 text-[12px]"><span className="text-ink-3 w-32 shrink-0 tabular">{new Date(e.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span><Badge tone={e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : e.level === 'success' ? 'ok' : 'muted'}>{e.scope}</Badge><span className="text-ink-2">{e.message}</span></div>)}</div>
            </Card>
          </div>
        </Page>
      );
    }}</Async>
  );
}
