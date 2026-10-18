// Mac ⇄ cloud handoff. Exactly one side owns the vault at a time: the Mac hands a verified snapshot to object storage
// and stops scheduling; scheduled cloud runs (GitHub Actions) then work on it; "take back" downloads the cloud's latest
// state, checks it, and restores it on next launch. The bucket layout is shared with .github/workflows/cloud-run.yml.
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { kv, events, backup, scheduleRestore, docs, jobs, DATA_DIR, MEDIA_DIR } from './db';
import { storageConfig, putObject, getObject, headObject, listObjects, S3Config } from './objstore';
import { LOCAL_WORKER } from './runner';

export const STATE_KEY = 'state/vault.db', OWNER_KEY = 'state/owner.json', RUNNING_KEY = 'state/running.json';
const RUN_FRESH_MS = 75 * 60_000; // longer than one cloud run's budget + setup

const need = (): S3Config => { const c = storageConfig(); if (!c) throw Object.assign(new Error('Object storage is not configured (Cloud → Storage)'), { status: 400 }); return c; };
const readJson = async (cfg: S3Config, key: string) => (await headObject(cfg, key)) ? JSON.parse((await getObject(cfg, key)).toString()) : null;

/** Rejects a file that is not a healthy Luxury Vault database (truncated download, wrong object, corruption). */
export function verifyVault(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const ok = (db.prepare('PRAGMA integrity_check').get() as any)?.integrity_check;
    if (ok !== 'ok') throw new Error(`State failed integrity check: ${ok}`);
    const stories = (db.prepare(`SELECT COUNT(*) n FROM docs WHERE kind='story'`).get() as any).n as number;
    return { stories };
  } finally { db.close(); }
}

export async function handoffStatus() {
  const local = kv.get('vault_owner', null as any) || { owner: 'mac' };
  const cfg = storageConfig();
  if (!cfg) return { local, storage: false };
  let remote, running, state;
  // Unreachable or capped storage is a status to show, not an error: the local owner record is still known.
  try { [remote, running, state] = await Promise.all([readJson(cfg, OWNER_KEY), readJson(cfg, RUNNING_KEY), headObject(cfg, STATE_KEY)]); }
  catch (e: any) { return { local, storage: true, remote: null, running: null, state: null, remoteError: `Cloud storage unreachable (${String(e.message).slice(0, 120)}) — e.g. the Backblaze daily download cap; resets at 00:00 GMT` }; }
  const runActive = !!running && Date.now() - Date.parse(running.startedAt) < RUN_FRESH_MS;
  return { local, storage: true, remote, running: runActive ? running : null, state };
}

export async function handOff(to: 'cloud' | 'mac', opts: { acceptance?: boolean } = {}) {
  const cfg = need();
  const dir = path.join(DATA_DIR, 'backups'); mkdirSync(dir, { recursive: true });
  if (to === 'cloud') {
    const rec = { owner: 'cloud', at: new Date().toISOString(), by: LOCAL_WORKER };
    const prev = kv.get('vault_owner', null as any) || { owner: 'mac' }; // read *before* the flip, so a failure can undo it
    // Ownership flips first so this Mac can't claim the acceptance job that is queued for the cloud.
    kv.set('vault_owner', rec);
    let run: any = null;
    try {
      run = opts.acceptance ? (await import('./acceptance')).startAcceptance() : null;
      const file = path.join(dir, `handoff-${Date.now()}.db`);
      backup(file);
      const { stories } = verifyVault(file);
      const data = readFileSync(file);
      await putObject(cfg, STATE_KEY, data, 'application/vnd.sqlite3', { sha256: createHash('sha256').update(data).digest('hex') });
      rmSync(file, { force: true });
      await putObject(cfg, OWNER_KEY, Buffer.from(JSON.stringify(rec)), 'application/json');
      events.log('info', 'cloud', `Vault handed to the cloud (${stories} stories, ${data.length} bytes). This Mac stops scheduling and claiming jobs.`);
      return { owner: 'cloud', stories, bytes: data.length, acceptance: run };
    } catch (e: any) {
      // Not handed off: the Mac keeps the vault, and an acceptance story created for the cloud is closed (not run here).
      if (run) { for (const j of jobs.list({ storyId: run.id })) jobs.cancel(j.id); docs.put('story', { id: run.id, acceptance: { ...run.acceptance, finishedAt: new Date().toISOString(), verdict: 'FAILED', note: `Hand-off failed: ${e.message}` } }); }
      kv.set('vault_owner', prev);
      events.log('error', 'cloud', `Hand-off to the cloud failed — this Mac keeps the vault: ${e.message}`);
      throw e;
    }
  }
  const st: any = await handoffStatus();
  if (st.remoteError) throw Object.assign(new Error(`Can't take back now: ${st.remoteError}. Nothing was changed.`), { status: 503 });
  if (st.running) throw Object.assign(new Error(`A cloud run started at ${st.running.startedAt} is still working — take back after it finishes`), { status: 409 });
  if (!st.state) throw Object.assign(new Error('No cloud state found to take back'), { status: 404 });
  const file = path.join(dir, `cloud-state-${Date.now()}.db`);
  writeFileSync(file, await getObject(cfg, STATE_KEY));
  const { stories } = verifyVault(file);
  const media = await pullMedia(cfg);
  const rec = { owner: 'mac', at: new Date().toISOString(), by: LOCAL_WORKER };
  await putObject(cfg, OWNER_KEY, Buffer.from(JSON.stringify(rec)), 'application/json');
  // The cloud copy still says 'cloud' (it was snapshotted after the flip): record the Mac as owner inside it before restoring.
  const db = new DatabaseSync(file);
  try { db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('vault_owner', JSON.stringify(rec)); } finally { db.close(); }
  scheduleRestore(file);
  kv.set('vault_owner', rec);
  events.log('info', 'cloud', `Vault taken back from the cloud (${stories} stories); applied on next launch. Cloud runs now skip.`);
  return { owner: 'mac', stories, media, note: 'Quit and reopen Luxury Vault to load the cloud state. Your previous database is kept as a pre-restore backup.' };
}

/** Bring the cloud's media home: downloads files missing here; never overwrites a local file (a differing one is reported). */
export async function pullMedia(cfg: S3Config, budgetBytes = Number(process.env.LV_PULL_BUDGET_MB || 600) * 1e6) {
  // Byte budget per call (B2 free download allowance is daily): stops early and reports what is pending; re-run later.
  let downloaded = 0, bytes = 0, pending = 0, pendingBytes = 0; const conflicts: string[] = [];
  for (const o of await listObjects(cfg, 'media/')) {
    const rel = o.key.slice('media/'.length);
    const dest = path.resolve(MEDIA_DIR, rel);
    if (!rel || !dest.startsWith(MEDIA_DIR + path.sep)) continue; // never write outside the media folder
    if (existsSync(dest)) { if (statSync(dest).size !== o.size) conflicts.push(rel); continue; }
    if (bytes + o.size > budgetBytes) { pending++; pendingBytes += o.size; continue; }
    mkdirSync(path.dirname(dest), { recursive: true });
    const data = await getObject(cfg, o.key);
    if (data.length !== o.size) throw new Error(`Incomplete download of ${rel} (${data.length}/${o.size} bytes)`);
    writeFileSync(dest, data); downloaded++; bytes += data.length;
  }
  if (pending) events.log('warn', 'cloud', `Media pull paused at the ${Math.round(budgetBytes / 1e6)} MB budget: ${pending} file(s), ${Math.round(pendingBytes / 1e6)} MB still in the cloud — run the pull again tomorrow`);
  return { downloaded, bytes, conflicts, pending, pendingBytes };
}
