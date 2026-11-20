// Long-form: Orpheus-only narration (never another voice), 8–10 min script targets, QC duration window.
import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
void DATA;
import { docs } from '../src/server/db';
import { getSettings, updateSettings } from '../src/server/settings';
import { afterStage } from '../src/server/runner';
import { voice, longformScriptPrompt, isLongform } from '../src/server/pipeline';

const script = { title: 'Long', hook: 'A hook sentence.', sections: [{ heading: 'One', narration: 'First section narration.', visual: 'x', query: 'x' }], ending: 'The end.' };

test('long-form narration fails loudly when Orpheus is unavailable — it never falls back to Kokoro', async () => {
  const st = docs.put('story', { status: 'in_production', format: 'longform', title: 'Long-form voice test', scripts: [{ ...script, version: 1 }], scriptVersion: 1 });
  assert.ok(isLongform(st));
  await assert.rejects(voice(st, () => {}), (e: any) => /Orpheus narration failed/.test(e.message) && /never falls back/.test(e.message) && e.errorClass === 'permanent');
  assert.equal(docs.get('story', st.id)!.narrations?.length ?? 0, 0, 'no narration from another voice was saved');
});

test('the long-form script prompt targets 8–10 minutes at the measured narrator pace', () => {
  const p = longformScriptPrompt({ title: 'The Fabergé Imperial Eggs', category: 'Jewellery' } as any, ['Fact one.'], getSettings(), null);
  assert.match(p, /1048-1369 words/, 'word targets from 480–660 s at 131 wpm'); assert.match(p, /8-12 sections/);
});

test('a long-form QC PASS still waits for human approval even when the approval rule is auto_on_pass', () => {
  updateSettings({ runner: { approval: 'auto_on_pass', qcMinScore: 75 } } as any);
  const st = docs.put('story', { status: 'in_production', format: 'longform', title: 'Long-form approval test', qc: [{ verdict: 'PASS', score: 95, checks: [] }], renders: [{ version: 1 }] });
  afterStage(st.id, 'qc');
  assert.equal(docs.get('story', st.id)!.status, 'awaiting_approval');
  updateSettings({ runner: { approval: 'manual' } } as any);
});

test('script analysis judges long-form on its own runtime window, not the 60 s Shorts limit', async () => {
  const { analyzeScript } = await import('../src/server/text');
  const long = { hook: 'Why is this egg the rarest?', sections: Array(10).fill({ narration: 'Peter Carl Fabergé made it in Saint Petersburg. '.repeat(10) }), ending: 'Watch the next story from the vault.' };
  const a = analyzeScript(long, { bannedPhrases: [], verifiedText: '', wpm: 131, minSec: 420, maxSec: 660, repeatMin: 4 });
  assert.ok(!a.issues.some((i: string) => /Shorts/.test(i)), a.issues.join('; '));
  const short = analyzeScript(long, { bannedPhrases: [], verifiedText: '' });
  assert.ok(short.issues.some((i: string) => /60s limit for Shorts/.test(i)));
  assert.ok(analyzeScript({ ...long, sections: [{ narration: 'Peter Carl Fabergé. Peter Carl Fabergé.' }] }, { bannedPhrases: [], verifiedText: '', repeatMin: 4 }).repetitions.length === 0, 'two uses of a name are not flagged in long-form');
});

test('a parenthetical year narrows the subject for Shorts but not for a long-form subject family', async () => {
  const { matchSubject } = await import('../src/server/pipeline');
  const t = 'Imperial Pelican Easter Egg 1897 Faberge Peabody Essex';
  assert.equal(matchSubject('Fabergé Imperial Easter Egg (1911)', 'egg', t).subject, 'brand', 'Shorts: the 1911 egg needs the 1911 egg');
  assert.equal(matchSubject('Fabergé Imperial Easter Egg', 'egg', t).subject, 'exact', 'long-form: any Imperial egg is the subject');
  assert.equal(matchSubject('Fabergé Imperial Easter Egg', 'egg', 'House of Fabergé Rose Trellis Egg Walters').subject, 'brand', 'a non-Imperial egg stays brand-level');
});

test('long-form has its own slots: none by default, at most 4, never on a Shorts time', async () => {
  const { upcomingSlots } = await import('../src/server/runner');
  assert.equal(upcomingSlots(new Date(), 7, 'longform').length, 0, 'off until the owner adds long-form times');
  assert.throws(() => updateSettings({ runner: { longformSlots: ['08:00', '09:00', '11:00', '12:00', '13:00'] } } as any), /At most 4/);
  assert.throws(() => updateSettings({ runner: { longformSlots: [getSettings().runner.slots[0]] } } as any), /already a Shorts slot/);
  updateSettings({ runner: { longformSlots: ['07:30'] } } as any);
  const lf = upcomingSlots(new Date(), 7, 'longform'), sh = new Set(upcomingSlots(new Date(), 7).map(d => d.toISOString()));
  assert.ok(lf.length > 0 && lf.every(d => !sh.has(d.toISOString())));
  updateSettings({ runner: { longformSlots: [] } } as any);
});

test('the runner never puts a long-form story into a Shorts slot, nor a Short into a long-form slot', async () => {
  const { tick } = await import('../src/server/runner');
  const prev = getSettings().runner;
  updateSettings({ runner: { state: 'running', longformSlots: [], prepHours: 72, maxActive: 20 } } as any);
  for (const s of docs.list('story')) if (['idea', 'approved'].includes(s.status)) docs.put('story', { id: s.id, status: 'archived' });
  const lfIdea = docs.put('story', { status: 'idea', format: 'longform', title: 'Long-form slot idea', score: 999 });
  const lfApproved = docs.put('story', { status: 'approved', format: 'longform', title: 'Long-form approved' });
  await tick();
  assert.equal(docs.get('story', lfIdea.id)!.status, 'idea', 'a long-form idea is not pulled into a Shorts slot');
  assert.equal(docs.get('story', lfApproved.id)!.slot ?? null, null, 'approved long-form waits for a long-form slot or a manual time');
  updateSettings({ runner: { longformSlots: ['07:30'] } } as any);
  await tick();
  const slot = docs.get('story', lfApproved.id)!.slot;
  assert.ok(slot, 'gets a long-form slot once one exists');
  const { upcomingSlots } = await import('../src/server/runner');
  assert.ok(upcomingSlots(new Date(), 28, 'longform').some(d => d.toISOString() === slot));
  for (const id of [lfIdea.id, lfApproved.id]) docs.put('story', { id, status: 'archived', slot: null });
  updateSettings({ runner: { state: prev.state, longformSlots: [], prepHours: prev.prepHours, maxActive: prev.maxActive } } as any);
});

test('captions enter the render as one timed track (long-form has ~300 cues), with exact gaps and no overlap', async () => {
  const { captionTrack } = await import('../src/server/pipeline');
  const { readFileSync, mkdtempSync } = await import('node:fs');
  const dir = mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'cap-'));
  const list = await captionTrack(["/a/c0.png", "/a/it's.png", '/a/c2.png'], [{ start: 0.5, end: 1 }, { start: 1, end: 2 }, { start: 1.8, end: 3 }], dir, 64, 36);
  const body = readFileSync(list, 'utf8').trim().split('\n');
  assert.deepEqual(body.filter(l => l.startsWith('duration')), ['duration 0.500', 'duration 0.500', 'duration 1.000', 'duration 1.000', 'duration 1']);
  assert.ok(body.includes("file '/a/it'\\''s.png'"), 'quotes in paths are escaped');
  assert.match(body.at(-1)!, /blank-64x36\.png'$/, 'ends on the transparent frame');
});

test('auto-recovery re-runs the stage that blocked — never footage for a story without a script', async () => {
  const { recoverBlocked } = await import('../src/server/weekplan');
  const { jobs, classify } = await import('../src/server/db');
  updateSettings({ runner: { autoReplaceBlocked: true } } as any);
  const slot = () => new Date(Date.now() + 864e5 + Math.random() * 1e7).toISOString();
  const base = { status: 'blocked', blockedReason: 'No research claims passed review', research: { claims: [] } };
  const recorded = docs.put('story', { ...base, slot: slot(), title: 'Recovery: stage recorded', blockedStage: 'research' });
  const legacy = docs.put('story', { ...base, slot: slot(), title: 'Recovery: no stage recorded', blockedStage: null });
  recoverBlocked();
  const kinds = (id: string) => jobs.list({ storyId: id }).map(j => j.kind);
  assert.deepEqual(kinds(recorded.id), ['research']);
  assert.ok(kinds(legacy.id).length && !kinds(legacy.id).includes('footage'), `legacy block without a script must not run footage: ${kinds(legacy.id)}`);
  for (const st of [recorded, legacy]) { for (const j of jobs.list({ storyId: st.id })) jobs.cancel(j.id); docs.put('story', { id: st.id, status: 'archived', slot: null }); }
  assert.equal(classify(new Error('No script')), 'permanent', 'a missing upstream output is not retried');
});

test('ordinal words verify figures ("fifteenth anniversary" supports "15th"); first/second stay words', async () => {
  const { numbersIn } = await import('../src/server/text');
  assert.deepEqual(numbersIn('the fifteenth anniversary'), ['15']);
  assert.deepEqual(numbersIn('the twentieth century and the fortieth birthday'), ['20', '40']);
  assert.deepEqual(numbersIn('the first time, a second later, the third egg'), ['3']);
  assert.deepEqual(numbersIn('a month of growth with fourth place'), ['4'], 'month/growth are not ordinals');
});

test('long-form ideas are topped up only with subjects Commons can illustrate (≥6 pictures), never duplicates', async () => {
  const { topUpLongform } = await import('../src/server/pipeline');
  updateSettings({ runner: { longformSlots: ['07:30'] } } as any); // want 2 ideas
  for (const s of docs.list('story').filter(x => x.format === 'longform' && x.status === 'idea')) docs.put('story', { id: s.id, status: 'archived' });
  docs.put('story', { status: 'published', format: 'longform', title: 'The Fabergé Imperial Eggs' });
  const ideas = [
    { title: 'The Fabergé Imperial Eggs', subject: 'Fabergé egg', angle: 'dup', category: 'Jewelry' },
    { title: 'Inside the Patek Philippe Calibre 89', subject: 'Calibre 89', angle: 'a', category: 'Watches' },
    { title: 'A Watch Nobody Photographed', subject: 'Obscure Watch', angle: 'b', category: 'Watches' },
    { title: 'The Rolls-Royce Boat Tail', subject: 'Rolls-Royce Boat Tail', angle: 'c', category: 'Automotive' },
    { title: 'The Bugatti La Voiture Noire', subject: 'Bugatti La Voiture Noire', angle: 'd', category: 'Automotive' },
  ];
  const added = await topUpLongform(async () => ({ ideas }) as any, async (s: string) => ({ usable: s === 'Obscure Watch' ? 2 : 9, library: 0, commons: 9, searched: true }));
  assert.equal(added, 2, 'stops at two per long-form slot');
  const made = docs.list('story').filter(x => x.format === 'longform' && x.status === 'idea').map(x => x.title).sort();
  assert.deepEqual(made, ['Inside the Patek Philippe Calibre 89', 'The Rolls-Royce Boat Tail']);
  assert.equal(await topUpLongform(async () => { throw new Error('should not ask'); }, async () => ({ usable: 9 }) as any), 0, 'full: no AI call');
  updateSettings({ runner: { longformSlots: [] } } as any);
});

test('approval rules: warnings-included auto-approves PASS_WARNING; long-form only with its switch; failures never', () => {
  const qc = (verdict: string, score = 90) => [{ verdict, score, checks: [{ status: 'warn', label: 'x' }] }];
  const mk = (verdict: string, format?: string) => docs.put('story', { status: 'in_production', title: `Approval ${verdict} ${format || 'short'}`, ...(format ? { format } : {}), qc: qc(verdict), renders: [{ version: 1 }] });
  const run = (st: any) => { afterStage(st.id, 'qc'); return docs.get('story', st.id)!.status; };
  updateSettings({ runner: { approval: 'auto_on_pass', qcMinScore: 75, autoApproveLongform: false } } as any);
  assert.equal(run(mk('PASS_WARNING')), 'awaiting_approval', 'clean-pass rule holds warnings');
  updateSettings({ runner: { approval: 'auto_on_pass_warning' } } as any);
  assert.equal(run(mk('PASS_WARNING')), 'approved');
  assert.equal(run(mk('PASS_WARNING', 'longform')), 'awaiting_approval', 'long-form waits by default');
  assert.equal(run(mk('BLOCKED')), 'blocked', 'a failed QC is never approved');
  updateSettings({ runner: { autoApproveLongform: true } } as any);
  assert.equal(run(mk('PASS_WARNING', 'longform')), 'approved');
  assert.throws(() => updateSettings({ runner: { approval: 'yolo' } } as any), /approval must be one of/);
  updateSettings({ runner: { approval: 'manual', autoApproveLongform: false } } as any);
});

test('evergreen Shorts top up a dry inbox (≥3 usable pictures each) and stop at three days of slots', async () => {
  const { topUpIdeas } = await import('../src/server/pipeline');
  for (const s of docs.list('story').filter(x => x.status === 'idea')) docs.put('story', { id: s.id, status: 'archived' });
  updateSettings({ runner: { slots: ['10:00'] } } as any); // want 3
  const ideas = ['A', 'B', 'C', 'D', 'E'].map(k => ({ title: `Evergreen subject ${k} explained`, subject: `Subject ${k}`, angle: 'x', category: 'Watches' }));
  const added = await topUpIdeas('short', async () => ({ ideas }) as any, async (s: string) => ({ usable: s === 'Subject A' ? 2 : 4, library: 0, commons: 4, searched: true }));
  assert.equal(added, 3);
  const made = docs.list('story').filter(x => x.status === 'idea');
  assert.ok(made.every(x => !x.format && x.evergreen && x.origin === 'evergreen-discovery'), 'Shorts, marked evergreen');
  assert.ok(!made.some(x => x.topicSubject === 'Subject A'), 'too few pictures → skipped');
  updateSettings({ runner: { slots: ['10:00', '14:00', '18:00', '22:00'] } } as any);
});

test('topic top-up keeps generating rounds until the requested number exists, and stops after dry rounds', async () => {
  const { topUpIdeas } = await import('../src/server/pipeline');
  for (const s of docs.list('story').filter(x => x.status === 'idea')) docs.put('story', { id: s.id, status: 'archived' });
  let round = 0;
  const ask = (async () => ({ ideas: Array.from({ length: 4 }, (_, k) => ({ title: `Round ${round} subject ${k} explained in full`, subject: `R${round++}-${k}`, angle: 'a', category: 'Watches' })) })) as any;
  assert.equal(await topUpIdeas('short', ask, (async () => ({ usable: 5 })) as any, 10), 10, 'three rounds of 4 capped at the 10 asked for');
  assert.equal(await topUpIdeas('short', (async () => ({ ideas: [] })) as any, (async () => ({ usable: 5 })) as any, 20), 0, 'dry rounds stop instead of looping forever');
});

test('spectacle score rewards what this channel\'s audience watched: famous owner, price, record', async () => {
  const { spectacleScore } = await import('../src/server/text');
  assert.ok(spectacleScore("Lewis Hamilton Just Bought a $6 Million Ferrari") >= 0.7);
  assert.equal(spectacleScore('Chanel Rue Cambon: Monogrammed Stitches'), 0);
});

test('a Short links the most related published documentary; none when nothing relates', async () => {
  const { relatedDocumentary } = await import('../src/server/pipeline');
  docs.put('story', { status: 'published', format: 'longform', category: 'Jewelry', title: 'The Fabergé Imperial Easter Eggs', research: { entity: 'Fabergé egg' }, publication: { videoId: 'DOC1', processing: 'processed' } });
  assert.equal(relatedDocumentary({ title: 'Why one Fabergé egg sold for millions', category: 'Jewelry' } as any)?.videoId, 'DOC1');
  assert.equal(relatedDocumentary({ title: 'Gulfstream G700 interior', category: 'Aviation' } as any), null);
});

test('Shorts can be narrated by Orpheus (male voices), validated at the settings boundary', () => {
  updateSettings({ voice: { shortsEngine: 'orpheus', shortsVoice: 'leo' } } as any);
  assert.equal((getSettings().voice as any).shortsVoice, 'leo');
  assert.throws(() => updateSettings({ voice: { shortsEngine: 'robot' } } as any), /shortsEngine/);
  assert.throws(() => updateSettings({ voice: { shortsVoice: 'nobody' } } as any), /Unknown Orpheus voice/);
  updateSettings({ voice: { shortsEngine: 'kokoro', shortsVoice: 'dan' } } as any);
});

test('a Short whose narration runs over 60 s is recovered by rewriting the script shorter, not re-voicing it', async () => {
  const { recoverBlocked } = await import('../src/server/weekplan');
  const { jobs } = await import('../src/server/db');
  updateSettings({ runner: { autoReplaceBlocked: true } } as any);
  const st = docs.put('story', { status: 'blocked', slot: new Date(Date.now() + 864e5).toISOString(), title: 'Too long', blockedStage: 'voice', blockedReason: 'voice failed [quality]: Narration ran 64.6s — over the 60 s Shorts limit; shorten the script', scripts: [{ version: 1, sections: [] }], scriptVersion: 1, narrations: [{ version: 1 }] });
  recoverBlocked();
  assert.deepEqual(jobs.list({ storyId: st.id }).map(j => j.kind), ['script']);
  assert.match(docs.get('story', st.id)!.scripts[0].feedback, /about 40 seconds/);
  for (const j of jobs.list({ storyId: st.id })) jobs.cancel(j.id);
});

test('title ranking: Shorts favour name + price + superlative, long-form favours search phrasing', async () => {
  const { titleAppeal } = await import('../src/server/pipeline');
  assert.ok(titleAppeal("LeBron's $1 Million Maybach Is ONE OF ONE 🤯", true) > titleAppeal('Maybach Interior Craftsmanship', true));
  assert.ok(titleAppeal('Why the Burj Al Arab Cost $1 Billion', false) > titleAppeal('Burj Al Arab: Opulent Wellness', false));
});
