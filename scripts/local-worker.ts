import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);
const WORKER_ID = 'MAC-STUDIO-01';
const API_BASE = 'http://localhost:3000/api/worker';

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
    // REAL FFmpeg command: 
    // Create a 5-second black video with a simple text overlay to prove the pipeline works.
    // Once we have a script/footage, we'll replace this with actual asset assembly.
    const cmd = `ffmpeg -y -f lavfi -i color=c=black:s=1280x720:d=5 -vf "drawtext=text='LUXURY VAULT - ${job.title || 'Production'}':fontcolor=gold:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2" -c:v libx264 -t 5 ${outputPath}`;
    
    console.log(`Executing: ${cmd}`);
    await execPromise(cmd);
    console.log(`[Render] Successfully created ${outputPath}`);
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
      body: JSON.stringify({ workerId: WORKER_ID })
    });
    const { job } = await res.json();

    if (job) {
      console.log(`[Worker] Claimed job ${job.id}.`);
      
      // Update status to processing via a hypothetical API call 
      // (Currently the claim endpoint already sets it to processing)

      const success = await renderVideo(job);
      
      if (success) {
        // Update job to completed
        await fetch(`${API_BASE}/job-update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: job.id, status: 'completed', progress: 100 })
        }).catch(() => {});
        console.log(`[Worker] Job ${job.id} completed successfully.`);
      } else {
        await fetch(`${API_BASE}/job-update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: job.id, status: 'failed' })
        }).catch(() => {});
        console.error(`[Worker] Job ${job.id} failed during render.`);
      }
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
