export type StoryStatus = 'discovery' | 'research' | 'scripting' | 'footage_sourcing' | 'producing' | 'qc' | 'ready' | 'published' | 'failed';
export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'blocked';

export interface Story {
  id: string;
  title: string;
  description: string;
  status: StoryStatus;
  createdAt: Date;
  updatedAt: Date;
  metadata: Record<string, any>;
}

export interface ProductionJob {
  id: string;
  storyId: string;
  stage: string;
  status: JobStatus;
  progress: number; // 0-100
  error?: string;
  startedAt?: Date;
  completedAt?: Date;
}

export interface Asset {
  id: string;
  storyId: string;
  type: 'script' | 'audio' | 'video' | 'image' | 'metadata';
  path: string;
  url?: string;
  status: 'pending' | 'verified' | 'rejected';
  metadata: Record<string, any>;
}
