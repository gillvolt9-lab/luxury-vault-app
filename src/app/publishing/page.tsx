'use client';
import { useState } from 'react';
import { Check, X, CheckCircle2, XCircle, Hash } from 'lucide-react';
import { api, useStoryParam, media } from '@/lib/api';
import { Page, Card, Button, Badge, Async, Empty, Notice, Thumb, Field, useToast, ChipEditor, Toggle } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl, NoStory } from '@/components/story';
import { cn } from '@/lib/utils';

export default function PublishingPackage() {
  const [id, setId] = useStoryParam('publishing');
  const q = useStory(id);
  return (
    <Page title="Thumbnails & Metadata" subtitle="Title variants, description, hashtags and thumbnails — checked for legibility and consistency." wide>
      <div className="flex gap-4 items-start">
        <StoryRail selected={id} onSelect={setId} />
        {!id ? <NoStory what="prepare its publishing package" /> : <div className="flex-1 min-w-0"><Async q={q} rows={8}>{s => <Pkg key={`${s.id}-${s.package?.at}`} story={s} reload={q.reload} />}</Async></div>}
      </div>
    </Page>
  );
}

function Pkg({ story, reload }: { story: any; reload: () => void }) {
  const p = story.package;
  const [f, setF] = useState(p ? { title: p.title, description: p.description, thumbnail: p.thumbnail, hashtags: p.hashtags, tags: p.tags || [], categoryId: p.categoryId || '22', madeForKids: !!p.madeForKids, containsSyntheticMedia: !!p.containsSyntheticMedia } : null);
  const toast = useToast();
  if (!p || !f) return <Card><Empty title="No publishing package yet">Generated after QC: five title variants, a sourced description with footage credits, hashtags and three thumbnail variants.</Empty><div className="max-w-xs mx-auto pb-4"><StageControl story={story} stage="package" reload={reload} requires={!story.renders?.length ? 'Render required' : undefined} /></div></Card>;
  const dirty = JSON.stringify(f) !== JSON.stringify({ title: p.title, description: p.description, thumbnail: p.thumbnail, tags: p.tags || [], categoryId: p.categoryId || '22', madeForKids: !!p.madeForKids, containsSyntheticMedia: !!p.containsSyntheticMedia, hashtags: p.hashtags });
  const locked = !!story.publication?.videoId;
  const save = async () => { try { await api(`/api/stories/${story.id}/package`, { body: f }); toast('Package saved', 'success'); reload(); } catch (e: any) { toast(e.message, 'error'); } };
  const thumb = p.thumbnails.find((t: any) => t.file === f.thumbnail) || p.thumbnails[0];
  return (
    <div className="space-y-4">
      {locked && <Notice tone="info">Already uploaded to YouTube — edit metadata in YouTube Studio.</Notice>}
      <Card title="Thumbnail variants" subtitle={`Text: “${p.thumbText}”`}>
        <div className="grid grid-cols-3 gap-4">{p.thumbnails.map((t: any, i: number) => (
          <button key={t.file} disabled={locked} onClick={() => setF({ ...f, thumbnail: t.file })} className={cn('text-left rounded-xl p-1.5 border transition-colors', f.thumbnail === t.file ? 'border-gold bg-gold/[.06]' : 'border-line hover:border-line-2')}>
            <Thumb src={t.file}>{f.thumbnail === t.file && <span className="absolute top-2 right-2 w-6 h-6 rounded-full bg-gold text-gold-ink grid place-items-center"><Check className="w-3.5 h-3.5" /></span>}</Thumb>
            <div className="flex items-center justify-between mt-2 px-1"><span className="text-[12px] truncate" title={t.concept}>{t.concept || `Variant ${i + 1}`} · {t.frameAt}s</span><Badge tone={t.legibility.ok ? 'ok' : 'warn'}>{t.legibility.ok ? 'Legible' : 'Check'}</Badge></div>
            {t.legibility.notes.length > 0 && <div className="text-[11px] text-warn px-1 mt-0.5">{t.legibility.notes.join(' · ')}</div>}
          </button>))}</div>
        <div className="flex items-end gap-4 mt-4 pt-4 border-t border-line">
          <div><div className="label mb-1.5">Mobile feed size</div><Thumb src={thumb.file} className="w-[168px]" /></div>
          <div><div className="label mb-1.5">Search result size</div><Thumb src={thumb.file} className="w-[120px]" /></div>
          <div className="text-[11.5px] text-ink-3 max-w-xs pb-1">Legibility rule: ≤ 4 words and ≤ 28 characters so the text survives at feed size.</div>
        </div>
      </Card>
      <div className="grid grid-cols-[1fr_340px] gap-4 items-start">
        <div className="space-y-4">
          <Card title="Title variants" subtitle="Scored for length, subject presence and clickbait">
            <div className="space-y-1.5">{p.titles.map((t: any) => (
              <button key={t.text} disabled={locked} onClick={() => setF({ ...f, title: t.text })} className={cn('w-full flex items-start gap-3 p-2.5 rounded-lg border text-left', f.title === t.text ? 'border-gold/50 bg-gold/[.05]' : 'border-line hover:border-line-2')}>
                <span className={cn('w-9 text-center tabular font-semibold shrink-0', t.score >= 85 ? 'text-ok' : t.score >= 65 ? 'text-warn' : 'text-bad')}>{t.score}</span>
                <div className="flex-1 min-w-0"><div className="text-[13px]">{t.text}</div><div className="text-[11.5px] text-ink-3 mt-0.5">{t.rationale}{t.notes.length ? ` · ${t.notes.join(' ')}` : ''}</div></div>
                <span className="text-[11px] text-ink-3 tabular shrink-0">{t.text.length}c</span>
              </button>))}</div>
            <Field label="Selected title" className="mt-3"><input className="input" disabled={locked} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} maxLength={100} /></Field>
          </Card>
          <Card title="Description" actions={<span className={cn('text-[11px] tabular', f.description.length > 5000 ? 'text-bad' : 'text-ink-3')}>{f.description.length}/5000</span>}>
            <textarea className="input min-h-48 font-mono text-[12px] leading-relaxed" disabled={locked} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
          </Card>
        </div>
        <div className="space-y-4 sticky top-0">
          <Card title="YouTube fields" subtitle="Tags are search keywords (not hashtags); total ≤ 500 characters">
            <div className="space-y-3">
              <Field label={`Tags · ${f.tags.join(',').length}/500`}><ChipEditor values={f.tags} onChange={tags => setF({ ...f, tags })} placeholder="Add search tag" /></Field>
              <Field label="Category"><select className="input" disabled={locked} value={f.categoryId} onChange={e => setF({ ...f, categoryId: e.target.value })}>{[['2', 'Autos & Vehicles'], ['19', 'Travel & Events'], ['22', 'People & Blogs'], ['24', 'Entertainment'], ['26', 'Howto & Style'], ['27', 'Education']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
              <div className="flex items-center justify-between text-[12.5px]"><span>Made for kids</span><Toggle checked={f.madeForKids} disabled={locked} onChange={v => setF({ ...f, madeForKids: v })} /></div>
              <div className="flex items-center justify-between text-[12.5px]"><span title="YouTube’s disclosure for realistic altered or synthetic content">Altered/synthetic content disclosure</span><Toggle checked={f.containsSyntheticMedia} disabled={locked} onChange={v => setF({ ...f, containsSyntheticMedia: v })} /></div>
            </div>
          </Card>
          <Card title="Hashtags" subtitle="Irrelevant tags are excluded from the upload">
            <div className="flex flex-wrap gap-1.5">{f.hashtags.map((h: any, i: number) => (
              <button key={h.tag} disabled={locked} onClick={() => setF({ ...f, hashtags: f.hashtags.map((x: any, j: number) => j === i ? { ...x, relevant: !x.relevant } : x) })} className={cn('h-7 px-2.5 rounded-full border text-[12px] flex items-center gap-1', h.relevant ? 'border-gold/40 text-gold-2 bg-gold/[.06]' : 'border-line-2 text-ink-3 line-through')}><Hash className="w-3 h-3" />{h.tag}</button>))}</div>
          </Card>
          <Card title="Consistency checks">
            <div className="space-y-1.5">{p.consistency.map((c: any) => <div key={c.check} className="flex items-center gap-2 text-[12.5px]">{c.ok ? <CheckCircle2 className="w-4 h-4 text-ok" /> : <XCircle className="w-4 h-4 text-bad" />}<span className={c.ok ? 'text-ink-2' : 'text-ink'}>{c.check}</span></div>)}</div>
          </Card>
          <Card title="Feed preview">
            <Thumb src={thumb.file} />
            <div className="flex gap-2.5 mt-2.5"><div className="w-8 h-8 rounded-full brand-gradient border border-gold/40 shrink-0 grid place-items-center font-display text-[10px] text-gold-2">LV</div><div className="min-w-0"><div className="text-[13px] leading-snug line-clamp-2">{f.title}</div><div className="text-[11.5px] text-ink-3 mt-0.5">Luxury Vault</div></div></div>
          </Card>
          <div className="flex gap-2">
            <StageControl story={story} stage="package" reload={reload} label="Regenerate package" />
            <div className="flex-1" />
            <Button variant="ghost" disabled={!dirty} onClick={() => setF({ title: p.title, description: p.description, thumbnail: p.thumbnail, hashtags: p.hashtags, tags: p.tags || [], categoryId: p.categoryId || '22', madeForKids: !!p.madeForKids, containsSyntheticMedia: !!p.containsSyntheticMedia })}><X className="w-3.5 h-3.5" /></Button>
            <Button variant="primary" disabled={!dirty || locked} onClick={save}>Save package</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
