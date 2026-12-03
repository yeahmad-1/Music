import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { YoutubeService } from './YoutubeService';

export type AdImageFit = 'cover' | 'contain';

export interface WheelAdConfig {
  enabled: boolean;
  imageUrl: string;
  targetUrl: string;
  sponsorName: string;
  remoteConfigUrl?: string;
  imageFit?: AdImageFit;
  spinEnabled?: boolean;
  updatedAt: number;
}

const AD_CONFIG_KEY = 'wheel_ad_config';
const OWNER_PIN_KEY = 'owner_admin_pin';
const OWNER_SESSION_KEY = 'owner_session_unlocked';
const DEFAULT_OWNER_PIN = '1994';

export const defaultAdConfig: WheelAdConfig = {
  enabled: false,
  imageUrl: '',
  targetUrl: '',
  sponsorName: 'Sponsored',
  remoteConfigUrl: '',
  imageFit: 'cover',
  spinEnabled: true,
  updatedAt: 0,
};

/**
 * Normalizes common hosted image links (Google Drive, Dropbox, GitHub, Imgur, OneDrive)
 * into direct raw image stream URLs when appropriate.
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
  const imgurMatch = clean.match(/^https?:\/\/(?:i\.)?imgur\.com\/(?:gallery\/|a\/)?([a-zA-Z0-9]+)$/);
  if (imgurMatch && imgurMatch[1]) {
    return `https://i.imgur.com/${imgurMatch[1]}.png`;
  }

  return clean;
}

/**
 * Normalizes click target URLs, guaranteeing https:// prefix so Linking.openURL succeeds.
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
 * Normalizes an arbitrary partial config into a complete WheelAdConfig.
 */
export function normalizeAdConfig(raw?: Partial<WheelAdConfig> | null): WheelAdConfig {
  const cfg = raw || {};
  return {
    enabled: Boolean(cfg.enabled),
    imageUrl: normalizeImageUrl(cfg.imageUrl || ''),
    targetUrl: normalizeTargetUrl(cfg.targetUrl || ''),
    sponsorName: (cfg.sponsorName || '').trim() || 'Sponsored',
    remoteConfigUrl: (cfg.remoteConfigUrl || '').trim(),
    imageFit: cfg.imageFit === 'contain' ? 'contain' : 'cover',
    spinEnabled: cfg.spinEnabled !== false,
    updatedAt: typeof cfg.updatedAt === 'number' && isFinite(cfg.updatedAt) ? cfg.updatedAt : 0,
  };
}

/**
 * Compresses & resizes uploaded image files on Web (<=720px, target <150KB)
 * so they fit cleanly in AsyncStorage/localStorage and universal /api/settings sync.
 * Animated GIFs <=1.2MB and small SVGs are preserved as-is.
 */
export async function processUploadedAdImageOnWeb(blob: Blob): Promise<string> {
  const readAsDataUrl = (inputBlob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('Failed to read image data'));
        }
      };
      reader.onerror = () => reject(new Error('Failed to read image file'));
      reader.readAsDataURL(inputBlob);
    });

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return readAsDataUrl(blob);
  }

  const mime = (blob.type || '').toLowerCase();
  if (mime === 'image/gif' && blob.size <= 1_200_000) {
    return readAsDataUrl(blob);
  }
  if (mime === 'image/svg+xml' && blob.size <= 300_000) {
    return readAsDataUrl(blob);
  }
  // If already a tiny webp/png/jpg (< 120KB), keep sharp or still normalize orientation via canvas
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new window.Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unsupported or corrupted image file. Please try JPG, PNG, or WebP.'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || img.width || 512;
    const natH = img.naturalHeight || img.height || 512;

    const encodeAtSize = (maxSide: number, targetMime: string, quality: number): string => {
      const scale = Math.min(1, maxSide / Math.max(natW, natH));
      const w = Math.max(1, Math.round(natW * scale));
      const h = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      if (targetMime === 'image/jpeg') {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL(targetMime, quality);
    };

    const mightHaveAlpha = mime.includes('png') || mime.includes('webp') || mime.includes('gif') || !mime;
    if (mightHaveAlpha) {
      // Try WebP first (supports alpha transparency + super compact)
      let out = encodeAtSize(720, 'image/webp', 0.86);
      if (out.startsWith('data:image/webp')) {
        if (out.length > 220_000) {
          out = encodeAtSize(540, 'image/webp', 0.78);
        }
        return out;
      }
      // Browser without WebP canvas encoder (e.g. older Safari -> falls back to PNG)
      out = encodeAtSize(540, 'image/png', 0.9);
      if (out.length > 280_000) {
        out = encodeAtSize(380, 'image/png', 0.85);
      }
      return out || readAsDataUrl(blob);
    }

    // Standard photo (JPEG/BMP/HEIC/AVIF)
    let out = encodeAtSize(720, 'image/jpeg', 0.84);
    if (out.length > 220_000) {
      out = encodeAtSize(600, 'image/jpeg', 0.72);
    }
    if (out.length > 260_000) {
      out = encodeAtSize(480, 'image/jpeg', 0.65);
    }
    return out || readAsDataUrl(blob);
  } catch (err) {
    if (blob.size <= 1_200_000) {
      return readAsDataUrl(blob);
    }
    throw err;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Service to manage owner-configured revolving wheel ads.
 * Supports:
 * - Local persistence with quota safety
 * - Universal cross-device backend persistence (/api/settings)
 * - Live reactive subscribers (Settings -> Player without restart)
 * - Optional remote JSON manifest sync
 * - Session-sticky PIN unlock
 */
class AdService {
  private cachedConfig: WheelAdConfig | null = null;
  private listeners: Array<(config: WheelAdConfig) => void> = [];
  private hasSyncedWithServer: boolean = false;
  private serverSyncPromise: Promise<WheelAdConfig | null> | null = null;
  private sessionUnlocked: boolean = false;

  constructor() {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.sessionStorage) {
      try {
        this.sessionUnlocked = window.sessionStorage.getItem(OWNER_SESSION_KEY) === 'true';
      } catch (_) {}
    }
  }

  isSessionUnlocked(): boolean {
    return this.sessionUnlocked;
  }

  setSessionUnlocked(unlocked: boolean): void {
    this.sessionUnlocked = unlocked;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.sessionStorage) {
      try {
        if (unlocked) {
          window.sessionStorage.setItem(OWNER_SESSION_KEY, 'true');
        } else {
          window.sessionStorage.removeItem(OWNER_SESSION_KEY);
        }
      } catch (_) {}
    }
  }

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

  private async saveLocalSafe(config: WheelAdConfig): Promise<boolean> {
    try {
      await AsyncStorage.setItem(AD_CONFIG_KEY, JSON.stringify(config));
      return true;
    } catch (e: any) {
      console.warn('AdService: AsyncStorage save quota warning:', e?.message);
      // If huge image blew localStorage quota, still persist metadata + URL locally so it doesn't crash anything
      if (config.imageUrl && config.imageUrl.startsWith('data:')) {
        try {
          const compact = { ...config, imageUrl: '' };
          await AsyncStorage.setItem(AD_CONFIG_KEY, JSON.stringify(compact));
        } catch (_) {}
      }
      return false;
    }
  }

  private async fetchServerSettings(): Promise<WheelAdConfig | null> {
    const bases = YoutubeService.getApiBaseUrls();
    for (const base of bases) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        const res = await fetch(`${base}/api/settings`, {
          method: 'GET',
          signal: controller.signal,
          headers: { 'Cache-Control': 'no-cache, no-store' },
        });
        clearTimeout(timer);
        if (!res.ok) continue;
        const data = await res.json().catch(() => null);
        if (data && data.wheelAdConfig && typeof data.wheelAdConfig === 'object') {
          return normalizeAdConfig(data.wheelAdConfig);
        }
        // Server responded cleanly with no wheelAdConfig yet
        return null;
      } catch (_) {
        // Try next backend candidate
      }
    }
    return null;
  }

  private async pushServerSettings(config: WheelAdConfig): Promise<boolean> {
    const bases = YoutubeService.getApiBaseUrls();
    for (const base of bases) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const res = await fetch(`${base}/api/settings`, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ wheelAdConfig: config }),
        });
        clearTimeout(timer);
        if (res.ok) return true;
      } catch (_) {}
    }
    return false;
  }

  async getAdConfig(forceRefresh: boolean = false): Promise<WheelAdConfig> {
    try {
      if (this.cachedConfig && !forceRefresh && this.hasSyncedWithServer) {
        return this.cachedConfig;
      }

      const stored = await AsyncStorage.getItem(AD_CONFIG_KEY);
      let localConfig: WheelAdConfig = stored
        ? normalizeAdConfig(JSON.parse(stored))
        : { ...defaultAdConfig };

      if (this.cachedConfig && this.cachedConfig.updatedAt >= localConfig.updatedAt) {
        localConfig = this.cachedConfig;
      }

      this.cachedConfig = localConfig;

      // Sync with backend universal settings once per session or when forceRefresh=true
      if (!this.hasSyncedWithServer || forceRefresh) {
        if (!this.serverSyncPromise) {
          this.serverSyncPromise = this.fetchServerSettings().finally(() => {
            this.hasSyncedWithServer = true;
            this.serverSyncPromise = null;
          });
        }
        const serverConfig = await this.serverSyncPromise;

        if (serverConfig) {
          const serverHasData = Boolean(
            serverConfig.updatedAt > 0 || serverConfig.enabled || serverConfig.imageUrl || serverConfig.targetUrl
          );
          if (serverHasData && serverConfig.updatedAt >= localConfig.updatedAt) {
            this.cachedConfig = serverConfig;
            await this.saveLocalSafe(serverConfig);
            return serverConfig;
          }
        }

        // If local device has a valid saved config and server returned empty (e.g. cold container restart), restore it to server
        const localHasData = Boolean(
          localConfig.updatedAt > 0 && (localConfig.enabled || localConfig.imageUrl || localConfig.targetUrl)
        );
        if (localHasData && (!serverConfig || localConfig.updatedAt > serverConfig.updatedAt)) {
          this.pushServerSettings(localConfig).catch(() => {});
        }
      }

      return this.cachedConfig;
    } catch (e) {
      console.error('Error in getAdConfig:', e);
      return this.cachedConfig || { ...defaultAdConfig };
    }
  }

  async saveAdConfig(newConfig: WheelAdConfig): Promise<WheelAdConfig & { syncedToServer?: boolean }> {
    const normalized = normalizeAdConfig({
      ...newConfig,
      updatedAt: Date.now(),
    });
    this.cachedConfig = normalized;
    this.hasSyncedWithServer = true;

    await this.saveLocalSafe(normalized);
    this.notify(normalized);

    const syncedToServer = await this.pushServerSettings(normalized).catch(() => false);
    return { ...normalized, syncedToServer };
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
        imageFit: remoteData.imageFit === 'contain' ? 'contain' : (current.imageFit || 'cover'),
        spinEnabled: typeof remoteData.spinEnabled === 'boolean' ? remoteData.spinEnabled : (current.spinEnabled !== false),
        updatedAt: Date.now(),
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
      const valid = inputPin.trim() === activePin;
      if (valid) {
        this.setSessionUnlocked(true);
      }
      return valid;
    } catch {
      const valid = inputPin.trim() === DEFAULT_OWNER_PIN;
      if (valid) {
        this.setSessionUnlocked(true);
      }
      return valid;
    }
  }

  async setCustomPin(newPin: string): Promise<void> {
    if (newPin && newPin.trim().length >= 4) {
      await AsyncStorage.setItem(OWNER_PIN_KEY, newPin.trim());
    }
  }
}

export const adService = new AdService();
