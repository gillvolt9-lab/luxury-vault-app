// Notifications: every alert is recorded with the real outcome of each delivery channel.
// Mac: osascript (only while the app runs; alerts raised elsewhere are queued and shown at next start).
// Email: Resend HTTPS API, only when a key and recipient are configured. Status is never assumed.
import { execFile } from 'node:child_process';
import { docs, events, redact } from './db';
import { getSettings } from './settings';
import { getSecret } from './secrets';

export const NOTIFY_KINDS = ['onFailure', 'onPublish', 'onApproval', 'onPause', 'onSystem'] as const;
export type NotifyKind = typeof NOTIFY_KINDS[number];
const RESEND = process.env.LV_RESEND_BASE || 'https://api.resend.com';

function macDeliver(id: string, title: string, message: string) {
  if (process.platform !== 'darwin' || process.env.LV_NO_LOOPS) { docs.put('notification', { id, mac: 'skipped' }); return; }
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  execFile('osascript', ['-e', `display notification "${esc(message)}" with title "Luxury Vault" subtitle "${esc(title)}"`], err => docs.put('notification', { id, mac: err ? 'failed' : 'sent', macError: err ? String(err.message).slice(0, 200) : null }));
}

export async function sendEmail(subject: string, text: string) {
  const n = getSettings().notifications as any;
  const key = getSecret('RESEND_API_KEY');
  if (!n.email) return { status: 'disabled' as const };
  if (!key) return { status: 'not_configured' as const, error: 'No Resend API key saved' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(n.emailTo || '')) return { status: 'not_configured' as const, error: 'No valid recipient address' };
  try {
    const r = await fetch(`${RESEND}/emails`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ from: n.emailFrom || 'Luxury Vault <onboarding@resend.dev>', to: [n.emailTo], subject: `Luxury Vault — ${subject}`, text }) });
    const body = await r.text();
    if (!r.ok) return { status: 'failed' as const, error: `Resend ${r.status}: ${redact(body).slice(0, 200)}` };
    return { status: 'sent' as const, providerId: JSON.parse(body).id || null };
  } catch (e: any) { return { status: 'failed' as const, error: redact(String(e.message)).slice(0, 200) }; }
}

/** Record an alert and deliver it on every enabled channel; the stored record reflects what actually happened. */
export function notifyEvent(kind: NotifyKind, title: string, message: string, opts: { storyId?: string; queuedFromRemote?: boolean } = {}) {
  const n = getSettings().notifications as any;
  const wants = n[kind] !== false;
  const doc = docs.put('notification', { kind, title, message, storyId: opts.storyId || null, mac: !n.native || !wants ? 'disabled' : opts.queuedFromRemote ? 'queued' : 'pending', email: n.email && wants ? 'pending' : 'disabled', read: false });
  if (doc.mac === 'pending') macDeliver(doc.id, title, message);
  if (doc.email === 'pending') sendEmail(`${title}`, `${message}\n\n— Luxury Vault (${new Date().toLocaleString('en-US', { timeZone: getSettings().runner.timezone })})`).then(r => {
    docs.put('notification', { id: doc.id, email: r.status, emailError: (r as any).error || null, emailId: (r as any).providerId || null });
    if (r.status === 'failed') events.log('warn', 'notify', `Email alert not delivered: ${(r as any).error}`);
  });
  return doc;
}

/** Deliver Mac notifications that were queued while the app was not running. */
export function deliverQueued() {
  const q = docs.list('notification').filter(x => x.mac === 'queued');
  for (const x of q) macDeliver(x.id, x.title, x.message);
  return q.length;
}
