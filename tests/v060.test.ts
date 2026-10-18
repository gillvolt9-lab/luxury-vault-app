// 0.6.0: AI routing, YouTube analytics, lifecycle/calendar, failure policy, retention, notifications, sound planning.
// External APIs are mocked here (deterministic); live behaviour is verified separately and reported as such.
import { DATA } from './env';
import http from 'node:http';
import path from 'node:path';
import { mkdirSync, writeFileSync, utimesSync, existsSync } from 'node:fs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

void DATA;
const calls: string[] = [];
let aiMode: Record<string, string> = {};   // provider → 'ok' | '401' | '429' | 'slow'
let analyticsMode = 'ok';
const server = http.createServer((req, res) => {
  let body = ''; req.on('data', d => (body += d)); req.on('end', () => {
    const u = new URL(req.url!, 'http://x'); calls.push(`${req.method} ${u.pathname}`);
    const json = (code: number, o: any) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const ai = u.pathname.match(/^\/(openai|gemini|nvidia)\/(chat\/completions|models)$/);
    if (ai) {
      const mode = aiMode[ai[1]] || 'ok';
      if (mode === '401') return json(401, { error: { message: 'Incorrect API key provided: sk-abcdefghijklmnopqrstu' } });
      if (mode === '429') return json(429, { error: { message: 'Rate limit reached' } });
      if (ai[2] === 'models') return json(200, { data: [{ id: 'gpt-4o-mini' }, { id: 'models/gemini-2.5-flash' }] });
      const b = JSON.parse(body);
      return json(200, { choices: [{ message: { content: b.response_format ? '{"ok":true}' : 'OK' } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } });
    }
    if (u.pathname === '/ollama/api/chat') return json(200, { message: { content: 'OK-local' }, prompt_eval_count: 5, eval_count: 2 });
    if (u.pathname === '/token') return json(200, { access_token: 'ya29.mock', expires_in: 3600 });
    if (u.pathname === '/youtube/v3/channels') return json(200, { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } }, statistics: { viewCount: '5000', subscriberCount: '52', videoCount: '4' } }] });
    if (u.pathname === '/youtube/v3/playlistItems') return u.searchParams.get('pageToken') ? json(200, { items: [{ contentDetails: { videoId: 'vid000004' } }] }) : json(200, { items: ['vid000001', 'vid000002', 'vid000003'].map(v => ({ contentDetails: { videoId: v } })), nextPageToken: 'p2' });
    if (u.pathname === '/youtube/v3/videos') return json(200, { items: (u.searchParams.get('id') || '').split(',').map((id, k) => ({ id, snippet: { title: ['Yacht reveal', 'Yacht tour', 'Watch dial', 'Yacht deck'][k] || id, publishedAt: `2026-0${k + 1}-05T15:00:00Z`, thumbnails: {} }, status: { privacyStatus: 'public' }, statistics: { viewCount: String([4000, 3000, 100, 2500][k]), likeCount: '10' }, contentDetails: { duration: ['PT35S', 'PT52S', 'PT28S', 'PT40S'][k] } })) });
    if (u.pathname === '/v2/reports') {
      if (analyticsMode === '429') return json(429, { error: { message: 'quotaExceeded' } });
      const dims = u.searchParams.get('dimensions');
      if (dims === 'day') { const rows = []; for (let i = 55; i >= 1; i--) rows.push([new Date(Date.now() - i * 864e5).toISOString().slice(0, 10), i <= 28 ? 10 : 20, 5, 30, 1, 0, 2, 0, 0]); return json(200, { columnHeaders: ['day', 'views', 'estimatedMinutesWatched', 'averageViewDuration', 'subscribersGained', 'subscribersLost', 'likes', 'comments', 'shares'].map(name => ({ name })), rows }); }
      if (dims === 'video') return json(200, { columnHeaders: ['video', 'views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'subscribersGained', 'likes'].map(name => ({ name })), rows: [['vid000001', 4000, 900, 25, 71.5, 3, 10]] });
      if (dims === 'elapsedVideoTimeRatio') return json(200, { columnHeaders: [{ name: 'elapsedVideoTimeRatio' }, { name: 'audienceWatchRatio' }, { name: 'relativeRetentionPerformance' }], rows: [[0.01, 1.2, 0.6], [1, 0.4, 0.8]] });
    }
    if (u.pathname === '/emails') return req.headers.authorization === 'Bearer re_good' ? json(200, { id: 'email_123' }) : json(401, { message: 'API key is invalid' });
    json(404, {});
  });
});

let m: any;
before(async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, { LV_OPENAI_BASE: `${base}/openai`, LV_GEMINI_BASE: `${base}/gemini`, LV_NVIDIA_BASE: `${base}/nvidia`, LV_GOOGLE_OAUTH_BASE: base, LV_YOUTUBE_API_BASE: base, LV_YOUTUBE_ANALYTICS_BASE: base, LV_RESEND_BASE: base,
    OPENAI_API_KEY: 'sk-test-openai-key-123456', GEMINI_API_KEY: 'AIza-test-gemini', YOUTUBE_CLIENT_ID: 'cid', YOUTUBE_CLIENT_SECRET: 'cs', YOUTUBE_REFRESH_TOKEN: '1//r' });
  m = { ...(await import('../src/server/db')), ...(await import('../src/server/settings')), ...(await import('../src/server/llm')), ...(await import('../src/server/analytics')),
    ...(await import('../src/server/lifecycle')), ...(await import('../src/server/runner')), ...(await import('../src/server/retention')), ...(await import('../src/server/notify')), ...(await import('../src/server/sfx')), ...(await import('../src/server/sources')) };
  m.updateSettings({ llm: { freeOnly: false } }); // these tests exercise the paid-provider paths (budgets, fallbacks)
  m.updateSettings({ notifications: { native: false }, llm: { ollamaUrl: `${base}/ollama` } });
});
after(() => server.close());

// ---------------------------------------------------------------- providers
test('providers: unconfigured/disabled providers are refused; a real test call bypasses the enable switch only for testing', async () => {
  m.updateSettings({ llm: { routes: { script: 'nvidia' } } });
  await assert.rejects(m.llm('hi', { task: 'script' }), /No eligible AI provider for script — nvidia: Not enabled/);
  const t = await m.testProvider('openai');
  assert.equal(t.status, 'connected'); assert.equal(t.reply, 'OK'); assert.ok(t.models.includes('gpt-4o-mini'));
  const n = await m.testProvider('nvidia');
  assert.equal(n.status, 'not_configured');
  m.updateSettings({ llm: { routes: { script: 'default' } } });
});

test('providers: routing, usage + cost ledger, provenance; unknown price is null not 0', async () => {
  m.updateSettings({ llm: { enabled: { openai: true, gemini: true }, routes: { package: 'openai', research: 'gemini' }, maxRetries: 0 } });
  const st = m.docs.put('story', { title: 'p' });
  const out = await m.llmJson('give json', { task: 'package', storyId: st.id });
  assert.deepEqual(out, { ok: true });
  const p = m.provenance(st.id, 'package');
  assert.equal(p.provider, 'openai'); assert.equal(p.model, 'gpt-4o-mini');
  const row = m.docs.list('spend', st.id).find((x: any) => x.provider === 'openai' && x.ok);
  assert.ok(Math.abs(row.usd - (1000 * 0.15 + 500 * 0.6) / 1e6) < 1e-9, 'priced model cost');
  m.updateSettings({ llm: { geminiModel: 'some-unpriced-model' } });
  await m.llm('x', { task: 'research', storyId: st.id });
  assert.equal(m.docs.list('spend', st.id).find((x: any) => x.provider === 'gemini' && x.ok).usd, null, 'unknown price stays null');
  assert.equal(m.providerOverview().find((x: any) => x.id === 'gemini').usage.usd, null);
});

test('providers: 401 is not retried and the key is redacted; 429 retries then falls back when enabled', async () => {
  aiMode = { openai: '401' };
  m.updateSettings({ llm: { routes: { package: 'openai' }, fallback: false, maxRetries: 2 } });
  const before = calls.filter(c => c.includes('/openai/chat')).length;
  await assert.rejects(m.llm('x', { task: 'package' }), (e: any) => { assert.doesNotMatch(e.message, /sk-abcdefghijklmnop/); assert.equal(e.errorClass, 'permanent'); return true; });
  assert.equal(calls.filter(c => c.includes('/openai/chat')).length - before, 1, 'auth errors are not retried');
  aiMode = { openai: '429' };
  m.updateSettings({ llm: { fallback: true, maxRetries: 1 } });
  try {
    const txt = await m.llm('x', { task: 'package', storyId: 'fb' });
    assert.equal(txt, 'OK-local', 'fell back to the next enabled provider (local Ollama comes first: free and private)');
    const rows = m.docs.list('spend', 'fb');
    assert.equal(rows.filter((r: any) => r.provider === 'openai' && !r.ok).length, 1, '429 puts the provider in cooldown instead of hammering it');
    assert.ok(m.kv.get('provider_cooldown_openai', null), 'cooldown recorded');
    m.kv.set('provider_cooldown_openai', null);
    assert.ok(rows.find((r: any) => r.ok && r.fallback && r.provider === 'ollama'), 'success is marked as a fallback');
  } finally {
    aiMode = {};
    m.updateSettings({ llm: { enabled: { openai: false, gemini: false }, routes: { package: 'default', research: 'default' }, fallback: false, maxRetries: 2, timeoutSec: 180 } });
  }
});

test('providers: monthly budget blocks paid calls', async () => {
  m.updateSettings({ llm: { enabled: { openai: true }, routes: { package: 'openai' }, maxRetries: 0 }, runner: { monthlyBudgetUsd: 0 } });
  try { await assert.rejects(m.llm('x', { task: 'package' }), /budget/); }
  finally { m.updateSettings({ llm: { enabled: { openai: false }, routes: { package: 'default' }, maxRetries: 2 }, runner: { monthlyBudgetUsd: 25 } }); }
});

// ---------------------------------------------------------------- analytics
test('analytics: sync pages through uploads, stores daily + per-video data, period comparison, retention, duration', async () => {
  const r = await m.syncChannel({ force: true });
  assert.equal(r.ok, true); assert.equal(r.videos, 4, 'two pages of uploads'); assert.equal(r.days, 55);
  const s = m.channelSummary(28);
  assert.equal(s.totals.views.value, 280); assert.equal(s.totals.views.previous, 540);
  assert.equal(s.videos.find((v: any) => v.id === 'vid000001').avgViewPercentage, 71.5);
  assert.equal(s.videos.find((v: any) => v.id === 'vid000002').avgViewPercentage, null, 'missing analytics row stays null, not 0');
  assert.equal(s.videos.find((v: any) => v.id === 'vid000002').durationSec, 52);
  assert.match(s.unavailable.ctr, /Not exposed/);
  const ret = await m.retention('vid000001');
  assert.equal(ret.points.length, 2);
  await assert.rejects(m.retention('bad id!'), /Invalid video id/);
  await assert.rejects(m.syncChannel(), /less than 5 minutes/);
});

test('analytics: failed sync is recorded with its error; snapshots persist', async () => {
  analyticsMode = '429';
  await assert.rejects(m.syncChannel({ force: true }), /429/);
  assert.equal(m.syncHistory()[0].ok, false); assert.match(m.syncHistory()[0].error, /429/);
  assert.equal(m.channelSummary(28).lastSync, m.syncHistory()[1].at, 'last good sync still reported');
  analyticsMode = 'ok';
  await m.syncChannel({ force: true });
  assert.equal(m.docs.get('ytvideo', 'vid000001').history.length, 2, 'one snapshot per sync');
});

test('insights label evidence; experiments validate and stay inconclusive without enough data', () => {
  const ins = m.insights();
  const topic = ins.groups.find((g: any) => g.dimension === 'topic');
  assert.ok(topic.groups.every((g: any) => g.videos >= 3 ? g.evidence !== 'insufficient' : g.evidence === 'insufficient'));
  assert.ok(ins.findings.every((f: any) => /Correlation only/.test(f.caution)));
  assert.throws(() => m.validateExperiment({ hypothesis: 'x', change: 'y', metric: 'views' }), /hypothesis/);
  assert.throws(() => m.validateExperiment({ hypothesis: 'Question hooks retain more', change: 'hook', metric: 'ctr' }), /Metric/);
  const e = m.docs.put('experiment', { ...m.validateExperiment({ hypothesis: 'Yacht topics get more views', change: 'topic', metric: 'views', variantVideos: ['vid000001', 'vid000002'], controlVideos: ['vid000003'], evaluateAfterDays: 1 }), status: 'open' });
  const ev = m.evaluateExperiment(e);
  assert.equal(ev.verdict, 'inconclusive'); assert.match(ev.reason, /Evaluation period ends|at least 3/);
});

// ---------------------------------------------------------------- lifecycle, scheduler, failure policy
test('lifecycle: one mapping for every screen; published requires confirmation', () => {
  const J = (o: any) => ({ attempts: 0, error: null, ...o });
  assert.equal(m.lifecycle({ status: 'idea' }, [], 'paused'), 'idea');
  assert.equal(m.lifecycle({ status: 'in_production', scripts: [] }, [J({ status: 'queued', kind: 'research' })], 'running'), 'production_queued');
  assert.equal(m.lifecycle({ status: 'in_production' }, [J({ status: 'queued', kind: 'voice', attempts: 1, error: 'Kokoro busy' })], 'running'), 'retryable');
  assert.equal(m.lifecycle({ status: 'in_production' }, [J({ status: 'failed', kind: 'voice' })], 'running'), 'failed');
  assert.equal(m.lifecycle({ status: 'blocked', qc: [{ verdict: 'BLOCKED' }] }, [], 'running'), 'qc_failed');
  assert.equal(m.lifecycle({ status: 'approved' }, [], 'running'), 'ready_to_schedule');
  assert.equal(m.lifecycle({ status: 'approved', slot: '2026-11-02T14:00:00Z' }, [], 'paused'), 'paused');
  assert.equal(m.lifecycle({ status: 'approved', slot: '2026-11-02T14:00:00Z' }, [J({ status: 'running', kind: 'publish' })], 'running'), 'publishing');
  assert.equal(m.lifecycle({ status: 'uploaded', publication: { videoId: 'v', status: 'uploaded_private' } }, [], 'running'), 'uploaded');
  assert.equal(m.lifecycle({ status: 'dry_run', publication: { status: 'dry_run' } }, [], 'running'), 'dry_run', 'a dry run is never "published"');
  assert.equal(m.lifecycle({ status: 'published', publication: { videoId: 'v', status: 'published_public' } }, [], 'running'), 'published');
});

test('DST-safe slot conversion (New York, around the November change)', () => {
  assert.equal(m.zonedToUtc(2026, 10, 31, 9, 0, 'America/New_York').toISOString(), '2026-10-31T13:00:00.000Z');
  assert.equal(m.zonedToUtc(2026, 11, 2, 9, 0, 'America/New_York').toISOString(), '2026-11-02T14:00:00.000Z');
});

test('missed-slot policy "unschedule" clears the slot, records it and alerts', async () => {
  m.updateSettings({ runner: { state: 'running', missedSlotPolicy: 'unschedule', autoDiscover: false, maxActive: 1 } });
  const past = new Date(Date.now() - 3600_000).toISOString();
  const st = m.docs.put('story', { title: 'Missed one', status: 'approved', slot: past });
  await m.tick();
  const after = m.docs.get('story', st.id);
  assert.equal(after.slot, null); assert.deepEqual(after.missedSlots, [past]);
  assert.ok(m.docs.list('notification').some((n: any) => /needs a new time/.test(n.message)));
  m.updateSettings({ runner: { state: 'paused', missedSlotPolicy: 'next_free_slot' } });
});

test('failure policy: N consecutive failed jobs pause the runner and alert; work is kept', () => {
  m.updateSettings({ runner: { state: 'running', failurePolicy: 'pause', failureThreshold: 3 } });
  for (let i = 0; i < 3; i++) { m.jobs.enqueue(`fp${i}`, 'render', { maxAttempts: 1 }); const j = m.jobs.claim('w', ['render'], 'local'); m.jobs.fail(j.id, `render broke ${i}`, 'permanent', 'w'); }
  assert.equal(m.applyFailurePolicy(), true);
  assert.equal(m.getSettings().runner.state, 'paused');
  assert.ok(m.docs.list('notification').some((n: any) => n.kind === 'onPause'));
  assert.equal(m.applyFailurePolicy(), false, 'no repeat while paused');
});

// ---------------------------------------------------------------- retention
test('retention: only old, unprotected render files; marks records; nothing else touched', () => {
  const sid = m.docs.put('story', { title: 'r', status: 'awaiting_approval' }).id;
  const done = m.docs.put('story', { title: 'd', status: 'dry_run' }).id;
  const dir = (id: string) => { const d = path.join(m.MEDIA_DIR, 'stories', id); mkdirSync(d, { recursive: true }); return d; };
  const old = (f: string) => { writeFileSync(f, 'x'.repeat(100)); const t = Date.now() / 1000 - 40 * 86400; utimesSync(f, t, t); };
  old(path.join(dir(sid), 'render-v1-shorts.mp4')); old(path.join(dir(sid), 'render-v2-shorts.mp4')); old(path.join(dir(sid), 'narration-v1.m4a'));
  old(path.join(dir(done), 'render-v1-shorts.mp4')); writeFileSync(path.join(dir(done), 'render-v2-shorts.mp4'), 'new');
  m.docs.put('story', { id: sid, renders: [{ version: 2, file: `/media/stories/${sid}/render-v2-shorts.mp4` }], rendersHistory: [{ version: 1, file: `/media/stories/${sid}/render-v1-shorts.mp4` }] });
  m.docs.put('story', { id: done, renders: [{ version: 1, file: `/media/stories/${done}/render-v1-shorts.mp4` }] });
  const plan = m.retentionPlan();
  const names = plan.candidates.map((c: any) => `${c.storyId}/${c.file}`);
  assert.ok(names.includes(`${sid}/render-v1-shorts.mp4`), 'superseded old render');
  assert.ok(names.includes(`${done}/render-v1-shorts.mp4`), 'old final render of a finished story');
  assert.ok(!names.includes(`${sid}/render-v2-shorts.mp4`), 'current render awaiting approval is protected');
  assert.ok(!names.includes(`${done}/render-v2-shorts.mp4`), 'new file kept');
  assert.ok(!names.some((n: string) => n.endsWith('.m4a')), 'narration never a candidate');
  m.docs.put('story', { id: done, protected: true });
  assert.ok(!m.retentionPlan().candidates.some((c: any) => c.storyId === done), 'owner protection respected');
  const r = m.applyRetention('owner');
  assert.equal(r.removed, 1);
  assert.equal(existsSync(path.join(dir(sid), 'render-v1-shorts.mp4')), false);
  assert.ok(existsSync(path.join(dir(sid), 'narration-v1.m4a')));
  assert.ok(m.docs.get('story', sid).rendersHistory[0].fileRemoved);
  assert.equal(m.getSettings().runner.retentionAuto, false, 'automatic deletion is off by default');
});

// ---------------------------------------------------------------- notifications
test('notifications: email outcome is recorded truthfully (disabled, not configured, failed, sent)', async () => {
  assert.equal((await m.sendEmail('s', 't')).status, 'disabled');
  m.updateSettings({ notifications: { email: true, emailTo: 'owner@example.com' } });
  assert.equal((await m.sendEmail('s', 't')).status, 'not_configured');
  process.env.RESEND_API_KEY = 're_bad';
  const bad = await m.sendEmail('s', 't');
  assert.equal(bad.status, 'failed'); assert.match(bad.error, /401/);
  process.env.RESEND_API_KEY = 're_good';
  const ok = await m.sendEmail('s', 't');
  assert.equal(ok.status, 'sent'); assert.equal(ok.providerId, 'email_123');
  const n = m.notifyEvent('onFailure', 'T', 'M');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(m.docs.get('notification', n.id).email, 'sent');
  assert.equal(m.docs.get('notification', n.id).mac, 'disabled', 'Mac channel off in settings is recorded as disabled');
  assert.throws(() => m.updateSettings({ notifications: { emailTo: 'not-an-email' } }), /Invalid notification email/);
  m.updateSettings({ notifications: { email: false } }); delete process.env.RESEND_API_KEY;
});

// ---------------------------------------------------------------- sound planning & audio licensing
test('sound plan: off is silent, subtle stays sparse, vehicle subjects get the engine texture, edits and mutes are authoritative', () => {
  const lib = (title: string, cat: string, extra: any = {}) => m.docs.put('asset', { title, type: 'audio', rights: 'cleared', tags: ['sfx', cat], duration: 2, ...extra });
  lib('Soft air whoosh', 'whoosh'); lib('Soft cinematic impact', 'impact'); lib('V12 engine', 'engine', { duration: 120 });
  const shots = [
    { id: 's0-0', section: 0, purpose: 'hook', start: 0, duration: 2.4, transition: 'cut', callout: { text: 'MIURA', label: '' } },
    { id: 's0-1', section: 0, purpose: 'hook', start: 2.4, duration: 3, transition: 'smoothleft' },
    { id: 's1-0', section: 1, purpose: 'context', start: 5.4, duration: 4, transition: 'fadeblack', callout: null },
    { id: 's2-0', section: 2, purpose: 'payoff', start: 9.4, duration: 5, transition: 'cut', callout: { text: '1966', label: 'ORIGINS' } },
  ];
  const story: any = { id: 'snd', category: 'Automotive', research: { entity: 'Lamborghini Miura' } };
  assert.equal(m.planSound(story, shots, 58, 'off').cues.length, 0);
  const bal = m.planSound(story, shots, 58, 'balanced');
  assert.ok(bal.cues.every((c: any) => c.t >= 1), 'opening second stays clean');
  assert.ok(bal.cues.some((c: any) => c.category === 'engine'), 'automotive gets an engine texture');
  const accents = bal.cues.filter((c: any) => c.category !== 'engine').map((c: any) => c.t).sort((a: number, b: number) => a - b);
  for (let i = 1; i < accents.length; i++) assert.ok(accents[i] - accents[i - 1] >= 2.5, 'accents keep their spacing');
  assert.ok(bal.silences.length === 1 || bal.skipped.some((s: any) => /folded/.test(s.reason)), 'dip to black gets a music breath or is folded into a reveal');
  assert.equal(m.planSound(story, shots, 58, 'subtle').cues.filter((c: any) => c.category === 'engine').length, 0, 'subtle has no texture');
  const first = bal.cues[0];
  const edited = m.planSound({ ...story, soundPlan: { edits: { [first.id]: { gainDb: -20 } }, mutedShots: ['s2-0'] } }, shots, 58, 'balanced');
  assert.equal(edited.cues.find((c: any) => c.id === first.id)?.gainDb, -20);
  assert.ok(!edited.cues.some((c: any) => c.shotId === 's2-0'), 'muted shot has no effects');
  assert.ok(edited.skipped.some((s: any) => /disabled for this shot/.test(s.reason)));
  assert.ok(m.planSound({ id: 'x', category: 'Fashion', title: 'Gowns' }, shots, 58, 'balanced').skipped.some((s: any) => /left clean/.test(s.reason)), 'no texture for the category → left clean');
});

test('audio licensing: ShareAlike is blocked for audio (it would bind the whole video); CC BY/CC0/PD allowed', () => {
  assert.equal(m.rightsForAudio('CC BY-SA 3.0'), 'blocked');
  assert.equal(m.rightsForAudio('CC BY 4.0'), 'cleared');
  assert.equal(m.rightsForAudio('CC0'), 'cleared');
  assert.equal(m.rightsForAudio('Public domain'), 'cleared');
  assert.equal(m.rightsForAudio('CC BY-NC 4.0'), 'blocked');
});

test('kv returns arrays and scalars intact (regression)', () => {
  m.kv.set('arr', [{ a: 1 }, { a: 2 }]);
  assert.ok(Array.isArray(m.kv.get('arr', [])));
  m.kv.set('obj', { b: 2 });
  assert.deepEqual(m.kv.get('obj', { a: 1 }), { a: 1, b: 2 }, 'objects still merge over defaults');
});
