// Operational readiness: what works, where it actually ran, and what is blocked — from live evidence
// (job history per worker, connectivity/storage round-trip tests), never from configuration alone.
import { docs, jobs, kv, events } from './db';
import { getSettings } from './settings';
import { getSecret } from './secrets';
import { youtubeStatus } from './youtube';
import { kokoroStatus, tools } from './media';
import { providerOverview } from './llm';
import { syncHistory } from './analytics';
import { ROLE, LOCAL_WORKER } from './runner';
import { storageConfig } from './objstore';

export type State = 'verified_remote' | 'verified_local' | 'hybrid' | 'partial' | 'blocked_credentials' | 'requires_approval' | 'not_implemented' | 'unhealthy';
type Cap = { area: string; capability: string; state: State; evidence: string; whenMacOff: string };
type Check = { level: 'blocker' | 'warning' | 'ok'; item: string; detail: string; fix?: string; href?: string };

const isRemoteWorker = (w: string | null) => !!w && !w.startsWith('local-');

export async function readiness() {
  const s = getSettings(), c = s.cloud as any;
  const t = await tools();
  const k = kokoroStatus();
  const yt = youtubeStatus();
  const providers = providerOverview();
  const extTested = providers.filter(p => p.id !== 'ollama' && p.health?.status === 'connected');
  const lastSync = syncHistory()[0];
  const resend = !!getSecret('RESEND_API_KEY');
  const coord = kv.get('coordinator_test', null as any);
  const store = kv.get('storage_test', null as any);
  const done = jobs.list({ status: 'done', limit: 1000 });
  // Evidence: which kinds have actually completed on a non-Mac worker (this instance in cloud role, or remote workers).
  const ranRemote = (kind: string) => done.some(j => j.kind === kind && (isRemoteWorker(j.worker) || (ROLE !== 'all' && j.worker === LOCAL_WORKER)));
  const ranLocal = (kind: string) => done.some(j => j.kind === kind && j.worker?.startsWith('local-'));
  const hybridDone = events.list({ limit: 300 }).some(e => /^Hybrid: completed/.test(e.message));
  const workers = docs.list('worker');
  const remoteOnline = workers.filter(w => (w.type === 'remote' || isRemoteWorker(w.id)) && Date.now() - Date.parse(w.lastSeen) < 5 * 60_000);
  const offsiteOk = events.list({ limit: 300 }).some(e => /^Off-site: backup/.test(e.message));
  const where = (kind: string, macNote: string): Pick<Cap, 'state' | 'evidence'> => ranRemote(kind) ? { state: 'verified_remote', evidence: `${kind} jobs have completed on a server worker` }
    : ranLocal(kind) ? { state: 'verified_local', evidence: `${kind} jobs have completed on this Mac; ${macNote}` } : { state: 'partial', evidence: `No completed ${kind} job yet. ${macNote}` };
  const cloudPending: Pick<Cap, 'state' | 'evidence'> = { state: 'requires_approval', evidence: 'Runs in the prepared cloud image (web/scheduler/worker), rehearsed locally — not deployed; needs your approval and a hosting account' };

  const caps: Cap[] = [
    { area: 'Access', capability: 'App interface (remote, authenticated)', ...(ROLE !== 'all' ? { state: 'verified_remote', evidence: 'This instance is serving the app behind the admin token' } : coord?.ok ? { state: 'hybrid', evidence: `Cloud coordinator reachable and authenticated (${coord.at})` } : cloudPending), whenMacOff: ROLE !== 'all' || coord?.ok ? 'Available from any browser' : 'Unavailable' },
    { area: 'Data', capability: 'Database, durable job queue, schedule', ...(ROLE !== 'all' ? { state: 'verified_remote', evidence: 'SQLite (WAL) on the server volume; jobs survive restarts (lease + requeue)' } : { state: 'verified_local', evidence: 'SQLite (WAL) on this Mac; jobs survive restarts and crashes (tested)' }), whenMacOff: ROLE !== 'all' ? 'Keeps running' : 'Paused; resumes where it stopped' },
    { area: 'Scheduler', capability: 'Runner, missed-slot policy, analytics sync, retention', ...(ROLE === 'scheduler' || ROLE === 'web' ? { state: 'verified_remote', evidence: 'Scheduler role running on the server' } : { ...cloudPending }), whenMacOff: ROLE !== 'all' ? 'Keeps running' : 'Stops until the Mac is back' },
    { area: 'AI', capability: 'Research & script (LLM)', ...(hybridDone ? { state: 'hybrid', evidence: 'This Mac has completed AI jobs for the cloud coordinator using local Ollama' } : extTested.length && ranRemote('script') ? { state: 'verified_remote', evidence: `${extTested.map(p => p.name).join(', ')} tested and used by a server worker` } : where('script', extTested.length ? `${extTested.map(p => p.name).join(', ')} tested; a server would use it` : 'A server needs an external provider key (no Ollama on the server)')), whenMacOff: hybridDone ? 'Falls back to the cloud provider if configured' : 'Needs a cloud AI provider' },
    { area: 'Media', capability: 'Kokoro am_adam narration', ...(k.installed ? where('voice', 'the cloud image bundles Kokoro (CPU)') : { state: 'unhealthy', evidence: 'Kokoro not installed here' }), whenMacOff: 'Runs on the server worker once deployed' },
    { area: 'Media', capability: 'Render, captions, thumbnails', ...(t.ffmpeg && t.textRenderer ? where('render', 'the cloud image uses the Linux caption renderer (rehearsed locally with identical output geometry)') : { state: 'unhealthy', evidence: 'FFmpeg or caption renderer missing' }), whenMacOff: 'Runs on the server worker once deployed' },
    { area: 'Quality', capability: 'QC gate incl. vision review', ...where('qc', `vision QC uses ${s.qc.visionModel} locally; on a server it is skipped (and reported as skipped) unless a vision model is reachable`), whenMacOff: 'Technical checks run on the server; AI vision check skipped' },
    { area: 'Publishing', capability: 'YouTube upload (resumable, idempotent)', ...(yt.needsReauth ? { state: 'blocked_credentials', evidence: 'YouTube needs re-authorization' } : !yt.connected ? { state: 'blocked_credentials', evidence: 'YouTube not connected' } : where('publish', `mode ${s.publishing.mode}; a server needs its own OAuth authorization after deploy`)), whenMacOff: 'Server uploads at the slot (only when you authorize live uploads)' },
    { area: 'Analytics', capability: 'Channel analytics sync', ...(lastSync?.ok ? (ROLE !== 'all' ? { state: 'verified_remote', evidence: `Synced on the server ${lastSync.at}` } : { state: 'verified_local', evidence: `Last sync ${lastSync.at}` }) : lastSync ? { state: 'unhealthy', evidence: `Last sync failed: ${lastSync.error}` } : { state: 'partial', evidence: 'Not synced yet' }), whenMacOff: 'Server syncs every 6 h once deployed' },
    { area: 'Storage', capability: 'Off-site backups & deliverable archive (S3-compatible)', ...(!storageConfig() ? { state: 'blocked_credentials', evidence: 'No bucket/keys configured (Cloudflare R2 recommended)' } : store && !store.ok ? { state: 'unhealthy', evidence: `Last storage test failed: ${store.error}` } : offsiteOk ? { state: 'verified_remote', evidence: 'An off-site backup has been uploaded and pruned' } : store?.ok ? { state: 'partial', evidence: `Round-trip test passed ${store.at}; enable backups to start uploading` } : { state: 'partial', evidence: 'Configured but not tested — run the storage test' }), whenMacOff: storageConfig() ? 'Backups continue from the server' : '—' },
    { area: 'Alerts', capability: 'Email notifications (Resend)', ...(resend ? (docs.list('notification').some(n => n.email === 'sent') ? { state: ROLE !== 'all' ? 'verified_remote' : 'verified_local', evidence: 'At least one email was accepted by Resend' } : { state: 'partial', evidence: 'Key saved; no email delivered yet — send a test' }) : { state: 'blocked_credentials', evidence: 'No Resend API key saved' }), whenMacOff: resend ? 'Sent by the server once deployed' : 'Not sent' },
    { area: 'Alerts', capability: 'Mac notifications', state: 'verified_local', evidence: 'osascript; alerts raised while the app is closed are queued and shown at next launch', whenMacOff: 'Queued' },
    { area: 'Workers', capability: 'Remote / hybrid workers', ...(remoteOnline.length ? { state: 'verified_remote', evidence: `${remoteOnline.length} remote worker(s) online: ${remoteOnline.map(w => w.id).join(', ')}` } : c.mode === 'hybrid' && !coord?.ok ? { state: 'unhealthy', evidence: coord ? `Coordinator test failed (${coord.health?.status || coord.error})` : 'Hybrid mode set but the coordinator has not been tested' } : { state: 'partial', evidence: 'Worker protocol implemented and tested; no remote worker connected' }), whenMacOff: '—' },
    { area: 'Operations', capability: 'Cloud deployment', ...(ROLE !== 'all' ? { state: 'verified_remote', evidence: 'This is a deployed instance' } : { state: 'requires_approval', evidence: 'Free-tier deploy kit prepared (deploy/: Oracle Always Free cloud-init, compose, Caddy, push script); nothing is provisioned without your approval' }), whenMacOff: '—' },
  ];

  const checks: Check[] = [];
  const add = (x: Check) => checks.push(x);
  add(yt.connected ? (yt.needsReauth ? { level: 'blocker', item: 'YouTube authorization', detail: yt.reauthReason || 'Re-authorization required', fix: 'Reconnect YouTube in Cloud & Local Workers', href: '/workers' } : { level: 'ok', item: 'YouTube', detail: `Connected${yt.channel?.title ? ` to ${yt.channel.title}` : ''}` }) : { level: 'blocker', item: 'YouTube', detail: 'Not connected', fix: 'Connect YouTube', href: '/workers' });
  add(k.installed && k.modelCached ? { level: 'ok', item: 'Kokoro am_adam', detail: 'Installed with cached model' } : { level: 'blocker', item: 'Kokoro am_adam', detail: 'Not installed', href: '/voice' });
  const ol = providers.find(p => p.id === 'ollama')!;
  add(ol.health?.status === 'connected' ? { level: 'ok', item: 'Local AI', detail: `${ol.model} passed its last connection test` } : { level: 'warning', item: 'Local AI', detail: ol.health ? `Last test: ${ol.health.status}` : 'Not tested yet', fix: 'Run Test in Settings → AI providers', href: '/settings' });
  for (const p of providers.filter(p => p.id !== 'ollama')) if (p.enabled && p.health?.status !== 'connected') add({ level: 'warning', item: p.name, detail: 'Enabled but not passing a connection test', fix: 'Run Test in Settings → AI providers', href: '/settings' });
  add(getSecret('PEXELS_API_KEY') ? { level: 'ok', item: 'Pexels', detail: 'Key saved' } : { level: 'warning', item: 'Pexels', detail: 'No key — fewer motion clips', href: '/settings' });
  add(lastSync?.ok ? { level: 'ok', item: 'Analytics', detail: `Synced ${lastSync.at}` } : { level: 'warning', item: 'Analytics', detail: lastSync ? `Last sync failed: ${lastSync.error}` : 'Never synced', fix: 'Sync now in Analytics', href: '/analytics' });
  add(s.notifications.email && resend ? { level: 'ok', item: 'Email alerts', detail: 'Configured (Send test email verifies delivery)' } : { level: 'warning', item: 'Email alerts', detail: resend ? 'Resend key saved but email alerts are off' : 'No Resend API key — only Mac notifications', fix: 'Create a free key at resend.com, save it under API keys, enable email alerts', href: '/settings' });
  add({ level: s.publishing.mode === 'live' ? 'ok' : 'warning', item: 'Publishing mode', detail: s.publishing.mode === 'live' ? `Live, visibility ${s.publishing.privacy}` : 'Dry run — nothing is uploaded until you authorize live uploads', href: '/settings' });
  add({ level: s.runner.state === 'running' ? 'ok' : 'warning', item: 'Runner', detail: `Runner is ${s.runner.state}`, href: '/runner' });
  if (c.workersPaused) add({ level: 'warning', item: 'Worker kill switch', detail: 'All workers are paused — queued jobs wait (nothing is lost)', href: '/workers#readiness' });
  if ((s.llm as any).externalKill) add({ level: 'warning', item: 'Paid AI kill switch', detail: 'External AI providers are blocked', href: '/workers#readiness' });
  if (ROLE === 'all') add({ level: 'blocker', item: 'Operation while the Mac is off', detail: 'Not deployed yet: production, rendering, uploads and the scheduler run on this Mac. The cloud runtime is built and rehearsed locally.', fix: 'Approve the $0 cloud plan (docs/CLOUD-DECISION.md: Oracle Always Free + free AI/storage/email) — needs your accounts and approval', href: '/workers#readiness' });
  return { at: new Date().toISOString(), role: ROLE, mode: c.mode, capabilities: caps, checks, summary: { blockers: checks.filter(x => x.level === 'blocker').length, warnings: checks.filter(x => x.level === 'warning').length } };
}
