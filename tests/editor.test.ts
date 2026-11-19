// Professional editor: shot planning rules, edit persistence, music ducking (measured), and a real
// render with stills, motion, a comparison split, stat callouts, a music bed and a failed download.
import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { docs, MEDIA_DIR } from '../src/server/db';
import { updateSettings } from '../src/server/settings';
import { planShots, validateEdit, sectionTimes, mediaKey } from '../src/server/edit';
import { footage, render, registerAsset, mediaPath, editPlan } from './pipeline-exports';
import { run, probe, duckFilter } from '../src/server/media';

void DATA;
const noop = () => {};
const ENTITY = 'Zephyr Tourbillon';
const cand = (id: string, section: number, subject = 'exact', kind = 'image', extra: any = {}) => ({ id, section, subject, kind, relevance: 0.8, rights: 'cleared', rejected: false, title: id, downloadUrl: `https://example.org/${id.replace(/-\d+$/, '')}.jpg`, ...extra });
const script = {
  title: 'Zephyr', thumbText: 'ZEPHYR', hook: 'Why is the Zephyr Tourbillon so rare?',
  sections: [
    { heading: 'Origins', narration: 'The Zephyr Tourbillon first appeared in 1974 in a tiny Geneva workshop.', query: 'Zephyr Tourbillon dial' },
    { heading: 'Rivals', narration: 'It is thinner than any rival tourbillon, while the case stays solid gold.', query: 'Zephyr Tourbillon case' },
    { heading: 'Legacy', narration: 'Only 40 were made, and collectors rarely sell them.', query: 'Zephyr Tourbillon movement' },
  ], ending: 'Would you wear one? Follow for more.',
};
const nar = { version: 1, duration: 30, segments: [{ start: 0, end: 3 }, { start: 3.3, end: 11 }, { start: 11.3, end: 20 }, { start: 20.3, end: 27 }, { start: 27.3, end: 30 }] };

test('shot plan: narration-locked, fast hook cut, no back-to-back repeats, intentional transitions, verified callouts, one split', () => {
  const candidates = [0, 1, 2].flatMap(i => ['a', 'b', 'c'].map(x => cand(`${x}-${i}`, i)));
  const st: any = { id: 't', footage: { entity: ENTITY, candidates, selection: { 0: 'a-0', 1: 'b-1', 2: 'c-2' } } };
  const shots = planShots(st, script, nar, new Set(['1974', '40']));
  const sum = shots.reduce((a, x) => a + x.duration, 0);
  assert.ok(Math.abs(sum - nar.duration) < 0.01, `shots cover the narration exactly (${sum})`);
  assert.ok(shots[0].duration <= 2.4, 'first cut within 2.4 s');
  assert.equal(shots[0].motion, 'push-in'); assert.equal(shots[shots.length - 1].motion, 'pull-out');
  assert.ok(shots.every(x => x.duration <= 4.5), 'no static holds over 4.5 s');
  for (let k = 1; k < shots.length; k++) assert.notEqual(mediaKey(candidates.find(c => c.id === shots[k].candidateId)), mediaKey(candidates.find(c => c.id === shots[k - 1].candidateId)), `shot ${k} repeats the previous source`);
  const times = sectionTimes(script, nar);
  for (const [i, t] of times.entries()) {
    const sec = shots.filter(x => x.section === i);
    assert.ok(Math.abs(sec[0].start - t.start) < 0.01, `section ${i} starts on its narration`);
    assert.equal(sec[sec.length - 1].transition === 'cut' && i < times.length - 1, false, `section ${i} boundary uses a real transition`);
    assert.ok(sec.slice(0, -1).every(x => x.transition === 'cut'), 'cuts inside a section');
  }
  const boundary = new Set(shots.filter((x, k) => k < shots.length - 1 && x.transition !== 'cut').map(x => x.transition));
  assert.equal(boundary.size, 2, 'section transitions differ (hook push vs dip to payoff)');
  assert.deepEqual(shots.filter(x => x.callout).map(x => x.callout!.text), [ENTITY.toUpperCase(), '40'], 'kicker + verified figure; unverified figures never shown');
  assert.equal(shots.filter(x => x.layout === 'split').length, 1, 'one comparison split, on the comparing section');
  assert.equal(shots.find(x => x.layout === 'split')!.section, 1);
});

test('shot edits: validated, persisted per shot, survive a new narration; durations move the cut not the section', () => {
  const candidates = [0, 1, 2].flatMap(i => ['a', 'b', 'c'].map(x => cand(`${x}-${i}`, i))).concat([cand('nc-0', 0, 'exact', 'image', { rights: 'blocked' })]);
  const base: any = { id: 't2', footage: { entity: ENTITY, candidates, selection: {} } };
  const s0 = planShots(base, script, nar, new Set());
  assert.throws(() => validateEdit(s0[1], { candidateId: 'nc-0' }, candidates), /not rights-cleared/);
  assert.throws(() => validateEdit(s0[1], { motion: 'spin' }, candidates), /Unknown motion/);
  assert.throws(() => validateEdit(s0[1], { zoom: 5 }, candidates), /zoom/);
  assert.throws(() => validateEdit(s0[1], {}, candidates), /Nothing to change/);
  const target = s0.find(x => x.section === 1)!;
  const e = validateEdit(target, { candidateId: 'c-1', motion: 'pan-left', transition: 'fade', duration: 1.5, focusX: 0.2 }, candidates);
  const edited: any = { ...base, editPlan: { edits: { [target.id]: e } } };
  const s1 = planShots(edited, script, nar, new Set());
  const t1 = s1.find(x => x.id === target.id)!;
  assert.equal(t1.candidateId, 'c-1'); assert.equal(t1.motion, 'pan-left'); assert.equal(t1.focusX, 0.2); assert.equal(t1.duration, 1.5);
  assert.deepEqual(t1.edited.sort(), ['candidateId', 'duration', 'focusX', 'motion', 'transition']);
  const sec1 = s1.filter(x => x.section === 1), t = sectionTimes(script, nar)[1];
  assert.ok(Math.abs(sec1.reduce((a, x) => a + x.duration, 0) - (t.end - t.start)) < 0.01, 'section length unchanged');
  // New narration (re-voiced, different timing): the edit is re-applied to the same shot id.
  const nar2 = { ...nar, duration: 34, segments: nar.segments.map(g => ({ start: g.start * 34 / 30, end: g.end * 34 / 30 })) };
  const s2 = planShots(edited, script, nar2, new Set());
  assert.equal(s2.find(x => x.id === target.id)!.candidateId, 'c-1');
  assert.ok(Math.abs(s2.reduce((a, x) => a + x.duration, 0) - 34) < 0.01);
});

test('music bed is side-chain ducked under speech (measured on the mix)', async () => {
  const dir = path.join(MEDIA_DIR, 'duck'); mkdirSync(dir, { recursive: true });
  const speech = path.join(dir, 'speech.wav'), music = path.join(dir, 'music.wav'), mix = path.join(dir, 'mix.wav');
  // "Speech": 1 kHz bursts 0-2 s and 4-6 s at narration level (lavfi sine is 1/8 FS, ×2 ≈ -17 dB RMS); music: a steady 220 Hz bed.
  await run('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=f=1000:d=8:sample_rate=48000', '-af', "volume=2,volume=enable='between(t,2,4)+between(t,6,8)':volume=0,aformat=channel_layouts=stereo", speech]);
  await run('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=8:sample_rate=48000', '-af', 'volume=0.5', music]);
  await run('ffmpeg', ['-hide_banner', '-y', '-i', speech, '-i', music, '-filter_complex', duckFilter('0:a', '1:a', 8, 0), '-map', '[aout]', mix]);
  const band = async (a: number, b: number) => {
    const { stderr } = await run('ffmpeg', ['-hide_banner', '-ss', String(a), '-to', String(b), '-i', mix, '-af', 'bandpass=f=220:width_type=q:w=6,volumedetect', '-f', 'null', '-']);
    return +stderr.match(/mean_volume: (-?[\d.]+) dB/)![1];
  };
  const underSpeech = await band(4.6, 5.8), inGap = await band(2.6, 3.8);
  assert.ok(inGap - underSpeech >= 6, `music ducks ≥6 dB under speech (gap ${inGap} dB, speech ${underSpeech} dB)`);
  assert.ok(inGap > -40, 'music is audible between phrases');
});

let storyId = '';
test('real render: stills with motion, comparison split, callouts, music bed, user edit, isolated download failure', async () => {
  updateSettings({ notifications: { native: false }, qc: { multimodal: false }, runner: { format: 'shorts' }, editor: { music: 'auto', musicLufs: -26 } });
  const lib = path.join(MEDIA_DIR, 'library'); mkdirSync(lib, { recursive: true });
  for (const [k, src] of ['testsrc2', 'smptebars', 'mandelbrot'].entries()) {
    const f = path.join(lib, `still-${src}.jpg`);
    await run('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', `${src}=s=2400x1600`, '-frames:v', '1', f]);
    await registerAsset(f, { title: `${ENTITY} ${['dial', 'case', 'movement'][k]} photograph`, type: 'image', source: 'upload', license: 'Owned', rights: 'cleared', attribution: 'Test owner', tags: ['zephyr', 'tourbillon'] });
  }
  const mus = path.join(lib, 'bed.m4a');
  await run('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=40', '-f', 'lavfi', '-i', 'sine=f=330:d=40', '-filter_complex', 'amix=inputs=2,volume=0.5', '-c:a', 'aac', mus]);
  await registerAsset(mus, { title: 'Test bed', type: 'audio', source: 'upload', license: 'CC0', rights: 'cleared', attribution: 'Test', tags: ['music'] });
  // Narration stand-in (tone) with segment timing; Kokoro is covered by the media suite.
  const dir = path.join(MEDIA_DIR, 'stories', 'zephyr'); mkdirSync(dir, { recursive: true });
  const narFile = path.join(dir, 'narration.m4a');
  await run('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=30', '-af', 'volume=0.2', '-ac', '2', '-c:a', 'aac', narFile]);
  const cues = Array.from({ length: 15 }, (_, k) => ({ start: k * 2, end: k * 2 + 1.9, text: `caption ${k + 1}`, highlight: null }));
  writeFileSync(path.join(dir, 'c.srt'), '');
  const claims = [{ id: 'c1', text: 'The Zephyr Tourbillon appeared in 1974.', review: 'auto' }, { id: 'c2', text: 'Only 40 were made.', review: 'auto' }];
  const st = docs.put('story', { status: 'in_production', title: 'Zephyr', category: 'Watches', research: { entity: ENTITY, claims, sources: [] }, scripts: [{ ...script, version: 1, author: 'test' }], scriptVersion: 1,
    narrations: [{ ...nar, scriptVersion: 1, file: '/media/' + path.relative(MEDIA_DIR, narFile), srt: '/media/stories/zephyr/c.srt', cues }] });
  storyId = st.id;
  await footage(docs.get('story', storyId)!, noop);
  const fx = docs.get('story', storyId)!.footage;
  assert.equal(fx.scenePlan.length, 3);
  assert.ok(fx.scenePlan.every((p: any) => p.selected && p.start != null && p.options.length >= 2 && p.selected.license), 'scene plan has timing, license and options');
  // A cleared candidate whose download will fail (connection refused) — must not break the render.
  const broken = { id: 'broken-0', section: 0, kind: 'image', source: 'wikimedia', title: `${ENTITY} archive photo`, subject: 'exact', relevance: 0.9, rights: 'cleared', rejected: false, license: 'CC BY 4.0', downloadUrl: 'http://127.0.0.1:9/missing.jpg' };
  docs.put('story', { id: storyId, footage: { ...fx, candidates: [...fx.candidates, broken] } });
  const plan = editPlan(docs.get('story', storyId)!)!;
  const e = validateEdit(plan[1], { candidateId: 'broken-0' }, [...fx.candidates, broken]);
  docs.put('story', { id: storyId, editPlan: { edits: { [plan[1].id]: e, [plan[2].id]: { motion: 'pan-right', focusX: 0.3 } } } });
  await render(docs.get('story', storyId)!, noop);
  const r = docs.get('story', storyId)!.renders[0];
  const file = mediaPath(r.file);
  const p = await probe(file);
  assert.equal(p.video!.width, 1080); assert.equal(p.video!.height, 1920);
  assert.ok(Math.abs(p.duration - 30) < 0.3, `duration ${p.duration}`);
  assert.ok(p.videoDuration! >= p.audioDuration! - 0.25, `video track covers the narration (video ${p.videoDuration}s, audio ${p.audioDuration}s)`);
  assert.equal((await run('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'])).stderr.trim(), '', 'decodes cleanly');
  assert.equal(r.assetErrors.length, 1, 'failed download recorded'); assert.equal(r.assetErrors[0].candidateId, 'broken-0');
  assert.equal(r.scenes[1].visual, 'brand-background', 'failed shot falls back to a title card');
  assert.equal(r.scenes[2].motion, 'pan-right', 'user edit applied');
  assert.ok(r.scenes.some((x: any) => x.layout === 'split' && x.secondaryTitle), 'comparison split rendered');
  assert.ok(new Set(r.scenes.map((x: any) => x.motion)).size >= 3, 'varied motion');
  assert.ok(r.callouts >= 2, 'kicker + stat callout');
  assert.equal(r.music?.title, 'Test bed'); assert.ok(Number.isFinite(r.music.gainDb));
  // Split shot: the gold divider sits on the frame's horizontal centre line.
  const split = r.scenes.find((x: any) => x.layout === 'split');
  const raw = path.join(dir, 'divider.rgb');
  await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(split.start + split.duration / 2), '-i', file, '-frames:v', '1', '-vf', 'crop=1080:2:0:959,scale=1:1,format=rgb24', '-f', 'rawvideo', raw]);
  const [R, G, B] = readFileSync(raw);
  assert.ok(R > 170 && G > 140 && B < 150, `gold divider pixel rgb(${R},${G},${B})`);
});

test('when pictures run out, repeats are spread as far apart as possible (least recently shown first)', () => {
  // Long-form shape: many shots, the same 4 pictures offered to every section.
  const long = { ...script, sections: Array.from({ length: 6 }, (_, i) => ({ heading: `S${i}`, narration: 'The Zephyr Tourbillon in detail. '.repeat(6), query: 'Zephyr Tourbillon' })) };
  const segs = [{ start: 0, end: 3 }, ...Array.from({ length: 6 }, (_, i) => ({ start: 3 + i * 30, end: 33 + i * 30 })), { start: 183, end: 186 }];
  // Same 4 pictures in every section, ranked a little differently per section (as search relevance is in reality).
  const candidates = Array.from({ length: 6 }, (_, i) => ['w', 'x', 'y', 'z'].map((m, j) => ({ ...cand(`${m}-${i}`, i), relevance: 0.5 + ((j + i * 3) % 4) / 10, downloadUrl: `https://x/${m}.jpg` }))).flat();
  const shots = planShots({ id: 'lru', footage: { entity: ENTITY, candidates, selection: {} } } as any, long, { version: 1, duration: 186, segments: segs }, new Set());
  const seq = shots.map(s => candidates.find(c => c.id === s.candidateId)!.downloadUrl);
  assert.ok(seq.length > 12, `many shots (${seq.length})`);
  const gaps = seq.flatMap((m, k) => { const prev = seq.slice(0, k).lastIndexOf(m); return prev >= 0 ? [k - prev] : []; });
  assert.ok(Math.min(...gaps) >= 4, `every picture waits for the other three before it repeats (min gap ${Math.min(...gaps)})`);
});

test('long-form: documentary pacing and no more CC BY images than the description can credit', async () => {
  const { LONGFORM_MAX_CREDITED, needsCredit } = await import('../src/server/edit');
  const long = { ...script, sections: Array.from({ length: 12 }, (_, i) => ({ heading: `S${i}`, narration: 'The Zephyr Tourbillon in detail. '.repeat(6), query: 'Zephyr Tourbillon' })) };
  const segs = [{ start: 0, end: 3 }, ...Array.from({ length: 12 }, (_, i) => ({ start: 3 + i * 40, end: 43 + i * 40 })), { start: 483, end: 486 }];
  // 8 attribution images + 1 public-domain image per section: 96 that need credit, 12 that don't.
  const candidates = Array.from({ length: 12 }, (_, i) => [
    ...Array.from({ length: 8 }, (_, k) => ({ ...cand(`by${i}-${k}-${i}`, i), license: 'CC BY-SA 4.0', downloadUrl: `https://x/by${i}-${k}.jpg` })),
    { ...cand(`pd${i}-${i}`, i), license: 'Public domain', downloadUrl: `https://x/pd${i}.jpg` },
  ]).flat();
  const shots = planShots({ id: 'lf', format: 'longform', footage: { entity: ENTITY, candidates, selection: {} } } as any, long, { version: 1, duration: 486, segments: segs }, new Set());
  const media = shots.map(s => candidates.find(c => c.id === s.candidateId)!);
  const credited = new Set(media.filter(needsCredit).map(c => c.downloadUrl));
  assert.ok(credited.size <= LONGFORM_MAX_CREDITED, `${credited.size} credited images`);
  assert.equal(new Set(media.filter(c => !needsCredit(c)).map(c => c.downloadUrl)).size, 12, 'every credit-free image is still used');
  const avg = shots.reduce((a, s) => a + s.duration, 0) / shots.length;
  assert.ok(avg >= 5.5 && avg <= 8, `average shot ${avg.toFixed(2)} s`);
  const short = planShots({ id: 'sh', footage: { entity: ENTITY, candidates, selection: {} } } as any, long, { version: 1, duration: 486, segments: segs }, new Set());
  assert.ok(short.length > shots.length, 'Shorts keep their faster cutting');
});

test('ShareAlike pictures rank below equally good non-ShareAlike ones, never above a better subject match', () => {
  const one = { ...script, sections: [script.sections[0]] };
  const n1 = { version: 1, duration: 10, segments: [{ start: 0, end: 3 }, { start: 3, end: 8 }, { start: 8, end: 10 }] };
  const plan = (cands: any[]) => planShots({ id: 'sa', footage: { entity: ENTITY, candidates: cands, selection: {} } } as any, one, n1, new Set())[0].candidateId;
  assert.equal(plan([{ ...cand('sa-0', 0), license: 'CC BY-SA 4.0' }, { ...cand('by-0', 0), license: 'CC BY 4.0' }]), 'by-0');
  assert.equal(plan([{ ...cand('sa-0', 0), license: 'CC BY-SA 4.0' }, { ...cand('br-0', 0, 'brand'), license: 'CC BY 4.0' }]), 'sa-0', 'subject match still wins');
});

test('long-form B-roll: one moving atmosphere shot mid-section, never the opener, never a subject stand-in', () => {
  const long = { ...script, sections: Array.from({ length: 4 }, (_, i) => ({ heading: `S${i}`, narration: 'The Zephyr Tourbillon in detail. '.repeat(6), query: 'Zephyr Tourbillon' })) };
  const segs = [{ start: 0, end: 3 }, ...Array.from({ length: 4 }, (_, i) => ({ start: 3 + i * 30, end: 33 + i * 30 })), { start: 123, end: 126 }];
  const candidates = Array.from({ length: 4 }, (_, i) => [
    ...Array.from({ length: 6 }, (_, k) => ({ ...cand(`p${i}-${k}-${i}`, i), license: 'Public domain', downloadUrl: `https://x/p${i}-${k}.jpg` })),
    { ...cand(`b${i}-${i}`, i, 'none', 'video'), broll: true, duration: 12, license: 'Pexels License', downloadUrl: `https://x/b${i}.mp4` },
  ]).flat();
  const shots = planShots({ id: 'br', format: 'longform', footage: { entity: ENTITY, candidates, selection: {} } } as any, long, { version: 1, duration: 126, segments: segs }, new Set());
  const isB = (s: any) => candidates.find(c => c.id === s.candidateId)!.broll;
  for (let i = 0; i < 4; i++) {
    const sec = shots.filter(s => s.section === i);
    assert.equal(sec.filter(isB).length, 1, `section ${i}: exactly one B-roll shot`);
    assert.ok(!isB(sec[0]), 'never the opener');
  }
  const short = planShots({ id: 'brs', footage: { entity: ENTITY, candidates, selection: {} } } as any, long, { version: 1, duration: 126, segments: segs }, new Set());
  assert.equal(short.filter(isB).length, 0, 'Shorts never use atmosphere B-roll');
});

test('real clips cut faster and several shots come from one clip at later start points', () => {
  const one = { ...script, sections: [{ heading: 'S', narration: 'The Zephyr Tourbillon in detail. '.repeat(4), query: 'Zephyr Tourbillon' }] };
  const n1 = { version: 1, duration: 23, segments: [{ start: 0, end: 3 }, { start: 3, end: 20 }, { start: 20, end: 23 }] };
  const clips = [{ ...cand('v1-0', 0, 'exact', 'video'), duration: 20, downloadUrl: 'https://x/v1.mp4' }, { ...cand('v2-0', 0, 'exact', 'video'), duration: 20, downloadUrl: 'https://x/v2.mp4' }];
  const stills = [cand('a-0', 0), cand('b-0', 0)];
  const plan = (cands: any[]) => planShots({ id: 'clip', footage: { entity: ENTITY, candidates: cands, selection: {} } } as any, one, n1, new Set());
  const withClips = plan(clips), withStills = plan(stills);
  assert.ok(withClips.length > withStills.length, `clips ${withClips.length} shots vs stills ${withStills.length}`);
  const v1 = withClips.filter(s => s.candidateId === 'v1-0');
  assert.ok(v1.length >= 2 && new Set(v1.map(s => s.clipStart ?? 0)).size === v1.length, 'each cut from the same clip starts at a different point');
});

test('Shorts put a real clip of the subject or brand on the second shot of a section instead of another still', () => {
  const one = { ...script, sections: [{ heading: 'S', narration: 'The Zephyr Tourbillon in detail. '.repeat(3), query: 'Zephyr Tourbillon' }] };
  const n1 = { version: 1, duration: 12, segments: [{ start: 0, end: 2 }, { start: 2, end: 10 }, { start: 10, end: 12 }] };
  const cands = [cand('a-0', 0), cand('b-0', 0), cand('c-0', 0), { ...cand('v-0', 0, 'brand', 'video'), duration: 12, downloadUrl: 'https://x/v.mp4' }];
  const shots = planShots({ id: 'mo', footage: { entity: ENTITY, candidates: cands, selection: {} } } as any, one, n1, new Set());
  assert.equal(shots[0].candidateId, 'a-0', 'opener stays the exact subject');
  assert.equal(shots[1].candidateId, 'v-0', 'second shot is real motion');
});
