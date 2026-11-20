// Rendered-file retention. Only render outputs (render-v*.mp4, preview-*.mp4) are ever candidates —
// never source footage, music, narration, thumbnails or project data. Protected: anything a job still
// needs, anything awaiting review/approval/scheduling, and stories the owner marked protected.
import path from 'node:path';
import { readdirSync, statSync, rmSync, existsSync } from 'node:fs';
import { docs, jobs, events, MEDIA_DIR } from './db';
import { getSettings } from './settings';

const STORIES = () => path.join(MEDIA_DIR, 'stories');
const KEEP_STATUSES = new Set(['in_production', 'awaiting_approval', 'approved', 'scheduled', 'blocked']);

function dirSize(d: string): number {
  if (!existsSync(d)) return 0;
  let n = 0;
  for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); n += e.isDirectory() ? dirSize(p) : statSync(p).size; }
  return n;
}

/** What retention would remove right now, and why everything else is kept. */
export function retentionPlan() {
  const days = getSettings().runner.retentionDays;
  const cutoff = Date.now() - days * 86400_000;
  const candidates: { storyId: string; file: string; bytes: number; ageDays: number; reason: string }[] = [];
  const kept: { storyId: string; file: string; reason: string }[] = [];
  if (!existsSync(STORIES())) return { days, candidates, kept, bytes: 0 };
  for (const id of readdirSync(STORIES())) {
    const dir = path.join(STORIES(), id);
    if (!statSync(dir).isDirectory()) continue;
    const st = docs.get('story', id);
    const live = jobs.list({ storyId: id, limit: 10 }).some(j => j.status === 'queued' || j.status === 'running');
    const current = st?.renders?.[0]?.file?.split('/').pop();
    for (const f of readdirSync(dir).filter(f => /^(render-v\d+-\w+|preview-\d+)\.mp4$/.test(f))) {
      const p = path.join(dir, f), s = statSync(p), age = (Date.now() - s.mtimeMs) / 86400_000;
      const protect = st?.protected ? 'protected by owner' : live ? 'a job is using this story' : f === current && st && KEEP_STATUSES.has(st.status) ? `current render of a story that is ${st.status.replace('_', ' ')}` : s.mtimeMs > cutoff ? `newer than ${days} days` : null;
      if (protect) kept.push({ storyId: id, file: f, reason: protect });
      else candidates.push({ storyId: id, file: f, bytes: s.size, ageDays: Math.round(age), reason: f.startsWith('preview') ? 'editor preview' : f === current ? `final render, ${st?.status || 'no story record'}` : 'superseded render version' });
    }
  }
  return { days, candidates, kept: kept.slice(0, 200), bytes: candidates.reduce((a, c) => a + c.bytes, 0) };
}

/** Delete the planned files and mark affected render records (so screens show "file removed by retention"). */
export function applyRetention(by: 'owner' | 'schedule') {
  const plan = retentionPlan();
  let removed = 0, bytes = 0;
  for (const c of plan.candidates) {
    rmSync(path.join(STORIES(), c.storyId, c.file), { force: true });
    removed++; bytes += c.bytes;
    const st = docs.get('story', c.storyId);
    if (st) {
      const mark = (r: any) => r.file?.endsWith('/' + c.file) ? { ...r, fileRemoved: { at: new Date().toISOString(), by: `retention (${plan.days} days)` } } : r;
      docs.put('story', { id: st.id, renders: (st.renders || []).map(mark), rendersHistory: (st.rendersHistory || []).map(mark) });
    }
  }
  if (removed) events.log('info', 'storage', `Retention (${by}) removed ${removed} rendered file(s), ${(bytes / 1e6).toFixed(0)} MB older than ${plan.days} days`);
  return { removed, bytes };
}

// Working files that only exist to build a render: raw/paced narration WAVs (the normalized .m4a is kept), per-cue
// caption PNG folders, thumbnail layers and QC frames. Final renders, thumbnails, captions (.srt/.vtt) and narration
// .m4a are never touched. Only for finished stories with no job running — re-running a stage regenerates them.
const FINISHED = new Set(['uploaded', 'published', 'archived']);
const INTERMEDIATE = /^(narration-v\d+(\.paced)?\.wav|thumb-(frame|text|brand)-\d+\.(jpg|png)|qc-frame-.+\.jpg)$/;
const CAPTION_DIR = /^captions-v\d+$/;

/** Delete regenerable working files of finished stories. Returns what was freed. */
export function pruneIntermediates() {
  let removed = 0, bytes = 0;
  if (!existsSync(STORIES())) return { removed, bytes };
  for (const id of readdirSync(STORIES())) {
    const dir = path.join(STORIES(), id);
    const st = docs.get('story', id);
    if (!st || !FINISHED.has(st.status) || st.protected || !statSync(dir).isDirectory()) continue;
    if (jobs.list({ storyId: id, limit: 10 }).some(j => j.status === 'queued' || j.status === 'running')) continue;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() ? !CAPTION_DIR.test(e.name) : !INTERMEDIATE.test(e.name)) continue;
      bytes += e.isDirectory() ? dirSize(p) : statSync(p).size;
      rmSync(p, { recursive: true, force: true });
      removed++;
    }
  }
  if (removed) events.log('info', 'storage', `Removed ${removed} regenerable working file(s) of finished videos, ${(bytes / 1e6).toFixed(0)} MB`);
  return { removed, bytes };
}

export function storageUsage() {
  const sub = (n: string) => dirSize(path.join(MEDIA_DIR, n));
  return { stories: sub('stories'), library: sub('library'), total: dirSize(MEDIA_DIR), at: new Date().toISOString() };
}
