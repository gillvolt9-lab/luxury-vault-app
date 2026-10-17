'use client';
import { useState } from 'react';
import { Check, X, Pencil, ExternalLink, ShieldCheck, AlertTriangle, BookOpen, Newspaper } from 'lucide-react';
import { api, useStoryParam, fmt } from '@/lib/api';
import { Page, Card, Button, Badge, Async, Empty, Notice, Progress, useToast, Tabs } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl, NoStory } from '@/components/story';
import { cn } from '@/lib/utils';

export default function ResearchPage() {
  const [id, setId] = useStoryParam('research');
  const q = useStory(id);
  const [tab, setTab] = useState<'claims' | 'sources' | 'history'>('claims');
  return (
    <Page title="Research & Fact-Check" subtitle="Every claim is traced to sources, scored for corroboration, and gated before scripting." wide>
      <div className="flex gap-4 items-start">
        <StoryRail selected={id} onSelect={setId} statuses="in_production,awaiting_approval,approved,blocked,published" />
        {!id ? <NoStory what="review its research" /> : (
          <div className="flex-1 min-w-0">
            <Async q={q} rows={8}>{s => {
              const r = s.research;
              const pending = r?.claims.filter((c: any) => c.review === 'pending').length || 0;
              return (
                <div className="space-y-4">
                  <Card>
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="label">Subject</div>
                        <h2 className="font-display text-[22px] mt-1">{r?.entity || s.title}</h2>
                        {r && <p className="text-ink-2 mt-2 max-w-3xl">{r.summary}</p>}
                        {r?.angle && <p className="text-[12px] text-ink-3 mt-2"><span className="text-rose">Angle:</span> {r.angle}</p>}
                      </div>
                      <div className="shrink-0 w-[220px]"><StageControl story={s} stage="research" reload={q.reload} label={r ? 'Re-research (new snapshot)' : undefined} /></div>
                    </div>
                    {r && <div className="grid grid-cols-4 gap-3 mt-4">
                      <Mini label="Claims" value={r.claims.length} />
                      <Mini label="Verified" value={r.claims.filter((c: any) => ['auto', 'approved', 'corrected'].includes(c.review)).length} tone="ok" />
                      <Mini label="Needs review" value={pending} tone={pending ? 'warn' : undefined} />
                      <Mini label="Sources" value={`${r.sources.length} (${r.sources.filter((x: any) => x.primary).length} primary)`} />
                    </div>}
                  </Card>
                  {!r ? <Card><Empty icon={<ShieldCheck className="w-4 h-4" />} title="Not researched yet">Research collects Wikipedia, the original article and corroborating news coverage, then extracts claims with evidence.</Empty></Card> : (
                    <Card pad={false}>
                      <div className="px-4 pt-2"><Tabs value={tab} onChange={setTab} tabs={[{ id: 'claims', label: 'Claims & evidence', count: r.claims.length }, { id: 'sources', label: 'Sources', count: r.sources.length }, { id: 'history', label: 'Snapshots & corrections', count: (s.researchSnapshots?.length || 0) + (r.corrections?.length || 0) }]} /></div>
                      <div className="px-4 pb-4">
                        {tab === 'claims' && <>
                          {pending > 0 && <div className="mb-3"><Notice tone="warn">{pending} claim(s) fell below 60% confidence. Only verified claims are given to the script writer; unreviewed claims also lower the QC score.</Notice></div>}
                          <div className="space-y-2">{r.claims.map((c: any) => <Claim key={c.id} c={c} story={s} sources={r.sources} onDone={q.reload} />)}</div>
                        </>}
                        {tab === 'sources' && <div className="space-y-2">{r.sources.map((src: any) => (
                          <div key={src.id} className="inset p-3 flex gap-3">
                            {src.image ? <img src={src.image} alt="" className="w-20 h-14 object-cover rounded-md" /> : <div className="w-20 h-14 rounded-md bg-surface-3 grid place-items-center text-ink-3">{src.type === 'encyclopedia' ? <BookOpen className="w-4 h-4" /> : <Newspaper className="w-4 h-4" />}</div>}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2"><span className="font-mono text-[11px] text-ink-3">{src.id}</span><a href={src.url} target="_blank" rel="noreferrer" className="text-[12.5px] hover:text-gold truncate">{src.title}</a><ExternalLink className="w-3 h-3 text-ink-3 shrink-0" /></div>
                              <div className="flex gap-1.5 mt-1"><Badge tone="silver">{src.publisher}</Badge><Badge tone={src.primary ? 'gold' : 'muted'}>{src.primary ? 'Primary / reference' : src.type}</Badge>{src.publishedAt && <span className="text-[11px] text-ink-3">{fmt.ago(src.publishedAt)}</span>}</div>
                              {src.excerpt && src.excerpt !== src.title && <p className="text-[12px] text-ink-3 mt-1.5 line-clamp-3">{src.excerpt}</p>}
                            </div>
                          </div>))}</div>}
                        {tab === 'history' && <div className="grid grid-cols-2 gap-4">
                          <div><div className="label mb-2">Research snapshots</div>{(s.researchSnapshots || []).slice().reverse().map((x: any, i: number) => <div key={i} className="flex justify-between text-[12px] py-1.5 border-b border-line"><span>{fmt.dt(x.at)}</span><span className="text-ink-3">{x.claims} claims · {x.sources} sources</span></div>)}</div>
                          <div><div className="label mb-2">Corrections</div>{(r.corrections || []).length ? r.corrections.map((x: any, i: number) => <div key={i} className="text-[12px] py-2 border-b border-line"><div className="text-ink-3 line-through">{x.from}</div><div className="text-ink-2 mt-0.5">{x.to}</div><div className="text-[11px] text-ink-3 mt-0.5">{fmt.dt(x.at)}</div></div>) : <div className="text-ink-3 text-[12px]">No corrections.</div>}</div>
                        </div>}
                      </div>
                    </Card>)}
                </div>
              );
            }}</Async>
          </div>
        )}
      </div>
    </Page>
  );
}

function Mini({ label, value, tone }: { label: string; value: any; tone?: 'ok' | 'warn' }) {
  return <div className="inset px-3 py-2"><div className="text-[11px] text-ink-3">{label}</div><div className={cn('text-[16px] font-semibold tabular mt-0.5', tone === 'ok' && 'text-ok', tone === 'warn' && 'text-warn')}>{value}</div></div>;
}

function Claim({ c, story, sources, onDone }: { c: any; story: any; sources: any[]; onDone: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.correction || c.text);
  const toast = useToast();
  const review = async (review: string, correction?: string) => {
    try { await api(`/api/stories/${story.id}/claims/${c.id}`, { body: { review, correction } }); setEditing(false); onDone(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const tone = c.review === 'rejected' ? 'bad' : c.review === 'pending' ? 'warn' : 'ok';
  return (
    <div className={cn('rounded-lg border p-3', c.review === 'pending' ? 'border-warn/25 bg-warn/[.03]' : c.review === 'rejected' ? 'border-line opacity-60' : 'border-line bg-surface-2/40')}>
      <div className="flex gap-3">
        <div className="w-12 shrink-0 text-center"><div className={cn('text-[15px] font-semibold tabular', c.confidence >= 0.6 ? 'text-ok' : c.confidence >= 0.4 ? 'text-warn' : 'text-bad')}>{Math.round(c.confidence * 100)}</div><Progress value={c.confidence * 100} tone={c.confidence >= 0.6 ? 'ok' : 'rose'} className="mt-1" /></div>
        <div className="flex-1 min-w-0">
          {editing ? <textarea autoFocus className="input min-h-16" value={text} onChange={e => setText(e.target.value)} /> : <div className={cn('text-[13px] leading-relaxed', c.review === 'rejected' && 'line-through')}>{c.correction || c.text}</div>}
          {c.correction && !editing && <div className="text-[11.5px] text-ink-3 mt-1 line-through">{c.text}</div>}
          <div className="text-[11.5px] text-ink-3 mt-1.5">{c.explanation}</div>
          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
            <Badge tone={tone}>{c.review === 'auto' ? 'Auto-verified' : c.review}</Badge>
            {!c.numbersOk && <Badge tone="bad"><AlertTriangle className="w-3 h-3" />Unverified number</Badge>}
            {c.contradiction && <Badge tone="bad">Contradiction</Badge>}
            {c.supportedBy.map((sid: string) => { const src = sources.find(x => x.id === sid); return <a key={sid} href={src?.url} target="_blank" rel="noreferrer"><Badge tone={src?.primary ? 'gold' : 'silver'}>{sid} · {src?.publisher}</Badge></a>; })}
            {!c.supportedBy.length && <Badge tone="warn">No corroborating source text</Badge>}
          </div>
        </div>
        <div className="flex flex-col gap-1 shrink-0">
          {editing ? <><Button size="sm" variant="primary" onClick={() => review('corrected', text)}>Save</Button><Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button></> : <>
            <Button size="sm" variant="ghost" icon={<Check className="w-3.5 h-3.5 text-ok" />} onClick={() => review('approved')} disabled={c.review === 'approved'}>Approve</Button>
            <Button size="sm" variant="ghost" icon={<Pencil className="w-3.5 h-3.5 text-gold" />} onClick={() => setEditing(true)}>Correct</Button>
            <Button size="sm" variant="ghost" icon={<X className="w-3.5 h-3.5 text-bad" />} onClick={() => review('rejected')} disabled={c.review === 'rejected'}>Reject</Button>
          </>}
        </div>
      </div>
    </div>
  );
}
