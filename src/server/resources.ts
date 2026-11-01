// Production Resource Manager: live machine readings, per-class concurrency limits, an application-level memory budget
// that gates which job kinds may start, and completion estimates from real job history.
// The memory budget is a scheduling rule, not an operating-system limit: it decides what may START, it can't cap a
// process that is already running.
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { jobs, docs, DATA_DIR, MEDIA_DIR, Job } from './db';
import { getSettings } from './settings';

export const CLASSES = { render: ['render'], narration: ['voice'], qc: ['qc'], light: ['discover', 'research', 'script', 'package', 'footage', 'publish'] } as const;
export type JobClass = keyof typeof CLASSES;
export const classOf = (kind: string): JobClass => (Object.entries(CLASSES).find(([, ks]) => (ks as readonly string[]).includes(kind))?.[0] as JobClass) || 'light';
/** Planning estimate of peak memory per running job of each class (GB); refined from measurements over time. */
export const EST_GB: Record<JobClass, number> = { render: 1.6, narration: 1.2, qc: 0.8, light: 0.25 };

const sh = (cmd: string, args: string[]) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 4000 }); } catch { return ''; } };

/** macOS memory: total, "free %" as reported by memory_pressure, and the kernel pressure level (1 normal, 2 warn, 4 critical). */
export function memory() {
  const total = os.totalmem();
  const pct = Number(/free percentage:\s*(\d+)/.exec(sh('memory_pressure', ['-Q']))?.[1]);
  const level = Number(sh('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']).trim()) || null;
  const available = Number.isFinite(pct) ? total * pct / 100 : os.freemem();
  return { totalGb: +(total / 1e9).toFixed(1), availableGb: +(available / 1e9).toFixed(1), freePct: Number.isFinite(pct) ? pct : null, pressure: level === 4 ? 'critical' : level === 2 ? 'warning' : level === 1 ? 'normal' : 'unknown', source: Number.isFinite(pct) ? 'memory_pressure' : 'os.freemem (estimate)' };
}

/** Resident memory of this service plus its child processes (FFmpeg, TTS), and which children are media tools. */
export function processTree() {
  const rows = sh('ps', ['-A', '-o', 'pid=,ppid=,rss=,comm=']).split('\n').map(l => l.trim().split(/\s+/)).filter(r => r.length >= 4).map(([pid, ppid, rss, ...c]) => ({ pid: +pid, ppid: +ppid, rssKb: +rss, comm: c.join(' ') }));
  const mine = new Set([process.pid]); let grew = true;
  while (grew) { grew = false; for (const r of rows) if (!mine.has(r.pid) && mine.has(r.ppid)) { mine.add(r.pid); grew = true; } }
  const tree = rows.filter(r => mine.has(r.pid));
  const media = tree.filter(r => /ffmpeg|ffprobe|python|kokoro|textcards/i.test(r.comm));
  return { serviceGb: +((rows.find(r => r.pid === process.pid)?.rssKb || 0) / 1e6).toFixed(2), treeGb: +(tree.reduce((a, r) => a + r.rssKb, 0) / 1e6).toFixed(2), mediaProcesses: media.map(r => ({ pid: r.pid, name: r.comm.split('/').pop(), gb: +(r.rssKb / 1e6).toFixed(2) })) };
}

let lastCpu = os.cpus().map(c => c.times);
export function cpuPercent() {
  const now = os.cpus().map(c => c.times);
  let busy = 0, all = 0;
  now.forEach((t, i) => { const p = lastCpu[i] || t; const d = (k: keyof typeof t) => t[k] - p[k]; const tot = d('user') + d('nice') + d('sys') + d('idle') + d('irq'); all += tot; busy += tot - d('idle'); });
  lastCpu = now;
  return all > 0 ? Math.round((busy / all) * 100) : null;
}

let mediaUsage = { at: 0, gb: null as number | null };
export function disk() {
  const s = statfsSync(DATA_DIR);
  if (Date.now() - mediaUsage.at > 10 * 60_000) mediaUsage = { at: Date.now(), gb: (() => { const kb = Number(sh('du', ['-sk', MEDIA_DIR]).split(/\s/)[0]); return Number.isFinite(kb) && kb > 0 ? +(kb / 1e6).toFixed(1) : null; })() };
  return { totalGb: +((s.blocks * s.bsize) / 1e9).toFixed(0), freeGb: +((s.bavail * s.bsize) / 1e9).toFixed(1), mediaGb: mediaUsage.gb, mediaMeasuredAt: mediaUsage.at ? new Date(mediaUsage.at).toISOString() : null };
}

export const policy = () => {
  const r: any = getSettings().runner, res: any = (getSettings() as any).resources || {};
  return { maxJobs: Math.max(1, Math.min(15, r.concurrency ?? 5)), maxRenders: res.maxRenders ?? 1, maxNarration: res.maxNarration ?? 1, maxQc: res.maxQc ?? 1, maxLight: res.maxLight ?? 4, ramBudgetGb: res.ramBudgetGb ?? 6, ramReserveGb: res.ramReserveGb ?? 2, minFreeDiskGb: res.minFreeDiskGb ?? 5 };
};

/** Which job kinds may start right now, and why others can't. Pure function of the readings, so it is testable. */
export function admissible(running: { kind: string }[], m: { availableGb: number; pressure: string }, d: { freeGb: number }, p = policy()) {
  const count = (c: JobClass) => running.filter(j => classOf(j.kind) === c).length;
  const committed = running.reduce((a, j) => a + EST_GB[classOf(j.kind)], 0);
  const limit: Record<JobClass, number> = { render: p.maxRenders, narration: p.maxNarration, qc: p.maxQc, light: p.maxLight };
  const allowed: string[] = [], held: Record<string, string> = {};
  for (const c of Object.keys(CLASSES) as JobClass[]) {
    const why = running.length >= p.maxJobs ? `all ${p.maxJobs} job slots in use`
      : count(c) >= limit[c] ? `${c} limit ${limit[c]} reached`
      : m.pressure === 'critical' ? 'macOS memory pressure is critical'
      : m.pressure === 'warning' && c !== 'light' ? 'macOS memory pressure warning — heavy work deferred'
      : committed + EST_GB[c] > p.ramBudgetGb ? `memory budget ${p.ramBudgetGb} GB would be exceeded`
      : m.availableGb - EST_GB[c] < p.ramReserveGb ? `would leave less than ${p.ramReserveGb} GB free for macOS`
      : (c === 'render' || c === 'narration') && d.freeGb < p.minFreeDiskGb ? `disk below ${p.minFreeDiskGb} GB free`
      : null;
    if (why) held[c] = why; else allowed.push(...CLASSES[c]);
  }
  return { allowed, held, committedGb: +committed.toFixed(1) };
}

/** The daily render cap (cloud.maxRendersPerDay) counted over renders started today (UTC). */
export function rendersToday() {
  const today = new Date().toISOString().slice(0, 10);
  return jobs.list({ limit: 500 }).filter(j => j.kind === 'render' && (j.status === 'done' || j.status === 'running') && (j.started_at || '').startsWith(today)).length;
}
export const renderCapReached = () => rendersToday() >= getSettings().cloud.maxRendersPerDay;

/** Median duration per kind from finished jobs (real history), with sample count and a confidence label. */
export function history(limit = 400) {
  const done = jobs.list({ status: 'done', limit }).filter(j => j.started_at && j.finished_at);
  const by: Record<string, number[]> = {};
  for (const j of done) (by[j.kind] ||= []).push((Date.parse(j.finished_at!) - Date.parse(j.started_at!)) / 1000);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => { v.sort((a, b) => a - b); return [k, { medianSec: Math.round(v[Math.floor(v.length / 2)]), p90Sec: Math.round(v[Math.floor(v.length * 0.9)] ?? v.at(-1)!), n: v.length, confidence: v.length >= 10 ? 'high' : v.length >= 3 ? 'medium' : 'low' }]; }));
}

/** Estimates for running and queued work. Unknown kinds (no history) are reported as unknown, never guessed. */
export function eta(running: Job[], queued: Job[], p = policy(), h = history()) {
  const now = Date.now();
  const runningEta = running.map(j => { const s = h[j.kind]; const el = (now - Date.parse((j as any).started_at || j.created_at)) / 1000; return { id: j.id, kind: j.kind, storyId: j.story_id, elapsedSec: Math.round(el), remainingSec: s ? Math.max(0, s.medianSec - el) : null, confidence: s?.confidence || 'none' }; });
  const lanes: Record<JobClass, number> = { render: p.maxRenders, narration: p.maxNarration, qc: p.maxQc, light: p.maxLight };
  const work: Record<JobClass, number> = { render: 0, narration: 0, qc: 0, light: 0 };
  let unknown = 0;
  for (const j of queued) { const s = h[j.kind]; if (s) work[classOf(j.kind)] += s.medianSec; else unknown++; }
  for (const r of runningEta) if (r.remainingSec != null) work[classOf(r.kind)] += r.remainingSec;
  const batchSec = Math.max(0, ...(Object.keys(work) as JobClass[]).map(c => work[c] / Math.max(1, lanes[c])));
  return { running: runningEta, queuedCount: queued.length, batchRemainingSec: Math.round(batchSec), batchDoneAt: new Date(now + batchSec * 1000).toISOString(), unknownKinds: unknown, note: unknown ? `${unknown} queued job(s) have no history yet and are not included` : null };
}

const titleOf = (id: string) => id === '_system' ? 'Discovery' : docs.get('story', id)?.title || id;
const samples: { at: string; cpu: number | null; memAvailGb: number; pressure: string; running: number; queued: number }[] = [];
export function snapshot() {
  const m = memory(), d = disk(), running = jobs.list({ status: 'running', limit: 100 }), queued = jobs.list({ status: 'queued', limit: 1000 });
  const cpu = cpuPercent();
  samples.push({ at: new Date().toISOString(), cpu, memAvailGb: m.availableGb, pressure: m.pressure, running: running.length, queued: queued.length });
  while (samples.length > 360) samples.shift(); // ~1 h at 10 s
  const p = policy(), gate = admissible(running, m, d, p);
  if (renderCapReached()) { gate.held.render = `daily render cap of ${getSettings().cloud.maxRendersPerDay} reached — resumes 00:00 UTC`; gate.allowed = gate.allowed.filter(k => k !== 'render'); }
  return {
    at: new Date().toISOString(), cpu: { percent: cpu, cores: os.cpus().length, model: os.cpus()[0]?.model, load1: +os.loadavg()[0].toFixed(2) }, memory: m, process: processTree(), disk: d, policy: p,
    gate, jobs: { running: running.map(j => ({ id: j.id, kind: j.kind, class: classOf(j.kind), storyId: j.story_id, title: titleOf(j.story_id), startedAt: (j as any).started_at, progress: j.progress, priority: (j as any).priority ?? 0 })), queued: queued.slice(0, 50).map(j => ({ id: j.id, kind: j.kind, class: classOf(j.kind), storyId: j.story_id, title: titleOf(j.story_id), priority: (j as any).priority ?? 0, createdAt: j.created_at })), queuedCount: queued.length, paused: jobs.list({ status: 'paused', limit: 100 }).length, failed24h: jobs.list({ status: 'failed', limit: 300 }).filter(j => Date.parse((j as any).finished_at || j.created_at) > Date.now() - 864e5).length },
    eta: eta(running, queued, p), history: history(), samples: samples.slice(-120), gpu: { note: 'Apple GPU utilisation is not exposed to apps without elevated privileges; hardware video encoding (VideoToolbox) availability is shown instead.' },
  };
}
