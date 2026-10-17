// Black-box tests against the real bundled service in a child process.
import { DATA } from './env';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
import net from 'node:net';

const SERVER = path.join(__dirname, '..', 'server.cjs');
const TOKEN = 'test-worker-token-0123456789abcdef';
let proc: ChildProcess, base = '';
const freePort = () => new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
const call = async (p: string, body?: any, headers: Record<string, string> = {}) => {
  const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const worker = (id: string, extra: any = {}) => ({ id, ...extra });
const auth = { Authorization: `Bearer ${TOKEN}` };

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [SERVER], { env: { ...process.env, LV_PORT: String(port), LV_NO_LOOPS: '1', LV_DATA_DIR: DATA, WORKER_AUTH_TOKEN: TOKEN, LV_UI_DIR: '/nonexistent' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((res, rej) => { proc.stdout!.on('data', d => /LV_READY/.test(String(d)) && res()); proc.on('exit', c => rej(new Error(`server exited ${c}`))); });
  await call('/api/settings', undefined);
  await fetch(base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { native: false } }) });
});
after(() => proc?.kill());

test('health and CSRF guard', async () => {
  assert.equal((await call('/api/health')).body.ok, true);
  const r = await call('/api/runner/pause', {}, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const dev = await call('/api/runner/pause', {}, { Origin: 'http://localhost:3000' });
  assert.equal(dev.status, 403, 'dev-server origin is refused outside LV_DEV mode');
  const read = await fetch(base + '/api/settings', { headers: { Origin: 'http://localhost:3000' } });
  assert.equal(read.headers.get('access-control-allow-origin'), null, 'no CORS grant outside dev mode');
});

test('worker endpoints require the worker token', async () => {
  assert.equal((await call('/api/worker/heartbeat', worker('w1'))).status, 401);
  assert.equal((await call('/api/worker/heartbeat', worker('w1'), { Authorization: 'Bearer wrong' })).status, 401);
  const ok = await call('/api/worker/heartbeat', worker('w1', { capabilities: ['research'] }), auth);
  assert.equal(ok.status, 200);
  const list = await call('/api/workers');
  assert.ok(list.body.workers.some((w: any) => w.id === 'w1' && w.type === 'remote'));
});

test('cloud claims are refused while cloud execution is disabled', async () => {
  const r = await call('/api/worker/claim', worker('cloud-1', { capabilities: ['research'], target: 'cloud' }), auth);
  assert.equal(r.body.job, null); assert.match(r.body.reason, /disabled/);
});

test('remote claim → lease ownership → complete, and a second worker cannot interfere', async () => {
  const st = (await call('/api/stories', { title: 'Lease test story about Rolex Daytona' })).body;
  const started = await call(`/api/stories/${st.id}/action`, { action: 'start' }); // runner paused → enqueues research
  assert.equal(started.status, 200);
  const a = await call('/api/worker/claim', worker('mac-a', { capabilities: ['research'], target: 'local' }), auth);
  assert.equal(a.body.job.kind, 'research'); assert.equal(a.body.story.id, st.id);
  const b = await call('/api/worker/claim', worker('mac-b', { capabilities: ['research'], target: 'local' }), auth);
  assert.equal(b.body.job, null, 'no double claim');
  assert.equal((await call('/api/worker/progress', { id: 'mac-b', jobId: a.body.job.id, progress: 10 }, auth)).status, 409);
  assert.equal((await call('/api/worker/complete', { id: 'mac-b', jobId: a.body.job.id, output: { claims: [] } }, auth)).status, 409);
  assert.equal((await call('/api/worker/progress', { id: 'mac-a', jobId: a.body.job.id, progress: 60 }, auth)).status, 200);
  const bad = await call('/api/worker/complete', { id: 'mac-a', jobId: a.body.job.id, output: { nope: 1 } }, auth);
  assert.equal(bad.status, 400, 'output is validated');
  const done = await call('/api/worker/complete', { id: 'mac-a', jobId: a.body.job.id, output: { claims: [{ id: 'c1', text: 'x', review: 'auto' }], sources: [] } }, auth);
  assert.equal(done.status, 200);
  const s2 = (await call(`/api/stories/${st.id}`)).body;
  assert.equal(s2.research.claims.length, 1);
  assert.equal(s2.jobs.find((j: any) => j.kind === 'research').status, 'done');
});

test('pause and stop change real scheduler behaviour', async () => {
  const st = (await call('/api/stories', { title: 'Runner enforcement story Ferrari 250 GTO' })).body;
  // put it in production without the manual-start enqueue
  await call(`/api/stories/${st.id}/action`, { action: 'start' });
  const q = (await call('/api/jobs')).body.find((j: any) => j.story_id === st.id);
  await call(`/api/jobs/${q.id}/cancel`, {});
  await call('/api/runner/pause', {});
  await call('/api/runner/tick', {});
  assert.ok(!(await call('/api/jobs')).body.some((j: any) => j.story_id === st.id && j.status === 'queued'), 'paused runner enqueues nothing');
  await call('/api/runner/start', {});
  assert.ok((await call('/api/jobs')).body.some((j: any) => j.story_id === st.id && j.status === 'queued'), 'running runner advances the story');
  const stop = await call('/api/runner/stop', {});
  assert.ok(stop.body.cancelled >= 1);
  assert.ok(!(await call('/api/jobs')).body.some((j: any) => j.status === 'queued'), 'stop cancels the queue');
  await call('/api/runner/tick', {});
  assert.ok(!(await call('/api/jobs')).body.some((j: any) => j.status === 'queued'), 'stopped runner stays idle');
});

test('approval is refused without a passing QC report; publish_now is refused too', async () => {
  const st = (await call('/api/stories', { title: 'Approval gate story Bugatti Chiron' })).body;
  assert.equal((await call(`/api/stories/${st.id}/action`, { action: 'approve' })).status, 400);
  assert.equal((await call(`/api/stories/${st.id}/action`, { action: 'publish_now' })).status, 400);
});

test('live publishing requires the explicit authorization phrase', async () => {
  const r = await fetch(base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publishing: { mode: 'live' } }) });
  assert.equal(r.status, 400);
  const s = await call('/api/settings');
  assert.equal(s.body.publishing.mode, 'dry_run');
});

test('the service refuses to bind publicly without an admin token', async () => {
  const p = spawn(process.execPath, [SERVER], { env: { ...process.env, LV_HOST: '0.0.0.0', LV_PORT: '0', LV_NO_LOOPS: '1', LV_DATA_DIR: DATA, LV_ADMIN_TOKEN: '' } });
  const code = await new Promise(r => p.on('exit', r));
  assert.equal(code, 1);
});

test('OAuth callback rejects empty or unsolicited state', async () => {
  const r = await fetch(base + '/api/youtube/callback?state=&code=attacker');
  assert.equal(r.status, 400);
  const r2 = await fetch(base + '/api/youtube/callback?code=attacker');
  assert.equal(r2.status, 400);
});
