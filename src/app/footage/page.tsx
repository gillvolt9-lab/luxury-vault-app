'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, ExternalLink, ScanSearch, ShieldAlert, ShieldCheck, Film, ImageIcon, MonitorPlay as Youtube, RefreshCw } from 'lucide-react';
import { api, useStoryParam } from '@/lib/api';
import { Page, Card, Badge, Async, Empty, Notice, Thumb, useToast, Segmented, ActionButton } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl, NoStory, currentScript } from '@/components/story';
import { cn } from '@/lib/utils';

const SRC_ICON: Record<string, any> = { pexels: <Film className="w-3 h-3" />, wikimedia: <ImageIcon className="w-3 h-3" />, youtube: <Youtube className="w-3 h-3" />, library: <ShieldCheck className="w-3 h-3" /> };

export default function FootagePage() {
  const [id, setId] = useStoryParam('footage');
  const q = useStory(id);
  return (
    <Page title="Footage Intelligence" subtitle="Subject-accurate footage per scene, ranked by relevance, with rights checked before use." wide>
      <div className="flex gap-4 items-start">
        <StoryRail selected={id} onSelect={setId} note={s => s.stage === 'footage' && s.status === 'in_production' ? <Badge tone="warn">needs footage</Badge> : null} />
        {!id ? <NoStory what="source its footage" /> : <div className="flex-1 min-w-0"><Async q={q} rows={8}>{s => <Footage story={s} reload={q.reload} />}</Async></div>}
      </div>
    </Page>
  );
}

function Footage({ story, reload }: { story: any; reload: () => void }) {
  const sc = currentScript(story), fx = story.footage;
  const [filter, setFilter] = useState<'all' | 'cleared' | 'rejected'>('cleared');
  const toast = useToast();
  const bySource = useMemo(() => { const m: Record<string, number> = {}; (fx?.candidates || []).forEach((c: any) => { m[c.source] = (m[c.source] || 0) + 1; }); return m; }, [fx]);
  if (!sc) return <Card><Empty title="No script yet">Footage is searched per script section.</Empty></Card>;
  const mark = async (candidateId: string, body: any) => {
    try { await api(`/api/stories/${story.id}/footage/candidate`, { body: { candidateId, ...body } }); toast(body.reject ? 'Rejected — will not be used' : body.clipStart !== undefined ? 'Clip start saved' : 'Restored', 'success'); reload(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const select = async (section: number, candidateId: string | null) => {
    try { await api(`/api/stories/${story.id}/footage/select`, { body: { section, candidateId } }); toast('Selection saved — render invalidated', 'success'); reload(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const covered = fx ? sc.sections.filter((_: any, i: number) => fx.selection[i]).length : 0;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[1fr_300px] gap-4">
        <Card title="Coverage map" subtitle={fx ? `${covered} of ${sc.sections.length} scenes have cleared subject footage` : 'Not searched yet'}>
          <div className="flex gap-1.5">{sc.sections.map((sec: any, i: number) => {
            const cand = fx?.candidates.find((c: any) => c.id === fx.selection[i]);
            return <a key={i} href={`#scene-${i}`} className="flex-1 min-w-0"><Thumb src={cand?.thumb} ratio="9/12" className={cn('border', cand ? 'border-gold/40' : 'border-bad/40')}><span className="absolute bottom-1 left-1 text-[10px] bg-black/70 px-1 rounded">{i + 1}</span></Thumb><div className="text-[11px] text-ink-3 truncate mt-1">{sec.heading}</div></a>;
          })}</div>
          {fx?.missing?.length > 0 && <div className="mt-3"><Notice tone="warn">Missing footage for scene {fx.missing.map((m: number) => m + 1).join(', ')} — these render on the brand background and QC will flag subject correctness. Import owned footage in the <Link href="/assets" className="text-gold">Asset Library</Link> (tag it with the subject) and re-run the search.</Notice></div>}
        </Card>
        <Card title="Sources">
          <div className="space-y-1.5 text-[12px]">
            {['library', 'wikimedia', 'pexels', 'youtube'].map(k => <div key={k} className="flex items-center justify-between"><span className="flex items-center gap-1.5 capitalize text-ink-2">{SRC_ICON[k]}{k === 'youtube' ? 'YouTube (reference only)' : k}</span><span className="tabular text-ink-3">{k === 'youtube' ? fx?.references?.length || 0 : bySource[k] || 0}</span></div>)}
          </div>
          {fx?.unavailable?.length > 0 && <div className="mt-3 space-y-1">{fx.unavailable.map((u: string) => <div key={u} className="text-[11.5px] text-warn">Unavailable: {u}</div>)}<Link href="/settings" className="text-[11.5px] text-gold">Add API keys in Settings →</Link></div>}
          <div className="mt-3"><StageControl story={story} stage="footage" reload={reload} label={fx ? 'Search again' : 'Search footage'} /></div>
        </Card>
      </div>
      {fx?.scenePlan && <ScenePlan plan={fx.scenePlan} />}
      {fx && <div className="flex justify-end"><Segmented value={filter} onChange={setFilter} options={[{ id: 'cleared', label: 'Usable' }, { id: 'rejected', label: `Rejected (${fx.candidates.filter((c: any) => c.rejected).length})` }, { id: 'all', label: 'All' }]} /></div>}
      {fx && sc.sections.map((sec: any, i: number) => {
        const cands = fx.candidates.filter((c: any) => c.section === i && (filter === 'all' || (filter === 'rejected' ? c.rejected : c.rights === 'cleared' && !c.rejected)));
        return (
          <Card key={i} title={<span id={`scene-${i}`}>Scene {i + 1} · {sec.heading}</span>} subtitle={<>Query: <span className="text-ink-2">{sec.query || sec.heading}</span></>}
            actions={<span className="flex items-center gap-3"><ActionButton size="sm" variant="ghost" icon={<RefreshCw className="w-3 h-3" />} action={() => api(`/api/stories/${story.id}/footage/rescan`, { body: { section: i } })} success="Re-searching this scene only — narration and other scenes are kept" onDone={reload}>Re-search scene</ActionButton>{fx.selection[i] ? <button className="text-[11.5px] text-ink-3 hover:text-bad" onClick={() => select(i, null)}>Use title card</button> : <Badge tone="bad">No footage</Badge>}</span>}>
            {cands.length ? <div className="grid grid-cols-5 gap-3">{cands.map((c: any) => {
              const on = fx.selection[i] === c.id;
              return (
                <div key={c.id} className={cn('rounded-lg border p-1.5 transition-colors', on ? 'border-gold bg-gold/[.06]' : 'border-line hover:border-line-2')}>
                  <Thumb src={c.thumb} ratio="16/10">{on && <span className="absolute top-1 right-1 w-5 h-5 rounded-full bg-gold text-gold-ink grid place-items-center"><Check className="w-3 h-3" /></span>}</Thumb>
                  <div className="text-[11.5px] mt-1.5 line-clamp-2 min-h-8">{c.title}</div>
                  <div className="flex items-center gap-1 mt-1 flex-wrap">
                    <Badge tone="silver">{SRC_ICON[c.source]}{c.source}</Badge>
                    <Badge tone={c.relevance >= 0.6 ? 'ok' : 'warn'}>{Math.round(c.relevance * 100)}%</Badge>{c.subject && c.subject !== 'none' && <Badge tone={c.subject === 'exact' ? 'gold' : 'silver'}>{c.subject}</Badge>}
                  </div>
                  <div className={cn('flex items-center gap-1 text-[10.5px] mt-1', c.rights === 'cleared' ? 'text-ok' : 'text-bad')}>{c.rights === 'cleared' ? <ShieldCheck className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}<span className="truncate">{c.license || c.rights}</span></div>
                  {c.rejected && <div className="text-[10.5px] text-bad mt-1 line-clamp-2" title={c.rejectReason}>{c.rejectReason}</div>}
                  {c.kind === 'video' && !c.rejected && <label className="flex items-center gap-1 text-[10.5px] text-ink-3 mt-1">Start at<input type="number" min={0} step={0.5} defaultValue={c.clipStart || 0} onBlur={e => +e.target.value !== (c.clipStart || 0) && mark(c.id, { clipStart: +e.target.value })} className="input h-5 w-14 px-1 text-[10.5px]" />s{c.duration ? ` / ${Math.round(c.duration)}s` : ''}</label>}
                  {c.preview && <a href={c.preview} target="_blank" rel="noreferrer" className="text-[10.5px] text-ink-3 hover:text-gold">Preview clip</a>}
                  <div className="flex items-center justify-between mt-1.5">
                    {c.pageUrl ? <a href={c.pageUrl} target="_blank" rel="noreferrer" className="text-[11px] text-ink-3 hover:text-gold flex items-center gap-1"><ExternalLink className="w-3 h-3" />Source</a> : <span />}
                    <span className="flex gap-2">{c.rejected ? <button onClick={() => mark(c.id, { reject: false })} className="text-[11.5px] text-ink-3 hover:text-ink">Restore</button> : <button onClick={() => mark(c.id, { reject: true, reason: 'Rejected by editor' })} className="text-[11.5px] text-ink-3 hover:text-bad">Reject</button>}{c.rights === 'cleared' && !c.rejected && !on && <button onClick={() => select(i, c.id)} className="text-[11.5px] text-gold hover:text-gold-2">Use</button>}</span>
                  </div>
                </div>);
            })}</div> : <Empty icon={<ScanSearch className="w-4 h-4" />} title="No candidates">{filter === 'cleared' ? 'No rights-cleared footage found for this scene.' : 'Nothing found.'}</Empty>}
          </Card>);
      })}
      {fx && <Card title={<span className="flex items-center gap-2"><Youtube className="w-4 h-4 text-ink-3" />YouTube references</span>} subtitle="Comparable videos for research only — never downloaded, never used in renders">
        {fx.references?.length ? <div className="space-y-1">{fx.references.map((r: any) => (
          <div key={r.url} className="flex items-center gap-2 text-[12px] py-1 border-b border-line last:border-0"><a href={r.url} target="_blank" rel="noreferrer" className="flex-1 truncate text-ink-2 hover:text-gold">{r.title}</a><span className="text-ink-3 truncate max-w-48">{r.channel}</span>{r.views != null && <span className="tabular text-ink-3 w-24 text-right">{r.views.toLocaleString()} views</span>}</div>))}</div>
          : <div className="text-[12px] text-ink-3">No references (YouTube key missing, daily search budget used, or no results).</div>}
      </Card>}
    </div>
  );
}

function ScenePlan({ plan }: { plan: any[] }) {
  return (
    <Card title="Scene plan" subtitle="Each narration section mapped to its visual requirement, timing, best licensed options and confidence">
      <div className="space-y-2">{plan.map(p => (
        <div key={p.section} className="grid grid-cols-[120px_1fr_260px] gap-3 py-2 border-b border-line last:border-0 text-[12px]">
          <div><div className="text-ink font-medium">Scene {p.section + 1}</div><div className="text-ink-3 tabular">{p.start != null ? `${p.start.toFixed(1)}–${p.end.toFixed(1)}s` : 'timing after narration'}</div><div className="text-[10.5px] text-ink-3">{p.timing}</div></div>
          <div className="min-w-0"><div className="text-ink-2 line-clamp-2">{p.narration}</div><div className="text-[11px] text-ink-3 mt-0.5">Needs: {p.requirement || p.query}</div>
            {p.warnings.map((w: string) => <div key={w} className="text-[11px] text-warn">{w}</div>)}</div>
          <div className="min-w-0">{p.selected ? <><div className="truncate text-ink-2">{p.selected.title}</div><div className="flex gap-1 mt-1 flex-wrap"><Badge tone={p.selected.subject === 'exact' ? 'gold' : 'silver'}>{p.selected.subject}</Badge><Badge tone={p.selected.confidence >= 0.7 ? 'ok' : 'warn'}>{Math.round(p.selected.confidence * 100)}% confidence</Badge><Badge tone="muted">{p.selected.license}</Badge></div><div className="text-[10.5px] text-ink-3 mt-0.5 truncate">{p.selected.author} · {p.options.length} licensed option(s)</div></> : <Badge tone="warn">{p.fallback}</Badge>}</div>
        </div>))}</div>
    </Card>
  );
}
