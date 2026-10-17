// Production stages. Each stage reads the story, does real work, and writes its
// output back onto the story. Downstream outputs are invalidated when upstream changes.
import path from 'node:path';
import { mkdirSync, existsSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { docs, events, MEDIA_DIR, uid, Doc, Job, jobs, JobError } from './db';
import { getSettings } from './settings';
import { llmJson } from './llm';
import { newsSearch, fetchArticleText, wikipedia, commonsSearch, rightsForLicense, pexelsVideos, youtubeSearch, download } from './sources';
import { tokens, jaccard, coverage, numbersIn, categorize, scoreIdea, evergreenScore, analyzeScript, buildCaptions, toSrt, applyPronunciations, titleScore } from './text';
import { probe, ffmpeg, loudness, defects, narrate, renderTextCards, textcards, run } from './media';

export const STAGES = ['research', 'script', 'voice', 'footage', 'render', 'qc', 'package', 'publish'] as const;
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

const storyDir = (id: string) => { const d = path.join(MEDIA_DIR, 'stories', id); mkdirSync(d, { recursive: true }); return d; };
export const mediaUrl = (abs: string) => '/media/' + path.relative(MEDIA_DIR, abs).split(path.sep).map(encodeURIComponent).join('/');
const abs = (rel: string) => path.join(MEDIA_DIR, decodeURIComponent(rel.replace(/^\/media\//, '')));
const currentScript = (s: Doc) => s.scripts?.find((x: any) => x.version === s.scriptVersion) || s.scripts?.[s.scripts.length - 1];
const profileFor = (format: string) => format === 'landscape' ? { name: 'landscape', w: 1920, h: 1080 } : { name: 'shorts', w: 1080, h: 1920 };

// ---------------------------------------------------------------- discovery
export async function discover(report: Report) {
  const s = getSettings();
  const all = docs.list('story');
  const recent = all.slice(0, 20).map(x => x.category);
  let created = 0, dupes = 0;
  for (const [i, topic] of s.goals.topics.entries()) {
    report((i / s.goals.topics.length) * 100, `Scanning “${topic}”`);
    let items: Awaited<ReturnType<typeof newsSearch>> = [];
    try { items = await newsSearch(topic, 12); } catch (e: any) { events.log('warn', 'discover', `News feed failed for ${topic}: ${e.message}`); continue; }
    for (const it of items) {
      const cluster = all.find(x => jaccard(x.title, it.title) >= 0.45 || x.source?.url === it.url);
      if (cluster) { dupes++; docs.put('story', { id: cluster.id, clusterSize: (cluster.clusterSize || 1) + 1, relatedSources: [...(cluster.relatedSources || []), it].slice(-10) }); continue; }
      const category = categorize(`${it.title} ${topic}`);
      const { score, factors } = scoreIdea({ title: it.title, publishedAt: it.publishedAt, category }, { recentCategories: recent, maxCategoryShare: s.goals.maxCategoryShare });
      const doc = docs.put('story', { status: 'idea', title: it.title, topic, category, source: it, score, scoreFactors: factors, evergreen: evergreenScore(it.title) >= 0.6, origin: 'discover' });
      all.unshift(doc); created++;
    }
  }
  events.log('success', 'discover', `Discovery added ${created} ideas (${dupes} duplicates clustered)`);
  return { created, dupes };
}

// ---------------------------------------------------------------- research
export async function research(story: Doc, report: Report) {
  report(5, 'Locating subject');
  const plan = await llmJson<{ entity: string; queries: string[]; angle: string }>(
    `Story headline: "${story.title}".\nReturn JSON {"entity": the single most specific luxury subject (brand+model/place), "queries": 2 short web search queries to research it, "angle": one-sentence story angle for a 45-second luxury short}.`, { storyId: story.id, temperature: 0.2 });
  const sources: any[] = [];
  if (story.source?.url) {
    report(15, 'Reading original article');
    const text = await fetchArticleText(story.source.url);
    sources.push({ id: 's1', type: 'news', title: story.source.title || story.title, url: story.source.url, publisher: story.source.source, text: text || story.title, primary: false });
  }
  report(30, 'Querying Wikipedia');
  for (const w of await wikipedia(plan.entity || story.title, 2)) sources.push({ id: `s${sources.length + 1}`, type: 'encyclopedia', title: w.title, url: w.url, publisher: 'Wikipedia', text: w.extract, image: w.image, imageFile: w.imageFile, primary: true });
  report(45, 'Corroborating with news coverage');
  for (const q of (plan.queries || []).slice(0, 2)) {
    try { for (const n of await newsSearch(q, 5)) sources.push({ id: `s${sources.length + 1}`, type: 'headline', title: n.title, url: n.url, publisher: n.source, text: n.title, publishedAt: n.publishedAt, primary: false }); } catch { /* feed optional */ }
  }
  if (sources.length < 2) throw new Error('Fewer than two sources found; cannot corroborate');
  report(60, 'Extracting claims');
  const corpus = sources.map(s => `[${s.id}] (${s.publisher}) ${s.title}\n${s.text.slice(0, 2500)}`).join('\n\n');
  const ex = await llmJson<{ claims: { text: string; sources: string[]; contradicts?: string }[]; summary: string }>(
    `Extract 6-10 specific, checkable factual claims useful for a short video about "${plan.entity}". Use ONLY the sources below. For each claim list the source ids that state it. If sources disagree, set "contradicts" to a short note.\nReturn JSON {"claims":[{"text":"...","sources":["s1"],"contradicts":""}],"summary":"2 sentences"}.\n\nSOURCES:\n${corpus}`, { storyId: story.id, temperature: 0.1 });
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
  const snapshot = { at: new Date().toISOString(), entity: plan.entity, angle: plan.angle, summary: ex.summary, sources: sources.map(({ text, ...s }) => ({ ...s, excerpt: text.slice(0, 600) })), claims };
  docs.put('story', { id: story.id, research: snapshot, researchSnapshots: [...(story.researchSnapshots || []), { at: snapshot.at, claims: claims.length, sources: sources.length }], angle: story.angle || plan.angle });
  events.log('success', 'research', `Research: ${claims.length} claims from ${sources.length} sources (${claims.filter(c => c.review === 'pending').length} need review)`, story.id);
}

export const verifiedClaims = (s: Doc) => (s.research?.claims || []).filter((c: any) => c.review === 'approved' || c.review === 'auto' || c.review === 'corrected').map((c: any) => c.correction || c.text);

// ---------------------------------------------------------------- script
export async function script(story: Doc, report: Report) {
  const s = getSettings();
  const facts = verifiedClaims(story);
  if (!facts.length) throw new Error('No verified claims to write from — review research first');
  const prev = currentScript(story);
  report(15, 'Drafting script');
  const out = await llmJson<any>(
    `Write a ${s.runner.format === 'landscape' ? '60-90 second' : '35-50 second YouTube Short'} luxury video script for the channel "${s.brand.channelName}".
Subject: ${story.research?.entity || story.title}. Angle: ${story.angle || story.research?.angle}.
Use ONLY these verified facts (do not invent numbers):\n- ${facts.join('\n- ')}
Voice: sophisticated, cinematic, precise; no hype words. Never use: ${s.brand.bannedPhrases.join('; ')}.
Return JSON {"title":"<=60 chars","thumbText":"<=4 words","hook":"<=20 words, a question or striking statement","hooks":["2 alternative hooks"],"sections":[{"heading":"...","narration":"1-3 sentences","visual":"what is on screen","query":"specific footage search e.g. 'Patek Philippe 5270 dial close-up'"}],"ending":"1-2 sentences with a closing prompt"}. 3-5 sections.${prev?.feedback ? `\nAddress this feedback: ${prev.feedback}` : ''}`, { storyId: story.id, temperature: 0.8 });
  if (!out.hook || !Array.isArray(out.sections) || !out.sections.length) throw new Error('Model returned an incomplete script');
  report(70, 'Analyzing structure');
  let analysis = analyzeScript(out, { bannedPhrases: s.brand.bannedPhrases, verifiedText: facts.join(' ') });
  // Self-correction: models sometimes add figures from memory. Ask for a rewrite (max 2) naming the unverified figures.
  for (let attempt = 1; attempt <= 2 && (analysis.unsupportedNumbers.length || analysis.banned.length); attempt++) {
    report(70 + attempt * 5, `Removing unverified figures (${analysis.unsupportedNumbers.join(', ')})`);
    const fixed = await llmJson<any>(`Rewrite this script JSON keeping the same structure and voice. Remove or rephrase every sentence containing these unverified figures: ${analysis.unsupportedNumbers.join(', ') || 'none'}. Remove these phrases: ${analysis.banned.join('; ') || 'none'}. Do not introduce any number that is not in this verified list:\n- ${facts.join('\n- ')}\n\nSCRIPT JSON:\n${JSON.stringify(out)}`, { storyId: story.id, temperature: 0.3 });
    if (!fixed.hook || !Array.isArray(fixed.sections) || !fixed.sections.length) break;
    Object.assign(out, fixed);
    analysis = analyzeScript(out, { bannedPhrases: s.brand.bannedPhrases, verifiedText: facts.join(' ') });
    events.log('info', 'script', `Self-correction pass ${attempt}: ${analysis.unsupportedNumbers.length ? `still unverified: ${analysis.unsupportedNumbers.join(', ')}` : 'all figures verified'}`, story.id);
  }
  const version = (story.scripts?.length || 0) + 1;
  docs.put('story', { id: story.id, scripts: [...(story.scripts || []), { version, at: new Date().toISOString(), author: 'ai', ...out, analysis }], scriptVersion: version });
  events.log(analysis.issues.length ? 'warn' : 'success', 'script', `Script v${version}: ${analysis.words} words, ~${analysis.runtimeSec}s, ${analysis.issues.length} issue(s)`, story.id);
}

export function saveScriptEdit(story: Doc, edit: any) {
  const s = getSettings();
  const base = currentScript(story) || {};
  const merged = { ...base, ...edit };
  const analysis = analyzeScript(merged, { bannedPhrases: s.brand.bannedPhrases, verifiedText: verifiedClaims(story).join(' ') });
  const version = (story.scripts?.length || 0) + 1;
  docs.put('story', { id: story.id, scripts: [...(story.scripts || []), { ...merged, version, at: new Date().toISOString(), author: 'user', analysis }], scriptVersion: version });
  events.log('info', 'script', `Script v${version} saved by editor`, story.id);
  return invalidateFrom(docs.get('story', story.id)!, 'voice');
}

export const narrationText = (sc: any) => [sc.hook, ...sc.sections.map((x: any) => x.narration), sc.ending].join(' ').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- voice + captions
export async function voice(story: Doc, report: Report) {
  const s = getSettings();
  const sc = currentScript(story);
  if (!sc) throw new Error('No script');
  const text = narrationText(sc);
  const version = (story.narrationsHistory?.length || 0) + (story.narrations?.length || 0) + 1;
  const file = path.join(storyDir(story.id), `narration-v${version}.m4a`);
  report(20, `Synthesizing with ${s.voice.voice}`);
  let rate = s.voice.rate;
  await narrate(applyPronunciations(text, s.pronunciations), file, s.voice.voice, rate, s.voice.targetLufs);
  let p = await probe(file);
  // Shorts must stay under 60s: re-voice faster (capped at 215 wpm) instead of silently overrunning.
  if (s.runner.format === 'shorts' && p.duration > 57.5) {
    const faster = Math.min(215, Math.ceil(rate * p.duration / 56));
    report(50, `Narration ${p.duration.toFixed(1)}s — re-voicing at ${faster} wpm to fit 60s`);
    events.log('warn', 'voice', `Narration ran ${p.duration.toFixed(1)}s; re-voiced at ${faster} wpm (from ${rate}) to fit the Shorts limit`, story.id);
    rate = faster;
    await narrate(applyPronunciations(text, s.pronunciations), file, s.voice.voice, rate, s.voice.targetLufs);
    p = await probe(file);
    if (p.duration > 59.5) throw new JobError(`Script too long for a Short even at ${rate} wpm (${p.duration.toFixed(1)}s) — shorten the script`, 'quality');
  }
  report(70, 'Measuring loudness & aligning captions');
  const lufs = await loudness(file);
  const cues = buildCaptions(text, p.duration, s.captions.wordsPerCaption);
  const srt = path.join(storyDir(story.id), `captions-v${version}.srt`);
  writeFileSync(srt, toSrt(cues));
  const wpm = Math.round(text.split(/\s+/).length / (p.duration / 60));
  docs.put('story', { id: story.id, narrations: [{ version, scriptVersion: sc.version, at: new Date().toISOString(), voice: s.voice.voice, rate, file: mediaUrl(file), srt: mediaUrl(srt), duration: +p.duration.toFixed(2), loudness: lufs, wpm, cues, alignment: 'proportional (character-weighted)' }] });
  events.log('success', 'voice', `Narration v${version}: ${p.duration.toFixed(1)}s at ${lufs.integratedLufs} LUFS, ${wpm} wpm`, story.id);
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
  const entityCov = coverage(entity, text), queryCov = coverage(query, text);
  const subject = entityCov >= 0.75 ? 'exact' : entityCov >= 0.34 ? 'brand' : queryCov >= 0.5 ? 'related' : 'none';
  return { relevance: +(0.65 * entityCov + 0.35 * queryCov).toFixed(2), subject, entityCov: +entityCov.toFixed(2), queryCov: +queryCov.toFixed(2) };
}

export async function footage(story: Doc, report: Report) {
  const s = getSettings();
  const sc = currentScript(story);
  if (!sc) throw new Error('No script');
  const entity = story.research?.entity || story.title;
  const orientation = s.runner.format === 'landscape' ? 'landscape' : 'portrait';
  const minEdge = 900;
  const library = docs.list('asset').filter(a => a.type !== 'audio' && a.source !== 'render');
  const prevRejected: Record<string, string> = Object.fromEntries((story.footage?.candidates || []).filter((c: any) => c.rejected && c.rejectedBy === 'user').map((c: any) => [c.id, c.rejectReason]));
  const raw: any[] = [];
  const unavailable: string[] = [];
  const push = (c: any) => raw.push(c);

  report(5, `Searching Wikimedia Commons for “${entity}”`);
  const commonsBySubject = await commonsSearch(entity, 12).catch(e => { unavailable.push(`Commons error: ${e.message}`); return []; });
  for (const [i, sec] of sc.sections.entries()) {
    report(10 + (i / sc.sections.length) * 80, `Scene ${i + 1}: “${sec.query}”`);
    const q = sec.query || sec.heading;
    for (const a of library) push({ id: `lib-${a.id}-${i}`, section: i, kind: a.type, source: 'library', title: a.title, text: `${a.title} ${(a.tags || []).join(' ')}`, thumb: a.thumbnail || (a.type === 'image' ? a.file : null), preview: a.type === 'video' ? a.file : null, duration: a.duration, width: a.width, height: a.height, license: a.license, author: a.attribution, rights: a.rights || rightsForLicense(a.license), assetId: a.id, originUrl: a.originUrl?.split('?')[0], ownerTagged: a.source === 'upload' });
    const perScene = await commonsSearch(`${entity} ${q}`.slice(0, 120), 6).catch(() => []);
    for (const c of [...commonsBySubject, ...perScene]) push({ id: `${c.id}-${i}`, section: i, kind: 'image', source: 'wikimedia', title: c.title, text: `${c.title} ${c.description}`, thumb: c.thumb, downloadUrl: c.downloadUrl, pageUrl: c.pageUrl, author: c.author, license: c.license, width: c.width, height: c.height, mime: c.mime, rights: rightsForLicense(c.license) });
    try {
      const px = await pexelsVideos(q, orientation, 4);
      if (!px.available) unavailable.push('Pexels (no API key)');
      for (const v of px.items) push({ id: `${v.id}-${i}`, section: i, kind: 'video', source: 'pexels', title: v.title, text: v.title, thumb: v.thumbnail, preview: v.preview, downloadUrl: v.downloadUrl, pageUrl: v.pageUrl, author: v.author, license: v.license, duration: v.duration, rights: 'cleared' });
    } catch (e: any) { unavailable.push(`Pexels error: ${e.message}`); }
    try {
      const yt = await youtubeSearch(`${entity} ${q}`, 3);
      if (!yt.available) unavailable.push('YouTube reference search (no API key)');
      for (const v of yt.items) push({ id: `${v.id}-${i}`, section: i, kind: 'reference', source: 'youtube', title: v.title, text: v.title, thumb: v.thumbnail, pageUrl: v.pageUrl, author: v.author, license: 'YouTube Standard License', rights: 'blocked' });
    } catch (e: any) { unavailable.push(`YouTube error: ${e.message}`); }
  }

  // Score, dedupe and reject unsuitable candidates with an explicit reason.
  // The same picture can arrive twice (Commons search + an earlier download now in the library): key by origin.
  const mediaKey = (c: any) => c.originUrl || c.downloadUrl?.split('?')[0] || c.assetId || c.id;
  const seen = new Set<string>();
  const candidates = raw.filter(c => { const k = `${c.section}|${mediaKey(c)}`; if (seen.has(k)) return false; seen.add(k); return true; }).map(c => {
    const sec = sc.sections[c.section];
    const m = matchSubject(entity, sec.query || sec.heading, c.text);
    let reject: string | null = prevRejected[c.id] || null;
    if (!reject && c.source === 'youtube') reject = 'Reference only: YouTube videos are not licensed for download or reuse';
    if (!reject && c.rights === 'blocked') reject = `License not usable on a commercial channel (${c.license})`;
    if (!reject && m.subject === 'none' && !(c.ownerTagged && m.queryCov >= 0.5)) reject = `Does not depict ${entity} (subject match ${Math.round(m.entityCov * 100)}%)`;
    if (!reject && c.kind === 'image' && c.width && c.height && Math.max(c.width, c.height) < minEdge) reject = `Too low resolution (${c.width}×${c.height})`;
    if (!reject && /\b(logo|icon|map|diagram|chart|signature|coat of arms)\b/i.test(c.text)) reject = 'Logo/diagram, not footage of the subject';
    if (!reject && /\b(cmc|modell|modello|maquette|miniature|scale model|model car|model kit|toy|replica|lego|die-?cast|figurine|1[:\/](8|12|18|24|32|43|64))\b/i.test(c.text)) reject = 'Scale model or replica, not the real subject';
    if (!reject && c.kind === 'video' && c.duration && c.duration < 2) reject = 'Clip shorter than 2s';
    const { text, ...rest } = c;
    return { ...rest, relevance: m.relevance, subject: m.subject, rejected: !!reject, rejectReason: reject, rejectedBy: prevRejected[c.id] ? 'user' : reject ? 'auto' : null, clipStart: c.kind === 'video' && c.duration ? +Math.min(c.duration * 0.1, 3).toFixed(1) : 0 };
  }).sort((a, b) => b.relevance - a.relevance);

  // One pick per scene: cleared, not rejected, prefer exact subject, avoid repeating the same media.
  const selection: Record<number, string | null> = {};
  const used = new Set<string>();
  const rank = (c: any) => ({ exact: 3, brand: 2, related: 1, none: 0 } as any)[c.subject] * 10 + c.relevance + (c.kind === 'video' ? 0.5 : 0);
  sc.sections.forEach((_: any, i: number) => {
    const ok = candidates.filter(c => c.section === i && !c.rejected && c.rights === 'cleared').sort((a, b) => rank(b) - rank(a));
    const pick = ok.find(c => !used.has(mediaKey(c))) || ok[0];
    selection[i] = pick?.id ?? null;
    if (pick) used.add(mediaKey(pick));
  });
  const missing = Object.entries(selection).filter(([, v]) => !v).map(([k]) => +k);
  const coverage_ = sc.sections.map((sec: any, i: number) => { const c = candidates.find(x => x.id === selection[i]); return { section: i, heading: sec.heading, candidateId: c?.id || null, subject: c?.subject || null, available: candidates.filter(x => x.section === i && !x.rejected && x.rights === 'cleared').length, rejected: candidates.filter(x => x.section === i && x.rejected).length }; });
  docs.put('story', { id: story.id, footage: { at: new Date().toISOString(), scriptVersion: sc.version, entity, candidates, selection, missing, coverage: coverage_, unavailable: [...new Set(unavailable)] } });
  const rejected = candidates.filter(c => c.rejected).length;
  if (missing.length) events.log('warn', 'footage', `No cleared subject footage for ${missing.length}/${sc.sections.length} scene(s); ${rejected} candidate(s) rejected`, story.id);
  else events.log('success', 'footage', `Subject footage selected for all ${sc.sections.length} scenes (${rejected} unsuitable candidates rejected)`, story.id);
}

/** Download/resolve the selected candidate into a local file, recording it in the rights ledger. */
async function materialize(story: Doc, cand: any): Promise<{ file: string; kind: 'image' | 'video' } | null> {
  if (!cand) return null;
  if (cand.assetId) { const a = docs.get('asset', cand.assetId); if (a) { docs.put('asset', { id: a.id, usage: [...new Set([...(a.usage || []), story.id])] }); return { file: abs(a.file), kind: a.type === 'image' ? 'image' : 'video' }; } }
  if (!cand.downloadUrl) return null;
  const known = docs.list('asset').find(a => a.originUrl === cand.downloadUrl);
  if (known) { docs.put('asset', { id: known.id, usage: [...new Set([...(known.usage || []), story.id])] }); return { file: abs(known.file), kind: known.type === 'image' ? 'image' : 'video' }; }
  const dir = path.join(MEDIA_DIR, 'library'); mkdirSync(dir, { recursive: true });
  const ext = cand.kind === 'video' ? '.mp4' : (path.extname(new URL(cand.downloadUrl).pathname).toLowerCase() || '.jpg');
  const dest = path.join(dir, `${cand.source}-${uid()}${ext}`);
  await download(cand.downloadUrl, dest);
  const { asset } = await registerAsset(dest, { title: cand.title, type: cand.kind === 'video' ? 'video' : 'image', source: cand.source, license: cand.license, attribution: cand.author, sourceUrl: cand.pageUrl, originUrl: cand.downloadUrl, tags: tokens(cand.title), rights: cand.rights, usage: [story.id], thumbnail: cand.thumb });
  docs.put('asset', { id: asset.id, originUrl: cand.downloadUrl, usage: [...new Set([...(asset.usage || []), story.id])] });
  return { file: abs(asset.file), kind: cand.kind === 'video' ? 'video' : 'image' };
}

// ---------------------------------------------------------------- render
const CAPTION_COLORS: Record<string, string> = { gold: '#E9C46A', white: '#F5F5F5', rose: '#EBB4A6' };

export async function render(story: Doc, report: Report) {
  const s = getSettings();
  const sc = currentScript(story), nar = story.narrations?.[0], fx = story.footage;
  if (!sc || !nar || !fx) throw new Error('Render needs script, narration and footage');
  const prof = profileFor(s.runner.format);
  const { w: W, h: H } = prof;
  const dir = storyDir(story.id);
  const version = (story.rendersHistory?.length || 0) + (story.renders?.length || 0) + 1;
  const order: number[] = story.sceneOrder?.length === sc.sections.length ? story.sceneOrder : sc.sections.map((_: any, i: number) => i);
  // Section durations proportional to narration words; hook rides on the first scene, ending on the last.
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  const weights = sc.sections.map((x: any) => words(x.narration));
  weights[0] += words(sc.hook); weights[weights.length - 1] += words(sc.ending);
  const total = weights.reduce((a: number, b: number) => a + b, 0);
  const durs = weights.map((wt: number) => (wt / total) * nar.duration);
  const trims: Record<number, number> = story.trims || {};

  report(3, 'Fetching selected footage');
  const XF = 0.45; // crossfade length; every scene but the last is extended by XF so total length is unchanged
  const inputs: string[] = [], filters: string[] = [], scenes: any[] = [];
  for (const [n, i] of order.entries()) {
    const base = Math.max(1, durs[i] + (trims[i] || 0));
    const d = base + (n < order.length - 1 ? XF : 0);
    const cand = fx.candidates.find((c: any) => c.id === fx.selection[i]);
    let mat: Awaited<ReturnType<typeof materialize>> = null;
    const cleared = cand && !cand.rejected && cand.rights === 'cleared' && (!cand.assetId || docs.get('asset', cand.assetId)?.rights !== 'blocked');
    if (cand && !cleared) events.log('warn', 'render', `Scene ${i + 1}: selected footage is no longer rights-cleared — not used`, story.id);
    try { if (cleared) mat = await materialize(story, cand); } catch (e: any) { events.log('warn', 'render', `Footage download failed (${e.message}); using brand background`, story.id); }
    const pan = n % 2 ? `(iw-ow)*(1-t/${d.toFixed(2)})` : `(iw-ow)*t/${d.toFixed(2)}`;
    if (mat?.kind === 'image') {
      inputs.push('-loop', '1', '-framerate', '30', '-t', d.toFixed(3), '-i', mat.file);
      filters.push(`[${n}:v]scale=${Math.round(W * 1.18)}:${Math.round(H * 1.18)}:force_original_aspect_ratio=increase,crop=${Math.round(W * 1.18)}:${Math.round(H * 1.18)},crop=${W}:${H}:x='${pan}':y='(ih-oh)/2',setsar=1,fps=30,format=yuv420p[v${n}]`);
    } else if (mat?.kind === 'video') {
      inputs.push('-ss', String(cand.clipStart || 0), '-stream_loop', '-1', '-t', d.toFixed(3), '-i', mat.file);
      filters.push(`[${n}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,format=yuv420p,trim=duration=${d.toFixed(3)},setpts=PTS-STARTPTS[v${n}]`);
    } else {
      inputs.push('-f', 'lavfi', '-t', d.toFixed(3), '-i', `gradients=s=${W}x${H}:c0=0x0a0a0a:c1=0x3a2a10:c2=0x16100a:speed=0.03:rate=30:seed=${n + 1}`);
      filters.push(`[${n}:v]setsar=1,format=yuv420p[v${n}]`);
    }
    scenes.push({ section: i, duration: +base.toFixed(2), visual: mat ? cand.source : 'brand-background', subject: mat ? cand.subject : null, title: mat ? cand.title : null, license: mat ? cand.license : null, clipStart: mat?.kind === 'video' ? cand.clipStart || 0 : null });
  }
  const N = order.length;
  // Crossfade chain: offset_k = sum of the base durations of the scenes before k.
  if (N === 1) filters.push(`[v0]null[base]`);
  else {
    let prev = 'v0', offset = 0;
    for (let n = 1; n < N; n++) {
      offset += scenes[n - 1].duration;
      const out = n === N - 1 ? 'base' : `x${n}`;
      filters.push(`[${prev}][v${n}]xfade=transition=fade:duration=${XF}:offset=${offset.toFixed(3)}[${out}]`);
      prev = out;
    }
  }
  let last = 'base';
  let inputIdx = N;
  // Captions: burned-in PNG overlays when the text renderer is available, else soft subtitle track.
  let captionMode = 'soft';
  const overlays = story.overlays || [];
  if (s.captions.burnIn && await textcards()) {
    report(8, 'Rendering caption cards');
    const cdir = path.join(dir, `captions-v${version}`); mkdirSync(cdir, { recursive: true });
    const y = 1 - s.captions.safeBottomPct / 100 - 0.06;
    const cards = nar.cues.map((c: any, k: number) => ({ text: c.text, out: path.join(cdir, `c${k}.png`), w: W, h: H, size: prof.name === 'shorts' ? 68 : 54, color: CAPTION_COLORS[s.captions.theme] || '#F5F5F5', y, stroke: 3.5, shade: true }));
    const ovs = overlays.map((o: any, k: number) => ({ text: o.text, out: path.join(cdir, `o${k}.png`), w: W, h: H, size: prof.name === 'shorts' ? 84 : 64, color: '#F5F5F5', y: o.y ?? 0.2, shade: true, font: 'Didot Bold' }));
    await renderTextCards([...cards, ...ovs], path.join(cdir, 'spec.json'));
    [...cards.map((c: any, k: number) => ({ file: c.out, start: nar.cues[k].start, end: nar.cues[k].end })), ...ovs.map((c: any, k: number) => ({ file: c.out, start: overlays[k].start, end: overlays[k].end }))].forEach(c => {
      inputs.push('-i', c.file);
      filters.push(`[${last}][${inputIdx}:v]overlay=0:0:enable='between(t,${c.start},${c.end})'[o${inputIdx}]`);
      last = `o${inputIdx}`; inputIdx++;
    });
    captionMode = 'burned-in';
  }
  filters.push(`[${last}]fade=t=in:st=0:d=0.4,fade=t=out:st=${Math.max(0, nar.duration - 0.6).toFixed(2)}:d=0.6[vout]`);
  inputs.push('-i', abs(nar.file));
  const narIdx = inputIdx++;
  let audioMap = `${narIdx}:a`;
  const music = story.musicAssetId ? docs.get('asset', story.musicAssetId) : null;
  if (music) {
    inputs.push('-stream_loop', '-1', '-i', abs(music.file));
    const mIdx = inputIdx++;
    filters.push(`[${narIdx}:a]asplit=2[nar][key];[${mIdx}:a]volume=0.35[mus];[mus][key]sidechaincompress=threshold=0.04:ratio=10:attack=20:release=400[duck];[nar][duck]amix=inputs=2:duration=first:normalize=0[aout]`);
    audioMap = '[aout]';
  }
  const out = path.join(dir, `render-v${version}-${prof.name}.mp4`);
  const subArgs: string[] = captionMode === 'soft' ? ['-i', abs(nar.srt)] : [];
  const args = [...inputs, ...subArgs, '-filter_complex', filters.join(';'), '-map', '[vout]', '-map', audioMap,
    ...(captionMode === 'soft' ? ['-map', `${inputIdx}:s`, '-c:s', 'mov_text'] : []),
    '-c:v', 'libx264', '-preset', s.runner.priority === 'speed' ? 'veryfast' : 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-t', nar.duration.toFixed(3), '-movflags', '+faststart', out];
  report(10, `Encoding ${prof.name} ${W}×${H}`);
  const t0 = Date.now();
  await ffmpeg(args, nar.duration, pct => report(10 + pct * 0.88, `Encoding ${Math.round(pct)}%`));
  const p = await probe(out);
  const integrity = { durationOk: Math.abs(p.duration - nar.duration) < 1, hasVideo: !!p.video, hasAudio: !!p.audio, resolutionOk: p.video?.width === W && p.video?.height === H };
  if (!integrity.hasVideo || !integrity.hasAudio) throw new Error('Output integrity check failed: missing stream');
  docs.put('story', { id: story.id, renders: [{ version, at: new Date().toISOString(), file: mediaUrl(out), profile: prof.name, width: W, height: H, duration: +p.duration.toFixed(2), size: p.size, encodeSec: Math.round((Date.now() - t0) / 1000), captionMode, transitions: N > 1 ? `crossfade ${XF}s` : 'none', scenes, integrity, scriptVersion: sc.version, narrationVersion: nar.version }] });
  events.log('success', 'render', `Rendered v${version} (${(p.size / 1e6).toFixed(1)} MB, ${p.duration.toFixed(1)}s, captions ${captionMode})`, story.id);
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
  add('Technical', 'Duration', p.duration <= 60 || r.profile === 'landscape' ? 'pass' : 'fail', `${p.duration.toFixed(1)}s${r.profile === 'shorts' ? ' (Shorts limit 60s)' : ''}`);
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
    const v = await visionReview(file, r, story.footage?.entity || story.research?.entity || story.title, s.qc.visionModel, s.qc.frames).catch((e: any) => ({ error: e.message }));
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
  const a = sc?.analysis;
  add('Narrative', 'Factual consistency', a?.unsupportedNumbers?.length ? 'fail' : 'pass', a?.unsupportedNumbers?.length ? `Numbers not in verified research: ${a.unsupportedNumbers.join(', ')}` : 'All figures trace to verified claims', undefined, 15);
  add('Narrative', 'Pending research review', (story.research?.claims || []).some((c: any) => c.review === 'pending') ? 'warn' : 'pass', `${(story.research?.claims || []).filter((c: any) => c.review === 'pending').length} claim(s) awaiting review`);
  add('Narrative', 'Repetition', a?.repetitions?.length ? 'warn' : 'pass', a?.repetitions?.length ? a.repetitions.map((x: any) => `"${x.phrase}"×${x.count}`).join(', ') : 'No repeated phrases');
  add('Brand', 'Brand voice', a?.banned?.length ? 'fail' : a?.fillers?.length > 2 ? 'warn' : 'pass', a?.banned?.length ? `Banned: ${a.banned.join(', ')}` : `${a?.fillers?.length || 0} filler word type(s)`);
  const rights = (story.footage?.candidates || []).filter((c: any) => Object.values(story.footage.selection).includes(c.id));
  add('Rights', 'Footage rights', rights.every((c: any) => c.rights === 'cleared') ? 'pass' : 'fail', rights.map((c: any) => `${c.source}: ${c.license || c.rights}`).join('; ') || 'Brand background only', undefined, 12);
  const maxScore = checks.reduce((acc, c) => acc + c.weight, 0) || 1;
  const score = Math.round(100 * checks.reduce((acc, c) => acc + (c.status === 'pass' ? c.weight : c.status === 'warn' ? c.weight * 0.5 : 0), 0) / maxScore);
  const critical = checks.filter(c => c.status === 'fail');
  const verdict = critical.length ? 'BLOCKED' : score >= s.runner.qcMinScore ? (checks.some(c => c.status === 'warn') ? 'PASS_WARNING' : 'PASS') : 'NEEDS_REVISION';
  const rep = { at: new Date().toISOString(), renderVersion: r.version, verdict, score, checks, critical: critical.map(c => c.label) };
  docs.put('story', { id: story.id, qc: [rep] });
  events.log(verdict.startsWith('PASS') ? 'success' : 'warn', 'qc', `QC ${verdict} (${score}/100) on render v${r.version}`, story.id);
}

// ---------------------------------------------------------------- package (titles, description, thumbnails)
export async function pkg(story: Doc, report: Report) {
  const s = getSettings();
  const sc = currentScript(story), r = story.renders?.[0];
  if (!sc || !r) throw new Error('Package needs script and render');
  report(10, 'Writing title variants & description');
  const entity = story.research?.entity || story.title;
  const meta = await llmJson<{ titles: { text: string; rationale: string }[]; description: string; hashtags: string[] }>(
    `Create YouTube metadata for a luxury ${r.profile === 'shorts' ? 'Short' : 'video'} about ${entity}.\nScript: ${narrationText(sc)}\nReturn JSON {"titles":[5 objects {"text":"<=60 chars","rationale":"why it works"}],"description":"2-3 sentences, no hashtags, no links","hashtags":["6 hashtags without #"]}`, { storyId: story.id, temperature: 0.7 });
  const titles = [{ text: sc.title, rationale: 'Script working title' }, ...(meta.titles || [])].filter(t => t.text).map(t => ({ ...t, ...titleScore(t.text, entity) })).sort((a, b) => b.score - a.score);
  const corpus = `${narrationText(sc)} ${entity} ${story.category}`;
  const hashtags = (meta.hashtags || []).map(h => h.replace(/^#/, '').replace(/\s+/g, '')).filter(Boolean).map(tag => {
    const words = tag.replace(/([a-z])([A-Z])/g, '$1 $2');
    return { tag, relevant: coverage(words, corpus) >= 0.5 || ['luxury', 'shorts'].includes(tag.toLowerCase()) };
  });
  const sources = (story.research?.sources || []).filter((x: any) => x.type !== 'headline').map((x: any) => `• ${x.publisher}: ${x.url}`);
  const credits = (story.footage?.candidates || []).filter((c: any) => Object.values(story.footage.selection).includes(c.id) && c.source !== 'library').map((c: any) => `• ${c.title} — ${c.author || 'unknown'} (${c.license || c.source})`);
  const description = [meta.description, sources.length ? `\nSources:\n${sources.join('\n')}` : '', credits.length ? `\nFootage credits:\n${credits.join('\n')}` : '', `\n${hashtags.filter(h => h.relevant).map(h => '#' + h.tag).join(' ')}`].join('\n').trim();
  report(45, 'Generating thumbnail variants');
  const dir = storyDir(story.id);
  const thumbText = (sc.thumbText || entity).toUpperCase();
  const thumbs: any[] = [];
  const cards: any[] = [];
  for (const [k, frac] of [0.2, 0.5, 0.8].entries()) {
    const frame = path.join(dir, `thumb-frame-${k}.jpg`);
    await run('ffmpeg', ['-hide_banner', '-y', '-ss', (r.duration * frac).toFixed(2), '-i', abs(r.file), '-frames:v', '1', '-vf', 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,eq=contrast=1.08:saturation=1.1', frame]);
    cards.push({ text: thumbText, out: path.join(dir, `thumb-text-${k}.png`), w: 1280, h: 720, size: 92, color: ['#E9C46A', '#F5F5F5', '#EBB4A6'][k], y: [0.78, 0.22, 0.5][k], stroke: 4, shade: k === 2, font: 'Didot Bold' });
    thumbs.push({ frame, frameAt: +(r.duration * frac).toFixed(2) });
  }
  const canText = !!(await textcards());
  if (canText) await renderTextCards(cards, path.join(dir, 'thumb-spec.json'));
  for (const [k, t] of thumbs.entries()) {
    const out = path.join(dir, `thumbnail-${k + 1}.jpg`);
    if (canText) await run('ffmpeg', ['-hide_banner', '-y', '-i', t.frame, '-i', cards[k].out, '-filter_complex', 'overlay=0:0', '-q:v', '2', out]);
    else await run('ffmpeg', ['-hide_banner', '-y', '-i', t.frame, '-q:v', '2', out]);
    const wordsN = thumbText.split(/\s+/).length;
    t.file = mediaUrl(out);
    t.legibility = { words: wordsN, chars: thumbText.length, ok: wordsN <= 4 && thumbText.length <= 28 && canText, notes: [wordsN > 4 ? 'More than 4 words' : '', thumbText.length > 28 ? 'Text too long for mobile' : '', canText ? '' : 'Text overlay unavailable'].filter(Boolean) };
    delete t.frame;
  }
  const consistency = [
    { check: 'Title names the subject', ok: coverage(entity, titles[0].text) >= 0.5 },
    { check: 'Description names the subject', ok: coverage(entity, description) >= 0.5 },
    { check: 'Hashtags relevant to script', ok: hashtags.filter(h => h.relevant).length >= Math.ceil(hashtags.length * 0.6) },
    { check: 'Sources cited', ok: sources.length > 0 },
    { check: 'Footage credited', ok: credits.length > 0 || !Object.values(story.footage?.selection || {}).some(Boolean) },
  ];
  docs.put('story', { id: story.id, package: { at: new Date().toISOString(), titles, title: titles[0].text, description, hashtags, thumbnails: thumbs, thumbnail: thumbs[0]?.file, thumbText, consistency, renderVersion: r.version } });
  events.log('success', 'package', `Publishing package ready: ${titles.length} titles, ${thumbs.length} thumbnails`, story.id);
}

/** Extract frames at scene midpoints and ask a local vision model whether each shows the subject. */
async function visionReview(file: string, r: any, entity: string, model: string, n: number) {
  const s = getSettings();
  const tags = await fetch(`${s.llm.ollamaUrl}/api/show`, { method: 'POST', body: JSON.stringify({ model }), signal: AbortSignal.timeout(5000) }).then(x => x.ok ? x.json() : null).catch(() => null);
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
    const res = await fetch(`${s.llm.ollamaUrl}/api/chat`, { method: 'POST', signal: AbortSignal.timeout(300_000), body: JSON.stringify({ model, stream: false, think: false, format: 'json', keep_alive: '10m', options: { temperature: 0, num_ctx: 4096 },
      messages: [{ role: 'user', images: [img], content: `This is a frame from a short video about "${entity}". Ignore any caption text. Return JSON {"shows_subject": true|false (does the image actually show ${entity} or clearly the same kind of object from that brand), "real_not_replica": true|false (false if it is a scale model, toy, render or replica), "description": "what is visible, max 15 words", "quality_issues": [list visible defects such as blur, black frame, watermark, low resolution; empty if none]}` }] }) });
    if (!res.ok) throw new Error(`vision request failed (${res.status})`);
    const out = JSON.parse((await res.json()).message?.content || '{}');
    frames.push({ t: ft, frame: mediaUrl(jpg), shows_subject: !!out.shows_subject && out.real_not_replica !== false, replica: out.real_not_replica === false, description: String(out.description || ''), quality_issues: Array.isArray(out.quality_issues) ? out.quality_issues.slice(0, 4) : [] });
  }
  return { model, frames };
}

export const STAGE_FNS: Record<Exclude<Stage, 'publish'>, (story: Doc, report: Report) => Promise<void>> = { research, script, voice, footage, render, qc, package: pkg };
export { currentScript, abs as mediaPath, profileFor };
export type { Job };
// re-export for routes
export { jobs };
