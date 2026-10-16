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
  console.log(`[Render] Starting assembly for job ${job.id}...`);
  const outputDir = path.join(process.cwd(), 'public/assets/videos');
  const outputPath = path.join(outputDir, `render-${job.id}.mp4`);
  
  await fs.mkdir(outputDir, { recursive: true });

  try {
    const cmd = `ffmpeg -y -f lavfi -i color=c=black:s=1280x720:d=5 -vf "drawtext=text='LUXURY VAULT - ${job.title || 'Production'}':fontcolor=gold:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2" -c:v libx264 -t 5 ${outputPath}`;
    console.log(`Executing: ${cmd}`);
    await execPromise(cmd);
    return true;
  } catch (e) {
    console.error(`[Render] FFmpeg failed: ${e}`);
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
  console.log(`Worker ${WORKER_ID} active. Connecting to ${API_BASE}...`);
  setInterval(heartbeat, 15000);
  setInterval(pollJobs, 5000);
}

run();
