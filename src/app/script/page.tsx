'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Save, Sparkles, RotateCcw, Plus, Trash2, ArrowUp, ArrowDown, Check } from 'lucide-react';
import { api, useStoryParam, fmt } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Notice, Progress, Tabs, Field, Modal, useToast } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl, NoStory, currentScript } from '@/components/story';
import { cn } from '@/lib/utils';

type Script = { title: string; hook: string; hooks?: string[]; sections: { heading: string; narration: string; visual: string; query: string }[]; ending: string; thumbText?: string };

export default function ScriptStudio() {
  const [id, setId] = useStoryParam('script');
  const q = useStory(id);
  return (
    <Page title="Script Studio" subtitle="Write, compare and version scripts against verified research." wide>
      <div className="flex gap-4 items-start">
        <StoryRail selected={id} onSelect={setId} note={s => s.stage === 'script' && s.status === 'in_production' ? <Badge tone="warn">needs script</Badge> : null} />
        {!id ? <NoStory what="edit its script" /> : <div className="flex-1 min-w-0"><Async q={q} rows={8}>{s => <Editor key={`${s.id}-${s.scriptVersion}`} story={s} reload={q.reload} />}</Async></div>}
      </div>
    </Page>
  );
}

function Editor({ story, reload }: { story: any; reload: () => void }) {
  const cur = currentScript(story);
  const [tab, setTab] = useState<'editor' | 'hooks' | 'versions' | 'evidence'>('editor');
  const [draft, setDraft] = useState<Script | null>(cur ? structuredClone(cur) : null);
  const [analysis, setAnalysis] = useState<any>(cur?.analysis);
  const [regen, setRegen] = useState(false);
  const toast = useToast();
  const dirty = !!cur && JSON.stringify(pick(draft)) !== JSON.stringify(pick(cur));
  const timer = useRef<any>(null);
  useEffect(() => {
    if (!draft || !dirty) { setAnalysis(cur?.analysis); return; }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => api(`/api/stories/${story.id}/script/analyze`, { body: draft }).then(setAnalysis).catch(() => {}), 500);
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.metaKey && e.key === 's') { e.preventDefault(); if (dirty) save(); } };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  });

  const save = async (patch?: Partial<Script>) => {
    try { await api(`/api/stories/${story.id}/script`, { body: pick({ ...draft!, ...patch }) }); toast('Saved as a new version — narration and render will be regenerated', 'success'); reload(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const setSec = (i: number, k: string, v: string) => setDraft(d => ({ ...d!, sections: d!.sections.map((s, j) => j === i ? { ...s, [k]: v } : s) }));
  const move = (i: number, dir: number) => setDraft(d => { const a = [...d!.sections]; const [x] = a.splice(i, 1); a.splice(i + dir, 0, x); return { ...d!, sections: a }; });

  if (!cur || !draft) return (
    <Card><Empty icon={<Sparkles className="w-4 h-4" />} title="No script yet">{story.research ? 'Generate a script from the verified research claims.' : 'Research must finish first.'}</Empty>
      <div className="max-w-xs mx-auto pb-4"><StageControl story={story} stage="script" reload={reload} requires={!story.research ? 'Run research first' : undefined} /></div></Card>
  );

  return (
    <div className="grid grid-cols-[1fr_320px] gap-4 items-start">
      <Card pad={false}>
        <div className="flex items-center justify-between px-4 pt-3">
          <input value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} className="font-display text-[22px] bg-transparent outline-none flex-1 min-w-0 focus:text-gold-2" aria-label="Script title" />
          <div className="flex items-center gap-1.5 shrink-0"><Badge tone="gold">v{story.scriptVersion}</Badge><Badge tone={cur.author === 'ai' ? 'info' : 'rose'}>{cur.author === 'ai' ? 'AI draft' : 'Edited'}</Badge></div>
        </div>
        <div className="px-4 pt-1"><Tabs value={tab} onChange={setTab} tabs={[{ id: 'editor', label: 'Editor' }, { id: 'hooks', label: 'Hook comparison' }, { id: 'versions', label: 'Versions', count: story.scripts.length }, { id: 'evidence', label: 'Evidence review' }]} /></div>
        <div className="px-4 pb-4">
          {tab === 'editor' && <div className="space-y-4">
            <Field label="Opening hook (first 3–5 seconds)"><textarea className="input min-h-14 text-[14px] leading-relaxed" value={draft.hook} onChange={e => setDraft({ ...draft, hook: e.target.value })} /></Field>
            <div className="label">Story structure</div>
            {draft.sections.map((sec, i) => (
              <div key={i} className="inset p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="w-6 h-6 rounded-full bg-gold/15 text-gold grid place-items-center text-[11px] font-semibold shrink-0">{i + 1}</span>
                  <input className="input h-7.5 font-medium" value={sec.heading} onChange={e => setSec(i, 'heading', e.target.value)} aria-label={`Section ${i + 1} heading`} />
                  <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="w-3.5 h-3.5" /></Button>
                  <Button size="sm" variant="ghost" disabled={i === draft.sections.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="w-3.5 h-3.5" /></Button>
                  <Button size="sm" variant="ghost" disabled={draft.sections.length <= 1} onClick={() => setDraft({ ...draft, sections: draft.sections.filter((_, j) => j !== i) })} aria-label="Delete section"><Trash2 className="w-3.5 h-3.5" /></Button>
                </div>
                <textarea className="input min-h-16 leading-relaxed" value={sec.narration} onChange={e => setSec(i, 'narration', e.target.value)} aria-label="Narration" />
                <div className="grid grid-cols-2 gap-2">
                  <input className="input h-7.5 text-[12px]" value={sec.visual} onChange={e => setSec(i, 'visual', e.target.value)} placeholder="On-screen visual" aria-label="Visual" />
                  <input className="input h-7.5 text-[12px]" value={sec.query} onChange={e => setSec(i, 'query', e.target.value)} placeholder="Footage search query" aria-label="Footage query" />
                </div>
              </div>))}
            <Button size="sm" icon={<Plus className="w-3 h-3" />} onClick={() => setDraft({ ...draft, sections: [...draft.sections, { heading: 'New section', narration: '', visual: '', query: '' }] })}>Add section</Button>
            <Field label="Ending"><textarea className="input min-h-14" value={draft.ending} onChange={e => setDraft({ ...draft, ending: e.target.value })} /></Field>
            <Field label="Thumbnail text (≤ 4 words)"><input className="input w-72" value={draft.thumbText || ''} onChange={e => setDraft({ ...draft, thumbText: e.target.value })} /></Field>
          </div>}
          {tab === 'hooks' && <div className="space-y-2">
            {[draft.hook, ...(cur.hooks || [])].filter((h, i, a) => h && a.indexOf(h) === i).map((h, i) => {
              const words = h.split(/\s+/).length, question = /\?/.test(h), direct = /\b(you|your)\b/i.test(h);
              return (
                <div key={i} className={cn('rounded-lg border p-3 flex gap-3 items-start', i === 0 ? 'border-gold/40 bg-gold/[.05]' : 'border-line')}>
                  <div className="flex-1"><div className="text-[13.5px] leading-relaxed">{h}</div>
                    <div className="flex gap-1.5 mt-2"><Badge tone={words <= 20 ? 'ok' : 'warn'}>{words} words · ~{Math.round(words / 2.6)}s</Badge><Badge tone={question ? 'ok' : 'muted'}>{question ? 'Question' : 'Statement'}</Badge><Badge tone={direct ? 'ok' : 'muted'}>{direct ? 'Direct address' : 'No direct address'}</Badge></div>
                  </div>
                  {i === 0 ? <Badge tone="gold"><Check className="w-3 h-3" />Current</Badge> : <Button size="sm" onClick={() => setDraft({ ...draft, hook: h })}>Use this hook</Button>}
                </div>);
            })}
            <p className="text-[11.5px] text-ink-3 pt-2">Performance by hook style is tracked in Analytics once videos are published and synced.</p>
          </div>}
          {tab === 'versions' && <Versions story={story} reload={reload} />}
          {tab === 'evidence' && <Evidence story={story} analysis={analysis} />}
        </div>
        <div className="flex items-center gap-2 px-4 py-3 border-t border-line">
          <span className="text-[11.5px] text-ink-3">Version {story.scriptVersion} · saved {fmt.ago(cur.at)}{dirty && <span className="text-warn"> · unsaved changes (⌘S)</span>}</span>
          <div className="flex-1" />
          <Button variant="ghost" disabled={!dirty} onClick={() => setDraft(structuredClone(cur))}>Discard</Button>
          <Button icon={<Sparkles className="w-3.5 h-3.5 text-gold" />} onClick={() => setRegen(true)} disabled={!!story.publication?.videoId}>Regenerate with notes</Button>
          <Button variant="primary" icon={<Save className="w-3.5 h-3.5" />} disabled={!dirty || !!story.publication?.videoId} onClick={() => save()}>Save version</Button>
        </div>
      </Card>
      <div className="space-y-4 sticky top-0">
        <Analysis a={analysis} />
        <Card title="Storyboard">
          <div className="space-y-2">{draft.sections.map((s, i) => (
            <div key={i} className="flex gap-2.5 text-[12px]"><div className="w-14 h-20 rounded-md brand-gradient border border-line-2 grid place-items-center text-gold/60 font-display shrink-0">{i + 1}</div><div className="min-w-0"><div className="text-ink truncate">{s.heading}</div><div className="text-ink-3 line-clamp-3 mt-0.5">{s.visual || 'No visual noted'}</div></div></div>))}
          </div>
        </Card>
        <Card title="Pipeline"><StageControl story={story} stage="voice" reload={reload} requires={dirty ? 'Save your edits before narrating' : undefined} label={story.narrations?.length ? 'Re-narrate this version' : 'Narrate this version'} /></Card>
      </div>
      <RegenModal open={regen} onClose={() => setRegen(false)} story={story} onDone={() => { setRegen(false); reload(); }} />
    </div>
  );
}

const pick = (s: any) => s && ({ title: s.title, hook: s.hook, hooks: s.hooks, sections: s.sections, ending: s.ending, thumbText: s.thumbText });

function Analysis({ a }: { a: any }) {
  if (!a) return null;
  return (
    <Card title="Script analysis" actions={<span className={cn('text-[18px] font-semibold tabular', a.score >= 80 ? 'text-ok' : a.score >= 60 ? 'text-warn' : 'text-bad')}>{a.score}</span>}>
      <div className="grid grid-cols-3 gap-2 mb-3">
        <div className="inset px-2.5 py-2"><div className="text-[10.5px] text-ink-3">Runtime</div><div className={cn('tabular font-semibold', a.runtimeSec > 60 ? 'text-bad' : 'text-ink')}>{fmt.dur(a.runtimeSec)}</div></div>
        <div className="inset px-2.5 py-2"><div className="text-[10.5px] text-ink-3">Words</div><div className="tabular font-semibold">{a.words}</div></div>
        <div className="inset px-2.5 py-2"><div className="text-[10.5px] text-ink-3">Hook</div><div className="tabular font-semibold">{a.hookWords}w</div></div>
      </div>
      <Progress value={Math.min(100, (a.runtimeSec / 60) * 100)} tone={a.runtimeSec > 60 ? 'bad' : 'gold'} />
      <div className="text-[11px] text-ink-3 mt-1 mb-3">of 60s Shorts limit at 160 wpm</div>
      {a.issues.length ? <ul className="space-y-1.5">{a.issues.map((x: string, i: number) => <li key={i} className="flex gap-2 text-[12px] text-ink-2"><span className={cn('w-1.5 h-1.5 rounded-full mt-1.5 shrink-0', /Banned|not found|exceeds/.test(x) ? 'bg-bad' : 'bg-warn')} />{x}</li>)}</ul> : <Notice tone="ok">No structural issues found.</Notice>}
    </Card>
  );
}

function Versions({ story, reload }: { story: any; reload: () => void }) {
  const [a, setA] = useState(Math.max(1, story.scriptVersion - 1));
  const [b, setB] = useState(story.scriptVersion);
  const va = story.scripts.find((s: any) => s.version === a), vb = story.scripts.find((s: any) => s.version === b);
  const diff = useMemo(() => va && vb ? sentenceDiff(full(va), full(vb)) : [], [va, vb]);
  return (
    <div className="space-y-3">
      <table className="w-full text-[12px]"><thead><tr className="text-ink-3 text-left border-b border-line"><th className="py-1.5 font-medium">Version</th><th className="font-medium">Author</th><th className="font-medium">Words</th><th className="font-medium">Runtime</th><th className="font-medium">Score</th><th className="font-medium">Saved</th><th /></tr></thead>
        <tbody>{story.scripts.slice().reverse().map((v: any) => (
          <tr key={v.version} className="border-b border-line"><td className="py-1.5">v{v.version} {v.version === story.scriptVersion && <Badge tone="gold">current</Badge>}</td><td>{v.author}</td><td className="tabular">{v.analysis.words}</td><td className="tabular">{fmt.dur(v.analysis.runtimeSec)}</td><td className="tabular">{v.analysis.score}</td><td className="text-ink-3">{fmt.ago(v.at)}</td>
            <td className="text-right">{v.version !== story.scriptVersion && <ActionButton size="sm" variant="ghost" icon={<RotateCcw className="w-3 h-3" />} action={() => api(`/api/stories/${story.id}/script/restore`, { body: { version: v.version } })} success={`Restored v${v.version}`} onDone={reload}>Restore</ActionButton>}</td></tr>))}</tbody></table>
      {story.scripts.length > 1 && <>
        <div className="flex items-center gap-2 text-[12px]"><span className="text-ink-3">Compare</span>
          <select className="input w-24 h-7" value={a} onChange={e => setA(+e.target.value)}>{story.scripts.map((s: any) => <option key={s.version} value={s.version}>v{s.version}</option>)}</select><span className="text-ink-3">→</span>
          <select className="input w-24 h-7" value={b} onChange={e => setB(+e.target.value)}>{story.scripts.map((s: any) => <option key={s.version} value={s.version}>v{s.version}</option>)}</select></div>
        <div className="inset p-3 text-[12.5px] leading-relaxed space-y-1">{diff.map((d, i) => <div key={i} className={cn(d.t === '+' && 'text-ok bg-ok/5 px-1 rounded', d.t === '-' && 'text-bad/80 line-through bg-bad/5 px-1 rounded', d.t === '=' && 'text-ink-3')}>{d.t !== '=' && <span className="font-mono mr-1">{d.t}</span>}{d.s}</div>)}</div>
      </>}
    </div>
  );
}
const full = (s: any) => [s.title, s.hook, ...s.sections.flatMap((x: any) => [x.heading, x.narration]), s.ending].join('\n').split(/(?<=[.!?])\s+|\n/).filter(Boolean);
function sentenceDiff(a: string[], b: string[]) {
  const m = a.length, n = b.length, dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { t: '+' | '-' | '='; s: string }[] = []; let i = 0, j = 0;
  while (i < m && j < n) { if (a[i] === b[j]) { out.push({ t: '=', s: a[i] }); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: '-', s: a[i++] }); else out.push({ t: '+', s: b[j++] }); }
  while (i < m) out.push({ t: '-', s: a[i++] }); while (j < n) out.push({ t: '+', s: b[j++] });
  return out;
}

function Evidence({ story, analysis }: { story: any; analysis: any }) {
  const verified = (story.research?.claims || []).filter((c: any) => ['auto', 'approved', 'corrected'].includes(c.review));
  return (
    <div className="space-y-4">
      {analysis?.unsupportedNumbers?.length ? <Notice tone="bad">Figures not found in verified research: <b>{analysis.unsupportedNumbers.join(', ')}</b>. QC will fail factual consistency until they are removed or the supporting claim is verified in Research.</Notice> : <Notice tone="ok">Every figure in the script traces to a verified claim.</Notice>}
      <div><div className="label mb-2">Verified claims available to the writer ({verified.length})</div>
        <ul className="space-y-1.5">{verified.map((c: any) => <li key={c.id} className="flex gap-2 text-[12.5px]"><Check className="w-3.5 h-3.5 text-ok mt-0.5 shrink-0" /><span className="text-ink-2">{c.correction || c.text}</span></li>)}</ul></div>
    </div>
  );
}

function RegenModal({ open, onClose, story, onDone }: any) {
  const [notes, setNotes] = useState('');
  const toast = useToast();
  return (
    <Modal open={open} onClose={onClose} title="Regenerate script" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
      <ActionButton variant="primary" action={() => api(`/api/stories/${story.id}/action`, { body: { action: 'rerun', stage: 'script', feedback: notes || undefined } })} success="Regeneration queued" onDone={onDone}>Regenerate</ActionButton></>}>
      <Field label="Notes for the writer (optional)" hint="Saved on the current version and included in the prompt. The new draft becomes a new version; older versions stay restorable."><textarea autoFocus className="input min-h-24" value={notes} onChange={e => setNotes(e.target.value)} placeholder="e.g. Lead with the auction record. Cut the brand history." /></Field>
    </Modal>
  );
}
