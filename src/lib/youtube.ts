export class YouTubeDiscovery {
  private apiKey: string;

  constructor() {
    this.apiKey = process.env.YOUTUBE_API_KEY || '';
  }

  async searchFootage(query: string) {
    console.log(`[YouTube] Searching for: ${query}`);
    
    if (!this.apiKey) {
      console.warn('YouTube API key missing, using mock discovery...');
      return this.getMockFootage(query);
    }

    try {
      const res = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(query)}&type=video&maxResults=5&key=${this.apiKey}`);
      const data = await res.json();
      
      return data.items.map((item: any) => ({
        id: item.id.videoId,
        title: item.snippet.title,
        thumbnail: item.snippet.thumbnails.high.url,
        url: `https://www.youtube.com/watch?v=${item.id.videoId}`,
        source: 'YouTube',
        relevance: 0.9 // Simplified
      }));
    } catch (e) {
      console.error('YouTube API Error:', e);
      return this.getMockFootage(query);
    }
  }

  private getMockFootage(query: string) {
    return [
      {
        id: 'mock-1',
        title: `Actual footage of ${query}`,
        thumbnail: 'https://images.unsplash.com/photo-1523170335258-f5ed11844a49?w=400',
        url: 'https://youtube.com/watch?v=mock',
        source: 'YouTube',
        relevance: 0.85
      }
    ];
  }
}

export const youtube = new YouTubeDiscovery();
