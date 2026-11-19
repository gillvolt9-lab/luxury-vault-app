'use client';
import { useEffect, useRef, useState } from 'react';
import { api, useApi, fmt } from '@/lib/api';
import { Page, Card, Button, Empty, useToast } from '@/components/ui';
import { cn } from '@/lib/utils';

const SUGGESTIONS = ['What needs my attention right now?', 'Why is anything stuck processing on YouTube?', 'Show unfinished renders', 'Plan my next month of content', 'How many videos are waiting for approval?', 'Find new luxury topics'];

/** Conversational control center: the assistant inspects and operates the app through real tools; each step is shown. */
export default function AssistantPage() {
  const list = useApi<any[]>('/api/assistant');
  const toast = useToast();
  const [conv, setConv] = useState<any>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [conv?.messages?.length]);
  const open = async (id: string) => setConv(await api(`/api/assistant/${id}`));
  const send = async (msg = text) => {
    if (!msg.trim() || busy) return;
    setBusy(true); setText('');
    setConv((c: any) => ({ ...(c || {}), messages: [...(c?.messages || []), { role: 'user', content: msg }] }));
    try { const r = await api<any>('/api/assistant', { body: { message: msg, conversationId: conv?.id } }); await open(r.conversationId); list.reload(); }
    catch (e: any) { toast(e.message, 'error'); }
    setBusy(false);
  };
  return (
    <Page title="AI Command Center" subtitle="Ask in plain language. The assistant inspects queues, stories, uploads and analytics and can start safe actions. It cannot publish, delete, change settings or spend money.">
      <div className="grid grid-cols-[220px_1fr] gap-4">
        <Card title="Conversations" pad={false} actions={<Button size="sm" variant="ghost" onClick={() => setConv(null)}>New</Button>}>
          <div className="divide-y divide-line text-[12px] max-h-[65vh] overflow-auto">{(list.data || []).map(c => (
            <button key={c.id} onClick={() => open(c.id)} className={cn('w-full text-left px-3 py-2 hover:bg-surface-2', conv?.id === c.id && 'bg-surface-2')}><div className="truncate">{c.title}</div><div className="text-[10.5px] text-ink-3">{fmt.ago(c.updatedAt)}</div></button>))}</div>
        </Card>
        <Card pad={false}>
          <div className="h-[60vh] overflow-auto p-4 space-y-3">
            {!conv?.messages?.length && <Empty title="What should Luxury Vault do?">Try a suggestion below.</Empty>}
            {conv?.messages?.map((m: any, k: number) => (
              <div key={k} className={cn('max-w-[85%] rounded-xl px-3 py-2 text-[13px] whitespace-pre-wrap', m.role === 'user' ? 'ml-auto bg-gold/15 border border-gold/30' : 'bg-surface-2 border border-line-2')}>
                {m.content}
                {m.steps?.length > 0 && <details className="mt-2 text-[11px] text-ink-3"><summary className="cursor-pointer">{m.steps.length} tool step(s)</summary>{m.steps.map((s: any, i: number) => <div key={i} className="mt-1 font-mono break-all">{s.tool} {JSON.stringify(s.args)} → {s.result.slice(0, 300)}</div>)}</details>}
              </div>))}
            {busy && <div className="text-[12px] text-ink-3">Working — calling tools…</div>}
            <div ref={end} />
          </div>
          <div className="border-t border-line p-3 space-y-2">
            <div className="flex flex-wrap gap-1.5">{SUGGESTIONS.map(s => <button key={s} disabled={busy} onClick={() => send(s)} className="text-[11px] px-2 py-1 rounded-full border border-line-2 hover:border-gold/50 text-ink-2">{s}</button>)}</div>
            <div className="flex gap-2"><input className="input flex-1" value={text} disabled={busy} placeholder="Ask Luxury Vault…" aria-label="Message" onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()} /><Button variant="primary" disabled={busy || !text.trim()} onClick={() => send()}>Send</Button></div>
          </div>
        </Card>
      </div>
    </Page>
  );
}
