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
- **Running**: fills upcoming slots from the idea inbox when each slot's preparation window opens, advances stories one stage at a time, uploads approved videos up to 6 h before the slot (YouTube holds them private until `publishAt`).
- **Paused**: no autonomous selection, advancement or publishing. Stories you start manually still chain stage-to-stage.
- **Stopped**: as paused, plus all queued jobs are cancelled and manual chaining stops.
- Hard gates: a failed QC check blocks a story; approval is manual unless "auto-approve clean passes" is chosen.

## Not available yet (honest status)
| Integration | Status |
|---|---|
| YouTube upload, reconciliation, stats, analytics | Code complete; needs a Google OAuth **Desktop** client (Workers → Integrations). Not verified with a real channel. |
| Pexels stock footage | Needs free API key (Settings). Without it, footage comes from Wikimedia Commons (licensed stills) and your Asset Library. |
| YouTube reference search | Optional key; results are reference-only and never rendered. |
| Cloud coordinator / remote workers | Not deployed. The scheduler runs inside the Mac app and pauses when it is closed (Phase 2). |
| Code signing / notarization | Not done; the app is unsigned (right-click → Open on first launch on other Macs). |
| Restore from backup | Manual: quit, replace `vault.db` with a backup, relaunch. |

See [docs/FEATURE_REGISTER.md](docs/FEATURE_REGISTER.md) for all 100 capabilities.
