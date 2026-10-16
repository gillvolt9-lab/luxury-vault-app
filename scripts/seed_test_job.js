const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(process.cwd(), 'data', 'db.json');
const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));

const storyId = 'test-story-123';
const jobId = 'test-job-456';

if (!data.stories.find(s => s.id === storyId)) {
  data.stories.push({
    id: storyId,
    title: 'Test Luxury Video',
    description: 'Verifying FFmpeg pipeline',
    status: 'producing',
    priority: 'High',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

if (!data.jobs.find(j => j.id === jobId)) {
  data.jobs.push({
    id: jobId,
    storyId: storyId,
    stage: 'rendering',
    status: 'queued',
    progress: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
console.log('Test job seeded.');
