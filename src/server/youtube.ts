// YouTube OAuth (installed-app loopback flow), resumable upload, reconciliation, stats.
// Nothing here fabricates success: every result comes from the YouTube API response.
import { readFileSync, statSync } from 'node:fs';
import { getSecret, setSecret } from './secrets';
import { kv } from './db';

const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'];

export function youtubeStatus() {
  const channel = kv.get('youtube_channel', {} as any);
  return { clientConfigured: !!(getSecret('YOUTUBE_CLIENT_ID') && getSecret('YOUTUBE_CLIENT_SECRET')), connected: !!getSecret('YOUTUBE_REFRESH_TOKEN'), channel: channel.id ? channel : null };
}

export function authUrl(redirectUri: string, state: string) {
  const id = getSecret('YOUTUBE_CLIENT_ID');
  if (!id) throw new Error('Add a Google OAuth client ID and secret (Desktop app type) in Settings first');
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: id, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state })}`;
}

export async function exchangeCode(code: string, redirectUri: string) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: getSecret('YOUTUBE_CLIENT_ID')!, client_secret: getSecret('YOUTUBE_CLIENT_SECRET')!, redirect_uri: redirectUri, grant_type: 'authorization_code' }) });
  const d = await r.json();
  if (!r.ok || !d.refresh_token) throw new Error(d.error_description || 'Google did not return a refresh token');
  setSecret('YOUTUBE_REFRESH_TOKEN', d.refresh_token);
  token = { value: d.access_token, exp: Date.now() + (d.expires_in - 60) * 1000 };
  const ch = await api('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true');
  const c = ch.items?.[0];
  if (c) kv.set('youtube_channel', { id: c.id, title: c.snippet.title, thumbnail: c.snippet.thumbnails?.default?.url, subscribers: +c.statistics.subscriberCount });
}

export function disconnect() { setSecret('YOUTUBE_REFRESH_TOKEN', null); kv.set('youtube_channel', {}); token = null; }

let token: { value: string; exp: number } | null = null;
async function accessToken() {
  if (token && token.exp > Date.now()) return token.value;
  const refresh = getSecret('YOUTUBE_REFRESH_TOKEN');
  if (!refresh) throw new Error('YouTube is not connected');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: getSecret('YOUTUBE_CLIENT_ID') || '', client_secret: getSecret('YOUTUBE_CLIENT_SECRET') || '', refresh_token: refresh, grant_type: 'refresh_token' }) });
  const d = await r.json();
  if (!r.ok) throw new Error(`Token refresh failed: ${d.error_description || d.error}`);
  token = { value: d.access_token, exp: Date.now() + (d.expires_in - 60) * 1000 };
  return token.value;
}

async function api(url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${await accessToken()}` } });
  const text = await r.text();
  if (!r.ok) throw new Error(`YouTube API ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** Resumable upload. If publishAt is in the future the video is private and YouTube publishes it at that time. */
export async function upload(file: string, meta: { title: string; description: string; tags: string[]; publishAt?: string }) {
  const size = statSync(file).size;
  const scheduled = meta.publishAt && Date.parse(meta.publishAt) > Date.now() + 15 * 60_000;
  const body = { snippet: { title: meta.title.slice(0, 100), description: meta.description.slice(0, 5000), tags: meta.tags.slice(0, 15), categoryId: '19' }, status: { privacyStatus: scheduled ? 'private' : 'public', ...(scheduled ? { publishAt: new Date(meta.publishAt!).toISOString() } : {}), selfDeclaredMadeForKids: false } };
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', { method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': 'video/mp4' }, body: JSON.stringify(body) });
  if (!init.ok) throw new Error(`Upload init failed ${init.status}: ${(await init.text()).slice(0, 300)}`);
  const location = init.headers.get('location')!;
  const put = await fetch(location, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) }, body: readFileSync(file) });
  const d = await put.json();
  if (!put.ok || !d.id) throw new Error(`Upload failed ${put.status}: ${JSON.stringify(d).slice(0, 300)}`);
  return { videoId: d.id as string, privacyStatus: d.status?.privacyStatus, publishAt: d.status?.publishAt || null };
}

export async function setThumbnail(videoId: string, jpg: string) {
  const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${videoId}`, { method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'image/jpeg' }, body: readFileSync(jpg) });
  return r.ok ? null : `Thumbnail not set (${r.status}) — custom thumbnails need a verified channel`;
}

/** Reconcile: confirm a video exists and read its real status + statistics. */
export async function videos(ids: string[]) {
  if (!ids.length) return [];
  const d = await api(`https://www.googleapis.com/youtube/v3/videos?part=status,statistics,snippet,contentDetails&id=${ids.join(',')}`);
  return (d.items || []).map((v: any) => ({ id: v.id, title: v.snippet.title, publishedAt: v.snippet.publishedAt, privacyStatus: v.status.privacyStatus, uploadStatus: v.status.uploadStatus, publishAt: v.status.publishAt || null, views: +(v.statistics.viewCount || 0), likes: +(v.statistics.likeCount || 0), comments: +(v.statistics.commentCount || 0), thumbnail: v.snippet.thumbnails?.high?.url }));
}

/** Per-video retention & subscriber conversion via YouTube Analytics API. */
export async function analytics(ids: string[], since: string) {
  if (!ids.length) return [];
  const q = new URLSearchParams({ ids: 'channel==MINE', startDate: since.slice(0, 10), endDate: new Date().toISOString().slice(0, 10), metrics: 'views,averageViewDuration,averageViewPercentage,subscribersGained', dimensions: 'video', filters: `video==${ids.join(',')}` });
  const d = await api(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`);
  return (d.rows || []).map((r: any[]) => ({ id: r[0], views: r[1], avgViewDuration: r[2], avgViewPercentage: r[3], subscribersGained: r[4] }));
}
