// External data sources. Keyless sources (Google News RSS, Wikipedia/Commons) work
// out of the box; Pexels and YouTube Data API need keys and report "unavailable" otherwise.
import { getSecret } from './secrets';
import { kv } from './db';
import { subjectTokens } from './text';

const YT_API = process.env.LV_YOUTUBE_API_BASE || 'https://www.googleapis.com';

// Wikimedia's UA policy requires a contact URL; generic agents get HTTP 429.
const UA = { 'User-Agent': 'LuxuryVault/0.2 (https://github.com/luxury-vault; local desktop studio)' };
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim();
const tag = (xml: string, t: string) => { const m = xml.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? decode(m[1]) : ''; };

export type NewsItem = { title: string; url: string; source: string; publishedAt: string };

export async function newsSearch(query: string, limit = 15): Promise<NewsItem[]> {
  const res = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`News feed ${res.status}`);
  const xml = await res.text();
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, limit).map(([, it]) => {
    const source = tag(it, 'source');
    let title = tag(it, 'title');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -source.length - 3);
    return { title, url: tag(it, 'link'), source, publishedAt: new Date(tag(it, 'pubDate')).toISOString() };
  });
}

export async function fetchArticleText(url: string): Promise<string> {
  try {
    const res = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(12000) });
    if (!res.ok) return '';
    const html = await res.text();
    return decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<nav[\s\S]*?<\/nav>|<footer[\s\S]*?<\/footer>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').slice(0, 8000);
  } catch { return ''; }
}

export type WikiPage = { title: string; extract: string; url: string; image?: string; imageFile?: string };

/** Full plain-text article (long-form research needs more than the summary paragraph). Capped to keep prompts bounded. */
export async function wikipediaFullText(title: string, maxChars = 12000): Promise<string | null> {
  try {
    const u = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&redirects=1&titles=${encodeURIComponent(title)}`;
    const r = await fetch(u, { headers: { 'User-Agent': 'LuxuryVault/0.8 (research)' }, signal: AbortSignal.timeout(20000) });
    const d: any = await r.json();
    const page: any = Object.values(d?.query?.pages || {})[0];
    const text = String(page?.extract || '').replace(/\n==+ (See also|References|External links|Further reading|Notes)[\s\S]*$/, '').trim();
    return text ? text.slice(0, maxChars) : null;
  } catch { return null; }
}

export async function wikipedia(query: string, limit = 2): Promise<WikiPage[]> {
  const s = await fetch(`https://en.wikipedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=${limit}`, { headers: UA, signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => ({ pages: [] }));
  const out: WikiPage[] = [];
  for (const p of s.pages || []) {
    const sum = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(p.key)}`, { headers: UA, signal: AbortSignal.timeout(10000) }).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!sum?.extract) continue;
    let img = (sum.originalimage?.source as string | undefined)?.split('?')[0];
    if (img && /\.svg/i.test(img)) img = undefined; // logos/diagrams make poor footage
    const imageFile = img ? commonsFileName(img) : undefined;
    out.push({ title: sum.title, extract: sum.extract, url: sum.content_urls?.desktop?.page, image: img, imageFile });
  }
  return out;
}

/** Commons file name from an upload URL: strip query; /thumb/ URLs keep the original name second-to-last. */
export function commonsFileName(url: string) {
  const parts = url.split('?')[0].split('/');
  return decodeURIComponent(url.includes('/thumb/') ? parts[parts.length - 2] : parts[parts.length - 1]);
}

/** Commons license lookup for the rights ledger. */
export async function commonsLicense(file: string) {
  const r = await fetch(`https://commons.wikimedia.org/w/api.php?action=query&titles=File:${encodeURIComponent(file)}&prop=imageinfo&iiprop=extmetadata&format=json&origin=*`, { headers: UA, signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => null);
  const page: any = r && Object.values(r.query?.pages || {})[0];
  const md = page?.imageinfo?.[0]?.extmetadata;
  if (!md) return null;
  const strip = (s?: string) => s?.replace(/<[^>]+>/g, '').trim();
  return { license: strip(md.LicenseShortName?.value) || 'unknown', artist: strip(md.Artist?.value) || 'unknown', url: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file)}` };
}

/** License → rights status for a commercial channel. Attribution licenses are usable with credit;
 *  NonCommercial / NoDerivatives are blocked (monetized channel, cropped/panned edits). */
export function rightsForLicense(license?: string | null): 'cleared' | 'unverified' | 'blocked' {
  const l = (license || '').toLowerCase();
  if (!l || l === 'unknown') return 'unverified';
  if (/\bnc\b|non-?commercial|\bnd\b|no-?deriv/.test(l)) return 'blocked';
  if (/^cc[ -]?by(\b|-sa)|cc0|public domain|^pd|pexels license/.test(l)) return 'cleared';
  return 'unverified'; // fair use, GFDL-only, "copyrighted free use" etc. need a human decision
}

/** Audio is synced to picture, which Creative Commons treats as an adaptation: ShareAlike would force the
 *  whole video under BY-SA, so audio accepts only CC0, public domain and CC BY (attribution). */
export function rightsForAudio(license?: string | null): 'cleared' | 'unverified' | 'blocked' {
  const r = rightsForLicense(license);
  return r === 'cleared' && /\bsa\b|share-?alike/i.test(license || '') ? 'blocked' : r;
}

/** Plain-language obligations recorded on every acquired asset (shown in the rights ledger). */
export function licenseTerms(license?: string | null): string[] {
  const l = (license || '').toLowerCase();
  if (/cc0|public domain|^pd/.test(l)) return ['No attribution legally required (credited anyway)'];
  if (/pexels/.test(l)) return ['Free to use and modify', 'Do not resell the unaltered clip', 'Do not imply endorsement by people or brands shown'];
  const out: string[] = [];
  if (/\bby\b/.test(l)) out.push('Attribution required: credit creator + license in the description');
  if (/\bsa\b|share-?alike/.test(l)) out.push('Share-alike: adaptations of this file must carry the same license');
  if (rightsForLicense(license) !== 'cleared') out.push('Not cleared for use on this channel');
  return out.length ? out : ['Check license before use'];
}

export type CommonsItem = { id: string; file: string; title: string; description: string; thumb: string; downloadUrl: string; width: number; height: number; mime: string; duration?: number; bytes?: number; license: string; author: string; pageUrl: string; credit: string };

/** Search Wikimedia Commons for freely licensed images of a specific subject. */
export async function commonsSearch(query: string, limit = 8, kind: 'bitmap' | 'video' | 'audio' = 'bitmap'): Promise<CommonsItem[]> {
  const q = new URLSearchParams({ action: 'query', generator: 'search', gsrsearch: `${query} filetype:${kind}`, gsrnamespace: '6', gsrlimit: String(limit), prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1920', format: 'json', origin: '*' });
  return commonsItems(await commonsApi(q), kind);
}

const commonsApi = async (q: URLSearchParams) => {
  const r = await fetch(`https://commons.wikimedia.org/w/api.php?${q}`, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Commons ${r.status}`);
  return r.json();
};

function commonsItems(d: any, kind: 'bitmap' | 'video' | 'audio' = 'bitmap'): CommonsItem[] {
  const strip = (x?: string) => (x || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return Object.values(d.query?.pages || {}).map((p: any) => {
    const ii = p.imageinfo?.[0]; if (!ii) return null;
    const md = ii.extmetadata || {};
    const file = p.title.replace(/^File:/, '');
    // Stills: the original (sharp enough to crop a 1080×1920 frame from a landscape photo) unless over 15 MB, then the 1920px rendition.
    // Video/audio always need the original file (the thumb is a JPEG poster).
    return { id: `cm-${p.pageid}`, file, title: file.replace(/\.\w+$/, '').replace(/\((cc[- ]?by[^)]*|filmmusic|no copyright music)\)/gi, '').replace(/[_]+|\s-\s|-/g, ' ').replace(/\s+/g, ' ').trim(), description: strip(md.ImageDescription?.value).slice(0, 300), thumb: (ii.thumburl || ii.url).split('?')[0], downloadUrl: (kind === 'bitmap' && (ii.size > 15e6 || !/jpe?g|png/.test(ii.mime)) ? ii.thumburl || ii.url : ii.url).split('?')[0], width: ii.width, height: ii.height, mime: ii.mime, duration: ii.duration, bytes: ii.size, license: strip(md.LicenseShortName?.value) || 'unknown', author: strip(md.Artist?.value) || 'unknown', pageUrl: ii.descriptionurl, credit: strip(md.Credit?.value) } as CommonsItem;
  }).filter(Boolean) as CommonsItem[];
}

/** The subject's family on Commons: categories of files already matched → their shared parent (e.g. "Imperial Fabergé
 *  eggs") → every sibling category's files. Long-form needs dozens of distinct images; full-text search returns the same
 *  ~30 files for every scene. Each item's text carries its categories, the classification Commons editors made. */
export async function commonsFamily(seedFiles: string[], subject: string, limit = 150): Promise<CommonsItem[]> {
  const cats = async (titles: string[]) => {
    if (!titles.length) return {} as Record<string, string[]>;
    const d = await commonsApi(new URLSearchParams({ action: 'query', titles: titles.slice(0, 50).join('|'), prop: 'categories', clshow: '!hidden', cllimit: '500', format: 'json', origin: '*' }));
    return Object.fromEntries(Object.values(d.query?.pages || {}).map((p: any) => [p.title, (p.categories || []).map((c: any) => c.title)])) as Record<string, string[]>;
  };
  const own = Object.values(await cats(seedFiles.slice(0, 15).map(f => `File:${f}`))).flat();
  const counts = (xs: string[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]).map(([x]) => x);
  const parents = await cats(counts(own).slice(0, 12));
  // The family is a parent shared by at least two of the matched files' categories and named after the subject
  // ("Imperial Fabergé eggs", not the workmaster or museum that also groups them).
  const words = subjectTokens(subject).filter(w => w.length > 3);
  const named = (c: string) => words.filter(w => subjectTokens(c).some(t => t.startsWith(w) || w.startsWith(t))).length;
  const shared = (c: string) => Object.values(parents).filter(ps => ps.includes(c)).length;
  const family = counts(Object.values(parents).flat()).filter(c => named(c) && shared(c) >= 2).sort((a, b) => named(b) - named(a) || shared(b) - shared(a)).slice(0, 2);
  const parentOf = new Map<string, string>();
  for (const f of family) {
    const d = await commonsApi(new URLSearchParams({ action: 'query', list: 'categorymembers', cmtitle: f, cmtype: 'subcat', cmlimit: '60', format: 'json', origin: '*' }));
    for (const m of d.query?.categorymembers || []) if (!parentOf.has(m.title)) parentOf.set(m.title, f);
  }
  const label = (c: string) => c.replace(/^Category:/, '');
  const out = new Map<string, CommonsItem>();
  for (const c of [...new Set([...counts(own).slice(0, 12), ...parentOf.keys()])]) {
    if (out.size >= limit) break;
    const d = await commonsApi(new URLSearchParams({ action: 'query', generator: 'categorymembers', gcmtitle: c, gcmtype: 'file', gcmlimit: '12', prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1920', format: 'json', origin: '*' })).catch(() => null);
    const parent = parentOf.get(c) || '';
    for (const it of commonsItems(d || {})) if (!out.has(it.id) && /^image\/(jpe?g|png)/.test(it.mime || '')) out.set(it.id, { ...it, description: `${it.description} — ${label(c)}${parent ? ` — ${label(parent)}` : ''}`.slice(0, 400) });
  }
  return [...out.values()].slice(0, limit);
}

export async function pexelsVideos(query: string, orientation: 'portrait' | 'landscape', limit = 4) {
  const key = getSecret('PEXELS_API_KEY');
  if (!key) return { available: false as const, items: [] };
  const r = await fetch(`https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=${limit}`, { headers: { Authorization: key }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Pexels ${r.status}`);
  const d = await r.json();
  return {
    available: true as const,
    items: (d.videos || []).map((v: any) => {
      const file = [...v.video_files].filter((f: any) => f.file_type === 'video/mp4').sort((a: any, b: any) => Math.abs(a.height - 1920) - Math.abs(b.height - 1920))[0];
      return { id: `pexels-${v.id}`, preview: [...v.video_files].filter((f: any) => f.file_type === 'video/mp4').sort((a: any, b: any) => a.width - b.width)[0]?.link, title: v.url.split('/').filter(Boolean).pop()?.replace(/-\d+$/, '').replace(/-/g, ' ') || query, thumbnail: v.image, downloadUrl: file?.link, duration: v.duration, pageUrl: v.url, author: v.user?.name, license: 'Pexels License' };
    }).filter((x: any) => x.downloadUrl),
  };
}

// ---- YouTube Data API (reference research only: nothing from YouTube is ever downloaded) ----
// search.list costs 100 quota units; videos.list costs 1. Daily usage is tracked locally (resets at midnight Pacific, like Google's quota).
const pacificDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
export function youtubeQuota() {
  const q = kv.get('yt_quota', { day: '', units: 0, searches: 0 } as { day: string; units: number; searches: number });
  return q.day === pacificDay() ? q : { day: pacificDay(), units: 0, searches: 0 };
}
function spendQuota(units: number, searches = 0) { const q = youtubeQuota(); kv.set('yt_quota', { day: q.day, units: q.units + units, searches: q.searches + searches }); }
export const YT_SEARCH_DAILY_LIMIT = 40; // ponytail: fixed local cap (4,000 units) leaves most of the 10k/day project quota for uploads/sync

async function ytGet(pathAndQuery: string, key: string) {
  const r = await fetch(`${YT_API}/youtube/v3/${pathAndQuery}&key=${key}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`YouTube API ${r.status}`);
  return r.json();
}

export async function youtubeSearch(query: string, limit = 5, opts: { order?: 'relevance' | 'viewCount'; publishedAfter?: string; short?: boolean } = {}) {
  const key = getSecret('YOUTUBE_API_KEY');
  if (!key) return { available: false as const, reason: 'No YouTube API key', items: [] as any[] };
  if (youtubeQuota().searches >= YT_SEARCH_DAILY_LIMIT) return { available: false as const, reason: `Daily YouTube search budget used (${YT_SEARCH_DAILY_LIMIT} searches)`, items: [] as any[] };
  const q = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: String(limit), q: query, order: opts.order || 'relevance', ...(opts.publishedAfter ? { publishedAfter: opts.publishedAfter } : {}), ...(opts.short ? { videoDuration: 'short' } : {}) });
  const d = await ytGet(`search?${q}`, key);
  spendQuota(100, 1);
  return { available: true as const, reason: '', items: (d.items || []).filter((i: any) => i.id?.videoId).map((i: any) => ({ id: `yt-${i.id.videoId}`, videoId: i.id.videoId, title: decode(i.snippet.title), thumbnail: i.snippet.thumbnails?.high?.url, pageUrl: `https://www.youtube.com/watch?v=${i.id.videoId}`, author: i.snippet.channelTitle, publishedAt: i.snippet.publishedAt })) };
}

const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : 0; };

/** Measured demand for a topic: what comparable Shorts published in the last 90 days actually achieved. */
export async function youtubeDemand(query: string) {
  const since = new Date(Date.now() - 90 * 86400_000).toISOString();
  const s = await youtubeSearch(`${query} #shorts`, 10, { order: 'viewCount', publishedAfter: since, short: true });
  if (!s.available) return { measured: false as const, query, reason: s.reason };
  const key = getSecret('YOUTUBE_API_KEY')!;
  const ids = s.items.map((i: any) => i.videoId);
  const d = ids.length ? await ytGet(`videos?part=statistics,contentDetails&id=${ids.join(',')}`, key) : { items: [] };
  spendQuota(1);
  const stats = new Map<string, any>((d.items || []).map((v: any) => [v.id, v]));
  const now = Date.now();
  const videos = s.items.map((i: any) => {
    const v = stats.get(i.videoId); const views = +(v?.statistics?.viewCount || 0);
    const ageDays = Math.max(1, (now - Date.parse(i.publishedAt)) / 86400_000);
    return { title: i.title, channel: i.author, url: i.pageUrl, publishedAt: i.publishedAt, views, viewsPerDay: Math.round(views / ageDays), duration: v?.contentDetails?.duration || null };
  });
  const channels = new Set(videos.map((v: any) => v.channel)).size;
  return { measured: true as const, query, at: new Date().toISOString(), sample: videos.length, medianViews: median(videos.map((v: any) => v.views)), medianViewsPerDay: median(videos.map((v: any) => v.viewsPerDay)), distinctChannels: channels, videos, quotaUnits: 101 };
}

export async function download(url: string, dest: string) {
  let res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120000) });
  for (let i = 0; res.status === 429 && i < 3; i++) { // rate limited: back off and retry
    await new Promise(r => setTimeout(r, 2000 * 2 ** i));
    res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120000) });
  }
  if (!res.ok) throw new Error(`Download ${res.status} for ${url}`);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}
