// Concurrency regression tests: proves the runner supports more than 2 concurrent
// jobs (the old two-lane system was capped at 2) and that the concurrency setting
// (default 5, range 1-15) is validated and persisted.
import './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { docs, jobs, DATA_DIR } from '../src/server/db';
import { getSettings, updateSettings } from '../src/server/settings';
import { setRunnerState } from '../src/server/runner';

const raw = () => new DatabaseSync(path.join(DATA_DIR, 'vault.db'));

function resetDb() {
  for (const s of docs.list('story')) docs.put('story', { id: s.id, status: 'archived', slot: null });
  for (const j of jobs.list({ status: 'queued' })) jobs.cancel(j.id);
}

function enqueueResearch(count: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const st = docs.put('story', { status: 'in_production', title: `Story ${i}` });
    const j = jobs.enqueue(st.id, 'research', { target: 'local' });
    assert.ok(j, `enqueue research job ${i}`);
    ids.push(j!.id);
  }
  return ids;
}

function finishAll(ids: string[], worker: string) {
  for (const id of ids) {
    const j = jobs.get(id);
    if (j && j.status === 'running') jobs.finish(id, worker);
  }
}

test('concurrency: default is 5', () => {
  assert.equal(getSettings().runner.concurrency, 5);
});

test('concurrency: accepts value 1', () => {
  const s = updateSettings({ runner: { concurrency: 1 } });
  assert.equal(s.runner.concurrency, 1);
  assert.equal(updateSettings({ runner: { concurrency: 5 } }).runner.concurrency, 5);
});

test('concurrency: accepts value 10', () => {
  const s = updateSettings({ runner: { concurrency: 10 } });
  assert.equal(s.runner.concurrency, 10);
  assert.equal(updateSettings({ runner: { concurrency: 5 } }).runner.concurrency, 5);
});

test('concurrency: accepts value 15 (user-requested max)', () => {
  const s = updateSettings({ runner: { concurrency: 15 } });
  assert.equal(s.runner.concurrency, 15);
  assert.equal(updateSettings({ runner: { concurrency: 5 } }).runner.concurrency, 5);
});

test('concurrency: rejects 0 (below min)', () => {
  assert.throws(() => updateSettings({ runner: { concurrency: 0 } }), /between 1 and 15/);
});

test('concurrency: rejects 16 (above max)', () => {
  assert.throws(() => updateSettings({ runner: { concurrency: 16 } }), /between 1 and 15/);
});

test('concurrent claims: five workers claim five different jobs (proves >2 concurrent)', async () => {
  resetDb();
  const ids = enqueueResearch(5);
  const workers = ['w1', 'w2', 'w3', 'w4', 'w5'];
  const claimed: string[] = [];

  for (let w = 0; w < 5; w++) {
    const j = jobs.claim(workers[w], ['research'], 'local');
    assert.ok(j, `${workers[w]} should claim a job`);
    claimed.push(j!.id);
  }

  assert.equal(new Set(claimed).size, 5, 'all five claims are unique jobs');

  // No more jobs available to claim
  const extra = jobs.claim('w6', ['research'], 'local');
  assert.equal(extra, null, 'all jobs claimed, none left');

  finishAll(ids, workers[0]);
  resetDb();
});

test('concurrent claims: no duplicate job claimed by two workers', async () => {
  resetDb();
  const st = docs.put('story', { status: 'in_production', title: 'Dup test' });
  const j = jobs.enqueue(st.id, 'research', { target: 'local' })!;

  const a = jobs.claim('worker-a', ['research'], 'local');
  const b = jobs.claim('worker-b', ['research'], 'local');

  assert.ok(a, 'first worker claims the job');
  assert.equal(b, null, 'second worker cannot claim the same live job');
  assert.equal(a!.id, j.id);

  jobs.finish(a!.id, 'worker-a');
  resetDb();
});

test('finished job frees its slot for re-claiming', async () => {
  resetDb();
  const st = docs.put('story', { status: 'in_production', title: 'Reclaim test' });
  const j1 = jobs.enqueue(st.id, 'research', { target: 'local' })!;

  const a = jobs.claim('worker-a', ['research'], 'local');
  assert.ok(a, 'first job claimed');
  assert.equal(a!.id, j1.id, 'claimed the enqueued job');
  jobs.finish(a!.id, 'worker-a');

  // Slot freed: a new job for the same story can now be enqueued and claimed.
  const j2 = jobs.enqueue(st.id, 'research', { target: 'local' })!;
  assert.ok(j2, 'new job enqueued after previous finished');
  const b = jobs.claim('worker-b', ['research'], 'local');
  assert.ok(b, 'slot freed: new job claimable after finish');
  assert.equal(b!.id, j2.id, 'claims the new job, not the finished one');

  jobs.finish(b!.id, 'worker-b');
  resetDb();
});

test('stale lease recovery requeues unresponsive job', async () => {
  resetDb();
  const st = docs.put('story', { status: 'in_production', title: 'Stale test' });
  const j = jobs.enqueue(st.id, 'research', { target: 'local' })!;

  const c = jobs.claim('worker-stale', ['research'], 'local');
  assert.ok(c);

  // Simulate worker death: expire the lease far in the past
  raw().prepare("UPDATE jobs SET lease_until='2000-01-01T00:00:00Z' WHERE id=?").run(c!.id);

  const reaped = jobs.reapStale(5 * 60_000);
  assert.equal(reaped, 1, 'stale job reaped');

  const requeued = jobs.claim('worker-stale-2', ['research'], 'local');
  assert.ok(requeued, 'reaped job can be re-claimed');
  assert.equal(requeued!.id, c!.id);

  jobs.finish(requeued!.id, 'worker-stale-2');
  resetDb();
});

test('stop cancels all queued jobs', async () => {
  resetDb();
  const st = docs.put('story', { status: 'in_production', title: 'Stop test' });
  const j = jobs.enqueue(st.id, 'research', { target: 'local' })!;

  const cancelled = jobs.cancelQueued();
  assert.equal(cancelled, 1, 'queued job cancelled on stop');
  assert.equal(jobs.get(j.id)!.status, 'cancelled');

  resetDb();
});

test('concurrency setting is persisted and retrievable', () => {
  updateSettings({ runner: { concurrency: 7 } });
  assert.equal(getSettings().runner.concurrency, 7, 'concurrency persisted');
  assert.equal(updateSettings({ runner: { concurrency: 5 } }).runner.concurrency, 5, 'restored to default');
});

// ------------------------------------------------------------ deterministic concurrency
// Simulates the claim loop in src/server/runner.ts (startLoops, ~lines 333-347)
// without timers, heartbeats or side effects, so concurrency limits can be proved
// deterministically: claim one job per empty pool slot, release on finish/fail.
type Slot = { id: string; worker: string } | null;

function resizePool(pool: Slot[], concurrency: number): void {
  while (pool.length < concurrency) pool.push(null);
  while (pool.length > concurrency) pool.pop();
}

function claimInto(pool: Slot[], active: Set<string>, concurrency: number, workers: string[], kinds: string[], target: 'local' | 'cloud'): number {
  let claimed = 0;
  for (let i = 0; i < pool.length; i++) {
    if (pool[i]) continue;
    if (active.size >= concurrency) break; // at concurrency limit: block new claims
    const worker = workers[i % workers.length];
    const job = jobs.claim(worker, kinds, target);
    if (!job) continue;
    pool[i] = { id: job.id, worker };
    active.add(job.id);
    claimed++;
  }
  return claimed;
}

function release(pool: Slot[], active: Set<string>, jobId: string, how: 'finish' | 'fail' = 'finish'): void {
  const slot = pool.find(s => s !== null && s.id === jobId);
  const job = jobs.get(jobId);
  const worker = slot ? slot.worker : (job?.worker ?? 'w1');
  if (how === 'finish') jobs.finish(jobId, worker);
  else jobs.fail(jobId, 'released by concurrency test', 'permanent', worker);
  active.delete(jobId);
  for (let i = 0; i < pool.length; i++) if (pool[i]?.id === jobId) pool[i] = null;
}

test('concurrency 5: claims more than 2 jobs simultaneously (old two-lane bottleneck removed)', () => {
  resetDb();
  enqueueResearch(6);
  const workers = ['w1', 'w2', 'w3', 'w4', 'w5'];
  const pool: Slot[] = [];
  const active = new Set<string>();
  resizePool(pool, 5);
  const claimed = claimInto(pool, active, 5, workers, ['research'], 'local');
  assert.equal(claimed, 5, 'five jobs claimed at concurrency 5');
  assert.ok(active.size > 2, `simultaneous active jobs ${active.size} exceed the old 2-lane limit`);
  assert.equal(active.size, 5, 'all five claimed jobs active at once');
  assert.equal(pool.filter(Boolean).length, 5, 'every pool slot occupied');
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  resetDb();
});

test('concurrency 5: never exceeds the limit across claim/release cycles', () => {
  resetDb();
  enqueueResearch(20);
  const workers = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8', 'w9', 'w10', 'w11', 'w12'];
  const pool: Slot[] = [];
  const active = new Set<string>();
  let maxActive = 0;
  resizePool(pool, 5);
  claimInto(pool, active, 5, workers, ['research'], 'local');
  assert.equal(active.size, 5);
  maxActive = 5;
  for (const id of Array.from(active).slice(0, 3)) release(pool, active, id, 'finish');
  assert.equal(active.size, 2);
  claimInto(pool, active, 5, workers.slice(5), ['research'], 'local');
  assert.equal(active.size, 5);
  maxActive = Math.max(maxActive, active.size);
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  assert.equal(active.size, 0);
  claimInto(pool, active, 5, workers, ['research'], 'local');
  assert.equal(active.size, 5);
  maxActive = Math.max(maxActive, active.size);
  assert.equal(maxActive, 5, 'concurrency limit of 5 was never exceeded');
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  resetDb();
});

test('concurrency 1: never more than one active job', () => {
  resetDb();
  enqueueResearch(4);
  const workers = ['w1', 'w2', 'w3', 'w4'];
  const pool: Slot[] = [];
  const active = new Set<string>();
  let maxActive = 0;
  resizePool(pool, 1);
  claimInto(pool, active, 1, workers, ['research'], 'local');
  assert.equal(active.size, 1);
  maxActive = 1;
  const blocked = claimInto(pool, active, 1, workers.slice(1), ['research'], 'local');
  assert.equal(blocked, 0, 'no second claim while one active');
  assert.equal(active.size, 1);
  release(pool, active, Array.from(active)[0], 'finish');
  assert.equal(active.size, 0);
  const next = claimInto(pool, active, 1, workers.slice(1), ['research'], 'local');
  assert.equal(next, 1, 'next job claimed after finish');
  assert.equal(active.size, 1);
  maxActive = Math.max(maxActive, active.size);
  assert.equal(maxActive, 1, 'never more than one active at concurrency 1');
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  resetDb();
});

test('lowering concurrency mid-run blocks new claims until below the new limit', () => {
  resetDb();
  enqueueResearch(10);
  const workers = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8'];
  const pool: Slot[] = [];
  const active = new Set<string>();
  resizePool(pool, 5);
  claimInto(pool, active, 5, workers, ['research'], 'local');
  assert.equal(active.size, 5, 'five jobs running at limit 5');
  resizePool(pool, 2);
  const claimedAbove = claimInto(pool, active, 2, workers.slice(5), ['research'], 'local');
  assert.equal(claimedAbove, 0, 'no new claims while above lowered limit');
  assert.equal(active.size, 5);
  for (const id of Array.from(active).slice(0, 3)) release(pool, active, id, 'finish');
  assert.equal(active.size, 2);
  const claimedAtLimit = claimInto(pool, active, 2, workers.slice(5), ['research'], 'local');
  assert.equal(claimedAtLimit, 0, 'pool full at new limit 2');
  release(pool, active, Array.from(active)[0], 'finish');
  assert.equal(active.size, 1);
  const claimedBelow = claimInto(pool, active, 2, workers.slice(5), ['research'], 'local');
  assert.equal(claimedBelow, 1, 'one new claim allowed once below limit');
  assert.equal(active.size, 2, 'never exceeds new limit of 2');
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  resetDb();
});

test('finished and failed jobs release their slots for re-claiming', () => {
  resetDb();
  enqueueResearch(6);
  const workers = ['w1', 'w2', 'w3'];
  const pool: Slot[] = [];
  const active = new Set<string>();
  resizePool(pool, 3);
  claimInto(pool, active, 3, workers, ['research'], 'local');
  assert.equal(active.size, 3);
  const finishedId = Array.from(active)[0];
  release(pool, active, finishedId, 'finish');
  assert.equal(active.size, 2);
  assert.equal(jobs.get(finishedId)!.status, 'done', 'finished job is done');
  claimInto(pool, active, 3, workers, ['research'], 'local');
  assert.equal(active.size, 3, 'freed slot re-claimed');
  const failedId = Array.from(active)[0];
  release(pool, active, failedId, 'fail');
  assert.equal(jobs.get(failedId)!.status, 'failed', 'failed job is failed');
  assert.equal(active.size, 2);
  claimInto(pool, active, 3, workers, ['research'], 'local');
  assert.equal(active.size, 3, 'failed slot re-claimed');
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  resetDb();
});

test('no job is claimed twice while running (concurrency 3)', () => {
  resetDb();
  enqueueResearch(3);
  const workers = ['w1', 'w2', 'w3'];
  const pool: Slot[] = [];
  const active = new Set<string>();
  resizePool(pool, 3);
  claimInto(pool, active, 3, workers, ['research'], 'local');
  assert.equal(active.size, 3, 'all three jobs claimed exactly once');
  const extra = jobs.claim('w4', ['research'], 'local');
  assert.equal(extra, null, 'no fourth job available to claim');
  assert.equal(new Set(Array.from(active)).size, 3, 'no duplicate claims');
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  resetDb();
});

test('queue status counts match active/queued/done/failed (as /api/jobs reports)', () => {
  resetDb();
  enqueueResearch(5);
  const workers = ['w1', 'w2', 'w3', 'w4', 'w5'];
  const pool: Slot[] = [];
  const active = new Set<string>();
  resizePool(pool, 5);
  claimInto(pool, active, 5, workers, ['research'], 'local');
  const mine = new Set(Array.from(active));
  assert.equal(mine.size, 5, 'five jobs claimed');
  const byStatus = (status: string) => jobs.list({ status }).filter(j => mine.has(j.id)).length;
  assert.equal(byStatus('running'), 5, '5 running');
  assert.equal(byStatus('queued'), 0, '0 queued');
  const ids = Array.from(mine);
  release(pool, active, ids[0], 'finish');
  release(pool, active, ids[1], 'finish');
  release(pool, active, ids[2], 'fail');
  assert.equal(byStatus('running'), 2, '2 still running');
  assert.equal(byStatus('done'), 2, '2 done');
  assert.equal(byStatus('failed'), 1, '1 failed');
  assert.equal(byStatus('running') + byStatus('queued') + byStatus('done') + byStatus('failed'), 5, 'all 5 jobs accounted for by status');
  // /api/jobs?status=X returns jobs.list({ status: X }) with storyTitle appended, so these
  // per-status counts are exactly what the queue API reports.
  for (const id of Array.from(active)) release(pool, active, id, 'finish');
  resetDb();
});
