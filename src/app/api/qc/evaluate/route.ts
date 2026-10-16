import { NextResponse } from 'next/server';
import { qualityAssessor } from '@/lib/qc';
import { db } from '@/lib/db';

export async function POST(req: Request) {
  try {
    const { storyId, renderId } = await req.json();
    
    const { verdict, checks } = await qualityAssessor.evaluate(storyId, renderId);
    
    const report = {
      id: Math.random().toString(36).substring(2, 15),
      storyId,
      renderId,
      verdict,
      checks,
      createdAt: new Date(),
    };
    
    return NextResponse.json(report);
  } catch (e) {
    return NextResponse.json({ error: 'QC Evaluation failed' }, { status: 500 });
  }
}
