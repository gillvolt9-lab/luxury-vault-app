# Luxury Vault

Desktop studio for an automated luxury YouTube channel: discovery → research & fact-check → script → narration → footage → render → QC → publishing package → scheduled upload.

## Architecture
- **UI**: Next.js 16 static export (`src/app`, 16 workspaces + Settings + Story detail).
- **Local service**: Express + Node's built-in SQLite (`src/server`), bound to `127.0.0.1`. Runs the scheduler (Automated Channel Runner), an in-process worker, and serves the UI and media.
- **Native app**: Tauri 2 (`src-tauri`). Starts the bundled Node runtime + service on a free loopback port, opens the window on it, stops it on quit. Data: `~/Library/Application Support/com.luxuryvault.app.main`; log: `~/Library/Logs/com.luxuryvault.app.main/service.log`.
- **Media**: FFmpeg (render, QC), macOS `say` (narration), a small Swift renderer for burned-in captions and thumbnail text (this FFmpeg build has no drawtext/libass).
- **AI**: local Ollama by default (`qwen3.5:9b`), optional OpenAI with budget enforcement.
- **Secrets**: macOS Keychain (`com.luxuryvault.app`), never the database or UI.

## Commands
```bash
npm run app:build        # full macOS .app → src-tauri/target/release/bundle/macos/
npm run build:all        # UI export + service bundle + native assets
npm run dev:service      # service on :3199 (pair with `npm run dev` for the UI on :3000)
npm run check            # logic self-checks (scoring, captions, script analysis, DST slot math)
npm run typecheck
```
Requirements to build: Node 22.5+, Rust, Xcode command-line tools (Swift), FFmpeg (Homebrew) at runtime.

## Runner semantics
- **Running**: fills upcoming slots from the idea inbox when a slot's preparation window opens. Advances stories one stage at a time. Publishes approved videos up to 6 h before their slot.
- **Paused**: no automatic selection, advancement or publishing. Stories you start manually still move stage to stage.
- **Stopped**: same as paused, and every queued job is cancelled.
- **Failures** are classified. Transient errors (network, 5xx, rate limits) retry with exponential backoff up to the attempt limit. Auth, permanent, rights and quality failures never retry; the story is blocked with the reason.
- **Expected behaviour in common failure cases**
  - Missed slot: the story moves to the next free slot and an alert is raised.
  - Provider offline: the job retries with backoff, then blocks the story.
  - Footage not licensable: the candidate is rejected; the scene is flagged and QC reports missing assets.
  - Render failure: retried; output integrity is checked after every encode.
  - Expired channel credentials: no retries, publishing is blocked, and the app shows a "Reconnect" action.
- **Quality gate**: approval requires a passing QC report for the current render. The gate is checked again at publish time and is never bypassed to meet a schedule.
- **Restart**: jobs held when the app shut down are requeued on the next launch. Job leases expire after 5 minutes without a heartbeat.

## Publishing lifecycle
Draft → Ready for review → Approved / Scheduled locally → Upload queued → Upload in progress → Uploaded privately / Uploaded unlisted / Scheduled on YouTube → Publicly published (set only when YouTube itself reports `public`). Failure and Dry run are the other end states.

**Dry run is the default.** In a dry run, the app validates exactly what it would upload and records it, and the story is marked `dry_run`. Nothing is sent to YouTube.

To go live:
1. In Google Cloud, create an OAuth client of type **Desktop app** and enable the YouTube Data API v3 and the YouTube Analytics API.
2. In the app, open Cloud & Local Workers → Integrations, paste the client ID and secret (stored in the Keychain), then click Connect channel.
3. Go to Settings → Publishing and choose an upload privacy. Start with **Private**.
4. Click "Authorize live uploads…" and type the confirmation phrase.

Uploads are resumable and idempotent: if a response is lost, the saved upload session is checked before anything is sent again.

## Testing
```bash
npm test          # 34 tests: queue atomicity (multi-process), leases, retries, restore, worker auth,
                  # runner pause/stop, DST scheduling, real FFmpeg render, QC pass + deliberate defect,
                  # dry-run publish, YouTube client vs a local mock (scheduled upload, lost-response resume, revoked token)
npm run check     # pure-logic self-checks
```
The media tests need FFmpeg and macOS `say`. The metadata test uses local Ollama and is skipped if Ollama isn't running.

## Cloud coordinator (prepared, not deployed)
`deploy/Dockerfile` and `deploy/fly.toml` package the service as a single-writer coordinator:
- SQLite on a persistent volume
- espeak-ng narration
- soft subtitles
- OpenAI for text stages (Ollama is not available there)

Set these platform secrets. Never commit them.
- `LV_ADMIN_TOKEN` (24+ characters; required for any public bind)
- `WORKER_AUTH_TOKEN`
- `OPENAI_API_KEY`
- `YOUTUBE_CLIENT_ID`
- `YOUTUBE_CLIENT_SECRET`
- `YOUTUBE_REFRESH_TOKEN`
- optional `PEXELS_API_KEY`

Remaining manual steps:
1. Install Docker and the Fly CLI (or another host).
2. `fly launch --no-deploy -c deploy/fly.toml`
3. `fly volumes create vault_data --size 3`
4. Set the secrets above.
5. `fly deploy -c deploy/fly.toml`
6. With the Mac app quit, confirm that `/api/health` and the runner keep working.

## Known limits
| Area | Status |
|---|---|
| YouTube upload, sync, analytics | Code complete and tested against a local mock. **Never run against a real channel**: needs your OAuth client and authorization. |
| Cloud independence | Not achieved. The image is prepared but not built or deployed; the scheduler stops when the Mac app is closed. |
| Remote media worker | The protocol is tested; no remote executor client yet. |
| Pexels stock video / music ducking / clip timestamps | Code present. Not exercised: no Pexels key and no licensed music. |
| Vision QC | Real frame review with `qwen3.5:9b`, about 10 s per frame when the model is warm. Gave a false "replica" verdict on a museum photo, so a single-frame AI verdict only warns. |
| Code signing / notarization | Not done; the app is unsigned. |

See [docs/FEATURE_REGISTER.md](docs/FEATURE_REGISTER.md) for all 100 capabilities with evidence.
