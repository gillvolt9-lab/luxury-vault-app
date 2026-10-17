// LLM access: local Ollama by default (free), OpenAI optional. Tracks estimated spend.
import { getSettings } from './settings';
import { getSecret } from './secrets';
import { docs } from './db';

// USD per 1M tokens (input, output) — estimates for budget enforcement only.
const OPENAI_PRICES: Record<string, [number, number]> = { 'gpt-4o-mini': [0.15, 0.6], 'gpt-4o': [2.5, 10] };

export function monthSpend(): number {
  const month = new Date().toISOString().slice(0, 7);
  return docs.list('spend').filter(s => s.createdAt.startsWith(month)).reduce((a, s) => a + (s.usd || 0), 0);
}
export function storySpend(storyId: string) { return docs.list('spend', storyId).reduce((a, s) => a + (s.usd || 0), 0); }

export async function llm(prompt: string, opts: { json?: boolean; system?: string; storyId?: string; temperature?: number } = {}): Promise<string> {
  const s = getSettings();
  const messages = [...(opts.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: prompt }];
  if (s.llm.provider === 'openai') {
    const key = getSecret('OPENAI_API_KEY');
    if (!key) throw new Error('OpenAI selected but OPENAI_API_KEY is not configured');
    if (monthSpend() >= s.runner.monthlyBudgetUsd) throw new Error('Monthly AI budget reached; paid generation blocked');
    if (opts.storyId && storySpend(opts.storyId) >= s.runner.perVideoBudgetUsd) throw new Error('Per-video AI budget reached');
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: s.llm.openaiModel, messages, temperature: opts.temperature ?? 0.7, ...(opts.json ? { response_format: { type: 'json_object' } } : {}) }),
    });
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const [pi, po] = OPENAI_PRICES[s.llm.openaiModel] || [5, 15];
    const usd = (data.usage.prompt_tokens * pi + data.usage.completion_tokens * po) / 1e6;
    docs.put('spend', { storyId: opts.storyId, provider: 'openai', model: s.llm.openaiModel, usd, tokens: data.usage.total_tokens });
    return data.choices[0].message.content || '';
  }
  const res = await fetch(`${s.llm.ollamaUrl}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: s.llm.model, messages, stream: false, think: false, ...(opts.json ? { format: 'json' } : {}), keep_alive: '10m', options: { temperature: opts.temperature ?? 0.7, num_ctx: 16384 } }),
    signal: AbortSignal.timeout(600_000),
  }).catch(e => { throw new Error(`Ollama unreachable at ${s.llm.ollamaUrl} (${e.message}). Start Ollama or switch provider in Settings.`); });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  docs.put('spend', { storyId: opts.storyId, provider: 'ollama', model: s.llm.model, usd: 0, tokens: (data.prompt_eval_count || 0) + (data.eval_count || 0) });
  return data.message?.content || '';
}

export async function llmJson<T = any>(prompt: string, opts: { system?: string; storyId?: string; temperature?: number } = {}): Promise<T> {
  const raw = await llm(prompt, { ...opts, json: true });
  try { return JSON.parse(raw); }
  catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Model returned invalid JSON');
  }
}

export async function llmStatus() {
  const s = getSettings();
  if (s.llm.provider === 'openai') return { provider: 'openai', ok: !!getSecret('OPENAI_API_KEY'), model: s.llm.openaiModel, models: Object.keys(OPENAI_PRICES) };
  try {
    const r = await fetch(`${s.llm.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2000) });
    const models = (await r.json()).models.map((m: any) => m.name);
    return { provider: 'ollama', ok: models.includes(s.llm.model), model: s.llm.model, models, error: models.includes(s.llm.model) ? null : `Model ${s.llm.model} not pulled` };
  } catch (e: any) { return { provider: 'ollama', ok: false, model: s.llm.model, models: [], error: 'Ollama not reachable' }; }
}
