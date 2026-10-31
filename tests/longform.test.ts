// Long-form: Orpheus-only narration (never another voice), 8–10 min script targets, QC duration window.
import { DATA } from './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
void DATA;
import { docs } from '../src/server/db';
import { getSettings } from '../src/server/settings';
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
