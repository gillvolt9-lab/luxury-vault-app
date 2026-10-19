// Selectable QC reviewer models. Text reviewers receive ONLY text evidence (script, claims, automated check results) —
// they never see the video, and their records say so. Frame review stays with the vision check (qc.visionProvider).
// A reviewer can raise concerns or require human review; it can never turn a failed or blocked QC into a pass.
import { getSettings } from './settings';
import { llmJson, PROVIDERS, REGISTRY, modelFor, providerOverview, freeOnlyBlock, Provider } from './llm';
import { Doc } from './db';

export const MAX_REVIEWERS = 3;
export type Review = { provider: string; model: string | null; role: 'text'; input: string; status: 'ok' | 'failed' | 'skipped'; verdict?: 'pass' | 'concerns' | 'block'; findings?: Finding[]; error?: string; ms?: number; at: string };
type Finding = { severity: 'critical' | 'major' | 'minor'; area: string; detail: string; scene?: number | null };

const INPUT_NOTE = 'Text only: script, research claims with review state, automated check results. No video or frames.';

/** Every provider, with whether it can act as a text reviewer right now and why not. */
export function reviewerOptions() {
  const sel: string[] = (getSettings().qc as any).textReviewers || [];
  const all: any[] = providerOverview() as any;
  return all.map((p: any) => {
    const blocked = p.id !== 'ollama' ? freeOnlyBlock(p.id) : null;
    const reason = !p.configured ? 'No API key saved' : !p.enabled ? 'Not enabled in AI providers' : blocked || null;
    return { id: p.id, name: p.name, model: p.model, billing: p.billing, vision: !!(REGISTRY as any)[p.id]?.vision, selected: sel.includes(p.id), usable: !reason, reason, health: p.health?.status || null };
  });
}

const RUBRIC = `You are an independent quality reviewer for a ~50-second luxury YouTube Short. You receive TEXT ONLY (no video).
Judge: 1 factual accuracy vs the listed claims (flag statements not supported by verified claims), 2 hook and story clarity,
3 pacing for a Short, 4 misleading or unsupported presentation, 5 whether the automated checks reveal problems a viewer
would notice (footage relevance, captions, audio, black frames), 6 licensing/attribution flags.
Return JSON only: {"verdict":"pass"|"concerns"|"block","findings":[{"severity":"critical"|"major"|"minor","area":"<one of the six>","detail":"<specific, cite the sentence or check>","scene":<number or null>}]}.
"block" only for a critical problem (a false or unsupported factual statement, misleading framing, or a check showing the video does not show its subject).`;

export function reviewEvidence(story: Doc, sc: any, checks: any[]) {
  const claims = (story.research?.claims || []).map((c: any) => `- [${c.review}] ${c.correction || c.text}`).join('\n');
  const narration = sc ? [`HOOK: ${sc.hook}`, ...sc.sections.map((x: any, i: number) => `SCENE ${i + 1} (${x.heading}): ${x.narration}`), `ENDING: ${sc.ending}`].join('\n') : '(no script)';
  const auto = checks.filter((c: any) => c.status !== 'pass').map((c: any) => `- ${String(c.status).toUpperCase()} ${c.label}: ${c.finding}`).join('\n') || '- all automated checks passed';
  return `SUBJECT: ${story.footage?.entity || story.research?.entity || story.title}\n\nSCRIPT:\n${narration}\n\nRESEARCH CLAIMS ([approved|auto|corrected] are verified; [pending|rejected] are not):\n${claims || '(none)'}\n\nAUTOMATED CHECKS (non-passing):\n${auto}`;
}

function validate(out: any): { verdict: Review['verdict']; findings: Finding[] } {
  if (!out || !['pass', 'concerns', 'block'].includes(out.verdict) || !Array.isArray(out.findings)) throw new Error('Malformed reviewer response (expected {verdict, findings[]})');
  const findings = out.findings.slice(0, 12).filter((f: any) => f && ['critical', 'major', 'minor'].includes(f.severity) && typeof f.detail === 'string')
    .map((f: any) => ({ severity: f.severity, area: String(f.area || '').slice(0, 40), detail: f.detail.slice(0, 300), scene: Number.isFinite(f.scene) ? f.scene : null }));
  // A "block" must carry a critical finding; a critical finding means at least "block".
  const verdict = findings.some((f: Finding) => f.severity === 'critical') ? 'block' : out.verdict === 'block' ? 'concerns' : out.verdict;
  return { verdict, findings };
}

/** Run each selected text reviewer once on the same evidence, independently. Failures are recorded, never substituted. */
export async function runTextReviews(story: Doc, sc: any, checks: any[], ask: (p: string, o: any) => Promise<any> = llmJson, ids?: string[]): Promise<Review[]> {
  const sel = [...new Set((ids || (getSettings().qc as any).textReviewers || []) as string[])].slice(0, MAX_REVIEWERS);
  const evidence = reviewEvidence(story, sc, checks);
  const out: Review[] = [];
  for (const id of sel) {
    const at = new Date().toISOString(), base = { provider: id, model: (PROVIDERS as readonly string[]).includes(id) ? modelFor(id as Provider) || null : null, role: 'text' as const, input: INPUT_NOTE, at };
    if (!(PROVIDERS as readonly string[]).includes(id)) { out.push({ ...base, status: 'skipped', error: 'Unknown provider' }); continue; }
    const t0 = Date.now();
    try {
      const res = validate(await ask(`${RUBRIC}\n\n${evidence}`, { task: 'analysis', storyId: story.id, provider: id as Provider }));
      out.push({ ...base, status: 'ok', ...res, ms: Date.now() - t0 });
    } catch (e: any) { out.push({ ...base, status: 'failed', error: String(e.message || e).slice(0, 240), ms: Date.now() - t0 }); }
  }
  return out;
}

/** Combine reviews with the automated verdict. Only ever makes the outcome stricter. */
export function applyReviews(verdict: string, reviews: Review[], failurePolicy: 'warn' | 'review' = 'warn') {
  if (verdict === 'BLOCKED' || verdict === 'NEEDS_REVISION') return { verdict, reason: null as string | null };
  const blocks = reviews.filter(r => r.status === 'ok' && r.verdict === 'block');
  const failed = reviews.filter(r => r.status !== 'ok');
  if (blocks.length) return { verdict: 'REVIEW_REQUIRED', reason: blocks.map(b => `${b.provider}: ${b.findings!.filter(f => f.severity === 'critical').map(f => f.detail).join('; ')}`).join(' | ') };
  if (failed.length && failurePolicy === 'review') return { verdict: 'REVIEW_REQUIRED', reason: `Reviewer(s) unavailable: ${failed.map(f => `${f.provider} (${f.error})`).join('; ')}` };
  const concerns = reviews.some(r => r.status === 'ok' && r.verdict === 'concerns') || failed.length;
  return { verdict: verdict === 'PASS' && concerns ? 'PASS_WARNING' : verdict, reason: null };
}
