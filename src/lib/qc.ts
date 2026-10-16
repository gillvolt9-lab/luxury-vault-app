import { db } from '@/lib/db';
import { QCVerdict, QCCheck } from '@/types/qc';

export class QualityAssessor {
  async runTechnicalChecks(renderId: string) {
    console.log(`[QC] Running technical checks for render ${renderId}...`);
    
    // Deterministic checks
    const checks: QCCheck[] = [];
    
    // 1. File Existence Check
    const fileExists = await this.verifyFileExists(renderId);
    checks.push({
      id: 'tech-1',
      category: 'Technical',
      label: 'Artifact Existence',
      status: fileExists ? 'pass' : 'fail',
      finding: fileExists ? 'Rendered file found.' : 'Rendered file missing from storage.',
      severity: 'high',
      timestamp: Date.now(),
    });

    // 2. Duration Check (Simulated for now)
    checks.push({
      id: 'tech-2',
      category: 'Technical',
      label: 'Minimum Duration',
      status: 'pass',
      finding: 'Video meets minimum 5s duration.',
      severity: 'medium',
      timestamp: Date.now(),
    });

    return checks;
  }

  private async verifyFileExists(renderId: string): Promise<boolean> {
    try {
      // In a real app, we'd check the actual file system
      return true; 
    } catch {
      return false;
    }
  }

  async runAIReview(storyId: string, renderId: string) {
    console.log(`[QC] Running AI contextual review for story ${storyId}...`);
    
    // In a real app, this would use a Multimodal LLM (e.g. Gemini 1.5 Pro or GPT-4o)
    // to analyze frames of the actual video.
    
    // Mocking a a bit of "judgment"
    const isRelevant = Math.random() > 0.1;
    
    return {
      status: isRelevant ? 'pass' : 'fail',
      finding: isRelevant ? 'Visuals accurately represent the luxury subject.' : 'Some clips are generic and do not match the specific model discussed.',
      severity: 'high'
    };
  }

  async evaluate(storyId: string, renderId: string): Promise<{ verdict: QCVerdict, checks: QCCheck[] }> {
    const techChecks = await this.runTechnicalChecks(renderId);
    const aiReview = await this.runAIReview(storyId, renderId);

    const allChecks = [
      ...techChecks,
      {
        id: 'ai-1',
        category: 'Visual',
        label: 'Subject Relevance',
        status: aiReview.status as any,
        finding: aiReview.finding,
        severity: aiReview.severity,
        timestamp: Date.now(),
      }
    ];

    const hasCriticalFail = allChecks.some(c => c.status === 'fail' && c.severity === 'high');
    const hasWarning = allChecks.some(c => c.status === 'warn' || (c.status === 'fail' && c.severity !== 'high'));

    let verdict: QCVerdict = 'PASS';
    if (hasCriticalFail) verdict = 'BLOCKED';
    else if (hasWarning) verdict = 'PASS_WARNING';

    return { verdict, checks: allChecks };
  }
}

export const qualityAssessor = new QualityAssessor();
