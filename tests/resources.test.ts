// Resource manager: admission rules, priority/pause in the shared job queue, estimates from real history.
import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
void DATA;
import { admissible, classOf, eta, history, memory, disk, snapshot } from '../src/server/resources';
import { jobs, docs } from '../src/server/db';
import { updateSettings, getSettings } from '../src/server/settings';

const P = { maxJobs: 5, maxRenders: 1, maxNarration: 1, maxQc: 1, maxLight: 4, ramBudgetGb: 6, ramReserveGb: 2, minFreeDiskGb: 5 };
const ok = { availableGb: 8, pressure: 'normal' }, disk20 = { freeGb: 20 };

test('admission: one render at a time, light work continues beside it (a long render never blocks Shorts research)', () => {
  const g = admissible([{ kind: 'render' }], ok, disk20, P);
  assert.ok(!g.allowed.includes('render')); assert.match(g.held.render, /render limit 1/);
  assert.ok(g.allowed.includes('research') && g.allowed.includes('script'));
  assert.equal(classOf('voice'), 'narration'); assert.equal(classOf('footage'), 'light');
});

test('admission: total job slots, memory pressure, budget, macOS reserve and disk all hold work back', () => {
  assert.deepEqual(admissible(Array(5).fill({ kind: 'research' }), ok, disk20, P).allowed, [], 'all slots full');
  const warn = admissible([], { availableGb: 8, pressure: 'warning' }, disk20, P);
  assert.ok(warn.allowed.includes('research') && !warn.allowed.includes('render'), 'pressure warning: only light work');
  assert.deepEqual(admissible([], { availableGb: 8, pressure: 'critical' }, disk20, P).allowed, [], 'critical: nothing new');
  assert.match(admissible([{ kind: 'voice' }], ok, disk20, { ...P, ramBudgetGb: 2 }).held.render, /budget 2 GB/);
  assert.match(admissible([], { availableGb: 3, pressure: 'normal' }, disk20, P).held.render, /less than 2 GB free/);
  assert.match(admissible([], ok, { freeGb: 3 }, P).held.render, /disk below 5 GB/);
  assert.ok(admissible([], ok, { freeGb: 3 }, P).allowed.includes('research'), 'low disk still allows light work');
});

test('queue: higher priority is claimed first; paused jobs are skipped yet still prevent a duplicate stage', () => {
  const a = jobs.enqueue('rm-a', 'research')!, b = jobs.enqueue('rm-b', 'research', { priority: 5 })!;
  assert.equal(jobs.claim('w', ['research'], 'local')!.id, b.id, 'priority 5 before older priority 0');
  assert.ok(jobs.pause(a.id)); assert.equal(jobs.get(a.id)!.status, 'paused');
  assert.equal(jobs.claim('w', ['research'], 'local'), null, 'paused job is not claimed');
  assert.equal(jobs.enqueue('rm-a', 'research'), null, 'no duplicate while paused');
  assert.ok(jobs.setPriority(a.id, 3)); assert.ok(jobs.resume(a.id));
  assert.equal(jobs.claim('w', ['research'], 'local')!.id, a.id);
  assert.equal(jobs.pause(a.id), false, 'running jobs cannot be paused (only cancelled)');
});

test('estimates use real finished jobs; kinds without history are reported as unknown, not guessed', () => {
  const t0 = Date.now() - 3_600_000;
  for (let i = 0; i < 4; i++) {
    const j = jobs.enqueue(`rm-h${i}`, 'rmtest-pkg')!; jobs.claim('w', ['rmtest-pkg'], 'local');
    const { DatabaseSync } = require('node:sqlite');
    new DatabaseSync(require('node:path').join(DATA, 'vault.db')).prepare(`UPDATE jobs SET status='done', started_at=?, finished_at=? WHERE id=?`).run(new Date(t0).toISOString(), new Date(t0 + (60 + i * 10) * 1000).toISOString(), j.id);
  }
  const h = history();
  assert.equal(h['rmtest-pkg'].n, 4); assert.equal(h['rmtest-pkg'].medianSec, 80); assert.equal(h['rmtest-pkg'].confidence, 'medium');
  const q = [{ kind: 'rmtest-pkg' }, { kind: 'brand-new-kind' }] as any[];
  const e = eta([], q, P, h);
  assert.equal(e.batchRemainingSec, 20, '80 s of light work spread over 4 light lanes'); assert.equal(e.unknownKinds, 1); assert.match(e.note!, /no history/);
});

test('live readings come from this machine (real measurements, not placeholders)', () => {
  const m = memory(), d = disk();
  assert.ok(m.totalGb > 1 && m.availableGb > 0 && m.availableGb <= m.totalGb);
  assert.ok(['normal', 'warning', 'critical', 'unknown'].includes(m.pressure));
  assert.ok(d.totalGb > 1 && d.freeGb >= 0);
  const s = snapshot(); assert.ok(s.policy.maxJobs >= 1 && Array.isArray(s.samples) && s.process.serviceGb > 0);
});

test('resource limits are validated and saving them does not touch running jobs', () => {
  const run = jobs.enqueue('rm-live', 'render')!; jobs.claim('w', ['render'], 'local');
  updateSettings({ resources: { maxRenders: 2, ramBudgetGb: 8 } } as any);
  assert.equal((getSettings() as any).resources.maxRenders, 2);
  assert.equal(jobs.get(run.id)!.status, 'running', 'running job untouched');
  assert.throws(() => updateSettings({ resources: { maxRenders: 9 } } as any), /maxRenders must be between 1 and 4/);
  assert.throws(() => updateSettings({ resources: { ramReserveGb: 0 } } as any), /ramReserveGb/);
  void docs;
});

test('footage candidates are pruned on save: selected, usable and user-rejected kept; automatic rejections capped per scene', async () => {
  const { pruneCandidates, KEEP_AUTO_REJECTED_PER_SCENE } = await import('../src/server/pipeline');
  const c: any[] = [{ id: 'sel', section: 0, rejected: false }, { id: 'ok', section: 0, rejected: false }, { id: 'u', section: 0, rejected: true, rejectedBy: 'user' }];
  for (let i = 0; i < 500; i++) c.push({ id: `a${i}`, section: i % 2, rejected: true, rejectedBy: 'auto' });
  const kept = pruneCandidates(c, { 0: 'sel', 1: null });
  assert.ok(['sel', 'ok', 'u'].every(id => kept.some((k: any) => k.id === id)));
  assert.equal(kept.filter((k: any) => k.rejectedBy === 'auto').length, 2 * KEEP_AUTO_REJECTED_PER_SCENE);
});
