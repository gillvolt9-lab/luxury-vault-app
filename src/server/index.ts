// Luxury Vault local service: JSON API + static UI + media, bound to 127.0.0.1.
import { problemCount } from './diagnostics';
import { APPROVAL_RULES } from './settings';
import { rendersToday } from './resources';
import express, { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import os from 'node:os';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, statfsSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { docs, jobs, events, kv, uid, DATA_DIR, MEDIA_DIR, backup, scheduleRestore, ErrorClass, redact } from './db';
import { getSettings, updateSettings } from './settings';
import { getSecret, setSecret, secretStatus, SECRET_KEYS } from './secrets';
import { llmStatus, monthSpend, providerOverview, testProvider, listModels, PROVIDERS, chainFor, TASKS, Provider, route, PRIVATE_TASK, recentDecisions } from './llm';
import { tools, voices, narrate, probe, run, kokoroStatus, kokoroSynthesize, normalizeAudio } from './media';
import { STAGES, hasOutput, invalidateFrom, saveScriptEdit, nextStage, registerAsset, mediaUrl, mediaPath, currentScript, editPlan, scenePlan, render as renderStage } from './pipeline';
import { MOTIONS, TRANSITIONS, validateEdit, sectionTimes } from './edit';
import { planBatch, HOOK_STYLES } from './strategy';
import { syncChannel, channelSummary, retention, insights, validateExperiment, evaluateExperiment } from './analytics';
import { youtubeDemand, youtubeQuota, YT_SEARCH_DAILY_LIMIT, commonsSearch, commonsLicense, commonsFileName, rightsForLicense, rightsForAudio, licenseTerms, download } from './sources';
import { planSound, sfxLibrary, ensureGeneratedSfx, SFX_CATEGORIES, INTENSITIES } from './sfx';
import { TRANSITION_STYLES } from './edit';
import { tick, startLoops, setRunnerState, upcomingSlots, explain, ACTIVE, phase, afterStage, zonedToUtc, ROLE, LOCAL_WORKER, applyProcessing } from './runner';
import { storageConfig, testStorage, offsiteBackup, listObjects, fetchBackup, presign } from './objstore';
import { lifecycle, LIFECYCLE } from './lifecycle';
import { notifyEvent, sendEmail, NOTIFY_KINDS } from './notify';
import { retentionPlan, applyRetention, storageUsage } from './retention';
import { readiness } from './readiness';
import { autonomyChecklist, setAutonomy } from './autonomy';
import { startAcceptance, acceptanceRuns } from './acceptance';
import { youtubeStatus, authUrl, exchangeCode, disconnect, videos, analytics } from './youtube';
import { applyPronunciations, analyzeScript, tokens, toSrt, toVtt } from './text';

const app = express();
const PORT = Number(process.env.LV_PORT || 3199);
const HOST = process.env.LV_HOST || '127.0.0.1';
const UI_DIR = process.env.LV_UI_DIR || path.join(process.cwd(), 'out');
// The Next dev server (UI on :3000) may call the service only when explicitly running in dev mode.
const DEV_ORIGINS = process.env.LV_DEV === '1' ? ['http://localhost:3000', 'http://127.0.0.1:3000'] : [];

// Exposed deployments (cloud coordinator) require an admin token; loopback-only desktop use does not.
// LV_REQUIRE_AUTH=1 forces the admin-token check even on loopback (used to test a cloud deployment locally).
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'].includes(HOST) && process.env.LV_REQUIRE_AUTH !== '1';
const ADMIN = process.env.LV_ADMIN_TOKEN || '';
if (!LOOPBACK && ADMIN.length < 24) { console.error('LV_FATAL Refusing to listen on a public interface without LV_ADMIN_TOKEN (24+ chars)'); process.exit(1); }
// Behind a TLS reverse proxy on the same host (Caddy), trust it for the client IP and https scheme.
if (process.env.LV_TRUST_PROXY === '1') app.set('trust proxy', 'loopback');
const authFails = new Map<string, { n: number; until: number }>();
const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
app.use((req, res, next) => {
  // Desktop (loopback) needs no login. Public deployments: every route except health/readiness, the worker
  // protocol (its own token) and the OAuth callback (one-time state) requires the admin token.
  if (LOOPBACK || ['/api/health', '/api/ready', '/api/youtube/callback'].includes(req.path) || req.path.startsWith('/api/worker/')) return next();
  const ip = req.ip || 'unknown', f = authFails.get(ip);
  if (f && f.until > Date.now() && f.n >= 10) return res.status(429).json({ error: 'Too many failed sign-in attempts — try again in 15 minutes' });
  const [type, val] = String(req.headers.authorization || '').split(' ');
  const ok = (type === 'Bearer' && safeEq(val || '', ADMIN)) || (type === 'Basic' && safeEq(Buffer.from(val || '', 'base64').toString().split(':').slice(1).join(':'), ADMIN));
  if (ok) { authFails.delete(ip); return next(); }
  if (type) authFails.set(ip, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 15 * 60_000 });
  res.setHeader('WWW-Authenticate', 'Basic realm="Luxury Vault"');
  res.status(401).json({ error: 'Authentication required' });
});

// CSRF guard: browsers attach Origin to cross-site requests; only our own origin (or the dev server) may mutate.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && DEV_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Filename, X-Meta, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  // Compare hosts, not schemes: behind a TLS proxy the browser origin is https:// while this service sees http.
  const sameHost = (() => { try { return new URL(origin || '').host === req.headers.host; } catch { return false; } })();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && !sameHost && !DEV_ORIGINS.includes(origin)) return res.status(403).json({ error: 'Cross-origin request refused' });
  next();
});
app.use('/api/assets/upload', express.raw({ type: () => true, limit: '4gb' }));
app.use(express.json({ limit: '5mb' }));

const h = (fn: (req: Request, res: Response) => any) => async (req: Request, res: Response, _next: NextFunction) => {
  try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); }
  catch (e: any) { res.status(e.status || 400).json({ error: e.message }); }
};
const notFound = (what: string) => Object.assign(new Error(`${what} not found`), { status: 404 });
const story = (id: string) => docs.get('story', id) || (() => { throw notFound('Story'); })();
const P = (req: Request, k: string) => String(req.params[k]);

// ---------------------------------------------------------------- system
let toolCache: any = null;
const getTools = async () => (toolCache ??= await tools());

const slim = (x: any) => ({ id: x.id, format: x.format === 'longform' ? 'longform' : 'short', title: x.package?.title || x.title, status: x.status, phase: phase(x, jobs.list({ storyId: x.id, limit: 1 })[0]), category: x.category, slot: x.slot, score: x.score, stage: nextStage(x), thumbnail: x.package?.thumbnail || x.research?.sources?.find((s: any) => s.image)?.image || null, publication: x.publication, blockedReason: x.blockedReason, qc: x.qc?.[0] ? { verdict: x.qc[0].verdict, score: x.qc[0].score } : null, updatedAt: x.updatedAt, createdAt: x.createdAt });

app.get('/api/health', h(() => ({ ok: true, app: 'luxury-vault', version: require('../../package.json').version, role: ROLE, ...(LOOPBACK ? { pid: process.pid, dataDir: DATA_DIR } : {}) })));
// Readiness: can this instance actually do its job right now (database writable, disk space, tools for its role)?
app.get('/api/ready', h(async (_req, res) => {
  const checks: Record<string, any> = {};
  try { kv.set('ready_probe', { at: Date.now() }); checks.database = 'ok'; } catch (e: any) { checks.database = `error: ${e.message}`; }
  try { const st = statfsSync(DATA_DIR); const freeGb = (st.bavail * st.bsize) / 1e9; checks.diskFreeGb = +freeGb.toFixed(1); if (freeGb < 2) checks.disk = 'low'; } catch { checks.disk = 'unknown'; }
  if (ROLE === 'all' || ROLE === 'worker') { const t = await getTools(); checks.ffmpeg = t.ffmpeg ? 'ok' : 'missing'; checks.textRenderer = t.textRenderer ? 'ok' : 'missing'; checks.kokoro = kokoroStatus().installed ? 'ok' : 'missing'; }
  const ok = checks.database === 'ok' && checks.disk !== 'low' && checks.ffmpeg !== 'missing' && checks.textRenderer !== 'missing';
  if (!ok) res.status(503);
  return { ok, role: ROLE, checks };
}));

app.get('/api/overview', h(async () => {
  const all = docs.list('story');
  const s = getSettings();
  const allJobs = jobs.list({ limit: 300 });
  const today = new Date().toISOString().slice(0, 10);
  return {
    runner: { state: s.runner.state, nextSlot: upcomingSlots()[0] || null, approval: s.runner.approval },
    counts: { ...Object.fromEntries(['idea', 'in_production', 'awaiting_approval', 'approved', 'blocked', 'published', 'uploaded', 'dry_run'].map(k => [k, all.filter(x => x.status === k).length])), problems: problemCount() },
    rendersToday: allJobs.filter(j => j.kind === 'render' && j.status === 'done' && j.finished_at?.startsWith(today)).length,
    queue: { queued: allJobs.filter(j => j.status === 'queued').length, running: allJobs.filter(j => j.status === 'running').length, failed24h: allJobs.filter(j => j.status === 'failed' && Date.now() - Date.parse(j.finished_at || j.created_at) < 864e5).length },
    pipeline: STAGES.map(st => ({ stage: st, count: all.filter(x => x.status === 'in_production' && nextStage(x) === st).length })),
    upcoming: all.filter(x => x.slot && ACTIVE.includes(x.status)).sort((a, b) => Date.parse(a.slot) - Date.parse(b.slot)).slice(0, 6).map(slim),
    attention: all.filter(x => x.status === 'blocked' || x.status === 'awaiting_approval').slice(0, 6).map(slim),
    recentPublished: all.filter(x => x.status === 'published').slice(0, 4).map(slim),
    activity: events.list({ limit: 12 }),
    workers: docs.list('worker').map(w => ({ ...w, stale: Date.now() - Date.parse(w.lastSeen) > 60_000 })),
    system: { llm: await llmStatus(), youtube: youtubeStatus(), tools: await getTools(), spendMonthUsd: +monthSpend().toFixed(2), budgetUsd: s.runner.monthlyBudgetUsd, pexels: !!getSecret('PEXELS_API_KEY'), publishMode: s.publishing.mode, privacy: s.publishing.privacy, maxUploadsPerDay: s.publishing.maxUploadsPerDay },
    // Same lifecycle function as the Calendar, so both screens always agree.
    lifecycle: all.reduce((m: Record<string, number>, st) => { const lc = lifecycle(st, allJobs.filter(j => j.story_id === st.id), s.runner.state); m[lc] = (m[lc] || 0) + 1; return m; }, {}),
    lifecycleLabels: LIFECYCLE,
    failedJobs: allJobs.filter(j => j.status === 'failed').slice(0, 5).map(j => ({ id: j.id, kind: j.kind, storyId: j.story_id, title: docs.get('story', j.story_id)?.title || j.story_id, error: j.error, errorClass: j.error_class, at: j.finished_at })),
    analytics: (() => { const c = channelSummary(7) as any; return c.synced ? { lastSync: c.lastSync, views7: c.totals.views, subs7: c.totals.subscribersGained.value - c.totals.subscribersLost.value, subscribers: c.channel?.subscriberCount ?? null } : { lastSync: null }; })(),
    providers: providerOverview().map(p => ({ id: p.id, name: p.name, configured: p.configured, enabled: p.enabled, status: p.health?.status || (p.configured ? 'untested' : 'not_configured'), at: p.health?.at || null })),
    storage: cachedStorage(),
    notifications: { unread: docs.list('notification').filter(n => !n.read).length },
    readiness: (await cachedReadiness()).summary,
    missedSlots: all.filter(x => x.missedSlots?.length).flatMap(x => x.missedSlots.map((at: string) => ({ id: x.id, title: x.package?.title || x.title, at, slot: x.slot || null }))).filter(m => Date.now() - Date.parse(m.at) < 14 * 864e5).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5),
    publishing: all.filter(x => x.publication).sort((a, b) => String(b.publication.at || b.updatedAt).localeCompare(String(a.publication.at || a.updatedAt))).slice(0, 5).map(x => ({ id: x.id, title: x.package?.title || x.title, status: x.publication.status, at: x.publication.at || x.updatedAt, videoId: x.publication.videoId || null })),
    retrying: allJobs.filter(j => j.status === 'queued' && j.attempts > 0 && j.error).slice(0, 5).map(j => ({ id: j.id, kind: j.kind, storyId: j.story_id, attempts: j.attempts, max: j.max_attempts, error: j.error, notBefore: j.not_before })),
    alerts: docs.list('notification').slice(0, 5).map(n => ({ id: n.id, title: n.title, message: n.message, mac: n.mac, email: n.email, at: n.createdAt })),
    cloud: { mode: (s.cloud as any).mode, role: ROLE, workersPaused: (s.cloud as any).workersPaused, externalAiKill: !!(s.llm as any).externalKill },
    autonomy: { enabled: !!(s as any).autonomy?.enabled, where: ROLE === 'all' ? 'this Mac' : 'cloud server' },
  };
}));
let storageCache: any = null;
function cachedStorage() {
  if (!storageCache || Date.now() - storageCache.t > 10 * 60_000) { const plan = retentionPlan(); storageCache = { t: Date.now(), v: { ...storageUsage(), retentionDays: plan.days, retentionAuto: getSettings().runner.retentionAuto, removable: plan.candidates.length, removableBytes: plan.bytes } }; }
  return storageCache.v;
}
let readyCache: any = null;
async function cachedReadiness() { if (!readyCache || Date.now() - readyCache.t > 60_000) readyCache = { t: Date.now(), v: await readiness() }; return readyCache.v; }
app.get('/api/readiness', h(async () => { readyCache = null; return cachedReadiness(); }));

app.get('/api/settings', h(() => getSettings()));
app.patch('/api/settings', h(req => updateSettings(req.body)));
app.get('/api/secrets', h(() => secretStatus()));
app.put('/api/secrets/:key', h(req => {
  const key = P(req, 'key') as any;
  if (!SECRET_KEYS.includes(key)) throw new Error('Unknown secret');
  setSecret(key, (req.body.value || '').trim() || null);
  events.log('info', 'settings', `Secret ${key} ${req.body.value ? 'updated' : 'removed'}`);
  return secretStatus();
}));

app.get('/api/diagnostics', h(async () => {
  toolCache = null;
  const dbFile = path.join(DATA_DIR, 'vault.db');
  return {
    tools: await getTools(), kokoro: kokoroStatus(), llm: await llmStatus(), youtube: youtubeStatus(), secrets: secretStatus(),
    storage: { dataDir: DATA_DIR, dbBytes: existsSync(dbFile) ? statSync(dbFile).size : 0, mediaDir: MEDIA_DIR },
    host: { hostname: os.hostname(), platform: `${os.platform()} ${os.release()}`, cpus: os.cpus().length, memGb: +(os.totalmem() / 1e9).toFixed(1), freeMemGb: +(os.freemem() / 1e9).toFixed(1), uptimeH: +(os.uptime() / 3600).toFixed(1), node: process.version },
    server: { port: PORT, host: HOST, pid: process.pid, logFile: process.env.LV_LOG_FILE || null },
    recentErrors: events.list({ level: 'error', limit: 15 }),
  };
}));

app.post('/api/backup', h(() => {
  const dir = path.join(DATA_DIR, 'backups'); mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `vault-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  backup(file);
  events.log('success', 'ops', `Backup written: ${path.basename(file)}`);
  return { file, bytes: statSync(file).size };
}));
app.post('/api/backups/restore', h(req => {
  const file = scheduleRestore(String(req.body.file || ''));
  events.log('warn', 'ops', `Restore scheduled from ${path.basename(file)} — applied on next launch`);
  return { scheduled: true, file: path.basename(file), note: 'Quit and reopen Luxury Vault to apply the restore. The current database is kept as a pre-restore backup.' };
}));
app.get('/api/backups', h(() => {
  const dir = path.join(DATA_DIR, 'backups');
  return existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.db')).map(f => ({ file: f, path: path.join(dir, f), bytes: statSync(path.join(dir, f)).size, at: statSync(path.join(dir, f)).mtime })).reverse() : [];
}));

// ---------------------------------------------------------------- runner
app.get('/api/runner', h(() => {
  const s = getSettings();
  const all = docs.list('story');
  const slotStories = new Map(all.filter(x => x.slot && !['published', 'archived'].includes(x.status)).map(x => [x.slot, x]));
  const allJobs = jobs.list({ limit: 500 });
  return {
    settings: s.runner, goals: s.goals,
    slots: (['short', 'longform'] as const).flatMap(f => upcomingSlots(new Date(), 7, f).map(d => ({ d, f }))).sort((a, b) => +a.d - +b.d).map(({ d, f }) => { const st = slotStories.get(d.toISOString()); return { at: d.toISOString(), format: f, story: st ? slim(st) : null, productionStartsAt: new Date(d.getTime() - s.runner.prepHours * 36e5).toISOString() }; }),
    queue: all.filter(x => [...ACTIVE, 'blocked'].includes(x.status)).map(x => ({
      ...slim(x), reason: explain(x),
      stages: STAGES.map(st => { const j = allJobs.find(j => j.story_id === x.id && j.kind === st); return { stage: st, done: hasOutput(x, st), job: j ? { id: j.id, status: j.status, progress: j.progress, error: j.error, attempts: j.attempts, detail: j.detail } : null }; }),
    })),
    systemJobs: allJobs.filter(j => j.story_id === '_system').slice(0, 5),
    alerts: events.list({ level: 'error', limit: 10 }),
    audit: [...events.list({ scope: 'runner', limit: 40 }), ...events.list({ scope: 'settings', limit: 10 })].sort((a, b) => b.id - a.id).slice(0, 40),
    budget: { monthUsd: +monthSpend().toFixed(2), limitUsd: s.runner.monthlyBudgetUsd, provider: s.llm.provider },
    ideasAvailable: all.filter(x => x.status === 'idea').length,
    youtube: youtubeStatus(),
  };
}));
// Registered before /api/runner/:action, which would otherwise catch "plan-week" and reject it as unknown.
app.post('/api/runner/plan-week', h(() => import('./weekplan').then(async m => { await m.planWithTopics(7); return m.planWeek(); })));
// Plan 7 / 14 / 21 / 30 days: a proposal to review (nothing changes), then approval of the chosen items.
app.post('/api/runner/plan', h(req => import('./weekplan').then(m => m.planWithTopics(Number(req.body?.days), new Date(), Array.isArray(req.body?.exclude) ? req.body.exclude.map(String).slice(0, 500) : []))));
app.post('/api/runner/plan/apply', h(req => {
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length || items.length > 300) throw new Error('items: 1–300 {storyId, slot} required');
  const picks = items.map((i: any) => ({ storyId: String(i?.storyId || ''), slot: String(i?.slot || '') }));
  if (picks.some((p: any) => !p.storyId || Number.isNaN(Date.parse(p.slot)))) throw new Error('every item needs a storyId and a valid slot');
  return import('./weekplan').then(m => m.applyPlan(String(req.body?.planId || 'plan'), picks));
}));
app.post('/api/runner/:action', h(async req => {
  const a = P(req, 'action');
  if (a === 'start' || a === 'resume') { const r = setRunnerState('running'); await tick(); return r; }
  if (a === 'pause') return setRunnerState('paused');
  if (a === 'stop') return setRunnerState('stopped');
  if (a === 'tick') { await tick(); return { ok: true }; }
  throw new Error('Unknown action');
}));

// ---------------------------------------------------------------- stories
app.get('/api/stories', h(req => {
  const { status, q, category, full } = req.query as any;
  let list = docs.list('story', undefined, { archived: String(status || '').split(',').includes('archived') });
  if (status) list = list.filter(x => String(status).split(',').includes(x.status));
  if (category) list = list.filter(x => x.category === category);
  if (q) { const t = String(q).toLowerCase().split(/\s+/).filter(Boolean); list = list.filter(x => t.every(w => `${x.title} ${x.package?.title || ''} ${x.category} ${x.topic || ''}`.toLowerCase().includes(w))); }
  return full ? list : list.map(x => ({ ...slim(x), topic: x.topic, source: x.source, scoreFactors: x.scoreFactors, evergreen: x.evergreen, clusterSize: x.clusterSize, relatedSources: x.relatedSources, pinned: x.pinned, origin: x.origin, angle: x.angle, series: x.series, stats: x.stats }));
}));
app.get('/api/stories/:id', h(req => {
  const st = story(P(req, 'id'));
  return { ...st, jobs: jobs.list({ storyId: st.id }), events: events.list({ storyId: st.id, limit: 80 }), reason: explain(st), nextStage: nextStage(st) };
}));
app.post('/api/stories', h(req => {
  const { title, angle, category, series, format } = req.body;
  if (!title || String(title).trim().length < 6) throw new Error('Title must be at least 6 characters');
  if (format !== undefined && !['short', 'longform'].includes(format)) throw new Error("format must be 'short' or 'longform'");
  const doc = docs.put('story', { status: 'idea', title: String(title).trim(), angle, category: category || 'Lifestyle', series, score: 60, origin: 'manual', scoreFactors: { manual: 1 }, ...(format === 'longform' ? { format: 'longform' } : {}) });
  events.log('info', 'discover', 'Idea added manually', doc.id);
  return doc;
}));
const EDITABLE = ['title', 'angle', 'notes', 'pinned', 'series', 'category', 'sceneOrder', 'trims', 'overlays', 'musicAssetId', 'hookStyle', 'editStyle'];
app.patch('/api/stories/:id', h(req => {
  const st = story(P(req, 'id'));
  const patch = Object.fromEntries(Object.entries(req.body).filter(([k]) => EDITABLE.includes(k)));
  if (st.publication?.videoId && ['sceneOrder', 'trims', 'overlays', 'musicAssetId', 'editStyle'].some(k => k in patch)) throw new Error('Already published');
  if ('musicAssetId' in patch && patch.musicAssetId !== null && patch.musicAssetId !== 'none') {
    const m = docs.get('asset', String(patch.musicAssetId));
    if (!m || m.type !== 'audio' || m.rights !== 'cleared') throw new Error('Music must be a rights-cleared audio asset');
  }
  if ('editStyle' in patch) {
    const e: any = patch.editStyle || {};
    if ((e.sfx && !(INTENSITIES as readonly string[]).includes(e.sfx)) || (e.transitions && !(TRANSITION_STYLES as readonly string[]).includes(e.transitions)) || (e.duck && !['light', 'normal', 'strong'].includes(e.duck))) throw new Error('Invalid edit style');
    patch.editStyle = { ...(st.editStyle || {}), ...e };
  }
  if ('hookStyle' in patch && patch.hookStyle !== null && !(HOOK_STYLES as readonly string[]).includes(String(patch.hookStyle))) throw new Error('Unknown hook style');
  const out = docs.put('story', { id: st.id, ...patch });
  if (['sceneOrder', 'trims', 'overlays', 'musicAssetId', 'editStyle'].some(k => k in patch)) { events.log('info', 'editor', `Timeline edited (${Object.keys(patch).join(', ')}) — render invalidated`, st.id); return invalidateFrom(out, 'render'); }
  return out;
}));
app.post('/api/stories/:id/action', h(async req => {
  const st = story(P(req, 'id'));
  const { action, stage, feedback } = req.body;
  const slot = req.body.slot;
  const log = (m: string, lvl: any = 'info') => events.log(lvl, 'editorial', m, st.id);
  switch (action) {
    case 'start':
      if (!['idea', 'archived'].includes(st.status)) throw new Error('Only ideas can be started');
      docs.put('story', { id: st.id, status: 'in_production', rejected: false, chain: true, productionStartedAt: new Date().toISOString() });
      if (getSettings().runner.state !== 'running') jobs.enqueue(st.id, nextStage(st) || 'research');
      log('Production started manually'); break;
    case 'reject': docs.put('story', { id: st.id, status: 'archived', rejected: true, slot: null }); log('Idea rejected'); break;
    case 'archive': if (st.status === 'published') throw new Error('Published videos cannot be archived'); docs.put('story', { id: st.id, status: 'archived', slot: null }); log('Archived'); break;
    case 'approve':
      // Bound to the render the reviewer saw (body.renderVersion when the UI sends it, else the current one).
      (await import('./review')).approveStory(st.id, Number(req.body?.renderVersion ?? st.renders?.[0]?.version), 'user'); log('Approved for publication', 'success'); break;
    case 'request_changes': {
      if (!feedback) throw new Error('Describe the changes');
      docs.put('story', { id: st.id, status: 'in_production', scripts: st.scripts.map((s: any) => s.version === st.scriptVersion ? { ...s, feedback } : s) });
      const j = jobs.enqueue(st.id, 'script');
      invalidateFrom(docs.get('story', st.id)!, 'voice');
      log(`Changes requested: ${feedback}${j ? ' — script regeneration queued' : ''}`); break;
    }
    case 'unblock': {
      if (st.status !== 'blocked') throw new Error('Story is not blocked');
      // Resume from the stage that blocked (its output may exist but have failed its gate), else the first missing one.
      const ns = STAGES.includes(st.blockedStage) && st.blockedStage !== 'publish' ? st.blockedStage : nextStage(st);
      const last = jobs.list({ storyId: st.id }).find(j => j.kind === ns);
      if (last?.status === 'failed') jobs.retry(last.id);
      const qcFailed = st.qc?.[0] && !st.qc[0].verdict.startsWith('PASS');
      if (qcFailed) invalidateFrom(st, 'qc');
      const back = !qcFailed && ['approved', 'awaiting_approval'].includes(st.blockedFrom) ? st.blockedFrom : 'in_production';
      docs.put('story', { id: st.id, status: back, blockedReason: null });
      if (getSettings().runner.state !== 'running' && back === 'in_production' && !(last?.status === 'failed')) jobs.enqueue(st.id, ns || 'research');
      log('Unblocked — retrying'); break;
    }
    case 'retime_captions': {
      // Long-form: re-align caption timing to the existing narration (no re-voicing), then re-render.
      if (st.publication?.videoId) throw new Error('Already published');
      const al = await (await import('./pipeline')).retimeCaptions(st);
      invalidateFrom(docs.get('story', st.id)!, 'render');
      jobs.enqueue(st.id, 'render', { maxAttempts: getSettings().runner.maxAttempts, priority: 3 });
      docs.put('story', { id: st.id, status: 'in_production', blockedReason: null });
      log(`Captions re-timed (${Math.round(al.matchedPct * 100)}% of words force-aligned) — re-render queued`); break;
    }
    case 'retry_upload': {
      // Owner action for an upload YouTube failed, rejected or never finished processing (it stays on YouTube until you
      // delete it in Studio — the app cannot delete videos). The approval and render are unchanged.
      const p = st.publication;
      if (!p?.videoId || !['failed', 'rejected', 'deleted', 'stuck'].includes(p.processing)) throw new Error('Only a failed, rejected or stuck upload can be retried');
      docs.put('story', { id: st.id, status: 'approved', blockedReason: null, publication: null, publicationHistory: [...(st.publicationHistory || []), { ...p, replacedAt: new Date().toISOString() }] });
      log(`Upload retry requested (previous video ${p.videoId}: ${p.problem || p.processing})`); break;
    }
    case 'rerun': {
      if (!STAGES.includes(stage) || stage === 'publish') throw new Error('Invalid stage');
      if (st.publication?.videoId) throw new Error('Already published');
      if (stage === 'script' && feedback && st.scripts?.length) docs.put('story', { id: st.id, scripts: st.scripts.map((x: any) => x.version === st.scriptVersion ? { ...x, feedback } : x) });
      invalidateFrom(docs.get('story', st.id)!, stage === 'script' ? 'voice' : stage);
      const j = jobs.enqueue(st.id, stage, { maxAttempts: getSettings().runner.maxAttempts });
      if (!j) throw new Error(`A ${stage} job is already queued or running`);
      // A dry run is superseded by any change; real uploads are locked above.
      docs.put('story', { id: st.id, status: 'in_production', blockedReason: null, ...(st.publication?.status === 'dry_run' ? { publication: null } : {}) });
      log(`Re-run ${stage} requested`); break;
    }
    case 'schedule': {
      // A wall-clock time from the Calendar is interpreted in the channel timezone (DST-safe), not this Mac's zone.
      if (req.body.local) {
        const m = String(req.body.local).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
        const [y, mo, d, hh, mi] = (m || []).slice(1).map(Number);
        if (!m || mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate() || hh > 23 || mi > 59) throw new Error('Invalid local time');
        req.body.slot = zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], getSettings().runner.timezone).toISOString();
      }
      const slot = req.body.slot;
      if (slot && Number.isNaN(Date.parse(slot))) throw new Error('Invalid date');
      if (slot && Date.parse(slot) < Date.now()) throw new Error('Slot is in the past');
      const iso = slot ? new Date(slot).toISOString() : null;
      const clash = iso && docs.list('story').find(x => x.id !== st.id && x.slot === iso && !['archived', 'published'].includes(x.status));
      if (clash) throw Object.assign(new Error(`Slot conflict with “${clash.title}”`), { status: 409 });
      if (st.publication?.videoId) throw new Error('Already uploaded; reschedule on YouTube');
      docs.put('story', { id: st.id, slot: iso }); log(iso ? `Scheduled for ${iso}` : 'Unscheduled'); break;
    }
    case 'publish_now': {
      if (st.status !== 'approved') throw new Error('Approve the video first');
      if (getSettings().publishing.mode === 'live' && !youtubeStatus().connected) throw new Error('Connect YouTube first (Cloud & Local Workers → Integrations)');
      if (!st.qc?.[0]?.verdict?.startsWith('PASS') || st.qc[0].renderVersion !== st.renders?.[0]?.version) throw new Error('No passing QC report for the current render');
      if (!st.slot) docs.put('story', { id: st.id, slot: new Date().toISOString() });
      if (!jobs.enqueue(st.id, 'publish', { target: 'local' })) throw new Error('Publish already in progress');
      log('Publish requested'); break;
    }
    default: throw new Error('Unknown action');
  }
  return docs.get('story', st.id);
}));
app.post('/api/stories/:id/claims/:cid', h(req => {
  const st = story(P(req, 'id'));
  const cid = P(req, 'cid');
  const { review, correction } = req.body;
  if (!['approved', 'rejected', 'corrected', 'pending'].includes(review)) throw new Error('Invalid review');
  if (review === 'corrected' && !correction) throw new Error('Correction text required');
  const prev = st.research.claims.find((c: any) => c.id === cid);
  if (!prev) throw notFound('Claim');
  const claims = st.research.claims.map((c: any) => c.id === cid ? { ...c, review, correction: review === 'corrected' ? correction : undefined, reviewedAt: new Date().toISOString() } : c);
  const corrections = review === 'corrected' ? [...(st.research.corrections || []), { claimId: cid, from: prev.text, to: correction, at: new Date().toISOString() }] : st.research.corrections;
  events.log('info', 'research', `Claim ${cid} ${review}`, st.id);
  return docs.put('story', { id: st.id, research: { ...st.research, claims, corrections } });
}));
app.post('/api/stories/:id/script', h(req => saveScriptEdit(story(P(req, 'id')), req.body)));
app.post('/api/stories/:id/script/analyze', h(req => analyzeScript(req.body, { bannedPhrases: getSettings().brand.bannedPhrases, verifiedText: (story(P(req, 'id')).research?.claims || []).filter((c: any) => !['rejected', 'pending'].includes(c.review)).map((c: any) => c.correction || c.text).join(' ') })));
app.post('/api/stories/:id/script/restore', h(req => {
  const st = story(P(req, 'id'));
  if (!st.scripts?.some((s: any) => s.version === req.body.version)) throw notFound('Version');
  docs.put('story', { id: st.id, scriptVersion: req.body.version });
  events.log('info', 'script', `Restored script v${req.body.version}`, st.id);
  return invalidateFrom(docs.get('story', st.id)!, 'voice');
}));
app.post('/api/stories/:id/footage/select', h(req => {
  const st = story(P(req, 'id'));
  const { section, candidateId } = req.body;
  if (!st.footage) throw new Error('Run footage search first');
  const c = st.footage.candidates.find((x: any) => x.id === candidateId);
  if (candidateId && !c) throw notFound('Candidate');
  if (c && c.rights !== 'cleared') throw new Error(`Cannot use footage with rights status “${c.rights}”`);
  if (c?.rejected) throw new Error(`Candidate was rejected: ${c.rejectReason}`);
  const selection = { ...st.footage.selection, [section]: candidateId || null };
  docs.put('story', { id: st.id, footage: { ...st.footage, selection, missing: Object.entries(selection).filter(([, v]) => !v).map(([k]) => +k) } });
  events.log('info', 'footage', `Scene ${+section + 1} footage → ${c?.title || 'brand background'}`, st.id);
  return invalidateFrom(docs.get('story', st.id)!, 'render');
}));
// ---- Professional editor: shot plan, per-shot edits, single-scene footage re-search
app.get('/api/stories/:id/edit', h(req => {
  const st = story(P(req, 'id'));
  const sc = currentScript(st), nar = st.narrations?.[0];
  const shots = editPlan(st);
  const cand = (st.footage?.candidates || []).filter((c: any) => !c.rejected && c.rights === 'cleared').map((c: any) => ({ id: c.id, section: c.section, title: c.title, thumb: c.thumb, kind: c.kind, source: c.source, license: c.license, author: c.author, subject: c.subject, pageUrl: c.pageUrl }));
  return {
    ready: !!shots, missing: !sc ? 'script' : !nar ? 'narration' : !st.footage ? 'footage' : null,
    shots: shots || [], sections: sc && nar ? sectionTimes(sc, nar).map((t, i) => ({ ...t, heading: sc.sections[i].heading, narration: sc.sections[i].narration })) : [],
    scenePlan: st.footage && sc ? (st.footage.scenePlan && st.footage.scriptVersion === sc.version ? st.footage.scenePlan : scenePlan(st, sc, st.footage.candidates, st.footage.selection)) : [],
    candidates: cand, edits: st.editPlan?.edits || {}, motions: MOTIONS, transitions: TRANSITIONS, transitionStyles: TRANSITION_STYLES, intensities: INTENSITIES, editStyle: { sfx: st.editStyle?.sfx || getSettings().editor.sfx, transitions: st.editStyle?.transitions || getSettings().editor.transitions, duck: st.editStyle?.duck || getSettings().editor.duck, overridden: Object.keys(st.editStyle || {}) }, musicAssetId: st.musicAssetId ?? null, musicMode: getSettings().editor.music,
  };
}));
app.patch('/api/stories/:id/edit', h(req => {
  const st = story(P(req, 'id'));
  if (st.publication?.videoId) throw new Error('Already published');
  if (req.body.reset) { docs.put('story', { id: st.id, editPlan: { edits: {} } }); events.log('info', 'editor', 'Shot edits reset to the automatic plan — render invalidated', st.id); return invalidateFrom(docs.get('story', st.id)!, 'render'); }
  const plan = editPlan(st) || [];
  // One shot, or the same change applied to a group of shots (e.g. a transition for a whole section).
  const ids: string[] = Array.isArray(req.body.shotIds) ? req.body.shotIds.map(String).slice(0, 40) : [String(req.body.shotId)];
  const { shotIds: _ids, shotId: _id, ...change } = req.body;
  const edits = { ...(st.editPlan?.edits || {}) };
  for (const id of ids) edits[id] = { ...(edits[id] || {}), ...validateEdit(plan.find(x => x.id === id), change, st.footage?.candidates || []) };
  const edit = change;
  docs.put('story', { id: st.id, editPlan: { edits } });
  events.log('info', 'editor', `${ids.length > 1 ? `${ids.length} shots` : `Shot ${ids[0]}`} edited (${Object.keys(edit).join(', ')}) — render invalidated`, st.id);
  return invalidateFrom(docs.get('story', st.id)!, 'render');
}));
// ---- Mac-off acceptance test (run on the deployed server)
app.post('/api/acceptance', h(req => startAcceptance(req.body?.title)));
app.get('/api/acceptance', h(() => acceptanceRuns()));
// ---- Autonomous Mode
app.get('/api/resources', h(() => import('./resources').then(m => m.snapshot())));
app.get('/api/ai/duplicates', h(() => import('./llm').then(m => m.duplicateCalls())));
app.get('/api/monetization', h(req => import('./monetization').then(m => m.monetization(req.query.force === '1'))));
// AI Command Center
app.post('/api/assistant', h(req => import('./assistant').then(m => m.ask(String(req.body?.message || ''), req.body?.conversationId ? String(req.body.conversationId) : undefined))));
app.get('/api/assistant', h(() => import('./assistant').then(m => m.conversations())));
app.get('/api/assistant/:id', h(req => { const c = docs.get('chat', P(req, 'id')); if (!c) throw Object.assign(new Error('Conversation not found'), { status: 404 }); return c; }));
// Clipping Studio
app.get('/api/clips', h(() => import('./clips').then(m => m.clipRuns())));
app.post('/api/clips', h(req => import('./clips').then(m => m.startClipRun(String(req.body?.assetId || ''), req.body?.attest === true))));
app.post('/api/clips/:run/:clip', h(req => { const a = String(req.body?.action); if (!['approve', 'reject'].includes(a)) throw new Error('action must be approve or reject'); return import('./clips').then(m => m.reviewClip(P(req, 'run'), P(req, 'clip'), a as any)); }));
app.get('/api/self-check', h(() => import('./diagnostics').then(m => m.diagnostics())));
app.get('/api/qc/reviewers', h(() => import('./reviewers').then(m => m.reviewerOptions())));
// Small, real test review (text only, ~1 request) to confirm the provider answers in the required format.
app.post('/api/qc/reviewers/:id/test', h(async req => {
  const m = await import('./reviewers');
  const id = P(req, 'id');
  const fake: any = { id: '_reviewer_test', title: 'Test', research: { entity: 'Rolex Datejust 41', claims: [{ review: 'approved', text: 'The Rolex Datejust 41 has a 41 mm case.' }] } };
  const sc = { hook: 'What makes the Datejust 41 a classic?', sections: [{ heading: 'Case', narration: 'Its 41 mm case was introduced in 1903.' }], ending: 'Follow for more.' };
  const prev = (getSettings().qc as any).textReviewers;
  if (!m.reviewerOptions().some((o: any) => o.id === id)) throw Object.assign(new Error('Unknown provider'), { status: 404 });
  const [rev] = await m.runTextReviews(fake, sc, [], (pr: string, o: any) => import('./llm').then(l => l.llmJson(pr, { ...o, storyId: undefined })), [id]);
  return { ...rev, provider: id, note: 'Test script contains one unsupported date (1903) — a good reviewer flags it.', selectedReviewers: prev };
}));
app.get('/api/autonomy', h(() => autonomyChecklist()));
app.post('/api/autonomy', h(req => { const { enabled, approval } = req.body; if (typeof enabled !== 'boolean') throw new Error('enabled (true/false) required'); if (approval && !APPROVAL_RULES.includes(approval)) throw new Error(`approval must be one of ${APPROVAL_RULES.join(', ')}`); return setAutonomy(enabled, approval); }));
app.get('/api/audit', h(req => events.list({ limit: Math.min(500, Number(req.query.limit) || 200) }).filter(e => ['settings', 'autonomy', 'ops', 'publish', 'ai', 'health', 'storage', 'editorial'].includes(e.scope) || /publish|upload|Kill switch|budget/i.test(e.message))));
// ---- AI providers: real status, real connection tests, model discovery, task routing
app.get('/api/providers', h(() => {
  const l = getSettings().llm as any;
  // routes: what the router would do right now for each task, with a reason for every provider considered.
  return { providers: providerOverview(), routes: Object.fromEntries(TASKS.map(t => { const r = route(t); return [t, { setting: l.routes?.[t] || 'default', routing: l.routing?.[t] || {}, private: PRIVATE_TASK[t], chain: r.chain, decisions: r.decisions, strategy: r.strategy }]; })),
    defaultProvider: l.provider, fallback: l.fallback, allowPaidFallback: !!l.allowPaidFallback, freeOnly: l.freeOnly !== false, externalKill: !!l.externalKill, timeoutSec: l.timeoutSec, maxRetries: l.maxRetries,
    budget: { monthUsd: +monthSpend().toFixed(4), limitUsd: getSettings().runner.monthlyBudgetUsd, perVideoUsd: getSettings().runner.perVideoBudgetUsd } };
}));
const providerParam = (req: Request) => { const p = P(req, 'id') as Provider; if (!(PROVIDERS as readonly string[]).includes(p)) throw notFound('Provider'); return p; };
app.get('/api/providers/decisions', h(() => recentDecisions(40)));
app.post('/api/providers/:id/cooldown/clear', h(req => { const p = providerParam(req); kv.set(`provider_cooldown_${p}`, null); return { ok: true }; }));
app.post('/api/providers/:id/test', h(async req => { const r = await testProvider(providerParam(req)); events.log(r.ok ? 'success' : 'warn', 'ai', `Connection test ${r.provider}: ${r.status}${r.error ? ` — ${r.error}` : ''}`); return r; }));
app.get('/api/providers/:id/models', h(async req => ({ models: await listModels(providerParam(req)) })));
app.get('/api/sfx', h(async () => { await ensureGeneratedSfx(); return sfxLibrary(); }));
app.get('/api/stories/:id/sound', h(async req => {
  const st = story(P(req, 'id'));
  const shots = editPlan(st); const nar = st.narrations?.[0];
  if (!shots || !nar) return { ready: false, cues: [], silences: [], skipped: [] };
  await ensureGeneratedSfx();
  const intensity = st.editStyle?.sfx || getSettings().editor.sfx;
  return { ready: true, ...planSound(st, shots, nar.duration, intensity), edits: st.soundPlan?.edits || {}, mutedShots: st.soundPlan?.mutedShots || [] };
}));
app.patch('/api/stories/:id/sound', h(req => {
  const st = story(P(req, 'id'));
  if (st.publication?.videoId) throw new Error('Already published');
  const sp = { edits: { ...(st.soundPlan?.edits || {}) }, mutedShots: [...(st.soundPlan?.mutedShots || [])] };
  const b = req.body;
  if (b.reset) { sp.edits = {}; sp.mutedShots = []; }
  else if (b.shotId && 'muted' in b) sp.mutedShots = b.muted ? [...new Set([...sp.mutedShots, String(b.shotId)])] : sp.mutedShots.filter(x => x !== b.shotId);
  else if (b.cueId) {
    const e: any = {};
    if (b.removed === true) e.removed = true;
    for (const [k, lo, hi] of [['gainDb', -40, 0], ['t', 0, 600], ['duration', 0.1, 30]] as const) if (k in b) { const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`${k} must be between ${lo} and ${hi}`); e[k] = v; }
    if (!Object.keys(e).length) throw new Error('Nothing to change');
    sp.edits[String(b.cueId)] = { ...(sp.edits[String(b.cueId)] || {}), ...e };
  } else throw new Error('Specify cueId, shotId or reset');
  docs.put('story', { id: st.id, soundPlan: sp });
  events.log('info', 'editor', 'Sound design edited — render invalidated', st.id);
  return invalidateFrom(docs.get('story', st.id)!, 'render');
}));
app.post('/api/stories/:id/preview', h(async req => {
  const st = story(P(req, 'id'));
  if (!editPlan(st)) throw new Error('Preview needs narration and footage');
  const start = Number(req.body.start), end = Number(req.body.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 15) throw new Error('Preview a range of up to 15 seconds');
  return renderStage(st, () => {}, { preview: { start, end } });
}));
app.post('/api/stories/:id/footage/rescan', h(req => {
  const st = story(P(req, 'id'));
  const section = Number(req.body.section);
  const sc = currentScript(st);
  if (!st.footage || !sc || st.footage.scriptVersion !== sc.version) throw new Error('Run the full footage search for the current script first');
  if (!Number.isInteger(section) || section < 0 || section >= sc.sections.length) throw new Error('Unknown scene');
  if (st.publication?.videoId) throw new Error('Already published');
  docs.put('story', { id: st.id, footageRescan: section });
  const j = jobs.enqueue(st.id, 'footage', { target: 'local', maxAttempts: getSettings().runner.maxAttempts });
  if (!j) throw new Error('A footage job is already queued or running for this story');
  events.log('info', 'footage', `Scene ${section + 1} footage re-search queued (narration and other scenes untouched)`, st.id);
  return j;
}));
app.post('/api/stories/:id/youtube-demand', h(async req => {
  const st = story(P(req, 'id'));
  const q = String(req.body.query || st.research?.entity || st.title.split(/\s+/).slice(0, 7).join(' ')).slice(0, 120);
  const d = await youtubeDemand(q);
  if (!d.measured) throw new Error(d.reason);
  docs.put('story', { id: st.id, ytDemand: d });
  events.log('info', 'research', `YouTube demand for “${q}”: median ${d.medianViews} views across ${d.sample} comparable Shorts (reference only)`, st.id);
  return d;
}));
app.get('/api/youtube/quota', h(() => ({ ...youtubeQuota(), searchLimit: YT_SEARCH_DAILY_LIMIT, note: 'Local count of YouTube Data API usage today (Pacific time). search = 100 units, videos.list = 1 unit.' })));
app.post('/api/batch/plan', h(async req => planBatch({ count: Number(req.body.count) || 5, useYoutube: !!req.body.useYoutube })));
app.post('/api/batch/start', h(req => {
  const items: { storyId: string; hookStyle?: string }[] = Array.isArray(req.body.concepts) ? req.body.concepts.slice(0, 10) : [];
  if (!items.length) throw new Error('No concepts to start');
  const started: string[] = [];
  for (const it of items) {
    const st = docs.get('story', String(it.storyId));
    if (!st || st.status !== 'idea') continue;
    docs.put('story', { id: st.id, status: 'in_production', rejected: false, chain: true, productionStartedAt: new Date().toISOString(), hookStyle: HOOK_STYLES.includes(it.hookStyle as any) ? it.hookStyle : null, batchId: req.body.batchId || null });
    if (getSettings().runner.state !== 'running') jobs.enqueue(st.id, 'research');
    events.log('info', 'editorial', `Production started from batch plan (hook style: ${it.hookStyle || 'default'})`, st.id);
    started.push(st.id);
  }
  return { started };
}));
// ---- Licensed music beds (Wikimedia Commons, license verified server-side before import)
app.get('/api/music/search', h(async req => {
  const q = String(req.query.q || 'cinematic ambient music').slice(0, 80);
  const items = await commonsSearch(q, 16, 'audio');
  const sfx = req.query.kind === 'sfx';
  const known = new Set(docs.list('asset').map(a => a.originUrl));
  return items.map(i => ({ ...i, rights: rightsForAudio(i.license), terms: licenseTerms(i.license), imported: known.has(i.downloadUrl) }))
    .filter(i => (sfx ? (i.duration || 0) > 0.05 && (i.duration || 0) <= 180 : (i.duration || 0) >= 45) && (i.bytes || 0) <= 25e6);
}));
app.post('/api/music/import', h(async req => {
  const file = commonsFileName(String(req.body.file || ''));
  if (!file || /[\/\\]/.test(file)) throw new Error('Unknown file');
  const lic = await commonsLicense(file);
  if (!lic) throw new Error('Could not verify the license on Wikimedia Commons');
  if (rightsForAudio(lic.license) !== 'cleared') throw new Error(`License “${lic.license}” is not cleared for audio on this channel${/sa/i.test(lic.license) ? ' (ShareAlike would apply to the whole video)' : ''}`);
  const kind = req.body.kind === 'sfx' ? 'sfx' : 'music';
  const category = String(req.body.category || 'ambience');
  if (kind === 'sfx' && !(SFX_CATEGORIES as readonly string[]).includes(category)) throw new Error('Unknown effect category');
  const hit = (await commonsSearch(`"${file.replace(/\.\w+$/, '')}"`, 5, 'audio')).find(i => i.file === file);
  if (!hit) throw new Error('File not found on Commons');
  const existing = docs.list('asset').find(a => a.originUrl === hit.downloadUrl);
  if (existing) return { asset: existing, duplicate: true };
  if ((hit.bytes || 0) > 25e6) throw new Error('File too large (25 MB limit)');
  const dir = path.join(MEDIA_DIR, 'library'); mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `music-${uid()}${path.extname(file).toLowerCase() || '.ogg'}`);
  await download(hit.downloadUrl, dest);
  const acquisition = { method: 'official API download', pageUrl: lic.url, downloadUrl: hit.downloadUrl, creator: lic.artist, license: lic.license, terms: licenseTerms(lic.license), attribution: `“${hit.title}” by ${lic.artist} — ${lic.license} (${lic.url})`, retrievedAt: new Date().toISOString() };
  const { asset, duplicate } = await registerAsset(dest, { title: hit.title, type: 'audio', source: 'wikimedia', license: lic.license, attribution: lic.artist, sourceUrl: lic.url, originUrl: hit.downloadUrl, tags: kind === 'sfx' ? ['sfx', category] : ['music'], rights: 'cleared', acquisition });
  events.log('success', 'assets', `${kind === 'sfx' ? `Sound effect (${category})` : 'Music'} imported: “${hit.title}” (${lic.license}, by ${lic.artist})`);
  return { asset, duplicate };
}));
app.post('/api/stories/:id/footage/candidate', h(req => {
  const st = story(P(req, 'id'));
  const { candidateId, reject, reason, clipStart } = req.body;
  if (!st.footage) throw new Error('Run footage search first');
  const c = st.footage.candidates.find((x: any) => x.id === candidateId);
  if (!c) throw notFound('Candidate');
  const patch: any = {};
  if (reject !== undefined) Object.assign(patch, reject ? { rejected: true, rejectReason: String(reason || 'Rejected by editor').slice(0, 200), rejectedBy: 'user' } : { rejected: false, rejectReason: null, rejectedBy: null });
  if (clipStart !== undefined) { const v = Number(clipStart); if (!Number.isFinite(v) || v < 0 || (c.duration && v > c.duration - 1)) throw new Error('Clip start outside the clip'); patch.clipStart = +v.toFixed(1); }
  const candidates = st.footage.candidates.map((x: any) => x.id === candidateId ? { ...x, ...patch } : x);
  const selection = { ...st.footage.selection };
  if (patch.rejected) for (const k of Object.keys(selection)) if (selection[k] === candidateId) selection[k] = null;
  docs.put('story', { id: st.id, footage: { ...st.footage, candidates, selection, missing: Object.entries(selection).filter(([, v]) => !v).map(([k]) => +k) } });
  events.log('info', 'footage', patch.rejected ? `Rejected “${c.title}”: ${patch.rejectReason}` : clipStart !== undefined ? `Clip start for “${c.title}” set to ${patch.clipStart}s` : `Restored “${c.title}”`, st.id);
  return invalidateFrom(docs.get('story', st.id)!, 'render');
}));
// Edit caption wording (timing is kept from the narration); the render is invalidated so captions are re-burned.
app.post('/api/stories/:id/captions', h(req => {
  const st = story(P(req, 'id'));
  const nar = st.narrations?.[0];
  if (!nar) throw new Error('No narration yet');
  if (st.publication?.videoId) throw new Error('Already uploaded');
  const { index, text, highlight } = req.body;
  const cue = nar.cues[Number(index)];
  if (!cue) throw notFound('Caption');
  if (typeof text !== 'string' || !text.trim() || text.length > 80) throw new Error('Caption text must be 1–80 characters');
  const cues = nar.cues.map((c: any, i: number) => i === Number(index) ? { ...c, text: text.trim(), highlight: highlight === undefined ? c.highlight : (highlight || null), edited: true } : c);
  writeFileSync(mediaPath(nar.srt), toSrt(cues)); if (nar.vtt) writeFileSync(mediaPath(nar.vtt), toVtt(cues));
  docs.put('story', { id: st.id, narrations: [{ ...nar, cues }] });
  events.log('info', 'captions', `Caption ${Number(index) + 1} edited`, st.id);
  return invalidateFrom(docs.get('story', st.id)!, 'render');
}));
app.post('/api/stories/:id/package', h(req => {
  const st = story(P(req, 'id'));
  if (!st.package) throw new Error('No package yet');
  if (st.publication?.videoId) throw new Error('Already uploaded; edit metadata on YouTube');
  const { title, description, thumbnail, hashtags, tags, categoryId, madeForKids, containsSyntheticMedia } = req.body;
  if (tags !== undefined && (!Array.isArray(tags) || tags.some((t: any) => typeof t !== 'string') || tags.join(',').length > 500)) throw new Error('Tags must be text and total at most 500 characters');
  if (categoryId !== undefined && !/^\d{1,2}$/.test(String(categoryId))) throw new Error('Invalid YouTube category');
  if (title !== undefined && (title.length < 5 || title.length > 100)) throw new Error('Title must be 5–100 characters');
  if (thumbnail && !st.package.thumbnails.some((t: any) => t.file === thumbnail)) throw new Error('Unknown thumbnail');
  events.log('info', 'package', 'Publishing package edited', st.id);
  return docs.put('story', { id: st.id, package: { ...st.package, ...(title !== undefined && { title }), ...(description !== undefined && { description }), ...(thumbnail && { thumbnail }), ...(hashtags && { hashtags }), ...(tags && { tags }), ...(categoryId !== undefined && { categoryId: String(categoryId) }), ...(madeForKids !== undefined && { madeForKids: !!madeForKids }), ...(containsSyntheticMedia !== undefined && { containsSyntheticMedia: !!containsSyntheticMedia }), reviewedAt: new Date().toISOString() } });
}));

// ---------------------------------------------------------------- jobs
app.get('/api/jobs', h(req => {
  const titles = new Map(docs.list('story', undefined, { archived: true }).map(s => [s.id, s.package?.title || s.title]));
  return jobs.list({ status: req.query.status as string, limit: 300 }).map(j => ({ ...j, storyTitle: titles.get(j.story_id) || (j.story_id === '_system' ? 'System' : 'Deleted story') }));
}));
app.post('/api/jobs/:id/:action', h(req => {
  const id = P(req, 'id'), action = P(req, 'action');
  const ok = action === 'retry' ? jobs.retry(id) : action === 'cancel' ? jobs.cancel(id) : action === 'pause' ? jobs.pause(id) : action === 'resume' ? jobs.resume(id)
    : action === 'priority' ? jobs.setPriority(id, Number(req.body?.priority)) : (() => { throw new Error('Unknown action'); })();
  if (!ok) throw new Error(action === 'retry' ? 'Only failed/cancelled jobs with no live duplicate can be retried' : action === 'pause' ? 'Only queued jobs can be paused (a running job can be cancelled)' : action === 'resume' ? 'Job is not paused' : action === 'priority' ? 'Priority can be changed on queued or paused jobs' : 'Job is not active');
  const j = jobs.get(id)!;
  if (action === 'retry') { const st = docs.get('story', j.story_id); if (st?.status === 'blocked') docs.put('story', { id: st.id, status: 'in_production', blockedReason: null }); }
  events.log('info', 'jobs', `Job ${j.kind} ${action}`, j.story_id === '_system' ? undefined : j.story_id);
  return j;
}));
app.post('/api/discover', h(() => { const j = jobs.enqueue('_system', 'discover'); if (!j) throw new Error('Discovery is already queued or running'); return j; }));

// ---------------------------------------------------------------- assets
app.get('/api/assets', h(() => docs.list('asset')));
app.post('/api/assets/upload', h(async req => {
  const name = path.basename(decodeURIComponent(String(req.headers['x-filename'] || 'upload.bin'))).replace(/[^\w.\- ]/g, '_');
  const meta = JSON.parse(decodeURIComponent(String(req.headers['x-meta'] || '%7B%7D')));
  const ext = path.extname(name).toLowerCase();
  const type = ['.mp4', '.mov', '.m4v', '.webm'].includes(ext) ? 'video' : ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? 'image' : ['.mp3', '.m4a', '.wav', '.aac', '.aiff'].includes(ext) ? 'audio' : null;
  if (!type) throw new Error('Unsupported file type (video, image or audio only)');
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('Empty upload');
  const dir = path.join(MEDIA_DIR, 'library'); mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${uid()}-${name}`);
  writeFileSync(dest, req.body);
  let thumbnail: string | undefined;
  if (type === 'video') { const t = dest + '.jpg'; try { await run('ffmpeg', ['-hide_banner', '-y', '-ss', '1', '-i', dest, '-frames:v', '1', '-vf', 'scale=480:-2', t]); thumbnail = mediaUrl(t); } catch { /* no thumb */ } }
  const r = await registerAsset(dest, { title: meta.title || name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' '), type, source: 'upload', license: meta.license || 'Owned', rights: 'cleared', attribution: meta.attribution || 'Owner', tags: meta.tags?.length ? meta.tags : tokens(name), thumbnail });
  events.log(r.duplicate ? 'warn' : 'success', 'assets', r.duplicate ? `Duplicate of “${r.asset.title}” — not imported` : `Imported ${type} “${r.asset.title}”`);
  return r;
}));
app.patch('/api/assets/:id', h(req => {
  const a = docs.get('asset', P(req, 'id')); if (!a) throw notFound('Asset');
  const p = Object.fromEntries(Object.entries(req.body).filter(([k]) => ['title', 'tags', 'license', 'attribution', 'rights'].includes(k)));
  if ('rights' in p && !['cleared', 'unverified', 'blocked'].includes(p.rights as string)) throw new Error('Invalid rights status');
  events.log('info', 'assets', `Asset “${a.title}” updated (${Object.keys(p).join(', ')})`);
  return docs.put('asset', { id: a.id, ...p });
}));
app.delete('/api/assets/:id', h(req => {
  const a = docs.get('asset', P(req, 'id')); if (!a) throw notFound('Asset');
  if (a.usage?.some((sid: string) => !['archived', undefined].includes(docs.get('story', sid)?.status))) throw new Error('Asset is used by active or published stories; block its rights instead');
  docs.remove('asset', a.id);
  events.log('warn', 'assets', `Asset “${a.title}” removed from library (file kept on disk)`);
  return { ok: true };
}));

// ---------------------------------------------------------------- voice
app.get('/api/voices', h(() => voices()));
app.post('/api/voice/preview', h(async req => {
  const { text, voice, rate } = req.body;
  if (!text || text.length > 400) throw new Error('Preview text must be 1–400 characters');
  const s = getSettings();
  const dir = path.join(MEDIA_DIR, 'previews'); mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `preview-${uid()}.m4a`);
  const provider = req.body.provider || s.voice.provider;
  if (provider === 'kokoro') {
    const wav = out.replace(/\.m4a$/, '.wav');
    const k = await kokoroSynthesize([applyPronunciations(text, s.pronunciations)], wav, voice || s.voice.kokoroVoice, Number(req.body.speed) || s.voice.kokoroSpeed);
    await normalizeAudio(wav, out, s.voice.targetLufs);
    return { file: mediaUrl(out), duration: (await probe(out)).duration, provider: 'kokoro', voice: k.voice, model: k.model };
  }
  await narrate(applyPronunciations(text, s.pronunciations), out, voice || s.voice.voice, Number(rate) || s.voice.rate, s.voice.targetLufs);
  return { file: mediaUrl(out), duration: (await probe(out)).duration, provider: 'macos_say', voice: voice || s.voice.voice };
}));

// ---------------------------------------------------------------- events / audit
app.get('/api/events', h(req => events.list({ scope: req.query.scope as string, storyId: req.query.storyId as string, level: req.query.level as string, limit: Number(req.query.limit) || 200 })));
app.get('/api/events/export', (req, res) => {
  const rows = events.list({ limit: 100000 });
  if (req.query.format === 'json') { res.setHeader('Content-Disposition', 'attachment; filename="luxury-vault-audit.json"'); return res.json(rows); }
  const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="luxury-vault-audit.csv"');
  res.send(['id,at,level,scope,story_id,message', ...rows.map(r => [r.id, r.at, r.level, r.scope, r.story_id, r.message].map(esc).join(','))].join('\n'));
});

// ---------------------------------------------------------------- workers (local + remote)
app.get('/api/workers', h(() => ({
  workers: docs.list('worker').map(w => ({ ...w, stale: Date.now() - Date.parse(w.lastSeen) > 60_000 })),
  jobs: jobs.list({ limit: 100 }).filter(j => j.status === 'running' || j.status === 'queued'),
  tokenConfigured: !!getSecret('WORKER_AUTH_TOKEN'),
  settings: { useLocal: getSettings().runner.useLocal, useCloud: getSettings().runner.useCloud },
})));
app.post('/api/workers/token', h(() => { const t = randomBytes(24).toString('base64url'); setSecret('WORKER_AUTH_TOKEN', t); events.log('warn', 'workers', 'Worker auth token rotated'); return { token: t }; }));
const workerAuth = (req: Request) => {
  const t = getSecret('WORKER_AUTH_TOKEN');
  if (!t || req.headers.authorization !== `Bearer ${t}`) throw Object.assign(new Error('Invalid worker token'), { status: 401 });
};
// Remote workers raise alerts here; the Mac shows them when it is next running (queued delivery).
app.post('/api/worker/notify', h(req => { workerAuth(req); const { kind, title, message, storyId } = req.body; if (!(NOTIFY_KINDS as readonly string[]).includes(kind) || !title || !message) throw new Error('kind, title and message required'); return notifyEvent(kind, String(title).slice(0, 120), String(message).slice(0, 1000), { storyId, queuedFromRemote: true }); }));
app.post('/api/worker/heartbeat', h(req => { workerAuth(req); const { id, name, capabilities, load } = req.body; if (!id) throw new Error('id required'); return docs.put('worker', { id, name: name || id, type: 'remote', status: 'online', capabilities, load, lastSeen: new Date().toISOString() }); }));
// Remote worker protocol. Every call is token-authenticated; a job is owned by exactly one worker
// under a renewable 5-minute lease, and progress/complete/fail from a non-owner are refused (409).
const REMOTE_KINDS: Record<string, string[]> = { cloud: ['discover', 'research', 'script'], local: ['voice', 'footage', 'render', 'qc', 'publish', 'discover', 'research', 'script', 'package'] };
const STAGE_OUTPUT: Record<string, string> = { research: 'research', script: 'scripts' }; // package needs the local render
app.post('/api/worker/claim', h(req => {
  workerAuth(req);
  const { id, capabilities = [], target = 'cloud' } = req.body;
  if (!id || !['cloud', 'local'].includes(target)) throw new Error('id and target (cloud|local) required');
  if (target === 'cloud' && !getSettings().runner.useCloud) return { job: null, reason: 'Cloud execution disabled in runner settings' };
  const kinds = (capabilities as string[]).filter(k => REMOTE_KINDS[target].includes(k));
  const job = jobs.claim(id, kinds, target);
  if (job) events.log('info', 'workers', `${id} claimed ${job.kind}`, job.story_id === '_system' ? undefined : job.story_id);
  return { job, story: job && job.story_id !== '_system' ? docs.get('story', job.story_id) : null, leaseSeconds: 300 };
}));
const owned = (req: Request) => {
  workerAuth(req);
  const j = jobs.get(String(req.body.jobId));
  if (!j || j.status !== 'running' || j.worker !== req.body.id) throw Object.assign(new Error('Job not held by this worker (lease lost or job reassigned)'), { status: 409 });
  return j;
};
app.post('/api/worker/progress', h(req => { const j = owned(req); jobs.progress(j.id, Number(req.body.progress) || 0, req.body.detail, req.body.id); return { ok: true, leaseSeconds: 300 }; }));
app.post('/api/worker/fail', h(req => {
  const j = owned(req);
  const cls = (['transient', 'permanent', 'auth', 'rights', 'quality'].includes(req.body.errorClass) ? req.body.errorClass : 'transient') as ErrorClass;
  const outcome = jobs.fail(j.id, String(req.body.error || 'unknown error'), cls, req.body.id);
  events.log(outcome === 'requeued' ? 'warn' : 'error', j.kind, `${req.body.id}: ${j.kind} ${outcome} [${cls}]: ${req.body.error}`, j.story_id === '_system' ? undefined : j.story_id);
  return { outcome };
}));
app.post('/api/worker/complete', h(req => {
  const j = owned(req);
  const key = STAGE_OUTPUT[j.kind];
  if (j.story_id !== '_system') {
    if (!key) throw new Error(`${j.kind} results cannot be submitted remotely (media stages need the media store)`);
    const out = req.body.output;
    if (!out || typeof out !== 'object') throw new Error('output required');
    if (j.kind === 'script' && !(Array.isArray(out.sections) && out.hook)) throw new Error('script output needs hook and sections');
    if (j.kind === 'research' && !Array.isArray(out.claims)) throw new Error('research output needs claims');
    const st = story(j.story_id);
    if (j.kind === 'script') { const version = (st.scripts?.length || 0) + 1; docs.put('story', { id: st.id, scripts: [...(st.scripts || []), { ...out, version, author: `worker:${req.body.id}`, at: new Date().toISOString() }], scriptVersion: version }); }
    else docs.put('story', { id: st.id, [key]: out });
  }
  if (!jobs.finish(j.id, req.body.id)) throw Object.assign(new Error('Lease lost before completion'), { status: 409 });
  if (j.story_id !== '_system') afterStage(j.story_id, j.kind as any);
  events.log('success', j.kind, `${req.body.id} completed ${j.kind}`, j.story_id === '_system' ? undefined : j.story_id);
  return { ok: true };
}));

// ---------------------------------------------------------------- YouTube
const redirectUri = (req: Request) => `http://${req.headers.host}/api/youtube/callback`;
app.get('/api/youtube/status', h(() => youtubeStatus()));
app.get('/api/youtube/connect', h(req => { const state = randomBytes(12).toString('hex'); kv.set('oauth_state', { state, exp: Date.now() + 10 * 60_000 }); return { url: authUrl(redirectUri(req), state) }; }));
app.get('/api/youtube/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(String(req.query.error));
    // One-time, expiring state: an empty or replayed state never matches (login-CSRF protection).
    const saved = kv.get('oauth_state', { state: '', exp: 0 } as any);
    kv.set('oauth_state', { state: '', exp: 0 });
    if (!saved.state || saved.exp < Date.now() || req.query.state !== saved.state) throw new Error('OAuth state mismatch or expired — start the connection again');
    await exchangeCode(String(req.query.code), redirectUri(req));
    events.log('success', 'youtube', 'YouTube channel connected');
    res.send('<html><body style="background:#0a0a0a;color:#e9c46a;font-family:-apple-system;display:grid;place-items:center;height:100vh"><div><h2>YouTube connected.</h2><p style="color:#bbb">You can close this window and return to Luxury Vault.</p></div></body></html>');
  } catch (e: any) { events.log('error', 'youtube', `OAuth failed: ${e.message}`); res.status(400).send(`OAuth failed: ${String(e.message).replace(/</g, '&lt;')}`); }
});
// Open external links (sources, YouTube, OAuth) in the user's default browser rather than the app webview.
app.post('/api/open', h(req => {
  const u = new URL(String(req.body.url));
  if (!['https:', 'http:'].includes(u.protocol) || ['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error('URL not allowed');
  run('open', [u.toString()]).catch(() => {});
  return { ok: true };
}));
app.post('/api/youtube/disconnect', h(() => { disconnect(); events.log('warn', 'youtube', 'YouTube disconnected'); return youtubeStatus(); }));
app.post('/api/youtube/sync', h(async () => {
  if (!youtubeStatus().connected) throw new Error('YouTube is not connected');
  const pub = docs.list('story', undefined, { archived: true }).filter(s => s.publication?.videoId);
  const ids = pub.map(s => s.publication.videoId);
  const vids: any[] = [];
  for (let i = 0; i < ids.length; i += 50) vids.push(...await videos(ids.slice(i, i + 50)));
  let an: any[] = [], anError: string | null = null;
  try { an = await analytics(ids, pub.reduce((m, s) => s.publication.uploadedAt < m ? s.publication.uploadedAt : m, new Date().toISOString())); } catch (e: any) { anError = e.message; }
  for (const s of pub) {
    const v = vids.find(x => x.id === s.publication.videoId);
    const a = an.find(x => x.id === s.publication.videoId);
    // Only YouTube's own report can move a video to "published".
    const pubStatus = !v ? s.publication.status : v.privacyStatus === 'public' ? 'published_public' : v.publishAt ? 'scheduled_youtube' : v.privacyStatus === 'unlisted' ? 'uploaded_unlisted' : 'uploaded_private';
    docs.put('story', { id: s.id, ...(v ? { status: pubStatus === 'published_public' && v.uploadStatus === 'processed' ? 'published' : 'uploaded' } : {}), publication: { ...s.publication, status: pubStatus, reconciled: !!v, missingOnYouTube: !v, privacyStatus: v?.privacyStatus, publishedAt: v?.publishedAt, publishAt: v?.publishAt ?? s.publication.publishAt }, stats: v ? { ...v, ...(a || {}), syncedAt: new Date().toISOString() } : s.stats, statsHistory: [...(s.statsHistory || []), ...(v ? [{ at: new Date().toISOString(), views: v.views, likes: v.likes }] : [])].slice(-60) });
    if (!v) events.log('error', 'youtube', 'Reconciliation: video not found on YouTube', s.id);
    else applyProcessing(s.id, v);
  }
  events.log('info', 'youtube', `Synced ${vids.length}/${ids.length} videos${anError ? ' (analytics unavailable)' : ''}`);
  return { synced: vids.length, total: ids.length, analyticsError: anError };
}));

// ---------------------------------------------------------------- analytics
// ---- Channel analytics (measured), retention, closed-loop insights, experiment ledger
app.post('/api/analytics/sync', h(async () => syncChannel({ force: false })));
app.get('/api/analytics/channel', h(req => { const days = Number(req.query.days) || 28; if (![7, 28, 90, 180, 365].includes(days)) throw new Error('days must be 7, 28, 90, 180 or 365'); return channelSummary(days); }));
app.get('/api/analytics/retention/:videoId', h(async req => retention(P(req, 'videoId'))));
app.get('/api/analytics/insights', h(() => insights()));
app.get('/api/experiments', h(() => docs.list('experiment').map(x => ({ ...x, live: evaluateExperiment(x) }))));
app.post('/api/experiments', h(req => { const e = validateExperiment(req.body); const x = docs.put('experiment', { ...e, status: 'open' }); events.log('info', 'analytics', `Experiment opened: ${e.hypothesis}`); return x; }));
app.patch('/api/experiments/:id', h(req => {
  const x = docs.get('experiment', P(req, 'id')); if (!x) throw notFound('Experiment');
  const patch: any = {};
  if ('conclusion' in req.body) patch.conclusion = String(req.body.conclusion || '').slice(0, 1000);
  if (req.body.status === 'concluded') { patch.status = 'concluded'; patch.observed = evaluateExperiment(x); }
  if (req.body.status === 'open') patch.status = 'open';
  for (const k of ['variantVideos', 'controlVideos']) if (k in req.body) patch[k] = validateExperiment({ ...x, ...req.body })[k as 'variantVideos'];
  return docs.put('experiment', { id: x.id, ...patch });
}));
// ---- Publishing calendar: one lifecycle for every entry, times in the channel timezone
app.get('/api/calendar', h(req => {
  const s = getSettings();
  const from = Date.parse(String(req.query.from || '')) || Date.now() - 31 * 864e5, to = Date.parse(String(req.query.to || '')) || Date.now() + 62 * 864e5;
  if (to - from > 400 * 864e5) throw new Error('Range too large');
  const all = docs.list('story');
  const entry = (st: any) => {
    const js = jobs.list({ storyId: st.id, limit: 20 });
    const lc = lifecycle(st, js, s.runner.state);
    const at = st.publication?.publishedAt || st.publication?.publishAt || st.slot || null;
    const failedJob = js.find(j => j.status === 'failed');
    return { id: st.id, format: st.format === 'longform' ? 'longform' : 'short', title: st.package?.title || st.title, category: st.category, thumbnail: st.package?.thumbnail || null, at, slot: st.slot || null, lifecycle: lc, ...LIFECYCLE[lc],
      status: st.status, videoId: st.publication?.videoId || null, url: st.publication?.videoId ? `https://www.youtube.com/watch?v=${st.publication.videoId}` : null, qc: st.qc?.[0] ? { verdict: st.qc[0].verdict, score: st.qc[0].score } : null,
      error: failedJob?.error || st.blockedReason || null, missedSlots: st.missedSlots || [] };
  };
  const dated = all.filter(st => { const at = st.publication?.publishedAt || st.publication?.publishAt || st.slot; return at && Date.parse(at) >= from && Date.parse(at) <= to; }).map(entry);
  const taken = new Set(all.map(x => x.slot).filter(Boolean));
  return {
    timezone: s.runner.timezone, runnerState: s.runner.state, missedSlotPolicy: s.runner.missedSlotPolicy, maxUploadsPerDay: s.publishing.maxUploadsPerDay, publishingMode: s.publishing.mode, privacy: s.publishing.privacy,
    entries: dated.sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!)),
    openSlots: (['short', 'longform'] as const).flatMap(f => upcomingSlots(new Date(Math.max(from, Date.now())), Math.min(60, Math.ceil((to - Math.max(from, Date.now())) / 864e5)), f).filter(d => d.getTime() <= to && !taken.has(d.toISOString())).map(d => d.toISOString())).sort(),
    openLongformSlots: upcomingSlots(new Date(Math.max(from, Date.now())), Math.min(60, Math.ceil((to - Math.max(from, Date.now())) / 864e5)), 'longform').filter(d => d.getTime() <= to && !taken.has(d.toISOString())).map(d => d.toISOString()),
    unscheduled: all.filter(st => !st.slot && !st.publication && ['in_production', 'awaiting_approval', 'approved', 'blocked'].includes(st.status)).map(entry),
    states: LIFECYCLE,
  };
}));
// ---- Cloud operation: mode, where jobs run, connectivity tests, off-site storage, kill switches, cost estimate
const cloudCost = () => {
  const c = getSettings().cloud as any;
  const month = new Date().toISOString().slice(0, 7);
  const remoteJobs = jobs.list({ limit: 2000 }).filter(j => j.worker && !j.worker.startsWith('local-') && (j.started_at || '').startsWith(month) && j.finished_at);
  const hours = remoteJobs.reduce((a, j) => a + (Date.parse(j.finished_at!) - Date.parse(j.started_at!)) / 3600_000, 0);
  return { month, remoteJobHours: +hours.toFixed(2), estimatedComputeUsd: c.computeUsdPerHour ? +(hours * c.computeUsdPerHour).toFixed(2) : null, fixedMonthlyUsd: c.fixedMonthlyUsd ?? null, budgetUsd: c.monthlyComputeBudgetUsd, actualBilling: 'Not connected — check your hosting provider’s billing page; this is an estimate from job durations' };
};
app.get('/api/cloud', h(() => {
  const s = getSettings(), c = s.cloud as any;
  const ws = docs.list('worker').map(w => ({ id: w.id, name: w.name, type: w.type, location: w.type === 'local' ? (String(w.id).startsWith('local-') ? 'this Mac' : 'this instance') : 'remote', status: Date.now() - Date.parse(w.lastSeen) > 60_000 ? 'offline' : w.status, lastSeen: w.lastSeen, current: w.current || [], capabilities: w.capabilities }));
  const live = jobs.list({ limit: 200 }).filter(j => j.status === 'queued' || j.status === 'running').map(j => ({ id: j.id, kind: j.kind, status: j.status, worker: j.worker, storyId: j.story_id, attempts: j.attempts, startedAt: j.started_at }));
  return { mode: c.mode, role: ROLE, thisWorker: LOCAL_WORKER, coordinatorUrl: c.coordinatorUrl, workersPaused: c.workersPaused, externalAiKill: !!(s.llm as any).externalKill, maxRendersPerDay: c.maxRendersPerDay, rendersToday: rendersToday(), hybridKinds: c.hybridKinds,
    storage: { endpoint: c.storage.endpoint, bucket: c.storage.bucket, region: c.storage.region, configured: !!storageConfig(), backups: c.storage.backups, archiveDeliverables: c.storage.archiveDeliverables, backupKeep: c.storage.backupKeep, lastTest: kv.get('storage_test', null as any) },
    coordinatorTest: kv.get('coordinator_test', null as any), workers: ws, jobs: live, cost: cloudCost() };
}));
app.post('/api/cloud/test', h(async () => {
  const c = getSettings().cloud as any;
  if (!c.coordinatorUrl) throw new Error('No coordinator URL configured');
  const token = getSecret('CLOUD_ADMIN_TOKEN');
  const base = c.coordinatorUrl.replace(/\/$/, '');
  const probe = async (p: string, auth: boolean) => { const t0 = Date.now(); try { const r = await fetch(base + p, { headers: auth && token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15000) }); return { status: r.status, ms: Date.now() - t0, body: await r.json().catch(() => null) }; } catch (e: any) { return { status: 0, ms: Date.now() - t0, error: redact(String(e.message)) }; } };
  const out = { at: new Date().toISOString(), health: await probe('/api/health', false), ready: await probe('/api/ready', false), authenticated: token ? await probe('/api/cloud', true) : { status: 0, error: 'No CLOUD_ADMIN_TOKEN saved' } };
  const result = { ...out, ok: out.health.status === 200 && out.ready.status === 200 && out.authenticated.status === 200 };
  kv.set('coordinator_test', result);
  return result;
}));
app.post('/api/cloud/storage/test', h(async () => { const r = { ...(await testStorage()), at: new Date().toISOString() }; kv.set('storage_test', r); events.log(r.ok ? 'success' : 'warn', 'storage', `Object storage test: ${r.status}${(r as any).error ? ` — ${(r as any).error}` : ''}`); return r; }));
app.post('/api/cloud/backup', h(async () => { const cfg = storageConfig(); if (!cfg) throw new Error('Object storage is not configured'); return offsiteBackup(cfg, (getSettings().cloud as any).storage.backupKeep || 14); }));
app.get('/api/cloud/backups', h(async () => { const cfg = storageConfig(); if (!cfg) return []; return (await listObjects(cfg, 'backups/')).sort((a, b) => b.key.localeCompare(a.key)); }));
app.post('/api/cloud/backups/fetch', h(async req => { const cfg = storageConfig(); if (!cfg) throw new Error('Object storage is not configured'); const file = await fetchBackup(cfg, String(req.body.key || '')); return { file: path.basename(file), path: file, note: 'Downloaded. Use Restore in Diagnostics & backup to apply it on next launch.' }; }));
app.get('/api/cloud/download', h(req => { const cfg = storageConfig(); if (!cfg) throw new Error('Object storage is not configured'); const key = String(req.query.key || ''); if (!/^deliverables\/[\w-]+\/v\d+\/[\w.-]+$/.test(key)) throw new Error('Only archived deliverables can be downloaded'); return { url: presign(cfg, key, 3600), expiresInSeconds: 3600 }; }));
app.get('/api/cloud/handoff', h(() => import('./handoff').then(m => m.handoffStatus())));
app.post('/api/cloud/handoff', h(req => {
  const to = req.body?.to;
  if (to !== 'cloud' && to !== 'mac') throw Object.assign(new Error("to must be 'cloud' or 'mac'"), { status: 400 });
  return import('./handoff').then(m => m.handOff(to, { acceptance: to === 'cloud' && req.body?.acceptance === true }));
}));
app.post('/api/cloud/controls', h(req => {
  const b = req.body, patch: any = {};
  if ('workersPaused' in b) patch.cloud = { workersPaused: !!b.workersPaused };
  if ('externalAiKill' in b) patch.llm = { externalKill: !!b.externalAiKill };
  if (!Object.keys(patch).length) throw new Error('Nothing to change');
  updateSettings(patch);
  events.log('warn', 'ops', `Kill switch: ${'workersPaused' in b ? `workers ${b.workersPaused ? 'paused' : 'resumed'}` : ''}${'externalAiKill' in b ? ` paid AI ${b.externalAiKill ? 'blocked' : 'allowed'}` : ''}`);
  return { ok: true };
}));
// ---- Notifications (with real delivery outcomes), storage & retention
app.get('/api/notifications', h(() => docs.list('notification').slice(0, 60)));
app.post('/api/notifications/test', h(async () => { const r = await sendEmail('Test alert', 'This is a test email from Luxury Vault. If you can read it, email alerts work.'); events.log(r.status === 'sent' ? 'success' : 'warn', 'notify', `Test email: ${r.status}${(r as any).error ? ` — ${(r as any).error}` : ''}`); return r; }));
app.post('/api/notifications/read', h(() => { for (const n of docs.list('notification').filter(x => !x.read)) docs.put('notification', { id: n.id, read: true }); return { ok: true }; }));
app.get('/api/storage', h(() => { const plan = retentionPlan(); return { usage: storageUsage(), retention: { days: plan.days, auto: getSettings().runner.retentionAuto, candidates: plan.candidates, bytes: plan.bytes, keptCount: plan.kept.length, kept: plan.kept.slice(0, 50) } }; }));
app.post('/api/storage/retention/apply', h(req => { if (req.body.confirm !== 'DELETE OLD RENDERS') throw new Error('Confirmation phrase required'); return applyRetention('owner'); }));
app.post('/api/stories/:id/protect', h(req => { const st = story(P(req, 'id')); return docs.put('story', { id: st.id, protected: !!req.body.protected }); }));
app.get('/api/analytics', h(() => {
  const all = docs.list('story', undefined, { archived: true });
  const done = jobs.list({ status: 'done', limit: 500 });
  const failed = jobs.list({ status: 'failed', limit: 500 });
  const stageTimes = [...STAGES, 'discover'].map(st => { const js = done.filter(j => j.kind === st && j.started_at && j.finished_at); const avg = js.length ? js.reduce((a, j) => a + (Date.parse(j.finished_at!) - Date.parse(j.started_at!)), 0) / js.length / 1000 : null; return { stage: st, runs: js.length, avgSec: avg && Math.round(avg), failures: failed.filter(j => j.kind === st).length }; });
  const qcReports = all.flatMap(s => [...(s.qc || []), ...(s.qcHistory || [])]);
  const published = all.filter(s => s.stats);
  const group = (key: (s: any) => string) => Object.entries(published.reduce((m: any, s) => { const k = key(s); (m[k] ||= []).push(s.stats); return m; }, {})).map(([k, v]: any) => ({ key: k, videos: v.length, avgViews: Math.round(v.reduce((a: number, b: any) => a + b.views, 0) / v.length), avgRetention: v.some((x: any) => x.avgViewPercentage != null) ? +(v.reduce((a: number, b: any) => a + (b.avgViewPercentage || 0), 0) / v.length).toFixed(1) : null })).sort((a, b) => b.avgViews - a.avgViews);
  const views = published.map(s => s.stats.views);
  const mean = views.length ? views.reduce((a, b) => a + b, 0) / views.length : 0;
  const sd = views.length > 1 ? Math.sqrt(views.reduce((a, b) => a + (b - mean) ** 2, 0) / (views.length - 1)) : 0;
  const anomalies = sd ? published.filter(s => Math.abs(s.stats.views - mean) > 2 * sd).map(s => ({ id: s.id, title: s.package?.title || s.title, views: s.stats.views, z: +((s.stats.views - mean) / sd).toFixed(1) })) : [];
  const byCategory = group(s => s.category || 'Other');
  const byHook = group(s => /\?/.test(currentScript(s)?.hook || '') ? 'Question hook' : 'Statement hook');
  const byEvergreen = group(s => (s.evergreen ? 'Evergreen' : 'News-driven'));
  const byThumb = group(s => `Thumbnail style ${(s.package?.thumbnails || []).findIndex((t: any) => t.file === s.package?.thumbnail) + 1 || '?'}`);
  const recommendations: { text: string; evidence: string }[] = [];
  if (published.length >= 3) {
    if (byCategory.length > 1 && byCategory[0].videos >= 2) recommendations.push({ text: `Prioritise ${byCategory[0].key}`, evidence: `${byCategory[0].avgViews} avg views over ${byCategory[0].videos} videos vs ${byCategory[byCategory.length - 1].avgViews} for ${byCategory[byCategory.length - 1].key}` });
    if (byHook.length > 1 && byHook.every(g => g.videos >= 2)) recommendations.push({ text: `Prefer ${byHook[0].key.toLowerCase()}s`, evidence: `${byHook[0].avgViews} vs ${byHook[1].avgViews} avg views` });
    const ret = published.filter(s => s.stats.avgViewPercentage != null).sort((a, b) => b.stats.avgViewPercentage - a.stats.avgViewPercentage);
    if (ret.length >= 3) recommendations.push({ text: `Model pacing on “${ret[0].package?.title || ret[0].title}”`, evidence: `${ret[0].stats.avgViewPercentage.toFixed(0)}% average viewed` });
  }
  return {
    production: { stories: all.length, published: all.filter(s => s.status === 'published').length, inProduction: all.filter(s => s.status === 'in_production').length, stageTimes, failures: failed.length, qc: { reports: qcReports.length, pass: qcReports.filter((r: any) => r.verdict.startsWith('PASS')).length, avgScore: qcReports.length ? Math.round(qcReports.reduce((a: number, r: any) => a + r.score, 0) / qcReports.length) : null }, spendMonthUsd: +monthSpend().toFixed(2) },
    videos: published.map(s => ({ id: s.id, title: s.package?.title || s.title, category: s.category, thumbnail: s.package?.thumbnail, hook: currentScript(s)?.hook, history: s.statsHistory || [], ...s.stats })),
    byCategory, byHook, byEvergreen, byThumb, anomalies, recommendations, youtube: youtubeStatus(),
    note: published.length < 3 ? 'Comparisons and recommendations need at least 3 published videos with synced YouTube statistics.' : null,
  };
}));

// ---------------------------------------------------------------- static
app.use('/media', express.static(MEDIA_DIR, { fallthrough: false }));
// Exported pages are /<route>.html next to a /<route>/ data folder; serve the page for clean URLs.
app.get(/^\/[\w-]+$/, (req, res, next) => { const f = path.join(UI_DIR, `${req.path.slice(1)}.html`); existsSync(f) ? res.sendFile(f) : next(); });
app.use(express.static(UI_DIR, { redirect: false }));
app.use((req, res) => { if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' }); const nf = path.join(UI_DIR, '404.html'); existsSync(nf) ? res.status(404).sendFile(nf) : res.status(404).send('Not found'); });

const server = app.listen(PORT, HOST, () => {
  console.log(`LV_READY http://${HOST}:${PORT}`);
  events.log('info', 'ops', `Service started on ${HOST}:${PORT}`);
  // First boot of a cloud deployment: route AI to the free cloud providers whose keys are present (no Ollama there).
  // Applied once; publishing settings are never touched (dry run / private / cap stay as configured).
  if (process.env.LV_CLOUD_DEFAULTS === '1' && !kv.get('cloud_defaults_applied', null as any)) {
    const has = (k: any) => !!getSecret(k);
    const llmPatch: any = {}, en: any = {};
    if (has('GEMINI_API_KEY')) { en.gemini = true; llmPatch.provider = 'gemini'; llmPatch.providers = { gemini: { billing: 'free' } }; }
    if (has('GROQ_API_KEY')) { en.groq = true; llmPatch.provider ??= 'groq'; llmPatch.providers = { ...(llmPatch.providers || {}), groq: { billing: 'free' } }; }
    if (Object.keys(en).length) { llmPatch.enabled = en; if (en.gemini && en.groq) llmPatch.routing = Object.fromEntries(['research', 'script', 'package', 'analysis'].map(t => [t, { primary: 'gemini', fallbacks: ['groq'] }])); }
    updateSettings({ llm: llmPatch, cloud: { mode: 'cloud' }, ...(has('GEMINI_API_KEY') ? { qc: { visionProvider: 'gemini' } } : {}), notifications: { native: false } } as any);
    kv.set('cloud_defaults_applied', { at: new Date().toISOString(), providers: Object.keys(en) });
    events.log('info', 'settings', `Cloud defaults applied: AI → ${Object.keys(en).join(' + ') || 'none (add GEMINI_API_KEY or GROQ_API_KEY)'}; publishing untouched`);
  }
  if (process.env.LV_NO_LOOPS !== '1') startLoops();
});
server.on('error', (e: any) => { console.error(`LV_FATAL ${e.message}`); process.exit(1); });
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { events.log('info', 'ops', 'Service stopping'); server.close(); process.exit(0); });
