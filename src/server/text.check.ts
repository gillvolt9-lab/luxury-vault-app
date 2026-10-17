// Runnable self-check: `npm run check`
import assert from 'node:assert/strict';
import { jaccard, numbersIn, categorize, buildCaptions, toSrt, analyzeScript, applyPronunciations, titleScore } from './text';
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
console.log('text/runner checks passed');
process.exit(0);
