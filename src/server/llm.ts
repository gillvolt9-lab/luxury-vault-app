// AI provider router. Local Ollama is the default (free, private). OpenAI, Google Gemini and NVIDIA are
// optional and only used when the owner has saved a key AND enabled the provider. Each task can be routed
// to a provider; optional fallback tries the next enabled provider. Every call is recorded with provider,
// model, task, tokens, latency and cost (null = unknown, never a fake 0).
import { getSettings } from './settings';
import { getSecret, SecretKey } from './secrets';
import { docs, kv, events, redact, JobError } from './db';

export const PROVIDERS = ['ollama', 'openai', 'gemini', 'nvidia'] as const;
export type Provider = typeof PROVIDERS[number];
export const TASKS = ['research', 'script', 'package', 'analysis'] as const;
export type Task = typeof TASKS[number];

const BASE: Record<Exclude<Provider, 'ollama'>, string> = {
  openai: process.env.LV_OPENAI_BASE || 'https://api.openai.com/v1',
  gemini: process.env.LV_GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta/openai',
  nvidia: process.env.LV_NVIDIA_BASE || 'https://integrate.api.nvidia.com/v1',
};
const KEY: Record<Exclude<Provider, 'ollama'>, SecretKey> = { openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', nvidia: 'NVIDIA_API_KEY' };
export const PROVIDER_INFO: Record<Provider, { name: string; external: boolean; pricing: string; keyUrl: string | null }> = {
  ollama: { name: 'Ollama (this Mac)', external: false, pricing: 'Free — runs locally', keyUrl: null },
  openai: { name: 'OpenAI', external: true, pricing: 'Paid per token (see openai.com/api/pricing)', keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { name: 'Google Gemini', external: true, pricing: 'Free tier with rate limits, then paid per token', keyUrl: 'https://aistudio.google.com/apikey' },
  nvidia: { name: 'NVIDIA API Catalog', external: true, pricing: 'Free developer credits, then paid; terms per model', keyUrl: 'https://build.nvidia.com/settings/api-keys' },
};
// USD per 1M tokens (input, output) for budget enforcement. Unknown models record cost as null ("unknown").
const PRICES: Record<string, [number, number]> = {
  'gpt-4o-mini': [0.15, 0.6], 'gpt-4o': [2.5, 10], 'gpt-4.1-mini': [0.4, 1.6], 'gpt-4.1': [2, 8],
  'gemini-2.0-flash': [0.1, 0.4], 'gemini-2.5-flash': [0.3, 2.5], 'gemini-2.5-pro': [1.25, 10],
};

export function monthSpend(): number {
  const month = new Date().toISOString().slice(0, 7);
  return docs.list('spend').filter(s => s.createdAt.startsWith(month)).reduce((a, s) => a + (s.usd || 0), 0);
}
export function storySpend(storyId: string) { return docs.list('spend', storyId).reduce((a, s) => a + (s.usd || 0), 0); }

export const providerKey = (p: Provider) => p === 'ollama' ? null : getSecret(KEY[p]);
export const modelFor = (p: Provider) => { const l = getSettings().llm as any; return p === 'ollama' ? l.model : p === 'openai' ? l.openaiModel : p === 'gemini' ? l.geminiModel : l.nvidiaModel; };
const enabled = (p: Provider) => p === 'ollama' || !!(getSettings().llm as any).enabled?.[p];

/** Provider chain for a task: its route (or the default provider), then — if fallback is on — other enabled+configured providers. */
export function chainFor(task: Task): Provider[] {
  const l = getSettings().llm as any;
  const first: Provider = l.routes?.[task] && l.routes[task] !== 'default' ? l.routes[task] : l.provider;
  const ok = (p: Provider) => enabled(p) && (p === 'ollama' || !!providerKey(p));
  const rest = l.fallback ? PROVIDERS.filter(p => p !== first && ok(p)) : [];
  return [first, ...rest];
}

type CallOpts = { json?: boolean; system?: string; storyId?: string; temperature?: number; task?: Task };

async function callOnce(p: Provider, messages: any[], opts: CallOpts, test = false) {
  const s = getSettings(), l = s.llm as any;
  const model = modelFor(p);
  const timeout = (l.timeoutSec || 180) * 1000;
  const t0 = Date.now();
  if (p === 'ollama') {
    const res = await fetch(`${l.ollamaUrl}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(Math.max(timeout, 600_000)),
      body: JSON.stringify({ model, messages, stream: false, think: false, ...(opts.json ? { format: 'json' } : {}), keep_alive: '10m', options: { temperature: opts.temperature ?? 0.7, num_ctx: 16384 } }) })
      .catch(e => { throw new JobError(`Ollama unreachable at ${l.ollamaUrl} (${e.message}). Start Ollama or route this task to another provider.`, 'transient'); });
    if (!res.ok) throw new JobError(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status >= 500 ? 'transient' : 'permanent');
    const d = await res.json();
    return { text: d.message?.content || '', model, inTok: d.prompt_eval_count || 0, outTok: d.eval_count || 0, usd: 0, ms: Date.now() - t0 };
  }
  const key = providerKey(p);
  if ((getSettings().llm as any).externalKill) throw new JobError('Paid AI kill switch is on — external providers are blocked', 'permanent');
  if (!test && !enabled(p)) throw new JobError(`${PROVIDER_INFO[p].name} is not enabled in Settings → AI providers`, 'permanent');
  if (!key) throw new JobError(`${PROVIDER_INFO[p].name} has no API key saved`, 'auth');
  // Budgets apply to real work; a connection test is a ~10-token request.
  if (!test && monthSpend() >= s.runner.monthlyBudgetUsd) throw new JobError(`Monthly AI budget ($${s.runner.monthlyBudgetUsd}) reached; paid generation blocked`, 'permanent');
  if (!test && opts.storyId && storySpend(opts.storyId) >= s.runner.perVideoBudgetUsd) throw new JobError(`Per-video AI budget ($${s.runner.perVideoBudgetUsd}) reached`, 'permanent');
  const res = await fetch(`${BASE[p]}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeout),
    body: JSON.stringify({ model, messages, temperature: opts.temperature ?? 0.7, ...(test ? { max_tokens: 5 } : {}), ...(opts.json ? { response_format: { type: 'json_object' } } : {}) }) })
    .catch(e => { throw new JobError(`${PROVIDER_INFO[p].name} request failed: ${e.name === 'TimeoutError' ? `timed out after ${timeout / 1000}s` : e.message}`, 'transient'); });
  const body = await res.text();
  if (!res.ok) {
    const msg = `${PROVIDER_INFO[p].name} ${res.status}: ${redact(body).slice(0, 240)}`;
    throw new JobError(msg, res.status === 429 || res.status >= 500 ? 'transient' : res.status === 401 || res.status === 403 ? 'auth' : 'permanent');
  }
  const d = JSON.parse(body);
  const inTok = d.usage?.prompt_tokens ?? null, outTok = d.usage?.completion_tokens ?? null;
  const price = PRICES[model] || PRICES[String(model).replace(/^models\//, '')];
  return { text: d.choices?.[0]?.message?.content || '', model, inTok, outTok, usd: price && inTok != null && outTok != null ? (inTok * price[0] + outTok * price[1]) / 1e6 : null, ms: Date.now() - t0 };
}

/** Route, retry (transient errors only, bounded), fall back (if enabled), and record usage + provenance. */
export async function llm(prompt: string, opts: CallOpts = {}): Promise<string> {
  const l = getSettings().llm as any;
  const task = opts.task || 'script';
  const messages = [...(opts.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: prompt }];
  const errors: string[] = [];
  for (const p of chainFor(task)) {
    for (let attempt = 0; attempt <= (l.maxRetries ?? 2); attempt++) {
      try {
        const r = await callOnce(p, messages, opts);
        docs.put('spend', { storyId: opts.storyId, provider: p, model: r.model, task, usd: r.usd, tokens: (r.inTok || 0) + (r.outTok || 0), inputTokens: r.inTok, outputTokens: r.outTok, latencyMs: r.ms, ok: true, fallback: errors.length > 0 });
        const budget = getSettings().runner.monthlyBudgetUsd;
        if (r.usd && monthSpend() >= budget * 0.8) events.log('warn', 'ai', `AI spend this month is $${monthSpend().toFixed(2)} of the $${budget} budget`);
        return r.text;
      } catch (e: any) {
        const cls = e instanceof JobError ? e.errorClass : 'transient';
        errors.push(`${p}: ${e.message}`);
        docs.put('spend', { storyId: opts.storyId, provider: p, model: modelFor(p), task, usd: 0, tokens: 0, latencyMs: null, ok: false, error: redact(String(e.message)).slice(0, 300) });
        if (cls !== 'transient' || attempt === (l.maxRetries ?? 2)) break;
        await new Promise(r => setTimeout(r, Math.min(20_000, 1500 * 2 ** attempt)));
      }
    }
  }
  const last = errors[errors.length - 1] || 'no provider available';
  throw new JobError(errors.length > 1 ? `All providers failed — ${errors.join(' | ')}` : last, /auth|key|enabled|budget/i.test(last) ? 'permanent' : 'transient');
}

export async function llmJson<T = any>(prompt: string, opts: Omit<CallOpts, 'json'> = {}): Promise<T> {
  const raw = await llm(prompt, { ...opts, json: true });
  try { return JSON.parse(raw); }
  catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Model returned invalid JSON');
  }
}

/** Which provider/model actually produced the latest successful output for a story + task. */
export function provenance(storyId: string, task: Task) {
  const x = docs.list('spend', storyId).filter(s => s.task === task && s.ok).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return x ? { provider: x.provider, model: x.model, at: x.createdAt, fallback: !!x.fallback } : null;
}

/** Real connection test: a tiny completion plus model discovery. Result is cached as provider health. */
export async function testProvider(p: Provider) {
  const t0 = Date.now();
  const out: any = { provider: p, at: new Date().toISOString(), configured: p === 'ollama' || !!providerKey(p), enabled: enabled(p) };
  try {
    out.models = await listModels(p);
    if (!out.configured) throw new Error('No API key saved');
    out.modelAvailable = out.models.includes(modelFor(p)) || out.models.includes(`models/${modelFor(p)}`);
    const r = await callOnce(p, [{ role: 'user', content: 'Reply with the single word OK.' }], { temperature: 0 }, true);
    if (r.usd) docs.put('spend', { provider: p, model: r.model, task: 'connection-test', usd: r.usd, tokens: (r.inTok || 0) + (r.outTok || 0), latencyMs: r.ms, ok: true });
    out.ok = /ok/i.test(r.text); out.reply = String(r.text).slice(0, 40); out.latencyMs = Date.now() - t0; out.status = out.ok ? 'connected' : 'degraded';
  } catch (e: any) { out.ok = false; out.status = out.configured ? 'failed' : 'not_configured'; out.error = redact(String(e.message)).slice(0, 300); out.latencyMs = Date.now() - t0; }
  kv.set(`provider_health_${p}`, out);
  return out;
}

export async function listModels(p: Provider): Promise<string[]> {
  const l = getSettings().llm as any;
  if (p === 'ollama') { const r = await fetch(`${l.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) }); return (await r.json()).models.map((m: any) => m.name); }
  const key = providerKey(p);
  if (!key) return [];
  const r = await fetch(`${BASE[p]}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
  const txt = await r.text();
  if (!r.ok) throw new Error(`${PROVIDER_INFO[p].name} ${r.status}: ${redact(txt).slice(0, 200)}`);
  return (JSON.parse(txt).data || []).map((m: any) => String(m.id).replace(/^models\//, '')).sort();
}

export function providerOverview() {
  const month = new Date().toISOString().slice(0, 7);
  const spend = docs.list('spend').filter(s => s.createdAt.startsWith(month));
  return PROVIDERS.map(p => {
    const rows = spend.filter(s => s.provider === p);
    const ok = rows.filter(r => r.ok !== false);
    const unknownCost = ok.some(r => r.usd == null);
    return {
      id: p, ...PROVIDER_INFO[p], configured: p === 'ollama' || !!providerKey(p), enabled: enabled(p), model: modelFor(p),
      health: kv.get(`provider_health_${p}`, null as any),
      usage: { calls: ok.length, failures: rows.length - ok.length, tokens: ok.reduce((a, r) => a + (r.tokens || 0), 0), usd: p === 'ollama' ? 0 : unknownCost ? null : +ok.reduce((a, r) => a + (r.usd || 0), 0).toFixed(4), avgLatencyMs: ok.filter(r => r.latencyMs).length ? Math.round(ok.reduce((a, r) => a + (r.latencyMs || 0), 0) / ok.filter(r => r.latencyMs).length) : null },
    };
  });
}

export async function llmStatus() {
  const s = getSettings();
  const p = s.llm.provider as Provider;
  if (p !== 'ollama') return { provider: p, ok: !!providerKey(p) && enabled(p), model: modelFor(p), models: [] as string[] };
  try {
    const models = await listModels('ollama');
    return { provider: 'ollama', ok: models.includes(s.llm.model), model: s.llm.model, models, error: models.includes(s.llm.model) ? null : `Model ${s.llm.model} not pulled` };
  } catch { return { provider: 'ollama', ok: false, model: s.llm.model, models: [] as string[], error: 'Ollama not reachable' }; }
}
