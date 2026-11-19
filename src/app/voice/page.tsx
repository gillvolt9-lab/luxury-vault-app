'use client';
import { useEffect, useState } from 'react';
import { Play, Plus, Trash2, Download, AudioLines } from 'lucide-react';
import { api, useApi, useStoryParam, fmt, media } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Notice, Field, Toggle, Segmented, useToast, Tabs, Progress } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl } from '@/components/story';
import { cn } from '@/lib/utils';

const THEMES: Record<string, string> = { gold: '#E9C46A', white: '#F5F5F5', rose: '#EBB4A6' };

export default function VoicePage() {
  const [tab, setTab] = useState<'story' | 'voice' | 'captions' | 'dictionary'>('story');
  const settings = useApi<any>('/api/settings');
  const [id, setId] = useStoryParam('voice');
  return (
    <Page title="Voice & Captions" subtitle="Narration, pronunciation, loudness and caption styling — applied to every render.">
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'story', label: 'Story narration' }, { id: 'voice', label: 'Voice & loudness' }, { id: 'captions', label: 'Caption style' }, { id: 'dictionary', label: 'Pronunciation dictionary', count: settings.data ? Object.keys(settings.data.pronunciations).length : undefined }]} />
      {tab === 'story' && <div className="flex gap-4 items-start"><StoryRail selected={id} onSelect={setId} /><div className="flex-1 min-w-0">{id ? <StoryVoice id={id} /> : <Card><Empty icon={<AudioLines className="w-4 h-4" />} title="Select a story">Review narration takes, pacing, loudness and caption timing.</Empty></Card>}</div></div>}
      <Async q={settings} rows={4}>{s => <>
        {tab === 'voice' && <VoiceSettings s={s} onSaved={settings.setData} />}
        {tab === 'captions' && <CaptionSettings s={s} onSaved={settings.setData} />}
        {tab === 'dictionary' && <Dictionary s={s} onSaved={settings.setData} />}
      </>}</Async>
    </Page>
  );
}

function useSave(section: string, onSaved: (s: any) => void) {
  const toast = useToast();
  return async (value: any, msg = 'Saved') => { try { onSaved(await api('/api/settings', { method: 'PATCH', body: { [section]: value } })); toast(msg, 'success'); } catch (e: any) { toast(e.message, 'error'); } };
}

function StoryVoice({ id }: { id: string }) {
  const q = useStory(id);
  return <Async q={q} rows={6}>{s => {
    const takes = [...(s.narrations || []), ...(s.narrationsHistory || []).slice().reverse()];
    const n = s.narrations?.[0];
    return (
      <div className="space-y-4">
        <Card title="Narration takes" subtitle="Each script change produces a new take; older takes are kept" actions={<div className="w-56"><StageControl story={s} stage="voice" reload={q.reload} requires={!s.scripts?.length ? 'Script required' : undefined} /></div>}>
          {takes.length ? <div className="space-y-2">{takes.map((t: any, k: number) => {
            const lufsOk = Math.abs(t.loudness.integratedLufs - -14) <= 2, pace = t.wpm >= 140 && t.wpm <= 185;
            return (
              <div key={t.version} className={cn('inset p-3 flex items-center gap-4', k === 0 && s.narrations?.length && 'border-gold/40')}>
                <div className="w-20"><Badge tone={k === 0 && s.narrations?.length ? 'gold' : 'muted'}>Take v{t.version}</Badge><div className="text-[11px] text-ink-3 mt-1">script v{t.scriptVersion}</div><div className="mt-1"><Badge tone={(t.tts?.provider || t.provider) === 'kokoro' ? 'ok' : 'bad'}>{(t.tts?.provider || t.provider) === 'kokoro' ? `Kokoro ${t.tts?.voice || t.voice}` : `${t.tts?.provider || t.provider || 'macOS say'} ${t.voice}`}</Badge></div></div>
                <audio controls src={media(t.file)} className="h-8 flex-1" />
                <div className="grid grid-cols-3 gap-3 text-[12px] w-[300px]">
                  <div><div className="text-ink-3 text-[11px]">Loudness</div><div className={cn('tabular', lufsOk ? 'text-ok' : 'text-warn')}>{t.loudness.integratedLufs} LUFS</div></div>
                  <div><div className="text-ink-3 text-[11px]">Pacing</div><div className={cn('tabular', pace ? 'text-ok' : 'text-warn')}>{t.wpm} wpm</div></div>
                  <div><div className="text-ink-3 text-[11px]">Length</div><div className="tabular">{fmt.dur(t.duration)}</div></div>
                </div>
                <a href={media(t.srt)} download><Button size="sm" variant="ghost" icon={<Download className="w-3 h-3" />}>SRT</Button></a>{t.vtt && <a href={media(t.vtt)} download><Button size="sm" variant="ghost" icon={<Download className="w-3 h-3" />}>VTT</Button></a>}
              </div>);
          })}</div> : <Empty title="No narration yet">Narration is synthesized locally with Kokoro (voice set under Voice & loudness).</Empty>}
        </Card>
        {n && <div className="grid grid-cols-[1fr_300px] gap-4">
          <Card title="Captions" subtitle={`${n.cues.length} cues · ${typeof n.alignment === 'string' ? n.alignment : `${n.alignment?.method}${n.alignment?.matchedPct ? ` · ${Math.round(n.alignment.matchedPct * 100)}% of words matched` : ''}`} · edit wording below (timing is kept; video re-renders)`}>
            <div className="max-h-[380px] overflow-auto -mr-2 pr-2">
              <table className="w-full text-[12px]"><tbody>{n.cues.map((c: any, i: number) => (
                <tr key={i} className="border-b border-line last:border-0"><td className="py-1.5 pr-3 tabular text-ink-3 w-28">{c.start.toFixed(2)} → {c.end.toFixed(2)}</td><td className="py-1.5 pr-3 w-24"><Progress value={Math.min(100, ((c.end - c.start) / 3) * 100)} tone={c.end - c.start < 0.7 ? 'rose' : 'gold'} /></td><td className="py-1.5 text-ink-2"><CaptionEdit storyId={s.id} index={i} cue={c} onDone={q.reload} /></td></tr>))}</tbody></table>
            </div>
          </Card>
          <Card title="Pacing review">
            <div className="space-y-2 text-[12.5px]">
              <Row k="Words per minute" v={n.wpm} ok={n.wpm >= 140 && n.wpm <= 185} hint="140–185 is comfortable for Shorts" />
              <Row k="Integrated loudness" v={`${n.loudness.integratedLufs} LUFS`} ok={Math.abs(n.loudness.integratedLufs + 14) <= 2} hint="YouTube normalizes to about −14" />
              <Row k="True peak" v={`${n.loudness.truePeak} dBFS`} ok={n.loudness.truePeak <= -1} hint="Stay below −1 dBFS" />
              <Row k="Loudness range" v={`${n.loudness.lra} LU`} ok={n.loudness.lra <= 11} />
              <Row k="Shortest cue" v={`${Math.min(...n.cues.map((c: any) => c.end - c.start)).toFixed(2)}s`} ok={Math.min(...n.cues.map((c: any) => c.end - c.start)) >= 0.7} hint="Cues under 0.7s are hard to read" />
            </div>
          </Card>
        </div>}
      </div>
    );
  }}</Async>;
}
function Row({ k, v, ok, hint }: any) { return <div className="py-1.5 border-b border-line last:border-0"><div className="flex justify-between"><span className="text-ink-3">{k}</span><span className={cn('tabular', ok ? 'text-ok' : 'text-warn')}>{v}</span></div>{hint && <div className="text-[11px] text-ink-3">{hint}</div>}</div>; }

function VoiceSettings({ s, onSaved }: { s: any; onSaved: (x: any) => void }) {
  const voices = useApi<any[]>('/api/voices');
  const [v, setV] = useState(s.voice);
  const [text, setText] = useState('The Patek Philippe Grandmaster Chime is a masterpiece of Swiss haute horlogerie.');
  const [preview, setPreview] = useState<string | null>(null);
  const save = useSave('voice', onSaved);
  const toast = useToast();
  return (
    <div className="grid grid-cols-2 gap-4">
      <Card title="Narrator">
        <div className="space-y-4">
          <Field label="Narration engine"><Segmented value={v.provider} onChange={x => setV({ ...v, provider: x })} options={[{ id: 'kokoro', label: 'Kokoro (channel voice)' }, { id: 'macos_say', label: 'macOS say' }]} /></Field>
          {v.provider === 'kokoro' && <>
            <Field label="Kokoro voice" hint="am_adam is the channel voice (American English, male)."><input className="input font-mono" value={v.kokoroVoice} onChange={e => setV({ ...v, kokoroVoice: e.target.value.trim() })} /></Field>
            <Field label={`Kokoro speed · ${v.kokoroSpeed}×`}><input type="range" min={0.8} max={1.2} step={0.05} value={v.kokoroSpeed} onChange={e => setV({ ...v, kokoroSpeed: +e.target.value })} className="w-full accent-[#d4b062]" /></Field>
            <Field label="If Kokoro is unavailable" hint="The fallback is always labelled; QC blocks non-Kokoro narration while “Require Kokoro” is on."><Segmented value={v.fallback} onChange={x => setV({ ...v, fallback: x })} options={[{ id: 'block', label: 'Stop and alert' }, { id: 'macos_say', label: 'Use macOS say (labelled)' }]} /></Field>
            <div className="flex items-center justify-between"><span className="text-[12.5px]">Require Kokoro for publishing (QC)</span><Toggle checked={v.requireKokoro} onChange={x => setV({ ...v, requireKokoro: x })} /></div>
          </>}
          <Field label="Voice" hint="System voices installed on this Mac. Add premium/enhanced voices in System Settings → Accessibility → Spoken Content."><select className="input" value={v.voice} onChange={e => setV({ ...v, voice: e.target.value })}>{(voices.data || [{ name: v.voice, locale: '' }]).map(x => <option key={x.name} value={x.name}>{x.name} {x.locale && `(${x.locale.replace('_', '-')})`}</option>)}</select></Field>
          <Field label={`Speaking rate · ${v.rate} wpm`}><input type="range" min={130} max={220} value={v.rate} onChange={e => setV({ ...v, rate: +e.target.value })} className="w-full accent-[#d4b062]" /></Field>
          <Field label="Target loudness (LUFS)" hint="Narration is normalized with EBU R128 loudnorm"><Segmented value={String(v.targetLufs)} onChange={x => setV({ ...v, targetLufs: +x })} options={[{ id: '-16', label: '−16' }, { id: '-14', label: '−14 (YouTube)' }, { id: '-12', label: '−12' }]} /></Field>
          <Field label="Shorts narrator" hint="Orpheus sounds the most human (natural rhythm, breaths, emphasis); about 2× real time to synthesize. Kokoro is faster but flatter.">
            <div className="flex gap-2"><Segmented value={v.shortsEngine || 'kokoro'} onChange={x => setV({ ...v, shortsEngine: x })} options={[{ id: 'orpheus', label: 'Orpheus (most human)' }, { id: 'kokoro', label: 'Kokoro' }]} />
            {v.shortsEngine === 'orpheus' && <select className="input w-40" value={v.shortsVoice || 'dan'} onChange={e => setV({ ...v, shortsVoice: e.target.value })}>{['dan', 'leo', 'zac'].map(x => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)} (male){x === 'dan' ? ' — benchmarked' : ''}</option>)}</select>}</div>
          </Field>
          <Field label="Long-form narrator (Orpheus, local)" hint={`Long-form videos are always narrated by Orpheus (${v.orpheusModel}); if it fails the story stops — it never switches to another voice.`}>
            <select className="input" value={v.longformVoice || 'dan'} onChange={e => setV({ ...v, longformVoice: e.target.value })}>{['dan', 'leo', 'zac', 'tara', 'leah', 'jess', 'mia', 'zoe'].map(x => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}{x === 'dan' ? ' (benchmarked)' : ''}</option>)}</select>
          </Field>
          <div className="flex justify-end"><Button variant="primary" disabled={JSON.stringify(v) === JSON.stringify(s.voice)} onClick={() => save(v, 'Voice settings saved — applies to new narrations')}>Save</Button></div>
        </div>
      </Card>
      <Card title="Voice preview" subtitle="Uses the pronunciation dictionary">
        <textarea className="input min-h-24" value={text} onChange={e => setText(e.target.value)} maxLength={400} />
        <div className="flex items-center gap-3 mt-3">
          <ActionButton icon={<Play className="w-3.5 h-3.5" />} action={async () => { const r = await api('/api/voice/preview', { body: v.provider === 'kokoro' ? { text, provider: 'kokoro', voice: v.kokoroVoice, speed: v.kokoroSpeed } : { text, provider: 'macos_say', voice: v.voice, rate: v.rate } }); setPreview(media(r.file)); }}>Generate preview</ActionButton>
          {preview && <audio key={preview} src={preview} controls autoPlay className="h-8 flex-1" />}
        </div>
      </Card>
    </div>
  );
}

function CaptionSettings({ s, onSaved }: { s: any; onSaved: (x: any) => void }) {
  const [c, setC] = useState(s.captions);
  const save = useSave('captions', onSaved);
  const tools = useApi<any>('/api/diagnostics');
  return (
    <div className="grid grid-cols-[1fr_300px] gap-4">
      <Card title="Caption style">
        <div className="space-y-4">
          <Field label="Shorts caption style" hint="Punchy: two big uppercase words at a time in the middle of the frame, keyword highlighted, like fast-cut Shorts. Long-form keeps documentary captions."><Segmented value={c.shortsStyle || 'classic'} onChange={v => setC({ ...c, shortsStyle: v })} options={[{ id: 'classic', label: 'Classic' }, { id: 'punchy', label: 'Punchy' }]} /></Field>
          <Field label="Theme"><div className="flex gap-2">{Object.entries(THEMES).map(([k, col]) => <button key={k} onClick={() => setC({ ...c, theme: k })} className={cn('flex items-center gap-2 h-9 px-3 rounded-lg border capitalize', c.theme === k ? 'border-gold bg-gold/10' : 'border-line-2')}><span className="w-4 h-4 rounded-full" style={{ background: col }} />{k}</button>)}</div></Field>
          <Field label={`Words per caption · ${c.wordsPerCaption}`}><input type="range" min={2} max={8} value={c.wordsPerCaption} onChange={e => setC({ ...c, wordsPerCaption: +e.target.value })} className="w-full accent-[#d4b062]" /></Field>
          <Field label={`Max characters per caption · ${c.maxChars}`}><input type="range" min={14} max={40} value={c.maxChars} onChange={e => setC({ ...c, maxChars: +e.target.value })} className="w-full accent-[#d4b062]" /></Field>
          <Field label={`Font size · ${c.fontSize}px`} hint="At 1080 px wide; QC warns below 48 px"><input type="range" min={44} max={84} value={c.fontSize} onChange={e => setC({ ...c, fontSize: +e.target.value })} className="w-full accent-[#d4b062]" /></Field>
          <Field label={`Backing panel opacity · ${Math.round(c.panelOpacity * 100)}%`}><input type="range" min={0} max={0.8} step={0.05} value={c.panelOpacity} onChange={e => setC({ ...c, panelOpacity: +e.target.value })} className="w-full accent-[#d4b062]" /></Field>
          <div className="flex items-center justify-between p-3 rounded-lg bg-surface-2 border border-line"><div><div className="text-[12.5px]">Highlight one key word per caption</div><div className="text-[11.5px] text-ink-3">Figures first, otherwise the subject’s name — in the highlight colour</div></div><div className="flex items-center gap-2"><input type="color" value={c.highlightColor} onChange={e => setC({ ...c, highlightColor: e.target.value })} className="w-8 h-8 bg-transparent" aria-label="Highlight colour" /><Toggle checked={c.highlight} onChange={x => setC({ ...c, highlight: x })} /></div></div>
          <Field label={`Bottom safe area · ${c.safeBottomPct}%`} hint="Keeps captions clear of the Shorts title, buttons and progress bar"><input type="range" min={10} max={35} value={c.safeBottomPct} onChange={e => setC({ ...c, safeBottomPct: +e.target.value })} className="w-full accent-[#d4b062]" /></Field>
          <div className="flex items-center justify-between p-3 rounded-lg bg-surface-2 border border-line"><div><div className="text-[12.5px]">Burn captions into the video</div><div className="text-[11.5px] text-ink-3">Otherwise a soft subtitle track is embedded</div></div><Toggle checked={c.burnIn} onChange={v => setC({ ...c, burnIn: v })} /></div>
          {tools.data && !tools.data.tools.textRenderer && <Notice tone="warn">The caption renderer (Swift) is unavailable, so captions fall back to a soft subtitle track.</Notice>}
          <div className="flex justify-end"><Button variant="primary" disabled={JSON.stringify(c) === JSON.stringify(s.captions)} onClick={() => save(c, 'Caption style saved — applies to new renders')}>Save</Button></div>
        </div>
      </Card>
      <Card title="Safe-area preview">
        <div className="relative mx-auto w-[200px] aspect-[9/16] rounded-[22px] overflow-hidden border border-line-2 brand-gradient">
          <div className="absolute inset-x-0 bottom-0 bg-bad/10 border-t border-dashed border-bad/40" style={{ height: `${c.safeBottomPct}%` }}><span className="absolute bottom-1 right-2 text-[9px] text-bad/80">UI zone</span></div>
          <div className="absolute right-0 top-[45%] w-[16%] h-[30%] bg-bad/10 border-l border-dashed border-bad/40" />
          <div className="absolute inset-x-3 text-center font-semibold text-[13px]" style={{ bottom: `${c.safeBottomPct + 6}%`, color: THEMES[c.theme], textShadow: '0 0 3px #000, 0 2px 6px #000' }}>{'considered the ultimate complication by Patek Philippe'.split(' ').slice(0, c.wordsPerCaption).join(' ')}</div>
        </div>
      </Card>
    </div>
  );
}

function Dictionary({ s, onSaved }: { s: any; onSaved: (x: any) => void }) {
  const [d, setD] = useState<[string, string][]>(Object.entries(s.pronunciations));
  const [k, setK] = useState(''), [v, setV] = useState('');
  useEffect(() => setD(Object.entries(s.pronunciations)), [s.pronunciations]);
  const save = useSave('pronunciations', onSaved);
  const dirty = JSON.stringify(Object.fromEntries(d)) !== JSON.stringify(s.pronunciations);
  return (
    <Card title="Pronunciation dictionary" subtitle="Words are replaced with their phonetic spelling before synthesis (captions keep the original spelling)" actions={<Button variant="primary" size="sm" disabled={!dirty} onClick={() => save(Object.fromEntries(d), 'Dictionary saved')}>Save</Button>}>
      <div className="grid grid-cols-[1fr_1fr_auto] gap-2 mb-3"><input className="input" placeholder="Word or name (e.g. Hermès)" value={k} onChange={e => setK(e.target.value)} /><input className="input" placeholder="Say it as (e.g. Air-mez)" value={v} onChange={e => setV(e.target.value)} /><Button icon={<Plus className="w-3.5 h-3.5" />} disabled={!k || !v} onClick={() => { setD([...d.filter(x => x[0] !== k), [k, v]]); setK(''); setV(''); }}>Add</Button></div>
      <table className="w-full text-[12.5px]"><tbody>{d.map(([w, p]) => (
        <tr key={w} className="border-b border-line last:border-0"><td className="py-2">{w}</td><td className="py-2 text-gold-2">{p}</td>
          <td className="py-2 text-right"><Button size="sm" variant="ghost" icon={<Play className="w-3 h-3" />} onClick={() => api('/api/voice/preview', { body: { text: w } }).then(r => new Audio(media(r.file)).play())}>Hear</Button><button className="text-ink-3 hover:text-bad ml-2" aria-label={`Remove ${w}`} onClick={() => setD(d.filter(x => x[0] !== w))}><Trash2 className="w-3.5 h-3.5" /></button></td></tr>))}</tbody></table>
    </Card>
  );
}

function CaptionEdit({ storyId, index, cue, onDone }: { storyId: string; index: number; cue: any; onDone: () => void }) {
  const [t, setT] = useState(cue.text);
  const toast = useToast();
  const save = async () => {
    if (t.trim() === cue.text) return;
    try { await api(`/api/stories/${storyId}/captions`, { body: { index, text: t } }); toast('Caption saved — re-render to burn it in', 'success'); onDone(); }
    catch (e: any) { toast(e.message, 'error'); setT(cue.text); }
  };
  return <span className="flex items-center gap-2"><input className="input h-7 text-[12px]" value={t} onChange={e => setT(e.target.value)} onBlur={save} onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} aria-label={`Caption ${index + 1}`} />{cue.highlight && <Badge tone="gold">{cue.highlight}</Badge>}</span>;
}
