#!/usr/bin/env python3
"""Cloud runs: download from B2 only the media this run can use, within a byte budget.

Needed = shared library media (everything outside media/stories/) + the folders of stories still in production or
approved (a dry-run publish reads the render). Files already present with the same size (restored from the GitHub
cache) are skipped. If the plan exceeds the budget nothing is downloaded and the run stops before any work, so a cold
cache can never exhaust the B2 daily allowance or half-populate the media folder.
Usage: b2_fetch.py <s3://bucket[/prefix]> <data_dir> <endpoint> <budget_mb>
"""
import json, os, sqlite3, subprocess, sys

bucket_uri, data, endpoint, budget_mb = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
bucket, _, prefix = bucket_uri[len('s3://'):].partition('/')
base = (prefix + '/' if prefix else '') + 'media/'
media_dir = os.path.join(data, 'media')

db = sqlite3.connect(os.path.join(data, 'vault.db'))
active = {r[0] for r in db.execute("SELECT id FROM docs WHERE kind='story' AND status IN ('in_production','approved','scheduled')")}
# Library files (downloaded stock footage) are shared: fetch only those used by an active story.
lib = set()
for (raw,) in db.execute("SELECT data FROM docs WHERE kind='asset'"):
    a = json.loads(raw)
    if a.get('file') and set(a.get('usage') or []) & active:
        lib.add(a['file'].split('/media/', 1)[-1].lstrip('/'))

out = subprocess.run(['aws', 's3api', 'list-objects-v2', '--endpoint-url', endpoint, '--bucket', bucket, '--prefix', base,
                      '--query', 'Contents[].[Key,Size]', '--output', 'json'], check=True, capture_output=True, text=True).stdout
objects = json.loads(out or 'null') or []

def needed(rel):
    parts = rel.split('/')
    if parts[0] == 'stories':
        return len(parts) > 2 and parts[1] in active
    if parts[0] == 'library' and len(parts) > 1 and parts[1] != 'sfx':
        return rel in lib  # unused stock footage is re-fetched from its origin if a story ever needs it again
    return True  # sound effects and anything else small and shared

plan, skipped_cached, not_needed = [], 0, 0
for key, size in objects:
    rel = key[len(base):]
    if not rel or rel.endswith('/'):
        continue
    if not needed(rel):
        not_needed += 1
        continue
    local = os.path.join(media_dir, rel)
    if os.path.exists(local) and os.path.getsize(local) == size:
        skipped_cached += 1
        continue
    plan.append((key, rel, size))

total = sum(s for _, _, s in plan)
print(f"B2 fetch plan: {len(plan)} file(s), {total} bytes needed; {skipped_cached} already cached; "
      f"{not_needed} not needed by this run; active stories {len(active)}; budget {budget_mb:.0f} MB")
if total > budget_mb * 1e6:
    print(f"::error::B2 download of {total / 1e6:.0f} MB exceeds this run's {budget_mb:.0f} MB budget — refusing before any "
          "download (vault untouched). Likely a cold GitHub cache; see docs/CLOUD-TRIAL.md → 'Cold cache'.")
    sys.exit(3)

done = 0
for key, rel, size in plan:
    local = os.path.join(media_dir, rel)
    os.makedirs(os.path.dirname(local), exist_ok=True)
    subprocess.run(['aws', 's3', 'cp', '--endpoint-url', endpoint, '--only-show-errors', f's3://{bucket}/{key}', local], check=True)
    if os.path.getsize(local) != size:
        sys.exit(f"Incomplete download of {rel}")
    done += size
print(f"B2 media download: {len(plan)} file(s), {done} bytes")
