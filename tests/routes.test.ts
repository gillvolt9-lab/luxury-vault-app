// Compatibility: every 0.4.0 API route, app page and website URL still exists; new editor routes enforce their rules.
import { DATA } from './env';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import net from 'node:net';

const ROOT = path.join(__dirname, '..', '..');
const SERVER = path.join(__dirname, '..', 'server.cjs');
let proc: ChildProcess, base = '';
const freePort = () => new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
const call = async (method: string, p: string, body?: any) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const baseline = readFileSync(path.join(ROOT, 'tests/fixtures/api-routes-0.4.0.txt'), 'utf8').trim().split('\n').map(l => l.split(' ') as [string, string]);
const PAGES = ['', 'runner', 'discover', 'research', 'script', 'footage', 'assets', 'editor', 'voice', 'render', 'qc', 'publishing', 'calendar', 'published', 'analytics', 'workers', 'settings', 'story'];

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [SERVER], { env: { ...process.env, LV_PORT: String(port), LV_NO_LOOPS: '1', LV_DATA_DIR: DATA, LV_UI_DIR: '/nonexistent' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((res, rej) => { proc.stdout!.on('data', d => /LV_READY/.test(String(d)) && res()); proc.on('exit', c => rej(new Error(`server exited ${c}`))); });
});
after(() => proc?.kill());

test('all 50 API routes from 0.4.0 are still declared (same method + path)', () => {
  const src = readFileSync(path.join(ROOT, 'src/server/index.ts'), 'utf8');
  assert.equal(baseline.length, 50);
  const missing = baseline.filter(([m, p]) => !src.includes(`app.${m}('${p}'`));
  assert.deepEqual(missing, []);
});

test('every parameter-free GET route from 0.4.0 still answers (no 404)', async () => {
  const gets = baseline.filter(([m, p]) => m === 'get' && !p.includes(':') && !p.includes('*') && !['/api/youtube/connect', '/api/youtube/callback', '/api/events/export', '/api/backup'].includes(p));
  for (const [, p] of gets) { const r = await call('GET', p); assert.notEqual(r.status, 404, `${p} → 404`); assert.ok(r.status < 500, `${p} → ${r.status}`); }
});

test('all 18 app pages and the 3 website URLs exist', () => {
  for (const p of PAGES) assert.ok(existsSync(path.join(ROOT, 'src/app', p, 'page.tsx')), `page /${p}`);
  if (existsSync(path.join(ROOT, 'out'))) for (const p of PAGES) assert.ok(existsSync(path.join(ROOT, 'out', p ? `${p}.html` : 'index.html')), `exported /${p}`);
  for (const f of ['index.html', 'privacy/index.html', 'terms/index.html']) assert.ok(existsSync(path.join(ROOT, 'site', f)), `site/${f}`);
  const home = readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');
  assert.match(home, /href="\/?privacy\/"/); assert.match(home, /href="\/?terms\/"/);
});

test('editor routes: plan needs inputs, edits are validated, publishing safety settings unchanged by defaults', async () => {
  const st = (await call('POST', '/api/stories', { title: 'Route test idea' })).body;
  const plan = await call('GET', `/api/stories/${st.id}/edit`);
  assert.equal(plan.status, 200); assert.equal(plan.body.ready, false); assert.equal(plan.body.missing, 'script');
  assert.equal((await call('PATCH', `/api/stories/${st.id}/edit`, { shotId: 's0-0', motion: 'push-in' })).status, 400);
  assert.equal((await call('POST', `/api/stories/${st.id}/footage/rescan`, { section: 0 })).status, 400);
  assert.equal((await call('PATCH', `/api/stories/${st.id}`, { musicAssetId: 'does-not-exist' })).status, 400);
  assert.equal((await call('PATCH', `/api/stories/${st.id}`, { hookStyle: 'clickbait' })).status, 400);
  const quota = await call('GET', '/api/youtube/quota');
  assert.equal(quota.status, 200); assert.equal(quota.body.searchLimit, 40);
  const s = (await call('GET', '/api/settings')).body;
  assert.equal(s.runner.state, 'paused'); assert.equal(s.publishing.mode, 'dry_run'); assert.equal(s.publishing.privacy, 'private'); assert.equal(s.publishing.maxUploadsPerDay, 100);
  assert.equal(s.editor.music, 'auto');
  assert.equal((await call('PATCH', '/api/settings', { editor: { musicLufs: 0 } })).status, 400, 'music level validated');
});

test('API response shapes the new screens depend on (providers, decisions, autonomy, acceptance, cloud)', async () => {
  const prov = (await call('GET', '/api/providers')).body;
  assert.equal(prov.providers.length, 11);
  for (const t of ['research', 'script', 'package', 'analysis']) { const r = prov.routes[t]; assert.ok(Array.isArray(r.decisions) && Array.isArray(r.chain) && typeof r.private === 'boolean' && typeof r.routing === 'object', t); }
  assert.equal(typeof prov.allowPaidFallback, 'boolean'); assert.equal(typeof prov.externalKill, 'boolean');
  assert.ok(prov.providers.every((p: any) => 'billing' in p && 'allowPrivate' in p && 'usage' in p && 'free' in p));
  assert.ok(Array.isArray((await call('GET', '/api/providers/decisions')).body));
  assert.equal((await call('POST', '/api/providers/groq/cooldown/clear', {})).status, 200);
  const auto = (await call('GET', '/api/autonomy')).body;
  assert.ok(Array.isArray(auto.items) && typeof auto.blockers === 'number' && typeof auto.enabled === 'boolean');
  assert.ok(Array.isArray((await call('GET', '/api/acceptance')).body));
  const cloud = (await call('GET', '/api/cloud')).body;
  assert.ok(cloud.cost && Array.isArray(cloud.workers) && Array.isArray(cloud.jobs));
  assert.ok(Array.isArray((await call('GET', '/api/audit')).body));
});

test('frontend → backend contract: every API path the UI calls has a registered server route', () => {
  const { readdirSync, statSync } = require('node:fs');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f: string) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : []; });
  const files = [...walk(path.join(ROOT, 'src/app')), ...walk(path.join(ROOT, 'src/components')), ...walk(path.join(ROOT, 'src/lib'))];
  const server = readFileSync(path.join(ROOT, 'src/server/index.ts'), 'utf8');
  const routes = [...server.matchAll(/app\.(get|post|patch|put|delete)\('([^']+)'/g)].map(m => new RegExp('^' + m[2].replace(/:[a-zA-Z]+/g, '[^/]+').replace(/\*/g, '.*') + '$'));
  const called = new Set<string>();
  for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/[`'"](\/api\/[^`'"?\s]*)/g)) called.add(m[1].replace(/\$\{[^}]+\}/g, 'X').replace(/\/$/, ''));
  const missing = [...called].filter(p => !routes.some(r => r.test(p)));
  assert.ok(called.size > 40, `found ${called.size} UI API paths`);
  assert.deepEqual(missing, [], `UI calls paths with no server route: ${missing.join(', ')}`);
});
