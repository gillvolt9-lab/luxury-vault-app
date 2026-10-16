export type RenderStatus = 'queued' | 'rendering' | 'completed' | 'failed';

export interface RenderProfile {
  id: string;
  name: string;
  resolution: '1080p' | '4K' | 'Vertical';
  bitrate: string;
  format: 'mp4' | 'mov';
}

export interface RenderJob {
  id: string;
  storyId: string;
  status: RenderStatus;
  progress: number;
  startTime?: Date;
  endTime?: Date;
  outputUrl?: string;
  error?: string;
  profileId: string;
}
