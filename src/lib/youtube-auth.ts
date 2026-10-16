export interface YouTubeAuth {
  accessToken: string;
  refreshToken: string;
  expiry: number;
}

export class YouTubeAuthManager {
  private static AUTH_KEY = 'lv_yt_auth';

  static async getAuth(): Promise<YouTubeAuth | null> {
    // In a real app, this would be in a database. 
    // For V1, we use a local config file or env var for the dev owner.
    if (process.env.YOUTUBE_ACCESS_TOKEN) {
      return {
        accessToken: process.env.YOUTUBE_ACCESS_TOKEN,
        refreshToken: process.env.YOUTUBE_REFRESH_TOKEN || '',
        expiry: Date.now() + 3600000,
      };
    }
    return null;
  }

  static async refreshAccessToken(refreshToken: string): Promise<string> {
    console.log('[Auth] Refreshing YouTube access token...');
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.YOUTUBE_CLIENT_ID || '',
        client_secret: process.env.YOUTUBE_CLIENT_SECRET || '',
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });

    if (!response.ok) throw new Error('Failed to refresh token');
    const data = await response.json();
    return data.access_token;
  }
}

export const authManager = new YouTubeAuthManager();
