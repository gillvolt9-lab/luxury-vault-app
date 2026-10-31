'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, CalendarClock, ExternalLink } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Page, Card, Button, Badge, Async, Empty, Modal, Field, Segmented, useToast, Thumb, Notice, ActionButton, FormatBadge } from '@/components/ui';
import { cn } from '@/lib/utils';

// All dates are bucketed and labelled in the channel timezone (Settings → Runner), never this Mac's zone.
const parts = (iso: string | Date, tz: string) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(new Date(iso)).map(p => [p.type, p.value]));
const dayKey = (iso: string | Date, tz: string) => { const p = parts(iso, tz); return `${p.year}-${p.month}-${p.day}`; };
const TONE: Record<string, string> = { muted: 'bg-surface-3 border-line-2 text-ink-2', info: 'bg-info/15 border-info/40 text-info', warn: 'bg-warn/15 border-warn/40 text-warn', bad: 'bg-bad/15 border-bad/40 text-bad', gold: 'bg-gold/15 border-gold/45 text-gold-2', silver: 'bg-white/5 border-line-2 text-ink-2', ok: 'bg-ok/15 border-ok/40 text-ok' };
type View = 'day' | 'week' | 'month' | 'agenda';

export default function CalendarPage() {
  const [view, setView] = useState<View>('week');
  const [offset, setOffset] = useState(0);
  const [sel, setSel] = useState<any>(null);
  const range = useMemo(() => {
    const now = Date.now(), D = 864e5;
    if (view === 'day') return { from: now + offset * D - D, to: now + offset * D + 2 * D };
    if (view === 'week') return { from: now + offset * 7 * D - 8 * D, to: now + offset * 7 * D + 8 * D };
    if (view === 'month') return { from: now + offset * 31 * D - 45 * D, to: now + offset * 31 * D + 45 * D };
    return { from: now - D, to: now + 60 * D };
  }, [view, offset]);
  const q = useApi<any>(`/api/calendar?from=${new Date(range.from).toISOString()}&to=${new Date(range.to).toISOString()}`, 15000);
  const tz = q.data?.timezone || 'America/New_York';
  const days = useMemo(() => {
    const D = 864e5, base = new Date(Date.now() + (view === 'day' ? offset : 0) * D);
    if (view === 'day') return [base];
    if (view === 'week') { const p = parts(base, tz); const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday); return Array.from({ length: 7 }, (_, i) => new Date(base.getTime() + (offset * 7 - dow + i) * D)); }
    const p = parts(base, tz); const first = new Date(Date.UTC(+p.year, +p.month - 1 + offset, 1, 12)); const lead = (first.getUTCDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(first.getTime() + (i - lead) * D));
  }, [view, offset, tz]);
  const label = !days.length ? '' : view === 'day' ? days[0].toLocaleDateString(undefined, { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }) : view === 'week' ? `${days[0].toLocaleDateString(undefined, { timeZone: tz, month: 'short', day: 'numeric' })} – ${days[6].toLocaleDateString(undefined, { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' })}` : view === 'month' ? days[10].toLocaleDateString(undefined, { timeZone: tz, month: 'long', year: 'numeric' }) : 'Next 60 days';
  const entries: any[] = q.data?.entries || [];
  const slots: string[] = q.data?.openSlots || [];
  const at = (k: string) => entries.filter(e => dayKey(e.at, tz) === k);
  const Chip = ({ e }: { e: any }) => <button onClick={() => setSel(e)} className={cn('w-full text-left rounded-md border px-1.5 py-1 text-[10.5px] leading-tight', TONE[e.tone])}><div className="truncate font-medium">{e.format === 'longform' ? '▶ ' : ''}{e.title}</div><div className="opacity-80 tabular truncate">{fmt.time(e.at, tz)} · {e.label}</div></button>;

  return (
    <Page title="Publishing Calendar" subtitle={`Every scheduled, published and in-progress video · times in ${tz}`}
      actions={<><Button size="sm" onClick={() => setOffset(0)}>Today</Button><Button size="sm" variant="ghost" onClick={() => setOffset(o => o - 1)} aria-label="Previous" disabled={view === 'agenda'}><ChevronLeft className="w-4 h-4" /></Button><span className="text-[13px] w-60 text-center tabular">{label}</span><Button size="sm" variant="ghost" onClick={() => setOffset(o => o + 1)} aria-label="Next" disabled={view === 'agenda'}><ChevronRight className="w-4 h-4" /></Button><Segmented value={view} onChange={(v: View) => { setView(v); setOffset(0); }} options={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'agenda', label: 'Agenda' }]} /></>}>
      {q.data && <div className="mb-3 flex flex-wrap gap-2 text-[12px]">
        <Badge tone={q.data.runnerState === 'running' ? 'ok' : 'silver'}>Runner {q.data.runnerState}</Badge>
        <Badge tone={q.data.publishingMode === 'live' ? 'ok' : 'rose'}>{q.data.publishingMode === 'live' ? 'Live uploads' : 'Dry run — nothing is sent to YouTube'}</Badge>
        <Badge tone="silver">Visibility {q.data.privacy}</Badge><Badge tone="silver">Max {q.data.maxUploadsPerDay} uploads/day</Badge>
        <Badge tone="muted">Missed slot → {q.data.missedSlotPolicy === 'unschedule' ? 'unschedule & alert' : 'next free slot'}</Badge>
        {q.data.runnerState !== 'running' && <span className="text-ink-3">Scheduling is paused: scheduled videos wait until you resume the runner.</span>}
      </div>}
      <Inspector entry={sel} tz={tz} openSlots={slots} onClose={() => setSel(null)} onDone={() => { setSel(null); q.reload(); }} />
      <div className="grid grid-cols-[1fr_300px] gap-4 items-start">
        <Card pad={false}>
          <Async q={q} rows={8}>{() => view === 'agenda' ? (
            <div className="divide-y divide-line">{entries.filter(e => Date.parse(e.at) >= Date.now() - 864e5).length ? entries.filter(e => Date.parse(e.at) >= Date.now() - 864e5).map(e => (
              <button key={e.id} onClick={() => setSel(e)} className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2/50">
                <div className="w-32 text-[12px] tabular text-ink-2">{fmt.dt(e.at, tz)}</div><Thumb src={e.thumbnail} className="w-14" /><div className="flex-1 min-w-0 text-[12.5px] truncate">{e.title} <FormatBadge format={e.format} /></div><span className={cn('text-[11px] px-2 py-0.5 rounded border', TONE[e.tone])}>{e.label}</span></button>))
              : <Empty icon={<CalendarClock className="w-4 h-4" />} title="Nothing scheduled in the next 60 days" />}</div>
          ) : view === 'month' ? (
            <div className="grid grid-cols-7">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d} className="text-[11px] text-ink-3 uppercase text-center py-2 border-b border-line">{d}</div>)}
              {days.map(d => { const k = dayKey(d, tz), evs = at(k), other = parts(d, tz).month !== parts(days[10], tz).month; return (
                <div key={+d} className={cn('min-h-[104px] border-b border-r border-line p-1.5', other && 'opacity-40')}>
                  <div className={cn('text-[11.5px] tabular mb-1', k === dayKey(new Date(), tz) ? 'text-gold font-semibold' : 'text-ink-3')}>{+parts(d, tz).day}</div>
                  <div className="space-y-1">{evs.slice(0, 3).map(e => <Chip key={e.id} e={e} />)}{evs.length > 3 && <button className="text-[10.5px] text-ink-3" onClick={() => { setView('day'); setOffset(Math.round((+d - Date.now()) / 864e5)); }}>+{evs.length - 3} more</button>}</div>
                </div>); })}
            </div>
          ) : (
            <div className={cn('grid', view === 'day' ? 'grid-cols-[52px_1fr]' : 'grid-cols-[52px_repeat(7,1fr)]')}>
              <div />
              {days.map(d => { const today = dayKey(d, tz) === dayKey(new Date(), tz); return <div key={+d} className="px-2 py-2.5 text-center border-b border-l border-line"><div className="text-[11px] text-ink-3 uppercase">{parts(d, tz).weekday}</div><div className={cn('text-[15px] tabular mt-0.5 w-7 h-7 mx-auto rounded-full grid place-items-center', today && 'bg-gold text-gold-ink font-semibold')}>{+parts(d, tz).day}</div></div>; })}
              {[0, 6, 8, 10, 12, 14, 16, 18, 20, 22].map((h, hi, arr) => (
                <div key={h} className="contents">
                  <div className="text-[10.5px] text-ink-3 text-right pr-2 pt-1 tabular border-b border-line h-[72px]">{h % 12 || 12} {h < 12 ? 'AM' : 'PM'}</div>
                  {days.map(d => {
                    const k = dayKey(d, tz), next = arr[hi + 1] ?? 24, inHour = (iso: string) => dayKey(iso, tz) === k && +parts(iso, tz).hour >= h && +parts(iso, tz).hour < next;
                    return <div key={+d} className="border-l border-b border-line p-1 space-y-1 h-[72px] overflow-y-auto">
                      {entries.filter(e => inHour(e.at)).map(e => <Chip key={e.id} e={e} />)}
                      {slots.filter(inHour).map(s => <div key={s} className="rounded-md border border-dashed border-line-2 px-1.5 py-1 text-[10.5px] text-ink-3 tabular">{fmt.time(s, tz)} open slot</div>)}
                    </div>;
                  })}
                </div>))}
            </div>
          )}</Async>
        </Card>
        <div className="space-y-4">
          <Card title="Needs a time" subtitle="In progress or approved, not yet scheduled">
            {q.data?.unscheduled?.length ? q.data.unscheduled.map((e: any) => <button key={e.id} onClick={() => setSel(e)} className="w-full flex items-center gap-2 py-1.5 border-b border-line last:border-0 text-left"><div className="flex-1 min-w-0 text-[12px] truncate">{e.title} <FormatBadge format={e.format} /></div><span className={cn('text-[10.5px] px-1.5 rounded border', TONE[e.tone])}>{e.label}</span></button>) : <div className="text-ink-3 text-[12px]">Nothing waiting for a time.</div>}
          </Card>
          <Card title="Lifecycle">{q.data && Object.entries(q.data.states).map(([k, v]: any) => <div key={k} className="flex items-center gap-2 text-[11.5px] py-0.5"><span className={cn('w-3 h-3 rounded border', TONE[v.tone])} />{v.label}</div>)}<div className="flex items-center gap-2 text-[11.5px] py-0.5"><span className="w-3 h-3 rounded border border-dashed border-line-2" />open runner slot</div>
            <p className="text-[10.5px] text-ink-3 mt-2">“Published” only appears once YouTube confirms the video is public with its video ID.</p></Card>
        </div>
      </div>
    </Page>
  );
}

function Inspector({ entry, tz, openSlots, onClose, onDone }: any) {
  const [choice, setChoice] = useState('');
  const [local, setLocal] = useState('');
  const toast = useToast();
  if (!entry) return null;
  const act = async (body: any, msg: string) => { try { await api(`/api/stories/${entry.id}/action`, { body }); toast(msg, 'success'); onDone(); } catch (e: any) { toast(e.message, 'error'); } };
  const canSchedule = !entry.videoId && !['published', 'uploaded', 'publishing', 'cancelled', 'dry_run'].includes(entry.lifecycle);
  return (
    <Modal open onClose={onClose} title={entry.title} width={560} footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <div className="space-y-3 text-[12.5px]">
        <div className="flex items-center gap-2 flex-wrap"><span className={cn('px-2 py-0.5 rounded border text-[11.5px]', TONE[entry.tone])}>{entry.label}</span>{entry.qc && <Badge tone={entry.qc.verdict.startsWith('PASS') ? 'ok' : 'bad'}>QC {entry.qc.verdict} {entry.qc.score}</Badge>}<span className="text-ink-3">{entry.at ? fmt.dt(entry.at, tz) : 'No time set'}</span></div>
        {entry.error && <Notice tone="warn">{entry.error}</Notice>}
        {entry.missedSlots?.length > 0 && <div className="text-[11.5px] text-warn">Missed slot(s): {entry.missedSlots.map((s: string) => fmt.dt(s, tz)).join(', ')}</div>}
        <div className="flex flex-wrap gap-2">
          <Link href={`/story?story=${entry.id}`} className="btn btn-sm">Open story</Link>
          <Link href={`/editor?story=${entry.id}`} className="btn btn-sm">Video editor</Link>
          {entry.lifecycle === 'awaiting_review' && <Link href={`/qc?story=${entry.id}`} className="btn btn-sm btn-primary">Review & approve</Link>}
          {entry.url && <a href={entry.url} target="_blank" rel="noreferrer" className="btn btn-sm"><ExternalLink className="w-3 h-3" />YouTube</a>}
          {['failed', 'qc_failed'].includes(entry.lifecycle) && <ActionButton size="sm" action={() => api(`/api/stories/${entry.id}/action`, { body: { action: 'unblock' } })} success="Unblocked — the runner resumes from the last valid stage" onDone={onDone}>Resume from last valid stage</ActionButton>}
        </div>
        {canSchedule && <div className="space-y-2 pt-2 border-t border-line">
          <Field label="Move to an open runner slot"><select className="input" value={choice} onChange={e => setChoice(e.target.value)}><option value="">Choose…</option>{openSlots.slice(0, 40).map((s: string) => <option key={s} value={s}>{fmt.dt(s, tz)}</option>)}</select></Field>
          <Field label={`Or a custom time in ${tz}`} hint="Interpreted in the channel timezone, including daylight-saving changes"><input type="datetime-local" className="input" value={local} onChange={e => setLocal(e.target.value)} /></Field>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" disabled={!choice && !local} onClick={() => act(local ? { action: 'schedule', local } : { action: 'schedule', slot: choice }, 'Schedule saved')}>Save time</Button>
            {entry.slot && <Button size="sm" variant="ghost" onClick={() => act({ action: 'schedule', slot: null }, 'Unscheduled')}>Unschedule</Button>}
          </div>
          {entry.lifecycle !== 'scheduled' && entry.lifecycle !== 'ready_to_schedule' && entry.lifecycle !== 'paused' && <p className="text-[11px] text-ink-3">This video still needs QC and approval before it can publish at its time.</p>}
        </div>}
      </div>
    </Modal>
  );
}
