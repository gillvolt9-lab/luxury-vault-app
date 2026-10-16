import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export async function POST(req: Request) {
  try {
    const { jobId, status, progress } = await req.json();
    const jobs = await db.getJobs();
    const job = jobs.find(j => j.id === jobId);

    if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 });

    const updatedJob = { ...job, status, progress, updatedAt: new Date() };
    if (status === 'completed') updatedJob.completedAt = new Date();

    await db.saveJob(updatedJob);
    return NextResponse.json({ status: 'updated' });
  } catch (e) {
    return NextResponse.json({ error: 'Update failed' }, { status: 500 });
  }
}
