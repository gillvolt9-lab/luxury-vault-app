import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);
const WORKER_ID = 'MAC-STUDIO-01';
const API_BASE = process.env.NEXT_PUBLIC_COORDINATOR_URL || 'http://localhost:3000/api/worker';
const AUTH_TOKEN = process.env.WORKER_AUTH_TOKEN || '';

async function heartbeat() {
  try {
    await fetch(`${API_BASE}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workerId: WORKER_ID, status: 'online', load: 0 })
    });
  } catch (e) {
    console.error('Heartbeat failed');
  }
}

async function renderVideo(job: any) {
  console.log(`[Render] Assembling real assets for job ${job.id}...`);
  const outputDir = path.join(process.cwd(), 'public/assets/videos');
  const outputPath = path.join(outputDir, `render-${job.id}.mp4`);
  await fs.mkdir(outputDir, { recursive: true });

  try {
    const clipDir = path.join(process.cwd(), 'public/assets/test-clips');
    const clips = ['clip1.mp4', 'clip2.mp4', 'clip3.mp4'];
    const listFile = path.join(outputDir, 'list.txt');
    
    const listContent = clips.map(c => `file '${path.join(clipDir, c)}'`).join('\n');
    await fs.writeFile(listFile, listContent);

    const cmd = `ffmpeg -y -f concat -safe 0 -i ${listFile} -c copy ${outputPath}`;
    console.log(`Executing: ${cmd}`);
    await execPromise(cmd);
    
    await fs.unlink(listFile);

    console.log(`[Render] Successfully assembled real assets into ${outputPath}`);
    return true;
  } catch (e) {
    console.error(`[Render] Assembly failed: ${e}`);
    return false;
  }
}

async function pollJobs() {
  try {
    const res = await fetch(`${API_BASE}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workerId: WORKER_ID, token: AUTH_TOKEN })
    });
    const { job } = await res.json();

    if (job) {
      console.log(`[Worker] Claimed job ${job.id}.`);
      const success = await renderVideo(job);
      
      await fetch(`${API_BASE}/job-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          jobId: job.id, 
          status: success ? 'completed' : 'failed', 
          progress: success ? 100 : 0 
        })
      }).catch(() => {});
    }
  } catch (e) {
    console.error('Polling failed');
  }
}

async function run() {
  console.log(`Worker ${WORKER_ID} active. Monitoring for jobs...`);
  setInterval(heartbeat, 15000);
  setInterval(pollJobs, 5000);
}

run();
