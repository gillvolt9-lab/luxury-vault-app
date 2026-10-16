import { NextResponse } from 'next/server';
import { intelligence } from '@/lib/ai';
import { youtube } from '@/lib/youtube';

export async function POST(req: Request) {
  try {
    const { script } = await req.json();
    const queries = await intelligence.findFootageQueries(script);
    const results: Record<string, any> = {};
    for (const query of queries) {
      results[query] = await youtube.searchFootage(query);
    }
    return NextResponse.json({ results });
  } catch (e) {
    return NextResponse.json({ error: 'Footage discovery failed' }, { status: 500 });
  }
}
