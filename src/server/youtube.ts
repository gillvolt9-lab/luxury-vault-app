// YouTube OAuth (installed-app loopback flow), resumable upload, reconciliation, stats.
// Nothing here fabricates success: every result comes from the YouTube API response.
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { getSecret, setSecret } from './secrets';
import { kv, JobError } from './db';

// Endpoints are overridable only so tests can exercise the real code against a local mock.
const OAUTH = process.env.LV_GOOGLE_OAUTH_BASE || 'https://oauth2.googleapis.com';
const API = process.env.LV_YOUTUBE_API_BASE || 'https://www.googleapis.com';
const ANALYTICS = process.env.LV_YOUTUBE_ANALYTICS_BASE || 'https://youtubeanalytics.googleapis.com';

const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'];

export function youtubeStatus() {
  const channel = kv.get('youtube_channel', {} as any);
  const reauth = kv.get('youtube_reauth', { needed: false, reason: '' } as any);
  return { clientConfigured: !!(getSecret('YOUTUBE_CLIENT_ID') && getSecret('YOUTUBE_CLIENT_SECRET')), connected: !!getSecret('YOUTUBE_REFRESH_TOKEN'), needsReauth: !!reauth.needed, reauthReason: reauth.reason || null, channel: channel.id ? channel : null };
}

export function authUrl(redirectUri: string, state: string) {
  const id = getSecret('YOUTUBE_CLIENT_ID');
  if (!id) throw new Error('Add a Google OAuth client ID and secret (Desktop app type) in Settings first');
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: id, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state })}`;
}

export async function exchangeCode(code: string, redirectUri: string) {
  const r = await fetch(`${OAUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: getSecret('YOUTUBE_CLIENT_ID')!, client_secret: getSecret('YOUTUBE_CLIENT_SECRET')!, redirect_uri: redirectUri, grant_type: 'authorization_code' }) });
  const d = await r.json();
  if (!r.ok || !d.refresh_token) throw new Error(d.error_description || 'Google did not return a refresh token');
  setSecret('YOUTUBE_REFRESH_TOKEN', d.refresh_token);
  kv.set('youtube_reauth', { needed: false, reason: '' });
  token = { value: d.access_token, exp: Date.now() + (d.expires_in - 60) * 1000 };
  const ch = await api(`${API}/youtube/v3/channels?part=snippet,statistics&mine=true`);
  const c = ch.items?.[0];
  if (c) kv.set('youtube_channel', { id: c.id, title: c.snippet.title, thumbnail: c.snippet.thumbnails?.default?.url, subscribers: +c.statistics.subscriberCount });
}

export function disconnect() { setSecret('YOUTUBE_REFRESH_TOKEN', null); kv.set('youtube_channel', {}); token = null; }

let token: { value: string; exp: number } | null = null;
export function __resetToken() { token = null; } // tests only
async function accessToken() {
  if (token && token.exp > Date.now()) return token.value;
  const refresh = getSecret('YOUTUBE_REFRESH_TOKEN');
  if (!refresh) throw new JobError('YouTube is not connected', 'auth');
  const r = await fetch(`${OAUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: getSecret('YOUTUBE_CLIENT_ID') || '', client_secret: getSecret('YOUTUBE_CLIENT_SECRET') || '', refresh_token: refresh, grant_type: 'refresh_token' }) });
  const d = await r.json();
  if (!r.ok) {
    // invalid_grant = revoked/expired refresh token: permanent until the owner reconnects.
    if (d.error === 'invalid_grant' || r.status === 400 || r.status === 401) {
      kv.set('youtube_reauth', { needed: true, reason: d.error_description || d.error || `HTTP ${r.status}` });
      throw new JobError(`YouTube authorization expired (${d.error}) — reconnect the channel`, 'auth');
    }
    throw new JobError(`Token refresh failed (${r.status})`, 'transient');
  }
  token = { value: d.access_token, exp: Date.now() + (d.expires_in - 60) * 1000 };
  return token.value;
}

async function api(url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${await accessToken()}` } });
  const text = await r.text();
  if (!r.ok) throw apiError(r.status, text);
  return text ? JSON.parse(text) : {};
}

function apiError(status: number, text: string) {
  const msg = `YouTube API ${status}: ${text.slice(0, 300)}`;
  if (status === 401) return new JobError(msg, 'auth');
  if (status === 403 && /quota/i.test(text)) return new JobError(`${msg} (daily quota exhausted)`, 'permanent');
  if (status === 403 || status === 400 || status === 404) return new JobError(msg, 'permanent');
  return new JobError(msg, 'transient');
}

/** Start a resumable upload session; the returned URI is persisted so a retry resumes instead of re-uploading. */
export async function startUpload(size: number, meta: { title: string; description: string; tags: string[]; publishAt?: string | null; privacy: 'private' | 'unlisted' | 'public'; categoryId?: string; madeForKids?: boolean; containsSyntheticMedia?: boolean; defaultLanguage?: string }) {
  // Public videos with a future slot upload private and YouTube publishes them at publishAt.
  const scheduled = meta.privacy === 'public' && !!meta.publishAt && Date.parse(meta.publishAt) > Date.now() + 15 * 60_000;
  const privacyStatus = scheduled ? 'private' : meta.privacy;
  const body = { snippet: { title: meta.title.slice(0, 100), description: meta.description.slice(0, 5000), tags: meta.tags, categoryId: meta.categoryId || '22', ...(meta.defaultLanguage ? { defaultLanguage: meta.defaultLanguage, defaultAudioLanguage: meta.defaultLanguage } : {}) }, status: { privacyStatus, ...(scheduled ? { publishAt: new Date(meta.publishAt!).toISOString() } : {}), selfDeclaredMadeForKids: !!meta.madeForKids, containsSyntheticMedia: !!meta.containsSyntheticMedia } };
  const init = await fetch(`${API}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, { method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': 'video/mp4' }, body: JSON.stringify(body) });
  if (!init.ok) throw apiError(init.status, `upload init: ${(await init.text()).slice(0, 300)}`);
  const location = init.headers.get('location');
  if (!location) throw new JobError('Upload init returned no session URI', 'transient');
  return { location, requestedPrivacy: privacyStatus, scheduledFor: scheduled ? new Date(meta.publishAt!).toISOString() : null };
}

// Chunked resumable upload. One whole-file PUT failed on long-form files: Node's HTTP client gives up when no response
// arrives within 300 s, a 180 MB upload takes about that long, and the retry could not resume — YouTube was left with
// a partial file "processing" forever at 0:00. Chunks must be multiples of 256 KiB (YouTube's rule) except the last.
const CHUNK = Number(process.env.LV_UPLOAD_CHUNK) || 8 * 1024 * 1024;
const CHUNK_TIMEOUT_MS = 180_000, MAX_DROPS = 6;
const asResult = (d: any, resumed: boolean) => ({ videoId: d.id as string, privacyStatus: d.status?.privacyStatus, publishAt: d.status?.publishAt || null, resumed });
const nextByte = (r: Response) => { const m = /bytes=0-(\d+)/.exec(r.headers.get('range') || ''); return m ? +m[1] + 1 : 0; };

/** Where a session stands: finished (the video), or the next byte YouTube needs. */
async function sessionState(location: string, size: number): Promise<{ done?: any; offset: number }> {
  const r = await fetch(location, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}`, 'Content-Length': '0' }, signal: AbortSignal.timeout(60_000) });
  if (r.status === 200 || r.status === 201) return { done: await r.json(), offset: size };
  if (r.status === 404 || r.status === 410) throw new JobError('Upload session expired; a new session will be started', 'transient');
  if (r.status === 308) return { offset: nextByte(r) };
  throw apiError(r.status, `upload status: ${(await r.text()).slice(0, 300)}`);
}

/** Upload (or finish) the file for a session, chunk by chunk. After a dropped connection it asks YouTube how many bytes
 *  arrived and continues from there in the same session — never a second video. The file is never read whole. */
export async function finishUpload(location: string, file: string, onProgress?: (fraction: number) => void) {
  const size = statSync(file).size;
  let st = await sessionState(location, size);
  if (st.done) return asResult(st.done, true);
  const resumed = st.offset > 0;
  let offset = st.offset, drops = 0;
  const fd = openSync(file, 'r');
  try {
    for (;;) {
      const end = Math.min(size, offset + CHUNK) - 1;
      const buf = Buffer.alloc(end - offset + 1);
      readSync(fd, buf, 0, buf.length, offset);
      let r: Response | null = null;
      try { r = await fetch(location, { method: 'PUT', headers: { 'Content-Length': String(buf.length), 'Content-Range': `bytes ${offset}-${end}/${size}` }, body: buf, signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS) }); }
      catch { r = null; } // dropped connection or timeout: handled below
      if (r && (r.status === 200 || r.status === 201)) return asResult(await r.json(), resumed);
      if (r && r.status === 308) { offset = nextByte(r); drops = 0; onProgress?.(offset / size); continue; }
      if (r && r.status < 500) throw apiError(r.status, `upload: ${(await r.text()).slice(0, 300)}`);
      if (++drops > MAX_DROPS) throw new JobError(`Upload kept dropping (${drops}× at byte ${offset} of ${size}); it resumes from YouTube's saved position on the next attempt`, 'transient');
      await new Promise(res => setTimeout(res, Math.min(30_000, 1000 * 2 ** drops)));
      st = await sessionState(location, size);
      if (st.done) return asResult(st.done, true);
      offset = st.offset;
    }
  } finally { closeSync(fd); }
}

export async function setThumbnail(videoId: string, jpg: string) {
  const r = await fetch(`${API}/upload/youtube/v3/thumbnails/set?videoId=${videoId}`, { method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'image/jpeg' }, body: readFileSync(jpg) });
  return r.ok ? null : `Thumbnail not set (${r.status}) — custom thumbnails need a verified channel`;
}

/** Reconcile: confirm a video exists and read its real status + statistics. */
export async function videos(ids: string[]) {
  if (!ids.length) return [];
  const d = await api(`${API}/youtube/v3/videos?part=status,statistics,snippet,contentDetails,processingDetails&id=${ids.join(',')}`);
  return (d.items || []).map((v: any) => ({ id: v.id, title: v.snippet.title, publishedAt: v.snippet.publishedAt, privacyStatus: v.status.privacyStatus, uploadStatus: v.status.uploadStatus, processingStatus: v.processingDetails?.processingStatus || null, problem: v.status.failureReason || v.status.rejectionReason || v.processingDetails?.processingFailureReason || null, publishAt: v.status.publishAt || null, views: +(v.statistics.viewCount || 0), likes: +(v.statistics.likeCount || 0), comments: +(v.statistics.commentCount || 0), thumbnail: v.snippet.thumbnails?.high?.url, durationSec: isoDuration(v.contentDetails?.duration) }));
}

/** Per-video retention & subscriber conversion via YouTube Analytics API. */
export async function analytics(ids: string[], since: string) {
  if (!ids.length) return [];
  const q = new URLSearchParams({ ids: 'channel==MINE', startDate: since.slice(0, 10), endDate: new Date().toISOString().slice(0, 10), metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost', dimensions: 'video', filters: `video==${ids.join(',')}` });
  const d = await api(`${ANALYTICS}/v2/reports?${q}`);
  return (d.rows || []).map((r: any[]) => ({ id: r[0], analyticsViews: r[1], watchMinutes: r[2], avgViewDuration: r[3], avgViewPercentage: r[4], subscribersGained: r[5], subscribersLost: r[6] }));
}

/** Channel-level YouTube Analytics report (owner data, yt-analytics.readonly). Returns column headers + rows exactly as the API sends them. */
export async function channelReport(opts: { startDate: string; endDate: string; metrics: string; dimensions?: string; filters?: string; sort?: string; maxResults?: number }) {
  const q = new URLSearchParams({ ids: 'channel==MINE', startDate: opts.startDate, endDate: opts.endDate, metrics: opts.metrics, ...(opts.dimensions ? { dimensions: opts.dimensions } : {}), ...(opts.filters ? { filters: opts.filters } : {}), ...(opts.sort ? { sort: opts.sort } : {}), ...(opts.maxResults ? { maxResults: String(opts.maxResults) } : {}) });
  const d = await api(`${ANALYTICS}/v2/reports?${q}`);
  return { columns: (d.columnHeaders || []).map((c: any) => c.name as string), rows: (d.rows || []) as any[][] };
}

/** Every video on the channel (uploads playlist, paginated) with public statistics from the Data API. */
export async function channelVideos(max = 200) {
  const ch = await api(`${API}/youtube/v3/channels?part=contentDetails,statistics&mine=true`);
  const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return { channel: ch.items?.[0]?.statistics || null, videos: [] };
  const ids: string[] = [];
  let page = '';
  do {
    const p = await api(`${API}/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}${page ? `&pageToken=${page}` : ''}`);
    ids.push(...(p.items || []).map((i: any) => i.contentDetails.videoId));
    page = p.nextPageToken || '';
  } while (page && ids.length < max);
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 50) out.push(...await videos(ids.slice(i, i + 50)));
  return { channel: ch.items?.[0]?.statistics || null, videos: out };
}

/** ISO-8601 duration (PT1M5S) → seconds. */
export function isoDuration(d?: string) { const m = d?.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/); return m ? (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0)) : null; }
