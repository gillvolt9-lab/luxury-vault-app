// "Plan 7 days": fill every free publishing slot in the next 7 days with the best ideas and start their production.
// Auto-recovery: a story blocked during production is retried once from the stage that blocked it; if it blocks again
// it is archived and the next best idea takes its slot. Publishing itself (uploads, approval) is never touched here.
import { docs, jobs, events, Doc } from './db';
import { getSettings } from './settings';
import { history } from './resources';
import { invalidateFrom, STAGES, nextStage } from './pipeline';
import { upcomingSlots, formatOf, Format } from './runner';

const LIVE = ['in_production', 'awaiting_approval', 'approved', 'scheduled', 'blocked'];

/** Ideas ranked best-first, skipping ones whose title repeats a story already in the plan. */
function nextIdeas(n: number, exclude = new Set<string>(), format: Format = 'short') {
  const norm = (t: string) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const usedTitles = new Set(docs.list('story').filter(s => LIVE.includes(s.status)).map(s => norm(s.title)));
  const out: Doc[] = [];
  for (const s of docs.list('story').filter(x => x.status === 'idea' && !x.rejected && !exclude.has(x.id) && formatOf(x) === format)
    .sort((a, b) => (b.pinned ? 1000 : 0) + (b.score || 0) - ((a.pinned ? 1000 : 0) + (a.score || 0)))) {
    if (out.length >= n) break;
    if (usedTitles.has(norm(s.title))) continue;
    usedTitles.add(norm(s.title)); out.push(s);
  }
  return out;
}

function startProduction(story: Doc, slot: string, planId: string) {
  docs.put('story', { id: story.id, status: 'in_production', slot, chain: true, rejected: false, weekPlan: planId, productionStartedAt: new Date().toISOString() });
  jobs.enqueue(story.id, 'research', { maxAttempts: getSettings().runner.maxAttempts });
  events.log('info', 'runner', `Week plan: production started for slot ${slot}`, story.id);
}

const PLAN_DAYS = [7, 14, 21, 30];
const PRODUCTION_KINDS = ['research', 'script', 'voice', 'footage', 'render', 'qc', 'package'];
const norm = (t: string) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const words = (t: string) => new Set(norm(t).split(' ').filter(w => w.length > 3));

/** A content calendar for the next `days` days, built from real slots, ideas and production history. Read-only:
 *  nothing is started, scheduled or published. Plan Week, 2 Weeks, 3 Weeks and Month all use this. */
export function proposePlan(days: number, now = new Date(), exclude: string[] = []) {
  if (!PLAN_DAYS.includes(days)) throw new Error(`days must be one of ${PLAN_DAYS.join(', ')}`);
  const s = getSettings(), end = now.getTime() + days * 864e5, prepMs = s.runner.prepHours * 36e5;
  const live = docs.list('story').filter(x => x.slot && LIVE.concat('dry_run', 'published').includes(x.status));
  const taken = new Map(live.map(x => [x.slot, x]));
  // Effort from real job history (median minutes per stage); stages with no history are left out, not guessed.
  const h = history();
  const effortMin = Math.round(PRODUCTION_KINDS.reduce((a, k) => a + (h[k]?.medianSec || 0), 0) / 60);
  const ideaPool = docs.list('story').filter(x => x.status === 'idea' && !x.rejected);
  const items: any[] = [];
  const used = new Set(exclude);
  for (const format of ['short', 'longform'] as Format[]) {
    const slots = upcomingSlots(now, days + 1, format).filter(d => d.getTime() <= end).map(d => d.toISOString());
    const free = slots.filter(x => !taken.has(x));
    const ideas = nextIdeas(free.length, used, format);
    ideas.forEach(i => used.add(i.id));
    for (const x of slots.filter(x => taken.has(x))) { const st = taken.get(x)!; items.push({ slot: x, format, storyId: st.id, title: st.package?.title || st.title, category: st.category, status: 'already scheduled', fixed: true }); }
    free.forEach((slot, k) => {
      const idea = ideas[k];
      const related = idea ? ideaPool.filter(o => o.id !== idea.id && !used.has(o.id) && [...words(o.title)].filter(w => words(idea.title).has(w)).length >= 2).slice(0, 2).map(o => o.title) : [];
      items.push(idea ? {
        slot, format, storyId: idea.id, title: idea.title, category: idea.category, description: idea.angle || idea.source?.title || null,
        videoType: format === 'longform' ? 'Documentary (8–10 min, 16:9)' : 'Short (under 60 s, 9:16)', platform: format === 'longform' ? 'YouTube' : 'YouTube Shorts',
        productionAt: new Date(Date.parse(slot) - prepMs).toISOString(), research: idea.evergreen ? 'Wikipedia + Commons (evergreen subject)' : 'News source + Wikipedia corroboration',
        priority: idea.pinned ? 'pinned' : idea.score >= 70 ? 'high' : idea.score >= 50 ? 'normal' : 'low', score: idea.score, effortMin, status: 'proposed', related,
      } : { slot, format, storyId: null, title: null, status: 'no idea available — discovery will look for more' });
    });
  }
  items.sort((a, b) => Date.parse(a.slot) - Date.parse(b.slot));
  const proposed = items.filter(i => i.status === 'proposed');
  // Capacity: production work vs what the render lane can do in the window (one render at a time unless raised).
  const renderMin = (h.render?.medianSec || 0) / 60, lanes = Math.max(1, (s as any).resources?.maxRenders || 1);
  return { planId: `plan${days}-${now.toISOString().slice(0, 10)}`, days, items,
    summary: { slots: items.length, alreadyScheduled: items.filter(i => i.fixed).length, proposed: proposed.length, empty: items.filter(i => !i.storyId).length, longform: proposed.filter(i => i.format === 'longform').length,
      productionHours: +((proposed.length * effortMin) / 60).toFixed(1), renderHours: +((proposed.length * renderMin) / 60 / lanes).toFixed(1), uploadsPerDayLimit: s.publishing.maxUploadsPerDay, effortFrom: effortMin ? 'median of past jobs' : 'no history yet' } };
}

/** Fill the period: generate topics until every free Shorts and long-form slot has an idea, then propose.
 *  Anything still empty (providers rate-limited, nothing illustratable) is shown and discovery keeps looking. */
export async function planWithTopics(days: number, now = new Date(), exclude: string[] = []) {
  const { topUpIdeas } = await import('./pipeline');
  const first = proposePlan(days, now, exclude);
  for (const format of ['short', 'longform'] as Format[]) {
    const empty = first.items.filter((i: any) => i.format === format && !i.storyId).length;
    if (!empty) continue;
    const ideas = docs.list('story').filter(x => x.status === 'idea' && !x.rejected && formatOf(x) === format).length;
    await topUpIdeas(format, undefined, undefined, ideas + empty, Date.now() + 150_000).catch(e => events.log('warn', 'runner', `Topic generation for the plan: ${e.message}`));
  }
  const plan = proposePlan(days, now, exclude);
  if (plan.summary.empty) jobs.enqueue('_system', 'discover');
  return plan;
}

/** Start production for the approved items. Each is re-checked: still an idea, slot still free. Nothing is published. */
export function applyPlan(planId: string, picks: { storyId: string; slot: string }[]) {
  const taken = new Set(docs.list('story').filter(x => x.slot && LIVE.concat('dry_run', 'published').includes(x.status)).map(x => x.slot));
  let started = 0; const skipped: string[] = [];
  for (const p of picks) {
    const st = docs.get('story', p.storyId);
    if (!st || st.status !== 'idea' || taken.has(p.slot) || Number.isNaN(Date.parse(p.slot))) { skipped.push(p.storyId); continue; }
    startProduction(st, p.slot, planId); taken.add(p.slot); started++;
  }
  events.log('success', 'runner', `Plan ${planId} approved: ${started} production(s) started${skipped.length ? `, ${skipped.length} skipped (no longer free or no longer an idea)` : ''}`);
  return { started, skipped };
}

/** Plan Week: the same planner, applied in one step (unchanged behaviour). */
export function planWeek(now = new Date()) {
  const plan = proposePlan(7, now);
  const picks = plan.items.filter(i => i.status === 'proposed').map(i => ({ storyId: i.storyId, slot: i.slot }));
  const planId = `week-${now.toISOString().slice(0, 10)}`;
  const { started } = applyPlan(planId, picks);
  const missing = plan.items.filter(i => !i.storyId && i.format === 'short').length;
  if (missing) jobs.enqueue('_system', 'discover');
  return { planId, slots: plan.summary.slots, alreadyFilled: plan.summary.alreadyScheduled, started, longform: plan.summary.longform, stillEmpty: missing, perDay: getSettings().runner.slots.length };
}

/** Called by the runner: retry once, then archive and replace. Only production-stage blocks of planned stories. */
export function recoverBlocked() {
  if (getSettings().runner.autoReplaceBlocked === false) return [];
  const actions: string[] = [];
  for (const st of docs.list('story').filter(s => s.status === 'blocked' && s.slot && s.blockedStage !== 'publish' && !s.publication)) {
    if (jobs.list({ storyId: st.id }).some(j => j.status === 'queued' || j.status === 'running')) continue;
    if (!st.autoRetried && !/Can't be illustrated/.test(st.blockedReason || '')) {
      // Re-run the stage that blocked. Without one recorded: a QC block is almost always footage; otherwise the first
      // stage missing its output (re-running footage for a story with no script only burned retries).
      // Narration over the Shorts limit is fixed by a shorter script, not by voicing the same script again.
      const overLong = /over the 60 s Shorts limit/.exec(st.blockedReason || '');
      const stage = overLong ? 'script' : STAGES.includes(st.blockedStage) && st.blockedStage !== 'publish' ? st.blockedStage : st.qc?.length ? 'footage' : nextStage(st) || 'footage';
      if (overLong && st.scripts?.length) docs.put('story', { id: st.id, scripts: st.scripts.map((x: any) => x.version === st.scriptVersion ? { ...x, feedback: `${st.blockedReason}. Rewrite it to about 40 seconds of narration (roughly 85 words) — keep the strongest verified figure in the first line.` } : x) });
      invalidateFrom(docs.get('story', st.id)!, stage === 'script' ? 'voice' : stage);
      docs.put('story', { id: st.id, status: 'in_production', blockedReason: null, autoRetried: { at: new Date().toISOString(), stage, reason: st.blockedReason } });
      jobs.enqueue(st.id, stage, { maxAttempts: getSettings().runner.maxAttempts });
      events.log('warn', 'runner', `Auto-retry: re-running ${stage} after “${st.blockedReason}”`, st.id);
      actions.push(`retry:${st.id}`);
      continue;
    }
    const slot = st.slot;
    docs.put('story', { id: st.id, status: 'archived', slot: null, autoArchived: { at: new Date().toISOString(), reason: st.blockedReason } });
    events.log('warn', 'runner', `Auto-archived after a failed retry: ${st.blockedReason}`, st.id);
    const [next] = nextIdeas(1, new Set([st.id]), formatOf(st));
    if (next) { startProduction(next, slot, st.weekPlan || 'replacement'); events.log('info', 'runner', `Replaced ${st.id} in slot ${slot}`, next.id); actions.push(`replace:${st.id}->${next.id}`); }
    else { jobs.enqueue('_system', 'discover'); actions.push(`archive:${st.id}`); }
  }
  return actions;
}
