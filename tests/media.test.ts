// Real media pipeline: macOS TTS → FFmpeg render → artifact inspection → QC pass/fail → dry-run publish.
import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, existsSync } from 'node:fs';
import { docs, jobs, MEDIA_DIR } from '../src/server/db';
import { updateSettings } from '../src/server/settings';
import { voice, footage, render, qc, pkg, registerAsset, mediaPath, rightsForLicense, matchSubject } from './pipeline-exports';
import { analyzeScript } from '../src/server/text';
import { run, probe } from '../src/server/media';
import { runJob, afterStage } from '../src/server/runner';

const ENTITY = 'Aurelia Chronograph';
const noop = () => {};
let storyId = '';

test('licensing and subject rules', () => {
  assert.equal(rightsForLicense('CC BY-SA 4.0'), 'cleared');
  assert.equal(rightsForLicense('CC0'), 'cleared');
  assert.equal(rightsForLicense('Public domain'), 'cleared');
  assert.equal(rightsForLicense('CC BY-NC 2.0'), 'blocked');
  assert.equal(rightsForLicense('CC BY-ND 3.0'), 'blocked');
  assert.equal(rightsForLicense('Fair use'), 'unverified');
  assert.equal(matchSubject('Patek Philippe Grandmaster Chime', 'dial', 'Patek Philippe Grandmaster Chime 6300A').subject, 'exact');
  assert.equal(matchSubject('Patek Philippe Grandmaster Chime', 'dial', 'Patek Philippe Calatrava 5196').subject, 'brand');
  assert.equal(matchSubject('Patek Philippe Grandmaster Chime', 'dial', 'Sunset over Lake Geneva').subject, 'none');
});

test('setup: owned footage + story with verified research and script', async () => {
  updateSettings({ notifications: { native: false }, qc: { multimodal: false }, runner: { format: 'shorts', qcMinScore: 75 } });
  const dir = path.join(MEDIA_DIR, 'library'); mkdirSync(dir, { recursive: true });
  for (const [k, src] of ['testsrc2', 'smptehdbars', 'rgbtestsrc'].entries()) {
    const f = path.join(dir, `owned-${src}.mp4`);
    await run('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', `${src}=s=1280x720:r=30:d=12`, '-vf', `hue=h=${k * 40},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', f]);
    await registerAsset(f, { title: `${ENTITY} ${src === 'testsrc2' ? 'dial' : src === 'smptehdbars' ? 'case' : 'crown'} close up`, type: 'video', source: 'upload', license: 'Owned', rights: 'cleared', attribution: 'Test owner', tags: ['aurelia', 'chronograph'] });
  }
  const claims = [{ id: 'c1', text: 'The Aurelia Chronograph was introduced in 1968.', review: 'auto', confidence: 0.8 }, { id: 'c2', text: 'Only 250 examples were made.', review: 'approved', confidence: 0.7 }];
  const script = { title: 'The Aurelia Chronograph', thumbText: 'AURELIA', hook: 'Why does a 1968 chronograph still turn collectors’ heads?',
    sections: [
      { heading: 'Origins', narration: 'The Aurelia Chronograph arrived in 1968, built for racing drivers who needed precise timing.', visual: 'dial', query: 'Aurelia Chronograph dial' },
      { heading: 'Rarity', narration: 'Only 250 examples were made, each finished by hand in a small Swiss workshop.', visual: 'case', query: 'Aurelia Chronograph case' },
      { heading: 'Legacy', narration: 'Today collectors prize its crisp sub dials and elegant steel case above almost anything else.', visual: 'crown', query: 'Aurelia Chronograph crown' },
    ], ending: 'Would you wear one every day? Follow for more stories from the vault.' };
  const analysis = analyzeScript(script, { bannedPhrases: [], verifiedText: claims.map(c => c.text).join(' ') });
  assert.deepEqual(analysis.unsupportedNumbers, []);
  const st = docs.put('story', { status: 'in_production', title: 'The Aurelia Chronograph', category: 'Watches', research: { entity: ENTITY, claims, sources: [] }, scripts: [{ ...script, version: 1, author: 'test', analysis }], scriptVersion: 1 });
  storyId = st.id;
});

test('narration: Kokoro am_adam, loudness-normalised, word-timed captions, SRT + VTT', async () => {
  await voice(docs.get('story', storyId)!, noop);
  const n = docs.get('story', storyId)!.narrations[0];
  assert.equal(n.tts.provider, 'kokoro'); assert.equal(n.tts.voice, 'am_adam'); assert.equal(n.tts.model, 'hexgrad/Kokoro-82M');
  assert.ok(n.duration > 10 && n.duration < 60, `narration ${n.duration}s`);
  assert.ok(Math.abs(n.loudness.integratedLufs - -14) < 2.5, `loudness ${n.loudness.integratedLufs}`);
  assert.ok(n.loudness.truePeak <= -1, `true peak ${n.loudness.truePeak}`);
  assert.match(n.alignment.method, /kokoro/); assert.ok(n.alignment.matchedPct >= 0.85, `sync ${n.alignment.matchedPct}`);
  assert.ok(n.cues.length > 5 && n.cues.every((c: any) => c.text.split(' ').length <= 5));
  assert.equal(n.segments.length, 5, 'hook + 3 sections + ending');
  for (const f of [n.file, n.srt, n.vtt, n.tts.rawFile]) assert.ok(existsSync(mediaPath(f)), `${f} on disk`);
});

test('footage: owned clips matched as exact subject; nothing irrelevant selected', async () => {
  await footage(docs.get('story', storyId)!, noop);
  const f = docs.get('story', storyId)!.footage;
  assert.deepEqual(f.missing, []);
  for (const id of Object.values(f.selection)) {
    const c = f.candidates.find((x: any) => x.id === id);
    assert.equal(c.subject, 'exact'); assert.equal(c.rights, 'cleared'); assert.equal(c.rejected, false);
  }
  assert.ok(f.candidates.filter((c: any) => c.selected === undefined && c.subject === 'none').every((c: any) => c.rejected), 'non-subject candidates are rejected');
});

test('render: genuine playable H.264/AAC 1080x1920 artifact, shot-level cuts with varied transitions and burned captions', async () => {
  await render(docs.get('story', storyId)!, noop);
  const s = docs.get('story', storyId)!;
  const r = s.renders[0];
  const p = await probe(mediaPath(r.file));
  assert.equal(p.video!.codec, 'h264'); assert.equal(p.audio!.codec, 'aac');
  assert.equal(p.video!.width, 1080); assert.equal(p.video!.height, 1920);
  assert.ok(Math.abs(p.duration - s.narrations[0].duration) < 0.5, `duration ${p.duration} vs ${s.narrations[0].duration}`);
  assert.ok(p.videoDuration! >= p.audioDuration! - 0.25, `video track covers the narration (video ${p.videoDuration}s, audio ${p.audioDuration}s)`);
  assert.ok(r.shotCount >= s.scripts[0].sections.length, `${r.shotCount} shots`);
  assert.ok(r.avgShot <= 4.5, `average shot ${r.avgShot}s`);
  assert.ok(r.transitions.split(', ').length >= 2, `transitions ${r.transitions}`);
  assert.equal(r.captionMode, 'burned-in');
  assert.match(r.syncMethod, /segment timestamps/);
  assert.ok(r.captionBoxes.length === s.narrations[0].cues.length, 'caption geometry recorded');
  assert.ok(r.scenes.every((x: any) => x.subject === 'exact'));
  const dec = await run('ffmpeg', ['-v', 'error', '-i', mediaPath(r.file), '-f', 'null', '-']);
  assert.equal(dec.stderr.trim(), '', 'decodes without errors');
});

test('package: titles, tags, category, 3 thumbnail concepts (needs local Ollama)', async t => {
  if (!(await fetch('http://127.0.0.1:11434/api/tags').then(r => r.ok).catch(() => false))) return t.skip('Ollama not running');
  await pkg(docs.get('story', storyId)!, noop);
  const p = docs.get('story', storyId)!.package;
  assert.ok(p.titles.length >= 2 && p.titles.every((x: any) => x.text.length <= 100));
  assert.ok(p.tags.length >= 1 && p.tags.join(',').length <= 500);
  assert.ok(p.categoryId);
  assert.equal(p.thumbnails.length, 3);
  for (const th of p.thumbnails) { assert.equal(th.spec.width, 1280); assert.equal(th.spec.height, 720); assert.ok(th.spec.bytes <= 2_000_000); }
  assert.ok(!p.consistency.filter((c: any) => !c.ok).map((c: any) => c.check).includes('Title names the subject'));
});

test('QC passes the clean render (full production gate)', async () => {
  await qc(docs.get('story', storyId)!, noop);
  afterStage(storyId, 'qc');
  const rep = docs.get('story', storyId)!.qc[0];
  const fails = rep.checks.filter((c: any) => c.status === 'fail').map((c: any) => `${c.label}: ${c.finding}`);
  assert.deepEqual(fails, []);
  for (const label of ['Kokoro voice used', 'Caption sync method', 'Caption safe area', 'Subtitle files', 'Thumbnail', 'Metadata', 'Production files persisted']) assert.ok(rep.checks.some((c: any) => c.label === label && c.status !== 'fail'), label);
  assert.match(rep.verdict, /^PASS/);
  assert.notEqual(docs.get('story', storyId)!.status, 'blocked');
});

test('QC blocks a deliberately defective render (black + silent section) and the story cannot publish', async () => {
  const s = docs.get('story', storyId)!;
  const good = mediaPath(s.renders[0].file);
  const bad = good.replace('.mp4', '-defect.mp4');
  await run('ffmpeg', ['-hide_banner', '-y', '-i', good, '-vf', "colorlevels=romax=0:gomax=0:bomax=0:enable='between(t,4,8)'", '-af', "volume=enable='between(t,4,8)':volume=0", '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', bad]);
  docs.put('story', { id: storyId, renders: [{ ...s.renders[0], file: '/media/' + path.relative(MEDIA_DIR, bad) }] });
  await qc(docs.get('story', storyId)!, noop);
  afterStage(storyId, 'qc');
  const st = docs.get('story', storyId)!;
  const rep = st.qc[0];
  assert.equal(rep.verdict, 'BLOCKED');
  const black = rep.checks.find((c: any) => c.label === 'Black frames');
  assert.equal(black.status, 'fail');
  assert.ok(black.evidence.some((e: any) => e.start >= 3.5 && e.start <= 4.5), 'black interval timestamped');
  assert.ok(rep.checks.find((c: any) => c.label === 'Silence / dropouts').status !== 'pass');
  assert.equal(st.status, 'blocked');
  assert.match(st.blockedReason, /QC BLOCKED/);
  // restore the clean render for the publish test
  docs.put('story', { id: storyId, renders: [{ ...s.renders[0] }], status: 'in_production', blockedReason: null });
  await qc(docs.get('story', storyId)!, noop);
});

test('dry-run publication never claims a real upload', async () => {
  const s = docs.get('story', storyId)!;
  docs.put('story', { id: storyId, status: 'approved', approval: { by: 'test', at: new Date().toISOString(), renderVersion: s.renders?.[0]?.version }, slot: new Date(Date.now() + 36e5).toISOString() });
  const j = jobs.enqueue(storyId, 'publish')!;
  const claimed = jobs.claim('test', ['publish'], 'local')!;
  assert.equal(claimed.id, j.id);
  await runJob(claimed, 'test');
  const after = docs.get('story', storyId)!;
  assert.equal(after.status, 'dry_run');
  assert.equal(after.publication.status, 'dry_run');
  assert.equal(after.publication.videoId, undefined);
  assert.notEqual(after.status, 'published');
  assert.equal(jobs.get(j.id)!.status, 'done');
});
