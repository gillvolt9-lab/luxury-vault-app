// Shot-level edit plan. Sections are timed to the narration; each section is cut into ~3.4 s shots
// with an intentional motion, framing and transition. User edits are stored per shot id and
// re-applied whenever the plan is rebuilt (new narration, new footage), so manual work survives.
import { Doc } from './db';
import { numbersIn } from './text';

export const MOTIONS = ['push-in', 'pull-out', 'pan-left', 'pan-right', 'static'] as const;
export const TRANSITIONS = ['cut', 'fade', 'dissolve', 'fadeblack', 'smoothleft', 'smoothright', 'smoothup', 'slideup', 'wipeleft', 'circleopen', 'zoomin'] as const;
export const TRANSITION_STYLES = ['auto', 'clean', 'cinematic', 'dynamic'] as const;
export type TransitionStyle = typeof TRANSITION_STYLES[number];
/** Auto picks the least distracting language that suits the subject: energy for cars, restraint for quiet luxury. */
export function resolveStyle(style: TransitionStyle | undefined, category?: string): Exclude<TransitionStyle, 'auto'> {
  if (style && style !== 'auto') return style;
  return category === 'Automotive' || category === 'Yachts' ? 'dynamic' : ['Watches', 'Jewelry', 'Fashion', 'Real Estate', 'Travel'].includes(category || '') ? 'cinematic' : 'clean';
}
export type Motion = typeof MOTIONS[number];
export type Transition = typeof TRANSITIONS[number];
export type Shot = {
  id: string; section: number; purpose: 'hook' | 'context' | 'detail' | 'comparison' | 'payoff';
  start: number; duration: number; candidateId: string | null; secondaryId: string | null;
  layout: 'full' | 'split' | 'card'; reframe: boolean;
  motion: Motion; focusX: number; focusY: number; zoom: number;
  transition: Transition; transitionDur: number; why: string;
  callout: { text: string; label: string } | null; edited: string[];
  clipStart?: number; // a later cut from the same clip starts further in (several shots from one clip, like a real edit)
};
export type ShotEdit = Partial<Pick<Shot, 'candidateId' | 'motion' | 'transition' | 'focusX' | 'focusY' | 'zoom' | 'duration'>> & { callout?: null };

const TARGET_SHOT = 3.4; // seconds; Shorts retention drops on static holds, so long sections get 2-3 cuts
const SHORT_CLIP_SHOT = 2.2, LONGFORM_CLIP_SHOT = 2.8; // with real motion footage (references cut every 0.5–1.6 s)
const LONGFORM_SHOT = 6.5; // documentary pacing: a still can hold longer when the narration explains it
// ponytail: fixed budget — every CC BY image must be credited in a 5,000-character YouTube description (~130 chars per
// credit line beside sources and copy). Public-domain images are free of it; compute from the real description if it binds.
export const LONGFORM_MAX_CREDITED = 26;
export const needsCredit = (c: any) => /\bby\b/i.test(c?.license || '');
const CUT = 0.04;
const REFRAMES: [number, number][] = [[0.3, 0.42], [0.7, 0.5], [0.5, 0.32], [0.45, 0.6]];        // a one-frame blend reads as a hard cut and keeps the xfade chain uniform
const COMPARE = /\b(than|versus|vs\.?|compared|whereas|unlike|while the)\b/i;
// Within the same subject tier, prefer pictures without a ShareAlike licence (BY-SA adaptations must carry the same
// licence, which can conflict with YouTube's standard licence). Never outranks a better subject match.
const rankOf = (c: any) => ({ exact: 3, brand: 2, related: 1, none: 0 } as any)[c.subject] * 10 + c.relevance + (c.kind === 'video' ? 0.5 : 0) - (/\bSA\b|ShareAlike/i.test(c.license || '') ? 0.3 : 0);
export const mediaKey = (c: any) => c.originUrl || c.downloadUrl?.split('?')[0] || c.assetId || c.id;

/** Section start/end on the narration timeline: hook rides on the first section, the ending on the last. */
export function sectionTimes(sc: any, nar: any): { start: number; end: number; method: string }[] {
  const n = sc.sections.length;
  const segs = nar.segments as { start: number; end: number }[] | null;
  if (segs && segs.length === n + 2) {
    let prev = 0;
    return sc.sections.map((_: any, i: number) => { const end = i === n - 1 ? nar.duration : Math.min(nar.duration, segs[i + 1].end + 0.09); const r = { start: prev, end, method: 'narration segment timestamps' }; prev = end; return r; });
  }
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  const w = sc.sections.map((x: any) => words(x.narration)); w[0] += words(sc.hook); w[n - 1] += words(sc.ending);
  const tot = w.reduce((a: number, b: number) => a + b, 0) || 1;
  let t = 0;
  return w.map((x: number) => { const r = { start: t, end: t + (x / tot) * nar.duration, method: 'word-count estimate' }; t = r.end; return r; });
}

/** Build the shot list for a story (deterministic for the same inputs) and apply stored user edits. */
export function planShots(story: Doc, sc: any, nar: any, verifiedNums: Set<string>, styleSetting?: TransitionStyle): Shot[] {
  const style = resolveStyle(story.editStyle?.transitions || styleSetting, story.category);
  const fx = story.footage || { candidates: [], selection: {} };
  const edits: Record<string, ShotEdit> = story.editPlan?.edits || {};
  const times = sectionTimes(sc, nar);
  const n = sc.sections.length;
  // A candidate whose download failed twice is skipped automatically (a manual pick still forces a retry).
  const usable = (c: any) => c && !c.rejected && c.rights === 'cleared' && (c.downloadFailures || 0) < 2;
  const used = new Set<string>();
  const lastUse = new Map<string, number>(); // media → index of the shot that last showed it
  const shots: Shot[] = [];
  let splitUsed = false, sectionTransition = 0, reframes = 0;
  const long = story.format === 'longform', target = long ? LONGFORM_SHOT : TARGET_SHOT;
  const credited = new Set<string>(), maxCredited = long ? LONGFORM_MAX_CREDITED : Infinity;
  const clipUses = new Map<string, number>(); // how many shots already cut from each clip
  const entity = String(fx.entity || story.research?.entity || story.title || '');

  for (let i = 0; i < n; i++) {
    const sec = sc.sections[i], { start, end } = times[i], dur = end - start;
    const purpose: Shot['purpose'] = i === 0 ? 'hook' : i === n - 1 ? 'payoff' : COMPARE.test(sec.narration) ? 'comparison' : i % 2 ? 'context' : 'detail';
    const ranked = fx.candidates.filter((c: any) => c.section === i && usable(c) && !c.broll).sort((a: any, b: any) => rankOf(b) - rankOf(a));
    const chosen = fx.candidates.find((c: any) => c.id === fx.selection?.[i]);
    const pool = usable(chosen) ? [chosen, ...ranked.filter((c: any) => c.id !== chosen.id)] : ranked;
    // Real clips carry faster cutting (several cuts per clip); stills need time for the camera move to read.
    const hasClips = pool.some((c: any) => c.kind === 'video');
    const pace = hasClips ? (long ? LONGFORM_CLIP_SHOT : SHORT_CLIP_SHOT) : target;
    const count = Math.max(1, Math.min(long ? 12 : 10, Math.round(dur / pace)));
    // Hook: a fast first cut (≤2.4 s) on the strongest image, then the rest of the section.
    const lens = i === 0 && count > 1 ? [Math.min(2.4, dur * 0.4), ...Array(count - 1).fill((dur - Math.min(2.4, dur * 0.4)) / (count - 1))] : Array(count).fill(dur / count);
    const nums = numbersIn(sec.narration).filter(x => verifiedNums.has(x));
    const figure = nums.find(x => /^(1[89]|20)\d\d$/.test(x)) || nums[0];

    let t = start;
    for (let k = 0; k < count; k++) {
      const id = `s${i}-${k}`;
      const fresh = pool.find((c: any) => !used.has(mediaKey(c)) && (!needsCredit(c) || credited.size < maxCredited));
      // Out of new media: re-frame an earlier shot, but never the one directly before this cut.
      const prevKey = shots.length ? shots[shots.length - 1].candidateId : null;
      const prevMedia = prevKey ? mediaKey(fx.candidates.find((c: any) => c.id === prevKey) || {}) : null;
      // Out of new media: the picture shown longest ago, so unavoidable repeats are spread as far apart as possible.
      const stalest = [...pool].filter((c: any) => mediaKey(c) !== prevMedia && (!needsCredit(c) || credited.has(mediaKey(c)) || credited.size < maxCredited)).sort((a: any, b: any) => (lastUse.get(mediaKey(a)) ?? -1) - (lastUse.get(mediaKey(b)) ?? -1))[0];
      // Still nothing (budget spent, section pool exhausted): reuse an affordable picture from any section.
      const anywhere = stalest ? null : fx.candidates.filter((c: any) => usable(c) && !c.broll && mediaKey(c) !== prevMedia && (!needsCredit(c) || credited.has(mediaKey(c)))).sort((a: any, b: any) => (lastUse.get(mediaKey(a)) ?? -1) - (lastUse.get(mediaKey(b)) ?? -1))[0];
      // Long-form: one moving atmosphere shot mid-section (never the chapter opener) breaks the run of stills.
      const broll = long && count >= 3 && k === Math.floor(count / 2) ? fx.candidates.find((c: any) => c.section === i && c.broll && usable(c) && !used.has(mediaKey(c))) : null;
      // Shorts: averaged 18 % real motion (YouTube refuses "image slideshows"). The second shot of a section uses a real
      // clip of the subject or brand when one exists; the opener stays the exact subject.
      const clip = !long && !broll && k === 1 && count >= 2 && (fresh || stalest)?.kind !== 'video' ? pool.find((c: any) => c.kind === 'video' && ['exact', 'brand'].includes(c.subject) && !used.has(mediaKey(c))) : null;
      const pick = broll || clip || fresh || stalest || anywhere || pool[0] || null;
      if (pick) { used.add(mediaKey(pick)); lastUse.set(mediaKey(pick), shots.length); if (needsCredit(pick)) credited.add(mediaKey(pick)); }
      const reframe = !!pick && !fresh;
      let layout: Shot['layout'] = pick ? 'full' : 'card', secondaryId: string | null = null;
      // One comparison split per video: two distinct subject shots stacked when the narration compares.
      if (purpose === 'comparison' && !splitUsed && pick && k === count - 1) {
        const other = pool.find((c: any) => mediaKey(c) !== mediaKey(pick) && (c.subject === 'exact' || c.subject === 'brand') && (!needsCredit(c) || credited.has(mediaKey(c)) || credited.size < maxCredited));
        if (other && needsCredit(other)) credited.add(mediaKey(other));
        if (other) { layout = 'split'; secondaryId = other.id; splitUsed = true; }
      }
      const still = pick?.kind !== 'video';
      // Motion: the opening shot pushes in (energy), the final shot pulls out (reveal); between them the
      // moves rotate so consecutive shots never repeat the same direction.
      const motion: Motion = !still ? 'static' : i === 0 && k === 0 ? 'push-in' : i === n - 1 && k === count - 1 ? 'pull-out' : (['pan-left', 'push-in', 'pan-right', 'pull-out'] as Motion[])[shots.length % 4];
      // Re-framed repeats crop a different region (detail shot) so the viewer sees new information.
      const [rfx, rfy] = REFRAMES[reframes % REFRAMES.length]; if (reframe) reframes++;
      const lastShot = i === n - 1 && k === count - 1;
      let transition: Transition = 'cut', transitionDur = CUT, why = 'Same thought continues — hard cut keeps the pace up';
      if (lastShot) { transition = 'cut'; transitionDur = 0; why = 'Final shot fades out with the video'; }
      else if (k === count - 1) {
        // Section boundary: the transition signals a change of topic. The style sets the vocabulary;
        // directional moves continue the outgoing shot's camera motion (motion-matched cut).
        const dir: Transition = motion === 'pan-left' ? 'smoothright' : 'smoothleft';
        const last2 = i === n - 2;
        if (style === 'clean') { transition = last2 ? 'fadeblack' : 'fade'; transitionDur = last2 ? 0.35 : 0.25; why = last2 ? 'Clean: one brief dip before the payoff' : 'Clean: a short crossfade marks the new section without calling attention'; }
        else if (style === 'dynamic') {
          if (i === 0) { transition = dir; transitionDur = 0.3; why = `Dynamic: hook → story with a quick push that continues the ${motion} move`; }
          else if (last2) { transition = 'fadeblack'; transitionDur = 0.25; why = 'Dynamic: a quick dip to black punches into the payoff (zoom-through was rejected: it washes out to a near-white frame)'; }
          else { const opts: [Transition, string][] = [['slideup', 'Dynamic: an upward slide keeps momentum'], ['wipeleft', 'Dynamic: a directional wipe for the next beat']]; [transition, why] = opts[sectionTransition++ % opts.length]; transitionDur = 0.3; }
        } else {
          if (i === 0) { transition = dir; transitionDur = 0.35; why = `Cinematic: hook → story, a directional push that continues the ${motion} move`; }
          else if (last2) { transition = 'fadeblack'; transitionDur = 0.4; why = 'Cinematic: a brief dip to black sets up the final reveal'; }
          else { const opts: [Transition, string][] = [['dissolve', 'Cinematic: new topic — a soft dissolve'], ['smoothup', 'Cinematic: new topic — an upward push keeps energy'], ['fade', 'Cinematic: new topic — a crossfade']]; [transition, why] = opts[sectionTransition++ % opts.length]; transitionDur = 0.4; }
        }
      }
      shots.push({
        id, section: i, purpose, start: +t.toFixed(3), duration: +lens[k].toFixed(3), candidateId: pick?.id ?? null, secondaryId, layout, reframe,
        motion, focusX: reframe ? rfx : 0.5, focusY: reframe ? rfy : 0.45, zoom: reframe ? 1.22 : 1, transition, transitionDur, why,
        // Long-form opens each section with a chapter card, so its figure callout lands on the second shot.
        callout: k === (long ? 1 : 0) && figure && i > 0 ? { text: figure, label: String(sec.heading || '').toUpperCase().slice(0, 24) } : i === 0 && k === 0 && entity ? { text: entity.toUpperCase().slice(0, 28), label: '' } : null,
        edited: [],
        ...(pick?.kind === 'video' ? (() => { const u = clipUses.get(mediaKey(pick)) || 0; clipUses.set(mediaKey(pick), u + 1); return u ? { clipStart: +(((pick.clipStart || 0) + u * 2.7) % Math.max(1, (pick.duration || 10) - lens[k])).toFixed(2) } : {}; })() : {}),
      });
      t += lens[k];
    }
  }
  return applyEdits(shots, edits, times);
}

/** Re-apply stored edits; a duration change moves the cut inside its section (the section stays locked to the narration). */
function applyEdits(shots: Shot[], edits: Record<string, ShotEdit>, times: { start: number; end: number }[]): Shot[] {
  const out = shots.map(s => { const e = edits[s.id]; if (!e) return s; const { duration, ...rest } = e; return { ...s, ...rest, transitionDur: e.transition && s.transitionDur ? (e.transition === 'cut' ? CUT : 0.4) : s.transitionDur, callout: 'callout' in e ? null : s.callout, edited: Object.keys(e) }; });
  for (let i = 0; i < times.length; i++) {
    const sec = out.filter(s => s.section === i);
    if (sec.length < 2 || !sec.some(s => edits[s.id]?.duration != null)) continue;
    const total = times[i].end - times[i].start;
    const want = sec.map(s => edits[s.id]?.duration ?? s.duration);
    const fixed = sec.slice(0, -1).reduce((a, s, k) => a + Math.max(0.8, Math.min(want[k], total - 0.8 * (sec.length - k - 1))), 0);
    let t = times[i].start;
    sec.forEach((s, k) => { const d = k < sec.length - 1 ? Math.max(0.8, Math.min(want[k], total - 0.8 * (sec.length - k - 1))) : Math.max(0.8, total - fixed); const idx = out.indexOf(s); out[idx] = { ...s, start: +t.toFixed(3), duration: +d.toFixed(3) }; t += d; });
  }
  return out;
}

/** Validate one shot edit coming from the editor UI. Throws with a readable message. */
export function validateEdit(shot: Shot | undefined, e: any, candidates: any[]): ShotEdit {
  if (!shot) throw new Error('Unknown shot');
  const out: any = {};
  if ('candidateId' in e) {
    const c = candidates.find((x: any) => x.id === e.candidateId);
    if (e.candidateId !== null && (!c || c.rejected || c.rights !== 'cleared')) throw new Error('That clip is not rights-cleared for use');
    out.candidateId = e.candidateId;
  }
  if ('motion' in e) { if (!MOTIONS.includes(e.motion)) throw new Error('Unknown motion'); out.motion = e.motion; }
  if ('transition' in e) { if (!TRANSITIONS.includes(e.transition)) throw new Error('Unknown transition'); out.transition = e.transition; }
  for (const [k, lo, hi] of [['focusX', 0, 1], ['focusY', 0, 1], ['zoom', 1, 2], ['duration', 0.8, 30]] as const) {
    if (k in e) { const v = Number(e[k]); if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`${k} must be between ${lo} and ${hi}`); out[k] = v; }
  }
  if ('callout' in e) { if (e.callout !== null) throw new Error('Callouts can only be removed'); out.callout = null; }
  if (!Object.keys(out).length) throw new Error('Nothing to change');
  return out;
}
