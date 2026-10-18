# Luxury Vault — 30-day cloud trial runbook

The cloud (GitHub Actions, free private-repo minutes) works the vault every 3 hours while it owns it. Publishing stays
**dry run / Private**; every video needs its own approval; only free AI (Groq free plan) is reachable from the cloud.

**Current trial:** launched 2026-10-18T20:13:42Z (branch `phase1-native-ui`; app 0.8.5 since 2026-10-18T23:2xZ), `LV_TRIAL_END=2026-11-17T20:13:37Z`.
Scheduled runs: cron `17 */3 * * *` UTC (GitHub may delay or skip scheduled runs under load). **As of 23:25Z on launch day
no scheduled run had fired** (the 21:17Z slot was skipped). If none appears in Actions by the next day, a manual run
(Run workflow → target production) does the same work and respects the deadline.

## Switches (GitHub → Settings → Secrets and variables → Actions → Variables)
| Variable | Meaning |
|---|---|
| `LV_SCHEDULE` = `on` | scheduled runs work the vault (anything else: scheduled runs skip) |
| `LV_TRIAL_END` = `YYYY-MM-DDTHH:MM:SSZ` | no production run (scheduled or manual) starts after this UTC time |
| workflow `cloud-run` enabled/disabled | GitHub → Actions → cloud-run → ⋯ → Disable workflow stops everything |

## Check status
GitHub → Actions → cloud-run: each run logs `Lane`, `Trial active until …`, `Vault owner`, `B2 media download: N file(s), B bytes`.

## Review and approve (daily email, after 17:00 New York)
The digest lists each video with signed 7-day links and an approval code `id@renderVersion`. To approve: GitHub →
Actions → cloud-run → Run workflow → target **production**, approve: the codes you accept (space-separated). Each code
approves exactly that video version; a changed video needs a new code. Approval never publishes while dry run is on.
After `LV_TRIAL_END` manual production runs are refused too, so approvals after the trial are done on the Mac after take-back.

## Stop early / end of trial (safe order)
1. Disable the workflow (GitHub → Actions → cloud-run → Disable workflow) — or set `LV_SCHEDULE` to `off`.
2. Wait until no cloud run is in progress (take-back refuses while one is).
3. With the Luxury Vault app **closed**: `node ~/Applications-Backup/lv-tools/stop.cjs` (takes the vault back:
   verified download, media pulled without overwriting, previous database kept as a pre-restore backup), then
   `node ~/Applications-Backup/lv-tools/stop2.cjs` (applies the restore and switches Autonomous Mode off **before** the app
   opens, so the Mac doesn't start producing). Both need `LV_DATA_DIR="$HOME/Library/Application Support/com.luxuryvault.app.main"`.
4. Open the app; review/approve on the Mac as usual.

## Cold cache / Backblaze download cap
Cloud runs download from B2 only the media of stories still in production/approved (plus their library footage and
sound effects), skip files restored from GitHub's cache, and refuse — before downloading anything — when a run's plan
exceeds `LV_B2_RUN_BUDGET_MB` (default 300). Logs show `B2 fetch plan: …` and `B2 media download: N file(s), B bytes`.
Uploads never delete. When the B2 daily cap is reached, runs skip with "vault ownership unreadable" until 00:00 GMT.
At take-back, media comes home at most `LV_PULL_BUDGET_MB` (default 600) per call; finish later with
`LV_DATA_DIR=… node ~/Applications-Backup/lv-tools/pull.cjs` (skips files already on the Mac).

## Rollback
Pre-launch database copy: `~/Applications-Backup/vault-snapshots/pre-launch-*.db` (restore via Diagnostics & backup →
Restore). Off-site copies: bucket `backups/` (newest 14). App versions: `~/Applications-Backup/Luxury Vault 0.8.*.app`.

## Known limits
- Groq free plan only (≈4 requests / 6.5K tokens per video measured); Gemini is blocked until confirmed free.
- AI frame check (vision QC) is skipped in the cloud (no free vision provider confirmed); QC still requires all other checks.
- GitHub Free: 2,000 Actions minutes/month (measured ~2 min idle run, ~5 min per produced video).
- Backblaze daily download allowance: UNVERIFIED exact size (blocked at 100% on 2026-10-18 after ~1 GB of setup traffic).
- One stale GitHub run record (39157154400, old code, never started) cannot be cancelled or deleted by the API.
