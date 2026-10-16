import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { title, description, priority } = body;

    const story = {
      id: Math.random().toString(36).substring(2, 15),
      title,
      description,
      priority: priority || 'Medium',
      status: 'discovery',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    await db.saveStory(story);
    
    const job = {
      id: Math.random().toString(36).substring(2, 15),
      storyId: story.id,
      stage: 'rendering',
      status: 'queued',
      progress: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await db.saveJob(job);

    return NextResponse.json({ story, job }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: 'Failed to create story' }, { status: 500 });
  }
}

export async function GET() {
  const stories = await db.getStories();
  return NextResponse.json(stories);
}
