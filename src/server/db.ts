// Durable local persistence on Node's built-in SQLite (WAL mode).
// Documents (stories, assets, publications, ...) are JSON rows; jobs get real
// columns so claiming is a single atomic UPDATE.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, readFileSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const DATA_DIR = path.resolve(process.env.LV_DATA_DIR || path.join(process.cwd(), 'data'));
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
mkdirSync(MEDIA_DIR, { recursive: true });

const DB_FILE = path.join(DATA_DIR, 'vault.db');
const RESTORE_MARKER = path.join(DATA_DIR, 'restore-pending');

// A restore is applied at startup, before the database is opened, so no live
// connection ever sees a half-replaced file. The current DB is kept as a safety copy.
if (existsSync(RESTORE_MARKER)) {
  const src = readFileSync(RESTORE_MARKER, 'utf8').trim();
  if (existsSync(src)) {
    if (existsSync(DB_FILE)) copyFileSync(DB_FILE, path.join(DATA_DIR, 'backups', `pre-restore-${Date.now()}.db`));
    for (const f of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`]) rmSync(f, { force: true });
    copyFileSync(src, DB_FILE);
    console.error(`[db] Restored database from ${src}`);
  }
  rmSync(RESTORE_MARKER, { force: true });
}

/** Schedule a restore for the next start. `file` must be a backup inside DATA_DIR/backups. */
export function scheduleRestore(file: string) {
  const dir = path.join(DATA_DIR, 'backups');
  const abs = path.resolve(dir, path.basename(file));
  if (!existsSync(abs) || !abs.endsWith('.db')) throw new Error('Backup not found');
  writeFileSync(RESTORE_MARKER, abs);
  return abs;
}

mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true });
const sql = new DatabaseSync(DB_FILE);
sql.exec(`
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS docs (
  kind TEXT NOT NULL, id TEXT NOT NULL, story_id TEXT, status TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (kind, id));
CREATE INDEX IF NOT EXISTS docs_story ON docs(kind, story_id);
CREATE INDEX IF NOT EXISTS docs_kind_status ON docs(kind, status);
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
// Migrations (additive only).
const jobCols = (sql.prepare('PRAGMA table_info(jobs)').all() as any[]).map(c => c.name);
if (!jobCols.includes('error_class')) sql.exec(`ALTER TABLE jobs ADD COLUMN error_class TEXT`);
if (!jobCols.includes('lease_until')) sql.exec(`ALTER TABLE jobs ADD COLUMN lease_until TEXT`);
// Resource manager: per-job priority (higher first) and a 'paused' state that still counts as live (no duplicate stage).
if (!jobCols.includes('priority')) sql.exec(`ALTER TABLE jobs ADD COLUMN priority INTEGER NOT NULL DEFAULT 0`);
{
  const idx = (sql.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND name='jobs_live'`).get() as any)?.sql || '';
  if (!idx.includes("'paused'")) sql.exec(`DROP INDEX IF EXISTS jobs_live; CREATE UNIQUE INDEX jobs_live ON jobs(story_id, kind) WHERE status IN ('queued','running','paused');`);
}

/** Strip credentials from anything that is persisted or logged. */
export function redact(s: string) {
  return String(s)
    .replace(/\b(key|token|secret|client_secret|access_token|refresh_token|code|password)=([^&\s"']+)/gi, '$1=[redacted]')
    .replace(/("(?:access_token|refresh_token|client_secret|id_token)"\s*:\s*")[^"]+"/gi, '$1[redacted]"')
    .replace(/Bearer\s+[\w\-.~+/]+=*/g, 'Bearer [redacted]')
    .replace(/\bnvapi-[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/\b(sk-ant-[A-Za-z0-9_-]{12,}|sk-or-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9]{12,}|csk-[A-Za-z0-9]{12,})/g, '[redacted]')
    .replace(/\bya29\.[\w\-]+/g, '[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, '[redacted]')
    .replace(/\bAIza[\w-]{30,}/g, '[redacted]');
}

/** Error classes drive retry policy: only transient errors are retried. */
export type ErrorClass = 'transient' | 'permanent' | 'auth' | 'rights' | 'quality';
export class JobError extends Error {
  /** retryAt: the earliest moment a retry can succeed (e.g. when a provider's rate-limit cooldown ends). */
  constructor(message: string, public errorClass: ErrorClass, public retryAt?: string) { super(message); }
}
export function classify(e: any): ErrorClass {
  if (e instanceof JobError) return e.errorClass;
  const m = String(e?.message || e);
  if (/invalid_grant|unauthori[sz]ed|\b401\b|not connected|reconnect|insufficient.*scope/i.test(m)) return 'auth';
  if (/rights|licen[sc]e/i.test(m)) return 'rights';
  if (/ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|timed out|\b(429|500|502|503|504)\b|unreachable|socket/i.test(m)) return 'transient';
  if (/not approved|No verified claims|No script|needs script|not configured|Nothing to publish|budget reached|no longer exists|invalid json|incomplete/i.test(m)) return 'permanent';
  return 'transient';
}

const now = () => new Date().toISOString();
export const uid = () => randomUUID().slice(0, 8);

export type Doc = { id: string; storyId?: any; status?: any; createdAt: string; updatedAt: string; [k: string]: any };

function row2doc(r: any): Doc {
  return { ...JSON.parse(r.data), id: r.id, storyId: r.story_id ?? undefined, status: r.status ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at };
}

export const docs = {
  /** Archived stories are skipped unless asked for: they are most of the table (64 MB on a long-running vault) and
   *  loading them on every runner tick froze the service under disk load. The status filter uses docs_kind_status. */
  list(kind: string, storyId?: string, opts: { archived?: boolean } = {}): Doc[] {
    const live = kind === 'story' && !opts.archived ? " AND (status IS NULL OR status < 'archived' OR status > 'archived')" : '';
    const rows = storyId
      ? sql.prepare(`SELECT * FROM docs WHERE kind=? AND story_id=?${live} ORDER BY created_at DESC`).all(kind, storyId)
      : sql.prepare(`SELECT * FROM docs WHERE kind=?${live} ORDER BY created_at DESC`).all(kind);
    return rows.map(row2doc);
  },
  /** Every title of a kind (archived included) without parsing documents — for duplicate checks. */
  titles(kind: string): string[] {
    return (sql.prepare("SELECT json_extract(data, '$.title') AS t FROM docs WHERE kind=?").all(kind) as any[]).map(r => r.t).filter(Boolean);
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
  id: string; story_id: string; kind: string; status: 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'; priority?: number;
  attempts: number; max_attempts: number; progress: number; worker: string | null; target: string;
  error: string | null; error_class: ErrorClass | null; lease_until: string | null; detail: string | null; not_before: string | null; created_at: string;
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
  enqueue(storyId: string, kind: string, opts: { target?: string; maxAttempts?: number; priority?: number } = {}): Job | null {
    const id = uid();
    const r = sql.prepare(`INSERT OR IGNORE INTO jobs(id,story_id,kind,target,max_attempts,created_at,priority) VALUES(?,?,?,?,?,?,?)`)
      .run(id, storyId, kind, opts.target || 'any', opts.maxAttempts ?? 3, now(), Math.round(opts.priority ?? 0));
    return r.changes ? this.get(id)! : null;
  },
  /** Atomically claim the oldest eligible job for a worker. */
  claim(worker: string, kinds: string[], target: 'local' | 'cloud', focusShort?: string | null): Job | null {
    if (!kinds.length) return null;
    const ph = kinds.map(() => '?').join(',');
    const lease = new Date(Date.now() + 5 * 60_000).toISOString();
    const r = sql.prepare(`UPDATE jobs SET status='running', worker=?, attempts=attempts+1, started_at=?, heartbeat_at=?, lease_until=?, error=NULL, error_class=NULL, progress=0
      WHERE id=(SELECT id FROM jobs WHERE status='queued' AND kind IN (${ph}) AND target IN ('any', ?)
        AND (not_before IS NULL OR not_before<=?)
        AND (? IS NULL OR story_id=? OR story_id='_system' OR story_id IN (SELECT id FROM docs WHERE kind='story' AND json_extract(data,'$.format')='longform'))
        ORDER BY priority DESC, created_at LIMIT 1) RETURNING *`)
      .get(worker, now(), now(), lease, ...kinds, target, now(), focusShort ?? null, focusShort ?? null);
    return (r as Job) || null;
  },
  /** Pause/resume affect queued jobs only (a running job is cancelled, never frozen mid-render). */
  pause(id: string) { return sql.prepare(`UPDATE jobs SET status='paused' WHERE id=? AND status='queued'`).run(id).changes > 0; },
  resume(id: string) { return sql.prepare(`UPDATE jobs SET status='queued' WHERE id=? AND status='paused'`).run(id).changes > 0; },
  setPriority(id: string, priority: number) { return sql.prepare(`UPDATE jobs SET priority=? WHERE id=? AND status IN ('queued','paused')`).run(Math.max(-10, Math.min(10, Math.round(priority))), id).changes > 0; },
  /** Progress also renews the lease. Returns false if the caller no longer owns the job. */
  progress(id: string, progress: number, detail?: string, worker?: string) {
    const lease = new Date(Date.now() + 5 * 60_000).toISOString();
    return sql.prepare(`UPDATE jobs SET progress=?, detail=COALESCE(?,detail), heartbeat_at=?, lease_until=? WHERE id=? AND status='running' AND (? IS NULL OR worker=?)`)
      .run(Math.round(progress), detail ?? null, now(), lease, id, worker ?? null, worker ?? null).changes > 0;
  },
  finish(id: string, worker: string) {
    return sql.prepare(`UPDATE jobs SET status='done', progress=100, finished_at=?, lease_until=NULL WHERE id=? AND status='running' AND worker=?`).run(now(), id, worker).changes > 0;
  },
  /** After a restart, jobs this worker held cannot still be running: requeue them. */
  requeueWorker(worker: string) {
    return sql.prepare(`UPDATE jobs SET status='queued', worker=NULL, lease_until=NULL, error='recovered after restart' WHERE status='running' AND worker=?`).run(worker).changes as number;
  },
  /** Fail; only transient errors are requeued (exponential backoff) while attempts remain. */
  fail(id: string, error: string, errorClass: ErrorClass = 'transient', worker?: string, retryAt?: string) {
    const j = this.get(id); if (!j || j.status !== 'running' || (worker && j.worker !== worker)) return null;
    const msg = redact(error).slice(0, 2000);
    // Waiting out a known cooldown is not a failed attempt: requeue for that moment and give the attempt back.
    // ponytail: unbounded in count, but every wait is a real cooldown (≥60 s) with no calls made; visible in the queue.
    if (errorClass === 'transient' && retryAt && Date.parse(retryAt) > Date.now()) {
      sql.prepare(`UPDATE jobs SET status='queued', worker=NULL, error=?, error_class=?, not_before=?, lease_until=NULL, attempts=MAX(0, attempts-1) WHERE id=?`).run(msg, errorClass, retryAt, id);
      return 'requeued';
    }
    if (errorClass === 'transient' && j.attempts < j.max_attempts) {
      const backoff = new Date(Date.now() + 30_000 * 2 ** (j.attempts - 1)).toISOString();
      sql.prepare(`UPDATE jobs SET status='queued', worker=NULL, error=?, error_class=?, not_before=?, lease_until=NULL WHERE id=?`).run(msg, errorClass, backoff, id);
      return 'requeued';
    }
    sql.prepare(`UPDATE jobs SET status='failed', error=?, error_class=?, finished_at=?, lease_until=NULL WHERE id=?`).run(msg, errorClass, now(), id);
    return 'failed';
  },
  retry(id: string) {
    // a failed job becomes live again only if no other live job exists for that stage
    try { return sql.prepare(`UPDATE jobs SET status='queued', attempts=0, error=NULL, not_before=NULL, worker=NULL, finished_at=NULL WHERE id=? AND status IN ('failed','cancelled')`).run(id).changes > 0; }
    catch { return false; }
  },
  cancel(id: string) { return sql.prepare(`UPDATE jobs SET status='cancelled', finished_at=? WHERE id=? AND status IN ('queued','running','paused')`).run(now(), id).changes > 0; },
  cancelQueued() { return sql.prepare(`UPDATE jobs SET status='cancelled', finished_at=? WHERE status='queued'`).run(now()).changes as number; },
  /** Requeue running jobs whose worker stopped heartbeating (offline recovery). */
  reapStale(ms: number) {
    const cutoff = new Date(Date.now() - ms).toISOString();
    return sql.prepare(`UPDATE jobs SET status='queued', worker=NULL, lease_until=NULL, error='worker lease expired; requeued' WHERE status='running' AND (lease_until<? OR (lease_until IS NULL AND heartbeat_at<?))`).run(now(), cutoff).changes as number;
  },
};

export const events = {
  log(level: 'info' | 'warn' | 'error' | 'success', scope: string, message: string, storyId?: string, data?: any) {
    message = redact(message);
    sql.prepare('INSERT INTO events(at,level,scope,story_id,message,data) VALUES(?,?,?,?,?,?)')
      .run(now(), level, scope, storyId ?? null, message, data ? redact(JSON.stringify(data)) : null);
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
    if (!r) return fallback;
    const v = JSON.parse(r.value);
    // Objects merge over the fallback (new default fields); arrays and scalars come back as stored.
    return v && typeof v === 'object' && !Array.isArray(v) && fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? { ...fallback as any, ...v } : v;
  },
  set(key: string, value: any) {
    sql.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  },
};

export function backup(dest: string) { sql.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); }
