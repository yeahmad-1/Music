import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Alert,
  Image,
  TouchableOpacity,
  Linking,
  Platform,
  ActivityIndicator,
} from 'react-native';
import {
  Text,
  Switch,
  Divider,
  useTheme,
  Button,
  TextInput,
  Dialog,
  Portal,
  IconButton,
  Card,
  SegmentedButtons,
} from 'react-native-paper';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import {
  adService,
  WheelAdConfig,
  defaultAdConfig,
  normalizeImageUrl,
  normalizeTargetUrl,
  processUploadedAdImageOnWeb,
} from '../services/AdService';
import { keepAliveService, KeepAliveConfig } from '../services/KeepAliveService';
import { YoutubeService } from '../services/YoutubeService';

const SettingsScreen = ({ route }: any) => {
  const theme = useTheme();
  const toggleTheme = route?.params?.toggleTheme;
  const isDarkMode = theme.dark;

  // Owner Admin States (session-sticky so returning to Settings stays unlocked)
  const [isOwnerUnlocked, setIsOwnerUnlocked] = useState<boolean>(() => adService.isSessionUnlocked());
  const [pinDialogVisible, setPinDialogVisible] = useState(false);
  const [changePinDialogVisible, setChangePinDialogVisible] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  // Ad Configuration States
  const [adConfig, setAdConfig] = useState<WheelAdConfig>(defaultAdConfig);
  const [urlInputText, setUrlInputText] = useState<string>('');
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [isSavingAds, setIsSavingAds] = useState(false);
  const [isPickingImage, setIsPickingImage] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewStage, setPreviewStage] = useState<'direct' | 'proxy' | 'failed'>('direct');
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isSyncingRemote, setIsSyncingRemote] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [suggestedJsonUrl, setSuggestedJsonUrl] = useState<string | null>(null);
  const [isPreviewSpinning, setIsPreviewSpinning] = useState(true);

  const webFileInputRef = useRef<HTMLInputElement | null>(null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextSubRef = useRef<boolean>(false);
  const adConfigRef = useRef<WheelAdConfig>(adConfig);
  adConfigRef.current = adConfig;

  // Server Keep-Alive States
  const [keepAliveConfig, setKeepAliveConfig] = useState<KeepAliveConfig>(keepAliveService.getConfig());
  const [isPingingNow, setIsPingingNow] = useState(false);
  const [pingFeedback, setPingFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      if (!document.getElementById('offline-music-ad-wheel-spin-keyframes')) {
        const styleEl = document.createElement('style');
        styleEl.id = 'offline-music-ad-wheel-spin-keyframes';
        styleEl.textContent = `
          @keyframes offlineMusicAdWheelSpin {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
          }
        `;
        document.head.appendChild(styleEl);
      }
    }

    adService.getAdConfig(true).then((config) => {
      setAdConfig(config);
      setUrlInputText(config.imageUrl?.startsWith('data:image/') ? '' : (config.imageUrl || ''));
    });

    keepAliveService.init().then((cfg) => {
      setKeepAliveConfig({ ...cfg });
    });

    const unsubscribeKeepAlive = keepAliveService.subscribe((cfg) => {
      setKeepAliveConfig({ ...cfg });
    });
    const unsubscribeAds = adService.subscribe((cfg) => {
      if (suppressNextSubRef.current) {
        suppressNextSubRef.current = false;
        return;
      }
      setAdConfig(cfg);
      if (!cfg.imageUrl?.startsWith('data:image/')) {
        setUrlInputText(cfg.imageUrl || '');
      }
    });

    return () => {
      unsubscribeKeepAlive();
      unsubscribeAds();
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setPreviewStage('direct');
    setPreviewError(null);
  }, [adConfig.imageUrl]);

  const showSaveConfirmation = (msg: string) => {
    setSaveSuccessMsg(msg);
    setTimeout(() => {
      setSaveSuccessMsg((cur) => (cur === msg ? null : cur));
    }, 4000);
  };

  const persistAdConfigNow = async (nextConfig: WheelAdConfig, customMessage?: string) => {
    setIsSavingAds(true);
    try {
      const saved = await adService.saveAdConfig(nextConfig);
      setAdConfig(saved);
      if (customMessage) {
        showSaveConfirmation(customMessage);
      } else {
        showSaveConfirmation(
          saved.syncedToServer
            ? '✓ Saved & synced universally to all devices!'
            : '✓ Saved locally (will sync when server is reachable)'
        );
      }
    } finally {
      setIsSavingAds(false);
    }
  };

  const scheduleAutoSave = (nextConfig: WheelAdConfig) => {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      suppressNextSubRef.current = true;
      adService.saveAdConfig(nextConfig).catch(() => {}).finally(() => {
        suppressNextSubRef.current = false;
      });
    }, 900);
  };

  const handleVerifyPin = async () => {
    const isValid = await adService.verifyPin(pinInput);
    if (isValid) {
      setIsOwnerUnlocked(true);
      setPinDialogVisible(false);
      setPinInput('');
      setPinError(null);
    } else {
      setPinError('Incorrect Owner PIN. Default PIN is 1994.');
    }
  };

  const handleLockDashboard = () => {
    adService.setSessionUnlocked(false);
    setIsOwnerUnlocked(false);
  };

  const handleChangePin = async () => {
    if (newPinInput.trim().length >= 4) {
      await adService.setCustomPin(newPinInput.trim());
      setChangePinDialogVisible(false);
      setNewPinInput('');
      Alert.alert('Success', 'Owner PIN updated successfully.');
    } else {
      Alert.alert('Error', 'PIN must be at least 4 characters.');
    }
  };

  const processAndApplyWebBlob = async (blob: Blob) => {
    setIsPickingImage(true);
    setPreviewError(null);
    try {
      const optimizedDataUri = await processUploadedAdImageOnWeb(blob);
      const nextConfig: WheelAdConfig = {
        ...adConfigRef.current,
        enabled: true, // Auto-enable wheel ad immediately upon upload
        imageUrl: optimizedDataUri,
      };
      setUrlInputText('');
      setAdConfig(nextConfig);
      await persistAdConfigNow(
        nextConfig,
        '✓ Image uploaded, Wheel Ad enabled & synced!'
      );
    } catch (err: any) {
      Alert.alert('Upload Error', err?.message || 'Could not process image file.');
    } finally {
      setIsPickingImage(false);
    }
  };

  const handlePickAdImage = async () => {
    if (Platform.OS === 'web' && webFileInputRef.current) {
      webFileInputRef.current.value = '';
      webFileInputRef.current.click();
      return;
    }

    try {
      setIsPickingImage(true);
      setPreviewError(null);
      const result = await DocumentPicker.getDocumentAsync({
        type: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) {
        setIsPickingImage(false);
        return;
      }

      const asset = result.assets[0];

      if (Platform.OS === 'web') {
        const blob = (asset as any).file instanceof Blob
          ? (asset as any).file
          : await fetch(asset.uri).then(r => r.blob());
        await processAndApplyWebBlob(blob);
      } else {
        let finalUri = asset.uri;
        try {
          const base64 = await FileSystem.readAsStringAsync(asset.uri, {
            encoding: 'base64',
          });
          const mime = asset.mimeType || 'image/png';
          finalUri = `data:${mime};base64,${base64}`;
        } catch (_) {}

        const nextConfig: WheelAdConfig = {
          ...adConfigRef.current,
          enabled: true,
          imageUrl: finalUri,
        };
        setUrlInputText('');
        setAdConfig(nextConfig);
        await persistAdConfigNow(nextConfig, '✓ Image uploaded, Wheel Ad enabled & synced!');
        setIsPickingImage(false);
      }
    } catch (err: any) {
      console.error('Error picking ad image:', err);
      Alert.alert('Upload Error', err?.message || 'Could not pick image file.');
      setIsPickingImage(false);
    }
  };

  const handleWebInputFileChange = async (e: any) => {
    const file: File | undefined = e?.target?.files?.[0];
    if (!file) return;
    await processAndApplyWebBlob(file);
  };

  const handleImageUrlTyping = (text: string) => {
    setUrlInputText(text);
    setPreviewError(null);
    const trimmed = text.trim();

    if (trimmed.endsWith('.json') || trimmed.includes('/ads.json') || trimmed.includes('gist.github')) {
      setSuggestedJsonUrl(trimmed);
    } else {
      setSuggestedJsonUrl(null);
    }

    // Do not force-rewrite while typing if incomplete; apply normalized version cleanly once valid URL or empty
    if (!trimmed) {
      const next = { ...adConfigRef.current, imageUrl: '' };
      setAdConfig(next);
      scheduleAutoSave(next);
    } else if (/^https?:\/\//i.test(trimmed)) {
      const normalized = normalizeImageUrl(trimmed);
      const next = { ...adConfigRef.current, imageUrl: normalized };
      setAdConfig(next);
      scheduleAutoSave(next);
    }
  };

  const handleApplyPastedUrlNow = async () => {
    const trimmed = urlInputText.trim();
    if (!trimmed) return;
    const withProto = trimmed.startsWith('http') || trimmed.startsWith('data:')
      ? trimmed
      : `https://${trimmed}`;
    const normalized = normalizeImageUrl(withProto);
    setUrlInputText(normalized);
    setPreviewStage('direct');
    setPreviewError(null);
    const next: WheelAdConfig = {
      ...adConfigRef.current,
      enabled: true,
      imageUrl: normalized,
    };
    setAdConfig(next);
    await persistAdConfigNow(next, '✓ Image link applied, Wheel Ad enabled & synced!');
  };

  const handleSyncRemoteNow = async () => {
    if (!adConfig.remoteConfigUrl?.trim()) {
      setSyncFeedback('Error: Please enter a Remote Sync Config URL first.');
      return;
    }
    setIsSyncingRemote(true);
    setSyncFeedback(null);
    try {
      const result = await adService.syncRemoteConfig(adConfig.remoteConfigUrl.trim());
      if (result.success && result.config) {
        setAdConfig(result.config);
        setUrlInputText(result.config.imageUrl?.startsWith('data:image/') ? '' : (result.config.imageUrl || ''));
        setPreviewError(null);
        setSyncFeedback('✓ Successfully synced ad config from remote URL!');
        setTimeout(() => setSyncFeedback(null), 4000);
      } else {
        setSyncFeedback(`✗ Sync failed: ${result.error || 'Unknown error'}`);
      }
    } catch (e: any) {
      setSyncFeedback(`✗ Sync error: ${e?.message || 'Failed'}`);
    } finally {
      setIsSyncingRemote(false);
    }
  };

  const handleTestDestinationLink = () => {
    if (!adConfig.targetUrl?.trim()) {
      Alert.alert('No Link', 'Please enter a Sponsor Destination URL first.');
      return;
    }
    const target = normalizeTargetUrl(adConfig.targetUrl);
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(target, '_blank', 'noopener,noreferrer');
    } else {
      Linking.openURL(target).catch(err => {
        Alert.alert('Link Error', `Could not open URL: ${err?.message || target}`);
      });
    }
  };

  const handleSaveAdConfig = async () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const toSave: WheelAdConfig = {
      ...adConfig,
      imageUrl: urlInputText.trim()
        ? normalizeImageUrl(
            urlInputText.trim().startsWith('http') || urlInputText.trim().startsWith('data:')
              ? urlInputText.trim()
              : `https://${urlInputText.trim()}`
          )
        : adConfig.imageUrl,
    };
    await persistAdConfigNow(toSave);
  };

  const handleManualPing = async () => {
    if (!keepAliveConfig.serverUrl.trim()) return;
    setIsPingingNow(true);
    setPingFeedback(null);
    try {
      const result = await keepAliveService.sendPing();
      setPingFeedback(result.message);
    } catch (e: any) {
      setPingFeedback(`Error: ${e?.message || 'Failed'}`);
    } finally {
      setIsPingingNow(false);
    }
  };

  const handleSaveKeepAlive = async () => {
    const updated = await keepAliveService.updateConfig({
      serverUrl: keepAliveConfig.serverUrl.trim(),
      enabled: keepAliveConfig.enabled,
    });
    setKeepAliveConfig(updated);
    setPingFeedback('✓ Keep-Alive configuration saved & synced! Server is pinged every 4 minutes.');
    setTimeout(() => setPingFeedback(null), 4000);
  };

  const isUploadedDataUri = Boolean(adConfig.imageUrl?.startsWith('data:image/'));
  const resolvedPreviewUri = adConfig.imageUrl && previewStage !== 'failed'
    ? (previewStage === 'proxy' && adConfig.imageUrl.startsWith('http')
        ? YoutubeService.getImageProxyUrl(adConfig.imageUrl)
        : adConfig.imageUrl)
    : null;
  const previewImageFit = adConfig.imageFit === 'contain' ? 'contain' : 'cover';

  const handlePreviewError = () => {
    if (previewStage === 'direct' && adConfig.imageUrl?.startsWith('http')) {
      setPreviewStage('proxy');
      setPreviewLoading(true);
    } else {
      setPreviewLoading(false);
      setPreviewStage('failed');
      setPreviewError('Could not load image from this URL. Try uploading from device instead.');
    }
  };

  // Drag-and-drop web props
  const webDropZoneProps: any = Platform.OS === 'web'
    ? {
        onDragOver: (e: any) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingFile(true);
        },
        onDragLeave: (e: any) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingFile(false);
        },
        onDrop: async (e: any) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingFile(false);
          const droppedFile = e.dataTransfer?.files?.[0];
          if (droppedFile && droppedFile.type?.startsWith('image/')) {
            await processAndApplyWebBlob(droppedFile);
          } else if (droppedFile) {
            Alert.alert('Unsupported File', 'Please drop an image file (PNG, JPG, WebP, or GIF).');
          }
        },
      }
    : {};

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {Platform.OS === 'web' && (
        <input
          ref={webFileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleWebInputFileChange}
        />
      )}

      <ScrollView style={{ flex: 1 }}>
        {/* Appearance Section */}
        <View style={styles.section}>
          <Text variant="titleMedium" style={[styles.sectionTitle, { color: theme.colors.primary, letterSpacing: 1.2, textTransform: 'uppercase', fontSize: 14 }]}>
            Appearance
          </Text>
          <View style={styles.row}>
            <Text style={{ color: theme.colors.onSurface, fontSize: 16 }}>Dark Mode</Text>
            <Switch value={isDarkMode} onValueChange={toggleTheme} color={theme.colors.primary} />
          </View>
        </View>

        <Divider />

        {/* Server Keep-Alive Section */}
        <View style={styles.section}>
          <Text variant="titleMedium" style={[styles.sectionTitle, { color: theme.colors.primary, letterSpacing: 1.2, textTransform: 'uppercase', fontSize: 14 }]}>
            Server Keep-Alive Heartbeat
          </Text>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 12 }}>
            Automatically sends a lightweight heartbeat every 4 minutes and adjusts URLs automatically across localhost and live cloud hosting.
          </Text>

          <View style={[styles.row, { paddingVertical: 4 }]}>
            <Text style={{ color: theme.colors.onSurface, fontSize: 15, fontWeight: 'bold' }}>4-Minute Heartbeat Ping</Text>
            <Switch
              value={keepAliveConfig.enabled}
              onValueChange={async (val) => {
                const updated = await keepAliveService.updateConfig({ enabled: val });
                setKeepAliveConfig(updated);
              }}
              color={theme.colors.primary}
            />
          </View>

          <TextInput
            label="Server URL to Ping"
            placeholder="https://music-hlq1.onrender.com/ping"
            value={keepAliveConfig.serverUrl}
            onChangeText={(text) => setKeepAliveConfig({ ...keepAliveConfig, serverUrl: text })}
            mode="outlined"
            style={[styles.input, { marginTop: 8 }]}
            autoCapitalize="none"
            autoCorrect={false}
            activeOutlineColor={theme.colors.primary}
          />

          {keepAliveConfig.lastPingTime && (
            <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4, marginBottom: 8 }}>
              Last Ping: {new Date(keepAliveConfig.lastPingTime).toLocaleTimeString()} ({keepAliveConfig.lastPingStatus || 'Pending'})
            </Text>
          )}

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
            <Button
              mode="outlined"
              icon="radio-tower"
              onPress={handleManualPing}
              loading={isPingingNow}
              disabled={isPingingNow || !keepAliveConfig.serverUrl.trim()}
              textColor={theme.colors.primary}
              style={{ flex: 1 }}
            >
              Ping Now
            </Button>
            <Button
              mode="contained"
              icon="content-save"
              onPress={handleSaveKeepAlive}
              buttonColor={theme.colors.primary}
              style={{ flex: 1 }}
            >
              Save URL
            </Button>
          </View>

          {pingFeedback && (
            <Text variant="bodySmall" style={{ color: pingFeedback.startsWith('Failed') ? '#D32F2F' : '#4CAF50', marginTop: 8, fontWeight: 'bold' }}>
              {pingFeedback}
            </Text>
          )}
        </View>

        <Divider />

        {/* Owner & Ad Management Section */}
        <View style={styles.section}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <Text variant="titleMedium" style={[styles.sectionTitle, { color: theme.colors.primary, letterSpacing: 1.2, textTransform: 'uppercase', fontSize: 14, marginBottom: 0 }]}>
              App Owner & Wheel Ads
            </Text>
            {isOwnerUnlocked && (
              <IconButton
                icon="lock"
                size={20}
                iconColor={theme.colors.primary}
                onPress={handleLockDashboard}
              />
            )}
          </View>

          {!isOwnerUnlocked ? (
            <Card style={{ backgroundColor: theme.colors.surface, elevation: 1, padding: 8 }}>
              <Card.Content>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 14 }}>
                  Unlock to upload custom ad banners, customize wheel spin & framing, and sync ads universally across all devices.
                </Text>
                <Button
                  mode="contained"
                  icon="shield-key"
                  onPress={() => {
                    setPinError(null);
                    setPinDialogVisible(true);
                  }}
                  buttonColor={theme.colors.primary}
                >
                  Unlock Owner Dashboard
                </Button>
              </Card.Content>
            </Card>
          ) : (
            <Card style={{ backgroundColor: theme.colors.surface, elevation: 2, padding: 6 }}>
              <Card.Content>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
                  <IconButton icon="check-decagram" iconColor={theme.colors.secondary} size={24} style={{ margin: 0, marginRight: 8 }} />
                  <Text variant="titleSmall" style={{ color: theme.colors.secondary, fontWeight: 'bold' }}>
                    OWNER MODE ACTIVE (AUTO-SYNC ON)
                  </Text>
                </View>

                {/* Enable Wheel Ads Toggle */}
                <View style={[styles.row, { paddingVertical: 6 }]}>
                  <Text style={{ color: theme.colors.onSurface, fontWeight: 'bold' }}>Show Wheel Ad on Player</Text>
                  <Switch
                    value={adConfig.enabled}
                    onValueChange={async (val) => {
                      const next = { ...adConfig, enabled: val };
                      setAdConfig(next);
                      await persistAdConfigNow(next, val ? '✓ Wheel Ads enabled & synced!' : '✓ Wheel Ads hidden & synced');
                    }}
                    color={theme.colors.secondary}
                  />
                </View>

                {/* Spin Toggle */}
                <View style={[styles.row, { paddingVertical: 6 }]}>
                  <Text style={{ color: theme.colors.onSurface }}>Revolve / Spin Wheel While Playing</Text>
                  <Switch
                    value={adConfig.spinEnabled !== false}
                    onValueChange={async (val) => {
                      const next = { ...adConfig, spinEnabled: val };
                      setAdConfig(next);
                      await persistAdConfigNow(next);
                    }}
                    color={theme.colors.secondary}
                  />
                </View>

                {/* Framing Selector */}
                <View style={{ marginTop: 8, marginBottom: 14 }}>
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6 }}>
                    Wheel Image Framing
                  </Text>
                  <SegmentedButtons
                    value={previewImageFit}
                    onValueChange={async (val) => {
                      const nextFit = val === 'contain' ? 'contain' : 'cover';
                      const next: WheelAdConfig = { ...adConfig, imageFit: nextFit };
                      setAdConfig(next);
                      await persistAdConfigNow(next);
                    }}
                    buttons={[
                      { value: 'cover', label: 'Fill Circle', icon: 'circle' },
                      { value: 'contain', label: 'Fit Whole Logo', icon: 'fit-to-screen' },
                    ]}
                  />
                </View>

                {/* Interactive Live Revolving Wheel Preview */}
                <View style={[styles.previewContainer, {
                  backgroundColor: theme.dark ? '#0D1B2A' : '#F1F5F9',
                  borderColor: theme.dark ? '#1E293B' : '#E2E8F0',
                }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <Text variant="labelLarge" style={{ color: theme.colors.primary, fontWeight: '900', letterSpacing: 1.5, textTransform: 'uppercase', fontSize: 13 }}>
                      Live Ad Wheel Preview
                    </Text>
                    <View style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 6,
                      backgroundColor: adConfig.enabled ? '#10B98122' : '#EF444422',
                      borderWidth: 1,
                      borderColor: adConfig.enabled ? '#10B981' : '#EF4444',
                    }}>
                      <Text style={{ fontSize: 11, fontWeight: 'bold', color: adConfig.enabled ? '#10B981' : '#EF4444' }}>
                        {adConfig.enabled ? 'ACTIVE ON PLAYER' : 'HIDDEN'}
                      </Text>
                    </View>
                  </View>

                  <View style={{ alignItems: 'center', marginVertical: 10 }}>
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => setIsPreviewSpinning(prev => !prev)}
                      style={{
                        width: 176,
                        height: 176,
                        borderRadius: 88,
                        borderWidth: 3.5,
                        borderColor: adConfig.enabled ? theme.colors.secondary : (theme.dark ? '#334155' : '#CBD5E1'),
                        backgroundColor: theme.dark ? '#0F3460' : '#FFF0F3',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                        shadowColor: adConfig.enabled ? theme.colors.secondary : '#000',
                        shadowOffset: { width: 0, height: 0 },
                        shadowOpacity: adConfig.enabled ? (theme.dark ? 0.8 : 0.4) : 0.1,
                        shadowRadius: 14,
                        elevation: 4,
                      }}
                    >
                      <View
                        style={[
                          {
                            width: 168,
                            height: 168,
                            borderRadius: 84,
                            overflow: 'hidden',
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: previewImageFit === 'contain' ? (theme.dark ? '#111827' : '#FFFFFF') : 'transparent',
                          },
                          (Platform.OS === 'web' && adConfig.spinEnabled !== false
                            ? {
                                animationName: 'offlineMusicAdWheelSpin',
                                animationDuration: '14s',
                                animationTimingFunction: 'linear',
                                animationIterationCount: 'infinite',
                                animationPlayState: isPreviewSpinning ? 'running' : 'paused',
                              }
                            : {}) as any,
                        ]}
                      >
                        {resolvedPreviewUri ? (
                          Platform.OS === 'web' ? (
                            <img
                              src={resolvedPreviewUri}
                              alt="Ad Wheel Preview"
                              referrerPolicy="no-referrer"
                              onLoad={() => {
                                setPreviewLoading(false);
                                setPreviewError(null);
                              }}
                              onError={handlePreviewError}
                              style={{
                                width: '100%',
                                height: '100%',
                                objectFit: previewImageFit,
                                borderRadius: '50%',
                                display: 'block',
                              }}
                            />
                          ) : (
                            <Image
                              source={{ uri: resolvedPreviewUri }}
                              style={{ width: 168, height: 168, borderRadius: 84 }}
                              resizeMode={previewImageFit}
                              onLoadStart={() => setPreviewLoading(true)}
                              onLoad={() => {
                                setPreviewLoading(false);
                                setPreviewError(null);
                              }}
                              onError={handlePreviewError}
                            />
                          )
                        ) : (
                          <Image
                            source={require('../../assets/icon.png')}
                            style={{ width: 168, height: 168, borderRadius: 84, opacity: previewError ? 0.35 : 0.85 }}
                            resizeMode="cover"
                          />
                        )}
                      </View>

                      {previewLoading && (
                        <View style={{ position: 'absolute', backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 20, padding: 8 }}>
                          <ActivityIndicator size="small" color="#FFF" />
                        </View>
                      )}
                    </TouchableOpacity>

                    {Platform.OS === 'web' && adConfig.spinEnabled !== false && (
                      <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 6 }}>
                        Tap wheel preview to {isPreviewSpinning ? 'pause' : 'resume'} spin
                      </Text>
                    )}

                    {/* Status Message */}
                    {previewError ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8, paddingHorizontal: 8 }}>
                        <IconButton icon="alert-circle" iconColor="#EF4444" size={18} style={{ margin: 0 }} />
                        <Text variant="bodySmall" style={{ color: '#EF4444', fontWeight: 'bold', marginLeft: 4, flex: 1, textAlign: 'center' }}>
                          {previewError}
                        </Text>
                      </View>
                    ) : adConfig.imageUrl ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6 }}>
                        <IconButton icon="check-circle" iconColor="#10B981" size={18} style={{ margin: 0 }} />
                        <Text variant="bodySmall" style={{ color: '#10B981', fontWeight: 'bold', marginLeft: 4 }}>
                          {previewStage === 'proxy'
                            ? 'Image Loaded via Smart Proxy'
                            : isUploadedDataUri
                            ? 'Device Image Optimized & Ready'
                            : 'Image Loaded Successfully'}
                        </Text>
                      </View>
                    ) : (
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 6, fontStyle: 'italic' }}>
                        No custom ad image set (Default App Icon shown)
                      </Text>
                    )}

                    {/* Sponsor Badge Preview */}
                    <View style={{
                      marginTop: 8,
                      paddingHorizontal: 12,
                      paddingVertical: 3,
                      borderRadius: 12,
                      backgroundColor: theme.colors.secondaryContainer,
                      borderWidth: 1,
                      borderColor: theme.colors.secondary,
                      opacity: adConfig.enabled ? 1 : 0.5,
                    }}>
                      <Text variant="labelSmall" style={{ color: theme.colors.secondary, fontWeight: 'bold', letterSpacing: 1 }}>
                        {adConfig.sponsorName ? `SPONSORED • ${adConfig.sponsorName.toUpperCase()}` : 'SPONSORED'}
                      </Text>
                    </View>

                    {adConfig.targetUrl ? (
                      <TouchableOpacity
                        onPress={handleTestDestinationLink}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          marginTop: 10,
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 8,
                          backgroundColor: theme.dark ? '#1E293B' : '#E2E8F0',
                        }}
                      >
                        <IconButton icon="open-in-new" size={16} iconColor={theme.colors.primary} style={{ margin: 0 }} />
                        <Text variant="labelSmall" style={{ color: theme.colors.primary, fontWeight: 'bold', marginLeft: 2 }}>
                          Test Click Destination Link
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                </View>

                {/* Easy Upload Zone (1-Tap Photo Picker + Drag-and-Drop on Web) */}
                <View style={{ marginBottom: 14 }}>
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurface, fontWeight: 'bold', marginBottom: 8 }}>
                    1-Tap Ad Image Upload (Auto-Optimizes & Syncs)
                  </Text>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={handlePickAdImage}
                    disabled={isPickingImage}
                    {...webDropZoneProps}
                    style={[
                      styles.dropZone,
                      {
                        borderColor: isDraggingFile ? theme.colors.primary : theme.colors.secondary,
                        backgroundColor: isDraggingFile
                          ? (theme.dark ? '#1E3A5F' : '#FCE4EC')
                          : (theme.dark ? '#0D1B2A' : '#F8FAFC'),
                      },
                    ]}
                  >
                    {isPickingImage ? (
                      <ActivityIndicator size="small" color={theme.colors.secondary} />
                    ) : (
                      <>
                        <IconButton icon="cloud-upload" size={28} iconColor={theme.colors.secondary} style={{ margin: 0 }} />
                        <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: 'bold', textAlign: 'center' }}>
                          {Platform.OS === 'web'
                            ? 'Tap to Choose Photo or Drop Image Here'
                            : 'Tap to Pick Image from Device'}
                        </Text>
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center', marginTop: 2 }}>
                          Supports PNG, JPG, WebP, GIF • Automatically compressed & enabled
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>

                  {adConfig.imageUrl ? (
                    <Button
                      mode="outlined"
                      icon="delete-outline"
                      onPress={async () => {
                        setUrlInputText('');
                        const next = { ...adConfig, imageUrl: '' };
                        setAdConfig(next);
                        setPreviewError(null);
                        await persistAdConfigNow(next, '✓ Ad image cleared & synced');
                      }}
                      textColor="#EF4444"
                      style={{ borderColor: '#EF4444', marginTop: 8 }}
                    >
                      Remove Uploaded Image
                    </Button>
                  ) : null}

                  {/* Paste Image Link Row */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 }}>
                    <TextInput
                      label="Or Paste Image / Webpage Link"
                      placeholder="https://example.com/logo.png, Google Drive, ibb.co..."
                      value={isUploadedDataUri ? '[Custom Photo Uploaded from Device]' : urlInputText}
                      onChangeText={handleImageUrlTyping}
                      onSubmitEditing={handleApplyPastedUrlNow}
                      mode="outlined"
                      style={[styles.input, { flex: 1, marginBottom: 0 }]}
                      autoCapitalize="none"
                      autoCorrect={false}
                      activeOutlineColor={theme.colors.secondary}
                      disabled={isUploadedDataUri}
                    />
                    {!isUploadedDataUri && urlInputText.trim() ? (
                      <Button
                        mode="contained"
                        compact
                        onPress={handleApplyPastedUrlNow}
                        buttonColor={theme.colors.secondary}
                        textColor="#FFF"
                      >
                        Use Link
                      </Button>
                    ) : null}
                  </View>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4, marginBottom: 6 }}>
                    Direct image URLs, Google Drive, Dropbox, Imgur, GitHub, and webpage preview links are all compatible.
                  </Text>

                  {suggestedJsonUrl && (
                    <Card style={{ backgroundColor: theme.colors.primaryContainer, marginTop: 4, marginBottom: 8, padding: 8 }}>
                      <Text variant="bodySmall" style={{ color: theme.colors.primary, fontWeight: 'bold' }}>
                        💡 This link ends in .json! Use it as your Remote Ad Manifest?
                      </Text>
                      <Button
                        mode="text"
                        icon="arrow-down"
                        textColor={theme.colors.primary}
                        compact
                        onPress={() => {
                          setUrlInputText('');
                          setAdConfig(prev => ({
                            ...prev,
                            imageUrl: '',
                            remoteConfigUrl: suggestedJsonUrl,
                          }));
                          setSuggestedJsonUrl(null);
                        }}
                      >
                        Set as Remote Sync Config URL
                      </Button>
                    </Card>
                  )}
                </View>

                {/* Sponsor Name */}
                <TextInput
                  label="Sponsor Name"
                  placeholder="e.g. My Brand / Partner"
                  value={adConfig.sponsorName}
                  onChangeText={(text) => {
                    const next = { ...adConfig, sponsorName: text };
                    setAdConfig(next);
                    scheduleAutoSave(next);
                  }}
                  mode="outlined"
                  style={styles.input}
                  activeOutlineColor={theme.colors.secondary}
                />

                {/* Sponsor Destination URL */}
                <TextInput
                  label="Sponsor Destination URL (Opens When Wheel Tapped)"
                  placeholder="https://example.com/promo"
                  value={adConfig.targetUrl}
                  onChangeText={(text) => {
                    const next = { ...adConfig, targetUrl: text };
                    setAdConfig(next);
                    scheduleAutoSave(next);
                  }}
                  mode="outlined"
                  style={styles.input}
                  autoCapitalize="none"
                  autoCorrect={false}
                  activeOutlineColor={theme.colors.secondary}
                />

                {/* Remote Sync Config URL */}
                <View style={{ marginTop: 6, marginBottom: 12 }}>
                  <TextInput
                    label="Remote JSON Manifest URL (Optional)"
                    placeholder="https://raw.githubusercontent.com/.../ads.json"
                    value={adConfig.remoteConfigUrl || ''}
                    onChangeText={(text) => {
                      setSyncFeedback(null);
                      const next = { ...adConfig, remoteConfigUrl: text };
                      setAdConfig(next);
                      scheduleAutoSave(next);
                    }}
                    mode="outlined"
                    style={styles.input}
                    autoCapitalize="none"
                    autoCorrect={false}
                    activeOutlineColor={theme.colors.secondary}
                  />
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, flex: 1, marginRight: 8 }}>
                      Optional external JSON manifest (built-in server sync already saves your ads universally!).
                    </Text>
                    <Button
                      mode="outlined"
                      icon="cloud-sync"
                      compact
                      onPress={handleSyncRemoteNow}
                      loading={isSyncingRemote}
                      disabled={isSyncingRemote || !adConfig.remoteConfigUrl?.trim()}
                      textColor={theme.colors.secondary}
                      style={{ borderColor: theme.colors.secondary }}
                    >
                      Pull JSON
                    </Button>
                  </View>
                  {syncFeedback && (
                    <Text variant="bodySmall" style={{
                      color: syncFeedback.startsWith('✓') ? '#10B981' : '#EF4444',
                      fontWeight: 'bold',
                      marginTop: 6,
                    }}>
                      {syncFeedback}
                    </Text>
                  )}
                </View>

                {saveSuccessMsg && (
                  <Text variant="bodySmall" style={{ color: '#10B981', fontWeight: 'bold', marginBottom: 10 }}>
                    {saveSuccessMsg}
                  </Text>
                )}

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }}>
                  <Button
                    mode="outlined"
                    onPress={() => setChangePinDialogVisible(true)}
                    textColor={theme.colors.onSurfaceVariant}
                    style={{ flex: 1, marginRight: 8 }}
                  >
                    Change PIN
                  </Button>
                  <Button
                    mode="contained"
                    icon="cloud-check"
                    loading={isSavingAds}
                    disabled={isSavingAds}
                    onPress={handleSaveAdConfig}
                    buttonColor={theme.colors.primary}
                    style={{ flex: 1 }}
                  >
                    Save & Sync All
                  </Button>
                </View>
              </Card.Content>
            </Card>
          )}
        </View>

        <Divider />
      </ScrollView>

      {/* PIN Verification Modal */}
      <Portal>
        <Dialog visible={pinDialogVisible} onDismiss={() => setPinDialogVisible(false)} style={{ backgroundColor: theme.colors.surface }}>
          <Dialog.Title style={{ fontWeight: 'bold' }}>Owner Authentication</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 14 }}>
              Enter your Owner Secret PIN to access ad campaign controls. (Default PIN: 1994)
            </Text>
            <TextInput
              label="Owner PIN"
              value={pinInput}
              onChangeText={(text) => {
                setPinInput(text);
                setPinError(null);
              }}
              onSubmitEditing={handleVerifyPin}
              returnKeyType="done"
              secureTextEntry
              keyboardType="numeric"
              mode="outlined"
              activeOutlineColor={theme.colors.primary}
            />
            {pinError && (
              <Text variant="bodySmall" style={{ color: '#D32F2F', marginTop: 8 }}>
                {pinError}
              </Text>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setPinDialogVisible(false)}>Cancel</Button>
            <Button onPress={handleVerifyPin} textColor={theme.colors.primary}>Unlock</Button>
          </Dialog.Actions>
        </Dialog>

        {/* Change PIN Modal */}
        <Dialog visible={changePinDialogVisible} onDismiss={() => setChangePinDialogVisible(false)} style={{ backgroundColor: theme.colors.surface }}>
          <Dialog.Title style={{ fontWeight: 'bold' }}>Change Owner PIN</Dialog.Title>
          <Dialog.Content>
            <TextInput
              label="New PIN (min 4 digits)"
              value={newPinInput}
              onChangeText={setNewPinInput}
              onSubmitEditing={handleChangePin}
              secureTextEntry
              keyboardType="numeric"
              mode="outlined"
              activeOutlineColor={theme.colors.primary}
            />
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setChangePinDialogVisible(false)}>Cancel</Button>
            <Button onPress={handleChangePin} textColor={theme.colors.primary}>Update PIN</Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>

      <View style={[styles.footer, { borderTopColor: theme.colors.outline }]}>
        <Text style={{ color: theme.colors.onSurfaceVariant, letterSpacing: 2, fontWeight: 'bold', fontSize: 11 }}>
          ALL RIGHTS RESERVED TO SHAHIDr
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  section: {
    padding: 20,
  },
  sectionTitle: {
    marginBottom: 15,
    fontWeight: 'bold',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
  },
  input: {
    marginBottom: 10,
  },
  previewContainer: {
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 18,
    marginTop: 4,
  },
  dropZone: {
    borderWidth: 2,
    borderStyle: 'dashed',
    borderRadius: 14,
    paddingVertical: 18,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    padding: 20,
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  }
});

export default SettingsScreen;
