'use client';
import { useState } from 'react';
import { api, useApi, fmt } from '@/lib/api';
import { Card, Button, Field, Segmented, Toggle, Badge, Modal, Notice, useToast } from '@/components/ui';

/** Alerts (Mac + email with a real test send) and reliability/storage policies. */
export function Alerts({ st, save, secrets }: { st: any; save: (s: string, v: any) => Promise<void>; secrets: any }) {
  const n = st.notifications;
  const [to, setTo] = useState(n.emailTo || ''), [from, setFrom] = useState(n.emailFrom || '');
  const [res, setRes] = useState<any>(null);
  const log = useApi<any[]>('/api/notifications');
  const toast = useToast();
  const test = async () => { try { const r = await api<any>('/api/notifications/test', { body: {} }); setRes(r); toast(r.status === 'sent' ? 'Test email accepted by Resend — check the inbox' : `Not sent: ${r.error || r.status}`, r.status === 'sent' ? 'success' : 'error'); } catch (e: any) { toast(e.message, 'error'); } };
  const hasKey = secrets?.RESEND_API_KEY?.configured;
  return (
    <Card title="Notifications" subtitle="Mac notifications while the app runs; email from anywhere via Resend">
      <div className="space-y-3">
        {[['native', 'Mac notifications'], ['onFailure', 'Failures and blocked videos'], ['onApproval', 'Video ready for approval'], ['onPublish', 'Uploaded / published'], ['onPause', 'Automation paused after repeated failures'], ['onSystem', 'Storage, worker and credential problems']].map(([k, l]) => (
          <div key={k} className="flex items-center justify-between"><span className="text-[12.5px]">{l}</span><Toggle checked={n[k] !== false} disabled={k !== 'native' && !n.native && !n.email} onChange={v => save('notifications', { [k]: v })} /></div>))}
        <div className="pt-2 border-t border-line space-y-2">
          <div className="flex items-center justify-between"><span className="text-[12.5px]">Email alerts {hasKey ? <Badge tone="ok">Resend key saved</Badge> : <Badge tone="muted">needs a Resend API key</Badge>}</span><Toggle checked={!!n.email} onChange={v => save('notifications', { email: v })} /></div>
          <Field label="Send to"><input className="input" type="email" value={to} onChange={e => setTo(e.target.value)} onBlur={() => to !== (n.emailTo || '') && save('notifications', { emailTo: to })} placeholder="you@example.com" /></Field>
          <Field label="From" hint="Resend’s test sender (onboarding@resend.dev) can only email the address that owns the Resend account; verify a domain in Resend to send elsewhere."><input className="input" value={from} onChange={e => setFrom(e.target.value)} onBlur={() => from !== (n.emailFrom || '') && save('notifications', { emailFrom: from })} placeholder="Luxury Vault <onboarding@resend.dev>" /></Field>
          <Button size="sm" disabled={!n.email} onClick={test}>Send test email</Button>
          {res && <div className="text-[11.5px]">{res.status === 'sent' ? <span className="text-ok">Accepted by Resend (id {res.providerId})</span> : <span className="text-bad">{res.status}: {res.error}</span>}</div>}
        </div>
        <details className="text-[11.5px]"><summary className="cursor-pointer text-ink-3">Recent alerts and delivery results</summary>
          {(log.data || []).slice(0, 12).map((x: any) => <div key={x.id} className="py-1 border-b border-line last:border-0"><span className="text-ink-2">{x.title}</span> — {x.message.slice(0, 80)} <span className="text-ink-3">· Mac {x.mac} · email {x.email} · {fmt.ago(x.createdAt)}</span></div>)}
          {!log.data?.length && <div className="text-ink-3 py-1">No alerts yet.</div>}
        </details>
      </div>
    </Card>
  );
}

export function Reliability({ st, save }: { st: any; save: (s: string, v: any) => Promise<void> }) {
  const r = st.runner;
  const q = useApi<any>('/api/storage');
  const [confirm, setConfirm] = useState(false);
  const toast = useToast();
  const apply = async () => { try { const x = await api<any>('/api/storage/retention/apply', { body: { confirm: 'DELETE OLD RENDERS' } }); toast(`Removed ${x.removed} file(s), ${fmt.bytes(x.bytes)}`, 'success'); setConfirm(false); q.reload(); } catch (e: any) { toast(e.message, 'error'); } };
  const d = q.data;
  return (
    <Card title="Reliability & storage" subtitle="What happens when things go wrong, and how long rendered videos are kept">
      <div className="space-y-3">
        <Field label="Repeated failures" hint={`After ${r.failureThreshold} failed jobs in a row`}><Segmented value={r.failurePolicy} onChange={v => save('runner', { failurePolicy: v })} options={[{ id: 'pause', label: 'Pause automation & alert (keeps work)' }, { id: 'continue', label: 'Block that video, keep going' }]} /></Field>
        <Field label="Failure threshold"><select className="input w-28" value={r.failureThreshold} onChange={e => save('runner', { failureThreshold: +e.target.value })}>{[2, 3, 4, 5, 8].map(x => <option key={x}>{x}</option>)}</select></Field>
        <Field label="When a slot passes before its video is ready"><Segmented value={r.missedSlotPolicy} onChange={v => save('runner', { missedSlotPolicy: v })} options={[{ id: 'next_free_slot', label: 'Move to next free slot' }, { id: 'unschedule', label: 'Unschedule & alert me' }]} /></Field>
        <div className="pt-2 border-t border-line space-y-2">
          <Field label="Keep rendered videos for"><select className="input w-32" value={r.retentionDays} onChange={e => save('runner', { retentionDays: +e.target.value })}>{[14, 30, 60, 90, 180].map(x => <option key={x} value={x}>{x} days</option>)}</select></Field>
          <div className="flex items-center justify-between text-[12.5px]"><div>Delete older renders automatically (daily)<div className="text-[11px] text-ink-3">Never touches source footage, music, narration, thumbnails, or renders awaiting review, scheduled, in use, or protected</div></div><Toggle checked={r.retentionAuto} onChange={v => save('runner', { retentionAuto: v })} /></div>
          {d && <div className="text-[12px] space-y-1">
            <div>Storage: media {fmt.bytes(d.usage.total)} (rendered & story files {fmt.bytes(d.usage.stories)}, library {fmt.bytes(d.usage.library)})</div>
            <div>{d.retention.candidates.length ? <>Retention would remove <b>{d.retention.candidates.length}</b> rendered file(s), freeing {fmt.bytes(d.retention.bytes)}; {d.retention.keptCount} kept.</> : `Nothing older than ${d.retention.days} days to remove; ${d.retention.keptCount} file(s) kept.`}</div>
            {d.retention.candidates.length > 0 && <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>Review & delete now…</Button>}
          </div>}
        </div>
      </div>
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Delete old rendered videos?" width={620} footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" onClick={apply}>Delete {d?.retention.candidates.length} file(s)</Button></>}>
        <Notice tone="warn">This permanently deletes these rendered MP4 files. Stories, scripts, narration, footage and thumbnails stay; a story can be re-rendered later.</Notice>
        <div className="max-h-64 overflow-auto mt-2 text-[11.5px]">{d?.retention.candidates.map((c: any) => <div key={c.storyId + c.file} className="py-0.5 border-b border-line">{c.storyId}/{c.file} · {fmt.bytes(c.bytes)} · {c.ageDays} days · {c.reason}</div>)}</div>
      </Modal>
    </Card>
  );
}
