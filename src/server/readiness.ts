// Operational readiness: what works, where it runs, and what is blocked — from live checks, not config files.
import { docs, kv } from './db';
import { getSettings } from './settings';
import { getSecret } from './secrets';
import { youtubeStatus } from './youtube';
import { kokoroStatus, tools } from './media';
import { providerOverview } from './llm';
import { syncHistory } from './analytics';

export type Where = 'verified_remote' | 'partial_remote' | 'mac_dependent' | 'not_implemented' | 'blocked_credentials';
type Cap = { area: string; capability: string; where: Where; evidence: string; whenMacOff: string };
type Check = { level: 'blocker' | 'warning' | 'ok'; item: string; detail: string; fix?: string; href?: string };

export async function readiness() {
  const s = getSettings();
  const t = await tools();
  const k = kokoroStatus();
  const yt = youtubeStatus();
  const workers = docs.list('worker');
  const remoteSeen = workers.filter(w => w.type === 'remote' && Date.now() - Date.parse(w.lastSeen) < 5 * 60_000);
  const providers = providerOverview();
  const extTested = providers.filter(p => p.id !== 'ollama' && p.health?.status === 'connected');
  const lastSync = syncHistory()[0];
  const resend = !!getSecret('RESEND_API_KEY');
  const remoteNote = remoteSeen.length ? `${remoteSeen.length} remote worker(s) online` : 'no remote worker has connected';

  const caps: Cap[] = [
    { area: 'Access', capability: 'App interface (editor, calendar, settings)', where: 'mac_dependent', evidence: 'Served by the local service on 127.0.0.1 only; the public website (luxury-vault.vercel.app) is marketing and legal pages, not the app', whenMacOff: 'Unavailable' },
    { area: 'Data', capability: 'Database, job queue, schedule', where: 'mac_dependent', evidence: 'SQLite in ~/Library/Application Support on this Mac (durable across restarts, WAL)', whenMacOff: 'Paused; resumes exactly where it stopped' },
    { area: 'Scheduler', capability: 'Runner (slots, production windows, missed-slot policy)', where: 'mac_dependent', evidence: 'Runs inside the Mac service every 15 s', whenMacOff: 'Stops; missed slots handled by policy on restart' },
    { area: 'Scheduler', capability: 'Timed publication of an already-uploaded video', where: s.publishing.mode === 'live' ? 'verified_remote' : 'partial_remote', evidence: s.publishing.mode === 'live' ? 'Uploads carry publishAt; YouTube publishes at the slot itself' : 'Supported via YouTube publishAt, but publishing is in dry-run so nothing is uploaded ahead', whenMacOff: s.publishing.mode === 'live' ? 'Works for videos uploaded before the Mac went off (uploads happen ≤6 h before the slot)' : 'Nothing publishes (dry run)' },
    { area: 'Workers', capability: 'Remote worker protocol (claim, lease, progress, complete)', where: remoteSeen.length ? 'verified_remote' : 'partial_remote', evidence: `Token-authenticated API implemented and tested; ${remoteNote}. The queue it pulls from still lives on the Mac`, whenMacOff: 'Remote workers cannot reach the queue' },
    { area: 'AI', capability: 'Research, scripts, metadata', where: extTested.length ? 'partial_remote' : 'mac_dependent', evidence: extTested.length ? `${extTested.map(p => p.name).join(', ')} tested; calls are still made from the Mac` : 'Ollama qwen3.5:9b on this Mac; no external provider tested', whenMacOff: 'Stops' },
    { area: 'Media', capability: 'Kokoro am_adam narration', where: 'mac_dependent', evidence: k.installed ? 'Kokoro 82M runs in a local Python venv' : 'Kokoro not installed', whenMacOff: 'Stops — a remote worker would need its own Kokoro install (CPU is enough; ~20 s per video)' },
    { area: 'Media', capability: 'FFmpeg render, captions, thumbnails', where: 'mac_dependent', evidence: `FFmpeg ${t.ffmpeg ? 'present' : 'missing'}; caption text renderer is a macOS Swift binary`, whenMacOff: 'Stops — a Linux worker would need a drawtext/libass caption path instead of the Swift renderer' },
    { area: 'Media', capability: 'Footage/music acquisition + license checks', where: 'mac_dependent', evidence: 'Wikimedia Commons / Pexels APIs called from the Mac', whenMacOff: 'Stops' },
    { area: 'Quality', capability: 'QC gate incl. vision review', where: 'mac_dependent', evidence: `Vision QC uses ${s.qc.visionModel} in local Ollama`, whenMacOff: 'Stops' },
    { area: 'Publishing', capability: 'YouTube upload', where: 'mac_dependent', evidence: `Resumable upload from this Mac; ${yt.connected ? 'channel connected' : 'not connected'}; mode ${s.publishing.mode}`, whenMacOff: 'Stops (already-uploaded videos still publish on YouTube’s schedule when live)' },
    { area: 'Analytics', capability: 'Channel analytics sync', where: 'mac_dependent', evidence: lastSync?.ok ? `Last sync ${lastSync.at} via YouTube Analytics API` : 'Not synced yet', whenMacOff: 'YouTube keeps collecting; the app catches up at next sync' },
    { area: 'Alerts', capability: 'Email notifications', where: resend ? 'partial_remote' : 'blocked_credentials', evidence: resend ? 'Resend key saved; emails are sent by the Mac service' : 'No Resend API key saved', whenMacOff: 'Not sent (the sender runs on the Mac)' },
    { area: 'Alerts', capability: 'Mac notifications', where: 'mac_dependent', evidence: 'osascript; alerts from remote workers are queued and shown at next launch', whenMacOff: 'Queued' },
    { area: 'Operations', capability: 'Cloud deployment (always-on queue/scheduler)', where: 'not_implemented', evidence: 'A container recipe (deploy/Dockerfile, fly.toml) exists in the project but has never been deployed — it needs your approval and a hosting account', whenMacOff: '—' },
    { area: 'Operations', capability: 'Backups, logs', where: 'mac_dependent', evidence: 'Database backups and service.log on this Mac', whenMacOff: '—' },
  ];

  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);
  add(yt.connected ? (yt.needsReauth ? { level: 'blocker', item: 'YouTube authorization', detail: yt.reauthReason || 'Re-authorization required', fix: 'Reconnect YouTube in Cloud & Local Workers', href: '/workers' } : { level: 'ok', item: 'YouTube', detail: `Connected to ${yt.channel?.title || 'channel'}` }) : { level: 'blocker', item: 'YouTube', detail: 'Not connected', fix: 'Connect YouTube', href: '/workers' });
  add(k.installed && k.modelCached ? { level: 'ok', item: 'Kokoro am_adam', detail: 'Installed with cached model' } : { level: 'blocker', item: 'Kokoro am_adam', detail: 'Not installed', href: '/voice' });
  const ol = providers.find(p => p.id === 'ollama')!;
  add(ol.health?.status === 'connected' ? { level: 'ok', item: 'Local AI', detail: `${ol.model} answered ${ol.health.at ? 'in the last test' : ''}` } : { level: 'warning', item: 'Local AI', detail: ol.health ? `Last test: ${ol.health.status}` : 'Not tested yet', fix: 'Run Test in Settings → AI providers', href: '/settings' });
  for (const p of providers.filter(p => p.id !== 'ollama')) if (p.enabled && p.health?.status !== 'connected') add({ level: 'warning', item: p.name, detail: 'Enabled but not passing a connection test', fix: 'Run Test in Settings → AI providers', href: '/settings' });
  add(getSecret('PEXELS_API_KEY') ? { level: 'ok', item: 'Pexels', detail: 'Key saved' } : { level: 'warning', item: 'Pexels', detail: 'No key — fewer motion clips', href: '/settings' });
  add(lastSync?.ok ? { level: 'ok', item: 'Analytics', detail: `Synced ${lastSync.at}` } : { level: 'warning', item: 'Analytics', detail: lastSync ? `Last sync failed: ${lastSync.error}` : 'Never synced', fix: 'Sync now in Analytics', href: '/analytics' });
  add(s.notifications.email && resend ? { level: 'ok', item: 'Email alerts', detail: 'Configured (use Send test email to verify delivery)' } : { level: 'warning', item: 'Email alerts', detail: resend ? 'Resend key saved but email alerts are off' : 'No Resend API key — only Mac notifications', fix: 'Create a free key at resend.com, save it under API keys, enable email alerts', href: '/settings' });
  add({ level: s.publishing.mode === 'live' ? 'ok' : 'warning', item: 'Publishing mode', detail: s.publishing.mode === 'live' ? `Live, visibility ${s.publishing.privacy}` : 'Dry run — nothing is uploaded until you authorize live uploads', href: '/settings' });
  add({ level: s.runner.state === 'running' ? 'ok' : 'warning', item: 'Runner', detail: `Runner is ${s.runner.state}`, href: '/runner' });
  add({ level: 'blocker', item: 'Operation while the Mac is off', detail: 'Production, rendering, uploads and the scheduler all run on this Mac. No always-on cloud service is deployed.', fix: 'Approve a hosting plan (see the cloud plan below) — requires your account and approval', href: '/workers' });
  return { at: new Date().toISOString(), capabilities: caps, checks, summary: { blockers: checks.filter(c => c.level === 'blocker').length, warnings: checks.filter(c => c.level === 'warning').length } };
}
