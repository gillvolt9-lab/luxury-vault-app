// Channel analytics from the owner's YouTube data (Data API v3 + YouTube Analytics API v2).
// Everything here is measured; anything the APIs do not provide (impressions, CTR) is reported
// as unavailable, never estimated. Snapshots persist so trends survive restarts.
import { docs, kv, events, Doc } from './db';
import { channelReport, channelVideos, youtubeStatus } from './youtube';
import { categorize } from './text';

const DAY = 86400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const MIN_SYNC_GAP_MS = 5 * 60_000; // manual syncs; the background loop syncs every 6 h
export const UNAVAILABLE = {
  impressions: 'Not exposed by the YouTube Analytics API (YouTube Studio only)',
  ctr: 'Not exposed by the YouTube Analytics API (YouTube Studio only)',
};

type SyncRecord = { at: string; ok: boolean; videos?: number; days?: number; error?: string; ms?: number };
export const syncHistory = () => kv.get('analytics_sync_history', [] as SyncRecord[]);

/** Pull channel videos, 365 days of daily channel metrics and lifetime per-video metrics; persist snapshots. */
export async function syncChannel(opts: { force?: boolean } = {}) {
  if (!youtubeStatus().connected) throw Object.assign(new Error('YouTube is not connected'), { status: 400 });
  const last = syncHistory()[0];
  if (!opts.force && last && Date.now() - Date.parse(last.at) < MIN_SYNC_GAP_MS) throw Object.assign(new Error('Synced less than 5 minutes ago'), { status: 429 });
  const t0 = Date.now();
  const rec: SyncRecord = { at: new Date().toISOString(), ok: false };
  try {
    const { channel, videos } = await channelVideos(500);
    const end = iso(Date.now()), start = iso(Date.now() - 365 * DAY);
    const daily = await channelReport({ startDate: start, endDate: end, metrics: 'views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost,likes,comments,shares', dimensions: 'day', sort: 'day' });
    // Lifetime per-video metrics (channel start → today). Analytics caps video-dimension reports at 200 rows per request.
    const perVideo = await channelReport({ startDate: '2005-02-14', endDate: end, metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,likes', dimensions: 'video', sort: '-views', maxResults: 200 });
    const pv = new Map(perVideo.rows.map(r => [r[0], Object.fromEntries(perVideo.columns.map((c: string, i: number) => [c, r[i]]))]));
    const stories = docs.list('story', undefined, { archived: true }).filter(s => s.publication?.videoId);
    for (const v of videos) {
      const a: any = pv.get(v.id) || {};
      const story = stories.find(s => s.publication.videoId === v.id);
      const prev = docs.get('ytvideo', v.id);
      const snap = { at: rec.at, views: v.views, likes: v.likes, comments: v.comments };
      docs.put('ytvideo', { id: v.id, title: v.title, publishedAt: v.publishedAt, privacyStatus: v.privacyStatus, uploadStatus: v.uploadStatus, processingStatus: v.processingStatus, thumbnail: v.thumbnail, durationSec: v.durationSec, storyId: story?.id || null,
        stats: { views: v.views, likes: v.likes, comments: v.comments }, analytics: pv.has(v.id) ? { views: a.views, watchMinutes: a.estimatedMinutesWatched, avgViewDuration: a.averageViewDuration, avgViewPercentage: a.averageViewPercentage, subscribersGained: a.subscribersGained, likes: a.likes } : null,
        history: [...(prev?.history || []), snap].slice(-120), syncedAt: rec.at });
      if (story) docs.put('story', { id: story.id, stats: { ...v, ...(pv.has(v.id) ? { watchMinutes: a.estimatedMinutesWatched, avgViewDuration: a.averageViewDuration, avgViewPercentage: a.averageViewPercentage, subscribersGained: a.subscribersGained } : {}), syncedAt: rec.at }, statsHistory: [...(story.statsHistory || []), { at: rec.at, views: v.views, likes: v.likes }].slice(-60) });
    }
    kv.set('analytics_daily', { at: rec.at, columns: daily.columns, rows: daily.rows });
    kv.set('analytics_channel', { at: rec.at, ...channel });
    Object.assign(rec, { ok: true, videos: videos.length, days: daily.rows.length, ms: Date.now() - t0 });
    events.log('success', 'analytics', `Analytics synced: ${videos.length} videos, ${daily.rows.length} days of channel metrics`);
    return rec;
  } catch (e: any) {
    Object.assign(rec, { error: String(e.message).slice(0, 300), ms: Date.now() - t0 });
    events.log('error', 'analytics', `Analytics sync failed: ${rec.error}`);
    throw e;
  } finally { kv.set('analytics_sync_history', [rec, ...syncHistory()].slice(0, 30)); }
}

const sum = (rows: any[][], i: number) => rows.reduce((a, r) => a + (Number(r[i]) || 0), 0);

/** Period view with comparison to the previous period of equal length, from stored daily rows. */
export function channelSummary(days = 28) {
  const d = kv.get('analytics_daily', null as any);
  const vids = docs.list('ytvideo');
  const hist = syncHistory();
  const base = { lastSync: hist.find(h => h.ok)?.at || null, lastAttempt: hist[0] || null, history: hist.slice(0, 10), unavailable: UNAVAILABLE, dataDelayNote: 'YouTube Analytics data is typically 1–3 days behind; the last days of a period may be incomplete.' };
  if (!d) return { ...base, synced: false };
  const col = (n: string) => d.columns.indexOf(n);
  const cutoff = iso(Date.now() - days * DAY), prevCut = iso(Date.now() - 2 * days * DAY);
  // Period = the last N full days (today is excluded by YouTube's data delay); previous = the N days before that.
  const cur = d.rows.filter((r: any[]) => r[0] >= cutoff), prev = d.rows.filter((r: any[]) => r[0] >= prevCut && r[0] < cutoff);
  const metric = (name: string) => ({ value: sum(cur, col(name)), previous: prev.length ? sum(prev, col(name)) : null });
  const wavg = (rows: any[][]) => { const v = sum(rows, col('views')); return v ? rows.reduce((a, r) => a + r[col('averageViewDuration')] * r[col('views')], 0) / v : null; };
  return {
    ...base, synced: true, days, channel: kv.get('analytics_channel', null as any),
    totals: { views: metric('views'), watchMinutes: metric('estimatedMinutesWatched'), subscribersGained: metric('subscribersGained'), subscribersLost: metric('subscribersLost'), likes: metric('likes'), comments: metric('comments'), shares: metric('shares'),
      avgViewDuration: { value: wavg(cur), previous: prev.length ? wavg(prev) : null } },
    series: cur.map((r: any[]) => ({ day: r[0], views: r[col('views')], watchMinutes: r[col('estimatedMinutesWatched')], subscribers: r[col('subscribersGained')] - r[col('subscribersLost')] })),
    videos: vids.map(v => ({ id: v.id, title: v.title, publishedAt: v.publishedAt, privacy: v.privacyStatus, thumbnail: v.thumbnail, storyId: v.storyId, views: v.stats.views, likes: v.stats.likes, comments: v.stats.comments,
      durationSec: v.durationSec ?? null, watchMinutes: v.analytics?.watchMinutes ?? null, avgViewDuration: v.analytics?.avgViewDuration ?? null, avgViewPercentage: v.analytics?.avgViewPercentage ?? null, subscribersGained: v.analytics?.subscribersGained ?? null,
      trend: (v.history || []).map((h: any) => h.views) })).sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || '')),
  };
}

/** Audience retention curve for one owned video (elapsedVideoTimeRatio buckets). */
export async function retention(videoId: string) {
  if (!/^[\w-]{6,20}$/.test(videoId)) throw Object.assign(new Error('Invalid video id'), { status: 400 });
  const r = await channelReport({ startDate: '2005-02-14', endDate: iso(Date.now()), metrics: 'audienceWatchRatio,relativeRetentionPerformance', dimensions: 'elapsedVideoTimeRatio', filters: `video==${videoId}` });
  return { videoId, points: r.rows.map(x => ({ at: x[0], watchRatio: x[1], relative: x[2] })), note: r.rows.length ? null : 'YouTube returned no retention data for this video (common for low-view videos).' };
}

// ---------------------------------------------------------------- closed-loop insights
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : 0; };
const lengthBucket = (sec: number | null) => sec == null ? 'unknown' : sec < 30 ? '<30 s' : sec < 45 ? '30–45 s' : '45–60 s';

/** Group measured results by creative attributes. Groups under 3 videos are reported as insufficient evidence. */
export function insights() {
  const vids = docs.list('ytvideo').filter(v => v.privacyStatus === 'public');
  const stories = new Map(docs.list('story', undefined, { archived: true }).map(s => [s.id, s]));
  const attrs = (v: Doc) => {
    const s = v.storyId ? stories.get(v.storyId) : null;
    const sc = s?.scripts?.find((x: any) => x.version === s.scriptVersion);
    return {
      topic: s?.category || categorize(v.title),
      hook: sc ? (/\?/.test(sc.hook || '') ? 'question hook' : 'statement hook') : null,
      length: lengthBucket(v.durationSec ?? s?.renders?.[0]?.duration ?? null),
      transitions: s?.renders?.[0]?.transitionStyle || null,
      sound: s?.renders?.[0]?.sound?.intensity || null,
      weekday: v.publishedAt ? new Date(v.publishedAt).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/New_York' }) : null,
    };
  };
  const rows = vids.map(v => ({ v, a: attrs(v) }));
  const overall = median(rows.map(r => r.v.stats.views));
  const groups = (['topic', 'hook', 'length', 'transitions', 'sound', 'weekday'] as const).map(dim => {
    const m = new Map<string, number[]>();
    for (const r of rows) { const k = r.a[dim]; if (k) (m.get(k) || m.set(k, []).get(k)!).push(r.v.stats.views); }
    return { dimension: dim, groups: [...m.entries()].map(([k, xs]) => ({ key: k, videos: xs.length, medianViews: median(xs), vsChannel: overall ? +(median(xs) / overall).toFixed(2) : null, evidence: xs.length >= 5 ? 'moderate' : xs.length >= 3 ? 'weak' : 'insufficient' })).sort((a, b) => b.medianViews - a.medianViews), tracked: [...m.values()].reduce((a, x) => a + x.length, 0) };
  });
  const findings = groups.flatMap(g => {
    const ok = g.groups.filter(x => x.evidence !== 'insufficient');
    if (ok.length < 2) return [];
    const [top, bottom] = [ok[0], ok[ok.length - 1]];
    if (top.medianViews < bottom.medianViews * 1.3) return [];
    return [{ dimension: g.dimension, text: `${top.key} videos have a median of ${top.medianViews} views vs ${bottom.medianViews} for ${bottom.key}`, evidence: `${top.videos} vs ${bottom.videos} public videos (${top.evidence === 'moderate' && bottom.evidence === 'moderate' ? 'moderate' : 'weak'} evidence)`, caution: 'Correlation only — topic, timing and the algorithm vary together. Test it with an experiment before treating it as a rule.', suggestedExperiment: `Make the next 3 videos ${top.key} and compare against 3 ${bottom.key} videos over 14 days.` }];
  });
  return { publicVideos: vids.length, medianViews: overall, groups, findings, note: 'Older channel videos made outside Luxury Vault have no recorded hook, transition or sound attributes; only their topic (from the title), length and publish day are known.' };
}

// ---------------------------------------------------------------- experiment ledger
export type Experiment = { id?: string; hypothesis: string; change: string; metric: 'views' | 'avgViewPercentage' | 'watchMinutes'; variantVideos: string[]; controlVideos: string[]; evaluateAfterDays: number; status?: 'open' | 'concluded'; observed?: any; conclusion?: string };
const METRICS = ['views', 'avgViewPercentage', 'watchMinutes'];

export function validateExperiment(e: any): Experiment {
  const hypothesis = String(e.hypothesis || '').trim(), change = String(e.change || '').trim();
  if (hypothesis.length < 8 || change.length < 3) throw Object.assign(new Error('Describe the hypothesis and the change being tested'), { status: 400 });
  if (!METRICS.includes(e.metric)) throw Object.assign(new Error('Metric must be views, avgViewPercentage or watchMinutes'), { status: 400 });
  const ids = (x: any) => (Array.isArray(x) ? x : []).map(String).filter(id => /^[\w-]{6,20}$/.test(id)).slice(0, 30);
  const days = Number(e.evaluateAfterDays ?? 14);
  if (!Number.isInteger(days) || days < 1 || days > 180) throw Object.assign(new Error('Evaluation period must be 1–180 days'), { status: 400 });
  return { hypothesis, change, metric: e.metric, variantVideos: ids(e.variantVideos), controlVideos: ids(e.controlVideos), evaluateAfterDays: days };
}

/** Compare variant vs control on the chosen measured metric. Says "inconclusive" unless both arms have ≥3 videos and a clear gap. */
export function evaluateExperiment(x: Doc) {
  const get = (id: string) => { const v = docs.get('ytvideo', id); if (!v) return null; return x.metric === 'views' ? v.stats.views : x.metric === 'avgViewPercentage' ? v.analytics?.avgViewPercentage ?? null : v.analytics?.watchMinutes ?? null; };
  const arm = (ids: string[]) => { const vals = ids.map(get).filter((n): n is number => n != null); return { videos: ids.length, measured: vals.length, median: vals.length ? median(vals) : null }; };
  const variant = arm(x.variantVideos), control = arm(x.controlVideos);
  const due = Date.parse(x.createdAt) + x.evaluateAfterDays * DAY <= Date.now();
  let verdict = 'inconclusive', reason = '';
  if (!due) reason = `Evaluation period ends ${iso(Date.parse(x.createdAt) + x.evaluateAfterDays * DAY)}`;
  else if (variant.measured < 3 || control.measured < 3) reason = 'Needs at least 3 measured videos in each arm';
  else if (variant.median! >= control.median! * 1.25) { verdict = 'variant ahead'; reason = `Variant median ${variant.median} vs control ${control.median}`; }
  else if (control.median! >= variant.median! * 1.25) { verdict = 'control ahead'; reason = `Control median ${control.median} vs variant ${variant.median}`; }
  else reason = `Difference under 25% (${variant.median} vs ${control.median}) — no meaningful effect observed`;
  return { at: new Date().toISOString(), due, variant, control, verdict, reason, caution: 'Small samples; treat a result as a direction to test again, not a proven rule.' };
}
