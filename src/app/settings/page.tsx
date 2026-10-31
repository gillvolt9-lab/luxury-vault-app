'use client';
import { Providers } from '@/components/Providers';
import { Alerts, Reliability } from '@/components/Reliability';
import { useState } from 'react';
import { KeyRound, Check } from 'lucide-react';
import { api, useApi } from '@/lib/api';
import { Page, Card, Button, ActionButton, Badge, Async, Field, Toggle, Segmented, ChipEditor, useToast, Notice, Modal } from '@/components/ui';

const KEYS = [
  { k: 'RESEND_API_KEY', label: 'Resend API key (email alerts)', hint: 'Optional — from resend.com; enables email notifications' },
  { k: 'S3_ACCESS_KEY_ID', label: 'Object storage access key ID', hint: 'Cloudflare R2 / Backblaze B2 / S3 — for off-site backups (configure the bucket in Cloud & Local Workers)' },
  { k: 'S3_SECRET_ACCESS_KEY', label: 'Object storage secret key', hint: 'Use a key limited to one bucket (least privilege)' },
  { k: 'CLOUD_ADMIN_TOKEN', label: 'Cloud coordinator admin token', hint: 'Only for hybrid mode — the LV_ADMIN_TOKEN of your deployed server' },
  { k: 'WORKER_AUTH_TOKEN', label: 'Worker token', hint: 'Shared secret between the cloud coordinator and its workers (incl. this Mac in hybrid mode)' },
  { k: 'PEXELS_API_KEY', label: 'Pexels API key', hint: 'Free key from pexels.com/api — enables licensed stock footage' },
  { k: 'YOUTUBE_API_KEY', label: 'YouTube Data API key', hint: 'Optional reference-only footage search (never used in renders)' },
];

export default function SettingsPage() {
  const s = useApi<any>('/api/settings');
  const secrets = useApi<any>('/api/secrets');
  const diag = useApi<any>('/api/diagnostics');
  const toast = useToast();
  const save = async (section: string, value: any) => { try { s.setData(await api('/api/settings', { method: 'PATCH', body: { [section]: value } })); toast('Settings saved', 'success'); } catch (e: any) { toast(e.message, 'error'); } };
  return (
    <Page title="Settings" subtitle="AI provider, credentials, brand rules and notifications. Credentials are stored in the macOS Keychain, never in the app database.">
      <Async q={s} rows={6}>{st => (
        <div className="grid grid-cols-2 gap-4 items-start">
          <div className="col-span-2"><Providers st={st} save={save} onKeys={() => secrets.reload()} /></div>
          <Card title={<span className="flex items-center gap-2"><KeyRound className="w-4 h-4 text-gold" />API keys</span>}>
            <div className="space-y-4">{KEYS.map(x => <KeyRow key={x.k} {...x} status={secrets.data?.[x.k]} onDone={() => { secrets.reload(); diag.reload(); }} />)}</div>
          </Card>
          <Brand st={st} save={save} />
          <Publishing st={st} save={save} />
          <Card title="Quality control" subtitle="AI checks run on real frames from the rendered file">
            <div className="space-y-3">
              <div className="flex items-center justify-between"><div><div className="text-[12.5px]">Multimodal frame review</div><div className="text-[11.5px] text-ink-3">Sends frames to a local Ollama vision model. Skipped (and reported as skipped) if unavailable.</div></div><Toggle checked={st.qc.multimodal} onChange={v => save('qc', { multimodal: v })} /></div>
              <Field label="Who reviews the frames" hint="Local Ollama on this Mac, or a vision-capable cloud provider (needed on a server without Ollama; frames are sent to that provider)"><Segmented value={st.qc.visionProvider || 'ollama'} onChange={v => save('qc', { visionProvider: v })} options={[{ id: 'ollama', label: 'Local (Ollama)' }, { id: 'gemini', label: 'Gemini' }, { id: 'openai', label: 'OpenAI' }, { id: 'anthropic', label: 'Claude' }]} /></Field>
              <QcReviewers selected={st.qc.textReviewers || []} failure={st.qc.reviewerFailure || 'warn'} onSave={patch => save('qc', patch)} />
              <Field label="Vision model"><select className="input" value={st.qc.visionModel} onChange={e => save('qc', { visionModel: e.target.value })}>{[...new Set([st.qc.visionModel, ...(diag.data?.llm.models || [])])].map((m: string) => <option key={m}>{m}</option>)}</select></Field>
            </div>
          </Card>
          <Card title="Editing & music" subtitle="Applies to new renders">
            <div className="space-y-3">
              <Field label="Music bed" hint="Automatic uses a rights-cleared library track tagged “music”; with none imported, videos are narration-only."><Segmented value={st.editor.music} onChange={v => save('editor', { music: v })} options={[{ id: 'auto', label: 'Automatic' }, { id: 'manual', label: 'Per video only' }, { id: 'off', label: 'Off' }]} /></Field>
              <Field label="Sound design (default)" hint="Per-video overrides live in the Video Editor"><Segmented value={st.editor.sfx} onChange={v => save('editor', { sfx: v })} options={['off', 'subtle', 'balanced', 'cinematic'].map(x => ({ id: x, label: x[0].toUpperCase() + x.slice(1) }))} /></Field>
              <Field label="Transitions (default)" hint="Auto chooses the least distracting style for the subject"><Segmented value={st.editor.transitions} onChange={v => save('editor', { transitions: v })} options={['auto', 'clean', 'cinematic', 'dynamic'].map(x => ({ id: x, label: x[0].toUpperCase() + x.slice(1) }))} /></Field>
              <Field label="Music ducking"><Segmented value={st.editor.duck} onChange={v => save('editor', { duck: v })} options={['light', 'normal', 'strong'].map(x => ({ id: x, label: x[0].toUpperCase() + x.slice(1) }))} /></Field>
              <Field label="Music level" hint="Bed loudness before ducking; the narration is mastered to -14 LUFS"><select className="input" value={st.editor.musicLufs} onChange={e => save('editor', { musicLufs: +e.target.value })}>{[-20, -22, -24, -26, -28, -30, -34, -38].map(v => <option key={v} value={v}>{v} LUFS{v === -26 ? ' (default)' : v >= -22 ? ' (prominent)' : v <= -34 ? ' (subtle)' : ''}</option>)}</select></Field>
            </div>
          </Card>
          <Alerts st={st} save={save} secrets={secrets.data} />
          <Reliability st={st} save={save} />
        </div>
      )}</Async>
    </Page>
  );
}

function Brand({ st, save }: any) {
  const [b, setB] = useState(st.brand);
  return (
    <Card title="Brand voice">
      <div className="space-y-4">
        <Field label="Channel name"><input className="input" value={b.channelName} onChange={e => setB({ ...b, channelName: e.target.value })} /></Field>
        <Field label="Banned phrases" hint="Fail the brand-voice QC check and are excluded from AI scripts"><ChipEditor values={b.bannedPhrases} onChange={v => setB({ ...b, bannedPhrases: v })} placeholder="Add phrase" /></Field>
        <div className="flex justify-end"><Button variant="primary" disabled={JSON.stringify(b) === JSON.stringify(st.brand)} onClick={() => save('brand', b)}>Save</Button></div>
      </div>
    </Card>
  );
}

function KeyRow({ k, label, hint, status, onDone }: any) {
  const [v, setV] = useState('');
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5"><span className="label">{label}</span>{status?.configured ? <Badge tone="ok"><Check className="w-3 h-3" />{status.source}</Badge> : <Badge tone="muted">not set</Badge>}</div>
      <div className="flex gap-2">
        <input type="password" autoComplete="off" className="input" placeholder={status?.configured ? '•••••••• (stored)' : 'Paste key'} value={v} onChange={e => setV(e.target.value)} disabled={status?.source === 'env'} />
        <ActionButton disabled={!v} action={() => api(`/api/secrets/${k}`, { method: 'PUT', body: { value: v } })} success="Saved to Keychain" onDone={() => { setV(''); onDone(); }}>Save</ActionButton>
        {status?.source === 'keychain' && <ActionButton variant="ghost" action={() => api(`/api/secrets/${k}`, { method: 'PUT', body: { value: '' } })} success="Removed" onDone={onDone}>Remove</ActionButton>}
      </div>
      <div className="text-[11px] text-ink-3 mt-1">{hint}{status?.source === 'env' && ' · set by environment variable'}</div>
    </div>
  );
}

function Publishing({ st, save }: any) {
  const [confirm, setConfirm] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [publicConfirm, setPublicConfirm] = useState(false);
  const [publicPhrase, setPublicPhrase] = useState('');
  const p = st.publishing;
  return (
    <Card title="Publishing" subtitle="Nothing reaches YouTube until you authorize live uploads" actions={<Badge tone={p.mode === 'live' ? 'ok' : 'rose'}>{p.mode === 'live' ? 'Live uploads' : 'Dry run'}</Badge>}>
      <div className="space-y-4">
        {p.mode === 'live' ? <Notice tone="warn">Live uploads authorized {p.authorizedAt ? new Date(p.authorizedAt).toLocaleString() : ''}. Approved videos upload at their slot with the privacy below.</Notice>
          : <Notice tone="info">Dry run: at each slot the runner validates exactly what it would upload, records it, and marks the story “Dry run”. It never contacts YouTube or reports a video as published.</Notice>}
        <Field label="Upload privacy" hint="Public videos with a future slot are uploaded private and released by YouTube at the slot."><Segmented value={p.privacy} onChange={v => v === 'public' ? setPublicConfirm(true) : save('publishing', { privacy: v })} options={[{ id: 'private', label: 'Private' }, { id: 'unlisted', label: 'Unlisted' }, { id: 'public', label: 'Public' }]} /></Field>
        <Field label="Max live uploads per day" hint="Internal capacity cap enforced on a rolling 24h window. YouTube's own quota still applies separately."><input className="input" type="number" min={1} max={100} value={p.maxUploadsPerDay ?? ''} onChange={e => save('publishing', { maxUploadsPerDay: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} /></Field>
        {p.mode === 'live' ? <Button variant="danger" onClick={() => save('publishing', { mode: 'dry_run' })}>Return to dry run</Button> : <Button variant="primary" onClick={() => setConfirm(true)}>Authorize live uploads…</Button>}
      </div>
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Authorize live YouTube uploads" footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" disabled={phrase !== 'AUTHORIZE LIVE UPLOADS'} onClick={async () => { await save('publishing', { mode: 'live', confirm: phrase }); setConfirm(false); setPhrase(''); }}>Authorize</Button></>}>
        <p className="text-ink-2 mb-3">Approved videos that passed QC will be uploaded to your connected channel automatically at their slots, with privacy “{p.privacy}”. The authorization is recorded in the audit log.</p>
        <Field label="Type AUTHORIZE LIVE UPLOADS to confirm"><input className="input font-mono" value={phrase} onChange={e => setPhrase(e.target.value)} autoFocus /></Field>
      </Modal>
      <Modal open={publicConfirm} onClose={() => setPublicConfirm(false)} title="Make uploads public" footer={<><Button variant="ghost" onClick={() => setPublicConfirm(false)}>Cancel</Button><Button variant="danger" disabled={publicPhrase !== 'ALLOW PUBLIC VIDEOS'} onClick={async () => { await save('publishing', { privacy: 'public', confirmPublic: publicPhrase }); setPublicConfirm(false); setPublicPhrase(''); }}>Allow public videos</Button></>}>
        <p className="text-ink-2 mb-3">Approved videos will become visible to everyone at their slot (scheduled uploads are held private until then). At most {p.maxUploadsPerDay} live uploads are allowed per 24 hours.</p>
        <Field label="Type ALLOW PUBLIC VIDEOS to confirm"><input className="input font-mono" value={publicPhrase} onChange={e => setPublicPhrase(e.target.value)} autoFocus /></Field>
      </Modal>
    </Card>
  );
}


/** Independent text-only QC reviewers: chosen from configured providers, each testable with one small real review. */
function QcReviewers({ selected, failure, onSave }: { selected: string[]; failure: string; onSave: (p: any) => void }) {
  const q = useApi<any[]>('/api/qc/reviewers');
  const toast = useToast();
  const [tests, setTests] = useState<Record<string, any>>({});
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...selected, id] : selected.filter(x => x !== id);
    if (next.length > 3) return toast('Up to 3 reviewers', 'error');
    onSave({ textReviewers: next });
  };
  return (
    <div className="pt-2 border-t border-line">
      <div className="text-[12.5px]">QC reviewer models</div>
      <div className="text-[11.5px] text-ink-3 mb-2">Each selected model independently reviews the script, research claims and automated check results (text only — it does not watch the video). A reviewer can add warnings or send a video to human review; it can never pass a blocked video.</div>
      <Async q={q}>{list => <div className="space-y-1">{list.map((o: any) => (
        <div key={o.id} className="flex items-center gap-2 text-[12px]">
          <Toggle checked={selected.includes(o.id)} onChange={v => toggle(o.id, v)} />
          <span className="w-28">{o.name}</span><span className="text-ink-3 truncate flex-1">{o.model || '—'}</span>
          <Badge tone={o.usable ? (o.billing === 'free' ? 'ok' : 'warn') : 'muted'}>{o.usable ? o.billing : o.reason}</Badge>
          <ActionButton size="sm" variant="ghost" disabled={!o.usable} action={async () => { const r = await api(`/api/qc/reviewers/${o.id}/test`, { body: {} }); setTests(t => ({ ...t, [o.id]: r })); return r; }}>Test</ActionButton>
          {tests[o.id] && <span className={tests[o.id].status === 'ok' ? 'text-ok' : 'text-bad'}>{tests[o.id].status === 'ok' ? `${tests[o.id].verdict}, ${tests[o.id].findings?.length ?? 0} finding(s)` : tests[o.id].error}</span>}
        </div>))}</div>}</Async>
      <Field label="If a reviewer can't answer"><Segmented value={failure} onChange={v => onSave({ reviewerFailure: v })} options={[{ id: 'warn', label: 'Add a warning' }, { id: 'review', label: 'Require human review' }]} /></Field>
    </div>
  );
}
