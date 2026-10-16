export interface FootageCandidate {
  id: string;
  storyId: string;
  sceneIndex: number;
  query: string;
  url: string;
  thumbnailUrl: string;
  source: 'YouTube' | 'Stock' | 'Owned' | 'PublicDomain';
  duration: number;
  relevanceScore: number;
  status: 'candidate' | 'approved' | 'rejected';
  rightsCleared: boolean;
  attribution: string;
}
