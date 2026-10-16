import { NextResponse } from 'next/server';
import { coordinator } from '@/lib/automation';

export async function POST() {
  try {
    await coordinator.tick();
    return NextResponse.json({ status: 'tick completed' });
  } catch (e) {
    return NextResponse.json({ error: 'Tick failed' }, { status: 500 });
  }
}
