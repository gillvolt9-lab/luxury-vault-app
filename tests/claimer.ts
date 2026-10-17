// Child process used by the concurrency test: claims jobs from a shared DB until none are left.
import './env';
import { jobs } from '../src/server/db';
const me = process.argv[2];
const got: string[] = [];
for (;;) { const j = jobs.claim(me, ['concurrency'], 'local'); if (!j) break; got.push(j.id); jobs.finish(j.id, me); }
process.stdout.write(JSON.stringify(got));
