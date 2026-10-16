import { NextResponse } from 'next/server';
import { intelligence } from '@/lib/ai';
import { db } from '@/lib/db';

export async function POST(req: Request) {
  try {
    const { storyId } = await req.json();
    const stories = await db.getStories();
    const story = stories.find((s: any) => s.id === storyId);

    if (!story) return NextResponse.json({ error: 'Story not found' }, { status: 404 });

    const research = await intelligence.researchStory(story.title);
    const script = await intelligence.generateScript(story, research);

    return NextResponse.json({ script, research });
  } catch (e) {
    return NextResponse.json({ error: 'Generation failed' }, { status: 500 });
  }
}
