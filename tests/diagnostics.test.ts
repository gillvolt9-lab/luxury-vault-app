// Self-diagnosis: stalled queues with their real cause, failure clusters, expired/missing artifacts — read-only findings.
import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
void DATA;
import { docs, jobs } from '../src/server/db';
import { updateSettings, getSettings } from '../src/server/settings';
import { diagnostics, errorKey } from '../src/server/diagnostics';

const failJob = (storyId: string, kind: string, error: string) => {
  jobs.enqueue(storyId, kind, { priority: 10, maxAttempts: 1 });
  const j = jobs.claim('test-worker', [kind], 'local')!;
  assert.equal(j.story_id, storyId);
  jobs.fail(j.id, error, 'permanent', 'test-worker');
};

test('errorKey groups the same failure across stories and numbers', () => {
  assert.equal(errorKey('ffmpeg exited 221: [libx264 @ 0x7c2b] kb/s:100.80 | Conversion failed!'), errorKey('ffmpeg exited 221: [libx264 @ 0x78a1] kb/s:1716.36 | Conversion failed!'));
  assert.notEqual(errorKey('ffmpeg exited 1: Invalid data'), errorKey('Orpheus narration failed'));
});

test('a queue held by the daily render cap is reported with the cause and the fix', () => {
  const prev = getSettings().cloud.maxRendersPerDay;
  updateSettings({ cloud: { maxRendersPerDay: 0 } } as any);
  const st = docs.put('story', { status: 'in_production', title: 'Diag stall' });
  jobs.enqueue(st.id, 'render');
  assert.ok(!diagnostics().findings.some(f => f.id === 'stall_render'), 'a fresh job is not a stall');
  const later = diagnostics(Date.now() + 30 * 60_000).findings.find(f => f.id === 'stall_render');
  assert.ok(later, 'held for 30 min → reported');
  assert.match(later!.detail, /daily render cap/); assert.match(later!.fix, /render cap/);
  for (const j of jobs.list({ storyId: st.id })) jobs.cancel(j.id);
  updateSettings({ cloud: { maxRendersPerDay: prev } } as any);
});

test('the same error failing three times in 24 h is a critical cluster; twice is not', () => {
  const ids = [1, 2, 3].map(i => docs.put('story', { status: 'blocked', title: `Diag cluster ${i}` }).id);
  failJob(ids[0], 'package', 'Thumbnail text 12 overflowed at 0x1f'); failJob(ids[1], 'package', 'Thumbnail text 40 overflowed at 0x9a');
  assert.ok(!diagnostics().findings.some(f => f.id.startsWith('cluster_package')));
  failJob(ids[2], 'package', 'Thumbnail text 7 overflowed at 0x22');
  const c = diagnostics().findings.find(f => f.id.startsWith('cluster_package'));
  assert.equal(c?.severity, 'critical'); assert.match(c!.title, /3×/);
});

test('a story awaiting approval whose render file is gone is critical; publish blocks are surfaced', () => {
  const gone = docs.put('story', { status: 'awaiting_approval', title: 'Diag missing render', renders: [{ version: 1, file: 'stories/nope/render-v1.mp4' }] });
  const pub = docs.put('story', { status: 'blocked', blockedStage: 'publish', blockedReason: 'YouTube quota exceeded', title: 'Diag publish' });
  const f = diagnostics().findings;
  assert.equal(f.find(x => x.id === `media_${gone.id}`)?.severity, 'critical');
  assert.match(f.find(x => x.id === `publish_${pub.id}`)!.detail, /quota/);
  assert.equal(diagnostics().ok, false);
  assert.equal(docs.get('story', gone.id)!.status, 'awaiting_approval', 'diagnosis never changes state');
});

test('duplicate AI calls are measured from logged prompt hashes (evidence for a cache, not a guess)', async () => {
  const { duplicateCalls } = await import('../src/server/llm');
  const before = duplicateCalls();
  for (const h of ['aa', 'aa', 'aa', 'bb']) docs.put('spend', { provider: 'groq', task: 'script', ok: true, promptHash: `dup-${h}`, usd: 0.01, tokens: 100 });
  docs.put('spend', { provider: 'groq', task: 'script', ok: false, promptHash: 'dup-aa', usd: 0, tokens: 0 });
  const d = duplicateCalls();
  assert.equal(d.calls - before.calls, 4); assert.equal(d.duplicates - before.duplicates, 2, 'two repeats of aa; failures do not count');
  assert.ok(Math.abs(d.wastedUsd - before.wastedUsd - 0.02) < 1e-9);
});

test('footage probe: counts sharp, cleared, exact pictures; a Commons outage never blocks a story', async () => {
  const { footageProbe } = await import('../src/server/pipeline');
  const pic = (title: string, w = 2000, license = 'CC BY 4.0') => ({ title, description: '', width: w, height: Math.round(w * 0.6), license });
  assert.equal((await footageProbe('Zorblax Hypercar (2026)', async () => [pic('Zorblax Hypercar front'), pic('Zorblax Hypercar side', 500), pic('Some other car')] as any)).usable, 1, 'only the sharp exact one');
  assert.deepEqual(await footageProbe('Zorblax Hypercar', async () => [pic('Zorblax logo on a cap')] as any), { usable: 0, library: 0, commons: 0, searched: true });
  assert.equal((await footageProbe('Zorblax Hypercar', async () => { throw new Error('Commons 503'); })).searched, false);
  docs.put('asset', { type: 'image', source: 'upload', rights: 'cleared', title: 'Quolith Tourbillon studio shot', tags: [] });
  assert.equal((await footageProbe('Quolith Tourbillon', async () => [] as any)).library, 1, 'your own library counts first');
});

test("an unillustratable story is replaced at once — research is not re-run", async () => {
  const { recoverBlocked } = await import('../src/server/weekplan');
  updateSettings({ runner: { autoReplaceBlocked: true } } as any);
  const st = docs.put('story', { status: 'blocked', slot: new Date(Date.now() + 3 * 864e5).toISOString(), title: 'Unillustratable', blockedStage: 'research', blockedReason: "Can't be illustrated: no rights-cleared, sharp picture of “X”" });
  recoverBlocked();
  assert.equal(docs.get('story', st.id)!.status, 'archived');
  assert.equal(jobs.list({ storyId: st.id }).filter(j => j.kind === 'research').length, 0);
});

test('discovery screens out off-brand stories (crime, court, violence, deaths) but keeps luxury business news', async () => {
  const { OFF_BRAND } = await import('../src/server/pipeline');
  for (const t of ['RM1.18mil luxury watch stolen in Tokyo store heist', '3 Alexander brothers each get 30 years in prison for sex trafficking', 'Fashion designer dies at 88'])
    assert.ok(OFF_BRAND.test(t), t);
  for (const t of ['Rotoris raises $7.36M Series A to sell Indian luxury watches abroad', 'McLaren Confirms the Successor to the 750S', 'Hermès wins trademark case over MetaBirkins', 'Bentley opens its Dream Factory'])
    assert.ok(!OFF_BRAND.test(t), t);
});

test('every provider cooling down is a wait, not a failure: the job retries when the first cooldown ends, attempt refunded', async () => {
  const { llm } = await import('../src/server/llm');
  const { kv, JobError } = await import('../src/server/db');
  const prev = getSettings().llm as any;
  updateSettings({ llm: { routing: { ...prev.routing, research: { primary: 'ollama', fallbacks: [] } }, fallback: false } } as any);
  const until = new Date(Date.now() + 120_000).toISOString();
  kv.set('provider_cooldown_ollama', { until, reason: 'Rate limited (429) — cooling down 120s' });
  try {
    await assert.rejects(llm('hello', { task: 'research' }), (e: any) => e instanceof JobError && e.errorClass === 'transient' && e.retryAt === until);
  } finally { kv.set('provider_cooldown_ollama', null); updateSettings({ llm: { routing: prev.routing, fallback: prev.fallback } } as any); }
  const st = docs.put('story', { status: 'in_production', title: 'Cooldown wait' });
  jobs.enqueue(st.id, 'script', { maxAttempts: 2, priority: 10 });
  const j = jobs.claim('w', ['script'], 'local')!;
  assert.equal(jobs.fail(j.id, 'No eligible AI provider — cooling down', 'transient', 'w', until), 'requeued');
  const after = jobs.get(j.id)!;
  assert.equal(after.attempts, 0, 'waiting does not use up an attempt'); assert.equal(after.not_before, until);
  jobs.cancel(j.id);
});

test('discovery rotates its search angles each run and stays within the past week', async () => {
  const { discoverQueries, DISCOVER_ANGLES } = await import('../src/server/pipeline');
  const runs = [0, 1, 2, 3].map(r => discoverQueries('supercars', r));
  assert.ok(runs.flat().every(q => q.startsWith('supercars ') && q.endsWith(' when:7d')));
  assert.equal(new Set(runs.flat()).size, DISCOVER_ANGLES.length, 'four runs cover every angle once');
  assert.deepEqual(discoverQueries('supercars', 4), runs[0], 'then it starts over');
});
