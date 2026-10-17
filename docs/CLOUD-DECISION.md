# Luxury Vault — Cloud Deployment Decision (for owner approval)

Prepared 17 Oct 2026 for release 0.7.0. **Nothing described here has been provisioned or paid for.**
Prices below were read from the providers' official pricing pages on 17 Oct 2026; they can change.

## 1. Recommendation in one paragraph
Run Luxury Vault on **one small always-on Linux server** (DigitalOcean Basic Droplet, 4 vCPU / 8 GiB,
**$48/month**, US region) using the prepared container image (`deploy/`), with **Cloudflare R2** for off-site backups
and finished videos (free up to 10 GB), **Google Gemini 2.5 Flash** for research/scripts/metadata on the server
(about **$0.02 per video**, free tier available), and Caddy for automatic HTTPS. Expected total: **≈ $50/month
at 3 videos/day**. Your Mac stays fully usable (Local mode) and can optionally help the server (Hybrid mode).

## 2. Workload dependency matrix (from the actual code)

| Component | Today | On the server | Notes / replacement |
|---|---|---|---|
| API + web UI (Express + static Next export) | Mac process | ✅ runs as `web` role | Behind HTTPS + admin token (tested: lockout, CSRF) |
| Database (SQLite, WAL) | `~/Library/Application Support/...` | ✅ on a persistent volume | Shared by web/scheduler/worker on one host; off-site backups to R2 |
| Durable job queue + leases | SQLite | ✅ same | Crash recovery tested (worker SIGKILL mid-render → re-queued, no duplicate) |
| Scheduler (slots, missed-slot policy, analytics sync, retention, backups) | Mac loop | ✅ `scheduler` role | Separate process |
| Workers (research → QC) | Mac | ✅ `worker` role (`cloud-worker-1`) | Kill switch + daily render cap |
| Ollama (qwen3.5:9b) | Mac | ❌ not on this server | **Replaced by Gemini 2.5 Flash** (external, paid/free tier) — or Hybrid: the Mac does AI text jobs when it is on |
| Vision QC (qwen3.5:9b vision) | Mac | ⚠️ skipped on server | The check is reported as *skipped*, never faked; other QC gates still block bad videos |
| Kokoro am_adam TTS | Mac venv | ✅ bundled (CPU) | Same model and voice; slower on CPU (estimate 1–2 min/video, **not yet measured on the server**) |
| FFmpeg render | Mac | ✅ bundled | Estimate 3–6 min/video on 4 shared vCPUs (**not yet measured**) |
| Caption/thumbnail text renderer | macOS Swift | ✅ Linux Pillow renderer | Same layout/geometry; OFL fonts (Playfair Display, Montserrat) replace Didot/Avenir |
| Footage / music / license checks | Mac | ✅ same APIs | Commons, Pexels |
| YouTube upload + analytics | Mac (Keychain token) | ✅ | Needs the server's redirect URI added to your existing OAuth client and a one-time re-authorization **with the same scopes** |
| Email alerts (Resend) | Mac | ✅ | Needs a Resend key |
| Mac notifications | Mac | Mac only | Alerts raised while the Mac is off are queued and shown at next launch |
| Credentials | macOS Keychain | Server env file (root-only, not in Git, not in the image) | Use per-service, least-privilege keys |

## 3. Options compared (verified prices, 17 Oct 2026)

| Option | Monthly fixed | Fit | Verdict |
|---|---|---|---|
| **DigitalOcean Basic 4 vCPU / 8 GiB** | **$48** (2 vCPU/4 GiB: $24; CPU-Optimized 4 vCPU/8 GiB: $84) | Always-on, simple, 5 TB transfer included, flat monthly price | **Recommended** |
| Fly.io Machines | performance-2x 4 GB: **$66** always-on (+$6/GB RAM; volume $0.15/GB) | Good, but costlier for an always-on scheduler; SQLite ties you to one machine | Alternative |
| Hetzner Cloud | Could not verify — prices did not load and every listed product showed "currently unavailable" today | Historically cheapest | Re-check when ordering |
| Serverless (Lambda / Cloud Run jobs) | Pay-per-use | 15-minute/ephemeral limits, no durable local disk for SQLite, 1–2 GB image cold starts | **Rejected** for rendering |

Object storage: **Cloudflare R2** — $0.015/GB-month, free 10 GB/month, 1 M writes and 10 M reads free, **no egress fees**.
AI: **Gemini 2.5 Flash** — $0.30 / 1M input tokens, $2.50 / 1M output tokens; a free tier exists (free-tier prompts may be used by Google to improve products — use the paid tier if that matters).

## 4. Cost estimates (per month)

| Usage | Server | Storage (R2) | AI (Gemini) | Other | **Total** |
|---|---|---|---|---|---|
| Low — 1 video/day | $24 (2 vCPU/4 GiB; benchmark first) | $0 (≤10 GB) | ≈$0.60 (or $0 free tier) | domain ≈$1 | **≈ $26** |
| Moderate — 3 videos/day | $48 | $0 (30-day retention keeps it ≤10 GB) | ≈$2 | ≈$1 | **≈ $51** |
| Higher — 5+ videos/day, faster renders | $84 (CPU-Optimized) | ≈$0.30 | ≈$3–5 | ≈$1 | **≈ $90** |

Assumptions: ~25k AI tokens per video; ~30 MB of deliverables per video; YouTube API, Pexels and Commons are free.
**Costs that continue while paused:** the server's monthly price and stored data. Workers paused ≠ server off.
**Hard limits:** DigitalOcean bills a fixed monthly price per droplet; R2 and Gemini have **no hard spending cap** —
the app enforces its own AI budget, daily render cap and two kill switches (pause workers, block paid AI).

## 5. Security & backup
- Single-user, private deployment: every route requires the admin token (constant-time check, 10-failure lockout,
  same-host CSRF check); only `/api/health`, `/api/ready`, the token-authenticated worker protocol and the one-time
  OAuth callback are open. HTTPS via Caddy with HSTS; firewall: only ports 80/443 (+ SSH by key).
- Secrets live only in the server's `deploy/.env` (mode 600, never committed, never baked into the image).
- R2 bucket private (anonymous read is checked by the storage test); a bucket-scoped API token; downloads via 1-hour presigned links.
- Backups: database snapshot to R2 every 6 h (keep 14), deliverables archived per render version; restore = fetch + restore-on-restart (tested).

## 6. Deployment plan (after your approval)
1. You create accounts (DigitalOcean, Cloudflare R2, Google AI Studio key; optional Resend, a domain).
2. Create a $48 droplet (Ubuntu, Docker), firewall 80/443/SSH, point a domain at it.
3. Copy `deploy/` + source, fill `deploy/.env`, `docker compose up -d --build` (build includes Kokoro + fonts).
4. Verify `/api/ready`; on the server set Settings → AI providers → Gemini (enable + Test) as the default; then from the Mac: Cloud & Local Workers → Test coordinator, Test storage.
5. Add `https://<domain>/api/youtube/callback` to your existing Google OAuth client; reconnect YouTube on the server (same scopes).
6. **Data:** upload a backup of the Mac database (94 stories) and restore it on the server — only with your go-ahead.
7. Keep publishing in **dry run / Private / 3 per day**, runner **paused**; run one dry-run production end-to-end on the server.

## 7. Rollback / deletion
Destroying the droplet and the R2 bucket stops all charges; the Mac app keeps working in Local mode with its own
data (never modified by deployment). Off-site backups can be downloaded first. Lock-in is low: Docker image,
S3-compatible storage, SQLite file — any VPS or S3 provider works.

## 8. What I need from you to proceed
- **Approval** of the provider and the ≈ $50/month budget (or choose Low/Higher).
- Accounts + keys: DigitalOcean, Cloudflare R2 (bucket + bucket-scoped token), Gemini API key, a domain (or DuckDNS), optional Resend.
- Permission to copy your database to the server and to re-authorize YouTube there (same scopes).
