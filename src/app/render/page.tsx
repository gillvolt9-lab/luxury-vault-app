'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { RotateCcw, XCircle, Layers, CheckCircle2 } from 'lucide-react';
import { api, useApi, fmt, STAGE_LABEL, media } from '@/lib/api';
import { Page, Card, ActionButton, Badge, Async, Empty, Progress, Tabs, statusTone, Stat, Thumb } from '@/components/ui';
import { cn } from '@/lib/utils';

export default function RenderQueue() {
  const q = useApi<any[]>('/api/jobs', 2500);
  const stories = useApi<any[]>('/api/stories?status=in_production,awaiting_approval,approved,published,blocked&full=1', 15000);
  const [tab, setTab] = useState<'active' | 'failed' | 'done' | 'all'>('active');
  const [kind, setKind] = useState('all');
  const jobs = q.data || [];
  const avg = useMemo(() => {
    const m: Record<string, number[]> = {};
    jobs.filter(j => j.status === 'done' && j.started_at && j.finished_at).forEach(j => (m[j.kind] ||= []).push(Date.parse(j.finished_at) - Date.parse(j.started_at)));
    return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length / 1000]));
  }, [jobs]);
  const list = jobs.filter(j => (tab === 'all' || (tab === 'active' ? ['queued', 'running'].includes(j.status) : tab === 'failed' ? ['failed', 'cancelled'].includes(j.status) : j.status === 'done')) && (kind === 'all' || j.kind === kind));
  const renders = (stories.data || []).flatMap(s => (s.renders || []).map((r: any) => ({ ...r, story: s }))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 8);
  const eta = (j: any) => {
    if (!avg[j.kind]) return '—';
    if (j.status === 'running') return fmt.dur(Math.max(0, avg[j.kind] - (Date.now() - Date.parse(j.started_at)) / 1000));
    return `~${fmt.dur(avg[j.kind])}`;
  };
  return (
    <Page title="Render Queue" subtitle="Every production job: live progress, retries with backoff, and output integrity.">
      <div className="grid grid-cols-4 gap-3 mb-4">
        <Stat label="Running" value={jobs.filter(j => j.status === 'running').length} tone="gold" sub={jobs.filter(j => j.status === 'running').map(j => STAGE_LABEL[j.kind]).join(', ') || 'Idle'} />
        <Stat label="Queued" value={jobs.filter(j => j.status === 'queued').length} sub={`${jobs.filter(j => j.status === 'queued' && j.not_before && Date.parse(j.not_before) > Date.now()).length} waiting on retry backoff`} />
        <Stat label="Failed" value={jobs.filter(j => j.status === 'failed').length} tone={jobs.some(j => j.status === 'failed') ? 'bad' : undefined} sub="Retry from the list below" />
        <Stat label="Avg render time" value={avg.render ? fmt.dur(avg.render) : '—'} sub={`Avg QC ${avg.qc ? fmt.dur(avg.qc) : '—'} · voice ${avg.voice ? fmt.dur(avg.voice) : '—'}`} />
      </div>
      <div className="grid grid-cols-[1fr_340px] gap-4 items-start">
        <Card pad={false}>
          <div className="flex items-center justify-between px-4 pt-2">
            <Tabs value={tab} onChange={setTab} tabs={[{ id: 'active', label: 'Active', count: jobs.filter(j => ['queued', 'running'].includes(j.status)).length }, { id: 'failed', label: 'Failed', count: jobs.filter(j => ['failed', 'cancelled'].includes(j.status)).length }, { id: 'done', label: 'Completed' }, { id: 'all', label: 'All' }]} />
            <select className="input w-36 h-7.5 -mt-3" value={kind} onChange={e => setKind(e.target.value)} aria-label="Filter by stage"><option value="all">All stages</option>{Object.entries(STAGE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </div>
          <Async q={q} rows={6} empty={() => !list.length && <Empty icon={<Layers className="w-4 h-4" />} title={tab === 'active' ? 'Nothing running' : 'No jobs here'}>{tab === 'active' ? 'Jobs appear when the runner advances a story or you run a stage manually.' : ''}</Empty>}>
            {() => <table className="w-full text-[12.5px]">
              <thead><tr className="text-left text-ink-3 border-y border-line"><th className="font-medium px-4 py-2">Job</th><th className="font-medium">Story</th><th className="font-medium w-[210px]">Progress</th><th className="font-medium">Attempts</th><th className="font-medium">Worker</th><th className="font-medium">Time / ETA</th><th className="w-24" /></tr></thead>
              <tbody>{list.map(j => (
                <tr key={j.id} className="border-b border-line last:border-0 align-top">
                  <td className="px-4 py-2.5"><div className="font-medium">{STAGE_LABEL[j.kind] || j.kind}</div><Badge tone={statusTone(j.status)} dot>{j.status}</Badge></td>
                  <td className="py-2.5 pr-3">{j.story_id === '_system' ? <span className="text-ink-3">System</span> : <Link href={`/story?story=${j.story_id}`} className="hover:text-gold line-clamp-2 max-w-[240px]">{j.storyTitle}</Link>}</td>
                  <td className="py-2.5 pr-3">
                    {j.status === 'running' ? <><div className="flex items-center gap-2"><Progress value={j.progress} className="flex-1" /><span className="tabular text-[11px] w-8">{j.progress}%</span></div><div className="text-[11px] text-ink-3 mt-1 truncate max-w-[200px]">{j.detail}</div></>
                      : j.error ? <div className={cn('text-[11.5px] line-clamp-3', j.status === 'queued' ? 'text-warn' : 'text-bad')}>{j.status === 'queued' && j.not_before ? `Retry ${fmt.until(j.not_before)}: ` : ''}{j.error}</div>
                        : <span className="text-ink-3 text-[11.5px]">{j.status === 'done' ? 'Completed' : 'Waiting for a worker'}</span>}
                  </td>
                  <td className="py-2.5 tabular">{j.attempts}/{j.max_attempts}</td>
                  <td className="py-2.5 text-ink-2 text-[11.5px]">{j.worker || (j.target === 'local' ? 'local only' : 'any')}</td>
                  <td className="py-2.5 text-ink-2 text-[11.5px] tabular">{j.finished_at && j.started_at ? fmt.dur((Date.parse(j.finished_at) - Date.parse(j.started_at)) / 1000) : eta(j)}<div className="text-ink-3">{fmt.ago(j.created_at)}</div></td>
                  <td className="py-2.5 pr-4 text-right">
                    {['failed', 'cancelled'].includes(j.status) && <ActionButton size="sm" icon={<RotateCcw className="w-3 h-3" />} action={() => api(`/api/jobs/${j.id}/retry`, { body: {} })} success="Requeued" onDone={q.reload}>Retry</ActionButton>}
                    {['queued', 'running'].includes(j.status) && <ActionButton size="sm" variant="ghost" icon={<XCircle className="w-3 h-3" />} action={() => api(`/api/jobs/${j.id}/cancel`, { body: {} })} success="Cancelled" onDone={q.reload}>Cancel</ActionButton>}
                  </td>
                </tr>))}</tbody>
            </table>}
          </Async>
        </Card>
        <div className="space-y-4">
          <Card title="Render profiles">
            {[{ n: 'Shorts', d: '1080×1920 · 30 fps · H.264 CRF 20 · AAC 192k', a: '9:16' }, { n: 'Landscape', d: '1920×1080 · 30 fps · H.264 CRF 20 · AAC 192k', a: '16:9' }].map(p => <div key={p.n} className="flex items-center gap-3 py-2 border-b border-line last:border-0"><Badge tone="gold">{p.a}</Badge><div><div className="text-[12.5px]">{p.n}</div><div className="text-[11px] text-ink-3">{p.d}</div></div></div>)}
            <Link href="/runner" className="text-[11.5px] text-ink-3 hover:text-gold block mt-2">Active profile is set in Runner → Schedule</Link>
          </Card>
          <Card title="Recent outputs" subtitle="Integrity checked after every encode">
            {renders.length ? <div className="space-y-2">{renders.map((r: any) => {
              const ok = Object.values(r.integrity).every(Boolean);
              return <a key={r.file} href={media(r.file)} target="_blank" rel="noreferrer" className="flex items-center gap-2.5 p-1.5 -mx-1.5 rounded-lg hover:bg-surface-3">
                <Thumb src={r.story.package?.thumbnail} className="w-12" ratio="9/12" />
                <div className="flex-1 min-w-0"><div className="text-[12px] truncate">{r.story.package?.title || r.story.title}</div><div className="text-[11px] text-ink-3">v{r.version} · {fmt.dur(r.duration)} · {fmt.bytes(r.size)} · {r.encodeSec}s encode</div></div>
                {ok ? <CheckCircle2 className="w-4 h-4 text-ok shrink-0" /> : <XCircle className="w-4 h-4 text-warn shrink-0" />}
              </a>;
            })}</div> : <div className="text-ink-3 text-[12px]">No renders yet.</div>}
          </Card>
        </div>
      </div>
    </Page>
  );
}
