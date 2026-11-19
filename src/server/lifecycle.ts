// One lifecycle for every screen (Calendar, Dashboard, Published, story pages). Derived from the story
// record, its jobs and the runner state — never stored separately, so screens cannot disagree.
import { Doc, Job } from './db';

export const LIFECYCLE = {
  idea: { label: 'Idea', tone: 'muted' },
  draft: { label: 'Draft', tone: 'muted' },
  production_queued: { label: 'Production queued', tone: 'info' },
  producing: { label: 'Producing', tone: 'info' },
  retryable: { label: 'Failed — will retry', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
  qc_failed: { label: 'Quality check failed', tone: 'bad' },
  awaiting_review: { label: 'Awaiting review', tone: 'warn' },
  ready_to_schedule: { label: 'Ready to schedule', tone: 'gold' },
  scheduled: { label: 'Scheduled', tone: 'gold' },
  paused: { label: 'Scheduled — runner paused', tone: 'silver' },
  publishing: { label: 'Publishing', tone: 'info' },
  processing: { label: 'Processing on YouTube', tone: 'info' },
  processing_stuck: { label: 'Stuck processing on YouTube', tone: 'bad' },
  dry_run: { label: 'Dry run (not uploaded)', tone: 'silver' },
  uploaded: { label: 'Uploaded (not public)', tone: 'ok' },
  published: { label: 'Published', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
} as const;
export type Lifecycle = keyof typeof LIFECYCLE;

/** `jobs` are this story's jobs, newest first. Published requires YouTube's confirmation (public + video id). */
export function lifecycle(s: Doc, jobs: Job[], runnerState: string): Lifecycle {
  const live = jobs.find(j => j.status === 'running' || j.status === 'queued');
  const pub = s.publication;
  // Uploaded is not processed: until YouTube confirms, the video is neither published nor a finished upload.
  if (pub?.videoId && pub.processing === 'processing') return 'processing';
  if (pub?.videoId && ['stuck', 'failed', 'rejected', 'deleted'].includes(pub.processing)) return pub.processing === 'stuck' ? 'processing_stuck' : 'failed';
  if (pub?.videoId && pub.status === 'published_public') return 'published';
  if (pub?.videoId) return 'uploaded';
  if (pub?.status === 'dry_run' || s.status === 'dry_run') return 'dry_run';
  if (live?.kind === 'publish') return 'publishing';
  if (s.status === 'archived') return 'cancelled';
  if (s.status === 'idea') return 'idea';
  if (s.status === 'blocked') return s.qc?.[0]?.verdict === 'BLOCKED' && s.blockedStage !== 'publish' ? 'qc_failed' : 'failed';
  if (s.status === 'awaiting_approval') return 'awaiting_review';
  if (s.status === 'approved' || s.status === 'scheduled') return !s.slot ? 'ready_to_schedule' : runnerState === 'running' ? 'scheduled' : 'paused';
  if (s.status === 'in_production') {
    // A requeued job (attempts > 0 with an error) is waiting for its bounded retry; a 'failed' job has exhausted them.
    if (live) return live.status === 'running' ? 'producing' : live.attempts > 0 && live.error ? 'retryable' : 'production_queued';
    if (jobs[0]?.status === 'failed') return 'failed';
    return s.scripts?.length ? 'producing' : 'draft';
  }
  return 'draft';
}
