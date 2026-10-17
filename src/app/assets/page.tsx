'use client';
import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Upload, Search, Film, ImageIcon, Music, ShieldCheck, ShieldAlert, ShieldX, Trash2, ExternalLink, Loader2 } from 'lucide-react';
import { api, useApi, fmt, media } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Thumb, Tabs, Field, useToast, Segmented, ChipEditor } from '@/components/ui';
import { cn } from '@/lib/utils';

const TYPE_ICON: Record<string, any> = { video: Film, image: ImageIcon, audio: Music };
const RIGHTS: Record<string, { tone: any; icon: any }> = { cleared: { tone: 'ok', icon: ShieldCheck }, unverified: { tone: 'warn', icon: ShieldAlert }, blocked: { tone: 'bad', icon: ShieldX } };

export default function AssetsPage() {
  const q = useApi<any[]>('/api/assets', 15000);
  const stories = useApi<any[]>('/api/stories');
  const [tab, setTab] = useState<'library' | 'ledger' | 'music'>('library');
  const [type, setType] = useState<'all' | 'video' | 'image' | 'audio'>('all');
  const [term, setTerm] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const list = useMemo(() => (q.data || []).filter(a => (type === 'all' || a.type === type) && `${a.title} ${(a.tags || []).join(' ')} ${a.source}`.toLowerCase().includes(term.toLowerCase())), [q.data, type, term]);
  const selected = q.data?.find(a => a.id === sel);
  const titleOf = (id: string) => stories.data?.find(s => s.id === id)?.title || id;

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      setUploading(f.name);
      try {
        const r = await api('/api/assets/upload', { raw: f, headers: { 'X-Filename': encodeURIComponent(f.name), 'X-Meta': encodeURIComponent(JSON.stringify({})) } });
        toast(r.duplicate ? `“${f.name}” is a duplicate of “${r.asset.title}” — skipped` : `Imported ${f.name}`, r.duplicate ? 'info' : 'success');
      } catch (e: any) { toast(`${f.name}: ${e.message}`, 'error'); }
    }
    setUploading(null); q.reload();
  };

  return (
    <Page title="Asset Library" subtitle="Owned and licensed media, deduplicated by content hash, with a rights ledger and usage history."
      actions={<><input ref={input} type="file" multiple accept="video/*,image/*,audio/*" className="hidden" onChange={e => upload(e.target.files)} /><Button variant="primary" icon={uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />} disabled={!!uploading} onClick={() => input.current?.click()}>{uploading ? `Importing ${uploading}` : 'Import media'}</Button></>}>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'library', label: 'Library', count: q.data?.length }, { id: 'ledger', label: 'Rights ledger' }, { id: 'music', label: 'Find audio' }]} />
      {tab === 'music' ? <MusicFinder onImported={q.reload} /> : tab === 'library' ? (
        <div className="grid grid-cols-[1fr_320px] gap-4 items-start">
          <div className="space-y-3" onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files); }}>
            <div className="card p-3 flex gap-2">
              <div className="relative flex-1"><Search className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-2.5" /><input className="input pl-9" placeholder="Search by title, tag or source" value={term} onChange={e => setTerm(e.target.value)} aria-label="Search assets" /></div>
              <Segmented value={type} onChange={setType} options={[{ id: 'all', label: 'All' }, { id: 'video', label: 'Video' }, { id: 'image', label: 'Images' }, { id: 'audio', label: 'Audio' }]} />
            </div>
            <div className={cn('rounded-xl transition-colors', drag && 'ring-2 ring-gold/50 bg-gold/[.03]')}>
              <Async q={q} rows={4} empty={() => !list.length && <Card><Empty icon={<Upload className="w-4 h-4" />} title={q.data?.length ? 'No assets match' : 'Drop footage here'} action={!q.data?.length && <Button onClick={() => input.current?.click()}>Choose files</Button>}>Imported clips and stills are matched to scenes by title and tags. Tag them with the subject (e.g. “patek philippe 5270”). Music tagged here can be ducked under narration in the Video Editor.</Empty></Card>}>
                {() => <div className="grid grid-cols-4 gap-3">{list.map(a => {
                  const Icon = TYPE_ICON[a.type] || Film; const R = RIGHTS[a.rights || 'unverified'] || RIGHTS.unverified;
                  return (
                    <button key={a.id} onClick={() => setSel(a.id)} className={cn('card card-hover p-2 text-left', sel === a.id && 'border-gold/50')}>
                      <Thumb src={a.type === 'image' ? a.file : a.thumbnail}>{a.type === 'audio' && <div className="absolute inset-0 grid place-items-center"><Music className="w-6 h-6 text-gold/60" /></div>}
                        {a.duration && <span className="absolute bottom-1 right-1 text-[10px] bg-black/75 px-1 rounded tabular">{fmt.dur(a.duration)}</span>}</Thumb>
                      <div className="text-[12px] mt-2 truncate">{a.title}</div>
                      <div className="flex items-center gap-1 mt-1"><Badge tone="silver"><Icon className="w-3 h-3" />{a.source}</Badge><Badge tone={R.tone}><R.icon className="w-3 h-3" />{a.rights || 'unverified'}</Badge>{a.usage?.length > 0 && <Badge tone="gold">used ×{a.usage.length}</Badge>}</div>
                    </button>);
                })}</div>}
              </Async>
            </div>
          </div>
          <Card title={selected ? 'Asset details' : 'Details'} className="sticky top-0">
            {selected ? <AssetDetail key={selected.id} a={selected} titleOf={titleOf} onDone={() => q.reload()} onDelete={() => { setSel(null); q.reload(); }} /> : <div className="text-ink-3 text-[12.5px] py-6 text-center">Select an asset to edit its tags, license and rights.</div>}
          </Card>
        </div>
      ) : (
        <Card pad={false}>
          <Async q={q} empty={d => !d.length && <Empty title="Ledger is empty">Every asset used in a render is recorded here with its license and attribution.</Empty>}>
            {d => <table className="w-full text-[12.5px]">
              <thead><tr className="text-left text-ink-3 border-b border-line"><th className="font-medium px-4 py-2">Asset</th><th className="font-medium">Source</th><th className="font-medium">License</th><th className="font-medium">Attribution</th><th className="font-medium">Rights</th><th className="font-medium">Used in</th><th className="font-medium pr-4">Hash</th></tr></thead>
              <tbody>{d.map(a => (
                <tr key={a.id} className="border-b border-line last:border-0 hover:bg-surface-2/50">
                  <td className="px-4 py-2"><div className="flex items-center gap-2"><Thumb src={a.type === 'image' ? a.file : a.thumbnail} className="w-12" /><span className="truncate max-w-[220px]">{a.title}</span></div></td>
                  <td>{a.sourceUrl ? <a className="text-ink-2 hover:text-gold flex items-center gap-1" href={a.sourceUrl} target="_blank" rel="noreferrer">{a.source}<ExternalLink className="w-3 h-3" /></a> : a.source}</td>
                  <td className="text-ink-2">{a.license || '—'}</td><td className="text-ink-2 truncate max-w-[180px]">{a.attribution || '—'}</td>
                  <td><Badge tone={(RIGHTS[a.rights] || RIGHTS.unverified).tone}>{a.rights || 'unverified'}</Badge></td>
                  <td className="text-ink-2">{a.usage?.length ? a.usage.map((u: string) => <Link key={u} href={`/story?story=${u}`} className="block truncate max-w-[200px] hover:text-gold">{titleOf(u)}</Link>) : <span className="text-ink-3">—</span>}</td>
                  <td className="pr-4 font-mono text-[11px] text-ink-3">{a.hash}</td>
                </tr>))}</tbody>
            </table>}
          </Async>
        </Card>
      )}
    </Page>
  );
}

function AssetDetail({ a, titleOf, onDone, onDelete }: { a: any; titleOf: (id: string) => string; onDone: () => void; onDelete: () => void }) {
  const [f, setF] = useState({ title: a.title, tags: a.tags || [], license: a.license || '', attribution: a.attribution || '', rights: a.rights || 'unverified' });
  const dirty = JSON.stringify(f) !== JSON.stringify({ title: a.title, tags: a.tags || [], license: a.license || '', attribution: a.attribution || '', rights: a.rights || 'unverified' });
  return (
    <div className="space-y-3">
      {a.type === 'video' ? <video src={media(a.file)} controls className="w-full rounded-lg bg-black aspect-video" /> : a.type === 'audio' ? <audio src={media(a.file)} controls className="w-full" /> : <Thumb src={a.file} />}
      <div className="text-[11.5px] text-ink-3 tabular">{a.width ? `${a.width}×${a.height} · ` : ''}{a.duration ? `${fmt.dur(a.duration)} · ` : ''}{fmt.bytes(a.size)} · added {fmt.ago(a.createdAt)}</div>
      <Field label="Title"><input className="input" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
      <Field label="Tags" hint="Used to match footage to script scenes"><ChipEditor values={f.tags} onChange={tags => setF({ ...f, tags })} placeholder="Add tag" /></Field>
      <div className="grid grid-cols-2 gap-2"><Field label="License"><input className="input" value={f.license} onChange={e => setF({ ...f, license: e.target.value })} /></Field><Field label="Attribution"><input className="input" value={f.attribution} onChange={e => setF({ ...f, attribution: e.target.value })} /></Field></div>
      <Field label="Rights status"><Segmented value={f.rights} onChange={rights => setF({ ...f, rights })} options={[{ id: 'cleared', label: 'Cleared' }, { id: 'unverified', label: 'Unverified' }, { id: 'blocked', label: 'Blocked' }]} /></Field>
      {a.acquisition && <div className="text-[11px] text-ink-3 space-y-0.5"><div className="label mb-1">Acquisition</div><div>{a.acquisition.method} · retrieved {fmt.ago(a.acquisition.retrievedAt)}</div>{a.acquisition.terms?.map((t: string) => <div key={t}>• {t}</div>)}</div>}
      <div><div className="label mb-1">Usage history</div>{a.usage?.length ? a.usage.map((u: string) => <Link key={u} href={`/story?story=${u}`} className="block text-[12px] text-ink-2 hover:text-gold truncate">{titleOf(u)}</Link>) : <div className="text-[12px] text-ink-3">Not used yet</div>}</div>
      <div className="flex gap-2 pt-2 border-t border-line">
        <ActionButton size="sm" variant="danger" icon={<Trash2 className="w-3 h-3" />} action={() => api(`/api/assets/${a.id}`, { method: 'DELETE' })} success="Removed from library" onDone={onDelete}>Remove</ActionButton>
        <div className="flex-1" />
        <ActionButton size="sm" variant="primary" disabled={!dirty} action={() => api(`/api/assets/${a.id}`, { method: 'PATCH', body: f })} success="Asset updated" onDone={onDone}>Save</ActionButton>
      </div>
    </div>
  );
}

function MusicFinder({ onImported }: { onImported: () => void }) {
  const [kind, setKind] = useState<'music' | 'sfx'>('music');
  const [q, setQ] = useState('cinematic ambient music');
  const [term, setTerm] = useState(q);
  const [category, setCategory] = useState('engine');
  const res = useApi<any[]>(`/api/music/search?q=${encodeURIComponent(term)}&kind=${kind}`);
  const switchKind = (k: 'music' | 'sfx') => { setKind(k); const d = k === 'music' ? 'cinematic ambient music' : 'engine'; setQ(d); setTerm(d); };
  return (
    <Card title="Licensed audio from Wikimedia Commons" subtitle="Audio is synced to picture, so only CC0, public-domain and CC BY tracks are accepted (ShareAlike would bind the whole video). The license is re-verified on Commons before download; attribution goes into the description automatically; duplicates are never downloaded twice.">
      <div className="flex gap-2 mb-3 flex-wrap">
        <Segmented value={kind} onChange={switchKind} options={[{ id: 'music', label: 'Music beds' }, { id: 'sfx', label: 'Sound effects' }]} />
        <form className="flex gap-2 flex-1 min-w-64" onSubmit={e => { e.preventDefault(); setTerm(q); }}><input className="input flex-1" value={q} onChange={e => setQ(e.target.value)} aria-label="Search audio" /><Button type="submit">Search</Button></form>
        {kind === 'sfx' && <select className="input w-40" value={category} onChange={e => setCategory(e.target.value)} aria-label="Effect category">{['engine', 'ambience', 'mechanical', 'whoosh', 'impact', 'riser', 'shimmer'].map(c => <option key={c}>{c}</option>)}</select>}
      </div>
      <Async q={res} rows={4} empty={d => !d.length && <Empty title="Nothing found">{kind === 'music' ? 'Try “cinematic”, “ambient”, “piano” or “orchestral”.' : 'Try “engine”, “V12”, “city ambience”, “clock ticking”.'}</Empty>}>
        {d => <div className="space-y-1">{d.map((t: any) => (
          <div key={t.id} className="grid grid-cols-[1fr_auto] gap-3 items-center py-2 border-b border-line last:border-0">
            <div className="min-w-0"><div className="text-[12.5px] truncate">{t.title}</div><div className="text-[11px] text-ink-3 truncate">{t.author} · {t.license} · {fmt.dur(t.duration)} · {fmt.bytes(t.bytes)}</div><audio src={t.downloadUrl} controls preload="none" className="h-7 mt-1 w-full max-w-md" /></div>
            {t.imported ? <Badge tone="ok">In library</Badge> : t.rights === 'cleared' ? <ActionButton size="sm" variant="primary" action={() => api('/api/music/import', { body: { file: t.file, kind, category } })} success={kind === 'sfx' ? `Imported as a ${category} effect` : 'Imported to the library (tagged music)'} onDone={onImported}>Import</ActionButton> : <span title={/sa/i.test(t.license) ? 'ShareAlike would apply to the whole video' : 'Not cleared'}><Badge tone="bad">{t.license}{/sa/i.test(t.license) ? ' · ShareAlike' : ''}</Badge></span>}
          </div>))}</div>}
      </Async>
    </Card>
  );
}
