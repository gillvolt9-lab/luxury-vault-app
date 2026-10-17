// YouTube topic research (mocked Data API), quota ledger, and 5-concept batch planning.
import { DATA } from './env';
import http from 'node:http';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

void DATA;
const hits: string[] = [];
const now = Date.now();
const server = http.createServer((req, res) => {
  const u = new URL(req.url!, 'http://x');
  hits.push(u.pathname);
  res.setHeader('Content-Type', 'application/json');
  if (u.searchParams.get('key') !== 'test-key') { res.statusCode = 403; return res.end('{}'); }
  if (u.pathname === '/youtube/v3/search') {
    assert.equal(u.searchParams.get('videoDuration'), 'short');
    return res.end(JSON.stringify({ items: [1, 2, 3, 4].map(n => ({ id: { videoId: `v${n}` }, snippet: { title: `Ferrari &amp; GTO short ${n}`, channelTitle: `Channel ${n % 2}`, publishedAt: new Date(now - n * 10 * 86400_000).toISOString(), thumbnails: {} } })) }));
  }
  if (u.pathname === '/youtube/v3/videos') return res.end(JSON.stringify({ items: (u.searchParams.get('id') || '').split(',').map((id, k) => ({ id, statistics: { viewCount: String((k + 1) * 10000) }, contentDetails: { duration: 'PT45S' } })) }));
  res.statusCode = 404; res.end('{}');
});
let mod: any;
before(async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  Object.assign(process.env, { LV_YOUTUBE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, YOUTUBE_API_KEY: 'test-key' });
  mod = { ...(await import('../src/server/sources')), ...(await import('../src/server/strategy')), ...(await import('../src/server/db')) };
});
after(() => server.close());

test('YouTube demand: measured medians from search + videos.list, reference only, quota counted', async () => {
  const d = await mod.youtubeDemand('Ferrari 250 GTO');
  assert.equal(d.measured, true);
  assert.equal(d.sample, 4);
  assert.equal(d.medianViews, 25000, 'median of 10k/20k/30k/40k');
  assert.equal(d.distinctChannels, 2);
  assert.ok(d.videos.every((v: any) => v.url.startsWith('https://www.youtube.com/watch?v=') && v.viewsPerDay > 0));
  assert.equal(d.videos[0].title, 'Ferrari & GTO short 1', 'HTML entities decoded');
  const q = mod.youtubeQuota();
  assert.equal(q.searches, 1); assert.equal(q.units, 101);
});

test('YouTube search budget: stops calling the API once the daily cap is reached', async () => {
  const before = hits.length;
  mod.kv.set('yt_quota', { ...mod.youtubeQuota(), searches: mod.YT_SEARCH_DAILY_LIMIT });
  const r = await mod.youtubeSearch('anything', 5);
  assert.equal(r.available, false);
  assert.match(r.reason, /budget/);
  assert.equal(hits.length, before, 'no request sent');
  const d = await mod.youtubeDemand('anything');
  assert.equal(d.measured, false);
  mod.kv.set('yt_quota', { day: '', units: 0, searches: 0 });
});

test('batch plan: 5 distinct concepts, spread categories, near-duplicates and recent repeats excluded, measured vs estimated labelled', async () => {
  const { docs } = mod;
  docs.put('story', { status: 'published', title: 'Inside the Rolex Daytona Paul Newman legend', category: 'Watches' });
  const ideas = [
    ['Rolex Daytona Paul Newman legend returns to auction', 'Watches', 90], // too close to a recent video
    ['Bugatti Chiron final edition revealed', 'Automotive', 80],
    ['Bugatti Chiron final edition revealed in Paris', 'Automotive', 79], // near-duplicate of the above
    ['Aman Tokyo opens a private onsen suite', 'Travel', 70],
    ['Feadship launches a 100 metre superyacht', 'Yachts', 75],
    ['Cartier Panthere high jewelry collection', 'Jewelry', 72],
    ['Hermes Birkin record sale in Hong Kong', 'Fashion', 71],
    ['Patek Philippe Calatrava new reference', 'Watches', 60],
  ];
  for (const [title, category, score] of ideas) docs.put('story', { status: 'idea', title, category, score });
  const plan = await mod.planBatch({ count: 5 });
  assert.equal(plan.concepts.length, 5);
  const titles = plan.concepts.map((c: any) => c.title);
  assert.ok(!titles.includes('Rolex Daytona Paul Newman legend returns to auction'), 'repeat of a recent video excluded');
  assert.ok(!(titles.includes('Bugatti Chiron final edition revealed') && titles.includes('Bugatti Chiron final edition revealed in Paris')), 'near-duplicates not both picked');
  assert.equal(new Set(plan.concepts.map((c: any) => c.category)).size, 5, 'five different categories');
  assert.equal(new Set(plan.concepts.map((c: any) => c.hookStyle)).size, 5, 'five different hook styles');
  for (const c of plan.concepts) {
    assert.ok(c.why.some((w: string) => /estimated/.test(w)), 'estimates labelled');
    assert.ok(c.why.some((w: string) => /No measured channel data/.test(w)), 'missing measured data stated, not invented');
  }
  assert.match(plan.note, /cannot guarantee/);
});
