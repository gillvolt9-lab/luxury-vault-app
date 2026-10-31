import './env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateSettings } from '../src/server/settings';
import { upcomingSlots, zonedToUtc } from '../src/server/runner';

const local = (d: Date, tz: string) => d.toLocaleString('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

test('slots stay at the same wall-clock time across the US fall-back DST change', () => {
  updateSettings({ runner: { timezone: 'America/New_York', slots: ['10:00', '18:00'], days: [0, 1, 2, 3, 4, 5, 6], videosPerWeek: 100 } });
  const slots = upcomingSlots(new Date('2026-10-30T12:00:00Z'), 5); // DST ends Sun 2026-11-01
  for (const s of slots) assert.match(local(s, 'America/New_York'), /(10|18):00$/);
  const before = slots.find(s => s.toISOString().startsWith('2026-10-31T14'));
  const after = slots.find(s => s.toISOString().startsWith('2026-11-02T15'));
  assert.ok(before, '10:00 EDT = 14:00Z'); assert.ok(after, '10:00 EST = 15:00Z');
});

test('spring-forward: a slot inside the skipped hour still lands on a real instant', () => {
  const d = zonedToUtc(2026, 3, 8, 2, 30, 'America/New_York'); // 02:30 does not exist that day
  assert.ok(!Number.isNaN(+d));
  assert.match(local(d, 'America/New_York'), /0[13]:30$/);
});

test('days filter and weekly cap are enforced', () => {
  updateSettings({ runner: { timezone: 'Asia/Tokyo', slots: ['09:00', '12:00', '21:00'], days: [1, 3, 5], videosPerWeek: 4 } });
  const slots = upcomingSlots(new Date('2026-10-19T00:00:00Z'), 13);
  for (const s of slots) assert.match(local(s, 'Asia/Tokyo'), /^(Mon|Wed|Fri)/);
  const perWeek = new Map<string, number>();
  for (const s of slots) { const k = new Date(s.getTime() + 9 * 36e5); k.setUTCDate(k.getUTCDate() - ((k.getUTCDay() + 6) % 7)); const key = k.toISOString().slice(0, 10); perWeek.set(key, (perWeek.get(key) || 0) + 1); }
  for (const n of perWeek.values()) assert.ok(n <= 4, `weekly cap exceeded: ${n}`);
});

test('invalid schedule input is rejected', () => {
  assert.throws(() => updateSettings({ runner: { slots: ['25:00'] } }), /HH:MM/);
  assert.throws(() => updateSettings({ runner: { timezone: 'Mars/Olympus' } }), /timezone/);
  assert.throws(() => updateSettings({ runner: { days: [9] } }), /0-6/);
  assert.throws(() => updateSettings({ publishing: { mode: 'live' } }), /authorization/);
  assert.throws(() => updateSettings({ publishing: { privacy: 'public' } }), /explicit confirmation/);
  assert.equal(updateSettings({ publishing: { privacy: 'public', confirmPublic: 'ALLOW PUBLIC VIDEOS' } }).publishing.privacy, 'public');
  assert.equal(updateSettings({ publishing: { privacy: 'private' } }).publishing.privacy, 'private');
  assert.throws(() => updateSettings({ publishing: { maxUploadsPerDay: 500 } }), /1-100/);
});
