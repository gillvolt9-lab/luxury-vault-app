'use client';
import { useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, BadgeCheck, ChevronDown, ThumbsUp, MessageSquare } from 'lucide-react';
import { api, useStoryParam, fmt, media } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Notice, statusTone, Modal, Field, StatusBadge } from '@/components/ui';
import StoryRail from '@/components/StoryRail';
import { useStory, StageControl, NoStory } from '@/components/story';
import { cn } from '@/lib/utils';

const ICON = { pass: <CheckCircle2 className="w-4 h-4 text-ok" />, warn: <AlertTriangle className="w-4 h-4 text-warn" />, fail: <XCircle className="w-4 h-4 text-bad" />, skipped: <span className="w-4 h-4 grid place-items-center text-ink-3 text-[11px]">–</span> } as Record<string, any>;

export default function QCPage() {
  const [id, setId] = useStoryParam('qc');
  const q = useStory(id);
  return (
    <Page title="Quality Control" subtitle="Evidence-backed checks on the actual rendered file. Nothing publishes without a passing report." wide>
      <div className="flex gap-4 items-start">
        <StoryRail selected={id} onSelect={setId} title="Review queue" note={s => s.qc ? <Badge tone={statusTone(s.qc.verdict)}>{s.qc.score}</Badge> : null} />
        {!id ? <NoStory what="review its quality report" /> : <div className="flex-1 min-w-0"><Async q={q} rows={8}>{s => <Report story={s} reload={q.reload} />}</Async></div>}
      </div>
    </Page>
  );
}

function Report({ story, reload }: { story: any; reload: () => void }) {
  const rep = story.qc?.[0], r = story.renders?.[0];
  const [open, setOpen] = useState<string | null>(null);
  const [changes, setChanges] = useState(false);
  const history = [...(story.qc || []), ...(story.qcHistory || []).slice().reverse()];
  const cats = rep ? [...new Set(rep.checks.map((c: any) => c.category))] as string[] : [];
  return (
    <div className="grid grid-cols-[340px_1fr] gap-4 items-start">
      <div className="space-y-4 sticky top-0">
        <Card pad={false}>
          <div className="bg-black rounded-t-xl grid place-items-center aspect-[9/14]">{r ? <video src={media(r.file)} controls className="h-full w-full object-contain" /> : <span className="text-ink-3">No render</span>}</div>
          <div className="p-3 text-[12px] text-ink-3">{r ? `Render v${r.version} · ${r.width}×${r.height} · ${fmt.dur(r.duration)} · captions ${r.captionMode}` : 'Render required before QC'}</div>
        </Card>
        <Card title="Decision">
          <div className="space-y-3">
            <div className="flex items-center justify-between"><span className="text-ink-3 text-[12px]">Status</span><StatusBadge status={story.status} /></div>
            {story.status === 'awaiting_approval' && rep?.verdict.startsWith('PASS') && <>
              <ActionButton variant="primary" className="w-full" icon={<ThumbsUp className="w-3.5 h-3.5" />} action={() => api(`/api/stories/${story.id}/action`, { body: { action: 'approve', renderVersion: story.renders?.[0]?.version } })} success={`Approved render v${story.renders?.[0]?.version} — publishing follows your publishing settings (dry run stays dry run)`} onDone={reload}>Approve for publishing</ActionButton>
              <Button className="w-full" icon={<MessageSquare className="w-3.5 h-3.5" />} onClick={() => setChanges(true)}>Request changes</Button>
            </>}
            {story.status === 'approved' && <Notice tone="ok">Approved by {story.approval?.by} {fmt.ago(story.approval?.at)}.</Notice>}
            {story.status === 'blocked' && <><Notice tone="bad">{story.blockedReason}</Notice><ActionButton className="w-full" action={() => api(`/api/stories/${story.id}/action`, { body: { action: 'unblock' } })} success="Unblocked — QC and render will re-run" onDone={reload}>Fix applied — retry</ActionButton></>}
            {story.status === 'published' && <Notice tone="ok">Published.</Notice>}
            <StageControl story={story} stage="qc" reload={reload} requires={!r ? 'Render required' : undefined} label="Re-run QC" />
          </div>
        </Card>
      </div>
      <div className="space-y-4">
        {!rep ? <Card><Empty icon={<BadgeCheck className="w-4 h-4" />} title="No QC report yet">QC scans the rendered file for black and frozen frames, silence, loudness and clipping, then compares captions, script, research and footage rights.</Empty></Card> : <>
          <Card>
            <div className="flex items-center gap-6">
              <div className={cn('w-20 h-20 rounded-full border-4 grid place-items-center', rep.verdict.startsWith('PASS') ? 'border-ok/60' : rep.verdict === 'BLOCKED' ? 'border-bad/60' : 'border-warn/60')}><span className="text-[24px] font-semibold tabular">{rep.score}</span></div>
              <div className="flex-1">
                <Badge tone={statusTone(rep.verdict)} className="text-[12px] h-6 px-2">{rep.verdict.replace('_', ' ')}</Badge>
                <div className="text-ink-2 mt-2">{rep.checks.filter((c: any) => c.status === 'pass').length} passed · {rep.checks.filter((c: any) => c.status === 'warn').length} warnings · {rep.checks.filter((c: any) => c.status === 'fail').length} failed</div>
                {rep.reviewReason && <div className="text-bad mt-1 text-[12px]">Needs human review: {rep.reviewReason}</div>}
                {(rep.reviews || []).map((v: any) => <div key={v.provider} className="mt-1 text-[11.5px]"><span className="font-medium">{v.provider}</span> <span className="text-ink-3">{v.model} · {v.input}</span> — {v.status === 'ok' ? `${v.verdict}${v.findings?.length ? `: ${v.findings.map((f: any) => `[${f.severity}] ${f.detail}`).join(' · ')}` : ''}` : <span className="text-warn">{v.status}: {v.error}</span>}</div>)}
                <div className="text-[11.5px] text-ink-3 mt-1">Render v{rep.renderVersion} · checked {fmt.ago(rep.at)}</div>
              </div>
            </div>
          </Card>
          {cats.map(cat => (
            <Card key={cat} title={cat} pad={false}>
              {rep.checks.filter((c: any) => c.category === cat).map((c: any) => {
                const k = `${cat}-${c.label}`; const hasEv = !!c.evidence && (Array.isArray(c.evidence) ? c.evidence.length > 0 : true);
                return (
                  <div key={k} className="border-t border-line first:border-0">
                    <button disabled={!hasEv} onClick={() => setOpen(open === k ? null : k)} className="w-full flex items-start gap-3 px-4 py-2.5 text-left disabled:cursor-default">
                      <span className="mt-0.5">{ICON[c.status]}</span>
                      <div className="flex-1 min-w-0"><div className="text-[12.5px]">{c.label}</div><div className="text-[12px] text-ink-3 mt-0.5">{c.finding}</div></div>
                      {hasEv && <ChevronDown className={cn('w-4 h-4 text-ink-3 transition-transform', open === k && 'rotate-180')} />}
                    </button>
                    {open === k && <pre className="mx-4 mb-3 p-3 rounded-lg bg-black/40 border border-line text-[11px] text-ink-2 overflow-auto max-h-60 font-mono">{JSON.stringify(c.evidence, null, 2)}</pre>}
                  </div>);
              })}
            </Card>))}
        </>}
        {history.length > 1 && <Card title="QC history">
          <table className="w-full text-[12px]"><tbody>{history.map((h: any, i: number) => <tr key={i} className="border-b border-line last:border-0"><td className="py-1.5 text-ink-3">{fmt.dt(h.at)}</td><td>Render v{h.renderVersion}</td><td><Badge tone={statusTone(h.verdict)}>{h.verdict}</Badge></td><td className="tabular text-right">{h.score}</td></tr>)}</tbody></table>
        </Card>}
      </div>
      <ChangesModal open={changes} onClose={() => setChanges(false)} story={story} onDone={() => { setChanges(false); reload(); }} />
    </div>
  );
}

function ChangesModal({ open, onClose, story, onDone }: any) {
  const [fb, setFb] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Request changes" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><ActionButton variant="primary" disabled={!fb.trim()} action={() => api(`/api/stories/${story.id}/action`, { body: { action: 'request_changes', feedback: fb } })} success="Sent back — the script will be rewritten with your notes" onDone={onDone}>Send back to script</ActionButton></>}>
      <Field label="What should change?" hint="The script is regenerated with these notes, then narration, render and QC run again."><textarea autoFocus className="input min-h-28" value={fb} onChange={e => setFb(e.target.value)} /></Field>
    </Modal>
  );
}
