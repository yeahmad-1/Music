import AsyncStorage from '@react-native-async-storage/async-storage';

export interface WheelAdConfig {
  enabled: boolean;
  imageUrl: string;
  targetUrl: string;
  sponsorName: string;
  remoteConfigUrl?: string;
  updatedAt: number;
}

const AD_CONFIG_KEY = 'wheel_ad_config';
const OWNER_PIN_KEY = 'owner_admin_pin';
const DEFAULT_OWNER_PIN = '1994';

export const defaultAdConfig: WheelAdConfig = {
  enabled: false,
  imageUrl: '',
  targetUrl: '',
  sponsorName: 'Sponsored',
  remoteConfigUrl: '',
  updatedAt: Date.now(),
};

/**
 * Normalizes common hosted image links (Google Drive, Dropbox, GitHub, Imgur)
 * into direct raw image stream URLs so they load properly in <img> and <Image>.
 */
export function normalizeImageUrl(url: string): string {
  if (!url || typeof url !== 'string') return '';
  let clean = url.trim();
  if (!clean) return '';
  if (clean.startsWith('data:image/')) return clean;

  // Google Drive share links (convert viewer link to direct image CDN stream)
  const gDriveMatch = clean.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?.*id=)([a-zA-Z0-9_-]+)/);
  if (gDriveMatch && gDriveMatch[1]) {
    return `https://lh3.googleusercontent.com/d/${gDriveMatch[1]}`;
  }

  // Dropbox links (convert HTML preview to raw image)
  if (clean.includes('dropbox.com')) {
    clean = clean.replace('www.dropbox.com', 'dl.dropboxusercontent.com');
    clean = clean.replace(/[?&]dl=0/, '');
    if (!clean.includes('raw=1')) {
      clean += (clean.includes('?') ? '&' : '?') + 'raw=1';
    }
    return clean;
  }

  // GitHub blob viewer links
  const ghMatch = clean.match(/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)/);
  if (ghMatch) {
    return `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}/${ghMatch[4]}`;
  }

  // Imgur page links
  const imgurMatch = clean.match(/^https?:\/\/(?:i\.)?imgur\.com\/(?:gallery\/|a\/)?([a-zA-Z0-9]+)/);
  if (imgurMatch && imgurMatch[1] && !clean.match(/\.(png|jpe?g|gif|webp|svg)$/i)) {
    return `https://i.imgur.com/${imgurMatch[1]}.png`;
  }

  return clean;
}

/**
 * Normalizes click target URLs, guaranteeing https:// prefix so Linking.openURL succeeds
 */
export function normalizeTargetUrl(url: string): string {
  if (!url || typeof url !== 'string') return '';
  const clean = url.trim();
  if (!clean) return '';
  if (clean.startsWith('http://') || clean.startsWith('https://') || clean.startsWith('mailto:')) {
    return clean;
  }
  return `https://${clean}`;
}

/**
 * Service to manage owner-configured revolving wheel ads.
 * Supports local persistence, live reactivity (subscribe/notify),
 * remote sync URL for post-deployment updates, and PIN-protected owner authentication.
 */
class AdService {
  private cachedConfig: WheelAdConfig | null = null;
  private listeners: Array<(config: WheelAdConfig) => void> = [];

  subscribe(listener: (config: WheelAdConfig) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notify(config: WheelAdConfig): void {
    for (const listener of this.listeners) {
      try {
        listener(config);
      } catch (e) {
        console.error('Error in AdService listener:', e);
      }
    }
  }

  async getAdConfig(forceRefresh: boolean = false): Promise<WheelAdConfig> {
    try {
      if (this.cachedConfig && !forceRefresh) {
        return this.cachedConfig;
      }

      const stored = await AsyncStorage.getItem(AD_CONFIG_KEY);
      let config: WheelAdConfig = stored ? JSON.parse(stored) : { ...defaultAdConfig };

      // Ensure normalization on loaded values
      config = {
        ...defaultAdConfig,
        ...config,
        imageUrl: normalizeImageUrl(config.imageUrl || ''),
        targetUrl: normalizeTargetUrl(config.targetUrl || ''),
        sponsorName: config.sponsorName || 'Sponsored',
      };

      this.cachedConfig = config;
      return config;
    } catch (e) {
      console.error('Error in getAdConfig:', e);
      return { ...defaultAdConfig };
    }
  }

  async saveAdConfig(newConfig: WheelAdConfig): Promise<WheelAdConfig> {
    try {
      const normalized: WheelAdConfig = {
        ...newConfig,
        imageUrl: normalizeImageUrl(newConfig.imageUrl || ''),
        targetUrl: normalizeTargetUrl(newConfig.targetUrl || ''),
        sponsorName: (newConfig.sponsorName || '').trim() || 'Sponsored',
        remoteConfigUrl: (newConfig.remoteConfigUrl || '').trim(),
        updatedAt: Date.now(),
      };
      this.cachedConfig = normalized;
      await AsyncStorage.setItem(AD_CONFIG_KEY, JSON.stringify(normalized));
      this.notify(normalized);
      return normalized;
    } catch (e) {
      console.error('Error saving ad config:', e);
      return newConfig;
    }
  }

  /**
   * Explicitly fetches and applies remote configuration JSON from the specified URL or configured remoteConfigUrl.
   */
  async syncRemoteConfig(overrideUrl?: string): Promise<{ success: boolean; config?: WheelAdConfig; error?: string }> {
    try {
      const current = await this.getAdConfig();
      const targetUrl = (overrideUrl !== undefined ? overrideUrl : current.remoteConfigUrl || '').trim();

      if (!targetUrl || !targetUrl.startsWith('http')) {
        return { success: false, error: 'Please provide a valid HTTP/HTTPS remote configuration URL.' };
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      const response = await fetch(targetUrl, {
        signal: controller.signal,
        headers: { 'Cache-Control': 'no-cache, no-store' },
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        return { success: false, error: `Remote server responded with HTTP ${response.status} (${response.statusText})` };
      }

      const remoteData = await response.json();
      if (!remoteData || typeof remoteData !== 'object') {
        return { success: false, error: 'Remote URL did not return a valid JSON object.' };
      }

      const isEnabled = typeof remoteData.enabled === 'boolean'
        ? remoteData.enabled
        : (remoteData.enabled === 'true' || remoteData.enabled === 1 || current.enabled);

      const updated: WheelAdConfig = {
        enabled: isEnabled,
        imageUrl: remoteData.imageUrl ? normalizeImageUrl(remoteData.imageUrl) : current.imageUrl,
        targetUrl: remoteData.targetUrl ? normalizeTargetUrl(remoteData.targetUrl) : current.targetUrl,
        sponsorName: remoteData.sponsorName || current.sponsorName || 'Sponsored',
        remoteConfigUrl: targetUrl,
        updatedAt: remoteData.updatedAt || Date.now(),
      };

      const saved = await this.saveAdConfig(updated);
      return { success: true, config: saved };
    } catch (err: any) {
      const errorMsg = err?.name === 'AbortError' ? 'Connection timed out (6s)' : (err?.message || 'Network error');
      return { success: false, error: errorMsg };
    }
  }

  async verifyPin(inputPin: string): Promise<boolean> {
    try {
      const storedPin = await AsyncStorage.getItem(OWNER_PIN_KEY);
      const activePin = storedPin || DEFAULT_OWNER_PIN;
      return inputPin.trim() === activePin;
    } catch {
      return inputPin.trim() === DEFAULT_OWNER_PIN;
    }
  }

  async setCustomPin(newPin: string): Promise<void> {
    if (newPin && newPin.trim().length >= 4) {
      await AsyncStorage.setItem(OWNER_PIN_KEY, newPin.trim());
    }
  }
}

export const adService = new AdService();
