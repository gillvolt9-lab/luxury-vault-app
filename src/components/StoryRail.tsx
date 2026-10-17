'use client';
import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useApi, STAGE_LABEL } from '@/lib/api';
import { Thumb, Badge, statusTone, Loading, ErrorBox, Empty } from './ui';

/** Left-hand story selector shared by the per-story workspaces. */
export default function StoryRail({ selected, onSelect, statuses = 'in_production,awaiting_approval,approved,blocked,published', note, filter, title = 'Stories' }: {
  selected: string | null; onSelect: (id: string) => void; statuses?: string; note?: (s: any) => React.ReactNode; filter?: (s: any) => boolean; title?: string;
}) {
  const q = useApi<any[]>(`/api/stories?status=${statuses}`, 8000);
  const [term, setTerm] = useState('');
  const list = useMemo(() => (q.data || []).filter(s => (!filter || filter(s)) && s.title.toLowerCase().includes(term.toLowerCase())), [q.data, term, filter]);
  return (
    <div className="card w-[290px] shrink-0 flex flex-col max-h-[calc(100vh-150px)] sticky top-0">
      <div className="px-3 pt-3 pb-2 space-y-2 border-b border-line">
        <div className="flex items-center justify-between"><span className="label">{title}</span><span className="text-[11px] text-ink-3 tabular">{list.length}</span></div>
        <div className="relative"><Search className="w-3.5 h-3.5 text-ink-3 absolute left-2.5 top-2" /><input value={term} onChange={e => setTerm(e.target.value)} placeholder="Filter" className="input pl-8 h-7.5 text-[12px]" aria-label="Filter stories" /></div>
      </div>
      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {q.error && !q.data ? <ErrorBox error={q.error} retry={q.reload} /> : !q.data ? <Loading rows={5} /> : !list.length ? <Empty title="No stories here yet">Start one from Discover or let the runner pick from the idea inbox.</Empty> :
          list.map(s => (
            <button key={s.id} onClick={() => onSelect(s.id)} className={cn('w-full flex gap-2.5 p-2 rounded-lg text-left transition-colors', selected === s.id ? 'bg-gold/10 ring-1 ring-gold/30' : 'hover:bg-surface-3')}>
              <Thumb src={s.thumbnail} className="w-14" />
              <div className="min-w-0 flex-1">
                <div className="text-[12px] text-ink leading-snug line-clamp-2">{s.title}</div>
                <div className="flex items-center gap-1 mt-1 flex-wrap">
                  <Badge tone={statusTone(s.status)}>{s.status === 'in_production' ? (STAGE_LABEL[s.stage] || 'Done') : s.status.replace('_', ' ')}</Badge>
                  {note?.(s)}
                </div>
              </div>
            </button>
          ))}
      </div>
    </div>
  );
}
