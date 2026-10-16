import fs from 'fs/promises';
import path from 'path';

const WORKER_ID = 'MAC-STUDIO-01';
const API_BASE = 'http://localhost:3000/api/worker';

async function heartbeat() {
  try {
    await fetch(`${API_BASE}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workerId: WORKER_ID, status: 'online', load: Math.floor(Math.random() * 20) })
    });
  } catch (e) {
    console.error('Heartbeat failed');
  }
}

async function pollJobs() {
  try {
    const res = await fetch(`${API_BASE}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workerId: WORKER_ID })
    });
    const { job } = await res.json();

    if (job) {
      console.log(`Processing job ${job.id}...`);
      // Simulate render
      for (let i = 0; i <= 100; i += 20) {
        console.log(`Render progress: ${i}%`);
        await new Promise(r => setTimeout(r, 1000));
      }
      
      // Simulate output file creation
      const outputPath = path.join(process.cwd(), 'public/assets/videos', `render-${job.id}.mp4`);
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, 'MOCK_VIDEO_DATA');
      
      console.log('Job completed.');
    }
  } catch (e) {
    console.error('Polling failed');
  }
}

async function run() {
  console.log(`Worker ${WORKER_ID} started...`);
  setInterval(heartbeat, 10000);
  setInterval(pollJobs, 5000);
}

run();
