import AsyncStorage from '@react-native-async-storage/async-storage';
import { YoutubeService } from './YoutubeService';

export interface KeepAliveConfig {
  enabled: boolean;
  serverUrl: string;
  intervalMinutes: number; // default: 4 minutes
  lastPingTime?: number;
  lastPingStatus?: string;
}

function getDefaultServerUrl(): string {
  if (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin.startsWith('http')) {
    const port = window.location.port || '';
    const hostname = window.location.hostname;
    if (port && ['8081', '19000', '19001', '19006'].includes(port)) {
      return hostname && hostname !== 'localhost' && hostname !== '127.0.0.1'
        ? `http://${hostname}:3000/ping`
        : 'http://localhost:3000/ping';
    }
    return `${window.location.origin}/ping`;
  }
  return 'https://music-hlq1.onrender.com/ping';
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test((url || '').trim());
}

function isCurrentlyRunningOnLocalhost(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1';
}

function getDefaultConfig(): KeepAliveConfig {
  return {
    enabled: true,
    serverUrl: getDefaultServerUrl(),
    intervalMinutes: 4,
  };
}

const KEEP_ALIVE_KEY = 'keep_alive_config';

/**
 * Service that sends an HTTP keep-alive heartbeat ping to the backend server
 * every 4 minutes to prevent free-tier cloud servers (Render, Railway, etc.)
 * from going to sleep / spinning down.
 */
class KeepAliveService {
  private timer: any = null;
  private config: KeepAliveConfig = getDefaultConfig();
  private listeners: Array<(config: KeepAliveConfig) => void> = [];
  private hasSyncedServer: boolean = false;

  async init(): Promise<KeepAliveConfig> {
    try {
      const stored = await AsyncStorage.getItem(KEEP_ALIVE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        let url = (parsed.serverUrl || '').trim() || getDefaultServerUrl();
        // Self-heal stale localhost URLs when user opens deployed cloud app
        if (!isCurrentlyRunningOnLocalhost() && isLocalUrl(url)) {
          url = getDefaultServerUrl();
        }
        this.config = {
          ...getDefaultConfig(),
          ...parsed,
          serverUrl: url,
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
        };
      } else {
        this.config = getDefaultConfig();
        await AsyncStorage.setItem(KEEP_ALIVE_KEY, JSON.stringify(this.config)).catch(() => {});
      }

      // Sync non-localhost config universally from /api/settings once
      if (!this.hasSyncedServer) {
        this.hasSyncedServer = true;
        this.syncFromServer().catch(() => {});
      }
    } catch {
      this.config = getDefaultConfig();
    }
    this.restartTimer();
    this.notify();
    return this.config;
  }

  private async syncFromServer(): Promise<void> {
    const bases = YoutubeService.getApiBaseUrls();
    for (const base of bases) {
      try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(`${base}/api/settings`, {
          signal: controller.signal,
          headers: { 'Cache-Control': 'no-cache' },
        });
        clearTimeout(t);
        if (!res.ok) continue;
        const data = await res.json().catch(() => null);
        if (data?.keepAliveConfig && typeof data.keepAliveConfig === 'object') {
          const remote = data.keepAliveConfig;
          const next: KeepAliveConfig = {
            ...this.config,
            enabled: typeof remote.enabled === 'boolean' ? remote.enabled : this.config.enabled,
            intervalMinutes: typeof remote.intervalMinutes === 'number' ? remote.intervalMinutes : this.config.intervalMinutes,
          };
          if (remote.serverUrl && (isCurrentlyRunningOnLocalhost() || !isLocalUrl(remote.serverUrl))) {
            next.serverUrl = remote.serverUrl;
          }
          this.config = next;
          await AsyncStorage.setItem(KEEP_ALIVE_KEY, JSON.stringify(this.config)).catch(() => {});
          this.restartTimer();
          this.notify();
        }
        break;
      } catch (_) {}
    }
  }

  private async pushToServer(cfg: KeepAliveConfig): Promise<void> {
    const bases = YoutubeService.getApiBaseUrls();
    const payload: any = {
      enabled: cfg.enabled,
      intervalMinutes: cfg.intervalMinutes || 4,
    };
    if (!isLocalUrl(cfg.serverUrl)) {
      payload.serverUrl = cfg.serverUrl;
    }
    for (const base of bases) {
      try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(`${base}/api/settings`, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keepAliveConfig: payload }),
        });
        clearTimeout(t);
        if (res.ok) break;
      } catch (_) {}
    }
  }

  getConfig(): KeepAliveConfig {
    return this.config;
  }

  async updateConfig(partial: Partial<KeepAliveConfig>): Promise<KeepAliveConfig> {
    this.config = { ...this.config, ...partial };
    if (!this.config.serverUrl || !this.config.serverUrl.trim()) {
      this.config.serverUrl = getDefaultServerUrl();
    }
    try {
      await AsyncStorage.setItem(KEEP_ALIVE_KEY, JSON.stringify(this.config));
    } catch (e) {
      console.error('Error saving keep alive config:', e);
    }
    this.pushToServer(this.config).catch(() => {});
    this.restartTimer();
    this.notify();
    return this.config;
  }

  subscribe(listener: (config: KeepAliveConfig) => void) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notify() {
    this.listeners.forEach(l => l(this.config));
  }

  private restartTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.config.enabled) {
      const intervalMs = (this.config.intervalMinutes || 4) * 60 * 1000;
      const shouldSendInitial = !this.config.lastPingTime || (Date.now() - this.config.lastPingTime > intervalMs);
      if (shouldSendInitial) {
        this.sendPing();
      }

      this.timer = setInterval(() => {
        this.sendPing();
      }, intervalMs);
    }
  }

  async sendPing(): Promise<{ success: boolean; message: string; statusCode?: number }> {
    let url = this.config.serverUrl?.trim() || getDefaultServerUrl();
    if (!url.startsWith('http')) {
      const origin = (typeof window !== 'undefined' && window.location?.origin) ? window.location.origin : 'https://music-hlq1.onrender.com';
      url = `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'OfflineMusicApp-KeepAlive/1.0',
          'Cache-Control': 'no-cache',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const statusText = `Success (HTTP ${res.status})`;
      this.config.lastPingTime = Date.now();
      this.config.lastPingStatus = statusText;
      await AsyncStorage.setItem(KEEP_ALIVE_KEY, JSON.stringify(this.config)).catch(() => {});
      this.notify();

      return { success: true, message: `Server replied with HTTP ${res.status}`, statusCode: res.status };
    } catch (err: any) {
      const errText = err?.name === 'AbortError' ? 'Timeout (12s)' : (err?.message || 'Network error');
      this.config.lastPingTime = Date.now();
      this.config.lastPingStatus = `Failed: ${errText}`;
      await AsyncStorage.setItem(KEEP_ALIVE_KEY, JSON.stringify(this.config)).catch(() => {});
      this.notify();

      return { success: false, message: `Ping failed: ${errText}` };
    }
  }
}

export const keepAliveService = new KeepAliveService();
