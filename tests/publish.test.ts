// Exercises the real YouTube client code against a local mock of Google's endpoints.
import { DATA } from './env';
import http from 'node:http';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

const calls: string[] = [];
let mode: 'ok' | 'lost-response' | 'invalid-grant' = 'ok';
let completed = false;
const server = http.createServer((req, res) => {
  let body = ''; req.on('data', d => (body += d)); req.on('end', () => {
    calls.push(`${req.method} ${req.url!.split('?')[0]}`);
    const json = (code: number, o: any, h: any = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
    if (req.url!.startsWith('/token')) return mode === 'invalid-grant' ? json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }) : json(200, { access_token: 'ya29.mock', expires_in: 3600 });
    if (req.url!.startsWith('/upload/youtube/v3/videos')) { const meta = JSON.parse(body); (server as any).lastMeta = meta; return json(200, {}, { Location: `http://127.0.0.1:${(server.address() as AddressInfo).port}/session/1` }); }
    if (req.url!.startsWith('/session/1')) {
      if (req.headers['content-range']?.startsWith('bytes */')) return completed ? json(200, { id: 'vid123', status: { privacyStatus: 'private', publishAt: (server as any).lastMeta.status.publishAt } }) : (res.writeHead(308), res.end());
      completed = true;
      if (mode === 'lost-response') { req.socket.destroy(); return; }
      return json(200, { id: 'vid123', status: { privacyStatus: 'private', publishAt: (server as any).lastMeta.status.publishAt } });
    }
    if (req.url!.startsWith('/upload/youtube/v3/thumbnails')) return json(200, {});
    if (req.url!.startsWith('/youtube/v3/videos')) return json(200, { items: [{ id: 'vid123', snippet: { title: 't', publishedAt: null, thumbnails: {} }, status: { privacyStatus: 'private', uploadStatus: 'uploaded', publishAt: (server as any).lastMeta?.status?.publishAt }, statistics: {} }] });
    json(404, {});
  });
});

let mod: any;
before(async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, { LV_GOOGLE_OAUTH_BASE: base, LV_YOUTUBE_API_BASE: base, LV_YOUTUBE_ANALYTICS_BASE: base, YOUTUBE_CLIENT_ID: 'cid', YOUTUBE_CLIENT_SECRET: 'csecret', YOUTUBE_REFRESH_TOKEN: '1//refresh' });
  mod = { ...(await import('../src/server/db')), ...(await import('../src/server/settings')), ...(await import('../src/server/runner')) };
  mod.updateSettings({ notifications: { native: false }, publishing: { mode: 'live', privacy: 'public', confirm: 'AUTHORIZE LIVE UPLOADS', confirmPublic: 'ALLOW PUBLIC VIDEOS', maxUploadsPerDay: 20 } });
});
after(() => server.close());

function approvedStory() {
  const dir = path.join(DATA, 'media', 'stories', 'pub'); mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'render.mp4'), Buffer.alloc(2048, 1));
  return mod.docs.put('story', { status: 'approved', title: 'Mock publish', slot: new Date(Date.now() + 2 * 864e5).toISOString(), renders: [{ version: 1, file: '/media/stories/pub/render.mp4' }], qc: [{ verdict: 'PASS', score: 95, renderVersion: 1, checks: [] }], approval: { by: 'test', at: new Date().toISOString(), renderVersion: 1 }, package: { title: 'Mock publish title', description: 'd', hashtags: [{ tag: 'luxury', relevant: true }], thumbnails: [], thumbnail: null } });
}
async function publishOnce(id: string) {
  const j = mod.jobs.enqueue(id, 'publish') || mod.jobs.list({ storyId: id }).find((x: any) => x.kind === 'publish');
  const { DatabaseSync } = require('node:sqlite');
  new DatabaseSync(path.join(DATA, 'vault.db')).prepare('UPDATE jobs SET not_before=NULL WHERE id=?').run(j.id); // skip retry backoff in tests
  const c = mod.jobs.claim('t', ['publish'], 'local');
  await mod.runJob(c, 't');
  return mod.jobs.get(c.id);
}

test('live upload of a future-slot public video is "scheduled on YouTube", not published', async () => {
  mode = 'ok'; completed = false; calls.length = 0;
  const st = approvedStory();
  const job = await publishOnce(st.id);
  const s = mod.docs.get('story', st.id);
  assert.equal(job.status, 'done');
  assert.equal(s.publication.status, 'scheduled_youtube');
  assert.equal(s.status, 'uploaded');
  assert.equal(s.publication.videoId, 'vid123');
  assert.equal((server as any).lastMeta.status.privacyStatus, 'private', 'held private until publishAt');
  assert.ok((server as any).lastMeta.status.publishAt);
  assert.equal(mod.phase(s), 'Scheduled on YouTube');
});

test('a lost upload response is resumed from the saved session — no duplicate upload', async () => {
  mode = 'lost-response'; completed = false; calls.length = 0;
  const st = approvedStory();
  const first = await publishOnce(st.id);
  assert.equal(first.status, 'queued', 'network loss is transient and retried');
  assert.equal(mod.docs.get('story', st.id).publication.status, 'uploading');
  mode = 'ok';
  await publishOnce(st.id);
  const s = mod.docs.get('story', st.id);
  assert.equal(s.publication.videoId, 'vid123');
  assert.equal(s.publication.resumed, true);
  assert.equal(calls.filter(c => c === 'POST /upload/youtube/v3/videos').length, 1, 'upload session created once');
  assert.equal(calls.filter(c => c === 'PUT /session/1').length, 3, 'one lost PUT, one probe, done');
});

test('revoked credentials are classified as auth, not retried, and flag reconnection', async () => {
  mode = 'invalid-grant'; completed = false;
  const yt = await import('../src/server/youtube');
  yt.__resetToken();
  const st = approvedStory();
  const job = await publishOnce(st.id);
  assert.equal(job.status, 'failed'); assert.equal(job.error_class, 'auth'); assert.equal(job.attempts, 1);
  assert.equal(yt.youtubeStatus().needsReauth, true);
  const s = mod.docs.get('story', st.id);
  assert.equal(s.status, 'blocked'); assert.match(s.blockedReason, /auth/);
  assert.notEqual(s.publication?.status, 'published_public');
});

test('daily upload cap stops further live uploads without retrying', async () => {
  mode = 'ok'; completed = false;
  const yt = await import('../src/server/youtube'); yt.__resetToken(); process.env.YOUTUBE_REFRESH_TOKEN = '1//refresh';
  const { kv } = await import('../src/server/db'); kv.set('youtube_reauth', { needed: false, reason: '' });
  mod.updateSettings({ publishing: { maxUploadsPerDay: 2 } });
  const st = approvedStory(); // two uploads already happened in this file
  const posts = calls.filter(c => c === 'POST /upload/youtube/v3/videos').length;
  const job = await publishOnce(st.id);
  assert.equal(job.status, 'failed'); assert.equal(job.attempts, 1);
  assert.match(job.error, /Daily upload cap/);
  assert.equal(calls.filter(c => c === 'POST /upload/youtube/v3/videos').length, posts, 'no upload attempted');
  assert.equal(mod.docs.get('story', st.id).status, 'blocked');
});

test('an approval for an older render is refused at publish time (no publication, nothing sent)', async () => {
  const st = approvedStory();
  mod.docs.put('story', { id: st.id, renders: [{ version: 2, file: '/media/stories/pub/render.mp4' }], qc: [{ verdict: 'PASS', score: 95, renderVersion: 2, checks: [] }] }); // approved v1, video is now v2
  const j = await publishOnce(st.id);
  assert.notEqual(j.status, 'done');
  assert.match(String(j.error), /not approved for its current render/);
  assert.equal(mod.docs.get('story', st.id).publication ?? null, null);
});
