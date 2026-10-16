import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export async function POST(req: Request) {
  try {
    const { workerId } = await req.json();
    const jobs = await db.getJobs();
    const claimableJob = jobs.find((j: any) => j.status === 'queued');

    if (!claimableJob) {
      return NextResponse.json({ job: null }, { status: 200 });
    }

    const updatedJob = { 
      ...claimableJob, 
      status: 'processing', 
      startedAt: new Date(),
      workerId 
    };
    
    await db.saveJob(updatedJob);
    console.log(`[Job Claim] Job ${claimableJob.id} claimed by ${workerId}`);
    return NextResponse.json({ job: updatedJob });
  } catch (e) {
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
