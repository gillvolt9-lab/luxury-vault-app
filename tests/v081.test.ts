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
