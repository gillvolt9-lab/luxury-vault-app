import { db } from '@/lib/db';
import { isEmergencyStopActive } from '@/lib/db/automation';
import { scheduler } from '@/lib/scheduler';
import { qualityAssessor } from '@/lib/qc';

export type PipelineStage = 'discovery' | 'research' | 'scripting' | 'footage_sourcing' | 'producing' | 'qc' | 'ready' | 'published';

export class AutonomousCoordinator {
  async tick() {
    if (await isEmergencyStopActive()) {
      console.log('[Coordinator] Emergency Stop Active. Skipping tick.');
      return;
    }

    console.log('[Coordinator] Tick: Checking for autonomous tasks...');
    
    // 1. Handle publications first (The Delivery)
    await scheduler.checkAndPublish();

    // 2. Handle production (The Factory)
    const stories = await db.getStories();
    const pendingStories = stories.filter((s: any) => s.status !== 'published' && s.status !== 'failed' && s.id !== 'SYSTEM_CONFIG');

    for (const story of pendingStories) {
      await this.processStory(story);
    }
  }

  private async processStory(story: any) {
    console.log(`[Coordinator] Processing ${story.title} (Status: ${story.status})`);

    switch (story.status) {
      case 'discovery':
        await this.transition(story, 'research');
        break;
      case 'research':
        await this.transition(story, 'scripting');
        break;
      case 'scripting':
        await this.transition(story, 'footage_sourcing');
        break;
      case 'footage_sourcing':
        await this.transition(story, 'producing');
        break;
      case 'producing':
        const jobs = await db.getJobs();
        const renderJob = jobs.find((j: any) => j.storyId === story.id && j.stage === 'rendering');
        if (renderJob && renderJob.status === 'completed') {
          await this.transition(story, 'qc');
        }
        break;
      case 'qc':
        const qcResult = await qualityAssessor.evaluate(story.id, story.renderId || 'render-123');
        if (qcResult.verdict === 'PASS' || qcResult.verdict === 'PASS_WARNING') {
          await this.transition(story, 'ready');
        } else {
          console.log(`[Coordinator] Story ${story.id} blocked by QC (${qcResult.verdict}). Sending back to scripting.`);
          await this.transition(story, 'scripting');
        }
        break;
      case 'ready':
        // The scheduler now handles the transition to 'published'
        break;
    }
  }

  private async transition(story: any, nextStatus: PipelineStage) {
    console.log(`[Coordinator] Transitioning ${story.title}: ${story.status} -> ${nextStatus}`);
    await db.saveStory({ ...story, status: nextStatus });
  }
}

export const coordinator = new AutonomousCoordinator();
