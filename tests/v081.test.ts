// 0.8.1 regressions, exercised through the real HTTP routes of a running server (same database file):
// QC judges the current script against claims as reviewed now; a finished acceptance run never advances on a page view.
import { DATA } from './env';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
import net from 'node:net';

const SERVER = path.join(__dirname, '..', 'server.cjs');
// Paid-provider endpoints point at a closed local port: if any request were attempted it would fail, never reach a vendor.
Object.assign(process.env, { LV_OPENROUTER_BASE: 'http://127.0.0.1:9/v1', LV_GEMINI_BASE: 'http://127.0.0.1:9/v1', OPENROUTER_API_KEY: 'test-not-a-key', GEMINI_API_KEY: 'test-not-a-key' });
let proc: ChildProcess, base = '', m: any;
const freePort = () => new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
const call = async (method: string, p: string, body?: any) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

before(async () => {
  m = { ...(await import('../src/server/db')), ...(await import('../src/server/pipeline')), ...(await import('../src/server/llm')), ...(await import('../src/server/settings')) };
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [SERVER], { env: { ...process.env, LV_PORT: String(port), LV_NO_LOOPS: '1', LV_DATA_DIR: DATA, LV_UI_DIR: '/nonexistent' }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise<void>((res, rej) => { proc.stdout!.on('data', d => /LV_READY/.test(String(d)) && res()); proc.on('exit', c => rej(new Error(`server exited ${c}`))); });
});
after(() => proc?.kill());

test('QC narration analysis follows claim review made through the API (not the analysis stored at script time)', async () => {
  const script = { version: 1, hook: 'Why is it so quiet?', sections: [{ heading: 'Engine', narration: 'An air‑suspended chassis and a whisper‑quiet V12.' }], ending: 'Subscribe.',
    analysis: { banned: ['Ai'], unsupportedNumbers: ['12'] } }; // stale analysis from script time must be ignored
  m.docs.put('story', { id: 'qcfresh', title: 'QC freshness', status: 'blocked', scriptVersion: 1, scripts: [script],
    research: { claims: [{ id: 'c1', text: 'The Phantom VIII uses a 6.75-litre V12 engine', review: 'pending' }] } });
  const before = m.qcScriptAnalysis((await call('GET', '/api/stories/qcfresh')).body);
  assert.deepEqual(before.analysis.unsupportedNumbers, ['12'], 'pending claim is not evidence');
  assert.deepEqual(before.analysis.banned, [], '"Ai" is not found inside "air"');
  assert.deepEqual(before.evidence.pendingClaims, ['c1']);
  assert.equal((await call('POST', '/api/stories/qcfresh/claims/c1', { review: 'approved' })).status, 200);
  const after1 = m.qcScriptAnalysis((await call('GET', '/api/stories/qcfresh')).body);
  assert.deepEqual(after1.analysis.unsupportedNumbers, [], 'approved claim now supports the 12');
  assert.deepEqual(after1.evidence, { scriptVersion: 1, verifiedClaims: ['c1'], pendingClaims: [], rejectedClaims: [] });
  assert.equal((await call('POST', '/api/stories/qcfresh/claims/c1', { review: 'rejected' })).status, 200);
  assert.deepEqual(m.qcScriptAnalysis((await call('GET', '/api/stories/qcfresh')).body).analysis.unsupportedNumbers, ['12'], 'rejecting it removes the support again');
});

test('a finished acceptance run with passing QC is never scheduled or advanced by viewing the Cloud page', async () => {
  m.docs.put('story', { id: 'accdone', title: 'Finished acceptance', status: 'awaiting_approval',
    acceptance: { startedAt: new Date(Date.now() - 3600_000).toISOString(), role: 'all', finishedAt: new Date().toISOString(), verdict: 'COMPLETED_WITH_GAPS' },
    qc: [{ verdict: 'PASS_WARNING', score: 98, checks: [] }] });
  for (let i = 0; i < 3; i++) { assert.equal((await call('GET', '/api/acceptance')).status, 200); await call('GET', '/api/cloud'); }
  const st = (await call('GET', '/api/stories/accdone')).body;
  assert.equal(st.slot ?? null, null, 'no slot assigned');
  assert.equal(st.status, 'awaiting_approval', 'QC pass alone does not approve or schedule');
  assert.equal(st.publication ?? null, null);
  const run = (await call('GET', '/api/acceptance')).body.find((r: any) => r.id === 'accdone');
  assert.equal(run.verdict, 'COMPLETED_WITH_GAPS', 'recorded verdict is kept');
  const s = (await call('GET', '/api/settings')).body;
  assert.equal(s.runner.state, 'paused'); assert.equal(s.publishing.mode, 'dry_run'); assert.equal(s.publishing.privacy, 'private');
});

test('free-only (default) blocks paid / unknown-cost providers on every path: routing, vision, connection test', async () => {
  assert.equal(m.getSettings().llm.freeOnly, true, 'on by default');
  m.updateSettings({ llm: { enabled: { openrouter: true, gemini: true }, providers: { openrouter: { billing: 'free', model: 'anthropic/claude-opus-5.5' } }, routing: { script: { primary: 'openrouter', fallbacks: ['gemini'] } } } });
  const r = m.route('script');
  assert.deepEqual(r.chain.filter((p: string) => p !== 'ollama'), [], 'neither paid OpenRouter (labelled free) nor unknown-cost Gemini is eligible');
  await assert.rejects(m.visionJson('gemini', 'q', 'AAAA'), /Free-only mode: cost not confirmed free/);
  const t = await m.testProvider('openrouter');
  assert.equal(t.inference, 'skipped'); assert.equal(t.status, 'free_only_blocked'); assert.match(t.note, /no paid request/);
  m.updateSettings({ llm: { providers: { openrouter: { model: 'meta-llama/llama-3.3-70b-instruct:free' } } } });
  assert.equal(m.billing('openrouter'), 'free', 'an explicit :free model is allowed');
  m.updateSettings({ llm: { enabled: { openrouter: false, gemini: false } } });
});

test('review: approval is per video and bound to its render version; stale and bulk approvals are refused', async () => {
  const rv = await import('../src/server/review');
  const mk = (id: string, v: number) => m.docs.put('story', { id, title: id, status: 'awaiting_approval', renders: [{ version: v, file: `/media/stories/${id}/r.mp4` }], qc: [{ verdict: 'PASS', score: 98, renderVersion: v, checks: [] }] });
  mk('rv1', 2); mk('rv2', 1);
  assert.throws(() => rv.approveStory('rv1', 1, 'test'), /current render is v2/, 'approval for an older render is refused');
  rv.approveStory('rv1', 2, 'test');
  assert.equal(m.docs.get('story', 'rv1').status, 'approved'); assert.equal(m.docs.get('story', 'rv1').approval.renderVersion, 2);
  assert.equal(m.docs.get('story', 'rv2').status, 'awaiting_approval', 'approving one video never approves another');
  // The video changes after approval → the approval no longer counts.
  m.docs.put('story', { id: 'rv1', renders: [{ version: 3, file: 'x' }] });
  assert.equal(rv.approvalIsCurrent(m.docs.get('story', 'rv1')), false);
  // Remote (GitHub) approvals: each entry checked on its own; malformed and stale ones rejected.
  mk('rv3', 1);
  const res = rv.applyRemoteApprovals('rv2@1 rv3@9 bogus, rv-missing@1', 'owner', 'GitHub run 1');
  assert.deepEqual(res.map((r: any) => r.ok), [true, false, false, false]);
  assert.equal(m.docs.get('story', 'rv2').approval.by, 'github:owner');
  assert.equal(m.docs.get('story', 'rv3').status, 'awaiting_approval');
  const unq = m.docs.put('story', { id: 'rvq', title: 'q', status: 'awaiting_approval', renders: [{ version: 1 }], qc: [{ verdict: 'BLOCKED', renderVersion: 1 }] });
  assert.throws(() => rv.approveStory(unq.id, 1, 'test'), /no passing QC/);
});

test('review: one consolidated daily digest (from 17:00 local), listing each video with its own approval code', async () => {
  const rv = await import('../src/server/review');
  const morning = new Date('2026-10-20T13:00:00Z'), evening = new Date('2026-10-20T22:30:00Z'); // 09:00 / 18:30 New York
  assert.equal(rv.dailyDigest(morning), null, 'not before 17:00');
  const d = rv.dailyDigest(evening);
  assert.ok(d && d.count >= 1);
  assert.equal(rv.dailyDigest(new Date('2026-10-20T23:30:00Z')), null, 'once per day');
  const n = m.docs.list('notification').find((x: any) => /Daily review/.test(x.title));
  assert.match(n.message, /rv3@1/); assert.match(n.message, /Each needs its own approval/);
  assert.equal(m.docs.list('notification').filter((x: any) => x.message === 'Ready for your approval').length, 0, 'no per-video approval emails');
});

test('cloud fetch plan (scripts/b2_fetch.py): only active stories + their library files, cached files skipped, over-budget refused before any download', () => {
  const { mkdtempSync, writeFileSync, mkdirSync, existsSync, chmodSync } = require('node:fs');
  const { execFileSync, spawnSync } = require('node:child_process');
  const os = require('node:os');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lv-fetch-')), data = path.join(dir, 'data'), src = path.join(dir, 'bucket'), bin = path.join(dir, 'bin');
  for (const d of [data, src, bin, path.join(data, 'media', 'stories', 'act')]) mkdirSync(d, { recursive: true });
  const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(path.join(data, 'vault.db'));
  db.exec("CREATE TABLE docs (kind TEXT, id TEXT, status TEXT, data TEXT)");
  const put = (kind: string, id: string, status: string, d: any) => db.prepare('INSERT INTO docs VALUES (?,?,?,?)').run(kind, id, status, JSON.stringify(d));
  put('story', 'act', 'in_production', {}); put('story', 'old', 'awaiting_approval', {}); put('story', 'pub', 'published', {});
  put('asset', 'a1', null as any, { file: '/media/library/used.jpg', usage: ['act', 'old'] }); put('asset', 'a2', null as any, { file: '/media/library/unused.jpg', usage: ['old'] });
  db.close();
  const objs: [string, number][] = [['media/stories/act/voice.wav', 100], ['media/stories/act/cached.srt', 7], ['media/stories/old/render.mp4', 5000], ['media/stories/pub/render.mp4', 5000], ['media/library/used.jpg', 300], ['media/library/unused.jpg', 4000], ['media/library/sfx/tick.m4a', 20]];
  for (const [k, n] of objs) { mkdirSync(path.dirname(path.join(src, k)), { recursive: true }); writeFileSync(path.join(src, k), Buffer.alloc(n, 1)); }
  writeFileSync(path.join(data, 'media', 'stories', 'act', 'cached.srt'), Buffer.alloc(7, 1)); // restored from cache
  writeFileSync(path.join(dir, 'list.json'), JSON.stringify(objs));
  // aws stand-in: lists from list.json, "downloads" by copying from the fake bucket, and logs every download it serves.
  writeFileSync(path.join(bin, 'aws'), `#!/bin/sh\nif [ "$2" = list-objects-v2 ]; then cat ${dir}/list.json; exit 0; fi\nfor a; do last2="$last1"; last1="$a"; done\nkey=$(echo "$last2" | sed 's#s3://[^/]*/##'); echo "$key" >> ${dir}/served; cp "${src}/$key" "$last1"\n`);
  chmodSync(path.join(bin, 'aws'), 0o755);
  const run = (budget: string) => spawnSync('python3', [path.join(__dirname, '..', '..', 'scripts', 'b2_fetch.py'), 's3://bkt', data, 'http://x', budget], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
  const refused = run('0.0001');
  assert.equal(refused.status, 3); assert.match(refused.stdout, /refusing before any download/); assert.equal(existsSync(path.join(dir, 'served')), false, 'nothing downloaded');
  const ok = run('1');
  assert.equal(ok.status, 0, ok.stderr);
  const served = require('node:fs').readFileSync(path.join(dir, 'served'), 'utf8').trim().split('\n').sort();
  assert.deepEqual(served, ['media/library/sfx/tick.m4a', 'media/library/used.jpg', 'media/stories/act/voice.wav']);
  assert.match(ok.stdout, /3 file\(s\), 420 bytes needed; 1 already cached; 3 not needed/);
  void execFileSync;
});

test('production gates: footage below the subject-coverage threshold is blocked before render; length uses the measured voice rate', async () => {
  const p = await import('../src/server/pipeline');
  const sc = { hook: 'Why?', sections: [{ heading: 'A', narration: 'one two three' }, { heading: 'B', narration: 'four five six' }], ending: 'end' };
  const st: any = { id: 'gate1', title: 'Rolex Datejust 41', research: { entity: 'Rolex Datejust 41' } };
  const cands = [{ id: 'x', section: 0, subject: 'none', title: 'generic watch' }, { id: 'y', section: 1, subject: 'exact', title: 'Datejust 41' }];
  const g1 = p.footageGate(st, sc, cands, { 0: 'x', 1: 'y' });
  assert.equal(g1.ok, false); assert.equal(g1.share, 0.5); assert.match(g1.reason, /Scene 1 \(A\): only none-level match/);
  const g2 = p.footageGate(st, sc, cands, { 0: null, 1: 'y' });
  assert.match(g2.reason, /Scene 1 \(A\): no cleared footage/);
  assert.equal(p.footageGate(st, sc, [...cands, { id: 'z', section: 0, subject: 'brand', title: 'Rolex' }], { 0: 'z', 1: 'y' }).ok, true);
  // ~60 s limit: 150 words at 143 wpm ≈ 63 s + pauses → over; 120 words ≈ 50 s → fits.
  const words = (n: number) => Array(n).fill('word').join(' ');
  assert.ok(p.estimateNarrationSec({ hook: '', sections: [{ narration: words(150) }], ending: '' }, 143) > 60);
  assert.ok(p.estimateNarrationSec({ hook: '', sections: [{ narration: words(120) }], ending: '' }, 143) < 60);
});

test('subject matching keeps model codes: a Toyota Mirai / Land Cruiser is not an exact match for "Toyota GR GT" (dd1f4813 regression)', async () => {
  const p = await import('../src/server/pipeline');
  const m1 = p.matchSubject('Toyota GR GT', 'GR GT front', 'Toyota Mirai H2O Ablassung vp9');
  assert.notEqual(m1.subject, 'exact'); assert.equal(m1.subject, 'brand');
  assert.notEqual(p.matchSubject('Toyota GR GT', 'x', 'Toyota ER Classic LC21, převod pohonu').subject, 'exact');
  assert.equal(p.matchSubject('Toyota GR GT', 'x', 'Toyota GR GT prototype at Tokyo Auto Salon').subject, 'exact');
  assert.notEqual(p.matchSubject('Rolex Datejust 41', 'x', 'Rolex Submariner 2020').subject, 'exact');
  assert.equal(p.matchSubject('Rolex Datejust 41', 'x', 'Rolex Datejust 41 steel dial').subject, 'exact');
  assert.equal(p.matchSubject('Pandora Vietnam factory', 'x', 'generic jewellery workshop').subject === 'exact', false);
});

test('subject matching: model letters matter (Mission E ≠ Mission S), places match on distinctive words (George V)', async () => {
  const p = await import('../src/server/pipeline');
  assert.notEqual(p.matchSubject('Porsche Mission S concept', 'x', 'Porsche Mission E concept IAA 2015').subject, 'exact');
  assert.equal(p.matchSubject('Porsche Mission S concept', 'x', 'Porsche Mission S concept rear').subject, 'exact');
  assert.equal(p.matchSubject('Four Seasons Hotel George V, Paris', 'x', 'Hôtel George V Paris facade').subject, 'exact');
  assert.equal(p.matchSubject("Porsche's Mission S", 'x', 'Porsche Mission S').subject, 'exact');
});

test('QC reviewers: independent, text-only, recorded; failures and malformed answers never produce a pass', async () => {
  const rv = await import('../src/server/reviewers');
  const st = m.getSettings ? m : { ...(await import('../src/server/settings')) };
  st.updateSettings({ qc: { textReviewers: ['groq', 'ollama'] } });
  const story: any = { id: 'rv-qc', title: 'Test', research: { entity: 'Rolex Datejust 41', claims: [{ review: 'approved', text: 'It has a 41 mm case.' }, { review: 'pending', text: 'Introduced in 1903.' }] } };
  const sc = { hook: 'Why?', sections: [{ heading: 'Case', narration: 'Introduced in 1903.' }], ending: 'Bye' };
  const seen: string[] = [];
  const ask = async (prompt: string, o: any) => { seen.push(o.provider); assert.match(prompt, /\[pending\] Introduced in 1903/); assert.match(prompt, /TEXT ONLY/);
    if (o.provider === 'groq') return { verdict: 'pass', findings: [{ severity: 'critical', area: 'factual', detail: '1903 is unverified', scene: 1 }] };
    throw new Error('timeout after 180s'); };
  const reviews = await rv.runTextReviews(story, sc, [{ status: 'warn', label: 'Visual variety', finding: '2 shots' }], ask);
  assert.deepEqual(seen, ['groq', 'ollama'], 'each selected reviewer asked once, by name');
  assert.equal(reviews[0].verdict, 'block', 'a critical finding upgrades "pass" to block');
  assert.equal(reviews[1].status, 'failed'); assert.match(reviews[1].error!, /timeout/);
  assert.ok(reviews.every(r => /No video or frames/.test(r.input)), 'records that reviewers did not see the video');
  assert.equal(rv.applyReviews('PASS', reviews).verdict, 'REVIEW_REQUIRED');
  assert.equal(rv.applyReviews('BLOCKED', [{ ...reviews[0], verdict: 'pass', findings: [] }]).verdict, 'BLOCKED', 'reviewers can never pass a blocked video');
  assert.equal(rv.applyReviews('PASS', [reviews[1]]).verdict, 'PASS_WARNING', 'failed reviewer → warning (default)');
  assert.equal(rv.applyReviews('PASS', [reviews[1]], 'review').verdict, 'REVIEW_REQUIRED', 'failed reviewer → human review when configured');
  const bad = await rv.runTextReviews(story, sc, [], async () => ({ verdict: 'great' }), ['groq']);
  assert.equal(bad[0].status, 'failed'); assert.match(bad[0].error!, /Malformed/);
  assert.throws(() => st.updateSettings({ qc: { textReviewers: ['groq', 'gemini', 'ollama', 'openai'] } }), /up to 3/);
  st.updateSettings({ qc: { textReviewers: [] } });
});

test('plan 7 days fills exactly the free slots in the next week; blocked production is retried once, then archived and replaced', async () => {
  const wp = await import('../src/server/weekplan');
  const set = await import('../src/server/settings');
  set.updateSettings({ runner: { slots: ['09:00', '12:00', '15:00', '18:00', '21:00'], days: [0, 1, 2, 3, 4, 5, 6], videosPerWeek: 40 } } as any);
  for (const s of m.docs.list('story').filter((x: any) => x.slot)) m.docs.put('story', { id: s.id, slot: null });
  for (let i = 0; i < 40; i++) m.docs.put('story', { id: `wk${i}`, title: `Week idea ${i}`, status: 'idea', score: 100 - i });
  const now = new Date('2026-11-02T03:00:00Z');
  const res = wp.planWeek(now);
  assert.equal(res.slots, 35, '5 slots × 7 days'); assert.equal(res.started + res.alreadyFilled, 35); assert.equal(res.stillEmpty, 0);
  const planned = m.docs.list('story').filter((x: any) => x.weekPlan === res.planId);
  assert.equal(planned.length, res.started); assert.equal(new Set(planned.map((x: any) => x.slot)).size, planned.length, 'one story per slot');
  assert.equal(wp.planWeek(now).started, 0, 'pressing again does not double-book');
  // Recovery: block one planned story in footage.
  const st = planned[0]; m.jobs.list({ storyId: st.id }).forEach((j: any) => m.jobs.cancel(j.id));
  m.docs.put('story', { id: st.id, status: 'blocked', blockedStage: 'footage', blockedReason: 'Footage not good enough' });
  assert.deepEqual(wp.recoverBlocked(), [`retry:${st.id}`]);
  assert.equal(m.docs.get('story', st.id).status, 'in_production');
  m.jobs.list({ storyId: st.id }).forEach((j: any) => m.jobs.cancel(j.id));
  m.docs.put('story', { id: st.id, status: 'blocked', blockedStage: 'footage', blockedReason: 'Footage not good enough' });
  const [act] = wp.recoverBlocked();
  assert.match(act, new RegExp(`^replace:${st.id}->`));
  assert.equal(m.docs.get('story', st.id).status, 'archived');
  const repl = m.docs.get('story', act.split('->')[1]);
  assert.equal(repl.slot, st.slot); assert.equal(repl.status, 'in_production');
  // Publish-stage blocks are never touched.
  m.docs.put('story', { id: 'pubblock', title: 'p', status: 'blocked', slot: st.slot, blockedStage: 'publish', blockedReason: 'YouTube not connected' });
  assert.equal(wp.recoverBlocked().some((a: string) => a.includes('pubblock')), false);
});

test('the "Plan next 7 days" button route answers (not caught by /api/runner/:action)', async () => {
  const r = await call('POST', '/api/runner/plan-week', {});
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.match(r.body.planId, /^week-/); assert.equal(typeof r.body.started, 'number');
});

test('approved videos get the next free slot and are queued for upload right away (YouTube schedules them)', async () => {
  const run = await import('../src/server/runner');
  const set = await import('../src/server/settings');
  set.updateSettings({ runner: { state: 'running' } } as any);
  const v = 1, slotless = m.docs.put('story', { id: 'autoslot', title: 'Auto slot', status: 'approved', renders: [{ version: v, file: 'x' }], qc: [{ verdict: 'PASS', score: 95, renderVersion: v, checks: [] }], approval: { by: 'test', at: 'x', renderVersion: v } });
  await run.tick();
  const st = m.docs.get('story', slotless.id);
  assert.ok(st.slot && Date.parse(st.slot) > Date.now(), 'given a future slot');
  assert.ok(m.jobs.list({ storyId: st.id }).some((j: any) => j.kind === 'publish'), 'upload queued now, not 6 h before the slot');
  set.updateSettings({ runner: { state: 'paused' } } as any);
});

test('stories can be created as long-form; an unknown format is rejected', async () => {
  const ok = await call('POST', '/api/stories', { title: 'The Fabergé Imperial Eggs', format: 'longform' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.format, 'longform');
  const bad = await call('POST', '/api/stories', { title: 'The Fabergé Imperial Eggs', format: 'movie' });
  assert.notEqual(bad.status, 200); assert.match(JSON.stringify(bad.body), /format must be/);
});

test('unblock resumes from the stage that blocked, even when that stage left output behind', async () => {
  // a footage gate failure keeps the footage document, so "first stage without output" would wrongly be render
  const st = m.docs.put('story', { title: 'Unblock stage test', status: 'blocked', blockedStage: 'footage', blockedReason: 'Footage not good enough',
    research: { claims: [{ text: 'x' }] }, scripts: [{ version: 1, sections: [] }], scriptVersion: 1, narrations: [{ version: 1 }], footage: { candidates: [] } });
  const r = await call('POST', `/api/stories/${st.id}/action`, { action: 'unblock' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const kinds = (await call('GET', '/api/jobs')).body.filter((j: any) => j.story_id === st.id && j.status === 'queued').map((j: any) => j.kind);
  assert.deepEqual(kinds, ['footage']);
});

test('the self-check endpoint serves diagnostic findings (not shadowed by the tools route)', async () => {
  const r = await call('GET', '/api/self-check');
  assert.equal(r.status, 200); assert.ok(Array.isArray(r.body.findings), JSON.stringify(r.body).slice(0, 200)); assert.equal(typeof r.body.ok, 'boolean');
});

test('plan 2 weeks / 3 weeks / month: a read-only proposal to review, regenerate and approve; approval never publishes', async () => {
  const wp = await import('../src/server/weekplan');
  const set = await import('../src/server/settings');
  set.updateSettings({ runner: { slots: ['09:00', '12:00', '15:00', '18:00', '21:00'], days: [0, 1, 2, 3, 4, 5, 6], videosPerWeek: 40, longformSlots: [] } } as any);
  for (const s of m.docs.list('story').filter((x: any) => x.slot || x.status === 'idea')) m.docs.put('story', { id: s.id, slot: null, status: 'archived' });
  for (let i = 0; i < 80; i++) m.docs.put('story', { id: `pl${i}`, title: `Plan idea number ${i} about luxury`, status: 'idea', score: 100 - i, category: 'Watches' });
  const now = new Date('2026-12-01T03:00:00Z');
  const before = JSON.stringify(m.docs.list('story').map((x: any) => [x.id, x.status, x.slot]));
  const p = wp.proposePlan(14, now);
  assert.equal(JSON.stringify(m.docs.list('story').map((x: any) => [x.id, x.status, x.slot])), before, 'a proposal changes nothing');
  assert.equal(p.summary.slots, 70, '5 Shorts slots × 14 days (weekly cap 40 → 2 weeks fit)');
  assert.equal(p.summary.proposed, 70); assert.equal(new Set(p.items.map((i: any) => i.storyId)).size, 70, 'no idea used twice');
  assert.ok(p.items.every((i: any) => i.platform === 'YouTube Shorts' && i.productionAt < i.slot && i.title));
  const first = p.items[0].storyId;
  const again = wp.proposePlan(14, now, [first]);
  assert.ok(!again.items.some((i: any) => i.storyId === first), 'regenerate replaces an unticked idea');
  const picks = p.items.slice(0, 3).map((i: any) => ({ storyId: i.storyId, slot: i.slot }));
  assert.deepEqual(wp.applyPlan('plan14-test', picks), { started: 3, skipped: [] });
  assert.equal(wp.applyPlan('plan14-test', picks).started, 0, 'approving twice does not double-book');
  assert.ok(picks.every((x: any) => m.docs.get('story', x.storyId).status === 'in_production'), 'production starts; nothing is published');
  assert.throws(() => wp.proposePlan(10, now), /days must be one of/);
});
