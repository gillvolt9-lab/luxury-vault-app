'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Bot, CheckCircle2, AlertTriangle, XCircle, Info } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Card, Button, Segmented, Modal, Notice, useToast } from '@/components/ui';
import { cn } from '@/lib/utils';

const ICON: Record<string, any> = { ok: <CheckCircle2 className="w-3.5 h-3.5 text-ok" />, warning: <AlertTriangle className="w-3.5 h-3.5 text-warn" />, blocker: <XCircle className="w-3.5 h-3.5 text-bad" />, info: <Info className="w-3.5 h-3.5 text-info" /> };

/** Autonomous Mode: one switch, gated by a live readiness checklist; shows exactly where it runs and what it will (not) publish. */
export function AutonomyCard({ onChange }: { onChange?: () => void }) {
  const q = useApi<any>('/api/autonomy', 20000);
  const [confirm, setConfirm] = useState(false);
  const [approval, setApproval] = useState<'manual' | 'auto_on_pass' | 'auto_on_pass_warning'>('manual');
  const toast = useToast();
  const d = q.data;
  const apply = async (enabled: boolean) => {
    try { await api('/api/autonomy', { body: { enabled, approval } }); toast(enabled ? 'Autonomous Mode is on' : 'Autonomous Mode is off — runner paused, queued work kept', 'success'); setConfirm(false); q.reload(); onChange?.(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  if (!d) return <Card title="Autonomous Mode"><div className="text-[12px] text-ink-3">{q.error || 'Checking readiness…'}</div></Card>;
  const where = d.items.find((i: any) => i.id === 'where');
  return (
    <Card title={<span className="flex items-center gap-2"><Bot className="w-4 h-4 text-gold" />Autonomous Mode</span>} subtitle="Discovery → research → script → narration → footage → render → QC → approval policy → scheduling, without you. Publishing permissions are separate and unchanged."
      actions={d.enabled ? <Button variant="danger" onClick={() => apply(false)}>Turn off</Button> : <Button variant="primary" disabled={d.blockers > 0} onClick={() => setConfirm(true)}>Turn on…</Button>}>
      <div className="flex flex-wrap items-center gap-3 mb-3 text-[12.5px]">
        <span className={cn('px-2.5 py-1 rounded-full border font-medium', d.enabled ? 'border-ok/40 text-ok bg-ok/10' : 'border-line-2 text-ink-3')}>{d.enabled ? 'ON' : 'OFF'}</span>
        <span className="text-ink-2">{where?.detail}</span>
        {d.blockers > 0 && <span className="text-bad">{d.blockers} blocker(s) must be fixed first</span>}
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-1">{d.items.map((i: any) => (
        <div key={i.id} className="flex items-start gap-2 text-[12px] py-1 border-b border-line">
          <span className="mt-0.5">{ICON[i.level]}</span><span className="w-40 shrink-0">{i.label}</span><span className="text-ink-3 flex-1">{i.detail}</span>{i.href && <Link href={i.href} className="text-gold text-[11px]">Fix →</Link>}
        </div>))}</div>
      <div className="text-[10.5px] text-ink-3 mt-2">Checked {fmt.ago(d.at)} from live state.</div>
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Turn on Autonomous Mode?" width={560} footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="primary" onClick={() => apply(true)}>Turn on</Button></>}>
        <div className="space-y-3 text-[12.5px]">
          <p>The runner will start, find stories on its own and produce videos into your publishing slots.</p>
          {where?.level === 'warning' && <Notice tone="warn">{where.detail}</Notice>}
          <div><div className="label mb-1">Approval</div><Segmented value={approval} onChange={setApproval} options={[{ id: 'manual', label: 'I approve every video' }, { id: 'auto_on_pass', label: 'Auto-approve clean QC passes' }, { id: 'auto_on_pass_warning', label: 'Auto-approve passes incl. warnings' }]} />
            <p className="text-[11px] text-ink-3 mt-1">Auto-approval only applies to a clean PASS; anything with a warning (duplicate topic, ShareAlike imagery, sensitive subject…) waits for you.</p></div>
          <p className="text-[11.5px] text-ink-3">{d.items.find((i: any) => i.id === 'publishing')?.detail}. Live publishing still needs its own authorization in Settings.</p>
        </div>
      </Modal>
    </Card>
  );
}
