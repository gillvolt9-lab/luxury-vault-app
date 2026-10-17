'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Plus, Music, Film, Trash2, Clapperboard, RotateCcw, Scissors, Sparkles, AudioLines, Play, Loader2 } from 'lucide-react';
import { api, useApi, useStoryParam, fmt, media } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Notice, Thumb, Field, useToast, Segmented, Toggle } from '@/components/ui';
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
  const sound = useApi<any>(`/api/stories/${story.id}/sound`);
  const assets = useApi<any[]>('/api/assets');
  const [sel, setSel] = useState(0);
  const [overlays, setOverlays] = useState<Overlay[]>(story.overlays || []);
  const toast = useToast();
  const published = !!story.publication?.videoId;
  const refresh = () => { plan.reload(); sound.reload(); reload(); };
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
            <ShotInspector key={shot.id + JSON.stringify(shot.edited)} shot={shot} candidates={d.candidates} motions={d.motions} transitions={d.transitions} disabled={published} onSave={(body: any) => editShot(shot.id, body)}
              sectionShots={shots.filter((x: any) => x.section === shot.section).map((x: any) => x.id)} onGroup={(t: string) => api(`/api/stories/${story.id}/edit`, { method: 'PATCH', body: { shotIds: shots.filter((x: any) => x.section === shot.section).map((x: any) => x.id), transition: t } }).then(() => { toast(`Transition applied to all shots in section ${shot.section + 1}`, 'success'); refresh(); }, (e: any) => toast(e.message, 'error'))}
              muted={(sound.data?.mutedShots || []).includes(shot.id)} onMute={(m: boolean) => api(`/api/stories/${story.id}/sound`, { method: 'PATCH', body: { shotId: shot.id, muted: m } }).then(() => { toast(m ? 'Automatic effects off for this shot' : 'Automatic effects on for this shot', 'success'); refresh(); }, (e: any) => toast(e.message, 'error'))}
              storyId={story.id} />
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
          <Track label="Effects" icon={<AudioLines className="w-3.5 h-3.5" />}>
            <div className="relative h-6 w-full">{(sound.data?.cues || []).map((c: any) => <div key={c.id} className="absolute top-0 h-6 rounded bg-info/20 border border-info/40 text-[10px] px-1 truncate text-info" style={{ left: `${(c.t / total) * 100}%`, width: `${Math.max(1.2, (c.duration / total) * 100)}%` }} title={`${c.title} — ${c.reason}`}>{c.category}</div>)}
              {(sound.data?.silences || []).map((z: any, k: number) => <div key={'b' + k} className="absolute top-0 h-6 border-x border-dashed border-ink-3/60" style={{ left: `${(z.start / total) * 100}%`, width: `${((z.end - z.start) / total) * 100}%` }} title={z.reason} />)}</div>
          </Track>
          <Track label="Audio" icon={<Music className="w-3.5 h-3.5" />}>
            <div className="h-7 w-full rounded bg-info/10 border border-info/25 flex items-center px-2 text-[10.5px] text-info">{nar ? `Kokoro ${nar.voice} · ${fmt.dur(nar.duration)}${nar.pacing?.removedSeconds ? ` · ${nar.pacing.removedSeconds.toFixed(1)}s of pauses tightened` : ''}${r?.music ? ` · ♪ ${r.music.title} (ducked)` : ''}` : 'No narration yet'}</div>
          </Track>
          <div className="flex justify-between text-[10.5px] text-ink-3 tabular pl-[86px]">{[0, 0.25, 0.5, 0.75, 1].map(f => <span key={f}>{fmt.dur(total * f)}</span>)}</div>
        </div> : <div className="text-ink-3 text-[12px]">{d ? `Needs ${d.missing} first.` : 'Loading…'}</div>}
      </Card>

      <div className="grid grid-cols-[340px_1fr] gap-4">
        <StyleCard story={story} d={d} disabled={published} reload={refresh} />
        <SoundCard story={story} q={sound} disabled={published} reload={refresh} />
      </div>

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

function ShotInspector({ shot, candidates, motions, transitions, disabled, onSave, sectionShots, onGroup, muted, onMute, storyId }: any) {
  const [pv, setPv] = useState<{ busy: boolean; url?: string; err?: string }>({ busy: false });
  const preview = async () => { setPv({ busy: true }); try { const r = await api<any>(`/api/stories/${storyId}/preview`, { body: { start: Math.max(0, shot.start - 1), end: Math.min(shot.start - 1 + 15, shot.start + shot.duration + 2) } }); setPv({ busy: false, url: r.preview }); } catch (e: any) { setPv({ busy: false, err: e.message }); } };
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
        <div className="flex items-center justify-between text-[12px]"><span>Automatic effects on this shot</span><Toggle checked={!muted} disabled={disabled} onChange={v => onMute(!v)} /></div>
        <div className="flex gap-2 flex-wrap">
          <Button size="sm" variant="primary" disabled={disabled || !Object.keys(changed).length} onClick={() => onSave(changed)}>Apply to shot</Button>
          {sectionShots.length > 1 && <Button size="sm" disabled={disabled} onClick={() => onGroup(draft.transition)} title="Use this transition for every shot in the section">Apply transition to section</Button>}
          <Button size="sm" icon={pv.busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />} disabled={pv.busy} onClick={preview} title="Render this moment at half resolution (saved edits only)">Preview</Button>
        </div>
        {pv.err && <div className="text-[11px] text-bad">{pv.err}</div>}
        {pv.url && <video key={pv.url} src={media(pv.url)} controls autoPlay className="w-full rounded-lg bg-black" style={{ maxHeight: 360 }} />}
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

function StyleCard({ story, d, disabled, reload }: any) {
  const toast = useToast();
  const st = d?.editStyle;
  const set = async (k: string, v: string) => { try { await api(`/api/stories/${story.id}`, { method: 'PATCH', body: { editStyle: { [k]: v } } }); toast('Style saved — re-render to hear and see it', 'success'); reload(); } catch (e: any) { toast(e.message, 'error'); } };
  if (!st) return <Card title="Editing style"><div className="text-ink-3 text-[12px]">Loading…</div></Card>;
  return (
    <Card title="Editing style" subtitle="This video only; defaults live in Settings">
      <div className="space-y-3">
        <Field label="Sound design" hint="Subtle: transition accents only. Balanced: + stat reveals and one subject texture. Cinematic: + risers and shimmers."><Segmented value={st.sfx} onChange={(v: string) => set('sfx', v)} options={['off', 'subtle', 'balanced', 'cinematic'].map(x => ({ id: x, label: x[0].toUpperCase() + x.slice(1) }))} /></Field>
        <Field label="Transitions" hint="Auto: dynamic for cars and yachts, cinematic for watches, jewelry, travel; clean otherwise."><Segmented value={st.transitions} onChange={(v: string) => set('transitions', v)} options={['auto', 'clean', 'cinematic', 'dynamic'].map(x => ({ id: x, label: x[0].toUpperCase() + x.slice(1) }))} /></Field>
        <Field label="Music ducking under the voice"><Segmented value={st.duck} onChange={(v: string) => set('duck', v)} options={['light', 'normal', 'strong'].map(x => ({ id: x, label: x[0].toUpperCase() + x.slice(1) }))} /></Field>
        {st.overridden?.length > 0 && <div className="text-[10.5px] text-gold">Overrides app defaults: {st.overridden.join(', ')}</div>}
        {disabled && <div className="text-[11px] text-ink-3">Published videos are locked.</div>}
      </div>
    </Card>
  );
}

function SoundCard({ story, q, disabled, reload }: any) {
  const toast = useToast();
  const d = q.data;
  const edit = async (body: any, msg: string) => { try { await api(`/api/stories/${story.id}/sound`, { method: 'PATCH', body }); toast(msg, 'success'); reload(); } catch (e: any) { toast(e.message, 'error'); } };
  return (
    <Card title="Sound design" subtitle={d?.ready ? `${d.intensity} · ${d.cues.length} effect(s) on the timeline · every effect is a real library asset` : 'Needs narration and footage'}
      actions={(Object.keys(d?.edits || {}).length > 0 || d?.mutedShots?.length > 0) && <Button size="sm" variant="ghost" disabled={disabled} icon={<RotateCcw className="w-3 h-3" />} onClick={() => edit({ reset: true }, 'Sound edits reset')}>Reset</Button>}>
      {!d ? <div className="text-ink-3 text-[12px]">{q.error || 'Loading…'}</div> : !d.ready ? <div className="text-ink-3 text-[12px]">The sound plan is built from the shot plan.</div> : <div className="space-y-1.5">
        {d.cues.map((c: any) => (
          <div key={c.id} className="grid grid-cols-[52px_84px_1fr_120px_24px] gap-2 items-center text-[12px] py-1 border-b border-line last:border-0">
            <input type="number" step={0.1} min={0} className="input h-7 tabular px-1" defaultValue={c.t} disabled={disabled} onBlur={e => +e.target.value !== c.t && edit({ cueId: c.id, t: +e.target.value }, 'Effect moved')} aria-label="Effect time (s)" />
            <Badge tone="silver">{c.category}</Badge>
            <div className="min-w-0"><div className="truncate">{c.title}{c.edited?.length ? <span className="text-gold"> · edited</span> : null}</div><div className="text-[10.5px] text-ink-3 truncate" title={c.reason}>{c.reason}</div></div>
            <label className="text-[10.5px] text-ink-3">{c.gainDb} dB vs voice<input type="range" min={-30} max={-4} step={1} defaultValue={c.gainDb} disabled={disabled} onMouseUp={e => edit({ cueId: c.id, gainDb: +(e.target as HTMLInputElement).value }, 'Effect level saved')} onKeyUp={e => edit({ cueId: c.id, gainDb: +(e.target as HTMLInputElement).value }, 'Effect level saved')} className="w-full accent-[#E9C46A]" aria-label="Effect level" /></label>
            <button disabled={disabled} onClick={() => edit({ cueId: c.id, removed: true }, 'Effect removed')} className="text-ink-3 hover:text-bad" aria-label="Remove effect"><Trash2 className="w-3.5 h-3.5" /></button>
          </div>))}
        {!d.cues.length && <div className="text-[12px] text-ink-3">No effects — {d.intensity === 'off' ? 'sound design is off for this video.' : 'nothing in the plan warranted one.'}</div>}
        {d.silences.map((z: any, k: number) => <div key={k} className="text-[11px] text-ink-3">Intentional pause {z.start}–{z.end}s: {z.reason}</div>)}
        {d.skipped.length > 0 && <details className="text-[11px] text-ink-3"><summary className="cursor-pointer">Left clean ({d.skipped.length})</summary>{d.skipped.map((k: any, i: number) => <div key={i}>• {k.reason}</div>)}</details>}
        <p className="text-[10.5px] text-ink-3 pt-1">Add recordings (engine, ambience) in <Link href="/assets" className="text-gold">Asset Library → Find audio</Link>; only CC0, public-domain and CC BY audio is accepted.</p>
      </div>}
    </Card>
  );
}
