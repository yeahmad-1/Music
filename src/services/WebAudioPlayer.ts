import { Platform } from 'react-native';

export interface WebAudioStatus {
  isLoaded: boolean;
  isPlaying: boolean;
  durationMillis: number;
  positionMillis: number;
  didJustFinish: boolean;
  isBuffering: boolean;
  rate?: number;
  volume?: number;
}

export interface MediaSessionActions {
  play: () => void;
  pause: () => void;
  next: () => void;
  previous: () => void;
  seek: (positionMs: number) => void;
}

/**
 * WebAudioPlayer: Singleton persistent audio controller for Web & Mobile Browsers.
 *
 * 1. Reuses ONE persistent HTMLAudioElement across tracks so mobile browsers preserve
 *    autoplay permission when advancing tracks in the background / lockscreen.
 * 2. Restores initial seek position AFTER metadata loads (never clobbered by .load()).
 * 3. Integrates W3C MediaSession metadata, playbackState, positionState, and lockscreen buttons.
 */
export class WebAudioPlayer {
  private static instance: WebAudioPlayer | null = null;
  private audio: HTMLAudioElement | null = null;
  private onStatusUpdate: ((status: WebAudioStatus) => void) | null = null;
  private onSongEnded: (() => void) | null = null;
  private currentSongInfo: { id: string; name: string; uri: string } | null = null;
  private mediaSessionActions: MediaSessionActions | null = null;
  private isEndedEmitted: boolean = false;
  private pendingSeekTimer: (() => void) | null = null;

  private constructor() {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.initAudioElement();
    }
  }

  public static getInstance(): WebAudioPlayer {
    if (!WebAudioPlayer.instance) {
      WebAudioPlayer.instance = new WebAudioPlayer();
    }
    return WebAudioPlayer.instance;
  }

  private initAudioElement() {
    try {
      let existing = document.getElementById('offline-music-persistent-audio') as HTMLAudioElement | null;
      if (!existing) {
        existing = document.createElement('audio');
        existing.id = 'offline-music-persistent-audio';
        existing.preload = 'auto';
        existing.setAttribute('playsinline', 'true');
        existing.setAttribute('webkit-playsinline', 'true');
        existing.style.position = 'fixed';
        existing.style.bottom = '-9999px';
        existing.style.left = '-9999px';
        existing.style.width = '1px';
        existing.style.height = '1px';
        existing.style.opacity = '0';
        existing.style.pointerEvents = 'none';
        document.body.appendChild(existing);
      }

      this.audio = existing;

      this.audio.addEventListener('timeupdate', () => {
        this.emitStatus(false);
      });

      this.audio.addEventListener('play', () => {
        this.isEndedEmitted = false;
        this.emitStatus(false);
        this.updateMediaPlaybackState('playing');
        this.syncMediaPositionState();
      });

      this.audio.addEventListener('pause', () => {
        if (!this.audio?.ended) {
          this.emitStatus(false);
          this.updateMediaPlaybackState('paused');
          this.syncMediaPositionState();
        }
      });

      this.audio.addEventListener('ended', () => {
        if (this.isEndedEmitted) return;
        this.isEndedEmitted = true;
        this.emitStatus(true);
        // Do NOT set playbackState to 'paused' here — keep active for lockscreen next-track autoplay
        if (this.onSongEnded) {
          this.onSongEnded();
        }
      });

      this.audio.addEventListener('loadedmetadata', () => {
        this.emitStatus(false);
        this.syncMediaPositionState();
      });

      this.audio.addEventListener('seeked', () => {
        this.emitStatus(false);
        this.syncMediaPositionState();
      });

      this.audio.addEventListener('error', (e) => {
        console.warn('[WebAudioPlayer] Audio playback error event:', this.audio?.error, e);
      });
    } catch (err) {
      console.error('[WebAudioPlayer] Failed to initialize persistent audio element:', err);
    }
  }

  private emitStatus(didJustFinish: boolean) {
    if (!this.onStatusUpdate || !this.audio) return;
    const duration = isFinite(this.audio.duration) && this.audio.duration > 0
      ? this.audio.duration * 1000
      : 0;
    const position = isFinite(this.audio.currentTime) && this.audio.currentTime >= 0
      ? this.audio.currentTime * 1000
      : 0;

    const status: WebAudioStatus = {
      isLoaded: Boolean(this.audio.src) && !this.audio.error,
      isPlaying: !this.audio.paused && !this.audio.ended,
      durationMillis: duration,
      positionMillis: position,
      didJustFinish,
      isBuffering: this.audio.readyState < 3 && !this.audio.paused && !this.audio.ended,
      rate: this.audio.playbackRate || 1,
      volume: this.audio.volume ?? 1,
    };

    this.onStatusUpdate(status);
  }

  private clearPendingSeek() {
    if (this.pendingSeekTimer) {
      this.pendingSeekTimer();
      this.pendingSeekTimer = null;
    }
  }

  private isSameAudioSource(uri: string): boolean {
    if (!this.audio || !uri) return false;
    const current = this.audio.currentSrc || this.audio.src || '';
    if (!current) return false;
    if (current === uri) return true;
    try {
      const resolvedNew = new URL(uri, window.location.href).href;
      const resolvedCur = new URL(current, window.location.href).href;
      return resolvedNew === resolvedCur;
    } catch (_) {
      return current.endsWith(uri);
    }
  }

  public async loadAndPlay(
    uri: string,
    songInfo?: { id: string; name: string; uri: string },
    initialPositionMs: number = 0
  ): Promise<void> {
    if (!this.audio) {
      this.initAudioElement();
    }
    if (!this.audio) throw new Error('HTMLAudioElement not available on this platform');
    if (!uri) throw new Error('No audio source URI provided');

    this.clearPendingSeek();
    this.isEndedEmitted = false;
    if (songInfo) {
      this.currentSongInfo = songInfo;
    }

    const targetSec = initialPositionMs > 0 ? initialPositionMs / 1000 : 0;
    const isSameSource = this.isSameAudioSource(uri) && !this.audio.error;

    if (!isSameSource) {
      this.audio.src = uri;
      // Call load() BEFORE applying initialPositionMs; otherwise load() resets currentTime back to 0!
      if (targetSec > 0) {
        const audioEl = this.audio;
        const applyTargetTime = () => {
          try {
            if (audioEl.readyState >= 1) {
              const maxPos = isFinite(audioEl.duration) && audioEl.duration > 0.2
                ? Math.max(0, audioEl.duration - 0.1)
                : targetSec;
              audioEl.currentTime = Math.min(targetSec, maxPos);
            }
          } catch (_) {}
        };
        const onMeta = () => {
          applyTargetTime();
          this.clearPendingSeek();
        };
        audioEl.addEventListener('loadedmetadata', onMeta, { once: true });
        audioEl.addEventListener('canplay', onMeta, { once: true });
        this.pendingSeekTimer = () => {
          audioEl.removeEventListener('loadedmetadata', onMeta);
          audioEl.removeEventListener('canplay', onMeta);
        };
      }
      this.audio.load();
    } else if (targetSec > 0) {
      try {
        this.audio.currentTime = targetSec;
      } catch (_) {}
    }

    try {
      const playPromise = this.audio.play();
      if (playPromise !== undefined) {
        await playPromise;
      }
      if (targetSec > 0 && this.audio.readyState >= 1 && Math.abs(this.audio.currentTime - targetSec) > 1) {
        try {
          this.audio.currentTime = targetSec;
        } catch (_) {}
      }
      this.updateMediaPlaybackState('playing');
      this.syncMediaPositionState();
    } catch (err: any) {
      if (err?.name === 'AbortError' || (err?.message && err.message.includes('interrupted'))) {
        // Harmless interruption because another play/pause happened quickly
        return;
      }
      console.warn('[WebAudioPlayer] play() call rejected:', err?.message);
      throw err;
    }
  }

  public async pause(): Promise<void> {
    if (this.audio) {
      try {
        this.audio.pause();
        this.updateMediaPlaybackState('paused');
        this.syncMediaPositionState();
      } catch (_) {}
    }
  }

  public async resume(): Promise<void> {
    if (!this.audio) {
      throw new Error('Audio element not initialized');
    }
    if (!this.audio.src || this.audio.error) {
      throw new Error('Audio source missing or errored, requires reload');
    }
    try {
      const playPromise = this.audio.play();
      if (playPromise !== undefined) {
        await playPromise;
      }
      this.updateMediaPlaybackState('playing');
      this.syncMediaPositionState();
    } catch (err: any) {
      if (err?.name === 'AbortError' || (err?.message && err.message.includes('interrupted'))) {
        return;
      }
      console.warn('[WebAudioPlayer] resume() rejected:', err?.message);
      throw err;
    }
  }

  public async replay(): Promise<void> {
    if (this.audio) {
      this.isEndedEmitted = false;
      this.audio.currentTime = 0;
      await this.resume();
    }
  }

  public async seek(positionMs: number): Promise<void> {
    if (this.audio) {
      const targetSec = Math.max(0, positionMs / 1000);
      try {
        this.audio.currentTime = targetSec;
      } catch (_) {}
      this.emitStatus(false);
      this.syncMediaPositionState();
    }
  }

  public async unload(): Promise<void> {
    this.clearPendingSeek();
    this.currentSongInfo = null;
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.removeAttribute('src');
        this.audio.load();
      } catch (_) {}
      this.updateMediaPlaybackState('none');
    }
  }

  public getStatus(): WebAudioStatus {
    if (!this.audio) {
      return {
        isLoaded: false,
        isPlaying: false,
        durationMillis: 0,
        positionMillis: 0,
        didJustFinish: false,
        isBuffering: false,
      };
    }
    const duration = isFinite(this.audio.duration) && this.audio.duration > 0
      ? this.audio.duration * 1000
      : 0;
    const position = isFinite(this.audio.currentTime) && this.audio.currentTime >= 0
      ? this.audio.currentTime * 1000
      : 0;

    return {
      isLoaded: Boolean(this.audio.src) && !this.audio.error,
      isPlaying: !this.audio.paused && !this.audio.ended,
      durationMillis: duration,
      positionMillis: position,
      didJustFinish: this.audio.ended,
      isBuffering: this.audio.readyState < 3 && !this.audio.paused && !this.audio.ended,
      rate: this.audio.playbackRate || 1,
      volume: this.audio.volume ?? 1,
    };
  }

  public setOnPlaybackStatusUpdate(callback: ((status: WebAudioStatus) => void) | null) {
    this.onStatusUpdate = callback;
    if (callback) {
      this.emitStatus(false);
    }
  }

  public setOnSongEnded(callback: (() => void) | null) {
    this.onSongEnded = callback;
  }

  // --- W3C MediaSession Integration ---

  public setMediaSessionActions(actions: MediaSessionActions) {
    this.mediaSessionActions = actions;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

    try {
      navigator.mediaSession.setActionHandler('play', () => {
        actions.play();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        actions.pause();
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => {
        actions.previous();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        actions.next();
      });
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (details.seekTime != null) {
          actions.seek(details.seekTime * 1000);
        }
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        actions.pause();
      });
    } catch (e) {
      console.warn('[WebAudioPlayer] Error binding mediaSession action handlers:', e);
    }
  }

  public updateMediaMetadata(song: { name: string; source?: string } | null) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

    if (!song) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      return;
    }

    try {
      const isYt = song.source === 'youtube';
      navigator.mediaSession.metadata = new (window as any).MediaMetadata({
        title: song.name || 'Unknown Track',
        artist: isYt ? 'YouTube Audio' : 'Offline Music',
        album: 'My Playlist',
        artwork: [
          { src: '/icon.png', sizes: '512x512', type: 'image/png' },
          { src: '/assets/icon.png', sizes: '192x192', type: 'image/png' },
        ],
      });
      this.syncMediaPositionState();
    } catch (err) {
      console.warn('[WebAudioPlayer] Error updating MediaMetadata:', err);
    }
  }

  private syncMediaPositionState() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !this.audio) return;
    if (typeof navigator.mediaSession.setPositionState !== 'function') return;
    try {
      const duration = this.audio.duration;
      const position = this.audio.currentTime;
      if (isFinite(duration) && duration > 0 && isFinite(position) && position >= 0) {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate: this.audio.playbackRate || 1,
          position: Math.min(position, duration),
        });
      }
    } catch (_) {}
  }

  private updateMediaPlaybackState(state: 'playing' | 'paused' | 'none') {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch (_) {}
  }
}

export const webAudioPlayer = WebAudioPlayer.getInstance();
