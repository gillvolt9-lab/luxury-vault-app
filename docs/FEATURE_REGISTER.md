# Luxury Vault — Feature Register (Phase 1)

Status key:
- **Verified** — ran end-to-end on this Mac against real data/services during Phase 1.
- **Implemented** — code complete and wired to the UI; not yet exercised end-to-end with real credentials/data.
- **Partial** — works with a stated limitation.
- **Planned** — not built; UI says so where relevant.
- **Blocked** — needs something outside the codebase (credentials, deployment).

"Tested" means covered by `npm run check` (pure-logic self-check). Nothing is "Deployed": there is no cloud deployment yet.

## Editorial intelligence (Discover)
| Capability | Status | Notes |
|---|---|---|
| Topic scoring | Verified, tested | Freshness, evergreen, luxury relevance, diversity; per-factor breakdown in UI |
| Evergreen detection | Verified | Keyword heuristic (`text.ts:evergreenScore`) |
| Duplicate clustering | Verified, tested | Jaccard ≥ 0.45 on titles; cluster size + related sources shown |
| Diversity controls | Verified | Max category share in Runner → Content goals |
| Story angles | Verified | Generated during research; editable on manual ideas |
| Idea inbox | Verified | Pin / reject / produce; manual ideas |
| Content gaps | Verified | Goal topics with no production in 30 days |
| Series | Partial | Series field on manual ideas; no series view yet |
| Freshness monitoring | Partial | Freshness scored at discovery; not re-scored over time |
| Topic history | Verified | Category mix of last 20 produced stories |

## Research
| Capability | Status | Notes |
|---|---|---|
| Claim extraction | Verified | Local LLM over Wikipedia + article + news headlines |
| Evidence mapping | Verified | Each claim → supporting source ids |
| Corroboration | Verified | Token-coverage match against every source text |
| Contradiction detection | Partial | Relies on model flagging disagreement |
| Numerical checks | Verified, tested | Numbers must appear in source text |
| Primary sources | Verified | Encyclopedic sources flagged primary |
| Confidence explanations | Verified | Per-claim explanation string |
| Research snapshots | Verified | Snapshot history per re-research |
| Corrections | Implemented | Correct-claim flow with log |
| Review queue | Verified | Claims < 60% confidence held for review; gate before scripting |

## Scriptwriting
| Capability | Status | Notes |
|---|---|---|
| Hook comparisons | Verified | Current + AI alternates with metrics; one-click swap |
| Structure analysis | Verified, tested | Sections, hook length, ending prompt |
| Runtime estimation | Verified, tested | 160 wpm estimate; real duration after narration |
| Filler detection | Verified, tested | |
| Brand voice | Verified | Banned phrases in Settings; enforced in prompt + QC |
| Version diff | Implemented | Sentence-level LCS diff, restore any version |
| Storyboards | Partial | Text storyboard from section visuals (no image frames) |
| Ending review | Verified | |
| Repetition detection | Verified, tested | Repeated trigram detection |
| Evidence review | Verified | Unsupported numbers flagged; fails QC |

## Footage and assets
| Capability | Status | Notes |
|---|---|---|
| Entity-specific search | Verified | Per-section footage queries from the script |
| Model matching | Partial | Text relevance only; no visual model matching |
| Timestamp selection | Planned | Clips used from start; trims adjust duration |
| Relevance ranking | Verified | |
| Coverage mapping | Verified | Coverage map per scene |
| Missing-footage alerts | Verified | Warning + QC subject-correctness check |
| Rights ledger | Verified | License, attribution, source URL, usage per asset |
| Duplicate detection | Implemented | SHA-256 content hash on import |
| Usage history | Verified | Asset → stories |
| Source comparison | Verified | Candidates per source; YouTube results reference-only |

## Narration and captions
| Capability | Status | Notes |
|---|---|---|
| Pronunciation dictionary | Implemented | Applied before synthesis |
| Voice previews | Implemented | |
| Narration versioning | Verified | Takes kept per script version |
| Script/audio alignment | Partial | Character-weighted proportional alignment (no forced alignment) |
| Caption timing | Verified | Cue table + SRT export |
| Loudness checks | Verified | EBU R128 measured; loudnorm to target |
| Music ducking | Implemented | Sidechain compression when a music asset is chosen |
| Caption themes | Verified | Gold / white / rose; burned in via Swift text renderer |
| Safe-area checks | Implemented | Bottom safe-area setting + preview |
| Pacing review | Verified | WPM, peak, LRA, shortest cue |

## Editing and rendering
| Capability | Status | Notes |
|---|---|---|
| Scene reordering | Implemented | |
| Trimming | Implemented | Hold-time trims per scene |
| Framing | Verified | Scale/crop to profile; Ken Burns pan on stills |
| Overlays | Implemented | Title overlays in display serif |
| Transitions | Partial | Hard cuts + global fade in/out only |
| Timeline versioning | Verified | Every render kept with its script/narration versions |
| Render profiles | Verified | Shorts 1080×1920, Landscape 1920×1080 |
| Estimates | Verified | ETA from historical stage durations |
| Safe retries | Verified | Idempotent enqueue, backoff, stale-worker requeue |
| Output integrity | Verified | Stream/duration/resolution probe after encode |

## Quality control
| Capability | Status | Notes |
|---|---|---|
| Black-frame detection | Verified | ffmpeg blackdetect |
| Frozen-frame detection | Verified | ffmpeg freezedetect |
| Audio defect detection | Verified | Silence gaps, clipping, loudness |
| Caption comparison | Verified | Caption text vs script |
| Subject correctness | Partial | Share of scenes with sourced subject footage (not visual recognition) |
| Factual consistency | Verified | Script figures vs verified claims |
| Repetition review | Verified | |
| Brand checks | Verified | |
| Evidence-backed reports | Verified | Each check stores its evidence |
| QC history | Verified | |

## Publishing package
| Capability | Status | Notes |
|---|---|---|
| Title variants | Implemented | 5 AI titles + scoring |
| Descriptions | Implemented | Sources + footage credits appended |
| Hashtag relevance | Implemented | Irrelevant tags excluded |
| Thumbnail variants | Implemented | 3 frames + text overlay |
| Thumbnail legibility | Implemented | Word/char rules |
| Metadata consistency | Implemented | |
| Timezone-safe scheduling | Verified, tested | DST-safe wall-clock slots |
| Conflict detection | Implemented | One story per slot (409) |
| Upload reconciliation | Blocked | Code complete; needs YouTube OAuth client |
| Failed-slot recovery | Implemented | Missed slot → next free slot + alert |

## Analytics
| Capability | Status | Notes |
|---|---|---|
| Video history | Blocked | Needs connected YouTube channel |
| Topic comparisons | Blocked | Needs ≥3 synced videos |
| Hook comparisons | Blocked | Same |
| Retention | Blocked | YouTube Analytics API scope |
| Thumbnail performance | Blocked | Same |
| Subscriber conversion | Blocked | Same |
| Evergreen performance | Blocked | Same |
| Experiments | Planned | No A/B title/thumbnail tests yet |
| Anomaly detection | Implemented | 2σ on views once data exists |
| Evidence-based recommendations | Implemented | Only emitted with supporting data |

## Operations
| Capability | Status | Notes |
|---|---|---|
| Durable jobs | Verified | SQLite (WAL), unique live job per story+stage |
| Worker health | Verified | Heartbeat, load, memory |
| Local/cloud assignment | Partial | Media stages pinned local; remote workers not deployed |
| Offline recovery | Implemented | Stale running jobs requeued after 5 min |
| Spending alerts | Implemented | Monthly/per-video budget blocks paid LLM calls |
| Diagnostics | Verified | Workers → Diagnostics |
| Backup and restore | Partial | One-click backup; restore is manual (documented) |
| Provider diagnostics | Verified | |
| Native notifications | Implemented | `osascript display notification` |
| Exportable audit history | Verified | CSV / JSON |
