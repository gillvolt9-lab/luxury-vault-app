// Clipping Studio: find the strongest moments in an authorized long video and cut vertical clips.
// Moment detection, silence snapping and scoring are ported from VICEWIRE (src/pipeline/analysis.ts), minus its
// GTA-channel/trend signals. Only rights-cleared or owner-attested sources are processed.
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { docs, events, uid, Doc, MEDIA_DIR } from './db';
import { run, probe } from './media';
import { mediaUrl, mediaPath } from './pipeline';

export const CLIP_MIN = 20, CLIP_MAX = 40, CLIP_TARGET = 30, MIN_SCORE = 55, MAX_CLIPS = 10;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
type Moment = { start: number; end: number; peakAt: number; peakZ: number; hookRise: number; sceneRate: number; sceneBurst: number };

function perSecond(series: { t: number; m: number }[], duration: number) {
  const n = Math.max(1, Math.ceil(duration)), sums = new Array(n).fill(0), counts = new Array(n).fill(0);
  for (const s of series) { const i = Math.min(n - 1, Math.floor(s.t)); sums[i] += s.m; counts[i]++; }
  return sums.map((s, i) => (counts[i] ? s / counts[i] : -70));
}

function features(start: number, end: number, z: number[], scenes: number[]): Moment {
  const win = z.slice(Math.floor(start), Math.ceil(end));
  const inWin = scenes.filter(t => t >= start && t < end);
  let burst = 0;
  for (let t = start; t < end; t += 3) burst = Math.max(burst, inWin.filter(x => x >= t && x < t + 3).length);
  return { start, end, peakAt: start + Math.max(0, win.indexOf(Math.max(...win))), peakZ: win.length ? Math.max(...win) : 0, hookRise: mean(win.slice(0, 3)) - mean(win), sceneRate: (inWin.length / Math.max(1, end - start)) * 10, sceneBurst: burst };
}

/** Loudness peaks and scene-cut bursts, windowed so the peak lands ~60 % into the clip (setup → payoff). */
export function detectMoments(series: { t: number; m: number }[], scenes: number[], duration: number, maxClips = MAX_CLIPS): Moment[] {
  if (duration < CLIP_MIN) return [];
  const sec = perSecond(series, duration), mu = mean(sec), sd = Math.sqrt(mean(sec.map(x => (x - mu) ** 2))) || 1;
  const z = sec.map(x => (x - mu) / sd);
  const len = clamp(Math.min(CLIP_TARGET, duration), CLIP_MIN, CLIP_MAX);
  if (duration <= CLIP_MAX) return [features(0, duration, z, scenes)];
  const chosen: number[] = [];
  for (const p of z.map((v, i) => ({ i, v })).filter(p => p.v > 0.8).sort((a, b) => b.v - a.v)) {
    if (chosen.length >= maxClips) break;
    if (chosen.every(c => Math.abs(c - p.i) >= len)) chosen.push(p.i);
  }
  if (!chosen.length) chosen.push(z.indexOf(Math.max(...z)));
  return chosen.map(peak => { const start = clamp(Math.round(peak - len * 0.6), 0, Math.floor(duration - len)); return features(start, start + len, z, scenes); });
}

/** Move edges onto nearby silences so a clip neither starts mid-sentence nor cuts off the payoff. */
export function snapToSilence(f: Moment, quiet: { start: number; end: number }[], duration: number): Moment {
  const s = quiet.map(q => q.end).filter(t => t <= f.start + 0.5 && t >= f.start - 3);
  const e = quiet.map(q => q.start).filter(t => t >= f.end - 0.5 && t <= f.end + 3);
  const start = s.length ? Math.max(...s) : f.start, end = e.length ? Math.min(...e) : f.end;
  if (end - start < CLIP_MIN || end - start > CLIP_MAX || f.peakAt < start || f.peakAt > end - 1 || start < 0 || end > duration) return f;
  return { ...f, start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10 };
}

/** Evidence-only score 0–100 from the signal itself (hook, completeness, payoff placement, intensity, editing pace). */
export function scoreMoment(f: Moment) {
  const len = f.end - f.start, peakPos = (f.peakAt - f.start) / Math.max(1, len);
  const b = {
    hook: clamp(50 + f.hookRise * 25 + (f.sceneBurst >= 2 ? 10 : 0), 0, 100),
    context: clamp(100 - Math.abs(len - CLIP_TARGET) * 4, 0, 100),
    payoff: clamp(100 - Math.abs(peakPos - 0.65) * 160, 0, 100),
    intensity: clamp(40 + f.peakZ * 20, 0, 100),
    editing: clamp(35 + f.sceneRate * 6, 0, 100),
  };
  const W = { hook: 0.3, context: 0.15, payoff: 0.2, intensity: 0.2, editing: 0.15 };
  return { score: Math.round((Object.keys(W) as (keyof typeof W)[]).reduce((a, k) => a + W[k] * b[k], 0)), breakdown: b };
}

async function analyze(file: string) {
  const ff = (args: string[]) => run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, ...args, '-f', 'null', '-']).then(r => r.stderr);
  const loud = [...(await ff(['-vn', '-af', 'ebur128=peak=none'])).matchAll(/t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.]+|-inf)/g)].map(m => ({ t: +m[1], m: m[2] === '-inf' ? -70 : Math.max(-70, +m[2]) }));
  const scenes = [...(await ff(['-an', '-vf', 'scale=320:-2,scdet=threshold=12'])).matchAll(/lavfi\.scd\.time:\s*([\d.]+)/g)].map(m => +m[1]);
  const quiet: { start: number; end: number }[] = []; let open: number | null = null;
  for (const m of (await ff(['-vn', '-af', 'silencedetect=noise=-35dB:d=0.35'])).matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    if (m[1] === 'start') open = Math.max(0, +m[2]); else if (open !== null) { quiet.push({ start: open, end: +m[2] }); open = null; }
  }
  return { loud, scenes, quiet };
}

/** Vertical 1080×1920 cut: centre crop (shortcut: no subject tracking yet — add face/object tracking when needed). */
async function cut(file: string, out: string, start: number, end: number, srcW: number, srcH: number) {
  const vf = srcW / srcH > 9 / 16 ? 'crop=ih*9/16:ih,scale=1080:1920' : 'scale=1080:-2,crop=1080:1920';
  await run('ffmpeg', ['-hide_banner', '-y', '-ss', start.toFixed(2), '-i', file, '-t', (end - start).toFixed(2), '-vf', `${vf},setsar=1,fps=30`, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
}

/** Start a clipping run on a library video. Rights: the asset must be cleared, or the owner attests ownership/licence. */
export function startClipRun(assetId: string, attest: boolean, by = 'owner') {
  const a = docs.get('asset', assetId);
  if (!a || a.type !== 'video') throw new Error('Choose a video from the asset library');
  if (a.rights === 'blocked') throw new Error('This video is marked as not usable — rights blocked');
  if (a.rights !== 'cleared' && !attest) throw new Error('Confirm you own this video or have permission to clip it');
  const runDoc = docs.put('cliprun', { status: 'analyzing', assetId, title: a.title, rights: a.rights === 'cleared' ? 'cleared asset' : `attested by ${by}`, clips: [], startedAt: new Date().toISOString() });
  processRun(runDoc.id).catch(e => { docs.put('cliprun', { id: runDoc.id, status: 'failed', error: String(e.message).slice(0, 400) }); events.log('error', 'clips', `Clip run failed: ${e.message}`); });
  return runDoc;
}

// shortcut: runs in-process, not on the durable job queue — a restart mid-run leaves it 'analyzing'; move to the queue when clipping goes to the cloud.
async function processRun(id: string) {
  const r = docs.get('cliprun', id)!, a = docs.get('asset', r.assetId)!;
  const file = mediaPath(a.file), p = await probe(file);
  if (!p.video) throw new Error('No video stream in this file');
  const { loud, scenes, quiet } = await analyze(file);
  const dir = path.join(MEDIA_DIR, 'clips', id); mkdirSync(dir, { recursive: true });
  const moments = detectMoments(loud, scenes, p.duration).map(m => snapToSilence(m, quiet, p.duration));
  const clips: any[] = [];
  for (const [k, m] of moments.entries()) {
    const { score, breakdown } = scoreMoment(m);
    const base = { id: uid(), start: m.start, end: m.end, score, breakdown };
    // Quality gate: weak moments are recorded with the reason, never cut.
    if (score < MIN_SCORE) { clips.push({ ...base, status: 'rejected', reason: `score ${score} below ${MIN_SCORE}` }); continue; }
    const out = path.join(dir, `clip-${k + 1}.mp4`);
    await cut(file, out, m.start, m.end, p.video.width, p.video.height);
    clips.push({ ...base, status: 'proposed', file: mediaUrl(out) });
    docs.put('cliprun', { id, clips: [...clips] });
  }
  docs.put('cliprun', { id, status: 'done', clips, duration: p.duration, finishedAt: new Date().toISOString() });
  events.log('success', 'clips', `Clip run on “${a.title}”: ${clips.filter(c => c.status === 'proposed').length} clips passed the quality gate of ${clips.length} moments`);
}

export function reviewClip(runId: string, clipId: string, action: 'approve' | 'reject') {
  const r = docs.get('cliprun', runId);
  if (!r) throw new Error('Clip run not found');
  if (!r.clips.some((c: any) => c.id === clipId && c.file)) throw new Error('Clip not found');
  return docs.put('cliprun', { id: runId, clips: r.clips.map((c: any) => c.id === clipId ? { ...c, status: action === 'approve' ? 'approved' : 'rejected', reviewedAt: new Date().toISOString() } : c) });
}

export const clipRuns = (): Doc[] => docs.list('cliprun').slice(0, 30);
