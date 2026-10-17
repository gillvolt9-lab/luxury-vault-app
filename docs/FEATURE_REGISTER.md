# Luxury Vault — Completion Register (after Phase 2)

## Status definitions (strictest one that is true is listed)
- **Verified** — ran for real on this Mac against live data/services in the end-to-end run (story `Ferrari 250 GTO`, Oct 17 2026) or the live crash/UI tests.
- **Tested** — covered by an automated test that passed (`npm test`, 34 tests; `npm run check`).
- **Integrated** — wired into the runner and UI and exercised manually, without a dedicated automated test.
- **Implemented** — code exists and type-checks, never exercised end to end.
- **Partial** — works with a stated limitation.
- **Planned** — not built.
- **Blocked** — code exists but needs something outside this machine (credentials, hosting, authorization).
- **Deployed** — nothing is deployed. No cloud service exists yet.

Evidence keys: **E2E** = real run (research → script → narration → Commons footage → render → vision QC → package → approval → dry-run publish, through the UI). **T-db / T-api / T-media / T-publish / T-sched** = test files in `tests/`. **CHK** = `src/server/text.check.ts`. **CRASH** = live SIGKILL during a render, then automatic recovery.

## Totals
| Status | Count |
|---|---|
| Verified | 54 |
| Tested (not part of a live run) | 8 |
| Integrated | 16 |
| Implemented | 1 |
| Partial | 12 |
| Planned | 1 |
| Blocked | 8 |
| Deployed | 0 |
| **Total** | **100** |

"Verified" items also have automated tests where a test is listed.

## Editorial intelligence — `src/server/text.ts`, `pipeline.ts:discover`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 1 | Topic scoring | Verified | 94 real ideas scored (Phase 1); CHK | — |
| 2 | Evergreen detection | Integrated | Score factor shown in Discover | Keyword heuristic only |
| 3 | Duplicate clustering | Verified | CHK; live discovery clustered duplicates | — |
| 4 | Diversity controls | Integrated | Category cap in scoring + UI | — |
| 5 | Story angles | Verified | E2E (research angle) | — |
| 6 | Idea inbox | Verified | E2E story created as an idea, then started | — |
| 7 | Content gaps | Integrated | Discover sidebar | — |
| 8 | Series | Partial | Series field only | No series view or planning |
| 9 | Freshness monitoring | Partial | Freshness scored at discovery | Not re-scored over time |
| 10 | Topic history | Integrated | Category mix panel | — |

## Research — `pipeline.ts:research`, `text.ts`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 11 | Claim extraction | Verified | E2E: 6 claims from Wikipedia + news | — |
| 12 | Evidence mapping | Verified | E2E: claim → source ids | — |
| 13 | Corroboration | Verified | E2E confidence per claim | Token-overlap method, not semantic |
| 14 | Contradiction detection | Partial | Model-flagged only | No deterministic cross-source comparison |
| 15 | Numerical checks | Verified | CHK (incl. spelled-out numbers); E2E caught "36" twice | — |
| 16 | Primary sources | Verified | E2E: encyclopedic sources marked primary | — |
| 17 | Confidence explanations | Verified | E2E explanation strings | — |
| 18 | Research snapshots | Integrated | Snapshot list in Research | — |
| 19 | Corrections | Integrated | Correct-claim flow + log | — |
| 20 | Review queue | Verified | E2E: 2 claims held below 60%; QC warns | — |

## Scriptwriting — `pipeline.ts:script`, `text.ts:analyzeScript`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 21 | Hook comparisons | Integrated | Script Studio hook tab | Performance comparison needs published data |
| 22 | Structure analysis | Verified | CHK; E2E analysis | — |
| 23 | Runtime estimation | Verified | E2E estimate vs real narration | — |
| 24 | Filler detection | Verified | CHK; E2E flagged "just" | — |
| 25 | Brand voice | Tested | CHK (banned phrases) | — |
| 26 | Version diff | Integrated | E2E produced v1–v4; diff UI | — |
| 27 | Storyboards | Partial | Text storyboard | No image frames |
| 28 | Ending review | Tested | CHK | — |
| 29 | Repetition detection | Verified | CHK; E2E QC check | — |
| 30 | Evidence review | Verified | E2E: self-correction removed the unverified figure | — |

## Footage and assets — `pipeline.ts:footage/matchSubject/materialize`, `sources.ts`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 31 | Entity-specific search | Verified | E2E: Commons search for "Ferrari 250 GTO" | Pexels and YouTube need keys |
| 32 | Model matching | Partial | Text match plus vision QC; replica text filter rejected 15 | Vision gave false "replica" positives; weighted as a warning |
| 33 | Timestamp selection | Partial | Per-clip start time (UI + render `-ss`) | Not exercised: no licensed video source configured |
| 34 | Relevance ranking | Verified | E2E; T-media | — |
| 35 | Coverage mapping | Verified | E2E coverage per scene | — |
| 36 | Missing-footage alerts | Verified | Phase 1 run (no footage → blocked); QC "Missing assets" | — |
| 37 | Rights ledger | Verified | E2E: CC BY-SA / PD recorded with author and URL | — |
| 38 | Duplicate detection | Verified | Content hash + origin-key de-duplication (fixed after E2E found a repeat) | — |
| 39 | Usage history | Integrated | Asset → stories | — |
| 40 | Source comparison | Verified | E2E: 48 candidates, 27 rejected with reasons; YouTube reference-only | — |

## Narration and captions — `pipeline.ts:voice`, `media.ts`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 41 | Pronunciation dictionary | Tested | CHK | — |
| 42 | Voice previews | Implemented | Endpoint + UI | — |
| 43 | Narration versioning | Verified | E2E v1–v4 | — |
| 44 | Script/audio alignment | Partial | Character-weighted proportional timing | No forced alignment |
| 45 | Caption timing | Verified | T-media; E2E QC caption timing | — |
| 46 | Loudness checks | Verified | T-media (±2.5 LU); E2E −15.1 LUFS | — |
| 47 | Music ducking | Partial | Sidechain filter code | Not exercised: no licensed music asset |
| 48 | Caption themes | Verified | Burned-in gold captions visible in E2E frames | — |
| 49 | Safe-area checks | Integrated | Setting + preview | Not measured from frames |
| 50 | Pacing review | Verified | E2E: 60.2s overrun found; re-voicing to fit added | — |

## Editing and rendering — `pipeline.ts:render`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 51 | Scene reordering | Integrated | Editor → render uses `sceneOrder` | — |
| 52 | Trimming | Integrated | Per-scene hold trims | — |
| 53 | Framing | Verified | E2E: Ken Burns pan on stills, crop to 9:16 | — |
| 54 | Overlays | Integrated | Title overlays via text cards | — |
| 55 | Transitions | Verified | T-media; E2E 0.45s crossfades | Single transition type |
| 56 | Timeline versioning | Verified | E2E renders v1–v5 kept | — |
| 57 | Render profiles | Verified | T-media; E2E 1080×1920 H.264/AAC | Landscape profile not exercised |
| 58 | Estimates | Integrated | Render Queue ETA from history | — |
| 59 | Safe retries | Verified | T-db; CRASH (job recovered, attempt 2) | — |
| 60 | Output integrity | Verified | T-media; E2E full decode clean | — |

## Quality control — `pipeline.ts:qc/visionReview`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 61 | Black-frame detection | Verified | T-media defect at 4–8s blocked, with timestamps | — |
| 62 | Frozen-frame detection | Tested | Runs in T-media and E2E | No frozen defect injected |
| 63 | Audio defect detection | Verified | T-media silence detected | — |
| 64 | Caption comparison | Verified | E2E 100% match | — |
| 65 | Subject correctness | Verified | E2E: subject coverage plus vision on real frames | Vision model is advisory (false positives seen) |
| 66 | Factual consistency | Verified | E2E blocked twice on unverified "36" | — |
| 67 | Repetition review | Verified | Phase 1 run | — |
| 68 | Brand checks | Tested | CHK | — |
| 69 | Evidence-backed reports | Verified | E2E evidence per check, frame timestamps | — |
| 70 | QC history | Integrated | QC page history | — |

## Publishing package — `pipeline.ts:pkg`, `runner.ts:publish`, `youtube.ts`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 71 | Title variants | Verified | T-media (Ollama); E2E | — |
| 72 | Descriptions | Verified | E2E: sources + CC credits | — |
| 73 | Hashtag relevance | Verified | E2E | — |
| 74 | Thumbnail variants | Verified | T-media: 3 × 1280px | — |
| 75 | Thumbnail legibility | Partial | Word/character rules | No contrast measurement |
| 76 | Metadata consistency | Verified | T-media; E2E: no failed checks | — |
| 77 | Timezone-safe scheduling | Verified | T-sched (DST both ways, Tokyo) | — |
| 78 | Conflict detection | Tested | Slot clash returns 409 | — |
| 79 | Upload reconciliation | Blocked | T-publish against a mock (resume, no duplicate) | Needs YouTube OAuth client and owner authorization |
| 80 | Failed-slot recovery | Integrated | Runner reassigns missed slots | No automated test |

## Analytics — `index.ts:/api/analytics`, `youtube.ts:analytics`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 81 | Video history | Blocked | Code reads Data API stats | Needs a connected channel |
| 82 | Topic comparisons | Blocked | — | Needs ≥3 synced videos |
| 83 | Hook comparisons | Blocked | — | Same |
| 84 | Retention | Blocked | Analytics API query coded | Needs `yt-analytics.readonly` grant |
| 85 | Thumbnail performance | Partial | Groups by chosen variant | Impressions and CTR not exposed by the API |
| 86 | Subscriber conversion | Blocked | Subscribers gained and lost coded | Needs channel |
| 87 | Evergreen performance | Blocked | — | Needs data |
| 88 | Experiments | Planned | — | No A/B testing |
| 89 | Anomaly detection | Tested | 2σ logic; unavailable shown as n/a | Needs data |
| 90 | Evidence-based recommendations | Blocked | Gated on ≥3 videos | Needs data |

## Operations — `db.ts`, `runner.ts`, `index.ts`, `deploy/`
| # | Capability | Status | Evidence | Blocker / note |
|---|---|---|---|---|
| 91 | Durable jobs | Verified | T-db (4-process race: 40/40, no double claim); CRASH | — |
| 92 | Worker health | Verified | Heartbeats, leases; T-api | — |
| 93 | Local/cloud assignment | Partial | Worker protocol + target routing; T-api | No remote executor client; no cloud |
| 94 | Offline recovery | Verified | CRASH; T-db lease reaping | — |
| 95 | Spending alerts | Tested | Budget guard in `llm.ts` | OpenAI path not exercised (no key) |
| 96 | Diagnostics | Verified | Native app smoke test | — |
| 97 | Backup and restore | Verified | T-db: restore applied by the next process; UI button | — |
| 98 | Provider diagnostics | Verified | Ollama outage detected and reported during E2E | — |
| 99 | Native notifications | Partial | `osascript` notifications | Not visually confirmed (no screen access) |
| 100 | Exportable audit history | Verified | CSV/JSON export; redaction (T-db) | — |

## Cloud independence — not achieved
- A coordinator image exists (`deploy/Dockerfile`, `deploy/fly.toml`). It runs the same service with SQLite on a persistent volume, espeak-ng narration and soft subtitles. Publishing it publicly requires `LV_ADMIN_TOKEN`; this is enforced and tested.
- This Mac has no Docker, Fly.io or cloud CLI, and no hosting account was provided. The image was **not built and not deployed**. Nothing has been checked with the Mac switched off.
- Remote workers use the worker protocol (`/api/worker/claim|progress|complete|fail`), which is tested. A worker client that executes media stages remotely and uploads the files is **not built**.
