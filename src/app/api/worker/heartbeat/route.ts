import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { workerId, status, load } = body;
    console.log(`[Worker Heartbeat] ${workerId}: ${status} (${load}%)`);
    return NextResponse.json({ status: 'acknowledged' });
  } catch (e) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
}
