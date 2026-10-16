export type QCVerdict = 'PASS' | 'PASS_WARNING' | 'NEEDS_REVISION' | 'BLOCKED';

export interface QCCheck {
  id: string;
  category: 'Visual' | 'Audio' | 'Narrative' | 'Technical';
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'pending';
  finding: string;
  severity: 'low' | 'medium' | 'high';
  timestamp: number;
}

export interface QCReport {
  id: string;
  storyId: string;
  renderId: string;
  verdict: QCVerdict;
  score: number; // 0-100
  checks: QCCheck[];
  summary: string;
  reviewer: 'AI' | 'Human';
}
