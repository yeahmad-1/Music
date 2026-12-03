import React, { createContext, useState, useContext, useEffect, useRef, useMemo } from "react";
import { Platform } from "react-native";
import { Audio, InterruptionModeAndroid, InterruptionModeIOS } from "expo-av";
import * as FileSystem from "expo-file-system/legacy";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { YoutubeService } from "../services/YoutubeService";
import { webAudioStorage } from "../services/WebAudioStorage";
import { webAudioPlayer } from "../services/WebAudioPlayer";

export interface Song {
  id: string;
  uri: string;
  name: string;
  isFavorite: boolean;
  addedAt?: number;
  source?: "local" | "youtube";
  sourceUrl?: string;
}

export interface CustomPlaylist {
  id: string;
  name: string;
  songIds: string[];
}

export interface DownloadTask {
  id: string;
  url: string;
  title: string;
  customName?: string;
  status: 'downloading' | 'completed' | 'error';
  errorMessage?: string;
  startedAt: number;
  song?: Song;
}

type RepeatMode = "none" | "one" | "all";

interface AudioContextType {
  playlist: Song[];
  customPlaylists: CustomPlaylist[];
  currentSong: Song | null;
  isPlaying: boolean;
  playbackStatus: any;
  isShuffle: boolean;
  repeatMode: RepeatMode;
  downloadTasks: DownloadTask[];
  startBackgroundDownload: (url: string, customName?: string) => Promise<string>;
  dismissDownloadTask: (id: string) => void;
  retryDownloadTask: (id: string) => void;
  importSongs: (assets: any[]) => Promise<void>;
  downloadFromYoutube: (
    url: string,
    customName?: string,
    onTitleResolved?: (title: string) => void
  ) => Promise<{ success: boolean; message?: string; song?: Song }>;
  playSong: (song: Song, customQueue?: Song[]) => Promise<void>;
  pauseSong: () => Promise<void>;
  resumeSong: () => Promise<void>;
  nextSong: () => Promise<void>;
  previousSong: () => Promise<void>;
  deleteSong: (id: string) => Promise<void>;
  deleteSongsBulk: (ids: string[]) => Promise<void>;
  toggleFavorite: (id: string) => Promise<void>;
  setFavoritesBulk: (ids: string[], status: boolean) => Promise<void>;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  seek: (position: number) => Promise<void>;
  createCustomPlaylist: (name: string, songIds: string[]) => Promise<void>;
  deleteCustomPlaylist: (id: string) => Promise<void>;
  updateCustomPlaylistOrder: (playlistId: string, newSongIds: string[]) => Promise<void>;
  removeSongsFromCustomPlaylist: (playlistId: string, songIds: string[]) => Promise<void>;
  reorderSongs: (oldIndex: number, newIndex: number) => Promise<void>;
  updatePlaylistOrder: (newPlaylist: Song[]) => Promise<void>;
}

const AudioContext = createContext<AudioContextType | undefined>(undefined);
const PlaybackStatusContext = createContext<any>(null);

export const usePlaybackStatus = () => {
  return useContext(PlaybackStatusContext);
};

function generateUniqueId(prefix = ''): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return prefix ? `${prefix}_${time}_${rand}` : `${time}_${rand}`;
}

export const AudioProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [playlist, setPlaylist] = useState<Song[]>([]);
  const [customPlaylists, setCustomPlaylists] = useState<CustomPlaylist[]>([]);
  const [currentSong, setCurrentSong] = useState<Song | null>(null);
  const [, setSound] = useState<Audio.Sound | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackStatus, setPlaybackStatus] = useState<any>(null);
  const [isShuffle, setIsShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("none");
  const [currentQueue, setCurrentQueue] = useState<Song[]>([]);
  const [downloadTasks, setDownloadTasks] = useState<DownloadTask[]>([]);

  const soundRef = useRef<Audio.Sound | null>(null);
  const isCustomQueueRef = useRef<boolean>(false);
  const isHandlingFinishRef = useRef(false);
  const playRequestIdRef = useRef(0);
  const finishDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishSafetyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastValidPositionRef = useRef<{ songId: string; positionMs: number }>({ songId: '', positionMs: 0 });
  const downloadTasksRef = useRef<DownloadTask[]>(downloadTasks);
  downloadTasksRef.current = downloadTasks;
  const customPlaylistsRef = useRef<CustomPlaylist[]>(customPlaylists);
  customPlaylistsRef.current = customPlaylists;

  // Keep synchronous mutable refs to prevent stale closures anywhere in async audio callbacks
  const stateRef = useRef({
    repeatMode,
    isShuffle,
    currentQueue,
    playlist,
    currentSong,
    playbackStatus,
    isPlaying,
  });
  stateRef.current = {
    repeatMode,
    isShuffle,
    currentQueue,
    playlist,
    currentSong,
    playbackStatus,
    isPlaying,
  };

  const actionsRef = useRef<any>({});

  const clearFinishTimers = () => {
    if (finishDebounceRef.current) {
      clearTimeout(finishDebounceRef.current);
      finishDebounceRef.current = null;
    }
    if (finishSafetyTimeoutRef.current) {
      clearTimeout(finishSafetyTimeoutRef.current);
      finishSafetyTimeoutRef.current = null;
    }
  };

  useEffect(() => {
    loadData();
    setupAudio();

    if (Platform.OS === 'web') {
      webAudioPlayer.setOnSongEnded(() => {
        actionsRef.current.handleSongFinished?.();
      });

      webAudioPlayer.setMediaSessionActions({
        play: () => actionsRef.current.resumeSong?.(),
        pause: () => actionsRef.current.pauseSong?.(),
        next: () => actionsRef.current.nextSong?.(),
        previous: () => actionsRef.current.previousSong?.(),
        seek: (posMs: number) => actionsRef.current.seek?.(posMs),
      });
    }

    return () => {
      clearFinishTimers();
      if (soundRef.current) {
        soundRef.current.unloadAsync().catch(() => {});
        soundRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web') {
      webAudioPlayer.updateMediaMetadata(currentSong);
    }
  }, [currentSong]);

  const setupAudio = async () => {
    try {
      if (Platform.OS !== 'web') {
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: false,
          staysActiveInBackground: true,
          interruptionModeIOS: InterruptionModeIOS.DoNotMix,
          playsInSilentModeIOS: true,
          shouldDuckAndroid: true,
          interruptionModeAndroid: InterruptionModeAndroid.DoNotMix,
          playThroughEarpieceAndroid: false,
        });
      }
    } catch (error) {
      console.log("Error setting up audio mode:", error);
    }
  };

  const savePlaylist = async (newPlaylist: Song[]) => {
    try {
      await AsyncStorage.setItem("playlist", JSON.stringify(newPlaylist));
    } catch (error) {
      console.error("Failed to save playlist", error);
    }
  };

  const saveCustomPlaylists = async (newPlaylists: CustomPlaylist[]) => {
    try {
      await AsyncStorage.setItem("customPlaylists", JSON.stringify(newPlaylists));
    } catch (error) {
      console.error("Failed to save custom playlists", error);
    }
  };

  const commitPlaylist = async (nextPlaylist: Song[], syncCustomQueueIfInactive: boolean = true) => {
    stateRef.current.playlist = nextPlaylist;
    setPlaylist(nextPlaylist);

    if (syncCustomQueueIfInactive) {
      if (!isCustomQueueRef.current) {
        stateRef.current.currentQueue = nextPlaylist;
        setCurrentQueue(nextPlaylist);
      } else {
        // Keep metadata/URIs fresh and drop deleted items inside existing custom queue
        const byId = new Map(nextPlaylist.map(s => [s.id, s]));
        const syncedQueue = stateRef.current.currentQueue
          .map(qSong => byId.get(qSong.id))
          .filter((s): s is Song => Boolean(s));
        stateRef.current.currentQueue = syncedQueue;
        setCurrentQueue(syncedQueue);
      }
    }

    await savePlaylist(nextPlaylist);
  };

  const loadData = async () => {
    try {
      const savedPlaylist = await AsyncStorage.getItem("playlist");
      if (savedPlaylist) {
        const parsed: Song[] = JSON.parse(savedPlaylist);
        if (Platform.OS === 'web') {
          const rehydrated = await Promise.all(
            parsed.map(async (song) => {
              try {
                const freshUrl = await webAudioStorage.getAudioUrl(song.id);
                if (freshUrl) {
                  return { ...song, uri: freshUrl };
                }
              } catch (e) {
                console.warn("Could not rehydrate audio for song", song.id, e);
              }

              const videoId = song.sourceUrl
                ? YoutubeService.extractVideoId(song.sourceUrl)
                : (song.source === 'youtube' ? YoutubeService.extractVideoId(song.uri) : null);
              if (videoId) {
                return { ...song, uri: YoutubeService.getProxyUrl(videoId) };
              }
              return song;
            })
          );
          stateRef.current.playlist = rehydrated;
          setPlaylist(rehydrated);
        } else {
          const docDir = FileSystem.documentDirectory || "";
          const updated = parsed.map(song => {
            if (docDir && song.uri) {
              const fileName = song.uri.split("/").pop();
              if (fileName && !song.uri.startsWith(docDir)) {
                return { ...song, uri: `${docDir}${fileName}` };
              }
            }
            return song;
          });
          stateRef.current.playlist = updated;
          setPlaylist(updated);
        }
      }
      const savedCustomPlaylists = await AsyncStorage.getItem("customPlaylists");
      if (savedCustomPlaylists) {
        const parsedCustom: CustomPlaylist[] = JSON.parse(savedCustomPlaylists);
        customPlaylistsRef.current = parsedCustom;
        setCustomPlaylists(parsedCustom);
      }
    } catch (error) {
      console.error("Failed to load data", error);
    }
  };

  const importSongs = async (assets: any[]) => {
    try {
      const newSongs: Song[] = [];
      const isWeb = Platform.OS === 'web';
      const docDir = isWeb ? "" : (FileSystem.documentDirectory || "");

      for (const asset of assets) {
        const rawName = asset.name || "audio.mp3";
        const sanitizedName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const displayName = rawName.replace(/\.[^/.]+$/, "") || rawName;
        const id = generateUniqueId('imp');
        let destinationUri = "";

        if (isWeb) {
          try {
            let blob: Blob;
            if (asset.file instanceof Blob) {
              blob = asset.file;
            } else if (asset.uri) {
              const res = await fetch(asset.uri);
              blob = await res.blob();
            } else {
              throw new Error("Unable to read audio file data on web");
            }
            destinationUri = await webAudioStorage.storeAudio(id, blob);
          } catch (webErr) {
            console.error("Failed to store web audio in IndexedDB:", webErr);
            destinationUri = asset.uri || "";
          }
        } else {
          const fileName = `${Date.now()}_${sanitizedName}`;
          destinationUri = `${docDir}${fileName}`;

          await FileSystem.copyAsync({
            from: asset.uri,
            to: destinationUri,
          });
        }

        newSongs.push({
          id,
          uri: destinationUri,
          name: displayName,
          isFavorite: false,
          addedAt: Date.now(),
          source: "local",
        });
      }

      const updatedPlaylist = [...newSongs, ...stateRef.current.playlist];
      await commitPlaylist(updatedPlaylist, true);
    } catch (error) {
      console.error("Error importing songs", error);
    }
  };

  const downloadFromYoutube = async (
    url: string,
    customName?: string,
    onTitleResolved?: (title: string) => void
  ): Promise<{ success: boolean; message?: string; song?: Song }> => {
    try {
      const audioInfo = await YoutubeService.resolveAudio(url);
      const trackName = customName?.trim() || audioInfo.title;
      onTitleResolved?.(trackName);

      const sanitizedName = trackName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const id = generateUniqueId('yt');
      let destinationUri = "";

      if (Platform.OS === 'web') {
        const videoId = audioInfo.videoId || YoutubeService.extractVideoId(url) || '';
        const candidateStreamUrls = videoId
          ? YoutubeService.getCandidateProxyUrls(videoId)
          : [audioInfo.streamUrl];

        let response: Response | null = null;
        let lastFetchErr: any = null;

        for (const streamUrl of candidateStreamUrls) {
          try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 120000);
            const res = await fetch(streamUrl, { signal: controller.signal });
            clearTimeout(timeoutId);
            if (res.ok) {
              response = res;
              break;
            } else {
              const errText = await res.text().catch(() => '');
              lastFetchErr = new Error(errText || `Server returned HTTP ${res.status}`);
            }
          } catch (fetchErr: any) {
            lastFetchErr = fetchErr;
          }
        }

        if (!response || !response.ok) {
          if (lastFetchErr?.name === 'AbortError') {
            throw new Error('Download timed out after 2 minutes. Please verify your connection and try again.');
          }
          throw new Error(lastFetchErr?.message || 'Download failed. Audio stream could not be loaded.');
        }

        const blob = await response.blob();
        if (blob.size < 1000) {
          throw new Error('Downloaded audio stream is empty or invalid.');
        }

        const mime = response.headers.get('content-type') || blob.type || 'audio/mpeg';
        const properBlob = new Blob([blob], { type: mime });
        try {
          destinationUri = await webAudioStorage.storeAudio(id, properBlob);
        } catch {
          destinationUri = URL.createObjectURL(properBlob);
        }
      } else {
        const fileName = `yt_${Date.now()}_${sanitizedName}.mp3`;
        const docDir = FileSystem.documentDirectory || "";
        destinationUri = `${docDir}${fileName}`;

        const downloadResult = await FileSystem.downloadAsync(audioInfo.streamUrl, destinationUri);
        if (downloadResult.status !== 200 && downloadResult.status !== 206) {
          throw new Error(`Download failed with HTTP status ${downloadResult.status}`);
        }
      }

      const newSong: Song = {
        id,
        uri: destinationUri,
        name: trackName,
        isFavorite: false,
        addedAt: Date.now(),
        source: "youtube",
        sourceUrl: url,
      };

      const updatedPlaylist = [newSong, ...stateRef.current.playlist.filter(s => s.id !== newSong.id)];
      await commitPlaylist(updatedPlaylist, true);

      return { success: true, song: newSong };
    } catch (err: any) {
      console.error("Error downloading from YouTube:", err);
      return { success: false, message: err?.message || "Failed to download audio from YouTube" };
    }
  };

  const startBackgroundDownload = async (url: string, customName?: string): Promise<string> => {
    const taskId = generateUniqueId('dl');
    const trimmedCustom = customName?.trim() || undefined;
    const initialTitle = trimmedCustom || 'Resolving track info...';

    const newTask: DownloadTask = {
      id: taskId,
      url,
      title: initialTitle,
      customName: trimmedCustom,
      status: 'downloading',
      startedAt: Date.now(),
    };

    setDownloadTasks(prev => [newTask, ...prev]);

    (async () => {
      try {
        const result = await downloadFromYoutube(url, trimmedCustom, (resolvedTitle) => {
          setDownloadTasks(prev =>
            prev.map(t =>
              t.id === taskId ? { ...t, title: resolvedTitle } : t
            )
          );
        });
        if (result.success && result.song) {
          const downloadedSong = result.song;
          setDownloadTasks(prev =>
            prev.map(t =>
              t.id === taskId
                ? {
                    ...t,
                    status: 'completed',
                    song: downloadedSong,
                    title: downloadedSong.name,
                  }
                : t
            )
          );
          setTimeout(() => {
            setDownloadTasks(prev => prev.filter(t => t.id !== taskId));
          }, 7000);
        } else {
          const friendlyMsg = result.message || 'Download failed. Please check the URL and try again.';
          setDownloadTasks(prev =>
            prev.map(t =>
              t.id === taskId
                ? {
                    ...t,
                    status: 'error',
                    errorMessage: friendlyMsg,
                  }
                : t
            )
          );
        }
      } catch (err: any) {
        const friendlyMsg = err?.message || 'Download failed.';
        setDownloadTasks(prev =>
          prev.map(t =>
            t.id === taskId
              ? {
                  ...t,
                  status: 'error',
                  errorMessage: friendlyMsg,
                }
              : t
          )
        );
      }
    })();

    return taskId;
  };

  const dismissDownloadTask = (id: string) => {
    setDownloadTasks(prev => prev.filter(t => t.id !== id));
  };

  const retryDownloadTask = (id: string) => {
    const task = downloadTasksRef.current.find(t => t.id === id);
    if (task) {
      dismissDownloadTask(id);
      startBackgroundDownload(task.url, task.customName);
    }
  };

  const getActiveQueue = (fallbackSong?: Song | null): Song[] => {
    const { currentQueue: q, playlist: p } = stateRef.current;
    let base = isCustomQueueRef.current && q.length > 0 ? q : p;
    if (fallbackSong && base.length > 0 && !base.some(s => s.id === fallbackSong.id)) {
      // If active queue somehow lacks current song (e.g. played from Completed banner while viewing filtered list), fallback to main playlist
      if (p.some(s => s.id === fallbackSong.id)) {
        isCustomQueueRef.current = false;
        base = p;
      }
    }
    return base;
  };

  const handleSongFinished = () => {
    if (isHandlingFinishRef.current) return;
    isHandlingFinishRef.current = true;
    clearFinishTimers();

    finishSafetyTimeoutRef.current = setTimeout(() => {
      finishSafetyTimeoutRef.current = null;
      isHandlingFinishRef.current = false;
    }, 5000);

    const { repeatMode: activeRepeat, currentSong: activeSong } = stateRef.current;
    if (activeRepeat === "one") {
      if (activeSong) {
        lastValidPositionRef.current = { songId: activeSong.id, positionMs: 0 };
      }
      if (Platform.OS === 'web') {
        webAudioPlayer.replay()
          .then(() => {
            clearFinishTimers();
            isHandlingFinishRef.current = false;
          })
          .catch(() => {
            clearFinishTimers();
            isHandlingFinishRef.current = false;
          });
      } else {
        soundRef.current?.replayAsync()
          .then(() => {
            clearFinishTimers();
            isHandlingFinishRef.current = false;
          })
          .catch(() => {
            clearFinishTimers();
            isHandlingFinishRef.current = false;
          });
      }
    } else {
      internalNextSong();
    }
  };

  const internalNextSong = () => {
    const { isShuffle: shuffleOn, currentSong: activeSong, repeatMode: activeRepeat } = stateRef.current;
    const activeQueue = getActiveQueue(activeSong);
    if (activeQueue.length === 0) {
      clearFinishTimers();
      isHandlingFinishRef.current = false;
      return;
    }

    let nextIndex = 0;
    if (shuffleOn) {
      if (activeQueue.length === 1) {
        nextIndex = 0;
      } else {
        const currentIndex = activeQueue.findIndex(s => s.id === activeSong?.id);
        do {
          nextIndex = Math.floor(Math.random() * activeQueue.length);
        } while (nextIndex === currentIndex && activeQueue.length > 1);
      }
    } else {
      const currentIndex = activeQueue.findIndex(s => s.id === activeSong?.id);
      nextIndex = currentIndex + 1;
      if (nextIndex >= activeQueue.length) {
        if (activeRepeat === "all") {
          nextIndex = 0;
        } else {
          setIsPlaying(false);
          stateRef.current.isPlaying = false;
          clearFinishTimers();
          isHandlingFinishRef.current = false;
          return;
        }
      }
    }
    playSong(activeQueue[nextIndex], isCustomQueueRef.current ? activeQueue : undefined);
  };

  const onPlaybackStatusUpdate = (status: any) => {
    stateRef.current.playbackStatus = status;
    setPlaybackStatus(status);
    const playingNow = status.isPlaying ?? false;
    stateRef.current.isPlaying = playingNow;
    setIsPlaying(playingNow);

    const activeSongId = stateRef.current.currentSong?.id || '';
    if (activeSongId && typeof status.positionMillis === 'number' && status.positionMillis > 0) {
      lastValidPositionRef.current = { songId: activeSongId, positionMs: status.positionMillis };
    }

    // Single source of truth: on Web, WebAudioPlayer fires onSongEnded directly from DOM 'ended'.
    // On Native (Expo AV), process status.didJustFinish once with debounce.
    if (Platform.OS !== 'web' && status.didJustFinish === true && !isHandlingFinishRef.current) {
      if (finishDebounceRef.current) clearTimeout(finishDebounceRef.current);
      finishDebounceRef.current = setTimeout(() => {
        finishDebounceRef.current = null;
        if (!isHandlingFinishRef.current) {
          handleSongFinished();
        }
      }, 120);
    }
  };

  const updateSongUriInState = (songId: string, newUri: string) => {
    const nextPlaylist = stateRef.current.playlist.map(s =>
      s.id === songId ? { ...s, uri: newUri } : s
    );
    stateRef.current.playlist = nextPlaylist;
    setPlaylist(nextPlaylist);
    const nextQueue = stateRef.current.currentQueue.map(s =>
      s.id === songId ? { ...s, uri: newUri } : s
    );
    stateRef.current.currentQueue = nextQueue;
    setCurrentQueue(nextQueue);
    if (stateRef.current.currentSong?.id === songId) {
      const updatedCur = { ...stateRef.current.currentSong, uri: newUri };
      stateRef.current.currentSong = updatedCur;
      setCurrentSong(updatedCur);
    }
  };

  const playSong = async (song: Song, customQueue?: Song[]) => {
    const currentRequestId = ++playRequestIdRef.current;
    clearFinishTimers();
    isHandlingFinishRef.current = false;

    try {
      const latestPlaylist = stateRef.current.playlist;
      let queueToUse: Song[];
      if (customQueue && customQueue.length > 0) {
        isCustomQueueRef.current = true;
        queueToUse = customQueue;
      } else {
        isCustomQueueRef.current = false;
        queueToUse = latestPlaylist.some(s => s.id === song.id)
          ? latestPlaylist
          : [song, ...latestPlaylist];
      }

      setCurrentQueue(queueToUse);
      stateRef.current.currentQueue = queueToUse;

      // Reset position tracker for new track
      if (lastValidPositionRef.current.songId !== song.id) {
        lastValidPositionRef.current = { songId: song.id, positionMs: 0 };
      }

      setCurrentSong(song);
      stateRef.current.currentSong = song;

      if (Platform.OS === 'web') {
        let targetUri = song.uri;
        if (!targetUri) {
          try {
            const fresh = await webAudioStorage.getAudioUrl(song.id);
            if (fresh) {
              targetUri = fresh;
              updateSongUriInState(song.id, fresh);
            }
          } catch (_) {}
        }

        if (currentRequestId !== playRequestIdRef.current) return;

        const videoId = song.sourceUrl
          ? YoutubeService.extractVideoId(song.sourceUrl)
          : (song.source === 'youtube' ? YoutubeService.extractVideoId(song.uri) : null);

        if (!targetUri && videoId) {
          targetUri = YoutubeService.getProxyUrl(videoId);
        }

        webAudioPlayer.setOnPlaybackStatusUpdate((st) => {
          onPlaybackStatusUpdate(st);
        });

        let usedProxyStreamUrl: string | null = null;
        try {
          await webAudioPlayer.loadAndPlay(targetUri, song, 0);
          if (currentRequestId !== playRequestIdRef.current) return;
          if (targetUri && targetUri.includes('/api/proxy-audio')) {
            usedProxyStreamUrl = targetUri;
          }
        } catch (playErr: any) {
          if (
            currentRequestId !== playRequestIdRef.current ||
            playErr?.name === 'AbortError' ||
            (playErr?.message && playErr.message.includes('interrupted'))
          ) {
            return;
          }

          console.warn('[WebAudioPlayer] Primary playback failed, recovering:', playErr?.message);
          let recovered = false;

          // Step 1: Always rehydrate fresh blob URL from IndexedDB first (covers revoked/stale blob URIs!)
          try {
            const freshBlobUrl = await webAudioStorage.getAudioUrl(song.id);
            if (currentRequestId !== playRequestIdRef.current) return;
            if (freshBlobUrl && freshBlobUrl !== targetUri) {
              await webAudioPlayer.loadAndPlay(freshBlobUrl, song, 0);
              if (currentRequestId !== playRequestIdRef.current) return;
              updateSongUriInState(song.id, freshBlobUrl);
              recovered = true;
            }
          } catch (_) {}

          // Step 2: If IndexedDB didn't recover and song is YouTube, try backend stream proxies
          if (!recovered && videoId) {
            const candidates = YoutubeService.getCandidateProxyUrls(videoId);
            for (const cand of candidates) {
              if (currentRequestId !== playRequestIdRef.current) return;
              try {
                await webAudioPlayer.loadAndPlay(cand, song, 0);
                if (currentRequestId !== playRequestIdRef.current) return;
                recovered = true;
                usedProxyStreamUrl = cand;
                break;
              } catch (_) {}
            }
          }
          if (!recovered && currentRequestId === playRequestIdRef.current) throw playErr;
        }

        if (currentRequestId !== playRequestIdRef.current) return;

        if (usedProxyStreamUrl) {
          fetch(usedProxyStreamUrl)
            .then(r => r.blob())
            .then(async b => {
              if (b && b.size > 1000) {
                const newUrl = await webAudioStorage.storeAudio(song.id, b);
                updateSongUriInState(song.id, newUrl);
              }
            })
            .catch(() => {});
        }

        const webSoundWrapper: any = {
          unloadAsync: async () => webAudioPlayer.unload(),
          pauseAsync: async () => webAudioPlayer.pause(),
          playAsync: async () => webAudioPlayer.resume(),
          replayAsync: async () => webAudioPlayer.replay(),
          setPositionAsync: async (ms: number) => webAudioPlayer.seek(ms),
          setStatusAsync: async (st: any) => {
            if (st.positionMillis !== undefined) webAudioPlayer.seek(st.positionMillis);
            if (st.shouldPlay === true) await webAudioPlayer.resume();
            else if (st.shouldPlay === false) await webAudioPlayer.pause();
          },
          getStatusAsync: async () => webAudioPlayer.getStatus(),
          setOnPlaybackStatusUpdate: (cb: any) => webAudioPlayer.setOnPlaybackStatusUpdate(cb),
        };

        soundRef.current = webSoundWrapper;
        setSound(webSoundWrapper);
        stateRef.current.isPlaying = true;
        setIsPlaying(true);
        isHandlingFinishRef.current = false;
        return;
      }

      // Native platform (iOS/Android) Expo AV playback
      if (soundRef.current) {
        try {
          await soundRef.current.unloadAsync();
        } catch (_) {}
        soundRef.current = null;
      }

      const targetUri = song.uri;
      const videoId = song.sourceUrl
        ? YoutubeService.extractVideoId(song.sourceUrl)
        : (song.source === 'youtube' ? YoutubeService.extractVideoId(song.uri) : null);

      let newSound: Audio.Sound | null = null;
      try {
        const result = await Audio.Sound.createAsync(
          { uri: targetUri },
          { shouldPlay: true, progressUpdateIntervalMillis: 250 },
          onPlaybackStatusUpdate
        );
        if (!result.status || !result.status.isLoaded) {
          throw new Error((result.status as any)?.error || 'Audio source failed to load');
        }
        newSound = result.sound;
      } catch (playErr: any) {
        console.warn(`[AudioContext Native] Primary playback failed:`, playErr?.message);
        if (videoId) {
          const candidates = YoutubeService.getCandidateProxyUrls(videoId);
          for (const candidate of candidates) {
            try {
              const fallbackResult = await Audio.Sound.createAsync(
                { uri: candidate },
                { shouldPlay: true, progressUpdateIntervalMillis: 250 },
                onPlaybackStatusUpdate
              );
              if (fallbackResult.status && fallbackResult.status.isLoaded) {
                newSound = fallbackResult.sound;
                break;
              }
            } catch (_) {}
          }
        }
        if (!newSound) throw playErr;
      }

      if (currentRequestId !== playRequestIdRef.current) {
        await newSound.unloadAsync().catch(() => {});
        return;
      }

      soundRef.current = newSound;
      setSound(newSound);
      stateRef.current.isPlaying = true;
      setIsPlaying(true);
      isHandlingFinishRef.current = false;
    } catch (error: any) {
      if (
        error?.name === 'AbortError' ||
        (error?.message && error.message.includes('interrupted'))
      ) {
        return;
      }
      isHandlingFinishRef.current = false;
      console.error("Error playing song", error);
    }
  };

  const pauseSong = async () => {
    const activeSong = stateRef.current.currentSong;
    if (Platform.OS === 'web') {
      const st = webAudioPlayer.getStatus();
      if (activeSong && st.positionMillis > 0) {
        lastValidPositionRef.current = { songId: activeSong.id, positionMs: st.positionMillis };
      }
      await webAudioPlayer.pause();
      stateRef.current.isPlaying = false;
      setIsPlaying(false);
      return;
    }
    if (soundRef.current) {
      try {
        const st: any = await soundRef.current.getStatusAsync().catch(() => null);
        if (activeSong && st?.isLoaded && st.positionMillis > 0) {
          lastValidPositionRef.current = { songId: activeSong.id, positionMs: st.positionMillis };
        }
      } catch (_) {}
      await soundRef.current.pauseAsync().catch(() => {});
      stateRef.current.isPlaying = false;
      setIsPlaying(false);
    }
  };

  const resumeSong = async () => {
    const activeSong = stateRef.current.currentSong;
    if (!activeSong) return;

    const getSavedPosition = (livePosMs?: number) => {
      if (typeof livePosMs === 'number' && livePosMs > 0) return livePosMs;
      if (lastValidPositionRef.current.songId === activeSong.id) {
        return lastValidPositionRef.current.positionMs;
      }
      return stateRef.current.playbackStatus?.positionMillis || 0;
    };

    if (Platform.OS === 'web') {
      const st = webAudioPlayer.getStatus();
      const savedPosition = getSavedPosition(st.positionMillis);
      try {
        await webAudioPlayer.resume();
        stateRef.current.isPlaying = true;
        setIsPlaying(true);
      } catch (err: any) {
        console.warn('[AudioContext] Web resume failed, recovering at saved position:', savedPosition, err?.message);
        try {
          let uri = activeSong.uri;
          try {
            const fresh = await webAudioStorage.getAudioUrl(activeSong.id);
            if (fresh) {
              uri = fresh;
              updateSongUriInState(activeSong.id, fresh);
            }
          } catch (_) {}

          if (!uri) {
            const videoId = activeSong.sourceUrl
              ? YoutubeService.extractVideoId(activeSong.sourceUrl)
              : null;
            if (videoId) uri = YoutubeService.getProxyUrl(videoId);
          }

          await webAudioPlayer.loadAndPlay(uri, activeSong, savedPosition);
          stateRef.current.isPlaying = true;
          setIsPlaying(true);
        } catch (e) {
          console.error('[AudioContext] Web re-load on resume failed:', e);
        }
      }
      return;
    }

    // Native: re-setup audio session first (required after interruption/backgrounding on iOS/Android)
    try {
      await setupAudio();
    } catch (_) {}

    const savedPosition = getSavedPosition();
    if (soundRef.current) {
      try {
        await soundRef.current.playAsync();
        stateRef.current.isPlaying = true;
        setIsPlaying(true);
      } catch (err: any) {
        console.warn('[AudioContext] Native resume failed, re-creating at position:', savedPosition, err?.message);
        try {
          await soundRef.current.unloadAsync().catch(() => {});
          soundRef.current = null;
          const result = await Audio.Sound.createAsync(
            { uri: activeSong.uri },
            { shouldPlay: true, positionMillis: savedPosition, progressUpdateIntervalMillis: 250 },
            onPlaybackStatusUpdate
          );
          if (result.status?.isLoaded) {
            soundRef.current = result.sound;
            setSound(result.sound);
            stateRef.current.isPlaying = true;
            setIsPlaying(true);
          }
        } catch (e) {
          console.error('[AudioContext] Native re-create sound on resume failed:', e);
        }
      }
    } else {
      try {
        const result = await Audio.Sound.createAsync(
          { uri: activeSong.uri },
          { shouldPlay: true, positionMillis: savedPosition, progressUpdateIntervalMillis: 250 },
          onPlaybackStatusUpdate
        );
        if (result.status?.isLoaded) {
          soundRef.current = result.sound;
          setSound(result.sound);
          stateRef.current.isPlaying = true;
          setIsPlaying(true);
        }
      } catch (e) {
        console.error('[AudioContext] Re-create sound from null ref failed:', e);
      }
    }
  };

  const nextSong = async () => {
    internalNextSong();
  };

  const previousSong = async () => {
    const activeSong = stateRef.current.currentSong;
    const activeQueue = getActiveQueue(activeSong);
    if (activeQueue.length === 0) return;
    const currentIndex = activeQueue.findIndex(s => s.id === activeSong?.id);
    const prevIndex = currentIndex >= 0
      ? (currentIndex - 1 + activeQueue.length) % activeQueue.length
      : 0;
    await playSong(activeQueue[prevIndex], isCustomQueueRef.current ? activeQueue : undefined);
  };

  const deleteSong = async (id: string) => {
    try {
      const currentPlaylist = stateRef.current.playlist;
      const songToDelete = currentPlaylist.find(s => s.id === id);
      if (!songToDelete) return;

      if (Platform.OS === 'web') {
        if (songToDelete.uri && songToDelete.uri.startsWith('blob:')) {
          try { URL.revokeObjectURL(songToDelete.uri); } catch (_) {}
        }
        await webAudioStorage.deleteAudio(id);
      } else {
        await FileSystem.deleteAsync(songToDelete.uri, { idempotent: true }).catch(() => {});
      }

      const updatedPlaylist = currentPlaylist.filter(s => s.id !== id);
      await commitPlaylist(updatedPlaylist, true);

      const updatedCustom = customPlaylistsRef.current.map(cp => ({
        ...cp,
        songIds: cp.songIds.filter(sid => sid !== id)
      }));
      customPlaylistsRef.current = updatedCustom;
      setCustomPlaylists(updatedCustom);
      await saveCustomPlaylists(updatedCustom);

      if (stateRef.current.currentSong?.id === id) {
        if (Platform.OS === 'web') {
          await webAudioPlayer.unload();
        } else if (soundRef.current) {
          await soundRef.current.unloadAsync().catch(() => {});
          soundRef.current = null;
        }
        setSound(null);
        stateRef.current.currentSong = null;
        setCurrentSong(null);
        stateRef.current.isPlaying = false;
        setIsPlaying(false);
        stateRef.current.playbackStatus = null;
        setPlaybackStatus(null);
        lastValidPositionRef.current = { songId: '', positionMs: 0 };
      }
    } catch (error) {
      console.error("Error deleting song file", error);
    }
  };

  const deleteSongsBulk = async (ids: string[]) => {
    try {
      const currentPlaylist = stateRef.current.playlist;
      const remaining = currentPlaylist.filter(s => !ids.includes(s.id));
      const deleted = currentPlaylist.filter(s => ids.includes(s.id));

      for (const song of deleted) {
        try {
          if (Platform.OS === 'web') {
            if (song.uri && song.uri.startsWith('blob:')) {
              try { URL.revokeObjectURL(song.uri); } catch (_) {}
            }
            await webAudioStorage.deleteAudio(song.id);
          } else {
            await FileSystem.deleteAsync(song.uri, { idempotent: true }).catch(() => {});
          }
        } catch (error) {
          console.error("Error deleting song file", error);
        }
      }

      await commitPlaylist(remaining, true);

      const updatedCustom = customPlaylistsRef.current.map(cp => ({
        ...cp,
        songIds: cp.songIds.filter(sid => !ids.includes(sid))
      }));
      customPlaylistsRef.current = updatedCustom;
      setCustomPlaylists(updatedCustom);
      await saveCustomPlaylists(updatedCustom);

      if (stateRef.current.currentSong && ids.includes(stateRef.current.currentSong.id)) {
        if (Platform.OS === 'web') {
          await webAudioPlayer.unload();
        } else if (soundRef.current) {
          await soundRef.current.unloadAsync().catch(() => {});
          soundRef.current = null;
        }
        setSound(null);
        stateRef.current.currentSong = null;
        setCurrentSong(null);
        stateRef.current.isPlaying = false;
        setIsPlaying(false);
        stateRef.current.playbackStatus = null;
        setPlaybackStatus(null);
        lastValidPositionRef.current = { songId: '', positionMs: 0 };
      }
    } catch (error) {
      console.error("Error deleting song files", error);
    }
  };

  const toggleFavorite = async (id: string) => {
    const updatedPlaylist = stateRef.current.playlist.map(s =>
      s.id === id ? { ...s, isFavorite: !s.isFavorite } : s
    );
    await commitPlaylist(updatedPlaylist, true);
    if (stateRef.current.currentSong?.id === id) {
      const nextCur = { ...stateRef.current.currentSong, isFavorite: !stateRef.current.currentSong.isFavorite };
      stateRef.current.currentSong = nextCur;
      setCurrentSong(nextCur);
    }
  };

  const setFavoritesBulk = async (ids: string[], status: boolean) => {
    const updatedPlaylist = stateRef.current.playlist.map(s =>
      ids.includes(s.id) ? { ...s, isFavorite: status } : s
    );
    await commitPlaylist(updatedPlaylist, true);
    if (stateRef.current.currentSong && ids.includes(stateRef.current.currentSong.id)) {
      const nextCur = { ...stateRef.current.currentSong, isFavorite: status };
      stateRef.current.currentSong = nextCur;
      setCurrentSong(nextCur);
    }
  };

  const toggleShuffle = () => {
    const next = !stateRef.current.isShuffle;
    stateRef.current.isShuffle = next;
    setIsShuffle(next);
  };

  const toggleRepeat = () => {
    const modes: RepeatMode[] = ["none", "all", "one"];
    const nextMode = modes[(modes.indexOf(stateRef.current.repeatMode) + 1) % modes.length];
    stateRef.current.repeatMode = nextMode;
    setRepeatMode(nextMode);
  };

  const seek = async (position: number) => {
    const activeSong = stateRef.current.currentSong;
    if (activeSong) {
      lastValidPositionRef.current = { songId: activeSong.id, positionMs: position };
    }
    setPlaybackStatus((prev: any) => {
      const next = prev ? { ...prev, positionMillis: position } : { positionMillis: position, durationMillis: 0 };
      stateRef.current.playbackStatus = next;
      return next;
    });
    if (Platform.OS === 'web') {
      await webAudioPlayer.seek(position);
      return;
    }
    if (soundRef.current) {
      await soundRef.current.setPositionAsync(position).catch(() => {});
    }
  };

  const createCustomPlaylist = async (name: string, songIds: string[]) => {
    const newPlaylist: CustomPlaylist = {
      id: generateUniqueId('pl'),
      name,
      songIds
    };
    const updated = [...customPlaylistsRef.current, newPlaylist];
    customPlaylistsRef.current = updated;
    setCustomPlaylists(updated);
    await saveCustomPlaylists(updated);
  };

  const deleteCustomPlaylist = async (id: string) => {
    const updated = customPlaylistsRef.current.filter(cp => cp.id !== id);
    customPlaylistsRef.current = updated;
    setCustomPlaylists(updated);
    await saveCustomPlaylists(updated);
  };

  const reorderSongs = async (oldIndex: number, newIndex: number) => {
    const updated = [...stateRef.current.playlist];
    const [moved] = updated.splice(oldIndex, 1);
    updated.splice(newIndex, 0, moved);
    isCustomQueueRef.current = false;
    await commitPlaylist(updated, true);
  };

  const updatePlaylistOrder = async (newPlaylist: Song[]) => {
    isCustomQueueRef.current = false;
    await commitPlaylist(newPlaylist, true);
  };

  const updateCustomPlaylistOrder = async (playlistId: string, newSongIds: string[]) => {
    const updated = customPlaylistsRef.current.map(cp =>
      cp.id === playlistId ? { ...cp, songIds: newSongIds } : cp
    );
    customPlaylistsRef.current = updated;
    setCustomPlaylists(updated);
    await saveCustomPlaylists(updated);
  };

  const removeSongsFromCustomPlaylist = async (playlistId: string, songIds: string[]) => {
    const updated = customPlaylistsRef.current.map(cp =>
      cp.id === playlistId ? { ...cp, songIds: cp.songIds.filter(id => !songIds.includes(id)) } : cp
    );
    customPlaylistsRef.current = updated;
    setCustomPlaylists(updated);
    await saveCustomPlaylists(updated);
  };

  actionsRef.current = {
    playSong,
    pauseSong,
    resumeSong,
    nextSong,
    previousSong,
    seek,
    handleSongFinished,
  };

  const audioContextValue = useMemo(() => ({
    playlist,
    customPlaylists,
    currentSong,
    isPlaying,
    playbackStatus,
    isShuffle,
    repeatMode,
    downloadTasks,
    startBackgroundDownload,
    dismissDownloadTask,
    retryDownloadTask,
    importSongs,
    downloadFromYoutube,
    playSong,
    pauseSong,
    resumeSong,
    nextSong,
    previousSong,
    deleteSong,
    deleteSongsBulk,
    toggleFavorite,
    setFavoritesBulk,
    toggleShuffle,
    toggleRepeat,
    seek,
    createCustomPlaylist,
    deleteCustomPlaylist,
    updateCustomPlaylistOrder,
    removeSongsFromCustomPlaylist,
    reorderSongs,
    updatePlaylistOrder,
  }), [
    playlist,
    customPlaylists,
    currentSong,
    isPlaying,
    isShuffle,
    repeatMode,
    downloadTasks,
  ]);

  return (
    <AudioContext.Provider value={audioContextValue}>
      <PlaybackStatusContext.Provider value={playbackStatus}>
        {children}
      </PlaybackStatusContext.Provider>
    </AudioContext.Provider>
  );
};

export const useAudio = () => {
  const context = useContext(AudioContext);
  if (!context) {
    throw new Error("useAudio must be used within an AudioProvider");
  }
  return context;
};
