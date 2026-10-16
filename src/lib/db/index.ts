import fs from 'fs/promises';
import path from 'path';

const DB_PATH = path.join(process.cwd(), 'data', 'db.json');

async function ensureDb() {
  try {
    await fs.mkdir(path.dirname(DB_PATH), { recursive: true });
    await fs.access(DB_PATH);
  } catch {
    await fs.writeFile(DB_PATH, JSON.stringify({ stories: [], jobs: [], assets: [] }));
  }
}

export const db = {
  async getStories() {
    await ensureDb();
    const data = JSON.parse(await fs.readFile(DB_PATH, 'utf-8'));
    return data.stories;
  },
  async saveStory(story: any) {
    await ensureDb();
    const data = JSON.parse(await fs.readFile(DB_PATH, 'utf-8'));
    const index = data.stories.findIndex((s: any) => s.id === story.id);
    if (index !== -1) {
      data.stories[index] = story;
    } else {
      data.stories.push(story);
    }
    await fs.writeFile(DB_PATH, JSON.stringify(data, null, 2));
    return story;
  },
  async getJobs() {
    await ensureDb();
    const data = JSON.parse(await fs.readFile(DB_PATH, 'utf-8'));
    return data.jobs;
  },
  async saveJob(job: any) {
    await ensureDb();
    const data = JSON.parse(await fs.readFile(DB_PATH, 'utf-8'));
    const index = data.jobs.findIndex((j: any) => j.id === job.id);
    if (index !== -1) {
      data.jobs[index] = job;
    } else {
      data.jobs.push(job);
    }
    await fs.writeFile(DB_PATH, JSON.stringify(data, null, 2));
    return job;
  }
};
