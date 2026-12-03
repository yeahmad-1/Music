import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View,
  StyleSheet,
  Image,
  TouchableOpacity,
  Linking,
  PanResponder,
  Platform,
  Animated,
  Easing,
  useWindowDimensions,
  ScrollView,
} from 'react-native';
import { IconButton, Text, Surface, useTheme } from 'react-native-paper';
import { useFocusEffect } from '@react-navigation/native';
import { useAudio, usePlaybackStatus } from '../context/AudioContext';
import { adService, WheelAdConfig, normalizeTargetUrl } from '../services/AdService';
import { YoutubeService } from '../services/YoutubeService';

const WEB_SPIN_STYLE_ID = 'offline-music-ad-wheel-spin-keyframes';

function ensureWebSpinStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(WEB_SPIN_STYLE_ID)) return;
  const styleEl = document.createElement('style');
  styleEl.id = WEB_SPIN_STYLE_ID;
  styleEl.textContent = `
    @keyframes offlineMusicAdWheelSpin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
  `;
  document.head.appendChild(styleEl);
}

const PlayerScreen = () => {
  const {
    currentSong, isPlaying, pauseSong, resumeSong,
    nextSong, previousSong, toggleFavorite,
    isShuffle, toggleShuffle, repeatMode, toggleRepeat,
    seek
  } = useAudio();
  const playbackStatus = usePlaybackStatus();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const theme = useTheme();
  const [adConfig, setAdConfig] = useState<WheelAdConfig | null>(null);
  // Progressive image loading stage: direct -> backend proxy (CORS/og:image) -> app icon fallback
  const [imgStage, setImgStage] = useState<'direct' | 'proxy' | 'failed'>('direct');

  // Native smooth continuous wheel spin animation
  const spinAnim = useRef(new Animated.Value(0)).current;
  const spinValueRef = useRef(0);
  const spinLoopRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') {
      ensureWebSpinStyles();
    }
    adService.getAdConfig().then((cfg) => {
      setAdConfig(cfg);
    });
    const unsubscribe = adService.subscribe((cfg) => {
      setAdConfig(cfg);
      setImgStage('direct');
    });
    return () => unsubscribe();
  }, []);

  useFocusEffect(
    useCallback(() => {
      adService.getAdConfig(true).then((cfg) => {
        setAdConfig(cfg);
      });
    }, [])
  );

  useEffect(() => {
    setImgStage('direct');
  }, [adConfig?.imageUrl]);

  const shouldSpin = Boolean(
    isPlaying &&
    currentSong &&
    (!adConfig?.enabled || adConfig?.spinEnabled !== false)
  );

  // Track native spin angle cleanly without snapping back to 0deg on pause
  useEffect(() => {
    if (Platform.OS === 'web') return;

    const listenerId = spinAnim.addListener(({ value }) => {
      spinValueRef.current = value % 1;
    });

    if (shouldSpin) {
      const startOffset = spinValueRef.current % 1;
      spinAnim.setValue(startOffset);
      spinLoopRef.current = Animated.loop(
        Animated.timing(spinAnim, {
          toValue: startOffset + 1,
          duration: 14000,
          easing: Easing.linear,
          useNativeDriver: true,
        })
      );
      spinLoopRef.current.start();
    } else {
      if (spinLoopRef.current) {
        spinLoopRef.current.stop();
        spinLoopRef.current = null;
      }
      spinAnim.stopAnimation((val) => {
        spinValueRef.current = val % 1;
      });
    }

    return () => {
      spinAnim.removeListener(listenerId);
      if (spinLoopRef.current) {
        spinLoopRef.current.stop();
        spinLoopRef.current = null;
      }
    };
  }, [shouldSpin]);

  const handleWheelPress = () => {
    if (adConfig && adConfig.enabled && adConfig.targetUrl) {
      const url = normalizeTargetUrl(adConfig.targetUrl);
      if (!url) return;
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const opened = window.open(url, '_blank', 'noopener,noreferrer');
        if (!opened) {
          Linking.openURL(url).catch((err) =>
            console.warn('Error opening sponsor link:', err)
          );
        }
      } else {
        Linking.openURL(url).catch((err) =>
          console.warn('Error opening sponsor link:', err)
        );
      }
    }
  };

  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubPositionMillis, setScrubPositionMillis] = useState<number | null>(null);
  const sliderWidthRef = useRef(0);
  const sliderPageXRef = useRef(0);
  const sliderViewRef = useRef<View>(null);
  const cleanupPointerListenersRef = useRef<(() => void) | null>(null);

  const durationMillis = playbackStatus?.durationMillis || 0;
  const currentPositionMillis = isScrubbing && scrubPositionMillis !== null
    ? scrubPositionMillis
    : (playbackStatus?.positionMillis || 0);

  const progressRatio = durationMillis > 0
    ? Math.min(Math.max(currentPositionMillis / durationMillis, 0), 1)
    : 0;

  useEffect(() => {
    return () => {
      if (cleanupPointerListenersRef.current) {
        cleanupPointerListenersRef.current();
      }
    };
  }, []);

  const getClientX = (evt: any): number => {
    if (evt.clientX !== undefined) return evt.clientX;
    if (evt.touches && evt.touches.length > 0) return evt.touches[0].clientX;
    if (evt.changedTouches && evt.changedTouches.length > 0) return evt.changedTouches[0].clientX;
    return 0;
  };

  const handlePointerDown = (e: any) => {
    if (Platform.OS !== 'web') return;
    const target = (e.currentTarget || sliderViewRef.current) as any;
    if (!target || durationMillis <= 0) return;

    const getTargetRect = () => {
      if (typeof target.getBoundingClientRect === 'function') {
        return target.getBoundingClientRect();
      }
      return null;
    };

    const initialRect = getTargetRect();
    if (!initialRect || initialRect.width <= 0) return;

    const updatePosition = (clientX: number, isFinal: boolean) => {
      const rect = getTargetRect() || initialRect;
      const width = rect.width;
      if (width <= 0) return;
      const clampedX = Math.max(0, Math.min(clientX - rect.left, width));
      const ratio = clampedX / width;
      const targetMillis = Math.round(ratio * durationMillis);

      if (isFinal) {
        setIsScrubbing(false);
        setScrubPositionMillis(null);
        seek(targetMillis);
      } else {
        setIsScrubbing(true);
        setScrubPositionMillis(targetMillis);
      }
    };

    if (e.stopPropagation) {
      try { e.stopPropagation(); } catch (_) {}
    }
    if (e.preventDefault) {
      try { e.preventDefault(); } catch (_) {}
    }

    const startX = getClientX(e);
    updatePosition(startX, false);

    const onPointerMove = (moveEvt: any) => {
      updatePosition(getClientX(moveEvt), false);
    };

    const onPointerUp = (upEvt: any) => {
      if (cleanupPointerListenersRef.current) {
        cleanupPointerListenersRef.current();
      }
      updatePosition(getClientX(upEvt), true);
    };

    const cleanup = () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        window.removeEventListener('mousemove', onPointerMove);
        window.removeEventListener('mouseup', onPointerUp);
        window.removeEventListener('touchmove', onPointerMove);
        window.removeEventListener('touchend', onPointerUp);
      }
      cleanupPointerListenersRef.current = null;
    };

    cleanupPointerListenersRef.current = cleanup;

    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      window.addEventListener('mousemove', onPointerMove);
      window.addEventListener('mouseup', onPointerUp);
      window.addEventListener('touchmove', onPointerMove, { passive: false });
      window.addEventListener('touchend', onPointerUp);
    }
  };

  const handleNativeSeek = (screenX: number, isFinal: boolean) => {
    const width = sliderWidthRef.current;
    if (width <= 0 || durationMillis <= 0) return;

    const pageX = sliderPageXRef.current;
    const touchX = screenX - pageX;
    const clampedX = Math.max(0, Math.min(touchX, width));
    const ratio = clampedX / width;
    const targetMillis = Math.round(ratio * durationMillis);

    if (isFinal) {
      setIsScrubbing(false);
      setScrubPositionMillis(null);
      seek(targetMillis);
    } else {
      setIsScrubbing(true);
      setScrubPositionMillis(targetMillis);
    }
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => Platform.OS !== 'web',
      onMoveShouldSetPanResponder: () => Platform.OS !== 'web',
      onPanResponderGrant: (evt, gestureState) => {
        if (sliderViewRef.current && (sliderViewRef.current as any).measure) {
          (sliderViewRef.current as any).measure((x: number, y: number, width: number, height: number, pageX: number) => {
            if (width) sliderWidthRef.current = width;
            if (pageX !== undefined) sliderPageXRef.current = pageX;
          });
        }
        const startX = gestureState.x0 || evt.nativeEvent.pageX;
        handleNativeSeek(startX, false);
      },
      onPanResponderMove: (evt, gestureState) => {
        handleNativeSeek(gestureState.moveX, false);
      },
      onPanResponderRelease: (evt, gestureState) => {
        handleNativeSeek(gestureState.moveX || evt.nativeEvent.pageX, true);
      },
      onPanResponderTerminate: () => {
        setIsScrubbing(false);
        setScrubPositionMillis(null);
      },
    })
  ).current;

  const formatTime = (millis: number) => {
    if (!millis || millis < 0) return "0:00";
    const totalSeconds = Math.floor(millis / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
  };

  if (!currentSong) {
    return (
      <View style={[styles.emptyContainer, { backgroundColor: theme.colors.background }]}>
        <Text variant="headlineSmall" style={{ color: theme.colors.onSurface }}>No song selected</Text>
      </View>
    );
  }

  // Responsive circular wheel sizing so controls fit comfortably on all screens
  const wheelSize = Math.min(256, Math.max(185, Math.round(Math.min(windowWidth * 0.62, windowHeight * 0.34))));
  const innerDiscSize = wheelSize - 8;
  const hasActiveAdImage = Boolean(adConfig?.enabled && adConfig?.imageUrl && imgStage !== 'failed');
  const resolvedAdUri = hasActiveAdImage
    ? (imgStage === 'proxy' && adConfig!.imageUrl.startsWith('http')
        ? YoutubeService.getImageProxyUrl(adConfig!.imageUrl)
        : adConfig!.imageUrl)
    : null;
  const isClickableAd = Boolean(adConfig?.enabled && adConfig?.targetUrl);
  const imageFit = adConfig?.imageFit === 'contain' ? 'contain' : 'cover';

  const handleImageError = () => {
    if (imgStage === 'direct' && adConfig?.imageUrl?.startsWith('http')) {
      setImgStage('proxy');
    } else {
      setImgStage('failed');
    }
  };

  const nativeRotateInterpolate = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  const wheelRotationStyle: any = Platform.OS === 'web'
    ? (adConfig?.enabled && adConfig?.spinEnabled === false
        ? {}
        : {
            animationName: 'offlineMusicAdWheelSpin',
            animationDuration: '14s',
            animationTimingFunction: 'linear',
            animationIterationCount: 'infinite',
            animationPlayState: shouldSpin ? 'running' : 'paused',
          })
    : {
        transform: [{ rotate: nativeRotateInterpolate }],
      };

  const WheelDiscContainer = Platform.OS === 'web' ? View : Animated.View;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.background }}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.innerWrapper}>
        {/* Revolving Wheel / Album Disc */}
        <TouchableOpacity
          activeOpacity={isClickableAd ? 0.85 : 1}
          disabled={!isClickableAd}
          onPress={handleWheelPress}
          style={(Platform.OS === 'web' && isClickableAd ? { cursor: 'pointer' } : undefined) as any}
        >
          <Surface
            style={[
              styles.surface,
              {
                width: wheelSize,
                height: wheelSize,
                borderRadius: wheelSize / 2,
                backgroundColor: theme.dark ? '#0F3460' : '#FFF0F3',
                borderColor: adConfig?.enabled ? theme.colors.secondary : theme.colors.primary,
                borderWidth: 3.5,
                shadowColor: adConfig?.enabled ? theme.colors.secondary : theme.colors.primary,
                shadowOffset: { width: 0, height: 0 },
                shadowOpacity: theme.dark ? 0.75 : 0.3,
                shadowRadius: 18,
              },
            ]}
            elevation={5}
          >
            <WheelDiscContainer
              style={[
                {
                  width: innerDiscSize,
                  height: innerDiscSize,
                  borderRadius: innerDiscSize / 2,
                  overflow: 'hidden',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: adConfig?.enabled && imageFit === 'contain'
                    ? (theme.dark ? '#111827' : '#FFFFFF')
                    : 'transparent',
                },
                wheelRotationStyle,
              ]}
            >
              {resolvedAdUri ? (
                Platform.OS === 'web' ? (
                  <img
                    src={resolvedAdUri}
                    alt={adConfig?.sponsorName || 'Sponsored Ad'}
                    referrerPolicy="no-referrer"
                    onError={handleImageError}
                    draggable={false}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: imageFit,
                      borderRadius: '50%',
                      display: 'block',
                      userSelect: 'none',
                      pointerEvents: 'none',
                    }}
                  />
                ) : (
                  <Image
                    source={{ uri: resolvedAdUri }}
                    style={{
                      width: innerDiscSize,
                      height: innerDiscSize,
                      borderRadius: innerDiscSize / 2,
                    }}
                    resizeMode={imageFit}
                    onError={handleImageError}
                  />
                )
              ) : (
                <Image
                  source={require('../../assets/icon.png')}
                  style={{
                    width: innerDiscSize,
                    height: innerDiscSize,
                    borderRadius: innerDiscSize / 2,
                  }}
                  resizeMode="cover"
                />
              )}
            </WheelDiscContainer>
          </Surface>
        </TouchableOpacity>

        {/* Clean Sponsored Pill Badge placed below wheel without overlap */}
        {adConfig?.enabled ? (
          <TouchableOpacity
            onPress={handleWheelPress}
            disabled={!isClickableAd}
            activeOpacity={isClickableAd ? 0.75 : 1}
            style={[
              styles.sponsorBadge,
              {
                backgroundColor: theme.colors.secondaryContainer,
                borderColor: theme.colors.secondary,
              },
              (Platform.OS === 'web' && isClickableAd ? { cursor: 'pointer' } : undefined) as any,
            ]}
          >
            <Text
              variant="labelSmall"
              style={{
                color: theme.colors.secondary,
                fontWeight: 'bold',
                letterSpacing: 1,
              }}
            >
              {adConfig.sponsorName
                ? `SPONSORED • ${adConfig.sponsorName.toUpperCase()}${isClickableAd ? ' ↗' : ''}`
                : `SPONSORED${isClickableAd ? ' ↗' : ''}`}
            </Text>
          </TouchableOpacity>
        ) : (
          <View style={{ height: 18 }} />
        )}

        <View style={styles.infoContainer}>
          <View style={{ flex: 1 }}>
            <Text
              variant="headlineMedium"
              numberOfLines={2}
              ellipsizeMode="tail"
              style={[styles.songName, { color: theme.colors.onSurface }]}
            >
              {currentSong.name}
            </Text>
            <Text
              variant="labelLarge"
              style={{
                color: theme.colors.secondary,
                textAlign: 'center',
                marginTop: 5,
                fontWeight: 'bold',
              }}
            >
              {theme.dark ? 'NIGHT DRIVE' : 'DAWN MELODY'}
            </Text>
          </View>
          <IconButton
            icon={currentSong.isFavorite ? 'heart' : 'heart-outline'}
            iconColor={currentSong.isFavorite ? theme.colors.primary : theme.colors.onSurface}
            onPress={() => toggleFavorite(currentSong.id)}
          />
        </View>

        <View style={styles.progressContainer}>
          <View
            ref={sliderViewRef}
            style={[
              styles.sliderTouchArea,
              (Platform.OS === 'web'
                ? { cursor: 'pointer', touchAction: 'none', userSelect: 'none' }
                : {}) as any,
            ]}
            onLayout={(e) => {
              const w = e.nativeEvent.layout.width;
              sliderWidthRef.current = w;
              if (sliderViewRef.current && (sliderViewRef.current as any).measure) {
                (sliderViewRef.current as any).measure((x: number, y: number, width: number, height: number, pageX: number) => {
                  if (pageX !== undefined) sliderPageXRef.current = pageX;
                  if (width) sliderWidthRef.current = width;
                });
              }
            }}
            {...(Platform.OS !== 'web' ? panResponder.panHandlers : {})}
            {...(Platform.OS === 'web' ? { onPointerDown: handlePointerDown } : ({} as any))}
          >
            <View
              pointerEvents="none"
              style={[styles.sliderTrack, { backgroundColor: theme.dark ? '#333A4D' : '#E0E0E0' }]}
            >
              <View
                pointerEvents="none"
                style={[
                  styles.sliderFill,
                  {
                    width: `${progressRatio * 100}%`,
                    backgroundColor: theme.colors.primary,
                  },
                ]}
              />
            </View>

            <View
              pointerEvents="none"
              style={[
                styles.sliderThumb,
                {
                  left: `${progressRatio * 100}%`,
                  backgroundColor: theme.colors.primary,
                  borderColor: '#FFFFFF',
                  transform: [
                    { translateX: -10 },
                    { scale: isScrubbing ? 1.25 : 1 }
                  ],
                },
              ]}
            />
          </View>

          <View style={styles.timeContainer}>
            <Text
              variant="labelSmall"
              style={{
                color: isScrubbing ? theme.colors.primary : theme.colors.onSurfaceVariant,
                fontWeight: isScrubbing ? 'bold' : 'normal',
              }}
            >
              {formatTime(currentPositionMillis)}
            </Text>
            <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
              {formatTime(durationMillis)}
            </Text>
          </View>
        </View>

        <View style={styles.utilityControls}>
          <IconButton
            icon={isShuffle ? 'shuffle-variant' : 'shuffle-disabled'}
            iconColor={isShuffle ? theme.colors.secondary : theme.colors.onSurfaceVariant}
            onPress={toggleShuffle}
          />
          <IconButton
            icon={repeatMode === 'one' ? 'repeat-once' : repeatMode === 'all' ? 'repeat' : 'repeat-off'}
            iconColor={repeatMode !== 'none' ? theme.colors.secondary : theme.colors.onSurfaceVariant}
            onPress={toggleRepeat}
          />
        </View>

        <View style={styles.controls}>
          <IconButton
            icon="skip-backward-outline"
            size={36}
            iconColor={theme.colors.onSurface}
            onPress={previousSong}
          />
          <Surface style={[styles.playButtonSurface, { backgroundColor: theme.colors.primary }]} elevation={5}>
            <IconButton
              icon={isPlaying ? 'pause' : 'play'}
              size={52}
              iconColor="#FFFFFF"
              onPress={isPlaying ? pauseSong : resumeSong}
            />
          </Surface>
          <IconButton
            icon="skip-forward-outline"
            size={36}
            iconColor={theme.colors.onSurface}
            onPress={nextSong}
          />
        </View>
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 30,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 24,
    paddingHorizontal: 24,
  },
  innerWrapper: {
    width: '100%',
    maxWidth: 480,
    alignItems: 'center',
  },
  surface: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  sponsorBadge: {
    marginTop: 14,
    marginBottom: 18,
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: 16,
    borderWidth: 1,
  },
  infoContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 28,
    width: '100%',
  },
  songName: {
    textAlign: 'center',
    fontWeight: '900',
    letterSpacing: -0.5,
  },
  progressContainer: {
    width: '100%',
    marginBottom: 24,
  },
  sliderTouchArea: {
    height: 36,
    justifyContent: 'center',
    position: 'relative',
  },
  sliderTrack: {
    height: 6,
    borderRadius: 3,
    width: '100%',
    overflow: 'hidden',
  },
  sliderFill: {
    height: '100%',
    borderRadius: 3,
  },
  sliderThumb: {
    position: 'absolute',
    top: 8,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 3,
  },
  timeContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  utilityControls: {
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    width: '100%',
    marginBottom: 20,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
  },
  playButtonSurface: {
    borderRadius: 40,
    marginHorizontal: 36,
  }
});

export default PlayerScreen;
