export interface PublicationPackage {
  id: string;
  storyId: string;
  renderId: string;
  titles: {
    candidate: string;
    explanation: string;
  }[];
  selectedTitle: string;
  description: string;
  hashtags: string[];
  thumbnailUrl: string;
  scheduledAt?: Date;
  status: 'draft' | 'scheduled' | 'published' | 'failed';
}
