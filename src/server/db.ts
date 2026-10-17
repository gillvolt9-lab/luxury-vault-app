// Durable local persistence on Node's built-in SQLite (WAL mode).
// Documents (stories, assets, publications, ...) are JSON rows; jobs get real
// columns so claiming is a single atomic UPDATE.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const DATA_DIR = path.resolve(process.env.LV_DATA_DIR || path.join(process.cwd(), 'data'));
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
mkdirSync(MEDIA_DIR, { recursive: true });

const sql = new DatabaseSync(path.join(DATA_DIR, 'vault.db'));
sql.exec(`
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS docs (
  kind TEXT NOT NULL, id TEXT NOT NULL, story_id TEXT, status TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (kind, id));
CREATE INDEX IF NOT EXISTS docs_story ON docs(kind, story_id);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, story_id TEXT NOT NULL, kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3, progress INTEGER NOT NULL DEFAULT 0,
  worker TEXT, target TEXT NOT NULL DEFAULT 'any', error TEXT, detail TEXT,
  not_before TEXT, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
  heartbeat_at TEXT);
-- one live job per story+stage: prevents duplicate processing
CREATE UNIQUE INDEX IF NOT EXISTS jobs_live ON jobs(story_id, kind) WHERE status IN ('queued','running');
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, level TEXT NOT NULL,
  scope TEXT NOT NULL, story_id TEXT, message TEXT NOT NULL, data TEXT);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

const now = () => new Date().toISOString();
export const uid = () => randomUUID().slice(0, 8);

export type Doc = { id: string; storyId?: any; status?: any; createdAt: string; updatedAt: string; [k: string]: any };

function row2doc(r: any): Doc {
  return { ...JSON.parse(r.data), id: r.id, storyId: r.story_id ?? undefined, status: r.status ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at };
}

export const docs = {
  list(kind: string, storyId?: string): Doc[] {
    const rows = storyId
      ? sql.prepare('SELECT * FROM docs WHERE kind=? AND story_id=? ORDER BY created_at DESC').all(kind, storyId)
      : sql.prepare('SELECT * FROM docs WHERE kind=? ORDER BY created_at DESC').all(kind);
    return rows.map(row2doc);
  },
  get(kind: string, id: string): Doc | null {
    const r = sql.prepare('SELECT * FROM docs WHERE kind=? AND id=?').get(kind, id);
    return r ? row2doc(r) : null;
  },
  put(kind: string, doc: Partial<Doc> & Record<string, any>): Doc {
    const id = doc.id || uid();
    const prev = this.get(kind, id);
    const merged = { ...(prev || {}), ...doc, id };
    const { id: _i, storyId, status, createdAt, updatedAt, ...data } = merged as any;
    const created = prev?.createdAt || createdAt || now();
    const updated = now();
    sql.prepare(`INSERT INTO docs(kind,id,story_id,status,created_at,updated_at,data) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(kind,id) DO UPDATE SET story_id=excluded.story_id,status=excluded.status,updated_at=excluded.updated_at,data=excluded.data`)
      .run(kind, id, storyId ?? null, status ?? null, created, updated, JSON.stringify(data));
    return { ...merged, createdAt: created, updatedAt: updated } as Doc;
  },
  remove(kind: string, id: string) {
    sql.prepare('DELETE FROM docs WHERE kind=? AND id=?').run(kind, id);
  },
};

export type Job = {
  id: string; story_id: string; kind: string; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  attempts: number; max_attempts: number; progress: number; worker: string | null; target: string;
  error: string | null; detail: string | null; not_before: string | null; created_at: string;
  started_at: string | null; finished_at: string | null; heartbeat_at: string | null;
};

export const jobs = {
  list(filter: { storyId?: string; status?: string; limit?: number } = {}): Job[] {
    const where: string[] = []; const args: any[] = [];
    if (filter.storyId) { where.push('story_id=?'); args.push(filter.storyId); }
    if (filter.status) { where.push('status=?'); args.push(filter.status); }
    return sql.prepare(`SELECT * FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ${filter.limit ?? 500}`).all(...args) as Job[];
  },
  get(id: string) { return sql.prepare('SELECT * FROM jobs WHERE id=?').get(id) as Job | undefined; },
  /** Enqueue unless a live job for this story+kind exists (idempotent). */
  enqueue(storyId: string, kind: string, opts: { target?: string; maxAttempts?: number } = {}): Job | null {
    const id = uid();
    const r = sql.prepare(`INSERT OR IGNORE INTO jobs(id,story_id,kind,target,max_attempts,created_at) VALUES(?,?,?,?,?,?)`)
      .run(id, storyId, kind, opts.target || 'any', opts.maxAttempts ?? 3, now());
    return r.changes ? this.get(id)! : null;
  },
  /** Atomically claim the oldest eligible job for a worker. */
  claim(worker: string, kinds: string[], target: 'local' | 'cloud'): Job | null {
    if (!kinds.length) return null;
    const ph = kinds.map(() => '?').join(',');
    const r = sql.prepare(`UPDATE jobs SET status='running', worker=?, attempts=attempts+1, started_at=?, heartbeat_at=?, error=NULL, progress=0
      WHERE id=(SELECT id FROM jobs WHERE status='queued' AND kind IN (${ph}) AND target IN ('any', ?)
        AND (not_before IS NULL OR not_before<=?) ORDER BY created_at LIMIT 1) RETURNING *`)
      .get(worker, now(), now(), ...kinds, target, now());
    return (r as Job) || null;
  },
  progress(id: string, progress: number, detail?: string) {
    sql.prepare(`UPDATE jobs SET progress=?, detail=COALESCE(?,detail), heartbeat_at=? WHERE id=? AND status='running'`).run(Math.round(progress), detail ?? null, now(), id);
  },
  finish(id: string, worker: string) {
    return sql.prepare(`UPDATE jobs SET status='done', progress=100, finished_at=? WHERE id=? AND status='running' AND worker=?`).run(now(), id, worker).changes > 0;
  },
  /** Fail; requeue with backoff if attempts remain. */
  fail(id: string, error: string, retryable = true) {
    const j = this.get(id); if (!j || j.status !== 'running') return;
    if (retryable && j.attempts < j.max_attempts) {
      const backoff = new Date(Date.now() + 30_000 * 2 ** (j.attempts - 1)).toISOString();
      sql.prepare(`UPDATE jobs SET status='queued', worker=NULL, error=?, not_before=? WHERE id=?`).run(error, backoff, id);
    } else {
      sql.prepare(`UPDATE jobs SET status='failed', error=?, finished_at=? WHERE id=?`).run(error, now(), id);
    }
  },
  retry(id: string) {
    // a failed job becomes live again only if no other live job exists for that stage
    try { return sql.prepare(`UPDATE jobs SET status='queued', attempts=0, error=NULL, not_before=NULL, worker=NULL, finished_at=NULL WHERE id=? AND status IN ('failed','cancelled')`).run(id).changes > 0; }
    catch { return false; }
  },
  cancel(id: string) { return sql.prepare(`UPDATE jobs SET status='cancelled', finished_at=? WHERE id=? AND status IN ('queued','running')`).run(now(), id).changes > 0; },
  cancelQueued() { return sql.prepare(`UPDATE jobs SET status='cancelled', finished_at=? WHERE status='queued'`).run(now()).changes as number; },
  /** Requeue running jobs whose worker stopped heartbeating (offline recovery). */
  reapStale(ms: number) {
    const cutoff = new Date(Date.now() - ms).toISOString();
    return sql.prepare(`UPDATE jobs SET status='queued', worker=NULL, error='worker heartbeat lost; requeued' WHERE status='running' AND heartbeat_at<?`).run(cutoff).changes as number;
  },
};

export const events = {
  log(level: 'info' | 'warn' | 'error' | 'success', scope: string, message: string, storyId?: string, data?: any) {
    sql.prepare('INSERT INTO events(at,level,scope,story_id,message,data) VALUES(?,?,?,?,?,?)')
      .run(now(), level, scope, storyId ?? null, message, data ? JSON.stringify(data) : null);
    if (level === 'error' || level === 'warn') console.warn(`[${scope}] ${message}`);
  },
  list(opts: { storyId?: string; scope?: string; limit?: number; level?: string } = {}) {
    const where: string[] = []; const args: any[] = [];
    if (opts.storyId) { where.push('story_id=?'); args.push(opts.storyId); }
    if (opts.scope) { where.push('scope=?'); args.push(opts.scope); }
    if (opts.level) { where.push('level=?'); args.push(opts.level); }
    return (sql.prepare(`SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${opts.limit ?? 200}`).all(...args) as any[])
      .map(e => ({ ...e, data: e.data ? JSON.parse(e.data) : null }));
  },
};

export const kv = {
  get<T>(key: string, fallback: T): T {
    const r = sql.prepare('SELECT value FROM kv WHERE key=?').get(key) as any;
    return r ? { ...fallback as any, ...JSON.parse(r.value) } : fallback;
  },
  set(key: string, value: any) {
    sql.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  },
};

export function backup(dest: string) { sql.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); }
