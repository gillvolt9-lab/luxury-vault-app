// 0.7.0: object storage (SigV4), off-site backups, hardened auth, process roles + kill switch, hybrid worker round-trip.
// External services are deterministic local substitutes (labelled mocks); nothing here touches a real cloud account.
import { DATA } from './env';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { spawn, execFileSync, ChildProcess } from 'node:child_process';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

void DATA;
const SERVER = path.join(__dirname, '..', 'server.cjs');
const freePort = () => new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
const procs: ChildProcess[] = [];
async function startServer(env: Record<string, string>) {
  const port = await freePort();
  const p = spawn(process.execPath, [SERVER], { env: { ...process.env, LV_PORT: String(port), LV_UI_DIR: '/nonexistent', NODE_NO_WARNINGS: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p);
  await new Promise<void>((res, rej) => { p.stdout!.on('data', d => /LV_READY/.test(String(d)) && res()); p.on('exit', c => rej(new Error(`server exited ${c}`))); });
  return { base: `http://127.0.0.1:${port}`, proc: p };
}
after(() => { for (const p of procs) p.kill('SIGKILL'); s3.close(); llmMock.close(); });

// ---------------------------------------------------------------- mock S3 that independently verifies SigV4 (deterministic substitute for R2/B2/S3)
const SECRET = 'test-secret-key-0123456789', KEYID = 'AKIATESTKEY';
const objects = new Map<string, Buffer>();
let sigFailures = 0;
const hmac = (k: string | Buffer, d: string) => createHmac('sha256', k).update(d).digest();
const s3 = http.createServer((req, res) => {
  const chunks: Buffer[] = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const body = Buffer.concat(chunks), u = new URL(req.url!, 'http://x');
    const auth = String(req.headers.authorization || '');
    const m = auth.match(/Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]+)/);
    if (!m) { res.statusCode = 403; return res.end('<Error>AccessDenied</Error>'); } // anonymous access refused (private bucket)
    const [, keyId, date, region, signed, sig] = m;
    const payload = createHash('sha256').update(body).digest('hex');
    const query = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    const canonical = [req.method, u.pathname, query, signed.split(';').map(h => `${h}:${String(req.headers[h]).trim()}\n`).join(''), signed, req.headers['x-amz-content-sha256']].join('\n');
    const toSign = ['AWS4-HMAC-SHA256', req.headers['x-amz-date'], `${date}/${region}/s3/aws4_request`, createHash('sha256').update(canonical).digest('hex')].join('\n');
    const expect = createHmac('sha256', hmac(hmac(hmac(hmac('AWS4' + SECRET, date), region), 's3'), 'aws4_request')).update(toSign).digest('hex');
    if (keyId !== KEYID || sig !== expect || payload !== req.headers['x-amz-content-sha256']) { sigFailures++; res.statusCode = 403; return res.end('<Error>SignatureDoesNotMatch</Error>'); }
    const key = decodeURIComponent(u.pathname.split('/').slice(2).join('/'));
    if (req.method === 'PUT') { objects.set(key, body); return res.end(); }
    if (req.method === 'GET' && u.searchParams.get('list-type') === '2') {
      const pre = u.searchParams.get('prefix') || '';
      return res.end(`<ListBucketResult>${[...objects.keys()].filter(k => k.startsWith(pre)).map(k => `<Contents><Key>${k}</Key><LastModified>2026-10-17T00:00:00Z</LastModified><Size>${objects.get(k)!.length}</Size></Contents>`).join('')}</ListBucketResult>`);
    }
    if (req.method === 'GET' || req.method === 'HEAD') { const o = objects.get(key); if (!o) { res.statusCode = 404; return res.end(); } res.setHeader('content-length', o.length); return res.end(req.method === 'GET' ? o : undefined); }
    if (req.method === 'DELETE') { objects.delete(key); res.statusCode = 204; return res.end(); }
    res.statusCode = 400; res.end();
  });
});
// LLM substitute for the hybrid test (returns a script for any prompt).
const llmMock = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ message: { content: JSON.stringify({ title: 'The Aurelia Chronograph', thumbText: 'AURELIA', hook: 'Why does a 1968 chronograph still matter?', hooks: [], sections: [{ heading: 'Origins', narration: 'The Aurelia Chronograph was introduced in 1968.', visual: 'dial', query: 'Aurelia dial' }], ending: 'Follow for more.' }) }, prompt_eval_count: 10, eval_count: 20 })); }); });

let m: any;
before(async () => {
  await new Promise<void>(r => s3.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>(r => llmMock.listen(0, '127.0.0.1', () => r()));
  Object.assign(process.env, { S3_ACCESS_KEY_ID: KEYID, S3_SECRET_ACCESS_KEY: SECRET, WORKER_AUTH_TOKEN: 'worker-token-0123456789abcdef' });
  m = { ...(await import('../src/server/db')), ...(await import('../src/server/settings')), ...(await import('../src/server/objstore')), ...(await import('../src/server/runner')), ...(await import('../src/server/readiness')) };
  m.updateSettings({ notifications: { native: false }, cloud: { storage: { endpoint: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`, bucket: 'luxury-vault-test', region: 'auto', backupKeep: 2 } }, llm: { ollamaUrl: `http://127.0.0.1:${(llmMock.address() as AddressInfo).port}` } });
});

test('SigV4 matches the AWS-published test vectors (presigned URL and header auth)', () => {
  const cfg = { endpoint: 'https://s3.amazonaws.com', bucket: 'examplebucket', region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
  const now = new Date('2013-05-24T00:00:00Z');
  assert.ok(m.presign(cfg, 'test.txt', 86400, now, true).endsWith('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'));
  assert.ok(m.signRequest(cfg, 'GET', 'test.txt', { now, virtualHost: true, headers: { Range: 'bytes=0-9' } }).headers.authorization.endsWith('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'));
});

test('object storage (mock S3): round-trip test, private bucket detected, backups pruned, archive idempotent, unsafe keys refused', async () => {
  const t = await m.testStorage();
  assert.equal(t.ok, true, t.error); assert.equal(t.publicReadBlocked, true);
  assert.equal(sigFailures, 0, 'every request carried a valid signature');
  assert.equal([...objects.keys()].filter((k: string) => k.startsWith('temp/')).length, 0, 'test object cleaned up');
  const cfg = m.storageConfig();
  for (let i = 0; i < 3; i++) { await m.offsiteBackup(cfg, 2); await new Promise(r => setTimeout(r, 1100)); }
  const bks = await m.listObjects(cfg, 'backups/');
  assert.equal(bks.length, 2, 'pruned to the newest 2');
  assert.equal(objects.get(bks[0].key)!.subarray(0, 15).toString(), 'SQLite format 3', 'backup is a real SQLite snapshot');
  // Archive deliverables of an approved story once per render version.
  const dir = path.join(m.MEDIA_DIR, 'stories', 'arch'); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'render-v1-shorts.mp4'), 'video'); writeFileSync(path.join(dir, 'thumbnail-1.jpg'), 'jpg');
  m.docs.put('story', { id: 'arch', title: 'a', status: 'approved', renders: [{ version: 1, file: '/media/stories/arch/render-v1-shorts.mp4' }], package: { thumbnail: '/media/stories/arch/thumbnail-1.jpg' } });
  const mediaPath = (rel: string) => path.join(m.MEDIA_DIR, rel.replace(/^\/media\//, ''));
  assert.equal((await m.archiveDeliverables(cfg, mediaPath)).uploaded, 2);
  assert.equal((await m.archiveDeliverables(cfg, mediaPath)).uploaded, 0, 'idempotent per render version');
  assert.ok(objects.has('deliverables/arch/v1/render-v1-shorts.mp4'));
  await assert.rejects(m.fetchBackup(cfg, '../../etc/passwd'), /Invalid backup key/);
  const restored = await m.fetchBackup(cfg, bks[0].key);
  assert.ok(restored.startsWith(path.join(m.DATA_DIR, 'backups')));
  // Wrong credentials are reported, never hidden.
  process.env.S3_SECRET_ACCESS_KEY = 'wrong';
  const bad = await m.testStorage();
  assert.equal(bad.ok, false); assert.match(bad.error, /403/);
  process.env.S3_SECRET_ACCESS_KEY = SECRET;
});

test('public deployment auth: token required, constant-time compare, lockout after 10 failures, host-based CSRF, no path disclosure', async () => {
  const TOKEN = 'admin-token-0123456789abcdefghij';
  const { base } = await startServer({ LV_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'lv-auth-')), LV_NO_LOOPS: '1', LV_NO_KEYCHAIN: '1', LV_ADMIN_TOKEN: TOKEN, LV_REQUIRE_AUTH: '1' });
  assert.equal((await fetch(`${base}/api/settings`)).status, 401);
  assert.equal((await fetch(`${base}/api/settings`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status, 200);
  assert.equal((await fetch(`${base}/api/settings`, { headers: { Authorization: `Basic ${Buffer.from(`owner:${TOKEN}`).toString('base64')}` } })).status, 200, 'browser Basic auth');
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.dataDir, undefined, 'health does not reveal paths when public');
  assert.equal((await fetch(`${base}/api/ready`)).status, 200);
  const host = new URL(base).host;
  const post = (origin: string) => fetch(`${base}/api/stories`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, Origin: origin }, body: JSON.stringify({ title: 'csrf test' }) });
  assert.equal((await post(`https://${host}`)).status, 200, 'same host behind TLS proxy is allowed');
  assert.equal((await post('https://evil.example')).status, 403, 'other origins are refused');
  for (let i = 0; i < 10; i++) await fetch(`${base}/api/settings`, { headers: { Authorization: 'Bearer wrong' } });
  assert.equal((await fetch(`${base}/api/settings`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status, 429, 'locked out after repeated failures (even with the right token)');
  // The server refuses to listen publicly without a strong token.
  const weak = spawn(process.execPath, [SERVER], { env: { ...process.env, LV_HOST: '0.0.0.0', LV_ADMIN_TOKEN: 'short', LV_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'lv-weak-')), LV_PORT: String(await freePort()) } });
  const code = await new Promise(r => weak.on('exit', r));
  assert.equal(code, 1);
});

test('process roles: a separate worker process runs queued jobs; the kill switch stops claiming without losing the job', async () => {
  const data = mkdtempSync(path.join(os.tmpdir(), 'lv-roles-'));
  const env = { LV_DATA_DIR: data, LV_NO_KEYCHAIN: '1' };
  const web = await startServer({ ...env, LV_ROLE: 'web', LV_NO_LOOPS: '1' });
  await fetch(`${web.base}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cloud: { workersPaused: true }, notifications: { native: false } }) });
  const worker = await startServer({ ...env, LV_ROLE: 'worker', LV_WORKER_ID: 'cloud-worker-test', LV_NO_LOOPS: '' });
  const st = await (await fetch(`${web.base}/api/stories`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Role test' }) })).json();
  // Packaging a story with no render fails fast and deterministically — enough to prove which process ran it.
  // (A light job: heavy kinds like QC are rightly held while this Mac reports memory pressure.)
  const job = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'enqueue.cjs'), st.id, 'package'], { env: { ...process.env, LV_DATA_DIR: data, LV_NO_KEYCHAIN: '1' } }).toString());
  await new Promise(r => setTimeout(r, 5000));
  let jj = (await (await fetch(`${web.base}/api/jobs`)).json()).find((x: any) => x.id === job.id);
  assert.equal(jj.status, 'queued', 'paused workers do not claim');
  await fetch(`${web.base}/api/cloud/controls`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workersPaused: false }) });
  for (let i = 0; i < 60 && jj.status === 'queued'; i++) { await new Promise(r => setTimeout(r, 500)); jj = (await (await fetch(`${web.base}/api/jobs`)).json()).find((x: any) => x.id === job.id); }
  assert.equal(jj.worker, 'cloud-worker-test', 'the separate worker process claimed it');
  assert.ok(['failed', 'running'].includes(jj.status));
  const cloud = await (await fetch(`${web.base}/api/cloud`)).json();
  assert.equal(cloud.role, 'web');
  assert.ok(cloud.workers.some((w: any) => w.id === 'cloud-worker-test'));
  worker.proc.kill('SIGKILL');
});

test('daily render cap removes render from what a worker may claim', () => {
  m.updateSettings({ cloud: { maxRendersPerDay: 0 } });
  assert.deepEqual(m.claimableKinds(['voice', 'render', 'qc']), ['voice', 'qc']);
  m.updateSettings({ cloud: { maxRendersPerDay: 6, workersPaused: true } });
  assert.deepEqual(m.claimableKinds(['voice', 'render']), []);
  m.updateSettings({ cloud: { workersPaused: false } });
});

test('hybrid: this Mac claims a script job from a separate coordinator, runs it locally and submits only the output', async () => {
  const coordData = mkdtempSync(path.join(os.tmpdir(), 'lv-coord-'));
  const seed = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'hybridseed.cjs')], { env: { ...process.env, LV_DATA_DIR: coordData, LV_NO_KEYCHAIN: '1' } }).toString());
  const coord = await startServer({ LV_DATA_DIR: coordData, LV_NO_LOOPS: '1', LV_NO_KEYCHAIN: '1', LV_ROLE: 'web' });
  await fetch(`${coord.base}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runner: { useCloud: true } }) });
  m.updateSettings({ cloud: { mode: 'hybrid', coordinatorUrl: coord.base, hybridKinds: ['script'] } });
  const before = m.docs.list('story').length;
  const ran = await m.hybridPoll();
  assert.equal(ran, 'script');
  assert.equal(m.docs.list('story').length, before, 'temporary local copy removed');
  const st = await (await fetch(`${coord.base}/api/stories/${seed.storyId}`)).json();
  assert.equal(st.scripts.length, 1); assert.match(st.scripts[0].author, /^worker:.*-hybrid$/);
  const job = (await (await fetch(`${coord.base}/api/jobs`)).json()).find((j: any) => j.id === seed.jobId);
  assert.equal(job.status, 'done'); assert.match(job.worker, /-hybrid$/);
  assert.equal(await m.hybridPoll(), null, 'nothing left to claim');
  // Wrong token: refused by the coordinator, reported, nothing claimed.
  process.env.WORKER_AUTH_TOKEN = 'wrong-token-0123456789abcdef';
  await assert.rejects(m.hybridPoll(), /401/);
  process.env.WORKER_AUTH_TOKEN = 'worker-token-0123456789abcdef';
  m.updateSettings({ cloud: { mode: 'local', coordinatorUrl: '' } });
});

test('readiness reports live evidence and requires approval for deployment from the desktop', async () => {
  const r = await m.readiness();
  const dep = r.capabilities.find((c: any) => c.capability === 'Cloud deployment');
  assert.equal(dep.state, 'requires_approval');
  assert.ok(r.checks.some((c: any) => c.item === 'Operation while the Mac is off' && c.level === 'blocker'));
  const storage = r.capabilities.find((c: any) => c.area === 'Storage');
  assert.ok(['partial', 'verified_remote'].includes(storage.state), 'storage verified only after a real round-trip');
});

test('Mac ⇄ cloud handoff (mock S3): verified snapshot uploaded, Mac stops scheduling, take-back blocked during a cloud run, restore scheduled', async () => {
  const h = await import('../src/server/handoff');
  const out = await h.handOff('cloud');
  assert.equal(out.owner, 'cloud');
  assert.equal(objects.get('state/vault.db')!.subarray(0, 15).toString(), 'SQLite format 3');
  assert.equal(JSON.parse(objects.get('state/owner.json')!.toString()).owner, 'cloud');
  assert.equal(m.handedOff(), true, 'the Mac no longer schedules or claims jobs');
  objects.set('state/running.json', Buffer.from(JSON.stringify({ startedAt: new Date().toISOString() })));
  await assert.rejects(h.handOff('mac'), /still working/);
  objects.delete('state/running.json');
  const back = await h.handOff('mac');
  assert.equal(back.owner, 'mac'); assert.equal(m.handedOff(), false);
  assert.equal(JSON.parse(objects.get('state/owner.json')!.toString()).owner, 'mac');
  objects.set('state/vault.db', Buffer.from('not a database'));
  await assert.rejects(h.handOff('mac'), /not a database|integrity|file is not/i, 'a corrupt cloud state is refused');
  require('node:fs').rmSync(path.join(m.DATA_DIR, 'restore-pending'), { force: true });
});

test('cloud batch run (LV_BATCH): works the queue, writes a valid state snapshot and exits on idle', { timeout: 240_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lv-batch-')), out = path.join(dir, 'state-out.db');
  const p = spawn(process.execPath, [SERVER], { env: { ...process.env, LV_BATCH: '1', LV_NO_LOOPS: '', LV_BATCH_MINUTES: '5', LV_STATE_OUT: out, LV_DATA_DIR: path.join(dir, 'data'), LV_PORT: '0', LV_UI_DIR: '/nonexistent', LV_WORKER_ID: 'cloud-test' }, stdio: ['ignore', 'pipe', 'ignore'] });
  let log = ''; p.stdout!.on('data', d => { log += d; });
  const code = await new Promise<number>(r => p.on('exit', c => r(c ?? -1)));
  assert.equal(code, 0); assert.match(log, /LV_BATCH_DONE queue idle/);
  assert.equal(require('node:fs').readFileSync(out).subarray(0, 15).toString(), 'SQLite format 3');
});

test('storage settings: bucket NAME (B2 mixed case) accepted, endpoint with a path refused with a clear cause, B2 region derived, request path uses the name', () => {
  const saved = JSON.parse(JSON.stringify(m.getSettings().cloud.storage));
  assert.throws(() => m.updateSettings({ cloud: { storage: { endpoint: 'https://s3.us-east-005.backblazeb2.com/Luxury-Vault' } } }), /server address only/);
  assert.throws(() => m.updateSettings({ cloud: { storage: { bucket: 'my bucket/x' } } }), /bucket NAME/);
  m.updateSettings({ cloud: { storage: { endpoint: 'https://s3.us-east-005.backblazeb2.com/', bucket: 'Luxury-Vault', region: 'auto' } } });
  const cfg = m.storageConfig();
  assert.equal(cfg.endpoint, 'https://s3.us-east-005.backblazeb2.com'); assert.equal(cfg.bucket, 'Luxury-Vault'); assert.equal(cfg.region, 'us-east-005');
  const r = m.signRequest(cfg, 'PUT', 'state/x.json', { body: 'x' });
  assert.equal(new URL(r.url).pathname, '/Luxury-Vault/state/x.json');
  assert.match(r.headers.authorization, /\/us-east-005\/s3\/aws4_request/);
  m.updateSettings({ cloud: { storage: saved } });
});

test('take-back brings cloud media home without overwriting local files', async () => {
  const h = await import('../src/server/handoff');
  const cfg = m.storageConfig();
  objects.set('media/stories/tb/render-v1-shorts.mp4', Buffer.from('cloud video'));
  objects.set('media/stories/tb/thumb.jpg', Buffer.from('cloud thumb'));
  objects.set('media/../escape.txt', Buffer.from('x'));
  const local = path.join(m.MEDIA_DIR, 'stories', 'tb'); mkdirSync(local, { recursive: true }); writeFileSync(path.join(local, 'thumb.jpg'), 'local edited thumb');
  const r = await h.pullMedia(cfg);
  assert.equal(r.downloaded, 1); assert.deepEqual(r.conflicts, ['stories/tb/thumb.jpg']);
  assert.equal(require('node:fs').readFileSync(path.join(local, 'render-v1-shorts.mp4'), 'utf8'), 'cloud video');
  assert.equal(require('node:fs').readFileSync(path.join(local, 'thumb.jpg'), 'utf8'), 'local edited thumb', 'local file kept');
});

test('a failed hand-off leaves the Mac as owner (rollback reads the previous owner before flipping)', async () => {
  const h = await import('../src/server/handoff');
  m.kv.set('vault_owner', { owner: 'mac', at: 'before' });
  const live = m.docs.put('story', { id: 'liveacc', title: 'x', acceptance: { startedAt: new Date().toISOString(), role: 'all' } });
  await assert.rejects(h.handOff('cloud', { acceptance: true }), /already in progress/);
  assert.equal(m.kv.get('vault_owner', null).owner, 'mac'); assert.equal(m.handedOff(), false);
  m.docs.put('story', { id: live.id, acceptance: { ...live.acceptance, finishedAt: new Date().toISOString() } });
  // An upload failure after the acceptance story exists: owner restored, the story's jobs cancelled (not run on the Mac).
  const saved = m.getSettings().cloud.storage.endpoint;
  m.updateSettings({ cloud: { storage: { endpoint: 'http://127.0.0.1:9' } } });
  await assert.rejects(h.handOff('cloud', { acceptance: true }));
  m.updateSettings({ cloud: { storage: { endpoint: saved } } });
  assert.equal(m.kv.get('vault_owner', null).owner, 'mac');
  const failed = m.docs.list('story').find((s: any) => s.acceptance?.verdict === 'FAILED');
  assert.ok(failed && m.jobs.list({ storyId: failed.id }).every((j: any) => j.status === 'cancelled'));
});

test('media pull respects a byte budget and resumes without re-downloading', async () => {
  const h = await import('../src/server/handoff');
  const cfg = m.storageConfig();
  for (const n of ['a', 'b', 'c']) objects.set(`media/stories/budget/${n}.bin`, Buffer.alloc(1000, 1));
  const first = await h.pullMedia(cfg, 2500);
  assert.equal(first.downloaded, 2); assert.equal(first.pending, 1); assert.equal(first.pendingBytes, 1000);
  const second = await h.pullMedia(cfg, 2500);
  assert.equal(second.downloaded, 1); assert.equal(second.pending, 0, 'resumes with only what is left');
});

test('hand-off status survives unreachable storage, and take-back refuses without changing anything', async () => {
  const h = await import('../src/server/handoff');
  m.kv.set('vault_owner', { owner: 'cloud', at: 'x' });
  const saved = m.getSettings().cloud.storage.endpoint;
  m.updateSettings({ cloud: { storage: { endpoint: 'http://127.0.0.1:9' } } });
  const st: any = await h.handoffStatus();
  assert.equal(st.local.owner, 'cloud'); assert.match(st.remoteError, /unreachable/);
  await assert.rejects(h.handOff('mac'), /Can't take back now/);
  assert.equal(m.kv.get('vault_owner', null).owner, 'cloud', 'ownership unchanged');
  m.updateSettings({ cloud: { storage: { endpoint: saved } } });
  m.kv.set('vault_owner', { owner: 'mac', at: 'y' });
});
