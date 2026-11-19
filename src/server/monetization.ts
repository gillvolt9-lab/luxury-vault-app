// Monetization tracker: progress toward the YouTube Partner Program from YouTube's own numbers, and the pace needed.
// Thresholds per https://support.google.com/youtube/answer/72851 (checked 19 Nov 2026). Feb 2027 figures are reported by
// Tubefilter, not yet on Google's page — shown as reported, never as fact.
import { kv } from './db';
import { channelReport, youtubeStatus } from './youtube';

export const YPP = { subscribers: 1000, watchHours: 4000, shortsViews90: 10_000_000 };
export const YPP_2027_REPORTED = { from: '2027-02-01', watchHours: 8000, shortsViews90: 20_000_000, source: 'Tubefilter, 10 Aug 2026 (Google: terms change 1 Feb 2027, accept by 31 Jan 2027)' };

const day = (d: number) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
const sum = (rows: any[][], col: number) => rows.reduce((a, r) => a + (+r[col] || 0), 0);

/** Days to reach `target` from `now` at `perDay`; null when the pace is zero. */
export const daysTo = (now: number, target: number, perDay: number) => now >= target ? 0 : perDay > 0 ? Math.ceil((target - now) / perDay) : null;

export async function monetization(force = false) {
  const cached = kv.get('monetization_cache', null as any);
  if (!force && cached && Date.now() - Date.parse(cached.at) < 30 * 60_000) return cached;
  try { return await measure(); }
  // A YouTube Analytics outage shows the last real reading, marked stale — never invented numbers.
  catch (e: any) { if (cached) return { ...cached, stale: true, staleReason: e.message }; throw e; }
}

async function measure() {
  if (!youtubeStatus().connected) throw new Error('Connect YouTube to track monetization');
  const today = day(0);
  // Long-form watch hours (12 months) and Shorts views (90 days) split by content type, as YouTube counts them.
  const y = await channelReport({ startDate: day(365), endDate: today, metrics: 'views,estimatedMinutesWatched', dimensions: 'creatorContentType' });
  const q = await channelReport({ startDate: day(90), endDate: today, metrics: 'views', dimensions: 'creatorContentType' });
  const pace = await channelReport({ startDate: day(28), endDate: today, metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost', dimensions: 'creatorContentType' });
  const subs = await channelReport({ startDate: day(3650), endDate: today, metrics: 'subscribersGained,subscribersLost' });
  const row = (r: any, type: string) => r.rows.find((x: any[]) => x[0] === type) || [];
  const watchHours = Math.round((+row(y, 'videoOnDemand')[2] || 0) / 60 + (+row(y, 'liveStream')[2] || 0) / 60);
  const shortsViews90 = +row(q, 'shorts')[1] || 0;
  const subscribers = Math.max(0, (+subs.rows[0]?.[0] || 0) - (+subs.rows[0]?.[1] || 0));
  const per = { subsPerDay: (sum(pace.rows, 3) - sum(pace.rows, 4)) / 28, watchHoursPerDay: (+row(pace, 'videoOnDemand')[2] || 0) / 60 / 28, shortsViewsPerDay: (+row(pace, 'shorts')[1] || 0) / 28 };
  const out = {
    at: new Date().toISOString(),
    now: { subscribers, watchHours, shortsViews90 },
    pace: { subsPerDay: +per.subsPerDay.toFixed(2), watchHoursPerDay: +per.watchHoursPerDay.toFixed(2), shortsViewsPerDay: Math.round(per.shortsViewsPerDay) },
    thresholds: YPP, reported2027: YPP_2027_REPORTED,
    // At the current 28-day pace. Shorts views are a rolling 90-day window, so the pace must itself reach target/90 per day.
    daysAtCurrentPace: { subscribers: daysTo(subscribers, YPP.subscribers, per.subsPerDay), watchHours: daysTo(watchHours, YPP.watchHours, per.watchHoursPerDay), shortsViews: per.shortsViewsPerDay * 90 >= YPP.shortsViews90 ? 90 : null },
    neededPerDay: { shortsViews: Math.round(YPP.shortsViews90 / 90), watchHoursByFeb2027: +((YPP.watchHours - watchHours) / Math.max(1, (Date.parse(YPP_2027_REPORTED.from) - Date.now()) / 864e5)).toFixed(1) },
  };
  kv.set('monetization_cache', out);
  return out;
}
