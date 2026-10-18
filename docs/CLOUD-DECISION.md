# Luxury Vault — $0 Cloud Plan (for owner approval)

Prepared 17 Oct 2026 for release 0.8.0. **Nothing has been created, deployed or paid for.** Every number below was read
from the provider's official page today; free tiers change, so they are re-checked at sign-up.

## Recommendation
Run the existing container stack on **Oracle Cloud "Always Free" Arm (Ampere A1)** with free cloud AI, free storage,
free email and a free hostname. Expected cost: **$0/month**, within the limits below.

| Need | Free service (verified) | Free limit | What happens at the limit |
|---|---|---|---|
| Server (web + scheduler + worker, Kokoro, FFmpeg, SQLite) | Oracle Always Free Arm A1 | 1,500 OCPU-hours and 9,000 GB-hours per month (= 2 cores + 12 GB running 24/7), "usable as 1 VM or 2 VMs" | Always Free resources are not billed; nothing beyond them is created |
| Text AI (research, scripts, metadata) | Google Gemini free tier; Groq free plan as fallback | Gemini: free, rate-limited; Groq: e.g. gpt-oss-120b 30 req/min, 1,000 req/day, 200K tokens/day | Router puts the provider in cooldown and waits; it never switches to a paid provider unless you allow it |
| Vision QC (frames show the subject?) | Gemini free tier (image input) | Same as above | QC check reported as skipped, never faked |
| Storage (off-site backups, finished videos) | Cloudflare R2 | 10 GB-month, 1M writes, 10M reads free; no egress fees | App warns at 8 GB; 30-day retention keeps usage down |
| Email alerts (cloud path, Mac not needed) | Resend Free | 3,000 emails/month, 100/day | Alerts still recorded in the app |
| HTTPS hostname | DuckDNS + Caddy (Let's Encrypt) | Free | — |
| YouTube Data / Analytics API | Google quota | 10,000 units/day; uploads have their own bucket | App tracks quota |

**Free tier ≠ trial:** Oracle also gives a $300, 30-day *trial credit* — the plan does **not** depend on it and you
should **not** upgrade to Pay As You Go. NVIDIA NIM gives developer *credits* (not a permanent free tier). Gemini's
free tier may use prompts to improve Google products (use only for content you are happy to share that way).

## Honest limits and risks
- **Capacity:** Oracle states Always Free is "subject to capacity limits" — an Arm VM may be unavailable in some regions at sign-up; retrying later or another home region is the usual fix.
- **Card at sign-up:** Oracle asks for a card for identity verification; Always Free usage is not charged.
- **Idle reclamation:** Oracle may reclaim Always Free compute it considers idle — keep the scheduler running (it is not idle) and check the instance after the first week.
- **Throughput:** about 2 cores. Kokoro + render per Short is estimated at ~5–10 min on this CPU (**not yet measured on the real VM**) → a few videos/day is realistic, not unlimited.
- **Free AI rate limits** cap daily volume (Groq 200K tokens/day ≈ 8 videos); quality differs from local qwen3.5 — compare outputs in the first week.
- **No Ollama on the server** (12 GB is not enough for comfortable local LLM + rendering); the Mac can still help in Hybrid mode when it is on.

## What runs where after deployment
Everything in the production workflow runs on the server: scheduler, queue, discovery, research, script, Kokoro am_adam
narration, footage + license checks, render (Linux caption renderer), thumbnails, QC incl. Gemini vision, approval
policy, scheduling, YouTube upload (only if you authorize live uploads), analytics sync, email alerts, backups to R2,
health watch. Your Mac becomes optional (open the app or the HTTPS dashboard to review/approve).

## Steps (after you approve) — about 45 minutes, all free
1. **Oracle Cloud:** sign up (Always Free), create an *Ampere A1* instance: Ubuntu 24.04, 2 OCPU / 12 GB, paste `deploy/oracle/cloud-init.yaml` as the initialization script, add your SSH key. In the subnet's security list allow TCP 80 and 443.
2. **DuckDNS:** create a subdomain (e.g. `luxuryvault.duckdns.org`) pointing at the instance's public IP.
3. **Keys:** Gemini key (aistudio.google.com/apikey), Groq key (console.groq.com/keys), Cloudflare R2 bucket + bucket-scoped key, Resend key. Put them with fresh random admin/worker tokens into `deploy/.env` (template: `deploy/.env.example`).
4. **YouTube:** in your existing Google OAuth client add `https://<your-duckdns-name>/api/youtube/callback` as a redirect URI (same scopes — nothing else changes).
5. **Deploy:** `deploy/push.sh ubuntu@<server-ip>` (sends committed source + the secrets file only).
6. Open `https://<your-duckdns-name>` (admin token), reconnect YouTube, run **Test** on Gemini/Groq, **Test storage**, then **Start acceptance run** and turn your Mac off. The run must reach **PASS MAC OFF** before calling the cloud verified.
7. (Optional, with your go-ahead) copy your 94 stories: Diagnostics → backup on the Mac → upload → restore on the server.

## Safety that stays on
Publishing stays dry run / Private / max 3 per day until you separately authorize it; the runner stays paused until you
turn on Autonomous Mode; paid fallbacks are off; kill switches (workers, paid AI) work from the dashboard.

## Rollback / deletion
Terminate the instance and delete the bucket — nothing else exists. The Mac app keeps working in Local mode with its own data.
