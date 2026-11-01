# Luxury Vault — next-generation upgrade: audit and plan (2026-10-31)

Source of truth for this upgrade. Status words follow `FEATURE_REGISTER.md` (Verified / Tested / Integrated / Partial / Planned).
App source: `~/luxury-vault-app` (branch `phase1-native-ui`). The `EVERYTHING LUXURY VAULT` folder holds deployment files, docs and backups only.

## 1. Audit — what exists today (v0.8.17)

| Area | State | Evidence / notes |
|---|---|---|
| Job system | Verified | SQLite jobs table, atomic claim, leases + heartbeats, restart recovery (`requeueWorker`, `reapStale`), priorities, pause/resume, retry classes (transient / quality / permanent) |
| Resource Manager | Verified | Per-class limits, memory budget + macOS pressure gate, disk floor, history-based ETAs; daily render cap now shown as a hold (0.8.15) |
| AI routing | Verified | 12 providers incl. NVIDIA NIM, Groq, Ollama; per-task primary + fallback chain; free-only guard; cooldown after 429 / 3 failures; every call logged with route decisions, latency, cost |
| AI response cache | **Missing** | Identical prompts are re-sent on reruns; prompt hashes are not logged, so the duplicate rate is unmeasured |
| Agents | Partial | Stage functions act as roles (research, script, package, QC); up to 3 text reviewers; no shared production brief or decision log across stages |
| Shorts pipeline | Verified | discover → research → script → Kokoro narration → footage gate → render → vision QC → package → approval → publish |
| Long-form pipeline | Integrated | Orpheus (Dan) narration only, 8–10 min targets, own slots (off by default), never auto-approved. Proof video blocked twice on render — fixed in 0.8.17 (one caption track instead of ~300 FFmpeg inputs); render pending |
| Editor | Partial | Scene order, trims, overlays, music, SFX intensity, ducking, section preview renders; no clip-level replace UI on a timeline |
| Self-monitoring | Partial | Alerts: worker offline, low disk, bucket size. **Not watched:** stuck/stalled queues, failed-job clusters, provider outages, expired YouTube auth, missing media files, publishing errors |
| Cloud | Partial | Handoff to GitHub Actions batch runs, hybrid worker, B2/R2 object storage code; nothing deployed; Backblaze configured, backups off |
| UI identity | — | Black + **gold** (tokens in `globals.css`). The brief says black/white/purple; the existing identity is preserved until the owner confirms a change |
| Narration | — | Brief says "do not introduce Kokoro": Kokoro is already the Shorts narrator and is kept; nothing new is added on it |

## 2. Prioritized plan (dependency order, biggest real-world benefit first)

1. **Production reliability fixes** — Done (0.8.15–0.8.17): unblock resumes the blocked stage; render-cap holds visible; long-form subject matching; caption track for long renders; long-form slots and format-aware runner.
2. **Self-monitoring & diagnostics** — In progress (this session). One `diagnostics()` service: stuck queues with the real reason, jobs running far past their history, failure clusters, provider cooldowns/auth errors, YouTube re-auth, missing media for active stories, publishing errors. Each finding carries an actionable fix; alerts once per incident; nothing destructive is automated. API + Diagnostics page.
3. **AI call measurement → cache** — log a prompt hash per call; after a week of data, cache only where the measured duplicate rate justifies it (never for explicit "regenerate").
4. **Health-aware routing** — order eligible providers by recent success and latency (data already logged).
5. **Production brief & decision log** — one structured brief per story (concept, tone, edit style, sources) read by every stage; record decisions with reasons. Foundation for the specialized agents (Creative Director, Visual Director, Editor, QA, Supervisor).
6. **Style-aware editing** — per-video edit style chosen from the brief (pacing, transitions, motion, music); timeline with clip replace + scene regeneration in the Editor.
7. **UI pass** — command center (what the AI is doing / needs attention / failing), long-form studio view, approval center consolidation.
8. **Cloud readiness** — persistent worker evaluation and cost comparison; deploy only with authorization.

## 3. Rules in force
No publishing-mode/visibility/approval changes without the owner. No deletion of data or renders. No new paid services without cost + alternatives. Every feature ships with tests; results are measured, not claimed.

## 4. Progress log
- 2026-10-31 — item 1 done (f350f0e, 0f8c747, 199f881).
- 2026-10-31 — item 2 done (20daa80, 883118b): `diagnostics.ts`, `/api/self-check`, Diagnostics page, alerts once per incident. First live run found: footage gate failing 50×/24 h, 133 script-less stories sent to footage by auto-recovery (fixed in 07195b2), QC held by memory pressure.
- 2026-10-31 — long-form visual variety (883118b): Commons subject-family images; proof story usable unique images 24 → 87; planner repeats least-recently-shown (test fails on old planner, passes on new).
- 2026-10-31 — item 3 started: prompt hash logged per AI call; `/api/ai/duplicates` reports duplicate rate and wasted cost. Decide on a cache after ~7 days of data.
- 2026-10-31 — long-form quality (19f07a1, 23d9792): credits fit YouTube's limit (CC BY budget 26, `?curid=` links, real narrator label); documentary pacing (6.5 s stills) with its own QC thresholds; ordinal numbers verify figures; non-ShareAlike preferred; **real word-level caption timing for Orpheus** via local Qwen3-ForcedAligner (970/970 words; words inside real silences 104 → 1); "Re-time captions" action; Diagnostics badge in the sidebar.
- 2026-10-31 — **Long-form proof complete**: story b7d7ad01, render v4, 1920×1080, 8:06, −15.5 LUFS, QC PASS_WARNING 96/100, awaiting owner approval (not approved or published by the assistant).
- 2026-11-01 — proof video published by the owner (YouTube `nLHTJVyggko`, render v4).
- 2026-11-01 — premium long-form look (3275b3d): whole-picture framing over a blurred backdrop for photos that don't suit 16:9, eased slow drifts, cinematic grade (warm contrast, vignette, fine grain), gold/Didot chapter cards; verified on a preview of the proof story.
- 2026-11-01 — production efficiency (3275b3d, 0684e98): footage feasibility probe before script (measured 57/73 failures caught, 0/88 good stories stopped); off-brand discovery screen (7/472 past ideas, all crime/court); provider cooldowns now wait instead of blocking stories (was 41 failures/24 h); long-form ideas generated from iconic subjects with ≥6 usable photos (first run: Burj Al Arab, Biltmore Estate, Azzam, Bugatti Atlantic).
- Rejected after measurement: rewriting padded search subjects (more images, but often of the wrong subject).
- Next: motion B-roll needs a free Pexels API key (owner); per-scene search queries for long-form; branded opening sequence.
