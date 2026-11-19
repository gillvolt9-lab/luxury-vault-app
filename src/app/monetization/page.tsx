'use client';
import { useApi, fmt, api } from '@/lib/api';
import { Page, Card, Progress, Async, Notice, ActionButton } from '@/components/ui';

const n = (x: number) => x.toLocaleString();
const eta = (d: number | null) => d === 0 ? 'reached' : d == null ? 'not reachable at the current pace' : d > 3650 ? 'over 10 years at the current pace' : `about ${d < 120 ? `${d} days` : `${Math.round(d / 30)} months`} at the current pace`;

/** Progress toward the YouTube Partner Program from YouTube Analytics — no estimates presented as facts. */
export default function MonetizationPage() {
  const q = useApi<any>('/api/monetization');
  return (
    <Page title="Monetization" subtitle="Progress toward the YouTube Partner Program, from YouTube Analytics. Refreshes every 30 minutes.">
      <Async q={q}>{(d: any) => {
        const rows = [
          { label: 'Subscribers', now: d.now.subscribers, target: d.thresholds.subscribers, pace: `${d.pace.subsPerDay}/day`, days: d.daysAtCurrentPace.subscribers, note: 'required on both paths' },
          { label: 'Long-form watch hours (12 months)', now: d.now.watchHours, target: d.thresholds.watchHours, pace: `${d.pace.watchHoursPerDay} h/day`, days: d.daysAtCurrentPace.watchHours, note: 'path A — Shorts views do not count here' },
          { label: 'Shorts views (last 90 days)', now: d.now.shortsViews90, target: d.thresholds.shortsViews90, pace: `${n(d.pace.shortsViewsPerDay)}/day (needs ${n(d.neededPerDay.shortsViews)}/day)`, days: d.daysAtCurrentPace.shortsViews, note: 'path B — rolling window' },
        ];
        return <div className="space-y-4">
          <Card title="YouTube Partner Program — ad revenue" subtitle={`Measured ${fmt.ago(d.at)}${d.stale ? ` (stale — YouTube Analytics unreachable: ${d.staleReason})` : ''} · 1,000 subscribers plus path A or path B`} actions={<ActionButton size="sm" variant="ghost" action={() => api('/api/monetization?force=1')} onDone={q.reload}>Refresh now</ActionButton>}>
            <div className="space-y-4">{rows.map(r => (
              <div key={r.label}>
                <div className="flex justify-between text-[12.5px]"><span>{r.label} <span className="text-ink-3">· {r.note}</span></span><span className="tabular">{n(r.now)} / {n(r.target)}</span></div>
                <Progress value={Math.min(100, (r.now / r.target) * 100)} className="mt-1" />
                <div className="text-[11px] text-ink-3 mt-0.5">Pace (last 28 days): {r.pace} · {eta(r.days)}</div>
              </div>))}</div>
          </Card>
          <Notice tone="warn">YouTube changes the program on 1 Feb 2027 (accept the new terms in Studio by 31 Jan 2027). Reported new bar for new applicants: {n(d.reported2027.watchHours)} watch hours or {n(d.reported2027.shortsViews90)} Shorts views in 90 days ({d.reported2027.source}). Reaching 4,000 hours before then needs about {d.neededPerDay.watchHoursByFeb2027} h/day.</Notice>
          <Notice tone="info">Approval also needs a channel review: YouTube refuses &ldquo;image slideshows, templated storylines&rdquo; and AI content &ldquo;made with generic or unoriginal templates&rdquo;. Quality Control flags slideshow-like videos before approval.</Notice>
        </div>;
      }}</Async>
    </Page>
  );
}
