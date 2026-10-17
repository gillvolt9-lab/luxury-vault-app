'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, FlaskConical, Lightbulb, X, Loader2 } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Card, Badge, Button, ActionButton, Async, Empty, Notice, Stat, Segmented, Field, Thumb, Modal, useToast } from '@/components/ui';
import { cn } from '@/lib/utils';

const PERIODS = [7, 28, 90, 365];
const delta = (m: { value: number | null; previous: number | null }) => {
  if (m.value == null || m.previous == null || m.previous === 0) return null;
  return ((m.value - m.previous) / m.previous) * 100;
};
const Delta = ({ m, label }: { m: any; label: string }) => { const d = delta(m); return <>{d == null ? `no previous ${label}` : <span className={d >= 0 ? 'text-ok' : 'text-bad'}>{d >= 0 ? '▲' : '▼'} {Math.abs(d).toFixed(0)}% vs previous {label}</span>}</>; };

/** Measured channel analytics: period KPIs with previous-period comparison, daily views, video table with retention, insights and experiments. */
export function ChannelAnalytics() {
  const [days, setDays] = useState(28);
  const q = useApi<any>(`/api/analytics/channel?days=${days}`);
  const [sel, setSel] = useState<any>(null);
  const toast = useToast();
  const [syncing, setSyncing] = useState(false);
  const sync = async () => { setSyncing(true); try { const r = await api<any>('/api/analytics/sync', { body: {} }); toast(`Synced ${r.videos} videos and ${r.days} days of metrics`, 'success'); q.reload(); } catch (e: any) { toast(e.message, 'error'); } setSyncing(false); };
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="text-[15px] font-semibold">Channel performance</h2>
        <Segmented value={String(days)} onChange={v => setDays(+v)} options={PERIODS.map(p => ({ id: String(p), label: p === 365 ? '12 months' : `${p} days` }))} />
        <span className="text-[11.5px] text-ink-3 ml-auto">{q.data?.lastSync ? `Last synced ${fmt.ago(q.data.lastSync)}` : 'Never synced'}{q.data?.lastAttempt && !q.data.lastAttempt.ok ? ` · last attempt failed: ${q.data.lastAttempt.error}` : ''}</span>
        <Button size="sm" icon={syncing ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />} disabled={syncing} onClick={sync}>Sync now</Button>
      </div>
      <Async q={q} rows={4}>{d => !d.synced ? <Card><Empty title="No analytics yet">Sync pulls your channel’s videos and daily metrics from the YouTube Analytics API (read-only). It also runs automatically every 6 hours while the app is open.</Empty></Card> : (
        <>
          <div className="grid grid-cols-6 gap-3">
            <Stat label="Views" value={fmt.num(d.totals.views.value)} sub={<Delta m={d.totals.views} label={`${days}d`} />} tone="gold" />
            <Stat label="Watch time" value={`${fmt.num(Math.round(d.totals.watchMinutes.value / 60))} h`} sub={<Delta m={d.totals.watchMinutes} label={`${days}d`} />} />
            <Stat label="Avg view duration" value={d.totals.avgViewDuration.value != null ? `${d.totals.avgViewDuration.value.toFixed(1)} s` : 'n/a'} sub={<Delta m={d.totals.avgViewDuration} label={`${days}d`} />} />
            <Stat label="Subscribers" value={`+${d.totals.subscribersGained.value} / −${d.totals.subscribersLost.value}`} sub={`${d.channel?.subscriberCount ?? '?'} total`} />
            <Stat label="Likes" value={fmt.num(d.totals.likes.value)} sub={<Delta m={d.totals.likes} label={`${days}d`} />} />
            <Stat label="Comments · shares" value={`${d.totals.comments.value} · ${d.totals.shares.value}`} sub={`${d.channel?.videoCount ?? '?'} videos on channel`} />
          </div>
          <Card title={`Daily views — last ${days} days`} subtitle={d.dataDelayNote}>
            <Bars series={d.series} />
          </Card>
          <Notice tone="info">Not available from YouTube’s APIs: impressions and click-through rate ({d.unavailable.ctr}). They are never estimated here.</Notice>
          <VideoTable videos={d.videos} onSelect={setSel} />
        </>
      )}</Async>
      {sel && <RetentionModal video={sel} onClose={() => setSel(null)} />}
      <div className="grid grid-cols-2 gap-4"><Insights /><Experiments videos={q.data?.videos || []} /></div>
    </div>
  );
}

function Bars({ series }: { series: any[] }) {
  if (!series.length) return <div className="text-ink-3 text-[12px]">No daily data in this period.</div>;
  const max = Math.max(1, ...series.map(s => s.views));
  return (
    <div>
      <div className="flex items-end gap-px h-36" role="img" aria-label="Daily views bar chart">
        {series.map(s => <div key={s.day} className="flex-1 bg-gold/70 hover:bg-gold rounded-t-sm min-w-[2px]" style={{ height: `${Math.max(1, (s.views / max) * 100)}%` }} title={`${s.day}: ${s.views} views, ${Math.round(s.watchMinutes)} watch min, ${s.subscribers >= 0 ? '+' : ''}${s.subscribers} subs`} />)}
      </div>
      <div className="flex justify-between text-[10.5px] text-ink-3 mt-1 tabular"><span>{series[0].day}</span><span>peak {fmt.num(max)}/day</span><span>{series[series.length - 1].day}</span></div>
    </div>
  );
}

function VideoTable({ videos, onSelect }: { videos: any[]; onSelect: (v: any) => void }) {
  const [sort, setSort] = useState<'publishedAt' | 'views' | 'avgViewPercentage'>('publishedAt');
  const rows = useMemo(() => [...videos].sort((a, b) => sort === 'publishedAt' ? (b.publishedAt || '').localeCompare(a.publishedAt || '') : (b[sort] ?? -1) - (a[sort] ?? -1)), [videos, sort]);
  return (
    <Card title={`Videos (${videos.length})`} subtitle="Lifetime numbers; click a row for its audience-retention curve" pad={false} actions={<Segmented value={sort} onChange={setSort} options={[{ id: 'publishedAt', label: 'Newest' }, { id: 'views', label: 'Most viewed' }, { id: 'avgViewPercentage', label: 'Best retention' }]} />}>
      <div className="max-h-[420px] overflow-auto">
        <table className="w-full text-[12.5px]"><thead className="sticky top-0 bg-surface"><tr className="text-left text-ink-3 border-b border-line"><th className="font-medium px-4 py-2">Video</th><th className="font-medium">Published</th><th className="font-medium">Length</th><th className="font-medium">Views</th><th className="font-medium">Avg viewed</th><th className="font-medium">Watch min</th><th className="font-medium">Subs +</th><th className="font-medium pr-4">Made in app</th></tr></thead>
          <tbody>{rows.map(v => (
            <tr key={v.id} onClick={() => onSelect(v)} className="border-b border-line last:border-0 hover:bg-surface-2/50 cursor-pointer">
              <td className="px-4 py-1.5"><div className="flex items-center gap-2"><Thumb src={v.thumbnail} className="w-12" /><span className="truncate max-w-[320px]">{v.title}</span>{v.privacy !== 'public' && <Badge tone="muted">{v.privacy}</Badge>}</div></td>
              <td className="text-ink-2 tabular">{v.publishedAt?.slice(0, 10)}</td><td className="tabular text-ink-2">{v.durationSec != null ? `${v.durationSec}s` : '—'}</td>
              <td className="tabular">{fmt.num(v.views)}</td><td className="tabular">{v.avgViewPercentage != null ? `${v.avgViewPercentage.toFixed(0)}%` : <span className="text-ink-3">n/a</span>}</td>
              <td className="tabular">{v.watchMinutes != null ? fmt.num(v.watchMinutes) : <span className="text-ink-3">n/a</span>}</td><td className="tabular">{v.subscribersGained ?? <span className="text-ink-3">n/a</span>}</td>
              <td className="pr-4">{v.storyId ? <Link href={`/story?story=${v.storyId}`} onClick={e => e.stopPropagation()} className="text-gold">Story →</Link> : <span className="text-ink-3">—</span>}</td>
            </tr>))}</tbody></table>
      </div>
    </Card>
  );
}

function RetentionModal({ video, onClose }: { video: any; onClose: () => void }) {
  const q = useApi<any>(`/api/analytics/retention/${video.id}`);
  return (
    <Modal open onClose={onClose} title="Audience retention" width={640}>
      <div className="text-[12.5px] mb-2 truncate">{video.title}</div>
      <Async q={q} rows={3}>{d => d.points.length ? <RetentionChart points={d.points} /> : <Empty title="No retention data">{d.note}</Empty>}</Async>
      <p className="text-[11px] text-ink-3 mt-2">Watch ratio above 100% at the start means viewers replayed the opening. “Relative” compares with YouTube videos of similar length (0.5 = typical).</p>
    </Modal>
  );
}

function RetentionChart({ points }: { points: any[] }) {
  const W = 580, H = 180, max = Math.max(1, ...points.map(p => p.watchRatio));
  const line = (key: string, scale: number) => points.map(p => `${p.at * W},${H - (p[key] / scale) * (H - 10)}`).join(' ');
  return (
    <svg width={W} height={H + 18} role="img" aria-label="Audience retention curve">
      <line x1={0} x2={W} y1={H - (1 / max) * (H - 10)} y2={H - (1 / max) * (H - 10)} stroke="#555" strokeDasharray="3 3" />
      <polyline points={line('watchRatio', max)} fill="none" stroke="#E9C46A" strokeWidth={2} />
      <polyline points={line('relative', 1)} fill="none" stroke="#8fa8c8" strokeWidth={1.2} opacity={0.7} />
      <text x={0} y={H + 14} fill="#999" fontSize={10}>start</text><text x={W - 30} y={H + 14} fill="#999" fontSize={10}>end</text>
      <text x={6} y={12} fill="#E9C46A" fontSize={10}>watch ratio (peak {(max * 100).toFixed(0)}%)</text><text x={180} y={12} fill="#8fa8c8" fontSize={10}>relative to similar videos</text>
    </svg>
  );
}

function Insights() {
  const q = useApi<any>('/api/analytics/insights');
  return (
    <Card title={<span className="flex items-center gap-2"><Lightbulb className="w-4 h-4 text-gold" />What the data suggests</span>} subtitle="Median views of public videos, grouped by attribute. Groups under 3 videos are marked insufficient.">
      <Async q={q} rows={4}>{d => (
        <div className="space-y-3">
          {d.findings.length ? d.findings.map((f: any) => (
            <div key={f.text} className="inset p-2.5 space-y-1"><div className="text-[12.5px]">{f.text}</div><div className="text-[11px] text-ink-3">{f.evidence}. {f.caution}</div><div className="text-[11px] text-gold">Try: {f.suggestedExperiment}</div></div>))
            : <div className="text-[12px] text-ink-3">No difference large enough (≥30%) with at least 3 videos per group yet.</div>}
          {d.groups.filter((g: any) => g.groups.length).map((g: any) => (
            <div key={g.dimension}><div className="label mb-1 capitalize">{g.dimension}</div>
              <div className="flex flex-wrap gap-1.5">{g.groups.map((x: any) => <span key={x.key} className={cn('text-[11px] px-2 py-0.5 rounded border', x.evidence === 'insufficient' ? 'border-line text-ink-3' : 'border-gold/40')}>{x.key}: {fmt.num(x.medianViews)} <span className="text-ink-3">n={x.videos}{x.evidence === 'insufficient' ? ' · insufficient' : ''}</span></span>)}</div></div>))}
          <p className="text-[10.5px] text-ink-3">{d.note}</p>
        </div>)}</Async>
    </Card>
  );
}

function Experiments({ videos }: { videos: any[] }) {
  const q = useApi<any[]>('/api/experiments');
  const [open, setOpen] = useState(false);
  const title = (id: string) => videos.find(v => v.id === id)?.title || id;
  return (
    <Card title={<span className="flex items-center gap-2"><FlaskConical className="w-4 h-4 text-gold" />Experiment ledger</span>} subtitle="Hypothesis → change → videos → measured result. Results are directions, not rules." actions={<Button size="sm" onClick={() => setOpen(true)}>New experiment</Button>}>
      <Async q={q} rows={3} empty={d => !d.length && <Empty title="No experiments yet">Turn an insight into a test: pick variant and control videos and a metric; the ledger evaluates it when the period ends.</Empty>}>
        {d => <div className="space-y-2">{d.map((x: any) => (
          <div key={x.id} className="inset p-2.5 text-[12px] space-y-1">
            <div className="flex items-center gap-2"><Badge tone={x.status === 'open' ? 'info' : 'muted'}>{x.status}</Badge><span className="flex-1">{x.hypothesis}</span></div>
            <div className="text-ink-3">Change: {x.change} · metric {x.metric} · evaluate after {x.evaluateAfterDays} days</div>
            <div className="text-ink-3">Variant: {x.variantVideos.map(title).join(', ') || '—'} | Control: {x.controlVideos.map(title).join(', ') || '—'}</div>
            <div><Badge tone={x.live.verdict === 'inconclusive' ? 'muted' : 'gold'}>{x.live.verdict}</Badge> <span className="text-ink-3">{x.live.reason}</span></div>
            {x.conclusion && <div className="text-ink-2">Conclusion: {x.conclusion}</div>}
            {x.status === 'open' && <ActionButton size="sm" variant="ghost" action={() => api(`/api/experiments/${x.id}`, { method: 'PATCH', body: { status: 'concluded', conclusion: `${x.live.verdict}: ${x.live.reason}` } })} success="Experiment concluded and recorded" onDone={q.reload}>Conclude with current result</ActionButton>}
          </div>))}</div>}
      </Async>
      <NewExperiment open={open} videos={videos} onClose={() => setOpen(false)} onDone={() => { setOpen(false); q.reload(); }} />
    </Card>
  );
}

function NewExperiment({ open, videos, onClose, onDone }: any) {
  const [f, setF] = useState<any>({ hypothesis: '', change: '', metric: 'views', evaluateAfterDays: 14, variantVideos: [], controlVideos: [] });
  const toast = useToast();
  const toggle = (arm: 'variantVideos' | 'controlVideos', id: string) => setF({ ...f, [arm]: f[arm].includes(id) ? f[arm].filter((x: string) => x !== id) : [...f[arm], id] });
  const save = async () => { try { await api('/api/experiments', { body: f }); toast('Experiment recorded', 'success'); onDone(); } catch (e: any) { toast(e.message, 'error'); } };
  return (
    <Modal open={open} onClose={onClose} title="New experiment" width={720} footer={<><Button onClick={onClose} icon={<X className="w-3 h-3" />}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="Hypothesis"><input className="input" value={f.hypothesis} onChange={e => setF({ ...f, hypothesis: e.target.value })} placeholder="Question hooks keep more viewers past 3 seconds" /></Field>
        <Field label="Change being tested"><input className="input" value={f.change} onChange={e => setF({ ...f, change: e.target.value })} placeholder="Question hook vs statement hook" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Metric"><select className="input" value={f.metric} onChange={e => setF({ ...f, metric: e.target.value })}><option value="views">Views</option><option value="avgViewPercentage">Average % viewed</option><option value="watchMinutes">Watch minutes</option></select></Field>
          <Field label="Evaluate after (days)"><input type="number" min={1} max={180} className="input" value={f.evaluateAfterDays} onChange={e => setF({ ...f, evaluateAfterDays: +e.target.value })} /></Field>
        </div>
        <div className="max-h-56 overflow-auto border border-line rounded-lg">{videos.map((v: any) => (
          <div key={v.id} className="flex items-center gap-2 px-2 py-1 text-[12px] border-b border-line last:border-0">
            <label className="flex items-center gap-1"><input type="checkbox" checked={f.variantVideos.includes(v.id)} onChange={() => toggle('variantVideos', v.id)} />Variant</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={f.controlVideos.includes(v.id)} onChange={() => toggle('controlVideos', v.id)} />Control</label>
            <span className="truncate flex-1">{v.title}</span><span className="tabular text-ink-3">{fmt.num(v.views)}</span></div>))}</div>
      </div>
    </Modal>
  );
}
