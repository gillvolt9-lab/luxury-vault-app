// Production stages. Each stage reads the story, does real work, and writes its
// output back onto the story. Downstream outputs are invalidated when upstream changes.
import path from 'node:path';
import { mkdirSync, existsSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { docs, events, MEDIA_DIR, uid, Doc, Job, jobs } from './db';
import { getSettings } from './settings';
import { llmJson } from './llm';
import { newsSearch, fetchArticleText, wikipedia, commonsLicense, commonsFileName, pexelsVideos, youtubeSearch, download } from './sources';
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
  report(80, 'Analyzing structure');
  const analysis = analyzeScript(out, { bannedPhrases: s.brand.bannedPhrases, verifiedText: facts.join(' ') });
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
  await narrate(applyPronunciations(text, s.pronunciations), file, s.voice.voice, s.voice.rate, s.voice.targetLufs);
  report(70, 'Measuring loudness & aligning captions');
  const p = await probe(file);
  const lufs = await loudness(file);
  const cues = buildCaptions(text, p.duration, s.captions.wordsPerCaption);
  const srt = path.join(storyDir(story.id), `captions-v${version}.srt`);
  writeFileSync(srt, toSrt(cues));
  const wpm = Math.round(text.split(/\s+/).length / (p.duration / 60));
  docs.put('story', { id: story.id, narrations: [{ version, scriptVersion: sc.version, at: new Date().toISOString(), voice: s.voice.voice, rate: s.voice.rate, file: mediaUrl(file), srt: mediaUrl(srt), duration: +p.duration.toFixed(2), loudness: lufs, wpm, cues, alignment: 'proportional (character-weighted)' }] });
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

export async function footage(story: Doc, report: Report) {
  const s = getSettings();
  const sc = currentScript(story);
  if (!sc) throw new Error('No script');
  const orientation = s.runner.format === 'landscape' ? 'landscape' : 'portrait';
  const library = docs.list('asset').filter(a => a.type !== 'audio' && a.source !== 'render' && a.rights !== 'blocked');
  const candidates: any[] = [];
  const unavailable: string[] = [];
  for (const [i, sec] of sc.sections.entries()) {
    report((i / sc.sections.length) * 90, `Searching footage for “${sec.query}”`);
    const q = sec.query || sec.heading;
    for (const a of library) {
      const rel = coverage(q, `${a.title} ${(a.tags || []).join(' ')}`);
      if (rel >= 0.34) candidates.push({ id: a.id, section: i, kind: a.type, source: 'library', title: a.title, thumb: a.thumbnail || (a.type === 'image' ? a.file : null), relevance: +rel.toFixed(2), rights: a.rights || (a.license ? 'cleared' : 'unverified'), license: a.license, assetId: a.id });
    }
    try {
      const px = await pexelsVideos(q, orientation, 3);
      if (!px.available) unavailable.push('Pexels (no API key)');
      for (const v of px.items) candidates.push({ id: v.id, section: i, kind: 'video', source: 'pexels', title: v.title, thumb: v.thumbnail, downloadUrl: v.downloadUrl, pageUrl: v.pageUrl, author: v.author, license: v.license, relevance: +Math.max(0.3, coverage(q, v.title)).toFixed(2), rights: 'cleared' });
    } catch (e: any) { unavailable.push(`Pexels error: ${e.message}`); }
    try {
      const yt = await youtubeSearch(q, 3);
      if (!yt.available) unavailable.push('YouTube reference search (no API key)');
      for (const v of yt.items) candidates.push({ id: v.id, section: i, kind: 'reference', source: 'youtube', title: v.title, thumb: v.thumbnail, pageUrl: v.pageUrl, author: v.author, relevance: +coverage(q, v.title).toFixed(2), rights: 'not cleared — reference only' });
    } catch (e: any) { unavailable.push(`YouTube error: ${e.message}`); }
  }
  // Wikimedia images found during research are subject-accurate stills.
  for (const src of story.research?.sources || []) {
    if (!src.image || /\.svg/i.test(src.image)) continue;
    const lic = await commonsLicense(commonsFileName(src.image)).catch(() => null);
    sc.sections.forEach((sec: any, i: number) => {
      const ctx = `${sec.query} ${sec.heading} ${story.research?.entity}`;
      const fileWords = commonsFileName(src.image).replace(/\.\w+$/, '').replace(/[_-]+/g, ' ');
      const rel = Math.max(coverage(src.title, ctx), coverage(fileWords, ctx));
      if (rel >= 0.3) candidates.push({ id: `wm-${src.id}-${i}`, section: i, kind: 'image', source: 'wikimedia', title: src.title, thumb: src.image, downloadUrl: src.image.split('?')[0], pageUrl: lic?.url || src.url, author: lic?.artist, license: lic?.license || 'unknown', relevance: +Math.max(rel, 0.5).toFixed(2), rights: lic && /cc|public domain|pd/i.test(lic.license) ? 'cleared' : 'unverified' });
    });
  }
  candidates.sort((a, b) => b.relevance - a.relevance);
  const selection: Record<number, string | null> = {};
  const used = new Set<string>();
  sc.sections.forEach((_: any, i: number) => {
    const pick = candidates.find(c => c.section === i && c.rights === 'cleared' && !used.has(c.title)) || candidates.find(c => c.section === i && c.rights === 'cleared');
    selection[i] = pick?.id ?? null;
    if (pick) used.add(pick.title);
  });
  const missing = Object.entries(selection).filter(([, v]) => !v).map(([k]) => +k);
  docs.put('story', { id: story.id, footage: { at: new Date().toISOString(), scriptVersion: sc.version, candidates, selection, missing, unavailable: [...new Set(unavailable)] } });
  if (missing.length) events.log('warn', 'footage', `Missing cleared footage for ${missing.length}/${sc.sections.length} section(s) — brand background will be used`, story.id);
  else events.log('success', 'footage', `Footage selected for all ${sc.sections.length} sections`, story.id);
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
  const inputs: string[] = [], filters: string[] = [], scenes: any[] = [];
  for (const [n, i] of order.entries()) {
    const d = Math.max(1, durs[i] + (trims[i] || 0));
    const cand = fx.candidates.find((c: any) => c.id === fx.selection[i]);
    let mat: Awaited<ReturnType<typeof materialize>> = null;
    try { mat = await materialize(story, cand); } catch (e: any) { events.log('warn', 'render', `Footage download failed (${e.message}); using brand background`, story.id); }
    const pan = n % 2 ? `(iw-ow)*(1-t/${d.toFixed(2)})` : `(iw-ow)*t/${d.toFixed(2)}`;
    if (mat?.kind === 'image') {
      inputs.push('-loop', '1', '-framerate', '30', '-t', d.toFixed(3), '-i', mat.file);
      filters.push(`[${n}:v]scale=${Math.round(W * 1.18)}:${Math.round(H * 1.18)}:force_original_aspect_ratio=increase,crop=${Math.round(W * 1.18)}:${Math.round(H * 1.18)},crop=${W}:${H}:x='${pan}':y='(ih-oh)/2',setsar=1,fps=30,format=yuv420p[v${n}]`);
    } else if (mat?.kind === 'video') {
      inputs.push('-stream_loop', '-1', '-t', d.toFixed(3), '-i', mat.file);
      filters.push(`[${n}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,format=yuv420p,trim=duration=${d.toFixed(3)},setpts=PTS-STARTPTS[v${n}]`);
    } else {
      inputs.push('-f', 'lavfi', '-t', d.toFixed(3), '-i', `gradients=s=${W}x${H}:c0=0x0a0a0a:c1=0x3a2a10:c2=0x16100a:speed=0.03:rate=30:seed=${n + 1}`);
      filters.push(`[${n}:v]setsar=1,format=yuv420p[v${n}]`);
    }
    scenes.push({ section: i, duration: +d.toFixed(2), visual: mat ? cand.source : 'brand-background', title: cand?.title || null });
  }
  const N = order.length;
  filters.push(`${order.map((_, n) => `[v${n}]`).join('')}concat=n=${N}:v=1:a=0[base]`);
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
  docs.put('story', { id: story.id, renders: [{ version, at: new Date().toISOString(), file: mediaUrl(out), profile: prof.name, width: W, height: H, duration: +p.duration.toFixed(2), size: p.size, encodeSec: Math.round((Date.now() - t0) / 1000), captionMode, scenes, integrity, scriptVersion: sc.version, narrationVersion: nar.version }] });
  events.log('success', 'render', `Rendered v${version} (${(p.size / 1e6).toFixed(1)} MB, ${p.duration.toFixed(1)}s, captions ${captionMode})`, story.id);
}

// ---------------------------------------------------------------- QC
export async function qc(story: Doc, report: Report) {
  const s = getSettings();
  const r = story.renders?.[0], sc = currentScript(story), nar = story.narrations?.[0];
  if (!r) throw new Error('Nothing rendered');
  const file = abs(r.file);
  const checks: any[] = [];
  const add = (category: string, label: string, status: 'pass' | 'warn' | 'fail', finding: string, evidence?: any, weight = 10) => checks.push({ category, label, status, finding, evidence, weight });
  report(10, 'Probing streams');
  const p = await probe(file);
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
  const subject = r.scenes.filter((x: any) => x.visual !== 'brand-background').length / r.scenes.length;
  add('Subject', 'Subject correctness', subject >= 0.6 ? 'pass' : subject > 0 ? 'warn' : 'fail', `${Math.round(subject * 100)}% of scenes show sourced subject footage`, r.scenes, 15);
  const a = sc?.analysis;
  add('Narrative', 'Factual consistency', a?.unsupportedNumbers?.length ? 'fail' : 'pass', a?.unsupportedNumbers?.length ? `Numbers not in verified research: ${a.unsupportedNumbers.join(', ')}` : 'All figures trace to verified claims', undefined, 15);
  add('Narrative', 'Pending research review', (story.research?.claims || []).some((c: any) => c.review === 'pending') ? 'warn' : 'pass', `${(story.research?.claims || []).filter((c: any) => c.review === 'pending').length} claim(s) awaiting review`);
  add('Narrative', 'Repetition', a?.repetitions?.length ? 'warn' : 'pass', a?.repetitions?.length ? a.repetitions.map((x: any) => `"${x.phrase}"×${x.count}`).join(', ') : 'No repeated phrases');
  add('Brand', 'Brand voice', a?.banned?.length ? 'fail' : a?.fillers?.length > 2 ? 'warn' : 'pass', a?.banned?.length ? `Banned: ${a.banned.join(', ')}` : `${a?.fillers?.length || 0} filler word type(s)`);
  const rights = (story.footage?.candidates || []).filter((c: any) => Object.values(story.footage.selection).includes(c.id));
  add('Rights', 'Footage rights', rights.every((c: any) => c.rights === 'cleared') ? 'pass' : 'fail', rights.map((c: any) => `${c.source}: ${c.license || c.rights}`).join('; ') || 'Brand background only', undefined, 12);
  const maxScore = checks.reduce((acc, c) => acc + c.weight, 0);
  const score = Math.round(100 * checks.reduce((acc, c) => acc + (c.status === 'pass' ? c.weight : c.status === 'warn' ? c.weight * 0.5 : 0), 0) / maxScore);
  const verdict = checks.some(c => c.status === 'fail') ? 'BLOCKED' : score >= s.runner.qcMinScore ? (checks.some(c => c.status === 'warn') ? 'PASS_WARNING' : 'PASS') : 'NEEDS_REVISION';
  const rep = { at: new Date().toISOString(), renderVersion: r.version, verdict, score, checks };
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

export const STAGE_FNS: Record<Exclude<Stage, 'publish'>, (story: Doc, report: Report) => Promise<void>> = { research, script, voice, footage, render, qc, package: pkg };
export { currentScript, abs as mediaPath, profileFor };
export type { Job };
// re-export for routes
export { jobs };
