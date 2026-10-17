'use client';
import { Readiness } from '@/components/Readiness';
import { useState } from 'react';
import { Cpu, Cloud, HardDrive, MonitorPlay as Youtube, KeyRound, Database, Activity, Download, Copy } from 'lucide-react';
import { api, useApi, fmt, STAGE_LABEL, API_BASE } from "@/lib/api";
import { Page, Card, Button, ActionButton, Badge, Async, Empty, Notice, Dot, Toggle, Field, Tabs, KV, Progress, useToast } from '@/components/ui';
import { cn } from '@/lib/utils';

export default function WorkersPage() {
  const [tab, setTab] = useState<'workers' | 'integrations' | 'diagnostics'>('workers');
  return (
    <Page title="Cloud & Local Workers" subtitle="Where work runs, which providers are connected, and the health of every dependency.">
      <div className="mb-6"><Readiness /></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'workers', label: 'Workers' }, { id: 'integrations', label: 'Integrations' }, { id: 'diagnostics', label: 'Diagnostics & backup' }]} />
      {tab === 'workers' && <Workers />}
      {tab === 'integrations' && <Integrations />}
      {tab === 'diagnostics' && <Diagnostics />}
    </Page>
  );
}

function Workers() {
  const q = useApi<any>('/api/workers', 3000);
  const toast = useToast();
  const [token, setToken] = useState<string | null>(null);
  const setExec = async (k: string, v: boolean) => { try { await api('/api/settings', { method: 'PATCH', body: { runner: { [k]: v } } }); q.reload(); toast(`${k === 'useLocal' ? 'Local worker' : 'Cloud execution'} ${v ? 'enabled' : 'disabled'}`, 'success'); } catch (e: any) { toast(e.message, 'error'); } };
  return <Async q={q} rows={5}>{d => (
    <div className="grid grid-cols-[1fr_340px] gap-4 items-start">
      <div className="space-y-4">
        {d.workers.map((w: any) => (
          <Card key={w.id}>
            <div className="flex items-start gap-4">
              <div className="w-11 h-11 rounded-xl bg-surface-3 border border-line-2 grid place-items-center text-gold">{w.type === 'local' ? <Cpu className="w-5 h-5" /> : <Cloud className="w-5 h-5" />}</div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2"><span className="font-medium">{w.name}</span><Badge tone={w.type === 'local' ? 'gold' : 'info'}>{w.type}</Badge><Dot tone={w.stale ? 'bad' : w.status === 'busy' ? 'info' : w.status === 'disabled' ? 'muted' : 'ok'} pulse={w.status === 'busy'} /><span className="text-[12px] text-ink-2 capitalize">{w.stale ? 'offline' : w.status}</span></div>
                <div className="text-[11.5px] text-ink-3 mt-0.5">{w.platform} · last heartbeat {fmt.ago(w.lastSeen)}</div>
                <div className="grid grid-cols-3 gap-4 mt-3">
                  <div><div className="text-[11px] text-ink-3 mb-1">CPU load</div><div className="flex items-center gap-2"><Progress value={Math.min(100, (w.load || 0) * 100)} tone={w.load > 0.9 ? 'bad' : 'gold'} className="flex-1" /><span className="tabular text-[11.5px]">{Math.round((w.load || 0) * 100)}%</span></div></div>
                  <div><div className="text-[11px] text-ink-3 mb-1">Free memory</div><div className="tabular text-[12.5px]">{w.memFreeGb ?? '—'} GB</div></div>
                  <div><div className="text-[11px] text-ink-3 mb-1">Capabilities</div><div className="text-[11.5px] text-ink-2 truncate">{(w.capabilities || []).map((c: string) => STAGE_LABEL[c] || c).join(', ')}</div></div>
                </div>
                {w.current?.length > 0 && <div className="mt-3 space-y-1">{w.current.map((c: any) => <div key={c.id} className="text-[12px] text-info flex items-center gap-2"><Activity className="w-3.5 h-3.5" />Running {STAGE_LABEL[c.kind]}</div>)}</div>}
              </div>
            </div>
          </Card>))}
        <Card title="Queue by placement">
          {d.jobs.length ? <table className="w-full text-[12.5px]"><tbody>{d.jobs.map((j: any) => <tr key={j.id} className="border-b border-line last:border-0"><td className="py-1.5">{STAGE_LABEL[j.kind]}</td><td><Badge tone={j.status === 'running' ? 'info' : 'muted'}>{j.status}</Badge></td><td className="text-ink-3">{j.target === 'local' ? 'Local only (needs media + FFmpeg)' : 'Any worker'}</td><td className="text-right text-ink-3">{j.worker || '—'}</td></tr>)}</tbody></table> : <Empty title="No queued work" />}
        </Card>
      </div>
      <div className="space-y-4">
        <Card title="Execution">
          <div className="space-y-3">
            <div className="flex items-center justify-between"><div><div className="text-[12.5px]">Local worker</div><div className="text-[11.5px] text-ink-3">Runs inside this app on this Mac</div></div><Toggle checked={d.settings.useLocal} onChange={v => setExec('useLocal', v)} /></div>
            <div className="flex items-center justify-between opacity-60"><div><div className="text-[12.5px]">Cloud workers</div><div className="text-[11.5px] text-ink-3">Not deployed yet</div></div><Toggle checked={d.settings.useCloud} onChange={() => {}} disabled /></div>
            <p className="text-[11.5px] text-ink-3">Assignment: AI stages (research, script, package, discovery) may run on any worker; media stages (voice, render, QC, publish) are pinned to a worker with FFmpeg and the media library.</p>
          </div>
        </Card>
        <Card title="Cloud coordinator">
          <Notice tone="warn">No cloud coordinator is deployed. The scheduler runs inside this Mac app and pauses while it is closed. A deployable coordinator image (deploy/Dockerfile) and the worker protocol exist; deployment needs a hosting account.</Notice>
          <div className="mt-3 space-y-2">
            <div className="text-[12px] text-ink-2">Remote worker token {d.tokenConfigured ? <Badge tone="ok">configured</Badge> : <Badge tone="muted">not set</Badge>}</div>
            <ActionButton size="sm" icon={<KeyRound className="w-3 h-3" />} action={async () => setToken((await api('/api/workers/token', { body: {} })).token)} success="New token generated — shown once">{d.tokenConfigured ? 'Rotate token' : 'Generate token'}</ActionButton>
            {token && <div className="flex gap-1.5"><code className="input font-mono text-[11px] truncate">{token}</code><Button size="sm" onClick={() => navigator.clipboard.writeText(token).then(() => toast('Copied', 'success'))}><Copy className="w-3 h-3" /></Button></div>}
          </div>
        </Card>
      </div>
    </div>
  )}</Async>;
}

function Integrations() {
  const yt = useApi<any>('/api/youtube/status', 5000);

  const llm = useApi<any>('/api/diagnostics');
  const toast = useToast();
  const [cid, setCid] = useState(''), [csec, setCsec] = useState('');
  return (
    <div className="grid grid-cols-2 gap-4 items-start">
      <Card title={<span className="flex items-center gap-2"><Youtube className="w-4 h-4 text-bad" />YouTube channel</span>}>
        <Async q={yt}>{y => y.connected ? (<>{y.needsReauth && <div className="mb-3"><Notice tone="bad">Authorization expired or was revoked ({y.reauthReason}). Publishing is blocked until you reconnect.</Notice></div>}
          <div className="space-y-3">
            <div className="flex items-center gap-3">{y.channel?.thumbnail && <img src={y.channel.thumbnail} alt="" className="w-10 h-10 rounded-full" />}<div><div className="font-medium">{y.channel?.title || 'Connected channel'}</div><div className="text-[11.5px] text-ink-3">{y.channel?.subscribers != null ? `${fmt.num(y.channel.subscribers)} subscribers` : ''}</div></div><Badge tone="ok" className="ml-auto">Connected</Badge></div>
            <p className="text-[11.5px] text-ink-3">Scopes: upload, read-only, analytics read-only. The refresh token is stored in the macOS Keychain.</p>
            <div className="flex gap-2">{y.needsReauth && <ActionButton size="sm" variant="primary" action={async () => { const { url } = await api('/api/youtube/connect'); await api('/api/open', { body: { url } }); }} success="Finish sign-in in your browser">Reconnect</ActionButton>}<ActionButton size="sm" variant="danger" action={() => api('/api/youtube/disconnect', { body: {} })} success="Disconnected" onDone={yt.reload}>Disconnect</ActionButton></div>
          </div></>
        ) : (
          <div className="space-y-3">
            <p className="text-[12.5px] text-ink-2">Create an OAuth client of type <b>Desktop app</b> in Google Cloud Console with the YouTube Data API v3 and YouTube Analytics API enabled.</p>
            {!y.clientConfigured && <>
              <Field label="OAuth client ID"><input className="input" value={cid} onChange={e => setCid(e.target.value)} /></Field>
              <Field label="OAuth client secret"><input type="password" className="input" value={csec} onChange={e => setCsec(e.target.value)} /></Field>
              <ActionButton disabled={!cid || !csec} action={async () => { await api('/api/secrets/YOUTUBE_CLIENT_ID', { method: 'PUT', body: { value: cid } }); await api('/api/secrets/YOUTUBE_CLIENT_SECRET', { method: 'PUT', body: { value: csec } }); setCid(''); setCsec(''); }} success="Client saved to Keychain" onDone={yt.reload}>Save client</ActionButton>
            </>}
            {y.clientConfigured && <div className="flex gap-2"><ActionButton variant="primary" icon={<Youtube className="w-3.5 h-3.5" />} action={async () => { const { url } = await api('/api/youtube/connect'); await api('/api/open', { body: { url } }); }} success="Finish sign-in in your browser, then return here">Connect channel</ActionButton>
              <ActionButton variant="ghost" action={async () => { await api('/api/secrets/YOUTUBE_CLIENT_ID', { method: 'PUT', body: { value: '' } }); await api('/api/secrets/YOUTUBE_CLIENT_SECRET', { method: 'PUT', body: { value: '' } }); }} onDone={yt.reload}>Replace client</ActionButton></div>}
          </div>
        )}</Async>
      </Card>
      <Card title="Providers">
        <Async q={llm}>{d => (
          <div className="divide-y divide-line">
            <Prov ok={d.llm.ok} name={`AI · ${d.llm.provider}`} detail={d.llm.ok ? `${d.llm.model} ready` : d.llm.error} />
            <Prov ok={!!d.tools.ffmpeg} name="FFmpeg / FFprobe" detail={d.tools.ffmpeg?.split(' ').slice(0, 3).join(' ') || 'Not found — install with Homebrew'} />
            <Prov ok={d.tools.say} name="macOS speech synthesis" detail={d.tools.say ? 'Available' : 'Unavailable'} />
            <Prov ok={d.tools.textRenderer} name="Caption & thumbnail text renderer" detail={d.tools.textRenderer ? 'Compiled (Swift)' : 'Xcode command line tools required'} />
            <Prov ok={d.secrets.PEXELS_API_KEY.configured} muted name="Pexels stock footage" detail={d.secrets.PEXELS_API_KEY.configured ? 'Key configured' : 'Optional — add key in Settings'} />
            <Prov ok={d.secrets.YOUTUBE_API_KEY.configured} muted name="YouTube reference search" detail={d.secrets.YOUTUBE_API_KEY.configured ? 'Key configured' : 'Optional — add key in Settings'} />
            <Prov ok name="Google News RSS · Wikipedia · Wikimedia Commons" detail="Keyless" />
          </div>
        )}</Async>
      </Card>
    </div>
  );
}
function Prov({ ok, name, detail, muted }: any) { return <div className="flex items-center gap-2.5 py-2.5"><Dot tone={ok ? 'ok' : muted ? 'muted' : 'bad'} /><span className="flex-1 text-[12.5px]">{name}</span><span className={cn('text-[11.5px] truncate max-w-[55%]', ok ? 'text-ink-2' : 'text-ink-3')}>{detail}</span></div>; }

function Diagnostics() {
  const q = useApi<any>('/api/diagnostics');
  const backups = useApi<any[]>('/api/backups');
  return <Async q={q} rows={6}>{d => (
    <div className="grid grid-cols-3 gap-4 items-start">
      <Card title={<span className="flex items-center gap-2"><HardDrive className="w-4 h-4 text-gold" />Host</span>}>
        <KV k="Machine" v={d.host.hostname} /><KV k="OS" v={d.host.platform} /><KV k="CPU cores" v={d.host.cpus} /><KV k="Memory" v={`${d.host.freeMemGb} / ${d.host.memGb} GB free`} /><KV k="Node" v={d.host.node} mono /><KV k="Service" v={`${d.server.host}:${d.server.port} (pid ${d.server.pid})`} mono />
        {d.server.logFile && <KV k="Log file" v={d.server.logFile} mono />}
      </Card>
      <Card title={<span className="flex items-center gap-2"><Database className="w-4 h-4 text-gold" />Data & backup</span>}>
        <KV k="Data folder" v={d.storage.dataDir} mono /><KV k="Database size" v={fmt.bytes(d.storage.dbBytes)} />
        <div className="flex gap-2 mt-3"><ActionButton size="sm" variant="primary" action={() => api('/api/backup', { body: {} })} success="Backup created" onDone={backups.reload}>Back up now</ActionButton><a href={`${API_BASE}/api/events/export?format=csv`} download><Button size="sm" icon={<Download className="w-3 h-3" />}>Audit CSV</Button></a></div>
        <div className="mt-3 space-y-1 max-h-40 overflow-auto">{(backups.data || []).map(b => <div key={b.file} className="flex items-center gap-2 text-[11.5px]"><span className="font-mono truncate flex-1">{b.file}</span><span className="text-ink-3 shrink-0">{fmt.bytes(b.bytes)}</span><ActionButton size="sm" variant="ghost" action={() => api('/api/backups/restore', { body: { file: b.file } })} success="Restore scheduled — quit and reopen Luxury Vault to apply it">Restore</ActionButton></div>)}</div>
        <p className="text-[11px] text-ink-3 mt-2">Restores apply on the next launch; the current database is saved as a pre-restore backup first.</p>
      </Card>
      <Card title="Recent errors">
        {d.recentErrors.length ? <div className="space-y-2 max-h-80 overflow-auto">{d.recentErrors.map((e: any) => <div key={e.id} className="text-[11.5px]"><div className="text-ink-2">{e.message}</div><div className="text-ink-3">{e.scope} · {fmt.ago(e.at)}</div></div>)}</div> : <Empty title="No errors" />}
      </Card>
    </div>
  )}</Async>;
}
