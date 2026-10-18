// Human review: per-video approvals bound to the exact render they cover, approvals sent from GitHub while the cloud
// owns the vault, and one consolidated daily digest instead of an email per video.
import { docs, events, kv, Doc } from './db';
import { getSettings } from './settings';
import { notifyEvent } from './notify';
import { storageConfig, presign } from './objstore';

/** Approve one video for the render it currently has. Refuses anything else — never approves more than `id`. */
export function approveStory(id: string, renderVersion: number, by: string, via?: string): Doc {
  const st = docs.get('story', id);
  if (!st) throw Object.assign(new Error(`Story ${id} not found`), { status: 404 });
  if (st.status !== 'awaiting_approval') throw Object.assign(new Error(`${id} is not awaiting approval (status ${st.status})`), { status: 400 });
  const r = st.renders?.[0], qc = st.qc?.[0];
  if (!r || r.version !== renderVersion) throw Object.assign(new Error(`${id}: approval is for render v${renderVersion} but the current render is v${r?.version ?? 'none'} — review the new version`), { status: 400 });
  if (!qc?.verdict?.startsWith('PASS') || qc.renderVersion !== r.version) throw Object.assign(new Error(`${id}: no passing QC report for render v${r.version}`), { status: 400 });
  const approval = { by, at: new Date().toISOString(), renderVersion: r.version, qcVerdict: qc.verdict, qcScore: qc.score, ...(via ? { via } : {}) };
  events.log('success', 'review', `Approved render v${r.version} by ${by}${via ? ` (${via})` : ''}`, id);
  return docs.put('story', { id, status: 'approved', approval });
}

/** An approval covers one render version only; if the video changed since, it goes back to review. */
export function approvalIsCurrent(st: Doc) {
  return st.approval?.renderVersion != null && st.approval.renderVersion === st.renders?.[0]?.version;
}

/** Cloud runs: apply approvals given as "id@renderVersion" (comma/space separated) from an authenticated GitHub
 *  dispatch. Each entry is checked on its own; a stale or invalid entry is rejected and reported, never guessed. */
export function applyRemoteApprovals(spec = process.env.LV_APPROVALS || '', by = process.env.LV_APPROVED_BY || 'github', via = process.env.LV_APPROVAL_RUN ? `GitHub run ${process.env.LV_APPROVAL_RUN}` : 'GitHub') {
  const results: { entry: string; ok: boolean; error?: string }[] = [];
  for (const entry of spec.split(/[\s,]+/).filter(Boolean)) {
    const m = /^([A-Za-z0-9_-]+)@(\d+)$/.exec(entry);
    if (!m) { results.push({ entry, ok: false, error: 'expected id@renderVersion' }); continue; }
    try { approveStory(m[1], Number(m[2]), `github:${by}`, via); results.push({ entry, ok: true }); }
    catch (e: any) { results.push({ entry, ok: false, error: e.message }); }
  }
  const bad = results.filter(r => !r.ok);
  if (results.length) events.log(bad.length ? 'warn' : 'success', 'review', `Remote approvals: ${results.length - bad.length} applied, ${bad.length} rejected${bad.length ? ` — ${bad.map(b => `${b.entry}: ${b.error}`).join('; ')}` : ''}`);
  if (bad.length) notifyEvent('onFailure', 'Approvals rejected', bad.map(b => `${b.entry}: ${b.error}`).join('\n'));
  return results;
}

const localDay = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: getSettings().runner.timezone });
const localHour = (d = new Date()) => Number(d.toLocaleString('en-US', { timeZone: getSettings().runner.timezone, hour: '2-digit', hour12: false }));

/** One consolidated notification per day (from 17:00 local) listing every video awaiting review, each with its own
 *  approval code and 7-day signed links to the private files. Nothing is approved by reading or opening it. */
export function dailyDigest(now = new Date(), force = false) {
  const day = localDay(now);
  if (!force && (localHour(now) < 17 || kv.get(`review_digest_${day}`, null as any))) return null;
  const waiting = docs.list('story').filter(s => s.status === 'awaiting_approval');
  kv.set(`review_digest_${day}`, { at: now.toISOString(), count: waiting.length });
  if (!waiting.length) return { day, count: 0 };
  const cfg = storageConfig();
  const link = (rel?: string) => rel && cfg ? presign(cfg, `media/${String(rel).replace(/^\/media\//, '')}`, 7 * 86400) : null;
  const lines = waiting.map((s, i) => {
    const r = s.renders?.[0], q = s.qc?.[0];
    const warns = (q?.checks || []).filter((c: any) => c.status === 'warn').map((c: any) => c.label);
    const files = [['Video', link(r?.file)], ['Thumbnail', link(s.package?.thumbnail)], ['Captions', link(s.narrations?.[0]?.srt)]].filter(([, u]) => u).map(([n, u]) => `   ${n}: ${u}`);
    return [`${i + 1}. ${s.package?.title || s.title}`, `   Approval code: ${s.id}@${r?.version}   QC ${q?.verdict} ${q?.score}/100${warns.length ? ` — warnings: ${warns.join(', ')}` : ''}`, ...files].join('\n');
  });
  const body = `${waiting.length} video(s) await your review. Each needs its own approval; nothing is published or approved automatically.\n\n${lines.join('\n\n')}\n\nTo approve while the cloud runs the vault: GitHub → Actions → cloud-run → Run workflow → target "production", approve: the codes you accept (e.g. ${waiting[0].id}@${waiting[0].renders?.[0]?.version}). Links expire in 7 days.`;
  notifyEvent('onApproval', `Daily review: ${waiting.length} video(s) awaiting approval`, body);
  return { day, count: waiting.length };
}
