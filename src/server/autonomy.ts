// Autonomous Mode: one switch that runs the whole operation (discovery → QC → approval policy → scheduling),
// guarded by a readiness checklist evaluated from live state. It never changes publishing permissions:
// uploads stay dry-run / private / capped unless the owner separately authorizes live publishing.
import { statfsSync } from 'node:fs';
import { docs, kv, events, DATA_DIR } from './db';
import { getSettings, updateSettings } from './settings';
import { route, TASKS } from './llm';
import { kokoroStatus, tools } from './media';
import { youtubeStatus } from './youtube';
import { getSecret } from './secrets';
import { ROLE, notify, setRunnerState } from './runner';
import { storageConfig, listObjects } from './objstore';

type Item = { id: string; level: 'blocker' | 'warning' | 'ok' | 'info'; label: string; detail: string; href?: string };

export async function autonomyChecklist() {
  const s = getSettings(), items: Item[] = [];
  const add = (x: Item) => items.push(x);
  for (const t of TASKS) {
    const r = route(t);
    add(r.chain.length ? { id: `ai-${t}`, level: 'ok', label: `AI for ${t}`, detail: `Runs on ${r.chain.join(' → ')}` } : { id: `ai-${t}`, level: 'blocker', label: `AI for ${t}`, detail: `No eligible provider: ${r.decisions.map(d => `${d.provider} (${d.reason})`).join(', ')}`, href: '/settings' });
  }
  const k = kokoroStatus();
  add(k.installed && k.modelCached ? { id: 'tts', level: 'ok', label: 'Narration (Kokoro am_adam)', detail: 'Installed with cached model' } : { id: 'tts', level: 'blocker', label: 'Narration (Kokoro am_adam)', detail: 'Kokoro not installed', href: '/voice' });
  const t = await tools();
  add(t.ffmpeg && t.textRenderer ? { id: 'render', level: 'ok', label: 'Rendering tools', detail: 'FFmpeg and caption renderer ready' } : { id: 'render', level: 'blocker', label: 'Rendering tools', detail: 'FFmpeg or caption renderer missing' });
  const yt = youtubeStatus();
  add(yt.connected && !yt.needsReauth ? { id: 'youtube', level: 'ok', label: 'YouTube', detail: 'Connected' } : { id: 'youtube', level: 'warning', label: 'YouTube', detail: yt.needsReauth ? 'Needs re-authorization' : 'Not connected — videos are produced but cannot be uploaded', href: '/workers' });
  add(s.publishing.mode === 'live'
    ? { id: 'publishing', level: 'info', label: 'Publishing', detail: `Live uploads authorized · visibility ${s.publishing.privacy} · max ${s.publishing.maxUploadsPerDay}/day` }
    : { id: 'publishing', level: 'info', label: 'Publishing', detail: `Dry run — videos are produced, checked and scheduled, but nothing is uploaded (visibility ${s.publishing.privacy}, max ${s.publishing.maxUploadsPerDay}/day)`, href: '/settings' });
  add(ROLE !== 'all'
    ? { id: 'where', level: 'ok', label: 'Where it runs', detail: `On this cloud server (${ROLE} role) — keeps running when your Mac is off` }
    : { id: 'where', level: 'warning', label: 'Where it runs', detail: 'On this Mac — it stops when the Mac sleeps, logs out or is turned off. Deploy the free cloud server to run with the Mac off.', href: '/workers#readiness' });
  add(s.runner.failurePolicy === 'pause' && s.runner.failureThreshold <= 3 ? { id: 'failures', level: 'ok', label: 'Failure policy', detail: `Pauses and alerts after ${s.runner.failureThreshold} consecutive failures` } : { id: 'failures', level: 'warning', label: 'Failure policy', detail: `${s.runner.failurePolicy === 'pause' ? `Pauses after ${s.runner.failureThreshold}` : 'Does not pause'} — recommended: pause after 3`, href: '/settings' });
  const resend = !!getSecret('RESEND_API_KEY');
  add(s.notifications.email && resend ? { id: 'alerts', level: 'ok', label: 'Alerts away from the Mac', detail: `Email to ${s.notifications.emailTo}` } : { id: 'alerts', level: 'warning', label: 'Alerts away from the Mac', detail: 'Email alerts are not set up — you will only see Mac notifications', href: '/settings' });
  const paid = TASKS.some(x => route(x).chain.some(p => p !== 'ollama'));
  add({ id: 'budget', level: 'info', label: 'Spending', detail: paid ? `Cloud AI may be used; capped at $${s.runner.monthlyBudgetUsd}/month overall and $${s.runner.perVideoBudgetUsd} per video` : 'Local AI only — no AI spending' });
  add({ id: 'approval', level: 'info', label: 'Approval', detail: s.runner.approval === 'auto_on_pass' ? 'Auto-approve only clean QC passes; anything with a warning waits for you' : s.runner.approval === 'auto_on_pass_warning' ? `Auto-approve QC passes, warnings included${(s.runner as any).autoApproveLongform ? ' (long-form too)' : '; long-form waits for you'}` : 'Every video waits for your approval' });
  return { at: new Date().toISOString(), enabled: !!(s as any).autonomy?.enabled, runnerState: s.runner.state, approval: s.runner.approval, role: ROLE, items, blockers: items.filter(i => i.level === 'blocker').length };
}

export async function setAutonomy(enable: boolean, approval?: 'manual' | 'auto_on_pass' | 'auto_on_pass_warning') {
  if (enable) {
    const c = await autonomyChecklist();
    if (c.blockers) throw Object.assign(new Error(`Cannot enable Autonomous Mode: ${c.items.filter(i => i.level === 'blocker').map(i => `${i.label} — ${i.detail}`).join('; ')}`), { status: 409 });
    updateSettings({ autonomy: { enabled: true, enabledAt: new Date().toISOString() }, runner: { autoDiscover: true, ...(approval ? { approval } : {}) } } as any);
    setRunnerState('running', 'autonomous-mode');
    events.log('warn', 'autonomy', `Autonomous Mode ON (${ROLE === 'all' ? 'on this Mac' : 'on the cloud server'}; approval: ${getSettings().runner.approval}; publishing: ${getSettings().publishing.mode})`);
  } else {
    updateSettings({ autonomy: { enabled: false } } as any);
    setRunnerState('paused', 'autonomous-mode');
    events.log('warn', 'autonomy', 'Autonomous Mode OFF — runner paused; queued work is kept');
  }
  return autonomyChecklist();
}

/** Periodic self-check (scheduler role): worker outages and storage capacity, alerting once per incident. */
export async function healthWatch() {
  const once = (key: string, title: string, msg: string) => { if (kv.get(`alert_${key}`, null as any)) return; kv.set(`alert_${key}`, { at: new Date().toISOString() }); notify(title, msg, 'onSystem'); events.log('warn', 'health', `${title}: ${msg}`); };
  const clear = (key: string) => kv.set(`alert_${key}`, null);
  for (const w of docs.list('worker')) {
    // In a cloud batch run the Mac has handed the vault over: its worker being silent is expected, not an outage.
    if (process.env.LV_BATCH === '1' && w.id.startsWith('local-')) continue;
    const down = Date.now() - Date.parse(w.lastSeen) > 5 * 60_000;
    if (down && w.status !== 'disabled') once(`worker_${w.id}`, 'Worker offline', `${w.name || w.id} has not reported for ${Math.round((Date.now() - Date.parse(w.lastSeen)) / 60_000)} min — its jobs will be re-queued by the lease timeout`);
    else if (!down) clear(`worker_${w.id}`);
  }
  try { const st = statfsSync(DATA_DIR), free = (st.bavail * st.bsize) / 1e9; if (free < 5) once('disk', 'Low disk space', `${free.toFixed(1)} GB free on the media disk — enable retention or free space`); else clear('disk'); } catch { /* not supported */ }
  // Critical diagnostics (stalled queues, failure clusters, expired auth, missing media, publish blocks): alert once, clear when resolved.
  const { diagnostics } = await import('./diagnostics');
  const active = diagnostics().findings.filter(f => f.severity === 'critical');
  for (const f of active) once(`diag_${f.id}`, f.title, `${f.detail} — ${f.fix}`);
  for (const id of kv.get('diag_active', [] as string[])) if (!active.some(f => f.id === id)) clear(`diag_${id}`);
  kv.set('diag_active', active.map(f => f.id));
  const cfg = storageConfig();
  if (cfg) {
    try {
      const used = (await listObjects(cfg, '')).reduce((a, o) => a + o.size, 0) / 1e9;
      kv.set('storage_usage', { at: new Date().toISOString(), gb: +used.toFixed(2) });
      if (used > 8) once('bucket', 'Object storage near the free 10 GB', `${used.toFixed(1)} GB used — beyond 10 GB, Cloudflare R2 starts charging; shorten retention or remove archives`); else clear('bucket');
    } catch { /* recorded by storage tests */ }
  }
}
