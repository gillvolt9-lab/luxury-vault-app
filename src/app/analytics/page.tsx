'use client';
import Link from 'next/link';
import { TrendingUp, AlertTriangle, Lightbulb } from 'lucide-react';
import { useApi, fmt, STAGE_LABEL } from '@/lib/api';
import { Page, Card, Async, Empty, Notice, Stat, Progress, Badge, Thumb } from '@/components/ui';
import { ChannelAnalytics } from '@/components/ChannelAnalytics';

export default function AnalyticsPage() {
  const q = useApi<any>('/api/analytics', 30000);
  return (
    <Page title="Analytics & Growth" subtitle="Measured channel performance from the YouTube Analytics API, what it suggests, your experiments, and production health.">
      <ChannelAnalytics />
      <h2 className="text-[15px] font-semibold mt-6 mb-3">Production health</h2>
      <Async q={q} rows={8}>{d => (
        <div className="space-y-4">
          <Notice tone="info">Sources: views, likes and comments from the YouTube Data API; watch time, retention and subscriber change from the YouTube Analytics API. Impressions and click-through rate are not exposed by these APIs and are shown in YouTube Studio only. “n/a” means the metric was not returned — never zero.</Notice>
          {d.note && <Notice tone="info" action={!d.youtube.connected && <Link href="/workers" className="text-gold text-[12px]">Connect YouTube →</Link>}>{d.note}</Notice>}
          <div className="grid grid-cols-5 gap-3">
            <Stat label="Stories" value={d.production.stories} sub={`${d.production.inProduction} in production`} />
            <Stat label="Published" value={d.production.published} tone="gold" />
            <Stat label="QC pass rate" value={d.production.qc.reports ? `${Math.round((d.production.qc.pass / d.production.qc.reports) * 100)}%` : '—'} sub={`${d.production.qc.reports} reports · avg ${d.production.qc.avgScore ?? '—'}`} />
            <Stat label="Failed jobs" value={d.production.failures} tone={d.production.failures ? 'bad' : undefined} />
            <Stat label="AI spend (month)" value={`$${d.production.spendMonthUsd.toFixed(2)}`} sub="Local Ollama is free" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Card title="Stage performance" subtitle="Average duration and failures from real job history">
              <table className="w-full text-[12.5px]"><thead><tr className="text-ink-3 text-left border-b border-line"><th className="py-1.5 font-medium">Stage</th><th className="font-medium">Runs</th><th className="font-medium w-[40%]">Avg duration</th><th className="font-medium text-right">Failures</th></tr></thead>
                <tbody>{d.production.stageTimes.map((s: any) => { const max = Math.max(1, ...d.production.stageTimes.map((x: any) => x.avgSec || 0)); return (
                  <tr key={s.stage} className="border-b border-line last:border-0"><td className="py-2">{STAGE_LABEL[s.stage]}</td><td className="tabular text-ink-2">{s.runs}</td><td><div className="flex items-center gap-2"><Progress value={((s.avgSec || 0) / max) * 100} className="flex-1" /><span className="tabular text-[11.5px] w-12 text-right">{fmt.dur(s.avgSec)}</span></div></td><td className={`text-right tabular ${s.failures ? 'text-bad' : 'text-ink-3'}`}>{s.failures}</td></tr>); })}</tbody></table>
            </Card>
            <Card title="Recommendations" subtitle="Only shown when backed by your own data">
              {d.recommendations.length ? <div className="space-y-2">{d.recommendations.map((r: any) => <div key={r.text} className="flex gap-2.5 p-2.5 inset"><Lightbulb className="w-4 h-4 text-gold shrink-0 mt-0.5" /><div><div className="text-[12.5px]">{r.text}</div><div className="text-[11.5px] text-ink-3 mt-0.5">Evidence: {r.evidence}</div></div></div>)}</div>
                : <Empty icon={<Lightbulb className="w-4 h-4" />} title="Not enough data yet">Recommendations appear after at least three published videos have synced statistics.</Empty>}
              {d.anomalies.length > 0 && <div className="mt-3 space-y-1.5"><div className="label">Anomalies (&gt;2σ from mean views)</div>{d.anomalies.map((a: any) => <div key={a.id} className="flex items-center gap-2 text-[12px]"><AlertTriangle className={`w-3.5 h-3.5 ${a.z > 0 ? 'text-ok' : 'text-warn'}`} /><span className="flex-1 truncate">{a.title}</span><span className="tabular">{fmt.num(a.views)} (z {a.z})</span></div>)}</div>}
            </Card>
          </div>
          <div className="grid grid-cols-4 gap-4">
            <Compare title="By category" rows={d.byCategory} />
            <Compare title="Hook comparison" rows={d.byHook} />
            <Compare title="Evergreen vs news" rows={d.byEvergreen} />
            <Compare title="Thumbnail style" rows={d.byThumb} />
          </div>
          <Card title="Video history" pad={false}>
            {d.videos.length ? <table className="w-full text-[12.5px]"><thead><tr className="text-left text-ink-3 border-y border-line"><th className="font-medium px-4 py-2">Video</th><th className="font-medium">Views</th><th className="font-medium">Likes</th><th className="font-medium">Watch min</th><th className="font-medium">Avg viewed</th><th className="font-medium">Subs ±</th><th className="font-medium pr-4">Trend</th></tr></thead>
              <tbody>{d.videos.map((v: any) => (
                <tr key={v.id} className="border-b border-line last:border-0"><td className="px-4 py-2"><Link href={`/story?story=${v.id}`} className="flex items-center gap-2.5 hover:text-gold"><Thumb src={v.thumbnail} className="w-16" /><div className="min-w-0"><div className="truncate max-w-[320px]">{v.title}</div><Badge tone="silver">{v.category}</Badge></div></Link></td>
                  <td className="tabular">{fmt.num(v.views)}</td><td className="tabular">{fmt.num(v.likes)}</td><td className="tabular">{v.watchMinutes != null ? fmt.num(Math.round(v.watchMinutes)) : <span className="text-ink-3">n/a</span>}</td><td className="tabular">{v.avgViewPercentage != null ? `${v.avgViewPercentage.toFixed(0)}%` : <span className="text-ink-3">n/a</span>}</td><td className="tabular">{v.subscribersGained != null ? `+${v.subscribersGained} / −${v.subscribersLost ?? 0}` : <span className="text-ink-3">n/a</span>}</td>
                  <td className="pr-4"><Spark points={v.history.map((h: any) => h.views)} /></td></tr>))}</tbody></table>
              : <Empty icon={<TrendingUp className="w-4 h-4" />} title="No synced videos">Publish and sync from Published Videos to build history.</Empty>}
          </Card>
        </div>
      )}</Async>
    </Page>
  );
}

function Compare({ title, rows }: { title: string; rows: any[] }) {
  const max = Math.max(1, ...rows.map(r => r.avgViews));
  return (
    <Card title={title}>
      {rows.length ? <div className="space-y-2">{rows.map(r => <div key={r.key} className="text-[12px]"><div className="flex justify-between mb-1"><span className="text-ink-2 truncate">{r.key}</span><span className="tabular text-ink-3">{fmt.num(r.avgViews)} · n={r.videos}</span></div><Progress value={(r.avgViews / max) * 100} /></div>)}</div> : <div className="text-ink-3 text-[12px]">No data yet.</div>}
    </Card>
  );
}

function Spark({ points }: { points: number[] }) {
  if (points.length < 2) return <span className="text-ink-3 text-[11px]">—</span>;
  const max = Math.max(...points), min = Math.min(...points);
  const d = points.map((p, i) => `${(i / (points.length - 1)) * 80},${22 - ((p - min) / (max - min || 1)) * 20}`).join(' ');
  return <svg width="80" height="24" aria-label="Views trend"><polyline points={d} fill="none" stroke="#d4b062" strokeWidth="1.5" /></svg>;
}
