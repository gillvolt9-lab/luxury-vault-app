// Batch planning: pick N distinct concepts from the idea inbox. Novelty against recent production,
// category spread, and (optionally) measured YouTube demand. Measured numbers and estimates are kept
// apart in the output; nothing here predicts or promises views.
import { docs, Doc } from './db';
import { jaccard } from './text';
import { youtubeDemand } from './sources';

export const HOOK_STYLES = ['question', 'striking verified figure', 'contrast', 'reveal', 'micro-story'] as const;
const PRODUCED = new Set(['in_production', 'awaiting_approval', 'approved', 'scheduled', 'uploaded', 'published', 'blocked']);
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : 0; };

/** Category factor from OUR measured views (only when ≥3 videos in that category have stats). */
export function categoryPerformance(all: Doc[]) {
  const withViews = all.filter(s => s.stats?.views != null);
  const overall = median(withViews.map(s => s.stats.views)) || 0;
  const out: Record<string, { videos: number; medianViews: number; factor: number }> = {};
  for (const cat of new Set(withViews.map(s => s.category))) {
    const v = withViews.filter(s => s.category === cat).map(s => s.stats.views);
    if (v.length >= 3 && overall > 0) out[cat] = { videos: v.length, medianViews: median(v), factor: +(median(v) / overall).toFixed(2) };
  }
  return out;
}

export async function planBatch(opts: { count?: number; useYoutube?: boolean } = {}) {
  const count = Math.min(10, Math.max(1, opts.count ?? 5));
  const all = docs.list('story', undefined, { archived: true });
  const ideas = all.filter(s => s.status === 'idea' && !s.rejected);
  const recent = all.filter(s => PRODUCED.has(s.status)).slice(0, 30);
  const perf = categoryPerformance(all);
  const scored = ideas.map(s => {
    const overlap = Math.max(0, ...recent.map(r => jaccard(s.title, r.title)));
    const novelty = +(1 - overlap).toFixed(2);
    const factor = perf[s.category]?.factor ?? 1;
    return { s, novelty, factor, total: (s.score || 50) * 0.6 + novelty * 30 + (factor - 1) * 10 };
  }).sort((a, b) => b.total - a.total);

  // Greedy pick: distinct categories first, never two near-duplicate titles.
  const picks: typeof scored = [];
  for (const pass of [0, 1]) for (const c of scored) {
    if (picks.length >= count) break;
    if (picks.includes(c) || c.novelty < 0.5) continue;
    if (picks.some(p => jaccard(p.s.title, c.s.title) >= 0.3)) continue;
    if (pass === 0 && picks.some(p => p.s.category === c.s.category)) continue;
    picks.push(c);
  }

  const concepts = [];
  for (const [k, c] of picks.entries()) {
    let demand: any = c.s.ytDemand ? { ...c.s.ytDemand, videos: undefined } : { measured: false, reason: 'Not checked (enable YouTube demand check)' };
    if (opts.useYoutube && !c.s.ytDemand) {
      try {
        const q = c.s.title.split(/\s+/).slice(0, 7).join(' ');
        const d = await youtubeDemand(q);
        if (d.measured) docs.put('story', { id: c.s.id, ytDemand: d });
        demand = { ...d, videos: undefined };
      } catch (e: any) { demand = { measured: false, reason: e.message }; }
    }
    const why = [
      `Idea score ${Math.round(c.s.score || 0)} (recency, category balance, evergreen value — estimated)`,
      `Novelty ${Math.round(c.novelty * 100)}% vs the last ${recent.length} produced videos`,
      perf[c.s.category] ? `Measured: our ${c.s.category} videos get a median ${perf[c.s.category].medianViews} views (${perf[c.s.category].factor}× channel median)` : `No measured channel data for ${c.s.category} yet (needs 3+ published videos)`,
      demand.measured ? `Measured: comparable Shorts from the last 90 days have median ${demand.medianViews} views (${demand.medianViewsPerDay}/day) across ${demand.distinctChannels} channels` : `YouTube demand: ${demand.reason}`,
    ];
    concepts.push({ storyId: c.s.id, title: c.s.title, category: c.s.category, hookStyle: HOOK_STYLES[k % HOOK_STYLES.length], novelty: c.novelty, score: Math.round(c.total), demand, why });
  }
  return {
    at: new Date().toISOString(), requested: count, concepts,
    basis: { ideasConsidered: ideas.length, recentCompared: recent.length, measuredCategories: perf },
    note: 'Ranking uses measured data where available and labelled estimates otherwise. It cannot guarantee views; publish consistently and compare measured results.',
  };
}
