'use client';
import Link from 'next/link';
import { useApi, fmt } from '@/lib/api';
import { Card, Badge, Async, Button } from '@/components/ui';
import { CloudPanel } from '@/components/CloudPanel';
import { cn } from '@/lib/utils';

const WHERE: Record<string, { label: string; tone: any }> = {
  verified_remote: { label: 'Verified remote', tone: 'ok' }, verified_local: { label: 'Verified local (Mac)', tone: 'silver' }, hybrid: { label: 'Hybrid', tone: 'gold' },
  partial: { label: 'Partial / not yet exercised', tone: 'muted' }, blocked_credentials: { label: 'Blocked: credentials', tone: 'bad' }, requires_approval: { label: 'Requires your approval', tone: 'warn' },
  not_implemented: { label: 'Not implemented', tone: 'muted' }, unhealthy: { label: 'Unhealthy', tone: 'bad' },
};

/** Live operational readiness: blockers/warnings and where every capability runs (incl. with the Mac off). */
export function Readiness() {
  const q = useApi<any>('/api/readiness');
  return (
    <div id="readiness" className="space-y-4">
      <Async q={q} rows={5}>{d => (<>
        <Card title="Setup & readiness" subtitle={`Checked ${fmt.ago(d.at)} · ${d.summary.blockers} blocker(s), ${d.summary.warnings} warning(s)`} actions={<Button size="sm" onClick={q.reload}>Re-check</Button>}>
          <div className="space-y-1.5">{d.checks.map((c: any) => (
            <div key={c.item} className="grid grid-cols-[84px_170px_1fr_auto] gap-3 items-start text-[12px] py-1 border-b border-line last:border-0">
              <Badge tone={c.level === 'ok' ? 'ok' : c.level === 'warning' ? 'warn' : 'bad'}>{c.level}</Badge><span>{c.item}</span>
              <span className="text-ink-2">{c.detail}{c.fix && <span className="block text-[11px] text-ink-3">Fix: {c.fix}</span>}</span>
              {c.href ? <Link href={c.href} className="text-gold text-[11.5px]">Open →</Link> : <span />}
            </div>))}</div>
        </Card>
        <CloudPanel onChange={q.reload} />
        <Card title="What runs where — and what happens when the Mac is off" subtitle="Derived from live state; nothing is marked remote unless it has actually run remotely" pad={false}>
          <table className="w-full text-[12px]"><thead><tr className="text-left text-ink-3 border-b border-line"><th className="font-medium px-4 py-2">Capability</th><th className="font-medium">Status</th><th className="font-medium">Evidence</th><th className="font-medium pr-4">With the Mac off</th></tr></thead>
            <tbody>{d.capabilities.map((c: any) => (
              <tr key={c.capability} className="border-b border-line last:border-0 align-top"><td className="px-4 py-2"><div className="text-ink-3 text-[10.5px] uppercase">{c.area}</div>{c.capability}</td>
                <td className="py-2"><span className={cn('inline-block')}><Badge tone={WHERE[c.state].tone}>{WHERE[c.state].label}</Badge></span></td>
                <td className="py-2 text-ink-2 pr-3">{c.evidence}</td><td className="py-2 pr-4 text-ink-2">{c.whenMacOff}</td></tr>))}</tbody></table>
        </Card>
      </>)}</Async>
    </div>
  );
}
