/**
 * Service to resolve audio stream URLs and titles from YouTube links,
 * discover backend API endpoints, and build image/audio proxy URLs.
 */

export interface YoutubeAudioResult {
  title: string;
  streamUrl: string;
  directUrl?: string;
  videoId: string;
}

const EXPO_DEV_PORTS = new Set(['8081', '19000', '19001', '19006']);
const PRODUCTION_BACKEND_URL = 'https://music-hlq1.onrender.com';

export class YoutubeService {
  /**
   * Extract video ID from various YouTube link formats:
   * - https://www.youtube.com/watch?v=...
   * - https://youtu.be/...
   * - https://www.youtube.com/shorts/...
   * - https://music.youtube.com/watch?v=...
   */
  static extractVideoId(url: string): string | null {
    if (!url) return null;
    const cleanUrl = url.trim();

    const shortMatch = cleanUrl.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
    if (shortMatch && shortMatch[1]) return shortMatch[1];

    const watchMatch = cleanUrl.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
    if (watchMatch && watchMatch[1]) return watchMatch[1];

    const shortsMatch = cleanUrl.match(/shorts\/([a-zA-Z0-9_-]{11})/);
    if (shortsMatch && shortsMatch[1]) return shortsMatch[1];

    const embedMatch = cleanUrl.match(/embed\/([a-zA-Z0-9_-]{11})/);
    if (embedMatch && embedMatch[1]) return embedMatch[1];

    const directMatch = cleanUrl.match(/^([a-zA-Z0-9_-]{11})$/);
    if (directMatch && directMatch[1]) return directMatch[1];

    const idParam = cleanUrl.match(/[?&]id=([a-zA-Z0-9_-]{11})/);
    if (idParam && idParam[1]) return idParam[1];

    return null;
  }

  /**
   * Determine available backend API endpoints with multi-tier fallback.
   * Works on localhost dev (8081/19006 -> 3000), node server on any custom port,
   * Render / self-hosted HTTPS domains, and mobile native apps.
   */
  static getApiBaseUrls(): string[] {
    const urls: string[] = [];
    if (typeof window !== 'undefined' && window.location) {
      const port = window.location.port || '';
      const hostname = window.location.hostname;
      const origin = window.location.origin;

      // When running under Expo dev server ports, forward API traffic to Express/Node backend on :3000
      if (port && EXPO_DEV_PORTS.has(port)) {
        urls.push('http://localhost:3000');
        if (hostname && hostname !== 'localhost' && hostname !== '127.0.0.1') {
          urls.push(`http://${hostname}:3000`);
        }
      } else if (origin && origin.startsWith('http')) {
        // Running directly on Node server (any port) or hosted domain (Render / custom)
        urls.push(origin.replace(/\/$/, ''));
      }

      // Always keep production cloud backend as fallback
      urls.push(PRODUCTION_BACKEND_URL);
    } else {
      // Native iOS / Android
      urls.push(PRODUCTION_BACKEND_URL);
      urls.push('http://localhost:3000');
    }

    return Array.from(new Set(urls.filter(Boolean)));
  }

  static getPrimaryApiBase(): string {
    const bases = this.getApiBaseUrls();
    return bases[0] || PRODUCTION_BACKEND_URL;
  }

  /**
   * Generate a backend proxy URL for external image links (bypasses CORS/hotlinking & extracts og:image).
   */
  static getImageProxyUrl(rawUrl: string): string {
    const primary = this.getPrimaryApiBase();
    return `${primary}/api/proxy-image?url=${encodeURIComponent(rawUrl)}`;
  }

  /**
   * Generate an absolute proxy URL for a YouTube video track.
   */
  static getProxyUrl(videoId: string): string {
    const primary = this.getPrimaryApiBase();
    return `${primary}/api/proxy-audio?id=${videoId}`;
  }

  /**
   * Return candidate proxy URLs across all backend endpoints for failover.
   */
  static getCandidateProxyUrls(videoId: string): string[] {
    const bases = this.getApiBaseUrls();
    return bases.map(base => `${base}/api/proxy-audio?id=${videoId}`);
  }

  /**
   * Resolve audio stream URL and video title.
   */
  static async resolveAudio(url: string): Promise<YoutubeAudioResult> {
    const videoId = this.extractVideoId(url);
    if (!videoId) {
      throw new Error('Invalid YouTube URL or ID. Please paste a valid YouTube track link.');
    }

    const fullUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const baseCandidates = this.getApiBaseUrls();

    let lastError: any = null;

    for (const base of baseCandidates) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 20000);
        const res = await fetch(`${base}/api/youtube?url=${encodeURIComponent(fullUrl)}`, {
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        const data = await res.json().catch(() => null);
        if (res.ok && data && data.success && data.streamUrl) {
          const streamUrl = data.streamUrl.startsWith('/') ? `${base}${data.streamUrl}` : data.streamUrl;
          return {
            title: data.title || `YouTube Audio - ${videoId}`,
            streamUrl,
            directUrl: streamUrl,
            videoId: data.videoId || videoId,
          };
        } else if (data && data.error) {
          lastError = new Error(data.error);
        }
      } catch (err: any) {
        lastError = err;
      }
    }

    throw new Error(
      lastError?.message ||
      'Could not extract audio from this YouTube video. Please make sure the backend server is reachable.'
    );
  }
}
