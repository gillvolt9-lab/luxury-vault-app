'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Compass, Plus, Search, Pin, X, Play, Layers, Leaf, ExternalLink, Loader2 } from 'lucide-react';
import { api, useApi, fmt } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Modal, Field, useToast, Segmented, Progress, Notice, FormatBadge } from '@/components/ui';
import { cn } from '@/lib/utils';

const CATS = ['All', 'Watches', 'Automotive', 'Travel', 'Yachts', 'Fashion', 'Jewelry', 'Real Estate', 'Lifestyle'];

export default function DiscoverPage() {
  const ideas = useApi<any[]>('/api/stories?status=idea', 8000);
  const all = useApi<any[]>('/api/stories', 20000);
  const jobs = useApi<any[]>('/api/jobs', 4000);
  const settings = useApi<any>('/api/settings');
  const [term, setTerm] = useState('');
  const [cat, setCat] = useState('All');
  const [sort, setSort] = useState<'score' | 'fresh' | 'evergreen'>('score');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [batch, setBatch] = useState(false);
  const discovering = jobs.data?.find(j => j.kind === 'discover' && (j.status === 'running' || j.status === 'queued'));

  const list = useMemo(() => {
    let l = (ideas.data || []).filter(s => (cat === 'All' || s.category === cat) && s.title.toLowerCase().includes(term.toLowerCase()));
    if (sort === 'fresh') l = [...l].sort((a, b) => Date.parse(b.source?.publishedAt || b.createdAt) - Date.parse(a.source?.publishedAt || a.createdAt));
    else if (sort === 'evergreen') l = [...l].sort((a, b) => (b.scoreFactors?.evergreen || 0) - (a.scoreFactors?.evergreen || 0));
    else l = [...l].sort((a, b) => (b.pinned ? 1000 : 0) + b.score - ((a.pinned ? 1000 : 0) + a.score));
    return l;
  }, [ideas.data, term, cat, sort]);

  const mix = useMemo(() => {
    const recent = (all.data || []).filter(s => s.status !== 'idea' && s.status !== 'archived').slice(0, 20);
    const counts: Record<string, number> = {};
    recent.forEach(s => { counts[s.category || 'Lifestyle'] = (counts[s.category || 'Lifestyle'] || 0) + 1; });
    return { total: recent.length, rows: Object.entries(counts).sort((a, b) => b[1] - a[1]) };
  }, [all.data]);
  const gaps = useMemo(() => (settings.data?.goals.topics || []).filter((t: string) => !(all.data || []).some(s => s.topic === t && s.status !== 'idea' && Date.now() - Date.parse(s.createdAt) < 30 * 864e5)), [settings.data, all.data]);

  return (
    <Page title="Discover" subtitle="Find, score and choose the strongest stories for the channel."
      actions={<>
        <Button icon={<Layers className="w-3.5 h-3.5" />} onClick={() => setBatch(true)}>Plan batch of 5</Button>
        <Button icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setAdding(true)}>Add idea</Button>
        <ActionButton variant="primary" disabled={!!discovering} icon={discovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Compass className="w-3.5 h-3.5" />} action={() => api('/api/discover', { body: {} })} success="Scanning news for your topics…" onDone={jobs.reload}>
          {discovering ? `Scanning ${discovering.progress}%` : 'Find new stories'}
        </ActionButton>
      </>}>
      <AddIdea open={adding} onClose={() => setAdding(false)} onDone={() => { setAdding(false); ideas.reload(); }} />
      <BatchPlanner open={batch} onClose={() => setBatch(false)} onDone={() => { setBatch(false); ideas.reload(); }} />
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-9 space-y-3">
          <div className="card p-3 space-y-3">
            <div className="flex gap-2">
              <div className="relative flex-1"><Search className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-2.5" /><input className="input pl-9" placeholder="Search ideas by topic, brand or keyword" value={term} onChange={e => setTerm(e.target.value)} aria-label="Search ideas" />{term && <button className="absolute right-2.5 top-2 text-ink-3" onClick={() => setTerm('')} aria-label="Clear"><X className="w-4 h-4" /></button>}</div>
              <Segmented value={sort} onChange={setSort} options={[{ id: 'score', label: 'Top scored' }, { id: 'fresh', label: 'Freshest' }, { id: 'evergreen', label: 'Evergreen' }]} />
            </div>
            <div className="flex gap-1.5 flex-wrap">{CATS.map(c => {
              const n = c === 'All' ? ideas.data?.length : ideas.data?.filter(s => s.category === c).length;
              return <button key={c} onClick={() => setCat(c)} className={cn('h-7 px-3 rounded-full border text-[12px]', cat === c ? 'bg-gold text-gold-ink border-gold font-medium' : 'border-line-2 text-ink-2 hover:text-ink')}>{c}{n ? <span className="ml-1.5 opacity-60 tabular">{n}</span> : null}</button>;
            })}</div>
          </div>

          <Card title="Idea inbox" subtitle="Duplicates are clustered automatically; pinned ideas are picked first by the runner" pad={false}>
            <Async q={ideas} rows={6} empty={() => !list.length && <Empty icon={<Compass className="w-4 h-4" />} title={ideas.data?.length ? 'No ideas match these filters' : 'Your idea inbox is empty'} action={!ideas.data?.length && <ActionButton variant="primary" action={() => api('/api/discover', { body: {} })} success="Discovery queued">Find new stories</ActionButton>}>Discovery scans Google News for each topic in your content goals.</Empty>}>
              {() => <div className="divide-y divide-line">{list.map(s => (
                <div key={s.id} className="px-4 py-3 hover:bg-surface-2/50">
                  <div className="flex gap-4 items-start">
                    <ScoreRing score={s.score} />
                    <div className="flex-1 min-w-0">
                      <button onClick={() => setOpen(open === s.id ? null : s.id)} className="text-left text-[13.5px] text-ink hover:text-gold-2 leading-snug">{s.title} <FormatBadge format={s.format} /></button>
                      <div className="flex items-center gap-1.5 mt-1.5 flex-wrap text-[11.5px] text-ink-3">
                        {s.source?.source && <span>{s.source.source}</span>}{s.source?.publishedAt && <span>· {fmt.ago(s.source.publishedAt)}</span>}
                        <Badge tone="silver">{s.category}</Badge>
                        {s.evergreen && <Badge tone="ok"><Leaf className="w-3 h-3" />Evergreen</Badge>}
                        {s.clusterSize > 1 && <Badge tone="info"><Layers className="w-3 h-3" />{s.clusterSize} similar</Badge>}
                        {s.pinned && <Badge tone="gold"><Pin className="w-3 h-3" />Pinned</Badge>}
                        {s.origin === 'manual' && <Badge tone="rose">Manual</Badge>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <ActionButton size="sm" variant="ghost" title={s.pinned ? 'Unpin' : 'Pin — runner picks pinned ideas first'} icon={<Pin className={cn('w-3.5 h-3.5', s.pinned && 'text-gold fill-gold')} />} action={() => api(`/api/stories/${s.id}`, { method: 'PATCH', body: { pinned: !s.pinned } })} onDone={ideas.reload}>{''}</ActionButton>
                      <ActionButton size="sm" variant="ghost" title="Reject" icon={<X className="w-3.5 h-3.5" />} action={() => api(`/api/stories/${s.id}/action`, { body: { action: 'reject' } })} success="Idea rejected" onDone={ideas.reload}>{''}</ActionButton>
                      <ActionButton size="sm" variant="primary" icon={<Play className="w-3 h-3" />} action={() => api(`/api/stories/${s.id}/action`, { body: { action: 'start' } })} success="Production started — research is queued" onDone={ideas.reload}>Produce</ActionButton>
                    </div>
                  </div>
                  {open === s.id && (
                    <div className="mt-3 ml-14 grid grid-cols-2 gap-4 animate-fade">
                      <div className="space-y-2">
                        <div className="label">Why this score</div>
                        {s.scoreFactors?.manual ? <div className="text-ink-3 text-[12px]">Added manually — default score 60.</div> : Object.entries({ Freshness: s.scoreFactors?.freshness, 'Evergreen value': s.scoreFactors?.evergreen, 'Luxury relevance': s.scoreFactors?.luxuryRelevance, 'Category diversity': s.scoreFactors?.diversity }).map(([k, v]: any) => (
                          <div key={k} className="grid grid-cols-[120px_1fr_36px] gap-2 items-center text-[12px]"><span className="text-ink-3">{k}</span><Progress value={(v || 0) * 100} /><span className="tabular text-right text-ink-2">{Math.round((v || 0) * 100)}</span></div>))}
                      </div>
                      <div className="space-y-1.5">
                        <div className="label">Sources</div>
                        {[s.source, ...(s.relatedSources || [])].filter(Boolean).slice(0, 5).map((r: any, i: number) => <a key={i} href={r.url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-[12px] text-ink-2 hover:text-gold"><ExternalLink className="w-3 h-3 shrink-0" /><span className="truncate">{r.source}: {r.title}</span></a>)}
                        {!s.source && <div className="text-ink-3 text-[12px]">{s.angle || 'No source attached'}</div>}
                      </div>
                    </div>
                  )}
                </div>))}</div>}
            </Async>
          </Card>
        </div>

        <div className="col-span-3 space-y-4">
          <Card title="Category mix" subtitle={`Last ${mix.total} produced stories`}>
            {mix.total ? <div className="space-y-2">{mix.rows.map(([c, n]) => {
              const share = n / mix.total; const over = share > (settings.data?.goals.maxCategoryShare ?? 1);
              return <div key={c} className="text-[12px]"><div className="flex justify-between mb-1"><span className="text-ink-2">{c}</span><span className={cn('tabular', over ? 'text-warn' : 'text-ink-3')}>{Math.round(share * 100)}%{over && ' · over cap'}</span></div><Progress value={share * 100} tone={over ? 'rose' : 'gold'} /></div>;
            })}</div> : <div className="text-ink-3 text-[12px]">No produced stories yet.</div>}
          </Card>
          <Card title="Content gaps" subtitle="Goal topics with no production in 30 days">
            {gaps.length ? <div className="flex flex-wrap gap-1.5">{gaps.map((g: string) => <Badge key={g} tone="rose">{g}</Badge>)}</div> : <div className="text-ink-3 text-[12px]">Every goal topic is covered.</div>}
            <Link href="/runner" className="block text-[11.5px] text-ink-3 hover:text-gold mt-3">Edit topics in Runner → Content goals</Link>
          </Card>
          <Card title="Recent discovery runs">
            {(jobs.data || []).filter(j => j.kind === 'discover').slice(0, 5).map(j => <div key={j.id} className="flex justify-between text-[12px] py-1"><span className="text-ink-2">{fmt.ago(j.created_at)}</span><Badge tone={j.status === 'done' ? 'ok' : j.status === 'failed' ? 'bad' : 'info'}>{j.status}</Badge></div>)}
            {!(jobs.data || []).some(j => j.kind === 'discover') && <div className="text-ink-3 text-[12px]">Never run.</div>}
          </Card>
        </div>
      </div>
    </Page>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 17, c = 2 * Math.PI * r, tone = score >= 75 ? '#ecc976' : score >= 55 ? '#e3ad9c' : '#77756f';
  return (
    <div className="relative w-11 h-11 shrink-0" title={`Score ${score}/100`}>
      <svg viewBox="0 0 40 40" className="w-full h-full -rotate-90"><circle cx="20" cy="20" r={r} fill="none" stroke="#1f1f22" strokeWidth="3" /><circle cx="20" cy="20" r={r} fill="none" stroke={tone} strokeWidth="3" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} strokeLinecap="round" /></svg>
      <span className="absolute inset-0 grid place-items-center text-[12px] font-semibold tabular" style={{ color: tone }}>{score}</span>
    </div>
  );
}

function AddIdea({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: '', angle: '', category: 'Watches', series: '', format: 'short' });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async () => {
    setBusy(true);
    try { await api('/api/stories', { body: f }); toast('Idea added to the inbox', 'success'); setF({ title: '', angle: '', category: 'Watches', series: '', format: 'short' }); onDone(); }
    catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Add an idea" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={f.title.trim().length < 6} onClick={submit}>Add to inbox</Button></>}>
      <div className="space-y-4">
        <Field label="Headline or subject"><input autoFocus className="input" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} placeholder="e.g. Inside the Rolls-Royce Boat Tail" /></Field>
        <Field label="Angle (optional)"><textarea className="input min-h-16" value={f.angle} onChange={e => setF({ ...f, angle: e.target.value })} placeholder="What makes this story worth 45 seconds?" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category"><select className="input" value={f.category} onChange={e => setF({ ...f, category: e.target.value })}>{CATS.slice(1).map(c => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Series (optional)"><input className="input" value={f.series} onChange={e => setF({ ...f, series: e.target.value })} placeholder="e.g. Icons of Horology" /></Field>
        </div>
        <Field label="Format"><select className="input" value={f.format} onChange={e => setF({ ...f, format: e.target.value })}>
          <option value="short">Short — vertical, under 60 s</option>
          <option value="longform">Long-form — 16:9, 8–10 min, Orpheus narration, always reviewed by you</option>
        </select></Field>
        <Notice tone="info">Research will pull Wikipedia and news coverage for this subject and extract checkable claims before any script is written.</Notice>
      </div>
    </Modal>
  );
}

function BatchPlanner({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [plan, setPlan] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [useYoutube, setUseYoutube] = useState(false);
  const toast = useToast();
  const make = async () => { setBusy(true); try { setPlan(await api('/api/batch/plan', { body: { count: 5, useYoutube } })); } catch (e: any) { toast(e.message, 'error'); } setBusy(false); };
  const start = async () => {
    try { const r = await api<any>('/api/batch/start', { body: { batchId: plan.at, concepts: plan.concepts.map((c: any) => ({ storyId: c.storyId, hookStyle: c.hookStyle })) } }); toast(`Production started for ${r.started.length} concept(s)`, 'success'); setPlan(null); onDone(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Plan a batch of 5 distinct concepts" width={720}>
      <div className="space-y-3">
        <p className="text-[12.5px] text-ink-3">Picks five ideas that differ from each other and from your recent videos, spreads categories, and gives each a different hook style. Measured data (your channel stats, comparable YouTube Shorts) is labelled separately from estimates. No ranking can guarantee views.</p>
        <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={useYoutube} onChange={e => setUseYoutube(e.target.checked)} />Check YouTube demand for each concept (≈101 quota units each, reference only)</label>
        <Button variant="primary" onClick={make} disabled={busy} icon={busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Layers className="w-3.5 h-3.5" />}>{plan ? 'Re-plan' : 'Plan batch'}</Button>
        {plan && (plan.concepts.length ? <div className="space-y-2">{plan.concepts.map((c: any, k: number) => (
          <div key={c.storyId} className="card p-3">
            <div className="flex items-center gap-2"><span className="text-gold tabular">{k + 1}</span><span className="text-[13px] flex-1 truncate">{c.title}</span><Badge tone="silver">{c.category}</Badge><Badge tone="gold">{c.hookStyle} hook</Badge></div>
            <ul className="mt-1.5 space-y-0.5">{c.why.map((w: string) => <li key={w} className={cn('text-[11.5px]', w.startsWith('Measured') ? 'text-ok' : 'text-ink-3')}>• {w}</li>)}</ul>
          </div>))}
          <div className="flex items-center gap-2"><span className="text-[11.5px] text-ink-3 flex-1">{plan.note}</span><Button variant="primary" icon={<Play className="w-3 h-3" />} onClick={start}>Produce all {plan.concepts.length}</Button></div>
        </div> : <Notice tone="info">Not enough distinct ideas in the inbox ({plan.basis.ideasConsidered} considered). Run “Find new stories” first.</Notice>)}
      </div>
    </Modal>
  );
}
