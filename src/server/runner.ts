// Automated Channel Runner: scheduler tick + local worker. The runner state
// (running/paused/stopped) is enforced here, not just shown in the UI.
import { execFile, spawn, ChildProcess } from 'node:child_process';
import os from 'node:os';
import { docs, jobs, events, kv, backup, Doc, Job, classify, JobError, redact } from './db';
import { getSecret } from './secrets';
import { getSettings, updateSettings } from './settings';
import { STAGES, STAGE_FNS, Stage, nextStage, discover, mediaPath, currentScript, isLongform } from './pipeline';
import { notifyEvent, deliverQueued } from './notify';
import { applyRetention, pruneIntermediates } from './retention';
import { admissible, renderCapReached, policy as resourcePolicy, memory as resMemory, disk as resDisk } from './resources';
import { approvalIsCurrent, applyRemoteApprovals, dailyDigest } from './review';
import { youtubeStatus, startUpload, finishUpload, setThumbnail, videos } from './youtube';
import { statSync } from 'node:fs';

// ------------------------------------------------------------ timezone-safe slot math
function tzParts(at: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }).formatToParts(at).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** Wall-clock time in `timeZone` → UTC Date (DST-safe: re-checks offset after the first guess). */
export function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, timeZone: string) {
  let guess = Date.UTC(y, m - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const p = tzParts(new Date(guess), timeZone);
    const off = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - guess;
    guess = Date.UTC(y, m - 1, d, h, mi) - off;
  }
  return new Date(guess);
}
export type Format = 'short' | 'longform';
export const formatOf = (st: Doc): Format => isLongform(st) ? 'longform' : 'short';
/** Upcoming publication slots of one format, honoring days and timezone; the weekly cap applies to Shorts. */
export function upcomingSlots(from = new Date(), daysAhead = 14, format: Format = 'short') {
  const r = getSettings().runner;
  const times: string[] = format === 'longform' ? (r as any).longformSlots ?? [] : r.slots;
  const out: Date[] = [];
  const perWeek = new Map<string, number>();
  for (let i = 0; i <= daysAhead; i++) {
    const day = tzParts(new Date(from.getTime() + i * 864e5), r.timezone);
    if (!r.days.includes(day.wd)) continue;
    for (const slot of times) {
      const [h, mi] = slot.split(':').map(Number);
      const at = zonedToUtc(day.y, day.m, day.d, h, mi, r.timezone);
      if (at <= from) continue;
      const wk = weekKey(at, r.timezone);
      if (format === 'short' && (perWeek.get(wk) || 0) >= r.videosPerWeek) continue;
      perWeek.set(wk, (perWeek.get(wk) || 0) + 1);
      out.push(at);
    }
  }
  return out.sort((a, b) => +a - +b);
}
function weekKey(at: Date, tz: string) { const p = tzParts(at, tz); const d = new Date(Date.UTC(p.y, p.m - 1, p.d)); d.setUTCDate(d.getUTCDate() - ((p.wd + 6) % 7)); return d.toISOString().slice(0, 10); }

// ------------------------------------------------------------ notifications
export function notify(title: string, message: string, kind: 'onFailure' | 'onPublish' | 'onApproval' | 'onPause' | 'onSystem', storyId?: string) {
  notifyEvent(kind, title, message, { storyId }); // recorded with real per-channel delivery results
}

// ------------------------------------------------------------ story state
export const ACTIVE = ['in_production', 'awaiting_approval', 'approved'];

/** Human-facing publication phase derived from real state (never inferred from intent). */
export function phase(story: Doc, liveJob?: Job | null): string {
  const p = story.publication;
  if (p?.status === 'dry_run') return 'Dry run';
  if (p?.videoId && (p.processing === 'processing')) return 'Processing on YouTube';
  if (p?.videoId && p.processing === 'stuck') return 'Stuck processing on YouTube';
  if (p?.videoId && ['failed', 'rejected', 'deleted'].includes(p.processing)) return `YouTube ${p.processing}`;
  if (p?.status === 'published_public') return 'Publicly published';
  if (p?.status === 'scheduled_youtube') return 'Scheduled on YouTube';
  if (p?.status === 'uploaded_private') return 'Uploaded privately';
  if (p?.status === 'uploaded_unlisted') return 'Uploaded unlisted';
  if (liveJob?.kind === 'publish' && liveJob.status === 'running') return 'Upload in progress';
  if (liveJob?.kind === 'publish' && liveJob.status === 'queued') return 'Upload queued';
  if (story.status === 'blocked' && story.blockedStage === 'publish') return 'Failed';
  if (story.status === 'approved') return story.slot ? 'Scheduled locally' : 'Approved';
  if (story.status === 'awaiting_approval') return 'Ready for review';
  if (story.status === 'blocked') return 'Blocked';
  if (story.status === 'in_production') return 'Draft';
  return story.status;
}

export function blockStory(story: Doc, reason: string, stage?: string) {
  if (story.blockedReason === reason && story.status === 'blocked') return;
  docs.put('story', { id: story.id, status: 'blocked', blockedReason: reason, blockedFrom: story.status === 'blocked' ? story.blockedFrom : story.status, blockedStage: stage ?? null });
  events.log('error', 'runner', `Blocked: ${reason}`, story.id);
  notify(story.title, `Blocked — ${reason}`, 'onFailure');
}

/** Apply the outcome of a finished stage to story status (approval gates). */
export function afterStage(storyId: string, stage: Stage) {
  const s = getSettings().runner;
  const story = docs.get('story', storyId)!;
  if (stage === 'qc') {
    const rep = story.qc?.[0];
    if (rep && !rep.verdict.startsWith('PASS')) { blockStory(story, `QC ${rep.verdict} (${rep.score}/100): ${rep.reviewReason || rep.checks.filter((c: any) => c.status === 'fail').map((c: any) => c.label).join(', ') || 'score below threshold'}`); return; }
    // QC is the final production gate: only now can a story become reviewable or auto-approved.
    // auto_on_pass: clean PASS only; auto_on_pass_warning: PASS or PASS_WARNING. Long-form only with its own switch.
    const passes = s.approval === 'auto_on_pass' ? rep?.verdict === 'PASS' : s.approval === 'auto_on_pass_warning' ? !!rep?.verdict.startsWith('PASS') : false;
    const auto = passes && rep!.score >= s.qcMinScore && (!isLongform(story) || (s as any).autoApproveLongform === true);
    docs.put('story', { id: storyId, status: auto ? 'approved' : 'awaiting_approval', ...(auto ? { approval: { by: 'runner (auto: QC PASS)', at: new Date().toISOString(), renderVersion: story.renders?.[0]?.version } } : {}) });
    const held = rep?.checks?.filter((c: any) => c.status === 'warn').map((c: any) => c.label) || [];
    events.log('info', 'runner', auto ? `Auto-approved after QC ${rep!.verdict} (${rep!.score}/100)` : s.approval === 'auto_on_pass' && held.length ? `Held for human review (auto-approval needs a clean PASS): ${held.join(', ')}` : 'Awaiting human approval', storyId);
    // Review notifications go out once a day as a digest (review.ts); nothing is emailed per video.
  }
}

// ------------------------------------------------------------ tick
let lastDiscover = 0;
export async function tick() {
  if (handedOff()) return;
  const s = getSettings().runner;
  const reaped = jobs.reapStale(5 * 60_000);
  if (reaped) events.log('warn', 'runner', `Requeued ${reaped} job(s) from unresponsive workers`);
  // Verifying YouTube processing only reads; it runs whatever the runner state.
  if (youtubeStatus().connected) await checkProcessing().catch(e => events.log('warn', 'publish', `Processing check failed: ${e.message}`));
  if (s.state !== 'running') return;
  try { const a = (await import('./weekplan')).recoverBlocked(); if (a.length) events.log('info', 'runner', `Auto-recovery: ${a.join(', ')}`); } catch (e: any) { events.log('error', 'runner', `Auto-recovery failed: ${e.message}`); }

  const stories = docs.list('story');
  const now = new Date();
  // 1. Failed-slot recovery: a slot passed before the video was ready → move to the next free slot.
  const taken = new Set(stories.filter(x => x.slot && x.status !== 'published').map(x => x.slot));
  for (const st of stories.filter(x => x.slot && ACTIVE.includes(x.status) && Date.parse(x.slot) < now.getTime() - 10 * 60_000 && !x.publication)) {
    const free = s.missedSlotPolicy === 'unschedule' ? undefined : upcomingSlots(now, 14, formatOf(st)).find(d => !taken.has(d.toISOString()));
    docs.put('story', { id: st.id, slot: free?.toISOString() || null, missedSlots: [...(st.missedSlots || []), st.slot] });
    if (free) taken.add(free.toISOString());
    events.log('warn', 'runner', `Missed slot ${st.slot}; ${free ? `rescheduled to ${free.toISOString()}` : 'unscheduled (policy) — choose a new time in the Calendar'}`, st.id);
    notify(st.title, free ? 'Missed its slot and was rescheduled' : 'Missed its slot — needs a new time', 'onFailure');
    if (free) taken.add(free.toISOString());
  }
  // 2a. Keep the inbox stocked ahead of need: below 3 days of Shorts slots, discover now instead of when a slot is empty.
  const shortIdeas = stories.filter(x => x.status === 'idea' && !x.rejected && formatOf(x) === 'short').length;
  if (s.autoDiscover && shortIdeas < 3 * s.slots.length && Date.now() - lastDiscover > 30 * 60_000) { lastDiscover = Date.now(); if (jobs.enqueue('_system', 'discover')) events.log('info', 'runner', `Idea inbox low (${shortIdeas} Shorts ideas) — discovery queued`); }
  // 2. Fill slots whose production window has opened.
  const active = stories.filter(x => ACTIVE.includes(x.status));
  const horizon = now.getTime() + (s.prepHours + 1) * 36e5;
  // Each format fills only its own slots: a long-form idea never takes a Shorts slot, and vice versa.
  for (const format of ['short', 'longform'] as Format[]) for (const slot of upcomingSlots(now, 14, format)) {
    if (slot.getTime() > horizon || active.length >= s.maxActive) break;
    if (taken.has(slot.toISOString())) continue;
    const idle = active.find(x => !x.slot && x.status === 'in_production' && formatOf(x) === format);
    const pick = idle || stories.filter(x => x.status === 'idea' && !x.rejected && formatOf(x) === format).sort((a, b) => (b.pinned ? 1000 : 0) + b.score - ((a.pinned ? 1000 : 0) + a.score))[0];
    if (!pick) {
      if (s.autoDiscover && Date.now() - lastDiscover > 30 * 60_000) { lastDiscover = Date.now(); jobs.enqueue('_system', 'discover'); events.log('info', 'runner', 'Idea inbox empty — discovery queued'); }
      break;
    }
    docs.put('story', { id: pick.id, status: 'in_production', slot: slot.toISOString(), productionStartedAt: pick.productionStartedAt || now.toISOString() });
    events.log('info', 'runner', `Assigned to slot ${slot.toISOString()}`, pick.id);
    taken.add(slot.toISOString());
    if (!idle) active.push(pick);
  }
  // 3. Advance in-production stories one stage at a time.
  for (const st of docs.list('story').filter(x => x.status === 'in_production')) {
    const stage = nextStage(st);
    if (!stage || stage === 'publish') continue;
    const latest = jobs.list({ storyId: st.id }).find(j => j.kind === stage);
    const failed = latest?.status === 'failed' ? latest : null;
    if (failed) { blockStory(st, `${stage} failed (${failed.error_class || 'error'}) after ${failed.attempts} attempt(s): ${failed.error}`, stage); continue; }
    if (stage === 'script' && st.research?.claims?.every((c: any) => c.review === 'pending' || c.review === 'rejected')) { blockStory(st, 'No research claims passed review', 'research'); continue; }
    if (jobs.enqueue(st.id, stage, { maxAttempts: s.maxAttempts, target: stage === 'research' || stage === 'script' ? 'any' : 'local' })) {
      events.log('info', 'runner', `Queued ${stage}`, st.id);
    }
  }
  // 4a. Approved videos without a slot get the next free one automatically.
  const slotTaken = new Set(docs.list('story').filter(x => x.slot && !['archived', 'idea'].includes(x.status)).map(x => x.slot));
  // (Skipped for videos unscheduled by the 'unschedule' missed-slot policy: those wait for you to pick a time.)
  for (const st of docs.list('story').filter(x => x.status === 'approved' && !x.slot && !(s.missedSlotPolicy === 'unschedule' && x.missedSlots?.length))) {
    const next = upcomingSlots(now, 28, formatOf(st)).find(d => !slotTaken.has(d.toISOString()));
    if (!next) continue; // e.g. long-form with no long-form slots: it waits for a time chosen in the Calendar
    slotTaken.add(next.toISOString());
    docs.put('story', { id: st.id, slot: next.toISOString() });
    events.log('info', 'runner', `Approved — scheduled into the next free slot ${next.toISOString()}`, st.id);
  }
  // 4b. Upload approved videos as soon as they are approved, as YouTube-scheduled uploads: YouTube holds them private
  // and publishes them itself at the slot (publishAt). The rolling 24h cap defers uploads instead of failing them.
  const yt = youtubeStatus();
  const live = getSettings().publishing.mode === 'live';
  const since = now.getTime() - 864e5;
  let uploads24h = docs.list('story', undefined, { archived: true }).filter(x => x.publication?.videoId && Date.parse(x.publication.uploadedAt) > since).length;
  for (const st of docs.list('story').filter(x => x.status === 'approved' && x.slot && !x.publication).sort((a, b) => Date.parse(a.slot) - Date.parse(b.slot))) {
    if (Date.parse(st.slot) < now.getTime() + 15 * 60_000) continue; // too close to schedule: missed-slot recovery moves it
    if (live && uploads24h >= getSettings().publishing.maxUploadsPerDay) break; // wait for the window, don't fail
    // QC gate re-checked at publish time: an approval never outlives a failed/stale report.
    if (!st.qc?.[0]?.verdict?.startsWith('PASS') || st.qc[0].renderVersion !== st.renders?.[0]?.version) { blockStory(st, 'Publication refused: no passing QC report for the current render', 'publish'); continue; }
    if (!approvalIsCurrent(st)) { docs.put('story', { id: st.id, status: 'awaiting_approval', approval: null }); events.log('warn', 'review', `Approval was for render v${st.approval?.renderVersion ?? '?'}, current is v${st.renders?.[0]?.version} — back to review`, st.id); continue; }
    if (live && !yt.connected) { blockStory(st, 'YouTube is not connected — cannot publish', 'publish'); continue; }
    if (live && yt.needsReauth) { blockStory(st, `YouTube authorization expired — reconnect the channel (${yt.reauthReason})`, 'publish'); continue; }
    if (jobs.enqueue(st.id, 'publish', { maxAttempts: Math.min(3, s.maxAttempts), target: 'local' })) uploads24h++; // publish retries are always capped
  }
}

// ------------------------------------------------------------ publish stage
async function publish(story: Doc, report: (p: number, d?: string) => void) {
  const pubSettings = getSettings().publishing;
  if (story.publication?.videoId || story.publication?.status === 'dry_run') return; // idempotent: never upload twice
  const r = story.renders?.[0], pk = story.package;
  if (!r || !pk) throw new JobError('Nothing to publish', 'permanent');
  if (story.status !== 'approved' || !approvalIsCurrent(story)) throw new JobError('Story is not approved for its current render', 'permanent');
  if (!story.qc?.[0]?.verdict?.startsWith('PASS') || story.qc[0].renderVersion !== r.version) throw new JobError('No passing QC report for the current render', 'quality');
  const tags = pk.hashtags.filter((h: any) => h.relevant).map((h: any) => h.tag);
  const file = mediaPath(r.file);
  if (pubSettings.mode !== 'live') {
    // Dry run: validate exactly what would be sent, but never contact YouTube or claim publication.
    const size = statSync(file).size;
    docs.put('story', { id: story.id, status: 'dry_run', publication: { status: 'dry_run', at: new Date().toISOString(), wouldUpload: { title: pk.title, bytes: size, tags, privacy: pubSettings.privacy, publishAt: story.slot } } });
    events.log('info', 'publish', `Dry run: would upload “${pk.title}” (${(size / 1e6).toFixed(1)} MB, ${pubSettings.privacy}). Nothing was sent to YouTube.`, story.id);
    return;
  }
  // Hard cap on live uploads per rolling 24h: a scheduling bug can never flood the channel.
  const since = Date.now() - 864e5;
  const recent = docs.list('story', undefined, { archived: true }).filter(x => x.id !== story.id && x.publication?.videoId && Date.parse(x.publication.uploadedAt) > since).length;
  if (recent >= pubSettings.maxUploadsPerDay) throw new JobError(`Daily upload cap reached (${recent}/${pubSettings.maxUploadsPerDay} in 24h) — not uploading`, 'permanent');
  report(5, 'Starting upload session');
  let session = story.publication?.uploadSession;
  if (!session) {
    session = await startUpload(statSync(file).size, { title: pk.title, description: pk.description, tags: pk.tags?.length ? pk.tags : tags, publishAt: story.slot, privacy: pubSettings.privacy, categoryId: pk.categoryId, madeForKids: !!pk.madeForKids, containsSyntheticMedia: !!pk.containsSyntheticMedia, defaultLanguage: pk.defaultLanguage });
    docs.put('story', { id: story.id, publication: { status: 'uploading', uploadSession: session, startedAt: new Date().toISOString() } });
  }
  report(15, 'Uploading video');
  let res;
  try { res = await finishUpload(session.location, file, f => report(15 + Math.round(f * 60), `Uploading ${Math.round(f * 100)}%`)); }
  catch (e: any) {
    if (/session expired/.test(e.message)) docs.put('story', { id: story.id, publication: { status: 'upload_failed', lastError: e.message } }); // next attempt opens a new session
    throw e;
  }
  const status = res.publishAt ? 'scheduled_youtube' : res.privacyStatus === 'public' ? 'published_public' : res.privacyStatus === 'unlisted' ? 'uploaded_unlisted' : 'uploaded_private';
  // Upload complete ≠ processed: the story counts as published only after YouTube reports uploadStatus 'processed'.
  docs.put('story', { id: story.id, status: 'uploaded', publication: { status, videoId: res.videoId, url: `https://youtu.be/${res.videoId}`, uploadedAt: new Date().toISOString(), privacyStatus: res.privacyStatus, publishAt: res.publishAt, resumed: res.resumed, reconciled: false, processing: 'processing' } });
  report(80, 'Setting thumbnail');
  const thumbErr = pk.thumbnail ? await setThumbnail(res.videoId, mediaPath(pk.thumbnail)).catch(e => e.message) : null;
  report(90, 'Reconciling with YouTube');
  const [v] = await videos([res.videoId]).catch(() => [null]);
  if (v) applyProcessing(story.id, v);
  docs.put('story', { id: story.id, publication: { ...docs.get('story', story.id)!.publication, reconciled: !!v, uploadStatus: v?.uploadStatus, thumbnailApplied: !!pk.thumbnail && !thumbErr, thumbnailError: thumbErr } }); // applied only when YouTube accepted thumbnails.set
  events.log('success', 'publish', `Uploaded to YouTube as ${res.videoId} — ${status.replace(/_/g, ' ')}${res.publishAt ? ` for ${res.publishAt}` : ''}; waiting for YouTube to finish processing`, story.id);
  notify(story.title, status === 'scheduled_youtube' ? 'Uploaded and scheduled on YouTube' : status === 'published_public' ? 'Published to YouTube' : 'Uploaded to YouTube (not public)', 'onPublish');
}

// ------------------------------------------------------------ YouTube processing verification
const STUCK_AFTER_MS = 2 * 3600_000;
/** Record what YouTube says about an uploaded video. Only 'processed' makes it published; failures block with YouTube's reason. */
export function applyProcessing(storyId: string, v: { uploadStatus?: string; processingStatus?: string | null; problem?: string | null; privacyStatus?: string; durationSec?: number | null }) {
  const st = docs.get('story', storyId); const p = st?.publication;
  if (!st || !p?.videoId) return;
  const at = new Date().toISOString();
  if (v.uploadStatus === 'processed') {
    if (p.processing === 'processed') return;
    docs.put('story', { id: storyId, status: p.status === 'published_public' && v.privacyStatus === 'public' ? 'published' : 'uploaded', publication: { ...p, processing: 'processed', processedAt: at, problem: null } });
    events.log('success', 'publish', `YouTube finished processing ${p.videoId}`, storyId);
  } else if (v.uploadStatus === 'failed' || v.uploadStatus === 'rejected' || v.uploadStatus === 'deleted') {
    const why = `YouTube ${v.uploadStatus} the upload${v.problem ? ` (${v.problem})` : ''}`;
    docs.put('story', { id: storyId, publication: { ...p, processing: v.uploadStatus, problem: why } });
    blockStory(docs.get('story', storyId)!, `${why} — check the video in YouTube Studio; "Retry upload" sends it again`, 'publish');
  } else if (Date.now() - Date.parse(p.uploadedAt) > STUCK_AFTER_MS && p.processing !== 'stuck') {
    const why = `Still processing on YouTube ${Math.round((Date.now() - Date.parse(p.uploadedAt)) / 3600_000)} h after upload${v.durationSec === 0 ? ' with a duration of 0:00 — YouTube has no complete file' : ''}`;
    docs.put('story', { id: storyId, publication: { ...p, processing: 'stuck', problem: why } });
    events.log('warn', 'publish', why, storyId);
  }
}

let lastProcessingCheck = 0;
/** Poll YouTube (1 quota unit per 50 videos) for uploads that have not finished processing. */
export async function checkProcessing(force = false) {
  if (!force && Date.now() - lastProcessingCheck < 5 * 60_000) return 0;
  lastProcessingCheck = Date.now();
  const waiting = docs.list('story').filter(s => s.publication?.videoId && ['processing', 'stuck'].includes(s.publication.processing));
  for (let i = 0; i < waiting.length; i += 50) {
    const batch = waiting.slice(i, i + 50);
    const found = await videos(batch.map(s => s.publication.videoId));
    for (const s of batch) {
      const v = found.find((x: any) => x.id === s.publication.videoId);
      applyProcessing(s.id, v || { uploadStatus: 'deleted', problem: 'the video no longer exists on the channel' });
    }
  }
  return waiting.length;
}

// ------------------------------------------------------------ local worker
// Worker identity: a cloud container sets LV_WORKER_ID (e.g. cloud-worker-1) so every job shows where it ran.
export const LOCAL_WORKER = process.env.LV_WORKER_ID || `local-${os.hostname().split('.')[0]}`;
// Process roles: 'all' (desktop app: everything in one process), or split for the cloud:
// 'web' (API + UI only), 'scheduler' (runner tick, analytics sync, retention, backups), 'worker' (claims and runs jobs).
export const ROLE = (['all', 'web', 'scheduler', 'worker'].includes(process.env.LV_ROLE || '') ? process.env.LV_ROLE : 'all') as 'all' | 'web' | 'scheduler' | 'worker';
const has = (r: 'scheduler' | 'worker') => ROLE === 'all' || ROLE === r;

/** Cost guards checked before every claim: global worker pause and the daily render cap. */
export function claimableKinds(kinds: string[]) {
  if (getSettings().cloud.workersPaused) return [];
  return renderCapReached() ? kinds.filter(k => k !== 'render') : kinds;
}
const LIGHT = ['discover', 'research', 'script', 'package', 'footage'];
const HEAVY = ['voice', 'render', 'qc', 'publish'];
const workerPool: (Job | null)[] = [];
// One Short at a time: the Short being worked on keeps the focus until it has had no live job for a while (its next stage is
// queued within moments); other Shorts wait. Long-form and discovery jobs are not limited by it.
const FOCUS_GRACE_MS = 20_000;
let focus: { id: string; idleSince: number | null } | null = null;
export function shortFocus(running: Job[]): string | null {
  if (!getSettings().runner.oneShortAtATime) return (focus = null);
  if (focus) {
    const live = running.some(j => j.story_id === focus!.id) || jobs.list({ storyId: focus.id, limit: 10 }).some(j => j.status === 'queued' || j.status === 'running');
    if (live) focus.idleSince = null; else if ((focus.idleSince ??= Date.now()) && Date.now() - focus.idleSince > FOCUS_GRACE_MS) focus = null;
  }
  return focus?.id ?? null;
}
const claimedShort = (job: Job) => { if (!focus && job.story_id !== '_system' && getSettings().runner.oneShortAtATime) { const st = docs.get('story', job.story_id); if (st && formatOf(st) === 'short') focus = { id: st.id, idleSince: null }; } };
// Machine readings for admission, refreshed at most every 5 s (macOS tools are not called on every 2 s pass).
let cachedReadings = { at: 0, memory: { availableGb: 99, pressure: 'unknown' } as any, disk: { freeGb: 999 } as any };
const readings = () => { if (Date.now() - cachedReadings.at > 5000) { try { cachedReadings = { at: Date.now(), memory: resMemory(), disk: resDisk() }; } catch { /* keep last */ } } return cachedReadings; };

/** Never rejects: a failure while *recording* a failure (e.g. disk full) must not crash the service.
 *  The job then stays "running" until its lease expires and the reaper requeues it. */
export async function runJob(job: Job, worker: string) {
  try { await runJobInner(job, worker); }
  catch (e: any) { console.error(`[runner] could not record outcome of ${job.kind} ${job.id}: ${e?.message}`); }
}

async function runJobInner(job: Job, worker: string) {
  const report = (p: number, d?: string) => { jobs.progress(job.id, p, d, worker); };
  const label = `${job.kind}${job.story_id !== '_system' ? '' : ' (system)'}`;
  try {
    if (job.kind === 'discover') await discover(report);
    else {
      const story = docs.get('story', job.story_id);
      if (!story) throw Object.assign(new Error('Story no longer exists'), { fatal: true });
      if (job.kind === 'publish') await publish(story, report);
      else await STAGE_FNS[job.kind as Exclude<Stage, 'publish'>](story, report);
    }
    if (jobs.get(job.id)?.status === 'cancelled') return;
    jobs.finish(job.id, worker);
    if (job.story_id !== '_system' && STAGES.includes(job.kind as Stage)) {
      afterStage(job.story_id, job.kind as Stage);
      // Manually started stories keep chaining while the runner is paused (never when stopped).
      const st = docs.get('story', job.story_id);
      const state = getSettings().runner.state;
      if (st?.chain && st.status === 'in_production' && state === 'paused') { const ns = nextStage(st); if (ns && ns !== 'publish') jobs.enqueue(st.id, ns); }
    }
  } catch (e: any) {
    const cls = e.fatal ? 'permanent' : classify(e);
    const outcome = jobs.fail(job.id, e.message, cls, worker, e.retryAt);
    const sid = job.story_id === '_system' ? undefined : job.story_id;
    events.log(outcome === 'requeued' ? 'warn' : 'error', job.kind, `${label} ${outcome === 'requeued' ? 'will retry' : 'failed'} [${cls}]: ${e.message}`, sid);
    if (outcome === 'failed') {
      notify(docs.get('story', job.story_id)?.title || label, `${job.kind} failed: ${e.message.slice(0, 80)}`, 'onFailure');
      const st = sid && docs.get('story', sid);
      // Stages that fail permanently block the story immediately, with the classified reason.
      if (st && ['in_production', 'approved'].includes(st.status)) blockStory(st, `${job.kind} failed [${cls}]: ${e.message}`, job.kind);
      applyFailurePolicy();
    }
  }
}

function heartbeatLocal() {
  try { heartbeatLocalInner(); } catch (e: any) { console.error(`[runner] heartbeat failed: ${e?.message}`); }
}
function heartbeatLocalInner() {
  const cpus = os.cpus().length;
  docs.put('worker', { id: LOCAL_WORKER, name: `This Mac (${os.hostname().split('.')[0]})`, type: 'local', status: workerPool.some(Boolean) ? 'busy' : getSettings().runner.useLocal ? 'online' : 'disabled', capabilities: [...LIGHT, ...HEAVY], load: +(os.loadavg()[0] / cpus).toFixed(2), memFreeGb: +(os.freemem() / 1e9).toFixed(1), current: workerPool.filter(Boolean).map(j => ({ id: j!.id, kind: j!.kind, storyId: j!.story_id })), lastSeen: new Date().toISOString(), platform: `${os.platform()} ${os.arch()}` });
}

// While the runner is "running" on macOS, hold an idle-sleep assertion (caffeinate -i) so a sleeping Mac
// does not silently miss slots. Released when paused/stopped or when this process exits (-w pid).
let awake: ChildProcess | null = null;
export function syncAwake() {
  const want = process.platform === 'darwin' && getSettings().runner.state === 'running' && !process.env.LV_NO_LOOPS;
  if (want && !awake) { awake = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }); awake.unref(); awake.on('exit', () => { awake = null; }); }
  if (!want && awake) { awake.kill(); awake = null; }
}

export function startLoops() {
  process.on('unhandledRejection', e => console.error(`[service] unhandled rejection: ${(e as any)?.message || e}`));
  events.log('info', 'runner', `Process role: ${ROLE}${ROLE !== 'all' ? ` (worker id ${LOCAL_WORKER})` : ''}`);
  if (has('scheduler')) {
    syncAwake();
    setInterval(() => { syncAwake(); tick().catch(e => { try { events.log('error', 'runner', `Tick failed: ${e.message}`); } catch { console.error(`[runner] tick failed: ${e.message}`); } }); }, 15_000);
    setTimeout(() => tick().catch(() => {}), 1500);
    // Analytics: background sync every 6 h when YouTube is connected (read-only, a few quota units).
    const analyticsSync = () => import('./analytics').then(a => { const last = a.syncHistory()[0]; if (youtubeStatus().connected && (!last || Date.now() - Date.parse(last.at) > 6 * 3600_000)) return a.syncChannel(); }).catch(() => { /* recorded in sync history */ });
    setTimeout(analyticsSync, 60_000); setInterval(analyticsSync, 30 * 60_000);
    // Retention runs daily only when the owner has enabled automatic deletion.
    const retain = () => { try { pruneIntermediates(); if (getSettings().runner.retentionAuto) applyRetention('schedule'); } catch (e: any) { events.log('error', 'storage', `Retention failed: ${e.message}`); } };
    setTimeout(retain, 5 * 60_000); setInterval(retain, 24 * 3600_000);
    // Off-site backups + deliverable archive (only when object storage is configured and enabled).
    const offsite = () => import('./objstore').then(o => o.scheduledOffsite()).catch(e => events.log('error', 'storage', `Off-site backup failed: ${e.message}`));
    setTimeout(offsite, 10 * 60_000); setInterval(offsite, 6 * 3600_000);
    // Self-check: worker outages, disk and bucket capacity (alerts once per incident, through every configured channel).
    const watch = () => import('./autonomy').then(a => a.healthWatch()).catch(e => events.log('error', 'health', `Health watch failed: ${e.message}`));
    setTimeout(watch, 2 * 60_000); setInterval(watch, 10 * 60_000);
    const digest = () => { if (!handedOff()) try { dailyDigest(); } catch (e: any) { events.log('error', 'review', `Daily digest failed: ${e.message}`); } };
    setInterval(digest, 30 * 60_000);
  }
  if (ROLE === 'all') { const queued = deliverQueued(); if (queued) events.log('info', 'notify', `Delivered ${queued} notification(s) queued while the app was closed`); }
  if (has('worker')) {
    // A restarted worker gives back whatever it held: those jobs are re-queued (never lost, never run twice concurrently).
    const recovered = jobs.requeueWorker(LOCAL_WORKER);
    if (recovered) events.log('warn', 'runner', `Recovered ${recovered} job(s) interrupted by the previous shutdown of ${LOCAL_WORKER}`);
    setInterval(heartbeatLocal, 5_000);
    heartbeatLocal();
    setInterval(() => {
      if (!getSettings().runner.useLocal || handedOff()) return;
      // Resource-aware admission: per-class limits, memory budget/pressure and disk decide which kinds may start.
      // Lowering a limit never touches running jobs: the pool only shrinks by dropping idle (null) slots.
      const p = resourcePolicy();
      while (workerPool.length < p.maxJobs) workerPool.push(null);
      for (let i = workerPool.length - 1; i >= 0 && workerPool.length > p.maxJobs; i--) if (!workerPool[i]) workerPool.splice(i, 1);
      for (let i = 0; i < workerPool.length; i++) {
        if (workerPool[i]) continue;
        const mine = workerPool.filter(Boolean) as Job[];
        const gate = admissible(mine, readings().memory, readings().disk, p);
        const job = jobs.claim(LOCAL_WORKER, claimableKinds(gate.allowed), 'local', shortFocus(mine));
        if (!job) break; // nothing admissible right now
        claimedShort(job);
        workerPool[i] = job;
        heartbeatLocal();
        const hb = setInterval(() => jobs.progress(job.id, jobs.get(job.id)?.progress ?? 0, undefined, LOCAL_WORKER), 30_000);
        runJob(job, LOCAL_WORKER).finally(() => { clearInterval(hb); const k = workerPool.indexOf(job); if (k >= 0) workerPool[k] = null; heartbeatLocal(); });
      }
    }, 2_000);
  }
  if (BATCH) batchWatch();
  if (ROLE === 'all') setInterval(() => { hybridPoll().catch(e => events.log('warn', 'workers', `Hybrid worker: ${e.message}`)); }, 20_000);
}

// ------------------------------------------------------------ cloud batch (GitHub Actions) + Mac handoff
/** LV_BATCH=1: a scheduled cloud run. It works the queue, then snapshots the vault to LV_STATE_OUT and exits when the
 *  queue is idle or the time budget (LV_BATCH_MINUTES) is spent; interrupted jobs are recovered by the next run. */
export const BATCH = process.env.LV_BATCH === '1';
/** True on the Mac after the vault was handed to the cloud: the Mac then neither schedules nor claims jobs. */
export const handedOff = () => !BATCH && kv.get('vault_owner', null as any)?.owner === 'cloud';
function batchWatch() {
  const started = Date.now(), budget = Math.max(5, Number(process.env.LV_BATCH_MINUTES) || 40) * 60_000;
  let idleChecks = 0;
  try { applyRemoteApprovals(); } catch (e: any) { events.log('error', 'review', `Applying approvals failed: ${e.message}`); }
  try { dailyDigest(); } catch (e: any) { events.log('error', 'review', `Daily digest failed: ${e.message}`); }
  // Housekeeping that the long-running loops would otherwise start only after the run has usually exited.
  try { if (getSettings().runner.retentionAuto) applyRetention('schedule'); } catch (e: any) { events.log('error', 'storage', `Retention failed: ${e.message}`); }
  import('./autonomy').then(a => a.healthWatch()).catch(e => events.log('error', 'health', `Health watch failed: ${e.message}`));
  const finish = (why: string) => {
    events.log('info', 'runner', `Cloud run finished: ${why}`);
    if (process.env.LV_STATE_OUT) backup(process.env.LV_STATE_OUT);
    console.log(`LV_BATCH_DONE ${why}`);
    process.exit(0);
  };
  setInterval(() => {
    if (Date.now() - started > budget) return finish('time budget reached (unfinished jobs resume next run)');
    // Claimable queued jobs start within 2 s, so "nothing running for 45 s" means idle (jobs waiting on a retry delay,
    // approval or the Mac don't keep the run — and its free minutes — alive).
    const busy = jobs.list({ status: 'running', limit: 1 }).length;
    idleChecks = busy || Date.now() - started < 60_000 ? 0 : idleChecks + 1;
    if (idleChecks >= 3) finish('queue idle');
  }, 15_000);
}

// ------------------------------------------------------------ hybrid: this Mac works for a remote coordinator
let hybridBusy = false;
/** In hybrid mode the Mac claims AI text jobs (research/script) from the cloud coordinator and runs them on local Ollama.
 *  The stage runs against a temporary local copy of the story; only its output is sent back. */
export async function hybridPoll(fetchImpl: typeof fetch = fetch) {
  const c = getSettings().cloud;
  const token = getSecret('WORKER_AUTH_TOKEN');
  if (c.mode !== 'hybrid' || !c.coordinatorUrl || !token || c.workersPaused || hybridBusy) return null;
  hybridBusy = true;
  const base = c.coordinatorUrl.replace(/\/$/, '');
  const id = `${LOCAL_WORKER}-hybrid`;
  const post = async (p: string, body: any) => {
    const r = await fetchImpl(`${base}/api/worker/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ id, ...body }), signal: AbortSignal.timeout(30_000) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${p} ${r.status}: ${redact(String(d.error || ''))}`);
    return d;
  };
  try {
    await post('heartbeat', { name: `This Mac (hybrid, ${os.hostname().split('.')[0]})`, capabilities: c.hybridKinds, load: os.loadavg()[0] });
    const { job, story } = await post('claim', { capabilities: c.hybridKinds, target: 'cloud' });
    if (!job) return null;
    const tmp = `hyb-${job.id}`;
    try {
      docs.put('story', { ...story, id: tmp, status: 'hybrid_temp' });
      const hb = setInterval(() => post('progress', { jobId: job.id, progress: 50, detail: 'Running on the Mac (local AI)' }).catch(() => {}), 60_000);
      try { await STAGE_FNS[job.kind as 'research' | 'script'](docs.get('story', tmp)!, () => {}); } finally { clearInterval(hb); }
      const done = docs.get('story', tmp)!;
      const output = job.kind === 'script' ? done.scripts[done.scripts.length - 1] : done.research;
      await post('complete', { jobId: job.id, output });
      events.log('success', 'workers', `Hybrid: completed ${job.kind} for the cloud coordinator on this Mac`);
      return job.kind;
    } catch (e: any) {
      await post('fail', { jobId: job.id, error: String(e.message).slice(0, 500), errorClass: classify(e) }).catch(() => {});
      throw e;
    } finally { docs.remove('story', tmp); }
  } finally { hybridBusy = false; }
}

/** Conservative mode: after N consecutive failed jobs (no success in between) pause automation, keep all work, alert. */
export function applyFailurePolicy() {
  const r = getSettings().runner;
  if (r.failurePolicy !== 'pause' || r.state !== 'running') return false;
  const recent = jobs.list({ limit: 50 }).filter(j => j.status === 'done' || j.status === 'failed').sort((a, b) => (b.finished_at || '').localeCompare(a.finished_at || ''));
  let streak = 0; for (const j of recent) { if (j.status !== 'failed') break; streak++; }
  if (streak < r.failureThreshold) return false;
  setRunnerState('paused', 'failure-policy');
  events.log('error', 'runner', `Automation paused after ${streak} consecutive failed jobs — work is preserved; fix the cause and resume`);
  notify('Automation paused', `${streak} jobs failed in a row (latest: ${recent[0]?.kind}: ${String(recent[0]?.error || '').slice(0, 120)}). Nothing was deleted; resume from the Runner when ready.`, 'onPause');
  return true;
}

export function setRunnerState(state: 'running' | 'paused' | 'stopped', by = 'user') {
  updateSettings({ runner: { state } });
  syncAwake();
  let cancelled = 0;
  if (state === 'stopped') cancelled = jobs.cancelQueued();
  events.log(state === 'running' ? 'success' : 'warn', 'runner', `Runner ${state} by ${by}${cancelled ? ` — ${cancelled} queued job(s) cancelled` : ''}`);
  return { state, cancelled };
}

/** Why each active story is (not) moving — surfaced in the runner UI. */
export function explain(story: Doc) {
  const s = getSettings().runner;
  if (story.status === 'blocked') return story.blockedReason;
  if (story.status === 'awaiting_approval') return 'Waiting for human approval (approval rule: manual or QC not a clean PASS)';
  if (story.status === 'approved') {
    if (!story.slot) return 'Approved but has no slot';
    if (getSettings().publishing.mode !== 'live') return 'Dry-run mode: will validate the upload at its slot without sending anything to YouTube';
    return youtubeStatus().connected ? 'Uploads within 6h of slot' : 'YouTube not connected';
  }
  if (story.status === 'dry_run') return 'Dry run complete — nothing was uploaded';
  if (story.status === 'uploaded') return `On YouTube: ${story.publication?.status?.replace(/_/g, ' ')}`;
  if (s.state !== 'running') return `Runner is ${s.state} — no automatic progress`;
  const live = jobs.list({ storyId: story.id }).find(j => j.status === 'queued' || j.status === 'running');
  if (live?.status === 'running') return `${live.kind} running on ${live.worker} (${live.progress}%)`;
  if (live?.status === 'queued') return live.not_before && Date.parse(live.not_before) > Date.now() ? `${live.kind} retrying after backoff (${live.error})` : !s.useLocal ? `${live.kind} queued — local worker disabled` : `${live.kind} queued`;
  return `Next: ${nextStage(story) ?? 'complete'}`;
}

export { currentScript };
