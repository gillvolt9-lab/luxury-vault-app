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
