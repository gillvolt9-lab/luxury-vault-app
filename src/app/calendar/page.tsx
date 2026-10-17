'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, CalendarClock } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Page, Card, Button, Badge, Async, Empty, Modal, Field, Segmented, useToast, StatusBadge, statusTone, Thumb } from '@/components/ui';
import { cn } from '@/lib/utils';

const parts = (iso: string | Date, tz: string) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso)).map(p => [p.type, p.value]));
const dayKey = (iso: string | Date, tz: string) => { const p = parts(iso, tz); return `${p.year}-${p.month}-${p.day}`; };
const COLORS: Record<string, string> = { in_production: 'bg-info/15 border-info/40 text-info', awaiting_approval: 'bg-warn/15 border-warn/40 text-warn', approved: 'bg-gold/15 border-gold/45 text-gold-2', published: 'bg-ok/15 border-ok/40 text-ok', blocked: 'bg-bad/15 border-bad/40 text-bad' };

export default function CalendarPage() {
  const stories = useApi<any[]>('/api/stories', 10000);
  const runner = useApi<any>('/api/runner', 20000);
  const [view, setView] = useState<'week' | 'month'>('week');
  const [offset, setOffset] = useState(0);
  const [edit, setEdit] = useState<any>(null);
  const tz = runner.data?.settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;

  const days = useMemo(() => {
    const now = new Date();
    if (view === 'week') { const start = new Date(now); start.setDate(now.getDate() - ((now.getDay() + 6) % 7) + offset * 7); return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 12)); }
    const first = new Date(now.getFullYear(), now.getMonth() + offset, 1, 12); const lead = (first.getDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + i, 12));
  }, [view, offset]);
  const events = useMemo(() => (stories.data || []).filter(s => s.slot || s.publication?.publishedAt).map(s => ({ ...s, at: s.publication?.publishedAt || s.publication?.publishAt || s.slot })), [stories.data]);
  const openSlots = (runner.data?.slots || []).filter((x: any) => !x.story);
  const unscheduled = (stories.data || []).filter(s => !s.slot && ['in_production', 'awaiting_approval', 'approved'].includes(s.status));
  const hours = [6, 8, 10, 12, 14, 16, 18, 20, 22];
  const label = view === 'week' ? `${days[0].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${days[6].toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : days[10].toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <Page title="Publishing Calendar" subtitle={`Plan and manage your content schedule · times shown in ${tz}`}
      actions={<><Button size="sm" onClick={() => setOffset(0)}>Today</Button><Button size="sm" variant="ghost" onClick={() => setOffset(o => o - 1)} aria-label="Previous"><ChevronLeft className="w-4 h-4" /></Button><span className="text-[13px] w-56 text-center tabular">{label}</span><Button size="sm" variant="ghost" onClick={() => setOffset(o => o + 1)} aria-label="Next"><ChevronRight className="w-4 h-4" /></Button><Segmented value={view} onChange={v => { setView(v); setOffset(0); }} options={[{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }]} /></>}>
      <Reschedule story={edit} slots={openSlots} tz={tz} onClose={() => setEdit(null)} onDone={() => { setEdit(null); stories.reload(); runner.reload(); }} />
      <div className="grid grid-cols-[1fr_300px] gap-4 items-start">
        <Card pad={false}>
          <Async q={stories} rows={8}>{() => view === 'week' ? (
            <div className="grid grid-cols-[52px_repeat(7,1fr)]">
              <div />
              {days.map(d => { const today = dayKey(d, tz) === dayKey(new Date(), tz); return <div key={+d} className="px-2 py-2.5 text-center border-b border-l border-line"><div className="text-[11px] text-ink-3 uppercase">{d.toLocaleDateString(undefined, { weekday: 'short' })}</div><div className={cn('text-[15px] tabular mt-0.5 w-7 h-7 mx-auto rounded-full grid place-items-center', today && 'bg-gold text-gold-ink font-semibold')}>{d.getDate()}</div></div>; })}
              {hours.map(h => (
                <div key={h} className="contents">
                  <div className="text-[10.5px] text-ink-3 text-right pr-2 pt-1 tabular border-b border-line h-[68px]">{h % 12 || 12} {h < 12 ? 'AM' : 'PM'}</div>
                  {days.map(d => {
                    const k = dayKey(d, tz);
                    const evs = events.filter(e => dayKey(e.at, tz) === k && Math.floor(+parts(e.at, tz).hour / 2) * 2 === h);
                    const slots = openSlots.filter((s: any) => dayKey(s.at, tz) === k && Math.floor(+parts(s.at, tz).hour / 2) * 2 === h);
                    return <div key={+d} className="border-l border-b border-line p-1 space-y-1 h-[68px] overflow-hidden">
                      {evs.map(e => <button key={e.id} onClick={() => e.status !== 'published' && setEdit(e)} className={cn('w-full text-left rounded-md border px-1.5 py-1 text-[10.5px] leading-tight', COLORS[e.status] || 'bg-surface-3 border-line-2')}><div className="truncate font-medium">{e.title}</div><div className="opacity-75 tabular">{fmt.time(e.at, tz)} · YouTube</div></button>)}
                      {slots.map((s: any) => <div key={s.at} className="rounded-md border border-dashed border-line-2 px-1.5 py-1 text-[10.5px] text-ink-3 tabular">{fmt.time(s.at, tz)} open</div>)}
                    </div>;
                  })}
                </div>))}
            </div>
          ) : (
            <div className="grid grid-cols-7">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d} className="text-[11px] text-ink-3 uppercase text-center py-2 border-b border-line">{d}</div>)}
              {days.map(d => { const k = dayKey(d, tz); const evs = events.filter(e => dayKey(e.at, tz) === k); const other = d.getMonth() !== days[10].getMonth(); return (
                <div key={+d} className={cn('min-h-[104px] border-b border-r border-line p-1.5', other && 'opacity-40')}>
                  <div className={cn('text-[11.5px] tabular mb-1', k === dayKey(new Date(), tz) ? 'text-gold font-semibold' : 'text-ink-3')}>{d.getDate()}</div>
                  <div className="space-y-1">{evs.slice(0, 3).map(e => <button key={e.id} onClick={() => e.status !== 'published' && setEdit(e)} className={cn('w-full text-left rounded border px-1 text-[10.5px] truncate', COLORS[e.status])}>{fmt.time(e.at, tz)} {e.title}</button>)}{evs.length > 3 && <div className="text-[10.5px] text-ink-3">+{evs.length - 3} more</div>}</div>
                </div>); })}
            </div>
          )}</Async>
        </Card>
        <div className="space-y-4">
          <Card title="Upcoming">
            {events.filter(e => Date.parse(e.at) > Date.now()).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, 8).map(e => (
              <button key={e.id} onClick={() => setEdit(e)} className="w-full flex gap-2.5 py-2 border-b border-line last:border-0 text-left">
                <Thumb src={e.thumbnail} className="w-12" ratio="1/1" />
                <div className="min-w-0 flex-1"><div className="text-[12px] truncate">{e.title}</div><div className="text-[11px] text-ink-3">{fmt.dt(e.at, tz)}</div><Badge tone={statusTone(e.status)}>{e.status.replace('_', ' ')}</Badge></div>
              </button>))}
            {!events.some(e => Date.parse(e.at) > Date.now()) && <Empty icon={<CalendarClock className="w-4 h-4" />} title="Nothing scheduled" />}
          </Card>
          <Card title="Needs a slot" subtitle="Active stories without a publication time">
            {unscheduled.length ? unscheduled.map(s => <div key={s.id} className="flex items-center gap-2 py-1.5 border-b border-line last:border-0"><div className="flex-1 min-w-0 text-[12px] truncate">{s.title}</div><Button size="sm" onClick={() => setEdit(s)}>Schedule</Button></div>) : <div className="text-ink-3 text-[12px]">Every active story has a slot.</div>}
          </Card>
          <Card title="Legend">{Object.entries(COLORS).map(([k, c]) => <div key={k} className="flex items-center gap-2 text-[12px] py-0.5"><span className={cn('w-3 h-3 rounded border', c)} />{k.replace('_', ' ')}</div>)}<div className="flex items-center gap-2 text-[12px] py-0.5"><span className="w-3 h-3 rounded border border-dashed border-line-2" />open runner slot</div></Card>
        </div>
      </div>
    </Page>
  );
}

function Reschedule({ story, slots, tz, onClose, onDone }: any) {
  const [choice, setChoice] = useState('');
  const [custom, setCustom] = useState('');
  const toast = useToast();
  if (!story) return null;
  const submit = async (slot: string | null) => {
    try { await api(`/api/stories/${story.id}/action`, { body: { action: 'schedule', slot } }); toast(slot ? `Scheduled for ${fmt.dt(slot, tz)}` : 'Unscheduled', 'success'); onDone(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const value = choice === 'custom' ? (custom ? new Date(custom).toISOString() : '') : choice;
  return (
    <Modal open onClose={onClose} title="Schedule publication" footer={<>{story.slot && <Button variant="ghost" onClick={() => submit(null)}>Unschedule</Button>}<div className="flex-1" /><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!value} onClick={() => submit(value)}>Save</Button></>}>
      <div className="space-y-4">
        <div><div className="text-[13px]">{story.title}</div><div className="mt-1 flex items-center gap-2"><StatusBadge status={story.status} /><span className="text-[12px] text-ink-3">{story.slot ? `Currently ${fmt.dt(story.slot, tz)}` : 'Not scheduled'}</span></div></div>
        <Field label="Open runner slot"><select className="input" value={choice} onChange={e => setChoice(e.target.value)}><option value="">Choose…</option>{slots.map((s: any) => <option key={s.at} value={s.at}>{fmt.dt(s.at, tz)}</option>)}<option value="custom">Custom time…</option></select></Field>
        {choice === 'custom' && <Field label="Custom time (this Mac’s local time)"><input type="datetime-local" className="input" value={custom} onChange={e => setCustom(e.target.value)} /></Field>}
        <p className="text-[11.5px] text-ink-3">Two stories cannot share a slot. Approved videos are uploaded up to 6 hours early and held private until the slot by YouTube’s own scheduler.</p>
        {story.status !== 'approved' && <Link href={`/qc?story=${story.id}`} className="text-[12px] text-gold">Needs approval before it can publish →</Link>}
      </div>
    </Modal>
  );
}
