// Child process used by the concurrency test: claims jobs from a shared DB until none are left.
import './env';
import { jobs } from '../src/server/db';
const me = process.argv[2];
// Start together (after every process has loaded) so the test measures contention, not process start-up order.
const startAt = Number(process.argv[3] || 0); while (Date.now() < startAt) { /* spin until the shared start time */ }
const got: string[] = [];
for (;;) { const j = jobs.claim(me, ['concurrency'], 'local'); if (!j) break; got.push(j.id); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); jobs.finish(j.id, me); } // ~2 ms of "work" per job, as a real worker has
process.stdout.write(JSON.stringify(got));
