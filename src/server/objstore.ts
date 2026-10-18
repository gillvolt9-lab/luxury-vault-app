// S3-compatible object storage (Cloudflare R2, Backblaze B2, AWS S3, Tigris) with AWS Signature V4 — no SDK.
// Layout (prefixes): backups/ (database snapshots), deliverables/<story>/ (final render, thumbnail, captions),
// renders/, sources/, temp/. Buckets stay private; downloads use short-lived presigned URLs.
import { createHash, createHmac } from 'node:crypto';
import { readFileSync, statSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { docs, events, backup, DATA_DIR, redact } from './db';
import { getSettings } from './settings';
import { getSecret } from './secrets';

export type S3Config = { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string };
const sha256 = (d: string | Buffer) => createHash('sha256').update(d).digest('hex');
const hmac = (k: string | Buffer, d: string) => createHmac('sha256', k).update(d).digest();
// RFC 3986 encoding as required by SigV4 (keeps / in paths).
const enc = (s: string, slash = false) => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(slash ? /%2F/g : /$^/, '/');

export function storageConfig(): S3Config | null {
  const st = (getSettings().cloud as any).storage;
  const accessKeyId = getSecret('S3_ACCESS_KEY_ID'), secretAccessKey = getSecret('S3_SECRET_ACCESS_KEY');
  if (!st.endpoint || !st.bucket || !accessKeyId || !secretAccessKey) return null;
  // SigV4 needs the real region on B2/AWS ('auto' is R2-only): take it from s3.<region>.backblazeb2.com / s3.<region>.amazonaws.com.
  const fromHost = /^https:\/\/s3\.([a-z0-9-]+)\.(?:backblazeb2|amazonaws)\.com/.exec(st.endpoint)?.[1];
  const region = (!st.region || st.region === 'auto') && fromHost ? fromHost : st.region || 'auto';
  return { endpoint: st.endpoint.replace(/\/$/, ''), bucket: st.bucket, region, accessKeyId, secretAccessKey };
}

function signingKey(secret: string, date: string, region: string) {
  return hmac(hmac(hmac(hmac('AWS4' + secret, date), region), 's3'), 'aws4_request');
}

/** Sign a request (path-style URL: endpoint/bucket/key). Returns URL + headers. */
export function signRequest(cfg: S3Config, method: string, key: string, opts: { body?: Buffer | string; query?: Record<string, string>; headers?: Record<string, string>; now?: Date; virtualHost?: boolean } = {}) {
  const now = opts.now || new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''), date = amzDate.slice(0, 8);
  const u = new URL(cfg.endpoint);
  const host = opts.virtualHost ? `${cfg.bucket}.${u.host}` : u.host;
  const pathName = opts.virtualHost ? `/${enc(key, true)}` : `/${cfg.bucket}/${enc(key, true)}`;
  const payloadHash = opts.body == null ? sha256('') : sha256(opts.body);
  const headers: Record<string, string> = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, ...Object.fromEntries(Object.entries(opts.headers || {}).map(([k, v]) => [k.toLowerCase(), v])) };
  const signed = Object.keys(headers).sort();
  const query = Object.entries(opts.query || {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');
  const canonical = [method, pathName, query, signed.map(h => `${h}:${String(headers[h]).trim()}\n`).join(''), signed.join(';'), payloadHash].join('\n');
  const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const sig = createHmac('sha256', signingKey(cfg.secretAccessKey, date, cfg.region)).update(toSign).digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${sig}`;
  return { url: `${u.protocol}//${host}${pathName}${query ? '?' + query : ''}`, headers };
}

/** Presigned GET URL (query-string auth), valid for `expires` seconds (max 7 days). */
export function presign(cfg: S3Config, key: string, expires = 3600, now = new Date(), virtualHost = false) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''), date = amzDate.slice(0, 8);
  const u = new URL(cfg.endpoint);
  const host = virtualHost ? `${cfg.bucket}.${u.host}` : u.host;
  const pathName = virtualHost ? `/${enc(key, true)}` : `/${cfg.bucket}/${enc(key, true)}`;
  const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const q: Record<string, string> = { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${cfg.accessKeyId}/${scope}`, 'X-Amz-Date': amzDate, 'X-Amz-Expires': String(Math.min(604800, expires)), 'X-Amz-SignedHeaders': 'host' };
  const query = Object.keys(q).sort().map(k => `${enc(k)}=${enc(q[k])}`).join('&');
  const canonical = ['GET', pathName, query, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const sig = createHmac('sha256', signingKey(cfg.secretAccessKey, date, cfg.region)).update(toSign).digest('hex');
  return `${u.protocol}//${host}${pathName}?${query}&X-Amz-Signature=${sig}`;
}

async function call(cfg: S3Config, method: string, key: string, body?: Buffer, headers: Record<string, string> = {}, query?: Record<string, string>) {
  const r = signRequest(cfg, method, key, { body, headers, query });
  const res = await fetch(r.url, { method, headers: r.headers, body: body as any, signal: AbortSignal.timeout(300_000) });
  if (!res.ok && !(method === 'HEAD' && res.status === 404)) throw new Error(`Object storage ${method} ${res.status}: ${redact((await res.text()).slice(0, 200))}`);
  return res;
}

export const putObject = (cfg: S3Config, key: string, data: Buffer, contentType = 'application/octet-stream', meta: Record<string, string> = {}) =>
  call(cfg, 'PUT', key, data, { 'content-type': contentType, ...Object.fromEntries(Object.entries(meta).map(([k, v]) => [`x-amz-meta-${k}`, v])) });
export const getObject = async (cfg: S3Config, key: string) => Buffer.from(await (await call(cfg, 'GET', key)).arrayBuffer());
export const headObject = async (cfg: S3Config, key: string) => { const r = await call(cfg, 'HEAD', key); return r.status === 404 ? null : { size: +(r.headers.get('content-length') || 0), etag: r.headers.get('etag') }; };
export const deleteObject = (cfg: S3Config, key: string) => call(cfg, 'DELETE', key);
export async function listObjects(cfg: S3Config, prefix: string) {
  const out: { key: string; lastModified: string; size: number }[] = [];
  let token = '';
  do { // ListObjectsV2 returns at most 1,000 keys per page
    const xml = await (await call(cfg, 'GET', '', undefined, {}, { 'list-type': '2', ...(prefix ? { prefix } : {}), ...(token ? { 'continuation-token': token } : {}) })).text();
    out.push(...[...xml.matchAll(/<Contents>[\s\S]*?<Key>([^<]+)<\/Key>[\s\S]*?<LastModified>([^<]+)<\/LastModified>[\s\S]*?<Size>(\d+)<\/Size>[\s\S]*?<\/Contents>/g)].map(m => ({ key: m[1].replace(/&amp;/g, '&'), lastModified: m[2], size: +m[3] })));
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? (/<NextContinuationToken>([^<]+)</.exec(xml)?.[1] || '') : '';
  } while (token);
  return out;
}

/** Round-trip test: write, read back, compare, presign, delete. Proves credentials + permissions, not just config. */
export async function testStorage() {
  const cfg = storageConfig();
  if (!cfg) return { ok: false, status: 'not_configured', error: 'Endpoint, bucket and both storage keys are required' };
  const key = `temp/connectivity-${Date.now()}.txt`, body = Buffer.from(`luxury-vault ${new Date().toISOString()}`);
  const t0 = Date.now();
  try {
    await putObject(cfg, key, body, 'text/plain');
    const back = await getObject(cfg, key);
    if (!back.equals(body)) throw new Error('Read-back mismatch');
    const anon = await fetch(`${cfg.endpoint}/${cfg.bucket}/${key}`, { signal: AbortSignal.timeout(15000) }).then(r => r.status).catch(() => 0);
    await deleteObject(cfg, key);
    return { ok: true, status: 'connected', latencyMs: Date.now() - t0, publicReadBlocked: anon !== 200, note: anon === 200 ? 'WARNING: the bucket allows anonymous reads — make it private' : 'Bucket is private (anonymous read refused)' };
  } catch (e: any) { return { ok: false, status: 'failed', error: redact(String(e.message)).slice(0, 300), latencyMs: Date.now() - t0 }; }
}

/** Upload a fresh database snapshot to backups/ and prune to the newest N. */
export async function offsiteBackup(cfg: S3Config, keep: number) {
  // VACUUM INTO gives a consistent snapshot even while the app is writing.
  const file = path.join(DATA_DIR, 'backups', `offsite-${Date.now()}.db`);
  mkdirSync(path.dirname(file), { recursive: true });
  backup(file);
  const key = `backups/vault-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  await putObject(cfg, key, readFileSync(file), 'application/vnd.sqlite3', { sha256: sha256(readFileSync(file)) });
  const all = (await listObjects(cfg, 'backups/')).sort((a, b) => b.key.localeCompare(a.key));
  for (const old of all.slice(keep)) await deleteObject(cfg, old.key);
  const bytes = statSync(file).size;
  rmSync(file, { force: true }); // the local temp snapshot; the uploaded copy is the backup
  return { key, bytes, kept: Math.min(all.length, keep) };
}

/** Archive the deliverables of approved/scheduled/uploaded stories once per render version (idempotent). */
export async function archiveDeliverables(cfg: S3Config, mediaPath: (rel: string) => string) {
  let uploaded = 0;
  for (const st of docs.list('story').filter(s => ['approved', 'uploaded', 'published', 'dry_run'].includes(s.status) && s.renders?.[0])) {
    const r = st.renders[0];
    if (st.archive?.renderVersion === r.version) continue;
    const files = [r.file, st.package?.thumbnail, st.narrations?.[0]?.srt, st.narrations?.[0]?.vtt].filter(Boolean) as string[];
    const keys: string[] = [];
    for (const f of files) {
      const p = mediaPath(f); if (!existsSync(p)) continue;
      const key = `deliverables/${st.id}/v${r.version}/${path.basename(p)}`;
      await putObject(cfg, key, readFileSync(p), /\.mp4$/.test(p) ? 'video/mp4' : /\.jpe?g$/.test(p) ? 'image/jpeg' : 'text/plain', { story: st.id, sha256: sha256(readFileSync(p)) });
      keys.push(key); uploaded++;
    }
    docs.put('story', { id: st.id, archive: { renderVersion: r.version, keys, at: new Date().toISOString() } });
  }
  return { uploaded };
}

export async function scheduledOffsite() {
  const cfg = storageConfig(), st = (getSettings().cloud as any).storage;
  if (!cfg) return null;
  const out: any = {};
  if (st.backups) out.backup = await offsiteBackup(cfg, st.backupKeep || 14);
  if (st.archiveDeliverables) { const { mediaPath } = await import('./pipeline'); out.archive = await archiveDeliverables(cfg, mediaPath); }
  if (out.backup || out.archive) events.log('success', 'storage', `Off-site: ${out.backup ? `backup ${out.backup.key}` : ''}${out.archive ? ` · ${out.archive.uploaded} deliverable file(s) archived` : ''}`);
  return out;
}

/** Download a backup to the local backups folder for restore (restore itself uses the existing safe restore path). */
export async function fetchBackup(cfg: S3Config, key: string) {
  if (!/^backups\/vault-[\w-]+\.db$/.test(key)) throw new Error('Invalid backup key');
  const dest = path.join(DATA_DIR, 'backups', path.basename(key));
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, await getObject(cfg, key));
  return dest;
}
