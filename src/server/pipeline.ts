// Production stages. Each stage reads the story, does real work, and writes its
// output back onto the story. Downstream outputs are invalidated when upstream changes.
import path from 'node:path';
import { mkdirSync, existsSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { docs, events, MEDIA_DIR, uid, Doc, Job, jobs, JobError, kv } from './db';
import { getSettings } from './settings';
import { llmJson, provenance, visionJson, modelFor, Provider } from './llm';
import { newsSearch, fetchArticleText, wikipedia, commonsSearch, commonsFamily, rightsForLicense, licenseTerms, pexelsVideos, youtubeSearch, download, wikipediaFullText } from './sources';
import { planShots, sectionTimes, mediaKey, Shot, TransitionStyle } from './edit';
import { runTextReviews, applyReviews } from './reviewers';
import { planSound, sfxGraph, ensureGeneratedSfx, Intensity } from './sfx';
import { tokens, subjectTokens, jaccard, coverage, numbersIn, categorize, scoreIdea, evergreenScore, analyzeScript, buildCaptions, toSrt, toVtt, alignWords, cuesFromWords, Cue, applyPronunciations, titleScore, silenceCuts, spectacleScore } from './text';
import { probe, ffmpeg, loudness, defects, narrate, renderTextCards, textcards, run, kokoroSynthesize, normalizeAudio, silences, keepRanges, duckFilter, mixGraph, peakDb, orpheusSynthesize, orpheusAlign } from './media';

// Package (thumbnail + metadata) runs before QC so the final gate can verify every deliverable.
export const STAGES = ['research', 'script', 'voice', 'footage', 'render', 'package', 'qc', 'publish'] as const;
export type Stage = typeof STAGES[number];
type Report = (pct: number, detail?: string) => void;

const OUTPUT: Record<Stage, string> = { research: 'research', script: 'scripts', voice: 'narrations', footage: 'footage', render: 'renders', qc: 'qc', package: 'package', publish: 'publication' };
export const hasOutput = (s: Doc, st: Stage) => { const v = s[OUTPUT[st]]; return Array.isArray(v) ? v.length > 0 : !!v; };
export const nextStage = (s: Doc): Stage | null => STAGES.find(st => !hasOutput(s, st)) ?? null;

/** Clear outputs from `stage` onward (e.g. after a script edit). Keeps history arrays but marks them stale. */
export function invalidateFrom(story: Doc, stage: Stage): Doc {
  const idx = STAGES.indexOf(stage);
  const patch: any = { id: story.id };
  for (const st of STAGES.slice(idx)) {
    if (st === 'script' || st === 'publish') continue; // script history is user content; publication is irreversible
    const key = OUTPUT[st];
    if (Array.isArray(story[key])) patch[`${key}History`] = [...(story[`${key}History`] || []), ...story[key]], patch[key] = [];
    else if (story[key]) patch[key] = null;
  }
  return docs.put('story', patch);
}

/** FFconcat list that shows cards[k] from cues[k].start to .end and a transparent frame in between. */
export async function captionTrack(cards: string[], cues: { start: number; end: number }[], dir: string, W: number, H: number) {
  const blank = path.join(dir, `blank-${W}x${H}.png`);
  if (!existsSync(blank)) await run('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black@0.0:s=${W}x${H},format=rgba`, '-frames:v', '1', blank]);
  const q = (f: string) => `file '${f.replace(/'/g, "'\\''")}'`;
  const lines = ['ffconcat version 1.0'];
  let t = 0;
  cues.forEach((c, k) => {
    if (c.start > t + 0.001) lines.push(q(blank), `duration ${(c.start - t).toFixed(3)}`);
    const from = Math.max(c.start, t);
    if (c.end > from) lines.push(q(cards[k]), `duration ${(c.end - from).toFixed(3)}`);
    t = Math.max(t, c.end);
  });
  lines.push(q(blank), 'duration 1', q(blank)); // the last entry's duration is only honoured when another file follows
  const list = path.join(dir, 'captions.ffconcat');
  writeFileSync(list, lines.join('\n') + '\n');
  return list;
}

/** Captions from word timings. Method labels say exactly where the timings came from; QC judges them. */
function captionsFromWords(story: Doc, text: string, words: any[], duration: number, source: 'kokoro' | 'forced' | 'sentence', forced: { aligned_words: number; total_words: number; method: string } | null, wordsFile: string) {
  const s = getSettings();
  const al = alignWords(text, words, duration);
  const entity = (story.research?.entity || '').split(/\s+/).filter((w: string) => w.length > 2);
  // Punchy Shorts captions (reference style): two words at a time.
  const punchy = !isLongform(story) && (s.captions as any).shortsStyle === 'punchy';
  const cues = cuesFromWords(al.words, { maxWords: punchy ? 2 : s.captions.wordsPerCaption, maxChars: punchy ? 16 : s.captions.maxChars, emphasis: s.captions.highlight ? entity : [] });
  const forcedPct = forced ? forced.aligned_words / Math.max(1, forced.total_words) : 1;
  const method = source === 'kokoro' ? 'kokoro word timestamps' : source === 'forced' ? forced!.method : 'orpheus sentence-exact timing (words proportional within each sentence)';
  writeFileSync(wordsFile, JSON.stringify(al.words));
  return { cues, alignment: { method, matchedPct: +Math.min(al.matchedPct, forcedPct).toFixed(3), ...(forced ? { alignedWords: forced.aligned_words, totalWords: forced.total_words } : {}) } as any };
}

/** Re-time an existing Orpheus narration's captions by forced alignment — no re-voicing; the render is redone. */
export async function retimeCaptions(story: Doc) {
  const n = story.narrations?.[0];
  if (!n || n.provider !== 'orpheus' || !n.tts?.rawFile) throw new Error('Only Orpheus narrations can be re-timed (Kokoro already has word timestamps)');
  const sc = currentScript(story); if (!sc) throw new Error('No script');
  const forced = await orpheusAlign(abs(n.tts.rawFile));
  const p = await probe(abs(n.file));
  const { cues, alignment } = captionsFromWords(story, narrationText(sc), forced.words, p.duration, 'forced', forced, abs(n.file).replace(/\.m4a$/, '.words.json'));
  writeFileSync(abs(n.srt), toSrt(cues)); if (n.vtt) writeFileSync(abs(n.vtt), toVtt(cues));
  docs.put('story', { id: story.id, narrations: [{ ...n, cues, alignment: { ...alignment, timedWords: n.alignment?.timedWords }, retimedAt: new Date().toISOString() }, ...(story.narrations.slice(1))] });
  events.log('success', 'voice', `Captions re-timed by forced alignment: ${forced.aligned_words}/${forced.total_words} words (${forced.elapsed_s}s)`, story.id);
  return alignment;
}

const storyDir = (id: string) => { const d = path.join(MEDIA_DIR, 'stories', id); mkdirSync(d, { recursive: true }); return d; };
export const mediaUrl = (abs: string) => '/media/' + path.relative(MEDIA_DIR, abs).split(path.sep).map(encodeURIComponent).join('/');
const abs = (rel: string) => path.join(MEDIA_DIR, decodeURIComponent(rel.replace(/^\/media\//, '')));
const currentScript = (s: Doc) => s.scripts?.find((x: any) => x.version === s.scriptVersion) || s.scripts?.[s.scripts.length - 1];
const profileFor = (format: string) => format === 'landscape' ? { name: 'landscape', w: 1920, h: 1080 } : { name: 'shorts', w: 1080, h: 1920 };

// ---------------------------------------------------------------- discovery
// Off-brand for a luxury channel: crime, punishment, violence, sexual content and deaths. Business disputes stay in.
export const OFF_BRAND = /\b(heist|robbery|robbed|stolen|theft|thie(f|ves)|burglar\w*|arrest(ed)?|charged with|convicted|sentenced|prison|jail(ed)?|murder\w*|kill(ed|ing)|shooting|stabb\w*|assault\w*|rape\w*|sex(ual)? (trafficking|abuse|assault)|trafficking|abuse|died|dies|death|dead|funeral|overdose)\b/i;
/** Evergreen ideas that don't depend on the news: propose iconic, well-documented subjects and keep only those the
 *  footage can carry (long-form ≥6 sharp, cleared, exact pictures for 8–10 minutes; a Short ≥3). Long-form keeps two
 *  ideas per daily long-form slot; Shorts top up to three days of slots when news discovery runs dry. */
export const topUpLongform = (ask = llmJson, probe = footageProbe) => topUpIdeas('longform', ask, probe);
/** Keep generating until `want` ideas of this format exist (default: 2 per long-form slot / 3 days of Shorts slots).
 *  Rounds stop after 3 in a row add nothing (provider limits, no illustratable subjects) or the deadline passes. */
export async function topUpIdeas(format: 'short' | 'longform', ask = llmJson, probe = footageProbe, wantOverride?: number, deadline = Date.now() + 120_000) {
  let total = 0, dry = 0;
  while (dry < 3 && Date.now() < deadline) {
    const n = await topUpRound(format, ask, probe, wantOverride);
    if (n < 0) break; // already enough
    total += n; dry = n ? 0 : dry + 1;
  }
  return total;
}

async function topUpRound(format: 'short' | 'longform', ask: typeof llmJson, probe: typeof footageProbe, wantOverride?: number) {
  const s = getSettings(), long = format === 'longform';
  const want = wantOverride ?? (long ? 2 * ((s.runner as any).longformSlots?.length || 0) : 3 * s.runner.slots.length), minPics = long ? 6 : 3;
  const all = docs.list('story'), mine = (x: Doc) => (x.format === 'longform') === long;
  const have = all.filter(x => mine(x) && x.status === 'idea' && !x.rejected).length;
  if (have >= want) return -1;
  const avoid = all.filter(mine).map(x => x.title).slice(0, 60);
  const r = await ask<{ ideas: { title: string; subject: string; angle: string; category: string }[] }>(
    `You plan ${long ? '8–10 minute documentaries' : '25-35 second YouTube Shorts built on one surprising, verifiable fact — this channel\'s audience watches famous owners, big price tags and records (e.g. a celebrity\'s one-of-one car, a record auction price)'} for the luxury channel "${s.brand.channelName}" (topics: ${s.goals.topics.join(', ')}).\n` +
    `Propose ${Math.min(long ? 8 : 12, (want - have) * 2)} evergreen subjects: each one specific, iconic and well documented (it has its own Wikipedia article), with a real story — history, makers, records, provenance. No news, no listicles, no people's private lives.\n` +
    `Avoid these existing titles: ${avoid.join(' | ') || 'none'}.\n` +
    `Return JSON {"ideas":[{"title": a compelling documentary title, "subject": the exact subject name as Wikipedia titles it, "angle": one sentence, "category": one of Watches, Automotive, Travel, Yachts, Jewelry, Fashion, Real Estate, Lifestyle}]}`,
    { task: 'research' });
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const seen = new Set(docs.titles('story').map(norm)); // archived titles included
  let added = 0;
  for (const i of (r?.ideas || []).filter(i => i?.title && i?.subject)) {
    if (have + added >= want || seen.has(norm(i.title)) || OFF_BRAND.test(i.title)) continue;
    const p = await probe(i.subject);
    if (p.usable < minPics) { events.log('info', 'discover', `${long ? 'Long-form' : 'Evergreen Short'} idea skipped — only ${p.usable} usable pictures of “${i.subject}”`); continue; }
    docs.put('story', { status: 'idea', ...(long ? { format: 'longform' } : {}), title: i.title.slice(0, 140), angle: i.angle, category: i.category || 'Lifestyle', topicSubject: i.subject, score: long ? 70 : 62, evergreen: true, origin: long ? 'longform-discovery' : 'evergreen-discovery', footageProbe: p });
    seen.add(norm(i.title)); added++;
  }
  return added;
}

// Discovery angles, rotated per run with a 7-day window: the plain topic query returns the same headlines every time
// (measured: 3 new ideas across 8 topics) while three rotated angles found 208.
export const DISCOVER_ANGLES = ['unveiled', 'launch', 'record', 'auction', 'first look', 'limited edition', 'new', 'inside'];
export const discoverQueries = (topic: string, round: number) => [0, 1].map(k => `${topic} ${DISCOVER_ANGLES[(round * 2 + k) % DISCOVER_ANGLES.length]} when:7d`);
const ANGLES: Record<string, string[]> = { Automotive: ['exterior', 'interior', 'wheel', 'engine', 'driving'], Watches: ['dial close up', 'on wrist', 'movement'], Yachts: ['aerial', 'deck', 'interior'], Travel: ['aerial', 'interior', 'pool'], 'Real Estate': ['aerial', 'interior', 'pool'], Jewelry: ['close up', 'detail'], Fashion: ['runway', 'detail'] };
const BROLL: Record<string, string> = { Jewelry: 'gold jewelry macro', Watches: 'watch mechanism macro', Automotive: 'sports car night drive', Yachts: 'yacht ocean aerial', Travel: 'luxury hotel lobby', 'Real Estate': 'luxury mansion interior', Fashion: 'fashion atelier fabric', Lifestyle: 'champagne pour slow motion' };
/** This channel's highest-viewed public Shorts titles — the style reference for new Shorts packaging (real data only). */
/** The channel's published, processed documentary closest to this story (shared subject words, else same category). */
export function relatedDocumentary(story: Doc): { title: string; videoId: string } | null {
  const words = (t: string) => new Set(subjectTokens(t).filter(w => w.length > 3));
  const mine = words(`${story.research?.entity || ''} ${story.title}`);
  const docsOut = docs.list('story', undefined, { archived: true }).filter(s => s.format === 'longform' && s.publication?.videoId && s.publication.processing !== 'failed' && s.status !== 'archived');
  const ranked = docsOut.map(s => ({ s, overlap: [...words(`${s.research?.entity || ''} ${s.title}`)].filter(w => mine.has(w)).length, same: s.category === story.category })).sort((a, b) => b.overlap - a.overlap || +b.same - +a.same);
  const best = ranked.find(x => x.overlap > 0 || x.same);
  return best ? { title: best.s.package?.title || best.s.title, videoId: best.s.publication.videoId } : null;
}

/** Ranking bonus from evidence: Shorts — this channel's views tracked name + price + superlative (spectacle score,
 *  median 1,110 vs 42 views); long-form — search phrasing (Why/How/Inside/The untold story) and a verified figure. */
export function titleAppeal(title: string, shorts: boolean) {
  if (shorts) return Math.round(spectacleScore(title) * 25);
  return (/^(why|how|inside|the (untold|true|real) story)\b/i.test(title) ? 12 : 0) + (/\$\s?\d|\d+\s?(million|billion)/i.test(title) ? 6 : 0);
}

export function topShortTitles(n = 8): string[] {
  return docs.list('ytvideo').filter(v => v.privacyStatus === 'public' && (v.durationSec ?? 99) <= 60 && v.stats?.views > 0)
    .sort((a, b) => b.stats.views - a.stats.views).slice(0, n).map(v => String(v.title).replace(/\s#.*$/, '').trim());
}
export async function discover(report: Report) {
  const s = getSettings();
  const all = docs.list('story', undefined, { archived: true }); // archived news must not be rediscovered
  const recent = all.slice(0, 20).map(x => x.category);
  let created = 0, dupes = 0;
  const offBrand: string[] = [];
  const round = kv.get('discover_round', 0 as number); kv.set('discover_round', round + 1);
  for (const [i, topic] of s.goals.topics.entries()) {
    report((i / s.goals.topics.length) * 100, `Scanning “${topic}”`);
    let items: Awaited<ReturnType<typeof newsSearch>> = [];
    for (const q of discoverQueries(topic, round)) {
      try { items.push(...await newsSearch(q, 12)); } catch (e: any) { events.log('warn', 'discover', `News feed failed for “${q}”: ${e.message}`); }
    }
    for (const it of items) {
      if (OFF_BRAND.test(it.title)) { offBrand.push(it.title); continue; }
      const cluster = all.find(x => jaccard(x.title, it.title) >= 0.45 || x.source?.url === it.url);
      if (cluster) { dupes++; docs.put('story', { id: cluster.id, clusterSize: (cluster.clusterSize || 1) + 1, relatedSources: [...(cluster.relatedSources || []), it].slice(-10) }); continue; }
      const category = categorize(`${it.title} ${topic}`);
      const { score, factors } = scoreIdea({ title: it.title, publishedAt: it.publishedAt, category }, { recentCategories: recent, maxCategoryShare: s.goals.maxCategoryShare });
      const doc = docs.put('story', { status: 'idea', title: it.title, topic, category, source: it, score, scoreFactors: factors, evergreen: evergreenScore(it.title) >= 0.6, origin: 'discover' });
      all.unshift(doc); created++;
    }
  }
  const longform = (s.runner as any).longformSlots?.length ? await topUpLongform().catch(e => { events.log('warn', 'discover', `Long-form ideas: ${e.message}`); return 0; }) : 0;
  // News ran dry: evergreen Shorts keep the slots filled (no-op while the inbox already holds three days of ideas).
  const evergreen = await topUpIdeas('short').catch(e => { events.log('warn', 'discover', `Evergreen ideas: ${e.message}`); return 0; });
  events.log('success', 'discover', `Discovery added ${created} ideas${evergreen ? ` + ${evergreen} evergreen` : ''}${longform ? ` + ${longform} long-form` : ''} (${dupes} duplicates clustered${offBrand.length ? `, ${offBrand.length} off-brand skipped, e.g. “${offBrand[0].slice(0, 80)}”` : ''})`);
  return { created, dupes, offBrand: offBrand.length };
}

// ---------------------------------------------------------------- research
export const isLongform = (story: Doc) => story.format === 'longform';
/** Long-form scripts are judged on the long-form runtime window and only flag phrases repeated 4+ times (names recur over 1,000 words). */
const shortsOrpheus = () => (getSettings().voice as any).shortsEngine === 'orpheus';
const analysisOpts = (story: Doc) => { if (!isLongform(story)) return shortsOrpheus() ? { wpm: measuredWpm((getSettings().voice as any).shortsVoice || 'dan') } : {}; const r: any = getSettings().runner; return { wpm: measuredWpm(getSettings().voice.longformVoice || 'dan'), minSec: r.longformMinSec ?? 480, maxSec: r.longformMaxSec ?? 660, repeatMin: 4 }; };
export async function research(story: Doc, report: Report) {
  const long = isLongform(story);
  report(5, 'Locating subject');
  const plan = await llmJson<{ entity: string; queries: string[]; angle: string }>(
    `Story headline: "${story.title}".\nReturn JSON {"entity": the single most specific luxury subject (brand+model/place), "queries": ${long ? 4 : 2} short web search queries to research it, "angle": one-sentence story angle for a ${long ? '8-10 minute documentary-style YouTube video' : '45-second luxury short'}}.`, { storyId: story.id, temperature: 0.2, task: 'research' });
  if (story.topicSubject) plan.entity = story.topicSubject; // long-form ideas name their exact subject up front
  const sources: any[] = [];
  if (story.source?.url) {
    report(15, 'Reading original article');
    const text = await fetchArticleText(story.source.url);
    sources.push({ id: 's1', type: 'news', title: story.source.title || story.title, url: story.source.url, publisher: story.source.source, text: text || story.title, primary: false });
  }
  report(30, 'Querying Wikipedia');
  for (const w of await wikipedia(plan.entity || story.title, long ? 4 : 2)) sources.push({ id: `s${sources.length + 1}`, type: 'encyclopedia', title: w.title, url: w.url, publisher: 'Wikipedia', text: (long && await wikipediaFullText(w.title)) || w.extract, image: w.image, imageFile: w.imageFile, primary: true });
  report(45, 'Corroborating with news coverage');
  for (const q of (plan.queries || []).slice(0, long ? 4 : 2)) {
    try { for (const n of await newsSearch(q, 5)) sources.push({ id: `s${sources.length + 1}`, type: 'headline', title: n.title, url: n.url, publisher: n.source, text: n.title, publishedAt: n.publishedAt, primary: false }); } catch { /* feed optional */ }
  }
  if (sources.length < 2) throw new Error('Fewer than two sources found; cannot corroborate');
  report(60, 'Extracting claims');
  const corpus = sources.map(s => `[${s.id}] (${s.publisher}) ${s.title}\n${s.text.slice(0, long ? 12000 : 2500)}`).join('\n\n');
  const ex = await llmJson<{ claims: { text: string; sources: string[]; contradicts?: string }[]; summary: string }>(
    `Extract ${long ? '20-30' : '6-10'} specific, checkable factual claims useful for a ${long ? 'documentary-style long-form video (cover origins, key people, turning points, numbers, legacy)' : 'short video'} about "${plan.entity}". Use ONLY the sources below. For each claim list the source ids that state it. If sources disagree, set "contradicts" to a short note.\nReturn JSON {"claims":[{"text":"...","sources":["s1"],"contradicts":""}],"summary":"2 sentences"}.\n\nSOURCES:\n${corpus}`, { storyId: story.id, temperature: 0.1, task: 'research' });
  report(85, 'Scoring evidence');
  const claims = (ex.claims || []).map((c, i) => {
    const supporting = sources.filter(s => coverage(c.text, `${s.title} ${s.text}`) >= 0.6);
    const nums = numbersIn(c.text);
    const allText = sources.map(s => s.text + ' ' + s.title).join(' ');
    const missingNums = nums.filter(n => !numbersIn(allText).includes(n));
    const primary = supporting.some(s => s.primary);
    let confidence = Math.min(1, 0.25 + 0.25 * supporting.length + (primary ? 0.15 : 0));
    if (missingNums.length) confidence = Math.min(confidence, 0.3);
    if (c.contradicts) confidence = Math.min(confidence, 0.4);
    const explanation = [`${supporting.length} source(s) contain this claim${primary ? ', including a primary/encyclopedic source' : ''}.`, missingNums.length ? `Numbers not found in any source: ${missingNums.join(', ')}.` : nums.length ? 'All numbers match source text.' : '', c.contradicts ? `Contradiction: ${c.contradicts}` : ''].filter(Boolean).join(' ');
    return { id: `c${i + 1}`, text: c.text, cited: c.sources, supportedBy: supporting.map(s => s.id), confidence: +confidence.toFixed(2), numbersOk: !missingNums.length, contradiction: c.contradicts || null, explanation, review: confidence >= 0.6 ? 'auto' : 'pending' };
  });
  const snapshot = { at: new Date().toISOString(), generatedBy: provenance(story.id, 'research'), entity: plan.entity, angle: plan.angle, summary: ex.summary, sources: sources.map(({ text, ...s }) => ({ ...s, excerpt: text.slice(0, 600) })), claims };
  docs.put('story', { id: story.id, research: snapshot, researchSnapshots: [...(story.researchSnapshots || []), { at: snapshot.at, claims: claims.length, sources: sources.length }], angle: story.angle || plan.angle });
  events.log('success', 'research', `Research: ${claims.length} claims from ${sources.length} sources (${claims.filter(c => c.review === 'pending').length} need review)`, story.id);
  // Runner-chosen ideas only: stop before script and narration if not one usable picture of the subject exists.
  // Measured on 161 real stories: catches 57 of 73 footage-gate failures and stopped none of the 88 that passed.
  // Owner-added ideas skip it (you may bring your own footage).
  if (story.origin !== 'manual' && plan.entity) {
    report(95, 'Checking that the subject can be illustrated');
    const probe = await footageProbe(plan.entity);
    if (probe.usable === 0 && probe.searched) throw new JobError(`Can't be illustrated: no rights-cleared, sharp picture of “${plan.entity}” on Wikimedia Commons or in the library — choose another idea`, 'quality');
  }
}

/** Cheap pre-production check: rights-cleared, sharp (≥900 px), exact-subject pictures in the library or a Commons search. */
export async function footageProbe(entity: string, search = commonsSearch) {
  const name = entity.replace(/\s*\([^)]*\)/g, '').trim() || entity;
  const exact = (text: string) => matchSubject(name, '', text).subject === 'exact';
  const library = docs.list('asset').filter(a => a.type !== 'audio' && a.source !== 'render' && a.rights !== 'blocked' && exact(`${a.title} ${(a.tags || []).join(' ')}`)).length;
  if (library) return { usable: library, library, commons: 0, searched: true };
  let items: any[] | null = null;
  try { items = await search(name, 12); } catch { items = null; } // a Commons outage never blocks a story
  const commons = (items || []).filter(c => exact(`${c.title} ${c.description}`) && Math.max(c.width || 0, c.height || 0) >= 900 && rightsForLicense(c.license) === 'cleared').length;
  return { usable: commons, library: 0, commons, searched: items !== null };
}

/** The narration analysis QC uses: the current script against the claims as reviewed right now, plus a record of
 *  exactly which script version and claims were checked (stored in the QC report). */
export function qcScriptAnalysis(story: Doc) {
  const sc = currentScript(story);
  const claims = story.research?.claims || [];
  const verified = claims.filter((c: any) => ['approved', 'auto', 'corrected'].includes(c.review));
  const analysis = sc ? analyzeScript(sc, { bannedPhrases: getSettings().brand.bannedPhrases, verifiedText: verifiedClaims(story).join(' '), ...analysisOpts(story) }) : null;
  return { analysis, evidence: { scriptVersion: story.scriptVersion ?? null, verifiedClaims: verified.map((c: any) => c.id), pendingClaims: claims.filter((c: any) => c.review === 'pending').map((c: any) => c.id), rejectedClaims: claims.filter((c: any) => c.review === 'rejected').map((c: any) => c.id) } };
}
export const verifiedClaims = (s: Doc) => (s.research?.claims || []).filter((c: any) => c.review === 'approved' || c.review === 'auto' || c.review === 'corrected').map((c: any) => c.correction || c.text);

// ---------------------------------------------------------------- script
/** Measured speaking rate of the configured voice (median of past narrations), so estimates match real audio. */
export function measuredWpm(voiceName = 'am_adam') {
  const w = docs.list('story').map(s => s.narrations?.[0]).filter((n: any) => n?.voice === voiceName && n.wpm > 60 && n.wpm < 260).map((n: any) => n.wpm).sort((a: number, b: number) => a - b);
  return w.length >= 3 ? w[Math.floor(w.length / 2)] : voiceName === 'dan' ? 131 : 140; // dan: measured on the 2026-10-31 benchmark
}
/** Estimated narration seconds: words at the measured rate plus the pause Kokoro inserts between segments. */
export const estimateNarrationSec = (sc: any, wpm = measuredWpm()) => +((narrationText(sc).split(/\s+/).filter(Boolean).length / wpm) * 60 + 0.18 * ((sc.sections?.length || 0) + 1)).toFixed(1);

/** Long-form (8-10 min) documentary script: same JSON shape as a Short, more sections, built for retention. */
export function longformScriptPrompt(story: Doc, facts: string[], s: any, prev: any) {
  const minW = Math.round(((s.runner.longformMinSec ?? 480) / 60) * 131), maxW = Math.round(((s.runner.longformMaxSec ?? 660) / 60) * 131 * 0.95);
  return `Write an 8-10 minute documentary-style YouTube video script for the channel "${s.brand.channelName}" (luxury: cars, watches, fashion, homes, travel).
Subject: ${story.research?.entity || story.title}. Angle: ${story.angle || story.research?.angle}.
Use ONLY these verified facts. Do not invent numbers, dates, quotes or people. Where the facts run out, add context and interpretation, clearly as such — never padding or repetition:
- ${facts.join('\n- ')}
Structure for retention: open with a hook that states why this matters within 15 seconds (no channel intro, no "in this video"); pose a central question; move through 8-12 sections that each advance the story (origin, turning points, the people, the numbers that matter, what makes it unique, controversy or cost if supported by the facts, legacy); place a reveal or answer late; end with a satisfying conclusion and one closing line.
Voice: sophisticated, cinematic, precise, conversational for listening; short sentences; no hype words. Never use: ${s.brand.bannedPhrases.join('; ')}.
Length: ${minW}-${maxW} words of narration in total (it will be read at about 131 words per minute).
Return JSON {"title":"<=70 chars, accurate, no clickbait","thumbText":"<=4 words; include the most striking VERIFIED figure when there is one (e.g. $6 MILLION, ONE OF ONE)","hook":"2-3 sentences","hooks":["2 alternative hooks"],"sections":[{"heading":"...","narration":"4-9 sentences","visual":"what should be on screen","query":"specific footage search for this section","broll":"2-4 word stock-video search for atmosphere, no brand or product names (e.g. candlelit palace hall)"}],"ending":"2-3 sentences"}.${prev?.feedback ? `\nAddress this feedback: ${prev.feedback}` : ''}`;
}

export async function script(story: Doc, report: Report) {
  const s = getSettings();
  const facts = verifiedClaims(story);
  if (!facts.length) throw new Error('No verified claims to write from — review research first');
  const prev = currentScript(story);
  report(15, 'Drafting script');
  const long = isLongform(story), lv: any = s.voice;
  const out = await llmJson<any>(long ? longformScriptPrompt(story, facts, s, prev) : 
    `Write a ${s.runner.format === 'landscape' ? '60-90 second' : '25-35 second YouTube Short (this channel\'s best Shorts run 18-33 s; the first sentence must state the most striking verified figure or who owns it)'} luxury video script for the channel "${s.brand.channelName}".
Subject: ${story.research?.entity || story.title}. Angle: ${story.angle || story.research?.angle}.
Use ONLY these verified facts (do not invent numbers):\n- ${facts.join('\n- ')}
Voice: sophisticated, cinematic, precise; no hype words. Never use: ${s.brand.bannedPhrases.join('; ')}.
Return JSON {"title":"<=60 chars","thumbText":"<=4 words; include the most striking VERIFIED figure when there is one (e.g. $6 MILLION, ONE OF ONE)","hook":"<=20 words, ${story.hookStyle ? `written as a ${story.hookStyle} hook` : 'a question or striking statement'}","hooks":["2 alternative hooks"],"sections":[{"heading":"...","narration":"1-3 sentences","visual":"what is on screen","query":"specific footage search e.g. 'Patek Philippe 5270 dial close-up'"}],"ending":"one short line that asks the viewer to follow for the next story from the vault (subscribers are the channel's main bottleneck; 0.3% of viewers subscribe) — specific, in the channel voice, no begging"}. 3-5 sections.${prev?.feedback ? `\nAddress this feedback: ${prev.feedback}` : ''}`, { storyId: story.id, temperature: 0.8, task: 'script' });
  if (!out.hook || !Array.isArray(out.sections) || !out.sections.length) throw new Error('Model returned an incomplete script');
  report(70, 'Analyzing structure');
  let analysis = analyzeScript(out, { bannedPhrases: s.brand.bannedPhrases, verifiedText: facts.join(' '), ...analysisOpts(story) });
  // Self-correction: models sometimes add figures from memory. Ask for a rewrite (max 2) naming the unverified figures.
  for (let attempt = 1; attempt <= 2 && (analysis.unsupportedNumbers.length || analysis.banned.length); attempt++) {
    report(70 + attempt * 5, `Removing unverified figures (${analysis.unsupportedNumbers.join(', ')})`);
    const fixed = await llmJson<any>(`Rewrite this script JSON keeping the same structure and voice. Remove or rephrase every sentence containing these unverified figures: ${analysis.unsupportedNumbers.join(', ') || 'none'}. Remove these phrases: ${analysis.banned.join('; ') || 'none'}. Do not introduce any number that is not in this verified list:\n- ${facts.join('\n- ')}\n\nSCRIPT JSON:\n${JSON.stringify(out)}`, { storyId: story.id, temperature: 0.3, task: 'script' });
    if (!fixed.hook || !Array.isArray(fixed.sections) || !fixed.sections.length) break;
    Object.assign(out, fixed);
    analysis = analyzeScript(out, { bannedPhrases: s.brand.bannedPhrases, verifiedText: facts.join(' '), ...analysisOpts(story) });
    events.log('info', 'script', `Self-correction pass ${attempt}: ${analysis.unsupportedNumbers.length ? `still unverified: ${analysis.unsupportedNumbers.join(', ')}` : 'all figures verified'}`, story.id);
  }
  // Duration gate: fit the Short before any voice/footage/render work. Shorten by meaning (max 2 passes), never by
  // speeding the voice up; if it still doesn't fit, stop here with the numbers.
  const maxSec = long ? (s.runner as any).longformMaxSec ?? 660 : s.runner.maxShortSec ?? 60, wpm = long ? measuredWpm(lv.longformVoice || 'dan') : shortsOrpheus() ? measuredWpm(lv.shortsVoice || 'dan') : measuredWpm();
  let est = estimateNarrationSec(out, wpm);
  for (let attempt = 1; attempt <= 2 && est > maxSec; attempt++) {
    const target = Math.floor(((maxSec - 0.18 * (out.sections.length + 1)) / 60) * wpm * 0.95);
    report(85, `Shortening script (~${est}s > ${maxSec}s)`);
    const shorter = await llmJson<any>(`Shorten this script JSON to at most ${target} words of narration in total (hook + sections + ending), keeping the same JSON structure, the strongest verified facts, the hook's meaning and the ending. Do not add any fact or number.\n${JSON.stringify({ title: out.title, thumbText: out.thumbText, hook: out.hook, hooks: out.hooks, sections: out.sections, ending: out.ending })}`, { task: 'script', storyId: story.id });
    if (!shorter?.hook || !Array.isArray(shorter.sections) || !shorter.sections.length) break;
    Object.assign(out, shorter);
    analysis = analyzeScript(out, { bannedPhrases: s.brand.bannedPhrases, verifiedText: facts.join(' '), ...analysisOpts(story) });
    est = estimateNarrationSec(out, wpm);
    events.log('info', 'script', `Shortening pass ${attempt}: ~${est}s at the measured ${wpm} wpm (limit ${maxSec}s)`, story.id);
  }
  analysis = { ...analysis, runtimeSec: Math.round(est) };
  if (long) {
    // Too short: one pass to add depth from verified facts; never padding. Below the floor the story is not long-form material.
    const minSec = (s.runner as any).longformMinSec ?? 480, floor = (s.runner as any).longformFloorSec ?? 420;
    if (est < minSec) {
      report(88, `Adding depth (~${est}s < ${minSec}s)`);
      const deeper = await llmJson<any>(`This documentary script is ${Math.round(est / 60)} minutes; it should be ${Math.round(minSec / 60)}-${Math.round(maxSec / 60)} minutes. Expand it using ONLY these verified facts and genuine context — add explanation, consequences and comparisons that are supported; do not repeat points, do not pad, do not invent facts. Keep the same JSON structure.\nFACTS:\n- ${facts.join('\n- ')}\nSCRIPT:\n${JSON.stringify({ title: out.title, thumbText: out.thumbText, hook: out.hook, hooks: out.hooks, sections: out.sections, ending: out.ending })}`, { task: 'script', storyId: story.id });
      if (deeper?.hook && Array.isArray(deeper.sections) && deeper.sections.length) { Object.assign(out, deeper); analysis = analyzeScript(out, { bannedPhrases: s.brand.bannedPhrases, verifiedText: facts.join(' '), ...analysisOpts(story) }); est = estimateNarrationSec(out, wpm); analysis = { ...analysis, runtimeSec: Math.round(est) }; }
      events.log('info', 'script', `Long-form depth pass: ~${est}s at ${wpm} wpm`, story.id);
    }
    if (est < floor) throw new JobError(`Not enough verified material for a long-form video: ~${Math.round(est / 60)} min after a depth pass (minimum ${Math.round(floor / 60)} min) — research a broader subject or produce it as a Short`, 'quality');
  }
  if (est > maxSec) throw new JobError(`Script too long: ~${est}s at the voice's measured ${wpm} wpm exceeds the ${maxSec}s limit after 2 shortening passes — edit the script or choose a narrower angle`, 'quality');
  const version = (story.scripts?.length || 0) + 1;
  docs.put('story', { id: story.id, scripts: [...(story.scripts || []), { version, at: new Date().toISOString(), author: 'ai', generatedBy: provenance(story.id, 'script'), ...out, analysis }], scriptVersion: version });
  events.log(analysis.issues.length ? 'warn' : 'success', 'script', `Script v${version}: ${analysis.words} words, ~${analysis.runtimeSec}s, ${analysis.issues.length} issue(s)`, story.id);
}

export function saveScriptEdit(story: Doc, edit: any) {
  const s = getSettings();
  const base = currentScript(story) || {};
  const merged = { ...base, ...edit };
  const analysis = analyzeScript(merged, { bannedPhrases: s.brand.bannedPhrases, verifiedText: verifiedClaims(story).join(' '), ...analysisOpts(story) });
  const version = (story.scripts?.length || 0) + 1;
  docs.put('story', { id: story.id, scripts: [...(story.scripts || []), { ...merged, version, at: new Date().toISOString(), author: 'user', analysis }], scriptVersion: version });
  events.log('info', 'script', `Script v${version} saved by editor`, story.id);
  return invalidateFrom(docs.get('story', story.id)!, 'voice');
}

export const narrationText = (sc: any) => [sc.hook, ...sc.sections.map((x: any) => x.narration), sc.ending].join(' ').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- voice + captions
/** Kokoro am_adam narration (default) with word timestamps → loudness-normalized AAC, aligned caption cues, SRT and WebVTT. */
export async function voice(story: Doc, report: Report) {
  const s = getSettings();
  const sc = currentScript(story);
  if (!sc) throw new Error('No script');
  const segments = [sc.hook, ...sc.sections.map((x: any) => x.narration), sc.ending].map((t: string) => t.trim()).filter(Boolean);
  const text = narrationText(sc);
  const version = (story.narrationsHistory?.length || 0) + (story.narrations?.length || 0) + 1;
  const dir = storyDir(story.id);
  const file = path.join(dir, `narration-v${version}.m4a`);
  const wav = path.join(dir, `narration-v${version}.wav`);
  let provider: 'kokoro' | 'macos_say' | 'orpheus' = isLongform(story) || shortsOrpheus() ? 'orpheus' : s.voice.provider;
  let kk: Awaited<ReturnType<typeof kokoroSynthesize>> | null = null;
  let speed = s.voice.kokoroSpeed;
  let pacing: any = null;
  let forced: Awaited<ReturnType<typeof orpheusAlign>> | null = null;
  // Pacing: Kokoro leaves ~0.3s of lead-in and ~1.1s between sentences, which reads as dead air on a Short.
  // Shorten pauses over 0.5s to 0.32s and remap every word/segment timestamp so captions and cuts stay in sync.
  const synth = async () => {
    const raw = await kokoroSynthesize(segments.map(t => applyPronunciations(t, s.pronunciations)), wav, s.voice.kokoroVoice, speed);
    const cuts = silenceCuts(await silences(wav, 0.3), raw.duration);
    if (cuts.saved < 0.05) { pacing = { removedSeconds: 0, pausesShortened: 0 }; return { ...raw, master: wav }; }
    const paced = path.join(dir, `narration-v${version}.paced.wav`);
    await keepRanges(wav, paced, cuts.keep);
    pacing = { removedSeconds: cuts.saved, pausesShortened: cuts.removed.length, rawDuration: raw.duration };
    return { ...raw, master: paced, duration: +(raw.duration - cuts.saved).toFixed(3), words: raw.words.map(w => ({ ...w, start: cuts.remap(w.start), end: cuts.remap(w.end) })), segments: raw.segments.map(g => ({ ...g, start: cuts.remap(g.start), end: cuts.remap(g.end) })) };
  };
  if (provider === 'orpheus') {
    // Long-form: local Orpheus only. If it is unavailable the job fails with the reason — never another voice.
    const lv: any = s.voice, vName = (isLongform(story) ? lv.longformVoice : lv.shortsVoice) || 'dan';
    report(10, `Orpheus ${vName} — synthesizing ${segments.length} sections locally (about 2× real time)`);
    try {
      const raw = await orpheusSynthesize(segments.map(t => applyPronunciations(t, s.pronunciations)), wav, vName, lv.orpheusModel || 'mlx-community/orpheus-3b-0.1-ft-4bit');
      kk = { ...raw, master: wav } as any;
      // A Short must stay under 60 s; Orpheus is not sped up (that would undo the natural delivery) — the script is shortened instead.
      if (!isLongform(story) && raw.duration > 59.5) throw new JobError(`Narration ran ${raw.duration.toFixed(1)}s — over the 60 s Shorts limit; shorten the script`, 'quality');
      await normalizeAudio(wav, file, isLongform(story) ? lv.longformLufs ?? -16 : s.voice.targetLufs);
      report(60, 'Aligning every word to the audio for caption timing');
      try { forced = await orpheusAlign(wav); kk = { ...kk!, words: forced.words }; }
      catch (e: any) { events.log('warn', 'voice', `Forced alignment unavailable (${e.message}) — captions use sentence-exact timing and QC will flag it`, story.id); }
    } catch (e: any) { if (e instanceof JobError) throw e; throw new JobError(`Orpheus narration failed: ${e.message} — long-form never falls back to another voice`, /not installed/.test(e.message) ? 'permanent' : 'transient'); }
  }
  if (provider === 'kokoro') {
    try {
      report(15, `Kokoro ${s.voice.kokoroVoice} — synthesizing ${segments.length} segments`);
      let r = await synth();
      // Shorts must stay under 60 s: speed the voice up slightly (max 1.2×) instead of overrunning.
      if (s.runner.format === 'shorts' && r.duration > 57.5) {
        speed = Math.min(1.2, +(speed * r.duration / 56).toFixed(2));
        report(45, `Narration ${r.duration.toFixed(1)}s — re-voicing at ${speed}× to fit 60 s`);
        events.log('warn', 'voice', `Kokoro narration ran ${r.duration.toFixed(1)}s; re-voiced at ${speed}× speed to fit the Shorts limit`, story.id);
        r = await synth();
        if (r.duration > 59.5) throw new JobError(`Script too long for a Short even at ${speed}× (${r.duration.toFixed(1)}s) — shorten the script`, 'quality');
      }
      kk = r;
      await normalizeAudio(r.master, file, s.voice.targetLufs);
    } catch (e: any) {
      if (e instanceof JobError) throw e;
      if (s.voice.fallback !== 'macos_say') throw new JobError(`Kokoro unavailable: ${e.message}. Fallback is set to "block" — fix Kokoro or choose the labelled macOS fallback in Voice settings.`, 'transient');
      events.log('warn', 'voice', `Kokoro failed (${e.message}); using the labelled macOS say fallback — QC will flag this`, story.id);
      provider = 'macos_say'; kk = null; pacing = null;
    }
  }
  if (provider === 'macos_say') {
    report(20, `macOS say (${s.voice.voice}) — fallback voice`);
    await narrate(applyPronunciations(text, s.pronunciations), file, s.voice.voice, s.voice.rate, s.voice.targetLufs);
  }
  report(70, 'Measuring loudness & aligning captions');
  const p = await probe(file);
  const lufs = await loudness(file);
  let cues: Cue[], alignment: any;
  if (kk && kk.words.length) {
    ({ cues, alignment } = captionsFromWords(story, text, kk.words, p.duration, provider === 'orpheus' ? (forced ? 'forced' : 'sentence') : 'kokoro', forced, path.join(dir, `narration-v${version}.words.json`)));
    alignment.timedWords = kk.timed_words;
  } else {
    cues = buildCaptions(text, p.duration, s.captions.wordsPerCaption).map(c => ({ ...c, words: c.text.split(' ').length, highlight: null }));
    alignment = { method: 'proportional estimate (no word timestamps — fallback voice)', matchedPct: 0, uncertain: true };
  }
  const srt = path.join(dir, `captions-v${version}.srt`), vtt = path.join(dir, `captions-v${version}.vtt`);
  writeFileSync(srt, toSrt(cues)); writeFileSync(vtt, toVtt(cues));
  const wpm = Math.round(text.split(/\s+/).length / (p.duration / 60));
  const tts = kk ? { provider: provider === 'orpheus' ? 'orpheus' : 'kokoro', voice: kk.voice, model: kk.model, engineVersion: kk.kokoro_version, speed, sampleRate: kk.sample_rate, rawFile: mediaUrl(wav), synthSeconds: kk.elapsed_s } : { provider: 'macos_say', voice: s.voice.voice, rate: s.voice.rate };
  docs.put('story', { id: story.id, narrations: [{ version, scriptVersion: sc.version, at: new Date().toISOString(), tts, voice: tts.voice, provider: tts.provider, file: mediaUrl(file), srt: mediaUrl(srt), vtt: mediaUrl(vtt), duration: +p.duration.toFixed(2), loudness: lufs, wpm, cues, alignment, segments: kk?.segments || null, pacing }] });
  events.log(kk ? 'success' : 'warn', 'voice', `Narration v${version} (${tts.provider} ${tts.voice}): ${p.duration.toFixed(1)}s at ${lufs.integratedLufs} LUFS, ${wpm} wpm, captions ${alignment.method}${kk ? ` ${Math.round(alignment.matchedPct * 100)}% matched` : ''}`, story.id);
}

// ---------------------------------------------------------------- footage
async function fileHash(f: string) { return createHash('sha256').update(readFileSync(f)).digest('hex').slice(0, 16); }

export async function registerAsset(file: string, meta: Record<string, any>) {
  const hash = await fileHash(file);
  const dupe = docs.list('asset').find(a => a.hash === hash);
  if (dupe) { if (file !== abs(dupe.file)) rmSync(file, { force: true }); return { asset: dupe, duplicate: true }; }
  let info: any = {};
  try { const p = await probe(file); info = { duration: p.duration || undefined, width: p.video?.width, height: p.video?.height }; } catch { /* non-media */ }
  return { asset: docs.put('asset', { ...meta, ...info, hash, file: mediaUrl(file), size: statSync(file).size, usage: meta.usage || [] }), duplicate: false };
}

/** Score a candidate against the story subject and scene query; returns relevance and a subject class. */
export function matchSubject(entity: string, query: string, text: string) {
  // Subject words keep short model codes ("GR GT", "M3", "41"): dropping them made any "Toyota …" title an exact match
  // for "Toyota GR GT". Exact needs the distinctive words; the brand word alone is brand-level at most.
  const ent = subjectTokens(entity), hay = new Set(subjectTokens(text));
  const entityCov = ent.length ? ent.filter(t => hay.has(t)).length / ent.length : 0, queryCov = coverage(query, text);
  const brandOnly = ent.length > 1 && hay.has(ent[0]) && !ent.slice(1).some(t => hay.has(t));
  // Model codes (short words, words with digits: "S", "GR", "41") identify the exact subject and must all be present.
  const codes = ent.slice(1).filter(t => t.length <= 3 || /\d/.test(t));
  const exact = !brandOnly && entityCov >= 0.6 && codes.every(t => hay.has(t));
  const subject = exact ? 'exact' : entityCov >= 0.34 || (ent.length > 0 && hay.has(ent[0])) ? 'brand' : queryCov >= 0.5 ? 'related' : 'none';
  return { relevance: +(0.65 * entityCov + 0.35 * queryCov).toFixed(2), subject, entityCov: +entityCov.toFixed(2), queryCov: +queryCov.toFixed(2) };
}

export async function footage(story: Doc, report: Report, onlySection: number | undefined = story.footageRescan ?? undefined) {
  const s = getSettings();
  if (story.footageRescan != null) docs.put('story', { id: story.id, footageRescan: null });
  const sc = currentScript(story);
  if (!sc) throw new Error('No script');
  const entity = story.research?.entity || story.title;
  const orientation = isLongform(story) || s.runner.format === 'landscape' ? 'landscape' : 'portrait';
  const minEdge = 900;
  const library = docs.list('asset').filter(a => a.type !== 'audio' && a.source !== 'render');
  const prevRejected: Record<string, string> = Object.fromEntries((story.footage?.candidates || []).filter((c: any) => c.rejected && c.rejectedBy === 'user').map((c: any) => [c.id, c.rejectReason]));
  const single = onlySection != null && story.footage?.scriptVersion === sc.version;
  const raw: any[] = [];
  const unavailable: string[] = [];
  const push = (c: any) => raw.push(c);
  const sections = sc.sections.map((_: any, i: number) => i).filter((i: number) => !single || i === onlySection);

  // Commons full-text search fails on qualifiers like "(1911)" and on long phrases: search the plain name, short scene terms.
  const searchName = entity.replace(/\s*\([^)]*\)/g, '').trim() || entity;
  report(5, `Searching Wikimedia Commons for “${searchName}”`);
  const commonsBySubject = await commonsSearch(searchName, isLongform(story) ? 30 : 12).catch(e => { unavailable.push(`Commons error: ${e.message}`); return []; });
  // Freely licensed motion footage of the subject (Commons hosts some CC/PD video); originals only, size-capped.
  // Long-form: ~100 shots need far more distinct images than search returns — add the subject's Commons family,
  // dealt round-robin so each scene gets different pictures (the subject gate still judges every one).
  const family = isLongform(story) ? await commonsFamily(commonsBySubject.map(c => c.file), searchName, 150).catch(e => { unavailable.push(`Commons family error: ${e.message}`); return []; }) : [];
  // Real motion footage of the subject itself (Pexels has real cars, hotels, watches); judged like any candidate.
  // Long-form covers the subject from every angle like a real car/watch/yacht film (exterior, interior, details…):
  // one search per angle, de-duplicated. Each clip is still judged on whether it shows the subject.
  const angles = ['', ...(ANGLES[story.category] || []).slice(0, isLongform(story) ? 9 : 2)]; // Shorts: two extra angles for real motion
  const pexelsSubject = [...new Map((await Promise.all(angles.map(a => pexelsVideos(`${searchName}${a ? ` ${a}` : ''}`, orientation, a ? 6 : 15).then(r => r.items).catch(e => { unavailable.push(`Pexels error: ${e.message}`); return [] as any[]; })))).flat().map((v: any) => [v.id, v])).values()];
  const commonsVideo = (await commonsSearch(searchName, 6, 'video').catch(() => [])).filter(v => (v.bytes || 0) < 200e6 && (v.duration || 0) >= 3);
  for (const i of sections) {
    const sec = sc.sections[i];
    report(10 + (i / sc.sections.length) * 80, `Scene ${i + 1}: “${sec.query}”`);
    const q = sec.query || sec.heading;
    for (const a of library) push({ id: `lib-${a.id}-${i}`, section: i, kind: a.type, source: 'library', title: a.title, text: `${a.title} ${(a.tags || []).join(' ')}`, thumb: a.thumbnail || (a.type === 'image' ? a.file : null), preview: a.type === 'video' ? a.file : null, duration: a.duration, width: a.width, height: a.height, license: a.license, author: a.attribution, rights: a.rights || rightsForLicense(a.license), assetId: a.id, originUrl: a.originUrl?.split('?')[0], ownerTagged: a.source === 'upload' });
    const perScene = await commonsSearch(`${searchName} ${q.split(/\s+/).filter((w: string) => !searchName.toLowerCase().includes(w.toLowerCase())).slice(0, 3).join(' ')}`, 6).catch(() => []);
    for (const c of [...commonsBySubject, ...perScene, ...family.filter((_, k) => k % sc.sections.length === i)]) push({ id: `${c.id}-${i}`, section: i, kind: 'image', source: 'wikimedia', title: c.title, text: `${c.title} ${c.description}`, thumb: c.thumb, downloadUrl: c.downloadUrl, pageUrl: c.pageUrl, author: c.author, license: c.license, width: c.width, height: c.height, mime: c.mime, rights: rightsForLicense(c.license) });
    for (const v of pexelsSubject) push({ id: `${v.id}-s${i}`, section: i, kind: 'video', source: 'pexels', title: v.title, text: v.title, thumb: v.thumbnail, preview: v.preview, downloadUrl: v.downloadUrl, pageUrl: v.pageUrl, author: v.author, license: v.license, duration: v.duration, rights: 'cleared' });
    for (const c of commonsVideo) push({ id: `${c.id}-${i}`, section: i, kind: 'video', source: 'wikimedia', title: c.title, text: `${c.title} ${c.description}`, thumb: c.thumb, downloadUrl: c.downloadUrl, pageUrl: c.pageUrl, author: c.author, license: c.license, width: c.width, height: c.height, duration: c.duration, mime: c.mime, rights: rightsForLicense(c.license) });
    try {
      // Long-form B-roll: generic motion footage for atmosphere, searched by the script's broll phrase (never the subject).
      if (isLongform(story)) {
        const bq = String(sec.broll || BROLL[story.category] || 'luxury interior detail').slice(0, 60);
        const br = await pexelsVideos(bq, orientation, 3);
        for (const v of br.items) push({ id: `${v.id}-b${i}`, section: i, kind: 'video', source: 'pexels', broll: true, brollQuery: bq, title: v.title, text: `${v.title} ${bq}`, thumb: v.thumbnail, preview: v.preview, downloadUrl: v.downloadUrl, pageUrl: v.pageUrl, author: v.author, license: v.license, duration: v.duration, rights: 'cleared' });
      }
      const px = await pexelsVideos(q, orientation, 4);
      if (!px.available) unavailable.push('Pexels (no API key)');
      for (const v of px.items) push({ id: `${v.id}-${i}`, section: i, kind: 'video', source: 'pexels', title: v.title, text: v.title, thumb: v.thumbnail, preview: v.preview, downloadUrl: v.downloadUrl, pageUrl: v.pageUrl, author: v.author, license: v.license, duration: v.duration, rights: 'cleared' });
    } catch (e: any) { unavailable.push(`Pexels error: ${e.message}`); }
  }
  // YouTube is research-only: comparable videos are listed as references (never downloaded, never rendered).
  // One lookup per story (100 quota units) instead of one per scene; reuse the demand study when it exists.
  let references: any[] = story.footage?.references || [];
  if (!single) {
    references = (story.ytDemand?.videos || []).slice(0, 6).map((v: any) => ({ title: v.title, channel: v.channel, url: v.url, views: v.views, from: 'demand study' }));
    if (!references.length) {
      try {
        const yt = await youtubeSearch(entity, 5);
        if (!yt.available) unavailable.push(`YouTube reference search (${yt.reason})`);
        references = yt.items.map((v: any) => ({ title: v.title, channel: v.author, url: v.pageUrl, from: 'reference search' }));
      } catch (e: any) { unavailable.push(`YouTube error: ${e.message}`); }
    }
  }

  // Score, dedupe and reject unsuitable candidates with an explicit reason.
  // The same picture can arrive twice (Commons search + an earlier download now in the library): key by origin.
  const seen = new Set<string>();
  const fresh = raw.filter(c => { const k = `${c.section}|${mediaKey(c)}`; if (seen.has(k)) return false; seen.add(k); return true; }).map(c => {
    const sec = sc.sections[c.section];
    // Long-form covers a subject family (all Imperial eggs), so a year qualifier like "(1911)" must not demand one specific item.
    const m = matchSubject(isLongform(story) ? searchName : entity, sec.query || sec.heading, c.text);
    let reject: string | null = prevRejected[c.id] || null;
    if (!reject && c.rights === 'blocked') reject = `License not usable on a commercial channel (${c.license})`;
    if (!reject && m.subject === 'none' && !c.broll && !(c.ownerTagged && m.queryCov >= 0.5)) reject = `Does not depict ${entity} (subject match ${Math.round(m.entityCov * 100)}%)`;
    if (!reject && c.kind === 'image' && c.width && c.height && Math.max(c.width, c.height) < minEdge) reject = `Too low resolution (${c.width}×${c.height})`;
    if (!reject && /\b(logo|icon|map|diagram|chart|signature|coat of arms)\b/i.test(c.text)) reject = 'Logo/diagram, not footage of the subject';
    if (!reject && /\b(cmc|modell|modello|maquette|miniature|scale model|model car|model kit|toy|replica|lego|die-?cast|figurine|1[:\/](8|12|18|24|32|43|64))\b/i.test(c.text)) reject = 'Scale model or replica, not the real subject';
    if (!reject && /\b(counterfeit|fake|faked|copied|copy of|knock-?offs?|imitation|forg(ed|ery)|illegal(ly)?|seized|bootleg)\b/i.test(c.text)) reject = 'Counterfeit, copy or seized item — not the genuine subject';
    if (!reject && c.kind === 'video' && c.duration && c.duration < 2) reject = 'Clip shorter than 2s';
    const { text, ...rest } = c;
    return { ...rest, relevance: m.relevance, subject: m.subject, rejected: !!reject, rejectReason: reject, rejectedBy: prevRejected[c.id] ? 'user' : reject ? 'auto' : null, clipStart: c.kind === 'video' && c.duration ? +Math.min(c.duration * 0.1, 3).toFixed(1) : 0 };
  });
  const candidates = [...(single ? story.footage.candidates.filter((c: any) => c.section !== onlySection) : []), ...fresh].sort((a, b) => b.relevance - a.relevance);

  // One primary pick per scene: cleared, not rejected, prefer exact subject, avoid repeating the same media.
  const selection: Record<number, string | null> = single ? { ...story.footage.selection } : {};
  const used = new Set<string>(single ? Object.entries(selection).filter(([k]) => +k !== onlySection).map(([, v]) => candidates.find(c => c.id === v)).filter(Boolean).map(mediaKey) : []);
  const rank = (c: any) => ({ exact: 3, brand: 2, related: 1, none: 0 } as any)[c.subject] * 10 + c.relevance + (c.kind === 'video' ? 0.5 : 0);
  for (const i of sections) {
    const ok = candidates.filter(c => c.section === i && !c.broll && !c.rejected && c.rights === 'cleared').sort((a, b) => rank(b) - rank(a));
    const pick = ok.find(c => !used.has(mediaKey(c))) || ok[0];
    selection[i] = pick?.id ?? null;
    if (pick) used.add(mediaKey(pick));
  }
  const missing = sc.sections.map((_: any, i: number) => i).filter((i: number) => !selection[i]);
  const coverage_ = sc.sections.map((sec: any, i: number) => { const c = candidates.find(x => x.id === selection[i]); return { section: i, heading: sec.heading, candidateId: c?.id || null, subject: c?.subject || null, available: candidates.filter(x => x.section === i && !x.rejected && x.rights === 'cleared').length, rejected: candidates.filter(x => x.section === i && x.rejected).length }; });
  const plan = scenePlan(story, sc, candidates, selection);
  docs.put('story', { id: story.id, footage: { at: new Date().toISOString(), scriptVersion: sc.version, entity, candidates: pruneCandidates(candidates, selection), selection, missing, coverage: coverage_, scenePlan: plan, references, unavailable: [...new Set(unavailable)] } });
  const rejected = candidates.filter(c => c.rejected).length;
  const gate = footageGate(story, sc, candidates, selection);
  if (!gate.ok) {
    events.log('error', 'footage', `Pre-render footage gate: ${gate.reason}`, story.id);
    docs.put('story', { id: story.id, footage: { ...docs.get('story', story.id)!.footage, gate } });
    throw new JobError(`Footage not good enough to render: ${gate.reason}`, 'quality');
  }
  if (missing.length) events.log('warn', 'footage', `No cleared subject footage for ${missing.length}/${sc.sections.length} scene(s); ${rejected} candidate(s) rejected`, story.id);
  else events.log('success', 'footage', `${single ? `Scene ${onlySection! + 1} re-searched; s` : 'S'}ubject footage selected for all ${sc.sections.length} scenes (${rejected} unsuitable candidates rejected)`, story.id);
}

/** Keep what the story can use: selected, usable (not rejected), user-rejected (so they stay rejected on rescan) and a
 *  few automatic rejections per scene for diagnostics. Storing every rejected library/search hit made each story
 *  ~3,700 candidates (~3 MB) and froze the app when all stories were loaded. */
export const KEEP_AUTO_REJECTED_PER_SCENE = 8;
export function pruneCandidates(candidates: any[], selection: Record<number, string | null>) {
  const selected = new Set(Object.values(selection).filter(Boolean));
  const autoKept: Record<number, number> = {};
  return candidates.filter(c => {
    if (selected.has(c.id) || !c.rejected || c.rejectedBy === 'user') return true;
    autoKept[c.section] = (autoKept[c.section] || 0) + 1;
    return autoKept[c.section] <= KEEP_AUTO_REJECTED_PER_SCENE;
  });
}

/** Pre-render gate: share of narration time whose selected footage is the actual subject (exact or brand-level). The
 *  same measure QC uses afterwards, applied before rendering so a video of placeholders is never produced. */
export function footageGate(story: Doc, sc: any, candidates: any[], selection: Record<number, string | null>) {
  const min = getSettings().runner.minSubjectShare ?? 0.6;
  const nar = story.narrations?.[0];
  const times = nar ? sectionTimes(sc, nar) : null;
  const scenes = sc.sections.map((sec: any, i: number) => {
    const c = candidates.find(x => x.id === selection[i]);
    const dur = times ? Math.max(0, times[i].end - times[i].start) : 1;
    return { scene: i + 1, heading: sec.heading, seconds: +dur.toFixed(1), selected: c ? { id: c.id, title: c.title, subject: c.subject, source: c.source, license: c.license } : null, matched: !!c && ['exact', 'brand'].includes(c.subject) };
  });
  const total = scenes.reduce((a: number, x: any) => a + x.seconds, 0) || 1;
  // Exact subject footage counts fully; brand-level (same maker, different model/place) counts half — a Toyota Mirai
  // part is not footage of a Toyota GR GT.
  const weight = (x: any) => x.selected?.subject === 'exact' ? 1 : x.selected?.subject === 'brand' ? 0.5 : 0;
  const share = +(scenes.reduce((a: number, x: any) => a + x.seconds * weight(x), 0) / total).toFixed(2);
  const bad = scenes.filter((x: any) => weight(x) < 1);
  const ok = share >= min;
  const reason = ok ? `${Math.round(share * 100)}% of narration has subject footage` : `only ${Math.round(share * 100)}% of narration has footage of “${story.footage?.entity || story.research?.entity || story.title}” (need ${Math.round(min * 100)}%). ${bad.map((x: any) => `Scene ${x.scene} (${x.heading}): ${x.selected ? `${x.selected.subject === 'brand' ? 'brand-level only (counts half)' : `only ${x.selected.subject}-level match`} “${String(x.selected.title).slice(0, 50)}”` : 'no cleared footage'}`).join('; ')}`;
  return { ok, share, min, scenes, reason, at: new Date().toISOString() };
}

/** Map every narration section to its visual requirement, timing, ranked options, license and confidence. */
export function scenePlan(story: Doc, sc: any, candidates: any[], selection: Record<number, string | null>) {
  const nar = story.narrations?.[0];
  const times = nar ? sectionTimes(sc, nar) : null;
  const conf = (c: any) => +Math.min(1, ({ exact: 0.8, brand: 0.55, related: 0.3, none: 0 } as any)[c.subject] + 0.2 * c.relevance).toFixed(2);
  return sc.sections.map((sec: any, i: number) => {
    const ok = candidates.filter(c => c.section === i && !c.rejected && c.rights === 'cleared').sort((a, b) => conf(b) - conf(a));
    const sel = candidates.find(c => c.id === selection[i]);
    const warnings = [
      !sel ? 'No cleared footage — an original title/stat card will be used' : '',
      sel && sel.subject !== 'exact' ? `Best match is ${sel.subject}-level, not the exact ${story.research?.entity || 'subject'}` : '',
      ok.length < 2 ? 'Fewer than 2 usable options — expect a re-framed repeat if the scene is long' : '',
    ].filter(Boolean);
    return {
      section: i, heading: sec.heading, narration: sec.narration, requirement: sec.visual, query: sec.query,
      start: times ? +times[i].start.toFixed(2) : null, end: times ? +times[i].end.toFixed(2) : null, timing: times ? times[i].method : 'pending narration',
      options: ok.slice(0, 4).map(c => ({ id: c.id, title: c.title, source: c.source, kind: c.kind, license: c.license, author: c.author, subject: c.subject, confidence: conf(c) })),
      selected: sel ? { id: sel.id, title: sel.title, source: sel.source, kind: sel.kind, license: sel.license, author: sel.author, pageUrl: sel.pageUrl, subject: sel.subject, confidence: conf(sel), inspected: !!sel.inspected } : null,
      fallback: sel ? null : 'title/stat card', warnings,
    };
  });
}
/** Download/resolve the selected candidate into a local file, recording it in the rights ledger. */
async function materialize(story: Doc, cand: any): Promise<{ file: string; kind: 'image' | 'video' } | null> {
  if (!cand) return null;
  if (cand.assetId) { const a = docs.get('asset', cand.assetId); if (a) { docs.put('asset', { id: a.id, usage: [...new Set([...(a.usage || []), story.id])] }); return { file: abs(a.file), kind: a.type === 'image' ? 'image' : 'video' }; } }
  if (!cand.downloadUrl) return null;
  const known = docs.list('asset').find(a => a.originUrl === cand.downloadUrl);
  if (known) {
    // A cloud runner may not hold every library file (only active stories' media is fetched): re-fetch from the origin.
    if (!existsSync(abs(known.file))) { mkdirSync(path.dirname(abs(known.file)), { recursive: true }); await download(cand.downloadUrl, abs(known.file)); }
    docs.put('asset', { id: known.id, usage: [...new Set([...(known.usage || []), story.id])] }); return { file: abs(known.file), kind: known.type === 'image' ? 'image' : 'video' };
  }
  const dir = path.join(MEDIA_DIR, 'library'); mkdirSync(dir, { recursive: true });
  const ext = path.extname(new URL(cand.downloadUrl).pathname).toLowerCase() || (cand.kind === 'video' ? '.mp4' : '.jpg');
  const dest = path.join(dir, `${cand.source}-${uid()}${ext}`);
  await download(cand.downloadUrl, dest);
  // Rights ledger: where it came from, who made it, under what terms, and when we fetched it (API download only).
  const acquisition = { method: 'official API download', pageUrl: cand.pageUrl, downloadUrl: cand.downloadUrl, creator: cand.author || 'unknown', license: cand.license, terms: licenseTerms(cand.license), attribution: `“${cand.title}” by ${cand.author || 'unknown'} — ${cand.license}${cand.pageUrl ? ` (${cand.pageUrl})` : ''}`, retrievedAt: new Date().toISOString() };
  const { asset } = await registerAsset(dest, { title: cand.title, type: cand.kind === 'video' ? 'video' : 'image', source: cand.source, license: cand.license, attribution: cand.author, sourceUrl: cand.pageUrl, originUrl: cand.downloadUrl, tags: tokens(cand.title), rights: cand.rights, usage: [story.id], thumbnail: cand.thumb, acquisition });
  docs.put('asset', { id: asset.id, originUrl: cand.downloadUrl, usage: [...new Set([...(asset.usage || []), story.id])] });
  return { file: abs(asset.file), kind: cand.kind === 'video' ? 'video' : 'image' };
}

// ---------------------------------------------------------------- render
const SHOT_PAD = 0.1;
const CAPTION_COLORS: Record<string, string> = { gold: '#E9C46A', white: '#F5F5F5', rose: '#EBB4A6' };

/** The shot list this story will render with (fresh plan + stored user edits). */
export function editPlan(story: Doc) {
  const sc = currentScript(story), nar = story.narrations?.[0];
  if (!sc || !nar || !story.footage) return null;
  return planShots(story, sc, nar, new Set(numbersIn(verifiedClaims(story).join(' '))), getSettings().editor.transitions as TransitionStyle);
}

/** Cleared music bed: the story's choice, else (auto mode) the least-used cleared track tagged "music". */
function pickMusic(story: Doc) {
  const s = getSettings();
  if (story.musicAssetId === 'none' || s.editor.music === 'off') return null;
  const chosen = story.musicAssetId ? docs.get('asset', story.musicAssetId) : null;
  if (chosen) return chosen.rights === 'cleared' ? chosen : null;
  if (s.editor.music !== 'auto') return null;
  return docs.list('asset').filter(a => a.type === 'audio' && a.rights === 'cleared' && (a.tags || []).includes('music')).sort((a, b) => (a.usage?.length || 0) - (b.usage?.length || 0))[0] || null;
}

/** FFmpeg filter for one shot: framing (focus), motion (supersampled zoompan for stills), layout. */
/** Long-form "premium" treatment: whole picture over a blurred copy when its shape doesn't suit the frame, eased slow
 *  drifts instead of linear zooms. `aspect` is the source width/height when known. */
type Look = { premium: boolean; aspect?: number };
function shotFilter(inIdx: number, shot: Shot, kind: 'image' | 'video' | 'card', len: number, W: number, H: number, label: string, second?: { idx: number; kind: 'image' | 'video' }, look: Look = { premium: false }) {
  const frames = Math.max(2, Math.round(len * 30));
  const fx = shot.focusX.toFixed(3), fy = shot.focusY.toFixed(3);
  // Smoothstep easing (slow start, slow stop) reads as a deliberate camera move; linear reads as a slideshow.
  const p = look.premium ? `(on/${frames})*(on/${frames})*(3-2*on/${frames})` : `on/${frames}`;
  const amp = look.premium ? 0.55 : 1; // gentler moves: an 8-minute film drifts, a Short punches
  // Zoom path per motion (z0 → z1) and horizontal travel for pans; user zoom scales the whole move.
  const zs = shot.zoom;
  const [z0, z1, x0, x1] = ({ 'push-in': [1.0, 1.14, +fx, +fx], 'pull-out': [1.16, 1.0, +fx, +fx], 'pan-left': [1.14, 1.14, 0.8, 0.2], 'pan-right': [1.14, 1.14, 0.2, 0.8], static: [1, 1, +fx, +fx] } as Record<string, number[]>)[shot.motion];
  const zA = 1 + (z0 * zs - 1) * amp, zB = 1 + (z1 * zs - 1) * amp, xA = 0.5 + (x0 - 0.5) * amp, xB = 0.5 + (x1 - 0.5) * amp;
  const z = `(${zA.toFixed(3)}+${(zB - zA).toFixed(3)}*${p})`;
  const xp = `(${xA.toFixed(3)}+${(xB - xA).toFixed(3)}*${p})`;
  // A tall photo cover-cropped into 16:9 becomes an extreme close-up: show it whole over a blurred, darkened copy.
  const contain = look.premium && kind === 'image' && !!look.aspect && Math.abs(Math.log(look.aspect / (W / H))) > 0.3;
  const prep = (idx: number, w: number, h: number, t: string) => contain
    ? `[${idx}:v]split[${t}bg][${t}fg];[${t}bg]scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase,crop=${w * 2}:${h * 2},boxblur=40:2,eq=brightness=-0.18:saturation=0.75[${t}bgb];[${t}fg]scale=${w * 2}:${Math.round(h * 2 * 0.9)}:force_original_aspect_ratio=decrease[${t}fgs];[${t}bgb][${t}fgs]overlay=(W-w)/2:(H-h)/2`
    : `[${idx}:v]scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase,crop=${w * 2}:${h * 2}:x='(iw-ow)*${fx}':y='(ih-oh)*${fy}'`;
  const frame = (idx: number, k: 'image' | 'video', w: number, h: number, tag: string) => k === 'image'
    // 2× supersampling before zoompan keeps slow moves free of 1-px stepping.
    // Stills are decoded and scaled once, then the prepared frame is looped in memory (a 24 MP photo re-decoded 30×/s was the bottleneck).
    ? `${prep(idx, w, h, tag)},loop=loop=${frames}:size=1:start=0,setpts=N/30/TB,zoompan=z='${z}':x='(iw-iw/zoom)*${xp}':y='(ih-ih/zoom)*${fy}':d=1:s=${w}x${h}:fps=30,setsar=1,format=yuv420p[${tag}]`
    : `[${idx}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}:x='(iw-ow)*${fx}':y='(ih-oh)*${fy}',fps=30,${shot.motion === 'static' ? '' : `zoompan=z='${z}':x='(iw-iw/zoom)*${xp}':y='(ih-ih/zoom)*${fy}':d=1:s=${w}x${h}:fps=30,`}setsar=1,format=yuv420p,trim=duration=${len.toFixed(3)},setpts=PTS-STARTPTS[${tag}]`;
  if (kind === 'card') return `[${inIdx}:v]setsar=1,format=yuv420p[${label}]`;
  if (shot.layout === 'split' && second) {
    const h2 = H / 2;
    return [frame(inIdx, kind, W, h2, `${label}a`), frame(second.idx, second.kind, W, h2, `${label}b`), `[${label}a][${label}b]vstack=inputs=2,drawbox=x=0:y=${h2 - 3}:w=${W}:h=6:color=0xE9C46A@0.9:t=fill,trim=duration=${len.toFixed(3)},setpts=PTS-STARTPTS[${label}]`].join(';');
  }
  return frame(inIdx, kind, W, H, label).replace(`[${label}]`, `,trim=duration=${len.toFixed(3)},setpts=PTS-STARTPTS[${label}]`);
}

export async function render(story: Doc, report: Report, opts: { preview?: { start: number; end: number } } = {}): Promise<any> {
  const s = getSettings();
  const sc = currentScript(story), nar = story.narrations?.[0], fx = story.footage;
  if (!sc || !nar || !fx) throw new Error('Render needs script, narration and footage');
  const prof = profileFor(isLongform(story) ? 'landscape' : s.runner.format);
  const { w: W, h: H } = prof;
  const dir = storyDir(story.id);
  const version = (story.rendersHistory?.length || 0) + (story.renders?.length || 0) + 1;
  const shots = editPlan(story)!;
  const syncMethod = sectionTimes(sc, nar)[0].method;

  report(3, 'Fetching selected footage');
  const inputs: string[] = [], filters: string[] = [], scenes: any[] = [], assetErrors: any[] = [];
  const failCount: Record<string, number> = {};
  const resolve = async (id: string | null) => {
    const cand = id ? fx.candidates.find((c: any) => c.id === id) : null;
    if (!cand) return { cand: null, mat: null };
    const cleared = !cand.rejected && cand.rights === 'cleared' && (!cand.assetId || docs.get('asset', cand.assetId)?.rights !== 'blocked');
    if (!cleared) { events.log('warn', 'render', `Footage “${cand.title}” is no longer rights-cleared — not used`, story.id); return { cand: null, mat: null }; }
    // Per-asset failure isolation: one failed download degrades that shot to a card; it never fails the render.
    try { return { cand, mat: await materialize(story, cand) }; } catch (e: any) {
      // Bounded per-asset retry: failures are recorded on the candidate; after 2 the automatic plan stops choosing it.
      const failures = (failCount[id!] = (failCount[id!] ?? cand.downloadFailures ?? 0) + 1);
      assetErrors.push({ candidateId: id, title: cand.title, error: e.message, failures });
      events.log('warn', 'render', `Footage download failed for “${cand.title}” (${e.message}); shot uses a title card${failures >= 2 ? ' — skipped automatically from now on' : ' — the next render retries it once'}`, story.id);
      return { cand: null, mat: null };
    }
  };
  let idx = 0;
  for (const [n, shot] of shots.entries()) {
    // +0.1 s (3 frames) of padding: at 30 fps a shot can round down by a frame, and if the incoming shot ends before its
    // transition does, xfade stops joining and every later frame restarts at t=0 (the muxer then drops them — a silent
    // truncation of the video track). The padding is discarded by xfade; offsets and total length are unchanged.
    const len = shot.duration + (n < shots.length - 1 ? shot.transitionDur : 0) + SHOT_PAD;
    const { cand, mat } = await resolve(shot.candidateId);
    const second = shot.layout === 'split' ? await resolve(shot.secondaryId) : null;
    const kind: 'image' | 'video' | 'card' = mat?.kind || 'card';
    const addInput = (m: { file: string; kind: 'image' | 'video' }, c: any) => {
      if (m.kind === 'image') inputs.push('-i', m.file);
      else inputs.push('-ss', String(shot.clipStart ?? c.clipStart ?? 0), '-stream_loop', '-1', '-t', len.toFixed(3), '-i', m.file);
      return idx++;
    };
    let main: number;
    if (mat) main = addInput(mat, cand);
    else { inputs.push('-f', 'lavfi', '-t', len.toFixed(3), '-i', `gradients=s=${W}x${H}:c0=0x0a0a0a:c1=0x3a2a10:c2=0x16100a:speed=0.03:rate=30:seed=${n + 1}`); main = idx++; }
    const sec2 = second?.mat ? { idx: addInput(second.mat, second.cand), kind: second.mat.kind } : undefined;
    const effective = { ...shot, layout: shot.layout === 'split' && !sec2 ? 'full' as const : shot.layout };
    filters.push(shotFilter(main, effective, kind, len, W, H, `v${n}`, sec2, { premium: isLongform(story), aspect: cand?.width && cand?.height ? cand.width / cand.height : undefined }));
    scenes.push({ shot: shot.id, candidateId: cand?.id || null, secondaryId: sec2 ? second!.cand.id : null, section: shot.section, purpose: shot.purpose, start: shot.start, duration: +shot.duration.toFixed(2), sourceFile: mat ? mediaUrl(mat.file) : null, sourceKind: mat?.kind || null, visual: mat ? cand.source : 'brand-background', subject: mat ? cand.subject : null, title: mat ? cand.title : null, license: mat ? cand.license : null, author: mat ? cand.author : null, pageUrl: mat ? cand.pageUrl : null, clipStart: mat?.kind === 'video' ? cand.clipStart || 0 : null, motion: kind === 'card' ? 'static' : shot.motion, layout: effective.layout, secondaryTitle: sec2 ? second!.cand.title : null, transition: shot.transition, transitionDur: shot.transitionDur, reframe: shot.reframe, why: shot.why });
  }
  const N = shots.length;
  // Transition chain: offset_k = sum of the shot durations before k (each shot is extended by its outgoing transition).
  if (N === 1) filters.push(`[v0]null[base]`);
  else {
    let prev = 'v0', offset = 0;
    for (let n = 1; n < N; n++) {
      offset += shots[n - 1].duration;
      const out = n === N - 1 ? 'base' : `x${n}`;
      const t = shots[n - 1].transition === 'cut' ? 'fade' : shots[n - 1].transition;
      filters.push(`[${prev}][v${n}]xfade=transition=${t}:duration=${Math.max(0.04, shots[n - 1].transitionDur).toFixed(3)}:offset=${offset.toFixed(3)}[${out}]`);
      prev = out;
    }
  }
  let last = 'base';
  // Long-form grade: warm contrast, gentle vignette and fine film grain give one consistent cinematic look across
  // photos from many photographers (the slideshow feel is mostly mismatched, untreated pictures).
  if (isLongform(story)) { filters.push(`[base]eq=contrast=1.06:saturation=1.04:gamma=0.97,colorbalance=rs=0.035:bs=-0.035:rh=0.02:bh=-0.02,vignette=angle=PI/5,noise=alls=5:allf=t+u[graded]`); last = 'graded'; }
  // Text layers: captions (word-synced, hard cuts), animated callouts/kicker (fade + 40 px rise), card headings, user overlays.
  let captionMode = 'soft';
  let captionBoxes: any[] = [];
  const callouts = shots.filter(x => x.callout).map(x => ({ text: x.callout!.text, label: x.callout!.label, start: +(x.start + 0.25).toFixed(2), end: +(x.start + Math.min(x.duration, 2.6) - 0.1).toFixed(2), kicker: !x.callout!.label }));
  const cardTitles = scenes.filter(x => x.visual === 'brand-background').map(x => ({ text: sc.sections[x.section].heading, start: +(x.start + 0.2).toFixed(2), end: +(x.start + x.duration - 0.15).toFixed(2) }));
  const userOverlays = story.overlays || [];
  if (s.captions.burnIn && await textcards()) {
    report(8, 'Rendering caption cards & motion graphics');
    const cdir = path.join(dir, `captions-v${version}`); mkdirSync(cdir, { recursive: true });
    const cs = s.captions;
    // Punchy Shorts: big outlined uppercase words in the lower-middle of the frame, no backing panel.
    const punchy = prof.name === 'shorts' && (cs as any).shortsStyle === 'punchy';
    const y = punchy ? 0.62 : 1 - cs.safeBottomPct / 100 - 0.07;
    const size = punchy ? Math.round(cs.fontSize * 1.35) : prof.name === 'shorts' ? cs.fontSize : Math.round(cs.fontSize * 0.8);
    const maxWidth = W * (1 - 2 * cs.safeRightPct / 100); // symmetric margins keep text clear of the Shorts action buttons
    const cards = nar.cues.map((c: any, k: number) => ({ text: punchy ? String(c.text).toUpperCase() : c.text, out: path.join(cdir, `c${k}.png`), w: W, h: H, size, color: cs.textColor || CAPTION_COLORS[cs.theme] || '#F5F5F5', y, stroke: punchy ? 5 : prof.name === 'landscape' ? 4 : 2.5, shade: !punchy && prof.name !== 'landscape', shadeAlpha: cs.panelOpacity, maxWidth, font: prof.name === 'landscape' ? 'Avenir Next Bold' : cs.font, highlight: cs.highlight ? (punchy ? c.highlight?.toUpperCase() : c.highlight) || undefined : undefined, highlightColor: cs.highlightColor }));
    const big = prof.name === 'shorts' ? 1 : 0.8;
    const anim = [
      // Stat callout: the verified figure large in the display serif, its section label small in gold beneath; kicker: subject name up top.
      ...callouts.flatMap((o, k) => o.kicker
        ? [{ text: o.text, out: path.join(cdir, `k${k}.png`), w: W, h: H, size: Math.round(60 * big), color: '#E9C46A', y: 0.17, stroke: 3, shade: false, font: 'Avenir Next Demi Bold', maxWidth, start: o.start, end: o.end }]
        : [{ text: o.text, out: path.join(cdir, `k${k}.png`), w: W, h: H, size: Math.round(140 * big), color: '#F5F5F5', y: 0.29, stroke: 3, shade: true, shadeAlpha: 0.32, font: 'Didot Bold', maxWidth, start: o.start, end: o.end },
           { text: o.label, out: path.join(cdir, `l${k}.png`), w: W, h: H, size: Math.round(40 * big), color: '#E9C46A', y: 0.372, stroke: 2, shade: true, shadeAlpha: 0.5, font: 'Avenir Next Demi Bold', maxWidth, start: o.start, end: o.end }]),
      ...cardTitles.map((o, k) => ({ text: o.text, out: path.join(cdir, `t${k}.png`), w: W, h: H, size: Math.round(88 * big), color: '#F5F5F5', y: 0.36, shade: false, font: 'Didot Bold', maxWidth, start: o.start, end: o.end })),
      // Long-form chapters (reference style): gold chapter number over a bold uppercase sans title as each section opens.
      ...(isLongform(story) ? shots.filter(x => x.section > 0 && x.id.endsWith('-0')).flatMap(x => {
        const start = +(x.start + 0.4).toFixed(2), end = +(x.start + Math.min(x.duration, 4.2) - 0.1).toFixed(2);
        return [{ text: `CHAPTER ${x.section}`, out: path.join(cdir, `ch${x.section}.png`), w: W, h: H, size: 30, color: '#E9C46A', y: 0.105, stroke: 1.5, shade: false, font: 'Avenir Next Demi Bold', maxWidth, start, end },
                { text: String(sc.sections[x.section].heading || '').toUpperCase(), out: path.join(cdir, `cht${x.section}.png`), w: W, h: H, size: 72, color: '#F5F5F5', y: 0.165, stroke: 2.5, shade: true, shadeAlpha: 0.45, font: 'Avenir Next Heavy', maxWidth, start, end }];
      }) : []),
      ...userOverlays.map((o: any, k: number) => ({ text: o.text, out: path.join(cdir, `o${k}.png`), w: W, h: H, size: Math.round(84 * big), color: '#F5F5F5', y: o.y ?? 0.2, shade: true, font: 'Didot Bold', maxWidth, start: o.start, end: o.end })),
    ].filter(o => o.end - o.start > 0.4);
    captionBoxes = (await renderTextCards([...cards, ...anim.map(({ start, end, ...c }) => c)], path.join(cdir, 'spec.json'))).slice(0, cards.length);
    // All caption cards enter as ONE timed image sequence: one FFmpeg input per cue exhausted macOS thread/file limits
    // on long-form (~300 cues → "Resource temporarily unavailable"). Gaps are a transparent frame.
    inputs.push('-f', 'concat', '-safe', '0', '-i', await captionTrack(cards.map((c: any) => c.out), nar.cues, cdir, W, H));
    filters.push(`[${idx}:v]fps=30,format=rgba[cap];[${last}][cap]overlay=0:0:eof_action=pass[o${idx}]`);
    last = `o${idx}`; idx++;
    for (const o of anim) {
      const d = o.end - o.start;
      inputs.push('-loop', '1', '-framerate', '30', '-t', d.toFixed(3), '-i', o.out);
      filters.push(`[${idx}:v]format=rgba,fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${(d - 0.25).toFixed(3)}:d=0.25:alpha=1,setpts=PTS+${o.start}/TB[a${idx}];[${last}][a${idx}]overlay=x=0:y='if(lt(t-${o.start},0.3),40*(1-(t-${o.start})/0.3),0)':eof_action=pass[o${idx}]`);
      last = `o${idx}`; idx++;
    }
    captionMode = 'burned-in';
  }
  filters.push(`[${last}]fade=t=in:st=0:d=0.3,fade=t=out:st=${Math.max(0, nar.duration - 0.6).toFixed(2)}:d=0.6[vout]`);
  inputs.push('-i', abs(nar.file));
  const narIdx = idx++;
  let audioMap = `${narIdx}:a`;
  const music = pickMusic(story);
  let musicGain = 0, musicIn: string | undefined;
  if (music) {
    // Level the bed by measurement (tracks vary by 15+ LU), cached on the asset.
    const ml = music.lufs ?? (await loudness(abs(music.file))).integratedLufs;
    if (music.lufs == null && Number.isFinite(ml)) docs.put('asset', { id: music.id, lufs: ml });
    musicGain = +(s.editor.musicLufs - (Number.isFinite(ml) ? ml : -16)).toFixed(1);
    inputs.push('-stream_loop', '-1', '-i', abs(music.file));
    musicIn = `${idx++}:a`;
    if (!opts.preview) docs.put('asset', { id: music.id, usage: [...new Set([...(music.usage || []), story.id])] });
  }
  // Sound design: scene-aware effects from the cleared library (generated originals + verified recordings).
  const intensity = (story.editStyle?.sfx || s.editor.sfx) as Intensity;
  if (intensity !== 'off') await ensureGeneratedSfx();
  const sound = planSound(story, shots, nar.duration, intensity);
  // Effects are levelled by measurement. Textures (engine, ambience, ticks): loudness relative to the voice.
  // Short accents (impacts, whooshes, risers): peak relative to the voice's peak ceiling (-1 dBFS), since LUFS under-reads transients.
  const lvl: Record<string, { lufs: number; peak: number }> = {};
  for (const id of new Set(sound.cues.map(c => c.assetId))) {
    const a = docs.get('asset', id)!;
    let { lufs, peak } = a;
    if (lufs == null) { lufs = (await loudness(abs(a.file))).integratedLufs; if (Number.isFinite(lufs)) docs.put('asset', { id, lufs }); }
    if (peak == null) { peak = await peakDb(abs(a.file)); if (Number.isFinite(peak)) docs.put('asset', { id, peak }); }
    lvl[id] = { lufs: Number.isFinite(lufs) ? lufs : -20, peak: Number.isFinite(peak) ? peak : -6 };
  }
  const TEXTURE = new Set(['engine', 'ambience', 'mechanical']);
  const sg = sfxGraph(sound, idx, id => abs(docs.get('asset', id)!.file), c => Math.max(-40, Math.min(24, TEXTURE.has(c.category) ? s.voice.targetLufs + c.gainDb - lvl[c.assetId].lufs : -1 + c.gainDb - lvl[c.assetId].peak)));
  inputs.push(...sg.inputs); filters.push(...sg.filters); idx += sg.count;
  filters.push(mixGraph({ nar: `${narIdx}:a`, music: musicIn, accents: sg.accents ? 'sfxa' : undefined, textures: sg.textures ? 'sfxt' : undefined, duration: nar.duration, musicGain, duck: (story.editStyle?.duck || s.editor.duck) as any, breaths: musicIn ? sound.silences : [] }));
  audioMap = '[aout]';
  if (!opts.preview) for (const id of new Set(sound.cues.map(c => c.assetId))) { const a = docs.get('asset', id); if (a) docs.put('asset', { id, usage: [...new Set([...(a.usage || []), story.id])] }); }
  if (opts.preview) {
    // Section preview: half resolution, fast preset, only the requested range — not stored as a render version.
    const pv = path.join(dir, `preview-${Date.now()}.mp4`);
    const st = Math.max(0, opts.preview.start), du = Math.min(nar.duration - st, Math.max(1, opts.preview.end - opts.preview.start));
    const vf = filters.map(f => f.replace(/\[vout\]$/, `[vfull];[vfull]scale=${W / 2}:${H / 2}[vout]`));
    await ffmpeg([...inputs, '-filter_complex', vf.join(';'), '-map', '[vout]', '-map', audioMap, '-ss', st.toFixed(2), '-t', du.toFixed(2), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', pv], st + du, pct => report(10 + pct * 0.88, `Preview ${Math.round(pct)}%`));
    return { preview: mediaUrl(pv), start: st, duration: du, sound };
  }
  const out = path.join(dir, `render-v${version}-${prof.name}.mp4`);
  const subArgs: string[] = captionMode === 'soft' ? ['-i', abs(nar.srt)] : [];
  const args = [...inputs, ...subArgs, '-filter_complex', filters.join(';'), '-map', '[vout]', '-map', audioMap,
    ...(captionMode === 'soft' ? ['-map', `${idx}:s`, '-c:s', 'mov_text'] : []),
    '-c:v', 'libx264', '-preset', s.runner.priority === 'speed' ? 'veryfast' : 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-t', nar.duration.toFixed(3), '-movflags', '+faststart', out];
  if (process.env.LV_RENDER_DUMP) writeFileSync(process.env.LV_RENDER_DUMP, JSON.stringify(args, null, 1)); // diagnostics: exact FFmpeg invocation
  report(10, `Encoding ${prof.name} ${W}×${H} — ${N} shots`);
  const t0 = Date.now();
  await ffmpeg(args, nar.duration, pct => report(10 + pct * 0.88, `Encoding ${Math.round(pct)}%`));
  const p = await probe(out);
  const integrity = { durationOk: Math.abs(p.duration - nar.duration) < 1, hasVideo: !!p.video, hasAudio: !!p.audio, resolutionOk: p.video?.width === W && p.video?.height === H };
  const vCover = (p.videoDuration ?? p.duration) >= nar.duration - 0.25;
  if (!vCover) throw new JobError(`Render integrity: video track is ${(p.videoDuration ?? 0).toFixed(2)}s but the narration is ${nar.duration.toFixed(2)}s`, 'quality');
  if (!integrity.hasVideo || !integrity.hasAudio) throw new Error('Output integrity check failed: missing stream');
  if (Object.keys(failCount).length) { const cur = docs.get('story', story.id)!; docs.put('story', { id: story.id, footage: { ...cur.footage, candidates: cur.footage.candidates.map((c: any) => failCount[c.id] ? { ...c, downloadFailures: failCount[c.id], lastDownloadError: assetErrors.find(e => e.candidateId === c.id)?.error } : c) } }); }
  const transitions = [...new Set(shots.slice(0, -1).map(x => x.transition))];
  const musicInfo = music ? { assetId: music.id, title: music.title, license: music.license, author: music.attribution, sourceUrl: music.sourceUrl, bedLufs: s.editor.musicLufs, gainDb: musicGain, ducking: 'sidechain compressor keyed by narration' } : null;
  docs.put('story', { id: story.id, renders: [{ version, at: new Date().toISOString(), file: mediaUrl(out), profile: prof.name, width: W, height: H, duration: +p.duration.toFixed(2), size: p.size, encodeSec: Math.round((Date.now() - t0) / 1000), captionMode, captionBoxes: captionBoxes.map((b, k) => ({ cue: k, x: b.x, y: b.y, w: b.w, h: b.h, fontSize: b.fontSize })), syncMethod, transitions: N > 1 ? transitions.join(', ') : 'none', shotCount: N, avgShot: +(nar.duration / N).toFixed(2), callouts: callouts.length, music: musicInfo, sound: { intensity: sound.intensity, cues: sound.cues, silences: sound.silences, skipped: sound.skipped }, transitionStyle: story.editStyle?.transitions || s.editor.transitions, assetErrors, scenes, integrity, scriptVersion: sc.version, narrationVersion: nar.version }] });
  events.log(assetErrors.length ? 'warn' : 'success', 'render', `Rendered v${version} (${(p.size / 1e6).toFixed(1)} MB, ${p.duration.toFixed(1)}s, ${N} shots, ${transitions.length} transition styles, captions ${captionMode}${music ? ', music ducked' : ''}${assetErrors.length ? `, ${assetErrors.length} asset(s) failed` : ''})`, story.id);
}

// ---------------------------------------------------------------- QC
export async function qc(story: Doc, report: Report) {
  const s = getSettings();
  const r = story.renders?.[0], sc = currentScript(story), nar = story.narrations?.[0];
  if (!r) throw new Error('Nothing rendered');
  const file = abs(r.file);
  const checks: any[] = [];
  const add = (category: string, label: string, status: 'pass' | 'warn' | 'fail' | 'skipped', finding: string, evidence?: any, weight = 10) => checks.push({ category, label, status, finding, evidence, weight: status === 'skipped' ? 0 : weight });
  if (!existsSync(file)) throw new Error(`Render artifact missing on disk: ${r.file}`);
  report(5, 'Probing streams');
  const p = await probe(file);
  report(8, 'Decoding every frame');
  const dec = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-i', file, '-f', 'null', '-']).then(x => x.stderr.trim()).catch((e: any) => e.message);
  add('Technical', 'Decoding integrity', dec ? 'fail' : 'pass', dec ? `Decoder errors: ${dec.split('\n').slice(0, 3).join(' | ')}` : 'Full decode completed with no errors', dec ? dec.split('\n').slice(0, 20) : undefined, 15);
  add('Technical', 'Encoding', p.video?.codec === 'h264' && p.audio?.codec === 'aac' && p.video.width === r.width && p.video.height === r.height ? 'pass' : 'fail', `${p.video?.codec}/${p.audio?.codec} ${p.video?.width}×${p.video?.height} @ ${p.video?.fps} (expected h264/aac ${r.width}×${r.height})`);
  add('Technical', 'Output integrity', p.video && p.audio ? 'pass' : 'fail', `${p.video?.width}×${p.video?.height} ${p.video?.codec}, ${p.audio?.codec}, ${p.duration.toFixed(1)}s`, p, 15);
  if (isLongform(story)) { const lo = (s.runner as any).longformFloorSec ?? 420, hi = 17 * 60; add('Technical', 'Duration', p.duration >= lo && p.duration <= hi ? 'pass' : 'fail', `${(p.duration / 60).toFixed(1)} min (long-form window ${Math.round(lo / 60)}-${hi / 60} min)`); }
  else add('Technical', 'Duration', p.duration <= 60 || r.profile === 'landscape' ? 'pass' : 'fail', `${p.duration.toFixed(1)}s${r.profile === 'shorts' ? ' (Shorts limit 60s)' : ''}`);
  // The container length follows the audio; the picture must cover the whole narration too (no truncated video track).
  const vDur = p.videoDuration ?? p.duration, aDur = p.audioDuration ?? p.duration;
  add('Technical', 'Video covers narration', aDur - vDur > 0.25 ? 'fail' : 'pass', aDur - vDur > 0.25 ? `Video track ends at ${vDur.toFixed(2)}s but audio runs to ${aDur.toFixed(2)}s — the last ${(aDur - vDur).toFixed(1)}s have no picture` : `Video ${vDur.toFixed(2)}s, audio ${aDur.toFixed(2)}s`, { vDur, aDur }, 15);
  report(30, 'Scanning for black, frozen frames and silence');
  const d = await defects(file);
  add('Visual', 'Black frames', d.black.length ? 'fail' : 'pass', d.black.length ? `${d.black.length} black interval(s)` : 'None detected', d.black, 12);
  add('Visual', 'Frozen frames', d.frozen.length ? 'warn' : 'pass', d.frozen.length ? `${d.frozen.length} frozen interval(s) ≥2.5s` : 'None detected', d.frozen);
  const gaps = d.silence.filter(x => x.start > 0.5 && (x.end ?? p.duration) < p.duration - 0.5);
  add('Audio', 'Silence / dropouts', gaps.length ? 'warn' : 'pass', gaps.length ? `${gaps.length} mid-video silence(s) ≥1.2s` : 'No dropouts', gaps);
  report(60, 'Measuring loudness');
  const l = await loudness(file);
  add('Audio', 'Loudness', Math.abs(l.integratedLufs - s.voice.targetLufs) <= 2 ? 'pass' : Math.abs(l.integratedLufs - s.voice.targetLufs) <= 4 ? 'warn' : 'fail', `${l.integratedLufs} LUFS (target ${s.voice.targetLufs}), true peak ${l.truePeak} dBFS`, l);
  add('Audio', 'Clipping', l.truePeak > -0.5 ? 'warn' : 'pass', `True peak ${l.truePeak} dBFS`);
  report(75, 'Comparing captions, script and research');
  const capText = (nar?.cues || []).map((c: any) => c.text).join(' ');
  const capMatch = sc ? coverage(narrationText(sc), capText) : 0;
  add('Captions', 'Caption ↔ script match', capMatch > 0.98 ? 'pass' : 'fail', `${Math.round(capMatch * 100)}% of script words present in captions (${r.captionMode})`);
  add('Captions', 'Narration matches current script', nar?.scriptVersion === sc?.version ? 'pass' : 'fail', `Narration from script v${nar?.scriptVersion}, current v${sc?.version}`, undefined, 12);
  // Missing assets and subject coverage come from what was actually rendered, scene by scene.
  const missingScenes = r.scenes.filter((x: any) => x.visual === 'brand-background');
  add('Assets', 'Missing assets', missingScenes.length ? (missingScenes.length === r.scenes.length ? 'fail' : 'warn') : 'pass', missingScenes.length ? `Scene(s) ${missingScenes.map((x: any) => x.section + 1).join(', ')} rendered on the brand background (no cleared footage)` : 'Every scene used its selected footage', missingScenes, 12);
  const subjectScenes = r.scenes.filter((x: any) => x.subject === 'exact' || x.subject === 'brand');
  const subjDur = subjectScenes.reduce((acc: number, x: any) => acc + x.duration, 0) / r.scenes.reduce((acc: number, x: any) => acc + x.duration, 0);
  const exactScenes = r.scenes.filter((x: any) => x.subject === 'exact').length;
  if (subjectScenes.length && !exactScenes) add('Subject', 'Exact subject footage', 'warn', `All matched footage is brand-level (e.g. the model family), none shows the exact “${story.footage?.entity || story.research?.entity}” — review before publishing`, r.scenes.map((x: any) => x.title), 6);
  add('Subject', 'Subject coverage', subjDur >= 0.6 ? 'pass' : subjDur >= 0.3 ? 'warn' : 'fail', `${Math.round(subjDur * 100)}% of runtime shows footage matched to “${story.footage?.entity || story.research?.entity}” (${subjectScenes.filter((x: any) => x.subject === 'exact').length} exact, ${subjectScenes.filter((x: any) => x.subject === 'brand').length} brand-level)`, r.scenes.map((x: any) => ({ scene: x.section + 1, subject: x.subject, source: x.visual, title: x.title })), 15);
  const distinct = new Set(r.scenes.filter((x: any) => x.title).map((x: any) => x.title)).size;
  const usedScenes = r.scenes.filter((x: any) => x.title).length;
  add('Visual', 'Visual variety', usedScenes > 1 && distinct < usedScenes ? 'warn' : 'pass', usedScenes ? `${distinct} distinct shot(s) across ${usedScenes} scene(s)` : 'No footage scenes', r.scenes.map((x: any) => x.title));
  // Caption timing measured from the cue list against the real file.
  const cues = nar?.cues || [];
  const short = cues.filter((c: any) => c.end - c.start < 0.6), overlap = cues.filter((c: any, k: number) => k && c.start < cues[k - 1].end - 0.01), late = cues.filter((c: any) => c.end > p.duration + 0.05);
  add('Captions', 'Caption timing', late.length || overlap.length ? 'fail' : short.length ? 'warn' : 'pass', `${cues.length} cues; ${short.length} under 0.6s, ${overlap.length} overlapping, ${late.length} past end of video`, [...short, ...overlap, ...late].slice(0, 10));
  // Multimodal review on real frames (only when a vision model is configured and reachable).
  if (s.qc.multimodal) {
    report(82, 'Reviewing frames with vision model');
    const v = await visionReview(file, r, story.footage?.entity || story.research?.entity || story.title, s.qc.visionModel, s.qc.frames, story.id).catch((e: any) => ({ error: e.message }));
    if ('error' in v) add('Subject', 'Visual subject check (AI)', 'skipped', `Not performed: ${v.error}`);
    else {
      const bad = v.frames.filter((f: any) => !f.shows_subject);
      const replicas = v.frames.filter((f: any) => f.replica);
      add('Subject', 'Visual subject check (AI)', bad.length === 0 ? 'pass' : bad.length < v.frames.length / 2 ? 'warn' : 'fail', `${v.model} reviewed ${v.frames.length} frames: ${v.frames.length - bad.length} show the real subject${bad.length ? `; not at ${bad.map((f: any) => `${f.t}s${f.replica ? ' (replica/model)' : ''}`).join(', ')}` : ''}`, v.frames, 12);
      // A single-frame AI opinion is a warning for human review (observed false positives on museum photos); a majority blocks.
      if (replicas.length) add('Subject', 'Replica / scale model', replicas.length >= v.frames.length / 2 ? 'fail' : 'warn', `Frames at ${replicas.map((f: any) => `${f.t}s`).join(', ')} appear to show a model or replica, not the real ${story.footage?.entity || 'subject'}`, replicas, 10);
      const issues = v.frames.filter((f: any) => f.quality_issues?.length);
      add('Visual', 'Visual quality (AI)', issues.length > v.frames.length / 2 ? 'warn' : 'pass', issues.length ? issues.map((f: any) => `${f.t}s: ${f.quality_issues.join(', ')}`).join('; ') : 'No visual defects reported', undefined, 6);
    }
  } else add('Subject', 'Visual subject check (AI)', 'skipped', 'Multimodal review disabled in settings');
  // Re-analyse the narration at QC time against the claims as reviewed *now* and the current brand rules — the analysis
  // stored with the script predates any research review, so it can't decide what is verified today. Same rules, fresh evidence.
  const { analysis: a, evidence } = qcScriptAnalysis(story);
  // Viewer-facing metadata gets the same evidence rule as the narration (URLs and credits excluded).
  const vNums = new Set(numbersIn(verifiedClaims(story).join(' ')));
  const pkgText = story.package ? [story.package.title, story.package.thumbText, story.package.description.split('\n').filter((l: string) => !/https?:\/\/|^•/.test(l)).join(' ')].join(' ') : '';
  const badMeta = [...new Set(numbersIn(pkgText))].filter(n => !vNums.has(n));
  add('Narrative', 'Metadata facts', badMeta.length ? 'fail' : 'pass', badMeta.length ? `Title/thumbnail/description contain figures not in verified research: ${badMeta.join(', ')}` : 'Every figure in the title, thumbnail text and description traces to verified research', undefined, 12);
  add('Narrative', 'Factual consistency', a?.unsupportedNumbers?.length ? 'fail' : 'pass', a?.unsupportedNumbers?.length ? `Numbers not in verified research: ${a.unsupportedNumbers.join(', ')}` : 'All figures trace to verified claims', undefined, 15);
  add('Narrative', 'Pending research review', (story.research?.claims || []).some((c: any) => c.review === 'pending') ? 'warn' : 'pass', `${(story.research?.claims || []).filter((c: any) => c.review === 'pending').length} claim(s) awaiting review`);
  add('Narrative', 'Repetition', a?.repetitions?.length ? 'warn' : 'pass', a?.repetitions?.length ? a.repetitions.map((x: any) => `"${x.phrase}"×${x.count}`).join(', ') : 'No repeated phrases');
  add('Brand', 'Brand voice', a?.banned?.length ? 'fail' : (a?.fillers?.length ?? 0) > 2 ? 'warn' : 'pass', a?.banned?.length ? `Banned: ${a.banned.join(', ')}` : `${a?.fillers?.length || 0} filler word type(s)`);
  // Rights are checked on what was actually rendered (every shot, including comparison second halves).
  const renderedIds = new Set(r.scenes.flatMap((x: any) => [x.candidateId, x.secondaryId]).filter(Boolean));
  const rights = (story.footage?.candidates || []).filter((c: any) => renderedIds.has(c.id) || (!r.scenes[0]?.shot && Object.values(story.footage.selection).includes(c.id)));
  add('Rights', 'Footage rights', rights.every((c: any) => c.rights === 'cleared' && !c.rejected) ? 'pass' : 'fail', [...new Set(rights.map((c: any) => `${c.source}: ${c.license || c.rights}`))].join('; ') || 'Brand background only', undefined, 12);
  if (r.music) {
    const m = docs.get('asset', r.music.assetId);
    const credited = !!story.package?.description?.includes(r.music.title);
    add('Rights', 'Music rights', m?.rights === 'cleared' && (credited || /cc0|public domain|owned/i.test(m?.license || '')) ? 'pass' : 'fail', m ? `“${m.title}” — ${m.license}${credited ? ', credited in description' : ' — not credited in description'}` : 'Music asset missing from library', r.music, 10);
  }
  // YouTube Partner Program review refuses "image slideshows, templated storylines" (channel monetization policies):
  // measure how much of the runtime is real motion footage rather than moving stills.
  if (r.scenes?.length) {
    const total = r.scenes.reduce((a: number, x: any) => a + (x.duration || 0), 0) || 1;
    const motion = r.scenes.filter((x: any) => x.sourceKind === 'video').reduce((a: number, x: any) => a + (x.duration || 0), 0) / total;
    const need = isLongform(story) ? 0.2 : 0.4;
    add('Originality', 'Motion footage (slideshow risk)', motion >= need ? 'pass' : 'warn', `${Math.round(motion * 100)}% of the runtime is real video footage (target ${Math.round(need * 100)}%)${motion < need ? ' — mostly moving stills reads as an "image slideshow", which YouTube refuses for monetization' : ''}`, undefined, 6);
  }
  // Pacing: Shorts lose viewers on long static holds; long-form is documentary pacing (stills may hold while the
  // narration explains them, but none should sit still for over 12 s). Measured from the rendered shot list.
  if (r.shotCount) {
    const longest = Math.max(...r.scenes.map((x: any) => x.duration));
    const firstCut = r.scenes[0]?.duration ?? 0;
    const lf = isLongform(story);
    const ok = lf ? r.avgShot <= 8 && longest <= 12 && firstCut <= 3 : r.avgShot <= 4.5 && firstCut <= 3;
    add('Editing', 'Pacing', ok ? 'pass' : r.avgShot <= (lf ? 10 : 6) ? 'warn' : 'fail', `${r.shotCount} shots, average ${r.avgShot}s, longest ${longest.toFixed(1)}s, first cut at ${firstCut.toFixed(1)}s`, undefined, 8);
    const repeats = r.scenes.filter((x: any, k: number) => k && x.sourceFile && x.sourceFile === r.scenes[k - 1].sourceFile && !x.reframe);
    add('Editing', 'Shot variety', repeats.length ? 'warn' : 'pass', repeats.length ? `${repeats.length} back-to-back repeat(s) of the same source` : `${new Set(r.scenes.map((x: any) => x.motion)).size} motion styles, transitions: ${r.transitions}`, undefined, 6);
  }
  // ---- Mandatory production deliverables (each failure blocks publication) ----
  const tts = nar?.tts || { provider: nar?.provider || 'unknown', voice: nar?.voice };
  const wantVoice = s.voice.kokoroVoice;
  if (isLongform(story) || tts.provider === 'orpheus') {
    const lvName = (isLongform(story) ? (s.voice as any).longformVoice : (s.voice as any).shortsVoice) || 'dan';
    add('Voice', isLongform(story) ? 'Long-form narrator' : 'Shorts narrator (Orpheus)', tts.provider === 'orpheus' && tts.voice === lvName ? 'pass' : 'fail', tts.provider === 'orpheus' ? `Orpheus ${tts.voice} (${tts.model})` : `Narration came from ${tts.provider} (${tts.voice}); long-form requires Orpheus ${lvName}`, tts, 15);
  } else add('Voice', 'Kokoro voice used', tts.provider === 'kokoro' && tts.voice === wantVoice ? 'pass' : s.voice.requireKokoro ? 'fail' : 'warn', tts.provider === 'kokoro' ? `Kokoro ${tts.voice} (${tts.model}, v${tts.engineVersion}, ${tts.speed}×)` : `Narration came from ${tts.provider} (${tts.voice}), not Kokoro ${wantVoice}`, tts, 15);
  const al = nar?.alignment || {};
  add('Captions', 'Caption sync method', (al.method?.startsWith('kokoro') || al.method?.startsWith('forced alignment')) && al.matchedPct >= s.captions.minSyncPct ? 'pass' : al.uncertain ? 'warn' : 'fail', `${al.method || 'unknown'}${al.matchedPct != null ? ` — ${Math.round(al.matchedPct * 100)}% of script words matched to spoken word timestamps` : ''}`, al, 12);
  const silences = d.silence.filter(x => (x.end ?? p.duration) - x.start >= 1.2);
  const cuesInSilence = cues.filter((c: any) => silences.some(z => c.start >= z.start && c.end <= (z.end ?? p.duration)));
  add('Captions', 'Captions vs audio', cuesInSilence.length ? 'fail' : 'pass', cuesInSilence.length ? `${cuesInSilence.length} caption(s) shown during silence (audio/caption mismatch)` : 'Every caption overlaps speech', cuesInSilence.slice(0, 5));
  const cs = s.captions, Hh = r.height, Ww = r.width;
  const boxes: any[] = r.captionBoxes || [];
  const outside = boxes.filter(b => b.y < Hh * cs.safeTopPct / 100 || b.y + b.h > Hh * (1 - cs.safeBottomPct / 100) || b.x < Ww * cs.safeRightPct / 100 - 30 || b.x + b.w > Ww * (1 - cs.safeRightPct / 100) + 30);
  add('Captions', 'Caption safe area', r.captionMode !== 'burned-in' ? 'warn' : !boxes.length ? 'warn' : outside.length ? 'fail' : 'pass', r.captionMode !== 'burned-in' ? 'Captions are a soft track only (not burned in)' : !boxes.length ? 'No caption geometry recorded' : outside.length ? `${outside.length} caption(s) extend into the Shorts UI zones` : `All ${boxes.length} captions inside the safe area (top ${cs.safeTopPct}%, bottom ${cs.safeBottomPct}%, sides ${cs.safeRightPct}%)`, outside.slice(0, 5));
  const tooLong = cues.filter((c: any) => c.text.length > cs.maxChars + 8 || (c.words || c.text.split(' ').length) > cs.wordsPerCaption + 1);
  const minFont = Math.min(...boxes.map(b => b.fontSize), Infinity);
  add('Captions', 'Caption readability', tooLong.length || (boxes.length && minFont < 48) ? 'warn' : 'pass', `${cues.length} cues; ${tooLong.length} over ${cs.wordsPerCaption} words/${cs.maxChars} chars; font ${boxes.length ? minFont : '?'} px`, tooLong.slice(0, 5));
  const subFiles = [nar?.srt, nar?.vtt].filter(Boolean).map((f: string) => existsSync(abs(f)));
  add('Captions', 'Subtitle files', subFiles.length === 2 && subFiles.every(Boolean) ? 'pass' : 'fail', subFiles.length === 2 ? 'SRT and WebVTT saved alongside the video' : 'Missing SRT or WebVTT file', { srt: nar?.srt, vtt: nar?.vtt }, 8);
  const pk = story.package;
  const th = pk?.thumbnails?.find((t: any) => t.file === pk.thumbnail);
  add('Package', 'Thumbnail', th && existsSync(abs(th.file)) && th.spec?.ok ? (th.legibility?.ok ? 'pass' : 'warn') : 'fail', th ? `${th.spec?.width}×${th.spec?.height} ${th.spec?.format}, ${Math.round((th.spec?.bytes || 0) / 1024)} KB; ${th.legibility?.ok ? 'legible' : th.legibility?.notes?.join(', ')}` : 'No thumbnail selected', th, 10);
  const tagLen = (pk?.tags || []).join(',').length;
  const metaOk = pk && pk.title && pk.title.length <= 100 && pk.description && pk.description.length <= 5000 && tagLen <= 500;
  add('Package', 'Metadata', !metaOk ? 'fail' : pk.consistency?.some((c: any) => !c.ok) ? 'warn' : 'pass', pk ? `Title ${pk.title?.length}/100, description ${pk.description?.length}/5000, ${pk.tags?.length || 0} tags (${tagLen}/500 chars), ${pk.hashtags?.filter((h: any) => h.relevant).length || 0} hashtags${pk.consistency?.some((c: any) => !c.ok) ? `; failed: ${pk.consistency.filter((c: any) => !c.ok).map((c: any) => c.check).join(', ')}` : ''}` : 'No publishing package', pk?.consistency, 10);
  // ---- Policy & originality review (heuristics, labelled as such): any finding holds the video for a human,
  // because a warning blocks auto-approval. These checks cannot guarantee copyright clearance or policy compliance.
  const others = docs.list('story').filter(o => o.id !== story.id && !['idea', 'archived'].includes(o.status));
  const entityNow = String(story.research?.entity || '').toLowerCase();
  const dupes = others.filter(o => (entityNow && String(o.research?.entity || '').toLowerCase() === entityNow) || jaccard(o.package?.title || o.title, pk?.title || story.title) >= 0.6);
  add('Review', 'Originality (duplicate topic)', dupes.length ? 'warn' : 'pass', dupes.length ? `Same subject as ${dupes.length} other video(s): ${dupes.slice(0, 3).map(o => `“${o.package?.title || o.title}” (${o.status})`).join('; ')} — make sure the angle is new` : 'No other produced video covers this subject', undefined, 6);
  const sa = rights.filter((c: any) => /\bsa\b|share-?alike/i.test(c.license || ''));
  add('Review', 'ShareAlike imagery', sa.length ? 'warn' : 'pass', sa.length ? `${sa.length} CC BY-SA image(s) used: adaptations of these must carry the same licence, which may conflict with YouTube's standard licence — review or replace` : 'No ShareAlike-licensed media', sa.slice(0, 5).map((c: any) => c.title), 6);
  const SENSITIVE: [string, RegExp][] = [['weapons', /\b(guns?|rifles?|firearms?|ammunition|weapons?)\b/i], ['drugs/alcohol abuse', /\b(cocaine|heroin|narcotics?|overdose)\b/i], ['violence/tragedy', /\b(killed|murder(ed)?|shooting|massacre|suicide|fatal crash)\b/i], ['financial advice', /\b(guaranteed returns?|invest (now|today)|buy this stock|financial advice)\b/i], ['medical claims', /\b(cures?|treats? (cancer|disease)|miracle)\b/i], ['minors', /\b(child(ren)?|kids?|teen(ager)?s?|minors?)\b/i]];
  const textAll = `${pk?.title || ''} ${sc ? narrationText(sc) : ''}`;
  const hits = SENSITIVE.filter(([, re]) => re.test(textAll)).map(([k]) => k);
  add('Review', 'Sensitive-topic screen', hits.length ? 'warn' : 'pass', hits.length ? `Mentions ${hits.join(', ')} — YouTube restricts or demonetizes some of these topics; review before publishing (keyword screen, not a policy guarantee)` : 'No sensitive-topic keywords found (keyword screen, not a policy guarantee)', hits, 6);
  // The package must describe THIS render (a re-render after packaging leaves stale titles/thumbnail).
  add('Package', 'Package matches current render', pk && pk.renderVersion === r.version ? 'pass' : 'fail', pk ? `Package built for render v${pk.renderVersion}, current render v${r.version}` : 'No package', undefined, 10);
  // Attribution licences (CC BY / BY-SA) must be credited in the description for every asset actually rendered.
  const needCredit = [...rights.filter((c: any) => c.source !== 'library' && /\bby\b/i.test(c.license || '')), ...(r.music && /\bby\b/i.test(r.music.license || '') ? [{ title: r.music.title, pageUrl: r.music.sourceUrl }] : [])];
  const uncredited = needCredit.filter((c: any) => !(pk?.description || '').includes(c.title) && !(c.pageUrl && (pk?.description || '').includes(c.pageUrl)));
  add('Rights', 'Attribution credited', uncredited.length ? 'fail' : 'pass', uncredited.length ? `${uncredited.length} attribution-licensed asset(s) not credited: ${uncredited.slice(0, 3).map((c: any) => c.title).join('; ')}` : `${needCredit.length} attribution-licensed asset(s), all credited`, uncredited.slice(0, 5), 10);
  const files = { render: r.file, narration: nar?.file, narrationRaw: nar?.tts?.rawFile, srt: nar?.srt, vtt: nar?.vtt, thumbnail: pk?.thumbnail };
  const missingFiles = Object.entries(files).filter(([k, f]) => (k !== 'narrationRaw' || tts.provider === 'kokoro' || tts.provider === 'orpheus') && (!f || !existsSync(abs(f as string)))).map(([k]) => k);
  add('Assets', 'Production files persisted', missingFiles.length ? 'fail' : 'pass', missingFiles.length ? `Missing on disk: ${missingFiles.join(', ')}` : 'Video, narration (raw + mastered), SRT, VTT and thumbnail are on disk', files, 8);
  const maxScore = checks.reduce((acc, c) => acc + c.weight, 0) || 1;
  const score = Math.round(100 * checks.reduce((acc, c) => acc + (c.status === 'pass' ? c.weight : c.status === 'warn' ? c.weight * 0.5 : 0), 0) / maxScore);
  const critical = checks.filter(c => c.status === 'fail');
  const autoVerdict = critical.length ? 'BLOCKED' : score >= s.runner.qcMinScore ? (checks.some(c => c.status === 'warn') ? 'PASS_WARNING' : 'PASS') : 'NEEDS_REVISION';
  // Selected text reviewers (independent, text-only). They can only make the outcome stricter; skipped when blocked anyway.
  const reviews = autoVerdict === 'BLOCKED' || autoVerdict === 'NEEDS_REVISION' ? [] : await runTextReviews(story, currentScript(story), checks);
  const decided = applyReviews(autoVerdict, reviews, (s.qc as any).reviewerFailure || 'warn');
  const verdict = decided.verdict;
  const rep = { at: new Date().toISOString(), renderVersion: r.version, verdict, score, checks, critical: critical.map(c => c.label), evidence, autoVerdict, reviews, reviewReason: decided.reason };
  docs.put('story', { id: story.id, qc: [rep] });
  events.log(verdict.startsWith('PASS') ? 'success' : 'warn', 'qc', `QC ${verdict} (${score}/100) on render v${r.version}`, story.id);
}

// ---------------------------------------------------------------- package (titles, description, thumbnails)
const YT_CATEGORY: Record<string, string> = { Automotive: '2', Travel: '19', Yachts: '19' }; // others → 22 People & Blogs
const cleanTag = (t: string) => t.replace(/^#/, '').replace(/[<>"]/g, '').replace(/\s+/g, ' ').trim();

export async function pkg(story: Doc, report: Report) {
  const s = getSettings();
  const sc = currentScript(story), r = story.renders?.[0];
  if (!sc || !r) throw new Error('Package needs script and render');
  report(10, 'Writing title variants & description');
  const entity = story.research?.entity || story.title;
  const facts = verifiedClaims(story).slice(0, 8);
  const meta = await llmJson<{ titles: { text: string; rationale: string }[]; opening: string; learn: string; cta: string; hashtags: string[]; tags: string[] }>(
    `You write YouTube metadata for the luxury channel "${s.brand.channelName}". Video: a ${r.profile === 'shorts' ? 'YouTube Short' : 'video'} about ${entity}.
Script: ${narrationText(sc)}
Verified facts (use only these, never invent numbers): ${facts.join(' | ')}
${r.profile === 'shorts' ? `Rules (Shorts — this channel's own best performers, by views: ${topShortTitles().join(' | ') || 'none yet'}): match their style — lead with the famous owner or the subject, put the most striking VERIFIED figure in the title (e.g. "$6 MILLION"), one or two words in caps for punch (never the whole title), end with one fitting emoji (🤯 or 😳); <= 60 characters; never claim anything not in the script or facts.` : 'Rules (long-form — found mainly through YouTube search, the only source of the watch hours that count for monetization): phrase titles the way people search, e.g. "Why the Bugatti La Voiture Noire Cost $18.7 Million", "The Untold Story of the Fabergé Imperial Eggs", "How Rolls-Royce Builds a Phantom"; full subject name first or right after Why/How; one verified figure when it fits; 50–65 characters; no ALL CAPS, no emoji; never claim anything not in the script.'}
Return JSON {"titles":[5 objects {"text":"<= 70 characters","rationale":"why it works"}],"opening":"one engaging first line","learn":"1-2 sentences on what the viewer discovers","cta":"one short relevant call to action","hashtags":["3 to 5 specific hashtags without #"],"tags":["8 to 12 search phrases people would type, lowercase"]}`, { storyId: story.id, temperature: 0.7, task: 'package' });
  // Every figure shown to viewers (titles, thumbnail text, description) must come from verified research.
  const verifiedNums = new Set(numbersIn(verifiedClaims(story).join(' ')));
  const unverified = (t: string) => numbersIn(t).filter(n => !verifiedNums.has(n));
  const titles = [{ text: sc.title, rationale: 'Script working title' }, ...(meta.titles || [])].filter(t => t?.text && t.text.length <= 100 && !unverified(t.text).length).map(t => { const base = titleScore(t.text, entity); return { ...t, ...base, score: base.score + titleAppeal(t.text, r.profile === 'shorts') }; }).sort((a, b) => b.score - a.score);
  const corpus = `${narrationText(sc)} ${entity} ${story.category}`;
  const hashtags = (meta.hashtags || []).map(h => cleanTag(h).replace(/\s+/g, '')).filter(Boolean).slice(0, 5).map(tag => {
    const words = tag.replace(/([a-z])([A-Z])/g, '$1 $2');
    return { tag, relevant: coverage(words, corpus) >= 0.5 || ['luxury', 'shorts'].includes(tag.toLowerCase()) };
  });
  // YouTube tags: separate from hashtags, total length must stay under 500 characters.
  const tags: string[] = [];
  for (const t of [entity.toLowerCase(), ...(meta.tags || [])].map(cleanTag).filter(Boolean)) {
    if (tags.includes(t) || tags.join(',').length + t.length + 1 > 480) continue;
    tags.push(t);
  }
  const sources = (story.research?.sources || []).filter((x: any) => x.type !== 'headline' && x.url).map((x: any) => `• ${x.publisher}: ${x.url}`);
  // Credits come from the shots actually rendered (plus the music bed), not just the per-scene primary picks.
  const renderedIds = new Set(r.scenes.flatMap((x: any) => [x.candidateId, x.secondaryId]).filter(Boolean));
  const used = (story.footage?.candidates || []).filter((c: any) => (renderedIds.has(c.id) || (!r.scenes[0]?.shot && Object.values(story.footage.selection).includes(c.id))) && c.source !== 'library');
  // Compact lines so every credit fits YouTube's 5,000 characters: Commons pages by their stable short link (?curid=).
  const shortUrl = (c: any) => { const m = /^cm-(\d+)/.exec(c.id || ''); return c.source === 'wikimedia' && m ? `https://commons.wikimedia.org/?curid=${m[1]}` : c.pageUrl; };
  const credits = [...new Map(used.map((c: any) => [c.pageUrl || c.title, `• ${c.title} — ${String(c.author || 'unknown').slice(0, 40)}, ${c.license || c.source}${shortUrl(c) ? ` ${shortUrl(c)}` : ''}`])).values()];
  if (r.music && !/owned/i.test(r.music.license || '')) credits.push(`• Music: “${r.music.title}” by ${r.music.author || 'unknown'} — ${r.music.license}${r.music.sourceUrl ? ` (${r.music.sourceUrl})` : ''}`);
  // Shorts send viewers to a documentary: long-form is the only source of the watch hours monetization needs.
  const doc = r.profile === 'shorts' ? relatedDocumentary(story) : null;
  const description = [
    ...[meta.opening, meta.learn, meta.cta].filter(t => t && !unverified(t).length),
    doc ? `▶ Full documentary: ${doc.title} — https://youtu.be/${doc.videoId}` : '',
    sources.length ? `Sources:\n${sources.join('\n')}` : '',
    credits.length ? `Visual credits:\n${credits.join('\n')}` : '',
    `Narration: AI voice (${({ orpheus: 'Orpheus', kokoro: 'Kokoro', macos_say: 'macOS' } as Record<string, string>)[story.narrations?.[0]?.provider] || 'synthetic'}). Script researched and reviewed before publishing.`,
    hashtags.filter(h => h.relevant).slice(0, 3).map(h => '#' + h.tag).join(' '),
  ].filter(Boolean).join('\n\n').slice(0, 4900);

  report(45, 'Designing thumbnail concepts');
  const dir = storyDir(story.id);
  const rawThumb = sc.thumbText && !unverified(sc.thumbText).length ? sc.thumbText : entity;
  if (sc.thumbText && rawThumb !== sc.thumbText) events.log('warn', 'package', `Thumbnail text “${sc.thumbText}” contains unverified figures (${unverified(sc.thumbText).join(', ')}) — using the subject name instead`, story.id);
  const thumbText = rawThumb.toUpperCase().split(/\s+/).slice(0, 4).join(' ');
  // One concept per distinct scene (different footage), each with a different layout.
  let t0 = 0; const mids = r.scenes.map((x: any) => { const m = t0 + x.duration * 0.55; t0 += x.duration; return { at: +m.toFixed(2), visual: x.visual, title: x.title, subject: x.subject, kind: x.sourceKind, cand: story.footage?.candidates?.find((c: any) => c.id === x.candidateId) }; });
  // The strongest pictures, not the first ones: the exact subject first, then sharpest (largest source), photos before video frames.
  const quality = (m: any) => (m.subject === 'exact' ? 1e8 : 0) + (m.kind === 'image' ? 1e7 : 0) + (m.cand?.width || 0) * (m.cand?.height || 0) / 10;
  const picks = [...new Map(mids.filter((m: any) => m.visual !== 'brand-background').sort((a: any, b: any) => quality(b) - quality(a)).map((m: any) => [m.title, m])).values()].slice(0, 3);
  while (picks.length < 3) picks.push(mids[picks.length % mids.length]);
  // Feed-size legibility: huge bold sans, white with a heavy outline, the figure in gold; a gradient only behind the
  // text so the subject stays bright (the old full-frame vignette and thin serif read as muddy at phone size).
  const figure = thumbText.split(/\s+/).find((w: string) => /\d|\$|£|€/.test(w));
  const punch = figure ? thumbText.split(/\s+/).slice(thumbText.split(/\s+/).indexOf(figure), thumbText.split(/\s+/).indexOf(figure) + 2).join(' ') : null;
  const layouts = [
    // Text hugs the bottom or top edge so it never sits on a centred subject.
    { y: 0.85, text: thumbText, size: 104, ramp: 'bottom', name: 'Headline low' },
    { y: 0.15, text: thumbText, size: 104, ramp: 'top', name: 'Headline high' },
    { y: 0.16, text: punch || thumbText, size: punch ? 168 : 104, ramp: 'top', name: punch ? 'Figure punch' : 'Headline high (alt frame)' },
  ];
  const ramp = (where: string) => `color=c=black:s=1280x720,format=rgba,geq=r=0:g=0:b=0:a='${where === 'bottom' ? '235*max(0,(Y-H*0.42)/(H*0.58))' : where === 'top' ? '235*max(0,(H*0.58-Y)/(H*0.58))' : '120'}'`;
  const thumbs: any[] = [], cards: any[] = [];
  for (const [k, pk] of (picks as any[]).entries()) {
    const frame = path.join(dir, `thumb-frame-${k}.jpg`);
    // Prefer the scene's original full-resolution source (sharper, landscape-composable) over a frame of the portrait render.
    const scene = r.scenes.find((x: any) => x.title === pk.title && x.sourceFile);
    const look = 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,eq=contrast=1.16:saturation=1.28:brightness=0.03,unsharp=5:5:0.9';
    if (scene?.sourceFile && existsSync(abs(scene.sourceFile))) await run('ffmpeg', ['-hide_banner', '-y', ...(scene.sourceKind === 'video' ? ['-ss', '1'] : []), '-i', abs(scene.sourceFile), '-frames:v', '1', '-vf', look, frame]);
    else await run('ffmpeg', ['-hide_banner', '-y', '-ss', String(pk.at), '-i', abs(r.file), '-frames:v', '1', '-vf', look, frame]);
    const L = layouts[k];
    // One line, sized to fit (heavy caps ≈ 0.62 em per character): a wrapped headline grows onto the subject.
    cards.push({ text: L.text, out: path.join(dir, `thumb-text-${k}.png`), w: 1280, h: 720, size: Math.min(L.size, Math.floor(1180 / (L.text.length * 0.62))), color: '#FFFFFF', y: L.y, stroke: 7, shade: false, font: 'Avenir Next Heavy', maxWidth: 1180, highlight: figure, highlightColor: '#F2C14E' });
    cards.push({ text: 'LUXURY VAULT', out: path.join(dir, `thumb-brand-${k}.png`), w: 1280, h: 720, size: 22, color: '#E9C46A', y: L.y > 0.5 ? 0.06 : 0.94, stroke: 1, font: 'Avenir Next Demi Bold' });
    thumbs.push({ frame, frameAt: pk.at, ramp: L.ramp, concept: `${L.name} · ${pk.title || 'brand background'}` });
  }
  const canText = !!(await textcards());
  if (canText) await renderTextCards(cards, path.join(dir, 'thumb-spec.json'));
  for (const [k, t] of thumbs.entries()) {
    const out = path.join(dir, `thumbnail-${k + 1}.jpg`);
    if (canText) await run('ffmpeg', ['-hide_banner', '-y', '-i', t.frame, '-f', 'lavfi', '-i', ramp(t.ramp), '-i', cards[k * 2].out, '-i', cards[k * 2 + 1].out, '-filter_complex', '[0][1]overlay=0:0:shortest=1[g];[g][2]overlay=0:0[a];[a][3]overlay=0:0', '-frames:v', '1', '-q:v', '2', out]);
    else await run('ffmpeg', ['-hide_banner', '-y', '-i', t.frame, '-q:v', '3', out]);
    const info = await probe(out);
    const bytes = statSync(out).size, wordsN = thumbText.split(/\s+/).length;
    t.file = mediaUrl(out);
    t.spec = { width: info.video?.width, height: info.video?.height, bytes, format: 'jpeg', ok: info.video?.width === 1280 && info.video?.height === 720 && bytes <= 2_000_000 };
    t.legibility = { words: wordsN, chars: thumbText.length, ok: wordsN <= 4 && thumbText.length <= 28 && canText, notes: [wordsN > 4 ? 'More than 4 words' : '', thumbText.length > 28 ? 'Text too long for mobile' : '', canText ? '' : 'Text overlay unavailable'].filter(Boolean) };
    delete t.frame; delete t.ramp;
  }
  const consistency = [
    { check: 'Title names the subject', ok: coverage(entity, titles[0].text) >= 0.5 },
    { check: 'Description names the subject', ok: coverage(entity, description) >= 0.5 },
    { check: 'Hashtags relevant to script', ok: hashtags.filter(h => h.relevant).length >= Math.ceil(hashtags.length * 0.6) },
    { check: 'Sources cited', ok: sources.length > 0 },
    { check: 'Footage credited', ok: credits.length > 0 || !used.length },
    { check: 'Thumbnail text differs from the title', ok: thumbText.toLowerCase() !== titles[0].text.toLowerCase() },
  ];
  docs.put('story', { id: story.id, package: { at: new Date().toISOString(), generatedBy: provenance(story.id, 'package'), titles, title: titles[0].text, description, hashtags, tags, categoryId: YT_CATEGORY[story.category] || '22', madeForKids: false, containsSyntheticMedia: false, defaultLanguage: 'en', thumbnails: thumbs, thumbnail: thumbs[0]?.file, thumbText, consistency, renderVersion: r.version } });
  events.log('success', 'package', `Publishing package ready: ${titles.length} titles, ${tags.length} tags, ${thumbs.length} thumbnail concepts`, story.id);
}

/** Extract frames at scene midpoints and ask a local vision model whether each shows the subject. */
async function visionReview(file: string, r: any, entity: string, model: string, n: number, storyId?: string) {
  const s = getSettings();
  // Cloud vision provider (e.g. Gemini) when configured — lets QC review frames on a server with no local Ollama.
  const vp = (s.qc as any).visionProvider as string | undefined;
  const cloud = vp && vp !== 'ollama' ? vp as Provider : null;
  const tags = cloud ? { capabilities: ['vision'] } : await fetch(`${s.llm.ollamaUrl}/api/show`, { method: 'POST', body: JSON.stringify({ model }), signal: AbortSignal.timeout(5000) }).then(x => x.ok ? x.json() : null).catch(() => null);
  if (!tags) throw new Error(`vision model ${model} not available in Ollama`);
  if (!(tags.capabilities || []).includes('vision')) throw new Error(`${model} has no vision capability`);
  let t = 0; const mids = r.scenes.map((x: any) => { const m = t + x.duration / 2; t += x.duration; return +m.toFixed(2); });
  const times = (mids.length > n ? mids.filter((_: any, i: number) => i % Math.ceil(mids.length / n) === 0) : mids).slice(0, n);
  const frames: any[] = [];
  for (const ft of times) {
    const jpg = path.join(path.dirname(file), `qc-frame-${ft}.jpg`);
    await run('ffmpeg', ['-hide_banner', '-y', '-ss', String(ft), '-i', file, '-frames:v', '1', '-vf', 'scale=512:-2', jpg]);
    const img = readFileSync(jpg).toString('base64');
    // Bounded context: the model default (256k) exhausts memory on a 16 GB Mac when an image is attached.
    const question = `Look at this video frame (ignore any caption text overlay). Answer about the main object only. Return JSON {"description":"what is visible, max 15 words","object_type":"e.g. car, watch, building","matches_subject": true|false (is it plausibly ${entity}, or at least the same kind of object from that brand?),"is_toy_or_scale_model": true|false (true ONLY if it is clearly a toy, die-cast, miniature, scale model or counterfeit — a photo of a real full-size object is NOT a model),"quality_issues":[visible defects such as blur, black frame, watermark, low resolution; empty if none]}`;
    let out: any;
    if (cloud) out = await visionJson(cloud, question, img, storyId);
    else {
      // Bounded context: the model default (256k) exhausts memory on a 16 GB Mac when an image is attached.
      const res = await fetch(`${s.llm.ollamaUrl}/api/chat`, { method: 'POST', signal: AbortSignal.timeout(300_000), body: JSON.stringify({ model, stream: false, think: false, format: 'json', keep_alive: '10m', options: { temperature: 0, num_ctx: 4096 }, messages: [{ role: 'user', images: [img], content: question }] }) });
      if (!res.ok) throw new Error(`vision request failed (${res.status})`);
      out = JSON.parse((await res.json()).message?.content || '{}');
    }
    frames.push({ t: ft, frame: mediaUrl(jpg), shows_subject: out.matches_subject === true && out.is_toy_or_scale_model !== true, replica: out.is_toy_or_scale_model === true, objectType: String(out.object_type || ''), description: String(out.description || ''), quality_issues: Array.isArray(out.quality_issues) ? out.quality_issues.slice(0, 4) : [] });
  }
  return { model: cloud ? `${cloud}:${modelFor(cloud)}` : model, frames };
}

export const STAGE_FNS: Record<Exclude<Stage, 'publish'>, (story: Doc, report: Report) => Promise<void>> = { research, script, voice, footage, render, qc, package: pkg };
export { currentScript, abs as mediaPath, profileFor };
export type { Job };
// re-export for routes
export { jobs };
