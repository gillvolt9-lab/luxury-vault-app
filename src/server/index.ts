import express from 'express';
import cors from 'cors';
import { db } from '../lib/db';
import { coordinator } from '../lib/automation';
import { scheduler } from '../lib/scheduler';
import { publishingManager } from '../lib/publishing';
import { qualityAssessor } from '../lib/qc';

const app = express();
app.use(cors());
app.use(express.json());

// Story Management
app.get('/api/stories', async (req, res) => {
  const stories = await db.getStories();
  res.json(stories);
});

app.post('/api/stories', async (req, res) => {
  const story = await db.saveStory(req.body);
  res.json(story);
});

// Worker Management
app.post('/api/worker/claim', async (req, res) => {
  const { workerId, token } = req.body;
  const jobs = await db.getJobs();
  const claimableJob = jobs.find((j: any) => j.status === 'queued');

  if (!claimableJob) return res.json({ job: null });

  const updatedJob = { ...claimableJob, status: 'processing', startedAt: new Date(), workerId };
  await db.saveJob(updatedJob);
  res.json({ job: updatedJob });
});

app.post('/api/worker/heartbeat', async (req, res) => {
  console.log(`[Heartbeat] ${req.body.workerId} online`);
  res.json({ status: 'acknowledged' });
});

app.post('/api/job-update', async (req, res) => {
  const { jobId, status, progress } = req.body;
  const jobs = await db.getJobs();
  const job = jobs.find((j: any) => j.id === jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  await db.saveJob({ ...job, status, progress, updatedAt: new Date() });
  res.json({ status: 'updated' });
});

// Automation
app.post('/api/automation/tick', async (req, res) => {
  await coordinator.tick();
  res.json({ status: 'ticked' });
});

// Publishing
app.post('/api/publish', async (req, res) => {
  const result = await publishingManager.publishVideo(req.body);
  res.json(result);
});

const PORT = 3001;
app.listen(PORT, () => {
  console.log(`Luxury Vault Backend running on port ${PORT}`);
});
