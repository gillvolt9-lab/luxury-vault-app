// "Plan 7 days": fill every free publishing slot in the next 7 days with the best ideas and start their production.
// Auto-recovery: a story blocked during production is retried once from the stage that blocked it; if it blocks again
// it is archived and the next best idea takes its slot. Publishing itself (uploads, approval) is never touched here.
import { docs, jobs, events, Doc } from './db';
import { getSettings } from './settings';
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

export function planWeek(now = new Date()) {
  const end = now.getTime() + 7 * 864e5;
  const taken = new Set(docs.list('story').filter(s => s.slot && LIVE.concat('dry_run', 'published').includes(s.status)).map(s => s.slot));
  const planId = `week-${now.toISOString().slice(0, 10)}`;
  let slots: string[] = [], started = 0, missing = 0, longform = 0;
  // Shorts slots take Shorts ideas, long-form slots take long-form ideas; an empty long-form slot never triggers discovery.
  for (const format of ['short', 'longform'] as Format[]) {
    const mine = upcomingSlots(now, 8, format).filter(d => d.getTime() <= end).map(d => d.toISOString());
    const free = mine.filter(s => !taken.has(s));
    const ideas = nextIdeas(free.length, new Set(), format);
    free.forEach((slot, i) => { if (ideas[i]) startProduction(ideas[i], slot, planId); });
    const n = Math.min(free.length, ideas.length);
    slots = slots.concat(mine); started += n;
    if (format === 'short') missing = free.length - n; else longform = n;
  }
  const filled = slots.filter(s => taken.has(s)).length;
  if (missing) jobs.enqueue('_system', 'discover');
  events.log(missing ? 'warn' : 'success', 'runner', `Week plan ${planId}: ${slots.length} slots in the next 7 days — ${filled} already filled, ${started} new production(s) started${longform ? ` (${longform} long-form)` : ''}${missing ? `, ${missing} still empty (not enough ideas; discovery queued)` : ''}`);
  return { planId, slots: slots.length, alreadyFilled: filled, started, longform, stillEmpty: missing, perDay: getSettings().runner.slots.length };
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
      const stage = STAGES.includes(st.blockedStage) && st.blockedStage !== 'publish' ? st.blockedStage : st.qc?.length ? 'footage' : nextStage(st) || 'footage';
      invalidateFrom(st, stage === 'script' ? 'voice' : stage);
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
