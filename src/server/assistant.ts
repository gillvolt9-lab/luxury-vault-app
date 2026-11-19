// AI Command Center: a conversational controller that calls real application tools.
// The model answers in JSON — either a tool call or a final answer — and the server executes tools against live state.
// Permissions: inspection and safe production actions only. There is deliberately no tool to publish, delete, change
// settings, send messages or spend money; those stay with the owner in the app.
import { docs, jobs, uid } from './db';
import { llmJson } from './llm';

type Tool = { description: string; args: string; run: (a: any) => any | Promise<any> };
const slim = (s: any) => ({ id: s.id, title: s.package?.title || s.title, status: s.status, format: s.format || 'short', slot: s.slot || null, blocked: s.blockedReason || null, youtube: s.publication?.videoId ? { id: s.publication.videoId, processing: s.publication.processing || null, problem: s.publication.problem || null } : null });

export const TOOLS: Record<string, Tool> = {
  system_health: { description: 'Problems the app detected in itself (stalled queues, failures, stuck uploads) with fixes', args: '{}', run: async () => (await import('./diagnostics')).diagnostics() },
  queue_status: { description: 'Jobs running and queued right now, and resource holds', args: '{}', run: async () => { const r = (await import('./resources')).snapshot(); return { running: r.jobs.running, queued: r.jobs.queuedCount, held: r.gate.held, failed24h: r.jobs.failed24h }; } },
  list_stories: { description: 'Stories filtered by status (idea, in_production, awaiting_approval, approved, uploaded, published, blocked)', args: '{"status": string, "limit"?: number}', run: a => docs.list('story').filter(s => !a.status || s.status === a.status).slice(0, Math.min(50, a.limit || 20)).map(slim) },
  story_detail: { description: 'Everything about one story: stage, why it waits or failed, YouTube processing state', args: '{"id": string}', run: async a => { const s = docs.get('story', String(a.id)); if (!s) return { error: 'not found' }; return { ...slim(s), explanation: (await import('./runner')).explain(s), qc: s.qc?.[0] ? { verdict: s.qc[0].verdict, score: s.qc[0].score } : null, jobs: jobs.list({ storyId: s.id, limit: 8 }).map(j => ({ kind: j.kind, status: j.status, error: j.error })) }; } },
  channel_performance: { description: 'Channel analytics from the last sync (real YouTube data only)', args: '{"days"?: number}', run: async a => (await import('./analytics')).channelSummary(a.days || 28) },
  propose_plan: { description: 'Read-only content calendar proposal for 7, 14, 21 or 30 days (nothing is started)', args: '{"days": 7|14|21|30}', run: async a => { const p = (await import('./weekplan')).proposePlan(Number(a.days)); return { summary: p.summary, first: p.items.slice(0, 15).map((i: any) => ({ slot: i.slot, title: i.title, format: i.format, status: i.status })) }; } },
  find_topics: { description: 'Queue discovery of new luxury topics (adds ideas only)', args: '{}', run: () => { const j = jobs.enqueue('_system', 'discover'); return j ? { queued: true, jobId: j.id } : { queued: false, reason: 'discovery already queued or running' }; } },
  start_production: { description: 'Start producing an idea (research → render → QC). Never publishes.', args: '{"id": string}', run: a => { const s = docs.get('story', String(a.id)); if (!s || s.status !== 'idea') return { error: 'only an idea can be started' }; docs.put('story', { id: s.id, status: 'in_production', chain: true }); jobs.enqueue(s.id, 'research'); return { started: s.id }; } },
};

const MAX_STEPS = 6;
const system = () => `You are the Luxury Vault command center for a luxury YouTube channel. Answer the owner by inspecting and operating the app through tools. Use tools for every fact about the app — never invent numbers, stories or statuses.
Tools: ${Object.entries(TOOLS).map(([n, t]) => `\n- ${n} ${t.args}: ${t.description}`).join('')}
You cannot publish, delete, change settings, send messages or spend money: if asked, say the owner must do it in the app and where.
Reply with JSON only: {"tool": name, "args": {...}} to call a tool, or {"answer": "markdown reply for the owner"} when done. At most ${MAX_STEPS} tool calls.`;

/** One user turn: loop tool calls until an answer, persist the conversation with every step. */
export async function ask(message: string, conversationId?: string, model = llmJson) {
  const text = String(message || '').trim().slice(0, 4000);
  if (!text) throw new Error('Type a message');
  const conv = (conversationId && docs.get('chat', conversationId)) || docs.put('chat', { id: uid(), messages: [] as any[] });
  const history = (conv.messages || []).slice(-12).map((m: any) => `${m.role === 'user' ? 'Owner' : 'Assistant'}: ${m.content}`).join('\n');
  const steps: any[] = [];
  let answer = '';
  for (let i = 0; i <= MAX_STEPS && !answer; i++) {
    const transcript = steps.map(s => `Tool ${s.tool} ${JSON.stringify(s.args)} → ${JSON.stringify(s.result).slice(0, 3000)}`).join('\n');
    const out: any = await model(`${system()}\n\nConversation so far:\n${history || '(new)'}\n\nOwner: ${text}\n\n${transcript ? `Tool results this turn:\n${transcript}\n\n` : ''}${i === MAX_STEPS ? 'No more tools: answer now.' : 'Next JSON:'}`, { task: 'analysis' });
    if (out?.answer) { answer = String(out.answer); break; }
    const tool = TOOLS[out?.tool];
    if (!tool || i === MAX_STEPS) { answer = out?.answer || 'I could not complete that — the model asked for an unknown action.'; break; }
    let result: any;
    try { result = await tool.run(out.args || {}); } catch (e: any) { result = { error: e.message }; }
    steps.push({ tool: out.tool, args: out.args || {}, result, at: new Date().toISOString() });
  }
  const messages = [...(conv.messages || []), { role: 'user', content: text, at: new Date().toISOString() }, { role: 'assistant', content: answer, steps: steps.map(s => ({ ...s, result: JSON.stringify(s.result).slice(0, 2000) })), at: new Date().toISOString() }];
  docs.put('chat', { id: conv.id, messages, title: conv.title || text.slice(0, 60) });
  return { conversationId: conv.id, answer, steps };
}

export const conversations = () => docs.list('chat').slice(0, 30).map(c => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, count: c.messages?.length || 0 }));
