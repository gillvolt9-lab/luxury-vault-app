// Self-diagnosis: finds operational problems from live evidence (jobs, stories, files, provider state) and says what to do.
// Read-only: it never retries, deletes or changes anything — recovery stays an explicit action.
import { existsSync } from 'node:fs';
import { docs, jobs, Job } from './db';
import { getSettings } from './settings';
import { admissible, renderCapReached, classOf, history, memory, disk, policy } from './resources';
import { providerOverview } from './llm';
import { youtubeStatus } from './youtube';
import { mediaPath } from './pipeline';

export type Finding = { id: string; severity: 'critical' | 'warning' | 'info'; area: string; title: string; detail: string; fix: string; href?: string; storyId?: string };

const STALL_MIN = 15, OVERRUN_X = 3, OVERRUN_FLOOR_MIN = 10, CLUSTER_MIN = 3;
const mins = (iso: string, now: number) => (now - Date.parse(iso)) / 60_000;
/** Same failure, different story/number: strip ids, numbers and paths so repeats group together. */
export const errorKey = (e: string) => e.replace(/\/[^\s'"]+/g, '<path>').replace(/0x[0-9a-f]+/gi, '').replace(/\d+(\.\d+)?/g, '#').replace(/[“"][^”"]*[”"]/g, '"…"').slice(0, 80).trim();

/** Why can't queued work start? The gate's own reasons, plus runner-level causes. */
function stalledQueue(now: number, queued: Job[], running: Job[]): Finding[] {
  const s = getSettings(), out: Finding[] = [];
  if (s.cloud.workersPaused) return queued.length ? [{ id: 'workers_paused', severity: 'warning', area: 'Queue', title: 'Workers are paused', detail: `${queued.length} job(s) wait while workers are paused.`, fix: 'Resume workers in Cloud & Local Workers.', href: '/workers' }] : [];
  const gate = admissible(running, memory(), disk(), policy());
  if (renderCapReached()) gate.held.render = `the daily render cap of ${s.cloud.maxRendersPerDay} is reached (resets 00:00 UTC)`;
  const byClass = new Map<string, Job[]>();
  for (const j of queued) if (mins(j.created_at, now) > STALL_MIN && !(j.not_before && Date.parse(j.not_before) > now)) byClass.set(classOf(j.kind), [...(byClass.get(classOf(j.kind)) || []), j]);
  for (const [c, js] of byClass) {
    const why = gate.held[c];
    if (!why) continue; // admissible: it will start on the next worker tick
    const oldest = Math.round(Math.max(...js.map(j => mins(j.created_at, now))));
    out.push({ id: `stall_${c}`, severity: oldest > 120 ? 'critical' : 'warning', area: 'Queue', title: `${js.length} ${c} job(s) waiting ${oldest} min`, detail: `They cannot start because ${why}.`,
      fix: /cap/.test(why) ? 'Raise the daily render cap in Cloud & Local Workers, or wait for the reset.' : /memory/.test(why) ? 'Close memory-heavy apps or lower the limits in the Resource Manager.' : /disk/.test(why) ? 'Free disk space or run retention.' : 'Raise the limit in the Resource Manager.',
      href: /cap/.test(why) ? '/workers' : '/resources' });
  }
  return out;
}

/** Running far beyond what this kind of job has ever needed: likely hung. */
function overruns(now: number, running: Job[]): Finding[] {
  const h = history();
  return running.flatMap(j => {
    const p90 = h[j.kind]?.p90Sec, el = mins((j as any).started_at || j.created_at, now);
    if (!p90 || el < Math.max(OVERRUN_FLOOR_MIN, (p90 * OVERRUN_X) / 60)) return [];
    return [{ id: `overrun_${j.id}`, severity: 'warning' as const, area: 'Jobs', title: `${j.kind} running ${Math.round(el)} min`, detail: `Usually finishes within ${Math.round(p90 / 60)} min (slow case). Last progress ${j.progress}%${j.detail ? ` — ${j.detail}` : ''}.`, fix: 'Open the Resource Manager; cancel and retry it if progress has stopped.', href: '/resources', storyId: j.story_id }];
  });
}

/** The same error repeating across stories points at a system problem, not a story problem. */
function failureClusters(now: number): Finding[] {
  const recent = jobs.list({ status: 'failed', limit: 300 }).filter(j => mins((j as any).finished_at || j.created_at, now) < 24 * 60 && j.error);
  const groups = new Map<string, Job[]>();
  for (const j of recent) { const k = `${j.kind}|${errorKey(j.error!)}`; groups.set(k, [...(groups.get(k) || []), j]); }
  return [...groups.entries()].filter(([, js]) => js.length >= CLUSTER_MIN).map(([k, js]) => ({
    id: `cluster_${k}`, severity: 'critical' as const, area: 'Jobs', title: `${js[0].kind} failed ${js.length}× in 24 h with the same error`,
    detail: js[0].error!.slice(0, 240), fix: 'Fix the shared cause first, then retry the blocked stories from the Runner.', href: '/runner',
  }));
}

function providers(): Finding[] {
  return (providerOverview() as any[]).filter(p => p.enabled && p.cooldown).map(p => ({
    id: `provider_${p.id}`, severity: 'warning' as const, area: 'AI providers', title: `${p.name} is cooling down`, detail: p.cooldown.reason, fix: 'Requests go to the next provider in the chain meanwhile; check the key or quota if it repeats.', href: '/settings',
  }));
}

function publishing(): Finding[] {
  const out: Finding[] = [];
  const yt = youtubeStatus();
  if (yt.needsReauth) out.push({ id: 'youtube_reauth', severity: 'critical', area: 'Publishing', title: 'YouTube authorization expired', detail: yt.reauthReason || 'The channel token was refused.', fix: 'Reconnect the channel in Cloud & Local Workers → Integrations.', href: '/workers' });
  for (const st of docs.list('story').filter(x => x.status === 'blocked' && x.blockedStage === 'publish'))
    out.push({ id: `publish_${st.id}`, severity: 'critical', area: 'Publishing', title: `Publication blocked: ${st.title}`, detail: st.blockedReason || 'Unknown reason', fix: 'Resolve the cause, then unblock the story.', href: `/story?story=${st.id}`, storyId: st.id });
  return out;
}

/** Uploads YouTube never finished: the app's own stuck/failed uploads, and channel videos left at 0:00 by an abandoned
 *  upload session (they stay "processing" forever; only deleting them in Studio removes them). */
function youtubeProcessing(now: number): Finding[] {
  const out: Finding[] = docs.list('story').filter(s => s.publication?.videoId && ['stuck', 'failed', 'rejected', 'deleted'].includes(s.publication.processing)).map(s => ({
    id: `yt_${s.id}`, severity: 'critical' as const, area: 'Publishing', title: `YouTube ${s.publication.processing === 'stuck' ? 'never finished processing' : s.publication.processing}: ${s.title}`, detail: `${s.publication.problem || ''} (video ${s.publication.videoId})`,
    fix: 'Delete the video in YouTube Studio, then use "Retry upload" on the story — it re-sends the same approved render.', href: `/story?story=${s.id}`, storyId: s.id,
  }));
  const orphans = docs.list('ytvideo').filter(v => v.uploadStatus === 'uploaded' && (v.durationSec === 0 || v.durationSec == null) && now - Date.parse(v.publishedAt || v.createdAt) > 2 * 3600_000);
  if (orphans.length) out.push({ id: 'yt_orphans', severity: 'warning', area: 'Publishing', title: `${orphans.length} video(s) stuck "processing" on the channel at 0:00`,
    detail: orphans.slice(0, 5).map(v => `${v.title} (${v.id})`).join(' · '), fix: 'These are abandoned partial uploads — YouTube never received the whole file. Delete them in YouTube Studio; the app no longer leaves them behind (uploads now resume in the same session).' });
  return out;
}

/** Stories that are about to be reviewed or published must still have their media on disk. */
function missingMedia(): Finding[] {
  return docs.list('story').filter(x => ['awaiting_approval', 'approved', 'scheduled'].includes(x.status)).flatMap(st => {
    const files = [st.renders?.[0]?.file, st.narrations?.[0]?.file].filter(Boolean) as string[];
    const gone = files.filter(f => !existsSync(mediaPath(f)));
    return gone.length ? [{ id: `media_${st.id}`, severity: 'critical' as const, area: 'Assets', title: `Missing media: ${st.title}`, detail: gone.join(', '), fix: 'Restore the files from backup or re-run the render for this story.', href: `/story?story=${st.id}`, storyId: st.id }] : [];
  });
}

export function diagnostics(now = Date.now()) {
  const queued = jobs.list({ status: 'queued', limit: 1000 }), running = jobs.list({ status: 'running', limit: 100 });
  const findings: Finding[] = [];
  const run = (area: string, f: () => Finding[]) => { try { findings.push(...f()); } catch (e: any) { findings.push({ id: `check_${area}`, severity: 'warning', area, title: `${area} check failed`, detail: e.message, fix: 'See the event log.' }); } };
  run('Queue', () => stalledQueue(now, queued, running));
  run('Jobs', () => overruns(now, running));
  run('Failures', () => failureClusters(now));
  run('AI providers', providers);
  run('Publishing', publishing);
  run('Assets', missingMedia);
  run('YouTube', () => youtubeProcessing(now));
  const blocked = docs.list('story').filter(x => x.status === 'blocked' && x.blockedStage !== 'publish');
  if (blocked.length) findings.push({ id: 'blocked_stories', severity: 'info', area: 'Stories', title: `${blocked.length} stor${blocked.length === 1 ? 'y' : 'ies'} blocked`, detail: blocked.slice(0, 5).map(b => `${b.title}: ${b.blockedReason}`).join(' · ').slice(0, 400), fix: 'Open the Runner to unblock or archive them.', href: '/runner' });
  const order = { critical: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { at: new Date(now).toISOString(), ok: !findings.some(f => f.severity !== 'info'), findings };
}

let memo: { at: number; n: number } = { at: 0, n: 0 };
/** Problems needing attention (critical + warning), cached 30 s — the sidebar polls it every 10 s. */
export function problemCount(now = Date.now()) {
  if (now - memo.at > 30_000) memo = { at: now, n: diagnostics(now).findings.filter(f => f.severity !== 'info').length };
  return memo.n;
}
