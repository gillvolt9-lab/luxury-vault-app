// Runnable self-check: `npm run check`
import assert from 'node:assert/strict';
import { jaccard, numbersIn, categorize, buildCaptions, toSrt, analyzeScript, applyPronunciations, titleScore, alignWords, cuesFromWords, toVtt, silenceCuts } from './text';
import { zonedToUtc } from './runner';

assert.ok(jaccard('Rolex Daytona sells for record price', 'Record price for Rolex Daytona at auction') > 0.45);
assert.ok(jaccard('Bugatti Chiron review', 'Four Seasons Maldives opens') < 0.1);
assert.deepEqual(numbersIn('It sold for $31,190,000 in 2019 — 1.5x'), ['31190000', '2019', '1.5']);
assert.equal(categorize('Patek Philippe Grandmaster Chime'), 'Watches');
assert.deepEqual(numbersIn('only thirty-six units, two hundred fifty made, one owner'), ['36', '250']);
assert.deepEqual(numbersIn('Twelve cylinders and 3 million dollars'), ['12', '3']);
assert.equal(categorize('Ferrari unveils new hypercar'), 'Automotive');

const cues = buildCaptions('one two three four five six seven eight nine ten.', 10, 5);
assert.equal(cues.length, 2);
assert.ok(cues[1].end <= 10.001 && cues[0].start > 0);
assert.match(toSrt(cues), /^1\n00:00:00,150 --> /);

const a = analyzeScript({ hook: 'What makes a watch worth $31 million?', sections: [{ narration: 'It is basically a very rare watch. A very rare watch indeed.' }], ending: 'Follow for more vault stories.' }, { bannedPhrases: ['smash that like'], verifiedText: 'sold for 31 million' });
assert.equal(a.unsupportedNumbers.length, 0);
assert.ok(a.fillers.some(f => f.word === 'basically'));
assert.ok(a.repetitions.some(r => r.phrase === 'very rare watch'));

assert.equal(applyPronunciations('The Porsche 911', { Porsche: 'Por-shuh' }), 'The Por-shuh 911');
assert.ok(titleScore('THIS IS SHOCKING!!', 'Rolex').score < 50);

// DST: 10:00 New York in January is 15:00Z, in July 14:00Z.
assert.equal(zonedToUtc(2026, 1, 15, 10, 0, 'America/New_York').toISOString(), '2026-01-15T15:00:00.000Z');
assert.equal(zonedToUtc(2026, 7, 15, 10, 0, 'America/New_York').toISOString(), '2026-07-15T14:00:00.000Z');
// Word alignment: respelled pronunciation and split numbers still map back to the script's own words.
const spoken = [['Why',0.2,0.4],['does',0.4,0.6],['a',0.6,0.7],['Pah-tek',0.7,1.0],['Fill-eep',1.0,1.4],['cost',1.4,1.7],['31',1.7,2.1],['million?',2.1,2.6],['Only',3.0,3.3],['four',3.3,3.6],['exist.',3.6,4.0]].map(([w,s,e]) => ({ word: w as string, start: s as number, end: e as number }));
const al = alignWords('Why does a Patek Philippe cost 31 million? Only four exist.', spoken, 4.2);
assert.equal(al.words.length, 11);
assert.ok(al.matchedPct > 0.7 && al.matchedPct < 1, `matched ${al.matchedPct}`);
assert.ok(al.words[3].start >= 0.7 && al.words[4].end <= 1.4, 'respelled words interpolated inside the spoken span');
const cs = cuesFromWords(al.words, { maxWords: 4, maxChars: 26, emphasis: ['Patek', 'Philippe'] });
assert.equal(cs[0].text, 'Why does a Patek');
assert.ok(cs.every((c, i) => i === 0 || c.start >= cs[i - 1].end - 1e-9), 'no overlapping cues');
assert.ok(cs.some(c => c.highlight === '31'), 'figures are emphasised');
assert.ok(cs.filter(c => c.highlight).length <= cs.length, 'at most one highlight per cue');
assert.match(toVtt(cs), /^WEBVTT\n\n00:00:00\.200 --> /);
// Pause tightening: lead 0.29s → 0.06s, a 1.08s pause → 0.32s, short pauses and trailing silence untouched.
const sc = silenceCuts([{ start: 0, end: 0.29 }, { start: 2.35, end: 3.43 }, { start: 5, end: 5.4 }, { start: 9.5, end: 10 }], 10);
assert.equal(sc.removed.length, 2);
assert.ok(Math.abs(sc.saved - (0.23 + 0.76)) < 0.01, `saved ${sc.saved}`);
assert.equal(sc.remap(0.29), 0.06);
assert.ok(Math.abs(sc.remap(3.43) - (3.43 - 0.99)) < 0.01);
assert.ok(Math.abs(sc.remap(8) - (8 - 0.99)) < 0.01);
assert.ok(Math.abs(sc.keep.reduce((a, r) => a + r.end - r.start, 0) - (10 - sc.saved)) < 0.01, 'kept audio = duration - removed');
assert.equal(silenceCuts([], 5).keep.length, 1);
console.log('text/runner checks passed');
process.exit(0);
