// Helper process: queue one job directly in a given database (LV_DATA_DIR), as another process of the deployment would.
import { jobs } from '../src/server/db';
const [storyId, kind] = process.argv.slice(2);
process.stdout.write(JSON.stringify(jobs.enqueue(storyId, kind, { maxAttempts: 1 })));
