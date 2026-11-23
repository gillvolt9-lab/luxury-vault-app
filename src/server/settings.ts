import { kv, events } from './db';
// Kept in sync with llm.ts REGISTRY (settings must not import the router).
export const PROVIDER_IDS = ['ollama', 'gemini', 'groq', 'cerebras', 'openrouter', 'nvidia', 'mistral', 'deepseek', 'together', 'openai', 'anthropic'];

export const APPROVAL_RULES = ['manual', 'auto_on_pass', 'auto_on_pass_warning'];
export const DEFAULT_SETTINGS = {
  runner: {
    state: 'paused' as 'running' | 'paused' | 'stopped',
    videosPerWeek: 10,
    slots: ['10:00', '14:00', '18:00', '22:00'],
    days: [1, 2, 3, 4, 5] as number[], // 0=Sun
    timezone: 'America/New_York',
    prepHours: 3,
    priority: 'quality' as 'quality' | 'speed',
    approval: 'manual' as 'manual' | 'auto_on_pass' | 'auto_on_pass_warning',
    autoApproveLongform: false, // long-form waits for you unless this is on
    qcMinScore: 80,
    maxAttempts: 3,
    maxActive: 3,
    concurrency: 5,
    oneShortAtATime: true, // only one Short is worked on at a time (long-form and discovery are unaffected)
    autoDiscover: true,
    useLocal: true,
    useCloud: false,
    monthlyBudgetUsd: 25,
    perVideoBudgetUsd: 2,
    format: 'shorts' as 'shorts' | 'landscape',
    // A slot that passes before its video is ready: move it to the next free slot, or unschedule and alert.
    missedSlotPolicy: 'next_free_slot' as 'next_free_slot' | 'unschedule',
    // After this many failed jobs in a row: 'pause' stops the runner and alerts (work is kept); 'continue' skips the story.
    failurePolicy: 'pause' as 'pause' | 'continue', failureThreshold: 3,
    // Production gates (before expensive work): narration must fit maxShortSec at the measured voice rate; at least
    // minSubjectShare of narration time must have footage matched to the subject (exact/brand) before rendering.
    maxShortSec: 60, minSubjectShare: 0.6,
    // A story blocked in production is retried once, then archived and replaced by the next idea in its slot.
    autoReplaceBlocked: true,
    // Long-form narration length window (seconds, at the long-form voice's measured rate).
    longformSlots: [] as string[], // long-form publication times (max 4/day); empty = long-form is scheduled by hand only
    longformMinSec: 480, longformMaxSec: 660, longformFloorSec: 420,
    retentionDays: 30, retentionAuto: false, // owner turns automatic deletion on after reviewing the plan
  },
  goals: {
    topics: ['luxury watches', 'supercars', 'luxury hotels', 'superyachts', 'private islands', 'haute couture', 'fine jewelry', 'luxury real estate'],
    maxCategoryShare: 0.35, // diversity control: no category above this share of the last 20
    evergreenRatio: 0.5,
  },
  // AI routing. External providers are off until the owner saves a key AND enables them (data leaves the Mac).
  llm: { provider: 'ollama' as string, model: 'qwen3.5:9b', openaiModel: 'gpt-4o-mini', geminiModel: 'gemini-2.5-flash', nvidiaModel: 'meta/llama-3.3-70b-instruct', ollamaUrl: 'http://127.0.0.1:11434',
    enabled: { openai: false, gemini: false, nvidia: false } as Record<string, boolean>, routes: { research: 'default', script: 'default', package: 'default', analysis: 'default' } as Record<string, string>,
    fallback: false, timeoutSec: 180, maxRetries: 2, externalKill: false,
    // Per-provider settings (model, billing tier, budget, private-content permission) and per-task routing.
    providers: {} as Record<string, { model?: string; billing?: 'free' | 'paid' | 'unknown'; budgetUsd?: number; allowPrivate?: boolean }>,
    routing: {} as Record<string, { primary?: string; fallbacks?: string[]; strategy?: 'preferred' | 'cheapest' }>,
    allowPaidFallback: false, freeOnly: true },
  // Kokoro am_adam is the channel voice. macOS `say` is only a labelled, opt-in fallback (QC blocks it by default).
  voice: { provider: 'kokoro' as 'kokoro' | 'macos_say', kokoroVoice: 'am_adam', kokoroSpeed: 1.0, fallback: 'block' as 'block' | 'macos_say', voice: 'Daniel', rate: 175, targetLufs: -14, requireKokoro: true,
    // Long-form narration: local Orpheus (mlx-audio, Apache-2.0 weights) — no Kokoro and no silent fallback.
    // Shorts narrator: 'orpheus' is the most human-sounding local voice (Kokoro's am_adam is graded F+ by Kokoro itself).
    shortsEngine: 'kokoro' as 'kokoro' | 'orpheus', shortsVoice: 'dan',
    longformVoice: 'dan', orpheusModel: 'mlx-community/orpheus-3b-0.1-ft-4bit', longformLufs: -16 },
  captions: { shortsStyle: 'classic' as 'classic' | 'punchy', theme: 'gold' as 'gold' | 'white' | 'rose', wordsPerCaption: 4, maxChars: 26, burnIn: true, safeBottomPct: 22, safeTopPct: 12, safeRightPct: 14, fontSize: 64, font: 'Avenir Next Demi Bold', textColor: '#F5F5F5', highlightColor: '#E9C46A', highlight: true, panelOpacity: 0.45, minSyncPct: 0.85 },
  brand: {
    bannedPhrases: ['in today\'s video', 'smash that like', 'without further ado', 'game-changer', 'you won\'t believe'],
    channelName: 'Luxury Vault',
  },
  pronunciations: { 'Patek Philippe': 'Pah-tek Fill-eep', 'Hermès': 'Air-mez', 'Porsche': 'Por-shuh', 'Lamborghini': 'Lam-bor-ghee-nee' } as Record<string, string>,
  // Email goes through Resend (key in Keychain) only when enabled with a recipient.
  notifications: { native: true, onFailure: true, onPublish: true, onApproval: true, onPause: true, onSystem: true, email: false, emailTo: '', emailFrom: '' },
  // Publication is a dry run until the owner explicitly authorizes live uploads.
  publishing: { mode: 'dry_run' as 'dry_run' | 'live', privacy: 'private' as 'private' | 'unlisted' | 'public', authorizedAt: null as string | null, authorizedBy: null as string | null, maxUploadsPerDay: 100 },
  // textReviewers: provider ids of independent text-only QC reviewers (max 3). reviewerFailure: a reviewer that can't
  // answer adds a warning ('warn') or sends the video to human review ('review').
  qc: { multimodal: true, visionModel: 'qwen3.5:9b', frames: 4, visionProvider: 'ollama' as string, textReviewers: [] as string[], reviewerFailure: 'warn' as 'warn' | 'review' },
  // Autonomous Mode (runner + discovery + approval policy as one switch; never changes publishing permissions).
  autonomy: { enabled: false, enabledAt: null as string | null } as Record<string, any>,
  // Cloud operation. mode: local = this Mac only; hybrid = a remote coordinator owns queue/schedule and this Mac
  // contributes local AI work; cloud = this instance is the always-on coordinator. Nothing is provisioned from here.
  // Resource manager: per-class concurrent job limits and an application-level memory budget (scheduling rule, not an OS limit).
  resources: { maxRenders: 1, maxNarration: 1, maxQc: 1, maxLight: 4, ramBudgetGb: 6, ramReserveGb: 2, minFreeDiskGb: 5 },
  cloud: { mode: 'local' as 'local' | 'hybrid' | 'cloud', coordinatorUrl: '', workersPaused: false, maxRendersPerDay: 6, computeUsdPerHour: 0, fixedMonthlyUsd: 0, monthlyComputeBudgetUsd: 20,
    storage: { endpoint: '', bucket: '', region: 'auto', backups: false, archiveDeliverables: false, backupKeep: 14 } as Record<string, any>,
    hybridKinds: ['research', 'script'] as string[] },
  // Music bed: 'auto' uses a cleared library track tagged "music" (none → narration only).
  // musicLufs = bed loudness before ducking (≈12 LU under the -14 LUFS voice in pauses); the bed ducks further under speech.
  editor: { music: 'auto' as 'auto' | 'manual' | 'off', musicLufs: -26,
    // Sound design + transition language. Restraint by default: 'balanced' keeps ≤7 effects/min at low gain; 'auto' picks transitions per subject.
    sfx: 'balanced' as 'off' | 'subtle' | 'balanced' | 'cinematic', transitions: 'auto' as 'auto' | 'clean' | 'cinematic' | 'dynamic', duck: 'normal' as 'light' | 'normal' | 'strong' },
};
export type Settings = typeof DEFAULT_SETTINGS;

export function getSettings(): Settings {
  const s = kv.get('settings', {} as any);
  return Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([k, v]) =>
    [k, Array.isArray(v) || typeof v !== 'object' || k === 'pronunciations' ? (s[k] ?? v) : { ...v, ...(s[k] || {}) }])) as Settings;
}

const SLOT = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Validate + merge a partial settings patch. Throws on invalid input. */
export function updateSettings(patch: Partial<Record<keyof Settings, any>>): Settings {
  const cur = getSettings() as any;
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS)) throw new Error(`Unknown settings section: ${k}`);
    cur[k] = k === 'pronunciations' ? v : { ...cur[k], ...v };
  }
  const r = cur.runner as Settings['runner'];
  if (!['running', 'paused', 'stopped'].includes(r.state)) throw new Error('Invalid runner state');
  if (!APPROVAL_RULES.includes(r.approval)) throw new Error(`approval must be one of ${APPROVAL_RULES.join(', ')}`);
  if (typeof (r as any).autoApproveLongform !== 'boolean') throw new Error('autoApproveLongform must be true or false');
  if (!Array.isArray(r.slots) || !r.slots.every(s => SLOT.test(s))) throw new Error('Slots must be HH:MM');
  r.slots = [...new Set(r.slots)].sort();
  const lf = (r as any).longformSlots ?? [];
  if (!Array.isArray(lf) || !lf.every((s: string) => SLOT.test(s))) throw new Error('Long-form slots must be HH:MM');
  (r as any).longformSlots = [...new Set(lf as string[])].sort();
  if ((r as any).longformSlots.length > 4) throw new Error('At most 4 long-form slots per day');
  const clash = (r as any).longformSlots.filter((s: string) => r.slots.includes(s));
  if (clash.length) throw new Error(`Long-form slot ${clash.join(', ')} is already a Shorts slot — pick a different time`);
  if (!r.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)) throw new Error('Days must be 0-6');
  try { new Intl.DateTimeFormat('en', { timeZone: r.timezone }); } catch { throw new Error(`Unknown timezone ${r.timezone}`); }
  for (const [key, min, max] of [['videosPerWeek', 0, 100], ['prepHours', 0.5, 72], ['qcMinScore', 0, 100], ['maxAttempts', 1, 10], ['maxActive', 1, 20], ['concurrency', 1, 15], ['monthlyBudgetUsd', 0, 10000], ['perVideoBudgetUsd', 0, 1000]] as const) {
    const v = Number((r as any)[key]);
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${key} must be between ${min} and ${max}`);
    (r as any)[key] = v;
  }
  if (!['kokoro', 'orpheus'].includes((cur.voice as any).shortsEngine)) throw new Error('shortsEngine must be kokoro or orpheus');
  if (!['dan', 'leo', 'zac', 'tara', 'leah', 'jess', 'mia', 'zoe'].includes((cur.voice as any).shortsVoice)) throw new Error('Unknown Orpheus voice for Shorts');
  if (!['dan', 'leo', 'zac', 'tara', 'leah', 'jess', 'mia', 'zoe'].includes((cur.voice as any).longformVoice)) throw new Error('Unknown Orpheus voice');
  const l = cur.llm;
  const P = PROVIDER_IDS, TASK_IDS = ['research', 'script', 'package', 'analysis'];
  if (!P.includes(l.provider)) throw new Error('Unknown AI provider');
  for (const [t, v] of Object.entries(l.routes || {})) if (!TASK_IDS.includes(t) || !['default', ...P].includes(String(v))) throw new Error(`Invalid route for ${t}`);
  for (const k of Object.keys(l.enabled || {})) if (!P.includes(k) || k === 'ollama') throw new Error(`Unknown provider ${k}`);
  if (patch.llm?.providers) { const prev = (getSettings().llm as any).providers || {}; l.providers = { ...prev }; for (const [k, v] of Object.entries(patch.llm.providers as Record<string, any>)) l.providers[k] = { ...(prev[k] || {}), ...v }; }
  for (const [k, v] of Object.entries(l.providers || {}) as [string, any][]) {
    if (!P.includes(k)) throw new Error(`Unknown provider ${k}`);
    if (v.billing && !['free', 'paid', 'unknown'].includes(v.billing)) throw new Error('billing must be free, paid or unknown');
    if (v.budgetUsd != null && (!Number.isFinite(+v.budgetUsd) || +v.budgetUsd < 0 || +v.budgetUsd > 10000)) throw new Error('Provider budget must be 0–10000');
    if (v.model != null && (typeof v.model !== 'string' || v.model.length > 200)) throw new Error('Invalid model id');
  }
  if (patch.llm?.routing) { const prev = (getSettings().llm as any).routing || {}; l.routing = { ...prev }; for (const [k, v] of Object.entries(patch.llm.routing as Record<string, any>)) l.routing[k] = { ...(prev[k] || {}), ...v }; }
  for (const [t, r] of Object.entries(l.routing || {}) as [string, any][]) {
    if (!TASK_IDS.includes(t)) throw new Error(`Unknown task ${t}`);
    if (r.primary && !['auto', ...P].includes(r.primary)) throw new Error(`Unknown provider ${r.primary}`);
    if (r.fallbacks && (!Array.isArray(r.fallbacks) || r.fallbacks.some((x: string) => !P.includes(x)))) throw new Error('Invalid fallbacks');
    if (r.strategy && !['preferred', 'cheapest'].includes(r.strategy)) throw new Error('strategy must be preferred or cheapest');
  }
  for (const [k, lo, hi] of [['timeoutSec', 10, 900], ['maxRetries', 0, 5]] as const) { const v = Number(l[k]); if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`${k} must be between ${lo} and ${hi}`); l[k] = v; }
  if (patch.llm?.routes) l.routes = { ...DEFAULT_SETTINGS.llm.routes, ...(getSettings().llm as any).routes, ...patch.llm.routes };
  if (patch.llm?.enabled) l.enabled = { ...(getSettings().llm as any).enabled, ...patch.llm.enabled };
  if (!['next_free_slot', 'unschedule'].includes(r.missedSlotPolicy)) throw new Error('Invalid missed-slot policy');
  if (!['pause', 'continue'].includes(r.failurePolicy)) throw new Error('Invalid failure policy');
  for (const [k, lo, hi] of [['failureThreshold', 1, 20], ['retentionDays', 7, 365]] as const) { const v = Number((r as any)[k]); if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${k} must be between ${lo} and ${hi}`); (r as any)[k] = v; }
  if (!['ollama', 'gemini', 'openai', 'anthropic'].includes(cur.qc.visionProvider)) throw new Error('Vision provider must be ollama, gemini, openai or anthropic');
  const cl = cur.cloud;
  if (!['local', 'hybrid', 'cloud'].includes(cl.mode)) throw new Error('cloud.mode must be local, hybrid or cloud');
  if (cl.coordinatorUrl && !/^https:\/\/[^\s/]+(\/[^\s]*)?$|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[^\s]*)?$/.test(cl.coordinatorUrl)) throw new Error('Coordinator URL must be https:// (or http://localhost for testing)');
  for (const [k, lo, hi] of [['maxRendersPerDay', 0, 100], ['computeUsdPerHour', 0, 50], ['fixedMonthlyUsd', 0, 5000], ['monthlyComputeBudgetUsd', 0, 5000]] as const) { const v = Number(cl[k]); if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`${k} must be between ${lo} and ${hi}`); cl[k] = v; }
  if (patch.cloud?.storage) cl.storage = { ...(getSettings().cloud as any).storage, ...patch.cloud.storage };
  if (cl.storage.endpoint) {
    cl.storage.endpoint = String(cl.storage.endpoint).trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^\s/]+$|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(cl.storage.endpoint)) throw new Error(/^https?:\/\/[^\s/]+\/./.test(cl.storage.endpoint)
      ? 'Storage endpoint must be the server address only (e.g. https://s3.us-east-005.backblazeb2.com) — put the bucket name in the Bucket field, not in the endpoint'
      : 'Storage endpoint must start with https://');
  }
  // S3 bucket *names* (not provider bucket IDs). B2 allows upper-case letters, so case is accepted; spaces/slashes are not.
  if (cl.storage.bucket) {
    cl.storage.bucket = String(cl.storage.bucket).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/.test(cl.storage.bucket)) throw new Error('Bucket must be the bucket NAME (3–63 letters, digits, dots or hyphens), e.g. luxury-vault — not the bucket ID or a URL');
  }
  if (!Array.isArray(cl.hybridKinds) || !cl.hybridKinds.every((k: string) => ['discover', 'research', 'script'].includes(k))) throw new Error('hybridKinds may only include discover, research, script');
  const q: any = cur.qc;
  if (!Array.isArray(q.textReviewers) || q.textReviewers.length > 3 || !q.textReviewers.every((x: any) => PROVIDER_IDS.includes(x))) throw new Error('qc.textReviewers: up to 3 known provider ids');
  if (!['warn', 'review'].includes(q.reviewerFailure)) throw new Error('qc.reviewerFailure must be warn or review');
  const rs: any = (cur as any).resources;
  for (const [k, lo, hi] of [['maxRenders', 1, 4], ['maxNarration', 1, 4], ['maxQc', 1, 4], ['maxLight', 1, 12], ['ramBudgetGb', 1, 64], ['ramReserveGb', 0.5, 16], ['minFreeDiskGb', 1, 200]] as const) {
    const v = Number(rs[k]); if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`resources.${k} must be between ${lo} and ${hi}`); rs[k] = v;
  }
  const nt = cur.notifications;
  if (nt.emailTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(nt.emailTo)) throw new Error('Invalid notification email address');
  if (nt.emailFrom && !/^[^<>]*<?[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>?$/.test(nt.emailFrom)) throw new Error('Invalid sender address');
  const pb = cur.publishing;
  if (!['dry_run', 'live'].includes(pb.mode) || !['private', 'unlisted', 'public'].includes(pb.privacy)) throw new Error('Invalid publishing settings');
  if (patch.publishing && 'mode' in patch.publishing) {
    if (pb.mode === 'live' && patch.publishing.confirm !== 'AUTHORIZE LIVE UPLOADS') throw new Error('Live uploads need explicit authorization');
    pb.authorizedAt = pb.mode === 'live' ? new Date().toISOString() : null;
    pb.authorizedBy = pb.mode === 'live' ? 'owner (settings)' : null;
  }
  // Public visibility is a separate, deliberate decision from enabling live uploads.
  if (patch.publishing && patch.publishing.privacy === 'public' && patch.publishing.confirmPublic !== 'ALLOW PUBLIC VIDEOS') throw new Error('Public visibility needs explicit confirmation');
  const cap = Number(pb.maxUploadsPerDay);
  if (!Number.isInteger(cap) || cap < 1 || cap > 100) throw new Error('maxUploadsPerDay must be 1-100');
  delete pb.confirm; delete pb.confirmPublic;
  const ed = cur.editor;
  if (!['auto', 'manual', 'off'].includes(ed.music)) throw new Error('editor.music must be auto, manual or off');
  if (!['off', 'subtle', 'balanced', 'cinematic'].includes(ed.sfx)) throw new Error('editor.sfx must be off, subtle, balanced or cinematic');
  if (!['auto', 'clean', 'cinematic', 'dynamic'].includes(ed.transitions)) throw new Error('editor.transitions must be auto, clean, cinematic or dynamic');
  if (!['light', 'normal', 'strong'].includes(ed.duck)) throw new Error('editor.duck must be light, normal or strong');
  ed.musicLufs = Number(ed.musicLufs);
  if (!Number.isFinite(ed.musicLufs) || ed.musicLufs < -45 || ed.musicLufs > -18) throw new Error('musicLufs must be between -45 and -18');
  kv.set('settings', cur);
  events.log('info', 'settings', `Settings updated: ${Object.entries(patch).map(([k, v]) => `${k}.${Object.keys(v || {}).join('/')}`).join(', ')}`, undefined, { patch });
  return getSettings();
}
