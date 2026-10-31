// Scheduler and worker failure scenarios, in-process against an isolated database. No network, no YouTube.
import './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { docs, jobs, events, classify, DATA_DIR } from '../src/server/db';
import { updateSettings } from '../src/server/settings';
import { tick, runJob, setRunnerState, upcomingSlots } from '../src/server/runner';
import { STAGE_FNS } from '../src/server/pipeline';

const raw = () => new DatabaseSync(path.join(DATA_DIR, 'vault.db'));
const clearBackoff = (id: string) => raw().prepare('UPDATE jobs SET not_before=NULL WHERE id=?').run(id);
updateSettings({ notifications: { native: false }, runner: { timezone: 'America/New_York', slots: ['09:00', '12:00', '15:00', '18:00', '21:00'], days: [0, 1, 2, 3, 4, 5, 6], videosPerWeek: 35, prepHours: 72, maxActive: 3, autoDiscover: false } });

test('missed slot: an unfinished story is moved to the next free slot and the miss is recorded', async () => {
  setRunnerState('running', 'test');
  const past = new Date(Date.now() - 2 * 36e5).toISOString();
  const st = docs.put('story', { status: 'in_production', title: 'Missed slot story', slot: past });
  await tick();
  const after = docs.get('story', st.id)!;
  assert.ok(Date.parse(after.slot) > Date.now(), 'rescheduled into the future');
  assert.deepEqual(after.missedSlots, [past]);
  assert.ok(events.list({ storyId: st.id }).some(e => /Missed slot/.test(e.message)));
  docs.put('story', { id: st.id, status: 'archived', slot: null });
});

test('two scheduler triggers at once: no duplicate jobs, no slot assigned twice, maxActive respected', async () => {
  for (const s of docs.list('story')) docs.put('story', { id: s.id, status: 'archived', slot: null });
  for (const j of jobs.list({ status: 'queued' })) jobs.cancel(j.id);
  for (let i = 0; i < 5; i++) docs.put('story', { status: 'idea', title: `Idea ${i} Rolex Daytona`, score: 50 + i });
  await Promise.all([tick(), tick(), tick()]);
  const active = docs.list('story').filter(s => s.status === 'in_production');
  assert.equal(active.length, 3, 'maxActive = 3');
  assert.equal(new Set(active.map(s => s.slot)).size, 3, 'distinct slots');
  for (const s of active) assert.equal(jobs.list({ storyId: s.id }).filter(j => j.status === 'queued').length, 1, 'exactly one live job per story');
});

test('stop: queued work is cancelled, running work is left to finish, nothing new starts', async () => {
  const active = docs.list('story').filter(s => s.status === 'in_production');
  const running = jobs.claim('mac', ['research'], 'local')!;
  assert.ok(running);
  const { cancelled } = setRunnerState('stopped', 'test');
  assert.ok(cancelled >= 1);
  assert.equal(jobs.get(running.id)!.status, 'running', 'active job not killed mid-write');
  assert.equal(jobs.list({ status: 'queued' }).length, 0);
  await tick();
  assert.equal(jobs.list({ status: 'queued' }).length, 0, 'stopped runner starts nothing');
  jobs.finish(running.id, 'mac');
  for (const s of active) docs.put('story', { id: s.id, status: 'archived', slot: null });
});

test('repeated transient failure: bounded attempts with backoff, then the story is blocked and not re-queued', async () => {
  setRunnerState('running', 'test');
  const st = docs.put('story', { status: 'in_production', title: 'Voice with a flaky network', research: { claims: [] }, scripts: [] });
  const real = STAGE_FNS.voice;
  STAGE_FNS.voice = async () => { throw new Error('socket hang up'); }; // a genuinely transient failure
  try {
    const j = jobs.enqueue(st.id, 'voice', { maxAttempts: 3 })!;
    for (let i = 0; i < 3; i++) {
      clearBackoff(j.id);
      const c = jobs.claim('mac', ['voice'], 'local')!;
      assert.equal(c.id, j.id);
      await runJob(c, 'mac');
    }
    const final = jobs.get(j.id)!;
    assert.equal(final.status, 'failed'); assert.equal(final.attempts, 3);
    assert.equal(docs.get('story', st.id)!.status, 'blocked');
    await tick();
    assert.equal(jobs.list({ storyId: st.id }).filter(x => x.status === 'queued').length, 0, 'blocked story is not retried by the scheduler');
  } finally { STAGE_FNS.voice = real; }
  // A missing upstream output can never succeed: one attempt, no retries.
  const noScript = docs.put('story', { status: 'in_production', title: 'Voice without script', research: { claims: [] }, scripts: [] });
  const k = jobs.enqueue(noScript.id, 'voice', { maxAttempts: 3 })!;
  await runJob(jobs.claim('mac', ['voice'], 'local')!, 'mac');
  assert.equal(jobs.get(k.id)!.status, 'failed'); assert.equal(jobs.get(k.id)!.attempts, 1);
});

test('a database failure while recording a job failure does not crash the worker; the lease reaper recovers', async () => {
  const st = docs.put('story', { status: 'in_production', title: 'DB failure story' });
  const j = jobs.enqueue(st.id, 'voice')!;
  const c = jobs.claim('mac', ['voice'], 'local')!;
  const orig = jobs.fail;
  (jobs as any).fail = () => { throw new Error('SQLITE_FULL: database or disk is full'); };
  try { await assert.doesNotReject(runJob(c, 'mac')); }
  finally { (jobs as any).fail = orig; }
  assert.equal(jobs.get(j.id)!.status, 'running', 'outcome not recorded');
  raw().prepare("UPDATE jobs SET lease_until='2000-01-01T00:00:00Z' WHERE id=?").run(j.id);
  assert.equal(jobs.reapStale(5 * 60_000), 1);
  assert.equal(jobs.get(j.id)!.status, 'queued', 'requeued for another attempt');
});

test('AI timeouts, rate limits and network loss are transient; the schedule is DST-safe for the 5-slot day', () => {
  assert.equal(classify(new Error('The operation was aborted due to timeout')), 'transient');
  assert.equal(classify(new Error('OpenAI 429: rate limit')), 'transient');
  assert.equal(classify(new Error('fetch failed')), 'transient');
  assert.equal(classify(new Error('Ollama unreachable at http://127.0.0.1:11434')), 'transient');
  const slots = upcomingSlots(new Date('2026-10-31T12:00:00Z'), 3).map(d => d.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  assert.deepEqual([...new Set(slots)].sort(), ['09:00', '12:00', '15:00', '18:00', '21:00']);
});
