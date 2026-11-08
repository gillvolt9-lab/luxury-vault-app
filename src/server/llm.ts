// AI provider registry + routing engine.
// Providers are data (REGISTRY) served by three protocol adapters: OpenAI-compatible, Anthropic Messages, Ollama.
// The router picks an eligible provider per task — enabled, key present, privacy-permitted, within budget, not in
// cooldown, kill switch respected — in the owner's preferred order (or cheapest first), and never falls back to a
// paid provider unless the owner allowed it. Every decision and call is recorded (provider, model, tokens, latency,
// cost; null cost = unknown, never a fake 0). Endpoints, model ids and prices were checked against official docs (Oct 2026).
import { createHash } from 'node:crypto';
import { getSettings } from './settings';
import { getSecret, SecretKey } from './secrets';
import { docs, kv, events, redact, JobError } from './db';

type Kind = 'ollama' | 'openai' | 'anthropic';
type Def = { name: string; kind: Kind; base: string; key: SecretKey | null; defaultModel: string; prices: Record<string, [number, number]>;
  free: string | null; pricing: string; keyUrl: string | null; vision: boolean; external: boolean };
const env = (id: string, d: string) => process.env[`LV_${id.toUpperCase()}_BASE`] || d;
export const REGISTRY = {
  ollama: { name: 'Ollama (this Mac)', kind: 'ollama', base: '', key: null, defaultModel: 'qwen3.5:9b', prices: {}, free: 'Free — runs locally', pricing: 'Free (local hardware)', keyUrl: null, vision: true, external: false },
  gemini: { name: 'Google Gemini', kind: 'openai', base: env('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'), key: 'GEMINI_API_KEY', defaultModel: 'gemini-2.5-flash', prices: { 'gemini-2.5-flash': [0.3, 2.5], 'gemini-2.5-flash-lite': [0.1, 0.4] }, free: 'Free tier (rate-limited; free-tier prompts may be used by Google to improve products)', pricing: 'Paid tier: 2.5 Flash $0.30 in / $2.50 out per 1M tokens', keyUrl: 'https://aistudio.google.com/apikey', vision: true, external: true },
  groq: { name: 'Groq', kind: 'openai', base: env('groq', 'https://api.groq.com/openai/v1'), key: 'GROQ_API_KEY', defaultModel: 'openai/gpt-oss-120b', prices: {}, free: 'Free plan: e.g. gpt-oss-120b 30 req/min, 1,000 req/day, 200K tokens/day', pricing: 'Developer plan is paid per token', keyUrl: 'https://console.groq.com/keys', vision: false, external: true },
  cerebras: { name: 'Cerebras', kind: 'openai', base: env('cerebras', 'https://api.cerebras.ai/v1'), key: 'CEREBRAS_API_KEY', defaultModel: 'qwen-3.8-27b', prices: {}, free: null, pricing: 'See cerebras.ai pricing (free tier limits vary)', keyUrl: 'https://cloud.cerebras.ai', vision: false, external: true },
  openrouter: { name: 'OpenRouter', kind: 'openai', base: env('openrouter', 'https://openrouter.ai/api/v1'), key: 'OPENROUTER_API_KEY', defaultModel: '', prices: {}, free: 'Some models are free (rate-limited); choose a model', pricing: 'Per model; one key for many providers', keyUrl: 'https://openrouter.ai/keys', vision: false, external: true },
  nvidia: { name: 'NVIDIA NIM', kind: 'openai', base: env('nvidia', 'https://integrate.api.nvidia.com/v1'), key: 'NVIDIA_API_KEY', defaultModel: 'meta/llama-3.3-70b-instruct', prices: {}, free: 'Developer credits (not a permanent free tier)', pricing: 'Credits, then paid; terms per model', keyUrl: 'https://build.nvidia.com/settings/api-keys', vision: false, external: true },
  mistral: { name: 'Mistral', kind: 'openai', base: env('mistral', 'https://api.mistral.ai/v1'), key: 'MISTRAL_API_KEY', defaultModel: 'mistral-large-latest', prices: {}, free: null, pricing: 'See mistral.ai pricing', keyUrl: 'https://console.mistral.ai/api-keys', vision: false, external: true },
  deepseek: { name: 'DeepSeek', kind: 'openai', base: env('deepseek', 'https://api.deepseek.com'), key: 'DEEPSEEK_API_KEY', defaultModel: 'deepseek-flash', prices: {}, free: null, pricing: 'Paid per token (see api-docs.deepseek.com)', keyUrl: 'https://platform.deepseek.com/api_keys', vision: false, external: true },
  together: { name: 'Together AI', kind: 'openai', base: env('together', 'https://api.together.ai/v1'), key: 'TOGETHER_API_KEY', defaultModel: 'MiniMaxAI/MiniMax-M3', prices: {}, free: null, pricing: 'Paid per token (see together.ai pricing)', keyUrl: 'https://api.together.ai/settings/api-keys', vision: false, external: true },
  openai: { name: 'OpenAI', kind: 'openai', base: env('openai', 'https://api.openai.com/v1'), key: 'OPENAI_API_KEY', defaultModel: 'gpt-4o-mini', prices: { 'gpt-4o-mini': [0.15, 0.6], 'gpt-4o': [2.5, 10] }, free: null, pricing: 'Paid per token', keyUrl: 'https://platform.openai.com/api-keys', vision: true, external: true },
  anthropic: { name: 'Anthropic Claude', kind: 'anthropic', base: env('anthropic', 'https://api.anthropic.com/v1'), key: 'ANTHROPIC_API_KEY', defaultModel: 'claude-haiku-5-5', prices: { 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20], 'claude-fable-5-1': [10, 50] }, free: null, pricing: 'Haiku 5.5 from $0.10/$0.50, Sonnet 5.5 $2/$10 per 1M tokens', keyUrl: 'https://console.anthropic.com/settings/keys', vision: true, external: true },
} satisfies Record<string, Def>;
export type Provider = keyof typeof REGISTRY;
export const PROVIDERS = Object.keys(REGISTRY) as Provider[];
export const PROVIDER_INFO = REGISTRY as Record<Provider, Def>;
export const TASKS = ['research', 'script', 'package', 'analysis'] as const;
export type Task = typeof TASKS[number];
/** Unpublished scripts, metadata drafts and channel analytics are private; research reads public sources. */
export const PRIVATE_TASK: Record<Task, boolean> = { research: false, script: true, package: true, analysis: true };

const L = () => getSettings().llm as any;
const cfg = (p: Provider) => (L().providers?.[p] || {}) as { allowPrivate?: boolean; billing?: 'free' | 'paid' | 'unknown'; budgetUsd?: number; model?: string };
const month = () => new Date().toISOString().slice(0, 7);
export function monthSpend(provider?: Provider): number {
  return docs.list('spend').filter(s => s.createdAt.startsWith(month()) && (!provider || s.provider === provider)).reduce((a, s) => a + (s.usd || 0), 0);
}
export function storySpend(storyId: string) { return docs.list('spend', storyId).reduce((a, s) => a + (s.usd || 0), 0); }

export const providerKey = (p: Provider) => { const k = REGISTRY[p].key; return k ? getSecret(k) : null; };
export const modelFor = (p: Provider): string => {
  const l = L(), legacy: Record<string, string | undefined> = { ollama: l.model, openai: l.openaiModel, gemini: l.geminiModel, nvidia: l.nvidiaModel };
  return cfg(p).model || legacy[p] || REGISTRY[p].defaultModel;
};
const enabled = (p: Provider) => p === 'ollama' || !!L().enabled?.[p];
// OpenRouter bills per model: a 'free' label only holds for its ':free' model variants, so a paid model can't be routed as free.
export const billing = (p: Provider): 'free' | 'paid' | 'unknown' => p === 'ollama' ? 'free'
  : p === 'openrouter' && cfg(p).billing === 'free' && !modelFor(p).endsWith(':free') ? 'paid' : cfg(p).billing || 'unknown';
const priceOf = (p: Provider, model: string) => (REGISTRY[p].prices as Record<string, [number, number]>)[model] || (REGISTRY[p].prices as Record<string, [number, number]>)[model.replace(/^models\//, '')];
/** Relative cost per 1M tokens (in + out) for ordering; free = 0, unknown = Infinity (ranked last, never assumed free). */
const costRank = (p: Provider) => billing(p) === 'free' ? 0 : (() => { const pr = priceOf(p, modelFor(p)); return pr ? pr[0] + pr[1] : Infinity; })();

/** Free-only (default on): a cloud provider whose model is not confirmed free is never called — text, vision or test.
 *  Returns the refusal reason, or null when the call is allowed. Fails closed: 'unknown' cost counts as not free. */
export const freeOnlyBlock = (p: Provider): string | null =>
  L().freeOnly !== false && REGISTRY[p].external && billing(p) !== 'free' ? `Free-only mode: ${billing(p) === 'paid' ? 'paid' : 'cost not confirmed free'} — blocked` : null;

// ---------------------------------------------------------------- health: cooldowns after rate limits / repeated failures
const cooldown = (p: Provider) => { const c = kv.get(`provider_cooldown_${p}`, null as any); return c && Date.parse(c.until) > Date.now() ? c : null; };
function noteFailure(p: Provider, status: number | null, retryAfter: string | null) {
  if (status === 429) { const sec = Math.min(3600, Number(retryAfter) || 60); kv.set(`provider_cooldown_${p}`, { until: new Date(Date.now() + sec * 1000).toISOString(), reason: `Rate limited (429) — cooling down ${sec}s` }); return; }
  const recent = docs.list('spend').filter(s => s.provider === p && s.task !== 'connection-test' && Date.now() - Date.parse(s.createdAt) < 10 * 60_000).slice(0, 3);
  if (recent.length === 3 && recent.every(s => s.ok === false)) kv.set(`provider_cooldown_${p}`, { until: new Date(Date.now() + 5 * 60_000).toISOString(), reason: '3 consecutive failures — cooling down 5 min' });
}

// ---------------------------------------------------------------- routing
export type Decision = { provider: Provider; eligible: boolean; reason: string };
/** Candidate order for a task, with a reason for every provider that was considered. */
export function route(task: Task, storyId?: string, only?: Provider): { chain: Provider[]; decisions: Decision[]; strategy: string } {
  const l = L(), s = getSettings();
  const r = l.routing?.[task] || {};
  const legacyFirst: Provider = l.routes?.[task] && l.routes[task] !== 'default' ? l.routes[task] : l.provider;
  const primary: Provider = r.primary && r.primary !== 'auto' ? r.primary : legacyFirst;
  const strategy: string = r.strategy || 'preferred';
  // `only`: a caller (e.g. a selected QC reviewer) asks for one specific provider — same gates, never a substitute.
  const order: Provider[] = (only ? [only] : [primary, ...((r.fallbacks as Provider[]) || []), ...(l.fallback ? PROVIDERS : [])]).filter((p, i, a) => REGISTRY[p] && a.indexOf(p) === i);
  const decisions: Decision[] = [];
  const primaryPaid = billing(primary) !== 'free';
  for (const p of order) {
    const d = (reason: string, eligible = false) => decisions.push({ provider: p, eligible, reason });
    if (REGISTRY[p].external && l.externalKill) { d('Paid AI kill switch is on'); continue; }
    if (!enabled(p)) { d('Not enabled'); continue; }
    const fb = freeOnlyBlock(p); if (fb) { d(fb); continue; }
    if (REGISTRY[p].key && !providerKey(p)) { d('No API key saved'); continue; }
    if (!modelFor(p)) { d('No model selected'); continue; }
    if (PRIVATE_TASK[task] && REGISTRY[p].external && cfg(p).allowPrivate === false) { d('Not permitted to process private content'); continue; }
    const cd = cooldown(p); if (cd) { d(cd.reason); continue; }
    const budget = cfg(p).budgetUsd;
    if (budget != null && billing(p) !== 'free' && monthSpend(p) >= budget) { d(`Provider budget $${budget} reached`); continue; }
    if (billing(p) !== 'free' && REGISTRY[p].external && monthSpend() >= s.runner.monthlyBudgetUsd) { d(`Overall AI budget $${s.runner.monthlyBudgetUsd} reached`); continue; }
    if (billing(p) !== 'free' && REGISTRY[p].external && storyId && storySpend(storyId) >= s.runner.perVideoBudgetUsd) { d(`Per-video budget $${s.runner.perVideoBudgetUsd} reached`); continue; }
    // Never silently move from a free primary to a paid (or unknown-cost) fallback.
    if (!only && p !== primary && !primaryPaid && billing(p) !== 'free' && !l.allowPaidFallback) { d('Paid fallback not allowed (primary is free)'); continue; }
    d(p === primary ? 'Primary' : 'Fallback', true);
  }
  let chain = decisions.filter(x => x.eligible).map(x => x.provider);
  if (strategy === 'cheapest') chain = [...chain].sort((a, b) => costRank(a) - costRank(b));
  return { chain, decisions, strategy };
}
/** Back-compat: provider order for a task. */
export const chainFor = (task: Task) => route(task).chain;

// ---------------------------------------------------------------- adapters
type CallOpts = { json?: boolean; system?: string; storyId?: string; temperature?: number; task?: Task; provider?: Provider };
type Result = { text: string; model: string; inTok: number | null; outTok: number | null; usd: number | null; ms: number };
class HttpError extends JobError { constructor(msg: string, cls: any, public status: number, public retryAfter: string | null) { super(msg, cls); } }

async function callOnce(p: Provider, messages: { role: string; content: string }[], opts: CallOpts, test = false): Promise<Result> {
  const def = REGISTRY[p] as Def, l = L();
  const blocked = freeOnlyBlock(p); if (blocked) throw new JobError(`${def.name}: ${blocked}`, 'permanent'); // last line of defence
  const model = modelFor(p);
  const timeout = (l.timeoutSec || 180) * 1000;
  const t0 = Date.now();
  if (def.kind === 'ollama') {
    const res = await fetch(`${l.ollamaUrl}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(Math.max(timeout, 600_000)),
      body: JSON.stringify({ model, messages, stream: false, think: false, ...(opts.json ? { format: 'json' } : {}), keep_alive: '10m', options: { temperature: opts.temperature ?? 0.7, num_ctx: 16384 } }) })
      .catch(e => { throw new JobError(`Ollama unreachable at ${l.ollamaUrl} (${e.message}). Start Ollama or route this task to another provider.`, 'transient'); });
    if (!res.ok) throw new HttpError(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status >= 500 ? 'transient' : 'permanent', res.status, null);
    const d = await res.json();
    return { text: d.message?.content || '', model, inTok: d.prompt_eval_count || 0, outTok: d.eval_count || 0, usd: 0, ms: Date.now() - t0 };
  }
  if (l.externalKill) throw new JobError('Paid AI kill switch is on — external providers are blocked', 'permanent');
  if (!test && !enabled(p)) throw new JobError(`${def.name} is not enabled in Settings → AI providers`, 'permanent');
  const key = providerKey(p);
  if (!key) throw new JobError(`${def.name} has no API key saved`, 'auth');
  let url: string, headers: Record<string, string>, body: any;
  if (def.kind === 'anthropic') {
    const system = [messages.find(m => m.role === 'system')?.content, opts.json ? 'Respond with a single valid JSON object and nothing else.' : ''].filter(Boolean).join('\n\n');
    url = `${def.base}/messages`; headers = { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
    body = { model, max_tokens: test ? 5 : 4096, temperature: opts.temperature ?? 0.7, ...(system ? { system } : {}), messages: messages.filter(m => m.role !== 'system') };
  } else {
    url = `${def.base}/chat/completions`; headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
    body = { model, messages, temperature: opts.temperature ?? 0.7, ...(test ? { max_tokens: 64 } : {}), ...(opts.json ? { response_format: { type: 'json_object' } } : {}) };
  }
  const res = await fetch(url, { method: 'POST', headers, signal: AbortSignal.timeout(timeout), body: JSON.stringify(body) })
    .catch(e => { throw new JobError(`${def.name} request failed: ${e.name === 'TimeoutError' ? `timed out after ${timeout / 1000}s` : e.message}`, 'transient'); });
  const txt = await res.text();
  if (!res.ok) throw new HttpError(`${def.name} ${res.status}: ${redact(txt).slice(0, 240)}`, res.status === 429 || res.status >= 500 ? 'transient' : res.status === 401 || res.status === 403 ? 'auth' : 'permanent', res.status, res.headers.get('retry-after'));
  const d = JSON.parse(txt);
  const text = def.kind === 'anthropic' ? (d.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('') : d.choices?.[0]?.message?.content || '';
  const inTok = def.kind === 'anthropic' ? d.usage?.input_tokens ?? null : d.usage?.prompt_tokens ?? null;
  const outTok = def.kind === 'anthropic' ? d.usage?.output_tokens ?? null : d.usage?.completion_tokens ?? null;
  const pr = priceOf(p, model);
  const usd = billing(p) === 'free' ? 0 : pr && inTok != null && outTok != null ? (inTok * pr[0] + outTok * pr[1]) / 1e6 : null;
  return { text, model, inTok, outTok, usd, ms: Date.now() - t0 };
}

/** Route, retry (transient only, bounded backoff), fall back, record usage + the routing decision. */
export async function llm(prompt: string, opts: CallOpts = {}): Promise<string> {
  const l = L();
  const task = opts.task || 'script';
  const messages = [...(opts.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: prompt }];
  const plan = route(task, opts.storyId, opts.provider);
  // Measured before any cache is built: identical requests share a hash (see duplicateCalls).
  const promptHash = createHash('sha256').update(JSON.stringify([task, messages, !!opts.json])).digest('hex').slice(0, 16);
  const routeNote = plan.decisions.map(d => `${d.provider}: ${d.reason}`).join('; ');
  if (!plan.chain.length) {
    const msg = `No eligible AI provider for ${task} — ${routeNote}`;
    docs.put('spend', { storyId: opts.storyId, provider: 'none', model: null, task, usd: 0, tokens: 0, ok: false, error: msg, route: plan.decisions });
    // Only cooling down (rate limits, a burst of failures): wait for the first provider to come back — not a failure.
    const back = plan.decisions.map(d => cooldown(d.provider)).filter((c, i) => c && plan.decisions[i].reason === c.reason).map(c => c.until).sort()[0];
    if (back) throw new JobError(`${msg} — retrying when the first cooldown ends (${back})`, 'transient', back);
    throw new JobError(msg, 'permanent'); // a configuration problem: the story is blocked with this reason; the owner is notified
  }
  const errors: string[] = [];
  for (const p of plan.chain) {
    for (let attempt = 0; attempt <= (l.maxRetries ?? 2); attempt++) {
      try {
        const r = await callOnce(p, messages, opts);
        docs.put('spend', { storyId: opts.storyId, provider: p, model: r.model, task, promptHash, usd: r.usd, billing: billing(p), tokens: (r.inTok || 0) + (r.outTok || 0), inputTokens: r.inTok, outputTokens: r.outTok, latencyMs: r.ms, ok: true, fallback: errors.length > 0, route: plan.decisions, strategy: plan.strategy });
        const budget = getSettings().runner.monthlyBudgetUsd;
        if (r.usd && monthSpend() >= budget * 0.8) events.log('warn', 'ai', `AI spend this month is $${monthSpend().toFixed(2)} of the $${budget} budget`);
        return r.text;
      } catch (e: any) {
        const cls = e instanceof JobError ? e.errorClass : 'transient';
        errors.push(`${p}: ${e.message}`);
        docs.put('spend', { storyId: opts.storyId, provider: p, model: modelFor(p), task, usd: 0, tokens: 0, latencyMs: null, ok: false, error: redact(String(e.message)).slice(0, 300) });
        noteFailure(p, e instanceof HttpError ? e.status : null, e instanceof HttpError ? e.retryAfter : null);
        if (cls !== 'transient' || attempt === (l.maxRetries ?? 2) || cooldown(p)) break;
        await new Promise(r => setTimeout(r, Math.min(20_000, 1500 * 2 ** attempt)));
      }
    }
  }
  const last = errors[errors.length - 1] || 'no provider available';
  const msg = errors.length > 1 ? `All providers failed — ${errors.join(' | ')}` : last;
  // A rate limit is temporary even when its message mentions keys or billing: wait for the first cooldown to end.
  if (errors.some(e => /\b429\b|rate.?limit/i.test(e))) throw new JobError(msg, 'transient', plan.chain.map(p => cooldown(p)?.until).filter(Boolean).sort()[0] as string | undefined);
  throw new JobError(msg, /auth|key|enabled|budget/i.test(last) ? 'permanent' : 'transient');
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

/** Two separate checks: credentials (model list accepted) and a real inference (tiny completion). Cached as health. */
export async function testProvider(p: Provider) {
  const t0 = Date.now();
  const out: any = { provider: p, at: new Date().toISOString(), configured: !REGISTRY[p].key || !!providerKey(p), enabled: enabled(p), model: modelFor(p) };
  try {
    if (!out.configured) { out.credentials = 'missing'; throw new Error('No API key saved'); }
    try { out.models = await listModels(p); out.credentials = 'valid'; } catch (e: any) { out.credentials = /40[13]/.test(e.message) ? 'invalid' : 'unverified'; out.modelsError = redact(String(e.message)).slice(0, 200); if (out.credentials === 'invalid') throw e; }
    if (!out.model) throw new Error('Choose a model first');
    // Never spend money to test: a provider that free-only mode blocks gets the (free) key check only.
    const fb = freeOnlyBlock(p); if (fb) { out.inference = 'skipped'; out.ok = out.credentials === 'valid'; out.status = 'free_only_blocked'; out.note = `${fb}; credentials checked via the model list only (no paid request)`; out.latencyMs = Date.now() - t0; kv.set(`provider_health_${p}`, out); return out; }
    out.modelAvailable = out.models ? (out.models.includes(out.model) || out.models.includes(`models/${out.model}`)) : null;
    const r = await callOnce(p, [{ role: 'user', content: 'Reply with the single word OK.' }], { temperature: 0 }, true);
    if (r.usd) docs.put('spend', { provider: p, model: r.model, task: 'connection-test', usd: r.usd, tokens: (r.inTok || 0) + (r.outTok || 0), latencyMs: r.ms, ok: true });
    out.inference = /ok/i.test(r.text) ? 'ok' : 'unexpected'; out.ok = out.inference === 'ok'; out.reply = String(r.text).slice(0, 40); out.latencyMs = Date.now() - t0; out.status = out.ok ? 'connected' : 'degraded';
  } catch (e: any) { out.ok = false; out.inference = out.inference || 'failed'; out.status = out.configured ? 'failed' : 'not_configured'; out.error = redact(String(e.message)).slice(0, 300); out.latencyMs = Date.now() - t0; }
  kv.set(`provider_health_${p}`, out);
  return out;
}

export async function listModels(p: Provider): Promise<string[]> {
  const def = REGISTRY[p] as Def, l = L();
  if (def.kind === 'ollama') { const r = await fetch(`${l.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) }); return (await r.json()).models.map((m: any) => m.name); }
  const key = providerKey(p);
  if (!key) return [];
  const headers: Record<string, string> = def.kind === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` };
  const r = await fetch(`${def.base}/models`, { headers, signal: AbortSignal.timeout(15000) });
  const txt = await r.text();
  if (!r.ok) throw new Error(`${def.name} ${r.status}: ${redact(txt).slice(0, 200)}`);
  return (JSON.parse(txt).data || []).map((m: any) => String(m.id).replace(/^models\//, '')).sort();
}

export function providerOverview() {
  const spend = docs.list('spend').filter(s => s.createdAt.startsWith(month()));
  return PROVIDERS.map(p => {
    const def = REGISTRY[p] as Def;
    const rows = spend.filter(s => s.provider === p);
    const ok = rows.filter(r => r.ok !== false);
    const prod = ok.filter(r => (TASKS as readonly string[]).includes(r.task)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const unknownCost = ok.some(r => r.usd == null);
    const c = cfg(p);
    return {
      id: p, name: def.name, kind: def.kind, external: def.external, pricing: def.pricing, free: def.free, keyUrl: def.keyUrl, vision: def.vision, keyName: def.key,
      configured: !def.key || !!providerKey(p), enabled: enabled(p), model: modelFor(p), defaultModel: def.defaultModel, billing: billing(p),
      allowPrivate: p === 'ollama' ? true : c.allowPrivate !== false, budgetUsd: c.budgetUsd ?? null, cooldown: cooldown(p),
      health: kv.get(`provider_health_${p}`, null as any), production: prod ? { task: prod.task, at: prod.createdAt } : null,
      usage: { calls: ok.length, failures: rows.length - ok.length, tokens: ok.reduce((a, r) => a + (r.tokens || 0), 0), usd: billing(p) === 'free' ? 0 : unknownCost ? null : +ok.reduce((a, r) => a + (r.usd || 0), 0).toFixed(4), avgLatencyMs: ok.filter(r => r.latencyMs).length ? Math.round(ok.reduce((a, r) => a + (r.latencyMs || 0), 0) / ok.filter(r => r.latencyMs).length) : null },
    };
  });
}

/** Recent routing decisions (which provider/model handled each task, and why). */
/** How many successful AI calls repeated an identical earlier request, and what they cost — the evidence for (or
 *  against) a response cache. */
export function duplicateCalls(days = 7, now = Date.now()) {
  const calls = docs.list('spend').filter(s => s.ok && s.promptHash && now - Date.parse(s.createdAt) < days * 864e5);
  const seen = new Set<string>(); let duplicates = 0, usd = 0, tokens = 0;
  for (const c of [...calls].reverse()) { if (seen.has(c.promptHash)) { duplicates++; usd += c.usd || 0; tokens += c.tokens || 0; } seen.add(c.promptHash); }
  return { days, calls: calls.length, duplicates, rate: calls.length ? +(duplicates / calls.length).toFixed(3) : 0, wastedUsd: +usd.toFixed(4), wastedTokens: tokens };
}

export function recentDecisions(limit = 25) {
  return docs.list('spend').filter(s => (TASKS as readonly string[]).includes(s.task)).slice(0, limit).map(s => ({ at: s.createdAt, task: s.task, storyId: s.storyId || null, provider: s.provider, model: s.model, ok: s.ok !== false, fallback: !!s.fallback, usd: s.usd ?? null, error: s.error || null, route: s.route || null }));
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

/** One image + question to a vision-capable cloud provider (QC frame review). Same gates as text: enabled, key,
 *  private-content permission (unpublished frames are private), budgets, kill switch. Returns parsed JSON. */
export async function visionJson(p: Provider, prompt: string, jpegB64: string, storyId?: string): Promise<any> {
  const def = REGISTRY[p] as Def, l = L(), s = getSettings();
  if (!def.vision || def.kind === 'ollama') throw new JobError(`${def.name} is not a cloud vision provider`, 'permanent');
  if (l.externalKill) throw new JobError('Paid AI kill switch is on — external providers are blocked', 'permanent');
  if (!enabled(p)) throw new JobError(`${def.name} is not enabled`, 'permanent');
  const fb = freeOnlyBlock(p); if (fb) throw new JobError(`${def.name}: ${fb}`, 'permanent');
  if (cfg(p).allowPrivate === false) throw new JobError(`${def.name} is not permitted to process private content (unpublished video frames)`, 'permanent');
  if (billing(p) !== 'free' && monthSpend() >= s.runner.monthlyBudgetUsd) throw new JobError('Overall AI budget reached', 'permanent');
  const key = providerKey(p); if (!key) throw new JobError(`${def.name} has no API key saved`, 'auth');
  const model = modelFor(p), t0 = Date.now();
  const isA = def.kind === 'anthropic';
  const body = isA
    ? { model, max_tokens: 600, temperature: 0, system: 'Respond with a single valid JSON object and nothing else.', messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpegB64 } }, { type: 'text', text: prompt }] }] }
    : { model, temperature: 0, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpegB64}` } }] }] };
  const res = await fetch(isA ? `${def.base}/messages` : `${def.base}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout((l.timeoutSec || 180) * 1000),
    headers: isA ? { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  const txt = await res.text();
  if (!res.ok) { noteFailure(p, res.status, res.headers.get('retry-after')); docs.put('spend', { storyId, provider: p, model, task: 'qc-vision', usd: 0, tokens: 0, ok: false, error: redact(txt).slice(0, 200) }); throw new JobError(`${def.name} vision ${res.status}: ${redact(txt).slice(0, 200)}`, res.status === 429 || res.status >= 500 ? 'transient' : 'permanent'); }
  const d = JSON.parse(txt);
  const text = isA ? (d.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('') : d.choices?.[0]?.message?.content || '';
  const inTok = isA ? d.usage?.input_tokens : d.usage?.prompt_tokens, outTok = isA ? d.usage?.output_tokens : d.usage?.completion_tokens;
  const pr = priceOf(p, model);
  docs.put('spend', { storyId, provider: p, model, task: 'qc-vision', billing: billing(p), usd: billing(p) === 'free' ? 0 : pr && inTok != null && outTok != null ? (inTok * pr[0] + outTok * pr[1]) / 1e6 : null, tokens: (inTok || 0) + (outTok || 0), latencyMs: Date.now() - t0, ok: true });
  const m = text.match(/\{[\s\S]*\}/);
  return JSON.parse(m ? m[0] : text);
}
