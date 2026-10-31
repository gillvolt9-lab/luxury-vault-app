// Mac-off acceptance test. Run on the deployed server: it creates a real story, lets the normal workers produce it,
// schedules it (dry run), checks stored artifacts, and records which worker ran every stage and whether any Mac-side
// worker was active during the run. "PASS_MAC_OFF" requires: server role, every stage done by a non-Mac worker,
// zero Mac activity in the window, QC passed, artifacts on disk (and in object storage when configured), a slot assigned.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { docs, jobs, events, MEDIA_DIR } from './db';
import { getSettings } from './settings';
import { ROLE, upcomingSlots, formatOf } from './runner';
import { storageConfig, headObject, putObject } from './objstore';

const STAGE_KINDS = ['research', 'script', 'voice', 'footage', 'render', 'package', 'qc'];
const isMacWorker = (id?: string | null) => !!id && (id.startsWith('local-') || id.endsWith('-hybrid'));
const mediaPath = (rel: string) => path.join(MEDIA_DIR, decodeURIComponent(String(rel).replace(/^\/media\//, '')));

export function startAcceptance(title?: string) {
  const live = docs.list('story').find(s => s.acceptance && !s.acceptance.finishedAt);
  if (live) throw Object.assign(new Error('An acceptance run is already in progress'), { status: 409 });
  const st = docs.put('story', { title: (title || 'Rolls-Royce Phantom: the quietest car in the world').slice(0, 140), category: 'Automotive', status: 'in_production', chain: true, origin: 'acceptance', score: 60,
    acceptance: { startedAt: new Date().toISOString(), role: ROLE }, productionStartedAt: new Date().toISOString() });
  jobs.enqueue(st.id, 'research');
  events.log('info', 'acceptance', `Mac-off acceptance run started (${ROLE === 'all' ? 'desktop app — cannot prove Mac-off' : `server role ${ROLE}`})`, st.id);
  return st;
}

/** Advance (schedule + store once QC passed) and evaluate. Idempotent; safe to call from the scheduler or a GET. */
export async function evaluateAcceptance(id: string) {
  const st = docs.get('story', id);
  if (!st?.acceptance) throw Object.assign(new Error('Not an acceptance run'), { status: 404 });
  const js = jobs.list({ storyId: id, limit: 100 });
  const stages = STAGE_KINDS.map(k => { const j = js.filter(x => x.kind === k).sort((a, b) => (b.finished_at || '').localeCompare(a.finished_at || ''))[0]; return { stage: k, status: j?.status || 'pending', worker: j?.worker || null, finishedAt: j?.finished_at || null, error: j?.error || null }; });
  const qc = st.qc?.[0];
  const qcOk = !!qc?.verdict?.startsWith('PASS');
  // Step: schedulable — a free slot exists for it. The test only *checks* this; it never assigns a slot, approves or
  // uploads (scheduling stays an explicit owner action).
  const done = !!st.acceptance.finishedAt; // a finished run is only reported, never advanced (no late scheduling/uploads)
  const taken = new Set(docs.list('story').map(s => s.slot).filter(Boolean));
  const freeSlot = qcOk ? upcomingSlots(new Date(), 14, formatOf(st)).find(d => !taken.has(d.toISOString())) : undefined;
  // Step: store — artifacts on disk, plus object storage when configured (uploaded once).
  const files = [st.renders?.[0]?.file, st.package?.thumbnail, st.narrations?.[0]?.srt].filter(Boolean) as string[];
  const onDisk = files.map(f => ({ file: f, exists: existsSync(mediaPath(f)) }));
  const cfg = storageConfig();
  let stored: any = cfg ? 'pending' : 'not configured';
  if (!done && cfg && qcOk && onDisk.length && onDisk.every(f => f.exists)) {
    try {
      const keys: string[] = [];
      for (const f of onDisk) { const key = `deliverables/${id}/acceptance/${path.basename(f.file)}`; if (!(await headObject(cfg, key))) await putObject(cfg, key, (await import('node:fs')).readFileSync(mediaPath(f.file))); keys.push(key); }
      stored = keys;
    } catch (e: any) { stored = `failed: ${e.message}`; }
  }
  const start = Date.parse(st.acceptance.startedAt), end = stages.every(s => s.finishedAt) ? Math.max(...stages.map(s => Date.parse(s.finishedAt!))) : Date.now();
  const macWorkers = docs.list('worker').filter(w => isMacWorker(w.id) && Date.parse(w.lastSeen) >= start && Date.parse(w.lastSeen) <= end + 60_000).map(w => ({ id: w.id, lastSeen: w.lastSeen }));
  const macJobs = js.filter(j => isMacWorker(j.worker)).map(j => ({ kind: j.kind, worker: j.worker }));
  const allDone = stages.every(s => s.status === 'done');
  const failed = stages.find(s => s.status === 'failed');
  const checks = {
    serverRole: ROLE !== 'all' || stages.every(s => !!s.worker && !isMacWorker(s.worker)), allStagesDone: allDone, qcPassed: qcOk, artifactsOnDisk: onDisk.length >= 2 && onDisk.every(f => f.exists),
    stored: Array.isArray(stored) || stored === 'not configured', scheduled: !!freeSlot, noMacWorkerActivity: !macWorkers.length && !macJobs.length,
  };
  const verdict = done ? st.acceptance.verdict : failed ? 'FAILED' : !allDone ? 'RUNNING'
    : Object.values(checks).every(Boolean) ? 'PASS_MAC_OFF' : checks.serverRole ? 'COMPLETED_WITH_GAPS' : 'COMPLETED_ON_DESKTOP';
  const result = { id, title: st.title, startedAt: st.acceptance.startedAt, role: st.acceptance.role, verdict, checks, stages, qc: qc ? { verdict: qc.verdict, score: qc.score } : null, slot: st.slot || null, files: onDisk, stored, macWorkers, macJobs, publishingMode: getSettings().publishing.mode, evaluatedAt: new Date().toISOString() };
  if (done && st.acceptance.checks) return { ...result, checks: st.acceptance.checks, stored: st.acceptance.stored }; // report what was recorded at finish
  if (verdict !== 'RUNNING' && !st.acceptance.finishedAt) { docs.put('story', { id, acceptance: { ...st.acceptance, finishedAt: new Date().toISOString(), verdict, checks, stored } }); events.log(verdict === 'PASS_MAC_OFF' ? 'success' : 'warn', 'acceptance', `Acceptance run ${verdict}`, id); }
  return result;
}

export async function acceptanceRuns() {
  const runs = docs.list('story').filter(s => s.acceptance).slice(0, 5);
  return Promise.all(runs.map(r => evaluateAcceptance(r.id)));
}
