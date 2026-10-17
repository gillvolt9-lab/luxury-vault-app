'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Minus, Plus, Type, Music, Film, Trash2, Clapperboard } from 'lucide-react';
import { api, useApi, useStoryParam, fmt, media } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Notice, Thumb, Field, useToast } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl, NoStory, currentScript } from '@/components/story';
import { cn } from '@/lib/utils';

export default function EditorPage() {
  const [id, setId] = useStoryParam('editor');
  const q = useStory(id);
  return (
    <Page title="Video Editor" subtitle="Reorder and trim scenes, add title overlays and music, then re-render." wide>
      <div className="flex gap-4 items-start">
        <StoryRail selected={id} onSelect={setId} />
        {!id ? <NoStory what="edit its timeline" /> : <div className="flex-1 min-w-0"><Async q={q} rows={8}>{s => <Editor key={s.id} story={s} reload={q.reload} />}</Async></div>}
      </div>
    </Page>
  );
}

type Overlay = { text: string; start: number; end: number; y?: number };

function Editor({ story, reload }: { story: any; reload: () => void }) {
  const sc = currentScript(story), nar = story.narrations?.[0], r = story.renders?.[0], fx = story.footage;
  const assets = useApi<any[]>('/api/assets');
  const n = sc?.sections.length || 0;
  const [order, setOrder] = useState<number[]>(story.sceneOrder?.length === n ? story.sceneOrder : Array.from({ length: n }, (_, i) => i));
  const [trims, setTrims] = useState<Record<number, number>>(story.trims || {});
  const [overlays, setOverlays] = useState<Overlay[]>(story.overlays || []);
  const [music, setMusic] = useState<string>(story.musicAssetId || '');
  const [sel, setSel] = useState(0);
  const toast = useToast();
  const base = useMemo(() => {
    if (!sc || !nar) return [];
    const w = (t: string) => t.split(/\s+/).filter(Boolean).length;
    const ws = sc.sections.map((x: any) => w(x.narration)); ws[0] += w(sc.hook); ws[ws.length - 1] += w(sc.ending);
    const tot = ws.reduce((a: number, b: number) => a + b, 0);
    return ws.map((x: number) => (x / tot) * nar.duration);
  }, [sc, nar]);
  const durs = order.map(i => Math.max(1, (base[i] || 0) + (trims[i] || 0)));
  const total = durs.reduce((a, b) => a + b, 0) || 1;
  const dirty = JSON.stringify({ order, trims, overlays, music }) !== JSON.stringify({ order: story.sceneOrder?.length === n ? story.sceneOrder : Array.from({ length: n }, (_, i) => i), trims: story.trims || {}, overlays: story.overlays || [], music: story.musicAssetId || '' });

  if (!sc) return <Card><Empty icon={<Clapperboard className="w-4 h-4" />} title="No script yet">The timeline is built from script sections.</Empty></Card>;
  const save = async (rerender: boolean) => {
    try {
      await api(`/api/stories/${story.id}`, { method: 'PATCH', body: { sceneOrder: order, trims, overlays, musicAssetId: music || null } });
      if (rerender) await api(`/api/stories/${story.id}/action`, { body: { action: 'rerun', stage: 'render' } });
      toast(rerender ? 'Timeline saved — render queued' : 'Timeline saved', 'success'); reload();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const move = (pos: number, d: number) => { const a = [...order]; [a[pos], a[pos + d]] = [a[pos + d], a[pos]]; setOrder(a); setSel(pos + d); };
  const selIdx = order[sel];
  const selCand = fx?.candidates.find((c: any) => c.id === fx.selection[selIdx]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[1fr_320px] gap-4">
        <Card pad={false}>
          <div className="bg-black rounded-t-xl grid place-items-center" style={{ height: 430 }}>
            {r ? <video key={r.file} src={media(r.file)} poster={media(story.package?.thumbnail)} controls className="h-full max-w-full" /> : <div className="text-center text-ink-3"><Film className="w-8 h-8 mx-auto mb-2 text-gold/40" />No render yet</div>}
          </div>
          <div className="flex items-center gap-3 px-4 py-2.5 text-[12px] text-ink-3">
            {r ? <><Badge tone="gold">Render v{r.version}</Badge><span>{r.width}×{r.height}</span><span>{fmt.dur(r.duration)}</span><span>captions {r.captionMode}</span><span>{fmt.bytes(r.size)}</span><span className="ml-auto">{fmt.ago(r.at)}</span></> : <span>Render runs after narration and footage are ready.</span>}
          </div>
        </Card>
        <div className="space-y-4">
          <Card title={`Scene ${sel + 1} settings`}>
            <div className="space-y-3">
              <div className="text-[12.5px] text-ink">{sc.sections[selIdx]?.heading}</div>
              <Thumb src={selCand?.thumb} ratio="16/9" />
              <div className="text-[11.5px] text-ink-3">{selCand ? `${selCand.source}: ${selCand.title}` : 'Brand background (no footage selected)'} · <Link href={`/footage?story=${story.id}#scene-${selIdx}`} className="text-gold">change</Link></div>
              <Field label="Duration" hint={`Narration share ${fmt.dur(base[selIdx])}; trim adds or removes hold time`}>
                <div className="flex items-center gap-2">
                  <Button size="sm" onClick={() => setTrims({ ...trims, [selIdx]: +((trims[selIdx] || 0) - 0.5).toFixed(1) })} aria-label="Shorter"><Minus className="w-3 h-3" /></Button>
                  <span className="tabular w-16 text-center">{durs[sel]?.toFixed(1)}s</span>
                  <Button size="sm" onClick={() => setTrims({ ...trims, [selIdx]: +((trims[selIdx] || 0) + 0.5).toFixed(1) })} aria-label="Longer"><Plus className="w-3 h-3" /></Button>
                  {trims[selIdx] ? <span className={cn('text-[11px]', trims[selIdx] > 0 ? 'text-ok' : 'text-warn')}>{trims[selIdx] > 0 ? '+' : ''}{trims[selIdx]}s</span> : null}
                </div>
              </Field>
              <div className="flex gap-2"><Button size="sm" disabled={sel === 0} icon={<ChevronLeft className="w-3 h-3" />} onClick={() => move(sel, -1)}>Earlier</Button><Button size="sm" disabled={sel === order.length - 1} onClick={() => move(sel, 1)}>Later<ChevronRight className="w-3 h-3" /></Button></div>
              <p className="text-[11px] text-ink-3">Transitions: hard cuts with a fade in/out on the whole video. Total video length is locked to narration ({fmt.dur(nar?.duration)}).</p>
            </div>
          </Card>
          <Card title="Audio">
            <Field label="Background music (ducked under narration)">
              <select className="input" value={music} onChange={e => setMusic(e.target.value)}><option value="">None</option>{(assets.data || []).filter(a => a.type === 'audio' && a.rights === 'cleared').map(a => <option key={a.id} value={a.id}>{a.title}</option>)}</select>
            </Field>
            {!(assets.data || []).some(a => a.type === 'audio') && <p className="text-[11px] text-ink-3 mt-2">Import licensed music in the <Link href="/assets" className="text-gold">Asset Library</Link>.</p>}
          </Card>
        </div>
      </div>

      <Card title="Timeline" actions={<>{dirty && <span className="text-[11.5px] text-warn mr-2">Unsaved timeline</span>}<Button size="sm" variant="ghost" disabled={!dirty} onClick={() => save(false)}>Save</Button><Button size="sm" variant="primary" disabled={!dirty || !!story.publication?.videoId || !nar} onClick={() => save(true)}>Save & re-render</Button></>}>
        <div className="space-y-2">
          <Track label="Video" icon={<Film className="w-3.5 h-3.5" />}>
            {order.map((i, pos) => { const c = fx?.candidates.find((x: any) => x.id === fx.selection[i]); return (
              <button key={i} onClick={() => setSel(pos)} style={{ width: `${(durs[pos] / total) * 100}%` }} className={cn('h-14 rounded-md overflow-hidden relative border shrink-0', pos === sel ? 'border-gold ring-1 ring-gold/50' : 'border-line-2')} title={sc.sections[i].heading}>
                {c?.thumb ? <img src={media(c.thumb)} alt="" className="absolute inset-0 w-full h-full object-cover opacity-80" /> : <div className="absolute inset-0 brand-gradient" />}
                <span className="absolute left-1 bottom-1 text-[10px] bg-black/75 px-1 rounded">{i + 1} · {durs[pos].toFixed(1)}s</span>
              </button>); })}
          </Track>
          <Track label="Text" icon={<Type className="w-3.5 h-3.5" />}>
            <div className="relative h-8 w-full">{overlays.map((o, k) => <div key={k} className="absolute top-1 h-6 rounded bg-gold/20 border border-gold/40 text-[10.5px] px-1.5 truncate text-gold-2" style={{ left: `${(o.start / total) * 100}%`, width: `${Math.max(2, ((o.end - o.start) / total) * 100)}%` }}>{o.text}</div>)}</div>
          </Track>
          <Track label="Audio" icon={<Music className="w-3.5 h-3.5" />}>
            <div className="h-8 w-full rounded bg-info/10 border border-info/25 flex items-center px-2 text-[10.5px] text-info">{nar ? `Narration v${nar.version} · ${nar.voice} · ${fmt.dur(nar.duration)}${music ? ' · + music (ducked)' : ''}` : 'No narration yet'}</div>
          </Track>
          <div className="flex justify-between text-[10.5px] text-ink-3 tabular pl-[86px]">{[0, 0.25, 0.5, 0.75, 1].map(f => <span key={f}>{fmt.dur(total * f)}</span>)}</div>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-4">
        <Card title="Title overlays" subtitle="Rendered in the display serif over the footage" actions={<Button size="sm" icon={<Plus className="w-3 h-3" />} onClick={() => setOverlays([...overlays, { text: sc.thumbText || sc.title, start: 0.3, end: 3, y: 0.2 }])}>Add overlay</Button>}>
          {overlays.length ? <div className="space-y-2">{overlays.map((o, k) => (
            <div key={k} className="grid grid-cols-[1fr_70px_70px_28px] gap-2 items-center">
              <input className="input h-7.5" value={o.text} onChange={e => setOverlays(overlays.map((x, j) => j === k ? { ...x, text: e.target.value } : x))} aria-label="Overlay text" />
              <input type="number" step={0.1} min={0} className="input h-7.5 tabular" value={o.start} onChange={e => setOverlays(overlays.map((x, j) => j === k ? { ...x, start: +e.target.value } : x))} aria-label="Start seconds" />
              <input type="number" step={0.1} min={0} className="input h-7.5 tabular" value={o.end} onChange={e => setOverlays(overlays.map((x, j) => j === k ? { ...x, end: +e.target.value } : x))} aria-label="End seconds" />
              <button onClick={() => setOverlays(overlays.filter((_, j) => j !== k))} className="text-ink-3 hover:text-bad" aria-label="Remove overlay"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>))}</div> : <div className="text-ink-3 text-[12px]">No overlays. Captions are added automatically from the narration.</div>}
        </Card>
        <Card title="Timeline versions" subtitle="Each render is kept">
          {[...(story.renders || []), ...(story.rendersHistory || [])].length ? <div className="space-y-1">{[...(story.renders || []), ...(story.rendersHistory || []).slice().reverse()].map((x: any, k: number) => (
            <div key={x.version} className="flex items-center gap-2 text-[12px] py-1 border-b border-line last:border-0">
              <Badge tone={k === 0 && story.renders?.length ? 'gold' : 'muted'}>v{x.version}</Badge><span className="text-ink-2">{x.scenes.length} scenes · {fmt.dur(x.duration)} · script v{x.scriptVersion}</span>
              <a href={media(x.file)} target="_blank" rel="noreferrer" className="ml-auto text-ink-3 hover:text-gold">Open</a>
            </div>))}</div> : <div className="text-ink-3 text-[12px]">No renders yet.</div>}
          <div className="mt-3"><StageControl story={story} stage="render" reload={reload} requires={!nar ? 'Narration required' : !fx ? 'Footage search required' : dirty ? 'Save the timeline first' : undefined} /></div>
        </Card>
      </div>
      {!nar && <Notice tone="info">Narration hasn’t been generated for this story yet — durations shown are estimates.</Notice>}
    </div>
  );
}

function Track({ label, icon, children }: { label: string; icon: React.ReactNode; children: React.ReactNode }) {
  return <div className="flex items-center gap-2"><div className="w-[78px] shrink-0 flex items-center gap-1.5 text-[11.5px] text-ink-3">{icon}{label}</div><div className="flex-1 flex gap-1 min-w-0">{children}</div></div>;
}
