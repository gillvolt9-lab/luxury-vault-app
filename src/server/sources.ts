// External data sources. Keyless sources (Google News RSS, Wikipedia/Commons) work
// out of the box; Pexels and YouTube Data API need keys and report "unavailable" otherwise.
import { getSecret } from './secrets';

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

export type CommonsItem = { id: string; file: string; title: string; description: string; thumb: string; downloadUrl: string; width: number; height: number; mime: string; license: string; author: string; pageUrl: string; credit: string };

/** Search Wikimedia Commons for freely licensed images of a specific subject. */
export async function commonsSearch(query: string, limit = 8): Promise<CommonsItem[]> {
  const q = new URLSearchParams({ action: 'query', generator: 'search', gsrsearch: `${query} filetype:bitmap`, gsrnamespace: '6', gsrlimit: String(limit), prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1920', format: 'json', origin: '*' });
  const r = await fetch(`https://commons.wikimedia.org/w/api.php?${q}`, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Commons search ${r.status}`);
  const d = await r.json();
  const strip = (x?: string) => (x || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return Object.values(d.query?.pages || {}).map((p: any) => {
    const ii = p.imageinfo?.[0]; if (!ii) return null;
    const md = ii.extmetadata || {};
    const file = p.title.replace(/^File:/, '');
    return { id: `cm-${p.pageid}`, file, title: file.replace(/\.\w+$/, '').replace(/[_-]+/g, ' '), description: strip(md.ImageDescription?.value).slice(0, 300), thumb: (ii.thumburl || ii.url).split('?')[0], downloadUrl: (ii.thumburl || ii.url).split('?')[0], width: ii.width, height: ii.height, mime: ii.mime, license: strip(md.LicenseShortName?.value) || 'unknown', author: strip(md.Artist?.value) || 'unknown', pageUrl: ii.descriptionurl, credit: strip(md.Credit?.value) } as CommonsItem;
  }).filter(Boolean) as CommonsItem[];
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

export async function youtubeSearch(query: string, limit = 5) {
  const key = getSecret('YOUTUBE_API_KEY');
  if (!key) return { available: false as const, items: [] };
  const r = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=${limit}&q=${encodeURIComponent(query)}&key=${key}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`YouTube search ${r.status}`);
  const d = await r.json();
  return { available: true as const, items: (d.items || []).map((i: any) => ({ id: `yt-${i.id.videoId}`, title: decode(i.snippet.title), thumbnail: i.snippet.thumbnails?.high?.url, pageUrl: `https://www.youtube.com/watch?v=${i.id.videoId}`, author: i.snippet.channelTitle })) };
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
