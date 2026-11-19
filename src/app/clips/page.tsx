'use client';
import { useState } from 'react';
import { api, useApi, fmt } from '@/lib/api';
import { Page, Card, Badge, Button, Field, Async, Empty, Notice, useToast } from '@/components/ui';

const TONE: Record<string, any> = { proposed: 'warn', approved: 'ok', rejected: 'muted' };

/** Turn an authorized long video into scored vertical clips; every clip is reviewed before use. */
export default function ClipsPage() {
  const runs = useApi<any[]>('/api/clips', 5000);
  const assets = useApi<any[]>('/api/assets');
  const toast = useToast();
  const [assetId, setAssetId] = useState('');
  const [attest, setAttest] = useState(false);
  const videos = (assets.data || []).filter(a => a.type === 'video' && a.rights !== 'blocked');
  const chosen = videos.find(v => v.id === assetId);
  const start = async () => { try { await api('/api/clips', { body: { assetId, attest } }); toast('Analyzing — clips appear below as they are cut', 'success'); runs.reload(); } catch (e: any) { toast(e.message, 'error'); } };
  const review = async (run: string, clip: string, action: string) => { try { await api(`/api/clips/${run}/${clip}`, { body: { action } }); runs.reload(); } catch (e: any) { toast(e.message, 'error'); } };
  return (
    <Page title="Clipping Studio" subtitle="Find the strongest moments in a long video you own and cut vertical 9:16 clips. Weak moments are rejected by the quality gate; you approve every clip.">
      <Card title="New clipping run">
        <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
          <Field label="Source video (asset library)" hint="Upload long videos in the Asset Library first">
            <select className="input" value={assetId} onChange={e => setAssetId(e.target.value)}><option value="">Choose a video…</option>{videos.map(v => <option key={v.id} value={v.id}>{v.title}{v.rights === 'cleared' ? ' · rights cleared' : ''}</option>)}</select>
          </Field>
          <Button variant="primary" disabled={!assetId || (chosen?.rights !== 'cleared' && !attest)} onClick={start}>Find clips</Button>
        </div>
        {chosen && chosen.rights !== 'cleared' && <label className="flex items-center gap-2 mt-3 text-[12.5px]"><input type="checkbox" className="accent-[#d4b062]" checked={attest} onChange={e => setAttest(e.target.checked)} />I own this video or have permission to clip and publish it</label>}
        <div className="mt-3"><Notice tone="info">Moments come from loudness peaks and scene-cut bursts, with edges snapped to pauses. Clips are centre-cropped to 9:16 and loudness-normalised. Not yet included: transcription-based hooks, captions and subject tracking.</Notice></div>
      </Card>
      <div className="mt-4 space-y-4">
        <Async q={runs}>{(rs: any[]) => !rs.length ? <Card><Empty title="No clipping runs yet">Pick a video above.</Empty></Card> : rs.map(r => (
          <Card key={r.id} title={r.title} subtitle={`${r.status}${r.error ? ` — ${r.error}` : ''} · ${r.rights} · started ${fmt.ago(r.startedAt)}`}>
            {!r.clips?.length ? <div className="text-[12px] text-ink-3">{r.status === 'analyzing' ? 'Analyzing loudness, scenes and pauses…' : 'No moments found.'}</div> : (
              <div className="grid grid-cols-4 gap-3">{r.clips.map((c: any) => (
                <div key={c.id} className="rounded-lg border border-line-2 p-2 text-[11.5px] space-y-1.5">
                  {c.file ? <video src={c.file} controls preload="none" className="w-full aspect-[9/16] bg-black rounded" /> : <div className="aspect-[9/16] grid place-items-center text-ink-3 bg-surface-2 rounded">{c.reason}</div>}
                  <div className="flex items-center justify-between"><span className="tabular">{c.start.toFixed(1)}–{c.end.toFixed(1)} s</span><Badge tone={TONE[c.status]}>{c.status}</Badge></div>
                  <div className="text-ink-3">Score {c.score} · hook {Math.round(c.breakdown.hook)} · payoff {Math.round(c.breakdown.payoff)}</div>
                  {c.file && c.status === 'proposed' && <div className="flex gap-1.5"><Button size="sm" variant="primary" onClick={() => review(r.id, c.id, 'approve')}>Approve</Button><Button size="sm" variant="ghost" onClick={() => review(r.id, c.id, 'reject')}>Reject</Button></div>}
                </div>))}</div>)}
          </Card>))}</Async>
      </div>
    </Page>
  );
}
