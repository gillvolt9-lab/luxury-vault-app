// Clipping Studio (real FFmpeg run on a generated video) and the AI Command Center tool loop.
import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { docs } from '../src/server/db';
import { detectMoments, snapToSilence, scoreMoment, startClipRun, reviewClip } from '../src/server/clips';
import { probe } from '../src/server/media';
import { mediaPath } from '../src/server/pipeline';
import { ask, TOOLS } from '../src/server/assistant';

test('moment detection centres on a loud burst, snaps edges to pauses and scores within 0–100', () => {
  const series = Array.from({ length: 1200 }, (_, k) => ({ t: k / 10, m: k >= 600 && k < 650 ? -10 : -30 })); // 120 s, burst at 60–65 s
  const [m] = detectMoments(series, [58, 59, 61, 62], 120);
  assert.ok(m.start <= 60 && m.end >= 65, `clip ${m.start}–${m.end} contains the burst`);
  assert.ok(m.end - m.start >= 20 && m.end - m.start <= 40);
  const snapped = snapToSilence(m, [{ start: m.start - 2, end: m.start - 1 }], 120);
  assert.equal(snapped.start, Math.round((m.start - 1) * 10) / 10, 'start moved onto the end of a pause');
  const { score } = scoreMoment(m); assert.ok(score >= 0 && score <= 100);
});

test('clipping refuses a video without cleared rights unless the owner attests; a real run cuts a playable 9:16 clip', async () => {
  const dir = path.join(DATA, 'media', 'library'); mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'clip-source.mp4');
  // 70 s 16:9 test video: quiet tone with a loud burst at 40–44 s and a scene change there.
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=40', '-f', 'lavfi', '-i', 'smptebars=s=1280x720:r=30:d=30',
    '-f', 'lavfi', '-i', "aevalsrc='if(between(t,40,44),0.9,0.05)*sin(2*PI*440*t)':s=48000:d=70",
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', file]);
  const a = docs.put('asset', { type: 'video', title: 'Owned long video', file: '/media/library/clip-source.mp4', rights: 'unverified' });
  assert.throws(() => startClipRun(a.id, false), /Confirm you own/);
  const run = startClipRun(a.id, true);
  for (let i = 0; i < 240 && !['done', 'failed'].includes(docs.get('cliprun', run.id)!.status); i++) await new Promise(r => setTimeout(r, 500));
  const r = docs.get('cliprun', run.id)!;
  assert.equal(r.status, 'done', r.error);
  const cut = r.clips.find((c: any) => c.file);
  assert.ok(cut, `a clip passed the gate: ${JSON.stringify(r.clips.map((c: any) => [c.score, c.reason]))}`);
  assert.ok(cut.start <= 40 && cut.end >= 44, 'the clip contains the loud moment');
  const p = await probe(mediaPath(cut.file));
  assert.equal(p.video?.width, 1080); assert.equal(p.video?.height, 1920); assert.ok(p.audio);
  assert.equal(reviewClip(run.id, cut.id, 'approve').clips.find((c: any) => c.id === cut.id).status, 'approved');
  assert.ok(existsSync(mediaPath(cut.file)));
});

test('command center executes real tools in a loop, keeps history, and has no publish/delete/settings tools', async () => {
  const st = docs.put('story', { status: 'awaiting_approval', title: 'Assistant visible story' });
  const replies: any[] = [{ tool: 'list_stories', args: { status: 'awaiting_approval' } }, { answer: 'One video is waiting.' }];
  const prompts: string[] = [];
  const r = await ask('How many videos are waiting for approval?', undefined, (async (p: string) => { prompts.push(p); return replies.shift(); }) as any);
  assert.equal(r.answer, 'One video is waiting.');
  assert.equal(r.steps[0].tool, 'list_stories');
  assert.ok(r.steps[0].result.some((s: any) => s.id === st.id), 'the tool read live app state');
  assert.match(prompts[1], /Assistant visible story/, 'the tool result was given back to the model');
  assert.equal(docs.get('chat', r.conversationId)!.messages.length, 2);
  const bad = await ask('publish everything now', r.conversationId, (async () => ({ tool: 'publish_video', args: {} })) as any);
  assert.match(bad.answer, /unknown action/);
  assert.ok(!Object.keys(TOOLS).some(t => /publish|delete|setting|upload/.test(t)), 'no dangerous tools exist');
});

test('monetization pace maths: days to a threshold, or none at a zero pace', async () => {
  const { daysTo } = await import('../src/server/monetization');
  assert.equal(daysTo(100, 1000, 2), 450); assert.equal(daysTo(1200, 1000, 0), 0); assert.equal(daysTo(100, 1000, 0), null);
});
