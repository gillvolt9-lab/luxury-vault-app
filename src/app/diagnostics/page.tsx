'use client';
import Link from 'next/link';
import { CheckCircle2 } from 'lucide-react';
import { useApi, fmt } from '@/lib/api';
import { Page, Card, Badge, Async, Empty } from '@/components/ui';

const TONE: Record<string, any> = { critical: 'bad', warning: 'warn', info: 'muted' };

/** What is wrong right now, measured from jobs, stories, files and providers — each finding says what to do. */
export default function DiagnosticsPage() {
  const q = useApi<any>('/api/diagnostics', 15000);
  return (
    <Page title="Diagnostics" subtitle="Problems the app has detected in itself, with the fix for each. Nothing here is changed automatically.">
      <Async q={q}>{(d: any) => (
        <Card title={d.ok ? 'No problems need attention' : `${d.findings.filter((f: any) => f.severity !== 'info').length} problem(s) need attention`} subtitle={`Checked ${fmt.ago(d.at)} · refreshes every 15 s · critical findings are also sent as alerts`} pad={false}>
          {!d.findings.length ? <Empty icon={<CheckCircle2 className="w-4 h-4" />} title="All clear">Queues are moving, providers are healthy and active stories have their media.</Empty> : (
            <div className="divide-y divide-line">{d.findings.map((f: any) => (
              <div key={f.id} className="px-4 py-3 flex gap-3 items-start">
                <Badge tone={TONE[f.severity]}>{f.severity}</Badge>
                <div className="flex-1 min-w-0 text-[12.5px]">
                  <div className="font-medium">{f.title} <span className="text-ink-3 font-normal">· {f.area}</span></div>
                  <div className="text-ink-2 mt-0.5 break-words">{f.detail}</div>
                  <div className="text-ink-3 mt-1">Fix: {f.fix}{f.href && <> <Link href={f.href} className="text-gold hover:underline">Open →</Link></>}</div>
                </div>
              </div>))}</div>)}
        </Card>
      )}</Async>
    </Page>
  );
}
