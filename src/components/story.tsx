'use client';
import React from 'react';
import Link from 'next/link';
import { Check, Loader2, X, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { api, useApi, STAGE_LABEL } from '@/lib/api';
import { ActionButton, Empty, Notice } from './ui';

export const STAGES = ['research', 'script', 'voice', 'footage', 'render', 'qc', 'package', 'publish'];
const OUT: Record<string, string> = { research: 'research', script: 'scripts', voice: 'narrations', footage: 'footage', render: 'renders', qc: 'qc', package: 'package', publish: 'publication' };
export const stageDone = (s: any, st: string) => { const v = s?.[OUT[st]]; return Array.isArray(v) ? v.length > 0 : !!v; };
export const currentScript = (s: any) => s?.scripts?.find((x: any) => x.version === s.scriptVersion) || s?.scripts?.[s.scripts.length - 1];

export function useStory(id: string | null) { return useApi<any>(id ? `/api/stories/${id}` : null, 4000); }

export function liveJob(s: any, stage: string) { return s?.jobs?.find((j: any) => j.kind === stage); }

/** Compact 8-stage tracker reflecting real job state. */
export const stagesOf = (story: any) => STAGES.map(stage => ({ stage, done: stageDone(story, stage), job: liveJob(story, stage) }));

export function StageBar({ story, stages, compact }: { story?: any; stages?: { stage: string; done: boolean; job?: any }[]; compact?: boolean }) {
  const list = stages || stagesOf(story);
  return (
    <div className="flex items-center gap-1" aria-label="Pipeline stages">
      {list.map(({ stage: st, done, job: j }, i) => {
        const state = done ? 'done' : j?.status === 'running' ? 'running' : j?.status === 'queued' ? 'queued' : j?.status === 'failed' ? 'failed' : 'todo';
        return (
          <React.Fragment key={st}>
            {i > 0 && <div className={cn('h-px flex-1 min-w-2', done ? 'bg-gold/50' : 'bg-line-2')} />}
            <div className="flex flex-col items-center gap-1" title={`${STAGE_LABEL[st]}: ${state}${j?.error ? ` — ${j.error}` : ''}`}>
              <div className={cn('w-5.5 h-5.5 rounded-full grid place-items-center border text-[10px]',
                state === 'done' && 'bg-gold/15 border-gold/50 text-gold', state === 'running' && 'border-info text-info', state === 'queued' && 'border-line-2 text-ink-3', state === 'failed' && 'border-bad bg-bad/10 text-bad', state === 'todo' && 'border-line-2 text-ink-3')}>
                {state === 'done' ? <Check className="w-3 h-3" /> : state === 'running' ? <Loader2 className="w-3 h-3 animate-spin" /> : state === 'failed' ? <X className="w-3 h-3" /> : state === 'queued' ? <Clock className="w-2.5 h-2.5" /> : i + 1}
              </div>
              {!compact && <span className={cn('text-[10px]', state === 'done' ? 'text-ink-2' : 'text-ink-3')}>{STAGE_LABEL[st]}</span>}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

/** Shows live job state for a stage and lets the user (re)run it. */
export function StageControl({ story, stage, label, reload, requires }: { story: any; stage: string; label?: string; reload: () => void; requires?: string }) {
  const j = liveJob(story, stage);
  const live = j && (j.status === 'running' || j.status === 'queued');
  return (
    <div className="space-y-2">
      {live && <Notice tone="info">{STAGE_LABEL[stage]} {j.status}{j.status === 'running' ? ` — ${j.detail || ''} ${j.progress}%` : j.not_before ? ` (retry after backoff: ${j.error})` : ''}</Notice>}
      {!live && j?.status === 'failed' && <Notice tone="bad">Last {STAGE_LABEL[stage].toLowerCase()} run failed after {j.attempts} attempt(s): {j.error}</Notice>}
      {!live && (requires ? <Notice tone="warn">{requires}</Notice> :
        <ActionButton size="sm" variant={stageDone(story, stage) ? 'secondary' : 'primary'} disabled={!!story.publication?.videoId}
          action={() => api(`/api/stories/${story.id}/action`, { body: { action: 'rerun', stage } })} success={`${STAGE_LABEL[stage]} queued`} onDone={reload}>
          {label || (stageDone(story, stage) ? `Re-run ${STAGE_LABEL[stage].toLowerCase()}` : `Run ${STAGE_LABEL[stage].toLowerCase()}`)}
        </ActionButton>)}
    </div>
  );
}

export function NoStory({ what }: { what: string }) {
  return <div className="card flex-1"><Empty title={`Select a story to ${what}`}>Pick a story on the left. New stories come from <Link className="text-gold" href="/discover">Discover</Link>.</Empty></div>;
}
