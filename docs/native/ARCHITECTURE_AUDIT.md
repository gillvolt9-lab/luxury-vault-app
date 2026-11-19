# Architecture audit — Luxury Vault 0.8.28 (Phase Zero, 18 Nov 2026)

Read-only audit. Evidence = file paths, live database reads (read-only) and measured outputs. Nothing was changed.

## 1. What exists

| Layer | Implementation | Evidence |
|---|---|---|
| Desktop shell | Tauri 2 (Rust) app bundling Node 24 + the service | `src-tauri/`, `/Applications/Luxury Vault.app` (0.8.28) |
| UI | Next.js static export, 23 pages (Runner, Discover, Research, Script, Voice, Footage, Editor, Render, QC, Calendar, Published, Analytics, Resources, Diagnostics, Workers, Settings…) | `src/app/*` |
| Service | Express API, 107 routes, 29 modules, one process with roles `all / web / worker / scheduler` | `src/server/*.ts`, `server-dist/server.cjs` |
| Database | SQLite (`node:sqlite`): `docs` (stories, assets, spend, notifications…), `jobs`, `events`, `kv` | `src/server/db.ts` |
| Job queue | Durable SQLite queue: atomic claim, leases + heartbeats, lease reaper, priorities, pause, cancel, retry classes (transient/quality/permanent/auth/rights), cooldown-aware retry, one live job per story+stage (unique index) | `db.ts`, `runner.ts` |
| Scheduler / runner | Slot filling (Shorts + long-form slots), stage chaining, auto-recovery, approval policy, YouTube scheduling, upload cap | `runner.ts`, `weekplan.ts` |
| Resource manager | Per-class concurrency, memory budget + macOS pressure gate, disk floor, daily render cap, ETAs from history | `resources.ts` |
| Self-diagnosis | Stalled queues, overruns, failure clusters, provider cooldowns, auth/publish blocks, missing media | `diagnostics.ts` |
| AI routing | 12 providers (Ollama, Gemini, Groq, Cerebras, OpenRouter, NVIDIA NIM, Mistral, DeepSeek, Together, OpenAI, Anthropic), per-task primary+fallback chain, free-only guard, cooldowns, spend + decision log, prompt-hash duplicate measurement | `llm.ts` |
| "Agents" | **No separate agent framework.** The workforce is the pipeline stages (discover → research → script → voice → footage → render → QC → package → publish) plus up to 3 text-reviewer models in QC | `pipeline.ts`, `reviewers.ts` |
| Narration | Kokoro 82M (local Python) for Shorts; Orpheus 3B 4-bit via MLX (local) for long-form; macOS `say` labelled fallback; Qwen3 forced aligner for Orpheus word timing | `media.ts`, `scripts/*.py` |
| Captions | `scripts/textcards.swift` (AppKit/Core Text) draws transparent PNG cards; FFmpeg overlays them as one timed track | `pipeline.ts` |
| Renderer | FFmpeg `filter_complex` (stills → Ken Burns, clips, xfade transitions, grade, blur framing, captions, SFX + music mix, ducking) | `pipeline.ts render()`, `media.ts` |
| Footage | Wikimedia Commons (search + subject family), Pexels video (subject + B-roll, key set), own library; rights/licence and subject-match gates | `sources.ts`, `pipeline.ts footage()` |
| YouTube | OAuth (refresh token in Keychain), resumable upload, `publishAt` scheduling, quota tracking, analytics sync | `youtube.ts`, `analytics.ts` |
| Secrets | macOS Keychain on the Mac; environment variables on a server | `secrets.ts` |
| Auth | Loopback-only by default; `LV_ADMIN_TOKEN` required to bind publicly; `WORKER_AUTH_TOKEN` for remote workers; CSRF guard | `index.ts` |
| Notifications | macOS native, email (Resend), queued delivery | `notify.ts` |
| Off-site storage | S3-compatible client (Backblaze B2 configured; backups **off**) | `objstore.ts` |
| Cloud | Docker image (Linux, FFmpeg, espeak), Oracle Always-Free cloud-init, Caddy, GitHub Actions batch runs + Mac⇄cloud handoff. **Nothing deployed.** | `deploy/`, `.github/workflows/cloud-run.yml`, `handoff.ts` |
| Tests | 18 files, 171 tests passing on 0.8.28 (unit, API black-box, worker process, real FFmpeg render) | `tests/` |
| Swift today | `scripts/textcards.swift` (53 lines, AppKit), `scripts/icon.swift`. **No iOS app, no Xcode project, no Swift package.** | repo |

## 2. Production state (live database, read-only)
- 544 render jobs: 540 done, 2 failed. 1,792 story documents (most archived).
- Measured stage times: see `RENDERING_BASELINE.md`.

## 3. Broken right now (blocks production)
1. **Narration models deleted 17 Nov 18:51**: `Application Support/…/kokoro` and `…/tts/orpheus` are empty (Kokoro model, Orpheus venv + 3B model, forced aligner ≈ 4–5 GB). Every new narration fails until restored. Same pattern as `node_modules` being deleted (restored 8 Nov) — something is cleaning these folders.
2. **App exits without a crash report** (seen 8 Nov and again after the 0.8.28 install); renders in flight are left as truncated MP4s (`38a8e23b/render-v2-shorts.mp4`: "moov atom not found").
3. **Same subject produced repeatedly as separate ideas**: "AURA DEER" failed the footage probe 11×, "SuperShe Island" 9× — discovery de-duplicates titles, not subjects.
4. Publish failed 6× with `fetch failed` (network) in 3 days.

## 4. Incomplete
- Cloud coordination: designed ($0 Oracle plan, Oct) but not deployed; the Mac is the only coordinator.
- Long-form visual quality depends on free footage availability (Commons/Pexels coverage is uneven).
- No device registry beyond the worker heartbeat table; no device capability model.

## 5. Conflicts between the new directive and the current system
| Directive | Current | Needs a decision |
|---|---|---|
| "Publishing must always require explicit user approval" | Owner set `approval: auto_on_pass` with live/public publishing; 0.8.27 added "auto-approve incl. warnings" at the owner's request | Which rule wins? |
| iPhone narrates "through existing API providers" | All narration engines are **local** (Kokoro, Orpheus/MLX); no TTS API provider is configured | How does the iPhone narrate? (see migration plan D2) |
| "A17 Pro" | The target iPhone has a newer chip than the spec states | — (spec correction) |
| "Preserve the existing emoji caption renderer" | No dedicated emoji renderer exists; `textcards.swift` uses Core Text, which draws emoji glyphs but was never tested for them | — (documented, not invented) |

## 6. Environment verified
Xcode, Swift and the iOS and macOS SDKs are installed; an iPhone is paired and available; an Apple Development identity is present (team type — free or paid — to confirm).
