// 0.8.0: provider registry + routing engine, Anthropic adapter, cloud vision, Autonomous Mode, health watch, acceptance.
// All provider APIs here are deterministic local MOCKS (no real accounts); live verification is reported separately.
import { DATA } from './env';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { mkdtempSync } from 'node:fs';
import { spawn, ChildProcess } from 'node:child_process';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

void DATA;
const seen: { path: string; headers: any; body: any }[] = [];
let mode: Record<string, string> = {};
const server = http.createServer((req, res) => {
  let b = ''; req.on('data', d => (b += d)); req.on('end', () => {
    const u = new URL(req.url!, 'http://x'); const body = b ? JSON.parse(b) : null;
    seen.push({ path: u.pathname, headers: req.headers, body });
    const json = (code: number, o: any, h: any = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
    const [, prov] = u.pathname.split('/');
    const m = mode[prov] || 'ok';
    if (m === '401') return json(401, { error: { message: 'invalid api key gsk_abcdefghijklmnopqrst' } });
    if (m === '429') return json(429, { error: { message: 'rate limited' } }, { 'retry-after': '120' });
    if (u.pathname.endsWith('/models')) return m === 'models401' ? json(401, {}) : json(200, { data: [{ id: 'm1' }, { id: 'm2' }] });
    if (prov === 'anthropic' && u.pathname.endsWith('/messages')) {
      if (req.headers['x-api-key'] !== 'sk-ant-test-key-123456' || req.headers['anthropic-version'] !== '2023-06-01') return json(401, { error: 'bad headers' });
      const isVision = Array.isArray(body.messages[0].content);
      return json(200, { content: [{ type: 'text', text: isVision ? '{"matches_subject":true,"is_toy_or_scale_model":false,"object_type":"car","description":"a car","quality_issues":[]}' : body.max_tokens === 5 ? 'OK' : '{"from":"claude"}' }], usage: { input_tokens: 100, output_tokens: 50 } });
    }
    if (u.pathname.endsWith('/chat/completions')) {
      const isVision = Array.isArray(body.messages[0].content);
      const text = m === 'garbage' ? 'nope' : isVision ? '{"matches_subject":false,"is_toy_or_scale_model":true,"object_type":"toy","description":"model car","quality_issues":["blur"]}' : body.max_tokens === 5 ? 'OK' : `{"from":"${prov}"}`;
      return json(200, { choices: [{ message: { content: text } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } });
    }
    json(404, {});
  });
});

let m: any;
const procs: ChildProcess[] = [];
before(async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const p of ['gemini', 'groq', 'cerebras', 'openrouter', 'nvidia', 'mistral', 'deepseek', 'together', 'openai', 'anthropic']) process.env[`LV_${p.toUpperCase()}_BASE`] = `${base}/${p}`;
  Object.assign(process.env, { GROQ_API_KEY: 'gsk_test_key_1234567890', GEMINI_API_KEY: 'AIza-test-gemini-key', ANTHROPIC_API_KEY: 'sk-ant-test-key-123456', DEEPSEEK_API_KEY: 'deepseek-test-key-1234' });
  m = { ...(await import('../src/server/db')), ...(await import('../src/server/settings')), ...(await import('../src/server/llm')), ...(await import('../src/server/autonomy')), ...(await import('../src/server/acceptance')), ...(await import('../src/server/runner')) };
  m.updateSettings({ llm: { freeOnly: false } }); // these tests exercise the paid-provider paths (budgets, fallbacks)
  m.updateSettings({ notifications: { native: false }, llm: { ollamaUrl: `${base}/ollama-down`, maxRetries: 0 } });
});
after(() => { server.close(); for (const p of procs) p.kill('SIGKILL'); });

test('registry: 11 providers behind 3 adapters; keys never leave the server; unknown price stays null', () => {
  assert.equal(m.PROVIDERS.length, 11);
  for (const id of ['ollama', 'gemini', 'groq', 'cerebras', 'openrouter', 'nvidia', 'mistral', 'deepseek', 'together', 'openai', 'anthropic']) assert.ok(m.REGISTRY[id], id);
  const ov = m.providerOverview();
  assert.ok(ov.every((p: any) => !JSON.stringify(p).includes('gsk_test_key') && !JSON.stringify(p).includes('sk-ant-test')), 'no key material in overview');
  assert.equal(ov.find((p: any) => p.id === 'openrouter').model, '', 'OpenRouter has no assumed model — owner must choose');
});

test('test: credentials and inference are verified separately and honestly', async () => {
  mode = { groq: 'models401' };
  const bad = await m.testProvider('groq');
  assert.equal(bad.credentials, 'invalid'); assert.equal(bad.ok, false);
  mode = {};
  const ok = await m.testProvider('anthropic');
  assert.equal(ok.credentials, 'valid'); assert.equal(ok.inference, 'ok'); assert.equal(ok.status, 'connected');
  const call = seen.filter(s => s.path === '/anthropic/messages').pop()!;
  assert.equal(call.headers['x-api-key'], 'sk-ant-test-key-123456'); assert.equal(call.headers['anthropic-version'], '2023-06-01');
  mode = { gemini: 'garbage' };
  const odd = await m.testProvider('gemini');
  assert.equal(odd.inference, 'unexpected'); assert.equal(odd.ok, false, 'a reply that is not OK is not a pass');
  mode = {};
  assert.equal((await m.testProvider('mistral')).credentials, 'missing');
});

test('routing: privacy gate, paid-fallback gate, cheapest ordering, decision log', async () => {
  m.updateSettings({ llm: { enabled: { groq: true, anthropic: true, deepseek: true }, providers: { groq: { billing: 'free', allowPrivate: false }, anthropic: { billing: 'paid' }, deepseek: { billing: 'paid' } }, routing: { script: { primary: 'groq', fallbacks: ['anthropic'] }, research: { primary: 'groq', fallbacks: ['anthropic'] } } } });
  // script is private: groq is not permitted → skipped; anthropic is a paid fallback from a free primary → refused by default.
  const r = m.route('script');
  assert.deepEqual(r.chain, []);
  assert.match(r.decisions.find((d: any) => d.provider === 'groq').reason, /private/);
  assert.match(r.decisions.find((d: any) => d.provider === 'anthropic').reason, /Paid fallback not allowed/);
  await assert.rejects(m.llm('x', { task: 'script', storyId: 'blk' }), /No eligible AI provider for script/);
  assert.ok(m.docs.list('spend', 'blk').some((s: any) => s.provider === 'none' && s.route), 'the blocker is recorded with every reason');
  // research is public: groq runs.
  assert.deepEqual(m.route('research').chain, ['groq']);
  assert.equal(await m.llm('x', { task: 'research', storyId: 'r1', json: true }), '{"from":"groq"}');
  m.updateSettings({ llm: { allowPaidFallback: true, providers: { groq: { allowPrivate: true } }, routing: { package: { primary: 'anthropic', fallbacks: ['groq', 'deepseek'], strategy: 'cheapest' } } } });
  assert.deepEqual(m.route('package').chain.slice(0, 2), ['groq', 'anthropic'], 'cheapest: free first, then known price, unknown price last');
  const out = JSON.parse(await m.llm('x', { task: 'package', storyId: 'p1', json: true }));
  assert.equal(out.from, 'groq');
  const dec = m.recentDecisions(5).find((d: any) => d.storyId === 'p1');
  assert.equal(dec.provider, 'groq'); assert.equal(dec.usd, 0, 'free billing records $0'); assert.ok(dec.route.length >= 2);
});

test('routing: 429 puts the provider in cooldown (Retry-After honoured) and the next eligible provider takes over', async () => {
  mode = { groq: '429' };
  m.updateSettings({ llm: { routing: { research: { primary: 'groq', fallbacks: ['anthropic'], strategy: 'preferred' } } } });
  const txt = await m.llm('x', { task: 'research', storyId: 'cd1', json: true });
  assert.equal(JSON.parse(txt).from, 'claude');
  const cd = m.kv.get('provider_cooldown_groq', null);
  assert.match(cd.reason, /429/); assert.ok(Date.parse(cd.until) - Date.now() > 100_000, 'Retry-After 120 s honoured');
  assert.match(m.route('research').decisions.find((d: any) => d.provider === 'groq').reason, /Rate limited/);
  mode = {}; m.kv.set('provider_cooldown_groq', null);
});

test('budgets and kill switch: per-provider budget, overall budget, kill switch all exclude paid providers', async () => {
  m.updateSettings({ llm: { providers: { anthropic: { budgetUsd: 0 } }, routing: { analysis: { primary: 'anthropic' } } } });
  assert.match(m.route('analysis').decisions[0].reason, /Provider budget/);
  m.updateSettings({ llm: { providers: { anthropic: { budgetUsd: 50 } }, externalKill: true } });
  assert.match(m.route('analysis').decisions[0].reason, /kill switch/);
  m.updateSettings({ llm: { externalKill: false } });
  assert.deepEqual(m.route('analysis').chain, ['anthropic']);
});

test('cloud vision QC: OpenAI-compatible image_url and Anthropic image blocks, with privacy gate', async () => {
  const g = await m.visionJson('gemini', 'q', 'AAAA', 'v1').catch((e: any) => e);
  assert.match(String(g.message || ''), /not enabled/, 'gemini must be enabled first');
  m.updateSettings({ llm: { enabled: { gemini: true } } });
  const out = await m.visionJson('gemini', 'q', 'AAAA', 'v1');
  assert.equal(out.is_toy_or_scale_model, true);
  const sent = seen.filter(s => s.path === '/gemini/chat/completions').pop()!;
  assert.equal(sent.body.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,AAAA');
  const a = await m.visionJson('anthropic', 'q', 'AAAA', 'v1');
  assert.equal(a.matches_subject, true);
  assert.equal(seen.filter(s => s.path === '/anthropic/messages').pop()!.body.messages[0].content[0].source.data, 'AAAA');
  m.updateSettings({ llm: { providers: { anthropic: { allowPrivate: false } } } });
  await assert.rejects(m.visionJson('anthropic', 'q', 'AAAA'), /private content/);
  await assert.rejects(m.visionJson('groq', 'q', 'AAAA'), /not a cloud vision provider/);
});

test('Autonomous Mode: blockers refuse enabling; enabling starts the runner, never touches publishing; disabling pauses', async () => {
  m.updateSettings({ llm: { provider: 'ollama', routing: { research: { primary: 'auto' }, script: { primary: 'auto' }, package: { primary: 'auto' }, analysis: { primary: 'auto' } } } });
  // Ollama is unreachable in this test, but route() checks configuration, not reachability → AI items ok.
  m.updateSettings({ llm: { enabled: { groq: false, anthropic: false, gemini: false } } });
  const c = await m.autonomyChecklist();
  assert.ok(c.items.some((i: any) => i.id === 'where' && /On this Mac/.test(i.detail)), 'says plainly it runs on the Mac');
  const pubBefore = JSON.stringify(m.getSettings().publishing);
  if (c.blockers) await assert.rejects(m.setAutonomy(true), /Cannot enable Autonomous Mode/);
  else {
    const on = await m.setAutonomy(true, 'manual');
    assert.equal(on.enabled, true); assert.equal(m.getSettings().runner.state, 'running');
    assert.equal(JSON.stringify(m.getSettings().publishing), pubBefore, 'publishing permissions unchanged');
    const off = await m.setAutonomy(false);
    assert.equal(off.enabled, false); assert.equal(m.getSettings().runner.state, 'paused');
  }
  // Force a blocker: route every task to a provider with no key.
  m.updateSettings({ llm: { routing: { script: { primary: 'mistral' } } } });
  await assert.rejects(m.setAutonomy(true), /AI for script/);
  m.updateSettings({ llm: { routing: { script: { primary: 'auto' } } } });
});

test('health watch: an offline worker raises exactly one alert per incident', async () => {
  m.docs.put('worker', { id: 'cloud-worker-x', name: 'Cloud worker X', type: 'local', status: 'online', lastSeen: new Date(Date.now() - 10 * 60_000).toISOString() });
  await m.healthWatch(); await m.healthWatch();
  const alerts = m.docs.list('notification').filter((n: any) => /Cloud worker X/.test(n.message));
  assert.equal(alerts.length, 1, 'no alert storm');
  m.docs.put('worker', { id: 'cloud-worker-x', lastSeen: new Date().toISOString() });
  await m.healthWatch();
  assert.equal(m.kv.get('alert_worker_cloud-worker-x', null), null, 'incident cleared when the worker returns');
});

test('acceptance: a desktop run can never claim Mac-off; Mac activity and missing stages are reported', async () => {
  const st = m.startAcceptance('Acceptance test story');
  await assert.rejects(async () => m.startAcceptance(), /already in progress/);
  let r = await m.evaluateAcceptance(st.id);
  assert.equal(r.verdict, 'RUNNING'); assert.equal(r.checks.serverRole, false);
  for (const k of ['research', 'script', 'voice', 'footage', 'render', 'package', 'qc']) {
    m.jobs.enqueue(st.id, k); const j = m.jobs.claim('local-test-mac', [k], 'local'); m.jobs.finish(j.id, 'local-test-mac');
  }
  r = await m.evaluateAcceptance(st.id);
  assert.notEqual(r.verdict, 'PASS_MAC_OFF');
  assert.equal(r.checks.noMacWorkerActivity, false);
  assert.ok(r.macJobs.length >= 7);
});

test('first boot of a cloud deployment routes AI to free cloud providers and leaves publishing untouched', async () => {
  const data = mkdtempSync(path.join(os.tmpdir(), 'lv-clouddef-'));
  const port = await new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.cjs')], { env: { ...process.env, LV_DATA_DIR: data, LV_PORT: String(port), LV_NO_LOOPS: '1', LV_UI_DIR: '/nonexistent', LV_CLOUD_DEFAULTS: '1', LV_ROLE: 'web', GEMINI_API_KEY: 'AIza-x', GROQ_API_KEY: 'gsk_xxxxxxxxxxxxxxxx' }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p);
  await new Promise<void>((res, rej) => { p.stdout!.on('data', d => /LV_READY/.test(String(d)) && res()); p.on('exit', c => rej(new Error(`exit ${c}`))); });
  const s = await (await fetch(`http://127.0.0.1:${port}/api/settings`)).json();
  assert.equal(s.llm.provider, 'gemini'); assert.equal(s.llm.enabled.gemini, true); assert.equal(s.llm.enabled.groq, true);
  assert.deepEqual(s.llm.routing.script, { primary: 'gemini', fallbacks: ['groq'] });
  assert.equal(s.qc.visionProvider, 'gemini'); assert.equal(s.cloud.mode, 'cloud');
  assert.equal(s.publishing.mode, 'dry_run'); assert.equal(s.publishing.privacy, 'private'); assert.equal(s.publishing.maxUploadsPerDay, 100);
  assert.equal(s.runner.state, 'paused', 'nothing starts by itself');
});

test('free-only mode (default) never routes to a paid or unconfirmed-cost cloud provider, even as primary', () => {
  m.updateSettings({ llm: { freeOnly: true, enabled: { groq: true, anthropic: true }, providers: { groq: { billing: 'free' }, anthropic: { billing: 'paid' }, openrouter: { billing: 'free', model: 'google/gemini-2.5-pro' } }, routing: { script: { primary: 'anthropic', fallbacks: ['openrouter', 'groq'] } } } });
  const r = m.route('script');
  assert.ok(!r.chain.includes('anthropic') && !r.chain.includes('openrouter'), r.chain.join());
  assert.match(r.decisions.find((d: any) => d.provider === 'anthropic').reason, /Free-only/);
  assert.equal(m.billing('openrouter'), 'paid', 'an OpenRouter model without :free is paid whatever the label says');
  m.updateSettings({ llm: { freeOnly: false } });
});

test('brand voice: banned phrases match whole words only ("AI" is not found inside "air‑suspended")', async () => {
  const { analyzeScript } = await import('../src/server/text');
  const run = (t: string) => analyzeScript({ hook: 'Why?', sections: [{ narration: t }], ending: '' }, { bannedPhrases: ['Ai', 'game changer'], verifiedText: '' }).banned;
  assert.deepEqual(run('An air‑suspended chassis, said the chair.'), []);
  assert.deepEqual(run('Built by AI, a true Game Changer.'), ['Ai', 'game changer']);
});
