# Luxury Vault — $0 cloud plan (19 Nov 2026)

Direction set by the owner: **cloud, not iPhone; maximum spend $0.** Nothing below has been created or connected.
Every limit was read from the provider's official page on 19 Nov 2026 (links at the end).

## Recommended architecture (all $0)

| Role | Service | Free limit (verified) | Limits / risks |
|---|---|---|---|
| Control plane + workers (API, scheduler, queue, research, script, Kokoro narration, footage, FFmpeg render, QC, YouTube upload) | **Oracle Cloud Always Free, Ampere A1** — the existing `deploy/` Docker stack | 1,500 OCPU-h + 9,000 GB-h / month = **2 Arm cores, 12 GB RAM**; 200 GB block storage; 10 TB egress | **Card required** at sign-up (identity check, not charged). Oracle **reclaims instances idle for 7 days** (<20 % CPU, network and memory) — a producing vault is not idle. Capacity may be unavailable in some regions. |
| Assets + backups | **Cloudflare R2** (S3 API — already supported by `objstore.ts`) or Backblaze B2 (already configured, backups off) | R2: 10 GB-month, 1 M writes, 10 M reads, **no egress fees** | 10 GB fills fast: keep finals + recent work only (retention exists). |
| Scheduled overflow | GitHub Actions (`cloud-run.yml`, already built) | ~2,000 Linux minutes/month on private repos ($12 credit at $0.006/min — my calculation); free on public repos | Not a server: batch runs only. |
| Text AI | Existing keys: Gemini free, Groq free, OpenRouter `:free` models, NVIDIA trial credits | Rate-limited per provider (cooldowns + free-only guard already enforced) | NVIDIA gives credits, not a permanent tier. |
| Database | SQLite on the Oracle VM's block volume + nightly backup to R2 | — | A managed Postgres is not needed at this scale. |

## What the cloud can and cannot do at $0 — honestly
- **Rendering on 2 Arm cores** is CPU-only. Measured on the M4 a Short renders in ~3 min; on 2 Arm cores expect several times longer (**not yet measured on the VM**). Five Shorts a day fits; long-form renders (~7 min on the M4) will take tens of minutes each.
- **Long-form narration:** Orpheus runs on Apple's MLX and **cannot run on Linux**. In the cloud, long-form would use Kokoro (works on CPU) unless the Mac is online as an optional worker. This is a quality trade-off for you to accept or not.
- **No free GPU** suitable for an always-on worker exists; free notebooks (Colab/Kaggle) prohibit server use. GPU work is not planned.
- **Caption renderer:** the Mac uses `textcards.swift` (AppKit); Linux uses `scripts/textcards.py`. The Mac fonts (Didot, Avenir Next) are not on Linux — free fonts must be bundled (e.g. Playfair Display, Montserrat, both OFL).
- **Local AI (Ollama) and the QC vision check** need a vision-capable free API (Gemini free tier) in the cloud.

## Steps that need you (cannot be done for you)
1. Create an Oracle Cloud Always Free account (card for verification) and the A1 instance (`deploy/oracle/cloud-init.yaml`).
2. Create a Cloudflare account + R2 bucket, or switch backups on for the existing B2 bucket.
3. Approve moving the vault: the existing handoff (`handoff.ts`) copies the database and state to the cloud and makes the Mac a client.

## Acceptance tests (from the directive) — run after deployment
Submit a long-form job → shut the Mac → cloud keeps processing → final in object storage → YouTube upload from the cloud with processing verified (0.8.29 logic) → scheduler and agents keep running → reachable from another device → restarting a worker loses nothing (leases + requeue already tested locally).

Sources: [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) · [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
