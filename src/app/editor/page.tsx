'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Plus, Music, Film, Trash2, Clapperboard, RotateCcw, Scissors, Sparkles } from 'lucide-react';
import { api, useApi, useStoryParam, fmt, media } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Notice, Thumb, Field, useToast } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl, NoStory, currentScript } from '@/components/story';
import { cn } from '@/lib/utils';

export default function EditorPage() {
  const [id, setId] = useStoryParam('editor');
  const q = useStory(id);
  return (
    <Page title="Video Editor" subtitle="Shot-by-shot edit synced to the narration: footage, framing, motion, transitions, music and graphics." wide>
      <div className="flex gap-4 items-start">
        <StoryRail selected={id} onSelect={setId} />
        {!id ? <NoStory what="edit its shots" /> : <div className="flex-1 min-w-0"><Async q={q} rows={8}>{s => <Editor key={s.id} story={s} reload={q.reload} />}</Async></div>}
      </div>
    </Page>
  );
}

type Overlay = { text: string; start: number; end: number; y?: number };
const MOTION_LABEL: Record<string, string> = { 'push-in': 'Push in', 'pull-out': 'Pull out', 'pan-left': 'Pan left', 'pan-right': 'Pan right', static: 'Static' };

function Editor({ story, reload }: { story: any; reload: () => void }) {
  const sc = currentScript(story), nar = story.narrations?.[0], r = story.renders?.[0], qc = story.qc?.[0], pk = story.package;
  const plan = useApi<any>(`/api/stories/${story.id}/edit`);
  const assets = useApi<any[]>('/api/assets');
  const [sel, setSel] = useState(0);
  const [overlays, setOverlays] = useState<Overlay[]>(story.overlays || []);
  const toast = useToast();
  const published = !!story.publication?.videoId;
  const refresh = () => { plan.reload(); reload(); };
  const editShot = async (shotId: string, body: any) => {
    try { await api(`/api/stories/${story.id}/edit`, { method: 'PATCH', body: { shotId, ...body } }); toast('Shot updated — re-render to apply', 'success'); refresh(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  if (!sc) return <Card><Empty icon={<Clapperboard className="w-4 h-4" />} title="No script yet">Shots are planned from the script sections and narration timing.</Empty></Card>;
  const d = plan.data;
  const shots: any[] = d?.shots || [];
  const shot = shots[Math.min(sel, shots.length - 1)];
  const total = nar?.duration || shots.reduce((a, x) => a + x.duration, 0) || 1;
  const overlaysDirty = JSON.stringify(overlays) !== JSON.stringify(story.overlays || []);
  const saveOverlays = async () => {
    try { await api(`/api/stories/${story.id}`, { method: 'PATCH', body: { overlays } }); toast('Overlays saved — render invalidated', 'success'); reload(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const rerender = () => api(`/api/stories/${story.id}/action`, { body: { action: 'rerun', stage: 'render' } });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[1fr_360px] gap-4">
        <Card pad={false}>
          <div className="bg-black rounded-t-xl grid place-items-center" style={{ height: 460 }}>
            {r ? <video key={r.file} src={media(r.file)} poster={media(pk?.thumbnail)} controls className="h-full max-w-full" /> : <div className="text-center text-ink-3"><Film className="w-8 h-8 mx-auto mb-2 text-gold/40" />No render yet</div>}
          </div>
          <div className="flex items-center gap-3 px-4 py-2.5 text-[12px] text-ink-3 flex-wrap">
            {r ? <><Badge tone="gold">Render v{r.version}</Badge><span>{r.width}×{r.height}</span><span>{fmt.dur(r.duration)}</span>{r.shotCount && <span>{r.shotCount} shots · avg {r.avgShot}s</span>}<span>{r.transitions}</span>{r.music && <span className="text-info">♪ {r.music.title}</span>}<span className="ml-auto">{fmt.ago(r.at)}</span></> : <span>Render runs after narration and footage are ready.</span>}
          </div>
          {r?.assetErrors?.length > 0 && <div className="px-4 pb-3"><Notice tone="warn">{r.assetErrors.length} footage download(s) failed and used a title card: {r.assetErrors.map((e: any) => e.title).join(', ')}. Re-render to retry them.</Notice></div>}
        </Card>
        <div className="space-y-4">
          {!d ? <Card><div className="text-ink-3 text-[12px]">{plan.error ? `Could not load the shot plan: ${plan.error}` : 'Loading shot plan…'}</div></Card> : !d.ready ? <Card title="Shot plan"><Empty title={`Needs ${d.missing}`}>The shot plan is built once the script has narration and a footage search.</Empty></Card> : shot && (
            <ShotInspector key={shot.id + JSON.stringify(shot.edited)} shot={shot} candidates={d.candidates} motions={d.motions} transitions={d.transitions} disabled={published} onSave={(body: any) => editShot(shot.id, body)} />
          )}
        </div>
      </div>

      <Card title="Timeline" subtitle={d?.ready ? `${shots.length} shots across ${d.sections.length} narration sections · cuts locked to narration timing` : undefined}
        actions={<>{Object.keys(d?.edits || {}).length > 0 && <ActionButton size="sm" variant="ghost" icon={<RotateCcw className="w-3 h-3" />} disabled={published} action={() => api(`/api/stories/${story.id}/edit`, { method: 'PATCH', body: { reset: true } })} success="Edits reset to the automatic plan" onDone={refresh}>Reset edits</ActionButton>}
          <ActionButton size="sm" variant="primary" disabled={published || !nar || !story.footage} action={rerender} success="Render queued" onDone={refresh}>Re-render</ActionButton></>}>
        {d?.ready ? <div className="space-y-2">
          <Track label="Sections" icon={<Scissors className="w-3.5 h-3.5" />}>
            <div className="relative h-6 w-full">{d.sections.map((x: any, i: number) => <div key={i} className="absolute top-0 h-6 rounded border border-line-2 bg-white/[.03] text-[10.5px] px-1.5 truncate text-ink-3" style={{ left: `${(x.start / total) * 100}%`, width: `${((x.end - x.start) / total) * 100}%` }} title={x.narration}>{i + 1}. {x.heading}</div>)}</div>
          </Track>
          <Track label="Video" icon={<Film className="w-3.5 h-3.5" />}>
            <div className="relative h-16 w-full">{shots.map((x: any, k: number) => { const c = d.candidates.find((c: any) => c.id === x.candidateId); return (
              <button key={x.id} onClick={() => setSel(k)} style={{ left: `${(x.start / total) * 100}%`, width: `calc(${(x.duration / total) * 100}% - 2px)` }} className={cn('absolute top-0 h-16 rounded-md overflow-hidden border', k === sel ? 'border-gold ring-1 ring-gold/50 z-10' : 'border-line-2')} title={`${x.purpose} · ${MOTION_LABEL[x.motion]} · → ${x.transition}`}>
                {c?.thumb ? <img src={media(c.thumb)} alt="" className="absolute inset-0 w-full h-full object-cover opacity-80" /> : <div className="absolute inset-0 brand-gradient" />}
                {x.layout === 'split' && <span className="absolute inset-x-0 top-1/2 h-px bg-gold" />}
                {x.edited.length > 0 && <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-gold" />}
                <span className="absolute left-0.5 bottom-0.5 text-[9.5px] bg-black/75 px-0.5 rounded tabular">{x.duration.toFixed(1)}s</span>
              </button>); })}</div>
          </Track>
          <Track label="Graphics" icon={<Sparkles className="w-3.5 h-3.5" />}>
            <div className="relative h-6 w-full">{shots.filter((x: any) => x.callout).map((x: any) => <div key={x.id} className="absolute top-0 h-6 rounded bg-gold/20 border border-gold/40 text-[10px] px-1 truncate text-gold-2" style={{ left: `${(x.start / total) * 100}%`, width: `${(Math.min(x.duration, 2.6) / total) * 100}%` }}>{x.callout.text}</div>)}
              {overlays.map((o, k) => <div key={k} className="absolute top-0 h-6 rounded bg-rose/15 border border-rose/40 text-[10px] px-1 truncate" style={{ left: `${(o.start / total) * 100}%`, width: `${Math.max(1.5, ((o.end - o.start) / total) * 100)}%` }}>{o.text}</div>)}</div>
          </Track>
          <Track label="Audio" icon={<Music className="w-3.5 h-3.5" />}>
            <div className="h-7 w-full rounded bg-info/10 border border-info/25 flex items-center px-2 text-[10.5px] text-info">{nar ? `Kokoro ${nar.voice} · ${fmt.dur(nar.duration)}${nar.pacing?.removedSeconds ? ` · ${nar.pacing.removedSeconds.toFixed(1)}s of pauses tightened` : ''}${r?.music ? ` · ♪ ${r.music.title} (ducked)` : ''}` : 'No narration yet'}</div>
          </Track>
          <div className="flex justify-between text-[10.5px] text-ink-3 tabular pl-[86px]">{[0, 0.25, 0.5, 0.75, 1].map(f => <span key={f}>{fmt.dur(total * f)}</span>)}</div>
        </div> : <div className="text-ink-3 text-[12px]">{d ? `Needs ${d.missing} first.` : 'Loading…'}</div>}
      </Card>

      <div className="grid grid-cols-3 gap-4">
        <MusicCard story={story} assets={assets.data || []} mode={d?.musicMode} disabled={published} reload={refresh} />
        <Card title="Text overlays" subtitle="Extra titles in the display serif" actions={<><Button size="sm" icon={<Plus className="w-3 h-3" />} onClick={() => setOverlays([...overlays, { text: sc.thumbText || sc.title, start: 0.3, end: 3, y: 0.2 }])}>Add</Button><Button size="sm" variant="primary" disabled={!overlaysDirty || published} onClick={saveOverlays}>Save</Button></>}>
          {overlays.length ? <div className="space-y-2">{overlays.map((o, k) => (
            <div key={k} className="grid grid-cols-[1fr_56px_56px_24px] gap-1.5 items-center">
              <input className="input h-7.5" value={o.text} onChange={e => setOverlays(overlays.map((x, j) => j === k ? { ...x, text: e.target.value } : x))} aria-label="Overlay text" />
              <input type="number" step={0.1} min={0} className="input h-7.5 tabular" value={o.start} onChange={e => setOverlays(overlays.map((x, j) => j === k ? { ...x, start: +e.target.value } : x))} aria-label="Start seconds" />
              <input type="number" step={0.1} min={0} className="input h-7.5 tabular" value={o.end} onChange={e => setOverlays(overlays.map((x, j) => j === k ? { ...x, end: +e.target.value } : x))} aria-label="End seconds" />
              <button onClick={() => setOverlays(overlays.filter((_, j) => j !== k))} className="text-ink-3 hover:text-bad" aria-label="Remove overlay"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>))}</div> : <div className="text-ink-3 text-[12px]">None. Captions, the subject kicker and stat callouts are added automatically.</div>}
        </Card>
        <Card title="Quality & versions">
          {qc ? <div className="flex items-center gap-2 text-[12.5px] mb-2"><Badge tone={qc.verdict.startsWith('PASS') ? 'ok' : 'bad'}>{qc.verdict}</Badge><span className="tabular">{qc.score}/100</span><Link href={`/qc?story=${story.id}`} className="ml-auto text-gold text-[12px]">QC report →</Link></div> : <div className="text-[12px] text-ink-3 mb-2">QC runs after packaging.</div>}
          <div className="space-y-1 max-h-36 overflow-auto">{[...(story.renders || []), ...(story.rendersHistory || []).slice().reverse()].map((x: any, k: number) => (
            <div key={x.version + '-' + k} className="flex items-center gap-2 text-[12px] py-1 border-b border-line last:border-0">
              <Badge tone={k === 0 && story.renders?.length ? 'gold' : 'muted'}>v{x.version}</Badge><span className="text-ink-2 truncate">{x.shotCount || x.scenes.length} shots · {fmt.dur(x.duration)}</span>
              <a href={media(x.file)} target="_blank" rel="noreferrer" className="ml-auto text-ink-3 hover:text-gold">Open</a>
            </div>))}</div>
          <div className="mt-3"><StageControl story={story} stage="render" reload={refresh} requires={!nar ? 'Narration required' : !story.footage ? 'Footage search required' : overlaysDirty ? 'Save overlays first' : undefined} /></div>
        </Card>
      </div>

      {pk && <div className="grid grid-cols-[1fr_340px] gap-4">
        <Card title="Thumbnail concepts" subtitle="Compare the three designs; choose in Publishing" actions={<Link href={`/publishing?story=${story.id}`} className="text-[12px] text-gold">Publishing →</Link>}>
          <div className="grid grid-cols-3 gap-3">{(pk.thumbnails || []).map((t: any) => <div key={t.file}><Thumb src={t.file} ratio="16/9" className={cn('border', t.file === pk.thumbnail ? 'border-gold' : 'border-line')} /><div className="text-[11px] text-ink-3 mt-1 line-clamp-2">{t.file === pk.thumbnail && <span className="text-gold">Selected · </span>}{t.concept}</div></div>)}</div>
        </Card>
        <Card title="Metadata">
          <div className="text-[12.5px] text-ink">{pk.title}</div>
          <div className="text-[11.5px] text-ink-3 mt-1 line-clamp-3 whitespace-pre-line">{pk.description}</div>
          <div className="flex flex-wrap gap-1 mt-2">{(pk.tags || []).slice(0, 8).map((t: string) => <Badge key={t} tone="muted">{t}</Badge>)}</div>
        </Card>
      </div>}
      {!nar && <Notice tone="info">Narration hasn’t been generated for this story yet — the shot plan appears once it exists.</Notice>}
    </div>
  );
}

function ShotInspector({ shot, candidates, motions, transitions, disabled, onSave }: any) {
  const init = () => ({ candidateId: shot.candidateId, motion: shot.motion, transition: shot.transition, focusX: shot.focusX, focusY: shot.focusY, zoom: shot.zoom, duration: shot.duration });
  const [draft, setDraft] = useState<any>(init);
  useEffect(() => setDraft(init()), [shot]); // eslint-disable-line react-hooks/exhaustive-deps
  const c = candidates.find((x: any) => x.id === draft.candidateId);
  const changed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => (shot as any)[k] !== v));
  const options = useMemo(() => [...candidates].sort((a: any, b: any) => (b.section === shot.section ? 1 : 0) - (a.section === shot.section ? 1 : 0)), [candidates, shot.section]);
  // Visualize the 9:16 crop window over the (usually landscape, ~3:2) source image.
  const wf = Math.min(1, (9 / 16) / 1.5 / draft.zoom), hf = Math.min(1, 1 / draft.zoom);
  return (
    <Card title={`Shot ${shot.id.slice(1).replace('-', '.')}`} subtitle={<span className="capitalize">{shot.purpose} · {shot.start.toFixed(1)}s–{(shot.start + shot.duration).toFixed(1)}s{shot.layout === 'split' ? ' · comparison split' : ''}</span>}>
      <div className="space-y-2.5">
        <div className="relative"><Thumb src={c?.thumb} ratio="3/2" />{c && c.kind !== 'video' && <div className="absolute border-2 border-gold/90 rounded-sm pointer-events-none" style={{ width: `${wf * 100}%`, height: `${hf * 100}%`, left: `${(1 - wf) * draft.focusX * 100}%`, top: `${(1 - hf) * draft.focusY * 100}%` }} />}</div>
        <div className="text-[11px] text-ink-3">{c ? <>{c.source} · {c.license} · {c.author}{c.pageUrl && <> · <a href={c.pageUrl} target="_blank" rel="noreferrer" className="text-gold">source</a></>}</> : 'Title card (no cleared footage)'}</div>
        <div className="text-[11px] text-ink-3 italic">{shot.why}</div>
        <Field label="Clip"><select className="input" value={draft.candidateId || ''} disabled={disabled} onChange={e => setDraft({ ...draft, candidateId: e.target.value || null })}><option value="">Title card</option>{options.map((x: any) => <option key={x.id} value={x.id}>{x.section === shot.section ? '★ ' : ''}{x.title.slice(0, 48)} ({x.subject})</option>)}</select></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Motion"><select className="input" value={draft.motion} disabled={disabled} onChange={e => setDraft({ ...draft, motion: e.target.value })}>{motions.map((m: string) => <option key={m} value={m}>{MOTION_LABEL[m]}</option>)}</select></Field>
          <Field label="Transition out"><select className="input" value={draft.transition} disabled={disabled} onChange={e => setDraft({ ...draft, transition: e.target.value })}>{transitions.map((t: string) => <option key={t} value={t}>{t}</option>)}</select></Field>
        </div>
        <div className="grid grid-cols-3 gap-2 text-[11px] text-ink-3">
          <label>Focus X<input type="range" min={0} max={1} step={0.05} value={draft.focusX} disabled={disabled} onChange={e => setDraft({ ...draft, focusX: +e.target.value })} className="w-full accent-[#E9C46A]" /></label>
          <label>Focus Y<input type="range" min={0} max={1} step={0.05} value={draft.focusY} disabled={disabled} onChange={e => setDraft({ ...draft, focusY: +e.target.value })} className="w-full accent-[#E9C46A]" /></label>
          <label>Zoom {Number(draft.zoom).toFixed(2)}×<input type="range" min={1} max={2} step={0.05} value={draft.zoom} disabled={disabled} onChange={e => setDraft({ ...draft, zoom: +e.target.value })} className="w-full accent-[#E9C46A]" /></label>
        </div>
        <Field label="Duration (s)" hint="Moves the cut inside this section; section length is locked to the narration"><input type="number" min={0.8} step={0.1} className="input tabular" value={draft.duration} disabled={disabled} onChange={e => setDraft({ ...draft, duration: +e.target.value })} /></Field>
        {shot.callout && <div className="flex items-center gap-2 text-[11.5px]"><Badge tone="gold">{shot.callout.text}</Badge><span className="text-ink-3 truncate">{shot.callout.label || 'subject kicker'}</span><button disabled={disabled} className="ml-auto text-ink-3 hover:text-bad" onClick={() => onSave({ callout: null })}>Remove</button></div>}
        <Button size="sm" variant="primary" disabled={disabled || !Object.keys(changed).length} onClick={() => onSave(changed)}>Apply to shot</Button>
        {shot.edited.length > 0 && <div className="text-[10.5px] text-gold">Edited: {shot.edited.join(', ')}</div>}
      </div>
    </Card>
  );
}

function MusicCard({ story, assets, mode, disabled, reload }: any) {
  const toast = useToast();
  const tracks = assets.filter((a: any) => a.type === 'audio' && a.rights === 'cleared');
  const set = async (v: string) => {
    try { await api(`/api/stories/${story.id}`, { method: 'PATCH', body: { musicAssetId: v || null } }); toast('Music choice saved — render invalidated', 'success'); reload(); } catch (e: any) { toast(e.message, 'error'); }
  };
  return (
    <Card title="Music bed" subtitle="Ducked under the narration (side-chain)">
      <Field label="Track"><select className="input" value={story.musicAssetId ?? ''} disabled={disabled} onChange={e => set(e.target.value)}>
        <option value="">Automatic{mode === 'auto' ? ' (least-used cleared track)' : ` (setting: ${mode})`}</option><option value="none">No music</option>
        {tracks.map((a: any) => <option key={a.id} value={a.id}>{a.title} — {a.license}</option>)}</select></Field>
      <p className="text-[11px] text-ink-3 mt-2">{tracks.length ? `${tracks.length} licensed track(s). CC BY tracks are credited in the description automatically.` : 'No licensed music yet.'} <Link href="/assets" className="text-gold">Find music in the Asset Library →</Link></p>
    </Card>
  );
}

function Track({ label, icon, children }: { label: string; icon: React.ReactNode; children: React.ReactNode }) {
  return <div className="flex items-center gap-2"><div className="w-[78px] shrink-0 flex items-center gap-1.5 text-[11.5px] text-ink-3">{icon}{label}</div><div className="flex-1 flex gap-1 min-w-0">{children}</div></div>;
}
