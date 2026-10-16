import { NextResponse } from 'next/server';
import { publishingManager } from '@/lib/publishing';
import { db } from '@/lib/db';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { storyId, renderId, title, description, hashtags, thumbnailUrl, scheduledAt } = body;

    const result = await publishingManager.publishVideo({
      storyId,
      renderId,
      title,
      description,
      hashtags,
      thumbnailUrl,
      scheduledAt: new Date(scheduledAt),
    });

    if (result.success) {
      // Update story status to published
      const stories = await db.getStories();
      const story = stories.find(s => s.id === storyId);
      if (story) {
        await db.saveStory({ ...story, status: 'published' });
      }
      return NextResponse.json({ success: true, url: result.url });
    } else {
      return NextResponse.json({ success: false, error: result.error }, { status: 500 });
    }
  } catch (e) {
    return NextResponse.json({ error: 'Publishing failed' }, { status: 500 });
  }
}
