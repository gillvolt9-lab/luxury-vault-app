'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, RefreshCw, Search, PlaySquare, CheckCircle2, AlertTriangle } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Page, Card, ActionButton, Badge, Async, Empty, Thumb, Segmented, Notice } from '@/components/ui';

export default function PublishedPage() {
  const q = useApi<any[]>('/api/stories?status=published,uploaded,dry_run', 15000);
  const yt = useApi<any>('/api/youtube/status');
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState<'new' | 'views' | 'retention'>('new');
  const list = useMemo(() => {
    const l = (q.data || []).filter(s => s.title.toLowerCase().includes(term.toLowerCase()));
    return sort === 'views' ? [...l].sort((a, b) => (b.stats?.views || 0) - (a.stats?.views || 0)) : sort === 'retention' ? [...l].sort((a, b) => (b.stats?.avgViewPercentage || 0) - (a.stats?.avgViewPercentage || 0)) : [...l].sort((a, b) => Date.parse(b.publication?.uploadedAt || b.updatedAt) - Date.parse(a.publication?.uploadedAt || a.updatedAt));
  }, [q.data, term, sort]);
  return (
    <Page title="Published Videos" subtitle="Only videos confirmed by the YouTube API appear here. Sync to reconcile status and pull statistics."
      actions={<ActionButton variant="primary" icon={<RefreshCw className="w-3.5 h-3.5" />} disabled={!yt.data?.connected} action={() => api('/api/youtube/sync', { body: {} })} success="Synced with YouTube" onDone={q.reload}>Sync with YouTube</ActionButton>}>
      {yt.data && !yt.data.connected && <div className="mb-4"><Notice tone="warn" action={<Link href="/workers" className="text-gold text-[12px]">Connect →</Link>}>YouTube is not connected. Nothing can be published or synced until you connect a channel.</Notice></div>}
      <div className="card p-3 flex gap-2 mb-4">
        <div className="relative flex-1"><Search className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-2.5" /><input className="input pl-9" placeholder="Search published videos" value={term} onChange={e => setTerm(e.target.value)} aria-label="Search" /></div>
        <Segmented value={sort} onChange={setSort} options={[{ id: 'new', label: 'Newest' }, { id: 'views', label: 'Most viewed' }, { id: 'retention', label: 'Best retention' }]} />
      </div>
      <Async q={q} rows={5} empty={() => !list.length && <Card><Empty icon={<PlaySquare className="w-4 h-4" />} title={q.data?.length ? 'No matches' : 'No published videos yet'}>Approved videos upload automatically ahead of their slot once YouTube is connected and the runner is active.</Empty></Card>}>
        {() => <div className="grid grid-cols-2 gap-3">{list.map(s => {
          const p = s.publication, st = s.stats;
          return (
            <div key={s.id} className="card card-hover p-3 flex gap-3">
              <Thumb src={st?.thumbnail || s.thumbnail} className="w-[180px]" />
              <div className="flex-1 min-w-0 flex flex-col">
                <Link href={`/story?story=${s.id}`} className="text-[13px] hover:text-gold line-clamp-2">{s.title}</Link>
                <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                  <Badge tone={s.status === 'published' ? 'ok' : s.status === 'dry_run' ? 'rose' : 'info'}>{s.phase || s.status}</Badge>
                  {s.status === 'dry_run' ? <Badge tone="muted">Nothing uploaded</Badge> : p?.reconciled ? <Badge tone="ok"><CheckCircle2 className="w-3 h-3" />Confirmed on YouTube</Badge> : p?.missingOnYouTube ? <Badge tone="bad"><AlertTriangle className="w-3 h-3" />Missing on YouTube</Badge> : <Badge tone="muted">Not yet reconciled</Badge>}
                  <Badge tone="silver">{s.category}</Badge>
                </div>
                <div className="text-[11.5px] text-ink-3 mt-1.5">{p?.publishAt && Date.parse(p.publishAt) > Date.now() ? `Goes public ${fmt.dt(p.publishAt)}` : `Published ${fmt.ago(st?.publishedAt || p?.uploadedAt)}`}</div>
                <div className="grid grid-cols-4 gap-2 mt-auto pt-2">
                  {[['Views', fmt.num(st?.views)], ['Likes', fmt.num(st?.likes)], ['Comments', fmt.num(st?.comments)], ['Avg viewed', st?.avgViewPercentage != null ? `${st.avgViewPercentage.toFixed(0)}%` : '—']].map(([k, v]) => <div key={k}><div className="text-[10.5px] text-ink-3">{k}</div><div className="tabular text-[13px]">{v}</div></div>)}
                </div>
              </div>
              {p?.url && <a href={p.url} target="_blank" rel="noreferrer" className="self-start text-ink-3 hover:text-gold" aria-label="Open on YouTube"><ExternalLink className="w-4 h-4" /></a>}
            </div>);
        })}</div>}
      </Async>
    </Page>
  );
}
