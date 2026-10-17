// Deterministic editorial/script analysis. Pure functions — see text.check.ts.

const STOP = new Set('a an the and or but of in on at to for with from by as is are was were be been it its this that these those how why what who which their his her they we you your our new into over after than more most about inside world worlds best top just will can has have had'.split(' '));

export const tokens = (s: string) => (s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 2 && !STOP.has(w));

export function jaccard(a: string, b: string) {
  const A = new Set(tokens(a)), B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let i = 0; for (const t of A) if (B.has(t)) i++;
  return i / (A.size + B.size - i);
}

/** Fraction of `needle`'s significant tokens present in `hay`. */
export function coverage(needle: string, hay: string) {
  const n = [...new Set(tokens(needle))]; if (!n.length) return 0;
  const H = new Set(tokens(hay));
  return n.filter(t => H.has(t)).length / n.length;
}

const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
/** "thirty-six" → "36", "two hundred fifty" → "250", "1.5 million" stays digits. Words "one"/"a" alone are left as-is (too ambiguous). */
export function wordsToDigits(text: string) {
  const re = new RegExp(`\\b((?:${[...Object.keys(UNITS), ...Object.keys(SCALES)].join('|')})(?:[\\s-]+(?:and[\\s-]+)?(?:${[...Object.keys(UNITS), ...Object.keys(SCALES)].join('|')}))*)\\b`, 'gi');
  return text.replace(re, m => {
    const words = m.toLowerCase().split(/[\s-]+/).filter(w => w !== 'and');
    if (words.length === 1 && (['one', 'zero'].includes(words[0]) || words[0] in SCALES)) return m; // "one", or "million" after a digit
    let total = 0, cur = 0;
    for (const w of words) {
      if (w in UNITS) cur += UNITS[w];
      else if (w === 'hundred') cur = (cur || 1) * 100;
      else { total += (cur || 1) * SCALES[w]; cur = 0; }
    }
    return String(total + cur);
  });
}
export const numbersIn = (s: string) => (wordsToDigits(s).match(/\d[\d,.]*\d|\d/g) || []).map(n => n.replace(/,/g, '').replace(/\.$/, '')).filter(n => n.length > 0);

export const CATEGORIES: Record<string, string[]> = {
  Watches: ['watch', 'watches', 'rolex', 'patek', 'philippe', 'audemars', 'piguet', 'omega', 'richard', 'mille', 'chronograph', 'tourbillon', 'horology', 'cartier', 'vacheron'],
  Automotive: ['car', 'cars', 'supercar', 'supercars', 'hypercar', 'ferrari', 'lamborghini', 'bugatti', 'porsche', 'mclaren', 'koenigsegg', 'rolls', 'royce', 'bentley', 'aston', 'martin', 'pagani'],
  Travel: ['hotel', 'hotels', 'resort', 'resorts', 'island', 'islands', 'suite', 'villa', 'travel', 'destination', 'spa', 'cruise'],
  Yachts: ['yacht', 'yachts', 'superyacht', 'superyachts', 'boat', 'marina', 'jet', 'jets', 'aviation', 'gulfstream'],
  Fashion: ['fashion', 'couture', 'hermes', 'chanel', 'dior', 'gucci', 'louis', 'vuitton', 'birkin', 'handbag', 'runway', 'prada'],
  Jewelry: ['jewelry', 'jewellery', 'diamond', 'diamonds', 'tiffany', 'bulgari', 'emerald', 'ruby', 'sapphire', 'necklace', 'carat'],
  'Real Estate': ['mansion', 'penthouse', 'estate', 'property', 'home', 'homes', 'real', 'apartment', 'listing'],
};
export function categorize(text: string) {
  const t = new Set(tokens(text));
  let best = 'Lifestyle', score = 0;
  for (const [c, words] of Object.entries(CATEGORIES)) {
    const s = words.filter(w => t.has(w)).length;
    if (s > score) { best = c; score = s; }
  }
  return best;
}

const NEWSY = ['announces', 'announced', 'today', 'yesterday', 'week', 'launch', 'launches', 'unveils', 'unveiled', 'reports', 'quarter', 'earnings', 'shares', 'stock', 'deal', 'acquires', 'lawsuit', 'ceo', 'sales', 'tariff', 'tariffs'];
const EVERGREEN = ['history', 'story', 'inside', 'most', 'expensive', 'why', 'how', 'legendary', 'iconic', 'secret', 'secrets', 'rarest', 'greatest', 'ultimate', 'world', 'evolution', 'art', 'craft', 'making'];
export function evergreenScore(title: string) {
  const t = title.toLowerCase();
  const e = EVERGREEN.filter(w => t.includes(w)).length, n = NEWSY.filter(w => t.includes(w)).length;
  return Math.max(0, Math.min(1, 0.5 + 0.2 * e - 0.25 * n));
}

/** Score an idea 0-100 with an explanation per factor. */
export function scoreIdea(idea: { title: string; publishedAt?: string; category: string }, ctx: { recentCategories: string[]; maxCategoryShare: number }) {
  const hours = idea.publishedAt ? (Date.now() - Date.parse(idea.publishedAt)) / 36e5 : 999;
  const freshness = hours < 24 ? 1 : hours < 72 ? 0.75 : hours < 168 ? 0.5 : 0.25;
  const evergreen = evergreenScore(idea.title);
  const lux = Math.min(1, Object.values(CATEGORIES).flat().filter(w => tokens(idea.title).includes(w)).length / 2);
  const share = ctx.recentCategories.length ? ctx.recentCategories.filter(c => c === idea.category).length / ctx.recentCategories.length : 0;
  const diversity = share > ctx.maxCategoryShare ? 0.2 : 1 - share;
  const score = Math.round(100 * (0.25 * freshness + 0.25 * evergreen + 0.3 * lux + 0.2 * diversity));
  return { score, factors: { freshness, evergreen, luxuryRelevance: lux, diversity, categoryShare: share } };
}

export const FILLERS = ['basically', 'actually', 'literally', 'really', 'very', 'just', 'simply', 'truly', 'kind of', 'sort of', 'you know', 'incredible', 'amazing', 'insane'];

export function analyzeScript(script: { hook: string; sections: { narration: string }[]; ending: string }, opts: { bannedPhrases: string[]; verifiedText: string; wpm?: number }) {
  const parts = [script.hook, ...script.sections.map(s => s.narration), script.ending];
  const full = parts.join(' ');
  const words = full.split(/\s+/).filter(Boolean);
  const wpm = opts.wpm ?? 160;
  const runtimeSec = Math.round((words.length / wpm) * 60);
  const lower = ` ${full.toLowerCase()} `;
  const fillers = FILLERS.map(f => ({ word: f, count: (lower.match(new RegExp(`\\b${f}\\b`, 'g')) || []).length })).filter(f => f.count);
  const banned = opts.bannedPhrases.filter(p => lower.includes(p.toLowerCase()));
  const tri = new Map<string, number>();
  const w = words.map(x => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  for (let i = 0; i + 2 < w.length; i++) { const k = w.slice(i, i + 3).join(' '); if (tokens(k).length >= 2) tri.set(k, (tri.get(k) || 0) + 1); }
  const repetitions = [...tri].filter(([, n]) => n > 1).map(([phrase, count]) => ({ phrase, count }));
  const verifiedNums = new Set(numbersIn(opts.verifiedText));
  const unsupportedNumbers = [...new Set(numbersIn(full))].filter(n => !verifiedNums.has(n));
  const hookWords = script.hook.split(/\s+/).filter(Boolean).length;
  const issues: string[] = [];
  if (hookWords > 25) issues.push(`Hook is ${hookWords} words; aim for ≤ 25 to land in the first 5 seconds.`);
  if (!/[?!]|\b(you|your)\b/i.test(script.hook)) issues.push('Hook has no question or direct address.');
  if (runtimeSec > 60) issues.push(`Estimated runtime ${runtimeSec}s exceeds 60s Shorts limit.`);
  if (runtimeSec < 25) issues.push(`Estimated runtime ${runtimeSec}s is very short.`);
  if (script.ending.split(/\s+/).length < 6) issues.push('Ending is abrupt.');
  if (!/\b(follow|subscribe|watch|next|comment)\b/i.test(script.ending) && !/\?/.test(script.ending)) issues.push('Ending lacks a closing prompt or loop-back.');
  for (const f of fillers) issues.push(`Filler "${f.word}" ×${f.count}.`);
  for (const b of banned) issues.push(`Banned phrase: "${b}".`);
  for (const r of repetitions) issues.push(`Repeated phrase "${r.phrase}" ×${r.count}.`);
  for (const n of unsupportedNumbers) issues.push(`Number ${n} not found in verified research.`);
  const score = Math.max(0, 100 - issues.length * 8);
  return { words: words.length, runtimeSec, hookWords, sections: script.sections.length, fillers, banned, repetitions, unsupportedNumbers, issues, score };
}

/** Split narration into caption cues timed proportionally to character length. */
export function buildCaptions(text: string, durationSec: number, wordsPer = 5, leadIn = 0.15) {
  const words = text.split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += wordsPer) chunks.push(words.slice(i, i + wordsPer).join(' '));
  const weight = (c: string) => c.length + 4 + (/[.!?]$/.test(c) ? 10 : /[,;:]$/.test(c) ? 4 : 0);
  const total = chunks.reduce((a, c) => a + weight(c), 0);
  const usable = Math.max(0.1, durationSec - leadIn);
  let t = leadIn;
  return chunks.map(c => { const d = (weight(c) / total) * usable; const cue = { start: +t.toFixed(3), end: +(t + d).toFixed(3), text: c }; t += d; return cue; });
}

const ts = (s: number) => { const ms = Math.round(s * 1000); const h = Math.floor(ms / 36e5), m = Math.floor(ms / 6e4) % 60, sec = Math.floor(ms / 1000) % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
export const toSrt = (cues: { start: number; end: number; text: string }[]) => cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text}\n`).join('\n');

export function applyPronunciations(text: string, dict: Record<string, string>) {
  let out = text;
  for (const [k, v] of Object.entries(dict)) out = out.replace(new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), v);
  return out;
}

export function titleScore(title: string, entity: string) {
  const notes: string[] = []; let s = 100;
  if (title.length > 70) { s -= 25; notes.push('Over 70 characters — truncated in feeds.'); }
  else if (title.length > 60) { s -= 10; notes.push('Over 60 characters.'); }
  if (title.length < 20) { s -= 15; notes.push('Very short.'); }
  if (entity && coverage(entity, title) < 0.5) { s -= 20; notes.push('Missing the core subject.'); }
  if (/!!|\bshocking\b|\bunbelievable\b|you won't believe/i.test(title)) { s -= 20; notes.push('Clickbait phrasing.'); }
  if (title === title.toUpperCase() && /[A-Z]/.test(title)) { s -= 15; notes.push('All caps.'); }
  return { score: Math.max(0, s), notes };
}
