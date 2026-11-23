import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { jobs, docs, kv, events, redact, classify, JobError, backup, scheduleRestore } from '../src/server/db';

test('enqueue is idempotent: one live job per story+stage', () => {
  const a = jobs.enqueue('s1', 'research');
  const b = jobs.enqueue('s1', 'research');
  assert.ok(a); assert.equal(b, null);
  assert.equal(jobs.list({ storyId: 's1' }).length, 1);
});

test('claim is atomic and respects target and kinds', () => {
  jobs.enqueue('s2', 'render', { target: 'local' });
  assert.equal(jobs.claim('cloud-1', ['render'], 'cloud'), null, 'cloud worker must not take local-only jobs');
  const j = jobs.claim('mac', ['render'], 'local');
  assert.ok(j); assert.equal(j!.status, 'running'); assert.equal(j!.attempts, 1); assert.ok(j!.lease_until);
  assert.equal(jobs.claim('mac-2', ['render'], 'local'), null, 'already claimed');
  assert.equal(jobs.progress(j!.id, 50, 'x', 'intruder'), false, 'non-owner cannot renew the lease');
  assert.equal(jobs.finish(j!.id, 'intruder'), false, 'non-owner cannot complete');
  assert.equal(jobs.finish(j!.id, 'mac'), true);
});

test('only transient failures retry, with exponential backoff; permanent ones stop', () => {
  jobs.enqueue('s3', 'voice', { maxAttempts: 3 });
  const j = jobs.claim('w', ['voice'], 'local')!;
  assert.equal(jobs.fail(j.id, 'socket hang up', 'transient', 'w'), 'requeued');
  const r = jobs.get(j.id)!;
  assert.equal(r.status, 'queued'); assert.ok(Date.parse(r.not_before!) > Date.now() + 25_000);
  assert.equal(jobs.claim('w', ['voice'], 'local'), null, 'backoff respected');
  jobs.enqueue('s4', 'publish');
  const p = jobs.claim('w', ['publish'], 'local')!;
  assert.equal(jobs.fail(p.id, 'invalid_grant', 'auth', 'w'), 'failed', 'auth errors never retry');
  assert.equal(jobs.get(p.id)!.error_class, 'auth');
});

test('attempts are capped', () => {
  jobs.enqueue('s5', 'qc', { maxAttempts: 2 });
  for (let i = 0; i < 2; i++) {
    const j = jobs.list({ storyId: 's5' })[0];
    // clear backoff so the test does not wait
    if (j.not_before) execFileSync(process.execPath, ['-e', `const {DatabaseSync}=require('node:sqlite');new DatabaseSync(${JSON.stringify(path.join(DATA, 'vault.db'))}).prepare("UPDATE jobs SET not_before=NULL WHERE id=?").run(${JSON.stringify(j.id)})`]);
    const c = jobs.claim('w', ['qc'], 'local')!;
    jobs.fail(c.id, 'ETIMEDOUT', 'transient', 'w');
  }
  assert.equal(jobs.list({ storyId: 's5' })[0].status, 'failed');
});

test('expired leases are reaped; restart recovery requeues the dead worker’s jobs', () => {
  jobs.enqueue('s6', 'render');
  const j = jobs.claim('crashed', ['render'], 'local')!;
  execFileSync(process.execPath, ['-e', `const {DatabaseSync}=require('node:sqlite');new DatabaseSync(${JSON.stringify(path.join(DATA, 'vault.db'))}).prepare("UPDATE jobs SET lease_until='2000-01-01T00:00:00Z' WHERE id=?").run(${JSON.stringify(j.id)})`]);
  assert.equal(jobs.reapStale(5 * 60_000), 1);
  assert.equal(jobs.get(j.id)!.status, 'queued');
  const again = jobs.claim('mac', ['render'], 'local')!;
  assert.equal(jobs.requeueWorker('mac'), 1);
  assert.equal(jobs.get(again.id)!.status, 'queued');
});

test('concurrent claimers in separate processes never double-claim', async () => {
  const N = 200; // enough work that 4 simultaneous claimers genuinely contend
  for (let i = 0; i < N; i++) jobs.enqueue(`c${i}`, 'concurrency');
  const claimer = path.join(__dirname, 'claimer.cjs');
  const startAt = Date.now() + 1500;
  const run = (id: string) => new Promise<string[]>((res, rej) => { const p = spawn(process.execPath, [claimer, id, String(startAt)], { env: process.env }); let out = ''; p.stdout.on('data', d => (out += d)); p.on('close', c => c === 0 ? res(JSON.parse(out)) : rej(new Error(`claimer ${id} exited ${c}`))); });
  const results = await Promise.all(['a', 'b', 'c', 'd'].map(run));
  const all = results.flat();
  assert.equal(all.length, N, 'every job claimed exactly once');
  assert.equal(new Set(all).size, N, 'no job claimed twice');
  assert.ok(results.filter(r => r.length).length >= 2, 'work was actually shared');
});

test('documents persist and merge', () => {
  const d = docs.put('story', { status: 'idea', title: 'A' });
  docs.put('story', { id: d.id, angle: 'B' });
  const g = docs.get('story', d.id)!;
  assert.equal(g.title, 'A'); assert.equal(g.angle, 'B'); assert.equal(g.status, 'idea');
});

test('secrets are redacted from logs and job errors', () => {
  assert.equal(redact('GET /x?key=AIzaSyA1234567890123456789012345678901&foo=1'), 'GET /x?key=[redacted]&foo=1');
  assert.equal(redact('Authorization: Bearer ya29.abc-DEF'), 'Authorization: Bearer [redacted]');
  assert.match(redact('{"refresh_token":"1//secret"}'), /\[redacted\]/);
  events.log('error', 'test', 'failed with token=abc123');
  assert.equal(events.list({ scope: 'test' })[0].message, 'failed with token=[redacted]');
  jobs.enqueue('s7', 'script'); const j = jobs.claim('w', ['script'], 'local')!;
  jobs.fail(j.id, 'boom sk-abcdefghijklmnop', 'permanent', 'w');
  assert.equal(jobs.get(j.id)!.error, 'boom [redacted]');
});

test('error classification', () => {
  assert.equal(classify(new Error('fetch failed')), 'transient');
  assert.equal(classify(new Error('YouTube API 401: x')), 'auth');
  assert.equal(classify(new JobError('x', 'rights')), 'rights');
  assert.equal(classify(new Error('Story is not approved')), 'permanent');
});

test('backup and scheduled restore (applied by the next process start)', () => {
  kv.set('marker', { v: 'before' });
  const file = path.join(DATA, 'backups', 'test.db');
  backup(file);
  kv.set('marker', { v: 'after' });
  scheduleRestore('test.db');
  const read = `require(${JSON.stringify(path.join(__dirname, 'readmarker.cjs'))})`;
  const out = execFileSync(process.execPath, ['-e', read], { env: process.env }).toString().trim();
  assert.equal(out, 'before');
  assert.ok(!existsSync(path.join(DATA, 'restore-pending')));
  assert.throws(() => scheduleRestore('../../etc/passwd'), /not found/);
});

test('story lists skip archived stories by default (indexed), on request include them; titles see everything', async () => {
  const { DATA_DIR } = await import('../src/server/db');
  const { DatabaseSync } = await import('node:sqlite');
  const live = docs.put('story', { status: 'idea', title: 'Live list story' });
  const gone = docs.put('story', { status: 'archived', title: 'Archived list story' });
  const none = docs.put('story', { title: 'No status story' });
  const ids = (xs: any[]) => new Set(xs.map(x => x.id));
  const def = ids(docs.list('story'));
  assert.ok(def.has(live.id) && def.has(none.id) && !def.has(gone.id));
  assert.ok(ids(docs.list('story', undefined, { archived: true })).has(gone.id));
  assert.ok(docs.titles('story').includes('Archived list story'));
  const plan = new DatabaseSync(path.join(DATA_DIR, 'vault.db'), { readOnly: true })
    .prepare("EXPLAIN QUERY PLAN SELECT * FROM docs WHERE kind='story' AND (status IS NULL OR status < 'archived' OR status > 'archived')").all().map((r: any) => r.detail).join(' | ');
  assert.match(plan, /docs_kind_status/, plan);
});

test('pruneIntermediates removes only regenerable working files of finished stories', async () => {
  const { pruneIntermediates } = await import('../src/server/retention');
  const { MEDIA_DIR } = await import('../src/server/db');
  const fs = await import('node:fs'); const p = await import('node:path');
  const make = (status: string) => {
    const s = docs.put('story', { status, title: `prune ${status}` });
    const dir = p.join(MEDIA_DIR, 'stories', s.id); fs.mkdirSync(p.join(dir, 'captions-v2'), { recursive: true });
    for (const f of ['narration-v2.wav', 'narration-v2.paced.wav', 'narration-v2.m4a', 'render-v2-abc.mp4', 'thumbnail-1.jpg', 'thumb-frame-0.jpg', 'thumb-text-0.png', 'qc-frame-3.jpg', 'captions-v2.srt', 'captions-v2/c0.png']) fs.writeFileSync(p.join(dir, f), 'x');
    return dir;
  };
  const done = make('published'), busy = make('awaiting_approval');
  const r = pruneIntermediates();
  assert.ok(r.removed >= 6);
  assert.deepEqual(fs.readdirSync(done).sort(), ['captions-v2.srt', 'narration-v2.m4a', 'render-v2-abc.mp4', 'thumbnail-1.jpg']);
  assert.equal(fs.readdirSync(busy).length, 10, 'a story still in review keeps everything');
});

test('one Short at a time: a claim is limited to the focused Short, long-form and system jobs stay claimable', () => {
  const a = docs.put('story', { status: 'in_production', title: 'focus A' }), b = docs.put('story', { status: 'in_production', title: 'focus B' });
  const l = docs.put('story', { status: 'in_production', title: 'focus L', format: 'longform' });
  jobs.enqueue(b.id, 'script'); jobs.enqueue(l.id, 'script');
  const first = jobs.claim('w-focus', ['script'], 'local', a.id);
  assert.equal(first?.story_id, l.id, 'with A focused, B is skipped and the long-form job is taken');
  assert.equal(jobs.claim('w-focus', ['script'], 'local', a.id), null, 'B still waits while A holds the focus');
  assert.equal(jobs.claim('w-focus', ['script'], 'local', null)?.story_id, b.id, 'no focus: any Short may start');
});
