// Helper process: seeds a coordinator's database (its own LV_DATA_DIR) with a story that has verified
// research, and queues a script job — so the hybrid test exercises two genuinely separate databases.
import { docs, jobs } from '../src/server/db';
const st = docs.put('story', { title: 'Hybrid test: the Aurelia Chronograph', status: 'in_production', category: 'Watches',
  research: { entity: 'Aurelia Chronograph', claims: [{ id: 'c1', text: 'The Aurelia Chronograph was introduced in 1968.', review: 'auto' }], sources: [] } });
const job = jobs.enqueue(st.id, 'script');
process.stdout.write(JSON.stringify({ storyId: st.id, jobId: job!.id }));
