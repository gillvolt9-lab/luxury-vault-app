// Upload-limit regression: internal capacity cap and publishing safeguards.
// All paths here are dry-run / settings-level only — no YouTube contact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSettings, updateSettings } from '../src/server/settings';

test('upload limit: default 100; accepts 8/50/100, rejects 0/101/1000', () => {
  updateSettings({ publishing: { maxUploadsPerDay: 100 } }); // normalize shared kv state
  assert.equal(getSettings().publishing.maxUploadsPerDay, 100);
  for (const cap of [8, 50, 100]) {
    const s = updateSettings({ publishing: { maxUploadsPerDay: cap } });
    assert.equal(s.publishing.maxUploadsPerDay, cap, `accepts ${cap}`);
  }
  for (const bad of [0, 101, 1000]) {
    assert.throws(() => updateSettings({ publishing: { maxUploadsPerDay: bad } }), /1-100/, `rejects ${bad}`);
  }
  // leave the shared store at the safe default
  assert.equal(updateSettings({ publishing: { maxUploadsPerDay: 100 } }).publishing.maxUploadsPerDay, 100);
});

test('publishing safeguards: dry-run default; live and public need explicit phrases', () => {
  const def = getSettings().publishing;
  assert.equal(def.mode, 'dry_run');
  assert.equal(def.privacy, 'private');

  // enabling live or public without the explicit confirmation phrase is refused before anything is persisted
  assert.throws(() => updateSettings({ publishing: { mode: 'live' } }), /authorization/);
  assert.throws(() => updateSettings({ publishing: { privacy: 'public' } }), /confirmation/);

  try {
    const live = updateSettings({ publishing: { mode: 'live', confirm: 'AUTHORIZE LIVE UPLOADS' } });
    assert.equal(live.publishing.mode, 'live');
    assert.ok(live.publishing.authorizedAt, 'authorization recorded');
    const pub = updateSettings({ publishing: { privacy: 'public', confirmPublic: 'ALLOW PUBLIC VIDEOS' } });
    assert.equal(pub.publishing.privacy, 'public');
  } finally {
    // restore safe defaults so other test files are unaffected
    updateSettings({ publishing: { mode: 'dry_run', privacy: 'private' } });
    const after = getSettings().publishing;
    assert.equal(after.mode, 'dry_run');
    assert.equal(after.privacy, 'private');
  }
});
